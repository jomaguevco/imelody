import { useMemo } from 'react';
import {
  type ArrangeTarget,
  type Key,
  type MelodySourceId,
  type TabEvent,
  type TimedNote4,
  MELODY_RANGE,
  MELODY_SOURCE_LABEL,
  accompanimentRhythm,
  bassLine,
  beatNotesToTabEvents,
  chordAccompaniment,
  fitRange,
  notesToBeats,
  pianoArrangement,
  pickMelody,
  tuningById,
} from '@imelody/core';
import { FollowTab } from './FollowTab';
import { LeadSheetView } from './LeadSheetView';
import { PianoFall } from './PianoFall';

export const ARRANGE_LABEL: Record<ArrangeTarget, string> = {
  guitar: 'Guitarra',
  bass: 'Bajo',
  ukelele: 'Ukelele',
  charango: 'Charango',
  violin: 'Violín',
  flute: 'Flauta',
  piano: 'Piano',
};
/** Afinación de la tablatura de cada instrumento (los de viento no tienen). */
const TUNING: Partial<Record<ArrangeTarget, string>> = { guitar: 'guitar', bass: 'bass', ukelele: 'ukulele', charango: 'charango', violin: 'violin' };
const STRUMMED: ArrangeTarget[] = ['guitar', 'ukelele', 'charango'];

export type ArrangeSources = Partial<Record<MelodySourceId | 'bass', TimedNote4[]>>;

/**
 * Partitura y tablatura de un instrumento que no está en la grabación, sacadas de lo que sí suena
 * (ver core/analysis/arrange.ts). Siguen la canción mientras suena, como las demás.
 */
export function ArrangeView({
  target,
  sources,
  bars,
  songKey,
  bpm,
  title,
  position,
  getPosition,
  onSeek,
  why,
  sheetProps,
  playing = false,
  onTogglePlay,
}: {
  playing?: boolean;
  onTogglePlay?: () => void;
  target: ArrangeTarget;
  sources: ArrangeSources;
  bars: { start: number; end: number; bar: string }[];
  songKey: Key | null;
  bpm: number | null;
  title: string;
  position: number;
  getPosition?: () => number;
  onSeek: (t: number) => void;
  /** Por qué es un arreglo (p. ej. «En la grabación no hay guitarra»). */
  why: string;
  sheetProps: (part: string) => { saveKey: string; onOpenScore?: (id: string) => void };
}) {
  const tuningId = TUNING[target];
  const label = ARRANGE_LABEL[target];
  /** La armonía que marca el ritmo: piano y guitarra; si no, lo demás. */
  const harmony = useMemo(() => {
    const h = [...(sources.piano ?? []), ...(sources.guitar ?? [])];
    return h.length ? h : (sources.other ?? []);
  }, [sources]);
  const harmonyFrom = sources.piano?.length ? 'el piano' : sources.guitar?.length ? 'la guitarra' : sources.other?.length ? 'los otros instrumentos' : null;
  const rhythm = useMemo(() => accompanimentRhythm(bars, harmony), [bars, harmony]);
  const melody = useMemo(() => pickMelody(sources), [sources]);
  const melodyNotes = useMemo<TimedNote4[]>(() => {
    if (!melody) return [];
    const [lo, hi] = MELODY_RANGE[target];
    return fitRange(melody.line, lo, hi).map((n) => [n[0], n[1], n[2], 0.8]);
  }, [melody, target]);
  const melodyTab = useMemo<TabEvent[]>(() => (tuningId && melodyNotes.length ? (beatNotesToTabEvents(notesToBeats(melodyNotes, bars, { monophonic: true })) as TabEvent[]) : []), [tuningId, melodyNotes, bars]);
  const chordsTab = useMemo<TabEvent[]>(
    () => (STRUMMED.includes(target) && tuningId ? chordAccompaniment(target as 'guitar' | 'ukelele' | 'charango', bars, rhythm, tuningById(tuningId).strings.length) : []),
    [target, tuningId, bars, rhythm],
  );
  const bass = useMemo(() => (target === 'bass' ? bassLine(bars, { bass: sources.bass, harmony }) : null), [target, bars, sources.bass, harmony]);
  const bassNotes = useMemo<TimedNote4[]>(() => (bass ? bass.line.map((n) => [n[0], n[1], n[2], 0.8]) : []), [bass]);
  const bassTab = useMemo<TabEvent[]>(() => (bassNotes.length ? (beatNotesToTabEvents(notesToBeats(bassNotes, bars, { monophonic: true })) as TabEvent[]) : []), [bassNotes, bars]);
  const piano = useMemo(() => (target === 'piano' ? pianoArrangement(bars, melody?.line ?? null, rhythm) : []), [target, bars, melody, rhythm]);

  const follow = { bars, position, getPosition, onSeek };
  const sheet = { bars, songKey, bpm, title, position, getPosition, onSeek };
  const melodyFrom = melody ? MELODY_SOURCE_LABEL[melody.from] : null;

  return (
    <div className="arrange-view">
      <p className="arrange-why">
        <strong>{why}.</strong>{' '}
        {target === 'bass'
          ? bass?.from === 'bajo'
            ? 'La línea sale de la pista del bajo.'
            : bass?.from === 'armonía'
              ? `La línea del bajo sale de lo más grave de ${harmonyFrom ?? 'la armonía'}.`
              : 'La línea del bajo es la raíz de cada acorde de la canción.'
          : target === 'piano'
            ? `Mano derecha: la melodía (de ${melodyFrom ?? '—'}); izquierda: raíz y quinta de cada acorde${harmonyFrom ? `, con el ritmo de ${harmonyFrom}` : ''}.`
            : <>
                {melodyFrom ? <>La melodía sale de <strong>{melodyFrom}</strong>, llevada a la tesitura del {label.toLowerCase()}. </> : 'No hay una melodía clara que seguir. '}
                {STRUMMED.includes(target) && <>Los acordes van con el ritmo con que los toca {harmonyFrom ?? 'la canción'}.</>}
              </>}
      </p>

      {STRUMMED.includes(target) && chordsTab.length > 0 && (
        <details className="inst-sheet" open>
          <summary>{label}: acompañamiento con los acordes</summary>
          <FollowTab events={chordsTab} tuningId={tuningId!} {...follow} />
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Cada columna es un golpe en el momento en que suena en la canción; en los contratiempos, solo las cuerdas agudas.</p>
        </details>
      )}

      {target === 'bass' && bassNotes.length > 0 && (
        <>
          <details className="inst-sheet" open>
            <summary>Tablatura del bajo</summary>
            <FollowTab events={bassTab} tuningId="bass" {...follow} />
          </details>
          <details className="inst-sheet">
            <summary>Partitura del bajo</summary>
            <LeadSheetView notes={bassNotes} exact clef="F" heading="Bajo (arreglo)" partName="Bajo" {...sheet} {...sheetProps('arr-bass')} />
          </details>
        </>
      )}

      {target === 'piano' && piano.length > 0 && (
        <details className="inst-sheet" open>
          <summary>Tutorial: las notas caen sobre el teclado</summary>
          <PianoFall notes={piano} bars={bars} getPosition={getPosition} playing={playing} onTogglePlay={onTogglePlay} />
        </details>
      )}
      {target === 'piano' && piano.length > 0 && (
        <details className="inst-sheet">
          <summary>Piano: las dos manos</summary>
          <LeadSheetView notes={piano} piano heading="Piano (arreglo)" partName="Piano" {...sheet} {...sheetProps('arr-piano')} />
        </details>
      )}

      {target !== 'bass' && target !== 'piano' && melodyNotes.length > 0 && (
        <>
          {melodyTab.length > 0 && (
            <details className="inst-sheet" open={!STRUMMED.includes(target)}>
              <summary>{label}: la melodía en tablatura</summary>
              <FollowTab events={melodyTab} tuningId={tuningId!} {...follow} />
            </details>
          )}
          <details className="inst-sheet" open={!tuningId}>
            <summary>{label}: la melodía en partitura</summary>
            <LeadSheetView notes={melodyNotes} exact heading={`${label} (melodía)`} partName={label} {...sheet} {...sheetProps(`arr-${target}`)} />
          </details>
        </>
      )}
    </div>
  );
}
