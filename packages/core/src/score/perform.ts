/**
 * Tocar una partitura como la tocaría una persona (18-nov). Antes la app la tocaba «a máquina»: todas las notas con
 * la misma fuerza, a tempo de metrónomo, cortadas al 95 % y sin pedal; en la Balada n.º 1 de Chopin se oía plano.
 *
 * Lo que se hace ahora, con lo que trae la partitura (matices, reguladores, acentos, pedal, rit., calderones):
 *  - FUERZA: el nivel de cada matiz (pp…ff), los reguladores como rampas hasta el siguiente matiz, sf/acentos, la
 *    melodía (la nota aguda de la mano derecha) por encima del acompañamiento, el tiempo fuerte del compás un poco
 *    más marcado y una pequeña variación humana.
 *  - PEDAL: el de la partitura (cada «Ped.» es un cambio de pedal); si una obra de piano no trae, se pone como lo haría
 *    un pianista: se cambia en cada armonía nueva del bajo, y como mucho dura un compás.
 *  - TIEMPO: rit./rall. frenan poco a poco hasta «a tempo», los calderones se sostienen, el final se retiene un poco,
 *    los acordes grandes se arpegian unos milisegundos y la melodía se adelanta un pelo (como hacen los pianistas).
 *  - DURACIÓN: legato pegado, staccato corto, y el pedal sostiene lo que la mano suelta.
 */
import type { Score, ScoreMark } from './musicxml.js';

export interface PerformedNote {
  midi: number;
  /** Segundos desde el principio. */
  start: number;
  duration: number;
  /** Fuerza 0-1. */
  velocity: number;
  part: number;
  staff: number;
}

export interface PerformOptions {
  /** Negra → segundo (con los cambios de tempo y la respiración de expressiveTempo ya aplicados). */
  secAt: (beat: number) => number;
  /** Partes que suenan (null: todas). */
  parts?: number[] | null;
  /** Pedal: el escrito (y si no hay, automático en piano), solo automático, o sin pedal. */
  pedal?: 'score' | 'auto' | 'off';
  /** 0 = máquina, 1 = humano (variación de fuerza y tiempo). */
  humanize?: number;
}

/** Generador pseudoaleatorio con semilla: la misma obra suena igual cada vez. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 4294967296) * 2 - 1;
  };
}

const allMarks = (score: Score): ScoreMark[] => score.parts.flatMap((p) => p.marks ?? []).sort((a, b) => a.start - b.start);

/**
 * Cuánto se estira el tempo en cada negra (1 = como está escrito, 0,8 = un 20 % más lento): rit. hasta «a tempo» (o
 * como mucho 8 negras), calderones y el final de la obra. Lo usan el reloj de las vistas y la interpretación, así el
 * cursor, la cascada y el sonido van juntos.
 */
export function expressiveTempo(score: Score): (beat: number) => number {
  const segs: { from: number; to: number; f0: number; f1: number }[] = [];
  const marks = allMarks(score);
  marks.forEach((m, i) => {
    if (m.kind !== 'rit') return;
    const end = marks.slice(i + 1).find((x) => x.kind === 'a-tempo' || x.kind === 'accel' || x.kind === 'rit');
    const to = Math.min(end?.start ?? Infinity, m.start + 8);
    if (to > m.start) segs.push({ from: m.start, to, f0: 1, f1: 0.72 });
  });
  // Calderones: la nota (y lo que suena con ella) dura casi el doble.
  for (const p of score.parts)
    for (const n of p.notes) if (n.fermata && n.duration > 0) segs.push({ from: n.start, to: n.start + n.duration, f0: 0.55, f1: 0.55 });
  // El final se retiene: las dos últimas negras van frenando.
  const last = score.measures[score.measures.length - 1];
  if (last) {
    const end = last.start + last.length;
    segs.push({ from: Math.max(0, end - 2.5), to: end, f0: 1, f1: 0.7 });
  }
  return (b: number) => {
    let f = 1;
    for (const s of segs) {
      if (b < s.from || b >= s.to) continue;
      const k = (b - s.from) / (s.to - s.from);
      f = Math.min(f, s.f0 + (s.f1 - s.f0) * k);
    }
    return f;
  };
}

/** Nivel del matiz (0-1) en cada negra de un pentagrama, con los reguladores como rampas. */
function dynamicCurve(marks: ScoreMark[], staff: number): (beat: number) => number {
  const mine = marks.filter((m) => !m.staff || m.staff === staff || marks.every((x) => !x.staff || x.staff === m.staff));
  const levels = mine.filter((m) => m.kind === 'dynamic' && !m.sudden && m.value !== undefined);
  // Si hay matices en otro pentagrama y no en este, valen para los dos (en el piano se escriben en medio).
  const lv = levels.length ? levels : marks.filter((m) => m.kind === 'dynamic' && !m.sudden && m.value !== undefined);
  const base = (b: number) => {
    let v = 0.55;
    for (const m of lv) {
      if (m.start > b + 1e-6) break;
      v = m.value!;
    }
    return v;
  };
  const ramps: { from: number; to: number; delta: number }[] = [];
  const w = mine.length ? mine : marks;
  w.forEach((m, i) => {
    if (m.kind !== 'cresc' && m.kind !== 'dim') return;
    const stop = w.slice(i + 1).find((x) => x.kind === 'wedge-stop' || x.kind === 'cresc' || x.kind === 'dim' || x.kind === 'dynamic');
    const to = Math.min(stop?.start ?? m.start + 4, m.start + 16);
    // Hasta el siguiente matiz si llega pronto; si no, un escalón (de p a mf, p. ej.).
    const next = lv.find((x) => x.start >= to - 0.01 && x.start <= to + 2);
    const from = base(m.start);
    const target = next?.value ?? Math.max(0.15, Math.min(1, from + (m.kind === 'cresc' ? 0.16 : -0.16)));
    if (to > m.start) ramps.push({ from: m.start, to, delta: target - from });
  });
  return (b: number) => {
    let v = base(b);
    for (const r of ramps) {
      if (b <= r.from) continue;
      // Si después llega el matiz escrito, la base ya lo recoge; la rampa solo cubre el camino.
      if (b >= r.to) {
        // Pasado el regulador se queda en su nivel hasta el siguiente matiz escrito (no se acumulan).
        if (!lv.some((x) => x.start > r.from + 0.01 && x.start <= b + 1e-6)) v += r.delta;
        continue;
      }
      v += (r.delta * (b - r.from)) / (r.to - r.from);
    }
    return Math.max(0.08, Math.min(1, v));
  };
}

export function performScore(score: Score, opts: PerformOptions): PerformedNote[] {
  const { secAt } = opts;
  const human = opts.humanize ?? 1;
  const rand = rng(score.parts.reduce((a, p) => a + p.notes.length, 7) * 2654435761);
  const out: PerformedNote[] = [];
  const marksAll = allMarks(score);

  score.parts.forEach((p, pi) => {
    if (opts.parts && !opts.parts.includes(pi)) return;
    const marks = (p.marks ?? []).slice().sort((a, b) => a.start - b.start);
    const curves = new Map<number, (b: number) => number>();
    const curve = (staff: number) => {
      let c = curves.get(staff);
      if (!c) curves.set(staff, (c = dynamicCurve(marks.length ? marks : marksAll, staff)));
      return c;
    };
    const sudden = marks.filter((m) => m.kind === 'dynamic' && m.sudden);

    /* --- Notas que suenan (las ligadas unidas a la que continúan) --- */
    type N = { midi: number; start: number; end: number; staff: number; staccato: boolean; accent: boolean; tenuto: boolean; measure: number };
    const notes: N[] = [];
    const open = new Map<string, N>();
    for (const n of [...p.notes].sort((a, b) => a.start - b.start)) {
      if (n.grace) continue;
      const k = `${n.midi}|${n.staff}`;
      const prev = open.get(k);
      if (n.tieStop && prev && Math.abs(prev.end - n.start) < 0.02) {
        prev.end = n.start + n.duration;
        continue;
      }
      const note: N = { midi: n.midi, start: n.start, end: n.start + Math.max(0.05, n.duration), staff: n.staff, staccato: !!n.staccato, accent: !!n.accent, tenuto: !!n.tenuto, measure: n.measure };
      notes.push(note);
      open.set(k, note);
    }
    if (!notes.length) return;

    /* --- Grupos de notas que empiezan a la vez (para voces y arpegiado) --- */
    const groups = new Map<number, N[]>();
    for (const n of notes) {
      const key = Math.round(n.start * 96);
      const g = groups.get(key);
      if (g) g.push(n);
      else groups.set(key, [n]);
    }
    const isPiano = p.staves >= 2 || /piano|pno|klavier|keyboard|clave/i.test(p.name);

    /* --- Pedal (en negras): momentos en que se cambia y en que se suelta --- */
    const pedalMarks = marks.filter((m) => m.kind.startsWith('pedal'));
    const mode = opts.pedal ?? 'score';
    const changes: number[] = [];
    const ups: number[] = [];
    if (mode !== 'off') {
      if (mode === 'score' && pedalMarks.length >= 2) {
        for (const m of pedalMarks) (m.kind === 'pedal-up' ? ups : changes).push(m.start);
      } else if (isPiano) {
        // Automático: cambiar con cada armonía nueva del bajo (en tiempo fuerte) y en cada compás.
        let lastBass = -1;
        for (const m of score.measures) changes.push(m.start);
        const lows = [...groups.values()].map((g) => ({ t: g[0]!.start, low: Math.min(...g.map((x) => x.midi)), lh: g.some((x) => x.staff >= 2 || x.midi < 55) })).sort((a, b) => a.t - b.t);
        for (const g of lows) {
          if (!g.lh) continue;
          const m = score.measures.find((x) => x.start <= g.t + 1e-6 && x.start + x.length > g.t + 1e-6);
          const beatLen = m ? 4 / m.beatType : 1;
          const onBeat = m ? Math.abs(((g.t - m.start) / beatLen) % 1) < 0.01 : true;
          if (onBeat && g.low % 12 !== lastBass) changes.push(g.t);
          lastBass = g.low % 12;
        }
      }
      // Staccato seco en el bajo: no se pone pedal automático encima (sonaría sucio).
    }
    changes.sort((a, b) => a - b);
    ups.sort((a, b) => a - b);
    /** Hasta cuándo sostiene el pedal una nota soltada en `b` (en negras), o null si no hay pedal ahí. */
    const pedalHold = (b: number): number | null => {
      if (!changes.length) return null;
      // Último cambio antes de soltar y siguiente cambio o soltada después.
      let lo = 0;
      let hi = changes.length - 1;
      let idx = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (changes[mid]! <= b + 1e-6) {
          idx = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      if (idx < 0) return null;
      const down = changes[idx]!;
      if (ups.some((u) => u > down && u <= b)) return null;
      const nextChange = changes[idx + 1] ?? Infinity;
      const nextUp = ups.find((u) => u > b) ?? Infinity;
      // Como mucho, el pedal de la partitura leída dura dos compases (al PDF se le escapan muchos «*»).
      const m = score.measures.find((x) => x.start <= down + 1e-6 && x.start + x.length > down + 1e-6);
      const cap = down + (m ? m.length : 4) * (mode === 'score' && pedalMarks.length >= 2 ? 2 : 1);
      const until = Math.min(nextChange, nextUp, cap);
      return until > b ? until : null;
    };

    /* --- Cada nota --- */
    for (const g of groups.values()) {
      g.sort((a, b) => a.midi - b.midi);
      const t = g[0]!.start;
      const m = score.measures.find((x) => x.start <= t + 1e-6 && x.start + x.length > t + 1e-6);
      const beatLen = m ? 4 / m.beatType : 1;
      const posInBar = m ? (t - m.start) / beatLen : 0;
      const downbeat = Math.abs(posInBar) < 0.01;
      const strong = !downbeat && m && m.beats >= 4 && Math.abs(posInBar - m.beats / 2) < 0.01;
      const rh = g.filter((n) => n.staff === 1 || (!isPiano && true));
      const top = rh.length ? rh[rh.length - 1]! : null;
      const lowLH = g.find((n) => n.staff >= 2);
      // Arpegiado leve de los acordes grandes (de grave a agudo), más en tempo lento.
      const spread = g.length >= 4 ? 0.012 : g.length === 3 ? 0.006 : 0;
      g.forEach((n, i) => {
        let v = curve(n.staff)(n.start);
        if (downbeat) v += 0.035;
        else if (strong) v += 0.015;
        if (n.accent) v += 0.1;
        const sf = sudden.find((s) => Math.abs(s.start - n.start) < 0.02);
        if (sf?.value !== undefined) v = Math.max(v, sf.value);
        if (isPiano) {
          if (n === top && g.length > 1) v += 0.07;
          else if (n === top) v += 0.04;
          else if (n.staff === 1) v -= 0.05;
          else if (n === lowLH) v -= 0.02;
          else v -= 0.07;
        }
        v += 0.03 * rand() * human;
        // Más contraste entre piano y forte (medido con la Balada n.º 1 frente a una grabación real: ×1,3 da su
        // mismo rango dinámico, ~16 dB).
        v = 0.5 + (v - 0.5) * 1.3;
        let s = secAt(n.start) + (spread * i + (n === top && g.length > 1 ? -0.008 : 0) + 0.006 * rand()) * human;
        const endBeat = n.end;
        let e = secAt(endBeat);
        if (n.staccato) e = Math.min(e, s + Math.max(0.07, (e - s) * 0.42));
        else if (!n.tenuto) e += 0.02; // legato: la siguiente entra antes de soltar esta
        // Pedal: sostiene lo que la mano suelta hasta el siguiente cambio (con el sonido apagándose solo).
        const hold = n.staccato ? null : pedalHold(endBeat);
        if (hold !== null) e = Math.max(e, Math.min(secAt(hold), s + 8));
        s = Math.max(0, s);
        out.push({ midi: n.midi, start: s, duration: Math.max(0.05, e - s), velocity: Math.max(0.06, Math.min(1, v)), part: pi, staff: n.staff });
      });
    }
  });
  return out.sort((a, b) => a.start - b.start || a.midi - b.midi);
}
