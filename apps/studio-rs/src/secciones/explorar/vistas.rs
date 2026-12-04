//! Versiones propias de Explorar de TabView.tsx y ChordSheetView.tsx (las de «Tablaturas» y «Descargar» se portan
//! aparte): mismo HTML y mismas clases. El SVG de la tablatura se escribe como texto, como el de los diagramas.
use std::fmt::Write;

use imelody_core::songs::chord_sheet::{chord_line_above, ChordSheet, ChordSheetLine};
use imelody_core::tab::tab::{TabColumn, Tuning};
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::JsCast;

const MEASURE_W: f64 = 230.0;
const STRING_GAP: f64 = 15.0;
const PAD_LEFT: f64 = 30.0;
const PAD_TOP: f64 = 18.0;
const MEASURES_PER_ROW: usize = 4;

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// El SVG de la tablatura (contenido y alto). `current` resalta lo que toca ahora.
fn tab_svg(columns: &[TabColumn], tuning: &Tuning, beats: f64, current: i64, clicable: bool) -> (String, f64, f64) {
    let n = tuning.strings.len();
    let nf = n as f64;
    let measures = columns.last().map(|c| (c.event.start / beats + 1e-6).floor() as usize + 1).unwrap_or(0);
    let rows = 1.max(measures.div_ceil(MEASURES_PER_ROW));
    let row_height = PAD_TOP + (nf - 1.0) * STRING_GAP + 26.0;
    let width = PAD_LEFT + MEASURES_PER_ROW as f64 * MEASURE_W + 4.0;
    let mut s = String::new();
    for r in 0..rows {
        let y0 = r as f64 * row_height + PAD_TOP;
        let in_row = MEASURES_PER_ROW.min(measures.saturating_sub(r * MEASURES_PER_ROW));
        let right = PAD_LEFT + in_row as f64 * MEASURE_W;
        s.push_str("<g>");
        for si in 0..n {
            let y = y0 + (nf - 1.0 - si as f64) * STRING_GAP;
            let name = tuning.names.get(si).map(String::as_str).unwrap_or("");
            let _ = write!(
                s,
                r#"<g><text x="4" y="{}" class="tab-string-name">{}</text><line x1="{PAD_LEFT}" x2="{right}" y1="{y}" y2="{y}" class="tab-line"></line></g>"#,
                y + 4.0,
                esc(name)
            );
        }
        for k in 0..=in_row {
            let x = PAD_LEFT + k as f64 * MEASURE_W;
            let _ = write!(s, r#"<line x1="{x}" x2="{x}" y1="{y0}" y2="{}" class="tab-bar"></line>"#, y0 + (nf - 1.0) * STRING_GAP);
        }
        for k in 0..in_row {
            let _ = write!(s, r#"<text x="{}" y="{}" class="tab-measure">{}</text>"#, PAD_LEFT + k as f64 * MEASURE_W + 3.0, y0 - 6.0, r * MEASURES_PER_ROW + k + 1);
        }
        s.push_str("</g>");
    }
    for (i, c) in columns.iter().enumerate() {
        let measure = (c.event.start / beats + 1e-6).floor() as usize;
        let row = measure / MEASURES_PER_ROW;
        let in_row = measure % MEASURES_PER_ROW;
        let frac = (c.event.start - measure as f64 * beats) / beats;
        let x = PAD_LEFT + in_row as f64 * MEASURE_W + 12.0 + frac * (MEASURE_W - 22.0);
        let y0 = row as f64 * row_height + PAD_TOP;
        let active = i as i64 == current;
        let _ = write!(
            s,
            r#"<g class="tab-col {} {}"{}>"#,
            if active { "active" } else { "" },
            if (i as i64) < current { "done" } else { "" },
            if clicable { r#" style="cursor: pointer;""# } else { "" }
        );
        if active {
            let _ = write!(s, r#"<rect x="{}" y="{}" width="18" height="{}" rx="3" class="tab-cursor"></rect>"#, x - 9.0, y0 - 8.0, (nf - 1.0) * STRING_GAP + 16.0);
        }
        for p in &c.positions {
            let y = y0 + (nf - 1.0 - p.string) * STRING_GAP;
            let t = format!("{}", p.fret);
            let largo = t.chars().count() > 1;
            let _ = write!(
                s,
                r#"<g><rect x="{}" y="{}" width="{}" height="12" class="tab-fret-bg"></rect><text x="{x}" y="{}" class="tab-fret">{t}</text></g>"#,
                x - if largo { 7.0 } else { 5.0 },
                y - 6.0,
                if largo { 14 } else { 10 },
                y + 4.0
            );
        }
        if !c.missing.is_empty() {
            let _ = write!(s, r#"<text x="{x}" y="{}" class="tab-missing">✕</text>"#, y0 + (nf - 1.0) * STRING_GAP + 16.0);
        }
        s.push_str("</g>");
    }
    (s, width, rows as f64 * row_height)
}

/// Tablatura dibujada: una línea por cuerda (la aguda arriba), compases numerados y el número de traste en su sitio
/// dentro del compás. `current` resalta lo que toca ahora; `on_select` recibe la columna pulsada.
#[component]
pub fn TabView(
    #[prop(into)] columns: Signal<Vec<TabColumn>>,
    #[prop(into)] tuning: Signal<Tuning>,
    #[prop(into)] beats: Signal<f64>,
    #[prop(into)] current: Signal<i64>,
    on_select: impl Fn(usize) + 'static,
) -> impl IntoView {
    let svg_ref = NodeRef::<html::Div>::new();
    let on_select = StoredValue::new_local(on_select);
    // Lo que suena (o se practica) se mantiene a la vista.
    Effect::new(move |_| {
        if current.get() < 0 {
            return;
        }
        let Some(el) = svg_ref.get() else { return };
        if let Ok(Some(c)) = el.query_selector(".tab-cursor") {
            let o = crate::js::obj(&[("block", "nearest".into()), ("inline", "nearest".into()), ("behavior", "smooth".into())]);
            let _ = crate::js::call(&c, "scrollIntoView", &[o]);
        }
    });
    let pulsar = move |ev: web_sys::MouseEvent| {
        let Some(t) = ev.target().and_then(|t| t.dyn_into::<web_sys::Element>().ok()) else { return };
        let Ok(Some(g)) = t.closest(".tab-col") else { return };
        let Some(svg) = g.parent_element() else { return };
        let cols = svg.children();
        let mut i = 0;
        for k in 0..cols.length() {
            let Some(c) = cols.item(k) else { continue };
            if c.class_list().contains("tab-col") {
                if c == g {
                    on_select.with_value(|f| f(i));
                    return;
                }
                i += 1;
            }
        }
    };
    move || {
        let cols = columns.get();
        let t = tuning.get();
        if cols.is_empty() {
            return view! { <p class="muted">"No hay notas para la tablatura."</p> }.into_any();
        }
        let missing: usize = cols.iter().map(|c| c.missing.len()).sum();
        let (svg, w, h) = tab_svg(&cols, &t, beats.get(), current.get(), true);
        view! {
            <div class="tab-view" node_ref=svg_ref>
                {(missing > 0).then(|| view! {
                    <p class="muted" style="font-size: 12px; margin: 0px 0px 4px; color: var(--warn);">
                        {format!("{missing} nota{} no caben con esta afinación y cejilla (salen como ✕): transporta o cambia de instrumento.", if missing > 1 { "s" } else { "" })}
                    </p>
                })}
                <svg width=w.to_string() height=h.to_string() role="img" aria-label=format!("Tablatura de {}", t.label) inner_html=svg on:click=pulsar></svg>
            </div>
        }
        .into_any()
    }
}

/// Una letra con acordes («cifrado»): cada acorde encima de la sílaba donde cambia. `shape_of` transforma cada acorde.
#[component]
pub fn ChordSheetView(sheet: ChordSheet, #[prop(into)] semis: Signal<i32>) -> impl IntoView {
    let secciones = move || {
        let semis = semis.get();
        sheet
            .sections
            .iter()
            .map(|sec| {
                let lineas = sec
                    .lines
                    .iter()
                    .map(|l| {
                        let line = if semis != 0 {
                            let mut l: ChordSheetLine = l.clone();
                            for c in &mut l.chords {
                                c.symbol = imelody_core::songs::structure::transpose_symbol(&c.symbol, semis as f64);
                            }
                            l
                        } else {
                            l.clone()
                        };
                        let acordes = (!line.chords.is_empty()).then(|| view! { <pre class="chord-sheet-chords">{chord_line_above(&line)}</pre> });
                        let letra = (!line.lyric.trim().is_empty() || line.chords.is_empty())
                            .then(|| view! { <pre class="chord-sheet-lyric">{if line.lyric.is_empty() { " ".to_string() } else { line.lyric.clone() }}</pre> });
                        view! { <div class="chord-sheet-line">{acordes}{letra}</div> }
                    })
                    .collect_view();
                let nombre = sec.name.clone();
                view! {
                    <section class="chord-sheet-section">
                        {(!nombre.is_empty()).then(|| view! { <h4>{nombre}</h4> })}
                        {lineas}
                    </section>
                }
            })
            .collect_view()
    };
    view! { <div class="chord-sheet">{secciones}</div> }
}
