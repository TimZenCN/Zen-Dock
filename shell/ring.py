"""圆环坞：Win32 分层窗口 + GDI+ 自绘。

## 为什么不用 WebView2

之前这个坞是 pywebview 开的透明窗口 + `SetWindowRgn` 裁成环形。两条硬约束
决定了它在原理上做不出真透明：

1. WebView2 的 `DefaultBackgroundColor` 只接受 alpha 0 或 255。alpha=0 时它
   拿**宿主窗口自己的像素**当背景来渲染 —— 页面里写 `background: transparent`
   混出来的是 `Form.BackColor`，不是桌面。换什么颜色都只是换个假底色。
2. `SetWindowRgn` 是 1-bit 掩码。形状内 100% 不透明、形状外 100% 透明，
   中间没有过渡。扇形边缘只能是硬阶梯，形状内部的洞和半透明都不可能。

再加上窗口是"先创建显示、后设区域、最后才拉数据渲染"，于是看到的是三层贴纸
依次贴上：矩形 → 空环 → UI。

## 现在怎么做的

`WS_EX_LAYERED` + `UpdateLayeredWindow`，提交一张 32bpp **预乘 ARGB** 位图。
每个像素自带 alpha，这是 Windows 原生的 per-pixel alpha：

- 扇形边缘由 GDI+ 抗锯齿生成，过渡带真的半透明，透出的是桌面
- 扇形之间的 5° 间隙真的透出壁纸，不是拿深色填的
- 整帧在内存里画完才 `ShowWindow`，第一帧就是动画第 0 帧，没有空环中间态
- 不启动 WebView2，热键到出现从几百毫秒降到几十毫秒

窗口区域为回弹与辉光预留空间；零 alpha 像素穿透到桌面，槽位再按实际轮廓命中。
"""

from __future__ import annotations

import ctypes
import json
import math
import threading
import time
import urllib.request
from ctypes import wintypes

import theme
from hotkey import parse_hotkey
from runtime_paths import CONFIG, SHELL_DATA
from windows_clr import load_clr

LOG_FILE = SHELL_DATA / "desktop.log"

# ---- 几何：必须和 panel.js 的 RING_CSS / RING_JS 保持一致 ----
RING_W = RING_H = 400
CX = CY = 200.0
R_OUT, R_IN, RC = 184.0, 88.0, 3.0
CONTENT_R = (R_OUT + R_IN) / 2.0
MAX_HALF = 34.0
# 相邻扇形之间留的角度（每块各让一半）。太大文字放不下，太小会糊成一片。
SECTOR_GAP_DEG = 1.65
HUB_R = 75.0
MAX_SLOTS = 8
EDGE_ARC_SWEEP = 18.0
EDGE_ARC_PITCH = 96.0
EDGE_ARC_DEPTH = 90.0
EDGE_MAX_CURSOR_GAP = R_IN * 1.5
HOME = "__home"

# 石墨表面与主面板一致。桌面取样只影响边线，避免深浅切换改变 SVG 对比度。
SECTOR = "#202126"
SECTOR_HOME = "#293331"
MINT = "#b3dacf"
REFLECTION = "#66dfc6"
TEXT = "#eeeff3"
TEXT_RUNNING = "#88c6a1"
TEXT_ERR = "#ffaaa5"

# ---- 动画参数：和 CSS 侧共用同一套节奏（见 panel.js 的 --anim-* 变量）----
BLOOM_MS = 340
BLOOM_STAGGER_MS = 25
COLLAPSE_RATIO = 0.65        # 退场 / 入场；0.65 比原来的 0.56 更平衡
FRAME_MS = 15
HOVER_MS = 160               # hover 颜色渐变时长
HOVER_STEPS = 8              # 渐变量化级数，让 brush 缓存能一直命中
IDLE_POLL_MS = 120           # 无动画时的消息轮询间隔
SNAPSHOT_POLL_S = 0.35
STATE_REFRESH_S = 0.7
PALETTE_REFRESH_S = 3.0
FIRST_FRAME_MS = FRAME_MS * 0.8

# 缓动曲线：退场是入场的严格镜像，视觉上「进得弹、退得也弹」。
BACK_C1 = 1.70158
BACK_C3 = BACK_C1 + 1

# 在快照线程栅格化。144px 可覆盖最高 3× 的 44px 图标。
SVG_SIZE = 144
SVG_INK = TEXT
TILE_PAD = 7

# ---- Win32 ----
user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
kernel32 = ctypes.windll.kernel32
winmm = ctypes.windll.winmm
imm32 = ctypes.windll.imm32

WS_POPUP = 0x80000000
WS_EX_LAYERED = 0x00080000
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_TOPMOST = 0x00000008
CS_HREDRAW = 0x0002
CS_VREDRAW = 0x0001
SW_SHOWNOACTIVATE = 8
SW_HIDE = 0
ULW_ALPHA = 0x00000002
AC_SRC_OVER = 0
AC_SRC_ALPHA = 1
DIB_RGB_COLORS = 0
BI_RGB = 0
WM_DESTROY = 0x0002
WM_CLOSE = 0x0010
WM_TIMER = 0x0113
WM_MOUSEMOVE = 0x0200
WM_MOUSELEAVE = 0x02A3
WM_LBUTTONDOWN = 0x0201
WM_RBUTTONDOWN = 0x0204
WM_KEYDOWN = 0x0100
WM_ACTIVATE = 0x0006
WA_INACTIVE = 0
VK_ESCAPE = 0x1B
IDC_ARROW = 32512
MONITOR_DEFAULTTONEAREST = 2
MDT_EFFECTIVE_DPI = 0
RGN_OR = 2
WINDING = 2
TIMER_ID = 1                  # 兼容保留：后台线程发 WM_TIMER 触发重绘

# 帧驱动：不再依赖 WM_TIMER。WM_TIMER 是低优先级消息且同 ID 会在队列里
# 合并，实测 515ms 的入场动画只能跑出 9~22 帧（应约 34 帧）。改为消息循环
# 按 perf_counter 自驱动，WM_ZD_FRAME 只用来从别的线程唤醒一次重绘。
WM_QUIT = 0x0012
PM_REMOVE = 0x0001
QS_ALLINPUT = 0x04FF
INFINITE = 0xFFFFFFFF
SPI_GETCLIENTAREAANIMATION = 0x1042

# SetWindowPos 标志
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010

# 自定义消息：从别的线程驱动窗口线程
WM_ZD_CLOSE = 0x0400 + 17     # wparam=1 播退出动画，0 立即隐藏
WM_ZD_SHOW = 0x0400 + 18      # 再次唤出（窗口复用，不重建）
WM_ZD_DESTROY = 0x0400 + 19   # 真销毁，进程退出时用
WM_ZD_FRAME = 0x0400 + 20     # 外部线程请求立刻重绘一帧

WNDPROC = ctypes.WINFUNCTYPE(
    ctypes.c_longlong, wintypes.HWND, ctypes.c_uint, ctypes.c_ulonglong, ctypes.c_longlong
)


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.UINT),
        ("style", wintypes.UINT),
        ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", wintypes.HINSTANCE),
        ("hIcon", wintypes.HANDLE),
        ("hCursor", wintypes.HANDLE),
        ("hbrBackground", wintypes.HANDLE),
        ("lpszMenuName", wintypes.LPCWSTR),
        ("lpszClassName", wintypes.LPCWSTR),
        ("hIconSm", wintypes.HANDLE),
    ]


class BLENDFUNCTION(ctypes.Structure):
    # 四个字段都是 BYTE（无符号）。用 c_byte 传 255 会溢出。
    _fields_ = [
        ("BlendOp", ctypes.c_ubyte),
        ("BlendFlags", ctypes.c_ubyte),
        ("SourceConstantAlpha", ctypes.c_ubyte),
        ("AlphaFormat", ctypes.c_ubyte),
    ]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", wintypes.DWORD * 3)]


class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


class TOOLINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.UINT), ("uFlags", wintypes.UINT), ("hwnd", wintypes.HWND),
        ("uId", ctypes.c_size_t), ("rect", wintypes.RECT), ("hinst", wintypes.HINSTANCE),
        ("lpszText", wintypes.LPWSTR), ("lParam", ctypes.c_ssize_t), ("lpReserved", ctypes.c_void_p),
    ]


class TRACKMOUSEEVENT(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
                ("hwndTrack", wintypes.HWND), ("dwHoverTime", wintypes.DWORD)]


user32.TrackMouseEvent.argtypes = [ctypes.POINTER(TRACKMOUSEEVENT)]


# 64 位下指针必须显式声明 argtypes，否则 ctypes 会把句柄截成 32 位。
# 这一整块不是"防御性代码"——少设一个 restype，拿回来的句柄就是错的，
# 后面 SetWindowRgn / CombineRgn 全部静默失败。
user32.UpdateLayeredWindow.argtypes = [
    wintypes.HWND,
    wintypes.HDC,
    ctypes.POINTER(wintypes.POINT),
    ctypes.POINTER(wintypes.SIZE),
    wintypes.HDC,
    ctypes.POINTER(wintypes.POINT),
    wintypes.DWORD,
    ctypes.POINTER(BLENDFUNCTION),
    wintypes.DWORD,
]
user32.UpdateLayeredWindow.restype = wintypes.BOOL

gdi32.CreateDIBSection.argtypes = [
    wintypes.HDC,
    ctypes.POINTER(BITMAPINFO),
    wintypes.UINT,
    ctypes.POINTER(ctypes.c_void_p),
    wintypes.HANDLE,
    wintypes.DWORD,
]
gdi32.CreateDIBSection.restype = wintypes.HANDLE

user32.CreateWindowExW.argtypes = [
    wintypes.DWORD,
    wintypes.LPCWSTR,
    wintypes.LPCWSTR,
    wintypes.DWORD,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.HWND,
    wintypes.HMENU,
    wintypes.HINSTANCE,
    wintypes.LPVOID,
]
user32.CreateWindowExW.restype = wintypes.HWND

user32.RegisterClassExW.argtypes = [ctypes.POINTER(WNDCLASSEXW)]
user32.RegisterClassExW.restype = wintypes.WORD
user32.UnregisterClassW.argtypes = [wintypes.LPCWSTR, wintypes.HINSTANCE]
user32.UnregisterClassW.restype = wintypes.BOOL

user32.DefWindowProcW.argtypes = [
    wintypes.HWND,
    wintypes.UINT,
    ctypes.c_ulonglong,
    ctypes.c_longlong,
]
user32.DefWindowProcW.restype = ctypes.c_longlong

user32.GetMessageW.argtypes = [
    ctypes.POINTER(wintypes.MSG),
    wintypes.HWND,
    wintypes.UINT,
    wintypes.UINT,
]
user32.GetMessageW.restype = ctypes.c_int
user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.DispatchMessageW.restype = ctypes.c_longlong
user32.PostQuitMessage.argtypes = [ctypes.c_int]

# 帧驱动用的三个 API。64 位下都要显式声明，否则句柄/返回值会被截成 32 位。
user32.PeekMessageW.argtypes = [
    ctypes.POINTER(wintypes.MSG), wintypes.HWND,
    wintypes.UINT, wintypes.UINT, wintypes.UINT,
]
user32.PeekMessageW.restype = wintypes.BOOL
user32.MsgWaitForMultipleObjects.argtypes = [
    wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE),
    wintypes.BOOL, wintypes.DWORD, wintypes.DWORD,
]
user32.MsgWaitForMultipleObjects.restype = wintypes.DWORD
user32.SystemParametersInfoW.argtypes = [
    wintypes.UINT, wintypes.UINT, ctypes.c_void_p, wintypes.UINT,
]
user32.SystemParametersInfoW.restype = wintypes.BOOL

user32.PostMessageW.argtypes = [
    wintypes.HWND,
    wintypes.UINT,
    ctypes.c_ulonglong,
    ctypes.c_longlong,
]
user32.PostMessageW.restype = wintypes.BOOL
user32.SendMessageW.argtypes = [
    wintypes.HWND,
    wintypes.UINT,
    ctypes.c_ulonglong,
    ctypes.c_longlong,
]
user32.SendMessageW.restype = ctypes.c_longlong

user32.SetTimer.argtypes = [wintypes.HWND, ctypes.c_size_t, wintypes.UINT, ctypes.c_void_p]
user32.SetTimer.restype = ctypes.c_size_t
user32.KillTimer.argtypes = [wintypes.HWND, ctypes.c_size_t]
user32.DestroyWindow.argtypes = [wintypes.HWND]
user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindow.restype = wintypes.BOOL
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.SetFocus.argtypes = [wintypes.HWND]
imm32.ImmAssociateContextEx.argtypes = [wintypes.HWND, wintypes.HANDLE, wintypes.DWORD]
imm32.ImmAssociateContextEx.restype = wintypes.BOOL
user32.SetWindowRgn.argtypes = [wintypes.HWND, wintypes.HANDLE, wintypes.BOOL]
user32.SetWindowPos.argtypes = [
    wintypes.HWND,
    wintypes.HWND,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.UINT,
]
user32.SetWindowPos.restype = wintypes.BOOL
user32.GetWindowRgn.argtypes = [wintypes.HWND, wintypes.HANDLE]
user32.GetWindowRgn.restype = ctypes.c_int
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
user32.GetDC.argtypes = [wintypes.HWND]
user32.GetDC.restype = wintypes.HDC
user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
user32.MonitorFromPoint.argtypes = [wintypes.POINT, wintypes.DWORD]
user32.MonitorFromPoint.restype = wintypes.HANDLE
# desktop.py binds its own MONITORINFO to the cached windll function.
_get_monitor_info = ctypes.WinDLL("user32").GetMonitorInfoW
_get_monitor_info.argtypes = [wintypes.HANDLE, ctypes.POINTER(MONITORINFO)]
_get_monitor_info.restype = wintypes.BOOL
user32.LoadCursorW.argtypes = [wintypes.HINSTANCE, ctypes.c_void_p]
user32.LoadCursorW.restype = wintypes.HANDLE

gdi32.CreateEllipticRgn.argtypes = [ctypes.c_int] * 4
gdi32.CreateEllipticRgn.restype = wintypes.HANDLE
gdi32.CreatePolygonRgn.argtypes = [ctypes.POINTER(wintypes.POINT), ctypes.c_int, ctypes.c_int]
gdi32.CreatePolygonRgn.restype = wintypes.HANDLE
gdi32.CreateRectRgn.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int]
gdi32.CreateRectRgn.restype = wintypes.HANDLE
gdi32.CombineRgn.argtypes = [wintypes.HANDLE, wintypes.HANDLE, wintypes.HANDLE, ctypes.c_int]
gdi32.CombineRgn.restype = ctypes.c_int
gdi32.DeleteObject.argtypes = [wintypes.HANDLE]
gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.DeleteDC.argtypes = [wintypes.HDC]
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HANDLE]
gdi32.SelectObject.restype = wintypes.HANDLE

kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
kernel32.GetModuleHandleW.restype = wintypes.HINSTANCE
kernel32.GetLastError.restype = wintypes.DWORD


def log(msg: str) -> None:
    try:
        with LOG_FILE.open("a", encoding="utf-8") as f:
            f.write(f"[{time.strftime('%H:%M:%S')}] [ring] {msg}\n")
    except Exception:
        pass


# ============================================================
# 几何：圆角扇形的多边形顶点
# ============================================================


def _quad_points(p0, ctrl, p1, steps=7):
    """二次贝塞尔离散，用来倒圆角。和 panel.js 的 Q 指令同一套曲线。"""
    out = []
    for i in range(1, steps + 1):
        t = i / steps
        u = 1 - t
        out.append(
            (
                u * u * p0[0] + 2 * u * t * ctrl[0] + t * t * p1[0],
                u * u * p0[1] + 2 * u * t * ctrl[1] + t * t * p1[1],
            )
        )
    return out


def sector_polygon(cx, cy, R, r, rc, a1, a2, steps=60):
    """圆角扇形的多边形顶点，角度 0 在正上方、顺时针。

    离散精度：60 段走 40° 弧，弦高误差 184*(1-cos(0.33°)) ≈ 0.003px，
    肉眼和真圆弧没有区别。用多边形而不是 GraphicsPath 的 AddArc，是为了让
    **绘制和命中区域用同一组点**，永远不会错位。
    """
    dout = math.degrees(rc / R)
    din = math.degrees(rc / r)

    def pt(rad, deg):
        a = math.radians(deg)
        return (cx + rad * math.sin(a), cy - rad * math.cos(a))

    pts = []
    for i in range(steps + 1):
        deg = (a1 + dout) + ((a2 - dout) - (a1 + dout)) * i / steps
        pts.append(pt(R, deg))
    pts += _quad_points(pt(R, a2 - dout), pt(R, a2), pt(R - rc, a2))
    pts.append(pt(r + rc, a2))
    pts += _quad_points(pt(r + rc, a2), pt(r, a2), pt(r, a2 - din))
    for i in range(steps + 1):
        deg = (a2 - din) - ((a2 - din) - (a1 + din)) * i / steps
        pts.append(pt(r, deg))
    pts += _quad_points(pt(r, a1 + din), pt(r, a1), pt(r + rc, a1))
    pts.append(pt(R - rc, a1))
    pts += _quad_points(pt(R - rc, a1), pt(R, a1), pt(R, a1 + dout))
    return pts


def open_arc_layout(count, cursor_x, cursor_y, bounds, dpi):
    """把最靠外的槽位间隙打开，沿屏幕内侧放下完整的按钮序列。"""
    if not count:
        return None
    left, top, right, bottom = bounds.left, bounds.top, bounds.right, bounds.bottom
    screen_w, screen_h = right - left, bottom - top
    edges = (
        (cursor_y - top, -screen_w, 180.0),
        (bottom - 1 - cursor_y, -screen_w, 0.0),
        (cursor_x - left, -screen_h, 90.0),
        (right - 1 - cursor_x, -screen_h, 270.0),
    )
    distance, _, inward = min(edges)
    opening = 1.0 - min(1.0, max(0.0, distance / (CX * dpi))) ** 3
    if not opening:
        return None
    target = R_IN * dpi
    min_gap, max_gap = target * 0.8, EDGE_MAX_CURSOR_GAP * dpi
    layout, gap = _build_open_arc(count, cursor_x, cursor_y, bounds, dpi, inward, opening)
    if min_gap <= gap <= max_gap:
        return layout
    # 接近两个边界时，较浅的弧提供更多可用于放置的空间。
    for wider_opening in ((1.0 + opening) / 2.0, 1.0):
        candidate, candidate_gap = _build_open_arc(
            count, cursor_x, cursor_y, bounds, dpi, inward, wider_opening,
        )
        if min_gap <= candidate_gap <= max_gap:
            return candidate
        if abs(target - candidate_gap) < abs(target - gap):
            layout, gap = candidate, candidate_gap
    # 空间太窄时先给鼠标留出间距，再放进整条弧。
    if _inward_room(cursor_x, cursor_y, bounds, inward) < (R_IN + EDGE_ARC_DEPTH / 2) * dpi:
        inward = max((angle for _, _, angle in edges),
                     key=lambda angle: _inward_room(cursor_x, cursor_y, bounds, angle))
    candidate, candidate_gap = _build_open_arc(count, cursor_x, cursor_y, bounds, dpi, inward,
                                               1.0, reserve_gap=True)
    candidate_quality = candidate_gap > max_gap, abs(target - candidate_gap)
    current_quality = gap > max_gap, abs(target - gap)
    return candidate if candidate_quality < current_quality else layout


def _inward_room(x, y, bounds, inward):
    if inward == 0.0:
        return y - bounds.top
    if inward == 90.0:
        return bounds.right - x
    if inward == 180.0:
        return bounds.bottom - y
    return x - bounds.left


def _build_open_arc(count, cursor_x, cursor_y, bounds, dpi, inward, opening, reserve_gap=False):
    left, top, right, bottom = bounds.left, bounds.top, bounds.right, bounds.bottom
    screen_w, screen_h = right - left, bottom - top
    closed_step = 360.0 / count
    outside = (inward + 180.0) % 360.0
    first = math.floor(outside / closed_step + 0.5) % count
    closed_mid = (first + (count - 1) / 2) * closed_step
    rotation = (inward - closed_mid + 180.0) % 360.0 - 180.0
    mid = closed_mid + rotation * opening

    sweep = 360.0 + (EDGE_ARC_SWEEP - 360.0) * opening
    length = math.tau * CONTENT_R * (1 - opening) + EDGE_ARC_PITCH * count * opening
    radius = length / math.radians(sweep)
    depth = (R_OUT - R_IN) * (1 - opening) + EDGE_ARC_DEPTH * opening
    outer, inner = radius + depth / 2, radius - depth / 2
    heading = math.radians(mid)
    # 展开时移动圆心，让弧的内缘仍与圆环的内缘离鼠标一样远。
    offset = R_IN - inner
    vx, vy = offset * math.sin(heading), -offset * math.cos(heading)
    step = sweep / count
    closed_half = min(closed_step / 2 - SECTOR_GAP_DEG, MAX_HALF)
    half = step * (closed_half / closed_step * (1 - opening) + 0.46 * opening)

    slots = [None] * count
    for offset in range(count):
        angle = mid + (offset - (count - 1) / 2) * step
        outline = sector_polygon(vx, vy, outer, inner, RC, angle - half, angle + half)
        anchor = vx + radius * math.sin(math.radians(angle)), vy - radius * math.cos(math.radians(angle))
        slots[(first + offset) % count] = outline, anchor

    # 一次平移整条弧，拐角处也让全部按钮和文字落在同一显示器内。
    margin = 14
    min_x = min(min(x for x, _ in points) for points, _ in slots) - margin
    max_x = max(max(x for x, _ in points) for points, _ in slots) + margin
    min_y = min(min(y for _, y in points) for points, _ in slots) - margin
    max_y = max(max(y for _, y in points) for points, _ in slots) + margin
    span_x, span_y = max_x - min_x, max_y - min_y
    scale = min(dpi, screen_w / span_x, screen_h / span_y)
    if reserve_gap:
        room = _inward_room(cursor_x, cursor_y, bounds, inward)
        gap = min(R_IN * dpi, room * 0.7)
        normal_span = span_x if inward in (90.0, 270.0) else span_y
        scale = min(scale, (room - gap) / normal_span)
    w, h = min(screen_w, math.ceil(span_x * scale)), min(screen_h, math.ceil(span_y * scale))
    slots = tuple((tuple((px - min_x, py - min_y) for px, py in points), (ax - min_x, ay - min_y))
                  for points, (ax, ay) in slots)
    x, y = cursor_x + min_x * scale, cursor_y + min_y * scale
    if reserve_gap:
        if inward == 0.0:
            y = cursor_y - gap - h
        elif inward == 90.0:
            x = cursor_x + gap
        elif inward == 180.0:
            y = cursor_y + gap
        else:
            x = cursor_x - gap - w
    x, y, gap = _place_arc(slots, cursor_x, cursor_y, bounds, w, h, scale, dpi, x, y)
    return ((x, y, w, h), scale, slots), gap


def _nearest_arc_point(slots, x, y):
    """返回鼠标到轮廓的有符号距离，以及轮廓上最近的点。"""
    best_distance = math.inf
    nearest_x = nearest_y = 0.0
    inside = False
    for points, _ in slots:
        ax, ay = points[-1]
        inside_slot = False
        for bx, by in points:
            dx, dy = bx - ax, by - ay
            length_sq = dx * dx + dy * dy
            if length_sq:
                t = min(1.0, max(0.0, ((x - ax) * dx + (y - ay) * dy) / length_sq))
                px, py = ax + t * dx, ay + t * dy
                distance = (x - px) ** 2 + (y - py) ** 2
                if distance < best_distance:
                    best_distance, nearest_x, nearest_y = distance, px, py
                if (ay > y) != (by > y) and x < ax + (y - ay) * dx / dy:
                    inside_slot = not inside_slot
            ax, ay = bx, by
        inside = inside or inside_slot
    distance = math.sqrt(best_distance)
    return (-distance if inside else distance), nearest_x, nearest_y


def _place_arc(slots, cursor_x, cursor_y, bounds, w, h, scale, dpi, x, y):
    def clamped(left, top):
        return (min(max(bounds.left, round(left)), bounds.right - w),
                min(max(bounds.top, round(top)), bounds.bottom - h))

    def measure(left, top):
        distance, px, py = _nearest_arc_point(slots, (cursor_x - left) / scale, (cursor_y - top) / scale)
        return distance * scale, left + px * scale - cursor_x, top + py * scale - cursor_y

    target = R_IN * dpi
    x, y = clamped(x, y)
    gap, dx, dy = measure(x, y)
    for _ in range(6):
        difference = target - gap
        if abs(difference) <= 1.0 or abs(gap) < 0.001:
            break
        correction = difference / gap
        next_x, next_y = clamped(x + dx * correction, y + dy * correction)
        if (next_x, next_y) == (x, y):
            break
        next_gap, next_dx, next_dy = measure(next_x, next_y)
        if abs(target - next_gap) >= abs(difference):
            break
        x, y, gap, dx, dy = next_x, next_y, next_gap, next_dx, next_dy
    return x, y, gap


def apply_hit_region(hwnd, w, h, count, scale, arc_slots=None) -> bool:
    """保留轮廓外的辉光、位移和回弹空间。透明的像素仍然穿透。"""
    cx, cy = w // 2, h // 2
    step = 360.0 / max(1, count)
    half = min(step / 2 - SECTOR_GAP_DEG, MAX_HALF) + 12
    R = (R_OUT + 17) * scale
    r = max(2.0, (R_IN - 18) * scale)
    rc = RC * scale

    total = None
    if arc_slots is None:
        rr = math.ceil((HUB_R + 3) * scale)
        total = gdi32.CreateEllipticRgn(cx - rr, cy - rr, cx + rr, cy + rr) or None
    try:
        for i in range(count):
            if arc_slots is None:
                mid = i * step
                pts = sector_polygon(cx, cy, R, r, rc, mid - half, mid + half)
            else:
                points, (ax, ay) = arc_slots[i]
                pts = [((ax + (x - ax) * 1.44) * scale, (ay + (y - ay) * 1.44) * scale)
                       for x, y in points]
            n = len(pts)
            arr = (wintypes.POINT * n)()
            for j, (x, y) in enumerate(pts):
                arr[j] = wintypes.POINT(int(round(x)), int(round(y)))
            rgn = gdi32.CreatePolygonRgn(arr, n, WINDING)
            if not rgn:
                continue
            if total is None:
                total = rgn
            else:
                gdi32.CombineRgn(total, total, rgn, RGN_OR)
                gdi32.DeleteObject(rgn)
        if total is None:
            log("扇形区域创建失败")
            return False
        if user32.SetWindowRgn(hwnd, total, True):
            return True
        gdi32.DeleteObject(total)
        return False
    except Exception as e:
        log(f"设置命中区域出错：{type(e).__name__}: {e}")
        return False


# ============================================================
# 配色与缓动
# ============================================================


def _rgb(hexcolor: str):
    s = hexcolor.lstrip("#")
    return int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)


def ease_out_back(t: float) -> float:
    """cubic-bezier(.34,1.56,.64,1) 的近似 —— 冲过头再回弹，和 CSS 一致。"""
    u = t - 1
    return 1 + BACK_C3 * u * u * u + BACK_C1 * u * u


def ease_out_quad(t: float) -> float:
    """hover 颜色渐变用的缓出。"""
    return 1.0 - (1.0 - t) * (1.0 - t)


def ease_in_back(t: float) -> float:
    """ease_out_back 关于 (0.5, 0.5) 的严格镜像。

    入场是「冲过头再回弹」，退场以前用 easeInQuad（纯加速），两者不同族，
    观感上「进得弹、退得直」。改成镜像后，退场先轻微蓄力再收走，节奏对称。
    """
    return 1.0 - ease_out_back(1.0 - t)


def _mix_hex(a: str, b: str, t: float) -> str:
    """两色线性插值，结果量化到 HOVER_STEPS 级。

    量化是关键：hover 渐变时每帧颜色都在变，如果直接返回连续色值，
    `_brush` / `_pen` 的缓存 key 每帧都是新的，几百个 .NET 对象被造出来，
    又退回「31ms/帧」的老问题。量化成 8 级后总共只会有 7 个中间色，
    第一次生成完就一直命中缓存。
    """
    q = int(round(max(0.0, min(1.0, t)) * HOVER_STEPS))
    if q <= 0:
        return a
    if q >= HOVER_STEPS:
        return b
    ca, cb = _rgb(a), _rgb(b)
    f = q / HOVER_STEPS
    return "#%02x%02x%02x" % tuple(int(round(x + (y - x) * f)) for x, y in zip(ca, cb))


def _system_motion() -> bool:
    """Windows「播放动画和过渡效果」是否开启。读不到就当开启。"""
    try:
        v = wintypes.BOOL()
        ok = user32.SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION, 0, ctypes.byref(v), 0
        )
        return not ok or bool(v.value)
    except Exception:
        return True


class Slot:
    __slots__ = ("id", "name", "kind", "status", "url", "is_home", "full_name", "svg")

    def __init__(self, id, name, kind, status="", url="", is_home=False, *, full_name=None, svg=""):
        self.id = id
        self.name = name
        self.kind = kind
        self.status = status
        self.url = url
        self.is_home = is_home
        self.full_name = full_name or name
        self.svg = svg


# ============================================================
# GDI+ 封装（lazy，避免没装 pythonnet 时连 import 都炸）
# ============================================================

_gdip = {}
_gdip_lock = threading.Lock()


def _load_gdip():
    if _gdip:
        return _gdip
    # 启动时的预热线程和第一次唤出的窗口线程可能同时进来。
    # clr.AddReference 不是线程安全的，必须串行。
    with _gdip_lock:
        if _gdip:
            return _gdip
        clr = load_clr()

        clr.AddReference("System.Drawing")
        from System import Array, Byte, IntPtr
        from System.IO import MemoryStream
        from System.Drawing import (
            Bitmap,
            Color,
            Font,
            FontStyle,
            Graphics,
            GraphicsUnit,
            Pen,
            PointF,
            RectangleF,
            SolidBrush,
            StringAlignment,
            StringFormat,
            StringFormatFlags,
        )
        from System.Drawing.Drawing2D import (
            FlushIntention, GraphicsPath, InterpolationMode, LineCap, LinearGradientBrush, LineJoin,
            Matrix, PathGradientBrush, SmoothingMode,
        )
        from System.Drawing.Imaging import PixelFormat

        _gdip.update(
            Array=Array,
            Bitmap=Bitmap,
            Byte=Byte,
            MemoryStream=MemoryStream,
            LinearGradientBrush=LinearGradientBrush,
            InterpolationMode=InterpolationMode,
            Color=Color,
            Font=Font,
            FontStyle=FontStyle,
            FlushIntention=FlushIntention,
            Graphics=Graphics,
            GraphicsPath=GraphicsPath,
            GraphicsUnit=GraphicsUnit,
            IntPtr=IntPtr,
            LineCap=LineCap,
            LineJoin=LineJoin,
            StringFormatFlags=StringFormatFlags,
            Pen=Pen,
            PointF=PointF,
            RectangleF=RectangleF,
            SolidBrush=SolidBrush,
            StringAlignment=StringAlignment,
            StringFormat=StringFormat,
            Matrix=Matrix,
            PathGradientBrush=PathGradientBrush,
            SmoothingMode=SmoothingMode,
            PixelFormat=PixelFormat,
        )
        return _gdip


def _argb(hexcolor: str, alpha: float):
    d = _load_gdip()
    r, g, b = _rgb(hexcolor)
    a = max(0, min(255, int(round(255 * alpha))))
    return d["Color"].FromArgb(a, r, g, b)


def _color(hexcolor: str):
    """不透明色。动画期间颜色不变，整帧透明度交给 SourceConstantAlpha。"""
    d = _load_gdip()
    r, g, b = _rgb(hexcolor)
    return d["Color"].FromArgb(255, r, g, b)


def _ptf(pts):
    d = _load_gdip()
    PointF = d["PointF"]
    return d["Array"][PointF]([PointF(float(x), float(y)) for x, y in pts])


# ============================================================
# 数据
# ============================================================


def read_settings() -> dict:
    try:
        return (json.loads(CONFIG.read_text(encoding="utf-8")).get("settings") or {})
    except Exception:
        return {}


def _http(path: str, port: int, method: str = "GET", body=None, timeout: float = 1.0):
    url = f"http://127.0.0.1:{port}{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Content-Type": "application/json",
            "Origin": f"http://127.0.0.1:{port}",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read().decode("utf-8")
    return json.loads(raw) if raw else {}


def build_slots(port: int, *, offline: bool = False) -> list:
    """从 /api/state 组装坞上要显示的东西。

    主页永远在 12 点，后面按 dockItems 的顺序排。拿不到数据就退回配置里
    的 id 列表（只有名字、没有状态色），至少环是完整的，不会出现空环。
    """
    items, settings = [], {}
    data = None
    if not offline:
        try:
            data = _http("/api/state?view=dock", port, timeout=0.8)
        except Exception:
            pass
    if data is None:
        try:
            data = json.loads(CONFIG.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
    items = data.get("items") or []
    settings = data.get("settings") or {}

    picked = settings.get("dockItems")
    if picked is None:
        picked = [i.get("id") for i in items if i.get("enabled", True)][: MAX_SLOTS - 1]

    slots = [Slot(HOME, "主页", "home", is_home=True)]
    for sid in list(picked)[: MAX_SLOTS - 1]:
        it = next((x for x in items if x.get("id") == sid), None)
        if not it:
            continue
        rt = it.get("runtime") or {}
        slots.append(
            Slot(
                id=it.get("id"),
                name=it.get("shortName") or it.get("name") or it.get("id") or "",
                full_name=it.get("name") or it.get("id"),
                svg=(it.get("dockSvg") or "") if it.get("dockSvgEnabled") is not False
                     and isinstance(it.get("dockSvg"), str) and len(it["dockSvg"]) <= 65536 else "",
                kind=it.get("kind", "service"),
                status=rt.get("status") or "",
                url=rt.get("url") or it.get("url") or "",
            )
        )
    return slots


# ============================================================
# 坞窗口
# ============================================================


class RingDock:
    """一个分层窗口 + 自己的消息循环，跑在独立线程里。

    对外只有 show() / close() / is_open，全部线程安全（close 只 PostMessage）。
    """

    # Windows can call a class procedure until the class is unregistered.
    _registered_callbacks = {}

    def __init__(self, port: int, on_home=None, on_logs=None, on_closed=None, *, hub_ready=None):
        self.port = port
        self._hub_ready = hub_ready
        self.on_home = on_home
        self.on_logs = on_logs
        self.on_closed = on_closed

        self.hwnd = 0
        self._thread = None
        self._start_lock = threading.Lock()
        self._prepared = threading.Event()
        self._show_requested = False
        self._destroyed = threading.Event()
        self._snapshot_wake = threading.Event()
        self._snapshot_thread = None
        self._slot_snapshot = None
        self._svg_snapshot = {}   # 后台原子替换，只存当前槽位的PNG（含失败结果）
        self._svg_generation = 0   # 快照替换后让已有静止态图块重新绘制
        self._svg_images = {}     # GDI+ Bitmap 仅由窗口线程创建和释放
        self._palette_snapshot = None
        self._reveal_generation = 0
        self._request_time = 0.0
        self._first_frame_ms = 0.0
        self._hit_region = None
        self._arc_slots = None
        self._class_name = f"ZenDockRing_{id(self):x}"
        self._class_hinstance = None
        self._slots = []
        self._count = 1
        self._hover = -1
        self._tooltip = 0
        self._tool_info = None
        self._tracking_leave = False
        self.click_sound = True
        self._hotkey_label = "Alt + X"
        self._err = {}          # id -> 短消息
        self._busy = set()
        self._scale = 1.0
        self._w = RING_W
        self._h = RING_H
        self._x = 0
        self._y = 0

        self._phase = "idle"    # idle / bloom / collapse
        self._t0 = 0.0
        self._frames = []       # 每帧绘制+提交的耗时，用来诊断卡顿
        self._frame_intervals = []
        self._frame_elapsed_ms = 0.0
        self._transition_from = None
        self._transition_ms = 0
        self._next_frame_at = 0.0
        self._last_tick = 0.0
        self._hi_res = False    # timeBeginPeriod 是否已配对开启
        self._hover_t = []      # 每块扇形的 hover 渐变进度 0..1

        # 动画时长从配置读（设置页的滑块）。错峰和收起按同比例联动，
        # 改一个数就能整体调快调慢，不用分别调三个。
        self.bloom_ms = BLOOM_MS
        self.stagger_ms = BLOOM_STAGGER_MS
        self.collapse_ms = round(BLOOM_MS * COLLAPSE_RATIO)
        self.hover_ms = HOVER_MS
        self.motion = "full"    # full / reduced / off，由 _load_anim 决定
        self._closing = False
        self._ready = False     # 焦点稳定后才会开启失焦关闭
        self._shown = False     # 当前是否可见
        self._pending_resume = False  # 收起途中又被唤出，等隐藏完再复用
        self.visible = True     # 测试时可以关掉，只跑创建/绘制链路
        self.pos_override = None  # 测试时固定窗口位置，别跟着鼠标跑
        self._memdc = 0
        self._dib = 0
        self._dib_bits = None
        self._dib_size = (0, 0)
        self._bitmap = None
        self._graphics = None

        # 自适应配色：每次从隐藏进入可见时算一次，动画期间只读缓存。
        self._palette = None
        self._fallback_ring_colors = theme.ring_colors(theme.fallback_palette("ring"))
        self._ring_colors = None
        # Before adaptive colors are sampled, preserve the opaque fill used by
        # offscreen render probes. The real reveal replaces this with palette alpha.
        self._fill_alpha = 1.0

        # 绘制缓存。每帧重建 GDI+ 对象是卡顿的根源 —— 400×400 的位图上
        # 8 块扇形 × (GraphicsPath + SolidBrush + Pen + 图标路径) 就是几十个
        # .NET 对象，实测一帧要 31ms，515ms 的动画只跑得出 8 帧。
        self._brushes = {}    # hex -> SolidBrush（颜色固定，整帧 alpha 走 SourceConstantAlpha）
        self._pens = {}       # hex -> Pen
        self._geometry = {}     # 当前布局下的轮廓、锚点、文字宽度与高光
        self._tiles = {}        # (槽位, 量化档) → 预渲染 tile，hover 期间整块插值缩放
        self._label_cache = {}
        self._fmt = None      # 复用的 StringFormat
        self._hub_mark = None

    # ---- 对外 ----

    def prepare(self) -> None:
        """后台创建隐藏窗口、绘制表面和唤出时使用的数据快照。"""
        self._start(reveal=False)

    def show(self) -> None:
        self._start(reveal=self.visible)

    def _start(self, *, reveal: bool) -> None:
        with self._start_lock:
            if self._destroyed.is_set():
                return
            if reveal:
                self._request_time = time.perf_counter()
            if self._snapshot_thread is None:
                self._snapshot_thread = threading.Thread(target=self._refresh_snapshots, name="zd-ring-data", daemon=True)
                self._snapshot_thread.start()
            if not self._thread or not self._thread.is_alive():
                self._show_requested = reveal
                self._prepared.clear()
                self._thread = threading.Thread(target=self._run, name="zd-ring", daemon=True)
                self._thread.start()
                return
            hwnd = self.hwnd
            if reveal and not hwnd:
                self._show_requested = True
        if reveal and hwnd:
            user32.PostMessageW(hwnd, WM_ZD_SHOW, 0, 0)

    def close(self, animated: bool = True) -> None:
        hwnd = self.hwnd
        if not hwnd or not self._shown:
            return
        try:
            user32.PostMessageW(hwnd, WM_ZD_CLOSE, 1 if animated else 0, 0)
        except Exception as e:
            log(f"请求关闭失败：{e}")

    def destroy(self) -> None:
        """真销毁。进程退出时调，否则窗口线程会吊着。"""
        self._destroyed.set()
        self._snapshot_wake.set()
        hwnd = self.hwnd
        if not hwnd:
            return
        try:
            user32.PostMessageW(hwnd, WM_ZD_DESTROY, 0, 0)
        except Exception:
            pass

    @property
    def is_open(self) -> bool:
        return bool(self.hwnd) and self._shown and not self._closing

    # ---- 窗口线程 ----

    def _run(self) -> None:
        try:
            self._create()
            self._prepared.set()
            with self._start_lock:
                reveal = self._show_requested
                self._show_requested = False
            if self._destroyed.is_set():
                return
            if reveal:
                self._resume()
            self._loop()
        except Exception as e:
            import traceback

            log(f"圆环坞线程异常：{type(e).__name__}: {e}")
            log(traceback.format_exc())
        finally:
            self._release()
            self.hwnd = 0
            self._hit_region = None
            self._shown = self._closing = self._ready = self._pending_resume = False
            if self.on_closed:
                try:
                    self.on_closed()
                except Exception:
                    pass

    def _create(self) -> None:
        t_start = time.perf_counter()
        self._slots = self._slot_snapshot or build_slots(self.port, offline=True)
        self._count = len(self._slots)
        self._reset_arc_layout()

        x, y, w, h, scale, _ = self._target_rect()
        self._scale = scale
        self._w, self._h = w, h
        self._x, self._y = x, y

        hinst = kernel32.GetModuleHandleW(None)
        if self._class_hinstance is None:
            callback = WNDPROC(self._wndproc)
            wc = WNDCLASSEXW()
            wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
            wc.style = CS_HREDRAW | CS_VREDRAW
            wc.lpfnWndProc = callback
            wc.hInstance = hinst
            wc.hCursor = user32.LoadCursorW(None, IDC_ARROW)
            wc.lpszClassName = self._class_name

            if not user32.RegisterClassExW(ctypes.byref(wc)):
                raise OSError(f"RegisterClassExW 失败：{kernel32.GetLastError()}")
            self._class_hinstance = hinst
            self._registered_callbacks[self._class_name] = callback

        hwnd = user32.CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            self._class_name,
            # 标题故意和面板形态（"Zen-Dock 快速启动"）不同：desktop.py 用
            # FindWindow 按标题找坞窗口做失焦监控，同名会串到一起。
            "Zen-Dock 圆环坞",
            WS_POPUP,
            x, y, self._w, self._h,
            0, 0, hinst, None,
        )
        if not hwnd:
            raise OSError(f"CreateWindowExW 失败：{kernel32.GetLastError()}")
        # 圆环没有文本输入。首次激活若初始化输入法，会在窗口消息循环里阻塞动画。
        # 只解除这个窗口的关联，保留键盘焦点用于 Esc 和失焦关闭。
        if not imm32.ImmAssociateContextEx(hwnd, None, 0):
            log("解除圆环窗口的输入法关联失败")
        self.hwnd = hwnd
        self._create_tooltip(hinst)
        log(f"窗口已建 {self._w}x{self._h} @({x},{y}) scale={self._scale:.2f} 圆心目标=({x + self._w // 2},{y + self._h // 2})")

        self._ensure_hit_region()
        # 隐藏时把完整画面画一遍，预热字体、图标和原生位图提交链路。
        self._hover_t = [0.0] * self._count
        self._phase = "idle"
        self._use_cached_palette()
        self._render()
        log(f"隐藏圆环预热完成 {(time.perf_counter() - t_start) * 1000:.0f}ms")

    def _ensure_hit_region(self) -> None:
        key = self._w, self._h, self._count, self._scale, self._arc_slots
        if key != self._hit_region and apply_hit_region(self.hwnd, *key):
            self._hit_region = key

    def _create_tooltip(self, hinst):
        ctypes.windll.comctl32.InitCommonControls()
        self._tooltip = user32.CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW, "tooltips_class32", None, WS_POPUP | 3,
            0, 0, 0, 0, self.hwnd, None, hinst, None,
        )
        if self._tooltip:
            info = TOOLINFO()
            info.cbSize, info.uFlags = ctypes.sizeof(info), 0x11  # IDISHWND | SUBCLASS
            info.hwnd = info.uId = self.hwnd
            info.lpszText = ""
            self._tool_info = info
            user32.SendMessageW(self._tooltip, 0x400 + 50, 0, ctypes.addressof(info))
            user32.SendMessageW(self._tooltip, 0x400 + 24, 0, 360)  # SETMAXTIPWIDTH

    def _set_tooltip(self, text):
        if self._tooltip:
            user32.SendMessageW(self._tooltip, 0x400 + 28, 0, 0)  # POP
            self._tool_info.lpszText = text
            user32.SendMessageW(self._tooltip, 0x400 + 57, 0, ctypes.addressof(self._tool_info))

    def _target_rect(self):
        """按**当前**鼠标位置和所在屏 DPI 算出窗口该在哪、多大。

        每次唤出都重算 —— 窗口是常驻复用的，如果只算一次，第二次唤出会
        停在第一次的位置上（用户报了这个问题）。
        """
        pt = wintypes.POINT()
        user32.GetCursorPos(ctypes.byref(pt))
        mon = user32.MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST)
        scale = self._dpi_scale(mon)
        w = max(1, int(round(RING_W * scale)))
        h = max(1, int(round(RING_H * scale)))
        if self.pos_override:
            return self.pos_override[0], self.pos_override[1], w, h, scale, None
        return pt.x - w // 2, pt.y - h // 2, w, h, scale, mon

    def _load_anim(self) -> None:
        """从配置读全局动效设置。设置页改完，下次唤出就生效。

        `animations`（full / reduced / off）是总开关，`dockAnimMs` 是节奏
        基准，两者共同决定入场、错峰、收起、hover 的实际时长。系统在
        「播放动画和过渡效果」里关掉动画时，full 会自动降级成 reduced。
        """
        st = read_settings()
        try:
            _, _, hotkey = parse_hotkey(st.get("hotkey") or "alt+x")
            self._hotkey_label = " + ".join(part.title() for part in hotkey.split("+"))
        except ValueError:
            self._hotkey_label = ""
        self.click_sound = st.get("clickSound") is not False
        motion = st.get("animations") or "full"
        if motion not in ("full", "reduced", "off"):
            motion = "full"
        if motion == "full" and not _system_motion():
            motion = "reduced"
        self.motion = motion

        try:
            ms = int(st.get("dockAnimMs") or BLOOM_MS)
        except Exception:
            ms = BLOOM_MS
        ms = max(100, min(800, ms))

        if motion == "off":
            self.bloom_ms = 0
            self.stagger_ms = 0
            self.collapse_ms = 0
            self.hover_ms = 0
        elif motion == "reduced":
            # 只留短淡入淡出，去掉错峰、回弹和 hover 渐变
            self.bloom_ms = min(ms, 100)
            self.stagger_ms = 0
            self.collapse_ms = 80
            self.hover_ms = 0
        else:
            self.bloom_ms = ms
            self.stagger_ms = max(0, round(ms * BLOOM_STAGGER_MS / BLOOM_MS))
            self.collapse_ms = max(60, round(ms * COLLAPSE_RATIO))
            self.hover_ms = HOVER_MS

    def _prepare_svg_snapshot(self, slots):
        sources = {slot.svg for slot in slots if slot.svg}
        previous = self._svg_snapshot
        if sources == previous.keys():
            return
        from svg_icon import render_svg
        current = {}
        for svg in sources:
            if svg in previous:
                current[svg] = previous[svg]
                continue
            try:
                current[svg] = render_svg(svg, SVG_SIZE, SVG_INK)
            except Exception as exc:
                log(f"圆环 SVG 使用文字回退：{type(exc).__name__}")
                current[svg] = None
        self._svg_snapshot = current
        self._svg_generation += 1
        if self._shown and self.hwnd:
            user32.PostMessageW(self.hwnd, WM_ZD_FRAME, 0, 0)

    @staticmethod
    def _nearby_rect(a, b) -> bool:
        return a[2:] == b[2:] and abs(a[0] - b[0]) <= a[2] / 12 and abs(a[1] - b[1]) <= a[3] / 12

    def _layout_for_target(self, target, count):
        x, y, w, h, scale, mon = target
        bounds = self._monitor_bounds(mon)
        if bounds is not None:
            layout = open_arc_layout(count, x + w // 2, y + h // 2, bounds, scale)
            if layout is not None:
                return layout
        return (x, y, w, h), scale, None

    @staticmethod
    def _palette_edge_groups(rect, scale, arc_slots, count):
        x, y, _, _ = rect
        if arc_slots is None:
            step = 360.0 / max(1, count)
            half = min(step / 2 - SECTOR_GAP_DEG, MAX_HALF)
            outlines = (
                sector_polygon(CX, CY, R_OUT, R_IN, RC, i * step - half, i * step + half, steps=24)
                for i in range(count)
            )
        else:
            outlines = (points[::3] for points, _ in arc_slots)
        def edge_points(outline):
            ax, ay = outline[-1]
            for bx, by in outline:
                dx, dy = bx - ax, by - ay
                steps = max(1, math.ceil(math.hypot(dx, dy) * scale / 8))
                for step in range(steps):
                    yield x + (ax + dx * step / steps) * scale, y + (ay + dy * step / steps) * scale
                ax, ay = bx, by

        return (edge_points(outline) for outline in outlines)

    def _refresh_snapshots(self) -> None:
        next_state = 0.0
        last_target = None
        while not self._destroyed.is_set():
            if not self._shown:
                generation = self._reveal_generation
                now = time.perf_counter()
                try:
                    slots = self._slot_snapshot or self._slots
                    target = self._target_rect(), len(slots)
                    if target != last_target:
                        rect, scale, arc_slots = self._layout_for_target(*target)
                        last_target = target
                    snapshot = self._palette_snapshot
                    if (not snapshot or len(snapshot[3]["outlines"]) != len(slots)
                            or not self._nearby_rect(rect, snapshot[0]) or now - snapshot[1] >= PALETTE_REFRESH_S):
                        points = self._palette_edge_groups(rect, scale, arc_slots, len(slots))
                        regions = theme.sample_region_pixels(rect, max_samples=1024, edge_groups=points)
                        regions = regions or ((),) * len(slots)
                        if not self._shown and self._reveal_generation == generation:
                            stats = theme.analyze_pixels((color for region in regions for color in region), "ring")
                            palette = theme.palette_from_stats(stats, "ring", theme.windows_apps_dark())
                            colors = theme.ring_colors(palette, stats, edge_regions=regions)
                            if not self._shown and self._reveal_generation == generation:
                                self._palette_snapshot = rect, now, palette, colors
                except Exception as e:
                    log(f"圆环预取配色失败：{type(e).__name__}: {e}")
                if now >= next_state and not self._shown and self._reveal_generation == generation:
                    next_state = now + STATE_REFRESH_S
                    try:
                        offline = self._hub_ready is not None and not self._hub_ready.is_set()
                        slots = build_slots(self.port, offline=offline)
                        self._prepare_svg_snapshot(slots)
                        self._slot_snapshot = slots
                    except (AttributeError, TypeError, ValueError) as e:
                        log(f"圆环预取条目失败：{type(e).__name__}: {e}")
            elif self._slot_snapshot is None:
                # 用户冷启动时已唤出圆环，此时为离线配置中的图标补上首张快照。
                self._prepare_svg_snapshot(self._slots)
            self._snapshot_wake.wait(SNAPSHOT_POLL_S)
            self._snapshot_wake.clear()

    def _use_cached_palette(self, rect=None) -> None:
        snapshot = self._palette_snapshot
        if rect is None:
            rect = self._x, self._y, self._w, self._h
        if (snapshot and len(snapshot[3]["outlines"]) == self._count and self._nearby_rect(rect, snapshot[0])
                and time.perf_counter() - snapshot[1] <= PALETTE_REFRESH_S + 1):
            _, _, palette, colors = snapshot
        else:
            palette, colors = None, self._fallback_ring_colors
        if colors != self._ring_colors:
            self._clear_materials()
        self._palette, self._ring_colors = palette, colors
        self._fill_alpha = float(colors.get("fill_alpha", 0.9)) if colors else 1.0

    def _place(self, rect, scale) -> None:
        x, y, w, h = rect
        if (x, y, w, h, scale) != (self._x, self._y, self._w, self._h, self._scale):
            self._x, self._y, self._w, self._h, self._scale = x, y, w, h, scale
            user32.SetWindowPos(self.hwnd, 0, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE)

    def _dpi_scale(self, mon) -> float:
        try:
            shcore = ctypes.windll.shcore
            dx = ctypes.c_uint()
            dy = ctypes.c_uint()
            if shcore.GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, ctypes.byref(dx), ctypes.byref(dy)) == 0:
                return max(1.0, dx.value / 96.0)
        except Exception:
            pass
        try:
            return max(1.0, user32.GetDpiForSystem() / 96.0)
        except Exception:
            return 1.0

    def _monitor_bounds(self, mon):
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        if mon and _get_monitor_info(mon, ctypes.byref(mi)):
            return mi.rcMonitor
        return None

    def _loop(self) -> None:
        """消息循环 + 时间驱动的帧循环。

        不用 WM_TIMER：它是低优先级消息，同一 ID 的多条还会被队列合并，
        系统忙的时候一帧可能隔 50ms 才来（实测入场只跑出 9~22 帧）。
        这里每次把消息队列抽空后按 perf_counter 判断"到点该画了吗"，
        再 MsgWaitForMultipleObjects 精确等到那个时刻；期间任何窗口消息
        （鼠标移动、外部线程的 WM_ZD_FRAME）都会立刻唤醒，不会拖慢响应。
        """
        msg = wintypes.MSG()
        while self.hwnd:
            while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
                if msg.message == WM_QUIT:
                    return
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
            if not self.hwnd:
                break

            now = time.perf_counter()
            if self._need_frame():
                if now >= self._next_frame_at:
                    period = FRAME_MS / 1000.0
                    due = self._next_frame_at or now
                    self._next_frame_at = due + (int(max(0.0, now - due) / period) + 1) * period
                    self._on_tick()
                    continue
                wait = max(1, int((self._next_frame_at - now) * 1000))
            else:
                wait = INFINITE
            user32.MsgWaitForMultipleObjects(0, None, False, wait, QS_ALLINPUT)

    # ---- 消息处理 ----

    def _wndproc(self, hwnd, msg, wparam, lparam):
        try:
            if (msg == WM_TIMER and wparam == TIMER_ID) or msg == WM_ZD_FRAME:
                if self._shown and not self._need_frame():
                    self._render()
                return 0
            if msg == WM_MOUSEMOVE:
                self._on_move(lparam)
                return 0
            if msg == WM_MOUSELEAVE:
                self._tracking_leave = False
                self._set_hover(-1)
                return 0
            if msg == WM_LBUTTONDOWN:
                self._on_click(lparam)
                return 0
            if msg == WM_RBUTTONDOWN:
                self._on_right(lparam)
                return 0
            if msg == WM_KEYDOWN and wparam == VK_ESCAPE:
                self._begin_close()
                return 0
            if msg == WM_ACTIVATE:
                if (wparam & 0xFFFF) == WA_INACTIVE and self._ready:
                    self._begin_close()
                return 0
            if msg == WM_ZD_CLOSE:
                if wparam:
                    self._begin_close()
                else:
                    self._hide_now()
                return 0
            if msg == WM_ZD_SHOW:
                if self._closing:
                    if self._after is None:
                        self._reverse_close()
                    else:
                        self._pending_resume = True
                elif not self._shown:
                    self._resume()
                else:
                    self._focus_async()
                return 0
            if msg == WM_ZD_DESTROY:
                user32.DestroyWindow(hwnd)
                return 0
            if msg == WM_CLOSE:
                self._begin_close()
                return 0
            if msg == WM_DESTROY:
                self._release_hires()
                user32.PostQuitMessage(0)
                return 0
        except Exception as e:
            log(f"窗口过程出错：{type(e).__name__}: {e}")
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    def _hit(self, lparam):
        """客户区坐标 → 槽位编号。命中与绘制使用同一个入退场变换。"""
        x = ctypes.c_short(lparam & 0xFFFF).value / self._scale
        y = ctypes.c_short((lparam >> 16) & 0xFFFF).value / self._scale
        for i in range(self._count):
            size, tx, ty = self._slot_transform(i, self._progress(i))
            if size > 0.002 and self._sector_path(i).IsVisible((x - tx) / size, (y - ty) / size):
                return i
        return -1

    def _on_move(self, lparam):
        if not self._tracking_leave and self.hwnd:
            event = TRACKMOUSEEVENT(ctypes.sizeof(TRACKMOUSEEVENT), 2, self.hwnd, 0)
            self._tracking_leave = bool(user32.TrackMouseEvent(ctypes.byref(event)))
        self._set_hover(self._hit(lparam))

    def _set_hover(self, idx):
        if idx == self._hover:
            return
        was_animating = self._need_frame()
        self._hover = idx
        self._set_tooltip(self._slots[idx].full_name if idx >= 0 else "")
        if self.motion == "off" or self.hover_ms <= 0:
            # 关掉动效时别留半截渐变，直接落到终态
            self._hover_t = [1.0 if i == idx else 0.0 for i in range(self._count)]
            self._render()
            return
        # 只改目标，渐变由 _on_tick 推进。WM_MOUSEMOVE 的频率远高于帧率，
        # 在这儿直接 _render 会把每一次鼠标位移都变成一次全帧提交。
        self._ensure_hires()
        if not was_animating:
            self._last_tick = time.perf_counter()
            self._next_frame_at = self._last_tick + FRAME_MS / 1000.0

    def _on_click(self, lparam):
        idx = self._hit(lparam)
        if idx < 0 or idx >= len(self._slots):
            if self._arc_slots is None:
                x = ctypes.c_short(lparam & 0xFFFF).value / self._scale
                y = ctypes.c_short((lparam >> 16) & 0xFFFF).value / self._scale
                if math.hypot(x - CX, y - CY) <= HUB_R + 1:
                    self._begin_close()
            return
        slot = self._slots[idx]
        if self._closing or slot.id in self._busy or slot.status in ("starting", "stopping"):
            return
        if self.click_sound:
            from feedback import play_click
            play_click()
        if slot.is_home:
            log("点主页")
            self._begin_close(after=self.on_home)
            return
        self._activate(slot)

    def _on_right(self, lparam):
        idx = self._hit(lparam)
        if idx < 0 or idx >= len(self._slots):
            self._begin_close()
            return
        slot = self._slots[idx]
        if slot.is_home:
            self._begin_close()
            return
        if self.click_sound and not self._closing:
            from feedback import play_click
            play_click()
        self._begin_close(after=lambda: self.on_logs and self.on_logs(slot.id))

    def _activate(self, slot: Slot) -> None:
        if slot.status == "running":
            if slot.kind == "service" and slot.url:
                self._open_url(slot.url)
            else:
                self._begin_close()
            return
        if slot.status in ("starting", "stopping") or slot.id in self._busy:
            return

        self._busy.add(slot.id)
        self._hover = -1
        # 点击是确定动作，颜色立刻落到终态，不留半截 hover 渐变
        self._hover_t = [0.0] * max(1, self._count)
        self._render()

        def work():
            try:
                # 只有后台工作线程等待身份校验，绝不重发已经提交的操作。
                if self._hub_ready is not None and not self._hub_ready.wait(30):
                    raise TimeoutError("等待服务就绪超时")
                if self._destroyed.is_set():
                    return
                if slot.kind == "service":
                    r = _http(f"/api/items/{slot.id}/start", self.port, "POST", {}, timeout=30)
                    rt = (r or {}).get("runtime") or {}
                    if rt.get("status") == "running":
                        self.close(animated=True)
                        return
                    self._err[slot.id] = "启动失败"
                else:
                    action = "launch" if slot.kind == "launch" else "run"
                    _http(f"/api/items/{slot.id}/{action}", self.port, "POST", {}, timeout=30)
                    self.close(animated=True)
                    return
            except Exception as e:
                msg = str(e)
                self._err[slot.id] = msg[:12] + ("…" if len(msg) > 12 else "")
                log(f"执行 {slot.id} 失败：{e}")
            finally:
                self._busy.discard(slot.id)
                if self.hwnd:
                    user32.PostMessageW(self.hwnd, WM_ZD_FRAME, 0, 0)

        threading.Thread(target=work, daemon=True).start()

    def _open_url(self, url: str) -> None:
        def work():
            try:
                _http("/api/open-window", self.port, "POST", {"url": url}, timeout=8)
            except Exception as e:
                log(f"打开 {url} 失败：{e}")
            self.close(animated=True)

        threading.Thread(target=work, daemon=True).start()

    def _focus_async(self) -> None:
        """把"抢前台"丢到独立线程。

        `SetForegroundWindow` 会同步等系统的前台锁（别的程序刚被点过就要等它
        释放），实测能耗掉 140ms。这 140ms 里动画本该已经在跑了，不该被它拖住。
        所以先 ShowWindow + 启动定时器，抢焦点另开线程慢慢来。
        """

        generation = self._reveal_generation

        def work():
            hwnd = self.hwnd
            if not hwnd or not self._shown or generation != self._reveal_generation:
                return
            try:
                user32.SetForegroundWindow(hwnd)
                user32.SetFocus(hwnd)
            except Exception:
                pass

        threading.Thread(target=work, daemon=True).start()

    def _need_frame(self) -> bool:
        """当前是否还需要继续出帧。

        帧源只有一个：入场 / 收起 / hover 渐变三者任一未结束。全部结束后
        `_loop` 退回低频消息轮询，CPU 归零。
        """
        if not self._shown:
            return False
        if self._phase != "idle":
            return True
        if self.motion == "off" or self.hover_ms <= 0:
            return False
        return any(
            abs(t - (1.0 if i == self._hover else 0.0)) > 0.001
            for i, t in enumerate(self._hover_t)
        )

    def _ensure_hires(self) -> None:
        """动画期间把系统定时器精度提到 1ms。

        只开一次：以前每次启动动画都 timeBeginPeriod，bloom 途中触发
        收起就会开两次却只 End 一次，精度设置会残留到进程结束。
        """
        if self._hi_res:
            return
        try:
            self._hi_res = winmm.timeBeginPeriod(1) == 0
        except Exception:
            self._hi_res = False

    def _release_hires(self) -> None:
        if not self._hi_res:
            return
        try:
            winmm.timeEndPeriod(1)
        finally:
            self._hi_res = False

    def _begin_close(self, after=None) -> None:
        if self._closing:
            return
        self._closing = True
        self._after = after
        if self.motion == "off" or self.collapse_ms <= 0:
            self._hide_now()
            return
        self._start_transition("collapse", self.collapse_ms)

    def _start_transition(self, phase: str, duration: int) -> None:
        self._transition_from = (
            tuple(self._progress(i) for i in range(self._count)),
            self._global_alpha(),
        )
        self._transition_ms = duration
        self._phase = phase
        self._frame_elapsed_ms = 0.0
        self._t0 = self._last_tick = time.perf_counter()
        self._next_frame_at = self._t0 + FRAME_MS / 1000.0
        self._ensure_hires()

    def _reverse_close(self) -> None:
        remaining = 1.0 - self._global_alpha()
        self._start_transition("expand", max(60, round(self.bloom_ms * remaining)))
        self._closing = False
        self._ready = False
        log(f"退场原地反向 {(time.perf_counter() - self._request_time) * 1000:.0f}ms")
        self._focus_async()

    def _hide_now(self) -> None:
        """收工：隐藏窗口但**不销毁**，绘制表面和 GDI+ 都留着给下次用。"""
        self._release_hires()
        self._phase = "idle"
        self._closing = False
        self._ready = False
        self._hover = -1
        self._set_tooltip("")
        self._tracking_leave = False
        self._hover_t = [0.0] * max(1, self._count)
        user32.ShowWindow(self.hwnd, SW_HIDE)
        self._shown = False
        self._snapshot_wake.set()
        after = getattr(self, "_after", None)
        self._after = None
        if after:
            try:
                after()
            except Exception as e:
                log(f"关闭后回调失败：{e}")
        if self._pending_resume and self.hwnd:
            self._pending_resume = False
            user32.PostMessageW(self.hwnd, WM_ZD_SHOW, 0, 0)

    def _resume(self) -> None:
        """用后台准备好的数据和颜色绘制第一个可见帧。"""
        try:
            self._reveal_generation += 1
            self._load_anim()
            self._slots = self._slot_snapshot or self._slots
            count = len(self._slots)
            rect, scale, arc_slots = self._layout_for_target(self._target_rect(), count)
            if count != self._count or arc_slots != self._arc_slots or scale != self._scale:
                self._reset_arc_layout()
            self._count, self._arc_slots = count, arc_slots
            self._label_cache.clear()
            self._place(rect, scale)
            self._use_cached_palette(rect)
            self._prune_images()
            self._hover = -1
            self._hover_t = [0.0] * self._count
            self._err.clear()
            self._closing = False
            self._phase = "bloom" if self.bloom_ms > 0 else "idle"
            self._ready = self._phase == "idle"
            self._frames = []
            self._frame_intervals = []
            self._frame_elapsed_ms = FIRST_FRAME_MS
            self._ensure_hit_region()
            self._render()
            user32.ShowWindow(self.hwnd, SW_SHOWNOACTIVATE)
            self._shown = True
            self._snapshot_wake.set()
            # 首张可见图提交后再起钟，资源初始化和 ShowWindow 不消耗动画时长。
            shown_at = time.perf_counter()
            self._first_frame_ms = (shown_at - self._request_time) * 1000
            self._last_tick = shown_at
            self._t0 = shown_at - self._frame_elapsed_ms / 1000.0
            self._next_frame_at = shown_at + FRAME_MS / 1000.0
            if self._need_frame():
                self._ensure_hires()
            self._focus_async()
            palette_mode = self._ring_colors["mode"] if self._palette else '安全配色'
            log(f"唤出请求到可见首帧 {self._first_frame_ms:.0f}ms（{palette_mode}）")
        except Exception as e:
            import traceback

            log(f"复用唤出失败：{type(e).__name__}: {e}")
            log(traceback.format_exc())

    def _on_tick(self) -> None:
        t_frame = time.perf_counter()
        now = t_frame
        interval = max(0.0, now - self._last_tick)
        dt = min(0.1, interval)
        self._last_tick = now
        elapsed_ms = (now - self._t0) * 1000
        self._frame_elapsed_ms = elapsed_ms
        if self._phase == "bloom":
            self._frame_intervals.append(interval * 1000.0)

        # 1) hover 渐变按真实帧间隔推进。掉帧时步子变大，总时长不变，
        #    不会变成"帧数少了动画也变慢"。
        if self._hover_t and self.hover_ms > 0 and self.motion != "off":
            step = dt * 1000.0 / self.hover_ms
            for i, cur in enumerate(self._hover_t):
                target = 1.0 if i == self._hover else 0.0
                if cur < target:
                    self._hover_t[i] = min(target, cur + step)
                elif cur > target:
                    self._hover_t[i] = max(target, cur - step)

        # 2) 入场 / 收起状态推进
        if self._phase in ("bloom", "expand"):
            total = self.bloom_ms + self.stagger_ms * max(0, self._count - 1)
            if self._phase == "expand":
                total = self._transition_ms
            if elapsed_ms >= total:
                self._phase = "idle"
                if not self._ready:
                    self._ready = True
                    if self._frames:
                        avg = sum(self._frames) / len(self._frames)
                        worst = max(self._frames)
                        intervals = sorted(self._frame_intervals)
                        p95 = intervals[math.ceil(len(intervals) * 0.95) - 1] if intervals else 0.0
                        log(
                            f"入场完成，开始监控失焦；{len(self._frames)} 帧 "
                            f"绘制平均 {avg * 1000:.1f}ms 最慢 {worst * 1000:.1f}ms / 帧间隔 P95 {p95:.1f}ms"
                        )
                    else:
                        log("入场完成，开始监控失焦")
        elif self._phase == "collapse":
            if elapsed_ms >= self._transition_ms:
                self._hide_now()
                return

        self._render()

        # 3) 三个动画源全部到位就还掉高精度定时器，_loop 退回低频轮询
        if not self._need_frame():
            self._release_hires()

        if len(self._frames) < 400:
            self._frames.append(time.perf_counter() - t_frame)

    # ---- 绘制 ----

    def _progress(self, idx: int) -> float:
        """返回这一块当前的缩放。透明度不在这里 —— 整帧一个 alpha 就够了。

        逐块改 alpha 意味着每帧每块都要新建带 alpha 的 SolidBrush/Pen，缓存
        全部失效。改成整帧 alpha（走 UpdateLayeredWindow 的 SourceConstantAlpha，
        零额外成本）之后，颜色在整个动画里不变，brush/pen 可以一直复用。
        """
        if self._phase == "idle" or self.motion != "full":
            return 1.0
        elapsed = self._frame_elapsed_ms
        if self._phase == "bloom":
            if self.bloom_ms <= 0:
                return 1.0
            local = (elapsed - idx * self.stagger_ms) / self.bloom_ms
            if local <= 0:
                return 0.0
            return 0.25 + 0.75 * ease_out_back(min(1.0, local))
        scales, _ = self._transition_from
        local = min(1.0, elapsed / self._transition_ms)
        start = scales[idx]
        if self._phase == "expand":
            return start + (1.0 - start) * (1.0 - (1.0 - local) ** 3)
        return start * (1.0 - 0.7 * ease_in_back(local))

    def _global_alpha(self) -> float:
        """整帧透明度。bloom 前 1/3 时长淡入，collapse 全程淡出。"""
        if self._phase == "idle":
            return 1.0
        elapsed = self._frame_elapsed_ms
        if self._phase == "bloom":
            return min(1.0, elapsed / max(1.0, self.bloom_ms * 0.35))
        _, alpha = self._transition_from
        local = min(1.0, elapsed / self._transition_ms)
        if self._phase == "expand":
            return alpha + (1.0 - alpha) * (1.0 - (1.0 - local) ** 3)
        return alpha * (1.0 - local)

    # ---- 缓存 ----

    def _clear_tiles(self):
        for _, bitmap, _ in self._tiles.values():
            bitmap.Dispose()
        self._tiles.clear()

    def _clear_materials(self):
        self._clear_tiles()
        for cache in (self._brushes, self._pens):
            for resource in cache.values():
                resource.Dispose()
            cache.clear()

    def _reset_arc_layout(self) -> None:
        self._arc_slots = None
        self._clear_tiles()
        self._label_cache.clear()
        for path, _, _, _ in self._geometry.values():
            path.Dispose()
        self._geometry.clear()

    def _slot_geometry(self, idx):
        cached = self._geometry.get(idx)
        if cached is not None:
            return cached
        d = _load_gdip()
        if self._arc_slots is not None:
            points, (ax, ay) = self._arc_slots[idx]
        else:
            step = 360.0 / max(1, self._count)
            half = min(step / 2 - SECTOR_GAP_DEG, MAX_HALF)
            mid = idx * step
            points = sector_polygon(CX, CY, R_OUT, R_IN, RC, mid - half, mid + half)
            ax = CX + CONTENT_R * math.sin(math.radians(mid))
            ay = CY - CONTENT_R * math.cos(math.radians(mid))

        path = d["GraphicsPath"]()
        path.AddPolygon(_ptf(points))
        # 在文字上下边沿分别与轮廓求交。斜向扇区和靠边展开的按钮宽度各不相同。
        extent = 82.0
        for y in (ay - 17, ay, ay + 17):
            intersections = []
            px, py = points[-1]
            for x2, y2 in points:
                if (py > y) != (y2 > y):
                    intersections.append(px + (x2 - px) * (y - py) / (y2 - py))
                px, py = x2, y2
            left = max((x for x in intersections if x <= ax), default=ax)
            right = min((x for x in intersections if x >= ax), default=ax)
            extent = min(extent, ax - left, right - ax)
        width = max(24, math.floor(2 * extent - 7))
        cached = path, (ax, ay), path.GetBounds(), width
        self._geometry[idx] = cached
        return cached

    def _sector_path(self, idx):
        return self._slot_geometry(idx)[0]

    def _brush(self, hexcolor: str):
        b = self._brushes.get(hexcolor)
        if b is None:
            b = _load_gdip()["SolidBrush"](_color(hexcolor))
            self._brushes[hexcolor] = b
        return b

    def _pen(self, color, width, alpha=1.0):
        key = color, width, alpha
        pen = self._pens.get(key)
        if pen is None:
            d = _load_gdip()
            pen = d["Pen"](_argb(color, alpha), width)
            pen.StartCap = pen.EndCap = d["LineCap"].Round
            pen.LineJoin = d["LineJoin"].Round
            self._pens[key] = pen
        return pen

    def _ensure_surface(self):
        """Bitmap / Graphics / DIBSection 全部复用，只按尺寸重建。"""
        d = _load_gdip()
        size = (self._w, self._h)
        if self._dib_size == size and self._bitmap is not None:
            return
        self._free_surface()

        hdc_screen = user32.GetDC(0)
        self._memdc = gdi32.CreateCompatibleDC(hdc_screen)
        user32.ReleaseDC(0, hdc_screen)

        bmi = BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = self._w
        bmi.bmiHeader.biHeight = -self._h  # 负数 = top-down，和 Bitmap 行序一致
        bmi.bmiHeader.biPlanes = 1
        bmi.bmiHeader.biBitCount = 32
        bmi.bmiHeader.biCompression = BI_RGB
        bits = ctypes.c_void_p()
        self._dib = gdi32.CreateDIBSection(
            self._memdc, ctypes.byref(bmi), DIB_RGB_COLORS, ctypes.byref(bits), None, 0
        )
        if not self._dib:
            raise OSError("CreateDIBSection 失败")
        self._dib_bits = bits
        # GDI+ 直接画到 Win32 要提交的预乘 BGRA 内存。每帧无需重新锁位图、
        # 用 NumPy 做通道运算或从另一个 Bitmap 拷贝整帧。
        self._bitmap = d["Bitmap"](
            self._w, self._h, self._w * 4, d["PixelFormat"].Format32bppPArgb, d["IntPtr"](bits.value)
        )
        self._graphics = d["Graphics"].FromImage(self._bitmap)
        self._graphics.SmoothingMode = d["SmoothingMode"].AntiAlias
        self._graphics.InterpolationMode = d["InterpolationMode"].HighQualityBicubic
        try:
            from System.Drawing.Text import TextRenderingHint

            self._graphics.TextRenderingHint = TextRenderingHint.AntiAlias
        except Exception:
            pass
        self._dib_size = size
        log(f"绘制表面已建 {self._w}x{self._h}")

    def _free_surface(self):
        try:
            if self._graphics is not None:
                self._graphics.Dispose()
                self._graphics = None
            if self._bitmap is not None:
                self._bitmap.Dispose()
                self._bitmap = None
        except Exception:
            pass
        if self._dib:
            gdi32.DeleteObject(self._dib)
            self._dib = 0
        if self._memdc:
            gdi32.DeleteDC(self._memdc)
            self._memdc = 0
        self._dib_bits = None
        self._dib_size = (0, 0)

    def _render(self) -> None:
        hwnd = self.hwnd
        if not hwnd:
            return
        d = _load_gdip()
        self._ensure_surface()
        g = self._graphics

        g.ResetTransform()
        g.Clear(d["Color"].Transparent)
        g.ScaleTransform(self._scale, self._scale)

        self._draw_ring(g)
        g.ResetTransform()
        self._commit(self._global_alpha())

    def _draw_ring(self, g):
        if self._arc_slots is None:
            self._paint_hub(g)
        for i, slot in enumerate(self._slots):
            s = self._progress(i)
            if s <= 0.002:
                continue
            ht = self._hover_t[i] if i < len(self._hover_t) else 0.0
            self._draw_slot(g, slot, i, s, ht)

        # 光在目标扇区的表面上衰减，独立于图块缓存，避免缓存键随两侧 hover 成倍增长。
        for idx, t in enumerate(self._hover_t[:self._count]):
            if t > 0.0:
                self._reflect(g, idx, ease_out_quad(t))

    def _paint_hub(self, g):
        d = _load_gdip()
        for radius, surface, line in ((HUB_R, "#191a1e", "#657873"), (HUB_R - 5, SECTOR, "#383d42")):
            rect = d["RectangleF"](CX - radius, CY - radius, 2 * radius, 2 * radius)
            g.FillEllipse(self._brush(surface), rect)
            g.DrawEllipse(self._pen(line, 1.), rect)
        # 与面板同一枚双片 Z。只装饰空白区，不占用快捷项或参与 _hit。
        if self._hub_mark is None:
            z = [(2, 10), (7, 3), (30, 3), (32, 4), (33, 6), (32, 8), (16, 25), (6, 25), (21, 10)]
            self._hub_mark = [
                (_ptf([(CX + sign * (x - 18), CY - 11 + sign * (y - 18)) for x, y in z]), ink)
                for sign, ink in ((1, MINT), (-1, "#8aaba3"))
            ]
        for points, ink in self._hub_mark:
            g.FillPolygon(self._brush(ink), points)
        lines = self._hotkey_lines()
        for i, line in enumerate(lines):
            y = CY + 21 if len(lines) == 1 else CY + 16 + i * 17
            g.DrawString(line, self._font(), self._brush("#a9adb7"),
                         d["PointF"](CX, y), self._string_format())

    def _hotkey_lines(self):
        """短组合留空格，长组合只在按键间换行，绝不省略主键。"""
        label = self._hotkey_label
        if not label:
            return ()
        key = ("hotkey", label)
        if key not in self._label_cache:
            pos = _load_gdip()["PointF"](0., 0.)
            font, fmt = self._font(), self._string_format()

            def width(text):
                return self._graphics.MeasureString(text, font, pos, fmt).Width

            compact = label.replace(" + ", "+")
            if width(label) <= 112:
                lines = (label,)
            elif width(compact) <= 112:
                lines = (compact,)
            else:
                breaks = ((compact[:i + 1], compact[i + 1:]) for i, c in enumerate(compact) if c == "+")
                lines = min(breaks, key=lambda pair: max(map(width, pair)))
            self._label_cache[key] = lines
        return self._label_cache[key]

    def _reflect(self, g, idx, strength):
        d = _load_gdip()
        x, y = self._slot_geometry(idx)[1]
        radius = 141.
        circle = d["GraphicsPath"]()
        try:
            circle.AddEllipse(d["RectangleF"](x - radius, y - radius, 2 * radius, 2 * radius))
            light = d["PathGradientBrush"](circle)
        finally:
            circle.Dispose()
        try:
            light.CenterColor = _argb(REFLECTION, .46 * strength)
            light.SurroundColors = d["Array"][d["Color"]]([_argb(REFLECTION, 0.)])
            edge = d["Pen"](light, 1.6)
            try:
                for other in {(idx - 1) % self._count, (idx + 1) % self._count} - {idx}:
                    path, (ax, ay), _, _ = self._slot_geometry(other)
                    # 开放弧的首尾并不相邻。稀疏圆环也不跨大段空白投光。
                    progress = self._progress(other)
                    if math.hypot(x - ax, y - ay) > 178 or progress <= .002:
                        continue
                    size, tx, ty = self._slot_transform(other, progress)
                    state = g.Save()
                    try:
                        g.TranslateTransform(tx, ty)
                        g.ScaleTransform(size, size)
                        g.FillPath(light, path)
                        g.DrawPath(edge, path)
                    finally:
                        g.Restore(state)
                if self._arc_slots is None:
                    edge.Width = 2.5
                    g.DrawEllipse(edge, d["RectangleF"](CX - HUB_R, CY - HUB_R, 2 * HUB_R, 2 * HUB_R))
            finally:
                edge.Dispose()
        finally:
            light.Dispose()

    def _slot_transform(self, idx, progress):
        """只有入退场移动扇片。悬停、选中、相邻反光只改变颜色。"""
        if progress == 1.0:
            return 1., 0., 0.
        ax, ay = self._slot_geometry(idx)[1]
        # 扇区绕自己展开并向外舒展。半径固定能给边缘屏幕的展开布局留出空间。
        if self._arc_slots is None:
            travel = (progress - 1) * 13
            dx, dy = (ax - CX) / CONTENT_R * travel, (ay - CY) / CONTENT_R * travel
        else:
            dx, dy = 0.0, (1 - progress) * 6
        return progress, ax * (1 - progress) + dx, ay * (1 - progress) + dy

    def _draw_slot(self, g, slot, idx, s, ht):
        d = _load_gdip()
        ht = ease_out_quad(max(0.0, min(1.0, ht)))
        q = round(ht * HOVER_STEPS)
        state = g.Save()
        try:
            size, tx, ty = self._slot_transform(idx, s)
            g.TranslateTransform(tx, ty)
            g.ScaleTransform(size, size)
            # 各档图块使用相同的像素边界，切换颜色时图标和文字保持原位。
            key = (slot.id, slot.name, slot.status, slot.svg, self._svg_generation,
                   self._err.get(slot.id), slot.id in self._busy, self._scale)
            entry = self._tiles.get((idx, q))
            if entry is None or entry[0] != key:
                if entry:
                    entry[1].Dispose()
                    del self._tiles[idx, q]
                bounds = self._slot_geometry(idx)[2]
                scale = self._scale
                x = math.floor((bounds.Left - TILE_PAD) * scale) / scale
                y = math.floor((bounds.Top - TILE_PAD) * scale) / scale
                w = math.ceil((bounds.Right + TILE_PAD - x) * scale)
                h = math.ceil((bounds.Bottom + TILE_PAD - y) * scale)
                tile = d["Bitmap"](w, h, d["PixelFormat"].Format32bppPArgb)
                painter = d["Graphics"].FromImage(tile)
                try:
                    painter.SmoothingMode = g.SmoothingMode
                    painter.TextRenderingHint = g.TextRenderingHint
                    painter.InterpolationMode = d["InterpolationMode"].HighQualityBicubic
                    painter.ScaleTransform(scale, scale)
                    painter.TranslateTransform(-x, -y)
                    self._paint_slot(painter, slot, idx, q / HOVER_STEPS)
                except Exception:
                    tile.Dispose()
                    raise
                finally:
                    painter.Dispose()
                entry = key, tile, d["RectangleF"](x, y, w / scale, h / scale)
                self._tiles[idx, q] = entry
            _, tile, rect = entry
            source = d["RectangleF"](0., 0., float(tile.Width), float(tile.Height))
            g.DrawImage(tile, rect, source, d["GraphicsUnit"].Pixel)
        finally:
            g.Restore(state)

    def _paint_slot(self, g, slot, idx, ht):
        d = _load_gdip()
        path, (ax, ay), bounds, width = self._slot_geometry(idx)
        colors = self._ring_colors or {}
        base = SECTOR_HOME if slot.is_home else SECTOR
        top = _mix_hex(base, "#394542", ht)
        bottom = _mix_hex(base, "#2c3034", ht)
        gradient = d["LinearGradientBrush"](
            d["RectangleF"](bounds.Left - 1, bounds.Top - 1, bounds.Width + 2, bounds.Height + 2),
            _argb(top, self._fill_alpha), _argb(bottom, self._fill_alpha), 76.0,
        )
        try:
            if ht:
                for thickness, alpha in ((12., .045), (8., .08), (4., .16)):
                    g.DrawPath(self._pen(REFLECTION, thickness, round(ht * alpha, 3)), path)
            g.FillPath(gradient, path)
        finally:
            gradient.Dispose()
        outlines = colors.get("outlines", ())
        adaptive = colors.get("mode") == "light" or (idx < len(outlines) and outlines[idx])
        edge = "#50655f" if slot.is_home else ("#555961" if adaptive else "#41434c")
        g.DrawPath(self._pen(_mix_hex(edge, "#a0e6d7", ht), 1.2), path)
        ink = _mix_hex(TEXT, "#fafbfd", ht)
        if slot.is_home:
            house = [(0, -15), (15, -3), (15, 15), (5, 15), (5, 3),
                     (-5, 3), (-5, 15), (-15, 15), (-15, -3)]
            g.DrawPolygon(self._pen(MINT, 3.), _ptf([(ax + x, ay + y) for x, y in house]))
        else:
            image = self._image_for_slot(slot.svg)
            if image is not None and slot.id not in self._err:
                g.DrawImage(image, d["RectangleF"](ax - 22., ay - 22., 44., 44.))
            else:
                self._draw_label(g, self._err.get(slot.id) or slot.name or slot.id, ax, ay, width, ink)
        status_ink = None
        if slot.id in self._err or slot.status in ("failed", "crashed"):
            status_ink = TEXT_ERR
        elif slot.id in self._busy or slot.status in ("starting", "stopping"):
            status_ink = "#eaba7e"
        elif slot.status == "running":
            status_ink = TEXT_RUNNING
        if status_ink:
            g.FillEllipse(self._brush(status_ink), d["RectangleF"](ax - 3., ay + 25., 6., 6.))

    def _prune_images(self):
        used = {slot.svg for slot in self._slots if slot.svg}
        for key in list(self._svg_images):
            if key not in used:
                image = self._svg_images.pop(key)
                if image is not None:
                    image.Dispose()

    def _image_for_slot(self, svg):
        if not svg:
            return None
        key = svg
        if key not in self._svg_images:
            png = self._svg_snapshot.get(svg)
            if not png:
                return None
            d = _load_gdip()
            stream = d["MemoryStream"](d["Array"][d["Byte"]](png))
            try:
                original = d["Bitmap"](stream)
                try:
                    self._svg_images[key] = d["Bitmap"](original)
                finally:
                    original.Dispose()
            except Exception as exc:
                log(f"圆环 PNG 使用文字回退：{type(exc).__name__}")
                self._svg_images[key] = None
            finally:
                stream.Dispose()
        return self._svg_images[key]

    def _string_format(self):
        if self._fmt is None:
            d = _load_gdip()
            fmt = d["StringFormat"].GenericTypographic
            fmt.Alignment = d["StringAlignment"].Center
            fmt.LineAlignment = d["StringAlignment"].Center
            fmt.FormatFlags = d["StringFormatFlags"].NoWrap
            self._fmt = fmt
        return self._fmt

    def _label_lines(self, raw, width):
        raw = " ".join(raw.split())
        key = raw, width
        lines = self._label_cache.get(key)
        if lines is not None:
            return lines
        d = _load_gdip()
        pos = d["PointF"](0., 0.)
        font, fmt = self._font(), self._string_format()

        def measure(text):
            return self._graphics.MeasureString(text, font, pos, fmt).Width

        def fit(text, suffix=""):
            low, high = 0, len(text)
            while low < high:
                mid = (low + high + 1) // 2
                if measure(text[:mid] + suffix) <= width:
                    low = mid
                else:
                    high = mid - 1
            return low

        if measure(raw) <= width:
            lines = (raw,)
        else:
            first = max(1, fit(raw))
            boundary = raw.rfind(" ", 0, first + 1)
            if boundary > 0 and (measure(raw[boundary + 1:]) <= width or boundary >= first * 0.6):
                first = boundary
            rest = raw[first:].lstrip()
            if measure(rest) > width:
                rest = rest[:fit(rest, "…")].rstrip() + "…"
            lines = (raw[:first].rstrip(), rest)
        self._label_cache[key] = lines
        return lines

    def _draw_label(self, g, text, x, y, width, ink):
        d = _load_gdip()
        lines = self._label_lines(text, width)
        for i, line in enumerate(lines):
            center = y + (i - (len(lines) - 1) / 2) * 18
            g.DrawString(line, self._font(), self._brush(ink),
                         d["PointF"](x, center), self._string_format())

    _font_obj = None

    def _font(self):
        if RingDock._font_obj is None:
            d = _load_gdip()
            RingDock._font_obj = d["Font"](
                "Microsoft YaHei UI", 13.0, d["FontStyle"].Regular, d["GraphicsUnit"].Pixel
            )
        return RingDock._font_obj

    def _commit(self, alpha: float = 1.0) -> None:
        """提交 GDI+ 写好的预乘位图，合成器统一处理整帧透明度。"""
        hwnd = self.hwnd
        if not hwnd:
            return
        w, h = self._w, self._h
        self._graphics.Flush(_load_gdip()["FlushIntention"].Sync)
        old = gdi32.SelectObject(self._memdc, self._dib)
        try:
            hdc_screen = user32.GetDC(0)
            try:
                blend = BLENDFUNCTION(
                    AC_SRC_OVER, 0, max(0, min(255, int(round(255 * alpha)))), AC_SRC_ALPHA
                )
                # ptDst 必须给窗口当前的屏幕坐标。传 (0,0) 不是"不移动"，
                # 而是"把窗口挪到屏幕左上角"—— 每帧提交都会把它拽走一次。
                rect = wintypes.RECT()
                user32.GetWindowRect(hwnd, ctypes.byref(rect))
                pt_dst = wintypes.POINT(rect.left, rect.top)
                pt_src = wintypes.POINT()
                size = wintypes.SIZE(w, h)
                ok = user32.UpdateLayeredWindow(
                    hwnd,
                    hdc_screen,
                    ctypes.byref(pt_dst),
                    ctypes.byref(size),
                    self._memdc,
                    ctypes.byref(pt_src),
                    0,
                    ctypes.byref(blend),
                    ULW_ALPHA,
                )
                if not ok:
                    log(f"commit: UpdateLayeredWindow 失败 err={kernel32.GetLastError()}")
            finally:
                user32.ReleaseDC(0, hdc_screen)
        finally:
            gdi32.SelectObject(self._memdc, old)

    def _release(self) -> None:
        # Release the HWND on its owner thread before releasing the class callback.
        if self.hwnd and user32.IsWindow(self.hwnd):
            if not user32.DestroyWindow(self.hwnd):
                log(f"销毁圆环窗口失败：{kernel32.GetLastError()}")
        if self._class_hinstance is not None:
            if user32.UnregisterClassW(self._class_name, self._class_hinstance):
                self._registered_callbacks.pop(self._class_name, None)
                self._class_hinstance = None
            else:
                log(f"注销圆环窗口类失败：{kernel32.GetLastError()}")
        # 兜底：窗口线程异常退出时也要把 timeBeginPeriod 还回去，
        # 否则 1ms 精度会残留到整个进程结束，影响系统功耗。
        self._release_hires()
        self._reset_arc_layout()
        self._free_surface()
        self._clear_materials()
        for image in self._svg_images.values():
            if image is not None:
                image.Dispose()
        self._svg_images.clear()
        if self._fmt is not None:
            self._fmt.Dispose()
            self._fmt = None
        self._tooltip = 0
        self._tool_info = None
