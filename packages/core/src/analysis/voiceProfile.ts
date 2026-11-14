/**
 * Prueba de voz del karaoke («así canto yo»): en ~10 s se mide cómo llega TU voz por TU micro, y el karaoke se
 * ajusta a ti en vez de adivinar.
 *
 *  1. Silencio (2 s): el ruido de la sala por ese micro.
 *  2. Una «aaa» sostenida (4 s): cuánto se oye tu voz y cuánto tiembla tu altura (vibrato, inestabilidad).
 *  3. Una sirena, subiendo y bajando (4 s): tu registro (de la nota más grave a la más aguda cómoda).
 *
 * Con eso: el umbral para contar como «cantando» queda entre tu ruido y tu voz (una voz suave por un micro lejano
 * ya no se pierde, y el ruido no cuenta), y si tu voz tiembla más, la bola lo tolera más (sin picos).
 */

export interface VoiceTestFrame {
  /** Segundos desde el inicio de la prueba. */
  t: number;
  /** Pico del trozo (dBFS). */
  db: number;
  /** Altura (MIDI) o null si no había una nota clara. */
  midi: number | null;
}

export interface VoiceProfile {
  /** Ruido de la sala (dBFS, mediana del silencio). */
  noiseDb: number;
  /** Tu voz (dBFS, mediana de la «aaa»). */
  voiceDb: number;
  /** Altura media de la «aaa» (MIDI). */
  holdMidi: number | null;
  /** Cuánto tiembla tu altura sostenida (semitonos, mediana de la desviación respecto a la mediana local). */
  wobble: number;
  /** Registro de la sirena (MIDI, percentiles 5 y 95). */
  low: number | null;
  high: number | null;
  /** Qué parte de la «aaa» dio una nota clara (0-1): poca, el micro te oye mal. */
  clarity: number;
  at: number;
}

const median = (a: number[]) => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  return s[s.length >> 1]!;
};
const pct = (a: number[], p: number) => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))]!;
};

/** Tramos de la prueba (s). */
export const VOICE_TEST = { silence: [0.3, 2], hold: [2.6, 6], siren: [6.2, 10], total: 10 } as const;

export function analyzeVoiceTest(frames: VoiceTestFrame[], now = Date.now()): VoiceProfile {
  const inR = (r: readonly [number, number]) => frames.filter((f) => f.t >= r[0] && f.t < r[1]);
  const sil = inR(VOICE_TEST.silence);
  const hold = inR(VOICE_TEST.hold);
  const siren = inR(VOICE_TEST.siren);
  const noiseDb = median(sil.map((f) => f.db)) ?? -60;
  // La voz: lo que suena claramente por encima del ruido durante la «aaa».
  const voiced = hold.filter((f) => f.midi !== null);
  const voiceDb = median(voiced.map((f) => f.db)) ?? median(hold.map((f) => f.db)) ?? noiseDb;
  const holdMidi = median(voiced.map((f) => f.midi!));
  // Temblor: distancia de cada lectura a la mediana de sus vecinas (±0,25 s); así no cuenta si subes despacio.
  const dev: number[] = [];
  for (const f of voiced) {
    const near = voiced.filter((g) => Math.abs(g.t - f.t) <= 0.25).map((g) => g.midi!);
    const m = median(near);
    if (m !== null && near.length >= 3) dev.push(Math.abs(f.midi! - m));
  }
  const sirenMidi = siren.filter((f) => f.midi !== null).map((f) => f.midi!);
  return {
    noiseDb,
    voiceDb,
    holdMidi,
    wobble: median(dev) ?? 0.5,
    low: pct(sirenMidi, 0.05),
    high: pct(sirenMidi, 0.95),
    clarity: hold.length ? voiced.length / hold.length : 0,
    at: now,
  };
}

export interface VoiceSettings {
  /** Nivel mínimo (dBFS) para contar como canto, o null para el automático. */
  gateDb: number | null;
  /** Margen alrededor de la nota en el que la bola va EXACTA sobre la barra (semitonos). */
  deadzone: number;
  /** Cuánto se suaviza el desvío visible de la bola (s). */
  offsetTau: number;
}

/** Del perfil a los ajustes del karaoke. Sin perfil (o con una prueba que no oyó la voz), los de siempre. */
export function voiceSettings(p: VoiceProfile | null): VoiceSettings {
  const base: VoiceSettings = { gateDb: null, deadzone: 1, offsetTau: 0.4 };
  if (!p || p.clarity < 0.3 || p.voiceDb - p.noiseDb < 6) return base;
  // Entre el ruido y tu voz, más cerca del ruido (un 35 %): la voz suave se oye, el ruido no.
  const gateDb = Math.max(-58, Math.min(-18, p.noiseDb + 0.35 * (p.voiceDb - p.noiseDb)));
  // Si tu altura tiembla, la bola tolera más (1 a 2,2 st) y suaviza más el desvío.
  const w = Math.max(0, Math.min(1, (p.wobble - 0.15) / 0.6));
  return { gateDb, deadzone: 1 + 1.2 * w, offsetTau: 0.4 + 0.3 * w };
}
