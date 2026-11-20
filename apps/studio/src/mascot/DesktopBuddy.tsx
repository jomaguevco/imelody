/**
 * Dyli en el escritorio: vive en una ventanita transparente y siempre encima (apps/desktop/buddy.cjs), así te
 * acompaña aunque estés en YouTube, Spotify, FL Studio o el navegador. Lo que hace, siempre con la música:
 *
 *  - «¿Qué suena?»: escucha el sonido del PC y te dice el tono, el acorde de ahora (con su diagrama para tu
 *    instrumento), el tempo, los acordes para acompañar y dónde poner la cejilla. Y lleva la canción a iMelody
 *    (el enlace copiado de YouTube o una grabación de lo que suena) para sacar acordes, letra y partituras.
 *  - Grabar una idea (también con Ctrl+Alt+R desde cualquier programa): audio + notas + acordes, a iMelody o
 *    a FL Studio en MIDI.
 *  - Afinar, y avisar si tu interfaz satura.
 *  - Metrónomo, que puede subir el tempo poco a poco (entrenador de velocidad).
 *  - Práctica: racha de días, minutos de la semana, recordatorio y un juego de oído (intervalos y acordes).
 *
 * Reposa solo (sin halo, y si lo dejas un rato se duerme). Un clic despliega sus opciones en media luna; al
 * pasar el ratón, cada una dice qué hace. Se arrastra cogiéndolo. Las zonas vacías dejan pasar los clics.
 */
import { type DyliSkin, DYLI_SKINS, getDyliSkin, onDyliSkin, setDyliSkin } from './skin';
import { afterStartup } from '../startup';
import { dropsState, setDrops } from './drops';
import { SOUND_PACKS, type SoundPackId, getSoundPack, onSoundPack, setSoundPack } from './soundPack';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DrumDetector, TUNINGS, analyzeFrame, fromMidi, keyFromChroma, noteToString, parseChordSymbol, recommendedFrameSize, takeToMidiSafe, type FrameAnalysis, type ListenInstrument } from './desk/deps';
import { SmoothPos } from '../components/SmoothBar';
import { InstrumentChord, diagramKindOf } from '../components/InstrumentChord';
import { useInstrumentInput } from '../useInstrumentInput';
import { type SongResult, type SongSource, identifySong } from './desk/songId';
import { appContext, runDyliCommand, type VideoTabId } from './dyliCommands';
import { pickWorkingAudioInput } from '@imelody/audio';
import { Mascot } from './Mascot';
import { setSoundMuted, soundMuted } from './sounds';
import { type MascotState, mascot } from './store';
import { EarGame } from './desk/EarGame';
import { dayKey, practiceStats, trackPractice } from './desk/practice';
import { useIdeaRecorder } from './desk/useIdeaRecorder';
import { useAssistant } from './desk/useAssistant';
import { TalkCard } from './desk/TalkCard';
import { storeWakeEnabled, useWakeWord, wakeChime, wakeEnabledStored } from './desk/useWakeWord';
import { playNotes } from './desk/synth';
import { dragDyli, releaseDyli, summonDyli, useDrift, winMotion } from './desk/useDrift';
import { DyliProps, useActivities } from './desk/activities';
import { captureSystemAudio } from '../pcAudio';

type Mode = 'talk' | 'hear' | 'tune' | 'metro' | 'record' | 'practice' | 'skin';

interface BuddyBridge {
  close(): void;
  openApp(tab?: string): void;
  interactive(on: boolean): void;
  move(dx: number, dy: number): void;
  clipboardUrl?(): Promise<string | null>;
  onHotkey?(fn: (what: string) => void): () => void;
}
interface DeskBridge {
  buddy?: BuddyBridge;
  saveMidi?(bytes: Uint8Array, name: string): Promise<{ ok: boolean; path?: string; message?: string }>;
  saveRecording?(bytes: Uint8Array, name: string): Promise<{ ok: boolean; path?: string; message?: string }>;
  openInFlStudio?(bytes: Uint8Array, name: string): Promise<{ ok: boolean; message: string }>;
  media?: { addUrl(url: string): Promise<unknown>; addRecording?(bytes: Uint8Array, title: string): Promise<unknown> };
}
/** Dónde brota cada opción (px desde el centro de Dyli, y hacia abajo): dos filas de cinco hacia un lado. */
const dropSlot = (i: number, side: 'left' | 'right') => {
  // una sola fila, a la izquierda o a la derecha (18-nov: «que se desplacen a izquierda o derecha, no arriba o abajo»)
  return { x: (side === 'right' ? 1 : -1) * (58 + i * 38), y: -6 };
};
/** Dónde van las utilidades (px desde el centro de Dyli, y abajo): arriba, a los lados del arco de opciones. */
const UTIL_POS = { app: { x: -136, y: -64 }, mute: { x: 136, y: -112 }, close: { x: 136, y: -64 } } as const;
/** 19-nov: ¿hay un asistente en la capa del escritorio que viaja a la app? Ya no (el escritorio es de Cosmo). */
const DESK_LAYER = false as boolean;
const desk = (): DeskBridge | null => (window as unknown as { imelodyDesktop?: DeskBridge }).imelodyDesktop ?? null;
const bridge = (): BuddyBridge | null => desk()?.buddy ?? null;

const LETTERS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const ASCII = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SOLFEGE = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
const keyName = (tonic: number, minor: boolean) => `${SOLFEGE[tonic]} ${minor ? 'menor' : 'mayor'}`;
const chordName = (root: number, minor: boolean) => `${LETTERS[root]}${minor ? 'm' : ''}`;
const DEGREES = (minor: boolean): [number, boolean][] =>
  minor ? [[0, true], [3, false], [5, true], [7, true], [8, false], [10, false]] : [[0, false], [2, true], [4, true], [5, false], [7, false], [9, true]];
/** Los acordes del tono (los que suenan bien para acompañar): I ii iii IV V vi, o i III iv v VI VII. */
const keyChords = (tonic: number, minor: boolean): string[] => DEGREES(minor).map(([d, m]) => chordName((tonic + d) % 12, m));

/**
 * Cejilla para guitarra: el traste (0-7) con el que los acordes del tono se tocan con más formas abiertas
 * (las fáciles: C, D, E, G, A, Am, Dm, Em). Devuelve el traste y el tono «de formas» que tocas.
 */
const OPEN = new Set(['C', 'D', 'E', 'G', 'A', 'Am', 'Dm', 'Em']);
function bestCapo(tonic: number, minor: boolean): { fret: number; shapes: string[]; easy: number } {
  let best = { fret: 0, shapes: keyChords(tonic, minor), easy: -1 };
  for (let fret = 0; fret <= 7; fret++) {
    const t = (tonic - fret + 12) % 12;
    const shapes = DEGREES(minor).map(([d, m]) => `${ASCII[(t + d) % 12]}${m ? 'm' : ''}`);
    const easy = shapes.filter((s) => OPEN.has(s)).length;
    if (easy > best.easy) best = { fret, shapes, easy };
  }
  return best;
}

const TUNING_KEY = 'imelody.tuner.tuning';
const LISTEN_AS: Record<string, ListenInstrument> = { guitar: 'electric', bass: 'bass', ukulele: 'ukulele', charango: 'charango', violin: 'violin', mandolin: 'violin' };
const load = (k: string, d: string) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const save = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* solo esta sesión */
  }
};
const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms / 1000) % 60)).padStart(2, '0')}`;

/* ------------------------------------------------------------------ *
 *  «¿Qué suena?»: análisis del sonido del PC (y grabarlo para iMelody)
 * ------------------------------------------------------------------ */
interface Heard {
  level: number;
  key: { tonic: number; minor: boolean } | null;
  chord: { root: number; minor: boolean } | null;
  bpm: number | null;
}

function usePcSound() {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [heard, setHeard] = useState<Heard>({ level: 0, key: null, chord: null, bpm: null });
  /** Lo último oído (para la herramienta de Dyli, que espera sin depender de los renders). */
  const heardRef = useRef<Heard>({ level: 0, key: null, chord: null, bpm: null });
  const [capturing, setCapturing] = useState(false);
  const live = useRef<{ ctx: AudioContext; stream: MediaStream; tracks: MediaStreamTrack[] } | null>(null);
  const rec = useRef<{ mr: MediaRecorder; parts: Blob[]; t0: number } | null>(null);

  const stop = useCallback(() => {
    if (rec.current) {
      try {
        rec.current.mr.stop();
      } catch {
        /* ya parado */
      }
      rec.current = null;
      setCapturing(false);
    }
    const l = live.current;
    live.current = null;
    if (l) {
      for (const t of l.stream.getTracks()) t.stop();
      void l.ctx.close().catch(() => {});
    }
    setListening(false);
  }, []);

  const [source, setSource] = useState<'pc' | 'mic'>('pc');
  const start = useCallback(async (from: 'pc' | 'mic' = 'pc') => {
    stop();
    setError(null);
    setSource(from);
    try {
      let display: MediaStream;
      if (from === 'mic') {
        // Por el micrófono (alguien tocando, un altavoz en la sala): la entrada elegida en «Escuchar instrumento».
        let deviceId: string | undefined;
        try {
          const label = localStorage.getItem('imelody.listen.device');
          deviceId = (await pickWorkingAudioInput(label)).id;
        } catch {
          /* entrada por defecto */
        }
        display = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      } else {
        // En la app de escritorio, «loopback» = todo lo que suena en el PC (la imagen se descarta al momento).
        display = await captureSystemAudio();
        for (const t of display.getVideoTracks()) t.stop();
      }
      const tracks = display.getAudioTracks();
      if (!tracks.length) throw new Error('no-audio');
      const ctx = new AudioContext();
      const sr = ctx.sampleRate;
      const src = ctx.createMediaStreamSource(new MediaStream(tracks));
      const mono = ctx.createGain();
      mono.channelCount = 1;
      mono.channelCountMode = 'explicit';
      src.connect(mono);
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      mono.connect(proc);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      proc.connect(silent);
      silent.connect(ctx.destination);
      live.current = { ctx, stream: display, tracks };

      const size = recommendedFrameSize(sr);
      const ring = new Float32Array(size);
      const frame = new Float32Array(size);
      let w = 0;
      let sinceFrame = 0;
      const hop = Math.round(sr * 0.1);
      const drums = new DrumDetector();
      // Tono: memoria larga (~40 s), ponderada por volumen. Acorde: memoria corta (~0,6 s).
      const keyAcc = new Array<number>(12).fill(0);
      const chordAcc = new Array<number>(12).fill(0);
      let voiced = 0;
      let level = 0;
      let bpmSeen: number[] = [];
      let lastPaint = 0;
      let key: Heard['key'] = null;
      proc.onaudioprocess = (e) => {
        const data = e.inputBuffer.getChannelData(0);
        const tMs = ctx.currentTime * 1000;
        drums.update(data, sr, tMs);
        for (let i = 0; i < data.length; i++) {
          ring[w] = data[i]!;
          w = (w + 1) % size;
        }
        sinceFrame += data.length;
        if (sinceFrame < hop) return;
        sinceFrame = 0;
        for (let i = 0; i < size; i++) frame[i] = ring[(w + i) % size]!;
        const a: FrameAnalysis = analyzeFrame(frame, sr, { instrument: 'piano' });
        level = level * 0.7 + Math.min(1, a.rms * 8) * 0.3;
        const max = Math.max(...a.chroma);
        if (a.rms > 0.004 && max > 0) {
          voiced++;
          for (let k = 0; k < 12; k++) {
            const c = a.chroma[k]! / max;
            keyAcc[k] = keyAcc[k]! * 0.9975 + c * Math.min(1, a.rms * 20);
            chordAcc[k] = chordAcc[k]! * 0.85 + c * 0.15;
          }
        } else for (let k = 0; k < 12; k++) chordAcc[k] = chordAcc[k]! * 0.85;
        const now = performance.now();
        if (now - lastPaint < 250) return;
        lastPaint = now;
        // Tono a partir de 5 s con música (Krumhansl); se queda con el anterior si el nuevo apenas gana.
        if (voiced > 80) {
          const ranked = keyFromChroma(keyAcc);
          const best = ranked[0]!;
          const cur = key ? ranked.find((r) => r.tonic === key!.tonic && r.minor === key!.minor) : null;
          if (best.score > 0.45 && (!cur || best.score > cur.score + 0.04)) key = { tonic: best.tonic, minor: best.minor };
        }
        // Acorde: la tríada que mejor encaja con lo que suena ahora (y un poco de ventaja si es del tono).
        let chord: Heard['chord'] = null;
        const energy = chordAcc.reduce((s, x) => s + x, 0);
        if (energy > 1.2) {
          const diatonic = key ? new Set(keyChords(key.tonic, key.minor)) : null;
          let bestScore = 0;
          const norm = Math.sqrt(chordAcc.reduce((s, x) => s + x * x, 0)) || 1;
          for (let r = 0; r < 12; r++)
            for (const minor of [false, true]) {
              const sc = (chordAcc[r]! + chordAcc[(r + (minor ? 3 : 4)) % 12]! + chordAcc[(r + 7) % 12]!) / (norm * Math.sqrt(3));
              const bonus = diatonic?.has(chordName(r, minor)) ? 0.04 : 0;
              if (sc + bonus > bestScore) {
                bestScore = sc + bonus;
                chord = { root: r, minor };
              }
            }
          if (bestScore < 0.62) chord = null;
        }
        const t = drums.tempo();
        if (t) bpmSeen = [...bpmSeen.slice(-11), t];
        const bpm = bpmSeen.length >= 3 ? [...bpmSeen].sort((x, y) => x - y)[Math.floor(bpmSeen.length / 2)]! : null;
        const h = { level, key, chord, bpm: bpm ? Math.round(bpm) : null };
        heardRef.current = h;
        setHeard(h);
      };
      setListening(true);
    } catch (e) {
      stop();
      setError(e instanceof Error && e.message === 'no-audio' ? 'No llega el sonido del PC.' : 'No pude escuchar el sonido del PC.');
    }
  }, [stop]);

  /** Grabar lo que suena (para llevarlo a «Vídeos y canciones»). */
  const startCapture = useCallback(() => {
    const l = live.current;
    if (!l || rec.current) return;
    const mr = new MediaRecorder(new MediaStream(l.tracks), { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 192000 });
    const parts: Blob[] = [];
    mr.ondataavailable = (e) => e.data.size && parts.push(e.data);
    mr.start(1000);
    rec.current = { mr, parts, t0: performance.now() };
    setCapturing(true);
  }, []);
  const stopCapture = useCallback(async (): Promise<{ bytes: Uint8Array; ms: number } | null> => {
    const r = rec.current;
    if (!r) return null;
    rec.current = null;
    setCapturing(false);
    await new Promise<void>((res) => {
      r.mr.onstop = () => res();
      r.mr.stop();
    });
    const blob = new Blob(r.parts, { type: 'audio/webm' });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), ms: performance.now() - r.t0 };
  }, []);
  const captureStart = rec.current?.t0 ?? null;

  useEffect(() => () => stop(), [stop]);
  return { listening, error, heard, heardRef, source, start, stop, capturing, captureStart, startCapture, stopCapture };
}

/* ------------------------------------------------------------------ *
 *  Metrónomo (programado en el reloj del audio: no se desfasa), con entrenador de velocidad
 * ------------------------------------------------------------------ */
interface Trainer {
  on: boolean;
  step: number;
  everyBars: number;
  target: number;
}
function useMetronome() {
  const [bpm, setBpmState] = useState(() => Math.max(40, Math.min(220, Number(load('imelody.dyli.bpm', '90')) || 90)));
  const [running, setRunning] = useState(false);
  const [trainer, setTrainer] = useState<Trainer>({ on: false, step: 4, everyBars: 4, target: 140 });
  const bpmRef = useRef(bpm);
  bpmRef.current = bpm;
  const trainerRef = useRef(trainer);
  trainerRef.current = trainer;
  const live = useRef<{ ctx: AudioContext; timer: number; next: number; beat: number } | null>(null);
  const setBpm = useCallback((v: number) => {
    const b = Math.max(40, Math.min(220, Math.round(v)));
    bpmRef.current = b;
    setBpmState(b);
    save('imelody.dyli.bpm', String(b));
  }, []);
  const stop = useCallback(() => {
    const l = live.current;
    live.current = null;
    if (l) {
      window.clearInterval(l.timer);
      void l.ctx.close().catch(() => {});
    }
    setRunning(false);
  }, []);
  const start = useCallback(() => {
    stop();
    const ctx = new AudioContext();
    const l = { ctx, timer: 0, next: ctx.currentTime + 0.08, beat: 0 };
    const click = (at: number, accent: boolean) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = accent ? 1760 : 1180;
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(accent ? 0.5 : 0.32, at + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0008, at + 0.06);
      o.connect(g).connect(ctx.destination);
      o.start(at);
      o.stop(at + 0.07);
      const delay = Math.max(0, (at - ctx.currentTime) * 1000);
      window.setTimeout(() => mascot.beat(accent), delay);
    };
    l.timer = window.setInterval(() => {
      while (l.next < ctx.currentTime + 0.12) {
        const downbeat = l.beat % 4 === 0;
        // Entrenador: al empezar cada bloque de compases, sube el tempo (hasta el objetivo).
        const tr = trainerRef.current;
        if (downbeat && l.beat > 0 && tr.on && (l.beat / 4) % tr.everyBars === 0 && bpmRef.current < tr.target) {
          const nb = Math.min(tr.target, bpmRef.current + tr.step);
          window.setTimeout(() => setBpm(nb), Math.max(0, (l.next - ctx.currentTime) * 1000));
          bpmRef.current = nb;
        }
        click(l.next, downbeat);
        l.beat++;
        l.next += 60 / bpmRef.current;
      }
    }, 25);
    live.current = l;
    setRunning(true);
  }, [stop, setBpm]);
  // Tocar el tempo: la media de los últimos golpes.
  const taps = useRef<number[]>([]);
  const tap = () => {
    const now = performance.now();
    taps.current = [...taps.current.filter((t) => now - t < 2500), now];
    if (taps.current.length >= 3) {
      const d = taps.current.slice(1).map((t, i) => t - taps.current[i]!);
      setBpm(60000 / (d.reduce((s, x) => s + x, 0) / d.length));
    }
  };
  useEffect(() => () => stop(), [stop]);
  return { bpm, setBpm, running, start, stop, tap, trainer, setTrainer };
}

/* ------------------------------------------------------------------ *
 *  Iconos (línea fina, como los del menú)
 * ------------------------------------------------------------------ */
const Svg = ({ d }: { d: string }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const ICONS = {
  talk: 'M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12zM8.5 12h.01M12 12h.01M15.5 12h.01',
  hear: 'M3 14v-2a9 9 0 0 1 18 0v2M3 14a2 2 0 0 1 2-2h1v7H5a2 2 0 0 1-2-2zM21 14a2 2 0 0 0-2-2h-1v7h1a2 2 0 0 0 2-2z',
  record: 'M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  tune: 'M12 3v4M5.6 6.6l2.1 2.1M18.4 6.6l-2.1 2.1M4 14a8 8 0 0 1 16 0M12 14l3-4M4 18h16',
  metro: 'M9 3h6l4 18H5zM12 14l5-8M7.5 15h9',
  practice: 'M12 2c1 3 4 4.5 4 8.5a4 4 0 0 1-8 0c0-1.6.7-2.8 1.6-3.8.2 1.5 1 2.3 1.9 2.6C11 7.5 11.5 4.5 12 2zM6 21h12',
  app: 'M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  close: 'M6 6l12 12M18 6L6 18',
};

/* ------------------------------------------------------------------ */

/**
 * Dyli con todas sus funciones. Dos sitios, nunca a la vez (17-nov, lo eligió el usuario):
 * - `docked`: dentro de la app (abajo del menú lateral), mientras la app está abierta;
 * - sin `docked`: la ventana flotante del escritorio, que solo se abre al cerrar la app.
 */
export function DesktopBuddy({ docked = false }: { docked?: boolean } = {}) {
  /** Menú desplegado (los círculos) y función abierta (su tarjeta). Por defecto: solo Dyli, sin halo. */
  const awake = true;
  const [menu, setMenu] = useState(false);
  // Lo estás arrastrando: la fila de opciones se recoge, pero el panel abierto se queda y le sigue (19-nov).
  const [moving, setMoving] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null);
  const [skin, setSkin] = useState<DyliSkin>(getDyliSkin);
  useEffect(() => onDyliSkin(() => setSkin(getDyliSkin())), []);
  const [pack, setPack] = useState<SoundPackId>(getSoundPack);
  useEffect(() => onSoundPack(() => setPack(getSoundPack())), []);
  const [hover, setHover] = useState<string | null>(null);
  const [menuSide, setMenuSide] = useState<'left' | 'right'>('left');
  // ---- Dyli en la barra de arriba de la app (docked) ----
  const topRef = useRef<HTMLDivElement>(null);
  const topOrbRef = useRef<HTMLDivElement>(null);
  const hereBridge = (window as unknown as { imelodyDesktop?: { buddy?: { onHere?: (fn: (h: boolean) => void) => () => void; reportSlot?: (r: { x: number; y: number; w: number; h: number }) => void } } }).imelodyDesktop?.buddy;
  // 19-nov: Lyra (antes Dyli) vive siempre aquí, en la barra de arriba: el escritorio ahora es de Cosmo (otro programa).
  const [topHere, setTopHere] = useState(true);
  const [yieldLeft, setYieldLeft] = useState(false);
  const [popLeft, setPopLeft] = useState(200);
  useEffect(() => {
    if (!docked || !hereBridge?.onHere || !DESK_LAYER) return undefined;
    return hereBridge.onHere((h) => {
      setTopHere(h);
      winMotion.hidden = !h; // fuera de aquí, el orbe de la barra no pinta (no gasta)
      if (!h) { setMenu(false); setMode(null); }
    });
  }, [docked]);
  useEffect(() => {
    if (!docked) return undefined;
    winMotion.hidden = !topHere;
    // Dónde está su sitio (para que el Dyli del escritorio llegue justo ahí) y si algo lo tapa (se aparta).
    const tick = () => {
      const el = topOrbRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width) hereBridge?.reportSlot?.({ x: r.left, y: r.top, w: r.width, h: r.height });
      setPopLeft(Math.max(12, Math.round(r.left - 8)));
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const covered = !!top && !topRef.current?.contains(top) && !top.closest('.topbar');
      setYieldLeft((y) => (y === covered ? y : covered));
    };
    tick();
    const id = window.setInterval(tick, 400);
    window.addEventListener('resize', tick);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('resize', tick);
    };
  }, [docked, topHere]);
  const [muted, setMuted] = useState(soundMuted);
  const [note, setNote] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const pc = usePcSound();
  const metro = useMetronome();
  // Pasea por el escritorio como una gota (solo en la ventana flotante; quieto con el panel abierto).
  /** Último momento en que le hiciste caso (clic o ratón encima): si pasa un rato sin nada, se duerme. */
  const touched = useRef(performance.now());

  // Lo que dice Dyli (recordatorios, avisos): se redibuja cuando cambia.
  useEffect(() => mascot.subscribe(() => setTick((t) => t + 1)), []);

  // Afinador / instrumento elegido.
  const [tuningId, setTuningId] = useState(() => load(TUNING_KEY, 'guitar'));
  const tuning = TUNINGS.find((t) => t.id === tuningId) ?? TUNINGS[0]!;
  const listenAs = LISTEN_AS[tuning.instrument] ?? 'electric';
  const [reading, setReading] = useState<{ midi: number } | null>(null);
  const smooth = useRef<number | null>(null);
  const seen = useRef(0);
  const input = useInstrumentInput(listenAs, (a) => {
    const now = performance.now();
    const p = a.pitch && a.pitch.clarity > 0.8 ? a.pitch : null;
    const n = p ?? (a.notes.length === 1 ? a.notes[0]! : null);
    if (!n || a.rms < 0.002) {
      if (now - seen.current > 900) {
        smooth.current = null;
        setReading(null);
      }
      return;
    }
    seen.current = now;
    const exact = 69 + 12 * Math.log2(n.frequency / 440);
    const prev = smooth.current;
    smooth.current = prev === null || Math.abs(prev - exact) > 0.6 ? exact : prev * 0.75 + exact * 0.25;
    setReading({ midi: smooth.current });
  });
  const tune = useMemo(() => {
    if (!reading) return null;
    const m = reading.midi;
    let best = 3.5;
    let target: number | null = null;
    for (const s of tuning.strings) if (Math.abs(m - s) < best) [best, target] = [Math.abs(m - s), s];
    const ref = target ?? Math.round(m);
    return { name: LETTERS[((Math.round(m) % 12) + 12) % 12]!, octave: Math.floor(Math.round(m) / 12) - 1, cents: (m - ref) * 100, string: target };
  }, [reading, tuning]);
  const inTune = !!tune && Math.abs(tune.cents) <= 4;
  const wasInTune = useRef(false);
  useEffect(() => {
    if (inTune && !wasInTune.current) mascot.cheer(undefined, 'tuned');
    wasInTune.current = inTune;
  }, [inTune]);

  const idea = useIdeaRecorder(listenAs);

  /** Lo que Claude sabe de lo que pasa ahora (va con cada pregunta). */
  const contextText = () => {
    const parts: string[] = [];
    const now = new Date();
    parts.push(`hora local ${now.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}`);
    parts.push(`instrumento y afinación elegidos: ${tuning.label}`);
    if (pc.listening) {
      parts.push(
        `escuchando el sonido del PC: tono ${pc.heard.key ? keyName(pc.heard.key.tonic, pc.heard.key.minor) : 'aún sin decidir'}, acorde ahora ${pc.heard.chord ? chordName(pc.heard.chord.root, pc.heard.chord.minor) : 'ninguno claro'}, tempo ${pc.heard.bpm ?? 'sin medir'} BPM`,
      );
    }
    if (input.listening) parts.push(tune ? `afinando: suena ${tune.name}${tune.octave} a ${Math.round(tune.cents)} cents${inTune ? ' (afinada)' : ''}` : 'afinador abierto, sin nota');
    parts.push(`metrónomo ${metro.running ? `sonando a ${metro.bpm}` : `parado (${metro.bpm})`} BPM`);
    if (idea.idea) parts.push(`última idea grabada: acordes ${idea.idea.chords.map((c) => c.symbol).join(' ') || 'ninguno'}; notas ${idea.idea.notes.slice(0, 16).map((n) => noteToString(fromMidi(n.midi))).join(' ') || 'ninguna'}`);
    const ps = practiceStats();
    parts.push(`práctica: racha ${ps.streak} días, hoy ${ps.todayMin} min`);
    const app = appContext();
    parts.push(app ? `app iMelody abierta — ${app}` : 'la app iMelody está cerrada');
    return parts.join('; ') + '.';
  };
  /* ---- ¿Qué canción es? (Shazam): escucha el PC y el micro a la vez y enseña portada, título y artista ---- */
  const [song, setSong] = useState<{ r: SongResult; at: number } | null>(null);
  const [songBusy, setSongBusy] = useState(false);
  const [songLevel, setSongLevel] = useState(0);
  const songBusyRef = useRef(false);
  const songLevelRef = useRef(0);
  const findSong = async (source: SongSource = 'auto'): Promise<SongResult> => {
    if (songBusyRef.current) return { ok: false, error: 'ya estoy escuchando' };
    songBusyRef.current = true;
    setSongBusy(true);
    setSong(null);
    try {
      const r = await identifySong(source, (l) => {
        songLevelRef.current = l;
        setSongLevel(l);
      });
      setSong({ r, at: Date.now() });
      // La reconoce: contento; si no, triste.
      mascot.react(r.ok ? 'excited' : 'sad', false);
      return r;
    } finally {
      songBusyRef.current = false;
      setSongBusy(false);
      songLevelRef.current = 0;
      setSongLevel(0);
    }
  };
  // Diagnóstico (solo con «imelody.debug» = 1): reconocer forzando la fuente, para probar el micro y el PC por separado.
  try {
    if (localStorage.getItem('imelody.debug') === '1') (window as unknown as { __findSong?: typeof findSong }).__findSong = findSong;
  } catch {
    /* sin almacenamiento */
  }
  // La tarjeta se va sola: si no la reconoció, a los 10 s; si la reconoció, al minuto (o al cerrarla).
  useEffect(() => {
    if (!song) return undefined;
    const id = window.setTimeout(() => setSong(null), song.r.ok ? 60000 : 10000);
    return () => window.clearTimeout(id);
  }, [song]);
  useEffect(() => {
    // Acaba de salir del huevo: cuenta como actividad (si no, se dormía al instante por el rato sin tocarlo).
    if (awake) {
      touched.current = performance.now();
      return;
    }
    setMenu(false);
    setMode(null);
    setVoiceUi(false);
    if (talkRef.current?.conversing || talkRef.current?.phase !== 'idle') talkRef.current?.endConversation();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awake]);
  // «¿Qué suena?» con tempo detectado: Dyli baila a ese ritmo (pulsos al BPM que oye).
  const heardBpm = pc.listening && pc.heard.bpm ? Math.round(pc.heard.bpm) : 0;
  useEffect(() => {
    if (!heardBpm || heardBpm < 40 || heardBpm > 220) return undefined;
    const id = window.setInterval(() => mascot.beat(false), 60000 / heardBpm);
    return () => window.clearInterval(id);
  }, [heardBpm]);  const FUNCS = ['hear', 'tune', 'metro', 'record', 'practice'] as const;
  const SECTIONS = ['listen', 'explore', 'sheets', 'tabs', 'videos', 'midi', 'progressions', 'melody', 'score', 'song', 'scales', 'instruments', 'circle', 'tuner'];
  const runTool = async (name: string, input: Record<string, unknown>): Promise<string> => {
    if (name === 'set_metronome') {
      const bpm = input.bpm;
      if (typeof bpm !== 'number' || !Number.isInteger(bpm) || bpm < 40 || bpm > 220 || typeof input.start !== 'boolean') throw new Error('bpm (40-220) y start (true/false)');
      metro.setBpm(bpm);
      if (input.start) metro.start();
      else metro.stop();
      return input.start ? `Metrónomo sonando a ${bpm} BPM.` : `Metrónomo parado (tempo ${bpm}).`;
    }
    if (name === 'open_function') {
      const f = input.name;
      if (typeof f !== 'string' || !(FUNCS as readonly string[]).includes(f)) throw new Error('función no válida');
      setMenu(true);
      setMode(f as Mode);
      return `Abierta la función ${f}.`;
    }
    if (name === 'open_app_section') {
      const sec = input.section;
      if (typeof sec !== 'string' || !SECTIONS.includes(sec)) throw new Error('sección no válida');
      bridge()?.openApp(sec);
      return `Abierta la sección ${sec} de iMelody.`;
    }
    if (name === 'analyze_music') {
      const from = input.source;
      if (from !== 'pc' && from !== 'mic') throw new Error('source: pc o mic');
      await pc.start(from);
      const t0 = performance.now();
      // Hasta tener el tono (la red lo decide a los ~8 s de música) o 14 s como mucho.
      while (performance.now() - t0 < 14000 && !pc.heardRef.current.key) await new Promise((r) => window.setTimeout(r, 300));
      const h = pc.heardRef.current;
      if (!h.key && h.level < 0.03) return from === 'pc' ? 'No suena nada en el PC.' : 'El micrófono no oye música.';
      return JSON.stringify({
        tono: h.key ? keyName(h.key.tonic, h.key.minor) : 'aún sin decidir',
        acorde_ahora: h.chord ? chordName(h.chord.root, h.chord.minor) : null,
        tempo_bpm: h.bpm,
        acordes_del_tono: h.key ? keyChords(h.key.tonic, h.key.minor) : [],
        sigue_escuchando: true,
      });
    }
    if (name === 'identify_song') {
      const from = input.source;
      if (from !== 'auto' && from !== 'pc' && from !== 'mic') throw new Error('source: auto, pc o mic');
      const r = await findSong(from);
      return JSON.stringify(
        r.ok
          ? { titulo: r.title, artista: r.artist, album: r.album, año: r.year, genero: r.genre ?? null, escuchada_en: r.from === 'pc' ? 'el PC' : 'el micrófono', portada_en_pantalla: !!r.cover }
          : { no_reconocida: r.error },
      );
    }
    if (name === 'open_video') {
      const query = input.query;
      const tab = input.tab;
      if (typeof query !== 'string' || !query.trim()) throw new Error('query: el título');
      if (typeof tab !== 'string' || !['chords', 'lyrics', 'sing', 'scores', 'stems'].includes(tab)) throw new Error('tab no válida');
      return runDyliCommand({ kind: 'open_video', query, tab: tab as VideoTabId });
    }
    if (name === 'player') {
      const action = input.action;
      const value = typeof input.value === 'number' ? input.value : 0;
      const stem = typeof input.stem === 'string' ? input.stem : 'none';
      if (typeof action !== 'string') throw new Error('action no válida');
      return runDyliCommand({ kind: 'player', action, value, stem });
    }
    if (name === 'play_notes') {
      const midi = input.midi;
      const style = input.style;
      if (!Array.isArray(midi) || !midi.length || midi.length > 16 || !midi.every((m) => Number.isInteger(m) && m >= 21 && m <= 108)) throw new Error('midi: 1-16 notas entre 21 y 108');
      if (style !== 'chord' && style !== 'arpeggio' && style !== 'sequence') throw new Error('style no válido');
      const secs = playNotes(midi as number[], style);
      await new Promise((r) => window.setTimeout(r, Math.min(6000, secs * 1000)));
      return 'Sonó.';
    }
    throw new Error(`Herramienta desconocida: ${name}`);
  };
  const talk = useAssistant(contextText, runTool);
  // 19-nov: Cosmo (el asistente del escritorio) le pide cosas a Lyra: las atiende como si se las dijeras tú.
  const lyraTalkRef = useRef(talk);
  lyraTalkRef.current = talk;
  useEffect(() => {
    if (!docked) return undefined;
    const ly = (window as unknown as { imelodyDesktop?: { lyra?: { onAsk: (fn: (id: string, text: string) => void) => () => void; answer: (id: string, text: string) => void } } }).imelodyDesktop?.lyra;
    if (!ly) return undefined;
    return ly.onAsk((id, text) => {
      void lyraTalkRef.current.ask(`[Te lo pide Cosmo, el asistente del escritorio de tu usuario] ${text}`)
        .then((a) => ly.answer(id, a || 'Hecho.'))
        .catch((e: unknown) => ly.answer(id, `No pude: ${e instanceof Error ? e.message : 'error'}`));
    });
  }, [docked]);
  // Para las pruebas (solo con «imelody.debug» = 1): preguntarle por texto y ver en qué fase está.
  try {
    if (localStorage.getItem('imelody.debug') === '1')
      Object.assign(window as unknown as Record<string, unknown>, {
        __dyliAsk: (q: string) => talk.ask(q),
        __dyliTalk: () => ({ phase: talk.phase, error: talk.error, reply: talk.reply, heard: talk.heard, speaking: mascot.speaking }),
      });
  } catch {
    /* sin almacenamiento */
  }

  // «¡Dyli!»: el micro atento a su nombre (en tu PC). Pausado mientras ya escucha, piensa o habla, o si el micro
  // está en otra cosa (afinar, grabar una idea).
  const [wakeOn, setWakeOnState] = useState(wakeEnabledStored);
  const setWakeOn = (on: boolean) => {
    setWakeOnState(on);
    storeWakeEnabled(on);
  };
  const keysReady = !!talk.status?.anthropic;
  // Llamado por voz (su nombre, mantenerlo pulsado o el atajo): conversación seguida y solo una viñeta con lo
  // que dice. La tarjeta completa queda para cuando entras por «Hablar con Dyli».
  const [voiceUi, setVoiceUi] = useState(false);
  const [bubbleUntil, setBubbleUntil] = useState(0);
  const startVoice = (first: { text?: string; hold?: boolean } = {}) => {
    touched.current = performance.now();
    setVoiceUi(true);
    setBubbleUntil(0);
    void talk.converse(first).finally(() => setBubbleUntil(performance.now() + 6000));
  };
  // La voz la escucha solo el Dyli de la capa del escritorio (siempre abierta): dos oídos a la vez contestarían dos veces.
  const wake = useWakeWord(!docked && wakeOn && keysReady, talk.phase !== 'idle' || talk.conversing || input.listening || idea.recording, (rest) => {
    // Con la app delante, sale a la capa (por encima de todo) para que lo veas.
    summonDyli();
    wakeChime();
    mascot.react('excited', false);
    // «Dyli, pon el metrónomo a 90»: la pregunta ya venía con su nombre.
    const words = rest.split(/\s+/).filter(Boolean).length;
    if (words >= 2) startVoice({ text: rest });
    else window.setTimeout(() => startVoice(), 280);
  });
  // Paseo, reposo sobre la barra de tareas y viaje a la app (solo en la capa del escritorio).
  useDrift(menu || mode !== null, voiceUi || talk.conversing || talk.phase !== 'idle');
  // Vida propia: lee con gafas, canta, toca la guitarra… cuando nadie le pide nada (desk/activities.tsx).
  const activity = useActivities(!docked, menu || mode !== null || voiceUi || talk.conversing || talk.phase !== 'idle', () => mascot.sound('think'));
  // Saludo con su sonido al abrir (después de la pantalla de carga; en la flotante, al aparecer).
  useEffect(() => {
    let off = false;
    void afterStartup().then(() => {
      if (!off) mascot.cheer(undefined, 'happy');
    });
    return () => {
      off = true;
    };
  }, []);
  // La viñeta se va sola unos segundos después de terminar la conversación.
  useEffect(() => {
    if (!bubbleUntil) return undefined;
    const id = window.setTimeout(() => setVoiceUi(false), Math.max(0, bubbleUntil - performance.now()));
    return () => window.clearTimeout(id);
  }, [bubbleUntil]);

  const running = pc.listening || input.listening || metro.running || idea.recording || talk.phase !== 'idle';
  const runningRef = useRef(running);
  runningRef.current = running;
  const menuRef = useRef(menu);
  const menuLater = useRef(false);
  const toggleRef = useRef<() => void>(() => {});
  menuRef.current = menu;
  // Para las pruebas: cuánto lleva sin que le hagas caso y por qué no duerme.
  (window as unknown as { __dyli?: () => unknown }).__dyli = () => ({ idleMs: Math.round(performance.now() - touched.current), menu: menuRef.current, running: runningRef.current, cheerAgo: Math.round(performance.now() - mascot.cheerAt) });

  // Práctica: el metrónomo cuenta (el afinador ya cuenta por su entrada de audio; la grabadora al terminar).
  useEffect(() => trackPractice(() => metroRunning.current), []);
  const metroRunning = useRef(false);
  metroRunning.current = metro.running;

  // ¿Satura la interfaz? (afinando o grabando una idea) → aviso, como mucho cada 12 s.
  const lastClip = useRef(0);
  const peak = idea.recording ? idea.live.peakDb : input.listening ? input.peakDb : -120;
  useEffect(() => {
    if (peak > -1 && performance.now() - lastClip.current > 12000) {
      lastClip.current = performance.now();
      mascot.react('surprise');
      mascot.say('¡Saturas! Baja un poco la ganancia de tu interfaz.', 4500);
    }
  }, [peak]);

  // Recordatorio de práctica: por la tarde, si hoy aún no tocaste (una vez al día).
  useEffect(() => {
    const check = () => {
      const st = practiceStats();
      const today = dayKey();
      if (new Date().getHours() >= 18 && st.todayMin < 2 && load('imelody.dyli.reminded', '') !== today) {
        save('imelody.dyli.reminded', today);
        touched.current = performance.now();
        mascot.sound('pip');
        mascot.say(st.streak > 0 ? `¿Tocamos un rato? Llevas ${st.streak} ${st.streak === 1 ? 'día' : 'días'} seguidos.` : '¿Tocamos un rato hoy?', 9000);
      }
    };
    const id = window.setInterval(check, 60000);
    const first = window.setTimeout(check, 8000);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(first);
    };
  }, []);

  // Elegir una función: abre su tarjeta (o la cierra si ya estaba). Solo una escucha a la vez.
  const choose = (m: Mode) => {
    touched.current = performance.now();
    if (m !== 'talk' && talk.phase !== 'idle') talk.stop();
    if (m !== 'hear' && pc.listening && !pc.capturing) pc.stop();
    if (m !== 'tune' && input.listening) input.stop();
    if (m !== 'metro' && m !== 'practice' && metro.running) metro.stop();
    setNote(null);
    // Al abrir una opción, su «¿sí?» (al cerrarla, nada).
    if (m !== mode) mascot.sound('pip');
    setMode(m === mode ? null : m);
  };
  // Para probar: __dyliMenu() abre/cierra sus opciones.
  (window as unknown as { __dyliMenu?: () => void }).__dyliMenu = () => toggleMenu();
  toggleRef.current = () => toggleMenu();
  /** El lado (izquierda/derecha) con más sitio en la pantalla para la fila de opciones (~420 px), medido desde su cuerpo. */
  const sideWithRoom = (): 'left' | 'right' => {
    const r = document.querySelector('.dyli-desk .dyli-body')?.getBoundingClientRect();
    const cx = r ? r.left + r.width / 2 : window.innerWidth / 2;
    const right = window.innerWidth - cx;
    return right >= 440 || right > cx ? 'right' : 'left';
  };
  const toggleMenu = () => {
    // en el aire (planeando o cayendo) el menú se abre al posarse: sus gotas salían a medio vuelo y se quedaban atrás
    if (!docked && !menuRef.current && (winMotion.falling || winMotion.gliding)) { menuLater.current = true; return; }
    touched.current = performance.now();
    // el lado con más espacio en la pantalla (la fila mide ~420 px)
    if (!docked) {
      setMenuSide(sideWithRoom());
    }
    // Como con Siri: tocar a Dyli mientras te escucha, piensa o habla le corta (y termina la conversación).
    // 18-nov: «cuando habla no lo puedo seleccionar»: tocarle mientras habla le calla y abre sus opciones.
    if (voiceUi && (talk.conversing || talk.phase !== 'idle')) {
      talk.endConversation();
      setVoiceUi(false);
      setMenu(true);
      return;
    }
    setVoiceUi(false);
    setMenu((o) => {
      if (o) {
        setMode(null);
        setHover(null);
      }
      return !o;
    });
  };

  // Atajo global (Ctrl+Alt+R): abre «Grabar idea» y empieza o termina la grabación.
  const ideaRef = useRef(idea);
  ideaRef.current = idea;
  const talkRef = useRef(talk);
  talkRef.current = talk;
  const startVoiceRef = useRef(startVoice);
  startVoiceRef.current = startVoice;
  useEffect(
    () =>
      bridge()?.onHotkey?.((what) => {
        if (what === 'background') {
          // Cerraste la ventana de la app: Dyli sigue aquí, en el escritorio.
          touched.current = performance.now();
          mascot.react('excited', false);
          mascot.say('Sigo aquí contigo. Para salir del todo: icono de la bandeja → Salir.', 7000);
          return;
        }
        if (what === 'talk') {
          if (talkRef.current.conversing) talkRef.current.endConversation();
          else {
            summonDyli();
            wakeChime();
            startVoiceRef.current();
          }
          return;
        }
        if (what !== 'record') return;
        summonDyli();
        touched.current = performance.now();
        setMenu(true);
        setMode('record');
        if (input.listening) input.stop();
        if (ideaRef.current.recording) ideaRef.current.stop();
        else void ideaRef.current.start();
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Al reconocer el tono de lo que suena, lo celebra.
  const keyLabel = pc.heard.key ? keyName(pc.heard.key.tonic, pc.heard.key.minor) : null;
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    if (keyLabel && keyLabel !== lastKey.current) {
      lastKey.current = keyLabel;
      mascot.cheer(undefined, 'happy');
    }
  }, [keyLabel]);

  // El enlace copiado (YouTube…), para llevarlo a iMelody, mientras está abierta «¿Qué suena?».
  const [clipUrl, setClipUrl] = useState<string | null>(null);
  useEffect(() => {
    if (mode !== 'hear') return undefined;
    const read = () => void bridge()?.clipboardUrl?.().then(setClipUrl).catch(() => {});
    read();
    const id = window.setInterval(read, 2000);
    return () => window.clearInterval(id);
  }, [mode]);
  const sendUrl = async () => {
    const url = clipUrl;
    if (!url) return;
    try {
      await desk()?.media?.addUrl(url);
      setNote('Añadido a «Vídeos y canciones»: lo preparo en iMelody.');
      mascot.cheer(undefined, 'done');
      bridge()?.openApp('videos');
    } catch {
      setNote('No pude añadir ese enlace.');
    }
  };
  const finishCapture = async () => {
    const r = await pc.stopCapture();
    if (!r || r.ms < 4000) {
      setNote('La grabación es muy corta.');
      return;
    }
    try {
      const title = `${keyLabel ? `${keyLabel} · ` : ''}Del PC ${new Date().toLocaleString('es', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
      await desk()?.media?.addRecording?.(r.bytes, title);
      setNote('Grabación añadida a «Vídeos y canciones».');
      mascot.cheer(undefined, 'done');
      bridge()?.openApp('videos');
    } catch {
      setNote('No pude guardar la grabación.');
    }
  };

  // Guardar o mandar a FL Studio la idea grabada.
  const ideaMidi = () => {
    const i = idea.idea;
    if (!i) return null;
    const bpm = metro.bpm;
    const beat = (ms: number) => (ms / 60000) * bpm;
    return takeToMidiSafe(
      {
        chords: i.chords.map((c) => ({ midis: c.midis, beat: beat(c.startMs), length: Math.max(0.25, beat(c.endMs - c.startMs)) })),
        notes: i.notes.map((n) => ({ midi: n.midi, beat: beat(n.startMs), length: Math.max(0.125, beat(n.endMs - n.startMs)) })),
      },
      bpm,
    );
  };
  const ideaName = () => `Idea ${new Date().toLocaleString('es', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(/[/:]/g, '-')}`;
  const saveIdea = async () => {
    const i = idea.idea;
    if (!i) return;
    const name = ideaName();
    const d = desk();
    const a = await d?.saveRecording?.(i.wav, name);
    const midi = ideaMidi();
    if (midi && (i.notes.length || i.chords.length)) await d?.saveMidi?.(midi, name);
    setNote(a?.ok ? 'Guardada en Documentos › iMelody (audio y MIDI).' : a?.message ?? 'No pude guardarla.');
    if (a?.ok) mascot.cheer(undefined, 'done');
  };
  const ideaToFl = async () => {
    const midi = ideaMidi();
    if (!midi) return;
    const r = await desk()?.openInFlStudio?.(midi, ideaName());
    setNote(r?.message ?? 'No pude abrir FL Studio.');
  };

  const getState = (): MascotState => {
    // El halo solo con el menú abierto o mientras hace algo.
    const halo = menu || running ? 1 : 0;
    if (talk.phase === 'listening') return { mood: 'listening', lean: 0, level: talk.level, halo };
    if (talk.phase === 'transcribing' || talk.phase === 'thinking') return { mood: 'thinking', lean: 0, level: 0, halo };
    if (talk.phase === 'speaking') return { mood: 'happy', lean: 0, level: 0, halo };
    if (idea.recording) return { mood: 'listening', lean: 0, level: Math.max(0, Math.min(1, (idea.live.peakDb + 60) / 60)), halo };
    if (input.listening) {
      const lvl = Math.max(0, Math.min(1, (input.peakDb + 60) / 60));
      if (!tune) return { mood: 'listening', lean: 0, level: lvl * 0.5, halo };
      if (inTune) return { mood: 'tuned', lean: 0, level: lvl, halo };
      return { mood: tune.cents > 0 ? 'sharp' : 'flat', lean: Math.max(-1, Math.min(1, tune.cents / 40)), level: lvl, halo };
    }
    if (pc.listening) return { mood: 'listening', lean: 0, level: pc.heard.level, halo };
    if (songBusyRef.current) return { mood: 'listening', lean: 0, level: songLevelRef.current, halo };
    const now = performance.now();
    if (now - mascot.cheerAt < 1800) return { mood: 'happy', lean: 0, level: 0, halo };
    // Reposando (sin menú ni nada en marcha) un rato: se duerme.
    if (!docked && !menu && !running && now - touched.current > 20000) return { mood: 'sleep', lean: 0, level: 0, halo: 0 };
    return { mood: 'idle', lean: 0, level: 0, halo };
  };

  // Los clics atraviesan la ventana salvo sobre Dyli, sus círculos o su tarjeta.
  const hitRef = useRef(false);
  const drag = useRef<{ x: number; y: number; moved: number; id: number; el: HTMLElement } | null>(null);
  useEffect(() => {
    // Dentro de la app no hay ventana que atravesar.
    if (docked) return undefined;
    const b = bridge();
    const onMove = (e: MouseEvent) => {
      const hit = !winMotion.hidden && (!!drag.current || !!(e.target as Element | null)?.closest?.('[data-hit]'));
      if (hit !== hitRef.current) {
        hitRef.current = hit;
        b?.interactive(hit);
      }
    };
    const onLeave = () => {
      if (drag.current) return;
      hitRef.current = false;
      b?.interactive(false);
    };
    window.addEventListener('mousemove', onMove);
    document.addEventListener('mouseleave', onLeave);
    return () => {
      window.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseleave', onLeave);
    };
  }, []);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    // El puntero solo se «agarra» cuando de verdad empiezas a arrastrar: si se agarrara al pulsar, el clic se
    // iría a esta caja y no a Dyli (y no se abriría su menú).
    drag.current = { x: e.screenX, y: e.screenY, moved: 0, id: e.pointerId, el: e.currentTarget as HTMLElement };
    // Mantener pulsado (0,4 s sin moverlo): suena su aviso y te escucha hasta que sueltas.
    window.clearTimeout(holdTimer.current);
    if (keysReady)
      holdTimer.current = window.setTimeout(() => {
        const d = drag.current;
        if (!d || d.moved > 4) return;
        holding.current = true;
        try {
          d.el.setPointerCapture(d.id);
        } catch {
          /* sin captura */
        }
        wakeChime();
        startVoice({ hold: true });
      }, 400);
  };
  const shake = useRef<{ t: number; d: number }[]>([]);
  const angryAt = useRef(0);
  const holdTimer = useRef(0);
  const holding = useRef(false);
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.screenX - d.x;
    const dy = e.screenY - d.y;
    if (!dx && !dy) return;
    d.moved += Math.abs(dx) + Math.abs(dy);
    // Sacudirlo (arrastrarlo muy deprisa de un lado a otro) le enoja: más de 1500 px en menos de 0,7 s.
    const tNow = performance.now();
    shake.current = shake.current.filter((q) => tNow - q.t < 700);
    shake.current.push({ t: tNow, d: Math.abs(dx) + Math.abs(dy) });
    if (shake.current.reduce((acc, q) => acc + q.d, 0) > 1500 && tNow - angryAt.current > 4000) {
      angryAt.current = tNow;
      shake.current = [];
      // agitarlo demasiado le marea (18-nov)
      mascot.react('dizzy');
    }
    d.x = e.screenX;
    d.y = e.screenY;
    if (d.moved > 4 && !holding.current) {
      window.clearTimeout(holdTimer.current);
      // al moverlo, sus opciones se recogen (solo se abren con él quieto)
      // (si hay un panel abierto, el panel se queda y le sigue; solo se recoge la fila)
      if (menuRef.current && !mode) { setMenu(false); setHover(null); }
      if (!docked && !moving) { setMoving(true); setHover(null); }
      if (!d.el.hasPointerCapture(d.id)) d.el.setPointerCapture(d.id);
      if (docked) return;
      dragDyli(dx, dy);
    }
  };
  const dragged = useRef(false);
  const onPointerUp = () => {
    window.clearTimeout(holdTimer.current);
    if (!docked) releaseDyli();
    if (moving) { setMoving(false); setMenuSide(sideWithRoom()); }
    // Al soltar tras mantenerlo pulsado: termina de escucharte (y no cuenta como clic).
    dragged.current = (drag.current?.moved ?? 0) > 4 || holding.current;
    if (holding.current) {
      holding.current = false;
      talk.finishListening();
    }
    drag.current = null;
  };
  const onClickCapture = (e: React.MouseEvent) => {
    // Si lo estabas arrastrando, no cuenta como clic.
    if (dragged.current) {
      e.stopPropagation();
      dragged.current = false;
    }
  };

  const toggleMute = () => {
    setSoundMuted(!muted);
    setMuted(!muted);
  };

  const OPTIONS: { id: string; icon: string; label: string; desc: string; on?: boolean; act: () => void }[] = [
    { id: 'talk', icon: ICONS.talk, label: 'Hablar con Lyra', desc: 'Pregúntame de música (Ctrl+Alt+D)', on: mode === 'talk' || talk.phase !== 'idle', act: () => choose('talk') },
    { id: 'hear', icon: ICONS.hear, label: '¿Qué suena?', desc: 'Tono, acordes y tempo de lo que suena', on: mode === 'hear' || pc.listening, act: () => choose('hear') },
    { id: 'record', icon: ICONS.record, label: 'Grabar idea', desc: 'Graba un riff o melodía (Ctrl+Alt+R)', on: mode === 'record' || idea.recording, act: () => choose('record') },
    { id: 'tune', icon: ICONS.tune, label: 'Afinar', desc: tuning.label, on: mode === 'tune' || input.listening, act: () => choose('tune') },
    { id: 'metro', icon: ICONS.metro, label: 'Metrónomo', desc: 'Marco el pulso y puedo subirlo poco a poco', on: mode === 'metro' || metro.running, act: () => choose('metro') },
    { id: 'practice', icon: ICONS.practice, label: 'Práctica', desc: 'Tu racha y juegos de oído', on: mode === 'practice', act: () => choose('practice') },
    { id: 'skin', icon: 'M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z', label: 'Personalizar a Lyra', desc: 'Su color y sus sonidos (perla, piano, cuerdas…)', on: mode === 'skin', act: () => choose('skin') },
    ...(docked ? [] : [{ id: 'app', icon: ICONS.app, label: 'Abrir iMelody', desc: 'Trae la app al frente', act: () => bridge()?.openApp() }]),
    {
      id: 'mute',
      icon: muted ? 'M11 5L6 9H3v6h3l5 4zM22 9l-6 6M16 9l6 6' : 'M11 5L6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7',
      label: muted ? 'Activar mis sonidos' : 'Silenciarme',
      desc: muted ? 'Vuelvo a sonar' : 'Me quedo en silencio',
      act: toggleMute,
    },
    ...(docked ? [] : [{ id: 'close', icon: ICONS.close, label: 'Guardar a Lyra', desc: 'Vuelvo desde la app o la bandeja', act: () => bridge()?.close() }]),
  ];
  const tip = hover ? OPTIONS.find((o) => o.id === hover) : null;
  /* 18-nov («muy pegadas»): en el arco solo las funciones; abrir la app, silenciar y guardar van aparte, pequeñas, en
     las esquinas de abajo (10 círculos en media luna se tocaban). */
  const UTIL_IDS = ['app', 'mute', 'close'];
  const mainOptions = OPTIONS.filter((o) => !UTIL_IDS.includes(o.id));
  const utilOptions = OPTIONS.filter((o) => UTIL_IDS.includes(o.id));
  /* 19-nov («gotas que brotan de él»): en el escritorio las opciones son gotas del mismo agua de Dyli, pintadas por el
     orbe en su lienzo (drops.ts). Aquí solo se dice dónde va cada una (px desde el centro de Dyli, y hacia abajo) y
     los botones son transparentes (solo el icono, que aparece cuando llega su gota). Medidas = las del CSS
     html.dyli-window: radio del arco 112, media luna de 156°, gotas de 17 px; utilidades en las esquinas. */
  const dropKey = !docked ? `${menu && awake && !moving}|${hover ?? ''}|${menuSide}|${OPTIONS.map((o) => (o.on ? 1 : 0)).join('')}|${OPTIONS.length}` : '';
  useEffect(() => {
    // (18-nov: el menú del escritorio ya no son gotas pintadas por el orbe sino una fila de burbujas)
    if (docked) return;
    // 18-nov (3.ª): gotas de su líquido en dos filas de cinco, hacia el lado con más espacio (como en la app)
    setDrops(
      OPTIONS.map((_, i) => ({ ...dropSlot(i, menuSide), r: 17 })),
      menu && awake && !moving,
      hover ? OPTIONS.findIndex((o) => o.id === hover) : -1,
      OPTIONS.flatMap((o, i) => (o.on ? [i] : [])),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropKey]);
  useEffect(() => () => setDrops([], false), []);
  // Los iconos del menú van montados en sus gotas (18-nov: «los iconos se quedan estáticos y no parece que formaran
  // parte del fluido»): cada fotograma se copian la posición, el tamaño, el vaivén y la opacidad que pinta el orbe.
  useEffect(() => {
    if (docked) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (menuLater.current && !winMotion.falling && !winMotion.gliding && !winMotion.dragging) { menuLater.current = false; toggleRef.current(); }
      // los botones siguen a las gotas, que se quedan fijas en la pantalla aunque Dyli se acomode
      const rm = document.querySelector<HTMLElement>('.dyli-rowmenu');
      if (rm) rm.style.translate = `${dropsState.shift.x.toFixed(1)}px ${dropsState.shift.y.toFixed(1)}px`;
      const els = document.querySelectorAll<HTMLElement>('.dyli-rowmenu .dyli-rbtn svg');
      els.forEach((el, i) => {
        const lv = dropsState.live[i];
        if (!lv) return;
        el.style.translate = `${lv.dx.toFixed(1)}px ${lv.dy.toFixed(1)}px`;
        el.style.scale = lv.s.toFixed(3);
        el.style.rotate = `${lv.rot.toFixed(1)}deg`;
        el.style.opacity = lv.o.toFixed(2);
      });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [docked]);

  // Lo que dice Dyli (bocadillo), con el menú cerrado.
  const flash = mascot.flash && mascot.flash.until > performance.now() ? mascot.flash.text : null;

  const h = pc.heard;
  const kind = diagramKindOf(listenAs);
  const nowChord = h.chord ? parseChordSymbol(`${ASCII[h.chord.root]}${h.chord.minor ? 'm' : ''}`) : null;
  const capo = h.key && tuning.instrument === 'guitar' ? bestCapo(h.key.tonic, h.key.minor) : null;
  const stats = mode === 'practice' ? practiceStats() : null;
  const maxWeek = stats ? Math.max(10, ...stats.week.map((d) => d.min)) : 10;

  // ¿Qué canción es?: la tarjeta (portada, título, artista) justo encima de Dyli o de su menú.
  const songCard =
    songBusy || song ? (
      <div className={`dyli-song ${songBusy ? 'busy' : song?.r.ok ? 'ok' : 'miss'}`} data-hit aria-live="polite">
          {songBusy ? (
            <span className="dyli-voice-listen">
              Escuchando la canción
              <i style={{ transform: `scaleY(${0.3 + songLevel * 1.4})` }} />
              <i style={{ transform: `scaleY(${0.3 + songLevel * 1.9})` }} />
              <i style={{ transform: `scaleY(${0.3 + songLevel * 1.2})` }} />
            </span>
          ) : song?.r.ok ? (
            <>
              {song.r.cover ? <img className="dyli-song-cover" src={song.r.cover} alt={`Portada de ${song.r.title}`} /> : <div className="dyli-song-cover none">♪</div>}
              <div className="dyli-song-text">
                <b>{song.r.title}</b>
                <span>{song.r.artist}</span>
                {(song.r.album || song.r.year) && <small>{[song.r.album, song.r.year].filter(Boolean).join(' · ')}</small>}
              </div>
            </>
          ) : (
            <span className="dyli-song-text">
              <b>No la reconozco</b>
              <small>{song?.r.ok === false ? song.r.error : ''} · Sube el volumen o acerca el micro.</small>
            </span>
          )}
          {!songBusy && (
            <button className="dyli-song-close" onClick={() => setSong(null)} aria-label="Cerrar" title="Cerrar">
              ×
            </button>
          )}
        </div>
    ) : null;

  const floatUi = !menu && (voiceUi || songCard) ? (
        <div className="dyli-float">
          {songCard}
          {voiceUi && (
        <div className={`dyli-voice selectable ${talk.phase}`} data-hit aria-live="polite">
          {talk.phase === 'listening' ? (
            <span className="dyli-voice-listen">
              Te escucho
              <i style={{ transform: `scaleY(${0.3 + talk.level * 1.4})` }} />
              <i style={{ transform: `scaleY(${0.3 + talk.level * 1.9})` }} />
              <i style={{ transform: `scaleY(${0.3 + talk.level * 1.2})` }} />
            </span>
          ) : talk.phase === 'transcribing' || (talk.phase === 'thinking' && !talk.reply) ? (
            <span className="dyli-voice-dots"><i /><i /><i /></span>
          ) : talk.error ? (
            <span>{talk.error}</span>
          ) : (
            <span>{talk.reply.length > 280 ? '…' + talk.reply.slice(-280) : talk.reply || '…'}</span>
          )}
        </div>
          )}
        </div>
      ) : null;
  const bubble = menu && mode ? (
        <div className="dyli-bubble" data-hit>
          {mode === 'talk' && (
            <>
              <p className="dyli-title">Hablar con Lyra</p>
              <TalkCard a={talk} wake={{ on: wakeOn, set: setWakeOn, listening: wake.listening }} />
            </>
          )}
          {mode === 'hear' && (
            <>
              <p className="dyli-title">¿Qué suena?</p>
              <div className="dyli-actions">
                <button className="dyli-btn" onClick={() => void findSong('auto')} disabled={songBusy} title="Escucha el PC y el micrófono a la vez y te dice el título, el artista y la portada">
                  {songBusy ? 'Escuchando…' : '¿Qué canción es?'}
                </button>
              </div>
              {!pc.listening ? (
                <>
                  <p className="dyli-hint">Pon música en cualquier programa y te digo su tono, cómo tocar sus acordes y dónde poner la cejilla.</p>
                  <div className="dyli-actions">
                    <button className="dyli-btn" onClick={() => void pc.start('pc')}>Escuchar el PC</button>
                    <button className="dyli-btn ghost" onClick={() => void pc.start('mic')}>Por el micrófono</button>
                  </div>
                  {pc.error && <p className="dyli-warn">{pc.error}</p>}
                </>
              ) : (
                <>
                  <div className="dyli-big">
                    <span>{keyLabel ?? (h.level > 0.05 ? 'Escuchando…' : 'Esperando música')}</span>
                    {h.bpm && <small>{h.bpm} BPM</small>}
                  </div>
                  <div className="dyli-hear-now">
                    <div className="dyli-now">
                      Ahora: <b>{h.chord ? chordName(h.chord.root, h.chord.minor) : '—'}</b>
                    </div>
                    {nowChord && kind && (
                      <div className="dyli-diagram">
                        <InstrumentChord chord={nowChord} kind={kind} compact />
                      </div>
                    )}
                  </div>
                  {h.key && (
                    <div className="dyli-chips" title="Acordes del tono: suenan bien para acompañar">
                      {keyChords(h.key.tonic, h.key.minor).map((c) => (
                        <span key={c} className={h.chord && chordName(h.chord.root, h.chord.minor) === c ? 'on' : ''}>{c}</span>
                      ))}
                    </div>
                  )}
                  {capo && capo.fret > 0 && (
                    <p className="dyli-hint">
                      Más fácil con <b>cejilla en el traste {capo.fret}</b>: tócala con las formas {capo.shapes.slice(0, 4).join(', ')}…
                    </p>
                  )}
                  <div className="dyli-actions">
                    {clipUrl ? (
                      <button className="dyli-btn" onClick={() => void sendUrl()} title={`Enlace copiado: ${clipUrl}`}>Llevar el enlace a iMelody</button>
                    ) : pc.capturing ? (
                      <button className="dyli-btn rec" onClick={() => void finishCapture()}>■ Llevar a iMelody</button>
                    ) : (
                      <button className="dyli-btn" onClick={pc.startCapture} title="Graba lo que suena y lo prepara en «Vídeos y canciones» (acordes, letra, partituras)">● Grabar para iMelody</button>
                    )}
                    <button className="dyli-btn ghost narrow" onClick={pc.stop}>Parar</button>
                  </div>
                </>
              )}
            </>
          )}
          {mode === 'record' && (
            <>
              <p className="dyli-title">Grabar una idea <small>Ctrl+Alt+R</small></p>
              {idea.recording ? (
                <>
                  <div className="dyli-rec-live">
                    <span className="dyli-rec-dot" />
                    <b>{clock(idea.elapsed)}</b>
                    <span>{idea.live.chord ?? (idea.live.note !== null ? noteToString(fromMidi(idea.live.note)) : '…')}</span>
                  </div>
                  <button className="dyli-btn rec" onClick={idea.stop}>■ Parar</button>
                </>
              ) : idea.idea ? (
                <>
                  <p className="dyli-hint">
                    {clock(idea.idea.durationMs)} · {idea.idea.notes.length} notas{idea.idea.chords.length ? ` · ${idea.idea.chords.length} acordes` : ''}
                  </p>
                  {idea.idea.chords.length > 0 && <div className="dyli-seq">{idea.idea.chords.slice(0, 10).map((c) => c.symbol).join(' → ')}</div>}
                  {idea.idea.notes.length > 0 && <div className="dyli-seq soft">{idea.idea.notes.slice(0, 16).map((n) => noteToString(fromMidi(n.midi))).join(' ')}{idea.idea.notes.length > 16 ? ' …' : ''}</div>}
                  <div className="dyli-actions">
                    <button className="dyli-btn" onClick={() => void saveIdea()}>Guardar</button>
                    <button className="dyli-btn ghost" onClick={() => void ideaToFl()} disabled={!idea.idea.notes.length && !idea.idea.chords.length}>A FL Studio</button>
                  </div>
                  <button className="dyli-link" onClick={() => void idea.start()}>Grabar otra</button>
                </>
              ) : (
                <>
                  <p className="dyli-hint">¿Se te ocurrió algo? Tócalo o cántalo: lo grabo y te digo sus notas y acordes. Desde cualquier programa: Ctrl+Alt+R.</p>
                  <button className="dyli-btn rec" onClick={() => void idea.start()}>● Grabar</button>
                </>
              )}
              {idea.error && <p className="dyli-warn">{idea.error}</p>}
            </>
          )}
          {mode === 'tune' && (
            <>
              <p className="dyli-title">
                Afinar
                <select
                  value={tuning.id}
                  onChange={(e) => {
                    setTuningId(e.target.value);
                    save(TUNING_KEY, e.target.value);
                  }}
                >
                  {TUNINGS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </p>
              {!input.listening ? (
                <>
                  <p className="dyli-hint">Toca una cuerda al aire: te digo si subirla o bajarla.</p>
                  <button className="dyli-btn" onClick={() => void input.start()}>Empezar</button>
                  {input.error && <p className="dyli-warn">{input.error}</p>}
                </>
              ) : (
                <>
                  <div className={`dyli-note ${inTune ? 'ok' : ''}`}>{tune ? <>{tune.name}<small>{tune.octave}</small></> : '—'}</div>
                  <div className={`dyli-meter ${inTune ? 'ok' : ''}`}>
                    <i className="dyli-zone" />
                    {tune && <SmoothPos className="dyli-needle" value={(50 + Math.max(-50, Math.min(50, tune.cents))) / 100} />}
                  </div>
                  <p className="dyli-advice">
                    {!tune ? 'Toca una cuerda' : inTune ? '¡Afinada!' : tune.cents < 0 ? `Súbela ${Math.round(-tune.cents)} cents` : `Bájala ${Math.round(tune.cents)} cents`}
                  </p>
                  <button className="dyli-btn ghost" onClick={input.stop}>Parar</button>
                </>
              )}
            </>
          )}
          {mode === 'metro' && (
            <>
              <p className="dyli-title">Metrónomo</p>
              <div className="dyli-bpm">
                <button onClick={() => metro.setBpm(metro.bpm - 1)} aria-label="Más lento">−</button>
                <span>{metro.bpm}<small>BPM</small></span>
                <button onClick={() => metro.setBpm(metro.bpm + 1)} aria-label="Más rápido">+</button>
              </div>
              <input type="range" min={40} max={220} value={metro.bpm} onChange={(e) => metro.setBpm(Number(e.target.value))} aria-label="Tempo" />
              <label className="dyli-check">
                <input type="checkbox" checked={metro.trainer.on} onChange={(e) => metro.setTrainer({ ...metro.trainer, on: e.target.checked })} />
                Subir
                <select value={metro.trainer.step} onChange={(e) => metro.setTrainer({ ...metro.trainer, step: Number(e.target.value) })}>
                  {[2, 4, 5, 10].map((v) => <option key={v} value={v}>+{v}</option>)}
                </select>
                cada
                <select value={metro.trainer.everyBars} onChange={(e) => metro.setTrainer({ ...metro.trainer, everyBars: Number(e.target.value) })}>
                  {[2, 4, 8].map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
                compases hasta
                <select value={metro.trainer.target} onChange={(e) => metro.setTrainer({ ...metro.trainer, target: Number(e.target.value) })}>
                  {[100, 120, 140, 160, 180, 200].map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
              <div className="dyli-actions">
                <button className="dyli-btn" onClick={metro.running ? metro.stop : metro.start}>{metro.running ? 'Parar' : 'Empezar'}</button>
                <button className="dyli-btn ghost" onClick={metro.tap} title="Pulsa al ritmo varias veces">Marcar el tempo</button>
              </div>
            </>
          )}
          {mode === 'skin' && (
            <>
              <p className="dyli-title">Personalizar a Lyra</p>
              <p className="dyli-sub">Color</p>
              <div className="dyli-skins" role="radiogroup" aria-label="Color de Lyra">
                {DYLI_SKINS.map((k) => (
                  <button
                    key={k.id}
                    role="radio"
                    aria-checked={skin === k.id}
                    className={`dyli-skin ${skin === k.id ? 'on' : ''}`}
                    title={k.hint}
                    onClick={() => {
                      setDyliSkin(k.id);
                      setSkin(k.id);
                      // Que se oiga su instrumento al elegirlo.
                      window.setTimeout(() => {
                        mascot.say('¡Este es mi color ahora!');
                      }, 60);
                    }}
                  >
                    <Mascot size={78} skin={k.id} getState={() => ({ mood: skin === k.id ? 'happy' : 'idle', lean: 0, level: 0 })} beats={false} calm />
                    <b>{k.label}</b>
                    <small>{k.tone}</small>
                  </button>
                ))}
              </div>
              <p className="dyli-sub">Sonidos</p>
              <div className="dyli-packs" role="radiogroup" aria-label="Sonidos de Lyra">
                {SOUND_PACKS.map((k) => (
                  <button
                    key={k.id}
                    role="radio"
                    aria-checked={pack === k.id}
                    className={`dyli-pack ${pack === k.id ? 'on' : ''}`}
                    title={k.hint}
                    onClick={() => {
                      setSoundPack(k.id);
                      setPack(k.id);
                      if (soundMuted()) {
                        setSoundMuted(false);
                        setMuted(false);
                      }
                      // Que se oiga el paquete al elegirlo.
                      window.setTimeout(() => mascot.cheer(undefined, 'happy'), 40);
                    }}
                  >
                    <b>{k.label}</b>
                    <small>{k.hint}</small>
                  </button>
                ))}
              </div>
            </>
          )}
          {mode === 'practice' && stats && (
            <>
              <p className="dyli-title">Práctica</p>
              <div className="dyli-streak">
                <span><b>{stats.streak}</b>{stats.streak === 1 ? ' día' : ' días'} seguidos</span>
                <small>Hoy: {stats.todayMin} min</small>
              </div>
              <div className="dyli-week" aria-label="Minutos de práctica de los últimos 7 días">
                {stats.week.map((d, i) => (
                  <span key={i} title={`${d.min} min`}>
                    <i style={{ height: `${Math.max(3, (d.min / maxWeek) * 100)}%` }} className={d.min >= 2 ? 'on' : ''} />
                    <small>{d.day}</small>
                  </span>
                ))}
              </div>
              <p className="dyli-title">Oído</p>
              <EarGame />
            </>
          )}
          {note && <p className="dyli-note-msg">{note}</p>}
        </div>
      ) : null;

  // ---- Paneles del escritorio (19-nov): «los recuadros emergentes se mueven raro y no se ajustan a la posición de
  // Dyli ni a su estilo». Antes iban dentro de su caja (que se mueve con él a cada fotograma y que, al crecer, le
  // empujaba): ahora van fuera, fijos en la pantalla, colocados encima de Dyli (o debajo si está arriba), dentro de la
  // pantalla, con una gotita que los une a él; solo se recolocan si Dyli se va a otro sitio.
  // 19-nov (2.ª): «cómo manejar los cuadros de texto cuando muevo a Dyli»: el panel le sigue mientras lo arrastras o
  // se mueve, con un muelle suave (sin rebotes ni temblores), siempre dentro de la pantalla; si arriba no cabe, pasa
  // abajo (y al revés) sin atravesarle; las gotitas apuntan a Dyli en cada fotograma. Lo que dice (bocadillo), igual.
  const deskBodyRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const sayUi = !menu && flash ? <div className="dyli-say">{flash}</div> : null;
  const popOpen = !docked && !!(floatUi || (menu && songCard) || bubble || sayUi);
  const [popSide, setPopSide] = useState<'above' | 'below'>('above');
  useLayoutEffect(() => {
    if (!popOpen) return undefined;
    let raf = 0;
    let last = performance.now();
    let side: 'above' | 'below' | null = null;
    const cur = { l: NaN, y: NaN, vl: 0, vy: 0 };
    const step = (now: number) => {
      raf = requestAnimationFrame(step);
      const el = popRef.current, body = deskBodyRef.current;
      if (!el || !body) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const r = body.getBoundingClientRect();
      const IW = window.innerWidth, IH = window.innerHeight;
      const W = Math.min(288, IW - 24), M = 12, G = 18;
      const cx = r.left + r.width / 2;
      const top = r.top + r.height * 0.18, bot = r.bottom;
      const spA = top - G - M, spB = IH - bot - G - M;
      const need = Math.min(el.scrollHeight || 200, 260);
      let s = side ?? (spA >= need || spA >= spB ? 'above' : 'below');
      // con margen, para que no salte de arriba a abajo una y otra vez
      if (s === 'above' && spA < need && spB > spA + 60) s = 'below';
      else if (s === 'below' && spB < need && spA > spB + 60) s = 'above';
      const tl = Math.max(M, Math.min(IW - W - M, cx - W / 2));
      const ty = s === 'below' ? bot + G : top - G;
      if (s !== side || Number.isNaN(cur.l)) {
        // al cambiar de lado brota de nuevo en su sitio (nada de atravesar a Dyli)
        setPopSide(s);
        side = s;
        cur.l = tl; cur.y = ty; cur.vl = cur.vy = 0;
      } else {
        // muelle con amortiguación crítica (ω = 14/s): va un pelín detrás de Dyli, como algo que lleva colgando
        const w0 = 14;
        const h = Math.min(dt, 1 / 120);
        for (let left = dt; left > 1e-6; left -= h) {
          const k = Math.min(h, left);
          cur.vl += (w0 * w0 * (tl - cur.l) - 2 * w0 * cur.vl) * k;
          cur.vy += (w0 * w0 * (ty - cur.y) - 2 * w0 * cur.vy) * k;
          cur.l += cur.vl * k;
          cur.y += cur.vy * k;
        }
        if (Math.abs(tl - cur.l) < 0.3 && Math.abs(cur.vl) < 2) { cur.l = tl; cur.vl = 0; }
        if (Math.abs(ty - cur.y) < 0.3 && Math.abs(cur.vy) < 2) { cur.y = ty; cur.vy = 0; }
      }
      // nunca fuera de la pantalla, aunque vaya con retraso
      const l = Math.max(M, Math.min(IW - W - M, cur.l));
      const y = side === 'below' ? Math.max(M, Math.min(IH - 120, cur.y)) : Math.max(120, Math.min(IH - M, cur.y));
      el.style.width = `${W}px`;
      el.style.left = `${l.toFixed(1)}px`;
      if (side === 'below') { el.style.top = `${y.toFixed(1)}px`; el.style.bottom = 'auto'; }
      else { el.style.bottom = `${(IH - y).toFixed(1)}px`; el.style.top = 'auto'; }
      el.style.maxHeight = `${Math.round(Math.max(110, side === 'below' ? IH - y - M : y - M))}px`;
      el.style.setProperty('--tail', `${Math.round(Math.max(22, Math.min(W - 22, cx - l)))}px`);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [popOpen]);
  // La etiqueta de la opción (al pasar por encima) tampoco se sale de la pantalla (p. ej. con Dyli en el techo).
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el) return;
    el.style.translate = '';
    const r = el.getBoundingClientRect();
    const M = 8;
    const dx = r.left < M ? M - r.left : r.right > window.innerWidth - M ? window.innerWidth - M - r.right : 0;
    const dy = r.top < M ? M - r.top + 95 : 0; // arriba no cabe: debajo de la fila
    if (dx || dy) el.style.translate = `${dx}px ${dy}px`;
  });
  const deskPop = popOpen
    ? createPortal(
        <div ref={popRef} className={`dyli-deskpop ${popSide}`} key={popSide} style={{ left: -9999, bottom: 0 }}>
          {floatUi}
          {menu && songCard}
          {bubble}
          {sayUi}
        </div>,
        document.body,
      )
    : null;

  // Estado de la app (procesado de vídeos, avisos) o lo que acaba de decir.
  const status = mascot.current();
  if (docked) {
    const close = () => {
      setMode(null);
      setMenu(false);
    };
    const pick = (_id: string, act: () => void) => {
      setMenu(true);
      act();
    };
    // 18-nov: Dyli vive en la barra de arriba, al lado de «iMelody» (ya no en el menú lateral). Al tocarlo, sus opciones
    // salen hacia la derecha deslizándose. Solo se ve cuando ha llegado desde el escritorio (here); si algo aparece
    // encima de su sitio (un aviso, un panel), se aparta a la izquierda como una gota y le deja paso.
    return (
      <div className={`dyli-top ${topHere ? 'here' : 'away'} ${menu ? 'open' : ''} ${yieldLeft ? 'yield' : ''}`} ref={topRef} role="complementary" aria-label="Lyra, tu asistente de música">
        {(floatUi || (menu && songCard) || bubble) && createPortal(
          <div className="dyli-dock-pop dyli-top-pop" style={{ left: popLeft }}>
            {floatUi}
            {menu && songCard}
            {bubble && (
              <div className="dyli-dock-card">
                <button className="dyli-dock-x icon-btn" onClick={close} aria-label="Cerrar" title="Cerrar">
                  <Svg d={ICONS.close} />
                </button>
                {bubble}
              </div>
            )}
          </div>,
          document.body,
        )}
        <div className="dyli-top-orb" ref={topOrbRef} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onClickCapture={onClickCapture}>
          <Mascot size={34} getState={getState} onClick={toggleMenu} title="Lyra: tócame para ver lo que puedo hacer · di «Hola, Lyra» para hablarme" />
        </div>
        <div className="dyli-top-opts" role="toolbar" aria-label="Funciones de Lyra">
          {OPTIONS.map((o, i) => (
            <button key={o.id} className={`dyli-top-btn ${o.on ? 'on' : ''}`} style={{ '--i': i } as React.CSSProperties} tabIndex={menu ? 0 : -1} onClick={() => pick(o.id, o.act)} title={`${o.label}: ${o.desc}`} aria-label={o.label}>
              <Svg d={o.icon} />
            </button>
          ))}
        </div>
        {!menu && (flash ?? status?.text) && (
          <span className="dyli-top-say" role="status" aria-live="polite">
            {flash ?? status?.text}
            {!flash && status?.progress != null && (
              <i className="pio-progress">
                <b style={{ width: `${Math.round(Math.max(0, Math.min(1, status.progress)) * 100)}%` }} />
              </i>
            )}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="dyli-desk">
      {deskPop}
      {/* Escenario: Dyli abajo y sus opciones en media luna alrededor de la cabeza. */}
      <div className="dyli-stage">
        {tip && !moving && (
          <div className={`dyli-tip ${menuSide}`} key={tip.id} ref={tipRef}>
            <b>{tip.label}</b>
            <span>{tip.desc}</span>
          </div>
        )}
        {/* 18-nov: sus opciones en una fila que se despliega hacia el lado con más espacio (como en la app), a la
            altura de Dyli; solo con él quieto (al moverlo se recogen). */}
        <div className={`dyli-rowmenu ${menuSide} ${menu && awake && !moving ? 'open' : ''}`} onMouseLeave={() => setHover(null)}>
          {OPTIONS.map((o, i) => (
            <button
              key={o.id}
              data-hit={menu ? '' : undefined}
              className={`dyli-rbtn ${o.on ? 'on' : ''}`}
              style={{ '--i': i, '--n': OPTIONS.length, left: 142 + dropSlot(i, menuSide).x - 18, bottom: 42 - dropSlot(i, menuSide).y - 18 } as React.CSSProperties}
              tabIndex={menu ? 0 : -1}
              aria-label={o.label}
              onMouseEnter={() => setHover(o.id)}
              onFocus={() => setHover(o.id)}
              onClick={o.act}
            >
              <Svg d={o.icon} />
            </button>
          ))}
        </div>
        <div
          className="dyli-body"
          ref={deskBodyRef}
          data-hit
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onLostPointerCapture={() => { if (moving) { releaseDyli(); setMoving(false); setMenuSide(sideWithRoom()); } }}
          onPointerEnter={() => (touched.current = performance.now())}
          onClickCapture={onClickCapture}
        >
          <Mascot size={84} getState={getState} onClick={toggleMenu} title="Lyra: clic para ver qué puedo hacer; arrástrame para moverme" />
          <DyliProps kind={activity} />
        </div>
      </div>
    </div>
  );
}

