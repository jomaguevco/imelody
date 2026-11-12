import { describe, expect, it } from 'vitest';
import { OneEuroFilter } from './oneEuro.js';

const DT = 1 / 60;

describe('OneEuroFilter (la bola de la voz)', () => {
  it('quita casi todo el temblor de una nota sostenida', () => {
    const f = new OneEuroFilter();
    let x = 1;
    const out: number[] = [];
    // La nota 69 con un temblor de ±0,4 semitonos que cambia en cada lectura (ruido del detector).
    for (let i = 0; i < 240; i++) {
      x = (x * 1103515245 + 12345) % 2147483648;
      const jitter = ((x / 2147483648) * 2 - 1) * 0.4;
      out.push(f.filter(69 + jitter, DT));
    }
    const tail = out.slice(120);
    const spread = Math.max(...tail) - Math.min(...tail);
    expect(spread).toBeLessThan(0.25);
  });

  it('un cambio de nota de verdad se sigue rápido (sin arrastrarse)', () => {
    const f = new OneEuroFilter();
    for (let i = 0; i < 60; i++) f.filter(60, DT);
    let t = 0;
    let v = 60;
    while (v < 64.5 && t < 2) {
      v = f.filter(65, DT);
      t += DT;
    }
    // Llega al 90 % del salto en menos de un cuarto de segundo.
    expect(t).toBeLessThan(0.25);
  });

  it('el vibrato queda como una onda suave, más pequeña que la original', () => {
    const f = new OneEuroFilter();
    const out: number[] = [];
    for (let i = 0; i < 300; i++) out.push(f.filter(67 + 0.5 * Math.sin(2 * Math.PI * 6 * i * DT), DT));
    const tail = out.slice(120);
    const amp = (Math.max(...tail) - Math.min(...tail)) / 2;
    expect(amp).toBeLessThan(0.5);
    expect(amp).toBeGreaterThan(0.05);
  });
});
