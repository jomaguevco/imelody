/**
 * Constantes fundamentales de teoría musical.
 *
 * Trabajamos con "clases de altura" (pitch classes) 0–11 donde C=0 ... B=11,
 * pero NUNCA reducimos a ese número para nombrar notas: conservamos letra +
 * alteración para respetar la enarmonía (F♯ ≠ G♭ aunque suenen igual).
 */

/** Las 7 letras del sistema diatónico, en orden. */
export const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
export type Letter = (typeof LETTERS)[number];

/** Semitonos de cada letra respecto a C dentro de una octava (C=0). */
export const LETTER_SEMITONES: Record<Letter, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

/** Índice diatónico de cada letra (C=0, D=1, ... B=6). Útil para mover por grados. */
export const LETTER_INDEX: Record<Letter, number> = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
};

/** Símbolos de alteración. Clave = alteración en semitonos. */
export const ACCIDENTAL_SYMBOL: Record<number, string> = {
  [-2]: '𝄫',
  [-1]: '♭',
  [0]: '',
  [1]: '♯',
  [2]: '𝄪',
};

/** Versión ASCII de las alteraciones (para entrada de texto y compatibilidad). */
export const ACCIDENTAL_ASCII: Record<number, string> = {
  [-2]: 'bb',
  [-1]: 'b',
  [0]: '',
  [1]: '#',
  [2]: '##',
};

/** Frecuencia de referencia por defecto para A4 (concierto). Configurable. */
export const DEFAULT_TUNING_A4 = 440;

/** Número MIDI de A4 (La central de afinación). */
export const MIDI_A4 = 69;

/** Número MIDI de C4 (Do central). */
export const MIDI_C4 = 60;
