"""Backend half of the System plugin: reads stats with plain Windows APIs."""
import ctypes
import ctypes.wintypes as wt
import os
import shutil
import tempfile

k32 = ctypes.windll.kernel32


class MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [("dwLength", wt.DWORD), ("dwMemoryLoad", wt.DWORD),
                ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]


class SYSTEM_POWER_STATUS(ctypes.Structure):
    _fields_ = [("ACLineStatus", ctypes.c_byte), ("BatteryFlag", ctypes.c_byte),
                ("BatteryLifePercent", ctypes.c_byte), ("SystemStatusFlag", ctypes.c_byte),
                ("BatteryLifeTime", wt.DWORD), ("BatteryFullLifeTime", wt.DWORD)]


class SYSTEM_BATTERY_STATE(ctypes.Structure):
    _fields_ = [("AcOnLine", ctypes.c_ubyte), ("BatteryPresent", ctypes.c_ubyte),
                ("Charging", ctypes.c_ubyte), ("Discharging", ctypes.c_ubyte),
                ("Spare1", ctypes.c_ubyte * 3), ("Tag", ctypes.c_ubyte),
                ("MaxCapacity", wt.DWORD), ("RemainingCapacity", wt.DWORD),
                ("Rate", ctypes.c_int32), ("EstimatedTime", wt.DWORD),
                ("DefaultAlert1", wt.DWORD), ("DefaultAlert2", wt.DWORD)]


_last_cpu = None


def _cpu_percent():
    global _last_cpu
    idle, kernel, user = wt.FILETIME(), wt.FILETIME(), wt.FILETIME()
    k32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
    val = lambda ft: (ft.dwHighDateTime << 32) | ft.dwLowDateTime
    now = (val(idle), val(kernel), val(user))
    pct = None
    if _last_cpu:
        di, dk, du = (now[i] - _last_cpu[i] for i in range(3))
        total = dk + du
        pct = round(100 * (total - di) / total) if total else 0
    _last_cpu = now
    return pct


def _battery_watts():
    """Watts flowing into the battery (negative = draining), or None when idle or unknown.

    This is not the charger's rating: Windows has no general way to read that,
    and power the PC itself is using isn't counted.
    """
    state = SYSTEM_BATTERY_STATE()
    # 5 = SystemBatteryState; returns 0 on success
    if ctypes.windll.powrprof.CallNtPowerInformation(
            5, None, 0, ctypes.byref(state), ctypes.sizeof(state)):
        return None
    # Rate is in mW. An unknown rate comes back as 0 or 0x80000000.
    if state.Rate in (0, -2**31) or (state.Rate > 0 and not state.Charging):
        return None
    return round(state.Rate / 1000, 1)


def stats(_args):
    mem = MEMORYSTATUSEX()
    mem.dwLength = ctypes.sizeof(mem)
    k32.GlobalMemoryStatusEx(ctypes.byref(mem))
    power = SYSTEM_POWER_STATUS()
    k32.GetSystemPowerStatus(ctypes.byref(power))
    disk = shutil.disk_usage(os.environ.get("SystemDrive", "C:") + "\\")
    battery = power.BatteryLifePercent & 0xFF
    plugged_in = power.ACLineStatus == 1
    watts = _battery_watts()
    return {
        "cpu": _cpu_percent(),
        "mem": mem.dwMemoryLoad,
        "memUsedGb": round((mem.ullTotalPhys - mem.ullAvailPhys) / 2**30, 1),
        "memTotalGb": round(mem.ullTotalPhys / 2**30, 1),
        "disk": round(100 * disk.used / disk.total),
        "diskFreeGb": round(disk.free / 2**30),
        "battery": None if battery == 255 else battery,
        "charging": plugged_in,
        "chargeWatts": watts if watts and watts > 0 else None,
        # Plugged in, but the PC uses more than the charger supplies
        "drainWatts": -watts if plugged_in and watts and watts < 0 else None,
        "uptimeHours": round(k32.GetTickCount64() / 3_600_000, 1),
    }


def clean_temp(_args):
    """Example automation action: clear old files from the user's temp folder."""
    removed = 0
    for entry in os.scandir(tempfile.gettempdir()):
        try:
            if entry.is_file():
                os.remove(entry.path)
                removed += 1
        except OSError:
            pass  # in use
    return {"removed": removed}


def setup(hub):
    hub.action("stats", stats, label="Read system stats")

    def clean_and_report(args):
        result = clean_temp(args)
        hub.notify(f"Removed {result['removed']} temp files", "Cleanup")
        return result

    hub.action("clean_temp", clean_and_report, label="Clean temp files")

    def low_battery_check():
        s = stats({})
        if s["battery"] is not None and s["battery"] <= 15 and not s["charging"]:
            if not hub.storage.get("warned"):
                hub.storage["warned"] = True
                hub.save()
                hub.notify(f"Battery at {s['battery']}%. Plug in soon.", "Battery")
        elif hub.storage.get("warned"):
            hub.storage["warned"] = False
            hub.save()

    hub.every(120, low_battery_check)
