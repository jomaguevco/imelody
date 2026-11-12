/**
 * Tablaturas de ejercicio generadas a partir de la teoría (escalas, arpegios, patrones de
 * fingerstyle con las formas de acorde de siempre, líneas de bajo): correctas por construcción.
 */
import { chroma } from '../theory/note.js';
import { parseChordSymbol } from '../theory/chord.js';
import { libraryFrets } from '../theory/chord-shapes.js';
import { type TabColumn, type TabEvent, type Tuning, fingerTab, tuningById } from './tab.js';

export interface TabExercise {
  id: string;
  title: string;
  category: 'Escalas' | 'Arpegios' | 'Fingerstyle' | 'Bajo' | 'Técnica';
  instrument: Tuning['instrument'];
  tuningId: string;
  tempo: number;
  beats: number;
  /** Notas en orden (se digitan solas al cambiar de afinación o de cejilla). */
  events: TabEvent[];
  /** Digitación exacta pensada para la afinación indicada (formas de acorde reales). */
  fixed?: TabColumn[];
  tip: string;
}

const MAJOR = [2, 2, 1, 2, 2, 2, 1];
const NATURAL_MINOR = [2, 1, 2, 2, 1, 2, 2];
const MINOR_PENTA = [3, 2, 2, 3, 2];
const MAJOR_PENTA = [2, 2, 3, 2, 3];
const BLUES = [3, 2, 1, 1, 3, 2];

/** Escala subiendo y bajando, en corcheas. */
function scale(start: number, steps: number[], octaves: number, noteBeats = 0.5): TabEvent[] {
  const up = [start];
  for (let o = 0; o < octaves; o++) for (const s of steps) up.push(up[up.length - 1]! + s);
  const notes = [...up, ...up.slice(0, -1).reverse()];
  return notes.map((m, i) => ({ start: i * noteBeats, duration: noteBeats, midis: [m] }));
}

/** Posiciones de una forma de guitarra (de grave a aguda, solo las cuerdas que suenan). */
function guitarShape(symbol: string): { string: number; fret: number; midi: number }[] {
  const c = parseChordSymbol(symbol);
  if (!c) return [];
  const frets = libraryFrets('guitar', chroma(c.root), c.type) ?? [];
  const open = tuningById('guitar').strings;
  return frets.flatMap((f, s) => (f === null || f === undefined ? [] : [{ string: s, fret: f, midi: open[s]! + f }]));
}

/**
 * Patrón de dedos sobre una progresión: `pattern` indica, para cada corchea, qué cuerda del
 * acorde suena (0 = la más grave que suene, -1 = la más aguda, 'b2' = bajo alterno).
 */
function fingerstyle(chords: string[], pattern: (number | 'alt')[], beatsPerChord = 4): { events: TabEvent[]; fixed: TabColumn[] } {
  const fixed: TabColumn[] = [];
  const step = (beatsPerChord / pattern.length);
  chords.forEach((symbol, ci) => {
    const shape = guitarShape(symbol);
    if (!shape.length) return;
    const bass = shape[0]!;
    // Bajo alterno: la siguiente cuerda grave del acorde.
    const alt = shape[1] ?? bass;
    pattern.forEach((p, k) => {
      const pos = p === 'alt' ? alt : p < 0 ? shape[shape.length + p] ?? shape[shape.length - 1]! : shape[Math.min(p, shape.length - 1)]!;
      const start = ci * beatsPerChord + k * step;
      fixed.push({ start, duration: step, midis: [pos.midi], positions: [{ ...pos }], missing: [] });
    });
  });
  return { events: fixed.map(({ start, duration, midis }) => ({ start, duration, midis })), fixed };
}

/** Línea de bajo: un patrón de intervalos sobre la fundamental de cada acorde. */
function bassLine(chords: string[], pattern: number[], low = 28): TabEvent[] {
  const out: TabEvent[] = [];
  chords.forEach((symbol, ci) => {
    const c = parseChordSymbol(symbol);
    if (!c) return;
    let root = low + ((chroma(c.root) - (low % 12) + 12) % 12);
    if (root > low + 7) root -= 12;
    if (root < low) root += 12;
    const beat = 4 / pattern.length;
    pattern.forEach((iv, k) => out.push({ start: ci * 4 + k * beat, duration: beat, midis: [root + iv] }));
  });
  return out;
}

let cache: TabExercise[] | null = null;

export function tabExercises(): TabExercise[] {
  if (cache) return cache;
  const ex: TabExercise[] = [];
  const add = (e: Omit<TabExercise, 'fixed'> & { fixed?: TabColumn[] }) => ex.push(e);

  /* --- Guitarra: escalas --- */
  add({ id: 'g-c-major', title: 'Escala de Do mayor (dos octavas)', category: 'Escalas', instrument: 'guitar', tuningId: 'guitar', tempo: 80, beats: 4, events: scale(48, MAJOR, 2), tip: 'Primera posición: casi todo entre los trastes 0 y 3, un dedo por traste.' });
  add({ id: 'g-g-major', title: 'Escala de Sol mayor (dos octavas)', category: 'Escalas', instrument: 'guitar', tuningId: 'guitar', tempo: 80, beats: 4, events: scale(43, MAJOR, 2), tip: 'Empieza en la 6.ª cuerda, traste 3. Toda la escala sin mover la mano.' });
  add({ id: 'g-a-minor', title: 'Escala de La menor natural', category: 'Escalas', instrument: 'guitar', tuningId: 'guitar', tempo: 80, beats: 4, events: scale(45, NATURAL_MINOR, 2), tip: 'La relativa menor de Do: las mismas notas empezando en La.' });
  add({ id: 'g-a-penta', title: 'Pentatónica menor de La (posición 1)', category: 'Escalas', instrument: 'guitar', tuningId: 'guitar', tempo: 90, beats: 4, events: scale(45, MINOR_PENTA, 2), tip: 'La escala del rock y del blues: dos notas por cuerda desde el traste 5.' });
  add({ id: 'g-e-penta', title: 'Pentatónica menor de Mi (cuerdas al aire)', category: 'Escalas', instrument: 'guitar', tuningId: 'guitar', tempo: 90, beats: 4, events: scale(40, MINOR_PENTA, 2), tip: 'En primera posición, con cuerdas al aire: suena enseguida.' });
  add({ id: 'g-g-penta-major', title: 'Pentatónica mayor de Sol', category: 'Escalas', instrument: 'guitar', tuningId: 'guitar', tempo: 90, beats: 4, events: scale(43, MAJOR_PENTA, 2), tip: 'Alegre y country: la mayor sin las notas que chocan.' });
  add({ id: 'g-a-blues', title: 'Escala de blues de La', category: 'Escalas', instrument: 'guitar', tuningId: 'guitar', tempo: 80, beats: 4, events: scale(45, BLUES, 2), tip: 'La pentatónica menor con la "nota blue" (la quinta disminuida).' });
  add({ id: 'g-e-major', title: 'Escala de Mi mayor (dos octavas)', category: 'Escalas', instrument: 'guitar', tuningId: 'guitar', tempo: 80, beats: 4, events: scale(40, MAJOR, 2), tip: 'Desde la cuerda más grave al aire.' });

  /* --- Guitarra: técnica --- */
  const spider: TabEvent[] = [];
  const open = tuningById('guitar').strings;
  open.forEach((o, s) => [1, 2, 3, 4].forEach((f, k) => spider.push({ start: (s * 4 + k) * 0.5, duration: 0.5, midis: [o + f] })));
  const spiderFixed: TabColumn[] = spider.map((e, i) => ({ ...e, positions: [{ string: Math.floor(i / 4), fret: (i % 4) + 1, midi: e.midis[0]! }], missing: [] }));
  add({ id: 'g-spider', title: 'La araña: trastes 1-2-3-4 en cada cuerda', category: 'Técnica', instrument: 'guitar', tuningId: 'guitar', tempo: 70, beats: 4, events: spider, fixed: spiderFixed, tip: 'Un dedo por traste y sin levantar los demás: calentamiento y fuerza.' });

  /* --- Guitarra: arpegios y fingerstyle con las formas de siempre --- */
  const prog = ['C', 'Am', 'F', 'G'];
  const pima = fingerstyle(prog, [0, 2, 3, -1, 3, 2, 3, -1]);
  add({ id: 'g-arp-pop', title: 'Arpegio p-i-m-a: C – Am – F – G', category: 'Arpegios', instrument: 'guitar', tuningId: 'guitar', tempo: 80, beats: 4, ...pima, tip: 'Pulgar en el bajo, índice, medio y anular en las tres agudas.' });
  const travis = fingerstyle(['C', 'G', 'Am', 'Em'], [0, -1, 'alt', -2, 0, -1, 'alt', -2]);
  add({ id: 'g-travis', title: 'Fingerstyle estilo Travis: C – G – Am – Em', category: 'Fingerstyle', instrument: 'guitar', tuningId: 'guitar', tempo: 90, beats: 4, ...travis, tip: 'El pulgar alterna dos bajos sin parar; los dedos tocan entre medias.' });
  const ballad = fingerstyle(['G', 'Em', 'C', 'D'], [0, 2, 3, 4, 3, 2, 3, 4]);
  add({ id: 'g-ballad', title: 'Arpegio de balada: G – Em – C – D', category: 'Fingerstyle', instrument: 'guitar', tuningId: 'guitar', tempo: 70, beats: 4, ...ballad, tip: 'El acompañamiento clásico de baladas: bajo y subida por las cuerdas.' });
  const andaluza = fingerstyle(['Am', 'G', 'F', 'E'], [0, 3, 4, -1, 4, 3]);
  add({ id: 'g-andaluza', title: 'Arpegio de la cadencia andaluza: Am – G – F – E', category: 'Fingerstyle', instrument: 'guitar', tuningId: 'guitar', tempo: 90, beats: 3, ...andaluza, tip: 'En 3/4: el sonido flamenco y latino.' });
  const minorArp = fingerstyle(['Am', 'Dm', 'E', 'Am'], [0, 2, 3, -1, 3, 2]);
  add({ id: 'g-minor-arp', title: 'Arpegio en La menor: Am – Dm – E – Am', category: 'Arpegios', instrument: 'guitar', tuningId: 'guitar', tempo: 80, beats: 3, ...minorArp, tip: 'Tónica, subdominante y dominante en menor, en compás de 3.' });

  /* --- Bajo --- */
  add({ id: 'b-root-fifth', title: 'Fundamental y quinta: C – G – Am – F', category: 'Bajo', instrument: 'bass', tuningId: 'bass', tempo: 90, beats: 4, events: bassLine(['C', 'G', 'Am', 'F'], [0, 7, 12, 7]), tip: 'La base de casi todo el pop: fundamental, quinta y octava.' });
  add({ id: 'b-walking-blues', title: 'Walking bass: blues en La', category: 'Bajo', instrument: 'bass', tuningId: 'bass', tempo: 100, beats: 4, events: bassLine(['A', 'A', 'A', 'A', 'D', 'D', 'A', 'A', 'E', 'D', 'A', 'E'], [0, 4, 7, 9], 33), tip: 'Fundamental, tercera, quinta y sexta: el bajo que camina del blues y el rock and roll.' });
  add({ id: 'b-octaves', title: 'Octavas de disco: Am – F – C – G', category: 'Bajo', instrument: 'bass', tuningId: 'bass', tempo: 110, beats: 4, events: bassLine(['Am', 'F', 'C', 'G'], [0, 12, 0, 12, 0, 12, 0, 12]), tip: 'Saltos de octava en corcheas: el bajo del disco y del funk.' });
  add({ id: 'b-e-major', title: 'Escala de Mi mayor en el bajo', category: 'Escalas', instrument: 'bass', tuningId: 'bass', tempo: 80, beats: 4, events: scale(28, MAJOR, 1, 1), tip: 'Desde la 4.ª cuerda al aire, en negras.' });
  add({ id: 'b-a-penta', title: 'Pentatónica menor de La en el bajo', category: 'Escalas', instrument: 'bass', tuningId: 'bass', tempo: 80, beats: 4, events: scale(33, MINOR_PENTA, 1, 1), tip: 'Las cinco notas que siempre quedan bien en un rock en La.' });

  /* --- Ukelele --- */
  add({ id: 'u-c-major', title: 'Escala de Do mayor en ukelele', category: 'Escalas', instrument: 'ukulele', tuningId: 'ukulele', tempo: 80, beats: 4, events: scale(60, MAJOR, 1), tip: 'Desde la 3.ª cuerda (Do) al aire.' });
  add({ id: 'u-a-penta', title: 'Pentatónica menor de La en ukelele', category: 'Escalas', instrument: 'ukulele', tuningId: 'ukulele', tempo: 90, beats: 4, events: scale(69, MINOR_PENTA, 1), tip: 'Para tus primeros solos en ukelele.' });
  add({ id: 'u-arp', title: 'Arpegio de ukelele: C – G – Am – F', category: 'Arpegios', instrument: 'ukulele', tuningId: 'ukulele', tempo: 80, beats: 4, events: ['C', 'G', 'Am', 'F'].flatMap((s, ci) => {
    const c = parseChordSymbol(s)!;
    const frets = libraryFrets('ukelele', chroma(c.root), c.type) ?? [0, 0, 0, 3];
    const uke = tuningById('ukulele').strings;
    const order = [1, 2, 3, 0, 3, 2, 1, 0];
    return order.map((st, k) => ({ start: ci * 4 + k * 0.5, duration: 0.5, midis: [uke[st]! + (frets[st] ?? 0)] }));
  }), tip: 'Cuerdas 3-2-1-4 arriba y abajo: el sonido hawaiano.' });

  /* --- Charango --- */
  add({ id: 'ch-c-major', title: 'Escala de Do mayor en charango', category: 'Escalas', instrument: 'charango', tuningId: 'charango', tempo: 80, beats: 4, events: scale(72, MAJOR, 1), tip: 'Desde la 4.ª orden (Do) al aire.' });
  add({ id: 'ch-a-minor', title: 'Escala de La menor en charango', category: 'Escalas', instrument: 'charango', tuningId: 'charango', tempo: 80, beats: 4, events: scale(69, NATURAL_MINOR, 1), tip: 'El modo de muchos huaynos y canciones andinas.' });

  /* --- Violín --- */
  add({ id: 'v-g-major', title: 'Escala de Sol mayor (dos octavas)', category: 'Escalas', instrument: 'violin', tuningId: 'violin', tempo: 70, beats: 4, events: scale(55, MAJOR, 2, 1), tip: 'Primera escala del violín: desde la cuerda Sol al aire.' });
  add({ id: 'v-d-major', title: 'Escala de Re mayor (dos octavas)', category: 'Escalas', instrument: 'violin', tuningId: 'violin', tempo: 70, beats: 4, events: scale(62, MAJOR, 2, 1), tip: 'Desde la cuerda Re al aire; la segunda octava pide 3.ª posición o la cuerda Mi.' });
  add({ id: 'v-a-major', title: 'Escala de La mayor (una octava)', category: 'Escalas', instrument: 'violin', tuningId: 'violin', tempo: 70, beats: 4, events: scale(69, MAJOR, 1, 1), tip: 'Desde la cuerda La: dedos 1, 2 alto y 3.' });
  add({ id: 'v-a-minor', title: 'Escala de La menor melódica (una octava)', category: 'Escalas', instrument: 'violin', tuningId: 'violin', tempo: 70, beats: 4, events: scale(69, [2, 1, 2, 2, 2, 2, 1], 1, 1), tip: 'Sube con Fa# y Sol#; en la versión clásica baja como la natural.' });

  // Las que no traen digitación fija: se comprueba que se pueden digitar.
  for (const e of ex) if (!e.fixed) fingerTab(e.events, tuningById(e.tuningId));
  cache = ex;
  return ex;
}
