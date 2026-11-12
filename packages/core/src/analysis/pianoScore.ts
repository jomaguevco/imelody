/**
 * Partitura de piano completa a partir de las notas transcritas: dos pentagramas (mano derecha en
 * clave de sol, izquierda en clave de fa), con los acordes enteros, silencios y ligaduras, y el
 * cifrado de la canción encima. A diferencia de `leadSheet` (una sola línea de melodía), aquí no se
 * pierde ninguna nota: es lo que hace falta para que la partitura suene como la grabación.
 *
 * Cada mano se escribe como una sucesión de acordes (todas las notas que empiezan a la vez, con la
 * duración común hasta la siguiente): es como se lee el piano a primera vista.
 */
import { parseChordSymbol } from '../theory/chord.js';
import type { Key } from '../theory/key.js';
import { XML_DIVISIONS, XML_KIND, XML_TYPE, type SheetLevel, figures, keySpeller, xmlEscape } from './leadSheet.js';
import { beatClock } from './songExport.js';

/** Un acorde (o nota, o silencio si `midis` está vacío) de una mano, en negras desde el comienzo del compás. */
export interface PianoEvent {
  beat: number;
  length: number;
  midis: number[];
  /** Notas que siguen sonando en el siguiente acorde (ligadura). */
  tieStart: number[];
  /** Notas que vienen ligadas del anterior. */
  tieStop: number[];
  /** Figura de tresillo (tres en el tiempo de dos): corchea de tresillo (1/3) o negra de tresillo (2/3). */
  tuplet?: boolean;
}

export interface PianoMeasure {
  right: PianoEvent[];
  left: PianoEvent[];
  chords: { beat: number; symbol: string }[];
}

export interface PianoSheet {
  measures: PianoMeasure[];
  beatsPerBar: number;
}

/** Por debajo del Do central, mano izquierda. */
const SPLIT = 60;

interface QNote {
  start: number;
  end: number;
  midi: number;
  vel: number;
  /** 0 izquierda, 1 derecha (si se sabe; si no, por el Do central). */
  hand?: 0 | 1;
}

/** Acordes seguidos de una mano en negras desde el principio (sin compases aún). */
function handLine(notes: QNote[], minLen: (start: number) => number, total: number, legato = 0): { start: number; end: number; midis: number[] }[] {
  const byStart = new Map<number, QNote[]>();
  for (const n of notes) {
    if (n.start >= total) continue;
    const list = byStart.get(n.start) ?? [];
    if (!list.some((x) => x.midi === n.midi)) list.push(n);
    byStart.set(n.start, list);
  }
  const starts = [...byStart.keys()].sort((a, b) => a - b);
  return starts.map((s, i) => {
    const group = byStart.get(s)!;
    const next = starts[i + 1] ?? total;
    const longest = Math.max(...group.map((n) => n.end));
    let end = Math.min(next, Math.max(s + minLen(s), longest), total);
    // Legato: un hueco pequeño hasta el siguiente acorde no se escribe (con pedal suena igual y la partitura
    // no se llena de silencios de semicorchea). Antes cada nota que acababa un pelo antes dejaba uno.
    if (next < total && next - end > 1e-6 && next - end <= legato + 1e-6) end = next;
    return { start: s, end, midis: [...new Set(group.map((n) => n.midi))].sort((a, b) => a - b) };
  });
}

/** Coloca una mano en los compases: silencios en los huecos y figuras legibles con ligaduras. */
function layout(line: { start: number; end: number; midis: number[] }[], bars: number, bpb: number, triplets: ReadonlySet<number> = new Set()): PianoEvent[][] {
  const out: PianoEvent[][] = Array.from({ length: bars }, () => []);
  const push = (from: number, to: number, midis: number[]) => {
    let at = from;
    let first = true;
    while (at < to - 1e-6) {
      const bar = Math.floor(at / bpb + 1e-6);
      if (bar >= bars) break;
      const barEnd = (bar + 1) * bpb;
      const beatIdx = Math.floor(at + 1e-6);
      if (triplets.has(beatIdx)) {
        // Un tiempo en tresillo: corcheas de tresillo (1/3) o negra de tresillo (2/3); el tiempo
        // entero, negra normal.
        const segEnd = Math.min(to, beatIdx + 1);
        const len = Math.round((segEnd - at) * 3) / 3;
        if (len > 1e-6) {
          const pieces = Math.abs(len - 1) < 1e-6 ? [1] : len > 0.5 ? [2 / 3] : [1 / 3];
          let b = at - bar * bpb;
          pieces.forEach((pl) => {
            const last = segEnd >= to - 1e-6;
            out[bar]!.push({ beat: b, length: pl, midis, tieStart: midis.length && !last ? midis : [], tieStop: midis.length && !first ? midis : [], tuplet: pl < 1 - 1e-6 });
            first = false;
            b += pl;
          });
        }
        at = segEnd;
        continue;
      }
      // Hasta el siguiente tiempo en tresillo (si lo hay), con figuras normales.
      let nextTrip = barEnd;
      for (let k = beatIdx + 1; k < barEnd; k++) if (triplets.has(k)) { nextTrip = k; break; }
      const segEnd = Math.min(to, barEnd, nextTrip);
      const figs = figures(at - bar * bpb, segEnd - at, bpb, midis.length === 0);
      let b = at - bar * bpb;
      figs.forEach((len, k) => {
        const last = k === figs.length - 1 && segEnd >= to - 1e-6;
        out[bar]!.push({ beat: b, length: len, midis, tieStart: midis.length && !last ? midis : [], tieStop: midis.length && !first ? midis : [] });
        first = false;
        b += len;
      });
      at = segEnd;
    }
  };
  let cursor = 0;
  for (const ev of line) {
    if (ev.start > cursor + 1e-6) push(cursor, ev.start, []);
    push(ev.start, ev.end, ev.midis);
    cursor = Math.max(cursor, ev.end);
  }
  if (cursor < bars * bpb - 1e-6) push(cursor, bars * bpb, []);
  return out;
}

/**
 * La partitura de piano. Niveles:
 *  - completa: semicorcheas, todas las notas;
 *  - media: semicorcheas, sin las notas muy flojas (que casi no se oyen);
 *  - fácil: corcheas, sin las flojas, y como mucho tres notas por mano a la vez (las de fuera).
 */
export function pianoSheet(
  notes: ([number, number, number, number] | [number, number, number, number, 0 | 1])[],
  bars: { start: number; end: number; bar: string }[],
  options: { level?: SheetLevel; beatsPerBar?: number; chordSymbol?: (s: string) => string; clock?: (t: number) => number } = {},
): PianoSheet {
  const level = options.level ?? 'medio';
  const bpb = options.beatsPerBar ?? 4;
  const grid = level === 'facil' ? 0.5 : 0.25;
  const minVel = level === 'facil' ? 0.3 : level === 'medio' ? 0.12 : 0;
  const clock = options.clock ?? beatClock(bars, bpb);
  const total = bars.length * bpb;
  /**
   * A la rejilla, pero prefiriendo la figura más sencilla que encaja: una nota que cae casi en la
   * corchea (o en el tiempo) se escribe ahí aunque la rejilla sea de semicorcheas. Así un pianista
   * que adelanta un pelo no acaba escrito como una semicorchea a contratiempo.
   */
  const simple = (b: number) => {
    const beat = Math.round(b);
    if (Math.abs(b - beat) < (level === 'completo' ? 0.06 : 0.09)) return beat;
    const eighth = Math.round(b * 2) / 2;
    if (Math.abs(b - eighth) < (level === 'completo' ? 0.05 : 0.08)) return eighth;
    if (level === 'medio' && !fine.has(Math.floor(b + 0.06))) return eighth;
    return Math.round(b / grid) * grid;
  };
  const kept = notes.filter((n) => n[1] > n[0] && (n[3] ?? 1) >= minVel);
  // Medio: semicorcheas solo donde hay semicorcheas DE VERDAD (3 o más ataques en el tiempo, o una nota
  // claramente en la semicorchea). Una nota sola que llega un pelo tarde no convierte el tiempo en
  // semicorcheas: va a la corchea más cercana. Medido en «Final Duet»: 23 % de figuras eran semicorcheas
  // con un desajuste medio de 0,05 negras (imprecisión, no ritmo).
  const fine = new Set<number>();
  if (level === 'medio') {
    const per = new Map<number, Set<number>>();
    for (const n of kept) {
      const b = clock(n[0]);
      const k = Math.floor(b + 0.06);
      const set = per.get(k) ?? new Set<number>();
      set.add(Math.round((b - k) * 12));
      per.set(k, set);
      const f = b - k;
      if (Math.abs(f - 0.25) < 0.04 || Math.abs(f - 0.75) < 0.04) fine.add(k);
    }
    for (const [k, set] of per) if (set.size >= 3) fine.add(k);
  }
  // Tiempos en tresillo: los que tienen notas en los tercios del tiempo (1/3, 2/3) que caen mucho
  // mejor ahí que en la rejilla de semicorcheas. En fácil no hay tresillos (se redondean a corcheas).
  const triplets = level === 'facil' ? new Set<number>() : tripletBeats(kept.map((n) => clock(n[0])));
  const q = (b: number) => (triplets.has(Math.floor(b + 0.04)) ? Math.round(b * 3) / 3 : simple(b));
  const minLen = (s: number) => (triplets.has(Math.floor(s + 1e-6)) ? 1 / 3 : grid);
  const qn: QNote[] = kept
    .map((n) => {
      const start = q(clock(n[0]));
      return { start, end: Math.max(start + minLen(start), q(clock(n[1]))), midi: n[2], vel: n[3] ?? 1, hand: (n as number[])[4] as 0 | 1 | undefined };
    })
    .filter((n) => n.start >= 0 && n.start < total);
  // La mano de cada nota (de playablePiano) o, si no se sabe, por el Do central.
  let right = qn.filter((n) => (n.hand === undefined ? n.midi >= SPLIT : n.hand === 1));
  let left = qn.filter((n) => (n.hand === undefined ? n.midi < SPLIT : n.hand === 0));
  if (level === 'facil') {
    // Lo que se oye de un acorde son sus extremos: arriba la melodía, abajo el bajo.
    const thin = (list: QNote[], keep: number, top: boolean) => {
      const by = new Map<number, QNote[]>();
      for (const n of list) by.set(n.start, [...(by.get(n.start) ?? []), n]);
      return [...by.values()].flatMap((g) => g.sort((a, b) => (top ? b.midi - a.midi : a.midi - b.midi)).slice(0, keep));
    };
    right = thin(right, 3, true);
    left = thin(left, 2, false);
  }
  // Ataques dobles: la red a veces oye dos veces el mismo golpe (la misma nota otra vez a una semicorchea).
  // Si un ataque solo repite notas que ya sonaban desde hace ≤ ¼ de tiempo, es el mismo: se une al anterior.
  const mergeEchoes = (list: QNote[]): QNote[] => {
    if (level === 'completo') return list;
    const sorted = [...list].sort((a, b) => a.start - b.start);
    const groups: QNote[][] = [];
    for (const n of sorted) {
      const g = groups[groups.length - 1];
      if (g && Math.abs(g[0]!.start - n.start) < 1e-6) g.push(n);
      else groups.push([n]);
    }
    const out: QNote[] = [];
    let prev: QNote[] | null = null;
    for (const g of groups) {
      if (prev && g[0]!.start - prev[0]!.start <= 0.25 + 1e-6 && g.every((n) => prev!.some((p) => p.midi === n.midi))) {
        for (const n of g) {
          const p = prev.find((x) => x.midi === n.midi)!;
          p.end = Math.max(p.end, n.end);
        }
        continue;
      }
      out.push(...g);
      prev = g;
    }
    return out;
  };
  right = mergeEchoes(right);
  left = mergeEchoes(left);
  const legato = level === 'completo' ? 0.25 : 0.5;
  const rightBars = layout(handLine(right, minLen, total, legato), bars.length, bpb, triplets);
  const leftBars = layout(handLine(left, minLen, total, legato), bars.length, bpb, triplets);
  const sym = options.chordSymbol ?? ((s: string) => s);
  // El cifrado solo donde CAMBIA el acorde (como en una partitura impresa); antes se repetía en cada
  // compás (C C C C…) y llenaba la partitura de letras.
  let lastSym: string | null = null;
  return {
    beatsPerBar: bpb,
    measures: bars.map((b, i) => {
      const syms = b.bar.split(/\s+/).filter(Boolean).map(sym);
      const all = syms.length > 1 && syms[1] !== syms[0] ? [{ beat: 0, symbol: syms[0]! }, { beat: bpb / 2, symbol: syms[1]! }] : syms.length ? [{ beat: 0, symbol: syms[0]! }] : [];
      const chords = all.filter((c) => {
        const show = c.symbol !== lastSym;
        lastSym = c.symbol;
        return show;
      });
      return { right: rightBars[i]!, left: leftBars[i]!, chords };
    }),
  };
}

/**
 * Qué tiempos van en tresillo. Para cada tiempo con al menos dos ataques, se compara cuánto se
 * desvían sus notas de la rejilla de semicorcheas y de la de tercios: es tresillo si alguna nota
 * cae claramente en un tercio (lejos de toda semicorchea) y, en conjunto, los tercios encajan
 * bastante mejor. Una sola nota en un tercio no basta (podría ser un adelanto).
 */
export function tripletBeats(onsets: number[]): Set<number> {
  const per = new Map<number, number[]>();
  for (const b of onsets) {
    const k = Math.floor(b + 0.04);
    const f = b - k;
    if (f < -0.04 || f > 0.96) continue;
    per.set(k, [...(per.get(k) ?? []), Math.max(0, f)]);
  }
  const out = new Set<number>();
  for (const [k, fs] of per) {
    const distinct = [...new Set(fs.map((f) => Math.round(f * 12)))];
    if (distinct.length < 2) continue;
    const e16 = (f: number) => Math.abs(f - Math.round(f * 4) / 4);
    const e3 = (f: number) => Math.abs(f - Math.round(f * 3) / 3);
    const clearlyThird = fs.some((f) => e3(f) < 0.05 && e16(f) > 0.06);
    const sum16 = fs.reduce((a, f) => a + e16(f), 0);
    const sum3 = fs.reduce((a, f) => a + e3(f), 0);
    if (clearlyThird && fs.every((f) => e3(f) < 0.08) && sum3 < sum16 * 0.6) out.add(k);
  }
  return out;
}

/** Las notas escritas, para escucharlas (en negras desde el compás 1; las ligadas, juntas). */
export function pianoSheetNotes(sheet: PianoSheet): { midi: number; start: number; duration: number }[] {
  const out: { midi: number; start: number; duration: number }[] = [];
  for (const hand of ['right', 'left'] as const) {
    // Notas que siguen sonando (ligadas) hacia el siguiente acorde de esta mano.
    let open = new Map<number, { midi: number; start: number; duration: number }>();
    sheet.measures.forEach((m, mi) => {
      for (const e of m[hand]) {
        const start = mi * sheet.beatsPerBar + e.beat;
        const next = new Map<number, { midi: number; start: number; duration: number }>();
        for (const midi of e.midis) {
          let n = e.tieStop.includes(midi) ? open.get(midi) : undefined;
          if (n) n.duration += e.length;
          else {
            n = { midi, start, duration: e.length };
            out.push(n);
          }
          if (e.tieStart.includes(midi)) next.set(midi, n);
        }
        open = next;
      }
    });
  }
  return out.sort((a, b) => a.start - b.start || a.midi - b.midi);
}

/** La partitura de piano en MusicXML: una parte con dos pentagramas y el cifrado encima. */
export function pianoSheetXml(sheet: PianoSheet, options: { title: string; key: Key | null; tempo?: number | null; partName?: string }): string {
  const { fifths, signature, spell, octaveOf } = keySpeller(options.key);
  // 12 divisiones por negra: caben las semicorcheas (3) y las corcheas de tresillo (4).
  const D = 12;
  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  out.push('<score-partwise version="4.0">');
  out.push(`<work><work-title>${xmlEscape(options.title)}</work-title></work>`);
  out.push(`<part-list><score-part id="P1"><part-name>${xmlEscape(options.partName ?? 'Piano')}</part-name></score-part></part-list>`);
  out.push('<part id="P1">');
  const barDur = sheet.beatsPerBar * D;
  sheet.measures.forEach((m, mi) => {
    out.push(`<measure number="${mi + 1}">`);
    if (mi === 0) {
      out.push(`<attributes><divisions>${D}</divisions><key><fifths>${fifths}</fifths>${options.key ? `<mode>${options.key.mode}</mode>` : ''}</key>`);
      out.push(`<time><beats>${sheet.beatsPerBar}</beats><beat-type>4</beat-type></time><staves>2</staves>`);
      out.push('<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>');
      if (options.tempo) out.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(options.tempo)}</per-minute></metronome></direction-type><staff>1</staff><sound tempo="${Math.round(options.tempo)}"/></direction>`);
    }
    const hand = (events: PianoEvent[], staff: 1 | 2, withChords: boolean) => {
      const voice = staff === 1 ? 1 : 5;
      // Alteraciones ya escritas en este compás y pentagrama (por letra y octava).
      const shown = new Map<string, number>();
      const whole = events.length === 1 && !events[0]!.midis.length && Math.abs(events[0]!.length - sheet.beatsPerBar) < 1e-6;
      if (whole) {
        if (withChords) for (const c of m.chords) out.push(harmony(c.symbol));
        out.push(`<note><rest measure="yes"/><duration>${barDur}</duration><voice>${voice}</voice><staff>${staff}</staff></note>`);
        return;
      }
      events.forEach((e, ei) => {
        if (withChords) for (const c of m.chords) if (Math.abs(c.beat - e.beat) < 1e-6) out.push(harmony(c.symbol));
        const dur = Math.round(e.length * D);
        const [type, dot] = e.tuplet ? (dur === 4 ? ['eighth', false] : ['quarter', false]) : (TYPE12[dur] ?? ['16th', false]);
        // Tresillo: «3 en el tiempo de 2» y el corchete del grupo, del primero al último del tiempo.
        const tm = e.tuplet ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>' : '';
        const groupStart = e.tuplet && Math.abs(e.beat - Math.round(e.beat)) < 1e-6;
        const groupStop = e.tuplet && Math.abs(e.beat + e.length - Math.round(e.beat + e.length)) < 1e-6;
        const tupletMark = `${groupStart ? '<tuplet type="start" bracket="yes"/>' : ''}${groupStop ? '<tuplet type="stop"/>' : ''}`;
        void ei;
        if (!e.midis.length) {
          out.push(`<note><rest/><duration>${dur}</duration><voice>${voice}</voice><type>${type}</type>${dot ? '<dot/>' : ''}${tm}<staff>${staff}</staff>${tupletMark ? `<notations>${tupletMark}</notations>` : ''}</note>`);
          return;
        }
        e.midis.forEach((midi, k) => {
          const n = spell(midi % 12);
          const octave = octaveOf(midi, n);
          const where = `${n.letter}${octave}`;
          const expected = shown.has(where) ? shown.get(where)! : (signature.get(n.letter) ?? 0);
          const stop = e.tieStop.includes(midi);
          const start = e.tieStart.includes(midi);
          const accidental = !stop && expected !== n.accidental ? (n.accidental === 0 ? 'natural' : n.accidental > 0 ? (n.accidental > 1 ? 'double-sharp' : 'sharp') : n.accidental < -1 ? 'flat-flat' : 'flat') : null;
          shown.set(where, n.accidental);
          const alter = n.accidental ? `<alter>${n.accidental}</alter>` : '';
          const ties = `${stop ? '<tie type="stop"/>' : ''}${start ? '<tie type="start"/>' : ''}`;
          const marks = `${stop ? '<tied type="stop"/>' : ''}${start ? '<tied type="start"/>' : ''}${k === 0 ? tupletMark : ''}`;
          const notations = marks ? `<notations>${marks}</notations>` : '';
          out.push(`<note>${k > 0 ? '<chord/>' : ''}<pitch><step>${n.letter}</step>${alter}<octave>${octave}</octave></pitch><duration>${dur}</duration>${ties}<voice>${voice}</voice><type>${type}</type>${dot ? '<dot/>' : ''}${accidental ? `<accidental>${accidental}</accidental>` : ''}${tm}<staff>${staff}</staff>${notations}</note>`);
        });
      });
    };
    hand(m.right, 1, true);
    out.push(`<backup><duration>${barDur}</duration></backup>`);
    hand(m.left, 2, false);
    out.push('</measure>');
  });
  out.push('</part></score-partwise>');
  return out.join('\n');
}

/** Figura de MusicXML de cada duración con 12 divisiones por negra (y si lleva puntillo). */
const TYPE12: Record<number, [string, boolean]> = { 48: ['whole', false], 36: ['half', true], 24: ['half', false], 18: ['quarter', true], 12: ['quarter', false], 9: ['eighth', true], 6: ['eighth', false], 3: ['16th', false] };

function harmony(symbol: string): string {
  const ch = parseChordSymbol(symbol);
  if (!ch) return '';
  const alter = ch.root.accidental ? `<root-alter>${ch.root.accidental}</root-alter>` : '';
  return `<harmony print-frame="no"><root><root-step>${ch.root.letter}</root-step>${alter}</root><kind text="${xmlEscape(symbol.replace(/^[A-G][#b]?/, ''))}">${XML_KIND[ch.type] ?? 'major'}</kind><staff>1</staff></harmony>`;
}
