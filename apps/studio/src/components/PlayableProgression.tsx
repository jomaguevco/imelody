import { SectionCard } from './SectionCard';
import { useMemo, useState } from 'react';
import { type Chord, parseChordSymbol, playableSong, simplifyBar, suggestCapo, timedBars, transposeSymbol } from '@imelody/core';
import { type DiagramKind, InstrumentChord } from './InstrumentChord';

interface Segment {
  start: number;
  end: number;
  symbol: string;
}

/**
 * La canción de un vídeo convertida en algo que se puede tocar: la progresión que se repite,
 * las partes de la canción, los diagramas de cada acorde y la cejilla para la guitarra.
 */
export function PlayableProgression({
  segments,
  bars: givenBars,
  bpm,
  position,
  kind,
  onSeek,
  onSend,
  onOpenExplore,
  simple,
  onSimple,
  useCapo,
  onUseCapo,
}: {
  segments: Segment[];
  /** Compases ya alineados por el análisis (si los hay, mejor que deducirlos del tempo). */
  bars?: { start: number; end: number; bar: string }[];
  bpm: number | null;
  position: number;
  kind: Exclude<DiagramKind, null>;
  onSeek: (t: number) => void;
  onSend: (chords: Chord[], title: string) => void;
  onOpenExplore?: () => void;
  /** Acordes sencillos y cejilla: los decide quien lo muestra, para que el acorde junto al vídeo sea el mismo. */
  simple: boolean;
  onSimple: (v: boolean) => void;
  useCapo: boolean;
  onUseCapo: (v: boolean) => void;
}) {
  const setSimple = onSimple;
  const setUseCapo = onUseCapo;
  const [copied, setCopied] = useState(false);

  const song = useMemo(() => {
    // Acordes sencillos: tríadas, y compases iguales seguidos de la misma forma (se lee y se toca mejor).
    const timed = (givenBars?.length ? givenBars : timedBars(segments, bpm ?? 100, 4)).map((b) => (simple ? { ...b, bar: simplifyBar(b.bar) } : b));
    const bars = timed.map((b) => b.bar);
    const playable = playableSong(bars);
    // Momento en que empieza cada parte (cada parte cubre `repeat` frases).
    const starts: number[] = [];
    let phraseIdx = 0;
    for (const s of playable.sections) {
      starts.push(timed[phraseIdx * playable.phrase]?.start ?? 0);
      phraseIdx += s.repeat ?? 1;
    }
    // Primer momento en que suena cada progresión, y en qué compases suena.
    const loopInfo = playable.loops.map((loop) => {
      const n = loop.bars.length;
      let start: number | null = null;
      const at = new Set<number>();
      for (let i = 0; i + n <= bars.length; i++) {
        if (bars.slice(i, i + n).join('|') === loop.bars.join('|')) {
          if (start === null) start = timed[i]!.start;
          for (let x = i; x < i + n; x++) at.add(x);
        }
      }
      return { start, at };
    });
    return { timed, bars, ...playable, starts, loopInfo, capo: suggestCapo(bars.flatMap((b) => b.split(' '))) };
  }, [segments, givenBars, bpm, simple]);

  if (!song.bars.length) return null;

  const guitarLike = kind === 'guitar';
  const capo = guitarLike && useCapo && song.capo.capo > 0 ? song.capo.capo : 0;
  const shape = (sym: string) => (capo ? transposeSymbol(sym, -capo).replace(/\/.*$/, '') : sym);
  const showBar = (bar: string) => bar.split(' ').map(shape).join(' ');

  const barIdx = song.timed.findIndex((b) => position >= b.start && position < b.end);
  const currentBar = barIdx >= 0 ? song.timed[barIdx]!.bar : null;
  const currentChords = new Set(currentBar?.split(' ') ?? []);
  const phraseNow = barIdx >= 0 ? Math.floor(barIdx / song.phrase) : -1;
  let sectionNow = -1;
  {
    let p = 0;
    song.sections.forEach((s, i) => {
      const r = s.repeat ?? 1;
      if (phraseNow >= p && phraseNow < p + r) sectionNow = i;
      p += r;
    });
  }

  const mainBars = song.main?.bars ?? song.bars.slice(0, 4);
  const mainChords = [...new Set(song.loops.flatMap((l) => l.bars).concat(mainBars).flatMap((b) => b.split(' ')))];
  const diagramChords = [...new Set([...mainChords, ...song.chords])].slice(0, 10);

  const toChords = (syms: string[]) => syms.map((s) => parseChordSymbol(shape(s))).filter((c): c is Chord => !!c);

  const asText = () => {
    const lines = [capo ? `Cejilla en el traste ${capo} (formas)` : 'Sin cejilla', ''];
    song.loops.forEach((l, i) => lines.push(`Progresión ${i + 1} (×${l.count}): | ${l.bars.map(showBar).join(' | ')} |`));
    lines.push('');
    for (const s of song.sections) lines.push(`${s.name}${(s.repeat ?? 1) > 1 ? ` ×${s.repeat}` : ''}: | ${s.bars.map(showBar).join(' | ')} |`);
    return lines.join('\n');
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(asText());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* sin portapapeles */
    }
  };

  return (
    <SectionCard
      id="playable"
      title="Progresión para tocarla"
      actions={
        <>
        <div className="row" style={{ gap: 4 }}>
          <button className={`btn small ${simple ? '' : 'ghost'}`} onClick={() => setSimple(true)} title="Tríadas: Dm7 → Dm, Bb5 → Bb">Acordes sencillos</button>
          <button className={`btn small ${simple ? 'ghost' : ''}`} onClick={() => setSimple(false)}>Tal cual se detectaron</button>
        </div>
        {guitarLike && song.capo.capo > 0 && (
          <div className="row" style={{ gap: 4 }}>
            <button className={`btn small ${useCapo ? '' : 'ghost'}`} onClick={() => setUseCapo(true)}>Con cejilla en el {song.capo.capo}</button>
            <button className={`btn small ${useCapo ? 'ghost' : ''}`} onClick={() => setUseCapo(false)}>Acordes reales</button>
          </div>
        )}
              </>
      }
    >
    <div className="play-prog">
      {capo > 0 && (
        <p className="muted" style={{ margin: '4px 0 0' }}>
          Pon la cejilla en el <strong>traste {capo}</strong> y toca estas formas fáciles; sonará igual que la canción
          (suenan {mainChords.join(', ')}).
        </p>
      )}

      {song.loops.length > 0 && (
        <h4 className="play-prog-h">
          {song.loops.length > 1 ? 'Las progresiones de la canción' : 'Progresión principal'}
          <span className="muted"> · cada una es una parte (estrofa, estribillo, puente…); la primera es la que más se repite</span>
        </h4>
      )}
      {song.loops.map((loop, li) => {
        const info = song.loopInfo[li]!;
        const playingHere = barIdx >= 0 && info.at.has(barIdx);
        return (
          <div key={li} className={`play-prog-loop ${playingHere ? 'now' : ''}`}>
            <span className="play-prog-loop-name">{li === 0 ? 'Principal' : `Parte ${li + 1}`}<small className="muted"> ×{loop.count}</small></span>
            <div className={`play-prog-bars ${li === 0 ? 'big' : ''}`}>
              {loop.bars.map((b, i) => (
                <span key={i} className={`play-prog-bar ${playingHere && currentBar === b ? 'now' : ''}`}>{showBar(b)}</span>
              ))}
            </div>
            <div className="spacer" />
            {info.start !== null && <button className="btn ghost small" onClick={() => onSeek(info.start!)}>▶ Escuchar</button>}
            <button className="btn ghost small" onClick={() => onSend(toChords(loop.bars.flatMap((b) => b.split(' '))), capo ? `cejilla ${capo}` : '')}>Practicar</button>
          </div>
        );
      })}

      <div className="play-prog-diagrams">
        {diagramChords.map((sym) => {
          const c = parseChordSymbol(shape(sym));
          if (!c) return null;
          return (
            <div key={sym} className={`play-prog-diagram ${currentChords.has(sym) ? 'now' : ''}`}>
              <strong>{shape(sym)}</strong>
              {capo > 0 && <span className="muted" style={{ fontSize: 11 }}>suena {sym}</span>}
              <InstrumentChord chord={c} kind={kind} compact />
            </div>
          );
        })}
      </div>

      <h4 className="play-prog-h">Estructura <span className="muted">· clic en una parte para ir a ese momento</span></h4>
      <div className="play-prog-sections">
        {song.sections.map((s, i) => (
          <button key={i} className={`play-prog-section ${i === sectionNow ? 'now' : ''}`} onClick={() => onSeek(song.starts[i] ?? 0)}>
            <strong>{s.name}{(s.repeat ?? 1) > 1 ? ` ×${s.repeat}` : ''}</strong>
            <span className="play-prog-bars">
              {s.bars.map((b, j) => <span key={j} className="play-prog-bar">{showBar(b)}</span>)}
            </span>
          </button>
        ))}
      </div>

      <div className="row" style={{ marginTop: 10, flexWrap: 'wrap', gap: 8 }}>
        <button className="btn" onClick={() => onSend(toChords(song.loops.flatMap((l) => l.bars).concat(song.loops.length ? [] : mainBars).flatMap((b) => b.split(' '))), capo ? `cejilla ${capo}` : '')}>
          Practicar todas las progresiones
        </button>
        {onOpenExplore && <button className="btn ghost" onClick={onOpenExplore}>Tocar la canción entera en Explorar</button>}
        <button className="btn ghost" onClick={() => void copy()}>{copied ? 'Copiada' : 'Copiar acordes'}</button>
      </div>
      <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
        Sale del audio, así que puede fallar algún acorde: en Explorar puedes corregirlo con «Editar». Truco: silencia la
        guitarra (M) arriba y toca tú encima.
      </p>
    </div>
    </SectionCard>
  );
}
