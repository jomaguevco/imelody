/**
 * Armonía funcional y herramientas de armonización.
 *
 * - Función tonal de un acorde (tónica / subdominante / dominante).
 * - Armonización de notas (qué acordes diatónicos las contienen).
 * - Acordes prestados (intercambio modal) y dominantes secundarias.
 * - Distancia de conducción de voces para encadenar acordes con suavidad.
 */

import { type Note, chroma } from './note.js';
import { type Chord, chord, voicing } from './chord.js';
import { toMidi } from './note.js';
import { type Key, diatonicChords, parallelKey } from './key.js';
import { fifthsAway } from './circle-of-fifths.js';

export type TonalFunction = 'tonic' | 'subdominant' | 'dominant' | 'other';

/** Grados (1-based) que cumplen cada función en el modo mayor y menor. */
const FUNCTION_BY_DEGREE: Record<Mode2, Record<number, TonalFunction>> = {
  major: { 1: 'tonic', 2: 'subdominant', 3: 'tonic', 4: 'subdominant', 5: 'dominant', 6: 'tonic', 7: 'dominant' },
  minor: { 1: 'tonic', 2: 'subdominant', 3: 'tonic', 4: 'subdominant', 5: 'dominant', 6: 'subdominant', 7: 'dominant' },
};
type Mode2 = 'major' | 'minor';

/** Función tonal de un acorde dentro de una tonalidad. */
export function chordFunction(k: Key, c: Chord): TonalFunction {
  const diatonic = diatonicChords(k);
  const degree = diatonic.findIndex((d) => chroma(d.root) === chroma(c.root));
  if (degree === -1) return 'other';
  return FUNCTION_BY_DEGREE[k.mode][degree + 1] ?? 'other';
}

/**
 * Devuelve los acordes diatónicos (tríadas) de la tonalidad que contienen la
 * nota dada. Útil para armonizar una melodía.
 */
export function harmonizeNote(k: Key, n: Note, sevenths = false): Chord[] {
  const c = chroma(n);
  return diatonicChords(k, sevenths).filter((ch) =>
    ch.notes.some((cn) => chroma(cn) === c),
  );
}

/**
 * Armoniza una melodía sencilla eligiendo, para cada nota, el acorde diatónico
 * que la contiene con menor coste de conducción de voces respecto al anterior.
 */
export function harmonizeMelody(k: Key, melody: Note[], sevenths = false): Chord[] {
  const result: Chord[] = [];
  let prev: Chord | null = null;
  for (const n of melody) {
    const options = harmonizeNote(k, n, sevenths);
    if (options.length === 0) {
      if (prev) result.push(prev);
      continue;
    }
    if (!prev) {
      // Preferimos la tónica si está disponible al inicio.
      const tonicOpt = options.find((o) => chordFunction(k, o) === 'tonic');
      prev = tonicOpt ?? options[0]!;
    } else {
      const prevChord: Chord = prev;
      prev = options.reduce((best: Chord, cur: Chord) =>
        voiceLeadingDistance(prevChord, cur) < voiceLeadingDistance(prevChord, best)
          ? cur
          : best,
      );
    }
    result.push(prev);
  }
  return result;
}

/**
 * Acordes prestados habituales por intercambio modal (de la tonalidad
 * paralela). En mayor, típicamente: iv, bVI, bVII, bIII, ii°.
 */
export function borrowedChords(k: Key): Chord[] {
  const parallel = parallelKey(k);
  const own = new Set(diatonicChords(k).map((c) => chroma(c.root) + ':' + c.type));
  return diatonicChords(parallel).filter(
    (c) => !own.has(chroma(c.root) + ':' + c.type),
  );
}

/**
 * Dominantes secundarias: el acorde de dominante (7) que resuelve a cada grado
 * diatónico (salvo el propio I/i y los grados disminuidos no tonicizables).
 * Devuelve pares { target, dominant }.
 */
export function secondaryDominants(k: Key): { target: Chord; dominant: Chord }[] {
  const diatonic = diatonicChords(k);
  const out: { target: Chord; dominant: Chord }[] = [];
  diatonic.forEach((target, i) => {
    if (i === 0) return; // V/I es la dominante natural
    if (target.type === 'diminished') return; // no se tonicizan bien
    // La dominante está una 5ª justa por encima de la raíz del objetivo.
    const domRoot = fifthsAway(target.root, 1);
    out.push({ target, dominant: chord(domRoot, 'dominant7') });
  });
  return out;
}

/**
 * Coste de conducción de voces entre dos acordes: suma de los movimientos
 * mínimos (en semitonos) emparejando cada voz con la más cercana. Menor =
 * transición más suave. Usa voicings cercanos a la octava 4.
 */
export function voiceLeadingDistance(a: Chord, b: Chord): number {
  const va = voicing(a, 4).map(toMidi);
  const vb = voicing(b, 4).map(toMidi);
  let total = 0;
  for (const note of vb) {
    // Distancia mínima por clase de altura a cualquier voz del acorde previo,
    // sin penalizar saltos de octava (0–6 semitonos).
    let best = 6;
    for (const ref of va) {
      const semis = ((note - ref) % 12 + 12) % 12;
      best = Math.min(best, Math.min(semis, 12 - semis));
    }
    total += best;
  }
  return total;
}
