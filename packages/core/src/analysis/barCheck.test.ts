import { describe, expect, it } from 'vitest';
import { addNote, resizeNote, toEditNotes } from './noteEdit.js';
import { suspiciousBars } from './barCheck.js';

const bars = [0, 1, 2].map((i) => ({ start: i * 2, end: (i + 1) * 2, bar: 'C' }));
const cMajor = { tonic: { letter: 'C', accidental: 0 }, mode: 'major' } as const;

describe('compases sospechosos', () => {
  it('un compás con notas del acorde no es sospechoso; uno lleno de notas ajenas, sí', () => {
    const notes: [number, number, number, number][] = [
      [0, 1, 60, 0.8],
      [0, 1, 64, 0.8],
      [1, 2, 67, 0.8],
      // Compás 2: Do#, Fa# y Sol# en Do mayor sobre un acorde de Do.
      [2, 3, 61, 0.8],
      [2.5, 3.5, 66, 0.8],
      [3, 4, 68, 0.8],
    ];
    const s = suspiciousBars(notes, bars, cMajor as never);
    expect(s.map((b) => b.bar)).toEqual([1]);
    expect(s[0]!.why).toContain('fuera de la armonía');
  });

  it('marca los compases con acordes que no caben en dos manos', () => {
    const chord = [36, 40, 43, 48, 52, 55, 60, 64, 67, 72, 76, 79].map((m) => [4, 5, m, 0.8] as [number, number, number, number]);
    const s = suspiciousBars(chord, bars, cMajor as never);
    expect(s.find((b) => b.bar === 2)?.why).toContain('imposibles');
  });
});

describe('corrector en modo piano (acordes)', () => {
  it('añadir una nota no corta las otras teclas que suenan', () => {
    const list = toEditNotes([[0, 1, 60, 0.8]]);
    const r = addNote(list, 0.5, 0.5, 64, { poly: true })!;
    expect(r.notes.find((n) => n.midi === 60)!.end).toBe(1);
    // Sin el modo piano (violín), la nueva corta la que sonaba.
    const mono = addNote(list, 0.5, 0.5, 64)!;
    expect(mono.notes.find((n) => n.midi === 60)!.end).toBe(0.5);
  });

  it('alargar una nota solo se frena con la misma tecla', () => {
    const list = toEditNotes(
      [
      [0, 0.5, 60, 0.8],
      [0.4, 1, 64, 0.8],
      [2, 3, 60, 0.8],
      ],
      [],
      { poly: true },
    );
    const id = list.find((n) => n.midi === 60 && n.start === 0)!.id;
    const longer = resizeNote(list, id, 1, { poly: true });
    expect(longer.find((n) => n.id === id)!.end).toBe(1.5);
  });
});
