//! Escalas y modos (theory/scale.ts).
use serde::{Deserialize, Serialize};

use super::interval::{fq, transpose, Interval};
use super::note::{chroma, note_to_string, Note};

type Spec = &'static [(i32, &'static str)];

/// Fórmulas en el orden de TS (Object.keys).
pub const SCALE_FORMULAS: &[(&str, Spec)] = &[
    ("major", &[(1, "P"), (2, "M"), (3, "M"), (4, "P"), (5, "P"), (6, "M"), (7, "M")]),
    ("ionian", &[(1, "P"), (2, "M"), (3, "M"), (4, "P"), (5, "P"), (6, "M"), (7, "M")]),
    ("dorian", &[(1, "P"), (2, "M"), (3, "m"), (4, "P"), (5, "P"), (6, "M"), (7, "m")]),
    ("phrygian", &[(1, "P"), (2, "m"), (3, "m"), (4, "P"), (5, "P"), (6, "m"), (7, "m")]),
    ("lydian", &[(1, "P"), (2, "M"), (3, "M"), (4, "A"), (5, "P"), (6, "M"), (7, "M")]),
    ("mixolydian", &[(1, "P"), (2, "M"), (3, "M"), (4, "P"), (5, "P"), (6, "M"), (7, "m")]),
    ("aeolian", &[(1, "P"), (2, "M"), (3, "m"), (4, "P"), (5, "P"), (6, "m"), (7, "m")]),
    ("minor", &[(1, "P"), (2, "M"), (3, "m"), (4, "P"), (5, "P"), (6, "m"), (7, "m")]),
    ("locrian", &[(1, "P"), (2, "m"), (3, "m"), (4, "P"), (5, "d"), (6, "m"), (7, "m")]),
    ("harmonicMinor", &[(1, "P"), (2, "M"), (3, "m"), (4, "P"), (5, "P"), (6, "m"), (7, "M")]),
    ("melodicMinor", &[(1, "P"), (2, "M"), (3, "m"), (4, "P"), (5, "P"), (6, "M"), (7, "M")]),
    ("harmonicMajor", &[(1, "P"), (2, "M"), (3, "M"), (4, "P"), (5, "P"), (6, "m"), (7, "M")]),
    ("majorPentatonic", &[(1, "P"), (2, "M"), (3, "M"), (5, "P"), (6, "M")]),
    ("minorPentatonic", &[(1, "P"), (3, "m"), (4, "P"), (5, "P"), (7, "m")]),
    ("bluesMinor", &[(1, "P"), (3, "m"), (4, "P"), (5, "d"), (5, "P"), (7, "m")]),
    ("bluesMajor", &[(1, "P"), (2, "M"), (3, "m"), (3, "M"), (5, "P"), (6, "M")]),
    ("wholeTone", &[(1, "P"), (2, "M"), (3, "M"), (4, "A"), (5, "A"), (7, "m")]),
    ("chromatic", &[]),
    ("diminishedWH", &[(1, "P"), (2, "M"), (3, "m"), (4, "P"), (5, "d"), (6, "m"), (6, "M"), (7, "M")]),
    ("diminishedHW", &[(1, "P"), (2, "m"), (3, "m"), (3, "M"), (4, "A"), (5, "P"), (6, "M"), (7, "m")]),
    ("lydianDominant", &[(1, "P"), (2, "M"), (3, "M"), (4, "A"), (5, "P"), (6, "M"), (7, "m")]),
    ("altered", &[(1, "P"), (2, "m"), (3, "m"), (3, "M"), (5, "d"), (6, "m"), (7, "m")]),
    ("phrygianDominant", &[(1, "P"), (2, "m"), (3, "M"), (4, "P"), (5, "P"), (6, "m"), (7, "m")]),
    ("hungarianMinor", &[(1, "P"), (2, "M"), (3, "m"), (4, "A"), (5, "P"), (6, "m"), (7, "M")]),
];

pub const SCALE_LABELS: &[(&str, &str)] = &[
    ("major", "Mayor (jónico)"),
    ("ionian", "Jónico"),
    ("dorian", "Dórico"),
    ("phrygian", "Frigio"),
    ("lydian", "Lidio"),
    ("mixolydian", "Mixolidio"),
    ("aeolian", "Eólico"),
    ("minor", "Menor natural"),
    ("locrian", "Locrio"),
    ("harmonicMinor", "Menor armónica"),
    ("melodicMinor", "Menor melódica"),
    ("harmonicMajor", "Mayor armónica"),
    ("majorPentatonic", "Pentatónica mayor"),
    ("minorPentatonic", "Pentatónica menor"),
    ("bluesMinor", "Blues menor"),
    ("bluesMajor", "Blues mayor"),
    ("wholeTone", "Tonos enteros"),
    ("chromatic", "Cromática"),
    ("diminishedWH", "Disminuida (T-S)"),
    ("diminishedHW", "Disminuida (S-T)"),
    ("lydianDominant", "Lidio dominante"),
    ("altered", "Alterada (súper locrio)"),
    ("phrygianDominant", "Frigio dominante"),
    ("hungarianMinor", "Menor húngara"),
];

pub fn scale_formula(t: &str) -> Option<Vec<Interval>> {
    SCALE_FORMULAS.iter().find(|(k, _)| *k == t).map(|(_, s)| s.iter().map(|(n, q)| fq(*n, q)).collect())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Scale {
    pub tonic: Note,
    #[serde(rename = "type")]
    pub kind: String,
    pub notes: Vec<Note>,
    pub intervals: Vec<Interval>,
}

pub fn scale(tonic: &Note, kind: &str) -> Result<Scale, String> {
    if kind == "chromatic" {
        let notes = (0..12).map(|s| transpose(tonic, &Interval { steps: 0, semitones: s })).collect();
        return Ok(Scale { tonic: *tonic, kind: kind.into(), notes, intervals: vec![] });
    }
    let intervals = scale_formula(kind).ok_or_else(|| format!("Tipo de escala desconocido: {kind}"))?;
    let notes = intervals.iter().map(|iv| transpose(tonic, iv)).collect();
    Ok(Scale { tonic: *tonic, kind: kind.into(), notes, intervals })
}

pub fn scale_chromas(s: &Scale) -> Vec<i32> {
    s.notes.iter().map(chroma).collect()
}

pub fn scale_contains(s: &Scale, n: &Note) -> bool {
    let c = chroma(n);
    s.notes.iter().any(|x| chroma(x) == c)
}

pub fn scale_degree_of(s: &Scale, n: &Note) -> Option<i32> {
    let c = chroma(n);
    s.notes.iter().position(|x| chroma(x) == c).map(|i| i as i32 + 1)
}

pub fn scale_note_at_degree(s: &Scale, degree: i32) -> Option<Note> {
    let len = s.notes.len() as i32;
    if len == 0 {
        return None;
    }
    Some(s.notes[(degree - 1).rem_euclid(len) as usize])
}

pub fn scale_to_string(s: &Scale) -> String {
    s.notes.iter().map(note_to_string).collect::<Vec<_>>().join(" ")
}

#[derive(Clone, Debug, Serialize)]
pub struct ScaleTypeInfo {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub label: &'static str,
}

pub fn list_scale_types() -> Vec<ScaleTypeInfo> {
    SCALE_FORMULAS
        .iter()
        .map(|(t, _)| ScaleTypeInfo { kind: t, label: SCALE_LABELS.iter().find(|(k, _)| k == t).map(|(_, l)| *l).unwrap_or(t) })
        .collect()
}
