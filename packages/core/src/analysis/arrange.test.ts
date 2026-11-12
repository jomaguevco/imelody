import { describe, expect, it } from 'vitest';
import { accompanimentRhythm, bassLine, chordAccompaniment, fitRange, pickMelody, pianoArrangement, skyline, type TimedNote4 } from './arrange.js';

const bars = Array.from({ length: 4 }, (_, i) => ({ start: i * 2, end: (i + 1) * 2, bar: i % 2 ? 'G' : 'C' }));

describe('arreglos', () => {
  it('la línea de arriba del piano es la melodía y la de abajo, el bajo', () => {
    const notes: TimedNote4[] = [
      [0, 0.5, 48, 1],
      [0, 0.5, 64, 1],
      [0, 0.5, 72, 1],
      [0.5, 1, 50, 1],
      [0.5, 1, 74, 1],
    ];
    expect(skyline(notes).map((n) => n[2])).toEqual([72, 74]);
    expect(skyline(notes, 0, false).map((n) => n[2])).toEqual([48, 50]);
  });

  it('elige la voz si la hay y, si no, el violín antes que el piano', () => {
    const line = (base: number) => Array.from({ length: 20 }, (_, i) => [i * 0.4, i * 0.4 + 0.35, base + (i % 5), 0.8] as TimedNote4);
    expect(pickMelody({ violin: line(76), piano: line(60) })!.from).toBe('violin');
    expect(pickMelody({ vocals: line(64), violin: line(76) })!.from).toBe('vocals');
    expect(pickMelody({ piano: line(60) })!.from).toBe('piano');
    expect(pickMelody({ piano: line(60).slice(0, 3) })).toBeNull();
  });

  it('lleva la melodía a la tesitura del instrumento por octavas', () => {
    const high: [number, number, number][] = [[0, 1, 88], [1, 2, 91], [2, 3, 86]];
    const fitted = fitRange(high, 60, 79);
    expect(fitted.every((n) => n[2] >= 60 && n[2] <= 79)).toBe(true);
    expect(fitted.map((n) => n[2] % 12)).toEqual(high.map((n) => n[2] % 12));
  });

  it('el acompañamiento toca con el ritmo de la armonía de la canción', () => {
    // Piano que ataca en los tiempos 1 y 3 (0 y 1 s de cada compás de 2 s).
    const harmony: TimedNote4[] = bars.flatMap((b) => [[b.start, b.start + 0.4, 48, 1] as TimedNote4, [b.start + 1, b.start + 1.4, 48, 1] as TimedNote4]);
    const rhythm = accompanimentRhythm(bars, harmony);
    expect(rhythm[0]).toEqual([0, 2]);
    const tab = chordAccompaniment('guitar', bars, rhythm, 6);
    expect(tab.map((e) => e.start)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
    // Do mayor en guitarra: Do, Mi y Sol, nada más.
    expect(new Set(tab[0]!.midis.map((m) => m % 12))).toEqual(new Set([0, 4, 7]));
  });

  it('con un acompañamiento arpegiado (cada corchea), la guitarra puntea nota a nota', () => {
    const eighths = [[0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], [0], [0]];
    const tab = chordAccompaniment('guitar', bars, eighths, 6);
    const first = tab.filter((e) => e.start < 4);
    expect(first).toHaveLength(8);
    expect(first.every((e) => e.midis.length === 1)).toBe(true);
    // Empieza por el bajo del acorde (lo más grave de la forma).
    expect(first[0]!.midis[0]).toBe(Math.min(...first.map((e) => e.midis[0]!)));
  });

  it('sin bajo ni armonía grave, el bajo es la raíz de cada acorde', () => {
    const { line, from } = bassLine(bars, {});
    expect(from).toBe('acordes');
    expect(line.map((n) => n[2] % 12)).toEqual([0, 7, 0, 7]);
    expect(line.every((n) => n[2] >= 28 && n[2] < 40)).toBe(true);
  });

  it('piano de acompañamiento: melodía arriba y raíz y quinta abajo', () => {
    const notes = pianoArrangement(bars, [[0, 1, 76]], [[0], [0], [0], [0]]);
    expect(notes.some((n) => n[2] === 76)).toBe(true);
    expect(notes.filter((n) => n[2] < 60).map((n) => n[2])).toEqual([36, 43, 43, 50, 36, 43, 43, 50]);
  });
});
