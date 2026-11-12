/**
 * Tomas con ritmo y práctica guiada: la parte musical, sin audio ni interfaz.
 */

import { type Chord, chordSymbol } from '../theory/chord.js';
import { chroma } from '../theory/note.js';
import { type NoteFit, checkAgainstChord, type ChordCheck } from './listen.js';

/* ------------------------------------------------------------------ *
 *  Tomas
 * ------------------------------------------------------------------ */

export interface TakeChord {
  chord: Chord;
  /** Notas (MIDI) que sonaron: permiten deducir la posición en el mástil. */
  played: number[];
  /** Inicio en pulsos desde el comienzo de la toma. */
  beat: number;
  /** Duración en pulsos. */
  length: number;
}

export interface TakeNote {
  midi: number;
  beat: number;
  length: number;
  fit: NoteFit;
}

export interface Take {
  bpm: number;
  beatsPerBar: number;
  bars: number;
  chords: TakeChord[];
  notes: TakeNote[];
}

/** Rejilla de cuantización en pulsos; 0 deja el tiempo exactamente como se tocó. */
export type QuantizeGrid = 0 | 0.25 | 0.5 | 1;

export const takeBeats = (t: Pick<Take, 'bars' | 'beatsPerBar'>) => t.bars * t.beatsPerBar;

/** Convierte un instante en milisegundos a pulsos desde el inicio de la toma. */
export function msToBeat(ms: number, startMs: number, bpm: number): number {
  return ((ms - startMs) * bpm) / 60000;
}

export function quantizeBeat(beat: number, grid: QuantizeGrid): number {
  return grid > 0 ? Math.round(beat / grid) * grid : beat;
}

/** Cada acorde dura hasta el siguiente. Un acorde repetido es el mismo bloque. */
export function closeChordLengths(chords: TakeChord[], totalBeats: number): TakeChord[] {
  const sorted = [...chords].sort((a, b) => a.beat - b.beat);
  const merged: TakeChord[] = [];
  for (const c of sorted) {
    const last = merged[merged.length - 1];
    if (last && chordSymbol(last.chord) === chordSymbol(c.chord)) continue;
    merged.push({ ...c });
  }
  return merged.map((c, i) => ({
    ...c,
    length: Math.max(0, (merged[i + 1]?.beat ?? totalBeats) - c.beat),
  }));
}

/** Una nota dura hasta la siguiente, con un máximo: la guitarra no sostiene sin fin. */
export function closeNoteLengths(notes: TakeNote[], totalBeats: number, maxBeats = 2): TakeNote[] {
  const sorted = [...notes].sort((a, b) => a.beat - b.beat);
  return sorted.map((n, i) => ({
    ...n,
    length: Math.max(0.05, Math.min(maxBeats, (sorted[i + 1]?.beat ?? totalBeats) - n.beat)),
  }));
}

/** Aplica la rejilla a la toma entera. No modifica la original: se puede cambiar de rejilla. */
export function quantizeTake(take: Take, grid: QuantizeGrid): Take {
  const total = takeBeats(take);
  const clampBeat = (b: number) => Math.max(0, Math.min(total, quantizeBeat(b, grid)));
  return {
    ...take,
    chords: closeChordLengths(take.chords.map((c) => ({ ...c, beat: clampBeat(c.beat) })), total),
    notes: closeNoteLengths(
      dedupeNotes(take.notes.map((n) => ({ ...n, beat: clampBeat(n.beat) }))),
      total,
    ).filter((n) => n.beat < total),
  };
}

/** Dos notas iguales que caen en el mismo punto de la rejilla son una sola. */
function dedupeNotes(notes: TakeNote[]): TakeNote[] {
  const seen = new Set<string>();
  return notes.filter((n) => {
    const k = `${n.midi}:${n.beat}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** El acorde que suena en un pulso concreto, o null si aún no ha empezado ninguno. */
export function chordAtBeat(chords: TakeChord[], beat: number): TakeChord | null {
  let current: TakeChord | null = null;
  for (const c of chords) {
    if (c.beat <= beat + 1e-6) current = c;
    else break;
  }
  return current;
}

/** Reparte una progresión a duración fija: es el fondo sobre el que grabar una melodía. */
export function uniformTakeChords(chords: { chord: Chord; played: number[] }[], beatsEach: number, totalBeats: number): TakeChord[] {
  const out: TakeChord[] = [];
  if (chords.length === 0) return out;
  for (let beat = 0, i = 0; beat < totalBeats; beat += beatsEach, i++) {
    const c = chords[i % chords.length]!;
    out.push({ chord: c.chord, played: c.played, beat, length: Math.min(beatsEach, totalBeats - beat) });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 *  Práctica guiada
 * ------------------------------------------------------------------ */

export interface PracticeFrame {
  /** Acorde que hay que tocar ahora. */
  index: number;
  /** Vueltas completas a la progresión. */
  round: number;
  check: ChordCheck;
  /** El acorde actual lleva sonando bien y falta poco para pasar al siguiente (0–1). */
  holding: number;
  /** Se acaba de pasar al siguiente acorde. */
  advanced: boolean;
  /** Tiempo que costó el último cambio, en ms. */
  lastChangeMs: number | null;
}

export interface TransitionStat {
  from: number;
  to: number;
  label: string;
  count: number;
  averageMs: number;
  bestMs: number;
  lastMs: number;
}

/** Tiempo que debe sonar bien un acorde antes de darlo por conseguido. */
const PRACTICE_HOLD_MS = 300;
/** Al practicar se perdona más: una nota de más floja suele ser un armónico o una cuerda que roza. */
const PRACTICE_EXTRA_MIN_STRENGTH = 0.5;

/**
 * Recorre una progresión acorde a acorde: espera a que el actual suene bien, pasa al
 * siguiente y mide cuánto tarda cada cambio. Los cambios más lentos dicen qué practicar.
 */
export class ProgressionPractice {
  private index = 0;
  private round = 0;
  private correctSince: number | null = null;
  private strummedSinceAdvance = false;
  private lastConfirmAt: number | null = null;
  private lastChangeMs: number | null = null;
  private readonly times = new Map<string, number[]>();

  constructor(private readonly chords: Chord[]) {}

  /** ¿Las notas del acorde ya sonaban en el anterior? Entonces hace falta rasguear de nuevo. */
  private needsNewStrum(): boolean {
    if (this.chords.length < 2 && this.round === 0) return false;
    if (this.lastConfirmAt === null) return false;
    const previous = this.chords[(this.index - 1 + this.chords.length) % this.chords.length]!;
    const had = new Set(previous.notes.map(chroma));
    return this.chords[this.index]!.notes.every((n) => had.has(chroma(n)));
  }

  update(heard: { pc: number; strength: number }[], onset: boolean, timeMs: number): PracticeFrame {
    if (onset) this.strummedSinceAdvance = true;
    const target = this.chords[this.index]!;
    const check = checkAgainstChord(target, heard, PRACTICE_EXTRA_MIN_STRENGTH);
    const ready = check.status === 'correct' && (!this.needsNewStrum() || this.strummedSinceAdvance);

    let advanced = false;
    let holding = 0;
    if (ready) {
      this.correctSince ??= timeMs;
      holding = Math.min(1, (timeMs - this.correctSince) / PRACTICE_HOLD_MS);
      if (timeMs - this.correctSince >= PRACTICE_HOLD_MS) {
        // El cambio termina cuando el acorde empezó a sonar bien, no al confirmarlo.
        if (this.lastConfirmAt !== null) {
          const elapsed = Math.max(0, this.correctSince - this.lastConfirmAt);
          const previousIndex = (this.index - 1 + this.chords.length) % this.chords.length;
          const key = `${previousIndex}:${this.index}`;
          const list = this.times.get(key) ?? [];
          list.push(elapsed);
          this.times.set(key, list);
          this.lastChangeMs = elapsed;
        }
        this.lastConfirmAt = timeMs;
        this.index = (this.index + 1) % this.chords.length;
        if (this.index === 0) this.round += 1;
        this.correctSince = null;
        this.strummedSinceAdvance = false;
        advanced = true;
        holding = 0;
      }
    } else {
      this.correctSince = null;
    }

    return { index: this.index, round: this.round, check, holding, advanced, lastChangeMs: this.lastChangeMs };
  }

  /** Estadísticas por cambio, del más lento al más rápido. */
  stats(): TransitionStat[] {
    const out: TransitionStat[] = [];
    for (const [key, list] of this.times) {
      const [from, to] = key.split(':').map(Number) as [number, number];
      out.push({
        from,
        to,
        label: `${chordSymbol(this.chords[from]!)} → ${chordSymbol(this.chords[to]!)}`,
        count: list.length,
        averageMs: list.reduce((a, b) => a + b, 0) / list.length,
        bestMs: Math.min(...list),
        lastMs: list[list.length - 1]!,
      });
    }
    return out.sort((a, b) => b.averageMs - a.averageMs);
  }
}
