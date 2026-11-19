/**
 * Partituras en MusicXML: de texto a notas con su tiempo, y unión de varias páginas o
 * movimientos (el lector de PDF entrega cada página por separado) en un solo documento.
 */
import { type XmlNode, child, childrenOf, parseXml, serializeXml, textOf } from './xml.js';

/** Una nota de la partitura. Los tiempos van en negras desde el principio de la obra. */
export interface ScoreNote {
  midi: number;
  start: number;
  duration: number;
  /** Pentagrama dentro de la parte: en el piano, 1 = mano derecha, 2 = mano izquierda. */
  staff: number;
  voice: string;
  /** Índice del compás (0, 1, 2...). */
  measure: number;
  /** Continúa una nota ligada: suena, pero no se vuelve a atacar. */
  tieStop: boolean;
  grace: boolean;
  /** Articulaciones escritas (para tocarla con expresión). */
  staccato?: boolean;
  accent?: boolean;
  tenuto?: boolean;
  fermata?: boolean;
}

/**
 * Indicaciones de interpretación (en negras desde el principio): matices (pp…ff, con su nivel 0-1), reguladores,
 * pedal y palabras de tempo (rit., a tempo…). Las lee la interpretación (perform.ts); antes se descartaban.
 */
export interface ScoreMark {
  start: number;
  kind: 'dynamic' | 'cresc' | 'dim' | 'wedge-stop' | 'pedal-down' | 'pedal-up' | 'pedal-change' | 'rit' | 'a-tempo' | 'accel';
  /** Nivel del matiz (0-1) o del acento súbito (sf, fz). */
  value?: number;
  /** Matiz súbito que solo afecta a la nota (sf, sfz, fz). */
  sudden?: boolean;
  staff?: number;
}

/** Nivel de cada matiz escrito (0 = silencio, 1 = lo más fuerte). */
export const DYNAMIC_LEVEL: Record<string, number> = { pppp: 0.16, ppp: 0.22, pp: 0.3, p: 0.4, mp: 0.5, mf: 0.6, f: 0.72, ff: 0.84, fff: 0.93, ffff: 1, fp: 0.4, sf: 0.82, sfz: 0.86, sffz: 0.92, fz: 0.82, rf: 0.78, rfz: 0.8, sfp: 0.82 };

export interface ScoreMeasure {
  index: number;
  /** Número impreso en la partitura. */
  label: string;
  start: number;
  length: number;
  beats: number;
  beatType: number;
  /** Armadura: sostenidos (+) o bemoles (−). */
  fifths: number;
  mode: 'major' | 'minor' | null;
  /** Tempo indicado en este compás (negras por minuto), si lo hay. */
  tempo: number | null;
  /** Lo que suena de verdad en el compás, en negras (puede no cuadrar con el compás escrito). */
  content: number;
}

export interface ScorePart {
  id: string;
  name: string;
  staves: number;
  notes: ScoreNote[];
  marks?: ScoreMark[];
}

export interface Score {
  title: string;
  composer: string;
  parts: ScorePart[];
  measures: ScoreMeasure[];
  /**
   * El compás escrito no cuadraba con las notas (típico de una partitura leída de PDF: un 3/4
   * leído como 4/4) y se usó el que dicen las notas.
   */
  meterCorrected: boolean;
}

const STEP_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const num = (s: string | undefined, fallback: number) => {
  const v = s === undefined ? NaN : Number(s);
  return Number.isFinite(v) ? v : fallback;
};

/** Lee un MusicXML "partwise" (el que exportan MuseScore, Audiveris, Finale, Sibelius…). */
export function parseMusicXml(source: string | XmlNode): Score {
  const root = typeof source === 'string' ? parseXml(source) : source;
  if (root.name === 'score-timewise') throw new Error('Este MusicXML es "timewise": expórtalo como "partwise".');
  if (root.name !== 'score-partwise') throw new Error('No es una partitura MusicXML.');

  const title =
    textOf(child(root, 'work'), 'work-title') ??
    textOf(root, 'movement-title') ??
    childrenOf(root, 'credit')
      .map((c) => textOf(c, 'credit-words'))
      .find((t) => t && t.length > 2) ??
    '';
  const composer =
    childrenOf(child(root, 'identification'), 'creator').find((c) => c.attrs.type === 'composer')?.text.trim() ?? '';

  const names = new Map<string, string>();
  for (const sp of childrenOf(child(root, 'part-list'), 'score-part')) {
    names.set(sp.attrs.id ?? '', textOf(sp, 'part-name') ?? '');
  }

  const read = childrenOf(root, 'part').map((partNode, pi) => {
    const r = readPart(partNode);
    const id = partNode.attrs.id ?? `P${pi + 1}`;
    return { ...r, id, name: names.get(id) || `Parte ${pi + 1}` };
  });
  const first = read[0];
  if (!first) return { title, composer, parts: [], measures: [], meterCorrected: false };

  // Duración real de cada compás: lo más largo que suena en cualquier parte.
  const measures = first.measures.map((m, i) => ({
    ...m,
    content: Math.max(...read.map((p) => p.measures[i]?.content ?? 0)),
  }));
  const meterCorrected = fixMeter(measures);
  let start = 0;
  for (const m of measures) {
    m.start = start;
    start += m.length;
  }
  // Las notas conservan su posición dentro del compás.
  const parts: ScorePart[] = read.map((p) => ({
    id: p.id,
    name: p.name,
    staves: p.staves,
    notes: p.notes.map((n) => ({ ...n, start: (measures[n.measure]?.start ?? 0) + (n.start - (p.measures[n.measure]?.start ?? 0)) })),
    marks: p.marks.map((k) => ({ ...k, start: (measures[k.measure]?.start ?? 0) + (k.start - (p.measures[k.measure]?.start ?? 0)) })).map(({ measure: _m, ...k }) => k),
  }));
  return { title, composer, parts, measures, meterCorrected };
}

/**
 * Fija la duración de cada compás. Si casi todos suenan con la misma duración y no es la del
 * compás escrito, el escrito está mal leído y manda lo que suena. Si no, un compás dura lo que
 * marca el compás escrito, salvo una anacrusa al principio.
 */
function fixMeter(measures: ScoreMeasure[]): boolean {
  const round = (x: number) => Math.round(x * 8) / 8;
  const inner = measures.slice(1, -1).filter((m) => m.content > 0);
  const counts = new Map<number, number>();
  for (const m of inner) counts.set(round(m.content), (counts.get(round(m.content)) ?? 0) + 1);
  const [common, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  const nominalOf = (m: ScoreMeasure) => (m.beats * 4) / m.beatType;
  const disagree = inner.length >= 4 && count >= inner.length * 0.6 && inner.filter((m) => Math.abs(nominalOf(m) - common) > 1e-6).length >= count * 0.8;
  for (const [i, m] of measures.entries()) {
    const nominal = nominalOf(m);
    if (disagree && m.content <= common + 1e-6) {
      m.length = common;
      const beats = (common * m.beatType) / 4;
      if (Number.isInteger(beats)) m.beats = beats;
      else {
        m.beats = common * 2;
        m.beatType = 8;
      }
    } else if (m.content > 0 && m.content < nominal - 1e-6 && i === 0) m.length = m.content;
    else m.length = Math.max(m.content, nominal);
  }
  return disagree;
}

function readPart(part: XmlNode): { notes: ScoreNote[]; measures: ScoreMeasure[]; staves: number; marks: (ScoreMark & { measure: number })[] } {
  const marks: (ScoreMark & { measure: number })[] = [];
  let divisions = 1;
  let beats = 4;
  let beatType = 4;
  let fifths = 0;
  let mode: 'major' | 'minor' | null = null;
  let staves = 1;
  let measureStart = 0;
  const notes: ScoreNote[] = [];
  const measures: ScoreMeasure[] = [];

  for (const [index, m] of childrenOf(part, 'measure').entries()) {
    let cursor = 0;
    let longest = 0;
    let lastStart = 0;
    let tempo: number | null = null;
    for (const el of m.children) {
      switch (el.name) {
        case 'attributes': {
          divisions = num(textOf(el, 'divisions'), divisions);
          const time = child(el, 'time');
          if (time) {
            beats = num(textOf(time, 'beats')?.split('+').reduce((a, b) => String(Number(a) + Number(b))), beats);
            beatType = num(textOf(time, 'beat-type'), beatType);
          }
          const key = child(el, 'key');
          if (key) {
            fifths = num(textOf(key, 'fifths'), fifths);
            const md = textOf(key, 'mode');
            mode = md === 'minor' ? 'minor' : md === 'major' ? 'major' : mode;
          }
          staves = Math.max(staves, num(textOf(el, 'staves'), 1));
          break;
        }
        case 'sound':
          if (el.attrs.tempo) tempo = num(el.attrs.tempo, tempo ?? 0) || tempo;
          break;
        case 'direction': {
          const sound = child(el, 'sound');
          if (sound?.attrs.tempo) tempo = num(sound.attrs.tempo, 0) || tempo;
          {
            const at = measureStart + cursor + num(textOf(el, 'offset'), 0) / divisions;
            const staff = num(textOf(el, 'staff'), 0) || undefined;
            const add = (k: Omit<ScoreMark, 'start'>) => marks.push({ ...k, start: at, staff, measure: index });
            for (const dt of childrenOf(el, 'direction-type')) {
              for (const d of dt.children) {
                if (d.name === 'dynamics') {
                  for (const lvl of d.children) {
                    const v = DYNAMIC_LEVEL[lvl.name];
                    if (v !== undefined) add({ kind: 'dynamic', value: v, sudden: /^(sf|sfz|sffz|fz|rf|rfz|sfp|fp)$/.test(lvl.name) });
                  }
                } else if (d.name === 'wedge') {
                  const t = d.attrs.type;
                  if (t === 'crescendo') add({ kind: 'cresc' });
                  else if (t === 'diminuendo') add({ kind: 'dim' });
                  else if (t === 'stop') add({ kind: 'wedge-stop' });
                } else if (d.name === 'pedal') {
                  const t = d.attrs.type;
                  if (t === 'start') add({ kind: 'pedal-down' });
                  else if (t === 'stop') add({ kind: 'pedal-up' });
                  else if (t === 'change') add({ kind: 'pedal-change' });
                } else if (d.name === 'words') {
                  const w = (d.text ?? '').toLowerCase();
                  if (/\b(rit|rall|ritard|riten|smorz|morendo|calando)/.test(w)) add({ kind: 'rit' });
                  else if (/a tempo|tempo i|tempo primo/.test(w)) add({ kind: 'a-tempo' });
                  else if (/accel|stretto|string/.test(w)) add({ kind: 'accel' });
                  else if (/cresc/.test(w)) add({ kind: 'cresc' });
                  else if (/dim|decresc/.test(w)) add({ kind: 'dim' });
                }
              }
            }
            // Algunos programas solo escriben el nivel en <sound dynamics="…"> (100 = f).
            if (sound?.attrs.dynamics && !marks.some((k) => k.kind === 'dynamic' && k.start === at && k.measure === index)) {
              const v = num(sound.attrs.dynamics, 0) / 140;
              if (v > 0) add({ kind: 'dynamic', value: Math.min(1, v) });
            }
          }
          const metronome = child(child(el, 'direction-type'), 'metronome');
          const perMinute = textOf(metronome, 'per-minute');
          const unit = textOf(metronome, 'beat-unit');
          if (perMinute && tempo === null) {
            const factor = unit === 'half' ? 2 : unit === 'eighth' ? 0.5 : unit === 'whole' ? 4 : 1;
            const dotted = child(metronome, 'beat-unit-dot') ? 1.5 : 1;
            tempo = num(perMinute, 0) * factor * dotted || null;
          }
          break;
        }
        case 'backup':
          cursor -= num(textOf(el, 'duration'), 0) / divisions;
          break;
        case 'forward':
          cursor += num(textOf(el, 'duration'), 0) / divisions;
          longest = Math.max(longest, cursor);
          break;
        case 'note': {
          const grace = !!child(el, 'grace');
          const isChord = !!child(el, 'chord');
          const duration = grace ? 0 : num(textOf(el, 'duration'), 0) / divisions;
          const start = isChord ? lastStart : cursor;
          if (!isChord) {
            lastStart = cursor;
            cursor += duration;
            longest = Math.max(longest, cursor);
          }
          const pitch = child(el, 'pitch');
          if (!pitch || child(el, 'rest')) break;
          const step = textOf(pitch, 'step') ?? 'C';
          const midi = (num(textOf(pitch, 'octave'), 4) + 1) * 12 + (STEP_PC[step] ?? 0) + Math.round(num(textOf(pitch, 'alter'), 0));
          const tieStop = childrenOf(el, 'tie').some((t) => t.attrs.type === 'stop');
          const notations = childrenOf(el, 'notations');
          const arts = notations.flatMap((nt) => childrenOf(nt, 'articulations')).flatMap((a) => a.children.map((c) => c.name));
          const fermata = notations.some((nt) => !!child(nt, 'fermata'));
          notes.push({
            midi,
            start: measureStart + start,
            duration,
            staff: num(textOf(el, 'staff'), 1),
            voice: textOf(el, 'voice') ?? '1',
            measure: index,
            tieStop,
            grace,
            ...(arts.includes('staccato') || arts.includes('staccatissimo') || arts.includes('spiccato') ? { staccato: true } : {}),
            ...(arts.includes('accent') || arts.includes('strong-accent') ? { accent: true } : {}),
            ...(arts.includes('tenuto') ? { tenuto: true } : {}),
            ...(fermata ? { fermata: true } : {}),
          });
          break;
        }
        default:
          break;
      }
    }
    // Un compás incompleto (anacrusa) dura lo que suena; si no, lo que marca el compás.
    const nominal = (beats * 4) / beatType;
    const length = longest > 0 ? (m.attrs.implicit === 'yes' ? longest : Math.max(longest, index === 0 ? longest : nominal)) : nominal;
    measures.push({ index, label: m.attrs.number ?? String(index + 1), start: measureStart, length, beats, beatType, fifths, mode, tempo, content: longest });
    measureStart += length;
  }
  return { notes, measures, staves, marks };
}

/**
 * Une varios MusicXML (páginas o movimientos de la misma obra) en uno: los compases de cada
 * parte se añaden detrás de los de la primera, en orden, renumerados.
 */
export function mergeMusicXml(sources: string[]): string {
  if (sources.length === 0) throw new Error('No hay nada que unir.');
  const docs = sources.map((s) => parseXml(s));
  const base = docs[0]!;
  const baseParts = childrenOf(base, 'part');
  let number = baseParts[0] ? childrenOf(baseParts[0], 'measure').length : 0;
  for (const doc of docs.slice(1)) {
    const parts = childrenOf(doc, 'part');
    const count = parts[0] ? childrenOf(parts[0], 'measure').length : 0;
    parts.forEach((p, i) => {
      const target = baseParts[i];
      if (!target) return;
      childrenOf(p, 'measure').forEach((m, k) => {
        m.attrs.number = String(number + k + 1);
        delete m.attrs.implicit;
        target.children.push(m);
      });
    });
    number += count;
  }
  return serializeXml(base);
}

/* ------------------------------------------------------------------ *
 *  Reparación de lo leído de un PDF
 * ------------------------------------------------------------------ */

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
/** Orden en que se añaden los sostenidos (y, al revés, los bemoles). */
const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];

/** Alteración que la armadura pone a una nota. */
function keyAlter(fifths: number, step: string): number {
  if (fifths > 0) return SHARP_ORDER.slice(0, fifths).includes(step) ? 1 : 0;
  if (fifths < 0) return [...SHARP_ORDER].reverse().slice(0, -fifths).includes(step) ? -1 : 0;
  return 0;
}

/** Posición diatónica (en escalones) de la línea central del pentagrama con esa clave. */
function clefMiddle(sign: string, line: number): number {
  const base = sign === 'G' ? { letter: 4, octave: 4 } : sign === 'F' ? { letter: 3, octave: 3 } : { letter: 0, octave: 4 };
  return base.octave * 7 + base.letter + (3 - line) * 2;
}

function setChildText(node: XmlNode, name: string, text: string | null, before?: string): void {
  const existing = child(node, name);
  if (text === null) {
    if (existing) node.children.splice(node.children.indexOf(existing), 1);
    return;
  }
  if (existing) {
    existing.text = text;
    return;
  }
  const created: XmlNode = { name, attrs: {}, children: [], text };
  const anchor = before ? child(node, before) : undefined;
  if (anchor) node.children.splice(node.children.indexOf(anchor), 0, created);
  else node.children.push(created);
}

/**
 * Corrige los errores típicos de una partitura leída de un PDF, página a página (o movimiento a
 * movimiento):
 *  - un sistema sin armadura hereda la del anterior, y sus notas sin alteración escrita la siguen;
 *  - con `treble`, en las partes de un solo pentagrama (violín, ukelele…) una clave de fa o de do
 *    es una clave de sol mal leída: se cambia y sus notas se recolocan en la misma línea.
 */
export function repairOmrPages(pages: string[], options: { treble?: boolean } = {}): string[] {
  let carriedFifths: number | null = null;
  return pages.map((source) => {
    const root = parseXml(source);
    let changed = false;
    for (const part of childrenOf(root, 'part')) {
      const measures = childrenOf(part, 'measure');
      const staves = Math.max(1, ...measures.flatMap((m) => childrenOf(m, 'attributes').map((a) => num(textOf(a, 'staves'), 1))));
      const ownKey = measures.some((m) => childrenOf(m, 'attributes').some((a) => child(a, 'key')));
      // Antes de la primera armadura de la página vale la heredada o, si no hay, esa primera
      // (el lector a veces no ve la del primer sistema y sí la del segundo).
      const firstKey = measures.flatMap((m) => childrenOf(m, 'attributes')).map((a) => textOf(child(a, 'key'), 'fifths')).find((k) => k !== undefined);
      let fifths: number | null = carriedFifths ?? (firstKey !== undefined ? num(firstKey, 0) : null);
      if (!ownKey && carriedFifths !== null && measures[0]) {
        // Se escribe la armadura heredada en el primer compás.
        let attrs = child(measures[0], 'attributes');
        if (!attrs) {
          attrs = { name: 'attributes', attrs: {}, children: [], text: '' };
          measures[0].children.unshift(attrs);
        }
        const key: XmlNode = { name: 'key', attrs: {}, text: '', children: [{ name: 'fifths', attrs: {}, children: [], text: String(carriedFifths) }] };
        const after = child(attrs, 'divisions');
        attrs.children.splice(after ? attrs.children.indexOf(after) + 1 : 0, 0, key);
        changed = true;
      }
      let shift = 0;
      let sawClef = false;
      for (const m of measures) {
        for (const el of m.children) {
          if (el.name === 'attributes') {
            const k = textOf(child(el, 'key'), 'fifths');
            if (k !== undefined) fifths = num(k, 0);
            const clef = child(el, 'clef');
            if (clef && options.treble && staves === 1) {
              const sign = textOf(clef, 'sign') ?? 'G';
              const line = num(textOf(clef, 'line'), 2);
              shift = sign === 'G' || sign === 'percussion' || sign === 'TAB' ? 0 : clefMiddle('G', 2) - clefMiddle(sign, line);
              if (shift) {
                setChildText(clef, 'sign', 'G');
                setChildText(clef, 'line', '2');
                setChildText(clef, 'clef-octave-change', null);
                changed = true;
              }
              // Una clave igual a la que ya regía no es un cambio: quitarla evita claves repetidas.
              if (sawClef && m !== measures[0]) el.children.splice(el.children.indexOf(clef), 1);
              sawClef = true;
            }
          } else if (el.name === 'note') {
            const pitch = child(el, 'pitch');
            if (!pitch) continue;
            const hasAccidental = !!child(el, 'accidental');
            let step = textOf(pitch, 'step') ?? 'C';
            let octave = num(textOf(pitch, 'octave'), 4);
            if (shift) {
              const d = octave * 7 + LETTERS.indexOf(step) + shift;
              step = LETTERS[((d % 7) + 7) % 7]!;
              octave = Math.floor(d / 7);
              setChildText(pitch, 'step', step);
              setChildText(pitch, 'octave', String(octave));
              changed = true;
              // Una alteración escrita se aplica a la nota recolocada.
              const written = textOf(el, 'accidental');
              const ACCIDENTAL_ALTER: Record<string, number> = { sharp: 1, flat: -1, natural: 0, 'double-sharp': 2, 'flat-flat': -2 };
              if (written !== undefined && written in ACCIDENTAL_ALTER) {
                const alter = ACCIDENTAL_ALTER[written]!;
                setChildText(pitch, 'alter', alter ? String(alter) : null, 'octave');
              }
            }
            // Sin alteración escrita, manda la armadura.
            if (!hasAccidental && fifths !== null && (shift || !ownKey)) {
              const alter = keyAlter(fifths, step);
              setChildText(pitch, 'alter', alter ? String(alter) : null, 'octave');
              changed = true;
            }
          }
        }
      }
      if (fifths !== null) carriedFifths = fifths;
    }
    return changed ? serializeXml(root) : source;
  });
}

/**
 * Prepara un MusicXML para dibujarlo: le pone título si no tiene (las partituras leídas de PDF
 * suelen venir sin él) y, si el compás se leyó mal, escribe el corregido.
 */
export function prepareForDisplay(source: string, title: string, meter: { beats: number; beatType: number } | null): string {
  const root = parseXml(source);
  if (!textOf(child(root, 'work'), 'work-title') && !textOf(root, 'movement-title') && title) {
    root.children.unshift({ name: 'work', attrs: {}, text: '', children: [{ name: 'work-title', attrs: {}, text: title, children: [] }] });
  }
  if (meter) {
    for (const part of childrenOf(root, 'part'))
      for (const m of childrenOf(part, 'measure'))
        for (const attrs of childrenOf(m, 'attributes'))
          for (const time of childrenOf(attrs, 'time')) {
            const b = child(time, 'beats');
            const bt = child(time, 'beat-type');
            if (b) b.text = String(meter.beats);
            if (bt) bt.text = String(meter.beatType);
          }
  }
  return serializeXml(root);
}
