//! Tocar una partitura como la tocaría una persona (score/perform.ts): matices, reguladores, acentos, pedal,
//! rit., calderones, arpegiado leve de acordes y una pequeña variación humana con semilla.
use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

use super::musicxml::{js_max, js_min, js_num_str, js_round, Score, ScoreMark, ScoreMeasure};
use crate::melody::random::to_uint32;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PerformedNote {
    pub midi: f64,
    /// Segundos desde el principio.
    pub start: f64,
    pub duration: f64,
    /// Fuerza 0-1.
    pub velocity: f64,
    pub part: usize,
    pub staff: f64,
}

/// Opciones de `performScore` sin `secAt` (que va aparte, como función).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct PerformOptions {
    /// Partes que suenan (None: todas).
    #[serde(default)]
    pub parts: Option<Vec<f64>>,
    /// "score" | "auto" | "off" (por defecto "score").
    #[serde(default)]
    pub pedal: Option<String>,
    /// 0 = máquina, 1 = humano.
    #[serde(default)]
    pub humanize: Option<f64>,
}

/// Generador xorshift con semilla (`seed >>> 0 || 1`).
fn rng(seed: f64) -> impl FnMut() -> f64 {
    let mut s = to_uint32(seed);
    if s == 0 {
        s = 1;
    }
    move || {
        s ^= s << 13;
        s ^= s >> 17;
        s ^= s << 5;
        (s as f64 / 4294967296.0) * 2.0 - 1.0
    }
}

fn by_start(a: &ScoreMark, b: &ScoreMark) -> Ordering {
    (a.start - b.start).partial_cmp(&0.0).unwrap_or(Ordering::Equal)
}

fn all_marks(score: &Score) -> Vec<ScoreMark> {
    let mut v: Vec<ScoreMark> = score.parts.iter().flat_map(|p| p.marks.clone().unwrap_or_default()).collect();
    v.sort_by(by_start);
    v
}

/// Cuánto se estira el tempo en cada negra (1 = como está escrito): rit., calderones y el final.
pub fn expressive_tempo(score: &Score) -> impl Fn(f64) -> f64 {
    let mut segs: Vec<(f64, f64, f64, f64)> = Vec::new();
    let marks = all_marks(score);
    for (i, m) in marks.iter().enumerate() {
        if m.kind != "rit" {
            continue;
        }
        let end = marks[i + 1..].iter().find(|x| x.kind == "a-tempo" || x.kind == "accel" || x.kind == "rit");
        let to = js_min(end.map_or(f64::INFINITY, |e| e.start), m.start + 8.0);
        if to > m.start {
            segs.push((m.start, to, 1.0, 0.72));
        }
    }
    for p in &score.parts {
        for n in &p.notes {
            if n.fermata == Some(true) && n.duration > 0.0 {
                segs.push((n.start, n.start + n.duration, 0.55, 0.55));
            }
        }
    }
    if let Some(last) = score.measures.last() {
        let end = last.start + last.length;
        segs.push((js_max(0.0, end - 2.5), end, 1.0, 0.7));
    }
    move |b: f64| {
        let mut f = 1.0;
        for &(from, to, f0, f1) in &segs {
            if b < from || b >= to {
                continue;
            }
            let k = (b - from) / (to - from);
            f = js_min(f, f0 + (f1 - f0) * k);
        }
        f
    }
}

fn falsy_staff(s: Option<f64>) -> bool {
    s.is_none_or(|v| v == 0.0 || v.is_nan())
}

fn is_level(m: &ScoreMark) -> bool {
    m.kind == "dynamic" && m.sudden != Some(true) && m.value.is_some()
}

/// Nivel del matiz (0-1) en cada negra de un pentagrama, con los reguladores como rampas.
fn dynamic_curve(marks: &[ScoreMark], staff: f64) -> impl Fn(f64) -> f64 {
    let mine: Vec<ScoreMark> = marks
        .iter()
        .filter(|m| falsy_staff(m.staff) || m.staff == Some(staff) || marks.iter().all(|x| falsy_staff(x.staff) || x.staff == m.staff))
        .cloned()
        .collect();
    let levels: Vec<ScoreMark> = mine.iter().filter(|m| is_level(m)).cloned().collect();
    let lv: Vec<ScoreMark> = if !levels.is_empty() { levels } else { marks.iter().filter(|m| is_level(m)).cloned().collect() };
    let base = |lv: &[ScoreMark], b: f64| {
        let mut v = 0.55;
        for m in lv {
            if m.start > b + 1e-6 {
                break;
            }
            v = m.value.unwrap();
        }
        v
    };
    let mut ramps: Vec<(f64, f64, f64)> = Vec::new();
    let w: &[ScoreMark] = if !mine.is_empty() { &mine } else { marks };
    for (i, m) in w.iter().enumerate() {
        if m.kind != "cresc" && m.kind != "dim" {
            continue;
        }
        let stop = w[i + 1..].iter().find(|x| x.kind == "wedge-stop" || x.kind == "cresc" || x.kind == "dim" || x.kind == "dynamic");
        let to = js_min(stop.map_or(m.start + 4.0, |s| s.start), m.start + 16.0);
        let next = lv.iter().find(|x| x.start >= to - 0.01 && x.start <= to + 2.0);
        let from = base(&lv, m.start);
        let target = match next {
            Some(n) => n.value.unwrap(),
            None => js_max(0.15, js_min(1.0, from + if m.kind == "cresc" { 0.16 } else { -0.16 })),
        };
        if to > m.start {
            ramps.push((m.start, to, target - from));
        }
    }
    move |b: f64| {
        let mut v = base(&lv, b);
        for &(from, to, delta) in &ramps {
            if b <= from {
                continue;
            }
            if b >= to {
                if !lv.iter().any(|x| x.start > from + 0.01 && x.start <= b + 1e-6) {
                    v += delta;
                }
                continue;
            }
            v += (delta * (b - from)) / (to - from);
        }
        js_max(0.08, js_min(1.0, v))
    }
}

fn measure_at(measures: &[ScoreMeasure], t: f64) -> Option<&ScoreMeasure> {
    measures.iter().find(|x| x.start <= t + 1e-6 && x.start + x.length > t + 1e-6)
}

struct N {
    midi: f64,
    start: f64,
    end: f64,
    staff: f64,
    staccato: bool,
    accent: bool,
    tenuto: bool,
}

/// Clave de Map de JS para un número (SameValueZero: -0 = 0, NaN = NaN).
fn map_key(x: f64) -> u64 {
    if x.is_nan() {
        f64::NAN.to_bits()
    } else if x == 0.0 {
        0
    } else {
        x.to_bits()
    }
}

pub fn perform_score(score: &Score, opts: &PerformOptions, sec_at: &dyn Fn(f64) -> f64) -> Vec<PerformedNote> {
    let human = opts.humanize.unwrap_or(1.0);
    let mut rand = rng(score.parts.iter().fold(7.0, |a, p| a + p.notes.len() as f64) * 2654435761.0);
    let mut out: Vec<PerformedNote> = Vec::new();
    let marks_all = all_marks(score);

    for (pi, p) in score.parts.iter().enumerate() {
        if let Some(ps) = &opts.parts {
            if !ps.contains(&(pi as f64)) {
                continue;
            }
        }
        let mut marks = p.marks.clone().unwrap_or_default();
        marks.sort_by(by_start);
        let curve_marks: &[ScoreMark] = if !marks.is_empty() { &marks } else { &marks_all };
        let mut curves: Vec<(u64, Box<dyn Fn(f64) -> f64>)> = Vec::new();
        let sudden: Vec<&ScoreMark> = marks.iter().filter(|m| m.kind == "dynamic" && m.sudden == Some(true)).collect();

        /* --- Notas que suenan (las ligadas unidas a la que continúan) --- */
        let mut notes: Vec<N> = Vec::new();
        let mut open: Vec<(String, usize)> = Vec::new();
        let mut sorted: Vec<&super::musicxml::ScoreNote> = p.notes.iter().collect();
        sorted.sort_by(|a, b| (a.start - b.start).partial_cmp(&0.0).unwrap_or(Ordering::Equal));
        for n in sorted {
            if n.grace {
                continue;
            }
            let k = format!("{}|{}", js_num_str(n.midi), js_num_str(n.staff));
            let prev = open.iter().find(|e| e.0 == k).map(|e| e.1);
            if let (true, Some(pv)) = (n.tie_stop, prev) {
                if (notes[pv].end - n.start).abs() < 0.02 {
                    notes[pv].end = n.start + n.duration;
                    continue;
                }
            }
            notes.push(N {
                midi: n.midi,
                start: n.start,
                end: n.start + js_max(0.05, n.duration),
                staff: n.staff,
                staccato: n.staccato == Some(true),
                accent: n.accent == Some(true),
                tenuto: n.tenuto == Some(true),
            });
            let idx = notes.len() - 1;
            match open.iter_mut().find(|e| e.0 == k) {
                Some(e) => e.1 = idx,
                None => open.push((k, idx)),
            }
        }
        if notes.is_empty() {
            continue;
        }

        /* --- Grupos de notas que empiezan a la vez --- */
        let mut groups: Vec<(u64, Vec<usize>)> = Vec::new();
        for (i, n) in notes.iter().enumerate() {
            let key = map_key(js_round(n.start * 96.0));
            match groups.iter_mut().find(|g| g.0 == key) {
                Some(g) => g.1.push(i),
                None => groups.push((key, vec![i])),
            }
        }
        let lname = p.name.to_ascii_lowercase();
        let is_piano = p.staves >= 2.0 || ["piano", "pno", "klavier", "keyboard", "clave"].iter().any(|w| lname.contains(w));

        /* --- Pedal --- */
        let pedal_marks: Vec<&ScoreMark> = marks.iter().filter(|m| m.kind.starts_with("pedal")).collect();
        let mode = opts.pedal.clone().unwrap_or_else(|| "score".into());
        let mut changes: Vec<f64> = Vec::new();
        let mut ups: Vec<f64> = Vec::new();
        if mode != "off" {
            if mode == "score" && pedal_marks.len() >= 2 {
                for m in &pedal_marks {
                    if m.kind == "pedal-up" {
                        ups.push(m.start);
                    } else {
                        changes.push(m.start);
                    }
                }
            } else if is_piano {
                let mut last_bass = -1.0;
                for m in &score.measures {
                    changes.push(m.start);
                }
                let mut lows: Vec<(f64, f64, bool)> = groups
                    .iter()
                    .map(|(_, g)| (notes[g[0]].start, g.iter().map(|&i| notes[i].midi).fold(f64::INFINITY, js_min), g.iter().any(|&i| notes[i].staff >= 2.0 || notes[i].midi < 55.0)))
                    .collect();
                lows.sort_by(|a, b| (a.0 - b.0).partial_cmp(&0.0).unwrap_or(Ordering::Equal));
                for (t, low, lh) in lows {
                    if !lh {
                        continue;
                    }
                    let m = measure_at(&score.measures, t);
                    let beat_len = m.map_or(1.0, |m| 4.0 / m.beat_type);
                    let on_beat = m.is_none_or(|m| (((t - m.start) / beat_len) % 1.0).abs() < 0.01);
                    if on_beat && low % 12.0 != last_bass {
                        changes.push(t);
                    }
                    last_bass = low % 12.0;
                }
            }
        }
        let num_cmp = |a: &f64, b: &f64| (a - b).partial_cmp(&0.0).unwrap_or(Ordering::Equal);
        changes.sort_by(num_cmp);
        ups.sort_by(num_cmp);
        let score_pedal = mode == "score" && pedal_marks.len() >= 2;
        let pedal_hold = |b: f64| -> Option<f64> {
            if changes.is_empty() {
                return None;
            }
            let (mut lo, mut hi, mut idx) = (0i64, changes.len() as i64 - 1, -1i64);
            while lo <= hi {
                let mid = (lo + hi) >> 1;
                if changes[mid as usize] <= b + 1e-6 {
                    idx = mid;
                    lo = mid + 1;
                } else {
                    hi = mid - 1;
                }
            }
            if idx < 0 {
                return None;
            }
            let down = changes[idx as usize];
            if ups.iter().any(|&u| u > down && u <= b) {
                return None;
            }
            let next_change = changes.get(idx as usize + 1).copied().unwrap_or(f64::INFINITY);
            let next_up = ups.iter().find(|&&u| u > b).copied().unwrap_or(f64::INFINITY);
            let m = measure_at(&score.measures, down);
            let cap = down + m.map_or(4.0, |m| m.length) * if score_pedal { 2.0 } else { 1.0 };
            let until = js_min(js_min(next_change, next_up), cap);
            if until > b {
                Some(until)
            } else {
                None
            }
        };

        /* --- Cada nota --- */
        for (_, g) in groups.iter_mut() {
            g.sort_by(|&a, &b| (notes[a].midi - notes[b].midi).partial_cmp(&0.0).unwrap_or(Ordering::Equal));
            let t = notes[g[0]].start;
            let m = measure_at(&score.measures, t);
            let beat_len = m.map_or(1.0, |m| 4.0 / m.beat_type);
            let pos_in_bar = m.map_or(0.0, |m| (t - m.start) / beat_len);
            let downbeat = pos_in_bar.abs() < 0.01;
            let strong = !downbeat && m.is_some_and(|m| m.beats >= 4.0 && (pos_in_bar - m.beats / 2.0).abs() < 0.01);
            let rh: Vec<usize> = g.iter().copied().filter(|&i| notes[i].staff == 1.0 || !is_piano).collect();
            let top = rh.last().copied();
            let low_lh = g.iter().copied().find(|&i| notes[i].staff >= 2.0);
            let spread = if g.len() >= 4 {
                0.012
            } else if g.len() == 3 {
                0.006
            } else {
                0.0
            };
            for (i, &ni) in g.iter().enumerate() {
                let n = &notes[ni];
                let ck = map_key(n.staff);
                let ci = match curves.iter().position(|c| c.0 == ck) {
                    Some(ci) => ci,
                    None => {
                        curves.push((ck, Box::new(dynamic_curve(curve_marks, n.staff))));
                        curves.len() - 1
                    }
                };
                let mut v = (curves[ci].1)(n.start);
                if downbeat {
                    v += 0.035;
                } else if strong {
                    v += 0.015;
                }
                if n.accent {
                    v += 0.1;
                }
                if let Some(sv) = sudden.iter().find(|s| (s.start - n.start).abs() < 0.02).and_then(|s| s.value) {
                    v = js_max(v, sv);
                }
                let is_top = top == Some(ni);
                if is_piano {
                    if is_top && g.len() > 1 {
                        v += 0.07;
                    } else if is_top {
                        v += 0.04;
                    } else if n.staff == 1.0 {
                        v -= 0.05;
                    } else if low_lh == Some(ni) {
                        v -= 0.02;
                    } else {
                        v -= 0.07;
                    }
                }
                v += 0.03 * rand() * human;
                v = 0.5 + (v - 0.5) * 1.3;
                let lead = if is_top && g.len() > 1 { -0.008 } else { 0.0 };
                let jitter = 0.006 * rand();
                let mut s = sec_at(n.start) + ((spread * i as f64 + lead) + jitter) * human;
                let end_beat = n.end;
                let mut e = sec_at(end_beat);
                if n.staccato {
                    e = js_min(e, s + js_max(0.07, (e - s) * 0.42));
                } else if !n.tenuto {
                    e += 0.02;
                }
                let hold = if n.staccato { None } else { pedal_hold(end_beat) };
                if let Some(h) = hold {
                    e = js_max(e, js_min(sec_at(h), s + 8.0));
                }
                s = js_max(0.0, s);
                out.push(PerformedNote { midi: n.midi, start: s, duration: js_max(0.05, e - s), velocity: js_max(0.06, js_min(1.0, v)), part: pi, staff: n.staff });
            }
        }
    }
    out.sort_by(|a, b| {
        let d = a.start - b.start;
        let d = if d != 0.0 && !d.is_nan() { d } else { a.midi - b.midi };
        d.partial_cmp(&0.0).unwrap_or(Ordering::Equal)
    });
    out
}
