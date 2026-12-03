//! Números romanos (theory/roman-numeral.ts) y armonía funcional (theory/harmony.ts).
use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

use super::chord::{chord, chord_type, voicing, Chord};
use super::interval::{transpose, Interval};
use super::key::{diatonic_chords, fifths_away, key, key_scale, parallel_key, Key, Mode};
use super::note::{chroma, js_trim, to_midi, Note};

fn roman_degree(s: &str) -> Option<i32> {
    Some(match s {
        "I" => 1,
        "II" => 2,
        "III" => 3,
        "IV" => 4,
        "V" => 5,
        "VI" => 6,
        "VII" => 7,
        _ => return None,
    })
}

const DEGREE_TO_ROMAN: [&str; 7] = ["I", "II", "III", "IV", "V", "VI", "VII"];

const SUFFIX_TO_TYPE: &[(&str, &str)] = &[
    ("maj7", "major7"),
    ("M7", "major7"),
    ("m7b5", "halfDiminished7"),
    ("ø7", "halfDiminished7"),
    ("ø", "halfDiminished7"),
    ("dim7", "diminished7"),
    ("°7", "diminished7"),
    ("o7", "diminished7"),
    ("m7", "minor7"),
    ("7", "dominant7"),
    ("6", "major6"),
    ("sus4", "sus4"),
    ("sus2", "sus2"),
    ("dim", "diminished"),
    ("°", "diminished"),
    ("o", "diminished"),
    ("aug", "augmented"),
    ("+", "augmented"),
];

static ROMAN_REGEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(b{1,2}|#{1,2}|♭{1,2}|♯{1,2})?([ivIV]+)(.*)$").unwrap());
static ROMAN_PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(b{1,2}|#{1,2}|♭{1,2}|♯{1,2})?([ivIV]+)").unwrap());
static FLATS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^b+$|^♭+$").unwrap());
static SHARPS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^#+$|^♯+$").unwrap());

/// "V7" en Do mayor = G7; "bVII" = Bb; "V/V" = D.
pub fn chord_from_roman(k: &Key, roman: &str) -> Option<Chord> {
    let text = js_trim(roman);
    let slash: Vec<&str> = text.split('/').collect();
    if slash.len() == 2 {
        let target = degree_root(k, js_trim(slash[1]))?;
        return chord_from_roman(&key(&target, Mode::Major), js_trim(slash[0]));
    }
    let m = ROMAN_REGEX.captures(text)?;
    let acc = parse_accidental_prefix(m.get(1).map(|x| x.as_str()));
    let core = m.get(2)?.as_str();
    let suffix = js_trim(m.get(3).map(|x| x.as_str()).unwrap_or(""));
    let degree = roman_degree(&core.to_uppercase())?;
    let is_lower = core == core.to_lowercase();
    let mut root = scale_degree_root(k, degree);
    if acc != 0 {
        root = transpose(&root, &Interval { steps: 0, semitones: acc });
    }
    chord(&root, resolve_type(suffix, is_lower)).ok()
}

fn resolve_type(suffix: &str, is_lower: bool) -> &'static str {
    if is_lower {
        let m = match suffix {
            "7" => Some("minor7"),
            "6" => Some("minor6"),
            "9" => Some("minor9"),
            "maj7" | "(maj7)" | "M7" => Some("minorMajor7"),
            _ => None,
        };
        if let Some(t) = m {
            return t;
        }
    }
    if !suffix.is_empty() {
        let more = match suffix {
            "9" => Some("dominant9"),
            "maj9" => Some("major9"),
            "add9" => Some("add9"),
            "11" => Some("dominant11"),
            "13" => Some("dominant13"),
            "7+" => Some("augmented7"),
            "5" => Some("power"),
            _ => None,
        };
        if let Some(t) = more {
            return t;
        }
        if let Some((_, t)) = SUFFIX_TO_TYPE.iter().find(|(s, _)| *s == suffix) {
            return t;
        }
    }
    if is_lower {
        "minor"
    } else {
        "major"
    }
}

/// Raíz de un grado, siempre sobre la escala MAYOR de la tónica.
fn scale_degree_root(k: &Key, degree: i32) -> Note {
    let base = if k.mode == Mode::Major { *k } else { key(&k.tonic, Mode::Major) };
    let notes = key_scale(&base).notes;
    notes[((degree - 1) as usize) % notes.len()]
}

fn degree_root(k: &Key, roman: &str) -> Option<Note> {
    let m = ROMAN_PREFIX.captures(roman)?;
    let degree = roman_degree(&m.get(2)?.as_str().to_uppercase())?;
    let mut root = scale_degree_root(k, degree);
    let acc = parse_accidental_prefix(m.get(1).map(|x| x.as_str()));
    if acc != 0 {
        root = transpose(&root, &Interval { steps: 0, semitones: acc });
    }
    Some(root)
}

fn parse_accidental_prefix(t: Option<&str>) -> i32 {
    let Some(t) = t.filter(|t| !t.is_empty()) else { return 0 };
    let n = t.encode_utf16().count() as i32;
    if FLATS.is_match(t) {
        -n
    } else if SHARPS.is_match(t) {
        n
    } else {
        0
    }
}

/// Cifrado romano de un acorde en una tonalidad.
pub fn roman_numeral_of(k: &Key, c: &Chord) -> String {
    let base = if k.mode == Mode::Major { *k } else { key(&k.tonic, Mode::Major) };
    let notes = key_scale(&base).notes;
    let rc = chroma(&c.root);
    let mut idx = notes.iter().position(|n| chroma(n) == rc);
    let mut acc = String::new();
    if idx.is_none() {
        match notes.iter().position(|n| n.letter == c.root.letter) {
            Some(b) => {
                idx = Some(b);
                let diff = chroma(&c.root) - chroma(&notes[b]);
                // ((diff + 6) % 12) - 6 con el % de JS (signo del dividendo).
                let norm = (diff + 6) % 12 - 6;
                acc = if norm < 0 { "b".repeat((-norm) as usize) } else { "#".repeat(norm as usize) };
            }
            None => return "?".into(),
        }
    }
    let degree = idx.unwrap() + 1;
    let t = c.kind.as_str();
    let minor_like = t == "minor" || t.starts_with("minor") || t == "halfDiminished7";
    let mut numeral = DEGREE_TO_ROMAN[degree - 1].to_string();
    if minor_like || t == "diminished" || t == "diminished7" {
        numeral = numeral.to_lowercase();
    }
    format!("{acc}{numeral}{}", quality_suffix(t))
}

fn quality_suffix(t: &str) -> &'static str {
    match t {
        "major" | "minor" => "",
        "diminished" => "°",
        "augmented" => "+",
        "dominant7" => "7",
        "major7" => "maj7",
        "minor7" => "7",
        "halfDiminished7" => "ø7",
        "diminished7" => "°7",
        _ => chord_type(t).map(|d| d.symbols[0]).unwrap_or(""),
    }
}

pub fn progression_from_romans(k: &Key, romans: &[String]) -> Vec<Chord> {
    romans.iter().filter_map(|r| chord_from_roman(k, r)).collect()
}

pub fn romans_from_progression(k: &Key, chords: &[Chord]) -> Vec<String> {
    chords.iter().map(|c| roman_numeral_of(k, c)).collect()
}

/* ---------------- Armonía funcional ---------------- */

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TonalFunction {
    Tonic,
    Subdominant,
    Dominant,
    Other,
}

impl TonalFunction {
    pub fn as_str(self) -> &'static str {
        match self {
            TonalFunction::Tonic => "tonic",
            TonalFunction::Subdominant => "subdominant",
            TonalFunction::Dominant => "dominant",
            TonalFunction::Other => "other",
        }
    }
}

fn function_by_degree(mode: Mode, degree: usize) -> TonalFunction {
    use TonalFunction::*;
    let major = [Tonic, Subdominant, Tonic, Subdominant, Dominant, Tonic, Dominant];
    let minor = [Tonic, Subdominant, Tonic, Subdominant, Dominant, Subdominant, Dominant];
    let t = if mode == Mode::Major { major } else { minor };
    t.get(degree - 1).copied().unwrap_or(Other)
}

pub fn chord_function(k: &Key, c: &Chord) -> TonalFunction {
    let rc = chroma(&c.root);
    match diatonic_chords(k, false).iter().position(|d| chroma(&d.root) == rc) {
        Some(i) => function_by_degree(k.mode, i + 1),
        None => TonalFunction::Other,
    }
}

pub fn harmonize_note(k: &Key, n: &Note, sevenths: bool) -> Vec<Chord> {
    let c = chroma(n);
    diatonic_chords(k, sevenths).into_iter().filter(|ch| ch.notes.iter().any(|x| chroma(x) == c)).collect()
}

pub fn harmonize_melody(k: &Key, melody: &[Note], sevenths: bool) -> Vec<Chord> {
    let mut out = Vec::new();
    let mut prev: Option<Chord> = None;
    for n in melody {
        let options = harmonize_note(k, n, sevenths);
        if options.is_empty() {
            if let Some(p) = &prev {
                out.push(p.clone());
            }
            continue;
        }
        let next = match &prev {
            None => options.iter().find(|o| chord_function(k, o) == TonalFunction::Tonic).cloned().unwrap_or_else(|| options[0].clone()),
            Some(p) => {
                // reduce de JS: se queda con `best` salvo que `cur` sea estrictamente menor.
                let mut best = options[0].clone();
                for cur in &options[1..] {
                    if voice_leading_distance(p, cur) < voice_leading_distance(p, &best) {
                        best = cur.clone();
                    }
                }
                best
            }
        };
        out.push(next.clone());
        prev = Some(next);
    }
    out
}

pub fn borrowed_chords(k: &Key) -> Vec<Chord> {
    let own: HashSet<String> = diatonic_chords(k, false).iter().map(|c| format!("{}:{}", chroma(&c.root), c.kind)).collect();
    diatonic_chords(&parallel_key(k), false).into_iter().filter(|c| !own.contains(&format!("{}:{}", chroma(&c.root), c.kind))).collect()
}

#[derive(Clone, Debug, Serialize)]
pub struct SecondaryDominant {
    pub target: Chord,
    pub dominant: Chord,
}

pub fn secondary_dominants(k: &Key) -> Vec<SecondaryDominant> {
    diatonic_chords(k, false)
        .into_iter()
        .enumerate()
        .filter(|(i, t)| *i != 0 && t.kind != "diminished")
        .map(|(_, target)| SecondaryDominant { dominant: chord(&fifths_away(&target.root, 1), "dominant7").expect("tipo fijo"), target })
        .collect()
}

pub fn voice_leading_distance(a: &Chord, b: &Chord) -> i32 {
    let va: Vec<i32> = voicing(a, 4).iter().map(to_midi).collect();
    let vb: Vec<i32> = voicing(b, 4).iter().map(to_midi).collect();
    vb.iter()
        .map(|n| {
            va.iter().fold(6, |best, r| {
                let s = (n - r).rem_euclid(12);
                best.min(s.min(12 - s))
            })
        })
        .sum()
}
