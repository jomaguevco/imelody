import { describe, expect, it } from 'vitest';
import { fingerTab, tuningById } from '../tab/tab.js';
import { timedNotesToTabEvents, videoTabEvents } from './videoTab.js';

const bars = [0, 1, 2, 3].map((k) => ({ start: k * 2, end: k * 2 + 2 })); // 4/4 a 120

describe('TAB del vídeo → eventos', () => {
  it('pone cada nota en su negra y respeta la cuerda que dice el vídeo', () => {
    // Ukelele: «2» en la 1.ª (La → Si4 71) al empezar; «3» en la 2.ª (Mi → Sol4 67) medio compás después.
    const ev = videoTabEvents(
      { found: true, instrument: 'ukulele', notes: [
        { onset: 0.01, midi: 71, string: 1, fret: 2, bar: 0 },
        { onset: 1.0, midi: 67, string: 2, fret: 3, bar: 0 },
      ] },
      bars,
      4,
    );
    expect(ev.map((e) => e.start)).toEqual([0, 2]);
    const cols = fingerTab(ev, tuningById('ukulele'));
    const pos = cols.flatMap((c) => c.positions ?? []);
    // Sol4 (67) también es la 4.ª al aire: el vídeo dice 2.ª traste 3, y así sale.
    const g = pos.find((p) => p.midi === 67)!;
    expect(tuningById('ukulele').names[g.string]).toBe('E');
    expect(g.fret).toBe(3);
  });
  it('agrupa en un acorde lo que suena a la vez', () => {
    const ev = timedNotesToTabEvents([{ time: 2, midi: 60 }, { time: 2.02, midi: 64 }, { time: 2.01, midi: 67 }], bars, 4, 'ukulele');
    expect(ev).toHaveLength(1);
    expect(ev[0]!.midis).toEqual([60, 64, 67]);
    expect(ev[0]!.start).toBe(4);
  });
});
