//! Nota y altura (theory/note.ts + constants.ts).
//!
//! `Note` sin octava es una clase de altura con ortografía (F♯ ≠ G♭); con octava es una altura concreta
//! (en TS, `Pitch`). Aquí son el mismo tipo con `octave: Option`, igual que `isPitch` en TS.
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Letter {
    C,
    D,
    E,
    F,
    G,
    A,
    B,
}

pub const LETTERS: [Letter; 7] = [Letter::C, Letter::D, Letter::E, Letter::F, Letter::G, Letter::A, Letter::B];
pub const DEFAULT_TUNING_A4: f64 = 440.0;
pub const MIDI_A4: i32 = 69;
pub const MIDI_C4: i32 = 60;

impl Letter {
    /// Semitonos respecto a C (LETTER_SEMITONES).
    pub fn semitones(self) -> i32 {
        match self {
            Letter::C => 0,
            Letter::D => 2,
            Letter::E => 4,
            Letter::F => 5,
            Letter::G => 7,
            Letter::A => 9,
            Letter::B => 11,
        }
    }
    /// Índice diatónico C=0 … B=6 (LETTER_INDEX).
    pub fn index(self) -> i32 {
        self as i32
    }
    /// Letra con envoltura (letterAt).
    pub fn at(steps: i32) -> Letter {
        LETTERS[steps.rem_euclid(7) as usize]
    }
    pub fn from_char(c: char) -> Option<Letter> {
        Some(match c.to_ascii_uppercase() {
            'C' => Letter::C,
            'D' => Letter::D,
            'E' => Letter::E,
            'F' => Letter::F,
            'G' => Letter::G,
            'A' => Letter::A,
            'B' => Letter::B,
            _ => return None,
        })
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Letter::C => "C",
            Letter::D => "D",
            Letter::E => "E",
            Letter::F => "F",
            Letter::G => "G",
            Letter::A => "A",
            Letter::B => "B",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Note {
    pub letter: Letter,
    /// Alteración en semitonos: -2 doble bemol … +2 doble sostenido.
    pub accidental: i32,
    /// Octava científica (C4 = MIDI 60). `None` = clase de altura.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub octave: Option<i32>,
}

/// En TS, `Pitch` es una `Note` con octava.
pub type Pitch = Note;

pub fn note(letter: Letter, accidental: i32) -> Note {
    Note { letter, accidental, octave: None }
}

pub fn pitch(letter: Letter, accidental: i32, octave: i32) -> Pitch {
    Note { letter, accidental, octave: Some(octave) }
}

impl Note {
    pub fn is_pitch(&self) -> bool {
        self.octave.is_some()
    }
    /// La misma nota sin octava.
    pub fn pc(&self) -> Note {
        Note { octave: None, ..*self }
    }
    pub fn with_octave(&self, o: i32) -> Pitch {
        Note { octave: Some(o), ..*self }
    }
    pub fn octave_or_0(&self) -> i32 {
        self.octave.unwrap_or(0)
    }
}

static NOTE_REGEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([A-Ga-g])(#{1,2}|b{1,2}|x|♯{1,2}|♭{1,2}|𝄪|𝄫)?(-?[0-9]+)?$").unwrap());

/// Trim de JavaScript (espacios Unicode y BOM).
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// Espacio para `trim` y `\s` de JS: el de Unicode más BOM, sin U+0085 (que JS no cuenta).
pub fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// parseInt de JavaScript para un texto que ya es `-?\d+`.
fn parse_int(s: &str) -> i32 {
    s.parse::<i64>().map(|v| v.clamp(i32::MIN as i64, i32::MAX as i64) as i32).unwrap_or(0)
}

/// Parsea "C", "F#", "Gb", "Bbb", "C#4", "Eb3", "A♯5". `None` si no es válida.
pub fn parse_note(input: &str) -> Option<Note> {
    let m = NOTE_REGEX.captures(js_trim(input))?;
    let letter = Letter::from_char(m.get(1)?.as_str().chars().next()?)?;
    let acc = parse_accidental(m.get(2).map(|x| x.as_str()));
    Some(Note { letter, accidental: acc, octave: m.get(3).map(|o| parse_int(o.as_str())) })
}

fn parse_accidental(token: Option<&str>) -> i32 {
    match token.unwrap_or("") {
        "#" | "♯" => 1,
        "##" | "x" | "♯♯" | "𝄪" => 2,
        "b" | "♭" => -1,
        "bb" | "♭♭" | "𝄫" => -2,
        _ => 0,
    }
}

/// Clase de altura 0–11 (C=0).
pub fn chroma(n: &Note) -> i32 {
    (n.letter.semitones() + n.accidental).rem_euclid(12)
}

/// MIDI de una altura (C4 = 60). Sin octava, como en TS con `octave` indefinido, sale NaN: aquí se usa 0.
pub fn to_midi(p: &Pitch) -> i32 {
    12 * (p.octave_or_0() + 1) + p.letter.semitones() + p.accidental
}

pub fn to_frequency(p: &Pitch, tuning: f64) -> f64 {
    tuning * 2f64.powf((to_midi(p) - MIDI_A4) as f64 / 12.0)
}

const PC_SHARP: [(Letter, i32); 12] = [
    (Letter::C, 0),
    (Letter::C, 1),
    (Letter::D, 0),
    (Letter::D, 1),
    (Letter::E, 0),
    (Letter::F, 0),
    (Letter::F, 1),
    (Letter::G, 0),
    (Letter::G, 1),
    (Letter::A, 0),
    (Letter::A, 1),
    (Letter::B, 0),
];

const PC_FLAT: [(Letter, i32); 12] = [
    (Letter::C, 0),
    (Letter::D, -1),
    (Letter::D, 0),
    (Letter::E, -1),
    (Letter::E, 0),
    (Letter::F, 0),
    (Letter::G, -1),
    (Letter::G, 0),
    (Letter::A, -1),
    (Letter::A, 0),
    (Letter::B, -1),
    (Letter::B, 0),
];

/// Altura desde un MIDI con ortografía de sostenidos o bemoles.
pub fn from_midi(midi: i32, use_flats: bool) -> Pitch {
    let pc = midi.rem_euclid(12) as usize;
    let octave = midi.div_euclid(12) - 1;
    let (letter, accidental) = if use_flats { PC_FLAT[pc] } else { PC_SHARP[pc] };
    Note { letter, accidental, octave: Some(octave) }
}

/// Spelling de una clase de altura (sin octava).
pub fn spell_pc(pc: i32, use_flats: bool) -> Note {
    let (letter, accidental) = if use_flats { PC_FLAT[pc.rem_euclid(12) as usize] } else { PC_SHARP[pc.rem_euclid(12) as usize] };
    note(letter, accidental)
}

fn symbol(acc: i32) -> Option<&'static str> {
    Some(match acc {
        -2 => "𝄫",
        -1 => "♭",
        0 => "",
        1 => "♯",
        2 => "𝄪",
        _ => return None,
    })
}

fn ascii(acc: i32) -> Option<&'static str> {
    Some(match acc {
        -2 => "bb",
        -1 => "b",
        0 => "",
        1 => "#",
        2 => "##",
        _ => return None,
    })
}

fn alt_fallback(acc: i32) -> String {
    if acc > 0 {
        "#".repeat(acc as usize)
    } else if acc < 0 {
        "b".repeat((-acc) as usize)
    } else {
        String::new()
    }
}

/// Texto con símbolos Unicode (♯ ♭).
pub fn note_to_string(n: &Note) -> String {
    let acc = symbol(n.accidental).map(String::from).unwrap_or_else(|| alt_fallback(n.accidental));
    let oct = n.octave.map(|o| o.to_string()).unwrap_or_default();
    format!("{}{acc}{oct}", n.letter.as_str())
}

/// Texto ASCII (#, b).
pub fn note_to_ascii(n: &Note) -> String {
    let acc = ascii(n.accidental).map(String::from).unwrap_or_else(|| alt_fallback(n.accidental));
    let oct = n.octave.map(|o| o.to_string()).unwrap_or_default();
    format!("{}{acc}{oct}", n.letter.as_str())
}

pub fn is_enharmonic(a: &Note, b: &Note) -> bool {
    chroma(a) == chroma(b)
}

pub fn is_same_note(a: &Note, b: &Note) -> bool {
    if a.letter != b.letter || a.accidental != b.accidental {
        return false;
    }
    match (a.octave, b.octave) {
        (Some(x), Some(y)) => x == y,
        _ => true,
    }
}

pub fn letter_index(n: &Note) -> i32 {
    n.letter.index()
}

pub fn letter_at(steps: i32) -> Letter {
    Letter::at(steps)
}
