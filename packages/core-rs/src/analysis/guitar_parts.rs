//! Qué hace la guitarra de una canción grabada y su tablatura (analysis/guitarParts.ts): ataques,
//! tramos (rasgueo, arpegio, punteo, silencio), eventos de tablatura por nivel y la separación de
//! acompañamiento y solista.
use serde::{Deserialize, Serialize};

use super::lead_sheet::vocal_line;
use super::listen::{analyze_frame, js_max, js_min, js_round, recommended_frame_size, AnalyzeOptions, ListenInstrument};
use super::song_chords::onset_envelope;
use super::song_export::{ord, TimedBar};
use crate::tab::tab::{Hint, TabEvent};
use crate::theory::chord::{chord_type, parse_chord_symbol};
use crate::theory::instrument::{chord_highlight, get_string_instrument, rank_guitar_shapes, suggest_chord_shape};
use crate::theory::note::{chroma, to_midi};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GuitarHit {
    pub time: f64,
    pub midis: Vec<f64>,
    pub sounding: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spread: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amp: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TabLevel {
    Facil,
    Media,
    Completa,
}

pub const TAB_LEVEL_LABEL: [(&str, &str); 3] = [("facil", "Fácil"), ("media", "Media"), ("completa", "Completa")];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PassageKind {
    Acordes,
    Arpegio,
    Notas,
    Silencio,
}

pub const PASSAGE_LABEL: [(&str, &str); 4] = [
    ("acordes", "Rasgueo (acordes)"),
    ("arpegio", "Arpegio (las notas del acorde, una a una)"),
    ("notas", "Punteo (riff, solo o melodía)"),
    ("silencio", "La guitarra no toca"),
];

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuitarPassage {
    pub kind: PassageKind,
    pub from_bar: usize,
    pub to_bar: usize,
    pub start: f64,
    pub end: f64,
}

const GUITAR_LOW: f64 = 40.0;
const GUITAR_HIGH: f64 = 88.0;

pub fn transcribe_guitar(signal: &[f32], sample_rate: f64, tuning_cents: Option<f64>) -> Result<Vec<GuitarHit>, String> {
    let hop = 0.01;
    let env = onset_envelope(signal, sample_rate, hop);
    let win = 50usize;
    let mut onsets: Vec<f64> = Vec::new();
    let mut last = f64::NEG_INFINITY;
    let mut i = 1usize;
    while i + 1 < env.len() {
        let v = env[i];
        if v < env[i - 1] || v < env[i + 1] {
            i += 1;
            continue;
        }
        let (mut sum, mut n) = (0.0f64, 0.0f64);
        for &x in &env[i.saturating_sub(win)..env.len().min(i + win)] {
            sum += x as f64;
            n += 1.0;
        }
        let mean = sum / n;
        if v as f64 > js_max(0.08, mean * 2.2) && (i as f64 - last) * hop >= 0.07 {
            onsets.push(i as f64 * hop);
            last = i as f64;
        }
        i += 1;
    }
    let size = recommended_frame_size(sample_rate);
    let frame_ending = |t: f64| -> Vec<f64> {
        let end = js_round(t * sample_rate);
        let mut frame = vec![0f64; size];
        let start = end - size as f64;
        let mut i = js_max(0.0, start);
        while i < js_min(end, signal.len() as f64) {
            frame[(i - start) as usize] = signal[i as usize] as f64;
            i += 1.0;
        }
        frame
    };
    let opts = AnalyzeOptions { instrument: Some(ListenInstrument::Electric), tuning_cents, ..AnalyzeOptions::default() };
    let mut hits = Vec::new();
    for &t in &onsets {
        let before = analyze_frame(&frame_ending(t - 0.01), sample_rate, &opts)?;
        let after = analyze_frame(&frame_ending(t + 0.12), sample_rate, &opts)?;
        let strong: Vec<_> = after.notes.iter().filter(|n| n.strength >= 0.25 && n.midi as f64 >= GUITAR_LOW && n.midi as f64 <= GUITAR_HIGH).collect();
        let mut prev: Vec<(i32, f64)> = Vec::new();
        for n in &before.notes {
            match prev.iter_mut().find(|(m, _)| *m == n.midi) {
                Some(e) => e.1 = n.strength,
                None => prev.push((n.midi, n.strength)),
            }
        }
        let prev_of = |m: i32| prev.iter().find(|(x, _)| *x == m).map(|(_, s)| *s);
        let mut candidates: Vec<_> = strong.iter().filter(|n| prev_of(n.midi).is_none_or(|p| n.strength > p * 1.5)).collect();
        candidates.sort_by(|a, b| ord(b.strength - a.strength));
        let mut fresh: Vec<f64> = Vec::new();
        for c in candidates {
            if fresh.iter().all(|m| (m - c.midi as f64).abs() > 2.0) {
                fresh.push(c.midi as f64);
            }
        }
        if fresh.len() <= 1 {
            if let Some(p) = &after.pitch {
                let pm = p.midi as f64;
                if pm >= GUITAR_LOW && pm <= GUITAR_HIGH {
                    fresh = vec![js_round(pm)];
                }
            }
        }
        if !fresh.is_empty() {
            let mut midis: Vec<f64> = Vec::new();
            for m in fresh {
                if !midis.contains(&m) {
                    midis.push(m);
                }
            }
            midis.sort_by(|a, b| ord(a - b));
            hits.push(GuitarHit { time: t, midis, sounding: strong.len() as f64, end: None, spread: None, amp: None });
        }
    }
    Ok(hits)
}

pub fn is_power_chord(h: &GuitarHit) -> bool {
    if h.midis.len() < 2 || h.midis.len() > 3 || h.spread.unwrap_or(0.0) > 0.03 {
        return false;
    }
    let low = h.midis[0];
    let rest: Vec<f64> = h.midis[1..].iter().map(|m| (m - low) % 12.0).collect();
    rest.contains(&7.0) && rest.iter().all(|&i| i == 7.0 || i == 0.0 || i == 5.0)
}

fn bar_tones(bar: &str) -> Vec<f64> {
    let mut out: Vec<f64> = Vec::new();
    for sym in bar.split(' ') {
        let Some(c) = parse_chord_symbol(sym) else { continue };
        for n in &c.notes {
            let pc = chroma(n) as f64;
            if !out.contains(&pc) {
                out.push(pc);
            }
        }
    }
    out
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuitarPassages {
    pub bar_kinds: Vec<PassageKind>,
    pub passages: Vec<GuitarPassage>,
}

pub fn guitar_passages(hits: &[GuitarHit], bars: &[TimedBar], exact_notes: bool) -> GuitarPassages {
    let is_strum = |h: &GuitarHit| {
        if exact_notes {
            (h.midis.len() >= 4 && h.spread.unwrap_or(0.0) <= 0.05) || is_power_chord(h)
        } else {
            h.midis.len() >= 3 || h.sounding >= 4.0
        }
    };
    let raw: Vec<PassageKind> = bars
        .iter()
        .map(|b| {
            let shift = (b.end - b.start) / 32.0;
            let in_bar: Vec<&GuitarHit> = hits.iter().filter(|h| h.time >= b.start - shift && h.time < b.end - shift).collect();
            if in_bar.is_empty() {
                return PassageKind::Silencio;
            }
            let strums = in_bar.iter().filter(|h| is_strum(h)).count();
            if strums as f64 / in_bar.len() as f64 >= 0.5 {
                return PassageKind::Acordes;
            }
            let tones = bar_tones(&b.bar);
            let notes: Vec<f64> = in_bar.iter().flat_map(|h| h.midis.iter().copied()).collect();
            let in_chord = notes.iter().filter(|m| tones.contains(&(*m % 12.0))).count() as f64 / js_max(1.0, notes.len() as f64);
            let mut pcs: Vec<f64> = Vec::new();
            for m in &notes {
                let pc = m % 12.0;
                if !pcs.contains(&pc) {
                    pcs.push(pc);
                }
            }
            let distinct = pcs.len();
            if in_chord >= 0.75 && (3..=5).contains(&distinct) {
                PassageKind::Arpegio
            } else {
                PassageKind::Notas
            }
        })
        .collect();
    let mut bar_kinds = raw.clone();
    for _pass in 0..4 {
        let mut runs: Vec<(PassageKind, usize, usize)> = Vec::new();
        for (i, &k) in bar_kinds.iter().enumerate() {
            match runs.last_mut() {
                Some(last) if last.0 == k => last.2 = i + 1,
                _ => runs.push((k, i, i + 1)),
            }
        }
        let mut changed = false;
        for i in 0..runs.len() {
            let r = runs[i];
            if r.2 - r.1 >= 2 || runs.len() < 2 {
                continue;
            }
            let left = if i > 0 { Some(runs[i - 1]) } else { None };
            let right = runs.get(i + 1).copied();
            let into = match (left, right) {
                (None, Some(r)) => r,
                (Some(l), None) => l,
                (Some(l), Some(r)) => {
                    if l.2 - l.1 >= r.2 - r.1 {
                        l
                    } else {
                        r
                    }
                }
                (None, None) => unreachable!(),
            };
            for slot in &mut bar_kinds[r.1..r.2] {
                *slot = into.0;
            }
            changed = true;
        }
        if !changed {
            break;
        }
    }
    let mut passages: Vec<GuitarPassage> = Vec::new();
    for (i, &kind) in bar_kinds.iter().enumerate() {
        match passages.last_mut() {
            Some(last) if last.kind == kind => {
                last.to_bar = i + 1;
                last.end = bars[i].end;
            }
            _ => passages.push(GuitarPassage { kind, from_bar: i, to_bar: i + 1, start: bars[i].start, end: bars[i].end }),
        }
    }
    GuitarPassages { bar_kinds, passages }
}

pub fn guitar_voicing(symbol: &str) -> Vec<f64> {
    let c = parse_chord_symbol(symbol);
    let inst = get_string_instrument("guitar");
    let (Some(c), Some(inst)) = (c, inst) else { return vec![] };
    if chord_type(&c.kind).is_none() {
        return vec![];
    }
    match suggest_chord_shape(&inst, Some(chroma(&c.root)), &c.kind, &chord_highlight(&c)) {
        Some(shape) => shape.pitches.iter().map(|p| to_midi(p) as f64).collect(),
        None => vec![],
    }
}

const GUITAR_OPEN: [f64; 6] = [40.0, 45.0, 50.0, 55.0, 59.0, 64.0];

struct Played {
    midis: Vec<f64>,
    hint: Vec<Hint>,
}

fn played_shape(symbol: &str, played: &[f64]) -> Option<Played> {
    let c = parse_chord_symbol(symbol)?;
    let played_i: Vec<i32> = played.iter().map(|&m| m as i32).collect();
    if let Some(frets) = rank_guitar_shapes(chroma(&c.root), &c.kind, &played_i).first() {
        let hint: Vec<Hint> = frets.iter().enumerate().filter_map(|(string, f)| f.map(|f| Hint { string: string as f64, midi: GUITAR_OPEN[string] + f as f64 })).collect();
        if !hint.is_empty() {
            return Some(Played { midis: hint.iter().map(|h| h.midi).collect(), hint });
        }
    }
    let voicing = guitar_voicing(symbol);
    if voicing.is_empty() {
        None
    } else {
        Some(Played { midis: voicing, hint: vec![] })
    }
}

const DOUBLE_STOP: [f64; 7] = [3.0, 4.0, 5.0, 7.0, 8.0, 9.0, 12.0];

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarRange {
    pub from_bar: f64,
    pub to_bar: f64,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct TabEventsOptions {
    #[serde(default)]
    pub scale: Option<Vec<f64>>,
    #[serde(default)]
    pub lead: Option<bool>,
    #[serde(default)]
    pub level: Option<TabLevel>,
}

struct Ev {
    start: f64,
    duration: f64,
    midis: Vec<f64>,
    hint: Option<Vec<Hint>>,
    chord: bool,
    known: bool,
}

fn is_chord_hit(h: &GuitarHit) -> bool {
    let spread = h.spread.unwrap_or(0.0);
    (h.midis.len() >= 4 && spread <= 0.05) || is_power_chord(h) || (h.midis.len() == 3 && spread <= 0.03)
}

pub fn guitar_tab_events(hits: &[GuitarHit], bars: &[TimedBar], bar_kinds: &[PassageKind], beats_per_bar: f64, range: Option<BarRange>, options: &TabEventsOptions) -> Vec<TabEvent> {
    let scale = options.scale.as_ref();
    let lead = options.lead.unwrap_or(false);
    let level = options.level.unwrap_or(TabLevel::Completa);
    let grid = match level {
        TabLevel::Facil => {
            if lead {
                0.5
            } else {
                1.0
            }
        }
        TabLevel::Media => {
            if lead {
                0.25
            } else {
                0.5
            }
        }
        TabLevel::Completa => 0.25,
    };
    let mut amps: Vec<f64> = hits.iter().filter_map(|h| h.amp).collect();
    amps.sort_by(|a, b| ord(a - b));
    let quiet = if level == TabLevel::Completa || amps.is_empty() {
        -1.0
    } else {
        let p = if lead {
            if level == TabLevel::Facil {
                0.45
            } else {
                0.3
            }
        } else if level == TabLevel::Facil {
            0.3
        } else {
            0.15
        };
        amps[(amps.len() as f64 * p).floor() as usize]
    };
    let hits: Vec<&GuitarHit> = hits.iter().filter(|h| h.amp.is_none_or(|a| a >= quiet) || is_chord_hit(h)).collect();
    let snap = |m: f64, tones: &[f64]| -> f64 {
        if tones.contains(&(m % 12.0)) {
            return m;
        }
        if let Some(s) = scale {
            if s.contains(&(m % 12.0)) {
                return m;
            }
        }
        for d in [-1.0, 1.0] {
            if tones.contains(&((m + d + 12.0) % 12.0)) {
                return m + d;
            }
        }
        if let Some(s) = scale {
            for d in [-1.0, 1.0] {
                if s.contains(&((m + d + 12.0) % 12.0)) {
                    return m + d;
                }
            }
        }
        m
    };
    let from = js_max(0.0, range.map_or(0.0, |r| r.from_bar));
    let to = js_min(bars.len() as f64, range.map_or(bars.len() as f64, |r| r.to_bar));
    let mut events: Vec<Ev> = Vec::new();
    let mut b = from;
    while b < to {
        let bi = b as usize;
        let bar = &bars[bi];
        let kind = bar_kinds[bi];
        b += 1.0;
        if kind == PassageKind::Silencio {
            continue;
        }
        let chords: Vec<&str> = bar.bar.split(' ').collect();
        let tones = bar_tones(&bar.bar);
        let beat_len = (bar.end - bar.start) / beats_per_bar;
        let in_bar: Vec<&GuitarHit> = hits.iter().copied().filter(|h| h.time >= bar.start - beat_len * 0.125 && h.time < bar.end - beat_len * 0.125).collect();
        let pos_of = |h: &GuitarHit| js_max(0.0, js_min(beats_per_bar - grid, js_round((h.time - bar.start) / beat_len / grid) * grid));
        let half = |pos: f64| if chords.len() > 1 && pos >= beats_per_bar / 2.0 { 1 } else { 0 };
        let shapes: Vec<Option<Played>> = chords
            .iter()
            .enumerate()
            .map(|(k, sym)| {
                let here: Vec<&&GuitarHit> = in_bar.iter().filter(|h| half(pos_of(h)) == k).collect();
                let strummed: Vec<f64> = here.iter().filter(|h| is_chord_hit(h)).flat_map(|h| h.midis.iter().copied()).collect();
                let played: Vec<f64> = if !strummed.is_empty() { strummed } else { here.iter().flat_map(|h| h.midis.iter().copied()).filter(|&m| m < 60.0).collect() };
                played_shape(sym, &played)
            })
            .collect();
        for h in &in_bar {
            let pos = pos_of(h);
            let start = (bi as f64 - from) * beats_per_bar + pos;
            let shape = shapes.get(half(pos)).and_then(|s| s.as_ref());
            let strum = is_chord_hit(h) || (kind == PassageKind::Acordes && !lead && (h.midis.len() >= 3 || h.sounding >= 4.0));
            let ev: Ev = if strum && is_power_chord(h) {
                Ev { start, duration: 0.25, midis: h.midis.clone(), hint: None, chord: true, known: false }
            } else if strum && shape.is_some() && !lead {
                let s = shape.unwrap();
                Ev { start, duration: 0.25, midis: s.midis.clone(), hint: Some(s.hint.clone()), chord: true, known: false }
            } else {
                let mut notes: Vec<f64> = Vec::new();
                for &m in &h.midis {
                    let x = if scale.is_some() { snap(m, &tones) } else { m };
                    if !notes.contains(&x) {
                        notes.push(x);
                    }
                }
                notes.sort_by(|x, y| ord(x - y));
                let top = notes.last().copied().unwrap_or(f64::NAN);
                let keep = if lead {
                    let second = if notes.len() == 2 { Some(notes[0]) } else { None };
                    match second {
                        Some(s) if DOUBLE_STOP.contains(&(top - s)) => vec![s, top],
                        _ => vec![top],
                    }
                } else if notes.len() > 1 {
                    vec![notes[0], top]
                } else {
                    vec![top]
                };
                Ev { start, duration: 0.25, midis: keep, hint: if shape.is_some() && !lead { Some(shape.unwrap().hint.clone()) } else { None }, chord: false, known: false }
            };
            if let Some(prev) = events.last_mut() {
                if (prev.start - start).abs() < 1e-6 {
                    let max_of = |v: &[f64]| v.iter().fold(f64::NEG_INFINITY, |a, &b| js_max(a, b));
                    let assign = (ev.chord && !prev.chord) || (!ev.chord && !prev.chord && max_of(&ev.midis) > max_of(&prev.midis));
                    if assign {
                        // Object.assign(prev, ev): solo las claves que tiene `ev`.
                        prev.start = ev.start;
                        prev.duration = ev.duration;
                        prev.midis = ev.midis;
                        if ev.hint.is_some() {
                            prev.hint = ev.hint;
                        }
                        if ev.chord {
                            prev.chord = true;
                        }
                    }
                    continue;
                }
            }
            let real = h.end.map(|e| js_max(grid, js_round((e - h.time) / beat_len / grid) * grid));
            let mut ev = ev;
            if let Some(r) = real {
                ev.duration = r;
                ev.known = true;
            }
            events.push(ev);
        }
    }
    let n = events.len();
    for i in 0..n {
        let next_start = if i + 1 < n { events[i + 1].start } else { events[i].start + 1.0 };
        let e = &mut events[i];
        let gap = next_start - e.start;
        e.duration = js_max(js_min(grid, gap), js_min(2.0, if e.known { js_min(e.duration, gap) } else { gap }));
    }
    events.into_iter().map(|e| TabEvent { start: e.start, duration: e.duration, midis: e.midis, hint: e.hint, exact: None }).collect()
}

pub fn key_scale_pcs(tonic_pc: f64, minor: bool) -> Vec<f64> {
    let steps: &[f64] = if minor { &[0.0, 2.0, 3.0, 5.0, 7.0, 8.0, 10.0, 11.0] } else { &[0.0, 2.0, 4.0, 5.0, 7.0, 9.0, 11.0] };
    steps.iter().map(|s| (tonic_pc + s) % 12.0).collect()
}

pub fn hits_from_notes(notes: &[[f64; 4]]) -> Vec<GuitarHit> {
    let mut sorted: Vec<[f64; 4]> = notes.iter().filter(|n| n[2] >= GUITAR_LOW - 2.0 && n[2] <= GUITAR_HIGH).copied().collect();
    sorted.sort_by(|a, b| ord(a[0] - b[0]));
    let mut hits: Vec<GuitarHit> = Vec::new();
    for n in &sorted {
        match hits.last_mut() {
            Some(last) if n[0] - last.time < 0.08 => {
                if !last.midis.contains(&n[2]) {
                    last.midis.push(n[2]);
                }
                last.end = Some(js_max(last.end.unwrap_or(0.0), n[1]));
                last.spread = Some(n[0] - last.time);
                last.amp = Some(js_max(last.amp.unwrap_or(0.0), n[3]));
            }
            _ => hits.push(GuitarHit { time: n[0], midis: vec![n[2]], sounding: 0.0, end: Some(n[1]), spread: Some(0.0), amp: Some(n[3]) }),
        }
    }
    for h in &mut hits {
        h.midis.sort_by(|a, b| ord(a - b));
        let t = h.time + 0.09;
        h.sounding = sorted.iter().filter(|n| n[0] <= t && n[1] > t).count() as f64;
    }
    hits
}

pub const SOLO_LABEL: [(&str, &str); 3] = [("intro", "Intro de guitarra"), ("solo", "Solo de guitarra"), ("final", "Final de guitarra")];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GuitarRole {
    Una,
    Dos,
    Solo,
    Silencio,
}

pub const GUITAR_ROLE_LABEL: [(&str, &str); 4] =
    [("una", "Una guitarra"), ("dos", "Acompañamiento y solista a la vez"), ("solo", "Solo de guitarra"), ("silencio", "Sin guitarra")];

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoloSpan {
    pub from_bar: usize,
    pub to_bar: usize,
    pub start: f64,
    pub end: f64,
    pub kind: &'static str,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuitarSeparation {
    pub main: Vec<GuitarHit>,
    pub lead: Vec<GuitarHit>,
    pub lead_bars: usize,
    pub bar_role: Vec<GuitarRole>,
    pub solos: Vec<SoloSpan>,
}

fn median(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        return 0.0;
    }
    let mut s = xs.to_vec();
    s.sort_by(|a, b| ord(a - b));
    s[s.len() / 2]
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeparateOptions {
    #[serde(default)]
    pub vocals: Option<Vec<f64>>,
    #[serde(default)]
    pub guitar_level: Option<Vec<f64>>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub lead_notes: Option<Vec<[f64; 4]>>,
}

#[derive(Clone, Copy)]
struct LeadLast {
    midi: f64,
    time: f64,
    end: f64,
}

#[derive(Clone, Copy)]
struct Hyp {
    cost: f64,
    lead: Option<LeadLast>,
    rhythm: Option<f64>,
    parent: usize,
    label: u8,
}

pub fn separate_guitars(notes: &[[f64; 4]], bars: &[TimedBar], options: &SeparateOptions) -> Result<GuitarSeparation, String> {
    let hits = hits_from_notes(notes);
    if hits.is_empty() || bars.is_empty() {
        return Ok(GuitarSeparation { main: hits, lead: vec![], lead_bars: 0, bar_role: vec![GuitarRole::Silencio; bars.len()], solos: vec![] });
    }
    let bar_of = |t: f64| -> i64 {
        let (mut lo, mut hi) = (0usize, bars.len() - 1);
        if t < bars[0].start {
            return -1;
        }
        while lo < hi {
            let mid = (lo + hi + 1) >> 1;
            let b = &bars[mid];
            if t >= b.start - (b.end - b.start) / 32.0 {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        if t < bars[lo].end {
            lo as i64
        } else {
            -1
        }
    };
    let hit_bar: Vec<i64> = hits.iter().map(|h| bar_of(h.time)).collect();
    let tones: Vec<Vec<f64>> = bars.iter().map(|b| bar_tones(&b.bar)).collect();
    let mut pitches_by_bar: Vec<Vec<f64>> = vec![Vec::new(); bars.len()];
    for (i, h) in hits.iter().enumerate() {
        if hit_bar[i] >= 0 {
            pitches_by_bar[hit_bar[i] as usize].extend(h.midis.iter().copied());
        }
    }
    let register: Vec<f64> = (0..bars.len())
        .map(|i| {
            let mut all: Vec<f64> = Vec::new();
            if i > 0 {
                all.extend(&pitches_by_bar[i - 1]);
            }
            all.extend(&pitches_by_bar[i]);
            if let Some(n) = pitches_by_bar.get(i + 1) {
                all.extend(n);
            }
            let m = median(&all);
            if m == 0.0 || m.is_nan() {
                60.0
            } else {
                m
            }
        })
        .collect();
    let chord_hit: Vec<bool> = hits.iter().map(is_chord_hit).collect();
    let chord_times: Vec<f64> = hits.iter().zip(&chord_hit).filter(|(_, &c)| c).map(|(h, _)| h.time).collect();
    let near_chord = |t: f64| -> bool {
        let (mut lo, mut hi) = (0usize, chord_times.len());
        while lo < hi {
            let mid = (lo + hi) >> 1;
            if chord_times[mid] < t - 0.06 {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        lo < chord_times.len() && (chord_times[lo] - t).abs() <= 0.06
    };
    let bar_len = {
        let m = median(&bars.iter().map(|b| b.end - b.start).collect::<Vec<_>>());
        if m == 0.0 || m.is_nan() {
            2.0
        } else {
            m
        }
    };

    const BEAM: usize = 24;
    let mut steps: Vec<Vec<Hyp>> = Vec::with_capacity(hits.len());
    let mut beam: Vec<Hyp> = vec![Hyp { cost: 0.0, lead: None, rhythm: None, parent: usize::MAX, label: 0 }];
    for (i, h) in hits.iter().enumerate() {
        let mut next: Vec<Hyp> = Vec::new();
        let top = h.midis[h.midis.len() - 1];
        let bi = hit_bar[i];
        let reg = if bi >= 0 { register[bi as usize] } else { 60.0 };
        let z = (top - reg) / 5.0;
        let end = h.end.unwrap_or(h.time + 0.2);
        for (pi, hyp) in beam.iter().enumerate() {
            let mut cr = 0.0;
            if !chord_hit[i] {
                if bi >= 0 && !tones[bi as usize].is_empty() && !tones[bi as usize].contains(&(top % 12.0)) {
                    cr += 0.35;
                }
                cr += js_max(0.0, z) * 0.35;
                if let Some(r) = hyp.rhythm {
                    cr += (js_min(24.0, (top - r).abs()) / 24.0) * 0.2;
                }
            }
            next.push(Hyp { cost: hyp.cost + cr, lead: hyp.lead, rhythm: Some(if chord_hit[i] { median(&h.midis) } else { top }), parent: pi, label: 0 });
            if chord_hit[i] {
                continue;
            }
            let mut cl = 0.25 + js_max(0.0, -z) * 0.5;
            if let Some(prev) = hyp.lead {
                if h.time - prev.time < 2.0 * bar_len {
                    let jump = (top - prev.midi).abs();
                    cl += (js_min(24.0, jump) / 12.0) * 0.6 + if jump > 12.0 { 0.6 } else { 0.0 };
                    if prev.end > h.time + 0.06 {
                        cl += 0.7;
                    }
                }
            }
            if near_chord(h.time) {
                cl += 0.5;
            }
            next.push(Hyp { cost: hyp.cost + cl, lead: Some(LeadLast { midi: top, time: h.time, end }), rhythm: hyp.rhythm, parent: pi, label: 1 });
        }
        next.sort_by(|a, b| ord(a.cost - b.cost));
        next.truncate(BEAM);
        beam = next.clone();
        steps.push(next);
    }
    let mut is_lead = vec![false; hits.len()];
    let mut lead_only: Vec<(usize, Vec<f64>, Vec<f64>)> = Vec::new();
    let mut at = 0usize;
    for i in (0..hits.len()).rev() {
        let hyp = steps[i][at];
        is_lead[i] = hyp.label == 1;
        at = hyp.parent;
    }
    if let Some(lead_notes) = &options.lead_notes {
        let mut lead_sorted = lead_notes.clone();
        lead_sorted.sort_by(|a, b| ord(a[0] - b[0]));
        let lead_note_at = |t: f64, m: f64| -> bool {
            let (mut lo, mut hi) = (0usize, lead_sorted.len());
            while lo < hi {
                let mid = (lo + hi) >> 1;
                if lead_sorted[mid][0] < t - 0.005 {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            let mut k = lo;
            while k < lead_sorted.len() && lead_sorted[k][0] <= t + 0.085 {
                if lead_sorted[k][2] == m {
                    return true;
                }
                k += 1;
            }
            false
        };
        for (i, h) in hits.iter().enumerate() {
            let mine: Vec<f64> = h.midis.iter().copied().filter(|&m| lead_note_at(h.time, m)).collect();
            is_lead[i] = !mine.is_empty();
            let rest: Vec<f64> = h.midis.iter().copied().filter(|m| !mine.contains(m)).collect();
            if !mine.is_empty() && !rest.is_empty() {
                lead_only.push((i, mine, rest));
            }
        }
    } else if options.method.as_deref().unwrap_or("beam") == "line" {
        let line = vocal_line(notes, Some(0.06))?;
        let line_keys: Vec<(f64, f64)> = line.iter().map(|l| (l[0], l[2])).collect();
        let in_line = |t: f64, midi: f64| -> bool {
            let (mut lo, mut hi) = (0usize, line_keys.len());
            while lo < hi {
                let mid = (lo + hi) >> 1;
                if line_keys[mid].0 < t - 0.04 {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            let mut k = lo;
            while k < line_keys.len() && line_keys[k].0 <= t + 0.04 {
                if line_keys[k].1 == midi {
                    return true;
                }
                k += 1;
            }
            false
        };
        for (i, h) in hits.iter().enumerate() {
            if chord_hit[i] {
                continue;
            }
            let mine: Vec<f64> = h.midis.iter().copied().filter(|&m| in_line(h.time, m)).collect();
            if mine.is_empty() {
                continue;
            }
            is_lead[i] = true;
            let rest: Vec<f64> = h.midis.iter().copied().filter(|m| !mine.contains(m)).collect();
            if !rest.is_empty() {
                lead_only.push((i, mine, rest));
            }
        }
    }

    let nb = bars.len();
    let mut lead_count = vec![0usize; nb];
    let mut main_count = vec![0usize; nb];
    let mut singles = vec![0usize; nb];
    for i in 0..hits.len() {
        let b = hit_bar[i];
        if b < 0 {
            continue;
        }
        let b = b as usize;
        if is_lead[i] {
            lead_count[b] += 1;
        } else {
            main_count[b] += 1;
        }
        if !chord_hit[i] {
            singles[b] += 1;
        }
    }
    let mut role: Vec<GuitarRole> = (0..nb)
        .map(|b| {
            if lead_count[b] + main_count[b] == 0 {
                GuitarRole::Silencio
            } else if lead_count[b] >= 2 && main_count[b] >= 2 {
                GuitarRole::Dos
            } else {
                GuitarRole::Una
            }
        })
        .collect();
    for b in 0..nb {
        if role[b] != GuitarRole::Dos {
            continue;
        }
        let before = b > 0 && role[b - 1] == GuitarRole::Dos;
        let after = b + 1 < nb && role[b + 1] == GuitarRole::Dos;
        if !before && !after {
            role[b] = GuitarRole::Una;
        }
    }
    for b in 1..nb.saturating_sub(1) {
        if role[b] == GuitarRole::Una && role[b - 1] == GuitarRole::Dos && role[b + 1] == GuitarRole::Dos {
            role[b] = GuitarRole::Dos;
        }
    }
    let sounding = role.iter().filter(|r| **r != GuitarRole::Silencio).count() as f64;
    let two_bars = role.iter().filter(|r| **r == GuitarRole::Dos).count() as f64;
    if two_bars < js_max(4.0, sounding * 0.1) {
        for r in role.iter_mut() {
            if *r == GuitarRole::Dos {
                *r = GuitarRole::Una;
            }
        }
    }

    let mut solos: Vec<SoloSpan> = Vec::new();
    if let Some(vocals) = options.vocals.as_ref().filter(|v| v.len() == nb) {
        let sung: Vec<f64> = vocals.iter().copied().filter(|&v| v > 0.0).collect();
        let v_med = median(&sung);
        let guitar_level = options.guitar_level.as_ref().filter(|g| g.len() == nb);
        let g_med = guitar_level.map_or(0.0, |g| median(&g.iter().copied().filter(|&x| x > 0.0).collect::<Vec<_>>()));
        let song_high = median(&hits.iter().flat_map(|h| h.midis.iter().copied()).collect::<Vec<_>>());
        let is_solo_bar = |b: usize| -> bool {
            if role[b] == GuitarRole::Silencio || singles[b] < 4 {
                return false;
            }
            let no_voice = if v_med > 0.0 { vocals[b] < v_med * 0.3 } else { true };
            if !no_voice {
                return false;
            }
            let front = match guitar_level {
                Some(g) if g_med > 0.0 => g[b] >= g_med * 1.1,
                _ => false,
            };
            let own: Vec<f64> = hits.iter().enumerate().filter(|(i, _)| hit_bar[*i] == b as i64 && !chord_hit[*i]).map(|(_, h)| h.midis[h.midis.len() - 1]).collect();
            let high = median(&own) >= song_high + 2.0;
            let busy = singles[b] >= 6;
            [front, high, busy].iter().filter(|x| **x).count() >= 2
        };
        let mut flags: Vec<bool> = (0..nb).map(is_solo_bar).collect();
        let sung_bar = |b: usize| v_med > 0.0 && vocals[b] >= v_med * 0.5;
        let first_sung: i64 = (0..nb).position(sung_bar).map_or(-1, |x| x as i64);
        let last_sung: i64 = (0..nb).rev().find(|&b| sung_bar(b)).map_or(-1, |x| x as i64);
        for b in 1..nb.saturating_sub(1) {
            if !flags[b] && flags[b - 1] && flags[b + 1] && role[b] != GuitarRole::Silencio {
                flags[b] = true;
            }
        }
        let mut b = 0usize;
        while b < nb {
            if !flags[b] {
                b += 1;
                continue;
            }
            let mut e = b;
            while e < nb && flags[e] {
                e += 1;
            }
            if e - b >= 2 {
                let kind = if first_sung >= 0 && e as i64 <= first_sung {
                    "intro"
                } else if last_sung >= 0 && b as i64 > last_sung {
                    "final"
                } else {
                    "solo"
                };
                solos.push(SoloSpan { from_bar: b, to_bar: e, start: bars[b].start, end: bars[e - 1].end, kind });
                for r in &mut role[b..e] {
                    *r = GuitarRole::Solo;
                }
            }
            b = e;
        }
    }

    let mut main = Vec::new();
    let mut lead = Vec::new();
    let mut lead_bar_set: Vec<i64> = Vec::new();
    for (i, h) in hits.iter().enumerate() {
        let b = hit_bar[i];
        let r = if b >= 0 { role[b as usize] } else { GuitarRole::Una };
        let to_lead = if r == GuitarRole::Solo {
            !chord_hit[i] || is_lead[i]
        } else if options.lead_notes.is_some() {
            is_lead[i]
        } else {
            r == GuitarRole::Dos && is_lead[i]
        };
        let mixed = lead_only.iter().find(|(x, _, _)| *x == i);
        if to_lead {
            if let Some((_, l, m)) = mixed {
                lead.push(GuitarHit { midis: l.clone(), ..h.clone() });
                main.push(GuitarHit { midis: m.clone(), ..h.clone() });
            } else {
                lead.push(h.clone());
            }
            if !lead_bar_set.contains(&b) {
                lead_bar_set.push(b);
            }
        } else {
            main.push(h.clone());
        }
    }
    Ok(GuitarSeparation { main, lead, lead_bars: lead_bar_set.len(), bar_role: role, solos })
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuitarLayers {
    pub main: Vec<GuitarHit>,
    pub lead: Vec<GuitarHit>,
    pub lead_bars: usize,
}

pub fn split_guitar_layers(hits: &[GuitarHit], bars: &[TimedBar]) -> GuitarLayers {
    let mut main: Vec<GuitarHit> = Vec::new();
    let mut lead: Vec<GuitarHit> = Vec::new();
    let mut lead_bar_set: Vec<usize> = Vec::new();
    let mut strum_bars = 0usize;
    if !bars.is_empty() {
        main.extend(hits.iter().filter(|h| h.time < bars[0].start || h.time >= bars[bars.len() - 1].end).cloned());
    }
    for (bi, bar) in bars.iter().enumerate() {
        let in_bar: Vec<&GuitarHit> = hits.iter().filter(|h| h.time >= bar.start && h.time < bar.end).collect();
        let strums: Vec<&&GuitarHit> = in_bar.iter().filter(|h| (h.midis.len() >= 4 && h.spread.unwrap_or(0.0) <= 0.05) || is_power_chord(h)).collect();
        if strums.len() < 2 {
            main.extend(in_bar.iter().map(|h| (*h).clone()));
            continue;
        }
        strum_bars += 1;
        let mut tops: Vec<f64> = strums.iter().map(|s| s.midis[s.midis.len() - 1]).collect();
        tops.sort_by(|a, b| ord(a - b));
        let top = tops[tops.len() / 2];
        for h in &in_bar {
            let single = h.midis.len() <= 2;
            let after_strum = strums.iter().any(|s| h.time - s.time >= 0.0 && h.time - s.time < 0.12);
            if single && !after_strum && h.midis[h.midis.len() - 1] >= top - 2.0 {
                lead.push((*h).clone());
                if !lead_bar_set.contains(&bi) {
                    lead_bar_set.push(bi);
                }
            } else {
                main.push((*h).clone());
            }
        }
    }
    if (lead_bar_set.len() as f64) < js_max(8.0, strum_bars as f64 * 0.2) {
        return GuitarLayers { main: hits.to_vec(), lead: vec![], lead_bars: 0 };
    }
    main.sort_by(|a, b| ord(a.time - b.time));
    GuitarLayers { main, lead, lead_bars: lead_bar_set.len() }
}

