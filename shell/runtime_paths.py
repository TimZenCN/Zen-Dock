"""Resource and writable directories for source and installed launches."""

import os
import sys
from pathlib import Path


FROZEN = getattr(sys, "frozen", False)
ASSETS = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent))
ROOT = Path(sys.executable).resolve().parent if FROZEN else ASSETS
DEFAULT_DATA = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "Zen-Dock"
DATA_ROOT = Path(os.environ.get("ZEN_DOCK_DATA_DIR") or (DEFAULT_DATA if FROZEN else ROOT)).resolve()
CONFIG = DATA_ROOT / "hub.config.json"
SHELL_DATA = DATA_ROOT / "shell"
