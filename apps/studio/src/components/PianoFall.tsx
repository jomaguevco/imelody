import { mascot } from '../mascot/store';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type FrameAnalysis, type PianoGrade, type PianoResult, MicPianoEar, PIANO_GRADE_LABEL, PianoScorer, fromMidi, noteToString, playablePiano } from '@imelody/core';
import { listAudioInputs } from '@imelody/audio';
import { MidiStatus } from './MidiStatus';
import { useOnScreen } from '../useOnScreen';
import { usePlayer } from '../usePlayer';
import { useMidiKeyboard, useMidiNotes } from '../useMidiKeyboard';
import { useInstrumentInput } from '../useInstrumentInput';
import { SmoothFill } from './SmoothBar';

/** Segundos que se ven antes de que una nota llegue al teclado. */
const LOOKAHEAD = 3;
/** Por debajo del Do central, mano izquierda. */
const SPLIT = 60;
// Paleta pastel (estilo ElevenLabs): derecha cielo, izquierda lavanda, tecla correcta menta.
const RIGHT = '#a8c8e8';
const LEFT = '#c8b8e0';
const OK = '#a7e5d3';
const BLACK = new Set([1, 3, 6, 8, 10]);

/** [inicio, fin, midi, fuerza] y, si se sabe, la mano (0 izquierda, 1 derecha). */
type Note = [number, number, number, number] | [number, number, number, number, 0 | 1];
const handOf = (n: Note): 0 | 1 => (n[4] ?? (n[2] >= SPLIT ? 1 : 0)) as 0 | 1;
type Hand = 'both' | 'right' | 'left';
/** Ver (sigue la canción), practicar (las notas esperan) o tocar a tempo (con puntos). */
type Mode = 'watch' | 'practice' | 'play';
/** El micro llega tarde: el fotograma de análisis y la tarjeta de sonido (s). */
const MIC_LATENCY = 0.15;
/** La entrada del piano se recuerda aparte de la de la guitarra («Escuchar instrumento»). */
const MIC_KEYS = { device: 'imelody.piano.device', channel: 'imelody.piano.channel' };
function storageGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function storageSet(k: string, v: string): void {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* solo esta sesión */
  }
}
const GRADE_COLOR: Record<PianoGrade, string> = { perfecto: '#bfe3ff', genial: '#a7e5d3', bien: '#e3dcef', fallo: '#ff8a9a' };
/** Como en osu!: el juicio se ve como número (300 / 100 / 50) o una ✕. */
const GRADE_MARK: Record<PianoGrade, string> = { perfecto: '300', genial: '100', bien: '50', fallo: '✕' };

/** Un acorde a tocar en la práctica: todas las notas de la mano que empiezan a la vez. */
interface Step {
  time: number;
  midis: number[];
}

/**
 * Tutorial de piano como los de YouTube: las notas caen hacia su tecla y se iluminan al sonar.
 *  - «Ver»: sigue la canción mientras suena (con su reloj).
 *  - «Practicar»: lleva su propio reloj y se detiene en cada acorde de la mano elegida hasta que lo
 *    tocas (teclado MIDI o micrófono); la otra mano suena sola. Se puede ir más despacio.
 */
export function PianoFall({
  notes,
  bars,
  getPosition,
  playing = false,
  onTogglePlay,
  onPlayAlong,
  onSeek,
  exact = false,
  ownClock = false,
  rate = 1,
}: {
  /** Notas escritas (una partitura): se respetan tal cual con su mano, sin «limpiarlas» como una transcripción. */
  exact?: boolean;
  /** «Practicar» y «Tocar a tempo» con reloj propio aunque haya canción (la partitura: la otra mano la toca la app). */
  ownClock?: boolean;
  /** Velocidad a la que avanza el reloj de la canción (para que la cascada no se adelante a 50-75 %). */
  rate?: number;
  /** Llevar la canción a un segundo (para empezar a tocar desde el principio). */
  onSeek?: (t: number) => void;
  /** Al tocar con la grabación: quitar el piano de la mezcla (true) o devolverlo (false). */
  onPlayAlong?: (on: boolean) => void;
  /** [inicio s, fin s, midi, fuerza] — la partitura de piano de la canción. */
  notes: Note[];
  bars?: { start: number; end: number }[];
  /** Reloj de la canción (modo «Ver»). Sin él, solo hay práctica. */
  getPosition?: () => number;
  playing?: boolean;
  onTogglePlay?: () => void;
}) {
  const player = usePlayer();
  const midi = useMidiKeyboard();
  // Las teclas pulsadas, leídas en cada fotograma sin rehacer el dibujo a cada pulsación.
  const heldRef = useRef(midi.held);
  heldRef.current = midi.held;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /* Pantalla completa, como el karaoke. */
  const stageRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onFs = () => setFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);
  const onScreen = useOnScreen(stageRef);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen?.();
  };
  const [mode, setMode] = useState<Mode>(getPosition ? 'watch' : 'practice');
  /** Con la grabación de fondo (vídeo) o con su propio reloj. */
  const withSong = !!getPosition && !ownClock;
  const [summary, setSummary] = useState<PianoResult | null>(null);
  const [hand, setHand] = useState<Hand>('both');
  // 18-nov: a velocidad normal (antes 75 %: las notas duraban más de lo que debían).
  const [speed, setSpeed] = useState(1);
  const [useMic, setUseMic] = useState(false);
  const [running, setRunning] = useState(false);
  // Con las notas cayendo, Dyli casi se congela (el piano necesita todos los fotogramas).
  useEffect(() => {
    if (!running && !playing) return;
    mascot.focus(true);
    return () => mascot.focus(false);
  }, [running, playing]);
  const [hud, setHud] = useState({ done: 0, total: 0, waiting: [] as number[], finished: false });

  // Lo que una persona puede tocar: sin notas fantasma, acordes que caben en la mano, cada nota en su mano.
  const sorted = useMemo<Note[]>(() => (exact ? notes.filter((n) => n[1] > n[0]).slice() : playablePiano(notes.filter((n) => n[1] > n[0]) as [number, number, number, number][])).sort((a, b) => a[0] - b[0] || a[2] - b[2]), [notes, exact]);
  /** Teclas visibles: de Do a Si, con margen, al menos tres octavas. */
  const keys = useMemo(() => {
    if (!sorted.length) return { lo: 48, hi: 83 };
    let lo = Math.min(...sorted.map((n) => n[2])) - 1;
    let hi = Math.max(...sorted.map((n) => n[2])) + 1;
    lo -= ((lo % 12) + 12) % 12;
    hi += 11 - (((hi % 12) + 12) % 12);
    while (hi - lo + 1 < 36) {
      if (lo > 21) lo -= 12;
      else hi += 12;
    }
    return { lo: Math.max(21, lo), hi: Math.min(108, hi) };
  }, [sorted]);
  const inHand = useCallback((n: Note, h: Hand) => h === 'both' || (h === 'right' ? handOf(n) === 1 : handOf(n) === 0), []);
  const steps = useMemo<Step[]>(() => {
    const out: Step[] = [];
    for (const n of sorted) {
      if (!inHand(n, hand)) continue;
      const last = out[out.length - 1];
      if (last && n[0] - last.time < 0.06) {
        if (!last.midis.includes(n[2])) last.midis.push(n[2]);
      } else out.push({ time: n[0], midis: [n[2]] });
    }
    return out;
  }, [sorted, hand, inHand]);

  /* ---------- Práctica: reloj propio que espera a cada acorde ---------- */
  const prac = useRef({ t: 0, pos: 0, step: 0, played: new Set<number>(), autoIdx: 0, okFlash: 0 });
  const scorerRef = useRef(new PianoScorer([]));
  /** Para que terminar (que se decide en el bucle de dibujo) ocurra una sola vez. */
  const runningRef = useRef(false);
  const earRef = useRef(new MicPianoEar());
  /** Lo que la app está haciendo sonar (la otra mano) y hasta cuándo: el micro no debe contarlo. */
  const appSounding = useRef(new Map<number, number>());
  /** Valoraciones que saltan sobre el teclado. */
  const popups = useRef<{ text: string; color: string; born: number; midi: number }[]>([]);
  const popup = (text: string, color: string, midi: number) => popups.current.push({ text, color, born: performance.now(), midi });
  const resetPractice = (from = 0) => {
    const p = prac.current;
    p.t = Math.max(0, from - 1.5);
    p.pos = p.t;
    p.step = Math.max(0, steps.findIndex((s) => s.time >= from - 0.01));
    p.played = new Set();
    p.autoIdx = Math.max(0, sorted.findIndex((n) => n[0] >= p.t));
    p.okFlash = 0;
    // Solo cuenta desde donde empiezas.
    scorerRef.current = new PianoScorer(steps.slice(p.step));
    p.step = 0;
    earRef.current.reset();
    appSounding.current.clear();
    popups.current = [];
    setSummary(null);
    setHud({ done: 0, total: scorerRef.current.steps.length, waiting: [], finished: false });
  };
  useEffect(() => {
    // Cambiar de modo o de mano a mitad: se para (y si tocabas con la grabación, vuelve su piano).
    if (runningRef.current) onPlayAlong?.(false);
    runningRef.current = false;
    setRunning(false);
    resetPractice(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, mode]);

  /** Una tecla pulsada (MIDI) o una nota oída (micro, sin octava fiable): se valora según el modo. */
  const input = (m: number, mic: boolean, lag = 0) => {
    if (!running) return;
    const p = prac.current;
    const sc = scorerRef.current;
    if (mode === 'practice') {
      const step = sc.steps[p.step];
      if (!step) return;
      const match = step.midis.find((x) => (mic ? (x - m) % 12 === 0 : x === m));
      if (match !== undefined) p.played.add(match);
      else if (!mic) {
        sc.wrongWhileWaiting();
        popup('✕', GRADE_COLOR.fallo, m);
      }
    } else if (mode === 'play') {
      const r = sc.pressAt(p.pos - lag, m, mic);
      if (r && 'grade' in r) popup(PIANO_GRADE_LABEL[r.grade], GRADE_COLOR[r.grade], sc.steps[r.step]!.midis[0]!);
      else if (r && 'wrong' in r) popup('✕', GRADE_COLOR.fallo, m);
    }
  };
  useMidiNotes((e) => {
    if (e.type === 'on') input(e.midi, false);
  });
  /** Lo que el micro oye (para verlo en el teclado): altura → cuándo. */
  const heardRef = useRef(new Map<number, number>());
  const micInput = useInstrumentInput(
    'piano',
    (a: FrameAnalysis) => {
      const now = performance.now();
      const app = new Set<number>();
      for (const [m, end] of appSounding.current) if (end > now) app.add(m);
      // Lo que llega por el micro va con retraso (el fotograma y el ataque dentro de él).
      const lag = MIC_LATENCY + a.attackOffsetMs / 1000;
      for (const m of earRef.current.hear(a, now, app)) {
        heardRef.current.set(m, now);
        input(m, true, lag);
      }
    },
    MIC_KEYS,
  );
  // El micro se abre al marcar la casilla (no hace falta pulsar «Empezar» para ver si te oye) y se
  // reabre al cambiar de entrada.
  const [micDevice, setMicDevice] = useState(() => storageGet(MIC_KEYS.device) ?? '');
  const [micChannel, setMicChannel] = useState(() => storageGet(MIC_KEYS.channel) ?? 'auto');
  const [devices, setDevices] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    if (!useMic) {
      micInput.stop();
      return;
    }
    void listAudioInputs().then(setDevices).catch(() => setDevices([]));
    void micInput.start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useMic, micDevice, micChannel]);

  const startPractice = () => {
    runningRef.current = true;
    // El teclado MIDI tiene que sonar (y el audio, desbloqueado con este clic).
    if (!midi.sound) midi.setSound(true);
    void player.start();
    let from = getPosition ? getPosition() : 0;
    if (from > (sorted[sorted.length - 1]?.[0] ?? 0) - 1) from = 0;
    if (mode === 'play' && withSong) {
      // A tempo con la grabación: suena la canción sin su piano (el pianista eres tú).
      onPlayAlong?.(true);
      resetPractice(from > 1 ? from : 0);
      onSeek?.(Math.max(0, (from > 1 ? from : 0) - 1.5));
      if (!playing) onTogglePlay?.();
    } else {
      if (playing) onTogglePlay?.();
      resetPractice(from > 1 ? from : 0);
    }
    setRunning(true);
  };
  const stopPractice = (finished = false) => {
    if (!runningRef.current) return;
    runningRef.current = false;
    setRunning(false);
    if (mode === 'play' && withSong) {
      onPlayAlong?.(false);
      if (playing) onTogglePlay?.();
    }
    if (finished || scorerRef.current.done > 0) setSummary(scorerRef.current.result());
  };
  const stopRef = useRef(stopPractice);
  stopRef.current = stopPractice;

  /* ---------- Dibujo ---------- */
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastHud = 0;
    let smooth = 0;
    let bgCache: HTMLCanvasElement | null = null;
    // Combo para el rebote y la «rotura» (estilo osu!).
    let lastCombo = 0;
    let comboAt = 0;
    let breakAt = -1e9;
    let broken = 0;
    const sparks: { x: number; y: number; vx: number; vy: number; life: number; color: string }[] = [];
    const started = new Set<number>();
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      // Sin practicar y fuera de la vista (o plegado), no se dibuja: no le quita fotogramas a nada.
      if (!onScreen.current && !runningRef.current) {
        last = now;
        return;
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(1.25, window.devicePixelRatio || 1);

      const W = canvas.clientWidth;
      const H = canvas.clientHeight;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
      }
      const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true }) as CanvasRenderingContext2D | null;
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // --- Reloj ---
      let pos: number;
      let waiting: Step | null = null;
      const p = prac.current;
      const sc = scorerRef.current;
      const songClock = () => {
        const actual = getPosition?.() ?? 0;
        // Reloj suave a 60 fps que se acerca a la posición real del audio.
        const step = dt * rate;
        smooth = playing ? (Math.abs(actual - (smooth + step)) > 0.3 ? actual : smooth + step + (actual - smooth - step) * 0.08) : actual;
        return smooth;
      };
      /** La otra mano (lo que no se practica) suena sola al pasar; el micro sabe que es de la app. */
      const autoplay = (t: number, rate: number) => {
        while (p.autoIdx < sorted.length && sorted[p.autoIdx]![0] <= t) {
          const n = sorted[p.autoIdx]!;
          if (!inHand(n, hand)) {
            const secs = Math.max(0.15, (n[1] - n[0]) / rate);
            void player.playPitches([fromMidi(n[2])], secs).catch(() => undefined);
            appSounding.current.set(n[2], now + secs * 1000 + 150);
          }
          p.autoIdx++;
        }
      };
      if (mode === 'practice') {
        const step = sc.steps[p.step];
        if (running) {
          if (step && step.midis.every((m) => p.played.has(m) || heldRef.current.has(m))) {
            // ¡Acorde tocado! Al siguiente.
            const g = sc.completeWaiting(p.step);
            popup(GRADE_MARK[g], GRADE_COLOR[g], step.midis[0]!);
            p.step++;
            p.played = new Set();
            p.okFlash = now;
          }
          const next = sc.steps[p.step];
          const target = p.t + dt * speed;
          if (next && target >= next.time) {
            p.t = next.time;
            waiting = next;
          } else p.t = target;
          autoplay(p.t, speed);
          if (!next && p.t > (sorted[sorted.length - 1]?.[1] ?? 0) + 1) stopRef.current(true);
        }
        pos = p.t;
      } else if (mode === 'play' && running) {
        // A tempo: con la grabación, su reloj; sin ella, uno propio a la velocidad elegida.
        if (withSong) pos = songClock();
        else {
          p.t += dt * speed;
          pos = p.t;
        }
        p.pos = pos;
        autoplay(pos, withSong ? 1 : speed);
        for (const i of sc.advance(pos)) popup(GRADE_MARK.fallo, GRADE_COLOR.fallo, sc.steps[i]!.midis[0]!);
        const lastStep = sc.steps[sc.steps.length - 1];
        if (!lastStep || pos > lastStep.time + 1.5) stopRef.current(true);
      } else {
        pos = mode === 'play' ? p.pos : songClock();
      }

      // --- Geometría del teclado ---
      const whites: number[] = [];
      for (let m = keys.lo; m <= keys.hi; m++) if (!BLACK.has(m % 12)) whites.push(m);
      const ww = W / whites.length;
      const kbH = Math.min(130, Math.max(80, H * 0.24));
      const kbTop = H - kbH;
      const pps = kbTop / LOOKAHEAD;
      const keyX = (m: number): { x: number; w: number; black: boolean } => {
        if (BLACK.has(m % 12)) {
          const i = whites.indexOf(m - 1);
          return { x: (i + 1) * ww - ww * 0.3, w: ww * 0.6, black: true };
        }
        return { x: whites.indexOf(m) * ww, w: ww, black: false };
      };

      // --- Fondo espacial ---
      // Fondo y orbes: se dibujan una vez por tamaño en un lienzo aparte y aquí solo se copian.
      if (!bgCache || bgCache.width !== canvas.width || bgCache.height !== canvas.height) {
        bgCache = document.createElement('canvas');
        bgCache.width = canvas.width;
        bgCache.height = canvas.height;
        const b = bgCache.getContext('2d')!;
        b.scale(dpr, dpr);
        const bg = b.createLinearGradient(0, 0, 0, kbTop);
        bg.addColorStop(0, '#0c0a09');
        bg.addColorStop(1, '#151211');
        b.fillStyle = bg;
        b.fillRect(0, 0, W, H);
        b.globalCompositeOperation = 'lighter';
        for (const [cx, cy, rr, col] of [
          [W * 0.2, kbTop * 0.35, W * 0.42, 'rgba(168,200,232,0.10)'],
          [W * 0.8, kbTop * 0.55, W * 0.38, 'rgba(244,197,168,0.09)'],
          [W * 0.5, kbTop * 0.95, W * 0.4, 'rgba(167,229,211,0.07)'],
        ] as [number, number, number, string][]) {
          const ng = b.createRadialGradient(cx, cy, 0, cx, cy, rr);
          ng.addColorStop(0, col);
          ng.addColorStop(1, 'rgba(0,0,0,0)');
          b.fillStyle = ng;
          b.fillRect(0, 0, W, kbTop);
        }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(bgCache, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);      // Carriles de las teclas blancas (muy tenues) y las líneas de Do.
      for (let i = 0; i < whites.length; i++) {
        if (whites[i]! % 12 === 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.06)';
          ctx.fillRect(i * ww, 0, 1, kbTop);
        }
      }
      // Líneas de compás que caen con las notas.
      if (bars) {
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        for (const b of bars) {
          const y = kbTop - (b.start - pos) * pps;
          if (y < 0 || y > kbTop) continue;
          ctx.fillRect(0, y, W, 1);
        }
      }

      // --- Notas que caen ---
      const active = new Map<number, string>();
      ctx.globalCompositeOperation = 'lighter';
      for (const n of sorted) {
        const [s, e, m] = n;
        if (e < pos - 0.2 || s > pos + LOOKAHEAD) continue;
        if (m < keys.lo || m > keys.hi) continue;
        const k = keyX(m);
        const yBottom = kbTop - (s - pos) * pps;
        const yTop = kbTop - (e - pos) * pps;
        const practiced = inHand(n, hand);
        const color = handOf(n) === 1 ? RIGHT : LEFT;
        const sounding = s <= pos && e > pos;
        if (sounding) active.set(m, color);
        const top = Math.max(-10, yTop);
        const bottom = Math.min(kbTop, yBottom);
        if (bottom <= top) continue;
        const x0 = k.x + 1.5;
        const w = k.w - 3;
        const alpha = mode === 'practice' && !practiced ? 0.35 : 1;
        // Brillo exterior.
        ctx.globalAlpha = alpha * (sounding ? 0.5 : 0.25);
        /* sin shadowBlur: carísimo por fotograma */
        ctx.fillStyle = color;
        roundRect(ctx, x0, top, w, bottom - top, Math.min(6, w / 2));
        ctx.fill();
        /* sin shadowBlur: carísimo por fotograma */
        // Cuerpo con degradado y borde claro: un bloque de neón sólido.
        ctx.globalAlpha = alpha;
        const g = ctx.createLinearGradient(0, top, 0, bottom);
        g.addColorStop(0, color + '55');
        g.addColorStop(1, color + 'dd');
        ctx.fillStyle = g;
        roundRect(ctx, x0, top, w, bottom - top, Math.min(6, w / 2));
        ctx.fill();
        ctx.strokeStyle = '#ffffffaa';
        ctx.lineWidth = 1;
        ctx.stroke();
        // Reflejo de cristal a un lado: el bloque parece un tubo de luz, no un rectángulo plano.
        if (w > 8 && bottom - top > 8) {
          ctx.globalAlpha = alpha * 0.35;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(x0 + 2.5, top + 3, Math.max(1.5, w * 0.12), bottom - top - 6);
          ctx.globalAlpha = alpha;
        }
        // Nombre de la nota, abajo, si cabe.
        if (bottom - top > 18 && w > 14) {
          ctx.globalCompositeOperation = 'source-over';
          ctx.fillStyle = '#0b0618';
          ctx.font = `700 ${Math.min(11, w * 0.5)}px system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText(noteToString(fromMidi(m)).replace(/\d+$/, ''), x0 + w / 2, bottom - 5);
          ctx.globalCompositeOperation = 'lighter';
        }
        // Chispas al llegar al teclado.
        const id = s * 1000 + m;
        if (sounding && !started.has(id)) {
          started.add(id);
          for (let q = 0; q < 10; q++) sparks.push({ x: x0 + w / 2, y: kbTop, vx: (Math.random() - 0.5) * 120, vy: -60 - Math.random() * 140, life: 1, color });
        }
      }
      ctx.globalAlpha = 1;
      // Columnas de luz: cada tecla que suena (o que tocas) lanza un haz hacia arriba por su carril.
      const beam = (m: number, color: string, strength: number) => {
        const k = keyX(m);
        const hb = kbTop * 0.55;
        const bgr = ctx.createLinearGradient(0, kbTop, 0, kbTop - hb);
        bgr.addColorStop(0, color + Math.round(strength * 0x55).toString(16).padStart(2, '0'));
        bgr.addColorStop(1, color + '00');
        ctx.fillStyle = bgr;
        ctx.fillRect(k.x + k.w * 0.1, kbTop - hb, k.w * 0.8, hb);
      };
      for (const [m, c] of active) beam(m, c, 1);
      for (const m of heldRef.current) beam(m, OK, 1);
      for (const [m, at] of heardRef.current) if (now - at < 350) beam(m, '#38bdf8', 1 - (now - at) / 350);
      // Línea del teclado: un láser.
      /* sin shadowBlur: carísimo por fotograma */
      ctx.fillStyle = 'rgba(245,245,244,0.85)';
      ctx.fillRect(0, kbTop - 2, W, 2);
      /* sin shadowBlur: carísimo por fotograma */
      // Chispas.
      for (let i = sparks.length - 1; i >= 0; i--) {
        const sp = sparks[i]!;
        sp.life -= dt * 1.8;
        if (sp.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        sp.vy += 260 * dt;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        ctx.globalAlpha = sp.life;
        ctx.fillStyle = sp.color;
        ctx.fillRect(sp.x - 1, sp.y - 1, 2.2, 2.2);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      if (started.size > 4000) started.clear();

      // --- Teclado ---
      const waitSet = new Set(waiting?.midis ?? []);
      const flash = now - p.okFlash < 250;
      const keyFill = (m: number, black: boolean) => {
        if (heldRef.current.has(m)) return waitSet.has(m) || !waiting ? OK : '#f87171';
        // Lo que acaba de oír el micro, en azul: así se ve que te escucha.
        const heardAt = heardRef.current.get(m);
        if (heardAt !== undefined && now - heardAt < 350) return waitSet.has(m) || !waiting ? '#38bdf8' : '#fb7185';
        const c = active.get(m);
        if (c) return c;
        if (waitSet.has(m)) return black ? '#7c2d12' : '#fed7aa';
        return black ? '#11111a' : '#f4f4f8';
      };
      for (const m of whites) {
        const k = keyX(m);
        ctx.fillStyle = keyFill(m, false);
        ctx.fillRect(k.x + 0.5, kbTop, k.w - 1, kbH);
        // Brillo de tecla de verdad: más clara arriba, sombra abajo.
        const kg = ctx.createLinearGradient(0, kbTop, 0, kbTop + kbH);
        kg.addColorStop(0, 'rgba(0,0,0,0.18)');
        kg.addColorStop(0.12, 'rgba(255,255,255,0)');
        kg.addColorStop(0.92, 'rgba(0,0,0,0.06)');
        kg.addColorStop(1, 'rgba(0,0,0,0.3)');
        ctx.fillStyle = kg;
        ctx.fillRect(k.x + 0.5, kbTop, k.w - 1, kbH);
        ctx.fillStyle = 'rgba(0,0,0,0.25)';
        ctx.fillRect(k.x + k.w - 1, kbTop, 1, kbH);
        if (m % 12 === 0) {
          ctx.fillStyle = '#6b7280';
          ctx.font = '10px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(`Do${Math.floor(m / 12) - 1}`, k.x + k.w / 2, H - 6);
        }
      }
      for (let m = keys.lo; m <= keys.hi; m++) {
        if (!BLACK.has(m % 12)) continue;
        const k = keyX(m);
        ctx.fillStyle = keyFill(m, true);
        ctx.fillRect(k.x, kbTop, k.w, kbH * 0.62);
        // Tecla negra lacada: un reflejo arriba.
        const bk = ctx.createLinearGradient(0, kbTop, 0, kbTop + kbH * 0.62);
        bk.addColorStop(0, 'rgba(255,255,255,0.18)');
        bk.addColorStop(0.3, 'rgba(255,255,255,0.02)');
        bk.addColorStop(1, 'rgba(0,0,0,0.25)');
        ctx.fillStyle = bk;
        ctx.fillRect(k.x, kbTop, k.w, kbH * 0.62);
      }
      // Teclas que esperan: un aro que late.
      if (waiting) {
        const pulse = 0.5 + 0.5 * Math.sin(now / 160);
        ctx.strokeStyle = `rgba(251,146,60,${0.5 + pulse * 0.5})`;
        ctx.lineWidth = 2.5;
        for (const m of waiting.midis) {
          const k = keyX(m);
          ctx.strokeRect(k.x + 2, kbTop + 2, k.w - 4, (k.black ? kbH * 0.62 : kbH) - 4);
        }
      }
      if (flash) {
        ctx.fillStyle = 'rgba(74,222,128,0.12)';
        ctx.fillRect(0, 0, W, kbTop);
      }

      // --- Puntos, combo y juicios al estilo osu! (al practicar o tocar a tempo) ---
      if (sc.combo > lastCombo) comboAt = now;
      if (sc.combo === 0 && lastCombo >= 5) {
        broken = lastCombo;
        breakAt = now;
      }
      lastCombo = sc.combo;
      if (mode !== 'watch' && (running || sc.done > 0)) {
        ctx.textAlign = 'left';
        ctx.fillStyle = '#f5f5f4';
        ctx.font = '300 26px system-ui, sans-serif';
        ctx.fillText(sc.score.toLocaleString('es'), 14, 34);
        // Combo grande abajo a la izquierda: rebota con cada acierto; al romperse, cae en rosa.
        const since = now - comboAt;
        if (sc.combo > 1) {
          const bounce = since < 140 ? 1 + 0.3 * (1 - since / 140) : 1;
          ctx.save();
          ctx.translate(14, kbTop - 16);
          ctx.scale(bounce, bounce);
          /* sin shadowBlur: carísimo por fotograma */
          ctx.fillStyle = '#f5f5f4';
          ctx.font = '800 34px system-ui, sans-serif';
          ctx.fillText(`×${sc.combo}`, 0, 0);
          ctx.restore();
        } else if (now - breakAt < 500) {
          const b = (now - breakAt) / 500;
          ctx.globalAlpha = 1 - b;
          ctx.fillStyle = '#ff8a9a';
          ctx.font = '800 34px system-ui, sans-serif';
          ctx.fillText(`×${broken}`, 14, kbTop - 16 + b * 22);
          ctx.globalAlpha = 1;
        }
        /* sin shadowBlur: carísimo por fotograma */
      }
      popups.current = popups.current.filter((q) => now - q.born < 800);
      for (const q of popups.current) {
        const age = (now - q.born) / 800;
        const k = keyX(Math.max(keys.lo, Math.min(keys.hi, q.midi)));
        const cx = Math.min(W - 40, Math.max(40, k.x + k.w / 2));
        const miss = q.text === '✕';
        // Destello: un anillo que se abre sobre la tecla al acertar.
        if (!miss && age < 0.4) {
          ctx.globalAlpha = (1 - age / 0.4) * 0.9;
          ctx.strokeStyle = q.color;
          ctx.lineWidth = 3 * (1 - age / 0.4) + 0.5;
          ctx.beginPath();
          ctx.arc(cx, kbTop - 4, 8 + (age / 0.4) * 34, 0, Math.PI * 2);
          ctx.stroke();
        }
        // El número aparece de golpe algo grande, se asienta y se desvanece; la ✕ tiembla.
        const pop = age < 0.08 ? 0.6 + (age / 0.08) * 0.65 : age < 0.18 ? 1.25 - ((age - 0.08) / 0.1) * 0.25 : 1;
        const shake = miss ? Math.sin(age * 70) * 4 * (1 - age) : 0;
        ctx.globalAlpha = age < 0.6 ? 1 : 1 - (age - 0.6) / 0.4;
        ctx.textAlign = 'center';
        /* sin shadowBlur: carísimo por fotograma */
        ctx.fillStyle = q.color;
        ctx.font = `800 ${Math.round(20 * pop)}px system-ui, sans-serif`;
        ctx.fillText(q.text, cx + shake, kbTop - 22 - age * 30);
        /* sin shadowBlur: carísimo por fotograma */
      }
      ctx.globalAlpha = 1;
      ctx.textAlign = 'left';

      if (now - lastHud > 120) {
        lastHud = now;
        setHud((h) => {
          const done = sc.done;
          const total = sc.steps.length;
          const w = waiting?.midis ?? [];
          const finished = mode !== 'watch' && done >= total && total > 0;
          return h.done === done && h.total === total && h.finished === finished && h.waiting.join() === w.join() ? h : { done, total, waiting: w, finished };
        });
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [mode, running, speed, hand, sorted, steps, keys, bars, getPosition, playing, player, inHand, withSong, rate]);

  if (!sorted.length) return null;
  return (
    <div className="piano-fall">
      <div className="row piano-fall-bar">
        <div className="seg seg-small" role="group" aria-label="Modo">
          {getPosition && <button className={mode === 'watch' ? 'active' : ''} onClick={() => setMode('watch')} title="Las notas caen al ritmo de la canción">Ver con la canción</button>}
          <button className={mode === 'practice' ? 'active' : ''} onClick={() => setMode('practice')} title="Las notas esperan a que las toques: sin prisa">Practicar</button>
          <button className={mode === 'play' ? 'active' : ''} onClick={() => setMode('play')} title={withSong ? 'Tocas tú el piano con la grabación (sin su piano); puntos por tocar a tiempo' : 'Las notas no esperan: puntos por tocar a tiempo'}>Tocar a tempo</button>
        </div>
        <div className="seg seg-small" role="group" aria-label="Mano">
          {([['both', 'Las dos manos'], ['right', 'Mano derecha'], ['left', 'Mano izquierda']] as [Hand, string][]).map(([h, l]) => (
            <button key={h} className={hand === h ? 'active' : ''} onClick={() => setHand(h)}>{l}</button>
          ))}
        </div>
        {mode === 'watch' ? (
          onTogglePlay && <button className="btn small" onClick={onTogglePlay}>{playing ? 'Pausa' : 'Reproducir'}</button>
        ) : (
          <>
            {!(mode === 'play' && withSong) && (
              <select className="video-mini-select" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Velocidad">
                {[1, 0.75, 0.5, 0.35].map((s) => <option key={s} value={s}>{s === 1 ? 'Velocidad normal' : `${Math.round(s * 100)} %`}</option>)}
              </select>
            )}
            {running ? (
              <button className="btn small ghost" onClick={() => stopPractice()}>■ Parar</button>
            ) : (
              <button className="btn small" onClick={startPractice}>▶ {mode === 'play' ? 'Empezar a tocar' : 'Empezar a practicar'}</button>
            )}
          </>
        )}
      </div>
      {/* Con qué tocas: teclado MIDI (suena y se ve en pantalla) o un piano de verdad por el micrófono. */}
      <div className="row piano-fall-inputs">
        <MidiStatus compact />
        <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center' }} title="Para un piano acústico (o cualquier piano sin MIDI): la app lo escucha por el micrófono">
          <input type="checkbox" checked={useMic} onChange={(e) => setUseMic(e.target.checked)} /> Piano por el micrófono
        </label>
        {useMic && (
          <>
            <select className="video-mini-select" value={micDevice} onChange={(e) => { setMicDevice(e.target.value); storageSet(MIC_KEYS.device, e.target.value); }} aria-label="Interfaz del micrófono">
              <option value="">La interfaz predeterminada</option>
              {devices.map((d) => <option key={d.id} value={d.label}>{d.label}</option>)}
            </select>
            <select className="video-mini-select" value={micChannel} onChange={(e) => { setMicChannel(e.target.value); storageSet(MIC_KEYS.channel, e.target.value); }} aria-label="Entrada del micrófono">
              <option value="auto">La entrada que suene</option>
              <option value="0">Entrada 1</option>
              <option value="1">Entrada 2</option>
            </select>
            <span className={`piano-fall-meter ${micInput.listening ? 'on' : ''}`} title={micInput.listening ? `Nivel: ${Math.round(micInput.peakDb)} dB` : 'El micrófono no está abierto'}>
              <SmoothFill value={(micInput.peakDb + 60) / 60} />
            </span>
            <span className="muted" style={{ fontSize: 12 }}>{micInput.listening ? 'Escuchando: toca una nota y se encenderá su tecla en azul' : 'Abriendo el micrófono…'}</span>
          </>
        )}
      </div>
      {micInput.error && useMic && <p className="notice-warn" style={{ margin: '4px 0' }}>{micInput.error}</p>}
      {mode !== 'watch' && (
        <p className="muted piano-fall-status">
          {running
            ? mode === 'practice' && hud.waiting.length
              ? <>Toca: <strong>{hud.waiting.map((m) => noteToString(fromMidi(m))).join(' + ')}</strong> · {hud.done} de {hud.total}</>
              : `${hud.done} de ${hud.total}`
            : `${midi.ports.length > 0 ? 'Con tu teclado MIDI. ' : useMic ? 'Con tu piano por el micrófono. ' : 'Conecta un teclado MIDI por USB o marca «Piano por el micrófono». '}${
                mode === 'practice'
                  ? 'Las notas se paran en el teclado hasta que las tocas'
                  : withSong
                    ? 'Suena la canción sin su piano: tócalo tú a tiempo'
                    : 'Las notas no esperan: tócalas cuando lleguen a la línea'
              }${hand !== 'both' ? '; la otra mano suena sola' : ''}.${useMic ? ' Con el micrófono, mejor con auriculares (si no, oye la canción).' : ''}`}
        </p>
      )}
      <div className={`piano-fall-stage ${fullscreen ? 'fs' : ''}`} ref={stageRef}>
        <canvas ref={canvasRef} className="piano-fall-canvas" />
        <button className="sing-fs" onClick={toggleFullscreen} title={fullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'} aria-label="Pantalla completa">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d={fullscreen ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'} /></svg>
        </button>
        {fullscreen && (
          <div className="piano-fall-fs-controls">
            {mode === 'watch'
              ? onTogglePlay && <button onClick={onTogglePlay}>{playing ? 'Pausa' : 'Reproducir'}</button>
              : running
                ? <button onClick={() => stopPractice()}>■ Parar</button>
                : <button onClick={startPractice}>▶ {mode === 'play' ? 'Empezar a tocar' : 'Empezar a practicar'}</button>}
          </div>
        )}
        {summary && !running && (
          <div className="sing-summary piano-fall-summary">
            <div className="sing-stars">{'★'.repeat(summary.stars)}<span>{'★'.repeat(5 - summary.stars)}</span></div>
            <div className="sing-total">{summary.score.toLocaleString('es')} puntos</div>
            <div className="muted">{Math.round(summary.accuracy * 100)} % de acordes acertados · mejor racha: {summary.bestCombo}{summary.wrong ? ` · ${summary.wrong} notas equivocadas` : ''}</div>
            <div className="sing-ratings">
              {(['perfecto', 'genial', 'bien', 'fallo'] as PianoGrade[]).map((g) => (summary.grades[g] ? <span key={g} style={{ color: GRADE_COLOR[g] }}>{PIANO_GRADE_LABEL[g]} ×{summary.grades[g]}</span> : null))}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn" onClick={startPractice}>Otra vez</button>
              <button className="btn ghost" onClick={() => setSummary(null)}>Cerrar</button>
            </div>
          </div>
        )}
      </div>
      <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
        <span style={{ color: RIGHT }}>■</span> mano derecha · <span style={{ color: LEFT }}>■</span> mano izquierda (por debajo del Do central). La nota se toca cuando su bloque toca la línea.
      </p>
    </div>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}