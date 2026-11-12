import { describe, expect, it } from 'vitest';
import { multitrackToMidi } from './midi.js';

describe('MIDI multipista', () => {
  it('una pista por instrumento, batería en el canal 10, con compás', () => {
    const bytes = multitrackToMidi(
      [
        { name: 'Bajo', channel: 1, program: 33, notes: [{ midi: 40, beat: 0, length: 1, velocity: 90 }] },
        { name: 'Bateria', channel: 9, notes: [{ midi: 36, beat: 0, length: 0.25, velocity: 100 }] },
        { name: 'Vacia', channel: 2, notes: [] },
      ],
      120,
      4,
    );
    const text = String.fromCharCode(...bytes);
    expect(text.startsWith('MThd')).toBe(true);
    expect(bytes[11]).toBe(3); // cabecera + 2 pistas con notas (la vacía no se escribe)
    expect(text.split('MTrk').length - 1).toBe(3);
    expect([...bytes].some((b, i) => b === 0x99 && bytes[i + 1] === 36)).toBe(true); // nota en el canal 10
    expect([...bytes].some((b, i) => b === 0xff && bytes[i + 1] === 0x58)).toBe(true); // compás
    expect([...bytes].some((b, i) => b === 0xc1 && bytes[i + 1] === 33)).toBe(true); // programa del bajo
  });

  it('el instrumento se cambia antes de la primera nota y las notas iguales solapadas no se cortan', () => {
    const bytes = multitrackToMidi(
      [{ name: 'Guitarra', channel: 2, program: 25, notes: [{ midi: 60, beat: 0, length: 1, velocity: 90 }, { midi: 60, beat: 0, length: 1, velocity: 90 }, { midi: 60, beat: 0.5, length: 1, velocity: 90 }] }],
      120,
      4,
    );
    const arr = [...bytes];
    const prog = arr.findIndex((b, i) => b === 0xc2 && arr[i + 1] === 25);
    const firstOn = arr.findIndex((b, i) => b === 0x92 && arr[i + 1] === 60 && arr[i + 2]! > 0);
    expect(prog).toBeGreaterThan(-1);
    expect(prog).toBeLessThan(firstOn);
    const ons = arr.filter((b, i) => b === 0x92 && arr[i + 1] === 60 && arr[i + 2]! > 0).length;
    expect(ons).toBe(2); // el duplicado exacto no se escribe
  });
});