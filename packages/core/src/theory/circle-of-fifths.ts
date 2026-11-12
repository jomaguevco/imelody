/**
 * Círculo de quintas.
 *
 * Modela las 12 posiciones del círculo con su tonalidad mayor, su relativa
 * menor y la armadura correspondiente. Es la base para visualizar relaciones
 * de tonalidad, modulaciones y tonalidades vecinas.
 */

import { type Note, noteToString } from './note.js';
import { fromQuality, transpose } from './interval.js';
import { type Key, key, keySignature, relativeKey } from './key.js';

export interface CirclePosition {
  /** Índice 0–11. 0 = C en lo alto del círculo; aumenta en sentido horario. */
  index: number;
  /** Tonalidad mayor en esta posición. */
  major: Key;
  /** Relativa menor (mismo signo de armadura). */
  minor: Key;
  /** Alteraciones de la armadura: + sostenidos, − bemoles. */
  signature: number;
}

const C: Note = { letter: 'C', accidental: 0 };

/**
 * Genera el círculo de quintas completo (12 posiciones), eligiendo la
 * ortografía habitual (sostenidos en sentido horario, bemoles antihorario).
 * En las posiciones enarmónicas (índice 6) se usa F♯/G♭ mayor.
 */
export function circleOfFifths(): CirclePosition[] {
  const positions: CirclePosition[] = [];
  for (let i = 0; i < 12; i++) {
    // Hasta 6 vamos por sostenidos (quintas ascendentes); a partir de 7
    // describimos las mismas notas como bemoles (cuartas ascendentes).
    const useFlatDirection = i > 6;
    const steps = useFlatDirection ? -(12 - i) : i;
    const majorTonic = fifthsAway(C, steps);
    const major = key(majorTonic, 'major');
    positions.push({
      index: i,
      major,
      minor: relativeKey(major),
      signature: keySignature(major),
    });
  }
  return positions;
}

/** Devuelve la nota a `n` quintas justas de distancia (negativo = descendente). */
export function fifthsAway(from: Note, n: number): Note {
  let result = from;
  const up = fromQuality(5, 'P');
  const down = fromQuality(-5, 'P');
  for (let i = 0; i < Math.abs(n); i++) {
    result = transpose(result, n > 0 ? up : down);
  }
  return result;
}

/** La posición del círculo correspondiente a una tonalidad mayor dada. */
export function positionOfKey(k: Key): CirclePosition | null {
  const targetSig = keySignature(k);
  return circleOfFifths().find((p) => p.signature === targetSig) ?? null;
}

/**
 * Tonalidades vecinas en el círculo (más cercanas armónicamente): la dominante
 * (una quinta arriba), la subdominante (una quinta abajo) y la relativa.
 * Son los destinos de modulación más naturales.
 */
export function neighborKeys(k: Key): { dominant: Key; subdominant: Key; relative: Key } {
  return {
    dominant: key(fifthsAway(k.tonic, 1), k.mode),
    subdominant: key(fifthsAway(k.tonic, -1), k.mode),
    relative: relativeKey(k),
  };
}

/**
 * "Distancia" en el círculo de quintas entre dos tonalidades (0–6).
 * Una medida sencilla de lejanía armónica.
 */
export function circleDistance(a: Key, b: Key): number {
  const diff = Math.abs(keySignature(a) - keySignature(b));
  return Math.min(diff, 12 - diff);
}

/** Texto resumido del círculo, útil para depurar. */
export function circleToString(): string {
  return circleOfFifths()
    .map((p) => `${noteToString(p.major.tonic)} / ${noteToString(p.minor.tonic)}m (${p.signature})`)
    .join('  |  ');
}
