"""隔离验证桌面启动交接和单实例回环唤醒。"""

import io
import json
import os
import socket
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "shell"))

from desktop_lifecycle import DesktopInstance, MainWindowStartup, WindowsInstancePlatform


class MainWindowStartupTests(unittest.TestCase):
    def test_idle_timeout_only_creates_a_hidden_window(self):
        startup = MainWindowStartup()
        shown = Mock()
        self.assertFalse(startup.wait_for_window(hidden=True, preload_after=0))
        self.assertEqual(startup.page_ready(False, shown), (False, None))
        shown.assert_not_called()
        self.assertTrue(startup.request_show())
        shown.assert_called_once()

    def test_show_requests_coalesce_and_survive_a_panel_request(self):
        startup = MainWindowStartup()
        shown = []
        self.assertTrue(startup.request_show())
        self.assertTrue(startup.request_show())
        self.assertFalse(startup.request_panel(False))
        self.assertTrue(startup.wait_for_window(hidden=True))
        self.assertEqual(startup.page_ready(True, lambda: shown.append(True)), (False, False))
        self.assertEqual(shown, [])
        self.assertTrue(startup.request_show())
        self.assertEqual(shown, [True])

    def test_show_during_hidden_window_creation_is_delivered_at_page_ready(self):
        startup = MainWindowStartup()
        self.assertFalse(startup.request_panel(False))
        self.assertFalse(startup.wait_for_window(hidden=True))
        self.assertFalse(startup.request_panel(True))
        self.assertTrue(startup.request_show())
        self.assertTrue(startup.request_show())
        self.assertFalse(startup.request_panel(False))
        self.assertEqual(startup.page_ready(False, self.fail), (True, True))
        self.assertEqual(startup.page_ready(False, self.fail), (False, None))

    def test_quit_releases_waiter_without_creating_a_window(self):
        startup = MainWindowStartup()
        result = []
        waiter = threading.Thread(
            target=lambda: result.append(startup.wait_for_window(hidden=True)),
            daemon=True,
        )
        waiter.start()
        self.assertTrue(startup.request_quit())
        waiter.join(timeout=1)
        self.assertEqual(result, [None])
        self.assertFalse(startup.request_show())
        self.assertFalse(startup.request_panel(True))
        self.assertEqual(startup.page_ready(False, self.fail), (False, None))

    def test_quit_during_creation_destroys_only_after_native_window_is_ready(self):
        startup = MainWindowStartup()
        self.assertTrue(startup.wait_for_window(hidden=False))
        self.assertTrue(startup.request_quit())
        self.assertFalse(startup.claim_window_destroy())
        startup.window_shown()
        self.assertTrue(startup.claim_window_destroy())
        self.assertFalse(startup.claim_window_destroy())
        self.assertFalse(startup.request_quit())


class InstancePlatform:
    """在真实回环连接测试中替代 Win32 内核对象。"""

    def __init__(self, primary):
        self.primary = primary
        self.released = []

    def claim(self):
        return "handle", self.primary

    def release(self, handle):
        self.released.append(handle)

    def pid_alive(self, pid):
        return pid == os.getpid()


class DesktopInstanceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.registry = Path(temporary.name) / "instance.json"
        self.messages = []

    def instance(self, primary):
        return DesktopInstance(self.registry, self.messages.append, InstancePlatform(primary))

    def test_wake_before_app_exists_and_close_owned_registration(self):
        startup = MainWindowStartup()
        with self.instance(primary=True) as primary:
            self.assertTrue(primary.claim())
            primary.publish(startup.request_show)
            record = json.loads(self.registry.read_text(encoding="utf-8"))
            with self.instance(primary=False) as secondary:
                self.assertFalse(secondary.claim())
                self.assertEqual(secondary.platform.released, ["handle"])
                for _ in range(2):
                    self.assertTrue(secondary.wake(self.fail, timeout=2))
            self.assertTrue(startup.wait_for_window(hidden=True))
            self.assertEqual(startup.page_ready(True, self.fail), (False, None))
        self.assertEqual(primary.platform.released, ["handle"])
        self.assertFalse(self.registry.exists())
        with self.assertRaises(OSError):
            socket.create_connection(("127.0.0.1", record["wake"]), timeout=0.2)

    def test_malformed_registration_uses_window_fallback(self):
        self.registry.write_text('{"wake": "invalid", "pid": 123}', encoding="utf-8")
        with self.instance(primary=False) as secondary:
            self.assertFalse(secondary.claim())
            self.assertTrue(secondary.wake(lambda: True, timeout=0.02))
        self.assertTrue(self.registry.exists())

    def test_stale_record_on_reused_port_does_not_wake_or_delete_new_owner(self):
        calls = []
        with self.instance(primary=True) as primary:
            self.assertTrue(primary.claim())
            primary.publish(lambda: calls.append(True) or True)
            record = json.loads(self.registry.read_text(encoding="utf-8"))
            record["token"] = "a" * 32 if record["token"] != "a" * 32 else "b" * 32
            self.registry.write_text(json.dumps(record), encoding="utf-8")
            with self.instance(primary=False) as secondary:
                self.assertFalse(secondary.claim())
                self.assertTrue(secondary.wake(lambda: True, timeout=0.1))
            self.assertEqual(calls, [])
        self.assertEqual(json.loads(self.registry.read_text(encoding="utf-8")), record)

    @unittest.skipUnless(sys.platform == "win32", "requires Win32")
    def test_windows_handle_controls_claim_and_reclaim(self):
        platform = WindowsInstancePlatform(f"Local\\Zen-Dock-Test-{uuid4().hex}")
        self.assertTrue(platform.pid_alive(os.getpid()))
        with DesktopInstance(self.registry, self.messages.append, platform) as primary:
            self.assertTrue(primary.claim())
            with DesktopInstance(self.registry, self.messages.append, platform) as secondary:
                self.assertFalse(secondary.claim())
        with DesktopInstance(self.registry, self.messages.append, platform) as successor:
            self.assertTrue(successor.claim())


@unittest.skipUnless(sys.platform == "win32", "desktop module requires Win32")
class DesktopStartupIntegrationTests(unittest.TestCase):
    def test_startup_log_handles_redirected_windows_output(self):
        import desktop

        for encoding, expected in (("cp1252", r"\u7aef\u53e3"), ("utf-8", "端口")):
            with self.subTest(encoding=encoding), io.TextIOWrapper(io.BytesIO(), encoding=encoding) as out:
                with patch.object(sys, "stdout", out):
                    desktop.log("端口 7717")
                self.assertIn(expected + " 7717", out.buffer.getvalue().decode(encoding))

    def test_hotkey_and_ring_do_not_wait_for_hub(self):
        import desktop
        startup = MainWindowStartup()
        args = SimpleNamespace(port=1, host="127.0.0.1", hidden=True, auto_close=0)
        warmed = threading.Event()
        def check_hub(port):
            register.assert_called_once()
            self.assertTrue(warmed.wait(2))
            return {"ok": True}
        with (
            patch.object(desktop.App, "start_hotkey") as register,
            patch.object(desktop, "read_settings", return_value={}),
            patch.object(desktop, "warm_ring_backend", side_effect=lambda app: warmed.set()),
            patch.object(desktop, "port_open", return_value=True),
            patch.object(desktop, "hub_health", side_effect=check_hub),
            patch.object(desktop, "run_webview") as view,
            patch.object(desktop, "alert"),
        ):
            self.assertEqual(desktop.run_desktop(args, startup), 0)
            self.assertTrue(view.call_args.args[1].hub_ready.is_set())

    def test_first_webview_is_created_on_caller_thread_and_drains_late_wake(self):
        import desktop

        class Event:
            def __iadd__(self, callback):
                self.callback = callback
                return self

        startup = MainWindowStartup()
        startup.request_panel(True)
        owner = threading.get_ident()
        window = SimpleNamespace(events=SimpleNamespace(
            before_show=Event(), shown=Event(), loaded=Event(), closing=Event(),
        ), native=Mock())
        window.native.Handle.ToInt64.return_value = 123

        def create_window(*_, hidden, **_options):
            self.assertTrue(hidden)
            self.assertEqual(threading.get_ident(), owner)
            requester = threading.Thread(target=startup.request_show)
            requester.start()
            requester.join()
            return window

        def start(**_options):
            self.assertEqual(threading.get_ident(), owner)
            window.events.before_show.callback()
            window.events.shown.callback()
            window.events.loaded.callback()

        args = SimpleNamespace(host="127.0.0.1", port=1, hidden=True, auto_close=0)
        with (
            tempfile.TemporaryDirectory() as temporary,
            patch.object(desktop, "WEBVIEW_DATA", Path(temporary)),
            patch.object(desktop, "read_settings", return_value={}),
            patch.object(desktop, "warm_ring_backend"),
            patch.object(desktop, "load_clr"),
            patch.object(desktop, "user32") as native,
            patch.object(desktop, "log"),
        ):
            native.GetWindowLongW.return_value = desktop.WS_EX_NOACTIVATE | desktop.WS_EX_APPWINDOW
            app = desktop.App(args.port, args.host, startup)
            app.tray.ensure = Mock()
            app.start_hotkey = Mock()
            app._initial_main_rect = Mock(return_value=(0, 0, 1280, 860))
            app._paint_form_backdrop = Mock()
            app._main_visible_now = Mock(return_value=False)
            app._show_main_ready = Mock()
            app.open_dock = Mock()
            webview = SimpleNamespace(create_window=Mock(side_effect=create_window), start=start)
            desktop.run_webview(args, app, webview)

        webview.create_window.assert_called_once()
        self.assertFalse(webview.create_window.call_args.kwargs["focus"])
        self.assertTrue(window.focus)
        self.assertEqual([args.args for args in native.EnableWindow.call_args_list], [(123, False), (123, True)])
        self.assertEqual([args.args[-1] for args in native.SetWindowLongW.call_args_list], [
            desktop.WS_EX_NOACTIVATE | desktop.WS_EX_TOOLWINDOW, desktop.WS_EX_APPWINDOW,
        ])
        app._show_main_ready.assert_called_once()
        app.open_dock.assert_called_once_with(force_panel=True)

    def test_preload_setting_selects_idle_timeout_or_on_demand(self):
        import desktop

        args = SimpleNamespace(hidden=True, auto_close=0)
        for settings, timeout in [({}, desktop.HOME_PRELOAD_DELAY), ({"preloadHome": False}, None)]:
            with self.subTest(settings=settings), patch.object(desktop, "read_settings", return_value=settings):
                app = Mock()
                app.startup.wait_for_window.return_value = None
                webview = Mock()
                desktop.run_webview(args, app, webview)
                app.tray.ensure.assert_called_once_with(app)
                app.startup.wait_for_window.assert_called_once_with(hidden=True, preload_after=timeout)
                webview.create_window.assert_not_called()

    def test_first_show_samples_before_reveal_and_reuses_visible_palette(self):
        import desktop

        order = []
        with (
            patch.object(desktop, "read_settings", return_value={}),
            patch.object(desktop, "user32"), patch.object(desktop, "log"),
        ):
            app = desktop.App(1, "127.0.0.1", MainWindowStartup())
            app.main = Mock()
            app.main.show.side_effect = lambda: order.append("show")
            app.main_hwnd = Mock(return_value=123)
            app._window_region_rect = Mock(return_value=(20, 40, 900, 600))
            app._sample_palette = Mock(side_effect=lambda *_: order.append("sample") or {"bg": "#112233"})
            app._apply_web_theme = Mock(side_effect=lambda *_: order.append("theme"))
            app._paint_form_backdrop = Mock()
            app.call_main_js = Mock()
            app._main_visible_now = Mock(return_value=True)
            app.startup.page_ready(False, app._show_main_ready)
            app.show_main()
            app.show_main()
            self.assertEqual(order, ["sample", "theme", "show", "show"])
            app._sample_palette.assert_called_once_with("main", (20, 40, 900, 600))


if __name__ == "__main__":
    unittest.main()
