"""桌面单实例、唤醒登记与首次窗口请求。"""

from __future__ import annotations

import ctypes
import json
import os
import socket
import threading
import time
from ctypes import wintypes
from pathlib import Path
from uuid import uuid4


class WindowsInstancePlatform:
    """命名内核对象的寿命由句柄决定，进程异常退出也会释放。"""

    def __init__(self, mutex_name="Local\\Zen-Dock-Shell"):
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel32.GetExitCodeProcess.restype = wintypes.BOOL
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL
        self.kernel32 = kernel32
        self.mutex_name = mutex_name

    def claim(self):
        # Local\ 把单实例范围限制在当前登录会话。
        ctypes.set_last_error(0)
        handle = self.kernel32.CreateMutexW(None, False, self.mutex_name)
        error = ctypes.get_last_error()
        if not handle:
            raise ctypes.WinError(error)
        return handle, error != 183  # ERROR_ALREADY_EXISTS

    def release(self, handle):
        self.kernel32.CloseHandle(handle)

    def pid_alive(self, pid):
        handle = self.kernel32.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        try:
            code = wintypes.DWORD()
            return bool(self.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
        finally:
            self.release(handle)


class DesktopInstance:
    def __init__(self, registry: Path, log, platform=None):
        self.registry = registry
        self.log = log
        self.platform = platform
        self._handle = None
        self._listener = None
        self._worker = None
        self._record = None
        self._closing = threading.Event()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def claim(self) -> bool:
        try:
            if self.platform is None:
                self.platform = WindowsInstancePlatform()
            self._handle, primary = self.platform.claim()
            if not primary:
                # 次实例不应在前一实例退出后继续持有命名对象。
                self.platform.release(self._handle)
                self._handle = None
            return primary
        except OSError as error:
            self.log(f"单实例检测失败（放行）：{error}")
            return True

    def _read_record(self) -> dict:
        try:
            data = json.loads(self.registry.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def publish(self, request_show) -> None:
        if self._handle is None:
            return
        # 先监听再原子登记，唤醒请求可能在 Hub 或 WebView2 启动前到达。
        listener = None
        token = uuid4().hex
        temporary = self.registry.with_name(f"{self.registry.name}.tmp")
        try:
            listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            listener.bind(("127.0.0.1", 0))
            listener.listen(4)
            listener.settimeout(0.25)
            record = {"pid": os.getpid(), "wake": listener.getsockname()[1], "token": token}
            temporary.write_text(json.dumps(record) + "\n", encoding="utf-8")
            temporary.replace(self.registry)
        except OSError as error:
            if listener is not None:
                listener.close()
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
            self.log(f"登记唤醒端口失败：{error}")
            return

        self._record = record
        self._listener = listener
        self._worker = threading.Thread(
            target=self._serve, args=(listener, token, request_show), daemon=True,
            name="zd-wake",
        )
        self._worker.start()
        self.log(f"单实例唤醒口 127.0.0.1:{record['wake']}")

    def _serve(self, listener, token, request_show):
        show = f"show {token}".encode("ascii")
        while not self._closing.is_set():
            try:
                conn, _ = listener.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            with conn:
                try:
                    conn.settimeout(1.5)
                    with conn.makefile("rb") as stream:
                        command = stream.readline(64).strip()
                    response = b"?\n"
                    if command in (show, b"show") and request_show():
                        self.log("收到唤醒请求，显示主窗口")
                        response = b"ok\n"
                    elif command == b"ping":
                        response = b"ok\n"
                    conn.sendall(response)
                except Exception as error:
                    self.log(f"处理唤醒请求失败：{error}")

    def wake(self, restore_window, timeout: float = 4.0) -> bool:
        deadline = time.monotonic() + timeout
        while (remaining := deadline - time.monotonic()) > 0:
            info = self._read_record()
            port, pid, token = info.get("wake"), info.get("pid"), info.get("token")
            valid_token = token is None or (
                isinstance(token, str)
                and len(token) == 32
                and all(digit in "0123456789abcdef" for digit in token)
            )
            if (
                type(port) is int and 1 <= port <= 65535
                and type(pid) is int and 1 <= pid <= 0xFFFFFFFF
                and valid_token and self.platform.pid_alive(pid)
            ):
                command = f"show {token}\n" if token is not None else "show\n"
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=min(remaining, 1.5)) as conn:
                        conn.sendall(command.encode("ascii"))
                        conn.settimeout(min(remaining, 1.0))
                        with conn.makefile("rb") as stream:
                            if stream.readline(8).strip() == b"ok":
                                self.log(f"已通过唤醒口叫起实例 pid={pid}")
                                return True
                except OSError:
                    # 旧登记可能在新实例启动期间仍存在，继续等待新登记。
                    pass
            time.sleep(max(0, min(0.25, deadline - time.monotonic())))
        return restore_window()

    def close(self) -> None:
        self._closing.set()
        if self._listener is not None:
            self._listener.close()
            if self._worker is not threading.current_thread():
                self._worker.join(timeout=2)
            self._listener = None
        try:
            if self._record is not None and self._read_record() == self._record:
                self.registry.unlink(missing_ok=True)
        except OSError as error:
            self.log(f"清理唤醒登记失败：{error}")
        finally:
            if self._handle is not None:
                self.platform.release(self._handle)
                self._handle = None


class MainWindowStartup:
    """合并首次创建前的请求，并把窗口创建留给 Python 主线程。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._requested = threading.Event()
        self._quitting = False
        self._pending_show = False
        self._pending_panel = None
        self._show_window = None
        self._shown = False
        self._destroy_requested = False

    @property
    def quitting(self) -> bool:
        with self._lock:
            return self._quitting

    def request_show(self) -> bool:
        with self._lock:
            if self._quitting:
                return False
            show_window = self._show_window
            if show_window is None:
                self._pending_show = True
                self._requested.set()
                return True
        show_window()
        return True

    def request_panel(self, force_panel: bool) -> bool:
        """若页面已就绪，由调用方立即打开面板。"""
        with self._lock:
            if self._quitting:
                return False
            if self._show_window is not None:
                return True
            self._pending_panel = bool(self._pending_panel or force_panel)
            self._requested.set()
            return False

    def wait_for_window(self, *, hidden: bool, preload_after: float | None = None) -> bool | None:
        """返回首次窗口的可见性，退出已请求时返回 None。"""
        if hidden:
            # 超时只触发后台创建；可见性始终由真正的主页请求决定。
            self._requested.wait(timeout=preload_after)
        with self._lock:
            return None if self._quitting else not hidden or self._pending_show

    def window_shown(self) -> None:
        with self._lock:
            self._shown = True

    def page_ready(self, initially_visible: bool, show_window) -> tuple[bool, bool | None]:
        with self._lock:
            if self._quitting:
                return False, None
            show = self._pending_show and not initially_visible
            panel = self._pending_panel
            self._pending_show = False
            self._pending_panel = None
            self._show_window = show_window
            return show, panel

    def request_quit(self) -> bool:
        with self._lock:
            if self._quitting:
                return False
            self._quitting = True
            self._requested.set()
            return True

    def claim_window_destroy(self) -> bool:
        with self._lock:
            if not self._quitting or not self._shown or self._destroy_requested:
                return False
            self._destroy_requested = True
            return True
