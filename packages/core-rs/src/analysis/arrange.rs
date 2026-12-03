//! Arreglos para cualquier instrumento a partir de lo que suena en la canción (analysis/arrange.ts):
//! melodía, bajo, ritmo de acompañamiento, tablatura de acordes y piano.
use serde::{Deserialize, Serialize};

use super::lead_sheet::vocal_line;
use super::listen::{js_max, js_min, js_round};
use super::song_export::{beat_clock, ord, or_num, split_ws, TimedBar};
use crate::tab::tab::{Hint, TabEvent};
use crate::theory::chord::parse_chord_symbol;
use crate::theory::instrument::{chord_highlight, get_string_instrument, suggest_chord_shape};
use crate::theory::note::{chroma, to_midi};

pub type TimedNote4 = [f64; 4];
pub type Line3 = [f64; 3];

pub const MELODY_RANGE: [(&str, [f64; 2]); 7] = [
    ("guitar", [52.0, 79.0]),
    ("bass", [31.0, 55.0]),
    ("ukelele", [60.0, 79.0]),
    ("charango", [64.0, 86.0]),
    ("violin", [55.0, 88.0]),
    ("flute", [62.0, 93.0]),
    ("piano", [60.0, 84.0]),
];

pub const MELODY_SOURCE_LABEL: [(&str, &str); 6] = [
    ("vocals", "la voz"),
    ("violin", "el violín"),
    ("other", "los otros instrumentos (cuerdas, vientos…)"),
    ("guitarLead", "la guitarra solista"),
    ("piano", "lo más agudo del piano"),
    ("guitar", "lo más agudo de la guitarra"),
];

pub fn skyline(notes: &[TimedNote4], min_midi: f64, top: bool) -> Vec<Line3> {
    let mut list: Vec<TimedNote4> = notes.iter().filter(|n| n[2] >= min_midi && n[1] > n[0]).copied().collect();
    list.sort_by(|a, b| ord(a[0] - b[0]));
    let mut groups: Vec<Vec<TimedNote4>> = Vec::new();
    for n in list {
        match groups.last_mut() {
            Some(g) if n[0] - g[0][0] < 0.05 => g.push(n),
            _ => groups.push(vec![n]),
        }
    }
    let mut line: Vec<Line3> = groups
        .iter()
        .map(|g| {
            let mut pick = g[0];
            for &b in &g[1..] {
                let better = if top { b[2] > pick[2] } else { b[2] < pick[2] };
                if better {
                    pick = b;
                }
            }
            [pick[0], pick[1], pick[2]]
        })
        .collect();
    for i in 0..line.len().saturating_sub(1) {
        line[i][1] = js_min(line[i][1], line[i + 1][0]);
    }
    line.retain(|n| n[1] - n[0] > 0.03);
    line
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MelodySources {
    #[serde(default)]
    pub vocals: Option<Vec<TimedNote4>>,
    #[serde(default)]
    pub violin: Option<Vec<TimedNote4>>,
    #[serde(default)]
    pub other: Option<Vec<TimedNote4>>,
    #[serde(default)]
    pub guitar_lead: Option<Vec<TimedNote4>>,
    #[serde(default)]
    pub piano: Option<Vec<TimedNote4>>,
    #[serde(default)]
    pub guitar: Option<Vec<TimedNote4>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PickedMelody {
    pub line: Vec<Line3>,
    pub from: &'static str,
}

pub fn pick_melody(sources: &MelodySources, min_notes: f64) -> Result<Option<PickedMelody>, String> {
    let order: [(&str, &Option<Vec<TimedNote4>>); 6] = [
        ("vocals", &sources.vocals),
        ("violin", &sources.violin),
        ("other", &sources.other),
        ("guitarLead", &sources.guitar_lead),
        ("piano", &sources.piano),
        ("guitar", &sources.guitar),
    ];
    for (id, notes) in order {
        let Some(notes) = notes else { continue };
        if (notes.len() as f64) < min_notes {
            continue;
        }
        let line = if id == "piano" || id == "guitar" { skyline(notes, if id == "piano" { 55.0 } else { 50.0 }, true) } else { vocal_line(notes, None)? };
        if line.len() as f64 >= min_notes {
            return Ok(Some(PickedMelody { line, from: id }));
        }
    }
    Ok(None)
}

/// `fitRange(line, lo, hi)`: cada nota es [inicio, fin, midi, …resto].
pub fn fit_range(line: &[Vec<f64>], lo: f64, hi: f64) -> Vec<Vec<f64>> {
    if line.is_empty() {
        return vec![];
    }
    let mut sorted: Vec<f64> = line.iter().map(|n| n[2]).collect();
    sorted.sort_by(|a, b| ord(a - b));
    let median = sorted[sorted.len() / 2];
    let mid = (lo + hi) / 2.0;
    let shift = js_round((mid - median) / 12.0) * 12.0;
    line.iter()
        .map(|n| {
            let mut m = n[2] + shift;
            while m < lo {
                m += 12.0;
            }
            while m > hi && m - 12.0 >= lo {
                m -= 12.0;
            }
            let mut out = vec![n[0], n[1], m];
            out.extend_from_slice(&n[3..]);
            out
        })
        .collect()
}

fn fit3(line: &[Line3], lo: f64, hi: f64) -> Vec<Line3> {
    let v: Vec<Vec<f64>> = line.iter().map(|n| n.to_vec()).collect();
    fit_range(&v, lo, hi).iter().map(|n| [n[0], n[1], n[2]]).collect()
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct BassSources {
    #[serde(default)]
    pub bass: Option<Vec<TimedNote4>>,
    #[serde(default)]
    pub harmony: Option<Vec<TimedNote4>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BassLineResult {
    pub line: Vec<Line3>,
    pub from: &'static str,
}

pub fn bass_line(bars: &[TimedBar], sources: &BassSources) -> BassLineResult {
    if let Some(b) = &sources.bass {
        if b.len() >= 16 {
            return BassLineResult { line: fit3(&skyline(b, 0.0, false), 28.0, 55.0), from: "bajo" };
        }
    }
    let low: Vec<TimedNote4> = sources.harmony.as_deref().unwrap_or(&[]).iter().filter(|n| n[2] < 60.0).copied().collect();
    if low.len() >= 16 {
        return BassLineResult { line: fit3(&skyline(&low, 0.0, false), 28.0, 55.0), from: "armonía" };
    }
    let mut line = Vec::new();
    for b in bars {
        let syms = split_ws(&b.bar);
        for (k, s) in syms.iter().enumerate() {
            let Some(c) = parse_chord_symbol(s) else { continue };
            let each = (b.end - b.start) / syms.len() as f64;
            line.push([b.start + k as f64 * each, b.start + (k + 1) as f64 * each, (28 + (chroma(&c.root) - 4 + 12) % 12) as f64]);
        }
    }
    BassLineResult { line, from: "acordes" }
}

pub fn accompaniment_rhythm(bars: &[TimedBar], harmony: &[TimedNote4], beats_per_bar: f64) -> Vec<Vec<f64>> {
    let clock = beat_clock(bars, beats_per_bar);
    let mut per: Vec<Vec<f64>> = vec![Vec::new(); bars.len()];
    for n in harmony {
        let b = js_round(clock.at(n[0]) * 2.0) / 2.0;
        let bar = (b / beats_per_bar + 1e-6).floor();
        if bar >= 0.0 && bar < bars.len() as f64 {
            let v = b - bar * beats_per_bar;
            let s = &mut per[bar as usize];
            if !s.contains(&v) {
                s.push(v);
            }
        }
    }
    let mut last: Vec<f64> = (0..(beats_per_bar.max(0.0).floor() as usize)).map(|i| i as f64).collect();
    per.into_iter()
        .map(|s| {
            let mut list: Vec<f64> = s.into_iter().filter(|&x| x >= 0.0 && x < beats_per_bar).collect();
            list.sort_by(|a, b| ord(a - b));
            if !list.is_empty() {
                last = list;
            }
            last.clone()
        })
        .collect()
}

fn chord_at(bar: &TimedBar, beat: f64, beats_per_bar: f64) -> Option<String> {
    let syms = split_ws(&bar.bar);
    if syms.is_empty() {
        return None;
    }
    Some(if syms.len() > 1 && beat >= beats_per_bar / 2.0 { syms[1] } else { syms[0] }.to_string())
}

struct ShapeNotes {
    midis: Vec<f64>,
    hint: Option<Vec<Hint>>,
}

/// `arr.slice(-k)`.
fn tail<T: Clone>(v: &[T], k: usize) -> Vec<T> {
    v[v.len().saturating_sub(k)..].to_vec()
}

pub fn chord_accompaniment(target: &str, bars: &[TimedBar], rhythm: &[Vec<f64>], strings: f64, beats_per_bar: f64) -> Vec<TabEvent> {
    let Some(inst) = get_string_instrument(target) else { return vec![] };
    let mut cache: Vec<(String, Option<std::rc::Rc<ShapeNotes>>)> = Vec::new();
    let mut shape_of = |sym: &str| -> Option<std::rc::Rc<ShapeNotes>> {
        if let Some((_, v)) = cache.iter().find(|(s, _)| s == sym) {
            return v.clone();
        }
        let c = parse_chord_symbol(sym);
        let shape = c.as_ref().and_then(|c| suggest_chord_shape(&inst, Some(chroma(&c.root)), &c.kind, &chord_highlight(c)));
        let v = shape.map(|shape| {
            let played: Vec<Hint> = shape
                .frets
                .iter()
                .enumerate()
                .filter_map(|(i, f)| f.map(|f| Hint { string: i as f64, midi: (to_midi(&inst.strings[i]) + f) as f64 }))
                .collect();
            std::rc::Rc::new(ShapeNotes { midis: played.iter().map(|p| p.midi).collect(), hint: if inst.strings.len() as f64 == strings { Some(played) } else { None } })
        });
        cache.push((sym.to_string(), v.clone()));
        v
    };
    let mut out = Vec::new();
    for (i, bar) in bars.iter().enumerate() {
        let empty = vec![];
        let hits = rhythm.get(i).unwrap_or(&empty);
        let arpeggio = hits.len() as f64 >= js_max(5.0, beats_per_bar + 1.0);
        let mut step = 0usize;
        let mut last_sym = String::new();
        for (k, &pos) in hits.iter().enumerate() {
            let sym = chord_at(bar, pos, beats_per_bar);
            let s = match &sym {
                Some(x) => shape_of(x),
                None => None,
            };
            let Some(s) = s.filter(|s| !s.midis.is_empty()) else { continue };
            let sym = sym.unwrap();
            let next = hits.get(k + 1).copied().unwrap_or(beats_per_bar);
            let start = i as f64 * beats_per_bar + pos;
            let duration = js_max(0.25, next - pos);
            if arpeggio {
                if sym != last_sym {
                    step = 0;
                }
                last_sym = sym;
                let n = s.midis.len() as i64;
                let top = [1.max(n - 3), 1.max(n - 2), n - 1, 1.max(n - 2)];
                let idx = if step == 0 { 0 } else { top[(step - 1) % top.len()] } as usize;
                step += 1;
                out.push(TabEvent {
                    start,
                    duration,
                    midis: vec![s.midis.get(idx).copied().unwrap_or(f64::NAN)],
                    hint: s.hint.as_ref().map(|h| h.get(idx).copied().into_iter().collect()),
                    exact: None,
                });
                continue;
            }
            let up = pos % 1.0 != 0.0;
            let keep = if up { 2.max((s.midis.len() as f64 / 2.0).ceil() as usize) } else { s.midis.len() };
            out.push(TabEvent { start, duration, midis: tail(&s.midis, keep), hint: s.hint.as_ref().map(|h| tail(h, keep)), exact: None });
        }
    }
    out
}

pub fn beat_to_seconds(bars: &[TimedBar], beats_per_bar: f64, beat: f64) -> f64 {
    if bars.is_empty() {
        return beat / 2.0;
    }
    let i = js_max(0.0, js_min(bars.len() as f64 - 1.0, (beat / beats_per_bar).floor()));
    let b = &bars[i as usize];
    b.start + ((beat - i * beats_per_bar) / beats_per_bar) * (b.end - b.start)
}

pub fn piano_arrangement(bars: &[TimedBar], melody: Option<&[Line3]>, rhythm: &[Vec<f64>], beats_per_bar: f64) -> Vec<TimedNote4> {
    let sec = |beat: f64| beat_to_seconds(bars, beats_per_bar, beat);
    let mut out: Vec<TimedNote4> = melody.map_or(vec![], |m| fit3(m, 60.0, 84.0)).iter().map(|n| [n[0], n[1], n[2], 0.8]).collect();
    for (i, bar) in bars.iter().enumerate() {
        let default = vec![0.0];
        let hits = rhythm.get(i).unwrap_or(&default);
        for (k, &pos) in hits.iter().enumerate() {
            let Some(c) = chord_at(bar, pos, beats_per_bar).and_then(|s| parse_chord_symbol(&s)) else { continue };
            let root = (36 + chroma(&c.root)) as f64;
            let s = sec(i as f64 * beats_per_bar + pos);
            let e = sec(i as f64 * beats_per_bar + hits.get(k + 1).copied().unwrap_or(beats_per_bar));
            out.push([s, e, root, 0.6]);
            out.push([s, e, root + 7.0, 0.5]);
        }
    }
    out.sort_by(|a, b| ord(or_num(a[0] - b[0], a[2] - b[2])));
    out
}
