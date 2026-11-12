import { describe, expect, it } from 'vitest';
import { chordsFromAudio, type ChromaFrame } from './songChords.js';

const TRIADS: Record<string, number[]> = { C: [0, 4, 7], G: [7, 11, 2], Am: [9, 0, 4], F: [5, 9, 0] };

/** Una canción sintética: 4 pulsos por acorde, melodía con notas de paso y ruido. */
function song(progression: string[], loops: number, seed = 1): { frames: ChromaFrame[]; beats: number[] } {
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const beat = 0.5;
  const beats: number[] = [];
  const frames: ChromaFrame[] = [];
  const chords = Array.from({ length: loops }, () => progression).flat();
  chords.forEach((name, ci) => {
    for (let b = 0; b < 4; b++) beats.push((ci * 4 + b) * beat);
    for (let f = 0; f < 20; f++) {
      const chroma = new Array<number>(12).fill(0).map(() => rand() * 0.25);
      for (const pc of TRIADS[name]!) chroma[pc]! += 0.8 + rand() * 0.2;
      // Melodía: una nota cualquiera de la escala, fuerte (como una voz o un solo).
      chroma[[0, 2, 4, 5, 7, 9, 11][Math.floor(rand() * 7)]!]! += 0.9;
      frames.push({ time: ci * 2 + f * 0.1, chroma, bass: rand() < 0.8 ? TRIADS[name]![0]! : null, rms: 0.2 });
    }
  });
  return { frames, beats };
}

describe('acordes de una canción grabada', () => {
  it('con dos pulsos de entrada, los compases no se corren', () => {
    const { frames, beats } = song(['C', 'G', 'Am', 'F'], 3);
    // Dos pulsos de silencio al principio: el compás empieza en el pulso 2.
    const shifted = frames.map((f) => ({ ...f, time: f.time + 1 }));
    const pre = [0, 0.5];
    const r = chordsFromAudio([{ time: 0.2, chroma: new Array(12).fill(0), bass: null, rms: 0 }, ...shifted], [...pre, ...beats.map((b) => b + 1)]);
    expect(r.bars.map((b) => b.bar)).toEqual(Array(3).fill(['C', 'G', 'Am', 'F']).flat());
  });

  it('saca la progresión limpia a pesar de las notas de paso', () => {
    const { frames, beats } = song(['C', 'G', 'Am', 'F'], 4);
    const r = chordsFromAudio(frames, beats);
    expect(r.bars.map((b) => b.bar)).toEqual(Array(4).fill(['C', 'G', 'Am', 'F']).flat());
    expect(r.segments).toHaveLength(16);
  });

  it('encuentra la tonalidad', () => {
    const { frames, beats } = song(['Am', 'F', 'C', 'G'], 4, 7);
    const r = chordsFromAudio(frames, beats);
    expect(['C', 'A']).toContain(r.key!.tonic.letter);
    expect(r.bars[0]!.bar).toBe('Am');
  });
});
