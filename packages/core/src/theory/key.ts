/**
 * Tonalidad (Key): tónica + modo, armadura de clave, escala asociada,
 * relativas/paralelas y acordes diatónicos.
 */

import { type Note, chroma, noteToString } from './note.js';
import { fromQuality, transpose } from './interval.js';
import { type Scale, scale } from './scale.js';
import { type Chord, chord } from './chord.js';

export type Mode = 'major' | 'minor';

export interface Key {
  readonly tonic: Note;
  readonly mode: Mode;
}

/** Posición de cada letra natural en la "línea de quintas" (C = 0). */
const BASE_FIFTHS: Record<Note['letter'], number> = {
  F: -1,
  C: 0,
  G: 1,
  D: 2,
  A: 3,
  E: 4,
  B: 5,
};

/** Valor en la línea de quintas de una nota (cada alteración = ±7). */
export function fifths(n: Note): number {
  return BASE_FIFTHS[n.letter] + n.accidental * 7;
}

export function key(tonic: Note, mode: Mode): Key {
  return { tonic, mode };
}

/**
 * Número de alteraciones de la armadura: positivo = sostenidos, negativo =
 * bemoles, 0 = sin alteraciones.
 */
export function keySignature(k: Key): number {
  return k.mode === 'major' ? fifths(k.tonic) : fifths(k.tonic) - 3;
}

const SHARP_ORDER: Note['letter'][] = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER: Note['letter'][] = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

/** Notas alteradas de la armadura, en orden. Ej.: D mayor → [F♯, C♯]. */
export function keyAccidentals(k: Key): Note[] {
  const sig = keySignature(k);
  if (sig > 0) {
    return SHARP_ORDER.slice(0, sig).map((letter) => ({ letter, accidental: 1 }));
  }
  if (sig < 0) {
    return FLAT_ORDER.slice(0, -sig).map((letter) => ({ letter, accidental: -1 }));
  }
  return [];
}

/** La escala asociada a la tonalidad (mayor o menor natural). */
export function keyScale(k: Key): Scale {
  return scale(k.tonic, k.mode === 'major' ? 'major' : 'minor');
}

/** Relativa: misma armadura, modo opuesto. */
export function relativeKey(k: Key): Key {
  if (k.mode === 'major') {
    // Relativa menor: 6º grado (una 3ª menor por debajo de la tónica).
    return { tonic: transpose(k.tonic, fromQuality(-3, 'm')), mode: 'minor' };
  }
  // Relativa mayor: una 3ª menor por encima.
  return { tonic: transpose(k.tonic, fromQuality(3, 'm')), mode: 'major' };
}

/** Paralela: misma tónica, modo opuesto. */
export function parallelKey(k: Key): Key {
  return { tonic: k.tonic, mode: k.mode === 'major' ? 'minor' : 'major' };
}

/** Calidades de los grados diatónicos para tríadas. */
const MAJOR_TRIAD_QUALITIES = [
  'major',
  'minor',
  'minor',
  'major',
  'major',
  'minor',
  'diminished',
] as const;

const MINOR_TRIAD_QUALITIES = [
  'minor',
  'diminished',
  'major',
  'minor',
  'minor',
  'major',
  'major',
] as const;

const MAJOR_SEVENTH_QUALITIES = [
  'major7',
  'minor7',
  'minor7',
  'major7',
  'dominant7',
  'minor7',
  'halfDiminished7',
] as const;

const MINOR_SEVENTH_QUALITIES = [
  'minor7',
  'halfDiminished7',
  'major7',
  'minor7',
  'minor7',
  'major7',
  'dominant7',
] as const;

/**
 * Acordes diatónicos de la tonalidad.
 * @param sevenths si es true devuelve cuatríadas (séptimas) en vez de tríadas.
 */
export function diatonicChords(k: Key, sevenths = false): Chord[] {
  const s = keyScale(k);
  const qualities = sevenths
    ? k.mode === 'major'
      ? MAJOR_SEVENTH_QUALITIES
      : MINOR_SEVENTH_QUALITIES
    : k.mode === 'major'
      ? MAJOR_TRIAD_QUALITIES
      : MINOR_TRIAD_QUALITIES;
  return s.notes.map((root, i) => chord(root, qualities[i]!));
}

/** Etiqueta legible de la tonalidad. Ej.: "Re mayor", "Do♯ menor". */
export function keyToString(k: Key): string {
  return `${noteToString(k.tonic)} ${k.mode === 'major' ? 'mayor' : 'menor'}`;
}

/** ¿Pertenece la nota a la tonalidad (escala diatónica)? */
export function keyContains(k: Key, n: Note): boolean {
  const c = chroma(n);
  return keyScale(k).notes.some((sn) => chroma(sn) === c);
}
