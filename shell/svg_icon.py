"""Rasterize a static SVG icon in memory with Windows Direct2D and WIC."""

import ctypes as ct
import io
import math
import re
import xml.etree.ElementTree as ET
from contextlib import ExitStack
from uuid import UUID

from PIL import Image


_SVG = "{http://www.w3.org/2000/svg}"
_XLINK = "{http://www.w3.org/1999/xlink}"
_SHAPES = {"path", "rect", "circle", "ellipse", "line", "polyline", "polygon"}
_GRADIENTS = {"linearGradient", "radialGradient"}
_ELEMENTS = _SHAPES | _GRADIENTS | {"svg", "g", "defs", "clipPath", "stop", "use",
                                     "title", "desc"}
_PAINT = set("""
    color fill fill-rule fill-opacity opacity stroke stroke-width stroke-opacity
    stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset
    stop-color stop-opacity clip-path clip-rule display visibility
""".split())
_ATTRIBUTES = _PAINT | set("""
    id viewBox width height preserveAspectRatio x y x1 x2 y1 y2 cx cy r rx ry fx fy
    d points transform gradientUnits gradientTransform spreadMethod offset clipPathUnits
    href
""".split())
_LOCAL_ID = r"[\w.:-]+"
_LOCAL_URL = re.compile(r"""url\(\s*(['"]?)#(""" + _LOCAL_ID + r""")\1\s*\)""", re.I)


def _dimension(value, fallback):
    if value is None:
        return fallback
    number = float(value.strip().removesuffix("px"))
    if not math.isfinite(number) or number <= 0:
        raise ValueError("Invalid SVG dimensions")
    return number


def _prepare(svg, size, color):
    if not isinstance(svg, str) or len(svg) > 65536 or len(svg.encode("utf-8")) > 65536:
        raise ValueError("SVG exceeds 64 KiB")
    if not re.fullmatch("#[0-9a-fA-F]{6}", color):
        raise ValueError("Invalid icon color")
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", svg, re.I) or "\x00" in svg:
        raise ValueError("Unsupported SVG declaration")
    root = ET.fromstring(svg)
    if root.tag not in {"svg", _SVG + "svg"}:
        raise ValueError("Expected SVG document")

    # Rebuild attributes before giving the stream to native code. Only local paint,
    # clipping, and geometry references can survive serialization.
    ids = {}
    references = []
    pending = [(root, color, 0)]
    while pending:
        node, inherited_color, depth = pending.pop()
        node.tag = node.tag.removeprefix(_SVG)
        if node.tag not in _ELEMENTS or depth > 64:
            raise ValueError("Unsupported SVG element or nesting")
        attrs = dict(node.attrib)
        for declaration in attrs.pop("style", "").split(";"):
            if declaration.strip():
                prop, sep, value = declaration.partition(":")
                if not sep or prop.strip() not in _PAINT:
                    raise ValueError("Unsupported SVG style")
                attrs[prop.strip()] = value.strip()
        node.attrib.clear()
        local_color = attrs.get("color", inherited_color).strip()
        if local_color.lower() in {"inherit", "currentcolor"}:
            local_color = inherited_color
        for name, value in attrs.items():
            if name == _XLINK + "href":
                name = "href"
            if name.startswith(("aria-", "data-")) or name in {
                    "role", "class", "version", "focusable"}:
                continue
            if name not in _ATTRIBUTES:
                raise ValueError("Unsupported SVG attribute")
            value = value.strip()
            if name == "href":
                if node.tag not in _GRADIENTS | {"use"} or not re.fullmatch("#" + _LOCAL_ID, value):
                    raise ValueError("Expected a local SVG reference")
                references.append((node.tag, value[1:]))
                name = "xlink:href"
            elif name in {"fill", "stroke", "clip-path"} and value.lower().startswith("url"):
                match = _LOCAL_URL.fullmatch(value)
                if not match:
                    raise ValueError("Expected a local SVG paint or clip")
                references.append((name, match[2]))
                value = f"url(#{match[2]})"
            elif any(token in value.lower() for token in ("url(", "\\", "://", "javascript:", "data:")):
                raise ValueError("Unsupported SVG attribute value")
            if name == "id":
                if value in ids:
                    raise ValueError("Duplicate SVG id")
                ids[value] = node
            node.set(name, local_color if value.lower() == "currentcolor" else value)
        pending.extend((child, local_color, depth + 1) for child in node)

    # Restrict reference targets to avoid recursive or exponentially repeated subtrees.
    for kind, ident in references:
        target = ids.get(ident)
        if target is None:
            raise ValueError("Unresolved SVG reference")
        if kind == "use":
            valid = target.tag in _SHAPES
        elif kind == "clip-path":
            valid = target.tag == "clipPath" and all(
                child.tag in _SHAPES and not len(child) and "clip-path" not in child.attrib
                for child in target)
            valid = valid and "clip-path" not in target.attrib
        else:
            valid = target.tag in _GRADIENTS and (
                kind not in _GRADIENTS or "xlink:href" not in target.attrib)
        if not valid:
            raise ValueError("Unsupported SVG reference target")

    view_box = root.get("viewBox")
    if view_box:
        coords = [float(n) for n in re.split(r"[\s,]+", view_box.strip())]
        if len(coords) != 4 or not all(map(math.isfinite, coords)) or min(coords[2:]) <= 0:
            raise ValueError("Invalid SVG viewBox")
    else:
        width = _dimension(root.get("width"), size)
        height = _dimension(root.get("height"), size)
        root.set("viewBox", f"0 0 {width} {height}")
    root.set("width", str(size))
    root.set("height", str(size))
    root.set("preserveAspectRatio", "xMidYMid meet")
    root.set("xmlns", "http://www.w3.org/2000/svg")
    root.set("xmlns:xlink", "http://www.w3.org/1999/xlink")
    return ET.tostring(root, encoding="utf-8")


def _guid(value):
    return ct.create_string_buffer(UUID(value).bytes_le)


def _rasterize(document, size):
    # Slots and signatures follow the Windows SDK wincodec.h, d2d1.h, d2d1_3.h.
    ptr, uint = ct.c_void_p, ct.c_uint
    out = ct.POINTER(ptr)

    def method(slot, name, *args, result=ct.HRESULT):
        return ct.WINFUNCTYPE(result, *args)(slot, name)

    class Viewport(ct.Structure):
        _fields_ = [("width", ct.c_float), ("height", ct.c_float)]

    release = method(2, "Release", result=uint)
    ole = ct.WinDLL("ole32")
    with ExitStack() as resources:
        def owned():
            item = ptr()
            resources.callback(lambda: release(item) if item else None)
            return item

        initialized = ole.CoInitializeEx(None, 0)  # COINIT_MULTITHREADED
        if initialized >= 0:
            resources.callback(ole.CoUninitialize)
        elif initialized != -2147417850:  # RPC_E_CHANGED_MODE: caller already uses STA.
            raise OSError(initialized, "CoInitializeEx failed")

        wic, bitmap, factory, target, context, stream, svg_doc = (owned() for _ in range(7))
        ole.CoCreateInstance.restype = ct.HRESULT
        ole.CoCreateInstance(_guid("cacaf262-9370-4615-a13b-9f5539da4c0a"), None, 1,
                             _guid("ec5ec8a9-c395-4314-9c77-54d7a935ff70"), ct.byref(wic))
        pixel_format = _guid("6fddc324-4e03-4bfe-b185-3d77768dc910")  # WIC 32bppPBGRA
        method(17, "CreateBitmap", uint, uint, ptr, uint, out)(
            wic, size, size, pixel_format, 2, ct.byref(bitmap))
        d2d = ct.WinDLL("d2d1")
        d2d.D2D1CreateFactory.restype = ct.HRESULT
        d2d.D2D1CreateFactory(0, _guid("06152247-6f50-465a-9245-118bfd3b6007"), None,
                              ct.byref(factory))
        properties = (uint * 7)()  # default D2D1_RENDER_TARGET_PROPERTIES
        method(13, "CreateWicBitmapRenderTarget", ptr, ptr, out)(
            factory, bitmap, properties, ct.byref(target))
        method(0, "QueryInterface", ptr, out)(
            target, _guid("7836d248-68cc-4df6-b9e8-de991bf62eb7"), ct.byref(context))
        method(51, "SetDpi", ct.c_float, ct.c_float, result=None)(context, 96, 96)

        shell = ct.WinDLL("shlwapi")
        shell.SHCreateMemStream.argtypes = [ct.c_char_p, uint]
        shell.SHCreateMemStream.restype = ptr
        stream.value = shell.SHCreateMemStream(document, len(document))
        if not stream:
            raise MemoryError("Could not allocate SVG stream")
        method(115, "CreateSvgDocument", ptr, Viewport, out)(
            context, stream, Viewport(size, size), ct.byref(svg_doc))
        method(48, "BeginDraw", result=None)(context)
        method(47, "Clear", ptr, result=None)(context, None)
        method(116, "DrawSvgDocument", ptr, result=None)(context, svg_doc)
        method(49, "EndDraw", ptr, ptr)(context, None, None)
        stride = size * 4
        pixels = ct.create_string_buffer(stride * size)
        method(7, "CopyPixels", ptr, uint, uint, ptr)(bitmap, None, stride, len(pixels), pixels)
    return Image.frombytes("RGBa", (size, size), pixels.raw, "raw", "BGRa").convert("RGBA")


def render_svg(svg: str, size: int, color: str) -> bytes:
    """Return a square transparent PNG. Invalid or unsupported artwork raises."""
    if type(size) is not int or not 1 <= size <= 1024:
        raise ValueError("Invalid icon size")
    image = _rasterize(_prepare(svg, size, color), size)
    if image.getbbox() is None:
        raise ValueError("SVG has no visible icon")
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()
