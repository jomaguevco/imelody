// Las guitarras compás a compás en cada canción procesada: u = una, d = acompañamiento y solista,
// S = intro/solo/final, · = sin guitarra.  node packages/core/scripts/guitars-videos.mjs packages/core/dist/index.js
import { readdirSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { analyze, VIDEOS } from './eval-videos.mjs';
const core = await import(pathToFileURL(process.argv[2]).href);
const V = VIDEOS;
const rmsIn = (sig, a, b) => { let s = 0, n = 0; for (let i = Math.floor(a * 44100); i < Math.min(sig.length, b * 44100); i += 32) { s += sig[i] * sig[i]; n++; } return n ? Math.sqrt(s / n) : 0; };
for (const song of readdirSync(V)) {
  if (!existsSync(`${V}/${song}/guitar-notes.json`)) continue;
  const r = analyze(song);
  const bars = r.chords.bars;
  if (!bars.length || !r.gNotes.length) { console.log(song.slice(0, 30), 'sin guitara'); continue; }
  const vocals = r.vocals();
  const sep = core.separateGuitars(r.gNotes, bars, { vocals: bars.map((b) => rmsIn(vocals, b.start, b.end)), guitarLevel: bars.map((b) => rmsIn(r.guitar, b.start, b.end)) });
  const old = core.splitGuitarLayers(core.hitsFromNotes(r.gNotes), bars);
  const map = { una: 'u', dos: 'd', solo: 'S', silencio: '·' };
  console.log(`${song.slice(0, 34).padEnd(34)} viejo ${String(old.leadBars).padStart(3)} | nuevo ${String(sep.leadBars).padStart(3)} solista, solos ${sep.solos.map((s) => `${s.start.toFixed(0)}-${s.end.toFixed(0)}s`).join(' ') || '-'}\n   ${sep.barRole.map((x) => map[x]).join('')}`);
}
