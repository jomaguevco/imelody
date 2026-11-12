/**
 * La voz en el karaoke, de la lectura del micro a la bola que se dibuja. Vive aquí (y no en el componente)
 * para que la app y las pruebas fuera de la app (la voz original de la canción como si fuera el micro)
 * ejecuten exactamente lo mismo: así lo que se mide es lo que se ve.
 *
 *  lectura (MIDI) → octava de la canción (foldReading) → VoiceFollower (mediana, saltos confirmados)
 *  → KaraokeBall.update: suavizado «One Euro» dentro de una nota, imán hacia la barra al acertar, y
 *    movimiento en onda (WaveMotion) hacia el objetivo.
 */
import { OneEuroFilter } from './oneEuro.js';
import { foldToRefs } from './singing.js';
import { WaveMotion } from './waveMotion.js';

/** Una lectura a esta distancia (o menos) de las notas cercanas no se cambia de octava. */
export const FOLD_SAFE = 7;

/** Cuánto se mantiene la última altura cuando deja de oírse la voz (ms): un hueco corto no corta la línea. */
export const VOICE_HOLD_MS = 280;

/**
 * Sigue una voz lectura a lectura: mediana de las últimas, la octava llevada a la de lo que ya se
 * cantaba (un armónico no hace saltar la línea) y los saltos grandes confirmados con varias lecturas.
 */
export class VoiceFollower {
  readings: number[] = [];
  pendingJump: { midi: number; count: number } | null = null;
  stable: number | null = null;
  last: { midi: number | null; at: number } = { midi: null, at: 0 };

  /** `r.midi` ya viene en la octava de la canción (`foldReading`); `target`, la nota que toca ahora. */
  feed(r: { midi: number | null }, now: number, target: number | null = null): void {
    if (r.midi === null) {
      // Un hueco corto no borra nada: solo si el silencio dura se olvida lo cantado.
      if (now - this.last.at > VOICE_HOLD_MS * 2) {
        this.readings = [];
        this.pendingJump = null;
        this.stable = null;
      }
      return;
    }
    const midi = r.midi;
    // Llegas a la nota que toca: se cree al instante (sin esperar confirmaciones ni la mediana).
    if (target !== null && Math.abs(midi - target) < 1 && (this.stable === null || Math.abs(this.stable - target) >= 1)) {
      this.readings = [midi];
      this.pendingJump = null;
      this.stable = midi;
      this.last = { midi, at: now };
      return;
    }
    // Salto grande: tres lecturas seguidas (60 ms) en la nueva altura; una o dos sueltas son un armónico o ruido.
    if (this.stable !== null && Math.abs(midi - this.stable) > 2.5) {
      const pj = this.pendingJump;
      this.pendingJump = pj && Math.abs(pj.midi - midi) < 1 ? { midi, count: pj.count + 1 } : { midi, count: 1 };
      if (this.pendingJump.count < 3) {
        this.last = { midi: this.stable, at: now };
        return;
      }
      this.readings = [];
      this.pendingJump = null;
    }
    this.readings.push(midi);
    if (this.readings.length > 3) this.readings.shift();
    // Para empezar hacen falta dos lecturas (una sola puede ser un golpe de ruido).
    if (this.readings.length < 2 && this.stable === null) return;
    const sorted = this.readings.slice().sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)]!;
    this.pendingJump = null;
    this.stable = med;
    this.last = { midi: med, at: now };
  }
}

/**
 * Una lectura a la octava de la canción: la de lo que ya cantabas si sigue cerca (5 semitonos) de la nota
 * que toca; si no, la más cercana a las notas de referencia (`octaveRefs`).
 */
export function foldReading(midi: number, prevStable: number | null, refs: number[], safe = FOLD_SAFE): number {
  if (!refs.length) return midi;
  // Cerca (≤ 7 semitonos) de alguna nota de referencia: es la voz de verdad (p. ej. entrando desde abajo
  // con un deslizamiento), no un error de octava. Antes se doblaba igual y la bola subía una octava para
  // volver a bajar: una «joroba» al empezar cada frase (medido con la voz original).
  if (safe > 0 && refs.some((r) => Math.abs(midi - r) <= safe)) return midi;
  // Lejos de todo: un error del detector. Además de la octava, el detector a veces lee el periodo triple
  // (una octava y una quinta por debajo, ×1/3 en frecuencia): medido en la voz original de «The Reason»,
  // lecturas de 45 con la nota en 64 que, solo con octavas, ponían la bola una quinta por encima y saltando.
  if (safe > 0) {
    const third = foldToRefs(midi + 19.02, refs);
    const octave = foldToRefs(midi, refs);
    const dist = (m: number) => Math.min(...refs.map((r) => Math.abs(m - r)));
    if (dist(third) + 1.5 < dist(octave) && dist(third) <= 1.5) return third;
  }
  const keep = prevStable === null ? null : midi + Math.round((prevStable - midi) / 12) * 12;
  return keep !== null && Math.abs(keep - refs[0]!) <= 5 ? keep : foldToRefs(midi, refs);
}
export interface BallUpdate {
  nowMs: number;
  /** Segundos desde el fotograma anterior. */
  dt: number;
  follow: VoiceFollower;
  /** La nota que toca ahora (MIDI) o null. */
  noteMidi: number | null;
  /** Dónde esperar sin haber cantado aún (la nota que viene). */
  restMidi: number;
  /** ¿Se puntúa ahora? (canción sonando). */
  scoring: boolean;
  /** El marcador: ¿esta altura (o silencio) acierta la nota de ahora? */
  score: (pitch: number | null) => boolean;
}

/** La bola de un cantante: sigue la voz con suavidad y se imanta a la barra al acertar. */
export interface KaraokeBallOptions {
  /** El imán solo tira con la voz cerca de la nota. */
  nearGate?: boolean;
  /** Al cambiar de nota, el imán se suelta. */
  resetOnNote?: boolean;
  /** Cuánto pega el imán a la barra (0-1; 0,9 por defecto). */
  pull?: number;
  /**
   * Tiempo con que entra y sale el imán (s; 0,4 por defecto). Medido con la voz original de cuatro canciones
   * (el karaoke de la app, en Node): con 0,12 el imán entraba y salía a golpes con cada vibrato; con 0,4 los
   * movimientos erráticos bajan a la mitad o menos y la bola pasa más tiempo en la barra.
   */
  magTau?: number;
  /** Rigidez de la onda de la bola (1/s; 48 por defecto) y su velocidad máxima (semitonos/s; 60). */
  stiffness?: number;
  vmax?: number;
  /** Cuánto endurece el imán el muelle de la bola al acertar (0,7 por defecto: ×1,7). */
  firm?: number;
  /** Suavizado de la altura dentro de una nota (Hz; 0,8 por defecto: más bajo, menos vibrato). */
  minCutoff?: number;
  /**
   * Modo juego (como los juegos de cantar): cerca de la nota (± `deadzone` semitonos) la bola va EXACTA sobre la
   * barra, sin enseñar cada pequeña desafinación; más allá, solo el exceso y aplastado (`squash`). 0 = apagado.
   */
  deadzone?: number;
  squash?: number;
  /** Mediana de las lecturas de los últimos `medianMs` ms: un pico suelto (una consonante, un quiebro) no mueve la bola. */
  medianMs?: number;
}

export class KaraokeBall {
  constructor(private readonly opts: KaraokeBallOptions = {}) {
    this.filter = this.newFilter();
    this.motion = this.newMotion();
  }
  private newMotion(): WaveMotion {
    // 22, tope 60 e imán que endurece solo ×1,3 (antes 32, 90 y ×1,7): al acertar, el muelle se endurecía tanto que
    // cada cambio de nota era casi un escalón (~90 ms). Simulador (3 canciones): aceleración p95 ÷2, tirón máx ÷2-6,
    // llegada a la nota ~190 ms (antes ~110). Lo pidió el usuario: curvas, no esquinas.
    // Antes: 32 y tope 90 (antes 48 y 60): los saltos grandes de nota dibujan una «S» suave en vez de una esquina
    // (simulador: tirón máximo ÷2,5 y picos de aceleración −20 %, a cambio de llegar ~25 ms más tarde a la nota).
    const w = this.opts.stiffness ?? 22;
    return new WaveMotion(w, w, this.opts.vmax ?? 60);
  }
  private newFilter(): OneEuroFilter {
    return new OneEuroFilter(this.opts.minCutoff ?? 0.8);
  }

  motion: WaveMotion;
  filter: OneEuroFilter;
  /** Altura suavizada de la voz (MIDI) o null. */
  pitch: number | null = null;
  /** Posición dibujada (MIDI) y velocidad. */
  y: number | null = null;
  v = 0;
  lock = false;
  /** Acierto que se VE (con la bola sobre la barra). */
  hit = false;
  hitFor = 0;
  missFor = 0;
  /** Fuerza del imán hacia la barra (0-1). */
  mag = 0;
  lastBurst = 0;
  /** La nota a la que estaba imantada (al cambiar de nota, el imán se suelta). */
  private lockNote: number | null = null;
  /** Lecturas recientes (para la mediana). */
  private hist: [number, number][] = [];
  /** ¿Se está oyendo la voz ahora? */
  voiced = false;
  /** ¿Acertaba el marcador en el último fotograma? */
  scoreHit = false;

  reset(): void {
    this.motion = this.newMotion();
    this.filter = this.newFilter();
    this.pitch = null;
    this.y = null;
    this.v = 0;
    this.lock = false;
    this.hit = false;
    this.hitFor = 0;
    this.missFor = 0;
    this.mag = 0;
    this.lockNote = null;
    this.voiced = false;
    this.hist = [];
    this.scoreHit = false;
  }

  update(u: BallUpdate): void {
    const { dt, follow } = u;
    const isVoiced = u.nowMs - follow.last.at < VOICE_HOLD_MS && follow.last.midi !== null;
    this.voiced = isVoiced;
    if (isVoiced) {
      let raw = follow.last.midi!;
      const mMs = this.opts.medianMs ?? 0;
      if (mMs > 0) {
        const h = this.hist;
        if (!h.length || h[h.length - 1]![0] !== follow.last.at) h.push([follow.last.at, raw]);
        while (h.length > 1 && h[0]![0] < follow.last.at - mMs) h.shift();
        const v = h.map((x) => x[1]).sort((a, b) => a - b);
        raw = v[v.length >> 1]!;
      }
      // «One Euro» dentro de una nota (sin temblor; el vibrato como una onda); al cambiar de nota se salta directo.
      if (this.filter.value !== null && Math.abs(raw - this.filter.value) > 1) this.filter.reset();
      this.pitch = this.filter.filter(raw, dt);
    } else if (u.nowMs - follow.last.at > 1500) {
      this.filter.reset();
    }
    if (this.opts.resetOnNote && u.noteMidi !== this.lockNote) {
      // Nota nueva: el imán de la anterior no tira hacia esta (antes la bola iba sola a la nota siguiente
      // aunque aún no la cantaras, y al soltarse volvía a caer: otra joroba).
      this.lockNote = u.noteMidi;
      this.lock = false;
      this.hitFor = 0;
    }
    if (u.scoring) {
      const hit = u.score(isVoiced ? this.pitch : null);
      this.scoreHit = hit;
      if (hit) {
        this.hitFor += dt;
        this.missFor = 0;
      } else {
        this.missFor += dt;
        this.hitFor = 0;
      }
      if (!this.lock && this.hitFor > 0.05) this.lock = true;
      else if (this.lock && this.missFor > 0.16) this.lock = false;
      // Acierto visible solo con la bola sobre la barra.
      const onBar = u.noteMidi !== null && this.y !== null && Math.abs(this.y - u.noteMidi) < 1;
      this.hit = this.lock && onBar;
    } else {
      this.scoreHit = false;
      this.hit = false;
      this.lock = false;
    }
    // El imán hacia la nota entra y sale en ~0,12 s.
    this.mag += ((this.lock ? 1 : 0) - this.mag) * (1 - Math.exp(-dt / (this.opts.magTau ?? 0.4)));
    let target: number;
    if (isVoiced && this.pitch !== null) {
      // El imán tira solo si tu voz ya está cerca de la nota: entero hasta medio semitono, nada a partir de 1,2.
      const near = !this.opts.nearGate ? 1 : u.noteMidi === null ? 0 : Math.max(0, Math.min(1, 1 - (Math.abs(this.pitch - u.noteMidi) - 0.5) / 0.7));
      const dz = this.opts.deadzone ?? 0;
      if (dz > 0 && u.noteMidi !== null) {
        const d = this.pitch - u.noteMidi;
        const ad = Math.abs(d);
        target = u.noteMidi + Math.sign(d) * Math.max(0, ad - dz) * (this.opts.squash ?? 0.6);
      } else if (dz > 0) {
        // Entre dos notas (sin barra): la bola se desliza con calma hacia la que viene y no sigue los adornos de
        // la voz (antes dibujaba una «V» en cada hueco); solo un desvío grande la mueve, y poco.
        const d = this.pitch - u.restMidi;
        target = u.restMidi + Math.sign(d) * Math.max(0, Math.abs(d) - dz * 2) * (this.opts.squash ?? 0.6) * 0.5;
      } else target = u.noteMidi !== null ? this.pitch + (u.noteMidi - this.pitch) * (this.opts.pull ?? 0.9) * this.mag * near : this.pitch;
    }
    else if (this.y !== null) target = this.motion.u;
    else target = u.restMidi;
    this.y = this.motion.step(target, dt, 1 + (this.opts.firm ?? 0.3) * this.mag);
    this.v = this.motion.v;
  }
}
