/**
 * Modelo de nota y altura (pitch).
 *
 * - `Note`  = clase de altura con ortografía: letra + alteración (sin octava).
 *             Ej.: F♯, G♭, B𝄫. Representa "la nota" abstracta.
 * - `Pitch` = nota concreta con octava (notación científica): F♯4, C-1.
 *
 * Se mantiene siempre la ortografía para que la notación sea correcta.
 */

import {
  LETTERS,
  LETTER_SEMITONES,
  LETTER_INDEX,
  ACCIDENTAL_SYMBOL,
  ACCIDENTAL_ASCII,
  DEFAULT_TUNING_A4,
  MIDI_A4,
  type Letter,
} from './constants.js';

export interface Note {
  readonly letter: Letter;
  /** Alteración en semitonos: -2 doble bemol ... +2 doble sostenido. */
  readonly accidental: number;
}

export interface Pitch extends Note {
  /** Octava en notación científica (C4 = Do central, MIDI 60). */
  readonly octave: number;
}

const NOTE_REGEX = /^([A-Ga-g])(#{1,2}|b{1,2}|x|♯{1,2}|♭{1,2}|𝄪|𝄫)?(-?\d+)?$/;

/** Crea una nota (clase de altura) a partir de letra y alteración. */
export function note(letter: Letter, accidental = 0): Note {
  return { letter, accidental };
}

/** Crea una altura concreta (con octava). */
export function pitch(letter: Letter, accidental: number, octave: number): Pitch {
  return { letter, accidental, octave };
}

/** ¿Es la nota también una altura concreta (tiene octava)? */
export function isPitch(n: Note): n is Pitch {
  return typeof (n as Pitch).octave === 'number';
}

/**
 * Parsea una nota o altura desde texto. Acepta ASCII y símbolos Unicode.
 * Ej.: "C", "F#", "Gb", "Bbb", "C#4", "Eb3", "A♯5".
 * Devuelve `null` si no es válida.
 */
export function parseNote(input: string): Note | null;
export function parseNote(input: string): Pitch | Note | null {
  const m = NOTE_REGEX.exec(input.trim());
  if (!m) return null;
  const letter = m[1]!.toUpperCase() as Letter;
  const acc = parseAccidental(m[2]);
  if (m[3] !== undefined) {
    return { letter, accidental: acc, octave: parseInt(m[3], 10) };
  }
  return { letter, accidental: acc };
}

function parseAccidental(token: string | undefined): number {
  if (!token) return 0;
  switch (token) {
    case '#':
    case '♯':
      return 1;
    case '##':
    case 'x':
    case '♯♯':
    case '𝄪':
      return 2;
    case 'b':
    case '♭':
      return -1;
    case 'bb':
    case '♭♭':
    case '𝄫':
      return -2;
    default:
      return 0;
  }
}

/** Clase de altura 0–11 (C=0). Ignora la octava. */
export function chroma(n: Note): number {
  return (((LETTER_SEMITONES[n.letter] + n.accidental) % 12) + 12) % 12;
}

/** Número MIDI de una altura (C4 = 60). Requiere octava. */
export function toMidi(p: Pitch): number {
  return 12 * (p.octave + 1) + LETTER_SEMITONES[p.letter] + p.accidental;
}

/** Frecuencia en Hz. `tuning` = frecuencia de A4 (por defecto 440). */
export function toFrequency(p: Pitch, tuning = DEFAULT_TUNING_A4): number {
  return tuning * Math.pow(2, (toMidi(p) - MIDI_A4) / 12);
}

/**
 * Construye una altura desde un número MIDI, eligiendo una ortografía.
 * `useFlats` decide la ortografía de las notas alteradas.
 */
export function fromMidi(midi: number, useFlats = false): Pitch {
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  const table = useFlats ? PC_FLAT : PC_SHARP;
  const spelled = table[pc]!;
  // Ajuste de octava para Cb/B# que cruzan el límite no aplica aquí porque
  // la tabla usa ortografías "naturales" sin cruces.
  return { letter: spelled.letter, accidental: spelled.accidental, octave };
}

const PC_SHARP: Note[] = [
  { letter: 'C', accidental: 0 },
  { letter: 'C', accidental: 1 },
  { letter: 'D', accidental: 0 },
  { letter: 'D', accidental: 1 },
  { letter: 'E', accidental: 0 },
  { letter: 'F', accidental: 0 },
  { letter: 'F', accidental: 1 },
  { letter: 'G', accidental: 0 },
  { letter: 'G', accidental: 1 },
  { letter: 'A', accidental: 0 },
  { letter: 'A', accidental: 1 },
  { letter: 'B', accidental: 0 },
];

const PC_FLAT: Note[] = [
  { letter: 'C', accidental: 0 },
  { letter: 'D', accidental: -1 },
  { letter: 'D', accidental: 0 },
  { letter: 'E', accidental: -1 },
  { letter: 'E', accidental: 0 },
  { letter: 'F', accidental: 0 },
  { letter: 'G', accidental: -1 },
  { letter: 'G', accidental: 0 },
  { letter: 'A', accidental: -1 },
  { letter: 'A', accidental: 0 },
  { letter: 'B', accidental: -1 },
  { letter: 'B', accidental: 0 },
];

/** Representación en texto con símbolos Unicode (♯ ♭). */
export function noteToString(n: Note): string {
  const acc = ACCIDENTAL_SYMBOL[n.accidental] ?? altFallback(n.accidental);
  const oct = isPitch(n) ? String(n.octave) : '';
  return `${n.letter}${acc}${oct}`;
}

/** Representación ASCII (#, b) — útil para entrada y APIs. */
export function noteToAscii(n: Note): string {
  const acc = ACCIDENTAL_ASCII[n.accidental] ?? altFallback(n.accidental);
  const oct = isPitch(n) ? String(n.octave) : '';
  return `${n.letter}${acc}${oct}`;
}

function altFallback(accidental: number): string {
  if (accidental > 0) return '#'.repeat(accidental);
  if (accidental < 0) return 'b'.repeat(-accidental);
  return '';
}

/** ¿Dos notas suenan igual (misma clase de altura), aunque se escriban distinto? */
export function isEnharmonic(a: Note, b: Note): boolean {
  return chroma(a) === chroma(b);
}

/** ¿Dos notas son idénticas en letra y alteración (y octava si ambas la tienen)? */
export function isSameNote(a: Note, b: Note): boolean {
  if (a.letter !== b.letter || a.accidental !== b.accidental) return false;
  if (isPitch(a) && isPitch(b)) return a.octave === b.octave;
  return true;
}

/** Índice diatónico de la letra (C=0 ... B=6). */
export function letterIndex(n: Note): number {
  return LETTER_INDEX[n.letter];
}

/** La letra que está `steps` grados por encima (con envoltura). */
export function letterAt(steps: number): Letter {
  return LETTERS[((steps % 7) + 7) % 7]!;
}
