import { describe, expect, it } from 'vitest';
import { MicBleedCanceller } from './micBleedCanceller.js';
import { estimatePitch } from './pitch.js';

const SR = 48000;
const N = 2048;
const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);
const chords = [[48, 55, 64, 67], [45, 57, 60, 64], [41, 53, 60, 69], [43, 55, 62, 71]];
const melody = [76, 72, 74, 79];
function song(t: number): number {
  if (t < 0) return 0;
  const c = Math.floor(t / 0.4) % 4;
  let v = 0;
  for (const m of chords[c]!) for (let h = 1; h <= 6; h++) v += (0.06 / h) * Math.sin(2 * Math.PI * hz(m) * h * t + h);
  for (let h = 1; h <= 6; h++) v += (0.12 / h) * Math.sin(2 * Math.PI * hz(melody[c]!) * h * t + 0.5 * h);
  return v;
}
/** Lo colado: la canción 40 ms tarde, con un eco a 70 ms y «color» (paso alto suave). */
const bleed = (t: number, g: number) => g * (song(t - 0.04) - 0.5 * song(t - 0.0402) + 0.35 * song(t - 0.07));
function voice(t: number, m: number): number {
  const f = hz(m);
  const ph = 2 * Math.PI * f * t + ((f * 0.0173) / 5.5) * Math.sin(2 * Math.PI * 5.5 * t);
  let v = 0;
  for (let h = 1; h <= 8; h++) v += (0.1 / h) * Math.sin(h * ph);
  return v;
}

/** Lecturas que dan `target` (±0,5) con y sin restar la canción, a partir del segundo 2 (ya aprendido). */
function run(mic: (t: number) => number, target: number | null) {
  const c = new MicBleedCanceller();
  let raw = 0;
  let clean = 0;
  let n = 0;
  const drops: number[] = [];
  for (let k = 0; k < 6 / 0.02; k++) {
    const t0 = k * 0.02;
    const ref = new Float32Array(N);
    const m = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      ref[i] = song(t0 + i / SR);
      m[i] = mic(t0 + i / SR);
    }
    c.pushReference(ref);
    const out = c.process(m).samples;
    let pm = 0;
    let po = 0;
    for (let i = 0; i < N; i++) {
      pm = Math.max(pm, Math.abs(m[i]!));
      po = Math.max(po, Math.abs(out[i]!));
    }
    if (t0 < 2) continue;
    n++;
    drops.push(20 * Math.log10(pm / (po + 1e-9)));
    const hit = (x: Float32Array) => {
      const p = estimatePitch(x, SR);
      if (!p || p.clarity < 0.75) return false;
      return target === null ? true : Math.abs(69 + 12 * Math.log2(p.frequency / 440) - target) < 0.5;
    };
    if (hit(m)) raw++;
    if (hit(out)) clean++;
  }
  drops.sort((a, b) => a - b);
  return { raw: raw / n, clean: clean / n, drop: drops[drops.length >> 1]! };
}

describe('MicBleedCanceller (restar la canción que se cuela por los altavoces)', () => {
  it('encuentra tu nota aunque la canción colada suene tan fuerte como tú', () => {
    const r = run((t) => voice(t, 57) + bleed(t, 1), 57);
    // Sintético y duro (acordes quietos con eco dentro de la misma lectura). Con audio real (violín de Bach10 y
    // otra pieza por altavoz + sala) se mide mejor: 11-19 % → 72-86 % (scratchpad bleed/bench.mjs).
    expect(r.raw).toBeLessThan(0.15);
    expect(r.clean).toBeGreaterThan(0.4);
  });
  it('sin tu voz, la canción colada baja más de 25 dB (lo poco que queda lo para el filtro de espectro)', () => {
    const r = run((t) => bleed(t, 1), null);
    expect(r.drop).toBeGreaterThan(25);
  });
  it('sin canción colada (auriculares) casi no toca tu voz (y la app ni siquiera resta: acoplamiento < −35 dB)', () => {
    const r = run((t) => voice(t, 62), 62);
    expect(r.clean).toBeGreaterThan(r.raw - 0.08);
  });
});
