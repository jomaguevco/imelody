import { describe, expect, it } from 'vitest';
import { parseMusicXml } from '../score/musicxml.js';
import { pianoSheet, pianoSheetNotes, pianoSheetXml } from './pianoScore.js';

// 4 compases de 2 s (negra = 0,5 s, 120 BPM).
const bars = Array.from({ length: 4 }, (_, i) => ({ start: i * 2, end: (i + 1) * 2, bar: i % 2 ? 'G' : 'C' }));

describe('pianoSheet', () => {
  it('reparte las manos por el Do central y conserva los acordes enteros', () => {
    // Acorde de Do en la derecha (blanca) y Do grave en la izquierda (redonda).
    const notes: [number, number, number, number][] = [
      [0, 1, 60, 0.8],
      [0, 1, 64, 0.8],
      [0, 1, 67, 0.8],
      [0, 2, 36, 0.8],
    ];
    const s = pianoSheet(notes, bars, { level: 'completo' });
    const m = s.measures[0]!;
    expect(m.right[0]).toMatchObject({ beat: 0, length: 2, midis: [60, 64, 67] });
    expect(m.left[0]).toMatchObject({ beat: 0, length: 4, midis: [36] });
    // El resto del compás de la derecha, silencio.
    expect(m.right.slice(1).every((e) => e.midis.length === 0)).toBe(true);
  });

  it('liga una nota que cruza la barra y al escucharla suena una sola vez', () => {
    // Del tiempo 3 del compás 1 al tiempo 2 del compás 2: 3 negras.
    const s = pianoSheet([[1.5, 3, 72, 0.9]], bars, { level: 'completo' });
    const a = s.measures[0]!.right.find((e) => e.midis.length)!;
    const b = s.measures[1]!.right.find((e) => e.midis.length)!;
    expect(a.tieStart).toEqual([72]);
    expect(b.tieStop).toEqual([72]);
    const heard = pianoSheetNotes(s).filter((n) => n.midi === 72);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ start: 3, duration: 3 });
  });

  it('no pierde notas: todo lo transcrito se escucha al tocar la partitura', () => {
    const notes: [number, number, number, number][] = [];
    for (let i = 0; i < 16; i++) notes.push([i * 0.5, i * 0.5 + 0.45, 60 + (i % 7), 0.7], [i * 0.5, i * 0.5 + 0.45, 40 + (i % 5), 0.7]);
    const heard = pianoSheetNotes(pianoSheet(notes, bars, { level: 'completo' }));
    expect(heard).toHaveLength(notes.length);
  });

  it('en fácil quita las notas muy flojas y deja como mucho tres por mano', () => {
    const notes: [number, number, number, number][] = [
      [0, 1, 60, 0.8],
      [0, 1, 64, 0.8],
      [0, 1, 67, 0.8],
      [0, 1, 72, 0.8],
      [0.5, 1, 79, 0.1],
    ];
    const s = pianoSheet(notes, bars, { level: 'facil' });
    const all = s.measures[0]!.right.flatMap((e) => e.midis);
    expect(all).not.toContain(79);
    expect(s.measures[0]!.right[0]!.midis).toEqual([64, 67, 72]);
  });

  it('tresillos: tres notas en un tiempo se escriben como tresillo y suenan en su sitio', () => {
    // Negra = 0,5 s: tres notas en 0, 1/6 y 2/6 s (tercios del primer tiempo) y una negra después.
    const notes: [number, number, number, number][] = [
      [0, 0.16, 72, 0.8],
      [0.5 / 3, 0.32, 74, 0.8],
      [1 / 3, 0.49, 76, 0.8],
      [0.5, 1, 77, 0.8],
    ];
    const s = pianoSheet(notes, bars, { level: 'completo' });
    const ev = s.measures[0]!.right.filter((e) => e.midis.length);
    expect(ev.slice(0, 3).every((e) => e.tuplet && Math.abs(e.length - 1 / 3) < 1e-6)).toBe(true);
    expect(ev[3]).toMatchObject({ beat: 1, length: 1 });
    const heard = pianoSheetNotes(s).filter((n) => n.midi >= 72);
    expect(heard.map((n) => Math.round(n.start * 3))).toEqual([0, 1, 2, 3]);
    const xml = pianoSheetXml(s, { title: 'T', key: null });
    expect(xml).toContain('<actual-notes>3</actual-notes>');
    expect(xml).toContain('<tuplet type="start" bracket="yes"/>');
    // Y se vuelve a leer con las mismas notas (la app lo dibuja con este MusicXML).
    const parsed = parseMusicXml(xml);
    expect(parsed.parts[0]!.notes.map((n) => n.midi)).toEqual([72, 74, 76, 77]);
  });

  it('corcheas normales no se convierten en tresillos', () => {
    const notes: [number, number, number, number][] = [
      [0, 0.25, 72, 0.8],
      [0.25, 0.5, 74, 0.8],
      [0.5, 0.75, 76, 0.8],
    ];
    const s = pianoSheet(notes, bars, { level: 'completo' });
    expect(s.measures[0]!.right.some((e) => e.tuplet)).toBe(false);
  });

  it('el MusicXML tiene dos pentagramas y se vuelve a leer con las mismas notas', () => {
    const notes: [number, number, number, number][] = [
      [0, 1, 60, 0.8],
      [0, 1, 64, 0.8],
      [0, 2, 43, 0.8],
      [2.5, 3, 71, 0.8],
    ];
    const s = pianoSheet(notes, bars, { level: 'completo', chordSymbol: (x) => x });
    const xml = pianoSheetXml(s, { title: 'Prueba', key: null, tempo: 120 });
    expect(xml).toContain('<staves>2</staves>');
    expect(xml).toContain('<clef number="2"><sign>F</sign>');
    const parsed = parseMusicXml(xml);
    const midis = parsed.parts[0]!.notes.filter((n) => !n.tieStop).map((n) => n.midi).sort((a, b) => a - b);
    expect(midis).toEqual([43, 60, 64, 71]);
  });
});
