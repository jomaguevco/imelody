import { useMemo, useState } from 'react';
import {
  type Chord,
  type Key,
  type SongBar,
  type TabEvent,
  chordHighlight,
  chordSymbol,
  chroma,
  getStringInstrument,
  suggestChordShape,
  toMidi,
  tuningById,
} from '@imelody/core';
import { FollowTab } from './FollowTab';
import { LeadSheetView } from './LeadSheetView';
import { strumTokens } from './ChordFollow';
import { PianoFall } from './PianoFall';

type Part = 'bass' | 'guitar' | 'ukelele' | 'charango' | 'piano';
const PARTS: { id: Part; label: string; tuning?: string }[] = [
  { id: 'guitar', label: 'Guitarra', tuning: 'guitar' },
  { id: 'bass', label: 'Bajo', tuning: 'bass' },
  { id: 'ukelele', label: 'Ukelele', tuning: 'ukulele' },
  { id: 'charango', label: 'Charango', tuning: 'charango' },
  { id: 'piano', label: 'Piano' },
];

/** El acorde de cada momento del compás (en negras desde el principio). */
const chordAt = (bar: SongBar, beat: number) => bar.chords.find((c) => beat >= c.start - 1e-6 && beat < c.start + c.beats - 1e-6) ?? bar.chords[bar.chords.length - 1];

/**
 * Las partes de cada instrumento de una canción de la que solo se conocen los acordes: lo que
 * tocaría un músico para acompañarla (no la melodía, que no se sabe). Bajo con raíz y quinta;
 * guitarra, ukelele y charango con el rasgueo de la canción; piano con la mano izquierda en la
 * raíz y la derecha en arpegio. Todo sigue al acompañamiento cuando suena.
 */
export function SongParts({
  timeline,
  beats,
  tempo,
  strum,
  songKey,
  title,
  chordOf,
  initial,
  getBeat,
}: {
  timeline: SongBar[];
  beats: number;
  tempo: number;
  strum?: string;
  songKey: Key | null;
  title: string;
  /** El acorde tal como se toca (ya transportado). */
  chordOf: (symbol: string) => Chord | null;
  /** Instrumento elegido arriba en Explorar. */
  initial?: string;
  /** Negra que suena del acompañamiento, o null si no suena. */
  getBeat: () => number | null;
}) {
  const [part, setPart] = useState<Part>(() => (PARTS.some((p) => p.id === initial) ? (initial as Part) : 'guitar'));
  const spb = 60 / tempo;
  /** Compases con su momento (segundos a tempo original) y sus acordes ya transportados. */
  const bars = useMemo(
    () =>
      timeline.map((b) => ({
        start: b.start * spb,
        end: (b.start + beats) * spb,
        bar: b.chords.map((c) => {
          const ch = chordOf(c.symbol);
          return ch ? chordSymbol(ch) : c.symbol;
        }).join(' '),
      })),
    [timeline, beats, spb, chordOf],
  );
  // Reloj: la negra del acompañamiento pasada a segundos del tempo original (así casa con `bars`).
  const getPosition = useMemo(() => () => {
    const b = getBeat();
    return b === null || b < 0 ? -1 : b * spb;
  }, [getBeat, spb]);

  /* ---------- Bajo: raíz y, si el acorde dura, la quinta en la segunda mitad ---------- */
  const bassNotes = useMemo(() => {
    const out: [number, number, number, number][] = [];
    for (const bar of timeline) {
      for (const c of bar.chords) {
        const ch = chordOf(c.symbol);
        if (!ch) continue;
        const root = 28 + ((chroma(ch.root) - 4 + 12) % 12); // de Mi1 a Re#2: cabe en el bajo de 4 cuerdas
        const s = c.start * spb;
        const e = (c.start + c.beats) * spb;
        if (c.beats >= 2 && beats % 2 === 0) {
          const mid = (c.start + c.beats / 2) * spb;
          out.push([s, mid, root, 1], [mid, e, root + 7, 1]);
        } else out.push([s, e, root, 1]);
      }
    }
    return out;
  }, [timeline, chordOf, spb, beats]);
  const bassEvents = useMemo<TabEvent[]>(() => bassNotes.map((n) => ({ start: n[0] / spb, duration: (n[1] - n[0]) / spb, midis: [n[2]] })), [bassNotes, spb]);

  /* ---------- Cuerdas: el rasgueo con la forma del acorde ---------- */
  const strumEvents = useMemo<TabEvent[]>(() => {
    if (part === 'bass' || part === 'piano') return [];
    const inst = getStringInstrument(part);
    const tuning = tuningById(PARTS.find((p) => p.id === part)!.tuning!);
    if (!inst) return [];
    const tokens = strumTokens(strum);
    const hits = tokens.map((t, k) => ({ t, k })).filter((x) => x.t === 'A' || x.t === 'R');
    const slot = tokens.length ? beats / tokens.length : beats;
    const shapeCache = new Map<string, { midis: number[]; hint?: { string: number; midi: number }[] } | null>();
    const shapeOf = (sym: string) => {
      if (shapeCache.has(sym)) return shapeCache.get(sym)!;
      const ch = chordOf(sym);
      const shape = ch ? suggestChordShape(inst, chroma(ch.root), ch.type, chordHighlight(ch)) : null;
      let v: { midis: number[]; hint?: { string: number; midi: number }[] } | null = null;
      if (shape) {
        const played = shape.frets.map((f, i) => (f === null ? null : { string: i, midi: toMidi(inst.strings[i]!) + f })).filter((x): x is { string: number; midi: number } => !!x);
        v = { midis: played.map((p) => p.midi), hint: inst.strings.length === tuning.strings.length ? played : undefined };
      }
      shapeCache.set(sym, v);
      return v;
    };
    const out: TabEvent[] = [];
    for (const bar of timeline) {
      const marks = hits.length ? hits.map((h, i) => ({ beat: bar.start + h.k * slot, up: h.t === 'R', len: ((hits[i + 1]?.k ?? tokens.length) - h.k) * slot })) : bar.chords.map((c) => ({ beat: c.start, up: false, len: c.beats }));
      for (const m of marks) {
        const c = chordAt(bar, m.beat);
        const s = c ? shapeOf(c.symbol) : null;
        if (!s || !s.midis.length) continue;
        // Hacia arriba se rozan solo las cuerdas agudas.
        const keep = m.up ? Math.max(2, Math.ceil(s.midis.length / 2)) : s.midis.length;
        const midis = s.midis.slice(-keep);
        out.push({ start: m.beat, duration: Math.max(0.25, m.len), midis, hint: s.hint?.slice(-keep) });
      }
    }
    return out;
  }, [part, timeline, strum, beats, chordOf]);

  /* ---------- Piano: mano izquierda en la raíz; derecha, arpegio en corcheas ---------- */
  const pianoLeft = useMemo(() => {
    const out: [number, number, number, number][] = [];
    for (const bar of timeline) for (const c of bar.chords) {
      const ch = chordOf(c.symbol);
      if (ch) out.push([c.start * spb, (c.start + c.beats) * spb, 48 + chroma(ch.root), 1]);
    }
    return out;
  }, [timeline, chordOf, spb]);
  const pianoRight = useMemo(() => {
    const out: [number, number, number, number][] = [];
    for (const bar of timeline) for (const c of bar.chords) {
      const ch = chordOf(c.symbol);
      if (!ch) continue;
      const root = 60 + chroma(ch.root);
      const tones = ch.notes.slice(0, 4).map((n) => {
        let m = 60 + chroma(n);
        while (m < root) m += 12;
        return m;
      });
      // Subir y bajar por el acorde (1-3-5-3…), una nota por corchea.
      const pattern = tones.length >= 3 ? [tones[0]!, tones[1]!, tones[2]!, tones[1]!] : tones;
      for (let k = 0; k < c.beats * 2; k++) {
        const s = (c.start + k / 2) * spb;
        out.push([s, s + spb / 2, pattern[k % pattern.length]!, 1]);
      }
    }
    return out;
  }, [timeline, chordOf, spb]);

  // Un mismo array entre renders: si cambiara en cada uno, la práctica de piano se pararía sola.
  const pianoBoth = useMemo(() => [...pianoLeft, ...pianoRight], [pianoLeft, pianoRight]);
  const label = PARTS.find((p) => p.id === part)!.label;
  return (
    <div className="song-parts">
      <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>
        De esta canción solo se conocen los acordes, así que aquí va lo que tocaría cada instrumento para acompañarla
        (la melodía y la letra no están). Pulsa «▶ Acompañamiento a tempo» y la tablatura y la partitura avanzan con él.
      </p>
      <div className="explore-categories" role="tablist">
        {PARTS.map((p) => (
          <button key={p.id} role="tab" aria-selected={part === p.id} className={`explore-category ${part === p.id ? 'active' : ''}`} onClick={() => setPart(p.id)}>{p.label}</button>
        ))}
      </div>
      <div style={{ marginTop: 10 }}>
        {part === 'bass' && (
          <>
            <details className="inst-sheet" open>
              <summary>Tablatura del bajo (raíz y quinta)</summary>
              <FollowTab events={bassEvents} tuningId="bass" bars={bars} position={0} getPosition={getPosition} beatsPerBar={beats} />
            </details>
            <details className="inst-sheet">
              <summary>Partitura del bajo</summary>
              <LeadSheetView notes={bassNotes} exact bars={bars} beatsPerBar={beats} songKey={songKey} bpm={tempo} getPosition={getPosition} title={title} heading="Bajo" partName="Bajo" clef="F" saveKey={`song:${title}:bass`} />
            </details>
          </>
        )}
        {(part === 'guitar' || part === 'ukelele' || part === 'charango') && (
          strumEvents.length ? (
            <details className="inst-sheet" open>
              <summary>Tablatura de {label.toLowerCase()} con el rasgueo{strum ? ` (${strum})` : ''}</summary>
              <FollowTab events={strumEvents} tuningId={PARTS.find((p) => p.id === part)!.tuning!} bars={bars} position={0} getPosition={getPosition} beatsPerBar={beats} />
              <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Cada columna es un golpe: hacia abajo se tocan todas las cuerdas; hacia arriba, solo las agudas.</p>
            </details>
          ) : (
            <p className="muted">No hay digitaciones para estos acordes en {label.toLowerCase()}.</p>
          )
        )}
        {part === 'piano' && (
          <>
            <details className="inst-sheet" open>
              <summary>Tutorial: las notas caen sobre el teclado</summary>
              <PianoFall notes={pianoBoth} bars={bars} getPosition={getPosition} playing={getBeat() !== null} />
            </details>
            <details className="inst-sheet">
              <summary>Mano derecha: arpegio del acorde</summary>
              <LeadSheetView notes={pianoRight} exact bars={bars} beatsPerBar={beats} songKey={songKey} bpm={tempo} getPosition={getPosition} title={title} heading="Piano · mano derecha" partName="Piano" saveKey={`song:${title}:piano-right`} />
            </details>
            <details className="inst-sheet" open>
              <summary>Mano izquierda: la raíz de cada acorde</summary>
              <LeadSheetView notes={pianoLeft} exact bars={bars} beatsPerBar={beats} songKey={songKey} bpm={tempo} getPosition={getPosition} title={title} heading="Piano · mano izquierda" partName="Piano (izquierda)" clef="F" saveKey={`song:${title}:piano-left`} />
            </details>
          </>
        )}
      </div>
    </div>
  );
}
