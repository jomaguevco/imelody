//! Escucha de batería: qué pieza se golpea y a qué tempo (analysis/drums.ts).
use std::collections::HashMap;
use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrumKind {
    Kick,
    Snare,
    Tom,
    Cymbal,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrumHit {
    /// Momento del golpe, en ms.
    pub time_ms: f64,
    pub kind: DrumKind,
    /// Fuerza del golpe (RMS de sus primeros ms).
    pub level: f64,
}

pub const DRUM_LABELS: [(&str, &str); 4] = [("kick", "Bombo"), ("snare", "Caja"), ("tom", "Tom"), ("cymbal", "Platos")];

const BLOCK: usize = 256;
const HISTORY_BLOCKS: usize = 8;
const ONSET_RISE: f64 = 6.0;
const CLASSIFY_BLOCKS: usize = 4;
const REFRACTORY_MS: f64 = 60.0;
const MIN_HIT_RMS: f64 = 0.003;
const TEMPO_WINDOW_MS: f64 = 8000.0;
const MIN_BPM: f64 = 60.0;
const MAX_BPM: f64 = 200.0;

type Bands = [f64; 3];

fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

#[derive(Clone, Copy, Default)]
struct OnePole {
    y: f64,
    a: f64,
}

impl OnePole {
    fn lowpass(fc: f64, rate: f64) -> OnePole {
        OnePole { y: 0.0, a: 1.0 - ((-2.0 * PI * fc) / rate).exp() }
    }
    fn step(&mut self, x: f64) -> f64 {
        self.y += self.a * (x - self.y);
        self.y
    }
}

struct Pending {
    at: f64,
    blocks: Vec<Bands>,
    background: Bands,
}

#[derive(Default)]
pub struct DrumDetector {
    rate: f64,
    low_a: OnePole,
    low_b: OnePole,
    mid_hp: OnePole,
    mid_lp: OnePole,
    high_hp: OnePole,
    high_hp2: OnePole,
    block: Bands,
    block_fill: usize,
    history: Vec<Bands>,
    pending: Option<Pending>,
    last_time_ms: Option<f64>,
    last_hit_at: HashMap<DrumKind, f64>,
    hits: Vec<DrumHit>,
}

impl DrumDetector {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self) {
        self.rate = 0.0;
        self.history.clear();
        self.pending = None;
        self.last_time_ms = None;
        self.block = [0.0; 3];
        self.block_fill = 0;
        self.last_hit_at.clear();
        self.hits.clear();
    }

    fn setup(&mut self, rate: f64) {
        self.rate = rate;
        self.low_a = OnePole::lowpass(150.0, rate);
        self.low_b = OnePole::lowpass(150.0, rate);
        self.mid_hp = OnePole::lowpass(150.0, rate);
        self.mid_lp = OnePole::lowpass(2500.0, rate);
        self.high_hp = OnePole::lowpass(4000.0, rate);
        self.high_hp2 = OnePole::lowpass(4000.0, rate);
    }

    /// Procesa un frame (solo se leen las muestras nuevas desde el anterior) y devuelve los golpes detectados.
    pub fn update(&mut self, samples: &[f64], sample_rate: f64, time_ms: f64) -> Vec<DrumHit> {
        if self.rate != sample_rate {
            self.reset();
            self.setup(sample_rate);
        }
        let len = samples.len() as f64;
        let fresh = match self.last_time_ms {
            None => len.min(js_round(sample_rate * 0.1)),
            Some(last) => len.min(0f64.max(js_round(((time_ms - last) / 1000.0) * sample_rate))),
        };
        self.last_time_ms = Some(time_ms);
        let mut out = Vec::new();
        let start_ms = time_ms - (fresh / sample_rate) * 1000.0;
        let first = samples.len() - fresh as usize;
        for i in first..samples.len() {
            let x = samples[i];
            let lo1 = self.low_a.step(x);
            let low = self.low_b.step(lo1);
            let mh = self.mid_hp.step(x);
            let mid = self.mid_lp.step(x - mh);
            let h1 = x - self.high_hp.step(x);
            let high = h1 - self.high_hp2.step(h1);
            self.block = [self.block[0] + low * low, self.block[1] + mid * mid, self.block[2] + high * high];
            self.block_fill += 1;
            if self.block_fill == BLOCK {
                let at = start_ms + (((i - first + 1) as f64) / sample_rate) * 1000.0 - ((BLOCK as f64 / sample_rate) * 1000.0) / 2.0;
                if let Some(hit) = self.end_block(self.block, at) {
                    out.push(hit);
                }
                self.block = [0.0; 3];
                self.block_fill = 0;
            }
        }
        out
    }

    fn end_block(&mut self, bands: Bands, at: f64) -> Option<DrumHit> {
        let b = BLOCK as f64;
        let energy: Bands = [bands[0] / b, bands[1] / b, bands[2] / b];
        let mut hit = None;
        if let Some(p) = self.pending.as_mut() {
            p.blocks.push(energy);
            if p.blocks.len() >= CLASSIFY_BLOCKS {
                let p = self.pending.take().unwrap();
                hit = self.classify(p.at, &p.blocks, p.background);
            }
        } else if self.history.len() >= HISTORY_BLOCKS {
            let total = energy[0] + energy[1] + energy[2];
            let rms = total.sqrt();
            if rms >= MIN_HIT_RMS {
                let mut onset = false;
                let mut background: Bands = [0.0; 3];
                for k in 0..3 {
                    for h in &self.history {
                        background[k] += h[k];
                    }
                    background[k] /= self.history.len() as f64;
                    if energy[k] >= total * 0.08 && energy[k] > background[k] * ONSET_RISE + 1e-10 {
                        onset = true;
                    }
                }
                if onset {
                    self.pending = Some(Pending { at, blocks: vec![energy], background });
                }
            }
        }
        self.history.push(energy);
        if self.history.len() > HISTORY_BLOCKS {
            self.history.remove(0);
        }
        hit
    }

    fn classify(&mut self, at: f64, blocks: &[Bands], background: Bands) -> Option<DrumHit> {
        let mut sum: Bands = [0.0; 3];
        for b in blocks {
            for i in 0..3 {
                sum[i] += 0f64.max(b[i] - background[i]);
            }
        }
        let total = sum[0] + sum[1] + sum[2];
        if total <= 0.0 {
            return None;
        }
        let (low, high) = (sum[0] / total, sum[2] / total);
        let kind = if low >= 0.55 {
            DrumKind::Kick
        } else if high >= 0.45 && low < 0.2 {
            DrumKind::Cymbal
        } else if high < 0.08 {
            DrumKind::Tom
        } else {
            DrumKind::Snare
        };
        if let Some(&last) = self.last_hit_at.get(&kind) {
            if at - last < REFRACTORY_MS {
                return None;
            }
        }
        self.last_hit_at.insert(kind, at);
        let hit = DrumHit { time_ms: at, kind, level: (total / blocks.len() as f64).sqrt() };
        self.hits.push(hit.clone());
        while !self.hits.is_empty() && at - self.hits[0].time_ms > TEMPO_WINDOW_MS {
            self.hits.remove(0);
        }
        Some(hit)
    }

    /// Golpes de los últimos segundos.
    pub fn recent_hits(&self) -> &[DrumHit] {
        &self.hits
    }

    /// Tempo estimado (BPM) con los golpes de los últimos 8 s, o None si aún no hay bastantes.
    pub fn tempo(&self) -> Option<f64> {
        estimate_tempo(&self.hits)
    }
}

/// Tempo por autocorrelación de los golpes.
pub fn estimate_tempo(hits: &[DrumHit]) -> Option<f64> {
    if hits.len() < 6 {
        return None;
    }
    let step = 10.0;
    let start = hits[0].time_ms;
    let end = hits[hits.len() - 1].time_ms;
    let nf = ((end - start) / step).floor() + 1.0;
    if !(nf * step >= 2000.0) {
        return None;
    }
    let n = nf as usize;
    let mut env = vec![0f64; n];
    for h in hits {
        let i = js_round((h.time_ms - start) / step) as i64;
        let weight = if h.kind == DrumKind::Cymbal { 0.5 } else { 1.0 };
        for d in -2i64..=2 {
            let k = i + d;
            if k >= 0 && (k as usize) < n {
                env[k as usize] += weight * (1.0 - d.abs() as f64 * 0.3);
            }
        }
    }
    let lag_of = |bpm: f64| 60000.0 / bpm / step;
    let score = |lag: f64| {
        let l = lag.floor();
        let f = lag - l;
        let l = l as usize;
        let mut s = 0.0;
        let mut i = 0;
        while i + l + 1 < n {
            s += env[i] * (env[i + l] * (1.0 - f) + env[i + l + 1] * f);
            i += 1;
        }
        s / (nf - lag)
    };
    let mut best = 0.0;
    let mut best_bpm = 0.0;
    let mut bpm = MIN_BPM;
    while bpm <= MAX_BPM {
        let x = (bpm / 110.0).log2() / 0.6;
        let prior = (-0.5 * (x * x)).exp();
        let s = (score(lag_of(bpm)) + 0.5 * score(lag_of(bpm / 2.0))) * (0.6 + 0.4 * prior);
        if s > best {
            best = s;
            best_bpm = bpm;
        }
        bpm += 0.5;
    }
    if best > 0.0 {
        Some(js_round(best_bpm))
    } else {
        None
    }
}
