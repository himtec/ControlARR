package app.launchcontrolarr;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;

/** "ControlARR status" home-screen widget. Rendering lives in WidgetUpdater (runs in SyncWorker). */
public class StatusWidget extends AppWidgetProvider {

    static final String ACTION_REFRESH = "app.launchcontrolarr.WIDGET_REFRESH";

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        // Show the last known state immediately (no network on the main thread), then refresh.
        WidgetUpdater.renderCached(context, manager, appWidgetIds);
        BackgroundWork.schedule(context);
        BackgroundWork.refreshWidget(context);
    }

    @Override
    public void onEnabled(Context context) {
        BackgroundWork.schedule(context);
    }

    @Override
    public void onDisabled(Context context) {
        // Last widget removed: keep the periodic job only if background alerts are on.
        BackgroundWork.schedule(context);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (ACTION_REFRESH.equals(intent.getAction())) {
            WidgetUpdater.renderRefreshing(context);
            BackgroundWork.refreshWidget(context);
        }
    }
}
