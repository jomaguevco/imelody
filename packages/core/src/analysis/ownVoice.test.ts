import { describe, expect, it } from 'vitest';
import { OwnVoiceGate, OwnVoiceTrack, isHallucination, isStopPhrase } from './ownVoice.js';

describe('frases de corte (como Siri)', () => {
  it('cortan con frases cortas', () => {
    for (const t of ['Para', 'para.', '¡Basta!', 'Cállate, Dyli', 'ya', 'Gracias', 'ok gracias', 'cancela', 'Olvídalo', 'eso es todo', 'No, gracias.', 'adiós']) {
      expect(isStopPhrase(t), t).toBe(true);
    }
  });
  it('no cortan preguntas que empiezan igual', () => {
    for (const t of ['¿Para qué sirve la cejilla?', 'para qué sirve un capo en la guitarra', 'gracias, ¿y en La menor?', 'ya sé tocar Do, ¿y Re?', 'pon el metrónomo a 90']) {
      expect(isStopPhrase(t), t).toBe(false);
    }
  });
});

describe('alucinaciones de Whisper', () => {
  it('reconoce las típicas', () => {
    for (const t of ['Gracias.', '¡Gracias!', 'Thank you.', 'Thanks for watching!', 'Subtítulos realizados por la comunidad de Amara.org', '...', '', 'Mmm']) {
      expect(isHallucination(t), t).toBe(true);
    }
  });
  it('deja pasar lo que de verdad se dice', () => {
    for (const t of ['Hola Dyli', '¿Qué acordes van en La menor?', 'Gracias por la ayuda con la escala']) {
      expect(isHallucination(t), t).toBe(false);
    }
  });
});

/** Una sesión simulada: el PC suena (volumen que sube y baja) y el micro lo oye `leak` dB más bajo, más ruido. */
function run(track: OwnVoiceTrack, frames: number, mic: (i: number, pc: number) => number) {
  let rng = 7;
  const rand = () => ((rng = (rng * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const out: boolean[] = [];
  for (let i = 0; i < frames; i++) {
    const pc = -22 + 8 * Math.sin(i / 3) + 4 * rand();
    out.push(track.judge(mic(i, pc) + 1.5 * rand(), pc));
  }
  return out;
}

describe('¿tu voz o el PC?', () => {
  it('lo que se cuela de los altavoces (sigue al PC) no es tu voz, aunque la ganancia del micro cambie', () => {
    const t = new OwnVoiceTrack(new OwnVoiceGate());
    // El micro copia al PC con una ganancia automática que sube y baja ±18 dB (como en el portátil del usuario:
    // micro − PC de −21 a +18 dB con solo una voz por los altavoces).
    const v = run(t, 400, (i, pc) => pc - 2 + 18 * Math.sin(i / 25));
    const tail = v.slice(50);
    expect(tail.filter(Boolean).length / tail.length).toBeLessThan(0.05);
  });
  it('tu voz (que no sigue al PC) se reconoce aunque el PC suene', () => {
    const gate = new OwnVoiceGate();
    // Primero 10 s de solo PC (aprende cuánto se cuela)…
    run(new OwnVoiceTrack(gate), 230, (_i, pc) => pc - 8);
    // …y luego hablas: el micro, con tu voz encima, ya no sigue el ritmo del PC.
    const t = new OwnVoiceTrack(gate);
    const v = run(t, 120, (i) => -14 + 6 * Math.sin(i / 1.7));
    const tail = v.slice(15);
    expect(tail.filter(Boolean).length / tail.length).toBeGreaterThan(0.7);
  });
  it('con el PC callado, cualquier voz es tuya', () => {
    const t = new OwnVoiceTrack(new OwnVoiceGate());
    expect(t.judge(-20, -80)).toBe(true);
  });
});
