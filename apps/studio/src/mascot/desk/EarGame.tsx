/**
 * Juego de oído de Dyli: suena un intervalo o un acorde y adivinas cuál es entre cuatro opciones. Sonido
 * sintetizado (sin archivos): un timbre suave tipo piano eléctrico. Al acertar Dyli lo celebra; al fallar te
 * dice la respuesta y te deja volver a oírlo.
 */
import { useEffect, useRef, useState } from 'react';
import { mascot } from '../store';

type Kind = 'interval' | 'chord';
const INTERVALS: [string, number][] = [
  ['2ª menor', 1], ['2ª mayor', 2], ['3ª menor', 3], ['3ª mayor', 4], ['4ª justa', 5], ['Tritono', 6],
  ['5ª justa', 7], ['6ª menor', 8], ['6ª mayor', 9], ['7ª menor', 10], ['7ª mayor', 11], ['Octava', 12],
];
const CHORDS: [string, number[]][] = [
  ['Mayor', [0, 4, 7]], ['Menor', [0, 3, 7]], ['Disminuido', [0, 3, 6]], ['Aumentado', [0, 4, 8]],
  ['Maj7', [0, 4, 7, 11]], ['7 (dominante)', [0, 4, 7, 10]], ['m7', [0, 3, 7, 10]], ['sus4', [0, 5, 7]],
];

interface Question {
  kind: Kind;
  notes: number[];
  answer: string;
  options: string[];
}

function shuffle<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j]!, b[i]!];
  }
  return b;
}

function makeQuestion(kind: Kind): Question {
  const root = 55 + Math.floor(Math.random() * 12);
  const pool = kind === 'interval' ? INTERVALS.map(([n, s]) => [n, [0, s]] as [string, number[]]) : CHORDS;
  const [answer, steps] = pool[Math.floor(Math.random() * pool.length)]!;
  const others = shuffle(pool.filter(([n]) => n !== answer)).slice(0, 3).map(([n]) => n);
  return { kind, notes: steps.map((s) => root + s), answer, options: shuffle([answer, ...others]) };
}

let ctx: AudioContext | null = null;
function play(q: Question): void {
  ctx ??= new AudioContext();
  const c = ctx;
  void c.resume();
  const t0 = c.currentTime + 0.05;
  const tone = (midi: number, at: number, dur: number) => {
    const f = 440 * 2 ** ((midi - 69) / 12);
    const g = c.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(0.16, at + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0008, at + dur);
    g.connect(c.destination);
    for (const [mult, amp, type] of [[1, 1, 'triangle'], [2, 0.25, 'sine'], [3, 0.08, 'sine']] as [number, number, OscillatorType][]) {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.value = f * mult;
      const og = c.createGain();
      og.gain.value = amp;
      o.connect(og).connect(g);
      o.start(at);
      o.stop(at + dur + 0.05);
    }
  };
  if (q.kind === 'interval') {
    // Primero una nota y luego la otra (melódico), y después juntas (armónico).
    tone(q.notes[0]!, t0, 0.9);
    tone(q.notes[1]!, t0 + 0.6, 0.9);
    tone(q.notes[0]!, t0 + 1.4, 1.4);
    tone(q.notes[1]!, t0 + 1.4, 1.4);
  } else {
    q.notes.forEach((n, i) => tone(n, t0 + i * 0.18, 1.2));
    q.notes.forEach((n) => tone(n, t0 + q.notes.length * 0.18 + 0.35, 1.6));
  }
}

export function EarGame() {
  const [kind, setKind] = useState<Kind>('interval');
  const [q, setQ] = useState<Question>(() => makeQuestion('interval'));
  const [picked, setPicked] = useState<string | null>(null);
  const [score, setScore] = useState({ ok: 0, total: 0, run: 0 });
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    play(q);
  }, [q]);
  const next = (k = kind) => {
    setPicked(null);
    setQ(makeQuestion(k));
  };
  const pick = (o: string) => {
    if (picked) return;
    setPicked(o);
    const ok = o === q.answer;
    setScore((s) => ({ ok: s.ok + (ok ? 1 : 0), total: s.total + 1, run: ok ? s.run + 1 : 0 }));
    if (ok) mascot.cheer(undefined, 'happy');
    else mascot.react('question');
  };
  return (
    <div className="dyli-ear">
      <div className="dyli-seg">
        {(['interval', 'chord'] as const).map((k) => (
          <button
            key={k}
            className={kind === k ? 'on' : ''}
            onClick={() => {
              setKind(k);
              next(k);
            }}
          >
            {k === 'interval' ? 'Intervalos' : 'Acordes'}
          </button>
        ))}
      </div>
      <button className="dyli-btn ghost" onClick={() => play(q)}>▶ Escuchar</button>
      <div className="dyli-options">
        {q.options.map((o) => (
          <button key={o} className={picked ? (o === q.answer ? 'ok' : o === picked ? 'bad' : '') : ''} onClick={() => pick(o)}>
            {o}
          </button>
        ))}
      </div>
      <div className="dyli-ear-foot">
        <span>
          {score.ok}/{score.total} aciertos{score.run >= 3 ? ` · racha ${score.run}` : ''}
        </span>
        {picked && <button className="dyli-link" onClick={() => next()}>Siguiente →</button>}
      </div>
    </div>
  );
}
