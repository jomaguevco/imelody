import { useMemo, useState } from 'react';
import {
  type Key,
  type Note,
  circleOfFifths,
  neighborKeys,
  parallelKey,
  circleDistance,
  noteToString,
  keySignature,
  keyAccidentals,
  diatonicChords,
  chord,
  chordSymbol,
  romanNumeralOf,
  keyToString,
  chroma,
} from '@imelody/core';
import { usePlayer } from '../usePlayer';

const SIZE = 440;
const C = SIZE / 2;

type CircleMode = 'relations' | 'signatures' | 'chords';

const MODES: { id: CircleMode; label: string }[] = [
  { id: 'relations', label: 'Relaciones' },
  { id: 'signatures', label: 'Armaduras' },
  { id: 'chords', label: 'Acordes' },
];

// Colores por rol (modo relaciones).
const ROLE_COLOR: Record<string, string> = {
  selected: '#8b6cff',
  dominant: '#2dd4d4',
  subdominant: '#5b8def',
  relative: '#3ee0a6',
  parallel: '#f06cc0',
};
const BASE_MAJOR = '#2b3145';
const BASE_MINOR = '#1c2132';

function polar(angleDeg: number, r: number): { x: number; y: number } {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return { x: C + r * Math.cos(a), y: C + r * Math.sin(a) };
}

function sectorPath(rOuter: number, rInner: number, startDeg: number, endDeg: number): string {
  const p1 = polar(startDeg, rOuter);
  const p2 = polar(endDeg, rOuter);
  const p3 = polar(endDeg, rInner);
  const p4 = polar(startDeg, rInner);
  return `M ${p1.x} ${p1.y} A ${rOuter} ${rOuter} 0 0 1 ${p2.x} ${p2.y} L ${p3.x} ${p3.y} A ${rInner} ${rInner} 0 0 0 ${p4.x} ${p4.y} Z`;
}

function hexLerp(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const c = pa.map((x, i) => Math.round(x + (pb[i]! - x) * t));
  return `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** Color de la armadura: bemoles → violeta, sostenidos → cian, 0 → neutro. */
function signatureColor(sig: number): string {
  const t = Math.min(Math.abs(sig) / 6, 1);
  const neutral = '#384055';
  return sig >= 0 ? hexLerp(neutral, '#2dd4d4', t) : hexLerp(neutral, '#b06cf0', t);
}

function sameChroma(a: Note, b: Note): boolean {
  return chroma(a) === chroma(b);
}

export function CirclePanel({
  musicKey,
  onSelectKey,
}: {
  musicKey: Key;
  onSelectKey: (k: Key) => void;
}) {
  const player = usePlayer();
  const [mode, setMode] = useState<CircleMode>('relations');
  const [hover, setHover] = useState<Key | null>(null);

  const positions = circleOfFifths();
  const neighbors = neighborKeys(musicKey);
  const parallel = parallelKey(musicKey);
  const sig = keySignature(musicKey);
  const accidentals = keyAccidentals(musicKey);
  const diatonic = useMemo(() => diatonicChords(musicKey), [musicKey]);

  // Mapa posición:anillo → rol (para el modo Relaciones).
  const roleAt = useMemo(() => {
    const m = new Map<string, string>();
    const put = (k: Key, role: string) => {
      const c = chroma(k.tonic);
      for (const p of positions) {
        const cand = k.mode === 'major' ? p.major : p.minor;
        if (chroma(cand.tonic) === c) { m.set(`${p.index}:${k.mode}`, role); break; }
      }
    };
    put(neighbors.dominant, 'dominant');
    put(neighbors.subdominant, 'subdominant');
    put(neighbors.relative, 'relative');
    put(parallel, 'parallel');
    put(musicKey, 'selected'); // el seleccionado se pone al final para tener prioridad
    return m;
  }, [positions, neighbors, parallel, musicKey]);

  const selectAndPlay = (k: Key) => {
    onSelectKey(k);
    player.stop();
    player.playChord(chord(k.tonic, k.mode === 'major' ? 'major' : 'minor'), 1.1);
  };

  const playKey = (k: Key) => {
    player.stop();
    const ch = diatonicChords(k);
    player.playChordSequence([0, 4, 5, 3].map((d) => ch[d]!), 0.62);
  };

  /** Datos de pintado de un sector. */
  const sectorStyle = (k: Key, ring: 'major' | 'minor', index: number) => {
    const isSelected = k.mode === musicKey.mode && sameChroma(k.tonic, musicKey.tonic);
    let fill = ring === 'major' ? BASE_MAJOR : BASE_MINOR;
    let opacity = 1;
    let roman: string | null = null;

    if (mode === 'relations') {
      const role = roleAt.get(`${index}:${ring}`);
      if (role) fill = ROLE_COLOR[role]!;
    } else if (mode === 'signatures') {
      fill = signatureColor(keySignature(k));
      if (ring === 'minor') fill = hexLerp(fill, '#000000', 0.22);
      if (isSelected) fill = hexLerp(fill, '#ffffff', 0.25);
    } else if (mode === 'chords') {
      const triadType = ring === 'major' ? 'major' : 'minor';
      const match = diatonic.find((d) => d.type === triadType && sameChroma(d.root, k.tonic));
      if (match) {
        roman = romanNumeralOf(musicKey, match);
        const isTonic = sameChroma(match.root, musicKey.tonic) && triadType === (musicKey.mode === 'major' ? 'major' : 'minor');
        fill = isTonic ? '#8b6cff' : ring === 'major' ? '#5b4bb0' : '#3a5f63';
      } else {
        opacity = 0.32;
      }
    }
    return { fill, opacity, roman, isSelected };
  };

  const explanation = {
    relations:
      'Tu tonalidad está en violeta. A su derecha, la dominante (V); a la izquierda, la subdominante (IV): las modulaciones más suaves, a un solo paso. El anillo interior es su relativa menor (misma armadura) y el rosa es el paralelo (misma tónica, otro modo).',
    signatures:
      'Cada paso en sentido horario añade un sostenido a la armadura; cada paso antihorario añade un bemol. El color indica cuántas alteraciones tiene cada tonalidad: cuanto más intenso, más lejos de Do.',
    chords:
      'Los acordes de tu tonalidad viven en un pequeño vecindario del círculo: I, IV y V en el anillo mayor; ii, iii y vi en el menor. Solo el vii° queda fuera. Cada sector muestra su grado en números romanos.',
  }[mode];

  return (
    <div className="panel">
      <h2>Círculo de quintas</h2>
      <p className="hint">
        Una misma idea vista de varias formas: pulsa cualquier tonalidad para seleccionarla y oírla, y cambia
        de modo para entender las relaciones, las armaduras o dónde caen los acordes de tu tonalidad.
      </p>

      <div className="row" style={{ marginBottom: 16 }}>
        <div className="seg">
          {MODES.map((m) => (
            <button key={m.id} className={mode === m.id ? 'active' : ''} onClick={() => setMode(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid cols-2">
        <div className="circle-wrap">
          <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label="Círculo de quintas interactivo">
            <circle cx={C} cy={C} r={C - 2} fill="rgba(255,255,255,0.02)" stroke="var(--border-soft)" />
            {positions.map((pos) => {
              const angle = pos.index * 30;
              const start = angle - 15;
              const end = angle + 15;
              const maj = sectorStyle(pos.major, 'major', pos.index);
              const min = sectorStyle(pos.minor, 'minor', pos.index);
              const labMaj = polar(angle, 181);
              const romMaj = polar(angle, 159);
              const labMin = polar(angle, 122);
              const romMin = polar(angle, 100);
              return (
                <g key={pos.index}>
                  {/* Sector mayor (anillo exterior) */}
                  <path
                    className="cof-sector"
                    d={sectorPath(212, 150, start, end)}
                    fill={maj.fill}
                    opacity={maj.opacity}
                    onClick={() => selectAndPlay(pos.major)}
                    onMouseEnter={() => setHover(pos.major)}
                    onMouseLeave={() => setHover(null)}
                  />
                  {/* Sector menor (anillo interior) */}
                  <path
                    className="cof-sector"
                    d={sectorPath(146, 88, start, end)}
                    fill={min.fill}
                    opacity={min.opacity}
                    onClick={() => selectAndPlay(pos.minor)}
                    onMouseEnter={() => setHover(pos.minor)}
                    onMouseLeave={() => setHover(null)}
                  />
                  {/* Aro de selección */}
                  {maj.isSelected && (
                    <path d={sectorPath(212, 150, start, end)} fill="none" stroke="#fff" strokeWidth={2.5} pointerEvents="none" />
                  )}
                  {min.isSelected && (
                    <path d={sectorPath(146, 88, start, end)} fill="none" stroke="#fff" strokeWidth={2.5} pointerEvents="none" />
                  )}
                  {/* Etiquetas */}
                  <text className="cof-label" x={labMaj.x} y={labMaj.y} textAnchor="middle" dominantBaseline="middle">
                    {noteToString(pos.major.tonic)}
                  </text>
                  <text className="cof-label minor" x={labMin.x} y={labMin.y} textAnchor="middle" dominantBaseline="middle">
                    {noteToString(pos.minor.tonic)}m
                  </text>
                  {mode === 'signatures' && (
                    <text className="cof-roman" x={romMaj.x} y={romMaj.y} textAnchor="middle" dominantBaseline="middle">
                      {pos.signature === 0 ? '' : pos.signature > 0 ? `${pos.signature}` : `${-pos.signature}`}
                    </text>
                  )}
                  {mode === 'chords' && maj.roman && (
                    <text className="cof-roman" x={romMaj.x} y={romMaj.y} textAnchor="middle" dominantBaseline="middle">{maj.roman}</text>
                  )}
                  {mode === 'chords' && min.roman && (
                    <text className="cof-roman" x={romMin.x} y={romMin.y} textAnchor="middle" dominantBaseline="middle">{min.roman}</text>
                  )}
                </g>
              );
            })}

            {/* Centro: tonalidad seleccionada */}
            <circle cx={C} cy={C} r={84} fill="rgba(10,12,20,0.55)" stroke="var(--border)" style={{ cursor: 'pointer' }} onClick={() => playKey(musicKey)} />
            <text className="cof-center-key" x={C} y={C - 6} textAnchor="middle" dominantBaseline="middle" pointerEvents="none">
              {noteToString(musicKey.tonic)}{musicKey.mode === 'minor' ? 'm' : ''}
            </text>
            <text className="cof-center-sub" x={C} y={C + 18} textAnchor="middle" dominantBaseline="middle" pointerEvents="none">
              ▶ {musicKey.mode === 'major' ? 'mayor' : 'menor'}
            </text>
          </svg>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0, marginBottom: 12 }}>{keyToString(musicKey)}</h3>

          {mode === 'relations' && (
            <div className="legend">
              <span className="legend-item"><span className="swatch" style={{ background: ROLE_COLOR.selected }} /> Tónica</span>
              <span className="legend-item"><span className="swatch" style={{ background: ROLE_COLOR.dominant }} /> Dominante (V)</span>
              <span className="legend-item"><span className="swatch" style={{ background: ROLE_COLOR.subdominant }} /> Subdom. (IV)</span>
              <span className="legend-item"><span className="swatch" style={{ background: ROLE_COLOR.relative }} /> Relativa</span>
              <span className="legend-item"><span className="swatch" style={{ background: ROLE_COLOR.parallel }} /> Paralelo</span>
            </div>
          )}

          <div className="kv">
            <span className="k">Armadura</span>
            <span className="v">
              {sig === 0 ? 'sin alteraciones' : `${Math.abs(sig)} ${sig > 0 ? 'sostenido(s)' : 'bemol(es)'}`}
            </span>
          </div>
          {accidentals.length > 0 && (
            <div className="kv">
              <span className="k">Alteraciones</span>
              <span className="sig-badges">
                {accidentals.map((n, i) => (
                  <span key={i} className={`sig-badge ${n.accidental < 0 ? 'flat' : ''}`}>{noteToString(n)}</span>
                ))}
              </span>
            </div>
          )}
          <div className="kv">
            <span className="k">Relativa · paralelo</span>
            <span className="v">{noteToString(neighbors.relative.tonic)}{neighbors.relative.mode === 'minor' ? 'm' : ''} · {noteToString(parallel.tonic)}{parallel.mode === 'minor' ? 'm' : ''}</span>
          </div>
          {hover && (
            <div className="kv">
              <span className="k">Desde {noteToString(hover.tonic)}{hover.mode === 'minor' ? 'm' : ''}</span>
              <span className="v">{circleDistance(musicKey, hover)} paso(s) en el círculo</span>
            </div>
          )}

          <div className="row" style={{ margin: '14px 0' }}>
            <button className="btn small" onClick={() => playKey(musicKey)}>▶ Escuchar tonalidad</button>
            <button className="btn ghost small" onClick={() => selectAndPlay(neighbors.dominant)}>→ Modular a la V</button>
          </div>

          <h4 style={{ margin: '6px 0' }}>Acordes diatónicos</h4>
          <div className="chips" style={{ margin: '6px 0 0' }}>
            {diatonic.map((c, i) => (
              <div className="chip" key={i} title={`Grado ${romanNumeralOf(musicKey, c)}`} onClick={() => { player.stop(); player.playChord(c, 1); }}>
                {chordSymbol(c)}
                <span className="sub romans">{romanNumeralOf(musicKey, c)}</span>
              </div>
            ))}
          </div>

          <div className="explain">{explanation}</div>
        </div>
      </div>
    </div>
  );
}
