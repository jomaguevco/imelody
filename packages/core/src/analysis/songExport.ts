/**
 * De lo analizado en un vídeo (en segundos) a música escrita (en tiempos y compases): eventos
 * para tablaturas y pistas para un MIDI multipista que se abre en FL Studio con cada instrumento
 * en su pista y las barras de compás en su sitio.
 */
import { DRUM_VOICES, type DrumPattern } from '../song/drums.js';
import { parseChordSymbol } from '../theory/chord.js';
import { chroma } from '../theory/note.js';

export interface TimedBar {
  start: number;
  end: number;
  bar: string;
}

/** Nota transcrita: [inicio s, fin s, midi, intensidad 0–1]. */
export type TimedNote = [number, number, number, number];

/**
 * Segundos → tiempos (negras) contados desde el primer compás. Cada compás mide lo que de verdad
 * dura en la grabación, así que el tempo que se mueve un poco no desplaza las barras.
 */
export function beatClock(bars: TimedBar[], beatsPerBar = 4): (t: number) => number {
  if (!bars.length) return (t) => t * 2;
  const first = bars[0]!;
  const last = bars[bars.length - 1]!;
  const firstLen = first.end - first.start || 1;
  const lastLen = last.end - last.start || 1;
  return (t) => {
    if (t < first.start) return ((t - first.start) / firstLen) * beatsPerBar;
    if (t >= last.end) return bars.length * beatsPerBar + ((t - last.end) / lastLen) * beatsPerBar;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid]!.start <= t) lo = mid;
      else hi = mid - 1;
    }
    const b = bars[lo]!;
    return lo * beatsPerBar + ((t - b.start) / (b.end - b.start || 1)) * beatsPerBar;
  };
}

const q16 = (beat: number) => Math.round(beat * 4) / 4;

export interface BeatNote {
  midi: number;
  /** En negras desde el primer compás. */
  beat: number;
  length: number;
  velocity: number;
}

/** Notas transcritas en tiempos, cuadradas a semicorcheas. */
export function notesToBeats(notes: TimedNote[], bars: TimedBar[], options: { monophonic?: boolean; beatsPerBar?: number } = {}): BeatNote[] {
  const clock = beatClock(bars, options.beatsPerBar ?? 4);
  let out = notes.map((n) => {
    const beat = q16(clock(n[0]));
    return { midi: n[2], beat, length: Math.max(0.25, q16(clock(n[1])) - beat), velocity: Math.round(50 + 70 * Math.min(1, n[3])) };
  });
  if (options.monophonic) {
    // Un bajo toca una nota a la vez: en cada golpe, la más grave.
    const byBeat = new Map<number, BeatNote>();
    for (const n of out) {
      const prev = byBeat.get(n.beat);
      if (!prev || n.midi < prev.midi) byBeat.set(n.beat, n);
    }
    out = [...byBeat.values()].sort((a, b) => a.beat - b.beat);
    for (let i = 0; i + 1 < out.length; i++) out[i]!.length = Math.min(out[i]!.length, out[i + 1]!.beat - out[i]!.beat);
  }
  return out.filter((n) => n.length > 0).sort((a, b) => a.beat - b.beat || a.midi - b.midi);
}

/** Eventos de tablatura (desde el compás `fromBar`), a partir de notas en tiempos. */
export function beatNotesToTabEvents(notes: BeatNote[], fromBar = 0, toBar = Infinity, beatsPerBar = 4): { start: number; duration: number; midis: number[] }[] {
  const from = fromBar * beatsPerBar;
  const to = toBar * beatsPerBar;
  const events: { start: number; duration: number; midis: number[] }[] = [];
  for (const n of notes) {
    if (n.beat < from || n.beat >= to) continue;
    const start = n.beat - from;
    const last = events[events.length - 1];
    if (last && last.start === start) {
      if (!last.midis.includes(n.midi)) last.midis.push(n.midi);
      last.duration = Math.max(last.duration, n.length);
    } else events.push({ start, duration: n.length, midis: [n.midi] });
  }
  for (const e of events) e.midis.sort((a, b) => a - b);
  return events;
}

/** Acordes de los compases como notas (tríada cerrada alrededor del Do central, bajo en la octava 2). */
export function chordTrackNotes(bars: TimedBar[], beatsPerBar = 4): { chords: BeatNote[]; roots: BeatNote[] } {
  const chords: BeatNote[] = [];
  const roots: BeatNote[] = [];
  bars.forEach((b, i) => {
    const syms = b.bar.split(' ').filter(Boolean);
    const each = beatsPerBar / syms.length;
    syms.forEach((sym, k) => {
      const c = parseChordSymbol(sym);
      if (!c) return;
      const beat = i * beatsPerBar + k * each;
      const root = chroma(c.root);
      const tones = c.notes.map((n) => chroma(n));
      // Voces cerradas entre G3 y F#4 para que suenen juntas y sin saltos.
      for (const pc of tones) chords.push({ midi: 55 + ((pc - 7 + 12) % 12), beat, length: each, velocity: 70 });
      roots.push({ midi: 36 + root, beat, length: each, velocity: 85 });
    });
  });
  return { chords, roots };
}

/** Batería compás a compás → notas de percusión GM (canal 10). */
export function drumTrackNotes(patterns: DrumPattern[], beatsPerBar = 4): BeatNote[] {
  const midiOf = Object.fromEntries(DRUM_VOICES.map((v) => [v.id, v.midi]));
  const out: BeatNote[] = [];
  patterns.forEach((p, i) => {
    const stepLen = beatsPerBar / p.steps;
    for (const [voice, steps] of Object.entries(p.hits)) {
      for (const s of steps ?? []) out.push({ midi: midiOf[voice]!, beat: i * beatsPerBar + s * stepLen, length: stepLen, velocity: voice === 'hihat' ? 80 : 105 });
    }
  });
  return out.sort((a, b) => a.beat - b.beat);
}
