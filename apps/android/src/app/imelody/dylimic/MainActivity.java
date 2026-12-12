package app.imelody.dylimic;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * iMelody para Android: la misma app que en el escritorio (apps/studio), cargada en un WebView desde los assets del APK.
 *
 * - Se sirve en https://appassets.androidplatform.net/ (origen seguro: micrófono, AudioWorklet y módulos funcionan).
 * - A index.html se le añade mobile-bridge.js, que crea window.imelodyDesktop con lo que el teléfono sabe hacer
 *   (guardar archivos, ajustes de sonido…) apoyándose en la interfaz nativa «ImelodyAndroid» de esta clase.
 * - El botón del micrófono abre MicActivity («Dyli Mic»): la tablet como micro inalámbrico del karaoke del PC.
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST + "/";
    static final int REQ_MIC = 1, REQ_FILE = 2;
    static final int BG = Color.rgb(0x12, 0x10, 0x18);

    WebView web;
    /** Dyli flotando encima de la app (la misma página que la ventanita del escritorio: index.html#dyli). */
    WebView buddy;
    Stage root;
    PermissionRequest pendingPermission;
    ValueCallback<Uri[]> pendingFiles;
    final java.util.concurrent.ExecutorService work = java.util.concurrent.Executors.newCachedThreadPool();
    Assistant assistant;
    MidiBridge midi;

    WebView newWebView(boolean transparent) {
        WebView w = new WebView(this);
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
        w.addJavascriptInterface(new Native(w), "ImelodyAndroid");
        w.setWebViewClient(new Client());
        w.setWebChromeClient(new Chrome());
        return w;
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        WebView.setWebContentsDebuggingEnabled(true); // para revisar desde el PC (chrome://inspect)
        try {
            assistant = Assistant.get(this);
        } catch (Exception e) {
            Log.w("iMelody", "sin asistente", e);
        }

        web = newWebView(false);
        midi = new MidiBridge(this, (event, args) -> {
            String js = "window.__imelodyNative&&__imelodyNative.emit(" + org.json.JSONObject.quote(event) + "," + args + ")";
            web.post(() -> web.evaluateJavascript(js, null));
        });

        root = new Stage();
        root.setBackgroundColor(BG);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        // «Micro para el PC» vive en el menú de secciones (mobile-touch.js), no como botón flotante.
        // Android 15+ dibuja de borde a borde: se deja sitio a la barra de estado, la de navegación y el teclado.
        if (Build.VERSION.SDK_INT >= 30) root.setOnApplyWindowInsetsListener((v, in) -> {
            android.graphics.Insets bars = in.getInsets(android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
            android.graphics.Insets ime = in.getInsets(android.view.WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return android.view.WindowInsets.CONSUMED;
        });
        setContentView(root);

        if (b != null) web.restoreState(b);
        else web.loadUrl(ORIGIN + "index.html");
        // Como en el escritorio: Dyli despierta en la app y en su sitio flotante queda su huevo (tocarlo lo trae).
        current = new java.lang.ref.WeakReference<>(this);
        showBuddy();
        handleGoto(getIntent());
    }

    @Override
    protected void onDestroy() {
        closeBuddy();
        web.destroy();
        work.shutdownNow();
        super.onDestroy();
    }

    /* ---------------- Dyli fuera de la app (burbuja sobre las demás apps) ---------------- */

    /** La ventana viva (para que Dyli flotante le pida abrir una sección). */
    static java.lang.ref.WeakReference<MainActivity> current = new java.lang.ref.WeakReference<>(null);
    boolean askedOverlay;

    /**
     * Como la ventanita del escritorio: con el permiso «Mostrar sobre otras apps», Dyli vive en BuddyService y te
     * acompaña aunque salgas de iMelody. Sin el permiso, flota solo dentro de la app (y se ofrece activarlo una vez).
     */
    /** Lyra apagada por ahora (11-dic-2026): sin burbuja ni Lyra flotante. Igual que LYRA_ENABLED en mascot/lyra.ts. */
    static final boolean LYRA = false;

    void showBuddy() {
        if (!LYRA) return;
        if (Settings.canDrawOverlays(this)) {
            closeBuddy();
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED)
                requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 3);
            Intent i = new Intent(this, BuddyService.class);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
            return;
        }
        openBuddy();
        if (askedOverlay || getSharedPreferences("buddy", MODE_PRIVATE).getBoolean("overlayDeclined", false)) return;
        askedOverlay = true;
        new android.app.AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Lyra fuera de iMelody")
                .setMessage("Para que Lyra siga contigo cuando sales de la app (como en el PC), Android pide el permiso «Mostrar sobre otras apps». "
                        + "Mientras esté fuera verás un aviso fijo en las notificaciones.")
                .setPositiveButton("Activar", (d, w) -> {
                    try {
                        startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
                    } catch (ActivityNotFoundException ignored) {
                    }
                })
                .setNegativeButton("Ahora no", (d, w) -> getSharedPreferences("buddy", MODE_PRIVATE).edit().putBoolean("overlayDeclined", true).apply())
                .show();
    }

    @Override
    protected void onResume() {
        super.onResume();
        current = new java.lang.ref.WeakReference<>(this);
        // Volviste de los ajustes con el permiso concedido: Dyli pasa a la burbuja.
        if (buddy != null && Settings.canDrawOverlays(this)) showBuddy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleGoto(intent);
    }

    /** Dyli flotante abrió la app en una sección («goto»). */
    void handleGoto(Intent intent) {
        // «Compartir» un enlace con iMelody (desde YouTube, el navegador…): a «Vídeos y canciones».
        if (intent != null && Intent.ACTION_SEND.equals(intent.getAction())) {
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("https?://\\S+").matcher(text == null ? "" : text);
            intent.setAction(Intent.ACTION_MAIN);
            if (m.find()) {
                String url = m.group();
                web.postDelayed(() -> {
                    Native n = new Native(web);
                    n.emit(web, "share:url", new org.json.JSONArray().put(url));
                    n.emit(web, "app:goto", new org.json.JSONArray().put("videos"));
                }, web.getProgress() < 100 ? 2500 : 0);
            }
            return;
        }
        String tab = intent == null ? null : intent.getStringExtra("goto");
        if (tab == null || tab.isEmpty()) return;
        intent.removeExtra("goto");
        // Si la página aún carga, la sección se pide un poco después (como hace el escritorio).
        web.postDelayed(() -> new Native(web).emit(web, "app:goto", new org.json.JSONArray().put(tab)), web.getProgress() < 100 ? 1500 : 0);
    }

    /* ---------------- Dyli flotante dentro de la app ---------------- */

    static final int BUDDY_W = 300, BUDDY_H = 580; // dp, como la ventana del escritorio (buddy.cjs)
    volatile boolean buddyDragging;

    void openBuddy() {
        if (buddy != null) return;
        buddy = newWebView(true);
        root.addView(buddy, new FrameLayout.LayoutParams(dp(BUDDY_W), dp(BUDDY_H)));
        buddy.setVisibility(View.INVISIBLE);
        buddy.loadUrl(ORIGIN + "index.html#dyli");
        root.post(() -> {
            if (buddy == null) return;
            android.content.SharedPreferences p = getSharedPreferences("buddy", MODE_PRIVATE);
            float x = p.getFloat("x", -1), y = p.getFloat("y", -1);
            if (x < 0 || y < 0) {
                x = root.getWidth() - root.getPaddingRight() - dp(BUDDY_W) - dp(8);
                y = root.getHeight() - root.getPaddingBottom() - dp(BUDDY_H);
            }
            placeBuddy(x, y);
            buddy.setVisibility(View.VISIBLE);
        });
    }

    void closeBuddy() {
        if (buddy == null) return;
        WebView w = buddy;
        buddy = null;
        root.removeView(w);
        w.destroy();
    }

    /** Dentro de la pantalla siempre (si giras la tablet, vuelve a entrar). */
    void placeBuddy(float x, float y) {
        if (buddy == null) return;
        float minX = root.getPaddingLeft() - dp(BUDDY_W) / 2f, maxX = root.getWidth() - root.getPaddingRight() - dp(BUDDY_W) / 2f;
        float minY = root.getPaddingTop() - dp(BUDDY_H) / 2f, maxY = root.getHeight() - root.getPaddingBottom() - dp(BUDDY_H) / 3f;
        buddy.setX(Math.max(minX, Math.min(maxX, x)));
        buddy.setY(Math.max(minY, Math.min(maxY, y)));
    }

    /**
     * Reparte los toques: la ventanita de Dyli es transparente y solo debe recibir los que caen sobre algo suyo
     * ([data-hit] en DesktopBuddy, igual que el ratón en el escritorio). Al apoyar el dedo sobre ella se pregunta a la
     * página qué hay debajo y el gesto entero va a Dyli o a la app. Arrastrarlo lo mueve con el dedo.
     */
    class Stage extends FrameLayout {
        WebView target;
        final java.util.ArrayList<android.view.MotionEvent> pending = new java.util.ArrayList<>();
        boolean deciding;
        float lastRawX, lastRawY;

        Stage() {
            super(MainActivity.this);
        }

        @Override
        public boolean dispatchTouchEvent(android.view.MotionEvent ev) {
            int action = ev.getActionMasked();
            if (action == android.view.MotionEvent.ACTION_DOWN) {
                clearPending();
                target = null;
                buddyDragging = false;
                lastRawX = ev.getRawX();
                lastRawY = ev.getRawY();
                WebView b = buddy;
                if (b != null && b.getVisibility() == View.VISIBLE && inside(b, ev.getX(), ev.getY())) {
                    deciding = true;
                    pending.add(android.view.MotionEvent.obtain(ev));
                    float x = ev.getX() - b.getX(), y = ev.getY() - b.getY();
                    b.evaluateJavascript("(function(x,y){var r=window.devicePixelRatio||1,e=document.elementFromPoint(x/r,y/r);"
                            + "return !!(e&&e.closest&&e.closest('[data-hit]'))})(" + x + "," + y + ")", v -> {
                                deciding = false;
                                target = "true".equals(v) && buddy == b ? b : web;
                                for (android.view.MotionEvent m : pending) route(m);
                                clearPending();
                            });
                    return true;
                }
            }
            if (deciding) {
                pending.add(android.view.MotionEvent.obtain(ev));
                return true;
            }
            if (target == null) return super.dispatchTouchEvent(ev);
            if (target == buddy && buddy != null && action == android.view.MotionEvent.ACTION_MOVE) {
                // La página pidió moverse (buddy.move): Dyli sigue al dedo, con las coordenadas de la pantalla.
                float dx = ev.getRawX() - lastRawX, dy = ev.getRawY() - lastRawY;
                if (buddyDragging) placeBuddy(buddy.getX() + dx, buddy.getY() + dy);
            }
            lastRawX = ev.getRawX();
            lastRawY = ev.getRawY();
            boolean r = route(ev);
            if (action == android.view.MotionEvent.ACTION_UP || action == android.view.MotionEvent.ACTION_CANCEL) {
                if (target == buddy && buddyDragging && buddy != null) {
                    getSharedPreferences("buddy", MODE_PRIVATE).edit().putFloat("x", buddy.getX()).putFloat("y", buddy.getY()).apply();
                }
                buddyDragging = false;
                target = null;
            }
            return r;
        }

        boolean route(android.view.MotionEvent ev) {
            View v = target == null ? web : target;
            android.view.MotionEvent m = android.view.MotionEvent.obtain(ev);
            m.offsetLocation(-v.getX(), -v.getY());
            boolean r = v.dispatchTouchEvent(m);
            m.recycle();
            return r;
        }

        void clearPending() {
            for (android.view.MotionEvent m : pending) m.recycle();
            pending.clear();
        }

        boolean inside(View v, float x, float y) {
            return x >= v.getX() && x < v.getX() + v.getWidth() && y >= v.getY() && y < v.getY() + v.getHeight();
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.evaluateJavascript("window.dispatchEvent(new Event('imelody-pause'))", null);
    }

    /* ---------------- botón «micro para el PC» ---------------- */

    View micButton() {
        TextView t = new TextView(this);
        t.setText("🎤 PC");
        t.setTextSize(13);
        t.setTextColor(Color.rgb(0xf4, 0xef, 0xe8));
        t.setGravity(Gravity.CENTER);
        t.setPadding(dp(14), dp(8), dp(14), dp(8));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.argb(0xb0, 0x2a, 0x26, 0x33));
        bg.setStroke(dp(1), Color.argb(0x40, 0xf4, 0xef, 0xe8));
        bg.setCornerRadius(dp(18));
        t.setBackground(bg);
        t.setContentDescription("Usar la tablet como micrófono del karaoke del PC");
        t.setOnClickListener(v -> startActivity(new Intent(this, MicActivity.class)));
        return t;
    }

    FrameLayout.LayoutParams micButtonParams() {
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.START);
        p.setMargins(dp(12), 0, 0, dp(12));
        return p;
    }

    int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    /* ---------------- servir la app desde los assets (WebHost) ---------------- */

    class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
            return WebHost.serve(MainActivity.this, req);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (HOST.equals(u.getHost())) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, u)); // enlaces externos: en el navegador del sistema
            } catch (ActivityNotFoundException ignored) {
            }
            return true;
        }
    }

    /* ---------------- micrófono y archivos para la página ---------------- */

    class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest req) {
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    req.grant(req.getResources());
                } else {
                    pendingPermission = req;
                    requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, REQ_MIC);
                }
            });
        }

        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (pendingFiles != null) pendingFiles.onReceiveValue(null);
            pendingFiles = cb;
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            String[] types = p.getAcceptTypes();
            if (types != null && types.length > 0 && !(types.length == 1 && types[0].isEmpty())) {
                i.putExtra(Intent.EXTRA_MIME_TYPES, toMimes(types));
            }
            if (p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(i, REQ_FILE);
            } catch (ActivityNotFoundException e) {
                pendingFiles = null;
                return false;
            }
            return true;
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage m) {
            Log.d("iMelodyWeb", m.messageLevel() + " " + m.message() + " (" + m.sourceId().replace(ORIGIN, "") + ":" + m.lineNumber() + ")");
            return true;
        }
    }

    /** accept="audio/*,.mid,.musicxml" → tipos MIME que entiende el selector de Android (las extensiones, como «*\/*»). */
    static String[] toMimes(String[] accept) {
        java.util.LinkedHashSet<String> out = new java.util.LinkedHashSet<>();
        for (String group : accept)
            for (String a : group.split(",")) {
                a = a.trim();
                if (a.isEmpty()) continue;
                out.add(a.startsWith(".") ? "*/*" : a);
            }
        return out.isEmpty() ? new String[] { "*/*" } : out.toArray(new String[0]);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code == REQ_MIC && pendingPermission != null) {
            if (res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) pendingPermission.grant(pendingPermission.getResources());
            else pendingPermission.deny();
            pendingPermission = null;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code == REQ_FILE && pendingFiles != null) {
            Uri[] uris = null;
            if (result == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    uris = new Uri[data.getClipData().getItemCount()];
                    for (int i = 0; i < uris.length; i++) uris[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    uris = new Uri[] { data.getData() };
                }
            }
            pendingFiles.onReceiveValue(uris);
            pendingFiles = null;
        }
    }

    /** Guarda un archivo en Descargas/iMelody. Devuelve la ruta visible o "" si falla. */
    static String saveToDownloads(android.content.Context c, String base64, String name, String mime) {
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
            if (android.os.Build.VERSION.SDK_INT < 29) {
                // Android 8 y 9 no tienen MediaStore.Downloads: la carpeta de la app en Descargas (sin pedir permisos).
                java.io.File dir = new java.io.File(c.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "iMelody");
                if (!dir.isDirectory() && !dir.mkdirs()) return "";
                try (OutputStream o = new java.io.FileOutputStream(new java.io.File(dir, safe))) {
                    o.write(bytes);
                }
                return "Android/data/" + c.getPackageName() + "/files/Download/iMelody/" + safe;
            }
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/iMelody");
            Uri uri = c.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) return "";
            try (OutputStream o = c.getContentResolver().openOutputStream(uri)) {
                o.write(bytes);
            }
            return "Descargas/iMelody/" + safe;
        } catch (Exception e) {
            Log.w("iMelody", "saveFile", e);
            return "";
        }
    }

    /* ---------------- interfaz nativa para mobile-bridge.js ---------------- */

    class Native {
        final WebView owner;

        Native(WebView owner) {
            this.owner = owner;
        }

        /** Manda a la página un evento (los mismos nombres que los canales de Electron). */
        void emit(WebView w, String event, org.json.JSONArray args) {
            String js = "window.__imelodyNative&&__imelodyNative.emit(" + org.json.JSONObject.quote(event) + "," + args + ")";
            w.post(() -> w.evaluateJavascript(js, null));
        }

        void done(String id, boolean ok, Object result) {
            String payload = result == null || result == org.json.JSONObject.NULL ? "null"
                    : result instanceof String ? org.json.JSONObject.quote((String) result) : String.valueOf(result);
            String js = "window.__imelodyNative&&__imelodyNative.done(" + org.json.JSONObject.quote(id) + "," + ok + "," + payload + ")";
            owner.post(() -> owner.evaluateJavascript(js, null));
        }

        /** Llamada asíncrona desde la página: se resuelve con __imelodyNative.done(id, ok, resultado). */
        @JavascriptInterface
        public void call(String id, String method, String argsJson) {
            work.execute(() -> {
                try {
                    org.json.JSONArray a = new org.json.JSONArray(argsJson == null || argsJson.isEmpty() ? "[]" : argsJson);
                    done(id, true, dispatch(method, a));
                } catch (Throwable e) {
                    Log.w("iMelody", method, e);
                    done(id, false, String.valueOf(e.getMessage()));
                }
            });
        }

        Object dispatch(String method, org.json.JSONArray a) throws Exception {
            if (method.startsWith("assistant.") && assistant == null) throw new java.io.IOException("El asistente no pudo arrancar.");
            if (method.startsWith("assistant.")) return assistant.call(method, a, (event, args) -> emit(owner, event, args));
            switch (method) {
                case "midi.start":
                    if (!midi.available()) throw new java.io.IOException("Esta tablet no tiene MIDI.");
                    return onUi(() -> midi.start());
                case "buddy.toggle":
                    return onUi(() -> {
                        if (BuddyService.running()) {
                            stopService(new Intent(MainActivity.this, BuddyService.class));
                            return false;
                        }
                        if (buddy != null) {
                            closeBuddy();
                            return false;
                        }
                        showBuddy();
                        return LYRA;
                    });
                case "buddy.isOpen":
                    return onUi(() -> buddy != null || BuddyService.running());
                case "buddy.clipboardUrl":
                    return onUi(() -> {
                        android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                        android.content.ClipData clip = cm == null ? null : cm.getPrimaryClip();
                        if (clip == null || clip.getItemCount() == 0) return null;
                        CharSequence t = clip.getItemAt(0).coerceToText(MainActivity.this);
                        String s = t == null ? "" : t.toString().trim();
                        return s.matches("(?i)^https?://\\S+$") ? s : null;
                    });
                default:
                    throw new IllegalArgumentException("No existe " + method);
            }
        }

        <T> T onUi(java.util.concurrent.Callable<T> fn) throws Exception {
            java.util.concurrent.FutureTask<T> t = new java.util.concurrent.FutureTask<>(fn);
            runOnUiThread(t);
            return t.get(5, java.util.concurrent.TimeUnit.SECONDS);
        }

        @JavascriptInterface
        public void buddyClose() {
            runOnUiThread(MainActivity.this::closeBuddy);
        }

        /** Dyli pide abrir una sección de la app (en el escritorio, 'app:goto'). */
        @JavascriptInterface
        public void buddyOpenApp(String tab) {
            if (tab != null && !tab.isEmpty()) emit(web, "app:goto", new org.json.JSONArray().put(tab));
        }

        /** La página de Dyli empezó a arrastrarlo: desde aquí lo mueve el dedo (ver Stage). */
        @JavascriptInterface
        public void buddyMove() {
            buddyDragging = true;
        }

        /** Guarda un archivo en Descargas/iMelody. Devuelve la ruta visible o "" si falla. */
        @JavascriptInterface
        public String saveFile(String base64, String name, String mime) {
            return saveToDownloads(MainActivity.this, base64, name, mime);
        }

        @JavascriptInterface
        public void toast(String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show());
        }

        @JavascriptInterface
        public void openSoundSettings() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Settings.ACTION_SOUND_SETTINGS));
                } catch (ActivityNotFoundException ignored) {
                }
            });
        }

        @JavascriptInterface
        public void openMic() {
            runOnUiThread(() -> startActivity(new Intent(MainActivity.this, MicActivity.class)));
        }

        @JavascriptInterface
        public String deviceName() {
            return MicActivity.deviceName(MainActivity.this);
        }

        @JavascriptInterface
        public int sdk() {
            return Build.VERSION.SDK_INT;
        }
    }
}
