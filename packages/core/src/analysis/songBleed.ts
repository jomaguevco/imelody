/**
 * ¿Tu voz, o la canción que se cuela por el micro? Comparando ESPECTROS, lectura a lectura.
 *
 * Lo que se cuela es la canción (que la app conoce: es lo que está sonando) un poco más baja y con el
 * color de los altavoces y la sala. Así que:
 *  1. el acoplamiento altavoces → micro se estima en cada lectura como la MEDIANA, en todas las
 *     frecuencias donde la canción suena, de micro / canción (tu voz solo ocupa unos pocos armónicos,
 *     y no mueve la mediana);
 *  2. en los armónicos de la altura detectada se mira cuánto del micro NO se explica por la canción
 *     (con margen para el color de la sala). Tu voz pone energía ahí; lo colado, no.
 *
 * No aprende nada (no necesita huecos ni que calles al principio) y vale aunque cantes la misma nota
 * que la canción: tu voz al lado del micro suena mucho más que su copia que llega desde los altavoces.
 * Sustituye a GapGate para el micro: aquella aprendía en los huecos y, si cantabas en ellos (coros,
 * adornos), aprendía tu voz como «canción» y la tiraba (9 % de lecturas buenas perdidas, medido).
 */
import { magnitudeSpectrum } from './listen.js';

export interface BleedVerdict {
  voice: boolean;
  /** Fracción de la energía de los armónicos que no explica la canción (0-1). */
  score: number;
  /** Acoplamiento estimado (micro / canción) o null si la canción no suena ahora. */
  gain: number | null;
}

export class SongBleedGate {
  private readonly refs: { mags: Float64Array; sr: number }[] = [];

  constructor(
    /** Lecturas de la canción que se guardan (cada ~20 ms): cubren hasta ~0,3 s de retraso altavoces → micro. */
    private readonly keep = 16,
    /** Margen para el color de altavoces y sala: hasta ×2 (6 dB) por encima de lo esperado sigue siendo canción. */
    private readonly tolerance = 2,
    /** Medido (tests): lo colado sale 0,00 siempre; una voz, 0,35-0,75 (y más baja si la música entra muy fuerte). */
    private readonly threshold = 0.2,
  ) {}

  /** Lo que suena de la canción ahora (las mismas muestras que van a los altavoces). */
  pushReference(samples: Float32Array, sampleRate: number): void {
    this.refs.push({ mags: magnitudeSpectrum(samples), sr: sampleRate });
    if (this.refs.length > this.keep) this.refs.shift();
  }

  reset(): void {
    this.refs.length = 0;
  }

  /** ¿La altura `f0` que oye el micro en `mic` es tu voz? */
  judge(mic: Float32Array, sampleRate: number, f0: number): BleedVerdict {
    if (!this.refs.length) return { voice: true, score: 1, gain: null };
    const M = magnitudeSpectrum(mic);
    const micBin = sampleRate / mic.length;
    const lo = Math.max(1, Math.floor(150 / micBin));
    const hi = Math.min(M.length - 2, Math.ceil(4000 / micBin));
    // Cada lectura guardada de la canción, en las frecuencias del micro.
    const frames = this.refs.map((r) => {
      const refBin = r.sr / (r.mags.length * 2);
      const out = new Float64Array(M.length);
      for (let i = 0; i < M.length; i++) {
        const j = Math.round((i * micBin) / refBin);
        out[i] = j < r.mags.length ? r.mags[j]! : 0;
      }
      return out;
    });
    // 1. ¿Con qué instante de la canción encaja lo que oye el micro? (el retraso altavoces → micro no se
    //    conoce y cambia según el equipo). Para cada uno: acoplamiento = mediana de log(micro / canción) donde
    //    la canción suena, y encaje = lo que se aparta el resto de esa mediana. Se queda el que mejor encaja.
    let best: { k: number; gain: number; fit: number } | null = null;
    const d: number[] = [];
    frames.forEach((R, k) => {
      let peak = 0;
      for (let i = lo; i <= hi; i++) peak = Math.max(peak, R[i]!);
      if (peak < 1e-4) return;
      d.length = 0;
      for (let i = lo; i <= hi; i++) if (R[i]! > peak * 0.05 && M[i]! > 0) d.push(Math.log(M[i]! / R[i]!));
      if (d.length < 8) return;
      d.sort((a, b) => a - b);
      const g = d[d.length >> 1]!;
      for (let i = 0; i < d.length; i++) d[i] = Math.abs(d[i]! - g);
      d.sort((a, b) => a - b);
      const fit = d[d.length >> 1]!;
      if (!best || fit < best.fit) best = { k, gain: g, fit };
    });
    if (!best) return { voice: true, score: 1, gain: null };
    const { k: bk, gain: lg } = best as { k: number; gain: number; fit: number };
    const gain = Math.exp(lg);
    // La canción alineada (con sus vecinas, por si el retraso cae entre dos lecturas).
    const near = frames.slice(Math.max(0, bk - 1), bk + 2);
    // 2. Los armónicos de lo que se oye: ¿cuánto no lo explica la canción?
    let excess = 0;
    let total = 0;
    for (let h = 1; h <= 6; h++) {
      const k = Math.round((h * f0) / micBin);
      if (k + 1 >= M.length || h * f0 > 5000) break;
      const m = Math.max(M[k - 1]!, M[k]!, M[k + 1]!);
      let r = 0;
      for (const R of near) r = Math.max(r, R[k - 1]!, R[k]!, R[k + 1]!);
      excess += Math.max(0, m - gain * r * this.tolerance);
      total += m;
    }
    const score = total > 0 ? excess / total : 0;
    return { voice: score > this.threshold, score, gain };
  }
}