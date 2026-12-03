//! Partituras en MusicXML (score/musicxml.ts): de texto a notas con su tiempo, unión de varias páginas o
//! movimientos en un solo documento y reparación de lo leído de un PDF.
use serde::{Deserialize, Serialize};

use super::xml::{child, children_of, js_trim, object_proto_text, parse_xml, serialize_xml, text_of, XmlNode};

/// Una nota de la partitura. Los tiempos van en negras desde el principio de la obra.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScoreNote {
    pub midi: f64,
    pub start: f64,
    pub duration: f64,
    /// Pentagrama dentro de la parte: en el piano, 1 = mano derecha, 2 = mano izquierda.
    pub staff: f64,
    pub voice: String,
    /// Índice del compás (0, 1, 2...).
    pub measure: usize,
    pub tie_stop: bool,
    pub grace: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub staccato: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tenuto: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fermata: Option<bool>,
}

/// Indicaciones de interpretación (en negras desde el principio): matices, reguladores, pedal, palabras de tempo.
/// `kind`: dynamic | cresc | dim | wedge-stop | pedal-down | pedal-up | pedal-change | rit | a-tempo | accel.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScoreMark {
    pub start: f64,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sudden: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub staff: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScoreMeasure {
    pub index: usize,
    /// Número impreso en la partitura.
    pub label: String,
    pub start: f64,
    pub length: f64,
    pub beats: f64,
    pub beat_type: f64,
    /// Armadura: sostenidos (+) o bemoles (−).
    pub fifths: f64,
    /// "major" | "minor" | null.
    pub mode: Option<String>,
    /// Tempo indicado en este compás (negras por minuto), si lo hay.
    pub tempo: Option<f64>,
    /// Lo que suena de verdad en el compás, en negras.
    pub content: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScorePart {
    pub id: String,
    pub name: String,
    pub staves: f64,
    pub notes: Vec<ScoreNote>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marks: Option<Vec<ScoreMark>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Score {
    pub title: String,
    pub composer: String,
    pub parts: Vec<ScorePart>,
    pub measures: Vec<ScoreMeasure>,
    /// El compás escrito no cuadraba con las notas y se usó el que dicen las notas.
    pub meter_corrected: bool,
}

/// Nivel de cada matiz escrito (0 = silencio, 1 = lo más fuerte).
pub const DYNAMIC_LEVEL: &[(&str, f64)] = &[
    ("pppp", 0.16), ("ppp", 0.22), ("pp", 0.3), ("p", 0.4), ("mp", 0.5), ("mf", 0.6), ("f", 0.72), ("ff", 0.84), ("fff", 0.93), ("ffff", 1.0),
    ("fp", 0.4), ("sf", 0.82), ("sfz", 0.86), ("sffz", 0.92), ("fz", 0.82), ("rf", 0.78), ("rfz", 0.8), ("sfp", 0.82),
];

fn dynamic_level(name: &str) -> Option<f64> {
    DYNAMIC_LEVEL.iter().find(|(k, _)| *k == name).map(|x| x.1)
}

fn step_pc(step: &str) -> Option<f64> {
    Some(match step {
        "C" => 0.0,
        "D" => 2.0,
        "E" => 4.0,
        "F" => 5.0,
        "G" => 7.0,
        "A" => 9.0,
        "B" => 11.0,
        _ => return None,
    })
}

/* ---------------- Números como en JS ---------------- */

/// `Number(texto)` de JS.
pub fn js_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    let radix = |p: &str, r: u32| -> f64 {
        if p.is_empty() || !p.chars().all(|c| c.is_digit(r)) {
            return f64::NAN;
        }
        p.chars().fold(0.0, |a, c| a * r as f64 + c.to_digit(r).unwrap() as f64)
    };
    let low = t.as_bytes();
    if low.len() > 2 && low[0] == b'0' {
        match low[1] {
            b'x' | b'X' => return radix(&t[2..], 16),
            b'o' | b'O' => return radix(&t[2..], 8),
            b'b' | b'B' => return radix(&t[2..], 2),
            _ => {}
        }
    }
    let (sign, body) = match t.as_bytes()[0] {
        b'+' => (1.0, &t[1..]),
        b'-' => (-1.0, &t[1..]),
        _ => (1.0, t),
    };
    if body == "Infinity" {
        return sign * f64::INFINITY;
    }
    // Decimal: dígitos[.dígitos][(e|E)[+-]dígitos], con al menos un dígito en la mantisa.
    let b = body.as_bytes();
    let mut i = 0;
    let digits = |i: &mut usize| {
        let s = *i;
        while *i < b.len() && b[*i].is_ascii_digit() {
            *i += 1;
        }
        *i - s
    };
    let mut nd = digits(&mut i);
    if i < b.len() && b[i] == b'.' {
        i += 1;
        nd += digits(&mut i);
    }
    if nd == 0 {
        return f64::NAN;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        if digits(&mut i) == 0 {
            return f64::NAN;
        }
    }
    if i != b.len() {
        return f64::NAN;
    }
    sign * body.parse::<f64>().unwrap_or(f64::NAN)
}

/// `String(número)` de JS.
pub fn js_num_str(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if x == 0.0 {
        return "0".into();
    }
    // Dígitos más cortos que vuelven al mismo número, y exponente decimal.
    let e = format!("{:e}", x.abs());
    let (mant, exp) = e.split_once('e').unwrap();
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp.parse::<i32>().unwrap() + 1;
    let s = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let es = if e >= 0 { format!("+{e}") } else { e.to_string() };
        if k == 1 {
            format!("{digits}e{es}")
        } else {
            format!("{}.{}e{es}", &digits[..1], &digits[1..])
        }
    };
    if x < 0.0 {
        format!("-{s}")
    } else {
        s
    }
}

/// `Math.round` de JS.
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// `Math.max(a, b)` de JS (NaN contagia).
pub fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

/// `Math.min(a, b)` de JS (NaN contagia).
pub fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

/// `x` es verdadero en JS (no 0 ni NaN).
fn truthy(x: f64) -> bool {
    x != 0.0 && !x.is_nan()
}

fn num(s: Option<&str>, fallback: f64) -> f64 {
    let v = s.map_or(f64::NAN, js_number);
    if v.is_finite() {
        v
    } else {
        fallback
    }
}

/* ---------------- Lectura ---------------- */

struct ReadPart {
    notes: Vec<ScoreNote>,
    measures: Vec<ScoreMeasure>,
    staves: f64,
    marks: Vec<(ScoreMark, usize)>,
}

/// Fuente de `parseMusicXml`: texto o un nodo ya leído.
pub enum MusicXmlSource {
    Text(String),
    Node(XmlNode),
}

/// Lee un MusicXML "partwise" (el que exportan MuseScore, Audiveris, Finale, Sibelius…).
pub fn parse_music_xml(source: MusicXmlSource) -> Result<Score, String> {
    let root = match source {
        MusicXmlSource::Text(s) => parse_xml(&s)?,
        MusicXmlSource::Node(n) => n,
    };
    if root.name == "score-timewise" {
        return Err("Este MusicXML es \"timewise\": expórtalo como \"partwise\".".into());
    }
    if root.name != "score-partwise" {
        return Err("No es una partitura MusicXML.".into());
    }
    let r = Some(&root);
    let title = text_of(child(r, "work"), "work-title")
        .or_else(|| text_of(r, "movement-title"))
        .or_else(|| children_of(r, "credit").into_iter().map(|c| text_of(Some(c), "credit-words")).find(|t| t.as_ref().is_some_and(|t| t.encode_utf16().count() > 2)).flatten())
        .unwrap_or_default();
    let composer = children_of(child(r, "identification"), "creator").into_iter().find(|c| c.attr("type") == Some("composer")).map(|c| js_trim(&c.text).to_string()).unwrap_or_default();

    let mut names: Vec<(String, String)> = Vec::new();
    for sp in children_of(child(r, "part-list"), "score-part") {
        let id = sp.attr("id").unwrap_or("").to_string();
        let name = text_of(Some(sp), "part-name").unwrap_or_default();
        match names.iter_mut().find(|e| e.0 == id) {
            Some(e) => e.1 = name,
            None => names.push((id, name)),
        }
    }

    let read: Vec<(ReadPart, String, String)> = children_of(r, "part")
        .into_iter()
        .enumerate()
        .map(|(pi, part)| {
            let rp = read_part(part);
            let id = part.attr("id").map_or_else(|| format!("P{}", pi + 1), |s| s.to_string());
            let name = names.iter().find(|e| e.0 == id).map(|e| e.1.clone()).filter(|s| !s.is_empty()).unwrap_or_else(|| format!("Parte {}", pi + 1));
            (rp, id, name)
        })
        .collect();
    let Some(first) = read.first() else {
        return Ok(Score { title, composer, parts: vec![], measures: vec![], meter_corrected: false });
    };

    let mut measures: Vec<ScoreMeasure> = first
        .0
        .measures
        .iter()
        .enumerate()
        .map(|(i, m)| ScoreMeasure { content: read.iter().map(|p| p.0.measures.get(i).map_or(0.0, |x| x.content)).fold(f64::NEG_INFINITY, js_max), ..m.clone() })
        .collect();
    let meter_corrected = fix_meter(&mut measures);
    let mut start = 0.0;
    for m in measures.iter_mut() {
        m.start = start;
        start += m.length;
    }
    let parts = read
        .into_iter()
        .map(|(p, id, name)| {
            let shift = |measure: usize, s: f64| measures.get(measure).map_or(0.0, |m| m.start) + (s - p.measures.get(measure).map_or(0.0, |m| m.start));
            let notes = p.notes.iter().map(|n| ScoreNote { start: shift(n.measure, n.start), ..n.clone() }).collect();
            let marks = p.marks.iter().map(|(k, mi)| ScoreMark { start: shift(*mi, k.start), ..k.clone() }).collect();
            ScorePart { id, name, staves: p.staves, notes, marks: Some(marks) }
        })
        .collect();
    Ok(Score { title, composer, parts, measures, meter_corrected })
}

/// Fija la duración de cada compás (ver musicxml.ts).
fn fix_meter(measures: &mut [ScoreMeasure]) -> bool {
    let round = |x: f64| js_round(x * 8.0) / 8.0;
    let inner: Vec<&ScoreMeasure> = if measures.len() >= 2 { measures[1..measures.len() - 1].iter().filter(|m| m.content > 0.0).collect() } else { vec![] };
    // Map de JS: orden de inserción; las claves se comparan con SameValueZero.
    let mut counts: Vec<(f64, usize)> = Vec::new();
    for m in &inner {
        let k = round(m.content);
        match counts.iter_mut().find(|e| e.0 == k) {
            Some(e) => e.1 += 1,
            None => counts.push((k, 1)),
        }
    }
    counts.sort_by(|a, b| b.1.cmp(&a.1));
    let (common, count) = counts.first().copied().unwrap_or((0.0, 0));
    let count = count as f64;
    let nominal_of = |m: &ScoreMeasure| (m.beats * 4.0) / m.beat_type;
    let disagree = inner.len() >= 4 && count >= inner.len() as f64 * 0.6 && inner.iter().filter(|m| (nominal_of(m) - common).abs() > 1e-6).count() as f64 >= count * 0.8;
    for (i, m) in measures.iter_mut().enumerate() {
        let nominal = nominal_of(m);
        if disagree && m.content <= common + 1e-6 {
            m.length = common;
            let beats = (common * m.beat_type) / 4.0;
            if beats.is_finite() && beats.trunc() == beats {
                m.beats = beats;
            } else {
                m.beats = common * 2.0;
                m.beat_type = 8.0;
            }
        } else if m.content > 0.0 && m.content < nominal - 1e-6 && i == 0 {
            m.length = m.content;
        } else {
            m.length = js_max(m.content, nominal);
        }
    }
    disagree
}

/// `\b(rit|rall|ritard|riten|smorz|morendo|calando)` de JS (límite de palabra ASCII).
fn has_rit_word(w: &str) -> bool {
    let b = w.as_bytes();
    ["rit", "rall", "smorz", "morendo", "calando"].iter().any(|p| {
        w.match_indices(p).any(|(i, _)| i == 0 || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_'))
    })
}

fn read_part(part: &XmlNode) -> ReadPart {
    let mut marks: Vec<(ScoreMark, usize)> = Vec::new();
    let mut divisions = 1.0;
    let mut beats = 4.0;
    let mut beat_type = 4.0;
    let mut fifths = 0.0;
    let mut mode: Option<String> = None;
    let mut staves = 1.0;
    let mut measure_start = 0.0;
    let mut notes = Vec::new();
    let mut measures = Vec::new();

    for (index, m) in children_of(Some(part), "measure").into_iter().enumerate() {
        let mut cursor = 0.0;
        let mut longest = 0.0;
        let mut last_start = 0.0;
        let mut tempo: Option<f64> = None;
        for el in &m.children {
            let e = Some(el);
            match el.name.as_str() {
                "attributes" => {
                    divisions = num(text_of(e, "divisions").as_deref(), divisions);
                    if let Some(time) = child(e, "time") {
                        let b = text_of(Some(time), "beats").map(|s| {
                            let parts: Vec<&str> = s.split('+').collect();
                            if parts.len() == 1 {
                                js_number(parts[0])
                            } else {
                                // reduce con String(Number(a) + Number(b)): la suma sale igual (String(-0) = "0").
                                let v = parts.iter().map(|p| js_number(p)).fold(None, |a: Option<f64>, x| Some(a.map_or(x, |a| a + x))).unwrap();
                                if v == 0.0 {
                                    0.0
                                } else {
                                    v
                                }
                            }
                        });
                        beats = b.filter(|v| v.is_finite()).unwrap_or(beats);
                        beat_type = num(text_of(Some(time), "beat-type").as_deref(), beat_type);
                    }
                    if let Some(key) = child(e, "key") {
                        fifths = num(text_of(Some(key), "fifths").as_deref(), fifths);
                        match text_of(Some(key), "mode").as_deref() {
                            Some("minor") => mode = Some("minor".into()),
                            Some("major") => mode = Some("major".into()),
                            _ => {}
                        }
                    }
                    staves = js_max(staves, num(text_of(e, "staves").as_deref(), 1.0));
                }
                "sound" => {
                    if let Some(t) = el.attr("tempo").filter(|t| !t.is_empty()) {
                        let v = num(Some(t), tempo.unwrap_or(0.0));
                        if truthy(v) {
                            tempo = Some(v);
                        }
                    }
                }
                "direction" => {
                    let sound = child(e, "sound");
                    if let Some(t) = sound.and_then(|s| s.attr("tempo")).filter(|t| !t.is_empty()) {
                        let v = num(Some(t), 0.0);
                        if truthy(v) {
                            tempo = Some(v);
                        }
                    }
                    let at = measure_start + cursor + num(text_of(e, "offset").as_deref(), 0.0) / divisions;
                    let staff = Some(num(text_of(e, "staff").as_deref(), 0.0)).filter(|v| truthy(*v));
                    let mut add = |kind: &str, value: Option<f64>, sudden: Option<bool>| marks.push((ScoreMark { start: at, kind: kind.into(), value, sudden, staff }, index));
                    for dt in children_of(e, "direction-type") {
                        for d in &dt.children {
                            match d.name.as_str() {
                                "dynamics" => {
                                    for lvl in &d.children {
                                        if let Some(v) = dynamic_level(&lvl.name) {
                                            let sudden = matches!(lvl.name.as_str(), "sf" | "sfz" | "sffz" | "fz" | "rf" | "rfz" | "sfp" | "fp");
                                            add("dynamic", Some(v), Some(sudden));
                                        }
                                    }
                                }
                                "wedge" => match d.attr("type") {
                                    Some("crescendo") => add("cresc", None, None),
                                    Some("diminuendo") => add("dim", None, None),
                                    Some("stop") => add("wedge-stop", None, None),
                                    _ => {}
                                },
                                "pedal" => match d.attr("type") {
                                    Some("start") => add("pedal-down", None, None),
                                    Some("stop") => add("pedal-up", None, None),
                                    Some("change") => add("pedal-change", None, None),
                                    _ => {}
                                },
                                "words" => {
                                    let w = d.text.to_lowercase();
                                    if has_rit_word(&w) {
                                        add("rit", None, None);
                                    } else if w.contains("a tempo") || w.contains("tempo i") || w.contains("tempo primo") {
                                        add("a-tempo", None, None);
                                    } else if w.contains("accel") || w.contains("stretto") || w.contains("string") {
                                        add("accel", None, None);
                                    } else if w.contains("cresc") {
                                        add("cresc", None, None);
                                    } else if w.contains("dim") || w.contains("decresc") {
                                        add("dim", None, None);
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    // Algunos programas solo escriben el nivel en <sound dynamics="…"> (100 = f).
                    if let Some(dy) = sound.and_then(|s| s.attr("dynamics")).filter(|t| !t.is_empty()) {
                        if !marks.iter().any(|(k, mi)| k.kind == "dynamic" && k.start == at && *mi == index) {
                            let v = num(Some(dy), 0.0) / 140.0;
                            if v > 0.0 {
                                marks.push((ScoreMark { start: at, kind: "dynamic".into(), value: Some(js_min(1.0, v)), sudden: None, staff }, index));
                            }
                        }
                    }
                    let metronome = child(child(e, "direction-type"), "metronome");
                    let per_minute = text_of(metronome, "per-minute");
                    let unit = text_of(metronome, "beat-unit");
                    if per_minute.as_deref().is_some_and(|s| !s.is_empty()) && tempo.is_none() {
                        let factor = match unit.as_deref() {
                            Some("half") => 2.0,
                            Some("eighth") => 0.5,
                            Some("whole") => 4.0,
                            _ => 1.0,
                        };
                        let dotted = if child(metronome, "beat-unit-dot").is_some() { 1.5 } else { 1.0 };
                        let v = num(per_minute.as_deref(), 0.0) * factor * dotted;
                        tempo = Some(v).filter(|v| truthy(*v));
                    }
                }
                "backup" => cursor -= num(text_of(e, "duration").as_deref(), 0.0) / divisions,
                "forward" => {
                    cursor += num(text_of(e, "duration").as_deref(), 0.0) / divisions;
                    longest = js_max(longest, cursor);
                }
                "note" => {
                    let grace = child(e, "grace").is_some();
                    let is_chord = child(e, "chord").is_some();
                    let duration = if grace { 0.0 } else { num(text_of(e, "duration").as_deref(), 0.0) / divisions };
                    let start = if is_chord { last_start } else { cursor };
                    if !is_chord {
                        last_start = cursor;
                        cursor += duration;
                        longest = js_max(longest, cursor);
                    }
                    let pitch = child(e, "pitch");
                    if pitch.is_none() || child(e, "rest").is_some() {
                        continue;
                    }
                    let step = text_of(pitch, "step").unwrap_or_else(|| "C".into());
                    let midi = (num(text_of(pitch, "octave").as_deref(), 4.0) + 1.0) * 12.0 + step_pc(&step).unwrap_or(0.0) + js_round(num(text_of(pitch, "alter").as_deref(), 0.0));
                    let tie_stop = children_of(e, "tie").iter().any(|t| t.attr("type") == Some("stop"));
                    let notations = children_of(e, "notations");
                    let arts: Vec<&str> = notations.iter().flat_map(|nt| children_of(Some(nt), "articulations")).flat_map(|a| a.children.iter().map(|c| c.name.as_str())).collect();
                    let fermata = notations.iter().any(|nt| child(Some(nt), "fermata").is_some());
                    let has = |k: &str| arts.contains(&k);
                    notes.push(ScoreNote {
                        midi,
                        start: measure_start + start,
                        duration,
                        staff: num(text_of(e, "staff").as_deref(), 1.0),
                        voice: text_of(e, "voice").unwrap_or_else(|| "1".into()),
                        measure: index,
                        tie_stop,
                        grace,
                        staccato: (has("staccato") || has("staccatissimo") || has("spiccato")).then_some(true),
                        accent: (has("accent") || has("strong-accent")).then_some(true),
                        tenuto: has("tenuto").then_some(true),
                        fermata: fermata.then_some(true),
                    });
                }
                _ => {}
            }
        }
        // Un compás incompleto (anacrusa) dura lo que suena; si no, lo que marca el compás.
        let nominal = (beats * 4.0) / beat_type;
        let length = if longest > 0.0 {
            if m.attr("implicit") == Some("yes") {
                longest
            } else {
                js_max(longest, if index == 0 { longest } else { nominal })
            }
        } else {
            nominal
        };
        let label = m.attr("number").map_or_else(|| (index + 1).to_string(), |s| s.to_string());
        measures.push(ScoreMeasure { index, label, start: measure_start, length, beats, beat_type, fifths, mode: mode.clone(), tempo, content: longest });
        measure_start += length;
    }
    ReadPart { notes, measures, staves, marks }
}

/* ---------------- Unión ---------------- */

/// Índices de los hijos con ese nombre.
fn idx_of(node: &XmlNode, name: &str) -> Vec<usize> {
    node.children.iter().enumerate().filter(|(_, c)| c.name == name).map(|(i, _)| i).collect()
}

/// Une varios MusicXML (páginas o movimientos de la misma obra) en uno, con los compases renumerados.
pub fn merge_music_xml(sources: &[String]) -> Result<String, String> {
    if sources.is_empty() {
        return Err("No hay nada que unir.".into());
    }
    let mut docs = sources.iter().map(|s| parse_xml(s)).collect::<Result<Vec<_>, _>>()?;
    let rest = docs.split_off(1);
    let mut base = docs.pop().unwrap();
    let base_parts = idx_of(&base, "part");
    let mut number = base_parts.first().map_or(0, |&i| idx_of(&base.children[i], "measure").len());
    for doc in rest {
        let parts = idx_of(&doc, "part");
        let count = parts.first().map_or(0, |&i| idx_of(&doc.children[i], "measure").len());
        for (i, &pi) in parts.iter().enumerate() {
            let Some(&target) = base_parts.get(i) else { continue };
            for (k, m) in doc.children[pi].children.iter().filter(|c| c.name == "measure").enumerate() {
                let mut m = m.clone();
                m.set_attr("number", (number + k + 1).to_string());
                m.remove_attr("implicit");
                base.children[target].children.push(m);
            }
        }
        number += count;
    }
    Ok(serialize_xml(&base, true))
}

/* ---------------- Reparación de lo leído de un PDF ---------------- */

const LETTERS: [&str; 7] = ["C", "D", "E", "F", "G", "A", "B"];
const SHARP_ORDER: [&str; 7] = ["F", "C", "G", "D", "A", "E", "B"];

/// Alteración que la armadura pone a una nota.
fn key_alter(fifths: f64, step: &str) -> f64 {
    // slice(0, n) trunca n.
    let take = |n: f64| n.trunc().min(7.0) as usize;
    if fifths > 0.0 {
        return if SHARP_ORDER[..take(fifths)].contains(&step) { 1.0 } else { 0.0 };
    }
    if fifths < 0.0 {
        return if SHARP_ORDER.iter().rev().take(take(-fifths)).any(|s| *s == step) { -1.0 } else { 0.0 };
    }
    0.0
}

/// Posición diatónica (en escalones) de la línea central del pentagrama con esa clave.
fn clef_middle(sign: &str, line: f64) -> f64 {
    let (letter, octave) = match sign {
        "G" => (4.0, 4.0),
        "F" => (3.0, 3.0),
        _ => (0.0, 4.0),
    };
    octave * 7.0 + letter + (3.0 - line) * 2.0
}

/// Texto de un nodo que en TS sería `undefined` (al serializarlo, `undefined.trim()` lanza).
const UNDEF: &str = "\u{0}undefined\u{0}";

fn set_child_text(node: &mut XmlNode, name: &str, text: Option<&str>, before: Option<&str>) {
    let existing = node.children.iter().position(|c| c.name == name);
    let Some(text) = text else {
        if let Some(i) = existing {
            node.children.remove(i);
        }
        return;
    };
    if let Some(i) = existing {
        node.children[i].text = text.to_string();
        return;
    }
    let created = XmlNode::new(name, text);
    match before.and_then(|b| node.children.iter().position(|c| c.name == b)) {
        Some(i) => node.children.insert(i, created),
        None => node.children.push(created),
    }
}

fn has_undef(n: &XmlNode) -> bool {
    n.text == UNDEF || n.children.iter().any(has_undef)
}

/// Corrige los errores típicos de una partitura leída de un PDF, página a página (ver musicxml.ts).
pub fn repair_omr_pages(pages: &[String], treble: bool) -> Result<Vec<String>, String> {
    let mut carried: Option<f64> = None;
    let mut out = Vec::new();
    for source in pages {
        let mut root = parse_xml(source)?;
        let mut changed = false;
        for pi in idx_of(&root, "part") {
            let part = &mut root.children[pi];
            let mids = idx_of(part, "measure");
            let attrs_of = |m: &XmlNode| m.children.iter().filter(|c| c.name == "attributes").cloned().collect::<Vec<_>>();
            let staves = mids.iter().flat_map(|&i| attrs_of(&part.children[i])).map(|a| num(text_of(Some(&a), "staves").as_deref(), 1.0)).fold(1.0, js_max);
            let own_key = mids.iter().any(|&i| part.children[i].children.iter().any(|a| a.name == "attributes" && child(Some(a), "key").is_some()));
            let first_key = mids.iter().flat_map(|&i| attrs_of(&part.children[i])).map(|a| text_of(child(Some(&a), "key"), "fifths")).find(|k| k.is_some()).flatten();
            let mut fifths: Option<f64> = carried.or_else(|| first_key.as_deref().map(|k| num(Some(k), 0.0)));
            if let (false, Some(c), Some(&m0)) = (own_key, carried, mids.first()) {
                // Se escribe la armadura heredada en el primer compás.
                let m = &mut part.children[m0];
                let ai = match m.children.iter().position(|c| c.name == "attributes") {
                    Some(i) => i,
                    None => {
                        m.children.insert(0, XmlNode::new("attributes", ""));
                        0
                    }
                };
                let attrs = &mut m.children[ai];
                let mut key = XmlNode::new("key", "");
                key.children.push(XmlNode::new("fifths", &js_num_str(c)));
                let at = attrs.children.iter().position(|c| c.name == "divisions").map_or(0, |i| i + 1);
                attrs.children.insert(at, key);
                changed = true;
            }
            let mut shift = 0.0;
            let mut saw_clef = false;
            for (mk, &mi) in mids.iter().enumerate() {
                let m = &mut part.children[mi];
                for el in m.children.iter_mut() {
                    if el.name == "attributes" {
                        if let Some(k) = text_of(child(Some(el), "key"), "fifths") {
                            fifths = Some(num(Some(&k), 0.0));
                        }
                        if let (Some(ci), true, true) = (el.children.iter().position(|c| c.name == "clef"), treble, staves == 1.0) {
                            let clef = &mut el.children[ci];
                            let sign = text_of(Some(clef), "sign").unwrap_or_else(|| "G".into());
                            let line = num(text_of(Some(clef), "line").as_deref(), 2.0);
                            shift = if sign == "G" || sign == "percussion" || sign == "TAB" { 0.0 } else { clef_middle("G", 2.0) - clef_middle(&sign, line) };
                            if truthy(shift) {
                                set_child_text(clef, "sign", Some("G"), None);
                                set_child_text(clef, "line", Some("2"), None);
                                set_child_text(clef, "clef-octave-change", None, None);
                                changed = true;
                            }
                            // Una clave igual a la que ya regía no es un cambio: quitarla evita claves repetidas.
                            if saw_clef && mk != 0 {
                                el.children.remove(ci);
                            }
                            saw_clef = true;
                        }
                    } else if el.name == "note" {
                        let Some(pi) = el.children.iter().position(|c| c.name == "pitch") else { continue };
                        let has_accidental = child(Some(el), "accidental").is_some();
                        let written = text_of(Some(el), "accidental");
                        let pitch = &mut el.children[pi];
                        let mut step = text_of(Some(pitch), "step").unwrap_or_else(|| "C".into());
                        let octave = num(text_of(Some(pitch), "octave").as_deref(), 4.0);
                        if truthy(shift) {
                            let li = LETTERS.iter().position(|l| *l == step).map_or(-1.0, |i| i as f64);
                            let d = octave * 7.0 + li + shift;
                            let idx = ((d % 7.0) + 7.0) % 7.0;
                            // Un índice no entero da `undefined` en TS (y la serialización acaba lanzando).
                            step = if idx.trunc() == idx { LETTERS[idx as usize].to_string() } else { UNDEF.to_string() };
                            let octave = (d / 7.0).floor();
                            set_child_text(pitch, "step", Some(&step), None);
                            set_child_text(pitch, "octave", Some(&js_num_str(octave)), None);
                            changed = true;
                            // Una alteración escrita se aplica a la nota recolocada (`in` también ve Object.prototype).
                            if let Some(w) = written.as_deref() {
                                let alter: Option<Option<String>> = match w {
                                    "sharp" => Some(Some("1".into())),
                                    "flat" => Some(Some("-1".into())),
                                    "natural" => Some(None),
                                    "double-sharp" => Some(Some("2".into())),
                                    "flat-flat" => Some(Some("-2".into())),
                                    _ => object_proto_text(w).map(Some),
                                };
                                if let Some(a) = alter {
                                    set_child_text(pitch, "alter", a.as_deref(), Some("octave"));
                                }
                            }
                        }
                        // Sin alteración escrita, manda la armadura.
                        if let (false, Some(f), true) = (has_accidental, fifths, truthy(shift) || !own_key) {
                            let alter = key_alter(f, &step);
                            let t = (alter != 0.0).then(|| js_num_str(alter));
                            set_child_text(pitch, "alter", t.as_deref(), Some("octave"));
                            changed = true;
                        }
                    }
                }
            }
            if fifths.is_some() {
                carried = fifths;
            }
        }
        if changed {
            if has_undef(&root) {
                return Err("Cannot read properties of undefined (reading 'trim')".into());
            }
            out.push(serialize_xml(&root, true));
        } else {
            out.push(source.clone());
        }
    }
    Ok(out)
}

/// Prepara un MusicXML para dibujarlo: título si no tiene y, si el compás se leyó mal, el corregido.
pub fn prepare_for_display(source: &str, title: &str, meter: Option<(f64, f64)>) -> Result<String, String> {
    let mut root = parse_xml(source)?;
    let r = Some(&root);
    let empty = |t: Option<String>| t.is_none_or(|t| t.is_empty());
    if empty(text_of(child(r, "work"), "work-title")) && empty(text_of(r, "movement-title")) && !title.is_empty() {
        let mut work = XmlNode::new("work", "");
        work.children.push(XmlNode::new("work-title", title));
        root.children.insert(0, work);
    }
    if let Some((beats, beat_type)) = meter {
        for part in root.children.iter_mut().filter(|c| c.name == "part") {
            for m in part.children.iter_mut().filter(|c| c.name == "measure") {
                for attrs in m.children.iter_mut().filter(|c| c.name == "attributes") {
                    for time in attrs.children.iter_mut().filter(|c| c.name == "time") {
                        if let Some(b) = time.children.iter_mut().find(|c| c.name == "beats") {
                            b.text = js_num_str(beats);
                        }
                        if let Some(bt) = time.children.iter_mut().find(|c| c.name == "beat-type") {
                            bt.text = js_num_str(beat_type);
                        }
                    }
                }
            }
        }
    }
    Ok(serialize_xml(&root, true))
}
