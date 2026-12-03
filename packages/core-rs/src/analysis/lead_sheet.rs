//! Partitura de la melodía con los acordes encima, *lead sheet* (analysis/leadSheet.ts): la línea
//! de la voz (Viterbi), su paso a compases en tres niveles y su MusicXML.
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::listen::{js_max, js_min, js_min_of, js_round, spell_pitch_class};
use super::song_export::{beat_clock, ord, split_space, TimedBar};
use crate::score::musicxml::js_num_str;
use crate::theory::chord::parse_chord_symbol;
use crate::theory::key::{key_scale, key_signature, Key, Mode};
use crate::theory::note::{chroma, Letter, Note};

/// Una nota de la melodía: [inicio s, fin s, midi].
pub type LineNote = [f64; 3];

const STEP: f64 = 0.02;

/// `vocalLine(notes, { minLength })`. Error donde TS lanza (notas que empiezan antes de 0).
pub fn vocal_line(notes: &[[f64; 4]], min_length: Option<f64>) -> Result<Vec<LineNote>, String> {
    let min_length = min_length.unwrap_or(0.1);
    let mut usable: Vec<[f64; 4]> = notes.iter().filter(|n| n[1] - n[0] >= 0.06).copied().collect();
    usable.sort_by(|a, b| ord(a[0] - b[0]));
    if usable.is_empty() {
        return Ok(vec![]);
    }
    let end = usable.iter().map(|n| n[1]).fold(f64::NEG_INFINITY, js_max);
    let frames_f = (end / STEP).ceil() + 1.0;
    // Array.from({ length }) con longitud negativa da []; new Array(negativo) lanza.
    if frames_f < 0.0 {
        return Err("RangeError: Invalid array length".into());
    }
    let frames = frames_f as usize;
    let mut active: Vec<Vec<usize>> = vec![Vec::new(); frames];
    for (i, n) in usable.iter().enumerate() {
        let mut f = (n[0] / STEP).floor();
        let hi = js_min(frames as f64, (n[1] / STEP).ceil());
        while f < hi {
            if f < 0.0 {
                return Err("TypeError: active[f] es undefined".into());
            }
            active[f as usize].push(i);
            f += 1.0;
        }
    }
    const REST: i64 = -1;
    let mut prev_states: Vec<i64> = vec![REST];
    let mut prev_cost: Vec<f64> = vec![0.0];
    let mut backs: Vec<(Vec<i64>, Vec<usize>)> = Vec::with_capacity(frames);
    let jump = |a: i64, b: i64| -> f64 {
        if a == REST || b == REST {
            return if a == b { 0.0 } else { 0.15 };
        }
        if a == b {
            return 0.0;
        }
        let d = (usable[a as usize][2] - usable[b as usize][2]).abs();
        0.05 + if d % 12.0 == 0.0 && d > 0.0 {
            1.5
        } else if d > 7.0 {
            0.08 * d
        } else {
            0.02 * d
        }
    };
    for act in active.iter().take(frames) {
        let mut states = vec![REST];
        states.extend(act.iter().map(|&i| i as i64));
        let mut cost = Vec::with_capacity(states.len());
        let mut from = Vec::with_capacity(states.len());
        let strongest = act.iter().fold(0.0, |m, &i| js_max(m, usable[i][3]));
        for &s in &states {
            let emit = if s == REST { strongest * 0.6 } else { (strongest - usable[s as usize][3]) * 0.6 };
            let mut best = f64::INFINITY;
            let mut arg = 0usize;
            for (k, &p) in prev_states.iter().enumerate() {
                let c = prev_cost[k] + jump(p, s);
                if c < best {
                    best = c;
                    arg = k;
                }
            }
            cost.push(best + emit);
            from.push(arg);
        }
        backs.push((states.clone(), from));
        prev_states = states;
        prev_cost = cost;
    }
    let mn = js_min_of(prev_cost.iter().copied());
    let mut k = prev_cost.iter().position(|&c| c == mn).map_or(-1i64, |p| p as i64);
    let mut path = vec![REST; frames];
    for f in (0..frames).rev() {
        // indexOf = -1 (NaN) → states[-1] undefined; no ocurre con costes finitos.
        let ku = k.max(0) as usize;
        path[f] = backs[f].0.get(ku).copied().unwrap_or(REST);
        k = backs[f].1.get(ku).map_or(0, |&x| x as i64);
    }
    let mut out = Vec::new();
    let mut f = 0usize;
    while f < frames {
        let s = path[f];
        let mut e = f + 1;
        while e < frames && path[e] == s {
            e += 1;
        }
        if s != REST {
            let n = usable[s as usize];
            let start = js_max(n[0], f as f64 * STEP);
            let stop = js_min(n[1], e as f64 * STEP);
            if stop - start >= min_length {
                out.push([start, stop, n[2]]);
            }
        }
        f = e;
    }
    Ok(out)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SheetLevel {
    Facil,
    Medio,
    Completo,
}

pub const SHEET_LEVEL_LABEL: [(&str, &str); 3] = [("facil", "Fácil"), ("medio", "Media"), ("completo", "Completa")];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetEvent {
    pub beat: f64,
    pub length: f64,
    pub midi: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tie: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetChord {
    pub beat: f64,
    pub symbol: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetMeasure {
    pub events: Vec<SheetEvent>,
    pub chords: Vec<SheetChord>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Clef {
    G,
    F,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadSheet {
    pub measures: Vec<SheetMeasure>,
    pub beats_per_bar: f64,
    pub octave_shift: f64,
    pub clef: Clef,
}

const FIGURES: [f64; 8] = [4.0, 3.0, 2.0, 1.5, 1.0, 0.75, 0.5, 0.25];

pub fn figures(beat: f64, length: f64, beats_per_bar: f64, rest: bool) -> Vec<f64> {
    let mut out = Vec::new();
    let mut at = beat;
    let mut left = length;
    let half = if beats_per_bar % 2.0 == 0.0 { beats_per_bar / 2.0 } else { beats_per_bar };
    while left > 1e-6 {
        let fit = FIGURES
            .iter()
            .copied()
            .find(|&v| {
                if v > left + 1e-6 || v > beats_per_bar {
                    return false;
                }
                let dotted = v == 3.0 || v == 1.5 || v == 0.75;
                if rest && dotted {
                    return false;
                }
                let grid = if v == 4.0 {
                    beats_per_bar
                } else if v == 3.0 || v == 2.0 {
                    half
                } else if v == 1.5 {
                    0.5
                } else if v == 1.0 {
                    if rest {
                        1.0
                    } else {
                        0.5
                    }
                } else if v == 0.75 {
                    0.25
                } else {
                    v
                };
                if (at / grid - js_round(at / grid)).abs() > 1e-6 {
                    return false;
                }
                if v == 0.75 && ((at % 1.0) - 0.5).abs() < 1e-6 {
                    return false;
                }
                let crosses_half = at < half - 1e-6 && at + v > half + 1e-6 && at.abs() > 1e-6;
                !crosses_half
            })
            .unwrap_or(0.25);
        out.push(fit);
        at += fit;
        left -= fit;
    }
    out
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadSheetOptions {
    #[serde(default)]
    pub level: Option<SheetLevel>,
    #[serde(default)]
    pub beats_per_bar: Option<f64>,
    #[serde(default)]
    pub key: Option<Key>,
    #[serde(default)]
    pub clef: Option<Clef>,
}

#[derive(Clone, Debug)]
struct LNote {
    start: f64,
    end: f64,
    midi: f64,
    real: f64,
}

pub fn lead_sheet(line: &[LineNote], bars: &[TimedBar], options: &LeadSheetOptions, chord_symbol: &dyn Fn(&str) -> String) -> LeadSheet {
    let clef = options.clef.unwrap_or(Clef::G);
    let level = options.level.unwrap_or(SheetLevel::Medio);
    let bpb = options.beats_per_bar.unwrap_or(4.0);
    let grid = if level == SheetLevel::Completo { 0.25 } else { 0.5 };
    let min_len = if level == SheetLevel::Completo { 0.25 } else { 0.5 };
    let clock = beat_clock(bars, bpb);
    let total = bars.len() as f64 * bpb;
    let q = |b: f64| js_round(b / grid) * grid;

    let mut notes: Vec<LNote> = line
        .iter()
        .map(|&[s, e, m]| LNote { start: q(clock.at(s)), end: q(clock.at(e)), midi: m, real: clock.at(e) - clock.at(s) })
        .filter(|n| n.start >= 0.0 && n.start < total)
        .collect();
    for n in &mut notes {
        if n.end - n.start < grid {
            n.end = n.start + grid;
        }
    }
    notes.sort_by(|a, b| ord(a.start - b.start).then(ord(b.real - a.real)));
    let sorted = notes.clone();
    notes = sorted.iter().enumerate().filter(|(i, n)| *i == 0 || n.start > sorted[i - 1].start + 1e-6).map(|(_, n)| n.clone()).collect();
    if level != SheetLevel::Completo {
        notes.retain(|n| n.real >= min_len * 0.75 || n.start % 1.0 == 0.0);
    }
    if level == SheetLevel::Facil {
        let mut merged: Vec<LNote> = Vec::new();
        for n in notes {
            match merged.last_mut() {
                Some(last) if last.midi == n.midi && n.start - last.end <= grid + 1e-6 => last.end = js_max(last.end, n.end),
                _ => merged.push(n),
            }
        }
        notes = merged;
    }
    let legato = match level {
        SheetLevel::Facil => 1.5,
        SheetLevel::Medio => 1.0,
        SheetLevel::Completo => 0.5,
    };
    for i in 0..notes.len() {
        if i + 1 < notes.len() {
            let ns = notes[i + 1].start;
            if notes[i].end > ns {
                notes[i].end = ns;
            }
            if ns - notes[i].end <= legato + 1e-6 {
                notes[i].end = ns;
            }
        }
        notes[i].end = js_min(notes[i].end, total);
    }

    if level != SheetLevel::Completo {
        if let Some(key) = &options.key {
            let scale: Vec<i32> = key_scale(key).notes.iter().map(chroma).collect();
            let in_scale = |pc: f64| scale.iter().any(|&s| s as f64 == pc);
            let tones_at = |b: f64| -> Vec<i32> {
                let idx = js_min((bars.len() as f64) - 1.0, js_max(0.0, (b / bpb).floor()));
                let mut out = Vec::new();
                for sym in bars[idx as usize].bar.split(' ') {
                    if let Some(c) = parse_chord_symbol(sym) {
                        for n in &c.notes {
                            let pc = chroma(n);
                            if !out.contains(&pc) {
                                out.push(pc);
                            }
                        }
                    }
                }
                out
            };
            for i in 0..notes.len() {
                let n = &notes[i];
                let pc = ((n.midi % 12.0) + 12.0) % 12.0;
                if in_scale(pc) || tones_at(n.start).iter().any(|&t| t as f64 == pc) {
                    continue;
                }
                let prev = if i > 0 { notes[i - 1].midi } else { n.midi };
                let mut opts: Vec<f64> = [n.midi - 1.0, n.midi + 1.0].into_iter().filter(|m| in_scale(((m % 12.0) + 12.0) % 12.0)).collect();
                if !opts.is_empty() {
                    opts.sort_by(|a, b| ord((a - prev).abs() - (b - prev).abs()));
                    notes[i].midi = opts[0];
                }
            }
        }
    }

    let mut sorted_m: Vec<f64> = notes.iter().map(|n| n.midi).collect();
    sorted_m.sort_by(|a, b| ord(a - b));
    let (low_c, high_c) = if clef == Clef::F { (43.0, 55.0) } else { (64.0, 74.0) };
    let median = sorted_m.get(sorted_m.len() / 2).copied().unwrap_or((low_c + high_c) / 2.0);
    if clef == Clef::F {
        for n in &mut notes {
            while n.midi - median > 17.0 {
                n.midi -= 12.0;
            }
        }
    }
    let mut octave_shift = 0.0;
    while median + octave_shift * 12.0 < low_c {
        octave_shift += 1.0;
    }
    while median + octave_shift * 12.0 > high_c {
        octave_shift -= 1.0;
    }

    let mut last_chord = String::new();
    let measures = bars
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let syms: Vec<String> = split_space(&b.bar).into_iter().map(chord_symbol).collect();
            let all: Vec<SheetChord> = if syms.len() > 1 && syms[1] != syms[0] {
                vec![SheetChord { beat: 0.0, symbol: syms[0].clone() }, SheetChord { beat: bpb / 2.0, symbol: syms[1].clone() }]
            } else if !syms.is_empty() {
                vec![SheetChord { beat: 0.0, symbol: syms[0].clone() }]
            } else {
                vec![]
            };
            let chords: Vec<SheetChord> = all
                .into_iter()
                .filter(|c| {
                    let changed = c.symbol != last_chord;
                    last_chord = c.symbol.clone();
                    changed
                })
                .collect();
            let from = i as f64 * bpb;
            let to = from + bpb;
            let mut cuts: Vec<f64> = Vec::new();
            for c in [0.0, bpb].into_iter().chain(chords.iter().map(|c| c.beat)) {
                if !cuts.contains(&c) {
                    cuts.push(c);
                }
            }
            let mut spans: Vec<SheetEvent> = Vec::new();
            let mut at = 0.0;
            let mut push = |at: &mut f64, len: f64, midi: Option<f64>, tie_to_next: bool| {
                let mut s = *at;
                let e = *at + len;
                let mut marks: Vec<f64> = cuts.iter().copied().filter(|&c| c > s + 1e-6 && c < e - 1e-6).collect();
                marks.sort_by(|x, y| ord(x - y));
                marks.push(e);
                for &m in &marks {
                    let figs = figures(s, m - s, bpb, midi.is_none());
                    let mut bb = s;
                    for (k, &f) in figs.iter().enumerate() {
                        let last = m == e && k == figs.len() - 1;
                        let tie = midi.is_some() && (!last || tie_to_next);
                        spans.push(SheetEvent { beat: bb, length: f, midi, tie: if tie { Some(true) } else { None } });
                        bb += f;
                    }
                    s = m;
                }
                *at = e;
            };
            for n in &notes {
                if n.end <= from + 1e-6 || n.start >= to - 1e-6 {
                    continue;
                }
                let s = js_max(n.start, from) - from;
                let e = js_min(n.end, to) - from;
                if s > at + 1e-6 {
                    let len = s - at;
                    push(&mut at, len, None, false);
                }
                if e - s > 1e-6 {
                    push(&mut at, e - s, Some(n.midi + octave_shift * 12.0), n.end > to + 1e-6);
                }
            }
            if at < bpb - 1e-6 {
                let len = bpb - at;
                push(&mut at, len, None, false);
            }
            SheetMeasure { events: spans, chords }
        })
        .collect();
    LeadSheet { measures, beats_per_bar: bpb, octave_shift, clef }
}

/* ------------------------------------------------------------------ *
 *  MusicXML
 * ------------------------------------------------------------------ */

pub const XML_DIVISIONS: f64 = 4.0;

/// `XML_TYPE[dur]` (semicorcheas → figura y puntillo).
pub fn xml_type(dur: f64) -> Option<(&'static str, bool)> {
    Some(match dur {
        x if x == 16.0 => ("whole", false),
        x if x == 12.0 => ("half", true),
        x if x == 8.0 => ("half", false),
        x if x == 6.0 => ("quarter", true),
        x if x == 4.0 => ("quarter", false),
        x if x == 3.0 => ("eighth", true),
        x if x == 2.0 => ("eighth", false),
        x if x == 1.0 => ("16th", false),
        _ => return None,
    })
}

pub const XML_TYPE: [(i32, &str, bool); 8] =
    [(1, "16th", false), (2, "eighth", false), (3, "eighth", true), (4, "quarter", false), (6, "quarter", true), (8, "half", false), (12, "half", true), (16, "whole", false)];

pub const XML_KIND: [(&str, &str); 10] = [
    ("major", "major"),
    ("minor", "minor"),
    ("power", "power"),
    ("dim", "diminished"),
    ("aug", "augmented"),
    ("7", "dominant"),
    ("maj7", "major-seventh"),
    ("m7", "minor-seventh"),
    ("sus2", "suspended-second"),
    ("sus4", "suspended-fourth"),
];

pub fn xml_kind(t: &str) -> &'static str {
    XML_KIND.iter().find(|(k, _)| *k == t).map_or("major", |(_, v)| v)
}

pub fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

static ROOT_PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-G][#b]?").unwrap());

/// `symbol.replace(/^[A-G][#b]?/, '')`.
pub fn strip_root(symbol: &str) -> String {
    ROOT_PREFIX.replace(symbol, "").into_owned()
}

/// Lo que devuelve `keySpeller`: armadura, ortografía y octava escrita.
pub struct KeySpeller {
    pub fifths: i32,
    /// Alteración de la armadura por letra, en el orden en que TS la mete en su Map.
    pub signature: Vec<(Letter, i32)>,
    scale_notes: Vec<Note>,
    key: Option<Key>,
}

const SHARPS: [Letter; 7] = [Letter::F, Letter::C, Letter::G, Letter::D, Letter::A, Letter::E, Letter::B];

impl KeySpeller {
    pub fn new(key: Option<&Key>) -> Self {
        let fifths = key.map_or(0, key_signature);
        let mut signature = Vec::new();
        if fifths > 0 {
            for l in SHARPS.iter().take(fifths as usize) {
                signature.push((*l, 1));
            }
        }
        if fifths < 0 {
            for l in SHARPS.iter().rev().take((-fifths) as usize) {
                signature.push((*l, -1));
            }
        }
        KeySpeller { fifths, signature, scale_notes: key.map_or(vec![], |k| key_scale(k).notes), key: key.copied() }
    }
    pub fn sig(&self, l: Letter) -> i32 {
        self.signature.iter().find(|(x, _)| *x == l).map_or(0, |(_, a)| *a)
    }
    pub fn spell(&self, pc: i32) -> Note {
        if let Some(n) = self.scale_notes.iter().find(|x| chroma(x) == pc) {
            return *n;
        }
        let n = spell_pitch_class(pc, self.key.as_ref());
        if n.accidental == 0 {
            return n;
        }
        let sharp = spell_pitch_class(pc, None);
        let as_sharp = if sharp.accidental < 0 { Note { letter: Letter::at(sharp.letter.index() + 6), accidental: 1, octave: None } } else { sharp };
        let as_flat = if sharp.accidental < 0 { sharp } else { Note { letter: Letter::at(sharp.letter.index() + 1), accidental: -1, octave: None } };
        if self.fifths >= 0 {
            as_sharp
        } else {
            as_flat
        }
    }
    pub fn octave_of(&self, midi: f64, n: &Note) -> f64 {
        (midi / 12.0).floor() - 1.0
            + if n.letter == Letter::C && n.accidental < 0 {
                1.0
            } else if n.letter == Letter::B && n.accidental > 0 {
                -1.0
            } else {
                0.0
            }
    }
}

/// `midi % 12` de JS como clase de altura entera (el signo del dividendo se conserva).
pub fn js_pc(midi: f64) -> i32 {
    (midi % 12.0) as i32
}

pub fn accidental_name(a: i32) -> &'static str {
    if a == 0 {
        "natural"
    } else if a > 0 {
        if a > 1 {
            "double-sharp"
        } else {
            "sharp"
        }
    } else if a < -1 {
        "flat-flat"
    } else {
        "flat"
    }
}

fn mode_str(k: &Key) -> &'static str {
    if k.mode == Mode::Major {
        "major"
    } else {
        "minor"
    }
}

pub fn key_mode_tag(key: Option<&Key>) -> String {
    key.map_or(String::new(), |k| format!("<mode>{}</mode>", mode_str(k)))
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XmlOptions {
    pub title: String,
    #[serde(default)]
    pub key: Option<Key>,
    #[serde(default)]
    pub tempo: Option<f64>,
    #[serde(default)]
    pub part_name: Option<String>,
}

/// `if (options.tempo)`: 0 y NaN no cuentan.
pub fn tempo_of(o: &XmlOptions) -> Option<f64> {
    o.tempo.filter(|t| *t != 0.0 && !t.is_nan())
}

pub fn lead_sheet_xml(sheet: &LeadSheet, options: &XmlOptions) -> String {
    let key = options.key.as_ref();
    let sp = KeySpeller::new(key);
    let fifths = sp.fifths;
    let mut out: Vec<String> = Vec::new();
    out.push("<?xml version=\"1.0\" encoding=\"UTF-8\"?>".into());
    out.push("<!DOCTYPE score-partwise PUBLIC \"-//Recordare//DTD MusicXML 4.0 Partwise//EN\" \"http://www.musicxml.org/dtds/partwise.dtd\">".into());
    out.push("<score-partwise version=\"4.0\">".into());
    out.push(format!("<work><work-title>{}</work-title></work>", xml_escape(&options.title)));
    out.push(format!("<part-list><score-part id=\"P1\"><part-name>{}</part-name></score-part></part-list>", xml_escape(options.part_name.as_deref().unwrap_or("Voz"))));
    out.push("<part id=\"P1\">".into());
    for (mi, m) in sheet.measures.iter().enumerate() {
        out.push(format!("<measure number=\"{}\">", mi + 1));
        if mi == 0 {
            out.push(format!("<attributes><divisions>4</divisions><key><fifths>{fifths}</fifths>{}</key>", key_mode_tag(key)));
            let (sign, line) = if sheet.clef == Clef::F { ("F", 4) } else { ("G", 2) };
            out.push(format!("<time><beats>{}</beats><beat-type>4</beat-type></time><clef><sign>{sign}</sign><line>{line}</line></clef></attributes>", js_num_str(sheet.beats_per_bar)));
            if let Some(t) = tempo_of(options) {
                let r = js_num_str(js_round(t));
                out.push(format!("<direction placement=\"above\"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>{r}</per-minute></metronome></direction-type><sound tempo=\"{r}\"/></direction>"));
            }
        }
        let mut shown: Vec<(String, i32)> = Vec::new();
        let mut tied_from: Option<f64> = None;
        for e in &m.events {
            for c in &m.chords {
                if (c.beat - e.beat).abs() > 1e-6 {
                    continue;
                }
                let Some(ch) = parse_chord_symbol(&c.symbol) else { continue };
                let alter = if ch.root.accidental != 0 { format!("<root-alter>{}</root-alter>", ch.root.accidental) } else { String::new() };
                out.push(format!(
                    "<harmony print-frame=\"no\"><root><root-step>{}</root-step>{alter}</root><kind text=\"{}\">{}</kind></harmony>",
                    ch.root.letter.as_str(),
                    xml_escape(&strip_root(&c.symbol)),
                    xml_kind(&ch.kind)
                ));
            }
            let dur = js_round(e.length * XML_DIVISIONS);
            let (ty, dot) = xml_type(dur).unwrap_or(("16th", false));
            let dot_s = if dot { "<dot/>" } else { "" };
            let Some(midi) = e.midi else {
                out.push(format!("<note><rest/><duration>{}</duration><type>{ty}</type>{dot_s}</note>", js_num_str(dur)));
                tied_from = None;
                continue;
            };
            let n = sp.spell(js_pc(midi));
            let octave = sp.octave_of(midi, &n);
            let where_ = format!("{}{}", n.letter.as_str(), js_num_str(octave));
            let expected = shown.iter().find(|(w, _)| *w == where_).map_or_else(|| sp.sig(n.letter), |(_, a)| *a);
            let continuing = tied_from == Some(midi);
            let accidental = if !continuing && expected != n.accidental { Some(accidental_name(n.accidental)) } else { None };
            match shown.iter_mut().find(|(w, _)| *w == where_) {
                Some(s) => s.1 = n.accidental,
                None => shown.push((where_, n.accidental)),
            }
            let tie = e.tie.unwrap_or(false);
            let alter = if n.accidental != 0 { format!("<alter>{}</alter>", n.accidental) } else { String::new() };
            let ties = format!("{}{}", if continuing { "<tie type=\"stop\"/>" } else { "" }, if tie { "<tie type=\"start\"/>" } else { "" });
            let notations = if continuing || tie {
                format!("<notations>{}{}</notations>", if continuing { "<tied type=\"stop\"/>" } else { "" }, if tie { "<tied type=\"start\"/>" } else { "" })
            } else {
                String::new()
            };
            let acc = accidental.map_or(String::new(), |a| format!("<accidental>{a}</accidental>"));
            out.push(format!(
                "<note><pitch><step>{}</step>{alter}<octave>{}</octave></pitch><duration>{}</duration>{ties}<type>{ty}</type>{dot_s}{acc}{notations}</note>",
                n.letter.as_str(),
                js_num_str(octave),
                js_num_str(dur)
            ));
            tied_from = if tie { Some(midi) } else { None };
        }
        out.push("</measure>".into());
    }
    out.push("</part></score-partwise>".into());
    out.join("\n")
}
