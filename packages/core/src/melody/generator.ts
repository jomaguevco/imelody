/**
 * Generador y descubridor de melodías.
 *
 * Genera melodías sobre una escala (y opcionalmente una progresión de acordes),
 * favoreciendo notas del acorde en tiempos fuertes y el movimiento por grados
 * conjuntos, con control de registro, densidad rítmica y contorno.
 *
 * Incluye también herramientas de desarrollo de motivos (transposición,
 * inversión, retrogradación, aumentación/disminución rítmica).
 */

import { type Note, type Pitch, chroma, toMidi, fromMidi } from '../theory/note.js';
import { type Scale } from '../theory/scale.js';
import { type Progression } from '../theory/progression.js';
import { createRNG, type RNG } from './random.js';

/** Una nota dentro de una melodía, con posición y duración en pulsos (beats). */
export interface MelodyNote {
  pitch: Pitch;
  /** Inicio en pulsos desde el comienzo. */
  start: number;
  /** Duración en pulsos. */
  duration: number;
}

export interface Melody {
  notes: MelodyNote[];
  beatsPerBar: number;
  bars: number;
  seed: number;
}

export type Contour = 'wave' | 'ascending' | 'descending' | 'arch' | 'random';

export interface MelodyOptions {
  scale: Scale;
  /** Progresión que guía las notas de acorde (opcional). */
  progression?: Progression;
  bars?: number;
  beatsPerBar?: number;
  /** Octava central donde se sitúa la melodía. */
  centerOctave?: number;
  /** Rango de octavas alrededor del centro. */
  range?: number;
  /** 0–1: probabilidad de nota en cada subdivisión (densidad rítmica). */
  density?: number;
  /** 0–1: preferencia por grados conjuntos frente a saltos. */
  stepwiseBias?: number;
  contour?: Contour;
  seed?: number;
}

const SUBDIVISION = 0.5; // corcheas

/**
 * Genera una melodía. Con la misma `seed` y opciones produce siempre el mismo
 * resultado.
 */
export function generateMelody(options: MelodyOptions): Melody {
  const {
    scale,
    progression,
    bars = 4,
    beatsPerBar = 4,
    centerOctave = 4,
    range = 1,
    density = 0.65,
    stepwiseBias = 0.7,
    contour = 'wave',
    seed = 1,
  } = options;

  const rng = createRNG(seed);
  const totalBeats = bars * beatsPerBar;
  const palette = buildPitchPalette(scale, centerOctave, range);
  if (palette.length === 0) {
    return { notes: [], beatsPerBar, bars, seed };
  }

  const notes: MelodyNote[] = [];
  let prevIndex = Math.floor(palette.length / 2);
  let pos = 0;

  while (pos < totalBeats) {
    const isOnset = pos === 0 || rng.chance(density);
    if (!isOnset) {
      pos += SUBDIVISION;
      continue;
    }

    const beatInBar = pos % beatsPerBar;
    const strong = beatInBar === 0 || beatInBar === Math.floor(beatsPerBar / 2);
    const activeChordChromas = chordChromasAt(progression, pos, totalBeats);

    const index = chooseIndex({
      rng,
      palette,
      prevIndex,
      strong,
      stepwiseBias,
      contour,
      progress: pos / totalBeats,
      chordChromas: activeChordChromas,
    });

    const duration = chooseDuration(rng, pos, beatsPerBar, totalBeats);
    notes.push({ pitch: palette[index]!, start: pos, duration });
    prevIndex = index;
    pos += duration;
  }

  return { notes, beatsPerBar, bars, seed };
}

/** Construye el conjunto de alturas disponibles (escala × octavas del rango). */
function buildPitchPalette(scale: Scale, center: number, range: number): Pitch[] {
  const out: Pitch[] = [];
  for (let oct = center - range; oct <= center + range; oct++) {
    for (const n of scale.notes) {
      out.push({ letter: n.letter, accidental: n.accidental, octave: oct });
    }
  }
  return out.sort((a, b) => toMidi(a) - toMidi(b));
}

interface ChooseArgs {
  rng: RNG;
  palette: Pitch[];
  prevIndex: number;
  strong: boolean;
  stepwiseBias: number;
  contour: Contour;
  progress: number;
  chordChromas: number[];
}

function chooseIndex(a: ChooseArgs): number {
  const { rng, palette, prevIndex, strong, stepwiseBias, contour, progress, chordChromas } = a;
  const weights = palette.map((p, i) => {
    const distance = Math.abs(i - prevIndex);
    // Preferencia por cercanía (grados conjuntos).
    let w = distance === 0 ? 0.3 : Math.pow(stepwiseBias, distance);
    // En tiempo fuerte, favorecer notas del acorde activo.
    if (chordChromas.length) {
      const inChord = chordChromas.includes(chroma(p));
      w *= inChord ? (strong ? 4 : 1.5) : strong ? 0.4 : 1;
    }
    // Sesgo de contorno: empuja el registro según la forma deseada.
    w *= contourBias(contour, i, prevIndex, palette.length, progress);
    return w;
  });
  return rng.weighted(weights);
}

function contourBias(
  contour: Contour,
  index: number,
  prevIndex: number,
  size: number,
  progress: number,
): number {
  const dir = index - prevIndex;
  switch (contour) {
    case 'ascending':
      return dir > 0 ? 1.6 : dir < 0 ? 0.6 : 1;
    case 'descending':
      return dir < 0 ? 1.6 : dir > 0 ? 0.6 : 1;
    case 'arch': {
      // Sube en la primera mitad, baja en la segunda.
      const wantUp = progress < 0.5;
      return (wantUp ? dir > 0 : dir < 0) ? 1.6 : 0.7;
    }
    case 'random':
      return 1;
    case 'wave':
    default: {
      // Tiende a volver al centro del registro.
      const center = size / 2;
      const towardCenter = Math.sign(center - prevIndex) === Math.sign(dir);
      return towardCenter ? 1.3 : 1;
    }
  }
}

function chooseDuration(rng: RNG, pos: number, beatsPerBar: number, total: number): number {
  const remaining = total - pos;
  const beatInBar = pos % beatsPerBar;
  // Duraciones candidatas en pulsos: corchea, negra, negra con puntillo, blanca.
  const candidates = [0.5, 1, 1.5, 2].filter((d) => d <= remaining);
  if (candidates.length === 0) return remaining;
  // En tiempo fuerte, favorecer duraciones más largas.
  const strong = beatInBar === 0;
  const weights = candidates.map((d) => (strong ? d : 1 / d));
  return candidates[rng.weighted(weights)]!;
}

/** Clases de altura del acorde activo en una posición de la progresión. */
function chordChromasAt(
  progression: Progression | undefined,
  pos: number,
  totalBeats: number,
): number[] {
  if (!progression || progression.chords.length === 0) return [];
  const perChord = totalBeats / progression.chords.length;
  const idx = Math.min(
    progression.chords.length - 1,
    Math.floor(pos / perChord),
  );
  return progression.chords[idx]!.notes.map(chroma);
}

// --- Desarrollo de motivos -------------------------------------------------

/** Transpone un motivo por un número de semitonos (reescribiendo ortografía). */
export function transposeMotif(motif: MelodyNote[], semitones: number): MelodyNote[] {
  return motif.map((m) => ({
    ...m,
    pitch: fromMidi(toMidi(m.pitch) + semitones),
  }));
}

/** Inversión melódica: refleja los intervalos respecto a la primera nota. */
export function invertMotif(motif: MelodyNote[]): MelodyNote[] {
  if (motif.length === 0) return [];
  const axis = toMidi(motif[0]!.pitch);
  return motif.map((m) => ({
    ...m,
    pitch: fromMidi(2 * axis - toMidi(m.pitch)),
  }));
}

/** Retrogradación: invierte el orden temporal conservando las duraciones. */
export function retrogradeMotif(motif: MelodyNote[]): MelodyNote[] {
  const reversed = [...motif].reverse();
  let start = motif.length ? motif[0]!.start : 0;
  return reversed.map((m) => {
    const note = { ...m, start };
    start += m.duration;
    return note;
  });
}

/** Escala el tiempo del motivo por un factor (2 = aumentación, 0.5 = disminución). */
export function scaleTime(motif: MelodyNote[], factor: number): MelodyNote[] {
  return motif.map((m) => ({
    ...m,
    start: m.start * factor,
    duration: m.duration * factor,
  }));
}
