/**
 * Letras con acordes («cifrados»): leer las que se descargan o se pegan y volver a escribirlas.
 *
 * Formatos que se leen:
 *  - ChordPro (.cho, .chordpro, .crd, .pro): acordes entre corchetes dentro de la letra
 *    («[Am]Hoy te [F]vi») y directivas entre llaves ({title: …}, {start_of_chorus}, {capo: 2}…).
 *  - Acordes sobre la letra (texto plano de casi todas las webs): una línea solo con acordes y,
 *    debajo, la letra; cada acorde suena en la sílaba que tiene debajo.
 *
 * Se aceptan acordes en cifrado americano (C, Am7, F#m7b5, D/F#) y latino (Do, Rem, Sol7, La#m,
 * Sib/Re): los latinos se pasan a americanos para poder tocarlos y transportarlos.
 */
import type { SongbookSection } from './songbook.js';

export interface ChordSheetChord {
  /** Posición (en caracteres) dentro de la letra de la línea donde entra el acorde. */
  at: number;
  symbol: string;
}

export interface ChordSheetLine {
  chords: ChordSheetChord[];
  /** La letra (puede estar vacía en una línea solo de acordes, como una intro). */
  lyric: string;
}

export interface ChordSheetSection {
  /** «Estrofa», «Coro», «Intro»… (vacío si el cifrado no lo dice). */
  name: string;
  lines: ChordSheetLine[];
}

export interface ChordSheet {
  title?: string;
  artist?: string;
  key?: string;
  capo?: number;
  tempo?: number;
  sections: ChordSheetSection[];
}

/* ---------------- Acordes ---------------- */

const LATIN: Record<string, string> = { do: 'C', re: 'D', mi: 'E', fa: 'F', sol: 'G', la: 'A', si: 'B' };

/** Lo que puede ir detrás de la fundamental: m, maj7, sus4, add9, 7b9, m7(b5), °, +, /F#… */
const QUALITY = String.raw`(?:maj|min|mi|m|M|dim|aug|sus|add|°|º|ø|\+|-|Δ)?(?:\d{1,2})?(?:(?:maj|sus|add|no|omit|b|#|♭|♯|\+|-)\d{1,2})*(?:\([^()\s]{1,10}\))?`;
const ANGLO_RE = new RegExp(String.raw`^([A-G])([#b♯♭]?)(${QUALITY})(?:\/([A-G][#b♯♭]?))?$`);
const LATIN_RE = new RegExp(String.raw`^(Do|Re|Mi|Fa|Sol|La|Si)([#b♯♭]?)(${QUALITY})(?:\/((?:Do|Re|Mi|Fa|Sol|La|Si)[#b♯♭]?))?$`);

const accidental = (a: string) => a.replace('♯', '#').replace('♭', 'b');
const latinRoot = (r: string) => {
  const m = /^(Do|Re|Mi|Fa|Sol|La|Si)([#b♯♭]?)$/.exec(r);
  return m ? LATIN[m[1]!.toLowerCase()]! + accidental(m[2]!) : r;
};

/**
 * El acorde en cifrado americano, o null si `token` no es un acorde. Quita adornos que ponen las
 * webs («Am*», «(G)»).
 */
export function normalizeChordSymbol(token: string): string | null {
  let t = token.trim().replace(/\*+$/, '');
  if (/^\(.+\)$/.test(t)) t = t.slice(1, -1);
  if (!t || t.length > 16) return null;
  const a = ANGLO_RE.exec(t);
  if (a) return `${a[1]}${accidental(a[2]!)}${a[3]!.replace(/^min(?=\d|$)/, 'm').replace(/^mi(?=\d|$)/, 'm')}${a[4] ? `/${a[4][0]}${accidental(a[4].slice(1))}` : ''}`;
  const l = LATIN_RE.exec(t);
  if (l) return `${LATIN[l[1]!.toLowerCase()]}${accidental(l[2]!)}${l[3]!.replace(/^min(?=\d|$)/, 'm').replace(/^mi(?=\d|$)/, 'm')}${l[4] ? `/${latinRoot(l[4])}` : ''}`;
  return null;
}

/** Fichas que pueden ir en una línea de acordes sin ser acordes: «|», «x2», «-», «N.C.», «%»… */
const FILLER_RE = /^(?:\|+|:?\|\|?:?|[-–—~.%/]+|x\d+|\d+x|\(x?\d+x?\)|n\.?c\.?|\(?n\.?c\.?\)?|\.\.\.)$/i;

/** Divide una línea de acordes en fichas con su columna. */
function tokens(line: string): { at: number; text: string }[] {
  const out: { at: number; text: string }[] = [];
  const re = /\S+/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push({ at: m.index, text: m[0] });
  return out;
}

/** ¿Es una línea solo de acordes? (al menos uno; el resto, separadores o repeticiones). */
export function isChordLine(line: string): boolean {
  const ts = tokens(line.replace(/^\s*(?:intro|outro|interludio|instrumental|solo|riff|final)\s*:?\s*/i, ''));
  if (!ts.length) return false;
  let chords = 0;
  for (const t of ts) {
    if (normalizeChordSymbol(t.text)) chords++;
    else if (!FILLER_RE.test(t.text)) return false;
  }
  return chords > 0;
}

/* ---------------- Secciones ---------------- */

const SECTION_WORDS: [RegExp, string][] = [
  [/^(?:pre[-\s]?(?:coro|chorus|estribillo))/i, 'Pre-coro'],
  [/^(?:coro|chorus|estribillo|refr[aá]n|refrain)/i, 'Coro'],
  [/^(?:estrofa|verso|verse|couplet)/i, 'Estrofa'],
  [/^(?:puente|bridge)/i, 'Puente'],
  [/^(?:intro|introducci[oó]n)/i, 'Intro'],
  [/^(?:outro|final|coda|ending)/i, 'Final'],
  [/^(?:solo|interludio|interlude|instrumental|riff)/i, 'Instrumental'],
];

/** «[Chorus]», «Coro:», «ESTROFA 2», «[Verse 1]» → el nombre de la sección; si no, null. */
export function sectionHeading(line: string): string | null {
  const t = line.trim().replace(/^\[(.+)\]$/, '$1').replace(/^\((.+)\)$/, '$1').replace(/:\s*$/, '').trim();
  if (!t || t.length > 30) return null;
  for (const [re, name] of SECTION_WORDS) {
    // Solo la palabra, con número o repeticiones («Coro 2», «Chorus x2»): «Solo quiero…» es letra.
    if (new RegExp(String.raw`${re.source}[a-zó]*\.?(?:\s*\d+)?(?:\s*\(?x\s*\d+\)?)?$`, 'i').test(t)) {
      const number = /(\d+)\s*$/.exec(t)?.[1];
      return number ? `${name} ${number}` : name;
    }
  }
  return null;
}

/** Una línea con «Intro: C G Am F» es encabezado y acordes a la vez. */
function headingWithChords(line: string): { name: string; chords: string } | null {
  const m = /^\s*\[?([^\]:]{2,24})\]?\s*:\s*(.+)$/.exec(line);
  if (!m) return null;
  const name = sectionHeading(m[1]!);
  return name && isChordLine(m[2]!) ? { name, chords: m[2]! } : null;
}

const chordsOf = (line: string): ChordSheetChord[] =>
  tokens(line).flatMap((t) => {
    const s = normalizeChordSymbol(t.text);
    return s ? [{ at: t.at, symbol: s }] : [];
  });

/* ---------------- ChordPro ---------------- */

const CHORDPRO_INLINE = /\[([^\]\s]{1,16})\]/g;

/** ¿Parece ChordPro? Directivas entre llaves o al menos dos acordes entre corchetes dentro de la letra. */
export function looksLikeChordPro(text: string): boolean {
  if (/^\s*\{(?:title|t|subtitle|st|artist|key|capo|soc|start_of_chorus|sov|start_of_verse|c|comment)\s*[:}]/im.test(text)) return true;
  let n = 0;
  for (const m of text.matchAll(CHORDPRO_INLINE)) if (normalizeChordSymbol(m[1]!) && ++n >= 2) return true;
  return false;
}

export function parseChordPro(text: string): ChordSheet {
  const sheet: ChordSheet = { sections: [] };
  let section: ChordSheetSection = { name: '', lines: [] };
  const push = () => {
    if (section.lines.some((l) => l.lyric.trim() || l.chords.length)) sheet.sections.push(section);
  };
  const open = (name: string) => {
    push();
    section = { name, lines: [] };
  };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*#/.test(line)) continue; // comentario de ChordPro
    const d = /^\s*\{\s*([a-z_]+)\s*(?::\s*(.*?))?\s*\}\s*$/i.exec(line);
    if (d) {
      const name = d[1]!.toLowerCase();
      const value = (d[2] ?? '').trim();
      if (name === 'title' || name === 't') sheet.title = value;
      else if (name === 'artist' || name === 'subtitle' || name === 'st' || name === 'composer') sheet.artist ??= value;
      else if (name === 'key') sheet.key = normalizeChordSymbol(value) ?? value;
      else if (name === 'capo') sheet.capo = Number(value) || undefined;
      else if (name === 'tempo') sheet.tempo = Number(value) || undefined;
      else if (/^(?:soc|start_of_chorus)$/.test(name)) open(value || 'Coro');
      else if (/^(?:sov|start_of_verse)$/.test(name)) open(value || 'Estrofa');
      else if (/^(?:sob|start_of_bridge)$/.test(name)) open(value || 'Puente');
      else if (/^(?:sot|start_of_tab)$/.test(name)) open(value || 'Tablatura');
      else if (/^(?:eoc|eov|eob|eot|end_of_[a-z]+)$/.test(name)) open('');
      else if (name === 'c' || name === 'comment' || name === 'ci' || name === 'comment_italic') open(sectionHeading(value) ?? value);
      continue;
    }
    if (!line.trim()) {
      // Una línea en blanco separa estrofas si el cifrado no las nombra.
      if (section.lines.length && !section.name) open('');
      continue;
    }
    const heading = sectionHeading(line);
    if (heading && !/\[[^\]\s]{1,16}\]/.test(line)) {
      open(heading);
      continue;
    }
    const chords: ChordSheetChord[] = [];
    let lyric = '';
    let last = 0;
    for (const m of line.matchAll(CHORDPRO_INLINE)) {
      lyric += line.slice(last, m.index);
      const symbol = normalizeChordSymbol(m[1]!);
      if (symbol) chords.push({ at: lyric.length, symbol });
      last = m.index! + m[0].length;
    }
    lyric += line.slice(last);
    section.lines.push({ chords, lyric });
  }
  push();
  return sheet;
}

/* ---------------- Acordes sobre la letra ---------------- */

/** Metadatos que las webs ponen arriba: «Tono: Am», «Capo: 2», «Cejilla en el 3», «Key: G». */
function metaLine(line: string, sheet: ChordSheet): boolean {
  const key = /^\s*(?:tono|tonalidad|key)\s*[:=]\s*(\S+)/i.exec(line);
  if (key) {
    sheet.key = normalizeChordSymbol(key[1]!) ?? key[1];
    return true;
  }
  const capo = /^\s*(?:capo|cejilla|capotraste)\b[^\d]{0,14}(\d{1,2})/i.exec(line);
  if (capo) {
    sheet.capo = Number(capo[1]);
    return true;
  }
  const tempo = /^\s*(?:tempo|bpm)\s*[:=]?\s*(\d{2,3})\b/i.exec(line);
  if (tempo) {
    sheet.tempo = Number(tempo[1]);
    return true;
  }
  return false;
}

export function parseChordsOverLyrics(text: string): ChordSheet {
  const lines = text.replace(/\r/g, '').replace(/\t/g, '    ').split('\n').map((l) => l.replace(/\s+$/, ''));
  const sheet: ChordSheet = { sections: [] };
  let section: ChordSheetSection = { name: '', lines: [] };
  const push = () => {
    if (section.lines.some((l) => l.lyric.trim() || l.chords.length)) sheet.sections.push(section);
  };
  const open = (name: string) => {
    push();
    section = { name, lines: [] };
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) {
      if (section.lines.length) open('');
      continue;
    }
    const both = headingWithChords(line);
    if (both) {
      open(both.name);
      section.lines.push({ chords: chordsOf(both.chords), lyric: '' });
      continue;
    }
    const heading = sectionHeading(line);
    if (heading && !isChordLine(line)) {
      open(heading);
      continue;
    }
    if (metaLine(line, sheet)) continue;
    if (isChordLine(line)) {
      const chords = chordsOf(line);
      const next = lines[i + 1];
      // La letra va justo debajo (si no es otra línea de acordes, un encabezado o un hueco).
      if (next !== undefined && next.trim() && !isChordLine(next) && !sectionHeading(next) && !headingWithChords(next)) {
        section.lines.push({ chords, lyric: next });
        i++;
      } else section.lines.push({ chords, lyric: '' });
      continue;
    }
    section.lines.push({ chords: [], lyric: line });
  }
  push();
  // Título y artista: si el texto empieza por una o dos líneas sueltas sin acordes («Canción - Artista»).
  const first = sheet.sections[0];
  if (first && !first.name && first.lines.length <= 2 && first.lines.every((l) => !l.chords.length) && sheet.sections.length > 1) {
    const head = first.lines.map((l) => l.lyric.trim());
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(head[0]!);
    if (m) {
      sheet.title = m[1];
      sheet.artist = m[2];
    } else {
      sheet.title = head[0];
      if (head[1]) sheet.artist = head[1];
    }
    sheet.sections.shift();
  }
  return sheet;
}

/** Lee un cifrado en cualquiera de los dos formatos. */
export function parseChordSheet(text: string): ChordSheet {
  return looksLikeChordPro(text) ? parseChordPro(text) : parseChordsOverLyrics(text);
}

/** ¿Hay algo que tocar? (para avisar si lo descargado no era un cifrado). */
export const chordSheetChordCount = (sheet: ChordSheet): number =>
  sheet.sections.reduce((n, s) => n + s.lines.reduce((m, l) => m + l.chords.length, 0), 0);

/* ---------------- Escribir ---------------- */

const mapChords = (sheet: ChordSheet, fn?: (s: string) => string): ChordSheet =>
  fn ? { ...sheet, sections: sheet.sections.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, chords: l.chords.map((c) => ({ ...c, symbol: fn(c.symbol) })) })) })) } : sheet;

/** Una línea con los acordes encima de la letra (monoespaciada). Los acordes nunca se pisan. */
export function chordLineAbove(line: ChordSheetLine): string {
  let out = '';
  for (const c of line.chords) {
    const at = Math.max(c.at, out.length ? out.length + 1 : 0);
    out = out.padEnd(at) + c.symbol;
  }
  return out;
}

/** Cifrado en texto con los acordes sobre la letra; `transpose` cambia cada acorde (p. ej. para la cejilla). */
export function chordSheetToText(sheet: ChordSheet, transpose?: (symbol: string) => string): string {
  const s = mapChords(sheet, transpose);
  const out: string[] = [];
  if (s.title) out.push(s.artist ? `${s.title} - ${s.artist}` : s.title);
  const meta = [s.key ? `Tono: ${s.key}` : '', s.capo ? `Cejilla: ${s.capo}` : '', s.tempo ? `Tempo: ${s.tempo}` : ''].filter(Boolean).join('   ');
  if (meta) out.push(meta);
  if (out.length) out.push('');
  for (const sec of s.sections) {
    if (sec.name) out.push(`[${sec.name}]`);
    for (const l of sec.lines) {
      if (l.chords.length) out.push(chordLineAbove(l));
      if (l.lyric.trim() || !l.chords.length) out.push(l.lyric);
    }
    out.push('');
  }
  return out.join('\n').replace(/\n+$/, '\n');
}

/** Cifrado en ChordPro (lo leen OnSong, SongbookPro, ChordPro, etc.). */
export function chordSheetToChordPro(sheet: ChordSheet, transpose?: (symbol: string) => string): string {
  const s = mapChords(sheet, transpose);
  const out: string[] = [];
  if (s.title) out.push(`{title: ${s.title}}`);
  if (s.artist) out.push(`{artist: ${s.artist}}`);
  if (s.key) out.push(`{key: ${s.key}}`);
  if (s.capo) out.push(`{capo: ${s.capo}}`);
  if (s.tempo) out.push(`{tempo: ${s.tempo}}`);
  if (out.length) out.push('');
  for (const sec of s.sections) {
    const chorus = /^coro/i.test(sec.name);
    if (chorus) out.push(sec.name === 'Coro' ? '{start_of_chorus}' : `{start_of_chorus: ${sec.name}}`);
    else if (sec.name) out.push(`{comment: ${sec.name}}`);
    for (const l of sec.lines) {
      let text = '';
      let last = 0;
      const lyric = l.lyric.padEnd(Math.max(0, ...l.chords.map((c) => c.at)));
      for (const c of l.chords) {
        text += lyric.slice(last, c.at) + `[${c.symbol}]`;
        last = c.at;
      }
      text += lyric.slice(last);
      out.push(text.replace(/\s+$/, ''));
    }
    if (chorus) out.push('{end_of_chorus}');
    out.push('');
  }
  return out.join('\n').replace(/\n+$/, '\n');
}

/**
 * Las partes de la canción para tocarla en Explorar: cada acorde ocupa un compás (un cifrado no
 * dice cuánto dura cada uno). Las secciones sin nombre se llaman «Parte N».
 */
export function chordSheetSections(sheet: ChordSheet): SongbookSection[] {
  const out: SongbookSection[] = [];
  let unnamed = 0;
  for (const sec of sheet.sections) {
    const bars = sec.lines.flatMap((l) => l.chords.map((c) => c.symbol));
    if (!bars.length) continue;
    out.push({ name: sec.name || `Parte ${++unnamed}`, bars });
  }
  return out;
}
