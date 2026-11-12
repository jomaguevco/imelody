import { useEffect, useMemo, useRef } from 'react';
import { type TabColumn, type Tuning, TUNINGS } from '@imelody/core';

const MEASURE_W = 230;
const STRING_GAP = 15;
const PAD_LEFT = 30;
const PAD_TOP = 18;

/**
 * Tablatura dibujada: una línea por cuerda (la aguda arriba), compases numerados y el número
 * de traste en su sitio dentro del compás. `current` resalta lo que toca ahora.
 */
export function TabView({
  columns,
  tuning,
  beatsPerMeasure = 4,
  current = -1,
  measuresPerRow = 4,
  onSelect,
}: {
  columns: TabColumn[];
  tuning: Tuning;
  beatsPerMeasure?: number;
  current?: number;
  measuresPerRow?: number;
  onSelect?: (index: number) => void;
}) {
  const n = tuning.strings.length;
  // Lo que suena (o se practica) se mantiene a la vista.
  const svgRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (current < 0) return;
    svgRef.current?.querySelector('.tab-cursor')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [current]);
  const measures = columns.length ? Math.floor(columns[columns.length - 1]!.start / beatsPerMeasure + 1e-6) + 1 : 0;
  const rows = Math.max(1, Math.ceil(measures / measuresPerRow));
  const rowHeight = PAD_TOP + (n - 1) * STRING_GAP + 26;
  const width = PAD_LEFT + measuresPerRow * MEASURE_W + 4;
  const missing = columns.reduce((s, c) => s + c.missing.length, 0);

  const placed = useMemo(
    () =>
      columns.map((c, i) => {
        const measure = Math.floor(c.start / beatsPerMeasure + 1e-6);
        const row = Math.floor(measure / measuresPerRow);
        const inRow = measure % measuresPerRow;
        const frac = (c.start - measure * beatsPerMeasure) / beatsPerMeasure;
        return { i, c, row, x: PAD_LEFT + inRow * MEASURE_W + 12 + frac * (MEASURE_W - 22) };
      }),
    [columns, beatsPerMeasure, measuresPerRow],
  );

  if (!columns.length) return <p className="muted">No hay notas para la tablatura.</p>;

  return (
    <div className="tab-view">
      {missing > 0 && (
        <p className="muted" style={{ fontSize: 12, margin: '0 0 4px', color: 'var(--warn)' }}>
          {missing} nota{missing > 1 ? 's' : ''} no caben con esta afinación y cejilla (salen como ✕): transporta o cambia de instrumento.
        </p>
      )}
      <svg ref={svgRef} width={width} height={rows * rowHeight} role="img" aria-label={`Tablatura de ${tuning.label}`}>
        {Array.from({ length: rows }, (_, r) => {
          const y0 = r * rowHeight + PAD_TOP;
          const inThisRow = Math.min(measuresPerRow, measures - r * measuresPerRow);
          const right = PAD_LEFT + inThisRow * MEASURE_W;
          return (
            <g key={`row${r}`}>
              {tuning.strings.map((_, s) => {
                const y = y0 + (n - 1 - s) * STRING_GAP;
                return (
                  <g key={`s${s}`}>
                    <text x={4} y={y + 4} className="tab-string-name">{tuning.names[s]}</text>
                    <line x1={PAD_LEFT} x2={right} y1={y} y2={y} className="tab-line" />
                  </g>
                );
              })}
              {Array.from({ length: inThisRow + 1 }, (_, k) => (
                <line key={`b${k}`} x1={PAD_LEFT + k * MEASURE_W} x2={PAD_LEFT + k * MEASURE_W} y1={y0} y2={y0 + (n - 1) * STRING_GAP} className="tab-bar" />
              ))}
              {Array.from({ length: inThisRow }, (_, k) => (
                <text key={`m${k}`} x={PAD_LEFT + k * MEASURE_W + 3} y={y0 - 6} className="tab-measure">{r * measuresPerRow + k + 1}</text>
              ))}
            </g>
          );
        })}
        {placed.map(({ i, c, row, x }) => {
          const y0 = row * rowHeight + PAD_TOP;
          const active = i === current;
          return (
            <g key={i} className={`tab-col ${active ? 'active' : ''} ${i < current ? 'done' : ''}`} onClick={() => onSelect?.(i)} style={{ cursor: onSelect ? 'pointer' : undefined }}>
              {active && <rect x={x - 9} y={y0 - 8} width={18} height={(n - 1) * STRING_GAP + 16} rx={3} className="tab-cursor" />}
              {c.positions.map((p) => {
                const y = y0 + (n - 1 - p.string) * STRING_GAP;
                const text = String(p.fret);
                return (
                  <g key={`${p.string}`}>
                    <rect x={x - (text.length > 1 ? 7 : 5)} y={y - 6} width={text.length > 1 ? 14 : 10} height={12} className="tab-fret-bg" />
                    <text x={x} y={y + 4} className="tab-fret">{text}</text>
                  </g>
                );
              })}
              {c.missing.length > 0 && <text x={x} y={y0 + (n - 1) * STRING_GAP + 16} className="tab-missing">✕</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** Afinaciones del instrumento indicado (o todas). */
export const tuningsFor = (instrument?: Tuning['instrument']) => TUNINGS.filter((t) => !instrument || t.instrument === instrument);

/** Controles comunes: afinación, cejilla y transporte. */
export function TabControls({
  tuningId,
  capo,
  transpose,
  onTuning,
  onCapo,
  onTranspose,
  text,
  fileName,
}: {
  tuningId: string;
  capo: number;
  transpose: number;
  onTuning: (id: string) => void;
  onCapo: (n: number) => void;
  onTranspose: (n: number) => void;
  /** Tablatura en texto, para copiar o guardar. */
  text?: string;
  fileName?: string;
}) {
  const copy = () => {
    if (text) void navigator.clipboard.writeText(text).catch(() => {});
  };
  const save = () => {
    if (!text) return;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(fileName || 'tablatura').replace(/[\\/:*?"<>|]/g, '-')}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  return (
    <div className="row tab-controls">
      <select value={tuningId} onChange={(e) => onTuning(e.target.value)} aria-label="Afinación">
        {TUNINGS.map((t) => (
          <option key={t.id} value={t.id}>{t.label}</option>
        ))}
      </select>
      <label className="muted" style={{ fontSize: 13 }}>
        Cejilla{' '}
        <select value={capo} onChange={(e) => onCapo(Number(e.target.value))} aria-label="Cejilla">
          {Array.from({ length: 10 }, (_, i) => (
            <option key={i} value={i}>{i === 0 ? 'no' : `traste ${i}`}</option>
          ))}
        </select>
      </label>
      <label className="muted" style={{ fontSize: 13 }}>
        Tono{' '}
        <button className="btn ghost small" onClick={() => onTranspose(transpose - 1)} aria-label="Bajar un semitono">−</button>
        <span style={{ display: 'inline-block', minWidth: 34, textAlign: 'center' }}>{transpose > 0 ? `+${transpose}` : transpose}</span>
        <button className="btn ghost small" onClick={() => onTranspose(transpose + 1)} aria-label="Subir un semitono">＋</button>
        <button className="btn ghost small" onClick={() => onTranspose(transpose - 12)} title="Bajar una octava">−8ª</button>
        <button className="btn ghost small" onClick={() => onTranspose(transpose + 12)} title="Subir una octava">+8ª</button>
      </label>
      {text && (
        <>
          <button className="btn ghost small" onClick={copy}>Copiar como texto</button>
          <button className="btn ghost small" onClick={save}>Guardar .txt</button>
        </>
      )}
    </div>
  );
}
