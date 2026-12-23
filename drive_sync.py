"""
Copy DeskHub to Google Drive (needs Google Drive for desktop).

    My Drive/DeskHub/DeskHub.apk   the newest phone app
    My Drive/DeskHub/DeskHub-<version>.apk and DeskHub-Setup-<version>.zip   each release, kept
    My Drive/DeskHub/DeskHub/      this folder

One way, PC to Drive: files deleted here are deleted from that copy too, and edits made
in Drive are overwritten. The Windows task "DeskHub Drive sync" runs this every 15 minutes.
Results go to data/drive_sync.log.

Left out: data/ (Canvas connection, pairing code, tasks, notes) and rebuildable caches.
"""
import shutil
import string
import subprocess
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent
APK = ROOT / "android" / "build" / "DeskHub.apk"
LOG = ROOT / "data" / "drive_sync.log"
SKIP_DIRS = [str(ROOT / "data"), str(ROOT / "android" / "build"), "__pycache__", "node_modules", ".gradle"]


def log(text):
    old = LOG.read_text(encoding="utf-8").splitlines()[-200:] if LOG.exists() else []
    LOG.write_text("\n".join([*old, f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {text}"]) + "\n", encoding="utf-8")


def my_drive():
    for letter in string.ascii_uppercase:
        p = Path(f"{letter}:/My Drive")
        try:
            if p.is_dir():
                return p
        except OSError:
            pass
    return None


def main():
    drive = my_drive()
    if not drive:
        log("skipped: Google Drive isn't running")
        return 1
    if not (ROOT / "deskhub.pyw").exists():  # never mirror a half-missing folder over a good copy
        log("skipped: DeskHub folder looks incomplete")
        return 1
    dest = drive / "DeskHub"
    dest.mkdir(exist_ok=True)

    r = subprocess.run(["robocopy", str(ROOT), str(dest / "DeskHub"), "/MIR", "/XJ", "/FFT", "/R:1", "/W:2",
                        "/NP", "/NDL", "/NJH", "/XD", *SKIP_DIRS],
                       capture_output=True, text=True, errors="replace", creationflags=subprocess.CREATE_NO_WINDOW)
    if r.returncode >= 8:  # robocopy: 0-7 are kinds of success
        log(f"copy failed ({r.returncode}): {r.stdout[-600:]}")
        return 1

    new = []
    for f in [APK, *APK.parent.glob("DeskHub-*.apk"), *(ROOT / "dist").glob("DeskHub-Setup-*.zip")]:
        target = dest / f.name
        if f.exists() and (not target.exists() or target.read_bytes() != f.read_bytes()):
            shutil.copyfile(f, target)
            new.append(f.name)
    if r.returncode or new:
        log("updated" + (f" (new: {', '.join(new)})" if new else ""))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        log(f"failed: {e!r}")
        sys.exit(1)
