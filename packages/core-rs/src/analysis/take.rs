//! Tomas con ritmo y práctica guiada (analysis/take.ts).
use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::listen::{check_against_chord, js_max, js_min, js_min_of, js_round, ChordCheck, CheckStatus, HeardNote, NoteFit, OrderedMap};
use crate::theory::chord::{chord_symbol, Chord};
use crate::theory::note::chroma;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TakeChord {
    pub chord: Chord,
    pub played: Vec<i32>,
    pub beat: f64,
    pub length: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TakeNote {
    pub midi: i32,
    pub beat: f64,
    pub length: f64,
    pub fit: NoteFit,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Take {
    pub bpm: f64,
    pub beats_per_bar: f64,
    pub bars: f64,
    pub chords: Vec<TakeChord>,
    pub notes: Vec<TakeNote>,
}

/// `takeBeats(t)`.
pub fn take_beats(bars: f64, beats_per_bar: f64) -> f64 {
    bars * beats_per_bar
}

/// `msToBeat(ms, startMs, bpm)`.
pub fn ms_to_beat(ms: f64, start_ms: f64, bpm: f64) -> f64 {
    ((ms - start_ms) * bpm) / 60000.0
}

/// `quantizeBeat(beat, grid)`: rejilla 0 | 0.25 | 0.5 | 1.
pub fn quantize_beat(beat: f64, grid: f64) -> f64 {
    if grid > 0.0 {
        js_round(beat / grid) * grid
    } else {
        beat
    }
}

fn by_beat<T>(v: &mut [T], beat: impl Fn(&T) -> f64) {
    v.sort_by(|a, b| beat(a).partial_cmp(&beat(b)).unwrap_or(std::cmp::Ordering::Equal));
}

/// `closeChordLengths(chords, totalBeats)`.
pub fn close_chord_lengths(chords: &[TakeChord], total_beats: f64) -> Vec<TakeChord> {
    let mut sorted = chords.to_vec();
    by_beat(&mut sorted, |c| c.beat);
    let mut merged: Vec<TakeChord> = Vec::new();
    for c in sorted {
        if let Some(last) = merged.last() {
            if chord_symbol(&last.chord) == chord_symbol(&c.chord) {
                continue;
            }
        }
        merged.push(c);
    }
    let next: Vec<f64> = (0..merged.len()).map(|i| merged.get(i + 1).map_or(total_beats, |n| n.beat)).collect();
    merged.into_iter().zip(next).map(|(c, nb)| TakeChord { length: js_max(0.0, nb - c.beat), ..c }).collect()
}

/// `closeNoteLengths(notes, totalBeats, maxBeats = 2)`.
pub fn close_note_lengths(notes: &[TakeNote], total_beats: f64, max_beats: f64) -> Vec<TakeNote> {
    let mut sorted = notes.to_vec();
    by_beat(&mut sorted, |n| n.beat);
    let next: Vec<f64> = (0..sorted.len()).map(|i| sorted.get(i + 1).map_or(total_beats, |n| n.beat)).collect();
    sorted.into_iter().zip(next).map(|(n, nb)| TakeNote { length: js_max(0.05, js_min(max_beats, nb - n.beat)), ..n }).collect()
}

/// `quantizeTake(take, grid)`.
pub fn quantize_take(take: &Take, grid: f64) -> Take {
    let total = take_beats(take.bars, take.beats_per_bar);
    let clamp_beat = |b: f64| js_max(0.0, js_min(total, quantize_beat(b, grid)));
    let chords: Vec<TakeChord> = take.chords.iter().map(|c| TakeChord { beat: clamp_beat(c.beat), ..c.clone() }).collect();
    let notes: Vec<TakeNote> = take.notes.iter().map(|n| TakeNote { beat: clamp_beat(n.beat), ..n.clone() }).collect();
    Take {
        chords: close_chord_lengths(&chords, total),
        notes: close_note_lengths(&dedupe_notes(notes), total, 2.0).into_iter().filter(|n| n.beat < total).collect(),
        ..take.clone()
    }
}

/// Clave de texto de JS para un número (`${n}`) — basta con distinguir valores distintos.
fn num_key(x: f64) -> u64 {
    if x == 0.0 {
        0
    } else {
        x.to_bits()
    }
}

fn dedupe_notes(notes: Vec<TakeNote>) -> Vec<TakeNote> {
    let mut seen: HashSet<(i32, u64)> = HashSet::new();
    notes.into_iter().filter(|n| seen.insert((n.midi, num_key(n.beat)))).collect()
}

/// `chordAtBeat(chords, beat)`.
pub fn chord_at_beat(chords: &[TakeChord], beat: f64) -> Option<TakeChord> {
    let mut current = None;
    for c in chords {
        if c.beat <= beat + 1e-6 {
            current = Some(c);
        } else {
            break;
        }
    }
    current.cloned()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PlayedChord {
    pub chord: Chord,
    pub played: Vec<i32>,
}

/// `uniformTakeChords(chords, beatsEach, totalBeats)`.
pub fn uniform_take_chords(chords: &[PlayedChord], beats_each: f64, total_beats: f64) -> Vec<TakeChord> {
    let mut out = Vec::new();
    if chords.is_empty() {
        return out;
    }
    let mut beat = 0.0;
    let mut i = 0;
    while beat < total_beats {
        let c = &chords[i % chords.len()];
        out.push(TakeChord { chord: c.chord.clone(), played: c.played.clone(), beat, length: js_min(beats_each, total_beats - beat) });
        beat += beats_each;
        i += 1;
    }
    out
}

/* ------------------------------------------------------------------ *
 *  Práctica guiada
 * ------------------------------------------------------------------ */

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeFrame {
    pub index: usize,
    pub round: u32,
    pub check: ChordCheck,
    pub holding: f64,
    pub advanced: bool,
    pub last_change_ms: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionStat {
    pub from: usize,
    pub to: usize,
    pub label: String,
    pub count: usize,
    pub average_ms: f64,
    pub best_ms: f64,
    pub last_ms: f64,
}

const PRACTICE_HOLD_MS: f64 = 300.0;
const PRACTICE_EXTRA_MIN_STRENGTH: f64 = 0.5;

/// `ProgressionPractice`: recorre una progresión acorde a acorde y mide cada cambio.
#[derive(Clone, Debug)]
pub struct ProgressionPractice {
    chords: Vec<Chord>,
    index: usize,
    round: u32,
    correct_since: Option<f64>,
    strummed_since_advance: bool,
    last_confirm_at: Option<f64>,
    last_change_ms: Option<f64>,
    times: OrderedMap<(usize, usize), Vec<f64>>,
}

impl ProgressionPractice {
    pub fn new(chords: Vec<Chord>) -> ProgressionPractice {
        ProgressionPractice {
            chords,
            index: 0,
            round: 0,
            correct_since: None,
            strummed_since_advance: false,
            last_confirm_at: None,
            last_change_ms: None,
            times: OrderedMap::new(),
        }
    }

    fn needs_new_strum(&self) -> bool {
        if self.chords.len() < 2 && self.round == 0 {
            return false;
        }
        if self.last_confirm_at.is_none() {
            return false;
        }
        let n = self.chords.len();
        let previous = &self.chords[(self.index + n - 1) % n];
        let had: HashSet<i32> = previous.notes.iter().map(chroma).collect();
        self.chords[self.index].notes.iter().all(|x| had.contains(&chroma(x)))
    }

    /// Falla como en TS si la progresión está vacía y algo suena.
    pub fn update(&mut self, heard: &[HeardNote], onset: bool, time_ms: f64) -> Result<PracticeFrame, String> {
        if onset {
            self.strummed_since_advance = true;
        }
        let check = match self.chords.get(self.index) {
            Some(target) => check_against_chord(target, heard, PRACTICE_EXTRA_MIN_STRENGTH),
            None if heard.is_empty() => ChordCheck { status: CheckStatus::Silent, played: vec![], missing: vec![], optional_missing: vec![], extra: vec![] },
            None => return Err("progresión vacía".into()),
        };
        let ready = check.status == CheckStatus::Correct && (!self.needs_new_strum() || self.strummed_since_advance);

        let mut advanced = false;
        let mut holding = 0.0;
        if ready {
            let since = *self.correct_since.get_or_insert(time_ms);
            holding = js_min(1.0, (time_ms - since) / PRACTICE_HOLD_MS);
            if time_ms - since >= PRACTICE_HOLD_MS {
                let n = self.chords.len();
                if let Some(last) = self.last_confirm_at {
                    let elapsed = js_max(0.0, since - last);
                    let previous_index = (self.index + n - 1) % n;
                    let key = (previous_index, self.index);
                    match self.times.get_mut(&key) {
                        Some(list) => list.push(elapsed),
                        None => self.times.set(key, vec![elapsed]),
                    }
                    self.last_change_ms = Some(elapsed);
                }
                self.last_confirm_at = Some(time_ms);
                self.index = (self.index + 1) % n;
                if self.index == 0 {
                    self.round += 1;
                }
                self.correct_since = None;
                self.strummed_since_advance = false;
                advanced = true;
                holding = 0.0;
            }
        } else {
            self.correct_since = None;
        }
        Ok(PracticeFrame { index: self.index, round: self.round, check, holding, advanced, last_change_ms: self.last_change_ms })
    }

    /// Estadísticas por cambio, del más lento al más rápido.
    pub fn stats(&self) -> Vec<TransitionStat> {
        let mut out: Vec<TransitionStat> = self
            .times
            .0
            .iter()
            .map(|((from, to), list)| TransitionStat {
                from: *from,
                to: *to,
                label: format!("{} → {}", chord_symbol(&self.chords[*from]), chord_symbol(&self.chords[*to])),
                count: list.len(),
                average_ms: list.iter().fold(0.0, |a, b| a + b) / list.len() as f64,
                best_ms: js_min_of(list.iter().copied()),
                last_ms: list[list.len() - 1],
            })
            .collect();
        out.sort_by(|a, b| b.average_ms.partial_cmp(&a.average_ms).unwrap_or(std::cmp::Ordering::Equal));
        out
    }
}
