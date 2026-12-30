package app.launchcontrolarr;

import android.content.Context;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** Background job: new-event notifications and/or widget refresh. Never throws. */
public class SyncWorker extends Worker {

    static final String MODE = "mode";
    static final String MODE_ALL = "all";
    static final String MODE_WIDGET = "widget";
    private static final String TAG = "ControlARR";

    public SyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        String mode = getInputData().getString(MODE);
        if (mode == null) mode = MODE_ALL;
        if (!MODE_WIDGET.equals(mode) && Gateway.flag(ctx, Gateway.KEY_BACKGROUND, true)) {
            try {
                EventNotifier.check(ctx);
            } catch (Exception e) {
                Log.w(TAG, "event check failed: " + e.getMessage());
            }
        }
        try {
            WidgetUpdater.update(ctx);
        } catch (Exception e) {
            Log.w(TAG, "widget update failed: " + e.getMessage());
        }
        // Periodic work must not be marked failed (or retried aggressively) when the homelab is offline.
        return Result.success();
    }
}
