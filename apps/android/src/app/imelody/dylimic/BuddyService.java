package app.imelody.dylimic;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.PixelFormat;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Dyli fuera de la app: la misma página que la ventanita del escritorio (index.html#dyli) en una ventana flotante sobre
 * las demás apps («Mostrar sobre otras apps»), con un aviso fijo mientras está fuera (servicio en primer plano).
 *
 * La ventana solo ocupa lo que Dyli enseña (la página informa del rectángulo de sus [data-hit], ver mobile-bridge.js):
 * fuera de él, los toques llegan a la app de debajo. El WebView mide siempre 300×580 dp y se desplaza dentro de la
 * ventana para que lo visible quede en su sitio.
 */
public class BuddyService extends Service {
    static final int W = 300, H = 580; // dp, como buddy.cjs
    static final String STOP = "app.imelody.dylimic.STOP_DYLI";
    static volatile BuddyService instance;

    static boolean running() {
        return instance != null;
    }

    WindowManager wm;
    WindowManager.LayoutParams lp;
    Frame frame;
    WebView web;
    final Handler ui = new Handler(Looper.getMainLooper());
    final ExecutorService work = Executors.newCachedThreadPool();
    /** Esquina de arriba a la izquierda del WebView en la pantalla, y lo que se ve de él (px, relativo al WebView). */
    float ox, oy;
    int hl, ht, hr, hb;
    volatile boolean dragging;
    /** El dedo está sobre Dyli: la ventana no cambia de tamaño hasta que lo sueltes. */
    boolean touching;
    int[] want;
    final Runnable applyWanted = new Runnable() {
        @Override
        public void run() {
            if (want == null) return;
            if (touching) {
                ui.postDelayed(this, 300);
                return;
            }
            if (want[0] == hl && want[1] == ht && want[2] == hr && want[3] == hb) return;
            hl = want[0];
            ht = want[1];
            hr = want[2];
            hb = want[3];
            apply();
        }
    };

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        goForeground();
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        web = new WebView(this);
        WebHost.configure(web, true);
        web.addJavascriptInterface(new Bridge(), "ImelodyAndroid");
        web.setWebViewClient(new WebHost.Client(this));
        web.setWebChromeClient(new WebHost.Chrome(this));
        frame = new Frame();
        frame.addView(web, new FrameLayout.LayoutParams(dp(W), dp(H)));

        android.util.DisplayMetrics dm = getResources().getDisplayMetrics();
        SharedPreferences p = getSharedPreferences("buddy", MODE_PRIVATE);
        ox = p.getFloat("ox", dm.widthPixels - dp(W) - dp(8));
        oy = p.getFloat("oy", dm.heightPixels - dp(H) - dp(24));
        lp = new WindowManager.LayoutParams(1, 1,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
                        | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.windowAnimations = 0;
        // Hasta que la página diga qué enseña: la zona de abajo, donde se apoya Dyli.
        hl = dp(W / 2 - 70);
        ht = dp(H - 170);
        hr = dp(W / 2 + 70);
        hb = dp(H);
        apply();
        wm.addView(frame, lp);
        web.loadUrl(WebHost.ORIGIN + "index.html#dyli");
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) stopSelf();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        instance = null;
        try {
            wm.removeView(frame);
        } catch (Exception ignored) {
        }
        web.destroy();
        work.shutdownNow();
        super.onDestroy();
    }

    void goForeground() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("dyli", "Lyra", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, BuddyService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this, "dyli")
                .setSmallIcon(getApplicationInfo().icon) // sin Gradle no hay clase R: el icono de la app
                .setContentTitle("Lyra está contigo")
                .setContentText("Tócala para hablar con ella. Puedes esconderla desde aquí.")
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, "Esconder a Lyra", stop).build())
                .setOngoing(true)
                .build();
        boolean mic = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, n, mic ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else if (Build.VERSION.SDK_INT >= 29) {
            startForeground(1, n, mic ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0);
        } else {
            startForeground(1, n);
        }
    }

    int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    /** La ventana = la zona visible de Dyli; el WebView se desplaza dentro para que no se mueva en la pantalla. */
    void apply() {
        int w = Math.max(1, hr - hl), h = Math.max(1, hb - ht);
        lp.width = w;
        lp.height = h;
        lp.x = Math.round(ox + hl);
        lp.y = Math.round(oy + ht);
        web.setTranslationX(-hl);
        web.setTranslationY(-ht);
        if (frame.isAttachedToWindow()) wm.updateViewLayout(frame, lp);
    }

    /** Arrastrar a Dyli: la página avisa (buddy.move) y desde aquí lo mueve el dedo, con coordenadas de pantalla. */
    class Frame extends FrameLayout {
        float lastX, lastY;

        Frame() {
            super(BuddyService.this);
            setClipChildren(true);
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent ev) {
            int a = ev.getActionMasked();
            if (a == MotionEvent.ACTION_DOWN) {
                dragging = false;
                touching = true;
            }
            else if (a == MotionEvent.ACTION_MOVE && dragging) {
                android.util.DisplayMetrics dm = getResources().getDisplayMetrics();
                // Límites que no dependen del tamaño de la ventana (si dependieran, Dyli saltaba al abrir su menú):
                // su centro dentro de la pantalla a lo ancho, y su cuerpo (abajo del todo de su página) a la vista.
                ox = Math.max(-dp(W) / 2f, Math.min(dm.widthPixels - dp(W) / 2f, ox + ev.getRawX() - lastX));
                oy = Math.max(dp(60) - dp(H), Math.min(dm.heightPixels - dp(H - 60), oy + ev.getRawY() - lastY));
                apply();
            }
            lastX = ev.getRawX();
            lastY = ev.getRawY();
            boolean r = super.dispatchTouchEvent(ev);
            if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
                if (dragging) getSharedPreferences("buddy", MODE_PRIVATE).edit().putFloat("ox", ox).putFloat("oy", oy).apply();
                dragging = false;
                ui.postDelayed(() -> touching = false, 250); // que termine su saltito antes de reajustar
            }
            return r;
        }
    }

    /* ---------------- la interfaz que ve mobile-bridge.js en la página de Dyli ---------------- */

    class Bridge {
        void emit(String event, JSONArray args) {
            String js = "window.__imelodyNative&&__imelodyNative.emit(" + JSONObject.quote(event) + "," + args + ")";
            ui.post(() -> web.evaluateJavascript(js, null));
        }

        void done(String id, boolean ok, Object result) {
            String payload = result == null || result == JSONObject.NULL ? "null"
                    : result instanceof String ? JSONObject.quote((String) result) : String.valueOf(result);
            String js = "window.__imelodyNative&&__imelodyNative.done(" + JSONObject.quote(id) + "," + ok + "," + payload + ")";
            ui.post(() -> web.evaluateJavascript(js, null));
        }

        @JavascriptInterface
        public boolean isOverlay() {
            return true;
        }

        @JavascriptInterface
        public void call(String id, String method, String argsJson) {
            work.execute(() -> {
                try {
                    JSONArray a = new JSONArray(argsJson == null || argsJson.isEmpty() ? "[]" : argsJson);
                    Object r;
                    if (method.startsWith("assistant.")) r = Assistant.get(BuddyService.this).call(method, a, this::emit);
                    else if (method.equals("buddy.toggle")) {
                        ui.post(BuddyService.this::stopSelf);
                        r = false;
                    } else if (method.equals("buddy.isOpen")) r = true;
                    else if (method.equals("buddy.clipboardUrl")) r = clipboardUrl();
                    else throw new IllegalArgumentException("No existe " + method);
                    done(id, true, r);
                } catch (Throwable e) {
                    Log.w("Lyra", method, e);
                    done(id, false, String.valueOf(e.getMessage()));
                }
            });
        }

        /**
         * Lo que Dyli enseña, en px CSS dentro de su página (unión de sus [data-hit]). Para que no salte, la ventana
         * solo tiene dos tamaños: «Dyli solo» (su cuerpo) y «con menú o tarjeta» (los 300×580 enteros); mientras lo
         * tocas no cambia, y encoger espera a que todo esté quieto medio segundo.
         */
        @JavascriptInterface
        public void setHitRect(float l, float t, float r, float b) {
            float d = getResources().getDisplayMetrics().density;
            int nl = clamp(Math.round(l * d), dp(W)), nt = clamp(Math.round(t * d), dp(H));
            int nr = clamp(Math.round(r * d), dp(W)), nb = clamp(Math.round(b * d), dp(H));
            ui.post(() -> {
                if (nr <= nl || nb <= nt) return;
                boolean big = nr - nl > dp(190) || nb - nt > dp(230);
                want = big ? new int[] { 0, 0, dp(W), dp(H) } : new int[] { nl, nt, nr, nb };
                ui.removeCallbacks(applyWanted);
                boolean growing = big && !(hl == 0 && ht == 0 && hr == dp(W) && hb == dp(H));
                ui.postDelayed(applyWanted, growing ? 0 : 500);
            });
        }

        /**
         * El enlace copiado (para llevar a iMelody el vídeo que estás viendo). Android solo deja leer el portapapeles a
         * la ventana que tiene el foco: Dyli lo toma un instante, lo lee y lo devuelve.
         */
        String clipboardUrl() throws Exception {
            boolean wasFocusable = (lp.flags & WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE) == 0;
            java.util.concurrent.CountDownLatch focused = new java.util.concurrent.CountDownLatch(1);
            ui.post(() -> {
                lp.flags &= ~WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
                wm.updateViewLayout(frame, lp);
                ui.postDelayed(focused::countDown, 250);
            });
            focused.await(2, java.util.concurrent.TimeUnit.SECONDS);
            java.util.concurrent.FutureTask<String> read = new java.util.concurrent.FutureTask<>(() -> {
                try {
                    android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                    android.content.ClipData clip = cm == null ? null : cm.getPrimaryClip();
                    if (clip == null || clip.getItemCount() == 0) return null;
                    CharSequence t = clip.getItemAt(0).coerceToText(BuddyService.this);
                    java.util.regex.Matcher m = java.util.regex.Pattern.compile("https?://\\S+").matcher(t == null ? "" : t);
                    return m.find() ? m.group() : null; // «Mira este vídeo https://…» también vale
                } finally {
                    if (!wasFocusable) {
                        lp.flags |= WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
                        wm.updateViewLayout(frame, lp);
                    }
                }
            });
            ui.post(read);
            return read.get(2, java.util.concurrent.TimeUnit.SECONDS);
        }

        int clamp(int v, int max) {
            return Math.max(0, Math.min(max, v));
        }

        /** Para escribir (las claves, por ejemplo) la ventana tiene que poder recibir el teclado. */
        @JavascriptInterface
        public void setFocusable(boolean on) {
            ui.post(() -> {
                if (on) lp.flags &= ~WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
                else lp.flags |= WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
                if (frame.isAttachedToWindow()) wm.updateViewLayout(frame, lp);
            });
        }

        @JavascriptInterface
        public void buddyMove() {
            dragging = true;
        }

        @JavascriptInterface
        public void buddyClose() {
            ui.post(BuddyService.this::stopSelf);
        }

        /** Abrir iMelody (y una sección): como «buddy:open-app» en el escritorio. */
        @JavascriptInterface
        public void buddyOpenApp(String tab) {
            Intent i = new Intent(BuddyService.this, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            if (tab != null && !tab.isEmpty()) i.putExtra("goto", tab);
            startActivity(i);
        }

        @JavascriptInterface
        public String saveFile(String base64, String name, String mime) {
            return MainActivity.saveToDownloads(BuddyService.this, base64, name, mime);
        }

        @JavascriptInterface
        public void toast(String msg) {
            ui.post(() -> android.widget.Toast.makeText(BuddyService.this, msg, android.widget.Toast.LENGTH_LONG).show());
        }

        @JavascriptInterface
        public void openSoundSettings() {
            startActivity(new Intent(android.provider.Settings.ACTION_SOUND_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }

        @JavascriptInterface
        public void openMic() {
            startActivity(new Intent(BuddyService.this, MicActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }

        @JavascriptInterface
        public String deviceName() {
            return MicActivity.deviceName(BuddyService.this);
        }

        @JavascriptInterface
        public int sdk() {
            return Build.VERSION.SDK_INT;
        }
    }
}
