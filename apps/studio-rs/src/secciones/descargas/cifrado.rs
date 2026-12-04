//! Una letra con acordes («cifrado») dibujada (port de apps/studio/src/components/ChordSheetView.tsx). Pública: la usará
//! Explorar al portarse (el .tsx sigue para React).
use imelody_core::songs::chord_sheet::{chord_line_above, ChordSheet, ChordSheetChord, ChordSheetLine};
use leptos::prelude::*;

/// Cada acorde encima de la sílaba donde cambia, en letra monoespaciada para que no se descuadre. `shape_of`
/// transforma cada acorde (transportar, cejilla).
pub fn chord_sheet_view(sheet: &ChordSheet, shape_of: Option<&dyn Fn(&str) -> String>) -> impl IntoView {
    let secciones = sheet
        .sections
        .iter()
        .map(|sec| {
            let lineas = sec
                .lines
                .iter()
                .map(|l| {
                    let line = match shape_of {
                        Some(f) => ChordSheetLine { chords: l.chords.iter().map(|c| ChordSheetChord { symbol: f(&c.symbol), ..c.clone() }).collect(), lyric: l.lyric.clone() },
                        None => l.clone(),
                    };
                    let acordes = (!line.chords.is_empty()).then(|| view! { <pre class="chord-sheet-chords">{chord_line_above(&line)}</pre> });
                    let letra = (!line.lyric.trim().is_empty() || line.chords.is_empty())
                        .then(|| view! { <pre class="chord-sheet-lyric">{if line.lyric.is_empty() { " ".to_string() } else { line.lyric.clone() }}</pre> });
                    view! { <div class="chord-sheet-line">{acordes}{letra}</div> }
                })
                .collect_view();
            let nombre = (!sec.name.is_empty()).then(|| view! { <h4>{sec.name.clone()}</h4> });
            view! { <section class="chord-sheet-section">{nombre}{lineas}</section> }
        })
        .collect_view();
    view! { <div class="chord-sheet">{secciones}</div> }
}
