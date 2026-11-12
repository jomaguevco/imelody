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
export type ChirpKind = 'happy' | 'tuned' | 'flat' | 'sharp' | 'pip' | 'think' | 'done' | 'sleep';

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

/** Nota MIDI → frecuencia (para afinar los píos en notas de verdad). */
const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

/** Pío (escala): pequeñas variaciones para que no suene siempre idéntico, como un pájaro de verdad. */
const jit = (x: number, k = 0.04) => x * (1 + (Math.random() * 2 - 1) * k);

/** Canta. Devuelve los píos que van a sonar ([inicio en s desde ahora, duración]) para mover el pico. */
export function chirp(kind: ChirpKind): [number, number][] {
  if (soundMuted()) return [];
  const now = performance.now();
  if (now - lastAt < 380) return []; // nunca dos encima
  lastAt = now;
  const r = audio();
  if (!r) return [];
  const { ctx: c, bus: b } = r;
  const t0 = c.currentTime + 0.02;
  const peeps: [number, number][] = [];
  const P = (at: number, f0: number, fp: number, f1: number, dur: number, vol = 1, flutter = 34) => {
    peep(c, b, t0 + at, jit(f0, 0.015), fp, jit(f1, 0.015), dur, vol, flutter);
    peeps.push([at + 0.02, dur]);
  };
  /** Pío afinado: su punto más alto cae justo en la nota `midi` (y arranca/acaba alrededor). */
  const N = (at: number, midi: number, dur: number, vol = 1, up = true, flutter = 34) =>
    P(at, hz(midi) * (up ? 0.74 : 1.06), hz(midi), hz(midi) * (up ? 0.93 : 0.72), dur, vol, flutter);
  /** Una nota de kalimba debajo (suave). */
  const K = (at: number, midi: number, vol = 0.5, dur = 0.9, bell = false) => tine(c, b, t0 + at, midi, vol, dur, bell);
  // Cada sonido es una frasecita musical en Do mayor: los píos cantan las notas del acorde (en la octava del pollito,
  // 2,6-4,2 kHz) y una kalimba las armoniza dos octavas más abajo. Antes eran píos sueltos, sin música.
  switch (kind) {
    case 'happy': // contento: arpegio mayor que sube (Do-Mi-Sol)
      N(0, 100, 0.07); // Mi7
      N(0.1, 103, 0.07); // Sol7
      N(0.2, 108, 0.09, 1.05); // Do8
      K(0, 76, 0.45);
      K(0.1, 79, 0.45);
      K(0.2, 84, 0.55, 1.1);
      break;
    case 'tuned': // ¡afinada!: arpegio de séptima mayor y un acorde de campanas, con trino al final
      [100, 103, 107, 108].forEach((m, k) => {
        N(k * 0.085, m, 0.06, 0.9 + k * 0.05);
        K(k * 0.085, m - 24, 0.4);
      });
      N(0.38, 108, 0.16, 1.05, true, 48);
      K(0.38, 72, 0.45, 1.6, true);
      K(0.38, 79, 0.35, 1.6, true);
      K(0.38, 84, 0.3, 1.6, true);
      break;
    case 'done': // ¡hecho!: «ta-dá» de quinta a tónica
      N(0, 103, 0.07);
      N(0.13, 108, 0.12, 1.05);
      K(0, 79, 0.5);
      K(0.13, 84, 0.6, 1.3, true);
      break;
    case 'pip': // al tocarlo: un «¡pío!» con su nota
      N(0, 103, 0.075);
      K(0, 79, 0.4, 0.6);
      break;
    case 'flat': // «¿pío?» (nota baja): tercera menor que sube, como preguntando
      P(0, hz(97), hz(98), hz(103), 0.17, 0.95);
      K(0, 74, 0.35, 0.5);
      K(0.12, 77, 0.4, 0.7);
      break;
    case 'sharp': // nota alta: intervalo que baja (un poco quejoso)
      P(0, hz(104), hz(105), hz(98), 0.19, 0.9);
      K(0, 81, 0.35, 0.5);
      K(0.12, 77, 0.35, 0.7);
      break;
    case 'think': // pensando: marimba suave en cuartas y un piíto
      K(0, 67, 0.3, 0.7);
      K(0.28, 72, 0.25, 0.7);
      N(0.28, 103, 0.05, 0.4);
      break;
    case 'sleep': // dormirse: nanita que baja (Sol-Mi-Do) con píos lentos que se apagan
      K(0, 79, 0.3, 1.2, true);
      K(0.45, 76, 0.25, 1.2, true);
      K(0.9, 72, 0.22, 1.6, true);
      N(0, 98, 0.16, 0.45, false, 20);
      N(0.5, 96, 0.2, 0.3, false, 16);
      break;
  }
  return peeps;
}
