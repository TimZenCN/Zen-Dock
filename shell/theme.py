"""Adaptive desktop tinting for Zen-Dock.

The module is deliberately split in two:

* Deterministic, platform-neutral colour functions (safe to import and test on
  any OS).
* A small Win32/GDI screen sampler that only runs on Windows and is entered
  behind an explicit platform check.  It never writes an image and never keeps
  a screenshot around after the palette is built.

A palette is the plain dict handed to the WebView side::

    {"mode": "light"|"dark", "bg": "#rrggbb", ...}

Only eight keys are exposed.  ``accent`` is an accessible UI accent, while the
ring's extra semantic roles are derived by :func:`ring_colors`.
"""

from __future__ import annotations

import colorsys
import ctypes
import json
import math
import sys
from urllib.parse import quote

PALETTE_KEYS = ("mode", "bg", "panel", "card", "text", "muted", "line", "accent")

# Different top-level surfaces sample different desktop regions.  When the
# region is neutral we still give every surface its own quiet identity hue.
IDENTITY_HUES = {
    "main": 214.0,   # cool blue
    "dock": 178.0,   # teal
    "ring": 268.0,   # violet
}
DEFAULT_IDENTITY_HUE = IDENTITY_HUES["main"]

IS_WIN = sys.platform == "win32"

MIN_NORMAL_CONTRAST = 4.5
MIN_TEXT_CONTRAST = 7.0

# Sampling is intentionally cheap.  A 96x64 grid is 6144 pixels, and the hard
# cap keeps a reveal below that even for very wide regions.
MAX_SAMPLE_W = 96
MAX_SAMPLE_H = 64
MAX_SAMPLE_PIXELS = 4096


# ---------------------------------------------------------------------------
# Colour primitives (pure)
# ---------------------------------------------------------------------------


def clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def hex_to_rgb(value) -> tuple[int, int, int]:
    """Accept ``#rrggbb``/``rrggbb`` or an RGB sequence."""
    if isinstance(value, str):
        text = value.strip().lstrip("#")
        if len(text) == 3:
            text = "".join(ch * 2 for ch in text)
        if len(text) != 6:
            raise ValueError(f"not a colour: {value!r}")
        return int(text[0:2], 16), int(text[2:4], 16), int(text[4:6], 16)
    r, g, b = value
    return (
        max(0, min(255, int(round(r)))),
        max(0, min(255, int(round(g)))),
        max(0, min(255, int(round(b)))),
    )


def rgb_to_hex(rgb) -> str:
    r, g, b = hex_to_rgb(rgb)
    return "#%02x%02x%02x" % (r, g, b)


def srgb_to_linear(channel: float) -> float:
    channel = clamp(channel)
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def relative_luminance(color) -> float:
    r, g, b = (channel / 255.0 for channel in hex_to_rgb(color))
    return (
        0.2126 * srgb_to_linear(r)
        + 0.7152 * srgb_to_linear(g)
        + 0.0722 * srgb_to_linear(b)
    )


def contrast_ratio(a, b) -> float:
    la, lb = relative_luminance(a), relative_luminance(b)
    lighter, darker = max(la, lb), min(la, lb)
    return (lighter + 0.05) / (darker + 0.05)


def blend_rgb(fg, bg, alpha: float) -> tuple[int, int, int]:
    """Composite ``fg`` over ``bg`` with source alpha (0..1)."""
    a = clamp(alpha)
    f = hex_to_rgb(fg)
    b = hex_to_rgb(bg)
    return tuple(int(round(fc * a + bc * (1.0 - a))) for fc, bc in zip(f, b))


def composite_hex(fg, bg, alpha: float) -> str:
    return rgb_to_hex(blend_rgb(fg, bg, alpha))


def rgb_to_hls(color) -> tuple[float, float, float]:
    r, g, b = (channel / 255.0 for channel in hex_to_rgb(color))
    return colorsys.rgb_to_hls(r, g, b)


def hls_to_hex(hue: float, lightness: float, saturation: float) -> str:
    r, g, b = colorsys.hls_to_rgb(
        (hue % 360.0) / 360.0, clamp(lightness), clamp(saturation)
    )
    return rgb_to_hex((round(r * 255), round(g * 255), round(b * 255)))


def shift_lightness(color, delta: float, saturation_limit: float | None = None) -> str:
    hue, lightness, saturation = rgb_to_hls(color)
    if saturation_limit is not None:
        saturation = min(saturation, saturation_limit)
    return hls_to_hex(hue * 360.0, lightness + delta, saturation)


def mix_hue(a: float, b: float, t: float) -> float:
    """Shortest-path circular interpolation between two hues."""
    diff = ((b - a + 180.0) % 360.0) - 180.0
    return (a + diff * clamp(t)) % 360.0


def circular_hue_distance(a: float, b: float) -> float:
    return abs(((a - b + 180.0) % 360.0) - 180.0)


def ensure_contrast(fg, bg, target: float = MIN_NORMAL_CONTRAST) -> str:
    """Move foreground lightness until it reaches ``target`` against ``bg``.

    Hue and saturation are preserved, so semantic colours stay recognisable.
    """
    if contrast_ratio(fg, bg) >= target:
        return rgb_to_hex(fg)

    hue, lightness, saturation = rgb_to_hls(fg)
    go_lighter = contrast_ratio("#ffffff", bg) >= contrast_ratio("#000000", bg)
    best = None
    # Walk away from the original lightness, so the first passing candidate is
    # also the closest one and hue/saturation survive as much as possible.
    for step in range(1, 41):
        fraction = step / 40.0
        candidate_l = (
            lightness + (1.0 - lightness) * fraction
            if go_lighter
            else lightness * (1.0 - fraction)
        )
        candidate = hls_to_hex(hue * 360.0, candidate_l, saturation)
        if contrast_ratio(candidate, bg) >= target:
            best = candidate
            break
    if best is not None:
        return best
    # Last resort: pure black or white keeps the target rather than silently
    # returning an unreadable tint.
    return "#ffffff" if go_lighter else "#000000"


def _worst_text_backdrop(mode: str, stats: dict | None) -> str:
    if stats and stats.get("available"):
        if mode == "dark":
            return stats.get("light_rgb") or stats.get("mean_rgb") or "#ffffff"
        return stats.get("dark_rgb") or stats.get("mean_rgb") or "#000000"
    return "#ffffff" if mode == "dark" else "#000000"


# ---------------------------------------------------------------------------
# Region analysis (pure)
# ---------------------------------------------------------------------------


def _percentile(values: list[float], fraction: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = int(round((len(ordered) - 1) * clamp(fraction)))
    return ordered[index]


def analyze_pixels(pixels, surface: str = "main") -> dict:
    """Summarise bounded RGB samples.

    The returned dict is diagnostic/sampler state, not the hand-off palette.
    Tests use it directly; the Windows sampler uses it to build a palette.
    """
    identity = IDENTITY_HUES.get(surface, DEFAULT_IDENTITY_HUE)
    clean: list[tuple[int, int, int]] = []
    for pixel in pixels or ():
        try:
            clean.append(hex_to_rgb(pixel))
        except Exception:
            continue

    if not clean:
        return {
            "available": False,
            "classification": "unavailable",
            "mean_rgb": "#0b0e14",
            "dark_rgb": "#0b0e14",
            "light_rgb": "#0b0e14",
            "luminance": 0.05,
            "spread": 0.0,
            "chromatic_fraction": 0.0,
            "hue": identity,
            "hue_source": "identity",
            "accent_hue": identity,
            "hue_confidence": 0.0,
            "count": 0,
            "surface": surface,
        }

    lumas: list[float] = []
    mean_r = mean_g = mean_b = 0.0
    chromatic_pixels: list[tuple[float, float, float]] = []
    hue_bins = [0.0] * 24

    for r, g, b in clean:
        rn, gn, bn = r / 255.0, g / 255.0, b / 255.0
        luma = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn
        lumas.append(luma)
        mean_r += r
        mean_g += g
        mean_b += b

        hue, saturation, value = colorsys.rgb_to_hsv(rn, gn, bn)
        # A hand full of neon pixels must not steer the whole palette.  Cap each
        # pixel's contribution and gently demote highly saturated colours.
        if saturation < 0.12 or value < 0.07:
            continue
        weight = min(saturation, 0.38)
        if saturation > 0.58:
            weight *= 1.0 - 0.62 * clamp((saturation - 0.58) / 0.42)
        # Mid-bright pastels are the most useful tint source.
        weight *= 0.55 + 0.45 * (1.0 - abs(value - 0.55) / 0.55)
        if weight <= 0.0:
            continue
        chromatic_pixels.append((hue * 360.0, weight, luma))
        hue_bins[min(23, int((hue * 360.0) // 15.0))] += weight

    count = len(clean)
    mean_rgb = (
        int(round(mean_r / count)),
        int(round(mean_g / count)),
        int(round(mean_b / count)),
    )
    mean_luma = sum(lumas) / count
    p10 = _percentile(lumas, 0.10)
    p90 = _percentile(lumas, 0.90)
    spread = max(0.0, p90 - p10)
    dark_fraction = sum(1 for value in lumas if value < 0.34) / count
    light_fraction = sum(1 for value in lumas if value > 0.66) / count

    if p90 < 0.48 or mean_luma < 0.34 or (
        dark_fraction >= 0.62 and light_fraction < 0.06
    ):
        classification = "dark"
    elif p10 > 0.52 or mean_luma > 0.68 or (
        light_fraction >= 0.62 and dark_fraction < 0.06
    ):
        classification = "light"
    else:
        classification = "mixed"

    # Avoid calling a strongly dominant but textured backdrop "mixed" just
    # because a small photographic highlight sits at the other end.
    if spread > 0.46 and dark_fraction > 0.10 and light_fraction > 0.10:
        classification = "mixed"

    darkest = min(clean, key=lambda color: relative_luminance(color))
    lightest = max(clean, key=lambda color: relative_luminance(color))

    hue = identity
    hue_source = "identity"
    hue_confidence = 0.0
    accent_hue = identity
    chromatic_fraction = len(chromatic_pixels) / count

    if chromatic_pixels and chromatic_fraction >= 0.07:
        # Choose the strongest 3-bin circular window before averaging, so one
        # isolated saturated cluster cannot become the dominant hue.
        best_index = 0
        best_weight = -1.0
        for index in range(24):
            weight = sum(hue_bins[(index + offset) % 24] for offset in (-1, 0, 1))
            if weight > best_weight:
                best_index, best_weight = index, weight
        selected: list[tuple[float, float]] = []
        for pixel_hue, weight, _luma in chromatic_pixels:
            index = min(23, int(pixel_hue // 15.0))
            delta = (index - best_index + 12) % 24 - 12
            if -1 <= delta <= 1:
                selected.append((pixel_hue, weight))
        total_weight = sum(item[1] for item in chromatic_pixels)
        selected_weight = sum(item[1] for item in selected)
        if total_weight > 0 and selected_weight / total_weight >= 0.34:
            # Circular weighted mean of the selected, non-neon pixels.
            x = y = 0.0
            for pixel_hue, weight in selected:
                angle = math.radians(pixel_hue)
                x += weight * math.cos(angle)
                y += weight * math.sin(angle)
            if abs(x) > 1e-9 or abs(y) > 1e-9:
                hue = math.degrees(math.atan2(y, x)) % 360.0
                hue_source = "sample"
                hue_confidence = clamp(selected_weight / total_weight)
                # Keep a quiet surface identity in the accent even when the
                # wallpaper supplies the dominant hue.
                accent_hue = mix_hue(hue, identity, 0.25)
            else:
                accent_hue = identity
        else:
            accent_hue = identity
    else:
        accent_hue = identity

    return {
        "available": True,
        "classification": classification,
        "mean_rgb": rgb_to_hex(mean_rgb),
        "dark_rgb": rgb_to_hex(darkest),
        "light_rgb": rgb_to_hex(lightest),
        "luminance": mean_luma,
        "spread": spread,
        "dark_fraction": dark_fraction,
        "light_fraction": light_fraction,
        "chromatic_fraction": chromatic_fraction,
        "hue": round(hue % 360.0, 2),
        "hue_source": hue_source,
        "accent_hue": round(accent_hue % 360.0, 2),
        "hue_confidence": round(hue_confidence, 3),
        "count": count,
        "surface": surface,
    }


# ---------------------------------------------------------------------------
# Palette construction (pure)
# ---------------------------------------------------------------------------


def decide_mode(classification: str, windows_dark: bool | None) -> str:
    """Windows' dark app theme wins; otherwise contrast-adapt to the desktop.

    * dark app theme -> dark UI (hue still comes from the desktop)
    * light app theme -> light UI over dark wallpaper, dark UI over light
    * mixed/unavailable -> the app's safe dark fallback
    """
    if windows_dark is True:
        return "dark"
    if windows_dark is False:
        if classification == "dark":
            return "light"
        if classification == "light":
            return "dark"
    return "dark"


def palette_from_stats(
    stats: dict,
    surface: str = "main",
    windows_dark: bool | None = None,
) -> dict:
    identity = IDENTITY_HUES.get(surface, DEFAULT_IDENTITY_HUE)
    classification = (stats or {}).get("classification") or "unavailable"
    mode = decide_mode(classification, windows_dark)

    if stats and stats.get("hue_source") == "sample":
        sample_hue = stats["hue"]
        accent_hue = stats["accent_hue"]
    else:
        sample_hue = accent_hue = identity
    # A small identity bias keeps main/dock/ring recognisably different even
    # when the wallpaper is strongly coloured.
    surface_hue = mix_hue(sample_hue, identity, 0.18)

    if mode == "light":
        bg = hls_to_hex(surface_hue, 0.945, 0.14)
        panel = hls_to_hex(surface_hue, 0.967, 0.12)
        card = hls_to_hex(surface_hue, 0.986, 0.10)
        line = hls_to_hex(surface_hue, 0.815, 0.13)
        text = hls_to_hex(surface_hue, 0.145, 0.20)
        muted = hls_to_hex(surface_hue, 0.405, 0.16)
        accent = hls_to_hex(accent_hue, 0.355, 0.62)
    else:
        bg = hls_to_hex(surface_hue, 0.082, 0.18)
        panel = hls_to_hex(surface_hue, 0.112, 0.16)
        card = hls_to_hex(surface_hue, 0.148, 0.14)
        line = hls_to_hex(surface_hue, 0.228, 0.14)
        text = hls_to_hex(surface_hue, 0.925, 0.12)
        muted = hls_to_hex(surface_hue, 0.645, 0.13)
        accent = hls_to_hex(accent_hue, 0.675, 0.62)

    # Text and links are normal-sized UI text in the panel.  Guarantee the
    # ratio against every surface they can land on rather than trusting the
    # nominal lightness values above.
    text = ensure_contrast(text, bg, MIN_TEXT_CONTRAST)
    text = ensure_contrast(text, panel, MIN_TEXT_CONTRAST)
    text = ensure_contrast(text, card, MIN_TEXT_CONTRAST)
    muted = ensure_contrast(muted, bg, MIN_NORMAL_CONTRAST)
    muted = ensure_contrast(muted, panel, MIN_NORMAL_CONTRAST)
    muted = ensure_contrast(muted, card, MIN_NORMAL_CONTRAST)
    accent = ensure_contrast(accent, bg, MIN_NORMAL_CONTRAST)
    accent = ensure_contrast(accent, panel, MIN_NORMAL_CONTRAST)
    accent = ensure_contrast(accent, card, MIN_NORMAL_CONTRAST)

    return {
        "mode": mode,
        "bg": rgb_to_hex(bg),
        "panel": rgb_to_hex(panel),
        "card": rgb_to_hex(card),
        "text": rgb_to_hex(text),
        "muted": rgb_to_hex(muted),
        "line": rgb_to_hex(line),
        "accent": rgb_to_hex(accent),
    }


def palette_from_pixels(
    pixels,
    surface: str = "main",
    windows_dark: bool | None = None,
) -> dict:
    return palette_from_stats(analyze_pixels(pixels, surface), surface, windows_dark)


def fallback_palette(
    surface: str = "main",
    windows_dark: bool | None = None,
) -> dict:
    return palette_from_stats(analyze_pixels([], surface), surface, windows_dark)


# ---------------------------------------------------------------------------
# Native ring roles (pure)
# ---------------------------------------------------------------------------


def _state_colors(mode: str) -> tuple[str, str, str]:
    if mode == "light":
        return "#1a7f37", "#cf222e", "#9a6700"   # running, error, busy
    return "#7ee787", "#ff7b72", "#d29922"


def _tint(base: str, tint: str, amount: float) -> str:
    return rgb_to_hex(blend_rgb(tint, base, amount))


MIN_RING_EDGE_CONTRAST = 3.0

# Muted, paired light and dark surface colors in sRGB.
_RING_SURFACES = {
    "warm": {"light": "#e6ded2", "dark": "#38312c"},
    "rose": {"light": "#e4d5d6", "dark": "#373034"},
    "cool": {"light": "#d8e0e1", "dark": "#30383d"},
}
_RING_EDGE_LIGHT = "#c6bbb1"
_RING_EDGE_DARK = "#161415"


def ring_colors(palette: dict, stats: dict | None = None, *, edge_regions=()) -> dict:
    """Map a hand-off palette to the native ring's drawing roles.

    Keep labels readable over the composited fills, including hover and
    status tints. Draw an edge only on sectors whose local background needs it.
    """
    mode = palette.get("mode") or "dark"
    available = stats and stats.get("available")
    family = "warm"
    if available and stats["hue_source"] == "sample":
        hue = stats["hue"]
        if 145 <= hue < 280:
            family = "cool"
        elif hue >= 280 or hue < 20:
            family = "rose"

    def sector_fills(mode: str) -> dict:
        card = _RING_SURFACES[family][mode]
        running, error, busy = _state_colors(mode)
        colors = {
            "sector": card,
            "sector_running": _tint(card, running, 0.05),
            "sector_busy": _tint(card, busy, 0.045),
            "sector_err": _tint(card, error, 0.055),
            "sector_home": _tint(card, "#88808c", 0.11),
        }
        shift = 0.024 if mode == "dark" else -0.024
        return {**colors, **{f"{role}_hover": shift_lightness(color, shift) for role, color in colors.items()}}

    fill_alpha = 1.0
    def fill_separation(mode, fills, desktop_min, desktop_max):
        backdrop = _worst_text_backdrop(mode, None)
        luminances = (
            relative_luminance(composite_hex(fill, backdrop, fill_alpha))
            for fill in fills.values()
        )
        if mode == "dark":
            return (desktop_min + 0.05) / (max(luminances) + 0.05)
        return (min(luminances) + 0.05) / (desktop_max + 0.05)

    if available:
        fill_alpha = 0.96
        desktop_min = relative_luminance(stats["dark_rgb"])
        desktop_max = relative_luminance(stats["light_rgb"])
        candidates = []
        for candidate_mode in ("dark", "light"):
            fills = sector_fills(candidate_mode)
            separation = fill_separation(candidate_mode, fills, desktop_min, desktop_max)
            mean = stats["mean_rgb"]
            primary = composite_hex(fills["sector"], mean, fill_alpha)
            meets_target = separation >= MIN_RING_EDGE_CONTRAST
            score = meets_target, contrast_ratio(primary, mean), candidate_mode == mode
            candidates.append((score, candidate_mode, fills))
        _, mode, fills = max(candidates, key=lambda candidate: candidate[0])
    else:
        fills = sector_fills(mode)

    def sector_outline(pixels):
        if not pixels:
            return ()
        samples = [relative_luminance(color) + 0.05 for color in pixels]
        low, high = min(samples), max(samples)
        if fill_separation(mode, fills, low - 0.05, high - 0.05) >= MIN_RING_EDGE_CONTRAST:
            return ()
        light = relative_luminance(_RING_EDGE_LIGHT) + 0.05
        dark = relative_luminance(_RING_EDGE_DARK) + 0.05
        dark_contrast, light_contrast = low / dark, light / high
        if max(dark_contrast, light_contrast) >= MIN_RING_EDGE_CONTRAST:
            return (_RING_EDGE_DARK if dark_contrast >= light_contrast else _RING_EDGE_LIGHT,)
        return (_RING_EDGE_LIGHT, _RING_EDGE_DARK) if mode == "dark" else (_RING_EDGE_DARK, _RING_EDGE_LIGHT)

    text, muted, accent = (
        ("#f8f4ef", "#bfb5ab", "#d7c7d9") if mode == "dark" else ("#35312e", "#524842", "#634d64")
    )
    running, error, _ = _state_colors(mode)
    if mode == "dark":
        running, error = shift_lightness(running, 0.045), shift_lightness(error, 0.065)
    # Protect labels even when the capture averages out small desktop details.
    backdrop = _worst_text_backdrop(mode, None)
    def readable(color: str, *sector_names: str, target: float = MIN_TEXT_CONTRAST) -> str:
        effective = (composite_hex(fills[name], backdrop, fill_alpha) for name in sector_names)
        worst = max(effective, key=relative_luminance) if mode == "dark" else min(
            effective, key=relative_luminance
        )
        return ensure_contrast(color, worst, target)

    normal = ("sector", "sector_hover", "sector_busy", "sector_busy_hover")
    active = ("sector_running", "sector_running_hover")
    home = ("sector_home", "sector_home_hover")
    failed = ("sector_err", "sector_err_hover")
    normal_hover = shift_lightness(text, 0.06 if mode == "dark" else -0.06)
    roles = {
        **fills,
        "mode": mode,
        "text": readable(text, *normal),
        "text_hover": readable(normal_hover, *normal),
        "text_running": readable(running, *active),
        "text_home": readable(accent, *home),
        "text_err": readable(error, *failed),
        "ico": readable(muted, *normal, target=MIN_NORMAL_CONTRAST),
        "ico_hover": readable(normal_hover, *normal, *active, target=MIN_NORMAL_CONTRAST),
        "ico_home": readable(accent, *home, target=MIN_NORMAL_CONTRAST),
        "fill_alpha": fill_alpha,
        "outlines": tuple(sector_outline(pixels) for pixels in edge_regions),
    }
    return roles


# ---------------------------------------------------------------------------
# URL hand-off (pure)
# ---------------------------------------------------------------------------


def compact_palette(palette: dict) -> dict:
    return {key: palette[key] for key in PALETTE_KEYS}


def theme_fragment(palette: dict) -> str:
    payload = json.dumps(
        compact_palette(palette), separators=(",", ":"), ensure_ascii=False
    )
    return "#zd-theme=" + quote(payload, safe="")


def with_theme_url(url: str, palette: dict) -> str:
    return url.split("#", 1)[0] + theme_fragment(palette)


# ---------------------------------------------------------------------------
# Win32 / GDI sampling (only imported paths run on Windows)
# ---------------------------------------------------------------------------


def clip_rect(rect, bounds=None):
    """Clip an ``(x, y, w, h)`` region to the virtual desktop.

    Negative coordinates are normal on multi-monitor desktops and are preserved
    here; only pixels outside the virtual screen are removed.
    """
    x, y, w, h = (int(round(value)) for value in rect)
    if bounds is None:
        bounds = (0, 0, w, h)
    bx, by, bw, bh = (int(round(value)) for value in bounds)
    left = max(x, bx)
    top = max(y, by)
    right = min(x + w, bx + bw)
    bottom = min(y + h, by + bh)
    return left, top, max(0, right - left), max(0, bottom - top)


def bounded_sample_size(width: int, height: int, max_samples: int = MAX_SAMPLE_PIXELS):
    """Aspect-preserving sample grid with bounded work per reveal."""
    width, height = max(0, int(width)), max(0, int(height))
    if not width or not height:
        return 0, 0
    scale = min(
        1.0,
        MAX_SAMPLE_W / width,
        MAX_SAMPLE_H / height,
        math.sqrt(max(1, max_samples) / (width * height)),
    )
    sample_w = max(1, min(MAX_SAMPLE_W, int(round(width * scale))))
    sample_h = max(1, min(MAX_SAMPLE_H, int(round(height * scale))))
    # Rounding can push the product just over the cap; shave the longer edge.
    while sample_w * sample_h > max(1, max_samples):
        if sample_w >= sample_h and sample_w > 1:
            sample_w -= 1
        elif sample_h > 1:
            sample_h -= 1
        else:
            break
    return sample_w, sample_h


def virtual_screen_rect():
    if not IS_WIN:
        return None
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        user32.GetSystemMetrics.argtypes = [ctypes.c_int]
        user32.GetSystemMetrics.restype = ctypes.c_int
        return (
            user32.GetSystemMetrics(76),  # SM_XVIRTUALSCREEN
            user32.GetSystemMetrics(77),  # SM_YVIRTUALSCREEN
            user32.GetSystemMetrics(78),  # SM_CXVIRTUALSCREEN
            user32.GetSystemMetrics(79),  # SM_CYVIRTUALSCREEN
        )
    except Exception:
        return None


def windows_apps_dark():
    """Return Windows' app theme, or ``None`` if it cannot be read."""
    if not IS_WIN:
        return None
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        ) as key:
            value, _kind = winreg.QueryValueEx(key, "AppsUseLightTheme")
        return int(value) == 0
    except Exception:
        return None


class _BitmapInfoHeader(ctypes.Structure):
    _fields_ = [
        ("biSize", ctypes.c_uint32),
        ("biWidth", ctypes.c_int32),
        ("biHeight", ctypes.c_int32),
        ("biPlanes", ctypes.c_uint16),
        ("biBitCount", ctypes.c_uint16),
        ("biCompression", ctypes.c_uint32),
        ("biSizeImage", ctypes.c_uint32),
        ("biXPelsPerMeter", ctypes.c_int32),
        ("biYPelsPerMeter", ctypes.c_int32),
        ("biClrUsed", ctypes.c_uint32),
        ("biClrImportant", ctypes.c_uint32),
    ]


class _BitmapInfo(ctypes.Structure):
    _fields_ = [
        ("bmiHeader", _BitmapInfoHeader),
        ("bmiColors", ctypes.c_uint32 * 3),
    ]


class _Win32Sampler:
    """One short-lived screen GDI read.  No files, no persistent bitmaps."""

    BI_RGB = 0
    DIB_RGB_COLORS = 0
    SRCCOPY = 0x00CC0020
    CAPTUREBLT = 0x40000000
    HALFTONE = 4
    BITMAPINFOHEADER = _BitmapInfoHeader
    BITMAPINFO = _BitmapInfo

    @classmethod
    def read(cls, rect, target_size=None):
        target_w, target_h = target_size or bounded_sample_size(*rect[2:])
        if target_w <= 0 or target_h <= 0:
            return []
        screen_dc = 0
        mem_dc = 0
        dib = 0
        old = 0
        try:
            # The windll loader caches function objects. The ring binds its
            # own bitmap types to those objects, so the sampler needs its own.
            user32 = ctypes.WinDLL("user32")
            gdi32 = ctypes.WinDLL("gdi32")

            user32.GetDC.argtypes = [ctypes.c_void_p]
            user32.GetDC.restype = ctypes.c_void_p
            user32.ReleaseDC.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
            gdi32.CreateCompatibleDC.argtypes = [ctypes.c_void_p]
            gdi32.CreateCompatibleDC.restype = ctypes.c_void_p
            gdi32.CreateDIBSection.argtypes = [
                ctypes.c_void_p,
                ctypes.POINTER(cls.BITMAPINFO),
                ctypes.c_uint,
                ctypes.POINTER(ctypes.c_void_p),
                ctypes.c_void_p,
                ctypes.c_uint,
            ]
            gdi32.CreateDIBSection.restype = ctypes.c_void_p
            gdi32.SelectObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
            gdi32.SelectObject.restype = ctypes.c_void_p
            gdi32.SetStretchBltMode.argtypes = [ctypes.c_void_p, ctypes.c_int]
            gdi32.StretchBlt.argtypes = [
                ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                ctypes.c_uint,
            ]
            gdi32.StretchBlt.restype = ctypes.c_int
            gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
            gdi32.DeleteDC.argtypes = [ctypes.c_void_p]

            screen_dc = user32.GetDC(None)
            if not screen_dc:
                return []
            mem_dc = gdi32.CreateCompatibleDC(screen_dc)
            if not mem_dc:
                return []

            bmi = cls.BITMAPINFO()
            bmi.bmiHeader.biSize = ctypes.sizeof(cls.BITMAPINFOHEADER)
            bmi.bmiHeader.biWidth = target_w
            bmi.bmiHeader.biHeight = -target_h  # top-down, matches screen pixels
            bmi.bmiHeader.biPlanes = 1
            bmi.bmiHeader.biBitCount = 32
            bmi.bmiHeader.biCompression = cls.BI_RGB
            bits = ctypes.c_void_p()
            dib = gdi32.CreateDIBSection(
                mem_dc, ctypes.byref(bmi), cls.DIB_RGB_COLORS,
                ctypes.byref(bits), None, 0,
            )
            if not dib or not bits.value:
                return []
            old = gdi32.SelectObject(mem_dc, dib)
            if not old or old == ctypes.c_void_p(-1).value:
                old = 0
                return []
            gdi32.SetStretchBltMode(mem_dc, cls.HALFTONE)
            x, y, w, h = rect
            ok = gdi32.StretchBlt(
                mem_dc, 0, 0, target_w, target_h,
                screen_dc, x, y, w, h,
                cls.SRCCOPY | cls.CAPTUREBLT,
            )
            if not ok or not gdi32.GdiFlush():
                return []

            raw = ctypes.string_at(bits.value, target_w * target_h * 4)
            pixels = []
            # BGRA rows, top-down.  Drop the alpha channel; screen DC is opaque.
            for index in range(0, len(raw), 4):
                blue, green, red = raw[index], raw[index + 1], raw[index + 2]
                pixels.append((red, green, blue))
            return pixels
        except Exception:
            return []
        finally:
            try:
                if mem_dc and old:
                    gdi32.SelectObject(mem_dc, old)
            except Exception:
                pass
            try:
                if dib:
                    gdi32.DeleteObject(dib)
            except Exception:
                pass
            try:
                if mem_dc:
                    gdi32.DeleteDC(mem_dc)
            except Exception:
                pass
            try:
                if screen_dc:
                    user32.ReleaseDC(None, screen_dc)
            except Exception:
                pass


def sample_region_pixels(rect, max_samples: int = MAX_SAMPLE_PIXELS, pixel_reader=None, *, edge_groups=None):
    """Read a bounded grid from a screen region.

    ``pixel_reader`` exists for tests/mocking; production leaves it unset and
    uses GDI. Returns ``[]`` whenever the region is unavailable. With
    ``edge_groups``, return one list of neighboring pixels per supplied path.
    """
    bounds = virtual_screen_rect()
    if bounds is None:
        if pixel_reader is None:
            return []
        # Synthetic/test readers are platform-neutral.  Clip against the
        # requested region itself so the code path stays identical.
        bounds = (int(rect[0]), int(rect[1]), int(rect[2]), int(rect[3]))
    x, y, w, h = clip_rect(rect, bounds)
    if w <= 0 or h <= 0:
        return []
    target = bounded_sample_size(w, h, max_samples)
    reader = pixel_reader if pixel_reader is not None else _Win32Sampler.read
    try:
        pixels = list(reader((x, y, w, h), target) or [])
    except Exception:
        return []
    if edge_groups is None or not pixels:
        return pixels

    # Select the grid cells on either side of the drawn path. Coordinates
    # are screen-relative, so clipping on multi-monitor setups stays aligned.
    grid_w, grid_h = target
    groups = []
    for points in edge_groups:
        indices = set()
        for px, py in points:
            if x <= px < x + w and y <= py < y + h:
                gx, gy = (px - x) * grid_w / w - 0.5, (py - y) * grid_h / h - 0.5
                for column in (math.floor(gx), math.ceil(gx)):
                    for row in (math.floor(gy), math.ceil(gy)):
                        if 0 <= column < grid_w and 0 <= row < grid_h:
                            index = row * grid_w + column
                            if index < len(pixels):
                                indices.add(index)
        groups.append([pixels[i] for i in sorted(indices)])
    return groups


def palette_for_rect(
    surface: str,
    rect,
    windows_dark: bool | None = None,
    max_samples: int = MAX_SAMPLE_PIXELS,
    pixel_reader=None,
) -> tuple[dict, dict]:
    """Sample once, return ``(hand-off palette, analysis)``.

    This is the only public path used by the desktop shell and the ring.  The
    sample is released as soon as the palette is built.
    """
    pixels = sample_region_pixels(rect, max_samples, pixel_reader)
    stats = analyze_pixels(pixels, surface)
    return palette_from_stats(stats, surface, windows_dark), stats
