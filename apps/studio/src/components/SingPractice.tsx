import { mascot } from '../mascot/store';
import { LYRA_ENABLED } from '../mascot/lyra';
import { KARAOKE_ACTIVE_KEY, karaokeSignalChanged } from '../mascot/karaokeSignal';
import { type DyliPose, dyliBallFrames, dyliPictureURL, type DyliBallFrames } from '../mascot/portrait';
import { SKIN_PALETTE, getDyliSkin } from '../mascot/skin';

/** Tamaño de las estampas de Dyli en el karaoke (px en pantalla). */
const DYLI_PX = 104;
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type LineNote,
  type ListenMode,
  type VoiceFilter,
  filterReading,
  type LyricLine,
  type SingLevel,
  type SingResult,
  RATING_LABEL,
  SING_LEVEL_LABEL,
  SingScorer,
  noteAt,
  octaveRefs,
  foldReading,
  KaraokeBall,
  melodyGuide,
  OctaveShift,
  voiceSettings,
  VOICE_TEST,
  VoiceFollower,
  GapGate,
  ratePhrase,
  singTargets,
  vocalLine,
} from '@imelody/core';
import { type VoiceReading, useVoiceInput } from '../useVoiceInput';
import { useFriendVoice } from '../useFriendVoice';
import { type PhonePlayer, phoneBridge, phoneMics } from '../phoneMics';
import { QrCode } from './QrCode';
import { VoiceCoach } from './VoiceCoach';
import { useInputMeters } from '../useInputMeters';
import { KaraokeBoard, pcSingerName, recordScore, songBest, songRank } from './KaraokeBoard';
import { RECORD_VOICE_KEY, recordVoiceOn } from '../voiceRecorder';
import { SmoothFill } from './SmoothBar';

/** Segundos visibles antes y después del «ahora» (el «ahora» va a un tercio: se ve lo que viene). */
const PAST = 2.2;
const FUTURE = 4.8;
/** Lo que tarda el micrófono en llegar (la referencia se mira un poco atrás). */
const LATENCY = 0.12;
/** Tu filtro de voz (tutorial) y por dónde oyes la canción ahora. */
const VOICE_FILTER_KEY = 'imelody.sing.voiceFilter';
const LISTEN_KEY = 'imelody.sing.listen';

const RATING_COLOR: Record<string, string> = { perfecto: '#ffffff', genial: '#a7e5d3', bien: '#bfe3ff', casi: '#e3dcef', fallo: '#ff8a9a' };
const HIT = '#5eead4';
const MISS = '#cfcad8';
/** Colores del neón de la estela (#rrggbb: se les añade la transparencia al final). */
// Neón de verdad (referencias del usuario: tubos saturados con núcleo blanco): tu voz en cian y, al acertar,
// aguamarina.
const NEON_HIT = '#2bffc6';
const NEON_MISS = '#38d9ff';
/** Tamaño (px CSS) del lienzo de Dyli cuando es la bola: el orbe visible mide ~0,72 de esto. */
const DYLI_BALL = 42;
const BURST_COLORS = ['#ffffff', '#f3efe8', '#a7e5d3', '#a8c8e8', '#e3dcef'];

interface Trail {
  time: number;
  /** Altura dibujada (en la octava de la canción), ya suavizada. */
  y: number;
  hit: boolean;
  voiced: boolean;
}
interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  decay: number;
  size: number;
  color: string;
}
interface Ring {
  x: number;
  y: number;
  age: number;
  color: string;
}
interface Popup {
  text: string;
  color: string;
  born: number;
  /** Fila (0 tú, 1 tu amigo): para que no se pisen. */
  row?: number;
}

/* Cachés del dibujo del karaoke que sobreviven a cada arranque/pausa (antes se rehacían y la primera racha de cada
   canción pagaba crearlas y subirlas a la tarjeta gráfica: un parón de ~300 ms). */
type Sprite = { c: HTMLCanvasElement; w: number; h: number; asc: number };
const SPRITE_CACHE = new Map<string, Sprite>();
const GLOW_CACHE: Record<string, HTMLCanvasElement> = {};
const VIGNETTE: { c: HTMLCanvasElement | null } = { c: null };

/** Un brillo redondo pintado una vez: mucho más barato que `shadowBlur` en cada partícula. */
function makeGlow(color: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.18, color);
  grad.addColorStop(0.45, color + '66');
  grad.addColorStop(1, color + '00');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}

/** Lo que se guarda de una sesión de canto (en este equipo, sin audio) para revisar después qué pasó. */
interface SessionLog {
  started: string;
  gaps: number[][];
  /** Cada 50 ms: [pos, oído, bola, altura, nota, acierto, voz, lectura cruda, bloqueada, nivel dB, nivel de la canción dB]. */
  trace: (number | null)[][];
  lastAt: number;
  lastRaw: number | null;
  lastBlocked: boolean;
  lastLevel: number;
  lastRef: number | null;
}
const newSessionLog = (): SessionLog => ({ started: new Date().toISOString(), gaps: [], trace: [], lastAt: 0, lastRaw: null, lastBlocked: false, lastLevel: -100, lastRef: null });
const SESSIONS_KEY = 'imelody.sing.sessions';
/** «Do4», «Sol#3»… (para enseñar tu registro). */
const NOTE_ES = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
const midiName = (m: number) => {
  const r = Math.round(m);
  return NOTE_ES[((r % 12) + 12) % 12]! + (Math.floor(r / 12) - 1);
};
/** Guarda las dos últimas sesiones (unos 100 KB cada una). */
function saveSession(L: SessionLog, notes: number): void {
  if (L.trace.length < 40) return;
  try {
    const prev = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? '[]') as unknown[];
    const keep = [{ started: L.started, notes, gaps: L.gaps, trace: L.trace }, ...prev].slice(0, 5);
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(keep));
  } catch {
    /* sin almacenamiento o lleno: no pasa nada */
  }
}

/** Estado de la bola de un cantante entre fotogramas (ver KaraokeBall en el núcleo). */
type BallState = KaraokeBall;
/** Un cantante en un fotograma: su bola, su voz, su puntuación y sus colores de neón. */
interface Singer {
  key: 'me' | 'friend';
  ball: BallState;
  follow: VoiceFollower;
  scorer: SingScorer;
  trail: Trail[];
  rated: Set<number>;
  latency: number;
  hit: string;
  miss: string;
  voiced: boolean;
}
/* Modo juego: a menos de 1 semitono de la nota, la bola va sobre la barra (sin enseñar cada desafinación); más
   lejos, solo el exceso, a la mitad; y la mediana de 120 ms quita los picos sueltos. Simulador (3 canciones):
   erráticos 2/4/2 → 1/1/1, aceleración p95 −10 %, llegada a la nota +8 ms. */
/* «Mucho más ágil, ondas suaves, nada de saltos raros» (el usuario, 12-nov). Medido con karaoke-sim (4 canciones,
   mismo código), frente a la versión de la mañana (muelle 22, mediana 120):
   - muelle 40 y mediana 60 ms: llega a la nota en 92-108 ms (antes 192-225);
   - entrada directa a la barra (graceMs) y bola quieta mientras se confirma un salto (holdOnJump), tope de 3 st
     (maxOff) y aplastado 0,25: erráticos 0/0/1/0 (antes 0/2/4/2), bola en la barra 81-87 % (antes 61-74 %),
     «acierta con la bola fuera» 4-7 % (antes 13-21 %). La suavidad de las ondas la da la estela (abajo). */
/* Y «que la onda se mueva desde atrás, progresiva, que caiga justo en las notas» (el usuario): la bola sale hacia la
   nota siguiente con tiempo (160 ms + 30 ms por semitono de salto, como mucho el 60 % del tramo) en una curva en «S»
   y espera en la barra a que entre la voz (graceMs 250). Simulador: bola sobre la nota al empezar 53-78 % (antes
   11-31 %), picos de aceleración ÷2, erráticos 0/0/1/1 (igual). */
/* «Como un látigo: que suba despacio y baje despacio, que la ondulación salga de la cola y no haya cambios bruscos en
   la cabeza» (el usuario, 12-nov noche). Muelle blando (28) sin endurecerse al acertar (firm 0) y con tope de
   velocidad suave (softCap), y la «S» hacia la nota siguiente sale antes cuanto mayor es el salto (280 ms + 50 ms
   por semitono) y termina ~4/rigidez antes de la nota (leadFactor 4) para caer a tiempo. Simulador (4 canciones):
   picos de aceleración p99 −60 % (605-976 → 232-392), estela más suave, cae justo en la nota 65-86 % (antes
   53-77 %), erráticos 0/1/0/0; a cambio, algo menos de tiempo sobre la barra (sale antes, despacio). */
const newBall = (fit: { deadzone: number; offsetTau: number } = { deadzone: 1, offsetTau: 0.4 }): BallState =>
  new KaraokeBall({
    // Con la prueba de voz: si tu altura tiembla más, más margen sobre la barra y más suavizado (voiceSettings).
    deadzone: fit.deadzone,
    squash: 0.2,
    // 40 ms (antes 60): tu sesión de 202 s repetida, la bola a 0,97 st de tu voz (antes 1,08) y aciertos que se ven
    // estando desafinado 34 → 30 %, igual de suave; banco de 4 canciones igual.
    medianMs: 40,
    /* LA BOLA ES TU VOZ (followVoice): sube si cantas más agudo y baja si cantas más grave; cerca de la nota se posa
       en la barra con un imán suave (snap). Antes (modo juego) apenas se movía: en la sesión real del usuario seguía
       el 33 % de sus desvíos. Repetida esa sesión con el núcleo: sigue el 78 %, curvatura de la estela p99 60 → 40 y
       picos 27,9 → 18,9/min, con un muelle blando (16) y más suavizado dentro de la nota (minCutoff 0,2). */
    followVoice: true,
    snap: fit.deadzone * 0.5,
    minCutoff: 0.2,
    /* 26 (antes 16): «errores de sensibilidad, la bola» (14-nov-2026). Repetidas sus 3 últimas sesiones con el núcleo
       (scratchpad replay.mjs): la bola iba 280-360 ms detrás de su voz y seguía solo el 12-44 % de sus cambios de
       altura; con 26, 200-240 ms y 38-54 %, y a 1,0-1,2 st de su voz (antes 1,4-1,6). Sigue siendo una onda (dos
       muelles críticos, sin rebotes), algo más viva. */
    stiffness: 34,
    /* 34 y tope 60 (antes 26 y 45), 18-nov «más sensible a la voz»: repetidas sus sesiones (scratchpad ballsim.mjs) la
       bola va 108-125 ms detrás de su voz (antes 142-167) y a 0,8-1,3 st de ella (antes 0,95-1,5); sigue siendo una
       curva (dos muelles críticos con tope suave), algo más viva. */
    // Tope 45 st/s (antes 90): con el muelle más ágil, los cambios grandes daban tirones; banco (4 canciones, voz de
    // aficionado): saltos bruscos 9 → 0 y aceleración p99 −18 %, con solo ~10 ms más de retraso.
    vmax: 60,
    // La bola sigue la MELODÍA SUAVIZADA (melodyGuide: campana de 0,14 s, 0,36 s por delante), no nota a nota: las
    // notas rápidas y pegadas ya no la obligan a saltar arriba y abajo (esquinas). Simulador con voz de aficionado:
    // picos de la estela 33-84 → 19-62, curvatura p99 53-80 → 47-76; a cambio llega algo menos exacta a las notas
    // rápidas (cae justo 51-76 %).
    useGuide: true,
    softCap: true,
    firm: 0,
    holdOnJump: true,
    graceMs: 250,
    maxOff: 1.5,
    offsetTau: fit.offsetTau,
    anticipateMs: 280,
    anticipatePerSt: 50,
    leadFactor: 4,
  });
/** Con quién se canta: id, título, explicación e icono (trazo SVG). */
const SING_MODES = [
  ['solo', 'Solo', 'Con el micro del PC', 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 9a7 7 0 0 0 14 0M12 19v2'],
  ['phones', 'Móvil', 'Tu móvil como micro · hasta 2', 'M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5ZM11 18.5h2'],
  ['discord', 'Dúo online', 'Tu amigo por Discord', 'M4 14v-2a8 8 0 0 1 16 0v2M4 14a2 2 0 0 1 2-2h1v6H6a2 2 0 0 1-2-2v-2Zm16 0a2 2 0 0 0-2-2h-1v6h1a2 2 0 0 0 2-2v-2Z'],
] as const;
/** Colores del segundo cantante (tu amigo): oro y verde neón. */
const NEON2_HIT = '#ffd84a';
const NEON2_MISS = '#ff5ccd';
/** Retraso típico de una llamada de Discord, ida y vuelta (s): tu amigo canta lo que oye tarde. */
const FRIEND_LATENCY_DEFAULT = 0.35;
/** Colores de los juicios estilo osu! (pastel): 300 cielo, 100 menta, 50 melocotón, fallo rosa fuerte. */
const JUDGE_COLOR: Record<number, string> = { 300: '#bfe3ff', 100: '#a7e5d3', 50: '#e3dcef', 0: '#ff8a9a' };

/**
 * Práctica de canto como un karaoke: las notas de la canción pasan como barras sobre el vídeo
 * (oscurecido), tu voz es una bola con estela que nunca se corta, y al acertar una nota la bola
 * suelta pequeños fuegos artificiales y va rellenando la barra en dorado hasta completarla.
 * La octava no cuenta, así que vale para cualquier voz.
 *
 * Fluidez: la posición del audio llega a saltos, así que se lleva un reloj propio a 60 fps que se
 * corrige poco a poco. La voz pasa por tres filtros: mediana de lecturas, suavizado con zona muerta
 * (el vibrato no la hace temblar) y un muelle amortiguado para dibujarla. Los silencios cortos no
 * cuentan: la bola se queda donde estaba, atenuada, y la estela sigue unida.
 */
export function SingPractice({
  notes,
  lyrics,
  getPosition,
  getVideo,
  playing,
  onPlay,
  onPause,
  guide,
  onGuide,
  words,
  voiced,
  onSeek,
  getSongStream,
  title = '',
}: {
  /** El nombre de la canción (para la tabla de puntajes). */
  title?: string;
  /** Lo que suena de la canción (para quitarlo del sonido del PC al cantar con un amigo por Discord). */
  getSongStream?: () => MediaStream | null;
  /** Llevar la canción a un segundo (para «Otra vez»). */
  onSeek?: (t: number) => void;
  notes: [number, number, number, number][];
  lyrics: LyricLine[];
  getPosition: () => number;
  /** El vídeo, para dibujarlo de fondo. */
  getVideo?: () => HTMLVideoElement | null;
  playing: boolean;
  onPlay: () => void;
  onPause: () => void;
  /** Volumen de la voz original (0 = karaoke puro). */
  guide: number;
  onGuide: (v: number) => void;
  /** Palabras de la letra (con su momento) y cuándo suena la voz: dónde hay que cantar de verdad. */
  words?: { start: number; end: number }[];
  voiced?: ((t: number) => boolean) | null;
}) {
  const line: LineNote[] = useMemo(() => singTargets(vocalLine(notes), { words, voiced: voiced ?? undefined }), [notes, words, voiced]);
  const [level, setLevel] = useState<SingLevel>('media');
  /* Retraso extra de un móvil (wifi + colchón contra cortes): su voz llega más tarde que la del micro del PC, así
     que se juzga y se dibuja con ese retraso (si no, cada nota saldría tarde). Ajustable en la sala de móviles. */
  const [phoneLag, setPhoneLagState] = useState(() => {
    try {
      const v = Number(localStorage.getItem('imelody.karaoke.phoneLag'));
      return Number.isFinite(v) && v > 0 ? v : 0.15;
    } catch {
      return 0.15;
    }
  });
  const setPhoneLag = (v: number) => {
    setPhoneLagState(v);
    try {
      localStorage.setItem('imelody.karaoke.phoneLag', String(v));
    } catch {
      /* nada */
    }
  };
  const [phone1On, setPhone1On] = useState(false);
  const meLat = LATENCY + (phone1On ? phoneLag : 0);
  const scorer = useMemo(() => new SingScorer(line, level, meLat), [line, level, meLat]);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lyricsRef = useRef<HTMLDivElement>(null);
  const trail = useRef<Trail[]>([]);
  const particles = useRef<Particle[]>([]);
  const rings = useRef<Ring[]>([]);
  const popups = useRef<Popup[]>([]);
  const rated = useRef(new Set<number>());
  /** Tramos acertados de cada nota (s de la canción), para rellenarla y celebrarla al completarla. */
  const noteHits = useRef(new Map<number, [number, number][]>());
  const celebrated = useRef(new Set<number>());
  const shownScore = useRef(0);
  const clock = useRef({ pos: 0, at: 0 });
  /* 18-nov («la onda se resetea, los fotogramas se reinician, no es fluido»): VideoPanel pasa getVideo como una
     función NUEVA en cada render (≈1 vez/s cantando) y estaba en las dependencias del bucle de dibujo: el bucle
     entero se desmontaba y se volvía a montar, la cuerda (látigo) se aplanaba de golpe a la altura de la bola, las
     estrellas cambiaban de sitio y se repetía el fotograma de calentamiento. Ahora las funciones del padre se leen
     de una referencia, y la cuerda y el suavizado de la estela viven fuera del bucle (sobreviven a un remontaje). */
  const getPositionRef = useRef(getPosition);
  getPositionRef.current = getPosition;
  const getVideoRef = useRef(getVideo);
  getVideoRef.current = getVideo;
  const ropesRef = useRef(new Map<string, { y: Float64Array; hist: { t: number; y: number }[] }>());
  const trailFiltRef = useRef(new Map<string, { a: number; b: number } | null>());
  /** Tú: la bola de tu voz y cómo se sigue tu micro. */
  const vs = useRef<BallState>(newBall());
  /* Estilo osu!: notas ya juzgadas, juicios en pantalla, destellos, combo y energía. */
  const judged = useRef(new Set<number>());
  const judges = useRef<{ g: number; x: number; y: number; born: number }[]>([]);
  const hitFx = useRef<{ x: number; y: number; born: number; color: string }[]>([]);
  const osu = useRef({ combo: 0, best: 0, hp: 0.7, comboAt: 0, breakAt: 0, broken: 0 });
  const meFollow = useRef(new VoiceFollower());
  /** Registro de la sesión de canto (ver saveSession). */
  const sessionLog = useRef(newSessionLog());
  /* ---------- Cantar juntos: tu amigo por Discord (el sonido del PC) ---------- */
  const [duet, setDuet] = useState(false);
  const duetRef = useRef(duet);
  duetRef.current = duet;
  const [friendLatency, setFriendLatency] = useState(FRIEND_LATENCY_DEFAULT);
  const [phoneMode, setPhoneMode] = useState(false);
  const friendLat = phoneMode ? LATENCY + phoneLag : friendLatency;
  const friendScorer = useMemo(() => new SingScorer(line, level, friendLat), [line, level, friendLat]);
  const friendVs = useRef<BallState>(newBall());
  const friendFollow = useRef(new VoiceFollower());
  const friendTrail = useRef<Trail[]>([]);
  const friendRated = useRef(new Set<number>());
  const [friendSummary, setFriendSummary] = useState<SingResult | null>(null);
  const [friendHud, setFriendHud] = useState({ score: 0, combo: 0, accuracy: 0 });
  const friendShown = useRef(0);
  const friend = useFriendVoice((r) => feedVoice(friendFollow.current, friendGap.current, r, friendLat), () => getSongStream?.() ?? null);
  const [hud, setHud] = useState({ score: 0, combo: 0, accuracy: 0, pos: 0 });
  const [summary, setSummary] = useState<SingResult | null>(null);
  /** Puesto del último puntaje entre los de esta canción (1 = ¡récord!). */
  const [rankNow, setRankNow] = useState(0);
  const [active, setActive] = useState(false);
  /* Dyli en estampas: mientras cantas está escondido en su huevo y asoma aquí un momento (imagen quieta ya pintada:
     no gasta fotogramas). Prioridad: rachas y racha rota mandan; la nota perfecta solo si no ha salido hace poco. */
  const dyliRef = useRef<HTMLImageElement>(null);
  const dyliShownAt = useRef(-1e9);
  const showDyli = useCallback((pose: DyliPose, important: boolean) => {
    const img = dyliRef.current;
    if (!LYRA_ENABLED) return;
    const now = performance.now();
    if (!img || now - dyliShownAt.current < (important ? 1200 : 6000)) return;
    dyliShownAt.current = now;
    img.src = dyliPictureURL(Math.round(DYLI_PX * Math.min(2, window.devicePixelRatio || 1)), pose);
    // Solo opacidad y escala: lo hace el compositor, sin tocar el dibujo del karaoke.
    img.getAnimations().forEach((a) => a.cancel());
    img.animate(
      [
        { opacity: 0, transform: 'translateY(14px) scale(0.6)' },
        { opacity: 1, transform: 'translateY(0) scale(1.06)', offset: 0.14 },
        { opacity: 1, transform: 'scale(1)', offset: 0.22 },
        { opacity: 1, transform: 'scale(1)', offset: 0.8 },
        { opacity: 0, transform: 'translateY(6px) scale(0.92)' },
      ],
      { duration: 1700, easing: 'ease-out' },
    );
  }, []);
  // Cantando, Dyli casi se congela (el karaoke necesita todos los fotogramas).
  useEffect(() => {
    if (!active) return;
    mascot.focus(true);
    // Y el oído de Dyli (en su ventana) se calla mientras cantas: el micro es del karaoke y Whisper le quitaba CPU.
    const beat = () => {
      try {
        localStorage.setItem(KARAOKE_ACTIVE_KEY, String(Date.now()));
      } catch {
        /* sin almacenamiento */
      }
    };
    beat();
    karaokeSignalChanged();
    // Las estampas de Dyli se pintan ya (una vez, en 3D) para que mostrarlas al cantar no cueste nada.
    const pre = window.setTimeout(() => {
      const px = Math.round(DYLI_PX * Math.min(2, window.devicePixelRatio || 1));
      if (LYRA_ENABLED) for (const p of ['happy', 'laugh', 'sad', 'cry', 'wow'] as const) dyliPictureURL(px, p);
    }, 50);
    const id = window.setInterval(beat, 4000);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(pre);
      try {
        localStorage.removeItem(KARAOKE_ACTIVE_KEY);
      } catch {
        /* nada */
      }
      karaokeSignalChanged();
      mascot.focus(false);
    };
  }, [active]);
  const [fullscreen, setFullscreen] = useState(false);
  /** Panel «Micrófono y voz» (antes tres tarjetas fijas bajo el escenario). */
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [recordVoice, setRecordVoice] = useState(recordVoiceOn);
  const songEnd = line.length ? line[line.length - 1]![1] : 0;
  /** El récord de esta canción (se recalcula al acabar cada intento). */
  const best = useMemo(() => songBest(title || 'Canción'), [title, summary]);

  const range = useMemo(() => {
    const ms = line.map((n) => n[2]).sort((a, b) => a - b);
    if (!ms.length) return { lo: 55, hi: 72 };
    const lo = ms[Math.floor(ms.length * 0.03)]! - 3;
    const hi = ms[Math.floor(ms.length * 0.97)]! + 3;
    return hi - lo < 12 ? { lo: lo - (12 - (hi - lo)) / 2, hi: hi + (12 - (hi - lo)) / 2 } : { lo, hi };
  }, [line]);

  /* ¿Voz o canción colada? Tu micro: primero por espectro (SongBleedGate, en useVoiceInput) y además por nivel,
     aprendido en los huecos con un percentil bajo (0,2: si cantas en los huecos no lo aprende como canción).
     Medido en la app: la voz original como micro, 0 lecturas tiradas; la canción colándose a todo volumen sola,
     cada filtro por separado dejaba pasar ~20-34 %. */
  const meGap = useRef(new GapGate(8, 500, -50, 0.2));
  // Tu amigo: margen menor (su voz llega por Discord más baja) y percentil bajo (charla en los huecos).
  const friendGap = useRef(new GapGate(6, 500, -50, 0.3));
  const gateReading = (g: GapGate, r: VoiceReading, latency: number): VoiceReading => {
    if (r.refDb === undefined) return r;
    const p = clock.current.pos - latency;
    // Hueco: ni una nota ahora ni a punto de empezar/acabar (con margen para quien entra un poco antes).
    const inGap = noteAt(line, p) < 0 && noteAt(line, p + 0.4) < 0 && noteAt(line, p - 0.3) < 0;
    const ok = g.pass(r.level, r.refDb, inGap);
    return ok || r.midi === null ? r : { ...r, midi: null };
  };
  /* Tu octava de partida: la de tu prueba de voz («aaa») frente a la altura media de la canción (una voz grave suele
     cantar una octava por debajo); luego se ajusta sola con tus lecturas. */
  const songMid = useMemo(() => {
    const ms = line.map((n) => n[2]).sort((a, b) => a - b);
    return ms.length ? ms[ms.length >> 1]! : null;
  }, [line]);
  /* Tu filtro de voz (tutorial de voz, voiceCoach.ts): tu registro, los errores del detector contigo, tu octava
     frente a la canción y cuánto se cuela por altavoces o auriculares. */
  const [voiceFilter, setVoiceFilter] = useState<VoiceFilter | null>(() => {
    try {
      const f = JSON.parse(localStorage.getItem(VOICE_FILTER_KEY) ?? 'null') as VoiceFilter | null;
      return f?.version === 1 ? f : null;
    } catch {
      return null;
    }
  });
  const voiceFilterRef = useRef(voiceFilter);
  voiceFilterRef.current = voiceFilter;
  const [listenMode, setListenModeState] = useState<ListenMode>(() => {
    try {
      return localStorage.getItem(LISTEN_KEY) === 'headphones' ? 'headphones' : 'speakers';
    } catch {
      return 'speakers';
    }
  });
  const listenModeRef = useRef(listenMode);
  listenModeRef.current = listenMode;
  const setListenMode = (m: ListenMode) => {
    setListenModeState(m);
    try {
      localStorage.setItem(LISTEN_KEY, m);
    } catch {
      /* nada */
    }
  };
  /** Última altura tuya aceptada por el filtro (en tu registro) y cuándo: para seguir la continuidad. */
  const meRawPrev = useRef<{ m: number; at: number } | null>(null);
  const startOct = (() => {
    // Con el tutorial hecho: la octava medida cantando con la canción.
    if (voiceFilter?.songOctave != null) return -voiceFilter.songOctave;
    try {
      const p = JSON.parse(localStorage.getItem('imelody.sing.voiceProfile') ?? 'null') as { holdMidi?: number | null } | null;
      return p?.holdMidi != null && songMid !== null ? Math.round((songMid - p.holdMidi) / 12) : 0;
    } catch {
      return 0;
    }
  })();
  const startOctRef = useRef(startOct);
  startOctRef.current = startOct;
  const meOct = useRef(new OctaveShift(startOct));
  const friendOct = useRef(new OctaveShift(0));
  /** Lectura → ¿voz o canción colada? → a la octava de la canción → al seguidor de ese cantante. */
  const feedVoice = (f: VoiceFollower, g: GapGate | null, r: VoiceReading, latency: number) => {
    const gated = g ? gateReading(g, r, latency) : r;
    if (f === meFollow.current) {
      const L = sessionLog.current;
      L.lastRaw = r.midi === null ? null : Math.round(r.midi * 100) / 100;
      L.lastBlocked = !!r.blocked || (r.midi !== null && gated.midi === null);
      L.lastLevel = r.level;
      L.lastRef = r.refDb === undefined ? null : Math.round(r.refDb);
    }
    const t = clock.current.pos - latency;
    let midi = gated.midi;
    // Tu filtro de voz: la lectura llevada a tu registro (o descartada si no cabe: no eres tú).
    const vf = voiceFilterRef.current;
    if (f === meFollow.current && vf && midi !== null) {
      const nowMs = performance.now();
      const prev = meRawPrev.current && nowMs - meRawPrev.current.at < 600 ? meRawPrev.current.m : null;
      midi = filterReading(midi, vf, prev);
      if (midi !== null) meRawPrev.current = { m: midi, at: nowMs };
    }
    if (midi !== null) {
      // Tu octava respecto a la canción, aprendida y aplicada IGUAL a todas las lecturas (ver OctaveShift): la voz no
      // salta de octava a mitad de una nota (los «teletransportes» de la bola).
      const oct = f === meFollow.current ? meOct.current : friendOct.current;
      const nNow = noteAt(line, t);
      oct.feed(midi, nNow >= 0 ? line[nNow]![2] : null);
      midi += 12 * oct.shift();
      const refs = octaveRefs(line, t);
      // La octava de lo que ya cantabas si sigue cerca de la nota que toca; si no, la de las notas cercanas.
      // Con tu octava ya aplicada, solo se corrige lo claramente erróneo (a más de 9 st de las notas; antes 7): si no,
      // esa corrección deshacía la octava aprendida y la bola saltaba igual (sesión real: 65 → 53 con la nota en 57).
      midi = foldReading(midi, f.stable, refs, 9);
    }
    const ni = noteAt(line, t);
    f.feed({ midi }, performance.now(), ni >= 0 ? line[ni]![2] : null);
  };
  /* ---------- Micrófonos móviles («Dyli Mic»): el móvil 1 canta en tu lugar y el móvil 2 es el dúo ---------- */
  const [phoneRoom, setPhoneRoom] = useState<{ code: string; ips: string[]; webPort: number | null } | null>(null);
  const [phones, setPhones] = useState<PhonePlayer[]>([]);
  const phonesRef = useRef(phones);
  phonesRef.current = phones;
  const [phoneLevels, setPhoneLevels] = useState<Record<number, number>>({});
  useEffect(() => {
    const b = phoneBridge();
    if (!b) return undefined;
    void b.status().then((st) => {
      if (st) {
        setPhoneRoom({ code: st.code, ips: st.ips, webPort: st.webPort });
        setPhones(st.players);
      }
    });
    return b.onPlayers((list) => {
      for (const p of list) phoneMics.setRate(p.player, p.rate);
      setPhones(list);
    });
  }, []);
  useEffect(() => {
    if (!phoneRoom) return undefined;
    phoneMics.listen();
    const id = window.setInterval(() => setPhoneLevels(Object.fromEntries(phoneMics.levels)), 80);
    return () => window.clearInterval(id);
  }, [phoneRoom]);
  const [roomError, setRoomError] = useState<string | null>(null);
  const openPhoneRoom = async () => {
    setRoomError(null);
    const b = phoneBridge();
    if (!b) {
      setRoomError('Los móviles como micro solo funcionan en la app de escritorio.');
      return;
    }
    try {
      const r = await b.open();
      if (r) setPhoneRoom({ code: r.code, ips: r.ips, webPort: r.webPort });
      else setRoomError('No se pudo abrir la sala para los móviles. Prueba otra vez.');
    } catch {
      setRoomError('No se pudo abrir la sala para los móviles (¿otro programa usa los puertos 47777-47779?).');
    }
  };
  const closePhoneRoom = async () => {
    await phoneBridge()?.close();
    setPhoneRoom(null);
    setPhones([]);
    phoneMics.reset();
  };
  const phoneOf = (n: number) => phonesRef.current.find((p) => p.player === n) ?? null;
  useEffect(() => {
    if (!active) setPhone1On(phones.some((p) => p.player === 1));
  }, [phones, active]);
  useEffect(() => {
    if (!active) setPhoneMode(!!phoneRoom);
  }, [phoneRoom, active]);
  useEffect(() => {
    if (!phoneRoom) return undefined;
    const id = window.setInterval(() => {
      void phoneBridge()
        ?.status()
        .then((st) => {
          if (!st) return;
          setPhoneRoom((cur) => (cur && (cur.ips.join() !== st.ips.join() || cur.webPort !== st.webPort) ? { code: st.code, ips: st.ips, webPort: st.webPort } : cur));
        });
    }, 4000);
    return () => window.clearInterval(id);
  }, [!!phoneRoom]);
  /** Nombres de quien canta: el del móvil, o el escrito para el micro del PC; el dúo, el del segundo móvil. */
  const [pcName, setPcName] = useState(pcSingerName);
  const singerName = phones.find((p) => p.player === 1)?.name ?? pcName;
  const duoName = phones.find((p) => p.player === 2)?.name ?? 'Tu amigo';
  /** Con quién se canta: solo (micro del PC), con móviles (sala abierta) o dúo por Discord. */
  const singMode: 'solo' | 'phones' | 'discord' = phoneRoom ? 'phones' : duet ? 'discord' : 'solo';
  const chooseMode = async (m: 'solo' | 'phones' | 'discord') => {
    if (m === 'phones') {
      setDuet(false);
      if (!phoneRoom) await openPhoneRoom();
      return;
    }
    if (phoneRoom) await closePhoneRoom();
    setDuet(m === 'discord');
  };
  /** La página del micrófono (la primera dirección es la de la wifi de casa), con el código ya puesto. */
  const phoneUrl = phoneRoom?.webPort && phoneRoom.ips[0] ? `https://${phoneRoom.ips[0]}:${phoneRoom.webPort}/?c=${phoneRoom.code}` : null;
  const voice = useVoiceInput((r) => feedVoice(meFollow.current, meGap.current, r, meLat), {
    getBleed: () => voiceFilterRef.current?.bleed[listenModeRef.current] ?? null,
    getReference: () => getSongStream?.() ?? null,
    getStream: () => (phoneOf(1) ? phoneMics.stream(1) : null),
  });
  // Nombre de la canción para la grabación opcional de tu voz.
  const setRecordLabel = voice.setRecordLabel;
  useEffect(() => setRecordLabel(title || 'Canción'), [title, setRecordLabel]);

  // La bola se ajusta a tu voz (prueba de voz): se rehace al cambiar el perfil, fuera de la canción.
  const fit = useMemo(() => voiceSettings(voice.profile), [voice.profile]);
  useEffect(() => {
    if (!active) vs.current = newBall(fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit]);
  /** Prueba de voz en curso: segundos transcurridos (null si no hay prueba). */
  const [testing, setTesting] = useState<number | null>(null);
  const runVoiceTest = async () => {
    setTesting(0);
    try {
      await voice.calibrate((secs) => setTesting(secs));
    } finally {
      setTesting(null);
    }
  };
  const [coaching, setCoaching] = useState(false);
  const meters = useInputMeters(!active && !phone1On && testing === null && !coaching, voice.deviceLabel);

  const restart = () => {
    meOct.current = new OctaveShift(startOctRef.current);
    friendOct.current = new OctaveShift(0);
    sessionLog.current = newSessionLog();
    scorer.reset();
    meGap.current.reset();
    friendGap.current.reset();
    judged.current.clear();
    judges.current = [];
    hitFx.current = [];
    osu.current = { combo: 0, best: 0, hp: 0.7, comboAt: 0, breakAt: 0, broken: 0 };
    friendScorer.reset();
    friendTrail.current = [];
    friendRated.current.clear();
    friendShown.current = 0;
    setFriendSummary(null);
    trail.current = [];
    particles.current = [];
    rings.current = [];
    rated.current.clear();
    noteHits.current.clear();
    celebrated.current.clear();
    popups.current = [];
    shownScore.current = 0;
    setSummary(null);
  };
  useEffect(restart, [scorer]);

  const startSinging = async () => {
    // «Otra vez» (o empezar ya pasado el final): la canción vuelve al principio. Antes seguía donde
    // estaba, después de la última nota, y el resumen volvía a salir al instante.
    const from = line.length ? Math.max(0, line[0]![0] - 3) : 0;
    if (summary || getPosition() > songEnd - 1) {
      onPause();
      onSeek?.(from);
      clock.current = { pos: from, at: performance.now() };
    }
    restart();
    setActive(true);
    await voice.start();
    // Sin micro (no hay ninguno, o está ocupado) no se empieza: si no, la canción sonaba sin bola y todo quedaba
    // bloqueado hasta pulsar ■. El aviso de por qué queda debajo.
    if (!voice.isListening()) {
      setActive(false);
      return;
    }
    // Cantando juntos: el segundo móvil si lo hay; si no, el sonido del PC (donde llega tu amigo por Discord).
    if (phoneOf(2)) await friend.start(phoneMics.stream(2));
    else if (duet) await friend.start();
    onPlay();
  };
  const stopSinging = () => {
    saveSession(sessionLog.current, line.length);
    setActive(false);
    voice.stop();
    friend.stop();
    onPause();
  };

  useEffect(() => {
    const onFs = () => setFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen?.();
  };

  useEffect(() => {
    let raf = 0;
    let lastHud = 0;
    let lastFrame = performance.now();
    const glowOf = (c: string) => (GLOW_CACHE[c] ??= makeGlow(c));
    // Dyli como bola: sus fotogramas se pintan una vez aquí (después, cada fotograma solo copia una imagen).
    let dyliFrames: DyliBallFrames | null = null;
    try {
      // Sin Lyra (mascot/lyra.ts), la bola de neón de siempre.
      dyliFrames = LYRA_ENABLED ? dyliBallFrames(Math.round(DYLI_BALL * Math.min(2, window.devicePixelRatio || 1))) : null;
    } catch {
      dyliFrames = null;
    }
    const rim = SKIN_PALETTE[getDyliSkin()].rimA;
    const dyliTrail = '#' + rim.map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, '0')).join('');
    /** Fondo de estrellas: posición (0-1) y profundidad (las cercanas brillan más y van más rápido). */
    let bgCache: HTMLCanvasElement | null = null;
    const gradCache = new Map<string, CanvasGradient>();
    let gradW = 0;
    /** Pantallas muy rápidas (>165 Hz): se dibuja un refresco sí y otro no (~115 fps estables). */
    let skip = false;
    let halve = false;
    let frameAvg = 16;
    let lastLyrics = 0;
    let lastRaf = performance.now();
    let debugOn = false;
    try {
      debugOn = localStorage.getItem('imelody.debug') === '1';
    } catch {
      /* sin almacenamiento */
    }
    let wordsLine: Element | null = null;
    let wordEls: { el: HTMLElement; s: number; e: number; last: number }[] = [];
    let fontFamily = '';
    /** El primer fotograma pinta, invisibles, todos los textos, brillos y la viñeta de la racha: así se crean y se suben
        a la tarjeta gráfica al empezar, no en mitad de la canción al llegar a 10 seguidas (medido: parón de ~300 ms). */
    let warmFrame = true;
    const stars = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), z: 0.15 + Math.random() * 0.85 }));
    /** Cuándo empezó la última nota (el láser y el horizonte destellan con ella). */
    let beatFlash = 0;
    let lastNi = -1;
    /* La fórmula de los juegos de ritmo: cada acierto se nota al momento, la racha sube de nivel con un aviso
       grande (10, 25, 50…) y con racha el escenario entero «entra en fiebre» (brilla, late y las estrellas
       corren más); al fallar se apaga. Así siempre hay una meta a un paso. */
    /* La estela se suaviza AL GUARDAR cada punto (dos etapas de 50 ms, sin mirar al futuro) y luego ya no cambia:
       antes se re-suavizaba entera en cada fotograma y el tramo junto a la bola cambiaba de forma sin parar
       (se veía «ondular» muy rápido). Ahora cada punto, una vez pintado, se queda quieto. */
    const trailFilt = trailFiltRef.current;
    /* La estela como CUERDA (lo que pidió el usuario, con imágenes de ondas de referencia: un látigo, «que se mueva
       entera», ondas largas y redondas como la roja, recta y quieta al sostener una nota). La punta va atada a la
       bola (tu voz); cada trozo sigue al de delante con un retraso suave, así cada cambio de nota viaja como una onda
       redonda hasta la cola (~0,5 s) y se calma sin rebotes; al sostener la nota la cuerda queda recta. Antes la estela era el historial congelado: solo se movía la punta («un punto de ancla»). */
    const ROPE_N = 48;
    /** Retraso de cada trozo respecto al de delante (s): el movimiento llega a la cola en ~0,5 s y la cuerda queda
        recta ~1,25 s después de sostener la nota. Con una voz que sube y baja salen 1-2 ondas largas y redondas. */
    /* 14-nov: la cadena de muelles (cada trozo siguiendo al de delante) DIFUMINABA: una onda corta se apagaba a mitad
       de camino («la onda no termina en la cola») y en un cambio grande toda la cuerda iba a la vez a la nueva altura
       («se teletransporta»). Ahora es un látigo de verdad: cada trozo repite lo que hizo la bola hace un instante
       (más cerca de la cola, más tiempo), así cada onda viaja ENTERA de la bola a la cola sin perderse ni saltar.
       La onda tarda ROPE_TRAVEL en llegar a la cola (más rápido que el desplazamiento de las barras, así se ve como
       un látigo y no como un rastro quieto); al sostener una nota la cuerda queda recta ese tiempo después. */
    const ROPE_TRAVEL = 0.9;
    /* 17-nov («lag en el látigo, algo raro en la punta, la onda no sale entera»): la altura entraba al látigo con un
       suavizado propio de 50 ms y, para no separarse de la bola, el último 10 % se doblaba en RECTA hacia ella. Eso era
       (1) un retraso extra de 50 ms entre la bola y todo el cuerpo (cada cresta ~40 px corrida) y (2) una palanca rígida
       con esquina en la punta (el nodo junto a la bola, de media 4,5 px fuera de donde estuvo la bola). La bola ya es una
       curva suave (dos muelles críticos con tope suave), así que el látigo repite SU trayectoria tal cual: la onda nace
       en la bola y viaja entera hasta la cola. Medido (scratchpad rope.mjs): desvío en la punta 4,5 → 0 px. */
    const ropes = ropesRef.current;
    /* 14-nov: `now` es la hora del fotograma (la de requestAnimationFrame, la misma que `dt`), no performance.now():
       esa cambia según lo que tarde el resto del dibujo, y como la onda corre ~1700 px/s, 2 ms de diferencia entre
       fotogramas la movían 3-4 px adelante y atrás: un temblor que se veía como «la onda no termina / se traba». */
    const stepRope = (key: string, head: number, dt: number, now: number) => {
      let r = ropes.get(key);
      if (!r) {
        r = { y: new Float64Array(ROPE_N).fill(head), hist: [{ t: now - ROPE_TRAVEL - 0.1, y: head }] };
        ropes.set(key, r);
      }
      void dt;
      const last = r.hist[r.hist.length - 1]!;
      if (now > last.t) r.hist.push({ t: now, y: head });
      else last.y = head;
      // Se recorta por bloques (shift uno a uno movía ~110 elementos por fotograma).
      let cut = 0;
      while (cut < r.hist.length - 2 && r.hist[cut + 1]!.t < now - ROPE_TRAVEL - 0.1) cut++;
      if (cut > 32) r.hist.splice(0, cut);
      // Altura de la bola (suavizada) en el instante `when`, interpolada en el historial.
      const H = r.hist;
      let j = H.length - 1;
      const at = (when: number) => {
        while (j > 0 && H[j - 1]!.t > when) j--;
        while (j < H.length - 1 && H[j]!.t < when) j++;
        const b = H[j]!;
        const a = H[Math.max(0, j - 1)]!;
        if (when <= a.t) return a.y;
        if (when >= b.t || b.t === a.t) return b.y;
        return a.y + ((b.y - a.y) * (when - a.t)) / (b.t - a.t);
      };
      const n = ROPE_N;
      for (let i = n - 1; i >= 0; i--) {
        const u = (n - 1 - i) / (n - 1); // 0 en la bola, 1 en la cola
        r.y[i] = at(now - u * ROPE_TRAVEL);
      }
      return r;
    };
    let fever = 0;
    let lastTier = 0;
    const banners: { text: string; born: number; sub: string }[] = [];
    const TIERS: [number, string, string][] = [
      [10, '¡En racha!', '10 notas seguidas'],
      [25, '¡Imparable!', '25 notas seguidas'],
      [50, '¡Leyenda!', '50 notas seguidas'],
      [100, '¡Increíble!', '100 notas seguidas'],
    ];

    /** Fuegos artificiales en forma de mariposa: cuatro lóbulos simétricos alrededor de la bola. */
    const butterfly = (bx: number, by: number, n: number, power: number) => {
      const turn = Math.random() * Math.PI;
      for (let k = 0; k < n; k++) {
        const th = (k / n) * Math.PI * 2 + turn;
        const lobe = 0.35 + Math.abs(Math.sin(2 * th)) * 0.9;
        const sp = power * lobe * (0.75 + Math.random() * 0.4);
        particles.current.push({
          x: bx,
          y: by,
          vx: Math.cos(th) * sp,
          vy: Math.sin(th) * sp,
          life: 1,
          decay: 1.5 + Math.random() * 0.8,
          size: 2 + Math.random() * 1.6,
          color: BURST_COLORS[(k + Math.floor(turn * 3)) % BURST_COLORS.length]!,
        });
      }
    };
    /** Al completar una nota: una explosión grande con onda expansiva. */
    const peony = (bx: number, by: number) => {
      butterfly(bx, by, 26, 190);
      for (let k = 0; k < 10; k++) {
        const th = Math.random() * Math.PI * 2;
        const sp = 40 + Math.random() * 60;
        particles.current.push({ x: bx, y: by, vx: Math.cos(th) * sp, vy: Math.sin(th) * sp, life: 1, decay: 0.9, size: 1.6, color: '#fff3c4' });
      }
      rings.current.push({ x: bx, y: by, age: 0, color: '#f7f5f0' });
    };

    /* Textos como imágenes: cada texto (fuente + color) se pinta UNA vez en un lienzo aparte y luego solo se copia,
       escalado. Antes el aviso de racha, los «300» y el combo se escribían con un tamaño de letra distinto en cada
       fotograma (el rebote): la tarjeta gráfica tenía que volver a dibujar y subir cada letra en cada tamaño, y con
       la racha (aviso + fiebre) caían fotogramas de 75-350 ms con el hilo principal casi parado (medido). */
    const sprites = SPRITE_CACHE;
    const SPRITE_PAD = 4;
    const textSprite = (text: string, font: string, color: string): Sprite => {
      const key = `${font}|${color}|${text}`;
      let s = sprites.get(key);
      if (s) return s;
      if (sprites.size > 160) sprites.clear();
      const c = document.createElement('canvas');
      const g = c.getContext('2d')!;
      g.font = font;
      const m = g.measureText(text);
      const asc = Math.ceil(m.actualBoundingBoxAscent) + SPRITE_PAD;
      const w = Math.ceil(m.width) + SPRITE_PAD * 2;
      const h = asc + Math.ceil(m.actualBoundingBoxDescent) + SPRITE_PAD;
      // A más resolución que la pantalla: el rebote lo agranda hasta ×1,25 sin verse borroso.
      const R = Math.min(2, window.devicePixelRatio || 1) * 1.3;
      c.width = Math.ceil(w * R);
      c.height = Math.ceil(h * R);
      g.scale(R, R);
      g.font = font;
      g.fillStyle = color;
      g.textBaseline = 'alphabetic';
      g.fillText(text, SPRITE_PAD, asc);
      s = { c, w, h, asc };
      sprites.set(key, s);
      return s;
    };
    /** Copia un texto ya pintado: (x, y) es la línea base, como fillText; `align` como textAlign. */
    const drawText = (c2: CanvasRenderingContext2D, s: Sprite, x: number, y: number, scale = 1, align: 'left' | 'center' = 'left') => {
      const w = s.w * scale;
      const left = align === 'center' ? x - w / 2 : x - SPRITE_PAD * scale;
      c2.drawImage(s.c, left, y - s.asc * scale, w, s.h * scale);
    };

    /** Un acierto (300/100/50): sube la racha y, al pasar de 10/25/50/100, el aviso grande y los fuegos. */
    const onHit = (g: number, jx: number, jy: number, nowMs: number) => {
      const O = osu.current;
      O.combo++;
      O.best = Math.max(O.best, O.combo);
      const tier = TIERS.filter(([n]) => O.combo >= n).length;
      if (tier > lastTier) {
        lastTier = tier;
        showDyli(tier >= 2 ? 'laugh' : 'happy', true);
        const [, text, sub] = TIERS[tier - 1]!;
        banners.push({ text, sub, born: nowMs });
        rings.current.push({ x: jx, y: jy, age: 0, color: '#a7e5d3' });
        butterfly(jx, jy, 34, 230);
      }
      O.comboAt = nowMs;
      O.hp = Math.min(1, O.hp + (g === 300 ? 0.07 : g === 100 ? 0.04 : 0.015));
      hitFx.current.push({ x: jx, y: jy, born: nowMs, color: JUDGE_COLOR[g]! });
    };
    // Diagnóstico (solo con «imelody.debug» = 1): simular aciertos para medir los avisos de racha y la fiebre.
    if (debugOn) (window as unknown as { __imelodyHit?: (n: number) => void }).__imelodyHit = (n) => {
      for (let k = 0; k < n; k++) onHit(300, 400, 200, performance.now());
    };

    const draw = (nowMs: number) => {
      raf = requestAnimationFrame(draw);
      // En pantallas de más de 165 Hz se dibuja un refresco sí y otro no: el movimiento sigue igual de
      // regular (~115 fps) y la tarjeta gráfica hace la mitad de trabajo (era lo que daba tirones).
      const gap = nowMs - lastRaf;
      lastRaf = nowMs;
      if (gap > 0 && gap < 100) frameAvg = frameAvg * 0.95 + gap * 0.05;
      // Con margen (entra por debajo de 5,5 ms y sale por encima de 6,5): a ~165 Hz la media rondaba los 6 ms y se
      // alternaba entre dibujar todos los refrescos y uno sí y otro no, a tirones.
      if (halve ? frameAvg > 6.5 : frameAvg < 5.5) halve = !halve;
      if (halve) {
        skip = !skip;
        if (skip) return;
      } else skip = false;
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrame) / 1000));
      lastFrame = nowMs;
      const canvas = canvasRef.current;
      if (!canvas) return;
      // Resolución con tope (1,25×): en pantallas de alta densidad se pintaban el doble de píxeles por
      // fotograma sin que se note la diferencia en un escenario que se mueve.
      const dpr = Math.min(1.25, window.devicePixelRatio || 1);
      const W = canvas.clientWidth;
      const H = canvas.clientHeight;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
      }
      // Sin transparencia (el fondo siempre se pinta entero) y «desincronizado»: menos trabajo de
      // composición y menos retraso hasta la pantalla.
      const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true }) as CanvasRenderingContext2D | null;
      if (!ctx) return;
      if (!fontFamily) fontFamily = getComputedStyle(canvas).fontFamily;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Reloj suave: avanza solo a 60 fps y se acerca poco a poco a la posición real del audio.
      const actual = getPositionRef.current();
      let pos: number;
      if (!playing) pos = actual;
      else {
        const predicted = clock.current.pos + dt;
        // La corrección depende del tiempo, no del número de fotogramas: con pantallas de 144-180 Hz,
        // corregir un 6 % por fotograma era corregir muy a menudo y se notaban temblores.
        pos = Math.abs(actual - predicted) > 0.35 ? actual : predicted + (actual - predicted) * (1 - Math.exp(-dt / 0.6));
      }
      // Rebobinar: la puntuación vuelve a empezar desde ahí.
      if (pos < clock.current.pos - 1) restart();
      const advanced = Math.max(0, pos - clock.current.pos);
      clock.current = { pos, at: nowMs };

      const top = 28;
      const bottom = H - 118; // la letra va abajo, encima del lienzo
      const pxPerSec = W / (PAST + FUTURE);
      const x = (tt: number) => (tt - pos + PAST) * pxPerSec;
      // Notas, rellenos y juicios van en el tiempo de la VOZ (lo que se puntúa, con el retraso del micro):
      // así la barra que pasa bajo la bola es justo la que se está puntuando. Antes se dibujaban en el de
      // la canción y, al cambiar de nota, la bola parecía estar en la siguiente mientras puntuaba la anterior.
      const xs = (tt: number) => x(tt + meLat);
      const yOf = (m: number) => bottom - ((m - range.lo) / (range.hi - range.lo)) * (bottom - top);
      // --- Cada cantante: lectura → suavizado → acierto con histéresis → muelle ---
      // Tú siempre; al cantar juntos, también tu amigo (con el retraso de la llamada).
      const singers: Singer[] = [{ key: 'me', ball: vs.current, follow: meFollow.current, scorer, trail: trail.current, rated: rated.current, latency: meLat, hit: NEON_HIT, miss: NEON_MISS, voiced: false }];
      if (duetRef.current || phoneOf(2)) singers.push({ key: 'friend', ball: friendVs.current, follow: friendFollow.current, scorer: friendScorer, trail: friendTrail.current, rated: friendRated.current, latency: friendLat, hit: NEON2_HIT, miss: NEON2_MISS, voiced: false });
      for (const S of singers) {
        const v = S.ball;
        const sref = pos - S.latency;
        const sni = noteAt(line, sref);
        const snote = sni >= 0 ? line[sni]! : null;
        // Antes de mover la bola: ¿estaba sobre la barra? (así se rellena la nota acertada, como se ve).
        // (Saliendo ya hacia la siguiente, a propósito, también cuenta.)
        const onBar = !!snote && v.onBar(snote[2]);
        // Notas de adorno muy cortas (< 0,2 s): la bola no baja/sube a por ellas (hacía una «V»); se desliza hacia la
        // siguiente nota larga. Se siguen puntuando igual.
        const longNote = snote && snote[1] - snote[0] >= 0.2 ? snote : null;
        const next = longNote ? null : line.find((n) => n[0] > sref && n[1] - n[0] >= 0.2) ?? line.find((n) => n[1] > sref);
        // La nota larga que viene, para salir hacia ella con tiempo (como mucho el 60 % del tramo desde que empezó la
        // nota actual o terminó la anterior: la nota de ahora se ve un rato antes de irse).
        const upcoming = line.find((n) => n[0] > sref && n[1] - n[0] >= 0.2);
        let fromEdge = longNote ? longNote[0] : sref - 1;
        if (!longNote) for (const n of line) {
          if (n[0] > sref) break;
          if (n[1] <= sref) fromEdge = n[1];
        }
        v.update({
          guideMidi: melodyGuide(line, sref, 0.14, 0.36),
          next: upcoming
            ? { midi: upcoming[2] + (S.key === 'friend' ? -0.6 : 0), inMs: (upcoming[0] - sref) * 1000, maxLeadMs: Math.max(0, (upcoming[0] - fromEdge) * 600) }
            : null,
          nowMs,
          dt,
          follow: S.follow,
          noteMidi: longNote ? longNote[2] : null,
          restMidi: (longNote ? longNote[2] : next ? next[2] : (range.lo + range.hi) / 2) + (S.key === 'friend' ? -0.6 : 0),
          scoring: active && playing,
          score: (pitch) => S.scorer.update(pos, pitch).hit,
        });
        const isVoiced = v.voiced;
        S.voiced = isVoiced;
        if (active && playing) {
          // Rellenar la nota acertada (la acierte quien la acierte).
          if (v.scoreHit && onBar && sni >= 0) {
            const segs = noteHits.current.get(sni) ?? [];
            const last = segs[segs.length - 1];
            if (last && sref - last[1] < 0.15) last[1] = sref;
            else segs.push([sref, sref]);
            noteHits.current.set(sni, segs);
          }
          S.scorer.phraseList.forEach((ph, p) => {
            if (S.rated.has(p) || sref < ph.end + 0.15) return;
            S.rated.add(p);
            const acc = S.scorer.phraseAccuracy(p);
            if (acc === null) return;
            const rating = ratePhrase(acc);
            const who = singers.length > 1 ? (S.key === 'me' ? 'Tú: ' : 'Amigo: ') : '';
            // Solo, las notas se juzgan una a una (estilo osu!); a dúo, además, cada frase con su nombre.
            if (singers.length > 1) popups.current.push({ text: who + RATING_LABEL[rating], color: RATING_COLOR[rating]!, born: nowMs, row: S.key === 'friend' ? 1 : 0 });
          });
        }
        // Un punto de la estela cada 25 ms (o al cambiar de estado), no uno por fotograma: a 230 fps
        // la estela llegaba a ~500 puntos y la tarjeta gráfica tardaba hasta 40 ms en pintarla (traza).
        // La curva se suaviza igual, y el último tramo llega siempre hasta la bola.
        const tr = S.trail;
        const lastPt = tr[tr.length - 1];
        // Hacia la nota con el imán (suave, 0,4 s), no a saltos: al acertar, la estela se asienta sobre la barra.
        /* La estela ES la bola (antes se tiraba de ella hacia la barra al acertar y se soltaba al fallar: con una voz que
           va y viene entre acierto y fallo, la estela saltaba entre la bola y la barra; medido con una voz de aficionado
           simulada, eso duplicaba los picos de curvatura). Al acertar la bola ya va exacta sobre la barra. */
        const raw = v.y;
        let F = trailFilt.get(S.key) ?? null;
        if (raw === null || !active) F = null;
        else if (!F) F = { a: raw, b: raw };
        else {
          // 0,25 s (antes 0,16, 0,11 y 0,07): ondas redondas como en un juego de ritmo (medido con la sesión real del usuario); con una voz de aficionado simulada, picos
          // de curvatura de la estela −70 % junto con quitar el imán. La bola no se retrasa: el último tramo se funde con ella.
          const k = 1 - Math.exp(-dt / 0.25);
          F.a += (raw - F.a) * k;
          F.b += (F.a - F.b) * k;
        }
        trailFilt.set(S.key, F);
        if (F && active && playing && (!lastPt || pos - lastPt.time >= 0.02)) tr.push({ time: pos, y: F.b, hit: v.hit, voiced: isVoiced });
        while (tr.length > 2 && tr[0]!.time < pos - PAST - 0.3) tr.shift();
      }
      if (active && playing && pos > songEnd + 1.5 && !summary) {
        const res = scorer.result();
        setSummary(res);
        // Dyli reacciona a cómo fue: se ríe de alegría (4-5 estrellas), celebra (3) o llora (1-2).
        mascot.react(res.stars >= 4 ? 'laugh' : res.stars >= 3 ? 'celebrate' : 'cry');
        saveSession(sessionLog.current, line.length);
        const song = title || 'Canción';
        setRankNow(songRank(song, res.score));
        recordScore({ name: phoneOf(1)?.name ?? pcSingerName(), song, score: res.score, stars: res.stars, accuracy: res.accuracy, at: Date.now() });
        if (duetRef.current || phoneOf(2)) {
          const fr = friendScorer.result();
          setFriendSummary(fr);
          recordScore({ name: phoneOf(2)?.name ?? 'Amigo (Discord)', song, score: fr.score, stars: fr.stars, accuracy: fr.accuracy, at: Date.now() });
        }
        setActive(false);
        voice.stop();
        friend.stop();
        // La canción se para con el resumen (si no, sigue sonando el final por debajo).
        onPause();
      }
      // Registro de la sesión (en este equipo, sin audio): tirones de imagen y, 20 veces por segundo, dónde
      // estaba tu bola frente a la nota. Para poder ver qué pasó cuando algo «se ve raro» cantando de verdad.
      if (active && playing) {
        const L = sessionLog.current;
        if (gap > 22 && gap < 2000 && L.gaps.length < 400) L.gaps.push([Math.round(pos * 100) / 100, Math.round(gap)]);
        if (nowMs - L.lastAt >= 50 && L.trace.length < 12000) {
          L.lastAt = nowMs;
          const me = singers[0]!;
          const r2 = (n: number | null | undefined) => (n === null || n === undefined ? null : Math.round(n * 100) / 100);
          L.trace.push([r2(pos), r2(me.follow.last.midi), r2(me.ball.y), r2(me.ball.pitch), line[noteAt(line, pos - meLat)]?.[2] ?? null, me.ball.hit ? 1 : 0, me.voiced ? 1 : 0, L.lastRaw, L.lastBlocked ? 1 : 0, Math.round(L.lastLevel), L.lastRef]);
        }
      }
      // Diagnóstico (solo con localStorage «imelody.debug» = 1): para medir desde fuera el retraso y si
      // la bola se mueve sin voz. No hace nada en uso normal.
      if (debugOn) {
        (window as unknown as { __imelodySing?: unknown }).__imelodySing = singers.map((S) => ({
          key: S.key,
          y: S.ball.y,
          pitch: S.ball.pitch,
          voiced: S.voiced,
          heard: S.follow.last.midi,
          gap: noteAt(line, pos - S.latency) < 0,
          target: line[noteAt(line, pos - S.latency)]?.[2] ?? null,
          hit: S.ball.hit,
          pos,
          t: nowMs,
        }));
      }
      // Para lo que sigue (la nota que suena, la letra): el reloj de tu voz.
      const ref = pos - meLat;
      const ni = noteAt(line, ref);
      const v = vs.current;
      const isVoiced = singers[0]!.voiced;
      // --- Fondo: el vídeo, oscurecido, y unas ondas lentas ---
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#0c0a09';
      ctx.fillRect(0, 0, W, H);
      const video = getVideoRef.current?.();
      if (video && video.readyState >= 2 && video.videoWidth) {
        const scale = Math.max(W / video.videoWidth, H / video.videoHeight);
        const vw = video.videoWidth * scale;
        const vh = video.videoHeight * scale;
        ctx.globalAlpha = 0.3;
        ctx.drawImage(video, (W - vw) / 2, (H - vh) / 2, vw, vh);
        ctx.globalAlpha = 1;
      }
      // Sombra y orbes pastel: se dibujan UNA vez (al cambiar el tamaño) en un lienzo aparte y aquí solo
      // se copian. Antes eran cinco degradados a pantalla completa en cada fotograma.
      if (!bgCache || bgCache.width !== canvas.width || bgCache.height !== canvas.height) {
        bgCache = document.createElement('canvas');
        bgCache.width = canvas.width;
        bgCache.height = canvas.height;
        const b = bgCache.getContext('2d')!;
        b.scale(dpr, dpr);
        const shade = b.createLinearGradient(0, 0, 0, H);
        shade.addColorStop(0, 'rgba(12,10,9,0.6)');
        shade.addColorStop(0.7, 'rgba(12,10,9,0.4)');
        shade.addColorStop(1, 'rgba(12,10,9,0.92)');
        b.fillStyle = shade;
        b.fillRect(0, 0, W, H);
        b.globalCompositeOperation = 'lighter';
        for (const [cx, cy, rr, col] of [
          [W * 0.18, H * 0.25, W * 0.42, 'rgba(244,197,168,0.10)'],
          [W * 0.82, H * 0.3, W * 0.38, 'rgba(168,200,232,0.12)'],
          [W * 0.7, H * 0.85, W * 0.42, 'rgba(167,229,211,0.10)'],
          [W * 0.3, H * 0.8, W * 0.36, 'rgba(232,184,196,0.07)'],
        ] as [number, number, number, string][]) {
          const g = b.createRadialGradient(cx, cy, 0, cx, cy, rr);
          g.addColorStop(0, col);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          b.fillStyle = g;
          b.fillRect(0, 0, W, H);
        }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(bgCache, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Polvo de estrellas que pasa con la canción (pocas y baratas: un píxel cada una).
      const t = nowMs / 1000;
      fever += ((osu.current.combo >= 10 && active ? 1 : 0) - fever) * (1 - Math.exp(-dt / 0.5));
      const travel = advanced * (W / (PAST + FUTURE)) * (1 + fever * 1.5);
      ctx.fillStyle = '#ffffff';
      for (const s of stars) {
        s.x -= (travel * s.z * 0.35) / W;
        if (s.x < 0) {
          s.x += 1;
          s.y = Math.random();
        }
        ctx.globalAlpha = (0.1 + s.z * 0.45) * (0.6 + 0.4 * Math.sin(t * (1.5 + s.z * 3) + s.y * 40));
        const r = 0.6 + s.z;
        ctx.fillRect(s.x * W, s.y * H, r, r);
      }
      ctx.globalAlpha = 1;
      // Guías de altura muy tenues.
      for (let m = Math.ceil(range.lo); m <= range.hi; m++) {
        if (m % 12 !== 0 && m % 12 !== 7) continue;
        ctx.strokeStyle = 'rgba(255,255,255,0.05)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, yOf(m));
        ctx.lineTo(W, yOf(m));
        ctx.stroke();
      }

      // --- Notas de la canción, con lo acertado relleno en dorado ---
      const barH = Math.max(12, Math.min(24, ((bottom - top) / (range.hi - range.lo)) * 0.85));
      for (let i = 0; i < line.length; i++) {
        const [s, e, m] = line[i]!;
        if (e < pos - PAST - 0.5 || s > pos + FUTURE) continue;
        const x0 = xs(s);
        const x1 = xs(e);
        const y = yOf(m);
        const now = i === ni;
        const past = e < ref;
        const w = Math.max(6, x1 - x0 - 3);
        // Cápsula de neón: cuerpo oscuro translúcido, borde de luz (violeta → rosa) y un brillo arriba.
        // La que suena se enciende entera; las que vienen, a medio gas; las pasadas, casi apagadas.
        const soon = !past && !now && s - pos < 1.2;
        // Píldora de cristal (estilo ElevenLabs): relleno blanco translúcido y un filo pastel
        // (lavanda → cielo). La que suena se aclara; las pasadas casi desaparecen.
        // Colores lisos (sin degradados nuevos por nota y fotograma: menos trabajo y menos basura).
        ctx.fillStyle = now ? 'rgba(200,214,232,0.42)' : past ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.07)';
        roundRect(ctx, x0, y - barH / 2, w, barH, barH / 2);
        ctx.fill();
        ctx.strokeStyle = now ? '#e7eef7' : '#b9c8d8';
        ctx.globalAlpha = past ? 0.2 : now ? 1 : soon ? 0.8 : 0.45;
        ctx.lineWidth = now ? 2 : 1.2;
        ctx.stroke();
        // Reflejo de cristal en la parte de arriba.
        if (!past && w > 14) {
          ctx.globalAlpha = now ? 0.5 : 0.22;
          ctx.fillStyle = '#ffffff';
          roundRect(ctx, x0 + barH * 0.35, y - barH / 2 + 2.5, Math.max(2, w - barH * 0.7), Math.max(1.5, barH * 0.16), barH * 0.1);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        // Lo que ya acertaste de esta nota, en oro (cuando se completa, brilla entera).
        const segs = noteHits.current.get(i);
        if (segs?.length) {
          const covered = segs.reduce((a, [p, q]) => a + (q - p), 0) / Math.max(0.05, e - s);
          const done = celebrated.current.has(i);
          ctx.save();
          roundRect(ctx, x0, y - barH / 2, w, barH, barH / 2);
          ctx.clip();
          ctx.fillStyle = done ? '#ffffff' : 'rgba(243,239,232,0.9)';
          if (done) ctx.fillRect(x0, y - barH / 2, w, barH);
          else for (const [p, q] of segs) ctx.fillRect(xs(p), y - barH / 2, Math.max(2, xs(q) - xs(p) + 2), barH);
          ctx.restore();
          if (done || covered > 0.5) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = done ? 0.55 : 0.3;
            ctx.drawImage(glowOf('#f3efe8'), x0 - barH, y - barH * 1.5, w + barH * 2, barH * 3);
            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = 'source-over';
          }
          // Nota completada (acertada en buena parte): explosión grande al terminarla.
          if (!done && (covered > 0.6 || (ref >= e && covered > 0.45))) {
            celebrated.current.add(i);
            peony(Math.min(x1, x(pos)), y);
          }
        }
      }

      // --- Estilo osu!: cada nota se juzga al terminar (300 / 100 / 50 / ✕) ---
      {
        const O = osu.current;
        const nowX0 = x(pos);
        const driftNow = advanced * pxPerSec;
        if (active && playing) {
          // La energía baja despacio sola y sube con cada acierto (como la barra de vida de osu!).
          O.hp = Math.max(0, O.hp - dt * 0.012);
          for (let i = 0; i < line.length; i++) {
            const [s, e, m] = line[i]!;
            if (s > ref) break;
            if (judged.current.has(i) || ref < e + 0.05 || e < ref - 1.5) continue;
            judged.current.add(i);
            const segs = noteHits.current.get(i) ?? [];
            const cov = segs.reduce((a, [p, q]) => a + (q - p), 0) / Math.max(0.05, e - s);
            const g = cov >= 0.75 ? 300 : cov >= 0.5 ? 100 : cov >= 0.25 ? 50 : 0;
            // Notas de adorno (< 0,2 s): suman si las aciertas, pero nunca rompen la racha.
            if (g === 0 && e - s < 0.2) continue;
            const jx = Math.min(nowX0 - 8, xs(e));
            const jy = yOf(m) - barH;
            judges.current.push({ g, x: jx, y: jy, born: nowMs });
            if (g > 0) {
              onHit(g, jx, yOf(m), nowMs);
              // Nota larga clavada (casi entera afinada): Dyli asombrado.
              if (g === 300 && e - s >= 1 && cov >= 0.9) showDyli('wow', false);
            } else {
              // Romper una racha larga (25 o más) le hace llorar.
              if (O.combo >= 25) mascot.react('cry');
              // Racha larga rota: Dyli triste (llorando si era muy larga).
              if (O.combo >= 10) showDyli(O.combo >= 25 ? 'cry' : 'sad', true);
              if (O.combo >= 5) {
                O.broken = O.combo;
                O.breakAt = nowMs;
              }
              O.combo = 0;
              lastTier = 0;
              O.hp = Math.max(0, O.hp - 0.08);
            }
          }
        }
        // Marcador de aproximación: un círculo que se cierra sobre la cabeza de la nota que viene
        // (como el «approach circle» de osu!): cuando toca la nota, es que hay que cantar.
        for (let i = Math.max(0, ni); i < line.length; i++) {
          const [s, , m] = line[i]!;
          const lead = s - ref;
          if (lead < 0) continue;
          if (lead > 0.6) break;
          const k = lead / 0.6;
          const cx = xs(s) + barH / 2;
          const cy = yOf(m);
          ctx.globalAlpha = (1 - k) * 0.85;
          ctx.strokeStyle = '#f5f5f4';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, barH * (0.55 + k * 1.6), 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        // Destello al acertar: un anillo que se abre y se apaga en 0,3 s.
        hitFx.current = hitFx.current.filter((f) => nowMs - f.born < 320);
        for (const f of hitFx.current) {
          const a = (nowMs - f.born) / 320;
          f.x -= driftNow;
          ctx.globalAlpha = (1 - a) * 0.9;
          ctx.strokeStyle = f.color;
          ctx.lineWidth = 3 * (1 - a) + 0.5;
          ctx.beginPath();
          ctx.arc(f.x, f.y, 8 + a * 38, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        // Los números del juicio: aparecen de golpe un poco grandes, se asientan y se desvanecen;
        // el fallo, una ✕ que tiembla.
        judges.current = judges.current.filter((j) => nowMs - j.born < 800);
        ctx.textAlign = 'center';
        for (const j of judges.current) {
          const a = (nowMs - j.born) / 800;
          j.x -= driftNow;
          const pop = a < 0.08 ? 0.6 + (a / 0.08) * 0.65 : a < 0.18 ? 1.25 - ((a - 0.08) / 0.1) * 0.25 : 1;
          const shake = j.g === 0 ? Math.sin(a * 70) * 4 * (1 - a) : 0;
          ctx.globalAlpha = a < 0.6 ? 1 : 1 - (a - 0.6) / 0.4;
          drawText(ctx, textSprite(j.g === 0 ? '✕' : String(j.g), `800 22px ${fontFamily}`, JUDGE_COLOR[j.g]!), j.x + shake, j.y - a * 18, pop, 'center');
        }
        ctx.globalAlpha = 1;
        ctx.textAlign = 'left';
        // Combo grande abajo a la izquierda: rebota con cada acierto; al romperse, cae en rojo.
        if (O.combo > 1 || nowMs - O.breakAt < 500) {
          const since = nowMs - O.comboAt;
          const bounce = since < 140 ? 1 + 0.28 * (1 - since / 140) : 1;
          if (O.combo > 1) {
            drawText(ctx, textSprite(`×${O.combo}`, `800 36px ${fontFamily}`, '#f5f5f4'), 18, bottom - 6, bounce);
          } else {
            const b = (nowMs - O.breakAt) / 500;
            ctx.globalAlpha = 1 - b;
            drawText(ctx, textSprite(`×${O.broken}`, `800 36px ${fontFamily}`, '#ff8a9a'), 18, bottom - 6 + b * 24);
          }
          ctx.globalAlpha = 1;
        }
        // Barra de energía arriba, al centro.
        if (active || O.hp !== 0.7) {
          const bw = W * 0.3;
          const bx = (W - bw) / 2;
          ctx.fillStyle = 'rgba(255,255,255,0.08)';
          roundRect(ctx, bx, 10, bw, 6, 3);
          ctx.fill();
          const hg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
          hg.addColorStop(0, '#a7e5d3');
          hg.addColorStop(1, '#a8c8e8');
          ctx.fillStyle = O.hp < 0.25 ? '#ff8a9a' : hg;
          roundRect(ctx, bx, 10, Math.max(6, bw * O.hp), 6, 3);
          ctx.fill();
        }
      }

      // El «ahora»: un láser vertical que destella cuando empieza cada nota.
      if (ni !== lastNi) {
        if (ni >= 0) beatFlash = nowMs;
        lastNi = ni;
      }
      const flash = Math.max(0, 1 - (nowMs - beatFlash) / 260);
      const nowX = x(pos);
      const sweep = ctx.createLinearGradient(nowX - 60, 0, nowX + 2, 0);
      sweep.addColorStop(0, 'rgba(255,255,255,0)');
      sweep.addColorStop(1, `rgba(255,255,255,${0.04 + flash * 0.08})`);
      ctx.fillStyle = sweep;
      ctx.fillRect(nowX - 60, top - 10, 62, bottom - top + 20);
      /* sin shadowBlur: carísimo por fotograma */
      ctx.fillStyle = `rgba(255,255,255,${0.5 + flash * 0.4})`;
      ctx.fillRect(nowX - 0.75, top - 10, 1.5 + flash, bottom - top + 20);
      /* sin shadowBlur: carísimo por fotograma */
      // Dos marcas en los extremos del láser.
      ctx.fillStyle = '#e7e5e4';
      for (const yy of [top - 10, bottom + 10]) {
        ctx.beginPath();
        ctx.moveTo(nowX - 6, yy);
        ctx.lineTo(nowX + 6, yy);
        ctx.lineTo(nowX, yy + (yy < H / 2 ? 7 : -7));
        ctx.closePath();
        ctx.fill();
      }

      // --- La estela: un tubo de neón continuo ---
      // Antes se pintaba trozo a trozo con transparencia: los trozos se solapaban en las uniones y se
      // veían «cuentas». Ahora cada tramo del mismo estado (acierto / fallo / silencio) es UN solo
      // trazo, pintado en tres capas que se suman (halo ancho, brillo de color y núcleo blanco), y
      // se desvanece hacia atrás con un degradado a lo largo del tiempo, no con alfas por trozo.
      // Cada cantante con su estela y su bola (tú en cian y magenta; tu amigo en verde y oro).
      for (const S of singers) {
      const v = S.ball;
      const isVoiced = S.voiced;
      const pts = S.trail;
      // La cuerda: de la cola (borde izquierdo) a la bola, con la altura de cada nodo según su física.
      const rope = active && v.y !== null ? stepRope(S.key, v.y, dt, nowMs / 1000) : null;
      if (!active) ropes.delete(S.key);
      if (rope) {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const ropeTail = x(pos - PAST);
        const P = Array.from(rope.y, (yy, i) => ({ x: ropeTail + ((nowX - ropeTail) * i) / (ROPE_N - 1), y: yOf(yy), hit: v.hit, voiced: isVoiced }));
        const tail = x(pos - PAST);
        // El degradado de desvanecido no cambia entre fotogramas (la estela siempre va del borde
        // izquierdo a la bola): se crea una vez por color y se reutiliza (menos basura que recoger).
        if (gradW !== W) {
          gradCache.clear();
          gradW = W;
        }
        const fadeOf = (color: string, alpha: number) => {
          const key = `${color}|${alpha.toFixed(2)}`;
          let g = gradCache.get(key);
          if (!g) {
            g = ctx.createLinearGradient(tail, 0, nowX, 0);
            // La onda se ve hasta el final y solo se difumina en el último trozo junto al borde (antes se apagaba
            // desde la mitad y las ondas parecían morir antes de llegar a la cola: «la ondulación no termina»).
            g.addColorStop(0, `${color}00`);
            g.addColorStop(0.12, color + Math.round(alpha * 0.7 * 255).toString(16).padStart(2, '0'));
            g.addColorStop(1, color + Math.round(alpha * 255).toString(16).padStart(2, '0'));
            gradCache.set(key, g);
          }
          return g;
        };
        // Curva suavizada solo al dibujarla (la bola no se retrasa): cada punto, media ponderada con sus vecinos
        // (±3 puntos, ~75 ms); los últimos puntos, pegados a la bola, sin tocar. Así un cambio brusco de nota se
        // ve como una onda redonda, sin picos (lo que pidió el usuario: «menos puntiagudo», «curva notable»).
        // Dos pasos (como el dibujo de una ola, no como una gráfica): 1) mediana de 5 puntos (100 ms), que borra
        // los picos sueltos (una lectura falsa, una consonante); 2) gaussiana ancha (σ ≈ 90 ms), que convierte
        // cada cambio en una onda redonda. Pegado a la bola el suavizado se va soltando para llegar justo a ella.
        // Los puntos ya vienen suavizados y no cambian. Solo los últimos ~0,12 s se funden con la bola (según el
        // tiempo, que avanza continuo: sin saltos), para que la estela salga de ella sin escalón.
        const n = P.length;
        const ballY = P[n - 1]!.y;
        // La cuerda ya acaba en la bola: se dibuja tal cual.
        void ballY;
        const Q = P;
        // La curva, más densa (4 puntos por tramo, Catmull-Rom): sobre ella se monta la cinta de neón.
        const R: { x: number; y: number }[] = [];
        for (let k = 0; k < n - 1; k++) {
          const p0 = Q[Math.max(0, k - 1)]!;
          const p1 = Q[k]!;
          const p2 = Q[k + 1]!;
          const p3 = Q[Math.min(n - 1, k + 2)]!;
          for (let s = 0; s < 4; s++) {
            const t = s / 4;
            const t2 = t * t;
            const t3 = t2 * t;
            const cr = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
            R.push({ x: cr(p0.x, p1.x, p2.x, p3.x), y: cr(p0.y, p1.y, p2.y, p3.y) });
          }
        }
        R.push({ x: Q[n - 1]!.x, y: Q[n - 1]!.y });
        const m = R.length;
        // Normales (perpendiculares a la curva) y el grosor: fino lejos de la bola, más grueso pegado a ella
        // (lo que pidió el usuario), como un cometa.
        const NX = new Float32Array(m);
        const NY = new Float32Array(m);
        const TH = new Float32Array(m);
        for (let i = 0; i < m; i++) {
          const a = R[Math.max(0, i - 1)]!;
          const b = R[Math.min(m - 1, i + 1)]!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          NX[i] = -dy / len;
          NY[i] = dx / len;
          const t = i / Math.max(1, m - 1);
          // La cola, al 45 % (antes 22 %: «tan delgada parece mal hecha», el usuario).
          TH[i] = 0.45 + 0.55 * Math.pow(t, 1.2);
        }
        /** Una cinta rellena de anchura variable (el canvas no varía el grosor de una línea a lo largo del trazo). */
        const ribbon = (width: number) => {
          ctx.beginPath();
          for (let i = 0; i < m; i++) {
            const h = (width * TH[i]!) / 2;
            const px = R[i]!.x + NX[i]! * h;
            const py = R[i]!.y + NY[i]! * h;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          // Punta redonda junto a la bola.
          const e = m - 1;
          const he = (width * TH[e]!) / 2;
          ctx.arc(R[e]!.x, R[e]!.y, he, Math.atan2(NY[e]!, NX[e]!), Math.atan2(NY[e]!, NX[e]!) + Math.PI, true);
          for (let i = m - 1; i >= 0; i--) {
            const h = (width * TH[i]!) / 2;
            ctx.lineTo(R[i]!.x - NX[i]! * h, R[i]!.y - NY[i]! * h);
          }
          ctx.closePath();
          ctx.fill();
        };
        // Siempre el mismo neón (no cambia al acertar ni se apaga en silencio: el usuario lo quiere constante):
        // dos resplandores sumados como luz, el tubo de color y un núcleo blanco.
        // Tu estela es el agua de Dyli (perla lila/menta de su variante); la del amigo conserva su neón.
        const neon = S.key === 'me' ? dyliTrail : S.miss;
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = fadeOf(neon, 0.12);
        // Más gruesa (núcleo 10 px, antes 6,5): el usuario la veía demasiado fina.
        ribbon(36);
        ctx.fillStyle = fadeOf(neon, 0.3);
        ribbon(19);
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = fadeOf(neon, 0.95);
        ribbon(10);
        ctx.fillStyle = fadeOf('#ffffff', 0.92);
        ribbon(3.6);
        ctx.globalAlpha = 1;
      }
      // --- La bola: siempre visible ---
      const by = yOf(v.y ?? (range.lo + range.hi) / 2);
      const singing = isVoiced && active;
      const hitNow = v.hit && singing;
      const pulse = 1 + Math.sin(nowMs / 420) * (hitNow ? 0.05 : 0.025);
      const r = (hitNow ? 9 : singing ? 7.5 : 6) * pulse;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = singing ? 0.9 : 0.4;
      const gs = r * (hitNow ? 6 : 4.5);
      ctx.drawImage(glowOf(hitNow ? S.hit : singing ? S.miss : '#e7e5e4'), nowX - gs / 2, by - gs / 2, gs, gs);
      ctx.globalCompositeOperation = 'source-over';
      if (S.key === 'me' && dyliFrames) {
        // Dyli ES la bola (19-nov, elegido por el usuario): una gota con ojos que, al cantar, se vuelven onda.
        // Se estira en la dirección en que se mueve y tiembla como gelatina al pararse (muelle). Solo copia imágenes
        // pintadas al empezar: no gasta GPU por fotograma.
        const st = ((v as unknown as { dyli?: { py: number; vy: number; sq: number; sv: number; blinkAt: number } }).dyli ??= { py: by, vy: 0, sq: 0, sv: 0, blinkAt: nowMs + 2500 });
        const vy = (by - st.py) / dt;
        st.py = by;
        st.vy += (Math.max(-2500, Math.min(2500, vy)) - st.vy) * Math.min(1, dt * 14);
        const target = Math.min(0.34, Math.abs(st.vy) / 650);
        st.sv += ((target - st.sq) * 190 - st.sv * 13) * dt;
        st.sq += st.sv * dt;
        let frame = dyliFrames.calm;
        if (singing) frame = (hitNow ? dyliFrames.hit : dyliFrames.sing)[Math.floor(nowMs / 75) % 6]!;
        else if (nowMs > st.blinkAt) {
          frame = dyliFrames.blink;
          if (nowMs > st.blinkAt + 130) st.blinkAt = nowMs + 2200 + Math.random() * 3500;
        }
        const k = 1 + st.sq;
        ctx.save();
        ctx.translate(nowX, by);
        ctx.rotate(Math.atan2(st.vy, 320) * 0.85);
        ctx.scale(k, 1 / Math.sqrt(k));
        ctx.globalAlpha = singing ? 1 : 0.9;
        ctx.drawImage(frame, -DYLI_BALL / 2, -DYLI_BALL / 2, DYLI_BALL, DYLI_BALL);
        ctx.restore();
        ctx.globalAlpha = 1;
      } else {
      ctx.globalAlpha = singing ? 1 : 0.55;
      // Bola de neón: núcleo blanco con un aro del color de la estela.
      /* sin shadowBlur: carísimo por fotograma */
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(nowX, by, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = hitNow ? S.hit : singing ? S.miss : '#d6d3d1';
      ctx.stroke();
      /* sin shadowBlur: carísimo por fotograma */
      ctx.globalAlpha = 1;
      }
      // Polvo de estrellas: chispas finas que se desprenden de la bola mientras cantas.
      if (singing && playing && nowMs - ((v as unknown as { sparkAt?: number }).sparkAt ?? 0) > 45) {
        (v as unknown as { sparkAt?: number }).sparkAt = nowMs;
        for (let k = 0; k < 1; k++) {
          particles.current.push({
            x: nowX - 2,
            y: by + (Math.random() - 0.5) * r * 1.6,
            vx: -30 - Math.random() * 40,
            vy: (Math.random() - 0.5) * 30 - 30,
            life: 0.8,
            decay: 1.6 + Math.random(),
            size: 0.8 + Math.random() * 1.2,
            color: hitNow ? (Math.random() < 0.5 ? S.hit : '#f5fffb') : Math.random() < 0.5 ? S.miss : '#fff4ec',
          });
        }
      }

      // Mini explosiones mientras aciertas (dentro de la nota).
      if (hitNow && nowMs - v.lastBurst > 380) {
        v.lastBurst = nowMs;
        butterfly(nowX, by, 5, 55 + Math.random() * 25);
      }
      }

      // --- Partículas: se van con la canción hacia la izquierda, con algo de gravedad ---
      const drift = advanced * pxPerSec;
      ctx.globalCompositeOperation = 'lighter';
      const alive: Particle[] = [];
      for (const p of particles.current) {
        p.life -= dt * p.decay;
        if (p.life <= 0) continue;
        alive.push(p);
        p.vx *= Math.exp(-dt * 2.6);
        p.vy = p.vy * Math.exp(-dt * 2.6) + 60 * dt;
        const ox = p.x;
        const oy = p.y;
        p.x += p.vx * dt - drift;
        p.y += p.vy * dt;
        const a = p.life * p.life;
        // Un trazo corto en la dirección del movimiento: parece una chispa, no un punto.
        ctx.globalAlpha = a;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size * 0.8;
        ctx.beginPath();
        ctx.moveTo(ox - (p.x - ox) * 2, oy - (p.y - oy) * 2);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        const gsz = p.size * 5 * (0.6 + p.life * 0.4);
        ctx.drawImage(glowOf(p.color), p.x - gsz / 2, p.y - gsz / 2, gsz, gsz);
      }
      particles.current = alive.length > 220 ? alive.slice(-220) : alive;
      rings.current = rings.current.filter((g) => g.age < 0.6);
      for (const g of rings.current) {
        g.age += dt;
        g.x -= drift;
        const k = g.age / 0.6;
        ctx.globalAlpha = (1 - k) * 0.8;
        ctx.strokeStyle = g.color;
        ctx.lineWidth = 3 * (1 - k) + 0.5;
        ctx.beginPath();
        ctx.arc(g.x, g.y, 6 + k * 46, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      if (fever > 0.02 || warmFrame) {
        // A un cuarto de resolución (es un degradado suave: no se nota) y estirada al dibujarla.
        let vignette = VIGNETTE.c;
        if (!vignette || vignette.width !== Math.ceil(canvas.width / 4) || vignette.height !== Math.ceil(canvas.height / 4)) {
          vignette = VIGNETTE.c = document.createElement('canvas');
          vignette.width = Math.ceil(canvas.width / 4);
          vignette.height = Math.ceil(canvas.height / 4);
          const g = vignette.getContext('2d')!;
          g.scale(dpr / 4, dpr / 4);
          const rad = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
          rad.addColorStop(0, 'rgba(56,217,255,0)');
          rad.addColorStop(0.7, 'rgba(56,217,255,0.18)');
          rad.addColorStop(1, 'rgba(167,229,211,0.55)');
          g.fillStyle = rad;
          g.fillRect(0, 0, W, H);
        }
        const beat = 0.75 + 0.25 * Math.max(0, 1 - (nowMs - beatFlash) / 300);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = fever > 0.02 ? fever * 0.55 * beat : 0.004;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(vignette, 0, 0, canvas.width, canvas.height);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      }
      // Avisos de racha: entran grandes con un rebote, se quedan un instante y suben desvaneciéndose.
      for (let k = banners.length - 1; k >= 0; k--) {
        const age = (nowMs - banners[k]!.born) / 1600;
        if (age >= 1) {
          banners.splice(k, 1);
          continue;
        }
        const b = banners[k]!;
        const sc = age < 0.12 ? 0.6 + (age / 0.12) * 0.55 : age < 0.22 ? 1.15 - ((age - 0.12) / 0.1) * 0.15 : 1;
        ctx.save();
        ctx.translate(W / 2, top + (bottom - top) * 0.32 - Math.max(0, age - 0.6) * 60);
        ctx.scale(sc, sc);
        ctx.globalAlpha = age < 0.7 ? 1 : 1 - (age - 0.7) / 0.3;
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(glowOf('#38d9ff'), -220, -70, 440, 120);
        ctx.globalCompositeOperation = 'source-over';
        drawText(ctx, textSprite(b.text, `800 52px ${fontFamily}`, '#ffffff'), 0, 0, 1, 'center');
        drawText(ctx, textSprite(b.sub.toUpperCase(), `700 16px ${fontFamily}`, '#a7e5d3'), 0, 28, 1, 'center');
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      ctx.textAlign = 'left';
      if (warmFrame && fontFamily) {
        warmFrame = false;
        for (const f of ['800 52px', '700 16px', '800 22px', '800 36px', '700 34px']) void document.fonts?.load(`${f} ${fontFamily}`).catch(() => {});
        ctx.globalAlpha = 0.004;
        for (const [, text, sub] of TIERS) {
          drawText(ctx, textSprite(text, `800 52px ${fontFamily}`, '#ffffff'), W / 2, H / 2, 1, 'center');
          drawText(ctx, textSprite(sub.toUpperCase(), `700 16px ${fontFamily}`, '#a7e5d3'), W / 2, H / 2, 1, 'center');
        }
        for (const g of [300, 100, 50, 0]) drawText(ctx, textSprite(g === 0 ? '✕' : String(g), `800 22px ${fontFamily}`, JUDGE_COLOR[g]!), W / 2, H / 2, 1, 'center');
        for (let n = 2; n <= 40; n++) drawText(ctx, textSprite(`×${n}`, `800 36px ${fontFamily}`, '#f5f5f4'), 18, H / 2);
        for (const r of Object.keys(RATING_LABEL) as (keyof typeof RATING_LABEL)[]) drawText(ctx, textSprite(RATING_LABEL[r], `700 34px ${fontFamily}`, RATING_COLOR[r]!), W / 2, H / 2, 1, 'center');
        for (const c of ['#38d9ff', '#f3efe8', '#e7e5e4', ...BURST_COLORS]) ctx.drawImage(glowOf(c), W / 2, H / 2, 64, 64);
        ctx.globalAlpha = 1;
      }
      // Barra de progreso de la canción (arriba del todo): las frases como tramos y dónde vas.
      if (line.length) {
        const s0 = line[0]![0];
        const span = Math.max(1, songEnd - s0);
        const px = (tt: number) => ((tt - s0) / span) * W;
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(0, 0, W, 3);
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        for (const ph of scorer.phraseList) ctx.fillRect(px(ph.start), 0, Math.max(1, px(ph.end) - px(ph.start) - 1), 3);
        const g = ctx.createLinearGradient(0, 0, px(ref), 0);
        g.addColorStop(0, 'rgba(167,229,211,0.5)');
        g.addColorStop(1, '#a7e5d3');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, Math.max(0, Math.min(W, px(ref))), 3);
      }
      // La nota de cada frase, flotando.
      popups.current = popups.current.filter((p) => nowMs - p.born < 1500);
      for (const p of popups.current) {
        const age = (nowMs - p.born) / 1500;
        const pop = age < 0.15 ? 0.7 + (age / 0.15) * 0.3 : 1;
        ctx.globalAlpha = 1 - age * age;
        drawText(ctx, textSprite(p.text, `700 34px ${fontFamily}`, p.color), W * 0.62, top + 60 + (p.row ?? 0) * 44 - age * 30, pop, 'center');
      }
      ctx.globalAlpha = 1;
      ctx.textAlign = 'left';

      // La letra se rellena en cada fotograma (sin esperar a React): avanza tan suave como la bola.
      // La letra, 30 veces por segundo (sobra para el ojo; cada cambio obliga a repintar el texto).
      const lyr = nowMs - lastLyrics > 33 ? lyricsRef.current : null;
      if (lyr) {
        lastLyrics = nowMs;
        // Las palabras de la línea se buscan solo cuando cambia la línea, y cada una se toca solo si su
        // relleno cambió de verdad (cada cambio de estilo obliga a repintar el texto).
        const line0 = lyr.firstElementChild;
        if (line0 !== wordsLine) {
          wordsLine = line0;
          wordEls = Array.from(lyr.querySelectorAll<HTMLElement>('.sing-word')).map((el) => ({ el, s: Number(el.dataset.s), e: Number(el.dataset.e), last: -1 }));
        }
        for (const w of wordEls) {
          const f = Math.round(Math.max(0, Math.min(1, (pos - w.s) / Math.max(0.05, w.e - w.s))) * 200) / 2;
          if (f !== w.last) {
            w.last = f;
            w.el.style.setProperty('--fill', `${f}%`);
          }
        }
      }

      if (nowMs - lastHud > 100) {
        lastHud = nowMs;
        const res = scorer.result();
        shownScore.current += (res.score - shownScore.current) * 0.4;
        setHud({ score: Math.round(shownScore.current), combo: scorer.combo, accuracy: res.accuracy, pos });
        if (duetRef.current || phoneOf(2)) {
          const fr = friendScorer.result();
          friendShown.current += (fr.score - friendShown.current) * 0.4;
          setFriendHud({ score: Math.round(friendShown.current), combo: friendScorer.combo, accuracy: fr.accuracy });
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scorer, friendScorer, friendLat, meLat, active, playing, line, range, summary]);

  // Letra: la línea de ahora (rellenándose) y la siguiente.
  const pos = hud.pos;
  const li = lyrics.findIndex((l) => pos < l.end + 0.4);
  const current = li >= 0 && pos >= lyrics[li]!.start - 1.2 ? lyrics[li]! : null;
  const upcoming = li >= 0 ? lyrics[current ? li + 1 : li] ?? null : null;

  if (!line.length) return <p className="muted">Todavía no hay melodía de la voz para cantar (la red la está escuchando).</p>;

  return (
    <div className="sing">
      <div className={`sing-stage ${fullscreen ? 'fs' : ''}`} ref={stageRef}>
        <canvas ref={canvasRef} className="sing-canvas" />
        <div className="sing-hud">
          <span className="sing-score">{hud.score.toLocaleString('es')}</span>
          <span className={`sing-combo ${hud.combo >= 5 ? 'hot' : ''}`}>{hud.combo > 1 ? `×${hud.combo} seguidas` : ' '}</span>
          <span className="sing-acc">{Math.round(hud.accuracy * 100)} % afinado</span>
        </div>
        {(duet || phones.some((p) => p.player === 2)) && (
          <div className="sing-hud sing-hud-friend">
            <span className="sing-who">{duoName}</span>
            <span className="sing-score">{friendHud.score.toLocaleString('es')}</span>
            <span className={`sing-combo ${friendHud.combo >= 5 ? 'hot' : ''}`}>{friendHud.combo > 1 ? `×${friendHud.combo} seguidas` : ' '}</span>
            <span className="sing-acc">{Math.round(friendHud.accuracy * 100)} % afinado</span>
          </div>
        )}
        <button className="sing-fs" onClick={toggleFullscreen} title={fullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'} aria-label="Pantalla completa">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d={fullscreen ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'} /></svg>
        </button>
        {active && (
          <div className="sing-stage-controls">
            <button onClick={() => (playing ? onPause() : onPlay())} title={playing ? 'Pausa' : 'Seguir'} aria-label={playing ? 'Pausa' : 'Seguir'}>
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                {playing ? <path fill="currentColor" d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path fill="currentColor" d="M8 5v14l11-7z" />}
              </svg>
            </button>
            <button onClick={stopSinging} title="Terminar de cantar" aria-label="Terminar">
              <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden><rect x="5" y="5" width="14" height="14" rx="1.5" fill="currentColor" /></svg>
            </button>
          </div>
        )}
        <img ref={dyliRef} className="sing-dyli" alt="" aria-hidden width={DYLI_PX} height={DYLI_PX} />
        <div className="sing-lyrics" ref={lyricsRef}>
          {current ? (
            <div className="sing-line" key={current.start}>
              {current.words.map((w, k) => (
                <span key={k} className="sing-word" data-s={w.start} data-e={w.end}>{w.word} </span>
              ))}
            </div>
          ) : (
            <div className="sing-line sing-idle">{lyrics.length ? '' : 'La letra aparecerá aquí en cuanto esté lista'}</div>
          )}
          {upcoming && <div className="sing-next">{upcoming.words.map((w) => w.word).join(' ')}</div>}
        </div>
        {!active && !summary && (
          /* 18-nov: pantalla de inicio tipo juego (elegida por el usuario): la canción y su récord, con quién cantas en
             tres botones grandes, dificultad y voz guía, y un solo botón para empezar. Lo del micro, en «Micrófono y voz». */
          <div className="kara-lobby">
            <div className="kara-card">
              <span className="kara-eyebrow">Karaoke</span>
              <h2 className="kara-title" title={title}>{title || 'Canción'}</h2>
              <div className="kara-chips">
                {best ? (
                  <span className="kara-chip kara-chip-gold">
                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M8 4h8v5a4 4 0 0 1-8 0V4ZM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7" /></svg>
                    Récord {best.score.toLocaleString('es')} · {best.name} <span className="kara-stars">{'★'.repeat(best.stars)}</span>
                  </span>
                ) : (
                  <span className="kara-chip">Aún sin récord: ¡estrénala!</span>
                )}
                <span className="kara-chip">{line.length} notas · {Math.max(1, Math.round((songEnd - line[0]![0]) / 60))} min</span>
              </div>
              <div className="kara-modes" role="radiogroup" aria-label="Con quién cantas">
                {SING_MODES.map(([m, t, sub, icon]) => (
                  <button key={m} role="radio" aria-checked={singMode === m} className={`kara-mode ${singMode === m ? 'on' : ''}`} onClick={() => void chooseMode(m)}>
                    <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg>
                    <span className="kara-mode-title">{t}</span>
                    <span className="kara-mode-sub">{sub}</span>
                  </button>
                ))}
              </div>
              {roomError && <span className="kara-hint kara-hint-warn">{roomError}</span>}
              {singMode === 'phones' && <span className="kara-hint">Escanea el código QR de abajo con el móvil.</span>}
              <div className="kara-options">
                <div className="kara-opt">
                  <span className="kara-label">Dificultad</span>
                  <div className="kara-pills" role="group" aria-label="Dificultad">
                    {(Object.keys(SING_LEVEL_LABEL) as SingLevel[]).map((l) => (
                      <button key={l} className={level === l ? 'on' : ''} onClick={() => setLevel(l)} title={l === 'facil' ? 'Un semitono de margen' : l === 'media' ? '60 cents de margen' : '35 cents: hay que clavarla'}>{SING_LEVEL_LABEL[l]}</button>
                    ))}
                  </div>
                </div>
                <div className="kara-opt">
                  <span className="kara-label">Voz original</span>
                  <div className="kara-pills" role="group" aria-label="Voz original">
                    {([[0, 'Sin voz'], [0.25, 'De guía'], [1, 'Con voz']] as const).map(([v, label]) => (
                      <button key={label} className={Math.abs(guide - v) < 0.01 ? 'on' : ''} onClick={() => onGuide(v)}>{label}</button>
                    ))}
                  </div>
                </div>
              </div>
              <button className="kara-go" onClick={() => void startSinging()}>
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><path fill="currentColor" d="M12 14a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 1 0-7 0v5A3.5 3.5 0 0 0 12 14Zm6-3.5a6 6 0 0 1-12 0H4.3a7.7 7.7 0 0 0 6.85 7.65V21h1.7v-2.85a7.7 7.7 0 0 0 6.85-7.65H18Z" /></svg>
                Empezar a cantar
              </button>
              <div className="kara-foot">
                <span className="kara-mic" title="Habla o canta: la barra se mueve si el micro te oye">
                  <span className="kara-mic-dot" />
                  <span className="kara-mic-name">{phones.some((p) => p.player === 1) ? `Canta el móvil de ${phones.find((p) => p.player === 1)!.name}` : voice.using ?? meters.label ?? 'Micro del PC'}</span>
                  <span className="kara-mic-meter" aria-hidden><i style={{ transform: `scaleX(${Math.min(1, Math.max(meters.levels[0], meters.levels[1]))})` }} /></span>
                </span>
                {voiceFilter || voice.profile ? <span className="kara-ok">Voz ajustada</span> : <span className="kara-hint">Consejo: haz el tutorial de voz</span>}
                <button className="kara-gear" onClick={() => setSettingsOpen(true)}>
                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>
                  Micrófono y voz
                </button>
              </div>
            </div>
          </div>
        )}
        {summary && (
          <div className="sing-summary">
            {friendSummary && (
              <div className="sing-versus">
                {summary.score === friendSummary.score ? '¡Empate!' : `¡Ganó ${summary.score > friendSummary.score ? singerName : duoName}!`}
                <span className="muted"> · {singerName} {summary.score.toLocaleString('es')} · {duoName} {friendSummary.score.toLocaleString('es')} ({Math.round(friendSummary.accuracy * 100)} % afinado, {'★'.repeat(friendSummary.stars)})</span>
              </div>
            )}
            {LYRA_ENABLED && <img className="sing-dyli-end" alt="" aria-hidden src={dyliPictureURL(Math.round(150 * Math.min(2, window.devicePixelRatio || 1)), summary.stars >= 4 ? 'laugh' : summary.stars >= 3 ? 'happy' : 'cry')} />}
            <div className="sing-stars">{'★'.repeat(summary.stars)}<span>{'★'.repeat(5 - summary.stars)}</span></div>
            <div className="sing-who-sang">{singerName}</div>
            <div className="sing-total">{summary.score.toLocaleString('es')} puntos</div>
            {rankNow > 0 && <div className={`sing-rank ${rankNow === 1 ? 'record' : ''}`}>{rankNow === 1 ? '¡Nuevo récord de esta canción!' : `Puesto ${rankNow} en esta canción`}</div>}
            <div className="muted">{Math.round(summary.accuracy * 100)} % afinado · mejor racha: {summary.bestCombo} notas</div>
            <div className="sing-ratings">
              {(['perfecto', 'genial', 'bien', 'casi', 'fallo'] as const).map((r) => {
                const n = summary.phrases.filter((p) => p.rating === r).length;
                return n ? <span key={r} style={{ color: RATING_COLOR[r] }}>{RATING_LABEL[r]} ×{n}</span> : null;
              })}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn" onClick={() => void startSinging()}>Otra vez</button>
              <button className="btn ghost" onClick={() => setSummary(null)}>Cerrar</button>
            </div>
          </div>
        )}
      </div>

      {settingsOpen && !active && (
        <div className="kara-sheet-backdrop" onClick={() => setSettingsOpen(false)}>
          <aside className="kara-sheet" role="dialog" aria-label="Micrófono y voz" onClick={(e) => e.stopPropagation()}>
            <header className="kara-sheet-head">
              <h3>Micrófono y voz</h3>
              <button className="kara-close" onClick={() => setSettingsOpen(false)} aria-label="Cerrar">
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
              </button>
            </header>
            {singMode === 'discord' && (
              <label className="sing-field sing-lag" title="Lo que tarda la llamada: tu amigo canta lo que oye con retraso. Si sus notas siempre salen tarde, súbelo.">
                <span className="sing-label">Retraso de la llamada · {Math.round(friendLatency * 1000)} ms</span>
                <input type="range" min={0} max={0.8} step={0.05} value={friendLatency} onChange={(e) => setFriendLatency(Number(e.target.value))} />
                <span className="sing-hint">Los dos con auriculares, para que cada voz vaya a su bola.</span>
              </label>
            )}
            <label className="sing-switch" title="Al terminar, guarda un WAV con tu micro y la canción en Documentos > iMelody > Muestras">
              <input
                type="checkbox"
                checked={recordVoice}
                onChange={(e) => {
                  setRecordVoice(e.target.checked);
                  try {
                    localStorage.setItem(RECORD_VOICE_KEY, e.target.checked ? '1' : '0');
                  } catch {
                    /* nada */
                  }
                }}
              />
              <span className="sing-switch-track" aria-hidden />
              <span>Guardar mi voz para mejorar la detección</span>
            </label>
            <span className="sing-hint">
              {recordVoice ? 'Al terminar cada canción se guarda tu micro (y la canción) en Documentos › iMelody › Muestras. Solo en este PC.' : 'Apagado: no se graba nada.'}
            </span>
            <h4 className="kara-sheet-sub">Micrófono</h4>
          {phones.some((p) => p.player === 1) ? (
            <p className="sing-hint">
              Ahora canta <b>{phones.find((p) => p.player === 1)!.name}</b> desde su móvil. Cierra la sala para volver al micro del PC.
            </p>
          ) : (
            <>
              <label className="sing-field">
                <span className="sing-label">Interfaz de audio</span>
                <select className="sing-select" value={voice.deviceLabel} onChange={(e) => voice.setDevice(e.target.value)}>
                  <option value="">Automática (el mejor micro que haya)</option>
                  {voice.devices.map((d) => <option key={d.id} value={d.label}>{d.label}</option>)}
                  {voice.deviceLabel && !voice.devices.some((d) => d.label === voice.deviceLabel) && (
                    <option value={voice.deviceLabel}>{voice.deviceLabel} · desconectada</option>
                  )}
                </select>
              </label>
              {voice.deviceLabel && !voice.devices.some((d) => d.label === voice.deviceLabel) ? (
                <p className="sing-hint">
                  <b>{voice.deviceLabel}</b> no está conectada: se canta con <b>{voice.using ?? meters.label ?? 'el mejor micro que haya'}</b>. Al enchufarla, se cambia sola.
                </p>
              ) : (
                !voice.deviceLabel && (voice.using ?? meters.label) && (
                  <p className="sing-hint">
                    Se usa <b>{voice.using ?? meters.label}</b>.
                  </p>
                )
              )}
              <div className="sing-field">
                <span className="sing-label">Entrada · habla o canta y mira cuál se mueve</span>
                <div className="seg sing-seg" role="group" aria-label="Entrada">
                  {(
                    [
                      ['0', 'Entrada 1'],
                      ['1', 'Entrada 2'],
                      ['auto', 'La que suene'],
                    ] as const
                  ).map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      className={`sing-input ${String(voice.channel) === v ? 'active' : ''}`}
                      onClick={() => voice.setChannel(v === 'auto' ? 'auto' : (Number(v) as 0 | 1))}
                    >
                      {label}
                      <span className="in-meter" aria-hidden>
                        <i style={{ transform: `scaleX(${v === 'auto' ? Math.max(meters.levels[0], meters.levels[1]) : meters.levels[v === '0' ? 0 : 1]})` }} />
                      </span>
                    </button>
                  ))}
                </div>
                {voice.fallback ? (
                  <span className="sing-hint">Sin la interfaz se usa la entrada que suene del micro predeterminado.</span>
                ) : (
                  !meters.stereo && voice.deviceLabel && <span className="sing-hint">Windows da esta interfaz en mono: las dos entradas llegan mezcladas.</span>
                )}
              </div>
              <label className="sing-switch" title="La cancelación de eco de Windows. Medido en este PC: con ella la bola te seguía peor e imprevisible; el karaoke ya separa tu voz de la canción por su cuenta">
                <input type="checkbox" checked={voice.echo} onChange={(e) => voice.setEcho(e.target.checked)} />
                <span className="sing-switch-track" aria-hidden />
                <span>Cancelación de eco de Windows</span>
              </label>
              <span className="sing-hint">
                {voice.echo
                  ? 'Encendida: a veces se traga tu voz o deja pasar la canción. Mejor apagada (el karaoke ya separa tu voz de la canción).'
                  : 'Apagada (recomendado): el karaoke separa tu voz de la canción. Con auriculares, todavía mejor.'}
              </span>
              {/* Tutorial de voz (voiceCoach.ts): escalas guiadas + un trozo de la canción → tu filtro de voz. */}
              <div className="sing-field voice-test">
                <span className="sing-label">Tutorial de voz · 2 min</span>
                <div className="seg sing-seg" role="group" aria-label="Oigo la canción por">
                  <button type="button" className={listenMode === 'speakers' ? 'active' : ''} onClick={() => setListenMode('speakers')} disabled={active}>Altavoces</button>
                  <button type="button" className={listenMode === 'headphones' ? 'active' : ''} onClick={() => setListenMode('headphones')} disabled={active}>Auriculares</button>
                </div>
                {voiceFilter ? (
                  <span className="sing-hint">
                    Tu filtro de voz: registro <b>{midiName(voiceFilter.low)}–{midiName(voiceFilter.high)}</b>
                    {voiceFilter.bleed[listenMode] ? ` · ajustado para ${listenMode === 'speakers' ? 'altavoces' : 'auriculares'}` : ` · falta hacerlo con ${listenMode === 'speakers' ? 'altavoces' : 'auriculares'} (la parte con la canción)`}.
                  </span>
                ) : (
                  <span className="sing-hint">Escalas guiadas hasta tu nota más aguda y más grave, y un trozo de esta canción: la bola aprende a seguir solo tu voz.</span>
                )}
                {!coaching && (
                  <div className="row" style={{ gap: 8 }}>
                    <button type="button" className="btn small" onClick={() => setCoaching(true)} disabled={active || testing !== null}>
                      {voiceFilter ? 'Repetir el tutorial' : 'Hacer el tutorial de voz'}
                    </button>
                    {voiceFilter && (
                      <button type="button" className="btn ghost small" onClick={() => { setVoiceFilter(null); try { localStorage.removeItem(VOICE_FILTER_KEY); } catch { /* nada */ } }} disabled={active}>
                        Quitar el filtro
                      </button>
                    )}
                  </div>
                )}
              </div>
              {coaching && (
                <VoiceCoach
                  listen={voice.coachListen}
                  mode={listenMode}
                  onMode={setListenMode}
                  line={line}
                  latency={LATENCY}
                  song={onSeek ? { seek: onSeek, play: onPlay, pause: onPause, position: getPosition } : null}
                  onSaved={(vf, prof) => {
                    // Lo colado de la otra forma de escuchar (si ya se midió) se conserva.
                    const merged = { ...vf, bleed: { ...(voiceFilterRef.current?.bleed ?? {}), ...vf.bleed } };
                    setVoiceFilter(merged);
                    try {
                      localStorage.setItem(VOICE_FILTER_KEY, JSON.stringify(merged));
                    } catch {
                      /* nada */
                    }
                    voice.saveProfile(prof);
                  }}
                  onClose={() => setCoaching(false)}
                />
              )}
              {/* Prueba de voz: el karaoke aprende cómo te oye el micro y cómo cantas (ver voiceProfile.ts). */}
              <div className="sing-field voice-test">
                <span className="sing-label">Prueba de voz · 10 s</span>
                {testing !== null ? (
                  <div className="voice-test-now" aria-live="polite">
                    <b>
                      {testing < VOICE_TEST.silence[1] + 0.4
                        ? 'Silencio un momento…'
                        : testing < VOICE_TEST.hold[1] + 0.1
                          ? 'Canta «aaa» en una nota cómoda y sostenla'
                          : 'Ahora como una sirena: sube y baja'}
                    </b>
                    <span className="voice-test-bar">
                      <i style={{ transform: `scaleX(${Math.min(1, testing / VOICE_TEST.total)})` }} />
                    </span>
                  </div>
                ) : voice.profile ? (
                  voice.profile.clarity < 0.3 || voice.profile.voiceDb - voice.profile.noiseDb < 6 ? (
                    <span className="sing-hint sing-hint-warn">No te oí bien en la prueba: acércate al micro o súbele el volumen, y repítela.</span>
                  ) : (
                    <span className="sing-hint">
                      Ajustado a tu voz:{' '}
                      {voice.profile.low !== null && voice.profile.high !== null && (
                        <>
                          registro <b>{midiName(voice.profile.low)}–{midiName(voice.profile.high)}</b> ·{' '}
                        </>
                      )}
                      {voice.profile.wobble < 0.3 ? 'voz muy estable' : voice.profile.wobble < 0.6 ? 'voz estable' : 'con mucho vibrato (la bola lo tolera más)'} · se oye{' '}
                      {Math.round(voice.profile.voiceDb - voice.profile.noiseDb)} dB sobre el ruido.
                    </span>
                  )
                ) : (
                  <span className="sing-hint">El karaoke aprende cómo te oye el micro y cómo cantas, y se ajusta a ti.</span>
                )}
                {testing === null && (
                  <button type="button" className="btn small" onClick={() => void runVoiceTest()} disabled={active}>
                    {voice.profile ? 'Repetir la prueba' : 'Hacer la prueba de voz'}
                  </button>
                )}
              </div>
            </>
          )}
          </aside>
        </div>
      )}

      {singMode === 'phones' && phoneRoom && (
        <section className="sing-card phone-room">
          <div className="phone-qr-col">
            <div className="phone-qr" aria-label="Código QR para conectar el móvil">
              {phoneUrl && <QrCode text={phoneUrl} />}
            </div>
            <span className="sing-hint">Apunta la cámara del móvil aquí</span>
          </div>
          <div className="phone-steps">
            <h4>Conecta tu móvil como micrófono</h4>
            <ol>
              <li>
                <b>Misma wifi.</b> El móvil tiene que estar en la misma red que este PC.
              </li>
              <li>
                <b>Escanea el código</b> con la cámara (iPhone o Android). Se abre el micrófono de iMelody con la sala ya puesta.
              </li>
              <li>
                <b>Si sale «La conexión no es privada»</b>: es normal, el certificado es el de tu propio PC. En iPhone toca{' '}
                <i>Mostrar detalles</i> → <i>visitar este sitio web</i> → <i>Visitar sitio web</i>.
              </li>
              <li>
                <b>Escribe tu nombre y toca «Unirse».</b> Permite el micrófono y deja la pantalla encendida.
              </li>
            </ol>
            <div className="phone-alt">
              <span>
                ¿Sin cámara? Escribe <b className="phone-url">{phoneUrl?.replace(/\/\?.*$/, '')}</b>
              </span>
              <span>
                App Android iMelody → «Micro para el PC» · código <b className="phone-code-big">{phoneRoom.code}</b>
              </span>
            </div>
          </div>
          <div className="phone-slots">
            {[1, 2].map((n) => {
              const p = phones.find((x) => x.player === n);
              const lv = Math.min(1, (phoneLevels[n] ?? 0) * 2.5);
              return (
                <div key={n} className={`phone-slot ${p ? 'on' : ''}`}>
                  <span className="phone-avatar">{p ? p.name.trim().charAt(0).toUpperCase() : n}</span>
                  <div className="phone-slot-body">
                    <span className="sing-label">{n === 1 ? 'Cantante' : 'Dúo'}</span>
                    <b>{p ? p.name : n === 1 ? 'Esperando un móvil…' : 'Libre'}</b>
                    {p ? (
                      <span className="phone-level"><i style={{ transform: `scaleX(${lv})` }} /></span>
                    ) : (
                      <span className="sing-hint">{n === 1 ? 'Mientras, canta el micro del PC' : 'Un segundo móvil canta contigo'}</span>
                    )}
                  </div>
                </div>
              );
            })}
            <label className="sing-field phone-lag" title="Si las notas de quien canta con el móvil salen siempre tarde, súbelo; si salen antes, bájalo">
              <span className="sing-label">Retraso del móvil · {Math.round(phoneLag * 1000)} ms</span>
              <input type="range" min={0} max={0.5} step={0.01} value={phoneLag} onChange={(e) => setPhoneLag(Number(e.target.value))} disabled={active} />
            </label>
            <button className="btn ghost small" onClick={() => void chooseMode('solo')} disabled={active}>Cerrar sala</button>
          </div>
        </section>
      )}
      <KaraokeBoard
        song={title || 'Canción'}
        present={phones.length ? phones.map((p) => p.name).concat(phones.some((p) => p.player === 1) ? [] : [pcName]) : [pcName]}
        onName={setPcName}
      />
      {voice.error && <p className="notice-warn">{voice.error}</p>}
      {voice.leaky && !voice.error && (
        <p className="notice-warn">
          El micro está oyendo la canción por los altavoces: se la quito al micro para quedarme con tu voz, pero si suena más fuerte que tú puede perderse alguna nota. Con <b>auriculares</b> te sigue solo a ti.
        </p>
      )}
      {duet && friend.error && <p className="notice-warn">{friend.error}</p>}
      {duet && friend.listening && (
        <div className="sing-duet-meter" title="Lo que llega del sonido del PC (tu amigo), ya sin la canción">
          <span className="muted">Sonido del PC (tu amigo)</span>
          <span className="piano-fall-meter on"><SmoothFill value={(friend.cancel.levelDb + 60) / 60} /></span>
          <span className="muted" style={{ fontSize: 12 }}>{friend.cancel.levelDb > -50 ? 'llega sonido' : 'no llega nada: en Discord, Ajustes de voz → Dispositivo de salida «Predeterminado»'}</span>
        </div>
      )}
      {duet && (
        <p className="muted sing-duet-help">
          {friend.listening
            ? friend.cancel.confidence > 0.3
              ? `Escuchando a tu amigo: se quita la canción del sonido del PC (llega con ${friend.cancel.delayMs} ms de retraso).`
              : 'Escuchando a tu amigo por el sonido del PC.'
            : 'Al empezar, la app escucha el sonido del PC (donde llega tu amigo por Discord) y le quita la canción.'}{' '}
          Para que cada voz vaya a su bola: <strong>tú y tu amigo con auriculares</strong> (si no, tu micro oye a tu amigo y el suyo manda la canción con retraso).
        </p>
      )}
    </div>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}