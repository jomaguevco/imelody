//! Movimiento «en onda» para la bola del karaoke: dos muelles críticamente amortiguados (analysis/waveMotion.ts).

pub struct WaveMotion {
    /// Posición dibujada (MIDI con decimales) o None si aún no hay.
    pub y: Option<f64>,
    /// Velocidad (semitonos/s).
    pub v: f64,
    /// Primera etapa (suave, invisible).
    pub u: f64,
    uv: f64,
    w1: f64,
    w2: f64,
    vmax: f64,
    soft_cap: bool,
}

impl Default for WaveMotion {
    fn default() -> Self {
        WaveMotion::new(None, None, None, None)
    }
}

impl WaveMotion {
    pub fn new(w1: Option<f64>, w2: Option<f64>, vmax: Option<f64>, soft_cap: Option<bool>) -> Self {
        WaveMotion {
            y: None,
            v: 0.0,
            u: 0.0,
            uv: 0.0,
            w1: w1.unwrap_or(34.0),
            w2: w2.unwrap_or(34.0),
            vmax: vmax.unwrap_or(48.0),
            soft_cap: soft_cap.unwrap_or(false),
        }
    }

    /// Coloca la bola sin movimiento.
    pub fn place(&mut self, y: f64) {
        self.y = Some(y);
        self.u = y;
        self.v = 0.0;
        self.uv = 0.0;
    }

    /// Avanza `dt` segundos hacia `target` (`firm` por defecto 1). Devuelve la posición.
    pub fn step(&mut self, target: f64, dt: f64, firm: Option<f64>) -> f64 {
        let firm = firm.unwrap_or(1.0);
        let Some(mut y) = self.y else {
            self.place(target);
            return target;
        };
        let w1 = self.w1 * firm;
        let w2 = self.w2 * firm;
        let n = 1f64.max(((dt * firm) / 0.004).ceil());
        let h = dt / n;
        let mut i = 0.0;
        while i < n {
            self.uv += (w1 * w1 * (target - self.u) - 2.0 * w1 * self.uv) * h;
            self.u += self.uv * h;
            self.v += (w2 * w2 * (self.u - y) - 2.0 * w2 * self.v) * h;
            let vmax = self.vmax * firm;
            if self.soft_cap {
                self.v = vmax * (self.v / vmax).tanh();
            } else if self.v > vmax {
                self.v = vmax;
            } else if self.v < -vmax {
                self.v = -vmax;
            }
            y += self.v * h;
            i += 1.0;
        }
        self.y = Some(y);
        y
    }
}
