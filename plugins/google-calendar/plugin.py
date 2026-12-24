"""Google Calendar plugin: sends events you add in DeskHub to your Google Calendar.

Setup (from the widget): you paste script.gs into a Google Apps Script project in your own
Google account and publish it as a web app. DeskHub then posts changes to that web app, so
there is no Google password, API client or expiring token on this PC.

How it works
  * data/state.json is compared with a ledger of what was already sent. Whatever changed is
    sent, so every way of adding, editing or deleting an event is covered, including events
    that arrive from the phone. Only the PC sends.
  * Only your own events go out. Anything another source pushed in (Canvas, the daily sync)
    has a "source" or an "extId" and is skipped, as are events from before you connected.
  * The ledger's Google ids are mirrored to state["googleLinks"], where the inbox in ui/app.js
    uses them to recognise these events when the daily sync reads them back from Google.

Everything is kept in data/google_calendar.json, apart from the data that gets backed up. The
web app link and its key are encrypted with Windows DPAPI.
"""
import base64
import ctypes
import ctypes.wintypes as wt
import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / "data"
STATE, FILE, INBOX = DATA / "state.json", DATA / "google_calendar.json", DATA / "inbox"
SCRIPT = Path(__file__).with_name("script.gs")
URL_RE = re.compile(r"https://script\.google\.com/(?:a/macros/[\w.-]+|macros)/s/[\w-]+/exec")
BATCH = 25
KEEP_DAYS = 60   # forget events this long past
GONE_DAYS = 2    # remember deletions this long, in case a sync read Google just before them
UNTIL_RE = re.compile(r"\(until (\d{1,2})(?::(\d{2}))? (AM|PM)\)$")  # the Tell DeskHub box's "3-5pm"

_hub = None
_lock = threading.Lock()
_seen_mtime = None
_retry_at, _fails = 0, 0


# ---------------------------------------------------------------- secrets (DPAPI)
class _Blob(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi(data, encrypt):
    crypt = ctypes.windll.crypt32
    src = _Blob(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    out = _Blob()
    fn = crypt.CryptProtectData if encrypt else crypt.CryptUnprotectData
    if not fn(ctypes.byref(src), None, None, None, None, 0, ctypes.byref(out)):
        raise OSError("Windows could not " + ("encrypt" if encrypt else "decrypt") + " the Google Calendar link")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out.pbData)


def _seal(text):
    return base64.b64encode(_dpapi(text.encode(), True)).decode()


def _unseal(blob):
    return _dpapi(base64.b64decode(blob), False).decode()


# ---------------------------------------------------------------- files
def _read(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    return data if isinstance(data, dict) else None


def _load():
    return {"ledger": {}, "skip": [], **(_read(FILE) or {})}


def _save(st):
    tmp = FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(st, indent=2), encoding="utf-8")
    for tries_left in range(19, -1, -1):  # OneDrive or a virus scanner can hold the file for a moment
        try:
            return os.replace(tmp, FILE)
        except PermissionError:
            if not tries_left:
                raise
            time.sleep(0.1)


def _drop(payload):
    INBOX.mkdir(parents=True, exist_ok=True)
    name = f"{time.strftime('%Y%m%d-%H%M%S')}-google-{uuid.uuid4().hex[:6]}.json"
    tmp = INBOX / (name + ".tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    tmp.rename(INBOX / name)


# ---------------------------------------------------------------- what to send
def _my_events(state):
    """{id: (date, event)} for events you added yourself."""
    return {e["id"]: (day, e) for day, items in (state.get("events") or {}).items() for e in items or []
            if isinstance(e, dict) and e.get("id") and e.get("text") and not e.get("source") and not e.get("extId")}


def _key(day, e):  # ui/app.js builds the same string
    return f"{day}|{e.get('time') or ''}|{e['text']}"


def _series(e):
    return (e.get("repeat") or {}).get("series")


def _upsert(lid, day, e, gid):
    op = {"op": "upsert", "id": lid, "gid": gid, "date": day, "text": e["text"]}
    if e.get("time"):
        start = datetime.fromisoformat(f"{day}T{e['time']}")
        end = start + timedelta(hours=1)
        m = UNTIL_RE.search(e["text"])
        if m:
            end = start.replace(hour=int(m[1]) % 12 + (12 if m[3] == "PM" else 0), minute=int(m[2] or 0))
            if end <= start:
                end += timedelta(days=1)
        op.update(start=int(start.timestamp() * 1000), end=int(end.timestamp() * 1000))
    return op


def _plan(st, state, today):
    """Work out what Google needs. Updates the ledger for changes that need no request."""
    events, links, ledger = _my_events(state), state.get("googleLinks") or {}, st["ledger"]
    skip, ops = set(st["skip"]), []
    old = (today - timedelta(days=KEEP_DAYS)).isoformat()
    for lid, row in list(ledger.items()):
        if row["date"] < old or row.get("gone", time.time()) < time.time() - GONE_DAYS * 86400:
            del ledger[lid]
            continue
        linked = lid in links
        row["mirrored"] = row.get("mirrored", False) or linked
        if lid in events or row.get("gone"):
            continue
        if linked:
            ops.append({"op": "delete", "id": lid, "gid": row["gid"]})
        elif row["mirrored"]:
            # The link disappeared along with the event, so this is an older or reset state.json,
            # not you deleting something. Leave Google alone.
            del ledger[lid]
        # else: deleted before the link was saved. Wait for the link, then delete.
    for lid, (day, e) in events.items():
        row, key = ledger.get(lid), _key(day, e)
        if row and not row.get("gone"):
            if row["key"] == key:
                continue
            link = links.get(lid) or {}
            if link.get("pulled") and link.get("was") == key:  # the change came from Google
                row.update(key=key, date=day)
                continue
            ops.append(_upsert(lid, day, e, row["gid"]))
        elif lid not in skip and _series(e) not in skip and day >= today.isoformat():
            ops.append(_upsert(lid, day, e, None))
    return ops, events


def _mirror(st, state):
    want = {}
    for lid, row in st["ledger"].items():
        want[lid] = {"id": row["gid"].split("@")[0], "was": row["key"], **({"gone": True} if row.get("gone") else {})}
    have = {lid: {k: v for k, v in g.items() if k != "pulled"} for lid, g in (state.get("googleLinks") or {}).items()}
    if want != have:
        _drop({"source": "Google Calendar", "googleLinks": want, "quiet": True})


# ---------------------------------------------------------------- talking to the web app
class Problem(Exception):
    """Something to show the person as is."""


def _post(url, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", "User-Agent": "DeskHub/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:  # Google answers with a redirect to the result
            text = r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise Problem("Google refused the link. In Apps Script, deploy again with access set to Anyone.") from None
        if e.code == 404:
            raise Problem("Google can't find that web app. Copy its link again from Deploy > Manage deployments.") from None
        raise Problem(f"Google had a problem (HTTP {e.code}).") from None
    except OSError:
        raise Problem("Couldn't reach Google.") from None
    try:
        res = json.loads(text)
    except ValueError:
        raise Problem("The web app didn't answer as expected. Check that access is set to Anyone and that you allowed it to use your calendar.") from None
    if not res.get("ok"):
        if res.get("error") == "wrong key":
            raise Problem("The script in Google has a different key. Copy the script again, then deploy a new version.")
        raise Problem(f"The web app said: {res.get('error')}")
    return res


def _send(st, ops, events):
    url, key, errors = _unseal(st["url"]), _unseal(st["key"]), []
    for i in range(0, len(ops), BATCH):
        batch = ops[i:i + BATCH]
        results = {r.get("id"): r for r in _post(url, {"key": key, "ops": batch}).get("results", [])}
        for op in batch:
            lid, r = op["id"], results.get(op["id"]) or {"error": "no answer"}
            if r.get("error"):
                errors.append(r["error"])
            elif op["op"] == "delete":
                st["ledger"][lid]["gone"] = time.time()
            else:
                day, e = events[lid]
                st["ledger"][lid] = {"gid": r["gid"], "key": _key(day, e), "date": day,
                                     "mirrored": st["ledger"].get(lid, {}).get("mirrored", False)}
        _save(st)
    if errors:
        raise Problem(f"Google couldn't save {len(errors)} change{'s' if len(errors) > 1 else ''}: {errors[0]}")


def sync(force=False):
    global _seen_mtime, _retry_at, _fails
    with _lock:
        st = _load()
        if not st.get("url"):
            return
        try:
            mtime = STATE.stat().st_mtime_ns
        except OSError:
            return
        waiting = _retry_at and time.time() < _retry_at
        if not force and (waiting or (mtime == _seen_mtime and not _retry_at)):
            return
        state = _read(STATE)
        if not state or not isinstance(state.get("events"), dict):
            return
        try:
            ops, events = _plan(st, state, date.today())
            if ops:
                _send(st, ops, events)
                st["lastSent"] = time.time()
            st["error"] = ""
            _retry_at, _fails = 0, 0
        except Exception as e:
            if not isinstance(e, Problem):
                _hub.log("unexpected error:", repr(e))
            if st.get("error") != str(e):
                _hub.log("sending failed:", e)
            st["error"] = str(e)
            _fails += 1
            _retry_at = time.time() + min(1800, 30 * 2 ** min(_fails, 6))
        _save(st)
        _mirror(st, state)
        _seen_mtime = mtime  # last, so anything that failed above is done again on the next check
    _hub.emit("changed")


def _sync_in_background():
    if not _lock.locked():
        threading.Thread(target=sync, daemon=True).start()


# ---------------------------------------------------------------- actions for the widget
def status(_args):
    st = _load()
    return {"connected": bool(st.get("url")), "calendar": st.get("calendar", ""), "error": st.get("error", ""),
            "lastSent": st.get("lastSent"),
            "count": sum(1 for r in st["ledger"].values() if not r.get("gone") and r["date"] >= date.today().isoformat())}


def script(_args):
    """The script to paste into Google, with this PC's key in it."""
    with _lock:
        st = _load()
        if not st.get("key"):
            st["key"] = _seal(secrets.token_urlsafe(32))
            _save(st)
        return {"code": SCRIPT.read_text(encoding="utf-8").replace("__KEY__", _unseal(st["key"]))}


def connect(args):
    global _seen_mtime, _retry_at, _fails
    m = URL_RE.search(args.get("url") or "")
    if not m:
        return {"ok": False, "error": "Paste the Web app URL. It starts with https://script.google.com/ and ends in /exec."}
    with _lock:
        st, state = _load(), _read(STATE) or {}
        if not st.get("key"):
            return {"ok": False, "error": "Copy the script into Google first."}
        try:
            res = _post(m[0], {"key": _unseal(st["key"]), "ping": True})
        except Problem as e:
            return {"ok": False, "error": str(e)}
        mine, ledger = _my_events(state), st["ledger"]
        for lid in [k for k in ledger if k not in mine]:  # deleted while disconnected: leave Google alone
            del ledger[lid]
        for lid, g in (state.get("googleLinks") or {}).items():  # sent earlier, from a restored backup
            if lid in mine and lid not in ledger and not g.get("gone"):
                ledger[lid] = {"gid": g["id"] + "@google.com", "key": g["was"], "date": mine[lid][0], "mirrored": True}
        old = {} if args.get("includeExisting") else {k: v for k, v in mine.items() if k not in ledger}
        st["skip"] = sorted(set(old) | {_series(e) for _, e in old.values() if _series(e)})
        st.update(url=_seal(m[0]), calendar=res.get("calendar", ""), error="")
        _save(st)
        _seen_mtime, _retry_at, _fails = None, 0, 0
    _sync_in_background()
    return {"ok": True, "calendar": st["calendar"]}


def disconnect(_args):
    with _lock:  # the ledger and the links stay, so the daily sync still recognises what was sent
        st = _load()
        for k in ("url", "calendar", "error"):
            st.pop(k, None)
        _save(st)
    return {"ok": True}


def setup(hub):
    global _hub
    _hub = hub
    hub.action("status", status, label="_status")
    hub.action("script", script, label="_script")
    hub.action("connect", connect, label="_connect")
    hub.action("disconnect", disconnect, label="_disconnect")
    hub.action("retry", lambda _a: sync(force=True), label="_retry")
    hub.every(5, _sync_in_background)
