/**
 * Escucha de instrumentos: del audio crudo a notas y acordes.
 *
 * TypeScript puro y sin dependencias de plataforma (no toca Web Audio), así que
 * se puede probar con señales sintéticas y reutilizar en web, escritorio o móvil.
 *
 * Tubería:
 *   1. FFT con ventana de Hann y picos interpolados (precisión de ~1 cent).
 *   2. Estimación de afinación global (una guitarra un poco baja sigue funcionando).
 *   3. Estimación polifónica de grave a agudo: cada pico que resulta ser un armónico
 *      de una nota más grave se descarta. Evita el error clásico del cromagrama,
 *      donde el 5º armónico de la fundamental parece una 3ª mayor (y un acorde menor
 *      se confunde con uno mayor).
 *   4. Comparación con el catálogo de acordes, usando el bajo para resolver
 *      ambigüedades (Am7 frente a C6, Csus2 frente a Gsus4...).
 *   5. `ChordTracker` estabiliza el resultado en el tiempo y decide cuándo capturar.
 */

import { CHORD_TYPES, chord, withBass, type Chord } from '../theory/chord.js';
import { chroma, type Note } from '../theory/note.js';
import {
  diatonicChords,
  fifths,
  key as makeKey,
  keyScale,
  keySignature,
  type Key,
} from '../theory/key.js';
import { estimatePitch, type PitchEstimate, type PitchRange } from './pitch.js';

export interface DetectedNote {
  /** Número MIDI más cercano (C4 = 60). */
  midi: number;
  /** Frecuencia medida del parcial fundamental, en Hz. */
  frequency: number;
  /** Desviación respecto a A4 = 440 Hz, en cents. Sirve de afinador. */
  cents: number;
  /** Fuerza relativa dentro del frame (0–1). */
  strength: number;
}

export interface ChordCandidate {
  /** Clase de altura de la fundamental (C = 0). */
  root: number;
  /** Clave del tipo de acorde en `CHORD_TYPES`. */
  type: string;
  /** Clase de altura del bajo, si es distinta de la fundamental y pertenece al acorde. */
  bass: number | null;
  /** Puntuación bruta del encaje. */
  score: number;
  /** Seguridad orientativa (0–1): no es una probabilidad calibrada. */
  confidence: number;
}

export interface FrameAnalysis {
  /** RMS de todo el frame. */
  rms: number;
  /** RMS de las últimas muestras: reacciona antes y permite detectar ataques. */
  rmsShort: number;
  /** Desviación global de afinación estimada, en cents. */
  tuningCents: number;
  /** Notas detectadas, de grave a agudo. */
  notes: DetectedNote[];
  /** Energía por clase de altura (0–1), incluidos los armónicos. */
  chroma: number[];
  /** Todas las alturas tocadas (MIDI), octavas incluidas: ayudan a deducir la posición. */
  allMidis: number[];
  /** Hace cuántos ms ocurrió el salto de nivel más claro de las últimas muestras. */
  attackOffsetMs: number;
  /** Cuánto subió la energía en ese salto: por encima de 2,5 suele ser un ataque real. */
  attackRise: number;
  /** Candidatos ordenados de mejor a peor (vacío si no hay un acorde). */
  candidates: ChordCandidate[];
  /** La nota más grave que suena con fuerza (MIDI), con su octava: el bajo real del acorde. */
  lowestNote: number | null;
  /** Altura medida sobre la forma de onda de los últimos 37 ms: la octava real de una nota sola. */
  pitch: PitchEstimate | null;
  /** La nota que acaba de entrar mientras otras siguen sonando (MIDI), si la hay. */
  newNote: number | null;
  /**
   * Cuánto se parece la señal a una guitarra saturada (0 limpia, 1 distorsión fuerte), según lo
   * aplastada que está la forma de onda. La distorsión inventa notas por intermodulación.
   */
  distortion?: number;
}

/** Decide qué acordes se pueden proponer. */
export type ChordFilter = (root: number, type: string) => boolean;

/** Los acordes de una canción normal. Con menos candidatos, el detector duda menos. */
const BASIC_TYPES = new Set(['major', 'minor', 'dominant7', 'minor7', 'major7', 'sus2', 'sus4', 'power']);

/** Solo acordes básicos: el modo recomendado para componer. */
export const basicChordsFilter: ChordFilter = (_root, type) => BASIC_TYPES.has(type);

/** Solo los acordes propios de una tonalidad, más quintas y suspendidos sobre sus grados. */
export function keyChordsFilter(k: Key): ChordFilter {
  const allowed = new Set<string>();
  const degrees = new Set<number>();
  for (const c of [...diatonicChords(k), ...diatonicChords(k, true)]) {
    allowed.add(`${chroma(c.root)}:${c.type}`);
    degrees.add(chroma(c.root));
  }
  return (root, type) =>
    allowed.has(`${root}:${type}`) || (degrees.has(root) && (type === 'power' || type === 'sus2' || type === 'sus4'));
}

export interface AnalyzeOptions {
  /** Tonalidad de referencia: da una ligera preferencia a sus acordes. */
  key?: Key;
  /** Limita los acordes que se pueden proponer. */
  filter?: ChordFilter;
  /** Por debajo de este RMS el frame se considera silencio. */
  silenceRms?: number;
  /** Qué se está tocando: ajusta el registro, cuántas notas caben y cómo se lee el bajo. */
  instrument?: ListenInstrument;
  /**
   * Afinación fija en cents (de una canción entera). Sin ella se estima en cada ventana.
   */
  tuningCents?: number;
}

/** Instrumentos que se pueden escuchar. */
export type ListenInstrument = 'electric' | 'acoustic' | 'bass' | 'ukulele' | 'charango' | 'violin' | 'piano' | 'drums';

export interface ListenProfile {
  label: string;
  /** Registro posible, en MIDI: fuera de él lo que aparezca son armónicos o subarmónicos. */
  minMidi: number;
  maxMidi: number;
  /** Notas distintas que puede dar a la vez. */
  maxNotes: number;
  /** Frecuencia más grave que se analiza: más abajo solo hay zumbido de red. */
  minFreq: number;
  /** Rango y ventana de la medida de altura de una nota sola. */
  pitch: PitchRange;
  /**
   * Afinación reentrante (ukelele, charango): la cuerda más grave no está en un extremo, así
   * que la nota más grave no dice cuál es el bajo del acorde ni su inversión.
   */
  reentrant: boolean;
  /** Cuánto suben sus armónicos, en cents por h²: las cuerdas gruesas y tensas del piano, más. */
  stretch: number;
  /** La batería no tiene notas: se escucha con otro detector. */
  pitched: boolean;
  /** Armónicos que debe conservar una nota sola: un bajo o un piano suaves apenas tienen agudos. */
  seriesHarmonics: number;
  /**
   * Si sus armónicos caen con el orden (piano: ~1/h; cuerdas de nailon de ukelele y charango,
   * más deprisa), una nota que coincide con un armónico de
   * otra más grave se nota por encima de lo que esa caída predice. En una guitarra por entrada
   * directa los armónicos son casi planos y no se puede suponer.
   */
  harmonicDecay?: number;
  /** Se puede tocar una quinta sola (power chord). En ukelele y charango casi nunca. */
  powerChords: boolean;
  /**
   * Notas distintas para hablar de acorde. En un bajo, dos notas a la vez suelen ser la cola de
   * una y el ataque de la siguiente: hace falta un acorde de verdad, de tres.
   */
  minChordNotes: number;
}

const GUITAR_PROFILE: ListenProfile = {
  label: 'Guitarra eléctrica',
  minMidi: 38, // D2: cubre drop D. Más abajo los subarmónicos dan falsos positivos.
  maxMidi: 88, // E6: traste 24 de la 1.ª cuerda.
  maxNotes: 6,
  minFreq: 65, // Por debajo de C2: solo zumbido de red (50/60 Hz).
  pitch: { minHz: 64, maxHz: 1400, windowSeconds: 0.0215 },
  reentrant: false,
  stretch: 0.3,
  pitched: true,
  seriesHarmonics: 8,
  powerChords: true,
  minChordNotes: 2,
};

export const LISTEN_PROFILES: Record<ListenInstrument, ListenProfile> = {
  electric: GUITAR_PROFILE,
  acoustic: { ...GUITAR_PROFILE, label: 'Guitarra acústica' },
  // E1 a G4 (traste 24 de la 4.ª). El periodo de E1 dura 24 ms: la ventana debe abarcar dos.
  bass: { label: 'Bajo', minMidi: 28, maxMidi: 67, maxNotes: 4, minFreq: 38, pitch: { minHz: 38, maxHz: 450, windowSeconds: 0.05 }, reentrant: false, stretch: 0.3, pitched: true, seriesHarmonics: 5, powerChords: true, minChordNotes: 3 },
  // G4 C4 E4 A4, también con G3 grave. Cuatro cuerdas: como mucho cuatro notas.
  ukulele: { label: 'Ukelele', minMidi: 55, maxMidi: 84, maxNotes: 4, minFreq: 180, pitch: { minHz: 190, maxHz: 1400, windowSeconds: 0.0215 }, reentrant: true, stretch: 0.3, pitched: true, seriesHarmonics: 6, harmonicDecay: 1.5, powerChords: false, minChordNotes: 2 },
  // G4 C5 E5 A4 E5 en órdenes dobles; la orden central suele llevar E4 y E5.
  charango: { label: 'Charango', minMidi: 64, maxMidi: 93, maxNotes: 5, minFreq: 300, pitch: { minHz: 310, maxHz: 1900, windowSeconds: 0.0215 }, reentrant: true, stretch: 0.3, pitched: true, seriesHarmonics: 6, harmonicDecay: 1.5, powerChords: false, minChordNotes: 2 },
  // G3 a E7. Arco: sobre todo notas sueltas y dobles cuerdas; los armónicos caen como 1/h (diente de sierra).
  violin: { label: 'Violín', minMidi: 55, maxMidi: 100, maxNotes: 3, minFreq: 180, pitch: { minHz: 190, maxHz: 3200, windowSeconds: 0.0215 }, reentrant: false, stretch: 0.3, pitched: true, seriesHarmonics: 6, harmonicDecay: 1, powerChords: true, minChordNotes: 2 },
  // C1 a E7: las dos manos. Las cuerdas del piano son rígidas y sus armónicos suben bastante.
  piano: { label: 'Piano', minMidi: 24, maxMidi: 100, maxNotes: 10, minFreq: 30, pitch: { minHz: 31, maxHz: 2700, windowSeconds: 0.045 }, reentrant: false, stretch: 0.9, pitched: true, seriesHarmonics: 5, harmonicDecay: 1, powerChords: true, minChordNotes: 2 },
  drums: { ...GUITAR_PROFILE, label: 'Batería', pitched: false },
};

export const profileOf = (instrument: ListenInstrument | undefined): ListenProfile =>
  LISTEN_PROFILES[instrument ?? 'electric'] ?? GUITAR_PROFILE;

/** Añade al filtro de acordes lo que el instrumento no suele tocar. */
function withProfile(filter: ChordFilter | undefined, profile: ListenProfile): ChordFilter | undefined {
  if (profile.powerChords) return filter;
  return (root, type) => type !== 'power' && (!filter || filter(root, type));
}

const MAX_FREQ = 5000;
const SHORT_WINDOW = 1024;
const DEFAULT_SILENCE_RMS = 0.0008; // ≈ -62 dBFS

/* ------------------------------------------------------------------ *
 *  FFT
 * ------------------------------------------------------------------ */

class Fft {
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rev: Uint32Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  readonly window: Float64Array;

  constructor(readonly size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new Error(`El tamaño de la FFT debe ser potencia de 2: ${size}`);
    }
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((2 * Math.PI * i) / size);
    }
    const bits = Math.log2(size);
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.window = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
    }
  }

  /** Magnitudes de la mitad positiva del espectro, con ventana de Hann. */
  magnitudes(samples: ArrayLike<number>): Float64Array {
    const n = this.size;
    const { re, im, rev, cos, sin, window } = this;
    for (let i = 0; i < n; i++) {
      re[rev[i]!] = samples[i]! * window[i]!;
      im[i] = 0;
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const a = start + j;
          const b = a + half;
          const tr = re[b]! * cos[k]! + im[b]! * sin[k]!;
          const ti = im[b]! * cos[k]! - re[b]! * sin[k]!;
          re[b] = re[a]! - tr;
          im[b] = im[a]! - ti;
          re[a] = re[a]! + tr;
          im[a] = im[a]! + ti;
        }
      }
    }
    const mags = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) mags[i] = Math.hypot(re[i]!, im[i]!);
    return mags;
  }
}

const fftCache = new Map<number, Fft>();
function getFft(size: number): Fft {
  let f = fftCache.get(size);
  if (!f) {
    f = new Fft(size);
    fftCache.set(size, f);
  }
  return f;
}

/** Magnitudes del espectro (ventana de Hann) de `samples`, cuyo largo debe ser potencia de 2. */
export function magnitudeSpectrum(samples: ArrayLike<number>): Float64Array {
  return getFft(samples.length).magnitudes(samples);
}

/* ------------------------------------------------------------------ *
 *  Picos espectrales
 * ------------------------------------------------------------------ */

interface Peak {
  freq: number;
  /** Amplitud comprimida; se reduce al restar notas ya explicadas. */
  amp: number;
  /** Amplitud original (no se modifica). */
  raw: number;
}

function findPeaks(mags: Float64Array, sampleRate: number, fftSize: number, minFreq = GUITAR_PROFILE.minFreq): Peak[] {
  const binHz = sampleRate / fftSize;
  const lo = Math.max(2, Math.floor(minFreq / binHz));
  const hi = Math.min(mags.length - 2, Math.ceil(MAX_FREQ / binHz));
  let max = 0;
  for (let i = lo; i <= hi; i++) if (mags[i]! > max) max = mags[i]!;
  if (max <= 0) return [];
  const floor = max * 0.004; // -48 dB respecto al pico más fuerte.

  const peaks: Peak[] = [];
  for (let i = lo; i <= hi; i++) {
    const m = mags[i]!;
    if (m < floor || m < mags[i - 1]! || m <= mags[i + 1]!) continue;
    // Interpolación parabólica en escala logarítmica.
    const a = Math.log(mags[i - 1]! + 1e-12);
    const b = Math.log(m + 1e-12);
    const c = Math.log(mags[i + 1]! + 1e-12);
    const denom = a - 2 * b + c;
    const d = denom === 0 ? 0 : (0.5 * (a - c)) / denom;
    const amp = Math.exp(b - 0.25 * (a - c) * d) / max;
    peaks.push({ freq: (i + d) * binHz, amp: Math.sqrt(amp), raw: amp });
  }
  return peaks;
}

const midiToFreq = (midi: number, tuningCents = 0) =>
  440 * Math.pow(2, (midi - 69 + tuningCents / 100) / 12);
const freqToMidiFloat = (f: number) => 69 + 12 * Math.log2(f / 440);

/** Pico más fuerte en torno a `freq`, dentro de una tolerancia en cents. */
function peakNear(peaks: Peak[], freq: number, toleranceCents: number): Peak | null {
  const ratio = Math.pow(2, toleranceCents / 1200);
  const lo = freq / ratio;
  const hi = freq * ratio;
  // Búsqueda binaria: los picos están ordenados por frecuencia.
  let l = 0;
  let r = peaks.length;
  while (l < r) {
    const mid = (l + r) >> 1;
    if (peaks[mid]!.freq < lo) l = mid + 1;
    else r = mid;
  }
  let best: Peak | null = null;
  for (let i = l; i < peaks.length && peaks[i]!.freq <= hi; i++) {
    if (!best || peaks[i]!.raw > best.raw) best = peaks[i]!;
  }
  return best;
}

/** Desviación global de afinación: media circular de los picos fuertes y graves. */
function estimateTuning(peaks: Peak[]): number {
  const strong = peaks
    .filter((p) => p.freq < 1200)
    .sort((a, b) => b.raw - a.raw)
    .slice(0, 10);
  let x = 0;
  let y = 0;
  for (const p of strong) {
    const m = freqToMidiFloat(p.freq);
    const angle = 2 * Math.PI * (m - Math.round(m));
    x += Math.cos(angle) * p.raw;
    y += Math.sin(angle) * p.raw;
  }
  if (x === 0 && y === 0) return 0;
  return (Math.atan2(y, x) / (2 * Math.PI)) * 100;
}

/* ------------------------------------------------------------------ *
 *  Estimación polifónica
 * ------------------------------------------------------------------ */

/** Una nota tocada cae cerca de la nota temperada; más lejos es otra cosa. */
const NOTE_TOLERANCE_CENTS = 25;

/** Cuántas notas se buscan como máximo: una guitarra no da más de seis cuerdas. */
const MAX_SEARCH_NOTES = 8;
/** Armónicos que se comprueban de cada nota. */
const SERIES_HARMONICS = 10;
/** Una nota débil frente a la más clara del frame no se considera tocada. */
const NOTE_MIN_SALIENCE = 0.45;
/**
 * Una nota aguda suma pocos armónicos y puede quedar por debajo aun siendo real: vale si su
 * fundamental suena de verdad y sus armónicos bajos están casi todos. Un armónico suelto no.
 */
const WELL_FORMED_SALIENCE = 0.12;
const WELL_FORMED_FUNDAMENTAL = 0.2;
const WELL_FORMED_COVERAGE = 0.66;
/** Fundamental mínimo frente al 2.º armónico. Una pastilla lo atenúa, pero no lo elimina. */
const MIN_FUNDAMENTAL_RATIO = 0.25;
/** Nivel para anotar una octava de una nota ya encontrada. */
const OCTAVE_FLOOR = 0.25;
/** Parcial mínimo (comprimido) frente al pico más fuerte para contar como presente. */
const PARTIAL_FLOOR = 0.12;
/** Margen en cents para reconocer un parcial: las cuerdas reales suben en los altos. */
const SERIES_MATCH_CENTS = 30;
/** Margen sobre la caída prevista de los armónicos (instrumentos con armónicos decrecientes). */
const HARMONIC_MODEL_MARGIN = 1.3;
/**
 * Con armónicos que caen, un parcial ya explicado por una nota grave pertenece también a otra si
 * tras restar lo que esa nota predice conserva al menos esta parte: es la tecla tocada encima.
 */
const OWN_RESIDUAL = 0.4;
/**
 * Fuerza mínima de las otras notas para que lo que suena sea un acorde y no una tecla sola. Hacen
 * falta tres notas distintas: una tecla muy grave tiene el fundamental débil y su 3.er armónico
 * puede parecer una segunda nota.
 */
const CHORD_NOTE_STRENGTH = 0.25;

interface FoundNote {
  midi: number;
  freq: number;
  amp: number;
  salience: number;
  /** Su fundamental no es armónico de otra nota: cuenta lo que suena, no solo lo que suma. */
  own: boolean;
}

const pcOf = (midi: number) => ((midi % 12) + 12) % 12;

/** Parcial no explicado más cercano a `freq`, tolerando que las cuerdas suban en los altos. */
function partialAt(peaks: Peak[], residual: Float64Array, freq: number, h: number, stretch = GUITAR_PROFILE.stretch): number {
  const tolerance = SERIES_MATCH_CENTS + stretch * h * h;
  const ratio = Math.pow(2, tolerance / 1200);
  const lo = freq / ratio;
  const hi = freq * ratio * Math.pow(2, (stretch * h * h) / 1200);
  let l = 0;
  let r = peaks.length;
  while (l < r) {
    const mid = (l + r) >> 1;
    if (peaks[mid]!.freq < lo) l = mid + 1;
    else r = mid;
  }
  let best = -1;
  for (let i = l; i < peaks.length && peaks[i]!.freq <= hi; i++) {
    if (best < 0 || residual[i]! > residual[best]!) best = i;
  }
  return best;
}

/**
 * Estimación polifónica por series armónicas: se elige la nota cuya serie explica mejor lo que
 * queda del espectro, se resta esa serie y se repite.
 *
 * Una guitarra por entrada directa tiene los armónicos casi tan fuertes como la nota (la pastilla
 * mide la velocidad de la cuerda y resuena hacia los 3 kHz), de modo que mirar picos sueltos
 * inventa notas: el 5.º armónico de A2 parece un C♯5 y un Am se lee como A7. Al restar la serie
 * completa, esos picos ya no pueden nominar otra nota, y una nota real que coincide con un
 * armónico sobrevive solo si supera lo que esa serie explica.
 */
function estimateNotes(peaks: Peak[], tuningCents: number, allMidis: number[], profile: ListenProfile = GUITAR_PROFILE): DetectedNote[] {
  const { minMidi, maxMidi, stretch, harmonicDecay: decay } = profile;
  // Un piano da muchas más notas que una guitarra: se buscan algunas más de las que caben.
  const searchNotes = Math.max(MAX_SEARCH_NOTES, profile.maxNotes + 2);
  if (peaks.length === 0) return [];
  const residual = Float64Array.from(peaks, (p) => p.amp);
  // Parciales que ya pertenecen a la serie de una nota anterior.
  const claimed = new Uint8Array(peaks.length);
  const found: FoundNote[] = [];
  let firstSalience = 0;
  // Cómo reparte esta guitarra su energía entre armónicos, según la primera nota encontrada. Una
  // cuerda vieja casi no tiene armónicos y una pastilla los tiene casi tan fuertes como la nota:
  // exigir los mismos a las dos dejaría sin notas a la primera o llena de falsas a la segunda.
  let timbre: number[] | null = null;

  const rejected = new Set<number>();
  for (let attempts = 0; found.length < searchNotes && attempts < searchNotes * 3; attempts++) {
    let best: { midi: number; freq: number; salience: number; series: number[]; fundamental: number; coverage: number; ownFundamental: boolean } | null = null;
    for (let m = minMidi; m <= maxMidi; m++) {
      if (rejected.has(m) || found.some((n) => n.midi === m)) continue;
      // La serie parte de la frecuencia medida de la nota, no de la temperada.
      const first = peakNear(peaks, midiToFreq(m, tuningCents), NOTE_TOLERANCE_CENTS);
      const f = first ? first.freq : midiToFreq(m, tuningCents);
      const series: number[] = [];
      let salience = 0;
      const levels: number[] = [];
      for (let h = 1; h <= SERIES_HARMONICS && f * h < MAX_FREQ; h++) {
        const at = partialAt(peaks, residual, f * h, h, stretch);
        const value = at >= 0 ? residual[at]! : 0;
        series.push(at);
        levels.push(value);
        salience += value / Math.sqrt(h);
      }
      const fundamental = levels[0] ?? 0;
      const second = levels[1] ?? 0;
      const third = levels[2] ?? 0;
      if (fundamental < PARTIAL_FLOOR && !(second >= PARTIAL_FLOOR && third >= PARTIAL_FLOOR)) continue;
      // Sin rastro de su fundamental es una octava imaginaria: D2 explicaría un D3 + A3 + D4 + F♯4.
      if (fundamental < second * MIN_FUNDAMENTAL_RATIO) continue;
      // Solo se exige lo que esta guitarra da: armónicos bajos que deberían sonar con claridad.
      let considered = 0;
      let lowPresent = 0;
      const firstAt = series[0]!;
      const reference = Math.max(firstAt >= 0 ? peaks[firstAt]!.amp : 0, second);
      // Sin referencia todavía, un fundamental claro basta: aún no se sabe qué armónicos da.
      const skipCoverage = !timbre && fundamental >= WELL_FORMED_FUNDAMENTAL;
      for (let h = 2; !skipCoverage && h <= Math.min(6, levels.length); h++) {
        // Con armónicos que caen se sabe qué esperar; si no, lo que dio la primera nota.
        const expected = decay !== undefined ? reference * Math.pow(1 / h, decay) : timbre ? reference * (timbre[h - 1] ?? 0) : PARTIAL_FLOOR;
        if (expected < PARTIAL_FLOOR) continue;
        considered += 1;
        // Se mira el espectro original: un armónico compartido con otra nota ya restada sigue sonando.
        const at = series[h - 1]!;
        if (at >= 0 && peaks[at]!.amp >= PARTIAL_FLOOR) lowPresent += 1;
      }
      if (lowPresent < Math.ceil(considered / 2)) continue;
      if (!best || salience > best.salience) best = { midi: m, freq: f, salience, series, fundamental, coverage: considered ? lowPresent / considered : 1, ownFundamental: series[0]! >= 0 && (!claimed[series[0]!] || (decay !== undefined && residual[series[0]!]! >= peaks[series[0]!]!.amp * OWN_RESIDUAL)) };
    }
    if (!best) break;
    if (found.length === 0) firstSalience = best.salience;
    const clear = best.salience >= firstSalience * NOTE_MIN_SALIENCE;
    const wellFormed =
      best.ownFundamental &&
      best.salience >= firstSalience * WELL_FORMED_SALIENCE &&
      best.fundamental >= WELL_FORMED_FUNDAMENTAL &&
      best.coverage >= WELL_FORMED_COVERAGE;
    // No descarta el resto: una nota aguda real suma menos que un candidato falso más grave.
    if (!clear && !wellFormed) {
      rejected.add(best.midi);
      continue;
    }
    found.push({ midi: best.midi, freq: best.freq, amp: best.fundamental, salience: best.salience, own: best.ownFundamental });
    allMidis.push(best.midi);

    // Puede sonar solo la octava alta de una cuerda grave: los armónicos de esa cuerda (el 3.º de
    // G3 parece un D5 aunque solo se oiga G4) tampoco cuentan como una nota propia.
    for (const below of [best.freq / 2, best.freq / 4]) {
      if (below < midiToFreq(minMidi, tuningCents) * 0.97) break;
      for (let h = 3; h <= SERIES_HARMONICS && below * h < MAX_FREQ; h += 2) {
        const at = partialAt(peaks, residual, below * h, h, stretch);
        if (at >= 0) claimed[at] = 1;
      }
    }

    // Resta la serie: cada parcial se reduce a lo que supera a sus vecinos de serie. Lo que
    // sobresale de esa envolvente puede ser otra nota que coincide con este armónico.
    const levels = best.series.map((at) => (at >= 0 ? residual[at]! : 0));
    if (!timbre) {
      const strongest = Math.max(levels[0]!, levels[1] ?? 0, 1e-9);
      timbre = levels.map((v) => Math.min(1.2, v / strongest));
    }
    best.series.forEach((at, i) => {
      if (at < 0) return;
      claimed[at] = 1;
      const neighbours = [levels[i - 1], levels[i + 1]].filter((v): v is number => v !== undefined);
      let envelope = i === 0 ? levels[0]! : Math.max(...neighbours) * 1.1;
      if (i > 0 && profile.harmonicDecay !== undefined) {
        // Lo más que puede dar este armónico según los anteriores; lo que sobra es otra nota.
        let model = 0;
        // Solo el fundamental y el 2.º: los siguientes pueden llevar ya otra tecla encima.
        for (let k = 0; k < Math.min(i, 2); k++) model = Math.max(model, levels[k]! * Math.pow((k + 1) / (i + 1), profile.harmonicDecay));
        envelope = Math.min(envelope, model * HARMONIC_MODEL_MARGIN);
      }
      residual[at] = Math.max(0, residual[at]! - envelope);
    });
  }

  // Las octavas no son notas nuevas, pero dicen en qué posición del mástil se tocó.
  const classes = new Map<number, number>();
  for (const n of found) classes.set(pcOf(n.midi), Math.min(classes.get(pcOf(n.midi)) ?? Infinity, n.midi));
  for (let m = minMidi; m <= maxMidi; m++) {
    const lowest = classes.get(pcOf(m));
    if (lowest === undefined || m <= lowest || allMidis.includes(m)) continue;
    const peak = peakNear(peaks, midiToFreq(m, tuningCents), NOTE_TOLERANCE_CENTS);
    if (peak && peak.amp >= OCTAVE_FLOOR) allMidis.push(m);
  }
  allMidis.sort((a, b) => a - b);
  // Una octava no cambia el acorde: la lista conserva la más grave de cada clase de altura.
  const byClass = new Map<number, FoundNote>();
  for (const n of [...found].sort((a, b) => a.midi - b.midi)) {
    const seen = byClass.get(pcOf(n.midi));
    if (seen) seen.salience = Math.max(seen.salience, n.salience);
    else byClass.set(pcOf(n.midi), { ...n });
  }
  const notes = [...byClass.values()].sort((a, b) => b.salience - a.salience).slice(0, profile.maxNotes);
  const top = notes[0]?.salience || 1;
  const loudest = Math.max(...notes.map((n) => n.amp), 1e-9);
  return notes
    .map((n) => ({
      midi: n.midi,
      frequency: n.freq,
      cents: (freqToMidiFloat(n.freq) - n.midi) * 100,
      // Lo que aporta la serie o lo que suena el fundamental: una aguda real tiene poco de lo primero.
      strength: Math.max(n.salience / top, n.own ? n.amp / loudest : 0) ** 2,
    }))
    .sort((x, y) => x.midi - y.midi);
}

/* ------------------------------------------------------------------ *
 *  Espectro completo: un segundo criterio
 * ------------------------------------------------------------------ */

/**
 * Energía por clase de altura. A diferencia de la lista de notas, no decide si cada
 * pico es o no una nota, de modo que aguanta bien una cuerda mal pisada o un fundamental
 * débil: el resto de la cejilla sigue aportando su energía.
 */
function spectralChroma(peaks: Peak[], tuningCents: number): number[] {
  const c = new Array<number>(12).fill(0);
  for (const p of peaks) {
    if (p.freq > 2200) continue;
    const m = freqToMidiFloat(p.freq) - tuningCents / 100;
    const nearest = Math.round(m);
    if (Math.abs(m - nearest) > 0.4) continue;
    const pc = pcOf(nearest);
    c[pc] = c[pc]! + p.amp;
  }
  const max = Math.max(...c);
  return max > 0 ? c.map((x) => x / max) : c;
}

/** Cómo reparte su energía una nota: su propia clase y la de sus armónicos. */
const HARMONIC_PROFILE: [semitones: number, weight: number][] = [
  [0, 1], [0, 0.7], [7, 0.5], [0, 0.4], [4, 0.3], [7, 0.25], [10, 0.1], [0, 0.15],
];

function cosine(a: number[], b: number[]): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < 12; i++) {
    ab += a[i]! * b[i]!;
    aa += a[i]! * a[i]!;
    bb += b[i]! * b[i]!;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

/* ------------------------------------------------------------------ *
 *  Identificación de acordes
 * ------------------------------------------------------------------ */

interface ChordTemplate {
  type: string;
  /** Semitonos desde la fundamental, en orden del catálogo. */
  semis: number[];
  /** Importancia de cada nota (la 5ª se omite a menudo en guitarra). */
  weights: number[];
  /** Energía esperada por clase de altura con fundamental en C, armónicos incluidos. */
  profile: number[];
}

/** Las oncenas y trecenas no se distinguen de forma fiable con seis cuerdas. */
const DETECTABLE_TYPES = Object.keys(CHORD_TYPES).filter(
  (t) => t !== 'dominant11' && t !== 'dominant13',
);

/** Tipos en los que el bajo puede ser cualquier nota del acorde sin sonar a otro acorde. */
const SLASH_FRIENDLY = new Set(['major', 'minor', 'dominant7', 'minor7', 'major7', 'diminished', 'diminished7', 'halfDiminished7', 'augmented']);
const SLASH_BASS_TYPES = new Set(DETECTABLE_TYPES.filter((t) => !SLASH_FRIENDLY.has(t)));

const C_NOTE: Note = { letter: 'C', accidental: 0 };

const TEMPLATES: ChordTemplate[] = DETECTABLE_TYPES.map((type) => {
  const semis = chord(C_NOTE, type).notes.map(chroma);
  const weights = type === 'power' ? [1, 0.7] : semis.map((_, i) => [1, 1, 0.55, 1, 0.8][i] ?? 0.7);
  const profile = new Array<number>(12).fill(0);
  semis.forEach((s) => {
    for (const [offset, w] of HARMONIC_PROFILE) {
      const pc = (s + offset) % 12;
      profile[pc] = profile[pc]! + w;
    }
  });
  return { type, semis, weights, profile };
});

/** Peso del espectro completo frente a la lista de notas. */
const SPECTRAL_WEIGHT = 5;

/** Un resto de la cuerda que aún vibra no es el bajo: el bajo debe sonar con cierta fuerza. */
const BASS_MIN_STRENGTH = 0.15;

/** Peso mínimo de la fundamental para no penalizar el acorde. */
const ROOT_MIN_WEIGHT = 0.5;

/** Peso de una nota aceptada: las débiles cuentan, pero menos. */
const noteWeight = (strength: number) => 0.4 + 0.6 * strength;

/**
 * Debajo de este peso, una 7.ª o una 9.ª no da nombre al acorde. Las extensiones falsas
 * (un armónico que asoma, los batidos de una cuerda) son débiles, y confundir G con Gadd9
 * molesta mucho más que leer un Gadd9 suave como G, algo que se corrige con un clic.
 */
const EXTENSION_MIN_WEIGHT = 0.68;

/**
 * La 7.ª menor de un acorde mayor no coincide con ningún armónico fuerte de sus notas (el 7.º
 * queda 31 cents bajo y fuera de tolerancia), así que una nota débil ahí sí es una nota tocada.
 * La 7.ª mayor sí coincide con el 3.er armónico de la tercera y no admite esta rebaja.
 */
const DOMINANT7_MIN_WEIGHT = 0.56;

/** Acordes cuya fundamental, sin el bajo, es solo una nota añadida a otra tríada. */
const ADDED_ROOT_TYPES = new Set(['minor7', 'major7']);

/** Marca de "no se sabe cuál es el bajo": ukelele y charango tienen la cuerda grave en medio. */
const NO_BASS = -1;

function pitchClassWeights(notes: DetectedNote[]): number[] {
  const w = new Array<number>(12).fill(0);
  for (const n of notes) {
    const pc = pcOf(n.midi);
    w[pc] = Math.max(w[pc]!, noteWeight(n.strength));
  }
  return w;
}

function lowestSoundingNote(notes: DetectedNote[]): number | null {
  return (notes.find((n) => n.strength >= BASS_MIN_STRENGTH) ?? notes[0])?.midi ?? null;
}

function identifyChords(notes: DetectedNote[], spectrum: number[], k?: Key, filter?: ChordFilter, distortion = 0, profile: ListenProfile = GUITAR_PROFILE): ChordCandidate[] {
  const lowest = lowestSoundingNote(notes);
  if (lowest === null) return [];
  if (new Set(notes.map((n) => pcOf(n.midi))).size < profile.minChordNotes) return [];
  return identifyFromWeights(pitchClassWeights(notes), profile.reentrant ? NO_BASS : pcOf(lowest), spectrum, k, filter, distortion);
}

/**
 * Factor de cresta (pico frente a RMS) de una guitarra limpia: 11-15 dB en una grabación real.
 * Un overdrive suave lo baja a unos 10 dB (aún sin efecto aquí), uno medio a 6 dB y una distorsión a 3-4 dB.
 */
const CLEAN_CREST_DB = 9;
const DISTORTED_CREST_DB = 5;
/** Con distorsión, una 7.ª o una nota añadida necesita sonar casi tan fuerte como la tríada. */
const DISTORTED_EXTENSION_MIN_WEIGHT = 0.85;

function distortionOf(samples: ArrayLike<number>, rms: number): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]!));
  const crestDb = 20 * Math.log10(peak / (rms || 1e-9));
  return Math.min(1, Math.max(0, (CLEAN_CREST_DB - crestDb) / (CLEAN_CREST_DB - DISTORTED_CREST_DB)));
}

function identifyFromWeights(
  weights: number[],
  bass: number,
  spectrum: number[],
  k?: Key,
  filter?: ChordFilter,
  distortion = 0,
): ChordCandidate[] {
  const extensionMin = EXTENSION_MIN_WEIGHT + (DISTORTED_EXTENSION_MIN_WEIGHT - EXTENSION_MIN_WEIGHT) * distortion;
  const dominant7Min = DOMINANT7_MIN_WEIGHT + (DISTORTED_EXTENSION_MIN_WEIGHT - DOMINANT7_MIN_WEIGHT) * distortion;
  const sounding = weights.filter((x) => x > 0).length;
  if (sounding < 2) return [];
  const total = weights.reduce((a, b) => a + b, 0);

  const diatonic = new Set<string>();
  if (k) {
    for (const c of [...diatonicChords(k), ...diatonicChords(k, true)]) {
      diatonic.add(`${chroma(c.root)}:${c.type}`);
    }
  }

  const out: ChordCandidate[] = [];
  for (let root = 0; root < 12; root++) {
    if (weights[root] === 0) continue; // La fundamental tiene que sonar.
    for (const t of TEMPLATES) {
      if (filter && !filter(root, t.type)) continue;
      const inChord = new Set<number>();
      let score = 0;
      t.semis.forEach((s, i) => {
        const pc = (root + s) % 12;
        inChord.add(pc);
        const w = weights[pc]!;
        // Premia lo que suena y penaliza lo que debería sonar y no suena.
        // En m7 y maj7 la fundamental es la nota que se añade a una tríada (Bm7 = D + B, Fmaj7 =
        // Am + F): un resto débil ahí no debe convertir el D en Bm7, igual que una 7.ª débil.
        const needsClarity =
          i >= 3 ||
          (i === 1 && (t.type === 'sus2' || t.type === 'sus4')) ||
          (i === 0 && ADDED_ROOT_TYPES.has(t.type) && bass !== root);
        const minWeight = i === 3 && t.type === 'dominant7' ? dominant7Min : extensionMin;
        if (needsClarity && w < minWeight) score -= t.weights[i]! * 0.75;
        else score += t.weights[i]! * w - t.weights[i]! * 0.75 * (1 - w);
      });
      let outside = 0;
      let outsidePenalty = 0;
      for (let pc = 0; pc < 12; pc++) {
        if (inChord.has(pc)) continue;
        outside += weights[pc]!;
        // Una nota débil fuera del acorde es más probablemente un armónico que una nota.
        outsidePenalty += weights[pc]! < extensionMin ? weights[pc]! * 0.35 : weights[pc]! * 1.1;
      }
      score -= outsidePenalty;
      score -= 0.03 * t.semis.length; // A igualdad, el acorde más simple.
      // La nota que da nombre al acorde debe sonar de verdad, no ser un resto que aún vibra.
      if (weights[root]! < ROOT_MIN_WEIGHT) score -= 0.9;
      if (bass === NO_BASS) {
        // Sin bajo fiable (afinación reentrante) no hay inversión que leer: nada que premiar.
      } else if (bass === root) score += 0.65;
      else if (inChord.has(bass)) score += SLASH_BASS_TYPES.has(t.type) ? -0.3 : 0.1;
      else score -= 0.4;
      if (diatonic.has(`${root}:${t.type}`)) score += 0.12;
      const expected = t.profile.map((_, pc) => t.profile[(pc - root + 12) % 12]!);
      score += SPECTRAL_WEIGHT * cosine(spectrum, expected);

      out.push({
        root,
        type: t.type,
        bass: bass !== root && inChord.has(bass) ? bass : null,
        score,
        confidence: (total - outside) / total,
      });
    }
  }

  out.sort((a, b) => b.score - a.score);
  // La seguridad combina cuánto explica el acorde y su ventaja sobre el segundo.
  const margin = out.length > 1 ? out[0]!.score - out[1]!.score : 1;
  if (out[0]) out[0].confidence *= Math.min(1, 0.55 + margin);
  return out.slice(0, 6);
}

/* ------------------------------------------------------------------ *
 *  API de análisis
 * ------------------------------------------------------------------ */

/** Tamaño de ventana recomendado: unos 340 ms para separar notas graves. */
export function recommendedFrameSize(sampleRate: number): number {
  return sampleRate > 60000 ? 32768 : 16384;
}

function rmsOf(samples: ArrayLike<number>, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i]! * samples[i]!;
  return Math.sqrt(sum / Math.max(1, to - from));
}

/**
 * Sitúa el ataque dentro de las últimas muestras comparando la energía justo después y justo
 * antes de cada instante. Las ventanas de 15 ms abarcan más de un ciclo de la cuerda más grave:
 * con menos, la propia oscilación de una nota sostenida parecería un ataque. No depende del
 * volumen general, así que encuentra también un cambio de acorde a nivel parecido.
 */
function locateAttack(samples: ArrayLike<number>, sampleRate: number): { offsetMs: number; rise: number } {
  const hop = Math.max(1, Math.round(sampleRate * 0.005));
  const window = Math.round(sampleRate * 0.015);
  const span = Math.round(sampleRate * 0.12);
  const end = samples.length;
  const energy = (from: number) => {
    let sum = 0;
    for (let i = from; i < from + window; i++) sum += samples[i]! * samples[i]!;
    return sum;
  };
  let best = 0;
  let bestAt = end;
  for (let p = end - span; p + window <= end; p += hop) {
    if (p - window < 0) continue;
    const rise = energy(p) / (energy(p - window) + 1e-9);
    if (rise > best) {
      best = rise;
      bestAt = p;
    }
  }
  return { offsetMs: ((end - bestAt) / sampleRate) * 1000, rise: best };
}

/**
 * Analiza un frame de audio mono. La longitud debe ser potencia de 2.
 * Devuelve las notas y los acordes candidatos.
 */
/**
 * El acorde que forman unas notas escritas (de una partitura): `weights` es cuánto suena cada
 * clase de altura (0–1) y `bass`, la más grave (o null). Es el mismo criterio que al escuchar.
 */
export function chordFromPitchWeights(
  weights: number[],
  bass: number | null,
  options: { key?: Key; filter?: ChordFilter } = {},
): ChordCandidate | null {
  const max = Math.max(...weights);
  if (!(max > 0)) return null;
  const normalized = weights.map((w) => (w > 0 ? noteWeight(w / max) : 0));
  return identifyFromWeights(normalized, bass ?? NO_BASS, weights.map((w) => w / max), options.key, options.filter)[0] ?? null;
}

export function analyzeFrame(
  samples: ArrayLike<number>,
  sampleRate: number,
  options: AnalyzeOptions = {},
): FrameAnalysis {
  const size = samples.length;
  const rms = rmsOf(samples, 0, size);
  const rmsShort = rmsOf(samples, Math.max(0, size - SHORT_WINDOW), size);
  const silent: FrameAnalysis = {
    rms,
    rmsShort,
    tuningCents: 0,
    notes: [],
    chroma: new Array<number>(12).fill(0),
    allMidis: [],
    attackOffsetMs: 0,
    attackRise: 0,
    candidates: [],
    lowestNote: null,
    pitch: null,
    newNote: null,
  };
  if (rms < (options.silenceRms ?? DEFAULT_SILENCE_RMS)) return silent;

  const profile = profileOf(options.instrument);
  const filter = withProfile(options.filter, profile);
  const peaks = findPeaks(getFft(size).magnitudes(samples), sampleRate, size, profile.minFreq);
  if (peaks.length === 0) return silent;

  const tuningCents = options.tuningCents ?? estimateTuning(peaks);
  const allMidis: number[] = [];
  const notes = estimateNotes(peaks, tuningCents, allMidis, profile);
  const spectrum = spectralChroma(peaks, tuningCents);
  const attack = locateAttack(samples, sampleRate);
  const distortion = distortionOf(samples, rms);
  const recent = listenToRecentAudio(samples, sampleRate, profile);
  // Con armónicos que caen, lo que queda en la lista son teclas tocadas, no armónicos: C2 con
  // C4 E4 G4 encima es un acorde aunque esas notas coincidan con la serie de C2.
  if (profile.harmonicDecay !== undefined && new Set(notes.filter((n) => n.strength >= CHORD_NOTE_STRENGTH).map((n) => pcOf(n.midi))).size >= 3) recent.pitch = null;
  return {
    rms,
    rmsShort,
    tuningCents,
    notes,
    chroma: spectrum,
    allMidis,
    attackOffsetMs: attack.offsetMs,
    attackRise: attack.rise,
    candidates: identifyChords(notes, spectrum, options.key, filter, distortion, profile),
    lowestNote: lowestSoundingNote(notes),
    ...recent,
    distortion,
  };
}

/**
 * La nota exacta si lo que suena es una sola, octava incluida. Las demás notas de la lista deben
 * caer en su serie armónica: un armónico fuerte no la convierte en un acorde de dos notas.
 */
export function soloNote(frame: FrameAnalysis): DetectedNote | null {
  const p = frame.pitch;
  if (!p || p.clarity < MELODY_MIN_CLARITY) return null;
  const onlyHarmonics = frame.notes.every((n) => {
    const ratio = n.frequency / p.frequency;
    const h = Math.round(ratio);
    return h >= 1 && Math.abs(1200 * Math.log2(ratio / h)) <= HARMONIC_SERIES_CENTS;
  });
  return onlyHarmonics ? { midi: p.midi, frequency: p.frequency, cents: p.cents, strength: 1 } : null;
}

/* ------------------------------------------------------------------ *
 *  Lo que acaba de sonar: nota sola y nota nueva
 * ------------------------------------------------------------------ */

/** Tolerancia para dar una nota por armónico de otra: las cuerdas reales suben algo. */
const HARMONIC_SERIES_CENTS = 35;

/** Unos 85 ms: basta para resolver los armónicos de la cuerda más grave. */
const recentFftSize = (sampleRate: number) => (sampleRate > 60000 ? 8192 : 4096);
/** Parte del espectro que debe ser nueva para hablar de una nota nueva. */
const NEW_ENERGY_MIN = 0.08;
/** Cuánto puede subir una cuerda que ya sonaba solo por sus batidos. */
const BEATING_MARGIN = 1.25;
/** Un parcial que no llega a -30 dB del más fuerte se considera ausente. */
const PARTIAL_PRESENT = 0.03;
/** Armónicos que una nota real conserva: la púa o la pastilla pueden anular alguno. */
const SERIES_MIN_PRESENT = 0.7;
/** Hasta dónde se comprueba la serie armónica de una nota. */
const SERIES_MAX_HZ = 2500;

function recentMagnitudes(samples: ArrayLike<number>, size: number, endsBefore: number): Float64Array | null {
  const start = samples.length - size - endsBefore;
  if (start < 0) return null;
  const slice = new Float64Array(size);
  for (let i = 0; i < size; i++) slice[i] = samples[start + i]!;
  return getFft(size).magnitudes(slice);
}

/**
 * ¿Tiene esta altura la serie armónica de una nota real? Dos notas a la vez comparten un
 * periodo mucho más largo que ambas, y de esa serie solo suenan unos pocos armónicos.
 */
function hasHarmonicSeries(frequency: number, mags: Float64Array, binHz: number, harmonics = 8): boolean {
  const levels: number[] = [];
  // Solo los parciales bajos: en las notas agudas, los altos se apagan enseguida.
  for (let h = 1; h <= harmonics && (h === 1 || frequency * h < SERIES_MAX_HZ); h++) {
    const bin = Math.round((frequency * h) / binHz);
    if (bin + 1 >= mags.length) break;
    levels.push(Math.max(mags[bin - 1]!, mags[bin]!, mags[bin + 1]!));
  }
  let peak = 0;
  for (let i = 0; i < mags.length; i++) if (mags[i]! > peak) peak = mags[i]!;
  if (peak === 0) return false;
  const present = levels.filter((level) => level >= peak * PARTIAL_PRESENT).length;
  return present >= Math.ceil(levels.length * SERIES_MIN_PRESENT);
}

/**
 * Lo que ha entrado en los últimos 85 ms. Al restar el espectro anterior, las notas que siguen
 * sonando se cancelan y queda la serie armónica de la nueva: así se separa una nota de un
 * arpegio o de una melodía sobre un acorde que no se apaga.
 */
function findNewNote(now: Float64Array, flux: Float64Array, sampleRate: number, size: number, profile: ListenProfile): number | null {
  let newEnergy = 0;
  let energy = 0;
  for (let i = 0; i < now.length; i++) {
    newEnergy += flux[i]! * flux[i]!;
    energy += now[i]! * now[i]!;
  }
  if (energy === 0 || newEnergy / energy < NEW_ENERGY_MIN) return null;

  const peaks = findPeaks(flux, sampleRate, size, profile.minFreq);
  let best: number | null = null;
  let bestScore = 0;
  for (let m = profile.minMidi; m <= profile.maxMidi; m++) {
    const f = midiToFreq(m);
    let score = 0;
    for (let h = 1; h <= 8 && f * h < MAX_FREQ; h++) {
      const peak = peakNear(peaks, f * h, 35);
      // Cada armónico que falta resta: si faltan muchos, lo más probable es una nota más aguda
      // cuyos armónicos coinciden con algunos de esta.
      if (peak) score += peak.amp / Math.sqrt(h);
      else score -= (h === 1 ? 0.25 : 0.12) / Math.sqrt(h);
    }
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return best;
}

/** Lo que ha subido de verdad: los batidos de una cuerda que sigue sonando no llegan a tanto. */
function spectralRise(now: Float64Array, before: Float64Array): Float64Array {
  const flux = new Float64Array(now.length);
  for (let i = 0; i < now.length; i++) flux[i] = Math.max(0, now[i]! - before[i]! * BEATING_MARGIN);
  return flux;
}

function listenToRecentAudio(
  samples: ArrayLike<number>,
  sampleRate: number,
  profile: ListenProfile = GUITAR_PROFILE,
): { pitch: PitchEstimate | null; newNote: number | null } {
  // Una nota grave de bajo o de piano necesita más resolución: E1 y F1 distan 2,5 Hz.
  const size = recentFftSize(sampleRate) * (profile.minMidi < 36 ? 2 : 1);
  const now = recentMagnitudes(samples, size, 0);
  const estimate = estimatePitch(samples, sampleRate, profile.pitch);
  if (!now) return { pitch: estimate, newNote: null };
  const binHz = sampleRate / size;
  let pitch = estimate && hasHarmonicSeries(estimate.frequency, now, binHz, profile.seriesHarmonics) ? estimate : null;
  // Sin fundamental ni segundo armónico no es una cuerda: es el periodo común de varias.
  if (pitch && !partialSounds(pitch.frequency, now, binHz) && !partialSounds(pitch.frequency * 2, now, binHz)) pitch = null;

  const before = recentMagnitudes(samples, size, size);
  const flux = before ? spectralRise(now, before) : null;
  const newNote = flux ? findNewNote(now, flux, sampleRate, size, profile) : null;
  if (newNote === null) return { pitch, newNote };
  // Una cuerda que empieza estrena a la vez su fundamental y sus armónicos. Si lo nuevo no
  // incluye el fundamental de la altura medida (o, si es débil, sus armónicos 2.º y 3.º, porque
  // el 2.º solo también lo da una nota una octava más aguda), ese periodo viene de lo que ya sonaba.
  const pitchIsNew =
    pitch !== null &&
    flux !== null &&
    (partialSounds(pitch.frequency, flux, binHz) ||
      (partialSounds(pitch.frequency * 2, flux, binHz) && partialSounds(pitch.frequency * 3, flux, binHz)));
  if (pitchIsNew) return { pitch, newNote: pitch!.midi };
  return { pitch: null, newNote };
}

/** ¿Suena de verdad este parcial, o solo se deduce del periodo? */
function partialSounds(frequency: number, mags: Float64Array, binHz: number): boolean {
  const bin = Math.round(frequency / binHz);
  if (bin + 1 >= mags.length || bin < 1) return false;
  let peak = 0;
  for (let i = 0; i < mags.length; i++) if (mags[i]! > peak) peak = mags[i]!;
  return Math.max(mags[bin - 1]!, mags[bin]!, mags[bin + 1]!) >= peak * 0.1;
}

/* ------------------------------------------------------------------ *
 *  Ortografía y conversión a Chord
 * ------------------------------------------------------------------ */

const PC_SPELLINGS: Note[][] = [
  [{ letter: 'C', accidental: 0 }],
  [{ letter: 'C', accidental: 1 }, { letter: 'D', accidental: -1 }],
  [{ letter: 'D', accidental: 0 }],
  [{ letter: 'D', accidental: 1 }, { letter: 'E', accidental: -1 }],
  [{ letter: 'E', accidental: 0 }],
  [{ letter: 'F', accidental: 0 }],
  [{ letter: 'F', accidental: 1 }, { letter: 'G', accidental: -1 }],
  [{ letter: 'G', accidental: 0 }],
  [{ letter: 'G', accidental: 1 }, { letter: 'A', accidental: -1 }],
  [{ letter: 'A', accidental: 0 }],
  [{ letter: 'A', accidental: 1 }, { letter: 'B', accidental: -1 }],
  [{ letter: 'B', accidental: 0 }],
];

/** Escribe una clase de altura con la ortografía que corresponde a la tonalidad. */
export function spellPitchClass(pc: number, k?: Key): Note {
  const norm = ((pc % 12) + 12) % 12;
  const options = PC_SPELLINGS[norm]!;
  if (options.length === 1 || !k) return options[options.length - 1]!;
  const inScale = keyScale(k).notes.find((n) => chroma(n) === norm);
  if (inScale) return inScale;
  // Fuera de la escala: la escritura más cercana en el círculo de quintas.
  const center = keySignature(k);
  return [...options].sort(
    (a, b) => Math.abs(fifths(a) - center) - Math.abs(fifths(b) - center),
  )[0]!;
}

/** Convierte un candidato en un `Chord` de teoría, listo para reproducir o exportar. */
export function candidateToChord(c: ChordCandidate, k?: Key): Chord {
  const built = chord(spellPitchClass(c.root, k), c.type);
  if (c.bass === null) return built;
  const inChord = built.notes.find((n) => chroma(n) === c.bass);
  return withBass(built, inChord ?? spellPitchClass(c.bass, k));
}

/* ------------------------------------------------------------------ *
 *  Estabilidad en el tiempo y captura
 * ------------------------------------------------------------------ */

export interface TrackerState {
  /** Acorde estable ahora mismo, o null si no suena ninguno claro. */
  chord: ChordCandidate | null;
  /** Otras lecturas de lo que suena, para corregir con un clic. */
  alternatives: ChordCandidate[];
  /** Acorde que hay que añadir a la progresión en este frame, si lo hay. */
  commit: ChordCandidate | null;
  /** Notas (MIDI) que sonaban al capturar: permiten deducir dónde se tocó el acorde. */
  commitNotes: number[];
  /** Cuándo empezó a sonar el acorde capturado, en la misma base de tiempo que `update`. */
  commitOnsetMs: number;
  /** Cuánto falta para guardar el acorde actual (0–1). */
  confirming: number;
  /** Se acaba de detectar un ataque (un rasgueo nuevo). */
  onset: boolean;
  /** La señal no destaca del nivel de reposo de la entrada: se ignora. */
  belowFloor: boolean;
  /** Notas que cuentan ahora mismo, con su clase de altura y su fuerza (0–1). */
  heard: { pc: number; strength: number }[];
}

export interface UpdateOptions {
  key?: Key;
  filter?: ChordFilter;
  /** El mismo instrumento que se pasó a `analyzeFrame`. */
  instrument?: ListenInstrument;
}

export interface TrackerOptions {
  /** Ventana de votación en ms. */
  voteMs?: number;
  /** Tiempo que debe mantenerse un acorde antes de capturarlo, en ms. */
  commitMs?: number;
  /** Sin rasgueo nuevo, tiempo exigido a un acorde que trae notas nuevas, en ms. */
  newNotesCommitMs?: number;
  /** Espera mínima tras el ataque, para oír todas las cuerdas, en ms. */
  commitAfterOnsetMs?: number;
}

/**
 * Ventana para aprender el nivel de reposo, en ms. Es larga a propósito: con una ventana
 * corta, tocando sin parar el "reposo" sube con la propia guitarra y deja de capturar.
 */
const FLOOR_WINDOW_MS = 60000;
/** El nivel de reposo no necesita medirse en cada frame. */
const FLOOR_SAMPLE_MS = 400;
/** Sin notas suficientes, el último acorde sigue en pantalla este tiempo: no te "pierde". */
const SHOWN_HOLD_MS = 1200;
/** Velocidad con la que se actualiza el espectro acumulado. */
const SPECTRUM_TAU_MS = 300;
/**
 * Tope del nivel de reposo (≈ -54 dBFS). Garantiza que el umbral de captura nunca pase
 * de unos -40 dBFS: con la ganancia baja y rasgueando sin parar nunca hay un momento de
 * silencio del que aprender, y sin tope el umbral subiría con la propia guitarra.
 */
const MAX_FLOOR_RMS = 0.001;
/**
 * Nivel mínimo absoluto para capturar (≈ -50 dBFS). Con una interfaz silenciosa el reposo
 * es tan bajo (-70 dB) que un umbral solo relativo aceptaría una voz lejana por el micro.
 */
const MIN_COMMIT_RMS = 0.0032;
/** Un rasgueo debe acercarse al nivel al que vienes tocando: lo demás es ruido o roce. */
const PLAYING_LEVEL_RATIO = 0.3;
/** Con qué rapidez se olvida el nivel al que venías tocando (por segundo). */
const PLAYING_LEVEL_DECAY = 0.97;
/** Una guitarra con trastes mantiene la afinación; la voz y los ruidos no. */
const MAX_TUNING_DRIFT_CENTS = 12;
const TUNING_HISTORY = 6;
/** Al arrancar el búfer aún tiene ceros: medir ahí daría un reposo demasiado bajo. */
const CALIBRATION_MS = 450;
/** Para mostrar un acorde, la señal debe superar el reposo en unos 7 dB. */
const SHOW_OVER_FLOOR = 2.2;
/**
 * Para capturarlo, en unos 14 dB: un rasgueo real, no cuerdas vibrando solas. En una
 * interfaz real, la señal en reposo con la guitarra conectada fluctuó unos 9 dB.
 */
const COMMIT_OVER_FLOOR = 5;
/** Seguridad mínima para añadir un acorde a la progresión sin que lo pidas. */
const MIN_COMMIT_CONFIDENCE = 0.55;

/** Velocidad con la que una nota gana o pierde "presencia". */
const PRESENCE_TAU_MS = 200;
/** Presencia necesaria para contar como nota: filtra lo que aparece solo a ratos. */
const PRESENCE_TO_ACTIVATE = 0.5;
/** Tiempo que una nota sigue contando tras dejar de oírse: permite tocar nota por nota. */
const NOTE_HOLD_MS = 1500;
/** Con un acorde sonando no hace falta esa memoria: un armónico suelto no debe quedarse. */
const NOTE_HOLD_STRUM_MS = 300;
/** Tras un ataque, la ventana de análisis aún contiene parte del acorde anterior. */
const STRUM_SETTLE_MS = 180;
/**
 * Tiempo tras un rasgueo en que un acorde con menos notas sí puede sustituir al actual.
 * Al principio pueden colarse restos del acorde anterior (D leído como Bm7); pasado este
 * tiempo, perder notas ya es solo el acorde apagándose y no debe cambiar el nombre.
 */
const ONSET_GRACE_MS = 1100;

/** Tiempo que otro acorde debe ganar sin interrupción para sustituir al mostrado sin ataque. */
const CHALLENGER_MS = 350;
/** ...siempre que el sonido no se esté apagando (-4 dB respecto a cuando apareció el mostrado). */
const CHALLENGER_LEVEL_RATIO = 0.6;

/** Tocando seguido, un cambio sin ataque audible vale; tras una pausa hace falta un ataque. */
const CONTINUOUS_PLAYING_MS = 4000;
/** Las cuerdas de un rasgueo entran una tras otra: esperamos a oírlas todas. */
const COMMIT_AFTER_ONSET_MS = 420;
/**
 * Tiempo que hay que mantener un acorde para guardarlo. Deja fuera los acordes "de paso":
 * mientras buscas la posición suenan cosas, pero solo se guarda lo que dejas sonar.
 */
const COMMIT_HOLD_MS = 700;

/** Subida de energía a partir de la cual un instante se considera un ataque. */
const ATTACK_MIN_RISE = 2.5;
/** Un mismo ataque aparece en varios frames seguidos. */
const ATTACK_MERGE_MS = 90;
/** Hasta cuánto antes de aparecer el acorde se busca el inicio de su rasgueo. */
const STRUM_SEARCH_MS = 950;
/** Un ataque cuenta como inicio del rasgueo si se acerca a este tanto del más fuerte. */
const STRUM_START_RATIO = 0.4;

const labelOf = (c: { root: number; type: string }) => `${c.root}:${c.type}`;

function chordClasses(c: { root: number; type: string }): Set<number> {
  const semis = TEMPLATES.find((x) => x.type === c.type)?.semis ?? [];
  return new Set(semis.map((s) => (c.root + s) % 12));
}

/** ¿Trae `next` una fundamental, 3.ª o 5.ª que `previous` no tenía? Las extensiones no cuentan. */
function bringsNewNotes(next: ChordCandidate, previous: { root: number; type: string } | null): boolean {
  if (!previous) return true;
  const had = chordClasses(previous);
  const semis = TEMPLATES.find((x) => x.type === next.type)?.semis ?? [];
  return semis.slice(0, 3).some((s) => !had.has((next.root + s) % 12));
}

interface HeldNote {
  presence: number;
  active: boolean;
  lastSeen: number;
  strength: number;
  lowestMidi: number;
}

/** Subida de energía de un ataque real, en una ventana de 15 ms. */
const PLAY_ATTACK_RISE = 4;
/**
 * El ataque debe superar en 12 dB lo que venía sonando el último segundo. Una cuerda en reposo
 * dio subidas de 11 en 15 ms, pero sin despegarse de su propio nivel (-47 dB frente a -46 dB);
 * un rasgueo sale de -47 dB a -20 dB. Así vale igual con la ganancia alta o baja.
 */
const PLAY_OVER_RECENT = 4;
/** Cuánto pesa cada análisis (cada 50 ms) en el nivel reciente: unos 1 s de memoria. */
const PLAY_RECENT_STEP = 0.05;
/** Tras caer 28 dB desde lo que se tocaba, lo que queda es resto, no música. */
const PLAY_RELEASE_RATIO = 0.04;
/** Análisis que hay que llevar escuchando antes de fiarse de un ataque (unos 300 ms). */
const PLAY_WARMUP_FRAMES = 6;
/** Nivel mínimo de un ataque mientras no hay historia (-40 dB). */
const PLAY_WARMUP_RMS = 0.01;

/**
 * ¿Se está tocando de verdad? Superar un umbral de nivel no basta: una cuerda que vibra sola da
 * notas y acordes perfectamente legibles a -43 dB, 27 dB por debajo de un rasgueo. Hace falta un
 * ataque que destaque de lo que ya sonaba, y se deja de escuchar cuando el sonido se ha apagado.
 */
class PlayingDetector {
  private playing = false;
  private peak = 0;
  private recent = 0;
  private frames = 0;

  reset(): void {
    this.playing = false;
    this.peak = 0;
    this.recent = 0;
    this.frames = 0;
  }

  update(frame: FrameAnalysis): boolean {
    const before = this.recent;
    this.frames += 1;
    this.recent = this.recent === 0 ? frame.rms : this.recent + (frame.rms - this.recent) * PLAY_RECENT_STEP;
    // Al empezar a escuchar la ventana aún tiene ceros y cualquier sonido parecería un ataque: hasta
    // tener historia solo cuenta uno claramente fuerte. Una cuerda en reposo quedaba en -44 dB.
    const warmingUp = this.frames <= PLAY_WARMUP_FRAMES;
    const attack =
      frame.attackRise >= PLAY_ATTACK_RISE &&
      frame.rmsShort >= (warmingUp ? PLAY_WARMUP_RMS : MIN_COMMIT_RMS) &&
      (warmingUp || frame.rmsShort >= before * PLAY_OVER_RECENT);
    if (attack || (this.playing && frame.attackRise >= PLAY_ATTACK_RISE && frame.rmsShort >= this.peak * 0.25)) {
      // Se mide con el nivel promedio: el instante del ataque es un pico muy por encima de la nota.
      this.peak = this.playing ? Math.max(this.peak * 0.5, frame.rms) : frame.rms;
      this.playing = true;
    } else if (this.playing) {
      this.peak = Math.max(this.peak, frame.rms);
      if (frame.rms < this.peak * PLAY_RELEASE_RATIO) {
        this.playing = false;
        this.peak = 0;
      }
    }
    return this.playing;
  }
}

/**
 * Convierte el flujo de análisis en acordes estables.
 *
 * Un frame aislado se equivoca a menudo: el ataque de la púa, un armónico que asoma,
 * los batidos de las cuerdas. Por eso no se identifica el acorde de cada frame, sino el
 * de las notas que llevan un momento sonando:
 *   - una nota debe estar presente de forma sostenida para contar (filtra lo que parpadea);
 *   - una vez dentro se mantiene un rato aunque deje de oírse, y así un acorde tocado
 *     nota por nota se va completando;
 *   - un rasgueo nuevo descarta lo que ya no suena.
 *
 * El acorde mostrado solo cambia con pruebas de que algo cambió: un rasgueo nuevo o una
 * nota que el actual no tenía. Un acorde que se apaga solo pierde cuerdas y puede
 * parecer otro (Cmaj7 → C), pero nunca gana notas.
 */
export class ChordTracker {
  private readonly voteMs: number;
  private readonly commitMs: number;
  private readonly newNotesCommitMs: number;
  private readonly commitAfterOnsetMs: number;
  private attacks: { t: number; rise: number }[] = [];
  private votes: { t: number; candidate: ChordCandidate | null }[] = [];
  private shown: ChordCandidate | null = null;
  private shownSince = 0;
  private lastCommitted: ChordCandidate | null = null;
  private pendingOnset = false;
  private slowRms = 0;
  private lastOnsetAt = -Infinity;
  private settleAt: number | null = null;
  private levels: { t: number; rms: number }[] = [];
  private startedAt: number | null = null;
  private commitLevel = 0;
  private held = new Map<number, HeldNote>();
  private activations: number[] = [];
  private lastTime: number | null = null;
  private spectrum = new Array<number>(12).fill(0);
  private lastChordFrame = -Infinity;
  private lastLevelAt = -Infinity;
  private playingLevel = 0;
  private tuningHistory: number[] = [];
  private armed = false;
  private lastCommitAt = -Infinity;
  private heardMidis = new Set<number>();
  private readonly playingDetector = new PlayingDetector();
  private challenger: { label: string; since: number } | null = null;
  private shownLevel = 0;
  private distortion = 0;

  constructor(options: TrackerOptions = {}) {
    this.voteMs = options.voteMs ?? 220;
    this.commitMs = options.commitMs ?? COMMIT_HOLD_MS;
    this.newNotesCommitMs = options.newNotesCommitMs ?? COMMIT_HOLD_MS;
    this.commitAfterOnsetMs = options.commitAfterOnsetMs ?? COMMIT_AFTER_ONSET_MS;
  }

  reset(): void {
    this.votes = [];
    this.shown = null;
    this.shownSince = 0;
    this.lastCommitted = null;
    this.pendingOnset = false;
    this.slowRms = 0;
    this.lastOnsetAt = -Infinity;
    this.attacks = [];
    this.settleAt = null;
    this.levels = [];
    this.startedAt = null;
    this.commitLevel = 0;
    this.held.clear();
    this.activations = [];
    this.lastTime = null;
    this.spectrum = new Array<number>(12).fill(0);
    this.lastChordFrame = -Infinity;
    this.lastLevelAt = -Infinity;
    this.playingLevel = 0;
    this.tuningHistory = [];
    this.armed = false;
    this.lastCommitAt = -Infinity;
    this.heardMidis.clear();
    this.playingDetector.reset();
    this.challenger = null;
    this.shownLevel = 0;
    this.distortion = 0;
  }

  /** ¿Se mantiene estable la afinación? Distancia circular: 49 y -49 cents están cerca. */
  private tuningIsSteady(tuningCents: number, hasNotes: boolean): boolean {
    if (!hasNotes) return true;
    this.tuningHistory.push(tuningCents);
    if (this.tuningHistory.length > TUNING_HISTORY) this.tuningHistory.shift();
    const reference = this.tuningHistory[0]!;
    for (const t of this.tuningHistory) {
      let d = Math.abs(t - reference) % 100;
      if (d > 50) d = 100 - d;
      if (d > MAX_TUNING_DRIFT_CENTS) return false;
    }
    return true;
  }

  /**
   * Nivel de reposo: el mínimo reciente. Cada equipo tiene el suyo (ruido de la
   * interfaz, zumbido de pastillas, cuerdas que vibran), así que se aprende en vez de
   * fijarlo. Un acorde sostenido no lo eleva, porque el mínimo es de hace varios segundos.
   */
  private noiseFloor(rms: number, timeMs: number): number {
    this.startedAt ??= timeMs;
    if (timeMs - this.startedAt < CALIBRATION_MS) return MAX_FLOOR_RMS;
    if (timeMs - this.lastLevelAt >= FLOOR_SAMPLE_MS) {
      this.lastLevelAt = timeMs;
      this.levels.push({ t: timeMs, rms });
      while (timeMs - this.levels[0]!.t > FLOOR_WINDOW_MS) this.levels.shift();
    }
    let min = Infinity;
    for (const l of this.levels) if (l.rms < min) min = l.rms;
    return Math.min(min, MAX_FLOOR_RMS);
  }

  /** Olvida el último capturado: permite volver a capturar el mismo acorde. */
  forgetLastCommit(): void {
    this.lastCommitted = null;
  }

  /** Actualiza qué notas cuentan y devuelve los pesos y el bajo de las activas. */
  private updateHeldNotes(
    notes: DetectedNote[],
    timeMs: number,
    resetBassOnStrum = false,
  ): { weights: number[]; bass: number; count: number; heard: { pc: number; strength: number }[] } {
    const dt = Math.min(200, this.lastTime === null ? 50 : Math.max(1, timeMs - this.lastTime));
    this.lastTime = timeMs;
    const step = 1 - Math.exp(-dt / PRESENCE_TAU_MS);

    const present = new Map<number, DetectedNote>();
    for (const n of notes) {
      const pc = pcOf(n.midi);
      const seen = present.get(pc);
      if (!seen || n.midi < seen.midi) present.set(pc, seen ? { ...n, strength: Math.max(n.strength, seen.strength) } : n);
    }

    // Tras un rasgueo ya asentado, lo que no suena deja de contar.
    if (this.settleAt !== null && timeMs >= this.settleAt) {
      this.settleAt = null;
      if (present.size >= 3) {
        this.dropAbsent(present);
        // En un piano cada tecla suena con su fundamental: el bajo es el de este acorde, no el más
        // grave que se oyó en el anterior (C2 seguía marcando el bajo de un Am posterior).
        if (resetBassOnStrum) for (const [pc, n] of present) { const h = this.held.get(pc); if (h) h.lowestMidi = n.midi; }
      }
    }

    for (const [pc, n] of present) {
      if (!this.held.has(pc)) {
        this.held.set(pc, { presence: 0, active: false, lastSeen: timeMs, strength: n.strength, lowestMidi: n.midi });
      }
    }

    for (const [pc, h] of this.held) {
      const n = present.get(pc);
      h.presence += ((n ? 1 : 0) - h.presence) * step;
      // Lo que solo asoma a ratos pierde fuerza: la media cuenta también los frames sin oírla.
      h.strength += ((n ? n.strength : 0) - h.strength) * step;
      if (n) {
        h.lastSeen = timeMs;
        h.lowestMidi = h.active ? Math.min(h.lowestMidi, n.midi) : n.midi;
      }
      if (!h.active && h.presence >= PRESENCE_TO_ACTIVATE) {
        h.active = true;
        this.activations.push(timeMs);
      }
      const hold = present.size >= 3 ? NOTE_HOLD_STRUM_MS : NOTE_HOLD_MS;
      const expired = h.active ? timeMs - h.lastSeen > hold : h.presence < 0.03;
      if (expired) this.held.delete(pc);
    }

    // Varias notas nuevas a la vez son un acorde nuevo aunque no se oiga el ataque
    // (cambio rápido a volumen parecido): las que ya no suenan se descartan.
    this.activations = this.activations.filter((t) => timeMs - t <= 250);
    if (this.activations.length >= 2 && present.size >= 3) {
      this.dropAbsent(present);
      this.activations = [];
    }

    const weights = new Array<number>(12).fill(0);
    const heard: { pc: number; strength: number }[] = [];
    let bassMidi = Infinity;
    let bass = 0;
    let count = 0;
    for (const [pc, h] of this.held) {
      if (!h.active) continue;
      weights[pc] = noteWeight(h.strength);
      heard.push({ pc, strength: h.strength });
      count += 1;
      if (h.strength >= BASS_MIN_STRENGTH && h.lowestMidi < bassMidi) {
        bassMidi = h.lowestMidi;
        bass = pc;
      }
    }
    return { weights, bass, count, heard };
  }

  private dropAbsent(present: Map<number, DetectedNote>): void {
    this.spectrum = new Array<number>(12).fill(0);
    this.heardMidis.clear();
    for (const pc of [...this.held.keys()]) {
      // Se conserva la octava más grave: el fundamental de una cuerda grave no siempre asoma.
      if (!present.has(pc)) this.held.delete(pc);
    }
  }

  update(frame: FrameAnalysis, timeMs: number, options: UpdateOptions = {}): TrackerState {
    const previousTime = this.lastTime;
    if (frame.attackRise >= ATTACK_MIN_RISE && frame.rmsShort >= MIN_COMMIT_RMS * 0.5) {
      const at = timeMs - frame.attackOffsetMs;
      const last = this.attacks[this.attacks.length - 1];
      if (last === undefined || at - last.t > ATTACK_MERGE_MS) this.attacks.push({ t: at, rise: frame.attackRise });
      else last.rise = Math.max(last.rise, frame.attackRise);
      while (timeMs - this.attacks[0]!.t > 3000) this.attacks.shift();
    }
    const floor = this.noiseFloor(frame.rms, timeMs);
    const playing = this.playingDetector.update(frame);
    const belowFloor = !playing || frame.rms < floor * SHOW_OVER_FLOOR;
    // Sin tocar no hay nada que mostrar: ni siquiera el último acorde durante un rato.
    if (!playing && this.shown) {
      this.shown = null;
      this.held.clear();
      this.votes = [];
    }
    const steady = this.tuningIsSteady(frame.tuningCents, frame.notes.length > 0);
    this.playingLevel = Math.max(frame.rms, this.playingLevel * PLAYING_LEVEL_DECAY ** 0.05);
    const canCommit =
      steady &&
      frame.rms >= MIN_COMMIT_RMS &&
      frame.rms >= floor * COMMIT_OVER_FLOOR &&
      frame.rms >= this.playingLevel * PLAYING_LEVEL_RATIO;

    // Ataque: el nivel inmediato salta por encima de la media lenta.
    const onset =
      frame.rmsShort > this.slowRms * 1.5 &&
      frame.rmsShort > floor * COMMIT_OVER_FLOOR &&
      frame.rmsShort > 0.001 &&
      timeMs - this.lastOnsetAt > 120;
    if (onset) {
      this.lastOnsetAt = timeMs;
      this.pendingOnset = true;
      this.settleAt = timeMs + STRUM_SETTLE_MS;
    }
    this.slowRms = this.slowRms === 0 ? frame.rmsShort : this.slowRms * 0.85 + frame.rmsShort * 0.15;

    const { weights, bass, count, heard } = this.updateHeldNotes(
      belowFloor ? [] : frame.notes,
      timeMs,
      profileOf(options.instrument).harmonicDecay !== undefined,
    );
    if (!belowFloor) {
      // Con distorsión, las octavas sueltas son sobre todo armónicos e intermodulación: solo valen las notas.
      const heardNow = this.distortion > 0.5 ? frame.notes.map((n) => n.midi) : frame.allMidis;
      for (const m of heardNow) this.heardMidis.add(m);
      const dt = previousTime === null ? 50 : Math.max(1, timeMs - previousTime);
      const step = 1 - Math.exp(-dt / SPECTRUM_TAU_MS);
      this.spectrum = this.spectrum.map((v, i) => v + (frame.chroma[i]! - v) * step);
    }
    // La cresta salta en cada rasgueo (el frame mezcla silencio y ataque): se usa una media.
    if (!belowFloor && frame.distortion !== undefined) this.distortion += (frame.distortion - this.distortion) * 0.2;
    const profile = profileOf(options.instrument);
    const bassClass = profile.reentrant ? NO_BASS : bass;
    const candidates = count >= profile.minChordNotes ? identifyFromWeights(weights, bassClass, this.spectrum, options.key, withProfile(options.filter, profile), this.distortion) : [];

    const top = candidates[0] ?? null;
    this.votes.push({ t: timeMs, candidate: top });
    this.votes = this.votes.filter((v) => timeMs - v.t <= this.voteMs);

    // Votación ponderada por seguridad.
    const tally = new Map<string, { weight: number; count: number; best: ChordCandidate }>();
    let totalWeight = 0;
    for (const v of this.votes) {
      const w = v.candidate ? Math.max(0.15, v.candidate.confidence) : 0.25;
      totalWeight += w;
      if (!v.candidate) continue;
      const label = labelOf(v.candidate);
      const entry = tally.get(label);
      if (entry) {
        entry.weight += w;
        entry.count += 1;
        entry.best = v.candidate;
      } else {
        tally.set(label, { weight: w, count: 1, best: v.candidate });
      }
    }

    let winner: ChordCandidate | null = null;
    for (const e of tally.values()) {
      if (e.count >= 2 && e.weight / totalWeight >= 0.55) {
        winner = e.best;
        break;
      }
    }

    // El acorde mostrado solo cambia si hay pruebas: si no, se queda quieto.
    if (count >= profile.minChordNotes) this.lastChordFrame = timeMs;
    if (count < profile.minChordNotes) {
      // Una cejilla se apaga pronto: el acorde sigue en pantalla hasta que pasa un rato.
      if (timeMs - this.lastChordFrame > SHOWN_HOLD_MS) this.shown = null;
    } else if (winner) {
      const sameLabel = this.shown && labelOf(winner) === labelOf(this.shown);
      if (sameLabel) {
        this.shown = winner;
        this.challenger = null;
      } else {
        if (!this.challenger || this.challenger.label !== labelOf(winner)) this.challenger = { label: labelOf(winner), since: timeMs };
        // Con compresor o distorsión el ataque apenas se oye y el sonido no decae: si otro acorde
        // gana sin interrupción y el nivel se mantiene, es lo que suena aunque no traiga notas nuevas.
        const persistent =
          timeMs - this.challenger.since >= CHALLENGER_MS && frame.rms >= this.shownLevel * CHALLENGER_LEVEL_RATIO;
        if (
          !this.shown ||
          bringsNewNotes(winner, this.shown) ||
          timeMs - this.lastOnsetAt <= ONSET_GRACE_MS ||
          persistent
        ) {
          this.shown = winner;
          this.shownSince = timeMs;
          this.shownLevel = frame.rms;
          this.challenger = null;
          this.armed = false;
        }
      }
    } else {
      this.challenger = null;
    }

    const shown = this.shown;
    let commit: ChordCandidate | null = null;
    let commitNotes: number[] = [];
    let commitOnsetMs = timeMs;
    let confirming = 0;
    const isNew = shown && (!this.lastCommitted || labelOf(shown) !== labelOf(this.lastCommitted));
    // Basta con que sonara fuerte y estable al empezar: una cejilla se apaga enseguida.
    if (canCommit) this.armed = true;
    if (shown && isNew && this.armed && steady && !belowFloor && shown.confidence >= MIN_COMMIT_CONFIDENCE) {
      const heldFor = timeMs - this.shownSince;
      const onlyAddsColour =
        !!this.lastCommitted &&
        this.lastCommitted.root === shown.root &&
        timeMs - this.lastCommitAt <= CONTINUOUS_PLAYING_MS &&
        !bringsNewNotes(shown, this.lastCommitted);
      const byStrum =
        !onlyAddsColour &&
        this.pendingOnset &&
        heldFor >= this.commitMs &&
        timeMs - this.lastOnsetAt >= this.commitAfterOnsetMs;
      // Sin ataque, además, el nivel debe seguir cerca del último acorde: si se está
      // apagando, lo que asoma es lo que ya sonaba de fondo y no un acorde nuevo.
      const byNewNotes =
        heldFor >= this.newNotesCommitMs &&
        timeMs - this.lastCommitAt <= CONTINUOUS_PLAYING_MS &&
        frame.rms >= this.commitLevel * 0.5 &&
        bringsNewNotes(shown, this.lastCommitted);
      confirming = Math.min(1, heldFor / this.commitMs);
      if (byStrum || byNewNotes) {
        commit = shown;
        // Solo las notas del acorde dicen cómo se tocó: lo demás son restos o armónicos.
        const classes = chordClasses(shown);
        commitNotes = [...this.heardMidis].filter((m) => classes.has(pcOf(m))).sort((a, b) => a - b);
        // El ataque más reciente anterior a que apareciera el acorde; si no se oyó ninguno,
        // lo mejor que se sabe es cuándo apareció.
        const near = this.attacks.filter((x) => x.t <= this.shownSince && this.shownSince - x.t < STRUM_SEARCH_MS);
        // Un rasgueo son varios ataques, uno por cuerda, y antes puede haber repuntes pequeños
        // de la nota que se apaga. Su inicio es el primer ataque comparable al más fuerte.
        const strongest = near.reduce((m, x) => Math.max(m, x.rise), 0);
        const attack = near.find((x) => x.rise >= strongest * STRUM_START_RATIO);
        commitOnsetMs = attack ? attack.t : this.shownSince - 200;
        confirming = 0;
        this.lastCommitted = shown;
        this.pendingOnset = false;
        this.commitLevel = frame.rms;
        this.lastCommitAt = timeMs;
      }
    } else if (shown && !isNew && timeMs - this.shownSince >= this.commitMs) {
      // Mismo acorde rasgueado otra vez: no es un cambio y no hay nada pendiente.
      if (timeMs - this.lastOnsetAt >= this.commitMs) this.pendingOnset = false;
    }

    return { chord: shown, alternatives: candidates, commit, commitNotes, commitOnsetMs, confirming, onset, belowFloor, heard };
  }
}

/* ------------------------------------------------------------------ *
 *  Filtro de la progresión: solo lo que se toca de verdad
 * ------------------------------------------------------------------ */

/** Tiempo que hay que tocar el mismo acorde para añadirlo a la progresión. */
export const PROGRESSION_HOLD_MS = 3000;
/** Por debajo de esta fiabilidad el acorde no se guarda, por mucho que dure. */
const GATE_MIN_RELIABILITY = 0.6;
const GATE_HIGH_RELIABILITY = 0.85;
/** Parte del tiempo que debe sonar ese acorde: tolera parpadeos, no otro acorde. */
const GATE_MIN_SHARE = 0.7;
/** Lo que se mira para saber qué suena ahora mismo. */
const GATE_RECENT_MS = 500;
/** Un análisis cada 50 ms: la ventana nunca abarca exactamente el tiempo pedido. */
const GATE_FRAME_MARGIN_MS = 60;
/** Parte de los frames en que debe oírse una altura para contarla al deducir la posición. */
const GATE_NOTE_SHARE = 0.25;

export type ChordTrust = 'high' | 'medium' | 'low';

export interface GateState {
  /** El acorde que lleva más tiempo sonando: cambia mucho menos que el de cada instante. */
  chord: ChordCandidate | null;
  /** Acorde que hay que añadir a la progresión ahora, si lo hay. */
  commit: ChordCandidate | null;
  commitNotes: number[];
  /** Cuánto falta para guardarlo (0–1). */
  progress: number;
  /** Lo estable y seguro que ha sido hasta ahora (0–1). */
  reliability: number;
  /** La fiabilidad, resumida para pintarla. */
  trust: ChordTrust | null;
  /** Ya está guardado como último acorde: no hay nada pendiente. */
  alreadySaved: boolean;
}

/** Mayor, menor, suspendido...: D y D7 son el mismo acorde a efectos de seguir tocándolo. */
function gateFamily(c: { root: number; type: string }): string {
  const t = c.type;
  const quality =
    t === 'power' ? 'power' : t.startsWith('sus') ? 'sus' : t.startsWith('minor') ? 'minor' : t.includes('iminished') ? 'dim' : 'major';
  return `${c.root}:${quality}`;
}

const trustOf = (reliability: number): ChordTrust =>
  reliability >= GATE_HIGH_RELIABILITY ? 'high' : reliability >= GATE_MIN_RELIABILITY ? 'medium' : 'low';

/**
 * Decide qué entra en la progresión: el mismo acorde, sostenido unos segundos. Una nota de una
 * melodía, un acorde de paso o un parpadeo del detector restan tiempo en vez de sumarlo, de modo
 * que tocar sobre la progresión no la llena de acordes que nunca se tocaron.
 */
export class ProgressionGate {
  private votes: { t: number; family: string | null; candidate: ChordCandidate | null; midis: number[] }[] = [];
  private lastCommittedFamily: string | null = null;

  constructor(private readonly holdMs = PROGRESSION_HOLD_MS) {}

  reset(): void {
    this.votes = [];
    this.lastCommittedFamily = null;
  }

  /** Permite volver a guardar el último acorde, por ejemplo si se acaba de borrar. */
  forgetLastCommit(): void {
    this.lastCommittedFamily = null;
  }

  /** El acorde que domina el último momento: un cambio real se nota enseguida. */
  private currentFamily(timeMs: number): string | null {
    const counts = new Map<string | null, number>();
    let total = 0;
    for (const v of this.votes) {
      if (timeMs - v.t > GATE_RECENT_MS) continue;
      counts.set(v.family, (counts.get(v.family) ?? 0) + 1);
      total += 1;
    }
    let best: string | null = null;
    let bestCount = 0;
    for (const [family, n] of counts) {
      if (n > bestCount) {
        best = family;
        bestCount = n;
      }
    }
    return bestCount * 2 >= total ? best : null;
  }

  update(frame: FrameAnalysis, state: TrackerState, timeMs: number, instrument?: ListenInstrument): GateState {
    const silent = state.belowFloor || frame.rms < MIN_COMMIT_RMS;
    let solo = soloNote(frame);
    // Un acorde de piano (o de nailon) que se apaga deja sobre todo una nota suya: sin ataque
    // nuevo sigue siendo el mismo acorde y no debe reiniciar la cuenta de los 3 segundos.
    if (
      solo &&
      state.chord &&
      frame.newNote === null &&
      profileOf(instrument).harmonicDecay !== undefined &&
      chordClasses(state.chord).has(pcOf(solo.midi))
    ) {
      solo = null;
    }
    const heard = silent || solo ? null : state.chord;
    this.votes.push({ t: timeMs, family: heard ? gateFamily(heard) : null, candidate: heard, midis: (frame.distortion ?? 0) > 0.5 ? frame.notes.map((n) => n.midi) : frame.allMidis });
    this.votes = this.votes.filter((v) => timeMs - v.t <= this.holdMs);

    const empty: GateState = { chord: null, commit: null, commitNotes: [], progress: 0, reliability: 0, trust: null, alreadySaved: false };
    const family = this.currentFamily(timeMs);
    if (!family) return empty;

    // Cuánto lleva: desde su primer voto dentro de la ventana, si desde entonces ha dominado.
    const firstAt = this.votes.findIndex((v) => v.family === family);
    const since = this.votes.slice(firstAt);
    const own = since.filter((v) => v.family === family);
    const share = own.length / since.length;
    const elapsed = timeMs - this.votes[firstAt]!.t;

    // El tipo exacto y el bajo salen de la mayoría: D y D7 cuentan como el mismo acorde al
    // sumar tiempo, pero se guarda el que más se ha oído.
    const tally = new Map<string, { count: number; candidate: ChordCandidate }>();
    let confidence = 0;
    for (const v of own) {
      const c = v.candidate!;
      confidence += c.confidence;
      const key = `${c.root}:${c.type}:${c.bass}`;
      const entry = tally.get(key);
      if (entry) {
        entry.count += 1;
        entry.candidate = c;
      } else tally.set(key, { count: 1, candidate: c });
    }
    const chord = [...tally.values()].reduce((a, b) => (b.count > a.count ? b : a)).candidate;
    const assurance = Math.min(1, confidence / own.length / 0.7);
    const reliability = 0.7 * share + 0.3 * assurance;
    const alreadySaved = family === this.lastCommittedFamily;
    // El búfer de frames separa la marca de tiempo del sonido: el margen evita perder el último.
    const held = elapsed >= this.holdMs - GATE_FRAME_MARGIN_MS;

    let commit: ChordCandidate | null = null;
    let commitNotes: number[] = [];
    if (!alreadySaved && held && share >= GATE_MIN_SHARE && reliability >= GATE_MIN_RELIABILITY) {
      commit = chord;
      const seen = new Map<number, number>();
      for (const v of own) for (const m of v.midis) seen.set(m, (seen.get(m) ?? 0) + 1);
      const classes = chordClasses(chord);
      commitNotes = [...seen]
        .filter(([m, n]) => n >= own.length * GATE_NOTE_SHARE && classes.has(pcOf(m)))
        .map(([m]) => m)
        .sort((a, b) => a - b);
      this.lastCommittedFamily = family;
    }
    return {
      chord,
      commit,
      commitNotes,
      progress: Math.min(1, elapsed / this.holdMs),
      reliability,
      // Con muy poco oído aún no se puede afirmar nada: el color llega con algo de evidencia.
      trust: elapsed >= this.holdMs / 3 ? trustOf(reliability) : null,
      alreadySaved: alreadySaved || commit !== null,
    };
  }
}

/* ------------------------------------------------------------------ *
 *  Tutor: comparar lo que suena con el acorde que se practica
 * ------------------------------------------------------------------ */

export interface ChordCheck {
  status: 'silent' | 'correct' | 'close' | 'wrong';
  /** Notas del acorde que suenan. */
  played: number[];
  /** Notas imprescindibles que no suenan. */
  missing: number[];
  /** La 5.ª o una extensión que no suena: no impide que el acorde se reconozca. */
  optionalMissing: number[];
  /** Notas que suenan con fuerza y no son del acorde. */
  extra: number[];
}

/** Fuerza mínima para considerar que una nota de más es un error y no un armónico. */
const EXTRA_MIN_STRENGTH = 0.3;

/**
 * Compara lo que suena con un acorde concreto. Como sabe qué debería sonar, puede ser más
 * tolerante que la detección libre: la 5.ª es opcional y las notas débiles no son errores.
 */
export function checkAgainstChord(
  target: Chord,
  heard: { pc: number; strength: number }[],
  extraMinStrength = EXTRA_MIN_STRENGTH,
): ChordCheck {
  const empty: ChordCheck = { status: 'silent', played: [], missing: [], optionalMissing: [], extra: [] };
  if (heard.length === 0) return empty;
  const tones = target.notes.map(chroma);
  const sounding = new Set(heard.map((h) => h.pc));
  // Fundamental, 3.ª (o la nota que da carácter en sus/power) y 7.ª/extensiones son
  // imprescindibles; la 5.ª (posición 2) se omite a menudo en guitarra.
  const optional = new Set(tones.length >= 3 ? [tones[2]!] : []);
  const played = tones.filter((pc) => sounding.has(pc));
  const missing = tones.filter((pc) => !sounding.has(pc) && !optional.has(pc));
  const optionalMissing = tones.filter((pc) => !sounding.has(pc) && optional.has(pc));
  const extra = heard.filter((h) => !tones.includes(h.pc) && h.strength >= extraMinStrength).map((h) => h.pc);

  let status: ChordCheck['status'];
  if (missing.length === 0 && extra.length === 0) status = 'correct';
  else if (missing.length + extra.length <= 1 && played.length >= 2) status = 'close';
  else status = 'wrong';
  return { status, played, missing, optionalMissing, extra };
}

/* ------------------------------------------------------------------ *
 *  Melodía: notas sueltas sobre un acorde
 * ------------------------------------------------------------------ */

export type NoteFit = 'chord' | 'scale' | 'outside';

/**
 * ¿Encaja una nota con el acorde que suena?
 *   - 'chord': es del acorde. Es la nota más segura y suena estable.
 *   - 'scale': es de la tonalidad. Funciona de paso, camino de una nota del acorde.
 *   - 'outside': no pertenece a ninguno. Suena tensa si no se resuelve enseguida.
 */
/** Acordes de la progresión que contienen esta nota: vacío si está fuera de ella. */
export function chordsWithNote(midiOrPc: number, chords: Chord[]): Chord[] {
  const pc = pcOf(midiOrPc);
  return chords.filter((c) => c.notes.some((n) => chroma(n) === pc));
}

export function judgeMelodyNote(midiOrPc: number, current: Chord, k: Key): NoteFit {
  const pc = pcOf(midiOrPc);
  if (current.notes.some((n) => chroma(n) === pc)) return 'chord';
  if (keyScale(k).notes.some((n) => chroma(n) === pc)) return 'scale';
  return 'outside';
}

/** Tiempo que una nota debe mantenerse para contarla: evita roces y notas de paso casuales. */
const MELODY_NOTE_MS = 130;
/** Con una nota limpia basta con que dos medidas seguidas coincidan. */
const MELODY_CLEAN_NOTE_MS = 40;
/** Calidad mínima del periodo para fiarse de la medida de nota sola. */
const MELODY_MIN_CLARITY = 0.8;
/** Lo que abarca la medida del periodo: antes, aún oye la nota anterior al ataque. */
const MELODY_PITCH_WINDOW_MS = 40;
/** Margen tras la última nota para que un ataque cuente como repetirla. */
const MELODY_CLEAN_REPEAT_MS = 10;
/** Subida de energía que cuenta como volver a pulsar la misma nota. */
const MELODY_REPEAT_RISE = 4;
/** Tiempo tras un ataque hasta que el análisis deja de estar dominado por la nota anterior. */
const MELODY_SETTLE_MS = 320;

/**
 * Convierte el análisis en una secuencia de notas sueltas. Toma la nota más fuerte de cada
 * momento, porque en una guitarra la nota anterior suele seguir sonando debajo.
 */
export class MelodyTracker {
  /** Cuándo empezó la última nota devuelta, en la misma base de tiempo que `update`. */
  lastNoteOnsetMs = 0;
  private attackMs = -Infinity;
  private lastMidi: number | null = null;
  private candidate: number | null = null;
  private candidateSince = 0;
  private slowRms = 0;
  private lastAttackAt = -Infinity;
  private lastStrongAttackAt = -Infinity;
  private lastNoteAt = -Infinity;
  private readonly playingDetector = new PlayingDetector();

  reset(): void {
    this.playingDetector.reset();
    this.candidate = null;
    this.candidateSince = 0;
    this.slowRms = 0;
    this.lastAttackAt = -Infinity;
    this.lastStrongAttackAt = -Infinity;
    this.lastNoteAt = -Infinity;
    this.attackMs = -Infinity;
    this.lastMidi = null;
    this.lastNoteOnsetMs = 0;
  }

  /** Devuelve la nota (MIDI) si acaba de empezar una, o null. */
  update(frame: FrameAnalysis, timeMs: number): number | null {
    const attack = frame.rmsShort > this.slowRms * 1.25 && frame.rmsShort > MIN_COMMIT_RMS && timeMs - this.lastAttackAt > 100;
    if (frame.attackRise >= ATTACK_MIN_RISE && frame.rmsShort >= MIN_COMMIT_RMS * 0.5) {
      this.attackMs = timeMs - frame.attackOffsetMs;
    }
    if (attack) {
      this.lastAttackAt = timeMs;
    }
    // Un salto de energía muy claro: es lo que distingue repetir una nota de que siga sonando.
    if (frame.attackRise >= MELODY_REPEAT_RISE && frame.rmsShort >= MIN_COMMIT_RMS * 0.5) {
      // El mismo ataque se ve durante 120 ms: se guarda cuándo ocurrió, no cuándo se vio.
      this.lastStrongAttackAt = timeMs - frame.attackOffsetMs;
    }
    this.slowRms = this.slowRms === 0 ? frame.rmsShort : this.slowRms * 0.85 + frame.rmsShort * 0.15;

    const playing = this.playingDetector.update(frame);
    if (!playing || frame.rms < MIN_COMMIT_RMS || (frame.notes.length === 0 && frame.pitch === null)) {
      this.candidate = null;
      return null;
    }
    // Una sola nota clara: su periodo da la altura exacta casi al instante. Si suenan varias, se
    // busca la que acaba de entrar; solo en último lugar, la más fuerte del espectro de 340 ms.
    const clean = frame.pitch !== null && frame.pitch.clarity >= MELODY_MIN_CLARITY;
    const quick = clean || frame.newNote !== null;
    const midi = clean
      ? frame.pitch!.midi
      : frame.newNote ?? (frame.notes.length ? frame.notes.reduce((a, b) => (b.strength > a.strength ? b : a)).midi : null);
    if (midi === null) {
      this.candidate = null;
      return null;
    }
    if (midi !== this.candidate) {
      this.candidate = midi;
      this.candidateSince = timeMs;
      return null;
    }
    if (timeMs - this.candidateSince < (quick ? MELODY_CLEAN_NOTE_MS : MELODY_NOTE_MS)) return null;

    const noAttack = this.lastStrongAttackAt <= this.lastNoteAt && this.lastAttackAt <= this.lastNoteAt;
    if (midi === this.lastMidi) {
      // La misma nota solo se repite con un ataque nuevo. El espectro abarca 340 ms y justo tras
      // un ataque la nota anterior aún domina: hay que esperar. Midiendo el periodo basta con que
      // la ventana quede entera después del ataque; si era otra nota, entra por el camino normal.
      const attacked = this.lastStrongAttackAt > this.lastNoteAt + (quick ? MELODY_CLEAN_REPEAT_MS : 200);
      if (!attacked || timeMs - this.lastStrongAttackAt < (quick ? MELODY_PITCH_WINDOW_MS : MELODY_SETTLE_MS)) return null;
    } else if (noAttack && frame.newNote === null) {
      // Sin ataque ni energía nueva no empieza nada: es lo que queda de notas anteriores.
      return null;
    }

    this.lastMidi = midi;
    this.lastNoteAt = timeMs;
    this.lastNoteOnsetMs = timeMs - this.attackMs < (clean ? 160 : 400) ? this.attackMs : this.candidateSince - 60;
    return midi;
  }
}

/* ------------------------------------------------------------------ *
 *  Tonalidad a partir de los acordes
 * ------------------------------------------------------------------ */

const KEY_TONICS: Record<'major' | 'minor', Note[]> = {
  major: ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'Db', 'Ab', 'Eb', 'Bb', 'F'].map(noteFromName),
  minor: ['A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'Bb', 'F', 'C', 'G', 'D'].map(noteFromName),
};

function noteFromName(name: string): Note {
  const accidental = name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0;
  return { letter: name[0] as Note['letter'], accidental };
}

/** Reduce un acorde a su familia: mayor, menor o disminuida. */
function chordFamily(type: string): 'major' | 'minor' | 'dim' | 'open' {
  if (type === 'power' || type === 'sus2' || type === 'sus4') return 'open';
  if (type === 'diminished' || type === 'diminished7' || type === 'halfDiminished7') return 'dim';
  if (type.startsWith('minor')) return 'minor';
  return 'major';
}

export interface KeyEstimate {
  key: Key;
  score: number;
}

/**
 * Estima la tonalidad de una secuencia de acordes. Puntúa cuántos pertenecen a
 * cada tonalidad y da peso extra al primero y al último, que suelen ser la tónica.
 * Con pocos acordes el resultado es orientativo.
 */
export function estimateKeyFromChords(chords: Chord[]): KeyEstimate[] {
  if (chords.length === 0) return [];
  const out: KeyEstimate[] = [];
  for (const mode of ['major', 'minor'] as const) {
    for (const tonic of KEY_TONICS[mode]) {
      const k = makeKey(tonic, mode);
      const degrees = diatonicChords(k).map((c) => ({
        pc: chroma(c.root),
        family: chordFamily(c.type),
      }));
      const tonicPc = chroma(tonic);
      let score = 0;
      chords.forEach((c, i) => {
        const pc = chroma(c.root);
        const family = chordFamily(c.type);
        const degree = degrees.find((d) => d.pc === pc);
        if (degree && (degree.family === family || family === 'open')) score += 2;
        else if (mode === 'minor' && pc === (tonicPc + 7) % 12 && family === 'major') score += 1.5; // V armónica
        else if (degree) score += 0.25;
        else score -= 1;

        const tonicMatch =
          pc === tonicPc && (family === 'open' || family === (mode === 'major' ? 'major' : 'minor'));
        if (tonicMatch) {
          score += 0.5;
          if (i === 0) score += 1;
          if (i === chords.length - 1) score += 1.25;
        }
      });
      out.push({ key: k, score });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
