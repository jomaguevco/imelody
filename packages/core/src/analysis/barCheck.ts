/**
 * Compases sospechosos de una transcripción de piano: dónde conviene escuchar y corregir primero.
 * No se sabe qué está bien (eso solo lo dice el oído), pero hay pistas fiables de que algo falla:
 *  - notas fuera de la armonía: ni del acorde que se oye en ese compás (del análisis del audio) ni
 *    de la tonalidad. En la música tonal casi todo cae en una de las dos; mucho fuera suele ser un
 *    armónico o una nota de otro instrumento;
 *  - acordes imposibles: el modelo oyó más notas a la vez de las que caben en dos manos (lo que
 *    `playablePiano` tuvo que quitar);
 *  - demasiadas notas: más de las que se tocan en un compás a ese tempo (ruido convertido en notas).
 */
import { parseChordSymbol } from '../theory/chord.js';
import { keyScale, type Key } from '../theory/key.js';
import { chroma } from '../theory/note.js';
import { playablePiano } from './pianoPlayable.js';

type T4 = [number, number, number, number];
type Bar = { start: number; end: number; bar: string };

export interface SuspectBar {
  /** Índice del compás (0 = el primero). */
  bar: number;
  /** De 0 a 1: cuánto conviene revisarlo. */
  score: number;
  why: string;
}

export function suspiciousBars(notes: T4[], bars: Bar[], key: Key | null): SuspectBar[] {
  const scale = new Set(key ? keyScale(key).notes.map(chroma) : []);
  const kept = playablePiano(notes);
  const barOf = (t: number) => {
    let lo = 0;
    let hi = bars.length - 1;
    if (!bars.length || t < bars[0]!.start || t >= bars[hi]!.end) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid]!.start <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const raw = new Array(bars.length).fill(0);
  const playable = new Array(bars.length).fill(0);
  for (const n of notes) {
    const b = barOf(n[0]);
    if (b >= 0) raw[b]++;
  }
  for (const n of kept) {
    const b = barOf(n[0]);
    if (b >= 0) playable[b]++;
  }
  const out: SuspectBar[] = [];
  bars.forEach((bar, i) => {
    const inBar = kept.filter((n) => n[0] >= bar.start && n[0] < bar.end);
    if (!inBar.length) return;
    const chordPcs = new Set<number>();
    for (const sym of bar.bar.split(/\s+/).filter(Boolean)) {
      const c = parseChordSymbol(sym);
      if (c) for (const nn of c.notes) chordPcs.add(chroma(nn));
    }
    let total = 0;
    let outside = 0;
    for (const n of inBar) {
      const w = Math.max(0.05, n[1] - n[0]) * (0.3 + (n[3] ?? 0.5));
      total += w;
      const pc = ((n[2] % 12) + 12) % 12;
      if (!chordPcs.has(pc) && !(scale.size ? scale.has(pc) : true)) outside += w;
    }
    const reasons: string[] = [];
    let score = 0;
    const off = total > 0 ? outside / total : 0;
    if (off > 0.2) {
      reasons.push(`${Math.round(off * 100)} % de notas fuera de la armonía`);
      score += Math.min(1, off * 1.5);
    }
    const dropped = raw[i] - playable[i];
    if (dropped >= 3) {
      reasons.push(`${dropped} notas imposibles de tocar a la vez`);
      score += Math.min(1, dropped / 8);
    }
    const beatSec = (bar.end - bar.start) / 4;
    const perBeat = inBar.length / 4;
    // Más de 8 notas por tiempo, o de 12 por segundo: ni un virtuoso.
    if (perBeat > 8 || inBar.length / Math.max(0.2, beatSec * 4) > 12) {
      reasons.push('demasiadas notas para ese tempo');
      score += 0.6;
    }
    if (reasons.length) out.push({ bar: i, score: Math.min(1, score), why: reasons.join(' · ') });
  });
  return out;
}
