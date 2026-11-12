import { type Chord, chroma, noteToString } from '@imelody/core';

/** Cuerdas al aire de un bajo de 4 cuerdas (Mi1, La1, Re2, Sol2), de grave a agudo, en semitonos. */
const OPEN = [4, 9, 2, 7];
const NAMES = ['Mi', 'La', 'Re', 'Sol'];
const FRETS = 5;

export interface BassPosition {
  string: number;
  fret: number;
  role: 'R' | '5' | '8';
}

/**
 * Dónde caen la raíz, la quinta y la octava de un acorde en un bajo de 4 cuerdas, en la forma que
 * usa un bajista para acompañar: la raíz en la cuerda de Mi o de La (la que quede más abajo en el
 * mástil), la quinta en la cuerda siguiente dos trastes más arriba (uno en los disminuidos, tres en
 * los aumentados) y la octava dos cuerdas más arriba y dos trastes más.
 */
export function bassShape(chord: Chord): BassPosition[] {
  const r = chroma(chord.root);
  const tones = chord.notes.map((n) => (chroma(n) - r + 12) % 12);
  const fifth = tones.includes(7) ? 7 : tones.includes(6) ? 6 : tones.includes(8) ? 8 : 7;
  const fE = (r - OPEN[0]! + 12) % 12;
  const fA = (r - OPEN[1]! + 12) % 12;
  const onE = fE <= fA;
  const string = onE ? 0 : 1;
  const fret = onE ? fE : fA;
  return [
    { string, fret, role: 'R' },
    { string: string + 1, fret: fret + (fifth - 5), role: '5' },
    { string: string + 2, fret: fret + 2, role: '8' },
  ];
}

/** La guía de bajo de un acorde: raíz, quinta y octava en el mástil, y la raíz del siguiente. */
export function BassGuide({ chord, next }: { chord: Chord; next?: Chord | null }) {
  const shape = bassShape(chord);
  const lo = Math.max(0, Math.min(...shape.map((p) => p.fret)) - 1);
  const from = lo === 0 ? 0 : lo;
  const W = 220;
  const H = 104;
  const left = 30;
  const top = 14;
  const fw = (W - left - 10) / FRETS;
  const sh = (H - top - 18) / 3;
  const y = (s: number) => top + (3 - s) * sh;
  const x = (f: number) => left + (f - from - 0.5) * fw;
  const nextRoot = next ? bassShape(next)[0]! : null;
  const rootName = noteToString(chord.root);
  const fifthNote = chord.notes.find((n) => ((chroma(n) - chroma(chord.root) + 12) % 12) >= 6 && ((chroma(n) - chroma(chord.root) + 12) % 12) <= 8);
  return (
    <div className="bass-guide">
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Guía de bajo de ${rootName}`}>
        {from === 0 && <rect x={left - 3} y={top - 2} width={3} height={3 * sh + 4} fill="var(--text)" />}
        {Array.from({ length: FRETS + 1 }, (_, k) => (
          <line key={k} x1={left + k * fw} x2={left + k * fw} y1={top} y2={top + 3 * sh} stroke="var(--border-soft)" strokeWidth={1.5} />
        ))}
        {[0, 1, 2, 3].map((s) => (
          <g key={s}>
            <line x1={left} x2={W - 10} y1={y(s)} y2={y(s)} stroke="var(--muted)" strokeWidth={1 + (3 - s) * 0.5} />
            <text x={4} y={y(s) + 4} fontSize={10} fill="var(--muted)">{NAMES[s]}</text>
          </g>
        ))}
        {from > 0 && <text x={left + fw / 2} y={H - 3} fontSize={10} textAnchor="middle" fill="var(--muted)">{from + 1}.º</text>}
        {shape.map((p) => {
          const open = p.fret === 0;
          const cx = open ? left - 12 : x(p.fret);
          return (
            <g key={p.role}>
              <circle cx={cx} cy={y(p.string)} r={9} fill={p.role === 'R' ? 'var(--accent)' : p.role === '5' ? 'var(--accent-cyan)' : 'transparent'} stroke={p.role === '8' ? 'var(--accent)' : 'none'} strokeWidth={2} />
              <text x={cx} y={y(p.string) + 4} fontSize={10} fontWeight={700} textAnchor="middle" fill={p.role === '8' ? 'var(--accent)' : '#1d1407'}>{p.role}</text>
            </g>
          );
        })}
      </svg>
      <div className="bass-guide-legend">
        <span><strong>R</strong> raíz {rootName} · cuerda de {NAMES[shape[0]!.string]}, traste {shape[0]!.fret}</span>
        {fifthNote && <span><strong>5</strong> quinta {noteToString(fifthNote)}</span>}
        <span><strong>8</strong> octava</span>
        {next && nextRoot && <span className="muted">Luego: {noteToString(next.root)} (cuerda de {NAMES[nextRoot.string]}, traste {nextRoot.fret})</span>}
      </div>
    </div>
  );
}
