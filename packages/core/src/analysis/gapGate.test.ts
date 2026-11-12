import { describe, expect, it } from 'vitest';
import { GapGate } from './gapGate.js';

const songDb = (i: number) => -18 + 8 * Math.sin(i / 23) + 3 * Math.sin(i / 5);
/** Frases de 3 s con huecos de 1 s (lecturas cada 20 ms). */
const inGap = (i: number) => i % 200 >= 150;

describe('GapGate (aprende en los huecos)', () => {
  it('la canción colada sola nunca pasa, ni en las frases ni en los huecos', () => {
    const g = new GapGate();
    let passed = 0;
    for (let i = 0; i < 2000; i++) if (g.pass(songDb(i) - 28 + Math.sin(i * 1.7) * 2, songDb(i), inGap(i)) && i > 300) passed++;
    expect(passed / 1700).toBeLessThan(0.03);
  });

  it('una voz cantando las frases (y callada en los huecos) pasa siempre', () => {
    const g = new GapGate();
    let passed = 0;
    let total = 0;
    for (let i = 0; i < 2000; i++) {
      const bleed = songDb(i) - 28;
      const singing = !inGap(i);
      const level = singing ? 10 * Math.log10(10 ** (-14 / 10) + 10 ** (bleed / 10)) : bleed;
      const ok = g.pass(level, songDb(i), inGap(i));
      if (singing && i > 300) {
        total++;
        if (ok) passed++;
      }
    }
    expect(passed / total).toBeGreaterThan(0.97);
  });

  it('alguien que tararea un poco en los huecos no la descoloca', () => {
    const g = new GapGate();
    let passed = 0;
    let total = 0;
    for (let i = 0; i < 2000; i++) {
      const bleed = songDb(i) - 28;
      const hum = inGap(i) && i % 200 > 185; // tararea el último 30 % de cada hueco
      const singing = !inGap(i) || hum;
      const level = singing ? 10 * Math.log10(10 ** (-14 / 10) + 10 ** (bleed / 10)) : bleed;
      const ok = g.pass(level, songDb(i), inGap(i));
      if (!inGap(i) && i > 300) {
        total++;
        if (ok) passed++;
      }
    }
    expect(passed / total).toBeGreaterThan(0.95);
  });
});
