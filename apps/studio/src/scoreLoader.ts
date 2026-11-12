/** Abre una partitura de la biblioteca: une páginas, repara lo leído de PDF y la desglosa. */
import { type Score, type ScoreBreakdown, type TabEvent, analyzeScore, mergeMusicXml, parseMusicXml, prepareForDisplay, repairOmrPages } from '@imelody/core';
import { desktop, type ScoreMeta } from './desktop';

/** Instrumentos de un solo pentagrama en clave de sol: una clave de fa leída ahí es un error. */
export const TREBLE_HINT = /viol[ií]n(?!ch)|vln|flaut|flute|ukel|ukul|charango|oboe|clarinet|sax|trompet|trumpet|soprano/i;

export interface LoadedScore {
  xml: string;
  score: Score;
  breakdown: ScoreBreakdown;
}

export async function loadLibraryScore(meta: ScoreMeta): Promise<LoadedScore> {
  const bridge = desktop()?.scores;
  if (!bridge) throw new Error('Necesita la app de escritorio.');
  const pages = await bridge.read(meta.id);
  if (!pages.length) throw new Error('La partitura no tiene páginas leídas.');
  const read = meta.kind === 'musicxml' ? pages : repairOmrPages(pages, { treble: TREBLE_HINT.test(`${meta.title} ${meta.source}`) });
  const merged = read.length > 1 ? mergeMusicXml(read) : read[0]!;
  const score = parseMusicXml(merged);
  if (!score.title) score.title = meta.title;
  const breakdown = analyzeScore(score);
  const [beats, beatType] = breakdown.timeSignature.split('/').map(Number);
  const xml = prepareForDisplay(merged, score.title, score.meterCorrected && beats && beatType ? { beats, beatType } : null);
  return { xml, score, breakdown };
}

/** Lo que suena en una parte (o un pentagrama), agrupado por momentos: para la tablatura. */
export function scoreEvents(score: Score, part: number, staves?: number[]): TabEvent[] {
  const notes = score.parts[part]?.notes ?? [];
  const byStart = new Map<number, TabEvent>();
  for (const n of notes) {
    if (n.tieStop || n.grace || (staves?.length && !staves.includes(n.staff))) continue;
    const key = Math.round(n.start * 1000) / 1000;
    const e = byStart.get(key) ?? { start: key, duration: n.duration, midis: [] };
    e.midis.push(n.midi);
    e.duration = Math.min(e.duration, n.duration || e.duration);
    byStart.set(key, e);
  }
  return [...byStart.values()].sort((a, b) => a.start - b.start);
}
