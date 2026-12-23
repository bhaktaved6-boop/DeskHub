"""
Copy DeskHub to Google Drive (needs Google Drive for desktop).

    My Drive/DeskHub/DeskHub.apk   the newest phone app
    My Drive/DeskHub/DeskHub-<version>.apk and DeskHub-Setup-<version>.zip   each release, kept
    My Drive/DeskHub/DeskHub/      this folder
    My Drive/DeskHub Backups/      your data, one file a day, the last 30 kept (see data_backup.py)

One way, PC to Drive: files deleted here are deleted from that copy too, and edits made
in Drive are overwritten. The Windows task "DeskHub Drive sync" runs this every 15 minutes.
Results go to data/drive_sync.log.

Left out of the DeskHub copy: data/ and rebuildable caches. Your data goes in its own folder, so
sharing the DeskHub folder doesn't share your tasks and notes. The Canvas connection and the
phone pairing code are never copied.

    python drive_sync.py backups               list the backups
    python drive_sync.py restore 2027-01-22    put that day's backup back (quit DeskHub first)
"""
import ctypes
import shutil
import string
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import data_backup

ROOT = Path(__file__).resolve().parent
APK = ROOT / "android" / "build" / "DeskHub.apk"
DATA = ROOT / "data"
LOG = DATA / "drive_sync.log"
BACKUP_FOLDER = "DeskHub Backups"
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
    try:
        made = data_backup.back_up(DATA, drive / BACKUP_FOLDER)
        if made:
            log(f"backed up your data: {made.name}")
        backup_ok = True
    except Exception as e:  # still copy the app; the next run tries the backup again
        log(f"data backup failed: {e!r}")
        backup_ok = False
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
    return 0 if backup_ok else 1


def deskhub_running():
    k32 = ctypes.windll.kernel32
    k32.OpenMutexW.restype = ctypes.c_void_p
    k32.CloseHandle.argtypes = [ctypes.c_void_p]
    handle = k32.OpenMutexW(0x00100000, False, "DeskHubSingleInstance")  # SYNCHRONIZE; deskhub.pyw holds this
    if handle:
        k32.CloseHandle(handle)
    return bool(handle)


def backup_command(args):
    drive = my_drive()
    if not drive:
        sys.exit("Google Drive isn't running. Start it, then try again.")
    files = {f.stem.removeprefix("deskhub-data-"): f for f in data_backup.backups(drive / BACKUP_FOLDER)}
    if args == ["backups"]:
        print("\n".join(files) or "No backups yet.")
    elif len(args) == 2 and args[0] == "restore":
        if args[1] not in files:
            sys.exit(f"No backup for {args[1]}. Run 'python drive_sync.py backups' to list them.")
        if deskhub_running():
            sys.exit("DeskHub is open. Quit it first (Settings > Quit DeskHub), then run this again.")
        before = data_backup.restore(files[args[1]], DATA)
        print(f"Restored {args[1]}. The data it replaced is in {before}. You can start DeskHub now.")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        backup_command(sys.argv[1:])
        sys.exit()
    try:
        sys.exit(main())
    except Exception as e:
        log(f"failed: {e!r}")
        sys.exit(1)
