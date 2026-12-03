//! Restar del micro la canción que se cuela por los altavoces, por frecuencia (analysis/micBleedCanceller.ts).
use std::f64::consts::PI;

use serde::Deserialize;

/// `Math.hypot(x, y)` de V8: normaliza por el mayor y suma con Kahan (no es el `hypot` de C).
pub(crate) fn js_hypot(x: f64, y: f64) -> f64 {
    let (ax, ay) = (x.abs(), y.abs());
    if x.is_nan() || y.is_nan() {
        return if ax == f64::INFINITY || ay == f64::INFINITY { f64::INFINITY } else { f64::NAN };
    }
    let max = ax.max(ay);
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if max == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0;
    let mut comp = 0.0;
    for v in [ax, ay] {
        let n = v / max;
        let summand = n * n - comp;
        let pre = sum + summand;
        comp = (pre - sum) - summand;
        sum = pre;
    }
    sum.sqrt() * max
}

struct ComplexFft {
    size: usize,
    cos: Vec<f64>,
    sin: Vec<f64>,
    rev: Vec<usize>,
}

impl ComplexFft {
    /// `size` potencia de 2.
    fn new(size: usize) -> Self {
        let half = size / 2;
        let cos = (0..half).map(|i| ((2.0 * PI * i as f64) / size as f64).cos()).collect();
        let sin = (0..half).map(|i| ((2.0 * PI * i as f64) / size as f64).sin()).collect();
        let bits = size.trailing_zeros();
        let rev = (0..size)
            .map(|i| {
                let mut r = 0;
                for b in 0..bits {
                    if i & (1 << b) != 0 {
                        r |= 1 << (bits - 1 - b);
                    }
                }
                r
            })
            .collect();
        ComplexFft { size, cos, sin, rev }
    }

    /// En el sitio. `inverse` sin dividir por n.
    fn transform(&self, re: &mut [f64], im: &mut [f64], inverse: bool) {
        let n = self.size;
        let sgn = if inverse { -1.0 } else { 1.0 };
        for i in 0..n {
            let j = self.rev[i];
            if j > i {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut len = 2;
        while len <= n {
            let half = len >> 1;
            let step = n / len;
            let mut start = 0;
            while start < n {
                for j in 0..half {
                    let k = j * step;
                    let c = self.cos[k];
                    let s = sgn * self.sin[k];
                    let a = start + j;
                    let b = a + half;
                    let tr = re[b] * c + im[b] * s;
                    let ti = im[b] * c - re[b] * s;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
                start += len;
            }
            len <<= 1;
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MicBleedOptions {
    pub keep: Option<f64>,
    pub over: Option<f64>,
    pub floor: Option<f64>,
    pub tail: Option<f64>,
    pub tail_gain: Option<f64>,
    pub tail_decay: Option<f64>,
    pub q: Option<f64>,
    pub step: Option<f64>,
    pub min_share: Option<f64>,
}

pub struct MicBleedResult {
    /// El micro sin la canción (mismo largo que la entrada).
    pub samples: Vec<f32>,
    pub residual_db: f64,
    pub bleed_db: f64,
    pub active: bool,
}

pub struct MicBleedCanceller {
    keep: usize,
    over: f64,
    floor: f64,
    tail: f64,
    tail_gain: f64,
    tail_decay: f64,
    q: f64,
    step: f64,
    min_share: f64,
    expected: Vec<f64>,
    fft: Option<ComplexFft>,
    win: Vec<f64>,
    re: Vec<f64>,
    im: Vec<f64>,
    refs: Vec<Vec<f64>>,
    color: Vec<f64>,
    color_ready: bool,
    color_frames: u64,
    votes: Vec<usize>,
    lag: i64,
}

fn peak_db(x: impl Iterator<Item = f64>) -> f64 {
    let mut p: f64 = 0.0;
    for v in x {
        p = p.max(v.abs());
    }
    20.0 * (p + 1e-9).log10()
}

impl Default for MicBleedCanceller {
    fn default() -> Self {
        MicBleedCanceller::new(&MicBleedOptions::default())
    }
}

impl MicBleedCanceller {
    pub fn new(o: &MicBleedOptions) -> Self {
        MicBleedCanceller {
            keep: o.keep.unwrap_or(20.0) as usize,
            over: o.over.unwrap_or(2.0),
            floor: o.floor.unwrap_or(0.02),
            tail: o.tail.unwrap_or(8.0),
            tail_gain: o.tail_gain.unwrap_or(0.5),
            tail_decay: o.tail_decay.unwrap_or(0.7),
            q: o.q.unwrap_or(0.6),
            step: o.step.unwrap_or(0.05),
            min_share: o.min_share.unwrap_or(0.01),
            expected: Vec::new(),
            fft: None,
            win: Vec::new(),
            re: Vec::new(),
            im: Vec::new(),
            refs: Vec::new(),
            color: Vec::new(),
            color_ready: false,
            color_frames: 0,
            votes: Vec::new(),
            lag: -1,
        }
    }

    pub fn reset(&mut self) {
        self.refs.clear();
        self.color_ready = false;
        self.color_frames = 0;
        self.votes.clear();
        self.lag = -1;
    }

    /// Retraso actual (en lecturas) o −1 si aún no se sabe.
    pub fn delay_frames(&self) -> i64 {
        self.lag
    }

    fn setup(&mut self, n: usize) {
        if self.fft.as_ref().is_some_and(|f| f.size == n) {
            return;
        }
        self.fft = Some(ComplexFft::new(n));
        self.re = vec![0.0; n];
        self.im = vec![0.0; n];
        let ramp = (n as f64 * 0.1).floor();
        self.win = (0..n)
            .map(|i| {
                let e = i.min(n - 1 - i) as f64;
                if e >= ramp {
                    1.0
                } else {
                    0.5 - 0.5 * ((PI * e) / ramp).cos()
                }
            })
            .collect();
        self.color = vec![0.0; n / 2 + 1];
        self.refs.clear();
        self.color_ready = false;
    }

    fn magnitudes(&mut self, x: &[f64]) -> Vec<f64> {
        let n = self.re.len();
        for i in 0..n {
            self.re[i] = x.get(i).copied().unwrap_or(0.0) * self.win[i];
            self.im[i] = 0.0;
        }
        self.fft.as_ref().unwrap().transform(&mut self.re, &mut self.im, false);
        (0..=n / 2).map(|i| js_hypot(self.re[i], self.im[i])).collect()
    }

    /// Lo que suena de la canción ahora (mismo largo que las lecturas del micro). Largo potencia de 2.
    pub fn push_reference(&mut self, samples: &[f64]) {
        self.setup(samples.len());
        let m = self.magnitudes(samples);
        self.refs.push(m);
        if self.refs.len() > self.keep {
            self.refs.remove(0);
        }
    }

    /// Quita del micro la canción. Sin canción (o sin aprender aún) devuelve el micro tal cual.
    pub fn process(&mut self, mic: &[f32]) -> MicBleedResult {
        let n = mic.len();
        self.setup(n);
        let mic_peak = || peak_db(mic.iter().map(|&x| x as f64));
        let passthrough = || MicBleedResult { samples: mic.to_vec(), residual_db: mic_peak(), bleed_db: -120.0, active: false };
        if self.refs.len() < 3 {
            return passthrough();
        }
        for i in 0..n {
            self.re[i] = mic[i] as f64 * self.win[i];
            self.im[i] = 0.0;
        }
        self.fft.as_ref().unwrap().transform(&mut self.re, &mut self.im, false);
        let half = n / 2;
        let mm: Vec<f64> = (0..=half).map(|i| js_hypot(self.re[i], self.im[i])).collect();
        let lo = 2usize.max((half as f64 * 0.005).floor() as usize);
        let hi = (half as f64 * 0.2).floor() as usize;

        // 1. ¿Qué instante de la canción explica mejor el micro?
        let mut d: Vec<f64> = Vec::new();
        let mut best_k: i64 = -1;
        let mut best_fit = f64::INFINITY;
        let mut best_gain = 0.0;
        let l = self.refs.len();
        for k in 0..l {
            let r = &self.refs[k];
            let mut peak: f64 = 0.0;
            for i in lo..=hi {
                peak = peak.max(r[i]);
            }
            if peak < 1e-3 {
                continue;
            }
            d.clear();
            for i in lo..=hi {
                if r[i] > peak * 0.05 && mm[i] > 0.0 {
                    d.push((mm[i] / r[i]).ln());
                }
            }
            if d.len() < 8 {
                continue;
            }
            d.sort_by(|a, b| (a - b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
            let g = d[d.len() >> 1];
            for v in d.iter_mut() {
                *v = (*v - g).abs();
            }
            d.sort_by(|a, b| (a - b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
            let fit = d[d.len() >> 1];
            if fit < best_fit {
                best_fit = fit;
                best_k = (l - 1 - k) as i64;
                best_gain = g;
            }
        }
        if best_k < 0 {
            return passthrough();
        }
        self.votes.push(best_k as usize);
        if self.votes.len() > 100 {
            self.votes.remove(0);
        }
        let mut count = vec![0u32; self.keep];
        for &v in &self.votes {
            count[v] += 1;
        }
        let mut mode = 0usize;
        for k in 1..count.len() {
            if count[k] > count[mode] {
                mode = k;
            }
        }
        self.lag = mode as i64;
        let at = |lag: i64| (l as i64 - 1 - lag).max(0).min(l as i64 - 1) as usize;
        let (i0, ia, ib) = (at(mode as i64), at(mode as i64 - 1), at(mode as i64 + 1));

        // 2. Color altavoces→micro por frecuencia.
        if !self.color_ready {
            self.color.fill(best_gain);
            self.color_ready = true;
        }
        let mut ref_peak: f64 = 0.0;
        for i in lo..=hi {
            ref_peak = ref_peak.max(self.refs[i0][i]);
        }
        let q = self.q;
        for i in 1..=half {
            let r0 = self.refs[i0][i].max(self.refs[ia][i]).max(self.refs[ib][i]);
            if r0 < ref_peak * 0.01 || mm[i] <= 0.0 {
                continue;
            }
            let r = (mm[i] / r0).ln();
            self.color[i] += self.step * (if r > self.color[i] { q } else { q - 1.0 });
        }
        self.color_frames += 1;
        if self.color_frames < 25 {
            return passthrough();
        }

        // 3. Restar lo esperado de la canción (instante alineado, vecinos y cola de la sala).
        if self.expected.len() != half + 1 {
            self.expected = vec![0.0; half + 1];
        }
        let mut bleed_pk: f64 = 0.0;
        let mut e_sum = 0.0;
        let mut m_sum = 0.0;
        let tail = self.tail;
        for i in 0..=half {
            let mut e = self.refs[i0][i].max(self.refs[ia][i]).max(self.refs[ib][i]);
            let mut k = 2.0;
            while k <= tail {
                e = e.max(self.refs[at(mode as i64 + k as i64)][i] * self.tail_gain * self.tail_decay.powf(k - 2.0));
                k += 1.0;
            }
            self.expected[i] = self.color[i.max(1)].exp() * e;
            bleed_pk = bleed_pk.max(self.expected[i]);
            e_sum += self.expected[i] * self.expected[i];
            m_sum += mm[i] * mm[i];
        }
        let bleed_db = 20.0 * ((2.0 * bleed_pk) / (n as f64 * 0.9) + 1e-9).log10();
        if e_sum < m_sum * self.min_share {
            return MicBleedResult { samples: mic.to_vec(), residual_db: mic_peak(), bleed_db, active: false };
        }
        for i in 0..=half {
            let m = mm[i];
            let keep = if m > 0.0 { (m - self.over * self.expected[i]).max(self.floor * m) / m } else { 0.0 };
            self.re[i] *= keep;
            self.im[i] *= keep;
            if i > 0 && i < half {
                self.re[n - i] = self.re[i];
                self.im[n - i] = -self.im[i];
            }
        }
        self.fft.as_ref().unwrap().transform(&mut self.re, &mut self.im, true);
        let out: Vec<f32> = (0..n).map(|i| (self.re[i] / n as f64 / self.win[i].max(0.2)) as f32).collect();
        let residual_db = peak_db(out.iter().map(|&x| x as f64));
        MicBleedResult { samples: out, residual_db, bleed_db, active: true }
    }
}
