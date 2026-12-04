//! «Descubridor de melodías» (port de apps/studio/src/components/MelodyPanel.tsx, con su `RecordedMelody`,
//! la grabación de `useMidiRecorder`, `MidiRecordBar`, `MidiStatus` compacto y `PadLegend`).
//! El teclado MIDI sigue siendo el gestor compartido de JS (`imelodyIslands.midiKeyboard()`), y la exportación a
//! MIDI/WAV la de @imelody/audio (`imelodyIslands.melodyExport()`). El teclado y la grabación están en `comun::midi`
//! (los comparte con «MIDI»).
use imelody_core::melody::generator::{generate_melody, Melody, MelodyOptions};
use imelody_core::theory::key::Mode;
use imelody_core::theory::progression::{realize_template, suggest_progressions, Progression, ProgressionFilter, PROGRESSION_TEMPLATES};
use imelody_core::theory::scale::{list_scale_types, scale};
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::JsValue;

use super::comun::midi::{usar_midi, BarraGrabacion, EstadoMidi, EstadoTeclado, Grabadora, LeyendaPads};
use super::comun::{exportador, pintar_melodia, player};
use crate::ctx::Ctx;
use crate::js;

const CONTORNOS: [(&str, &str); 5] =
    [("wave", "Ondulado"), ("ascending", "Ascendente"), ("descending", "Descendente"), ("arch", "Arco"), ("random", "Libre")];

/// Pads mientras se graba una melodía (banco A o B, igual).
const PADS: [Option<&str>; 8] = [Some("Grabar / detener"), Some("Escuchar"), Some("Parar"), None, None, None, None, None];

fn modo_txt(m: Mode) -> &'static str {
    if m == Mode::Major {
        "major"
    } else {
        "minor"
    }
}

/// `player.playMelody(melodía, tempo, { progression })`.
async fn tocar_melodia(m: &Melody, tempo: f64, acomp: Option<&Progression>) {
    let prog = acomp.map(js::to_js).unwrap_or(JsValue::UNDEFINED);
    if let Err(e) = js::call_async(&player(), "playMelody", &[js::to_js(m), tempo.into(), js::obj(&[("progression", prog)])]).await {
        web_sys::console::warn_2(&"reproductor.playMelody:".into(), &e);
    }
}

fn exportar_midi(m: Melody, tempo: f64, nombre: &'static str) {
    leptos::task::spawn_local(async move {
        let r = async {
            let ex = exportador().await?;
            let bytes = js::call(&ex, "melodyToMidi", &[js::to_js(&m), tempo.into()])?;
            js::call(&ex, "downloadMidi", &[bytes, nombre.into()])
        };
        if let Err(e) = r.await {
            web_sys::console::warn_2(&"Exportar MIDI:".into(), &e);
        }
    });
}

/// renderMelodyToWav + downloadWav con el instrumento del reproductor; `generando` mientras dura.
fn exportar_audio(m: Melody, tempo: f64, acomp: Option<Progression>, nombre: &'static str, generando: RwSignal<bool>) {
    generando.set(true);
    leptos::task::spawn_local(async move {
        let r = async {
            let ex = exportador().await?;
            let prog = acomp.as_ref().map(js::to_js).unwrap_or(JsValue::UNDEFINED);
            let opts = js::obj(&[("instrumentId", js::get(&player(), "instrument")), ("progression", prog)]);
            let bytes = js::call_async(&ex, "renderMelodyToWav", &[js::to_js(&m), tempo.into(), opts]).await?;
            js::call(&ex, "downloadWav", &[bytes, nombre.into()])
        };
        if let Err(e) = r.await {
            web_sys::console::warn_2(&"Exportar audio:".into(), &e);
        }
        let _ = generando.try_set(false);
    });
}

#[component]
pub fn Melodias(ctx: Ctx) -> impl IntoView {
    let clave = ctx.clave;
    let tempo = ctx.tempo;
    let pentagrama_ref = NodeRef::<html::Div>::new();
    let generando = RwSignal::new(false);

    let tipo = RwSignal::new(modo_txt(clave.get_untracked().mode).to_string());
    let contorno = RwSignal::new("wave".to_string());
    // La escala base sigue al modo de la tonalidad (mayor/menor) de la barra.
    let modo = Memo::new(move |_| clave.get().mode);
    Effect::new(move |_| tipo.set(modo_txt(modo.get()).to_string()));
    let densidad = RwSignal::new(0.65_f64);
    let compases = RwSignal::new(4.0_f64);
    let semilla = RwSignal::new(7.0_f64);
    let usar_prog = RwSignal::new(true);
    let plantilla = RwSignal::new("pop-axis".to_string());

    // Plantillas de progresión compatibles con el modo actual.
    let plantillas = Memo::new(move |_| {
        let m = modo_txt(modo.get());
        PROGRESSION_TEMPLATES.iter().filter(|t| t.mode == "any" || t.mode == m).cloned().collect::<Vec<_>>()
    });
    Effect::new(move |_| {
        let ts = plantillas.get();
        let id = plantilla.get();
        if !ts.iter().any(|t| t.id == id) {
            if let Some(t) = ts.first() {
                plantilla.set(t.id.clone());
            }
        }
    });

    let progresion = Memo::new(move |_| {
        let k = clave.get();
        let ts = plantillas.get();
        let id = plantilla.get();
        match ts.iter().find(|t| t.id == id).or(ts.first()) {
            Some(t) => Some(realize_template(&k, t)),
            None => suggest_progressions(&k, &ProgressionFilter::default()).into_iter().next(),
        }
    });

    let melodia = Memo::new(move |_| {
        let k = clave.get();
        generate_melody(&MelodyOptions {
            scale: scale(&k.tonic, &tipo.get()).expect("tipo de la lista"),
            progression: if usar_prog.get() { progresion.get() } else { None },
            bars: Some(compases.get()),
            beats_per_bar: Some(4.0),
            center_octave: None,
            range: None,
            density: Some(densidad.get()),
            stepwise_bias: None,
            contour: Some(contorno.get()),
            seed: Some(semilla.get()),
        })
    });

    Effect::new(move |_| {
        let m = melodia.get();
        if let Some(el) = pentagrama_ref.get() {
            pintar_melodia(&el, &m);
        }
    });

    let acompanamiento = Signal::derive(move || {
        if usar_prog.get() {
            progresion.get().filter(|p| !p.chords.is_empty())
        } else {
            None
        }
    });

    let escuchar = move |_| {
        // Una sola sesión de Transport: melodía + acordes juntos y sin solaparse con una reproducción anterior.
        let (m, t, a) = (melodia.get_untracked(), tempo.get_untracked(), acompanamiento.get_untracked());
        leptos::task::spawn_local(async move { tocar_melodia(&m, t, a.as_ref()).await });
    };

    view! {
        <div class="panel">
            <h2>"Descubridor de melodías"</h2>
            <p class="hint">
                "Genera ideas melódicas sobre tu escala, guiadas por una progresión. La misma semilla reproduce siempre la misma melodía: cambia la semilla para descubrir variaciones."
            </p>

            <div class="row gap" style="margin-bottom: 12px">
                <div class="field">
                    <label>"Escala"</label>
                    <select prop:value=move || tipo.get() on:change=move |e| tipo.set(event_target_value(&e))>
                        {list_scale_types().into_iter().map(|s| view! { <option value=s.kind>{s.label}</option> }).collect_view()}
                    </select>
                </div>
                <div class="field">
                    <label>"Contorno"</label>
                    <select prop:value=move || contorno.get() on:change=move |e| contorno.set(event_target_value(&e))>
                        {CONTORNOS.iter().map(|(id, l)| view! { <option value=*id>{*l}</option> }).collect_view()}
                    </select>
                </div>
                <div class="field">
                    <label>"Compases"</label>
                    <select prop:value=move || compases.get().to_string() on:change=move |e| {
                        if let Ok(v) = event_target_value(&e).parse() { compases.set(v) }
                    }>
                        {[2, 4, 8].into_iter().map(|b| view! { <option value=b.to_string()>{b}</option> }).collect_view()}
                    </select>
                </div>
                <div class="field">
                    <label>{move || format!("Densidad · {}%", (densidad.get() * 100.0).round())}</label>
                    <input type="range" min="0.2" max="1" step="0.05" prop:value=move || densidad.get().to_string()
                        on:input=move |e| { if let Ok(v) = event_target_value(&e).parse() { densidad.set(v) } } />
                </div>
            </div>

            <div class="row gap" style="margin-bottom: 14px">
                <label class="row" style="gap: 6px">
                    <input type="checkbox" prop:checked=move || usar_prog.get() on:change=move |e| usar_prog.set(event_target_checked(&e)) />
                    <span class="muted">"Guiar con progresión"</span>
                </label>
                <Show when=move || usar_prog.get()>
                    <div class="field">
                        <label>"Progresión guía"</label>
                        <select prop:value=move || plantilla.get() on:change=move |e| plantilla.set(event_target_value(&e))>
                            {move || plantillas.get().into_iter().map(|t| {
                                let texto = format!("{} ({})", t.name, t.romans.join("-"));
                                let elegida = plantilla.get_untracked() == t.id;
                                view! { <option value=t.id selected=elegida>{texto}</option> }
                            }).collect_view()}
                        </select>
                    </div>
                </Show>
            </div>

            <div class="notation" node_ref=pentagrama_ref></div>

            <div class="row" style="margin-top: 14px">
                <button class="btn" on:click=escuchar>"Escuchar"</button>
                <button class="btn ghost" on:click=move |_| semilla.set((js_sys::Math::random() * 99999.0).floor())>
                    "Nueva variación"
                </button>
                <button class="btn ghost" on:click=move |_| exportar_midi(melodia.get_untracked(), tempo.get_untracked(), "melodia")>
                    "Exportar MIDI"
                </button>
                <button class="btn ghost" disabled=move || generando.get()
                    on:click=move |_| exportar_audio(melodia.get_untracked(), tempo.get_untracked(), acompanamiento.get_untracked(), "melodia", generando)>
                    {move || if generando.get() { "Generando audio…" } else { "Exportar audio" }}
                </button>
                <div class="spacer"></div>
                <span class="muted">{move || format!("semilla #{} · {} notas", semilla.get(), melodia.with(|m| m.notes.len()))}</span>
            </div>

            <MelodiaGrabada tempo acompanamiento />
        </div>
    }
}

/// Grabar una melodía tocándola en el teclado MIDI, al tempo de la barra y cuantizada.
/// Se puede escuchar sola o sobre la progresión guía, y exportar a MIDI o audio.
#[component]
fn MelodiaGrabada(tempo: RwSignal<f64>, acompanamiento: Signal<Option<Progression>>) -> impl IntoView {
    let pentagrama_ref = NodeRef::<html::Div>::new();
    let rec = Grabadora::new(tempo);
    let (melodia, grabando) = (rec.melodia, rec.grabando);
    let con_acordes = RwSignal::new(true);
    let generando = RwSignal::new(false);
    let pad = RwSignal::new(-1);
    let estado = RwSignal::new(EstadoMidi::default());

    let fondo = move || if con_acordes.get_untracked() { acompanamiento.get_untracked() } else { None };
    let escuchar = move || {
        if let Some(m) = melodia.get_untracked() {
            let (t, f) = (tempo.get_untracked(), fondo());
            leptos::task::spawn_local(async move { tocar_melodia(&m, t, f.as_ref()).await });
        }
    };

    let manager = usar_midi(
        estado,
        move |e| rec.nota(e),
        move |e| {
            if js::get(&e, "type").as_string().as_deref() != Some("on") {
                pad.set(-1);
                return;
            }
            let i = js::get(&e, "index").as_f64().unwrap_or(-1.0) as i32;
            pad.set(i);
            match i {
                0 => rec.alternar(),
                1 if !grabando.get_untracked() => escuchar(),
                2 => {
                    let _ = js::call(&player(), "stop", &[]);
                }
                _ => {}
            }
        },
    );
    Effect::new(move |_| {
        let m = melodia.get();
        if let (Some(el), Some(m)) = (pentagrama_ref.get(), m) {
            pintar_melodia(&el, &m);
        }
    });

    let conectado = move || estado.with(EstadoMidi::conectado);

    view! {
        <div class="card" style="margin-top: 18px">
            <div class="row">
                <h3 style="margin: 0px">"Grabar desde el teclado MIDI"</h3>
                <EstadoTeclado estado manager compacto=true />
            </div>
            <p class="muted" style="font-size: 13px">
                {move || format!("Toca tu propia melodía: se graba a {} BPM y se ajusta a la rejilla elegida. Con el metrónomo activado hay un compás de cuenta atrás antes de empezar.", tempo.get())}
            </p>
            <BarraGrabacion rec />
            <Show when=move || melodia.with(Option::is_some)>
                <div class="notation" node_ref=pentagrama_ref style="margin-top: 12px"></div>
                <div class="row" style="margin-top: 10px">
                    <button class="btn" on:click=move |_| escuchar() disabled=move || grabando.get()>"Escuchar"</button>
                    <Show when=move || acompanamiento.with(Option::is_some)>
                        <label class="row" style="gap: 6px">
                            <input type="checkbox" prop:checked=move || con_acordes.get() on:change=move |e| con_acordes.set(event_target_checked(&e)) />
                            <span class="muted" style="font-size: 13px">"Con la progresión guía"</span>
                        </label>
                    </Show>
                    <button class="btn ghost" disabled=move || grabando.get() on:click=move |_| {
                        if let Some(m) = melodia.get_untracked() { exportar_midi(m, tempo.get_untracked(), "melodia-grabada") }
                    }>"Exportar MIDI"</button>
                    <button class="btn ghost" disabled=move || grabando.get() || generando.get() on:click=move |_| {
                        if let Some(m) = melodia.get_untracked() { exportar_audio(m, tempo.get_untracked(), fondo(), "melodia-grabada", generando) }
                    }>{move || if generando.get() { "Generando audio…" } else { "Exportar audio" }}</button>
                    <button class="btn ghost" on:click=move |_| melodia.set(None) disabled=move || grabando.get()>"Descartar"</button>
                    <div class="spacer"></div>
                    <span class="muted">{move || melodia.with(|m| m.as_ref().map(|m| format!("{} notas · {} compases", m.notes.len(), m.bars)).unwrap_or_default())}</span>
                </div>
            </Show>
            <Show when=move || melodia.with(Option::is_none) && !grabando.get() && !conectado()>
                <p class="muted" style="font-size: 13px; margin-bottom: 0px">
                    "Sin teclado conectado también puedes grabar con el teclado en pantalla de la pestaña MIDI."
                </p>
            </Show>
            <Show when=conectado>
                <div style="margin-top: 12px">
                    <LeyendaPads items=PADS activo=pad />
                </div>
            </Show>
        </div>
    }
}
