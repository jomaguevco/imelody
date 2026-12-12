// Banco de pruebas con canciones reales: reproduce el análisis de la pestaña Vídeos
// (mediaAnalysis.worker.ts) sobre las canciones ya procesadas en Documentos\iMelody\Videos y lo
// compara con sus acordes y tonalidad conocidos (TRUTH). Necesita ffmpeg y el core compilado.
//   node packages/core/scripts/eval-videos.mjs packages/core/dist/index.js [filtro]
// IMELODY_VIDEOS cambia la carpeta de canciones.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const core = await import(pathToFileURL(process.argv[2]).href);
const filter = process.argv[3] ?? '';
export const VIDEOS = process.env.IMELODY_VIDEOS ?? join(homedir(), 'OneDrive', 'Documentos', 'iMelody', 'Videos');
const CACHE = join(tmpdir(), 'imelody-eval-cache');
const SR = 44100;

const PC = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
const parse = (s) => {
  const m = /^([A-G][#b]?)(m|5)?$/.exec(s);
  return m ? { pc: PC[m[1]], q: m[2] === 'm' ? 'm' : m[2] === '5' ? '5' : '' } : null;
};
export const TRUTH = {
  'Hoobastank': { key: 'E', chords: ['E', 'B', 'C#m', 'A', 'G', 'Bb', 'C'] },
  'We Are Young': { key: 'F', chords: ['F', 'Dm', 'Gm', 'Bb', 'C', 'Am'] },
  'Secrets': { key: 'D', chords: ['D', 'F#m', 'Bm', 'G', 'A'] },
  'The Beach': { key: 'Bb', chords: ['Bb', 'Gm', 'Dm', 'F', 'Cm'] },
  'Sundays': { key: 'C', chords: ['C', 'Am', 'Dm', 'G', 'Em'] },
};

function decode(song, stem) {
  const dir = join(CACHE, song.replace(/[^\w]+/g, '_').slice(0, 40));
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `${stem}.f32`);
  if (!existsSync(out)) {
    const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', join(VIDEOS, song, `${stem}.mp3`), '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
    writeFileSync(out, buf);
  }
  const b = readFileSync(out);
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
}
const notes = (song, stem) => {
  const p = join(VIDEOS, song, `${stem}-notes.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')).notes : null;
};

function frameAt(signal, end, size, out) {
  out.fill(0);
  const start = end - size;
  for (let i = Math.max(0, start); i < end; i++) out[i - start] = signal[i] ?? 0;
  return out;
}

/** El mismo análisis que mediaAnalysis.worker.ts (pasos 1–3). */
// IMELODY_EVAL_MODE: «full» (pistas separadas + notas de la red, como el PC), «stems» (pistas sin la red)
// o «mix» (la canción entera sin separar, como en el teléfono).
const MODE = process.env.IMELODY_EVAL_MODE ?? 'full';
export function analyze(song, opts = {}) {
  // «novocals»: la mezcla sin la voz (lo que daría un quitavoces perfecto); «nodrums»: sin la batería.
  const sumOf = (list) => {
    const parts = list.map((s) => decode(song, s));
    const out = new Float32Array(Math.max(...parts.map((x) => x.length)));
    for (const x of parts) for (let i = 0; i < x.length; i++) out[i] += x[i];
    return out;
  };
  // «mixbp»: la mezcla y las notas de Basic Pitch sacadas de la mezcla (IMELODY_EVAL_NOTES = carpeta con <hash>.json
  // y <hash>.json.name), como podría hacerlo el teléfono sin separar pistas.
  const mix = MODE === 'mix' || MODE === 'novocals' || MODE === 'nodrums' || MODE === 'mixbp';
  let mixNotes = null;
  if (MODE === 'mixbp') {
    const dir = process.env.IMELODY_EVAL_NOTES;
    for (const f of (readdirSync(dir)).filter((x) => x.endsWith('.name'))) {
      if (readFileSync(join(dir, f), 'utf8').trim() === song && existsSync(join(dir, f.slice(0, -5)))) mixNotes = JSON.parse(readFileSync(join(dir, f.slice(0, -5)), 'utf8')).notes;
    }
    if (!mixNotes) throw new Error('sin notas de la mezcla');
  }
  let harmonic, g;
  if (MODE === 'mix' || MODE === 'mixbp') harmonic = g = decode(song, 'mix');
  else if (MODE === 'novocals') harmonic = g = sumOf(['guitar', 'piano', 'other', 'bass', 'drums']);
  else if (MODE === 'nodrums') harmonic = g = sumOf(['guitar', 'piano', 'other', 'bass', 'vocals']);
  else {
    g = decode(song, 'guitar');
    const p = decode(song, 'piano'), o = decode(song, 'other');
    harmonic = new Float32Array(g.length);
    for (let i = 0; i < g.length; i++) harmonic[i] = (g[i] + (p[i] ?? 0) + (o[i] ?? 0)) / 3;
  }
  const drums = mix ? decode(song, 'mix') : decode(song, 'drums');
  const neural = MODE === 'full';
  const bassNotes = neural ? notes(song, 'bass') : mixNotes ? mixNotes.filter((n) => n[2] < Number(process.env.IMELODY_EVAL_BASS ?? 48)) : null;
  const gNotes = neural ? notes(song, 'guitar') ?? [] : mixNotes ? mixNotes.filter((n) => n[2] >= Number(process.env.IMELODY_EVAL_BASS ?? 48) && n[2] <= Number(process.env.IMELODY_EVAL_TOP ?? 84)) : [];
  const pNotes = neural ? notes(song, 'piano') ?? [] : [];
  const harmonyNotes = (opts.harmonyNotes ?? [...gNotes, ...pNotes]).slice().sort((x, y) => x[0] - y[0]);
  const bassSorted = bassNotes?.length ? [...bassNotes].sort((a, b) => a[0] - b[0]) : null;
  let bassPtr = 0;
  const bassAt = (t) => {
    if (!bassSorted) return null;
    while (bassPtr < bassSorted.length && bassSorted[bassPtr][1] < t - 0.05) bassPtr++;
    let low = null;
    for (let i = bassPtr; i < bassSorted.length && bassSorted[i][0] <= t + 0.05; i++) {
      const n = bassSorted[i];
      if (n[1] > t - 0.05 && (low === null || n[2] < low)) low = n[2];
    }
    return low === null ? null : low % 12;
  };
  const size = core.recommendedFrameSize(SR);
  const frame = new Float32Array(size);
  const hop = Math.round(0.1 * SR);
  const total = Math.floor(harmonic.length / hop);
  const duration = harmonic.length / SR;
  const detector = new core.DrumDetector();
  const seen = [];
  for (let k = 1; k <= total; k++) {
    const end = k * hop;
    detector.update(frameAt(drums, end, size, frame), SR, (end / SR) * 1000);
    if (k % 50 === 0) { const t = detector.tempo(); if (t) seen.push(t); }
  }
  seen.sort((a, b) => a - b);
  const bpm = seen.length ? seen[Math.floor(seen.length / 2)] : null;
  const tuningSamples = [];
  for (let k = 5; k <= total; k += 10) {
    const a = core.analyzeFrame(frameAt(harmonic, k * hop, size, frame), SR);
    if (a.notes.length) tuningSamples.push({ cents: a.tuningCents, weight: a.rms });
  }
  const tuningCents = core.songTuning(tuningSamples);
  const frames = [];
  const cursor = { i: 0 };
  for (let k = 1; k <= total; k++) {
    const end = k * hop;
    const a = core.analyzeFrame(frameAt(harmonic, end, size, frame), SR, { tuningCents });
    const center = end / SR - size / SR / 2;
    const bassPc = bassAt(center);
    let chroma = a.chroma;
    if (harmonyNotes.length) {
      const nc = core.noteChromaAt(harmonyNotes, center, cursor, 0.15);
      const nmax = Math.max(...nc);
      if (nmax > 0) {
        const fmax = Math.max(...a.chroma) || 1;
        chroma = a.chroma.map((c, i) => 0.4 * (c / fmax) + 0.6 * (nc[i] / nmax));
      }
    }
    frames.push({ time: center, chroma, bass: bassPc, rms: a.rms });
  }
  const beats = bpm ? core.trackBeats(core.onsetEnvelope(drums, SR, 0.01), 0.01, bpm, duration) : core.regularBeats(duration, 0.6);
  const chords = core.chordsFromAudio(frames, beats, opts.chordOptions);
  return { chords, bpm, gNotes, pNotes, tuningCents, vocals: () => decode(song, 'vocals'), guitar: g, harmonic };
}

export function score(chords, truth) {
  const want = new Set(truth.chords.map((c) => { const x = parse(c); return `${x.pc}${x.q}`; }));
  let ok = 0, n = 0;
  const counts = {};
  for (const b of chords.bars) for (const sym of b.bar.split(' ')) {
    const x = parse(sym);
    n++;
    counts[sym] = (counts[sym] ?? 0) + 1;
    if (x && (want.has(`${x.pc}${x.q}`) || (x.q === '5' && (want.has(`${x.pc}`) || want.has(`${x.pc}m`))))) ok++;
  }
  const k = chords.key;
  const keyName = k ? `${k.tonic.letter}${k.tonic.accidental > 0 ? '#' : k.tonic.accidental < 0 ? 'b' : ''}${k.mode === 'minor' ? 'm' : ''}` : '-';
  return { acc: n ? ok / n : 0, bars: n, keyName, counts: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([s, c]) => `${s}:${c}`).join(' ') };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const songs = (await import('node:fs')).readdirSync(VIDEOS);
  for (const [name, truth] of Object.entries(TRUTH)) {
    const song = songs.find((s) => s.includes(name));
    if (!song || !song.includes(filter)) continue;
    const t0 = Date.now();
    const r = analyze(song);
    const s = score(r.chords, truth);
    console.log(`${name.padEnd(13)} acierto ${(s.acc * 100).toFixed(0).padStart(3)}%  tono ${s.keyName.padEnd(4)} (real ${truth.key})  bpm ${r.bpm?.toFixed(0)}  ${((Date.now() - t0) / 1000).toFixed(0)}s  | ${s.counts}`);
  }
}
