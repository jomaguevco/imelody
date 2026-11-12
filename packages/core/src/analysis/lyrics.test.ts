import { describe, expect, it } from 'vitest';
import { fitOfficialLyrics, lyricLines, lyricTokens, lyricsDataLines, lyricsWithChords, parseLrc, retimeLine, type LyricSegment } from './lyrics.js';
import { SingScorer, pitchErrorCents, singPhrases } from './singing.js';

// Letra inventada: dos frases separadas por una pausa larga, tras una intro de 8 s.
const w = (start: number, word: string) => ({ start, end: start + 0.4, word: ` ${word}` });
const segments: LyricSegment[] = [
  { start: 8, end: 10, text: 'la lo li lu', words: [w(8, 'la'), w(8.5, 'lo'), w(9, 'li'), w(9.5, 'lu')] },
  { start: 14, end: 16, text: 'pa pe pi po', words: [w(14, 'pa'), w(14.5, 'pe'), w(15, 'pi'), w(15.5, 'po')] },
];
const chords = [
  { start: 0, end: 4, symbol: 'C' },
  { start: 4, end: 9, symbol: 'G' },
  { start: 9, end: 14, symbol: 'Am' },
  { start: 14, end: 18, symbol: 'F' },
];

describe('letra con acordes', () => {
  it('corta en las pausas de la voz', () => {
    expect(lyricLines(segments).map((l) => l.words.map((x) => x.word).join(' '))).toEqual(['la lo li lu', 'pa pe pi po']);
  });

  it('cada acorde va sobre la palabra en la que cambia, y la intro es una línea de acordes', () => {
    const rows = lyricsWithChords(lyricLines(segments), chords);
    expect(rows[0]).toMatchObject({ kind: 'chords', chords: [{ symbol: 'C' }, { symbol: 'G' }] });
    const first = rows[1]!;
    expect(first.kind).toBe('lyric');
    if (first.kind === 'lyric') expect(first.words.map((x) => x.chord ?? '')).toEqual(['G', '', 'Am', '']);
    const second = rows[2]!;
    if (second.kind === 'lyric') expect(second.words[0]!.chord).toBe('F');
  });

  it('una línea corregida reparte sus palabras en el mismo tiempo', () => {
    const line = lyricLines(segments)[0]!;
    const fixed = retimeLine(line, 'lalala lo');
    expect(fixed.words.map((x) => x.word)).toEqual(['lalala', 'lo']);
    expect(fixed.words[0]!.start).toBe(line.start);
    expect(fixed.words[1]!.end).toBeCloseTo(line.end);
    expect(fixed.words[0]!.end - fixed.words[0]!.start).toBeGreaterThan(fixed.words[1]!.end - fixed.words[1]!.start);
  });
});

describe('práctica de canto', () => {
  it('la octava no cuenta como error', () => {
    expect(pitchErrorCents(48, 60)).toBe(0);
    expect(pitchErrorCents(60.3, 72)).toBeCloseTo(30);
    expect(Math.abs(pitchErrorCents(61, 60))).toBe(100);
  });

  const melody: [number, number, number][] = [[0, 1, 60], [1, 2, 62], [2, 3, 64], [5, 6, 65]];

  it('separa frases en los silencios', () => {
    expect(singPhrases(melody).map((p) => [p.from, p.to])).toEqual([[0, 3], [3, 4]]);
  });

  it('puntúa: afinado (aunque sea una octava abajo) suma; desafinado, no', () => {
    const scorer = new SingScorer(melody, 'media', 0);
    for (let t = 0; t < 3; t += 0.05) scorer.update(t, melody.find((n) => t >= n[0] && t < n[1])![2] - 12 + 0.2);
    for (let t = 5; t < 6; t += 0.05) scorer.update(t, 67);
    const r = scorer.result();
    expect(r.phrases[0]!.rating).toBe('perfecto');
    expect(r.phrases[1]!.rating).toBe('fallo');
    expect(r.bestCombo).toBe(3);
    expect(r.accuracy).toBeGreaterThan(0.6);
  });

  it('en fácil hay más margen que en difícil', () => {
    const easy = new SingScorer(melody, 'facil', 0);
    const hard = new SingScorer(melody, 'dificil', 0);
    expect(easy.update(0.5, 60.8).hit).toBe(true);
    expect(hard.update(0.5, 60.8).hit).toBe(false);
  });
});

describe('letra corregida a mano', () => {
  const heard = [
    { start: 1, end: 1.4, word: 'la' }, { start: 1.5, end: 1.9, word: 'lu' }, { start: 2, end: 2.4, word: 'mar' },
    { start: 5, end: 5.4, word: 'sol' }, { start: 5.5, end: 5.9, word: 'pez' },
  ];

  it('las palabras corregidas toman el momento de las que se oyeron', async () => {
    const { alignLyrics } = await import('./lyrics.js');
    const segs = alignLyrics(heard, 'la luz mar\nsol y pez');
    expect(segs.map((s) => s.text)).toEqual(['la luz mar', 'sol y pez']);
    expect(segs[0]!.words.map((w) => w.start)).toEqual([1, 1.5, 2]);
    const y = segs[1]!.words[1]!;
    expect(y.start).toBeGreaterThanOrEqual(5.4);
    expect(y.end).toBeLessThanOrEqual(5.5 + 1e-9);
    expect(segs[1]!.words[2]!.start).toBe(5.5);
  });

  it('una palabra que sobraba en lo oído se descarta sin descolocar las demás', async () => {
    const { alignLyrics } = await import('./lyrics.js');
    const segs = alignLyrics(heard, 'la mar\nsol pez');
    expect(segs[0]!.words.map((w) => w.start)).toEqual([1, 2]);
    expect(segs[1]!.words.map((w) => w.start)).toEqual([5, 5.5]);
  });
});

describe('notas que hay que cantar', () => {
  it('une los trozos de una nota, quita los deslizamientos y lo que no se canta', async () => {
    const { singTargets } = await import('./singing.js');
    const raw: [number, number, number][] = [
      [0, 0.4, 60], [0.45, 0.9, 61], [0.9, 1.0, 60], // una nota con vibrato, partida en tres
      [1.0, 1.1, 62], [1.1, 1.8, 64], // un deslizamiento corto antes de la nota
      [3, 3.05, 70], // un instante
      [5, 5.5, 67], // música colada: no hay palabra ahí
    ];
    const words = [{ start: 0, end: 1.8 }];
    const t = singTargets(raw, { words });
    expect(t).toEqual([[0, 1.0, 60], [1.0, 1.8, 64]]);
  });

  it('sin letra, usa cuándo suena la voz', async () => {
    const { singTargets } = await import('./singing.js');
    const t = singTargets([[0, 1, 60], [2, 3, 62]], { voiced: (x) => x < 1.5 });
    expect(t).toEqual([[0, 1, 60]]);
  });
});

describe('letra oficial (LRCLIB)', () => {
  const lrc = '[ar: Alguien]\n[00:10.00] Hola mundo bonito\n[00:14.50] Adiós amigo mío\n[00:20.00]\n[00:30.00] Otra vez hola';
  it('lee un LRC con las líneas vacías como silencios', () => {
    expect(parseLrc(lrc)).toEqual([
      { time: 10, text: 'Hola mundo bonito' },
      { time: 14.5, text: 'Adiós amigo mío' },
      { time: 20, text: '' },
      { time: 30, text: 'Otra vez hola' },
    ]);
  });
  it('sin Whisper, reparte las palabras dentro de cada línea del LRC', () => {
    const segs = fitOfficialLyrics({ syncedLyrics: lrc }, []);
    expect(segs.map((s) => s.text)).toEqual(['Hola mundo bonito', 'Adiós amigo mío', 'Otra vez hola']);
    expect(segs[0]!.start).toBe(10);
    expect(segs[0]!.end).toBeLessThan(14.5);
    expect(segs[2]!.start).toBe(30);
  });
  it('mide el desfase del vídeo y toma el momento de las palabras oídas, con el texto oficial', () => {
    // El vídeo tiene 3 s más de intro; Whisper oyó «mondo» en vez de «mundo» y se comió «bonito».
    const heard = [w(13, 'Hola'), w(13.6, 'mondo'), w(17.5, 'Adiós'), w(18, 'amigo'), w(18.5, 'mío'), w(33, 'Otra'), w(33.5, 'vez'), w(34, 'hola')];
    const segs = fitOfficialLyrics({ syncedLyrics: lrc }, heard);
    expect(segs.map((s) => s.words.map((x) => x.word).join(' '))).toEqual(['Hola mundo bonito', 'Adiós amigo mío', 'Otra vez hola']);
    expect(segs[0]!.words[0]!.start).toBe(13);
    expect(segs[0]!.words[1]!.start).toBe(13.6);
    expect(segs[0]!.words[2]!.start).toBeGreaterThan(13.6);
    expect(segs[0]!.words[2]!.start).toBeLessThan(17.5);
    expect(segs[1]!.start).toBe(17.5);
    expect(segs[2]!.start).toBe(33);
  });
  it('si solo hay texto, lo alinea con lo oído', () => {
    const heard = [w(5, 'uno'), w(5.5, 'dos'), w(9, 'tres'), w(9.5, 'cuatro')];
    const segs = fitOfficialLyrics({ plainLyrics: 'Uno dos\n\nTres cuatro' }, heard);
    expect(segs.map((s) => [s.text, s.start])).toEqual([
      ['Uno dos', 5],
      ['Tres cuatro', 9],
    ]);
    expect(fitOfficialLyrics({ plainLyrics: 'Uno dos' }, [])).toEqual([]);
  });
  it('corta el japonés en trozos y lo alinea letra a letra', () => {
    expect(lyricTokens('お気に召すまま 君と')).toEqual(['お', '気に', '召すまま', '君と']);
    const heard = [w(4, 'お気に'), w(4.6, '召す'), w(5.2, 'まま')];
    const segs = fitOfficialLyrics({ syncedLyrics: '[00:04.00] お気に召すまま' }, heard);
    expect(segs[0]!.words.map((x) => x.word).join('')).toBe('お気に召すまま');
    expect(segs[0]!.words[2]!.start).toBeCloseTo(4.6, 5);
  });
  it('la letra oficial conserva sus líneas', () => {
    const segs = fitOfficialLyrics({ syncedLyrics: lrc }, []);
    expect(lyricsDataLines({ segments: segs, source: 'lrclib' })).toHaveLength(3);
  });
});
