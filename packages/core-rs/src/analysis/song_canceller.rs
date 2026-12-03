//! Quitar la canción del sonido del PC (camino digital: retraso + ganancia), analysis/songCanceller.ts.
//! Los `Float32Array` de TS se guardan en `f32` y se opera en `f64`, como JS.

/// `Math.round` de JS.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

pub struct SongCanceller {
    down: usize,
    ref_hist: Vec<f32>,
    ref_pos: usize,
    win_len: usize,
    cap_win: Vec<f32>,
    ref_win: Vec<f32>,
    win_pos: usize,
    down_acc_c: f64,
    down_acc_r: f64,
    down_n: usize,
    max_lag: usize,
    /// Retraso (muestras a ritmo completo) y ganancia de la canción en la captura.
    pub delay: usize,
    pub gain: f64,
    /// Qué tan bien explica la canción la captura (0-1).
    pub confidence: f64,
}

impl SongCanceller {
    pub fn new(sample_rate: f64, max_delay_seconds: Option<f64>) -> Self {
        let max_delay = max_delay_seconds.unwrap_or(0.25);
        let down = 1f64.max(js_round(sample_rate / 4000.0));
        let hist = (sample_rate * (max_delay + 0.1)).ceil() + 4096.0;
        let win_len = js_round((sample_rate / down) * 0.5) as usize;
        SongCanceller {
            down: down as usize,
            ref_hist: vec![0.0; hist as usize],
            ref_pos: 0,
            win_len,
            cap_win: vec![0.0; win_len],
            ref_win: vec![0.0; win_len],
            win_pos: 0,
            down_acc_c: 0.0,
            down_acc_r: 0.0,
            down_n: 0,
            max_lag: js_round((sample_rate / down) * max_delay) as usize,
            delay: 0,
            gain: 0.0,
            confidence: 0.0,
        }
    }

    /// Procesa un bloque (captura y canción, mismo reloj). Devuelve la captura sin la canción.
    pub fn process(&mut self, capture: &[f32], reference: &[f32]) -> Vec<f32> {
        let mut out = vec![0f32; capture.len()];
        let h = self.ref_hist.len();
        for i in 0..capture.len() {
            let r = reference.get(i).map_or(0.0, |&x| x as f64);
            self.ref_hist[self.ref_pos] = r as f32;
            let delayed = self.ref_hist[(self.ref_pos + h * 4 - self.delay) % h] as f64;
            self.ref_pos = (self.ref_pos + 1) % h;
            let c = capture[i] as f64;
            out[i] = (if self.confidence > 0.3 { c - self.gain * delayed } else { c }) as f32;
            self.down_acc_c += c;
            self.down_acc_r += r;
            self.down_n += 1;
            if self.down_n == self.down {
                self.cap_win[self.win_pos] = (self.down_acc_c / self.down as f64) as f32;
                self.ref_win[self.win_pos] = (self.down_acc_r / self.down as f64) as f32;
                self.down_acc_c = 0.0;
                self.down_acc_r = 0.0;
                self.down_n = 0;
                self.win_pos += 1;
                if self.win_pos == self.win_len {
                    self.win_pos = 0;
                    self.estimate();
                }
            }
        }
        out
    }

    /// Retraso por correlación cruzada normalizada y ganancia por mínimos cuadrados.
    fn estimate(&mut self) {
        let n = self.win_len;
        let rw = |i: usize| self.ref_win[i] as f64;
        let cw = |i: usize| self.cap_win[i] as f64;
        let mut ref_energy = 0.0;
        for i in 0..n {
            ref_energy += rw(i) * rw(i);
        }
        if ref_energy < 1e-6 {
            self.confidence = 0.0;
            return;
        }
        let mut cap_energy = 0.0;
        for i in 0..n {
            cap_energy += cw(i) * cw(i);
        }
        let mut best_lag = 0;
        let mut best = f64::NEG_INFINITY;
        for lag in 0..=self.max_lag {
            let mut s = 0.0;
            let mut e = 0.0;
            for i in lag..n {
                let r = rw(i - lag);
                s += cw(i) * r;
                e += r * r;
            }
            let score = if e > 0.0 { s / e.sqrt() } else { 0.0 };
            if score > best {
                best = score;
                best_lag = lag;
            }
        }
        let mut s = 0.0;
        let mut e = 0.0;
        for i in best_lag..n {
            let r = rw(i - best_lag);
            s += cw(i) * r;
            e += r * r;
        }
        let g = if e > 0.0 { s / e } else { 0.0 };
        let conf = if cap_energy > 0.0 && e > 0.0 { s / (cap_energy * e).sqrt() } else { 0.0 };
        let new_delay = best_lag * self.down;
        if self.confidence < 0.3 || (new_delay as f64 - self.delay as f64).abs() > (self.down * 2) as f64 {
            self.delay = new_delay;
        }
        self.gain = if self.confidence < 0.3 { g } else { self.gain * 0.7 + g * 0.3 };
        self.confidence = 0f64.max(1f64.min(conf));
    }
}
