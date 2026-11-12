import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from 'react';
import { type TabEvent, fingerTab, simplifyChord, tuningById } from '@imelody/core';
import { useOnScreen } from '../useOnScreen';

const PX_PER_BEAT = 50;
const ROW = 24;
const TOP = 36;

/**
 * Tablatura que corre a la par de la canción: la línea clara es lo que suena ahora, y la
 * tablatura se desplaza sola mientras suena. Pulsar en ella lleva la canción a ese punto.
 */
export function FollowTab({
  events,
  tuningId,
  bars,
  position,
  getPosition,
  onSeek,
  beatsPerBar = 4,
}: {
  /** Reloj exacto de la canción, leído en cada fotograma para que todo vaya fluido. */
  getPosition?: () => number;
  /** Notas en negras desde el primer compás. */
  events: TabEvent[];
  tuningId: string;
  bars: { start: number; end: number; bar: string }[];
  position: number;
  onSeek?: (t: number) => void;
  beatsPerBar?: number;
}) {
  const tuning = tuningById(tuningId);
  const columns = useMemo(() => fingerTab(events, tuning), [events, tuning]);
  const strings = tuning.strings.length;
  const height = TOP + (strings - 1) * ROW + 16;
  const width = Math.max(1, bars.length * beatsPerBar * PX_PER_BEAT + 40);
  // La aguda arriba, como en cualquier tablatura.
  const yOf = (s: number) => TOP + (strings - 1 - s) * ROW;

  // Segundo de la canción → negra, dentro del compás que suena.
  const beatAt = (t: number) => {
    // Compás que suena por búsqueda binaria (los compases van en orden).
    let i = -1;
    if (bars.length && t >= bars[0]!.start && t < bars[bars.length - 1]!.end) {
      let lo = 0;
      let hi = bars.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (bars[mid]!.start <= t) lo = mid;
        else hi = mid - 1;
      }
      i = t < bars[lo]!.end ? lo : -1;
    }
    if (i < 0) return t < (bars[0]?.start ?? 0) ? -1 : bars.length * beatsPerBar;
    const b = bars[i]!;
    return (i + (t - b.start) / (b.end - b.start)) * beatsPerBar;
  };
  // Lo dibujado no cambia mientras suena: solo se mueven la línea y el resaltado.
  const sheet = useMemo(
    () => (
      <>
        {Array.from({ length: strings }, (_, s) => (
          <line key={`s${s}`} x1={0} x2={width} y1={yOf(s)} y2={yOf(s)} className="ftab-string" />
        ))}
        {bars.map((b, i) => {
          const bx = 20 + i * beatsPerBar * PX_PER_BEAT;
          return (
            <g key={`b${i}`}>
              <line x1={bx} x2={bx} y1={yOf(strings - 1)} y2={yOf(0)} className="ftab-bar" />
              <text x={bx + 3} y={14} className="ftab-num">{i + 1}</text>
              <text x={bx + 24} y={14} className="ftab-chord">{[...new Set(b.bar.split(' ').filter(Boolean).map(simplifyChord))].join(' ')}</text>
            </g>
          );
        })}
        {columns.flatMap((c, k) =>
          c.positions.map((p) => (
            <text key={`${k}-${p.string}`} x={20 + c.start * PX_PER_BEAT + 4} y={yOf(p.string) + 5} className="ftab-fret">{p.fret}</text>
          )),
        )}
      </>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [columns, bars, strings, width],
  );

  // La línea y el desplazamiento se mueven en cada fotograma, directamente; las notas que suenan
  // se redibujan solo cuando cambian.
  const [nowKey, setNowKey] = useState('');
  const headRef = useRef<SVGLineElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const posRef = useRef(position);
  posRef.current = position;
  const onScreen = useOnScreen(boxRef);
  useEffect(() => {
    let raf = 0;
    let scroll = -1;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      // Fuera de la vista (o en un apartado plegado), nada que mover.
      if (!onScreen.current) return;
      const beat = beatAt(getPosition ? getPosition() : posRef.current);
      const x = 20 + beat * PX_PER_BEAT;
      const head = headRef.current;
      if (head) {
        head.style.opacity = beat >= 0 ? '1' : '0';
        head.setAttribute('transform', `translate(${x} 0)`);
      }
      const el = boxRef.current;
      if (el && beat >= 0) {
        // La línea, a un tercio del ancho: se ve lo que viene. Se acerca con suavidad al objetivo.
        const target = Math.max(0, x - el.clientWidth / 3);
        if (scroll < 0 || Math.abs(target - scroll) > el.clientWidth) scroll = target;
        else scroll += (target - scroll) * 0.35;
        if (Math.abs(el.scrollLeft - scroll) > 0.5) el.scrollLeft = scroll;
      }
      // Las columnas que suenan: búsqueda binaria de la primera que empieza después y se mira hacia
      // atrás unas pocas (antes se recorrían todas en cada fotograma).
      let lo = 0;
      let hi = columns.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (columns[mid]!.start <= beat + 0.05) lo = mid + 1;
        else hi = mid;
      }
      const sounding: number[] = [];
      for (let i = lo - 1; i >= 0 && i >= lo - 48; i--) {
        const c = columns[i]!;
        if (beat < c.start + Math.max(0.25, c.duration)) sounding.push(i);
      }
      const k = sounding.reverse().join(',');
      setNowKey((prev) => (prev === k ? prev : k));
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns, bars, getPosition]);
  const now = nowKey ? nowKey.split(',').map((i) => columns[Number(i)]!).filter(Boolean) : [];

  const click = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (!onSeek) return;
    const r = e.currentTarget.getBoundingClientRect();
    const b = (e.clientX - r.left - 20) / PX_PER_BEAT;
    const i = Math.floor(b / beatsPerBar);
    const bar = bars[Math.min(bars.length - 1, Math.max(0, i))];
    if (bar) onSeek(bar.start + ((b / beatsPerBar - i) * (bar.end - bar.start)));
  };

  if (!columns.length) return <p className="muted" style={{ margin: 0 }}>No hay notas para la tablatura.</p>;
  return (
    <div className="ftab" ref={boxRef}>
      <svg width={width} height={height} onClick={click} style={{ cursor: onSeek ? 'pointer' : undefined }}>
        <g className="ftab-names">
          {tuning.names.map((n, s) => (
            <text key={s} x={4} y={yOf(s) + 4} className="ftab-name">{n}</text>
          ))}
        </g>
        {sheet}
        {now.flatMap((c, k) =>
          c.positions.map((p) => <circle key={`n${k}-${p.string}`} cx={20 + c.start * PX_PER_BEAT + 4 + (String(p.fret).length * 4)} cy={yOf(p.string)} r={11} className="ftab-now" />),
        )}
        <line ref={headRef} x1={0} x2={0} y1={TOP - 12} y2={yOf(0) + 10} className="ftab-head" />
      </svg>
    </div>
  );
}
