import { describe, expect, it } from 'vitest';
import { estimatePitch } from './pitch.js';
import { SongBleedGate } from './songBleed.js';

const SR = 48000;
const N = 2048;
const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);
/** Un acorde con armónicos (instrumentos), cambia cada 0,4 s; la melodía (voz guía) en `melody`. */
const chords = [[48, 55, 64, 67], [45, 57, 60, 64], [41, 53, 60, 69], [43, 55, 62, 71]];
const melody = [64, 69, 65, 67];
function song(t: number): number {
  const c = ((Math.floor(t / 0.4) % 4) + 4) % 4;
  let v = 0;
  for (const m of chords[c]!) for (let h = 1; h <= 8; h++) v += (0.08 / h) * Math.sin(2 * Math.PI * hz(m) * h * t + h);
  for (let h = 1; h <= 8; h++) v += (0.1 / h) * Math.sin(2 * Math.PI * hz(melody[c]!) * h * t + 0.5 * h);
  return v;
}
/** Lo que se cuela: la canción 15 ms tarde, más baja y con «color» (graves reforzados, agudos apagados). */
let lp = 0;
function bleed(t: number, gain: number): number {
  const s = song(t - 0.015) * gain;
  lp += 0.35 * (s - lp);
  return 0.6 * s + 0.9 * lp;
}
/** Una voz: diente de sierra suave con vibrato. */
function voice(t: number, m: number): number {
  // Vibrato de ±0,3 semitonos a 5,5 Hz (fase integrada: la frecuencia oscila alrededor de la nota).
  const f = hz(m);
  const phase = 2 * Math.PI * f * t + ((f * 0.0173) / 5.5) * Math.sin(2 * Math.PI * 5.5 * t);
  let v = 0;
  for (let h = 1; h <= 10; h++) v += (0.12 / h) * Math.sin(h * phase);
  return v;
}

function run(mic: (t: number) => number, seconds = 3) {
  lp = 0;
  const g = new SongBleedGate();
  let judged = 0;
  let voiced = 0;
  for (let k = 0; k < seconds / 0.02; k++) {
    const t0 = k * 0.02;
    const ref = new Float32Array(N);
    const m = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const t = t0 + i / SR;
      ref[i] = song(t);
      m[i] = mic(t);
    }
    g.pushReference(ref, SR);
    const p = estimatePitch(m, SR);
    if (!p || p.clarity < 0.75) continue;
    judged++;
    if (g.judge(m, SR, p.frequency).voice) voiced++;
  }
  return { judged, voiced: judged ? voiced / judged : 0 };
}

describe('SongBleedGate (voz o canción colada, por espectro)', () => {
  it('la canción colada sola, aunque fuerte y con el color de la sala, no es voz', () => {
    const r = run((t) => bleed(t, 0.5));
    expect(r.judged).toBeGreaterThan(20);
    expect(r.voiced).toBeLessThan(0.1);
  });
  it('tu voz con la canción colándose de fondo sí es voz', () => {
    const r = run((t) => voice(t, 57) + bleed(t, 0.1));
    expect(r.voiced).toBeGreaterThan(0.9);
  });
  it('también si cantas exactamente la misma melodía que suena en la canción', () => {
    const r = run((t) => voice(t, melody[Math.floor(t / 0.4) % 4]!) + bleed(t, 0.1));
    expect(r.voiced).toBeGreaterThan(0.9);
  });
  it('tu voz aunque la música entre casi tan fuerte como ella (altavoces al lado del micro)', () => {
    const r = run((t) => voice(t, 57) + bleed(t, 0.3));
    // Caso extremo: pasa ~la mitad de las lecturas (la bola se sostiene entre ellas).
    expect(r.voiced).toBeGreaterThan(0.4);
  });
  it('sin canción sonando (auriculares, o en silencio), todo lo que oye es voz', () => {
    const g = new SongBleedGate();
    const m = new Float32Array(N).map((_, i) => voice(i / SR, 60));
    g.pushReference(new Float32Array(N), SR);
    expect(g.judge(m, SR, hz(60)).voice).toBe(true);
  });
});
