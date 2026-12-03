//! Compases sospechosos de una transcripción de piano (analysis/barCheck.ts): notas fuera de la
//! armonía, acordes imposibles y demasiadas notas para el tempo.
use serde::Serialize;

use super::listen::{js_max, js_min, js_round};
use super::piano_playable::{playable_piano, PlayableOptions};
use super::song_export::{split_ws, TimedBar};
use crate::score::musicxml::js_num_str;
use crate::theory::chord::parse_chord_symbol;
use crate::theory::key::{key_scale, Key};
use crate::theory::note::chroma;

#[derive(Clone, Debug, Serialize)]
pub struct SuspectBar {
    pub bar: usize,
    pub score: f64,
    pub why: String,
}

pub fn suspicious_bars(notes: &[[f64; 4]], bars: &[TimedBar], key: Option<&Key>) -> Vec<SuspectBar> {
    let scale: Vec<f64> = key.map_or(vec![], |k| key_scale(k).notes.iter().map(|n| chroma(n) as f64).collect());
    let kept = playable_piano(notes, &PlayableOptions::default());
    let bar_of = |t: f64| -> i64 {
        if bars.is_empty() {
            return -1;
        }
        let (mut lo, mut hi) = (0usize, bars.len() - 1);
        if t < bars[0].start || t >= bars[hi].end {
            return -1;
        }
        while lo < hi {
            let mid = (lo + hi + 1) >> 1;
            if bars[mid].start <= t {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        lo as i64
    };
    let mut raw = vec![0i64; bars.len()];
    let mut playable = vec![0i64; bars.len()];
    for n in notes {
        let b = bar_of(n[0]);
        if b >= 0 {
            raw[b as usize] += 1;
        }
    }
    for n in &kept {
        let b = bar_of(n[0]);
        if b >= 0 {
            playable[b as usize] += 1;
        }
    }
    let mut out = Vec::new();
    for (i, bar) in bars.iter().enumerate() {
        let in_bar: Vec<&[f64; 5]> = kept.iter().filter(|n| n[0] >= bar.start && n[0] < bar.end).collect();
        if in_bar.is_empty() {
            continue;
        }
        let mut chord_pcs: Vec<f64> = Vec::new();
        for sym in split_ws(&bar.bar) {
            if let Some(c) = parse_chord_symbol(sym) {
                for nn in &c.notes {
                    chord_pcs.push(chroma(nn) as f64);
                }
            }
        }
        let mut total = 0.0;
        let mut outside = 0.0;
        for n in &in_bar {
            let w = js_max(0.05, n[1] - n[0]) * (0.3 + n[3]);
            total += w;
            let pc = ((n[2] % 12.0) + 12.0) % 12.0;
            let in_scale = if scale.is_empty() { true } else { scale.contains(&pc) };
            if !chord_pcs.contains(&pc) && !in_scale {
                outside += w;
            }
        }
        let mut reasons: Vec<String> = Vec::new();
        let mut score = 0.0;
        let off = if total > 0.0 { outside / total } else { 0.0 };
        if off > 0.2 {
            reasons.push(format!("{} % de notas fuera de la armonía", js_num_str(js_round(off * 100.0))));
            score += js_min(1.0, off * 1.5);
        }
        let dropped = raw[i] - playable[i];
        if dropped >= 3 {
            reasons.push(format!("{dropped} notas imposibles de tocar a la vez"));
            score += js_min(1.0, dropped as f64 / 8.0);
        }
        let beat_sec = (bar.end - bar.start) / 4.0;
        let per_beat = in_bar.len() as f64 / 4.0;
        if per_beat > 8.0 || in_bar.len() as f64 / js_max(0.2, beat_sec * 4.0) > 12.0 {
            reasons.push("demasiadas notas para ese tempo".into());
            score += 0.6;
        }
        if !reasons.is_empty() {
            out.push(SuspectBar { bar: i, score: js_min(1.0, score), why: reasons.join(" · ") });
        }
    }
    out
}
