// Casos de paridad de theory/* y melody/random.
const LET = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

export const extra = {
  rngSeq: (C) => (seed, n) => {
    const r = C.createRNG(seed);
    return Array.from({ length: n }, () => r.next());
  },
  rngOps: (C) => (seed, w) => {
    const r = C.createRNG(seed);
    return [r.int(-3, 9), r.weighted(w), r.chance(0.5), r.int(0, 100), r.weighted(w)];
  },
};

export default (C) => {
  const casos = [];
  const add = (...c) => casos.push(c);

  const notas = [];
  for (const l of LET) for (const a of [-2, -1, 0, 1, 2]) notas.push({ letter: l, accidental: a });
  const alturas = notas.flatMap((n, i) => [{ ...n, octave: (i % 7) - 1 }, { ...n, octave: 4 }]);
  const textos = ['C', 'c#4', 'Gb', 'Bbb', 'A♯5', 'E𝄫2', 'Fx', 'F##-1', ' D3 ', 'H', 'C#b', '', 'Cb10', 'bb', 'G♭♭', '\u0085C4', '﻿D '];
  const ivTextos = ['P5', 'M3', 'm7', 'A4', 'd5', 'P8', 'M9', '-m3', 'AA2', 'dd7', 'M5', 'P3', 'm13', 'P15', 'x'];
  const calidades = ['P', 'M', 'm', 'A', 'd', 'AA', 'dd'];
  const ivs = [];
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, -3, -5, 0]) for (const q of calidades) {
    try {
      ivs.push(C.fromQuality(n, q));
    } catch {
      /* calidad no válida: la prueba fromQuality lo cubre */
    }
    add('fromQuality', n, q);
  }

  for (const t of textos) add('parseNote', t);
  for (const n of notas) {
    add('chroma', n);
    add('noteToString', n);
    add('noteToAscii', n);
    add('letterIndex', n);
    add('fifths', n);
    add('isPitch', n);
  }
  add('noteToString', { letter: 'C', accidental: 3 });
  add('noteToAscii', { letter: 'B', accidental: -3, octave: 2 });
  for (const p of alturas) {
    add('toMidi', p);
    add('toFrequency', p);
    add('toFrequency', p, 432);
    add('noteToString', p);
  }
  for (let m = -5; m < 130; m += 7) add('fromMidi', m), add('fromMidi', m, true);
  for (let s = -9; s < 16; s += 4) add('letterAt', s);
  add('isEnharmonic', notas[3], notas[7]);
  add('isSameNote', alturas[0], alturas[0]);
  add('isSameNote', alturas[0], alturas[1]);
  add('isSameNote', notas[2], alturas[2]);

  for (const t of ivTextos) add('parseInterval', t);
  for (const iv of ivs) {
    add('intervalNumber', iv);
    add('intervalQuality', iv);
    add('intervalName', iv);
    add('negateInterval', iv);
  }
  add('addIntervals', ivs[3], ivs[9]);
  add('INTERVALS');
  for (let i = 0; i < notas.length; i += 3) {
    for (let j = 0; j < ivs.length; j += 5) {
      add('transpose', notas[i], ivs[j]);
      add('transpose', alturas[i], ivs[j]);
    }
  }
  for (let i = 0; i < alturas.length; i += 5) add('intervalBetween', alturas[i], alturas[(i * 7 + 3) % alturas.length]);

  const tipos = C.listScaleTypes().map((t) => t.type);
  add('listScaleTypes');
  const tonicas = notas.filter((_, i) => i % 3 === 1);
  for (const t of tonicas) for (const ty of tipos) add('scale', t, ty);
  add('scale', notas[0], 'inventada');
  const escalas = tonicas.slice(0, 6).flatMap((t) => tipos.slice(0, 8).map((ty) => C.scale(t, ty)));
  for (const [i, s] of escalas.entries()) {
    add('scaleChromas', s);
    add('scaleToString', s);
    add('scaleContains', s, notas[(i * 3) % notas.length]);
    add('scaleDegreeOf', s, notas[(i * 5) % notas.length]);
    add('scaleNoteAtDegree', s, (i % 15) - 4);
  }

  const tiposAcorde = C.listChordTypes().map((t) => t.type);
  add('listChordTypes');
  const acordes = [];
  for (const r of tonicas) for (const ty of tiposAcorde) {
    add('chord', r, ty);
    acordes.push(C.chord(r, ty));
  }
  add('chord', notas[0], 'nada');
  for (const [i, c] of acordes.entries()) {
    if (i % 3 === 0) {
      add('chordSymbol', c);
      add('chordToString', c);
      add('chordLabel', c);
      add('invert', c, (i % 7) - 2);
      add('voicing', c);
      add('voicing', c, 2);
      add('chordHighlight', c);
    }
  }
  add('withBass', acordes[1], notas[9]);
  add('chordSymbol', C.withBass(acordes[1], notas[9]));
  add('chordSymbol', C.withBass(acordes[1], acordes[1].root));
  const cifrados = ['C', 'Cmaj7', 'F#m7b5', 'Bb13', 'G/B', 'Dm/F', 'Eb°7', 'Asus', 'C5', 'Am(add9)', 'xyz', 'H7', 'cm', 'C/', ' A7 ', 'Db△7', 'E-7', 'G+', 'Gbb', 'C/e', 'F♯ø', 'Bbm9', '\u0085C', 'G7 '];
  for (const s of cifrados) add('parseChordSymbol', s);
  const grupos = [
    ['C', 'E', 'G'], ['A', 'C', 'E'], ['C', 'E', 'G', 'A'], ['G', 'B', 'D', 'F'], ['C', 'F', 'G'], ['D', 'F', 'Ab', 'B'],
    ['C', 'E'], ['E', 'G', 'C'], ['C', 'D', 'E'], ['F#', 'A#', 'C#', 'E'], ['C', 'G'], ['B', 'D', 'F', 'A'], ['C'],
  ].map((g) => g.map((t) => C.parseNote(t)));
  for (const g of grupos) add('detectChords', g);

  const keys = [];
  for (const t of tonicas) for (const m of ['major', 'minor']) keys.push(C.key(t, m));
  for (const k of keys) {
    add('key', k.tonic, k.mode);
    add('keySignature', k);
    add('keyAccidentals', k);
    add('keyScale', k);
    add('relativeKey', k);
    add('parallelKey', k);
    add('diatonicChords', k);
    add('diatonicChords', k, true);
    add('keyToString', k);
    add('keyContains', k, notas[11]);
    add('positionOfKey', k);
    add('neighborKeys', k);
    add('circleDistance', k, keys[3]);
    add('borrowedChords', k);
    add('secondaryDominants', k);
  }
  add('circleOfFifths');
  add('circleToString');
  for (const n of [0, 1, -1, 5, -6, 13]) add('fifthsAway', notas[12], n);

  const romanos = ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°', 'V7', 'ii7', 'Imaj7', 'bVII', 'bVI', 'bIII', '#iv°', 'V/V', 'ii/IV', 'V7/vi', 'iiø7', 'i(maj7)', 'i6', 'iv6', 'I7', 'bII', 'II7', 'III', 'v7', 'IVmaj7', 'vii', 'X', 'bbVII', 'V9', 'Iadd9', 'V13', 'I7+', 'I5', 'Isus4', 'ivm7', 'IIIaug', 'iim7b5', '  V  ', 'V/', 'Vsus2', 'vi9', 'Imaj9', 'VII11'];
  for (const k of keys.slice(0, 8)) {
    for (const r of romanos) add('chordFromRoman', k, r);
    add('progressionFromRomans', k, romanos);
    const cs = C.progressionFromRomans(k, romanos);
    for (const c of cs) add('romanNumeralOf', k, c);
    add('romansFromProgression', k, acordes.slice(0, 40));
    for (const c of acordes.slice(0, 60)) add('chordFunction', k, c);
    for (const n of notas.slice(0, 20)) add('harmonizeNote', k, n), add('harmonizeNote', k, n, true);
    add('harmonizeMelody', k, notas.slice(0, 18));
    add('harmonizeMelody', k, notas.slice(10, 30), true);
    add('voiceLeadingDistance', cs[0], cs[3]);
  }

  add('PROGRESSION_TEMPLATES');
  add('PRACTICE_TEMPLATE');
  add('FUNCTION_LABEL');
  add('progressionGenres');
  for (const k of keys.slice(0, 6)) {
    add('suggestProgressions', k);
    add('suggestProgressions', k, { mood: 'sad' });
    add('suggestProgressions', k, { genre: 'jazz', mood: 'jazzy' });
    add('suggestProgressions', k, { genre: 'nada' });
    for (const t of C.PROGRESSION_TEMPLATES.slice(0, 60)) {
      const p = C.realizeTemplate(k, t);
      add('detectCadence', p);
      add('explainNextChords', p);
      add('suggestNextChords', p);
      add('progressionToString', p);
    }
    add('realizeTemplate', k, C.PROGRESSION_TEMPLATES[4]);
    add('progressionFrom', k, ['I', 'V', 'vi', 'IV']);
    add('explainNextChords', C.progressionFrom(k, []));
    add('detectCadence', C.progressionFrom(k, ['ii', 'V', 'vi']));
  }

  add('STRING_INSTRUMENTS');
  for (const id of ['guitar', 'ukelele', 'bass', 'charango', 'violin', 'piano']) add('getStringInstrument', id);
  const inst = C.STRING_INSTRUMENTS;
  for (const s of inst[0].strings) for (const f of [0, 3, 12, 15]) add('fretChroma', s, f), add('fretPitch', s, f), add('fretPitch', s, f, true);
  for (const iv of ivs) add('degreeSymbol', iv);
  for (const s of escalas.slice(0, 20)) add('scaleHighlight', s);
  for (const [i, c] of acordes.entries()) {
    if (i % 4 !== 0) continue;
    const h = C.chordHighlight(c);
    for (const ins of inst) {
      if (i % 8 === 0) add('findChordShape', ins, h);
      add('suggestChordShape', ins, C.chroma(c.root), c.type, h);
    }
    add('suggestChordShape', inst[0], null, c.type, h);
  }
  for (let r = 0; r < 12; r++) for (const t of ['major', 'minor', 'dominant7', 'minor7', 'major7', 'sus4', 'power', 'major6', 'sus2', 'diminished']) {
    add('libraryFrets', 'guitar', r, t);
    add('libraryFrets', 'ukelele', r, t);
    add('guitarShapesFor', r, t);
    add('rankGuitarShapes', r, t, [40 + r, 52 + r, 55]);
    add('rankGuitarShapes', r, t, []);
  }
  add('libraryFrets', 'bass', 0, 'major');
  add('guitarFretsToMidi', [null, 3, 2, 0, 1, 0]);
  add('shapeFromFrets', inst[0], [null, 3, 2, 0, 1, 0], C.chordHighlight(acordes[0]));
  add('shapeFromFrets', inst[0], [null, 3, 2], C.chordHighlight(acordes[0]));
  add('shapeFromFrets', inst[1], [null, null, null, null], C.chordHighlight(acordes[0]));

  for (const seed of [1, 0, 42, -7, 123456789, 4294967297, 3.7]) {
    add('rngSeq', seed, 25);
    add('rngOps', seed, [1, 0, 3, -2, 5]);
  }
  add('rngOps', 9, [0, 0]);
  return casos;
};
