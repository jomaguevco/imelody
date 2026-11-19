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
    // Para empezar hacen falta tres lecturas (antes dos: un chirrido suelto al empezar una frase, leído como nota 80,
    // lanzaba la bola 20 semitonos arriba).
    if (this.readings.length < 3 && this.stable === null) return;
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
  if (!refs.length) return prevStable === null ? midi : foldToVoice(midi, prevStable);
  // Con barra también manda primero tu voz: las dos octavas de una lectura pueden caer a ≤ 9 st de la nota (tu voz
  // una octava por debajo) y la bola saltaba 56 ↔ 68 ↔ 56 sobre la misma barra (sesión real 14-nov, 72-75 s).
  // Si la lectura cae justo en la barra (≤ 2 st) se cree: acertaste (si no, se quedaba en la octava equivocada).
  if (prevStable !== null && !refs.some((r) => Math.abs(midi - r) <= 2)) {
    const v = foldToVoice(midi, prevStable);
    if (v !== midi) return v;
  }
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
    // También si el triple cae justo en lo que ya cantabas (y la octava no): la voz va un poco desafinada respecto
    // a la nota y la regla de arriba no lo veía. Simulador («Found a Way», 98,4 s): con la voz en 63,3, lecturas de
    // 44 se doblaban a 68 y la bola saltaba cinco semitonos arriba y abajo.
    if (prevStable !== null && Math.abs(third - prevStable) <= 1.5 && Math.abs(octave - prevStable) > 2.5) return third;
  }
  const keep = prevStable === null ? null : midi + Math.round((prevStable - midi) / 12) * 12;
  return keep !== null && Math.abs(keep - refs[0]!) <= 5 ? keep : foldToRefs(midi, refs);
}
/**
 * Sin notas cerca (cantas donde la canción no tiene barra) no hay referencia de octava: antes la lectura pasaba
 * tal cual y los errores del detector (una octava, o el periodo triple: una octava y una quinta) movían la bola
 * 12-19 semitonos arriba y abajo. Sesión real 14-nov: 53 saltos así por minuto, casi todos sin barra. Aquí la
 * referencia es lo que venías cantando: si la lectura está lejos (≥ 9 st) y uno de esos errores la deja encima de
 * tu voz (≤ 1,5 st), se corrige. Un salto de verdad de tu voz a otra altura no coincide con ellos y pasa.
 */
export function foldToVoice(midi: number, prevStable: number): number {
  if (Math.abs(midi - prevStable) < 9) return midi;
  let best = midi;
  let bestDist = Infinity;
  for (const base of [midi, midi - 19.02, midi + 19.02]) {
    const c = base + Math.round((prevStable - base) / 12) * 12;
    const d = Math.abs(c - prevStable);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return bestDist <= 1.5 ? best : midi;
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
  /**
   * La nota que viene: su altura, cuánto falta para que empiece (ms) y cuánto antes se puede empezar a ir hacia ella
   * como mucho (ms; p. ej. media nota actual). Con `anticipateMs`, la bola sale hacia ella con tiempo y llega justo.
   */
  next?: { midi: number; inMs: number; maxLeadMs: number } | null;
  /** La melodía suavizada ahora (melodyGuide): con useGuide, la bola la sigue en vez de la nota exacta. */
  guideMidi?: number | null;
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
  /** Mientras la voz «salta» sin confirmar (VoiceFollower.pendingJump), la bola se queda quieta en vez de ir hacia la altura vieja. */
  holdOnJump?: boolean;
  /** Al empezar una nota, durante estos ms, si la voz entra deslizándose hacia ella la bola va directa a la barra. */
  graceMs?: number;
  /** Lo más lejos (semitonos) que se dibuja la bola de la barra al desafinar: nunca «vuela». 0 = sin tope. */
  maxOff?: number;
  /**
   * Ir hacia la nota siguiente ANTES de que empiece (como en los juegos de cantar): una curva en «S» que sale con
   * tiempo y llega justo al empezar la nota, en vez de un tirón cuando ya la cantas. Tiempo base (ms) más
   * `anticipatePerSt` ms por semitono de salto: un salto grande sale antes, así nunca es brusco. 0 = apagado.
   */
  anticipateMs?: number;
  anticipatePerSt?: number;
  /** Tope de velocidad suave (sin esquinas al alcanzarlo); ver WaveMotion. */
  softCap?: boolean;
  /** Cuánto antes (en múltiplos de 1/rigidez) se termina la «S» hacia la nota siguiente, para llegar a tiempo. */
  leadFactor?: number;
  /**
   * Como en los juegos de ritmo: la forma de la onda la pone la MELODÍA (siempre suave) y tu voz solo la aparta de
   * la barra despacio. El desvío visible (lo desafinado) pasa por su propio filtro lento (s): un vibrato, un quiebro
   * o un cambio de voz ya no hacen picos en la cabeza de la estela. 0 = como antes (desvío inmediato).
   */
  offsetTau?: number;
  /** Seguir la melodía suavizada (BallUpdate.guideMidi) en vez de la nota de cada instante (sin anticipación aparte: la curva ya va por delante). */
  useGuide?: boolean;
  /**
   * La bola ES tu voz: sube cuando cantas más agudo y baja cuando cantas más grave, sin topes ni zonas muertas. Lo
   * suave sale solo del suavizado en el tiempo (mediana, One Euro, muelles). Cerca de la nota se posa en la barra con
   * un imán que se apaga suavemente al alejarte (snap, en semitonos: a esa distancia el imán ya tira un 37 %).
   * Antes (modo juego) la bola apenas se movía con la voz: en una sesión real del usuario seguía el 33 % de sus
   * desvíos (−3 st de voz → −0,03 st de bola) y parecía que no le hacía caso.
   */
  followVoice?: boolean;
  snap?: number;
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
    return new WaveMotion(w, w, this.opts.vmax ?? 60, !!this.opts.softCap);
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
  /** La nota de ahora y cuándo empezó (para la entrada suave). */
  private noteNow: number | null = null;
  private noteAt = 0;
  /** Distancia de la voz a la nota en el fotograma anterior (¿se acerca?). */
  private lastGap: number | null = null;
  /** Cuánto va ya hacia la nota siguiente (0-1): mientras, la bola cuenta como «sobre la barra» de la actual. */
  antic = 0;
  /** Desvío visible respecto a la barra (semitonos), ya filtrado (ver offsetTau). */
  private off = 0;

  /**
   * ¿La bola cuenta como «sobre la barra» de `note` (para el acierto que se VE: dorado y relleno)? Encima (< 1 st), saliendo
   * ya hacia la siguiente, o — si tu voz YA acierta (`voiceHit`) — de camino hacia ella (a < 4 st y acercándose). Antes
   * solo encima: la bola tarda ~0,2 s en llegar y en cada nota nueva el acierto se encendía tarde (sesión real 14-nov:
   * 533 instantes cantando la nota sin que se viera, el 72 % en su primer cuarto de segundo). Una bola parada lejos de
   * la barra sigue sin contar.
   */
  onBar(note: number, voiceHit = this.scoreHit): boolean {
    if (this.y === null) return false;
    const d = note - this.y;
    if (Math.abs(d) < 1 || this.antic > 0.02) return true;
    return voiceHit && Math.abs(d) < 4 && d * this.v > 0.5;
  }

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
    this.noteNow = null;
    this.noteAt = 0;
    this.lastGap = null;
    this.off = 0;
  }

  update(u: BallUpdate): void {
    const { dt, follow } = u;
    const isVoiced = u.nowMs - follow.last.at < VOICE_HOLD_MS && follow.last.midi !== null;
    this.voiced = isVoiced;
    /** Lo que se PUNTÚA: tu voz con la mediana anti-picos, sin el suavizado del dibujo (ver más abajo). */
    let scorePitch: number | null = null;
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
      scorePitch = raw;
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
      /* Se puntúa tu voz directa, no la suavizada para dibujar: el suavizado llegaba tarde a cada nota nueva y en la
         sesión real del 14-nov (202 s) se perdieron 533 instantes en que cantabas la nota, el 72 % en su primer cuarto
         de segundo. La mediana (medianMs) y el seguidor (saltos confirmados) ya quitan los picos sueltos. */
      const hit = u.score(scorePitch);
      this.scoreHit = hit;
      if (hit) {
        this.hitFor += dt;
        this.missFor = 0;
      } else {
        this.missFor += dt;
        this.hitFor = 0;
      }
      // 18-nov: 25 ms (antes 50): en la sesión real de Babydoll el 21 % de los instantes con la nota bien cantada no se veían como acierto.
      if (!this.lock && this.hitFor > 0.025) this.lock = true;
      else if (this.lock && this.missFor > 0.16) this.lock = false;
      // Acierto visible solo con la bola sobre la barra.
      // (Saliendo ya hacia la nota siguiente también cuenta: se aparta de la barra a propósito.)
      const onBar = u.noteMidi !== null && this.onBar(u.noteMidi, hit);
      this.hit = this.lock && onBar;
    } else {
      this.scoreHit = false;
      this.hit = false;
      this.lock = false;
    }
    // El imán hacia la nota entra y sale en ~0,12 s.
    this.mag += ((this.lock ? 1 : 0) - this.mag) * (1 - Math.exp(-dt / (this.opts.magTau ?? 0.4)));
    if (u.noteMidi !== this.noteNow) {
      this.noteNow = u.noteMidi;
      this.noteAt = u.nowMs;
      this.lastGap = null;
    }
    const gap = isVoiced && this.pitch !== null && u.noteMidi !== null ? Math.abs(this.pitch - u.noteMidi) : null;
    // Entrando en la nota: la voz se acerca (o ya está) y aún no han pasado `graceMs`: la bola va a la barra.
    // Con la bola llegando a tiempo (anticipateMs), al empezar la nota se espera en la barra a que llegue la voz
    // aunque aún siga en la nota anterior (quien canta suele entrar 0,1-0,2 s tarde): si no, volvía a por ella
    // y dibujaba una «V».
    const waitOnBar = (this.opts.anticipateMs ?? 0) > 0;
    const entering =
      (this.opts.graceMs ?? 0) > 0 &&
      gap !== null &&
      u.nowMs - this.noteAt < this.opts.graceMs! &&
      gap < 7 &&
      (waitOnBar || this.lastGap === null || gap <= this.lastGap + 0.05);
    this.lastGap = gap;
    if (!(isVoiced && u.noteMidi !== null)) this.off *= Math.exp(-dt / Math.max(0.05, this.opts.offsetTau ?? 0.05));
    let target: number;
    if (this.opts.holdOnJump && follow.pendingJump !== null && this.y !== null) {
      // Un salto sin confirmar: ni hacia la altura vieja ni hacia la nueva hasta que se confirme (~60 ms).
      target = this.motion.u;
    } else if (this.opts.followVoice && isVoiced && this.pitch !== null) {
      const s = this.opts.snap ?? 0;
      const d = u.noteMidi !== null ? this.pitch - u.noteMidi : 0;
      const w = u.noteMidi !== null && s > 0 ? Math.exp(-(d * d) / (s * s)) : 0;
      target = this.pitch + (u.noteMidi !== null ? (u.noteMidi - this.pitch) * w : 0);
    } else if (entering) {
      target = this.opts.useGuide && u.guideMidi != null ? u.guideMidi : u.noteMidi!;
    } else if (isVoiced && this.pitch !== null) {
      // El imán tira solo si tu voz ya está cerca de la nota: entero hasta medio semitono, nada a partir de 1,2.
      const near = !this.opts.nearGate ? 1 : u.noteMidi === null ? 0 : Math.max(0, Math.min(1, 1 - (Math.abs(this.pitch - u.noteMidi) - 0.5) / 0.7));
      const dz = this.opts.deadzone ?? 0;
      if (dz > 0 && u.noteMidi !== null) {
        const d = this.pitch - u.noteMidi;
        const ad = Math.abs(d);
        const want = Math.max(0, ad - dz) * (this.opts.squash ?? 0.6);
        const cap = this.opts.maxOff ?? 0;
        const desired = Math.sign(d) * (cap > 0 ? Math.min(cap, want) : want);
        const tau = this.opts.offsetTau ?? 0;
        this.off = tau > 0 ? this.off + (desired - this.off) * (1 - Math.exp(-dt / tau)) : desired;
        target = (this.opts.useGuide && u.guideMidi != null ? u.guideMidi : u.noteMidi) + this.off;
      } else if (dz > 0 && this.opts.useGuide && u.guideMidi != null) {
        // En un hueco corto entre notas, la onda de la melodía sigue (no se corta en una «V»).
        target = u.guideMidi;
      } else if (dz > 0) {
        // Entre dos notas (sin barra): la bola se desliza con calma hacia la que viene y no sigue los adornos de
        // la voz (antes dibujaba una «V» en cada hueco); solo un desvío grande la mueve, y poco.
        const d = this.pitch - u.restMidi;
        target = u.restMidi + Math.sign(d) * Math.max(0, Math.abs(d) - dz * 2) * (this.opts.squash ?? 0.6) * 0.5;
      } else target = u.noteMidi !== null ? this.pitch + (u.noteMidi - this.pitch) * (this.opts.pull ?? 0.9) * this.mag * near : this.pitch;
    }
    else if (this.y !== null) target = this.motion.u;
    else target = u.restMidi;
    // Hacia la nota siguiente con tiempo: curva en «S» (suave al salir y al llegar) que termina justo al empezar
    // la nota. El muelle va algo por detrás de su objetivo (~1/rigidez): se adelanta eso para caer en el momento.
    this.antic = 0;
    const base = this.opts.anticipateMs ?? 0;
    // Solo cantando (o justo después): callado, la bola no se pone a recorrer las notas sola.
    if (base > 0 && !this.opts.useGuide && u.next && u.nowMs - follow.last.at < 600) {
      const jump = Math.abs(u.next.midi - target);
      const win = Math.min(u.next.maxLeadMs, base + (this.opts.anticipatePerSt ?? 0) * jump);
      // Lo que el muelle va por detrás de su objetivo: con dos etapas críticas en serie, ~4/rigidez para llegar casi
      // entero (antes se adelantaba solo 1/rigidez y, con un muelle blando, la bola llegaba tarde a la nota).
      const lag = ((this.opts.leadFactor ?? 1) * 1000) / (this.opts.stiffness ?? 22);
      const left = u.next.inMs - lag;
      if (win > 20 && jump > 0.05 && left < win) {
        const p = Math.max(0, Math.min(1, 1 - left / win));
        const k = p * p * (3 - 2 * p);
        target += (u.next.midi - target) * k;
        this.antic = k;
      }
    }
    this.y = this.motion.step(target, dt, 1 + (this.opts.firm ?? 0.3) * this.mag);
    this.v = this.motion.v;
  }
}

/** Función de error (Abramowitz-Stegun 7.1.26, error < 1,5·10⁻⁷). */
function erf(x: number): number {
  const s = Math.sign(x);
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return s * y;
}

/**
 * La melodía como una ONDA (lo que dibujan los juegos de cantar): en cada instante, la media de las notas cercanas
 * ponderada con una campana de `sigma` segundos centrada `lead` segundos por delante. Las notas rápidas y muy
 * pegadas se funden en una curva suave (la bola ya no salta arriba y abajo de golpe, que era lo que hacía esquinas);
 * en una nota larga se llega a su altura exacta; y como la campana va por delante, la bola sale hacia la nota
 * siguiente con tiempo y llega cuando empieza. `line`: [inicio, fin, midi] ordenadas. null si no hay notas cerca.
 */
export function melodyGuide(line: readonly (readonly number[])[], t: number, sigma = 0.12, lead = 0.1): number | null {
  if (!line.length || sigma <= 0) return null;
  const c = t + lead;
  const lo = c - 3 * sigma;
  const hi = c + 3 * sigma;
  // Primera nota que termina después de `lo` (búsqueda binaria).
  let a = 0;
  let b = line.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (line[m]![1]! <= lo) a = m + 1;
    else b = m;
  }
  const k = 1 / (sigma * Math.SQRT2);
  let w = 0;
  let sum = 0;
  for (let i = a; i < line.length; i++) {
    const n = line[i]!;
    if (n[0]! >= hi) break;
    const wi = 0.5 * (erf((n[1]! - c) * k) - erf((n[0]! - c) * k));
    w += wi;
    sum += wi * n[2]!;
  }
  return w > 1e-3 ? sum / w : null;
}
/**
 * En qué octava cantas respecto a la canción (en octavas enteras: +1 = una octava por debajo de la canción, como
 * suele cantar una voz grave). Se aprende de tus últimas lecturas (mediana) y se aplica IGUAL a todas: así tu voz
 * no salta de octava. Antes cada lectura se llevaba a la octava de la canción por separado y, con la voz justo a
 * ~7 semitonos de la nota, unas se subían 12 y otras no: la bola se «teletransportaba» 12 semitonos (sesión real
 * del usuario: voz en 51,9-53,4 con notas 59-62 → la bola de 52 a 65 en menos de medio segundo).
 */
export class OctaveShift {
  private diffs: number[] = [];
  private k: number;
  constructor(initial = 0) {
    this.k = initial;
  }
  /** Una lectura de tu voz (MIDI, sin plegar) y la nota que suena (o null). */
  feed(midi: number, note: number | null): void {
    if (note === null) return;
    this.diffs.push(note - midi);
    if (this.diffs.length > 80) this.diffs.shift();
    if (this.diffs.length < 12) return;
    const s = this.diffs.slice().sort((a, b) => a - b);
    const med = s[s.length >> 1]!;
    // Con inercia: solo cambia de octava si tu voz se aleja claramente (> 8 st) de la que se supone. Sin ella, una voz
    // a ~media octava de las notas hacía dudar entre dos octavas y la bola saltaba igual (medido en una sesión real).
    if (Math.abs(med - 12 * this.k) > 8) this.k = Math.round(med / 12);
  }
  /** Las octavas a sumar a tu voz para llevarla a la de la canción. */
  shift(): number {
    return this.k;
  }
}
