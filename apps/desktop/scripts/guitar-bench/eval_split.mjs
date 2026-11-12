// Mide el reparto solista / acompañamiento de core `separateGuitars` sobre el banco.
// Uso: node eval_split.mjs <core dist index.js> <carpeta de mezclas> <variante> [modo]
// modo: "core" (separateGuitars sobre una sola pista) o "files" (lead/rhythm ya separados en
// notes_<variante>_lead.json y notes_<variante>_rhythm.json).
// Para cada nota transcrita que coincide con una real (misma altura, inicio ±50 ms) mira si cayó
// en la guitarra correcta. Imprime el acierto del reparto y la F1 de cada guitarra.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , corePath, root, variant, mode = 'core'] = process.argv;
const core = await import(pathToFileURL(corePath).href);

const QUAL = { maj: '', min: 'm', '7': '7', maj7: 'maj7', min7: 'm7', hdim7: 'm7b5', dim: 'dim', dim7: 'dim7', aug: 'aug', sus4: 'sus4', sus2: 'sus2' };
const sym = (v) => {
  if (!v || v === 'N') return '';
  const [root, q = 'maj'] = v.split(':');
  return root.replace('b', 'b') + (QUAL[q.split('(')[0].split('/')[0]] ?? '');
};

function barsFrom(truth) {
  const downs = truth.beats.filter((b) => b[1] === 1).map((b) => b[0]);
  const bars = [];
  for (let i = 0; i < downs.length; i++) {
    const start = downs[i];
    const end = downs[i + 1] ?? start + (downs[1] - downs[0] || 2);
    const chords = truth.chords.filter((c) => c[1] > start + 0.05 && c[0] < end - 0.05).map((c) => sym(c[2])).filter(Boolean);
    bars.push({ start, end, bar: [...new Set(chords)].join(' ') || 'N' });
  }
  return bars;
}

function f1(est, ref) {
  const used = new Set();
  let tp = 0;
  for (const e of est) {
    const k = ref.findIndex((r, i) => !used.has(i) && r[2] === e[2] && Math.abs(r[0] - e[0]) <= 0.05);
    if (k >= 0) {
      used.add(k);
      tp++;
    }
  }
  const p = est.length ? tp / est.length : 0;
  const r = ref.length ? tp / ref.length : 0;
  return p + r ? (2 * p * r) / (p + r) : 0;
}

const notesOf = (hits, all) => {
  // Las notas originales (con su fin) de los golpes de una capa.
  const keys = new Set(hits.flatMap((h) => h.midis.map((m) => `${h.time.toFixed(3)}|${m}`)));
  const byHit = [];
  for (const h of hits) for (const m of h.midis) byHit.push([h.time, h.end ?? h.time + 0.2, m]);
  return byHit;
};

const rows = [];
for (const name of fs.readdirSync(root).sort()) {
  const d = path.join(root, name);
  if (!fs.statSync(d).isDirectory()) continue;
  const truth = JSON.parse(fs.readFileSync(path.join(d, 'truth.json'), 'utf8'));
  let lead, rhythm;
  if (mode === 'known') {
    // Igual que la app: notas = solista + acompañamiento, y core reparte con `leadNotes`.
    const lf = path.join(d, `notes_${variant}_lead.json`);
    if (!fs.existsSync(lf)) continue;
    const ln = JSON.parse(fs.readFileSync(lf, 'utf8'));
    const rn = JSON.parse(fs.readFileSync(path.join(d, `notes_${variant}_rhythm.json`), 'utf8'));
    const all = [...ln, ...rn].sort((a, b) => a[0] - b[0] || a[2] - b[2]);
    const sep = core.separateGuitars(all, barsFrom(truth), { leadNotes: ln });
    lead = notesOf(sep.lead);
    rhythm = notesOf(sep.main);
  } else if (mode === 'files') {
    const lf = path.join(d, `notes_${variant}_lead.json`);
    const rf = path.join(d, `notes_${variant}_rhythm.json`);
    if (!fs.existsSync(lf)) continue;
    lead = JSON.parse(fs.readFileSync(lf, 'utf8')).map((n) => [n[0], n[1], n[2]]);
    rhythm = JSON.parse(fs.readFileSync(rf, 'utf8')).map((n) => [n[0], n[1], n[2]]);
  } else {
    const nf = path.join(d, `notes_${variant}.json`);
    if (!fs.existsSync(nf)) continue;
    const notes = JSON.parse(fs.readFileSync(nf, 'utf8'));
    const sep = core.separateGuitars(notes, barsFrom(truth));
    lead = notesOf(sep.lead);
    rhythm = notesOf(sep.main);
  }
  // Acierto del reparto (equilibrado): de las notas bien transcritas de cada guitarra, qué parte
  // fue a la suya. Media de las dos, para que mandarlo todo al acompañamiento no puntúe alto.
  const match = (n, ref) => ref.some((r) => r[2] === n[2] && Math.abs(r[0] - n[0]) <= 0.05);
  let soloOk = 0, soloAll = 0, compOk = 0, compAll = 0;
  for (const n of lead) {
    if (match(n, truth.solo)) { soloAll++; soloOk++; }
    else if (match(n, truth.comp)) compAll++;
  }
  for (const n of rhythm) {
    if (match(n, truth.comp)) { compAll++; compOk++; }
    else if (match(n, truth.solo)) soloAll++;
  }
  const split = ((soloAll ? soloOk / soloAll : 0) + (compAll ? compOk / compAll : 0)) / 2;
  rows.push({ name, split, fLead: f1(lead, truth.solo), fComp: f1(rhythm, truth.comp), nLead: lead.length });
}
for (const cond of ['center', 'wide', 'double']) {
  const rs = rows.filter((r) => r.name.endsWith(cond));
  const avg = (k) => (rs.reduce((a, r) => a + r[k], 0) / Math.max(1, rs.length)).toFixed(3);
  console.log(`${variant} ${mode} ${cond}: reparto ${avg('split')}  F1 solista ${avg('fLead')}  F1 acomp ${avg('fComp')}  (n=${rs.length})`);
}
