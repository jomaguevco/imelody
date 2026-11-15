package app.imelody.dylimic;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Semaphore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * El cerebro, la voz y el oído de Dyli en Android (equivale a apps/desktop/assistant.cjs).
 *
 * - Cerebro: Claude por HTTP con streaming (SSE). Sin Gradle no se puede empaquetar el SDK de Java de Anthropic con
 *   sus dependencias, así que aquí van las peticiones a mano, con los mismos parámetros que el escritorio.
 * - Voz: ElevenLabs (texto a voz, la voz diseñada para Dyli). Oído: ElevenLabs Scribe (en el PC es Whisper local).
 * - Las claves se guardan cifradas con una llave del Android Keystore; la página nunca las ve.
 * El modelo, el texto de sistema, las herramientas y la voz salen de dyli-brain.json (apps/desktop/dyliBrain.cjs).
 */
class Assistant {
    interface Emitter {
        void emit(String event, JSONArray args);
    }

    static final String ANTHROPIC = "https://api.anthropic.com/v1/messages";
    static final String ELEVEN = "https://api.elevenlabs.io";
    /** Lo que cambia en la tablet respecto al PC (se añade al texto de sistema del escritorio). */
    static final String MOBILE_NOTE =
            "\n\nAhora estás en iMelody para tablet o móvil, no en el PC. Aquí no puedes oír lo que suena dentro del propio aparato: "
                    + "para analizar o reconocer música usa siempre el micrófono (source «mic»). Si te piden algo que solo existe en el PC "
                    + "(FL Studio, la ventana de Dyli en el escritorio), dilo con sencillez.";

    final Context ctx;
    final SharedPreferences prefs;
    final JSONObject brain;
    final Semaphore elevenSlots = new Semaphore(2); // planes de ElevenLabs con pocas peticiones simultáneas

    private static Assistant instance;

    /** Uno para toda la app (la ventana y Dyli flotante comparten claves y límites de ElevenLabs). */
    static synchronized Assistant get(Context c) throws IOException, JSONException {
        if (instance == null) instance = new Assistant(c);
        return instance;
    }

    /** Las llamadas «assistant.*» de mobile-bridge.js (los mismos métodos que window.imelodyDesktop.assistant). */
    Object call(String method, JSONArray a, Emitter toPage) throws Exception {
        switch (method) {
            case "assistant.status":
                return status();
            case "assistant.setKeys":
                return setKeys(a.getJSONObject(0));
            case "assistant.chat":
                return chat(a.getInt(0), a.getJSONArray(1), toPage);
            case "assistant.speak": {
                byte[] mp3 = speak(a.getString(0));
                return mp3 == null ? null : Base64.encodeToString(mp3, Base64.NO_WRAP);
            }
            case "assistant.speakStream":
                return speakStream(a.getInt(0), a.optString(1, ""), toPage);
            case "assistant.designVoice":
                return designVoice();
            case "assistant.saveVoice":
                return saveVoice(a.getString(0));
            case "assistant.myVoices":
                return myVoices();
            case "assistant.useVoice":
                return useVoice(a.getString(0));
            case "assistant.transcribe":
                return transcribe(Base64.decode(a.getString(0), Base64.DEFAULT));
            case "assistant.warmEar":
                return true; // el oído está en la nube: no hay nada que precargar
            default:
                throw new IllegalArgumentException("No existe " + method);
        }
    }

    Assistant(Context c) throws IOException, JSONException {
        ctx = c.getApplicationContext();
        prefs = ctx.getSharedPreferences("dyli-keys", Context.MODE_PRIVATE);
        brain = new JSONObject(readAll(ctx.getAssets().open("web/dyli-brain.json")));
    }

    /* ---------------- claves cifradas ---------------- */

    SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias("dyli")) return ((KeyStore.SecretKeyEntry) ks.getEntry("dyli", null)).getSecretKey();
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder("dyli", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
        return g.generateKey();
    }

    String secret(String name) {
        String v = prefs.getString(name, "");
        if (v.isEmpty()) return "";
        try {
            byte[] all = Base64.decode(v, Base64.NO_WRAP);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, all, 0, 12));
            return new String(c.doFinal(all, 12, all.length - 12), StandardCharsets.UTF_8);
        } catch (Exception e) {
            Log.w("Dyli", "no se pudo leer la clave " + name, e);
            return "";
        }
    }

    void putSecret(String name, String value) throws Exception {
        if (value.isEmpty()) {
            prefs.edit().remove(name).apply();
            return;
        }
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = c.getIV(), ct = c.doFinal(value.getBytes(StandardCharsets.UTF_8));
        byte[] all = new byte[iv.length + ct.length];
        System.arraycopy(iv, 0, all, 0, iv.length);
        System.arraycopy(ct, 0, all, iv.length, ct.length);
        prefs.edit().putString(name, Base64.encodeToString(all, Base64.NO_WRAP)).apply();
    }

    String voiceId() {
        return prefs.getString("voiceId", "");
    }

    JSONObject status() throws JSONException {
        return new JSONObject().put("anthropic", !secret("anthropic").isEmpty()).put("eleven", !secret("eleven").isEmpty())
                .put("voice", !voiceId().isEmpty()).put("encryption", true);
    }

    JSONObject setKeys(JSONObject patch) throws Exception {
        if (patch.has("anthropic")) putSecret("anthropic", patch.optString("anthropic", "").trim());
        if (patch.has("eleven")) {
            String k = patch.optString("eleven", "").trim();
            if (!k.equals(secret("eleven"))) prefs.edit().remove("voiceId").apply();
            putSecret("eleven", k);
        }
        JSONObject s = status();
        s.remove("encryption");
        return s;
    }

    /* ---------------- cerebro: Claude ---------------- */

    /** Un paso de la conversación. Devuelve {content, stop_reason} o {error, kind}, como el escritorio. */
    JSONObject chat(int requestId, JSONArray messages, Emitter emit) throws JSONException {
        String k = secret("anthropic");
        if (k.isEmpty()) return new JSONObject().put("error", "Falta la clave de Claude (Anthropic).").put("kind", "nokey");
        boolean[] sent = { false };
        try {
            try {
                return chatOnce(k, requestId, messages, emit, true, sent);
            } catch (HttpError e) {
                // Modo rápido no disponible o agotado: se repite a velocidad normal si aún no salió texto.
                if ((e.status == 429 || e.status == 400) && !sent[0]) return chatOnce(k, requestId, messages, emit, false, sent);
                throw e;
            }
        } catch (HttpError e) {
            if (e.status == 401) return new JSONObject().put("error", "La clave de Claude no es válida.").put("kind", "auth");
            if (e.status == 429) return new JSONObject().put("error", "Demasiadas preguntas seguidas; espera un momento.").put("kind", "rate");
            return new JSONObject().put("error", "Claude respondió " + e.status + ": " + clip(e.getMessage(), 200)).put("kind", "api");
        } catch (IOException e) {
            return new JSONObject().put("error", "No hay conexión con Claude.").put("kind", "net");
        } catch (Exception e) {
            Log.w("Dyli", "chat", e);
            return new JSONObject().put("error", clip(String.valueOf(e.getMessage()), 200)).put("kind", "other");
        }
    }

    JSONObject chatOnce(String apiKey, int requestId, JSONArray messages, Emitter emit, boolean fast, boolean[] sent) throws Exception {
        JSONObject body = new JSONObject();
        body.put("model", brain.getString("MODEL"));
        body.put("max_tokens", 16000);
        body.put("stream", true);
        body.put("fallbacks", "default"); // si Claude declina, el servidor lo reintenta con otro modelo
        body.put("output_config", new JSONObject().put("effort", "low"));
        if (fast) body.put("speed", "fast");
        body.put("system", new JSONArray().put(new JSONObject().put("type", "text").put("text", brain.getString("SYSTEM") + MOBILE_NOTE)
                .put("cache_control", new JSONObject().put("type", "ephemeral"))));
        body.put("tools", brain.getJSONArray("TOOLS"));
        body.put("messages", messages);

        HttpURLConnection c = open(ANTHROPIC, "POST");
        c.setRequestProperty("x-api-key", apiKey);
        c.setRequestProperty("anthropic-version", "2023-06-01");
        c.setRequestProperty("anthropic-beta", "server-side-fallback-2026-07-01");
        c.setRequestProperty("content-type", "application/json");
        c.setRequestProperty("accept", "text/event-stream");
        send(c, body.toString().getBytes(StandardCharsets.UTF_8));
        int code = c.getResponseCode();
        if (code != 200) throw new HttpError(code, errorMessage(c));

        Map<Integer, JSONObject> blocks = new HashMap<>();
        Map<Integer, StringBuilder> inputs = new HashMap<>();
        String stopReason = null;
        int maxIndex = -1;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
            for (String line; (line = r.readLine()) != null; ) {
                if (!line.startsWith("data:")) continue;
                JSONObject ev = new JSONObject(line.substring(5).trim());
                switch (ev.optString("type")) {
                    case "content_block_start": {
                        int i = ev.getInt("index");
                        JSONObject b = new JSONObject(ev.getJSONObject("content_block").toString());
                        blocks.put(i, b);
                        if ("tool_use".equals(b.optString("type"))) inputs.put(i, new StringBuilder());
                        maxIndex = Math.max(maxIndex, i);
                        break;
                    }
                    case "content_block_delta": {
                        int i = ev.getInt("index");
                        JSONObject b = blocks.get(i), d = ev.getJSONObject("delta");
                        if (b == null) break;
                        switch (d.optString("type")) {
                            case "text_delta":
                                b.put("text", b.optString("text", "") + d.getString("text"));
                                sent[0] = true;
                                emit.emit("assistant:delta", new JSONArray().put(requestId).put(d.getString("text")));
                                break;
                            case "input_json_delta":
                                StringBuilder sb = inputs.get(i);
                                if (sb != null) sb.append(d.optString("partial_json", ""));
                                break;
                            case "thinking_delta":
                                b.put("thinking", b.optString("thinking", "") + d.optString("thinking", ""));
                                break;
                            case "signature_delta":
                                b.put("signature", d.optString("signature", ""));
                                break;
                            default:
                                break;
                        }
                        break;
                    }
                    case "content_block_stop": {
                        int i = ev.getInt("index");
                        StringBuilder sb = inputs.get(i);
                        JSONObject b = blocks.get(i);
                        if (sb != null && b != null) {
                            String raw = sb.toString().trim();
                            JSONObject input;
                            try {
                                input = raw.isEmpty() ? new JSONObject() : new JSONObject(raw);
                            } catch (JSONException bad) {
                                input = new JSONObject(); // la página valida la entrada y responde con error si no vale
                            }
                            b.put("input", input);
                        }
                        break;
                    }
                    case "message_delta":
                        JSONObject d = ev.optJSONObject("delta");
                        if (d != null && !d.isNull("stop_reason")) stopReason = d.optString("stop_reason");
                        break;
                    case "error":
                        JSONObject err = ev.optJSONObject("error");
                        String type = err == null ? "" : err.optString("type");
                        throw new HttpError("overloaded_error".equals(type) ? 529 : "rate_limit_error".equals(type) ? 429 : 500,
                                err == null ? "error" : err.optString("message"));
                    default:
                        break;
                }
            }
        } catch (HttpError e) {
            throw e;
        } catch (IOException e) {
            if (sent[0]) throw new HttpError(500, "la respuesta se cortó");
            throw e;
        }
        JSONArray content = new JSONArray();
        for (int i = 0; i <= maxIndex; i++) if (blocks.containsKey(i)) content.put(blocks.get(i));
        return new JSONObject().put("content", content).put("stop_reason", stopReason == null ? JSONObject.NULL : stopReason);
    }

    /* ---------------- voz: ElevenLabs ---------------- */

    byte[] ttsBody(String text) throws JSONException {
        return new JSONObject().put("text", clip(text, 2000)).put("model_id", brain.getString("TTS_MODEL"))
                .put("voice_settings", brain.getJSONObject("VOICE_SETTINGS")).toString().getBytes(StandardCharsets.UTF_8);
    }

    String ttsPath() throws IOException {
        return "/v1/text-to-speech/" + URLEncoder.encode(voiceId(), "UTF-8") + "/stream?output_format=mp3_44100_128";
    }

    /** Una frase entera (MP3), o null si falta la clave o la voz. */
    byte[] speak(String text) throws Exception {
        String k = secret("eleven");
        if (k.isEmpty() || voiceId().isEmpty()) return null;
        HttpURLConnection c = eleven(k, ttsPath(), "POST", ttsBody(text));
        try (InputStream in = c.getInputStream()) {
            return readBytes(in);
        }
    }

    /** Voz en streaming: cada trozo del MP3 sale a la página en cuanto llega; null al final. */
    boolean speakStream(int reqId, String text, Emitter emit) {
        boolean hasWords = text != null && text.codePoints().anyMatch(Character::isLetterOrDigit);
        String k = secret("eleven");
        if (!hasWords || k.isEmpty() || voiceId().isEmpty()) {
            emit.emit("assistant:audio-end", new JSONArray().put(reqId));
            return false;
        }
        try {
            HttpURLConnection c = eleven(k, ttsPath(), "POST", ttsBody(text));
            try (InputStream in = c.getInputStream()) {
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) {
                    emit.emit("assistant:audio", new JSONArray().put(reqId).put(Base64.encodeToString(buf, 0, n, Base64.NO_WRAP)));
                }
            }
            emit.emit("assistant:audio-end", new JSONArray().put(reqId));
            return true;
        } catch (Exception e) {
            Log.w("Dyli", "speak-stream", e);
            emit.emit("assistant:audio-end", new JSONArray().put(reqId));
            return false;
        }
    }

    JSONArray designVoice() throws Exception {
        String k = needEleven();
        JSONArray out = new JSONArray();
        JSONArray descs = brain.getJSONArray("VOICE_DESCRIPTIONS");
        for (int i = 0; i < descs.length(); i++) {
            byte[] body = new JSONObject().put("voice_description", descs.getString(i)).put("text", brain.getString("VOICE_SAMPLE"))
                    .put("model_id", "eleven_ttv_v3").toString().getBytes(StandardCharsets.UTF_8);
            JSONObject data = json(eleven(k, "/v1/text-to-voice/design?output_format=mp3_44100_128", "POST", body));
            JSONArray previews = data.optJSONArray("previews");
            if (previews == null) continue;
            for (int j = 0; j < previews.length(); j++) {
                JSONObject p = previews.getJSONObject(j);
                out.put(new JSONObject().put("id", p.getString("generated_voice_id")).put("audio", p.getString("audio_base_64")));
            }
        }
        return out;
    }

    JSONObject myVoices() throws Exception {
        String k = needEleven();
        JSONArray all = json(eleven(k, "/v1/voices", "GET", null)).optJSONArray("voices");
        java.util.List<JSONObject> mine = new java.util.ArrayList<>();
        for (int i = 0; all != null && i < all.length(); i++) {
            JSONObject v = all.getJSONObject(i);
            mine.add(new JSONObject().put("id", v.getString("voice_id")).put("name", v.optString("name")).put("category", v.optString("category", "")));
        }
        mine.sort((a, b) -> {
            int pa = "premade".equals(a.optString("category")) ? 1 : 0, pb = "premade".equals(b.optString("category")) ? 1 : 0;
            return pa != pb ? pa - pb : a.optString("name").compareToIgnoreCase(b.optString("name"));
        });
        return new JSONObject().put("voices", new JSONArray(mine)).put("current", voiceId().isEmpty() ? JSONObject.NULL : voiceId());
    }

    JSONObject useVoice(String id) throws Exception {
        String k = needEleven();
        JSONArray all = json(eleven(k, "/v1/voices", "GET", null)).optJSONArray("voices");
        for (int i = 0; all != null && i < all.length(); i++) {
            JSONObject v = all.getJSONObject(i);
            if (v.getString("voice_id").equals(id)) {
                prefs.edit().putString("voiceId", id).apply();
                return new JSONObject().put("id", id).put("name", v.optString("name"));
            }
        }
        throw new IOException("Esa voz no está en tu cuenta.");
    }

    boolean saveVoice(String generatedId) throws Exception {
        String k = needEleven();
        byte[] body = new JSONObject().put("voice_name", "Dyli (iMelody)").put("voice_description", brain.getString("VOICE_DESCRIPTION"))
                .put("generated_voice_id", generatedId).toString().getBytes(StandardCharsets.UTF_8);
        JSONObject data = json(eleven(k, "/v1/text-to-voice", "POST", body));
        String id = data.optString("voice_id", "");
        if (id.isEmpty()) throw new IOException("ElevenLabs no devolvió la voz.");
        prefs.edit().putString("voiceId", id).apply();
        return true;
    }

    /* ---------------- oído: ElevenLabs Scribe ---------------- */

    String transcribe(byte[] wav) throws Exception {
        if (wav == null || wav.length < 1000) return "";
        String k = secret("eleven");
        if (k.isEmpty()) throw new IOException("Para que Dyli te oiga en la tablet hace falta la clave de ElevenLabs.");
        String[] models = { "scribe_v2", "scribe_v1" };
        HttpError last = null;
        for (String model : models) {
            String boundary = "dyli" + System.nanoTime();
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            part(b, boundary, "model_id", model);
            part(b, boundary, "tag_audio_events", "false");
            b.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voz.wav\"\r\nContent-Type: audio/wav\r\n\r\n")
                    .getBytes(StandardCharsets.UTF_8));
            b.write(wav);
            b.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
            try {
                HttpURLConnection c = elevenRaw(k, "/v1/speech-to-text", "POST", b.toByteArray(), "multipart/form-data; boundary=" + boundary);
                return json(c).optString("text", "").trim();
            } catch (HttpError e) {
                last = e;
                if (e.status != 400 && e.status != 422) throw e; // un modelo que no existe: se prueba el siguiente
            }
        }
        throw last;
    }

    static void part(ByteArrayOutputStream b, String boundary, String name, String value) throws IOException {
        b.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + name + "\"\r\n\r\n" + value + "\r\n").getBytes(StandardCharsets.UTF_8));
    }

    /* ---------------- HTTP ---------------- */

    static class HttpError extends IOException {
        final int status;

        HttpError(int status, String msg) {
            super(msg);
            this.status = status;
        }
    }

    String needEleven() throws IOException {
        String k = secret("eleven");
        if (k.isEmpty()) throw new IOException("Falta la clave de ElevenLabs.");
        return k;
    }

    HttpURLConnection eleven(String key, String path, String method, byte[] body) throws Exception {
        return elevenRaw(key, path, method, body, "application/json");
    }

    /** Como mucho 2 peticiones a la vez; si ElevenLabs dice «demasiadas» (429), espera y reintenta. */
    HttpURLConnection elevenRaw(String key, String path, String method, byte[] body, String type) throws Exception {
        elevenSlots.acquire();
        try {
            for (int attempt = 0; ; attempt++) {
                HttpURLConnection c = open(ELEVEN + path, method);
                c.setRequestProperty("xi-api-key", key);
                if (body != null) {
                    c.setRequestProperty("Content-Type", type);
                    send(c, body);
                }
                int code = c.getResponseCode();
                if (code / 100 == 2) {
                    // El cuerpo se lee fuera; el hueco se libera ya (la lectura no cuenta como petición nueva).
                    return c;
                }
                String msg = errorMessage(c);
                if (code == 429 && attempt < 4) {
                    Thread.sleep(1500L * (attempt + 1));
                    continue;
                }
                throw new HttpError(code, code == 401 && !msg.toLowerCase().matches(".*(permission|missing).*")
                        ? "La clave de ElevenLabs no es válida." : "ElevenLabs (" + code + "): " + clip(msg, 300));
            }
        } finally {
            elevenSlots.release();
        }
    }

    static HttpURLConnection open(String url, String method) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(15000);
        c.setReadTimeout(120000);
        return c;
    }

    static void send(HttpURLConnection c, byte[] body) throws IOException {
        c.setDoOutput(true);
        c.setFixedLengthStreamingMode(body.length);
        try (OutputStream o = c.getOutputStream()) {
            o.write(body);
        }
    }

    static String errorMessage(HttpURLConnection c) {
        try (InputStream in = c.getErrorStream()) {
            if (in == null) return "error sin detalle";
            String raw = new String(readBytes(in), StandardCharsets.UTF_8);
            try {
                JSONObject j = new JSONObject(raw);
                JSONObject err = j.optJSONObject("error");
                if (err != null) return err.optString("message", raw);
                Object detail = j.opt("detail");
                if (detail instanceof String) return (String) detail;
                if (detail instanceof JSONObject) return ((JSONObject) detail).optString("message", raw);
                return raw;
            } catch (JSONException e) {
                return raw;
            }
        } catch (IOException e) {
            return "error sin detalle";
        }
    }

    static JSONObject json(HttpURLConnection c) throws IOException, JSONException {
        try (InputStream in = c.getInputStream()) {
            return new JSONObject(new String(readBytes(in), StandardCharsets.UTF_8));
        }
    }

    static byte[] readBytes(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
        return b.toByteArray();
    }

    static String readAll(InputStream in) throws IOException {
        try (InputStream i = in) {
            return new String(readBytes(i), StandardCharsets.UTF_8);
        }
    }

    static String clip(String s, int n) {
        return s == null ? "" : s.length() > n ? s.substring(0, n) : s;
    }
}
