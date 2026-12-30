package app.launchcontrolarr;

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import java.util.concurrent.TimeUnit;

/**
 * Schedules the WorkManager jobs.
 *
 * One periodic job (every 15 min, Android's minimum) checks /api/events for notifications and
 * refreshes the widget. It runs while background alerts are on OR a widget is on the home screen.
 * Keeping a periodic job enqueued while a widget exists also avoids the known WorkManager /
 * AppWidget update loop (WorkManager toggles a receiver when its queue becomes empty, which makes
 * the launcher send APPWIDGET_UPDATE again).
 */
final class BackgroundWork {

    static final String PERIODIC = "controlarr-periodic";
    static final String WIDGET_NOW = "controlarr-widget-now";

    private BackgroundWork() {}

    static boolean hasWidgets(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        if (mgr == null) return false;
        int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, StatusWidget.class));
        return ids != null && ids.length > 0;
    }

    private static Constraints online() {
        return new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
    }

    /** (Re)apply the schedule after a settings change, app start or widget add/remove. */
    static void schedule(Context ctx) {
        Context app = ctx.getApplicationContext();
        WorkManager wm = WorkManager.getInstance(app);
        boolean wanted = Gateway.flag(app, Gateway.KEY_BACKGROUND, true) || hasWidgets(app);
        if (!wanted) {
            wm.cancelUniqueWork(PERIODIC);
            return;
        }
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(SyncWorker.class, 15, TimeUnit.MINUTES)
            .setConstraints(online())
            .setInputData(new Data.Builder().putString(SyncWorker.MODE, SyncWorker.MODE_ALL).build())
            .build();
        wm.enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, req);
    }

    /** Refresh the widget as soon as possible (refresh button, widget added, server changed). */
    static void refreshWidget(Context ctx) {
        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(SyncWorker.class)
            .setConstraints(online())
            .setInputData(new Data.Builder().putString(SyncWorker.MODE, SyncWorker.MODE_WIDGET).build())
            .build();
        WorkManager.getInstance(ctx.getApplicationContext()).enqueueUniqueWork(WIDGET_NOW, ExistingWorkPolicy.REPLACE, req);
    }

}
