//! De lo analizado en un vídeo (en segundos) a música escrita (analysis/songExport.ts): tiempos y
//! compases, eventos de tablatura y pistas para un MIDI multipista.
use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

use super::listen::{js_max, js_min, js_round, OrderedMap};
use crate::song::drums::{DrumPattern, DRUM_VOICES};
use crate::theory::chord::parse_chord_symbol;
use crate::theory::note::chroma;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TimedBar {
    pub start: f64,
    pub end: f64,
    /// Acordes del compás («C G»). Algunas funciones de TS reciben compases sin él.
    #[serde(default)]
    pub bar: String,
}

/// Nota transcrita: [inicio s, fin s, midi, intensidad 0–1].
pub type TimedNote = [f64; 4];

/// Orden de un comparador de JS (`(a, b) => x`): NaN cuenta como 0.
pub fn ord(x: f64) -> Ordering {
    if x < 0.0 {
        Ordering::Less
    } else if x > 0.0 {
        Ordering::Greater
    } else {
        Ordering::Equal
    }
}

/// `x || y` de JS con números: 0 y NaN son falsos.
pub fn or_num(x: f64, y: f64) -> f64 {
    if x == 0.0 || x.is_nan() {
        y
    } else {
        x
    }
}

/// Partes de `s.split(' ').filter(Boolean)`.
pub fn split_space(s: &str) -> Vec<&str> {
    s.split(' ').filter(|x| !x.is_empty()).collect()
}

/// Partes de `s.split(/\s+/).filter(Boolean)` (espacios en blanco de JS).
pub fn split_ws(s: &str) -> Vec<&str> {
    s.split(is_js_space).filter(|x| !x.is_empty()).collect()
}

/// `\s` de las expresiones regulares de JS.
pub fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// Reloj de `beatClock`: segundos → negras desde el primer compás.
#[derive(Clone, Debug)]
pub struct BeatClock {
    bars: Vec<(f64, f64)>,
    bpb: f64,
}

impl BeatClock {
    pub fn new(bars: &[TimedBar], beats_per_bar: f64) -> Self {
        BeatClock { bars: bars.iter().map(|b| (b.start, b.end)).collect(), bpb: beats_per_bar }
    }
    pub fn at(&self, t: f64) -> f64 {
        let bars = &self.bars;
        let bpb = self.bpb;
        if bars.is_empty() {
            return t * 2.0;
        }
        let first = bars[0];
        let last = bars[bars.len() - 1];
        let first_len = or_num(first.1 - first.0, 1.0);
        let last_len = or_num(last.1 - last.0, 1.0);
        if t < first.0 {
            return ((t - first.0) / first_len) * bpb;
        }
        if t >= last.1 {
            return bars.len() as f64 * bpb + ((t - last.1) / last_len) * bpb;
        }
        let (mut lo, mut hi) = (0usize, bars.len() - 1);
        while lo < hi {
            let mid = (lo + hi + 1) >> 1;
            if bars[mid].0 <= t {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        let b = bars[lo];
        lo as f64 * bpb + ((t - b.0) / or_num(b.1 - b.0, 1.0)) * bpb
    }
}

pub fn beat_clock(bars: &[TimedBar], beats_per_bar: f64) -> BeatClock {
    BeatClock::new(bars, beats_per_bar)
}

fn q16(beat: f64) -> f64 {
    js_round(beat * 4.0) / 4.0
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BeatNote {
    pub midi: f64,
    pub beat: f64,
    pub length: f64,
    pub velocity: f64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesToBeatsOptions {
    #[serde(default)]
    pub monophonic: Option<bool>,
    #[serde(default)]
    pub beats_per_bar: Option<f64>,
}

pub fn notes_to_beats(notes: &[TimedNote], bars: &[TimedBar], options: &NotesToBeatsOptions) -> Vec<BeatNote> {
    let clock = beat_clock(bars, options.beats_per_bar.unwrap_or(4.0));
    let mut out: Vec<BeatNote> = notes
        .iter()
        .map(|n| {
            let beat = q16(clock.at(n[0]));
            BeatNote { midi: n[2], beat, length: js_max(0.25, q16(clock.at(n[1])) - beat), velocity: js_round(50.0 + 70.0 * js_min(1.0, n[3])) }
        })
        .collect();
    if options.monophonic.unwrap_or(false) {
        let mut by_beat: OrderedMap<f64, BeatNote> = OrderedMap::new();
        for n in &out {
            let replace = match by_beat.get(&n.beat) {
                None => true,
                Some(p) => n.midi < p.midi,
            };
            if replace {
                by_beat.set(n.beat, n.clone());
            }
        }
        out = by_beat.0.into_iter().map(|(_, v)| v).collect();
        out.sort_by(|a, b| ord(a.beat - b.beat));
        for i in 0..out.len().saturating_sub(1) {
            out[i].length = js_min(out[i].length, out[i + 1].beat - out[i].beat);
        }
    }
    let mut out: Vec<BeatNote> = out.into_iter().filter(|n| n.length > 0.0).collect();
    out.sort_by(|a, b| ord(or_num(a.beat - b.beat, a.midi - b.midi)));
    out
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SimpleTabEvent {
    pub start: f64,
    pub duration: f64,
    pub midis: Vec<f64>,
}

pub fn beat_notes_to_tab_events(notes: &[BeatNote], from_bar: f64, to_bar: f64, beats_per_bar: f64) -> Vec<SimpleTabEvent> {
    let from = from_bar * beats_per_bar;
    let to = to_bar * beats_per_bar;
    let mut events: Vec<SimpleTabEvent> = Vec::new();
    for n in notes {
        if n.beat < from || n.beat >= to {
            continue;
        }
        let start = n.beat - from;
        match events.last_mut() {
            Some(last) if last.start == start => {
                if !last.midis.contains(&n.midi) {
                    last.midis.push(n.midi);
                }
                last.duration = js_max(last.duration, n.length);
            }
            _ => events.push(SimpleTabEvent { start, duration: n.length, midis: vec![n.midi] }),
        }
    }
    for e in &mut events {
        e.midis.sort_by(|a, b| ord(a - b));
    }
    events
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ChordTracks {
    pub chords: Vec<BeatNote>,
    pub roots: Vec<BeatNote>,
}

pub fn chord_track_notes(bars: &[TimedBar], beats_per_bar: f64) -> ChordTracks {
    let mut chords = Vec::new();
    let mut roots = Vec::new();
    for (i, b) in bars.iter().enumerate() {
        let syms = split_space(&b.bar);
        let each = beats_per_bar / syms.len() as f64;
        for (k, sym) in syms.iter().enumerate() {
            let Some(c) = parse_chord_symbol(sym) else { continue };
            let beat = i as f64 * beats_per_bar + k as f64 * each;
            let root = chroma(&c.root);
            for n in &c.notes {
                let pc = chroma(n);
                chords.push(BeatNote { midi: (55 + (pc - 7 + 12) % 12) as f64, beat, length: each, velocity: 70.0 });
            }
            roots.push(BeatNote { midi: (36 + root) as f64, beat, length: each, velocity: 85.0 });
        }
    }
    ChordTracks { chords, roots }
}

pub fn drum_track_notes(patterns: &[DrumPattern], beats_per_bar: f64) -> Vec<BeatNote> {
    let mut out = Vec::new();
    for (i, p) in patterns.iter().enumerate() {
        let step_len = beats_per_bar / p.steps;
        for (voice, steps) in &p.hits.0 {
            let midi = DRUM_VOICES.iter().find(|v| v.id == voice).map_or(f64::NAN, |v| v.midi as f64);
            for s in steps.iter().flatten() {
                out.push(BeatNote { midi, beat: i as f64 * beats_per_bar + s * step_len, length: step_len, velocity: if voice == "hihat" { 80.0 } else { 105.0 } });
            }
        }
    }
    out.sort_by(|a, b| ord(a.beat - b.beat));
    out
}
