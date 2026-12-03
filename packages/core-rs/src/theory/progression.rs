//! Progresiones (theory/progression.ts). El catálogo viene de TS tal cual (src/datos/*.json).
use std::collections::HashMap;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use super::chord::Chord;
use super::key::{key_to_string, relative_key, Key, Mode};
use super::roman::{chord_from_roman, chord_function, progression_from_romans, TonalFunction};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ProgressionTemplate {
    pub id: String,
    pub name: String,
    pub romans: Vec<String>,
    pub genres: Vec<String>,
    pub moods: Vec<String>,
    /// "major" | "minor" | "any"
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub songs: Option<Vec<String>>,
}

pub static PROGRESSION_TEMPLATES: LazyLock<Vec<ProgressionTemplate>> =
    LazyLock::new(|| serde_json::from_str(include_str!("../datos/progression_templates.json")).expect("catálogo de progresiones"));

pub static PRACTICE_TEMPLATE: LazyLock<HashMap<String, String>> =
    LazyLock::new(|| serde_json::from_str(include_str!("../datos/practice_template.json")).expect("plantillas de práctica"));

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Progression {
    pub key: Key,
    pub chords: Vec<Chord>,
    pub romans: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<ProgressionTemplate>,
}

pub fn realize_template(k: &Key, t: &ProgressionTemplate) -> Progression {
    Progression { key: *k, chords: progression_from_romans(k, &t.romans), romans: t.romans.clone(), template: Some(t.clone()) }
}

pub fn progression_from(k: &Key, romans: &[String]) -> Progression {
    Progression { key: *k, chords: progression_from_romans(k, romans), romans: romans.to_vec(), template: None }
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct ProgressionFilter {
    #[serde(default)]
    pub mood: Option<String>,
    #[serde(default)]
    pub genre: Option<String>,
}

fn mode_str(m: Mode) -> &'static str {
    if m == Mode::Major {
        "major"
    } else {
        "minor"
    }
}

pub fn suggest_progressions(k: &Key, f: &ProgressionFilter) -> Vec<Progression> {
    let list: Vec<&ProgressionTemplate> = PROGRESSION_TEMPLATES
        .iter()
        .filter(|t| f.mood.as_ref().map_or(true, |m| m.is_empty() || t.moods.contains(m)))
        .filter(|t| f.genre.as_ref().map_or(true, |g| g.is_empty() || t.genres.contains(g)))
        .collect();
    let same = list.iter().filter(|t| t.mode == "any" || t.mode == mode_str(k.mode));
    let other = list.iter().filter(|t| t.mode != "any" && t.mode != mode_str(k.mode));
    let rel = relative_key(k);
    same.map(|t| realize_template(k, t)).chain(other.map(|t| realize_template(&rel, t))).collect()
}

/// Géneros, los más usados primero (empates en orden de aparición, como el sort estable de JS).
pub fn progression_genres() -> Vec<String> {
    let mut count: Vec<(String, usize)> = Vec::new();
    for t in PROGRESSION_TEMPLATES.iter() {
        for g in &t.genres {
            match count.iter_mut().find(|(x, _)| x == g) {
                Some(c) => c.1 += 1,
                None => count.push((g.clone(), 1)),
            }
        }
    }
    count.sort_by(|a, b| b.1.cmp(&a.1));
    count.into_iter().map(|(g, _)| g).collect()
}

pub fn detect_cadence(p: &Progression) -> &'static str {
    let n = p.chords.len();
    if n < 2 {
        return "none";
    }
    let fp = chord_function(&p.key, &p.chords[n - 2]);
    let fl = chord_function(&p.key, &p.chords[n - 1]);
    use TonalFunction::*;
    if fp == Dominant && fl == Tonic {
        "authentic"
    } else if fp == Subdominant && fl == Tonic {
        "plagal"
    } else if fl == Dominant {
        "half"
    } else if fp == Dominant && fl != Tonic {
        "deceptive"
    } else {
        "none"
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct NextChordSuggestion {
    pub chord: Chord,
    pub roman: String,
    pub effect: &'static str,
    pub reason: &'static str,
}

type Rule = (&'static str, &'static str, &'static str);

fn rules(mode: Mode, f: Option<TonalFunction>) -> &'static [Rule] {
    use TonalFunction::*;
    match (mode, f) {
        (Mode::Major, None) => &[("I", "open", "Empieza en la tónica: deja clara la tonalidad desde el primer acorde.")],
        (Mode::Major, Some(Dominant)) => &[
            ("I", "resolve", "La dominante pide volver a la tónica: resuelve y suena a final (cadencia auténtica)."),
            ("vi", "surprise", "Cadencia rota: en lugar de la tónica va al vi, que comparte dos notas con ella. Sorprende y suena más melancólico."),
            ("IV", "open", "Retrocede a la subdominante: alarga la tensión sin cerrar, muy usado en rock."),
        ],
        (Mode::Major, Some(Subdominant)) => &[
            ("V", "tension", "De la subdominante a la dominante: crea la tensión que pide volver a la tónica."),
            ("V7", "tension", "Lo mismo con séptima: más tensión, y la vuelta a la tónica suena más fuerte."),
            ("I", "resolve", "Cadencia plagal (el «amén»): cierra de forma suave, sin pasar por la dominante."),
        ],
        (Mode::Major, Some(Tonic)) => &[
            ("IV", "open", "Sale de la tónica hacia la subdominante: el movimiento más natural para empezar a moverse."),
            ("V", "tension", "Va directo a la dominante: tensión inmediata que querrá volver."),
            ("vi", "open", "El relativo menor: mismas notas casi, pero un color más triste."),
            ("ii", "open", "Subdominante suave: abre el camino ii → V → I, típico del jazz y del pop."),
        ],
        (Mode::Major, Some(Other)) => &[
            ("V", "return", "Tu último acorde está fuera de la tonalidad: la dominante te devuelve a ella."),
            ("I", "return", "Vuelve directo a la tónica para que el oído se ubique otra vez."),
        ],
        (Mode::Minor, None) => &[("i", "open", "Empieza en la tónica menor: deja clara la tonalidad desde el primer acorde.")],
        (Mode::Minor, Some(Dominant)) => &[
            ("i", "resolve", "La dominante pide volver a la tónica: resuelve y suena a final."),
            ("bVI", "surprise", "Cadencia rota: en lugar de la tónica va al bVI. Sorprende y suena épico."),
            ("iv", "open", "Retrocede a la subdominante: alarga la tensión sin cerrar."),
        ],
        (Mode::Minor, Some(Subdominant)) => &[
            ("V", "tension", "De la subdominante a la dominante (mayor, con la sensible): tensión que pide la tónica."),
            ("V7", "tension", "Lo mismo con séptima: más tensión, la vuelta a la tónica suena más fuerte."),
            ("i", "resolve", "Cadencia plagal: cierra de forma suave, sin pasar por la dominante."),
        ],
        (Mode::Minor, Some(Tonic)) => &[
            ("iv", "open", "Sale de la tónica hacia la subdominante menor: oscuro y natural."),
            ("V", "tension", "Va directo a la dominante: tensión inmediata que querrá volver."),
            ("bVI", "open", "Sube al bVI: abre el sonido, típico de baladas y música épica."),
            ("bVII", "open", "Baja al bVII: suena modal y a rock, sin la tensión de la dominante."),
        ],
        (Mode::Minor, Some(Other)) => &[
            ("V", "return", "Tu último acorde está fuera de la tonalidad: la dominante te devuelve a ella."),
            ("i", "return", "Vuelve directo a la tónica para que el oído se ubique otra vez."),
        ],
    }
}

pub fn function_label(f: TonalFunction) -> &'static str {
    match f {
        TonalFunction::Tonic => "tónica (reposo)",
        TonalFunction::Subdominant => "subdominante (se aleja del reposo)",
        TonalFunction::Dominant => "dominante (tensión que pide resolver)",
        TonalFunction::Other => "fuera de la tonalidad",
    }
}

pub fn explain_next_chords(p: &Progression) -> Vec<NextChordSuggestion> {
    let f = p.chords.last().map(|c| chord_function(&p.key, c));
    rules(p.key.mode, f)
        .iter()
        .filter_map(|(roman, effect, reason)| chord_from_roman(&p.key, roman).map(|chord| NextChordSuggestion { chord, roman: roman.to_string(), effect, reason }))
        .collect()
}

pub fn suggest_next_chords(p: &Progression) -> Vec<Chord> {
    explain_next_chords(p).into_iter().map(|s| s.chord).collect()
}

pub fn progression_to_string(p: &Progression) -> String {
    format!("{}: {}", key_to_string(&p.key), p.romans.join(" – "))
}
