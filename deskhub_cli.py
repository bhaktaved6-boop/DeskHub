"""
Push tasks and events into DeskHub from anywhere (Claude, scripts, Task Scheduler).

DeskHub watches data/inbox/ and merges any JSON dropped there within ~1 second
(or the next time it starts). Items with an "id" are upserted, so re-syncing
the same source never creates duplicates.

Examples
  python deskhub_cli.py task "Finish lab report" --due 2026-12-22 --id canvas-123
  python deskhub_cli.py event "Dentist" --date 2026-12-23 --time 15:00 --id gcal-abc
  python deskhub_cli.py done canvas-123
  python deskhub_cli.py remove gcal-abc
  python deskhub_cli.py sync batch.json        # a full inbox payload (see README)
  python deskhub_cli.py list                   # current tasks/events as JSON
"""
import argparse
import json
import sys
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent
INBOX = ROOT / "data" / "inbox"
STATE = ROOT / "data" / "state.json"


def drop(payload):
    INBOX.mkdir(parents=True, exist_ok=True)
    name = f"{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}.json"
    tmp = INBOX / (name + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    tmp.rename(INBOX / name)  # atomic: DeskHub never sees a half-written file
    print(f"queued {INBOX / name}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--source", default="claude", help="label shown in DeskHub (default: claude)")
    sub = p.add_subparsers(dest="cmd", required=True)

    t = sub.add_parser("task")
    t.add_argument("text")
    t.add_argument("--due", help="YYYY-MM-DD")
    t.add_argument("--id", help="stable id from the source, for de-duplication")
    t.add_argument("--notes")

    e = sub.add_parser("event")
    e.add_argument("text")
    e.add_argument("--date", required=True, help="YYYY-MM-DD")
    e.add_argument("--time", default="", help="HH:MM (24h), blank for all-day")
    e.add_argument("--id")

    d = sub.add_parser("done")
    d.add_argument("id")
    r = sub.add_parser("remove")
    r.add_argument("ids", nargs="+")
    s = sub.add_parser("sync")
    s.add_argument("file")
    sub.add_parser("list")

    a = p.parse_args()
    if a.cmd == "task":
        drop({"source": a.source, "tasks": [{"text": a.text, "due": a.due, "id": a.id, "notes": a.notes}]})
    elif a.cmd == "event":
        drop({"source": a.source, "events": [{"text": a.text, "date": a.date, "time": a.time, "id": a.id}]})
    elif a.cmd == "done":
        state = json.loads(STATE.read_text(encoding="utf-8"))
        for items in state.get("todos", {}).values():
            for item in items:
                if item.get("extId") == a.id:
                    drop({"source": a.source, "tasks": [{"id": a.id, "text": item["text"], "due": item.get("due"), "done": True}]})
                    return
        sys.exit(f"no task with id {a.id}")
    elif a.cmd == "remove":
        drop({"source": a.source, "remove": a.ids})
    elif a.cmd == "sync":
        payload = json.loads(Path(a.file).read_text(encoding="utf-8-sig"))
        payload.setdefault("source", a.source)
        drop(payload)
    elif a.cmd == "list":
        state = json.loads(STATE.read_text(encoding="utf-8")) if STATE.exists() else {}
        print(json.dumps({"todos": state.get("todos", {}), "events": state.get("events", {})}, indent=2))


if __name__ == "__main__":
    main()
