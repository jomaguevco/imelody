//! Detector de doble habla: ¿voz o canción colada? (analysis/bleedGate.ts).

pub struct BleedGate {
    hist: Vec<f64>,
    coupling: Option<f64>,
    n: u64,
    margin: f64,
    max_len: f64,
    quiet_ref: f64,
}

impl Default for BleedGate {
    fn default() -> Self {
        BleedGate::new(None, None, None)
    }
}

impl BleedGate {
    pub fn new(margin: Option<f64>, max_len: Option<f64>, quiet_ref: Option<f64>) -> Self {
        BleedGate {
            hist: Vec::new(),
            coupling: None,
            n: 0,
            margin: margin.unwrap_or(10.0),
            max_len: max_len.unwrap_or(400.0),
            quiet_ref: quiet_ref.unwrap_or(-50.0),
        }
    }

    /// Nivel y altura del micro frente a los de la canción. ¿Es una voz de verdad?
    pub fn pass(&mut self, level_db: f64, ref_db: f64, mic_midi: Option<f64>, ref_midi: Option<f64>) -> bool {
        if !(ref_db > self.quiet_ref) {
            return true;
        }
        let Some(mic) = mic_midi else { return true };
        let same_note = match ref_midi {
            Some(r) => ((((mic - r) % 12.0) + 18.0) % 12.0 - 6.0).abs() < 0.6,
            None => false,
        };
        if !same_note {
            return true;
        }
        let diff = level_db - ref_db;
        let is_voice = matches!(self.coupling, Some(c) if diff > c + self.margin);
        if !is_voice {
            self.hist.push(diff);
            if self.hist.len() as f64 > self.max_len {
                self.hist.remove(0);
            }
        }
        if self.hist.len() >= 15 && (self.coupling.is_none() || {
            self.n += 1;
            self.n % 5 == 0
        }) {
            let mut s = self.hist.clone();
            s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            self.coupling = Some(s[(s.len() as f64 * 0.2).floor() as usize]);
        }
        match self.coupling {
            None => false,
            Some(c) => is_voice || diff > c + self.margin,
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
