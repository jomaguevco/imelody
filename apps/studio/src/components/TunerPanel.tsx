import { Mascot } from '../mascot/Mascot';
import { LYRA_ENABLED } from '../mascot/lyra';
import { type MascotState, mascot } from '../mascot/store';
import { useEffect, useMemo, useRef, useState } from 'react';
import { TUNINGS, fromMidi, type ListenInstrument, type FrameAnalysis } from '@imelody/core';
import { useInstrumentInput } from '../useInstrumentInput';
import { usePlayer } from '../usePlayer';
import { SmoothFill, SmoothPos } from './SmoothBar';

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const SOLFEGE = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
const TUNING_KEY = 'imelody.tuner.tuning';

const LISTEN_AS: Record<string, ListenInstrument> = {
  guitar: 'electric',
  bass: 'bass',
  ukulele: 'ukulele',
  charango: 'charango',
  violin: 'violin',
  mandolin: 'violin',
};

function storedTuning(): string {
  try {
    return localStorage.getItem(TUNING_KEY) ?? 'guitar';
  } catch {
    return 'guitar';
  }
}

interface Reading {
  /** Altura continua en semitonos MIDI (69 = A4 a 440 Hz). */
  midi: number;
  frequency: number;
}

/**
 * Afinador cromático con las cuerdas del instrumento elegido: muestra la nota, la aguja en
 * cents y qué cuerda estás afinando. Cada cuerda tiene su nota de referencia para oírla.
 */
export function TunerPanel({ active }: { active: boolean }) {
  const [tuningId, setTuningId] = useState(storedTuning);
  const [reference, setReference] = useState(440);
  const [reading, setReading] = useState<Reading | null>(null);
  const smooth = useRef<number | null>(null);
  const lastSeen = useRef(0);
  const player = usePlayer();
  const tuning = TUNINGS.find((t) => t.id === tuningId) ?? TUNINGS[0]!;
  const refShift = 12 * Math.log2(reference / 440);

  const onAnalysis = (a: FrameAnalysis) => {
    const now = performance.now();
    const p = a.pitch && a.pitch.clarity > 0.8 ? a.pitch : null;
    const n = p ?? (a.notes.length === 1 ? a.notes[0]! : null);
    if (!n || a.rms < 0.002) {
      // Mantiene la última lectura un momento para que la aguja no parpadee entre notas.
      if (now - lastSeen.current > 900) {
        smooth.current = null;
        setReading(null);
      }
      return;
    }
    lastSeen.current = now;
    const exact = 69 + 12 * Math.log2(n.frequency / 440);
    // Suavizado: rápido si cambia de nota, lento si es la misma (aguja estable).
    const prev = smooth.current;
    smooth.current = prev === null || Math.abs(prev - exact) > 0.6 ? exact : prev * 0.75 + exact * 0.25;
    setReading({ midi: smooth.current, frequency: n.frequency });
  };

  const input = useInstrumentInput(LISTEN_AS[tuning.instrument] ?? 'electric', onAnalysis);

  const view = useMemo(() => {
    if (!reading) return null;
    const m = reading.midi - refShift;
    const nearest = Math.round(m);
    const cents = (m - nearest) * 100;
    // La cuerda más cercana (en semitonos), si está a menos de 3,5 semitonos.
    let string = -1;
    let best = 3.5;
    tuning.strings.forEach((s, i) => {
      const d = Math.abs(m - s);
      if (d < best) {
        best = d;
        string = i;
      }
    });
    const stringCents = string >= 0 ? (m - tuning.strings[string]!) * 100 : null;
    return { nearest, cents, string, stringCents, frequency: reading.frequency };
  }, [reading, refShift, tuning]);

  const pickTuning = (id: string) => {
    setTuningId(id);
    try {
      localStorage.setItem(TUNING_KEY, id);
    } catch {
      /* solo esta sesión */
    }
  };

  const playString = (midi: number) => {
    void player.playPitches([fromMidi(midi)], 1.6).catch(() => undefined);
  };

  // Si hay una cuerda cerca, la aguja mide contra ella (dice cuánto subir o bajar esa cuerda).
  const needle = view ? (view.stringCents !== null && Math.abs(view.stringCents) <= 100 ? view.stringCents : view.cents) : 0;
  const clamped = Math.max(-50, Math.min(50, needle));
  const inTune = view !== null && Math.abs(needle) <= 4;
  const close = view !== null && Math.abs(needle) <= 15;
  const advice = !view
    ? input.listening ? 'Toca una cuerda al aire' : 'Pulsa «Empezar a afinar»'
    : inTune ? '¡Afinada!'
      : Math.abs(needle) > 50
        ? needle < 0 ? 'Muy baja: aprieta la clavija' : 'Muy alta: afloja la clavija'
        : needle < 0 ? `Sube ${Math.round(-needle)} cents` : `Baja ${Math.round(needle)} cents`;

  // Dyli afina contigo: mira arriba y se inclina si la nota va alta, abajo si va baja, salta si está justa.
  const tunerState = useRef<MascotState>({ mood: 'idle', lean: 0, level: 0 });
  const lvl = Math.max(0, Math.min(1, (input.peakDb + 60) / 60));
  tunerState.current = !input.listening
    ? { mood: 'idle', lean: 0, level: 0 }
    : !view
      ? { mood: 'listening', lean: 0, level: lvl * 0.5 }
      : inTune
        ? { mood: 'tuned', lean: 0, level: lvl }
        : { mood: needle > 0 ? 'sharp' : 'flat', lean: Math.max(-1, Math.min(1, needle / 40)), level: lvl };
  const wasInTune = useRef(false);
  useEffect(() => {
    if (inTune && !wasInTune.current) mascot.cheer(undefined, 'tuned');
    wasInTune.current = inTune;
  }, [inTune]);
  // Al pasar a «alta» o «baja», un pío que baja (bájala) o sube (súbela); como mucho cada 2,5 s.
  const side = !view || inTune || Math.abs(needle) < 8 ? null : needle > 0 ? 'sharp' : 'flat';
  const lastSide = useRef<{ side: string | null; at: number }>({ side: null, at: 0 });
  useEffect(() => {
    if (side && side !== lastSide.current.side && performance.now() - lastSide.current.at > 2500) {
      mascot.sound(side);
      mascot.react('question', false);
      lastSide.current = { side, at: performance.now() };
    } else if (!side) lastSide.current.side = null;
  }, [side]);

  // Al salir del afinador se suelta la entrada de audio (la puede usar otra sección).
  const { listening, stop } = input;
  useEffect(() => {
    if (!active && listening) stop();
  }, [active, listening, stop]);

  return (
    <section className="panel tuner-panel">
      <h2>Afinador</h2>
      <p className="hint">
        Usa la misma entrada de audio que «Escuchar instrumento». Toca una cuerda al aire: la aguja te dice si subir o bajar,
        y se pone verde cuando está afinada. Pulsa una cuerda de abajo para oír su nota.
      </p>

      <div className="toolbar" style={{ marginBottom: 14 }}>
        <div className="field">
          <label>Instrumento y afinación</label>
          <select value={tuning.id} onChange={(e) => pickTuning(e.target.value)}>
            {TUNINGS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </div>
        <div className="field">
          <label>Referencia La4</label>
          <select value={reference} onChange={(e) => setReference(Number(e.target.value))}>
            {[432, 435, 438, 440, 442, 444].map((f) => <option key={f} value={f}>{f} Hz{f === 440 ? ' (estándar)' : ''}</option>)}
          </select>
        </div>
        <div className="spacer" />
        {input.listening
          ? <button className="btn ghost" onClick={input.stop}>■ Parar</button>
          : <button className="btn" onClick={() => void input.start()}>Empezar a afinar</button>}
      </div>
      {input.error && <p className="listen-warning">{input.error}</p>}

      <div className={`tuner-display ${inTune ? 'ok' : close ? 'close' : view ? 'off' : 'idle'}`}>
        {LYRA_ENABLED && (
          <div className="tuner-mascot">
            <Mascot size={150} getState={() => tunerState.current} beats={false} />
          </div>
        )}
        <div className="tuner-note">
          <span className="tuner-letter">{view ? NAMES[((view.nearest % 12) + 12) % 12] : '—'}</span>
          {view && <span className="tuner-octave">{Math.floor(view.nearest / 12) - 1}</span>}
        </div>
        <div className="tuner-sub">
          {view ? `${SOLFEGE[((view.nearest % 12) + 12) % 12]} · ${view.frequency.toFixed(1)} Hz` : ' '}
        </div>
        <div className="tuner-scale" aria-label={view ? `${Math.round(needle)} cents` : 'Sin señal'}>
          {[-50, -25, 0, 25, 50].map((c) => (
            <span key={c} className="tuner-tick" style={{ left: `${50 + c}%` }}>{c > 0 ? `+${c}` : c}</span>
          ))}
          <div className="tuner-zone" />
          {view && <SmoothPos className="tuner-needle" value={(50 + clamped) / 100} />}
        </div>
        <div className="tuner-advice">{advice}</div>
        <div className="tuner-level" title="Nivel de entrada">
          <SmoothFill value={(input.peakDb + 60) / 60} />
        </div>
      </div>

      <div className="tuner-strings">
        {tuning.strings.map((midi, i) => {
          const p = fromMidi(midi);
          const current = view?.string === i;
          return (
            <button
              key={i}
              className={`tuner-string ${current ? (inTune ? 'ok' : 'current') : ''}`}
              onClick={() => playString(midi)}
              title="Oír la nota de referencia"
            >
              <span className="tuner-string-n">{tuning.strings.length - i}.ª</span>
              <strong>{tuning.names[i]}</strong>
              <span className="muted">{p.letter}{p.accidental > 0 ? '♯' : p.accidental < 0 ? '♭' : ''}{p.octave}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
