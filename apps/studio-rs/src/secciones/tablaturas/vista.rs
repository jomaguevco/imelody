//! La tablatura dibujada y sus controles (port de apps/studio/src/components/TabView.tsx: `TabView` y `TabControls`).
//! Pública: la usan «Tablaturas» y la usarán Explorar, Partituras y Descargar al portarse (el .tsx sigue para React).
use imelody_core::score::musicxml::js_num_str;
use imelody_core::tab::tab::{TabColumn, Tuning, TUNINGS};
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::{JsCast, JsValue};

use crate::js;

const MEASURE_W: f64 = 230.0;
const STRING_GAP: f64 = 15.0;
const PAD_LEFT: f64 = 30.0;
const PAD_TOP: f64 = 18.0;

/// Afinaciones del instrumento indicado (o todas): `tuningsFor`.
#[allow(dead_code)]
pub fn tunings_for(instrument: Option<&str>) -> Vec<Tuning> {
    TUNINGS.iter().filter(|t| instrument.is_none_or(|i| t.instrument == i)).cloned().collect()
}

/// Tablatura dibujada: una línea por cuerda (la aguda arriba), compases numerados y el número de traste en su sitio
/// dentro del compás. `current` resalta lo que toca ahora; `on_select` recibe el índice de la columna pulsada.
#[component]
pub fn TabView(
    #[prop(into)] columns: Signal<Vec<TabColumn>>,
    #[prop(into)] tuning: Signal<Tuning>,
    #[prop(into, default = Signal::stored(4.0))] beats_per_measure: Signal<f64>,
    #[prop(into, default = Signal::stored(-1))] current: Signal<i32>,
    #[prop(default = 4)] measures_per_row: usize,
    #[prop(into, optional)] on_select: Option<Callback<usize>>,
) -> impl IntoView {
    let caja = NodeRef::<html::Div>::new();
    // Lo que suena (o se practica) se mantiene a la vista.
    Effect::new(move |_| {
        if current.get() < 0 {
            return;
        }
        request_animation_frame(move || {
            let Some(el) = caja.get_untracked() else { return };
            if let Ok(Some(c)) = el.query_selector(".tab-cursor") {
                let opciones = js::obj(&[("block", "nearest".into()), ("inline", "nearest".into()), ("behavior", "smooth".into())]);
                let _ = js::call(&JsValue::from(c), "scrollIntoView", &[opciones]);
            }
        });
    });

    move || {
        let cols = columns.get();
        let t = tuning.get();
        let bpm = beats_per_measure.get();
        if cols.is_empty() {
            return view! { <p class="muted">"No hay notas para la tablatura."</p> }.into_any();
        }
        let n = t.strings.len();
        let nf = n as f64;
        let mpr = measures_per_row;
        let last = cols[cols.len() - 1].event.start;
        let measures = (last / bpm + 1e-6).floor() as usize + 1;
        let rows = 1.max(measures.div_ceil(mpr));
        let row_height = PAD_TOP + (nf - 1.0) * STRING_GAP + 26.0;
        let width = PAD_LEFT + mpr as f64 * MEASURE_W + 4.0;
        let missing: usize = cols.iter().map(|c| c.missing.len()).sum();

        let filas = (0..rows)
            .map(|r| {
                let y0 = r as f64 * row_height + PAD_TOP;
                let in_this_row = mpr.min(measures - r * mpr);
                let right = PAD_LEFT + in_this_row as f64 * MEASURE_W;
                let cuerdas = (0..n)
                    .map(|s| {
                        let y = y0 + (nf - 1.0 - s as f64) * STRING_GAP;
                        view! {
                            <g>
                                <text x="4" y=(y + 4.0).to_string() class="tab-string-name">{t.names.get(s).cloned().unwrap_or_default()}</text>
                                <line x1=PAD_LEFT.to_string() x2=right.to_string() y1=y.to_string() y2=y.to_string() class="tab-line" />
                            </g>
                        }
                    })
                    .collect_view();
                let barras = (0..=in_this_row)
                    .map(|k| {
                        let x = (PAD_LEFT + k as f64 * MEASURE_W).to_string();
                        view! { <line x1=x.clone() x2=x y1=y0.to_string() y2=(y0 + (nf - 1.0) * STRING_GAP).to_string() class="tab-bar" /> }
                    })
                    .collect_view();
                let numeros = (0..in_this_row)
                    .map(|k| {
                        view! {
                            <text x=(PAD_LEFT + k as f64 * MEASURE_W + 3.0).to_string() y=(y0 - 6.0).to_string() class="tab-measure">
                                {(r * mpr + k + 1).to_string()}
                            </text>
                        }
                    })
                    .collect_view();
                view! { <g>{cuerdas}{barras}{numeros}</g> }
            })
            .collect_view();

        let notas = cols
            .iter()
            .enumerate()
            .map(|(i, c)| {
                let measure = (c.event.start / bpm + 1e-6).floor();
                let row = (measure / mpr as f64).floor();
                let in_row = measure % mpr as f64;
                let frac = (c.event.start - measure * bpm) / bpm;
                let x = PAD_LEFT + in_row * MEASURE_W + 12.0 + frac * (MEASURE_W - 22.0);
                let y0 = row * row_height + PAD_TOP;
                let ii = i as i32;
                let clase = move || {
                    let cur = current.get();
                    format!("tab-col {} {}", if ii == cur { "active" } else { "" }, if ii < cur { "done" } else { "" })
                };
                let cursor = move || {
                    (current.get() == ii).then(|| {
                        view! {
                            <rect x=(x - 9.0).to_string() y=(y0 - 8.0).to_string() width="18" height=((nf - 1.0) * STRING_GAP + 16.0).to_string() rx="3" class="tab-cursor" />
                        }
                    })
                };
                let trastes = c
                    .positions
                    .iter()
                    .map(|p| {
                        let y = y0 + (nf - 1.0 - p.string) * STRING_GAP;
                        let texto = js_num_str(p.fret);
                        let ancho = texto.chars().count() > 1;
                        view! {
                            <g>
                                <rect x=(x - if ancho { 7.0 } else { 5.0 }).to_string() y=(y - 6.0).to_string() width=if ancho { "14" } else { "10" } height="12" class="tab-fret-bg" />
                                <text x=x.to_string() y=(y + 4.0).to_string() class="tab-fret">{texto}</text>
                            </g>
                        }
                    })
                    .collect_view();
                let falta = (!c.missing.is_empty()).then(|| {
                    view! { <text x=x.to_string() y=(y0 + (nf - 1.0) * STRING_GAP + 16.0).to_string() class="tab-missing">"✕"</text> }
                });
                view! {
                    <g class=clase style=on_select.map(|_| "cursor: pointer") on:click=move |_| {
                        if let Some(f) = on_select {
                            f.run(i);
                        }
                    }>
                        {cursor}
                        {trastes}
                        {falta}
                    </g>
                }
            })
            .collect_view();

        view! {
            <div class="tab-view" node_ref=caja>
                {(missing > 0).then(|| view! {
                    <p class="muted" style="font-size: 12px; margin: 0 0 4px; color: var(--warn)">
                        {format!("{missing} nota{} no caben con esta afinación y cejilla (salen como ✕): transporta o cambia de instrumento.", if missing > 1 { "s" } else { "" })}
                    </p>
                })}
                <svg width=width.to_string() height=(rows as f64 * row_height).to_string() role="img" aria-label=format!("Tablatura de {}", t.label)>
                    {filas}
                    {notas}
                </svg>
            </div>
        }
        .into_any()
    }
}

/// Copia un texto al portapapeles (sin avisar si no se puede).
fn copiar(texto: &str) {
    let clip = js::get(&js::get(&js::window().into(), "navigator"), "clipboard");
    if let Ok(p) = js::call(&clip, "writeText", &[texto.into()]) {
        if let Ok(p) = p.dyn_into::<js_sys::Promise>() {
            let nada = wasm_bindgen::closure::Closure::<dyn FnMut(JsValue)>::new(|_| {});
            let _ = p.catch(&nada);
            nada.forget();
        }
    }
}

/// Descarga un texto como archivo .txt desde la página (como hace TabControls).
pub fn descargar_txt(texto: &str, nombre: &str) {
    let partes = js_sys::Array::of1(&texto.into());
    let tipo = js::obj(&[("type", "text/plain;charset=utf-8".into())]);
    let Ok(blob_ctor) = js::get(&js::window().into(), "Blob").dyn_into::<js_sys::Function>() else { return };
    let Ok(blob) = js_sys::Reflect::construct(&blob_ctor, &js_sys::Array::of2(&partes, &tipo)) else { return };
    let url_ns = js::get(&js::window().into(), "URL");
    let Ok(url) = js::call(&url_ns, "createObjectURL", &[blob]) else { return };
    let Some(doc) = js::window().document() else { return };
    let Ok(a) = doc.create_element("a") else { return };
    let _ = a.set_attribute("href", &url.as_string().unwrap_or_default());
    let limpio: String = nombre.chars().map(|c| if r#"\/:*?"<>|"#.contains(c) { '-' } else { c }).collect();
    let _ = a.set_attribute("download", &format!("{}.txt", if limpio.is_empty() { "tablatura".to_string() } else { limpio }));
    let _ = js::call(&a.into(), "click", &[]);
    let revocar = js::cb0(move || {
        let _ = js::call(&js::get(&js::window().into(), "URL"), "revokeObjectURL", &[url.clone()]);
    });
    let _ = js::window().set_timeout_with_callback_and_timeout_and_arguments_0(revocar.unchecked_ref(), 2000);
}

/// Controles comunes: afinación, cejilla y transporte (y copiar o guardar la tablatura en texto si hay `text`).
#[component]
pub fn TabControls(
    #[prop(into)] tuning_id: Signal<String>,
    #[prop(into)] capo: Signal<f64>,
    #[prop(into)] transpose: Signal<f64>,
    on_tuning: Callback<String>,
    on_capo: Callback<f64>,
    on_transpose: Callback<f64>,
    /// Tablatura en texto, para copiar o guardar (vacía: sin esos botones).
    #[prop(into, default = Signal::stored(String::new()))]
    text: Signal<String>,
    #[prop(into, default = Signal::stored(String::new()))] file_name: Signal<String>,
) -> impl IntoView {
    view! {
        <div class="row tab-controls">
            <select prop:value=move || tuning_id.get() on:change=move |e| on_tuning.run(event_target_value(&e)) aria-label="Afinación">
                {TUNINGS.iter().map(|t| {
                    let id = t.id.clone();
                    let id2 = t.id.clone();
                    view! { <option value=id prop:selected=move || tuning_id.get() == id2>{t.label.clone()}</option> }
                }).collect_view()}
            </select>
            <label class="muted" style="font-size: 13px">
                "Cejilla "
                <select prop:value=move || js_num_str(capo.get()) on:change=move |e| on_capo.run(event_target_value(&e).parse().unwrap_or(0.0)) aria-label="Cejilla">
                    {(0..10).map(|i| {
                        let etiqueta = if i == 0 { "no".to_string() } else { format!("traste {i}") };
                        view! { <option value=i.to_string() prop:selected=move || capo.get() == i as f64>{etiqueta}</option> }
                    }).collect_view()}
                </select>
            </label>
            <label class="muted" style="font-size: 13px">
                "Tono "
                <button class="btn ghost small" on:click=move |_| on_transpose.run(transpose.get_untracked() - 1.0) aria-label="Bajar un semitono">"−"</button>
                <span style="display: inline-block; min-width: 34px; text-align: center">{move || {
                    let t = transpose.get();
                    if t > 0.0 { format!("+{}", js_num_str(t)) } else { js_num_str(t) }
                }}</span>
                <button class="btn ghost small" on:click=move |_| on_transpose.run(transpose.get_untracked() + 1.0) aria-label="Subir un semitono">"＋"</button>
                <button class="btn ghost small" on:click=move |_| on_transpose.run(transpose.get_untracked() - 12.0) title="Bajar una octava">"−8ª"</button>
                <button class="btn ghost small" on:click=move |_| on_transpose.run(transpose.get_untracked() + 12.0) title="Subir una octava">"+8ª"</button>
            </label>
            {move || (!text.get().is_empty()).then(|| view! {
                <button class="btn ghost small" on:click=move |_| copiar(&text.get_untracked())>"Copiar como texto"</button>
                <button class="btn ghost small" on:click=move |_| descargar_txt(&text.get_untracked(), &file_name.get_untracked())>"Guardar .txt"</button>
            })}
        </div>
    }
}
