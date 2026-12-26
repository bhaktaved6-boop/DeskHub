"""
DeskHub - a see-through, full-screen desktop layer with a clock, calendar,
daily todos, a shortcuts drawer, automations and hot-reloading plugins.

Run:  pythonw deskhub.pyw      (or the DeskHub shortcut on the desktop)
Add --debug for web dev tools.
"""
import ctypes
import ctypes.wintypes as wt
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import traceback
import webbrowser
from datetime import datetime
from pathlib import Path

import webview

ROOT = Path(__file__).resolve().parent
UI_DIR = ROOT / "ui"
PLUGIN_DIR = ROOT / "plugins"
DATA_DIR = ROOT / "data"
INBOX_DIR = DATA_DIR / "inbox"
SHORTCUT_DIR = ROOT / "shortcuts"
STATE_FILE = DATA_DIR / "state.json"
PLUGIN_DATA_FILE = DATA_DIR / "plugin_data.json"
ICON_CACHE_FILE = DATA_DIR / "icon_cache.json"
COLLECTED_FILE = DATA_DIR / "collected.json"
LOG_FILE = DATA_DIR / "deskhub.log"
TITLE = "DeskHub"
SHORTCUT_EXT = {".lnk", ".url"}

for d in (DATA_DIR, PLUGIN_DIR, INBOX_DIR, SHORTCUT_DIR):
    d.mkdir(exist_ok=True)

user32 = ctypes.windll.user32
user32.GetWindow.restype = wt.HWND
user32.FindWindowW.restype = wt.HWND
user32.GetForegroundWindow.restype = wt.HWND
user32.GetWindowLongPtrW.restype = ctypes.c_ssize_t
user32.SetWindowLongPtrW.argtypes = [wt.HWND, ctypes.c_int, ctypes.c_ssize_t]
user32.SetWindowLongPtrW.restype = ctypes.c_ssize_t
user32.GetAncestor.restype = wt.HWND
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]


def log(*parts):
    line = f"[{datetime.now():%Y-%m-%d %H:%M:%S}] " + " ".join(str(p) for p in parts)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def read_json(path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return default


def write_json(path, data):
    tmp = Path(path).with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def pythonw():
    pyw = Path(sys.executable).with_name("pythonw.exe")
    return str(pyw if pyw.exists() else sys.executable)


def open_target(target):
    """Open a file, folder, app or URL the way Explorer would."""
    target = os.path.expandvars(str(target).strip().strip('"'))
    if not target:
        return
    if target.startswith(("http://", "https://", "mailto:")):
        webbrowser.open(target)
    else:
        os.startfile(target)


def windows_notify(title, message):
    """Show a native Windows notification without extra dependencies."""
    def q(s):  # PowerShell literal: single quotes (no $ expansion), real line breaks
        return " + [char]10 + ".join("'" + part.replace("'", "''") + "'" for part in str(s).split("\n"))
    ps = (
        "Add-Type -AssemblyName System.Windows.Forms;"
        "$n=New-Object System.Windows.Forms.NotifyIcon;"
        "$n.Icon=[System.Drawing.SystemIcons]::Information;"
        "$n.Visible=$true;"
        f"$n.ShowBalloonTip(6000,({q(title)}),({q(message)}),'Info');"
        "Start-Sleep -Seconds 7;$n.Dispose()"
    )
    subprocess.Popen(
        ["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps],
        creationflags=subprocess.CREATE_NO_WINDOW,
    )




def _desktop_defview():
    """The window that hosts the desktop icons (under Progman or a WorkerW)."""
    user32.FindWindowExW.restype = wt.HWND
    progman = user32.FindWindowW("Progman", None)
    dv = user32.FindWindowExW(progman, None, "SHELLDLL_DefView", None)
    w = None
    while not dv:
        w = user32.FindWindowExW(None, w, "WorkerW", None)
        if not w:
            break
        dv = user32.FindWindowExW(w, None, "SHELLDLL_DefView", None)
    return dv


def desktop_icons_visible():
    dv = _desktop_defview()
    lv = dv and user32.FindWindowExW(dv, None, "SysListView32", None)
    return bool(lv and user32.IsWindowVisible(lv))


def set_desktop_icons(show):
    """Same as right-click desktop > View > Show desktop icons."""
    if desktop_icons_visible() != bool(show):
        dv = _desktop_defview()
        if dv:
            user32.SendMessageW(dv, 0x0111, 0x7402, 0)  # WM_COMMAND, toggle icons
    return desktop_icons_visible()


def show_desktop_menu():
    """Open the normal Windows desktop menu at the mouse, by passing the right-click on to the desktop."""
    dv = _desktop_defview()
    if not dv:
        return False
    lv = user32.FindWindowExW(dv, None, "SysListView32", None)
    # The icon list takes desktop clicks. When icons are hidden, the window behind it does.
    target = lv if lv and user32.IsWindowVisible(lv) else dv
    pt = wt.POINT()
    if not user32.GetCursorPos(ctypes.byref(pt)):
        return False
    user32.ScreenToClient(wt.HWND(target), ctypes.byref(pt))
    pos = (pt.y & 0xFFFF) << 16 | (pt.x & 0xFFFF)
    # The desktop must be in front, or the menu stays open when you click away from it.
    user32.SetForegroundWindow(wt.HWND(user32.GetAncestor(wt.HWND(dv), 2)))  # GA_ROOT
    user32.PostMessageW(target, 0x0204, 0x0002, pos)  # WM_RBUTTONDOWN, MK_RBUTTON
    user32.PostMessageW(target, 0x0205, 0, pos)  # WM_RBUTTONUP
    return True


def desktop_dirs():
    user = Path(os.environ.get("USERPROFILE", "")) / "Desktop"
    try:
        buf = ctypes.create_unicode_buffer(260)
        ctypes.windll.shell32.SHGetFolderPathW(None, 0x0010, None, 0, buf)  # CSIDL_DESKTOPDIRECTORY
        user = Path(buf.value)
    except Exception:
        pass
    public = Path(os.environ.get("PUBLIC", r"C:\Users\Public")) / "Desktop"
    return user, public


# --------------------------------------------------------------------------
# Icons (extracted in a helper process, cached on disk)
# --------------------------------------------------------------------------
class IconCache:
    def __init__(self):
        self.cache = read_json(ICON_CACHE_FILE, {})
        self.lock = threading.Lock()

    @staticmethod
    def key(path):
        try:
            mtime = os.stat(path).st_mtime_ns
        except OSError:
            mtime = 0
        return hashlib.sha1(f"{path}|{mtime}".encode()).hexdigest()

    def get(self, path):
        return self.cache.get(self.key(path))

    def fill(self, paths):
        """Extract icons for any paths not cached. Returns True if anything was added."""
        missing = [p for p in paths if self.key(p) not in self.cache]
        if not missing:
            return False
        try:
            out = subprocess.run(
                [sys.executable, str(ROOT / "icons.py")],
                input=json.dumps(missing).encode(), capture_output=True, timeout=120,
                creationflags=subprocess.CREATE_NO_WINDOW,
            ).stdout
            found = json.loads(out.decode() or "{}")
        except Exception:
            log("icon extraction failed", traceback.format_exc(limit=2))
            return False
        with self.lock:
            for p, data in found.items():
                self.cache[self.key(p)] = data
            write_json(ICON_CACHE_FILE, self.cache)
        return bool(found)


# --------------------------------------------------------------------------
# Plugins
# --------------------------------------------------------------------------
class PluginHub:
    """The object a plugin.py receives in setup(hub)."""

    def __init__(self, app, plugin_id):
        self._app = app
        self.id = plugin_id
        self.actions = {}
        self.intervals = []

    def action(self, name, fn, label=None):
        self.actions[name] = {"fn": fn, "label": label or name}

    def every(self, seconds, fn):
        self.intervals.append({"every": max(1, seconds), "fn": fn, "last": 0})

    def notify(self, text, title=None):
        self._app.notify(title or self.id, text)

    def toast(self, text):
        self._app.send("toast", {"text": text})

    def add_todo(self, text, due=None):
        self._app.send("inbox", {"source": self.id, "tasks": [{"text": text, "due": due}]})

    def emit(self, event, data=None):
        self._app.send("plugin", {"plugin": self.id, "event": event, "data": data})

    @property
    def storage(self):
        return self._app.plugin_data.setdefault(self.id, {})

    def save(self):
        self._app.save_plugin_data()

    def log(self, *parts):
        log(f"[{self.id}]", *parts)


class PluginManager:
    def __init__(self, app):
        self.app = app
        self.plugins = {}
        self.lock = threading.RLock()

    def signature(self):
        sig = []
        for p in sorted(PLUGIN_DIR.rglob("*")):
            if p.is_file() and "__pycache__" not in p.parts:
                st = p.stat()
                sig.append((str(p), st.st_mtime_ns, st.st_size))
        return tuple(sig)

    def load_all(self):
        with self.lock:
            for info in self.plugins.values():
                mod = info.get("module")
                if mod and hasattr(mod, "teardown"):
                    try:
                        mod.teardown()
                    except Exception:
                        log("teardown failed", info["id"], traceback.format_exc())
            self.plugins = {}
            for folder in sorted(PLUGIN_DIR.iterdir()):
                if folder.is_dir() and (folder / "manifest.json").exists():
                    self._load(folder)
        log("plugins loaded:", ", ".join(self.plugins) or "none")

    def _load(self, folder):
        pid = folder.name
        manifest = read_json(folder / "manifest.json", {})
        info = {
            "id": pid,
            "name": manifest.get("name", pid),
            "description": manifest.get("description", ""),
            "icon": manifest.get("icon", "🧩"),
            "version": manifest.get("version", "1.0"),
            "column": manifest.get("column", "right"),
            "widget": "", "css": "", "error": "",
            "module": None,
            "hub": PluginHub(self.app, pid),
        }
        for name, key in (("widget.js", "widget"), ("widget.css", "css")):
            f = folder / name
            if f.exists():
                info[key] = f.read_text(encoding="utf-8")
        py = folder / "plugin.py"
        if py.exists():
            try:
                spec = importlib.util.spec_from_file_location(f"deskhub_plugin_{pid}_{time.time_ns()}", py)
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                if hasattr(mod, "setup"):
                    mod.setup(info["hub"])
                info["module"] = mod
            except Exception:
                info["error"] = traceback.format_exc(limit=3)
                log("plugin error", pid, info["error"])
        self.plugins[pid] = info

    def describe(self):
        keep = ("id", "name", "description", "icon", "version", "column", "widget", "css", "error")
        with self.lock:
            return [
                {k: info[k] for k in keep}
                | {"actions": [{"name": n, "label": a["label"]} for n, a in info["hub"].actions.items()]}
                for info in self.plugins.values()
            ]

    def call(self, pid, action, args=None):
        with self.lock:
            info = self.plugins.get(pid)
            act = info and info["hub"].actions.get(action)
        if not act:
            return None, False
        return act["fn"](args or {}), True

    def tick(self, enabled):
        now = time.time()
        with self.lock:
            items = [(pid, iv) for pid, info in self.plugins.items() if enabled(pid) for iv in info["hub"].intervals]
        for pid, iv in items:
            if now - iv["last"] >= iv["every"]:
                iv["last"] = now
                try:
                    iv["fn"]()
                except Exception:
                    log("interval error", pid, traceback.format_exc(limit=3))


# --------------------------------------------------------------------------
# App
# --------------------------------------------------------------------------
class App:
    def __init__(self):
        self.window = None
        self.hwnd = None
        self.state = read_json(STATE_FILE, {})
        self.plugin_data = read_json(PLUGIN_DATA_FILE, {})
        self.plugins = PluginManager(self)
        self.icons = IconCache()
        self.ready = False
        self.outbox = []
        self.fired = {}
        self.started_at = time.time()
        self.startup_done = False
        self.hotkey = None
        self.quick_hotkey = None
        self.raised = False  # temporarily in front (hotkey drawer)

    def setting(self, key, default=None):
        return self.state.get("settings", {}).get(key, default)

    # ---- messaging to the UI -------------------------------------------
    def send(self, kind, data):
        msg = json.dumps({"type": kind, "data": data})
        if not self.ready or not self.window:
            self.outbox.append(msg)
            return
        try:
            self.window.evaluate_js(f"window.DeskHub && DeskHub.receive({msg})")
        except Exception:
            log("send failed", traceback.format_exc(limit=2))

    def notify(self, title, text):
        self.send("toast", {"text": f"{title}: {text}" if title else text})
        if self.setting("windowsNotifications", True):
            windows_notify(title or TITLE, text)

    def save_plugin_data(self):
        write_json(PLUGIN_DATA_FILE, self.plugin_data)

    def save_state_file(self):
        write_json(STATE_FILE, self.state)

    def plugin_enabled(self, pid):
        return pid not in self.setting("disabledPlugins", [])

    # ---- desktop layer ---------------------------------------------------
    def place_on_desktop(self):
        """Cover the work area and sit just above the desktop, below all apps."""
        for _ in range(50):
            self.hwnd = user32.FindWindowW(None, TITLE)
            if self.hwnd:
                break
            time.sleep(0.1)
        if not self.hwnd:
            log("window handle not found")
            return
        GWL_EXSTYLE, GWLP_HWNDPARENT = -20, -8
        WS_EX_TOOLWINDOW, WS_EX_APPWINDOW, WS_EX_NOACTIVATE = 0x80, 0x40000, 0x08000000
        ex = user32.GetWindowLongPtrW(self.hwnd, GWL_EXSTYLE)
        ex = (ex | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW & ~WS_EX_NOACTIVATE
        user32.SetWindowLongPtrW(self.hwnd, GWL_EXSTYLE, ex)
        progman = user32.FindWindowW("Progman", None)
        if progman:  # owned by the desktop: survives "Show desktop", stays above it
            user32.SetWindowLongPtrW(self.hwnd, GWLP_HWNDPARENT, progman)
        self.unminimize()
        self.fit_work_area()
        self.push_to_bottom()

    def unminimize(self):
        # Launched hidden (startup VBS) or hit by "Show desktop": come back without stealing focus.
        if user32.IsIconic(self.hwnd) or not user32.IsWindowVisible(self.hwnd):
            user32.ShowWindow(self.hwnd, 4)  # SW_SHOWNOACTIVATE
            self.fit_work_area()

    def fit_work_area(self):
        rect = wt.RECT()
        user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(rect), 0)  # SPI_GETWORKAREA
        user32.SetWindowPos(self.hwnd, None, rect.left, rect.top, rect.right - rect.left,
                            rect.bottom - rect.top, 0x0004 | 0x0010)  # NOZORDER | NOACTIVATE

    def push_to_bottom(self):
        if self.hwnd:
            # HWND_BOTTOM; NOSIZE|NOMOVE|NOACTIVATE|NOOWNERZORDER
            user32.SetWindowPos(self.hwnd, wt.HWND(1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0200)

    def above_any_app(self):
        """True if some visible normal app window sits below us in the z-order."""
        GW_HWNDNEXT = 2
        h = user32.GetWindow(self.hwnd, GW_HWNDNEXT)
        cloaked = ctypes.c_int(0)
        for _ in range(400):
            if not h:
                return False
            cls = ctypes.create_unicode_buffer(64)
            user32.GetClassNameW(h, cls, 64)
            if cls.value in ("Progman", "WorkerW"):
                return False
            if user32.IsWindowVisible(h) and not user32.IsIconic(h):
                ex = user32.GetWindowLongPtrW(h, -20)
                ctypes.windll.dwmapi.DwmGetWindowAttribute(h, 14, ctypes.byref(cloaked), 4)
                if not (ex & 0x80) and not cloaked.value and user32.GetWindowTextLengthW(h):
                    return True
            h = user32.GetWindow(h, GW_HWNDNEXT)
        return False

    def raise_window(self):
        if not self.hwnd:
            return
        self.raised = True
        user32.SetWindowPos(self.hwnd, wt.HWND(0), 0, 0, 0, 0, 0x0001 | 0x0002)  # HWND_TOP
        # Alt tap lets us take focus from another app
        user32.keybd_event(0x12, 0, 0, 0)
        user32.keybd_event(0x12, 0, 2, 0)
        user32.SetForegroundWindow(self.hwnd)

    def lower_window(self):
        self.raised = False
        self.push_to_bottom()

    def desktop_loop(self):
        while True:
            time.sleep(0.4)
            try:
                if not self.hwnd:
                    continue
                self.unminimize()
                if not self.raised and self.above_any_app():
                    self.push_to_bottom()
            except Exception:
                log("desktop loop error", traceback.format_exc(limit=2))

    # ---- desktop shortcuts ------------------------------------------------
    def collect_desktop_shortcuts(self):
        """Move .lnk/.url files off the desktop into the shortcuts folder."""
        user_desk, public_desk = desktop_dirs()
        collected = read_json(COLLECTED_FILE, {"public": []})
        moved = 0
        for src_dir, public in ((user_desk, False), (public_desk, True)):
            if not src_dir.exists():
                continue
            for f in src_dir.iterdir():
                if f.suffix.lower() not in SHORTCUT_EXT or not f.is_file():
                    continue
                dest = SHORTCUT_DIR / f.name
                if public:
                    if f.name in collected["public"]:
                        continue  # copied before; the user may have removed it since
                    try:  # public desktop needs admin to change, so copy instead
                        if not dest.exists():
                            shutil.copy2(f, dest)
                        collected["public"].append(f.name)
                        moved += 1
                    except OSError:
                        pass
                else:
                    if dest.exists():
                        dest = SHORTCUT_DIR / f"{f.stem} ({int(time.time())}){f.suffix}"
                    try:
                        shutil.move(str(f), str(dest))
                        moved += 1
                    except OSError:
                        log("could not move", f)
        if moved:
            write_json(COLLECTED_FILE, collected)
            log(f"collected {moved} desktop shortcuts")
        return moved

    def restore_desktop_shortcuts(self):
        user_desk, _ = desktop_dirs()
        collected = read_json(COLLECTED_FILE, {"public": []})
        restored = 0
        for f in SHORTCUT_DIR.rglob("*"):
            if f.suffix.lower() in SHORTCUT_EXT and f.is_file():
                if f.name in collected["public"]:
                    f.unlink()  # the original is still on the public desktop
                else:
                    dest = user_desk / f.name
                    if not dest.exists():
                        shutil.move(str(f), str(dest))
                restored += 1
        return restored

    def shortcut_items(self):
        items = []
        for f in sorted(SHORTCUT_DIR.rglob("*"), key=lambda p: p.stem.lower()):
            if not f.is_file() or f.name.lower() == "desktop.ini":
                continue
            rel = f.relative_to(SHORTCUT_DIR)
            group = rel.parts[0] if len(rel.parts) > 1 else "Desktop"
            name = f.stem if f.suffix.lower() in SHORTCUT_EXT | {".exe"} else f.name
            items.append({"name": name, "path": str(f), "group": group, "img": self.icons.get(str(f))})
        return items

    def shortcut_signature(self):
        return tuple((str(p), p.stat().st_mtime_ns) for p in SHORTCUT_DIR.rglob("*"))

    def refresh_icons(self):
        paths = [i["path"] for i in self.shortcut_items()]
        paths += [s["target"] for s in self.state.get("shortcuts", []) if os.path.exists(os.path.expandvars(s.get("target", "")))]
        if self.icons.fill(paths):
            self.send("shortcutsChanged", {})

    # ---- automations ---------------------------------------------------
    def run_action(self, action):
        kind, value = action.get("type"), action.get("value", "")
        try:
            if kind == "open":
                open_target(value)
            elif kind == "shortcut":
                sc = next((s for s in self.state.get("shortcuts", []) if s.get("id") == value), None)
                if sc:
                    open_target(sc["target"])
                elif value and os.path.exists(value):
                    open_target(value)
            elif kind == "command":
                subprocess.Popen(value, shell=True, creationflags=subprocess.CREATE_NO_WINDOW)
            elif kind == "notify":
                self.notify(TITLE, value)
            elif kind == "todo":
                self.send("inbox", {"source": "automation", "tasks": [{"text": value}], "quiet": True})
            elif kind == "plugin":
                pid, _, name = value.partition(".")
                _, handled = self.plugins.call(pid, name)
                if not handled:
                    self.send("pluginAction", {"plugin": pid, "action": name})
        except Exception as e:
            log("action failed", action, traceback.format_exc(limit=2))
            self.send("toast", {"text": f"Automation step failed: {e}", "error": True})

    def run_automation(self, auto):
        log("running automation", auto.get("name"))
        for action in auto.get("actions", []):
            self.run_action(action)
        self.send("automationRan", {"id": auto.get("id"), "at": time.time()})

    def check_automations(self):
        now = datetime.now()
        today = now.strftime("%Y-%m-%d")
        for auto in self.state.get("automations", []):
            if not auto.get("enabled", True):
                continue
            trig, aid = auto.get("trigger", {}), auto.get("id")
            if trig.get("type") == "daily":
                if now.weekday() not in (trig.get("days") or list(range(7))):
                    continue
                try:
                    hh, mm = map(int, trig.get("time", "09:00").split(":"))
                except ValueError:
                    continue
                delta = (now - now.replace(hour=hh, minute=mm, second=0, microsecond=0)).total_seconds()
                key = f"{aid}:{today}:{trig.get('time')}"
                if 0 <= delta < 120 and key not in self.fired:
                    self.fired[key] = True
                    self.run_automation(auto)
            elif trig.get("type") == "interval":
                every = max(1, int(trig.get("minutes", 60))) * 60
                if time.time() - self.fired.get(aid, self.started_at) >= every:
                    self.fired[aid] = time.time()
                    self.run_automation(auto)
        if not self.startup_done:
            self.startup_done = True
            for auto in self.state.get("automations", []):
                if auto.get("enabled", True) and auto.get("trigger", {}).get("type") == "startup":
                    self.run_automation(auto)

    # ---- inbox (how Claude and scripts push tasks/events in) --------------
    def process_inbox(self):
        for f in sorted(INBOX_DIR.glob("*.json")):
            data = read_json(f, None)
            if data is None:
                if time.time() - f.stat().st_mtime > 30:  # still unreadable: give up
                    f.rename(f.with_suffix(".bad"))
                continue
            self.send("inbox", data)
            done = INBOX_DIR / "processed"
            done.mkdir(exist_ok=True)
            os.replace(f, done / f.name)
            old = sorted(done.glob("*.json"))
            for stale in old[:-30]:
                stale.unlink()

    # ---- background loops ----------------------------------------------
    def scheduler_loop(self):
        last_collect = 0
        while True:
            try:
                if self.ready:
                    self.check_automations()
                    self.plugins.tick(self.plugin_enabled)
                    if self.setting("collectDesktop", True) and time.time() - last_collect > 10:
                        last_collect = time.time()
                        self.collect_desktop_shortcuts()
            except Exception:
                log("scheduler error", traceback.format_exc(limit=3))
            time.sleep(5)

    def watcher_loop(self):
        """Hot reload plugins/UI, pick up inbox files and shortcut folder changes."""
        plugin_sig = self.plugins.signature()
        ui_sig = self._ui_signature()
        sc_sig = self.shortcut_signature()
        threading.Thread(target=self.refresh_icons, daemon=True).start()
        while True:
            time.sleep(1.2)
            try:
                sig = self.plugins.signature()
                if sig != plugin_sig:
                    time.sleep(0.3)  # let the editor finish writing
                    self.plugins.load_all()
                    plugin_sig = self.plugins.signature()
                    self.send("pluginsChanged", {})
                sig = self._ui_signature()
                if sig != ui_sig:
                    ui_sig = sig
                    if self.window:
                        self.ready = False
                        self.window.evaluate_js("location.reload()")
                sig = self.shortcut_signature()
                if sig != sc_sig:
                    sc_sig = sig
                    self.send("shortcutsChanged", {})
                    threading.Thread(target=self.refresh_icons, daemon=True).start()
                if self.ready:
                    self.process_inbox()
            except Exception:
                log("watcher error", traceback.format_exc(limit=3))

    def _ui_signature(self):
        return tuple((str(p), p.stat().st_mtime_ns) for p in sorted(UI_DIR.glob("*")) if p.is_file())

    def hotkey_loop(self):
        """A global hotkey brings DeskHub forward and opens the shortcuts drawer."""
        MOD_ALT, MOD_CONTROL, MOD_SHIFT, MOD_WIN, MOD_NOREPEAT, WM_HOTKEY = 1, 2, 4, 8, 0x4000, 0x0312
        candidates = [
            ("Ctrl+Shift+Space", MOD_CONTROL | MOD_SHIFT, 0x20),
            ("Ctrl+Alt+Space", MOD_CONTROL | MOD_ALT, 0x20),
            ("Ctrl+Alt+D", MOD_CONTROL | MOD_ALT, ord("D")),
            ("Win+Shift+D", MOD_WIN | MOD_SHIFT, ord("D")),
        ]
        for label, mods, vk in candidates:
            if user32.RegisterHotKey(None, 1, mods | MOD_NOREPEAT, vk):
                self.hotkey = label
                log("hotkey registered:", label)
                break
        else:
            log("no global hotkey available")
        # Second hotkey: quick-add a task from anywhere.
        for label, mods, vk in [("Ctrl+Shift+T", MOD_CONTROL | MOD_SHIFT, ord("T")),
                                ("Ctrl+Alt+T", MOD_CONTROL | MOD_ALT, ord("T")),
                                ("Ctrl+Alt+N", MOD_CONTROL | MOD_ALT, ord("N"))]:
            if user32.RegisterHotKey(None, 2, mods | MOD_NOREPEAT, vk):
                self.quick_hotkey = label
                log("quick-add hotkey registered:", label)
                break
        if not self.hotkey and not self.quick_hotkey:
            return
        msg = wt.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) != 0:
            if msg.message == WM_HOTKEY and self.window:
                try:
                    self.raise_window()
                    self.send("quickadd" if msg.wParam == 2 else "hotkey", {})
                except Exception:
                    log("hotkey error", traceback.format_exc(limit=2))

    # ---- accent color from the wallpaper ---------------------------------
    def wallpaper_color(self):
        """The wallpaper's most vivid common color, tuned to work as an accent. Cached per file change."""
        import colorsys
        cands = [Path(os.environ.get("APPDATA", "")) / "Microsoft/Windows/Themes/TranscodedWallpaper"]
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Control Panel\Desktop") as k:
                cands.append(Path(winreg.QueryValueEx(k, "WallPaper")[0]))
        except OSError:
            pass
        src = next((p for p in cands if str(p) and p.is_file()), None)
        if not src:
            return None
        sig = (str(src), src.stat().st_mtime_ns)
        if getattr(self, "_wp_cache", (None,))[0] == sig:
            return self._wp_cache[1]
        from PIL import Image
        with Image.open(src) as im:
            im = im.convert("RGB")
            im.thumbnail((120, 120))
            pixels = list(im.getdata())
        buckets = {}
        for r, g, b in pixels:
            h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            if s < 0.18 or v < 0.18:
                continue  # greys, near-black, near-white say nothing about the color
            w = s * v
            bk = buckets.setdefault(int(h * 24) % 24, [0.0, 0.0, 0.0, 0.0])
            bk[0] += w; bk[1] += r * w; bk[2] += g * w; bk[3] += b * w
        color = None
        if buckets:
            w, r, g, b = max(buckets.values(), key=lambda x: x[0])
            if w > len(pixels) * 0.01:  # at least a little of the picture is this color
                h, l, s = colorsys.rgb_to_hls(r / w / 255, g / w / 255, b / w / 255)
                l = min(max(l, 0.62), 0.74)   # bright enough to read on dark glass
                s = min(max(s, 0.5), 0.85)    # colorful, not neon
                rr, gg, bb = colorsys.hls_to_rgb(h, l, s)
                color = "#%02x%02x%02x" % (round(rr * 255), round(gg * 255), round(bb * 255))
        self._wp_cache = (sig, color)
        return color


class Api:
    """Everything here is callable from JS as window.pywebview.api.<name>()."""

    def __init__(self, app):
        self._app = app

    def ready(self):
        app = self._app
        app.ready = True
        pending, app.outbox = app.outbox, []
        for msg in pending:
            app.window.evaluate_js(f"window.DeskHub && DeskHub.receive({msg})")
        return {"hotkey": app.hotkey, "quickHotkey": app.quick_hotkey}

    def sync_info(self):
        s = getattr(self._app, "sync", None)
        return s.info() if s else None

    def wallpaper_color(self):
        try:
            return self._app.wallpaper_color()
        except Exception:
            log("wallpaper color failed", traceback.format_exc(limit=2))
            return None

    def load_state(self):
        return self._app.state

    def save_state(self, state):
        self._app.state = state
        write_json(STATE_FILE, state)
        return True

    def list_plugins(self):
        return self._app.plugins.describe()

    def plugin_call(self, pid, action, args=None):
        try:
            result, handled = self._app.plugins.call(pid, action, args)
            return {"ok": handled, "result": result}
        except Exception as e:
            log("plugin_call failed", pid, action, traceback.format_exc(limit=3))
            return {"ok": False, "error": str(e)}

    def plugin_storage(self, pid):
        return self._app.plugin_data.get(pid, {})

    def plugin_storage_set(self, pid, data):
        self._app.plugin_data[pid] = data
        self._app.save_plugin_data()
        return True

    def open(self, target):
        try:
            open_target(target)
            return {"ok": True}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def shortcut_folder(self):
        return {"items": self._app.shortcut_items(), "folder": str(SHORTCUT_DIR)}

    def collect_desktop(self):
        n = self._app.collect_desktop_shortcuts()
        return n

    def restore_desktop(self):
        return self._app.restore_desktop_shortcuts()

    def run_automation(self, auto_id):
        auto = next((a for a in self._app.state.get("automations", []) if a.get("id") == auto_id), None)
        if auto:
            threading.Thread(target=self._app.run_automation, args=(auto,), daemon=True).start()
        return bool(auto)

    def notify(self, title, text):
        windows_notify(title or TITLE, text)
        return True

    def pick_file(self):
        result = self._app.window.create_file_dialog(webview.FileDialog.OPEN)
        return result[0] if result else None

    def pick_folder(self):
        result = self._app.window.create_file_dialog(webview.FileDialog.FOLDER)
        return result[0] if result else None

    def get_icon(self, path):
        path = os.path.expandvars(str(path).strip().strip('"'))
        if not path or not os.path.exists(path):
            return None
        self._app.icons.fill([path])
        return self._app.icons.get(path)

    def open_folder(self, which):
        folder = {"plugins": PLUGIN_DIR, "data": DATA_DIR, "app": ROOT, "shortcuts": SHORTCUT_DIR}.get(which, ROOT)
        os.startfile(folder)
        return True

    def raise_window(self):
        self._app.raise_window()

    def lower_window(self):
        self._app.lower_window()

    def quit(self):
        self._app.window.destroy()

    def restart(self):
        # The new copy waits for this one to exit (single-instance lock), then takes over.
        subprocess.Popen([pythonw(), str(ROOT / "deskhub.pyw"), "--after", str(os.getpid())], cwd=str(ROOT))
        self._app.window.destroy()

    def desktop_icons(self):
        return desktop_icons_visible()

    def set_desktop_icons(self, show):
        return set_desktop_icons(show)

    def desktop_menu(self):
        return show_desktop_menu()

    def startup_enabled(self):
        return startup_file().exists()

    def set_startup(self, enabled):
        vbs = startup_file()
        if enabled:
            vbs.write_text(
                f'CreateObject("WScript.Shell").Run """{pythonw()}"" ""{ROOT / "deskhub.pyw"}""", 0, False\n',
                encoding="utf-8",
            )
        elif vbs.exists():
            vbs.unlink()
        return vbs.exists()


def startup_file():
    return Path(os.environ["APPDATA"]) / r"Microsoft\Windows\Start Menu\Programs\Startup\DeskHub.vbs"


def main():
    # Only one DeskHub at a time.
    k32 = ctypes.windll.kernel32
    wait_until = time.time() + (20 if "--after" in sys.argv else 0)  # restarting: give the old copy time to exit
    while True:
        mutex = k32.CreateMutexW(None, False, "DeskHubSingleInstance")
        if k32.GetLastError() != 183:  # not ERROR_ALREADY_EXISTS: we're the only one
            break
        k32.CloseHandle(mutex)
        if time.time() > wait_until:
            return
        time.sleep(0.3)
    app = App()
    app.plugins.load_all()
    if app.setting("collectDesktop", True):
        app.collect_desktop_shortcuts()
    api = Api(app)

    window = webview.create_window(
        TITLE,
        url=str(UI_DIR / "index.html"),
        js_api=api,
        x=0, y=0, width=1280, height=720,
        frameless=True,
        easy_drag=False,
        resizable=False,
        transparent=True,
        focus=True,
    )
    app.window = window

    def on_shown():
        threading.Thread(target=app.place_on_desktop, daemon=True).start()

    window.events.shown += on_shown
    window.events.closing += lambda: write_json(STATE_FILE, app.state)

    for target in (app.scheduler_loop, app.watcher_loop, app.hotkey_loop, app.desktop_loop):
        threading.Thread(target=target, daemon=True).start()

    try:  # DeskHub for Android syncs with this over home Wi-Fi
        import phone_sync
        app.sync = phone_sync.SyncServer(app, DATA_DIR / "phone_sync.json", log)
        app.sync.start()
    except Exception:
        log("phone sync failed to start", traceback.format_exc(limit=3))

    webview.start(gui="qt", debug="--debug" in sys.argv)
    write_json(STATE_FILE, app.state)
    k32.CloseHandle(mutex)
    os._exit(0)  # window closed: end now, so no leftover thread keeps the process (and the lock) alive


if __name__ == "__main__":
    try:
        main()
    except Exception:
        log("fatal", traceback.format_exc())
        raise
