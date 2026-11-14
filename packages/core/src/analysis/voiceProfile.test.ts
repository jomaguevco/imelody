import { describe, expect, it } from 'vitest';
import { type VoiceTestFrame, analyzeVoiceTest, voiceSettings } from './voiceProfile.js';

/** Una prueba simulada (50 lecturas por segundo): ruido, «aaa» con temblor `wob` y sirena de `lo` a `hi`. */
function test(noise: number, voice: number, wob: number, lo = 52, hi = 70): VoiceTestFrame[] {
  const out: VoiceTestFrame[] = [];
  for (let t = 0; t < 10; t += 0.02) {
    if (t < 2.4) out.push({ t, db: noise + Math.sin(t * 7), midi: null });
    else if (t < 6.1) out.push({ t, db: voice + Math.sin(t * 3), midi: 57 + wob * Math.sin(2 * Math.PI * 5.5 * t) });
    else {
      const ph = (t - 6.1) / 3.9;
      out.push({ t, db: voice, midi: lo + (hi - lo) * Math.sin(Math.PI * ph) });
    }
  }
  return out;
}

describe('prueba de voz', () => {
  it('mide ruido, voz, altura y registro', () => {
    const p = analyzeVoiceTest(test(-50, -24, 0.2));
    expect(p.noiseDb).toBeCloseTo(-50, 0);
    expect(p.voiceDb).toBeCloseTo(-24, 0);
    expect(p.holdMidi).toBeCloseTo(57, 0);
    expect(p.low).toBeLessThan(56);
    expect(p.high).toBeGreaterThan(68);
    expect(p.clarity).toBeGreaterThan(0.9);
  });
  it('el umbral queda entre el ruido y la voz (más cerca del ruido)', () => {
    const s = voiceSettings(analyzeVoiceTest(test(-50, -24, 0.2)));
    expect(s.gateDb).toBeGreaterThan(-50);
    expect(s.gateDb).toBeLessThan(-37);
  });
  it('una voz que tiembla más tiene más margen y más suavizado', () => {
    const firme = voiceSettings(analyzeVoiceTest(test(-50, -24, 0.1)));
    const temblorosa = voiceSettings(analyzeVoiceTest(test(-50, -24, 1.0)));
    expect(temblorosa.deadzone).toBeGreaterThan(firme.deadzone + 0.5);
    expect(temblorosa.offsetTau).toBeGreaterThan(firme.offsetTau);
  });
  it('si la prueba no oyó la voz, deja los ajustes de siempre', () => {
    const s = voiceSettings(analyzeVoiceTest(test(-50, -48, 0.2)));
    expect(s).toEqual({ gateDb: null, deadzone: 1, offsetTau: 0.4 });
    expect(voiceSettings(null).gateDb).toBeNull();
  });
});
