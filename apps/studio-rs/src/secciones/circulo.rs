//! «Círculo de quintas» (port de apps/studio/src/components/CirclePanel.tsx).
use std::collections::HashMap;

use imelody_core::theory::chord::{chord, chord_symbol, Chord};
use imelody_core::theory::key::{
    circle_distance, circle_of_fifths, diatonic_chords, key_accidentals, key_signature, key_to_string, neighbor_keys,
    parallel_key, Key, Mode,
};
use imelody_core::theory::note::{chroma, note_to_string, Note};
use imelody_core::theory::roman::roman_numeral_of;
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::js;
use crate::servicios::reproductor;

const SIZE: f64 = 440.0;
const C: f64 = SIZE / 2.0;

const MODOS: [(&str, &str); 3] = [("relations", "Relaciones"), ("signatures", "Armaduras"), ("chords", "Acordes")];

/// Colores por rol (modo relaciones).
fn color_rol(rol: &str) -> &'static str {
    match rol {
        "selected" => "#8b6cff",
        "dominant" => "#2dd4d4",
        "subdominant" => "#5b8def",
        "relative" => "#3ee0a6",
        _ => "#f06cc0", // parallel
    }
}
const BASE_MAJOR: &str = "#2b3145";
const BASE_MINOR: &str = "#1c2132";

fn polar(grados: f64, r: f64) -> (f64, f64) {
    let a = (grados - 90.0) * std::f64::consts::PI / 180.0;
    (C + r * a.cos(), C + r * a.sin())
}

fn sector(r_ext: f64, r_int: f64, inicio: f64, fin: f64) -> String {
    let (p1, p2, p3, p4) = (polar(inicio, r_ext), polar(fin, r_ext), polar(fin, r_int), polar(inicio, r_int));
    format!(
        "M {} {} A {r_ext} {r_ext} 0 0 1 {} {} L {} {} A {r_int} {r_int} 0 0 0 {} {} Z",
        p1.0, p1.1, p2.0, p2.1, p3.0, p3.1, p4.0, p4.1
    )
}

fn hex_lerp(a: &str, b: &str, t: f64) -> String {
    let comp = |s: &str, i: usize| i64::from_str_radix(&s[i..i + 2], 16).unwrap_or(0) as f64;
    let c: Vec<String> = [1, 3, 5]
        .iter()
        .map(|&i| {
            let (x, y) = (comp(a, i), comp(b, i));
            // Math.round de JS: redondea .5 hacia +∞.
            format!("{:02x}", (x + (y - x) * t + 0.5).floor() as i64)
        })
        .collect();
    format!("#{}", c.join(""))
}

/// Color de la armadura: bemoles → violeta, sostenidos → cian, 0 → neutro.
fn color_armadura(sig: i32) -> String {
    let t = (sig.abs() as f64 / 6.0).min(1.0);
    let neutro = "#384055";
    if sig >= 0 { hex_lerp(neutro, "#2dd4d4", t) } else { hex_lerp(neutro, "#b06cf0", t) }
}

fn mismo_croma(a: &Note, b: &Note) -> bool {
    chroma(a) == chroma(b)
}

fn nombre(k: &Key) -> String {
    format!("{}{}", note_to_string(&k.tonic), if k.mode == Mode::Minor { "m" } else { "" })
}

fn anillo(m: Mode) -> &'static str {
    if m == Mode::Major { "major" } else { "minor" }
}

fn parar() {
    let _ = js::call(&js::get(&js::islas(), "player"), "stop", &[]);
}

/// Datos de pintado de un sector.
struct Estilo {
    fill: String,
    opacity: f64,
    roman: Option<String>,
    sel: bool,
}

#[component]
pub fn Circulo(ctx: Ctx) -> impl IntoView {
    let clave = ctx.clave;
    let modo = RwSignal::new("relations");
    let hover = RwSignal::new(None::<Key>);
    let posiciones = circle_of_fifths();

    let diatonicos = Memo::new(move |_| diatonic_chords(&clave.get(), false));
    // Mapa posición:anillo → rol (para el modo Relaciones).
    let roles = Memo::new(move |_| {
        let k = clave.get();
        let vecinos = neighbor_keys(&k);
        let pos = circle_of_fifths();
        let mut m = HashMap::<(i32, &'static str), &'static str>::new();
        let mut poner = |k: &Key, rol: &'static str| {
            let c = chroma(&k.tonic);
            if let Some(p) = pos.iter().find(|p| chroma(&if k.mode == Mode::Major { p.major } else { p.minor }.tonic) == c) {
                m.insert((p.index, anillo(k.mode)), rol);
            }
        };
        poner(&vecinos.dominant, "dominant");
        poner(&vecinos.subdominant, "subdominant");
        poner(&vecinos.relative, "relative");
        poner(&parallel_key(&k), "parallel");
        poner(&k, "selected"); // el seleccionado al final para tener prioridad
        m
    });

    let elegir_y_tocar = move |k: Key| {
        ctx.elegir_clave(&k);
        parar();
        if let Ok(c) = chord(&k.tonic, anillo(k.mode)) {
            reproductor::acorde(&c, 1.1);
        }
    };
    let tocar_tonalidad = move |k: Key| {
        parar();
        let ch = diatonic_chords(&k, false);
        let seq: Vec<Chord> = [0, 4, 5, 3].iter().filter_map(|&d| ch.get(d).cloned()).collect();
        reproductor::secuencia_acordes(&seq, 0.62);
    };

    let estilo = move |k: &Key, ring: Mode, index: i32| -> Estilo {
        let musica = clave.get();
        let sel = k.mode == musica.mode && mismo_croma(&k.tonic, &musica.tonic);
        let mut fill = (if ring == Mode::Major { BASE_MAJOR } else { BASE_MINOR }).to_string();
        let mut opacity = 1.0;
        let mut roman = None;
        match modo.get() {
            "relations" => {
                if let Some(r) = roles.with(|m| m.get(&(index, anillo(ring))).copied()) {
                    fill = color_rol(r).to_string();
                }
            }
            "signatures" => {
                fill = color_armadura(key_signature(k));
                if ring == Mode::Minor {
                    fill = hex_lerp(&fill, "#000000", 0.22);
                }
                if sel {
                    fill = hex_lerp(&fill, "#ffffff", 0.25);
                }
            }
            _ => {
                let triada = anillo(ring);
                match diatonicos.with(|d| d.iter().find(|d| d.kind == triada && mismo_croma(&d.root, &k.tonic)).cloned()) {
                    Some(m) => {
                        roman = Some(roman_numeral_of(&musica, &m));
                        let tonica = mismo_croma(&m.root, &musica.tonic) && triada == anillo(musica.mode);
                        fill = (if tonica { "#8b6cff" } else if ring == Mode::Major { "#5b4bb0" } else { "#3a5f63" }).to_string();
                    }
                    None => opacity = 0.32,
                }
            }
        }
        Estilo { fill, opacity, roman, sel }
    };

    let explicacion = move || match modo.get() {
        "relations" => "Tu tonalidad está en violeta. A su derecha, la dominante (V); a la izquierda, la subdominante (IV): las modulaciones más suaves, a un solo paso. El anillo interior es su relativa menor (misma armadura) y el rosa es el paralelo (misma tónica, otro modo).",
        "signatures" => "Cada paso en sentido horario añade un sostenido a la armadura; cada paso antihorario añade un bemol. El color indica cuántas alteraciones tiene cada tonalidad: cuanto más intenso, más lejos de Do.",
        _ => "Los acordes de tu tonalidad viven en un pequeño vecindario del círculo: I, IV y V en el anillo mayor; ii, iii y vi en el menor. Solo el vii° queda fuera. Cada sector muestra su grado en números romanos.",
    };

    let sectores = posiciones
        .into_iter()
        .map(|pos| {
            let angulo = pos.index as f64 * 30.0;
            let (inicio, fin) = (angulo - 15.0, angulo + 15.0);
            let (d_may, d_men) = (sector(212.0, 150.0, inicio, fin), sector(146.0, 88.0, inicio, fin));
            let (lab_may, rom_may, lab_men, rom_men) = (polar(angulo, 181.0), polar(angulo, 159.0), polar(angulo, 122.0), polar(angulo, 100.0));
            let (may, men, idx, firma) = (pos.major, pos.minor, pos.index, pos.signature);
            let est_may = Memo::new(move |_| {
                let e = estilo(&may, Mode::Major, idx);
                (e.fill, e.opacity, e.roman, e.sel)
            });
            let est_men = Memo::new(move |_| {
                let e = estilo(&men, Mode::Minor, idx);
                (e.fill, e.opacity, e.roman, e.sel)
            });
            let (aro_may, aro_men) = (d_may.clone(), d_men.clone());
            view! {
                <g>
                    <path class="cof-sector" d=d_may.clone()
                        fill=move || est_may.get().0 opacity=move || est_may.get().1
                        on:click=move |_| elegir_y_tocar(may)
                        on:mouseenter=move |_| hover.set(Some(may))
                        on:mouseleave=move |_| hover.set(None) />
                    <path class="cof-sector" d=d_men.clone()
                        fill=move || est_men.get().0 opacity=move || est_men.get().1
                        on:click=move |_| elegir_y_tocar(men)
                        on:mouseenter=move |_| hover.set(Some(men))
                        on:mouseleave=move |_| hover.set(None) />
                    {move || est_may.get().3.then(|| view! {
                        <path d=aro_may.clone() fill="none" stroke="#fff" stroke-width="2.5" pointer-events="none" />
                    })}
                    {move || est_men.get().3.then(|| view! {
                        <path d=aro_men.clone() fill="none" stroke="#fff" stroke-width="2.5" pointer-events="none" />
                    })}
                    <text class="cof-label" x=lab_may.0 y=lab_may.1 text-anchor="middle" dominant-baseline="middle">
                        {note_to_string(&may.tonic)}
                    </text>
                    <text class="cof-label minor" x=lab_men.0 y=lab_men.1 text-anchor="middle" dominant-baseline="middle">
                        {format!("{}m", note_to_string(&men.tonic))}
                    </text>
                    {move || (modo.get() == "signatures").then(|| view! {
                        <text class="cof-roman" x=rom_may.0 y=rom_may.1 text-anchor="middle" dominant-baseline="middle">
                            {if firma == 0 { String::new() } else { firma.abs().to_string() }}
                        </text>
                    })}
                    {move || (modo.get() == "chords").then(|| est_may.get().2).flatten().map(|r| view! {
                        <text class="cof-roman" x=rom_may.0 y=rom_may.1 text-anchor="middle" dominant-baseline="middle">{r}</text>
                    })}
                    {move || (modo.get() == "chords").then(|| est_men.get().2).flatten().map(|r| view! {
                        <text class="cof-roman" x=rom_men.0 y=rom_men.1 text-anchor="middle" dominant-baseline="middle">{r}</text>
                    })}
                </g>
            }
        })
        .collect_view();

    view! {
        <div class="panel">
            <h2>"Círculo de quintas"</h2>
            <p class="hint">
                "Una misma idea vista de varias formas: pulsa cualquier tonalidad para seleccionarla y oírla, y cambia de modo para entender las relaciones, las armaduras o dónde caen los acordes de tu tonalidad."
            </p>

            <div class="row" style="margin-bottom: 16px">
                <div class="seg">
                    {MODOS.iter().map(|&(id, etiqueta)| view! {
                        <button class=move || if modo.get() == id { "active" } else { "" } on:click=move |_| modo.set(id)>{etiqueta}</button>
                    }).collect_view()}
                </div>
            </div>

            <div class="grid cols-2">
                <div class="circle-wrap">
                    <svg viewBox=format!("0 0 {SIZE} {SIZE}") role="img" aria-label="Círculo de quintas interactivo">
                        <circle cx=C cy=C r=C - 2.0 fill="rgba(255,255,255,0.02)" stroke="var(--border-soft)" />
                        {sectores}
                        // Centro: tonalidad seleccionada
                        <circle cx=C cy=C r="84" fill="rgba(10,12,20,0.55)" stroke="var(--border)" style="cursor: pointer;"
                            on:click=move |_| tocar_tonalidad(clave.get_untracked()) />
                        <text class="cof-center-key" x=C y=C - 6.0 text-anchor="middle" dominant-baseline="middle" pointer-events="none">
                            {move || nombre(&clave.get())}
                        </text>
                        <text class="cof-center-sub" x=C y=C + 18.0 text-anchor="middle" dominant-baseline="middle" pointer-events="none">
                            {move || format!("▶ {}", if clave.get().mode == Mode::Major { "mayor" } else { "menor" })}
                        </text>
                    </svg>
                </div>

                <div class="card">
                    <h3 style="margin-top: 0px; margin-bottom: 12px;">{move || key_to_string(&clave.get())}</h3>

                    {move || (modo.get() == "relations").then(|| view! {
                        <div class="legend">
                            <span class="legend-item"><span class="swatch" style=format!("background: {};", color_rol("selected"))></span>" Tónica"</span>
                            <span class="legend-item"><span class="swatch" style=format!("background: {};", color_rol("dominant"))></span>" Dominante (V)"</span>
                            <span class="legend-item"><span class="swatch" style=format!("background: {};", color_rol("subdominant"))></span>" Subdom. (IV)"</span>
                            <span class="legend-item"><span class="swatch" style=format!("background: {};", color_rol("relative"))></span>" Relativa"</span>
                            <span class="legend-item"><span class="swatch" style=format!("background: {};", color_rol("parallel"))></span>" Paralelo"</span>
                        </div>
                    })}

                    <div class="kv">
                        <span class="k">"Armadura"</span>
                        <span class="v">{move || {
                            let sig = key_signature(&clave.get());
                            if sig == 0 { "sin alteraciones".to_string() } else { format!("{} {}", sig.abs(), if sig > 0 { "sostenido(s)" } else { "bemol(es)" }) }
                        }}</span>
                    </div>
                    {move || {
                        let alt = key_accidentals(&clave.get());
                        (!alt.is_empty()).then(|| view! {
                            <div class="kv">
                                <span class="k">"Alteraciones"</span>
                                <span class="sig-badges">
                                    {alt.into_iter().map(|n| view! {
                                        <span class=if n.accidental < 0 { "sig-badge flat" } else { "sig-badge " }>{note_to_string(&n)}</span>
                                    }).collect_view()}
                                </span>
                            </div>
                        })
                    }}
                    <div class="kv">
                        <span class="k">"Relativa · paralelo"</span>
                        <span class="v">{move || {
                            let k = clave.get();
                            format!("{} · {}", nombre(&neighbor_keys(&k).relative), nombre(&parallel_key(&k)))
                        }}</span>
                    </div>
                    {move || hover.get().map(|h| view! {
                        <div class="kv">
                            <span class="k">{format!("Desde {}", nombre(&h))}</span>
                            <span class="v">{move || format!("{} paso(s) en el círculo", circle_distance(&clave.get(), &h))}</span>
                        </div>
                    })}

                    <div class="row" style="margin: 14px 0px;">
                        <button class="btn small" on:click=move |_| tocar_tonalidad(clave.get_untracked())>"▶ Escuchar tonalidad"</button>
                        <button class="btn ghost small" on:click=move |_| elegir_y_tocar(neighbor_keys(&clave.get_untracked()).dominant)>"→ Modular a la V"</button>
                    </div>

                    <h4 style="margin: 6px 0px;">"Acordes diatónicos"</h4>
                    <div class="chips" style="margin: 6px 0px 0px;">
                        {move || {
                            let k = clave.get();
                            diatonicos.get().into_iter().map(|c| {
                                let romano = roman_numeral_of(&k, &c);
                                let simbolo = chord_symbol(&c);
                                view! {
                                    <div class="chip" title=format!("Grado {romano}") on:click=move |_| { parar(); reproductor::acorde(&c, 1.0); }>
                                        {simbolo}
                                        <span class="sub romans">{romano.clone()}</span>
                                    </div>
                                }
                            }).collect_view()
                        }}
                    </div>

                    <div class="explain">{explicacion}</div>
                </div>
            </div>
        </div>
    }
}
