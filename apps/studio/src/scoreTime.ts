/**
 * El reloj de una partitura (18-nov): de negras a segundos respetando los cambios de tempo de cada compás, y lo que
 * necesitan las vistas que se mueven a la par (cascada de piano, tablatura que corre, partitura con cursor).
 * Antes «Escuchar» usaba un solo tempo y compases de 4 negras para todo, y las vistas no cuadraban entre sí.
 */
import { type Score, type ScoreBreakdown, type TabEvent, chordSymbol, defaultTempo, expressiveTempo } from '@imelody/core';

export interface ScoreClock {
  /** Negra (desde el principio) → segundo. */
  secAt(beat: number): number;
  /** Segundo → negra. */
  beatAt(sec: number): number;
  /** Compases en segundos con su acorde (para la cascada y la tablatura). */
  bars: { start: number; end: number; bar: string }[];
  /** Negras por compás «típico» (la tablatura dibuja compases iguales). */
  beatsPerBar: number;
  total: number;
}

export function scoreClock(score: Score, _breakdown: ScoreBreakdown): ScoreClock {
  const ms = score.measures;
  // Respiración de la interpretación (rit., calderones, final): el reloj de las vistas la sigue igual que el sonido.
  const warp = expressiveTempo(score);
  const pts: { beat: number; sec: number }[] = [];
  let written: number | null = null;
  let sec = 0;
  for (const m of ms) {
    if (m.tempo && m.tempo > 10) written = m.tempo;
    // Sin tempo escrito, el de su compás (un 6/4 va por pulsos con puntillo, más rápido que 90 la negra).
    const tempo = written ?? defaultTempo(m.beats, m.beatType);
    const steps = Math.max(1, Math.round(m.length * 8));
    for (let i = 0; i < steps; i++) {
      const b = m.start + (i * m.length) / steps;
      pts.push({ beat: b, sec });
      sec += ((m.length / steps) * (60 / tempo)) / warp(b + m.length / steps / 2);
    }
  }
  const lastM = ms[ms.length - 1];
  pts.push({ beat: lastM ? lastM.start + lastM.length : 0, sec });
  const interp = (key: 'beat' | 'sec', other: 'beat' | 'sec', x: number) => {
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pts[mid]![key] <= x) lo = mid;
      else hi = mid - 1;
    }
    const a = pts[lo]!;
    const b = pts[Math.min(lo + 1, pts.length - 1)]!;
    if (b[key] <= a[key]) return a[other] + (x - a[key]) * (key === 'beat' ? 0.6 : 1 / 0.6);
    return a[other] + ((b[other] - a[other]) * (x - a[key])) / (b[key] - a[key]);
  };
  const secAt = (beat: number) => interp('beat', 'sec', beat);
  const beatAt = (t: number) => interp('sec', 'beat', t);
  // El compás más frecuente manda en el dibujo de la tablatura.
  const counts = new Map<number, number>();
  for (const m of ms) counts.set(m.length, (counts.get(m.length) ?? 0) + 1);
  const beatsPerBar = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 4;
  const chordOf = new Map(_breakdown.chords.map((c) => [c.measure, c.chord ? chordSymbol(c.chord) : '']));
  const bars = ms.map((m) => ({ start: secAt(m.start), end: secAt(m.start + m.length), bar: chordOf.get(m.index) ?? '' }));
  return { secAt, beatAt, bars, beatsPerBar, total: sec };
}

/**
 * Las notas de la tablatura pasadas a «compases iguales» (lo que dibuja FollowTab): cada nota conserva su compás y su
 * lugar dentro de él aunque la obra tenga anacrusa o cambie de compás.
 */
export function uniformEvents(score: Score, events: TabEvent[], beatsPerBar: number): TabEvent[] {
  const ms = score.measures;
  let i = 0;
  return events.map((e) => {
    while (i + 1 < ms.length && ms[i + 1]!.start <= e.start + 1e-6) i++;
    while (i > 0 && ms[i]!.start > e.start + 1e-6) i--;
    const m = ms[i];
    const k = m && m.length > 0 ? beatsPerBar / m.length : 1;
    return { ...e, start: i * beatsPerBar + (e.start - (m?.start ?? 0)) * k, duration: e.duration * k };
  });
}

/** Notas que suenan: las ligadas se unen a la nota que continúan (antes se cortaban). En negras. */
export function soundingNotes(score: Score, parts: number[] | null, staves: number[] | null): { midi: number; start: number; end: number; staff: number; part: number }[] {
  const out: { midi: number; start: number; end: number; staff: number; part: number }[] = [];
  score.parts.forEach((p, pi) => {
    if (parts && !parts.includes(pi)) return;
    const open = new Map<string, (typeof out)[number]>();
    const sorted = [...p.notes].sort((a, b) => a.start - b.start);
    for (const n of sorted) {
      if (n.grace || (staves && !staves.includes(n.staff))) continue;
      const k = `${n.midi}|${n.staff}`;
      const prev = open.get(k);
      if (n.tieStop && prev && Math.abs(prev.end - n.start) < 0.02) {
        prev.end = n.start + n.duration;
        continue;
      }
      const note = { midi: n.midi, start: n.start, end: n.start + Math.max(0.05, n.duration), staff: n.staff, part: pi };
      out.push(note);
      open.set(k, note);
    }
  });
  return out.sort((a, b) => a.start - b.start || a.midi - b.midi);
}
