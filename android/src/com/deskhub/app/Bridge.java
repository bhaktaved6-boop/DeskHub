package com.deskhub.app;

import android.app.ActivityManager;
import android.app.AlarmManager;
import android.app.WallpaperColors;
import android.app.WallpaperManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.StatFs;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Everything bridge.js can call as window.Android.<name>(). */
final class Bridge {
    private final MainActivity act;
    private final Context ctx;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);

    Bridge(MainActivity a) {
        act = a;
        ctx = a.getApplicationContext();
    }

    // ------------------------------------------------------------ state and plugin data
    @JavascriptInterface public String loadState() {
        String s = Store.read(ctx, "state.json");
        return s == null ? "{}" : s;
    }

    @JavascriptInterface public void saveState(String json) {
        Store.write(ctx, "state.json", json);
        pool.execute(() -> Alarms.rescheduleAll(ctx));
    }

    @JavascriptInterface public String getStorage(String pid) {
        String s = Store.read(ctx, Store.pluginFile(pid));
        return s == null ? "{}" : s;
    }

    @JavascriptInterface public void setStorage(String pid, String json) {
        Store.write(ctx, Store.pluginFile(pid), json);
    }

    /** Your Anthropic API key, used by bridge.js to reword what the Tell DeskHub box doesn't understand. */
    @JavascriptInterface public String claudeKey() {
        String s = Store.read(ctx, Store.CLAUDE_KEY);
        return s == null ? "" : s;
    }

    @JavascriptInterface public void setClaudeKey(String key) {
        Store.write(ctx, Store.CLAUDE_KEY, key);
    }

    /** Plugins: the PC's latest copy if synced, otherwise the ones bundled in the app. */
    @JavascriptInterface public String pluginsJson() {
        String s = Store.read(ctx, "plugins_cache.json");
        if (s != null) return s;
        try (InputStream in = ctx.getAssets().open("plugins.json")) {
            return Store.readAll(in);
        } catch (Exception e) {
            return "[]";
        }
    }

    @JavascriptInterface public void savePluginsCache(String json) {
        Store.write(ctx, "plugins_cache.json", json);
    }

    @JavascriptInterface public String takeInbox() {
        return Store.takeInbox(ctx);
    }

    @JavascriptInterface public String takePendingRuns() {
        return Alarms.takePendingRuns(ctx);
    }

    // ------------------------------------------------------------ apps
    @JavascriptInterface public String appGroups() {
        SharedPreferences p = ctx.getSharedPreferences("groups", Context.MODE_PRIVATE);
        JSONObject o = new JSONObject();
        try {
            for (String k : p.getAll().keySet()) o.put(k, p.getString(k, ""));
        } catch (Exception ignored) {}
        return o.toString();
    }

    @JavascriptInterface public void setAppGroup(String path, String group) {
        ctx.getSharedPreferences("groups", Context.MODE_PRIVATE).edit().putString(path, group).apply();
    }

    @JavascriptInterface public String iconPacks() {
        try { return IconPacks.describe(ctx).toString(); } catch (Exception e) { return "{\"current\":\"\",\"packs\":[]}"; }
    }

    @JavascriptInterface public void setIconPack(String pkg) {
        IconPacks.choose(ctx, pkg);
    }

    @JavascriptInterface public String open(String target) {
        JSONObject r = new JSONObject();
        try {
            Intent i;
            if (target.startsWith("app:")) {
                i = ctx.getPackageManager().getLaunchIntentForPackage(target.substring(4));
                if (i == null) throw new Exception("That app isn't installed");
            } else if (target.startsWith("websearch:")) {
                i = webSearch(target.substring(10));
            } else {
                i = new Intent(Intent.ACTION_VIEW, Uri.parse(target));
            }
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            act.startActivity(i);
            r.put("ok", true);
        } catch (Exception e) {
            try { r.put("ok", false).put("error", e.getMessage() == null ? "Couldn't open it" : e.getMessage()); } catch (Exception ignored) {}
        }
        return r.toString();
    }

    /** A web search that opens in the default browser (not the Google app, which can claim search links). */
    private Intent webSearch(String q) {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/search?q=" + Uri.encode(q)));
        android.content.pm.ResolveInfo ri = ctx.getPackageManager().resolveActivity(
                new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")), android.content.pm.PackageManager.MATCH_DEFAULT_ONLY);
        if (ri != null && ri.activityInfo != null && !"android".equals(ri.activityInfo.packageName)) {
            i.setPackage(ri.activityInfo.packageName); // "android" means no default is set: let Android ask
        }
        return i;
    }

    // ------------------------------------------------------------ notifications and settings
    @JavascriptInterface public void notify(String title, String text) {
        Notify.post(ctx, title, text);
    }

    @JavascriptInterface public void notifyAt(String key, double atMs, String title, String text) {
        Alarms.notifyAt(ctx, key, (long) atMs, title, text);
    }

    @JavascriptInterface public boolean mediaAccess() {
        return Media.hasAccess(ctx);
    }

    @JavascriptInterface public boolean exactAlarms() {
        return Build.VERSION.SDK_INT < 31 || ctx.getSystemService(AlarmManager.class).canScheduleExactAlarms();
    }

    @JavascriptInterface public void openSettings(String which) {
        Intent i;
        if ("home".equals(which)) i = new Intent(Settings.ACTION_HOME_SETTINGS);
        else if ("notifAccess".equals(which)) i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
        else if ("alarms".equals(which) && Build.VERSION.SDK_INT >= 31)
            i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + ctx.getPackageName()));
        else if (which != null && which.startsWith("appInfo:app:"))
            i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + which.substring(12)));
        else i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { act.startActivity(i); } catch (Exception e) {
            try { act.startActivity(new Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) {}
        }
    }

    // ------------------------------------------------------------ slow work, answered through window.__dhDone(id, result)
    @JavascriptInterface public void asyncCall(int id, String op, String argsJson) {
        pool.execute(() -> {
            String result;
            try {
                JSONObject args = new JSONObject(argsJson == null || argsJson.isEmpty() ? "{}" : argsJson);
                switch (op) {
                    case "http": result = http(args); break;
                    case "apps": result = Apps.list(ctx).toString(); break;
                    case "media": result = Media.state(ctx).toString(); break;
                    case "mediaControl": result = String.valueOf(Media.control(ctx, args.optString("cmd", "toggle"))); break;
                    case "stats": result = stats().toString(); break;
                    case "wallpaper": result = JSONObject.quote(wallpaperColor()); break;
                    default: result = "null";
                }
            } catch (Throwable t) {
                result = "null";
            }
            act.js("window.__dhDone(" + id + "," + JSONObject.quote(result) + ")");
        });
    }

    private String http(JSONObject a) {
        JSONObject r = new JSONObject();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(a.getString("url")).openConnection();
            c.setConnectTimeout(6000);
            c.setReadTimeout(20000);
            c.setRequestMethod(a.optString("method", "GET"));
            c.setRequestProperty("User-Agent", "DeskHub-Android/1.0");
            JSONObject h = a.optJSONObject("headers");
            if (h != null) for (Iterator<String> it = h.keys(); it.hasNext(); ) { String k = it.next(); c.setRequestProperty(k, h.getString(k)); }
            if (!a.isNull("body")) {
                c.setDoOutput(true);
                byte[] b = a.getString("body").getBytes(StandardCharsets.UTF_8);
                c.setFixedLengthStreamingMode(b.length);
                try (OutputStream out = c.getOutputStream()) { out.write(b); }
            }
            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            r.put("status", code).put("body", in == null ? "" : Store.readAll(in));
        } catch (Exception e) {
            try { r.put("status", 0).put("error", e.getClass().getSimpleName() + (e.getMessage() == null ? "" : ": " + e.getMessage())); } catch (Exception ignored) {}
        } finally {
            if (c != null) c.disconnect();
        }
        return r.toString();
    }

    private JSONObject stats() throws Exception {
        JSONObject o = new JSONObject();
        ActivityManager am = ctx.getSystemService(ActivityManager.class);
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mi);
        double gb = 1024.0 * 1024 * 1024;
        StatFs fs = new StatFs(Environment.getDataDirectory().getPath());
        long total = fs.getTotalBytes(), free = fs.getAvailableBytes();
        Intent bat = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        int level = bat == null ? -1 : bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
        int scale = bat == null ? 100 : bat.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
        int status = bat == null ? 0 : bat.getIntExtra(BatteryManager.EXTRA_STATUS, 0);
        o.put("cpu", JSONObject.NULL);
        o.put("mem", Math.round(100.0 * (mi.totalMem - mi.availMem) / mi.totalMem));
        o.put("memUsedGb", Math.round((mi.totalMem - mi.availMem) / gb * 10) / 10.0);
        o.put("memTotalGb", Math.round(mi.totalMem / gb * 10) / 10.0);
        o.put("disk", Math.round(100.0 * (total - free) / total));
        o.put("diskFreeGb", Math.round(free / gb));
        o.put("battery", level < 0 ? JSONObject.NULL : Math.round(100f * level / scale));
        o.put("charging", status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL);
        o.put("uptimeHours", Math.round(SystemClock.elapsedRealtime() / 360000.0) / 10.0);
        return o;
    }

    private String wallpaperColor() {
        int best = 0;
        try { // null for many live wallpapers, and on some phones
            WallpaperColors wc = WallpaperManager.getInstance(ctx).getWallpaperColors(WallpaperManager.FLAG_SYSTEM);
            if (wc != null) {
                for (Color c : new Color[]{wc.getPrimaryColor(), wc.getSecondaryColor(), wc.getTertiaryColor()}) {
                    if (c != null && vivid(c.toArgb()) > vivid(best)) best = c.toArgb();
                }
            }
        } catch (Exception e) {
            Log.w("DeskHub", "wallpaper colors unavailable", e);
        }
        if (vivid(best) == 0 && Build.VERSION.SDK_INT >= 31) { // the palette Android itself made from the wallpaper
            try { best = ctx.getColor(android.R.color.system_accent1_300); } catch (Exception ignored) {}
        }
        return vivid(best) == 0 ? "" : String.format(Locale.ROOT, "#%06x", best & 0xffffff);
    }

    /** How colorful a color is; 0 for greys and near-blacks, which have no hue to match. */
    private static float vivid(int argb) {
        float[] hsv = new float[3];
        Color.colorToHSV(argb, hsv);
        return hsv[1] < 0.15f || hsv[2] < 0.15f ? 0 : hsv[1] * hsv[2];
    }

    @SuppressWarnings("unused")
    private static ComponentName unused() { return null; }
}
