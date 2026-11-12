import { type Chord, chroma, noteToString } from '@imelody/core';

const WHITE_PCS = [0, 2, 4, 5, 7, 9, 11];
const BLACK_PCS: [pc: number, afterWhite: number][] = [[1, 0], [3, 1], [6, 3], [8, 4], [10, 5]];

/**
 * Teclado de dos octavas con las notas del acorde marcadas: la fundamental en lila, el resto
 * en cian. Empieza en la fundamental o justo antes, para que la posición se lea de un vistazo.
 */
export function PianoChord({ chord }: { chord: Chord }) {
  const W = 20;
  const H = 86;
  const octaves = 2;
  const root = chroma(chord.root);
  // Notas de la posición cerrada desde la fundamental, en semitonos sobre el primer Do.
  const steps: number[] = [];
  let last = -1;
  for (const n of chord.notes) {
    let s = chroma(n);
    while (s <= last) s += 12;
    steps.push(s);
    last = s;
  }
  const marked = new Map<number, { label: string; isRoot: boolean }>();
  steps.forEach((s, i) => marked.set(s, { label: noteToString(chord.notes[i]!), isRoot: s % 12 === root }));
  const width = WHITE_PCS.length * octaves * W;
  const whites: JSX.Element[] = [];
  const blacks: JSX.Element[] = [];
  for (let o = 0; o < octaves; o++) {
    WHITE_PCS.forEach((pc, i) => {
      const x = (o * 7 + i) * W;
      const mark = marked.get(o * 12 + pc);
      whites.push(
        <g key={`w${o}${pc}`}>
          <rect x={x} y={0} width={W} height={H} rx={2} className={`piano-key white ${mark ? (mark.isRoot ? 'root' : 'on') : ''}`} />
          {mark && <text x={x + W / 2} y={H - 8} className="piano-label">{mark.label}</text>}
        </g>,
      );
    });
    for (const [pc, after] of BLACK_PCS) {
      const x = (o * 7 + after + 1) * W - W * 0.3;
      const mark = marked.get(o * 12 + pc);
      blacks.push(
        <g key={`b${o}${pc}`}>
          <rect x={x} y={0} width={W * 0.6} height={H * 0.6} rx={2} className={`piano-key black ${mark ? (mark.isRoot ? 'root' : 'on') : ''}`} />
          {mark && <text x={x + W * 0.3} y={H * 0.6 - 6} className="piano-label small">{mark.label}</text>}
        </g>,
      );
    }
  }
  return (
    <svg className="piano-chord" viewBox={`0 0 ${width} ${H}`} width={width} height={H} role="img" aria-label={`Teclas: ${chord.notes.map(noteToString).join(' ')}`}>
      {whites}
      {blacks}
    </svg>
  );
}
