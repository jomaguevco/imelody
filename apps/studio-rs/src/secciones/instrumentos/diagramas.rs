//! Diapasón, diagrama de acorde y teclado de «Instrumentos» (Fretboard, ChordDiagram y PianoBoard de InstrumentPanel.tsx).
//! El .tsx sigue exportando Fretboard/ChordDiagram para las secciones que aún son React.
use imelody_core::theory::instrument::{fret_chroma, fret_pitch, ChordShape, Highlight, StringInstrument, ToneRole};
use imelody_core::theory::note::{from_midi, note_to_string, Pitch};
use leptos::prelude::*;

use crate::servicios::reproductor;

/* Color por función de la nota dentro del acorde/escala.
 * Fundamental = rosa · 3ª = cian · 5ª = verde · 7ª = oro · resto = violeta. */
pub const ROOT_COLOR: &str = "#f472b6";
pub const OTHER_COLOR: &str = "#a78bfa";

pub fn role_color(r: &ToneRole) -> &'static str {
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

pub const LEGEND: [(&str, &str); 5] =
    [(ROOT_COLOR, "Fundamental"), ("#22d3ee", "3ª"), ("#34d399", "5ª"), ("#fcd34d", "7ª"), (OTHER_COLOR, "Tensión / otra")];

/// Lo que se escribe en cada posición: el nombre de la nota o el grado.
pub fn etiqueta(r: &ToneRole, grados: bool) -> String {
    if grados {
        r.label.clone()
    } else {
        note_to_string(&r.note)
    }
}

pub fn tocar(p: Pitch) {
    reproductor::notas(&[p], 0.7);
}

/* ---------------- Diapasón (mapa de notas) ---------------- */
const PADX_LEFT: f64 = 50.0;
const PADX_RIGHT: f64 = 16.0;
const PAD_TOP: f64 = 18.0;
const PAD_BOTTOM: f64 = 26.0;
const FRET_W: f64 = 48.0;
const STRING_GAP: f64 = 27.0;
const INLAYS: [i32; 5] = [3, 5, 7, 9, 12];

pub fn diapason(inst: &StringInstrument, h: &Highlight, grados: bool) -> impl IntoView {
    let n = inst.strings.len() as f64;
    let n_frets = inst.frets;
    let fretless = inst.fretless == Some(true);
    let board_left = PADX_LEFT;
    let board_right = board_left + n_frets as f64 * FRET_W;
    let width = board_right + PADX_RIGHT;
    let height = PAD_TOP + (n - 1.0) * STRING_GAP + PAD_BOTTOM;
    // Cuerda i (0 = grave) se dibuja abajo; la aguda arriba.
    let y_of = move |i: f64| PAD_TOP + (n - 1.0 - i) * STRING_GAP;
    let x_fret_line = move |f: i32| board_left + f as f64 * FRET_W;
    let x_marker = move |f: i32| if f == 0 { board_left - 20.0 } else { board_left + (f as f64 - 0.5) * FRET_W };
    let inlays: Vec<i32> = INLAYS.iter().copied().filter(|f| *f <= n_frets).collect();

    let mut marcas = Vec::new();
    for (s, open) in inst.strings.iter().enumerate() {
        for f in 0..=n_frets {
            let Some(role) = h.by_chroma.get(&fret_chroma(open, f)) else { continue };
            let (x, y) = (x_marker(f), y_of(s as f64));
            let pit = fret_pitch(open, f, role.note.accidental < 0);
            let titulo = format!("{} · grado {} · cuerda {} traste {}", note_to_string(&role.note), role.label, note_to_string(open), f);
            marcas.push(view! {
                <g class="fret-dot" on:click=move |_| tocar(pit)>
                    <title>{titulo}</title>
                    <circle cx=x.to_string() cy=y.to_string() r="12.5" fill=role_color(role) stroke="rgba(0,0,0,0.35)" stroke-width=if role.is_root { "2.4" } else { "1" } />
                    <text x=x.to_string() y=(y + 3.6).to_string() text-anchor="middle" font-size="10.5" font-weight="700" fill="#0a0c12">
                        {etiqueta(role, grados)}
                    </text>
                </g>
            });
        }
    }

    view! {
        <div class="inst-board">
            <svg width=width.to_string() height=height.to_string() viewBox=format!("0 0 {width} {height}") role="img" aria-label=format!("Diapasón de {}", inst.label)>
                {inlays.iter().map(|&f| view! {
                    <circle cx=x_marker(f).to_string() cy=(height / 2.0 - PAD_BOTTOM / 2.0).to_string() r=if f == 12 { "4.5" } else { "4" } fill="rgba(255,255,255,0.07)" />
                }).collect_view()}
                {(0..inst.strings.len()).map(|i| view! {
                    <line x1=board_left.to_string() x2=board_right.to_string() y1=y_of(i as f64).to_string() y2=y_of(i as f64).to_string()
                        stroke="rgba(226,224,255,0.45)" stroke-width=(1.0 + i as f64 * 0.25).to_string() />
                }).collect_view()}
                {(0..=n_frets).map(|f| view! {
                    <line x1=x_fret_line(f).to_string() x2=x_fret_line(f).to_string() y1=y_of(n - 1.0).to_string() y2=y_of(0.0).to_string()
                        stroke=if f == 0 { "rgba(255,255,255,0.85)" } else { "rgba(255,255,255,0.2)" }
                        stroke-width=if f == 0 && !fretless { "5" } else { "1.4" }
                        stroke-dasharray=(fretless && f > 0).then_some("3 4") />
                }).collect_view()}
                {inst.strings.iter().enumerate().map(|(i, open)| view! {
                    <text x="12" y=(y_of(i as f64) + 4.0).to_string() font-size="11.5" font-weight="600" fill="#9fabb2">{note_to_string(open)}</text>
                }).collect_view()}
                {inlays.iter().map(|&f| view! {
                    <text x=x_marker(f).to_string() y=(height - 8.0).to_string() text-anchor="middle" font-size="11" fill="#9fabb2">{f}</text>
                }).collect_view()}
                {marcas}
            </svg>
        </div>
    }
}

/* ---------------- Diagrama de acorde (digitación vertical) ---------------- */
const DIAG_ROWS: i32 = 4;

pub fn diagrama_acorde(inst: &StringInstrument, shape: &ChordShape, h: &Highlight, grados: bool) -> impl IntoView {
    let n = inst.strings.len();
    let (col_gap, row_gap) = (26.0, 28.0);
    // A la izquierda cabe la etiqueta del traste base («10ªt») sin cortarse.
    let (pad_l, pad_r, pad_t, pad_b) = (42.0, 16.0, 30.0, 22.0);
    let width = pad_l + (n as f64 - 1.0) * col_gap + pad_r;
    let height = pad_t + DIAG_ROWS as f64 * row_gap + pad_b;
    let x_of = move |i: usize| pad_l + i as f64 * col_gap;
    let base = shape.base_fret;
    let open0 = base <= 1; // ¿el diagrama arranca en la cejuela?
    let row_of = move |fret: i32| if open0 { fret } else { fret - base + 1 };
    let y_of_row = move |row: i32| pad_t + (row as f64 - 0.5) * row_gap;

    // Cejilla: el traste pisado más bajo repetido en ≥3 cuerdas.
    let barre_fret = shape.frets.iter().flatten().copied().filter(|f| *f > 0).min().unwrap_or(0);
    let barre_cols: Vec<usize> = shape.frets.iter().enumerate().filter(|(_, f)| **f == Some(barre_fret)).map(|(i, _)| i).collect();
    let is_barre = barre_fret > 0 && barre_cols.len() >= 3;
    let (primera, ultima) = (barre_cols.first().copied().unwrap_or(0), barre_cols.last().copied().unwrap_or(0));

    let mut marcas = Vec::new();
    let mut puntos = Vec::new();
    for (i, f) in shape.frets.iter().enumerate() {
        let x = x_of(i);
        let Some(f) = *f else {
            marcas.push(view! { <text x=x.to_string() y=(pad_t - 9.0).to_string() text-anchor="middle" font-size="13" fill="#9fabb2">"✕"</text> }.into_any());
            continue;
        };
        if f == 0 {
            // Cuerda al aire: solo tiene sentido cuando el diagrama parte de la cejuela.
            if open0 {
                marcas.push(view! { <circle cx=x.to_string() cy=(pad_t - 13.0).to_string() r="4.5" fill="none" stroke="#9fabb2" stroke-width="1.4" /> }.into_any());
            }
            continue;
        }
        // Las cuerdas tapadas por la cejilla se dibujan en la barra, no como punto suelto.
        if is_barre && f == barre_fret && i > primera && i < ultima {
            continue;
        }
        let role = h.by_chroma.get(&fret_chroma(&inst.strings[i], f));
        let y = y_of_row(row_of(f));
        let texto = role.map(|r| etiqueta(r, grados)).unwrap_or_default();
        let fill = role.map(role_color).unwrap_or(OTHER_COLOR);
        puntos.push(view! {
            <g>
                <circle cx=x.to_string() cy=y.to_string() r="9.5" fill=fill stroke="rgba(0,0,0,0.35)" stroke-width="1" />
                {(!texto.is_empty()).then(|| view! {
                    <text x=x.to_string() y=(y + 3.0).to_string() text-anchor="middle" font-size=if grados { "9" } else { "8.5" } font-weight="700" fill="#0a0c12">{texto}</text>
                })}
            </g>
        });
    }

    // Texto compacto de la digitación: "✕ 3 2 0 1 0"
    let tab = shape.frets.iter().map(|f| f.map_or("✕".to_string(), |f| f.to_string())).collect::<Vec<_>>().join(" ");

    view! {
        <div class="chord-diagram">
            <svg width=width.to_string() height=height.to_string() viewBox=format!("0 0 {width} {height}") role="img" aria-label="Diagrama de acorde">
                {if open0 {
                    view! { <line x1=x_of(0).to_string() x2=x_of(n - 1).to_string() y1=pad_t.to_string() y2=pad_t.to_string() stroke="rgba(255,255,255,0.85)" stroke-width="4" /> }.into_any()
                } else {
                    view! { <text x=(pad_l - 13.0).to_string() y=(y_of_row(1) + 4.0).to_string() text-anchor="end" font-size="12" font-weight="600" fill="#c3ccd2">{base}"ªt"</text> }.into_any()
                }}
                {(0..=DIAG_ROWS).map(|r| {
                    let y = (pad_t + r as f64 * row_gap).to_string();
                    view! { <line x1=x_of(0).to_string() x2=x_of(n - 1).to_string() y1=y.clone() y2=y stroke="rgba(255,255,255,0.18)" stroke-width="1.2" /> }
                }).collect_view()}
                {(0..n).map(|i| view! {
                    <line x1=x_of(i).to_string() x2=x_of(i).to_string() y1=pad_t.to_string() y2=(pad_t + DIAG_ROWS as f64 * row_gap).to_string() stroke="rgba(255,255,255,0.18)" stroke-width="1.2" />
                }).collect_view()}
                {is_barre.then(|| view! {
                    <rect x=(x_of(primera) - 9.5).to_string() y=(y_of_row(row_of(barre_fret)) - 9.5).to_string()
                        width=(x_of(ultima) - x_of(primera) + 19.0).to_string() height="19" rx="9.5" fill=ROOT_COLOR opacity="0.85" />
                })}
                {marcas}
                {puntos}
            </svg>
            <div class="muted" style="font-size: 12px; text-align: center; margin-top: 2px; letter-spacing: 1px;">{tab}</div>
        </div>
    }
}

/* ---------------- Teclado de piano (dos octavas, C3–C5) ---------------- */
const PIANO_LO: i32 = 48;
const PIANO_HI: i32 = 72;

pub fn teclado(h: &Highlight, grados: bool) -> impl IntoView {
    view! {
        <div class="kbd inst-piano">
            {(PIANO_LO..=PIANO_HI).map(|m| {
                let pc = m.rem_euclid(12);
                let role = h.by_chroma.get(&pc).cloned();
                let black = matches!(pc, 1 | 3 | 6 | 8 | 10);
                // Ortografía del piano: usa la del acorde/escala si la nota pertenece.
                let pitch = role.as_ref().map_or_else(|| from_midi(m, false), |r| r.note.with_octave(m.div_euclid(12) - 1));
                let color = role.as_ref().map(role_color);
                let estilo = color.map(|c| if black {
                    format!("background: linear-gradient(180deg, {c}, {c}); box-shadow: 0 0 10px {c};")
                } else {
                    format!("background: linear-gradient(180deg, #fff, {c});")
                });
                let titulo = match &role {
                    Some(r) => format!("{} · grado {}", note_to_string(&pitch), r.label),
                    None => note_to_string(&pitch),
                };
                let estilo_span = black.then(|| format!("display: {}; color: rgb(10, 12, 18); font-size: 9px; font-weight: 800;", if role.is_some() { "block" } else { "none" }));
                let texto = match &role {
                    Some(r) => etiqueta(r, grados),
                    None if pc == 0 => note_to_string(&pitch),
                    None => String::new(),
                };
                view! {
                    <button type="button" class=if black { "key black" } else { "key white" } style=estilo on:click=move |_| tocar(pitch) title=titulo>
                        <span style=estilo_span>{texto}</span>
                    </button>
                }
            }).collect_view()}
        </div>
    }
}
