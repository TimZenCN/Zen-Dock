"""Nonblocking, local UI feedback shared with the web panel."""
import winsound

from runtime_paths import ROOT


_CLICK = str(ROOT / "lib" / "click.wav")


def play_click():
    try:
        winsound.PlaySound(_CLICK, winsound.SND_FILENAME | winsound.SND_ASYNC |
                           winsound.SND_NODEFAULT | winsound.SND_NOSTOP)
    except (RuntimeError, OSError):
        # No device or previous click still playing. Never interrupt activation.
        pass
