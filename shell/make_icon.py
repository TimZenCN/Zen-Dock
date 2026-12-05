"""Convert the selected Zen-Dock artwork into Windows and tray assets.

From the repository root:
    .venv/Scripts/python.exe shell/make_icon.py
"""

from pathlib import Path

from PIL import Image

OUT_DIR = Path(__file__).resolve().parent
ARTWORK = OUT_DIR.parent / "docs" / "images" / "icon-concepts" / "c2-docking-fit.png"
ICON_SIZES = (16, 24, 32, 48, 64, 128, 256)


def main() -> None:
    with Image.open(ARTWORK) as source:
        icon = source.convert("RGBA")
    icon.resize((512, 512), Image.Resampling.LANCZOS).save(OUT_DIR / "icon.png")
    icon.save(OUT_DIR / "icon.ico", sizes=[(size, size) for size in ICON_SIZES])


if __name__ == "__main__":
    main()
