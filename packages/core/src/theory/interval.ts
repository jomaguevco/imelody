/**
 * Intervalos musicales.
 *
 * Un intervalo se modela como un par de coordenadas:
 *   - `steps`     : grados diatónicos (0 = unísono, 1 = segunda, 2 = tercera...).
 *   - `semitones` : distancia real en semitonos.
 *
 * Esta doble coordenada es lo que permite transponer respetando la ortografía:
 * una 3ª mayor desde C es E (no F♭), porque avanzamos 2 letras + 4 semitonos.
 */

import {
  LETTERS,
  LETTER_SEMITONES,
  LETTER_INDEX,
  type Letter,
} from './constants.js';
import { type Note, type Pitch, isPitch } from './note.js';

export interface Interval {
  /** Grados diatónicos a recorrer (puede ser negativo para descender). */
  readonly steps: number;
  /** Semitonos reales (puede ser negativo). */
  readonly semitones: number;
}

export type IntervalQuality =
  | 'P' // justo (perfect)
  | 'M' // mayor
  | 'm' // menor
  | 'A' // aumentado
  | 'd' // disminuido
  | 'AA' // doble aumentado
  | 'dd'; // doble disminuido

/** Semitonos del intervalo "de referencia" (mayor/justo) para cada número simple 1–8. */
const REFERENCE_SEMITONES = [0, 2, 4, 5, 7, 9, 11, 12];
/** Qué números son de tipo "justo" (perfect). El resto son mayor/menor. */
const PERFECT_NUMBERS = new Set([1, 4, 5, 8]);

export function interval(steps: number, semitones: number): Interval {
  return { steps, semitones };
}

/**
 * Construye un intervalo desde número y calidad. Ej.: (3, 'M') = 3ª mayor,
 * (5, 'P') = 5ª justa, (4, 'A') = 4ª aumentada, (7, 'd') = 7ª disminuida.
 */
export function fromQuality(number: number, quality: IntervalQuality): Interval {
  const sign = number < 0 ? -1 : 1;
  const absNum = Math.abs(number);
  const steps = absNum - 1;
  const octaves = Math.floor(steps / 7);
  const simpleNum = steps - octaves * 7 + 1; // 1–7 (u 8 si exacto)
  const ref = REFERENCE_SEMITONES[simpleNum - 1]! + octaves * 12;
  const isPerfect = PERFECT_NUMBERS.has(simpleNum) || simpleNum === 1;
  const delta = qualityDelta(quality, isPerfect);
  if (delta === null) {
    throw new Error(`Calidad "${quality}" no válida para el número ${number}`);
  }
  return { steps: sign * steps, semitones: sign * (ref + delta) };
}

function qualityDelta(q: IntervalQuality, isPerfect: boolean): number | null {
  if (isPerfect) {
    switch (q) {
      case 'P':
        return 0;
      case 'A':
        return 1;
      case 'AA':
        return 2;
      case 'd':
        return -1;
      case 'dd':
        return -2;
      default:
        return null; // M/m no aplican a intervalos justos
    }
  }
  switch (q) {
    case 'M':
      return 0;
    case 'm':
      return -1;
    case 'A':
      return 1;
    case 'AA':
      return 2;
    case 'd':
      return -2;
    case 'dd':
      return -3;
    default:
      return null; // P no aplica a intervalos mayores/menores
  }
}

/**
 * Parsea un intervalo desde texto tipo Tonal: "P5", "M3", "m7", "A4", "d5",
 * "P8", "M9", "-m3" (descendente).
 */
export function parseInterval(input: string): Interval | null {
  const m = /^(-)?(P|M|m|A{1,2}|d{1,2})(\d+)$/.exec(input.trim());
  if (!m) return null;
  const sign = m[1] ? -1 : 1;
  const quality = m[2] as IntervalQuality;
  const number = parseInt(m[3]!, 10);
  try {
    const iv = fromQuality(number, quality);
    return sign < 0 ? { steps: -iv.steps, semitones: -iv.semitones } : iv;
  } catch {
    return null;
  }
}

/** Número del intervalo (1 = unísono, 2 = segunda...). Siempre ≥ 1 en magnitud. */
export function intervalNumber(iv: Interval): number {
  return Math.abs(iv.steps) + 1;
}

/** Calidad del intervalo derivada de sus coordenadas. */
export function intervalQuality(iv: Interval): IntervalQuality {
  const absSteps = Math.abs(iv.steps);
  const absSemis = Math.abs(iv.semitones);
  const octaves = Math.floor(absSteps / 7);
  const simpleNum = absSteps - octaves * 7 + 1;
  const ref = REFERENCE_SEMITONES[simpleNum - 1]! + octaves * 12;
  const delta = absSemis - ref;
  const isPerfect = PERFECT_NUMBERS.has(simpleNum) || simpleNum === 1;
  if (isPerfect) {
    return ({ 0: 'P', 1: 'A', 2: 'AA', [-1]: 'd', [-2]: 'dd' } as const)[delta] ?? 'P';
  }
  return (
    ({ 0: 'M', [-1]: 'm', 1: 'A', 2: 'AA', [-2]: 'd', [-3]: 'dd' } as const)[delta] ?? 'M'
  );
}

/** Nombre del intervalo: "M3", "P5", "m7"... */
export function intervalName(iv: Interval): string {
  const sign = iv.steps < 0 || (iv.steps === 0 && iv.semitones < 0) ? '-' : '';
  return `${sign}${intervalQuality(iv)}${intervalNumber(iv)}`;
}

/** Invierte el intervalo (lo hace descendente si era ascendente y viceversa). */
export function negateInterval(iv: Interval): Interval {
  return { steps: -iv.steps, semitones: -iv.semitones };
}

/** Suma dos intervalos. */
export function addIntervals(a: Interval, b: Interval): Interval {
  return { steps: a.steps + b.steps, semitones: a.semitones + b.semitones };
}

/**
 * Transpone una nota o altura por un intervalo, conservando la ortografía
 * correcta. Funciona tanto con `Note` (sin octava) como con `Pitch`.
 */
export function transpose(n: Pitch, iv: Interval): Pitch;
export function transpose(n: Note, iv: Interval): Note;
export function transpose(n: Note, iv: Interval): Note {
  const fromLetterIdx = LETTER_INDEX[n.letter];
  const targetLetterRaw = fromLetterIdx + iv.steps;
  const octaveShift = Math.floor(targetLetterRaw / 7);
  const newLetter: Letter = LETTERS[((targetLetterRaw % 7) + 7) % 7]!;

  if (isPitch(n)) {
    const fromMidi = 12 * (n.octave + 1) + LETTER_SEMITONES[n.letter] + n.accidental;
    const targetMidi = fromMidi + iv.semitones;
    const newOctave = n.octave + octaveShift;
    const base = 12 * (newOctave + 1) + LETTER_SEMITONES[newLetter];
    const result: Pitch = { letter: newLetter, accidental: targetMidi - base, octave: newOctave };
    return result;
  }

  // Solo clase de altura: calculamos la alteración por semitonos módulo 12.
  const fromSemi = LETTER_SEMITONES[n.letter] + n.accidental;
  const targetSemi = fromSemi + iv.semitones;
  const accidental = targetSemi - LETTER_SEMITONES[newLetter] - octaveShift * 12;
  return { letter: newLetter, accidental };
}

/**
 * Intervalo dirigido entre dos alturas concretas (de `a` a `b`).
 * Requiere octavas. Para clases de altura usa `simpleIntervalBetween`.
 */
export function intervalBetween(a: Pitch, b: Pitch): Interval {
  const steps =
    LETTER_INDEX[b.letter] + 7 * b.octave - (LETTER_INDEX[a.letter] + 7 * a.octave);
  const semitones =
    12 * (b.octave + 1) +
    LETTER_SEMITONES[b.letter] +
    b.accidental -
    (12 * (a.octave + 1) + LETTER_SEMITONES[a.letter] + a.accidental);
  return { steps, semitones };
}

// Intervalos comunes preconstruidos.
export const INTERVALS = {
  P1: fromQuality(1, 'P'),
  m2: fromQuality(2, 'm'),
  M2: fromQuality(2, 'M'),
  m3: fromQuality(3, 'm'),
  M3: fromQuality(3, 'M'),
  P4: fromQuality(4, 'P'),
  A4: fromQuality(4, 'A'),
  d5: fromQuality(5, 'd'),
  P5: fromQuality(5, 'P'),
  A5: fromQuality(5, 'A'),
  m6: fromQuality(6, 'm'),
  M6: fromQuality(6, 'M'),
  d7: fromQuality(7, 'd'),
  m7: fromQuality(7, 'm'),
  M7: fromQuality(7, 'M'),
  P8: fromQuality(8, 'P'),
} as const;
