//! Letra con el momento de cada palabra y los acordes encima (analysis/lyrics.ts).
//!
//! Detalles de JS que se replican: `\s`/`trim()` de JS (no el White_Space de Unicode), longitudes y
//! `slice` en unidades UTF-16, `normalize('NFD')` (tabla volcada del motor de JS) y `Math.max/min` con NaN.
use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

// ---------- utilidades de cadenas al estilo JS ----------

/// `\s` de JS (WhiteSpace + LineTerminator).
pub(crate) fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

/// `String.prototype.trim` de JS.
pub(crate) fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// `s.split(/\s+/).filter(Boolean)`.
fn js_words(s: &str) -> Vec<String> {
    s.split(is_js_space).filter(|p| !p.is_empty()).map(str::to_string).collect()
}

/// `s.split(/\r?\n/)`.
fn js_lines(s: &str) -> Vec<&str> {
    s.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `Math.max(a, b)` de JS (NaN si alguno lo es).
fn jmax(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

fn jmin(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

fn by_start<T>(v: &mut [T], start: impl Fn(&T) -> f64) {
    v.sort_by(|a, b| (start(a) - start(b)).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
}

static NFD: LazyLock<HashMap<u32, String>> = LazyLock::new(|| {
    let v: Vec<(u32, String)> = serde_json::from_str(include_str!("../datos/dsp_nfd.json")).expect("tabla NFD");
    v.into_iter().collect()
});

static NOT_LN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{N}]").unwrap());

/// Para comparar palabras: minúsculas, sin tildes ni signos (`normWord` de TS).
fn norm_word(w: &str) -> String {
    let lower = w.to_lowercase();
    let mut nfd = String::with_capacity(lower.len());
    for c in lower.chars() {
        let cp = c as u32;
        if (0xAC00..=0xD7A3).contains(&cp) {
            // Hangul: L V (T).
            let s = cp - 0xAC00;
            nfd.push(char::from_u32(0x1100 + s / 588).unwrap());
            nfd.push(char::from_u32(0x1161 + (s % 588) / 28).unwrap());
            if s % 28 != 0 {
                nfd.push(char::from_u32(0x11A7 + s % 28).unwrap());
            }
        } else if let Some(d) = NFD.get(&cp) {
            nfd.push_str(d);
        } else {
            nfd.push(c);
        }
    }
    // Las marcas U+0300–036F ya caen con «ni letra ni número» (son Mn).
    NOT_LN.replace_all(&nfd, "").into_owned()
}

// ---------- tipos ----------

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LyricWord {
    pub start: f64,
    pub end: f64,
    pub word: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prob: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LyricSegment {
    pub start: f64,
    pub end: f64,
    #[serde(default)]
    pub text: String,
    pub words: Vec<LyricWord>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LyricsData {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub segments: Vec<LyricSegment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edited: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LyricLine {
    pub start: f64,
    pub end: f64,
    pub words: Vec<LyricWord>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLinesOptions {
    pub max_words: Option<f64>,
    pub pause: Option<f64>,
}

/// Líneas cómodas de leer: se corta en las pausas de la voz y cada pocas palabras.
pub fn lyric_lines(segments: &[LyricSegment], options: &LyricLinesOptions) -> Vec<LyricLine> {
    let max_words = options.max_words.unwrap_or(9.0);
    let pause = options.pause.unwrap_or(0.7);
    let mut words: Vec<&LyricWord> = segments.iter().flat_map(|s| s.words.iter()).filter(|w| !js_trim(&w.word).is_empty()).collect();
    by_start(&mut words, |w| w.start);
    let mut lines = Vec::new();
    let mut current: Vec<LyricWord> = Vec::new();
    let flush = |current: &mut Vec<LyricWord>, lines: &mut Vec<LyricLine>| {
        if !current.is_empty() {
            let words = std::mem::take(current);
            lines.push(LyricLine { start: words[0].start, end: words[words.len() - 1].end, words });
        }
    };
    for w in words {
        if let Some(last) = current.last() {
            if w.start - last.end > pause || current.len() as f64 >= max_words {
                flush(&mut current, &mut lines);
            }
        }
        current.push(LyricWord { word: js_trim(&w.word).to_string(), ..w.clone() });
    }
    flush(&mut current, &mut lines);
    lines
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetWord {
    pub text: String,
    pub start: f64,
    pub end: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prob: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chord: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chord_start: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChordSpan {
    pub start: f64,
    pub end: f64,
    pub symbol: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ChordMark {
    pub start: f64,
    pub symbol: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LyricRow {
    Lyric { start: f64, end: f64, words: Vec<SheetWord> },
    Chords { start: f64, end: f64, chords: Vec<ChordMark> },
}

/// La letra con los acordes encima. Error si un acorde cae en una línea sin palabras (en TS, TypeError).
pub fn lyrics_with_chords(lines: &[LyricLine], chords: &[ChordSpan], gap: Option<f64>) -> Result<Vec<LyricRow>, String> {
    let gap = gap.unwrap_or(4.0);
    let mut rows = Vec::new();
    let chords_in = |from: f64, to: f64| -> Vec<usize> { (0..chords.len()).filter(|&i| chords[i].start >= from - 1e-6 && chords[i].start < to - 1e-6).collect() };
    let marks = |idx: &[usize]| idx.iter().map(|&i| ChordMark { start: chords[i].start, symbol: chords[i].symbol.clone() }).collect::<Vec<_>>();
    let song_end = if let Some(c) = chords.last() {
        c.end
    } else if let Some(l) = lines.last() {
        l.end
    } else {
        0.0
    };
    let mut cursor = if chords.is_empty() { 0.0 } else { jmin(chords[0].start, lines.first().map_or(f64::INFINITY, |l| l.start)) };
    let sounding_at = |t: f64| (0..chords.len()).find(|&i| chords[i].start <= t + 1e-6 && t < chords[i].end - 1e-6);
    for (li, line) in lines.iter().enumerate() {
        let next = lines.get(li + 1);
        if line.start - cursor >= gap {
            let inst = chords_in(cursor, line.start - 0.5);
            if !inst.is_empty() {
                rows.push(LyricRow::Chords { start: cursor, end: line.start, chords: marks(&inst) });
            }
            cursor = line.start - 0.5;
        }
        let mut words: Vec<SheetWord> =
            line.words.iter().map(|w| SheetWord { text: w.word.clone(), start: w.start, end: w.end, prob: w.prob, chord: None, chord_start: None }).collect();
        let until = match next {
            Some(n) => jmin(n.start - 0.3, n.start),
            None => song_end + 1.0,
        };
        let mut mine = chords_in(cursor, until);
        if let Some(first) = sounding_at(line.start) {
            if !mine.contains(&first) {
                mine.insert(0, first);
            }
        }
        for &ci in &mine {
            let c = &chords[ci];
            let mut target = words.iter().position(|w| c.start < w.end - 0.05 && c.start >= w.start - 0.25).map(|i| i as i64);
            if target.is_none() {
                target = words.iter().position(|w| w.start >= c.start - 0.25).map(|i| i as i64);
            }
            let target = target.unwrap_or(if c.start < line.start { 0 } else { words.len() as i64 - 1 });
            let w = usize::try_from(target).ok().and_then(|t| words.get_mut(t)).ok_or("TypeError: línea sin palabras")?;
            w.chord = Some(c.symbol.clone());
            w.chord_start = Some(c.start);
        }
        rows.push(LyricRow::Lyric { start: line.start, end: line.end, words });
        cursor = until;
    }
    if song_end - cursor >= gap {
        let tail = chords_in(cursor, song_end);
        if !tail.is_empty() {
            rows.push(LyricRow::Chords { start: cursor, end: song_end, chords: marks(&tail) });
        }
    }
    Ok(rows)
}

/// Una línea corregida a mano: las palabras nuevas se reparten según su longitud.
pub fn retime_line(line: &LyricLine, text: &str) -> LyricLine {
    let parts = js_words(text);
    if parts.is_empty() {
        return LyricLine { start: line.start, end: line.end, words: vec![] };
    }
    let weights: Vec<f64> = parts.iter().map(|p| (len16(p) + 1) as f64).collect();
    let total: f64 = weights.iter().fold(0.0, |a, b| a + b);
    let span = 0.1f64.max(line.end - line.start);
    let mut t = line.start;
    let words = parts
        .into_iter()
        .enumerate()
        .map(|(i, word)| {
            let d = (weights[i] / total) * span;
            let w = LyricWord { start: t, end: t + d, word, prob: None };
            t += d;
            w
        })
        .collect();
    LyricLine { start: line.start, end: line.end, words }
}

/// Levenshtein por unidades UTF-16.
fn edit_distance(x: &[u16], y: &[u16]) -> usize {
    let mut prev: Vec<usize> = (0..=y.len()).collect();
    for i in 1..=x.len() {
        let mut cur = vec![i; y.len() + 1];
        for j in 1..=y.len() {
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + usize::from(x[i - 1] != y[j - 1]));
        }
        prev = cur;
    }
    prev[y.len()]
}

fn sub_cost(x: &[u16], y: &[u16]) -> f64 {
    if x == y {
        return 0.0;
    }
    if x.is_empty() || y.is_empty() {
        return 1.0;
    }
    let common = x.starts_with(&y[..y.len().min(3)]) || y.starts_with(&x[..x.len().min(3)]);
    let long = x.len().max(y.len());
    if common || (long >= 4 && edit_distance(x, y) <= long / 3) {
        0.4
    } else {
        0.9
    }
}

/// Qué palabra oída corresponde a cada escrita (-1 si es nueva) y lo parecidas que son.
fn match_words(old: &[&str], typed: &[&str]) -> (Vec<i64>, Vec<f64>) {
    let n = old.len();
    let m = typed.len();
    let a: Vec<Vec<u16>> = old.iter().map(|w| norm_word(w).encode_utf16().collect()).collect();
    let b: Vec<Vec<u16>> = typed.iter().map(|w| norm_word(w).encode_utf16().collect()).collect();
    let mut cost = vec![vec![0f64; m + 1]; n + 1];
    let mut mv = vec![vec![0u8; m + 1]; n + 1];
    for i in 1..=n {
        cost[i][0] = i as f64;
        mv[i][0] = 1;
    }
    for j in 1..=m {
        cost[0][j] = j as f64;
        mv[0][j] = 2;
    }
    for i in 1..=n {
        for j in 1..=m {
            let d = cost[i - 1][j - 1] + sub_cost(&a[i - 1], &b[j - 1]);
            let up = cost[i - 1][j] + 1.0;
            let left = cost[i][j - 1] + 1.0;
            if d <= up && d <= left {
                cost[i][j] = d;
                mv[i][j] = 0;
            } else if up <= left {
                cost[i][j] = up;
                mv[i][j] = 1;
            } else {
                cost[i][j] = left;
                mv[i][j] = 2;
            }
        }
    }
    let mut matched = vec![-1i64; m];
    let (mut i, mut j) = (n, m);
    while i > 0 || j > 0 {
        let k = mv[i][j];
        if i > 0 && j > 0 && k == 0 {
            matched[j - 1] = (i - 1) as i64;
            i -= 1;
            j -= 1;
        } else if i > 0 && (j == 0 || k == 1) {
            i -= 1;
        } else {
            j -= 1;
        }
    }
    let pair = matched.iter().enumerate().map(|(j, &k)| if k >= 0 { sub_cost(&a[k as usize], &b[j]) } else { 1.0 }).collect();
    (matched, pair)
}

/// Una letra escrita a mano, puesta en el tiempo de lo que oyó el reconocimiento de voz.
pub fn align_lyrics(heard: &[LyricWord], text: &str) -> Vec<LyricSegment> {
    let lines: Vec<Vec<String>> = js_lines(text).into_iter().map(js_trim).filter(|l| !l.is_empty()).map(js_words).collect();
    let typed: Vec<(&str, usize)> = lines.iter().enumerate().flat_map(|(li, ws)| ws.iter().map(move |w| (w.as_str(), li))).collect();
    let mut old: Vec<&LyricWord> = heard.iter().filter(|w| !js_trim(&w.word).is_empty()).collect();
    by_start(&mut old, |w| w.start);
    if typed.is_empty() {
        return vec![];
    }
    let m = typed.len();
    let (matched, _) = match_words(&old.iter().map(|w| w.word.as_str()).collect::<Vec<_>>(), &typed.iter().map(|t| t.0).collect::<Vec<_>>());
    let song_start = old.first().map_or(0.0, |w| w.start);
    let song_end = old.last().map_or(song_start + m as f64 * 0.4, |w| w.end);
    let mut times = vec![(f64::NAN, f64::NAN); m];
    for (j, &k) in matched.iter().enumerate() {
        if k >= 0 {
            times[j] = (old[k as usize].start, old[k as usize].end);
        }
    }
    let mut j = 0;
    while j < m {
        if !times[j].0.is_nan() {
            j += 1;
            continue;
        }
        let mut e = j;
        while e < m && times[e].0.is_nan() {
            e += 1;
        }
        let cnt = (e - j) as f64;
        let from = if j > 0 { times[j - 1].1 } else { song_start };
        let to = if e < m { times[e].0 } else { jmax(from + cnt * 0.3, song_end) };
        let span = jmax(0.05 * cnt, to - from);
        for k in j..e {
            let s = from + (span * (k - j) as f64) / cnt;
            times[k] = (s, s + span / cnt);
        }
        j = e;
    }
    for j in 1..m {
        if times[j].0 < times[j - 1].0 {
            times[j] = (times[j - 1].0 + 0.01, jmax(times[j].1, times[j - 1].0 + 0.05));
        }
    }
    lines
        .iter()
        .enumerate()
        .map(|(li, ws)| {
            let words: Vec<LyricWord> = (0..m).filter(|&j| typed[j].1 == li).map(|j| LyricWord { start: times[j].0, end: times[j].1, word: typed[j].0.to_string(), prob: None }).collect();
            LyricSegment { start: words[0].start, end: words[words.len() - 1].end, text: ws.join(" "), words }
        })
        .collect()
}

// ---------- letra oficial (LRCLIB) ----------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialLyricsMatch {
    pub synced_lyrics: Option<String>,
    pub plain_lyrics: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LrcLine {
    pub time: f64,
    pub text: String,
}

static LRC_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[([0-9]+):([0-9]+(?:[.:][0-9]+)?)\]").unwrap());
static LRC_ANY_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[[^\]]*\]").unwrap());
static LRC_WORD_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[0-9]+:[0-9]+(?:\.[0-9]+)?>").unwrap());
static NOTES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[♪♫]").unwrap());

/// Líneas de un LRC: el momento en que empieza cada una (las vacías marcan silencios).
pub fn parse_lrc(text: &str) -> Vec<LrcLine> {
    let mut out = Vec::new();
    for raw in js_lines(text) {
        let tags: Vec<(String, String)> = LRC_TAG.captures_iter(raw).map(|c| (c[1].to_string(), c[2].to_string())).collect();
        if tags.is_empty() {
            continue;
        }
        let body = LRC_ANY_TAG.replace_all(raw, "");
        let body = LRC_WORD_TAG.replace_all(&body, "");
        let body = NOTES.replace_all(&body, "");
        let body = js_trim(&body).to_string();
        for (m, s) in tags {
            let mins: f64 = m.parse().unwrap_or(f64::NAN);
            let secs: f64 = s.replacen(':', ".", 1).parse().unwrap_or(f64::NAN);
            out.push(LrcLine { time: mins * 60.0 + secs, text: body.clone() });
        }
    }
    by_start(&mut out, |l| l.time);
    out
}

static CJK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]").unwrap());
static HAN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{Script=Han}々]").unwrap());
static KATA: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{Script=Katakana}ー]").unwrap());
static HIRA: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Script=Hiragana}").unwrap());

/// Las palabras de una línea; en japonés o chino (sin espacios), trozos cortos.
pub fn lyric_tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let kind = |c: &str| {
        if HAN.is_match(c) {
            'h'
        } else if KATA.is_match(c) {
            'k'
        } else if HIRA.is_match(c) {
            'r'
        } else {
            'o'
        }
    };
    for w in js_words(text) {
        if !CJK.is_match(&w) {
            out.push(w);
            continue;
        }
        let mut cur = String::new();
        let mut prev = ' ';
        for c in w.chars() {
            let cs = c.to_string();
            let k = kind(&cs);
            let cut = !cur.is_empty() && k != 'o' && prev != ' ' && ((k == 'h' && prev == 'r') || (k == 'k') != (prev == 'k') || len16(&cur) >= 4);
            if cut {
                out.push(std::mem::take(&mut cur));
            }
            cur.push(c);
            if k != 'o' {
                prev = k;
            }
        }
        if !cur.is_empty() {
            out.push(cur);
        }
    }
    out
}

/// Las unidades que se comparan: una palabra, o cada letra en japonés/chino.
fn atoms_of(token: &str) -> Vec<String> {
    if CJK.is_match(token) {
        token.chars().map(|c| c.to_string()).filter(|c| !norm_word(c).is_empty()).collect()
    } else {
        vec![token.to_string()]
    }
}

struct OffLine {
    time: f64,
    limit: f64,
    tokens: Vec<String>,
}

/// La letra oficial puesta en el tiempo de la canción (ver lyrics.ts).
pub fn fit_official_lyrics(official: &OfficialLyricsMatch, heard: &[LyricWord], duration: Option<f64>) -> Vec<LyricSegment> {
    let lrc = match official.synced_lyrics.as_deref() {
        Some(s) if !s.is_empty() => parse_lrc(s),
        _ => vec![],
    };
    let synced = lrc.iter().any(|l| !l.text.is_empty());
    let mut lines: Vec<OffLine> = if synced {
        let mut v = Vec::new();
        for (i, l) in lrc.iter().enumerate() {
            if l.text.is_empty() {
                continue;
            }
            let next = lrc[i + 1..].iter().find(|x| x.time > l.time + 0.05);
            let limit = match next {
                Some(n) => n.time,
                None => jmax(l.time + 8.0, duration.unwrap_or(0.0)),
            };
            v.push(OffLine { time: l.time, limit, tokens: lyric_tokens(&l.text) });
        }
        v
    } else {
        js_lines(official.plain_lyrics.as_deref().unwrap_or(""))
            .into_iter()
            .map(|l| js_trim(&NOTES.replace_all(l, "")).to_string())
            .filter(|l| !l.is_empty())
            .map(|l| OffLine { time: f64::NAN, limit: f64::NAN, tokens: lyric_tokens(&l) })
            .collect()
    };
    lines.retain(|l| !l.tokens.is_empty());
    if lines.is_empty() {
        return vec![];
    }

    let mut hw: Vec<&LyricWord> = heard.iter().filter(|x| !js_trim(&x.word).is_empty()).collect();
    by_start(&mut hw, |w| w.start);
    let mut heard_atoms: Vec<LyricWord> = Vec::new();
    for w in hw {
        let parts = atoms_of(js_trim(&w.word));
        let d = (w.end - w.start) / 1f64.max(parts.len() as f64);
        for (k, a) in parts.into_iter().enumerate() {
            heard_atoms.push(LyricWord { start: w.start + k as f64 * d, end: w.start + (k + 1) as f64 * d, word: a, prob: None });
        }
    }
    if !synced && heard_atoms.is_empty() {
        return vec![];
    }

    // (texto, línea, palabra)
    let mut atoms: Vec<(String, usize, usize)> = Vec::new();
    for (li, l) in lines.iter().enumerate() {
        for (ti, t) in l.tokens.iter().enumerate() {
            for a in atoms_of(t) {
                atoms.push((a, li, ti));
            }
        }
    }
    let (matched, cost) = if heard_atoms.is_empty() {
        (vec![-1i64; atoms.len()], vec![1.0; atoms.len()])
    } else {
        match_words(&heard_atoms.iter().map(|w| w.word.as_str()).collect::<Vec<_>>(), &atoms.iter().map(|a| a.0.as_str()).collect::<Vec<_>>())
    };

    let mut offset = 0.0;
    if synced {
        let mut deltas = Vec::new();
        for (li, l) in lines.iter().enumerate() {
            let Some(j) = atoms.iter().position(|a| a.1 == li) else { continue };
            let mut k = j;
            while k < j + 2 && k < atoms.len() && atoms[k].1 == li {
                if matched[k] >= 0 && cost[k] == 0.0 {
                    deltas.push(heard_atoms[matched[k] as usize].start - l.time);
                    break;
                }
                k += 1;
            }
        }
        if deltas.len() >= 3 {
            let mut s = deltas.clone();
            s.sort_by(|a, b| (a - b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
            offset = s[deltas.len() / 2];
        }
    }

    let song_end = duration.unwrap_or_else(|| if let Some(h) = heard_atoms.last() { h.end + 2.0 } else { lines.len() as f64 * 4.0 });
    let mut times = vec![(f64::NAN, f64::NAN); atoms.len()];
    for (j, a) in atoms.iter().enumerate() {
        let k = matched[j];
        if k < 0 || cost[j] >= 1.0 {
            continue;
        }
        let h = &heard_atoms[k as usize];
        if synced {
            let l = &lines[a.1];
            if h.start < l.time + offset - 1.5 || h.start > l.limit + offset + 0.5 {
                continue;
            }
        }
        times[j] = (h.start, h.end);
    }
    let per = |t: &str| if CJK.is_match(t) { 0.22 } else { 0.2 + 0.04 * len16(t) as f64 };

    let mut j = 0;
    while j < atoms.len() {
        if !times[j].0.is_nan() {
            j += 1;
            continue;
        }
        let mut e = j;
        let li = atoms[j].1;
        while e < atoms.len() && times[e].0.is_nan() && (!synced || atoms[e].1 == li) {
            e += 1;
        }
        let run = e - j;
        let natural = atoms[j..e].iter().fold(0.0, |s, a| s + per(&a.0));
        let (from, mut to);
        if synced {
            let l = &lines[li];
            let prev_same = j > 0 && atoms[j - 1].1 == li;
            let next_same = e < atoms.len() && atoms[e].1 == li;
            from = if prev_same { times[j - 1].1 } else { l.time + offset };
            to = if next_same { times[e].0 } else { jmin(l.limit + offset - 0.1, from + natural * 1.15) };
        } else {
            from = if j > 0 { times[j - 1].1 } else { heard_atoms.first().map_or(0.0, |h| h.start) };
            to = if e < atoms.len() { times[e].0 } else { jmin(song_end, from + natural * 1.15) };
        }
        if to - from < 0.06 * run as f64 {
            to = from + 0.06 * run as f64;
        }
        let total = if natural != 0.0 && !natural.is_nan() { natural } else { 1.0 };
        let mut t = from;
        for k in j..e {
            let d = ((to - from) * per(&atoms[k].0)) / total;
            times[k] = (t, t + d);
            t += d;
        }
        j = e;
    }
    for j in 1..atoms.len() {
        if times[j].0 < times[j - 1].0 {
            times[j] = (times[j - 1].0 + 0.01, jmax(times[j].1, times[j - 1].0 + 0.05));
        }
    }

    lines
        .iter()
        .enumerate()
        .map(|(li, l)| {
            let mut words: Vec<LyricWord> = l
                .tokens
                .iter()
                .enumerate()
                .map(|(ti, token)| {
                    let own: Vec<usize> = (0..atoms.len()).filter(|&j| atoms[j].1 == li && atoms[j].2 == ti).collect();
                    if own.is_empty() {
                        return LyricWord { start: f64::NAN, end: f64::NAN, word: token.clone(), prob: None };
                    }
                    let first = times[own[0]];
                    let last = times[own[own.len() - 1]];
                    LyricWord { start: first.0, end: jmax(last.1, first.0 + 0.05), word: token.clone(), prob: None }
                })
                .collect();
            for k in 0..words.len() {
                if words[k].start.is_nan() {
                    let r = if k > 0 { Some(k - 1) } else { words.iter().position(|x| !x.start.is_nan()) };
                    let start = match r {
                        Some(r) if !words[r].end.is_nan() => words[r].end,
                        _ => l.time + offset,
                    };
                    words[k].start = start;
                    words[k].end = start + 0.05;
                }
            }
            LyricSegment { start: words[0].start, end: words[words.len() - 1].end, text: l.tokens.join(" "), words }
        })
        .collect()
}

/// Las líneas para mostrar: la letra oficial con sus líneas tal cual; la transcrita, cortada en las pausas.
pub fn lyrics_data_lines(lyrics: &LyricsData) -> Vec<LyricLine> {
    if lyrics.source.as_deref() != Some("lrclib") {
        return lyric_lines(&lyrics.segments, &LyricLinesOptions::default());
    }
    lyrics
        .segments
        .iter()
        .filter(|s| !s.words.is_empty())
        .map(|s| LyricLine {
            start: s.start,
            end: s.end,
            words: s.words.iter().map(|w| LyricWord { word: js_trim(&w.word).to_string(), ..w.clone() }).collect(),
        })
        .collect()
}
