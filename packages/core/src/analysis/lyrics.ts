/**
 * Letra de una canción con el momento de cada palabra (de Whisper, sobre la voz separada) y los
 * acordes encima, como en un cancionero: cada acorde va sobre la palabra en la que cambia, y los
 * tramos sin voz (intro, solos) son líneas de solo acordes.
 */

export interface LyricWord {
  start: number;
  end: number;
  word: string;
  /** Lo seguro que está el reconocimiento de voz de esta palabra (0–1); falta si la escribió el usuario. */
  prob?: number;
}

export interface LyricSegment {
  start: number;
  end: number;
  text: string;
  words: LyricWord[];
}

export interface LyricsData {
  model?: string;
  language?: string | null;
  segments: LyricSegment[];
  /** La corrigió el usuario: no se vuelve a transcribir encima. */
  edited?: boolean;
  /** De dónde sale el texto: la letra oficial (LRCLIB) o la transcrita de la voz (Whisper, por defecto). */
  source?: 'lrclib' | 'whisper';
}

export interface LyricLine {
  start: number;
  end: number;
  words: LyricWord[];
}

/**
 * Líneas cómodas de leer (y de cantar): se corta en las pausas de la voz y, si una frase es
 * larga, cada pocas palabras.
 */
export function lyricLines(segments: LyricSegment[], options: { maxWords?: number; pause?: number } = {}): LyricLine[] {
  const maxWords = options.maxWords ?? 9;
  const pause = options.pause ?? 0.7;
  const words = segments.flatMap((s) => s.words).filter((w) => w.word.trim()).sort((a, b) => a.start - b.start);
  const lines: LyricLine[] = [];
  let current: LyricWord[] = [];
  const flush = () => {
    if (current.length) lines.push({ start: current[0]!.start, end: current[current.length - 1]!.end, words: current });
    current = [];
  };
  for (const w of words) {
    const last = current[current.length - 1];
    if (last && (w.start - last.end > pause || current.length >= maxWords)) flush();
    current.push({ ...w, word: w.word.trim() });
  }
  flush();
  return lines;
}

export interface SheetWord {
  text: string;
  start: number;
  end: number;
  /** Seguridad del reconocimiento (0–1): por debajo de 0,5, una palabra dudosa que conviene revisar. */
  prob?: number;
  /** Acorde que empieza en esta palabra, y cuándo empieza a sonar (para resaltarlo solo mientras suena). */
  chord?: string;
  chordStart?: number;
}

export type LyricRow =
  | { kind: 'lyric'; start: number; end: number; words: SheetWord[] }
  | { kind: 'chords'; start: number; end: number; chords: { start: number; symbol: string }[] };

/**
 * La letra con los acordes encima. `chords` son los tramos de acorde de la canción (los mismos
 * que se ven junto al vídeo). Un acorde que cambia en mitad de una línea va sobre la palabra que
 * suena en ese momento; uno que cambia en un hueco sin voz, sobre la palabra siguiente, y si el
 * hueco es largo (una intro, un solo) forma su propia línea de acordes.
 */
export function lyricsWithChords(lines: LyricLine[], chords: { start: number; end: number; symbol: string }[], options: { gap?: number } = {}): LyricRow[] {
  const gap = options.gap ?? 4;
  const rows: LyricRow[] = [];
  const chordsIn = (from: number, to: number) => chords.filter((c) => c.start >= from - 1e-6 && c.start < to - 1e-6);
  const songEnd = chords.length ? chords[chords.length - 1]!.end : lines.length ? lines[lines.length - 1]!.end : 0;
  let cursor = chords.length ? Math.min(chords[0]!.start, lines[0]?.start ?? Infinity) : 0;
  // El acorde que suena al empezar algo (aunque cambiase antes).
  const soundingAt = (t: number) => chords.find((c) => c.start <= t + 1e-6 && t < c.end - 1e-6);
  lines.forEach((line, li) => {
    const next = lines[li + 1];
    // Hueco instrumental antes de la línea: si es largo, una fila de solo acordes.
    if (line.start - cursor >= gap) {
      const inst = chordsIn(cursor, line.start - 0.5);
      if (inst.length) rows.push({ kind: 'chords', start: cursor, end: line.start, chords: inst.map((c) => ({ start: c.start, symbol: c.symbol })) });
      cursor = line.start - 0.5;
    }
    const words: SheetWord[] = line.words.map((w) => ({ text: w.word, start: w.start, end: w.end, ...(w.prob !== undefined ? { prob: w.prob } : {}) }));
    // Acordes de esta línea: los que cambian desde el final del hueco anterior hasta la línea siguiente.
    const until = next ? Math.min(next.start - 0.3, next.start) : songEnd + 1;
    const mine = chordsIn(cursor, until);
    const first = soundingAt(line.start);
    if (first && !mine.some((c) => c === first)) mine.unshift(first);
    for (const c of mine) {
      // La palabra que suena cuando cambia el acorde; si cae en un silencio, la siguiente.
      let target = words.findIndex((w) => c.start < w.end - 0.05 && c.start >= w.start - 0.25);
      if (target < 0) target = words.findIndex((w) => w.start >= c.start - 0.25);
      if (target < 0) target = c.start < line.start ? 0 : words.length - 1;
      const w = words[target]!;
      // Si dos acordes caen en la misma palabra, manda el último (el que se queda sonando).
      w.chord = c.symbol;
      w.chordStart = c.start;
    }
    rows.push({ kind: 'lyric', start: line.start, end: line.end, words });
    cursor = until;
  });
  // Final instrumental.
  if (songEnd - cursor >= gap) {
    const tail = chordsIn(cursor, songEnd);
    if (tail.length) rows.push({ kind: 'chords', start: cursor, end: songEnd, chords: tail.map((c) => ({ start: c.start, symbol: c.symbol })) });
  }
  return rows;
}

/**
 * Una línea corregida a mano: las palabras nuevas se reparten en el tiempo de la línea según su
 * longitud (lo que más se tarda en cantar es lo que más letras tiene).
 */
export function retimeLine(line: LyricLine, text: string): LyricLine {
  const parts = text.split(/\s+/).filter(Boolean);
  if (!parts.length) return { ...line, words: [] };
  const weights = parts.map((p) => p.length + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0.1, line.end - line.start);
  let t = line.start;
  const words = parts.map((word, i) => {
    const d = (weights[i]! / total) * span;
    const w = { start: t, end: t + d, word };
    t += d;
    return w;
  });
  return { start: line.start, end: line.end, words };
}

/** Para comparar palabras: minúsculas, sin tildes ni signos. */
const normWord = (w: string) =>
  w
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');

/** Letras que hay que cambiar para pasar de una palabra a otra (Levenshtein). */
function editDistance(x: string, y: string): number {
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length]!;
}

/**
 * Qué palabra oída corresponde a cada escrita (alineación de secuencias, como un corrector que
 * compara dos textos): -1 si es nueva. `cost` dice lo parecidas que son (0 iguales, 0,4 casi, 0,9 distintas).
 */
function matchWords(old: LyricWord[], typedWords: string[]): { match: number[]; cost: number[] } {
  const n = old.length;
  const m = typedWords.length;
  const a = old.map((w) => normWord(w.word));
  const b = typedWords.map(normWord);
  // Programación dinámica: coste de alinear las primeras i oídas con las primeras j escritas.
  const cost: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const move: Uint8Array[] = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)); // 0 diag, 1 sobra oída, 2 nueva escrita
  for (let i = 1; i <= n; i++) {
    cost[i]![0] = i;
    move[i]![0] = 1;
  }
  for (let j = 1; j <= m; j++) {
    cost[0]![j] = j;
    move[0]![j] = 2;
  }
  const sub = (x: string, y: string) => {
    if (x === y) return 0;
    if (!x || !y) return 1;
    // Parecidas (una letra o un acento de diferencia): casi como iguales.
    const common = x.length && y.length && (x.startsWith(y.slice(0, 3)) || y.startsWith(x.slice(0, 3)));
    const long = Math.max(x.length, y.length);
    return common || (long >= 4 && editDistance(x, y) <= Math.floor(long / 3)) ? 0.4 : 0.9;
  };
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const d = cost[i - 1]![j - 1]! + sub(a[i - 1]!, b[j - 1]!);
      const up = cost[i - 1]![j]! + 1;
      const left = cost[i]![j - 1]! + 1;
      if (d <= up && d <= left) {
        cost[i]![j] = d;
        move[i]![j] = 0;
      } else if (up <= left) {
        cost[i]![j] = up;
        move[i]![j] = 1;
      } else {
        cost[i]![j] = left;
        move[i]![j] = 2;
      }
    }
  }
  // De vuelta: qué palabra oída le toca a cada escrita.
  const match = new Array<number>(m).fill(-1);
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const mv = move[i]![j]!;
    if (i > 0 && j > 0 && mv === 0) {
      match[j - 1] = i - 1;
      i--;
      j--;
    } else if (i > 0 && (j === 0 || mv === 1)) i--;
    else j--;
  }
  const pairCost = match.map((k, j) => (k >= 0 ? sub(a[k]!, b[j]!) : 1));
  return { match, cost: pairCost };
}

/**
 * Una letra escrita (o pegada) a mano, puesta en el tiempo de la canción: cada palabra se alinea
 * con las que oyó el reconocimiento de voz (alineación de secuencias, como un corrector que
 * compara dos textos). Las que coinciden, o sustituyen a una oída, toman su momento; las nuevas
 * se reparten en el hueco entre sus vecinas. Cada renglón del texto es una línea de la letra.
 */
export function alignLyrics(heard: LyricWord[], text: string): LyricSegment[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split(/\s+/));
  const typed = lines.flatMap((ws, li) => ws.map((word) => ({ word, line: li })));
  const old = heard.filter((w) => w.word.trim()).sort((a, b) => a.start - b.start);
  if (!typed.length) return [];
  const m = typed.length;
  const { match } = matchWords(old, typed.map((t) => t.word));
  // Tiempos: los emparejados, tal cual; los nuevos, repartidos entre sus vecinos.
  const songStart = old[0]?.start ?? 0;
  const songEnd = old[old.length - 1]?.end ?? songStart + m * 0.4;
  const times = typed.map(() => ({ start: NaN, end: NaN }));
  match.forEach((k, j) => {
    if (k >= 0) times[j] = { start: old[k]!.start, end: old[k]!.end };
  });
  for (let j = 0; j < m; ) {
    if (!Number.isNaN(times[j]!.start)) {
      j++;
      continue;
    }
    let e = j;
    while (e < m && Number.isNaN(times[e]!.start)) e++;
    const from = j > 0 ? times[j - 1]!.end : songStart;
    const to = e < m ? times[e]!.start : Math.max(from + (e - j) * 0.3, songEnd);
    const span = Math.max(0.05 * (e - j), to - from);
    for (let k = j; k < e; k++) {
      const s = from + (span * (k - j)) / (e - j);
      times[k] = { start: s, end: s + span / (e - j) };
    }
    j = e;
  }
  // Siempre hacia delante (un emparejamiento raro no puede hacer retroceder el tiempo).
  for (let j = 1; j < m; j++) {
    if (times[j]!.start < times[j - 1]!.start) times[j] = { start: times[j - 1]!.start + 0.01, end: Math.max(times[j]!.end, times[j - 1]!.start + 0.05) };
  }
  return lines.map((ws, li) => {
    const idx = typed.map((t, j) => (t.line === li ? j : -1)).filter((j) => j >= 0);
    const words: LyricWord[] = idx.map((j) => ({ start: times[j]!.start, end: times[j]!.end, word: typed[j]!.word }));
    return { start: words[0]!.start, end: words[words.length - 1]!.end, text: ws.join(' '), words };
  });
}

/* ---------------- Letra oficial (LRCLIB) puesta en el tiempo de la canción ---------------- */

/** Letra oficial de una canción, tal como llega de LRCLIB: sincronizada por líneas (LRC) o en texto. */
export interface OfficialLyricsMatch {
  id?: number;
  trackName?: string;
  artistName?: string;
  albumName?: string | null;
  duration?: number | null;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

/** Líneas de un LRC («[01:23.45] texto»): el momento en que empieza cada una. Las vacías marcan silencios. */
export function parseLrc(text: string): { time: number; text: string }[] {
  const out: { time: number; text: string }[] = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const tags = [...raw.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
    if (!tags.length) continue;
    const body = raw
      .replace(/\[[^\]]*\]/g, '')
      .replace(/<\d+:\d+(?:\.\d+)?>/g, '')
      .replace(/[♪♫]/g, '')
      .trim();
    for (const t of tags) out.push({ time: Number(t[1]) * 60 + Number(t[2]!.replace(':', '.')), text: body });
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Japonés y chino: sin espacios entre palabras; se alinean letra a letra. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]/u;

/**
 * Las palabras de una línea, para mostrarlas y resaltarlas una a una. En japonés o chino (sin
 * espacios) se corta en trozos cortos: al pasar de kana a kanji o entre katakana y lo demás, y
 * cada 4 letras.
 */
export function lyricTokens(text: string): string[] {
  const out: string[] = [];
  const kind = (c: string) => (/[\p{Script=Han}々]/u.test(c) ? 'h' : /[\p{Script=Katakana}ー]/u.test(c) ? 'k' : /\p{Script=Hiragana}/u.test(c) ? 'r' : 'o');
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if (!CJK.test(w)) {
      out.push(w);
      continue;
    }
    let cur = '';
    let prev = '';
    for (const c of w) {
      const k = kind(c);
      const cut = cur !== '' && k !== 'o' && prev !== '' && ((k === 'h' && prev === 'r') || (k === 'k') !== (prev === 'k') || cur.length >= 4);
      if (cut) {
        out.push(cur);
        cur = '';
      }
      cur += c;
      if (k !== 'o') prev = k;
    }
    if (cur) out.push(cur);
  }
  return out;
}

/** Las unidades que se comparan: una palabra, o cada letra en japonés/chino. */
const atomsOf = (token: string) => (CJK.test(token) ? [...token].filter((c) => normWord(c)) : [token]);

/**
 * La letra oficial puesta en el tiempo de la canción, con el texto exacto (sin errores de
 * transcripción). Si viene sincronizada (LRC), cada línea empieza cuando dice el LRC (corrido lo
 * que haga falta si el vídeo tiene otra intro: el desfase se mide con lo que oyó Whisper) y cada
 * palabra toma el momento de la que oyó Whisper si coincide; las que no, se reparten dentro de su
 * línea. Sin Whisper, las palabras se reparten en la línea. Si solo hay texto, se alinea entero con
 * lo oído (como `alignLyrics`). Devuelve [] si no se puede poner en el tiempo.
 */
export function fitOfficialLyrics(official: OfficialLyricsMatch, heard: LyricWord[], options: { duration?: number } = {}): LyricSegment[] {
  const lrc = official.syncedLyrics ? parseLrc(official.syncedLyrics) : [];
  const synced = lrc.some((l) => l.text);
  type Line = { time: number; limit: number; tokens: string[] };
  let lines: Line[];
  if (synced) {
    lines = [];
    lrc.forEach((l, i) => {
      if (!l.text) return;
      const next = lrc.slice(i + 1).find((x) => x.time > l.time + 0.05);
      lines.push({ time: l.time, limit: next ? next.time : Math.max(l.time + 8, options.duration ?? 0), tokens: lyricTokens(l.text) });
    });
  } else {
    lines = String(official.plainLyrics ?? '')
      .split(/\r?\n/)
      .map((l) => l.replace(/[♪♫]/g, '').trim())
      .filter(Boolean)
      .map((l) => ({ time: NaN, limit: NaN, tokens: lyricTokens(l) }));
  }
  lines = lines.filter((l) => l.tokens.length);
  if (!lines.length) return [];

  // Lo oído, también letra a letra en japonés (el momento de cada letra, repartido en su palabra).
  const heardAtoms: LyricWord[] = [];
  for (const w of heard.filter((x) => x.word.trim()).sort((a, b) => a.start - b.start)) {
    const parts = atomsOf(w.word.trim());
    const d = (w.end - w.start) / Math.max(1, parts.length);
    parts.forEach((a, k) => heardAtoms.push({ start: w.start + k * d, end: w.start + (k + 1) * d, word: a }));
  }
  if (!synced && !heardAtoms.length) return [];

  // Unidades oficiales: a qué línea y palabra pertenece cada una.
  const atoms: { text: string; line: number; token: number }[] = [];
  lines.forEach((l, li) => l.tokens.forEach((t, ti) => atomsOf(t).forEach((a) => atoms.push({ text: a, line: li, token: ti }))));
  const { match, cost } = heardAtoms.length ? matchWords(heardAtoms, atoms.map((a) => a.text)) : { match: atoms.map(() => -1), cost: atoms.map(() => 1) };

  // Desfase entre el LRC (hecho sobre el disco) y este vídeo: la mediana de lo que se adelanta o se
  // retrasa el principio de las líneas que se oyeron igual.
  let offset = 0;
  if (synced) {
    const deltas: number[] = [];
    lines.forEach((l, li) => {
      const j = atoms.findIndex((a) => a.line === li);
      for (let k = j; k >= 0 && k < j + 2 && k < atoms.length && atoms[k]!.line === li; k++) {
        if (match[k]! >= 0 && cost[k] === 0) {
          deltas.push(heardAtoms[match[k]!]!.start - l.time);
          break;
        }
      }
    });
    if (deltas.length >= 3) offset = [...deltas].sort((a, b) => a - b)[Math.floor(deltas.length / 2)]!;
  }

  const songEnd = options.duration ?? (heardAtoms.length ? heardAtoms[heardAtoms.length - 1]!.end + 2 : lines.length * 4);
  const times = atoms.map(() => ({ start: NaN, end: NaN }));
  atoms.forEach((a, j) => {
    const k = match[j]!;
    if (k < 0 || cost[j]! >= 1) return; // también las sustituidas (Whisper la oyó mal, pero en su momento)
    const h = heardAtoms[k]!;
    if (synced) {
      // Solo si cae en su línea (con margen): si no, el emparejamiento es de otra repetición.
      const l = lines[a.line]!;
      if (h.start < l.time + offset - 1.5 || h.start > l.limit + offset + 0.5) return;
    }
    times[j] = { start: h.start, end: h.end };
  });
  const per = (a: { text: string }) => (CJK.test(a.text) ? 0.22 : 0.2 + 0.04 * a.text.length);

  // Las que no se oyeron: repartidas entre sus vecinas (dentro de su línea si hay LRC).
  for (let j = 0; j < atoms.length; ) {
    if (!Number.isNaN(times[j]!.start)) {
      j++;
      continue;
    }
    let e = j;
    const li = atoms[j]!.line;
    while (e < atoms.length && Number.isNaN(times[e]!.start) && (!synced || atoms[e]!.line === li)) e++;
    const run = atoms.slice(j, e);
    const natural = run.reduce((s, a) => s + per(a), 0);
    let from: number;
    let to: number;
    if (synced) {
      const l = lines[li]!;
      const prevSame = j > 0 && atoms[j - 1]!.line === li;
      const nextSame = e < atoms.length && atoms[e]!.line === li;
      from = prevSame ? times[j - 1]!.end : l.time + offset;
      to = nextSame ? times[e]!.start : Math.min(l.limit + offset - 0.1, from + natural * 1.15);
    } else {
      from = j > 0 ? times[j - 1]!.end : heardAtoms[0]?.start ?? 0;
      to = e < atoms.length ? times[e]!.start : Math.min(songEnd, from + natural * 1.15);
    }
    if (to - from < 0.06 * run.length) to = from + 0.06 * run.length;
    const total = natural || 1;
    let t = from;
    for (let k = j; k < e; k++) {
      const d = ((to - from) * per(atoms[k]!)) / total;
      times[k] = { start: t, end: t + d };
      t += d;
    }
    j = e;
  }
  // Siempre hacia delante.
  for (let j = 1; j < atoms.length; j++) {
    if (times[j]!.start < times[j - 1]!.start) times[j] = { start: times[j - 1]!.start + 0.01, end: Math.max(times[j]!.end, times[j - 1]!.start + 0.05) };
  }

  return lines.map((l, li) => {
    const words: LyricWord[] = l.tokens.map((token, ti) => {
      const own = atoms.map((a, j) => (a.line === li && a.token === ti ? j : -1)).filter((j) => j >= 0);
      if (!own.length) return { start: NaN, end: NaN, word: token };
      const first = times[own[0]!]!;
      const last = times[own[own.length - 1]!]!;
      return { start: first.start, end: Math.max(last.end, first.start + 0.05), word: token };
    });
    // Signos sueltos (sin letras): toman el momento de su vecina.
    words.forEach((w, k) => {
      if (Number.isNaN(w.start)) {
        const ref = k > 0 ? words[k - 1] : words.find((x) => !Number.isNaN(x.start));
        w.start = ref && !Number.isNaN(ref.end) ? ref.end : l.time + offset;
        w.end = w.start + 0.05;
      }
    });
    return { start: words[0]!.start, end: words[words.length - 1]!.end, text: l.tokens.join(' '), words };
  });
}

/**
 * Las líneas para mostrar: la letra oficial va con sus líneas tal cual; la transcrita se corta en
 * las pausas de la voz (`lyricLines`).
 */
export function lyricsDataLines(lyrics: LyricsData): LyricLine[] {
  if (lyrics.source !== 'lrclib') return lyricLines(lyrics.segments);
  return lyrics.segments.filter((s) => s.words.length).map((s) => ({ start: s.start, end: s.end, words: s.words.map((w) => ({ ...w, word: w.word.trim() })) }));
}
