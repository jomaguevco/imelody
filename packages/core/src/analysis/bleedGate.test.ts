import { describe, expect, it } from 'vitest';
import { BleedGate } from './bleedGate.js';

/** Nivel de una canción que sube y baja (dBFS) en la lectura i, y la nota que suena. */
const songDb = (i: number) => -18 + 8 * Math.sin(i / 23) + 3 * Math.sin(i / 5);
const songMidi = (i: number) => [57, 60, 64, 62, 59][Math.floor(i / 40) % 5]!;

describe('BleedGate (¿voz o canción colada?)', () => {
  it('la canción colada sola (nadie canta) casi nunca pasa', () => {
    const g = new BleedGate();
    let passed = 0;
    for (let i = 0; i < 1000; i++) {
      const ref = songDb(i);
      // El micro oye la misma nota que la canción, 28 dB más baja (y a veces una octava arriba: armónico).
      const heard = songMidi(i) + (i % 7 === 0 ? 12 : 0);
      if (g.pass(ref - 28 + Math.sin(i * 1.7) * 2, ref, heard, songMidi(i))) passed++;
    }
    expect(passed / 1000).toBeLessThan(0.05);
  });

  it('una voz continua cantando otra nota nunca se bloquea (aunque no haya pausas)', () => {
    const g = new BleedGate();
    let passed = 0;
    for (let i = 0; i < 600; i++) if (g.pass(-14, songDb(i), songMidi(i) + 4, songMidi(i))) passed++;
    expect(passed).toBe(600);
  });

  it('una voz en la misma nota que la canción pasa si es más fuerte que lo colado', () => {
    const g = new BleedGate();
    // La entrada (sin cantar): aprende cuánto se cuela.
    for (let i = 0; i < 150; i++) g.pass(songDb(i) - 28, songDb(i), songMidi(i), songMidi(i));
    let passed = 0;
    for (let i = 150; i < 650; i++) if (g.pass(-14, songDb(i), songMidi(i), songMidi(i))) passed++;
    expect(passed / 500).toBeGreaterThan(0.9);
  });

  it('con la canción en silencio no filtra nada', () => {
    const g = new BleedGate();
    expect(g.pass(-30, -80, 60, 60)).toBe(true);
  });
});
