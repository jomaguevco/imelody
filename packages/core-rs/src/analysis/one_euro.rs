//! Filtro «One Euro» (analysis/oneEuro.ts): paso-bajo cuyo corte sube con la velocidad.
use std::f64::consts::PI;

pub struct OneEuroFilter {
    x: Option<f64>,
    dx: f64,
    min_cutoff: f64,
    beta: f64,
    d_cutoff: f64,
}

impl Default for OneEuroFilter {
    fn default() -> Self {
        OneEuroFilter::new(None, None, None)
    }
}

impl OneEuroFilter {
    /// Parámetros ausentes = los de TS (0.8, 0.05, 1.0).
    pub fn new(min_cutoff: Option<f64>, beta: Option<f64>, d_cutoff: Option<f64>) -> Self {
        OneEuroFilter { x: None, dx: 0.0, min_cutoff: min_cutoff.unwrap_or(0.8), beta: beta.unwrap_or(0.05), d_cutoff: d_cutoff.unwrap_or(1.0) }
    }

    fn alpha(cutoff: f64, dt: f64) -> f64 {
        let tau = 1.0 / (2.0 * PI * cutoff);
        1.0 / (1.0 + tau / dt)
    }

    /// Un valor nuevo `v`, `dt` segundos después del anterior. Devuelve el suavizado.
    pub fn filter(&mut self, v: f64, dt: f64) -> f64 {
        let x = match self.x {
            Some(x) if dt > 0.0 => x,
            _ => {
                self.x = Some(v);
                self.dx = 0.0;
                return v;
            }
        };
        let d = (v - x) / dt;
        self.dx += Self::alpha(self.d_cutoff, dt) * (d - self.dx);
        let cutoff = self.min_cutoff + self.beta * self.dx.abs();
        let nx = x + Self::alpha(cutoff, dt) * (v - x);
        self.x = Some(nx);
        nx
    }

    /// Empieza de cero: la siguiente lectura se toma tal cual.
    pub fn reset(&mut self) {
        self.x = None;
        self.dx = 0.0;
    }

    pub fn value(&self) -> Option<f64> {
        self.x
    }
}
