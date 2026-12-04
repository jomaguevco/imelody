//! «Teclado y grabación MIDI» (port de apps/studio/src/components/MidiPanel.tsx, con su `ControlsReadout`).
//! El teclado MIDI es el gestor compartido de JS (`imelodyIslands.midiKeyboard()`); la grabación, `MidiStatus`,
//! `PadLegend` y `MidiRecordBar` están en `comun::midi`. Leer `.mid` y exportar, @imelody/audio por el puente.
use imelody_core::melody::generator::Melody;
use imelody_core::song::song::js_number_to_string;
use imelody_core::theory::note::{from_midi, note_to_string};
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::JsValue;

use super::comun::midi::{gestor, usar_midi, BarraGrabacion, EstadoMidi, EstadoTeclado, Grabadora, LeyendaPads};
use super::comun::{archivo_elegido, audio_extra, exportador, leer_bytes, mensaje_error, pintar_melodia, player, texto_js};
use crate::ctx::Ctx;
use crate::js;

/// Teclado virtual: de C4 (MIDI 60) a C6 (MIDI 84), dos octavas.
const KEY_LO: i32 = 60;
const KEY_HI: i32 = 84;

fn es_negra(midi: i32) -> bool {
    [1, 3, 6, 8, 10].contains(&midi.rem_euclid(12))
}

/// Qué hacen los pads en este panel.
const PADS: [Option<&str>; 8] = [Some("Grabar / detener"), Some("Escuchar"), Some("Parar"), Some("Exportar MIDI"), None, None, None, None];

/// Mapa de fábrica del MiniLab 3 (MINILAB3 de @imelody/audio).
#[derive(Clone, PartialEq)]
struct Mapa {
    knobs: Vec<i32>,
    faders: Vec<i32>,
    mod_wheel: i32,
    sustain: i32,
}

fn numeros(v: &JsValue) -> Vec<i32> {
    js_sys::Array::from(v).iter().filter_map(|x| x.as_f64()).map(|x| x as i32).collect()
}

#[component]
pub fn Midi(ctx: Ctx) -> impl IntoView {
    let tempo = ctx.tempo;
    let pentagrama_ref = NodeRef::<html::Div>::new();
    let archivo_ref = NodeRef::<html::Input>::new();
    let rec = Grabadora::new(tempo);
    let (melodia, grabando) = (rec.melodia, rec.grabando);
    // Etiqueta de origen cuando la melodía viene de un archivo importado.
    let origen = RwSignal::new(None::<String>);
    let generando = RwSignal::new(false);
    let pad = RwSignal::new(-1);
    let estado = RwSignal::new(EstadoMidi::default());
    let mapa = RwSignal::new(None::<Mapa>);

    leptos::task::spawn_local(async move {
        if let Ok(a) = audio_extra().await {
            let m = js::get(&a, "MINILAB3");
            let n = |c: &str| js::get(&m, c).as_f64().unwrap_or(0.0) as i32;
            let _ = mapa.try_set(Some(Mapa { knobs: numeros(&js::get(&m, "knobs")), faders: numeros(&js::get(&m, "faders")), mod_wheel: n("modWheel"), sustain: n("sustain") }));
        }
    });

    // Una grabación nueva sustituye a lo importado.
    Effect::new(move |_| {
        if grabando.get() {
            origen.set(None);
        }
    });

    // Los errores de conexión se muestran en el aviso general de la app.
    let error = Memo::new(move |_| estado.with(|k| k.error.clone()));
    Effect::new(move |_| {
        if let Some(e) = error.get() {
            ctx.error(e);
        }
    });

    let nombre = move |importado: &'static str, grabado: &'static str| if origen.with_untracked(Option::is_some) { importado } else { grabado };

    let escuchar = move || {
        let Some(m) = melodia.get_untracked() else { return };
        let t = tempo.get_untracked();
        leptos::task::spawn_local(async move {
            if let Err(e) = js::call_async(&player(), "playMelody", &[js::to_js(&m), t.into()]).await {
                ctx.error(mensaje_error(&e, || texto_js(&e)));
            }
        });
    };

    let exportar_midi = move || {
        let Some(m) = melodia.get_untracked() else { return };
        let (t, n) = (tempo.get_untracked(), nombre("midi-importado", "grabacion-midi"));
        leptos::task::spawn_local(async move {
            let r = async {
                let ex = exportador().await?;
                let bytes = js::call(&ex, "melodyToMidi", &[js::to_js(&m), t.into()])?;
                js::call(&ex, "downloadMidi", &[bytes, n.into()])
            };
            if let Err(e) = r.await {
                web_sys::console::warn_2(&"Exportar MIDI:".into(), &e);
            }
        });
    };

    let exportar_audio = move || {
        let Some(m) = melodia.get_untracked() else { return };
        let (t, n) = (tempo.get_untracked(), nombre("midi-importado", "grabacion"));
        generando.set(true);
        leptos::task::spawn_local(async move {
            let r = async {
                let ex = exportador().await?;
                let opts = js::obj(&[("instrumentId", js::get(&player(), "instrument"))]);
                let bytes = js::call_async(&ex, "renderMelodyToWav", &[js::to_js(&m), t.into(), opts]).await?;
                js::call(&ex, "downloadWav", &[bytes, n.into()])
            };
            if let Err(e) = r.await {
                ctx.error(mensaje_error(&e, || "No se pudo renderizar el audio.".into()));
            }
            let _ = generando.try_set(false);
        });
    };

    let importar = move |f: web_sys::File| {
        leptos::task::spawn_local(async move {
            let Ok(bytes) = leer_bytes(&f).await else {
                ctx.error("No se pudo leer el archivo.");
                return;
            };
            let r = async {
                let a = audio_extra().await?;
                js::call(&a, "midiToMelody", &[bytes])
            };
            match r.await {
                Ok(v) => {
                    let Ok(m) = serde_wasm_bindgen::from_value::<Melody>(js::get(&v, "melody")) else {
                        ctx.error("No se pudo leer el archivo MIDI.");
                        return;
                    };
                    if m.notes.is_empty() {
                        ctx.error("El archivo MIDI no contenía notas.");
                        return;
                    }
                    let bpm = js_number_to_string(js::get(&v, "bpm").as_f64().unwrap_or(120.0));
                    let texto = format!("importado de {} · {} notas · {} BPM detectado", f.name(), m.notes.len(), bpm);
                    let _ = melodia.try_set(Some(m));
                    let _ = origen.try_set(Some(texto));
                }
                Err(e) => ctx.error(mensaje_error(&e, || "No se pudo leer el archivo MIDI.".into())),
            }
        });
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
                3 if !grabando.get_untracked() => exportar_midi(),
                _ => {}
            }
        },
    );
    // Al salir del panel se suelta lo que suene.
    on_cleanup(|| {
        let _ = js::call(&player(), "stop", &[]);
    });

    Effect::new(move |_| {
        let m = melodia.get();
        if let Some(el) = pentagrama_ref.get() {
            match m {
                Some(m) => pintar_melodia(&el, &m),
                None => el.set_inner_html(""),
            }
        }
    });

    let pulsar = move |midi: i32| gestor(manager, "press", &[midi.into(), 0.8.into()]);
    let soltar = move |midi: i32| gestor(manager, "release", &[midi.into()]);
    let pulsada = move |midi: i32| estado.with(|k| k.held.contains(&midi));
    let conectado = move || estado.with(EstadoMidi::conectado);
    let status = move || estado.with(|k| k.status.clone());
    let sin_melodia = move || melodia.with(Option::is_none);

    view! {
        <div class="panel">
            <h2>"Teclado y grabación MIDI"</h2>
            <p class="hint">
                "Conecta un teclado MIDI (por ejemplo, un Arturia MiniLab 3) o toca el teclado en pantalla: suena con el instrumento elegido arriba y responde a la fuerza de la pulsación y al pedal. Pulsa "
                <strong>"Grabar"</strong>
                {move || format!(" y lo que toques se captura como melodía, cuantizada a {} BPM: luego puedes escucharla, verla en el pentagrama y exportarla. También puedes ", tempo.get())}
                <strong>"importar"</strong>
                " un archivo "
                <code>".mid"</code>
                "."
            </p>

            <div class="row" style="margin-bottom: 14px">
                <EstadoTeclado estado manager />
                {move || (status() == "connected").then(|| view! {
                    <button class="btn ghost small" on:click=move |_| gestor(manager, "disconnect", &[])>"Desconectar"</button>
                })}
                <label class="row" style="gap: 6px" title="Si lo desactivas, el teclado solo se usa para grabar o reconocer acordes">
                    <input type="checkbox" prop:checked=move || estado.with(|k| k.sound)
                        on:change=move |e| gestor(manager, "setSound", &[event_target_checked(&e).into()]) />
                    <span class="muted" style="font-size: 13px">"Sonido al tocar"</span>
                </label>
                <span class="muted" style="font-size: 13px">
                    {move || match status().as_str() {
                        "idle" => "Opcional: el teclado en pantalla funciona sin conectar nada.",
                        "connected" if estado.with(|k| k.ports.is_empty()) => "Conecta el teclado por USB: se detecta solo.",
                        _ => "",
                    }}
                </span>
            </div>
            {move || (status() == "unsupported").then(|| view! {
                <p class="notice-warn">"Este navegador no soporta Web MIDI (prueba Chrome o Edge). El teclado en pantalla sí funciona."</p>
            })}
            {move || (status() == "denied").then(|| view! {
                <p class="notice-warn">"No se concedió acceso MIDI. Puedes usar el teclado en pantalla."</p>
            })}
            {move || estado.with(|k| k.ports.iter().any(|p| p.busy)).then(|| view! {
                <p class="notice-warn">
                    "Otro programa (por ejemplo, FL Studio) tiene abierto el puerto MIDI del teclado. Ciérralo o desactiva ese puerto allí para usarlo aquí."
                </p>
            })}

            <BarraGrabacion rec />
            <div class="row" style="margin: 8px 0px">
                <button class="btn ghost" on:click=move |_| escuchar() disabled=move || sin_melodia() || grabando.get()>"Escuchar"</button>
                <button class="btn ghost" on:click=move |_| exportar_midi() disabled=move || sin_melodia() || grabando.get()>"Exportar MIDI"</button>
                <button class="btn ghost" on:click=move |_| exportar_audio() disabled=move || sin_melodia() || grabando.get() || generando.get()>
                    {move || if generando.get() { "Generando audio…" } else { "Exportar audio" }}
                </button>
                <button class="btn ghost" on:click=move |_| { if let Some(i) = archivo_ref.get() { i.click() } } disabled=move || grabando.get()>
                    "Importar MIDI"
                </button>
                <button class="btn ghost" on:click=move |_| { melodia.set(None); origen.set(None); } disabled=move || sin_melodia() || grabando.get()>
                    "Limpiar"
                </button>
                <input node_ref=archivo_ref type="file" accept=".mid,.midi,audio/midi,audio/x-midi" style="display: none"
                    on:change=move |e| { if let Some(f) = archivo_elegido(&e) { importar(f) } } />
                <div class="spacer"></div>
                <span class="muted" style="font-size: 13px">
                    {move || if grabando.get() {
                        String::new()
                    } else if let Some(o) = origen.get() {
                        o
                    } else {
                        melodia.with(|m| m.as_ref().map(|m| format!("{} notas grabadas", m.notes.len())).unwrap_or_else(|| "Sin grabación".into()))
                    }}
                </span>
            </div>

            <p class="muted" style="min-height: 18px; margin: 0px 0px 12px; font-size: 13px">
                {move || {
                    let mut held = estado.with(|k| k.held.clone());
                    if held.is_empty() {
                        return " ".to_string();
                    }
                    held.sort();
                    format!("Sonando: {}", held.iter().map(|m| note_to_string(&from_midi(*m, false))).collect::<Vec<_>>().join(" · "))
                }}
            </p>

            // Teclado en pantalla
            <div class="kbd" on:pointerleave=move |_| {
                // Si el puntero sale del teclado con el botón pulsado, soltamos todo.
                for m in estado.with_untracked(|k| k.held.clone()) {
                    if (KEY_LO..=KEY_HI).contains(&m) {
                        soltar(m);
                    }
                }
            }>
                {(KEY_LO..=KEY_HI).map(|m| {
                    let nombre = note_to_string(&from_midi(m, false));
                    let etiqueta = if m.rem_euclid(12) == 0 { nombre.clone() } else { String::new() };
                    view! {
                        <button type="button"
                            class=move || format!("key {} {}", if es_negra(m) { "black" } else { "white" }, if pulsada(m) { "held" } else { "" })
                            on:pointerdown=move |e: web_sys::PointerEvent| {
                                if let Some(t) = e.current_target() {
                                    let _ = js::call(&t, "setPointerCapture", &[e.pointer_id().into()]);
                                }
                                pulsar(m);
                            }
                            on:pointerup=move |_| soltar(m)
                            on:pointerenter=move |e: web_sys::PointerEvent| { if e.buttons() != 0 { pulsar(m) } }
                            on:pointerleave=move |e: web_sys::PointerEvent| { if e.buttons() != 0 { soltar(m) } }
                            title=nombre>
                            <span>{etiqueta}</span>
                        </button>
                    }
                }).collect_view()}
            </div>

            <Show when=move || !sin_melodia()>
                <div class="notation" node_ref=pentagrama_ref style="margin-top: 16px"></div>
                <p class="muted" style="font-size: 12px; margin-top: 6px">
                    "El pentagrama muestra las notas en orden; los silencios y solapes no se dibujan, pero sí se respetan al reproducir y exportar."
                </p>
            </Show>

            <Show when=conectado>
                <div class="card" style="margin-top: 16px">
                    <h3 style="margin-top: 0px">"Controles del teclado"</h3>
                    <p class="muted" style="font-size: 13px; margin-top: 0px">
                        {format!("Pads (banco A o B): {} acciones en este panel. En Progresiones los pads añaden y borran acordes.", PADS.iter().filter(|p| p.is_some()).count())}
                    </p>
                    <LeyendaPads items=PADS activo=pad />
                    <Controles estado mapa />
                </div>
            </Show>
        </div>
    }
}

/// Lectura en vivo de encoders, faders, rueda de modulación y pitch bend (port de `ControlsReadout`).
#[component]
fn Controles(estado: RwSignal<EstadoMidi>, mapa: RwSignal<Option<Mapa>>) -> impl IntoView {
    let pct = |x: f64| format!("{}%", js_number_to_string(x));
    view! {
        <div class="midi-controls">
            {move || {
                let Some(mp) = mapa.get() else { return vec![] };
                let mut items: Vec<(String, i32)> = mp.knobs.iter().enumerate().map(|(i, n)| (format!("Encoder {}", i + 1), *n)).collect();
                items.extend(mp.faders.iter().enumerate().map(|(i, n)| (format!("Fader {}", i + 1), *n)));
                items.push(("Modulación".into(), mp.mod_wheel));
                // Controles que no están en el mapa de fábrica (otro controlador o mapa cambiado).
                let (cc, ultimo) = estado.with(|k| (k.cc.clone(), k.last_cc));
                let mut extra: Vec<i32> = cc.iter().map(|(n, _)| *n).filter(|n| !items.iter().any(|i| i.1 == *n) && *n != mp.sustain).collect();
                extra.sort();
                items.extend(extra.into_iter().map(|n| (format!("CC {n}"), n)));
                items
                    .into_iter()
                    .map(|(etiqueta, n)| {
                        let valor = cc.iter().find(|(c, _)| *c == n).map(|(_, v)| *v).unwrap_or(0.0);
                        view! {
                            <div class=format!("midi-ctl {}", if ultimo == Some(n) { "recent" } else { "" }) title=format!("CC {n}")>
                                {etiqueta}
                                <div class="midi-ctl-bar"><span style=format!("width: {}", pct(valor / 127.0 * 100.0))></span></div>
                            </div>
                        }
                    })
                    .collect::<Vec<_>>()
            }}
            <div class="midi-ctl" title="Pitch bend">
                "Pitch bend"
                <div class="midi-ctl-bar bend">
                    <span style=move || {
                        let pb = estado.with(|k| k.pitch_bend);
                        format!("margin-left: {}; width: {}", pct(50.0 + pb.min(0.0) * 50.0), pct(pb.abs() * 50.0))
                    }></span>
                </div>
            </div>
        </div>
    }
}
