import { describe, expect, it } from 'vitest';
import { KaraokeBall, OctaveShift, VoiceFollower, foldReading, melodyGuide } from './karaokeVoice.js';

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

describe('melodyGuide (la melodía como onda)', () => {
  it('en una nota larga llega a su altura exacta', () => {
    const line = [[0, 2, 60], [2, 4, 67]];
    expect(melodyGuide(line, 1.0, 0.14, 0.36)).toBeCloseTo(60, 3);
    expect(melodyGuide(line, 2.0, 0.14, 0.36)).toBeCloseTo(67, 1); // ya llegó al empezar la nota (va por delante)
  });
  it('notas rápidas y pegadas se funden: sin dientes de sierra', () => {
    // Notas de 0,1 s alternando 60 y 64: la onda queda cerca del centro, sin ir de 60 a 64 cada 0,1 s.
    const line = Array.from({ length: 20 }, (_, i) => [i * 0.1, i * 0.1 + 0.1, i % 2 ? 64 : 60]);
    const ys = Array.from({ length: 50 }, (_, k) => melodyGuide(line, 0.5 + k * 0.02, 0.14, 0.36)!);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.6);
  });
  it('lejos de cualquier nota no inventa nada', () => {
    expect(melodyGuide([[0, 1, 60]], 10, 0.14, 0.36)).toBeNull();
  });
});
describe('KaraokeBall · la bola es tu voz (followVoice)', () => {
  const sing = (voice: number, note: number, opts: ConstructorParameters<typeof KaraokeBall>[0]) => {
    const f = new VoiceFollower();
    const b = new KaraokeBall(opts);
    for (let k = 0; k < 240; k++) {
      const now = k * (1000 / 120);
      if (k % 2 === 0) f.feed({ midi: voice }, now, note);
      b.update({ nowMs: now, dt: 1 / 120, follow: f, noteMidi: note, restMidi: note, scoring: true, score: (p) => p !== null && Math.abs(p - note) < 1 });
    }
    return b.y!;
  };
  const app = { followVoice: true, snap: 0.5, minCutoff: 0.2, stiffness: 16, vmax: 90, softCap: true, firm: 0, holdOnJump: true, deadzone: 1, squash: 0.2, maxOff: 1.5, medianMs: 60 };
  it('si cantas 3 semitonos más agudo, la bola sube 3 semitonos (no se queda pegada a la barra)', () => {
    expect(sing(63, 60, app)).toBeGreaterThan(62.7);
  });
  it('y si cantas más grave, baja', () => {
    expect(sing(56, 60, app)).toBeLessThan(56.3);
  });
  it('cerca de la nota se posa en la barra', () => {
    expect(Math.abs(sing(60.15, 60, app) - 60)).toBeLessThan(0.05);
  });
  it('el modo juego de antes apenas se movía (por eso se cambió)', () => {
    expect(sing(63, 60, { ...app, followVoice: false })).toBeLessThan(61);
  });
});

describe('la voz no salta de octava (OctaveShift)', () => {
  // Lecturas reales del usuario (sesión 12-nov, 17 s): voz grave, una octava por debajo de la canción.
  const voice = [51.86, 51.91, 52.02, 53.42, 53.16, 52.9, 53.3, 52.7, 53.1, 52.95, 53.2, 52.8];
  const notes = [59, 62, 62, 62, 62, 62, 62, 62, 62, 62, 62, 62];
  it('plegando lectura a lectura, la voz salta (el «teletransporte»)', () => {
    // 51,86 con la nota 59 se toma por un error de periodo triple y sube una quinta (58,9); las demás van a 64-65.
    const folded = voice.map((m, i) => foldReading(m, null, [notes[i]!]));
    expect(Math.max(...folded) - Math.min(...folded)).toBeGreaterThan(6);
  });
  it('con la octava aprendida, todas quedan en la misma octava', () => {
    const oct = new OctaveShift(1);
    const out = voice.map((m, i) => {
      oct.feed(m, notes[i]!);
      return foldReading(m + 12 * oct.shift(), null, [notes[i]!]);
    });
    expect(Math.max(...out) - Math.min(...out)).toBeLessThan(2.5);
  });
  it('con la octava aplicada, la corrección no la deshace (margen 9)', () => {
    // Sesión real, 11,2 s: voz 53 (subida a 65 por la octava aprendida) con la nota 57.
    expect(foldReading(65.03, null, [57], 9)).toBeCloseTo(65.03, 2);
    expect(foldReading(65.03, null, [57], 7)).toBeCloseTo(53.03, 2); // con el margen de antes, la deshacía
  });
  it('aprende sola la octava (sin saberla de antes)', () => {
    const oct = new OctaveShift(0);
    for (let i = 0; i < 20; i++) oct.feed(50 + (i % 3), 62);
    expect(oct.shift()).toBe(1);
  });
});
describe('foldReading sin barra o con tu voz ya sonando (sesión real 14-nov)', () => {
  it('sin barra cerca, un error de octava se lleva a lo que venías cantando', () => {
    expect(foldReading(70, 58, [])).toBeCloseTo(58, 5);
  });
  it('sin barra cerca, el periodo triple (octava y quinta) también', () => {
    expect(foldReading(77.02, 58, [])).toBeCloseTo(58, 5);
  });
  it('sin barra, un cambio de nota de verdad pasa', () => {
    expect(foldReading(63, 58, [])).toBe(63);
  });
  it('con barra, no salta de octava sobre la misma nota (56 ↔ 68)', () => {
    expect(foldReading(68, 56, [64])).toBeCloseTo(56, 5);
  });
  it('con barra, si la lectura cae justo en la nota se cree', () => {
    expect(foldReading(64.5, 52, [64])).toBe(64.5);
  });
});
