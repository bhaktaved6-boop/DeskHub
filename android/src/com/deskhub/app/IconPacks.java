package com.deskhub.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Resources;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.drawable.Drawable;

import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserFactory;

import java.io.InputStream;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Icon packs in the format launchers share (Nova, ADW, Apex ...), which is how packs made
 * with Icon Pack Studio reach launchers: appfilter.xml maps each app's component to a
 * drawable, and iconback / iconmask / iconupon / scale style apps the pack doesn't cover.
 */
final class IconPacks {
    private IconPacks() {}

    private static final String[] ACTIONS = {
            "org.adw.launcher.THEMES", "com.novalauncher.THEME", "com.teslacoilsw.launcher.THEME",
            "com.anddoes.launcher.THEME", "com.gau.go.launcherex.theme", "org.adw.ActivityStarter.THEMES",
    };

    // ------------------------------------------------------------ which pack
    static Map<String, String> installed(Context c) {
        PackageManager pm = c.getPackageManager();
        Map<String, String> out = new LinkedHashMap<>();
        for (String a : ACTIONS) {
            for (ResolveInfo ri : pm.queryIntentActivities(new Intent(a), 0)) {
                String pkg = ri.activityInfo.packageName;
                if (!out.containsKey(pkg)) out.put(pkg, String.valueOf(ri.activityInfo.applicationInfo.loadLabel(pm)));
            }
        }
        return out;
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("iconpack", Context.MODE_PRIVATE);
    }

    /** The chosen pack's package, or "" for the apps' own icons. Until one is chosen, an Icon Pack Studio pack is used if there is one. */
    static String current(Context c) {
        SharedPreferences p = prefs(c);
        if (p.contains("pkg")) {
            String pkg = p.getString("pkg", "");
            return pkg.isEmpty() || installed(c).containsKey(pkg) ? pkg : "";
        }
        Map<String, String> all = installed(c);
        for (Map.Entry<String, String> e : all.entrySet()) {
            String s = (e.getKey() + " " + e.getValue()).toLowerCase(Locale.US);
            if (s.contains("iconpackstudio") || s.contains("icon pack studio")) return e.getKey();
        }
        // A pack exported from Icon Pack Studio is named after the pack (e.g. "GreenGlow"):
        // if it's the only pack installed, use it.
        return all.size() == 1 ? all.keySet().iterator().next() : "";
    }

    static void choose(Context c, String pkg) {
        prefs(c).edit().putString("pkg", pkg == null ? "" : pkg).apply();
        synchronized (IconPacks.class) { loaded = null; }
    }

    static JSONObject describe(Context c) throws Exception {
        JSONArray packs = new JSONArray();
        for (Map.Entry<String, String> e : installed(c).entrySet()) packs.put(new JSONObject().put("pkg", e.getKey()).put("name", e.getValue()));
        String cur = current(c);
        Pack p = cur.isEmpty() ? null : pack(c);
        return new JSONObject().put("current", cur).put("packs", packs)
                .put("mapped", p == null ? 0 : p.map.size());
    }

    // ------------------------------------------------------------ loading a pack
    private static final class Pack {
        String pkg;
        Resources res;
        final Map<String, String> map = new HashMap<>(); // "pkg/cls" (and "pkg") -> drawable name
        final java.util.List<String> backs = new java.util.ArrayList<>();
        String mask, upon;
        float scale = 1f;
    }

    private static Pack loaded;

    static synchronized String signature(Context c) {
        return current(c);
    }

    private static synchronized Pack pack(Context c) {
        String pkg = current(c);
        if (pkg.isEmpty()) return null;
        if (loaded != null && loaded.pkg.equals(pkg)) return loaded;
        Pack p = new Pack();
        p.pkg = pkg;
        try {
            p.res = c.getPackageManager().getResourcesForApplication(pkg);
            XmlPullParser x = null;
            InputStream in = null;
            int id = p.res.getIdentifier("appfilter", "xml", pkg);
            if (id != 0) x = p.res.getXml(id);
            else {
                in = c.createPackageContext(pkg, 0).getAssets().open("appfilter.xml");
                x = XmlPullParserFactory.newInstance().newPullParser();
                x.setInput(in, "UTF-8");
            }
            for (int ev = x.getEventType(); ev != XmlPullParser.END_DOCUMENT; ev = x.next()) {
                if (ev != XmlPullParser.START_TAG) continue;
                String tag = x.getName();
                if ("item".equals(tag)) {
                    String comp = x.getAttributeValue(null, "component"), draw = x.getAttributeValue(null, "drawable");
                    if (comp == null || draw == null) continue;
                    int a = comp.indexOf('{'), b = comp.indexOf('}');
                    if (a < 0 || b < a) continue;
                    String key = comp.substring(a + 1, b);
                    if (!p.map.containsKey(key)) p.map.put(key, draw);
                    int slash = key.indexOf('/');
                    if (slash > 0 && !p.map.containsKey(key.substring(0, slash))) p.map.put(key.substring(0, slash), draw);
                } else if ("iconback".equals(tag)) {
                    for (int i = 0; i < x.getAttributeCount(); i++) p.backs.add(x.getAttributeValue(i));
                } else if ("iconmask".equals(tag)) {
                    p.mask = x.getAttributeValue(null, "img1");
                } else if ("iconupon".equals(tag)) {
                    p.upon = x.getAttributeValue(null, "img1");
                } else if ("scale".equals(tag)) {
                    try { p.scale = Float.parseFloat(x.getAttributeValue(null, "factor")); } catch (Exception ignored) {}
                }
            }
            if (in != null) in.close();
        } catch (Exception e) {
            // a pack without appfilter.xml: nothing mapped, apps keep their own icons
        }
        loaded = p;
        return p;
    }

    private static Drawable drawable(Pack p, String name) {
        if (name == null || p.res == null) return null;
        for (String type : new String[]{"drawable", "mipmap"}) {
            int id = p.res.getIdentifier(name, type, p.pkg);
            if (id != 0) {
                try { return p.res.getDrawable(id, null); } catch (Exception ignored) {}
            }
        }
        return null;
    }

    /** The pack's icon for this app, or null to use the app's own. */
    static Bitmap icon(Context c, ComponentName cn, Drawable own, int size) {
        Pack p = pack(c);
        if (p == null) return null;
        String name = p.map.get(cn.getPackageName() + "/" + cn.getClassName());
        if (name == null) name = p.map.get(cn.getPackageName());
        Drawable d = drawable(p, name);
        if (d != null) return render(d, size);
        if (p.backs.isEmpty() || own == null) return null;
        // Not in the pack: put the app's icon on the pack's background so it still matches.
        Bitmap out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(out);
        Drawable back = drawable(p, p.backs.get(Math.abs(cn.getPackageName().hashCode()) % p.backs.size()));
        if (back != null) { back.setBounds(0, 0, size, size); back.draw(cv); }
        int inner = Math.round(size * p.scale), off = (size - inner) / 2;
        Bitmap ic = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas ci = new Canvas(ic);
        own.setBounds(off, off, off + inner, off + inner);
        own.draw(ci);
        Drawable mask = drawable(p, p.mask);
        if (mask != null) {
            Bitmap m = render(mask, size);
            Paint pm = new Paint(Paint.ANTI_ALIAS_FLAG);
            pm.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.DST_OUT));
            ci.drawBitmap(m, 0, 0, pm);
        }
        cv.drawBitmap(ic, 0, 0, null);
        Drawable upon = drawable(p, p.upon);
        if (upon != null) { upon.setBounds(0, 0, size, size); upon.draw(cv); }
        return out;
    }

    private static Bitmap render(Drawable d, int size) {
        Bitmap b = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        d.setBounds(0, 0, size, size);
        d.draw(new Canvas(b));
        return b;
    }
}
