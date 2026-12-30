package app.launchcontrolarr;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Posts Android notifications for new important gateway events (GET /api/events).
 *
 * The same filter lives in apps/web/src/lib/native.ts (used while the app is open), and both
 * sides share the "last notified" timestamp in CapacitorStorage, so an event is shown once.
 * Telegram stays the instant channel: this runs at most every 15 minutes in the background.
 */
final class EventNotifier {

    static final String CHANNEL_ID = "controlarr-alerts";

    private static final Set<String> ALERT_KINDS = new HashSet<>();
    private static final Map<String, String> KIND_TO_RULE = new HashMap<>();

    static {
        ALERT_KINDS.add("vpn_down");
        ALERT_KINDS.add("ip_leak");
        ALERT_KINDS.add("qbit_detached");
        ALERT_KINDS.add("service_down");
        // Mirrors KIND_TO_RULE in apps/gateway/src/notifier.ts.
        KIND_TO_RULE.put("vpn_down", "vpnDown");
        KIND_TO_RULE.put("qbit_detached", "vpnDown");
        KIND_TO_RULE.put("vpn_up", "vpnUp");
        KIND_TO_RULE.put("ip_leak", "ipLeak");
        KIND_TO_RULE.put("torrent_done", "torrentDone");
        KIND_TO_RULE.put("service_down", "serviceDown");
        KIND_TO_RULE.put("service_up", "serviceDown");
        KIND_TO_RULE.put("media_imported", "imported");
        KIND_TO_RULE.put("media_grabbed", "grabbed");
        KIND_TO_RULE.put("media_failed", "failed");
        KIND_TO_RULE.put("arr_health", "arrHealth");
        KIND_TO_RULE.put("app_update", "appUpdate");
        KIND_TO_RULE.put("request", "requests");
    }

    private EventNotifier() {}

    /** Same decision as shouldNotify() in apps/web/src/lib/native.ts. */
    static boolean shouldNotify(JSONObject e, JSONObject rules, boolean alerts, boolean imports) {
        String kind = e.optString("kind", "");
        String severity = e.optString("severity", "");
        boolean wanted;
        if ("media_imported".equals(kind)) wanted = imports;
        else if (ALERT_KINDS.contains(kind) || "err".equals(severity) || "warn".equals(severity)) wanted = alerts && !"info".equals(kind);
        else wanted = false;
        if (!wanted) return false;
        String rule = KIND_TO_RULE.get(kind);
        return rules == null || rule == null || !rules.has(rule) || rules.optBoolean(rule, true);
    }

    static void check(Context ctx) throws Exception {
        String base = Gateway.serverUrl(ctx);
        if (base == null) return;
        boolean alerts = Gateway.flag(ctx, Gateway.KEY_NOTIFY_ALERTS, true);
        boolean imports = Gateway.flag(ctx, Gateway.KEY_NOTIFY_IMPORTS, true);
        if (!alerts && !imports) return;

        JSONArray events = new JSONArray(Gateway.get(ctx, base + "/api/events?limit=20"));
        JSONObject rules = null;
        try {
            rules = new JSONObject(Gateway.get(ctx, base + "/api/notify")).optJSONObject("rules");
        } catch (Exception ignored) {
            // Older server or offline: notify without per-rule filtering.
        }

        SharedPreferences sp = Gateway.prefs(ctx);
        long last = parseLong(sp.getString(Gateway.KEY_NOTIFIED_TS, null));
        long newest = last;
        // Events come newest first; walk oldest -> newest so notifications appear in order.
        for (int i = events.length() - 1; i >= 0; i--) {
            JSONObject e = events.optJSONObject(i);
            if (e == null) continue;
            long ts = e.optLong("ts", 0);
            if (ts <= last) continue;
            newest = Math.max(newest, ts);
            // First run ever: only remember where we are, don't flood with old events.
            if (last < 0) continue;
            if (shouldNotify(e, rules, alerts, imports)) post(ctx, e);
        }
        if (newest > last) sp.edit().putString(Gateway.KEY_NOTIFIED_TS, String.valueOf(newest)).apply();
    }

    private static long parseLong(String s) {
        if (s == null) return -1;
        try {
            return Long.parseLong(s.trim());
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, ctx.getString(R.string.channel_alerts), NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription(ctx.getString(R.string.channel_alerts_description));
        nm.createNotificationChannel(ch);
    }

    /** Words + symbol, never colour alone (accessible to people with colour blindness). */
    private static String prefix(String severity) {
        switch (severity) {
            case "err":
                return "⛔ DOWN · ";
            case "warn":
                return "⚠️ WARNING · ";
            case "ok":
                return "✅ ";
            default:
                return "";
        }
    }

    private static void post(Context ctx, JSONObject e) {
        if (Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        ensureChannel(ctx);
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra(ControlArrPlugin.EXTRA_OPEN_PATH, "/activity");
        PendingIntent pi = PendingIntent.getActivity(ctx, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        String severity = e.optString("severity", "info");
        String title = prefix(severity) + e.optString("title", "ControlARR");
        String detail = e.optString("detail", "");
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_controlarr)
            .setContentTitle(title)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setWhen(e.optLong("ts", System.currentTimeMillis()))
            .setShowWhen(true)
            .setCategory("err".equals(severity) ? NotificationCompat.CATEGORY_ERROR : NotificationCompat.CATEGORY_STATUS)
            .setPriority("err".equals(severity) ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_DEFAULT);
        if (!detail.isEmpty()) {
            b.setContentText(detail);
            b.setStyle(new NotificationCompat.BigTextStyle().bigText(detail));
        }
        try {
            NotificationManagerCompat.from(ctx).notify(e.optString("id", title).hashCode(), b.build());
        } catch (SecurityException ignored) {
            // Permission revoked between the check and the call.
        }
    }
}
