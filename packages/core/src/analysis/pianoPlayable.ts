/**
 * De la transcripción del piano a algo que una persona puede tocar y leer.
 *
 * La red da cada nota con su momento exacto, pero también cosas que ninguna mano toca: notas
 * fantasma (muy cortas y flojas), la misma tecla repetida en milisegundos, acordes de 7 notas en una
 * mano o con 2 octavas de abertura. Y el reparto por el Do central no es como se toca: una melodía
 * que baja a Si3 sigue siendo de la derecha.
 *
 *  1. Fuera lo que no es una nota tocada: fantasmas y repeticiones imposibles.
 *  2. Los acordes «rodados» (notas a pocos ms) se juntan en un solo ataque.
 *  3. Cada ataque se reparte entre las dos manos por donde mejor encaja: abertura de cada mano
 *     (como mucho una décima), cuántas notas (como mucho cinco), cerca de donde estaba la mano y,
 *     si dudas, por el Do central.
 *  4. Si una mano no llega, se quitan primero las octavas dobladas y las notas de en medio: la
 *     derecha conserva la de arriba (la melodía) y la izquierda la de abajo (el bajo).
 *  5. Un salto de más de una octava en menos de 80 ms no lo hace nadie: esa nota se quita.
 *
 * También el reloj por pulsos (no por compases) y el tempo como se escribiría.
 */
import { beatClock } from './songExport.js';

/** [inicio s, fin s, midi, fuerza 0-1, mano (0 izquierda, 1 derecha)]. */
export type HandNote = [number, number, number, number, 0 | 1];
type T4 = [number, number, number, number];

/** Lo que abre una mano adulta normal: una décima (16 semitonos con las teclas negras justas; 14 cómodo). */
export const HAND_SPAN = 14;
export const HAND_MAX_NOTES = 5;
/** Notas que empiezan a menos de esto son el mismo ataque (un acorde un poco «rodado»). */
const CHORD_WINDOW = 0.035;

export function playablePiano(notes: T4[], options: { span?: number; maxNotes?: number } = {}): HandNote[] {
  const span = options.span ?? HAND_SPAN;
  const maxNotes = options.maxNotes ?? HAND_MAX_NOTES;
  // 1. Fantasmas y repeticiones.
  const clean = notes
    .filter((n) => n[1] - n[0] >= 0.03 && !(n[3] < 0.1 && n[1] - n[0] < 0.08))
    .sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  const lastStart = new Map<number, number>();
  const kept: T4[] = [];
  for (const n of clean) {
    const prev = lastStart.get(n[2]);
    if (prev !== undefined && n[0] - prev < 0.06) continue;
    lastStart.set(n[2], n[0]);
    kept.push([n[0], n[1], n[2], n[3]]);
  }
  // 2. Ataques: grupos de notas casi a la vez, con el momento de la primera.
  const groups: T4[][] = [];
  for (const n of kept) {
    const g = groups[groups.length - 1];
    if (g && n[0] - g[0]![0] <= CHORD_WINDOW) {
      if (!g.some((x) => x[2] === n[2])) g.push(n);
    } else groups.push([n]);
  }
  // 3-5. Reparto entre manos.
  let centerL = 48;
  let centerR = 67;
  let lastL: { t: number; lo: number; hi: number } | null = null;
  let lastR: { t: number; lo: number; hi: number } | null = null;
  const out: HandNote[] = [];
  for (const g of groups) {
    const t = g[0]![0];
    const at = g.map((n) => [t, n[1], n[2], n[3]] as T4).sort((a, b) => a[2] - b[2]);
    const midis = at.map((n) => n[2]);
    let best = { k: 0, cost: Infinity };
    for (let k = 0; k <= midis.length; k++) {
      const left = midis.slice(0, k);
      const right = midis.slice(k);
      let cost = 0;
      const handCost = (list: number[], center: number) => {
        if (!list.length) return 0;
        const lo = list[0]!;
        const hi = list[list.length - 1]!;
        let c = Math.max(0, hi - lo - span) * 4 + Math.max(0, list.length - maxNotes) * 6;
        c += Math.abs((lo + hi) / 2 - center) * 0.08;
        return c;
      };
      cost += handCost(left, centerL) + handCost(right, centerR);
      // Si dudas, la derecha arriba del Do central y la izquierda abajo.
      if (left.length) cost += Math.max(0, left[left.length - 1]! - 64) * 0.25;
      if (right.length) cost += Math.max(0, 55 - right[0]!) * 0.25;
      if (cost < best.cost) best = { k, cost };
    }
    const fit = (list: T4[], hand: 0 | 1): T4[] => {
      let l = list.slice();
      // Octavas dobladas: sobran las de dentro.
      const dup = (x: T4) => l.some((y) => y !== x && (y[2] - x[2]) % 12 === 0);
      while (l.length > maxNotes || (l.length > 1 && l[l.length - 1]![2] - l[0]![2] > span)) {
        const inner = l.slice(1, -1);
        const victim = inner.find(dup) ?? inner[Math.floor(inner.length / 2)] ?? (hand === 1 ? l[0] : l[l.length - 1]);
        l = l.filter((x) => x !== victim);
      }
      return l;
    };
    let left = fit(at.slice(0, best.k), 0);
    let right = fit(at.slice(best.k), 1);
    // 5. Saltos imposibles: más de una octava en menos de 80 ms desde lo último de esa mano.
    const reach = (list: T4[], last: { t: number; lo: number; hi: number } | null) =>
      !last || !list.length || t - last.t >= 0.08 || (list[0]![2] >= last.lo - 12 && list[list.length - 1]![2] <= last.hi + 12);
    if (!reach(left, lastL)) left = [];
    if (!reach(right, lastR)) right = [];
    for (const n of left) out.push([n[0], n[1], n[2], n[3], 0]);
    for (const n of right) out.push([n[0], n[1], n[2], n[3], 1]);
    if (left.length) {
      centerL = centerL * 0.6 + ((left[0]![2] + left[left.length - 1]![2]) / 2) * 0.4;
      lastL = { t, lo: left[0]![2], hi: left[left.length - 1]![2] };
    }
    if (right.length) {
      centerR = centerR * 0.6 + ((right[0]![2] + right[right.length - 1]![2]) / 2) * 0.4;
      lastR = { t, lo: right[0]![2], hi: right[right.length - 1]![2] };
    }
  }
  return out;
}

type Bar = { start: number; end: number; bar: string };

/**
 * Segundos → negras siguiendo cada PULSO de la canción (no el compás entero): en una grabación en
 * vivo el tempo se mueve dentro del compás, y repartir el compás a partes iguales corría las notas.
 * `beats` son los pulsos detectados; si no casan con los compases, se usa el reloj por compases.
 */
export function pulseClock(bars: Bar[], beats: number[] | undefined, beatsPerBar = 4, factor: 1 | 2 | 0.5 = 1): (t: number) => number {
  // `factor`: pulsos detectados por negra escrita (2 si el detector contaba corcheas; 0,5 si blancas).
  const byBar = beatClock(bars, beatsPerBar);
  if (!beats || beats.length < 8 || !bars.length) return byBar;
  // El pulso con el que empieza el primer compás.
  let i0 = -1;
  for (let i = 0; i < beats.length; i++) if (Math.abs(beats[i]! - bars[0]!.start) < 0.06) { i0 = i; break; }
  if (i0 < 0) return byBar;
  const list = beats.slice(i0);
  // Los compases deben caer sobre los pulsos: si no, mejor el reloj por compases.
  const per = beatsPerBar * factor;
  const check = bars.slice(0, 8).every((b, k) => list[k * per] === undefined || Math.abs(list[k * per]! - b.start) < 0.08);
  if (!check) return byBar;
  return (t) => {
    if (t < list[0]! || t >= list[list.length - 1]!) return byBar(t);
    let lo = 0;
    let hi = list.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (list[mid]! <= t) lo = mid;
      else hi = mid;
    }
    return (lo + (t - list[lo]!) / Math.max(1e-3, list[lo + 1]! - list[lo]!)) / factor;
  };
}

/**
 * El tempo como se escribiría: el detector a veces cuenta el doble (corcheas como pulsos, 160 en vez
 * de 80) o la mitad. Una canción se escribe casi siempre entre 60 y 150 negras por minuto; fuera de
 * eso, se juntan dos compases en uno (o se parte cada uno en dos) y el tempo se ajusta.
 */
export function writtenBars(bars: Bar[], bpm: number | null): { bars: Bar[]; bpm: number | null; factor: 1 | 2 | 0.5 } {
  if (!bpm || bars.length < 2) return { bars, bpm, factor: 1 };
  if (bpm >= 150) {
    const out: Bar[] = [];
    for (let i = 0; i < bars.length; i += 2) {
      const a = bars[i]!;
      const b = bars[i + 1];
      const first = a.bar.split(/\s+/).filter(Boolean)[0] ?? '';
      const second = b ? (b.bar.split(/\s+/).filter(Boolean)[0] ?? first) : first;
      out.push({ start: a.start, end: b ? b.end : a.end + (a.end - a.start), bar: second && second !== first ? `${first} ${second}` : first });
    }
    return { bars: out, bpm: Math.round(bpm / 2), factor: 2 };
  }
  if (bpm < 58) {
    const out: Bar[] = [];
    for (const b of bars) {
      const syms = b.bar.split(/\s+/).filter(Boolean);
      const mid = (b.start + b.end) / 2;
      out.push({ start: b.start, end: mid, bar: syms[0] ?? '' }, { start: mid, end: b.end, bar: syms[1] ?? syms[0] ?? '' });
    }
    return { bars: out, bpm: Math.round(bpm * 2), factor: 0.5 };
  }
  return { bars, bpm, factor: 1 };
}
