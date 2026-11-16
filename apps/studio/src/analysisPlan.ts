/**
 * Qué se analiza de un vídeo (15-nov: «cuando coloque un vídeo me dé opciones completas para analizar, para que no
 * pierda el tiempo analizando cosas que no quiero»). Se elige al añadirlo y se guarda en meta.json (`plan`); todo lo
 * que la app hace sola con el vídeo (al procesarlo, al prepararlo detrás y al abrirlo) mira este plan. Después se
 * pueden añadir cosas desde el vídeo abierto («Analizar más cosas»).
 *
 * Siempre se descarga y se separa en pistas (sin eso no hay nada que escuchar por separado ni karaoke), y los acordes,
 * la tonalidad, el tempo y los compases van con todo lo demás: son rápidos y las partituras y tablaturas los necesitan.
 * La misma lógica está en apps/desktop/media.cjs (planOf/needsNotes): si cambia aquí, cambiar allí.
 */
export type PartId = 'guitar' | 'bass' | 'piano' | 'drums' | 'ukulele' | 'violin' | 'vocals' | 'other';

export interface AnalysisPlan {
  /** Acordes, tonalidad, tempo y compases. */
  chords: boolean;
  /** Letra oficial y la transcrita de la voz (Whisper), con los acordes encima. */
  lyrics: boolean;
  /** Cantar con la bola: la melodía de la voz nota a nota (y la letra). */
  karaoke: boolean;
  /** Partituras y tablaturas de estos instrumentos. */
  parts: PartId[];
  /** Leer la tablatura que sale escrita en la imagen del vídeo (covers con TAB en pantalla). */
  videoTab: boolean;
}

export const PARTS: { id: PartId; label: string; hint: string; cost: number }[] = [
  { id: 'guitar', label: 'Guitarra', hint: 'Tablatura y partitura (solista y acompañamiento)', cost: 2 },
  { id: 'bass', label: 'Bajo', hint: 'Tablatura del bajo', cost: 1 },
  { id: 'piano', label: 'Piano / teclado', hint: 'Partitura a dos manos', cost: 2 },
  { id: 'drums', label: 'Batería', hint: 'El ritmo de cada compás', cost: 0 },
  { id: 'ukulele', label: 'Ukelele', hint: 'Si suena un ukelele (se escucha en la mezcla)', cost: 1 },
  { id: 'violin', label: 'Violín', hint: 'Si suena un violín', cost: 1 },
  { id: 'vocals', label: 'Voz (partitura)', hint: 'La melodía que se canta, en notas', cost: 1 },
  { id: 'other', label: 'Otros instrumentos', hint: 'Vientos, cuerdas, sintetizadores…', cost: 1 },
];

export const EMPTY_PLAN: AnalysisPlan = { chords: false, lyrics: false, karaoke: false, parts: [], videoTab: false };
/** Lo de siempre: los vídeos de antes (sin plan) y los que añade Dyli se analizan enteros. */
export const FULL_PLAN: AnalysisPlan = { chords: true, lyrics: true, karaoke: true, parts: PARTS.map((p) => p.id), videoTab: true };

export const PRESETS: { id: string; label: string; plan: AnalysisPlan }[] = [
  { id: 'chords', label: 'Solo acordes', plan: { ...EMPTY_PLAN, chords: true } },
  { id: 'sing', label: 'Para cantar', plan: { ...EMPTY_PLAN, chords: true, lyrics: true, karaoke: true } },
  { id: 'play', label: 'Para tocar', plan: { ...EMPTY_PLAN, chords: true, parts: ['guitar', 'bass', 'piano', 'drums'] } },
  { id: 'all', label: 'Todo', plan: FULL_PLAN },
];

export const planOf = (m: { plan?: AnalysisPlan | null }): AnalysisPlan => m.plan ?? FULL_PLAN;
/** ¿Lo eligió el usuario (o es un vídeo de antes, que se analiza entero)? */
export const explicitPlan = (m: { plan?: AnalysisPlan | null }) => !!m.plan;

/** Lo que de verdad se hace, con lo que arrastra cada opción (el karaoke lleva la letra; todo lleva los acordes). */
export function normalizePlan(p: AnalysisPlan): AnalysisPlan {
  const karaoke = p.karaoke;
  const lyrics = p.lyrics || karaoke;
  const parts = PARTS.map((x) => x.id).filter((id) => p.parts.includes(id));
  const chords = p.chords || lyrics || karaoke || parts.length > 0 || p.videoTab;
  return { chords, lyrics, karaoke, parts, videoTab: p.videoTab };
}

export const planHasAny = (p: AnalysisPlan) => normalizePlan(p).chords;

export const hasPart = (p: AnalysisPlan, id: PartId) => p.parts.includes(id);
/** ¿Hacen falta las notas de esta pista? La voz, para su partitura o para el karaoke. */
export function needsNotes(p: AnalysisPlan, stem: PartId): boolean {
  if (stem === 'vocals') return p.karaoke || p.parts.includes('vocals');
  return p.parts.includes(stem);
}
export const needsLyrics = (p: AnalysisPlan) => p.lyrics || p.karaoke;
/** El reconocedor de instrumentos (violín, ukelele…) solo si se pidió alguna partitura. */
export const needsInstruments = (p: AnalysisPlan) => p.parts.length > 0 || p.videoTab;

/** Une dos planes (lo que ya había y lo que se añade). */
export function mergePlans(a: AnalysisPlan, b: AnalysisPlan): AnalysisPlan {
  return normalizePlan({
    chords: a.chords || b.chords,
    lyrics: a.lyrics || b.lyrics,
    karaoke: a.karaoke || b.karaoke,
    parts: [...new Set([...a.parts, ...b.parts])],
    videoTab: a.videoTab || b.videoTab,
  });
}

/** Lo que añade `b` sobre `a` (vacío si nada). */
export function planAdds(a: AnalysisPlan, b: AnalysisPlan): boolean {
  const n = normalizePlan(b);
  return (n.chords && !a.chords) || (n.lyrics && !a.lyrics) || (n.karaoke && !a.karaoke) || (n.videoTab && !a.videoTab) || n.parts.some((x) => !a.parts.includes(x));
}

/** Rápido, medio o lento, según lo que se pidió (la separación en pistas cuenta siempre). */
export function planSpeed(p: AnalysisPlan): { label: string; level: 0 | 1 | 2 } {
  const n = normalizePlan(p);
  let cost = 2; // descargar y separar en pistas
  if (n.lyrics) cost += 2;
  if (n.karaoke || n.parts.includes('vocals')) cost += 1;
  for (const part of PARTS) if (n.parts.includes(part.id) && part.id !== 'vocals') cost += part.cost;
  if (n.parts.length) cost += 1; // el reconocedor de instrumentos
  if (n.videoTab) cost += 3;
  if (cost <= 3) return { label: 'Rápido', level: 0 };
  if (cost <= 8) return { label: 'Medio', level: 1 };
  return { label: 'Lento', level: 2 };
}
