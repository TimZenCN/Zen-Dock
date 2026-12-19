"""Pure/mocked tests for the adaptive desktop palette.

Run without starting Zen-Dock, without reading hub.config.json and without
touching real screen pixels:

    python test-scripts/test_theme.py
"""

from __future__ import annotations

import json
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import unquote

SHELL = Path(__file__).resolve().parent.parent / "shell"
if str(SHELL) not in sys.path:
    sys.path.insert(0, str(SHELL))

import theme  # noqa: E402


NEUTRAL_DARK = [(28, 30, 36)] * 120
NEUTRAL_LIGHT = [(232, 234, 238)] * 120
DARK_BLUE = [(9, 18, 48)] * 120
PASTEL_BLUE = [(132, 158, 212)] * 120
PASTEL_PINK = [(224, 178, 196)] * 120
CHECKER = [(0, 0, 0), (255, 255, 255)] * 60


class PaletteStructureTests(unittest.TestCase):
    def test_exact_handoff_keys_and_colour_format(self):
        palette = theme.palette_from_pixels(DARK_BLUE, "main", windows_dark=False)
        self.assertEqual(set(palette), set(theme.PALETTE_KEYS))
        self.assertIn(palette["mode"], ("light", "dark"))
        for key in ("bg", "panel", "card", "text", "muted", "line", "accent"):
            value = palette[key]
            self.assertRegex(value, r"^#[0-9a-f]{6}$")
            self.assertEqual(value, value.lower())

    def test_compact_fragment_round_trips(self):
        palette = theme.palette_from_pixels(PASTEL_BLUE, "dock", windows_dark=False)
        fragment = theme.theme_fragment(palette)
        self.assertTrue(fragment.startswith("#zd-theme="))
        encoded = fragment[len("#zd-theme="):]
        self.assertIn("%23", encoded)  # the '#' in colours is URL-encoded
        decoded = json.loads(unquote(encoded))
        self.assertEqual(decoded, theme.compact_palette(palette))
        self.assertNotIn(", ", encoded)
        self.assertNotIn(": ", encoded)

        url = theme.with_theme_url("http://127.0.0.1:7717/dock#old", palette)
        self.assertTrue(url.startswith("http://127.0.0.1:7717/dock#zd-theme="))
        self.assertNotIn("old", url)


class ModeSelectionTests(unittest.TestCase):
    def test_light_app_theme_inverts_backdrop_contrast(self):
        dark_wallpaper = theme.palette_from_pixels(
            DARK_BLUE, "main", windows_dark=False
        )
        light_wallpaper = theme.palette_from_pixels(
            NEUTRAL_LIGHT, "main", windows_dark=False
        )
        self.assertEqual(dark_wallpaper["mode"], "light")
        self.assertEqual(light_wallpaper["mode"], "dark")

    def test_windows_dark_theme_has_priority_but_keeps_hue(self):
        on_light = theme.palette_from_pixels(NEUTRAL_LIGHT, "main", windows_dark=True)
        on_dark = theme.palette_from_pixels(DARK_BLUE, "main", windows_dark=True)
        self.assertEqual(on_light["mode"], "dark")
        self.assertEqual(on_dark["mode"], "dark")
        # Varied subdued hues, not one flat default: the two wallpapers produce
        # different accents/backgrounds while staying dark.
        self.assertNotEqual(on_light["accent"], on_dark["accent"])
        self.assertNotEqual(on_light["bg"], on_dark["bg"])

    def test_mixed_and_unavailable_use_safe_dark_fallback(self):
        mixed = theme.palette_from_pixels(CHECKER, "main", windows_dark=False)
        empty = theme.palette_from_pixels([], "main", windows_dark=False)
        self.assertEqual(mixed["mode"], "dark")
        self.assertEqual(empty["mode"], "dark")

    def test_hidden_theme_unavailable_is_safe(self):
        palette = theme.fallback_palette("dock", windows_dark=None)
        self.assertEqual(set(palette), set(theme.PALETTE_KEYS))
        self.assertEqual(palette["mode"], "dark")


class HueSelectionTests(unittest.TestCase):
    def test_neutral_backdrop_gets_distinct_surface_identity(self):
        palettes = {
            name: theme.palette_from_pixels([(128, 128, 128)] * 40, name, False)
            for name in ("main", "dock", "ring")
        }
        accents = [palette["accent"] for palette in palettes.values()]
        self.assertEqual(len(set(accents)), 3)
        for name, palette in palettes.items():
            hue = theme.rgb_to_hls(palette["accent"])[0] * 360.0
            self.assertLess(
                theme.circular_hue_distance(hue, theme.IDENTITY_HUES[name]), 35.0
            )

    def test_chromatic_wallpaper_supplies_hue(self):
        stats = theme.analyze_pixels(PASTEL_BLUE, "main")
        self.assertEqual(stats["hue_source"], "sample")
        self.assertLess(theme.circular_hue_distance(stats["hue"], 222.0), 18.0)
        palette = theme.palette_from_pixels(PASTEL_BLUE, "main", False)
        accent_hue = theme.rgb_to_hls(palette["accent"])[0] * 360.0
        self.assertLess(theme.circular_hue_distance(accent_hue, stats["accent_hue"]), 4.0)

    def test_saturated_noise_is_not_amplified(self):
        # Mostly neutral plus a few neon-magenta pixels.  Coverage is below the
        # chromatic threshold, so identity must win rather than neon noise.
        pixels = [(128, 128, 128)] * 100 + [(255, 0, 255)] * 4
        stats = theme.analyze_pixels(pixels, "ring")
        self.assertLess(stats["chromatic_fraction"], 0.07)
        self.assertEqual(stats["hue_source"], "identity")
        palette = theme.palette_from_pixels(pixels, "ring", False)
        accent_hue = theme.rgb_to_hls(palette["accent"])[0] * 360.0
        self.assertLess(
            theme.circular_hue_distance(accent_hue, theme.IDENTITY_HUES["ring"]), 5.0
        )
        self.assertGreater(theme.circular_hue_distance(accent_hue, 300.0), 20.0)

    def test_one_isolated_saturated_cluster_does_not_win(self):
        pixels = (
            [(190, 205, 220)] * 100          # many quiet blue-greys
            + [(255, 0, 0)] * 12             # a smaller loud red patch
        )
        stats = theme.analyze_pixels(pixels, "main")
        self.assertEqual(stats["hue_source"], "sample")
        self.assertLess(theme.circular_hue_distance(stats["hue"], 207.0), 22.0)
        self.assertGreater(theme.circular_hue_distance(stats["hue"], 0.0), 60.0)


class ContrastTests(unittest.TestCase):
    SAMPLES = {
        "neutral-dark": NEUTRAL_DARK,
        "neutral-light": NEUTRAL_LIGHT,
        "dark-blue": DARK_BLUE,
        "pastel-blue": PASTEL_BLUE,
        "pastel-pink": PASTEL_PINK,
        "checker": CHECKER,
        "empty": [],
    }

    def test_normal_text_and_muted_surfaces_meet_4_5(self):
        for sample_name, pixels in self.SAMPLES.items():
            for surface in ("main", "dock", "ring"):
                for windows_dark in (True, False, None):
                    with self.subTest(
                        sample=sample_name, surface=surface, dark=windows_dark
                    ):
                        palette = theme.palette_from_pixels(
                            pixels, surface, windows_dark
                        )
                        for surface_key in ("bg", "panel", "card"):
                            self.assertGreaterEqual(
                                theme.contrast_ratio(
                                    palette["text"], palette[surface_key]
                                ),
                                4.5,
                            )
                            self.assertGreaterEqual(
                                theme.contrast_ratio(
                                    palette["muted"], palette[surface_key]
                                ),
                                4.5,
                            )
                            self.assertGreaterEqual(
                                theme.contrast_ratio(
                                    palette["accent"], palette[surface_key]
                                ),
                                4.5,
                            )

    def test_ring_foreground_after_compositing_and_semantics(self):
        for pixels in (DARK_BLUE, NEUTRAL_LIGHT, PASTEL_PINK):
            for windows_dark in (True, False):
                palette = theme.palette_from_pixels(pixels, "ring", windows_dark)
                stats = theme.analyze_pixels(pixels, "ring")
                roles = theme.ring_colors(palette, stats)
                backdrop = theme._worst_text_backdrop(roles["mode"], stats)
                alpha = roles["fill_alpha"]
                self.assertGreaterEqual(alpha, 0.9)
                self.assertLessEqual(alpha, 1.0)

                checks = (
                    ("text", "sector"),
                    ("text_hover", "sector_hover"),
                    ("text_running", "sector_running"),
                    ("text_home", "sector_home"),
                    ("text_err", "sector_err"),
                    ("ico", "sector"),
                    ("ico_hover", "sector_hover"),
                )
                for fg_key, fill_key in checks:
                    effective = theme.composite_hex(roles[fill_key], backdrop, alpha)
                    self.assertGreaterEqual(
                        theme.contrast_ratio(roles[fg_key], effective),
                        4.5,
                        f"{fg_key} over {fill_key} ({palette['mode']})",
                    )

                # Semantic hues survive the contrast lift; they must not turn
                # into generic black/white text.
                running_hue = theme.rgb_to_hls(roles["text_running"])[0] * 360.0
                error_hue = theme.rgb_to_hls(roles["text_err"])[0] * 360.0
                self.assertLess(
                    theme.circular_hue_distance(running_hue, 130.0), 45.0
                )
                self.assertLess(theme.circular_hue_distance(error_hue, 0.0), 35.0)

    def test_ring_fallback_without_sample_is_still_usable(self):
        palette = theme.fallback_palette("ring")
        roles = theme.ring_colors(palette, None)
        backdrop = theme._worst_text_backdrop(palette["mode"], None)
        effective = theme.composite_hex(
            roles["sector"], backdrop, roles["fill_alpha"]
        )
        self.assertGreaterEqual(theme.contrast_ratio(roles["text"], effective), 4.5)
        self.assertGreaterEqual(roles["fill_alpha"], 0.9)

    def test_hovered_ring_roles_keep_text_contrast_after_compositing(self):
        backgrounds = {
            "text": ("sector", "sector_hover", "sector_busy", "sector_busy_hover"),
            "text_running": ("sector_running", "sector_running_hover"),
            "text_home": ("sector_home", "sector_home_hover"),
            "text_err": ("sector_err", "sector_err_hover"),
        }
        for hue in range(0, 360, 5):
            for lightness in (0.2, 0.5, 0.8):
                backdrop = theme.hls_to_hex(hue, lightness, 0.62)
                stats = theme.analyze_pixels([backdrop], "ring")
                for dark in (False, True):
                    palette = theme.palette_from_stats(stats, "ring", dark)
                    roles = theme.ring_colors(palette, stats)
                    for text, fills in backgrounds.items():
                        for fill in fills:
                            for underlying in ("#000000", backdrop, "#ffffff"):
                                effective = theme.composite_hex(
                                    roles[fill], underlying, roles["fill_alpha"]
                                )
                                ratio = theme.contrast_ratio(roles[text], effective)
                                self.assertGreaterEqual(
                                    ratio, theme.MIN_TEXT_CONTRAST,
                                    (hue, lightness, dark, text, fill, underlying),
                                )

    def test_local_dark_patch_gets_two_tone_edge_even_when_background_reads_as_light(self):
        stats = theme.analyze_pixels(["#eeeeee"] * 99 + ["#171b25"], "ring")
        self.assertEqual(stats["classification"], "light")
        palette = theme.palette_from_stats(stats, "ring", windows_dark=True)
        roles = theme.ring_colors(palette, stats, edge_regions=[
            ["#eeeeee"], ["#171b25"], ["#171b25", "#eeeeee"],
        ])
        clear, dark_patch, mixed = roles["outlines"]

        self.assertEqual(clear, ())
        self.assertEqual(len(dark_patch), 1)
        self.assertEqual(len(mixed), 2)
        self.assertGreaterEqual(
            theme.contrast_ratio(*mixed),
            theme.MIN_RING_EDGE_CONTRAST ** 2,
        )
        for backdrop in ("#000000", "#171b25", "#777777", "#eeeeee", "#ffffff"):
            self.assertGreaterEqual(max(theme.contrast_ratio(color, backdrop) for color in mixed),
                                    theme.MIN_RING_EDGE_CONTRAST)

    def test_ring_uses_muted_light_and_dark_fills_based_on_background(self):
        for backdrop, expected in (("#ffffff", "dark"), ("#121217", "light"),
                                   ("#d8e0e1", "dark"), ("#38312c", "light")):
            stats = theme.analyze_pixels([backdrop], "ring")
            for windows_dark in (False, True):
                palette = theme.palette_from_stats(stats, "ring", windows_dark)
                roles = theme.ring_colors(palette, stats, edge_regions=[[backdrop]])
                with self.subTest(backdrop=backdrop, windows_dark=windows_dark):
                    self.assertEqual(roles["mode"], expected)
                    self.assertEqual(roles["outlines"], ((),))
                    for key, value in roles.items():
                        if key.startswith("sector"):
                            channels = theme.hex_to_rgb(value)
                            self.assertLessEqual(max(channels) - min(channels), 40)
                            effective = theme.composite_hex(value, backdrop, roles["fill_alpha"])
                            self.assertGreaterEqual(theme.contrast_ratio(effective, backdrop),
                                                    theme.MIN_RING_EDGE_CONTRAST)


class SamplingTests(unittest.TestCase):
    def test_edge_points_choose_adjacent_grid_cells_after_clipping(self):
        pixels = ["#aaaaaa"] * 12
        pixels[0], pixels[1], pixels[4], pixels[5] = ("#111111", "#222222", "#333333", "#444444")
        with patch.object(theme, "virtual_screen_rect", return_value=(-4, 0, 4, 3)):
            chosen = theme.sample_region_pixels(
                (-6, 0, 6, 3), pixel_reader=lambda _rect, _target: pixels,
                edge_groups=[[(-5, 1)], [(-3, 1)]],
            )
        self.assertEqual(chosen, [[], ["#111111", "#222222", "#333333", "#444444"]])

    def test_clip_rect_handles_negative_multi_monitor_coordinates(self):
        self.assertEqual(
            theme.clip_rect((-2000, -10, 800, 600), (-1920, 0, 3840, 1080)),
            (-1920, 0, 720, 590),
        )
        self.assertEqual(
            theme.clip_rect((5000, 5000, 100, 100), (-1920, 0, 3840, 1080))[2:],
            (0, 0),
        )
        self.assertEqual(
            theme.clip_rect((-100, -50, 200, 100), (0, 0, 1920, 1080)),
            (0, 0, 100, 50),
        )

    def test_bounded_sample_work(self):
        for width, height in ((400, 400), (1280, 860), (3840, 2160), (10000, 500)):
            sample_w, sample_h = theme.bounded_sample_size(width, height)
            self.assertGreaterEqual(sample_w, 1)
            self.assertGreaterEqual(sample_h, 1)
            self.assertLessEqual(sample_w, theme.MAX_SAMPLE_W)
            self.assertLessEqual(sample_h, theme.MAX_SAMPLE_H)
            self.assertLessEqual(sample_w * sample_h, theme.MAX_SAMPLE_PIXELS)

    def test_mocked_region_reader_never_touches_real_pixels(self):
        bounds = (-1920, 0, 3840, 1080)
        calls = []

        def reader(rect, target):
            calls.append((rect, target))
            return [(24, 26, 32)] * (target[0] * target[1])

        with patch.object(theme, "virtual_screen_rect", return_value=bounds):
            palette, stats = theme.palette_for_rect(
                "main",
                (-2000, -10, 800, 600),
                windows_dark=False,
                pixel_reader=reader,
            )
        self.assertEqual(len(calls), 1)
        rect, target = calls[0]
        self.assertEqual(rect, (-1920, 0, 720, 590))
        self.assertLessEqual(target[0] * target[1], theme.MAX_SAMPLE_PIXELS)
        self.assertTrue(stats["available"])
        self.assertEqual(palette["mode"], "light")  # dark region + light app theme
        self.assertEqual(set(palette), set(theme.PALETTE_KEYS))

    def test_unavailable_platform_sample_returns_fallback(self):
        with patch.object(theme, "virtual_screen_rect", return_value=None):
            palette, stats = theme.palette_for_rect(
                "dock", (0, 0, 100, 100), windows_dark=False
            )
        self.assertFalse(stats["available"])
        self.assertEqual(palette["mode"], "dark")


@unittest.skipUnless(sys.platform == "win32", "requires Win32")
class NativeRingTests(unittest.TestCase):
    def test_ring_and_panel_monitor_lookups_use_their_own_structures(self):
        import ctypes
        import desktop
        import ring

        self.assertIs(desktop.user32.GetMonitorInfoW.argtypes[1], ctypes.POINTER(desktop.MONITORINFO))
        self.assertIs(ring._get_monitor_info.argtypes[1], ctypes.POINTER(ring.MONITORINFO))
        self.assertEqual(len(desktop.cursor_anchor(560, 430)), 2)

    def test_edge_snapshot_matches_the_expanded_layout_used_to_reveal(self):
        import ring

        dock = ring.RingDock(port=0)
        dock._slots = [ring.Slot("home", "Home", "home", is_home=True)]
        target = (-ring.CX, 400 - ring.CY, ring.RING_W, ring.RING_H, 1.0, 1)
        bounds = ring.wintypes.RECT(0, 0, 1200, 800)
        with (
            patch.object(dock, "_target_rect", return_value=target),
            patch.object(dock, "_monitor_bounds", return_value=bounds),
            patch.object(dock._snapshot_wake, "wait", side_effect=lambda _: dock._destroyed.set()),
            patch.object(ring, "build_slots", return_value=dock._slots),
            patch.object(theme, "sample_region_pixels", return_value=[["#4060a0"]]) as sample,
            patch.object(dock, "_load_anim"),
            patch.object(dock, "_place") as place,
            patch.object(dock, "_ensure_hit_region"),
            patch.object(dock, "_render"),
            patch.object(dock, "_focus_async"),
            patch.object(dock, "_need_frame", return_value=False),
            patch.object(ring.user32, "ShowWindow"),
            patch.object(ring, "log"),
        ):
            dock._refresh_snapshots()
            dock._resume()

        rect, _ = place.call_args.args
        self.assertNotEqual(rect, target[:4])
        self.assertEqual(sample.call_args.args, (rect,))
        self.assertEqual(sample.call_args.kwargs["max_samples"], 1024)
        groups = list(sample.call_args.kwargs["edge_groups"])
        self.assertEqual(len(groups), 1)
        points = list(groups[0])
        self.assertTrue(points)
        x, y, w, h = rect
        self.assertTrue(all(x <= px < x + w and y <= py < y + h for px, py in points))
        self.assertIsNotNone(dock._arc_slots)
        self.assertIs(dock._ring_colors, dock._palette_snapshot[3])

    def test_sampler_leaves_the_ring_function_signature_intact(self):
        import ctypes
        import ring
        from unittest.mock import Mock

        create_dib = ring.gdi32.CreateDIBSection
        expected_bitmap = create_dib.argtypes[1]
        sampler_user32 = Mock()
        sampler_user32.GetDC.return_value = 0
        load = ctypes.WinDLL
        with patch.object(ctypes, "WinDLL", side_effect=lambda name: (
            sampler_user32 if name == "user32" else load(name)
        )):
            self.assertEqual(theme._Win32Sampler.read((0, 0, 4, 4)), [])
            sampler_user32.GetDC.assert_called_once_with(None)
        self.assertIs(create_dib.argtypes[1], expected_bitmap)
        expected_bitmap.from_param(ctypes.byref(ring.BITMAPINFO()))

    def test_first_frame_failure_can_recreate_and_render(self):
        import ring

        ready = threading.Event()
        dock = ring.RingDock(port=0)
        dock.visible = False
        dock.motion = "off"
        render = dock._render

        def render_and_report():
            render()
            ready.set()

        with (
            patch.object(ring, "log"),
            patch.object(ring, "build_slots", return_value=[ring.Slot("home", "Home", "home", is_home=True)]),
            patch.object(dock, "_load_anim"),
            patch.object(theme, "sample_region_pixels", return_value=[[(30, 40, 50)]]),
        ):
            with patch.object(dock, "_render", side_effect=RuntimeError("synthetic first-frame failure")):
                dock.show()
                dock._thread.join(timeout=8)
                self.assertFalse(dock._thread.is_alive())
                self.assertEqual(dock.hwnd, 0)
                self.assertNotIn(dock._class_name, dock._registered_callbacks)
            try:
                with patch.object(dock, "_render", side_effect=render_and_report):
                    dock.show()
                    self.assertTrue(ready.wait(timeout=8), "retry did not complete a real GDI frame")
                    self.assertTrue(ring.user32.IsWindow(dock.hwnd))
            finally:
                dock.destroy()
                dock._thread.join(timeout=8)
            self.assertFalse(dock._thread.is_alive())
            self.assertNotIn(dock._class_name, dock._registered_callbacks)


if __name__ == "__main__":
    unittest.main(verbosity=2)
