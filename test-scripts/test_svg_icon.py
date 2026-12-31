"""Offscreen regression tests for the Windows SVG icon renderer."""

import io
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "shell"))
from svg_icon import render_svg


@unittest.skipUnless(sys.platform == "win32", "Direct2D requires Windows")
class SvgIconTests(unittest.TestCase):
    def image(self, svg, size=64, color="#55cc11"):
        result = Image.open(io.BytesIO(render_svg(svg, size, color)))
        self.assertEqual((result.format, result.mode, result.size), ("PNG", "RGBA", (size, size)))
        return result

    def test_viewbox_current_color_and_transparency(self):
        svg = ('<svg xmlns="http://www.w3.org/2000/svg" width="140" height="70" '
               'viewBox="-10 5 20 10"><path fill="currentColor" d="M-10 5h20v10h-20Z"/></svg>')
        with ThreadPoolExecutor(max_workers=1) as worker:
            icon = worker.submit(self.image, svg).result()
        self.assertEqual(icon.getbbox(), (0, 16, 64, 48))
        self.assertEqual(icon.getpixel((32, 32)), (85, 204, 17, 255))

    def test_dimensions_and_inherited_stroke(self):
        svg = ('<svg width="10px" height="20"><g color="#ff0000" fill="none" '
               'style="stroke:currentColor;stroke-width:2;stroke-opacity:0.5">'
               '<path d="M0 10h10"/></g></svg>')
        icon = self.image(svg, 40)
        self.assertEqual(icon.getbbox(), (10, 18, 30, 22))
        red, green, blue, alpha = icon.getpixel((20, 20))
        self.assertEqual((red, green, blue), (255, 0, 0))
        self.assertIn(alpha, (127, 128))

    def test_internal_gradient_and_clip(self):
        svg = ('<svg viewBox="0 0 64 64"><defs><linearGradient id="paint">'
               '<stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#00f"/>'
               '</linearGradient><clipPath id="edge"><circle cx="32" cy="32" r="25"/>'
               '</clipPath></defs><rect width="64" height="64" fill="url(#paint)" '
               'clip-path="url(#edge)"/></svg>')
        icon = self.image(svg)
        self.assertEqual(icon.getpixel((0, 0))[3], 0)
        self.assertGreater(icon.getpixel((16, 32))[0], icon.getpixel((16, 32))[2])
        self.assertGreater(icon.getpixel((48, 32))[2], icon.getpixel((48, 32))[0])

    def test_internal_shape_reference(self):
        icon = self.image('<svg viewBox="0 0 32 32"><defs><circle id="dot" cx="8" cy="8" '
                          'r="4"/></defs><use href="#dot" x="8" y="8"/></svg>', 32)
        self.assertEqual(icon.getbbox(), (12, 12, 20, 20))

    def test_rejections(self):
        for svg in [
                "<svg><script/></svg>", '<svg onload="x"/>',
                '<svg><image href="https://example.com/p.png"/></svg>',
                '<svg><use href="external.svg#shape"/></svg>',
                '<svg><path style="fill:url(https://example.com/x)"/></svg>',
                '<!DOCTYPE svg><svg/>', '<svg>' + '雪' * 23000 + '</svg>',
                '<svg><g id="a"><use href="#a"/></g></svg>',
                '<svg><path stroke="url(#missing)"/></svg>',
                '<svg viewBox="0 0 0 1"/>', '<svg/>']:
            with self.subTest(svg=svg[:100]):
                with self.assertRaises(ValueError):
                    render_svg(svg, 32, "#123456")


if __name__ == "__main__":
    unittest.main()
