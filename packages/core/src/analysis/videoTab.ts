/**
 * Notas con su momento (en segundos) → eventos de tablatura (en negras desde el primer compás), para
 * seguirlas en la TAB. Sirve para la TAB leída de la imagen de un vídeo (cuerda y traste exactos) y para lo
 * que transcribe la red (sin cuerda: la elige `fingerTab`).
 */
import type { TabEvent } from '../tab/tab.js';
import { tuningById } from '../tab/tab.js';

export interface TimedTabNote {
  /** Segundos. */
  time: number;
  midi: number;
  /** Cuerda en la TAB del vídeo: 1 = la de arriba (la más aguda). */
  string?: number;
}

/** La TAB del vídeo, tal como la deja tools/tab_from_video.py. */
export interface VideoTabFile {
  found: boolean;
  instrument?: 'ukulele' | 'guitar';
  strings?: number;
  highlight?: boolean;
  aligned?: number;
  notes?: { onset: number; midi: number; string: number; fret: number; bar: number; estimated?: boolean; heard?: boolean }[];
}

/** Afinación de la app para la TAB de un vídeo. */
export const videoTabTuning = (v: VideoTabFile): string => (v.instrument === 'ukulele' ? 'ukulele' : 'guitar');

export function timedNotesToTabEvents(notes: TimedTabNote[], bars: { start: number; end: number }[], beatsPerBar: number, tuningId: string, grid = 0.25): TabEvent[] {
  if (!bars.length || !notes.length) return [];
  const tuning = tuningById(tuningId);
  const n = tuning.strings.length;
  // Posición en negras de un instante, con los compases reales (el tempo puede variar).
  const beatOf = (t: number): number => {
    let b = bars.findIndex((x) => t < x.end);
    if (b < 0) b = bars.length - 1;
    const bar = bars[b]!;
    const len = bar.end - bar.start || 1;
    return b * beatsPerBar + ((t - bar.start) / len) * beatsPerBar;
  };
  // Agrupar lo que cae en la misma casilla (un acorde).
  const groups = new Map<number, TimedTabNote[]>();
  for (const note of notes) {
    if (note.time < bars[0]!.start - 0.5) continue;
    const pos = Math.max(0, Math.round(beatOf(note.time) / grid) * grid);
    const g = groups.get(pos) ?? [];
    if (!g.some((x) => x.midi === note.midi)) g.push(note);
    groups.set(pos, g);
  }
  const starts = [...groups.keys()].sort((a, b) => a - b);
  return starts.map((start, i) => {
    const g = groups.get(start)!;
    const next = starts[i + 1] ?? start + 1;
    const hint = g
      .filter((x) => x.string !== undefined && x.string >= 1 && x.string <= n)
      // La de arriba en la TAB es la última cuerda de la afinación (la más aguda en el papel).
      .map((x) => ({ string: n - x.string!, midi: x.midi }));
    return { start, duration: Math.max(grid, Math.min(2, next - start)), midis: g.map((x) => x.midi).sort((a, b) => a - b), ...(hint.length ? { hint, exact: true } : {}) };
  });
}

/** Los eventos de la TAB del vídeo. */
export function videoTabEvents(v: VideoTabFile, bars: { start: number; end: number }[], beatsPerBar: number): TabEvent[] {
  if (!v.found || !v.notes?.length) return [];
  return timedNotesToTabEvents(
    v.notes.map((x) => ({ time: x.onset, midi: x.midi, string: x.string })),
    bars,
    beatsPerBar,
    videoTabTuning(v),
  );
}
