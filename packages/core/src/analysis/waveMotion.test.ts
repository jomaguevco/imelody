import { describe, expect, it } from 'vitest';
import { WaveMotion } from './waveMotion.js';

const FPS = 1 / 120;

describe('WaveMotion (la bola se mueve en onda)', () => {
  it('un salto de nota: llega pronto, sin pasarse y sin dar marcha atrás', () => {
    const m = new WaveMotion();
    m.place(60);
    let t = 0;
    let prev = 60;
    let reached90: number | null = null;
    let max = 60;
    while (t < 1) {
      const y = m.step(65, FPS);
      t += FPS;
      expect(y).toBeGreaterThanOrEqual(prev - 1e-9); // nunca retrocede
      prev = y;
      max = Math.max(max, y);
      if (reached90 === null && y >= 64.5) reached90 = t;
    }
    expect(max).toBeLessThanOrEqual(65 + 1e-6); // sin rebote
    expect(reached90).not.toBeNull();
    expect(reached90!).toBeLessThan(0.2);
  });

  it('lecturas con temblor (cada 20 ms): la bola apenas tiembla y no zigzaguea', () => {
    const m = new WaveMotion();
    m.place(60);
    const ys: number[] = [];
    let reading = 60;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let f = 0; f < 600; f++) {
      if (f % 2 === 0 && f % 4 === 0) reading = 60 + (rnd() - 0.5) * 0.6; // ±0,3 semitonos cada ~33 ms (antes del filtro One Euro)
      ys.push(m.step(reading, FPS));
    }
    const tail = ys.slice(100);
    const spread = Math.max(...tail) - Math.min(...tail);
    expect(spread).toBeLessThan(0.4); // de 0,6 de temblor de entrada
    // Aceleración continua: el cambio de velocidad entre fotogramas es pequeño.
    let maxJerk = 0;
    for (let i = 2; i < ys.length; i++) maxJerk = Math.max(maxJerk, Math.abs(ys[i]! - 2 * ys[i - 1]! + ys[i - 2]!));
    expect(maxJerk).toBeLessThan(0.02);
  });

  it('una lectura lejísimos (un octavazo) no da un latigazo: velocidad con tope', () => {
    const m = new WaveMotion();
    m.place(60);
    let maxStep = 0;
    let prev = 60;
    for (let f = 0; f < 60; f++) {
      const y = m.step(72, FPS);
      maxStep = Math.max(maxStep, Math.abs(y - prev));
      prev = y;
    }
    expect(maxStep).toBeLessThanOrEqual(48 * FPS + 1e-9);
  });

  it('estable con fotogramas lentos (50 ms)', () => {
    const m = new WaveMotion();
    m.place(60);
    for (let f = 0; f < 40; f++) m.step(62, 0.05);
    expect(m.y!).toBeCloseTo(62, 2);
  });
});
