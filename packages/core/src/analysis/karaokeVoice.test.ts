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
  it('corrige el periodo triple aunque la voz vaya algo desafinada respecto a la nota', () => {
    // Voz en 63,3 con la nota en 61 (y 65 cerca): 44 debe volver a ~63, no doblarse a 68.
    expect(foldReading(43.98, 63.32, [61, 65])).toBeCloseTo(63, 0);
  });
});

describe('KaraokeBall · modo ágil', () => {
  const run = (opts: ConstructorParameters<typeof KaraokeBall>[0], voice: (ms: number) => number | null) => {
    const f = new VoiceFollower();
    const b = new KaraokeBall(opts);
    const ys: number[] = [];
    // 0,5 s en la nota 63 y luego la nota 60, a la que se entra deslizándose desde abajo (54 → 60 en 150 ms).
    for (let k = 0; k < 120; k++) {
      const now = k * (1000 / 120);
      const note = now < 500 ? 63 : 60;
      const m = voice(now);
      if (k % 2 === 0) f.feed({ midi: m }, now, note);
      b.update({ nowMs: now, dt: 1 / 120, follow: f, noteMidi: note, restMidi: note, scoring: true, score: (p) => p !== null && Math.abs(p - note) < 1 });
      if (now >= 500) ys.push(b.y!);
    }
    return ys;
  };
  const scoop = (ms: number) => (ms < 500 ? 63 : ms < 650 ? 54 + ((ms - 500) / 150) * 6 : 60);
  it('al entrar en una nota deslizándose no dibuja un valle por debajo', () => {
    const ys = run({ deadzone: 1, squash: 0.25, stiffness: 40, vmax: 110, graceMs: 150, holdOnJump: true }, scoop);
    // Baja de 63 a 60 sin hundirse por debajo de la barra (el valle que dibujaba siguiendo el deslizamiento).
    // Sin la entrada directa (graceMs 0) baja hasta 59,83; con ella no pasa de 60.
    expect(Math.min(...ys)).toBeGreaterThan(59.95);
    expect(Math.abs(ys[ys.length - 1]! - 60)).toBeLessThan(0.1);
  });
  it('desafinando mucho, la bola no se aleja más que el tope', () => {
    const ys = run({ deadzone: 1, squash: 0.6, stiffness: 40, maxOff: 3 }, (ms) => (ms < 500 ? 63 : 75));
    expect(Math.max(...ys.slice(-20))).toBeLessThanOrEqual(63.01);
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
