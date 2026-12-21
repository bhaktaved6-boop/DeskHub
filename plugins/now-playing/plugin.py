"""Now playing: reads and controls Windows' current media session (the same one the
volume flyout shows), so it works with Spotify, browsers, media players and games.

Needs the pywinrt packages:  python -m pip install winrt-runtime winrt-Windows.Media.Control
winrt-Windows.Foundation winrt-Windows.Storage.Streams
"""
import asyncio
import base64

try:
    from winrt.windows.media.control import GlobalSystemMediaTransportControlsSessionManager as Manager
    IMPORT_ERROR = None
except Exception as e:  # package missing
    Manager = None
    IMPORT_ERROR = f"{e.__class__.__name__}: {e}"

PLAYING = 4  # GlobalSystemMediaTransportControlsSessionPlaybackStatus.PLAYING
_art = {"key": None, "url": None}


def _app_name(aumid):
    a = (aumid or "").lower()
    for key, name in (("spotify", "Spotify"), ("chrome", "Chrome"), ("msedge", "Edge"), ("firefox", "Firefox"),
                      ("zunemusic", "Media Player"), ("vlc", "VLC"), ("discord", "Discord"), ("youtube", "YouTube")):
        if key in a:
            return name
    return (aumid or "").split("!")[0].split("\\")[-1].removesuffix(".exe")


async def _thumbnail(props):
    try:
        ref = props.thumbnail
        if ref is None:
            return None
        from winrt.windows.storage.streams import Buffer, InputStreamOptions
        stream = await ref.open_read_async()
        size = min(int(stream.size), 2_000_000)
        buf = Buffer(size)
        res = await stream.read_async(buf, size, InputStreamOptions.READ_AHEAD)
        data = bytes(memoryview(res))
        mime = "image/png" if data[:4] == b"\x89PNG" else "image/jpeg"
        return f"data:{mime};base64,{base64.b64encode(data).decode()}"
    except Exception:
        return None


async def _session():
    mgr = await Manager.request_async()
    return mgr.get_current_session()


async def _state():
    s = await _session()
    if s is None:
        return {"active": False}
    props = await s.try_get_media_properties_async()
    info = s.get_playback_info()
    title, artist = props.title or "", props.artist or ""
    if not title:
        return {"active": False}
    key = (s.source_app_user_model_id, title, artist)
    if _art["key"] != key:
        _art.update(key=key, url=await _thumbnail(props))
    ctl = info.controls
    return {
        "active": True,
        "title": title,
        "artist": artist,
        "app": _app_name(s.source_app_user_model_id),
        "playing": int(info.playback_status) == PLAYING,
        "canNext": bool(ctl.is_next_enabled),
        "canPrev": bool(ctl.is_previous_enabled),
        "art": _art["url"],
    }


async def _control(cmd):
    s = await _session()
    if s is None:
        return False
    fn = {"toggle": s.try_toggle_play_pause_async, "next": s.try_skip_next_async,
          "prev": s.try_skip_previous_async}.get(cmd)
    return bool(await fn()) if fn else False


def state(_args):
    if IMPORT_ERROR:
        return {"active": False, "error": "Media controls need the winrt packages (see plugin.py)."}
    try:
        return asyncio.run(_state())
    except Exception as e:
        return {"active": False, "error": f"{e.__class__.__name__}: {e}"}


def control(args):
    if IMPORT_ERROR:
        return False
    return asyncio.run(_control(str(args.get("cmd", "toggle"))))


def setup(hub):
    hub.action("state", state, label="_state")
    hub.action("control", control, label="_control")
    hub.action("toggle", lambda a: control({"cmd": "toggle"}), label="Play / pause media")
    hub.action("next", lambda a: control({"cmd": "next"}), label="Next track")
