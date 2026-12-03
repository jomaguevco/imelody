//! Instrumentos de cuerda y digitaciones (theory/instrument.ts + theory/chord-shapes.ts).
use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use super::chord::{chord_type, Chord};
use super::interval::{interval_number, interval_quality, Interval};
use super::note::{chroma, from_midi, parse_note, to_midi, Note, Pitch};
use super::scale::Scale;

pub fn degree_symbol(iv: &Interval) -> String {
    let num = interval_number(iv);
    if num == 1 {
        return "R".into();
    }
    let q = interval_quality(iv);
    let simple = (num - 1) % 7 + 1;
    let perfect = matches!(simple, 1 | 4 | 5 | 8);
    let acc = if perfect {
        match q {
            "A" => "♯",
            "AA" => "♯♯",
            "d" => "♭",
            "dd" => "♭♭",
            _ => "",
        }
    } else {
        match q {
            "M" => "",
            "m" => "♭",
            "A" => "♯",
            "AA" => "♯♯",
            "d" => "♭♭",
            "dd" => "♭♭♭",
            _ => "",
        }
    };
    format!("{acc}{num}")
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToneRole {
    pub note: Note,
    pub chroma: i32,
    pub label: String,
    pub degree: i32,
    pub is_root: bool,
}

/// `byChroma` es un Map en TS; aquí, un mapa con clave numérica (en JSON, objeto con claves de texto).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Highlight {
    pub roles: Vec<ToneRole>,
    pub root_chroma: Option<i32>,
    #[serde(default)]
    pub by_chroma: BTreeMap<i32, ToneRole>,
}

fn build_highlight(roles: Vec<ToneRole>, root_chroma: Option<i32>) -> Highlight {
    let mut by = BTreeMap::new();
    for r in &roles {
        if !by.contains_key(&r.chroma) || r.is_root {
            by.insert(r.chroma, r.clone());
        }
    }
    Highlight { roles, root_chroma, by_chroma: by }
}

pub fn chord_highlight(c: &Chord) -> Highlight {
    let ivs = chord_type(&c.kind).map(|d| d.intervals());
    let roles = c
        .notes
        .iter()
        .enumerate()
        .map(|(i, n)| {
            let iv = ivs.as_ref().and_then(|v| v.get(i));
            let num = iv.map(interval_number).unwrap_or(i as i32 + 1);
            ToneRole { note: *n, chroma: chroma(n), label: iv.map(degree_symbol).unwrap_or_else(|| num.to_string()), degree: (num - 1) % 7 + 1, is_root: i == 0 }
        })
        .collect();
    build_highlight(roles, Some(chroma(&c.root)))
}

pub fn scale_highlight(s: &Scale) -> Highlight {
    let roles = s
        .notes
        .iter()
        .enumerate()
        .map(|(i, n)| {
            let iv = s.intervals.get(i);
            let num = iv.map(interval_number).unwrap_or(i as i32 + 1);
            ToneRole { note: *n, chroma: chroma(n), label: iv.map(degree_symbol).unwrap_or_else(|| (i + 1).to_string()), degree: (num - 1) % 7 + 1, is_root: i == 0 }
        })
        .collect();
    build_highlight(roles, Some(chroma(&s.tonic)))
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct StringInstrument {
    pub id: String,
    pub label: String,
    pub strings: Vec<Pitch>,
    pub frets: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fretless: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub courses: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strummable: Option<bool>,
}

fn inst(id: &str, label: &str, s: &[&str], frets: i32, fretless: Option<bool>, courses: Option<bool>, strummable: Option<bool>) -> StringInstrument {
    StringInstrument { id: id.into(), label: label.into(), strings: s.iter().map(|x| parse_note(x).expect("afinación fija")).collect(), frets, fretless, courses, strummable }
}

pub fn string_instruments() -> Vec<StringInstrument> {
    vec![
        inst("guitar", "Guitarra", &["E2", "A2", "D3", "G3", "B3", "E4"], 12, None, None, Some(true)),
        inst("ukelele", "Ukelele", &["G4", "C4", "E4", "A4"], 12, None, None, Some(true)),
        inst("bass", "Bajo", &["E1", "A1", "D2", "G2"], 12, None, None, Some(true)),
        inst("charango", "Charango", &["G4", "C5", "E5", "A4", "E5"], 10, None, Some(true), Some(true)),
        inst("violin", "Violín", &["G3", "D4", "A4", "E5"], 8, Some(true), None, None),
    ]
}

pub fn get_string_instrument(id: &str) -> Option<StringInstrument> {
    string_instruments().into_iter().find(|i| i.id == id)
}

pub fn fret_chroma(open: &Pitch, fret: i32) -> i32 {
    (chroma(open) + fret).rem_euclid(12)
}

pub fn fret_pitch(open: &Pitch, fret: i32, use_flats: bool) -> Pitch {
    from_midi(to_midi(open) + fret, use_flats)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChordShape {
    pub frets: Vec<Option<i32>>,
    pub base_fret: i32,
    pub pitches: Vec<Pitch>,
    pub covered: i32,
}

/// Digitación rasgueada y tocable (búsqueda por ventanas de 4 trastes).
pub fn find_chord_shape(inst: &StringInstrument, h: &Highlight) -> Option<ChordShape> {
    let root = h.root_chroma?;
    if inst.fretless == Some(true) || inst.frets < 1 {
        return None;
    }
    // Orden de inserción del Set de TS.
    let mut need_list: Vec<i32> = Vec::new();
    for r in &h.roles {
        if !need_list.contains(&r.chroma) {
            need_list.push(r.chroma);
        }
    }
    let need: HashSet<i32> = need_list.iter().copied().collect();
    let strings = &inst.strings;
    let n = strings.len();
    let span = 3;
    let max_start = inst.frets.min(11);
    let mut best: Option<ChordShape> = None;
    let mut best_score = f64::NEG_INFINITY;

    let mut evaluate = |frets: &[Option<i32>]| {
        struct Son {
            idx: usize,
            fret: i32,
            pitch: Pitch,
            chroma: i32,
        }
        let sounding: Vec<Son> = (0..n)
            .filter_map(|s| frets[s].map(|f| Son { idx: s, fret: f, pitch: fret_pitch(&strings[s], f, false), chroma: fret_chroma(&strings[s], f) }))
            .collect();
        if sounding.len() < n.min(3) {
            return;
        }
        let mut chromas: Vec<i32> = Vec::new();
        for x in &sounding {
            if !chromas.contains(&x.chroma) {
                chromas.push(x.chroma);
            }
        }
        if !chromas.contains(&root) {
            return;
        }
        let covered = chromas.iter().filter(|c| need.contains(c)).count() as i32;
        if covered < (need.len() as i32).min(3) {
            return;
        }
        // reduce: se queda con `a` si a <= b.
        let mut bass = &sounding[0];
        for b in &sounding[1..] {
            if !(to_midi(&bass.pitch) <= to_midi(&b.pitch)) {
                bass = b;
            }
        }
        let lo = sounding.iter().map(|x| x.idx).min().unwrap();
        let hi = sounding.iter().map(|x| x.idx).max().unwrap();
        let internal_mutes = (lo..=hi).filter(|s| frets[*s].is_none()).count() as f64;
        let fretted: Vec<i32> = sounding.iter().filter(|x| x.fret > 0).map(|x| x.fret).collect();
        let max_fret = fretted.iter().copied().max().unwrap_or(0);
        let min_fret = fretted.iter().copied().min().unwrap_or(0);
        let mut score = covered as f64 * 100.0;
        score += sounding.len() as f64 * 8.0;
        score += if bass.chroma == root { 45.0 } else { 0.0 };
        score -= internal_mutes * 22.0;
        score -= (max_fret - min_fret) as f64 * 4.0;
        score -= min_fret as f64 * 2.0;
        score += if chromas.len() == need.len() { 12.0 } else { 0.0 };
        if score > best_score {
            best_score = score;
            let mut ordered: Vec<&Son> = sounding.iter().collect();
            ordered.sort_by_key(|x| to_midi(&x.pitch));
            best = Some(ChordShape {
                frets: frets.to_vec(),
                base_fret: if max_fret > 4 { min_fret } else { 1 },
                pitches: ordered.iter().map(|x| x.pitch).collect(),
                covered,
            });
        }
    };

    for w in 0..=max_start {
        let cands: Vec<Vec<Option<i32>>> = strings
            .iter()
            .map(|open| {
                let mut list = vec![None];
                if need.contains(&chroma(open)) {
                    list.push(Some(0));
                }
                for f in w.max(1)..=inst.frets.min(w + span) {
                    if need.contains(&fret_chroma(open, f)) {
                        list.push(Some(f));
                    }
                }
                list
            })
            .collect();
        let mut cur = vec![None; n];
        fn rec(s: usize, n: usize, cands: &[Vec<Option<i32>>], cur: &mut Vec<Option<i32>>, ev: &mut dyn FnMut(&[Option<i32>])) {
            if s == n {
                ev(cur);
                return;
            }
            for f in &cands[s] {
                cur[s] = *f;
                rec(s + 1, n, cands, cur, ev);
            }
            cur[s] = None;
        }
        rec(0, n, &cands, &mut cur, &mut evaluate);
    }
    best
}

/* ---------------- Diccionario de digitaciones (chord-shapes.ts) ---------------- */

fn fr(s: &str) -> Vec<Option<i32>> {
    s.chars().map(|c| if c == 'x' || c == 'X' { None } else { c.to_digit(10).map(|d| d as i32) }).collect()
}

fn guitar_open(k: &str) -> Option<Vec<Option<i32>>> {
    let s = match k {
        "0:major" => "x32010",
        "2:major" => "xx0232",
        "4:major" => "022100",
        "5:major" => "133211",
        "7:major" => "320003",
        "9:major" => "x02220",
        "11:major" => "x24442",
        "4:minor" => "022000",
        "9:minor" => "x02210",
        "2:minor" => "xx0231",
        "0:dominant7" => "x32310",
        "2:dominant7" => "xx0212",
        "4:dominant7" => "020100",
        "7:dominant7" => "320001",
        "9:dominant7" => "x02020",
        "11:dominant7" => "x21202",
        "4:minor7" => "020000",
        "9:minor7" => "x02010",
        "2:minor7" => "xx0211",
        "0:major7" => "x32000",
        "2:major7" => "xx0222",
        "4:major7" => "021100",
        "5:major7" => "xx3210",
        "7:major7" => "320002",
        "9:major7" => "x02120",
        "0:major6" => "x32210",
        "7:major6" => "320000",
        "9:major6" => "x02222",
        "2:sus4" => "xx0233",
        "4:sus4" => "022200",
        "9:sus4" => "x02230",
        "2:sus2" => "xx0230",
        "9:sus2" => "x02200",
        "7:sus4" => "330033",
        "4:power" => "022xxx",
        "9:power" => "x022xx",
        "7:power" => "355xxx",
        _ => return None,
    };
    Some(fr(s))
}

fn e_shape(t: &str, r: i32) -> Option<Vec<Option<i32>>> {
    let v = match t {
        "major" => [r, r + 2, r + 2, r + 1, r, r],
        "minor" => [r, r + 2, r + 2, r, r, r],
        "dominant7" => [r, r + 2, r, r + 1, r, r],
        "minor7" => [r, r + 2, r, r, r, r],
        "major7" => [r, r + 2, r + 1, r + 1, r, r],
        _ => return None,
    };
    Some(v.iter().map(|x| Some(*x)).collect())
}

fn a_shape(t: &str, r: i32) -> Option<Vec<Option<i32>>> {
    let v = match t {
        "major" => [r, r + 2, r + 2, r + 2, r],
        "minor" => [r, r + 2, r + 2, r + 1, r],
        "dominant7" => [r, r + 2, r, r + 2, r],
        "minor7" => [r, r + 2, r, r + 1, r],
        "major7" => [r, r + 2, r + 1, r + 2, r],
        _ => return None,
    };
    Some(std::iter::once(None).chain(v.iter().map(|x| Some(*x))).collect())
}

const E_OPEN: i32 = 4;
const A_OPEN: i32 = 9;

fn guitar_barre(root: i32, t: &str) -> Option<Vec<Option<i32>>> {
    let e = (root - E_OPEN).rem_euclid(12);
    let a = (root - A_OPEN).rem_euclid(12);
    let mut c: Vec<(i32, Vec<Option<i32>>)> = Vec::new();
    if (1..=11).contains(&e) {
        if let Some(f) = e_shape(t, e) {
            c.push((e, f));
        }
    }
    if (1..=11).contains(&a) {
        if let Some(f) = a_shape(t, a) {
            c.push((a, f));
        }
    }
    c.sort_by_key(|x| x.0);
    c.into_iter().next().map(|x| x.1)
}

fn uke_open(k: &str) -> Option<Vec<Option<i32>>> {
    let s = match k {
        "0:major" => "0003",
        "2:major" => "2220",
        "4:major" => "4442",
        "5:major" => "2010",
        "7:major" => "0232",
        "9:major" => "2100",
        "11:major" => "4322",
        "0:minor" => "0333",
        "2:minor" => "2210",
        "4:minor" => "0432",
        "5:minor" => "1013",
        "7:minor" => "0231",
        "9:minor" => "2000",
        "11:minor" => "4222",
        "0:dominant7" => "0001",
        "2:dominant7" => "2223",
        "4:dominant7" => "1202",
        "5:dominant7" => "2313",
        "7:dominant7" => "0212",
        "9:dominant7" => "0100",
        "11:dominant7" => "2322",
        "0:minor7" => "3333",
        "2:minor7" => "2213",
        "4:minor7" => "0202",
        "7:minor7" => "0211",
        "9:minor7" => "0000",
        "0:major7" => "0002",
        "2:major7" => "2224",
        "7:major7" => "0222",
        "9:major7" => "1100",
        "2:sus4" => "0230",
        "0:sus4" => "0013",
        "9:sus4" => "2200",
        "2:sus2" => "2200",
        "0:sus2" => "0233",
        _ => return None,
    };
    Some(fr(s))
}

fn uke_barre(root: i32, t: &str) -> Option<Vec<Option<i32>>> {
    let r = (root - A_OPEN).rem_euclid(12);
    if !(1..=11).contains(&r) {
        return None;
    }
    let v = match t {
        "major" => [r + 2, r + 1, r, r],
        "minor" => [r + 2, r, r, r],
        "dominant7" => [r, r + 1, r, r],
        _ => return None,
    };
    Some(v.iter().map(|x| Some(*x)).collect())
}

pub fn library_frets(inst_id: &str, root: i32, t: &str) -> Option<Vec<Option<i32>>> {
    let k = format!("{root}:{t}");
    match inst_id {
        "guitar" => guitar_open(&k).or_else(|| guitar_barre(root, t)),
        "ukelele" => uke_open(&k).or_else(|| uke_barre(root, t)),
        _ => None,
    }
}

pub fn guitar_shapes_for(root: i32, t: &str) -> Vec<Vec<Option<i32>>> {
    let mut out = Vec::new();
    if let Some(o) = guitar_open(&format!("{root}:{t}")) {
        out.push(o);
    }
    let e = (root - E_OPEN).rem_euclid(12);
    let a = (root - A_OPEN).rem_euclid(12);
    let shapes: [(fn(&str, i32) -> Option<Vec<Option<i32>>>, i32); 2] = [(e_shape, e), (a_shape, a)];
    for (tmpl, fret) in shapes {
        if tmpl(t, 0).is_none() {
            continue;
        }
        if fret >= 1 {
            out.extend(tmpl(t, fret));
        }
        if fret + 12 <= 15 {
            out.extend(tmpl(t, fret + 12));
        }
    }
    let mut seen = HashSet::new();
    out.into_iter().filter(|f| seen.insert(f.clone())).collect()
}

pub fn guitar_frets_to_midi(frets: &[Option<i32>]) -> Vec<i32> {
    const OPEN: [i32; 6] = [40, 45, 50, 55, 59, 64];
    // OPEN[s] fuera de rango en TS da NaN; aquí no se añade nada.
    frets.iter().enumerate().filter_map(|(s, f)| f.and_then(|f| OPEN.get(s).map(|o| o + f))).collect()
}

pub fn rank_guitar_shapes(root: i32, t: &str, played: &[i32]) -> Vec<Vec<Option<i32>>> {
    let shapes = guitar_shapes_for(root, t);
    if played.is_empty() {
        return shapes;
    }
    let score = |frets: &[Option<i32>]| {
        let midis = guitar_frets_to_midi(frets);
        let set: HashSet<i32> = midis.iter().copied().collect();
        let mut total: i32 = played.iter().map(|m| if set.contains(m) { 1 } else { -2 }).sum();
        if let Some(min) = midis.iter().min() {
            if played[0] == *min {
                total += 2;
            }
        }
        total
    };
    let mut v: Vec<(Vec<Option<i32>>, i32, usize)> = shapes.into_iter().enumerate().map(|(i, f)| (f.clone(), score(&f), i)).collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.2.cmp(&b.2)));
    v.into_iter().map(|x| x.0).collect()
}

pub fn shape_from_frets(inst: &StringInstrument, frets: &[Option<i32>], h: &Highlight) -> Option<ChordShape> {
    build_shape(inst, frets, h)
}

fn build_shape(inst: &StringInstrument, frets: &[Option<i32>], h: &Highlight) -> Option<ChordShape> {
    if frets.len() != inst.strings.len() {
        return None;
    }
    let need: HashSet<i32> = h.roles.iter().map(|r| r.chroma).collect();
    let mut sounding: Vec<(Pitch, i32)> = Vec::new();
    for (s, f) in frets.iter().enumerate() {
        if let Some(f) = f {
            sounding.push((fret_pitch(&inst.strings[s], *f, false), fret_chroma(&inst.strings[s], *f)));
        }
    }
    if sounding.is_empty() {
        return None;
    }
    let chromas: HashSet<i32> = sounding.iter().map(|x| x.1).collect();
    let covered = chromas.iter().filter(|c| need.contains(c)).count() as i32;
    let fretted: Vec<i32> = frets.iter().filter_map(|f| f.filter(|f| *f > 0)).collect();
    let max_fret = fretted.iter().copied().max().unwrap_or(0);
    let min_fret = fretted.iter().copied().min().unwrap_or(0);
    sounding.sort_by_key(|x| to_midi(&x.0));
    Some(ChordShape { frets: frets.to_vec(), base_fret: if max_fret > 4 { min_fret } else { 1 }, pitches: sounding.iter().map(|x| x.0).collect(), covered })
}

pub fn suggest_chord_shape(inst: &StringInstrument, root: Option<i32>, t: &str, h: &Highlight) -> Option<ChordShape> {
    if inst.strummable != Some(true) || inst.fretless == Some(true) {
        return None;
    }
    if let Some(r) = root {
        if let Some(frets) = library_frets(&inst.id, r, t) {
            if let Some(shape) = build_shape(inst, &frets, h) {
                if shape.covered >= (h.roles.len() as i32).min(3) {
                    return Some(shape);
                }
            }
        }
    }
    find_chord_shape(inst, h)
}
