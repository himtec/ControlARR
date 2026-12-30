package app.launchcontrolarr;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;

/**
 * Native access to the ControlARR server for background work (widget, notifications).
 *
 * The web app stores its settings with @capacitor/preferences, which writes plain strings to the
 * SharedPreferences file "CapacitorStorage". Keys are shared with apps/web/src/lib/native.ts.
 */
final class Gateway {

    static final String STORE = "CapacitorStorage";
    static final String KEY_SERVER = "controlarr-server";
    /** Session token stored by the web app after signing in. Absent when the server has no login. */
    static final String KEY_TOKEN = "controlarr-token";
    static final String KEY_BACKGROUND = "controlarr-bg";
    static final String KEY_NOTIFY_ALERTS = "controlarr-notify-alerts";
    static final String KEY_NOTIFY_IMPORTS = "controlarr-notify-imports";
    static final String KEY_NOTIFIED_TS = "controlarr-notified-ts";

    private static final int MAX_BODY = 2 * 1024 * 1024;

    private Gateway() {}

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    /** Server base URL without trailing slash, or null when the app was never connected. */
    static String serverUrl(Context ctx) {
        String s = prefs(ctx).getString(KEY_SERVER, null);
        if (s == null) return null;
        s = s.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s.isEmpty() ? null : s;
    }

    /** Boolean setting stored by the web app as "true" / "false". */
    static boolean flag(Context ctx, String key, boolean def) {
        String v = prefs(ctx).getString(key, null);
        if (v == null) return def;
        return !"false".equals(v.trim());
    }

    /** Thrown when the server wants a sign-in: the session is missing, expired or was revoked. */
    static final class SignedOutException extends IOException {
        SignedOutException() {
            super("Signed out");
        }
    }

    /**
     * GET with the saved session token (no Origin header; reads never need X-ControlARR).
     * Throws SignedOutException on 401 and IOException on any other non-2xx answer.
     */
    static String get(Context ctx, String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) URI.create(url).toURL().openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Accept", "application/json");
        c.setRequestProperty("User-Agent", "ControlARR-Android");
        String token = prefs(ctx).getString(KEY_TOKEN, null);
        if (token != null && !token.trim().isEmpty()) c.setRequestProperty("Authorization", "Bearer " + token.trim());
        try {
            int code = c.getResponseCode();
            if (code == 401) throw new SignedOutException();
            if (code < 200 || code >= 300) throw new IOException("HTTP " + code);
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    if (out.size() > MAX_BODY) throw new IOException("Response too large");
                }
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
        } finally {
            c.disconnect();
        }
    }
}
