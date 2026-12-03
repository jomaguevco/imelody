//! Altura de una nota sola en el dominio del tiempo (YIN): analysis/pitch.ts.
use serde::{Deserialize, Serialize};

use super::listen::js_round;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct PitchEstimate {
    /// Número MIDI más cercano.
    pub midi: i32,
    /// Frecuencia medida, en Hz.
    pub frequency: f64,
    /// Desviación respecto a A4 = 440 Hz, en cents.
    pub cents: f64,
    /// Lo periódica que es la señal (0–1).
    pub clarity: f64,
}

/// Registro en el que se busca la altura; por defecto, el de una guitarra.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PitchRange {
    pub min_hz: f64,
    pub max_hz: f64,
    pub window_seconds: f64,
}

const MIN_PITCH_HZ: f64 = 64.0;
const MAX_PITCH_HZ: f64 = 1400.0;
const DIP_THRESHOLD: f64 = 0.15;
const MAX_APERIODICITY: f64 = 0.4;
const MIN_PITCH_RMS: f64 = 0.0015;
const CLEAN_DIP: f64 = 0.04;
const INTEGRATION_SECONDS: f64 = 0.0215;

pub const DEFAULT_PITCH_RANGE: PitchRange = PitchRange { min_hz: MIN_PITCH_HZ, max_hz: MAX_PITCH_HZ, window_seconds: INTEGRATION_SECONDS };

impl Default for PitchRange {
    fn default() -> Self {
        DEFAULT_PITCH_RANGE
    }
}

/// `estimatePitch(samples, sampleRate, range?)`.
pub fn estimate_pitch(samples: &[f64], sample_rate: f64, range: &PitchRange) -> Option<PitchEstimate> {
    let tau_max = (sample_rate / range.min_hz).ceil();
    let tau_min = 2f64.max((sample_rate / range.max_hz).floor());
    let window = js_round(sample_rate * range.window_seconds);
    let start = samples.len() as f64 - window - tau_max - 1.0;
    if !(start >= 0.0) {
        return None;
    }
    let (tau_max, tau_min, window, start) = (tau_max as usize, tau_min as usize, window as usize, start as usize);

    let mut energy = 0.0;
    for &s in &samples[start..start + window] {
        energy += s * s;
    }
    if (energy / window as f64).sqrt() < MIN_PITCH_RMS {
        return None;
    }

    let mut d = vec![0.0f64; tau_max + 2];
    d[0] = 1.0;
    let mut running = 0.0;
    for tau in 1..=tau_max + 1 {
        let mut sum = 0.0;
        for i in start..start + window {
            let delta = samples[i] - samples[i + tau];
            sum += delta * delta;
        }
        running += sum;
        d[tau] = if running > 0.0 { (sum * tau as f64) / running } else { 1.0 };
    }

    let mut tau: i64 = -1;
    for t in tau_min..=tau_max {
        if d[t] < DIP_THRESHOLD && d[t] <= d[t + 1] && d[t] <= d[t - 1] {
            tau = t as i64;
            break;
        }
    }
    if tau < 0 {
        let mut best = MAX_APERIODICITY;
        for t in tau_min..=tau_max {
            if d[t] < best && d[t] <= d[t + 1] && d[t] <= d[t - 1] {
                best = d[t];
                tau = t as i64;
            }
        }
        if tau < 0 {
            return None;
        }
    }

    let tau = prefer_true_octave(&d, tau as usize, tau_max);

    let a = d[tau - 1];
    let b = d[tau];
    let c = d[tau + 1];
    let denom = a - 2.0 * b + c;
    let offset = if denom > 0.0 { (-1f64).max(1f64.min((0.5 * (a - c)) / denom)) } else { 0.0 };
    let frequency = sample_rate / (tau as f64 + offset);
    let exact = 69.0 + 12.0 * (frequency / 440.0).log2();
    let midi = js_round(exact);
    Some(PitchEstimate { midi: midi as i32, frequency, cents: (exact - midi) * 100.0, clarity: 0f64.max(1.0 - b) })
}

fn prefer_true_octave(d: &[f64], tau: usize, tau_max: usize) -> usize {
    let mut current = tau;
    while current * 2 <= tau_max {
        let target = current * 2;
        let mut best = target;
        for t in target - 2..=target + 2 {
            if t >= 1 && t <= tau_max && d[t] < d[best] {
                best = t;
            }
        }
        if d[current] < CLEAN_DIP || d[best] >= d[current] * 0.6 {
            break;
        }
        current = best;
    }
    current
}
