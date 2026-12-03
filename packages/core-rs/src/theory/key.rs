//! Tonalidad (theory/key.ts) y círculo de quintas (theory/circle-of-fifths.ts).
use serde::{Deserialize, Serialize};

use super::chord::{chord, Chord};
use super::interval::{fq, transpose};
use super::note::{chroma, note_to_string, Letter, Note};
use super::scale::{scale, Scale};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Major,
    Minor,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Key {
    pub tonic: Note,
    pub mode: Mode,
}

pub fn key(tonic: &Note, mode: Mode) -> Key {
    Key { tonic: *tonic, mode }
}

fn base_fifths(l: Letter) -> i32 {
    match l {
        Letter::F => -1,
        Letter::C => 0,
        Letter::G => 1,
        Letter::D => 2,
        Letter::A => 3,
        Letter::E => 4,
        Letter::B => 5,
    }
}

pub fn fifths(n: &Note) -> i32 {
    base_fifths(n.letter) + n.accidental * 7
}

pub fn key_signature(k: &Key) -> i32 {
    match k.mode {
        Mode::Major => fifths(&k.tonic),
        Mode::Minor => fifths(&k.tonic) - 3,
    }
}

const SHARP_ORDER: [Letter; 7] = [Letter::F, Letter::C, Letter::G, Letter::D, Letter::A, Letter::E, Letter::B];
const FLAT_ORDER: [Letter; 7] = [Letter::B, Letter::E, Letter::A, Letter::D, Letter::G, Letter::C, Letter::F];

pub fn key_accidentals(k: &Key) -> Vec<Note> {
    let sig = key_signature(k);
    if sig > 0 {
        SHARP_ORDER.iter().take(sig as usize).map(|l| Note { letter: *l, accidental: 1, octave: None }).collect()
    } else if sig < 0 {
        FLAT_ORDER.iter().take((-sig) as usize).map(|l| Note { letter: *l, accidental: -1, octave: None }).collect()
    } else {
        vec![]
    }
}

pub fn key_scale(k: &Key) -> Scale {
    scale(&k.tonic, if k.mode == Mode::Major { "major" } else { "minor" }).expect("escala fija")
}

pub fn relative_key(k: &Key) -> Key {
    match k.mode {
        Mode::Major => Key { tonic: transpose(&k.tonic, &fq(-3, "m")), mode: Mode::Minor },
        Mode::Minor => Key { tonic: transpose(&k.tonic, &fq(3, "m")), mode: Mode::Major },
    }
}

pub fn parallel_key(k: &Key) -> Key {
    Key { tonic: k.tonic, mode: if k.mode == Mode::Major { Mode::Minor } else { Mode::Major } }
}

const MAJOR_TRIADS: [&str; 7] = ["major", "minor", "minor", "major", "major", "minor", "diminished"];
const MINOR_TRIADS: [&str; 7] = ["minor", "diminished", "major", "minor", "minor", "major", "major"];
const MAJOR_SEVENTHS: [&str; 7] = ["major7", "minor7", "minor7", "major7", "dominant7", "minor7", "halfDiminished7"];
const MINOR_SEVENTHS: [&str; 7] = ["minor7", "halfDiminished7", "major7", "minor7", "minor7", "major7", "dominant7"];

pub fn diatonic_chords(k: &Key, sevenths: bool) -> Vec<Chord> {
    let q = match (sevenths, k.mode) {
        (true, Mode::Major) => MAJOR_SEVENTHS,
        (true, Mode::Minor) => MINOR_SEVENTHS,
        (false, Mode::Major) => MAJOR_TRIADS,
        (false, Mode::Minor) => MINOR_TRIADS,
    };
    key_scale(k).notes.iter().enumerate().map(|(i, r)| chord(r, q[i]).expect("tipo fijo")).collect()
}

pub fn key_to_string(k: &Key) -> String {
    format!("{} {}", note_to_string(&k.tonic), if k.mode == Mode::Major { "mayor" } else { "menor" })
}

pub fn key_contains(k: &Key, n: &Note) -> bool {
    let c = chroma(n);
    key_scale(k).notes.iter().any(|x| chroma(x) == c)
}

/* ---------------- Círculo de quintas ---------------- */

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CirclePosition {
    pub index: i32,
    pub major: Key,
    pub minor: Key,
    pub signature: i32,
}

pub fn circle_of_fifths() -> Vec<CirclePosition> {
    let c = Note { letter: Letter::C, accidental: 0, octave: None };
    (0..12)
        .map(|i| {
            let steps = if i > 6 { -(12 - i) } else { i };
            let major = key(&fifths_away(&c, steps), Mode::Major);
            CirclePosition { index: i, minor: relative_key(&major), signature: key_signature(&major), major }
        })
        .collect()
}

pub fn fifths_away(from: &Note, n: i32) -> Note {
    let (up, down) = (fq(5, "P"), fq(-5, "P"));
    let mut r = *from;
    for _ in 0..n.unsigned_abs() {
        r = transpose(&r, if n > 0 { &up } else { &down });
    }
    r
}

pub fn position_of_key(k: &Key) -> Option<CirclePosition> {
    let sig = key_signature(k);
    circle_of_fifths().into_iter().find(|p| p.signature == sig)
}

#[derive(Clone, Debug, Serialize)]
pub struct NeighborKeys {
    pub dominant: Key,
    pub subdominant: Key,
    pub relative: Key,
}

pub fn neighbor_keys(k: &Key) -> NeighborKeys {
    NeighborKeys { dominant: key(&fifths_away(&k.tonic, 1), k.mode), subdominant: key(&fifths_away(&k.tonic, -1), k.mode), relative: relative_key(k) }
}

pub fn circle_distance(a: &Key, b: &Key) -> i32 {
    let d = (key_signature(a) - key_signature(b)).abs();
    d.min(12 - d)
}

pub fn circle_to_string() -> String {
    circle_of_fifths()
        .iter()
        .map(|p| format!("{} / {}m ({})", note_to_string(&p.major.tonic), note_to_string(&p.minor.tonic), p.signature))
        .collect::<Vec<_>>()
        .join("  |  ")
}
