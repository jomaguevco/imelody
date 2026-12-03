//! ¿Voz o canción colada? Aprendiendo de los huecos de la canción (analysis/gapGate.ts).

pub struct GapGate {
    hist: Vec<f64>,
    /// `Some(NaN)` = el `undefined` de TS (percentil fuera de rango): no es null y nunca deja pasar.
    coupling: Option<f64>,
    n: u64,
    margin: f64,
    max_len: f64,
    quiet_ref: f64,
    percentile: f64,
}

impl Default for GapGate {
    fn default() -> Self {
        GapGate::new(None, None, None, None)
    }
}

impl GapGate {
    pub fn new(margin: Option<f64>, max_len: Option<f64>, quiet_ref: Option<f64>, percentile: Option<f64>) -> Self {
        GapGate {
            hist: Vec::new(),
            coupling: None,
            n: 0,
            margin: margin.unwrap_or(8.0),
            max_len: max_len.unwrap_or(500.0),
            quiet_ref: quiet_ref.unwrap_or(-50.0),
            percentile: percentile.unwrap_or(0.5),
        }
    }

    /// `level_db`: nivel del micro; `ref_db`: el de la canción; `in_gap`: ahora no toca cantar. ¿Es voz?
    pub fn pass(&mut self, level_db: f64, ref_db: f64, in_gap: bool) -> bool {
        if !(ref_db > self.quiet_ref) {
            return true;
        }
        let diff = level_db - ref_db;
        if in_gap {
            self.hist.push(diff);
            if self.hist.len() as f64 > self.max_len {
                self.hist.remove(0);
            }
            if self.hist.len() >= 20 && (self.coupling.is_none() || {
                self.n += 1;
                self.n % 5 == 0
            }) {
                let mut s = self.hist.clone();
                s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                let i = (s.len() as f64 * self.percentile).floor();
                self.coupling = Some(if i >= 0.0 && i < s.len() as f64 { s[i as usize] } else { f64::NAN });
            }
        }
        match self.coupling {
            None => true,
            Some(c) => diff > c + self.margin,
        }
    }

    pub fn learned(&self) -> Option<f64> {
        self.coupling
    }

    pub fn reset(&mut self) {
        self.hist.clear();
        self.coupling = None;
        self.n = 0;
    }
}
