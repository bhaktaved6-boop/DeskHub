"""
Daily backup of your DeskHub data: tasks, events, routines, automations, notes, plugin data
and settings. drive_sync.py calls this; see there for where backups go and how to restore.

One JSON file per day. Sign-ins never go in: only state.json and plugin_data.json are read
(the phone pairing code is in another file), the Canvas plugin's data is skipped, and so is
any saved value whose name looks like a password or token.
"""
import json
import os
import re
import shutil
from datetime import datetime
from pathlib import Path

KEEP = 30                  # daily files to keep
SKIP_PLUGINS = {"canvas"}  # its data is the Canvas connection plus what Canvas sent, which it fetches again
SECRET = re.compile(r"token|secret|passw|credential|oauth|authorization|cookie|api_?-?key|private_?-?key|pairing", re.I)
NAME = re.compile(r"deskhub-data-\d{4}-\d{2}-\d{2}\.json")


def without_secrets(value):
    if isinstance(value, dict):
        return {k: without_secrets(v) for k, v in value.items() if not SECRET.search(k)}
    if isinstance(value, list):
        return [without_secrets(v) for v in value]
    return value


def with_secrets(value, current):
    """The backed-up value plus the secrets this PC has now, which the backup left out."""
    if not isinstance(value, dict) or not isinstance(current, dict):
        return value
    out = {k: with_secrets(v, current.get(k)) for k, v in value.items()}
    out.update({k: v for k, v in current.items() if SECRET.search(k)})
    return out


def read_object(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError(f"{path.name} isn't DeskHub data")
    return data


def write_json(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def backups(folder):
    """Backup files, oldest first."""
    return sorted(p for p in folder.glob("deskhub-data-*.json") if NAME.fullmatch(p.name)) if folder.is_dir() else []


def back_up(data_dir, folder, now=None):
    """Save today's backup unless it's there already. Returns its path if one was made.
    Raises if the data can't be read, so a damaged file never becomes a backup."""
    now = now or datetime.now()
    target = folder / f"deskhub-data-{now:%Y-%m-%d}.json"
    if target.exists() or not (data_dir / "state.json").exists():
        return None
    state = read_object(data_dir / "state.json")
    if not state.get("version"):  # DeskHub writes {} until its window has loaded once
        return None
    plugin_file = data_dir / "plugin_data.json"
    plugins = read_object(plugin_file) if plugin_file.exists() else {}
    folder.mkdir(exist_ok=True)
    write_json(target, {
        "made": now.isoformat(timespec="seconds"),
        "state": without_secrets(state),
        "plugins": {pid: without_secrets(d) for pid, d in plugins.items() if pid not in SKIP_PLUGINS},
    })
    for old in backups(folder)[:-KEEP]:
        old.unlink()
    return target


def restore(backup, data_dir, now=None):
    """Put a backup back. DeskHub must be closed, or it would save over it.
    This PC's sign-ins stay as they are. Returns the folder holding the data it replaced."""
    saved = read_object(backup)
    state, plugins = saved.get("state"), saved.get("plugins")
    if not isinstance(state, dict) or not state.get("version") or not isinstance(plugins, dict):
        raise ValueError(f"{backup.name} isn't a DeskHub backup")

    data_dir.mkdir(exist_ok=True)
    before = data_dir / f"before-restore-{now or datetime.now():%Y%m%d-%H%M%S}"
    before.mkdir()
    current = {}
    for name in ("state.json", "plugin_data.json"):
        f = data_dir / name
        if f.exists():
            shutil.copy2(f, before / name)
        try:
            current[name] = read_object(f)
        except (OSError, ValueError):  # missing or damaged, which may be why you're restoring
            current[name] = {}

    now_plugins = current["plugin_data.json"]
    plugins = with_secrets(plugins, now_plugins)
    for pid in SKIP_PLUGINS & now_plugins.keys():
        plugins[pid] = now_plugins[pid]
    # Canvas sends only what changed since its last sync. Forget those marks, so it sends
    # again anything that's newer than the backup.
    canvas = plugins.get("canvas")
    for item in (canvas.get("sent") or {}).values() if isinstance(canvas, dict) else ():
        item["h"] = ""
    write_json(data_dir / "plugin_data.json", plugins)
    write_json(data_dir / "state.json", with_secrets(state, current["state.json"]))
    return before
