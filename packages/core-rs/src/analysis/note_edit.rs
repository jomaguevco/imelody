//! Corregir a mano una transcripción automática (analysis/noteEdit.ts). Funciones puras que
//! devuelven una lista nueva; las notas de una voz nunca quedan solapadas.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::listen::{js_max, js_min, js_round};
use super::song_export::{beat_clock, ord, or_num, TimedBar, TimedNote};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EditNote {
    pub id: f64,
    pub start: f64,
    pub end: f64,
    pub midi: f64,
    pub conf: f64,
    pub checked: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditedNotesFile {
    pub version: f64,
    pub base: String,
    pub saved_at: String,
    pub notes: Vec<Value>,
    pub checked: Vec<bool>,
}

pub const DOUBT_CONFIDENCE: f64 = 0.02;
const SHORT_NOTE: f64 = 0.12;
const MIN_LEN: f64 = 0.04;
const MIDI_MIN: f64 = 21.0;
const MIDI_MAX: f64 = 108.0;

fn r3(x: f64) -> f64 {
    js_round(x * 1000.0) / 1000.0
}

fn by_start(a: &EditNote, b: &EditNote) -> std::cmp::Ordering {
    ord(or_num(a.start - b.start, a.midi - b.midi))
}

fn sorted(list: &[EditNote]) -> Vec<EditNote> {
    let mut s = list.to_vec();
    s.sort_by(by_start);
    s
}

/// `toEditNotes(notes, checked, { poly })`. Cada nota es una lista de números (o null = no finito).
pub fn to_edit_notes(notes: &[Vec<Option<f64>>], checked: &[bool], poly: bool) -> Vec<EditNote> {
    let at = |n: &Vec<Option<f64>>, i: usize| n.get(i).copied().flatten().unwrap_or(f64::NAN);
    let mut list: Vec<EditNote> = notes
        .iter()
        .enumerate()
        .map(|(i, n)| EditNote {
            id: (i + 1) as f64,
            start: at(n, 0),
            end: at(n, 1),
            midi: js_round(at(n, 2)),
            conf: n.get(3).copied().flatten().unwrap_or(0.0),
            checked: checked.get(i).copied().unwrap_or(false),
        })
        .filter(|n| n.start.is_finite() && n.end.is_finite() && n.end > n.start)
        .collect();
    list.sort_by(by_start);
    if poly {
        let mut last_of_key: Vec<(f64, usize)> = Vec::new();
        for i in 0..list.len() {
            let midi = list[i].midi;
            if let Some(&(_, p)) = last_of_key.iter().find(|(m, _)| *m == midi) {
                if list[p].end > list[i].start {
                    list[p].end = js_max(list[p].start + 0.01, list[i].start);
                }
            }
            match last_of_key.iter_mut().find(|(m, _)| *m == midi) {
                Some(e) => e.1 = i,
                None => last_of_key.push((midi, i)),
            }
        }
        return list;
    }
    for i in 0..list.len().saturating_sub(1) {
        if list[i].end > list[i + 1].start {
            list[i].end = js_max(list[i].start + 0.01, list[i + 1].start);
        }
    }
    list
}

pub fn from_edit_notes(list: &[EditNote]) -> Vec<TimedNote> {
    sorted(list).iter().map(|n| [r3(n.start), r3(n.end), n.midi, if n.checked { js_max(n.conf, 0.7) } else { n.conf }]).collect()
}

pub fn edited_notes_file(list: &[EditNote], base: &str, saved_at: &str) -> EditedNotesFile {
    let s = sorted(list);
    EditedNotesFile {
        version: 1.0,
        base: base.into(),
        saved_at: saved_at.into(),
        notes: s.iter().map(|n| serde_json::json!([r3(n.start), r3(n.end), n.midi, n.conf])).collect(),
        checked: s.iter().map(|n| n.checked).collect(),
    }
}

/// `Boolean(x)` de JS para un valor JSON.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

pub fn parse_edited_notes(data: &Value) -> Option<EditedNotesFile> {
    let d = data.as_object()?;
    let notes = d.get("notes")?.as_array()?;
    let notes: Vec<&Vec<Value>> = notes
        .iter()
        .filter_map(|n| n.as_array())
        .filter(|n| n.len() >= 3 && n[..3].iter().all(|x| x.as_f64().is_some_and(f64::is_finite)))
        .collect();
    let checked: Vec<bool> = d.get("checked").and_then(Value::as_array).map_or(vec![], |c| c.iter().map(truthy).collect());
    let s = |k: &str| d.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    Some(EditedNotesFile {
        version: 1.0,
        base: s("base"),
        saved_at: s("savedAt"),
        notes: notes
            .iter()
            .map(|n| {
                let fourth = match n.get(3) {
                    Some(Value::Number(x)) => Value::Number(x.clone()),
                    _ => Value::from(0),
                };
                Value::Array(vec![n[0].clone(), n[1].clone(), n[2].clone(), fourth])
            })
            .collect(),
        checked: (0..notes.len()).map(|i| checked.get(i).copied().unwrap_or(false)).collect(),
    })
}

/// ToInt32 de JS.
fn to_int32(x: f64) -> i32 {
    if !x.is_finite() {
        return 0;
    }
    let m = x.trunc().rem_euclid(4294967296.0);
    m as u32 as i32
}

fn radix36(mut v: u32) -> String {
    if v == 0 {
        return "0".into();
    }
    let digits = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    while v > 0 {
        out.push(digits[(v % 36) as usize]);
        v /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

pub fn notes_hash(notes: &[Vec<f64>]) -> String {
    let mut h: f64 = 5381.0;
    for n in notes {
        let at = |i: usize| n.get(i).copied().unwrap_or(f64::NAN);
        for x in [js_round(at(0) * 100.0), js_round(at(1) * 100.0), js_round(at(2))] {
            h = ((to_int32(h * 33.0) ^ to_int32(x)) as u32) as f64;
        }
    }
    format!("{}-{}", notes.len(), radix36(h as u32))
}

pub fn next_note_id(list: &[EditNote]) -> f64 {
    list.iter().fold(0.0, |m, n| js_max(m, n.id)) + 1.0
}

fn update(list: &[EditNote], id: f64, f: impl Fn(&EditNote, usize, &[EditNote]) -> Option<EditNote>) -> Vec<EditNote> {
    let s = sorted(list);
    let Some(i) = s.iter().position(|n| n.id == id) else { return list.to_vec() };
    let Some(next) = f(&s[i], i, &s) else { return list.to_vec() };
    let mut out = s;
    out[i] = next;
    out
}

pub fn transpose_note(list: &[EditNote], id: f64, semitones: f64) -> Vec<EditNote> {
    update(list, id, |n, _, _| {
        let midi = js_max(MIDI_MIN, js_min(MIDI_MAX, n.midi + semitones));
        if midi == n.midi {
            None
        } else {
            Some(EditNote { midi, checked: true, ..n.clone() })
        }
    })
}

pub fn resize_note(list: &[EditNote], id: f64, delta: f64, poly: bool) -> Vec<EditNote> {
    update(list, id, |n, i, s| {
        let limit = if poly {
            s.iter().find(|x| x.id != n.id && x.midi == n.midi && x.start > n.start).map_or(f64::INFINITY, |x| x.start)
        } else {
            s.get(i + 1).map_or(f64::INFINITY, |x| x.start)
        };
        let end = r3(js_max(n.start + MIN_LEN, js_min(limit, n.end + delta)));
        if (end - n.end).abs() < 1e-6 {
            None
        } else {
            Some(EditNote { end, checked: true, ..n.clone() })
        }
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitResult {
    pub notes: Vec<EditNote>,
    pub second_id: Option<f64>,
}

pub fn split_note(list: &[EditNote], id: f64, at: Option<f64>) -> SplitResult {
    let Some(n) = list.iter().find(|x| x.id == id).cloned() else { return SplitResult { notes: list.to_vec(), second_id: None } };
    let cut = r3(match at {
        Some(a) if a > n.start + MIN_LEN && a < n.end - MIN_LEN => a,
        _ => (n.start + n.end) / 2.0,
    });
    if cut - n.start < MIN_LEN / 2.0 || n.end - cut < MIN_LEN / 2.0 {
        return SplitResult { notes: list.to_vec(), second_id: None };
    }
    let second_id = next_note_id(list);
    let mut out: Vec<EditNote> = list.iter().filter(|x| x.id != id).cloned().collect();
    out.push(EditNote { end: cut, checked: true, ..n.clone() });
    out.push(EditNote { id: second_id, start: cut, checked: true, ..n });
    out.sort_by(by_start);
    SplitResult { notes: out, second_id: Some(second_id) }
}

pub fn merge_with_next(list: &[EditNote], id: f64) -> Vec<EditNote> {
    let s = sorted(list);
    let Some(i) = s.iter().position(|n| n.id == id) else { return list.to_vec() };
    let (Some(a), Some(b)) = (s.get(i), s.get(i + 1)) else { return list.to_vec() };
    let merged = EditNote { end: js_max(a.end, b.end), conf: js_max(a.conf, b.conf), checked: true, ..a.clone() };
    let mut out = s[..i].to_vec();
    out.push(merged);
    out.extend_from_slice(&s[i + 2..]);
    out
}

#[derive(Clone, Debug, Serialize)]
pub struct DeleteResult {
    pub notes: Vec<EditNote>,
    pub selected: Option<f64>,
}

pub fn delete_note(list: &[EditNote], id: f64) -> DeleteResult {
    let s = sorted(list);
    let Some(i) = s.iter().position(|n| n.id == id) else { return DeleteResult { notes: list.to_vec(), selected: None } };
    let mut out = s[..i].to_vec();
    out.extend_from_slice(&s[i + 1..]);
    let selected = out.get(i).or_else(|| if i > 0 { out.get(i - 1) } else { None }).map(|n| n.id);
    DeleteResult { notes: out, selected }
}

#[derive(Clone, Debug, Serialize)]
pub struct AddResult {
    pub notes: Vec<EditNote>,
    pub id: f64,
}

pub fn add_note(list: &[EditNote], start: f64, length: f64, midi: f64, poly: bool) -> Option<AddResult> {
    let s_list = sorted(list);
    let s = r3(js_max(0.0, start));
    let id = next_note_id(&s_list);
    let m = js_max(MIDI_MIN, js_min(MIDI_MAX, js_round(midi)));
    let clashes = |n: &EditNote| !poly || n.midi == m;
    let mut out: Vec<EditNote> = s_list
        .into_iter()
        .map(|n| if clashes(&n) && n.start < s && n.end > s { EditNote { end: s, ..n } } else { n })
        .filter(|n| n.end - n.start >= MIN_LEN / 2.0)
        .collect();
    if out.iter().any(|n| clashes(n) && (n.start - s).abs() < MIN_LEN / 2.0) {
        return None;
    }
    let next = out.iter().find(|n| clashes(n) && n.start > s).map_or(f64::INFINITY, |n| n.start);
    let end = r3(js_min(s + js_max(MIN_LEN, length), next));
    if end - s < MIN_LEN {
        return None;
    }
    out.push(EditNote { id, start: s, end, midi: m, conf: 1.0, checked: true });
    out.sort_by(by_start);
    Some(AddResult { notes: out, id })
}

pub fn set_checked(list: &[EditNote], id: f64, checked: bool) -> Vec<EditNote> {
    list.iter().map(|n| if n.id == id && n.checked != checked { EditNote { checked, ..n.clone() } } else { n.clone() }).collect()
}

pub fn doubt_reason(sorted: &[EditNote], i: f64, threshold: f64, poly: bool) -> Option<&'static str> {
    if i < 0.0 || i.fract() != 0.0 {
        return None;
    }
    let iu = i as usize;
    let n = sorted.get(iu)?;
    if n.checked {
        return None;
    }
    if n.conf < threshold {
        return Some("confianza baja");
    }
    if n.end - n.start < SHORT_NOTE && n.conf < threshold * 2.5 {
        return Some("muy corta");
    }
    let prev = if iu > 0 { sorted.get(iu - 1) } else { None };
    let next = sorted.get(iu + 1);
    let near = |a: Option<&EditNote>, gap: f64| a.is_some() && gap < 0.3;
    let leap = |a: &EditNote| (a.midi - n.midi).abs() >= 12.0;
    if !poly
        && near(prev, prev.map_or(9.0, |p| n.start - p.end))
        && near(next, next.map_or(9.0, |x| x.start - n.end))
        && leap(prev.unwrap())
        && leap(next.unwrap())
    {
        return Some("salto de octava");
    }
    None
}

#[derive(Clone, Debug, Serialize)]
pub struct ReviewProgress {
    pub checked: usize,
    pub total: usize,
}

pub fn review_progress(list: &[EditNote]) -> ReviewProgress {
    ReviewProgress { checked: list.iter().filter(|n| n.checked).count(), total: list.len() }
}

const SOLFEGE: [&str; 12] = ["Do", "Do♯", "Re", "Re♯", "Mi", "Fa", "Fa♯", "Sol", "Sol♯", "La", "La♯", "Si"];

pub fn solfege_name(midi: f64) -> String {
    let m = js_round(midi);
    let pc = ((m % 12.0) + 12.0) % 12.0;
    format!("{}{}", SOLFEGE[pc as usize], crate::score::musicxml::js_num_str((m / 12.0).floor() - 1.0))
}

const DURATIONS: [(f64, &str); 8] = [
    (0.25, "semicorchea"),
    (0.5, "corchea"),
    (0.75, "corchea con puntillo"),
    (1.0, "negra"),
    (1.5, "negra con puntillo"),
    (2.0, "blanca"),
    (3.0, "blanca con puntillo"),
    (4.0, "redonda"),
];

pub fn duration_name(beats: f64) -> String {
    if beats < 0.17 {
        return "muy corta".into();
    }
    if beats > 5.0 {
        return format!("{} compases", crate::score::musicxml::js_num_str(js_round(beats / 4.0)));
    }
    let mut best = DURATIONS[0];
    for d in DURATIONS {
        if (d.0 / beats).ln().abs() < (best.0 / beats).ln().abs() {
            best = d;
        }
    }
    best.1.into()
}

#[derive(Clone, Debug, Serialize)]
pub struct NotePlace {
    pub bar: f64,
    pub beat: f64,
    pub beats: f64,
    pub figure: String,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Span {
    pub start: f64,
    pub end: f64,
}

pub fn note_place(bars: &[TimedBar], n: &Span, beats_per_bar: f64) -> NotePlace {
    let clock = beat_clock(bars, beats_per_bar);
    let b0 = clock.at(n.start);
    let beats = js_max(0.0, clock.at(n.end) - b0);
    let bar = (b0 / beats_per_bar).floor();
    NotePlace { bar: bar + 1.0, beat: js_round((b0 - bar * beats_per_bar + 1.0) * 4.0) / 4.0, beats, figure: duration_name(beats) }
}

pub fn sixteenth_at(bars: &[TimedBar], t: f64, beats_per_bar: f64) -> f64 {
    if bars.is_empty() {
        return 0.125;
    }
    let b = bars.iter().find(|x| t >= x.start && t < x.end).unwrap_or(if t < bars[0].start { &bars[0] } else { &bars[bars.len() - 1] });
    js_max(0.03, (b.end - b.start) / beats_per_bar / 4.0)
}
