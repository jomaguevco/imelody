/**
 * Casos que encontró la revisión del sistema: cada uno falló alguna vez y no debe volver.
 */
import { describe, expect, it } from 'vitest';
import { chordsFromAudio, trackBeats, type ChromaFrame } from './songChords.js';
import { drumBars } from './drumParts.js';
import { guitarTabEvents, splitGuitarLayers, type GuitarHit } from './guitarParts.js';
import { timedBars } from '../songs/songbook.js';
import { mainProgressions } from '../songs/structure.js';

const triad = (pcs: number[]) => {
  const c = new Array<number>(12).fill(0);
  for (const p of pcs) c[p] = 1;
  return c;
};

describe('acordes de audio: casos límite', () => {
  it('una grabación en silencio no tiene acordes', () => {
    const frames: ChromaFrame[] = Array.from({ length: 80 }, (_, i) => ({ time: i * 0.1, chroma: new Array(12).fill(0), bass: null, rms: 0 }));
    const beats = Array.from({ length: 16 }, (_, i) => i * 0.5);
    const r = chordsFromAudio(frames, beats);
    expect(r.segments).toHaveLength(0);
    expect(r.bars).toHaveLength(0);
  });

  it('G C D C es Sol mayor aunque el Do suene mucho', () => {
    const G = triad([7, 11, 2]);
    const C = triad([0, 4, 7]);
    const D = triad([2, 6, 9]);
    const seq = [G, C, D, C];
    const frames: ChromaFrame[] = [];
    const beats: number[] = [];
    for (let k = 0; k < 8; k++) {
      seq.forEach((ch, j) => {
        const bar = k * 4 + j;
        for (let b = 0; b < 4; b++) beats.push((bar * 4 + b) * 0.5);
        for (let f = 0; f < 20; f++) frames.push({ time: bar * 2 + f * 0.1, chroma: ch, bass: [7, 0, 2, 0][j]!, rms: 0.2 });
      });
    }
    const r = chordsFromAudio(frames, beats);
    expect(r.key?.tonic.letter).toBe('G');
    expect(r.bars.slice(0, 4).map((b) => b.bar)).toEqual(['G', 'C', 'D', 'C']);
  });

  it('el tempo 0 o negativo no cuelga el seguimiento del pulso', () => {
    expect(trackBeats(new Float32Array(100), 0.01, 0, 10).length).toBeGreaterThan(0);
    expect(trackBeats(new Float32Array(100), 0.01, -5, 10).length).toBeGreaterThan(0);
  });

  it('un tempo infinito no da compases con NaN', () => {
    expect(timedBars([{ start: 0, end: 2, symbol: 'C' }], Infinity, 4)).toEqual([]);
  });
});

describe('batería y guitarra: bordes de compás', () => {
  it('cada golpe va a un solo compás, también al final del último', () => {
    const bars = [{ start: 0, end: 2 }, { start: 2, end: 3 }];
    const p = drumBars([{ time: 1.95, voice: 'snare', level: 1 }, { time: 2.9, voice: 'kick', level: 1 }, { time: 3.6, voice: 'hihat', level: 1 }], bars, 4);
    const total = p.reduce((n, x) => n + (x.hits.snare?.length ?? 0) + (x.hits.kick?.length ?? 0), 0);
    expect(total).toBe(2);
    // Lo que suena después del último compás no se amontona en su última semicorchea.
    expect(p.some((x) => x.hits.hihat?.length)).toBe(false);
  });

  it('separar dos guitarras no pierde lo que suena fuera de los compases', () => {
    const bars = Array.from({ length: 10 }, (_, i) => ({ start: 1 + i, end: 2 + i }));
    const hits: GuitarHit[] = [{ time: 0.2, midis: [64], sounding: 1 }, { time: 11.5, midis: [64], sounding: 1 }];
    for (let i = 0; i < 10; i++) {
      hits.push({ time: 1 + i, midis: [40, 47, 52, 55], sounding: 4, spread: 0.01 }, { time: 1.5 + i, midis: [40, 47, 52, 55], sounding: 4, spread: 0.01 });
      hits.push({ time: 1.25 + i, midis: [76], sounding: 5 });
    }
    const { main, lead } = splitGuitarLayers(hits, bars);
    expect(main.length + lead.length).toBe(hits.length);
  });

  it('una tablatura pedida más allá del final no rompe', () => {
    const bars = [{ start: 0, end: 2, bar: 'C' }];
    expect(() => guitarTabEvents([], bars, ['notas'], 4, { fromBar: 0, toBar: 5 })).not.toThrow();
  });
});

describe('búsqueda de progresiones', () => {
  it('es rápida en una canción larga', () => {
    const chords = ['C', 'G', 'Am', 'F', 'Dm', 'Em', 'E7', 'Bb'];
    let s = 7;
    const bars = Array.from({ length: 200 }, () => chords[(s = (s * 31 + 7) % 97) % chords.length]!);
    const t = performance.now();
    mainProgressions(bars);
    expect(performance.now() - t).toBeLessThan(600);
  });
});
