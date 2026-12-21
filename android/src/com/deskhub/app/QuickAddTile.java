package com.deskhub.app;

import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import android.service.quicksettings.TileService;

/** Quick Settings tile: "Add task" opens DeskHub's quick-add box from anywhere. */
public class QuickAddTile extends TileService {
    @SuppressWarnings("deprecation")
    @Override
    public void onClick() {
        Intent i = new Intent(this, MainActivity.class)
                .putExtra(MainActivity.EXTRA_QUICK_ADD, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (Build.VERSION.SDK_INT >= 34) {
            startActivityAndCollapse(PendingIntent.getActivity(this, 1, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        } else {
            startActivityAndCollapse(i);
        }
    }
}
