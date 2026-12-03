//! La batería de una canción grabada, pieza a pieza (analysis/drumParts.ts): detectores por banda,
//! compases cuadrados a semicorcheas y los ritmos que se repiten.
use serde::{Deserialize, Serialize};

use super::listen::{js_max, js_min, js_round};
use super::song_export::{ord, TimedBar};
use crate::score::musicxml::js_num_str;
use crate::song::drums::{DrumHits, DrumPattern, DRUM_VOICES};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DrumStroke {
    pub time: f64,
    pub voice: String,
    pub level: f64,
}

const BLOCK_S: f64 = 0.005;

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Lp,
    Hp,
    Bp,
}

struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a0: f64,
    a1: f64,
    a2: f64,
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

impl Biquad {
    fn new(kind: Kind, f: f64, rate: f64, q: f64) -> Self {
        let w = (2.0 * std::f64::consts::PI * f) / rate;
        let alpha = w.sin() / (2.0 * q);
        let cos = w.cos();
        let (b0, b1, b2) = match kind {
            Kind::Lp => ((1.0 - cos) / 2.0, 1.0 - cos, (1.0 - cos) / 2.0),
            Kind::Hp => ((1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0),
            Kind::Bp => (alpha, 0.0, -alpha),
        };
        Biquad { b0, b1, b2, a0: 1.0 + alpha, a1: -2.0 * cos, a2: 1.0 - alpha, x1: 0.0, x2: 0.0, y1: 0.0, y2: 0.0 }
    }
    fn step(&mut self, x: f64) -> f64 {
        let y = (self.b0 * x + self.b1 * self.x1 + self.b2 * self.x2 - self.a1 * self.y1 - self.a2 * self.y2) / self.a0;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

/// Envolventes de energía [bombo, cuerpo, chasquido, aire] cada 5 ms (Float32Array en TS).
fn band_envelopes(signal: &[f32], rate: f64) -> [Vec<f32>; 4] {
    let block = js_max(1.0, js_round(BLOCK_S * rate)) as usize;
    let n = signal.len() / block;
    let mut chains: [Vec<Biquad>; 4] = [
        vec![Biquad::new(Kind::Lp, 100.0, rate, 0.707), Biquad::new(Kind::Lp, 100.0, rate, 0.707)],
        vec![Biquad::new(Kind::Bp, 200.0, rate, 1.2)],
        vec![Biquad::new(Kind::Bp, 1500.0, rate, 1.0)],
        vec![Biquad::new(Kind::Hp, 8000.0, rate, 0.707), Biquad::new(Kind::Hp, 8000.0, rate, 0.707)],
    ];
    let mut out: [Vec<f32>; 4] = [vec![0.0; n], vec![0.0; n], vec![0.0; n], vec![0.0; n]];
    for (chain, env) in chains.iter_mut().zip(out.iter_mut()) {
        for (b, slot) in env.iter_mut().enumerate() {
            let mut e = 0.0f64;
            for &s in &signal[b * block..(b + 1) * block] {
                let mut v = s as f64;
                for f in chain.iter_mut() {
                    v = f.step(v);
                }
                e += v * v;
            }
            *slot = (e / block as f64) as f32;
        }
    }
    out
}

fn band_onsets(env: &[f32], loud: f64, rise_db: f64, floor_rel: f64, refractory: f64) -> Vec<usize> {
    let mut out = Vec::new();
    let mut last = f64::NEG_INFINITY;
    let hist = 8usize;
    let mut i = hist;
    while i + 3 < env.len() {
        let peak = js_max(js_max(env[i] as f64, env[i + 1] as f64), env[i + 2] as f64);
        if peak < loud * floor_rel {
            i += 1;
            continue;
        }
        let mut before = 0.0f64;
        for &x in &env[i - hist..i] {
            before += x as f64;
        }
        before /= hist as f64;
        if 10.0 * ((peak + 1e-12) / (before + 1e-12)).log10() >= rise_db && (i as f64 - last) * BLOCK_S >= refractory {
            out.push(i);
            last = i as f64;
        }
        i += 1;
    }
    out
}

pub fn transcribe_drums(signal: &[f32], sample_rate: f64) -> Vec<DrumStroke> {
    let env = band_envelopes(signal, sample_rate);
    let loud_of = |e: &[f32]| -> f64 {
        let mut s = e.to_vec();
        s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let v = s.get((e.len() as f64 * 0.995).floor() as usize).map_or(0.0, |&x| x as f64);
        if v == 0.0 || v.is_nan() {
            1e-12
        } else {
            v
        }
    };
    let loud: [f64; 4] = [loud_of(&env[0]), loud_of(&env[1]), loud_of(&env[2]), loud_of(&env[3])];
    let peak = |band: usize, i: usize, from: usize, len: usize| -> f64 {
        let mut m = 0.0f64;
        let e = &env[band];
        let mut j = i + from;
        while j < e.len().min(i + from + len) {
            m = js_max(m, e[j] as f64);
            j += 1;
        }
        m / loud[band]
    };
    let t = |i: usize| i as f64 * BLOCK_S;
    let mut strokes: Vec<DrumStroke> = Vec::new();
    let kicks = band_onsets(&env[0], loud[0], 8.0, 0.1, 0.09);
    for &i in &kicks {
        strokes.push(DrumStroke { time: t(i), voice: "kick".into(), level: js_min(1.0, peak(0, i, 0, 4).sqrt()) });
    }
    let mut candidates = band_onsets(&env[1], loud[1], 7.0, 0.08, 0.06);
    candidates.extend(band_onsets(&env[2], loud[2], 6.0, 0.05, 0.05));
    candidates.extend(band_onsets(&env[3], loud[3], 6.0, 0.05, 0.05));
    candidates.sort();
    let mut last = f64::NEG_INFINITY;
    for &i in &candidates {
        if (i as f64) - last < 8.0 {
            continue;
        }
        last = i as f64;
        let body = peak(1, i, 0, 4);
        let crack = peak(2, i, 0, 4);
        let air = peak(3, i, 0, 4);
        let with_kick = kicks.iter().any(|&k| (k as f64 - i as f64).abs() <= 4.0);
        if with_kick && crack < 0.15 && air < 0.15 {
            continue;
        }
        let bright = js_max(crack, air);
        if body >= 0.3 && crack >= 0.2 && body >= crack * 0.45 {
            strokes.push(DrumStroke { time: t(i), voice: "snare".into(), level: js_min(1.0, js_max(body, crack).sqrt()) });
        } else if body >= 0.35 && bright < 0.12 && !with_kick {
            strokes.push(DrumStroke { time: t(i), voice: "tom".into(), level: js_min(1.0, body.sqrt()) });
        } else if bright >= 0.08 {
            let band = if air >= crack { 3 } else { 2 };
            let tail = peak(band, i, 20, 4);
            let voice = if tail >= peak(band, i, 0, 4) * 0.35 { "openhat" } else { "hihat" };
            strokes.push(DrumStroke { time: t(i), voice: voice.into(), level: js_min(1.0, bright.sqrt()) });
        }
    }
    strokes.sort_by(|a, b| ord(a.time - b.time));
    strokes
}

pub fn drum_bars(strokes: &[DrumStroke], bars: &[TimedBar], beats_per_bar: f64) -> Vec<DrumPattern> {
    let steps = beats_per_bar * 4.0;
    let half_step = |i: usize| (bars[i].end - bars[i].start) / steps / 2.0;
    let owner = |t: f64| -> i64 {
        for i in 0..bars.len() {
            let lo = bars[i].start - half_step(i);
            let hi = if i + 1 < bars.len() { bars[i + 1].start - half_step(i + 1) } else { bars[i].end - half_step(i) };
            if t >= lo && t < hi {
                return i as i64;
            }
        }
        -1
    };
    let mut by_bar: Vec<Vec<&DrumStroke>> = vec![Vec::new(); bars.len()];
    for s in strokes {
        let i = owner(s.time);
        if i >= 0 {
            by_bar[i as usize].push(s);
        }
    }
    bars.iter()
        .enumerate()
        .map(|(bi, bar)| {
            let len = bar.end - bar.start;
            let mut hits = DrumHits::default();
            for s in &by_bar[bi] {
                let pos = js_min(steps - 1.0, js_max(0.0, js_round(((s.time - bar.start) / len) * steps)));
                match hits.0.iter_mut().find(|(v, _)| *v == s.voice) {
                    Some((_, Some(list))) => {
                        if !list.contains(&pos) {
                            list.push(pos);
                        }
                    }
                    _ => hits.0.push((s.voice.clone(), Some(vec![pos]))),
                }
            }
            for (_, v) in hits.0.iter_mut() {
                if let Some(v) = v {
                    v.sort_by(|a, b| ord(a - b));
                }
            }
            DrumPattern { steps, hits }
        })
        .collect()
}

fn hits_of<'a>(p: &'a DrumPattern, voice: &str) -> &'a [f64] {
    p.hits.get(voice).map_or(&[], |v| v.as_slice())
}

fn pattern_key(p: &DrumPattern) -> String {
    DRUM_VOICES.iter().map(|v| format!("{}:{}", v.id, hits_of(p, v.id).iter().map(|x| js_num_str(*x)).collect::<Vec<_>>().join(","))).collect::<Vec<_>>().join("|")
}

fn uniq(v: &[f64]) -> Vec<f64> {
    let mut out: Vec<f64> = Vec::new();
    for &x in v {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

fn drum_similarity(a: &DrumPattern, b: &DrumPattern) -> f64 {
    let mut common = 0.0;
    let mut total = 0.0;
    for v in &DRUM_VOICES {
        let x = uniq(hits_of(a, v.id));
        let y = uniq(hits_of(b, v.id));
        for s in &x {
            if y.contains(s) {
                common += 1.0;
            }
        }
        let mut both = x.clone();
        both.extend(y);
        total += uniq(&both).len() as f64;
    }
    if total != 0.0 {
        common / total
    } else {
        1.0
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct DrumGroove {
    pub pattern: DrumPattern,
    pub bars: Vec<usize>,
}

pub fn drum_grooves(patterns: &[DrumPattern], max: f64) -> Vec<DrumGroove> {
    struct Group<'a> {
        rep: &'a DrumPattern,
        bars: Vec<usize>,
        tally: Vec<(String, &'a DrumPattern, usize)>,
    }
    let mut groups: Vec<Group> = Vec::new();
    for (i, p) in patterns.iter().enumerate() {
        let notes: usize = DRUM_VOICES.iter().map(|v| p.hits.get(v.id).map_or(0, |h| h.len())).sum();
        if notes < 2 {
            continue;
        }
        let gi = match groups.iter().position(|x| drum_similarity(x.rep, p) >= 0.6) {
            Some(g) => g,
            None => {
                groups.push(Group { rep: p, bars: vec![], tally: vec![] });
                groups.len() - 1
            }
        };
        let target = &mut groups[gi];
        target.bars.push(i);
        let k = pattern_key(p);
        match target.tally.iter_mut().find(|(x, _, _)| *x == k) {
            Some(e) => e.2 += 1,
            None => target.tally.push((k, p, 1)),
        }
    }
    groups.sort_by(|a, b| b.bars.len().cmp(&a.bars.len()));
    // slice(0, max) de JS: entero truncado; negativo cuenta desde el final.
    let len = groups.len() as f64;
    let rel = if max.is_nan() { 0.0 } else { max.trunc() };
    let take = if rel < 0.0 { js_max(len + rel, 0.0) } else { js_min(rel, len) } as usize;
    groups
        .into_iter()
        .take(take)
        .map(|g| {
            let mut t = g.tally.clone();
            t.sort_by(|a, b| b.2.cmp(&a.2));
            DrumGroove { pattern: t[0].1.clone(), bars: g.bars }
        })
        .collect()
}
