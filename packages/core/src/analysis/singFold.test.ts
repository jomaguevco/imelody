import { describe, expect, it } from 'vitest';
import { foldToRefs, octaveRefs } from './singing.js';

describe('octava de la voz junto a la nota', () => {
  const line: [number, number, number][] = [[0, 1, 60], [1, 2, 67], [4, 5, 55]];
  it('una voz una octava abajo (o un armónico arriba) se dibuja en la barra', () => {
    expect(foldToRefs(48.2, octaveRefs(line, 0.5))).toBeCloseTo(60.2);
    expect(foldToRefs(72, octaveRefs(line, 0.5))).toBe(60);
  });
  it('si llegas tarde a la nota siguiente, la anterior también vale (sin saltar de octava)', () => {
    // A 1,1 s suena 67, pero sigues en 60 (una octava abajo): se queda en 60, no en 72.
    expect(foldToRefs(48, octaveRefs(line, 1.1))).toBe(60);
  });
  it('en un silencio se usan las vecinas cercanas; lejos de todo, ninguna', () => {
    expect(octaveRefs(line, 3.6)).toEqual([55]);
    expect(octaveRefs(line, 3.2)).toEqual([67, 55]);
    expect(octaveRefs(line, 2.5)).toEqual([67]);
    expect(octaveRefs([[0, 1, 60], [9, 10, 62]], 4)).toEqual([]);
  });
});