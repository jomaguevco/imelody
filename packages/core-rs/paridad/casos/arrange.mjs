// Casos de paridad del grupo «arrange»: analysis/songExport, leadSheet, noteEdit, pianoPlayable,
// barCheck, pianoScore, singing, arrange, guitarParts, drumParts, videoTab y karaokeVoice.
//
// Las entradas imitan lo que la app recibe de verdad: canciones del cancionero (SONGBOOK) «grabadas»
// con un tempo que se mueve, y transcritas como lo haría la red (Basic Pitch): notas con el ataque
// corrido, octavas falsas, trozos partidos, fantasmas, acordes rodados. Todo con createRNG de semilla
// fija. Las señales de audio (guitarra y batería) son sintéticas y se describen en JSON (`sig`); Rust
// las genera igual (src/api/arrange.rs) y las guarda en f32, como el Float32Array de aquí.

/** Señal: { sr, n, seed, noise, drive, tones: [[freq, amp, nh, roll, start, decay, vibRate, vibCents, stop]], bursts: [[start, amp, decay, freq, stop]] }.
 *  Un burst con freq 0 es ruido blanco; con freq > 0, un seno. Cada muestra saca un número del RNG. */
function sig(C, spec) {
  const { sr, n, tones = [], bursts = [], noise = 0, seed = 1, drive = 0 } = spec;
  const out = new Float32Array(n);
  const rng = C.createRNG(seed ?? 1);
  const ph = new Float64Array(tones.length);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const r = 2 * rng.next() - 1;
    let x = 0;
    for (let k = 0; k < tones.length; k++) {
      const [freq, amp, nh = 1, roll = 0.5, start = 0, decay = 0, vibRate = 0, vibCents = 0, stop = 0] = tones[k];
      if (t < start || (stop > 0 && t >= stop)) continue;
      const f = vibCents !== 0 ? freq * Math.pow(2, (vibCents * Math.sin(2 * Math.PI * vibRate * t)) / 1200) : freq;
      ph[k] += (2 * Math.PI * f) / sr;
      const env = amp * Math.exp(-decay * (t - start));
      let g = 1;
      for (let h = 1; h <= nh; h++) {
        x += env * g * Math.sin(h * ph[k]);
        g *= roll;
      }
    }
    for (const [start, amp, decay, freq, stop = 0] of bursts) {
      if (t < start || (stop > 0 && t >= stop)) continue;
      const env = amp * Math.exp(-decay * (t - start));
      x += freq > 0 ? env * Math.sin(2 * Math.PI * freq * (t - start)) : env * r;
    }
    if (drive > 0) x = Math.tanh(drive * x) / Math.tanh(drive);
    if (noise > 0) x += noise * r;
    out[i] = x;
  }
  return out;
}

const ballScore = (noteMidi, tol) => (p) => p !== null && noteMidi !== null && Math.abs(p - noteMidi) < tol;

export const extra = {
  beatClockAt: (C) => (bars, bpb, ts) => {
    const c = C.beatClock(bars, bpb ?? undefined);
    return ts.map((t) => c(t));
  },
  keySpellerOn: (C) => (key, pcs, midis) => {
    const s = C.keySpeller(key);
    return { fifths: s.fifths, signature: s.signature, spell: pcs.map((pc) => s.spell(pc)), octave: midis.map((m) => s.octaveOf(m, s.spell(((m % 12) + 12) % 12))) };
  },
  leadSheetXmlFrom: (C) => (line, bars, sheetOpts, xmlOpts) => C.leadSheetXml(C.leadSheet(line, bars, sheetOpts ?? undefined), xmlOpts),
  pulseClockAt: (C) => (bars, beats, bpb, factor, ts) => {
    const c = C.pulseClock(bars, beats ?? undefined, bpb ?? undefined, factor ?? undefined);
    return ts.map((t) => c(t));
  },
  pianoSheetPulse: (C) => (notes, bars, opts, beats, factor) => C.pianoSheet(notes, bars, { ...(opts ?? {}), clock: C.pulseClock(bars, beats, opts?.beatsPerBar ?? 4, factor ?? 1) }),
  pianoSheetNotesFrom: (C) => (notes, bars, opts) => C.pianoSheetNotes(C.pianoSheet(notes, bars, opts ?? undefined)),
  pianoSheetXmlFrom: (C) => (notes, bars, opts, xmlOpts) => C.pianoSheetXml(C.pianoSheet(notes, bars, opts ?? undefined), xmlOpts),
  singScorerOps: (C) => (line, level, latency, ops) => {
    const s = new C.SingScorer(line, level ?? undefined, latency ?? undefined);
    const out = ops.map((op) => {
      switch (op[0]) {
        case 'u': return s.update(op[1], op[2]);
        case 'reset': return s.reset(), null;
        case 'acc': return s.phraseAccuracy(op[1]);
        case 'at': return s.phraseAt(op[1]);
        case 'list': return s.phraseList;
        default: return s.result();
      }
    });
    return { out, combo: s.combo, bestCombo: s.bestCombo };
  },
  voiceActivityAt: (C) => (spec, ts) => {
    const f = C.voiceActivity(sig(C, spec), spec.sr);
    return ts.map((t) => f(t));
  },
  singTargetsSig: (C) => (line, spec) => C.singTargets(line, { voiced: C.voiceActivity(sig(C, spec), spec.sr) }),
  beatToSecondsAt: (C) => (bars, bpb, beats) => {
    const f = C.beatToSeconds(bars, bpb ?? undefined);
    return beats.map((b) => f(b));
  },
  sigGuitar: (C) => (spec, tuning) => C.transcribeGuitar(sig(C, spec), spec.sr, tuning == null ? {} : { tuningCents: tuning }),
  sigDrums: (C) => (spec) => C.transcribeDrums(sig(C, spec), spec.sr),
  followerOps: (C) => (ops) => {
    const f = new C.VoiceFollower();
    return ops.map(([midi, now, target]) => {
      f.feed({ midi }, now, target ?? undefined);
      return { readings: f.readings.slice(), pendingJump: f.pendingJump, stable: f.stable, last: { ...f.last } };
    });
  },
  ballOps: (C) => (opts, ops) => {
    const ball = new C.KaraokeBall(opts ?? undefined);
    const follow = new C.VoiceFollower();
    return ops.map((op) => {
      if (op[0] === 'reset') return ball.reset(), null;
      const [, u, reading, target, tol] = op;
      follow.feed({ midi: reading }, u.nowMs, target ?? undefined);
      ball.update({ ...u, follow, score: ballScore(u.noteMidi, tol) });
      return {
        y: ball.y, v: ball.v, pitch: ball.pitch, hit: ball.hit, lock: ball.lock, mag: ball.mag, antic: ball.antic, voiced: ball.voiced,
        scoreHit: ball.scoreHit, hitFor: ball.hitFor, missFor: ball.missFor, onBar: u.noteMidi === null ? null : ball.onBar(u.noteMidi),
      };
    });
  },
  doubtReasonAll: (C) => (list, threshold, opts) => {
    const out = [];
    for (let i = -1; i <= list.length; i++) out.push(C.doubtReason(list, i, threshold ?? undefined, opts ?? undefined));
    return out;
  },
  octaveShiftOps: (C) => (initial, ops) => {
    const o = new C.OctaveShift(initial ?? undefined);
    return ops.map(([m, note]) => (o.feed(m, note), o.shift()));
  },
};

/* ------------------------------------------------------------------ *
 *  Grabaciones de canciones del cancionero
 * ------------------------------------------------------------------ */

const r4 = (x) => Math.round(x * 1e4) / 1e4;

function songKey(C, song) {
  const c = C.parseChordSymbol(song.key);
  return C.key(c.root, c.type === 'minor' ? 'minor' : 'major');
}

/** Una canción «grabada»: compases con su tiempo real y las pistas transcritas con errores. */
function grabar(C, song, seed, maxBars = 16) {
  const rng = C.createRNG(seed);
  const bpb = song.beats;
  const spb = 60 / song.tempo;
  const tl = C.songTimeline(song).slice(0, maxBars);
  const bars = [];
  let t = r4(0.4 + rng.next() * 0.5);
  for (const b of tl) {
    const len = bpb * spb * (1 + 0.04 * (rng.next() - 0.5));
    bars.push({ start: r4(t), end: r4(t + len), bar: b.chords.map((c) => c.symbol).join(' ') });
    t += len;
  }
  const at = (beat) => {
    const i = Math.min(bars.length - 1, Math.floor(beat / bpb));
    const b = bars[i];
    return b.start + ((beat - i * bpb) / bpb) * (b.end - b.start);
  };
  // Melodía escrita (en negras) → la del cancionero o una generada con su tonalidad.
  let mel = C.songMelody(song).map((n) => ({ beat: n.start, len: n.duration, midi: n.midi }));
  if (!mel.length) {
    const g = C.generateMelody({ scale: C.keyScale(songKey(C, song)), seed, bars: bars.length, beatsPerBar: bpb });
    mel = g.notes.map((n) => ({ beat: n.start, len: n.duration, midi: C.toMidi(n.pitch) }));
  }
  mel = mel.filter((n) => n.beat < bars.length * bpb);
  // Voz transcrita.
  const vocals = [];
  for (const n of mel) {
    const s = at(n.beat) + 0.03 * (rng.next() - 0.3);
    const e = at(n.beat + n.len) - 0.06 * rng.next();
    const v = 0.35 + 0.55 * rng.next();
    if (rng.next() < 0.15) {
      const mid = (s + e) / 2;
      vocals.push([r4(s), r4(mid), n.midi, r4(v)], [r4(mid + 0.01), r4(e), n.midi + (rng.next() < 0.5 ? 1 : 0), r4(v * 0.8)]);
    } else vocals.push([r4(s), r4(e), n.midi, r4(v)]);
    if (rng.next() < 0.12) vocals.push([r4(s + 0.01), r4(e - 0.02), n.midi + 12, r4(v * 0.5)]);
    if (rng.next() < 0.06) vocals.push([r4(e - 0.05), r4(e), n.midi + rng.int(-5, 5), 0.2]);
  }
  // Armonía (piano/guitarra): acordes con su ritmo, notas un poco rodadas.
  const harmony = [];
  const bass = [];
  const pattern = [[0, 1, 2, 3], [0, 1.5, 2, 3.5], [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], [0, 2]][seed % 4];
  tl.forEach((b, i) => {
    for (const ch of b.chords) {
      const c = C.parseChordSymbol(ch.symbol);
      if (!c) continue;
      const root = C.chroma(c.root);
      const tones = c.notes.map((x) => C.chroma(x));
      const hits = pattern.filter((p) => p >= ch.start - i * bpb && p < ch.start - i * bpb + ch.beats && p < bpb);
      hits.forEach((p, k) => {
        const beat = i * bpb + p;
        const next = hits[k + 1] !== undefined ? i * bpb + hits[k + 1] : ch.start + ch.beats;
        const s0 = at(beat);
        const e0 = at(next) - 0.02;
        tones.forEach((pc, j) => {
          const m = 60 + ((pc - root + 12) % 12) + root - (root > 6 ? 12 : 0);
          harmony.push([r4(s0 + j * 0.008 + 0.01 * rng.next()), r4(e0), m, r4(0.3 + 0.5 * rng.next())]);
        });
        harmony.push([r4(s0), r4(e0), 48 + root - (root > 7 ? 12 : 0), r4(0.5 + 0.3 * rng.next())]);
        if (rng.next() < 0.08) harmony.push([r4(s0 + 0.02), r4(s0 + 0.06), 70 + rng.int(0, 12), 0.08]);
      });
      bass.push([r4(at(ch.start)), r4(at(ch.start + ch.beats) - 0.05), 36 + root - (root > 4 ? 12 : 0), r4(0.6 + 0.3 * rng.next())]);
      if (ch.beats >= 4) bass.push([r4(at(ch.start + 2)), r4(at(ch.start + ch.beats) - 0.05), 43 + root - (root > 4 ? 12 : 0), 0.5]);
    }
  });
  const byStart = (a, b) => a[0] - b[0] || a[2] - b[2];
  return { song: song.id, key: songKey(C, song), bpb, tempo: song.tempo, bars, vocals: vocals.sort(byStart), harmony: harmony.sort(byStart), bass: bass.sort(byStart), at };
}

/** Dos guitarras en una pista: rasgueos (6 cuerdas en ~30 ms) y, en algunos compases, una solista aguda. */
function guitarras(C, rec, seed, soloBars) {
  const rng = C.createRNG(seed);
  const notes = [];
  const leadNotes = [];
  rec.bars.forEach((b, i) => {
    const syms = b.bar.split(' ').filter(Boolean);
    const len = b.end - b.start;
    const solo = soloBars.includes(i);
    syms.forEach((sym, k) => {
      const shape = C.guitarVoicing(sym);
      const each = len / syms.length;
      const strums = solo ? 1 : 2;
      for (let s = 0; s < strums; s++) {
        const t0 = b.start + k * each + (s * each) / strums + 0.01 * rng.next();
        shape.forEach((m, j) => notes.push([r4(t0 + j * 0.006), r4(t0 + each / strums - 0.03), m, r4(0.4 + 0.3 * rng.next())]));
      }
    });
    if (solo || rng.next() < 0.25) {
      const c = C.parseChordSymbol(syms[0] ?? 'C');
      const root = c ? C.chroma(c.root) : 0;
      const steps = solo ? 8 : 3;
      for (let k = 0; k < steps; k++) {
        const t0 = b.start + ((k + 0.5) * len) / steps;
        const m = 72 + root + [0, 3, 5, 7, 10, 12, 7, 5][(k + seed) % 8];
        const n = [r4(t0), r4(t0 + (len / steps) * 0.8), m, r4(0.5 + 0.4 * rng.next())];
        notes.push(n);
        leadNotes.push(n);
      }
    }
  });
  const byStart = (a, b) => a[0] - b[0] || a[2] - b[2];
  return { notes: notes.sort(byStart), leadNotes: leadNotes.sort(byStart) };
}

export default (C) => {
  const casos = [];
  const add = (fn, ...args) => casos.push([fn, ...args]);
  const N = (l, a = 0) => ({ letter: l, accidental: a });
  const SB = (id) => C.SONGBOOK.find((s) => s.id === id);
  const songs = ['oda-alegria', 'cumpleanos', 'let-it-be', 'hotel-california', 'take-five', 'joy-world', 'noche-de-paz', 'wonderwall', 'andaluza', 'blue-bossa'];
  const recs = songs.map((id, i) => grabar(C, SB(id), 100 + i * 7, i % 3 === 0 ? 12 : 16));
  const keys = [C.key(N('C'), 'major'), C.key(N('A'), 'minor'), C.key(N('E', -1), 'major'), C.key(N('F', 1), 'minor'), C.key(N('B'), 'major'), C.key(N('D'), 'minor'), C.key(N('G', -1), 'major'), C.key(N('C', 1), 'major'), C.key(N('A', -1), 'minor')];

  /* ---------------- songExport ---------------- */
  for (const rec of recs) {
    const ts = [rec.bars[0].start - 1, rec.bars[0].start, rec.bars[1].start + 0.3, rec.bars[rec.bars.length - 1].end, rec.bars[rec.bars.length - 1].end + 2.5, ...rec.vocals.slice(0, 10).map((n) => n[0])];
    add('beatClockAt', rec.bars, rec.bpb, ts);
    add('notesToBeats', rec.vocals, rec.bars, { beatsPerBar: rec.bpb });
    add('notesToBeats', rec.bass, rec.bars, { monophonic: true, beatsPerBar: rec.bpb });
    add('notesToBeats', rec.harmony.slice(0, 120), rec.bars);
    const bn = C.notesToBeats(rec.harmony.slice(0, 80), rec.bars, { beatsPerBar: rec.bpb });
    add('beatNotesToTabEvents', bn, 0, undefined, rec.bpb);
    add('beatNotesToTabEvents', bn, 2);
    add('beatNotesToTabEvents', bn, 1, 3, rec.bpb);
    add('chordTrackNotes', rec.bars, rec.bpb);
  }
  add('beatClockAt', [], 4, [0, 1.5, -2]);
  add('beatClockAt', [{ start: 1, end: 1, bar: 'C' }, { start: 1, end: 3, bar: 'G' }], 4, [0, 1, 2, 3, 4]);
  add('notesToBeats', [], []);
  add('notesToBeats', [[0.5, 0.6, 60, 2], [0.5, 0.55, 48, 0.1], [0.5, 0.7, 52, 0.4], [1, 1.01, 50, 0.5]], [], { monophonic: true });
  add('chordTrackNotes', [{ start: 0, end: 2, bar: '' }, { start: 2, end: 4, bar: 'Xx C/E  Bbmaj7' }], 3);
  add('drumTrackNotes', Object.values(C.DRUM_PRESETS).slice(0, 6).map((p) => p.pattern ?? p), 4);
  add('drumTrackNotes', [{ steps: 16, hits: { hihat: [0, 2, 4], kick: [0, 8], snare: null } }, { steps: 12, hits: { openhat: [3], tom: [1, 5] } }], 3);
  add('drumTrackNotes', [], 4);

  /* ---------------- leadSheet ---------------- */
  add('SHEET_LEVEL_LABEL');
  add('XML_DIVISIONS');
  add('XML_TYPE');
  add('XML_KIND');
  const lines = [];
  for (const rec of recs) {
    add('vocalLine', rec.vocals);
    add('vocalLine', rec.vocals, { minLength: 0.25 });
    lines.push(C.vocalLine(rec.vocals));
  }
  add('vocalLine', recs[0].harmony.slice(0, 60));
  add('vocalLine', []);
  add('vocalLine', [[0, 0.03, 60, 1]]);
  add('vocalLine', [[0.1, 0.5, 60, 0.5], [0.1, 0.5, 72, 0.6], [0.3, 0.9, 64, 0.9]]);
  add('vocalLine', [[-0.5, 0.5, 60, 0.5]]);
  for (const bpb of [2, 3, 4, 5, 6])
    for (let beat = 0; beat < bpb; beat += 0.25)
      for (const len of [0.25, 0.75, 1, 1.5, 2.25, 3, 3.5])
        if (beat + len <= bpb) {
          add('figures', beat, len, bpb);
          if ((beat * 4) % 3 === 0) add('figures', beat, len, bpb, true);
        }
  recs.forEach((rec, i) => {
    for (const level of ['facil', 'medio', 'completo']) add('leadSheet', lines[i], rec.bars, { level, beatsPerBar: rec.bpb, key: rec.key });
    add('leadSheet', lines[i], rec.bars, { beatsPerBar: rec.bpb });
    add('leadSheet', C.vocalLine(rec.bass), rec.bars, { level: 'medio', beatsPerBar: rec.bpb, key: rec.key, clef: 'F' });
  });
  add('leadSheet', [], [], {});
  add('leadSheet', [[0.2, 0.4, 60]], [{ start: 0, end: 2, bar: 'C' }]);
  add('leadSheet', [[0.0, 3.9, 30], [4.1, 7.5, 95]], [{ start: 0, end: 2, bar: 'C G' }, { start: 2, end: 4, bar: 'Am' }, { start: 4, end: 6, bar: 'F' }, { start: 6, end: 8, bar: '' }], { level: 'facil' });
  for (const k of [...keys, null]) add('keySpellerOn', k, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], [59, 60, 61, 70, 71, 72, 48, 83]);
  add('xmlEscape', 'Tom & Jerry <3> "x"');
  recs.slice(0, 4).forEach((rec, i) => {
    add('leadSheetXmlFrom', lines[i], rec.bars.slice(0, 8), { level: ['facil', 'medio', 'completo', 'medio'][i], beatsPerBar: rec.bpb, key: rec.key }, { title: `${rec.song} <&>`, key: rec.key, tempo: rec.tempo + 0.4 });
  });
  add('leadSheetXmlFrom', lines[4], recs[4].bars.slice(0, 6), { beatsPerBar: 5 }, { title: 'Sin tonalidad', key: null, tempo: null, partName: 'Flauta' });
  add('leadSheetXmlFrom', C.vocalLine(recs[2].bass), recs[2].bars.slice(0, 6), { clef: 'F', key: recs[2].key }, { title: 'Bajo', key: keys[6], tempo: 0 });
  add('leadSheetXml', C.leadSheet(lines[1], recs[1].bars.slice(0, 4), { beatsPerBar: 3, key: keys[3] }), { title: 'Directo', key: keys[3] });
  add('leadSheetXml', { measures: [{ events: [{ beat: 0, length: 1, midi: 61, tie: true }, { beat: 1, length: 1, midi: 61 }, { beat: 2, length: 0.5, midi: 70 }, { beat: 2.5, length: 0.5, midi: 70 }, { beat: 3, length: 1, midi: null }], chords: [{ beat: 0, symbol: 'C#m7' }, { beat: 2, symbol: 'Bbdim' }] }], beatsPerBar: 4, octaveShift: 0, clef: 'G' }, { title: 't', key: keys[2] });

  /* ---------------- noteEdit ---------------- */
  add('DOUBT_CONFIDENCE');
  const editRaw = recs[3].vocals.slice(0, 30).map((n, i) => [n[0], n[1], n[2] + (i % 5 === 0 ? 0.4 : 0), i % 4 === 0 ? 0.01 : n[3] / 20]);
  add('toEditNotes', editRaw);
  add('toEditNotes', editRaw, editRaw.map((_, i) => i % 3 === 0));
  add('toEditNotes', recs[0].harmony.slice(0, 40), [], { poly: true });
  add('toEditNotes', [[1, 1, 60, 0.5], [2, 1.5, 60, 0.5], [0, null, 60, 0.3], [0.5, 0.9, 62], [0.4, 0.8, 64, 0.2]]);
  const edits = [C.toEditNotes(editRaw, editRaw.map((_, i) => i % 7 === 0)), C.toEditNotes(recs[0].harmony.slice(0, 40), [], { poly: true }), C.toEditNotes(recs[5].vocals.slice(0, 25))];
  for (const [li, list] of edits.entries()) {
    const poly = li === 1;
    add('fromEditNotes', list);
    add('editedNotesFile', list, 'base-hash', '2026-01-02T03:04:05.000Z');
    add('nextNoteId', list);
    add('reviewProgress', list);
    for (const id of [1, 7, 99]) {
      add('transposeNote', list, id, 1);
      add('transposeNote', list, id, -12);
      add('resizeNote', list, id, 0.25, { poly });
      add('resizeNote', list, id, -5, { poly });
      if (id === 1) add('resizeNote', list, id, 0);
      add('splitNote', list, id);
      add('splitNote', list, id, list.find((n) => n.id === id)?.start + 0.05);
      add('mergeWithNext', list, id);
      add('deleteNote', list, id);
      add('setChecked', list, id, true);
      if (id === 7) add('setChecked', list, id, false);
    }
    for (const [s, len, m] of [[0, 0.5, 60], [list[2].start + 0.01, 0.3, list[2].midi], [list[4].start, 0.2, 70], [list[5].end - 0.01, 2, 65.6], [-3, 0.01, 10], [50, 1, 200]]) {
      add('addNote', list, s, len, m);
      add('addNote', list, s, len, m, { poly: true });
    }
    add('doubtReasonAll', list, null, null);
    add('doubtReasonAll', list, 0.03, { poly });
    add('doubtReason', list, 2);
  }
  add('doubtReason', [{ id: 1, start: 0, end: 0.5, midi: 60, conf: 0.5, checked: false }, { id: 2, start: 0.6, end: 1, midi: 74, conf: 0.5, checked: false }, { id: 3, start: 1.1, end: 1.5, midi: 61, conf: 0.5, checked: false }], 1);
  add('splitNote', [{ id: 1, start: 0, end: 0.06, midi: 60, conf: 0.5, checked: false }], 1);
  add('mergeWithNext', [], 1);
  add('deleteNote', [{ id: 4, start: 0, end: 0.5, midi: 60, conf: 0.5, checked: false }], 4);
  add('nextNoteId', []);
  for (const data of [null, 0, 'x', [], { notes: 'no' }, { notes: [] }, { base: 'b', savedAt: 's', notes: [[0, 1, 60, 0.5], [0, 1], 'x', [0, 1, null], [1, 2, 62], [2, 3, 64, 'a']], checked: [1, 0, 'x', null] }, { notes: [[0, 1, 60]], checked: 'no', base: 3 }])
    add('parseEditedNotes', data);
  add('notesHash', []);
  add('notesHash', editRaw);
  add('notesHash', recs[1].harmony);
  add('notesHash', [[-1.234, 5e9, -70.5, 0], [1e12, -1e12, 3.5, 0]]);
  for (let m = 0; m <= 127; m += 7) add('solfegeName', m + (m % 2 ? 0.4 : 0));
  add('solfegeName', -5);
  for (const b of [0, 0.1, 0.17, 0.2, 0.3, 0.4, 0.6, 0.9, 1.2, 1.3, 1.8, 2.5, 3.6, 4.4, 5, 5.1, 7, 9.9, 30]) add('durationName', b);
  for (const rec of recs.slice(0, 5))
    for (const n of rec.vocals.slice(0, 6)) {
      add('notePlace', rec.bars, { start: n[0], end: n[1] }, rec.bpb);
      add('sixteenthAt', rec.bars, n[0], rec.bpb);
    }
  add('notePlace', [], { start: 1, end: 2.5 });
  add('sixteenthAt', [], 3);
  add('sixteenthAt', recs[0].bars, -5);
  add('sixteenthAt', recs[0].bars, 1e4);
  add('sixteenthAt', [{ start: 0, end: 0.1, bar: '' }], 0.05);

  /* ---------------- pianoPlayable ---------------- */
  add('HAND_SPAN');
  add('HAND_MAX_NOTES');
  const prng = C.createRNG(4242);
  const piano = (n, spread) => {
    const out = [];
    let t = 0.3;
    for (let i = 0; i < n; i++) {
      const size = 1 + prng.int(0, 7);
      const base = 36 + prng.int(0, 40);
      for (let k = 0; k < size; k++) out.push([r4(t + prng.next() * spread), r4(t + 0.05 + prng.next() * 0.6), base + prng.int(0, 30), r4(prng.next())]);
      if (prng.next() < 0.2) out.push([r4(t + 0.02), r4(t + 0.05), base, 0.05]);
      t += 0.05 + prng.next() * 0.4;
    }
    return out;
  };
  const pianos = [piano(40, 0.02), piano(60, 0.05), piano(30, 0.002)];
  for (const p of [...pianos, ...recs.slice(0, 6).map((r) => r.harmony)]) {
    add('playablePiano', p);
    add('playablePiano', p, { span: 10, maxNotes: 3 });
  }
  add('playablePiano', []);
  add('playablePiano', [[0, 1, 60, 0.5], [0.01, 1, 60, 0.5], [0.02, 1, 84, 0.5], [0.03, 1, 36, 0.5], [0.05, 0.2, 30, 0.5], [0.06, 0.2, 100, 0.5], [0.1, 0.5, 48, 0.5], [0.12, 0.5, 96, 0.9]]);
  // Pulsos: los de verdad (dos por compás de 4 = cada negra) o los que no casan.
  for (const rec of recs.slice(0, 5)) {
    const beats = [];
    rec.bars.forEach((b) => {
      for (let k = 0; k < rec.bpb; k++) beats.push(r4(b.start + ((b.end - b.start) * k) / rec.bpb + 0.01 * Math.sin(k)));
    });
    const halfBeats = [];
    for (let i = 0; i + 1 < beats.length; i++) halfBeats.push(beats[i], r4((beats[i] + beats[i + 1]) / 2));
    const ts = rec.vocals.slice(0, 12).map((n) => n[0]).concat([rec.bars[0].start - 1, beats[beats.length - 1] + 1]);
    add('pulseClockAt', rec.bars, beats, rec.bpb, 1, ts);
    add('pulseClockAt', rec.bars, halfBeats, rec.bpb, 2, ts);
    add('pulseClockAt', rec.bars, beats.filter((_, i) => i % 2 === 0), rec.bpb, 0.5, ts);
    add('pulseClockAt', rec.bars, beats.map((b) => b + 0.3), rec.bpb, 1, ts);
    add('pulseClockAt', rec.bars, beats.slice(0, 5), rec.bpb, 1, ts);
    add('pulseClockAt', rec.bars, null, rec.bpb, 1, ts);
  }
  add('pulseClockAt', recs[0].bars, [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], 4, 1, [0.5]);
  for (const rec of recs.slice(0, 6)) for (const bpm of [null, 0, 40, 57.9, 58, 100, 149.9, 150, 175]) add('writtenBars', rec.bars, bpm);
  add('writtenBars', [{ start: 0, end: 1, bar: 'C\tG  Am' }, { start: 1, end: 2, bar: '' }, { start: 2, end: 3, bar: 'F' }], 160);
  add('writtenBars', [{ start: 0, end: 1, bar: '' }, { start: 1, end: 2, bar: 'D' }], 160);
  add('writtenBars', [{ start: 0, end: 1, bar: 'C' }], 160);
  add('writtenBars', [{ start: 0, end: 2, bar: 'C G' }, { start: 2, end: 4, bar: ' ' }], 30);

  /* ---------------- barCheck ---------------- */
  for (const rec of recs) {
    const noisy = rec.harmony.concat(pianos[rec.bpb % 3].map((n) => [n[0] + rec.bars[0].start, n[1] + rec.bars[0].start, n[2], n[3]]));
    add('suspiciousBars', noisy, rec.bars, rec.key);
    add('suspiciousBars', rec.harmony, rec.bars, null);
  }
  add('suspiciousBars', [], [], null);
  add('suspiciousBars', pianos[0], [], keys[0]);

  /* ---------------- pianoScore ---------------- */
  recs.forEach((rec, i) => {
    const hands = C.playablePiano(rec.harmony.concat(rec.vocals));
    for (const level of ['facil', 'medio', 'completo']) {
      if (i < 3) add('pianoSheet', rec.harmony.concat(rec.vocals), rec.bars, { level, beatsPerBar: rec.bpb });
      if (i % 3 === 1) add('pianoSheet', hands, rec.bars, { level, beatsPerBar: rec.bpb });
    }
    if (i < 5) add('pianoSheetNotesFrom', hands, rec.bars, { level: ['facil', 'medio', 'completo'][i % 3], beatsPerBar: rec.bpb });
  });
  // Tresillos: notas en los tercios del tiempo.
  const tripRec = recs[2];
  const trip = [];
  tripRec.bars.slice(0, 6).forEach((b, i) => {
    const beatLen = (b.end - b.start) / 4;
    for (let k = 0; k < 4; k++) {
      const subs = (i + k) % 3 === 0 ? [0, 1 / 3, 2 / 3] : (i + k) % 3 === 1 ? [0, 0.5] : [0, 0.25, 0.5, 0.75];
      for (const f of subs) trip.push([r4(b.start + (k + f) * beatLen + 0.005), r4(b.start + (k + f) * beatLen + beatLen / 3), 64 + ((i * 3 + k) % 7), 0.6]);
    }
    trip.push([r4(b.start), r4(b.end - 0.05), 45, 0.7]);
  });
  for (const level of ['facil', 'medio', 'completo']) add('pianoSheet', trip, tripRec.bars.slice(0, 6), { level });
  add('pianoSheetXmlFrom', trip, tripRec.bars.slice(0, 6), { level: 'completo' }, { title: 'Tresillos', key: tripRec.key, tempo: 92.6 });
  add('pianoSheetXmlFrom', C.playablePiano(recs[0].harmony), recs[0].bars.slice(0, 5), { level: 'medio' }, { title: 'Oda', key: keys[4], tempo: null });
  add('pianoSheetXmlFrom', recs[4].harmony, recs[4].bars.slice(0, 4), { level: 'facil', beatsPerBar: 5 }, { title: 'Take five', key: recs[4].key, partName: 'Piano & voz' });
  add('pianoSheetXmlFrom', [], [{ start: 0, end: 2, bar: 'C' }, { start: 2, end: 4, bar: 'G7' }], {}, { title: 'vacía', key: keys[7] });
  add('pianoSheetXml', C.pianoSheet(recs[1].harmony, recs[1].bars.slice(0, 3), { beatsPerBar: 3 }), { title: 'Directo', key: keys[8], tempo: 120 });
  for (const rec of recs.slice(0, 4)) {
    const beats = [];
    rec.bars.forEach((b) => {
      for (let k = 0; k < rec.bpb; k++) beats.push(r4(b.start + ((b.end - b.start) * k) / rec.bpb + 0.02 * Math.cos(3 * k)));
    });
    add('pianoSheetPulse', rec.harmony, rec.bars, { level: 'medio', beatsPerBar: rec.bpb }, beats, 1);
  }
  add('tripletBeats', []);
  add('tripletBeats', [10, 10.408, 10.667, 11, 11.33, 11.5, 12.26, 12.6]);
  add('singTargets', [[0, 0.5, 60], [0.61, 1, 62], [1.11, 1.5, 64], [1.615, 2, 65], [2.1, 2.5, 67]]);
  add('tripletBeats', [0, 0.333, 0.667, 1, 1.5, 2, 2.25, 2.5, 3.34, 3.66, 3.98, 4.02, 5.31, -0.03, 7.96]);
  add('tripletBeats', trip.map((n) => C.beatClock(tripRec.bars, 4)(n[0])));
  add('pianoSheet', [[0, 1, 60, 0.5, 2], [0.5, 1, 40, 0.5, 1], [0.5, 1, 72, 0.5, 0], [1, 0.5, 60, 0.5]], [{ start: 0, end: 2, bar: 'C' }], { level: 'completo' });

  /* ---------------- singing ---------------- */
  add('SING_TOLERANCE');
  add('SING_LEVEL_LABEL');
  add('RATING_LABEL');
  for (const [s, t] of [[60, 60], [60.3, 60], [48.2, 60], [71.9, 60], [66, 60], [54, 60], [59.5, 72], [80.1, 61], [61, 80.1], [65.99, 60]]) add('pitchErrorCents', s, t);
  for (const a of [-0.1, 0, 0.29, 0.3, 0.55, 0.74, 0.75, 0.9, 1]) add('ratePhrase', a);
  for (const [li, line] of lines.slice(0, 6).entries()) {
    const ts = [-1, line[0]?.[0] ?? 0, 0.5, 3.3, 7.7, 12.1, 40];
    for (const t of ts) {
      add('noteAt', line, t);
      add('octaveRefs', line, t);
    }
    add('singPhrases', line);
    add('singPhrases', line, 0.3);
    add('singTargets', line);
    add('singTargets', recs[li].vocals.map((n) => [n[0], n[1], n[2]]));
    add('singTargets', recs[li].vocals.map((n) => [n[0], n[1], n[2]]), { words: line.filter((_, i) => i % 3 !== 1).map((n) => ({ start: n[0] + 0.05, end: n[1] - 0.05 })) });
  }
  add('noteAt', [], 1);
  add('octaveRefs', [], 1);
  add('octaveRefs', [[0, 1, 60], [5, 6, 62]], 3);
  for (const [m, refs] of [[48.3, [60]], [72, [60, 64]], [53, [60, 41]], [60, []], [66, [60]], [54, [60]]]) add('foldToRefs', m, refs);
  // Práctica de canto: lo que cantas, con desafinación, octavas y silencios.
  lines.slice(0, 4).forEach((line, li) => {
    const srng = C.createRNG(900 + li);
    const ops = [];
    let t = 0;
    const end = (line[line.length - 1]?.[1] ?? 5) + 1;
    for (; t < end; t += 0.05 + 0.03 * srng.next()) {
      const i = C.noteAt(line, t - 0.1);
      const r = srng.next();
      const sung = i < 0 || r < 0.1 ? null : line[i][2] + (r < 0.2 ? -12 : 0) + (srng.next() - 0.5) * (li + 1) * 0.8;
      ops.push(['u', r4(t), sung === null ? null : r4(sung)]);
      if (ops.length % 60 === 0) ops.push(['acc', ops.length % 4], ['at', r4(t)], ['res']);
    }
    ops.push(['u', 0.2, 60], ['list'], ['res'], ['acc', 0], ['acc', 99]);
    add('singScorerOps', line, ['facil', 'media', 'dificil', 'otro'][li], [null, 0.1, 0, 0.25][li], ops);
  });
  add('singScorerOps', [], null, null, [['u', 0, 60], ['res']]);
  add('singScorerOps', lines[0], 'media', null, [['u', 1, 60], ['reset'], ['u', 2, 61], ['res']]);
  const voiceSpec = { sr: 8000, n: 24000, seed: 5, noise: 0.002, tones: [[220, 0.3, 3, 0.5, 0.3, 0, 5, 30, 1.1], [247, 0.25, 3, 0.5, 1.5, 0, 0, 0, 2.4], [196, 0.02, 1, 0.5, 2.5]] };
  add('voiceActivityAt', voiceSpec, [-0.1, 0, 0.2, 0.4, 0.9, 1.2, 1.6, 2.3, 2.6, 2.95, 3.5]);
  add('voiceActivityAt', { sr: 8000, n: 100, seed: 1 }, [0, 0.01]);
  add('singTargetsSig', [[0.2, 0.9, 57], [0.95, 1.05, 58], [1.5, 2.3, 59], [2.5, 2.9, 55], [3.5, 4, 60]], voiceSpec);

  /* ---------------- arrange ---------------- */
  add('MELODY_RANGE');
  add('MELODY_SOURCE_LABEL');
  for (const rec of recs) {
    add('skyline', rec.harmony);
    if (rec.bpb !== 4) add('skyline', rec.harmony, 55);
    if (rec.bpb !== 4) add('skyline', rec.harmony, 0, false);
    add('pickMelody', { vocals: rec.vocals, piano: rec.harmony });
    if (rec.bpb !== 4) add('pickMelody', { vocals: rec.vocals.slice(0, 10), violin: rec.vocals.slice(0, 5), piano: rec.harmony.slice(0, 60), guitar: rec.harmony });
    if (rec.bpb === 4) add('pickMelody', { guitar: rec.harmony.map((n) => [n[0], n[1], n[2] - 12, n[3]]) }, 8);
    add('fitRange', C.vocalLine(rec.vocals), 52, 79);
    add('fitRange', rec.bass, 64, 86);
    add('bassLine', rec.bars, { bass: rec.bass });
    add('bassLine', rec.bars, { harmony: rec.harmony });
    add('bassLine', rec.bars, {});
    const rhythm = C.accompanimentRhythm(rec.bars, rec.harmony, rec.bpb);
    add('accompanimentRhythm', rec.bars, rec.harmony, rec.bpb);
    add('accompanimentRhythm', rec.bars, rec.harmony.filter((n) => n[0] < rec.bars[3].start), rec.bpb);
    for (const [target, strings] of [['guitar', 6], ['ukelele', 4], ['charango', 5], ['guitar', 4], ['charango', 10]].slice(0, rec.bpb === 4 ? 2 : 5)) add('chordAccompaniment', target, rec.bars, rhythm, strings, rec.bpb);
    add('beatToSecondsAt', rec.bars, rec.bpb, [-2, 0, 1.5, 7.25, 30, 500]);
    add('pianoArrangement', rec.bars, C.vocalLine(rec.vocals), rhythm, rec.bpb);
    add('pianoArrangement', rec.bars, null, [], rec.bpb);
  }
  add('pickMelody', {});
  add('fitRange', [], 0, 1);
  add('fitRange', [[0, 1, 20, 7, 8], [1, 2, 100]], 60, 64);
  add('chordAccompaniment', 'bass', recs[0].bars, [[0]], 4);
  add('chordAccompaniment', 'guitar', [{ start: 0, end: 2, bar: 'Xx' }, { start: 2, end: 4, bar: '' }, { start: 4, end: 6, bar: 'C G' }], [[0, 1], [0], [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]], 6);
  add('accompanimentRhythm', [], [], 4);
  add('accompanimentRhythm', [{ start: 0, end: 2, bar: 'C' }], [], 3);
  add('beatToSecondsAt', [], 4, [3]);

  /* ---------------- guitarParts ---------------- */
  add('TAB_LEVEL_LABEL');
  add('PASSAGE_LABEL');
  add('SOLO_LABEL');
  add('GUITAR_ROLE_LABEL');
  for (const sym of ['C', 'Am', 'G7', 'F#m7b5', 'Bbmaj7', 'E5', 'Dsus4', 'Asus2', 'C/E', 'Cadd9', 'Ebdim7', 'Xx', '', 'G#aug', 'D9', 'Fm6', 'B13']) add('guitarVoicing', sym);
  for (const [t, m] of [[0, false], [9, true], [3, false], [11, true], [6.5, false]]) add('keyScalePcs', t, m);
  for (const h of [{ time: 0, midis: [40, 47], sounding: 2 }, { time: 0, midis: [40, 47, 52], sounding: 3, spread: 0.01 }, { time: 0, midis: [45, 52, 57], spread: 0.05, sounding: 3 }, { time: 0, midis: [40, 45], sounding: 2 }, { time: 0, midis: [40, 52, 59], sounding: 3 }, { time: 0, midis: [40], sounding: 1 }, { time: 0, midis: [40, 47, 52, 55], sounding: 4 }])
    add('isPowerChord', h);
  const gtr = recs.slice(0, 7).map((rec, i) => ({ rec, ...guitarras(C, rec, 70 + i, i % 2 ? [4, 5, 6] : [0, 1, rec.bars.length - 2, rec.bars.length - 1]) }));
  for (const [gi, { rec, notes, leadNotes }] of gtr.entries()) {
    const hits = C.hitsFromNotes(notes);
    add('hitsFromNotes', notes);
    add('guitarPassages', hits, rec.bars, { exactNotes: true });
    add('guitarPassages', hits.map((h) => ({ time: h.time, midis: h.midis, sounding: h.sounding })), rec.bars);
    const { barKinds } = C.guitarPassages(hits, rec.bars, { exactNotes: true });
    const scale = C.keyScalePcs(C.chroma(rec.key.tonic), rec.key.mode === 'minor');
    const lv = ['facil', 'media', 'completa'];
    add('guitarTabEvents', hits, rec.bars, barKinds, rec.bpb, null, { level: lv[gi % 3] });
    add('guitarTabEvents', hits, rec.bars, barKinds, rec.bpb, { fromBar: 2, toBar: 6 }, { level: lv[(gi + 1) % 3], lead: true, scale });
    add('guitarTabEvents', hits, rec.bars, barKinds, rec.bpb, { fromBar: 0, toBar: 4 }, { level: lv[(gi + 2) % 3], lead: gi % 2 === 0 });
    add('guitarTabEvents', hits, rec.bars, barKinds.map(() => 'notas'), rec.bpb, null, { scale });
    add('guitarTabEvents', hits.map((h) => ({ ...h, end: undefined, amp: undefined })), rec.bars, barKinds.map(() => 'acordes'), rec.bpb, null, {});
    const vocals = rec.bars.map((_, b) => (b < 2 || b >= rec.bars.length - 2 || (b >= 4 && b <= 6) ? 0.01 : 0.5 + 0.1 * Math.sin(b)));
    const level = rec.bars.map((_, b) => 0.3 + (vocals[b] < 0.1 ? 0.4 : 0) + 0.05 * Math.cos(b));
    add('separateGuitars', notes, rec.bars);
    add('separateGuitars', notes, rec.bars, { vocals, guitarLevel: level });
    add('separateGuitars', notes, rec.bars, { method: 'line', vocals });
    add('separateGuitars', notes, rec.bars, { leadNotes, vocals, guitarLevel: level });
    if (gi < 2) add('separateGuitars', notes, rec.bars, { leadNotes: [] });
    add('splitGuitarLayers', hits, rec.bars);
  }
  // Arpegios, silencios y tramos cortos (que se los queda el vecino).
  {
    const bars = Array.from({ length: 10 }, (_, i) => ({ start: i * 2, end: i * 2 + 2, bar: ['C', 'Am', 'F G', 'C', 'Dm', 'G7', 'C', 'Em', 'Am', 'C'][i] }));
    const hits = [];
    const arp = { C: [48, 55, 60, 64], Am: [45, 52, 57, 60], 'F G': [41, 48, 53, 57], Dm: [50, 57, 62, 65], G7: [43, 50, 53, 59], Em: [40, 47, 52, 55] };
    bars.forEach((b, i) => {
      if (i === 3 || i === 7) return;
      const notes = arp[b.bar] ?? [60, 62, 64, 65];
      for (let k = 0; k < 8; k++) {
        const t = b.start + k * 0.25;
        if (i === 5 && k % 2) hits.push({ time: t, midis: [43, 47, 50, 55], sounding: 4, spread: 0.02, end: t + 0.2, amp: 0.7 });
        else hits.push({ time: t, midis: [i === 8 ? 61 + k : notes[k % 4]], sounding: 1, end: t + 0.2 + 0.1 * (k % 3), spread: 0, amp: 0.2 + 0.1 * k });
      }
    });
    const { barKinds } = C.guitarPassages(hits, bars, { exactNotes: true });
    add('guitarPassages', hits, bars, { exactNotes: true });
    add('guitarPassages', hits, bars);
    for (const level of ['facil', 'media', 'completa']) add('guitarTabEvents', hits, bars, barKinds, 4, null, { level, scale: [0, 2, 4, 5, 7, 9, 11] });
    add('guitarTabEvents', hits, bars, barKinds, 4, { fromBar: 1, toBar: 9 }, { lead: true });
  }
  // Más compases con solista para que splitGuitarLayers la encuentre (≥ 8 compases).
  const longRec = grabar(C, SB('hotel-california'), 7, 24);
  const longG = guitarras(C, longRec, 3, [2, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21]);
  add('splitGuitarLayers', C.hitsFromNotes(longG.notes), longRec.bars);
  add('separateGuitars', longG.notes, longRec.bars, { vocals: longRec.bars.map((_, b) => (b % 2 ? 0.02 : 0.6)), guitarLevel: longRec.bars.map((_, b) => (b % 2 ? 0.9 : 0.4)) });
  add('separateGuitars', [], recs[0].bars);
  add('separateGuitars', longG.notes, []);
  add('splitGuitarLayers', [], []);
  add('hitsFromNotes', []);
  // Guitarra de verdad (señal): rasgueos y punteos sintéticos.
  const hz = (m) => 440 * 2 ** ((m - 69) / 12);
  const strum = (t0, midis, amp = 0.12) => midis.map((m, j) => [hz(m), amp, 5, 0.55, t0 + j * 0.008, 3]);
  const gspec = { sr: 11025, n: 11025 * 2, seed: 9, noise: 0.002, tones: [...strum(0.1, [40, 47, 52, 55, 59, 64]), ...strum(0.6, [45, 52, 57, 60, 64]), [hz(76), 0.25, 4, 0.5, 1.1, 4], [hz(79), 0.25, 4, 0.5, 1.4, 4], ...strum(1.7, [43, 47, 50, 55, 59, 67])] };
  add('sigGuitar', gspec, null);
  add('sigGuitar', { ...gspec, n: 11025, drive: 3 }, 15);
  add('sigGuitar', { sr: 8000, n: 8000, seed: 2, tones: [[hz(64), 0.3, 3, 0.5, 0.2, 2], [hz(69), 0.3, 3, 0.5, 0.5, 2]] }, null);
  add('sigGuitar', { sr: 8000, n: 400, seed: 2 }, null);

  /* ---------------- drumParts ---------------- */
  const kick = (t, a = 0.9) => [[t, a, 25, 55, t + 0.3], [t, a * 0.4, 80, 0]];
  const snare = (t, a = 0.6) => [[t, a, 30, 0], [t, a * 0.6, 35, 190]];
  const hat = (t, a = 0.25, d = 70) => [[t, a, d, 0]];
  const groove = (bars, bpm, extra = () => []) => {
    const out = [];
    const beat = 60 / bpm;
    for (let b = 0; b < bars; b++)
      for (let k = 0; k < 8; k++) {
        const t = 0.1 + (b * 8 + k) * (beat / 2);
        out.push(...hat(t, 0.2 + 0.05 * (k % 2), k === 7 && b % 2 ? 8 : 70));
        if (k === 0 || k === 5) out.push(...kick(t));
        if (k === 2 || k === 6) out.push(...snare(t));
        out.push(...extra(b, k, t));
      }
    return out;
  };
  const dspec = { sr: 16000, n: 16000 * 3, seed: 21, noise: 0.001, bursts: groove(2, 120, (b, k, t) => (b === 1 && k === 7 ? [[t + 0.12, 0.5, 20, 110]] : [])) };
  add('sigDrums', dspec);
  add('sigDrums', { sr: 11025, n: 11025, seed: 3, bursts: [...kick(0.1), ...snare(0.1), ...hat(0.5), ...snare(0.8, 0.3)] });
  add('sigDrums', { sr: 8000, n: 300, seed: 3 });
  const strokesOf = (bars, seed) => {
    const rng = C.createRNG(seed);
    const out = [];
    bars.forEach((b, i) => {
      const len = b.end - b.start;
      for (let s = 0; s < 16; s++) {
        const t = b.start + (s * len) / 16 + 0.01 * (rng.next() - 0.5);
        if (s % 2 === 0) out.push({ time: r4(t), voice: s % 8 === 6 && i % 4 === 3 ? 'openhat' : 'hihat', level: r4(rng.next()) });
        if (s === 0 || s === 10 || (i % 3 === 2 && s === 7)) out.push({ time: r4(t), voice: 'kick', level: 1 });
        if (s === 4 || s === 12) out.push({ time: r4(t + 0.004), voice: i % 5 === 4 ? 'tom' : 'snare', level: 0.8 });
      }
    });
    return out.sort((a, b) => a.time - b.time);
  };
  for (const [i, rec] of recs.slice(0, 6).entries()) {
    const strokes = strokesOf(rec.bars, 300 + i);
    add('drumBars', strokes, rec.bars, rec.bpb);
    const patterns = C.drumBars(strokes, rec.bars, rec.bpb);
    add('drumGrooves', patterns);
    add('drumGrooves', patterns, 2);
    add('drumTrackNotes', patterns, rec.bpb);
  }
  add('drumBars', [{ time: -1, voice: 'kick', level: 1 }, { time: 0.97, voice: 'snare', level: 1 }, { time: 5, voice: 'tom', level: 1 }], [{ start: 1, end: 3 }, { start: 3, end: 5 }]);
  add('drumBars', [], [], 4);
  add('drumGrooves', [{ steps: 16, hits: { kick: [0] } }, { steps: 16, hits: {} }], 4);
  add('drumGrooves', [{ steps: 16, hits: { kick: [0, 8], snare: [4, 12] } }, { steps: 16, hits: { snare: [4, 12], kick: [0, 8] } }, { steps: 16, hits: { kick: [0, 8, 10], snare: [4, 12] } }, { steps: 16, hits: { hihat: [0, 2, 4, 6] } }], -1);

  /* ---------------- videoTab ---------------- */
  add('videoTabTuning', { found: true, instrument: 'ukulele' });
  add('videoTabTuning', { found: true });
  for (const [i, rec] of recs.slice(0, 5).entries()) {
    const notes = rec.vocals.map((n, k) => ({ time: n[0], midi: n[2], ...(k % 3 ? { string: (k % 7) + 1 } : {}) }));
    add('timedNotesToTabEvents', notes, rec.bars, rec.bpb, i % 2 ? 'ukulele' : 'guitar');
    add('timedNotesToTabEvents', notes, rec.bars, rec.bpb, 'nada', 0.5);
    add('videoTabEvents', { found: true, instrument: i % 2 ? 'ukulele' : 'guitar', notes: rec.vocals.map((n, k) => ({ onset: n[0], midi: n[2], string: (k % 6) + 1, fret: 0, bar: 0 })) }, rec.bars, rec.bpb);
  }
  add('timedNotesToTabEvents', [], recs[0].bars, 4, 'guitar');
  add('timedNotesToTabEvents', [{ time: -5, midi: 60 }, { time: 0, midi: 60 }, { time: 0.01, midi: 60 }, { time: 0.02, midi: 64, string: 0 }], [{ start: 0, end: 0 }, { start: 0, end: 2 }], 4, 'guitar');
  add('videoTabEvents', { found: false, notes: [{ onset: 1, midi: 60, string: 1, fret: 0, bar: 0 }] }, recs[0].bars, 4);
  add('videoTabEvents', { found: true, notes: [] }, recs[0].bars, 4);

  /* ---------------- karaokeVoice ---------------- */
  add('FOLD_SAFE');
  add('VOICE_HOLD_MS');
  for (const m of [40, 45, 48.5, 53, 57, 60, 61.3, 64, 67, 71, 76, 84])
    for (const [prev, refs] of [[null, []], [60, []], [null, [64]], [62, [64]], [52, [64, 66]], [70, [57, 59]], [63.3, [68]], [null, [45, 47, 50]]]) {
      add('foldReading', m, prev, refs);
      if (m % 4 === 0) add('foldReading', m, prev, refs, 0);
    }
  for (const m of [30, 44, 50, 60, 63, 69, 72, 82.02, 90]) for (const p of [44, 60, 63.3, 75]) add('foldToVoice', m, p);
  for (const line of lines.slice(0, 3))
    for (const t of [-1, 0.5, 1.33, 2.7, 4.04, 6.6, 9.1, 20])
      for (const [sigma, lead] of [[undefined, undefined], [0.05, 0], [0.3, 0.2], [0, 0.1]]) add('melodyGuide', line, t, sigma, lead);
  add('melodyGuide', [], 1);
  // Lecturas del micro: la voz original con vibrato, octavas falsas, periodo triple y silencios.
  const readingsFor = (line, seed, dt = 0.02) => {
    const rng = C.createRNG(seed);
    const out = [];
    const end = (line[line.length - 1]?.[1] ?? 3) + 0.5;
    for (let t = Math.max(0, (line[0]?.[0] ?? 0) - 0.5); t < end && out.length < 200; t += dt) {
      const i = C.noteAt(line, t);
      const r = rng.next();
      let midi = null;
      if (i >= 0 && r > 0.08) {
        midi = line[i][2] - 12 + 0.3 * Math.sin(2 * Math.PI * 5.5 * t) + 0.2 * (rng.next() - 0.5);
        if (r > 0.95) midi += 12;
        else if (r > 0.92) midi -= 19.02;
      }
      out.push({ t: r4(t), midi: midi === null ? null : r4(midi), note: i >= 0 ? line[i][2] : null, next: line[i + 1] ?? null, refs: C.octaveRefs(line, t) });
    }
    return out;
  };
  {
    const rd = readingsFor(lines[0], 31);
    const f = new C.VoiceFollower();
    add('followerOps', rd.map((x) => {
      const folded = x.midi === null ? null : C.foldReading(x.midi, f.stable, x.refs);
      f.feed({ midi: folded }, x.t * 1000, x.note);
      return [folded, r4(x.t * 1000), x.note];
    }));
    add('followerOps', [[60, 0, null], [60.2, 20, null], [59.9, 40, null], [72, 60, null], [72.1, 80, null], [60, 100, null], [72, 120, null], [72, 140, null], [72, 160, null], [null, 200, null], [null, 900, null], [65, 920, 65], [80, 940, 65]]);
  }
  const ballSets = [
    {},
    { nearGate: true, resetOnNote: true, deadzone: 0.5, squash: 0.5, maxOff: 2, offsetTau: 0.15, medianMs: 60, holdOnJump: true, graceMs: 150, anticipateMs: 120, anticipatePerSt: 10, softCap: true, leadFactor: 4, magTau: 0.2, stiffness: 30, vmax: 80, firm: 0.5, minCutoff: 1.2 },
    { followVoice: true, snap: 0.6, medianMs: 40, anticipateMs: 150, leadFactor: 2 },
    { deadzone: 0.4, useGuide: true, graceMs: 200, offsetTau: 0.3, pull: 0.7 },
  ];
  ballSets.forEach((opts, si) => {
    const line = lines[si % 3];
    const rd = readingsFor(line, 50 + si, 0.025);
    const ops = [];
    let prevStable = null;
    rd.forEach((x, k) => {
      const folded = x.midi === null ? null : C.foldReading(x.midi, prevStable, x.refs);
      if (folded !== null) prevStable = folded;
      const u = { nowMs: r4(x.t * 1000), dt: 0.025, noteMidi: x.note, restMidi: x.next ? x.next[2] : (x.note ?? 60), scoring: k % 50 < 45, next: x.next ? { midi: x.next[2], inMs: r4((x.next[0] - x.t) * 1000), maxLeadMs: 250 } : null, guideMidi: C.melodyGuide(line, x.t) };
      ops.push(['u', u, folded, x.note, 0.8]);
      if (k === 120) ops.push(['reset']);
    });
    add('ballOps', opts, ops);
  });
  add('ballOps', null, [['u', { nowMs: 0, dt: 0.02, noteMidi: null, restMidi: 60, scoring: true }, null, null, 1], ['u', { nowMs: 20, dt: 0.02, noteMidi: 62, restMidi: 62, scoring: false }, 62, 62, 1]]);
  add('octaveShiftOps', null, readingsFor(lines[1], 77).map((x) => [x.midi ?? 50, x.note]));
  add('octaveShiftOps', 1, Array.from({ length: 30 }, (_, i) => [60 + (i % 3), i % 5 === 4 ? null : 60 + (i > 15 ? 12 : 0)]));

  return casos;
};
