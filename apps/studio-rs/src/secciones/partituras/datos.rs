//! Datos y utilidades de «Partituras» (lo que en SheetPanel.tsx está fuera del componente).
use imelody_core::analysis::listen::{profile_of, ListenInstrument};
use imelody_core::theory::note::{from_midi, note_to_string};
use wasm_bindgen::JsCast;

use crate::js;

/// Instrumentos con los que se puede practicar una partitura por el micro.
pub const PRACTICE_INSTRUMENTS: [&str; 7] = ["piano", "violin", "acoustic", "electric", "bass", "ukulele", "charango"];

pub fn listen_de(id: &str) -> ListenInstrument {
    match id {
        "piano" => ListenInstrument::Piano,
        "violin" => ListenInstrument::Violin,
        "acoustic" => ListenInstrument::Acoustic,
        "electric" => ListenInstrument::Electric,
        "bass" => ListenInstrument::Bass,
        "ukulele" => ListenInstrument::Ukulele,
        "charango" => ListenInstrument::Charango,
        _ => ListenInstrument::Unknown,
    }
}

/// «Con guitarra acústica», «Con piano»…
pub fn etiqueta_practica(id: &str) -> String {
    format!("Con {}", profile_of(Some(listen_de(id))).label.to_lowercase())
}

struct Cuerdas {
    names: &'static [&'static str],
    open: &'static [i32],
    frets: i32,
    fretless: bool,
}

const GUITARRA: Cuerdas = Cuerdas { names: &["6.ª (Mi)", "5.ª (La)", "4.ª (Re)", "3.ª (Sol)", "2.ª (Si)", "1.ª (Mi)"], open: &[40, 45, 50, 55, 59, 64], frets: 12, fretless: false };

/// Cuerdas al aire (MIDI) de cada instrumento de cuerda, de grave a aguda.
fn cuerdas(instrument: &str) -> Option<Cuerdas> {
    Some(match instrument {
        "violin" => Cuerdas { names: &["Sol", "Re", "La", "Mi"], open: &[55, 62, 69, 76], frets: 7, fretless: true },
        "electric" | "acoustic" => GUITARRA,
        "bass" => Cuerdas { names: &["4.ª (Mi)", "3.ª (La)", "2.ª (Re)", "1.ª (Sol)"], open: &[28, 33, 38, 43], frets: 12, fretless: false },
        "ukulele" => Cuerdas { names: &["4.ª (Sol)", "3.ª (Do)", "2.ª (Mi)", "1.ª (La)"], open: &[67, 60, 64, 69], frets: 12, fretless: false },
        "charango" => Cuerdas { names: &["5.ª (Sol)", "4.ª (Do)", "3.ª (Mi)", "2.ª (La)", "1.ª (Mi)"], open: &[67, 72, 76, 69, 76], frets: 10, fretless: false },
        _ => return None,
    })
}

/// Dónde tocar una nota: la cuerda que la da en la posición más baja.
pub fn where_to_play(midi: f64, instrument: &str) -> String {
    let Some(s) = cuerdas(instrument) else { return String::new() };
    let mut best: Option<(usize, f64)> = None;
    for (i, open) in s.open.iter().enumerate() {
        let fret = midi - *open as f64;
        if fret < 0.0 || fret > if s.fretless { 12.0 } else { s.frets as f64 } {
            continue;
        }
        if best.is_none_or(|(bs, bf)| fret < bf || (fret == bf && i > bs)) {
            best = Some((i, fret));
        }
    }
    let Some((string, fret)) = best else { return "fuera del registro".into() };
    let nombre = s.names[string];
    if fret == 0.0 {
        return format!("cuerda {nombre} al aire");
    }
    if s.fretless {
        let finger = if fret <= 2.0 {
            Some(1)
        } else if fret <= 4.0 {
            Some(2)
        } else if fret == 5.0 {
            Some(3)
        } else if fret <= 7.0 {
            Some(4)
        } else {
            None
        };
        return match finger {
            Some(f) => format!("cuerda {nombre}, dedo {f}"),
            None => format!("cuerda {nombre}, {} semitonos (sube de posición)", num(fret)),
        };
    }
    format!("cuerda {nombre}, traste {}", num(fret))
}

/// Un número como lo escribe JS en un texto (`${n}`).
pub fn num(x: f64) -> String {
    if x.fract() == 0.0 && x.abs() < 1e15 {
        format!("{}", x as i64)
    } else {
        format!("{x}")
    }
}

pub fn note_name(m: f64) -> String {
    note_to_string(&from_midi(m as i32, false))
}

fn regex(patron: &str, flags: &str) -> js_sys::RegExp {
    js_sys::RegExp::new(patron, flags)
}

/// Instrumentos de un solo pentagrama en clave de sol: una clave de fa leída ahí es un error.
pub fn treble_hint(texto: &str) -> bool {
    regex(r"viol[ií]n(?!ch)|vln|flaut|flute|ukel|ukul|charango|oboe|clarinet|sax|trompet|trumpet|soprano", "i").test(texto)
}

/// `instrumentInfo(id).match.test(texto)` (las expresiones de MY_INSTRUMENTS, de JS).
pub fn coincide_instrumento(id: &str, texto: &str) -> bool {
    let lista = js::get(&js::islas(), "myInstruments");
    let Ok(lista) = lista.dyn_into::<js_sys::Array>() else { return false };
    lista
        .iter()
        .find(|i| js::get(i, "id").as_string().as_deref() == Some(id))
        .and_then(|i| js::get(&i, "match").dyn_into::<js_sys::RegExp>().ok())
        .is_some_and(|r| r.test(texto))
}

pub fn status_text(s: &str) -> &'static str {
    match s {
        "pending" => "En cola",
        "converting" => "Leyendo…",
        "ready" => "Lista",
        "failed" => "No se pudo leer",
        _ => "",
    }
}

/// «Bach - Minueto en Sol (piano)» → (título, compositor, etiqueta).
pub fn split_title(t: &str) -> (String, String, String) {
    let m = regex(r"^(.*?)\s*\(([^()]+)\)\s*$", "").exec(t);
    let (base, tag) = match &m {
        Some(m) => (m.get(1).as_string().unwrap_or_default(), m.get(2).as_string().unwrap_or_default()),
        None => (t.to_string(), String::new()),
    };
    // indexOf y slice de JS cuentan en UTF-16; con " - " (ASCII) la posición en bytes da el mismo corte.
    match base.find(" - ") {
        Some(d) if d > 0 => (base[d + 3..].to_string(), base[..d].to_string(), tag),
        _ => (base, String::new(), tag),
    }
}

/// Vistas de una obra abierta.
pub const VIEWS: [(&str, &str); 5] = [("sheet", "Partitura"), ("piano", "Piano"), ("tab", "Tablatura"), ("chords", "Acordes"), ("info", "Detalles")];

pub fn view_label(id: &str) -> &'static str {
    VIEWS.iter().find(|v| v.0 == id).map(|v| v.1).unwrap_or("")
}

/// Con qué vista se abre una obra según tu instrumento.
pub fn default_view(inst: &str) -> &'static str {
    match inst {
        "piano" => "piano",
        "guitar" | "bass" | "ukulele" => "tab",
        _ => "sheet",
    }
}

/// Perfil de escucha para practicar con el micro según tu instrumento.
pub fn listen_of(inst: &str) -> &'static str {
    match inst {
        "guitar" => "acoustic",
        "bass" => "bass",
        "ukulele" => "ukulele",
        "violin" | "voice" => "violin",
        _ => "piano",
    }
}

pub fn tuning_of(inst: &str) -> &'static str {
    match inst {
        "bass" => "bass",
        "ukulele" => "ukulele",
        "violin" => "violin",
        _ => "guitar",
    }
}

/// Solo las vistas de tu instrumento, la suya primero.
pub fn views_of(inst: &str) -> &'static [&'static str] {
    match inst {
        "guitar" | "bass" | "ukulele" => &["tab", "sheet", "chords", "info"],
        "violin" => &["sheet", "tab", "info"],
        "voice" => &["sheet", "info"],
        _ => &["piano", "sheet", "chords", "info"],
    }
}

/// `m:ss`.
pub fn fmt(s: f64) -> String {
    format!("{}:{:02}", (s / 60.0).floor() as i64, (s % 60.0).floor() as i64)
}
