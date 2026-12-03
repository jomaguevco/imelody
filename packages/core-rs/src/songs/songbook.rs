//! Cancionero (songs/songbook.ts): los datos se vuelcan desde TS a `datos/songbook.json`
//! (`node paridad/datos.mjs`); aquí solo va la lógica que construye y transforma canciones.
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::chord_sheet::js_re;
use crate::score::musicxml::{js_num_str, js_number};
use crate::theory::chord::{parse_chord_symbol, Chord};
use crate::theory::note::{from_midi, js_space, js_trim, Pitch};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SongbookSection {
    pub name: String,
    /// Un compás por elemento; varios acordes en un compás se reparten a partes iguales.
    pub bars: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongbookEntry {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<f64>,
    #[serde(default)]
    pub genre: String,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub tempo: f64,
    #[serde(default)]
    pub beats: f64,
    #[serde(default)]
    pub difficulty: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capo: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strum: Option<String>,
    pub sections: Vec<SongbookSection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub melody: Option<String>,
    #[serde(default)]
    pub good_for: Vec<String>,
    #[serde(default)]
    pub public_domain: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tip: Option<String>,
}

pub static SONGBOOK: LazyLock<Vec<SongbookEntry>> =
    LazyLock::new(|| serde_json::from_str(include_str!("../datos/songbook.json")).expect("cancionero"));

/// `s.split(/\s+/).filter(Boolean)`.
pub(crate) fn words(s: &str) -> Vec<&str> {
    s.split(js_space).filter(|w| !w.is_empty()).collect()
}

/// `[...new Set(v)]`.
pub(crate) fn unique(v: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for s in v {
        if !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

/* ---------------- Canciones propias ---------------- */

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ParsedSections {
    pub sections: Vec<SongbookSection>,
    pub invalid: Vec<String>,
}

static REPEAT_RE: LazyLock<Regex> = LazyLock::new(|| js_re(r"(?i)\s*[x×](\d+)\s*$"));

/// Lee secciones escritas a mano: una por línea, "Nombre: C G | Am F | ...".
pub fn parse_sections_text(text: &str) -> ParsedSections {
    let mut sections: Vec<SongbookSection> = vec![];
    let mut invalid: Vec<String> = vec![];
    for raw in text.split('\n') {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        let mut line = js_trim(raw).to_string();
        if line.is_empty() {
            continue;
        }
        let mut repeat = 1.0;
        if let Some(rep) = REPEAT_RE.captures(&line) {
            repeat = js_number(&rep[1]);
            let at = rep.get(0).unwrap().start();
            line = js_trim(&line[..at]).to_string();
        }
        let colon = line.find(':').filter(|c| *c > 0);
        let name = match colon {
            Some(c) => js_trim(&line[..c]).to_string(),
            None => format!("Parte {}", sections.len() + 1),
        };
        let body = match colon {
            Some(c) => &line[c + 1..],
            None => &line[..],
        };
        let bars: Vec<String> = body.split('|').map(|b| words(js_trim(b)).join(" ")).filter(|b| !b.is_empty()).collect();
        for bar in &bars {
            for sym in bar.split(' ') {
                if parse_chord_symbol(sym).is_none() {
                    invalid.push(sym.to_string());
                }
            }
        }
        if !bars.is_empty() {
            sections.push(SongbookSection { name, bars, repeat: (repeat > 1.0).then_some(repeat) });
        }
    }
    ParsedSections { sections, invalid: unique(invalid) }
}

/// Lo contrario: secciones como texto editable.
pub fn sections_to_text(sections: &[SongbookSection]) -> String {
    sections
        .iter()
        .map(|s| {
            let rep = match s.repeat {
                Some(r) if r > 1.0 => format!(" x{}", js_num_str(r)),
                _ => String::new(),
            };
            format!("{}: {}{rep}", s.name, s.bars.join(" | "))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChordTime {
    pub start: f64,
    pub end: f64,
    pub symbol: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TimedBar {
    pub start: f64,
    pub end: f64,
    pub bar: String,
}

/// Compases a partir de acordes con tiempo, agrupados de 8 en 8.
pub fn bars_from_chord_times(segments: &[ChordTime], bpm: f64, beats: f64) -> Vec<SongbookSection> {
    let bars: Vec<String> = timed_bars(segments, bpm, beats).into_iter().map(|b| b.bar).collect();
    bars.chunks(8)
        .enumerate()
        .map(|(k, c)| {
            let i = k * 8;
            SongbookSection { name: format!("Compases {}–{}", i + 1, bars.len().min(i + 8)), bars: c.to_vec(), repeat: None }
        })
        .collect()
}

/// Los compases de un audio con su momento: cada uno, el acorde más fuerte de cada mitad.
pub fn timed_bars(segments: &[ChordTime], bpm: f64, beats: f64) -> Vec<TimedBar> {
    if segments.is_empty() {
        return vec![];
    }
    let bar_seconds = (60.0 / bpm) * beats;
    if !(bar_seconds > 0.0) || !bar_seconds.is_finite() {
        return vec![];
    }
    let first = segments[0].start;
    let last = segments[segments.len() - 1].end;
    // Math.max(1, Math.ceil(NaN)) es NaN y el bucle no corre.
    let count = ((last - first) / bar_seconds).ceil();
    let count = if count.is_nan() { 0.0 } else { count.max(1.0) };
    let strongest = |from: f64, to: f64| -> Option<&str> {
        let mut best: Option<&str> = None;
        let mut most = 0.0;
        for s in segments {
            let overlap = to.min(s.end) - from.max(s.start);
            if overlap > most {
                most = overlap;
                best = Some(&s.symbol);
            }
        }
        if most >= (to - from) * 0.25 {
            best
        } else {
            None
        }
    };
    let mut bars = vec![];
    let mut previous = String::new();
    let mut b = 0.0;
    while b < count {
        let from = first + b * bar_seconds;
        b += 1.0;
        let h0 = strongest(from, from + bar_seconds / 2.0);
        let h1 = strongest(from + bar_seconds / 2.0, from + bar_seconds);
        let a = h0.or(h1).map(str::to_string).unwrap_or_else(|| previous.clone());
        let c = h1.map(str::to_string).unwrap_or_else(|| a.clone());
        let bar = if !a.is_empty() && !c.is_empty() && a != c {
            format!("{a} {c}")
        } else if !a.is_empty() {
            a.clone()
        } else {
            c.clone()
        };
        if bar.is_empty() {
            continue;
        }
        bars.push(TimedBar { start: from, end: from + bar_seconds, bar });
        previous = if c.is_empty() { a } else { c };
    }
    bars
}

/// Los acordes de una canción, en orden, sin repetir seguidos.
pub fn song_chords(song: &SongbookEntry) -> Vec<Chord> {
    let mut out: Vec<Chord> = vec![];
    for s in &song.sections {
        for bar in &s.bars {
            for sym in words(bar) {
                if let Some(c) = parse_chord_symbol(sym) {
                    let same = out.last().is_some_and(|l| l.kind == c.kind && l.root.letter == c.root.letter && l.root.accidental == c.root.accidental);
                    if !same {
                        out.push(c);
                    }
                }
            }
        }
    }
    out
}

/// Todos los acordes distintos de una canción.
pub fn song_chord_symbols(song: &SongbookEntry) -> Vec<String> {
    unique(song.sections.iter().flat_map(|s| s.bars.iter().flat_map(|b| words(b).into_iter().map(str::to_string))))
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SongBarChord {
    pub symbol: String,
    pub start: f64,
    pub beats: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SongBar {
    pub index: usize,
    pub section: String,
    pub start: f64,
    pub chords: Vec<SongBarChord>,
}

/// Los compases tal como se tocan (repeticiones incluidas), con el tiempo de cada acorde.
pub fn song_timeline(song: &SongbookEntry) -> Vec<SongBar> {
    let mut out: Vec<SongBar> = vec![];
    let mut start = 0.0;
    for s in &song.sections {
        let mut r = 0.0;
        while r < s.repeat.unwrap_or(1.0) {
            r += 1.0;
            for bar in &s.bars {
                let symbols = words(bar);
                let beats = song.beats / symbols.len() as f64;
                let chords = symbols.iter().enumerate().map(|(k, sym)| SongBarChord { symbol: sym.to_string(), start: start + k as f64 * beats, beats }).collect();
                out.push(SongBar { index: out.len(), section: s.name.clone(), start, chords });
                start += song.beats;
            }
        }
    }
    out
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SongMelodyNote {
    pub pitch: Pitch,
    pub start: f64,
    pub duration: f64,
    pub midi: i32,
    pub bar: usize,
}

static NOTE_RE: LazyLock<Regex> = LazyLock::new(|| js_re(r"^([A-G])(#|b)?(-?\d)$"));

fn pc(letter: &str) -> i32 {
    match letter {
        "C" => 0,
        "D" => 2,
        "E" => 4,
        "F" => 5,
        "G" => 7,
        "A" => 9,
        _ => 11,
    }
}

/// Notas de la melodía (en negras desde el principio), o [] si la canción no la tiene.
pub fn song_melody(song: &SongbookEntry) -> Result<Vec<SongMelodyNote>, String> {
    let Some(melody) = song.melody.as_deref().filter(|m| !m.is_empty()) else {
        return Ok(vec![]);
    };
    let mut out = vec![];
    let mut t = 0.0;
    for (b, bar) in melody.split('|').enumerate() {
        for token in words(js_trim(bar)) {
            let mut parts = token.split(':');
            let name = parts.next().unwrap_or("");
            let dur = parts.next().filter(|d| !d.is_empty());
            let duration = dur.map_or(1.0, js_number);
            if name != "R" {
                let m = NOTE_RE.captures(name).ok_or_else(|| format!("Nota no válida en \"{}\": {token}", song.title))?;
                let octave: i32 = m[3].parse().unwrap();
                let acc = match m.get(2).map(|x| x.as_str()) {
                    Some("#") => 1,
                    Some("b") => -1,
                    _ => 0,
                };
                let midi = (octave + 1) * 12 + pc(&m[1]) + acc;
                out.push(SongMelodyNote { pitch: from_midi(midi, false), start: t, duration, midi, bar: b });
            }
            t += duration;
        }
    }
    Ok(out)
}
