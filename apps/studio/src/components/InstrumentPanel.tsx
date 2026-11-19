import { useEffect, useMemo, useState } from 'react';
import { SECTION_INSTRUMENT, getMyInstrument } from '../myInstrument';
import {
  type Key,
  type Note,
  type Pitch,
  type Highlight,
  type ToneRole,
  type StringInstrument,
  type ChordShape,
  parseNote,
  noteToString,
  chroma,
  chord,
  scale,
  chordSymbol,
  chordLabel,
  listChordTypes,
  listScaleTypes,
  STRING_INSTRUMENTS,
  getStringInstrument,
  chordHighlight,
  scaleHighlight,
  suggestChordShape,
  fretChroma,
  fretPitch,
  fromMidi,
} from '@imelody/core';
import { usePlayer } from '../usePlayer';

/* ------------------------------------------------------------------ *
 * Color por función de la nota dentro del acorde/escala.
 * Fundamental = rosa · 3ª = cian · 5ª = verde · 7ª = oro · resto = violeta.
 * El color codifica el rol; el nombre de la nota se escribe encima.
 * ------------------------------------------------------------------ */
const ROLE_COLOR: Record<number, string> = { 3: '#22d3ee', 5: '#34d399', 7: '#fcd34d' };
const ROOT_COLOR = '#f472b6';
const OTHER_COLOR = '#a78bfa';
function roleColor(role: ToneRole): string {
  if (role.isRoot) return ROOT_COLOR;
  return ROLE_COLOR[role.degree] ?? OTHER_COLOR;
}

const LEGEND: { color: string; label: string }[] = [
  { color: ROOT_COLOR, label: 'Fundamental' },
  { color: ROLE_COLOR[3]!, label: '3ª' },
  { color: ROLE_COLOR[5]!, label: '5ª' },
  { color: ROLE_COLOR[7]!, label: '7ª' },
  { color: OTHER_COLOR, label: 'Tensión / otra' },
];

/** 12 fundamentales con ortografía habitual. */
const ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/** Selector de instrumentos (incluye el piano como caso especial). */
const INSTRUMENT_TABS: { id: string; label: string }[] = [
  { id: 'guitar', label: 'Guitarra' },
  { id: 'piano', label: 'Piano' },
  { id: 'violin', label: 'Violín' },
  { id: 'ukelele', label: 'Ukelele' },
  { id: 'bass', label: 'Bajo' },
  { id: 'charango', label: 'Charango' },
];

/* ================================================================== *
 *  Diapasón (mapa de notas)
 * ================================================================== */
const PADX_LEFT = 50;
const PADX_RIGHT = 16;
const PAD_TOP = 18;
const PAD_BOTTOM = 26;
const FRET_W = 48;
const STRING_GAP = 27;
const INLAYS = [3, 5, 7, 9, 12];

type LabelMode = 'note' | 'degree';

export function Fretboard({
  inst,
  highlight,
  labelMode,
  onPlay,
}: {
  inst: StringInstrument;
  highlight: Highlight;
  labelMode: LabelMode;
  onPlay: (p: Pitch) => void;
}) {
  const n = inst.strings.length;
  const nFrets = inst.frets;
  const boardLeft = PADX_LEFT;
  const boardRight = boardLeft + nFrets * FRET_W;
  const width = boardRight + PADX_RIGHT;
  const height = PAD_TOP + (n - 1) * STRING_GAP + PAD_BOTTOM;
  // Cuerda i (0 = grave) se dibuja abajo; la aguda arriba.
  const yOf = (i: number) => PAD_TOP + (n - 1 - i) * STRING_GAP;
  const xFretLine = (f: number) => boardLeft + f * FRET_W;
  const xMarker = (f: number) => (f === 0 ? boardLeft - 20 : boardLeft + (f - 0.5) * FRET_W);

  const markers: React.ReactNode[] = [];
  inst.strings.forEach((open, s) => {
    for (let f = 0; f <= nFrets; f++) {
      const role = highlight.byChroma.get(fretChroma(open, f));
      if (!role) continue;
      const x = xMarker(f);
      const y = yOf(s);
      const fill = roleColor(role);
      const pit = fretPitch(open, f, role.note.accidental < 0);
      markers.push(
        <g
          key={`${s}-${f}`}
          className="fret-dot"
          onClick={() => onPlay(pit)}
        >
          <title>{`${noteToString(role.note)} · grado ${role.label} · cuerda ${noteToString(open)} traste ${f}`}</title>
          <circle cx={x} cy={y} r={12.5} fill={fill} stroke="rgba(0,0,0,0.35)" strokeWidth={role.isRoot ? 2.4 : 1} />
          <text x={x} y={y + 3.6} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="#0a0c12">
            {labelMode === 'degree' ? role.label : noteToString(role.note)}
          </text>
        </g>,
      );
    }
  });

  return (
    <div className="inst-board">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Diapasón de ${inst.label}`}>
        {/* Inlays decorativos */}
        {INLAYS.filter((f) => f <= nFrets).map((f) => (
          <circle key={`in-${f}`} cx={xMarker(f)} cy={height / 2 - PAD_BOTTOM / 2} r={f === 12 ? 4.5 : 4}
            fill="rgba(255,255,255,0.07)" />
        ))}
        {/* Líneas de cuerda */}
        {inst.strings.map((_, i) => (
          <line key={`s-${i}`} x1={boardLeft} x2={boardRight} y1={yOf(i)} y2={yOf(i)}
            stroke="rgba(226,224,255,0.45)" strokeWidth={1 + i * 0.25} />
        ))}
        {/* Trastes (la cejuela, fret 0, más gruesa salvo en violín) */}
        {Array.from({ length: nFrets + 1 }, (_, f) => (
          <line key={`f-${f}`} x1={xFretLine(f)} x2={xFretLine(f)} y1={yOf(n - 1)} y2={yOf(0)}
            stroke={f === 0 ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.2)'}
            strokeWidth={f === 0 && !inst.fretless ? 5 : 1.4}
            strokeDasharray={inst.fretless && f > 0 ? '3 4' : undefined} />
        ))}
        {/* Nombre de la cuerda al aire (a la izquierda) */}
        {inst.strings.map((open, i) => (
          <text key={`ol-${i}`} x={12} y={yOf(i) + 4} fontSize={11.5} fontWeight={600} fill="#9fabb2">
            {noteToString(open)}
          </text>
        ))}
        {/* Números de traste / posición */}
        {INLAYS.filter((f) => f <= nFrets).map((f) => (
          <text key={`fn-${f}`} x={xMarker(f)} y={height - 8} textAnchor="middle" fontSize={11} fill="#9fabb2">
            {f}
          </text>
        ))}
        {markers}
      </svg>
    </div>
  );
}

/* ================================================================== *
 *  Diagrama de acorde (digitación vertical, estilo cifrado)
 * ================================================================== */
const DIAG_ROWS = 4;

export function ChordDiagram({
  inst,
  shape,
  highlight,
  labelMode,
}: {
  inst: StringInstrument;
  shape: ChordShape;
  highlight: Highlight;
  labelMode: LabelMode;
}) {
  const n = inst.strings.length;
  const colGap = 26;
  const rowGap = 28;
  // A la izquierda cabe la etiqueta del traste base («10ªt») sin cortarse.
  const padL = 42;
  const padR = 16;
  const padT = 30; // espacio para las marcas ✕ / o sobre la cejuela
  const padB = 22;
  const width = padL + (n - 1) * colGap + padR;
  const height = padT + DIAG_ROWS * rowGap + padB;
  const xOf = (i: number) => padL + i * colGap;
  const open0 = shape.baseFret <= 1; // ¿el diagrama arranca en la cejuela?
  // En un diagrama movible (cejilla), la fila 1 corresponde a shape.baseFret.
  const rowOf = (fret: number) => (open0 ? fret : fret - shape.baseFret + 1);
  const yOfRow = (row: number) => padT + (row - 0.5) * rowGap;

  // Detección de cejilla: el traste pisado más bajo repetido en ≥2 cuerdas.
  const fretted = shape.frets.filter((f): f is number => f !== null && f > 0);
  const barreFret = fretted.length ? Math.min(...fretted) : 0;
  const barreCols = shape.frets
    .map((f, i) => (f === barreFret ? i : -1))
    .filter((i) => i >= 0);
  const isBarre = barreFret > 0 && barreCols.length >= 3;

  const dots: React.ReactNode[] = [];
  const marks: React.ReactNode[] = [];
  shape.frets.forEach((f, i) => {
    const x = xOf(i);
    if (f === null) {
      marks.push(<text key={`m-${i}`} x={x} y={padT - 9} textAnchor="middle" fontSize={13} fill="#9fabb2">✕</text>);
      return;
    }
    if (f === 0) {
      // Cuerda al aire: solo tiene sentido cuando el diagrama parte de la cejuela.
      if (open0) {
        marks.push(<circle key={`m-${i}`} cx={x} cy={padT - 13} r={4.5} fill="none" stroke="#9fabb2" strokeWidth={1.4} />);
      }
      return;
    }
    // Las cuerdas tapadas por la cejilla se dibujan en la barra, no como punto suelto.
    if (isBarre && f === barreFret && i > barreCols[0]! && i < barreCols[barreCols.length - 1]!) return;
    const role = highlight.byChroma.get(fretChroma(inst.strings[i]!, f));
    const y = yOfRow(rowOf(f));
    const text = role ? (labelMode === 'note' ? noteToString(role.note) : role.label) : '';
    dots.push(
      <g key={`d-${i}`}>
        <circle cx={x} cy={y} r={9.5} fill={role ? roleColor(role) : OTHER_COLOR} stroke="rgba(0,0,0,0.35)" strokeWidth={1} />
        {text && (
          <text x={x} y={y + 3} textAnchor="middle" fontSize={labelMode === 'note' ? 8.5 : 9} fontWeight={700} fill="#0a0c12">
            {text}
          </text>
        )}
      </g>,
    );
  });

  // Texto compacto de la digitación: "x 3 2 0 1 0"
  const tab = shape.frets.map((f) => (f === null ? '✕' : String(f))).join(' ');

  return (
    <div className="chord-diagram">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Diagrama de acorde">
        {/* Cejuela (cuando arranca del aire) o etiqueta de traste base */}
        {open0 ? (
          <line x1={xOf(0)} x2={xOf(n - 1)} y1={padT} y2={padT} stroke="rgba(255,255,255,0.85)" strokeWidth={4} />
        ) : (
          <text x={padL - 13} y={yOfRow(1) + 4} textAnchor="end" fontSize={12} fontWeight={600} fill="#c3ccd2">
            {shape.baseFret}ªt
          </text>
        )}
        {/* Líneas de traste (horizontales) */}
        {Array.from({ length: DIAG_ROWS + 1 }, (_, r) => (
          <line key={`r-${r}`} x1={xOf(0)} x2={xOf(n - 1)} y1={padT + r * rowGap} y2={padT + r * rowGap}
            stroke="rgba(255,255,255,0.18)" strokeWidth={1.2} />
        ))}
        {/* Cuerdas (verticales) */}
        {inst.strings.map((_, i) => (
          <line key={`c-${i}`} x1={xOf(i)} x2={xOf(i)} y1={padT} y2={padT + DIAG_ROWS * rowGap}
            stroke="rgba(255,255,255,0.18)" strokeWidth={1.2} />
        ))}
        {/* Barra de cejilla */}
        {isBarre && (
          <rect
            x={xOf(barreCols[0]!) - 9.5}
            y={yOfRow(rowOf(barreFret)) - 9.5}
            width={xOf(barreCols[barreCols.length - 1]!) - xOf(barreCols[0]!) + 19}
            height={19}
            rx={9.5}
            fill={ROOT_COLOR}
            opacity={0.85}
          />
        )}
        {marks}
        {dots}
      </svg>
      <div className="muted" style={{ fontSize: 12, textAlign: 'center', marginTop: 2, letterSpacing: 1 }}>{tab}</div>
    </div>
  );
}

/* ================================================================== *
 *  Teclado de piano (dos octavas, notas resaltadas por función)
 * ================================================================== */
const PIANO_LO = 48; // C3
const PIANO_HI = 72; // C5
const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

function PianoBoard({ highlight, labelMode, onPlay }: { highlight: Highlight; labelMode: LabelMode; onPlay: (p: Pitch) => void }) {
  const keys = useMemo(() => {
    const out: { midi: number; pitch: Pitch; black: boolean; role: ToneRole | undefined }[] = [];
    for (let m = PIANO_LO; m <= PIANO_HI; m++) {
      const pc = ((m % 12) + 12) % 12;
      const role = highlight.byChroma.get(pc);
      // Ortografía del piano: usa la del acorde/escala si la nota pertenece.
      const pitch = role ? { ...role.note, octave: Math.floor(m / 12) - 1 } : fromMidi(m);
      out.push({ midi: m, pitch, black: BLACK_PCS.has(pc), role });
    }
    return out;
  }, [highlight]);

  return (
    <div className="kbd inst-piano">
      {keys.map((k) => {
        const color = k.role ? roleColor(k.role) : undefined;
        const style: React.CSSProperties = color
          ? k.black
            ? { background: `linear-gradient(180deg, ${color}, ${color})`, boxShadow: `0 0 10px ${color}` }
            : { background: `linear-gradient(180deg, #fff, ${color})` }
          : {};
        return (
          <button
            key={k.midi}
            type="button"
            className={`key ${k.black ? 'black' : 'white'}`}
            style={style}
            onClick={() => onPlay(k.pitch)}
            title={k.role ? `${noteToString(k.pitch)} · grado ${k.role.label}` : noteToString(k.pitch)}
          >
            <span style={k.black ? { display: k.role ? 'block' : 'none', color: '#0a0c12', fontSize: 9, fontWeight: 800 } : undefined}>
              {k.role
                ? (labelMode === 'degree' ? k.role.label : noteToString(k.role.note))
                : (((k.midi % 12) + 12) % 12 === 0 ? noteToString(k.pitch) : '')}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ================================================================== *
 *  Panel principal
 * ================================================================== */
export function InstrumentPanel({ musicKey, onError }: { musicKey: Key; onError?: (m: string) => void }) {
  const player = usePlayer();
  const [mode, setMode] = useState<'chord' | 'scale'>('chord');
  const [rootLabel, setRootLabel] = useState('C');
  const [chordType, setChordType] = useState('major');
  const [scaleType, setScaleType] = useState('major');
  // Empieza en el instrumento que tocas.
  const [instId, setInstId] = useState(() => SECTION_INSTRUMENT[getMyInstrument()].theory);
  const [labelMode, setLabelMode] = useState<LabelMode>('note');

  // Coherencia con la barra superior: al cambiar la tónica/el modo, el panel
  // sigue a la tonalidad (pero puedes explorar libremente después).
  useEffect(() => {
    const found = ROOTS.find((r) => {
      const n = parseNote(r);
      return n && n.letter === musicKey.tonic.letter && n.accidental === musicKey.tonic.accidental;
    });
    if (found) setRootLabel(found);
  }, [musicKey.tonic]);
  useEffect(() => {
    setChordType(musicKey.mode === 'major' ? 'major' : 'minor');
    setScaleType(musicKey.mode === 'major' ? 'major' : 'minor');
  }, [musicKey.mode]);

  const root = useMemo<Note>(() => parseNote(rootLabel) ?? musicKey.tonic, [rootLabel, musicKey.tonic]);
  const theChord = useMemo(() => chord(root, chordType), [root, chordType]);
  const theScale = useMemo(() => scale(root, scaleType), [root, scaleType]);
  const highlight = useMemo<Highlight>(
    () => (mode === 'chord' ? chordHighlight(theChord) : scaleHighlight(theScale)),
    [mode, theChord, theScale],
  );

  const inst = getStringInstrument(instId);
  const shape = useMemo<ChordShape | null>(
    () => (inst && inst.strummable && mode === 'chord' ? suggestChordShape(inst, highlight.rootChroma, theChord.type, highlight) : null),
    [inst, mode, highlight, theChord.type],
  );

  // Alturas concretas de la escala (una octava ascendente desde C4) para oírla.
  const scalePitches = useMemo<Pitch[]>(() => {
    let oct = 4;
    let prev = -1;
    return theScale.notes.map((nt) => {
      const c = chroma(nt);
      if (c <= prev) oct += 1;
      prev = c;
      return { ...nt, octave: oct };
    });
  }, [theScale]);

  const play = (p: Pitch) => player.playPitches([p], 0.7).catch((e) => onError?.(e instanceof Error ? e.message : String(e)));
  const listen = () => {
    if (mode === 'chord') player.playChord(theChord, 1.3).catch((e) => onError?.(e instanceof Error ? e.message : String(e)));
    else player.playNoteSequence(scalePitches, 0.4).catch((e) => onError?.(e instanceof Error ? e.message : String(e)));
  };
  const playShape = () => {
    if (shape) player.playNoteSequence(shape.pitches, 0.28).catch((e) => onError?.(e instanceof Error ? e.message : String(e)));
  };

  const heading =
    mode === 'chord'
      ? `${chordSymbol(theChord)} · ${chordLabel(theChord)}`
      : `${noteToString(root)} ${listScaleTypes().find((s) => s.type === scaleType)?.label ?? scaleType}`;

  return (
    <div className="panel">
      <h2>Instrumentos · acordes y escalas</h2>
      <p className="hint">
        Elige un <strong>acorde</strong> o una <strong>escala</strong> y míralo dibujado sobre el instrumento:
        cada posición se colorea según su <strong>función</strong> (la fundamental en rosa, la 3ª, la 5ª, la 7ª…)
        y lleva escrito el nombre de la nota. Así estudias <strong>las notas que lo forman</strong> y dónde caen
        en el mástil o el teclado — sin buscar en internet. Pincha cualquier nota para oírla.
      </p>

      {/* Selección de acorde / escala */}
      <div className="row gap" style={{ marginBottom: 14, alignItems: 'flex-end' }}>
        <div className="field">
          <label>Qué estudiar</label>
          <div className="seg">
            <button className={mode === 'chord' ? 'active' : ''} onClick={() => setMode('chord')}>Acorde</button>
            <button className={mode === 'scale' ? 'active' : ''} onClick={() => setMode('scale')}>Escala</button>
          </div>
        </div>
        <div className="field">
          <label>{mode === 'chord' ? 'Fundamental' : 'Tónica'}</label>
          <select value={rootLabel} onChange={(e) => setRootLabel(e.target.value)}>
            {ROOTS.map((r) => <option key={r} value={r}>{noteToString(parseNote(r)!)}</option>)}
          </select>
        </div>
        {mode === 'chord' ? (
          <div className="field">
            <label>Tipo de acorde</label>
            <select value={chordType} onChange={(e) => setChordType(e.target.value)}>
              {listChordTypes().map((c) => (
                <option key={c.type} value={c.type}>{c.symbol ? `${c.symbol} · ` : ''}{c.label}</option>
              ))}
            </select>
          </div>
        ) : (
          <div className="field">
            <label>Tipo de escala</label>
            <select value={scaleType} onChange={(e) => setScaleType(e.target.value)}>
              {listScaleTypes().map((s) => <option key={s.type} value={s.type}>{s.label}</option>)}
            </select>
          </div>
        )}
        <button className="btn" onClick={listen}>▶ Escuchar</button>
      </div>

      {/* Selector de instrumento + qué mostrar en cada posición */}
      <div className="row gap" style={{ marginBottom: 14, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div className="seg" style={{ flexWrap: 'wrap' }}>
          {INSTRUMENT_TABS.map((t) => (
            <button key={t.id} className={instId === t.id ? 'active' : ''} onClick={() => setInstId(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="field" style={{ flex: '0 0 auto' }}>
          <label>Mostrar en cada nota</label>
          <div className="seg">
            <button className={labelMode === 'note' ? 'active' : ''} onClick={() => setLabelMode('note')}>Notas</button>
            <button className={labelMode === 'degree' ? 'active' : ''} onClick={() => setLabelMode('degree')}>Grados</button>
          </div>
        </div>
      </div>

      {/* Leyenda de colores por función */}
      <div className="legend" style={{ marginBottom: 12 }}>
        {LEGEND.map((l) => (
          <span className="legend-item" key={l.label}>
            <span className="swatch" style={{ background: l.color }} />
            {l.label}
          </span>
        ))}
      </div>

      {/* Visual del instrumento */}
      {instId === 'piano' ? (
        <PianoBoard highlight={highlight} labelMode={labelMode} onPlay={play} />
      ) : inst ? (
        <div className="inst-stage">
          <div style={{ flex: '1 1 420px', minWidth: 0 }}>
            <Fretboard inst={inst} highlight={highlight} labelMode={labelMode} onPlay={play} />
            {inst.fretless && (
              <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                El violín no tiene trastes: las líneas punteadas marcan las posiciones (semitonos) sobre el diapasón.
              </p>
            )}
          </div>
          {shape && (
            <div style={{ flex: '0 0 auto' }}>
              <p className="muted" style={{ fontSize: 12, margin: '0 0 6px', textAlign: 'center' }}>Digitación sugerida</p>
              <ChordDiagram inst={inst} shape={shape} highlight={highlight} labelMode={labelMode} />
              <button className="btn ghost small" style={{ width: '100%', marginTop: 8 }} onClick={playShape}>
                ▶ Rasguear
              </button>
            </div>
          )}
          {inst.strummable && mode === 'chord' && !shape && (
            <p className="muted" style={{ fontSize: 12 }}>
              No se encontró una digitación compacta de este acorde en este instrumento; usa el mapa de notas como guía.
            </p>
          )}
        </div>
      ) : null}

      {/* Notas que forman el acorde/escala, con su grado */}
      <h3 style={{ marginTop: 20 }}>{heading}</h3>
      <div className="chips">
        {highlight.roles.map((r, i) => (
          <div className="chip" key={i} onClick={() => play({ ...r.note, octave: 4 })} title={`Grado ${r.label}`}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <span className="swatch" style={{ background: roleColor(r), width: 10, height: 10 }} />
              {noteToString(r.note)}
            </span>
            <span className="sub">grado {r.label}</span>
          </div>
        ))}
      </div>

      <div className="explain">
        {mode === 'chord' ? (
          <>
            El acorde <strong>{chordSymbol(theChord)}</strong> se forma con {highlight.roles.length} notas:{' '}
            {highlight.roles.map((r) => `${noteToString(r.note)} (${r.label})`).join(', ')}. En el instrumento
            verás todas las posiciones donde caen esas notas; la <strong>digitación sugerida</strong> es solo una
            forma cómoda de tocarlas juntas — la fundamental marca el nombre del acorde.
          </>
        ) : (
          <>
            La escala <strong>{heading}</strong> tiene {highlight.roles.length} grados:{' '}
            {highlight.roles.map((r) => `${noteToString(r.note)} (${r.label})`).join(', ')}. Localizarlos en el
            mástil te ayuda a improvisar y a entender de dónde salen los acordes de esta tonalidad.
          </>
        )}
      </div>
    </div>
  );
}
