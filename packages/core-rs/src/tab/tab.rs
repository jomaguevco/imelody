//! Tablaturas para instrumentos de cuerda (tab/tab.ts): afinaciones, digitación automática de
//! cualquier sucesión de notas o acordes, y tablatura en texto (exportar y leer las de internet).
//!
//! Todos los números son `f64`, como en JS (un MIDI o un traste no entero se trata igual que en TS).
use std::collections::BTreeMap;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

/// Una afinación. Las cuerdas van de la que se dibuja abajo en la tablatura a la de arriba.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Tuning {
    pub id: String,
    pub label: String,
    /// 'guitar' | 'bass' | 'ukulele' | 'charango' | 'violin' | 'mandolin'
    pub instrument: String,
    /// MIDI de cada cuerda al aire.
    pub strings: Vec<f64>,
    /// Nombre corto de cada cuerda para la tablatura.
    pub names: Vec<String>,
    /// Trastes (o posiciones, en el violín).
    pub frets: f64,
    /// Sin trastes: los números son semitonos sobre la cuerda al aire.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fretless: Option<bool>,
}

/// El catálogo viene de TS tal cual (src/datos/tunings.json, `node paridad/datos.mjs`).
pub static TUNINGS: LazyLock<Vec<Tuning>> =
    LazyLock::new(|| serde_json::from_str(include_str!("../datos/tunings.json")).expect("catálogo de afinaciones"));

pub fn tuning_by_id(id: &str) -> Tuning {
    TUNINGS.iter().find(|t| t.id == id).unwrap_or(&TUNINGS[0]).clone()
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Hint {
    pub string: f64,
    pub midi: f64,
}

/// Algo que tocar: una o varias notas a la vez.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TabEvent {
    /// En negras desde el principio.
    pub start: f64,
    pub duration: f64,
    pub midis: Vec<f64>,
    /// Dónde está la mano (la forma del acorde que suena).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<Vec<Hint>>,
    /// Las notas con `hint` van EXACTAMENTE en esa cuerda.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exact: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TabPosition {
    /// Índice de cuerda en `Tuning.strings`.
    pub string: f64,
    /// Traste sobre la cejilla (0 = al aire o la cejilla).
    pub fret: f64,
    pub midi: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TabColumn {
    #[serde(flatten)]
    pub event: TabEvent,
    pub positions: Vec<TabPosition>,
    /// Notas que no caben en el instrumento con esta afinación y cejilla.
    pub missing: Vec<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capo: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_fret: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_span: Option<f64>,
}

#[derive(Clone, Debug)]
struct Candidate {
    positions: Vec<TabPosition>,
    missing: Vec<f64>,
    /// Posición de la mano (traste medio de lo pisado), o None si todo es al aire.
    hand: Option<f64>,
    cost: f64,
}

/* ---------------- utilidades de JS ---------------- */

/// Math.min / Math.max de dos números (NaN se propaga).
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}
fn js_max_all(xs: impl IntoIterator<Item = f64>) -> f64 {
    xs.into_iter().fold(f64::NEG_INFINITY, js_max)
}
fn js_min_all(xs: impl IntoIterator<Item = f64>) -> f64 {
    xs.into_iter().fold(f64::INFINITY, js_min)
}
/// Math.round de JS.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// String(x) de JS para un número.
pub(crate) fn js_num(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x == 0.0 {
        return "0".into();
    }
    let a = x.abs();
    if (1e-6..1e21).contains(&a) {
        return format!("{x}");
    }
    // Notación exponencial: 1.5e-7, 1e+21.
    let s = format!("{x:e}");
    match s.split_once('e') {
        Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
        _ => s,
    }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// ToIntegerOrInfinity de JS (para longitudes y repeticiones).
fn to_int(x: f64) -> f64 {
    if x.is_nan() {
        0.0
    } else {
        x.trunc()
    }
}

/// `s.padEnd(w, fill)` con un carácter de relleno.
fn pad_end(s: &str, w: f64, fill: char) -> String {
    let len = utf16_len(s) as f64;
    let w = to_int(w);
    let mut out = s.to_string();
    if w > len {
        for _ in 0..(w - len) as usize {
            out.push(fill);
        }
    }
    out
}

/// `'-'.repeat(n)`: RangeError si n es negativo o infinito.
fn js_repeat(s: &str, n: f64) -> Result<String, String> {
    let n = to_int(n);
    if n < 0.0 || n.is_infinite() {
        return Err(format!("RangeError: Invalid count value: {}", js_num(n)));
    }
    Ok(s.repeat(n as usize))
}

/// Espacio en blanco de JS (`\s` y `trim`).
fn js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/* ---------------- digitación ---------------- */

/// Posiciones posibles de una nota.
fn places_for(midi: f64, tuning: &Tuning, capo: f64, max_fret: f64) -> Vec<TabPosition> {
    let mut out = Vec::new();
    for (string, &open) in tuning.strings.iter().enumerate() {
        let fret = midi - open - capo;
        if fret >= 0.0 && fret <= max_fret {
            out.push(TabPosition { string: string as f64, fret, midi });
        }
    }
    out
}

struct Walk<'a> {
    notes: &'a [f64],
    places: &'a [Vec<TabPosition>],
    hint: &'a [Hint],
    max_span: f64,
    out: Vec<Candidate>,
    chosen: Vec<TabPosition>,
    missing: Vec<f64>,
    used: Vec<f64>,
}

impl Walk<'_> {
    fn hinted(&self, p: &TabPosition) -> bool {
        self.hint.iter().any(|h| h.string == p.string && h.midi == p.midi)
    }

    fn walk(&mut self, k: usize) {
        if self.out.len() > 400 {
            return;
        }
        if k == self.notes.len() {
            let fretted: Vec<f64> = self.chosen.iter().filter(|p| p.fret > 0.0).map(|p| p.fret).collect();
            let span = if fretted.is_empty() { 0.0 } else { js_max_all(fretted.iter().copied()) - js_min_all(fretted.iter().copied()) };
            if span > self.max_span {
                return;
            }
            // Cuatro dedos: las notas en el traste más bajo pueden ir con cejilla.
            let lowest = if fretted.is_empty() { 0.0 } else { js_min_all(fretted.iter().copied()) };
            let at_lowest = fretted.iter().filter(|&&f| f == lowest).count();
            let fingers = fretted.len() - if at_lowest > 1 { at_lowest - 1 } else { 0 };
            if fingers > 4 {
                return;
            }
            let hand = if fretted.is_empty() { None } else { Some(fretted.iter().fold(0.0, |a, b| a + b) / fretted.len() as f64) };
            let gaps = if self.chosen.len() >= 3 {
                let strings = self.chosen.iter().map(|p| p.string);
                js_max_all(strings.clone()) - js_min_all(strings) + 1.0 - self.chosen.len() as f64
            } else {
                0.0
            };
            let hinted = if self.hint.is_empty() { 0 } else { self.chosen.iter().filter(|p| self.hinted(p)).count() };
            let opens = self.chosen.iter().filter(|p| p.fret == 0.0).count();
            let cost = fretted.iter().fold(0.0, |s, f| s + f * 0.12) + span * 0.6 + gaps * 0.8 + self.missing.len() as f64 * 50.0
                + opens as f64 * -0.15
                - hinted as f64 * 0.9;
            self.out.push(Candidate { positions: self.chosen.clone(), missing: self.missing.clone(), hand, cost });
            return;
        }
        let options: Vec<TabPosition> = self.places[k].iter().filter(|p| !self.used.contains(&p.string)).copied().collect();
        if options.is_empty() {
            self.missing.push(self.notes[k]);
            self.walk(k + 1);
            self.missing.pop();
            return;
        }
        for p in options {
            self.used.push(p.string);
            self.chosen.push(p);
            self.walk(k + 1);
            self.chosen.pop();
            if let Some(i) = self.used.iter().position(|&s| s == p.string) {
                self.used.remove(i);
            }
        }
    }
}

/// Digitaciones de un acorde: una cuerda por nota y que quepa en la mano.
fn candidates_for(event: &TabEvent, tuning: &Tuning, capo: f64, max_fret: f64, max_span: f64) -> Vec<Candidate> {
    let mut notes: Vec<f64> = Vec::new();
    for &m in &event.midis {
        if !notes.contains(&m) {
            notes.push(m);
        }
    }
    notes.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let hint: &[Hint] = event.hint.as_deref().unwrap_or(&[]);
    let places: Vec<Vec<TabPosition>> = notes
        .iter()
        .map(|&m| {
            let all = places_for(m, tuning, capo, max_fret);
            if !event.exact.unwrap_or(false) {
                return all;
            }
            // Una cuerda impuesta se respeta aunque pase del traste 15: hasta el último del mástil.
            let fixed: Vec<TabPosition> = places_for(m, tuning, capo, tuning.frets - capo)
                .into_iter()
                .filter(|p| hint.iter().any(|h| h.midi == m && h.string == p.string))
                .collect();
            if fixed.is_empty() {
                all
            } else {
                fixed
            }
        })
        .collect();
    let mut w = Walk { notes: &notes, places: &places, hint, max_span, out: Vec::new(), chosen: Vec::new(), missing: Vec::new(), used: Vec::new() };
    w.walk(0);
    let mut out = w.out;
    out.sort_by(|a, b| (a.cost - b.cost).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
    out.truncate(24);
    out
}

/// Digitación de una sucesión de notas y acordes: entre todas las posiciones posibles elige la
/// secuencia que menos mueve la mano (programación dinámica), como haría un guitarrista.
pub fn finger_tab(events: &[TabEvent], tuning: &Tuning, options: &TabOptions) -> Vec<TabColumn> {
    let capo = options.capo.unwrap_or(0.0);
    let max_fret = js_min(options.max_fret.unwrap_or(15.0), tuning.frets - capo);
    let max_span = options.max_span.unwrap_or(if tuning.instrument == "bass" { 5.0 } else { 4.0 });
    let layers: Vec<Vec<Candidate>> = events.iter().map(|e| candidates_for(e, tuning, capo, max_fret, max_span)).collect();
    // Viterbi: coste acumulado, de dónde viene y dónde está la mano.
    let mut totals: Vec<Vec<f64>> = Vec::with_capacity(layers.len());
    let mut back: Vec<Vec<i64>> = Vec::with_capacity(layers.len());
    let mut hands: Vec<Vec<Option<f64>>> = Vec::with_capacity(layers.len());
    for (i, layer) in layers.iter().enumerate() {
        let gap = if i > 0 { js_max(0.0, events[i].start - events[i - 1].start) } else { 1.0 };
        let hurry = 1.0 + 0.25 / js_max(0.125, gap);
        let (mut t_i, mut b_i, mut h_i) = (Vec::new(), Vec::new(), Vec::new());
        for c in layer {
            if i == 0 || layers[i - 1].is_empty() {
                t_i.push(c.cost + c.hand.unwrap_or(0.0) * 0.05);
                b_i.push(-1);
                h_i.push(c.hand);
                continue;
            }
            let mut best = f64::INFINITY;
            let mut from = 0usize;
            for k in 0..layers[i - 1].len() {
                let prev_hand = hands[i - 1][k];
                // Saltar con la mano cuesta; ir y venir de cuerdas al aire, casi nada.
                let mv = match (c.hand, prev_hand) {
                    (Some(a), Some(b)) => (a - b).abs(),
                    _ => 0.0,
                };
                let t = totals[i - 1][k] + c.cost + mv * 0.8 * hurry;
                if t < best {
                    best = t;
                    from = k;
                }
            }
            t_i.push(best);
            b_i.push(from as i64);
            h_i.push(c.hand.or(hands[i - 1][from]));
        }
        totals.push(t_i);
        back.push(b_i);
        hands.push(h_i);
    }
    let mut result: Vec<TabColumn> =
        events.iter().map(|e| TabColumn { event: e.clone(), positions: Vec::new(), missing: e.midis.clone() }).collect();
    let mut j: i64 = -1;
    for i in (0..layers.len()).rev() {
        if layers[i].is_empty() {
            j = -1;
            continue;
        }
        if j < 0 {
            let mut best = f64::INFINITY;
            for (k, &t) in totals[i].iter().enumerate() {
                if t < best {
                    best = t;
                    j = k as i64;
                }
            }
            // En TS no puede pasar con números finitos (aquí, en vez de romper, la primera).
            if j < 0 {
                j = 0;
            }
        }
        let c = &layers[i][j as usize];
        result[i] = TabColumn { event: events[i].clone(), positions: c.positions.clone(), missing: c.missing.clone() };
        j = back[i][j as usize];
    }
    result
}

/// La octava más cómoda para tocar algo en un instrumento: la que deja menos notas fuera y
/// menos trastes altos.
pub fn best_octave_shift(events: &[TabEvent], tuning: &Tuning, options: &TabOptions) -> f64 {
    if events.is_empty() {
        return 0.0;
    }
    let mut best = 0.0;
    let mut best_cost = f64::INFINITY;
    for shift in [0.0, -12.0, 12.0, -24.0, 24.0] {
        let shifted: Vec<TabEvent> =
            events.iter().map(|e| TabEvent { midis: e.midis.iter().map(|m| m + shift).collect(), ..e.clone() }).collect();
        let cols = finger_tab(&shifted, tuning, options);
        let missing = cols.iter().fold(0.0, |s, c| s + c.missing.len() as f64);
        let frets: Vec<f64> = cols.iter().flat_map(|c| c.positions.iter().map(|p| p.fret)).collect();
        let avg = if frets.is_empty() { 99.0 } else { frets.iter().fold(0.0, |a, b| a + b) / frets.len() as f64 };
        let cost = missing * 10.0 + js_max(0.0, avg - 5.0) + (f64::abs(shift) / 12.0) * 1.5;
        if cost < best_cost - 0.5 {
            best_cost = cost;
            best = shift;
        }
    }
    best
}

/* ---------------- tablatura en texto ---------------- */

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabTextOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beats_per_measure: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub measures_per_line: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capo: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// Tablatura en texto, como las de internet: una línea por cuerda (la aguda arriba), compases
/// separados por "|" y la separación entre números según la duración.
/// `Err` donde TS lanza (nombres de cuerda que faltan, repeticiones negativas) o se quedaría
/// en un bucle sin fin (`measuresPerLine` ≤ 0).
pub fn tab_to_text(columns: &[TabColumn], tuning: &Tuning, options: &TabTextOptions) -> Result<String, String> {
    let bpm = options.beats_per_measure.unwrap_or(4.0);
    let per_line = options.measures_per_line.unwrap_or(4.0);
    let n = tuning.strings.len();
    let width = js_max_all(tuning.names.iter().map(|s| utf16_len(s) as f64));
    // Map de TS: compás → columnas en orden de llegada.
    let mut measures: Vec<(f64, Vec<&TabColumn>)> = Vec::new();
    for c in columns {
        let m = (c.event.start / bpm + 1e-6).floor();
        match measures.iter_mut().find(|(k, _)| *k == m) {
            Some((_, v)) => v.push(c),
            None => measures.push((m, vec![c])),
        }
    }
    let count = match columns.last() {
        Some(last) => (last.event.start / bpm + 1e-6).floor() + 1.0,
        None => 0.0,
    };
    const CHARS_PER_BEAT: f64 = 4.0;
    let render_measure = |m: f64| -> Result<Vec<String>, String> {
        let mut lines: Vec<String> = vec!["-".to_string(); n];
        let mut cs: Vec<&TabColumn> = measures.iter().find(|(k, _)| *k == m).map(|(_, v)| v.clone()).unwrap_or_default();
        cs.sort_by(|a, b| (a.event.start - b.event.start).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
        if n == 0 {
            // En TS los `repeat` van dentro de un map sobre las cuerdas: sin cuerdas no se evalúan.
            return Ok(lines);
        }
        if cs.is_empty() {
            let s = js_repeat("-", bpm * CHARS_PER_BEAT + 1.0)?;
            return Ok(vec![s; n]);
        }
        let origin = m * bpm;
        let lead = js_round((cs[0].event.start - origin) * CHARS_PER_BEAT);
        let pre = js_repeat("-", js_max(0.0, lead))?;
        for l in lines.iter_mut() {
            l.push_str(&pre);
        }
        for (i, c) in cs.iter().enumerate() {
            let next = match cs.get(i + 1) {
                Some(nx) => nx.event.start - origin,
                None => bpm,
            };
            let span = js_max(0.0, next - (c.event.start - origin));
            let digits = js_max(1.0, js_max_all(c.positions.iter().map(|p| utf16_len(&js_num(p.fret)) as f64)));
            let w = js_max(digits + 1.0, js_round(span * CHARS_PER_BEAT));
            for (row, line) in lines.iter_mut().enumerate() {
                let target = (n - 1 - row) as f64;
                let p = c.positions.iter().find(|q| q.string == target);
                let text = p.map(|p| js_num(p.fret)).unwrap_or_default();
                line.push_str(&pad_end(&text, w, '-'));
            }
        }
        Ok(lines)
    };
    let mut out: Vec<String> = Vec::new();
    if let Some(t) = options.title.as_ref().filter(|t| !t.is_empty()) {
        out.push(t.clone());
    }
    let capo = match options.capo {
        Some(c) if c != 0.0 && !c.is_nan() => format!(" · cejilla en el traste {}", js_num(c)),
        _ => String::new(),
    };
    out.push(format!("{}{}", tuning.label, capo));
    out.push(String::new());
    if count > 0.0 && !(per_line > 0.0) {
        return Err("measuresPerLine debe ser positivo (en TS, bucle sin fin)".into());
    }
    let mut start = 0.0;
    while start < count {
        let len = js_max(0.0, to_int(js_min(per_line, count - start))) as usize;
        let blocks: Vec<Vec<String>> = (0..len).map(|k| render_measure(start + k as f64)).collect::<Result<_, _>>()?;
        for row in 0..n {
            let name = tuning.names.get(n - 1 - row).ok_or("TypeError: falta el nombre de una cuerda")?;
            let name = pad_end(name, width, ' ');
            let body: Vec<&str> = blocks.iter().map(|b| b[row].as_str()).collect();
            out.push(format!("{}|{}|", name, body.join("|")));
        }
        out.push(String::new());
        start += per_line;
    }
    Ok(out.join("\n"))
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ParsedTab {
    pub tuning: Tuning,
    pub columns: Vec<TabColumn>,
    /// Compases encontrados.
    pub measures: f64,
}

// `\s` de JS como clase explícita (el `\s` de `regex` incluye U+0085 y no U+FEFF).
const WS: &str = r"[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";
static TAB_LINE_HEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r"^{WS}*[A-Ga-g][#b]?{WS}*[|:]?")).unwrap());
static STRING_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r"^{WS}*[A-Ga-g][#b]?{WS}*")).unwrap());

fn is_tab_line(l: &str) -> bool {
    let body = TAB_LINE_HEAD.replace(l, "");
    let dashes = body.chars().filter(|&c| c == '-').count() as f64;
    let trimmed = utf16_len(body.trim_matches(js_ws)) as f64;
    dashes >= 4.0 && dashes / js_max(1.0, trimmed) > 0.4
}

fn is_digit(u: Option<&u16>) -> bool {
    matches!(u, Some(&c) if (0x30..=0x39).contains(&c))
}

/// Lee una tablatura en texto (las de internet): bloques de líneas con guiones y números, una por
/// cuerda. Cada nota cae donde está dentro de su compás. Los símbolos de técnica se ignoran.
pub fn parse_tab_text(text: &str, preferred: Option<&Tuning>) -> Result<ParsedTab, String> {
    let text = text.replace('\r', "");
    let mut blocks: Vec<Vec<&str>> = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    for l in text.split('\n') {
        if is_tab_line(l) {
            current.push(l);
        } else if !current.is_empty() {
            blocks.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        blocks.push(current);
    }
    if blocks.is_empty() {
        return Err("No encontré una tablatura: deben ser líneas con guiones y números, una por cuerda.".into());
    }
    let strings = blocks[0].len();
    let tuning = match preferred {
        Some(p) if p.strings.len() == strings => p.clone(),
        _ => {
            let want = match strings {
                4 => "bass",
                5 => "charango",
                _ => "guitar",
            };
            TUNINGS
                .iter()
                .find(|t| t.strings.len() == strings && t.id == want)
                .or_else(|| TUNINGS.iter().find(|t| t.strings.len() == strings))
                .unwrap_or(&TUNINGS[0])
                .clone()
        }
    };

    let mut columns: Vec<TabColumn> = Vec::new();
    let mut measure_index = 0.0;
    for block in &blocks {
        if block.len() != strings {
            continue;
        }
        // Quita el nombre de la cuerda del principio. Se indexa en unidades UTF-16, como `body[i]` en JS.
        let bodies_s: Vec<String> = block.iter().map(|l| STRING_NAME.replace(l, "").into_owned()).collect();
        let bodies: Vec<Vec<u16>> = bodies_s.iter().map(|b| b.encode_utf16().collect()).collect();
        let length = js_max_all(bodies.iter().map(|b| b.len() as f64));
        // Compases: posiciones de "|" en la primera línea (en puntos de código, como `[...s]`).
        let mut bars: Vec<f64> = bodies_s[0].chars().enumerate().filter(|(_, ch)| *ch == '|').map(|(i, _)| i as f64).collect();
        if bars.is_empty() || bars[0] > 1.0 {
            bars.insert(0, -1.0);
        }
        if bars[bars.len() - 1] < length - 1.0 {
            bars.push(length);
        }
        for b in 0..bars.len() - 1 {
            let from = bars[b] + 1.0;
            let to = bars[b + 1];
            if to - from < 2.0 {
                continue;
            }
            let mut hits: BTreeMap<i64, Vec<TabPosition>> = BTreeMap::new();
            for (row, body) in bodies.iter().enumerate() {
                let string = strings - 1 - row;
                let mut i = from;
                while i < to {
                    if is_digit(body.get(i as usize)) {
                        let mut j = i;
                        while j < to && is_digit(body.get(j as usize)) {
                            j += 1.0;
                        }
                        let digits = String::from_utf16_lossy(&body[i as usize..j as usize]);
                        let fret: f64 = digits.parse().unwrap_or(f64::NAN);
                        let midi = tuning.strings.get(string).map(|o| o + fret).unwrap_or(f64::NAN);
                        hits.entry(i as i64).or_default().push(TabPosition { string: string as f64, fret, midi });
                        i = j;
                    } else {
                        i += 1.0;
                    }
                }
            }
            let keys: Vec<i64> = hits.keys().copied().collect();
            for (k, &at) in keys.iter().enumerate() {
                let start = measure_index * 4.0 + ((at as f64 - from) / (to - from)) * 4.0;
                let next = if k + 1 < keys.len() {
                    measure_index * 4.0 + ((keys[k + 1] as f64 - from) / (to - from)) * 4.0
                } else {
                    (measure_index + 1.0) * 4.0
                };
                let positions = hits[&at].clone();
                columns.push(TabColumn {
                    event: TabEvent { start, duration: js_max(0.25, next - start), midis: positions.iter().map(|p| p.midi).collect(), hint: None, exact: None },
                    positions,
                    missing: Vec::new(),
                });
            }
            measure_index += 1.0;
        }
    }
    if columns.is_empty() {
        return Err("La tablatura no tiene notas.".into());
    }
    Ok(ParsedTab { tuning, columns, measures: measure_index })
}
