package com.deskhub.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

/** Posts DeskHub's notifications (automations, reminders, the morning brief, the focus timer). */
final class Notify {
    private Notify() {}

    static final String CHANNEL = "deskhub";

    static void ensureChannel(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "DeskHub", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setDescription("Reminders, automations, the morning brief and the focus timer");
            nm.createNotificationChannel(ch);
        }
    }

    /** tap: what tapping does (null opens DeskHub). */
    static void post(Context c, int id, String title, String text, Intent tap) {
        ensureChannel(c);
        if (tap == null) tap = new Intent(c, MainActivity.class);
        tap.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, id, tap, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(pi)
                .setAutoCancel(true)
                .build();
        try {
            c.getSystemService(NotificationManager.class).notify(id, n);
        } catch (SecurityException ignored) {
            // notifications not allowed
        }
    }

    static void post(Context c, String title, String text) {
        post(c, (int) (System.currentTimeMillis() & 0x7fffffff), title, text, null);
    }
}
