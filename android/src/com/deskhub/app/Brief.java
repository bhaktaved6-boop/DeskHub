package com.deskhub.app;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/** The morning brief, built without opening DeskHub: weather, today's schedule, what's due, next exam. */
final class Brief {
    private Brief() {}

    private static final Pattern EXAM = Pattern.compile("\\b(exam|midterm|final|quiz|test)\\b", Pattern.CASE_INSENSITIVE);

    /** Returns {title, text}. */
    static String[] build(Context c) {
        SimpleDateFormat key = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        Date now = new Date();
        String today = key.format(now);
        String title = "Good morning · " + new SimpleDateFormat("EEE, MMM d", Locale.US).format(now);
        List<String> lines = new ArrayList<>();
        JSONObject st = Store.state(c);

        JSONObject w = Store.plugin(c, "weather").optJSONObject("_last");
        JSONObject wd = w == null ? null : w.optJSONObject("data");
        if (wd != null && System.currentTimeMillis() - w.optLong("at") < 6 * 3600_000L) {
            String line = "☀ " + wd.optInt("temp") + "°, " + wd.optInt("hi") + "°/" + wd.optInt("lo") + "°";
            JSONArray hourly = wd.optJSONArray("hourly");
            if (hourly != null) for (int i = 0; i < hourly.length(); i++) {
                JSONObject h = hourly.optJSONObject(i);
                if (h != null && h.optString("time").startsWith(today) && h.optInt("rain") >= 50) {
                    line += " · rain likely ~" + hour(h.optString("time"));
                    break;
                }
            }
            lines.add(line);
        }

        JSONArray events = st.optJSONObject("events") == null ? null : st.optJSONObject("events").optJSONArray(today);
        if (events != null && events.length() > 0) {
            List<String> ev = new ArrayList<>();
            for (int i = 0; i < events.length(); i++) {
                JSONObject e = events.optJSONObject(i);
                if (e == null) continue;
                String t = e.optString("time");
                ev.add((t.isEmpty() ? "" : t + "\t") + e.optString("text"));
            }
            Collections.sort(ev);
            StringBuilder sb = new StringBuilder("📅 ");
            for (int i = 0; i < ev.size(); i++) {
                String[] p = ev.get(i).split("\t", 2);
                if (i > 0) sb.append(" · ");
                sb.append(p.length == 2 ? hour(today + "T" + p[0]) + " " + p[1] : p[0]);
            }
            lines.add(sb.toString());
        }

        int dueToday = 0, overdue = 0, soon = 0;
        String nextExam = null, nextExamDate = null;
        Calendar in2 = Calendar.getInstance(); in2.add(Calendar.DAY_OF_MONTH, 2);
        Calendar in14 = Calendar.getInstance(); in14.add(Calendar.DAY_OF_MONTH, 14);
        String k2 = key.format(in2.getTime()), k14 = key.format(in14.getTime());
        StringBuilder dueNames = new StringBuilder();
        JSONObject todos = st.optJSONObject("todos");
        if (todos != null) for (java.util.Iterator<String> it = todos.keys(); it.hasNext(); ) {
            String d = it.next();
            JSONArray items = todos.optJSONArray(d);
            if (items == null) continue;
            for (int i = 0; i < items.length(); i++) {
                JSONObject t = items.optJSONObject(i);
                if (t == null || t.optBoolean("done")) continue;
                String due = t.optString("due", d);
                if (due.compareTo(today) < 0) overdue++;
                else if (due.equals(today)) {
                    dueToday++;
                    if (dueToday <= 3) dueNames.append(dueNames.length() > 0 ? ", " : "").append(t.optString("text"));
                } else if (due.compareTo(k2) <= 0) soon++;
                if (due.compareTo(today) >= 0 && due.compareTo(k14) <= 0 && EXAM.matcher(t.optString("text")).find()
                        && (nextExamDate == null || due.compareTo(nextExamDate) < 0)) { nextExam = t.optString("text"); nextExamDate = due; }
            }
        }
        JSONObject evAll = st.optJSONObject("events");
        if (evAll != null) for (java.util.Iterator<String> it = evAll.keys(); it.hasNext(); ) {
            String d = it.next();
            if (d.compareTo(today) < 0 || d.compareTo(k14) > 0) continue;
            JSONArray items = evAll.optJSONArray(d);
            for (int i = 0; items != null && i < items.length(); i++) {
                JSONObject e = items.optJSONObject(i);
                if (e != null && EXAM.matcher(e.optString("text")).find() && (nextExamDate == null || d.compareTo(nextExamDate) < 0)) {
                    nextExam = e.optString("text"); nextExamDate = d;
                }
            }
        }
        if (dueToday > 0) lines.add("✅ Due today: " + dueNames + (dueToday > 3 ? " +" + (dueToday - 3) + " more" : ""));
        if (overdue > 0) lines.add("⚠ " + overdue + " overdue");
        if (soon > 0) lines.add("🗓 " + soon + " more due in the next 2 days");
        if (nextExam != null) {
            try {
                long days = Math.round((key.parse(nextExamDate).getTime() - key.parse(today).getTime()) / 86400000.0);
                lines.add("📝 " + nextExam + (days == 0 ? " · today" : days == 1 ? " · tomorrow" : " · in " + days + " days"));
            } catch (Exception ignored) {}
        }
        if (lines.isEmpty()) lines.add("Nothing scheduled today.");
        return new String[]{title, String.join("\n", lines)};
    }

    private static String hour(String iso) {
        try {
            int h = Integer.parseInt(iso.substring(11, 13)), m = Integer.parseInt(iso.substring(14, 16));
            String ap = h < 12 ? "AM" : "PM";
            int h12 = h % 12 == 0 ? 12 : h % 12;
            return m == 0 ? h12 + " " + ap : String.format(Locale.US, "%d:%02d %s", h12, m, ap);
        } catch (Exception e) {
            return iso;
        }
    }
}
