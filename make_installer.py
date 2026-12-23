"""
Package DeskHub for installing on another Windows PC.

    python make_installer.py

Makes dist/DeskHub-Setup/ and dist/DeskHub-Setup.zip. Copy the zip to the other PC,
unzip it, and double-click "Install DeskHub.cmd".

Only the app is packaged: interface, plugins and core. Personal data stays here:
data/ (tasks, events, settings, the Canvas connection, the phone pairing code),
shortcuts/ (your app shortcuts) and the Android project are left out.
"""
import os
import re
import shutil
import stat
import zipfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"
OUT = DIST / "DeskHub-Setup"
APP_FILES = ["deskhub.pyw", "deskhub_cli.py", "phone_sync.py", "claude_ask.py", "icons.py", "README.md"]
APP_DIRS = ["ui", "plugins"]
SKIP = shutil.ignore_patterns("__pycache__", "*.pyc", "games.json")  # games.json is your own Games card data

README = """DeskHub setup
=============

1. Unzip this folder anywhere (Downloads is fine).
2. Double-click "Install DeskHub.cmd".
   - If Python isn't installed, setup offers to install Python 3.12 (from python.org, via winget).
   - DeskHub goes to your user folder (C:\\Users\\<you>\\DeskHub). No admin rights needed.
   - The first install downloads about 300 MB of libraries and takes a few minutes.
3. DeskHub opens when setup finishes. Find it later in the Start menu.

To update: unzip a newer DeskHub-Setup and run "Install DeskHub.cmd" again. Your tasks, settings
and shortcuts are kept.

To uninstall: Start menu > "Uninstall DeskHub", or Settings > Apps > DeskHub. Shortcuts DeskHub
collected go back on the desktop, and desktop icons are shown again.

Note: DeskHub moves new desktop shortcuts into its Shortcuts drawer. To keep them on the
desktop, turn off Settings > Collect desktop shortcuts in DeskHub.
"""


def clear_readonly(fn, path, exc):
    """OneDrive marks synced folders read-only, which stops Windows deleting the old build."""
    if not isinstance(exc, PermissionError):
        raise exc
    os.chmod(path, stat.S_IWRITE)
    fn(path)


def main():
    if OUT.exists():
        shutil.rmtree(OUT, onexc=clear_readonly)
    app = OUT / "app"
    app.mkdir(parents=True)
    for f in APP_FILES:
        shutil.copy2(ROOT / f, app / f)
    for d in APP_DIRS:
        shutil.copytree(ROOT / d, app / d, ignore=SKIP)

    setup = OUT / "setup"
    setup.mkdir()
    for f in ("setup.ps1", "uninstall.ps1"):
        shutil.copy2(ROOT / "setup" / f, setup / f)
    req = (ROOT / "setup" / "requirements.txt").read_text(encoding="utf-8-sig")
    (setup / "requirements.txt").write_text(req, encoding="utf-8")
    (setup / "version.txt").write_text(date.today().strftime("%Y.%m.%d"), encoding="utf-8")
    shutil.copy2(ROOT / "setup" / "Install DeskHub.cmd", OUT / "Install DeskHub.cmd")
    (OUT / "READ ME.txt").write_text(README, encoding="utf-8")

    zpath = DIST / "DeskHub-Setup.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(OUT.rglob("*")):
            if p.is_file():
                z.write(p, Path("DeskHub-Setup") / p.relative_to(OUT))
    # Same version as the phone app; the named copy goes to Drive and releases.
    version = re.search(r'versionName="([^"]+)"', (ROOT / "android" / "AndroidManifest.xml").read_text(encoding="utf-8")).group(1)
    shutil.copyfile(zpath, DIST / f"DeskHub-Setup-{version}.zip")
    files = sum(1 for p in OUT.rglob("*") if p.is_file())
    print(f"{files} files -> {zpath} ({zpath.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
