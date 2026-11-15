import { describe, expect, it } from 'vitest';
import { type ScaleStep, buildVoiceFilter, classifyRead, filterReading, judgeStep, learnFromSong } from './voiceCoach.js';

const step = (target: number, reads: (number | null)[]): ScaleStep => ({ target, readings: reads, hop: 0.02 });
const hold = (m: number | null, n: number) => Array.from({ length: n }, () => m);

describe('tutorial de voz', () => {
  it('clasifica los errores del detector', () => {
    expect(classifyRead(57, 57)).toBe('exact');
    expect(classifyRead(45.2, 57)).toBe('octDown');
    expect(classifyRead(38, 57)).toBe('thirdDown');
    expect(classifyRead(52, 57)).toBeNull();
  });
  it('da por alcanzada una nota sostenida 1 s aunque el detector la lea una octava abajo', () => {
    expect(judgeStep(step(60, [...hold(60, 30), ...hold(48, 30)])).reached).toBe(true);
    expect(judgeStep(step(60, [...hold(55, 60)])).reached).toBe(false);
    expect(judgeStep(step(60, hold(60, 30))).reached).toBe(false);
  });
  it('el registro es lo alcanzado', () => {
    const steps = [step(52, hold(52, 60)), step(54, hold(54, 60)), step(56, hold(53, 60)), step(48, hold(48, 60)), step(46, hold(null, 60))];
    const f = buildVoiceFilter(52, steps);
    expect(f.low).toBe(48);
    expect(f.high).toBe(55);
  });
});

describe('filterReading', () => {
  const steps = [step(50, [...hold(50, 50), ...hold(38, 10)]), step(60, hold(60, 60)), step(44, hold(44, 60))];
  const f = buildVoiceFilter(52, steps);
  it('deja tu voz tal cual', () => {
    expect(filterReading(55, f, 54)).toBe(55);
  });
  it('dentro de tu registro no decide la octava (eso lo hace VoiceFold con la voz confirmada)', () => {
    expect(filterReading(43, f, 55)).toBe(43);
  });
  it('por encima de tu registro: se deshace el error del detector que la deja en tu registro', () => {
    expect(filterReading(67, f, 55)).toBe(55);
    expect(filterReading(70, f, 55)).toBe(58);
    const g = buildVoiceFilter(52, [...steps, step(52, [...hold(52, 40), ...hold(64, 20)])]);
    expect(filterReading(67, g, 55)).toBe(55);
  });
  it('un salto de verdad de 7 st pasa', () => {
    expect(filterReading(60, f, 53)).toBe(60);
  });
  it('fuera de tu registro y sin un error que el detector cometa contigo: no es tu voz', () => {
    expect(filterReading(10, f, 52)).toBeNull();
    expect(filterReading(85, f, 52)).toBeNull();
  });
  it('un tutorial que no midió escalones (registro = nota ± 3) no tira tu voz (sesión real 14-nov)', () => {
    const bad = buildVoiceFilter(50, [step(52, hold(null, 60)), step(48, hold(null, 60))]);
    expect(bad.low).toBe(47);
    expect(bad.high).toBe(53);
    // Antes: null (se descartaba el 23-44 % de la voz del usuario, todo por encima de Sol3).
    expect(filterReading(56, bad, 53)).toBe(56);
    expect(filterReading(60, bad, 58)).toBe(60);
    expect(filterReading(42, bad, 44)).toBe(42);
  });
  it('con la canción aprende tu octava y lo que se cuela', () => {
    const frames = [
      ...Array.from({ length: 40 }, (_, i) => ({ t: i * 0.02, midi: 52, db: -12, refDb: -3, note: 64 })),
      ...Array.from({ length: 40 }, (_, i) => ({ t: 1 + i * 0.02, midi: null, db: -30, refDb: -3, note: null })),
    ];
    const g = learnFromSong(f, frames, 'speakers');
    expect(g.songOctave).toBe(-1);
    expect(g.bleed.speakers!.couplingDb).toBe(-27);
    expect(g.bleed.speakers!.voiceOverDb).toBe(-9);
  });
});
