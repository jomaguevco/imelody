//! «Editor de partitura» (port de apps/studio/src/components/ScoreEditorPanel.tsx): se compone clicando sobre el
//! pentagrama, con letra (una sílaba por nota) y un cursor que recorre la partitura al reproducir.
//! El pentagrama lo dibuja `renderScore` de @imelody/notation (VexFlow) y devuelve su geometría.
use imelody_core::melody::generator::{Melody, MelodyNote};
use imelody_core::song::song::js_number_to_string;
use imelody_core::theory::note::{js_space, note_to_string, pitch, Letter, Pitch, LETTERS};
use leptos::html;
use leptos::prelude::*;

use super::comun::midi::ahora;
use super::comun::{exportador, mensaje_error, player, texto_js};
use crate::ctx::Ctx;
use crate::js;

/// (pulsos, figura, nombre).
const DURACIONES: [(f64, &str, &str); 6] = [
    (4.0, "\u{1D15D}", "Redonda"),
    (2.0, "\u{1D157}\u{1D165}", "Blanca"),
    (1.5, "\u{2669}.", "Negra c/puntillo"),
    (1.0, "\u{2669}", "Negra"),
    (0.5, "\u{266A}", "Corchea"),
    (0.25, "\u{1D158}\u{1D165}\u{1D16F}", "Semicorchea"),
];

const ALTERACIONES: [(i32, &str); 3] = [(-1, "♭"), (0, "♮"), (1, "♯")];

/// F5 está en la línea superior de la clave de sol. Valor diatónico = octava*7 + grado (C=0).
const F5_DIATONICO: f64 = 5.0 * 7.0 + 3.0;

/// Geometría del pentagrama dibujado (lo que devuelve `renderScore`).
#[derive(Clone, PartialEq)]
struct Geom {
    width: f64,
    height: f64,
    top_line_y: f64,
    line_spacing: f64,
    stave_end_x: f64,
    note_xs: Vec<f64>,
}

/// Melodía de ejemplo: escala de Do mayor con solfeo, para no arrancar en vacío.
fn inicial() -> (Vec<(Pitch, f64)>, Vec<String>) {
    let seq = [(Letter::C, 4), (Letter::D, 4), (Letter::E, 4), (Letter::F, 4), (Letter::G, 4), (Letter::A, 4), (Letter::B, 4), (Letter::C, 5)];
    (
        seq.iter().map(|(l, o)| (pitch(*l, 0, *o), 1.0)).collect(),
        ["do", "re", "mi", "fa", "sol", "la", "si", "do"].iter().map(|s| s.to_string()).collect(),
    )
}

fn px(x: f64) -> String {
    format!("{}px", js_number_to_string(x))
}

/// Estado de la reproducción con cursor (Copy, para el bucle de `requestAnimationFrame`).
#[derive(Clone, Copy)]
struct Cursor {
    nodo: NodeRef<html::Div>,
    tocando: RwSignal<bool>,
    activo: RwSignal<i32>,
    raf: StoredValue<Option<AnimationFrameRequestHandle>>,
    inicio: StoredValue<f64>,
    activo_idx: StoredValue<i32>,
}

impl Cursor {
    fn terminar(self) {
        if let Some(h) = self.raf.try_get_value().flatten() {
            h.cancel();
        }
        let _ = self.raf.try_set_value(None);
        let _ = self.activo_idx.try_set_value(-1);
        let _ = self.activo.try_set(-1);
        let _ = self.tocando.try_set(false);
        if let Some(c) = self.nodo.get_untracked() {
            let _ = web_sys::HtmlElement::style(&c).set_property("opacity", "0");
        }
    }

    /// Un fotograma: mueve el cursor y la sílaba activa según el tiempo transcurrido.
    fn fotograma(self, tempo: f64, total: f64, inicios: std::rc::Rc<Vec<(f64, f64)>>, xs: std::rc::Rc<Vec<f64>>, fin_x: f64) {
        let Some(t0) = self.inicio.try_get_value() else { return };
        let pulso = (ahora() - t0) / 1000.0 * tempo / 60.0;
        if pulso >= total {
            self.terminar();
            return;
        }
        let i = inicios.iter().position(|(s, d)| pulso < s + d).unwrap_or(inicios.len() - 1);
        let (s, d) = inicios[i];
        let frac = ((pulso - s) / d).clamp(0.0, 1.0);
        let x0 = xs.get(i).copied().unwrap_or(0.0);
        let x1 = xs.get(i + 1).copied().unwrap_or(fin_x);
        if let Some(c) = self.nodo.get_untracked() {
            let st = web_sys::HtmlElement::style(&c);
            let _ = st.set_property("transform", &format!("translateX({})", px(x0 + frac * (x1 - x0))));
            let _ = st.set_property("opacity", "1");
        }
        if i as i32 != self.activo_idx.get_value() {
            self.activo_idx.set_value(i as i32);
            self.activo.set(i as i32);
        }
        let h = request_animation_frame_with_handle(move || self.fotograma(tempo, total, inicios, xs, fin_x)).ok();
        self.raf.set_value(h);
    }
}

#[component]
pub fn Editor(ctx: Ctx) -> impl IntoView {
    let tempo = ctx.tempo;
    let (notas0, letra0) = inicial();
    let texto0 = letra0.join(" ");
    let notas = RwSignal::new(notas0);
    let letra = RwSignal::new(letra0);
    let texto_letra = RwSignal::new(texto0);
    let compas = RwSignal::new(4.0_f64);
    let duracion = RwSignal::new(1.0_f64);
    let alteracion = RwSignal::new(0_i32);
    let generando = RwSignal::new(false);
    let geom = RwSignal::new(None::<Geom>);
    let pentagrama_ref = NodeRef::<html::Div>::new();
    let cursor = Cursor {
        nodo: NodeRef::<html::Div>::new(),
        tocando: RwSignal::new(false),
        activo: RwSignal::new(-1),
        raf: StoredValue::new(None),
        inicio: StoredValue::new(0.0),
        activo_idx: StoredValue::new(-1),
    };
    let tocando = cursor.tocando;

    // La melodía secuencial (los inicios se acumulan por duración).
    let melodia = Memo::new(move |_| {
        let bpb = compas.get();
        let mut inicio = 0.0;
        let notes = notas.with(|ns| {
            ns.iter()
                .map(|(p, d)| {
                    let n = MelodyNote { pitch: *p, start: inicio, duration: *d };
                    inicio += d;
                    n
                })
                .collect::<Vec<_>>()
        });
        Melody { notes, beats_per_bar: bpb, bars: (inicio / bpb).ceil().max(1.0), seed: 0.0 }
    });

    // Dibujo del pentagrama + geometría para el cursor y la letra.
    Effect::new(move |_| {
        let m = melodia.get();
        let Some(el) = pentagrama_ref.get() else { return };
        let notation = js::get(&js::islas(), "notation");
        let Ok(l) = js::call(&notation, "renderScore", &[el.into(), js::to_js(&m), js::obj(&[("clef", "treble".into())])]) else { return };
        let n = |c: &str| js::get(&l, c).as_f64().unwrap_or(0.0);
        geom.set(Some(Geom {
            width: n("width"),
            height: n("height"),
            top_line_y: n("topLineY"),
            line_spacing: n("lineSpacing"),
            stave_end_x: n("staveEndX"),
            note_xs: js_sys::Array::from(&js::get(&l, "noteXs")).iter().filter_map(|x| x.as_f64()).collect(),
        }));
    });

    on_cleanup(move || {
        if let Some(h) = cursor.raf.try_get_value().flatten() {
            h.cancel();
        }
    });

    let anadir_en = move |client_y: f64| {
        let Some(el) = pentagrama_ref.get_untracked() else { return };
        let Some(svg) = el.query_selector("svg").ok().flatten() else { return };
        let Some(g) = geom.get_untracked() else { return };
        let y = client_y - svg.get_bounding_client_rect().top();
        // Math.round de JS (las mitades hacia +∞).
        let paso = ((y - g.top_line_y) / (g.line_spacing / 2.0) + 0.5).floor();
        let valor = (F5_DIATONICO - paso).clamp(3.0 * 7.0, 7.0 * 7.0) as i32; // C3..C7
        let p = pitch(LETTERS[(valor % 7) as usize], alteracion.get_untracked(), valor.div_euclid(7));
        let d = duracion.get_untracked();
        notas.update(|ns| ns.push((p, d)));
    };

    let aplicar_letra = move |texto: String| {
        let silabas = texto.split(js_space).filter(|s| !s.is_empty()).map(String::from).collect();
        texto_letra.set(texto);
        letra.set(silabas);
    };

    let detener = move || {
        let _ = js::call(&player(), "stop", &[]);
        cursor.terminar();
    };

    let reproducir = move || {
        let m = melodia.get_untracked();
        if m.notes.is_empty() {
            return;
        }
        let t = tempo.get_untracked();
        let total = m.notes.iter().fold(0.0_f64, |s, n| s.max(n.start + n.duration));
        let inicios = std::rc::Rc::new(m.notes.iter().map(|n| (n.start, n.duration)).collect::<Vec<_>>());
        let g = geom.get_untracked();
        let xs = std::rc::Rc::new(g.as_ref().map(|g| g.note_xs.clone()).unwrap_or_default());
        let fin_x = g.as_ref().map(|g| g.stave_end_x).unwrap_or(0.0);

        tocando.set(true);
        cursor.activo.set(-1);
        cursor.activo_idx.set_value(-1);
        cursor.inicio.set_value(ahora());
        leptos::task::spawn_local(async move {
            if let Err(e) = js::call_async(&player(), "playMelody", &[js::to_js(&m), t.into()]).await {
                ctx.error(mensaje_error(&e, || texto_js(&e)));
            }
        });
        let h = request_animation_frame_with_handle(move || cursor.fotograma(t, total, inicios, xs, fin_x)).ok();
        cursor.raf.set_value(h);
    };

    let exportar_midi = move || {
        let (m, t) = (melodia.get_untracked(), tempo.get_untracked());
        leptos::task::spawn_local(async move {
            let r = async {
                let ex = exportador().await?;
                let bytes = js::call(&ex, "melodyToMidi", &[js::to_js(&m), t.into()])?;
                js::call(&ex, "downloadMidi", &[bytes, "partitura".into()])
            };
            if let Err(e) = r.await {
                web_sys::console::warn_2(&"Exportar MIDI:".into(), &e);
            }
        });
    };

    let exportar_audio = move || {
        let (m, t) = (melodia.get_untracked(), tempo.get_untracked());
        if m.notes.is_empty() {
            return;
        }
        generando.set(true);
        leptos::task::spawn_local(async move {
            let r = async {
                let ex = exportador().await?;
                let opts = js::obj(&[("instrumentId", js::get(&player(), "instrument"))]);
                let bytes = js::call_async(&ex, "renderMelodyToWav", &[js::to_js(&m), t.into(), opts]).await?;
                js::call(&ex, "downloadWav", &[bytes, "partitura".into()])
            };
            if let Err(e) = r.await {
                ctx.error(mensaje_error(&e, || "No se pudo renderizar el audio.".into()));
            }
            let _ = generando.try_set(false);
        });
    };

    let vacia = move || notas.with(Vec::is_empty);
    let ultima = move || notas.with(|ns| ns.last().map(|(p, _)| note_to_string(p)).unwrap_or_else(|| "—".into()));

    view! {
        <div class="panel">
            <h2>"Editor de partitura"</h2>
            <p class="hint">
                "Compón clicando sobre el pentagrama: la "<strong>"altura"</strong>" la marca dónde pinchas y la"
                <strong>" figura"</strong>" la eliges abajo. Escribe la letra (una sílaba por nota) y pulsa reproducir: el "
                <strong>"cursor recorre la partitura"</strong>" y la sílaba activa se ilumina, como en un editor de partituras."
            </p>

            // Paleta de figuras y alteraciones
            <div class="row gap" style="margin-bottom: 12px; align-items: center">
                <div class="field">
                    <label>"Figura"</label>
                    <div class="seg">
                        {DURACIONES.iter().map(|&(pulsos, figura, nombre)| view! {
                            <button class=move || if duracion.get() == pulsos { "active" } else { "" } title=nombre on:click=move |_| duracion.set(pulsos)>
                                {figura}
                            </button>
                        }).collect_view()}
                    </div>
                </div>
                <div class="field">
                    <label>"Alteración"</label>
                    <div class="seg">
                        {ALTERACIONES.iter().map(|&(valor, signo)| view! {
                            <button class=move || if alteracion.get() == valor { "active" } else { "" } on:click=move |_| alteracion.set(valor)>
                                {signo}
                            </button>
                        }).collect_view()}
                    </div>
                </div>
                <div class="field">
                    <label>"Compás"</label>
                    <select prop:value=move || compas.get().to_string() on:change=move |e| {
                        if let Ok(v) = event_target_value(&e).parse() { compas.set(v) }
                    }>
                        {[2, 3, 4, 6].into_iter().map(|b| view! { <option value=b.to_string() selected=b == 4>{format!("{b}/4")}</option> }).collect_view()}
                    </select>
                </div>
                <div class="spacer"></div>
                <span class="muted" style="font-size: 13px">{move || format!("{} notas · última: {}", notas.with(Vec::len), ultima())}</span>
            </div>

            // Pentagrama interactivo con cursor y letra
            <div class="score-scroll">
                <div class="score-inner" style:width=move || px(geom.with(|g| g.as_ref().map_or(540.0, |g| g.width)))
                    style:height=move || px(geom.with(|g| g.as_ref().map_or(210.0, |g| g.height)) + 30.0)>
                    <div class="notation score-staff" node_ref=pentagrama_ref title="Clic para añadir una nota a esa altura"
                        on:click=move |e| { if !tocando.get_untracked() { anadir_en(e.client_y() as f64) } }></div>
                    <div node_ref=cursor.nodo class="score-cursor"
                        style:top=move || px(geom.with(|g| g.as_ref().map_or(0.0, |g| g.top_line_y - g.line_spacing)))
                        style:height=move || px(geom.with(|g| g.as_ref().map_or(0.0, |g| g.line_spacing * 6.0)))
                        style:opacity="0"></div>
                    {move || {
                        let Some(g) = geom.get() else { return vec![] };
                        let activo = cursor.activo.get();
                        letra.get().into_iter().enumerate().filter(|(i, _)| *i < g.note_xs.len()).map(|(i, silaba)| view! {
                            <span class=if i as i32 == activo { "score-syllable active" } else { "score-syllable" }
                                style:left=px(g.note_xs[i]) style:top=px(g.top_line_y + g.line_spacing * 5.4)>
                                {silaba}
                            </span>
                        }).collect::<Vec<_>>()
                    }}
                </div>
            </div>

            // Transporte y edición
            <div class="row" style="margin-top: 14px">
                {move || if tocando.get() {
                    view! { <button class="btn" on:click=move |_| detener()>"■ Detener"</button> }.into_any()
                } else {
                    view! { <button class="btn" on:click=move |_| reproducir() disabled=vacia>"▶ Reproducir"</button> }.into_any()
                }}
                <button class="btn ghost" on:click=move |_| notas.update(|ns| { ns.pop(); }) disabled=move || vacia() || tocando.get()>"⌫ Borrar última"</button>
                <button class="btn ghost" on:click=move |_| notas.set(vec![]) disabled=move || vacia() || tocando.get()>"Vaciar"</button>
                <div class="spacer"></div>
                <button class="btn ghost" on:click=move |_| exportar_midi() disabled=vacia>"MIDI"</button>
                <button class="btn ghost" on:click=move |_| exportar_audio() disabled=move || vacia() || generando.get()>
                    {move || if generando.get() { "Audio…" } else { "Audio" }}
                </button>
            </div>

            // Letra
            <div class="field" style="margin-top: 14px">
                <label>"Letra · una sílaba por nota (separa con espacios)"</label>
                <textarea prop:value=move || texto_letra.get() on:input=move |e| aplicar_letra(event_target_value(&e))
                    rows="2" placeholder="do re mi fa sol…" style="width: 100%"></textarea>
            </div>
        </div>
    }
}
