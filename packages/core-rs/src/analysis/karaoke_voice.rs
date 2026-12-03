//! La voz en el karaoke, de la lectura del micro a la bola que se dibuja (analysis/karaokeVoice.ts).
use serde::{Deserialize, Serialize};

use super::listen::{js_max, js_min, js_round};
use super::one_euro::OneEuroFilter;
use super::singing::fold_to_refs;
use super::song_export::ord;
use super::wave_motion::WaveMotion;

pub const FOLD_SAFE: f64 = 7.0;
pub const VOICE_HOLD_MS: f64 = 280.0;

/// `Math.sign` de JS.
fn js_sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PendingJump {
    pub midi: f64,
    pub count: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct LastReading {
    pub midi: Option<f64>,
    pub at: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceFollower {
    pub readings: Vec<f64>,
    pub pending_jump: Option<PendingJump>,
    pub stable: Option<f64>,
    pub last: LastReading,
}

impl Default for VoiceFollower {
    fn default() -> Self {
        VoiceFollower { readings: vec![], pending_jump: None, stable: None, last: LastReading { midi: None, at: 0.0 } }
    }
}

impl VoiceFollower {
    pub fn feed(&mut self, midi: Option<f64>, now: f64, target: Option<f64>) {
        let Some(midi) = midi else {
            if now - self.last.at > VOICE_HOLD_MS * 2.0 {
                self.readings.clear();
                self.pending_jump = None;
                self.stable = None;
            }
            return;
        };
        if let Some(t) = target {
            if (midi - t).abs() < 1.0 && self.stable.is_none_or(|s| (s - t).abs() >= 1.0) {
                self.readings = vec![midi];
                self.pending_jump = None;
                self.stable = Some(midi);
                self.last = LastReading { midi: Some(midi), at: now };
                return;
            }
        }
        if let Some(st) = self.stable {
            if (midi - st).abs() > 2.5 {
                let pj = self.pending_jump;
                let next = match pj {
                    Some(p) if (p.midi - midi).abs() < 1.0 => PendingJump { midi, count: p.count + 1.0 },
                    _ => PendingJump { midi, count: 1.0 },
                };
                self.pending_jump = Some(next);
                if next.count < 3.0 {
                    self.last = LastReading { midi: Some(st), at: now };
                    return;
                }
                self.readings.clear();
                self.pending_jump = None;
            }
        }
        self.readings.push(midi);
        if self.readings.len() > 3 {
            self.readings.remove(0);
        }
        if self.readings.len() < 3 && self.stable.is_none() {
            return;
        }
        let mut sorted = self.readings.clone();
        sorted.sort_by(|a, b| ord(a - b));
        let med = sorted[sorted.len() / 2];
        self.pending_jump = None;
        self.stable = Some(med);
        self.last = LastReading { midi: Some(med), at: now };
    }
}

pub fn fold_reading(midi: f64, prev_stable: Option<f64>, refs: &[f64], safe: f64) -> f64 {
    if refs.is_empty() {
        return match prev_stable {
            None => midi,
            Some(p) => fold_to_voice(midi, p),
        };
    }
    if let Some(p) = prev_stable {
        if !refs.iter().any(|r| (midi - r).abs() <= 2.0) {
            let v = fold_to_voice(midi, p);
            if v != midi {
                return v;
            }
        }
    }
    if safe > 0.0 && refs.iter().any(|r| (midi - r).abs() <= safe) {
        return midi;
    }
    if safe > 0.0 {
        let third = fold_to_refs(midi + 19.02, refs);
        let octave = fold_to_refs(midi, refs);
        let dist = |m: f64| refs.iter().map(|r| (m - r).abs()).fold(f64::INFINITY, js_min);
        if dist(third) + 1.5 < dist(octave) && dist(third) <= 1.5 {
            return third;
        }
        if let Some(p) = prev_stable {
            if (third - p).abs() <= 1.5 && (octave - p).abs() > 2.5 {
                return third;
            }
        }
    }
    let keep = prev_stable.map(|p| midi + js_round((p - midi) / 12.0) * 12.0);
    match keep {
        Some(k) if (k - refs[0]).abs() <= 5.0 => k,
        _ => fold_to_refs(midi, refs),
    }
}

pub fn fold_to_voice(midi: f64, prev_stable: f64) -> f64 {
    if (midi - prev_stable).abs() < 9.0 {
        return midi;
    }
    let mut best = midi;
    let mut best_dist = f64::INFINITY;
    for base in [midi, midi - 19.02, midi + 19.02] {
        let c = base + js_round((prev_stable - base) / 12.0) * 12.0;
        let d = (c - prev_stable).abs();
        if d < best_dist {
            best_dist = d;
            best = c;
        }
    }
    if best_dist <= 1.5 {
        best
    } else {
        midi
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextNote {
    pub midi: f64,
    pub in_ms: f64,
    pub max_lead_ms: f64,
}

/// `BallUpdate` sin `follow` ni `score` (se pasan aparte).
#[derive(Clone, Copy, Debug)]
pub struct BallUpdate {
    pub now_ms: f64,
    pub dt: f64,
    pub note_midi: Option<f64>,
    pub rest_midi: f64,
    pub scoring: bool,
    pub next: Option<NextNote>,
    pub guide_midi: Option<f64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KaraokeBallOptions {
    #[serde(default)]
    pub near_gate: Option<bool>,
    #[serde(default)]
    pub reset_on_note: Option<bool>,
    #[serde(default)]
    pub pull: Option<f64>,
    #[serde(default)]
    pub mag_tau: Option<f64>,
    #[serde(default)]
    pub stiffness: Option<f64>,
    #[serde(default)]
    pub vmax: Option<f64>,
    #[serde(default)]
    pub firm: Option<f64>,
    #[serde(default)]
    pub min_cutoff: Option<f64>,
    #[serde(default)]
    pub deadzone: Option<f64>,
    #[serde(default)]
    pub squash: Option<f64>,
    #[serde(default)]
    pub median_ms: Option<f64>,
    #[serde(default)]
    pub hold_on_jump: Option<bool>,
    #[serde(default)]
    pub grace_ms: Option<f64>,
    #[serde(default)]
    pub max_off: Option<f64>,
    #[serde(default)]
    pub anticipate_ms: Option<f64>,
    #[serde(default)]
    pub anticipate_per_st: Option<f64>,
    #[serde(default)]
    pub soft_cap: Option<bool>,
    #[serde(default)]
    pub lead_factor: Option<f64>,
    #[serde(default)]
    pub offset_tau: Option<f64>,
    #[serde(default)]
    pub use_guide: Option<bool>,
    #[serde(default)]
    pub follow_voice: Option<bool>,
    #[serde(default)]
    pub snap: Option<f64>,
}

pub struct KaraokeBall {
    opts: KaraokeBallOptions,
    pub motion: WaveMotion,
    pub filter: OneEuroFilter,
    pub pitch: Option<f64>,
    pub y: Option<f64>,
    pub v: f64,
    pub lock: bool,
    pub hit: bool,
    pub hit_for: f64,
    pub miss_for: f64,
    pub mag: f64,
    pub last_burst: f64,
    lock_note: Option<f64>,
    hist: Vec<(f64, f64)>,
    pub voiced: bool,
    pub score_hit: bool,
    note_now: Option<f64>,
    note_at: f64,
    last_gap: Option<f64>,
    pub antic: f64,
    off: f64,
}

impl KaraokeBall {
    pub fn new(opts: KaraokeBallOptions) -> Self {
        let motion = Self::new_motion(&opts);
        let filter = Self::new_filter(&opts);
        KaraokeBall {
            opts,
            motion,
            filter,
            pitch: None,
            y: None,
            v: 0.0,
            lock: false,
            hit: false,
            hit_for: 0.0,
            miss_for: 0.0,
            mag: 0.0,
            last_burst: 0.0,
            lock_note: None,
            hist: vec![],
            voiced: false,
            score_hit: false,
            note_now: None,
            note_at: 0.0,
            last_gap: None,
            antic: 0.0,
            off: 0.0,
        }
    }

    fn new_motion(o: &KaraokeBallOptions) -> WaveMotion {
        let w = o.stiffness.unwrap_or(22.0);
        WaveMotion::new(Some(w), Some(w), Some(o.vmax.unwrap_or(60.0)), Some(o.soft_cap.unwrap_or(false)))
    }

    fn new_filter(o: &KaraokeBallOptions) -> OneEuroFilter {
        OneEuroFilter::new(Some(o.min_cutoff.unwrap_or(0.8)), None, None)
    }

    pub fn on_bar(&self, note: f64, voice_hit: Option<bool>) -> bool {
        let voice_hit = voice_hit.unwrap_or(self.score_hit);
        let Some(y) = self.y else { return false };
        let d = note - y;
        if d.abs() < 1.0 || self.antic > 0.02 {
            return true;
        }
        voice_hit && d.abs() < 4.0 && d * self.v > 0.5
    }

    pub fn reset(&mut self) {
        self.motion = Self::new_motion(&self.opts);
        self.filter = Self::new_filter(&self.opts);
        self.pitch = None;
        self.y = None;
        self.v = 0.0;
        self.lock = false;
        self.hit = false;
        self.hit_for = 0.0;
        self.miss_for = 0.0;
        self.mag = 0.0;
        self.lock_note = None;
        self.voiced = false;
        self.hist.clear();
        self.score_hit = false;
        self.note_now = None;
        self.note_at = 0.0;
        self.last_gap = None;
        self.off = 0.0;
    }

    pub fn update(&mut self, u: &BallUpdate, follow: &VoiceFollower, score: &dyn Fn(Option<f64>) -> bool) {
        let dt = u.dt;
        let o = &self.opts;
        let is_voiced = u.now_ms - follow.last.at < VOICE_HOLD_MS && follow.last.midi.is_some();
        self.voiced = is_voiced;
        let mut score_pitch: Option<f64> = None;
        if is_voiced {
            let mut raw = follow.last.midi.unwrap();
            let m_ms = o.median_ms.unwrap_or(0.0);
            if m_ms > 0.0 {
                let h = &mut self.hist;
                if h.last().is_none_or(|x| x.0 != follow.last.at) {
                    h.push((follow.last.at, raw));
                }
                while h.len() > 1 && h[0].0 < follow.last.at - m_ms {
                    h.remove(0);
                }
                let mut v: Vec<f64> = h.iter().map(|x| x.1).collect();
                v.sort_by(|a, b| ord(a - b));
                raw = v[v.len() >> 1];
            }
            if let Some(fv) = self.filter.value() {
                if (raw - fv).abs() > 1.0 {
                    self.filter.reset();
                }
            }
            self.pitch = Some(self.filter.filter(raw, dt));
            score_pitch = Some(raw);
        } else if u.now_ms - follow.last.at > 1500.0 {
            self.filter.reset();
        }
        if o.reset_on_note.unwrap_or(false) && u.note_midi != self.lock_note {
            self.lock_note = u.note_midi;
            self.lock = false;
            self.hit_for = 0.0;
        }
        if u.scoring {
            let hit = score(score_pitch);
            self.score_hit = hit;
            if hit {
                self.hit_for += dt;
                self.miss_for = 0.0;
            } else {
                self.miss_for += dt;
                self.hit_for = 0.0;
            }
            if !self.lock && self.hit_for > 0.025 {
                self.lock = true;
            } else if self.lock && self.miss_for > 0.16 {
                self.lock = false;
            }
            let on_bar = match u.note_midi {
                Some(n) => self.on_bar(n, Some(hit)),
                None => false,
            };
            self.hit = self.lock && on_bar;
        } else {
            self.score_hit = false;
            self.hit = false;
            self.lock = false;
        }
        let o = &self.opts;
        self.mag += ((if self.lock { 1.0 } else { 0.0 }) - self.mag) * (1.0 - (-dt / o.mag_tau.unwrap_or(0.4)).exp());
        if u.note_midi != self.note_now {
            self.note_now = u.note_midi;
            self.note_at = u.now_ms;
            self.last_gap = None;
        }
        let gap = match (is_voiced, self.pitch, u.note_midi) {
            (true, Some(p), Some(n)) => Some((p - n).abs()),
            _ => None,
        };
        let wait_on_bar = o.anticipate_ms.unwrap_or(0.0) > 0.0;
        let entering = o.grace_ms.unwrap_or(0.0) > 0.0
            && match gap {
                Some(g) => u.now_ms - self.note_at < o.grace_ms.unwrap() && g < 7.0 && (wait_on_bar || self.last_gap.is_none_or(|lg| g <= lg + 0.05)),
                None => false,
            };
        self.last_gap = gap;
        if !(is_voiced && u.note_midi.is_some()) {
            self.off *= (-dt / js_max(0.05, o.offset_tau.unwrap_or(0.05))).exp();
        }
        let use_guide = o.use_guide.unwrap_or(false);
        let guide = if use_guide { u.guide_midi } else { None };
        let mut target: f64;
        if o.hold_on_jump.unwrap_or(false) && follow.pending_jump.is_some() && self.y.is_some() {
            target = self.motion.u;
        } else if o.follow_voice.unwrap_or(false) && is_voiced && self.pitch.is_some() {
            let pitch = self.pitch.unwrap();
            let s = o.snap.unwrap_or(0.0);
            let d = u.note_midi.map_or(0.0, |n| pitch - n);
            let w = if u.note_midi.is_some() && s > 0.0 { (-(d * d) / (s * s)).exp() } else { 0.0 };
            target = pitch + u.note_midi.map_or(0.0, |n| (n - pitch) * w);
        } else if entering {
            target = guide.unwrap_or_else(|| u.note_midi.unwrap());
        } else if is_voiced && self.pitch.is_some() {
            let pitch = self.pitch.unwrap();
            let near = if !o.near_gate.unwrap_or(false) {
                1.0
            } else {
                match u.note_midi {
                    None => 0.0,
                    Some(n) => js_max(0.0, js_min(1.0, 1.0 - ((pitch - n).abs() - 0.5) / 0.7)),
                }
            };
            let dz = o.deadzone.unwrap_or(0.0);
            if dz > 0.0 && u.note_midi.is_some() {
                let n = u.note_midi.unwrap();
                let d = pitch - n;
                let ad = d.abs();
                let want = js_max(0.0, ad - dz) * o.squash.unwrap_or(0.6);
                let cap = o.max_off.unwrap_or(0.0);
                let desired = js_sign(d) * (if cap > 0.0 { js_min(cap, want) } else { want });
                let tau = o.offset_tau.unwrap_or(0.0);
                self.off = if tau > 0.0 { self.off + (desired - self.off) * (1.0 - (-dt / tau).exp()) } else { desired };
                target = guide.unwrap_or(n) + self.off;
            } else if dz > 0.0 && guide.is_some() {
                target = guide.unwrap();
            } else if dz > 0.0 {
                let d = pitch - u.rest_midi;
                target = u.rest_midi + js_sign(d) * js_max(0.0, d.abs() - dz * 2.0) * o.squash.unwrap_or(0.6) * 0.5;
            } else {
                target = match u.note_midi {
                    Some(n) => pitch + (n - pitch) * o.pull.unwrap_or(0.9) * self.mag * near,
                    None => pitch,
                };
            }
        } else if self.y.is_some() {
            target = self.motion.u;
        } else {
            target = u.rest_midi;
        }
        self.antic = 0.0;
        let base = o.anticipate_ms.unwrap_or(0.0);
        if base > 0.0 && !use_guide && u.now_ms - follow.last.at < 600.0 {
            if let Some(next) = u.next {
                let jump = (next.midi - target).abs();
                let win = js_min(next.max_lead_ms, base + o.anticipate_per_st.unwrap_or(0.0) * jump);
                let lag = (o.lead_factor.unwrap_or(1.0) * 1000.0) / o.stiffness.unwrap_or(22.0);
                let left = next.in_ms - lag;
                if win > 20.0 && jump > 0.05 && left < win {
                    let p = js_max(0.0, js_min(1.0, 1.0 - left / win));
                    let k = p * p * (3.0 - 2.0 * p);
                    target += (next.midi - target) * k;
                    self.antic = k;
                }
            }
        }
        let firm = 1.0 + self.opts.firm.unwrap_or(0.3) * self.mag;
        self.y = Some(self.motion.step(target, dt, Some(firm)));
        self.v = self.motion.v;
    }
}

fn erf(x: f64) -> f64 {
    let s = js_sign(x);
    let ax = x.abs();
    let t = 1.0 / (1.0 + 0.3275911 * ax);
    let y = 1.0 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * (-ax * ax).exp();
    s * y
}

pub fn melody_guide(line: &[Vec<f64>], t: f64, sigma: f64, lead: f64) -> Option<f64> {
    // Con sigma NaN TS sigue, pero todo da NaN y `w > 1e-3` es falso: también null.
    if line.is_empty() || sigma <= 0.0 || sigma.is_nan() {
        return None;
    }
    let at = |n: &Vec<f64>, i: usize| n.get(i).copied().unwrap_or(f64::NAN);
    let c = t + lead;
    let lo = c - 3.0 * sigma;
    let hi = c + 3.0 * sigma;
    let (mut a, mut b) = (0usize, line.len());
    while a < b {
        let m = (a + b) >> 1;
        if at(&line[m], 1) <= lo {
            a = m + 1;
        } else {
            b = m;
        }
    }
    let k = 1.0 / (sigma * std::f64::consts::SQRT_2);
    let mut w = 0.0;
    let mut sum = 0.0;
    for n in &line[a..] {
        if at(n, 0) >= hi {
            break;
        }
        let wi = 0.5 * (erf((at(n, 1) - c) * k) - erf((at(n, 0) - c) * k));
        w += wi;
        sum += wi * at(n, 2);
    }
    if w > 1e-3 {
        Some(sum / w)
    } else {
        None
    }
}

pub struct OctaveShift {
    diffs: Vec<f64>,
    k: f64,
}

impl OctaveShift {
    pub fn new(initial: f64) -> Self {
        OctaveShift { diffs: vec![], k: initial }
    }
    pub fn feed(&mut self, midi: f64, note: Option<f64>) {
        let Some(note) = note else { return };
        self.diffs.push(note - midi);
        if self.diffs.len() > 80 {
            self.diffs.remove(0);
        }
        if self.diffs.len() < 12 {
            return;
        }
        let mut s = self.diffs.clone();
        s.sort_by(|a, b| ord(a - b));
        let med = s[s.len() >> 1];
        if (med - 12.0 * self.k).abs() > 8.0 {
            self.k = js_round(med / 12.0);
        }
    }
    pub fn shift(&self) -> f64 {
        self.k
    }
}
