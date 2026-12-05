"""真 Win32 圆环提交测试，覆盖预热后的首次唤出、复用和退场反向。

统计从 show() 到 ShowWindow 返回、以及窗口线程的帧间隔。默认跳过窗口激活。
用法：.venv/Scripts/python.exe test-scripts/probe_ring_fps.py
在交互桌面加 --activate 可测首次真实激活和 Esc 关闭。
"""
import argparse
import ctypes
from ctypes import wintypes
import math
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "shell"))
import ring


def wait(pred, timeout=3.0):
    end = time.perf_counter() + timeout
    while time.perf_counter() < end:
        if pred():
            return True
        time.sleep(0.01)
    return False


def p95(values):
    return sorted(values)[math.ceil(len(values) * 0.95) - 1]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--activate", action="store_true", help="保留圆环窗口的真实前台激活")
    args = parser.parse_args()
    dock = ring.RingDock(port=7717)
    ring.user32.GetForegroundWindow.restype = wintypes.HWND
    if not args.activate:
        dock._focus_async = lambda: None
    starts = []
    intervals = []
    try:
        dock.prepare()
        assert dock._prepared.wait(12), "隐藏圆环预热超时"
        assert not dock._shown, "预热时窗口应保持隐藏"
        hwnd = dock.hwnd
        pixels = ctypes.string_at(dock._dib_bits.value, dock._w * dock._h * 4)
        alphas = set(pixels[3::4])
        assert 0 in alphas and 255 in alphas and len(alphas) > 2, "圆环应有全透明、实色和抗锯齿边缘"
        assert all(max(b, g, r) <= a for b, g, r, a in zip(*[pixels[c::4] for c in range(4)])), "位图必须预乘透明度"
        for round_index in range(8):
            dock.show()
            assert wait(lambda: dock._shown and dock._ready), f"第 {round_index + 1} 轮入场超时"
            if args.activate and round_index == 0:
                assert wait(lambda: ring.user32.GetForegroundWindow() == hwnd), "首次未取得前台，请在 Windows 交互桌面运行"
            assert dock.hwnd == hwnd, "应复用预热窗口"
            assert dock._frame_intervals, "性能测试需要开启入场动效"
            starts.append(dock._first_frame_ms)
            intervals.extend(dock._frame_intervals)
            print(f"第 {round_index + 1} 轮 首帧 {starts[-1]:.1f}ms / "
                  f"{len(dock._frame_intervals)} 帧 / 帧间隔 P95 {p95(dock._frame_intervals):.1f}ms")
            if round_index != 7:
                dock.close(animated=False)
                assert wait(lambda: not dock._shown), "窗口隐藏超时"
                time.sleep(0.12)

        dock.close()
        assert wait(lambda: dock._closing), "退场未开始"
        time.sleep(0.025)
        dock.show()
        assert wait(lambda: dock._phase == "expand"), "未在原窗口反向"
        assert dock.hwnd == hwnd and dock._shown, "反向时应保持原窗口可见"
        assert wait(lambda: dock._ready), "反向入场未完成"
        if args.activate:
            assert ring.user32.PostMessageW(hwnd, ring.WM_KEYDOWN, ring.VK_ESCAPE, 0)
            assert wait(lambda: not dock._shown), "Esc 未关闭圆环"
            print("真实前台激活 / Esc 关闭通过")
    finally:
        dock.destroy()
        if dock._thread is not None:
            dock._thread.join(timeout=2)

    print(f"首帧 P95 {p95(starts):.1f}ms / 帧间隔 P95 {p95(intervals):.1f}ms / "
          f"最长帧间隔 {max(intervals):.1f}ms / 退场反向通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
