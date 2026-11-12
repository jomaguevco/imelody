import { describe, expect, it } from 'vitest';
import { KaraokeBall, VoiceFollower, foldReading } from './karaokeVoice.js';

describe('foldReading', () => {
  it('no cambia de octava una lectura cerca de la nota (un deslizamiento al entrar)', () => {
    // Entrando desde abajo hacia un La (57): 52 está a 5 semitonos, es la voz de verdad.
    expect(foldReading(52, null, [57])).toBe(52);
  });
  it('corrige un error de octava', () => {
    expect(foldReading(45, null, [57])).toBeCloseTo(57, 5);
  });
  it('corrige el periodo triple del detector (una octava y una quinta por debajo)', () => {
    // Nota 64; el detector lee 45 (×1/3): con octavas quedaría en 69, una quinta por encima.
    expect(foldReading(44.98, null, [64])).toBeCloseTo(64, 0);
  });
});

describe('KaraokeBall', () => {
  it('se pega a la barra al acertar sin pasarse de largo', () => {
    const f = new VoiceFollower();
    const b = new KaraokeBall();
    let max = -Infinity;
    for (let k = 0; k < 120; k++) {
      const now = k * (1000 / 120);
      if (k % 2 === 0) f.feed({ midi: 60.3 }, now, 60);
      b.update({ nowMs: now, dt: 1 / 120, follow: f, noteMidi: 60, restMidi: 60, scoring: true, score: (p) => p !== null && Math.abs(p - 60) < 1 });
      if (k > 30) max = Math.max(max, b.y!);
    }
    expect(b.hit).toBe(true);
    expect(Math.abs(b.y! - 60)).toBeLessThan(0.15);
    expect(max).toBeLessThan(60.35);
  });
});
