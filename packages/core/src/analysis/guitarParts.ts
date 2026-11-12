/**
 * Qué hace la guitarra de una canción grabada (su pista separada) y su tablatura.
 *
 * Una guitarra no siempre rasguea acordes: a veces puntea las notas del acorde (arpegio,
 * fingerstyle, una pieza compuesta), a veces toca notas sueltas (solo, riff, melodía) y a veces
 * calla. Cada compás se clasifica y la tablatura se escribe según lo que pasa en él:
 *  - en los rasgueos, la forma del acorde que suena (lo que de verdad se toca; las 6 cuerdas a
 *    la vez son imposibles de separar nota a nota);
 *  - en arpegios y solos, las notas que entran en cada ataque.
 */
import { CHORD_TYPES, parseChordSymbol } from '../theory/chord.js';
import { chordHighlight, getStringInstrument } from '../theory/instrument.js';
import { rankGuitarShapes, suggestChordShape } from '../theory/chord-shapes.js';
import { chroma, toMidi } from '../theory/note.js';
import { analyzeFrame, recommendedFrameSize } from './listen.js';
import { onsetEnvelope } from './songChords.js';
import { vocalLine } from './leadSheet.js';

export interface GuitarHit {
  /** Momento del ataque, en segundos. */
  time: number;
  /** Notas que entran en ese ataque (MIDI), de grave a agudo. */
  midis: number[];
  /** Cuántas notas suenan a la vez justo después (rasgueo: muchas). */
  sounding: number;
  /** Cuándo deja de sonar (si se sabe): un punteo seco no se alarga hasta la nota siguiente. */
  end?: number;
  /** Segundos entre la primera y la última nota del golpe: un rasgueo barre en ≤ 50 ms; un arpegio rodado tarda más. */
  spread?: number;
  /** Intensidad de la nota más fuerte del golpe (0-1, de la red), si se sabe. */
  amp?: number;
}

/** Cuánto se simplifica una tablatura: «facil» y «media» para tocarla, «completa» tal cual sonó. */
export type TabLevel = 'facil' | 'media' | 'completa';

export const TAB_LEVEL_LABEL: Record<TabLevel, string> = { facil: 'Fácil', media: 'Media', completa: 'Completa' };

export type PassageKind = 'acordes' | 'arpegio' | 'notas' | 'silencio';

export const PASSAGE_LABEL: Record<PassageKind, string> = {
  acordes: 'Rasgueo (acordes)',
  arpegio: 'Arpegio (las notas del acorde, una a una)',
  notas: 'Punteo (riff, solo o melodía)',
  silencio: 'La guitarra no toca',
};

export interface GuitarPassage {
  kind: PassageKind;
  /** Compases [desde, hasta) de la lista de compases. */
  fromBar: number;
  toBar: number;
  start: number;
  end: number;
}

const GUITAR_LOW = 40; // E2
const GUITAR_HIGH = 88; // E6

/**
 * Los ataques de la guitarra y las notas que entran en cada uno. `signal` es la pista de
 * guitarra en mono.
 */
export function transcribeGuitar(signal: Float32Array, sampleRate: number, options: { tuningCents?: number; onProgress?: (p: number) => void } = {}): GuitarHit[] {
  const hop = 0.01;
  const env = onsetEnvelope(signal, sampleRate, hop);
  // Umbral adaptativo: la media local más un margen; picos separados al menos 70 ms.
  const win = 50;
  const onsets: number[] = [];
  let last = -Infinity;
  for (let i = 1; i + 1 < env.length; i++) {
    const v = env[i]!;
    if (v < env[i - 1]! || v < env[i + 1]!) continue;
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - win); j < Math.min(env.length, i + win); j++) {
      sum += env[j]!;
      n++;
    }
    const mean = sum / n;
    if (v > Math.max(0.08, mean * 2.2) && (i - last) * hop >= 0.07) {
      onsets.push(i * hop);
      last = i;
    }
  }
  const size = recommendedFrameSize(sampleRate);
  const frame = new Float32Array(size);
  const frameEnding = (t: number) => {
    const end = Math.round(t * sampleRate);
    frame.fill(0);
    const start = end - size;
    for (let i = Math.max(0, start); i < Math.min(end, signal.length); i++) frame[i - start] = signal[i]!;
    return frame;
  };
  const opts = { instrument: 'electric' as const, tuningCents: options.tuningCents };
  const hits: GuitarHit[] = [];
  onsets.forEach((t, k) => {
    const before = analyzeFrame(frameEnding(t - 0.01), sampleRate, opts);
    const after = analyzeFrame(frameEnding(t + 0.12), sampleRate, opts);
    const strong = after.notes.filter((n) => n.strength >= 0.25 && n.midi >= GUITAR_LOW && n.midi <= GUITAR_HIGH);
    const prev = new Map(before.notes.map((n) => [n.midi, n.strength]));
    // Notas nuevas, de la más fuerte a la más débil; una nota a un semitono o un tono de otra más
    // fuerte es ruido de la separación de pistas (A4 A#4 B4 a la vez no lo toca nadie).
    const candidates = strong.filter((n) => !prev.has(n.midi) || n.strength > prev.get(n.midi)! * 1.5).sort((a, b) => b.strength - a.strength);
    let fresh: number[] = [];
    for (const c of candidates) if (fresh.every((m) => Math.abs(m - c.midi) > 2)) fresh.push(c.midi);
    // Una sola nota: la altura medida sobre la forma de onda es más fiable (octava incluida).
    if (fresh.length <= 1 && after.pitch && after.pitch.midi >= GUITAR_LOW && after.pitch.midi <= GUITAR_HIGH) fresh = [Math.round(after.pitch.midi)];
    if (fresh.length) hits.push({ time: t, midis: [...new Set(fresh)].sort((a, b) => a - b), sounding: strong.length });
    if (k % 100 === 0) options.onProgress?.(k / onsets.length);
  });
  return hits;
}

/**
 * Un power chord: 2–3 notas a la vez con forma de quinta (raíz, quinta y quizá la octava). Es
 * el «acorde» de la guitarra rítmica del rock con distorsión.
 */
export function isPowerChord(h: GuitarHit): boolean {
  if (h.midis.length < 2 || h.midis.length > 3 || (h.spread ?? 0) > 0.03) return false;
  const low = h.midis[0]!;
  const rest = h.midis.slice(1).map((m) => (m - low) % 12);
  return rest.includes(7) && rest.every((i) => i === 7 || i === 0 || i === 5);
}

/** Notas del acorde de un compás («C G» → las de C y G). */
function barTones(bar: string): Set<number> {
  const out = new Set<number>();
  for (const sym of bar.split(' ')) {
    const c = parseChordSymbol(sym);
    if (!c) continue;
    for (const n of c.notes) out.add(chroma(n));
  }
  return out;
}

/** Qué hace la guitarra en cada compás, y los tramos seguidos del mismo tipo. */
export function guitarPassages(
  hits: GuitarHit[],
  bars: { start: number; end: number; bar: string }[],
  options: { exactNotes?: boolean } = {},
): { barKinds: PassageKind[]; passages: GuitarPassage[] } {
  // Con notas exactas (red neuronal): un rasgueo barre 4 o más notas y deprisa (≤ 50 ms), o es un
  // power chord. Un punteo rápido con dobles cuerdas llega a 3 notas por golpe, y uno dejado vibrar
  // tiene muchas sonando, y ninguno de los dos es un rasgueo. Con el espectro, las notas nuevas de un
  // rasgueo se pierden y hay que fiarse de cuántas suenan.
  const isStrum = (h: GuitarHit) =>
    options.exactNotes ? (h.midis.length >= 4 && (h.spread ?? 0) <= 0.05) || isPowerChord(h) : h.midis.length >= 3 || h.sounding >= 4;
  const raw: PassageKind[] = bars.map((b) => {
    // La misma ventana que la tablatura (un golpe un pelín adelantado es del compás siguiente).
    const shift = (b.end - b.start) / 32;
    const inBar = hits.filter((h) => h.time >= b.start - shift && h.time < b.end - shift);
    if (inBar.length === 0) return 'silencio';
    const strums = inBar.filter(isStrum).length;
    if (strums / inBar.length >= 0.5) return 'acordes';
    const tones = barTones(b.bar);
    const notes = inBar.flatMap((h) => h.midis);
    const inChord = notes.filter((m) => tones.has(m % 12)).length / Math.max(1, notes.length);
    const distinct = new Set(notes.map((m) => m % 12)).size;
    return inChord >= 0.75 && distinct >= 3 && distinct <= 5 ? 'arpegio' : 'notas';
  });
  // Tramos de menos de dos compases son adornos o errores: se los queda el tramo vecino más largo.
  const barKinds = raw.slice();
  for (let pass = 0; pass < 4; pass++) {
    const runs: { kind: PassageKind; from: number; to: number }[] = [];
    barKinds.forEach((k, i) => {
      const last = runs[runs.length - 1];
      if (last && last.kind === k) last.to = i + 1;
      else runs.push({ kind: k, from: i, to: i + 1 });
    });
    let changed = false;
    runs.forEach((r, i) => {
      if (r.to - r.from >= 2 || runs.length < 2) return;
      const left = runs[i - 1];
      const right = runs[i + 1];
      const into = !left ? right! : !right ? left : left.to - left.from >= right.to - right.from ? left : right;
      for (let b = r.from; b < r.to; b++) barKinds[b] = into.kind;
      changed = true;
    });
    if (!changed) break;
  }
  const passages: GuitarPassage[] = [];
  barKinds.forEach((kind, i) => {
    const last = passages[passages.length - 1];
    if (last && last.kind === kind) {
      last.toBar = i + 1;
      last.end = bars[i]!.end;
    } else passages.push({ kind, fromBar: i, toBar: i + 1, start: bars[i]!.start, end: bars[i]!.end });
  });
  return { barKinds, passages };
}

/** La forma de guitarra de un acorde, como alturas MIDI de grave a agudo. */
export function guitarVoicing(symbol: string): number[] {
  const c = parseChordSymbol(symbol);
  const inst = getStringInstrument('guitar');
  if (!c || !inst || !CHORD_TYPES[c.type]) return [];
  const shape = suggestChordShape(inst, chroma(c.root), c.type, chordHighlight(c));
  return shape ? shape.pitches.map((p) => toMidi(p)) : [];
}

export interface TabEventLike {
  start: number;
  duration: number;
  midis: number[];
  /** La forma de la mano (cuerda y nota) en la que se tocan estas notas, si se sabe. */
  hint?: { string: number; midi: number }[];
}

const GUITAR_OPEN = [40, 45, 50, 55, 59, 64];

/**
 * La forma de guitarra de un acorde más parecida a lo que sonó (un Am abierto no es el del
 * traste 5): sus notas y dónde se pisan.
 */
function playedShape(symbol: string, played: number[]): { midis: number[]; hint: { string: number; midi: number }[] } | null {
  const c = parseChordSymbol(symbol);
  if (!c) return null;
  const frets = rankGuitarShapes(chroma(c.root), c.type, played)[0];
  if (frets) {
    const hint = frets.flatMap((f, string) => (f === null || f === undefined ? [] : [{ string, midi: GUITAR_OPEN[string]! + f }]));
    if (hint.length) return { midis: hint.map((h) => h.midi), hint };
  }
  const voicing = guitarVoicing(symbol);
  return voicing.length ? { midis: voicing, hint: [] } : null;
}

/** Una doble cuerda que se toca de verdad en un punteo: terceras, cuartas, quintas, sextas u octavas. */
const DOUBLE_STOP = new Set([3, 4, 5, 7, 8, 9, 12]);

/**
 * Los eventos de la tablatura (en negras desde el primer compás), golpe a golpe y como lo tocaría
 * un guitarrista, no como una suma de lo que suena:
 *  - un rasgueo es la forma del acorde que suena (la posición que más se parece a lo oído) y un
 *    power chord, tal cual;
 *  - en el acompañamiento, las notas sueltas (arpegio, bajos, adornos) salen de esa forma, como
 *    mucho dos a la vez (bajo y nota de arriba);
 *  - la solista (`lead`) es una línea: una nota cada vez, o una doble cuerda que se pueda tocar;
 *  - si un rasgueo y una nota caen en el mismo instante, manda el rasgueo: no se mezclan.
 */
export function guitarTabEvents(
  hits: GuitarHit[],
  bars: { start: number; end: number; bar: string }[],
  barKinds: PassageKind[],
  beatsPerBar: number,
  range?: { fromBar: number; toBar: number },
  options: { scale?: number[]; lead?: boolean; level?: TabLevel } = {},
): TabEventLike[] {
  const scale = options.scale ? new Set(options.scale) : null;
  const level = options.level ?? 'completa';
  // Rejilla de cada nivel (en tiempos): «fácil», un golpe por tiempo en el acompañamiento y corcheas
  // en la solista; «media», corcheas y semicorcheas; «completa», semicorcheas.
  const grid = level === 'facil' ? (options.lead ? 0.5 : 1) : level === 'media' ? (options.lead ? 0.25 : 0.5) : 0.25;
  // Las notas más flojas de la solista suelen ser errores (armónicos, restos de la otra guitarra): en el
  // banco de pruebas, quitar el 30 % más flojo sube la precisión de 0,60 a 0,78 (F1 de 0,68 a 0,75).
  const amps = hits.map((h) => h.amp).filter((a): a is number => a !== undefined).sort((a, b) => a - b);
  const quiet = level === 'completa' || !amps.length ? -1 : amps[Math.floor(amps.length * (options.lead ? (level === 'facil' ? 0.45 : 0.3) : level === 'facil' ? 0.3 : 0.15))]!;
  hits = hits.filter((h) => h.amp === undefined || h.amp >= quiet || isChordHit(h));
  /**
   * Corrección musical: una nota fuera de la tonalidad con una del acorde (o de la escala) a un
   * semitono es casi siempre un error de lectura de los graves, no un cromatismo.
   */
  const snap = (m: number, tones: Set<number>): number => {
    if (tones.has(m % 12)) return m;
    if (scale && scale.has(m % 12)) return m;
    for (const d of [-1, 1]) if (tones.has((m + d + 12) % 12)) return m + d;
    if (scale) for (const d of [-1, 1]) if (scale.has((m + d + 12) % 12)) return m + d;
    return m;
  };
  const from = Math.max(0, range?.fromBar ?? 0);
  const to = Math.min(bars.length, range?.toBar ?? bars.length);
  const events: (TabEventLike & { chord?: boolean; known?: boolean })[] = [];
  for (let b = from; b < to; b++) {
    const bar = bars[b]!;
    const kind = barKinds[b]!;
    if (kind === 'silencio') continue;
    const chords = bar.bar.split(' ');
    const tones = barTones(bar.bar);
    const beatLen = (bar.end - bar.start) / beatsPerBar;
    const inBar = hits.filter((h) => h.time >= bar.start - beatLen * 0.125 && h.time < bar.end - beatLen * 0.125);
    const posOf = (h: GuitarHit) => Math.max(0, Math.min(beatsPerBar - grid, Math.round((h.time - bar.start) / beatLen / grid) * grid));
    const half = (pos: number) => (chords.length > 1 && pos >= beatsPerBar / 2 ? 1 : 0);
    // La forma de la mano en cada mitad del compás: la del acorde, en la posición que mejor explica todo lo que sonó ahí.
    // Se compara con los rasgueos (lo que suena de la forma entera); sin rasgueos, con los graves del
    // arpegio. Las notas agudas sueltas no cuentan: subirían la forma al traste 10 sin motivo.
    const shapes = chords.map((sym, k) => {
      const here = inBar.filter((h) => half(posOf(h)) === k);
      const strummed = here.filter((h) => isChordHit(h)).flatMap((h) => h.midis);
      return playedShape(sym, strummed.length ? strummed : here.flatMap((h) => h.midis).filter((m) => m < 60));
    });
    for (const h of inBar) {
      const pos = posOf(h);
      const start = (b - from) * beatsPerBar + pos;
      const shape = shapes[half(pos)] ?? null;
      // Con notas del espectro, un rasgueo se reconoce por cuántas suenan (las nuevas se pierden).
      const strum = isChordHit(h) || (kind === 'acordes' && !options.lead && (h.midis.length >= 3 || h.sounding >= 4));
      let ev: TabEventLike & { chord?: boolean };
      if (strum && isPowerChord(h)) ev = { start, duration: 0.25, midis: h.midis, chord: true };
      else if (strum && shape && !options.lead) ev = { start, duration: 0.25, midis: shape.midis, hint: shape.hint, chord: true };
      else {
        const notes = [...new Set(h.midis.map((m) => (scale ? snap(m, tones) : m)))].sort((x, y) => x - y);
        const top = notes[notes.length - 1]!;
        let keep: number[];
        if (options.lead) {
          // Con dos notas justas puede ser una doble cuerda; con más, lo de abajo son cuerdas que siguen sonando.
          const second = notes.length === 2 ? notes[0]! : undefined;
          keep = second !== undefined && DOUBLE_STOP.has(top - second) ? [second, top] : [top];
        } else keep = notes.length > 1 ? [notes[0]!, top] : [top];
        ev = { start, duration: 0.25, midis: keep, ...(shape && !options.lead ? { hint: shape.hint } : {}) };
      }
      const prev = events[events.length - 1];
      if (prev && Math.abs(prev.start - start) < 1e-6) {
        // Dos golpes en el mismo hueco de la rejilla: un rasgueo gana a una nota; dos notas sueltas, la más aguda.
        if (ev.chord && !prev.chord) Object.assign(prev, ev);
        else if (!ev.chord && !prev.chord && Math.max(...ev.midis) > Math.max(...prev.midis)) Object.assign(prev, ev);
        continue;
      }
      // Duración real si se sabe (un punteo seco no se alarga), en semicorcheas.
      const real = h.end !== undefined ? Math.max(grid, Math.round((h.end - h.time) / beatLen / grid) * grid) : undefined;
      events.push({ ...ev, ...(real !== undefined ? { duration: real, known: true } : {}) });
    }
  }
  // Cada nota dura lo que suena, sin pisar la siguiente; sin dato, hasta la siguiente (máx. 2 tiempos).
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    const next = events[i + 1];
    const gap = (next ? next.start : e.start + 1) - e.start;
    e.duration = Math.max(Math.min(grid, gap), Math.min(2, e.known ? Math.min(e.duration, gap) : gap));
    delete e.known;
    delete e.chord;
  }
  return events;
}

/** Las notas de la tonalidad (mayor, o menor natural con la sensible de la armónica). */
export function keyScalePcs(tonicPc: number, minor: boolean): number[] {
  const steps = minor ? [0, 2, 3, 5, 7, 8, 10, 11] : [0, 2, 4, 5, 7, 9, 11];
  return steps.map((s) => (tonicPc + s) % 12);
}
/**
 * Los ataques a partir de notas ya transcritas (Basic Pitch: [inicio, fin, midi, intensidad]).
 * Un rasgueo es un barrido: la púa pasa por las cuerdas en 20–60 ms, así que las notas que
 * empiezan dentro de 80 ms del primer golpe son el mismo golpe.
 */
export function hitsFromNotes(notes: [number, number, number, number][]): GuitarHit[] {
  const sorted = notes.filter((n) => n[2] >= GUITAR_LOW - 2 && n[2] <= GUITAR_HIGH).sort((a, b) => a[0] - b[0]);
  const hits: GuitarHit[] = [];
  for (const n of sorted) {
    const last = hits[hits.length - 1];
    if (last && n[0] - last.time < 0.08) {
      if (!last.midis.includes(n[2])) last.midis.push(n[2]);
      last.end = Math.max(last.end ?? 0, n[1]);
      last.spread = n[0] - last.time;
      last.amp = Math.max(last.amp ?? 0, n[3]);
    } else hits.push({ time: n[0], midis: [n[2]], sounding: 0, end: n[1], spread: 0, amp: n[3] });
  }
  for (const h of hits) {
    h.midis.sort((a, b) => a - b);
    // Cuántas notas suenan justo después del golpe (las que siguen sonando más las nuevas).
    const t = h.time + 0.09;
    h.sounding = sorted.filter((n) => n[0] <= t && n[1] > t).length;
  }
  return hits;
}

export type SoloKind = 'intro' | 'solo' | 'final';

export const SOLO_LABEL: Record<SoloKind, string> = { intro: 'Intro de guitarra', solo: 'Solo de guitarra', final: 'Final de guitarra' };

/** Qué pasa con las guitarras en un compás. */
export type GuitarRole = 'una' | 'dos' | 'solo' | 'silencio';

export const GUITAR_ROLE_LABEL: Record<GuitarRole, string> = {
  una: 'Una guitarra',
  dos: 'Acompañamiento y solista a la vez',
  solo: 'Solo de guitarra',
  silencio: 'Sin guitarra',
};

export interface GuitarSeparation {
  /** La guitarra de acompañamiento (o la única que suena). */
  main: GuitarHit[];
  /** La guitarra solista: líneas por encima del acompañamiento y los solos. */
  lead: GuitarHit[];
  leadBars: number;
  /** Lo que pasa en cada compás. */
  barRole: GuitarRole[];
  /**
   * Los tramos en que la guitarra solista lleva la canción (sin voz, la guitarra al frente), en
   * compases [desde, hasta): antes de que se cante es la intro; después, el final; en medio, un solo.
   */
  solos: { fromBar: number; toBar: number; start: number; end: number; kind: SoloKind }[];
}

/** Un golpe de varias cuerdas a la vez: rasgueo, power chord o acorde pulsado. */
function isChordHit(h: GuitarHit): boolean {
  return (h.midis.length >= 4 && (h.spread ?? 0) <= 0.05) || isPowerChord(h) || (h.midis.length === 3 && (h.spread ?? 0) <= 0.03);
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/**
 * Separa la pista de guitarra (Demucs junta todas) en acompañamiento y solista, nota a nota.
 *
 * Es separación de voces (*voice separation*), como haría alguien que saca las dos guitarras de
 * oído: cada golpe va a la línea en la que mejor encaja. La solista es una línea —una nota tras
 * otra, sin saltos enormes, sin pisarse— por encima del acompañamiento y libre de salirse del
 * acorde; el acompañamiento rasguea, arpegia las notas del acorde y vive en el registro medio.
 * Se prueban a la vez muchas formas de repartir (búsqueda en haz) y se queda la más coherente.
 *
 * Después, compás a compás: si solo hay una línea, es una sola guitarra (salvo en un solo).
 * Un solo es, según Pati y Lerch (2017), una línea melódica con la guitarra al frente de la mezcla
 * y sin voz: se busca en tramos de al menos dos compases.
 *
 * `vocals` y `guitarLevel` son el volumen de la voz y de la guitarra en cada compás (cualquier
 * escala); sin ellos no se buscan solos.
 */
export function separateGuitars(
  notes: [number, number, number, number][],
  bars: { start: number; end: number; bar: string }[],
  options: {
    vocals?: number[];
    guitarLevel?: number[];
    /**
     * Cómo decidir qué nota es de la solista cuando las dos guitarras están juntas en la mezcla.
     * «beam» (por defecto): búsqueda en haz por registro y saltos; reparte bien un 60 % de las notas
     * pero casi nunca se inventa una solista. «line»: la línea más fuerte y seguida (la extracción de
     * la melodía de la voz); reparte un 70 %, pero con una sola guitarra se inventa una solista.
     */
    method?: 'line' | 'beam';
    /**
     * Las notas de la solista ya separadas por el estéreo (stem_notes.py). Si se pasa (aunque esté
     * vacío), manda: separar por el sitio de cada guitarra en la mezcla acierta un 85-95 %.
     */
    leadNotes?: [number, number, number, number][];
  } = {},
): GuitarSeparation {
  const hits = hitsFromNotes(notes);
  const empty: GuitarSeparation = { main: hits, lead: [], leadBars: 0, barRole: bars.map(() => 'silencio'), solos: [] };
  if (!hits.length || !bars.length) return empty;

  // Compás de cada golpe (un golpe un pelín adelantado es del compás siguiente, como en la tablatura).
  const barOf = (t: number) => {
    let lo = 0;
    let hi = bars.length - 1;
    if (t < bars[0]!.start) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const b = bars[mid]!;
      if (t >= b.start - (b.end - b.start) / 32) lo = mid;
      else hi = mid - 1;
    }
    return t < bars[lo]!.end ? lo : -1;
  };
  const hitBar = hits.map((h) => barOf(h.time));
  const tones = bars.map((b) => barTones(b.bar));
  // Registro de cada zona: la altura mediana de lo que suena en el compás y sus vecinos.
  const pitchesByBar = bars.map(() => [] as number[]);
  hits.forEach((h, i) => {
    if (hitBar[i]! >= 0) pitchesByBar[hitBar[i]!]!.push(...h.midis);
  });
  const register = bars.map((_, i) => median([...(pitchesByBar[i - 1] ?? []), ...pitchesByBar[i]!, ...(pitchesByBar[i + 1] ?? [])]) || 60);
  const chordHit = hits.map(isChordHit);
  const chordTimes = hits.filter((_, i) => chordHit[i]).map((h) => h.time);
  const nearChord = (t: number) => {
    let lo = 0;
    let hi = chordTimes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (chordTimes[mid]! < t - 0.06) lo = mid + 1;
      else hi = mid;
    }
    return lo < chordTimes.length && Math.abs(chordTimes[lo]! - t) <= 0.06;
  };
  const barLen = median(bars.map((b) => b.end - b.start)) || 2;

  // Búsqueda en haz: cada hipótesis recuerda la última nota de cada línea.
  interface Hyp {
    cost: number;
    lead: { midi: number; time: number; end: number } | null;
    rhythm: number | null;
    parent: number;
    label: 0 | 1; // 0 = acompañamiento, 1 = solista
  }
  const BEAM = 24;
  const steps: Hyp[][] = [];
  let beam: Hyp[] = [{ cost: 0, lead: null, rhythm: null, parent: -1, label: 0 }];
  hits.forEach((h, i) => {
    const next: Hyp[] = [];
    const top = h.midis[h.midis.length - 1]!;
    const bi = hitBar[i]!;
    const reg = bi >= 0 ? register[bi]! : 60;
    const z = (top - reg) / 5;
    const end = h.end ?? h.time + 0.2;
    beam.forEach((hyp, pi) => {
      // Acompañamiento.
      let cr = 0;
      if (!chordHit[i]) {
        if (bi >= 0 && tones[bi]!.size && !tones[bi]!.has(top % 12)) cr += 0.35;
        cr += Math.max(0, z) * 0.35;
        if (hyp.rhythm !== null) cr += (Math.min(24, Math.abs(top - hyp.rhythm)) / 24) * 0.2;
      }
      next.push({ cost: hyp.cost + cr, lead: hyp.lead, rhythm: chordHit[i] ? median(h.midis) : top, parent: pi, label: 0 });
      if (chordHit[i]) return; // un rasgueo es siempre del acompañamiento
      // Solista.
      let cl = 0.25 + Math.max(0, -z) * 0.5;
      const prev = hyp.lead;
      if (prev && h.time - prev.time < 2 * barLen) {
        const jump = Math.abs(top - prev.midi);
        cl += (Math.min(24, jump) / 12) * 0.6 + (jump > 12 ? 0.6 : 0);
        // Una línea solista no se pisa a sí misma.
        if (prev.end > h.time + 0.06) cl += 0.7;
      }
      if (nearChord(h.time)) cl += 0.5;
      next.push({ cost: hyp.cost + cl, lead: { midi: top, time: h.time, end }, rhythm: hyp.rhythm, parent: pi, label: 1 });
    });
    next.sort((a, b) => a.cost - b.cost);
    beam = next.slice(0, BEAM);
    steps.push(beam);
  });
  const isLead = new Array<boolean>(hits.length).fill(false);
  /** Golpes que mezclan las dos guitarras: qué notas van a cada una. */
  const leadOnly = new Map<number, { lead: number[]; main: number[] }>();
  let at = 0;
  for (let i = hits.length - 1; i >= 0; i--) {
    const hyp = steps[i]![at]!;
    isLead[i] = hyp.label === 1;
    at = hyp.parent;
  }
  if (options.leadNotes) {
    const leadSorted = options.leadNotes.slice().sort((a, b) => a[0] - b[0]);
    hits.forEach((h, i) => {
      const mine = h.midis.filter((m) => leadNoteAt(h.time, m));
      isLead[i] = mine.length > 0;
      const rest = h.midis.filter((m) => !mine.includes(m));
      if (mine.length && rest.length) leadOnly.set(i, { lead: mine, main: rest });
    });
    // ¿Hay una nota de la solista con esa altura en este golpe? (un golpe abarca hasta 80 ms)
    function leadNoteAt(t: number, m: number) {
      let lo = 0;
      let hi = leadSorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (leadSorted[mid]![0] < t - 0.005) lo = mid + 1;
        else hi = mid;
      }
      for (let k = lo; k < leadSorted.length && leadSorted[k]![0] <= t + 0.085; k++) if (leadSorted[k]![2] === m) return true;
      return false;
    }
  } else if ((options.method ?? 'beam') === 'line') {
    // La línea más fuerte y seguida: cada golpe cuya nota de arriba está en ella es de la solista
    // (salvo los rasgueos, que son del acompañamiento).
    const line = vocalLine(notes, { minLength: 0.06 });
    const lineKeys = line.map((l) => [l[0], l[2]] as const);
    const inLine = (t: number, midi: number) => {
      let lo = 0;
      let hi = lineKeys.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (lineKeys[mid]![0] < t - 0.04) lo = mid + 1;
        else hi = mid;
      }
      for (let k = lo; k < lineKeys.length && lineKeys[k]![0] <= t + 0.04; k++) if (lineKeys[k]![1] === midi) return true;
      return false;
    };
    hits.forEach((h, i) => {
      if (chordHit[i]) return;
      const mine = h.midis.filter((m) => inLine(h.time, m));
      if (!mine.length) return;
      isLead[i] = true;
      // Un golpe con notas de las dos guitarras a la vez: las que no son de la línea son del acompañamiento.
      const rest = h.midis.filter((m) => !mine.includes(m));
      if (rest.length) leadOnly.set(i, { lead: mine, main: rest });
    });
  }

  // Compás a compás: ¿suenan las dos líneas?
  const leadCount = bars.map(() => 0);
  const mainCount = bars.map(() => 0);
  const singles = bars.map(() => 0);
  hits.forEach((h, i) => {
    const b = hitBar[i]!;
    if (b < 0) return;
    if (isLead[i]) leadCount[b]!++;
    else mainCount[b]!++;
    if (!chordHit[i]) singles[b]!++;
  });
  const role: GuitarRole[] = bars.map((_, b) => (leadCount[b]! + mainCount[b]! === 0 ? 'silencio' : leadCount[b]! >= 2 && mainCount[b]! >= 2 ? 'dos' : 'una'));
  // Un compás suelto con dos guitarras entre compases de una es un adorno de la misma guitarra; y
  // uno de una entre dos de dos es la solista que respira (sigue estando).
  for (let b = 0; b < bars.length; b++) {
    if (role[b] !== 'dos') continue;
    if (role[b - 1] !== 'dos' && role[b + 1] !== 'dos') role[b] = 'una';
  }
  for (let b = 1; b + 1 < bars.length; b++) if (role[b] === 'una' && role[b - 1] === 'dos' && role[b + 1] === 'dos') role[b] = 'dos';
  // Unas pocas notas por encima no son una segunda guitarra: tiene que sonar en una parte clara de la canción.
  const sounding = role.filter((r) => r !== 'silencio').length;
  const twoBars = role.filter((r) => r === 'dos').length;
  if (twoBars < Math.max(4, sounding * 0.1)) for (let b = 0; b < bars.length; b++) if (role[b] === 'dos') role[b] = 'una';

  // Solos: sin voz, la guitarra al frente y punteando (notas sueltas), al menos dos compases.
  const solos: GuitarSeparation['solos'] = [];
  const { vocals, guitarLevel } = options;
  if (vocals && vocals.length === bars.length) {
    const sung = vocals.filter((v) => v > 0);
    const vMed = median(sung);
    const gMed = guitarLevel && guitarLevel.length === bars.length ? median(guitarLevel.filter((g) => g > 0)) : 0;
    // Un solo va por encima de lo que suele tocar la guitarra en la canción (rasgueos incluidos).
    const songHigh = median(hits.flatMap((h) => h.midis));
    const isSoloBar = (b: number) => {
      if (role[b] === 'silencio' || singles[b]! < 4) return false;
      const noVoice = vMed > 0 ? vocals[b]! < vMed * 0.3 : true;
      if (!noVoice) return false;
      const front = gMed > 0 && guitarLevel ? guitarLevel[b]! >= gMed * 1.1 : false;
      const own = hits.filter((_, i) => hitBar[i] === b && !chordHit[i]).map((h) => h.midis[h.midis.length - 1]!);
      const high = median(own) >= songHigh + 2;
      const busy = singles[b]! >= 6;
      return [front, high, busy].filter(Boolean).length >= 2;
    };
    const flags = bars.map((_, b) => isSoloBar(b));
    const sungBar = (b: number) => vMed > 0 && vocals[b]! >= vMed * 0.5;
    const firstSung = bars.findIndex((_, b) => sungBar(b));
    let lastSung = -1;
    for (let b = bars.length - 1; b >= 0; b--) if (sungBar(b)) {
      lastSung = b;
      break;
    }
    // Un compás suelto sin marcar dentro de un solo (una pausa para respirar) es del solo.
    for (let b = 1; b + 1 < bars.length; b++) if (!flags[b] && flags[b - 1] && flags[b + 1] && role[b] !== 'silencio') flags[b] = true;
    for (let b = 0; b < bars.length; ) {
      if (!flags[b]) {
        b++;
        continue;
      }
      let e = b;
      while (e < bars.length && flags[e]) e++;
      if (e - b >= 2) {
        const kind: SoloKind = firstSung >= 0 && e <= firstSung ? 'intro' : lastSung >= 0 && b > lastSung ? 'final' : 'solo';
        solos.push({ fromBar: b, toBar: e, start: bars[b]!.start, end: bars[e - 1]!.end, kind });
        for (let k = b; k < e; k++) role[k] = 'solo';
      }
      b = e;
    }
  }

  const main: GuitarHit[] = [];
  const lead: GuitarHit[] = [];
  const leadBarSet = new Set<number>();
  hits.forEach((h, i) => {
    const b = hitBar[i]!;
    const r = b >= 0 ? role[b]! : 'una';
    // Con el estéreo se sabe de verdad qué guitarra es cada nota: no hace falta que el compás «parezca» de dos.
    const toLead = r === 'solo' ? !chordHit[i] || isLead[i] : options.leadNotes ? isLead[i] : r === 'dos' && isLead[i];
    const mixed = leadOnly.get(i);
    if (toLead && mixed) {
      lead.push({ ...h, midis: mixed.lead });
      main.push({ ...h, midis: mixed.main });
      leadBarSet.add(b);
    } else if (toLead) {
      lead.push(h);
      leadBarSet.add(b);
    } else main.push(h);
  });
  return { main, lead, leadBars: leadBarSet.size, barRole: role, solos };
}

/**
 * Dos guitarras en una pista: Demucs junta todas las guitarras. En los compases donde se
 * rasguea, las notas sueltas que caen entre los golpes y por encima de los acordes son de una
 * segunda guitarra (solista); el resto es de la guitarra principal. Si las dos rasguean, no hay
 * forma de separarlas (y tampoco hace falta: tocan los mismos acordes).
 */
export function splitGuitarLayers(hits: GuitarHit[], bars: { start: number; end: number }[]): { main: GuitarHit[]; lead: GuitarHit[]; leadBars: number } {
  const main: GuitarHit[] = [];
  const lead: GuitarHit[] = [];
  const leadBarSet = new Set<number>();
  let strumBars = 0;
  // Lo que suena fuera de los compases (antes del primero o tras el último) es de la principal.
  if (bars.length) main.push(...hits.filter((h) => h.time < bars[0]!.start || h.time >= bars[bars.length - 1]!.end));
  bars.forEach((bar, bi) => {
    const inBar = hits.filter((h) => h.time >= bar.start && h.time < bar.end);
    const strums = inBar.filter((h) => (h.midis.length >= 4 && (h.spread ?? 0) <= 0.05) || isPowerChord(h));
    if (strums.length < 2) {
      main.push(...inBar);
      return;
    }
    strumBars++;
    const tops = strums.map((s) => s.midis[s.midis.length - 1]!).sort((a, b) => a - b);
    const top = tops[Math.floor(tops.length / 2)]!;
    for (const h of inBar) {
      const single = h.midis.length <= 2;
      const afterStrum = strums.some((s) => h.time - s.time >= 0 && h.time - s.time < 0.12);
      if (single && !afterStrum && h.midis[h.midis.length - 1]! >= top - 2) {
        lead.push(h);
        leadBarSet.add(bi);
      } else main.push(h);
    }
  });
  // Unas pocas notas sueltas (adornos de la misma guitarra) no son una segunda guitarra: tiene que
  // sonar en al menos 8 compases y en una parte clara (20 %) de los compases rasgueados.
  if (leadBarSet.size < Math.max(8, strumBars * 0.2)) return { main: hits.slice(), lead: [], leadBars: 0 };
  return { main: main.sort((a, b) => a.time - b.time), lead, leadBars: leadBarSet.size };
}