"""Phone sync: a small HTTP server so DeskHub for Android can sync over home Wi-Fi.

The phone sends what it last agreed with the PC (base) and what it has now (local).
The PC compares both with its own data, item by item (a three-way merge), so a change
made on either side wins over an unchanged copy, deletions carry over, and nothing is
lost when both sides were edited (the phone's newer edit wins a true conflict).

What syncs: tasks, events and routines, plus the saved data of a few plugins
(SYNC_PLUGINS). Settings, automations and pinned shortcuts stay per device. Keys in
plugin data that start with "_" are device-local and never sync. The Canvas token
never leaves the PC.

Every request must carry the pairing code (X-DeskHub-Code header), shown in
DeskHub's Settings on the PC.
"""
import hmac
import json
import secrets
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 8765
SYNC_PLUGINS = ("subscriptions", "focus-timer", "classes", "quick-notes", "deadline", "weather")
PHONE_SKIP = {"clipboard", "canvas", "google-calendar"}  # PC-only plugins (Android blocks clipboard reading; Canvas syncs as tasks; the PC sends the phone's events to Google)


# ---------------------------------------------------------------- flatten / merge
def flatten(state, plugin_data):
    """State and plugin data as {key: value}, the shape both devices compare."""
    out = {}
    for bucket, prefix in (("todos", "t"), ("events", "e")):
        for date, items in (state.get(bucket) or {}).items():
            for it in items or []:
                if not isinstance(it, dict) or "id" not in it:
                    continue
                key = f"{prefix}:r:{it['routine']}@{date}" if it.get("routine") else f"{prefix}:{it['id']}"
                out[key] = {"d": date, "v": it}
    for r in state.get("routines") or []:
        if isinstance(r, dict) and "id" in r:
            out[f"r:{r['id']}"] = {"v": r}
    for pid in SYNC_PLUGINS:
        data = plugin_data.get(pid)
        if isinstance(data, dict):
            shared = {k: v for k, v in data.items() if not str(k).startswith("_")}
            if shared:
                out[f"p:{pid}"] = {"v": shared}
    return out


def merge3(base, phone, pc):
    merged = {}
    for k in set(base) | set(phone) | set(pc):
        b, a, c = base.get(k), phone.get(k), pc.get(k)
        if a == c:
            v = a
        elif a == b:
            v = c
        elif c == b:
            v = a
        elif b is None and k.startswith("p:"):
            v = c  # first sync: the PC's plugin data wins over the phone's starter data
        else:  # both changed: the phone's edit wins, but an edit beats a delete
            v = a if a is not None else c
        if v is not None:
            merged[k] = v
    return merged


def unflatten(flat, state, plugin_data, order=()):
    """Write merged values back, keeping list order (order: keys in preferred order).
    Returns the plugin ids whose data changed."""
    todos, events, routines = {}, {}, []
    rank = {k: i for i, k in enumerate(order)}
    for k, val in sorted(flat.items(), key=lambda kv: (rank.get(kv[0], 1e12), kv[0])):
        if k.startswith("t:"):
            todos.setdefault(val["d"], []).append(val["v"])
        elif k.startswith("e:"):
            events.setdefault(val["d"], []).append(val["v"])
        elif k.startswith("r:"):
            routines.append(val["v"])
    order = {r.get("id"): i for i, r in enumerate(state.get("routines") or [])}
    routines.sort(key=lambda r: order.get(r.get("id"), 1e9))
    state["todos"], state["events"], state["routines"] = todos, events, routines
    changed = []
    for pid in SYNC_PLUGINS:
        val = flat.get(f"p:{pid}")
        old = plugin_data.get(pid) or {}
        local = {k: v for k, v in old.items() if str(k).startswith("_")}
        new = {**(val["v"] if val else {}), **local}
        if new != old:
            plugin_data[pid] = new
            changed.append(pid)
    return changed


# ---------------------------------------------------------------- server
class SyncServer:
    def __init__(self, app, config_path, log):
        self.app, self.log = app, log
        self.config_path = config_path
        try:
            self.config = json.loads(config_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.config = {}
        if not self.config.get("code"):
            self.config["code"] = f"{secrets.randbelow(10**8):08d}"
            config_path.write_text(json.dumps(self.config, indent=2), encoding="utf-8")
        self.lock = threading.Lock()
        self.last_sync = None
        self.error = None

    def info(self):
        return {"port": PORT, "code": self.config["code"], "addresses": local_addresses(),
                "lastSync": self.last_sync, "error": self.error}

    def start(self):
        server_ref = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _reply(self, code, obj):
                body = json.dumps(obj).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _authed(self):
                got = self.headers.get("X-DeskHub-Code", "")
                if hmac.compare_digest(got.encode(), server_ref.config["code"].encode()):
                    return True
                self._reply(401, {"error": "Wrong pairing code"})
                return False

            def _body(self):
                n = int(self.headers.get("Content-Length") or 0)
                if n > 20_000_000:
                    raise ValueError("too large")
                return json.loads(self.rfile.read(n).decode("utf-8") or "{}")

            def do_GET(self):
                if not self._authed():
                    return
                try:
                    if self.path == "/ping":
                        self._reply(200, {"ok": True, "name": socket.gethostname()})
                    elif self.path == "/plugins":
                        self._reply(200, server_ref.phone_plugins())
                    else:
                        self._reply(404, {"error": "not found"})
                except Exception as e:
                    server_ref.log("sync GET failed", self.path, repr(e))
                    self._reply(500, {"error": str(e)})

            def do_POST(self):
                if not self._authed():
                    return
                try:
                    body = self._body()
                    if self.path == "/sync":
                        self._reply(200, server_ref.sync(body.get("base") or {}, body.get("local") or {}))
                    elif self.path == "/call":
                        res, ok = server_ref.app.plugins.call(str(body.get("pid")), str(body.get("action")), body.get("args") or {})
                        self._reply(200, {"ok": ok, "result": res})
                    else:
                        self._reply(404, {"error": "not found"})
                except Exception as e:
                    server_ref.log("sync POST failed", self.path, repr(e))
                    self._reply(500, {"error": str(e)})

        try:
            self.httpd = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
        except OSError as e:
            self.error = f"Port {PORT} is busy ({e.strerror})"
            self.log("phone sync not started:", self.error)
            return
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.log("phone sync listening on port", PORT)

    def phone_plugins(self):
        return [p for p in self.app.plugins.describe() if p["id"] not in PHONE_SKIP and not p.get("error")]

    def sync(self, base, phone):
        app = self.app
        with self.lock:
            pc = flatten(app.state, app.plugin_data)
            merged = merge3(base, phone, pc)
            if merged != pc:
                order = list(pc) + [k for k in phone if k not in pc]
                changed = unflatten(merged, app.state, app.plugin_data, order)
                app.save_state_file()
                if changed:
                    app.save_plugin_data()
                app.send("replaceState", {"todos": app.state["todos"], "events": app.state["events"],
                                          "routines": app.state["routines"], "pluginsChanged": bool(changed)})
            self.last_sync = time.time()
            return {"merged": merged, "order": list(pc) + [k for k in phone if k not in pc]}


def local_addresses():
    """This PC's LAN IPv4 addresses (what the phone types in)."""
    addrs = set()
    try:  # the address used to reach the internet is the most likely LAN one
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        addrs.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addrs.add(info[4][0])
    except OSError:
        pass
    ok = [a for a in addrs if not a.startswith(("127.", "169.254."))]
    return sorted(ok, key=lambda a: (not a.startswith(("192.168.", "10.")), a))
