//! Cómo se toca un acorde en cada instrumento (port de InstrumentChord.tsx, PianoChord.tsx y de ChordDiagram /
//! Fretboard de InstrumentPanel.tsx, solo lo que usa Progresiones). Los SVG se escriben como texto, con los mismos
//! elementos y atributos que los de React.
use std::fmt::Write;

use imelody_core::theory::chord::Chord;
use imelody_core::theory::instrument::{chord_highlight, fret_chroma, get_string_instrument, suggest_chord_shape, ChordShape, Highlight, StringInstrument, ToneRole};
use imelody_core::theory::note::{chroma, note_to_string};
use leptos::prelude::*;

/// Instrumentos en los que se puede ver cómo se toca un acorde, en el orden del selector.
pub const INSTRUMENTOS: [(&str, &str); 6] =
    [("guitar", "Guitarra"), ("ukelele", "Ukelele"), ("bass", "Bajo"), ("charango", "Charango"), ("violin", "Violín"), ("piano", "Piano")];

const ROOT_COLOR: &str = "#f472b6";
const OTHER_COLOR: &str = "#a78bfa";

fn color(r: &ToneRole) -> &'static str {
    if r.is_root {
        return ROOT_COLOR;
    }
    match r.degree {
        3 => "#22d3ee",
        5 => "#34d399",
        7 => "#fcd34d",
        _ => OTHER_COLOR,
    }
}

/// Número como lo escribe JS en un atributo (26, 6.000000000000001…).
fn n(x: f64) -> String {
    format!("{x}")
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// El acorde en el instrumento elegido: digitación (guitarra, ukelele, charango, bajo), teclado (piano) o las notas
/// en la primera posición del diapasón (violín, o si no hay digitación cómoda).
pub fn acorde_en(c: &Chord, kind: &str, compacto: bool) -> AnyView {
    if kind == "piano" {
        return piano(c);
    }
    let Some(inst) = get_string_instrument(kind) else { return ().into_any() };
    let h = chord_highlight(c);
    let forma = if inst.fretless == Some(true) { None } else { suggest_chord_shape(&inst, Some(chroma(&c.root)), &c.kind, &h) };
    match forma {
        Some(f) => diagrama(&inst, &f, &h),
        None => diapason(&StringInstrument { frets: if compacto { 5 } else { 7 }, ..inst }, &h),
    }
}

const DIAG_ROWS: i32 = 4;

/// Diagrama de acorde (digitación vertical, estilo cifrado). Etiquetas: nombre de nota.
pub fn diagrama(inst: &StringInstrument, shape: &ChordShape, h: &Highlight) -> AnyView {
    let cuerdas = inst.strings.len() as f64;
    let (col_gap, row_gap, pad_l, pad_r, pad_t, pad_b) = (26.0, 28.0, 42.0, 16.0, 30.0, 22.0);
    let width = pad_l + (cuerdas - 1.0) * col_gap + pad_r;
    let height = pad_t + DIAG_ROWS as f64 * row_gap + pad_b;
    let x_of = |i: f64| pad_l + i * col_gap;
    let open0 = shape.base_fret <= 1;
    let row_of = |f: i32| if open0 { f } else { f - shape.base_fret + 1 };
    let y_of_row = |r: i32| pad_t + (r as f64 - 0.5) * row_gap;

    let fretted: Vec<i32> = shape.frets.iter().filter_map(|f| f.filter(|f| *f > 0)).collect();
    let barre = fretted.iter().copied().min().unwrap_or(0);
    let barre_cols: Vec<usize> = shape.frets.iter().enumerate().filter(|(_, f)| **f == Some(barre)).map(|(i, _)| i).collect();
    let es_cejilla = barre > 0 && barre_cols.len() >= 3;

    let (mut puntos, mut marcas) = (String::new(), String::new());
    for (i, f) in shape.frets.iter().enumerate() {
        let x = x_of(i as f64);
        match f {
            None => {
                let _ = write!(marcas, r##"<text x="{}" y="{}" text-anchor="middle" font-size="13" fill="#9fabb2">✕</text>"##, n(x), n(pad_t - 9.0));
            }
            Some(0) => {
                if open0 {
                    let _ = write!(marcas, r##"<circle cx="{}" cy="{}" r="4.5" fill="none" stroke="#9fabb2" stroke-width="1.4"></circle>"##, n(x), n(pad_t - 13.0));
                }
            }
            Some(f) => {
                let f = *f;
                if es_cejilla && f == barre && i > barre_cols[0] && i < *barre_cols.last().unwrap() {
                    continue;
                }
                let role = h.by_chroma.get(&fret_chroma(&inst.strings[i], f));
                let y = y_of_row(row_of(f));
                let _ = write!(
                    puntos,
                    r#"<g><circle cx="{}" cy="{}" r="9.5" fill="{}" stroke="rgba(0,0,0,0.35)" stroke-width="1"></circle>"#,
                    n(x),
                    n(y),
                    role.map(color).unwrap_or(OTHER_COLOR)
                );
                if let Some(r) = role {
                    let _ = write!(puntos, r##"<text x="{}" y="{}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#0a0c12">{}</text>"##, n(x), n(y + 3.0), esc(&note_to_string(&r.note)));
                }
                puntos.push_str("</g>");
            }
        }
    }

    let mut svg = String::new();
    if open0 {
        let _ = write!(svg, r#"<line x1="{}" x2="{}" y1="{}" y2="{}" stroke="rgba(255,255,255,0.85)" stroke-width="4"></line>"#, n(x_of(0.0)), n(x_of(cuerdas - 1.0)), n(pad_t), n(pad_t));
    } else {
        let _ = write!(svg, r##"<text x="{}" y="{}" text-anchor="end" font-size="12" font-weight="600" fill="#c3ccd2">{}ªt</text>"##, n(pad_l - 13.0), n(y_of_row(1) + 4.0), shape.base_fret);
    }
    for r in 0..=DIAG_ROWS {
        let y = pad_t + r as f64 * row_gap;
        let _ = write!(svg, r#"<line x1="{}" x2="{}" y1="{}" y2="{}" stroke="rgba(255,255,255,0.18)" stroke-width="1.2"></line>"#, n(x_of(0.0)), n(x_of(cuerdas - 1.0)), n(y), n(y));
    }
    for i in 0..inst.strings.len() {
        let x = x_of(i as f64);
        let _ = write!(svg, r#"<line x1="{}" x2="{}" y1="{}" y2="{}" stroke="rgba(255,255,255,0.18)" stroke-width="1.2"></line>"#, n(x), n(x), n(pad_t), n(pad_t + DIAG_ROWS as f64 * row_gap));
    }
    if es_cejilla {
        let (a, b) = (x_of(barre_cols[0] as f64), x_of(*barre_cols.last().unwrap() as f64));
        let _ = write!(svg, r#"<rect x="{}" y="{}" width="{}" height="19" rx="9.5" fill="{ROOT_COLOR}" opacity="0.85"></rect>"#, n(a - 9.5), n(y_of_row(row_of(barre)) - 9.5), n(b - a + 19.0));
    }
    svg.push_str(&marcas);
    svg.push_str(&puntos);

    let tab = shape.frets.iter().map(|f| f.map(|f| f.to_string()).unwrap_or_else(|| "✕".into())).collect::<Vec<_>>().join(" ");
    view! {
        <div class="chord-diagram">
            <svg width=n(width) height=n(height) viewBox=format!("0 0 {} {}", n(width), n(height)) role="img" aria-label="Diagrama de acorde" inner_html=svg></svg>
            <div class="muted" style="font-size: 12px; text-align: center; margin-top: 2px; letter-spacing: 1px">{tab}</div>
        </div>
    }
    .into_any()
}

/// Diapasón con las notas del acorde marcadas (primera posición).
fn diapason(inst: &StringInstrument, h: &Highlight) -> AnyView {
    const PADX_LEFT: f64 = 50.0;
    const PADX_RIGHT: f64 = 16.0;
    const PAD_TOP: f64 = 18.0;
    const PAD_BOTTOM: f64 = 26.0;
    const FRET_W: f64 = 48.0;
    const STRING_GAP: f64 = 27.0;
    const INLAYS: [i32; 5] = [3, 5, 7, 9, 12];
    let cuerdas = inst.strings.len() as f64;
    let n_frets = inst.frets;
    let fretless = inst.fretless == Some(true);
    let board_right = PADX_LEFT + n_frets as f64 * FRET_W;
    let width = board_right + PADX_RIGHT;
    let height = PAD_TOP + (cuerdas - 1.0) * STRING_GAP + PAD_BOTTOM;
    let y_of = |i: usize| PAD_TOP + (cuerdas - 1.0 - i as f64) * STRING_GAP;
    let x_line = |f: i32| PADX_LEFT + f as f64 * FRET_W;
    let x_marker = |f: i32| if f == 0 { PADX_LEFT - 20.0 } else { PADX_LEFT + (f as f64 - 0.5) * FRET_W };
    let inlays: Vec<i32> = INLAYS.iter().copied().filter(|f| *f <= n_frets).collect();

    let mut svg = String::new();
    for f in &inlays {
        let _ = write!(svg, r#"<circle cx="{}" cy="{}" r="{}" fill="rgba(255,255,255,0.07)"></circle>"#, n(x_marker(*f)), n(height / 2.0 - PAD_BOTTOM / 2.0), if *f == 12 { "4.5" } else { "4" });
    }
    for i in 0..inst.strings.len() {
        let _ = write!(svg, r#"<line x1="{}" x2="{}" y1="{}" y2="{}" stroke="rgba(226,224,255,0.45)" stroke-width="{}"></line>"#, n(PADX_LEFT), n(board_right), n(y_of(i)), n(y_of(i)), n(1.0 + i as f64 * 0.25));
    }
    let ultima = inst.strings.len() - 1;
    for f in 0..=n_frets {
        let _ = write!(
            svg,
            r#"<line x1="{}" x2="{}" y1="{}" y2="{}" stroke="{}" stroke-width="{}"{}></line>"#,
            n(x_line(f)),
            n(x_line(f)),
            n(y_of(ultima)),
            n(y_of(0)),
            if f == 0 { "rgba(255,255,255,0.85)" } else { "rgba(255,255,255,0.2)" },
            if f == 0 && !fretless { "5" } else { "1.4" },
            if fretless && f > 0 { r#" stroke-dasharray="3 4""# } else { "" }
        );
    }
    for (i, open) in inst.strings.iter().enumerate() {
        let _ = write!(svg, r##"<text x="12" y="{}" font-size="11.5" font-weight="600" fill="#9fabb2">{}</text>"##, n(y_of(i) + 4.0), esc(&note_to_string(open)));
    }
    for f in &inlays {
        let _ = write!(svg, r##"<text x="{}" y="{}" text-anchor="middle" font-size="11" fill="#9fabb2">{f}</text>"##, n(x_marker(*f)), n(height - 8.0));
    }
    for (s, open) in inst.strings.iter().enumerate() {
        for f in 0..=n_frets {
            let Some(role) = h.by_chroma.get(&fret_chroma(open, f)) else { continue };
            let (x, y) = (x_marker(f), y_of(s));
            let nota = esc(&note_to_string(&role.note));
            let _ = write!(
                svg,
                r##"<g class="fret-dot"><title>{nota} · grado {} · cuerda {} traste {f}</title><circle cx="{}" cy="{}" r="12.5" fill="{}" stroke="rgba(0,0,0,0.35)" stroke-width="{}"></circle><text x="{}" y="{}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#0a0c12">{nota}</text></g>"##,
                esc(&role.label),
                esc(&note_to_string(open)),
                n(x),
                n(y),
                color(role),
                if role.is_root { "2.4" } else { "1" },
                n(x),
                n(y + 3.6)
            );
        }
    }
    view! {
        <div class="inst-board">
            <svg width=n(width) height=n(height) viewBox=format!("0 0 {} {}", n(width), n(height)) role="img" aria-label=format!("Diapasón de {}", inst.label) inner_html=svg></svg>
        </div>
    }
    .into_any()
}

/// Teclado de dos octavas con las notas del acorde: la fundamental en lila, el resto en cian.
fn piano(c: &Chord) -> AnyView {
    const WHITE_PCS: [i32; 7] = [0, 2, 4, 5, 7, 9, 11];
    const BLACK_PCS: [(i32, i32); 5] = [(1, 0), (3, 1), (6, 3), (8, 4), (10, 5)];
    let (w, h) = (20.0, 86.0);
    let octavas = 2;
    let raiz = chroma(&c.root);
    let mut marcadas: Vec<(i32, String, bool)> = Vec::new();
    let mut ultimo = -1;
    for nota in &c.notes {
        let mut s = chroma(nota);
        while s <= ultimo {
            s += 12;
        }
        ultimo = s;
        let m = (s, note_to_string(nota), s % 12 == raiz);
        match marcadas.iter_mut().find(|x| x.0 == s) {
            Some(x) => *x = m,
            None => marcadas.push(m),
        }
    }
    let marca = |s: i32| marcadas.iter().find(|x| x.0 == s);
    let clase = |m: Option<&(i32, String, bool)>| match m {
        Some((_, _, true)) => "root",
        Some(_) => "on",
        None => "",
    };
    let width = WHITE_PCS.len() as f64 * octavas as f64 * w;
    let (mut blancas, mut negras) = (String::new(), String::new());
    for o in 0..octavas {
        for (i, pc) in WHITE_PCS.iter().enumerate() {
            let x = (o as f64 * 7.0 + i as f64) * w;
            let m = marca(o * 12 + pc);
            let _ = write!(blancas, r#"<g><rect x="{}" y="0" width="{}" height="{}" rx="2" class="piano-key white {}"></rect>"#, n(x), n(w), n(h), clase(m));
            if let Some((_, l, _)) = m {
                let _ = write!(blancas, r#"<text x="{}" y="{}" class="piano-label">{}</text>"#, n(x + w / 2.0), n(h - 8.0), esc(l));
            }
            blancas.push_str("</g>");
        }
        for (pc, despues) in BLACK_PCS {
            let x = (o as f64 * 7.0 + despues as f64 + 1.0) * w - w * 0.3;
            let m = marca(o * 12 + pc);
            let _ = write!(negras, r#"<g><rect x="{}" y="0" width="{}" height="{}" rx="2" class="piano-key black {}"></rect>"#, n(x), n(w * 0.6), n(h * 0.6), clase(m));
            if let Some((_, l, _)) = m {
                let _ = write!(negras, r#"<text x="{}" y="{}" class="piano-label small">{}</text>"#, n(x + w * 0.3), n(h * 0.6 - 6.0), esc(l));
            }
            negras.push_str("</g>");
        }
    }
    let etiqueta = format!("Teclas: {}", c.notes.iter().map(note_to_string).collect::<Vec<_>>().join(" "));
    view! {
        <svg class="piano-chord" viewBox=format!("0 0 {} {}", n(width), n(h)) width=n(width) height=n(h) role="img" aria-label=etiqueta inner_html=blancas + &negras></svg>
    }
    .into_any()
}
