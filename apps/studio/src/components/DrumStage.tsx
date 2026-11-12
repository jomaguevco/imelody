import { DRUM_LABELS, type DrumHit, type DrumKind } from '@imelody/core';

const ROWS: DrumKind[] = ['cymbal', 'snare', 'tom', 'kick'];
/** Segundos de historia que se dibujan. */
const SPAN_MS = 4000;

export interface DrumView {
  hits: DrumHit[];
  last: DrumHit | null;
  bpm: number | null;
  nowMs: number;
}

export const EMPTY_DRUM_VIEW: DrumView = { hits: [], last: null, bpm: null, nowMs: 0 };

/**
 * Lo que suena en la batería: el último golpe en grande, el tempo y los golpes de los últimos
 * segundos, una fila por pieza, para ver el patrón que estás tocando.
 */
export function DrumStage({
  view,
  listening,
  tempo,
  onUseTempo,
}: {
  view: DrumView;
  listening: boolean;
  tempo: number;
  onUseTempo?: (bpm: number) => void;
}) {
  const fresh = view.last && view.nowMs - view.last.timeMs < 250;
  const beatMs = view.bpm ? 60000 / view.bpm : null;
  return (
    <div className="listen-stage drum-stage">
      <div className="listen-now" aria-live="polite">
        <span className="listen-eyebrow">Golpe</span>
        <span className={`listen-chord drum-hit ${view.last ? `drum-${view.last.kind}` : 'idle'} ${fresh ? 'fresh' : ''}`}>
          {view.last ? DRUM_LABELS[view.last.kind] : '—'}
        </span>
        <span className="muted">
          {listening ? (view.last ? 'Sigue tocando: el tempo se calcula con los últimos 8 s' : 'Toca un ritmo') : 'Pulsa “Empezar a escuchar”'}
        </span>
        <span className="drum-bpm">
          {view.bpm ? (
            <>
              <strong>{view.bpm}</strong> BPM
              {onUseTempo && view.bpm !== tempo && (
                <button className="btn ghost small" onClick={() => onUseTempo(view.bpm!)}>Usar este tempo en la app</button>
              )}
              {view.bpm === tempo && <span className="muted"> · igual que el de la app</span>}
            </>
          ) : (
            <span className="muted">Tempo: toca unos compases…</span>
          )}
        </span>
      </div>
      <div className="drum-timeline" aria-label="Golpes de los últimos 4 segundos">
        {ROWS.map((kind) => (
          <div className="drum-row" key={kind}>
            <span className="drum-row-label">{DRUM_LABELS[kind]}</span>
            <div className="drum-lane">
              {beatMs &&
                Array.from({ length: Math.ceil(SPAN_MS / beatMs) + 1 }, (_, i) => {
                  // Líneas de pulso alineadas con el último golpe: dan una idea de si vas a tempo.
                  const anchor = view.last?.timeMs ?? view.nowMs;
                  const t = anchor - i * beatMs;
                  const x = 100 - ((view.nowMs - t) / SPAN_MS) * 100;
                  return x >= 0 && x <= 100 ? <i key={`b${i}`} className="drum-beat" style={{ left: `${x}%` }} /> : null;
                })}
              {view.hits
                .filter((h) => h.kind === kind && view.nowMs - h.timeMs <= SPAN_MS)
                .map((h) => (
                  <b
                    key={`${h.timeMs}`}
                    className={`drum-dot drum-${kind}`}
                    style={{ left: `${100 - ((view.nowMs - h.timeMs) / SPAN_MS) * 100}%` }}
                  />
                ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
