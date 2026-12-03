//! Modelo de canción (song/song.ts): metadatos, secciones con acordes, melodías y batería, y el arreglo.
//!
//! Los ids salen de un contador global como en TS (`song_1`, `sec_2`…), que `reseed_ids` sube por encima de
//! los ids de una canción cargada. El orden de los campos de los structs es el de los objetos que crea TS,
//! para que `serialize_song` dé el mismo texto.
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::melody::generator::Melody;
use crate::song::drums::{clone_drum_pattern, DrumPattern};
use crate::theory::chord::Chord;
use crate::theory::key::Key;
use crate::theory::note::js_trim;
use crate::theory::progression::Progression;
use crate::theory::roman::romans_from_progression;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TimeSignature {
    pub numerator: f64,
    pub denominator: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChordSlot {
    pub chord: Chord,
    /// Duración en pulsos.
    pub beats: f64,
}

/// Sección. `kind` es el tipo de TS ('intro' | 'verse' | 'pre-chorus' | 'chorus' | 'bridge' | 'solo' |
/// 'outro' | 'custom'); se guarda como texto porque TS acepta cualquiera (y entonces no hay nombre por defecto).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Section {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub chords: Vec<ChordSlot>,
    pub melodies: Vec<Melody>,
    /// Tonalidad de la sección (puede modular respecto a la canción).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<Key>,
    /// Patrón de batería opcional, que se repite en bucle por la sección.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drums: Option<DrumPattern>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lyrics: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    pub key: Key,
    /// BPM.
    pub tempo: f64,
    pub time_signature: TimeSignature,
    pub sections: Vec<Section>,
    /// Orden de reproducción por id de sección. `None` = hueco (`undefined` en TS, ver `move_in_arrangement`).
    pub arrangement: Vec<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

/// `let idCounter = 0` del módulo de TS (un número de JS: puede quedar fraccionario tras `reseed_ids`).
static ID_COUNTER: Mutex<f64> = Mutex::new(0.0);

fn gen_id(prefix: &str) -> String {
    let mut c = ID_COUNTER.lock().unwrap();
    *c += 1.0;
    format!("{prefix}_{}", js_number_to_string(*c))
}

/// `String(n)` de JavaScript para un número.
pub fn js_number_to_string(x: f64) -> String {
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
    // Notación exponencial de JS: 1e+21, 1.5e-7.
    let s = format!("{x:e}");
    match s.split_once('e') {
        Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
        _ => s,
    }
}

/// `Number(texto)` de JavaScript.
pub fn js_string_to_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    for (pre, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(d) = t.strip_prefix(pre) {
            if d.is_empty() || !d.chars().all(|c| c.is_digit(radix)) {
                return f64::NAN;
            }
            return d.chars().fold(0.0, |acc, c| acc * radix as f64 + c.to_digit(radix).unwrap() as f64);
        }
    }
    // Decimal: [+-] dígitos [. dígitos] [e [+-] dígitos], con al menos un dígito en la mantisa.
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let mut digitos = 0;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
        digitos += 1;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
            digitos += 1;
        }
    }
    if digitos == 0 {
        return f64::NAN;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let ini = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == ini {
            return f64::NAN;
        }
    }
    if i != b.len() {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// Sube el contador de ids por encima de los ids ya presentes en la canción (llamar tras deserializar).
pub fn reseed_ids(song: &Song) {
    let mut c = ID_COUNTER.lock().unwrap();
    for id in std::iter::once(&song.id).chain(song.sections.iter().map(|s| &s.id)) {
        let n = js_string_to_number(id.rsplit('_').next().unwrap_or(""));
        if n.is_finite() && n > *c {
            *c = n;
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongParams {
    pub title: String,
    pub key: Key,
    #[serde(default)]
    pub tempo: Option<f64>,
    #[serde(default)]
    pub time_signature: Option<TimeSignature>,
    #[serde(default)]
    pub artist: Option<String>,
}

/// Crea una canción vacía con valores por defecto sensatos.
pub fn create_song(params: &SongParams) -> Song {
    Song {
        id: gen_id("song"),
        title: params.title.clone(),
        artist: params.artist.clone(),
        key: params.key,
        tempo: params.tempo.unwrap_or(120.0),
        time_signature: params.time_signature.unwrap_or(TimeSignature { numerator: 4.0, denominator: 4.0 }),
        sections: vec![],
        arrangement: vec![],
        created_at: None,
        updated_at: None,
    }
}

/// Crea una sección.
pub fn create_section(kind: &str, name: Option<&str>) -> Section {
    Section {
        id: gen_id("sec"),
        kind: kind.to_string(),
        name: name.map(str::to_string).or_else(|| default_section_name(kind).map(str::to_string)),
        chords: vec![],
        melodies: vec![],
        key: None,
        drums: None,
        lyrics: None,
    }
}

fn default_section_name(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "intro" => "Intro",
        "verse" => "Estrofa",
        "pre-chorus" => "Pre-estribillo",
        "chorus" => "Estribillo",
        "bridge" => "Puente",
        "solo" => "Solo",
        "outro" => "Outro",
        "custom" => "Sección",
        _ => return None,
    })
}

/// Añade una sección a la canción y la incluye al final del arreglo.
pub fn add_section(song: &Song, section: &Section) -> Song {
    let mut s = song.clone();
    s.sections.push(section.clone());
    s.arrangement.push(Some(section.id.clone()));
    s
}

/// Rellena una sección con una progresión de acordes (`beats_each` pulsos cada uno; en TS, 4 por defecto).
pub fn set_section_chords(section: &Section, chords: &[Chord], beats_each: f64) -> Section {
    Section { chords: chords.iter().map(|c| ChordSlot { chord: c.clone(), beats: beats_each }).collect(), ..section.clone() }
}

/// Duración total de una sección en pulsos.
pub fn section_beats(section: &Section) -> f64 {
    section.chords.iter().fold(0.0, |sum, slot| sum + slot.beats)
}

/// `new Map(sections.map(s => [s.id, s])).get(id)`: con ids repetidos gana la última sección.
fn by_id<'a>(song: &'a Song, id: &Option<String>) -> Option<&'a Section> {
    let id = id.as_ref()?;
    song.sections.iter().rev().find(|s| &s.id == id)
}

/// Duración total de la canción (según el arreglo) en pulsos.
pub fn song_beats(song: &Song) -> f64 {
    song.arrangement.iter().fold(0.0, |sum, id| sum + by_id(song, id).map_or(0.0, section_beats))
}

/// Duración aproximada de la canción en segundos, según el tempo.
pub fn song_seconds(song: &Song) -> f64 {
    (song_beats(song) / song.tempo) * 60.0
}

/// Tonalidad efectiva de una sección (la suya propia o la de la canción).
pub fn section_key(song: &Song, section: &Section) -> Key {
    section.key.unwrap_or(song.key)
}

/// Construye una `Progression` a partir de una sección.
pub fn section_progression(song: &Song, section: &Section) -> Progression {
    let k = section_key(song, section);
    let chords: Vec<Chord> = section.chords.iter().map(|s| s.chord.clone()).collect();
    let romans = romans_from_progression(&k, &chords);
    Progression { key: k, chords, romans, template: None }
}

/// Secciones en el orden del arreglo (repeticiones incluidas).
pub fn arranged_sections(song: &Song) -> Vec<Section> {
    song.arrangement.iter().filter_map(|id| by_id(song, id).cloned()).collect()
}

// --- Mutaciones (devuelven una nueva canción) -------------------------------

/// Reemplaza una sección por su versión actualizada (por id).
pub fn update_section(song: &Song, section: &Section) -> Song {
    let mut s = song.clone();
    for x in s.sections.iter_mut().filter(|x| x.id == section.id) {
        *x = section.clone();
    }
    s
}

/// Elimina una sección y todas sus apariciones en el arreglo.
pub fn remove_section(song: &Song, section_id: &str) -> Song {
    let mut s = song.clone();
    s.sections.retain(|x| x.id != section_id);
    s.arrangement.retain(|id| id.as_deref() != Some(section_id));
    s
}

/// Duplica una sección (nuevo id) y la inserta tras la última aparición de la original en el arreglo
/// (al principio si no aparece: `lastIndexOf` = -1).
pub fn duplicate_section(song: &Song, section_id: &str) -> Song {
    let Some(original) = song.sections.iter().find(|s| s.id == section_id) else {
        return song.clone();
    };
    let copy = Section {
        id: gen_id("sec"),
        // `${original.name} (copia)`: sin nombre, JS escribe "undefined".
        name: Some(format!("{} (copia)", original.name.as_deref().unwrap_or("undefined"))),
        drums: original.drums.as_ref().map(clone_drum_pattern),
        ..original.clone()
    };
    let at = song.arrangement.iter().rposition(|id| id.as_deref() == Some(section_id)).map_or(0, |i| i + 1);
    let mut s = song.clone();
    s.arrangement.insert(at, Some(copy.id.clone()));
    s.sections.push(copy);
    s
}

/// Índice de elemento de un array de JS: solo enteros ≥ 0 (otro valor es una propiedad, no un elemento).
fn array_index(x: f64) -> Option<usize> {
    (x >= 0.0 && x.fract() == 0.0 && x < 4294967295.0).then_some(x as usize)
}

/// Mueve una posición del arreglo en una dirección (-1 sube, +1 baja).
///
/// Como en TS solo se comprueba que el destino esté dentro del arreglo: con un `index` fuera de rango
/// el intercambio escribe `undefined` (aquí `None`) en el destino y, si `index` ≥ longitud, alarga el
/// arreglo con huecos.
pub fn move_in_arrangement(song: &Song, index: f64, dir: f64) -> Song {
    let target = index + dir;
    if target < 0.0 || target >= song.arrangement.len() as f64 {
        return song.clone();
    }
    let mut arr = song.arrangement.clone();
    let get = |a: &Vec<Option<String>>, i: f64| array_index(i).and_then(|i| a.get(i).cloned().flatten());
    let (at_target, at_index) = (get(&arr, target), get(&arr, index));
    let mut set = |i: f64, v: Option<String>| {
        if let Some(i) = array_index(i) {
            if i >= arr.len() {
                arr.resize(i + 1, None);
            }
            arr[i] = v;
        }
    };
    set(index, at_target);
    set(target, at_index);
    Song { arrangement: arr, ..song.clone() }
}

/// Quita la entrada del arreglo en la posición dada (no borra la sección).
pub fn remove_from_arrangement(song: &Song, index: f64) -> Song {
    let arrangement = song.arrangement.iter().enumerate().filter(|(i, _)| *i as f64 != index).map(|(_, x)| x.clone()).collect();
    Song { arrangement, ..song.clone() }
}

/// Añade una referencia de sección al final del arreglo (permite repetir).
pub fn append_to_arrangement(song: &Song, section_id: &str) -> Song {
    let mut s = song.clone();
    s.arrangement.push(Some(section_id.to_string()));
    s
}

/// `JSON.stringify(song, null, 2)`.
pub fn serialize_song(song: &Song) -> String {
    let v = serde_json::to_value(song).expect("una canción siempre es JSON");
    let mut out = String::new();
    stringify(&v, 0, &mut out);
    out
}

/// JSON.stringify con sangría de 2: números como en JS (120, no 120.0), NaN/Infinity → null.
fn stringify(v: &Value, nivel: usize, out: &mut String) {
    let sangria = |n: usize| "  ".repeat(n);
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.is_finite() => out.push_str(&js_number_to_string(f)),
            _ => out.push_str("null"),
        },
        Value::String(s) => out.push_str(&serde_json::to_string(s).unwrap()),
        Value::Array(a) if a.is_empty() => out.push_str("[]"),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                out.push_str(if i == 0 { "\n" } else { ",\n" });
                out.push_str(&sangria(nivel + 1));
                stringify(x, nivel + 1, out);
            }
            out.push('\n');
            out.push_str(&sangria(nivel));
            out.push(']');
        }
        Value::Object(o) if o.is_empty() => out.push_str("{}"),
        Value::Object(o) => {
            out.push('{');
            for (i, (k, x)) in o.iter().enumerate() {
                out.push_str(if i == 0 { "\n" } else { ",\n" });
                out.push_str(&sangria(nivel + 1));
                out.push_str(&serde_json::to_string(k).unwrap());
                out.push_str(": ");
                stringify(x, nivel + 1, out);
            }
            out.push('\n');
            out.push_str(&sangria(nivel));
            out.push('}');
        }
    }
}

/// Reconstruye una canción desde JSON y reserva sus ids. `Err` si el texto no es una canción.
pub fn deserialize_song(json: &str) -> Result<Song, String> {
    let song: Song = serde_json::from_str(json).map_err(|e| e.to_string())?;
    reseed_ids(&song);
    Ok(song)
}
