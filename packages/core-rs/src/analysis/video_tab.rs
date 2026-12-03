//! Notas con su momento (en segundos) → eventos de tablatura (analysis/videoTab.ts).
use serde::Deserialize;

use super::listen::{js_max, js_min, js_round};
use super::song_export::{ord, or_num, TimedBar};
use crate::tab::tab::{tuning_by_id, Hint, TabEvent};

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct TimedTabNote {
    pub time: f64,
    pub midi: f64,
    #[serde(default)]
    pub string: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct VideoTabNote {
    pub onset: f64,
    pub midi: f64,
    pub string: f64,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct VideoTabFile {
    #[serde(default)]
    pub found: bool,
    #[serde(default)]
    pub instrument: Option<String>,
    #[serde(default)]
    pub notes: Option<Vec<VideoTabNote>>,
}

pub fn video_tab_tuning(v: &VideoTabFile) -> &'static str {
    if v.instrument.as_deref() == Some("ukulele") {
        "ukulele"
    } else {
        "guitar"
    }
}

pub fn timed_notes_to_tab_events(notes: &[TimedTabNote], bars: &[TimedBar], beats_per_bar: f64, tuning_id: &str, grid: f64) -> Vec<TabEvent> {
    if bars.is_empty() || notes.is_empty() {
        return vec![];
    }
    let n = tuning_by_id(tuning_id).strings.len() as f64;
    let beat_of = |t: f64| -> f64 {
        let b = bars.iter().position(|x| t < x.end).unwrap_or(bars.len() - 1);
        let bar = &bars[b];
        let len = or_num(bar.end - bar.start, 1.0);
        b as f64 * beats_per_bar + ((t - bar.start) / len) * beats_per_bar
    };
    let mut groups: Vec<(f64, Vec<TimedTabNote>)> = Vec::new();
    for note in notes {
        if note.time < bars[0].start - 0.5 {
            continue;
        }
        let pos = js_max(0.0, js_round(beat_of(note.time) / grid) * grid);
        match groups.iter_mut().find(|(p, _)| *p == pos) {
            Some((_, g)) => {
                if !g.iter().any(|x| x.midi == note.midi) {
                    g.push(*note);
                }
            }
            None => groups.push((pos, vec![*note])),
        }
    }
    let mut starts: Vec<f64> = groups.iter().map(|(p, _)| *p).collect();
    starts.sort_by(|a, b| ord(a - b));
    starts
        .iter()
        .enumerate()
        .map(|(i, &start)| {
            let g = &groups.iter().find(|(p, _)| *p == start).unwrap().1;
            let next = starts.get(i + 1).copied().unwrap_or(start + 1.0);
            let hint: Vec<Hint> = g
                .iter()
                .filter_map(|x| x.string.filter(|&s| s >= 1.0 && s <= n).map(|s| Hint { string: n - s, midi: x.midi }))
                .collect();
            let mut midis: Vec<f64> = g.iter().map(|x| x.midi).collect();
            midis.sort_by(|a, b| ord(a - b));
            let has = !hint.is_empty();
            TabEvent { start, duration: js_max(grid, js_min(2.0, next - start)), midis, hint: if has { Some(hint) } else { None }, exact: if has { Some(true) } else { None } }
        })
        .collect()
}

pub fn video_tab_events(v: &VideoTabFile, bars: &[TimedBar], beats_per_bar: f64) -> Vec<TabEvent> {
    let Some(notes) = v.notes.as_ref().filter(|n| v.found && !n.is_empty()) else { return vec![] };
    let list: Vec<TimedTabNote> = notes.iter().map(|x| TimedTabNote { time: x.onset, midi: x.midi, string: Some(x.string) }).collect();
    timed_notes_to_tab_events(&list, bars, beats_per_bar, video_tab_tuning(v), 0.25)
}
