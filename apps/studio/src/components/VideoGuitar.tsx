import { PASSAGE_LABEL, guitarTabEvents, simplifyChord, type GuitarHit, type GuitarPassage, type PassageKind } from '@imelody/core';
import type { TabEvent } from '@imelody/core';

const ICON: Record<PassageKind, string> = { acordes: '▤', arpegio: '⋰', notas: '♪', silencio: '·' };

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Lo que hace la guitarra del vídeo, por tramos (rasgueo, arpegio, solo o riff, silencio), y su
 * tablatura: entera o de un tramo.
 */
export function VideoGuitar({
  guitar,
  bars,
  position,
  onSeek,
  onOpenTab,
  scale,
  aiWorking = false,
  heading,
  onLoop,
}: {
  guitar: { hits: GuitarHit[]; barKinds: PassageKind[]; passages: GuitarPassage[]; source?: 'ia' | 'espectro'; lead?: boolean } | null;
  bars: { start: number; end: number; bar: string }[];
  position: number;
  onSeek: (t: number) => void;
  onOpenTab?: (title: string, events: TabEvent[]) => void;
  /** Notas de la tonalidad: corrigen las notas leídas a un semitono. */
  scale?: number[];
  /** La red neuronal está transcribiendo la guitarra (tarda unos segundos). */
  aiWorking?: boolean;
  /** «Guitarra principal» o «Guitarra solista» cuando hay dos. */
  heading?: string;
  /** Repetir un tramo (en bucle, a la velocidad elegida). */
  onLoop?: (start: number, end: number, label: string) => void;
}) {
  if (!guitar) {
    return (
      <div className="video-guitar">
        <h3 style={{ margin: 0 }}>La guitarra del vídeo</h3>
        <p className="muted" style={{ margin: '6px 0 0' }}>En este vídeo no se oye una guitarra clara, así que no hay tablatura que sacar. Los acordes de arriba sí sirven para acompañar.</p>
      </div>
    );
  }
  const playing = guitar.passages.filter((p) => p.kind !== 'silencio');
  const counts = playing.reduce<Record<string, number>>((m, p) => ((m[p.kind] = (m[p.kind] ?? 0) + (p.toBar - p.fromBar)), m), {});
  const chordsOf = (p: GuitarPassage) => [...new Set(bars.slice(p.fromBar, p.toBar).flatMap((b) => b.bar.split(' ').map(simplifyChord)))].slice(0, 6).join(' ');
  const openPassage = (p: GuitarPassage | null) => {
    if (!onOpenTab) return;
    const range = p ? { fromBar: p.fromBar, toBar: p.toBar } : undefined;
    const events = // Con la red neuronal las notas ya son buenas: corregirlas a la tonalidad quitaría cromatismos reales.
    guitarTabEvents(guitar.hits, bars, guitar.barKinds, 4, range, { scale: guitar.source === 'ia' ? undefined : scale, lead: guitar.lead }) as TabEvent[];
    const who = heading ?? 'Guitarra';
    onOpenTab(p ? `${who} · ${PASSAGE_LABEL[p.kind]} · ${fmt(p.start)}–${fmt(p.end)}` : `${who} completa`, events);
  };

  return (
    <div className="video-guitar">
      <div className="row" style={{ alignItems: 'baseline' }}>
        <h4 style={{ margin: 0 }}>{heading ?? 'La guitarra'}: qué hace y su tablatura</h4>
        <div className="spacer" />
        {onOpenTab && <button className="btn small" onClick={() => openPassage(null)} disabled={!playing.length}>Tablatura completa</button>}
      </div>
      <p className="muted" style={{ margin: '4px 0 8px', fontSize: 13 }}>
        La guitarra no siempre hace lo mismo: donde rasguea se escribe la forma del acorde que suena; donde puntea o hace
        un solo, sus notas.{' '}
        {counts.acordes ? `${counts.acordes} compases de rasgueo` : ''}
        {counts.arpegio ? ` · ${counts.arpegio} de arpegio` : ''}
        {counts.notas ? ` · ${counts.notas} de notas sueltas` : ''}.
      </p>
      <div className="video-guitar-list">
        {guitar.passages.map((p, i) => {
          const now = position >= p.start && position < p.end;
          return (
            <div key={i} className={`video-guitar-row kind-${p.kind} ${now ? 'now' : ''}`}>
              <span className="video-guitar-icon" aria-hidden>{ICON[p.kind]}</span>
              <button className="video-guitar-time" onClick={() => onSeek(p.start)} title="Ir a este momento">{fmt(p.start)}–{fmt(p.end)}</button>
              <span className="video-guitar-kind">{PASSAGE_LABEL[p.kind]}</span>
              <span className="muted video-guitar-chords">{p.kind === 'silencio' ? '' : chordsOf(p)}</span>
              <div className="spacer" />
              {p.kind !== 'silencio' && onLoop && <button className="btn ghost small" onClick={() => onLoop(p.start, p.end, PASSAGE_LABEL[p.kind].split(' (')[0]!)} title="Repetir este tramo">Repetir</button>}
              {p.kind !== 'silencio' && onOpenTab && <button className="btn ghost small" onClick={() => openPassage(p)}>Tablatura</button>}
            </div>
          );
        })}
      </div>
      <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
        {aiWorking
          ? 'Transcribiendo la guitarra nota a nota con la red neuronal (Basic Pitch)… la tablatura se afinará en unos segundos.'
          : guitar.source === 'ia'
            ? '✓ Notas transcritas con red neuronal (Basic Pitch) sobre la pista de guitarra separada. Los rasgueos usan la forma del acorde. Compruébala escuchando la guitarra sola («S»).'
            : 'Notas sacadas del espectro de la pista de guitarra: los rasgueos son fiables; en solos y punteos alguna nota puede salir corrida.'}
      </p>
    </div>
  );
}
