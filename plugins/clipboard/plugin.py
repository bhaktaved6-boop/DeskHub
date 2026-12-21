"""Clipboard history: remembers the last 10 pieces of copied text.

Privacy:
- History is kept in memory only. It is never written to disk, so it is gone when
  DeskHub restarts, and it never lands in the OneDrive-synced data folder.
- Copies that apps mark as private are skipped: password managers set the standard
  "ExcludeClipboardContentFromMonitorProcessing" / "CanIncludeInClipboardHistory = 0"
  markers, which is the same signal Windows' own Win+V history honors.
"""
import ctypes
import ctypes.wintypes as wt
import threading
import time

MAX_ITEMS = 10
MAX_CHARS = 5000
CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002

u32 = ctypes.WinDLL("user32", use_last_error=True)
k32 = ctypes.WinDLL("kernel32", use_last_error=True)
u32.GetClipboardSequenceNumber.restype = wt.DWORD
u32.OpenClipboard.argtypes = [wt.HWND]
u32.OpenClipboard.restype = wt.BOOL
u32.CloseClipboard.restype = wt.BOOL
u32.EmptyClipboard.restype = wt.BOOL
u32.GetClipboardData.argtypes = [wt.UINT]
u32.GetClipboardData.restype = wt.HANDLE
u32.SetClipboardData.argtypes = [wt.UINT, wt.HANDLE]
u32.SetClipboardData.restype = wt.HANDLE
u32.IsClipboardFormatAvailable.argtypes = [wt.UINT]
u32.IsClipboardFormatAvailable.restype = wt.BOOL
u32.RegisterClipboardFormatW.argtypes = [wt.LPCWSTR]
u32.RegisterClipboardFormatW.restype = wt.UINT
k32.GlobalLock.argtypes = [wt.HGLOBAL]
k32.GlobalLock.restype = ctypes.c_void_p
k32.GlobalUnlock.argtypes = [wt.HGLOBAL]
k32.GlobalAlloc.argtypes = [wt.UINT, ctypes.c_size_t]
k32.GlobalAlloc.restype = wt.HGLOBAL
k32.GlobalFree.argtypes = [wt.HGLOBAL]

FMT_EXCLUDE = u32.RegisterClipboardFormatW("ExcludeClipboardContentFromMonitorProcessing")
FMT_HISTORY = u32.RegisterClipboardFormatW("CanIncludeInClipboardHistory")
FMT_IGNORE = u32.RegisterClipboardFormatW("Clipboard Viewer Ignore")

_hub = None
_items = []          # newest first: {"text", "at"}
_seq = None
_lock = threading.Lock()


u32.CreateWindowExW.argtypes = [wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD, ctypes.c_int, ctypes.c_int,
                                ctypes.c_int, ctypes.c_int, wt.HWND, wt.HMENU, wt.HINSTANCE, wt.LPVOID]
u32.CreateWindowExW.restype = wt.HWND
u32.DestroyWindow.argtypes = [wt.HWND]


def _open(hwnd=None):
    for _ in range(40):  # another app (Win+V history, OneDrive...) may hold the clipboard for a moment
        if u32.OpenClipboard(hwnd):
            return True
        time.sleep(0.03)
    return False


def _read_text():
    """Text on the clipboard, or None if there is none or the copy is marked private."""
    if not u32.IsClipboardFormatAvailable(CF_UNICODETEXT):
        return None
    if not _open():
        return None
    try:
        if u32.IsClipboardFormatAvailable(FMT_EXCLUDE) or u32.IsClipboardFormatAvailable(FMT_IGNORE):
            return None
        if u32.IsClipboardFormatAvailable(FMT_HISTORY):
            h = u32.GetClipboardData(FMT_HISTORY)
            p = k32.GlobalLock(h) if h else None
            if p:
                allowed = ctypes.c_uint32.from_address(p).value
                k32.GlobalUnlock(h)
                if allowed == 0:
                    return None
        h = u32.GetClipboardData(CF_UNICODETEXT)
        if not h:
            return None
        p = k32.GlobalLock(h)
        if not p:
            return None
        try:
            return ctypes.wstring_at(p)
        finally:
            k32.GlobalUnlock(h)
    finally:
        u32.CloseClipboard()


def _write_text(text):
    data = ctypes.create_unicode_buffer(text)
    size = ctypes.sizeof(data)
    h = k32.GlobalAlloc(GMEM_MOVEABLE, size)
    if not h:
        return False
    p = k32.GlobalLock(h)
    ctypes.memmove(p, data, size)
    k32.GlobalUnlock(h)
    # Setting data needs a clipboard owner window (with no owner, SetClipboardData can fail),
    # so borrow a hidden throwaway window, as pyperclip does.
    hwnd = u32.CreateWindowExW(0, "STATIC", None, 0, 0, 0, 0, 0, None, None, None, None)
    try:
        if not _open(hwnd):
            k32.GlobalFree(h)
            return False
        try:
            u32.EmptyClipboard()
            if not u32.SetClipboardData(CF_UNICODETEXT, h):
                k32.GlobalFree(h)
                return False
            return True  # the clipboard owns the memory now
        finally:
            u32.CloseClipboard()
    finally:
        if hwnd:
            u32.DestroyWindow(hwnd)


def _check():
    global _seq
    seq = u32.GetClipboardSequenceNumber()
    if seq == _seq:
        return
    first = _seq is None
    _seq = seq
    if first:
        return  # don't pull in whatever was on the clipboard before DeskHub started
    text = _read_text()
    if not text or not text.strip():
        return
    text = text[:MAX_CHARS]
    with _lock:
        _items[:] = [i for i in _items if i["text"] != text]
        _items.insert(0, {"text": text, "at": time.strftime("%H:%M")})
        del _items[MAX_ITEMS:]
    if _hub:
        _hub.emit("changed")


def items(_args):
    with _lock:
        return [dict(i, i=n) for n, i in enumerate(_items)]


def copy(args):
    with _lock:
        n = int(args.get("i", -1))
        if not 0 <= n < len(_items):
            return False
        text = _items[n]["text"]
    return _write_text(text)


def clear(_args):
    with _lock:
        _items.clear()
    if _hub:
        _hub.emit("changed")
    return True


_stop = threading.Event()


def _watch(stop):
    # DeskHub's own plugin timer only ticks every 5 s, which would miss quick copies.
    while not stop.wait(0.5):
        try:
            _check()
        except Exception as e:
            if _hub:
                _hub.log("clipboard check failed:", e)


def setup(hub):
    global _hub
    _hub = hub
    hub.action("items", items, label="_items")
    hub.action("copy", copy, label="_copy")
    hub.action("clear", clear, label="Clear clipboard history")
    threading.Thread(target=_watch, args=(_stop,), daemon=True, name="deskhub-clipboard").start()


def teardown():
    _stop.set()  # a reload starts a fresh watcher (and an empty history)
