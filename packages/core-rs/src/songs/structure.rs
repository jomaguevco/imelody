//! De una lista de compases con acordes a lo que hace falta para tocar la canción
//! (songs/structure.ts): la progresión que se repite, las partes y la cejilla.
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::chord_sheet::js_re;
use super::songbook::{unique, words, SongbookSection};
use crate::theory::chord::{chord_type, parse_chord_symbol};
use crate::theory::note::{chroma, js_trim};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MainProgression {
    pub bars: Vec<String>,
    pub count: usize,
    pub coverage: f64,
}

struct Candidate {
    bars: Vec<String>,
    count: usize,
    coverage: f64,
    score: f64,
    /// Compases que explica, en orden de inserción.
    covered: Vec<usize>,
}

fn key(bars: &[String]) -> String {
    bars.join(" | ")
}

/// Vueltas parecidas a `cand` sin solaparse, de izquierda a derecha.
fn occurrences(cand: &[String], bars: &[String], threshold: f64) -> (Vec<usize>, f64) {
    let len = cand.len();
    let mut at = vec![];
    let mut explained = 0.0;
    let mut j = 0;
    while j + len <= bars.len() {
        let sim = similarity(cand, &bars[j..j + len]);
        if sim >= threshold {
            at.push(j);
            explained += sim * len as f64;
            j += len;
        } else {
            j += 1;
        }
    }
    (at, explained)
}

fn candidates(bars: &[String]) -> Vec<Candidate> {
    let mut out = vec![];
    for len in [4usize, 8, 2, 3, 6] {
        if len * 2 > bars.len() {
            continue;
        }
        let mut seen: Vec<String> = vec![];
        for i in 0..=bars.len() - len {
            let cand = &bars[i..i + len];
            let k = key(cand);
            if seen.contains(&k) {
                continue;
            }
            seen.push(k);
            if unique(cand.iter().flat_map(|b| b.split(' ').map(str::to_string))).len() < 2 {
                continue;
            }
            let (at, explained) = occurrences(cand, bars, 0.74);
            if at.len() < 2 {
                continue;
            }
            let mut covered = vec![];
            let mut mark = vec![false; bars.len()];
            for &j in &at {
                for x in j..j + len {
                    if !mark[x] {
                        mark[x] = true;
                        covered.push(x);
                    }
                }
            }
            let factor = match len {
                4 => 1.1,
                8 => 1.0,
                _ => 0.95,
            };
            out.push(Candidate {
                bars: cand.to_vec(),
                count: at.len(),
                coverage: (covered.len() as f64 / bars.len() as f64).min(1.0),
                score: explained * factor,
                covered,
            });
        }
    }
    out.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// El ciclo empezando donde empieza su parte.
fn start_where_section_starts(lp: Vec<String>, bars: &[String]) -> Vec<String> {
    let mut best = lp.clone();
    let mut most = 0;
    let mut first = f64::INFINITY;
    for r in 0..lp.len() {
        let rot: Vec<String> = lp[r..].iter().chain(&lp[..r]).cloned().collect();
        let (at, _) = occurrences(&rot, bars, 0.99);
        if at.len() > most || (at.len() == most && !at.is_empty() && (at[0] as f64) < first) {
            most = at.len();
            first = at.first().map_or(f64::INFINITY, |x| *x as f64);
            best = rot;
        }
    }
    best
}

/// Las progresiones de la canción: los ciclos que más compases explican, cada uno de una parte distinta.
pub fn main_progressions(bars: &[String], max: f64) -> Vec<MainProgression> {
    if bars.len() < 4 {
        return if bars.is_empty() { vec![] } else { vec![MainProgression { bars: bars.to_vec(), count: 1, coverage: 1.0 }] };
    }
    let mut picked: Vec<Candidate> = vec![];
    let mut used = vec![false; bars.len()];
    for c in candidates(bars) {
        if picked.len() as f64 >= max {
            break;
        }
        let fresh = c.covered.iter().filter(|x| !used[**x]).count();
        if (fresh as f64) < c.covered.len() as f64 * 0.6 || fresh < 4 {
            continue;
        }
        for &x in &c.covered {
            used[x] = true;
        }
        picked.push(c);
    }
    picked
        .into_iter()
        .map(|c| {
            let mut tally: Vec<(String, usize)> = vec![];
            for j in occurrences(&c.bars, bars, 0.74).0 {
                let k = key(&bars[j..j + c.bars.len()]);
                match tally.iter_mut().find(|(t, _)| *t == k) {
                    Some(e) => e.1 += 1,
                    None => tally.push((k, 1)),
                }
            }
            let get = |t: &[(String, usize)], k: &str| t.iter().find(|(x, _)| x == k).map_or(0, |e| e.1);
            let mut rep = key(&c.bars);
            for (k, v) in &tally {
                if *v > get(&tally, &rep) {
                    rep = k.clone();
                }
            }
            let rep: Vec<String> = rep.split(" | ").map(str::to_string).collect();
            MainProgression { bars: start_where_section_starts(rep, bars), count: c.count, coverage: c.coverage }
        })
        .collect()
}

/// La progresión que más se repite.
pub fn main_progression(bars: &[String]) -> Option<MainProgression> {
    main_progressions(bars, 1.0).into_iter().next()
}

thread_local! {
    /// Acordes simplificados de cada compás (la búsqueda de ciclos los pide miles de veces).
    static BAR_SETS: RefCell<HashMap<String, Vec<String>>> = RefCell::new(HashMap::new());
}

fn bar_similarity(a: &str, b: &str) -> f64 {
    if a == b {
        return 1.0;
    }
    let set = |bar: &str| {
        BAR_SETS.with(|m| {
            let mut m = m.borrow_mut();
            if m.len() > 5000 {
                m.clear();
            }
            m.entry(bar.to_string()).or_insert_with(|| unique(bar.split(' ').map(simplify_chord))).clone()
        })
    };
    let (sa, sb) = (set(a), set(b));
    let common = sa.iter().filter(|c| sb.contains(c)).count();
    let union = sa.len() + sb.iter().filter(|c| !sa.contains(c)).count();
    common as f64 / union as f64
}

/// Parecido entre dos frases (0–1).
fn similarity(a: &[String], b: &[String]) -> f64 {
    let n = a.len().max(b.len());
    let mut same = 0.0;
    for i in 0..n {
        if let (Some(x), Some(y)) = (a.get(i), b.get(i)) {
            if !x.is_empty() && !y.is_empty() {
                same += bar_similarity(x, y);
            }
        }
    }
    same / n as f64
}

/// Un acorde reducido a tríada mayor, menor o disminuida («Dm7» → «Dm», «D/F#» → «D»; las quintas se quedan).
pub fn simplify_chord(symbol: &str) -> String {
    let Some(c) = parse_chord_symbol(symbol) else {
        return symbol.to_string();
    };
    let acc = c.root.accidental;
    let root = format!("{}{}", c.root.letter.as_str(), if acc > 0 { "#".repeat(acc as usize) } else { "b".repeat((-acc) as usize) });
    let t = c.kind.as_str();
    if t == "power" {
        return format!("{root}5");
    }
    let quality = if t == "diminished" || t == "diminished7" || t == "halfDiminished7" {
        "dim"
    } else if t.starts_with("minor") {
        "m"
    } else {
        ""
    };
    root + quality
}

/// Un compás simplificado («Dm7 Dm» → «Dm»).
pub fn simplify_bar(bar: &str) -> String {
    let mut out: Vec<String> = vec![];
    for s in bar.split(' ').filter(|s| !s.is_empty()).map(simplify_chord) {
        if out.last() != Some(&s) {
            out.push(s);
        }
    }
    out.join(" ")
}

/// Las partes de la canción: frases de `phrase` compases; las parecidas reciben la misma letra.
pub fn song_sections(bars: &[String], phrase: usize) -> Vec<SongbookSection> {
    if bars.is_empty() || phrase == 0 {
        return vec![];
    }
    let mut labels: Vec<(String, Vec<String>)> = vec![];
    let mut out: Vec<SongbookSection> = vec![];
    let mut prev: Option<String> = None;
    for p in bars.chunks(phrase) {
        let idx = match labels.iter().position(|(_, m)| similarity(m, p) >= 0.6) {
            Some(i) => i,
            None => {
                let letter = char::from(65 + labels.len().min(25) as u8).to_string();
                labels.push((letter, p.to_vec()));
                labels.len() - 1
            }
        };
        let (letter, model) = &labels[idx];
        match out.last_mut() {
            Some(last) if prev.as_ref() == Some(letter) => last.repeat = Some(last.repeat.unwrap_or(1.0) + 1.0),
            _ => out.push(SongbookSection { name: format!("Parte {letter}"), bars: model.clone(), repeat: None }),
        }
        prev = Some(letter.clone());
    }
    out
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PlayableSong {
    pub main: Option<MainProgression>,
    pub loops: Vec<MainProgression>,
    pub phrase: usize,
    pub sections: Vec<SongbookSection>,
    pub chords: Vec<String>,
}

/// Todo lo que hace falta para tocar una canción a partir de sus compases.
pub fn playable_song(bars: &[String]) -> PlayableSong {
    let loops = main_progressions(bars, 3.0);
    let main = loops.first().cloned();
    let phrase = match &main {
        Some(m) if m.bars.len() == 4 || m.bars.len() == 8 => m.bars.len(),
        _ => 4,
    };
    let chords = unique(bars.iter().flat_map(|b| words(b).into_iter().map(str::to_string)));
    PlayableSong { sections: song_sections(bars, phrase), main, loops, phrase, chords }
}

/* ---------------- Cejilla ---------------- */

const NAMES: [&str; 12] = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const EASY: &[&str] = &[
    "C", "A", "G", "E", "D", "Am", "Em", "Dm", "E7", "A7", "D7", "G7", "C7", "B7", "Am7", "Em7", "Dm7", "Cmaj7", "Fmaj7", "Gmaj7", "Amaj7", "Dmaj7",
    "Asus2", "Asus4", "Dsus2", "Dsus4", "Esus4", "Csus2", "Gsus4", "A5", "E5", "D5", "G5",
];
const ALMOST: &[&str] = &["F", "Bm", "F#m", "Fm", "Bb", "B"];

/// `NAMES[x % 12]` de JS: fuera de rango (o con un índice no entero) es `undefined`.
fn name_at(x: f64) -> &'static str {
    let i = x % 12.0;
    if i >= 0.0 && i.fract() == 0.0 {
        NAMES[i as usize]
    } else {
        "undefined"
    }
}

/// Un acorde subido o bajado `semis` semitonos, con nombres de guitarrista.
pub fn transpose_symbol(symbol: &str, semis: f64) -> String {
    let Some(c) = parse_chord_symbol(symbol) else {
        return symbol.to_string();
    };
    let root = name_at(chroma(&c.root) as f64 + semis + 120.0);
    let kind = chord_type(&c.kind).map_or("", |d| d.symbols[0]);
    let bass = match &c.bass {
        None => String::new(),
        Some(b) => {
            // En TS la letra del bajo no se valida: con otra que A–G el croma es NaN.
            let raw = js_trim(symbol).split('/').nth(1).and_then(|s| s.chars().next()).map(|ch| ch.to_uppercase().to_string());
            let valid = raw.is_some_and(|u| u.len() == 1 && ('A'..='G').contains(&u.chars().next().unwrap()));
            format!("/{}", if valid { name_at(chroma(b) as f64 + semis + 120.0) } else { "undefined" })
        }
    };
    format!("{root}{kind}{bass}")
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CapoSuggestion {
    pub capo: f64,
    pub shapes: Vec<String>,
    pub easy: f64,
}

static SLASH_TAIL: LazyLock<Regex> = LazyLock::new(|| js_re(r"/.*$"));

fn ease(s: &str) -> f64 {
    let triad = s.strip_suffix('5').unwrap_or(s);
    if EASY.contains(&s) || EASY.contains(&triad) {
        1.0
    } else if triad == "F" {
        0.8
    } else if ALMOST.contains(&triad) {
        0.5
    } else {
        0.0
    }
}

/// La cejilla con la que más acordes se tocan con formas abiertas (a igualdad, la más baja).
pub fn suggest_capo(symbols: &[String], max_capo: f64) -> CapoSuggestion {
    let mut weight: Vec<(String, f64)> = vec![];
    for s in symbols {
        match weight.iter_mut().find(|(k, _)| k == s) {
            Some(e) => e.1 += 1.0,
            None => weight.push((s.clone(), 1.0)),
        }
    }
    let total = if symbols.is_empty() { 1.0 } else { symbols.len() as f64 };
    let evaluate = |capo: f64| {
        let shapes: Vec<String> = weight.iter().map(|(s, _)| SLASH_TAIL.replacen(&transpose_symbol(s, -capo), 1, "").into_owned()).collect();
        let score = shapes.iter().zip(&weight).fold(0.0, |sum, (s, (_, w))| sum + ease(s) * w) / total;
        let easy = shapes.iter().filter(|s| ease(s) == 1.0).count() as f64 / (shapes.len().max(1)) as f64;
        (CapoSuggestion { capo, shapes, easy }, score)
    };
    let open = evaluate(0.0);
    let mut best = evaluate(0.0);
    let mut capo = 1.0;
    while capo <= max_capo {
        let e = evaluate(capo);
        if e.1 - capo * 0.01 > best.1 - best.0.capo * 0.01 + 1e-9 {
            best = e;
        }
        capo += 1.0;
    }
    if best.0.capo > 0.0 && best.1 - open.1 < 0.15 {
        best = open;
    }
    best.0
}
