"""Canvas plugin: keeps DeskHub's calendar and to-do list in step with Canvas.

Two ways to connect (set up from the widget):
  * Calendar feed link: Canvas -> Calendar -> "Calendar Feed". No token needed,
    but Canvas does not say in the feed whether you already submitted something.
  * Access token: Canvas -> Account -> Settings -> "+ New Access Token". Uses the
    Canvas API, so submitted work is checked off in DeskHub automatically.

Assignments, quizzes and discussions become tasks due on their due date; course
calendar events become events. Each item keeps a stable id ("canvas:assignment:123"),
so re-syncing updates items instead of duplicating them. Only items that changed
are pushed. The secret (feed link or token) is encrypted with Windows DPAPI, so
the copy in data/plugin_data.json is unreadable on any other account or PC.
"""
import base64
import ctypes
import ctypes.wintypes as wt
import hashlib
import json
import re
import threading
import time
import urllib.parse
import urllib.request
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

INBOX = Path(__file__).resolve().parents[2] / "data" / "inbox"
SOURCE = "Canvas"
SYNC_EVERY = 30 * 60          # seconds
LOOK_BACK, LOOK_AHEAD = 7, 60  # days of Canvas items to keep in DeskHub

_hub = None
_lock = threading.Lock()


# ---------------------------------------------------------------- secrets (DPAPI)
class _Blob(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi(data, encrypt):
    crypt = ctypes.windll.crypt32
    src = _Blob(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    out = _Blob()
    fn = crypt.CryptProtectData if encrypt else crypt.CryptUnprotectData
    if not fn(ctypes.byref(src), None, None, None, None, 0, ctypes.byref(out)):
        raise OSError("Windows could not " + ("encrypt" if encrypt else "decrypt") + " the Canvas secret")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out.pbData)


def _seal(text):
    return base64.b64encode(_dpapi(text.encode(), True)).decode()


def _unseal(blob):
    return _dpapi(base64.b64decode(blob), False).decode()


# ---------------------------------------------------------------- helpers
def _course(name):
    """'26 FALL MATH 151 561-569 ...' -> 'MATH 151' (falls back to the full name)."""
    if not name:
        return ""
    m = re.search(r"\b([A-Z]{3,4})[ -]?(\d{3})\b", name)
    return f"{m.group(1)} {m.group(2)}" if m else name.strip()


def _local(dt):
    return dt.astimezone() if dt.tzinfo else dt


def _fmt_time(dt):
    return dt.strftime("%I:%M %p").lstrip("0")


def _get(url, headers=None):
    req = urllib.request.Request(url, headers={"User-Agent": "DeskHub-Canvas/1.0", **(headers or {})})
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.read().decode("utf-8", "replace"), r.headers


def _item(kind, item_id, text, when, all_day, course, url="", done=None):
    """One normalized Canvas item. kind: 'task' or 'event'."""
    c = _course(course)
    label = f"{text} · {c}" if c and c not in text else text
    out = {"kind": kind, "id": f"canvas:{item_id}", "text": label, "date": when.date().isoformat() if isinstance(when, datetime) else when.isoformat(),
           "time": "" if all_day else when.strftime("%H:%M"), "url": url, "course": c}
    if kind == "task":
        out["notes"] = " · ".join(x for x in ((f"Due {_fmt_time(when)}" if not all_day else ""), c, url) if x)
    if done is not None:
        out["done"] = done
    return out


# ---------------------------------------------------------------- calendar feed (.ics)
def _unescape(v):
    return v.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")


def _parse_dt(params, value):
    value = value.strip()
    if "VALUE=DATE" in params or re.fullmatch(r"\d{8}", value):
        return datetime.strptime(value[:8], "%Y%m%d").date(), True
    if value.endswith("Z"):
        return datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc).astimezone(), False
    return datetime.strptime(value[:15], "%Y%m%dT%H%M%S"), False  # TZID times: treat as local


def parse_ics(text):
    lines = []
    for raw in text.splitlines():
        if raw[:1] in (" ", "\t") and lines:
            lines[-1] += raw[1:]
        else:
            lines.append(raw)
    items, ev = [], None
    for line in lines:
        if line == "BEGIN:VEVENT":
            ev = {}
        elif line == "END:VEVENT" and ev is not None:
            if ev.get("UID") and ev.get("DTSTART"):
                items.append(ev)
            ev = None
        elif ev is not None and ":" in line:
            key, value = line.split(":", 1)
            name, _, params = key.partition(";")
            ev[name.upper()] = (params, value) if name.upper() in ("DTSTART",) else _unescape(value)
    out = []
    for ev in items:
        when, all_day = _parse_dt(*ev["DTSTART"])
        uid = ev["UID"]
        summary = ev.get("SUMMARY", "Canvas item")
        course = ""
        m = re.match(r"^(.*?)\s*\[([^\]]+)\]\s*$", summary)
        if m:
            summary, course = m.group(1), m.group(2)
        m = re.search(r"(assignment|quiz|discussion_topic|calendar-event|calendar_event)-(\d+)", uid)
        kind_id = f"{m.group(1).replace('-', '_')}:{m.group(2)}" if m else re.sub(r"[^\w:.-]", "_", uid)
        is_task = bool(m) and m.group(1) != "calendar-event" and m.group(1) != "calendar_event"
        out.append(_item("task" if is_task else "event", kind_id, summary, when, all_day, course, ev.get("URL", "")))
    return out


# ---------------------------------------------------------------- Canvas API
def _base(domain):
    # http only for a local test server; real Canvas is always https
    return f"http://{domain}" if domain.split(":")[0] in ("127.0.0.1", "localhost") else f"https://{domain}"


def _pages(domain, token, path, params, limit=20):
    """Yield every item of a paginated Canvas list endpoint."""
    url = f"{_base(domain)}{path}?{urllib.parse.urlencode(params, doseq=True)}"
    for _ in range(limit):
        body, headers = _get(url, {"Authorization": f"Bearer {token}"})
        data = json.loads(body)
        yield from (data if isinstance(data, list) else [data])
        nxt = re.search(r'<([^>]+)>;\s*rel="next"', headers.get("Link", "") or "")
        if not nxt:
            return
        url = nxt.group(1)


def _text(html):
    """Canvas message HTML -> readable plain text."""
    t = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", html or "")
    t = re.sub(r"(?i)<br\s*/?>|</p>|</li>|</div>|</h\d>", "\n", t)
    t = re.sub(r"<[^>]+>", " ", t)
    for a, b in (("&nbsp;", " "), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&#39;", "'")):
        t = t.replace(a, b)
    t = re.sub(r"[ \t\r\f\v]+", " ", t)
    return re.sub(r"\n\s*\n+", "\n\n", t).strip()


def fetch_messages(domain, token, days=3):
    """Recent course announcements and inbox conversations, as plain text.

    Read-only: conversations are fetched with auto_mark_as_read=false, so nothing
    is marked read in Canvas.
    """
    since = datetime.now(timezone.utc) - timedelta(days=days)
    courses = [c for c in _pages(domain, token, "/api/v1/courses", {"enrollment_state": "active", "per_page": 100})
               if c.get("id") and not c.get("access_restricted_by_date")]
    names = {f"course_{c['id']}": c.get("course_code") or c.get("name", "") for c in courses}
    out = {"since": since.isoformat(), "announcements": [], "conversations": []}
    if names:
        params = {"context_codes[]": list(names), "start_date": since.date().isoformat(),
                  "end_date": (date.today() + timedelta(days=1)).isoformat(), "per_page": 50}
        for a in _pages(domain, token, "/api/v1/announcements", params, limit=5):
            out["announcements"].append({
                "id": f"announcement:{a.get('id')}", "course": _course(names.get(a.get("context_code"), "")),
                "title": a.get("title", ""), "posted": a.get("posted_at"), "author": (a.get("author") or {}).get("display_name", ""),
                "url": a.get("html_url", ""), "text": _text(a.get("message"))[:4000]})
    for c in _pages(domain, token, "/api/v1/conversations", {"scope": "inbox", "per_page": 50}, limit=2):
        last = c.get("last_message_at") or c.get("last_authored_message_at")
        if not last or datetime.fromisoformat(last.replace("Z", "+00:00")) < since:
            continue
        full = next(_pages(domain, token, f"/api/v1/conversations/{c['id']}", {"auto_mark_as_read": "false"}, limit=1), {})
        people = {p.get("id"): p.get("name", "") for p in full.get("participants", c.get("participants", []))}
        msgs = [{"from": people.get(m.get("author_id"), ""), "at": m.get("created_at"), "text": _text(m.get("body"))[:3000]}
                for m in (full.get("messages") or [])[:5]]
        out["conversations"].append({
            "id": f"conversation:{c['id']}", "course": _course(c.get("context_name", "")), "subject": c.get("subject") or "(no subject)",
            "last": last, "unread": c.get("workflow_state") == "unread", "messages": msgs})
    return out


def fetch_api(domain, token):
    today = date.today()
    params = {"start_date": (today - timedelta(days=LOOK_BACK)).isoformat(),
              "end_date": (today + timedelta(days=LOOK_AHEAD)).isoformat(), "per_page": 100}
    out = []
    for p in _pages(domain, token, "/api/v1/planner/items", params):
        ptype = p.get("plannable_type", "")
        pl = p.get("plannable") or {}
        when_s = p.get("plannable_date") or pl.get("due_at") or pl.get("todo_date")
        if not when_s or ptype == "announcement":  # announcements are read by the daily Claude sync instead
            continue
        when = datetime.fromisoformat(when_s.replace("Z", "+00:00")).astimezone()
        course = p.get("context_name") or ""
        link = f"{_base(domain)}{p['html_url']}" if str(p.get("html_url", "")).startswith("/") else p.get("html_url", "")
        if ptype == "calendar_event":
            out.append(_item("event", f"calendar_event:{p.get('plannable_id')}", pl.get("title", "Event"), when, bool(pl.get("all_day")), course, link))
            continue
        subs = p.get("submissions") or {}
        override = p.get("planner_override") or {}
        done = bool(subs.get("submitted") or subs.get("graded") or subs.get("excused") or override.get("marked_complete"))
        out.append(_item("task", f"{ptype}:{p.get('plannable_id')}", pl.get("title") or pl.get("name") or "Canvas item",
                         when, False, course, link, done=done))
    return out


# ---------------------------------------------------------------- sync
def _drop(payload):
    INBOX.mkdir(parents=True, exist_ok=True)
    name = f"{time.strftime('%Y%m%d-%H%M%S')}-canvas-{uuid.uuid4().hex[:6]}.json"
    tmp = INBOX / (name + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    tmp.rename(INBOX / name)


def _fetch(cfg):
    if cfg.get("mode") == "api":
        return fetch_api(cfg["domain"], _unseal(cfg["secret"]))
    body, _ = _get(_unseal(cfg["secret"]))
    if "BEGIN:VCALENDAR" not in body:
        raise ValueError("That link didn't return a calendar. Copy the Calendar Feed link from Canvas again.")
    return parse_ics(body)


def sync(_args=None):
    st = _hub.storage
    cfg = st.get("config")
    if not cfg:
        return {"ok": False, "error": "Not connected"}
    with _lock:
        try:
            items = _fetch(cfg)
        except Exception as e:
            msg = str(e)
            api = cfg.get("mode") == "api"
            if "401" in msg:
                msg = ("Canvas rejected the access token. Make a new one and reconnect." if api
                       else "Canvas refused that link. Copy the Calendar Feed link from Canvas again.")
            elif "404" in msg or "403" in msg:
                msg = f"Canvas refused the request ({msg}). Check the " + ("school address." if api else "link.")
            st.update(lastError=msg, lastTry=time.time())
            _hub.save()
            _hub.log("sync failed:", msg)
            return {"ok": False, "error": msg}

        today = date.today()
        lo, hi = today - timedelta(days=LOOK_BACK), today + timedelta(days=LOOK_AHEAD)
        # The feed has no submission status, so past feed items would all look overdue: skip them.
        lo_task = lo if cfg.get("mode") == "api" else today
        keep = [i for i in items
                if (lo_task if i["kind"] == "task" else today) <= date.fromisoformat(i["date"]) <= hi]
        # Past-due work that is already done is noise.
        keep = [i for i in keep if not (i["kind"] == "task" and i.get("done") and i["date"] < today.isoformat())]

        sent = st.get("sent", {})
        tasks, events, current = [], [], {}
        for i in keep:
            h = hashlib.sha1(json.dumps(i, sort_keys=True).encode()).hexdigest()[:12]
            current[i["id"]] = {"h": h, "date": i["date"]}
            if sent.get(i["id"], {}).get("h") == h:
                continue
            if i["kind"] == "task":
                t = {"id": i["id"], "text": i["text"], "due": i["date"], "notes": i.get("notes", "")}
                if "done" in i:
                    t["done"] = i["done"]
                tasks.append(t)
            else:
                events.append({"id": i["id"], "text": i["text"], "date": i["date"], "time": i["time"]})
        # Upcoming items that vanished from Canvas were deleted or unpublished there.
        remove = [k for k, v in sent.items() if k not in current and v["date"] >= today.isoformat()]
        if tasks or events or remove:
            _drop({"source": SOURCE, "tasks": tasks, "events": events, "remove": remove})
        # Remember what DeskHub has; forget entries long past so storage stays small.
        cutoff = (today - timedelta(days=30)).isoformat()
        sent = {k: v for k, v in sent.items() if k not in remove and v["date"] >= cutoff}
        sent.update(current)
        upcoming = sorted((i for i in keep if i["date"] >= today.isoformat() and not i.get("done")),
                          key=lambda i: (i["date"], i["time"] or "99"))
        st.update(sent=sent, lastSync=time.time(), lastTry=time.time(), lastError="",
                  upcoming=upcoming[:25], counts={"tasks": len(tasks), "events": len(events), "removed": len(remove)})
        _hub.save()
        _hub.log(f"synced: {len(keep)} items, pushed {len(tasks)} tasks / {len(events)} events, removed {len(remove)}")
        return {"ok": True, "pushed": len(tasks) + len(events), "removed": len(remove), "total": len(keep)}


def _sync_in_background():
    if _hub.storage.get("config") and not _lock.locked():
        threading.Thread(target=sync, daemon=True).start()


# ---------------------------------------------------------------- actions for the widget
def status(_args):
    st = _hub.storage
    cfg = st.get("config") or {}
    return {"connected": bool(cfg), "mode": cfg.get("mode"), "domain": cfg.get("domain"),
            "lastSync": st.get("lastSync"), "lastError": st.get("lastError", ""), "syncing": _lock.locked(),
            "upcoming": st.get("upcoming", []), "every": SYNC_EVERY}


def connect(args):
    mode = args.get("mode")
    if mode == "api":
        domain = re.sub(r"^https?://|/.*$", "", (args.get("domain") or "").strip().lower())
        token = (args.get("token") or "").strip()
        if not domain or not token:
            return {"ok": False, "error": "Enter your school's Canvas address and an access token."}
        cfg = {"mode": "api", "domain": domain, "secret": _seal(token)}
    else:
        url = (args.get("url") or "").strip().replace("webcal://", "https://")
        if not url.startswith("http"):
            return {"ok": False, "error": "Paste the Calendar Feed link from Canvas (it starts with https://)."}
        cfg = {"mode": "ics", "domain": urllib.parse.urlparse(url).netloc, "secret": _seal(url)}
    previous = _hub.storage.get("config")
    _hub.storage["config"] = cfg
    result = sync()
    if not result["ok"]:
        if previous:
            _hub.storage["config"] = previous
        else:
            _hub.storage.pop("config", None)
        _hub.save()
    return result


def disconnect(args):
    st = _hub.storage
    removed = 0
    if args.get("removeItems") and st.get("sent"):
        _drop({"source": SOURCE, "remove": list(st["sent"])})
        removed = len(st["sent"])
    for k in ("config", "sent", "upcoming", "lastSync", "lastError", "counts"):
        st.pop(k, None)
    _hub.save()
    return {"ok": True, "removed": removed}


def setup(hub):
    global _hub
    _hub = hub
    hub.action("status", status, label="_status")
    hub.action("connect", connect, label="_connect")
    hub.action("disconnect", disconnect, label="_disconnect")
    hub.action("sync", lambda a: sync(a), label="_sync")

    def sync_now(args):
        """For automations: sync, then say what happened."""
        if not _hub.storage.get("config"):
            hub.toast("Canvas isn't connected yet. Connect it on the Canvas card first.")
            return {"ok": False}
        r = sync(args)
        if not r["ok"]:
            hub.toast(f"Canvas sync failed: {r['error']}")
        elif r["pushed"] or r["removed"]:
            hub.toast(f"Canvas: {r['pushed']} updated, {r['removed']} removed ({r['total']} items)")
        else:
            hub.toast(f"Canvas: already up to date ({r['total']} items)")
        hub.emit("synced")
        return r

    hub.action("sync_now", sync_now, label="Sync Canvas now")
    hub.every(SYNC_EVERY, _sync_in_background)


# ---------------------------------------------------------------- command line (used by Claude's daily sync)
def _cli():
    """python plugins/canvas/plugin.py messages [--days 3]

    Prints recent Canvas announcements and inbox conversations as JSON, using the
    connection saved by the widget. Read-only. Needs the access-token connection.
    """
    import argparse
    import sys
    sys.stdout.reconfigure(encoding="utf-8")
    p = argparse.ArgumentParser(description=_cli.__doc__)
    p.add_argument("command", choices=["messages"])
    p.add_argument("--days", type=int, default=3)
    a = p.parse_args()
    data_file = INBOX.parent / "plugin_data.json"
    cfg = (json.loads(data_file.read_text(encoding="utf-8")) if data_file.exists() else {}).get("canvas", {}).get("config")
    if not cfg:
        print(json.dumps({"error": "Canvas isn't connected in DeskHub."}))
    elif cfg.get("mode") != "api":
        print(json.dumps({"error": "Canvas is connected with the calendar link, which can't read announcements or the inbox. "
                                   "Reconnect with an access token to include them."}))
    else:
        try:
            print(json.dumps(fetch_messages(cfg["domain"], _unseal(cfg["secret"]), a.days), indent=1, ensure_ascii=False))
        except Exception as e:
            print(json.dumps({"error": f"Canvas request failed: {e}"}))


if __name__ == "__main__":
    _cli()
