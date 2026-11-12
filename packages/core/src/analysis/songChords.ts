/**
 * Acordes de una canción grabada completa (no en directo). El detector en vivo reacciona a cada
 * nota; en una canción eso convierte las notas de paso, los adornos y la melodía en acordes
 * falsos. Aquí se trabaja como un músico que saca una canción de oído:
 *
 *  1. se sigue el pulso (la batería) y se suma lo que suena en cada pulso;
 *  2. cada pulso se compara con las 24 tríadas mayores y menores, con el bajo como pista de la raíz;
 *  3. se calcula la tonalidad y se prefieren sus acordes;
 *  4. se elige la secuencia más probable entera (Viterbi): cambiar de acorde cuesta, y cuesta
 *     menos al principio del compás, que es donde cambian las canciones.
 */
import { chord, type Chord } from '../theory/chord.js';
import { key as makeKey, type Key } from '../theory/key.js';
import { spellPitchClass } from './listen.js';

export interface ChromaFrame {
  /** Centro de la ventana analizada, en segundos. */
  time: number;
  /** Energía por clase de altura (12 valores). */
  chroma: number[];
  /** Clase de altura del bajo (0–11) o null si no se oye. */
  bass: number | null;
  /** Volumen de la ventana (para saber cuándo no suena nada). */
  rms: number;
}

export interface AudioChordSegment {
  start: number;
  end: number;
  chord: Chord;
  symbol: string;
}

export interface AudioBar {
  start: number;
  end: number;
  /** Uno o dos acordes («C» o «C G»). */
  bar: string;
}

export interface AudioChordAnalysis {
  segments: AudioChordSegment[];
  bars: AudioBar[];
  key: Key | null;
  beats: number[];
  /** Índice del primer pulso que es comienzo de compás. */
  downbeat: number;
}

/* ------------------------------------------------------------------ *
 *  Pulso
 * ------------------------------------------------------------------ */

/**
 * Curva de ataques: cuánto sube la energía en cada instante (de una señal mono, mejor la
 * batería). `hop` en segundos.
 */
export function onsetEnvelope(signal: Float32Array, sampleRate: number, hop = 0.01): Float32Array {
  const step = Math.max(1, Math.round(hop * sampleRate));
  const n = Math.floor(signal.length / step);
  const energy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = i * step; j < (i + 1) * step; j++) sum += signal[j]! * signal[j]!;
    energy[i] = Math.log1p(1000 * (sum / step));
  }
  const out = new Float32Array(n);
  for (let i = 1; i < n; i++) out[i] = Math.max(0, energy[i]! - energy[i - 1]!);
  return out;
}

/**
 * Los pulsos de la canción: se busca la fase que mejor cae sobre los ataques y luego cada pulso
 * se ajusta un poco hacia el ataque más cercano (los músicos no son un metrónomo).
 */
export function trackBeats(onset: Float32Array, hop: number, bpm: number, duration: number): number[] {
  if (!(bpm > 0) || !(hop > 0) || !Number.isFinite(bpm)) return regularBeats(duration);
  const period = 60 / bpm;
  const at = (t: number) => {
    const i = Math.round(t / hop);
    return i >= 0 && i < onset.length ? onset[i]! : 0;
  };
  // Fase global.
  let bestPhase = 0;
  let bestSum = -1;
  for (let phase = 0; phase < period; phase += hop) {
    let sum = 0;
    for (let t = phase; t < duration; t += period) sum += Math.max(at(t - hop), at(t), at(t + hop));
    if (sum > bestSum) {
      bestSum = sum;
      bestPhase = phase;
    }
  }
  // Seguimiento local: ±8 % del periodo, con preferencia por lo previsto.
  const beats: number[] = [];
  let t = bestPhase;
  const window = period * 0.08;
  while (t < duration) {
    let best = t;
    let bestScore = -1;
    for (let d = -window; d <= window; d += hop) {
      const score = at(t + d) * Math.exp(-((d / window) ** 2));
      if (score > bestScore) {
        bestScore = score;
        best = t + d;
      }
    }
    // Sin ataque claro, se mantiene el pulso previsto.
    const chosen = bestScore > 0.05 ? best : t;
    beats.push(chosen);
    t = chosen + period;
  }
  return beats;
}

/**
 * La afinación de toda la canción (media circular de la de cada ventana, pesada por volumen).
 * Una grabación entera está afinada igual de principio a fin.
 */
export function songTuning(samples: { cents: number; weight: number }[]): number {
  let x = 0;
  let y = 0;
  for (const s of samples) {
    const a = (2 * Math.PI * s.cents) / 100;
    x += Math.cos(a) * s.weight;
    y += Math.sin(a) * s.weight;
  }
  return x === 0 && y === 0 ? 0 : (Math.atan2(y, x) / (2 * Math.PI)) * 100;
}

/**
 * Clases de altura que suenan en el instante `t` según unas notas transcritas por la red
 * neuronal ([inicio, fin, midi, intensidad], ordenadas por inicio): un cromagrama sin armónicos
 * ni ruido. `from` es un índice de búsqueda que avanza solo (pasar el mismo objeto cada vez).
 */
export function noteChromaAt(notes: [number, number, number, number][], t: number, cursor: { i: number }, window = 0.1): number[] {
  const out = new Array<number>(12).fill(0);
  // Las notas empiezan en orden; una nota larga puede seguir sonando: se mira un margen de 4 s atrás.
  while (cursor.i < notes.length && notes[cursor.i]![0] < t - 4) cursor.i++;
  for (let i = cursor.i; i < notes.length && notes[i]![0] <= t + window; i++) {
    const n = notes[i]!;
    if (n[1] < t - window) continue;
    out[n[2] % 12]! += 0.3 + n[3];
  }
  return out;
}

/** Pulsos regulares cuando no hay tempo (sin batería): cada medio segundo. */
export function regularBeats(duration: number, period = 0.5): number[] {
  const out: number[] = [];
  for (let t = 0; t < duration; t += period) out.push(t);
  return out;
}

/* ------------------------------------------------------------------ *
 *  Tonalidad
 * ------------------------------------------------------------------ */

// Perfiles de Krumhansl-Kessler.
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

const rotate = (profile: number[], tonic: number) => profile.map((_, i) => profile[(i - tonic + 12) % 12]!);

export function keyFromChroma(total: number[]): { tonic: number; minor: boolean; score: number }[] {
  const out: { tonic: number; minor: boolean; score: number }[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    out.push({ tonic, minor: false, score: pearson(total, rotate(MAJOR_PROFILE, tonic)) });
    out.push({ tonic, minor: true, score: pearson(total, rotate(MINOR_PROFILE, tonic)) });
  }
  return out.sort((a, b) => b.score - a.score);
}

/* ------------------------------------------------------------------ *
 *  Acordes
 * ------------------------------------------------------------------ */

interface State {
  root: number;
  minor: boolean;
  /** Estado «no suena ningún acorde». */
  none?: boolean;
}

const STATES: State[] = [
  ...Array.from({ length: 12 }, (_, r) => ({ root: r, minor: false })),
  ...Array.from({ length: 12 }, (_, r) => ({ root: r, minor: true })),
  { root: 0, minor: false, none: true },
];

const TEMPLATES = STATES.map((s) => {
  const t = new Array<number>(12).fill(0);
  if (s.none) return t;
  t[s.root] = 1;
  t[(s.root + (s.minor ? 3 : 4)) % 12] = 1;
  t[(s.root + 7) % 12] = 1;
  return t;
});

/** Cuánto encaja un acorde en la tonalidad: diatónico, prestado habitual o ajeno. */
function keyFit(s: State, tonic: number, minor: boolean): number {
  if (s.none) return 0;
  const deg = (s.root - tonic + 12) % 12;
  // Grados diatónicos de la escala mayor relativa.
  const majorTonic = minor ? (tonic + 3) % 12 : tonic;
  const d = (s.root - majorTonic + 12) % 12;
  const diatonicMajor = new Set([0, 5, 7]);
  const diatonicMinor = new Set([2, 4, 9]);
  if (!s.minor && diatonicMajor.has(d)) return 1;
  if (s.minor && diatonicMinor.has(d)) return 1;
  // Prestados muy comunes: V mayor en menor, IV menor y bVII en mayor, bVI y bIII.
  if (minor && !s.minor && deg === 7) return 0.7;
  if (!minor && s.minor && deg === 5) return 0.5;
  if (!minor && !s.minor && (deg === 10 || deg === 8 || deg === 3)) return 0.5;
  if (!s.minor && (deg === 2 || deg === 4 || deg === 9)) return 0.3; // dominantes secundarias
  return 0;
}

/**
 * La tonalidad que mejor explica una secuencia de acordes (índices de STATES, uno por pulso).
 * `keys` son las candidatas por las notas (perfil de Krumhansl), que deshacen empates.
 */
function keyFromChords(
  path: number[],
  keys: { tonic: number; minor: boolean; score: number }[],
): { tonic: number; minor: boolean; score: number } {
  const beatsOf = new Map<number, number>();
  let total = 0;
  for (const si of path) {
    if (STATES[si]!.none) continue;
    beatsOf.set(si, (beatsOf.get(si) ?? 0) + 1);
    total++;
  }
  if (!total) return keys[0]!;
  const sounding = path.filter((si) => !STATES[si]!.none);
  const first = sounding[0]!;
  const last = sounding[sounding.length - 1]!;
  const fitOf = (tonic: number, minor: boolean) => {
    let fit = 0;
    for (const [si, beats] of beatsOf) {
      const f = keyFit(STATES[si]!, tonic, minor);
      // Diatónico cuenta entero; un prestado habitual, algo; uno ajeno resta.
      fit += beats * (f >= 1 ? 1 : f >= 0.5 ? 0.3 : f > 0 ? 0 : -0.7);
    }
    return fit / total;
  };
  const tonicIndex = (tonic: number, minor: boolean) => (minor ? 12 : 0) + tonic;
  const scored = keys.map((c) => ({ ...c, fit: fitOf(c.tonic, c.minor) }));
  const bestFit = Math.max(...scored.map((c) => c.fit));
  let best = keys[0]!;
  let bestHome = -Infinity;
  for (const c of scored) {
    if (c.fit < bestFit - 0.04) continue;
    const ti = tonicIndex(c.tonic, c.minor);
    let home = (beatsOf.get(ti) ?? 0) * (c.minor ? 1 : 1.15);
    if (first === ti) home += total * 0.05;
    if (last === ti) home += total * 0.05;
    home += total * 0.15 * c.score;
    if (home > bestHome) {
      bestHome = home;
      best = c;
    }
  }
  return best;
}

export interface AudioChordOptions {
  beatsPerBar?: number;
  /** Lo que cuesta cambiar de acorde fuera del comienzo de compás (en unidades de parecido). */
  changePenalty?: number;
  /** Cuánto manda el bajo sobre la raíz (0,6 por defecto; más si el bajo viene de una transcripción fiable). */
  bassWeight?: number;
  /** Pulso (índice) que empieza compás, si se sabe (de la red de pulsos): no se busca. */
  downbeat?: number;
}

/**
 * Los acordes de una canción a partir de su cromagrama, el bajo y los pulsos.
 */
export function chordsFromAudio(frames: ChromaFrame[], beats: number[], options: AudioChordOptions = {}): AudioChordAnalysis {
  const beatsPerBar = options.beatsPerBar ?? 4;
  const base = options.changePenalty ?? 0.9;
  const bassWeight = options.bassWeight ?? 0.6;
  const empty: AudioChordAnalysis = { segments: [], bars: [], key: null, beats, downbeat: 0 };
  if (!frames.length || beats.length < 2) return empty;

  // 1. Lo que suena en cada pulso.
  const n = beats.length;
  const chromaBy: number[][] = Array.from({ length: n }, () => new Array<number>(12).fill(0));
  const bassBy: number[][] = Array.from({ length: n }, () => new Array<number>(12).fill(0));
  const rmsBy = new Array<number>(n).fill(0);
  const countBy = new Array<number>(n).fill(0);
  let bi = 0;
  const loudest = Math.max(...frames.map((f) => f.rms));
  for (const f of frames) {
    while (bi + 1 < n && f.time >= beats[bi + 1]!) bi++;
    if (f.time < beats[0]!) continue;
    const max = Math.max(...f.chroma);
    if (max > 0) for (let i = 0; i < 12; i++) chromaBy[bi]![i]! += f.chroma[i]! / max;
    if (f.bass !== null) bassBy[bi]![f.bass]! += 1;
    rmsBy[bi]! += f.rms;
    countBy[bi]! += 1;
  }
  for (let b = 0; b < n; b++) if (countBy[b]) rmsBy[b]! /= countBy[b]!;

  // 2. Tonalidad (el bajo pesa: marca bien la tónica).
  const total = new Array<number>(12).fill(0);
  for (let b = 0; b < n; b++) {
    const s = chromaBy[b]!.reduce((x, y) => x + y, 0) || 1;
    const bs = bassBy[b]!.reduce((x, y) => x + y, 0) || 1;
    for (let i = 0; i < 12; i++) total[i]! += chromaBy[b]![i]! / s + (0.5 * bassBy[b]![i]!) / bs;
  }
  const keys = keyFromChroma(total);
  let k = keys[0]!;

  // 3. Parecido de cada pulso con cada acorde.
  // Silencio: nada suena, o casi nada frente a lo más fuerte (y si todo es silencio, todo lo es).
  const silent = (b: number) => countBy[b] === 0 || loudest <= 0 || rmsBy[b]! <= loudest * 0.03 || chromaBy[b]!.every((x) => x === 0);
  const emission = (keyTonic: number, keyMinor: boolean) =>
    chromaBy.map((c, b) => {
      const bs = bassBy[b]!.reduce((x, y) => x + y, 0);
      return STATES.map((s, si) => {
        if (s.none) return silent(b) ? 1 : -0.4;
        if (silent(b)) return -0.5;
        let score = pearson(c, TEMPLATES[si]!);
        if (bs > 0) {
          const bp = bassBy[b]!.map((x) => x / bs);
          const third = (s.root + (s.minor ? 3 : 4)) % 12;
          const fifth = (s.root + 7) % 12;
          const out = 1 - bp[s.root]! - bp[third]! - bp[fifth]!;
          // En una banda, el bajo es la pista más fiable de la raíz: una guitarra o un teclado que
          // mantienen una nota (un pedal) no deben tapar los cambios que marca el bajo.
          score += bassWeight * (bp[s.root]! + 0.3 * (bp[third]! + bp[fifth]!) - 0.7 * out);
        }
        // Los de la tonalidad ganan un poco; los ajenos (un Bbm en Mi menor) necesitan pruebas claras.
        const fit = keyFit(s, keyTonic, keyMinor);
        score += 0.12 * fit - (fit === 0 ? 0.12 : 0);
        return score;
      });
    });

  // 4. Viterbi: la secuencia entera más probable.
  const viterbi = (em: number[][], penaltyAt: (b: number) => number): { path: number[]; score: number } => {
    const S = STATES.length;
    let prev = em[0]!.slice();
    const back: Int8Array[] = [new Int8Array(S)];
    for (let b = 1; b < n; b++) {
      const p = penaltyAt(b);
      let bestPrev = 0;
      for (let s = 1; s < S; s++) if (prev[s]! > prev[bestPrev]!) bestPrev = s;
      const cur = new Array<number>(S);
      const bk = new Int8Array(S);
      for (let s = 0; s < S; s++) {
        const stay = prev[s]!;
        const jump = prev[bestPrev]! - p;
        if (stay >= jump) {
          cur[s] = stay + em[b]![s]!;
          bk[s] = s;
        } else {
          cur[s] = jump + em[b]![s]!;
          bk[s] = bestPrev;
        }
      }
      back.push(bk);
      prev = cur;
    }
    let s = 0;
    for (let i = 1; i < S; i++) if (prev[i]! > prev[s]!) s = i;
    const score = prev[s]!;
    const path = new Array<number>(n);
    for (let b = n - 1; b >= 0; b--) {
      path[b] = s;
      s = back[b]![s]!;
    }
    return { path, score };
  };

  let em = emission(k.tonic, k.minor);
  const half = beatsPerBar % 2 === 0 ? beatsPerBar / 2 : -1;
  const penaltyFor = (downbeat: number) => (b: number) => {
    const pos = (((b - downbeat) % beatsPerBar) + beatsPerBar) % beatsPerBar;
    return pos === 0 ? base * 0.25 : pos === half ? base * 0.6 : base * 1.4;
  };
  // Dónde empieza el compás: la colocación con la que la canción se explica mejor (los cambios
  // caen al principio del compás y los acordes largos no cruzan la barra).
  let downbeat = options.downbeat !== undefined ? ((options.downbeat % beatsPerBar) + beatsPerBar) % beatsPerBar : 0;
  let best = viterbi(em, penaltyFor(downbeat));
  for (let p = 1; p < beatsPerBar && options.downbeat === undefined; p++) {
    const r = viterbi(em, penaltyFor(p));
    if (r.score > best.score) {
      best = r;
      downbeat = p;
    }
  }
  let path = best.path;
  const penaltyAt = penaltyFor(downbeat);

  // La tonalidad, ahora con los acordes (como la saca un músico). Las notas solas confunden
  // tonalidades que comparten casi todas: Si bemol mayor y Re menor, Re mayor y Si menor, Do y Sol.
  // Primero, en qué tonalidades encajan los acordes que suenan (un Dm que dura media canción
  // descarta Sol mayor); entre las que encajan casi igual, la del acorde de «casa»: el que más
  // suena, con el que empieza y acaba la canción. Ante la duda, mayor (lo habitual en pop y rock).
  const home = keyFromChords(path, keys);
  if (home.tonic !== k.tonic || home.minor !== k.minor) {
    k = home;
    em = emission(k.tonic, k.minor);
    path = viterbi(em, penaltyAt).path;
  }

  const theKey = makeKey(spellPitchClass(k.tonic), k.minor ? 'minor' : 'major');
  const spelledKey = makeKey(spellPitchClass(k.tonic, theKey), theKey.mode);
  // Tercera dudosa: si en toda la canción, cuando suena esa raíz, la tercera mayor y la menor
  // suenan casi igual, es un acorde de quinta (power chord) con melodía encima, no D ni Dm.
  const thirds = Array.from({ length: 12 }, () => ({ major: 0, minor: 0, root: 0 }));
  for (let b = 0; b < n; b++) {
    const s = STATES[path[b]!]!;
    if (s.none) continue;
    const c = chromaBy[b]!;
    thirds[s.root]!.major += c[(s.root + 4) % 12]!;
    thirds[s.root]!.minor += c[(s.root + 3) % 12]!;
    thirds[s.root]!.root += c[s.root]!;
  }
  // Coherencia: una misma raíz no cambia de mayor a menor de un tramo a otro por ruido. En toda la
  // canción manda la tercera que más suena con esa raíz; solo un tramo con su tercera muy clara
  // (1,6 veces la otra) conserva la contraria (mezcla modal de verdad, como un IV menor).
  for (let b = 0; b < n; ) {
    const s = STATES[path[b]!]!;
    let e = b + 1;
    while (e < n && !STATES[path[e]!]!.none && STATES[path[e]!]!.root === s.root && !s.none) e++;
    if (!s.none) {
      let maj = 0;
      let min = 0;
      for (let i = b; i < e; i++) {
        maj += chromaBy[i]![(s.root + 4) % 12]!;
        min += chromaBy[i]![(s.root + 3) % 12]!;
      }
      const t = thirds[s.root]!;
      const localMinor = min > maj * 1.6 ? true : maj > min * 1.6 ? false : null;
      const globalMinor = t.minor > t.major * 1.15 ? true : t.major > t.minor * 1.15 ? false : null;
      const minor = localMinor ?? globalMinor;
      if (minor !== null) for (let i = b; i < e; i++) path[i] = minor ? 12 + s.root : s.root;
    }
    b = e;
  }
  // Si la raíz es de la tonalidad, la tercera dudosa se resuelve con la de la escala (en Do mayor,
  // un Re dudoso es Dm): así todo son acordes que se pueden tocar. Solo una raíz ajena queda en quinta.
  const majorTonic = k.minor ? (k.tonic + 3) % 12 : k.tonic;
  const diatonicQuality = (root: number): 'major' | 'minor' | null => {
    const d = (root - majorTonic + 12) % 12;
    return [0, 5, 7].includes(d) ? 'major' : [2, 4, 9].includes(d) ? 'minor' : null;
  };
  // Tercera dudosa: las dos suenan casi igual, o ninguna suena frente a la raíz (quinta pura).
  const ambiguousOf = (t: { major: number; minor: number; root: number }) => {
    const hi = Math.max(t.major, t.minor);
    if (t.root <= 0) return false;
    return hi < 0.2 * t.root || (hi > 0 && Math.min(t.major, t.minor) / hi > 0.8);
  };
  const power = thirds.map((t, root) => ambiguousOf(t) && diatonicQuality(root) === null);
  const resolved = thirds.map((t, root) => {
    const ambiguous = ambiguousOf(t);
    return ambiguous ? diatonicQuality(root) : null;
  });
  const minorOf = (s: State) => (resolved[s.root] ? resolved[s.root] === 'minor' : s.minor);
  const chordOf = (s: State): Chord => chord(spellPitchClass(s.root, spelledKey), power[s.root] ? 'power' : minorOf(s) ? 'minor' : 'major');
  const symbolOf = (s: State) => {
    const c = chordOf(s);
    const r = c.root;
    return `${r.letter}${r.accidental > 0 ? '#'.repeat(r.accidental) : 'b'.repeat(-r.accidental)}${power[s.root] ? '5' : minorOf(s) ? 'm' : ''}`;
  };

  // 5. Tramos.
  const segments: AudioChordSegment[] = [];
  const endOf = (b: number) => (b + 1 < n ? beats[b + 1]! : beats[b]! + (beats[b]! - beats[b - 1]!));
  for (let b = 0; b < n; b++) {
    const s = STATES[path[b]!]!;
    if (s.none) continue;
    const last = segments[segments.length - 1];
    const sym = symbolOf(s);
    if (last && last.symbol === sym && Math.abs(last.end - beats[b]!) < 0.01) last.end = endOf(b);
    else segments.push({ start: beats[b]!, end: endOf(b), chord: chordOf(s), symbol: sym });
  }

  // 6. Compases (desde el primer comienzo de compás con acorde).
  const bars: AudioBar[] = [];
  const firstChordBeat = path.findIndex((s) => !STATES[s]!.none);
  if (firstChordBeat >= 0) {
    let start = downbeat;
    while (start + beatsPerBar <= firstChordBeat) start += beatsPerBar;
    if (start > firstChordBeat) start -= beatsPerBar;
    // Sin compás completo antes (anacrusa): se empieza en el primer compás entero, sin correr la cuadrícula.
    if (start < 0) start += beatsPerBar;
    let previous = '';
    for (let b = start; b + 1 < n; b += beatsPerBar) {
      const nameAt = (i: number) => {
        const st = i < n ? STATES[path[i]!]! : null;
        return st && !st.none ? symbolOf(st) : '';
      };
      const a = nameAt(b) || nameAt(b + 1) || previous;
      const c = half > 0 ? nameAt(b + half) || a : a;
      const bar = a && c && a !== c ? `${a} ${c}` : a || c;
      const end = b + beatsPerBar < n ? beats[b + beatsPerBar]! : endOf(Math.min(n - 1, b + beatsPerBar - 1));
      if (bar) bars.push({ start: beats[b]!, end, bar });
      previous = c || a || previous;
    }
    // Compases vacíos al final (silencio) fuera.
    while (bars.length && path.slice(Math.max(0, n - 1)).every((s) => STATES[s]!.none) && bars[bars.length - 1]!.start > (segments[segments.length - 1]?.end ?? 0)) bars.pop();
  }

  return { segments, bars, key: spelledKey, beats, downbeat };
}

/**
 * Los acordes de la canción como tramos de tiempo, sacados de los compases (uno o dos acordes
 * por compás, el segundo desde la mitad). Es la misma información que se ve al tocar la
 * progresión, así que lo que se resalta y lo que se muestra junto al vídeo coinciden siempre.
 * `map` cambia cada símbolo (p. ej. a tríada sencilla).
 */
export function barChordSegments(bars: AudioBar[], map: (symbol: string) => string = (s) => s): { start: number; end: number; symbol: string }[] {
  const out: { start: number; end: number; symbol: string }[] = [];
  for (const b of bars) {
    const syms = b.bar.split(' ').filter(Boolean).map(map);
    const mid = (b.start + b.end) / 2;
    const parts = syms.length > 1 ? [{ start: b.start, end: mid, symbol: syms[0]! }, { start: mid, end: b.end, symbol: syms[1]! }] : syms.length ? [{ start: b.start, end: b.end, symbol: syms[0]! }] : [];
    for (const p of parts) {
      const last = out[out.length - 1];
      if (last && last.symbol === p.symbol && Math.abs(last.end - p.start) < 0.05) last.end = p.end;
      else out.push(p);
    }
  }
  return out;
}

/**
 * Pulsos de una red neuronal (`beats`, `downbeats` en segundos) → el tempo y el primer pulso que empieza
 * compás (para compases de `beatsPerBar`). Los comienzos de compás de la red votan su posición; si no hay
 * una clara mayoría (en música libre la red duda), `downbeat` es null y se busca por los acordes.
 */
export function neuralMeter(beats: number[], downbeats: number[], beatsPerBar = 4): { bpm: number | null; downbeat: number | null } {
  if (beats.length < 8) return { bpm: null, downbeat: null };
  const ibi = beats.slice(1).map((b, i) => b - beats[i]!).sort((a, b) => a - b);
  const med = ibi[ibi.length >> 1]!;
  const bpm = med > 0 ? Math.round((60 / med) * 10) / 10 : null;
  const votes = new Array<number>(beatsPerBar).fill(0);
  let total = 0;
  let j = 0;
  for (const d of downbeats) {
    while (j + 1 < beats.length && Math.abs(beats[j + 1]! - d) <= Math.abs(beats[j]! - d)) j++;
    if (Math.abs(beats[j]! - d) > 0.08) continue;
    votes[j % beatsPerBar]!++;
    total++;
  }
  const best = votes.indexOf(Math.max(...votes));
  return { bpm, downbeat: total >= 4 && votes[best]! >= total * 0.5 ? best : null };
}
