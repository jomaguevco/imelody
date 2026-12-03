//! Letras con acordes («cifrados») (songs/chordSheet.ts): leer ChordPro o acordes sobre la letra y
//! volver a escribirlos.
//!
//! Las posiciones (`at`) y longitudes van en unidades UTF-16, como `String.length` de JS. Las
//! expresiones regulares de TS se traducen con `js_re` (`\s`, `\S`, `\d`, `.` y `\b` como en JS).
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::songbook::SongbookSection;
use crate::score::musicxml::{js_num_str, js_number};
use crate::theory::note::{js_space, js_trim};

/* ---------------- Utilidades de JS ---------------- */

/// Clase `\s` de JS (sin U+0085, con U+FEFF), para usar dentro de `[...]`.
const WS: &str = r"\t\n\x0B\x0C\r \xA0\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// Traduce un patrón de JS (sin la bandera `u`) a `regex`: `\s`/`\S` con los espacios de JS, `\d` ASCII,
/// `.` sin terminadores de línea y `\b` ASCII.
pub(crate) fn js_re(p: &str) -> Regex {
    let mut out = String::new();
    let mut in_class = false;
    let mut it = p.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '\\' => {
                let n = it.next().expect("escape incompleto");
                match (n, in_class) {
                    ('s', true) => out.push_str(WS),
                    ('s', false) => out.push_str(&format!("[{WS}]")),
                    ('S', false) => out.push_str(&format!("[^{WS}]")),
                    ('d', true) => out.push_str("0-9"),
                    ('d', false) => out.push_str("[0-9]"),
                    ('b', false) => out.push_str(r"(?-u:\b)"),
                    _ => {
                        out.push('\\');
                        out.push(n);
                    }
                }
            }
            '[' if !in_class => {
                in_class = true;
                out.push('[');
                if it.peek() == Some(&'^') {
                    out.push(it.next().unwrap());
                }
            }
            ']' if in_class => {
                in_class = false;
                out.push(']');
            }
            '.' if !in_class => out.push_str(r"[^\n\r\x{2028}\x{2029}]"),
            _ => out.push(c),
        }
    }
    Regex::new(&out).unwrap_or_else(|e| panic!("patrón {p}: {e}"))
}

pub(crate) fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.replace(/\s+$/, '')`.
pub(crate) fn trim_end_js(s: &str) -> &str {
    s.trim_end_matches(js_space)
}

/// `String.prototype.slice(a, b)` en unidades UTF-16.
fn slice16(v: &[u16], a: f64, b: f64) -> String {
    let len = v.len() as f64;
    let rel = |x: f64| {
        let x = if x.is_nan() { 0.0 } else { x.trunc() };
        if x < 0.0 {
            (len + x).max(0.0)
        } else {
            x.min(len)
        }
    };
    let (a, b) = (rel(a), rel(b));
    if a >= b {
        return String::new();
    }
    String::from_utf16_lossy(&v[a as usize..b as usize])
}

/// `s.padEnd(n)` con espacios (n en unidades UTF-16).
fn pad_end(s: &mut String, n: f64) {
    let len = len16(s) as f64;
    if n > len {
        for _ in 0..(n.trunc() - len) as usize {
            s.push(' ');
        }
    }
}

/* ---------------- Tipos ---------------- */

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChordSheetChord {
    /// Posición (en unidades UTF-16) dentro de la letra de la línea donde entra el acorde.
    pub at: f64,
    pub symbol: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChordSheetLine {
    pub chords: Vec<ChordSheetChord>,
    pub lyric: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChordSheetSection {
    pub name: String,
    pub lines: Vec<ChordSheetLine>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ChordSheet {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capo: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tempo: Option<f64>,
    pub sections: Vec<ChordSheetSection>,
}

/* ---------------- Acordes ---------------- */

const QUALITY: &str = r"(?:maj|min|mi|m|M|dim|aug|sus|add|°|º|ø|\+|-|Δ)?(?:\d{1,2})?(?:(?:maj|sus|add|no|omit|b|#|♭|♯|\+|-)\d{1,2})*(?:\([^()\s]{1,10}\))?";
static ANGLO_RE: LazyLock<Regex> = LazyLock::new(|| js_re(&format!(r"^([A-G])([#b♯♭]?)({QUALITY})(?:/([A-G][#b♯♭]?))?$")));
static LATIN_RE: LazyLock<Regex> =
    LazyLock::new(|| js_re(&format!(r"^(Do|Re|Mi|Fa|Sol|La|Si)([#b♯♭]?)({QUALITY})(?:/((?:Do|Re|Mi|Fa|Sol|La|Si)[#b♯♭]?))?$")));
static PAREN_RE: LazyLock<Regex> = LazyLock::new(|| js_re(r"^\(.+\)$"));

fn latin(name: &str) -> &'static str {
    match name.to_lowercase().as_str() {
        "do" => "C",
        "re" => "D",
        "mi" => "E",
        "fa" => "F",
        "sol" => "G",
        "la" => "A",
        _ => "B",
    }
}

/// `a.replace('♯', '#').replace('♭', 'b')` (solo la primera de cada).
fn accidental(a: &str) -> String {
    a.replacen('♯', "#", 1).replacen('♭', "b", 1)
}

/// `.replace(/^min(?=\d|$)/, 'm').replace(/^mi(?=\d|$)/, 'm')`.
fn fix_quality(q: &str) -> String {
    let lead = |q: &str, p: &str| -> Option<String> {
        let rest = q.strip_prefix(p)?;
        (rest.is_empty() || rest.as_bytes()[0].is_ascii_digit()).then(|| format!("m{rest}"))
    };
    let q = lead(q, "min").unwrap_or_else(|| q.to_string());
    lead(&q, "mi").unwrap_or(q)
}

/// El acorde en cifrado americano, o `None` si `token` no es un acorde.
pub fn normalize_chord_symbol(token: &str) -> Option<String> {
    let mut t = js_trim(token).trim_end_matches('*').to_string();
    if PAREN_RE.is_match(&t) {
        t = t[1..t.len() - 1].to_string();
    }
    if t.is_empty() || len16(&t) > 16 {
        return None;
    }
    if let Some(a) = ANGLO_RE.captures(&t) {
        let bass = a.get(4).map(|b| format!("/{}{}", &b.as_str()[..1], accidental(&b.as_str()[1..]))).unwrap_or_default();
        return Some(format!("{}{}{}{bass}", &a[1], accidental(&a[2]), fix_quality(&a[3])));
    }
    if let Some(l) = LATIN_RE.captures(&t) {
        let bass = l.get(4).map(|b| format!("/{}", latin_root(b.as_str()))).unwrap_or_default();
        return Some(format!("{}{}{}{bass}", latin(&l[1]), accidental(&l[2]), fix_quality(&l[3])));
    }
    None
}

static LATIN_ROOT_RE: LazyLock<Regex> = LazyLock::new(|| js_re(r"^(Do|Re|Mi|Fa|Sol|La|Si)([#b♯♭]?)$"));
fn latin_root(r: &str) -> String {
    match LATIN_ROOT_RE.captures(r) {
        Some(m) => format!("{}{}", latin(&m[1]), accidental(&m[2])),
        None => r.to_string(),
    }
}

static FILLER_RE: LazyLock<Regex> =
    LazyLock::new(|| js_re(r"(?i)^(?:\|+|:?\|\|?:?|[-–—~.%/]+|x\d+|\d+x|\(x?\d+x?\)|n\.?c\.?|\(?n\.?c\.?\)?|\.\.\.)$"));
static TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| js_re(r"\S+"));

/// Fichas de una línea con su columna (UTF-16).
fn tokens(line: &str) -> Vec<(usize, &str)> {
    let (mut col, mut byte) = (0, 0);
    TOKEN_RE
        .find_iter(line)
        .map(|m| {
            col += len16(&line[byte..m.start()]);
            byte = m.start();
            (col, m.as_str())
        })
        .collect()
}

static CHORD_LINE_LEAD: LazyLock<Regex> = LazyLock::new(|| js_re(r"(?i)^\s*(?:intro|outro|interludio|instrumental|solo|riff|final)\s*:?\s*"));

/// ¿Es una línea solo de acordes?
pub fn is_chord_line(line: &str) -> bool {
    let rest = CHORD_LINE_LEAD.replacen(line, 1, "");
    let ts = tokens(&rest);
    if ts.is_empty() {
        return false;
    }
    let mut chords = 0;
    for (_, t) in ts {
        if normalize_chord_symbol(t).is_some() {
            chords += 1;
        } else if !FILLER_RE.is_match(t) {
            return false;
        }
    }
    chords > 0
}

/* ---------------- Secciones ---------------- */

static SECTION_WORDS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    [
        (r"^(?:pre[-\s]?(?:coro|chorus|estribillo))", "Pre-coro"),
        (r"^(?:coro|chorus|estribillo|refr[aá]n|refrain)", "Coro"),
        (r"^(?:estrofa|verso|verse|couplet)", "Estrofa"),
        (r"^(?:puente|bridge)", "Puente"),
        (r"^(?:intro|introducci[oó]n)", "Intro"),
        (r"^(?:outro|final|coda|ending)", "Final"),
        (r"^(?:solo|interludio|interlude|instrumental|riff)", "Instrumental"),
    ]
    .into_iter()
    .map(|(src, name)| (js_re(&format!(r"(?i){src}[a-zó]*\.?(?:\s*\d+)?(?:\s*\(?x\s*\d+\)?)?$")), name))
    .collect()
});
static BRACKETS: LazyLock<Regex> = LazyLock::new(|| js_re(r"^\[(.+)\]$"));
static PARENS: LazyLock<Regex> = LazyLock::new(|| js_re(r"^\((.+)\)$"));
static COLON_END: LazyLock<Regex> = LazyLock::new(|| js_re(r":\s*$"));
static NUMBER_END: LazyLock<Regex> = LazyLock::new(|| js_re(r"(\d+)\s*$"));

/// «[Chorus]», «Coro:», «ESTROFA 2» → el nombre de la sección.
pub fn section_heading(line: &str) -> Option<String> {
    let t = BRACKETS.replacen(js_trim(line), 1, "${1}");
    let t = PARENS.replacen(&t, 1, "${1}");
    let t = COLON_END.replacen(&t, 1, "");
    let t = js_trim(&t);
    if t.is_empty() || len16(t) > 30 {
        return None;
    }
    for (re, name) in SECTION_WORDS.iter() {
        if re.is_match(t) {
            return Some(match NUMBER_END.captures(t) {
                Some(n) => format!("{name} {}", &n[1]),
                None => name.to_string(),
            });
        }
    }
    None
}

static HEADING_CHORDS: LazyLock<Regex> = LazyLock::new(|| js_re(r"^\s*\[?([^\]:]{2,24})\]?\s*:\s*(.+)$"));

/// Una línea con «Intro: C G Am F» es encabezado y acordes a la vez.
fn heading_with_chords(line: &str) -> Option<(String, String)> {
    let m = HEADING_CHORDS.captures(line)?;
    let name = section_heading(&m[1])?;
    is_chord_line(&m[2]).then(|| (name, m[2].to_string()))
}

fn chords_of(line: &str) -> Vec<ChordSheetChord> {
    tokens(line).into_iter().filter_map(|(at, t)| normalize_chord_symbol(t).map(|symbol| ChordSheetChord { at: at as f64, symbol })).collect()
}

/* ---------------- ChordPro ---------------- */

static CHORDPRO_INLINE: LazyLock<Regex> = LazyLock::new(|| js_re(r"\[([^\]\s]{1,16})\]"));
/// `/^\s*\{(?:…)\s*[:}]/im`: el `^` multilínea de JS empieza tras cualquier terminador de línea.
static CHORDPRO_DIRECTIVE: LazyLock<Regex> = LazyLock::new(|| {
    js_re(r"(?i)(?:^|[\n\r\x{2028}\x{2029}])\s*\{(?:title|t|subtitle|st|artist|key|capo|soc|start_of_chorus|sov|start_of_verse|c|comment)\s*[:}]")
});

/// ¿Parece ChordPro?
pub fn looks_like_chord_pro(text: &str) -> bool {
    if CHORDPRO_DIRECTIVE.is_match(text) {
        return true;
    }
    let mut n = 0;
    for m in CHORDPRO_INLINE.captures_iter(text) {
        if normalize_chord_symbol(&m[1]).is_some() {
            n += 1;
            if n >= 2 {
                return true;
            }
        }
    }
    false
}

/// Secciones en construcción (el `push`/`open` de TS).
struct Builder {
    sheet: ChordSheet,
    section: ChordSheetSection,
}

impl Builder {
    fn new() -> Self {
        Builder { sheet: ChordSheet::default(), section: ChordSheetSection { name: String::new(), lines: vec![] } }
    }
    fn push(&mut self) {
        if self.section.lines.iter().any(|l| !js_trim(&l.lyric).is_empty() || !l.chords.is_empty()) {
            self.sheet.sections.push(self.section.clone());
        }
    }
    fn open(&mut self, name: String) {
        self.push();
        self.section = ChordSheetSection { name, lines: vec![] };
    }
}

static DIRECTIVE: LazyLock<Regex> = LazyLock::new(|| js_re(r"^\s*\{\s*([a-zA-Z_]+)\s*(?::\s*(.*?))?\s*\}\s*$"));
static INLINE_TEST: LazyLock<Regex> = LazyLock::new(|| js_re(r"\[[^\]\s]{1,16}\]"));

/// `Number(value) || undefined`.
fn number_or_none(v: &str) -> Option<f64> {
    let n = js_number(v);
    (n != 0.0 && !n.is_nan()).then_some(n)
}

pub fn parse_chord_pro(text: &str) -> ChordSheet {
    let mut b = Builder::new();
    let text = text.replace('\r', "");
    for raw in text.split('\n') {
        let line = trim_end_js(raw);
        if line.trim_start_matches(js_space).starts_with('#') {
            continue;
        }
        if let Some(d) = DIRECTIVE.captures(line) {
            let name = d[1].to_ascii_lowercase();
            let value = js_trim(d.get(2).map_or("", |m| m.as_str())).to_string();
            let end_of = name.strip_prefix("end_of_").is_some_and(|r| !r.is_empty() && r.bytes().all(|c| c.is_ascii_lowercase()));
            match name.as_str() {
                "title" | "t" => b.sheet.title = Some(value),
                "artist" | "subtitle" | "st" | "composer" => {
                    if b.sheet.artist.is_none() {
                        b.sheet.artist = Some(value);
                    }
                }
                "key" => b.sheet.key = Some(normalize_chord_symbol(&value).unwrap_or(value)),
                "capo" => b.sheet.capo = number_or_none(&value),
                "tempo" => b.sheet.tempo = number_or_none(&value),
                "soc" | "start_of_chorus" => b.open(if value.is_empty() { "Coro".into() } else { value }),
                "sov" | "start_of_verse" => b.open(if value.is_empty() { "Estrofa".into() } else { value }),
                "sob" | "start_of_bridge" => b.open(if value.is_empty() { "Puente".into() } else { value }),
                "sot" | "start_of_tab" => b.open(if value.is_empty() { "Tablatura".into() } else { value }),
                "eoc" | "eov" | "eob" | "eot" => b.open(String::new()),
                _ if end_of => b.open(String::new()),
                "c" | "comment" | "ci" | "comment_italic" => b.open(section_heading(&value).unwrap_or(value)),
                _ => {}
            }
            continue;
        }
        if js_trim(line).is_empty() {
            if !b.section.lines.is_empty() && b.section.name.is_empty() {
                b.open(String::new());
            }
            continue;
        }
        if let Some(h) = section_heading(line) {
            if !INLINE_TEST.is_match(line) {
                b.open(h);
                continue;
            }
        }
        let mut chords = vec![];
        let mut lyric = String::new();
        let mut last = 0;
        for m in CHORDPRO_INLINE.captures_iter(line) {
            let whole = m.get(0).unwrap();
            lyric.push_str(&line[last..whole.start()]);
            if let Some(symbol) = normalize_chord_symbol(&m[1]) {
                chords.push(ChordSheetChord { at: len16(&lyric) as f64, symbol });
            }
            last = whole.end();
        }
        lyric.push_str(&line[last..]);
        b.section.lines.push(ChordSheetLine { chords, lyric });
    }
    b.push();
    b.sheet
}

/* ---------------- Acordes sobre la letra ---------------- */

static META_KEY: LazyLock<Regex> = LazyLock::new(|| js_re(r"(?i)^\s*(?:tono|tonalidad|key)\s*[:=]\s*(\S+)"));
static META_CAPO: LazyLock<Regex> = LazyLock::new(|| js_re(r"(?i)^\s*(?:capo|cejilla|capotraste)\b[^\d]{0,14}(\d{1,2})"));
static META_TEMPO: LazyLock<Regex> = LazyLock::new(|| js_re(r"(?i)^\s*(?:tempo|bpm)\s*[:=]?\s*(\d{2,3})\b"));

fn meta_line(line: &str, sheet: &mut ChordSheet) -> bool {
    if let Some(k) = META_KEY.captures(line) {
        sheet.key = Some(normalize_chord_symbol(&k[1]).unwrap_or_else(|| k[1].to_string()));
        return true;
    }
    if let Some(c) = META_CAPO.captures(line) {
        sheet.capo = Some(js_number(&c[1]));
        return true;
    }
    if let Some(t) = META_TEMPO.captures(line) {
        sheet.tempo = Some(js_number(&t[1]));
        return true;
    }
    false
}

static TITLE_ARTIST: LazyLock<Regex> = LazyLock::new(|| js_re(r"^(.+?)\s+[-–—]\s+(.+)$"));

pub fn parse_chords_over_lyrics(text: &str) -> ChordSheet {
    let text = text.replace('\r', "").replace('\t', "    ");
    let lines: Vec<&str> = text.split('\n').map(trim_end_js).collect();
    let mut b = Builder::new();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        if js_trim(line).is_empty() {
            if !b.section.lines.is_empty() {
                b.open(String::new());
            }
            i += 1;
            continue;
        }
        if let Some((name, chords)) = heading_with_chords(line) {
            b.open(name);
            b.section.lines.push(ChordSheetLine { chords: chords_of(&chords), lyric: String::new() });
            i += 1;
            continue;
        }
        if let Some(h) = section_heading(line) {
            if !is_chord_line(line) {
                b.open(h);
                i += 1;
                continue;
            }
        }
        if meta_line(line, &mut b.sheet) {
            i += 1;
            continue;
        }
        if is_chord_line(line) {
            let chords = chords_of(line);
            match lines.get(i + 1) {
                Some(next)
                    if !js_trim(next).is_empty() && !is_chord_line(next) && section_heading(next).is_none() && heading_with_chords(next).is_none() =>
                {
                    b.section.lines.push(ChordSheetLine { chords, lyric: next.to_string() });
                    i += 1;
                }
                _ => b.section.lines.push(ChordSheetLine { chords, lyric: String::new() }),
            }
            i += 1;
            continue;
        }
        b.section.lines.push(ChordSheetLine { chords: vec![], lyric: line.to_string() });
        i += 1;
    }
    b.push();
    let mut sheet = b.sheet;
    let title_block = sheet.sections.first().is_some_and(|f| f.name.is_empty() && f.lines.len() <= 2 && f.lines.iter().all(|l| l.chords.is_empty()));
    if title_block && sheet.sections.len() > 1 {
        let head: Vec<String> = sheet.sections[0].lines.iter().map(|l| js_trim(&l.lyric).to_string()).collect();
        if let Some(m) = TITLE_ARTIST.captures(&head[0]) {
            sheet.title = Some(m[1].to_string());
            sheet.artist = Some(m[2].to_string());
        } else {
            sheet.title = Some(head[0].clone());
            if let Some(a) = head.get(1).filter(|a| !a.is_empty()) {
                sheet.artist = Some(a.clone());
            }
        }
        sheet.sections.remove(0);
    }
    sheet
}

/// Lee un cifrado en cualquiera de los dos formatos.
pub fn parse_chord_sheet(text: &str) -> ChordSheet {
    if looks_like_chord_pro(text) {
        parse_chord_pro(text)
    } else {
        parse_chords_over_lyrics(text)
    }
}

pub fn chord_sheet_chord_count(sheet: &ChordSheet) -> usize {
    sheet.sections.iter().map(|s| s.lines.iter().map(|l| l.chords.len()).sum::<usize>()).sum()
}

/* ---------------- Escribir ---------------- */

fn map_chords(sheet: &ChordSheet, f: Option<&dyn Fn(&str) -> String>) -> ChordSheet {
    let mut s = sheet.clone();
    if let Some(f) = f {
        for c in s.sections.iter_mut().flat_map(|s| s.lines.iter_mut()).flat_map(|l| l.chords.iter_mut()) {
            c.symbol = f(&c.symbol);
        }
    }
    s
}

/// Una línea con los acordes encima de la letra. Los acordes nunca se pisan.
pub fn chord_line_above(line: &ChordSheetLine) -> String {
    let mut out = String::new();
    for c in &line.chords {
        let len = len16(&out);
        let at = c.at.max(if len > 0 { (len + 1) as f64 } else { 0.0 });
        pad_end(&mut out, at);
        out.push_str(&c.symbol);
    }
    out
}

/// `out.join('\n').replace(/\n+$/, '\n')`.
fn join_lines(out: &[String]) -> String {
    let s = out.join("\n");
    let t = s.trim_end_matches('\n');
    if t.len() < s.len() {
        format!("{t}\n")
    } else {
        s
    }
}

/// `x ? … : ''` para un número opcional.
fn truthy(x: Option<f64>) -> Option<f64> {
    x.filter(|v| *v != 0.0 && !v.is_nan())
}

pub fn chord_sheet_to_text(sheet: &ChordSheet, transpose: Option<&dyn Fn(&str) -> String>) -> String {
    let s = map_chords(sheet, transpose);
    let mut out: Vec<String> = vec![];
    if let Some(t) = s.title.as_deref().filter(|t| !t.is_empty()) {
        out.push(match s.artist.as_deref().filter(|a| !a.is_empty()) {
            Some(a) => format!("{t} - {a}"),
            None => t.to_string(),
        });
    }
    let meta: Vec<String> = [
        s.key.as_deref().filter(|k| !k.is_empty()).map(|k| format!("Tono: {k}")),
        truthy(s.capo).map(|c| format!("Cejilla: {}", js_num_str(c))),
        truthy(s.tempo).map(|t| format!("Tempo: {}", js_num_str(t))),
    ]
    .into_iter()
    .flatten()
    .collect();
    if !meta.is_empty() {
        out.push(meta.join("   "));
    }
    if !out.is_empty() {
        out.push(String::new());
    }
    for sec in &s.sections {
        if !sec.name.is_empty() {
            out.push(format!("[{}]", sec.name));
        }
        for l in &sec.lines {
            if !l.chords.is_empty() {
                out.push(chord_line_above(l));
            }
            if !js_trim(&l.lyric).is_empty() || l.chords.is_empty() {
                out.push(l.lyric.clone());
            }
        }
        out.push(String::new());
    }
    join_lines(&out)
}

pub fn chord_sheet_to_chord_pro(sheet: &ChordSheet, transpose: Option<&dyn Fn(&str) -> String>) -> String {
    let s = map_chords(sheet, transpose);
    let mut out: Vec<String> = vec![];
    let some = |x: &Option<String>| x.as_deref().filter(|v| !v.is_empty()).map(str::to_string);
    if let Some(t) = some(&s.title) {
        out.push(format!("{{title: {t}}}"));
    }
    if let Some(a) = some(&s.artist) {
        out.push(format!("{{artist: {a}}}"));
    }
    if let Some(k) = some(&s.key) {
        out.push(format!("{{key: {k}}}"));
    }
    if let Some(c) = truthy(s.capo) {
        out.push(format!("{{capo: {}}}", js_num_str(c)));
    }
    if let Some(t) = truthy(s.tempo) {
        out.push(format!("{{tempo: {}}}", js_num_str(t)));
    }
    if !out.is_empty() {
        out.push(String::new());
    }
    for sec in &s.sections {
        let chorus = sec.name.get(..4).is_some_and(|p| p.eq_ignore_ascii_case("coro"));
        if chorus {
            out.push(if sec.name == "Coro" { "{start_of_chorus}".into() } else { format!("{{start_of_chorus: {}}}", sec.name) });
        } else if !sec.name.is_empty() {
            out.push(format!("{{comment: {}}}", sec.name));
        }
        for l in &sec.lines {
            let mut lyric = l.lyric.clone();
            pad_end(&mut lyric, l.chords.iter().map(|c| c.at).fold(0.0, f64::max));
            let v: Vec<u16> = lyric.encode_utf16().collect();
            let mut text = String::new();
            let mut last = 0.0;
            for c in &l.chords {
                text += &slice16(&v, last, c.at);
                text += &format!("[{}]", c.symbol);
                last = c.at;
            }
            text += &slice16(&v, last, v.len() as f64);
            out.push(trim_end_js(&text).to_string());
        }
        if chorus {
            out.push("{end_of_chorus}".into());
        }
        out.push(String::new());
    }
    join_lines(&out)
}

/// Las partes de la canción para tocarla: cada acorde ocupa un compás; sin nombre, «Parte N».
pub fn chord_sheet_sections(sheet: &ChordSheet) -> Vec<SongbookSection> {
    let mut out = vec![];
    let mut unnamed = 0;
    for sec in &sheet.sections {
        let bars: Vec<String> = sec.lines.iter().flat_map(|l| l.chords.iter().map(|c| c.symbol.clone())).collect();
        if bars.is_empty() {
            continue;
        }
        let name = if sec.name.is_empty() {
            unnamed += 1;
            format!("Parte {unnamed}")
        } else {
            sec.name.clone()
        };
        out.push(SongbookSection { name, bars, repeat: None });
    }
    out
}
