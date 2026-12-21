package com.deskhub.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Locale;

/**
 * Background work, so automations and reminders fire while DeskHub isn't on screen:
 * daily/interval automations, timed notifications (focus timer) and subscription reminders.
 */
final class Alarms {
    private Alarms() {}

    private static final String ACTION = "com.deskhub.app.ALARM";

    // ------------------------------------------------------------ scheduling
    private static PendingIntent pi(Context c, String kind, String key, String title, String text, boolean create) {
        Intent i = new Intent(c, Receiver.class).setAction(ACTION)
                .setData(Uri.parse("deskhub://" + kind + "/" + Uri.encode(key)))
                .putExtra("kind", kind).putExtra("key", key);
        if (title != null) i.putExtra("title", title).putExtra("text", text);
        int flags = PendingIntent.FLAG_IMMUTABLE | (create ? PendingIntent.FLAG_UPDATE_CURRENT : PendingIntent.FLAG_NO_CREATE);
        return PendingIntent.getBroadcast(c, 0, i, flags);
    }

    private static void at(Context c, long when, PendingIntent p) {
        AlarmManager am = c.getSystemService(AlarmManager.class);
        boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
        if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, p);
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, p);
    }

    private static void cancel(Context c, String kind, String key) {
        PendingIntent p = pi(c, kind, key, null, null, false);
        if (p != null) { c.getSystemService(AlarmManager.class).cancel(p); p.cancel(); }
    }

    static void notifyAt(Context c, String key, long atMs, String title, String text) {
        cancel(c, "notify", key);
        if (atMs > System.currentTimeMillis()) at(c, atMs, pi(c, "notify", key, title, text, true));
    }

    /** Next time a daily automation should run, or -1. days: 0 = Monday ... 6 = Sunday. */
    static long nextDaily(JSONObject trig, long from) {
        String[] hm = trig.optString("time", "09:00").split(":");
        int hh, mm;
        try { hh = Integer.parseInt(hm[0]); mm = Integer.parseInt(hm[1]); } catch (Exception e) { return -1; }
        JSONArray days = trig.optJSONArray("days");
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(from);
        cal.set(Calendar.HOUR_OF_DAY, hh); cal.set(Calendar.MINUTE, mm); cal.set(Calendar.SECOND, 0); cal.set(Calendar.MILLISECOND, 0);
        for (int i = 0; i < 8; i++) {
            if (cal.getTimeInMillis() > from) {
                int dow = (cal.get(Calendar.DAY_OF_WEEK) + 5) % 7;
                boolean ok = days == null || days.length() == 0;
                if (!ok) for (int j = 0; j < days.length(); j++) if (days.optInt(j, -1) == dow) { ok = true; break; }
                if (ok) return cal.getTimeInMillis();
            }
            cal.add(Calendar.DAY_OF_MONTH, 1);
        }
        return -1;
    }

    static synchronized void rescheduleAll(Context c) {
        SharedPreferences sp = c.getSharedPreferences("alarms", Context.MODE_PRIVATE);
        JSONObject st = Store.state(c);
        JSONArray autos = st.optJSONArray("automations");
        java.util.HashSet<String> live = new java.util.HashSet<>();
        long now = System.currentTimeMillis();
        if (autos != null) {
            for (int i = 0; i < autos.length(); i++) {
                JSONObject a = autos.optJSONObject(i);
                if (a == null || !a.optBoolean("enabled", true)) continue;
                JSONObject t = a.optJSONObject("trigger");
                String id = a.optString("id");
                if (t == null || id.isEmpty()) continue;
                String sig = t.toString();
                long when;
                if ("daily".equals(t.optString("type"))) when = nextDaily(t, now);
                else if ("interval".equals(t.optString("type"))) {
                    long every = Math.max(15, t.optInt("minutes", 60)) * 60000L;
                    long last = sp.getLong("last:" + id, now);
                    when = Math.max(now + 60000, last + every);
                } else continue;
                if (when < 0) continue;
                live.add(id);
                // Only reset an alarm that's new or whose trigger changed.
                if (sig.equals(sp.getString("sig:" + id, null)) && sp.getLong("at:" + id, 0) > now) continue;
                at(c, when, pi(c, "auto", id, null, null, true));
                sp.edit().putString("sig:" + id, sig).putLong("at:" + id, when).apply();
            }
        }
        for (String k : sp.getAll().keySet()) {
            if (!k.startsWith("sig:")) continue;
            String id = k.substring(4);
            if (!live.contains(id)) {
                cancel(c, "auto", id);
                sp.edit().remove(k).remove("at:" + id).remove("last:" + id).apply();
            }
        }
        // Subscription reminders: once a day at 9 AM.
        Calendar cal = Calendar.getInstance();
        cal.set(Calendar.HOUR_OF_DAY, 9); cal.set(Calendar.MINUTE, 0); cal.set(Calendar.SECOND, 0);
        if (cal.getTimeInMillis() <= now) cal.add(Calendar.DAY_OF_MONTH, 1);
        if (sp.getLong("subsAt", 0) <= now) {
            at(c, cal.getTimeInMillis(), pi(c, "subs", "daily", null, null, true));
            sp.edit().putLong("subsAt", cal.getTimeInMillis()).apply();
        }
    }

    // ------------------------------------------------------------ running
    static String takePendingRuns(Context c) {
        SharedPreferences sp = c.getSharedPreferences("alarms", Context.MODE_PRIVATE);
        String s = sp.getString("pending", "[]");
        sp.edit().remove("pending").apply();
        return s;
    }

    static void runAutomation(Context c, String id) {
        JSONObject st = Store.state(c);
        JSONArray autos = st.optJSONArray("automations");
        JSONObject a = null;
        if (autos != null) for (int i = 0; i < autos.length(); i++) {
            JSONObject x = autos.optJSONObject(i);
            if (x != null && id.equals(x.optString("id"))) { a = x; break; }
        }
        if (a == null || !a.optBoolean("enabled", true)) return;
        String name = a.optString("name", "DeskHub");
        JSONArray acts = a.optJSONArray("actions");
        boolean needsPage = false;
        if (acts != null) for (int i = 0; i < acts.length(); i++) {
            JSONObject s = acts.optJSONObject(i);
            if (s == null) continue;
            String type = s.optString("type"), v = s.optString("value");
            try {
                switch (type) {
                    case "notify":
                        Notify.post(c, name, v);
                        break;
                    case "todo":
                        Store.appendInbox(c, new JSONObject().put("source", "automation").put("quiet", true)
                                .put("tasks", new JSONArray().put(new JSONObject().put("text", v))));
                        break;
                    case "open":
                    case "shortcut": {
                        String target = v;
                        JSONArray pins = st.optJSONArray("shortcuts");
                        if (pins != null) for (int j = 0; j < pins.length(); j++) {
                            JSONObject p = pins.optJSONObject(j);
                            if (p != null && v.equals(p.optString("id"))) target = p.optString("target");
                        }
                        Intent tap = target.startsWith("app:") ? c.getPackageManager().getLaunchIntentForPackage(target.substring(4))
                                : new Intent(Intent.ACTION_VIEW, Uri.parse(target));
                        Notify.post(c, id.hashCode(), name, "Tap to open", tap);
                        break;
                    }
                    case "plugin":
                        if ("morning-brief.brief".equals(v)) {
                            String[] b = Brief.build(c);
                            Notify.post(c, 7450, b[0], b[1], null);
                        } else needsPage = true;
                        break;
                    default:
                        break;
                }
            } catch (Exception ignored) {
            }
        }
        if (needsPage) {
            Intent open = new Intent(c, MainActivity.class).putExtra(MainActivity.EXTRA_RUN, id);
            Notify.post(c, id.hashCode() + 1, name, "Tap to finish this automation in DeskHub", open);
        }
    }

    static void checkSubscriptions(Context c) {
        JSONObject data = Store.plugin(c, "subscriptions");
        JSONArray subs = data.optJSONArray("subs");
        if (subs == null) return;
        SharedPreferences sp = c.getSharedPreferences("alarms", Context.MODE_PRIVATE);
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        Calendar today = Calendar.getInstance();
        String todayKey = f.format(today.getTime());
        for (int i = 0; i < subs.length(); i++) {
            JSONObject s = subs.optJSONObject(i);
            if (s == null || s.optString("next").isEmpty()) continue;
            int remind = s.optInt("remind", 3);
            try {
                Calendar due = Calendar.getInstance();
                due.setTime(f.parse(s.optString("next")));
                Calendar warn = (Calendar) due.clone();
                warn.add(Calendar.DAY_OF_MONTH, -remind);
                String key = "told:" + s.optString("name") + "@" + s.optString("next");
                if (!todayKey.equals(f.format(warn.getTime())) || sp.getBoolean(key, false)) continue;
                sp.edit().putBoolean(key, true).apply();
                String price = s.isNull("price") || !s.has("price") ? "" : String.format(Locale.US, " ($%s)", trim(s.optDouble("price")));
                Notify.post(c, ("sub" + key).hashCode(), "Subscriptions",
                        s.optString("name") + price + " renews in " + remind + (remind == 1 ? " day" : " days"), null);
            } catch (Exception ignored) {
            }
        }
    }

    private static String trim(double d) {
        return d == Math.rint(d) ? String.valueOf((long) d) : String.format(Locale.US, "%.2f", d);
    }

    // ------------------------------------------------------------ receivers
    public static class Receiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            PendingResult pr = goAsync();
            new Thread(() -> {
                try {
                    String kind = i.getStringExtra("kind"), key = i.getStringExtra("key");
                    SharedPreferences sp = c.getSharedPreferences("alarms", Context.MODE_PRIVATE);
                    if ("notify".equals(kind)) {
                        Notify.post(c, key.hashCode(), i.getStringExtra("title"), i.getStringExtra("text"), null);
                    } else if ("auto".equals(kind)) {
                        sp.edit().putLong("last:" + key, System.currentTimeMillis()).remove("at:" + key).apply();
                        runAutomation(c, key);
                    } else if ("subs".equals(kind)) {
                        sp.edit().remove("subsAt").apply();
                        checkSubscriptions(c);
                    }
                    rescheduleAll(c);
                } finally {
                    pr.finish();
                }
            }).start();
        }
    }

    /** After a reboot or an app update Android forgets alarms: set them again. */
    public static class Boot extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            SharedPreferences sp = c.getSharedPreferences("alarms", Context.MODE_PRIVATE);
            SharedPreferences.Editor e = sp.edit().remove("subsAt");
            for (String k : sp.getAll().keySet()) if (k.startsWith("at:")) e.remove(k);
            e.apply();
            rescheduleAll(c);
        }
    }
}
