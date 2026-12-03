// Casos de paridad de songs/songbook.ts, songs/chordSheet.ts y songs/structure.ts.
export const extra = {
  // Leer un cifrado y volver a escribirlo (con transporte opcional por transposeSymbol): así el
  // texto de salida usa el objeto que sale del TS tal cual (p. ej. capo = Infinity).
  sheetTextRoundTrip: (C) => (text, semis) => {
    const sheet = C.parseChordSheet(text);
    const t = semis == null ? undefined : (s) => C.transposeSymbol(s, semis);
    return [C.chordSheetToText(sheet, t), C.chordSheetToChordPro(sheet, t), C.chordSheetSections(sheet), C.chordSheetChordCount(sheet)];
  },
};

const SHEETS = [
  '',
  '   \n\n  ',
  'C G Am F',
  'Hola mundo\nsin acordes',
  // Acordes sobre la letra, con título, metadatos y secciones.
  'De música ligera - Soda Stereo\n\nTono: Am\nCapo: 2\nTempo: 120\n\n[Intro]\nAm  F  C  G\n\n[Verso 1]\nAm         F\nEllo me sobrevuela\n     C          G\nLa luna en mi mano\n\nCoro:\nAm   F   C   G\nDe aquel amor de música ligera\n\nPuente\nDm7    E7(b9)   |  %  |\nOutro: Am F C G x2',
  'Canción\nAutor\n\nC       G\nUna línea\n\nEstribillo x2\nF  C\nOtra',
  'Título suelto\n\nC G\nletra',
  // Cifrado latino y acentos unicode.
  'Tonalidad: Rem\nCejilla en el 3\n\nRem     Sib/Re   La7\nHoy te vi llegar\nDo#m  Fa♯m7  Si♭  Solmaj7\ny no sé',
  'Estrofa\nDo  Sol  Lam  Fa\nCanto  de  la  tierra\nREFRÁN\nC♯ D♭ E♭m7 F♯/A♯\nNa na na',
  // Espaciado raro: tabuladores, CRLF, espacios al final, líneas vacías múltiples.
  '\tAm\tG\r\nletra con\ttab   \r\n\r\n\r\n   C     G7   \r\n   final  ',
  // Acordes desconocidos mezclados (la línea no es de acordes).
  'Am  Xyz  G\nesto es letra\nH7  Cmaj13  G\nmás letra',
  // Fichas de relleno.
  '| C | G | Am | F |\n||: Dm :|| x2\nC - G - Am\nN.C.  C\n(G)  Am*  ...',
  // Encabezados variados.
  '[Chorus]\nC G\nla la\n[Verse 2]\nD A\nlo lo\n(Pre-coro)\nE\nle\nINTERLUDIO\nF\nCoda.\nG\nSolo quiero bailar\nBridge x3\nA',
  // ChordPro.
  '{title: Mi canción}\n{artist: Yo}\n{subtitle: Otro}\n{key: Do}\n{capo: 3}\n{tempo: 96}\n# comentario\n\n{start_of_verse}\n[Am]Hoy te [F]vi pa[C]sar\n[G]\n{end_of_verse}\n\n{soc: Estribillo final}\n[C]La [G/B]la [Am7(b5)]la\n{eoc}\n{c: Puente 2}\n[Dm]Puen[E7]te\n{comment: Notas raras}\n[Xx]no es [C]acorde\n{sob}\n[F]x\n{eob}\n{start_of_tab}\ne|---\n{end_of_tab}\n{ci: Coro}\n[C]ok\n{unknown: x}',
  '[Am]Solo [G]dos acordes',
  '[C]uno solo\nsigue',
  '  {t:Título corto}\n{st: Sub}\n{capo: 0}\n{tempo: abc}\n[C]a\n\n[G]b\n\nCoro\n[F]c',
  '{title: Infinito}\n{capo: Infinity}\n{tempo: 0x10}\n[C]a',
  '{title}\n{key: H}\n[C]a[ D ]b[Em7]',
  'Texto\r{comment: Coro}\r[C]a',
  // Unicode: acentos, ñ, emoji (BMP para posiciones).
  '{title: Canción ñandú}\n[Am]Corazón [F]árbol [C]niño ☀ [G]sol',
  'Am     F\nCorazón ☀ árbol\nC\n¡Olé!',
  // Metadatos con formatos variados.
  'Key = G#m\nCAPO 5\nBPM 90\n\nG#m  E\nletra',
  'Tono: Xyz\nCejilla: sin\nTempo: 7\n\nC\nla',
  // Línea «Intro: …» con acordes y encabezado que no es acorde.
  'Intro: C G Am F\nEstrofa: hola que tal\n[Final]: C G',
  'Pre coro 2\nC\nla\nPre-Chorus\nG\nle\nchorus (x2)\nF\nlu',
  // Título con guiones.
  'Bella ciao — Tradicional\n\nAm\nUna mattina',
  'Solo una línea - sin más',
  // Fuera del plano básico (posiciones en unidades UTF-16).
  '[C]🎸 guitarra [G]sí [Am]𝄞',
  'C    G     Am\n🎸🎸 letra 𝄞 más',
];

const CHORD_TOKENS = [
  'C', 'Am', 'F#m7b5', 'D/F#', 'Bb', 'Cmaj7', 'Cmin', 'Cmin7', 'Cmi', 'Cmi7', 'Cmin9', 'Cminor', 'Cm(add9)', 'C(add9)',
  'Esus4', 'G7sus4', 'A7b9', 'A7#9', 'C°', 'Cº7', 'Cø', 'C+', 'C-7', 'CΔ7', 'C69', 'C6/9', 'Cadd9no3', 'C7omit5',
  'Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si', 'Rem', 'Sol7', 'La#m', 'Sib/Re', 'Do♯m7', 'Si♭maj7', 'Fa/La', 'Mim7', 'Solmi',
  'C♯', 'D♭', 'E♭m7', 'F♯/A♯', 'G/B♭', 'Am*', 'Am**', '(G)', '((G))', '(Am7)', ' Em ', '', '*', 'H', 'Xyz', 'c', 'am',
  'Cmaj7(#11)', 'Csus2sus4', 'C7(b9,#11)', 'C(add9)(b13)', 'C7b9b13#11', 'Cmaj13', 'Cmaj7#11b9b13', 'Cdim7', 'Caug',
  'DO', 'do', 'Lab', 'Re#', 'Mi7/Sol#', 'C/E', 'C/e', 'C/H', 'Am/G#', 'C ', '﻿C', 'Cm7(b5)', 'C (b5)',
];

const HEADINGS = [
  'Coro', 'Coro:', 'coro 2', 'CORO 2', '[Chorus]', '[Verse 1]', '(Estribillo)', 'Estrofa 3 x2', 'Chorus (x2)', 'Chorus x 2',
  'Verso', 'Verses', 'Puente', 'Bridge:', 'Intro', 'Introducción', 'introduccion', 'Outro', 'Final', 'Coda.', 'Ending',
  'Solo', 'Solo quiero bailar', 'Interludio', 'Interlude 2', 'Instrumental', 'Riff', 'Pre-coro', 'Pre coro', 'Precoro',
  'Pre-Chorus 2', 'Refrán', 'Refran', 'Refrain', 'Couplet', '', '   ', 'Coro con una letra muy larga de más de treinta', 'Hola',
  '[Coro]:', '  [Puente]  ', '(Intro):', 'Estribillo 12', 'Coro 2 x3', 'Coróo', 'Estrofaaa', '[[Coro]]',
];

const LINES = [
  'C G Am F', '  C   G  ', 'Am Xyz', '| C | G |', '||: C :||', 'C - G', 'x2', 'C x2', '2x C', 'C (x2)', 'C (2x)', 'N.C.', 'n.c',
  '(N.C.) C', '% C', 'C ...', 'C ~ G', 'Intro: C G', 'intro C G', 'Solo: Am', 'Riff E5 G5', 'Final: C', 'Hola mundo', '',
  '   ', '|', 'C/G', 'Do Re Mi', 'Do re mi fa', 'Instrumental', '\tC\tG', 'C G', 'C G', 'C\u0085G', 'C﻿G',
];

const PROGRESSIONS = [
  [],
  ['C'],
  ['C', 'G', 'Am'],
  ['C', 'G', 'Am', 'F'],
  ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'],
  ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'Dm', 'G', 'C', 'C'],
  ['Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G7', 'Am', 'F', 'C', 'G', 'Dm7', 'E7', 'Am', 'Am', 'Dm7', 'E7', 'Am', 'Am', 'Am', 'F', 'C', 'G'],
  ['C', 'C', 'C', 'C', 'C', 'C', 'C', 'C'],
  ['C G', 'Am F', 'C G', 'Am F', 'C G', 'Am F', 'Dm G', 'C'],
  ['', 'C', '', 'C', 'G', '', 'G', 'C'],
  ['Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'C', 'D', 'Em', 'Em', 'C', 'D', 'G', 'G', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D'],
  ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'A', 'B', 'C', 'D', 'E'],
  ['Dm7 Dm', 'G7', 'Cmaj7', 'Cmaj7', 'Dm7', 'G7', 'C', 'C', 'Dm', 'G', 'Cmaj7 C6', 'C'],
  ['F', 'Bb', 'C', 'F', 'F', 'Bb', 'C', 'F', 'Bb', 'Bb', 'F', 'F', 'C', 'Bb', 'F', 'C'],
];

export default (C) => {
  const casos = [];
  const add = (...c) => casos.push(c);

  // songbook: el catálogo y cada función sobre cada canción.
  add('SONGBOOK');
  const compases = new Set();
  for (const song of C.SONGBOOK) {
    add('songChords', song);
    add('songChordSymbols', song);
    add('songTimeline', song);
    add('songMelody', song);
    add('sectionsToText', song.sections);
    add('parseSectionsText', C.sectionsToText(song.sections));
    const bars = song.sections.flatMap((s) => Array.from({ length: s.repeat ?? 1 }, () => s.bars).flat());
    add('playableSong', bars);
    add('suggestCapo', C.songChordSymbols(song));
    add('suggestCapo', bars.flatMap((b) => b.split(' ')), 3);
    for (const b of song.sections.flatMap((s) => s.bars)) compases.add(b);
  }
  for (const b of compases) add('simplifyBar', b);
  const base = C.SONGBOOK[0];
  add('songMelody', { ...base, melody: 'C4 D#4:0.5 Eb4:1.5 | R:2 B-1 | G9:0x2 A4:1e-1 | | C4: R' });
  add('songMelody', { ...base, melody: 'C4 H4' });
  add('songMelody', { ...base, melody: 'C4:abc C10' });
  add('songMelody', { ...base, melody: '' });
  add('songTimeline', { ...base, beats: 3, sections: [{ name: 'A', bars: ['C G Am', '', 'F'], repeat: 2 }, { name: 'B', bars: ['  C   G  '], repeat: 0 }] });
  add('songChords', { ...base, sections: [{ name: 'A', bars: ['C C7 C7 Cm Xx Am/G A Am  Bbm Bbm7', 'c#m C#m'] }] });
  add('songChordSymbols', { ...base, sections: [{ name: 'A', bars: ['C\tG  C', 'Am'] }, { name: 'B', bars: ['G', ''] }] });

  for (const t of [
    '', 'C G | Am F', 'Verso: C G | Am F x2', 'Coro: F C | G | x3\n\nPuente: Dm | E7 ×2\r\n: C | G', 'C  Xx | H7 Am | Xx',
    'Intro:C|G|\n  Final : C G Am F  X4  ', 'x2', 'Nombre: | | ', 'A: C | G x02\nB: Am x1', 'Muchos: C x99999999999999999999',
    'Parte: C/x | Do | G7sus4', 'a:b:c C', ':C G', ' \t \n\t',
  ]) add('parseSectionsText', t);
  add('sectionsToText', []);
  add('sectionsToText', [{ name: 'A', bars: ['C', 'G'], repeat: 2.5 }, { name: '', bars: [] , repeat: 1 }, { name: 'B', bars: ['Am F'], repeat: 0 }]);

  // timedBars y barsFromChordTimes.
  const rng = C.createRNG(20261203);
  const simbolos = ['C', 'G', 'Am', 'F', 'Dm', 'E7', ''];
  const segs = [];
  for (const n of [1, 3, 12, 40]) {
    const s = [];
    let t = rng.next() * 2;
    for (let i = 0; i < n; i++) {
      const d = 0.2 + rng.next() * 3;
      s.push({ start: t, end: t + d, symbol: simbolos[rng.int(0, simbolos.length - 1)] });
      t += d + (rng.chance(0.2) ? rng.next() * 2 : 0);
    }
    segs.push(s);
  }
  segs.push([]);
  segs.push([{ start: 0, end: 2, symbol: 'C' }, { start: 2, end: 4, symbol: 'C' }, { start: 4, end: 8, symbol: 'G' }]);
  segs.push([{ start: 1, end: 1.1, symbol: 'C' }, { start: 3, end: 3.05, symbol: 'G' }, { start: 5, end: 9, symbol: 'Am' }]);
  segs.push([{ start: 5, end: 2, symbol: 'C' }]);
  for (const s of segs) {
    for (const [bpm, beats] of [[120, 4], [90, 3], [60, undefined], [200, 2], [0, 4], [-10, 4], [100, 0]]) {
      add('timedBars', s, bpm, beats);
      add('barsFromChordTimes', s, bpm, beats);
    }
  }

  // structure.
  for (const p of PROGRESSIONS) {
    add('mainProgressions', p);
    add('mainProgressions', p, 1);
    add('mainProgressions', p, 0);
    add('mainProgressions', p, 5);
    add('mainProgression', p);
    add('songSections', p);
    add('songSections', p, 2);
    add('songSections', p, 8);
    add('playableSong', p);
    add('suggestCapo', p);
    add('suggestCapo', p, 2);
    add('suggestCapo', p, 11);
  }
  // Muchas frases distintas (más de 26 letras).
  const muchas = [];
  for (let i = 0; i < 30; i++) muchas.push(`${'CDEFGAB'[i % 7]}${['', 'm', '7', 'maj7', 'dim'][i % 5]}`, `${'CDEFGAB'[(i * 3) % 7]}m`, 'Bb', `${'CDEFGAB'[(i * 5 + 1) % 7]}7`);
  add('songSections', muchas);
  add('playableSong', muchas);
  add('suggestCapo', []);
  add('suggestCapo', ['F', 'Bb', 'C', 'F', 'Gm', 'Dm']);
  add('suggestCapo', ['Ab', 'Db', 'Eb', 'Fm', 'Ab/C', 'Bbm7']);
  add('suggestCapo', ['B', 'F#', 'G#m', 'E', 'C#m7', 'D#m']);
  add('suggestCapo', ['Bb5', 'Eb5', 'F5', 'C5', 'Xx', '']);
  for (const s of [...CHORD_TOKENS, 'C/x', 'Am/1', 'G/b', 'C/Bbb', 'C/B#x', 'Cb', 'B#', 'Fbb', 'Gx', 'D5', 'Ebm7b5', 'Edim7', 'Edim', 'C13', 'Cm6', 'CmMaj7', 'Caug7']) {
    add('simplifyChord', s);
    for (const n of [0, 1, -1, 5, -7, 11, 12, -12, 2.5]) add('transposeSymbol', s, n);
  }
  for (const b of ['', 'Dm7 Dm', 'C  G', 'Cmaj7 C C6 Am', 'Xx Xx C', 'G7 G G7']) add('simplifyBar', b);

  // chordSheet.
  for (const t of CHORD_TOKENS) add('normalizeChordSymbol', t);
  for (const h of HEADINGS) add('sectionHeading', h);
  for (const l of [...LINES, ...HEADINGS]) add('isChordLine', l);
  for (const t of SHEETS) {
    add('looksLikeChordPro', t);
    add('parseChordPro', t);
    add('parseChordsOverLyrics', t);
    add('parseChordSheet', t);
    add('sheetTextRoundTrip', t);
    add('sheetTextRoundTrip', t, 3);
    add('sheetTextRoundTrip', t, -2);
    const sheet = JSON.parse(JSON.stringify(C.parseChordSheet(t)));
    add('chordSheetToText', sheet);
    add('chordSheetToChordPro', sheet);
    add('chordSheetSections', sheet);
    add('chordSheetChordCount', sheet);
    for (const sec of sheet.sections) for (const l of sec.lines) add('chordLineAbove', l);
  }
  // Hojas escritas a mano: acordes que se pisarían, desordenados, posiciones más allá de la letra.
  const hand = {
    title: 'T', artist: '', key: '', capo: 2.5, tempo: 1e21,
    sections: [
      { name: 'Coro 2', lines: [{ chords: [{ at: 0, symbol: 'Cmaj7' }, { at: 2, symbol: 'G' }, { at: 20, symbol: 'Am' }], lyric: 'corto' }] },
      { name: 'coro', lines: [{ chords: [{ at: 5, symbol: 'F' }, { at: 1, symbol: 'C' }], lyric: 'desordenado   ' }, { chords: [], lyric: '' }] },
      { name: '', lines: [{ chords: [{ at: 3, symbol: 'D' }], lyric: '   ' }, { chords: [], lyric: 'solo letra' }] },
      { name: 'Vacía', lines: [] },
    ],
  };
  add('chordSheetToText', hand);
  add('chordSheetToChordPro', hand);
  add('chordSheetSections', hand);
  add('chordSheetChordCount', hand);
  for (const sec of hand.sections) for (const l of sec.lines) add('chordLineAbove', l);
  add('chordSheetToText', { sections: [] });
  add('chordSheetToChordPro', { sections: [] });
  add('chordSheetToText', { title: 'Solo título', capo: -1, tempo: 0, sections: [] });
  add('chordSheetToChordPro', { artist: 'Solo artista', key: 'Am', sections: [{ name: 'Coro', lines: [{ chords: [{ at: 0, symbol: 'C' }], lyric: '' }] }] });
  return casos;
};
