//! Intervalos (theory/interval.ts): grados diatónicos + semitonos, para transponer con la ortografía correcta.
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::note::{js_trim, Letter, Note, Pitch};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Interval {
    pub steps: i32,
    pub semitones: i32,
}

pub fn interval(steps: i32, semitones: i32) -> Interval {
    Interval { steps, semitones }
}

const REFERENCE_SEMITONES: [i32; 8] = [0, 2, 4, 5, 7, 9, 11, 12];

fn is_perfect(simple: i32) -> bool {
    matches!(simple, 1 | 4 | 5 | 8)
}

fn quality_delta(q: &str, perfect: bool) -> Option<i32> {
    if perfect {
        match q {
            "P" => Some(0),
            "A" => Some(1),
            "AA" => Some(2),
            "d" => Some(-1),
            "dd" => Some(-2),
            _ => None,
        }
    } else {
        match q {
            "M" => Some(0),
            "m" => Some(-1),
            "A" => Some(1),
            "AA" => Some(2),
            "d" => Some(-2),
            "dd" => Some(-3),
            _ => None,
        }
    }
}

/// Número + calidad: (3,"M") = 3ª mayor. Error si la calidad no vale para ese número (como el throw de TS).
pub fn from_quality(number: i32, quality: &str) -> Result<Interval, String> {
    let sign = if number < 0 { -1 } else { 1 };
    let abs = number.abs();
    let steps = abs - 1;
    let octaves = steps.div_euclid(7);
    let simple = steps - octaves * 7 + 1;
    // En TS, REFERENCE_SEMITONES[-1] (número 0) es undefined y sale NaN; aquí, error.
    let r = REFERENCE_SEMITONES.get((simple - 1) as usize).ok_or("número de intervalo no válido")?;
    let reference = r + octaves * 12;
    let delta = quality_delta(quality, is_perfect(simple)).ok_or_else(|| format!("Calidad \"{quality}\" no válida para el número {number}"))?;
    Ok(Interval { steps: sign * steps, semitones: sign * (reference + delta) })
}

/// Para tablas de fórmulas fijas (siempre válidas).
pub fn fq(number: i32, quality: &str) -> Interval {
    from_quality(number, quality).expect("fórmula fija")
}

static INTERVAL_REGEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(-)?(P|M|m|A{1,2}|d{1,2})([0-9]+)$").unwrap());

/// "P5", "M3", "-m3"…
pub fn parse_interval(input: &str) -> Option<Interval> {
    let m = INTERVAL_REGEX.captures(js_trim(input))?;
    let number: i32 = m.get(3)?.as_str().parse().ok()?;
    let iv = from_quality(number, m.get(2)?.as_str()).ok()?;
    Some(if m.get(1).is_some() { negate_interval(&iv) } else { iv })
}

pub fn interval_number(iv: &Interval) -> i32 {
    iv.steps.abs() + 1
}

pub fn interval_quality(iv: &Interval) -> &'static str {
    let abs_steps = iv.steps.abs();
    let abs_semis = iv.semitones.abs();
    let octaves = abs_steps / 7;
    let simple = abs_steps - octaves * 7 + 1;
    let reference = REFERENCE_SEMITONES[(simple - 1) as usize] + octaves * 12;
    let delta = abs_semis - reference;
    if is_perfect(simple) {
        match delta {
            1 => "A",
            2 => "AA",
            -1 => "d",
            -2 => "dd",
            _ => "P",
        }
    } else {
        match delta {
            -1 => "m",
            1 => "A",
            2 => "AA",
            -2 => "d",
            -3 => "dd",
            _ => "M",
        }
    }
}

pub fn interval_name(iv: &Interval) -> String {
    let sign = if iv.steps < 0 || (iv.steps == 0 && iv.semitones < 0) { "-" } else { "" };
    format!("{sign}{}{}", interval_quality(iv), interval_number(iv))
}

pub fn negate_interval(iv: &Interval) -> Interval {
    Interval { steps: -iv.steps, semitones: -iv.semitones }
}

pub fn add_intervals(a: &Interval, b: &Interval) -> Interval {
    Interval { steps: a.steps + b.steps, semitones: a.semitones + b.semitones }
}

/// Transpone conservando la ortografía; con o sin octava.
pub fn transpose(n: &Note, iv: &Interval) -> Note {
    let raw = n.letter.index() + iv.steps;
    let octave_shift = raw.div_euclid(7);
    let new_letter = Letter::at(raw);
    if let Some(oct) = n.octave {
        let from = 12 * (oct + 1) + n.letter.semitones() + n.accidental;
        let target = from + iv.semitones;
        let new_octave = oct + octave_shift;
        let base = 12 * (new_octave + 1) + new_letter.semitones();
        return Note { letter: new_letter, accidental: target - base, octave: Some(new_octave) };
    }
    let target = n.letter.semitones() + n.accidental + iv.semitones;
    Note { letter: new_letter, accidental: target - new_letter.semitones() - octave_shift * 12, octave: None }
}

/// Intervalo dirigido de `a` a `b` (con octavas).
pub fn interval_between(a: &Pitch, b: &Pitch) -> Interval {
    let (ao, bo) = (a.octave_or_0(), b.octave_or_0());
    let steps = b.letter.index() + 7 * bo - (a.letter.index() + 7 * ao);
    let semitones = 12 * (bo + 1) + b.letter.semitones() + b.accidental - (12 * (ao + 1) + a.letter.semitones() + a.accidental);
    Interval { steps, semitones }
}

/// INTERVALS de TS.
pub fn intervals() -> Vec<(&'static str, Interval)> {
    [
        ("P1", 1, "P"),
        ("m2", 2, "m"),
        ("M2", 2, "M"),
        ("m3", 3, "m"),
        ("M3", 3, "M"),
        ("P4", 4, "P"),
        ("A4", 4, "A"),
        ("d5", 5, "d"),
        ("P5", 5, "P"),
        ("A5", 5, "A"),
        ("m6", 6, "m"),
        ("M6", 6, "M"),
        ("d7", 7, "d"),
        ("m7", 7, "m"),
        ("M7", 7, "M"),
        ("P8", 8, "P"),
    ]
    .into_iter()
    .map(|(k, n, q)| (k, fq(n, q)))
    .collect()
}
