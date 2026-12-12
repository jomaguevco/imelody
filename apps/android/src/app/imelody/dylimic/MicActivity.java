package app.imelody.dylimic;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.net.DhcpInfo;
import android.net.wifi.WifiManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;

/**
 * Dyli Mic: el móvil como micrófono inalámbrico para el karaoke de iMelody.
 *
 * Busca el PC por la wifi con el código de la sala (UDP 47778: «DYLI? código» → «DYLI! puerto»), se conecta por TCP
 * (47777) y manda la voz en crudo (PCM 16 bits, mono, 48 kHz) en trozos de 10 ms. Protocolo: tramas
 * [tipo 1 byte][longitud 4 bytes LE][datos]; 1 HOLA, 2 BIENVENIDA, 3 AUDIO, 4 LATIDO, 5 ADIÓS.
 */
public class MicActivity extends Activity {
    static final int TCP_PORT = 47777;
    static final int UDP_PORT = 47778;
    static final int RATE = 48000;

    static final int BG = Color.rgb(0x12, 0x10, 0x18);
    static final int CARD = Color.argb(0x1c, 0xff, 0xff, 0xff);
    static final int PEARL = Color.rgb(0xf4, 0xef, 0xe8);
    static final int MUTED = Color.argb(0x99, 0xf4, 0xef, 0xe8);
    static final int NEON = Color.rgb(0x2b, 0xff, 0xc6);
    static final int PINK = Color.rgb(0xff, 0x5c, 0xcd);

    EditText nameField, codeField, ipField;
    Button joinButton, muteButton;
    TextView status, playerLabel;
    LevelView level;
    final Handler ui = new Handler(Looper.getMainLooper());

    volatile boolean running = false;
    volatile boolean muted = false;
    volatile Socket socket;
    Thread worker;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        SharedPreferences prefs = getSharedPreferences("dyli", MODE_PRIVATE);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(24), dp(36), dp(24), dp(24));
        col.setBackgroundColor(BG);

        TextView title = text("Micro para el PC", 34, PEARL);
        title.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        col.addView(title);
        TextView sub = text("Tu móvil como micrófono para el karaoke de iMelody. Conéctate a la misma wifi que el PC.", 15, MUTED);
        sub.setPadding(0, dp(6), 0, dp(22));
        col.addView(sub);

        col.addView(label("Tu nombre"));
        nameField = field(prefs.getString("name", deviceName(this)), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
        nameField.setFilters(new InputFilter[] { new InputFilter.LengthFilter(24) });
        col.addView(nameField);

        col.addView(label("Código de la sala (lo ves en iMelody → Karaoke → Micrófonos móviles)"));
        codeField = field(prefs.getString("code", ""), InputType.TYPE_CLASS_NUMBER);
        codeField.setFilters(new InputFilter[] { new InputFilter.LengthFilter(4) });
        codeField.setTextSize(30);
        codeField.setLetterSpacing(0.3f);
        codeField.setGravity(Gravity.CENTER);
        col.addView(codeField);

        col.addView(label("Dirección del PC (solo si no lo encuentra solo)"));
        ipField = field(prefs.getString("ip", ""), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        ipField.setHint("automático");
        ipField.setHintTextColor(Color.argb(0x55, 0xf4, 0xef, 0xe8));
        col.addView(ipField);

        joinButton = button("Unirse", NEON, BG);
        joinButton.setOnClickListener(v -> {
            if (running) leave();
            else join();
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(56));
        lp.topMargin = dp(22);
        col.addView(joinButton, lp);

        status = text("", 15, MUTED);
        status.setPadding(0, dp(14), 0, dp(6));
        col.addView(status);

        playerLabel = text("", 20, PEARL);
        col.addView(playerLabel);

        level = new LevelView(this);
        LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(18));
        llp.topMargin = dp(12);
        col.addView(level, llp);

        muteButton = button("Silenciar", CARD, PEARL);
        muteButton.setOnClickListener(v -> {
            muted = !muted;
            muteButton.setText(muted ? "Silenciado · tocar para cantar" : "Silenciar");
            tint(muteButton, muted ? PINK : CARD, muted ? BG : PEARL);
        });
        muteButton.setVisibility(View.GONE);
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(64));
        mp.topMargin = dp(18);
        col.addView(muteButton, mp);

        TextView tip = text("Consejo: canta con auriculares o lejos de los altavoces, y deja la pantalla encendida mientras cantas.", 13, MUTED);
        tip.setPadding(0, dp(26), 0, 0);
        col.addView(tip);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        scroll.setFillViewport(true);
        scroll.addView(col);
        setContentView(scroll);
    }

    /** Nombre que el usuario le dio al aparato (p. ej. «Redmi Pad de Ana»); si no hay, el modelo. */
    static String deviceName(Context c) {
        String n = android.provider.Settings.Global.getString(c.getContentResolver(), "device_name");
        if (n == null || n.trim().isEmpty()) n = android.provider.Settings.Secure.getString(c.getContentResolver(), "bluetooth_name");
        return n == null || n.trim().isEmpty() ? android.os.Build.MODEL : n.trim();
    }

    /* ---------------- conexión ---------------- */

    void join() {
        String code = codeField.getText().toString().trim();
        if (code.length() != 4) {
            setStatus("Escribe el código de 4 números que sale en iMelody.");
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, 1);
            return;
        }
        String name = nameField.getText().toString().trim();
        if (name.isEmpty()) name = "Móvil";
        String ip = ipField.getText().toString().trim();
        getSharedPreferences("dyli", MODE_PRIVATE).edit().putString("name", name).putString("code", code).putString("ip", ip).apply();
        running = true;
        muted = false;
        joinButton.setText("Salir");
        tint(joinButton, CARD, PEARL);
        final String fName = name;
        worker = new Thread(() -> session(code, fName, ip), "dyli-mic");
        worker.start();
    }

    void leave() {
        running = false;
        Socket s = socket;
        if (s != null) {
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
        resetUi("Desconectado.");
    }

    void resetUi(String msg) {
        ui.post(() -> {
            running = false;
            joinButton.setText("Unirse");
            tint(joinButton, NEON, BG);
            muteButton.setVisibility(View.GONE);
            playerLabel.setText("");
            level.set(0);
            status.setText(msg);
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) join();
        else setStatus("Sin permiso para el micrófono no puedo mandar tu voz.");
    }

    void session(String code, String name, String manualIp) {
        AudioRecord rec = null;
        try {
            // Primero se busca el PC en la red en la que estés (si cambiaste de wifi, la dirección vieja ya no vale);
            // la dirección escrita a mano solo si no aparece.
            setStatus("Buscando el PC en la wifi…");
            InetAddress pc = discover(code);
            if (pc == null && !manualIp.isEmpty()) pc = InetAddress.getByName(manualIp);
            if (pc == null) {
                resetUi("No encontré el PC con ese código. Revisa que estéis en la misma wifi y que la sala esté abierta (o escribe la dirección del PC).");
                return;
            }
            if (!running) return;
            setStatus("Conectando con " + pc.getHostAddress() + "…");
            Socket s = new Socket();
            s.connect(new InetSocketAddress(pc, TCP_PORT), 4000);
            s.setTcpNoDelay(true);
            socket = s;
            OutputStream out = s.getOutputStream();
            DataInputStream in = new DataInputStream(s.getInputStream());
            String hello = "{\"code\":\"" + code + "\",\"name\":\"" + name.replace("\\", "").replace("\"", "'") + "\",\"rate\":" + RATE + "}";
            byte[] helloBytes = hello.getBytes(StandardCharsets.UTF_8);
            send(out, 1, helloBytes, helloBytes.length);
            s.setSoTimeout(5000);
            int type = in.readUnsignedByte();
            int len = Integer.reverseBytes(in.readInt());
            byte[] body = new byte[len];
            in.readFully(body);
            String welcome = new String(body, StandardCharsets.UTF_8);
            if (type != 2 || !welcome.contains("\"ok\":true")) {
                String err = welcome.contains("llena") ? "La sala está llena (máximo 2 móviles)." : "El código no es el de la sala abierta.";
                resetUi(err);
                s.close();
                return;
            }
            int player = 1;
            int at = welcome.indexOf("\"player\":");
            if (at >= 0) player = welcome.charAt(at + 9) - '0';
            final int fPlayer = player;
            ui.post(() -> {
                playerLabel.setText(fPlayer == 1 ? "Eres el cantante 🎤" : "Eres el dúo 🎤🎤");
                muteButton.setVisibility(View.VISIBLE);
            });
            setStatus("Conectado. ¡Canta!");
            s.setSoTimeout(0);

            // El PC puede cerrar la sala: un hilo escucha su «adiós».
            Thread reader = new Thread(() -> {
                try {
                    while (running) {
                        int t = in.readUnsignedByte();
                        int l = Integer.reverseBytes(in.readInt());
                        in.skipBytes(l);
                        if (t == 5) break;
                    }
                } catch (IOException ignored) {
                }
                if (running) {
                    running = false;
                    try {
                        s.close();
                    } catch (IOException ignored) {
                    }
                    resetUi("El PC cerró la sala.");
                }
            });
            reader.start();

            int chunk = RATE / 100; // 10 ms
            int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            // VOICE_RECOGNITION: el audio sin el procesado de llamada (sin control de volumen automático), mejor para la afinación.
            rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, chunk * 2 * 4));
            rec.startRecording();
            short[] pcm = new short[chunk];
            byte[] bytes = new byte[chunk * 2];
            long lastPing = System.currentTimeMillis();
            float shown = 0;
            long lastUi = 0;
            while (running) {
                int n = rec.read(pcm, 0, chunk);
                if (n <= 0) continue;
                int peak = 0;
                for (int i = 0; i < n; i++) {
                    short v = muted ? 0 : pcm[i];
                    bytes[i * 2] = (byte) (v & 0xff);
                    bytes[i * 2 + 1] = (byte) ((v >> 8) & 0xff);
                    peak = Math.max(peak, Math.abs((int) pcm[i]));
                }
                send(out, 3, bytes, n * 2);
                long now = System.currentTimeMillis();
                if (now - lastPing > 2000) {
                    lastPing = now;
                    send(out, 4, new byte[0], 0);
                }
                float lv = muted ? 0 : peak / 32768f;
                shown = Math.max(lv, shown * 0.9f);
                if (now - lastUi > 50) {
                    lastUi = now;
                    final float f = shown;
                    ui.post(() -> level.set(f));
                }
            }
            try {
                send(out, 5, new byte[0], 0);
            } catch (IOException ignored) {
            }
            s.close();
        } catch (IOException e) {
            if (running) resetUi("Se perdió la conexión con el PC (" + e.getMessage() + ").");
        } catch (Exception e) {
            resetUi("Algo falló: " + e);
        } finally {
            if (rec != null) {
                try {
                    rec.stop();
                } catch (Exception ignored) {
                }
                rec.release();
            }
            socket = null;
        }
    }

    static void send(OutputStream out, int type, byte[] body, int len) throws IOException {
        byte[] f = new byte[5 + len];
        f[0] = (byte) type;
        f[1] = (byte) (len & 0xff);
        f[2] = (byte) ((len >> 8) & 0xff);
        f[3] = (byte) ((len >> 16) & 0xff);
        f[4] = (byte) ((len >> 24) & 0xff);
        System.arraycopy(body, 0, f, 5, len);
        synchronized (out) {
            out.write(f);
        }
    }

    /** Pregunta a toda la wifi «¿quién tiene la sala con este código?» y devuelve quién responde. */
    InetAddress discover(String code) {
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        WifiManager.MulticastLock lock = null;
        try (DatagramSocket ds = new DatagramSocket()) {
            if (wifi != null) {
                lock = wifi.createMulticastLock("dyli");
                lock.acquire();
            }
            ds.setBroadcast(true);
            ds.setSoTimeout(700);
            byte[] q = ("DYLI? " + code).getBytes(StandardCharsets.UTF_8);
            InetAddress subnet = subnetBroadcast(wifi);
            byte[] buf = new byte[64];
            for (int attempt = 0; attempt < 6 && running; attempt++) {
                ds.send(new DatagramPacket(q, q.length, InetAddress.getByName("255.255.255.255"), UDP_PORT));
                if (subnet != null) ds.send(new DatagramPacket(q, q.length, subnet, UDP_PORT));
                try {
                    DatagramPacket r = new DatagramPacket(buf, buf.length);
                    ds.receive(r);
                    String a = new String(r.getData(), 0, r.getLength(), StandardCharsets.UTF_8);
                    if (a.startsWith("DYLI!")) return r.getAddress();
                } catch (SocketTimeoutException ignored) {
                }
            }
        } catch (IOException ignored) {
        } finally {
            if (lock != null && lock.isHeld()) lock.release();
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    static InetAddress subnetBroadcast(WifiManager wifi) {
        try {
            if (wifi == null) return null;
            DhcpInfo d = wifi.getDhcpInfo();
            if (d == null || d.ipAddress == 0) return null;
            int mask = d.netmask != 0 ? d.netmask : 0x00ffffff;
            int bc = (d.ipAddress & mask) | ~mask;
            byte[] q = new byte[4];
            for (int k = 0; k < 4; k++) q[k] = (byte) ((bc >> (k * 8)) & 0xff);
            return InetAddress.getByAddress(q);
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    protected void onDestroy() {
        running = false;
        Socket s = socket;
        if (s != null) {
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
        super.onDestroy();
    }

    /* ---------------- interfaz ---------------- */

    void setStatus(String s) {
        ui.post(() -> status.setText(s));
    }

    int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    TextView text(String s, float size, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(size);
        t.setTextColor(color);
        return t;
    }

    TextView label(String s) {
        TextView t = text(s, 13, MUTED);
        t.setPadding(0, dp(14), 0, dp(6));
        return t;
    }

    EditText field(String value, int type) {
        EditText e = new EditText(this);
        e.setText(value);
        e.setInputType(type);
        e.setSingleLine(true);
        e.setTextColor(PEARL);
        e.setTextSize(18);
        e.setPadding(dp(16), dp(12), dp(16), dp(12));
        GradientDrawable g = new GradientDrawable();
        g.setColor(CARD);
        g.setCornerRadius(dp(14));
        g.setStroke(dp(1), Color.argb(0x33, 0xff, 0xff, 0xff));
        e.setBackground(g);
        return e;
    }

    Button button(String s, int bg, int fg) {
        Button bt = new Button(this);
        bt.setText(s);
        bt.setAllCaps(false);
        bt.setTextSize(18);
        bt.setStateListAnimator(null);
        tint(bt, bg, fg);
        return bt;
    }

    void tint(Button bt, int bg, int fg) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(bg);
        g.setCornerRadius(dp(28));
        bt.setBackground(g);
        bt.setTextColor(fg);
    }

    /** Barra de nivel neón (lo fuerte que llega tu voz). */
    static class LevelView extends View {
        float v = 0;
        final Paint back = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        final RectF r = new RectF();

        LevelView(Context c) {
            super(c);
            back.setColor(CARD);
            fill.setColor(NEON);
            fill.setShadowLayer(12, 0, 0, NEON);
            setLayerType(LAYER_TYPE_SOFTWARE, null);
        }

        void set(float x) {
            v = Math.min(1f, x * 2.2f);
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            float h = getHeight(), w = getWidth(), rad = h / 2;
            r.set(0, 0, w, h);
            c.drawRoundRect(r, rad, rad, back);
            if (v > 0.01f) {
                r.set(0, 0, Math.max(h, w * v), h);
                c.drawRoundRect(r, rad, rad, fill);
            }
        }
    }
}
