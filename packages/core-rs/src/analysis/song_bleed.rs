//! ¿Tu voz, o la canción que se cuela por el micro? (analysis/songBleed.ts).
use serde::Serialize;

use super::listen::{js_max, js_max_of, js_round, magnitude_spectrum};

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct BleedVerdict {
    pub voice: bool,
    pub score: f64,
    pub gain: Option<f64>,
}

/// `arr[i]` de JS: fuera de rango es `undefined` (NaN en una cuenta).
fn at(arr: &[f64], i: i64) -> f64 {
    if i < 0 {
        return f64::NAN;
    }
    arr.get(i as usize).copied().unwrap_or(f64::NAN)
}

/// `SongBleedGate(keep = 16, tolerance = 2, threshold = 0.2)`.
#[derive(Clone, Debug)]
pub struct SongBleedGate {
    refs: Vec<(Vec<f64>, f64)>,
    keep: usize,
    tolerance: f64,
    threshold: f64,
}

impl Default for SongBleedGate {
    fn default() -> Self {
        SongBleedGate::new(16, 2.0, 0.2)
    }
}

impl SongBleedGate {
    pub fn new(keep: usize, tolerance: f64, threshold: f64) -> SongBleedGate {
        SongBleedGate { refs: Vec::new(), keep, tolerance, threshold }
    }

    /// Lo que suena de la canción ahora. Falla (como TS) si el largo no es potencia de 2.
    pub fn push_reference(&mut self, samples: &[f32], sample_rate: f64) -> Result<(), String> {
        let s: Vec<f64> = samples.iter().map(|&x| x as f64).collect();
        self.refs.push((magnitude_spectrum(&s)?, sample_rate));
        if self.refs.len() > self.keep {
            self.refs.remove(0);
        }
        Ok(())
    }

    pub fn reset(&mut self) {
        self.refs.clear();
    }

    /// ¿La altura `f0` que oye el micro en `mic` es tu voz?
    pub fn judge(&self, mic: &[f32], sample_rate: f64, f0: f64) -> Result<BleedVerdict, String> {
        if self.refs.is_empty() {
            return Ok(BleedVerdict { voice: true, score: 1.0, gain: None });
        }
        let mic: Vec<f64> = mic.iter().map(|&x| x as f64).collect();
        let m = magnitude_spectrum(&mic)?;
        let mic_bin = sample_rate / mic.len() as f64;
        let lo = 1f64.max((150.0 / mic_bin).floor()) as i64;
        let hi = (m.len() as f64 - 2.0).min((4000.0 / mic_bin).ceil()) as i64;
        let frames: Vec<Vec<f64>> = self
            .refs
            .iter()
            .map(|(mags, sr)| {
                let ref_bin = sr / (mags.len() * 2) as f64;
                (0..m.len())
                    .map(|i| {
                        let j = js_round((i as f64 * mic_bin) / ref_bin);
                        if j < mags.len() as f64 {
                            at(mags, j as i64)
                        } else {
                            0.0
                        }
                    })
                    .collect()
            })
            .collect();

        let mut best: Option<(usize, f64, f64)> = None;
        let mut d: Vec<f64> = Vec::new();
        for (k, r) in frames.iter().enumerate() {
            let mut peak = 0.0;
            for i in lo..=hi {
                peak = js_max(peak, at(r, i));
            }
            if peak < 1e-4 {
                continue;
            }
            d.clear();
            for i in lo..=hi {
                let (ri, mi) = (at(r, i), at(&m, i));
                if ri > peak * 0.05 && mi > 0.0 {
                    d.push((mi / ri).ln());
                }
            }
            if d.len() < 8 {
                continue;
            }
            d.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let g = d[d.len() >> 1];
            for x in d.iter_mut() {
                *x = (*x - g).abs();
            }
            d.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let fit = d[d.len() >> 1];
            if best.is_none_or(|b| fit < b.2) {
                best = Some((k, g, fit));
            }
        }
        let Some((bk, lg, _)) = best else { return Ok(BleedVerdict { voice: true, score: 1.0, gain: None }) };
        let gain = lg.exp();
        let near = &frames[bk.saturating_sub(1)..(bk + 2).min(frames.len())];
        let mut excess = 0.0;
        let mut total = 0.0;
        for h in 1..=6 {
            let h = h as f64;
            let k = js_round((h * f0) / mic_bin) as i64;
            if k + 1 >= m.len() as i64 || h * f0 > 5000.0 {
                break;
            }
            let mv = js_max_of([at(&m, k - 1), at(&m, k), at(&m, k + 1)]);
            let mut r = 0.0;
            for rr in near {
                r = js_max_of([r, at(rr, k - 1), at(rr, k), at(rr, k + 1)]);
            }
            excess += js_max(0.0, mv - gain * r * self.tolerance);
            total += mv;
        }
        let score = if total > 0.0 { excess / total } else { 0.0 };
        Ok(BleedVerdict { voice: score > self.threshold, score, gain: Some(gain) })
    }
}
