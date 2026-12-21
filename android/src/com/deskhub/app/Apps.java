package com.deskhub.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** The phone's installed apps, shaped like the PC's shortcut folder items. */
final class Apps {
    private Apps() {}

    private static final Map<String, String> ICONS = new HashMap<>();
    private static String iconsFor = "";

    static synchronized JSONArray list(Context c) throws Exception {
        PackageManager pm = c.getPackageManager();
        Intent main = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> found = pm.queryIntentActivities(main, 0);
        JSONArray out = new JSONArray();
        String self = c.getPackageName();
        String packSig = IconPacks.signature(c);
        if (!packSig.equals(iconsFor)) { ICONS.clear(); iconsFor = packSig; } // icon pack changed
        java.util.HashSet<String> seen = new java.util.HashSet<>();
        for (ResolveInfo ri : found) {
            String pkg = ri.activityInfo.packageName;
            if (pkg.equals(self) || !seen.add(pkg)) continue;
            ApplicationInfo ai = ri.activityInfo.applicationInfo;
            String group = ai.category == ApplicationInfo.CATEGORY_GAME || (ai.flags & ApplicationInfo.FLAG_IS_GAME) != 0 ? "Games" : "Apps";
            String icon = ICONS.get(pkg);
            if (icon == null) {
                Drawable own = ri.loadIcon(pm);
                Bitmap packed = null;
                try { packed = IconPacks.icon(c, new android.content.ComponentName(pkg, ri.activityInfo.name), own, 96); } catch (Exception ignored) {}
                icon = packed != null ? pngUri(packed) : toDataUri(own);
                ICONS.put(pkg, icon);
            }
            out.put(new JSONObject()
                    .put("name", String.valueOf(ri.loadLabel(pm)))
                    .put("path", "app:" + pkg)
                    .put("group", group)
                    .put("img", icon));
        }
        return out;
    }

    static String toDataUri(Drawable d) {
        try {
            int size = 96;
            Bitmap b = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas cv = new Canvas(b);
            d.setBounds(0, 0, size, size);
            d.draw(cv);
            return pngUri(b);
        } catch (Exception e) {
            return "";
        }
    }

    static String pngUri(Bitmap b) {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        b.compress(Bitmap.CompressFormat.PNG, 100, buf);
        return "data:image/png;base64," + Base64.encodeToString(buf.toByteArray(), Base64.NO_WRAP);
    }
}
