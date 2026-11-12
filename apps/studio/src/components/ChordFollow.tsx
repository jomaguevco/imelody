import { useEffect, useRef, useState } from 'react';
import { type Chord, type SongBar, chordSymbol } from '@imelody/core';
import { type DiagramKind, InstrumentChord } from './InstrumentChord';

/** Los golpes del rasgueo de un compás («A · A R · R A R» → ['A', '·', 'A', 'R', …]). */
export function strumTokens(strum: string | undefined): string[] {
  return (strum ?? '').trim().split(/\s+/).filter(Boolean);
}

/**
 * Lo que suena ahora mientras se reproduce una canción sin letra: el acorde grande con una barra
 * que se va llenando hasta que cambia, los tiempos del compás, el golpe del rasgueo que toca y el
 * acorde que viene (con cuántos tiempos faltan). Así se sabe cuándo cambiar y con qué ritmo.
 */
export function ChordFollow({
  timeline,
  beats,
  strum,
  getBeat,
  chordOf,
  kind,
  waitingText = 'Cargando el sonido… (si no empieza, pulsa «Activar sonido» arriba)',
}: {
  /** Lo que se dice antes del primer acorde. */
  waitingText?: string;
  timeline: SongBar[];
  beats: number;
  strum?: string;
  /** Negra que suena (desde el principio), o null si no suena nada. */
  getBeat: () => number | null;
  /** El acorde tal como se toca (ya transportado). */
  chordOf: (symbol: string) => Chord | null;
  kind: Exclude<DiagramKind, null>;
}) {
  const tokens = strumTokens(strum);
  const fillRef = useRef<HTMLSpanElement>(null);
  const [now, setNow] = useState<{ bar: number; chord: number; beat: number; token: number } | null>(null);

  useEffect(() => {
    let raf = 0;
    let last = '';
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const b = getBeat();
      if (b === null || b < 0) return;
      const bar = Math.min(timeline.length - 1, Math.floor(b / beats));
      const cur = timeline[bar];
      if (!cur) return;
      let ci = cur.chords.findIndex((c) => b >= c.start && b < c.start + c.beats);
      if (ci < 0) ci = cur.chords.length - 1;
      const c = cur.chords[ci]!;
      // La barra se llena durante lo que dura el acorde, contando los compases seguidos con el mismo.
      let end = c.start + c.beats;
      for (let k = bar + 1; k < timeline.length && ci === cur.chords.length - 1; k++) {
        const first = timeline[k]!.chords[0];
        if (!first || first.symbol !== c.symbol) break;
        end = first.start + first.beats;
        if (timeline[k]!.chords.length > 1) break;
      }
      let start = c.start;
      for (let k = bar - 1; k >= 0 && ci === 0; k--) {
        const lastChord = timeline[k]!.chords[timeline[k]!.chords.length - 1];
        if (!lastChord || lastChord.symbol !== c.symbol) break;
        start = lastChord.start;
        if (timeline[k]!.chords.length > 1) break;
      }
      const frac = Math.max(0, Math.min(1, (b - start) / Math.max(0.001, end - start)));
      if (fillRef.current) fillRef.current.style.width = `${frac * 100}%`;
      const inBar = b - bar * beats;
      const beat = Math.floor(inBar);
      const token = tokens.length ? Math.floor((inBar / beats) * tokens.length) : -1;
      const key = `${bar}|${ci}|${beat}|${token}`;
      if (key !== last) {
        last = key;
        setNow({ bar, chord: ci, beat, token });
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [getBeat, timeline, beats, tokens.length]);

  if (!now) return <div className="chord-follow"><span className="muted">{waitingText}</span></div>;
  const bar = timeline[now.bar]!;
  const c = bar.chords[now.chord]!;
  // El siguiente acorde distinto y cuántos tiempos faltan.
  let next: { symbol: string; start: number } | null = null;
  for (let k = now.bar; k < timeline.length && !next; k++) {
    for (const x of timeline[k]!.chords) {
      if (x.start > c.start && x.symbol !== c.symbol) {
        next = x;
        break;
      }
    }
  }
  const beatNow = now.bar * beats + now.beat;
  const inBeats = next ? Math.max(0, Math.round(next.start - beatNow)) : 0;
  const chord = chordOf(c.symbol);
  const nextChord = next ? chordOf(next.symbol) : null;
  const name = (sym: string) => {
    const ch = chordOf(sym);
    return ch ? chordSymbol(ch) : sym;
  };

  return (
    <div className="chord-follow" aria-live="polite">
      <div className="chord-follow-main">
        <span className="listen-eyebrow">{bar.section} · compás {now.bar + 1} de {timeline.length}</span>
        <span className="chord-follow-name">{name(c.symbol)}</span>
        <span className="chord-follow-bar" title="Se llena hasta que cambia el acorde"><span ref={fillRef} /></span>
        <div className="chord-follow-beats" aria-label={`Tiempo ${now.beat + 1} de ${beats}`}>
          {Array.from({ length: beats }, (_, i) => (
            <span key={i} className={`${i === now.beat ? 'on' : ''} ${i === 0 ? 'first' : ''}`}>{i + 1}</span>
          ))}
        </div>
        {tokens.length > 0 && (
          <div className="chord-follow-strum" title="Rasgueo: A = abajo, R = arriba, · = no tocar">
            {tokens.map((t, i) => (
              <span key={i} className={`${i === now.token ? 'on' : ''} ${t === '·' ? 'rest' : ''}`}>{t === 'A' ? '↓' : t === 'R' ? '↑' : '·'}</span>
            ))}
          </div>
        )}
        <span className="chord-follow-next">
          {next ? (
            <>Luego <strong>{nextChord ? name(next.symbol) : next.symbol}</strong> {inBeats <= 1 ? <em>¡ya!</em> : `en ${inBeats} tiempos`}</>
          ) : (
            'Último acorde'
          )}
        </span>
      </div>
      <div className="chord-follow-diagrams">
        {chord && <InstrumentChord chord={chord} kind={kind} compact />}
        {nextChord && (
          <div className="chord-follow-upcoming">
            <InstrumentChord chord={nextChord} kind={kind} compact />
          </div>
        )}
      </div>
    </div>
  );
}
