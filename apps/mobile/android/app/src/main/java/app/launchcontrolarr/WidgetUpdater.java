package app.launchcontrolarr;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.text.format.DateFormat;
import android.widget.RemoteViews;
import java.util.Date;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Renders the status widget from GET /api/overview.
 * Status is always icon shape + words (shield-check "VPN connected" vs triangle "VPN DOWN"),
 * never colour alone, so it stays readable with colour blindness.
 */
final class WidgetUpdater {

    private static final String CACHE = "controlarr-native";
    private static final String KEY_JSON = "widget-overview";
    private static final String KEY_AT = "widget-overview-at";

    private WidgetUpdater() {}

    private static int[] widgetIds(Context ctx, AppWidgetManager mgr) {
        return mgr.getAppWidgetIds(new ComponentName(ctx, StatusWidget.class));
    }

    /** Network call: run off the main thread (SyncWorker). */
    static void update(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] ids = widgetIds(ctx, mgr);
        if (ids == null || ids.length == 0) return;
        String base = Gateway.serverUrl(ctx);
        if (base == null) {
            mgr.updateAppWidget(ids, render(ctx, null, 0, "Open ControlARR to connect to your server"));
            return;
        }
        SharedPreferences cache = ctx.getSharedPreferences(CACHE, Context.MODE_PRIVATE);
        try {
            String body = Gateway.get(ctx, base + "/api/overview");
            JSONObject ov = new JSONObject(body);
            long now = System.currentTimeMillis();
            cache.edit().putString(KEY_JSON, body).putLong(KEY_AT, now).apply();
            mgr.updateAppWidget(ids, render(ctx, ov, now, null));
        } catch (Gateway.SignedOutException e) {
            // Signed out: don't keep showing data from an old session.
            cache.edit().clear().apply();
            mgr.updateAppWidget(ids, render(ctx, null, 0, "Open ControlARR to sign in"));
        } catch (Exception e) {
            JSONObject cached = cached(cache);
            mgr.updateAppWidget(ids, render(ctx, cached, cache.getLong(KEY_AT, 0), "Server unreachable"));
        }
    }

    /** No network: draw the last known state (used from the receiver on the main thread). */
    static void renderCached(Context ctx, AppWidgetManager mgr, int[] ids) {
        if (ids == null || ids.length == 0) return;
        SharedPreferences cache = ctx.getSharedPreferences(CACHE, Context.MODE_PRIVATE);
        String note = Gateway.serverUrl(ctx) == null ? "Open ControlARR to connect to your server" : null;
        mgr.updateAppWidget(ids, render(ctx, cached(cache), cache.getLong(KEY_AT, 0), note));
    }

    static void renderRefreshing(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] ids = widgetIds(ctx, mgr);
        if (ids == null || ids.length == 0) return;
        RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.widget_status);
        v.setTextViewText(R.id.widget_footer, "Refreshing…");
        mgr.partiallyUpdateAppWidget(ids, v);
    }

    private static JSONObject cached(SharedPreferences cache) {
        String s = cache.getString(KEY_JSON, null);
        if (s == null) return null;
        try {
            return new JSONObject(s);
        } catch (Exception e) {
            return null;
        }
    }

    private static RemoteViews render(Context ctx, JSONObject ov, long at, String note) {
        RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.widget_status);

        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        v.setOnClickPendingIntent(R.id.widget_root, PendingIntent.getActivity(ctx, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        Intent refresh = new Intent(ctx, StatusWidget.class);
        refresh.setAction(StatusWidget.ACTION_REFRESH);
        v.setOnClickPendingIntent(R.id.widget_refresh, PendingIntent.getBroadcast(ctx, 3, refresh, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));

        if (ov == null) {
            v.setImageViewResource(R.id.widget_vpn_icon, R.drawable.ic_widget_vpn_unknown);
            v.setTextViewText(R.id.widget_vpn_text, "ControlARR");
            v.setTextViewText(R.id.widget_vpn_detail, note != null ? note : "No data yet");
            v.setTextViewText(R.id.widget_speeds, "");
            v.setTextViewText(R.id.widget_footer, "Tap ↻ to refresh");
            return v;
        }

        // VPN: first Gluetun instance.
        JSONArray vpns = ov.optJSONArray("vpn");
        JSONObject vpn = vpns != null && vpns.length() > 0 ? vpns.optJSONObject(0) : null;
        int icon;
        String state;
        String detail;
        if (vpn == null) {
            icon = R.drawable.ic_widget_vpn_unknown;
            state = "No VPN configured";
            detail = "";
        } else {
            boolean reachable = vpn.optBoolean("reachable", false);
            boolean running = "running".equals(vpn.optString("state"));
            JSONObject coupling = vpn.optJSONObject("coupling");
            boolean leak = coupling != null && coupling.has("match") && !coupling.isNull("match") && !coupling.optBoolean("match", true);
            boolean detached = coupling != null && coupling.has("networkAttached") && !coupling.optBoolean("networkAttached", true);
            if (!reachable) {
                icon = R.drawable.ic_widget_vpn_unknown;
                state = "VPN unknown · Gluetun unreachable";
            } else if (!running) {
                icon = R.drawable.ic_widget_vpn_down;
                state = "VPN DOWN";
            } else if (leak) {
                icon = R.drawable.ic_widget_vpn_down;
                state = "IP LEAK · check qBittorrent";
            } else if (detached) {
                icon = R.drawable.ic_widget_vpn_down;
                state = "qBittorrent DETACHED";
            } else {
                icon = R.drawable.ic_widget_vpn_ok;
                state = "VPN connected";
            }
            StringBuilder d = new StringBuilder();
            String country = vpn.optString("country", "");
            String ip = vpn.optString("publicIp", "");
            if (!country.isEmpty()) d.append(country);
            if (!ip.isEmpty()) d.append(d.length() > 0 ? " · " : "").append(ip);
            detail = d.toString();
        }
        v.setImageViewResource(R.id.widget_vpn_icon, icon);
        v.setTextViewText(R.id.widget_vpn_text, state);
        v.setTextViewText(R.id.widget_vpn_detail, detail);

        // Downloads: all reachable qBittorrent instances.
        JSONArray dls = ov.optJSONArray("downloads");
        double down = 0;
        double up = 0;
        int downloading = 0;
        int reachableDl = 0;
        if (dls != null) {
            for (int i = 0; i < dls.length(); i++) {
                JSONObject d = dls.optJSONObject(i);
                if (d == null || !d.optBoolean("reachable", false)) continue;
                reachableDl++;
                down += d.optDouble("dlSpeed", 0);
                up += d.optDouble("upSpeed", 0);
                JSONObject counts = d.optJSONObject("counts");
                if (counts != null) downloading += counts.optInt("downloading", 0);
            }
        }
        if (dls == null || dls.length() == 0) {
            v.setTextViewText(R.id.widget_speeds, "No download client");
        } else if (reachableDl == 0) {
            v.setTextViewText(R.id.widget_speeds, "qBittorrent unreachable");
        } else {
            v.setTextViewText(R.id.widget_speeds, "↓ " + speed(down) + "   ↑ " + speed(up));
        }

        StringBuilder footer = new StringBuilder();
        if (reachableDl > 0) footer.append(downloading).append(" downloading");
        if (note != null) footer.append(footer.length() > 0 ? " · " : "").append(note);
        if (at > 0) {
            footer.append(footer.length() > 0 ? " · " : "").append(DateFormat.getTimeFormat(ctx).format(new Date(at)));
        }
        v.setTextViewText(R.id.widget_footer, footer.toString());
        return v;
    }

    static String speed(double bytesPerSec) {
        if (bytesPerSec < 1024) return String.format(Locale.US, "%.0f B/s", bytesPerSec);
        double kb = bytesPerSec / 1024;
        if (kb < 1024) return String.format(Locale.US, "%.0f KB/s", kb);
        double mb = kb / 1024;
        if (mb < 100) return String.format(Locale.US, "%.1f MB/s", mb);
        return String.format(Locale.US, "%.0f MB/s", mb);
    }
}
