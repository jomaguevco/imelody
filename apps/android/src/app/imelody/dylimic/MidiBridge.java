package app.imelody.dylimic;

import android.content.Context;
import android.media.midi.MidiDevice;
import android.media.midi.MidiDeviceInfo;
import android.media.midi.MidiManager;
import android.media.midi.MidiOutputPort;
import android.media.midi.MidiReceiver;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

/**
 * Teclados MIDI por USB (o Bluetooth) en la tablet. El WebView de Android no trae Web MIDI, así que mobile-bridge.js
 * imita navigator.requestMIDIAccess y aquí se abren los aparatos con android.media.midi: cada puerto de salida del
 * aparato (lo que toca) es una entrada para iMelody. Los mensajes llegan a la página ya separados uno a uno.
 */
class MidiBridge {
    interface Sink {
        void emit(String event, JSONArray args);
    }

    final MidiManager mm;
    final Sink sink;
    final Handler ui = new Handler(Looper.getMainLooper());
    /** id del puerto («aparato:puerto») → lo abierto. */
    final Map<String, MidiOutputPort> ports = new HashMap<>();
    final Map<Integer, MidiDevice> devices = new HashMap<>();
    final Map<String, String> names = new HashMap<>();
    boolean started;

    MidiBridge(Context c, Sink sink) {
        mm = (MidiManager) c.getSystemService(Context.MIDI_SERVICE);
        this.sink = sink;
    }

    boolean available() {
        return mm != null;
    }

    /** Empieza a escuchar (la primera vez que la página pide MIDI) y devuelve las entradas que hay. */
    synchronized JSONArray start() throws JSONException {
        if (mm == null) return new JSONArray();
        if (!started) {
            started = true;
            mm.registerDeviceCallback(new MidiManager.DeviceCallback() {
                @Override
                public void onDeviceAdded(MidiDeviceInfo info) {
                    open(info);
                }

                @Override
                public void onDeviceRemoved(MidiDeviceInfo info) {
                    close(info.getId());
                }
            }, ui);
            for (MidiDeviceInfo info : mm.getDevices()) open(info);
        }
        return list();
    }

    synchronized JSONArray list() throws JSONException {
        JSONArray out = new JSONArray();
        for (String id : ports.keySet()) {
            String[] nm = names.get(id).split("\n", 2);
            out.put(new JSONObject().put("id", id).put("name", nm[0]).put("manufacturer", nm.length > 1 ? nm[1] : "").put("type", "input"));
        }
        return out;
    }

    void open(MidiDeviceInfo info) {
        if (info.getOutputPortCount() == 0) return; // no toca nada (solo recibe)
        mm.openDevice(info, device -> {
            if (device == null) {
                Log.w("iMelodyMidi", "no se pudo abrir " + info);
                return;
            }
            synchronized (MidiBridge.this) {
                devices.put(info.getId(), device);
                Bundle p = info.getProperties();
                String dev = firstNonEmpty(p.getString(MidiDeviceInfo.PROPERTY_PRODUCT), p.getString(MidiDeviceInfo.PROPERTY_NAME), "Teclado MIDI");
                String maker = firstNonEmpty(p.getString(MidiDeviceInfo.PROPERTY_MANUFACTURER), "", "");
                for (MidiDeviceInfo.PortInfo port : info.getPorts()) {
                    if (port.getType() != MidiDeviceInfo.PortInfo.TYPE_OUTPUT) continue;
                    MidiOutputPort out = device.openOutputPort(port.getPortNumber());
                    if (out == null) continue;
                    String id = info.getId() + ":" + port.getPortNumber();
                    String portName = port.getName() == null || port.getName().isEmpty() ? dev
                            : port.getName().toLowerCase().contains(dev.toLowerCase()) ? port.getName() : dev + " " + port.getName();
                    names.put(id, portName + "\n" + maker);
                    out.connect(new Splitter(id));
                    ports.put(id, out);
                }
            }
            changed();
        }, ui);
    }

    synchronized void close(int deviceId) {
        for (String id : ports.keySet().toArray(new String[0])) {
            if (!id.startsWith(deviceId + ":")) continue;
            try {
                ports.remove(id).close();
            } catch (IOException ignored) {
            }
            names.remove(id);
        }
        MidiDevice d = devices.remove(deviceId);
        if (d != null) try {
            d.close();
        } catch (IOException ignored) {
        }
        changed();
    }

    void changed() {
        try {
            sink.emit("midi:ports", new JSONArray().put(list()));
        } catch (JSONException ignored) {
        }
    }

    static String firstNonEmpty(String a, String b, String fallback) {
        if (a != null && !a.trim().isEmpty()) return a.trim();
        if (b != null && !b.trim().isEmpty()) return b.trim();
        return fallback;
    }

    /** Un búfer puede traer varios mensajes juntos (y con «running status»): se mandan de uno en uno. */
    class Splitter extends MidiReceiver {
        final String id;
        int status;

        Splitter(String id) {
            this.id = id;
        }

        @Override
        public void onSend(byte[] data, int offset, int count, long timestamp) {
            int i = offset, end = offset + count;
            while (i < end) {
                int b = data[i] & 0xff;
                if (b >= 0xf8) { // tiempo real (reloj, start/stop): un byte, puede ir en medio de otro mensaje
                    send(new int[] { b });
                    i++;
                    continue;
                }
                if (b == 0xf0) { // sistema exclusivo: hasta F7 (la app no lo usa)
                    while (i < end && (data[i] & 0xff) != 0xf7) i++;
                    i++;
                    continue;
                }
                int st = b >= 0x80 ? b : status;
                if (st < 0x80) { // dato suelto sin estado conocido
                    i++;
                    continue;
                }
                if (b >= 0x80) i++;
                if (st < 0xf0) status = st;
                int len = (st & 0xf0) == 0xc0 || (st & 0xf0) == 0xd0 || st == 0xf1 || st == 0xf3 ? 1 : st == 0xf6 ? 0 : 2;
                if (i + len > end) break;
                int[] msg = new int[1 + len];
                msg[0] = st;
                for (int k = 0; k < len; k++) msg[1 + k] = data[i + k] & 0xff;
                i += len;
                send(msg);
            }
        }

        void send(int[] msg) {
            JSONArray bytes = new JSONArray();
            for (int v : msg) bytes.put(v);
            sink.emit("midi:message", new JSONArray().put(id).put(bytes));
        }
    }
}
