package com.deskhub.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;

import org.json.JSONObject;

import java.util.List;

/** Now playing: reads and controls whatever app is playing media (needs notification access). */
final class Media {
    private Media() {}

    /** Android only shares media sessions with an app that has a notification listener. */
    public static class Listener extends NotificationListenerService {}

    static boolean hasAccess(Context c) {
        String flat = Settings.Secure.getString(c.getContentResolver(), "enabled_notification_listeners");
        return flat != null && flat.contains(c.getPackageName());
    }

    private static MediaController current(Context c) {
        if (!hasAccess(c)) return null;
        MediaSessionManager m = c.getSystemService(MediaSessionManager.class);
        List<MediaController> list = m.getActiveSessions(new ComponentName(c, Listener.class));
        MediaController best = null;
        for (MediaController mc : list) {
            PlaybackState ps = mc.getPlaybackState();
            if (ps != null && ps.getState() == PlaybackState.STATE_PLAYING) return mc;
            if (best == null && mc.getMetadata() != null) best = mc;
        }
        return best;
    }

    static JSONObject state(Context c) throws Exception {
        JSONObject o = new JSONObject().put("active", false);
        if (!hasAccess(c)) return o.put("needsAccess", true);
        MediaController mc = current(c);
        if (mc == null || mc.getMetadata() == null) return o;
        MediaMetadata md = mc.getMetadata();
        PlaybackState ps = mc.getPlaybackState();
        long actions = ps == null ? 0 : ps.getActions();
        String app;
        try {
            PackageManager pm = c.getPackageManager();
            app = String.valueOf(pm.getApplicationLabel(pm.getApplicationInfo(mc.getPackageName(), 0)));
        } catch (Exception e) {
            app = mc.getPackageName();
        }
        String title = md.getString(MediaMetadata.METADATA_KEY_TITLE);
        if (title == null || title.isEmpty()) return o;
        String artist = md.getString(MediaMetadata.METADATA_KEY_ARTIST);
        if (artist == null) artist = md.getString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST);
        Bitmap art = md.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
        if (art == null) art = md.getBitmap(MediaMetadata.METADATA_KEY_ART);
        String artUri = "";
        if (art != null) artUri = Apps.pngUri(Bitmap.createScaledBitmap(art, 96, 96, true));
        return o.put("active", true)
                .put("title", title)
                .put("artist", artist == null ? "" : artist)
                .put("app", app)
                .put("playing", ps != null && ps.getState() == PlaybackState.STATE_PLAYING)
                .put("canNext", (actions & PlaybackState.ACTION_SKIP_TO_NEXT) != 0)
                .put("canPrev", (actions & PlaybackState.ACTION_SKIP_TO_PREVIOUS) != 0)
                .put("art", artUri);
    }

    static boolean control(Context c, String cmd) {
        MediaController mc = current(c);
        if (mc == null) return false;
        MediaController.TransportControls t = mc.getTransportControls();
        PlaybackState ps = mc.getPlaybackState();
        boolean playing = ps != null && ps.getState() == PlaybackState.STATE_PLAYING;
        switch (cmd) {
            case "next": t.skipToNext(); break;
            case "prev": t.skipToPrevious(); break;
            case "play": t.play(); break;
            case "pause": t.pause(); break;
            default: if (playing) t.pause(); else t.play();
        }
        return true;
    }
}
