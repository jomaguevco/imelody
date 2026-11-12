/**
 * Patrones de batería/percusión.
 *
 * Un patrón es una rejilla de un compás: para cada voz (bombo, caja, charles…)
 * guarda qué pasos están activos. El paso es una semicorchea (4 pasos por
 * pulso), así que `steps` suele ser `pulsosPorCompás × 4`. El patrón se repite
 * en bucle a lo largo de la sección al reproducir y exportar.
 */

export type DrumVoice = 'kick' | 'snare' | 'clap' | 'hihat' | 'openhat' | 'tom';

export interface DrumPattern {
  /** Pasos por compás (semicorcheas). */
  steps: number;
  /** Para cada voz, los índices de paso activos (0..steps-1), ordenados. */
  hits: Partial<Record<DrumVoice, number[]>>;
}

/** Voces disponibles, con etiqueta y nota MIDI de percusión (canal 10, GM). */
export const DRUM_VOICES: { id: DrumVoice; label: string; midi: number }[] = [
  { id: 'kick', label: 'Bombo', midi: 36 },
  { id: 'snare', label: 'Caja', midi: 38 },
  { id: 'clap', label: 'Palmas', midi: 39 },
  { id: 'hihat', label: 'Charles', midi: 42 },
  { id: 'openhat', label: 'Charles abierto', midi: 46 },
  { id: 'tom', label: 'Tom', midi: 45 },
];

/** Pasos por pulso (semicorcheas). */
export const STEPS_PER_BEAT = 4;

/** Crea un patrón vacío con el número de pasos dado. */
export function createDrumPattern(steps: number): DrumPattern {
  return { steps, hits: {} };
}

/** Copia profunda de un patrón (para duplicar secciones sin compartir estado). */
export function cloneDrumPattern(pattern: DrumPattern): DrumPattern {
  const hits: DrumPattern['hits'] = {};
  for (const v of DRUM_VOICES) {
    const arr = pattern.hits[v.id];
    if (arr) hits[v.id] = [...arr];
  }
  return { steps: pattern.steps, hits };
}

/** ¿Está activo el golpe de `voice` en `step`? */
export function hasDrumHit(pattern: DrumPattern, voice: DrumVoice, step: number): boolean {
  return (pattern.hits[voice] ?? []).includes(step);
}

/** Activa/desactiva un golpe y devuelve un patrón nuevo (inmutable). */
export function toggleDrumHit(pattern: DrumPattern, voice: DrumVoice, step: number): DrumPattern {
  const current = pattern.hits[voice] ?? [];
  const next = current.includes(step)
    ? current.filter((s) => s !== step)
    : [...current, step].sort((a, b) => a - b);
  return { ...pattern, hits: { ...pattern.hits, [voice]: next } };
}

/** ¿El patrón no tiene ningún golpe? */
export function isDrumPatternEmpty(pattern: DrumPattern): boolean {
  return DRUM_VOICES.every((v) => (pattern.hits[v.id]?.length ?? 0) === 0);
}

/**
 * Reajusta un patrón a otro número de pasos, conservando los golpes que quepan.
 * Útil al cambiar el compás de la canción.
 */
export function resizeDrumPattern(pattern: DrumPattern, steps: number): DrumPattern {
  if (pattern.steps === steps) return pattern;
  const hits: DrumPattern['hits'] = {};
  for (const v of DRUM_VOICES) {
    const arr = pattern.hits[v.id];
    if (arr) hits[v.id] = arr.filter((s) => s < steps);
  }
  return { steps, hits };
}

/**
 * Devuelve todos los golpes de un patrón a lo largo de una duración (en pulsos),
 * repitiéndolo en bucle. Cada golpe trae su voz y su pulso (relativo al inicio).
 * Lo comparten la reproducción, la exportación MIDI y el render de audio.
 */
export function drumHits(pattern: DrumPattern, durationBeats: number): { voice: DrumVoice; beat: number }[] {
  const stepBeats = 1 / STEPS_PER_BEAT;
  const patternBeats = pattern.steps * stepBeats;
  const out: { voice: DrumVoice; beat: number }[] = [];
  if (patternBeats <= 0) return out;
  for (let bar = 0; bar * patternBeats < durationBeats - 1e-6; bar++) {
    for (const voice of Object.keys(pattern.hits) as DrumVoice[]) {
      for (const step of pattern.hits[voice] ?? []) {
        const beat = bar * patternBeats + step * stepBeats;
        if (beat >= durationBeats - 1e-6) continue;
        out.push({ voice, beat });
      }
    }
  }
  return out;
}

export interface DrumPreset {
  id: string;
  name: string;
  pattern: DrumPattern;
}

/** Grooves de un compás (16 pasos = 4/4) para arrancar rápido. */
export const DRUM_PRESETS: DrumPreset[] = [
  {
    id: 'rock',
    name: 'Rock básico',
    pattern: { steps: 16, hits: { kick: [0, 8], snare: [4, 12], hihat: [0, 2, 4, 6, 8, 10, 12, 14] } },
  },
  {
    id: 'pop',
    name: 'Pop',
    pattern: { steps: 16, hits: { kick: [0, 6, 8], snare: [4, 12], hihat: [0, 2, 4, 6, 8, 10, 12, 14] } },
  },
  {
    id: 'four-floor',
    name: 'Four on the floor',
    pattern: { steps: 16, hits: { kick: [0, 4, 8, 12], clap: [4, 12], hihat: [2, 6, 10, 14] } },
  },
  {
    id: 'hiphop',
    name: 'Hip-hop',
    pattern: { steps: 16, hits: { kick: [0, 10], snare: [4, 12], hihat: [0, 2, 4, 6, 8, 10, 12, 14] } },
  },
];
