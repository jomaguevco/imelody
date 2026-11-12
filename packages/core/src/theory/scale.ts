/**
 * Escalas y modos.
 *
 * Cada tipo de escala se define como una secuencia de intervalos desde la
 * tónica. Definirlos por intervalo (no por semitono suelto) garantiza la
 * ortografía correcta de cada grado (una escala de C mayor da E, no F♭).
 */

import { type Interval, fromQuality, transpose } from './interval.js';
import { type Note, chroma, noteToString } from './note.js';

type IvSpec = [number, ReturnType<typeof q>];
function q(quality: Parameters<typeof fromQuality>[1]) {
  return quality;
}

// Helper para declarar fórmulas de escala de forma legible.
function formula(...specs: IvSpec[]): Interval[] {
  return specs.map(([num, quality]) => fromQuality(num, quality));
}

/** Catálogo de fórmulas de escala (intervalos desde la tónica). */
export const SCALE_FORMULAS: Record<string, Interval[]> = {
  // --- Modos de la escala mayor ---
  major: formula([1, 'P'], [2, 'M'], [3, 'M'], [4, 'P'], [5, 'P'], [6, 'M'], [7, 'M']),
  ionian: formula([1, 'P'], [2, 'M'], [3, 'M'], [4, 'P'], [5, 'P'], [6, 'M'], [7, 'M']),
  dorian: formula([1, 'P'], [2, 'M'], [3, 'm'], [4, 'P'], [5, 'P'], [6, 'M'], [7, 'm']),
  phrygian: formula([1, 'P'], [2, 'm'], [3, 'm'], [4, 'P'], [5, 'P'], [6, 'm'], [7, 'm']),
  lydian: formula([1, 'P'], [2, 'M'], [3, 'M'], [4, 'A'], [5, 'P'], [6, 'M'], [7, 'M']),
  mixolydian: formula([1, 'P'], [2, 'M'], [3, 'M'], [4, 'P'], [5, 'P'], [6, 'M'], [7, 'm']),
  aeolian: formula([1, 'P'], [2, 'M'], [3, 'm'], [4, 'P'], [5, 'P'], [6, 'm'], [7, 'm']),
  minor: formula([1, 'P'], [2, 'M'], [3, 'm'], [4, 'P'], [5, 'P'], [6, 'm'], [7, 'm']),
  locrian: formula([1, 'P'], [2, 'm'], [3, 'm'], [4, 'P'], [5, 'd'], [6, 'm'], [7, 'm']),

  // --- Menores alteradas ---
  harmonicMinor: formula([1, 'P'], [2, 'M'], [3, 'm'], [4, 'P'], [5, 'P'], [6, 'm'], [7, 'M']),
  melodicMinor: formula([1, 'P'], [2, 'M'], [3, 'm'], [4, 'P'], [5, 'P'], [6, 'M'], [7, 'M']),
  harmonicMajor: formula([1, 'P'], [2, 'M'], [3, 'M'], [4, 'P'], [5, 'P'], [6, 'm'], [7, 'M']),

  // --- Pentatónicas y blues ---
  majorPentatonic: formula([1, 'P'], [2, 'M'], [3, 'M'], [5, 'P'], [6, 'M']),
  minorPentatonic: formula([1, 'P'], [3, 'm'], [4, 'P'], [5, 'P'], [7, 'm']),
  bluesMinor: formula([1, 'P'], [3, 'm'], [4, 'P'], [5, 'd'], [5, 'P'], [7, 'm']),
  bluesMajor: formula([1, 'P'], [2, 'M'], [3, 'm'], [3, 'M'], [5, 'P'], [6, 'M']),

  // --- Simétricas ---
  wholeTone: formula([1, 'P'], [2, 'M'], [3, 'M'], [4, 'A'], [5, 'A'], [7, 'm']),
  chromatic: [],
  diminishedWH: formula(
    [1, 'P'], [2, 'M'], [3, 'm'], [4, 'P'], [5, 'd'], [6, 'm'], [6, 'M'], [7, 'M'],
  ),
  diminishedHW: formula(
    [1, 'P'], [2, 'm'], [3, 'm'], [3, 'M'], [4, 'A'], [5, 'P'], [6, 'M'], [7, 'm'],
  ),

  // --- Otras útiles ---
  lydianDominant: formula([1, 'P'], [2, 'M'], [3, 'M'], [4, 'A'], [5, 'P'], [6, 'M'], [7, 'm']),
  altered: formula([1, 'P'], [2, 'm'], [3, 'm'], [3, 'M'], [5, 'd'], [6, 'm'], [7, 'm']),
  phrygianDominant: formula([1, 'P'], [2, 'm'], [3, 'M'], [4, 'P'], [5, 'P'], [6, 'm'], [7, 'm']),
  hungarianMinor: formula([1, 'P'], [2, 'M'], [3, 'm'], [4, 'A'], [5, 'P'], [6, 'm'], [7, 'M']),
};

/** Nombres legibles (en español) para mostrar en UI. */
export const SCALE_LABELS: Record<string, string> = {
  major: 'Mayor (jónico)',
  ionian: 'Jónico',
  dorian: 'Dórico',
  phrygian: 'Frigio',
  lydian: 'Lidio',
  mixolydian: 'Mixolidio',
  aeolian: 'Eólico',
  minor: 'Menor natural',
  locrian: 'Locrio',
  harmonicMinor: 'Menor armónica',
  melodicMinor: 'Menor melódica',
  harmonicMajor: 'Mayor armónica',
  majorPentatonic: 'Pentatónica mayor',
  minorPentatonic: 'Pentatónica menor',
  bluesMinor: 'Blues menor',
  bluesMajor: 'Blues mayor',
  wholeTone: 'Tonos enteros',
  chromatic: 'Cromática',
  diminishedWH: 'Disminuida (T-S)',
  diminishedHW: 'Disminuida (S-T)',
  lydianDominant: 'Lidio dominante',
  altered: 'Alterada (súper locrio)',
  phrygianDominant: 'Frigio dominante',
  hungarianMinor: 'Menor húngara',
};

export type ScaleType = keyof typeof SCALE_FORMULAS;

export interface Scale {
  readonly tonic: Note;
  readonly type: string;
  readonly notes: Note[];
  readonly intervals: Interval[];
}

/** Construye una escala a partir de su tónica y tipo. */
export function scale(tonic: Note, type: string): Scale {
  if (type === 'chromatic') {
    return { tonic, type, intervals: [], notes: chromaticFrom(tonic) };
  }
  const intervals = SCALE_FORMULAS[type];
  if (!intervals) throw new Error(`Tipo de escala desconocido: ${type}`);
  const notes = intervals.map((iv) => transpose(tonic, iv));
  return { tonic, type, notes, intervals };
}

function chromaticFrom(tonic: Note): Note[] {
  // Cromática: 12 clases de altura por semitono desde la tónica.
  return Array.from({ length: 12 }, (_, s) =>
    transpose(tonic, { steps: 0, semitones: s }),
  );
}

/** Devuelve las clases de altura (0–11) de la escala. */
export function scaleChromas(s: Scale): number[] {
  return s.notes.map(chroma);
}

/** ¿Pertenece la nota a la escala (por clase de altura)? */
export function scaleContains(s: Scale, n: Note): boolean {
  const c = chroma(n);
  return s.notes.some((sn) => chroma(sn) === c);
}

/** Grado (1-based) de una nota dentro de la escala, o `null` si no pertenece. */
export function scaleDegreeOf(s: Scale, n: Note): number | null {
  const c = chroma(n);
  const idx = s.notes.findIndex((sn) => chroma(sn) === c);
  return idx === -1 ? null : idx + 1;
}

/** Nota en el grado dado (1-based, con envoltura por octavas conceptuales). */
export function scaleNoteAtDegree(s: Scale, degree: number): Note {
  const idx = ((degree - 1) % s.notes.length + s.notes.length) % s.notes.length;
  return s.notes[idx]!;
}

export function scaleToString(s: Scale): string {
  return s.notes.map(noteToString).join(' ');
}

/** Lista los tipos de escala disponibles con su etiqueta. */
export function listScaleTypes(): { type: string; label: string }[] {
  return Object.keys(SCALE_FORMULAS).map((type) => ({
    type,
    label: SCALE_LABELS[type] ?? type,
  }));
}
