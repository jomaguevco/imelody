/**
 * Arreglos para cualquier instrumento a partir de lo que suena en la canción: si tu instrumento no
 * está en la grabación (una guitarra en un dúo de piano y violín), su partitura o tablatura sale del
 * instrumento más afín que sí suena.
 *
 *  - melodía: de la voz; si no hay, del violín, de «otros», de la guitarra solista o de lo más agudo
 *    del piano (en ese orden), y llevada a la tesitura cómoda del instrumento;
 *  - bajo: de la pista de bajo; si no hay, de lo más grave del piano o la guitarra; si tampoco, la raíz
 *    de cada acorde;
 *  - acompañamiento: los acordes de la canción con el RITMO con que de verdad atacan el piano o la
 *    guitarra en cada compás (no un rasgueo inventado), con las formas de acorde del instrumento.
 *
 * Todo se calcula con las notas de la canción abierta: nada está escrito a mano para una canción.
 */
import { parseChordSymbol } from '../theory/chord.js';
import { chroma, toMidi } from '../theory/note.js';
import { chordHighlight, getStringInstrument } from '../theory/instrument.js';
import { suggestChordShape } from '../theory/chord-shapes.js';
import type { TabEvent } from '../tab/tab.js';
import { vocalLine } from './leadSheet.js';
import { beatClock } from './songExport.js';

export type TimedNote4 = [number, number, number, number];
type Bar = { start: number; end: number; bar: string };

export type ArrangeTarget = 'guitar' | 'bass' | 'ukelele' | 'charango' | 'violin' | 'flute' | 'piano';

/** Tesitura cómoda para la melodía de cada instrumento (MIDI, como suena). */
export const MELODY_RANGE: Record<ArrangeTarget, [number, number]> = {
  guitar: [52, 79],
  bass: [31, 55],
  ukelele: [60, 79],
  charango: [64, 86],
  violin: [55, 88],
  flute: [62, 93],
  piano: [60, 84],
};

/** Qué pistas pueden dar la melodía, de la más afín a la menos. */
export type MelodySourceId = 'vocals' | 'violin' | 'other' | 'guitarLead' | 'piano' | 'guitar';
export const MELODY_SOURCE_LABEL: Record<MelodySourceId, string> = {
  vocals: 'la voz',
  violin: 'el violín',
  other: 'los otros instrumentos (cuerdas, vientos…)',
  guitarLead: 'la guitarra solista',
  piano: 'lo más agudo del piano',
  guitar: 'lo más agudo de la guitarra',
};

/** La línea más aguda de un instrumento polifónico: en cada ataque, la nota de arriba. */
export function skyline(notes: TimedNote4[], minMidi = 0, top = true): [number, number, number][] {
  const list = notes.filter((n) => n[2] >= minMidi && n[1] > n[0]).sort((a, b) => a[0] - b[0]);
  const groups: TimedNote4[][] = [];
  for (const n of list) {
    const g = groups[groups.length - 1];
    if (g && n[0] - g[0]![0] < 0.05) g.push(n);
    else groups.push([n]);
  }
  const line = groups.map((g) => {
    const pick = g.reduce((a, b) => (top ? (b[2] > a[2] ? b : a) : b[2] < a[2] ? b : a));
    return [pick[0], pick[1], pick[2]] as [number, number, number];
  });
  for (let i = 0; i + 1 < line.length; i++) line[i]![1] = Math.min(line[i]![1], line[i + 1]![0]);
  return line.filter((n) => n[1] - n[0] > 0.03);
}

/** La melodía de la canción desde la pista más afín que tenga notas suficientes. */
export function pickMelody(sources: Partial<Record<MelodySourceId, TimedNote4[]>>, minNotes = 16): { line: [number, number, number][]; from: MelodySourceId } | null {
  const order: MelodySourceId[] = ['vocals', 'violin', 'other', 'guitarLead', 'piano', 'guitar'];
  for (const id of order) {
    const notes = sources[id];
    if (!notes || notes.length < minNotes) continue;
    const line = id === 'piano' || id === 'guitar' ? skyline(notes, id === 'piano' ? 55 : 50) : vocalLine(notes);
    if (line.length >= minNotes) return { line, from: id };
  }
  return null;
}

/** Lleva una línea a la tesitura [lo, hi] moviéndola por octavas (las notas sueltas también). */
export function fitRange<T extends [number, number, number]>(line: T[], lo: number, hi: number): T[] {
  if (!line.length) return line;
  const sorted = line.map((n) => n[2]).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const mid = (lo + hi) / 2;
  const shift = Math.round((mid - median) / 12) * 12;
  return line.map((n) => {
    let m = n[2] + shift;
    while (m < lo) m += 12;
    while (m > hi && m - 12 >= lo) m -= 12;
    return [n[0], n[1], m, ...n.slice(3)] as unknown as T;
  });
}

/** La línea del bajo: la pista de bajo, lo más grave de la armonía o la raíz de cada acorde. */
export function bassLine(bars: Bar[], sources: { bass?: TimedNote4[]; harmony?: TimedNote4[] }): { line: [number, number, number][]; from: 'bajo' | 'armonía' | 'acordes' } {
  if (sources.bass && sources.bass.length >= 16) return { line: fitRange(skyline(sources.bass, 0, false), 28, 55), from: 'bajo' };
  const low = (sources.harmony ?? []).filter((n) => n[2] < 60);
  if (low.length >= 16) return { line: fitRange(skyline(low, 0, false), 28, 55), from: 'armonía' };
  const line: [number, number, number][] = [];
  for (const b of bars) {
    const syms = b.bar.split(/\s+/).filter(Boolean);
    syms.forEach((s, k) => {
      const c = parseChordSymbol(s);
      if (!c) return;
      const each = (b.end - b.start) / syms.length;
      line.push([b.start + k * each, b.start + (k + 1) * each, 28 + ((chroma(c.root) - 4 + 12) % 12)]);
    });
  }
  return { line, from: 'acordes' };
}

/**
 * Dónde atacan los acordes en cada compás (en corcheas: 0, 0,5 … 3,5), según la armonía que suena.
 * Un compás sin ataques repite el anterior; sin nada, uno por tiempo.
 */
export function accompanimentRhythm(bars: Bar[], harmony: TimedNote4[], beatsPerBar = 4): number[][] {
  const clock = beatClock(bars, beatsPerBar);
  const per: Set<number>[] = bars.map(() => new Set<number>());
  for (const n of harmony) {
    const b = Math.round(clock(n[0]) * 2) / 2;
    const bar = Math.floor(b / beatsPerBar + 1e-6);
    if (bar >= 0 && bar < bars.length) per[bar]!.add(b - bar * beatsPerBar);
  }
  let last: number[] = Array.from({ length: beatsPerBar }, (_, i) => i);
  return per.map((s) => {
    const list = [...s].filter((x) => x >= 0 && x < beatsPerBar).sort((a, b) => a - b);
    if (list.length) last = list;
    return last;
  });
}

/** El acorde que suena en una posición del compás (dos acordes: cada uno en su mitad). */
function chordAt(bar: Bar, beat: number, beatsPerBar: number): string | null {
  const syms = bar.bar.split(/\s+/).filter(Boolean);
  if (!syms.length) return null;
  return syms.length > 1 && beat >= beatsPerBar / 2 ? syms[1]! : syms[0]!;
}

/**
 * Tablatura de acompañamiento para un instrumento de cuerda: la forma de cada acorde, tocada con el
 * ritmo de la canción. `strings` es el número de cuerdas de la afinación de la tablatura (si no
 * coincide con el instrumento, no se fija la posición de la mano).
 */
export function chordAccompaniment(target: 'guitar' | 'ukelele' | 'charango', bars: Bar[], rhythm: number[][], strings: number, beatsPerBar = 4): TabEvent[] {
  const inst = getStringInstrument(target);
  if (!inst) return [];
  const cache = new Map<string, { midis: number[]; hint?: { string: number; midi: number }[] } | null>();
  const shapeOf = (sym: string) => {
    if (cache.has(sym)) return cache.get(sym)!;
    const c = parseChordSymbol(sym);
    const shape = c ? suggestChordShape(inst, chroma(c.root), c.type, chordHighlight(c)) : null;
    let v: { midis: number[]; hint?: { string: number; midi: number }[] } | null = null;
    if (shape) {
      const played = shape.frets.map((f, i) => (f === null ? null : { string: i, midi: toMidi(inst.strings[i]!) + f })).filter((x): x is { string: number; midi: number } => !!x);
      v = { midis: played.map((p) => p.midi), hint: inst.strings.length === strings ? played : undefined };
    }
    cache.set(sym, v);
    return v;
  };
  const out: TabEvent[] = [];
  bars.forEach((bar, i) => {
    const hits = rhythm[i] ?? [];
    // Muchos ataques por compás (casi cada corchea) es un arpegio: se puntea nota a nota la forma del
    // acorde, como lo haría un guitarrista con un piano arpegiado. Pocos ataques: rasgueo.
    const arpeggio = hits.length >= Math.max(5, beatsPerBar + 1);
    let step = 0;
    let lastSym = '';
    hits.forEach((pos, k) => {
      const sym = chordAt(bar, pos, beatsPerBar);
      const s = sym ? shapeOf(sym) : null;
      if (!s?.midis.length) return;
      const next = hits[k + 1] ?? beatsPerBar;
      const start = i * beatsPerBar + pos;
      const duration = Math.max(0.25, next - pos);
      if (arpeggio) {
        if (sym !== lastSym) step = 0;
        lastSym = sym!;
        // Bajo, y luego subir y bajar por las cuerdas agudas: 0, n-3, n-2, n-1, n-2, n-3, …
        const n = s.midis.length;
        const top = [Math.max(1, n - 3), Math.max(1, n - 2), n - 1, Math.max(1, n - 2)];
        const idx = step === 0 ? 0 : top[(step - 1) % top.length]!;
        step++;
        out.push({ start, duration, midis: [s.midis[idx]!], hint: s.hint ? [s.hint[idx]!] : undefined });
        return;
      }
      // Los golpes en contratiempo, solo las cuerdas agudas (como un rasgueo hacia arriba).
      const up = pos % 1 !== 0;
      const keep = up ? Math.max(2, Math.ceil(s.midis.length / 2)) : s.midis.length;
      out.push({ start, duration, midis: s.midis.slice(-keep), hint: s.hint?.slice(-keep) });
    });
  });
  return out;
}

/** De negras (desde el compás 1) a segundos de la canción, siguiendo sus compases. */
export function beatToSeconds(bars: Bar[], beatsPerBar = 4): (beat: number) => number {
  return (beat) => {
    if (!bars.length) return beat / 2;
    const i = Math.max(0, Math.min(bars.length - 1, Math.floor(beat / beatsPerBar)));
    const b = bars[i]!;
    return b.start + ((beat - i * beatsPerBar) / beatsPerBar) * (b.end - b.start);
  };
}

/**
 * Piano para acompañar la canción cuando no lo hay en la grabación: la melodía en la mano derecha y,
 * en la izquierda, la raíz y la quinta de cada acorde con el ritmo de la canción.
 */
export function pianoArrangement(bars: Bar[], melody: [number, number, number][] | null, rhythm: number[][], beatsPerBar = 4): TimedNote4[] {
  const sec = beatToSeconds(bars, beatsPerBar);
  const out: TimedNote4[] = (melody ? fitRange(melody, 60, 84) : []).map((n) => [n[0], n[1], n[2], 0.8]);
  bars.forEach((bar, i) => {
    const hits = rhythm[i] ?? [0];
    hits.forEach((pos, k) => {
      const sym = chordAt(bar, pos, beatsPerBar);
      const c = sym ? parseChordSymbol(sym) : null;
      if (!c) return;
      const root = 36 + chroma(c.root);
      const s = sec(i * beatsPerBar + pos);
      const e = sec(i * beatsPerBar + (hits[k + 1] ?? beatsPerBar));
      out.push([s, e, root, 0.6], [s, e, root + 7, 0.5]);
    });
  });
  return out.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
}
