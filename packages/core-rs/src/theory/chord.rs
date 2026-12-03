//! Acordes (theory/chord.ts): construcción, inversiones, cifrado y reconocimiento.
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::interval::{fq, transpose, Interval};
use super::note::{chroma, js_trim, note_to_ascii, note_to_string, Letter, Note, Pitch};

pub struct ChordTypeDef {
    pub key: &'static str,
    pub symbols: &'static [&'static str],
    pub label: &'static str,
    pub spec: &'static [(i32, &'static str)],
}

impl ChordTypeDef {
    pub fn intervals(&self) -> Vec<Interval> {
        self.spec.iter().map(|(n, q)| fq(*n, q)).collect()
    }
}

macro_rules! ct {
    ($k:expr, [$($s:expr),*], $l:expr, [$(($n:expr, $q:expr)),*]) => {
        ChordTypeDef { key: $k, symbols: &[$($s),*], label: $l, spec: &[$(($n, $q)),*] }
    };
}

/// CHORD_TYPES en el orden de TS.
pub const CHORD_TYPES: &[ChordTypeDef] = &[
    ct!("major", ["", "maj", "M"], "Mayor", [(1, "P"), (3, "M"), (5, "P")]),
    ct!("minor", ["m", "min", "-"], "Menor", [(1, "P"), (3, "m"), (5, "P")]),
    ct!("diminished", ["°", "dim", "o"], "Disminuido", [(1, "P"), (3, "m"), (5, "d")]),
    ct!("augmented", ["aug", "+"], "Aumentado", [(1, "P"), (3, "M"), (5, "A")]),
    ct!("sus2", ["sus2"], "Suspendido 2", [(1, "P"), (2, "M"), (5, "P")]),
    ct!("sus4", ["sus4", "sus"], "Suspendido 4", [(1, "P"), (4, "P"), (5, "P")]),
    ct!("power", ["5"], "Quinta (power chord)", [(1, "P"), (5, "P")]),
    ct!("major7", ["maj7", "M7", "△7"], "Mayor séptima", [(1, "P"), (3, "M"), (5, "P"), (7, "M")]),
    ct!("minor7", ["m7", "min7", "-7"], "Menor séptima", [(1, "P"), (3, "m"), (5, "P"), (7, "m")]),
    ct!("dominant7", ["7", "dom7"], "Séptima dominante", [(1, "P"), (3, "M"), (5, "P"), (7, "m")]),
    ct!("minorMajor7", ["mMaj7", "mM7", "m△7"], "Menor-mayor séptima", [(1, "P"), (3, "m"), (5, "P"), (7, "M")]),
    ct!("halfDiminished7", ["m7b5", "ø7", "ø"], "Semidisminuido", [(1, "P"), (3, "m"), (5, "d"), (7, "m")]),
    ct!("diminished7", ["dim7", "°7", "o7"], "Disminuido séptima", [(1, "P"), (3, "m"), (5, "d"), (7, "d")]),
    ct!("augmented7", ["aug7", "+7", "7#5"], "Aumentado séptima", [(1, "P"), (3, "M"), (5, "A"), (7, "m")]),
    ct!("major6", ["6", "maj6"], "Sexta mayor", [(1, "P"), (3, "M"), (5, "P"), (6, "M")]),
    ct!("minor6", ["m6", "min6"], "Sexta menor", [(1, "P"), (3, "m"), (5, "P"), (6, "M")]),
    ct!("dominant9", ["9"], "Novena dominante", [(1, "P"), (3, "M"), (5, "P"), (7, "m"), (9, "M")]),
    ct!("major9", ["maj9", "M9"], "Novena mayor", [(1, "P"), (3, "M"), (5, "P"), (7, "M"), (9, "M")]),
    ct!("minor9", ["m9", "min9"], "Novena menor", [(1, "P"), (3, "m"), (5, "P"), (7, "m"), (9, "M")]),
    ct!("add9", ["add9"], "Add 9", [(1, "P"), (3, "M"), (5, "P"), (9, "M")]),
    ct!("dominant11", ["11"], "Oncena", [(1, "P"), (3, "M"), (5, "P"), (7, "m"), (9, "M"), (11, "P")]),
    ct!("dominant13", ["13"], "Trecena", [(1, "P"), (3, "M"), (5, "P"), (7, "m"), (9, "M"), (13, "M")]),
];

pub fn chord_type(key: &str) -> Option<&'static ChordTypeDef> {
    CHORD_TYPES.iter().find(|d| d.key == key)
}

/// Símbolo → tipo, los más largos primero (orden estable, como Array.sort de JS).
static SYMBOL_TO_TYPE: LazyLock<Vec<(&'static str, &'static str)>> = LazyLock::new(|| {
    let mut v: Vec<(&str, &str)> = CHORD_TYPES.iter().flat_map(|d| d.symbols.iter().map(move |s| (*s, d.key))).collect();
    // JS compara .length en unidades UTF-16.
    v.sort_by_key(|(s, _)| std::cmp::Reverse(s.encode_utf16().count()));
    v
});

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Chord {
    pub root: Note,
    #[serde(rename = "type")]
    pub kind: String,
    pub notes: Vec<Note>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bass: Option<Note>,
}

pub fn chord(root: &Note, kind: &str) -> Result<Chord, String> {
    let def = chord_type(kind).ok_or_else(|| format!("Tipo de acorde desconocido: {kind}"))?;
    Ok(Chord { root: *root, kind: kind.into(), notes: def.intervals().iter().map(|iv| transpose(root, iv)).collect(), bass: None })
}

pub fn invert(c: &Chord, inversion: i32) -> Chord {
    let n = c.notes.len() as i32;
    let i = if n == 0 { 0 } else { inversion.rem_euclid(n) } as usize;
    if i == 0 {
        return Chord { root: c.root, kind: c.kind.clone(), notes: c.notes.clone(), bass: None };
    }
    let mut reordered = c.notes[i..].to_vec();
    reordered.extend_from_slice(&c.notes[..i]);
    Chord { root: c.root, kind: c.kind.clone(), bass: Some(reordered[0]), notes: reordered }
}

pub fn with_bass(c: &Chord, bass: &Note) -> Chord {
    Chord { bass: Some(*bass), ..c.clone() }
}

pub fn chord_symbol(c: &Chord) -> String {
    let sym = chord_type(&c.kind).map(|d| d.symbols[0]).unwrap_or("");
    let base = format!("{}{sym}", note_to_ascii(&c.root));
    match &c.bass {
        Some(b) if chroma(b) != chroma(&c.root) => format!("{base}/{}", note_to_ascii(b)),
        _ => base,
    }
}

pub fn chord_to_string(c: &Chord) -> String {
    format!("{} [{}]", chord_symbol(c), c.notes.iter().map(note_to_string).collect::<Vec<_>>().join(" "))
}

pub fn chord_label(c: &Chord) -> String {
    format!("{} {}", note_to_string(&c.root), chord_type(&c.kind).map(|d| d.label.to_string()).unwrap_or_else(|| c.kind.clone()))
}

static SYMBOL_REGEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([A-Ga-g])(#{1,2}|b{1,2}|♯{1,2}|♭{1,2})?(.*)$").unwrap());
static SHARPS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^#+$|^♯+$").unwrap());
static FLATS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^b+$|^♭+$").unwrap());

/// "Cmaj7", "F#m7b5", "Bb13", "G/B".
pub fn parse_chord_symbol(input: &str) -> Option<Chord> {
    let text = js_trim(input);
    let slash: Vec<&str> = text.split('/').collect();
    let m = SYMBOL_REGEX.captures(slash[0])?;
    let root = parse_root(m.get(1)?.as_str(), m.get(2).map(|x| x.as_str()));
    let quality = js_trim(m.get(3).map(|x| x.as_str()).unwrap_or(""));
    let type_key = if quality.is_empty() { Some("major") } else { SYMBOL_TO_TYPE.iter().find(|(s, _)| *s == quality).map(|(_, k)| *k) }?;
    let mut c = chord(&root, type_key).ok()?;
    if let Some(b) = slash.get(1).filter(|b| !b.is_empty()) {
        let mut it = b.chars();
        let first = it.next()?.to_uppercase().to_string();
        let bass = parse_root(&first, Some(it.as_str()));
        c = with_bass(&c, &bass);
    }
    Some(c)
}

/// parseRoot de TS: la letra no se valida (con «C/x» sale una nota de letra «X» que no existe); aquí se
/// conserva el caso común y una letra inválida cae en C.
fn parse_root(letter: &str, acc: Option<&str>) -> Note {
    let mut accidental = 0;
    if let Some(a) = acc.filter(|a| !a.is_empty()) {
        if SHARPS.is_match(a) {
            accidental = a.encode_utf16().count() as i32;
        } else if FLATS.is_match(a) {
            accidental = -(a.encode_utf16().count() as i32);
        }
    }
    let l = letter.chars().next().and_then(Letter::from_char).unwrap_or(Letter::C);
    Note { letter: l, accidental, octave: None }
}

/// Acordes que mejor describen un conjunto de notas, los más simples primero.
pub fn detect_chords(notes: &[Note]) -> Vec<Chord> {
    if notes.len() < 2 {
        return vec![];
    }
    let pcs = unique_chromas(notes);
    let mut matches: Vec<(Chord, usize)> = Vec::new();
    for root in notes {
        for def in CHORD_TYPES {
            let ivs = def.intervals();
            let built: Vec<Note> = ivs.iter().map(|iv| transpose(root, iv)).collect();
            if unique_chromas(&built) == pcs {
                matches.push((Chord { root: *root, kind: def.key.into(), notes: built, bass: None }, ivs.len()));
            }
        }
    }
    matches.sort_by_key(|m| m.1);
    matches.into_iter().map(|m| m.0).collect()
}

fn unique_chromas(notes: &[Note]) -> Vec<i32> {
    let mut v: Vec<i32> = notes.iter().map(chroma).collect();
    v.sort();
    v.dedup();
    v
}

#[derive(Clone, Debug, Serialize)]
pub struct ChordTypeInfo {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub label: &'static str,
    pub symbol: &'static str,
}

pub fn list_chord_types() -> Vec<ChordTypeInfo> {
    CHORD_TYPES.iter().map(|d| ChordTypeInfo { kind: d.key, label: d.label, symbol: d.symbols[0] }).collect()
}

/// Voicing ascendente desde una octava base.
pub fn voicing(c: &Chord, base_octave: i32) -> Vec<Pitch> {
    let mut out = Vec::new();
    let mut last = i64::MIN;
    for n in &c.notes {
        let mut oct = base_octave;
        let mut midi = (12 * (oct + 1) + chroma(n)) as i64;
        while midi <= last {
            oct += 1;
            midi = (12 * (oct + 1) + chroma(n)) as i64;
        }
        last = midi;
        out.push(n.with_octave(oct));
    }
    out
}
