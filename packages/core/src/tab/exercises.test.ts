import { describe, expect, it } from 'vitest';
import { tabExercises } from './exercises.js';
import { fingerTab, tuningById } from './tab.js';

describe('tablaturas de ejercicio', () => {
  const all = tabExercises();

  it('hay ejercicios para cada instrumento de cuerda', () => {
    for (const inst of ['guitar', 'bass', 'ukulele', 'charango', 'violin'] as const) {
      expect(all.filter((e) => e.instrument === inst).length, inst).toBeGreaterThan(1);
    }
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
  });

  it('todas las notas caben en su instrumento y en posiciones cómodas', () => {
    for (const e of all) {
      const cols = e.fixed ?? fingerTab(e.events, tuningById(e.tuningId));
      expect(cols.every((c) => c.missing.length === 0), e.title).toBe(true);
      const frets = cols.flatMap((c) => c.positions.map((p) => p.fret));
      expect(Math.max(...frets), e.title).toBeLessThanOrEqual(12);
    }
  });

  it('la digitación fija coincide con las notas', () => {
    for (const e of all.filter((x) => x.fixed)) {
      const tuning = tuningById(e.tuningId);
      for (const c of e.fixed!) for (const p of c.positions) expect(tuning.strings[p.string]! + p.fret, e.title).toBe(p.midi);
    }
  });

  it('la escala de Do mayor sube y baja dos octavas, y la araña recorre los trastes 1 a 4', () => {
    const c = all.find((e) => e.id === 'g-c-major')!;
    expect(c.events.map((x) => x.midis[0])).toEqual([48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60, 59, 57, 55, 53, 52, 50, 48]);
    const spider = all.find((e) => e.id === 'g-spider')!;
    expect(spider.fixed!.slice(0, 5).map((x) => [x.positions[0]!.string, x.positions[0]!.fret])).toEqual([[0, 1], [0, 2], [0, 3], [0, 4], [1, 1]]);
  });

  it('el arpegio p-i-m-a usa la forma abierta de Do (x32010)', () => {
    const arp = all.find((e) => e.id === 'g-arp-pop')!;
    const first = arp.fixed!.slice(0, 4).map((c) => [c.positions[0]!.string, c.positions[0]!.fret]);
    // Bajo en la 5.ª cuerda traste 3, luego cuerdas 3.ª, 2.ª (traste 1) y 1.ª al aire.
    expect(first).toEqual([[1, 3], [3, 0], [4, 1], [5, 0]]);
  });
});
