//! El reloj de una partitura y lo que ven las vistas que se mueven a la par (port de apps/studio/src/scoreTime.ts y
//! de `scoreEvents` de scoreLoader.ts).
use imelody_core::score::analysis::{default_tempo, ScoreBreakdown};
use imelody_core::score::musicxml::{js_round, Score};
use imelody_core::score::perform::expressive_tempo;
use imelody_core::tab::tab::TabEvent;
use imelody_core::theory::chord::chord_symbol;

/// Un compás en segundos con su acorde.
#[derive(Clone, Debug, PartialEq)]
pub struct Compas {
    pub start: f64,
    pub end: f64,
    pub bar: String,
}

/// `ScoreClock`: negras ↔ segundos respetando los cambios de tempo de cada compás.
#[derive(Clone, Debug)]
pub struct Reloj {
    pts: Vec<(f64, f64)>,
    pub bars: Vec<Compas>,
    pub beats_per_bar: f64,
    pub total: f64,
}

impl Reloj {
    pub fn new(score: &Score, breakdown: &ScoreBreakdown) -> Reloj {
        let ms = &score.measures;
        let warp = expressive_tempo(score);
        let mut pts: Vec<(f64, f64)> = Vec::new();
        let mut written: Option<f64> = None;
        let mut sec = 0.0;
        for m in ms {
            if let Some(t) = m.tempo.filter(|t| *t > 10.0) {
                written = Some(t);
            }
            let tempo = written.unwrap_or_else(|| default_tempo(m.beats, m.beat_type));
            let steps = 1f64.max(js_round(m.length * 8.0)) as usize;
            for i in 0..steps {
                let b = m.start + (i as f64 * m.length) / steps as f64;
                pts.push((b, sec));
                sec += ((m.length / steps as f64) * (60.0 / tempo)) / warp(b + m.length / steps as f64 / 2.0);
            }
        }
        pts.push((ms.last().map(|m| m.start + m.length).unwrap_or(0.0), sec));
        // El compás más frecuente manda en el dibujo de la tablatura (Map de JS: orden de inserción, orden estable).
        let mut counts: Vec<(f64, usize)> = Vec::new();
        for m in ms {
            match counts.iter_mut().find(|(l, _)| *l == m.length) {
                Some(c) => c.1 += 1,
                None => counts.push((m.length, 1)),
            }
        }
        counts.sort_by(|a, b| b.1.cmp(&a.1));
        let beats_per_bar = counts.first().map(|c| c.0).filter(|l| *l != 0.0 && !l.is_nan()).unwrap_or(4.0);
        let mut r = Reloj { pts, bars: vec![], beats_per_bar, total: sec };
        let chord_of = |i: usize| {
            // Map: la última entrada de un mismo compás gana.
            breakdown.chords.iter().rev().find(|c| c.measure == i).map(|c| c.chord.as_ref().map(chord_symbol).unwrap_or_default()).unwrap_or_default()
        };
        r.bars = ms.iter().map(|m| Compas { start: r.sec_at(m.start), end: r.sec_at(m.start + m.length), bar: chord_of(m.index) }).collect();
        r
    }

    fn interp(&self, by_beat: bool, x: f64) -> f64 {
        let key = |p: &(f64, f64)| if by_beat { p.0 } else { p.1 };
        let other = |p: &(f64, f64)| if by_beat { p.1 } else { p.0 };
        let pts = &self.pts;
        let (mut lo, mut hi) = (0usize, pts.len() - 1);
        while lo < hi {
            let mid = (lo + hi).div_ceil(2);
            if key(&pts[mid]) <= x {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        let a = &pts[lo];
        let b = &pts[(lo + 1).min(pts.len() - 1)];
        if key(b) <= key(a) {
            return other(a) + (x - key(a)) * if by_beat { 0.6 } else { 1.0 / 0.6 };
        }
        other(a) + ((other(b) - other(a)) * (x - key(a))) / (key(b) - key(a))
    }

    /// Negra (desde el principio) → segundo.
    pub fn sec_at(&self, beat: f64) -> f64 {
        self.interp(true, beat)
    }

    /// Segundo → negra.
    pub fn beat_at(&self, t: f64) -> f64 {
        self.interp(false, t)
    }
}

/// `uniformEvents`: las notas de la tablatura pasadas a «compases iguales».
pub fn uniform_events(score: &Score, events: &[TabEvent], beats_per_bar: f64) -> Vec<TabEvent> {
    let ms = &score.measures;
    let mut i = 0usize;
    events
        .iter()
        .map(|e| {
            while i + 1 < ms.len() && ms[i + 1].start <= e.start + 1e-6 {
                i += 1;
            }
            while i > 0 && ms[i].start > e.start + 1e-6 {
                i -= 1;
            }
            let m = ms.get(i);
            let k = match m {
                Some(m) if m.length > 0.0 => beats_per_bar / m.length,
                _ => 1.0,
            };
            TabEvent {
                start: i as f64 * beats_per_bar + (e.start - m.map(|m| m.start).unwrap_or(0.0)) * k,
                duration: e.duration * k,
                ..e.clone()
            }
        })
        .collect()
}

/// Una nota que suena (las ligadas, unidas). En negras.
#[derive(Clone, Debug, PartialEq)]
pub struct Sonando {
    pub midi: f64,
    pub start: f64,
    pub end: f64,
    pub staff: f64,
}

/// `soundingNotes(score, [part], null)`.
pub fn sounding_notes(score: &Score, part: usize) -> Vec<Sonando> {
    let mut out: Vec<Sonando> = Vec::new();
    if let Some(p) = score.parts.get(part) {
        let mut open: Vec<((f64, f64), usize)> = Vec::new();
        let mut sorted: Vec<_> = p.notes.iter().collect();
        sorted.sort_by(|a, b| (a.start - b.start).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
        for n in sorted {
            if n.grace {
                continue;
            }
            let k = (n.midi, n.staff);
            let prev = open.iter().find(|(x, _)| *x == k).map(|(_, i)| *i);
            if let Some(pi) = prev {
                if n.tie_stop && (out[pi].end - n.start).abs() < 0.02 {
                    out[pi].end = n.start + n.duration;
                    continue;
                }
            }
            out.push(Sonando { midi: n.midi, start: n.start, end: n.start + 0.05f64.max(n.duration), staff: n.staff });
            let idx = out.len() - 1;
            match open.iter_mut().find(|(x, _)| *x == k) {
                Some(e) => e.1 = idx,
                None => open.push((k, idx)),
            }
        }
    }
    out.sort_by(|a, b| {
        let d = a.start - b.start;
        let d = if d != 0.0 { d } else { a.midi - b.midi };
        d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
    });
    out
}

/// `scoreEvents`: lo que suena en una parte (o un pentagrama), agrupado por momentos.
pub fn score_events(score: &Score, part: usize, staves: Option<&[f64]>) -> Vec<TabEvent> {
    let Some(p) = score.parts.get(part) else { return vec![] };
    let mut by_start: Vec<TabEvent> = Vec::new();
    for n in &p.notes {
        if n.tie_stop || n.grace || staves.is_some_and(|s| !s.is_empty() && !s.contains(&n.staff)) {
            continue;
        }
        let key = js_round(n.start * 1000.0) / 1000.0;
        let idx = match by_start.iter().position(|e| e.start == key) {
            Some(i) => i,
            None => {
                by_start.push(TabEvent { start: key, duration: n.duration, midis: vec![], hint: None, exact: None });
                by_start.len() - 1
            }
        };
        let e = &mut by_start[idx];
        e.midis.push(n.midi);
        let d = if n.duration != 0.0 && !n.duration.is_nan() { n.duration } else { e.duration };
        e.duration = if e.duration.is_nan() || d.is_nan() { f64::NAN } else { e.duration.min(d) };
    }
    by_start.sort_by(|a, b| (a.start - b.start).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
    by_start
}
