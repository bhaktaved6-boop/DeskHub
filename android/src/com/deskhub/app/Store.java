package com.deskhub.app;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/** Small JSON files in the app's private folder: state.json, plugin_<id>.json, inbox.json ... */
final class Store {
    private Store() {}

    static final String CLAUDE_KEY = "claude.key"; // kept out of Android's cloud backup

    static File file(Context c, String name) {
        return new File(name.startsWith(CLAUDE_KEY) ? c.getNoBackupFilesDir() : c.getFilesDir(), name);
    }

    static synchronized String read(Context c, String name) {
        File f = file(c, name);
        if (!f.exists()) return null;
        try (InputStream in = new FileInputStream(f)) {
            return readAll(in);
        } catch (Exception e) {
            return null;
        }
    }

    static synchronized void write(Context c, String name, String text) {
        File f = file(c, name);
        File tmp = file(c, name + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        } catch (Exception e) {
            return;
        }
        if (!tmp.renameTo(f)) {
            f.delete();
            tmp.renameTo(f);
        }
    }

    static String readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] b = new byte[16384];
        int n;
        while ((n = in.read(b)) > 0) buf.write(b, 0, n);
        return buf.toString("UTF-8");
    }

    static String safeId(String pid) {
        return pid.replaceAll("[^A-Za-z0-9_-]", "_");
    }

    static String pluginFile(String pid) {
        return "plugin_" + safeId(pid) + ".json";
    }

    static JSONObject state(Context c) {
        try {
            String s = read(c, "state.json");
            return s == null ? new JSONObject() : new JSONObject(s);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    static JSONObject plugin(Context c, String pid) {
        try {
            String s = read(c, pluginFile(pid));
            return s == null ? new JSONObject() : new JSONObject(s);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    /** Items added while DeskHub was in the background; the page applies them when it next shows. */
    static synchronized void appendInbox(Context c, JSONObject payload) {
        try {
            String s = read(c, "inbox.json");
            JSONArray a = s == null ? new JSONArray() : new JSONArray(s);
            a.put(payload);
            write(c, "inbox.json", a.toString());
        } catch (Exception ignored) {
        }
    }

    static synchronized String takeInbox(Context c) {
        String s = read(c, "inbox.json");
        file(c, "inbox.json").delete();
        return s == null ? "[]" : s;
    }
}
