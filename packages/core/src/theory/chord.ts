/**
 * Acordes: construcción desde una fundamental, inversiones, cifrado y
 * reconocimiento de acordes a partir de un conjunto de notas.
 */

import { type Interval, fromQuality, transpose } from './interval.js';
import { type Note, type Pitch, chroma, noteToString, noteToAscii } from './note.js';

interface ChordTypeDef {
  /** Símbolos de cifrado que produce este tipo (el primero es el preferido). */
  symbols: string[];
  /** Intervalos desde la fundamental. */
  intervals: Interval[];
  /** Nombre largo legible. */
  label: string;
}

function ivs(...specs: [number, Parameters<typeof fromQuality>[1]][]): Interval[] {
  return specs.map(([n, q]) => fromQuality(n, q));
}

/** Catálogo de tipos de acorde, indexado por clave interna. */
export const CHORD_TYPES: Record<string, ChordTypeDef> = {
  major: { symbols: ['', 'maj', 'M'], label: 'Mayor', intervals: ivs([1, 'P'], [3, 'M'], [5, 'P']) },
  minor: { symbols: ['m', 'min', '-'], label: 'Menor', intervals: ivs([1, 'P'], [3, 'm'], [5, 'P']) },
  diminished: { symbols: ['°', 'dim', 'o'], label: 'Disminuido', intervals: ivs([1, 'P'], [3, 'm'], [5, 'd']) },
  augmented: { symbols: ['aug', '+'], label: 'Aumentado', intervals: ivs([1, 'P'], [3, 'M'], [5, 'A']) },
  sus2: { symbols: ['sus2'], label: 'Suspendido 2', intervals: ivs([1, 'P'], [2, 'M'], [5, 'P']) },
  sus4: { symbols: ['sus4', 'sus'], label: 'Suspendido 4', intervals: ivs([1, 'P'], [4, 'P'], [5, 'P']) },
  power: { symbols: ['5'], label: 'Quinta (power chord)', intervals: ivs([1, 'P'], [5, 'P']) },

  major7: { symbols: ['maj7', 'M7', '△7'], label: 'Mayor séptima', intervals: ivs([1, 'P'], [3, 'M'], [5, 'P'], [7, 'M']) },
  minor7: { symbols: ['m7', 'min7', '-7'], label: 'Menor séptima', intervals: ivs([1, 'P'], [3, 'm'], [5, 'P'], [7, 'm']) },
  dominant7: { symbols: ['7', 'dom7'], label: 'Séptima dominante', intervals: ivs([1, 'P'], [3, 'M'], [5, 'P'], [7, 'm']) },
  minorMajor7: { symbols: ['mMaj7', 'mM7', 'm△7'], label: 'Menor-mayor séptima', intervals: ivs([1, 'P'], [3, 'm'], [5, 'P'], [7, 'M']) },
  halfDiminished7: { symbols: ['m7b5', 'ø7', 'ø'], label: 'Semidisminuido', intervals: ivs([1, 'P'], [3, 'm'], [5, 'd'], [7, 'm']) },
  diminished7: { symbols: ['dim7', '°7', 'o7'], label: 'Disminuido séptima', intervals: ivs([1, 'P'], [3, 'm'], [5, 'd'], [7, 'd']) },
  augmented7: { symbols: ['aug7', '+7', '7#5'], label: 'Aumentado séptima', intervals: ivs([1, 'P'], [3, 'M'], [5, 'A'], [7, 'm']) },

  major6: { symbols: ['6', 'maj6'], label: 'Sexta mayor', intervals: ivs([1, 'P'], [3, 'M'], [5, 'P'], [6, 'M']) },
  minor6: { symbols: ['m6', 'min6'], label: 'Sexta menor', intervals: ivs([1, 'P'], [3, 'm'], [5, 'P'], [6, 'M']) },

  dominant9: { symbols: ['9'], label: 'Novena dominante', intervals: ivs([1, 'P'], [3, 'M'], [5, 'P'], [7, 'm'], [9, 'M']) },
  major9: { symbols: ['maj9', 'M9'], label: 'Novena mayor', intervals: ivs([1, 'P'], [3, 'M'], [5, 'P'], [7, 'M'], [9, 'M']) },
  minor9: { symbols: ['m9', 'min9'], label: 'Novena menor', intervals: ivs([1, 'P'], [3, 'm'], [5, 'P'], [7, 'm'], [9, 'M']) },
  add9: { symbols: ['add9'], label: 'Add 9', intervals: ivs([1, 'P'], [3, 'M'], [5, 'P'], [9, 'M']) },

  dominant11: { symbols: ['11'], label: 'Oncena', intervals: ivs([1, 'P'], [3, 'M'], [5, 'P'], [7, 'm'], [9, 'M'], [11, 'P']) },
  dominant13: { symbols: ['13'], label: 'Trecena', intervals: ivs([1, 'P'], [3, 'M'], [5, 'P'], [7, 'm'], [9, 'M'], [13, 'M']) },
};

/** Mapa de símbolo → clave de tipo, para parsear cifrado. Más largos primero. */
const SYMBOL_TO_TYPE: [string, string][] = Object.entries(CHORD_TYPES)
  .flatMap(([key, def]) => def.symbols.map((s) => [s, key] as [string, string]))
  .sort((a, b) => b[0].length - a[0].length);

export interface Chord {
  readonly root: Note;
  readonly type: string;
  readonly notes: Note[];
  /** Nota del bajo si hay inversión / acorde slash (ej.: C/E). */
  readonly bass?: Note;
}

/** Construye un acorde desde fundamental y tipo. */
export function chord(root: Note, type: string): Chord {
  const def = CHORD_TYPES[type];
  if (!def) throw new Error(`Tipo de acorde desconocido: ${type}`);
  return { root, type, notes: def.intervals.map((iv) => transpose(root, iv)) };
}

/**
 * Aplica una inversión (0 = fundamental, 1 = primera inversión...).
 * Reordena las notas poniendo la del bajo correspondiente al inicio.
 */
export function invert(c: Chord, inversion: number): Chord {
  const n = c.notes.length;
  const i = ((inversion % n) + n) % n;
  if (i === 0) return { root: c.root, type: c.type, notes: c.notes };
  const reordered = [...c.notes.slice(i), ...c.notes.slice(0, i)];
  return { root: c.root, type: c.type, notes: reordered, bass: reordered[0] };
}

/** Acorde "slash": misma estructura pero con una nota concreta en el bajo. */
export function withBass(c: Chord, bass: Note): Chord {
  return { ...c, bass };
}

/**
 * Cifrado del acorde. Ej.: "Cmaj7", "Dm", "G7", "F#m7b5", "C/E".
 */
export function chordSymbol(c: Chord): string {
  const def = CHORD_TYPES[c.type];
  const sym = def?.symbols[0] ?? '';
  const base = `${noteToAscii(c.root)}${sym}`;
  if (c.bass && chroma(c.bass) !== chroma(c.root)) {
    return `${base}/${noteToAscii(c.bass)}`;
  }
  return base;
}

export function chordToString(c: Chord): string {
  return `${chordSymbol(c)} [${c.notes.map(noteToString).join(' ')}]`;
}

/** Etiqueta larga legible del acorde. */
export function chordLabel(c: Chord): string {
  return `${noteToString(c.root)} ${CHORD_TYPES[c.type]?.label ?? c.type}`;
}

/**
 * Parsea un cifrado de acorde en notación de texto.
 * Ej.: "Cmaj7", "F#m7b5", "Bb13", "G/B".
 */
export function parseChordSymbol(input: string): Chord | null {
  const text = input.trim();
  const slash = text.split('/');
  const m = /^([A-Ga-g])(#{1,2}|b{1,2}|♯{1,2}|♭{1,2})?(.*)$/.exec(slash[0]!);
  if (!m) return null;

  const root = parseRoot(m[1]!, m[2]);
  const quality = (m[3] ?? '').trim();

  let typeKey: string | undefined;
  if (quality === '') {
    typeKey = 'major';
  } else {
    const found = SYMBOL_TO_TYPE.find(([sym]) => sym === quality);
    typeKey = found?.[1];
  }
  if (!typeKey) return null;

  let c = chord(root, typeKey);
  if (slash[1]) {
    const bassNote = parseRoot(slash[1][0]!.toUpperCase(), slash[1].slice(1));
    if (bassNote) c = withBass(c, bassNote);
  }
  return c;
}

function parseRoot(letter: string, accStr: string | undefined): Note {
  let accidental = 0;
  if (accStr) {
    if (/^#+$|^♯+$/.test(accStr)) accidental = accStr.length;
    else if (/^b+$|^♭+$/.test(accStr)) accidental = -accStr.length;
  }
  return { letter: letter.toUpperCase() as Note['letter'], accidental };
}

/**
 * Reconoce el/los acorde(s) que mejor describen un conjunto de notas.
 * Prueba cada nota como posible fundamental y compara conjuntos de clases
 * de altura. Devuelve coincidencias ordenadas por simplicidad.
 */
export function detectChords(notes: Note[]): Chord[] {
  if (notes.length < 2) return [];
  const pcs = uniqueChromas(notes);
  const matches: { chord: Chord; score: number }[] = [];

  for (const candidateRoot of notes) {
    for (const [type, def] of Object.entries(CHORD_TYPES)) {
      const built = def.intervals.map((iv) => transpose(candidateRoot, iv));
      const builtPcs = uniqueChromas(built);
      if (sameSet(builtPcs, pcs)) {
        matches.push({
          chord: { root: candidateRoot, type, notes: built },
          score: def.intervals.length,
        });
      }
    }
  }

  matches.sort((a, b) => a.score - b.score);
  return matches.map((m) => m.chord);
}

function uniqueChromas(notes: Note[]): number[] {
  return [...new Set(notes.map(chroma))].sort((a, b) => a - b);
}

function sameSet(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => x === b[i]);
}

/** Lista los tipos de acorde disponibles. */
export function listChordTypes(): { type: string; label: string; symbol: string }[] {
  return Object.entries(CHORD_TYPES).map(([type, def]) => ({
    type,
    label: def.label,
    symbol: def.symbols[0] ?? '',
  }));
}

/**
 * Voicing concreto del acorde a partir de una octava base, asignando octavas
 * ascendentes para evitar solapamientos. Devuelve alturas (Pitch).
 */
export function voicing(c: Chord, baseOctave = 4): Pitch[] {
  const out: Pitch[] = [];
  let lastMidi = -Infinity;
  for (const n of c.notes) {
    let oct = baseOctave;
    let p: Pitch = { ...n, octave: oct };
    let midi = 12 * (oct + 1) + chroma(n);
    while (midi <= lastMidi) {
      oct += 1;
      p = { ...n, octave: oct };
      midi = 12 * (oct + 1) + chroma(n);
    }
    lastMidi = midi;
    out.push(p);
  }
  return out;
}
