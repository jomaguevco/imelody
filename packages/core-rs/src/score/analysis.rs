//! Desglose de una partitura (score/analysis.ts): lo que hay que saber antes de tocarla y sus acordes
//! compás a compás.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde::Serialize;

use super::musicxml::{js_max, js_min, js_num_str, js_round, Score, ScoreNote};
use crate::analysis::listen::{candidate_to_chord, chord_from_pitch_weights, ChordFilter, OrderedMap, PitchWeightsOptions};
use crate::theory::chord::{chord_symbol, Chord};
use crate::theory::key::{key as make_key, Key, Mode};
use crate::theory::note::{parse_note, Letter};

/// Registro (MIDI, sonido real) de cada instrumento con el que se puede practicar.
#[derive(Clone, Debug, Serialize)]
pub struct InstrumentRange {
    pub id: &'static str,
    pub label: &'static str,
    pub low: f64,
    pub high: f64,
    pub polyphonic: bool,
}

pub const INSTRUMENT_RANGES: [InstrumentRange; 6] = [
    InstrumentRange { id: "violin", label: "Violín", low: 55.0, high: 100.0, polyphonic: false },
    InstrumentRange { id: "guitar", label: "Guitarra", low: 40.0, high: 88.0, polyphonic: true },
    InstrumentRange { id: "ukulele", label: "Ukelele", low: 60.0, high: 81.0, polyphonic: true },
    InstrumentRange { id: "charango", label: "Charango", low: 64.0, high: 86.0, polyphonic: true },
    InstrumentRange { id: "bass", label: "Bajo", low: 28.0, high: 67.0, polyphonic: false },
    InstrumentRange { id: "piano", label: "Piano", low: 21.0, high: 108.0, polyphonic: true },
];

#[derive(Clone, Debug, Serialize)]
pub struct MeasureChord {
    pub measure: usize,
    pub label: String,
    /// En negras desde el principio.
    pub start: f64,
    pub chord: Option<Chord>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PartSummary {
    pub name: String,
    pub staves: f64,
    pub notes: usize,
    pub low: Option<f64>,
    pub high: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct InstrumentFit {
    pub id: &'static str,
    pub label: &'static str,
    pub outside: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoreBreakdown {
    pub title: String,
    pub composer: String,
    pub parts: Vec<PartSummary>,
    pub measures: usize,
    pub time_signature: String,
    pub meter_corrected: bool,
    pub key: Key,
    pub key_name: String,
    pub tempo: f64,
    pub tempo_written: bool,
    pub seconds: f64,
    pub notes: usize,
    pub density: f64,
    pub max_chord: usize,
    pub mean_chord: f64,
    pub difficulty: usize,
    pub difficulty_text: &'static str,
    pub fits: Vec<InstrumentFit>,
    pub chords: Vec<MeasureChord>,
    pub progression: Vec<Chord>,
}

const MAJOR_TONICS: [&str; 15] = ["C", "G", "D", "A", "E", "B", "F#", "C#", "F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb"];
const FIFTHS_ORDER: [f64; 15] = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, -1.0, -2.0, -3.0, -4.0, -5.0, -6.0, -7.0];
const MINOR_NAMES: [&str; 15] = ["A", "E", "B", "F#", "C#", "G#", "D#", "A#", "D", "G", "C", "F", "Bb", "Eb", "Ab"];

/// Perfiles de Krumhansl-Kessler.
const MAJOR_PROFILE: [f64; 12] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE: [f64; 12] = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/// `arr[n.midi % 12]` de JS: solo es un índice del array si el resto es un entero de 0 a 11.
fn pc_index(midi: f64) -> Option<usize> {
    let r = midi % 12.0;
    (r >= 0.0 && r.fract() == 0.0).then_some(r as usize)
}

fn correlation(a: &[f64], b: &[f64]) -> f64 {
    let ma = a.iter().fold(0.0, |s, x| s + x) / a.len() as f64;
    let mb = b.iter().fold(0.0, |s, x| s + x) / b.len() as f64;
    let (mut num, mut da, mut db) = (0.0, 0.0, 0.0);
    for i in 0..a.len() {
        num += (a[i] - ma) * (b[i] - mb);
        da += (a[i] - ma).powi(2);
        db += (b[i] - mb).powi(2);
    }
    // `da && db`: 0 y NaN son falsos.
    if da != 0.0 && !da.is_nan() && db != 0.0 && !db.is_nan() {
        num / (da * db).sqrt()
    } else {
        0.0
    }
}

fn letter_pc(l: Letter) -> i32 {
    match l {
        Letter::C => 0,
        Letter::D => 2,
        Letter::E => 4,
        Letter::F => 5,
        Letter::G => 7,
        Letter::A => 9,
        Letter::B => 11,
    }
}

fn parse_note_safe(name: &str) -> i32 {
    let n = parse_note(name).expect("nota válida");
    letter_pc(n.letter) + n.accidental
}

/// Tonalidad: la armadura dice cuántas alteraciones; las notas, si es mayor o su relativa menor.
fn estimate_key(notes: &[&ScoreNote], fifths: f64, mode: Option<Mode>) -> Key {
    let clamped = js_max(-7.0, js_min(7.0, fifths));
    let idx = FIFTHS_ORDER.iter().position(|&f| f == clamped).unwrap_or(0);
    let major_tonic = MAJOR_TONICS[idx];
    let major_pc = ((parse_note_safe(major_tonic) + 12) % 12) as f64;
    let minor_pc = (major_pc + 9.0) % 12.0;
    let mut chosen = mode.unwrap_or(Mode::Major);
    if mode.is_none() && !notes.is_empty() {
        let mut hist = [0.0f64; 12];
        for n in notes {
            if let Some(i) = pc_index(n.midi) {
                hist[i] += js_max(0.25, n.duration);
            }
        }
        let rot = |p: &[f64; 12], t: f64| -> Vec<f64> { (0..12).map(|i| p[((i as f64 - t + 12.0) % 12.0) as usize]).collect() };
        // El final también cuenta: casi todas las obras acaban en su tónica.
        let mut sorted: Vec<&&ScoreNote> = notes.iter().collect();
        sorted.sort_by(|a, b| (b.start - a.start).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
        let last = sorted[0];
        let lowest_last = notes.iter().filter(|n| (n.start - last.start).abs() < 1e-6).fold(None::<&&ScoreNote>, |a, b| match a {
            None => Some(b),
            Some(a) => Some(if b.midi < a.midi { b } else { a }),
        });
        let low_pc = lowest_last.map(|n| n.midi % 12.0).unwrap_or(f64::NAN);
        let major = correlation(&hist, &rot(&MAJOR_PROFILE, major_pc)) + if low_pc == major_pc { 0.1 } else { 0.0 };
        let minor = correlation(&hist, &rot(&MINOR_PROFILE, minor_pc)) + if low_pc == minor_pc { 0.1 } else { 0.0 };
        chosen = if minor > major { Mode::Minor } else { Mode::Major };
    }
    let tonic_name = if chosen == Mode::Major { major_tonic } else { MINOR_NAMES[idx] };
    make_key(&parse_note(tonic_name).expect("nota válida"), chosen)
}

fn key_name_es(k: &Key) -> String {
    let t = &k.tonic;
    let name = match t.letter {
        Letter::C => "Do",
        Letter::D => "Re",
        Letter::E => "Mi",
        Letter::F => "Fa",
        Letter::G => "Sol",
        Letter::A => "La",
        Letter::B => "Si",
    };
    let acc = if t.accidental > 0 {
        " sostenido".repeat(t.accidental as usize)
    } else if t.accidental < 0 {
        " bemol".repeat((-t.accidental) as usize)
    } else {
        String::new()
    };
    format!("{name}{acc} {}", if k.mode == Mode::Minor { "menor" } else { "mayor" })
}

fn type_filter(types: &'static [&'static str]) -> ChordFilter {
    Arc::new(move |_root, kind| types.contains(&kind))
}
/// De una melodía sola: tríadas y séptimas habituales.
const MELODIC_TYPES: &[&str] = &["major", "minor", "dominant7", "minor7"];
/// Con varias voces: tríadas, séptimas y disminuidos.
const SCORE_TYPES: &[&str] = &["major", "minor", "dominant7", "minor7", "diminished"];

/// ¿Suenan notas a la vez en algún momento?
fn is_polyphonic(notes: &[&ScoreNote]) -> bool {
    let mut sorted: Vec<&&ScoreNote> = notes.iter().collect();
    sorted.sort_by(|a, b| (a.start - b.start).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
    (1..sorted.len()).any(|i| sorted[i].start < sorted[i - 1].start + sorted[i - 1].duration - 1e-6)
}

/// Acorde de cada compás (o de cada mitad, si cambia a mitad de compás).
fn measure_chords(score: &Score, k: &Key) -> Result<Vec<MeasureChord>, String> {
    let all: Vec<&ScoreNote> = score.parts.iter().flat_map(|p| p.notes.iter()).filter(|n| !n.grace).collect();
    let polyphonic = is_polyphonic(&all);
    let options = PitchWeightsOptions { key: Some(*k), filter: Some(type_filter(if polyphonic { SCORE_TYPES } else { MELODIC_TYPES })) };
    let mut out: Vec<MeasureChord> = Vec::new();
    for m in &score.measures {
        let halves = if m.length >= 4.0 && m.beats % 2.0 == 0.0 { 2 } else { 1 };
        for h in 0..halves {
            let from = m.start + (m.length / halves as f64) * h as f64;
            let to = from + m.length / halves as f64;
            let mut weights = [0.0f64; 12];
            let mut bass: Option<f64> = None;
            for n in &all {
                let overlap = js_min(to, n.start + n.duration) - js_max(from, n.start);
                // NaN no es <= 0: sigue, como en JS.
                if overlap <= 0.0 {
                    continue;
                }
                if let Some(i) = pc_index(n.midi) {
                    weights[i] += overlap;
                }
                if bass.is_none_or(|b| n.midi < b) {
                    bass = Some(n.midi);
                }
            }
            let distinct = weights.iter().filter(|w| **w > 0.0).count();
            let candidate = if polyphonic || distinct >= 3 {
                let b = if polyphonic { bass.map(|b| (b % 12.0) as i32) } else { None };
                chord_from_pitch_weights(&weights, b, &options)
            } else {
                None
            };
            let chord = match candidate {
                Some(c) => Some(candidate_to_chord(&c, Some(k))?),
                None => None,
            };
            out.push(MeasureChord { measure: m.index, label: m.label.clone(), start: from, chord });
        }
        // Si las dos mitades dan el mismo acorde, es uno por compás.
        if halves == 2 && out.len() >= 2 {
            let (a, b) = (&out[out.len() - 2], &out[out.len() - 1]);
            if let (Some(x), Some(y)) = (&a.chord, &b.chord) {
                if chord_symbol(x) == chord_symbol(y) {
                    out.pop();
                }
            }
        }
    }
    Ok(out)
}

/// `Number.prototype.toFixed(digits)` de JS (redondeo del valor binario exacto, empates hacia arriba).
pub fn js_to_fixed(x: f64, digits: usize) -> String {
    if !x.is_finite() {
        return js_num_str(x);
    }
    if x.abs() >= 1e21 {
        return js_num_str(x);
    }
    // Expansión decimal exacta: un f64 < 1e21 tiene a lo sumo 1074 cifras tras la coma.
    let full = format!("{:.1100}", x.abs());
    let (int, frac) = full.split_once('.').unwrap();
    let mut d: Vec<u8> = int.bytes().chain(frac.bytes().take(digits)).map(|c| c - b'0').collect();
    if frac.as_bytes()[digits] >= b'5' {
        let mut i = d.len();
        loop {
            if i == 0 {
                d.insert(0, 1);
                break;
            }
            i -= 1;
            if d[i] == 9 {
                d[i] = 0;
            } else {
                d[i] += 1;
                break;
            }
        }
    }
    let s: String = d.iter().map(|c| (c + b'0') as char).collect();
    let (ip, fp) = s.split_at(s.len() - digits);
    let body = if digits > 0 { format!("{ip}.{fp}") } else { ip.to_string() };
    if x < 0.0 {
        format!("-{body}")
    } else {
        body
    }
}

fn meter_key(beats: f64, beat_type: f64) -> String {
    format!("{}/{}", js_num_str(beats), js_num_str(beat_type))
}

/// El compás más frecuente.
fn most_common_meter(score: &Score) -> String {
    let mut counts: OrderedMap<String, usize> = OrderedMap::new();
    for m in &score.measures {
        let k = meter_key(m.beats, m.beat_type);
        let n = counts.get(&k).copied().unwrap_or(0);
        counts.set(k, n + 1);
    }
    let mut v = counts.0;
    v.sort_by(|a, b| b.1.cmp(&a.1));
    v.into_iter().next().map(|(k, _)| k).unwrap_or_else(|| "4/4".into())
}

/// Tempo (negras por minuto) cuando la partitura no lo escribe.
pub fn default_tempo(beats: f64, beat_type: f64) -> f64 {
    let compound = beats >= 6.0 && beats % 3.0 == 0.0;
    if compound {
        return js_round(56.0 * 3.0 * (4.0 / beat_type));
    }
    if beat_type >= 8.0 {
        return js_round(90.0 * (8.0 / beat_type) * 0.75);
    }
    90.0
}

const DIFF: [&str; 6] = ["", "Muy fácil", "Fácil", "Intermedia", "Difícil", "Muy difícil"];

pub fn analyze_score(score: &Score) -> Result<ScoreBreakdown, String> {
    let first = score.measures.first();
    let notes: Vec<&ScoreNote> = score.parts.iter().flat_map(|p| p.notes.iter()).filter(|n| !n.grace).collect();
    // La armadura más frecuente.
    let mut fifths_count: Vec<(f64, f64)> = Vec::new();
    for m in &score.measures {
        match fifths_count.iter_mut().find(|(f, _)| *f == m.fifths || (f.is_nan() && m.fifths.is_nan())) {
            Some(e) => e.1 += m.length,
            None => fifths_count.push((m.fifths, 0.0 + m.length)),
        }
    }
    fifths_count.sort_by(|x, y| (y.1 - x.1).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
    let fifths = fifths_count.first().map(|e| e.0).unwrap_or(0.0);
    let mode = score.measures.iter().find(|m| m.fifths == fifths).and_then(|m| m.mode.as_deref()).and_then(|s| match s {
        "minor" => Some(Mode::Minor),
        "major" => Some(Mode::Major),
        _ => None,
    });
    let k = estimate_key(&notes, fifths, mode);
    let written_tempo = score.measures.iter().find_map(|m| m.tempo.filter(|t| *t != 0.0 && !t.is_nan()));
    // Sin tempo escrito: el habitual de su compás.
    let mut meter_count: OrderedMap<String, (usize, f64, f64)> = OrderedMap::new();
    for m in &score.measures {
        let key = meter_key(m.beats, m.beat_type);
        let e = meter_count.get(&key).copied().unwrap_or((0, m.beats, m.beat_type));
        meter_count.set(key, (e.0 + 1, e.1, e.2));
    }
    let mut meters: Vec<(usize, f64, f64)> = meter_count.0.into_iter().map(|(_, v)| v).collect();
    meters.sort_by(|a, b| b.0.cmp(&a.0));
    let tempo = written_tempo.unwrap_or_else(|| meters.first().map(|c| default_tempo(c.1, c.2)).unwrap_or(90.0));
    let total_beats = score.measures.iter().fold(0.0, |s, m| s + m.length);
    let seconds = (total_beats * 60.0) / tempo;

    let parts: Vec<PartSummary> = score
        .parts
        .iter()
        .map(|p| {
            let empty = p.notes.is_empty();
            PartSummary {
                name: p.name.clone(),
                staves: p.staves,
                notes: p.notes.iter().filter(|n| !n.tie_stop && !n.grace).count(),
                low: (!empty).then(|| p.notes.iter().fold(f64::INFINITY, |a, n| js_min(a, n.midi))),
                high: (!empty).then(|| p.notes.iter().fold(f64::NEG_INFINITY, |a, n| js_max(a, n.midi))),
            }
        })
        .collect();

    // Ataques por segundo de la parte más activa.
    let busiest = score.parts.iter().fold(None, |a: Option<&super::musicxml::ScorePart>, b| match a {
        None => Some(b),
        Some(a) => Some(if b.notes.len() > a.notes.len() { b } else { a }),
    });
    let main: &[ScoreNote] = busiest.map(|p| p.notes.as_slice()).unwrap_or(&[]);
    let onsets: HashSet<String> = main.iter().filter(|n| !n.tie_stop && !n.grace).map(|n| js_to_fixed(n.start, 3)).collect();
    let density = if seconds > 0.0 { onsets.len() as f64 / seconds } else { 0.0 };
    let mut by_start: HashMap<String, usize> = HashMap::new();
    for n in &notes {
        *by_start.entry(js_to_fixed(n.start, 3)).or_insert(0) += 1;
    }
    let max_chord = by_start.values().copied().fold(1, usize::max);
    let mean_chord = if by_start.is_empty() { 1.0 } else { by_start.values().sum::<usize>() as f64 / by_start.len() as f64 };
    let span = if notes.is_empty() {
        0.0
    } else {
        notes.iter().fold(f64::NEG_INFINITY, |a, n| js_max(a, n.midi)) - notes.iter().fold(f64::INFINITY, |a, n| js_min(a, n.midi))
    };
    let accidentals = first.map(|m| m.fifths).unwrap_or(0.0).abs();

    // Dificultad orientativa: velocidad, acordes, extensión y alteraciones.
    let mut score5 = 1.0;
    score5 += if density > 6.0 {
        2.0
    } else if density > 3.0 {
        1.0
    } else {
        0.0
    };
    score5 += if max_chord >= 5 { 1.0 } else { 0.0 };
    score5 += if span > 36.0 { 1.0 } else { 0.0 };
    score5 += if accidentals >= 4.0 { 0.5 } else { 0.0 };
    let difficulty = js_max(1.0, js_min(5.0, js_round(score5))) as usize;

    let fits = INSTRUMENT_RANGES
        .iter()
        .map(|r| InstrumentFit { id: r.id, label: r.label, outside: main.iter().filter(|n| n.midi < r.low || n.midi > r.high).count() })
        .collect();

    let chords = measure_chords(score, &k)?;
    let mut progression: Vec<Chord> = Vec::new();
    for c in &chords {
        let Some(ch) = &c.chord else { continue };
        if progression.last().is_none_or(|p| chord_symbol(p) != chord_symbol(ch)) {
            progression.push(ch.clone());
        }
    }

    Ok(ScoreBreakdown {
        title: score.title.clone(),
        composer: score.composer.clone(),
        notes: parts.iter().map(|p| p.notes).sum(),
        parts,
        measures: score.measures.len(),
        time_signature: most_common_meter(score),
        meter_corrected: score.meter_corrected,
        key: k,
        key_name: key_name_es(&k),
        tempo,
        tempo_written: written_tempo.is_some(),
        seconds,
        density,
        max_chord,
        mean_chord,
        difficulty,
        difficulty_text: DIFF[difficulty],
        fits,
        chords,
        progression,
    })
}
