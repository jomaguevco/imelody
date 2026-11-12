import { describe, expect, it } from 'vitest';
import { HAND_SPAN, playablePiano, pulseClock, writtenBars } from './pianoPlayable.js';

describe('playablePiano', () => {
  it('quita notas fantasma y la misma tecla repetida en milisegundos', () => {
    const out = playablePiano([
      [0, 0.5, 60, 0.8],
      [0.02, 0.4, 60, 0.6],
      [1, 1.04, 72, 0.05],
      [2, 2.5, 64, 0.7],
    ]);
    expect(out.map((n) => n[2])).toEqual([60, 64]);
  });

  it('una melodía que baja del Do central sigue en la mano derecha', () => {
    const out = playablePiano([
      [0, 0.4, 67, 0.8],
      [0.5, 0.9, 64, 0.8],
      [1, 1.4, 62, 0.8],
      [1.5, 1.9, 59, 0.8],
      [0, 2, 43, 0.8],
    ]);
    const si = out.find((n) => n[2] === 59)!;
    expect(si[4]).toBe(1);
    expect(out.find((n) => n[2] === 43)![4]).toBe(0);
  });

  it('ninguna mano abre más de una décima ni toca más de cinco notas', () => {
    // Un acorde de 9 notas en 3 octavas, todas a la vez.
    const chord = [36, 40, 43, 48, 52, 55, 60, 64, 67, 72, 76].map((m) => [0, 1, m, 0.8] as [number, number, number, number]);
    const out = playablePiano(chord);
    for (const hand of [0, 1] as const) {
      const ms = out.filter((n) => n[4] === hand).map((n) => n[2]);
      expect(ms.length).toBeLessThanOrEqual(5);
      expect(Math.max(...ms) - Math.min(...ms)).toBeLessThanOrEqual(HAND_SPAN);
    }
    // La de arriba (melodía) y la de abajo (bajo) se conservan.
    expect(out.map((n) => n[2])).toContain(76);
    expect(out.map((n) => n[2])).toContain(36);
  });

  it('un acorde un poco rodado (notas a pocos ms) es un solo ataque', () => {
    const out = playablePiano([
      [1, 2, 60, 0.8],
      [1.012, 2, 64, 0.8],
      [1.025, 2, 67, 0.8],
    ]);
    expect(new Set(out.map((n) => n[0]))).toEqual(new Set([1]));
  });
});

describe('reloj por pulsos y tempo escrito', () => {
  const bars = [0, 1, 2, 3].map((i) => ({ start: i * 2, end: (i + 1) * 2, bar: 'C' }));

  it('sigue cada pulso aunque el tempo cambie dentro del compás', () => {
    // El segundo pulso llega tarde (0,8 s en vez de 0,5): una nota en 0,8 s es el tiempo 2 exacto.
    const beats = [0, 0.8, 1.2, 1.6, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8];
    const clock = pulseClock(bars, beats);
    expect(clock(0.8)).toBeCloseTo(1, 5);
    expect(clock(1.4)).toBeCloseTo(2.5, 5);
  });

  it('un tempo detectado al doble se escribe a la mitad, con la mitad de compases', () => {
    const w = writtenBars(bars, 160);
    expect(w.bpm).toBe(80);
    expect(w.bars).toHaveLength(2);
    expect(writtenBars(bars, 100).factor).toBe(1);
  });
});
