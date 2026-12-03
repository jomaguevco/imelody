//! Tutorial de voz del karaoke y el filtro que sale de él (analysis/voiceCoach.ts).
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::voice_profile::{median, pct};

/// Paso de las escalas (semitonos).
pub const COACH_STEP: f64 = 2.0;
/// Cuánto hay que sostener la nota para darla por alcanzada (s) y cuánto se espera como mucho (s).
pub const COACH_HOLD_S: f64 = 1.0;
pub const COACH_STEP_TIMEOUT_S: f64 = 6.0;

/// Las formas en que el detector lee una altura, en el orden de TS.
pub const READS: [&str; 5] = ["exact", "octDown", "octUp", "twoOctDown", "thirdDown"];
const READ_OFFSETS: [f64; 5] = [0.0, -12.0, 12.0, -24.0, -19.02];

/// Un `Record<DetectorRead, number>` (las claves de `READS`).
pub type ReadCounts = BTreeMap<String, f64>;

fn zero_counts() -> ReadCounts {
    READS.iter().map(|k| (k.to_string(), 0.0)).collect()
}

/// ¿Cómo se leyó `raw` si cantabas `target`? (None si no encaja con ninguno a ≤ `tol`, por defecto 1).
pub fn classify_read(raw: f64, target: f64, tol: Option<f64>) -> Option<&'static str> {
    let mut best = None;
    let mut best_d = tol.unwrap_or(1.0);
    for (k, off) in READS.iter().zip(READ_OFFSETS) {
        let d = (raw - (target + off)).abs();
        if d <= best_d {
            best_d = d;
            best = Some(*k);
        }
    }
    best
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ScaleStep {
    pub target: f64,
    pub readings: Vec<Option<f64>>,
    pub hop: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepVerdict {
    pub reached: bool,
    pub on_target: f64,
    pub counts: ReadCounts,
    pub voiced: f64,
}

/// ¿Llegaste a la nota de este paso? Cuenta el tiempo en ella aunque el detector la lea en otra octava.
pub fn judge_step(step: &ScaleStep) -> StepVerdict {
    let mut counts = zero_counts();
    let mut voiced = 0.0;
    for r in step.readings.iter().flatten() {
        voiced += 1.0;
        if let Some(k) = classify_read(*r, step.target, None) {
            *counts.get_mut(k).unwrap() += 1.0;
        }
    }
    let on = READS.iter().fold(0.0, |a, k| a + counts[*k]) * step.hop;
    StepVerdict { reached: on >= COACH_HOLD_S, on_target: on, counts, voiced }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongFrame {
    pub t: f64,
    #[serde(default)]
    pub midi: Option<f64>,
    pub db: f64,
    #[serde(default)]
    pub ref_db: Option<f64>,
    #[serde(default)]
    pub note: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleedProfile {
    pub coupling_db: f64,
    pub voice_over_db: f64,
    pub at: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceFilter {
    pub version: u32,
    pub low: f64,
    pub high: f64,
    pub home: f64,
    pub errors: ReadCounts,
    #[serde(default)]
    pub song_octave: Option<f64>,
    #[serde(default)]
    pub bleed: BTreeMap<String, BleedProfile>,
    pub at: f64,
}

/// Del tutorial al filtro: registro alcanzado (al menos `home` ± 3) y qué parte fue cada error del detector.
pub fn build_voice_filter(home: f64, steps: &[ScaleStep], now: f64) -> VoiceFilter {
    let verdicts: Vec<(f64, StepVerdict)> = steps.iter().map(|s| (s.target, judge_step(s))).collect();
    let reached: Vec<f64> = verdicts.iter().filter(|x| x.1.reached).map(|x| x.0).collect();
    // Math.min/max de JS: NaN si alguno lo es.
    let fold = |init: f64, f: fn(f64, f64) -> f64| reached.iter().fold(init, |a, &b| if a.is_nan() || b.is_nan() { f64::NAN } else { f(a, b) });
    let low = fold(home - 3.0, f64::min);
    let high = fold(home + 3.0, f64::max);
    let mut totals = zero_counts();
    for (_, v) in &verdicts {
        for k in READS {
            *totals.get_mut(k).unwrap() += v.counts[k];
        }
    }
    let s = READS.iter().fold(0.0, |a, k| a + totals[*k]);
    let sum = if s == 0.0 { 1.0 } else { s };
    let errors = READS.iter().map(|k| (k.to_string(), totals[*k] / sum)).collect();
    VoiceFilter { version: 1, low, high, home, errors, song_octave: None, bleed: BTreeMap::new(), at: now }
}

/// Añade al filtro tu octava respecto a la canción y, por `mode` («speakers»/«headphones»), lo que se cuela.
pub fn learn_from_song(f: &VoiceFilter, frames: &[SongFrame], mode: &str, now: f64) -> VoiceFilter {
    let mut offs = Vec::new();
    let mut prev: Option<f64> = None;
    for fr in frames {
        let Some(midi) = fr.midi else { continue };
        let Some(m) = filter_reading(midi, f, prev) else { continue };
        prev = Some(m);
        if let Some(n) = fr.note {
            offs.push(m - n);
        }
    }
    let off = median(&offs);
    let song_octave = match off {
        Some(o) if offs.len() >= 25 => Some(((o / 12.0) + 0.5).floor()),
        _ => f.song_octave,
    };
    let voiced_t: Vec<f64> = frames.iter().filter(|fr| fr.midi.is_some()).map(|fr| fr.t).collect();
    let near_voice = |t: f64| {
        let (mut a, mut b) = (0usize, voiced_t.len());
        while a < b {
            let m = (a + b) >> 1;
            if voiced_t[m] < t - 0.5 {
                a = m + 1;
            } else {
                b = m;
            }
        }
        a < voiced_t.len() && voiced_t[a] <= t + 0.5
    };
    let loud = |fr: &SongFrame| fr.ref_db.is_some_and(|r| r > -40.0);
    let quiet: Vec<&SongFrame> = frames.iter().filter(|fr| loud(fr) && fr.midi.is_none() && !near_voice(fr.t)).collect();
    let sung: Vec<&SongFrame> = frames.iter().filter(|fr| loud(fr) && fr.midi.is_some() && fr.note.is_some()).collect();
    let coupling = pct(&quiet.iter().map(|fr| fr.db - fr.ref_db.unwrap()).collect::<Vec<_>>(), 0.9);
    let voice_over = median(&sung.iter().map(|fr| fr.db - fr.ref_db.unwrap()).collect::<Vec<_>>());
    let mut bleed = f.bleed.clone();
    if let (Some(c), Some(v)) = (coupling, voice_over) {
        if quiet.len() >= 20 && sung.len() >= 20 {
            bleed.insert(mode.to_string(), BleedProfile { coupling_db: c, voice_over_db: v, at: now });
        }
    }
    VoiceFilter { song_octave, bleed, ..f.clone() }
}

/// Una lectura cruda del micro llevada a TU registro, o None si no cabe de ninguna forma razonable.
pub fn filter_reading(raw: f64, f: &VoiceFilter, prev: Option<f64>) -> Option<f64> {
    let lo = f.low.min(f.home - 10.0) - 2.0;
    let hi = f.high.max(f.home + 12.0) + 2.0;
    let r = prev.unwrap_or(f.home);
    if raw >= lo && raw <= hi {
        return Some(raw);
    }
    let mut best = None;
    let mut best_cost = f64::INFINITY;
    for (k, off) in READS.iter().zip(READ_OFFSETS).skip(1) {
        let c = raw - off;
        if c < lo || c > hi {
            continue;
        }
        let seen = f.errors.get(*k).is_some_and(|&e| e >= 0.01);
        let cost = (c - r).abs() + if seen { 4.0 } else { 6.0 };
        if cost < best_cost {
            best_cost = cost;
            best = Some(c);
        }
    }
    if best.is_some() {
        return best;
    }
    if raw >= lo - 6.0 && raw <= hi + 6.0 {
        Some(raw)
    } else {
        None
    }
}
