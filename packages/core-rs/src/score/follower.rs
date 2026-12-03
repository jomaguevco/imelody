//! Práctica con partitura en modo «espera a que aciertes» (score/follower.ts): marca lo siguiente que hay
//! que tocar y no avanza hasta que suena bien; cuenta errores y tiempo por compás.
use serde::{Deserialize, Serialize};

use super::musicxml::{js_max, js_min, js_num_str, js_round, Score};
use crate::analysis::listen::{FrameAnalysis, ListenInstrument, MelodyTracker, OrderedMap};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PracticeStep {
    pub index: usize,
    /// En negras desde el principio.
    pub start: f64,
    pub measure: usize,
    pub label: String,
    /// Notas que hay que atacar en este paso (MIDI, de grave a agudo).
    pub midis: Vec<f64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct StepOptions {
    #[serde(default)]
    pub part: Option<f64>,
    #[serde(default)]
    pub staves: Option<Vec<f64>>,
    #[serde(default)]
    pub transpose: Option<f64>,
}

/// SameValueZero de JS (Set/Map): NaN es igual a NaN, -0 igual a 0.
fn same(a: f64, b: f64) -> bool {
    a == b || (a.is_nan() && b.is_nan())
}

fn by_value(a: f64, b: f64) -> std::cmp::Ordering {
    // Comparador `(a, b) => a - b`: NaN cuenta como empate.
    (a - b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
}

/// Lo que hay que tocar, en orden: un paso por cada momento en que la partitura ataca notas.
pub fn practice_steps(score: &Score, options: &StepOptions) -> Vec<PracticeStep> {
    let p = options.part.unwrap_or(0.0);
    if !(p >= 0.0 && p.fract() == 0.0 && (p as usize) < score.parts.len()) {
        return vec![];
    }
    let part = &score.parts[p as usize];
    let staves = options.staves.as_ref().filter(|s| !s.is_empty());
    let transpose = options.transpose.unwrap_or(0.0);
    let mut by_start: Vec<(f64, usize, Vec<f64>)> = Vec::new();
    for n in &part.notes {
        if n.tie_stop || n.grace || staves.is_some_and(|s| !s.iter().any(|x| same(*x, n.staff))) {
            continue;
        }
        let key = js_round(n.start * 1000.0) / 1000.0;
        let pos = match by_start.iter().position(|e| same(e.0, key)) {
            Some(i) => i,
            None => {
                by_start.push((key, n.measure, Vec::new()));
                by_start.len() - 1
            }
        };
        let midi = n.midi + transpose;
        let midis = &mut by_start[pos].2;
        if !midis.iter().any(|m| same(*m, midi)) {
            midis.push(midi);
        }
    }
    by_start.sort_by(|a, b| by_value(a.0, b.0));
    by_start
        .into_iter()
        .enumerate()
        .map(|(index, (start, measure, mut midis))| {
            midis.sort_by(|a, b| by_value(*a, *b));
            PracticeStep {
                index,
                start,
                measure,
                label: score.measures.get(measure).map(|m| m.label.clone()).unwrap_or_else(|| js_num_str(measure as f64 + 1.0)),
                midis,
            }
        })
        .collect()
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowOptions {
    /// No cambia nada en TS (el MelodyTracker no lo usa); se acepta por compatibilidad.
    #[serde(default)]
    pub instrument: Option<ListenInstrument>,
    /// Vale la misma nota en otra octava.
    #[serde(default)]
    pub any_octave: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FollowStatus {
    Waiting,
    Correct,
    Wrong,
    Done,
}

#[derive(Clone, Debug, Serialize)]
pub struct FollowState {
    pub index: usize,
    pub status: FollowStatus,
    /// Lo que se oyó en el último intento (MIDI).
    pub heard: Vec<f64>,
    /// Notas del paso que ya suenan (en un acorde).
    pub matched: Vec<f64>,
    pub advanced: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct MeasureStat {
    pub measure: usize,
    pub label: String,
    pub errors: f64,
    /// Tiempo total que tardaste en acertar sus pasos (ms).
    pub ms: f64,
    pub steps: usize,
}

/// Fuerza mínima de una nota para contar en un acorde tocado.
const CHORD_NOTE_MIN: f64 = 0.12;
/// Subida de energía que cuenta como ataque.
const ATTACK_RISE: f64 = 2.5;
/// Un acorde equivocado se cuenta una vez por ataque, cuando lleva este tiempo sonando.
const WRONG_CHORD_MS: f64 = 350.0;

fn pc(m: f64) -> f64 {
    ((m % 12.0) + 12.0) % 12.0
}

pub struct ScoreFollower {
    i: usize,
    step_started_at: Option<f64>,
    attack_since: bool,
    wrong_counted: bool,
    last_attack_at: f64,
    melody: MelodyTracker,
    errors: Vec<f64>,
    times: Vec<f64>,
    last_heard: Vec<f64>,
    last_status: FollowStatus,
    steps: Vec<PracticeStep>,
    options: FollowOptions,
}

impl ScoreFollower {
    pub fn new(steps: Vec<PracticeStep>, options: FollowOptions) -> ScoreFollower {
        ScoreFollower {
            i: 0,
            step_started_at: None,
            attack_since: false,
            wrong_counted: false,
            last_attack_at: f64::NEG_INFINITY,
            melody: MelodyTracker::new(),
            errors: vec![0.0; steps.len()],
            times: vec![0.0; steps.len()],
            last_heard: vec![],
            last_status: FollowStatus::Waiting,
            steps,
            options,
        }
    }

    pub fn index(&self) -> usize {
        self.i
    }

    pub fn done(&self) -> bool {
        self.i >= self.steps.len()
    }

    /// Salta a un paso (por ejemplo, al hacer clic en un compás).
    pub fn go_to(&mut self, index: f64) {
        self.i = js_max(0.0, js_min(self.steps.len() as f64, index)) as usize;
        self.step_started_at = None;
        self.attack_since = false;
        self.wrong_counted = false;
        self.last_status = FollowStatus::Waiting;
        self.melody.reset();
    }

    fn matches(&self, expected: f64, heard: f64) -> bool {
        if self.options.any_octave.unwrap_or(false) {
            pc(expected) == pc(heard)
        } else {
            expected == heard
        }
    }

    fn advance(&mut self, time_ms: f64) {
        if let Some(t0) = self.step_started_at {
            self.times[self.i] += time_ms - t0;
        }
        self.i += 1;
        self.step_started_at = Some(time_ms);
        self.attack_since = false;
        self.wrong_counted = false;
    }

    pub fn update(&mut self, frame: &FrameAnalysis, time_ms: f64) -> FollowState {
        let note = self.melody.update(frame, time_ms).map(f64::from);
        let Some(step) = self.steps.get(self.i) else {
            return FollowState { index: self.i, status: FollowStatus::Done, heard: self.last_heard.clone(), matched: vec![], advanced: false };
        };
        let midis = step.midis.clone();
        if self.step_started_at.is_none() {
            self.step_started_at = Some(time_ms);
        }
        let attack = frame.attack_rise >= ATTACK_RISE || frame.new_note.is_some() || note.is_some();
        if attack && time_ms - self.last_attack_at > 80.0 {
            self.last_attack_at = time_ms;
            self.attack_since = true;
            self.wrong_counted = false;
        }

        // Una nota: la detección de melodía da cada nota nueva con su octava.
        if midis.len() == 1 {
            let Some(note) = note else { return self.state(self.last_status, vec![], false) };
            self.last_heard = vec![note];
            if self.matches(midis[0], note) {
                self.advance(time_ms);
                self.last_status = FollowStatus::Correct;
                return self.state(FollowStatus::Correct, vec![note], true);
            }
            self.errors[self.i] += 1.0;
            self.last_status = FollowStatus::Wrong;
            return self.state(FollowStatus::Wrong, vec![], false);
        }

        // Un acorde: todas sus notas deben sonar tras un ataque nuevo.
        let sounding: Vec<f64> = frame.notes.iter().filter(|n| n.strength >= CHORD_NOTE_MIN).map(|n| f64::from(n.midi)).collect();
        let mut sounding_pcs: Vec<f64> = Vec::new();
        for s in &sounding {
            let p = pc(*s);
            if !sounding_pcs.contains(&p) {
                sounding_pcs.push(p);
            }
        }
        // En un acorde la octava de cada nota no se distingue bien: basta con que suene su nota.
        let matched: Vec<f64> = midis.iter().copied().filter(|m| sounding_pcs.contains(&pc(*m))).collect();
        // Con muchas notas (piano a dos manos) se perdona una que no se distinga.
        let needed = if midis.len() >= 4 { midis.len() - 1 } else { midis.len() };
        if self.attack_since && matched.len() >= needed {
            self.last_heard = sounding;
            self.advance(time_ms);
            self.last_status = FollowStatus::Correct;
            return self.state(FollowStatus::Correct, matched, true);
        }
        let expected_pcs: Vec<f64> = midis.iter().map(|m| pc(*m)).collect();
        let foreign = sounding_pcs.iter().any(|p| !expected_pcs.contains(p));
        if self.attack_since && !self.wrong_counted && foreign && time_ms - self.last_attack_at >= WRONG_CHORD_MS {
            self.wrong_counted = true;
            self.errors[self.i] += 1.0;
            self.last_heard = sounding;
            self.last_status = FollowStatus::Wrong;
            return self.state(FollowStatus::Wrong, matched, false);
        }
        let status = if self.last_status == FollowStatus::Correct { FollowStatus::Waiting } else { self.last_status };
        self.state(status, matched, false)
    }

    fn state(&self, status: FollowStatus, matched: Vec<f64>, advanced: bool) -> FollowState {
        FollowState { index: self.i, status: if self.done() { FollowStatus::Done } else { status }, heard: self.last_heard.clone(), matched, advanced }
    }

    /// Errores y tiempo por compás, de lo practicado hasta ahora.
    pub fn measure_stats(&self) -> Vec<MeasureStat> {
        let mut out: OrderedMap<usize, MeasureStat> = OrderedMap::new();
        for (k, s) in self.steps.iter().enumerate() {
            if k > self.i {
                continue;
            }
            if !out.has(&s.measure) {
                out.set(s.measure, MeasureStat { measure: s.measure, label: s.label.clone(), errors: 0.0, ms: 0.0, steps: 0 });
            }
            let e = out.get_mut(&s.measure).unwrap();
            e.errors += self.errors[k];
            e.ms += self.times[k];
            e.steps += 1;
        }
        out.0.into_iter().map(|(_, v)| v).collect()
    }

    /// Los compases que más te costaron: errores primero, luego el tiempo por nota.
    pub fn hardest_measures(&self, count: usize) -> Vec<MeasureStat> {
        let mut v: Vec<MeasureStat> = self.measure_stats().into_iter().filter(|m| m.errors > 0.0 || m.ms / (m.steps.max(1) as f64) > 2500.0).collect();
        v.sort_by(|a, b| {
            let d = b.errors - a.errors;
            let d = if d != 0.0 && !d.is_nan() { d } else { b.ms / b.steps as f64 - a.ms / a.steps as f64 };
            d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
        });
        v.truncate(count);
        v
    }
}
