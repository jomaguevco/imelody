//! De la transcripción del piano a algo que una persona puede tocar y leer (analysis/pianoPlayable.ts):
//! fuera fantasmas y repeticiones, acordes rodados juntos, reparto entre manos; reloj por pulsos y
//! tempo escrito.
use serde::{Deserialize, Serialize};

use super::listen::{js_max, js_round};
use super::song_export::{beat_clock, ord, split_ws, BeatClock, TimedBar};

/// [inicio s, fin s, midi, fuerza 0-1, mano (0 izquierda, 1 derecha)].
pub type HandNote = [f64; 5];
type T4 = [f64; 4];

pub const HAND_SPAN: f64 = 14.0;
pub const HAND_MAX_NOTES: f64 = 5.0;
const CHORD_WINDOW: f64 = 0.035;

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayableOptions {
    #[serde(default)]
    pub span: Option<f64>,
    #[serde(default)]
    pub max_notes: Option<f64>,
}

#[derive(Clone, Copy)]
struct Last {
    t: f64,
    lo: f64,
    hi: f64,
}

pub fn playable_piano(notes: &[T4], options: &PlayableOptions) -> Vec<HandNote> {
    let span = options.span.unwrap_or(HAND_SPAN);
    let max_notes = options.max_notes.unwrap_or(HAND_MAX_NOTES);
    let mut clean: Vec<T4> = notes.iter().filter(|n| n[1] - n[0] >= 0.03 && !(n[3] < 0.1 && n[1] - n[0] < 0.08)).copied().collect();
    clean.sort_by(|a, b| ord(a[0] - b[0]).then(ord(a[2] - b[2])));
    let mut last_start: Vec<(f64, f64)> = Vec::new();
    let mut kept: Vec<T4> = Vec::new();
    for n in clean {
        let prev = last_start.iter().find(|(m, _)| *m == n[2]).map(|(_, s)| *s);
        if let Some(p) = prev {
            if n[0] - p < 0.06 {
                continue;
            }
        }
        match last_start.iter_mut().find(|(m, _)| *m == n[2]) {
            Some(e) => e.1 = n[0],
            None => last_start.push((n[2], n[0])),
        }
        kept.push(n);
    }
    let mut groups: Vec<Vec<T4>> = Vec::new();
    for n in kept {
        match groups.last_mut() {
            Some(g) if n[0] - g[0][0] <= CHORD_WINDOW => {
                if !g.iter().any(|x| x[2] == n[2]) {
                    g.push(n);
                }
            }
            _ => groups.push(vec![n]),
        }
    }
    let mut center_l = 48.0;
    let mut center_r = 67.0;
    let mut last_l: Option<Last> = None;
    let mut last_r: Option<Last> = None;
    let mut out: Vec<HandNote> = Vec::new();
    for g in groups {
        let t = g[0][0];
        let mut at: Vec<T4> = g.iter().map(|n| [t, n[1], n[2], n[3]]).collect();
        at.sort_by(|a, b| ord(a[2] - b[2]));
        let midis: Vec<f64> = at.iter().map(|n| n[2]).collect();
        let hand_cost = |list: &[f64], center: f64| -> f64 {
            if list.is_empty() {
                return 0.0;
            }
            let lo = list[0];
            let hi = list[list.len() - 1];
            let mut c = js_max(0.0, hi - lo - span) * 4.0 + js_max(0.0, list.len() as f64 - max_notes) * 6.0;
            c += ((lo + hi) / 2.0 - center).abs() * 0.08;
            c
        };
        let (mut best_k, mut best_cost) = (0usize, f64::INFINITY);
        for k in 0..=midis.len() {
            let left = &midis[..k];
            let right = &midis[k..];
            let mut cost = hand_cost(left, center_l) + hand_cost(right, center_r);
            if !left.is_empty() {
                cost += js_max(0.0, left[left.len() - 1] - 64.0) * 0.25;
            }
            if !right.is_empty() {
                cost += js_max(0.0, 55.0 - right[0]) * 0.25;
            }
            if cost < best_cost {
                best_k = k;
                best_cost = cost;
            }
        }
        let fit = |list: &[T4], hand: u8| -> Vec<T4> {
            // Índices en `list` (las notas de un ataque tienen alturas distintas: la identidad es el índice).
            let mut l: Vec<usize> = (0..list.len()).collect();
            while l.len() as f64 > max_notes || (l.len() > 1 && list[l[l.len() - 1]][2] - list[l[0]][2] > span) {
                let inner: Vec<usize> = if l.len() >= 2 { l[1..l.len() - 1].to_vec() } else { vec![] };
                let dup = |x: usize| l.iter().any(|&y| y != x && (list[y][2] - list[x][2]) % 12.0 == 0.0);
                let victim = inner
                    .iter()
                    .copied()
                    .find(|&x| dup(x))
                    .or_else(|| inner.get(inner.len() / 2).copied())
                    .or_else(|| if hand == 1 { l.first().copied() } else { l.last().copied() });
                match victim {
                    Some(v) => l.retain(|&x| x != v),
                    None => break,
                }
            }
            l.iter().map(|&i| list[i]).collect()
        };
        let mut left = fit(&at[..best_k], 0);
        let mut right = fit(&at[best_k..], 1);
        let reach = |list: &[T4], last: Option<Last>| match last {
            None => true,
            Some(last) => list.is_empty() || t - last.t >= 0.08 || (list[0][2] >= last.lo - 12.0 && list[list.len() - 1][2] <= last.hi + 12.0),
        };
        if !reach(&left, last_l) {
            left = vec![];
        }
        if !reach(&right, last_r) {
            right = vec![];
        }
        for n in &left {
            out.push([n[0], n[1], n[2], n[3], 0.0]);
        }
        for n in &right {
            out.push([n[0], n[1], n[2], n[3], 1.0]);
        }
        if !left.is_empty() {
            let (lo, hi) = (left[0][2], left[left.len() - 1][2]);
            center_l = center_l * 0.6 + ((lo + hi) / 2.0) * 0.4;
            last_l = Some(Last { t, lo, hi });
        }
        if !right.is_empty() {
            let (lo, hi) = (right[0][2], right[right.len() - 1][2]);
            center_r = center_r * 0.6 + ((lo + hi) / 2.0) * 0.4;
            last_r = Some(Last { t, lo, hi });
        }
    }
    out
}

/// Reloj de `pulseClock`: por pulsos detectados o, si no casan, por compases.
#[derive(Clone, Debug)]
pub enum PulseClock {
    Bars(BeatClock),
    Pulses { by_bar: BeatClock, list: Vec<f64>, factor: f64 },
}

impl PulseClock {
    pub fn at(&self, t: f64) -> f64 {
        match self {
            PulseClock::Bars(c) => c.at(t),
            PulseClock::Pulses { by_bar, list, factor } => {
                if t < list[0] || t >= list[list.len() - 1] {
                    return by_bar.at(t);
                }
                let (mut lo, mut hi) = (0usize, list.len() - 1);
                while lo + 1 < hi {
                    let mid = (lo + hi) >> 1;
                    if list[mid] <= t {
                        lo = mid;
                    } else {
                        hi = mid;
                    }
                }
                (lo as f64 + (t - list[lo]) / js_max(1e-3, list[lo + 1] - list[lo])) / factor
            }
        }
    }
}

pub fn pulse_clock(bars: &[TimedBar], beats: Option<&[f64]>, beats_per_bar: f64, factor: f64) -> PulseClock {
    let by_bar = beat_clock(bars, beats_per_bar);
    let Some(beats) = beats else { return PulseClock::Bars(by_bar) };
    if beats.len() < 8 || bars.is_empty() {
        return PulseClock::Bars(by_bar);
    }
    let Some(i0) = beats.iter().position(|b| (b - bars[0].start).abs() < 0.06) else { return PulseClock::Bars(by_bar) };
    let list = beats[i0..].to_vec();
    let per = beats_per_bar * factor;
    let check = bars.iter().take(8).enumerate().all(|(k, b)| {
        let idx = k as f64 * per;
        // list[k * per] de JS: fuera de rango o índice no entero = undefined.
        if idx.fract() != 0.0 || idx < 0.0 || idx as usize >= list.len() {
            return true;
        }
        (list[idx as usize] - b.start).abs() < 0.08
    });
    if !check {
        return PulseClock::Bars(by_bar);
    }
    PulseClock::Pulses { by_bar, list, factor }
}

#[derive(Clone, Debug, Serialize)]
pub struct WrittenBars {
    pub bars: Vec<TimedBar>,
    pub bpm: Option<f64>,
    pub factor: f64,
}

pub fn written_bars(bars: &[TimedBar], bpm: Option<f64>) -> WrittenBars {
    let Some(b) = bpm.filter(|b| *b != 0.0 && !b.is_nan()) else { return WrittenBars { bars: bars.to_vec(), bpm, factor: 1.0 } };
    if bars.len() < 2 {
        return WrittenBars { bars: bars.to_vec(), bpm, factor: 1.0 };
    }
    if b >= 150.0 {
        let mut out = Vec::new();
        let mut i = 0;
        while i < bars.len() {
            let a = &bars[i];
            let nb = bars.get(i + 1);
            let first = split_ws(&a.bar).first().copied().unwrap_or("").to_string();
            let second = match nb {
                Some(nb) => split_ws(&nb.bar).first().map_or(first.clone(), |s| s.to_string()),
                None => first.clone(),
            };
            out.push(TimedBar {
                start: a.start,
                end: nb.map_or(a.end + (a.end - a.start), |nb| nb.end),
                bar: if !second.is_empty() && second != first { format!("{first} {second}") } else { first },
            });
            i += 2;
        }
        return WrittenBars { bars: out, bpm: Some(js_round(b / 2.0)), factor: 2.0 };
    }
    if b < 58.0 {
        let mut out = Vec::new();
        for x in bars {
            let syms = split_ws(&x.bar);
            let mid = (x.start + x.end) / 2.0;
            out.push(TimedBar { start: x.start, end: mid, bar: syms.first().copied().unwrap_or("").into() });
            out.push(TimedBar { start: mid, end: x.end, bar: syms.get(1).or(syms.first()).copied().unwrap_or("").into() });
        }
        return WrittenBars { bars: out, bpm: Some(js_round(b * 2.0)), factor: 0.5 };
    }
    WrittenBars { bars: bars.to_vec(), bpm, factor: 1.0 }
}
