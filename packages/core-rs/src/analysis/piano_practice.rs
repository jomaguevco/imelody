//! Puntos de la práctica de piano y oído para un piano por el micrófono (analysis/pianoPractice.ts).
use serde::{Deserialize, Serialize};

use super::listen::{js_max_of, js_round, DetectedNote, FrameAnalysis, OrderedMap};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PianoStep {
    pub time: f64,
    pub midis: Vec<i32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PianoGrade {
    Perfecto,
    Genial,
    Bien,
    Fallo,
}

/// `PIANO_GRADE_LABEL`.
pub fn piano_grade_label(g: PianoGrade) -> &'static str {
    match g {
        PianoGrade::Perfecto => "¡Perfecto!",
        PianoGrade::Genial => "¡Genial!",
        PianoGrade::Bien => "Bien",
        PianoGrade::Fallo => "Fallo",
    }
}

fn grade_points(g: PianoGrade) -> f64 {
    match g {
        PianoGrade::Perfecto => 100.0,
        PianoGrade::Genial => 70.0,
        PianoGrade::Bien => 40.0,
        PianoGrade::Fallo => 0.0,
    }
}

const WINDOW_PERFECTO: f64 = 0.07;
const WINDOW_GENIAL: f64 = 0.14;
const WINDOW_BIEN: f64 = 0.25;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PianoGrades {
    pub perfecto: u32,
    pub genial: u32,
    pub bien: u32,
    pub fallo: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PianoResult {
    pub score: f64,
    pub accuracy: f64,
    pub best_combo: u32,
    pub grades: PianoGrades,
    pub wrong: u32,
    pub stars: u32,
}

/// Lo que devuelve `pressAt`: `{ step, grade }`, `{ wrong: true }` o `null` (None).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum PressResult {
    Graded { step: usize, grade: PianoGrade },
    Wrong { wrong: bool },
}

/// `PianoScorer`.
#[derive(Clone, Debug)]
pub struct PianoScorer {
    pub steps: Vec<PianoStep>,
    hits: Vec<OrderedMap<i32, f64>>,
    graded: Vec<Option<PianoGrade>>,
    next: usize,
    wrong_here: bool,
    pub score: f64,
    pub combo: u32,
    pub best_combo: u32,
    pub wrong: u32,
}

impl PianoScorer {
    pub fn new(steps: Vec<PianoStep>) -> PianoScorer {
        let n = steps.len();
        PianoScorer { steps, hits: vec![OrderedMap::new(); n], graded: vec![None; n], next: 0, wrong_here: false, score: 0.0, combo: 0, best_combo: 0, wrong: 0 }
    }

    /// Acordes ya valorados.
    pub fn done(&self) -> usize {
        self.graded.iter().filter(|g| g.is_some()).count()
    }

    fn grade(&mut self, i: usize, g: PianoGrade) -> PianoGrade {
        self.graded[i] = Some(g);
        if g == PianoGrade::Fallo {
            self.combo = 0;
        } else {
            self.combo += 1;
            self.best_combo = self.best_combo.max(self.combo);
            self.score += js_round(grade_points(g) * self.steps[i].midis.len() as f64 * (1.0 + self.combo.min(30) as f64 / 10.0));
        }
        g
    }

    /// «A tempo»: una tecla pulsada en el segundo `t`.
    pub fn press_at(&mut self, t: f64, midi: i32, any_octave: bool) -> Option<PressResult> {
        let same = |a: i32, b: i32| if any_octave { (a - b) % 12 == 0 } else { a == b };
        let mut best: Option<usize> = None;
        let mut best_dt = f64::INFINITY;
        for i in self.next..self.steps.len() {
            let s = &self.steps[i];
            if s.time - t > WINDOW_BIEN {
                break;
            }
            if self.graded[i].is_some() {
                continue;
            }
            let dt = (t - s.time).abs();
            if dt <= WINDOW_BIEN && s.midis.iter().any(|&m| same(m, midi)) && dt < best_dt {
                best = Some(i);
                best_dt = dt;
            }
        }
        let Some(best) = best else {
            if any_octave {
                return None;
            }
            self.wrong += 1;
            self.combo = 0;
            return Some(PressResult::Wrong { wrong: true });
        };
        let m = *self.steps[best].midis.iter().find(|&&x| same(x, midi)).unwrap();
        let h = &mut self.hits[best];
        if !h.has(&m) {
            h.set(m, best_dt);
        }
        if h.len() < self.steps[best].midis.len() {
            return None;
        }
        let worst = js_max_of(h.0.iter().map(|(_, v)| *v));
        let g = if worst <= WINDOW_PERFECTO {
            PianoGrade::Perfecto
        } else if worst <= WINDOW_GENIAL {
            PianoGrade::Genial
        } else {
            PianoGrade::Bien
        };
        Some(PressResult::Graded { step: best, grade: self.grade(best, g) })
    }

    /// «A tempo»: lo que ya pasó sin tocarse es fallo.
    pub fn advance(&mut self, t: f64) -> Vec<usize> {
        let mut missed = Vec::new();
        while self.next < self.steps.len() && self.steps[self.next].time + WINDOW_BIEN < t {
            if self.graded[self.next].is_none() {
                self.grade(self.next, PianoGrade::Fallo);
                missed.push(self.next);
            }
            self.next += 1;
        }
        missed
    }

    /// «Esperando»: una nota que no es del acorde que espera.
    pub fn wrong_while_waiting(&mut self) {
        self.wrong += 1;
        self.wrong_here = true;
        self.combo = 0;
    }

    /// «Esperando»: el acorde `i` ya se tocó entero.
    pub fn complete_waiting(&mut self, i: usize) -> PianoGrade {
        let g = self.grade(i, if self.wrong_here { PianoGrade::Bien } else { PianoGrade::Perfecto });
        self.wrong_here = false;
        self.next = i + 1;
        g
    }

    pub fn result(&self) -> PianoResult {
        let mut grades = PianoGrades::default();
        for g in self.graded.iter().flatten() {
            match g {
                PianoGrade::Perfecto => grades.perfecto += 1,
                PianoGrade::Genial => grades.genial += 1,
                PianoGrade::Bien => grades.bien += 1,
                PianoGrade::Fallo => grades.fallo += 1,
            }
        }
        let total = if self.steps.is_empty() { 1.0 } else { self.steps.len() as f64 };
        let accuracy = (grades.perfecto + grades.genial + grades.bien) as f64 / total;
        let quality = (grades.perfecto as f64 + grades.genial as f64 * 0.8 + grades.bien as f64 * 0.5) / total;
        let stars = if quality >= 0.9 {
            5
        } else if quality >= 0.75 {
            4
        } else if quality >= 0.55 {
            3
        } else if quality >= 0.35 {
            2
        } else {
            1
        };
        PianoResult { score: self.score, accuracy, best_combo: self.best_combo, grades, wrong: self.wrong, stars }
    }
}

#[derive(Clone, Copy, Debug)]
struct Seen {
    at: f64,
    strength: f64,
    credited: f64,
}

/// `MicPianoEar`: de cada fotograma del micrófono, las notas que se acaban de tocar.
#[derive(Clone, Debug, Default)]
pub struct MicPianoEar {
    seen: OrderedMap<i32, Seen>,
}

impl MicPianoEar {
    pub fn new() -> MicPianoEar {
        MicPianoEar::default()
    }

    /// `appSounding`: alturas (MIDI) que suenan ahora por los altavoces. Devuelve las nuevas.
    pub fn hear(&mut self, a: &FrameAnalysis, now: f64, app_sounding: &[i32]) -> Vec<i32> {
        let attack = (a.attack_rise >= 2.0 && a.attack_offset_ms < 120.0) || a.new_note.is_some();
        let mut strong: Vec<DetectedNote> = a.notes.iter().filter(|n| n.strength >= 0.1).cloned().collect();
        if let Some(nn) = a.new_note {
            if !strong.iter().any(|n| n.midi == nn) {
                strong.push(DetectedNote { midi: nn, strength: 1.0, frequency: 0.0, cents: 0.0 });
            }
        }
        let mut out = Vec::new();
        for n in &strong {
            let m = n.midi;
            if app_sounding.iter().any(|&x| (x - m) % 12 == 0 && (x - m).abs() <= 12) {
                continue;
            }
            let s = self.seen.get(&m).copied();
            let fresh = s.is_none_or(|s| now - s.at > 250.0);
            let restruck = s.is_some_and(|s| attack && now - s.credited > 150.0 && (n.strength > s.strength * 1.3 || n.strength >= 0.9));
            if fresh || restruck || Some(m) == a.new_note {
                out.push(m);
                self.seen.set(m, Seen { at: now, strength: n.strength, credited: now });
            } else {
                let credited = s.map_or(f64::NAN, |s| s.credited);
                self.seen.set(m, Seen { at: now, strength: n.strength, credited });
            }
        }
        self.seen.0.retain(|(_, s)| !(now - s.at > 600.0));
        out
    }

    pub fn reset(&mut self) {
        self.seen.clear();
    }
}
