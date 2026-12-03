//! Práctica de canto (analysis/singing.ts): lo que cantas comparado con la melodía, sin contar
//! octavas, con margen según la dificultad.
use serde::{Deserialize, Serialize};

use super::lead_sheet::LineNote;
use super::listen::{js_max, js_min, js_round};
use super::song_export::ord;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SingLevel {
    Facil,
    Media,
    Dificil,
}

pub fn sing_tolerance(l: SingLevel) -> f64 {
    match l {
        SingLevel::Facil => 150.0,
        SingLevel::Media => 100.0,
        SingLevel::Dificil => 50.0,
    }
}

pub const SING_TOLERANCE: [(&str, f64); 3] = [("facil", 150.0), ("media", 100.0), ("dificil", 50.0)];
pub const SING_LEVEL_LABEL: [(&str, &str); 3] = [("facil", "Fácil"), ("media", "Media"), ("dificil", "Difícil")];

pub fn pitch_error_cents(sung: f64, target: f64) -> f64 {
    let mut d = ((sung - target) * 100.0) % 1200.0;
    if d > 600.0 {
        d -= 1200.0;
    }
    if d < -600.0 {
        d += 1200.0;
    }
    d + 0.0
}

pub fn note_at(line: &[LineNote], t: f64) -> i64 {
    let (mut lo, mut hi) = (0i64, line.len() as i64 - 1);
    while lo <= hi {
        let mid = (lo + hi) >> 1;
        let n = line[mid as usize];
        if t < n[0] {
            hi = mid - 1;
        } else if t >= n[1] {
            lo = mid + 1;
        } else {
            return mid;
        }
    }
    -1
}

pub fn octave_refs(line: &[LineNote], t: f64) -> Vec<f64> {
    let mut out = Vec::new();
    for dt in [0.0, -0.25, 0.2] {
        let i = note_at(line, t + dt);
        if i >= 0 {
            out.push(line[i as usize][2]);
        }
    }
    if !out.is_empty() {
        return out;
    }
    let (mut lo, mut hi) = (0usize, line.len());
    while lo < hi {
        let mid = (lo + hi) >> 1;
        if line[mid][0] <= t {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    if lo > 0 {
        let prev = line[lo - 1];
        if t - prev[1] < 1.5 {
            out.push(prev[2]);
        }
    }
    if let Some(next) = line.get(lo) {
        if next[0] - t < 1.5 {
            out.push(next[2]);
        }
    }
    out
}

pub fn fold_to_refs(midi: f64, refs: &[f64]) -> f64 {
    let mut best = midi;
    let mut bd = f64::INFINITY;
    for &r in refs {
        let m = midi + js_round((r - midi) / 12.0) * 12.0;
        if (m - r).abs() < bd {
            bd = (m - r).abs();
            best = m;
        }
    }
    best
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SingPhrase {
    pub start: f64,
    pub end: f64,
    pub from: usize,
    pub to: usize,
}

pub fn sing_phrases(line: &[LineNote], pause: f64) -> Vec<SingPhrase> {
    let mut out: Vec<SingPhrase> = Vec::new();
    for (i, n) in line.iter().enumerate() {
        match out.last_mut() {
            Some(last) if n[0] - line[last.to - 1][1] <= pause => {
                last.to = i + 1;
                last.end = n[1];
            }
            _ => out.push(SingPhrase { start: n[0], end: n[1], from: i, to: i + 1 }),
        }
    }
    out
}

pub const RATING_LABEL: [(&str, &str); 5] = [("perfecto", "¡Perfecto!"), ("genial", "¡Genial!"), ("bien", "Bien"), ("casi", "Casi"), ("fallo", "Sigue intentándolo")];

pub fn rate_phrase(accuracy: f64) -> &'static str {
    if accuracy >= 0.9 {
        "perfecto"
    } else if accuracy >= 0.75 {
        "genial"
    } else if accuracy >= 0.55 {
        "bien"
    } else if accuracy >= 0.3 {
        "casi"
    } else {
        "fallo"
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SingSample {
    pub time: f64,
    pub sung: Option<f64>,
    pub target: Option<f64>,
    pub error: Option<f64>,
    pub hit: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PhraseResult {
    pub phrase: SingPhrase,
    pub accuracy: f64,
    pub rating: &'static str,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SingResult {
    pub score: f64,
    pub accuracy: f64,
    pub stars: f64,
    pub best_combo: f64,
    pub phrases: Vec<PhraseResult>,
}

pub struct SingScorer {
    line: Vec<LineNote>,
    /// None = un nivel que TS no conoce (SING_TOLERANCE[nivel] es undefined: nunca acierta).
    tolerance: Option<f64>,
    latency: f64,
    phrases: Vec<SingPhrase>,
    hit_time: Vec<f64>,
    voiced_time: Vec<f64>,
    last_time: Option<f64>,
    pub combo: f64,
    pub best_combo: f64,
    combo_notes: Vec<i64>,
}

impl SingScorer {
    pub fn new(line: Vec<LineNote>, tolerance: Option<f64>, latency: f64) -> Self {
        let phrases = sing_phrases(&line, 0.8);
        let n = phrases.len();
        SingScorer { line, tolerance, latency, phrases, hit_time: vec![0.0; n], voiced_time: vec![0.0; n], last_time: None, combo: 0.0, best_combo: 0.0, combo_notes: Vec::new() }
    }

    pub fn reset(&mut self) {
        self.hit_time.iter_mut().for_each(|x| *x = 0.0);
        self.voiced_time.iter_mut().for_each(|x| *x = 0.0);
        self.last_time = None;
        self.combo = 0.0;
        self.best_combo = 0.0;
        self.combo_notes.clear();
    }

    pub fn update(&mut self, time: f64, sung: Option<f64>) -> SingSample {
        let r = time - self.latency;
        let i = note_at(&self.line, r);
        let target = if i >= 0 { Some(self.line[i as usize][2]) } else { None };
        let error = match (sung, target) {
            (Some(s), Some(t)) => Some(pitch_error_cents(s, t)),
            _ => None,
        };
        let hit = match (error, self.tolerance) {
            (Some(e), Some(tol)) => e.abs() <= tol,
            _ => false,
        };
        let dt = match self.last_time {
            None => 0.0,
            Some(l) => js_max(0.0, js_min(0.1, time - l)),
        };
        if let Some(l) = self.last_time {
            if time < l - 0.25 {
                self.combo = 0.0;
            }
        }
        self.last_time = Some(time);
        if target.is_some() {
            if let Some(p) = self.phrases.iter().position(|ph| r >= ph.start && r < ph.end + 0.05) {
                self.voiced_time[p] += dt;
                if hit {
                    self.hit_time[p] += dt;
                }
            }
            if hit && !self.combo_notes.contains(&i) {
                self.combo_notes.push(i);
                self.combo += 1.0;
                self.best_combo = js_max(self.best_combo, self.combo);
            }
            let n = self.line[i as usize];
            if !hit && r - n[0] > (n[1] - n[0]) / 2.0 && !self.combo_notes.contains(&i) {
                self.combo = 0.0;
            }
        }
        SingSample { time, sung, target, error, hit }
    }

    pub fn phrase_accuracy(&self, p: f64) -> Option<f64> {
        let idx = if p >= 0.0 && p.fract() == 0.0 { Some(p as usize) } else { None };
        let voiced = idx.and_then(|i| self.voiced_time.get(i)).copied().unwrap_or(0.0);
        if voiced > 0.2 {
            Some(self.hit_time[idx.unwrap()] / voiced)
        } else {
            None
        }
    }

    pub fn phrase_at(&self, time: f64) -> i64 {
        self.phrases.iter().position(|ph| time - self.latency >= ph.start && time - self.latency < ph.end + 0.05).map_or(-1, |p| p as i64)
    }

    pub fn phrase_list(&self) -> &[SingPhrase] {
        &self.phrases
    }

    pub fn result(&self) -> SingResult {
        let voiced = self.voiced_time.iter().fold(0.0, |a, b| a + b);
        let hits = self.hit_time.iter().fold(0.0, |a, b| a + b);
        let accuracy = if voiced > 0.0 { hits / voiced } else { 0.0 };
        let phrases = self
            .phrases
            .iter()
            .enumerate()
            .filter_map(|(i, phrase)| self.phrase_accuracy(i as f64).map(|acc| PhraseResult { phrase: phrase.clone(), accuracy: acc, rating: rate_phrase(acc) }))
            .collect();
        let score = js_round(accuracy * 9000.0 + js_min(1000.0, self.best_combo * 25.0));
        let stars = if accuracy >= 0.9 {
            5.0
        } else if accuracy >= 0.75 {
            4.0
        } else if accuracy >= 0.6 {
            3.0
        } else if accuracy >= 0.4 {
            2.0
        } else if accuracy >= 0.2 {
            1.0
        } else {
            0.0
        };
        SingResult { score, accuracy, stars, best_combo: self.best_combo, phrases }
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct WordSpan {
    pub start: f64,
    pub end: f64,
}

/// `singTargets(line, { words, voiced })`.
pub fn sing_targets(line: &[LineNote], words: Option<&[WordSpan]>, voiced: Option<&dyn Fn(f64) -> bool>) -> Vec<LineNote> {
    let notes: Vec<LineNote> = line.iter().filter(|n| n[1] - n[0] >= 0.08).copied().collect();
    struct Merged {
        start: f64,
        end: f64,
        time: Vec<(f64, f64)>,
    }
    let top = |time: &[(f64, f64)]| -> f64 {
        let mut e = time.to_vec();
        e.sort_by(|x, y| ord(y.1 - x.1));
        e[0].0
    };
    let mut merged: Vec<Merged> = Vec::new();
    for n in &notes {
        let last_pitch = merged.last().map(|l| top(&l.time));
        match (merged.last_mut(), last_pitch) {
            (Some(last), Some(lp)) if (lp - n[2]).abs() <= 1.0 && n[0] - last.end <= 0.15 => {
                last.end = js_max(last.end, n[1]);
                match last.time.iter_mut().find(|(k, _)| *k == n[2]) {
                    Some(e) => e.1 += n[1] - n[0],
                    None => last.time.push((n[2], n[1] - n[0])),
                }
            }
            _ => merged.push(Merged { start: n[0], end: n[1], time: vec![(n[2], n[1] - n[0])] }),
        }
    }
    let notes: Vec<LineNote> = merged.iter().map(|m| [m.start, m.end, top(&m.time)]).collect();
    let mut notes = notes;
    let mut out: Vec<LineNote> = Vec::new();
    for i in 0..notes.len() {
        let n = notes[i];
        let len = n[1] - n[0];
        if len < 0.18 {
            let prev = out.last().copied();
            let next = notes.get(i + 1).copied();
            let ok_prev = prev.is_some_and(|p| n[0] - p[1] <= 0.1 && (p[2] - n[2]).abs() <= 2.0 && p[1] - p[0] >= len);
            let ok_next = next.is_some_and(|x| x[0] - n[1] <= 0.1 && (x[2] - n[2]).abs() <= 2.0 && x[1] - x[0] >= len);
            if ok_next && (!ok_prev || (next.unwrap()[2] - n[2]).abs() <= (prev.unwrap()[2] - n[2]).abs()) {
                notes[i + 1][0] = n[0];
                continue;
            }
            if ok_prev {
                out.last_mut().unwrap()[1] = n[1];
                continue;
            }
        }
        out.push(n);
    }
    let mut notes = out;
    match (words, voiced) {
        (Some(w), _) if !w.is_empty() => {
            let mut spans: Vec<(f64, f64)> = w.iter().map(|w| (w.start - 0.25, w.end + 0.35)).collect();
            spans.sort_by(|a, b| ord(a.0 - b.0));
            notes.retain(|n| spans.iter().any(|&(s, e)| n[0] < e && n[1] > s));
        }
        (_, Some(v)) => {
            notes.retain(|n| {
                let (mut on, mut total) = (0.0, 0.0);
                let mut t = n[0];
                while t < n[1] {
                    total += 1.0;
                    if v(t) {
                        on += 1.0;
                    }
                    t += 0.05;
                }
                total > 0.0 && on / total >= 0.5
            });
        }
        _ => {}
    }
    for i in 0..notes.len().saturating_sub(1) {
        let gap = notes[i + 1][0] - notes[i][1];
        if gap > 0.0 && gap < 0.12 {
            notes[i][1] = notes[i + 1][0];
        }
    }
    notes
}

/// `voiceActivity(samples, sampleRate)`: los RMS (Float32Array) y el umbral; `is_voiced(t)` es el closure de TS.
pub struct VoiceActivity {
    rms: Vec<f32>,
    threshold: f64,
}

impl VoiceActivity {
    pub fn new(samples: &[f32], sample_rate: f64) -> Self {
        let hop = js_round(sample_rate * 0.05) as usize;
        let n = samples.len().checked_div(hop).unwrap_or(0);
        let mut rms = vec![0f32; n];
        for (i, r) in rms.iter_mut().enumerate() {
            let mut s = 0.0f64;
            let mut j = i * hop;
            while j < (i + 1) * hop {
                let x = samples[j] as f64;
                s += x * x;
                j += 4;
            }
            *r = (s / (hop as f64 / 4.0)).sqrt() as f32;
        }
        let mut sorted: Vec<f32> = rms.clone();
        sorted.sort_by(|a, b| ord(*a as f64 - *b as f64));
        let loud = sorted.get((sorted.len() as f64 * 0.9).floor() as usize).map_or(0.0, |&x| x as f64);
        VoiceActivity { rms, threshold: loud * 0.15 }
    }
    pub fn is_voiced(&self, t: f64) -> bool {
        let i = (t / 0.05).floor();
        i >= 0.0 && i < self.rms.len() as f64 && self.rms[i as usize] as f64 > self.threshold
    }
}
