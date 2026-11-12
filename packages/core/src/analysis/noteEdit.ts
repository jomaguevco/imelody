/**
 * Corregir a mano una transcripción automática (el violín de un vídeo): las notas en segundos
 * ([inicio, fin, midi, confianza]), editadas una a una. Todo son funciones puras que devuelven
 * una lista nueva (así el deshacer de la app solo guarda listas).
 *
 * Las notas son de una sola voz (el violín toca una nota cada vez): las operaciones nunca dejan
 * dos notas solapadas.
 */
import { beatClock, type TimedBar, type TimedNote } from './songExport.js';

export interface EditNote {
  /** Identificador estable mientras se edita (para la selección y las claves de React). */
  id: number;
  start: number;
  end: number;
  midi: number;
  /** Confianza de la transcripción automática (0-1). Las notas añadidas a mano llevan 1. */
  conf: number;
  /** El usuario ya la ha escuchado y la da por buena. */
  checked: boolean;
}

/** Lo que se guarda en <pista>-notes-edited.json. */
export interface EditedNotesFile {
  version: 1;
  /** Huella de las notas automáticas sobre las que se editó (para avisar si se recalculan). */
  base: string;
  savedAt: string;
  notes: TimedNote[];
  /** Revisada sí/no, en el mismo orden que `notes`. */
  checked: boolean[];
}

/**
 * Por debajo de esta confianza una nota es «dudosa». La confianza del violín es la probabilidad
 * media de pYIN de que el cuadro tenga altura; su suelo es 0,01 (pYIN nunca estuvo seguro). En una
 * canción real (Nino Bravo, 378 notas) la mediana es 0,026, el percentil 30 es 0,012 y el 40 es
 * 0,018: con 0,02 se marcan las notas que apenas salen del suelo (~40 %), que son las que el
 * seguidor de altura inventa entre ruido y otros instrumentos.
 */
export const DOUBT_CONFIDENCE = 0.02;
/** Una nota más corta que esto y poco segura suele ser un trozo de vibrato o un roce. */
const SHORT_NOTE = 0.12;

const MIN_LEN = 0.04;
const MIDI_MIN = 21;
const MIDI_MAX = 108;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

const byStart = (a: EditNote, b: EditNote) => a.start - b.start || a.midi - b.midi;

/**
 * Notas automáticas (o guardadas) → notas editables, ordenadas y sin solapes. Con `poly` (piano)
 * se permiten varias a la vez: solo se recorta una nota que se solapa con la siguiente de su misma tecla.
 */
export function toEditNotes(notes: TimedNote[], checked: boolean[] = [], options: { poly?: boolean } = {}): EditNote[] {
  const list = notes
    .map((n, i) => ({ id: i + 1, start: n[0], end: n[1], midi: Math.round(n[2]), conf: n[3] ?? 0, checked: !!checked[i] }))
    .filter((n) => Number.isFinite(n.start) && Number.isFinite(n.end) && n.end > n.start)
    .sort(byStart);
  if (options.poly) {
    const lastOfKey = new Map<number, EditNote>();
    for (const n of list) {
      const prev = lastOfKey.get(n.midi);
      if (prev && prev.end > n.start) prev.end = Math.max(prev.start + 0.01, n.start);
      lastOfKey.set(n.midi, n);
    }
    return list;
  }
  for (let i = 0; i + 1 < list.length; i++) if (list[i]!.end > list[i + 1]!.start) list[i]!.end = Math.max(list[i]!.start + 0.01, list[i + 1]!.start);
  return list;
}

/** Notas editables → el formato de siempre ([inicio, fin, midi, confianza]). */
export function fromEditNotes(list: EditNote[]): TimedNote[] {
  return [...list].sort(byStart).map((n) => [r3(n.start), r3(n.end), n.midi, n.checked ? Math.max(n.conf, 0.7) : n.conf]);
}

/** El archivo que se guarda con las correcciones. */
export function editedNotesFile(list: EditNote[], base: string, savedAt = new Date().toISOString()): EditedNotesFile {
  const sorted = [...list].sort(byStart);
  return { version: 1, base, savedAt, notes: sorted.map((n) => [r3(n.start), r3(n.end), n.midi, n.conf]), checked: sorted.map((n) => n.checked) };
}

/** Lee un archivo de correcciones (null si no es válido). */
export function parseEditedNotes(data: unknown): EditedNotesFile | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Partial<EditedNotesFile>;
  if (!Array.isArray(d.notes)) return null;
  const notes = d.notes.filter((n): n is TimedNote => Array.isArray(n) && n.length >= 3 && n.slice(0, 3).every((x) => typeof x === 'number' && Number.isFinite(x)));
  const checked = Array.isArray(d.checked) ? d.checked.map(Boolean) : [];
  return { version: 1, base: typeof d.base === 'string' ? d.base : '', savedAt: typeof d.savedAt === 'string' ? d.savedAt : '', notes: notes.map((n) => [n[0], n[1], n[2], typeof n[3] === 'number' ? n[3] : 0]), checked: notes.map((_, i) => checked[i] ?? false) };
}

/** Huella corta de unas notas (para saber si la transcripción automática cambió). */
export function notesHash(notes: TimedNote[]): string {
  let h = 5381;
  for (const n of notes) {
    for (const x of [Math.round(n[0] * 100), Math.round(n[1] * 100), Math.round(n[2])]) h = ((h * 33) ^ x) >>> 0;
  }
  return `${notes.length}-${h.toString(36)}`;
}

/** El siguiente identificador libre. */
export const nextNoteId = (list: EditNote[]): number => list.reduce((m, n) => Math.max(m, n.id), 0) + 1;

const update = (list: EditNote[], id: number, fn: (n: EditNote, i: number, sorted: EditNote[]) => EditNote | null): EditNote[] => {
  const sorted = [...list].sort(byStart);
  const i = sorted.findIndex((n) => n.id === id);
  if (i < 0) return list;
  const next = fn(sorted[i]!, i, sorted);
  if (!next) return list;
  const out = [...sorted];
  out[i] = next;
  return out;
};

/** Sube o baja una nota (semitonos; ±12 es una octava). Corregirla la da por revisada. */
export function transposeNote(list: EditNote[], id: number, semitones: number): EditNote[] {
  return update(list, id, (n) => {
    const midi = Math.max(MIDI_MIN, Math.min(MIDI_MAX, n.midi + semitones));
    return midi === n.midi ? null : { ...n, midi, checked: true };
  });
}

/**
 * Alarga (o acorta, si es negativo) el final de una nota, sin pisar la siguiente. Con poly (piano)
 * solo frena la siguiente de la MISMA tecla: las demás pueden sonar a la vez.
 */
export function resizeNote(list: EditNote[], id: number, deltaSeconds: number, options: { poly?: boolean } = {}): EditNote[] {
  return update(list, id, (n, i, sorted) => {
    const limit = options.poly ? (sorted.find((x) => x.id !== n.id && x.midi === n.midi && x.start > n.start)?.start ?? Infinity) : (sorted[i + 1]?.start ?? Infinity);
    const end = r3(Math.max(n.start + MIN_LEN, Math.min(limit, n.end + deltaSeconds)));
    return Math.abs(end - n.end) < 1e-6 ? null : { ...n, end, checked: true };
  });
}

/** Parte una nota en dos (por la mitad, o en `at`). Devuelve la lista y el id de la segunda mitad. */
export function splitNote(list: EditNote[], id: number, at?: number): { notes: EditNote[]; secondId: number | null } {
  const n = list.find((x) => x.id === id);
  if (!n) return { notes: list, secondId: null };
  const cut = r3(at !== undefined && at > n.start + MIN_LEN && at < n.end - MIN_LEN ? at : (n.start + n.end) / 2);
  if (cut - n.start < MIN_LEN / 2 || n.end - cut < MIN_LEN / 2) return { notes: list, secondId: null };
  const secondId = nextNoteId(list);
  const out = list.filter((x) => x.id !== id);
  out.push({ ...n, end: cut, checked: true }, { ...n, id: secondId, start: cut, checked: true });
  return { notes: out.sort(byStart), secondId };
}

/** Une una nota con la siguiente: queda la altura de la primera y llega hasta el final de la segunda. */
export function mergeWithNext(list: EditNote[], id: number): EditNote[] {
  const sorted = [...list].sort(byStart);
  const i = sorted.findIndex((n) => n.id === id);
  const a = sorted[i];
  const b = sorted[i + 1];
  if (!a || !b) return list;
  const merged: EditNote = { ...a, end: Math.max(a.end, b.end), conf: Math.max(a.conf, b.conf), checked: true };
  return [...sorted.slice(0, i), merged, ...sorted.slice(i + 2)];
}

/** Borra una nota. Devuelve la lista y qué nota queda elegida (la siguiente, o la anterior). */
export function deleteNote(list: EditNote[], id: number): { notes: EditNote[]; selected: number | null } {
  const sorted = [...list].sort(byStart);
  const i = sorted.findIndex((n) => n.id === id);
  if (i < 0) return { notes: list, selected: null };
  const out = [...sorted.slice(0, i), ...sorted.slice(i + 1)];
  return { notes: out, selected: (out[i] ?? out[i - 1])?.id ?? null };
}

/**
 * Añade una nota en `start` (dura `length` s como mucho): si cae dentro de otra, esa se acorta;
 * si choca con la siguiente, la nueva se recorta. Devuelve null si no cabe.
 */
export function addNote(list: EditNote[], start: number, length: number, midi: number, options: { poly?: boolean } = {}): { notes: EditNote[]; id: number } | null {
  const sorted = [...list].sort(byStart);
  const s = r3(Math.max(0, start));
  const id = nextNoteId(sorted);
  const m = Math.max(MIDI_MIN, Math.min(MIDI_MAX, Math.round(midi)));
  // Con poly (piano) solo estorban las notas de la misma tecla: un acorde son varias a la vez.
  const clashes = (n: EditNote) => !options.poly || n.midi === m;
  const out = sorted.map((n) => (clashes(n) && n.start < s && n.end > s ? { ...n, end: s } : n)).filter((n) => n.end - n.start >= MIN_LEN / 2);
  if (out.some((n) => clashes(n) && Math.abs(n.start - s) < MIN_LEN / 2)) return null;
  const next = out.find((n) => clashes(n) && n.start > s);
  const end = r3(Math.min(s + Math.max(MIN_LEN, length), next?.start ?? Infinity));
  if (end - s < MIN_LEN) return null;
  out.push({ id, start: s, end, midi: m, conf: 1, checked: true });
  return { notes: out.sort(byStart), id };
}

/** Marca (o desmarca) una nota como revisada. */
export function setChecked(list: EditNote[], id: number, checked: boolean): EditNote[] {
  return list.map((n) => (n.id === id && n.checked !== checked ? { ...n, checked } : n));
}

/**
 * Por qué una nota es dudosa (o null si no lo es). Las revisadas nunca son dudosas.
 *  - «confianza baja»: el seguidor de altura casi no la oyó (ver `DOUBT_CONFIDENCE`);
 *  - «muy corta»: un trozo de vibrato o un roce;
 *  - «salto de octava»: una octava o más lejos de sus dos vecinas pegadas (armónico u octava falsa).
 */
export function doubtReason(sorted: EditNote[], i: number, threshold = DOUBT_CONFIDENCE, options: { poly?: boolean } = {}): string | null {
  const n = sorted[i];
  if (!n || n.checked) return null;
  if (n.conf < threshold) return 'confianza baja';
  if (n.end - n.start < SHORT_NOTE && n.conf < threshold * 2.5) return 'muy corta';
  const prev = sorted[i - 1];
  const next = sorted[i + 1];
  const near = (a: EditNote | undefined, gap: number) => !!a && gap < 0.3;
  const leap = (a: EditNote) => Math.abs(a.midi - n.midi) >= 12;
  // En el piano las octavas entre notas vecinas son normales (las dos manos): no es indicio de fallo.
  if (!options.poly && near(prev, prev ? n.start - prev.end : 9) && near(next, next ? next.start - n.end : 9) && leap(prev!) && leap(next!)) return 'salto de octava';
  return null;
}

/** Cuántas notas hay revisadas. */
export function reviewProgress(list: EditNote[]): { checked: number; total: number } {
  return { checked: list.filter((n) => n.checked).length, total: list.length };
}

const SOLFEGE = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
/** Nombre de una nota en español con su octava (midi 69 → «La4»). */
export function solfegeName(midi: number): string {
  const m = Math.round(midi);
  return `${SOLFEGE[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}

const DURATIONS: [number, string][] = [
  [0.25, 'semicorchea'],
  [0.5, 'corchea'],
  [0.75, 'corchea con puntillo'],
  [1, 'negra'],
  [1.5, 'negra con puntillo'],
  [2, 'blanca'],
  [3, 'blanca con puntillo'],
  [4, 'redonda'],
];
/** La figura más parecida a una duración en negras (0,5 → «corchea»). */
export function durationName(beats: number): string {
  if (beats < 0.17) return 'muy corta';
  if (beats > 5) return `${Math.round(beats / 4)} compases`;
  let best = DURATIONS[0]!;
  for (const d of DURATIONS) if (Math.abs(Math.log(d[0] / beats)) < Math.abs(Math.log(best[0] / beats))) best = d;
  return best[1];
}

/** Dónde cae una nota en la canción: compás (desde 1), tiempo dentro del compás (desde 1) y figura. */
export function notePlace(bars: TimedBar[], n: { start: number; end: number }, beatsPerBar = 4): { bar: number; beat: number; beats: number; figure: string } {
  const clock = beatClock(bars, beatsPerBar);
  const b0 = clock(n.start);
  const beats = Math.max(0, clock(n.end) - b0);
  const bar = Math.floor(b0 / beatsPerBar);
  return { bar: bar + 1, beat: Math.round((b0 - bar * beatsPerBar + 1) * 4) / 4, beats, figure: durationName(beats) };
}

/** Segundos que dura una semicorchea en el compás que suena en `t` (para alargar y acortar a pasos musicales). */
export function sixteenthAt(bars: TimedBar[], t: number, beatsPerBar = 4): number {
  if (!bars.length) return 0.125;
  const b = bars.find((x) => t >= x.start && t < x.end) ?? (t < bars[0]!.start ? bars[0]! : bars[bars.length - 1]!);
  return Math.max(0.03, (b.end - b.start) / beatsPerBar / 4);
}
