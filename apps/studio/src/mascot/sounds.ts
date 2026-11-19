/**
 * La voz de Dyli: píos de pollito de verdad, sintetizados (sin archivos).
 *
 * Cómo pía un pollito (estudios de vocalizaciones del pollo doméstico): llamadas muy cortas (50-150 ms) a
 * 2,5-4,5 kHz con barridos de frecuencia muy rápidos. Las de CONTENTO («pleasure calls») son cortas y SUBEN, a
 * menudo en ráfaga (pío-pío-pío); las de ANGUSTIA son más largas y BAJAN. Su siringe le da un temblor muy rápido
 * («flutter», decenas de Hz) que es lo que hace que suene a pájaro y no a silbato. Aquí cada pío es un seno con esa
 * curva de altura (sube y cae al final), un armónico suave, ese temblor, un soplo de aire al empezar y una sala
 * pequeña para que no suene vacío. La versión anterior (vocales a 500-1000 Hz) sonaba a criatura, no a ave.
 *
 * Sentimientos: feliz/afinada/hecho/al tocarlo → píos de contento que suben (ráfagas) · nota baja → «¿pío?» que
 * sube · nota alta → pío que baja · pensando → piítos sueltos y suaves · dormirse → píos lentos y graves que se
 * apagan. Devuelve cuándo suena cada pío, para que el pico se abra a la vez.
 */
import { type SampleSetId, loadSampleSet, loadedSampleSet, nearestSample } from '@imelody/audio';
import { type SoundPackId, getSoundPack } from './soundPack';
import { musicEar } from './musicEar';

export type ChirpKind = 'happy' | 'tuned' | 'flat' | 'sharp' | 'pip' | 'think' | 'done' | 'sleep' | 'wake';

const MUTE_KEY = 'imelody.mascot.muted';
let lastAt = 0;

export function soundMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}
export function setSoundMuted(m: boolean): void {
  try {
    localStorage.setItem(MUTE_KEY, m ? '1' : '0');
  } catch {
    /* solo esta sesión */
  }
}

let ctx: AudioContext | null = null;
let bus: GainNode | null = null;

function audio(): { ctx: AudioContext; bus: GainNode } | null {
  try {
    if (!ctx) {
      ctx = new AudioContext();
      const master = ctx.createGain();
      master.gain.value = 0.22;
      const soft = ctx.createBiquadFilter();
      soft.type = 'lowpass';
      soft.frequency.value = 9000;
      master.connect(soft).connect(ctx.destination);
      bus = ctx.createGain();
      bus.connect(master);
      // Sala pequeña (0,5 s): cuerpo sin eco.
      const n = Math.round(ctx.sampleRate * 0.5);
      const ir = ctx.createBuffer(2, n, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = ir.getChannelData(ch);
        for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 5);
      }
      const verb = ctx.createConvolver();
      verb.buffer = ir;
      const send = ctx.createGain();
      send.gain.value = 0.14;
      bus.connect(send).connect(verb).connect(master);
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return { ctx, bus: bus! };
  } catch {
    return null;
  }
}

/**
 * Un pío: empieza en `f0`, va a `fPeak` (casi todo el pío) y cae/sube a `f1` al final; `dur` en s.
 * `flutter`: temblor de la siringe (Hz); `vol` 0-1.
 */
function peep(c: AudioContext, out: AudioNode, t: number, f0: number, fPeak: number, f1: number, dur: number, vol = 1, flutter = 34): void {
  const osc = c.createOscillator();
  osc.type = 'sine';
  const curve = new Float32Array(16);
  for (let i = 0; i < curve.length; i++) {
    const u = i / (curve.length - 1);
    // Sube rápido hasta el pico (primer 35 %) y luego va a f1 (curva suave).
    curve[i] = u < 0.35 ? f0 + (fPeak - f0) * Math.sin((u / 0.35) * (Math.PI / 2)) : fPeak + (f1 - fPeak) * Math.pow((u - 0.35) / 0.65, 1.6);
  }
  osc.frequency.setValueCurveAtTime(curve, t, dur);
  // Temblor de la siringe: modulación rápida y pequeña de la frecuencia.
  const fl = c.createOscillator();
  fl.frequency.value = flutter;
  const flDepth = c.createGain();
  flDepth.gain.value = fPeak * 0.018;
  fl.connect(flDepth).connect(osc.frequency);
  // Armónico suave (la garganta).
  const h = c.createOscillator();
  h.type = 'sine';
  const hc = curve.map((f) => f * 2);
  h.frequency.setValueCurveAtTime(hc, t, dur);
  const hg = c.createGain();
  hg.gain.value = 0.08;
  const env = c.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(0.55 * vol, t + Math.min(0.008, dur * 0.15));
  env.gain.setValueAtTime(0.55 * vol, t + dur * 0.7);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(env);
  h.connect(hg).connect(env);
  env.connect(out);
  // Soplo de aire al empezar.
  const nb = c.createBuffer(1, Math.round(c.sampleRate * 0.02), c.sampleRate);
  const d = nb.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  const ns = c.createBufferSource();
  ns.buffer = nb;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = fPeak;
  bp.Q.value = 3;
  const ng = c.createGain();
  ng.gain.value = 0.05 * vol;
  ns.connect(bp).connect(ng).connect(out);
  for (const o of [osc, fl, h]) {
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  ns.start(t);
}

/**
 * Una nota de kalimba / campanita (la parte musical de la voz de Dyli, que es la mascota de una app de música):
 * un seno con ataque de «púa» y caída rápida, más dos parciales inarmónicos que le dan el brillo metálico de una
 * lengüeta. `midi` = nota MIDI; `bell` = más campana (parciales más largos).
 */
function tine(c: AudioContext, out: AudioNode, t: number, midi: number, vol = 0.5, dur = 0.9, bell = false): void {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const env = c.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(0.32 * vol, t + 0.004);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  env.connect(out);
  const partials: [number, number, number][] = bell ? [[1, 1, 1], [2.76, 0.32, 0.6], [5.4, 0.12, 0.35]] : [[1, 1, 1], [5.92, 0.18, 0.18], [3.01, 0.06, 0.4]];
  for (const [m, a, life] of partials) {
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.value = f * m;
    const g = c.createGain();
    g.gain.setValueAtTime(a, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur * life);
    o.connect(g).connect(env);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
}

/**
 * Instrumentos de verdad (18-nov): las mismas grabaciones que usa la app (violín, chelo, guitarra clásica como arpa,
 * flauta, piano). Dyli canta mezclado con ellos y cada traje tiene el suyo. Si aún no se han cargado, suena la kalimba.
 */
const SOUND_SETS: SampleSetId[] = ['violin', 'cello', 'guitar-nylon', 'flute', 'piano'];
export function preloadDyliSounds(): void {
  for (const set of SOUND_SETS) void loadSampleSet(set).catch(() => undefined);
}
type Articulation = 'pizz' | 'pluck' | 'bow' | 'swell' | 'key';
function sampled(c: AudioContext, out: AudioNode, t: number, set: SampleSetId, midi: number, vol: number, dur: number, art: Articulation): void {
  const buffers = loadedSampleSet(set);
  if (!buffers) {
    void loadSampleSet(set).catch(() => undefined);
    tine(c, out, t, midi, vol, dur);
    return;
  }
  const { buffer, playbackRate } = nearestSample(buffers, midi);
  const src = c.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = playbackRate;
  const g = c.createGain();
  const peak = 0.9 * vol;
  // Pizzicato: ataque seco y se apaga enseguida; arpa: se deja sonar; arco: entra suave; «swell»: crece y se va.
  const attack = art === 'bow' ? 0.06 : art === 'swell' ? Math.min(0.5, dur * 0.45) : 0.004;
  const hold = art === 'pizz' ? 0.09 : art === 'pluck' ? dur * 0.5 : art === 'key' ? dur * 0.6 : dur * 0.8;
  const release = art === 'pizz' ? 0.18 : art === 'pluck' ? dur * 0.9 + 0.4 : art === 'swell' ? dur * 0.6 : 0.35;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.setValueAtTime(peak, t + attack + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + release);
  // El pizzicato y el arpa, con el filtro un poco cerrado: más «pulsado», menos frotado.
  let node: AudioNode = src;
  if (art === 'pizz') {
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600;
    src.connect(lp);
    node = lp;
  }
  node.connect(g).connect(out);
  src.start(t);
  src.stop(t + attack + hold + release + 0.05);
}

/* ---------------- Timbres de los paquetes de sonido (18-nov) ---------------- */

/** Campana de cristal: FM (portadora + moduladora a 3,5× cuyo índice cae enseguida) y un gemelo desafinado. */
function glass(c: AudioContext, out: AudioNode, t: number, midi: number, vol = 0.5, dur = 1.2): void {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const env = c.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(0.3 * vol, t + 0.006);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  env.connect(out);
  for (const det of [1, 1.0035]) {
    const car = c.createOscillator();
    car.frequency.value = f * det;
    const mod = c.createOscillator();
    mod.frequency.value = f * 3.5 * det;
    const idx = c.createGain();
    idx.gain.setValueAtTime(f * 1.6, t);
    idx.gain.exponentialRampToValueAtTime(f * 0.05, t + dur * 0.35);
    mod.connect(idx).connect(car.frequency);
    const g = c.createGain();
    g.gain.value = 0.5;
    car.connect(g).connect(env);
    car.start(t);
    mod.start(t);
    car.stop(t + dur + 0.05);
    mod.stop(t + dur + 0.05);
  }
}

/** Sintetizador analógico suave: dos dientes de sierra desafinados con un filtro que se cierra (púa) o abre (pad). */
function synth(c: AudioContext, out: AudioNode, t: number, midi: number, vol = 0.5, dur = 0.6, pad = false): void {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = pad ? 0.7 : 4;
  const env = c.createGain();
  const atk = pad ? Math.min(0.35, dur * 0.4) : 0.004;
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(0.5 * vol, t + atk);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur + (pad ? 0.4 : 0.15));
  if (pad) {
    lp.frequency.setValueAtTime(500, t);
    lp.frequency.linearRampToValueAtTime(1800, t + atk);
  } else {
    lp.frequency.setValueAtTime(Math.min(9000, f * 9), t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(300, f * 1.2), t + dur * 0.8);
  }
  lp.connect(env).connect(out);
  for (const det of [-7, 7]) {
    const o = c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    o.detune.value = det;
    o.connect(lp);
    o.start(t);
    o.stop(t + dur + 0.6);
  }
}

/** Toque mínimo: un seno muy corto con un clic suave (casi un «tic» de interfaz). */
function tick(c: AudioContext, out: AudioNode, t: number, midi: number, vol = 0.5): void {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const o = c.createOscillator();
  o.frequency.value = f;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.22 * vol, t + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + 0.12);
}

/**
 * Voz de IA (18-nov: «un sonido más futurista, exclusivo, inteligente, como una inteligencia artificial»; el usuario
 * eligió «afinado a la música»). Cada nota:
 *  - cristal FM (moduladora a 2× con índice que cae: tono limpio con brillo al principio), con un gemelo desafinado
 *    (+4 cents) que le da un coro sutil;
 *  - un «destello de datos»: tres granos de 12 ms a 3×, 5× y 8× la nota, escalonados (suena a cálculo, a chispa);
 *  - una suboctava de seno muy suave (cuerpo), y cada nota en una posición del estéreo.
 */
function ai(c: AudioContext, out: AudioNode, t: number, midi: number, vol = 0.5, dur = 0.7): void {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const pan = c.createStereoPanner();
  pan.pan.value = Math.max(-0.6, Math.min(0.6, (midi - 72) / 18));
  pan.connect(out);
  const env = c.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(0.28 * vol, t + 0.01);
  env.gain.exponentialRampToValueAtTime(0.12 * vol, t + dur * 0.35);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  env.connect(pan);
  for (const det of [1, 1.0023]) {
    const car = c.createOscillator();
    car.frequency.value = f * det;
    const mod = c.createOscillator();
    mod.frequency.value = f * 2 * det;
    const idx = c.createGain();
    idx.gain.setValueAtTime(f * 1.1, t);
    idx.gain.exponentialRampToValueAtTime(f * 0.08, t + 0.18);
    mod.connect(idx).connect(car.frequency);
    const g = c.createGain();
    g.gain.value = 0.5;
    car.connect(g).connect(env);
    car.start(t);
    mod.start(t);
    car.stop(t + dur + 0.05);
    mod.stop(t + dur + 0.05);
  }
  const sub = c.createOscillator();
  sub.frequency.value = f / 2;
  const sg = c.createGain();
  sg.gain.setValueAtTime(0.0001, t);
  sg.gain.exponentialRampToValueAtTime(0.06 * vol, t + 0.03);
  sg.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.8);
  sub.connect(sg).connect(pan);
  sub.start(t);
  sub.stop(t + dur);
  [3, 5, 8].forEach((m, k) => {
    const at = t + 0.012 + k * 0.022;
    if (f * m > 14000) return;
    const o = c.createOscillator();
    o.frequency.value = f * m;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.05 * vol, at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.014);
    o.connect(g).connect(pan);
    o.start(at);
    o.stop(at + 0.02);
  });
}

/** Pad de IA (acordes): dos sierras muy filtradas que respiran y un brillo que se abre. */
function aiPad(c: AudioContext, out: AudioNode, t: number, midi: number, vol = 0.4, dur = 1.6): void {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 2;
  lp.frequency.setValueAtTime(f * 1.2, t);
  lp.frequency.exponentialRampToValueAtTime(f * 4, t + dur * 0.4);
  lp.frequency.exponentialRampToValueAtTime(f * 1.5, t + dur);
  const env = c.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(0.09 * vol, t + dur * 0.25);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  lp.connect(env).connect(out);
  for (const det of [-9, 9]) {
    const o = c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    o.detune.value = det;
    o.connect(lp);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
}

/**
 * «Afinado a la música»: los motivos están escritos en Do mayor; se llevan a la tonalidad de lo que suena en el PC
 * (musicEar.key, si es reciente) y, si es menor, a su modo menor (Mi, La y Si bajan medio tono). En silencio, el
 * paquete IA usa su propia escala: Re lidio (luminoso, «de máquina»).
 */
function keyMap(packId: SoundPackId): (m: number) => number {
  const k = musicEar.key && performance.now() - musicEar.key.at < 90000 ? musicEar.key : null;
  if (!k && packId !== 'ia') return (m) => m;
  const tonic = k ? k.tonic : 2;
  const minor = k ? k.minor : false;
  const lydian = !k;
  const shift = ((tonic + 6) % 12) - 6;
  return (m) => {
    const pc = ((m % 12) + 12) % 12;
    let x = m;
    if (minor && (pc === 4 || pc === 9 || pc === 11)) x -= 1;
    if (lydian && pc === 5) x += 1;
    return x + shift;
  };
}

interface Pack {
  /** Nota de la melodía (la última de la frase algo más larga: `last`). */
  melody: (c: AudioContext, out: AudioNode, t: number, midi: number, vol: number, dur: number, last: boolean) => void;
  /** Nota del acorde final (null: sin acorde). */
  chord: ((c: AudioContext, out: AudioNode, t: number, midi: number, vol: number) => void) | null;
  /** La voz de cristal de Dyli canta las notas marcadas (solo en los paquetes «con voz»). */
  voice: boolean;
  /** Semitonos (los motivos están escritos en un registro agudo). */
  transpose: number;
  /** Solo la primera y la última nota de cada frase (el paquete mínimo). */
  sparse?: boolean;
  gain: number;
}

const PACKS: Record<SoundPackId, Pack> = {
  ia: {
    melody: (c, o, t, m, v, d, last) => ai(c, o, t, m, v, last ? d * 1.5 : d),
    chord: (c, o, t, m, v) => aiPad(c, o, t, m - 12, v, 1.8),
    voice: false,
    transpose: -12,
    gain: 1.5,
  },
  pearl: {
    melody: (c, o, t, m, v, d, last) => glass(c, o, t, m, v, last ? d * 1.6 : d * 1.2),
    chord: (c, o, t, m, v) => glass(c, o, t, m + 12, v * 0.5, 2),
    voice: true,
    transpose: 0,
    gain: 1.1,
  },
  piano: {
    melody: (c, o, t, m, v, d, last) => sampled(c, o, t, 'piano', m, v * 1.1, last ? d * 1.4 : d, 'key'),
    chord: (c, o, t, m, v) => sampled(c, o, t, 'piano', m - 12, v * 0.7, 1.8, 'key'),
    voice: false,
    transpose: -12,
    gain: 4,
  },
  strings: {
    melody: (c, o, t, m, v, d) => sampled(c, o, t, 'violin', m, v * 0.95, d, 'pizz'),
    chord: (c, o, t, m, v) => sampled(c, o, t, 'cello', m - 12, v * 0.8, 1.6, 'swell'),
    voice: false,
    transpose: -12,
    gain: 3,
  },
  kalimba: {
    melody: (c, o, t, m, v, d, last) => tine(c, o, t, m, v, d, last),
    chord: (c, o, t, m, v) => tine(c, o, t, m, v * 0.8, 1.6, true),
    voice: true,
    transpose: 0,
    gain: 0.85,
  },
  synth: {
    melody: (c, o, t, m, v, d, last) => synth(c, o, t, m, v, last ? d * 1.2 : d * 0.7),
    chord: (c, o, t, m, v) => synth(c, o, t, m - 12, v * 0.6, 1.3, true),
    voice: false,
    transpose: -12,
    gain: 1.9,
  },
  minimal: {
    melody: (c, o, t, m, v) => tick(c, o, t, m, v),
    chord: null,
    voice: false,
    transpose: 0,
    sparse: true,
    gain: 2.8,
  },
};

/**
 * Sintonía de entrada (pantalla de carga): un violín que canta sobre un arpa y un chelo, en Sol mayor, y al final
 * (justo en el destello) el acorde con la voz de Dyli y su instrumento. ~4 s, a volumen suave.
 */
export function playIntro(): void {
  if (soundMuted()) return;
  const r = audio();
  if (!r) return;
  const { ctx: c, bus: b } = r;
  preloadDyliSounds();
  const pack = PACKS[getSoundPack()];
  // Espera a tener las grabaciones (como mucho 1,2 s): sin ellas, la intro no tendría su violín.
  const go = () => {
    const t0 = c.currentTime + 0.05;
    const out = c.createGain();
    out.gain.value = 1.6;
    out.connect(b);
    // Arpa: arpegio de Sol que sube y otro de Re.
    [55, 62, 67, 71, 74, 79].forEach((m, i) => sampled(c, out, t0 + i * 0.11, 'guitar-nylon', m, 0.42, 1.4, 'pluck'));
    [50, 57, 62, 66, 69, 74].forEach((m, i) => sampled(c, out, t0 + 1.25 + i * 0.1, 'guitar-nylon', m, 0.34, 1.2, 'pluck'));
    // Chelo de fondo: Sol … Re … Sol.
    sampled(c, out, t0, 'cello', 43, 0.55, 1.2, 'bow');
    sampled(c, out, t0 + 1.25, 'cello', 38, 0.5, 1.1, 'bow');
    sampled(c, out, t0 + 2.45, 'cello', 43, 0.6, 1.6, 'bow');
    // Violín: Re — Sol — Fa# Mi — Re… y sube a Sol en el destello.
    const vl: [number, number, number][] = [[0.15, 74, 0.55], [0.7, 79, 0.45], [1.15, 78, 0.25], [1.4, 76, 0.25], [1.65, 74, 0.7], [2.45, 83, 1.4]];
    vl.forEach(([at, m, d]) => sampled(c, out, t0 + at, 'violin', m, at > 2 ? 0.75 : 0.6, d, 'bow'));
    // El destello: acorde de Sol y una nota arriba con el paquete de sonido de Dyli (y su voz, si el paquete la lleva).
    if (pack.chord) [55, 59, 62, 67].forEach((m, k) => pack.chord!(c, out, t0 + 2.45 + k * 0.03, m + 12 + pack.transpose, 0.45 * pack.gain));
    pack.melody(c, out, t0 + 2.6, 79 + pack.transpose, 0.5 * pack.gain, 0.6, true);
    if (pack.voice) {
      peep(c, b, t0 + 2.5, hz(79) * 0.98, hz(79), hz(79) * 0.995, 0.33, 0.5, 5.5);
      peep(c, b, t0 + 2.75, hz(83) * 0.98, hz(83), hz(83) * 0.995, 0.5, 0.55, 5.5);
    }
  };
  const started = performance.now();
  const wait = () => {
    if (SOUND_SETS.slice(0, 3).every((x) => loadedSampleSet(x)) || performance.now() - started > 1200) go();
    else window.setTimeout(wait, 60);
  };
  wait();
}

/** Nota MIDI → frecuencia (para afinar los píos en notas de verdad). */
const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

/** Pío (escala): pequeñas variaciones para que no suene siempre idéntico, como un pájaro de verdad. */
const jit = (x: number, k = 0.04) => x * (1 + (Math.random() * 2 - 1) * k);

/** Canta. Devuelve los píos que van a sonar ([inicio en s desde ahora, duración]) para mover el pico. */
export function chirp(kind: ChirpKind): [number, number][] {
  if (soundMuted()) return [];
  const now = performance.now();
  if (kind !== 'wake' && now - lastAt < 380) return []; // nunca dos encima («te escucho» siempre suena)
  lastAt = now;
  const r = audio();
  if (!r) return [];
  const { ctx: c, bus: b } = r;
  const t0 = c.currentTime + 0.02;
  const peeps: [number, number][] = [];
  const packId = getSoundPack();
  const pack = PACKS[packId];
  const km = keyMap(packId);
  const out = c.createGain();
  out.gain.value = pack.gain;
  out.connect(b);
  // La voz de cristal de Dyli (solo en los paquetes con voz): dos octavas más grave que el antiguo pío, sin barrido,
  // con un vibrato suave. Aunque el paquete no tenga voz, se apuntan sus tiempos para que el orbe «hable» a la vez.
  const P = (at: number, f0: number, fp: number, f1: number, dur: number, vol = 1, flutter = 34) => {
    const k = 0.5;
    const d = dur * 1.1;
    const glide = (f: number) => fp + (f - fp) * 0.08;
    if (pack.voice) peep(c, out, t0 + at, jit(glide(f0) * k, 0.004), fp * k, jit(glide(f1) * k, 0.004), d, vol * 0.8, flutter === 34 ? 5.5 : Math.min(8, flutter));
    peeps.push([at + 0.02, d]);
  };
  /** Pío afinado: su punto más alto cae justo en la nota `midi` (y arranca/acaba alrededor). */
  const N = (at: number, midi: number, dur: number, vol = 1, up = true, flutter = 34) =>
    P(at, hz(midi) * (up ? 0.74 : 1.06), hz(midi), hz(midi) * (up ? 0.93 : 0.72), dur, vol, flutter);
  /** Una nota de kalimba debajo (suave). */
  /**
   * Frase: una melodía de kalimba (`notes`: [inicio s, nota MIDI, duración s]) con su armonía de campanita (`chord`,
   * al final) y píos que cantan las notas marcadas con `sing` (dos octavas arriba, en la voz del pollito).
   */
  const phrase = (notes0: [number, number, number, boolean?][], chord: number[] = [], chordAt = 0, vol = 0.5) => {
    // Paquete mínimo: solo la primera y la última nota, sin acorde.
    const notes = pack.sparse && notes0.length > 2 ? [notes0[0]!, notes0[notes0.length - 1]!] : notes0;
    notes.forEach(([at, m, d, sing], k) => {
      // Un poco de expresión: la última nota algo más fuerte y larga.
      const last = k === notes.length - 1;
      pack.melody(c, out, t0 + at, km(m) + pack.transpose, vol * (last ? 1.1 : 0.9), d * (last ? 1.4 : 1), last);
      if (sing) N(at, m + 24, Math.min(0.11, d * 0.6), last ? 1 : 0.85);
    });
    if (pack.chord) chord.forEach((m, k) => pack.chord!(c, out, t0 + chordAt + k * 0.025, km(m) + pack.transpose, vol * 0.42));
  };
  // Cada sentimiento es una frasecita en Do mayor (pentatónica: siempre suena bonita), como el sello sonoro de una
  // app de música: kalimba + campanas + los píos de Dyli cantando las notas importantes.
  switch (kind) {
    case 'happy': // contento: sube saltando y responde (Sol-Do-Mi-Sol … Mi-Do)
      phrase([[0, 67, 0.4], [0.09, 72, 0.4, true], [0.18, 76, 0.4], [0.27, 79, 0.5, true], [0.45, 76, 0.4], [0.54, 84, 0.9, true]], [60, 67, 76], 0.54);
      break;
    case 'tuned': // ¡afinada!: arpegio que sube hasta arriba, trino y acorde brillante
      phrase([[0, 72, 0.35], [0.07, 76, 0.35, true], [0.14, 79, 0.35], [0.21, 83, 0.35, true], [0.28, 84, 0.4], [0.36, 88, 1.1, true]], [60, 64, 67, 72], 0.36);
      N(0.52, 112, 0.05, 0.6, true, 48);
      N(0.6, 110, 0.05, 0.5, true, 48);
      break;
    case 'done': // ¡hecho!: «ta-ta-tá … ta-dá» (Sol-La-Do … Mi-Do)
      phrase([[0, 67, 0.3], [0.08, 69, 0.3], [0.16, 72, 0.5, true], [0.36, 76, 0.4, true], [0.46, 84, 1.0, true]], [60, 64, 67], 0.46);
      break;
    case 'pip': // al tocarlo: «¿sí?» de dos notas que sube (Mi-Sol) con un pío
      phrase([[0, 76, 0.35, true], [0.1, 79, 0.6, true]], [], 0, 0.45);
      break;
    case 'flat': // nota baja: pregunta que sube (Re-Fa-La … ¿Do?)
      phrase([[0, 62, 0.3], [0.1, 65, 0.3], [0.2, 69, 0.3], [0.32, 72, 0.6, true]], [], 0, 0.42);
      P(0.32, hz(95), hz(96), hz(98), 0.15, 0.8);
      break;
    case 'sharp': // nota alta: frase que baja, un poco quejosa (La-Fa-Re)
      phrase([[0, 81, 0.3, true], [0.11, 77, 0.3], [0.22, 74, 0.6, true]], [], 0, 0.42);
      break;
    case 'think': // pensando: marimba suave que da vueltas (Sol-La-Mi … Re)
      phrase([[0, 67, 0.5], [0.22, 69, 0.5], [0.44, 64, 0.5], [0.7, 74, 0.7, true]], [], 0, 0.28);
      break;
    case 'wake': // «te escucho» (al llamarle o mantenerle pulsado): Sol-Do-Mi que suben y quedan sonando juntas
      phrase([[0, 79, 0.5], [0.08, 84, 0.5], [0.16, 88, 0.9, true]], [72, 79], 0.16, 0.42);
      break;
    case 'sleep': // dormirse: nana que baja despacio (Sol-Mi-Re-Do) con píos lentos que se apagan
      phrase([[0, 79, 0.9], [0.4, 76, 0.9], [0.8, 74, 0.9], [1.25, 72, 1.6]], [48, 55, 64], 1.25, 0.26);
      N(0, 98, 0.16, 0.4, false, 20);
      N(0.8, 96, 0.2, 0.28, false, 16);
      break;
  }
  return peeps;
}

/**
 * Tocar contigo (18-nov: «cuando escuche tocar algún instrumento, que él también toque conmigo»): una nota suave en
 * cada golpe del ritmo, recorriendo el acorde de la tonalidad que suena (tónica, quinta, octava, tercera…), con el
 * timbre de su paquete de sonido. Discreto: volumen bajo y como mucho una nota cada 0,28 s.
 */
let jamAt = 0;
let jamStep = 0;
const JAM = [0, 7, 12, 4, 7, 12, 16, 7];
export function jamNote(strength = 1): void {
  if (soundMuted()) return;
  const now = performance.now();
  if (now - jamAt < 280) return;
  jamAt = now;
  const r = audio();
  if (!r) return;
  const { ctx: c, bus: b } = r;
  const packId = getSoundPack();
  const pack = PACKS[packId];
  const km = keyMap(packId);
  const k = musicEar.key;
  const out = c.createGain();
  out.gain.value = pack.gain * 0.55;
  out.connect(b);
  // las notas del acorde de la tonalidad (en menor, la tercera es menor)
  let iv = JAM[jamStep++ % JAM.length]!;
  if (k?.minor && (iv === 4 || iv === 16)) iv -= 1;
  const midi = 60 + iv; // escrito en Do; keyMap lo lleva a la tonalidad de lo que suena
  pack.melody(c, out, c.currentTime + 0.01, km(midi) + pack.transpose + 12, 0.32 * Math.min(1, 0.5 + strength * 0.5), 0.45, false);
}
