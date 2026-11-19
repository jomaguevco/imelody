/**
 * Cómo se mueve el líquido de Dyli en cada emoción (19-nov: «que los fluidos expresen enojo, felicidad, sorpresa…»).
 * amount = cuánto se ven las corrientes; speed = lo rápido que fluyen; turb = cuánto hierven; swirl = remolino;
 * push = estalla hacia fuera; sag = gotea hacia abajo; wob/spiky/wobSpeed = cómo ondula la superficie de la gota.
 */
import type { OrbFluid } from './orbGL';

export type FluidMood = 'rest' | 'happy' | 'celebrate' | 'angry' | 'surprise' | 'sad' | 'love' | 'thinking' | 'listening' | 'speaking' | 'sleep' | 'dizzy' | 'question';

type Look = Omit<OrbFluid, 'vx' | 'vy' | 'phase' | 'wobPhase'>;

export const FLUID_MOODS: Record<FluidMood, Look> = {
  // Reposo: corrientes perla lentas, lila y menta.
  rest: { amount: 0.42, speed: 0.3, turb: 0.2, swirl: 0.15, push: 0, sag: 0, c1: [0.86, 0.81, 0.98], c2: [0.76, 0.94, 0.88], wob: 0.012, spiky: 0, wobSpeed: 0.8 },
  // Feliz: oro y melocotón que suben y bailan; la gota rebota blanda.
  happy: { amount: 0.75, speed: 0.9, turb: 0.35, swirl: 0.35, push: 0.1, sag: -0.35, c1: [1, 0.84, 0.5], c2: [1, 0.66, 0.6], wob: 0.03, spiky: 0, wobSpeed: 2.2 },
  celebrate: { amount: 0.95, speed: 1.5, turb: 0.5, swirl: 0.6, push: 0.35, sag: -0.5, c1: [1, 0.86, 0.45], c2: [0.98, 0.6, 0.85], wob: 0.045, spiky: 0, wobSpeed: 3.2 },
  // Enfado: rojo y naranja que hierven deprisa; la superficie tiembla con púas.
  angry: { amount: 0.95, speed: 2.2, turb: 1, swirl: 0.1, push: 0.15, sag: 0, c1: [1, 0.25, 0.18], c2: [1, 0.55, 0.2], wob: 0.035, spiky: 1, wobSpeed: 4 },
  // Sorpresa: un estallido brillante hacia fuera (cian y blanco).
  surprise: { amount: 0.9, speed: 1.2, turb: 0.4, swirl: 0, push: 0.9, sag: 0, c1: [0.7, 0.95, 1], c2: [1, 1, 1], wob: 0.04, spiky: 0.2, wobSpeed: 3.5 },
  // Pena: azul que cae despacio; la gota se descuelga.
  sad: { amount: 0.6, speed: 0.25, turb: 0.15, swirl: 0, push: 0, sag: 0.8, c1: [0.4, 0.55, 1], c2: [0.55, 0.75, 0.95], wob: 0.018, spiky: 0, wobSpeed: 0.6 },
  // Cariño: rosa que late desde el centro.
  love: { amount: 0.85, speed: 0.7, turb: 0.25, swirl: 0.25, push: 0.3, sag: 0, c1: [1, 0.5, 0.72], c2: [1, 0.75, 0.85], wob: 0.025, spiky: 0, wobSpeed: 1.8 },
  // Pensando: remolino lila que gira (acompaña a la rueda de los ojos).
  thinking: { amount: 0.7, speed: 0.8, turb: 0.3, swirl: 1.4, push: 0, sag: 0, c1: [0.74, 0.62, 1], c2: [0.62, 0.8, 1], wob: 0.016, spiky: 0, wobSpeed: 1.2 },
  // Escuchando: menta atenta.
  listening: { amount: 0.6, speed: 0.8, turb: 0.35, swirl: 0.2, push: 0.15, sag: 0, c1: [0.62, 0.96, 0.82], c2: [0.8, 0.95, 1], wob: 0.02, spiky: 0, wobSpeed: 2 },
  // Hablando: perla viva.
  speaking: { amount: 0.6, speed: 0.9, turb: 0.3, swirl: 0.25, push: 0.1, sag: 0, c1: [0.9, 0.86, 1], c2: [0.78, 0.96, 0.9], wob: 0.022, spiky: 0, wobSpeed: 2.4 },
  // Dormido: casi quieto.
  sleep: { amount: 0.22, speed: 0.08, turb: 0.1, swirl: 0.05, push: 0, sag: 0.2, c1: [0.6, 0.6, 0.85], c2: [0.55, 0.7, 0.75], wob: 0.008, spiky: 0, wobSpeed: 0.4 },
  // Mareo: remolino fuerte de colores.
  dizzy: { amount: 0.85, speed: 1, turb: 0.5, swirl: 2.4, push: 0, sag: 0, c1: [0.75, 0.55, 1], c2: [0.5, 0.95, 0.8], wob: 0.04, spiky: 0, wobSpeed: 2.5 },
  // Duda: lavanda que va y viene.
  question: { amount: 0.55, speed: 0.5, turb: 0.3, swirl: -0.4, push: 0, sag: 0, c1: [0.8, 0.75, 1], c2: [0.7, 0.85, 1], wob: 0.02, spiky: 0, wobSpeed: 1.4 },
};

/** Mezcla suave hacia un aspecto (rate por segundo). */
export function blendFluid(cur: OrbFluid, to: Look, rate: number, dt: number): void {
  const k = 1 - Math.exp(-rate * dt);
  const keys = ['amount', 'speed', 'turb', 'swirl', 'push', 'sag', 'wob', 'spiky', 'wobSpeed'] as const;
  for (const key of keys) cur[key] += (to[key] - cur[key]) * k;
  for (let i = 0; i < 3; i++) {
    cur.c1[i] = cur.c1[i]! + (to.c1[i]! - cur.c1[i]!) * k;
    cur.c2[i] = cur.c2[i]! + (to.c2[i]! - cur.c2[i]!) * k;
  }
}
