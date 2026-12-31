"""Offscreen regression checks for the native ring painter.

Run with ``.venv/Scripts/python test-scripts/test_ring_style.py`` on Windows.
The tests use synthetic entries and never read the user's hub configuration.
"""

import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "shell"))
import ring


SVG_MARKS = [
    '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="currentColor"/>'
    '<circle cx="32" cy="32" r="10" fill="#172b3a"/></svg>',
    '<svg viewBox="0 0 64 64"><path d="M12 14h40v36H12z M20 23h24M20 32h24M20 41h16" '
    'fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/></svg>',
    '<svg viewBox="0 0 64 64"><path d="M32 6 58 54H6z" fill="currentColor"/>'
    '<path d="M32 22v15m0 8v1" stroke="#14263a" stroke-width="5" stroke-linecap="round"/></svg>',
    '<svg viewBox="0 0 64 64"><path d="M12 14h40v36H12z" fill="none" stroke="currentColor" '
    'stroke-width="5"/><path d="m19 34 9 9 18-22" fill="none" stroke="currentColor" '
    'stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
]


def synthetic_items():
    entries = [
        {"id": "api", "name": "API 服务", "shortName": "API", "dockSvg": SVG_MARKS[0],
         "runtime": {"status": "running"}},
        {"id": "notes", "name": "学习笔记", "shortName": "笔记"},
        {"id": "logs", "name": "构建日志与任务", "dockSvg": SVG_MARKS[1]},
        {"id": "warn", "name": "异常检查", "dockSvg": SVG_MARKS[2],
         "runtime": {"status": "failed"}},
        {"id": "done", "name": "部署完成", "dockSvg": SVG_MARKS[3],
         "runtime": {"status": "starting"}},
        {"id": "disabled", "name": "显式关闭图标", "dockSvg": SVG_MARKS[0],
         "dockSvgEnabled": False},
        {"id": "long", "name": "一个用于检查完整悬停提示和自动折行的较长标题"},
    ]
    return {"items": entries, "settings": {"dockItems": [x["id"] for x in entries]}}


def render_review_png(output, *, slots=None, hover=-1, edge=False, hotkey="alt+x", transition=None):
    d = ring._load_gdip()
    dock = ring.RingDock(0)
    with patch.object(ring, "read_settings", return_value={"hotkey": hotkey}), \
            patch.object(ring, "_system_motion", return_value=True):
        dock._load_anim()
    if slots is None:
        with patch.object(ring, "CONFIG", type("FakeConfig", (), {
                "read_text": lambda self, **kwargs: json.dumps(synthetic_items())})()):
            slots = ring.build_slots(0, offline=True)
    dock._slots = slots
    dock._count = len(slots)
    if edge:
        rect, dock._scale, dock._arc_slots = ring.open_arc_layout(
            len(slots), 640, 0, ring.wintypes.RECT(0, 0, 1280, 800), 1.)
        dock._w, dock._h = rect[2:]
    dock._hover_t = transition or [float(i == hover) for i in range(dock._count)]
    dock._use_cached_palette()
    dock._prepare_svg_snapshot(slots)
    bitmap = d["Bitmap"](dock._w, dock._h, d["PixelFormat"].Format32bppPArgb)
    graphics = d["Graphics"].FromImage(bitmap)
    dock._graphics = graphics
    try:
        graphics.Clear(d["Color"].Transparent)
        graphics.SmoothingMode = d["SmoothingMode"].AntiAlias
        graphics.InterpolationMode = d["InterpolationMode"].HighQualityBicubic
        graphics.TextRenderingHint = __import__("System.Drawing.Text", fromlist=["TextRenderingHint"]).TextRenderingHint.AntiAlias
        graphics.ScaleTransform(dock._scale, dock._scale)
        dock._draw_ring(graphics)
        stream = d["MemoryStream"]()
        from System.Drawing.Imaging import ImageFormat

        try:
            bitmap.Save(stream, ImageFormat.Png)
            data = bytes(stream.ToArray())
        finally:
            stream.Dispose()
        if output:
            output.write_bytes(data)
        return Image.open(io.BytesIO(data)).convert("RGBA")
    finally:
        graphics.Dispose()
        bitmap.Dispose()
        dock._clear_materials()
        for path, *_ in dock._geometry.values():
            path.Dispose()
        for image in dock._svg_images.values():
            if image is not None:
                image.Dispose()
        if dock._fmt is not None:
            dock._fmt.Dispose()


@unittest.skipUnless(sys.platform == "win32", "native ring rendering requires Windows")
class RingStyleTests(unittest.TestCase):
    def test_build_slots_only_uses_enabled_inline_svg(self):
        data = synthetic_items()
        with patch.object(ring, "CONFIG", type("FakeConfig", (), {
                "read_text": lambda self, **kwargs: json.dumps(data)})()):
            slots = ring.build_slots(0, offline=True)
        self.assertEqual(len(slots), 8)
        by_id = {slot.id: slot for slot in slots}
        self.assertEqual(by_id["api"].svg, SVG_MARKS[0])
        self.assertEqual(by_id["api"].name, "API")
        self.assertEqual(by_id["api"].full_name, "API 服务")
        self.assertEqual(by_id["disabled"].svg, "")
        self.assertEqual(by_id["notes"].svg, "")

    def test_hover_hit_uses_static_slot_geometry(self):
        """命中只受入退场进度影响。"""
        dock = ring.RingDock(0)
        dock._count = 8
        dock._slots = [ring.Slot(str(i), str(i), "service") for i in range(8)]
        dock._hover_t = [0.0] * 8
        dock._progress = lambda idx: 0.42 if idx == 3 else 1.0
        for idx in range(8):
            size, tx, ty = dock._slot_transform(idx, dock._progress(idx))
            self.assertEqual(size, dock._progress(idx))
            if idx != 3:
                self.assertEqual((size, tx, ty), (1., 0., 0.))
            ax, ay = dock._slot_geometry(idx)[1]
            for dx, dy in ((0.0, 0.0), (4.0, 0.0), (0.0, 4.0)):
                x, y = tx + size * (ax + dx), ty + size * (ay + dy)
                packed = (round(y) << 16) | (round(x) & 0xFFFF)
                for hover in (0.0, 1.0):
                    dock._hover_t = [hover] * 8
                    self.assertEqual(dock._hit(packed), idx)
        for path, *_ in dock._geometry.values():
            path.Dispose()

    def test_home_and_svg_stay_centered_through_hover_switch(self):
        # Identical brightness masks are not expected under reflected light.
        # Compare the bright icon bounds, excluding the colored sector edges.
        def icons(image):
            bounds = []
            for x, y in ((200, 64), (296, 104)):
                region = image.crop((x - 24, y - 24, x + 25, y + 25))
                mask = region.getchannel("G").point(lambda value: 255 if value > 150 else 0)
                bounds.append(mask.getbbox())
            return bounds

        idle = icons(render_review_png(None))
        self.assertEqual(idle[0], (8, 8, 41, 41))
        self.assertIsNotNone(idle[1])
        for t in (0., .25, .5, .75, 1.):
            image = render_review_png(None, transition=[1. - t, t] + [0.] * 6)
            self.assertEqual(icons(image), idle)

    def test_hotkey_reloads_and_wraps_only_between_keys(self):
        d = ring._load_gdip()
        dock = ring.RingDock(0)
        bitmap = d["Bitmap"](400, 400)
        dock._graphics = d["Graphics"].FromImage(bitmap)
        try:
            with patch.object(ring, "read_settings", side_effect=[
                {}, {"hotkey": "ctrl+shift+f12"}, {"hotkey": "ctrl+alt+shift+win+backspace"}
            ]), patch.object(ring, "_system_motion", return_value=True):
                dock._load_anim()
                self.assertEqual(dock._hotkey_lines(), ("Alt + X",))
                dock._load_anim()
                self.assertEqual("".join(dock._hotkey_lines()).replace(" ", ""), "Ctrl+Shift+F12")
                dock._load_anim()
                lines = dock._hotkey_lines()
                self.assertEqual(len(lines), 2)
                self.assertTrue(lines[0].endswith("+"))
                self.assertEqual("".join(lines), "Ctrl+Alt+Shift+Win+Backspace")
                for line in lines:
                    size = dock._graphics.MeasureString(line, dock._font(), d["PointF"](0., 0.),
                                                       dock._string_format())
                    self.assertLessEqual(size.Width, 112)
        finally:
            dock._release()
            bitmap.Dispose()

    def test_review_image_is_transparent_and_contains_all_eight_slots(self):
        image = render_review_png(None)
        alpha = image.getchannel("A")
        self.assertEqual(image.size, (400, 400))
        self.assertEqual(alpha.getextrema()[0], 0)
        self.assertGreater(alpha.getbbox()[2] - alpha.getbbox()[0], 350)
        self.assertGreater(alpha.getbbox()[3] - alpha.getbbox()[1], 350)
        self.assertGreater(sum(alpha.histogram()[1:]), 30000)

    def test_reflection_fades_on_both_neighbors_and_stops_there(self):
        idle = render_review_png(None)
        hot = render_review_png(None, hover=0)
        for side in (-1, 1):
            # Sample blank parts of the two faces at increasing distances from Home.
            gains = []
            for dx in (65, 75, 85):
                pt = (200 + side * dx, 80)
                gains.append(hot.getpixel(pt)[1] - idle.getpixel(pt)[1])
            self.assertGreater(gains[0], gains[1])
            self.assertGreater(gains[1], gains[2])
            self.assertGreater(gains[2], 0)
            self.assertLess(gains[0], 65)
        # The hub rim can catch light, but the next pair and bottom half cannot.
        for rect in ((0, 170, 110, 230), (290, 170, 400, 230), (0, 230, 400, 400)):
            self.assertEqual(idle.crop(rect).tobytes(), hot.crop(rect).tobytes())

    def test_center_cancels_and_open_arc_has_no_hub(self):
        dock = ring.RingDock(0)
        dock._slots = [ring.Slot(ring.HOME, "主页", "home", is_home=True)]
        center = (200 << 16) | 200
        try:
            self.assertEqual(dock._hit(center), -1)
            with patch.object(dock, "_begin_close") as close:
                dock._on_click(center)
                close.assert_called_once_with()
        finally:
            dock._reset_arc_layout()
        with patch.object(ring.RingDock, "_paint_hub") as paint:
            arc = render_review_png(None, hover=0, edge=True)
            paint.assert_not_called()
            self.assertGreater(arc.width, arc.height * 4)
            self.assertEqual(arc.getchannel("A").getextrema(), (0, 255))


if __name__ == "__main__":
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(RingStyleTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    raise SystemExit(not result.wasSuccessful())
