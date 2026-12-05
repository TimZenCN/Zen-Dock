"""Build the Windows x64 desktop bundle and its optional Inno Setup installer."""

import argparse
import hashlib
from importlib import metadata
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
PACKAGING = ROOT / "packaging"
DIST = ROOT / "dist"
NODE_VERSION = "24.18.0"
WEBVIEW2_URL = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"


def download(url, target):
    if target.is_file():
        return target
    print(f"Downloading {url}", flush=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(target.suffix + ".part")
    try:
        with urlopen(url, timeout=50) as response, partial.open("wb") as file:
            shutil.copyfileobj(response, file)
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)
    return target


def collect_node(bundle, licenses, version, cache):
    stem = f"node-v{version}-win-x64"
    base = f"https://nodejs.org/dist/v{version}"
    archive = download(f"{base}/{stem}.zip", cache / f"{stem}.zip")
    checksums = download(f"{base}/SHASUMS256.txt", cache / f"node-v{version}-SHA256.txt")
    expected = dict(
        (name, digest)
        for digest, name in (line.split() for line in checksums.read_text(encoding="utf-8").splitlines())
    )
    with archive.open("rb") as file:
        actual = hashlib.file_digest(file, "sha256").hexdigest()
    if actual != expected[archive.name]:
        raise RuntimeError(f"Checksum mismatch. Remove {archive} and retry.")
    with ZipFile(archive) as zip_file:
        for name, destination in [
            ("node.exe", bundle / "node.exe"),
            ("LICENSE", licenses / "Node.js.txt"),
        ]:
            with zip_file.open(f"{stem}/{name}") as source, destination.open("wb") as output:
                shutil.copyfileobj(source, output)


def collect_licenses(licenses):
    python_license = Path(sys.base_prefix) / "LICENSE.txt"
    if python_license.is_file():
        shutil.copyfile(python_license, licenses / "Python.txt")
    for name in [
        "pywebview", "pystray", "Pillow", "numpy", "bottle", "proxy_tools",
        "pythonnet", "clr_loader", "cffi", "pycparser", "six",
        "typing_extensions", "PyInstaller",
    ]:
        dist = metadata.distribution(name)
        for file in dist.files or ():
            if not any(part.endswith(".dist-info") for part in file.parts):
                continue
            if "licenses" in file.parts or file.name.upper().startswith(("LICENSE", "COPYING", "NOTICE")):
                destination = licenses / name / Path(*file.parts[1:])
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(dist.locate_file(file), destination)


def build_bundle(args):
    bundle = DIST / "Zen-Dock"
    work = DIST / "build"
    work.mkdir(parents=True, exist_ok=True)
    icon = ROOT / "shell" / "icon.ico"
    subprocess.run([
        sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir",
        "--windowed", "--noupx", "--name", "Zen-Dock", "--icon", str(icon),
        "--distpath", str(DIST), "--workpath", str(work), "--specpath", str(work),
        "--hidden-import", "pystray._win32", "--collect-data", "webview",
        "--exclude-module", "PyQt5", "--exclude-module", "PyQt6",
        "--exclude-module", "PySide2", "--exclude-module", "PySide6",
        "--add-data", f"{icon};shell", "--add-data", f"{icon.with_suffix('.png')};shell",
        str(ROOT / "shell" / "desktop.py"),
    ], cwd=ROOT, check=True)
    licenses = bundle / "licenses"
    licenses.mkdir()
    collect_licenses(licenses)
    collect_node(bundle, licenses, args.node_version, DIST / "downloads")
    for name in ("index.mjs", "package.json", "hub.config.example.json", "LICENSE"):
        shutil.copyfile(ROOT / name, bundle / name)
    for name in ("lib", "bin"):
        shutil.copytree(ROOT / name, bundle / name)
    shutil.copytree(ROOT / "sites" / "demo", bundle / "sites" / "demo")
    for name in ("zd.cmd", "open-cli.cmd"):
        shutil.copyfile(PACKAGING / name, bundle / name)
    return bundle


def inno_compiler(explicit_path):
    candidates = [
        explicit_path, shutil.which("ISCC.exe"),
        Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)")) / "Inno Setup 6" / "ISCC.exe",
        Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Inno Setup 6" / "ISCC.exe",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return Path(candidate).resolve()
    raise RuntimeError("Inno Setup 6 was not found. Install it or pass --iscc. Use --bundle-only to skip it.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle-only", action="store_true")
    parser.add_argument("--iscc", help="Path to ISCC.exe")
    parser.add_argument("--bootstrapper", type=Path, help="Local Microsoft Evergreen Bootstrapper")
    parser.add_argument("--node-version", default=NODE_VERSION, help="Node.js release to bundle, without the v prefix")
    args = parser.parse_args()
    if sys.platform != "win32" or platform.machine().upper() not in {"AMD64", "X86_64"} or sys.maxsize < 2**32:
        parser.error("Build using a Windows x64 Python interpreter.")
    if not all(part.isdecimal() for part in args.node_version.split(".")) or args.node_version.count(".") != 2:
        parser.error("--node-version must be a three-part release number.")
    compiler = None if args.bundle_only else inno_compiler(args.iscc)
    bundle = build_bundle(args)
    print(f"Bundle: {bundle}", flush=True)
    if compiler is None:
        return
    bootstrapper = args.bootstrapper or download(
        WEBVIEW2_URL, DIST / "downloads" / "MicrosoftEdgeWebview2Setup.exe"
    )
    if not bootstrapper.is_file():
        raise FileNotFoundError(bootstrapper)
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    subprocess.run([
        str(compiler), f"/DAppVersion={version}", f"/DBundleDirectory={bundle}",
        f"/DOutputDirectory={DIST}", f"/DBootstrapper={bootstrapper.resolve()}",
        str(PACKAGING / "Zen-Dock.iss"),
    ], cwd=PACKAGING, check=True)
    print(f"Installer: {DIST / 'Zen-Dock-Setup.exe'}", flush=True)


if __name__ == "__main__":
    main()
