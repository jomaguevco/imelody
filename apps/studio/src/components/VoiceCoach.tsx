/**
 * Tutorial de voz del karaoke (ver voiceCoach.ts en el núcleo): silencio, tu nota cómoda, escalas guiadas hacia arriba
 * y hacia abajo con una nota de referencia, y un trozo de la canción con la música. Sale tu filtro de voz.
 */
import { useEffect, useRef, useState } from 'react';
import {
  COACH_HOLD_S,
  COACH_STEP,
  COACH_STEP_TIMEOUT_S,
  type LineNote,
  type ListenMode,
  type ScaleStep,
  type SongFrame,
  type VoiceFilter,
  type VoiceProfile,
  VOICE_TEST,
  analyzeVoiceTest,
  buildVoiceFilter,
  classifyRead,
  learnFromSong,
  noteAt,
} from '@imelody/core';
import type { CoachFrame } from '../useVoiceInput';

const NOTE_ES = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
export const midiNameEs = (m: number) => {
  const r = Math.round(m);
  return NOTE_ES[((r % 12) + 12) % 12]! + (Math.floor(r / 12) - 1);
};
const SONG_PART_S = 25;
const MAX_STEPS = 12;

type Phase =
  | { k: 'intro' }
  | { k: 'silence' }
  | { k: 'home' }
  | { k: 'scale'; dir: 1 | -1; target: number; n: number; tone: boolean }
  | { k: 'song'; left: number }
  | { k: 'done'; filter: VoiceFilter }
  | { k: 'error'; msg: string };

/** El tramo de la canción con más notas que cantar (para la parte con música). */
function busiestStart(line: LineNote[]): number | null {
  if (!line.length) return null;
  let best = line[0]![0];
  let bestN = 0;
  for (const n of line) {
    const c = line.filter((m) => m[0] >= n[0] && m[0] < n[0] + SONG_PART_S).length;
    if (c > bestN) {
      bestN = c;
      best = n[0];
    }
  }
  return Math.max(0, best - 1.5);
}

export function VoiceCoach({
  listen,
  mode,
  onMode,
  line,
  latency,
  song,
  onSaved,
  onClose,
}: {
  listen: (onFrame: (f: CoachFrame) => void) => Promise<(() => void) | null>;
  mode: ListenMode;
  onMode: (m: ListenMode) => void;
  line: LineNote[];
  latency: number;
  /** Para la parte con música (sin ella el tutorial acaba tras las escalas). */
  song: { seek: (t: number) => void; play: () => void; pause: () => void; position: () => number } | null;
  onSaved: (filter: VoiceFilter, profile: VoiceProfile) => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ k: 'intro' });
  /** Lo que se ve en vivo: tu altura respecto a la nota (st, ±6) y cuánto llevas sostenida (0-1). */
  const [live, setLive] = useState<{ off: number | null; held: number; secs: number }>({ off: null, held: 0, secs: 0 });
  const giveUp = useRef(false);
  const cancelled = useRef(false);
  const frames = useRef<CoachFrame[]>([]);
  const stopRef = useRef<(() => void) | null>(null);
  const toneCtx = useRef<AudioContext | null>(null);

  useEffect(
    () => () => {
      cancelled.current = true;
      stopRef.current?.();
      void toneCtx.current?.close().catch(() => {});
      song?.pause();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
  const now = () => frames.current[frames.current.length - 1]?.t ?? 0;
  /** Nota de referencia (triangular, con armónicos: se distingue la altura también en los graves del portátil). */
  const playTone = async (midi: number, secs = 0.8) => {
    const ctx = (toneCtx.current ??= new AudioContext());
    await ctx.resume().catch(() => {});
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.18, t + 0.04);
    g.gain.setValueAtTime(0.18, t + secs - 0.12);
    g.gain.linearRampToValueAtTime(0, t + secs);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + secs + 0.02);
    await wait(secs * 1000 + 250); // y un respiro: que el micro no lea la nota de referencia
  };

  const run = async () => {
    giveUp.current = false;
    frames.current = [];
    const stop = await listen((f) => frames.current.push(f));
    if (!stop) {
      setPhase({ k: 'error', msg: 'No se pudo abrir el micrófono. Revisa cuál está elegido arriba.' });
      return;
    }
    stopRef.current = stop;
    try {
      // 1. Silencio.
      setPhase({ k: 'silence' });
      const s0 = now();
      await wait(2200);
      const silence = frames.current.filter((f) => f.t >= s0 + 0.3);
      // 2. Tu nota cómoda.
      setPhase({ k: 'home' });
      await wait(600);
      const h0 = now();
      for (let i = 0; i < 40 && !cancelled.current; i++) {
        await wait(100);
        const v = frames.current.filter((f) => f.t >= h0 && f.midi !== null);
        setLive({ off: null, held: Math.min(1, (v.length * 0.02) / 2.5), secs: now() - h0 });
      }
      const homeFrames = frames.current.filter((f) => f.t >= h0);
      const voicedHome = homeFrames.filter((f) => f.midi !== null).map((f) => f.midi!).sort((a, b) => a - b);
      if (voicedHome.length < 40) {
        setPhase({ k: 'error', msg: 'No te oí bien la nota cómoda. Acércate al micro (o súbele el volumen) y vuelve a empezar.' });
        return;
      }
      // La mediana (redondeada a la nota): si el detector leyó a ratos otra octava, la mediana se queda con la tuya.
      const home = Math.round(voicedHome[voicedHome.length >> 1]!);
      // 3. Escalas: subiendo y bajando desde tu nota.
      const steps: ScaleStep[] = [];
      for (const dir of [1, -1] as const) {
        giveUp.current = false;
        let misses = 0;
        for (let n = 1; n <= MAX_STEPS && !cancelled.current && !giveUp.current; n++) {
          const target = home + dir * COACH_STEP * n;
          setPhase({ k: 'scale', dir, target, n, tone: true });
          setLive({ off: null, held: 0, secs: 0 });
          await playTone(target);
          setPhase({ k: 'scale', dir, target, n, tone: false });
          const t0 = now();
          let reached = false;
          while (!cancelled.current && !giveUp.current && now() - t0 < COACH_STEP_TIMEOUT_S) {
            await wait(80);
            const fs = frames.current.filter((f) => f.t >= t0);
            /* El tiempo en la nota con los instantes REALES de cada lectura (antes se contaba 0,02 s por lectura: si el
               micro entregaba menos lecturas por segundo, nunca llegabas al segundo y el tutorial no medía ningún
               escalón; sesión real del 14-nov: registro = tu nota ± 3 y el filtro tiraba media voz). */
            let on = 0;
            for (let i = 1; i < fs.length; i++) {
              const f = fs[i]!;
              if (f.midi !== null && classifyRead(f.midi, target) !== null) on += Math.min(0.06, f.t - fs[i - 1]!.t);
            }
            const last = fs.slice(-5).filter((f) => f.midi !== null).pop();
            // En pantalla, tu altura con el error del detector ya corregido (si es uno de ellos).
            let off: number | null = null;
            if (last) {
              const raw = last.midi!;
              const k = classifyRead(raw, target, 2.5);
              const fix = k === 'octDown' ? 12 : k === 'octUp' ? -12 : k === 'twoOctDown' ? 24 : k === 'thirdDown' ? 19.02 : 0;
              off = Math.max(-6, Math.min(6, raw + fix - target));
            }
            setLive({ off, held: Math.min(1, on / COACH_HOLD_S), secs: now() - t0 });
            if (on >= COACH_HOLD_S) {
              reached = true;
              break;
            }
          }
          const fs = frames.current.filter((f) => f.t >= t0);
          // `hop` medio real (judgeStep cuenta lecturas × hop).
          const hop = fs.length > 1 ? Math.max(0.01, (fs[fs.length - 1]!.t - fs[0]!.t) / (fs.length - 1)) : 0.02;
          steps.push({ target, readings: fs.map((f) => f.midi), hop });
          // Dos notas seguidas que no salen: ahí está tu tope (o tu fondo). Una sola puede ser un despiste.
          misses = reached ? 0 : misses + 1;
          if (misses >= 2) break;
        }
      }
      if (cancelled.current) return;
      let filter = buildVoiceFilter(home, steps);
      // 4. Un trozo de la canción con la música.
      const start = song ? busiestStart(line) : null;
      if (song && start !== null) {
        song.seek(start);
        await wait(300);
        song.play();
        const songFrames: SongFrame[] = [];
        const f0 = frames.current.length;
        const end = performance.now() + SONG_PART_S * 1000;
        while (!cancelled.current && performance.now() < end) {
          await wait(200);
          setPhase({ k: 'song', left: Math.ceil((end - performance.now()) / 1000) });
        }
        song.pause();
        // Cada lectura con la nota que tocaba en ese momento (la posición de la canción, con el retraso del micro).
        const pos1 = song.position();
        const ff = frames.current.slice(f0);
        const tEnd = ff[ff.length - 1]?.t ?? 0;
        for (const f of ff) {
          const p = pos1 - (tEnd - f.t) - latency;
          const i = noteAt(line, p);
          songFrames.push({ t: f.t, midi: f.midi, db: f.db, refDb: f.refDb, note: i >= 0 ? line[i]![2] : null });
        }
        filter = learnFromSong(filter, songFrames, mode);
      }
      if (cancelled.current) return;
      // El perfil de siempre (umbral, temblor) con estas mismas lecturas.
      const remap = (fs: CoachFrame[], a: number, b: number) =>
        fs.map((f, i) => ({ t: a + ((b - a) * i) / Math.max(1, fs.length), db: f.db, midi: f.midi }));
      const scaleFrames = steps.flatMap((s) => s.readings.map((m) => ({ t: 0, db: -20, midi: m })));
      const profile: VoiceProfile = {
        ...analyzeVoiceTest([
          ...remap(silence, VOICE_TEST.silence[0], VOICE_TEST.silence[1]),
          ...remap(homeFrames, VOICE_TEST.hold[0], VOICE_TEST.hold[1]),
          ...scaleFrames.map((f, i) => ({ ...f, t: VOICE_TEST.siren[0] + ((VOICE_TEST.siren[1] - VOICE_TEST.siren[0]) * i) / Math.max(1, scaleFrames.length) })),
        ]),
        holdMidi: home,
        low: filter.low,
        high: filter.high,
      };
      onSaved(filter, profile);
      setPhase({ k: 'done', filter });
    } finally {
      stopRef.current?.();
      stopRef.current = null;
    }
  };

  const meter = (
    <div className="coach-meter" aria-hidden>
      <div className="coach-target" />
      {live.off !== null && <div className="coach-dot" style={{ top: `${50 - (live.off / 6) * 45}%` }} />}
      <span className="coach-hint-up">más agudo</span>
      <span className="coach-hint-down">más grave</span>
    </div>
  );
  const progress = (
    <span className="voice-test-bar">
      <i style={{ transform: `scaleX(${live.held})` }} />
    </span>
  );

  return (
    <div className="sing-card voice-coach" role="dialog" aria-label="Tutorial de voz">
      <div className="coach-head">
        <h4>Tutorial de voz</h4>
        <button type="button" className="btn ghost small" onClick={onClose}>
          {phase.k === 'done' ? 'Cerrar' : 'Cancelar'}
        </button>
      </div>
      {phase.k === 'intro' && (
        <>
          <p>
            Unos 2 minutos. Vas a cantar <b>escalas guiadas</b> (suena una nota y la sostienes) hasta tu nota más aguda y tu
            nota más grave, y luego <b>un trozo de esta canción</b> con la música. Con eso el karaoke aprende tu registro, cómo
            lee el micro tu voz y cuánto se cuela la canción, y filtra todo lo que no eres tú.
          </p>
          <div className="sing-field">
            <span className="sing-label">Ahora oigo la canción por</span>
            <div className="seg">
              <button type="button" className={mode === 'speakers' ? 'active' : ''} onClick={() => onMode('speakers')}>
                Altavoces
              </button>
              <button type="button" className={mode === 'headphones' ? 'active' : ''} onClick={() => onMode('headphones')}>
                Auriculares
              </button>
            </div>
            <span className="sing-hint">Se guarda un ajuste para cada caso: si cambias, repite el tutorial con la otra opción.</span>
          </div>
          <button type="button" className="btn" onClick={() => void run()}>
            Empezar
          </button>
        </>
      )}
      {phase.k === 'silence' && <b className="coach-say">Silencio un momento…</b>}
      {phase.k === 'home' && (
        <>
          <b className="coach-say">Canta «aaa» en una nota cómoda y sostenla</b>
          {progress}
        </>
      )}
      {phase.k === 'scale' && (
        <>
          <span className="sing-hint">
            {phase.dir === 1 ? 'Subiendo' : 'Bajando'} · nota {phase.n}
          </span>
          <b className="coach-say">
            {phase.tone ? 'Escucha…' : 'Ahora tú: '} «{midiNameEs(phase.target)}» ♪
          </b>
          {meter}
          {!phase.tone && progress}
          <button type="button" className="btn ghost small" onClick={() => (giveUp.current = true)}>
            {phase.dir === 1 ? 'No llego más alto' : 'No llego más grave'}
          </button>
        </>
      )}
      {phase.k === 'song' && (
        <>
          <b className="coach-say">Canta con la canción, como lo harías normalmente</b>
          <span className="sing-hint">Quedan {phase.left} s</span>
        </>
      )}
      {phase.k === 'done' && (
        <>
          <b className="coach-say">¡Listo! El karaoke ya conoce tu voz</b>
          <p className="sing-hint">
            Registro <b>{midiNameEs(phase.filter.low)}–{midiNameEs(phase.filter.high)}</b>
            {phase.filter.songOctave !== null && phase.filter.songOctave !== 0 && (
              <> · cantas {Math.abs(phase.filter.songOctave) === 1 ? 'una octava' : `${Math.abs(phase.filter.songOctave)} octavas`} {phase.filter.songOctave < 0 ? 'por debajo' : 'por encima'} de la canción</>
            )}
            {phase.filter.errors.octDown + phase.filter.errors.octUp + phase.filter.errors.twoOctDown + phase.filter.errors.thirdDown > 0.05 && (
              <> · el micro a veces lee tu voz en otra octava: ya se corrige</>
            )}
            {phase.filter.bleed[mode] && (
              <>
                {' '}
                · tu voz se oye {Math.round(phase.filter.bleed[mode]!.voiceOverDb - phase.filter.bleed[mode]!.couplingDb)} dB por encima de la canción colada
              </>
            )}
            .
          </p>
          {song && !phase.filter.bleed[mode] && <p className="sing-hint sing-hint-warn">No pude medir bien la canción colada (¿se oía la música?). El resto quedó guardado.</p>}
        </>
      )}
      {phase.k === 'error' && (
        <>
          <p className="sing-hint sing-hint-warn">{phase.msg}</p>
          <button type="button" className="btn small" onClick={() => setPhase({ k: 'intro' })}>
            Volver a empezar
          </button>
        </>
      )}
    </div>
  );
}
