import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeFrame, recommendedFrameSize } from '../analysis/listen.js';
import { chordSymbol } from '../theory/chord.js';
import { analyzeScore } from './analysis.js';
import { ScoreFollower, practiceSteps } from './follower.js';
import { mergeMusicXml, parseMusicXml, repairOmrPages } from './musicxml.js';

/** Piano a dos manos: C – G – Am – F, con un acorde, una ligadura y un silencio. */
function pianoXml(measures: { rh: string; lh: string }[], title = 'Prueba'): string {
  const body = measures
    .map(
      (m, i) => `<measure number="${i + 1}">
      ${i === 0 ? `<attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>100</per-minute></metronome></direction-type><sound tempo="100"/></direction>` : ''}
      ${m.rh}
      <backup><duration>8</duration></backup>
      ${m.lh}
    </measure>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work><work-title>${title}</work-title></work>
  <identification><creator type="composer">Anónimo &amp; amigos</creator></identification>
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
  ${body}
  </part>
</score-partwise>`;
}

const n = (step: string, octave: number, dur: number, staff: number, extra = '', alter = 0) =>
  `<note>${extra}<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch><duration>${dur}</duration><voice>${staff}</voice><staff>${staff}</staff></note>`;
const chordNote = (step: string, octave: number, dur: number, staff: number) => n(step, octave, dur, staff, '<chord/>');
const rest = (dur: number, staff: number) => `<note><rest/><duration>${dur}</duration><voice>${staff}</voice><staff>${staff}</staff></note>`;

const PIECE = pianoXml([
  // C: melodía E-D-C-D y acorde C en la izquierda.
  { rh: n('E', 5, 2, 1) + n('D', 5, 2, 1) + n('C', 5, 2, 1) + n('D', 5, 2, 1), lh: n('C', 3, 8, 2) + chordNote('E', 3, 8, 2) + chordNote('G', 3, 8, 2) },
  // G: nota ligada que sigue sonando.
  { rh: n('D', 5, 4, 1, '<tie type="start"/>') + n('D', 5, 2, 1, '<tie type="stop"/>') + n('B', 4, 2, 1), lh: n('G', 2, 8, 2) + chordNote('D', 3, 8, 2) + chordNote('B', 3, 8, 2) },
  // Am
  { rh: n('C', 5, 2, 1) + n('E', 5, 2, 1) + n('A', 5, 4, 1), lh: n('A', 2, 8, 2) + chordNote('E', 3, 8, 2) + chordNote('C', 4, 8, 2) },
  // F, con un silencio.
  { rh: rest(2, 1) + n('A', 4, 2, 1) + n('C', 5, 4, 1), lh: n('F', 2, 8, 2) + chordNote('C', 3, 8, 2) + chordNote('A', 3, 8, 2) },
]);

describe('MusicXML', () => {
  it('lee notas, tiempos, pentagramas, ligaduras y tempo', () => {
    const score = parseMusicXml(PIECE);
    expect(score.title).toBe('Prueba');
    expect(score.composer).toBe('Anónimo & amigos');
    expect(score.measures).toHaveLength(4);
    expect(score.measures[1]!.start).toBe(4);
    expect(score.measures[0]!.tempo).toBe(100);
    const part = score.parts[0]!;
    expect(part.staves).toBe(2);
    // Mano izquierda del primer compás: C3 E3 G3 a la vez en el tiempo 0.
    const lh0 = part.notes.filter((x) => x.staff === 2 && x.measure === 0).map((x) => [x.midi, x.start]);
    expect(lh0).toEqual([[48, 0], [52, 0], [55, 0]]);
    // La ligadura: la segunda D5 no se vuelve a atacar.
    const tied = part.notes.filter((x) => x.measure === 1 && x.midi === 74);
    expect(tied.map((x) => x.tieStop)).toEqual([false, true]);
    expect(tied[1]!.start).toBe(6);
  });

  it('une páginas sueltas en una sola obra', () => {
    const one = pianoXml([{ rh: n('C', 5, 8, 1), lh: n('C', 3, 8, 2) }]);
    const two = pianoXml([{ rh: n('G', 4, 8, 1), lh: n('G', 2, 8, 2) }, { rh: n('C', 5, 8, 1), lh: n('C', 3, 8, 2) }]);
    const merged = parseMusicXml(mergeMusicXml([one, two]));
    expect(merged.measures.map((m) => m.label)).toEqual(['1', '2', '3']);
    expect(merged.parts[0]!.notes.filter((x) => x.staff === 1).map((x) => [x.midi, x.start])).toEqual([[72, 0], [67, 4], [72, 8]]);
  });
});

describe('desglose', () => {
  it('saca tonalidad, compás, tempo, dificultad y los acordes de cada compás', () => {
    const b = analyzeScore(parseMusicXml(PIECE));
    expect(b.keyName).toBe('Do mayor');
    expect(b.timeSignature).toBe('4/4');
    expect(b.tempo).toBe(100);
    expect(b.measures).toBe(4);
    expect(b.chords.map((c) => (c.chord ? chordSymbol(c.chord) : '—'))).toEqual(['C', 'G', 'Am', 'F']);
    expect(b.progression.map(chordSymbol)).toEqual(['C', 'G', 'Am', 'F']);
    expect(b.difficulty).toBeLessThanOrEqual(2);
    expect(b.fits.find((f) => f.id === 'piano')!.outside).toBe(0);
  });

  it('una partitura real leída de PDF (Pz Violin 1)', () => {
    const xml = readFileSync(new URL('./__fixtures__/pz-violin-1.musicxml', import.meta.url), 'utf8');
    const score = parseMusicXml(xml);
    const b = analyzeScore(score);
    console.log(`Pz Violin 1: ${b.measures} compases, ${b.notes} notas, ${b.keyName}, ${b.timeSignature}, ${b.difficultyText}; acordes: ${b.progression.map(chordSymbol).join(' ')}`);
    expect(b.measures).toBeGreaterThan(20);
    expect(b.notes).toBeGreaterThan(50);
    expect(b.timeSignature).toBe('3/4');
    // Cinco bemoles: Re♭ mayor o Si♭ menor.
    expect(['Re bemol mayor', 'Si bemol menor']).toContain(b.keyName);
    expect(b.fits.find((f) => f.id === 'violin')!.outside).toBe(0);
  });
});

describe('compás mal leído del PDF', () => {
  it('el Minueto en Sol menor de Bach leído como 4/4 se corrige a 3/4', () => {
    const xml = readFileSync(new URL('./__fixtures__/bach-minuet-g-minor.musicxml', import.meta.url), 'utf8');
    const score = parseMusicXml(xml);
    const b = analyzeScore(score);
    console.log(`Bach: ${b.timeSignature}${b.meterCorrected ? ' (corregido)' : ''}, ${b.keyName}; ${b.chords.map((c) => (c.chord ? chordSymbol(c.chord) : '·')).join(' ')}`);
    expect(b.timeSignature).toBe('3/4');
    expect(b.meterCorrected).toBe(true);
    expect(b.keyName).toBe('Sol menor');
    // Cada compás empieza justo donde acaba el anterior, sin tiempos vacíos.
    expect(score.measures[2]!.start).toBe(score.measures[1]!.start + 3);
  });

  it('una partitura bien escrita no se toca', () => {
    expect(parseMusicXml(PIECE).meterCorrected).toBe(false);
  });
});

describe('reparar lo leído de un PDF', () => {
  const violinPage = (clef: string, key: string, notes: string) => `<?xml version="1.0"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>1</divisions>${key}<time><beats>4</beats><beat-type>4</beat-type></time>${clef}</attributes>${notes}</measure></part></score-partwise>`;
  const note = (step: string, octave: number, accidental = '') =>
    `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>1</duration>${accidental}</note>`;

  it('una clave de fa en un violín es una clave de sol mal leída, y una página sin armadura hereda la anterior', () => {
    const page1 = violinPage('<clef><sign>G</sign><line>2</line></clef>', '<key><fifths>2</fifths></key>', note('F', 5) + note('E', 5) + note('D', 5) + note('C', 5));
    // Página 2: clave de fa por error y sin armadura. En la misma línea del pentagrama: F#5 E5 D5 C#5.
    const page2 = violinPage('<clef><sign>F</sign><line>4</line></clef>', '', note('A', 3) + note('G', 3) + note('F', 3) + note('E', 3, '<accidental>sharp</accidental>'));
    const repaired = repairOmrPages([page1, page2], { treble: true });
    const score = parseMusicXml(mergeMusicXml(repaired));
    const midis = score.parts[0]!.notes.map((n) => n.midi);
    // Página 1 tal cual (con su armadura el Fa y el Do son sostenidos solo si el XML lo dice: aquí no).
    expect(midis.slice(4)).toEqual([78, 76, 74, 73]);
  });

  it('sin la pista de clave de sol no toca las claves (un piano sí cambia de clave)', () => {
    const page = violinPage('<clef><sign>F</sign><line>4</line></clef>', '<key><fifths>0</fifths></key>', note('C', 3));
    expect(parseMusicXml(repairOmrPages([page])[0]!).parts[0]!.notes[0]!.midi).toBe(48);
  });
});

describe('práctica con partitura', () => {
  it('pasos por mano: la derecha sola, sin las notas ligadas', () => {
    const score = parseMusicXml(PIECE);
    const right = practiceSteps(score, { staves: [1] });
    expect(right.slice(0, 7).map((s) => s.midis)).toEqual([[76], [74], [72], [74], [74], [71], [72]]);
    const both = practiceSteps(score);
    expect(both[0]!.midis).toEqual([48, 52, 55, 76]);
  });

  const SR = 48000;
  const FRAME = recommendedFrameSize(SR);
  /** Violín con arco: una nota tras otra, cada una con su ataque. */
  function bowedLine(midis: number[], noteSeconds: number): Float64Array {
    const out = new Float64Array(Math.floor((midis.length * noteSeconds + 0.6) * SR));
    midis.forEach((m, k) => {
      const f0 = 440 * Math.pow(2, (m - 69) / 12);
      const start = Math.floor(k * noteSeconds * SR);
      const len = Math.floor(noteSeconds * 0.92 * SR);
      for (let i = 0; i < len; i++) {
        const t = i / SR;
        let v = 0;
        for (let h = 1; h <= 12 && f0 * h < 9000; h++) v += Math.sin(2 * Math.PI * f0 * h * t) / h;
        out[start + i] = 0.08 * v * Math.min(1, t / 0.03);
      }
    });
    return out;
  }
  function run(follower: ScoreFollower, signal: Float64Array) {
    const frame = new Float64Array(FRAME);
    for (let ms = 50; ms < (signal.length / SR) * 1000; ms += 50) {
      const end = Math.floor((ms / 1000) * SR);
      frame.fill(0);
      for (let i = Math.max(0, end - FRAME); i < end; i++) frame[i - (end - FRAME)] = signal[i]!;
      follower.update(analyzeFrame(frame, SR, { instrument: 'violin' }), ms);
    }
  }

  it('avanza nota a nota al tocar bien y cuenta los errores', () => {
    const xml = readFileSync(new URL('./__fixtures__/pz-violin-1.musicxml', import.meta.url), 'utf8');
    const steps = practiceSteps(parseMusicXml(xml)).slice(0, 10);
    expect(steps.every((s) => s.midis.length === 1)).toBe(true);
    const good = new ScoreFollower(steps, { instrument: 'violin' });
    run(good, bowedLine(steps.map((s) => s.midis[0]!), 0.5));
    expect(good.index).toBe(10);
    expect(good.measureStats().reduce((s, m) => s + m.errors, 0)).toBe(0);

    // Una nota equivocada (un semitono arriba) en el tercer paso, y luego la buena.
    const wrongLine = steps.slice(0, 4).map((s) => s.midis[0]!);
    wrongLine.splice(2, 0, wrongLine[2]! + 1);
    const bad = new ScoreFollower(steps, { instrument: 'violin' });
    run(bad, bowedLine(wrongLine, 0.5));
    expect(bad.index).toBe(4);
    expect(bad.hardestMeasures()[0]!.errors).toBe(1);
  });
});
