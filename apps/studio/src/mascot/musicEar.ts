/**
 * Dyli baila con la música (18-nov: «que reaccione con la música, como una gota de agua encima de un parlante»).
 *
 * Una gota sobre un altavoz: el cono empuja la gota hacia arriba con cada golpe grave (rebota y se aplasta), y la
 * vibración levanta ondas estacionarias en su superficie (modos de Rayleigh / ondas de Faraday): con graves, pocas
 * ondas anchas (n = 2-3, la gota se ovala); con agudos, muchas ondas pequeñas (n = 6-9, una corona). Aquí se escucha
 * lo que suena en el PC (la misma captura «loopback» que usa el oído de Dyli, ownVoice.ts) y se resume en:
 *  - bass / mid / high 0-1 con su propio control de nivel (sirve igual con el volumen alto o bajo);
 *  - kick: golpe de bombo/bajo (subida brusca de graves), con su instante;
 *  - centroid 0-1: lo «brillante» que es el sonido (decide cuántas ondas tiene la corona).
 * Se abre después de la pantalla de carga (abrir la captura bloquea Electron ~0,5 s) y se puede apagar con
 * localStorage imelody.dyli.music = '0'.
 */
import { keyFromChroma } from '@imelody/core';
import { afterStartup } from '../startup';
import { pcReference, pcTap } from './desk/ownVoice';

export const musicEar = {
  bass: 0, mid: 0, high: 0, level: 0, centroid: 0.3, kick: 0, kickAt: -1e9, active: false,
  /** Tonalidad de lo que suena (perfiles de Krumhansl sobre el croma acumulado), con su instante; null = aún no. */
  key: null as null | { tonic: number; minor: boolean; at: number },
  /** 0-1: ¿son instrumentos (música) o voces hablando? (18-nov: «que toque la guitarra solo con instrumentos, no con
   *  voces»). Ver classify() más abajo. */
  instrument: 0,
};
// Para distinguir música de voz (18-nov, calibrado con grabaciones reales: tu voz, voz sintética, GuitarSet y tu
// carpeta de Música): energía de la banda de la voz en dB y planitud espectral, cada 20 ms, 2 s de memoria.
let anCls: AnalyserNode | null = null;
let clsBins: Float32Array<ArrayBuffer> | null = null;
const envDb: number[] = [];
const flatBuf: number[] = [];
let envAt = 0;
let classAt = 0;
/**
 * Voz hablada frente a instrumentos:
 *  - modulación silábica: la voz sube y baja de golpe varias veces por segundo (|Δ| medio de la envolvente 300-3400 Hz:
 *    voz 3,3-5,2 dB por paso de 20 ms; música 0,7-2,7);
 *  - planitud espectral (300-3000 Hz): la voz tiene consonantes ruidosas (0,11-0,28); la música es tonal (0,005-0,11).
 * puntuación = (mod − 3)/0,8 + (planitud − 0,1)/0,06 → voz ≥ 0,9, música ≤ −0,2 en las pruebas; corte en 0,35.
 */
function classify(): void {
  if (envDb.length < 40) return;
  let d = 0;
  for (let i = 1; i < envDb.length; i++) d += Math.abs(envDb[i]! - envDb[i - 1]!);
  const mod = d / (envDb.length - 1);
  const flat = flatBuf.reduce((a, b) => a + b, 0) / flatBuf.length;
  const speech = (mod - 3) / 0.8 + (flat - 0.1) / 0.06;
  const target = 1 / (1 + Math.exp((speech - 0.35) * 2.5));
  musicEar.instrument += (target - musicEar.instrument) * 0.3;
}
let anKey: AnalyserNode | null = null;
let keyBins: Float32Array<ArrayBuffer> | null = null;
const chroma = new Array<number>(12).fill(0);
let keyAt = 0;
let chromaAt = 0;
let an: AnalyserNode | null = null;
let bins: Uint8Array<ArrayBuffer> | null = null;
let started = false;
let lastAt = 0;
const peak = { bass: 0.05, mid: 0.05, high: 0.05 };
let bassAvg = 0;
let prevBass = 0;

function enabled(): boolean {
  try {
    return localStorage.getItem('imelody.dyli.music') !== '0';
  } catch {
    return true;
  }
}

/** Empieza a escuchar (una vez por ventana). */
export function startMusicEar(): void {
  if (started || typeof window === 'undefined' || !enabled()) return;
  started = true;
  void (async () => {
    await afterStartup();
    // Si el oído de Dyli ya abrió la captura, se comparte; si no, se abre aquí.
    if (!pcTap()) await pcReference();
    const tap = pcTap();
    if (!tap) return;
    an = tap.ctx.createAnalyser();
    an.fftSize = 1024;
    an.smoothingTimeConstant = 0.35;
    tap.src.connect(an);
    bins = new Uint8Array(an.frequencyBinCount);
    anKey = tap.ctx.createAnalyser();
    anKey.fftSize = 8192;
    anKey.smoothingTimeConstant = 0;
    tap.src.connect(anKey);
    keyBins = new Float32Array(anKey.frequencyBinCount);
    anCls = tap.ctx.createAnalyser();
    anCls.fftSize = 2048;
    anCls.smoothingTimeConstant = 0.35;
    tap.src.connect(anCls);
    clsBins = new Float32Array(anCls.frequencyBinCount);
    musicEar.active = true;
  })();
}

const band = (b: Uint8Array, hz: number, lo: number, hi: number) => {
  const i0 = Math.max(1, Math.floor(lo / hz)), i1 = Math.min(b.length - 1, Math.ceil(hi / hz));
  let s = 0;
  for (let i = i0; i <= i1; i++) { const v = b[i]! / 255; s += v * v; }
  return Math.sqrt(s / Math.max(1, i1 - i0 + 1));
};

/** Actualiza (como mucho cada 8 ms; la llama el bucle de dibujo). */
export function hearMusic(now: number): typeof musicEar {
  if (!an || !bins || now - lastAt < 8) return musicEar;
  const dt = Math.min(0.1, (now - lastAt) / 1000);
  lastAt = now;
  an.getByteFrequencyData(bins);
  const hz = an.context.sampleRate / an.fftSize;
  const raw = { bass: band(bins, hz, 35, 160), mid: band(bins, hz, 160, 2000), high: band(bins, hz, 2000, 9000) };
  // Control de nivel por banda: el pico sube al instante y baja despacio (~4 s); el silencio no se amplifica.
  for (const k of ['bass', 'mid', 'high'] as const) {
    peak[k] = Math.max(raw[k], peak[k] * Math.exp(-dt / 4), 0.04);
    const v = Math.max(0, (raw[k] - 0.03) / peak[k]);
    const cur = musicEar[k];
    musicEar[k] = cur + (Math.min(1, v) - cur) * (v > cur ? 0.6 : 1 - Math.exp(-dt * 7));
  }
  musicEar.level = Math.min(1, (raw.bass + raw.mid + raw.high) * 1.4);
  // muestras para distinguir voz de instrumentos (cada 20 ms, 2 s de memoria)
  if (anCls && clsBins && now - envAt > 20) {
    envAt = now;
    anCls.getFloatFrequencyData(clsBins);
    const hzC = anCls.context.sampleRate / anCls.fftSize;
    let pe = 0, ne = 0, lg = 0, lin = 0, nf = 0;
    for (let i = Math.floor(300 / hzC); i <= Math.ceil(3400 / hzC); i++) {
      const pw = Math.pow(10, clsBins[i]! / 10);
      pe += pw; ne++;
      if (i * hzC <= 3000) { lg += Math.log(pw + 1e-14); lin += pw; nf++; }
    }
    envDb.push(10 * Math.log10(pe / Math.max(1, ne) + 1e-14));
    flatBuf.push(Math.exp(lg / Math.max(1, nf)) / (lin / Math.max(1, nf) + 1e-14));
    if (envDb.length > 100) { envDb.shift(); flatBuf.shift(); }
  }
  if (now - classAt > 250) {
    classAt = now;
    if (musicEar.level > 0.04) classify();
    else musicEar.instrument *= 0.7;
  }
  const tot = raw.bass + raw.mid + raw.high + 1e-6;
  musicEar.centroid += ((raw.mid * 0.5 + raw.high) / tot - musicEar.centroid) * (1 - Math.exp(-dt * 3));
  // Golpe: los graves suben de golpe por encima de su media reciente.
  const flux = raw.bass - prevBass;
  prevBass = raw.bass;
  bassAvg += (raw.bass - bassAvg) * (1 - Math.exp(-dt * 2.5));
  if (flux > 0.035 && raw.bass > bassAvg * 1.18 && raw.bass > 0.12 && now - musicEar.kickAt > 170) {
    musicEar.kickAt = now;
    musicEar.kick = Math.min(1, 0.4 + (raw.bass / peak.bass) * 0.6);
  }
  musicEar.kick *= Math.exp(-dt * 9);
  // Tonalidad: croma (energía por nota, 110-2000 Hz) cada 200 ms con música, que se olvida en ~12 s.
  if (anKey && keyBins && musicEar.level > 0.06 && now - chromaAt > 200) {
    chromaAt = now;
    anKey.getFloatFrequencyData(keyBins);
    const hzK = anKey.context.sampleRate / anKey.fftSize;
    for (let k = 0; k < 12; k++) chroma[k]! *= 0.983;
    const frame = new Array<number>(12).fill(0);
    for (let i = Math.ceil(110 / hzK); i < Math.min(keyBins.length - 1, 2000 / hzK); i++) {
      const v = keyBins[i]!;
      // solo picos (un parcial, no el ruido de alrededor)
      if (v < -70 || v < keyBins[i - 1]! || v < keyBins[i + 1]!) continue;
      const midi = 69 + 12 * Math.log2((i * hzK) / 440);
      const pc = ((Math.round(midi) % 12) + 12) % 12;
      frame[pc]! += Math.pow(10, v / 20);
    }
    const tot = frame.reduce((a, b) => a + b, 0) || 1;
    for (let k = 0; k < 12; k++) chroma[k]! += frame[k]! / tot;
    if (now - keyAt > 1000) {
      keyAt = now;
      const best = keyFromChroma(chroma)[0];
      if (best && best.score > 0.55) musicEar.key = { tonic: best.tonic, minor: best.minor, at: now };
    }
  }
  return musicEar;
}
