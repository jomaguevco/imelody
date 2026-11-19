/**
 * Reproductor de audio basado en Tone.js.
 *
 * Toca notas, acordes, progresiones y melodías del motor @imelody/core con
 * grabaciones de instrumentos reales (ver samples.ts) o con sintetizadores.
 * La carga de Tone.js es perezosa (dynamic import) para no romper en entornos
 * sin `window` (p. ej. SSR o Node durante el build).
 *
 * Importante sobre el audio en navegadores: el AudioContext solo puede
 * iniciarse dentro de un gesto del usuario (clic/tecla). Por eso ofrecemos
 * `attachAutoUnlock()` para desbloquearlo en la primera interacción y todas las
 * secuencias se programan con el reloj de Tone (no con setTimeout), de modo que
 * la inicialización ocurre siempre dentro del gesto que dispara la reproducción.
 */

import {
  type Pitch,
  type Chord,
  type Progression,
  type Melody,
  type Song,
  type DrumPattern,
  type DrumVoice,
  toFrequency,
  voicing,
  arrangedSections,
  STEPS_PER_BEAT,
  drumHits,
} from '@imelody/core';
import { type SampleSetId, loadSampleSet, loadedSampleSet } from './samples.js';

type ToneModule = typeof import('tone');

export interface PlayerOptions {
  tuning?: number;
  /** Instrumento inicial (id de INSTRUMENTS); por defecto, el piano. */
  oscillator?: string;
  volumeDb?: number;
}

export type AudioState = 'on' | 'error';

/** Datos públicos de un instrumento, para poblar la UI. */
export interface InstrumentInfo {
  id: string;
  label: string;
}

/**
 * Lo que comparten un sintetizador y un sampler de Tone: basta para tocar notas
 * y acordes (en Hz) sin saber cuál de los dos suena.
 */
export interface Voice {
  triggerAttackRelease(notes: number | number[], duration: number, time?: number, velocity?: number): unknown;
  triggerAttack(notes: number | number[], time?: number, velocity?: number): unknown;
  triggerRelease(notes: number | number[], time?: number): unknown;
  releaseAll(time?: number): unknown;
  volume: { value: number };
  toDestination(): Voice;
  connect(destination: import('tone').InputNode): Voice;
  dispose(): unknown;
}

type SynthFactory = (Tone: ToneModule) => import('tone').PolySynth;

type InstrumentPreset = InstrumentInfo & {
  /** Volumen específico (dB) para igualar timbres más fuertes/débiles. */
  volumeDb?: number;
} & (
    | { /** Crea el sintetizador (sin conectar a la salida). */ make: SynthFactory; samples?: undefined }
    | { /** Grabaciones del instrumento real. */ samples: SampleSetId; /** Caída al soltar, en segundos. */ release: number; make?: undefined }
  );

/**
 * Paleta de timbres: primero instrumentos grabados y después sintetizadores de
 * Tone, con su envolvente; los más brillantes (cuadrada, sierra) llevan menos
 * volumen para no destacar sobre el resto.
 */
const INSTRUMENT_PRESETS: InstrumentPreset[] = [
  // Volúmenes medidos (renderizando acordes en Electron): todos suenan parecido al piano, cuyas
  // muestras son mucho más bajas que las demás. Un limitador a la salida evita que saturen.
  { id: 'piano', label: 'Piano de cola', samples: 'piano', release: 1.2, volumeDb: -3.5 },
  { id: 'guitar-acoustic', label: 'Guitarra acústica', samples: 'guitar-acoustic', release: 1, volumeDb: -19 },
  { id: 'guitar-nylon', label: 'Guitarra clásica', samples: 'guitar-nylon', release: 1, volumeDb: -16 },
  { id: 'guitar-electric', label: 'Guitarra eléctrica', samples: 'guitar-electric', release: 0.8, volumeDb: -14 },
  { id: 'bass-electric', label: 'Bajo eléctrico', samples: 'bass-electric', release: 0.4, volumeDb: -12 },
  { id: 'violin', label: 'Violín', samples: 'violin', release: 0.5, volumeDb: -14 },
  { id: 'cello', label: 'Chelo', samples: 'cello', release: 0.6, volumeDb: -17 },
  { id: 'flute', label: 'Flauta', samples: 'flute', release: 0.4, volumeDb: -18 },
  { id: 'harmonium', label: 'Armonio', samples: 'harmonium', release: 0.5, volumeDb: -14 },
  {
    id: 'triangle',
    label: 'Sintetizador · suave',
    make: (T) => new T.PolySynth(T.Synth, {
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.02, decay: 0.15, sustain: 0.5, release: 0.6 },
    }),
  },
  {
    id: 'sine',
    label: 'Sintetizador · seno',
    make: (T) => new T.PolySynth(T.Synth, {
      oscillator: { type: 'sine' },
      envelope: { attack: 0.03, decay: 0.2, sustain: 0.6, release: 0.8 },
    }),
  },
  {
    id: 'sawtooth',
    label: 'Sintetizador · sierra',
    volumeDb: -13,
    make: (T) => new T.PolySynth(T.Synth, {
      oscillator: { type: 'sawtooth' },
      envelope: { attack: 0.06, decay: 0.2, sustain: 0.7, release: 0.7 },
    }),
  },
  {
    id: 'square',
    label: 'Sintetizador · retro',
    volumeDb: -16,
    make: (T) => new T.PolySynth(T.Synth, {
      oscillator: { type: 'square' },
      envelope: { attack: 0.01, decay: 0.1, sustain: 0.4, release: 0.3 },
    }),
  },
  {
    id: 'fm',
    label: 'Sintetizador · campana',
    volumeDb: -11,
    make: (T) => new T.PolySynth(T.FMSynth, {
      harmonicity: 3,
      modulationIndex: 10,
      envelope: { attack: 0.01, decay: 0.4, sustain: 0.1, release: 1.2 },
    }),
  },
  {
    id: 'am',
    label: 'Sintetizador · órgano',
    volumeDb: -9,
    make: (T) => new T.PolySynth(T.AMSynth, {
      harmonicity: 2,
      envelope: { attack: 0.02, decay: 0.1, sustain: 0.9, release: 0.4 },
    }),
  },
];

const INSTRUMENT_MAP: Record<string, InstrumentPreset> = Object.fromEntries(
  INSTRUMENT_PRESETS.map((p) => [p.id, p]),
);

/**
 * Cómo suena una progresión (14-nov: «que las progresiones sean rasgueos, más vivos, o que me dé elección»).
 * Los rasgueos tocan cuerda a cuerda (abajo: de la grave a la aguda; arriba: solo las agudas, al revés y más
 * suave), con acentos y un poco de variación humana; el arpegio es un punteo p-i-m-a.
 */
export type ProgressionStyle = 'pop' | 'balada' | 'rock' | 'reggae' | 'arpegio' | 'bloque';
export const PROGRESSION_STYLES: { id: ProgressionStyle; label: string; hint: string }[] = [
  { id: 'pop', label: 'Rasgueo pop', hint: 'Abajo, abajo-arriba, arriba-abajo-arriba: el de la mayoría de canciones' },
  { id: 'balada', label: 'Balada', hint: 'Rasgueo suave y abierto, deja sonar las cuerdas' },
  { id: 'rock', label: 'Rock', hint: 'Corcheas hacia abajo con acento en cada pulso' },
  { id: 'reggae', label: 'Reggae / ska', hint: 'Golpes cortos a contratiempo' },
  { id: 'arpegio', label: 'Arpegio', hint: 'Punteado nota a nota (bajo y luego las agudas)' },
  { id: 'bloque', label: 'Acorde entero', hint: 'Cada acorde de golpe, como antes' },
];
/** Patrones en corcheas (8 por compás): A = abajo, R = arriba, a = abajo corto (apagado), · = nada. */
const STRUM_PATTERNS: Record<Exclude<ProgressionStyle, 'arpegio' | 'bloque'>, string> = {
  pop: 'A·AR·RAR',
  balada: 'A···A·R·',
  rock: 'AAAAAAAA',
  reggae: '·a·a·a·a',
};

export const DEFAULT_INSTRUMENT = 'piano';
/** Si las muestras de un instrumento no cargan, suena este sintetizador en su lugar. */
const FALLBACK_SYNTH = 'triangle';

/** Lista de instrumentos disponibles (id + etiqueta) para la interfaz. */
export const INSTRUMENTS: InstrumentInfo[] = INSTRUMENT_PRESETS.map(({ id, label }) => ({ id, label }));

const presetOf = (id: string): InstrumentPreset => INSTRUMENT_MAP[id] ?? INSTRUMENT_MAP[DEFAULT_INSTRUMENT]!;

/**
 * Deja listas las grabaciones de un instrumento (no hace nada con los
 * sintetizadores). Si no se pueden cargar, el instrumento sonará con un
 * sintetizador: la promesa no falla.
 */
export async function prepareInstrument(id: string): Promise<void> {
  const preset = presetOf(id);
  if (!preset.samples) return;
  // El piano tiene además sus capas suave y fuerte (si faltan, suena con la media).
  if (preset.samples === 'piano') await Promise.all((['piano-soft', 'piano-loud'] as const).map((l) => loadSampleSet(l).catch(() => null)));
  try {
    await loadSampleSet(preset.samples);
  } catch (err) {
    console.warn(`[iMelody] Sin muestras de ${preset.label}; suena un sintetizador.`, err);
  }
}

/**
 * Crea (sin conectar a la salida) la voz de un instrumento, con su volumen. Los
 * instrumentos grabados necesitan `prepareInstrument` antes; si sus muestras no
 * están cargadas, devuelve un sintetizador.
 */
export function buildInstrument(Tone: ToneModule, id: string): Voice {
  let preset = presetOf(id);
  let voice: Voice;
  const buffers = preset.samples ? loadedSampleSet(preset.samples) : null;
  if (preset.samples === 'piano' && buffers) {
    voice = buildGrandPiano(Tone, buffers, preset.release);
  } else if (preset.samples && buffers) {
    voice = new Tone.Sampler({ urls: buffers, release: preset.release, attack: 0 }) as unknown as Voice;
  } else {
    if (!preset.make) preset = INSTRUMENT_MAP[FALLBACK_SYNTH]!;
    voice = preset.make!(Tone) as unknown as Voice;
  }
  voice.volume.value = preset.volumeDb ?? -8;
  return adapted(id, voice);
}

/**
 * Piano de cola «con vida» (18-nov). Antes: una sola capa de muestras, todas las notas con la misma fuerza y sin sala
 * → sonaba plano. Ahora:
 *  - tres capas grabadas (suave v4, media, fuerte v12 del Salamander): una nota suave es más oscura y redonda, una
 *    fuerte más brillante, como en un piano real; entre capas se mezclan las dos vecinas;
 *  - la fuerza también cambia el volumen con una curva de oído (no lineal);
 *  - un poco de cuerpo en los graves y una sala (reverberación corta de auditorio) para que las notas respiren.
 */
function buildGrandPiano(Tone: ToneModule, mid: Record<string, AudioBuffer>, release: number): Voice {
  const soft = loadedSampleSet('piano-soft');
  const loud = loadedSampleSet('piano-loud');
  const mk = (urls: Record<string, AudioBuffer>) => new Tone.Sampler({ urls, release, attack: 0 });
  const layers = { soft: soft ? mk(soft) : null, mid: mk(mid), loud: loud ? mk(loud) : null };
  const head = new Tone.Volume(0);
  const body = new Tone.EQ3({ low: 1.5, mid: 0, high: -0.5, lowFrequency: 220, highFrequency: 4200 });
  const reverb = new Tone.Reverb({ decay: 2.4, preDelay: 0.018, wet: 0.2 });
  for (const l of Object.values(layers)) l?.connect(head);
  head.chain(body, reverb);
  /** Capas que suenan para una fuerza y con qué peso (las vecinas se mezclan). */
  const blend = (v: number): [import('tone').Sampler, number][] => {
    const out: [import('tone').Sampler, number][] = [];
    if (!layers.soft || !layers.loud) return [[layers.mid, 1]];
    if (v < 0.35) out.push([layers.soft, 1]);
    else if (v < 0.55) {
      const k = (v - 0.35) / 0.2;
      out.push([layers.soft, 1 - k], [layers.mid, k]);
    } else if (v < 0.72) out.push([layers.mid, 1]);
    else if (v < 0.88) {
      const k = (v - 0.72) / 0.16;
      out.push([layers.mid, 1 - k], [layers.loud, k]);
    } else out.push([layers.loud, 1]);
    return out.filter(([, w]) => w > 0.02);
  };
  // Las capas están grabadas a distinto volumen (suave −4 dB, fuerte +4 dB respecto a la media): la curva lo compensa
  // en parte para que la fuerza suene progresiva y no a saltos.
  const gainOf = (v: number, layer: import('tone').Sampler) => {
    const comp = layer === layers.soft ? 1.35 : layer === layers.loud ? 0.75 : 1;
    return Math.min(1, comp * (0.18 + 0.82 * Math.pow(Math.max(0, Math.min(1, v)), 1.6)));
  };
  const all = () => Object.values(layers).filter((l): l is import('tone').Sampler => !!l);
  const voice: Voice = {
    triggerAttackRelease: (n, d, t, v = 0.7) => {
      for (const [l, w] of blend(v)) l.triggerAttackRelease(n as never, d, t, gainOf(v, l) * w);
      return voice;
    },
    triggerAttack: (n, t, v = 0.7) => {
      for (const [l, w] of blend(v)) l.triggerAttack(n as never, t, gainOf(v, l) * w);
      return voice;
    },
    triggerRelease: (n, t) => {
      for (const l of all()) l.triggerRelease(n as never, t);
      return voice;
    },
    releaseAll: (t) => {
      for (const l of all()) l.releaseAll(t);
      return voice;
    },
    get volume() {
      return head.volume;
    },
    toDestination: () => {
      reverb.toDestination();
      return voice;
    },
    connect: (dest) => {
      reverb.connect(dest);
      return voice;
    },
    dispose: () => {
      for (const l of all()) l.dispose();
      head.dispose();
      body.dispose();
      reverb.dispose();
    },
  };
  return voice;
}

/** Sol 3 (MIDI 55): por encima, una nota de bajo ya no suena a bajo. */
const BASS_TOP_HZ = 196;
/** Sol 2: la raíz de un acorde, donde la toca un bajista. */
const BASS_ROOT_TOP_HZ = 98;

/**
 * Lo que de verdad toca un instrumento cuando se le pide algo (frecuencias en Hz). Un bajo no
 * rasguea acordes ni toca en la octava del piano: de un acorde da la nota más grave, y todo baja
 * de octava hasta su registro. Los demás tocan lo que se les pide.
 */
export function adaptForInstrument(id: string, freqs: number[]): number[] {
  if (presetOf(id).samples !== 'bass-electric' || !freqs.length) return freqs;
  let f = Math.min(...freqs);
  const top = freqs.length > 1 ? BASS_ROOT_TOP_HZ : BASS_TOP_HZ;
  while (f > top) f /= 2;
  return [f];
}

/** Lo mismo con notas MIDI (para quien programa audio sin Tone). */
export function adaptMidisForInstrument(id: string, midis: number[]): number[] {
  return adaptForInstrument(id, midis.map((m) => 440 * Math.pow(2, (m - 69) / 12))).map((f) => Math.round(69 + 12 * Math.log2(f / 440)));
}

/** Envuelve una voz para que toque como su instrumento (ver adaptForInstrument). */
function adapted(id: string, voice: Voice): Voice {
  if (presetOf(id).samples !== 'bass-electric') return voice;
  const fit = (n: number | number[]) => adaptForInstrument(id, Array.isArray(n) ? n : [n]);
  const wrapper: Voice = {
    triggerAttackRelease: (n, d, t, v) => voice.triggerAttackRelease(fit(n), d, t, v),
    triggerAttack: (n, t, v) => voice.triggerAttack(fit(n), t, v),
    triggerRelease: (n, t) => voice.triggerRelease(fit(n), t),
    releaseAll: (t) => voice.releaseAll(t),
    get volume() {
      return voice.volume;
    },
    toDestination: () => {
      voice.toDestination();
      return wrapper;
    },
    connect: (dest) => {
      voice.connect(dest);
      return wrapper;
    },
    dispose: () => voice.dispose(),
  };
  return wrapper;
}

/**
 * La salida común: un limitador antes de los altavoces, para que un acorde de muchas notas
 * grabadas no sature (sonaría distorsionado).
 */
export function buildOutput(Tone: ToneModule): import('tone').Limiter {
  return new Tone.Limiter(-1).toDestination();
}

/** Muestras del instrumento (si es grabado), para quien programa audio sin Tone. */
export function sampleSetOf(id: string): SampleSetId | null {
  return presetOf(id).samples ?? null;
}

/** Tipo del disparador de una voz de batería: programa el golpe en un instante. */
export type DrumTrigger = (time: number) => void;

/** Construye un kit de percusión conectado a la salida y sus disparadores. */
export function buildDrumKit(T: ToneModule): {
  kit: Record<DrumVoice, DrumTrigger>;
  synths: { dispose(): void }[];
} {
  const kick = new T.MembraneSynth({ octaves: 5, pitchDecay: 0.05, envelope: { attack: 0.001, decay: 0.4, sustain: 0 } }).toDestination();
  const tom = new T.MembraneSynth({ octaves: 3, pitchDecay: 0.1, envelope: { attack: 0.001, decay: 0.3, sustain: 0 } }).toDestination();
  const noise = (decay: number, volumeDb: number) => {
    const s = new T.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay, sustain: 0 } }).toDestination();
    s.volume.value = volumeDb;
    return s;
  };
  const snare = noise(0.2, -9);
  const clap = noise(0.12, -8);
  const hihat = noise(0.03, -15);
  const openhat = noise(0.35, -17);
  kick.volume.value = 2;
  tom.volume.value = -2;

  return {
    kit: {
      kick: (t) => kick.triggerAttackRelease('C1', '8n', t),
      tom: (t) => tom.triggerAttackRelease('A1', '8n', t),
      snare: (t) => snare.triggerAttackRelease('8n', t),
      clap: (t) => clap.triggerAttackRelease('16n', t),
      hihat: (t) => hihat.triggerAttackRelease('32n', t),
      openhat: (t) => openhat.triggerAttackRelease('8n', t),
    },
    synths: [kick, tom, snare, clap, hihat, openhat],
  };
}

export class Player {
  private tone: ToneModule | null = null;
  private synth: Voice | null = null;
  /** Limitador por el que sale todo lo que toca el reproductor. */
  private output: import('tone').Limiter | null = null;
  /** Voces de otros instrumentos pedidas para una reproducción concreta (p. ej. una tablatura de bajo). */
  private extraVoices = new Map<string, Voice>();
  private started = false;
  private startPromise: Promise<void> | null = null;
  private listeners = new Set<(state: AudioState) => void>();
  /** Último error de audio, para que la UI pueda mostrarlo. */
  lastError: string | null = null;

  // --- Metrónomo (scheduler propio, independiente del Transport) ---
  private metroSynth: import('tone').Synth | null = null;
  private metroTimer: ReturnType<typeof setInterval> | null = null;
  private metroNextTime = 0;
  private metroBeat = 0;
  private metroBpm = 120;
  private metroBeatsPerBar = 4;
  private metroOnBeat: ((beat: number, accent: boolean) => void) | null = null;

  // --- Batería (kit creado de forma perezosa) ---
  private drumKit: Record<DrumVoice, (time: number) => void> | null = null;
  private drumSynths: { dispose(): void }[] = [];

  /** Volumen general (ganancia 0–1); se aplica a la salida de Tone. */
  private masterGain = 1;

  /** Instrumento actual; se aplica al (re)construir el sintetizador. */
  private instrumentId: string;

  constructor(private options: PlayerOptions = {}) {
    this.instrumentId =
      options.oscillator && INSTRUMENT_MAP[options.oscillator]
        ? options.oscillator
        : DEFAULT_INSTRUMENT;
    // Las grabaciones se cargan ya, para que el primer clic suene sin esperar.
    void prepareInstrument(this.instrumentId);
  }

  /** ¿El contexto de audio está listo y sonando? */
  get ready(): boolean {
    return this.started;
  }

  /**
   * Se suscribe a los cambios de estado real del audio (listo / error). Útil
   * para que la UI refleje si el sonido está realmente activo, incluso cuando
   * se desbloquea solo en la primera interacción del usuario. Devuelve una
   * función para cancelar la suscripción; llama de inmediato si ya está listo.
   */
  onState(cb: (state: AudioState) => void): () => void {
    this.listeners.add(cb);
    if (this.started) cb('on');
    return () => this.listeners.delete(cb);
  }

  private emit(state: AudioState): void {
    for (const l of this.listeners) l(state);
  }

  /**
   * Inicializa el contexto de audio. Idempotente y seguro de llamar varias
   * veces (incluso en paralelo). Debe invocarse desde un gesto del usuario.
   */
  async start(): Promise<void> {
    if (this.started) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.doStart();
    return this.startPromise;
  }

  private async doStart(): Promise<void> {
    try {
      const Tone = (this.tone ??= await import('tone'));
      await Tone.start();
      // Si el contexto sigue suspendido, forzamos la reanudación.
      const ctx = Tone.getContext().rawContext as unknown as AudioContext;
      if (ctx.state !== 'running') {
        await ctx.resume();
      }
      await this.buildSynth();
      this.applyMasterGain();
      this.started = true;
      this.lastError = null;
      this.emit('on');
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.startPromise = null;
      this.emit('error');
      throw err;
    }
  }

  /**
   * Engancha un listener que desbloquea el audio en la primera interacción del
   * usuario (clic o tecla). Devuelve una función para desengancharlo.
   */
  attachAutoUnlock(target: Document | HTMLElement = document): () => void {
    const handler = () => {
      this.start().catch(() => {/* se reintenta en el siguiente gesto */});
    };
    target.addEventListener('pointerdown', handler);
    target.addEventListener('keydown', handler);
    return () => {
      target.removeEventListener('pointerdown', handler);
      target.removeEventListener('keydown', handler);
    };
  }

  private freq(p: Pitch): number {
    return toFrequency(p, this.options.tuning ?? 440);
  }

  private get transport() {
    return this.tone!.getTransport();
  }

  /** Detiene y vacía el Transport, dejándolo listo para una nueva secuencia. */
  private resetTransport(): void {
    const t = this.transport;
    t.stop();
    t.cancel();
    t.position = 0;
    this.synth?.releaseAll();
    for (const v of this.extraVoices.values()) v.releaseAll();
  }

  /**
   * Por dónde va la secuencia que suena (melodía, tablatura, partitura…), en segundos desde su
   * inicio; null si no suena ninguna. Sirve para que la vista avance a la par del sonido.
   */
  get sequencePosition(): number | null {
    if (!this.tone) return null;
    const t = this.transport;
    return t.state === 'started' ? t.seconds : null;
  }

  /** Arranca el Transport y programa su parada automática tras `seconds`. */
  private runTransport(seconds: number): number {
    const t = this.transport;
    t.scheduleOnce(() => t.stop(), seconds + 0.2);
    t.start();
    return seconds;
  }

  /**
   * Reproduce alturas simultáneas durante `seconds` (one-shot inmediato).
   * No interrumpe una secuencia en curso: sirve para previsualizar notas/acordes.
   */
  async playPitches(pitches: Pitch[], seconds = 1, opts: { instrument?: string } = {}): Promise<void> {
    await this.start();
    const voice = await this.voiceFor(opts.instrument);
    voice.triggerAttackRelease(pitches.map((p) => this.freq(p)), seconds);
  }

  /** Reproduce un acorde (genera un voicing si no se pasa uno concreto). */
  async playChord(chord: Chord, seconds = 1, baseOctave = 4, opts: { instrument?: string } = {}): Promise<void> {
    await this.playPitches(voicing(chord, baseOctave), seconds, opts);
  }

  /**
   * Ataca una nota y la mantiene sonando hasta que se llame a `noteOff`.
   * Pensado para tocar en vivo (teclado MIDI o teclado en pantalla), donde la
   * duración la decide el intérprete. `velocity` va de 0 a 1.
   */
  async noteOn(pitch: Pitch, velocity = 0.8): Promise<void> {
    await this.start();
    this.synth!.triggerAttack(this.freq(pitch), undefined, velocity);
  }

  /** Suelta una nota previamente atacada con `noteOn`. */
  noteOff(pitch: Pitch): void {
    this.synth?.triggerRelease(this.freq(pitch));
  }

  /** Construye la voz del instrumento actual (cargando sus grabaciones) y la conecta a la salida. */
  private async buildSynth(): Promise<void> {
    await prepareInstrument(this.instrumentId);
    this.synth = buildInstrument(this.tone!, this.instrumentId).connect(this.out());
  }

  private out(): import('tone').Limiter {
    return (this.output ??= buildOutput(this.tone!));
  }

  /**
   * Voz para una reproducción: la del instrumento elegido o, si se pide otro
   * (una tablatura de bajo suena a bajo), una aparte que se guarda para la próxima vez.
   */
  private async voiceFor(id?: string): Promise<Voice> {
    if (!id || id === this.instrumentId) return this.synth!;
    let voice = this.extraVoices.get(id);
    if (!voice) {
      await prepareInstrument(id);
      voice = buildInstrument(this.tone!, id).connect(this.out());
      this.extraVoices.set(id, voice);
    }
    return voice;
  }

  /** Volumen general de todo lo que toca el reproductor (ganancia 0–1). */
  setMasterGain(gain: number): void {
    this.masterGain = Math.max(0, Math.min(1, gain));
    this.applyMasterGain();
  }

  private applyMasterGain(): void {
    if (!this.tone) return;
    const dest = this.tone.getDestination();
    dest.mute = this.masterGain <= 0.0001;
    if (!dest.mute) dest.volume.rampTo(20 * Math.log10(this.masterGain), 0.05);
  }

  /** Instrumento actual (id). */
  get instrument(): string {
    return this.instrumentId;
  }

  /**
   * Cambia el timbre. Si el audio ya está activo, reconstruye el sintetizador al
   * vuelo (soltando lo que sonara); si no, se aplicará al iniciarse.
   */
  async setInstrument(id: string): Promise<void> {
    this.instrumentId = id;
    if (!this.started || !this.tone) {
      void prepareInstrument(id);
      return;
    }
    await prepareInstrument(id);
    if (this.instrumentId !== id) return; // se eligió otro mientras cargaba
    const old = this.synth;
    this.synth = buildInstrument(this.tone, id).connect(this.out());
    old?.releaseAll();
    old?.dispose();
  }

  // --- Batería ---------------------------------------------------------------

  /** Crea el kit de percusión la primera vez que se necesita. */
  private ensureDrumKit(): void {
    if (this.drumKit || !this.tone) return;
    const { kit, synths } = buildDrumKit(this.tone);
    this.drumKit = kit;
    this.drumSynths = synths;
  }

  private triggerDrum(voice: DrumVoice, time: number): void {
    this.drumKit?.[voice]?.(time);
  }

  /** Programa los golpes de un patrón, en bucle, dentro de una sección. */
  private scheduleDrums(
    pattern: DrumPattern,
    offsetBeats: number,
    sectionDurBeats: number,
    secPerBeat: number,
  ): void {
    for (const { voice, beat } of drumHits(pattern, sectionDurBeats)) {
      this.transport.schedule((time) => this.triggerDrum(voice, time), (offsetBeats + beat) * secPerBeat);
    }
  }

  /**
   * Previsualiza un patrón de batería solo (repetido `bars` compases). Cancela
   * cualquier reproducción secuenciada anterior. Devuelve la duración en segundos.
   */
  async playDrumPattern(pattern: DrumPattern, bpm = 120, bars = 2): Promise<number> {
    await this.start();
    this.ensureDrumKit();
    this.resetTransport();
    const secPerBeat = 60 / bpm;
    const totalBeats = bars * (pattern.steps / STEPS_PER_BEAT);
    for (const { voice, beat } of drumHits(pattern, totalBeats)) {
      this.transport.schedule((time) => this.triggerDrum(voice, time), beat * secPerBeat);
    }
    return this.runTransport(totalBeats * secPerBeat);
  }

  /**
   * Reproduce una secuencia de alturas individuales, una tras otra. Cancela
   * cualquier reproducción secuenciada anterior (no se solapan).
   */
  async playNoteSequence(pitches: Pitch[], secondsEach = 0.45, opts: { instrument?: string } = {}): Promise<number> {
    await this.start();
    const voice = await this.voiceFor(opts.instrument);
    this.resetTransport();
    pitches.forEach((p, i) => {
      this.transport.schedule((time) => {
        voice.triggerAttackRelease(this.freq(p), secondsEach * 0.92, time);
      }, i * secondsEach);
    });
    return this.runTransport(pitches.length * secondsEach);
  }

  /** Reproduce una secuencia de acordes, uno tras otro (cancela la anterior). */
  async playChordSequence(
    chords: Chord[],
    secondsEach = 0.6,
    baseOctave = 4,
    opts: { instrument?: string } = {},
  ): Promise<number> {
    await this.start();
    const voice = await this.voiceFor(opts.instrument);
    this.resetTransport();
    chords.forEach((chord, i) => {
      const freqs = voicing(chord, baseOctave).map((p) => this.freq(p));
      this.transport.schedule((time) => {
        voice.triggerAttackRelease(freqs, secondsEach * 0.92, time);
      }, i * secondsEach);
    });
    return this.runTransport(chords.length * secondsEach);
  }

  /**
   * Una progresión tocada con un estilo (rasgueo, arpegio o en bloque): un compás de `beatsPerChord` pulsos por
   * acorde a `bpm`. Devuelve la duración total en segundos.
   */
  async playProgressionStyled(
    chords: Chord[],
    bpm: number,
    style: ProgressionStyle = 'pop',
    opts: { beatsPerChord?: number; instrument?: string } = {},
  ): Promise<number> {
    if (style === 'bloque') return this.playChordSequence(chords, (60 / bpm) * (opts.beatsPerChord ?? 2), 4, opts);
    await this.start();
    const voice = await this.voiceFor(opts.instrument);
    this.resetTransport();
    const beat = 60 / bpm;
    const bar = beat * (opts.beatsPerChord ?? 4);
    const eighth = bar / 8;
    const jitter = (ms: number) => ((Math.random() * 2 - 1) * ms) / 1000;
    chords.forEach((chord, ci) => {
      // Las «cuerdas»: la fundamental una octava abajo (el bajo) y el acorde encima, de grave a agudo.
      const upper = voicing(chord, 4).map((p) => this.freq(p)).sort((a, b) => a - b);
      let bass = upper[0]!;
      while (bass > 165) bass /= 2;
      const strings = [bass, ...upper.filter((f) => f > bass * 1.01)];
      const t0 = ci * bar;
      if (style === 'arpegio') {
        // p (bajo) · i · m · a · m · i ... en corcheas.
        const top = strings.slice(1);
        const order = [-1, 0, 1, 2, 1, 0, 1, 2].map((k) => (k < 0 || !top.length ? strings[0]! : top[k % top.length]!));
        order.forEach((f, j) => {
          const at = t0 + j * eighth + jitter(6);
          this.transport.schedule((time) => voice.triggerAttackRelease(f, eighth * (j === 0 ? 8 : 4), time, j === 0 ? 0.85 : 0.6 + Math.random() * 0.1), Math.max(0, at));
        });
        return;
      }
      const pat = STRUM_PATTERNS[style];
      const hits = [...pat].map((c, j) => ({ c, j })).filter((h) => h.c !== '·');
      hits.forEach(({ c, j }, k) => {
        const next = hits[k + 1]?.j ?? 8;
        const ring = c === 'a' ? eighth * 0.45 : (next - j) * eighth * 1.1 + (k === hits.length - 1 ? eighth : 0);
        const down = c !== 'R';
        const set = down ? strings : strings.slice(-Math.min(4, strings.length)).reverse();
        const accent = j % 2 === 0 ? (j % 4 === 0 ? 1 : 0.88) : 0.7;
        const base = (style === 'balada' ? 0.6 : style === 'rock' ? 0.8 : 0.72) * accent * (down ? 1 : 0.8);
        // Velocidad del rasgueo: ~10 ms entre cuerdas hacia abajo, algo más rápido hacia arriba.
        const gap = (down ? 0.011 : 0.008) * (style === 'balada' ? 1.6 : 1);
        const at = t0 + j * eighth + jitter(7);
        set.forEach((f, si) => {
          const v = Math.min(1, base * (0.92 + Math.random() * 0.16));
          this.transport.schedule((time) => voice.triggerAttackRelease(f, Math.max(0.08, ring - si * gap), time, v), Math.max(0, at + si * gap));
        });
      });
    });
    return this.runTransport(chords.length * bar + beat);
  }

  /** Reproduce una progresión (cada acorde dura `secondsPerChord`). */
  async playProgression(
    progression: Progression,
    secondsPerChord = 1,
    baseOctave = 4,
    opts: { instrument?: string } = {},
  ): Promise<number> {
    return this.playChordSequence(progression.chords, secondsPerChord, baseOctave, opts);
  }

  /**
   * Reproduce una melodía a un tempo dado (BPM). Si se pasa una progresión en
   * `opts`, la acompaña con sus acordes en la misma sesión (sin solaparse con
   * reproducciones anteriores). Devuelve la duración total en segundos.
   */
  async playMelody(
    melody: Melody,
    bpm = 120,
    opts: { progression?: Progression; baseOctave?: number; instrument?: string } = {},
  ): Promise<number> {
    await this.start();
    const voice = await this.voiceFor(opts.instrument);
    this.resetTransport();
    const secPerBeat = 60 / bpm;
    let end = 0;

    for (const note of melody.notes) {
      const f = this.freq(note.pitch);
      const dur = note.duration * secPerBeat * 0.95;
      this.transport.schedule((time) => {
        voice.triggerAttackRelease(f, dur, time);
      }, note.start * secPerBeat);
      end = Math.max(end, (note.start + note.duration) * secPerBeat);
    }

    const prog = opts.progression;
    if (prog && prog.chords.length > 0) {
      const totalBeats = melody.bars * melody.beatsPerBar;
      const perChord = totalBeats / prog.chords.length;
      prog.chords.forEach((chord, i) => {
        const freqs = voicing(chord, opts.baseOctave ?? 4).map((p) => this.freq(p));
        const dur = perChord * secPerBeat * 0.95;
        this.transport.schedule((time) => {
          voice.triggerAttackRelease(freqs, dur, time);
        }, i * perChord * secPerBeat);
      });
      end = Math.max(end, totalBeats * secPerBeat);
    }

    return this.runTransport(end);
  }

  /**
   * Toca una interpretación: cada nota con su momento, su duración (ya alargada por el pedal) y su fuerza, en segundos
   * desde ahora. Es lo que usan las partituras para sonar «tocadas» y no a metrónomo. Devuelve la duración total.
   */
  async playPerformance(notes: { midi: number; start: number; duration: number; velocity: number }[], opts: { instrument?: string } = {}): Promise<number> {
    await this.start();
    const voice = await this.voiceFor(opts.instrument);
    this.resetTransport();
    let end = 0;
    for (const n of notes) {
      const f = 440 * Math.pow(2, (n.midi - 69) / 12);
      const d = Math.max(0.05, n.duration);
      const v = Math.max(0.05, Math.min(1, n.velocity));
      this.transport.schedule((time) => {
        voice.triggerAttackRelease(f, d, time, v);
      }, Math.max(0, n.start));
      end = Math.max(end, n.start + d);
    }
    return this.runTransport(end + 1.2);
  }

  /**
   * Reproduce una canción completa siguiendo su arreglo: acordes y melodías de
   * cada sección, encadenadas al tempo de la canción. Usa el Transport de Tone,
   * de modo que `stop()` cancela también lo que quede programado.
   * Devuelve la duración total en segundos.
   */
  async playSong(song: Song, baseOctave = 4): Promise<number> {
    await this.start();
    this.resetTransport();
    const secPerBeat = 60 / song.tempo;
    let beatOffset = 0;

    for (const section of arrangedSections(song)) {
      let slotBeat = beatOffset;
      for (const slot of section.chords) {
        const freqs = voicing(slot.chord, baseOctave).map((p) => this.freq(p));
        const dur = slot.beats * secPerBeat * 0.95;
        this.transport.schedule((time) => {
          this.synth!.triggerAttackRelease(freqs, dur, time);
        }, slotBeat * secPerBeat);
        slotBeat += slot.beats;
      }
      for (const melody of section.melodies) {
        for (const n of melody.notes) {
          const f = this.freq(n.pitch);
          const dur = n.duration * secPerBeat * 0.95;
          this.transport.schedule((time) => {
            this.synth!.triggerAttackRelease(f, dur, time);
          }, (beatOffset + n.start) * secPerBeat);
        }
      }
      const chordBeats = section.chords.reduce((s, c) => s + c.beats, 0);
      const melodyBeats = section.melodies.reduce(
        (max, m) => Math.max(max, m.bars * m.beatsPerBar),
        0,
      );
      const sectionDur = Math.max(chordBeats, melodyBeats);
      if (section.drums && sectionDur > 0) {
        this.ensureDrumKit();
        this.scheduleDrums(section.drums, beatOffset, sectionDur, secPerBeat);
      }
      beatOffset += sectionDur;
    }

    return this.runTransport(beatOffset * secPerBeat);
  }

  /** Detiene toda la reproducción secuenciada (no afecta al metrónomo). */
  stop(): void {
    if (this.tone) this.resetTransport();
  }

  // --- Metrónomo --------------------------------------------------------------

  /** ¿El metrónomo está sonando? */
  get metronomeRunning(): boolean {
    return this.metroTimer !== null;
  }

  /**
   * Arranca un metrónomo de clic constante, acentuando el primer pulso de cada
   * compás. Usa un planificador de "look-ahead" sobre el reloj del audio (no el
   * Transport), así convive con la reproducción sin solaparse ni detenerse.
   * `onBeat` se invoca sincronizado al audio (vía Tone.Draw) para animar la UI.
   * Si ya está sonando, solo actualiza tempo/compás.
   */
  async startMetronome(opts: {
    bpm: number;
    beatsPerBar?: number;
    onBeat?: (beat: number, accent: boolean) => void;
  }): Promise<void> {
    await this.start();
    this.metroBpm = opts.bpm;
    this.metroBeatsPerBar = opts.beatsPerBar ?? 4;
    this.metroOnBeat = opts.onBeat ?? null;
    if (this.metroTimer !== null) return; // ya sonando: solo se actualizan params

    const Tone = this.tone!;
    if (!this.metroSynth) {
      this.metroSynth = new Tone.Synth({
        oscillator: { type: 'square' },
        envelope: { attack: 0.001, decay: 0.02, sustain: 0, release: 0.02 },
      }).toDestination();
      this.metroSynth.volume.value = -6;
    }
    this.metroBeat = 0;
    this.metroNextTime = Tone.getContext().currentTime + 0.12;
    this.metroTimer = setInterval(() => this.scheduleClicks(), 25);
  }

  /** Cambia tempo y compás del metrónomo en marcha (sin reiniciar el clic). */
  updateMetronome(bpm: number, beatsPerBar: number): void {
    this.metroBpm = bpm;
    this.metroBeatsPerBar = beatsPerBar;
  }

  /** Detiene el metrónomo. */
  stopMetronome(): void {
    if (this.metroTimer !== null) {
      clearInterval(this.metroTimer);
      this.metroTimer = null;
    }
    this.metroOnBeat = null;
  }

  /** Programa los clics que caen dentro de la ventana de look-ahead. */
  private scheduleClicks(): void {
    const Tone = this.tone;
    if (!Tone || !this.metroSynth) return;
    const now = Tone.getContext().currentTime;
    while (this.metroNextTime < now + 0.2) {
      const secPerBeat = 60 / this.metroBpm;
      const beat = ((this.metroBeat % this.metroBeatsPerBar) + this.metroBeatsPerBar) % this.metroBeatsPerBar;
      const accent = beat === 0;
      const time = this.metroNextTime;
      this.metroSynth.triggerAttackRelease(accent ? 1760 : 1320, 0.03, time, accent ? 1 : 0.6);
      if (this.metroOnBeat) {
        const cb = this.metroOnBeat;
        Tone.getDraw().schedule(() => cb(beat, accent), time);
      }
      this.metroNextTime += secPerBeat;
      this.metroBeat++;
    }
  }

  dispose(): void {
    this.stop();
    this.stopMetronome();
    this.metroSynth?.dispose();
    this.metroSynth = null;
    for (const s of this.drumSynths) s.dispose();
    this.drumSynths = [];
    this.drumKit = null;
    this.synth?.dispose();
    this.synth = null;
    for (const v of this.extraVoices.values()) v.dispose();
    this.extraVoices.clear();
    this.output?.dispose();
    this.output = null;
    this.started = false;
    this.startPromise = null;
  }
}
