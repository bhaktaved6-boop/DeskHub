"""Games plugin: serves games.json (a short summary of your games: banners, updates, pity) to the widget.

games.json is rewritten by Claude when a hub is refreshed; the widget works out
countdowns itself, so the card stays current between refreshes.
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
SHORTCUTS = HERE.parents[1] / "shortcuts"


def data(_args):
    own = HERE / "games.json"  # your own games; not shipped (see games.example.json for the format)
    if not own.exists():
        return {"games": [], "setup": True}
    d = json.loads(own.read_text(encoding="utf-8"))
    for g in d.get("games", []):
        launch = g.get("launch")
        path = SHORTCUTS / launch if launch else None
        g["launchPath"] = str(path) if path and path.exists() else ""
    return d


def setup(hub):
    hub.action("data", data, label="_data")
