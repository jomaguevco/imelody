/**
 * Entrada de audio en directo: guitarra por la interfaz de sonido → muestras crudas.
 *
 * Desactiva el procesado de voz del navegador (cancelación de eco, supresión de
 * ruido, ganancia automática), que destrozaría la señal para analizarla, y lee cada
 * canal por separado: en una interfaz estéreo la guitarra suele estar solo en un
 * canal, y mezclarlo con otra entrada añadiría ruido y quitaría nivel.
 */

export interface AudioInputDevice {
  id: string;
  label: string;
}

/** Qué canal analizar: el más fuerte automáticamente o uno concreto. */
export type InputChannel = 'auto' | 0 | 1;

export interface LiveFrame {
  /** Últimas muestras del canal elegido. El búfer se reutiliza: no lo guardes. */
  samples: Float32Array;
  sampleRate: number;
  /** Pico del frame en dBFS: indica si la ganancia de la interfaz es correcta. */
  peakDb: number;
  /** Canal que se está analizando. */
  channel: number;
  /** Nivel de pico reciente de cada canal, en dBFS. */
  channelPeaksDb: number[];
  /**
   * Hay dos canales con señal y son idénticos: Windows entrega la interfaz en mono y
   * mezcla sus entradas (en una UMC22, el micro con la guitarra).
   */
  channelsIdentical: boolean;
  /** Marca de tiempo en ms. */
  timeMs: number;
  /** Reloj del AudioContext cuando se leyó el frame, en segundos. */
  contextTime: number;
}

export interface LiveInputOptions {
  deviceId?: string;
  channel?: InputChannel;
  /** Longitud del frame según la frecuencia de muestreo real de la interfaz. */
  frameSize: (sampleRate: number) => number;
  onFrame: (frame: LiveFrame) => void;
  /** Cada cuánto se analiza, en ms. */
  hopMs?: number;
  /** La entrada dejó de estar disponible (por ejemplo, otro programa la acaparó). */
  onInterrupted?: () => void;
  /**
   * Para cantar: cancelación de eco y supresión de ruido del sistema. La cancelación de eco resta
   * del micrófono lo que suena por los altavoces desde la propia app (la canción), así que se oye
   * sobre todo la voz. Para instrumentos va apagado: deformaría el sonido.
   */
  voice?: boolean;
  /**
   * Una voz que ya llega como flujo de audio (p. ej. un móvil por la wifi con «Dyli Mic»): se usa tal cual en vez
   * de abrir el micrófono del PC. No se detiene al parar (es de quien la creó).
   */
  stream?: MediaStream;
}

export type LiveInputErrorKind = 'denied' | 'not-found' | 'busy' | 'unsupported' | 'unknown';

export class LiveInputError extends Error {
  constructor(
    readonly kind: LiveInputErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'LiveInputError';
  }
}

function mapError(e: unknown): LiveInputError {
  const name = e instanceof DOMException || e instanceof Error ? e.name : '';
  const detail = e instanceof Error ? e.message : String(e);
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new LiveInputError('denied', detail);
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new LiveInputError('not-found', detail);
    case 'NotReadableError':
    case 'AbortError':
      return new LiveInputError('busy', detail);
    default:
      return new LiveInputError('unknown', detail);
  }
}

export function isLiveInputSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

/** Lista las entradas de audio. Los nombres solo aparecen con el permiso concedido. */
export async function listAudioInputs(): Promise<AudioInputDevice[]> {
  if (!isLiveInputSupported()) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Entrada ${i + 1}` }));
}

/** Las entradas «Predeterminado - …» y «Comunicaciones - …» de Windows: no son un aparato, cambian de nombre. */
export const isVirtualInput = (d: AudioInputDevice) => d.id === 'default' || d.id === 'communications' || /^(Default|Predeterminado|Communications|Comunicaciones) - /.test(d.label);

/** Interfaces de audio (la UMC22 sale como «USB Audio CODEC»). */
const INTERFACE_RE = /USB Audio CODEC|UMC|Behringer|Focusrite|Scarlett|Audient|MOTU|PreSonus|Steinberg|M-Audio|Zoom U|iRig/i;
/**
 * Micros que no son un micro de verdad: el del móvil como webcam (Iriun, DroidCam…), cables virtuales, la mezcla
 * estéreo. En este PC Windows tenía de predeterminado «Micrófono (Iriun Webcam)», mudo (solo ceros) sin el móvil
 * conectado: sin la UMC22, el karaoke y Dyli escuchaban silencio.
 */
const FAKE_MIC_RE = /Iriun|DroidCam|EpocCam|Camo\b|Virtual|VB-Audio|CABLE Output|Voicemeeter|Steam Streaming|Mezcla est[eé]reo|Stereo Mix|What U Hear|OBS/i;
export const isFakeMic = (label: string) => FAKE_MIC_RE.test(label);

/**
 * Las entradas a probar, de mejor a peor, mirando lo conectado AHORA: la elegida (si está), una interfaz de audio,
 * la predeterminada de Windows si es un micro de verdad, los demás micros de verdad y, al final, los virtuales.
 */
export async function audioInputCandidates(label: string | null | undefined): Promise<AudioInputDevice[]> {
  const all = await listAudioInputs();
  const real = all.filter((d) => !isVirtualInput(d));
  const chosen = label ? real.find((d) => d.label === label) : undefined;
  const defLabel = all.find((d) => d.id === 'default')?.label.replace(/^(Default|Predeterminado) - /, '');
  const def = real.find((d) => d.label === defLabel);
  const order = [
    chosen,
    ...real.filter((d) => INTERFACE_RE.test(d.label) && !isFakeMic(d.label)),
    def && !isFakeMic(def.label) ? def : undefined,
    ...real.filter((d) => !isFakeMic(d.label)),
    ...real.filter((d) => isFakeMic(d.label)),
  ];
  const seen = new Set<string>();
  return order.filter((d): d is AudioInputDevice => !!d && !seen.has(d.id) && !!seen.add(d.id));
}

/**
 * La entrada que hay que abrir para una interfaz guardada por su nombre. Si no está conectada (p. ej. sin la UMC22)
 * se elige el mejor micro de verdad que haya (no el predeterminado a ciegas: puede ser uno virtual y mudo), y
 * `missing` dice que falta la elegida.
 */
export async function resolveAudioInput(label: string | null | undefined): Promise<{ id: string | undefined; label: string | undefined; missing: boolean }> {
  try {
    const list = await audioInputCandidates(label);
    const first = list[0];
    return { id: first?.id, label: first?.label, missing: !!label && first?.label !== label };
  } catch {
    return { id: undefined, label: undefined, missing: !!label };
  }
}

/**
 * Como resolveAudioInput, pero abriendo un instante cada candidato: si llega mudo (Windows lo da por conectado pero
 * no manda sonido, como Iriun sin el móvil), se pasa al siguiente. Para lo que va a escuchar de verdad.
 */
export async function pickWorkingAudioInput(label: string | null | undefined): Promise<{ id: string | undefined; label: string | undefined; missing: boolean }> {
  let list: AudioInputDevice[] = [];
  try {
    list = await audioInputCandidates(label);
  } catch {
    /* sin lista: la predeterminada */
  }
  for (const d of list) {
    // La que eligió el usuario se respeta tal cual (si FL la tiene ocupada, que se diga, no cambiar a escondidas).
    if (label && d.label === label) return { id: d.id, label: d.label, missing: false };
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: d.id } } });
      const muted = s.getAudioTracks()[0]?.muted ?? true;
      s.getTracks().forEach((t) => t.stop());
      if (!muted) return { id: d.id, label: d.label, missing: !!label && d.label !== label };
    } catch {
      /* ocupada o desaparecida: la siguiente */
    }
  }
  const first = list[0];
  return { id: first?.id, label: first?.label, missing: !!label && first?.label !== label };
}

/** Avisa cuando se conecta o desconecta un dispositivo. Devuelve cómo dejar de escuchar. */
export function onAudioDevicesChanged(handler: () => void): () => void {
  if (!isLiveInputSupported()) return () => {};
  navigator.mediaDevices.addEventListener('devicechange', handler);
  return () => navigator.mediaDevices.removeEventListener('devicechange', handler);
}

export class LiveInput {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private splitter: ChannelSplitterNode | null = null;
  private analysers: AnalyserNode[] = [];
  private buffers: Float32Array[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private channel: InputChannel = 'auto';
  private loudest = 0;
  private energy = [0, 0];
  private recordGraph: { context: AudioContext; source: MediaStreamAudioSourceNode; channels: number } | null = null;
  /** La voz llegó de fuera (`options.stream`): al parar no se apagan sus pistas. */
  private external = false;

  /** Debe llamarse desde un gesto del usuario (clic), o el navegador lo bloquea. */
  async start(options: LiveInputOptions): Promise<{ sampleRate: number; channels: number; label: string; muted: boolean }> {
    this.stop();
    if (!isLiveInputSupported()) {
      throw new LiveInputError('unsupported', 'Este navegador no permite capturar audio.');
    }
    this.channel = options.channel ?? 'auto';

    this.external = !!options.stream;
    try {
      this.stream = options.stream ?? await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: options.deviceId ? { exact: options.deviceId } : undefined,
          echoCancellation: !!options.voice,
          /* Sin supresión de ruido ni para la voz: deforma las notas largas (una vocal sostenida le parece «ruido
             estable»). Medido con el micro del portátil y una voz sintética por los altavoces: con ella, 92 % de
             lecturas y 88 % correctas; solo con la cancelación de eco, 99 % y 99 %. */
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 2 },
        },
        video: false,
      });
    } catch (e) {
      throw mapError(e);
    }

    const context = new AudioContext({ latencyHint: 'interactive' });
    this.context = context;
    await context.resume();

    const track = this.stream.getAudioTracks()[0]!;
    track.addEventListener('ended', () => options.onInterrupted?.());
    const channels = Math.min(2, Math.max(1, track.getSettings().channelCount ?? 1));
    const frameSize = options.frameSize(context.sampleRate);

    this.source = context.createMediaStreamSource(this.stream);
    this.recordGraph = { context, source: this.source, channels };
    this.splitter = context.createChannelSplitter(2);
    this.source.connect(this.splitter);
    this.analysers = [];
    this.buffers = [];
    for (let i = 0; i < channels; i++) {
      const analyser = context.createAnalyser();
      analyser.fftSize = frameSize;
      analyser.smoothingTimeConstant = 0;
      this.splitter.connect(analyser, i);
      this.analysers.push(analyser);
      this.buffers.push(new Float32Array(frameSize));
    }

    const hop = options.hopMs ?? 50;
    this.timer = setInterval(() => this.tick(options.onFrame), hop);
    // muted: el aparato no da sonido (p. ej. el micro de Iriun Webcam sin el móvil conectado).
    return { sampleRate: context.sampleRate, channels, label: track.label, muted: track.muted };
  }

  /**
   * Contexto de audio de la captura y latencia de ida y vuelta estimada, en segundos: lo que
   * tarda el clic en oírse más lo que tarda la guitarra en llegar.
   */
  get clock(): { context: AudioContext; latencySeconds: number } | null {
    const context = this.context;
    if (!context) return null;
    const track = this.stream?.getAudioTracks()[0];
    const settings = (track?.getSettings() ?? {}) as MediaTrackSettings & { latency?: number };
    const output = context.outputLatency || context.baseLatency || 0;
    return { context, latencySeconds: output + (settings.latency ?? 0) };
  }

  setChannel(channel: InputChannel): void {
    this.channel = channel;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  private tick(onFrame: LiveInputOptions['onFrame']): void {
    const context = this.context;
    if (!context || this.analysers.length === 0) return;

    const channelPeaksDb: number[] = [];
    for (let i = 0; i < this.analysers.length; i++) {
      const buffer = this.buffers[i]!;
      this.analysers[i]!.getFloatTimeDomainData(buffer as Float32Array<ArrayBuffer>);
      let sum = 0;
      let peak = 0;
      // Energía de las últimas muestras, para decidir qué canal lleva la guitarra.
      for (let j = buffer.length - 2048; j < buffer.length; j++) {
        const v = buffer[j]!;
        sum += v * v;
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }
      this.energy[i] = this.energy[i]! * 0.9 + sum * 0.1;
      channelPeaksDb.push(peak > 0 ? 20 * Math.log10(peak) : -120);
    }

    let channelsIdentical = false;
    if (this.buffers.length === 2 && channelPeaksDb[0]! > -90) {
      const [a, b] = this.buffers as [Float32Array, Float32Array];
      let difference = 0;
      for (let j = a.length - 2048; j < a.length; j++) difference += Math.abs(a[j]! - b[j]!);
      channelsIdentical = difference === 0;
    }

    let channel: number;
    if (this.channel === 'auto') {
      // Con histéresis: no saltamos de canal por una diferencia pequeña.
      const other = this.loudest === 0 ? 1 : 0;
      if (other < this.analysers.length && this.energy[other]! > this.energy[this.loudest]! * 2) {
        this.loudest = other;
      }
      channel = this.loudest;
    } else {
      channel = Math.min(this.channel, this.analysers.length - 1);
    }

    const samples = this.buffers[channel]!;
    let peak = 0;
    for (let j = 0; j < samples.length; j++) {
      const a = Math.abs(samples[j]!);
      if (a > peak) peak = a;
    }

    onFrame({
      samples,
      sampleRate: context.sampleRate,
      peakDb: peak > 0 ? 20 * Math.log10(peak) : -120,
      channel,
      channelPeaksDb,
      channelsIdentical,
      timeMs: performance.now(),
      contextTime: context.currentTime,
    });
  }

  /**
   * Graba la entrada tal cual, por canales y sin procesar. Sirve para diagnosticar y
   * ajustar el detector con el sonido real de cada guitarra.
   */
  record(seconds: number, onProgress?: (fraction: number) => void): Promise<{ channels: Float32Array[]; sampleRate: number }> {
    const graph = this.recordGraph;
    if (!graph) return Promise.reject(new Error('La entrada no está abierta.'));
    const { context, source, channels } = graph;
    return new Promise((resolve) => {
      const target = Math.floor(seconds * context.sampleRate);
      const chunks: Float32Array[][] = Array.from({ length: channels }, () => []);
      let captured = 0;
      const recorder = context.createScriptProcessor(4096, channels, channels);
      const silent = context.createGain();
      silent.gain.value = 0;
      recorder.onaudioprocess = (e) => {
        if (captured >= target) return;
        for (let c = 0; c < channels; c++) chunks[c]!.push(new Float32Array(e.inputBuffer.getChannelData(c)));
        captured += e.inputBuffer.length;
        onProgress?.(Math.min(1, captured / target));
        if (captured >= target) {
          source.disconnect(recorder);
          recorder.disconnect();
          silent.disconnect();
          const merged = chunks.map((list) => {
            const out = new Float32Array(list.reduce((n, x) => n + x.length, 0));
            let at = 0;
            for (const x of list) {
              out.set(x, at);
              at += x.length;
            }
            return out;
          });
          resolve({ channels: merged, sampleRate: context.sampleRate });
        }
      };
      source.connect(recorder);
      recorder.connect(silent);
      silent.connect(context.destination);
    });
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.source?.disconnect();
    this.splitter?.disconnect();
    this.analysers.forEach((a) => a.disconnect());
    if (!this.external) this.stream?.getTracks().forEach((t) => t.stop());
    void this.context?.close();
    this.context = null;
    this.stream = null;
    this.source = null;
    this.splitter = null;
    this.analysers = [];
    this.buffers = [];
    this.energy = [0, 0];
    this.loudest = 0;
    this.recordGraph = null;
  }
}

/** Codifica muestras en un WAV PCM de 16 bits. */
export function encodePcm16Wav(channels: Float32Array[], sampleRate: number): Uint8Array {
  const count = channels[0]?.length ?? 0;
  const blockAlign = channels.length * 2;
  const bytes = new Uint8Array(44 + count * blockAlign);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + count * blockAlign, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, count * blockAlign, true);
  let at = 44;
  for (let i = 0; i < count; i++) {
    for (const channel of channels) {
      const v = Math.max(-1, Math.min(1, channel[i]!));
      view.setInt16(at, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      at += 2;
    }
  }
  return bytes;
}
