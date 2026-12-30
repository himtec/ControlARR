package app.launchcontrolarr;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.core.content.IntentCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Small bridge between Android and the web app (apps/web/src/lib/native.ts):
 *  - share / open intents (magnet links, .torrent files, shared text, notification taps)
 *  - background work scheduling and widget refresh.
 *
 * Intents are kept as one pending item; the web app takes it with takeIntent(). The "intent"
 * event only signals that something is waiting, so a cold start and a warm start work the same.
 */
@CapacitorPlugin(name = "ControlArr")
public class ControlArrPlugin extends Plugin {

    static final String EXTRA_OPEN_PATH = "app.launchcontrolarr.OPEN_PATH";
    private static final String EXTRA_CONSUMED = "app.launchcontrolarr.CONSUMED";
    private static final int MAX_TORRENT_BYTES = 8 * 1024 * 1024;

    private JSObject pending;

    @Override
    public void load() {
        if (getActivity() != null) handleIntent(getActivity().getIntent());
        BackgroundWork.schedule(getContext());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        handleIntent(intent);
    }

    private void handleIntent(Intent intent) {
        if (intent == null || intent.getBooleanExtra(EXTRA_CONSUMED, false)) return;
        // Reopened from Recents: Android re-delivers the original share intent. Ignore it.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        JSObject item = parse(getContext(), intent);
        if (item == null) return;
        intent.putExtra(EXTRA_CONSUMED, true);
        synchronized (this) {
            pending = item;
        }
        notifyListeners("intent", new JSObject(), true);
    }

    static JSObject parse(Context ctx, Intent intent) {
        String path = intent.getStringExtra(EXTRA_OPEN_PATH);
        if (path != null && path.startsWith("/")) {
            JSObject o = new JSObject();
            o.put("kind", "open");
            o.put("path", path);
            return o;
        }
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri stream = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            String type = intent.getType();
            if (stream != null && type != null && !type.startsWith("text/")) return file(ctx, stream);
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (text != null && text.length() > 0) return text(text.toString());
            if (stream != null) return file(ctx, stream);
            return null;
        }
        if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            if (data == null) return null;
            String scheme = data.getScheme();
            if ("magnet".equalsIgnoreCase(scheme)) return text(data.toString());
            if (ContentResolver.SCHEME_CONTENT.equalsIgnoreCase(scheme)) return file(ctx, data);
        }
        return null;
    }

    private static JSObject text(String text) {
        JSObject o = new JSObject();
        o.put("kind", "text");
        o.put("text", text.length() > 20000 ? text.substring(0, 20000) : text);
        return o;
    }

    /** Read a shared .torrent (content:// URI) and hand it to the web app as base64. */
    private static JSObject file(Context ctx, Uri uri) {
        JSObject o = new JSObject();
        o.put("kind", "file");
        o.put("name", displayName(ctx, uri));
        try (InputStream in = ctx.getContentResolver().openInputStream(uri)) {
            if (in == null) throw new IOException("cannot open");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                if (out.size() > MAX_TORRENT_BYTES) throw new IOException("File is larger than 8 MB");
            }
            o.put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
        } catch (Exception e) {
            o.put("error", "Could not read the shared file: " + e.getMessage());
        }
        return o;
    }

    private static String displayName(Context ctx, Uri uri) {
        String name = null;
        try (Cursor c = ctx.getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) name = c.getString(0);
        } catch (Exception ignored) {
            // Some providers don't support queries; fall back to the last path segment.
        }
        if (name == null) name = uri.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "shared.torrent";
        return name;
    }

    /** Returns { item?: { kind: 'text'|'file'|'open', ... } } and clears it. */
    @PluginMethod
    public void takeIntent(PluginCall call) {
        JSObject item;
        synchronized (this) {
            item = pending;
            pending = null;
        }
        JSObject ret = new JSObject();
        if (item != null) ret.put("item", item);
        call.resolve(ret);
    }

    /** Re-read background settings (stored in CapacitorStorage) and (re)schedule work. */
    @PluginMethod
    public void syncBackground(PluginCall call) {
        BackgroundWork.schedule(getContext());
        call.resolve();
    }

    @PluginMethod
    public void refreshWidget(PluginCall call) {
        BackgroundWork.refreshWidget(getContext());
        call.resolve();
    }
}
