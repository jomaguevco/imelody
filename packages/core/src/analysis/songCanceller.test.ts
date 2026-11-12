import { describe, expect, it } from 'vitest';
import { estimatePitch } from './pitch.js';
import { SongCanceller } from './songCanceller.js';

const SR = 16000;
/** «Canción»: ruido con ritmo (más difícil de quitar que un tono puro). */
function song(n: number, seed = 1): Float32Array {
  let x = seed;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const env = 0.5 + 0.5 * Math.sin((2 * Math.PI * i) / (SR * 0.5));
    out[i] = ((x / 2147483648) * 2 - 1) * 0.4 * env;
  }
  return out;
}
const voice = (n: number, hz: number) => Float32Array.from({ length: n }, (_, i) => 0.15 * Math.sin((2 * Math.PI * hz * i) / SR));

describe('SongCanceller', () => {
  it('encuentra el retraso y la ganancia y deja solo la voz del amigo', () => {
    const n = SR * 4;
    const ref = song(n);
    const v = voice(n, 330);
    const delay = Math.round(SR * 0.06);
    // Lo que se captura del PC: la canción retrasada 60 ms a 0,7 de volumen, más la voz.
    const cap = Float32Array.from({ length: n }, (_, i) => 0.7 * (ref[i - delay] ?? 0) + v[i]!);
    const c = new SongCanceller(SR);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i += 1024) out.set(c.process(cap.subarray(i, i + 1024), ref.subarray(i, i + 1024)), i);
    expect(Math.abs(c.delay - delay)).toBeLessThanOrEqual(c['down'] as number);
    expect(c.gain).toBeCloseTo(0.7, 1);
    // Al final, casi solo queda la voz: la canción baja más de 20 dB y se reconoce la altura (Mi4 = 330 Hz).
    const tail = out.subarray(n - 2048);
    const songLeft = Float32Array.from(tail, (x, i) => x - v[n - 2048 + i]!);
    const db = (a: Float32Array) => 10 * Math.log10(a.reduce((s, x) => s + x * x, 0) / a.length + 1e-12);
    const songIn = Float32Array.from({ length: 2048 }, (_, i) => 0.7 * (ref[n - 2048 + i - delay] ?? 0));
    expect(db(songIn) - db(songLeft)).toBeGreaterThan(20);
    const p = estimatePitch(tail, SR);
    expect(p).not.toBeNull();
    expect(Math.abs(p!.frequency - 330)).toBeLessThan(10);
  });

  it('con la canción en pausa no resta nada', () => {
    const c = new SongCanceller(SR);
    const v = voice(SR * 2, 220);
    const out = c.process(v, new Float32Array(v.length));
    expect(Array.from(out.subarray(0, 50))).toEqual(Array.from(v.subarray(0, 50)));
  });
});
