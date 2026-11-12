import { describe, expect, it } from 'vitest';
import type { FrameAnalysis } from './listen.js';
import { MicPianoEar, PianoScorer } from './pianoPractice.js';

const steps = [
  { time: 1, midis: [60, 64, 67] },
  { time: 2, midis: [62] },
  { time: 3, midis: [64] },
];

describe('PianoScorer a tempo', () => {
  it('valora cada acorde por lo puntual de su peor nota', () => {
    const s = new PianoScorer(steps);
    expect(s.pressAt(1.02, 60)).toBeNull();
    expect(s.pressAt(0.99, 64)).toBeNull();
    expect(s.pressAt(1.1, 67)).toEqual({ step: 0, grade: 'genial' });
    expect(s.pressAt(2.01, 62)).toEqual({ step: 1, grade: 'perfecto' });
    expect(s.combo).toBe(2);
  });

  it('un acorde que pasa sin tocarse es fallo y corta la racha', () => {
    const s = new PianoScorer(steps);
    s.pressAt(1, 60);
    s.pressAt(1, 64);
    s.pressAt(1, 67);
    expect(s.advance(2.5)).toEqual([1]);
    expect(s.combo).toBe(0);
    expect(s.result().grades).toMatchObject({ perfecto: 1, fallo: 1 });
  });

  it('una tecla equivocada corta la racha con teclado MIDI, pero no con el micrófono', () => {
    const s = new PianoScorer(steps);
    s.pressAt(1, 60);
    s.pressAt(1, 64);
    s.pressAt(1, 67);
    expect(s.pressAt(2, 70)).toEqual({ wrong: true });
    expect(s.combo).toBe(0);
    const mic = new PianoScorer(steps);
    expect(mic.pressAt(1, 70, true)).toBeNull();
    expect(mic.wrong).toBe(0);
    // Por el micro vale la nota en otra octava.
    expect(mic.pressAt(2, 74, true)).toEqual({ step: 1, grade: 'perfecto' });
  });

  it('esperando: perfecto sin equivocarse, bien si antes hubo una nota de más', () => {
    const s = new PianoScorer(steps);
    expect(s.completeWaiting(0)).toBe('perfecto');
    s.wrongWhileWaiting();
    expect(s.completeWaiting(1)).toBe('bien');
    expect(s.result().wrong).toBe(1);
  });

  it('las estrellas siguen a la calidad', () => {
    const s = new PianoScorer(steps);
    for (let i = 0; i < 3; i++) s.completeWaiting(i);
    expect(s.result().stars).toBe(5);
    expect(s.score).toBeGreaterThan(0);
  });
});

const frame = (notes: [number, number][], extra: Partial<FrameAnalysis> = {}): FrameAnalysis =>
  ({ notes: notes.map(([midi, strength]) => ({ midi, strength, frequency: 0, cents: 0 })), attackRise: 1, attackOffsetMs: 500, newNote: null, ...extra }) as FrameAnalysis;

describe('MicPianoEar', () => {
  it('cuenta una nota al atacarla, no mientras sigue sonando', () => {
    const ear = new MicPianoEar();
    expect(ear.hear(frame([[60, 0.8]]), 0)).toEqual([60]);
    expect(ear.hear(frame([[60, 0.7]]), 40)).toEqual([]);
    expect(ear.hear(frame([[60, 0.6]]), 80)).toEqual([]);
  });

  it('una nota que sigue sonando mientras atacas otra no se vuelve a contar; la misma tecla otra vez, sí', () => {
    const ear = new MicPianoEar();
    ear.hear(frame([[60, 0.8]]), 0);
    // Se ataca el Mi: el Do sigue sonando más flojo.
    expect(ear.hear(frame([[60, 0.5], [64, 0.9]], { attackRise: 3, attackOffsetMs: 20 }), 300 - 100)).toEqual([64]);
    // Se vuelve a pulsar el Do: su fuerza sube de golpe.
    expect(ear.hear(frame([[60, 0.95], [64, 0.6]], { attackRise: 3, attackOffsetMs: 10 }), 450)).toEqual([60]);
  });

  it('repetir una nota sola cuenta otra vez (su fuerza relativa ya era 1)', () => {
    const ear = new MicPianoEar();
    expect(ear.hear(frame([[60, 1]]), 0)).toEqual([60]);
    expect(ear.hear(frame([[60, 1]]), 100)).toEqual([]);
    expect(ear.hear(frame([[60, 1]], { attackRise: 3, attackOffsetMs: 15 }), 400)).toEqual([60]);
  });

  it('cuenta las notas flojas de en medio de un acorde', () => {
    const ear = new MicPianoEar();
    expect(ear.hear(frame([[60, 1], [64, 0.15], [67, 0.4]]), 0).sort()).toEqual([60, 64, 67]);
  });

  it('no se deja engañar por lo que toca la app por los altavoces', () => {
    const ear = new MicPianoEar();
    expect(ear.hear(frame([[48, 0.9], [64, 0.8]]), 0, new Set([48]))).toEqual([64]);
  });
});
