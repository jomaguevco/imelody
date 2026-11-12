/**
 * Análisis y construcción por números romanos.
 *
 * Convierte entre cifrado romano (I, ii, V7, bVII, V/V...) y acordes concretos
 * dentro de una tonalidad. Soporta tríadas, séptimas, acordes prestados
 * (alteración cromática del grado) y dominantes secundarias (X/Y).
 */

import { type Note, chroma } from './note.js';
import { transpose } from './interval.js';
import { type Chord, chord, CHORD_TYPES } from './chord.js';
import { type Key, key, keyScale } from './key.js';

const ROMAN_TO_DEGREE: Record<string, number> = {
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  VII: 7,
};

const DEGREE_TO_ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

/** Sufijos de cifrado romano → clave de tipo de acorde. */
const SUFFIX_TO_TYPE: [string, string][] = [
  ['maj7', 'major7'],
  ['M7', 'major7'],
  ['m7b5', 'halfDiminished7'],
  ['ø7', 'halfDiminished7'],
  ['ø', 'halfDiminished7'],
  ['dim7', 'diminished7'],
  ['°7', 'diminished7'],
  ['o7', 'diminished7'],
  ['m7', 'minor7'],
  ['7', 'dominant7'],
  ['6', 'major6'],
  ['sus4', 'sus4'],
  ['sus2', 'sus2'],
  ['dim', 'diminished'],
  ['°', 'diminished'],
  ['o', 'diminished'],
  ['aug', 'augmented'],
  ['+', 'augmented'],
];

/**
 * Construye un acorde a partir de un cifrado romano dentro de una tonalidad.
 * Ej.: chordFromRoman(C major, "V7") = G7; ("bVII") = Bb; ("V/V") = D7-ish.
 */
export function chordFromRoman(k: Key, roman: string): Chord | null {
  const text = roman.trim();

  // Dominante secundaria u objetivo tonicizado: "V/V", "ii/IV"...
  const slash = text.split('/');
  if (slash.length === 2) {
    const targetRoot = degreeRoot(k, slash[1]!.trim());
    if (!targetRoot) return null;
    // La tonalidad objetivo es mayor con tónica en el grado tonicizado.
    const targetKey = key(targetRoot, 'major');
    return chordFromRoman(targetKey, slash[0]!.trim());
  }

  const m = /^(b{1,2}|#{1,2}|♭{1,2}|♯{1,2})?([ivIV]+)(.*)$/.exec(text);
  if (!m) return null;

  const accidental = parseAccidentalPrefix(m[1]);
  const romanCore = m[2]!;
  const suffix = (m[3] ?? '').trim();

  const upper = romanCore.toUpperCase();
  const degree = ROMAN_TO_DEGREE[upper];
  if (!degree) return null;

  const isLower = romanCore === romanCore.toLowerCase();

  // Raíz: grado diatónico desplazado cromáticamente por la alteración.
  let root = scaleDegreeRoot(k, degree);
  if (accidental !== 0) {
    root = transpose(root, { steps: 0, semitones: accidental });
  }

  const type = resolveType(suffix, isLower);
  return chord(root, type);
}

function resolveType(suffix: string, isLower: boolean): string {
  // En minúscula el grado es menor: «ii7» es Dm7 (no D7), «vi6» es Am6, «i(maj7)» es Cm(maj7). Antes las
  // séptimas en minúscula salían dominantes y el ii–V–I de jazz sonaba D7–G7–Cmaj7.
  if (isLower) {
    const minorSuffix: Record<string, string> = { '7': 'minor7', '6': 'minor6', '9': 'minor9', maj7: 'minorMajor7', '(maj7)': 'minorMajor7', M7: 'minorMajor7' };
    if (minorSuffix[suffix]) return minorSuffix[suffix]!;
  }
  if (suffix) {
    const more: Record<string, string> = { '9': 'dominant9', maj9: 'major9', add9: 'add9', '11': 'dominant11', '13': 'dominant13', '7+': 'augmented7', '5': 'power' };
    if (more[suffix]) return more[suffix]!;
    const found = SUFFIX_TO_TYPE.find(([s]) => s === suffix);
    if (found) return found[1];
  }
  return isLower ? 'minor' : 'major';
}

/**
 * Raíz de un grado, siempre sobre la escala MAYOR de la tónica (la convención del cifrado romano): en
 * La menor, «bVI» es Fa y «bVII» es Sol. Antes se contaba sobre la menor natural, que ya está bajada, y la
 * cadencia andaluza (i–bVII–bVI–V) salía Am–Gb–Fb–E.
 */
function scaleDegreeRoot(k: Key, degree: number): Note {
  const notes = keyScale(k.mode === 'major' ? k : key(k.tonic, 'major')).notes;
  return notes[(degree - 1) % notes.length]!;
}

/** Raíz del grado indicado por un romano simple (sin sufijo de calidad). */
function degreeRoot(k: Key, roman: string): Note | null {
  const m = /^(b{1,2}|#{1,2}|♭{1,2}|♯{1,2})?([ivIV]+)/.exec(roman);
  if (!m) return null;
  const degree = ROMAN_TO_DEGREE[m[2]!.toUpperCase()];
  if (!degree) return null;
  let root = scaleDegreeRoot(k, degree);
  const acc = parseAccidentalPrefix(m[1]);
  if (acc !== 0) root = transpose(root, { steps: 0, semitones: acc });
  return root;
}

function parseAccidentalPrefix(token: string | undefined): number {
  if (!token) return 0;
  if (/^b+$|^♭+$/.test(token)) return -token.length;
  if (/^#+$|^♯+$/.test(token)) return token.length;
  return 0;
}

/**
 * Devuelve el cifrado romano de un acorde dentro de una tonalidad.
 * Marca alteraciones cromáticas (bIII, #iv°) y el tipo (7, maj7, °...).
 */
export function romanNumeralOf(k: Key, c: Chord): string {
  // Igual que al construir: los grados se cuentan sobre la escala mayor de la tónica (en menor, bIII, bVI, bVII).
  const scaleNotes = keyScale(k.mode === 'major' ? k : key(k.tonic, 'major')).notes;
  const rootChroma = chroma(c.root);

  // Buscamos el grado diatónico cuya raíz coincide; si no, el grado base
  // más cercano por letra para marcar la alteración.
  let degreeIndex = scaleNotes.findIndex((n) => chroma(n) === rootChroma);
  let accidental = '';

  if (degreeIndex === -1) {
    const byLetter = scaleNotes.findIndex((n) => n.letter === c.root.letter);
    if (byLetter !== -1) {
      degreeIndex = byLetter;
      const diff = chroma(c.root) - chroma(scaleNotes[byLetter]!);
      const norm = ((diff + 6) % 12) - 6; // -5..6
      accidental = norm < 0 ? 'b'.repeat(-norm) : '#'.repeat(norm);
    } else {
      return '?';
    }
  }

  const degree = degreeIndex + 1;
  const def = CHORD_TYPES[c.type];
  const isMinorLike = c.type === 'minor' || c.type.startsWith('minor') || c.type === 'halfDiminished7';
  let numeral = DEGREE_TO_ROMAN[degree - 1]!;
  if (isMinorLike || c.type === 'diminished' || c.type === 'diminished7') {
    numeral = numeral.toLowerCase();
  }

  const suffix = qualitySuffix(c.type);
  return `${accidental}${numeral}${suffix}`;
}

function qualitySuffix(type: string): string {
  switch (type) {
    case 'major':
    case 'minor':
      return '';
    case 'diminished':
      return '°';
    case 'augmented':
      return '+';
    case 'dominant7':
      return '7';
    case 'major7':
      return 'maj7';
    case 'minor7':
      return '7';
    case 'halfDiminished7':
      return 'ø7';
    case 'diminished7':
      return '°7';
    default:
      return CHORD_TYPES[type]?.symbols[0] ?? '';
  }
}

/** Convierte una progresión escrita en romanos a acordes concretos. */
export function progressionFromRomans(k: Key, romans: string[]): Chord[] {
  return romans
    .map((r) => chordFromRoman(k, r))
    .filter((c): c is Chord => c !== null);
}

/** Convierte una secuencia de acordes a su análisis en romanos. */
export function romansFromProgression(k: Key, chords: Chord[]): string[] {
  return chords.map((c) => romanNumeralOf(k, c));
}
