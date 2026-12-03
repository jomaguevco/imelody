//! Partitura de piano completa (analysis/pianoScore.ts): dos pentagramas, acordes enteros,
//! silencios, ligaduras, tresillos y el cifrado encima; y su MusicXML.
use serde::{Deserialize, Serialize};

use super::lead_sheet::{accidental_name, figures, js_pc, key_mode_tag, strip_root, tempo_of, xml_escape, xml_kind, KeySpeller, SheetChord, SheetLevel, XmlOptions};
use super::listen::{js_max, js_min, js_round};
use super::song_export::{beat_clock, ord, or_num, split_ws, TimedBar};
use crate::score::musicxml::js_num_str;
use crate::theory::chord::parse_chord_symbol;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PianoEvent {
    pub beat: f64,
    pub length: f64,
    pub midis: Vec<f64>,
    pub tie_start: Vec<f64>,
    pub tie_stop: Vec<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tuplet: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PianoMeasure {
    pub right: Vec<PianoEvent>,
    pub left: Vec<PianoEvent>,
    pub chords: Vec<SheetChord>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PianoSheet {
    pub measures: Vec<PianoMeasure>,
    pub beats_per_bar: f64,
}

const SPLIT: f64 = 60.0;

#[derive(Clone, Debug)]
struct QNote {
    start: f64,
    end: f64,
    midi: f64,
    hand: Option<f64>,
}

struct Chunk {
    start: f64,
    end: f64,
    midis: Vec<f64>,
}

/// Lista de números con la igualdad de un Set de JS.
fn set_has(s: &[f64], x: f64) -> bool {
    s.contains(&x)
}

fn set_add(s: &mut Vec<f64>, x: f64) {
    if !s.contains(&x) {
        s.push(x);
    }
}

fn hand_line(notes: &[QNote], min_len: &dyn Fn(f64) -> f64, total: f64, legato: f64) -> Vec<Chunk> {
    let mut by_start: Vec<(f64, Vec<QNote>)> = Vec::new();
    for n in notes {
        if n.start >= total {
            continue;
        }
        match by_start.iter_mut().find(|(s, _)| *s == n.start) {
            Some((_, list)) => {
                if !list.iter().any(|x| x.midi == n.midi) {
                    list.push(n.clone());
                }
            }
            None => by_start.push((n.start, vec![n.clone()])),
        }
    }
    let mut starts: Vec<f64> = by_start.iter().map(|(s, _)| *s).collect();
    starts.sort_by(|a, b| ord(a - b));
    starts
        .iter()
        .enumerate()
        .map(|(i, &s)| {
            let group = &by_start.iter().find(|(x, _)| *x == s).unwrap().1;
            let next = starts.get(i + 1).copied().unwrap_or(total);
            let longest = group.iter().map(|n| n.end).fold(f64::NEG_INFINITY, js_max);
            let mut end = js_min(js_min(next, js_max(s + min_len(s), longest)), total);
            if next < total && next - end > 1e-6 && next - end <= legato + 1e-6 {
                end = next;
            }
            let mut midis: Vec<f64> = Vec::new();
            for n in group {
                set_add(&mut midis, n.midi);
            }
            midis.sort_by(|a, b| ord(a - b));
            Chunk { start: s, end, midis }
        })
        .collect()
}

fn layout(line: &[Chunk], bars: usize, bpb: f64, triplets: &[f64]) -> Vec<Vec<PianoEvent>> {
    let mut out: Vec<Vec<PianoEvent>> = vec![Vec::new(); bars];
    let mut push = |from: f64, to: f64, midis: &[f64]| {
        let mut at = from;
        let mut first = true;
        let ties = |cond: bool| if !midis.is_empty() && cond { midis.to_vec() } else { vec![] };
        while at < to - 1e-6 {
            let bar_f = (at / bpb + 1e-6).floor();
            if bar_f >= bars as f64 {
                break;
            }
            let bar = bar_f as usize;
            let bar_end = (bar_f + 1.0) * bpb;
            let beat_idx = (at + 1e-6).floor();
            if set_has(triplets, beat_idx) {
                let seg_end = js_min(to, beat_idx + 1.0);
                let len = js_round((seg_end - at) * 3.0) / 3.0;
                if len > 1e-6 {
                    let pieces: Vec<f64> = if (len - 1.0).abs() < 1e-6 {
                        vec![1.0]
                    } else if len > 0.5 {
                        vec![2.0 / 3.0]
                    } else {
                        vec![1.0 / 3.0]
                    };
                    let mut b = at - bar_f * bpb;
                    for pl in pieces {
                        let last = seg_end >= to - 1e-6;
                        out[bar].push(PianoEvent { beat: b, length: pl, midis: midis.to_vec(), tie_start: ties(!last), tie_stop: ties(!first), tuplet: Some(pl < 1.0 - 1e-6) });
                        first = false;
                        b += pl;
                    }
                }
                at = seg_end;
                continue;
            }
            let mut next_trip = bar_end;
            let mut k = beat_idx + 1.0;
            while k < bar_end {
                if set_has(triplets, k) {
                    next_trip = k;
                    break;
                }
                k += 1.0;
            }
            let seg_end = js_min(js_min(to, bar_end), next_trip);
            let figs = figures(at - bar_f * bpb, seg_end - at, bpb, midis.is_empty());
            let mut b = at - bar_f * bpb;
            for (k, &len) in figs.iter().enumerate() {
                let last = k == figs.len() - 1 && seg_end >= to - 1e-6;
                out[bar].push(PianoEvent { beat: b, length: len, midis: midis.to_vec(), tie_start: ties(!last), tie_stop: ties(!first), tuplet: None });
                first = false;
                b += len;
            }
            at = seg_end;
        }
    };
    let mut cursor = 0.0;
    for ev in line {
        if ev.start > cursor + 1e-6 {
            push(cursor, ev.start, &[]);
        }
        push(ev.start, ev.end, &ev.midis);
        cursor = js_max(cursor, ev.end);
    }
    if cursor < bars as f64 * bpb - 1e-6 {
        push(cursor, bars as f64 * bpb, &[]);
    }
    out
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PianoSheetOptions {
    #[serde(default)]
    pub level: Option<SheetLevel>,
    #[serde(default)]
    pub beats_per_bar: Option<f64>,
}

/// `pianoSheet(notes, bars, options)`; `clock` sustituye al reloj por compases (options.clock).
pub fn piano_sheet(notes: &[Vec<f64>], bars: &[TimedBar], options: &PianoSheetOptions, clock: Option<&dyn Fn(f64) -> f64>, chord_symbol: &dyn Fn(&str) -> String) -> PianoSheet {
    let level = options.level.unwrap_or(SheetLevel::Medio);
    let bpb = options.beats_per_bar.unwrap_or(4.0);
    let grid = if level == SheetLevel::Facil { 0.5 } else { 0.25 };
    let min_vel = match level {
        SheetLevel::Facil => 0.3,
        SheetLevel::Medio => 0.12,
        SheetLevel::Completo => 0.0,
    };
    let bc = beat_clock(bars, bpb);
    let clock = |t: f64| match clock {
        Some(c) => c(t),
        None => bc.at(t),
    };
    let total = bars.len() as f64 * bpb;
    let at = |n: &Vec<f64>, i: usize| n.get(i).copied().unwrap_or(f64::NAN);
    let vel = |n: &Vec<f64>| n.get(3).copied().unwrap_or(1.0);
    let kept: Vec<&Vec<f64>> = notes.iter().filter(|n| at(n, 1) > at(n, 0) && vel(n) >= min_vel).collect();
    let mut fine: Vec<f64> = Vec::new();
    if level == SheetLevel::Medio {
        let mut per: Vec<(f64, Vec<f64>)> = Vec::new();
        for n in &kept {
            let b = clock(n[0]);
            let k = (b + 0.06).floor();
            let r = js_round((b - k) * 12.0);
            match per.iter_mut().find(|(x, _)| *x == k) {
                Some((_, s)) => set_add(s, r),
                None => per.push((k, vec![r])),
            }
            let f = b - k;
            if (f - 0.25).abs() < 0.04 || (f - 0.75).abs() < 0.04 {
                set_add(&mut fine, k);
            }
        }
        for (k, s) in &per {
            if s.len() >= 3 {
                set_add(&mut fine, *k);
            }
        }
    }
    let simple = |b: f64| -> f64 {
        let beat = js_round(b);
        if (b - beat).abs() < (if level == SheetLevel::Completo { 0.06 } else { 0.09 }) {
            return beat;
        }
        let eighth = js_round(b * 2.0) / 2.0;
        if (b - eighth).abs() < (if level == SheetLevel::Completo { 0.05 } else { 0.08 }) {
            return eighth;
        }
        if level == SheetLevel::Medio && !set_has(&fine, (b + 0.06).floor()) {
            return eighth;
        }
        js_round(b / grid) * grid
    };
    let triplets: Vec<f64> = if level == SheetLevel::Facil { vec![] } else { triplet_beats(&kept.iter().map(|n| clock(n[0])).collect::<Vec<_>>()) };
    let q = |b: f64| if set_has(&triplets, (b + 0.04).floor()) { js_round(b * 3.0) / 3.0 } else { simple(b) };
    let min_len = |s: f64| if set_has(&triplets, (s + 1e-6).floor()) { 1.0 / 3.0 } else { grid };
    let qn: Vec<QNote> = kept
        .iter()
        .map(|n| {
            let start = q(clock(n[0]));
            QNote { start, end: js_max(start + min_len(start), q(clock(n[1]))), midi: n[2], hand: n.get(4).copied() }
        })
        .filter(|n| n.start >= 0.0 && n.start < total)
        .collect();
    let mut right: Vec<QNote> = qn.iter().filter(|n| n.hand.map_or(n.midi >= SPLIT, |h| h == 1.0)).cloned().collect();
    let mut left: Vec<QNote> = qn.iter().filter(|n| n.hand.map_or(n.midi < SPLIT, |h| h == 0.0)).cloned().collect();
    if level == SheetLevel::Facil {
        let thin = |list: &[QNote], keep: usize, top: bool| -> Vec<QNote> {
            let mut by: Vec<(f64, Vec<QNote>)> = Vec::new();
            for n in list {
                match by.iter_mut().find(|(s, _)| *s == n.start) {
                    Some((_, g)) => g.push(n.clone()),
                    None => by.push((n.start, vec![n.clone()])),
                }
            }
            by.into_iter()
                .flat_map(|(_, mut g)| {
                    g.sort_by(|a, b| if top { ord(b.midi - a.midi) } else { ord(a.midi - b.midi) });
                    g.truncate(keep);
                    g
                })
                .collect()
        };
        right = thin(&right, 3, true);
        left = thin(&left, 2, false);
    }
    let merge_echoes = |list: Vec<QNote>| -> Vec<QNote> {
        if level == SheetLevel::Completo {
            return list;
        }
        let mut sorted = list;
        sorted.sort_by(|a, b| ord(a.start - b.start));
        let mut groups: Vec<Vec<QNote>> = Vec::new();
        for n in sorted {
            match groups.last_mut() {
                Some(g) if (g[0].start - n.start).abs() < 1e-6 => g.push(n),
                _ => groups.push(vec![n]),
            }
        }
        let mut out: Vec<QNote> = Vec::new();
        // El grupo anterior: posiciones en `out`.
        let mut prev: Option<(usize, usize)> = None;
        for g in groups {
            if let Some((p0, plen)) = prev {
                let prev_slice = &out[p0..p0 + plen];
                if g[0].start - prev_slice[0].start <= 0.25 + 1e-6 && g.iter().all(|n| prev_slice.iter().any(|p| p.midi == n.midi)) {
                    for n in &g {
                        let pi = out[p0..p0 + plen].iter().position(|x| x.midi == n.midi).unwrap() + p0;
                        out[pi].end = js_max(out[pi].end, n.end);
                    }
                    continue;
                }
            }
            let p0 = out.len();
            let plen = g.len();
            out.extend(g);
            prev = Some((p0, plen));
        }
        out
    };
    let right = merge_echoes(right);
    let left = merge_echoes(left);
    let legato = if level == SheetLevel::Completo { 0.25 } else { 0.5 };
    let right_bars = layout(&hand_line(&right, &min_len, total, legato), bars.len(), bpb, &triplets);
    let left_bars = layout(&hand_line(&left, &min_len, total, legato), bars.len(), bpb, &triplets);
    let mut last_sym: Option<String> = None;
    let measures = bars
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let syms: Vec<String> = split_ws(&b.bar).into_iter().map(chord_symbol).collect();
            let all: Vec<SheetChord> = if syms.len() > 1 && syms[1] != syms[0] {
                vec![SheetChord { beat: 0.0, symbol: syms[0].clone() }, SheetChord { beat: bpb / 2.0, symbol: syms[1].clone() }]
            } else if !syms.is_empty() {
                vec![SheetChord { beat: 0.0, symbol: syms[0].clone() }]
            } else {
                vec![]
            };
            let chords = all
                .into_iter()
                .filter(|c| {
                    let show = last_sym.as_deref() != Some(c.symbol.as_str());
                    last_sym = Some(c.symbol.clone());
                    show
                })
                .collect();
            PianoMeasure { right: right_bars[i].clone(), left: left_bars[i].clone(), chords }
        })
        .collect();
    PianoSheet { measures, beats_per_bar: bpb }
}

/// Tiempos en tresillo, como lista (el Set de TS en orden de inserción).
pub fn triplet_beats(onsets: &[f64]) -> Vec<f64> {
    let mut per: Vec<(f64, Vec<f64>)> = Vec::new();
    for &b in onsets {
        let k = (b + 0.04).floor();
        let f = b - k;
        if f < -0.04 || f > 0.96 {
            continue;
        }
        let v = js_max(0.0, f);
        match per.iter_mut().find(|(x, _)| *x == k) {
            Some((_, l)) => l.push(v),
            None => per.push((k, vec![v])),
        }
    }
    let mut out = Vec::new();
    for (k, fs) in &per {
        let mut distinct: Vec<f64> = Vec::new();
        for f in fs {
            set_add(&mut distinct, js_round(f * 12.0));
        }
        if distinct.len() < 2 {
            continue;
        }
        let e16 = |f: f64| (f - js_round(f * 4.0) / 4.0).abs();
        let e3 = |f: f64| (f - js_round(f * 3.0) / 3.0).abs();
        let clearly_third = fs.iter().any(|&f| e3(f) < 0.05 && e16(f) > 0.06);
        let sum16 = fs.iter().fold(0.0, |a, &f| a + e16(f));
        let sum3 = fs.iter().fold(0.0, |a, &f| a + e3(f));
        if clearly_third && fs.iter().all(|&f| e3(f) < 0.08) && sum3 < sum16 * 0.6 {
            set_add(&mut out, *k);
        }
    }
    out
}

#[derive(Clone, Debug, Serialize)]
pub struct SheetNote {
    pub midi: f64,
    pub start: f64,
    pub duration: f64,
}

pub fn piano_sheet_notes(sheet: &PianoSheet) -> Vec<SheetNote> {
    let mut out: Vec<SheetNote> = Vec::new();
    for hand in 0..2 {
        let mut open: Vec<(f64, usize)> = Vec::new();
        for (mi, m) in sheet.measures.iter().enumerate() {
            let events = if hand == 0 { &m.right } else { &m.left };
            for e in events {
                let start = mi as f64 * sheet.beats_per_bar + e.beat;
                let mut next: Vec<(f64, usize)> = Vec::new();
                for &midi in &e.midis {
                    let found = if e.tie_stop.contains(&midi) { open.iter().find(|(m, _)| *m == midi).map(|(_, i)| *i) } else { None };
                    let idx = match found {
                        Some(i) => {
                            out[i].duration += e.length;
                            i
                        }
                        None => {
                            out.push(SheetNote { midi, start, duration: e.length });
                            out.len() - 1
                        }
                    };
                    if e.tie_start.contains(&midi) {
                        match next.iter_mut().find(|(m, _)| *m == midi) {
                            Some(x) => x.1 = idx,
                            None => next.push((midi, idx)),
                        }
                    }
                }
                open = next;
            }
        }
    }
    out.sort_by(|a, b| ord(or_num(a.start - b.start, a.midi - b.midi)));
    out
}

fn type12(dur: f64) -> Option<(&'static str, bool)> {
    Some(match dur {
        x if x == 48.0 => ("whole", false),
        x if x == 36.0 => ("half", true),
        x if x == 24.0 => ("half", false),
        x if x == 18.0 => ("quarter", true),
        x if x == 12.0 => ("quarter", false),
        x if x == 9.0 => ("eighth", true),
        x if x == 6.0 => ("eighth", false),
        x if x == 3.0 => ("16th", false),
        _ => return None,
    })
}

fn harmony(symbol: &str) -> String {
    let Some(ch) = parse_chord_symbol(symbol) else { return String::new() };
    let alter = if ch.root.accidental != 0 { format!("<root-alter>{}</root-alter>", ch.root.accidental) } else { String::new() };
    format!(
        "<harmony print-frame=\"no\"><root><root-step>{}</root-step>{alter}</root><kind text=\"{}\">{}</kind><staff>1</staff></harmony>",
        ch.root.letter.as_str(),
        xml_escape(&strip_root(symbol)),
        xml_kind(&ch.kind)
    )
}

pub fn piano_sheet_xml(sheet: &PianoSheet, options: &XmlOptions) -> String {
    let key = options.key.as_ref();
    let sp = KeySpeller::new(key);
    const D: f64 = 12.0;
    let mut out: Vec<String> = Vec::new();
    out.push("<?xml version=\"1.0\" encoding=\"UTF-8\"?>".into());
    out.push("<!DOCTYPE score-partwise PUBLIC \"-//Recordare//DTD MusicXML 4.0 Partwise//EN\" \"http://www.musicxml.org/dtds/partwise.dtd\">".into());
    out.push("<score-partwise version=\"4.0\">".into());
    out.push(format!("<work><work-title>{}</work-title></work>", xml_escape(&options.title)));
    out.push(format!("<part-list><score-part id=\"P1\"><part-name>{}</part-name></score-part></part-list>", xml_escape(options.part_name.as_deref().unwrap_or("Piano"))));
    out.push("<part id=\"P1\">".into());
    let bpb = sheet.beats_per_bar;
    let bar_dur = js_num_str(bpb * D);
    for (mi, m) in sheet.measures.iter().enumerate() {
        out.push(format!("<measure number=\"{}\">", mi + 1));
        if mi == 0 {
            out.push(format!("<attributes><divisions>12</divisions><key><fifths>{}</fifths>{}</key>", sp.fifths, key_mode_tag(key)));
            out.push(format!("<time><beats>{}</beats><beat-type>4</beat-type></time><staves>2</staves>", js_num_str(bpb)));
            out.push("<clef number=\"1\"><sign>G</sign><line>2</line></clef><clef number=\"2\"><sign>F</sign><line>4</line></clef></attributes>".into());
            if let Some(t) = tempo_of(options) {
                let r = js_num_str(js_round(t));
                out.push(format!("<direction placement=\"above\"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>{r}</per-minute></metronome></direction-type><staff>1</staff><sound tempo=\"{r}\"/></direction>"));
            }
        }
        let hand = |out: &mut Vec<String>, events: &[PianoEvent], staff: i32, with_chords: bool| {
            let voice = if staff == 1 { 1 } else { 5 };
            let mut shown: Vec<(String, i32)> = Vec::new();
            let whole = events.len() == 1 && events[0].midis.is_empty() && (events[0].length - bpb).abs() < 1e-6;
            if whole {
                if with_chords {
                    for c in &m.chords {
                        out.push(harmony(&c.symbol));
                    }
                }
                out.push(format!("<note><rest measure=\"yes\"/><duration>{bar_dur}</duration><voice>{voice}</voice><staff>{staff}</staff></note>"));
                return;
            }
            for e in events {
                if with_chords {
                    for c in &m.chords {
                        if (c.beat - e.beat).abs() < 1e-6 {
                            out.push(harmony(&c.symbol));
                        }
                    }
                }
                let dur = js_round(e.length * D);
                let tuplet = e.tuplet.unwrap_or(false);
                let (ty, dot) = if tuplet {
                    if dur == 4.0 {
                        ("eighth", false)
                    } else {
                        ("quarter", false)
                    }
                } else {
                    type12(dur).unwrap_or(("16th", false))
                };
                let dot_s = if dot { "<dot/>" } else { "" };
                let tm = if tuplet { "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>" } else { "" };
                let group_start = tuplet && (e.beat - js_round(e.beat)).abs() < 1e-6;
                let group_stop = tuplet && (e.beat + e.length - js_round(e.beat + e.length)).abs() < 1e-6;
                let tuplet_mark = format!("{}{}", if group_start { "<tuplet type=\"start\" bracket=\"yes\"/>" } else { "" }, if group_stop { "<tuplet type=\"stop\"/>" } else { "" });
                let dur_s = js_num_str(dur);
                if e.midis.is_empty() {
                    let nt = if tuplet_mark.is_empty() { String::new() } else { format!("<notations>{tuplet_mark}</notations>") };
                    out.push(format!("<note><rest/><duration>{dur_s}</duration><voice>{voice}</voice><type>{ty}</type>{dot_s}{tm}<staff>{staff}</staff>{nt}</note>"));
                    continue;
                }
                for (k, &midi) in e.midis.iter().enumerate() {
                    let n = sp.spell(js_pc(midi));
                    let octave = sp.octave_of(midi, &n);
                    let where_ = format!("{}{}", n.letter.as_str(), js_num_str(octave));
                    let expected = shown.iter().find(|(w, _)| *w == where_).map_or_else(|| sp.sig(n.letter), |(_, a)| *a);
                    let stop = e.tie_stop.contains(&midi);
                    let start = e.tie_start.contains(&midi);
                    let accidental = if !stop && expected != n.accidental { Some(accidental_name(n.accidental)) } else { None };
                    match shown.iter_mut().find(|(w, _)| *w == where_) {
                        Some(s) => s.1 = n.accidental,
                        None => shown.push((where_, n.accidental)),
                    }
                    let alter = if n.accidental != 0 { format!("<alter>{}</alter>", n.accidental) } else { String::new() };
                    let ties = format!("{}{}", if stop { "<tie type=\"stop\"/>" } else { "" }, if start { "<tie type=\"start\"/>" } else { "" });
                    let marks = format!("{}{}{}", if stop { "<tied type=\"stop\"/>" } else { "" }, if start { "<tied type=\"start\"/>" } else { "" }, if k == 0 { tuplet_mark.as_str() } else { "" });
                    let notations = if marks.is_empty() { String::new() } else { format!("<notations>{marks}</notations>") };
                    let acc = accidental.map_or(String::new(), |a| format!("<accidental>{a}</accidental>"));
                    out.push(format!(
                        "<note>{}<pitch><step>{}</step>{alter}<octave>{}</octave></pitch><duration>{dur_s}</duration>{ties}<voice>{voice}</voice><type>{ty}</type>{dot_s}{acc}{tm}<staff>{staff}</staff>{notations}</note>",
                        if k > 0 { "<chord/>" } else { "" },
                        n.letter.as_str(),
                        js_num_str(octave)
                    ));
                }
            }
        };
        hand(&mut out, &m.right, 1, true);
        out.push(format!("<backup><duration>{bar_dur}</duration></backup>"));
        hand(&mut out, &m.left, 2, false);
        out.push("</measure>".into());
    }
    out.push("</part></score-partwise>".into());
    out.join("\n")
}
