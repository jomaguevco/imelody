import { useEffect, useMemo, useRef, useState } from 'react';
import { type Pitch, fromMidi, noteToString } from '@imelody/core';
import {
  melodyToMidi,
  midiToMelody,
  downloadMidi,
  renderMelodyToWav,
  downloadWav,
  MINILAB3,
} from '@imelody/audio';
import { renderMelody } from '@imelody/notation';
import { usePlayer } from '../usePlayer';
import { useMidiKeyboard, useMidiPads } from '../useMidiKeyboard';
import { useMidiRecorder } from '../useMidiRecorder';
import { MidiStatus, PadLegend } from './MidiStatus';
import { MidiRecordBar, useRecordSettings } from './MidiRecordBar';
import '../midi.css';

/** Teclado virtual: de C4 (MIDI 60) a C6 (MIDI 84), dos octavas. */
const KEY_LO = 60;
const KEY_HI = 84;
const BLACK_PCS = new Set([1, 3, 6, 8, 10]);
const isBlack = (midi: number) => BLACK_PCS.has(((midi % 12) + 12) % 12);

/** Qué hacen los pads en este panel. */
const PADS = ['Grabar / detener', 'Escuchar', 'Parar', 'Exportar MIDI', null, null, null, null];

export function MidiPanel({ tempo, onError }: { tempo: number; onError?: (m: string) => void }) {
  const player = usePlayer();
  const kb = useMidiKeyboard();
  const staffRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [settings, setSettings] = useRecordSettings();
  const recorder = useMidiRecorder({ tempo, grid: settings.grid, metronome: settings.metronome });
  const { melody, setMelody, recording } = recorder;

  // Etiqueta de origen cuando la melodía viene de un archivo importado.
  const [sourceInfo, setSourceInfo] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [padHit, setPadHit] = useState(-1);

  // Una grabación nueva sustituye a lo importado.
  useEffect(() => {
    if (recording) setSourceInfo(null);
  }, [recording]);

  // Los errores de conexión se muestran en el aviso general de la app.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  useEffect(() => {
    if (kb.error) onErrorRef.current?.(kb.error);
  }, [kb.error]);

  const importMidi = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const bytes = new Uint8Array(reader.result as ArrayBuffer);
        const { melody: imported, bpm } = midiToMelody(bytes);
        if (imported.notes.length === 0) {
          onError?.('El archivo MIDI no contenía notas.');
          return;
        }
        setMelody(imported);
        setSourceInfo(`importado de ${file.name} · ${imported.notes.length} notas · ${bpm} BPM detectado`);
      } catch (e) {
        onError?.(e instanceof Error ? e.message : 'No se pudo leer el archivo MIDI.');
      }
    };
    reader.onerror = () => onError?.('No se pudo leer el archivo.');
    reader.readAsArrayBuffer(file);
  };

  // Al salir del panel se suelta lo que suene.
  useEffect(() => () => player.stop(), [player]);

  useEffect(() => {
    if (staffRef.current) {
      if (melody) renderMelody(staffRef.current, melody, { clef: 'treble' });
      else staffRef.current.innerHTML = '';
    }
  }, [melody]);

  const keys = useMemo(() => {
    const out: { midi: number; pitch: Pitch; black: boolean }[] = [];
    for (let m = KEY_LO; m <= KEY_HI; m++) out.push({ midi: m, pitch: fromMidi(m), black: isBlack(m) });
    return out;
  }, []);

  const heldNames = [...kb.held]
    .sort((a, b) => a - b)
    .map((m) => noteToString(fromMidi(m)))
    .join(' · ');

  const playRecording = async () => {
    if (!melody) return;
    try {
      await player.playMelody(melody, tempo);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  const exportMidi = () => {
    if (melody) downloadMidi(melodyToMidi(melody, tempo), sourceInfo ? 'midi-importado' : 'grabacion-midi');
  };

  const exportAudio = async () => {
    if (!melody) return;
    setRendering(true);
    try {
      const bytes = await renderMelodyToWav(melody, tempo, { instrumentId: player.instrument });
      downloadWav(bytes, sourceInfo ? 'midi-importado' : 'grabacion');
    } catch (e) {
      onError?.(e instanceof Error ? e.message : 'No se pudo renderizar el audio.');
    } finally {
      setRendering(false);
    }
  };

  useMidiPads((e) => {
    if (e.type !== 'on') {
      setPadHit(-1);
      return;
    }
    setPadHit(e.index);
    if (e.index === 0) recorder.toggle();
    else if (e.index === 1 && !recording) void playRecording();
    else if (e.index === 2) player.stop();
    else if (e.index === 3 && !recording) exportMidi();
  });

  const connected = kb.status === 'connected' && kb.ports.length > 0;

  return (
    <div className="panel">
      <h2>Teclado y grabación MIDI</h2>
      <p className="hint">
        Conecta un teclado MIDI (por ejemplo, un Arturia MiniLab 3) o toca el teclado en pantalla: suena con el
        instrumento elegido arriba y responde a la fuerza de la pulsación y al pedal. Pulsa <strong>Grabar</strong> y lo
        que toques se captura como melodía, cuantizada a {tempo} BPM: luego puedes escucharla, verla en el pentagrama y
        exportarla. También puedes <strong>importar</strong> un archivo <code>.mid</code>.
      </p>

      {/* Conexión MIDI */}
      <div className="row" style={{ marginBottom: 14 }}>
        <MidiStatus />
        {kb.status === 'connected' && (
          <button className="btn ghost small" onClick={kb.disconnect}>Desconectar</button>
        )}
        <label className="row" style={{ gap: 6 }} title="Si lo desactivas, el teclado solo se usa para grabar o reconocer acordes">
          <input type="checkbox" checked={kb.sound} onChange={(e) => kb.setSound(e.target.checked)} />
          <span className="muted" style={{ fontSize: 13 }}>Sonido al tocar</span>
        </label>
        <span className="muted" style={{ fontSize: 13 }}>
          {kb.status === 'idle' && 'Opcional: el teclado en pantalla funciona sin conectar nada.'}
          {kb.status === 'connected' && !kb.ports.length && 'Conecta el teclado por USB: se detecta solo.'}
        </span>
      </div>
      {kb.status === 'unsupported' && (
        <p className="notice-warn">Este navegador no soporta Web MIDI (prueba Chrome o Edge). El teclado en pantalla sí funciona.</p>
      )}
      {kb.status === 'denied' && (
        <p className="notice-warn">No se concedió acceso MIDI. Puedes usar el teclado en pantalla.</p>
      )}
      {kb.ports.some((p) => p.busy) && (
        <p className="notice-warn">
          Otro programa (por ejemplo, FL Studio) tiene abierto el puerto MIDI del teclado. Ciérralo o desactiva ese
          puerto allí para usarlo aquí.
        </p>
      )}

      {/* Grabación */}
      <MidiRecordBar recorder={recorder} settings={settings} onSettings={setSettings} tempo={tempo} />
      <div className="row" style={{ margin: '8px 0' }}>
        <button className="btn ghost" onClick={playRecording} disabled={!melody || recording}>Escuchar</button>
        <button className="btn ghost" onClick={exportMidi} disabled={!melody || recording}>Exportar MIDI</button>
        <button className="btn ghost" onClick={exportAudio} disabled={!melody || recording || rendering}>
          {rendering ? 'Generando audio…' : 'Exportar audio'}
        </button>
        <button className="btn ghost" onClick={() => fileRef.current?.click()} disabled={recording}>
          Importar MIDI
        </button>
        <button
          className="btn ghost"
          onClick={() => { setMelody(null); setSourceInfo(null); }}
          disabled={!melody || recording}
        >
          Limpiar
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".mid,.midi,audio/midi,audio/x-midi"
          style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) importMidi(f); e.target.value = ''; }}
        />
        <div className="spacer" />
        <span className="muted" style={{ fontSize: 13 }}>
          {recording ? '' : sourceInfo ?? (melody ? `${melody.notes.length} notas grabadas` : 'Sin grabación')}
        </span>
      </div>

      <p className="muted" style={{ minHeight: 18, margin: '0 0 12px', fontSize: 13 }}>
        {kb.held.size ? `Sonando: ${heldNames}` : ' '}
      </p>

      {/* Teclado en pantalla */}
      <div
        className="kbd"
        onPointerLeave={() => {
          // Si el puntero sale del teclado con el botón pulsado, soltamos todo.
          for (const m of kb.held) if (m >= KEY_LO && m <= KEY_HI) kb.release(m);
        }}
      >
        {keys.map((k) => (
          <button
            key={k.midi}
            type="button"
            className={`key ${k.black ? 'black' : 'white'} ${kb.held.has(k.midi) ? 'held' : ''}`}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); kb.press(k.midi, 0.8); }}
            onPointerUp={() => kb.release(k.midi)}
            onPointerEnter={(e) => { if (e.buttons) kb.press(k.midi, 0.8); }}
            onPointerLeave={(e) => { if (e.buttons) kb.release(k.midi); }}
            title={noteToString(k.pitch)}
          >
            <span>{((k.midi % 12) + 12) % 12 === 0 ? noteToString(k.pitch) : ''}</span>
          </button>
        ))}
      </div>

      {melody && (
        <>
          <div className="notation" ref={staffRef} style={{ marginTop: 16 }} />
          <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            El pentagrama muestra las notas en orden; los silencios y solapes no se dibujan, pero
            sí se respetan al reproducir y exportar.
          </p>
        </>
      )}

      {connected && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3 style={{ marginTop: 0 }}>Controles del teclado</h3>
          <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
            Pads (banco A o B): {PADS.filter(Boolean).length} acciones en este panel. En Progresiones los pads añaden y
            borran acordes.
          </p>
          <PadLegend items={PADS} active={padHit} />
          <ControlsReadout cc={kb.cc} lastCc={kb.lastCc?.controller ?? null} pitchBend={kb.pitchBend} />
        </div>
      )}
    </div>
  );
}

/** Lectura en vivo de encoders, faders, rueda de modulación y pitch bend. */
function ControlsReadout({
  cc,
  lastCc,
  pitchBend,
}: {
  cc: Readonly<Record<number, number>>;
  lastCc: number | null;
  pitchBend: number;
}) {
  const items: { label: string; cc: number }[] = [
    ...MINILAB3.knobs.map((n, i) => ({ label: `Encoder ${i + 1}`, cc: n })),
    ...MINILAB3.faders.map((n, i) => ({ label: `Fader ${i + 1}`, cc: n })),
    { label: 'Modulación', cc: MINILAB3.modWheel },
  ];
  // Controles que no están en el mapa de fábrica (otro controlador o mapa cambiado).
  const known = new Set(items.map((i) => i.cc).concat(MINILAB3.sustain));
  const extra = Object.keys(cc).map(Number).filter((n) => !known.has(n)).sort((a, b) => a - b);
  return (
    <div className="midi-controls">
      {items.concat(extra.map((n) => ({ label: `CC ${n}`, cc: n }))).map((it) => (
        <div key={it.label} className={`midi-ctl ${lastCc === it.cc ? 'recent' : ''}`} title={`CC ${it.cc}`}>
          {it.label}
          <div className="midi-ctl-bar"><span style={{ width: `${((cc[it.cc] ?? 0) / 127) * 100}%` }} /></div>
        </div>
      ))}
      <div className="midi-ctl" title="Pitch bend">
        Pitch bend
        <div className="midi-ctl-bar bend">
          <span style={{ marginLeft: `${50 + Math.min(0, pitchBend) * 50}%`, width: `${Math.abs(pitchBend) * 50}%` }} />
        </div>
      </div>
    </div>
  );
}
