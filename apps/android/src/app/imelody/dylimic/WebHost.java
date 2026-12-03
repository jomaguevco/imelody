package app.imelody.dylimic;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.util.Log;
import android.webkit.ConsoleMessage;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/** Lo común a los WebView de iMelody (la app y Dyli flotante): servir la app web desde los assets y sus permisos. */
final class WebHost {
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST + "/";
    static final int BG = Color.rgb(0x12, 0x10, 0x18);

    private WebHost() {
    }

    static void configure(WebView w, boolean transparent) {
        w.setBackgroundColor(transparent ? Color.TRANSPARENT : BG);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setTextZoom(100);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
    }

    static final Map<String, String> MIME = new HashMap<>();
    static {
        String[][] m = { { "html", "text/html" }, { "js", "text/javascript" }, { "mjs", "text/javascript" }, { "css", "text/css" },
                { "json", "application/json" }, { "svg", "image/svg+xml" }, { "png", "image/png" }, { "jpg", "image/jpeg" },
                { "webp", "image/webp" }, { "woff2", "font/woff2" }, { "woff", "font/woff" }, { "ttf", "font/ttf" },
                { "mp3", "audio/mpeg" }, { "ogg", "audio/ogg" }, { "wav", "audio/wav" }, { "wasm", "application/wasm" } };
        for (String[] e : m) MIME.put(e[0], e[1]);
    }

    /** La app web desde assets/web, con mobile-bridge.js metido en index.html antes que la app. */
    static WebResourceResponse serve(Context c, WebResourceRequest req) {
        Uri u = req.getUrl();
        if (!HOST.equals(u.getHost())) return null;
        String path = u.getPath() == null || u.getPath().equals("/") ? "/index.html" : u.getPath();
        String asset = "web" + Uri.decode(path);
        String ext = asset.substring(asset.lastIndexOf('.') + 1).toLowerCase();
        String mime = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
        try {
            InputStream in = c.getAssets().open(asset);
            if (asset.equals("web/index.html")) in = withBridge(in);
            WebResourceResponse r = new WebResourceResponse(mime, mime.startsWith("text/") ? "utf-8" : null, in);
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-cache");
            h.put("Access-Control-Allow-Origin", "*");
            r.setResponseHeaders(h);
            return r;
        } catch (IOException e) {
            WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
            r.setStatusCodeAndReasonPhrase(404, "Not Found");
            return r;
        }
    }

    static InputStream withBridge(InputStream in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        for (int n; (n = in.read(buf)) > 0; ) bo.write(buf, 0, n);
        in.close();
        String html = bo.toString("UTF-8");
        String tag = "<script src=\"./mobile-bridge.js\"></script><script src=\"./mobile-touch.js\"></script>";
        int i = html.indexOf("<head>");
        html = i >= 0 ? html.substring(0, i + 6) + tag + html.substring(i + 6) : tag + html;
        return new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8));
    }

    /** Cliente para los WebView que no tienen pantalla propia (Dyli flotante): enlaces externos al navegador. */
    static class Client extends WebViewClient {
        final Context ctx;

        Client(Context c) {
            ctx = c;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
            return serve(ctx, req);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (HOST.equals(u.getHost())) return false;
            try {
                ctx.startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (ActivityNotFoundException ignored) {
            }
            return true;
        }
    }

    /** Sin pantalla no se puede pedir permiso: el micrófono vale si ya se concedió en la app. */
    static class Chrome extends WebChromeClient {
        final Context ctx;

        Chrome(Context c) {
            ctx = c;
        }

        @Override
        public void onPermissionRequest(PermissionRequest req) {
            if (ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) req.grant(req.getResources());
            else req.deny();
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage m) {
            Log.d("iMelodyWeb", "[Lyra] " + m.messageLevel() + " " + m.message() + " (" + m.sourceId().replace(ORIGIN, "") + ":" + m.lineNumber() + ")");
            return true;
        }
    }
}
