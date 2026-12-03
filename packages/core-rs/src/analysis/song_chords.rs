//! Acordes de una canción grabada completa (analysis/songChords.ts): pulso, tonalidad y Viterbi.
use serde::{Deserialize, Serialize};

use super::listen::{js_max, js_max_of, js_round, spell_pitch_class, OrderedMap};
use crate::theory::chord::{chord, Chord};
use crate::theory::key::{key as make_key, Key, Mode};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChromaFrame {
    pub time: f64,
    pub chroma: Vec<f64>,
    #[serde(default)]
    pub bass: Option<i32>,
    pub rms: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AudioChordSegment {
    pub start: f64,
    pub end: f64,
    pub chord: Chord,
    pub symbol: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AudioBar {
    pub start: f64,
    pub end: f64,
    pub bar: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AudioChordAnalysis {
    pub segments: Vec<AudioChordSegment>,
    pub bars: Vec<AudioBar>,
    pub key: Option<Key>,
    pub beats: Vec<f64>,
    pub downbeat: i32,
}

/* ------------------------------------------------------------------ *
 *  Pulso
 * ------------------------------------------------------------------ */

/// `onsetEnvelope(signal, sampleRate, hop = 0.01)`: Float32Array de entrada y de salida.
pub fn onset_envelope(signal: &[f32], sample_rate: f64, hop: f64) -> Vec<f32> {
    let step = 1f64.max(js_round(hop * sample_rate)) as usize;
    let n = signal.len() / step;
    let mut energy = vec![0f32; n];
    for (i, e) in energy.iter_mut().enumerate() {
        let mut sum = 0.0f64;
        for &s in &signal[i * step..(i + 1) * step] {
            let s = s as f64;
            sum += s * s;
        }
        *e = (1000.0 * (sum / step as f64)).ln_1p() as f32;
    }
    let mut out = vec![0f32; n];
    for i in 1..n {
        out[i] = js_max(0.0, energy[i] as f64 - energy[i - 1] as f64) as f32;
    }
    out
}

/// `trackBeats(onset, hop, bpm, duration)`.
pub fn track_beats(onset: &[f32], hop: f64, bpm: f64, duration: f64) -> Vec<f64> {
    if !(bpm > 0.0) || !(hop > 0.0) || !bpm.is_finite() {
        return regular_beats(duration, 0.5);
    }
    let period = 60.0 / bpm;
    let at = |t: f64| {
        let i = js_round(t / hop);
        if i >= 0.0 && i < onset.len() as f64 {
            onset[i as usize] as f64
        } else {
            0.0
        }
    };
    let mut best_phase = 0.0;
    let mut best_sum = -1.0;
    let mut phase = 0.0;
    while phase < period {
        let mut sum = 0.0;
        let mut t = phase;
        while t < duration {
            sum += js_max_of([at(t - hop), at(t), at(t + hop)]);
            t += period;
        }
        if sum > best_sum {
            best_sum = sum;
            best_phase = phase;
        }
        phase += hop;
    }
    let mut beats = Vec::new();
    let mut t = best_phase;
    let window = period * 0.08;
    while t < duration {
        let mut best = t;
        let mut best_score = -1.0;
        let mut d = -window;
        while d <= window {
            let x = d / window;
            let score = at(t + d) * (-(x * x)).exp();
            if score > best_score {
                best_score = score;
                best = t + d;
            }
            d += hop;
        }
        let chosen = if best_score > 0.05 { best } else { t };
        beats.push(chosen);
        t = chosen + period;
    }
    beats
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TuningSample {
    pub cents: f64,
    pub weight: f64,
}

/// `songTuning(samples)`: media circular pesada.
pub fn song_tuning(samples: &[TuningSample]) -> f64 {
    let (mut x, mut y) = (0.0f64, 0.0f64);
    for s in samples {
        let a = (2.0 * std::f64::consts::PI * s.cents) / 100.0;
        x += a.cos() * s.weight;
        y += a.sin() * s.weight;
    }
    if x == 0.0 && y == 0.0 {
        0.0
    } else {
        (y.atan2(x) / (2.0 * std::f64::consts::PI)) * 100.0
    }
}

/// `noteChromaAt(notes, t, cursor, window = 0.1)`: `cursor` avanza solo.
pub fn note_chroma_at(notes: &[[f64; 4]], t: f64, cursor: &mut usize, window: f64) -> Vec<f64> {
    let mut out = vec![0.0f64; 12];
    while *cursor < notes.len() && notes[*cursor][0] < t - 4.0 {
        *cursor += 1;
    }
    let mut i = *cursor;
    while i < notes.len() && notes[i][0] <= t + window {
        let n = &notes[i];
        i += 1;
        if n[1] < t - window {
            continue;
        }
        let pc = n[2] % 12.0;
        if pc >= 0.0 && pc < 12.0 && pc.fract() == 0.0 {
            out[pc as usize] += 0.3 + n[3];
        }
    }
    out
}

/// `regularBeats(duration, period = 0.5)`.
pub fn regular_beats(duration: f64, period: f64) -> Vec<f64> {
    let mut out = Vec::new();
    let mut t = 0.0;
    while t < duration {
        out.push(t);
        t += period;
    }
    out
}

/* ------------------------------------------------------------------ *
 *  Tonalidad
 * ------------------------------------------------------------------ */

const MAJOR_PROFILE: [f64; 12] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE: [f64; 12] = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

fn pearson(a: &[f64], b: &[f64]) -> f64 {
    let n = a.len() as f64;
    let ma = a.iter().fold(0.0, |s, x| s + x) / n;
    let mb = b.iter().fold(0.0, |s, x| s + x) / n;
    let (mut num, mut da, mut db) = (0.0, 0.0, 0.0);
    for i in 0..a.len() {
        let (x, y) = (a[i] - ma, b.get(i).copied().unwrap_or(f64::NAN) - mb);
        num += x * y;
        da += x * x;
        db += y * y;
    }
    if da > 0.0 && db > 0.0 {
        num / (da * db).sqrt()
    } else {
        0.0
    }
}

fn rotate(profile: &[f64; 12], tonic: usize) -> Vec<f64> {
    (0..12).map(|i| profile[(i + 12 - tonic) % 12]).collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct KeyScore {
    pub tonic: i32,
    pub minor: bool,
    pub score: f64,
}

/// `keyFromChroma(total)`: las 24 tonalidades, de mejor a peor (Krumhansl-Kessler).
pub fn key_from_chroma(total: &[f64]) -> Vec<KeyScore> {
    let mut out = Vec::new();
    for tonic in 0..12 {
        out.push(KeyScore { tonic: tonic as i32, minor: false, score: pearson(total, &rotate(&MAJOR_PROFILE, tonic)) });
        out.push(KeyScore { tonic: tonic as i32, minor: true, score: pearson(total, &rotate(&MINOR_PROFILE, tonic)) });
    }
    out.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/* ------------------------------------------------------------------ *
 *  Acordes
 * ------------------------------------------------------------------ */

#[derive(Clone, Copy, Debug)]
struct State {
    root: i32,
    minor: bool,
    none: bool,
}

const S: usize = 25;

fn states() -> Vec<State> {
    let mut v: Vec<State> = (0..12).map(|r| State { root: r, minor: false, none: false }).collect();
    v.extend((0..12).map(|r| State { root: r, minor: true, none: false }));
    v.push(State { root: 0, minor: false, none: true });
    v
}

fn template(s: &State) -> Vec<f64> {
    let mut t = vec![0.0f64; 12];
    if s.none {
        return t;
    }
    t[s.root as usize] = 1.0;
    t[((s.root + if s.minor { 3 } else { 4 }) % 12) as usize] = 1.0;
    t[((s.root + 7) % 12) as usize] = 1.0;
    t
}

fn key_fit(s: &State, tonic: i32, minor: bool) -> f64 {
    if s.none {
        return 0.0;
    }
    let deg = (s.root - tonic + 12) % 12;
    let major_tonic = if minor { (tonic + 3) % 12 } else { tonic };
    let d = (s.root - major_tonic + 12) % 12;
    if !s.minor && [0, 5, 7].contains(&d) {
        return 1.0;
    }
    if s.minor && [2, 4, 9].contains(&d) {
        return 1.0;
    }
    if minor && !s.minor && deg == 7 {
        return 0.7;
    }
    if !minor && s.minor && deg == 5 {
        return 0.5;
    }
    if !minor && !s.minor && (deg == 10 || deg == 8 || deg == 3) {
        return 0.5;
    }
    if !s.minor && (deg == 2 || deg == 4 || deg == 9) {
        return 0.3;
    }
    0.0
}

fn key_from_chords(path: &[usize], keys: &[KeyScore], st: &[State]) -> KeyScore {
    let mut beats_of: OrderedMap<usize, f64> = OrderedMap::new();
    let mut total = 0.0;
    for &si in path {
        if st[si].none {
            continue;
        }
        let c = beats_of.get(&si).copied().unwrap_or(0.0);
        beats_of.set(si, c + 1.0);
        total += 1.0;
    }
    if total == 0.0 {
        return keys[0];
    }
    let sounding: Vec<usize> = path.iter().copied().filter(|&si| !st[si].none).collect();
    let first = sounding[0];
    let last = sounding[sounding.len() - 1];
    let fit_of = |tonic: i32, minor: bool| {
        let mut fit = 0.0;
        for (si, beats) in &beats_of.0 {
            let f = key_fit(&st[*si], tonic, minor);
            fit += beats * (if f >= 1.0 { 1.0 } else if f >= 0.5 { 0.3 } else if f > 0.0 { 0.0 } else { -0.7 });
        }
        fit / total
    };
    let tonic_index = |tonic: i32, minor: bool| (if minor { 12 } else { 0 }) + tonic as usize;
    let scored: Vec<(KeyScore, f64)> = keys.iter().map(|c| (*c, fit_of(c.tonic, c.minor))).collect();
    let best_fit = js_max_of(scored.iter().map(|c| c.1));
    let mut best = keys[0];
    let mut best_home = f64::NEG_INFINITY;
    for (c, fit) in &scored {
        if *fit < best_fit - 0.04 {
            continue;
        }
        let ti = tonic_index(c.tonic, c.minor);
        let mut home = beats_of.get(&ti).copied().unwrap_or(0.0) * (if c.minor { 1.0 } else { 1.15 });
        if first == ti {
            home += total * 0.05;
        }
        if last == ti {
            home += total * 0.05;
        }
        home += total * 0.15 * c.score;
        if home > best_home {
            best_home = home;
            best = *c;
        }
    }
    best
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioChordOptions {
    #[serde(default)]
    pub beats_per_bar: Option<i32>,
    #[serde(default)]
    pub change_penalty: Option<f64>,
    #[serde(default)]
    pub bass_weight: Option<f64>,
    #[serde(default)]
    pub downbeat: Option<i32>,
}

fn sum(v: &[f64]) -> f64 {
    v.iter().fold(0.0, |a, b| a + b)
}

fn viterbi(em: &[Vec<f64>], n: usize, penalty_at: &dyn Fn(usize) -> f64) -> (Vec<usize>, f64) {
    let mut prev = em[0].clone();
    let mut back: Vec<[usize; S]> = vec![[0; S]];
    for b in 1..n {
        let p = penalty_at(b);
        let mut best_prev = 0;
        for s in 1..S {
            if prev[s] > prev[best_prev] {
                best_prev = s;
            }
        }
        let mut cur = vec![0.0f64; S];
        let mut bk = [0usize; S];
        for s in 0..S {
            let stay = prev[s];
            let jump = prev[best_prev] - p;
            if stay >= jump {
                cur[s] = stay + em[b][s];
                bk[s] = s;
            } else {
                cur[s] = jump + em[b][s];
                bk[s] = best_prev;
            }
        }
        back.push(bk);
        prev = cur;
    }
    let mut s = 0;
    for i in 1..S {
        if prev[i] > prev[s] {
            s = i;
        }
    }
    let score = prev[s];
    let mut path = vec![0usize; n];
    for b in (0..n).rev() {
        path[b] = s;
        s = back[b][s];
    }
    (path, score)
}

/// `chordsFromAudio(frames, beats, options)`.
pub fn chords_from_audio(frames: &[ChromaFrame], beats: &[f64], options: &AudioChordOptions) -> AudioChordAnalysis {
    let beats_per_bar = options.beats_per_bar.unwrap_or(4);
    let base = options.change_penalty.unwrap_or(0.9);
    let bass_weight = options.bass_weight.unwrap_or(0.6);
    if frames.is_empty() || beats.len() < 2 {
        return AudioChordAnalysis { segments: vec![], bars: vec![], key: None, beats: beats.to_vec(), downbeat: 0 };
    }
    let st = states();
    let templates: Vec<Vec<f64>> = st.iter().map(template).collect();

    // 1. Lo que suena en cada pulso.
    let n = beats.len();
    let mut chroma_by = vec![vec![0.0f64; 12]; n];
    let mut bass_by = vec![vec![0.0f64; 12]; n];
    let mut rms_by = vec![0.0f64; n];
    let mut count_by = vec![0.0f64; n];
    let mut bi = 0;
    let loudest = js_max_of(frames.iter().map(|f| f.rms));
    for f in frames {
        while bi + 1 < n && f.time >= beats[bi + 1] {
            bi += 1;
        }
        if f.time < beats[0] {
            continue;
        }
        let max = js_max_of(f.chroma.iter().copied());
        if max > 0.0 {
            for i in 0..12 {
                chroma_by[bi][i] += f.chroma.get(i).copied().unwrap_or(f64::NAN) / max;
            }
        }
        if let Some(b) = f.bass {
            if (0..12).contains(&b) {
                bass_by[bi][b as usize] += 1.0;
            }
        }
        rms_by[bi] += f.rms;
        count_by[bi] += 1.0;
    }
    for b in 0..n {
        if count_by[b] != 0.0 {
            rms_by[b] /= count_by[b];
        }
    }

    // 2. Tonalidad.
    let mut total = vec![0.0f64; 12];
    for b in 0..n {
        let s = or1(sum(&chroma_by[b]));
        let bs = or1(sum(&bass_by[b]));
        for i in 0..12 {
            total[i] += chroma_by[b][i] / s + (0.5 * bass_by[b][i]) / bs;
        }
    }
    let keys = key_from_chroma(&total);
    let mut k = keys[0];

    // 3. Parecido de cada pulso con cada acorde.
    let silent = |b: usize| count_by[b] == 0.0 || loudest <= 0.0 || rms_by[b] <= loudest * 0.03 || chroma_by[b].iter().all(|&x| x == 0.0);
    let emission = |key_tonic: i32, key_minor: bool| -> Vec<Vec<f64>> {
        chroma_by
            .iter()
            .enumerate()
            .map(|(b, c)| {
                let bs = sum(&bass_by[b]);
                st.iter()
                    .enumerate()
                    .map(|(si, s)| {
                        if s.none {
                            return if silent(b) { 1.0 } else { -0.4 };
                        }
                        if silent(b) {
                            return -0.5;
                        }
                        let mut score = pearson(c, &templates[si]);
                        if bs > 0.0 {
                            let bp: Vec<f64> = bass_by[b].iter().map(|x| x / bs).collect();
                            let third = ((s.root + if s.minor { 3 } else { 4 }) % 12) as usize;
                            let fifth = ((s.root + 7) % 12) as usize;
                            let r = s.root as usize;
                            let out = 1.0 - bp[r] - bp[third] - bp[fifth];
                            score += bass_weight * (bp[r] + 0.3 * (bp[third] + bp[fifth]) - 0.7 * out);
                        }
                        let fit = key_fit(s, key_tonic, key_minor);
                        score += 0.12 * fit - if fit == 0.0 { 0.12 } else { 0.0 };
                        score
                    })
                    .collect()
            })
            .collect()
    };

    // 4. Viterbi.
    let mut em = emission(k.tonic, k.minor);
    let half: i32 = if beats_per_bar % 2 == 0 { beats_per_bar / 2 } else { -1 };
    let penalty_for = |downbeat: i32| {
        move |b: usize| {
            let pos = (((b as i32 - downbeat) % beats_per_bar) + beats_per_bar) % beats_per_bar;
            if pos == 0 {
                base * 0.25
            } else if pos == half {
                base * 0.6
            } else {
                base * 1.4
            }
        }
    };
    let mut downbeat = match options.downbeat {
        Some(d) => ((d % beats_per_bar) + beats_per_bar) % beats_per_bar,
        None => 0,
    };
    let mut best = viterbi(&em, n, &penalty_for(downbeat));
    if options.downbeat.is_none() {
        for p in 1..beats_per_bar {
            let r = viterbi(&em, n, &penalty_for(p));
            if r.1 > best.1 {
                best = r;
                downbeat = p;
            }
        }
    }
    let mut path = best.0;
    let penalty_at = penalty_for(downbeat);

    let home = key_from_chords(&path, &keys, &st);
    if home.tonic != k.tonic || home.minor != k.minor {
        k = home;
        em = emission(k.tonic, k.minor);
        path = viterbi(&em, n, &penalty_at).0;
    }

    let the_key = make_key(&spell_pitch_class(k.tonic, None), if k.minor { Mode::Minor } else { Mode::Major });
    let spelled_key = make_key(&spell_pitch_class(k.tonic, Some(&the_key)), the_key.mode);

    #[derive(Clone, Copy, Default)]
    struct Thirds {
        major: f64,
        minor: f64,
        root: f64,
    }
    let mut thirds = [Thirds::default(); 12];
    for b in 0..n {
        let s = st[path[b]];
        if s.none {
            continue;
        }
        let c = &chroma_by[b];
        let r = s.root as usize;
        thirds[r].major += c[(r + 4) % 12];
        thirds[r].minor += c[(r + 3) % 12];
        thirds[r].root += c[r];
    }
    let mut b = 0;
    while b < n {
        let s = st[path[b]];
        let mut e = b + 1;
        while e < n && !st[path[e]].none && st[path[e]].root == s.root && !s.none {
            e += 1;
        }
        if !s.none {
            let r = s.root as usize;
            let (mut maj, mut min) = (0.0, 0.0);
            for row in &chroma_by[b..e] {
                maj += row[(r + 4) % 12];
                min += row[(r + 3) % 12];
            }
            let t = thirds[r];
            let local_minor = if min > maj * 1.6 {
                Some(true)
            } else if maj > min * 1.6 {
                Some(false)
            } else {
                None
            };
            let global_minor = if t.minor > t.major * 1.15 {
                Some(true)
            } else if t.major > t.minor * 1.15 {
                Some(false)
            } else {
                None
            };
            if let Some(minor) = local_minor.or(global_minor) {
                for p in &mut path[b..e] {
                    *p = if minor { 12 + r } else { r };
                }
            }
        }
        b = e;
    }

    let major_tonic = if k.minor { (k.tonic + 3) % 12 } else { k.tonic };
    let diatonic_quality = |root: i32| -> Option<bool> {
        let d = (root - major_tonic + 12) % 12;
        if [0, 5, 7].contains(&d) {
            Some(false)
        } else if [2, 4, 9].contains(&d) {
            Some(true)
        } else {
            None
        }
    };
    let ambiguous_of = |t: &Thirds| {
        let hi = js_max(t.major, t.minor);
        if t.root <= 0.0 {
            return false;
        }
        hi < 0.2 * t.root || (hi > 0.0 && t.major.min(t.minor) / hi > 0.8)
    };
    let power: Vec<bool> = (0..12).map(|r| ambiguous_of(&thirds[r]) && diatonic_quality(r as i32).is_none()).collect();
    // Some(true) = menor, Some(false) = mayor.
    let resolved: Vec<Option<bool>> = (0..12).map(|r| if ambiguous_of(&thirds[r]) { diatonic_quality(r as i32) } else { None }).collect();
    let minor_of = |s: &State| resolved[s.root as usize].unwrap_or(s.minor);
    let chord_of = |s: &State| -> Chord {
        let kind = if power[s.root as usize] {
            "power"
        } else if minor_of(s) {
            "minor"
        } else {
            "major"
        };
        chord(&spell_pitch_class(s.root, Some(&spelled_key)), kind).expect("tipo de acorde")
    };
    let symbol_of = |s: &State| {
        let c = chord_of(s);
        let r = c.root;
        let acc = if r.accidental > 0 { "#".repeat(r.accidental as usize) } else { "b".repeat((-r.accidental) as usize) };
        let suffix = if power[s.root as usize] {
            "5"
        } else if minor_of(s) {
            "m"
        } else {
            ""
        };
        format!("{}{acc}{suffix}", r.letter.as_str())
    };

    // 5. Tramos.
    let mut segments: Vec<AudioChordSegment> = Vec::new();
    let end_of = |b: usize| if b + 1 < n { beats[b + 1] } else { beats[b] + (beats[b] - beats[b - 1]) };
    for b in 0..n {
        let s = st[path[b]];
        if s.none {
            continue;
        }
        let sym = symbol_of(&s);
        match segments.last_mut() {
            Some(last) if last.symbol == sym && (last.end - beats[b]).abs() < 0.01 => last.end = end_of(b),
            _ => segments.push(AudioChordSegment { start: beats[b], end: end_of(b), chord: chord_of(&s), symbol: sym }),
        }
    }

    // 6. Compases.
    let mut bars: Vec<AudioBar> = Vec::new();
    if let Some(first_chord_beat) = path.iter().position(|&s| !st[s].none) {
        let first_chord_beat = first_chord_beat as i32;
        let mut start = downbeat;
        while start + beats_per_bar <= first_chord_beat {
            start += beats_per_bar;
        }
        if start > first_chord_beat {
            start -= beats_per_bar;
        }
        if start < 0 {
            start += beats_per_bar;
        }
        let name_at = |i: i32| -> String {
            if i >= 0 && (i as usize) < n {
                let s = st[path[i as usize]];
                if !s.none {
                    return symbol_of(&s);
                }
            }
            String::new()
        };
        let or = |a: String, b: String| if a.is_empty() { b } else { a };
        let mut previous = String::new();
        let mut b = start;
        while b + 1 < n as i32 {
            let a = or(or(name_at(b), name_at(b + 1)), previous.clone());
            let c = if half > 0 { or(name_at(b + half), a.clone()) } else { a.clone() };
            let bar = if !a.is_empty() && !c.is_empty() && a != c { format!("{a} {c}") } else { or(a.clone(), c.clone()) };
            let end = if b + beats_per_bar < n as i32 {
                beats[(b + beats_per_bar) as usize]
            } else {
                end_of(((n - 1) as i32).min(b + beats_per_bar - 1) as usize)
            };
            if !bar.is_empty() {
                bars.push(AudioBar { start: beats[b as usize], end, bar });
            }
            previous = or(or(c, a), previous);
            b += beats_per_bar;
        }
        let last_silent = st[path[n - 1]].none;
        while !bars.is_empty() && last_silent && bars[bars.len() - 1].start > segments.last().map_or(0.0, |s| s.end) {
            bars.pop();
        }
    }

    AudioChordAnalysis { segments, bars, key: Some(spelled_key), beats: beats.to_vec(), downbeat }
}

fn or1(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() {
        1.0
    } else {
        x
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TimedSymbol {
    pub start: f64,
    pub end: f64,
    pub symbol: String,
}

/// `barChordSegments(bars, map = identidad)`.
pub fn bar_chord_segments(bars: &[AudioBar], map: &dyn Fn(&str) -> String) -> Vec<TimedSymbol> {
    let mut out: Vec<TimedSymbol> = Vec::new();
    for b in bars {
        let syms: Vec<String> = b.bar.split(' ').filter(|s| !s.is_empty()).map(map).collect();
        let mid = (b.start + b.end) / 2.0;
        let parts = if syms.len() > 1 {
            vec![
                TimedSymbol { start: b.start, end: mid, symbol: syms[0].clone() },
                TimedSymbol { start: mid, end: b.end, symbol: syms[1].clone() },
            ]
        } else if let Some(s) = syms.first() {
            vec![TimedSymbol { start: b.start, end: b.end, symbol: s.clone() }]
        } else {
            vec![]
        };
        for p in parts {
            match out.last_mut() {
                Some(last) if last.symbol == p.symbol && (last.end - p.start).abs() < 0.05 => last.end = p.end,
                _ => out.push(p),
            }
        }
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct NeuralMeter {
    pub bpm: Option<f64>,
    pub downbeat: Option<i32>,
}

/// `neuralMeter(beats, downbeats, beatsPerBar = 4)`.
pub fn neural_meter(beats: &[f64], downbeats: &[f64], beats_per_bar: i32) -> NeuralMeter {
    if beats.len() < 8 {
        return NeuralMeter { bpm: None, downbeat: None };
    }
    let mut ibi: Vec<f64> = beats.windows(2).map(|w| w[1] - w[0]).collect();
    ibi.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let med = ibi[ibi.len() >> 1];
    let bpm = if med > 0.0 { Some(js_round((60.0 / med) * 10.0) / 10.0) } else { None };
    let mut votes = vec![0.0f64; beats_per_bar.max(0) as usize];
    let mut total = 0.0;
    let mut j = 0usize;
    for &d in downbeats {
        while j + 1 < beats.len() && (beats[j + 1] - d).abs() <= (beats[j] - d).abs() {
            j += 1;
        }
        if (beats[j] - d).abs() > 0.08 {
            continue;
        }
        if beats_per_bar > 0 {
            votes[j % beats_per_bar as usize] += 1.0;
        }
        total += 1.0;
    }
    let max = js_max_of(votes.iter().copied());
    let best = votes.iter().position(|&v| v == max);
    let downbeat = match best {
        Some(b) if total >= 4.0 && votes[b] >= total * 0.5 => Some(b as i32),
        _ => None,
    };
    NeuralMeter { bpm, downbeat }
}
