import { describe, expect, it } from 'vitest';
import { leadSheet, leadSheetXml, vocalLine, type LineNote } from './leadSheet.js';
import { parseMusicXml } from '../score/musicxml.js';
import { key } from '../theory/key.js';

// 4 compases de 2 s (120 BPM): C, G, Am, F.
const bars = ['C', 'G', 'Am', 'F'].map((bar, i) => ({ start: i * 2, end: (i + 1) * 2, bar }));
const C = key({ letter: 'C', accidental: 0 }, 'major');

describe('la melodía de la voz como una sola línea', () => {
  it('quita los armónicos (la misma nota una octava arriba) y se queda con la línea', () => {
    const notes: [number, number, number, number][] = [
      [0, 0.5, 60, 0.8],
      [0.05, 0.45, 72, 0.4], // armónico
      [0.5, 1, 62, 0.8],
      [1, 1.5, 64, 0.7],
      [1.02, 1.4, 76, 0.5], // armónico
    ];
    expect(vocalLine(notes).map((n) => n[2])).toEqual([60, 62, 64]);
  });
});

describe('partitura de la melodía', () => {
  const line: LineNote[] = [
    [0, 0.45, 64], [0.5, 0.95, 65], [1, 1.9, 67], // compás 1: corcheas y una blanca
    [2, 2.1, 66], // adorno muy corto fuera de la tonalidad
    [2.25, 3.9, 67],
    [4, 7.9, 69], // una nota que cruza la barra
  ];

  it('cada compás suma 4 tiempos y una nota larga se liga por encima de la barra', () => {
    const sheet = leadSheet(line, bars, { level: 'completo', key: C });
    for (const m of sheet.measures) expect(m.events.reduce((s, e) => s + e.length, 0)).toBeCloseTo(4);
    const third = sheet.measures[2]!.events;
    expect(third[third.length - 1]!.tie).toBe(true);
  });

  it('en fácil no hay adornos ni notas fuera de la tonalidad y los acordes van solo donde cambian', () => {
    const sheet = leadSheet(line, [...bars, { start: 8, end: 10, bar: 'F' }], { level: 'facil', key: C });
    const midis = sheet.measures.flatMap((m) => m.events).filter((e) => e.midi !== null).map((e) => e.midi! % 12);
    expect(midis.every((pc) => [0, 2, 4, 5, 7, 9, 11].includes(pc))).toBe(true);
    expect(sheet.measures.map((m) => m.chords.map((c) => c.symbol).join(' '))).toEqual(['C', 'G', 'Am', 'F', '']);
  });

  it('las notas cantadas seguidas se enlazan: un hueco corto no se escribe como silencio', () => {
    const sheet = leadSheet([[0, 0.3, 64], [0.5, 0.8, 65], [1, 1.3, 67]], bars, { level: 'medio', key: C });
    const first = sheet.measures[0]!.events;
    expect(first.slice(0, 3).every((e) => e.midi !== null)).toBe(true);
  });

  it('sale un MusicXML que se puede leer, con armadura y cifrado', () => {
    const sheet = leadSheet(line, bars, { level: 'medio', key: key({ letter: 'D', accidental: 0 }, 'major') });
    const xml = leadSheetXml(sheet, { title: 'Prueba', key: key({ letter: 'D', accidental: 0 }, 'major'), tempo: 120 });
    expect(xml).toContain('<fifths>2</fifths>');
    expect(xml).toContain('<harmony');
    const score = parseMusicXml(xml);
    expect(JSON.stringify(score).length).toBeGreaterThan(100);
  });
});
