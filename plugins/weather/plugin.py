"""Weather plugin: fetches a forecast from Open-Meteo (free, no key) for one city.

Only the city's coordinates are sent. The location is a setting in hub.storage
(default New York, NY until you pick a city) and can be changed from the pill.
"""
import json
import threading
import time
import urllib.parse
import urllib.request

DEFAULT = {"name": "New York, NY", "lat": 40.7128, "lon": -74.006}
FORECAST = "https://api.open-meteo.com/v1/forecast"
GEOCODE = "https://geocoding-api.open-meteo.com/v1/search"

_hub = None
_cache = {"at": 0, "data": None, "key": None}
_lock = threading.Lock()


def _get(url, params):
    req = urllib.request.Request(url + "?" + urllib.parse.urlencode(params), headers={"User-Agent": "DeskHub/1.0"})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode("utf-8"))


def _location():
    loc = _hub.storage.get("location") if _hub else None
    return loc or DEFAULT


def _fetch():
    loc = _location()
    d = _get(FORECAST, {
        "latitude": loc["lat"], "longitude": loc["lon"],
        "current": "temperature_2m,apparent_temperature,weather_code,is_day,precipitation",
        "hourly": "precipitation_probability,weather_code,temperature_2m",
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
        "temperature_unit": "fahrenheit", "precipitation_unit": "inch",
        "timezone": "auto", "forecast_days": 2,
    })
    hourly = [
        {"time": t, "rain": p, "code": c, "temp": tp}
        for t, p, c, tp in zip(d["hourly"]["time"], d["hourly"]["precipitation_probability"],
                               d["hourly"]["weather_code"], d["hourly"]["temperature_2m"])
    ]
    cur = d["current"]
    return {
        "place": loc["name"],
        "temp": round(cur["temperature_2m"]),
        "feels": round(cur["apparent_temperature"]),
        "code": cur["weather_code"],
        "isDay": bool(cur["is_day"]),
        "hi": round(d["daily"]["temperature_2m_max"][0]),
        "lo": round(d["daily"]["temperature_2m_min"][0]),
        "hourly": hourly,  # local times, "YYYY-MM-DDTHH:00", today and tomorrow
        "fetched": time.strftime("%H:%M"),
    }


def get(args):
    """Forecast, refreshed at most every 15 minutes (or when the location changes)."""
    key = json.dumps(_location(), sort_keys=True)
    with _lock:
        fresh = _cache["data"] and _cache["key"] == key and time.time() - _cache["at"] < 900
        if not fresh or args.get("force"):
            try:
                _cache.update(data=_fetch(), at=time.time(), key=key)
            except Exception as e:  # offline: keep showing the last forecast
                if not _cache["data"]:
                    return {"error": f"Couldn't reach the weather service ({e.__class__.__name__})"}
        return _cache["data"]


def rain_at(args):
    """Chance of rain (0-100) in the hour around a local time 'YYYY-MM-DDTHH:MM'."""
    data = get({})
    if not data or "hourly" not in data:
        return None
    hour = str(args.get("time", ""))[:13] + ":00"
    for h in data["hourly"]:
        if h["time"] == hour:
            return h["rain"]
    return None


def search(args):
    q = str(args.get("q", "")).strip()
    if not q:
        return []
    d = _get(GEOCODE, {"name": q, "count": 6, "language": "en", "format": "json"})
    out = []
    for r in d.get("results") or []:
        parts = [r.get("name"), r.get("admin1"), r.get("country_code")]
        out.append({"name": ", ".join(p for p in parts if p), "lat": r["latitude"], "lon": r["longitude"]})
    return out


def set_location(args):
    loc = {"name": str(args["name"]), "lat": float(args["lat"]), "lon": float(args["lon"])}
    _hub.storage["location"] = loc
    _hub.save()
    return get({"force": True})


def setup(hub):
    global _hub
    _hub = hub
    hub.action("get", get, label="_get")
    hub.action("rain_at", rain_at, label="_rain_at")
    hub.action("search", search, label="_search")
    hub.action("set_location", set_location, label="_set_location")
