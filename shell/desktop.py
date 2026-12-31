"""Zen-Dock 桌面窗口外壳。

用法（正常从 zen-dock-window.bat 启动，不用手敲）：
    .venv\\Scripts\\pythonw.exe shell\\desktop.py
    .venv\\Scripts\\pythonw.exe shell\\desktop.py --port 7718
    .venv\\Scripts\\pythonw.exe shell\\desktop.py --hidden      # 静默进托盘（开机自启用）

行为：
1. 注册全局热键，预热圆环，同时核对本机 Zen-Dock hub 的身份。
2. 端口空闲时拉起 `node index.mjs --no-open`，等待健康检查就绪。
3. 打开主页；--hidden 时先进入托盘，空闲时预加载隐藏主页。
4. 后端就绪前可唤出圆环，执行请求等身份确认后再发送。
5. 窗口关掉之后，只清理自己拉起来的那个 node 进程。

为什么显式指定 storage_path：pywebview 默认 private_mode=True，用临时目录做
WebView2 的 user data folder，在某些会话里初始化会直接抛 E_ABORT (0x80004004)。
固定到项目内目录就正常了。
"""

from __future__ import annotations

import argparse
import ctypes
import hashlib
import http.client
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
from contextlib import contextmanager
from ctypes import wintypes
from pathlib import Path

import theme
from desktop_lifecycle import DesktopInstance, MainWindowStartup, WindowsInstancePlatform
from hotkey import HotkeyListener
from runtime_paths import ASSETS, CONFIG, DATA_ROOT, DEFAULT_DATA, FROZEN, ROOT, SHELL_DATA
from windows_clr import load_clr

ICON = ASSETS / "shell" / "icon.ico"
ICON_PNG = ASSETS / "shell" / "icon.png"
WEBVIEW_DATA = DATA_ROOT / ".webview"
SERVER_LOG = SHELL_DATA / "server.log"
DESKTOP_LOG = SHELL_DATA / "desktop.log"
INSTANCE_FILE = SHELL_DATA / "instance.json"

IS_WIN = os.name == "nt"
NO_WINDOW = subprocess.CREATE_NO_WINDOW if IS_WIN else 0

DOCK_W, DOCK_H = 560, 430      # 面板形态
# 和 lib/panel-ui.js 的 --graphite 同步，WebView2 首帧之前也使用页面底色。
GRAPHITE_BG = "#191a1e"
# 圆环形态的窗口、几何、配色全部在 ring.py 里 —— 它自己开分层窗口自绘，
# 不走 pywebview。这里不再保留 RING_* 常量，免得两份几何各改一半。
MAIN_TITLE = "Zen-Dock"
DOCK_TITLE = "Zen-Dock 快速启动"
SW_RESTORE = 9
SW_MINIMIZE = 6
SW_HIDE = 0
HOME_PRELOAD_DELAY = 1.0  # 先让托盘、热键和圆环就绪，显式打开会提前结束等待。
GWL_EXSTYLE = -20
WS_EX_NOACTIVATE = 0x08000000
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_APPWINDOW = 0x00040000

# 无边框窗口的缩放方向。值用的是系统的 HTxxx 命中码，现在只当方向白名单使
# （真正算新矩形的是 App.resize_to，因为系统拖边循环在 WebView2 上收不到
# mousemove，见 begin_drag 的注释）。
HT_LEFT, HT_RIGHT, HT_TOP = 10, 11, 12
HT_TOPLEFT, HT_TOPRIGHT, HT_BOTTOM = 13, 14, 15
HT_BOTTOMLEFT, HT_BOTTOMRIGHT = 16, 17
HT_DIRS = {
    "w": HT_LEFT, "e": HT_RIGHT, "n": HT_TOP, "s": HT_BOTTOM,
    "nw": HT_TOPLEFT, "ne": HT_TOPRIGHT, "sw": HT_BOTTOMLEFT, "se": HT_BOTTOMRIGHT,
}

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
kernel32.SetDllDirectoryW.argtypes = [wintypes.LPCWSTR]
kernel32.SetDllDirectoryW.restype = wintypes.BOOL
gdi32 = ctypes.windll.gdi32

# Explicit signatures: these handles are 64-bit pointers and silently
# truncating one makes IsWindowVisible/GetWindowRect lie about visibility.
user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindow.restype = wintypes.BOOL
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsWindowVisible.restype = wintypes.BOOL
user32.IsIconic.argtypes = [wintypes.HWND]
user32.IsIconic.restype = wintypes.BOOL
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.GetWindowRect.restype = wintypes.BOOL
user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
user32.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.LONG]
user32.EnableWindow.argtypes = [wintypes.HWND, wintypes.BOOL]


def setup_logging() -> None:
    """pythonw 下没有控制台。

    坑：pythonw 的 sys.stdout 不一定是 None，也可能是个"写入不报错但也不落盘"的
    黑洞对象，所以试写判断不可靠。直接看可执行文件名最稳——pythonw 就强制落文件。
    """
    headless = Path(sys.executable).name.lower().startswith("pythonw")
    if not headless and sys.stdout is not None:
        try:
            sys.stdout.write("")
            sys.stdout.flush()
            return
        except Exception:
            pass
    SHELL_DATA.mkdir(parents=True, exist_ok=True)
    f = open(DESKTOP_LOG, "a", encoding="utf-8", buffering=1)
    sys.stdout = f
    sys.stderr = f


def log(msg: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    try:
        print(line, flush=True)
    except UnicodeEncodeError:
        # Redirected stdout can use a legacy Windows code page. A diagnostic
        # message must not turn a successful startup into a launch failure.
        print(line.encode("ascii", "backslashreplace").decode("ascii"), flush=True)


def alert(title: str, text: str) -> None:
    """没有控制台时的错误提示，用系统原生消息框，不依赖 tkinter。"""
    log(f"ALERT {title}: {text}")
    if not IS_WIN:
        return
    try:
        ctypes.windll.user32.MessageBoxW(0, text, title, 0x10)
    except Exception:
        pass


def port_open(port: int, host: str = "127.0.0.1", timeout: float = 0.3) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(timeout)
        return s.connect_ex((host, port)) == 0


def hub_health(port: int) -> dict | None:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=0.5)
    try:
        connection.request("GET", "/health")
        response = connection.getresponse()
        if response.status != 200:
            return None
        health = json.loads(response.read(4096))
        config_path = str(CONFIG)
        if IS_WIN:
            config_path = config_path.lower()
        identity = hashlib.sha256(config_path.encode("utf-8")).hexdigest()
        if (isinstance(health, dict) and health.get("ok") is True
                and health.get("product") == "zen-dock" and health.get("configId") == identity):
            return health
    except (OSError, ValueError, http.client.HTTPException):
        pass
    finally:
        connection.close()
    return None


def node_command() -> str | None:
    if FROZEN:
        node = ROOT / "node.exe"
        return str(node) if node.is_file() else None
    return shutil.which("node")


@contextmanager
def external_dll_search():
    # Node and the tools it launches use Windows' normal DLL search order.
    if FROZEN:
        kernel32.SetDllDirectoryW(None)
    try:
        yield
    finally:
        if FROZEN:
            kernel32.SetDllDirectoryW(str(ASSETS))


def start_server(port: int) -> subprocess.Popen | None:
    node = node_command()
    if not node:
        message = "找不到安装包内的 node.exe，请修复 Zen-Dock 安装。" if FROZEN else "找不到 node，请在 PATH 中配置 Node.js 20+。"
        alert("Zen-Dock", message)
        return None

    log(f"启动 node: {node} index.mjs --no-open --port {port}")
    SERVER_LOG.parent.mkdir(parents=True, exist_ok=True)
    with open(SERVER_LOG, "ab", buffering=0) as out, external_dll_search():
        proc = subprocess.Popen(
            [node, "index.mjs", "--no-open", "--port", str(port), "--host", "127.0.0.1"],
            cwd=str(ROOT), stdout=out, stderr=out, stdin=subprocess.DEVNULL, creationflags=NO_WINDOW,
        )
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        health = hub_health(port)
        if health and health.get("pid") == proc.pid:
            log(f"服务就绪 http://127.0.0.1:{port}/")
            return proc
        if proc.poll() is not None:
            break
        time.sleep(0.15)
    kill_tree(proc)
    return None


def kill_tree(proc: subprocess.Popen) -> None:
    if proc is None or proc.poll() is not None:
        return
    log(f"清理 node pid={proc.pid}")
    try:
        # Popen terminates through the process handle it already owns on Windows.
        proc.terminate()
        proc.wait(timeout=5)
    except Exception as e:
        log(f"清理失败：{e}")


# ---------- 设置 ----------


def read_settings() -> dict:
    """每次都读文件。设置页改完要立刻生效，所以不做缓存。"""
    try:
        cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
        return cfg.get("settings") or {}
    except Exception as e:
        log(f"读配置失败，按默认处理：{e}")
        return {}


# ---------- 窗口查找 ----------

EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


def find_windows(title: str) -> list[int]:
    """按标题精确匹配顶层窗口。跨线程安全，不碰 WebView2 的 COM 对象。"""
    hits: list[int] = []

    def cb(hwnd, _lp):
        n = user32.GetWindowTextLengthW(hwnd)
        if n:
            buf = ctypes.create_unicode_buffer(n + 1)
            user32.GetWindowTextW(hwnd, buf, n + 1)
            if buf.value == title:
                hits.append(hwnd)
        return True

    user32.EnumWindows(EnumWindowsProc(cb), 0)
    return hits


def force_foreground(hwnd: int) -> bool:
    """把窗口强行拉到前台。

    直接 SetForegroundWindow 会被系统"前台锁定"挡住（只有当前前台进程才有权
    改前台）。标准绕法是先 AttachThreadInput 把自己挂到前台线程的输入队列上，
    改完再摘掉。
    """
    try:
        fg = user32.GetForegroundWindow()
        if fg == hwnd:
            return True
        fg_thread = user32.GetWindowThreadProcessId(fg, None)
        cur = kernel32.GetCurrentThreadId()
        attached = False
        if fg_thread and fg_thread != cur:
            attached = bool(user32.AttachThreadInput(cur, fg_thread, True))
        try:
            user32.BringWindowToTop(hwnd)
            user32.SetForegroundWindow(hwnd)
        finally:
            if attached:
                user32.AttachThreadInput(cur, fg_thread, False)
        return user32.GetForegroundWindow() == hwnd
    except Exception as e:
        log(f"抢前台失败：{e}")
        return False


def restore_existing_window() -> bool:
    hits = find_windows(MAIN_TITLE)
    if not hits:
        log("找不到已有实例的窗口")
        return False
    user32.ShowWindow(hits[0], SW_RESTORE)
    force_foreground(hits[0])
    log("已用 Win32 直接唤起已有窗口")
    return True


# ---------- 鼠标附近定位 ----------

MONITOR_DEFAULTTONEAREST = 2
MONITOR_DEFAULTTOPRIMARY = 1


class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


class WINDOWPLACEMENT(ctypes.Structure):
    _fields_ = [
        ("length", wintypes.UINT),
        ("flags", wintypes.UINT),
        ("showCmd", wintypes.UINT),
        ("ptMinPosition", wintypes.POINT),
        ("ptMaxPosition", wintypes.POINT),
        ("rcNormalPosition", wintypes.RECT),
    ]


user32.GetWindowPlacement.argtypes = [
    wintypes.HWND, ctypes.POINTER(WINDOWPLACEMENT)
]
user32.GetWindowPlacement.restype = wintypes.BOOL
user32.MonitorFromPoint.argtypes = [wintypes.POINT, wintypes.DWORD]
user32.MonitorFromPoint.restype = wintypes.HANDLE
user32.MonitorFromWindow.argtypes = [wintypes.HWND, wintypes.DWORD]
user32.MonitorFromWindow.restype = wintypes.HANDLE
user32.GetMonitorInfoW.argtypes = [
    wintypes.HANDLE, ctypes.POINTER(MONITORINFO)
]
user32.GetMonitorInfoW.restype = wintypes.BOOL
user32.GetSystemMetrics.argtypes = [ctypes.c_int]
user32.GetSystemMetrics.restype = ctypes.c_int


RGN_DIFF = 4
SWP_NOSIZE = 0x0001
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010


def cursor_anchor(w: int, h: int) -> tuple[int, int]:
    """把窗口放在鼠标右下角；贴边时翻到内侧。多屏按鼠标所在屏的工作区算。"""
    pt = wintypes.POINT()
    user32.GetCursorPos(ctypes.byref(pt))

    hmon = user32.MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST)
    mi = MONITORINFO()
    mi.cbSize = ctypes.sizeof(MONITORINFO)
    if not user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
        sw = user32.GetSystemMetrics(0)
        sh = user32.GetSystemMetrics(1)
        mi.rcWork = wintypes.RECT(0, 0, sw, sh)

    work = mi.rcWork
    x = pt.x + 14
    y = pt.y + 14
    if x + w > work.right:
        x = max(work.left + 8, work.right - w - 10)
    if y + h > work.bottom:
        y = max(work.top + 8, work.bottom - h - 10)
    return x, y


# ---------- 托盘 ----------


class Tray:
    """托盘常驻。只在需要时创建（最小化 / 静默启动）。"""

    def __init__(self) -> None:
        self.icon = None
        self._app = None

    def ensure(self, app) -> bool:
        if self.icon is not None:
            return True
        try:
            import pystray
            from PIL import Image
        except Exception as e:
            log(f"托盘依赖缺失：{e}")
            return False

        self._app = app
        source = ICON_PNG if ICON_PNG.exists() else ICON
        try:
            image = Image.open(source).convert("RGBA").resize((64, 64), Image.LANCZOS)
        except Exception as e:
            log(f"托盘图标加载失败：{e}")
            return False

        menu = pystray.Menu(
            pystray.MenuItem("显示主窗口", self._show_main, default=True),
            pystray.MenuItem("快速启动", self._show_dock),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("退出 Zen-Dock", self._exit),
        )
        icon = pystray.Icon("zen-dock", image, "Zen-Dock", menu)
        self.icon = icon
        threading.Thread(target=icon.run, daemon=True).start()
        log("托盘已启动")
        return True

    def notify(self, message: str, title: str = "Zen-Dock") -> None:
        if self.icon is None:
            return
        try:
            self.icon.notify(message, title)
        except Exception:
            pass

    def _show_main(self, icon=None, item=None) -> None:
        if self._app:
            self._app.show_main()

    def _show_dock(self, icon=None, item=None) -> None:
        if self._app:
            self._app.open_dock()

    def _exit(self, icon=None, item=None) -> None:
        log("托盘请求退出")
        if self.icon is not None:
            try:
                self.icon.stop()
            except Exception:
                pass
        if self._app:
            self._app.request_quit()

    def stop(self) -> None:
        if self.icon is not None:
            try:
                self.icon.stop()
            except Exception:
                pass
            self.icon = None


# ---------- js_api：前端能调到的 Python 方法 ----------


class Api:
    """暴露给前端 JS 的方法。

    注意：持有 App 的属性必须以下划线开头。pywebview 会枚举 js_api 对象的公开
    属性并递归处理，写成 self.app 会导致它一路遍历到窗口、WinForms 控件，
    最后 maximum recursion depth exceeded。
    """

    def __init__(self, app: "App") -> None:
        self._app = app

    # 注意：pywebview 调 js_api 时总会额外塞一个参数进来（实测如此），
    # 所以无参方法必须收 *_，否则 TypeError: takes 1 positional argument but 2 were given。

    def close(self, *_):
        self._app.close_dock()
        return True

    def open_home(self, *_):
        """圆环 12 点那块「主页」：关掉坞，把主窗口叫出来。"""
        log("点主页：关坞 + 叫主窗口")
        self._app.close_dock()
        self._app.show_main()
        return True

    def show_logs(self, item_id: str, *_):
        self._app.close_dock()
        self._app.show_main()
        self._app.call_main_js("openDrawer", item_id)
        return True

    def show_edit(self, item_id: str, *_):
        self._app.close_dock()
        self._app.show_main()
        self._app.call_main_js("openEditor", item_id)
        return True

    def set_hotkey(self, spec: str, *_):
        return self._app.set_hotkey(spec)

    def hotkey_status(self, *_):
        return self._app.hotkey_status()

    def get_theme(self, surface: str = "main", *_):
        """Cached palette for pywebviewready fallback; never samples."""
        return self._app.get_theme_palette(surface)

    def open_dock(self, *_):
        self._app.open_dock()
        return True

    # ---- 自绘标题栏（主窗口是无边框的，这些是它唯一的窗口按钮通路）----

    def win_drag_begin(self, *_):
        return self._app.begin_drag()

    def win_drag_to(self, dx: float, dy: float, *_):
        return self._app.drag_to(dx, dy)

    def win_drag_end(self, *_):
        return self._app.end_drag()

    def win_resize_begin(self, direction: str, *_):
        return self._app.begin_resize(direction)

    def win_resize_to(self, dx: float, dy: float, *_):
        return self._app.resize_to(dx, dy)

    def win_resize_end(self, *_):
        return self._app.end_resize()

    def win_minimize(self, *_):
        self._app.minimize_main()
        return True

    def win_maximize(self, *_):
        return self._app.toggle_maximize_main()

    def win_close(self, *_):
        self._app.close_main()
        return True

    def win_state(self, *_):
        return {"maximized": bool(self._app.maxed)}


class App:
    def __init__(self, port: int, host: str, startup: MainWindowStartup) -> None:
        self.port = port
        self.host = host
        self.startup = startup
        self.hub_ready = threading.Event()
        self.main = None
        self.dock = None      # 面板形态的 pywebview 窗口
        self.ring = None      # 圆环形态的分层窗口（shell/ring.py）
        self._ring_lock = threading.Lock()
        self.tray = Tray()
        self.hotkey = HotkeyListener()
        self.hotkey_want = read_settings().get("hotkey") or "alt+x"
        self.api = Api(self)
        self._page_ready = False   # 页面 load 完之前，JS 调用先排队
        self._pending_js = []
        self._pending_theme = set() # 页面没 ready 时只补一次主题
        self._main_hwnd = 0        # 主窗口句柄缓存
        self.maxed = False         # 自绘最大化状态（无边框窗口不能靠 IsZoomed 判断）
        self._restore_rect = None  # 最大化前的窗口矩形
        self._drag_origin = None   # 拖动起点（窗口左上角）
        self._resize_state = None  # 缩放起点（初始矩形 + 方向）
        self.min_size = (900, 600) # 和 create_window 的 min_size 保持一致

        # 每块 UI 的调色板独立；采样只在「从隐藏/新建进入可见」时发生一次。
        self._theme_palettes = {
            surface: {**theme.fallback_palette(surface), "bg": GRAPHITE_BG}
            for surface in ("main", "dock")
        }
        self._main_palette = None
        self._dock_palette = None
        self._main_visible = False
        self._main_show_lock = threading.Lock()
        self._dock_ready = False

    @property
    def quitting(self) -> bool:
        return self.startup.quitting

    # ---- 主窗口的窗口操作（无边框，全部走 Win32）----
    def main_hwnd(self) -> int:
        """主窗口句柄。句柄会随窗口重建失效，所以每次都验一下。"""
        if self._main_hwnd and user32.IsWindow(self._main_hwnd):
            return self._main_hwnd
        hits = find_windows(MAIN_TITLE)
        self._main_hwnd = hits[0] if hits else 0
        return self._main_hwnd

    def begin_drag(self) -> bool:
        """拖动开始：记住窗口当前位置，后面按 JS 报上来的位移算新位置。

        为什么不用「WM_NCLBUTTONDOWN + HTCAPTION 交给系统移动循环」：
        那条路在 WebView2 上走不通。鼠标按下的瞬间 WebView2 会把鼠标捕获
        抢到自己那个子窗口（Chrome_WidgetWin_1）上，随后 DefWindowProc 的
        移动循环虽然能 SetCapture 回顶层窗口，但实际跑起来收不到 mousemove，
        窗口一动不动 —— 实测就是这样，不是理论问题。

        pywebview 自己的 easy_drag 也是这条路（JS 算位移 → SetWindowPos），
        所以这里跟它保持一致。代价是没有 Aero Snap，换来的是"一定能拖"。
        """
        hwnd = self.main_hwnd()
        if not hwnd:
            log("begin_drag: 找不到主窗口句柄")
            return False
        try:
            if self.maxed:
                self._unmaximize(hwnd, follow_cursor=True)
            rect = wintypes.RECT()
            user32.GetWindowRect(hwnd, ctypes.byref(rect))
            self._drag_origin = (rect.left, rect.top)
            log(f"拖动开始 hwnd={hwnd} 起点=({rect.left},{rect.top})")
            return True
        except Exception as e:
            log(f"拖动初始化失败：{e}")
            return False

    def drag_to(self, dx: float, dy: float) -> bool:
        hwnd = self.main_hwnd()
        origin = self._drag_origin
        if not hwnd or not origin:
            log(f"drag_to 忽略 hwnd={hwnd} origin={origin}")
            return False
        try:
            user32.SetWindowPos(
                hwnd, 0,
                origin[0] + int(dx), origin[1] + int(dy),
                0, 0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            )
            return True
        except Exception as e:
            log(f"拖动失败：{e}")
            return False

    def end_drag(self) -> bool:
        self._drag_origin = None
        return True

    def begin_resize(self, direction: str) -> bool:
        """缩放开始：记下初始矩形和方向，后面按位移改四条边。"""
        hwnd = self.main_hwnd()
        if not hwnd or self.maxed:  # 最大化状态下不许拉边
            return False
        d = (direction or "").strip().lower()
        if d not in HT_DIRS:
            log(f"未知的缩放方向：{direction}")
            return False
        rect = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        self._resize_state = {
            "dir": d,
            "rect": (rect.left, rect.top, rect.right, rect.bottom),
        }
        return True

    def resize_to(self, dx: float, dy: float) -> bool:
        hwnd = self.main_hwnd()
        st = self._resize_state
        if not hwnd or not st:
            return False
        left, top, right, bottom = st["rect"]
        d = st["dir"]
        dx, dy = int(dx), int(dy)
        if "w" in d:
            left += dx
        if "e" in d:
            right += dx
        if "n" in d:
            top += dy
        if "s" in d:
            bottom += dy

        # 最小尺寸得自己守：FormBorderStyle.None 之后 WinForms 的 MinimumSize
        # 只在系统拖边循环里生效，SetWindowPos 是绕过它的。
        min_w, min_h = self.min_size
        if right - left < min_w:
            if "w" in d:
                left = right - min_w
            else:
                right = left + min_w
        if bottom - top < min_h:
            if "n" in d:
                top = bottom - min_h
            else:
                bottom = top + min_h

        try:
            user32.SetWindowPos(
                hwnd, 0, left, top, right - left, bottom - top,
                SWP_NOZORDER | SWP_NOACTIVATE,
            )
            return True
        except Exception as e:
            log(f"缩放失败：{e}")
            return False

    def end_resize(self) -> bool:
        self._resize_state = None
        return True

    def minimize_main(self) -> None:
        hwnd = self.main_hwnd()
        if not hwnd:
            return
        # 无边框窗口的最小化按钮不一定在任务栏，托盘得先就位，否则用户找不回来
        self.tray.ensure(self)
        try:
            user32.ShowWindow(hwnd, SW_MINIMIZE)
            self._main_visible = False
            log("主窗口已最小化")
        except Exception as e:
            log(f"最小化失败：{e}")

    def _work_area(self, hwnd: int):
        hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        if not user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            return None
        return mi.rcWork

    def _unmaximize(self, hwnd: int, follow_cursor: bool = False) -> None:
        self.maxed = False
        rect = self._restore_rect
        if not rect:
            return
        x, y, w, h = rect
        if follow_cursor:
            # 拖动还原时让窗口跟着鼠标走，跟系统标题栏的行为一致
            pt = wintypes.POINT()
            user32.GetCursorPos(ctypes.byref(pt))
            x = pt.x - w // 2
            y = pt.y - 14
        user32.SetWindowPos(hwnd, 0, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE)

    def toggle_maximize_main(self) -> dict:
        hwnd = self.main_hwnd()
        if not hwnd:
            return {"maximized": self.maxed}
        try:
            if self.maxed:
                self._unmaximize(hwnd)
            else:
                rect = wintypes.RECT()
                user32.GetWindowRect(hwnd, ctypes.byref(rect))
                self._restore_rect = (
                    rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top
                )
                work = self._work_area(hwnd)
                if work is None:
                    return {"maximized": False}
                # 不用 SW_MAXIMIZE：无边框窗口最大化会盖住任务栏，
                # 手工铺满工作区才跟普通窗口的观感一致。
                user32.SetWindowPos(
                    hwnd, 0, work.left, work.top,
                    work.right - work.left, work.bottom - work.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
                self.maxed = True
            log(f"主窗口{'最大化' if self.maxed else '还原'}")
        except Exception as e:
            log(f"最大化切换失败：{e}")
        return {"maximized": self.maxed}

    def close_main(self) -> None:
        """自绘的关闭按钮。语义必须和系统关闭按钮（on_closing）一致。"""
        if self.quitting:
            return
        action = read_settings().get("closeAction", "quit")
        if action == "tray":
            if self.tray.ensure(self):
                try:
                    self.main.hide()
                except Exception as e:
                    log(f"pywebview 隐藏失败，改走 Win32：{e}")
                # 兜底：WinForms 的 hide() 在某些时序下不生效，窗口会赖在屏幕上
                hwnd = self.main_hwnd()
                if hwnd and user32.IsWindowVisible(hwnd):
                    user32.ShowWindow(hwnd, SW_HIDE)
                self._main_visible = False
                log("已最小化到托盘")
                return
            log("托盘不可用，改为直接退出")
        self.request_quit()

    # ---- 自适应主题 ----

    def _window_on_screen(self, hwnd: int) -> bool:
        if not hwnd:
            return False
        try:
            return bool(user32.IsWindowVisible(hwnd)) and not bool(user32.IsIconic(hwnd))
        except Exception:
            return False

    def _main_visible_now(self) -> bool:
        return self._window_on_screen(self.main_hwnd())

    def _dock_visible_now(self) -> bool:
        hits = find_windows(DOCK_TITLE)
        return self._window_on_screen(hits[0]) if hits else False

    def _sample_palette(self, surface: str, rect) -> dict:
        """Sample once, before the window covers the region, and cache it."""
        try:
            palette, _stats = theme.palette_for_rect(
                surface, rect, windows_dark=theme.windows_apps_dark()
            )
            log(f"主题[{surface}] mode={palette['mode']}")
        except Exception as e:
            log(f"取色失败，用安全配色[{surface}]：{type(e).__name__}: {e}")
            palette = theme.fallback_palette(surface, theme.windows_apps_dark())
        palette["bg"] = GRAPHITE_BG
        self._theme_palettes[surface] = palette
        return palette

    def get_theme_palette(self, surface: str = "main") -> dict:
        """Cached palette for pywebview.api.get_theme; never samples."""
        surface = (surface or "main").strip().lower()
        if surface not in ("main", "dock"):
            surface = "main"
        palette = self._theme_palettes.get(surface)
        if palette is None:
            palette = {**theme.fallback_palette(surface), "bg": GRAPHITE_BG}
            self._theme_palettes[surface] = palette
        return dict(palette)

    def _apply_web_theme(self, surface: str, win, palette: dict | None = None) -> bool:
        """Apply a cached palette to an already-loaded WebView.

        The first navigation carries the same JSON in ``#zd-theme=`` so the
        page can style itself before paint.  This path only handles a reused
        WebView (or a page that became ready after the navigation).
        """
        if win is None:
            return False
        palette = palette or self.get_theme_palette(surface)
        if surface == "main" and not self._page_ready:
            self._pending_theme.add("main")
            return False
        payload = json.dumps(
            theme.compact_palette(palette), separators=(",", ":"), ensure_ascii=False
        )
        js = (
            "window.__zenDockApplyTheme && "
            "window.__zenDockApplyTheme(%s);" % payload
        )

        try:
            # pywebview's WebView2 evaluate_js already marshals to the UI
            # scheduler and waits for its callback; an outer Invoke deadlocks.
            win.evaluate_js(js)
            return True
        except Exception as e:
            log(f"应用主题[{surface}]失败：{type(e).__name__}: {e}")
            return False

    def _flush_pending_theme(self) -> None:
        if "main" not in self._pending_theme:
            return
        self._pending_theme.discard("main")
        self._apply_web_theme("main", self.main)

    def _window_region_rect(self, hwnd: int):
        """The rectangle a window will cover after it becomes visible."""
        if not hwnd:
            return None
        try:
            # A maximized main window covers the work area, but the dock is a
            # separate popup whose own rect must never inherit that state.
            if self.maxed and hwnd == self.main_hwnd():
                work = self._work_area(hwnd)
                if work is not None:
                    return (
                        work.left, work.top,
                        max(1, work.right - work.left),
                        max(1, work.bottom - work.top),
                    )
            r = wintypes.RECT()
            if user32.IsIconic(hwnd):
                wp = WINDOWPLACEMENT()
                wp.length = ctypes.sizeof(WINDOWPLACEMENT)
                if not user32.GetWindowPlacement(hwnd, ctypes.byref(wp)):
                    return None
                r = wp.rcNormalPosition
            elif not user32.GetWindowRect(hwnd, ctypes.byref(r)):
                return None
            w = max(0, r.right - r.left)
            h = max(0, r.bottom - r.top)
            if w < 16 or h < 16:
                return None
            return (r.left, r.top, w, h)
        except Exception as e:
            log(f"取主窗口区域失败：{e}")
            return None

    def _initial_main_rect(self, width: int = 1280, height: int = 860):
        """Estimated first-show rectangle for the centered main window.

        pywebview centers the window on the primary monitor.  Sampling this
        rectangle before create_window lets the first navigation get an
        adaptive palette without waiting for the window to cover the desktop.
        """
        try:
            pt = wintypes.POINT(0, 0)
            hmon = user32.MonitorFromPoint(pt, MONITOR_DEFAULTTOPRIMARY)
            mi = MONITORINFO()
            mi.cbSize = ctypes.sizeof(MONITORINFO)
            if user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
                work = mi.rcWork
            else:
                work = wintypes.RECT(
                    0, 0, user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)
                )
            x = work.left + max(0, (work.right - work.left - width) // 2)
            y = work.top + max(0, (work.bottom - work.top - height) // 2)
            return (x, y, width, height)
        except Exception:
            return (0, 0, width, height)

    def _dock_region_rect(self, fallback_xy):
        hits = find_windows(DOCK_TITLE)
        if hits:
            rect = self._window_region_rect(hits[0])
            if rect:
                return rect
        x, y = fallback_xy
        return (x, y, DOCK_W, DOCK_H)

    # ---- 窗口 ----
    def show_main(self) -> None:
        self.startup.request_show()

    def _show_main_ready(self) -> None:
        # 托盘与单实例唤醒可能同时到达；取色和显示组成一次可见性切换。
        with self._main_show_lock:
            self._reveal_main()

    def _reveal_main(self) -> None:
        if self.quitting:
            return
        # 只在新一轮「隐藏/最小化 → 可见」时重新取色。窗口已经在前台时
        # 再点托盘/热键属于同一可见会话，不能重新采样、也不能重新套主题。
        was_visible = self._main_visible and self._main_visible_now()
        if not was_visible:
            hwnd = self.main_hwnd()
            rect = self._window_region_rect(hwnd) or self._initial_main_rect()
            palette = self._sample_palette("main", rect)
            self._main_palette = palette
            # 先改宿主窗体底色再显示，避免 WebView 透明抗锯齿带露出旧底色。
            self._paint_form_backdrop(self.main, theme.hex_to_rgb(palette["bg"]))
            self._apply_web_theme("main", self.main, palette)

        try:
            self.main.show()
            self.main.restore()
        except Exception as e:
            log(f"pywebview 显示主窗口失败：{e}")

        # 兜底：--hidden 启动的窗口、或者被外部 SW_HIDE 过的窗口，
        # pywebview 的 show()/restore() 不一定真能把它弄出来（WinForms 那边
        # 认为 Visible 还是 true，就不动作）。直接走 Win32 再来一遍。
        hwnd = self.main_hwnd()
        if hwnd:
            user32.ShowWindow(hwnd, SW_RESTORE)
            user32.SetForegroundWindow(hwnd)
            log("show_main: 已用 Win32 强制显示并置前")
        else:
            log("show_main: 找不到主窗口句柄")
        self._main_visible = True

        # pywebview 会把 JS 调用交给 WebView2 的线程并等待结果。
        self.call_main_js("flashIn", {})

    def call_main_js(self, fn: str, arg) -> None:
        if self.main is None or not self._page_ready:
            # 窗口是懒创建的，页面可能还没 load 完（比如圆环里点「日志」）。
            # 先排队，mark_page_ready 时统一补发，否则这一下会静默丢掉。
            self._pending_js.append((fn, arg))
            return
        self._eval_main_js(fn, arg)

    def _eval_main_js(self, fn: str, arg) -> None:
        try:
            self.main.evaluate_js(
                "window.__zenDock && window.__zenDock.%s(%s)" % (fn, json.dumps(arg))
            )
        except Exception as e:
            log(f"调用主窗口 JS 失败：{e}")

    def mark_page_ready(self) -> None:
        self._page_ready = True
        pending, self._pending_js = self._pending_js, []
        for fn, arg in pending:
            self._eval_main_js(fn, arg)
        self._flush_pending_theme()

    # ---- 拓展坞 ----
    def toggle_dock(self) -> None:
        log("热键触发 toggle_dock")
        try:
            if self.ring is not None and self.ring.is_open:
                self.ring.close()
            elif self.dock is not None:
                self.close_dock()
            else:
                self.open_dock()
        except Exception as e:
            log(f"切换拓展坞失败：{type(e).__name__}: {e}")

    def open_dock(self, *, force_panel: bool = False) -> None:
        if self.quitting:
            return
        # 圆环形态走分层窗口自绘：真 per-pixel alpha，第一帧就是完整 UI。
        # 面板形态还是 pywebview —— 它是规规矩矩的矩形窗口，不需要透明。
        if not force_panel and (read_settings().get("dockMode") or "ring") == "ring":
            self._open_ring()
            return

        if not self.startup.request_panel(force_panel):
            # 面板坞也要 pywebview 的 GUI 循环。静默启动下先让主线程建窗口
            # （隐藏着，不打扰），循环起来后再由 on_ready 把坞开出来。
            log("面板坞需要 GUI 循环，转交主线程创建")
            return

        w, h = DOCK_W, DOCK_H
        x, y = cursor_anchor(w, h)

        if self.dock is not None:
            # 已加载的坞从隐藏回到可见才重新取色；首次还在加载中的复入
            # 不能把同一轮创建误判成新一轮。
            if self._dock_ready and not self._dock_visible_now():
                palette = self._sample_palette(
                    "dock", self._dock_region_rect((x, y))
                )
                self._dock_palette = palette
                self._paint_form_backdrop(self.dock, theme.hex_to_rgb(palette["bg"]))
                self._apply_web_theme("dock", self.dock, palette)
            try:
                self.dock.show()
                self.dock.restore()
            except Exception:
                pass
            return
        import webview

        # 面板坞是新建窗口：采样必须在 create_window 之前，URL 里的首帧
        # 主题也用同一份缓存，Luna 侧可在首次绘制前直接读 hash。
        palette = self._sample_palette("dock", (x, y, w, h))
        self._dock_palette = palette
        dock_url = theme.with_theme_url(
            f"http://{self.host}:{self.port}/dock", palette
        )

        try:
            win = webview.create_window(
                DOCK_TITLE,
                url=dock_url,
                width=w,
                height=h,
                x=x,
                y=y,
                frameless=True,
                easy_drag=False,
                on_top=True,
                resizable=False,
                js_api=self.api,
                background_color=palette["bg"],
            )
        except Exception as e:
            log(f"打开拓展坞失败：{e}")
            self.tray.notify(f"拓展坞打不开：{e}")
            return

        self.dock = win
        self._dock_ready = False
        win.events.closed += self._on_dock_closed

        def on_dock_loaded() -> None:
            # loaded 在 UI 线程上跑：这里刷宿主底色是安全的。主题已在首帧
            # hash 里，重复套一次只是给 get_theme 路径兜底，不再采样。
            if self.dock is not win:
                return
            pal = self._dock_palette or self.get_theme_palette("dock")
            self._paint_form_backdrop(win, theme.hex_to_rgb(pal["bg"]))
            self._apply_web_theme("dock", win, pal)
            self._dock_ready = True

        win.events.loaded += on_dock_loaded
        log(f"拓展坞已打开 ({x},{y}) 形态=面板 主题={palette['mode']}")
        threading.Thread(target=self._watch_dock_focus, args=(win,), daemon=True).start()

    # ---- 圆环坞 ----

    def _get_ring(self):
        from ring import RingDock

        with self._ring_lock:
            if self.ring is None and not self.quitting:
                self.ring = RingDock(
                    port=self.port,
                    hub_ready=self.hub_ready,
                    on_home=self._dock_home,
                    on_logs=self._dock_logs,
                    on_closed=self._dock_ring_closed,
                )
            return self.ring

    def _open_ring(self) -> None:
        try:
            ring = self._get_ring()
        except Exception as e:
            log(f"加载圆环坞失败，退回面板形态：{type(e).__name__}: {e}")
            self._open_panel_fallback()
            return
        if ring is not None:
            ring.show()

    def _open_panel_fallback(self) -> None:
        """圆环坞起不来时，显式请求面板兜底，不改用户设置。"""
        self.open_dock(force_panel=True)

    def _dock_home(self) -> None:
        """圆环 12 点那块「主页」：关坞之后把主窗口叫出来。

        这个回调跑在圆环窗口自己的线程里，而 pywebview 的窗口操作属于主线程，
        所以丢到短命线程里做，别阻塞消息循环。
        """
        log("坞 → 主窗口")
        threading.Thread(target=self.show_main, daemon=True).start()

    def _dock_logs(self, item_id: str) -> None:
        def work():
            self.show_main()
            time.sleep(0.25)  # 等主窗口真的露出来再切抽屉
            self.call_main_js("openDrawer", item_id)

        threading.Thread(target=work, daemon=True).start()

    def _dock_ring_closed(self) -> None:
        log("圆环坞已关闭")

    def _paint_form_backdrop(self, win, rgb=(22, 27, 38)) -> None:
        """把 WinForms 窗体底色设成页面底色。

        这不是"换个颜色掩盖"，是原理上必须的一步。

        WebView2 的 DefaultBackgroundColor 只接受 alpha=0 或 255（传半透明会
        直接 E_INVALIDARG）。alpha=0 时它**把宿主窗口自己的像素当作背景来渲染**
        —— 也就是说 SVG 的抗锯齿像素混的是 Form.BackColor，不是桌面。

        Form 的默认底色是 SystemColors.Control = #F0F0F0（浅灰），而
        transparent=True 那个分支只设了 WebView2 的背景，从来没设过 Form 的
        BackColor。所以：区域内凡是页面没覆盖到的地方（抗锯齿带、区域外扩的
        那 1.5px）露出来的都是浅灰，跨任何桌面背景都不变 —— 这就是那条
        "奇怪的底边"，也是为什么换背景色没用。

        主窗口和面板坞传 GRAPHITE_BG（= --graphite），让底色和页面一致。

        圆环坞不需要这一步 —— 它走的是 shell/ring.py 的分层窗口，alpha 由
        位图逐像素决定，压根没有"窗体底色"这回事。
        """
        try:
            import clr  # pythonnet：预热线程或 pywebview 已经加载过它
            clr.AddReference("System.Drawing")
            from System.Drawing import Color

            native = win.native

            def apply_color() -> None:
                native.BackColor = Color.FromArgb(*rgb)

            # show_main / 托盘回调跑在子线程；WinForms 控件属性必须回到 UI
            # 线程设置。loaded 事件本来就在 UI 线程，走下面的直设分支。
            if bool(getattr(native, "InvokeRequired", False)):
                from System import Action

                native.Invoke(Action(apply_color))
            else:
                apply_color()
            log(f"窗体底色已设为 #{rgb[0]:02x}{rgb[1]:02x}{rgb[2]:02x}")
        except Exception as e:
            log(f"设置窗体底色失败（不影响使用）：{type(e).__name__}: {e}")

    def _on_dock_closed(self) -> None:
        self.dock = None
        self._dock_ready = False
        log("拓展坞已关闭")

    def close_dock(self) -> None:
        if self.ring is not None and self.ring.is_open:
            self.ring.close(animated=False)
        win = self.dock
        self.dock = None
        self._dock_ready = False
        if win is not None:
            try:
                win.destroy()
            except Exception:
                pass

    def _watch_dock_focus(self, win) -> None:
        """失焦自动关闭。

        不能用 evaluate_js —— WebView2 的 COM 对象只能在 UI 线程访问，从子线程调
        会刷一屏 "CoreWebView2 can only be accessed from the UI thread"。
        改成轮询 Win32 的前台窗口句柄，任何线程都安全。

        关键：必须等窗口**真的拿到焦点**之后再开始监控。否则窗口刚创建、还没
        Activate 时前台还是上一个程序，第一轮检测就会判成失焦，坞一闪就没了。
        """
        hwnd = 0
        for _ in range(40):
            time.sleep(0.08)
            hits = find_windows(DOCK_TITLE)
            if hits:
                hwnd = hits[0]
                break
        if not hwnd:
            log("拓展坞窗口没出现，跳过失焦监控")
            return

        # 抢焦点要重试到"稳定保持"为止：WebView2 初始化过程中会短暂把焦点弄丢，
        # 只成功一次不够，得确认它连续 0.45 秒都在前台。
        stable_since = 0.0
        deadline = time.time() + 3.0
        while time.time() < deadline:
            if user32.GetForegroundWindow() == hwnd:
                if not stable_since:
                    stable_since = time.time()
                elif time.time() - stable_since >= 0.45:
                    break
            else:
                stable_since = 0.0
                force_foreground(hwnd)
            time.sleep(0.1)

        if not stable_since or time.time() - stable_since < 0.45:
            log("拓展坞焦点一直不稳，跳过失焦自动关闭（按 Esc 或再按热键关闭）")
            return

        while self.dock is win and not self.quitting:
            time.sleep(0.22)
            fg = user32.GetForegroundWindow()
            # fg == 0 表示"当前没有前台窗口"（切到任务栏、切换虚拟桌面、
            # 或者从没有前台权限的进程里启动时都会这样）。这不算失焦，
            # 否则坞刚弹出来就会被自己关掉。
            if fg and fg != hwnd:
                # 正常情况下页面自己监听 blur 就够了（有收缩动画），这里只是兜底：
                # 万一把 JS 那条路堵了（比如页面加载失败），别让坞赖着不走。
                # 所以等得久一点，给 JS 的 190ms 动画留足时间——它先关掉的话，
                # 这个循环会因为 self.dock 变成 None 自己退出。
                time.sleep(0.9)
                fg2 = user32.GetForegroundWindow()
                if fg2 and fg2 != hwnd and self.dock is win:
                    log(f"拓展坞失焦兜底关闭（前台 hwnd={fg2}，坞 hwnd={hwnd}）")
                    self.close_dock()
                    return

    # ---- 热键 ----
    def start_hotkey(self) -> None:
        try:
            spec = self.hotkey.start(self.hotkey_want, self.toggle_dock)
            self.hotkey_want = spec
            log(f"热键已注册：{spec}")
        except Exception as e:
            log(f"热键注册失败（{self.hotkey_want}）：{e}")

    def set_hotkey(self, spec: str) -> dict:
        spec = (spec or "").strip().lower()
        old = self.hotkey.spec or self.hotkey_want
        try:
            got = self.hotkey.start(spec, self.toggle_dock)
        except Exception as e:
            log(f"换热键失败（{spec}）：{e}")
            # 失败要把旧的热键恢复回来，否则用户会失去唤出能力
            try:
                self.hotkey.start(old, self.toggle_dock)
            except Exception:
                pass
            return {"ok": False, "error": str(e), "spec": old}

        # Persist through the hub API so settings updates use the same
        # transactional path as the rest of the application.
        body = json.dumps({"hotkey": got}).encode("utf-8")
        request = urllib.request.Request(
            f"http://{self.host}:{self.port}/api/settings",
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=8) as response:
                result = json.loads(response.read().decode("utf-8"))
            if not result.get("ok"):
                raise RuntimeError(result.get("error") or "服务未确认设置已保存")
        except Exception as e:
            log(f"保存热键设置失败：{e}")
            restore_error = None
            try:
                self.hotkey.start(old, self.toggle_dock)
            except Exception as exc:
                restore_error = exc
                log(f"恢复旧热键失败（{old}）：{restore_error}")
            message = f"保存设置失败：{e}"
            if restore_error is None:
                message = f"热键已恢复；{message}"
            else:
                message = f"恢复旧热键也失败：{restore_error}；{message}"
            return {"ok": False, "error": message, "spec": old}

        self.hotkey_want = got
        log(f"热键已切换到：{got}")
        return {"ok": True, "spec": got}

    def hotkey_status(self) -> dict:
        return {
            "ok": self.hotkey.spec is not None,
            "spec": self.hotkey.spec or "",
            "want": self.hotkey_want,
        }

    # ---- 退出 ----
    def request_quit(self) -> None:
        if not self.startup.request_quit():
            return
        self.close_dock()
        # 圆环坞的窗口是常驻复用的，hide 不等于结束 —— 退出时必须真销毁，
        # 否则它的消息循环线程会一直吊着。
        if self.ring is not None:
            self.ring.destroy()
        self.destroy_main_if_requested()

    def destroy_main_if_requested(self) -> None:
        if not self.startup.claim_window_destroy():
            return
        try:
            self.main.destroy()
        except Exception as e:
            log(f"销毁主窗口失败：{e}")


def warm_ring_backend(app: App) -> None:
    """独立于主窗口预热隐藏圆环，首次唤出复用原生绘制资源。"""
    try:
        if (read_settings().get("dockMode") or "ring") == "ring":
            ring = app._get_ring()
            if ring is not None:
                ring.prepare()
    except Exception as e:
        log(f"圆环预热失败：{type(e).__name__}: {e}")


def main() -> int:
    if FROZEN or "ZEN_DOCK_DATA_DIR" in os.environ:
        os.environ["ZEN_DOCK_DATA_DIR"] = str(DATA_ROOT)
    if FROZEN:
        os.environ["ZEN_DOCK_DESKTOP_EXE"] = str(Path(sys.executable).resolve())
    SHELL_DATA.mkdir(parents=True, exist_ok=True)
    setup_logging()

    parser = argparse.ArgumentParser(description="Zen-Dock 桌面窗口")
    parser.add_argument("--port", type=int)
    parser.add_argument("--host", choices=("127.0.0.1",), default="127.0.0.1")
    parser.add_argument("--hidden", action="store_true", help="静默启动：不显示窗口，直接进托盘")
    parser.add_argument("--auto-close", type=float, default=0, help=argparse.SUPPRESS)
    parser.add_argument("--multi", action="store_true", help=argparse.SUPPRESS)  # 跳过单实例判定，仅测试用
    args = parser.parse_args()
    if args.port is None:
        try:
            args.port = json.loads(CONFIG.read_text(encoding="utf-8")).get("port", 7717)
        except (OSError, ValueError, AttributeError):
            args.port = 7717
    if not isinstance(args.port, int) or not 1 <= args.port <= 65535:
        alert("Zen-Dock", "端口必须是 1 到 65535 之间的整数。")
        return 1

    log("=" * 50)
    log(f"Zen-Dock desktop shell{' (hidden)' if args.hidden else ''}")

    startup = MainWindowStartup()
    # WebView2 和 Hub 启动之前就登记唤醒入口，早到的请求先合并在 startup。
    digest = hashlib.sha256(os.path.normcase(str(DATA_ROOT)).encode("utf-8")).hexdigest()[:24]
    profile = "Installed" if FROZEN and DATA_ROOT == DEFAULT_DATA.resolve() else digest
    with DesktopInstance(INSTANCE_FILE, log, WindowsInstancePlatform(f"Local\\Zen-Dock-{profile}")) as instance:
        if not args.multi:
            if not instance.claim():
                if not args.hidden:
                    instance.wake(restore_existing_window)
                log("已有实例在跑，本进程退出")
                return 0
            instance.publish(startup.request_show)
        return run_desktop(args, startup)


def run_desktop(args: argparse.Namespace, startup: MainWindowStartup) -> int:
    server_proc = None
    app = None
    try:
        app = App(args.port, args.host, startup)
        # 先接收热键。圆环读取本地配置，主窗口请求由 startup 暂存。
        app.start_hotkey()
        def warm_backends() -> None:
            warm_ring_backend(app)
            if not args.hidden:
                # 只加载 Python 模块，与 Hub 身份检查并行。创建窗口仍在主线程。
                try:
                    import webview
                except ImportError:
                    pass  # 正常启动入口会报告缺少的依赖。

        threading.Thread(target=warm_backends, name="zd-warm-backends", daemon=True).start()

        if port_open(args.port, timeout=0.1):
            if not hub_health(args.port):
                raise RuntimeError(f"端口 {args.port} 已被其他实例或程序占用，请换用其他端口。")
            log(f"复用端口 {args.port} 上的 Zen-Dock hub")
        else:
            server_proc = start_server(args.port)
            if server_proc is None and not hub_health(args.port):
                raise RuntimeError(f"无法启动端口 {args.port} 的 hub。\n日志：{SERVER_LOG}")

        app.hub_ready.set()
        run_webview(args, app)
        log("窗口已关闭" if app.main is not None else "主窗口未创建，直接退出")
        return 0
    except Exception as e:
        traceback.print_exc()
        alert("Zen-Dock", f"窗口启动失败：\n{type(e).__name__}: {e}")
        return 1
    finally:
        if app is not None:
            app.request_quit()
            app.hotkey.stop()
            app.tray.stop()
        else:
            startup.request_quit()
        if server_proc is not None and server_proc.poll() is None:
            try:
                with external_dll_search():
                    control = subprocess.Popen(
                        [node_command(), str(ROOT / "bin" / "prepare-hub.mjs"), "--port", str(args.port),
                         "--host", args.host, "--stop", "--expected-pid", str(server_proc.pid)], cwd=ROOT,
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW,
                    )
                with control:
                    try:
                        exit_code = control.wait(timeout=12)
                    except subprocess.TimeoutExpired:
                        control.kill()
                        raise
                if exit_code == 0:
                    server_proc.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired, TypeError) as error:
                log(f"hub 退出失败：{error}")
            finally:
                kill_tree(server_proc)


def run_webview(args: argparse.Namespace, app: App, webview=None) -> None:
    startup = app.startup

    def build_main(show: bool) -> None:
        """在主线程建主窗口，隐藏预加载时使用缓存主题。"""
        WEBVIEW_DATA.mkdir(parents=True, exist_ok=True)
        # 首次可见走之前先对「窗口将要覆盖的区域」取一次色；延迟创建的隐藏
        # 窗口先带安全配色首航，真正 show_main 时会重采样并重新套主题。
        rect = app._initial_main_rect()
        _, _, main_w, main_h = rect
        palette = (
            app._sample_palette("main", rect)
            if show
            else app.get_theme_palette("main")
        )
        app._main_palette = palette
        app._main_visible = False
        main_url = theme.with_theme_url(
            f"http://{args.host}:{args.port}/", palette
        )
        app.main = webview.create_window(
            "Zen-Dock",
            url=main_url,
            width=main_w,
            height=main_h,
            min_size=(900, 600),
            background_color=palette["bg"],
            hidden=not show,
            focus=show,
            # 主窗口也是无边框：标题栏和窗口按钮由页面自绘（panel.js 的 #titlebar），
            # 边框则内化成一圈 inset 描边，跟拓展坞的无边框风格统一。
            frameless=True,
            easy_drag=False,  # 拖动自己做，否则整页都能拖，点按钮会误拖窗口
            shadow=False,
            js_api=app.api,
        )

        hidden_styles = None

        def before_show() -> None:
            nonlocal hidden_styles
            hwnd = app.main.native.Handle.ToInt64()
            app._main_hwnd = hwnd
            if not show:
                # WinForms 实现 hidden=True 的方式是透明 Show 后立即 Hide。
                # 禁用宿主防止子控件 Focus()，临时工具窗样式防止任务栏闪现。
                style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
                hidden_styles = style & (WS_EX_TOOLWINDOW | WS_EX_APPWINDOW)
                user32.EnableWindow(hwnd, False)
                user32.SetWindowLongW(hwnd, GWL_EXSTYLE,
                                      (style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW)

        def on_ready() -> None:
            nonlocal hidden_styles
            if app.quitting:
                return
            if hidden_styles is not None:
                # 此时已完成原生 Show/Hide 循环，恢复后首次唤醒可以正常接收输入。
                hwnd = app._main_hwnd
                app.main.focus = True
                style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
                flags = WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_APPWINDOW
                user32.SetWindowLongW(hwnd, GWL_EXSTYLE, (style & ~flags) | hidden_styles)
                user32.EnableWindow(hwnd, True)
                hidden_styles = None
            pal = app._main_palette or app.get_theme_palette("main")
            app._paint_form_backdrop(app.main, theme.hex_to_rgb(pal["bg"]))
            app.mark_page_ready()
            app._main_visible = app._main_visible_now()
            pending_show, pending_panel = startup.page_ready(show, app._show_main_ready)
            if pending_show:
                app._show_main_ready()
            elif args.hidden and show:
                app.call_main_js("flashIn", {})
            if pending_panel is not None:
                app.open_dock(force_panel=pending_panel)

        def on_shown() -> None:
            startup.window_shown()
            app.destroy_main_if_requested()

        app.main.events.before_show += before_show
        app.main.events.loaded += on_ready
        app.main.events.shown += on_shown

        def on_closing() -> bool:
            """返回 False 可以拦下这次关闭。"""
            if app.quitting:
                return True
            action = read_settings().get("closeAction", "quit")
            if action == "tray" or args.hidden:
                if app.tray.ensure(app):
                    app.main.hide()
                    app._main_visible = False
                    log("已最小化到托盘")
                    return False
                log("托盘不可用，改为直接退出")
            return True

        app.main.events.closing += on_closing

    # 托盘、热键、圆环坞都不依赖主窗口。
    if args.hidden:
        app.tray.ensure(app)  # 没有托盘就没人能把窗口叫出来

    if args.auto_close:
        # 仅用于自动化验证，正式使用不会走到这里
        def _closer() -> None:
            time.sleep(args.auto_close)
            app.request_quit()

        threading.Thread(target=_closer, daemon=True).start()

    preload_after = None
    if args.hidden and read_settings().get("preloadHome") is not False:
        preload_after = HOME_PRELOAD_DELAY
    show = startup.wait_for_window(hidden=args.hidden, preload_after=preload_after)
    if show is None:
        return
    if webview is None:
        import webview
    load_clr()
    build_main(show=show)
    if not app.quitting:
        webview.start(
            gui="edgechromium",
            private_mode=False,
            storage_path=str(WEBVIEW_DATA),
            icon=str(ICON) if ICON.exists() else None,
        )


if __name__ == "__main__":
    sys.exit(main())
