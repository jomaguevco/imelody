// Casos de paridad de melody/generator, song/drums y song/song.
//
// Ojo: createSong, createSection, duplicateSection, reseedIds y deserializeSong cambian el contador de ids
// del módulo de TS. Aquí NO se llaman al construir los casos (solo durante la ejecución, en el mismo orden
// que Rust), así que los ids que salen son los mismos en los dos.
const LET = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const n = (letter, accidental = 0) => ({ letter, accidental });

// Guion de canción: lo mismo en TS (aquí) y en Rust (src/api/melody_song.rs, "songScript").
// Las secciones se modifican en el orden clave → batería → letra, el orden fijo de los campos en Rust.
function songScript(C, params, ops) {
  let s = C.createSong(params);
  const idAt = (i) => s.sections[i]?.id ?? 'nope';
  for (const op of ops) {
    const [t, ...a] = op;
    if (t === 'sec') {
      let sec = C.createSection(a[0], a[1] ?? undefined);
      if (a[2]) sec = C.setSectionChords(sec, C.progressionFromRomans(s.key, a[2]), a[3] ?? undefined);
      s = C.addSection(s, sec);
    } else if (t === 'dup') s = C.duplicateSection(s, idAt(a[0]));
    else if (t === 'move') s = C.moveInArrangement(s, a[0], a[1]);
    else if (t === 'rmArr') s = C.removeFromArrangement(s, a[0]);
    else if (t === 'append') s = C.appendToArrangement(s, idAt(a[0]));
    else if (t === 'rm') s = C.removeSection(s, idAt(a[0]));
    else if (t === 'key' && s.sections[a[0]]) {
      const { drums, lyrics, ...resto } = s.sections[a[0]];
      s = C.updateSection(s, { ...resto, key: a[1], drums, lyrics });
    } else if (t === 'drums' && s.sections[a[0]]) {
      const { lyrics, ...resto } = s.sections[a[0]];
      s = C.updateSection(s, { ...resto, drums: C.DRUM_PRESETS[a[1]].pattern, lyrics });
    } else if (t === 'lyrics' && s.sections[a[0]]) s = C.updateSection(s, { ...s.sections[a[0]], lyrics: a[1] });
    else if (t === 'melody' && s.sections[a[0]]) {
      const sec = s.sections[a[0]];
      const mel = C.generateMelody({ scale: C.keyScale(C.sectionKey(s, sec)), progression: C.sectionProgression(s, sec), seed: a[1] });
      s = C.updateSection(s, { ...sec, melodies: [...sec.melodies, mel] });
    } else if (t === 'roundtrip') s = C.deserializeSong(C.serializeSong(s));
  }
  return {
    song: s,
    json: C.serializeSong(s),
    beats: C.songBeats(s),
    seconds: C.songSeconds(s),
    arranged: C.arrangedSections(s).map((x) => x.id),
    romans: s.sections.map((x) => C.sectionProgression(s, x).romans),
  };
}

export const extra = {
  songScript: (C) => (params, ops) => songScript(C, params, ops),
  // Una serie de toggles desde un patrón vacío y los golpes resultantes en `dur` pulsos.
  toggleSeq: (C) => (steps, ops, dur) => {
    let p = C.createDrumPattern(steps);
    const trazas = [];
    for (const [v, s] of ops) {
      p = C.toggleDrumHit(p, v, s);
      trazas.push(C.hasDrumHit(p, v, s), C.isDrumPatternEmpty(p));
    }
    return { p, trazas, hits: C.drumHits(p, dur), resized: C.resizeDrumPattern(p, 12), clone: C.cloneDrumPattern(p) };
  },
  // Motivo → transformaciones encadenadas.
  motifChain: (C) => (motif, semis, factor) =>
    C.scaleTime(C.retrogradeMotif(C.invertMotif(C.transposeMotif(motif, semis))), factor),
};

export default (C) => {
  const casos = [];
  const add = (...c) => casos.push(c);
  const tonicas = [];
  for (const l of LET) for (const a of [-1, 0, 1]) tonicas.push(n(l, a));
  const tipos = C.listScaleTypes().map((s) => s.type);

  // ---------------------------------------------------------------- generateMelody
  // Todas las escalas sobre varias tónicas, con semillas distintas.
  let semilla = 1;
  for (const [i, t] of tipos.entries()) {
    for (const tonic of [tonicas[(i * 5) % 21], tonicas[(i * 11 + 3) % 21]]) {
      add('generateMelody', { scale: C.scale(tonic, t), seed: semilla++ });
    }
  }
  // Semillas: muchas, incluidas 0 (→ 1), negativas, enormes y fraccionarias.
  const cMayor = C.scale(n('C'), 'major');
  for (const seed of [0, 1, 2, 3, 7, 42, 99, 123, 1000, 65535, 2 ** 31, 2 ** 32 + 5, -1, -12345, 1.5, 3.99, 1e10]) {
    add('generateMelody', { scale: cMayor, seed });
  }
  for (let seed = 100; seed < 160; seed++) add('generateMelody', { scale: C.scale(tonicas[seed % 21], tipos[seed % tipos.length]), seed });
  // Sin semilla (por defecto 1) y opciones vacías.
  add('generateMelody', { scale: cMayor });
  // Contornos (incluido uno desconocido → 'wave').
  const contornos = ['wave', 'ascending', 'descending', 'arch', 'random', 'zigzag'];
  for (const contour of contornos) for (const seed of [5, 17, 29, 311]) {
    add('generateMelody', { scale: C.scale(n('A'), 'minor'), contour, seed });
    add('generateMelody', { scale: C.scale(n('E', -1), 'dorian'), contour, seed, bars: 8, range: 2 });
  }
  // Densidad, sesgo de grados conjuntos, registro y compás.
  for (const density of [0, 0.1, 0.3, 0.65, 0.9, 1, 1.5, -0.2]) for (const seed of [4, 8]) {
    add('generateMelody', { scale: cMayor, density, seed });
  }
  for (const stepwiseBias of [0, 0.2, 0.5, 0.7, 0.95, 1, 1.3]) for (const seed of [9, 10]) {
    add('generateMelody', { scale: C.scale(n('G'), 'mixolydian'), stepwiseBias, seed });
  }
  for (const centerOctave of [1, 2, 4, 5, 7]) for (const range of [0, 1, 2, 3, -1, -3]) {
    add('generateMelody', { scale: C.scale(n('F', 1), 'minorPentatonic'), centerOctave, range, seed: centerOctave * 10 + range });
  }
  for (const bars of [0, 1, 2, 3, 8, 16, 1.3, 0.25, -2]) for (const beatsPerBar of [2, 3, 4, 5, 6, 7, 2.5, 0.75]) {
    add('generateMelody', { scale: C.scale(n('D'), 'harmonicMinor'), bars, beatsPerBar, seed: Math.round(bars * 13 + beatsPerBar * 7) });
  }
  add('generateMelody', { scale: cMayor, beatsPerBar: 0, bars: 2, seed: 3 });
  // Con progresión: plantillas del catálogo en varias tonalidades, romanos sueltos, progresión vacía.
  const plantillas = C.PROGRESSION_TEMPLATES;
  for (const [i, tpl] of plantillas.entries()) {
    const k = C.key(tonicas[(i * 4) % 21], tpl.mode ?? (i % 2 ? 'minor' : 'major'));
    const prog = C.realizeTemplate(k, tpl);
    add('generateMelody', { scale: C.keyScale(k), progression: prog, seed: 500 + i, bars: Math.max(1, prog.chords.length), contour: contornos[i % 6] });
  }
  const romanos = [['I', 'V', 'vi', 'IV'], ['ii7', 'V7', 'Imaj7'], ['i', 'bVI', 'bIII', 'bVII'], ['I'], ['I', 'IV', 'I', 'V', 'vi', 'iii', 'IV', 'V', 'I']];
  for (const [i, r] of romanos.entries()) for (const mode of ['major', 'minor']) for (const bars of [2, 4, 5]) {
    const k = C.key(tonicas[(i * 7 + 2) % 21], mode);
    add('generateMelody', { scale: C.keyScale(k), progression: C.progressionFrom(k, r), bars, seed: i * 31 + bars, density: 0.5 + i / 10 });
  }
  add('generateMelody', { scale: cMayor, progression: { key: C.key(n('C'), 'major'), chords: [], romans: [] }, seed: 77 });
  // Bordes: escala sin notas, sin escala (TS lanza).
  add('generateMelody', { scale: { tonic: n('C'), type: 'vacía', notes: [], intervals: [] }, seed: 2 });
  add('generateMelody', { seed: 2 });
  // Escalas con notas de octava fija (la paleta la sustituye).
  add('generateMelody', { scale: { tonic: n('C'), type: 'x', notes: [{ letter: 'C', accidental: 0, octave: 9 }, n('B', -1), n('E', 2)], intervals: [] }, seed: 6 });

  // ---------------------------------------------------------------- motivos
  const motivos = [
    [],
    [{ pitch: { letter: 'C', accidental: 0, octave: 4 }, start: 0, duration: 1 }],
    C.generateMelody({ scale: cMayor, seed: 11, bars: 2 }).notes,
    C.generateMelody({ scale: C.scale(n('B', -1), 'bluesMinor'), seed: 12, bars: 2, range: 2 }).notes,
    C.generateMelody({ scale: C.scale(n('F', 1), 'lydian'), seed: 13, bars: 1, centerOctave: 0 }).notes,
    [
      { pitch: { letter: 'E', accidental: -2, octave: 3 }, start: 2.5, duration: 0.5 },
      { pitch: { letter: 'B', accidental: 1, octave: 5 }, start: 3, duration: 1.5 },
      { pitch: { letter: 'G', accidental: 0, octave: -1 }, start: 4.5, duration: 0.25 },
    ],
  ];
  for (const m of motivos) {
    for (const s of [-25, -13, -12, -7, -1, 0, 1, 2, 5, 11, 12, 24]) add('transposeMotif', m, s);
    add('invertMotif', m);
    add('retrogradeMotif', m);
    for (const f of [0, 0.5, 1, 1.5, 2, 3, -1, 1 / 3]) add('scaleTime', m, f);
    for (const [s, f] of [[3, 2], [-5, 0.5], [12, 1]]) add('motifChain', m, s, f);
  }

  // ---------------------------------------------------------------- batería
  add('DRUM_VOICES');
  add('STEPS_PER_BEAT');
  add('DRUM_PRESETS');
  for (const s of [16, 12, 0, 3, 32]) add('createDrumPattern', s);
  const patrones = [
    ...C.DRUM_PRESETS.map((p) => p.pattern),
    { steps: 16, hits: {} },
    { steps: 12, hits: { snare: [3, 9], kick: [0, 6], tom: [11], openhat: [5] } },
    { steps: 16, hits: { hihat: [1, 15], cowbell: [2, 4], kick: [] } },
    { steps: 16, hits: { kick: null, snare: [4] } },
    { steps: 8, hits: { clap: [0, 2, 4, 6, 8, 10], kick: [7, 1] } },
    { steps: 0, hits: { kick: [0] } },
    { steps: -4, hits: { kick: [0] } },
    { steps: 6, hits: { tom: [0, 0.5, 5.75] } },
  ];
  for (const p of patrones) {
    add('cloneDrumPattern', p);
    add('isDrumPatternEmpty', p);
    for (const s of [16, 12, 8, 24, 0]) add('resizeDrumPattern', p, s);
    for (const d of [0, 1, 3.999999, 4, 4.0000005, 5.5, 8, 16, 0.25, -1]) add('drumHits', p, d);
    for (const v of ['kick', 'snare', 'clap', 'hihat', 'openhat', 'tom', 'cowbell']) {
      for (const s of [0, 4, 7]) {
        add('hasDrumHit', p, v, s);
        add('toggleDrumHit', p, v, s);
      }
    }
  }
  add('toggleSeq', 16, [['kick', 0], ['snare', 4], ['kick', 8], ['hihat', 14], ['hihat', 2], ['kick', 0], ['snare', 4]], 8);
  add('toggleSeq', 12, [['tom', 11], ['openhat', 3], ['tom', 13], ['clap', 6], ['tom', 11]], 6);
  add('toggleSeq', 16, [['snare', 4], ['snare', 4]], 4);
  add('toggleSeq', 16, [['cowbell', 1], ['kick', 15], ['kick', 3], ['kick', 9]], 10);
  for (let s = 1; s <= 30; s++) {
    // Toggles pseudoaleatorios deterministas.
    const r = C.createRNG(s);
    const voces = ['kick', 'snare', 'clap', 'hihat', 'openhat', 'tom'];
    const ops = Array.from({ length: 3 + r.int(0, 12) }, () => [r.pick(voces), r.int(0, 15)]);
    add('toggleSeq', [16, 12, 24][s % 3], ops, [4, 7.5, 16][s % 3]);
  }

  // ---------------------------------------------------------------- canción (objetos literales)
  const kC = C.key(n('C'), 'major');
  const kAm = C.key(n('A'), 'minor');
  const kEb = C.key(n('E', -1), 'major');
  const slots = (k, r, beats = 4) => C.progressionFromRomans(k, r).map((chord, i) => ({ chord, beats: Array.isArray(beats) ? beats[i % beats.length] : beats }));
  const sec = (id, type, name, chords, extraCampos = {}) => ({ id, type, name, chords, melodies: [], ...extraCampos });
  const mel = C.generateMelody({ scale: cMayor, seed: 21, bars: 1 });
  const secciones = [
    sec('sec_1', 'intro', 'Intro', slots(kC, ['I', 'IV'], 2)),
    sec('sec_2', 'verse', 'Estrofa', slots(kC, ['I', 'V', 'vi', 'IV'])),
    sec('sec_3', 'chorus', 'Estribillo', slots(kC, ['vi', 'IV', 'I', 'V'], [4, 2, 2, 8]), { melodies: [mel] }),
    sec('sec_4', 'bridge', 'Puente', slots(kAm, ['i', 'iv', 'V7', 'bVI']), { key: kAm }),
    sec('sec_5', 'outro', 'Outro', [], { drums: C.DRUM_PRESETS[1].pattern }),
    sec('sec_6', 'solo', 'Solo', slots(kEb, ['ii7', 'V7', 'Imaj7'], [0.1, 0.2, 0.3]), { key: kEb, drums: { steps: 12, hits: { snare: [3], kick: [0] } }, lyrics: 'La "letra"\ncon\ttabulador y ñ ♪ \u0001' }),
  ];
  const cancion = (over = {}) => ({
    id: 'song_9',
    title: 'Demo',
    artist: 'Alguien',
    key: kC,
    tempo: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    sections: secciones,
    arrangement: ['sec_1', 'sec_2', 'sec_3', 'sec_2', 'sec_3', 'sec_4', 'sec_6', 'sec_5'],
    ...over,
  });
  const canciones = [
    cancion(),
    cancion({ artist: undefined, tempo: 92.5, arrangement: ['sec_3', 'missing', 'sec_3'] }),
    cancion({ sections: [], arrangement: [] }),
    cancion({ key: kAm, tempo: 0, arrangement: ['sec_4', 'sec_6'], createdAt: '2026-01-01', updatedAt: '2026-02-02' }),
    cancion({ sections: [secciones[1], { ...secciones[2], id: 'sec_2' }], arrangement: ['sec_2', 'sec_2'], timeSignature: { numerator: 6, denominator: 8 } }),
    cancion({ tempo: 0.1, arrangement: ['sec_1', null, 'sec_5'] }),
  ];
  for (const s of canciones) {
    add('songBeats', s);
    add('songSeconds', s);
    add('arrangedSections', s);
    add('serializeSong', s);
    add('deserializeSong', JSON.stringify(s));
    for (const x of s.sections) {
      add('sectionBeats', x);
      add('sectionKey', s, x);
      add('sectionProgression', s, x);
      add('updateSection', s, { ...x, name: 'Nuevo' });
    }
    for (const id of ['sec_1', 'sec_2', 'sec_3', 'sec_5', 'nope']) {
      add('removeSection', s, id);
      add('duplicateSection', s, id);
      add('appendToArrangement', s, id);
    }
    for (let i = -2; i <= s.arrangement.length + 1; i++) {
      for (const d of [-1, 1, 0, 2]) add('moveInArrangement', s, i, d);
      add('removeFromArrangement', s, i);
    }
    add('moveInArrangement', s, 0.5, 1);
    add('moveInArrangement', s, 1.5, -1);
    add('removeFromArrangement', s, 0.5);
  }
  // Sección sin nombre (tipo desconocido) y una sin batería al duplicar.
  add('duplicateSection', cancion({ sections: [{ id: 'sec_7', type: 'raro', chords: [], melodies: [] }], arrangement: [] }), 'sec_7');
  add('duplicateSection', cancion({ sections: [{ ...secciones[1], drums: { steps: 16, hits: { cowbell: [1], tom: [2] } } }] }), 'sec_2');
  for (const x of secciones) {
    for (const beats of [undefined, 1, 2.5, 0]) add('setSectionChords', x, C.progressionFromRomans(kEb, ['I', 'vi', 'ii', 'V7']), beats);
    add('setSectionChords', x, []);
  }
  add('sectionBeats', sec('s', 'verse', 'x', []));

  // createSong / createSection (los ids siguen el contador global).
  add('createSong', { title: 'A', key: kC });
  add('createSong', { title: 'B', key: kAm, tempo: 90, artist: 'Yo', timeSignature: { numerator: 3, denominator: 4 } });
  add('createSong', { title: '', key: kEb, tempo: null, timeSignature: null });
  add('createSong', { title: 'C', key: kC, tempo: 0 });
  for (const t of ['intro', 'verse', 'pre-chorus', 'chorus', 'bridge', 'solo', 'outro', 'custom', 'otra']) {
    add('createSection', t);
    add('createSection', t, `Mi ${t}`);
    add('createSection', t, '');
  }
  // reseedIds: sube el contador (también a fraccionario y con prefijos raros); luego más ids.
  const conIds = (songId, ...secIds) => cancion({ id: songId, sections: secIds.map((id) => sec(id, 'verse', 'v', [])), arrangement: [] });
  for (const s of [
    conIds('song_1', 'sec_2'),
    conIds('song_80', 'sec_3'),
    conIds('song_2', 'sec_90.5'),
    conIds('x', 'abc', 'sec_', 'sec_Infinity', 'sec_NaN', 'a_b_95'),
    conIds('song_ 100 ', 'sec_1e2'),
    conIds('song_0x7B', 'sec_0b1111111'),
    conIds('song_1.5e2', 'sec_-500', 'sec_+151'),
  ]) {
    add('reseedIds', s);
    add('createSection', 'verse');
    add('createSong', { title: 'tras reseed', key: kC });
  }
  // deserializeSong: ids altos suben el contador; textos inválidos lanzan.
  add('deserializeSong', JSON.stringify(conIds('song_300', 'sec_250')));
  add('createSection', 'chorus');
  add('deserializeSong', JSON.stringify(cancion(), null, 2));
  add('deserializeSong', '{');
  add('deserializeSong', '');
  add('deserializeSong', '{"id":"song_1"}');
  add('deserializeSong', '[]');

  // Guiones completos (crean, duplican, mueven, serializan, ida y vuelta).
  const P = { title: 'Guion', key: kC, tempo: 100 };
  add('songScript', P, []);
  add('songScript', P, [['sec', 'intro', null, ['I', 'V']], ['sec', 'verse', null, ['I', 'V', 'vi', 'IV']], ['sec', 'chorus', 'Coro', ['IV', 'V', 'iii', 'vi'], 2], ['dup', 1], ['append', 2], ['move', 0, 1], ['roundtrip']]);
  add('songScript', { ...P, key: kAm, artist: 'X', timeSignature: { numerator: 3, denominator: 4 } }, [['sec', 'verse', null, ['i', 'iv', 'V7']], ['key', 0, kEb], ['drums', 0, 2], ['lyrics', 0, 'hola'], ['dup', 0], ['dup', 1], ['rm', 0], ['roundtrip']]);
  add('songScript', P, [['sec', 'raro'], ['dup', 0], ['dup', 5], ['move', 5, -1], ['move', -1, 1], ['rmArr', 0]]);
  add('songScript', P, [['sec', 'verse', null, ['I', 'IV']], ['sec', 'bridge', null, ['vi', 'ii']], ['move', 2, -1], ['append', 0], ['append', 9], ['rmArr', 7], ['roundtrip']]);
  add('songScript', P, [['sec', 'verse', null, ['I', 'V', 'vi', 'IV']], ['melody', 0, 3], ['melody', 0, 4], ['dup', 0], ['drums', 1, 0], ['roundtrip']]);
  for (let s = 1; s <= 25; s++) {
    const r = C.createRNG(1000 + s);
    const tiposSec = ['intro', 'verse', 'pre-chorus', 'chorus', 'bridge', 'solo', 'outro', 'custom'];
    const rs = [['I', 'V', 'vi', 'IV'], ['ii', 'V', 'I'], ['vi', 'IV', 'I', 'V'], ['I', 'bVII', 'IV']];
    const ops = [];
    for (let i = 0; i < 2 + r.int(0, 3); i++) ops.push(['sec', r.pick(tiposSec), null, r.pick(rs), r.pick([1, 2, 4])]);
    for (let i = 0; i < 4 + r.int(0, 6); i++) {
      const t = r.pick(['dup', 'move', 'rmArr', 'append', 'rm', 'key', 'drums', 'melody', 'roundtrip']);
      if (t === 'move') ops.push([t, r.int(-1, 6), r.pick([-1, 1])]);
      else if (t === 'rmArr') ops.push([t, r.int(0, 6)]);
      else if (t === 'key') ops.push([t, r.int(0, 3), C.key(r.pick(tonicas), r.pick(['major', 'minor']))]);
      else if (t === 'drums') ops.push([t, r.int(0, 3), r.int(0, 3)]);
      else if (t === 'melody') ops.push([t, r.int(0, 3), r.int(1, 999)]);
      else if (t === 'roundtrip') ops.push([t]);
      else ops.push([t, r.int(0, 4)]);
    }
    add('songScript', { title: `G${s}`, key: C.key(r.pick(tonicas), r.pick(['major', 'minor'])), tempo: r.pick([60, 96, 120, 133.33]) }, ops);
  }
  return casos;
};
