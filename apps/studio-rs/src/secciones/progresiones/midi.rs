//! «Desde el teclado MIDI» (port de MidiProgression.tsx, con MidiStatus y PadLegend de MidiStatus.tsx): construye
//! una progresión tocando acordes en el teclado. El teclado MIDI compartido sigue en JS (useMidiKeyboard.ts); se usa
//! por `imelodyIslands.midiTeclado`.
use imelody_core::analysis::listen::spell_pitch_class;
use imelody_core::theory::chord::{chord_label, chord_symbol, detect_chords, with_bass, Chord};
use imelody_core::theory::key::Key;
use imelody_core::theory::note::{chroma, from_midi, note_to_string, Note};
use imelody_core::theory::roman::romans_from_progression;
use leptos::prelude::*;
use serde_json::Value;
use wasm_bindgen::JsValue;

use crate::js;

const STORAGE_KEY: &str = "imelody.progressions.midi";
const MODE_KEY: &str = "imelody.progressions.midiMode";
const SUSTAIN: f64 = 64.0;

/// Pads en Progresiones (banco A o B, igual).
const PADS: [Option<&str>; 8] = [Some("Añadir acorde"), Some("Borrar el último"), Some("Escuchar"), Some("Parar"), None, None, None, None];

/// Reconoce el acorde de un conjunto de teclas MIDI, escrito según la tonalidad. La nota más grave decide el bajo:
/// si no es la fundamental, sale como acorde con barra (C/E).
pub fn acorde_de_midis(midis: &[i32], k: &Key) -> Option<Chord> {
    let mut orden = midis.to_vec();
    orden.sort();
    orden.dedup();
    if orden.len() < 2 {
        return None;
    }
    let (mut vistas, mut notas) = (Vec::new(), Vec::<Note>::new());
    for m in &orden {
        let pc = m.rem_euclid(12);
        if vistas.contains(&pc) {
            continue;
        }
        vistas.push(pc);
        notas.push(spell_pitch_class(pc, Some(k)));
    }
    if notas.len() < 2 {
        return None;
    }
    let c = detect_chords(&notas).into_iter().next()?;
    let bajo = orden[0].rem_euclid(12);
    if chroma(&c.root) == bajo {
        return Some(c);
    }
    let b = c.notes.iter().find(|n| chroma(n) == bajo).copied().unwrap_or(notas[0]);
    Some(with_bass(&c, &b))
}

fn cargar() -> Vec<Chord> {
    let v: Value = js::storage_get(STORAGE_KEY).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
    v.as_array().map(|a| a.iter().filter_map(|c| serde_json::from_value(c.clone()).ok()).collect()).unwrap_or_default()
}

/// Estado del teclado MIDI compartido (lo que pinta esta sección).
#[derive(Clone, Default, PartialEq)]
pub struct Teclado {
    pub status: String,
    pub ports: Vec<Value>,
    pub device_label: Option<String>,
    pub held: Vec<i32>,
    pub sustain: bool,
}

fn held_de(v: &Value) -> Vec<i32> {
    v.get("held").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_i64).map(|m| m as i32).collect()).unwrap_or_default()
}

/// Se suscribe al teclado MIDI mientras viva el componente. Devuelve el estado y el puente (para `conectar`).
pub fn usar_teclado(nota: impl Fn(Value) + 'static, pad: impl Fn(Value) + 'static, cc: impl Fn(Value) + 'static) -> (RwSignal<Teclado>, StoredValue<JsValue, LocalStorage>) {
    let estado = RwSignal::new(Teclado { status: "idle".into(), ..Default::default() });
    let cbs = js::obj(&[
        (
            "estado",
            js::cb1(move |v| {
                let v = js::to_js_value(&v);
                estado.try_set(Teclado {
                    status: v.get("status").and_then(Value::as_str).unwrap_or("idle").to_string(),
                    ports: v.get("ports").and_then(Value::as_array).cloned().unwrap_or_default(),
                    device_label: v.get("deviceLabel").and_then(Value::as_str).map(String::from),
                    held: held_de(&v),
                    sustain: v.get("sustain").and_then(Value::as_bool).unwrap_or(false),
                });
            }),
        ),
        ("nota", js::cb1(move |v| nota(js::to_js_value(&v)))),
        ("pad", js::cb1(move |v| pad(js::to_js_value(&v)))),
        ("cc", js::cb1(move |v| cc(js::to_js_value(&v)))),
    ]);
    let puente = js::call(&js::islas(), "midiTeclado", &[cbs]).unwrap_or(JsValue::UNDEFINED);
    let puente = StoredValue::new_local(puente);
    on_cleanup(move || {
        if let Some(p) = puente.try_get_value() {
            let _ = js::call(&p, "cerrar", &[]);
        }
    });
    (estado, puente)
}

/// Indicador compacto del teclado MIDI (MidiStatus compact): punto de estado + nombre del aparato.
pub fn estado_midi(kb: RwSignal<Teclado>, puente: StoredValue<JsValue, LocalStorage>) -> impl IntoView {
    let datos = Memo::new(move |_| {
        let k = kb.get();
        let ocupado = k.ports.iter().any(|p| p.get("busy").and_then(Value::as_bool).unwrap_or(false));
        let aparato = k.status == "connected" && !k.ports.is_empty();
        let etiqueta = k.device_label.clone().unwrap_or_default();
        let (mut tono, mut texto, mut titulo) =
            ("off", "Conectar teclado MIDI".to_string(), "Conecta un teclado o controlador MIDI (por ejemplo, Arturia MiniLab 3).".to_string());
        match k.status.as_str() {
            "unsupported" => {
                texto = "MIDI no disponible".into();
                titulo = "Este navegador no soporta Web MIDI. Usa la app de escritorio, Chrome o Edge.".into();
            }
            "connecting" => texto = "Conectando MIDI…".into(),
            "denied" => {
                tono = "warn";
                texto = "MIDI sin permiso".into();
                titulo = "No se concedió acceso MIDI. Pulsa para volver a intentarlo.".into();
            }
            "connected" => {
                if !aparato {
                    tono = "warn";
                    texto = "Sin teclado MIDI".into();
                    titulo = "No se detecta ningún aparato. Conéctalo por USB: aparecerá aquí solo.".into();
                } else if ocupado {
                    tono = "warn";
                    texto = format!("{etiqueta} en uso por otro programa");
                    titulo = "Otro programa (por ejemplo, FL Studio) tiene abierto el puerto MIDI. Ciérralo o desactiva el puerto allí.".into();
                } else {
                    tono = "on";
                    texto = format!("{etiqueta} conectado");
                    titulo = k
                        .ports
                        .iter()
                        .map(|p| {
                            let nombre = p.get("name").and_then(Value::as_str).unwrap_or("");
                            let principal = p.get("main").and_then(Value::as_bool).unwrap_or(false);
                            format!("{nombre}{}", if principal { " (principal)" } else { "" })
                        })
                        .collect::<Vec<_>>()
                        .join(" · ");
                }
            }
            _ => {}
        }
        let pulsable = k.status == "idle" || k.status == "denied";
        (tono, texto, titulo, pulsable, aparato && k.sustain)
    });
    view! {
        <button
            type="button"
            class=move || format!("midi-status {} compact", datos.get().0)
            on:click=move |_| {
                if datos.get_untracked().3 {
                    let _ = js::call(&puente.get_value(), "conectar", &[]);
                }
            }
            disabled=move || !datos.get().3
            title=move || datos.get().2
            aria-live="polite"
        >
            <span class="midi-dot" aria-hidden="true"></span>
            <span class="midi-status-text">{move || datos.get().1}</span>
            {move || datos.get().4.then(|| view! { <span class="midi-tag">"Pedal"</span> })}
        </button>
    }
}

/// Leyenda de los pads del controlador: qué hace cada uno en este panel.
fn leyenda_pads(activo: RwSignal<i32>) -> impl IntoView {
    view! {
        <div class="midi-pads" aria-label="Pads del controlador">
            {PADS.iter().enumerate().map(|(i, l)| view! {
                <div class=move || format!("midi-pad {} {}", if l.is_some() { "" } else { "unused" }, if activo.get() == i as i32 { "hit" } else { "" })>
                    <span class="midi-pad-n">{format!("Pad {}", i + 1)}</span>
                    <span class="midi-pad-label">{l.unwrap_or("—")}</span>
                </div>
            }).collect_view()}
        </div>
    }
}

const CERRAR: &str = r#"<path d="M1 1l8 8M9 1L1 9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"></path>"#;

/// Construye una progresión tocando acordes en el teclado MIDI: el acorde que mantienes se reconoce en vivo y se
/// añade al soltarlo (o con un pad / el pedal, en modo manual).
#[component]
pub fn MidiProgresion(
    clave: Memo<Key>,
    al_tocar: Callback<Vec<Chord>>,
    al_parar: Callback<()>,
    como_tocarla: Callback<Vec<Chord>>,
    exportar: Callback<Vec<Chord>>,
) -> impl IntoView {
    let acordes = RwSignal::new(cargar());
    let modo = RwSignal::new(if js::storage_get(MODE_KEY).as_deref() == Some("manual") { "manual" } else { "release" });
    let abierto = RwSignal::new(false);
    let pad_hit = RwSignal::new(-1);
    let ultimo = RwSignal::new(None::<Chord>);
    // Mejor acorde reconocido durante la pulsación en curso (el de más notas).
    let gesto = StoredValue::new(None::<Chord>);
    let pedal = StoredValue::new(false);

    let cambiar = move |f: &dyn Fn(&mut Vec<Chord>)| {
        acordes.try_update(|v| {
            f(v);
            js::storage_set(STORAGE_KEY, &serde_json::to_string(v).unwrap_or_else(|_| "[]".into()));
        });
    };
    let elegir_modo = move |m: &'static str| {
        modo.set(m);
        js::storage_set(MODE_KEY, m);
    };
    let anadir = move |c: Option<Chord>| {
        if let Some(c) = c {
            cambiar(&|v| v.push(c.clone()));
        }
    };
    let clave_ahora = move || clave.try_get_untracked();
    // En modo manual: el acorde que suena ahora o, si ya se soltó, el último reconocido.
    let anadir_actual = move |held: &[i32]| {
        let Some(k) = clave_ahora() else { return };
        anadir(acorde_de_midis(held, &k).or_else(|| gesto.try_get_value().flatten()).or_else(|| ultimo.try_get_untracked().flatten()));
    };
    let borrar_ultimo = move || cambiar(&|v| {
        v.pop();
    });

    let (kb, puente) = usar_teclado(
        move |e| {
            let held = held_de(&e);
            let Some(k) = clave_ahora() else { return };
            if e.get("type").and_then(Value::as_str) == Some("on") {
                if let Some(c) = acorde_de_midis(&held, &k) {
                    let mejor = gesto.try_get_value().flatten().is_none_or(|g| c.notes.len() >= g.notes.len());
                    if mejor {
                        gesto.try_set_value(Some(c));
                    }
                }
                return;
            }
            if !held.is_empty() {
                return;
            }
            // Se soltó todo: fin del gesto.
            let g = gesto.try_get_value().flatten();
            gesto.try_set_value(None);
            if let Some(g) = g {
                ultimo.try_set(Some(g.clone()));
                if modo.try_get_untracked() == Some("release") {
                    anadir(Some(g));
                }
            }
        },
        move |e| {
            if e.get("type").and_then(Value::as_str) != Some("on") {
                pad_hit.try_set(-1);
                return;
            }
            let i = e.get("index").and_then(Value::as_i64).unwrap_or(-1) as i32;
            pad_hit.try_set(i);
            match i {
                0 => anadir_actual(&held_de(&e)),
                1 => borrar_ultimo(),
                2 => {
                    if let Some(v) = acordes.try_get_untracked() {
                        al_tocar.run(v);
                    }
                }
                3 => al_parar.run(()),
                _ => {}
            }
        },
        move |e| {
            if e.get("controller").and_then(Value::as_f64) != Some(SUSTAIN) {
                return;
            }
            let abajo = e.get("value").and_then(Value::as_f64).unwrap_or(0.0) >= 64.0;
            if abajo && pedal.try_get_value() == Some(false) && modo.try_get_untracked() == Some("manual") {
                anadir_actual(&held_de(&e));
            }
            pedal.try_set_value(abajo);
        },
    );

    let en_vivo = Memo::new(move |_| acorde_de_midis(&kb.get().held, &clave.get()));
    let conectado = move || kb.with(|k| k.status == "connected" && !k.ports.is_empty());
    let expandido = Memo::new(move |_| abierto.get() || conectado() || !acordes.with(Vec::is_empty));
    let vacia = move || acordes.with(Vec::is_empty);

    move || {
        if !expandido.get() {
            return view! {
                <div class="row" style="margin-top: 14px">
                    <strong>"Desde el teclado MIDI"</strong>
                    <span class="muted" style="font-size: 13px">"Toca acordes en tu teclado y se añaden a una progresión."</span>
                    {estado_midi(kb, puente)}
                    <button class="btn ghost small" on:click=move |_| abierto.set(true)>"Abrir"</button>
                </div>
            }
            .into_any();
        }
        view! {
            <div class="card" style="margin-top: 14px">
                <div class="row">
                    <h3 style="margin: 0">"Desde el teclado MIDI"</h3>
                    {estado_midi(kb, puente)}
                    <div class="spacer"></div>
                    <span class="muted" style="font-size: 13px">"Añadir al"</span>
                    <div class="seg" role="group" aria-label="Cuándo se añade el acorde">
                        <button type="button" class=move || if modo.get() == "release" { "active" } else { "" } on:click=move |_| elegir_modo("release")
                            title="El acorde se añade al soltar todas las teclas">"Soltar"</button>
                        <button type="button" class=move || if modo.get() == "manual" { "active" } else { "" } on:click=move |_| elegir_modo("manual")
                            title="El acorde se añade con el pad 1, el pedal de sustain o el botón Añadir">"Pad o pedal"</button>
                    </div>
                </div>

                <div class="midi-live" aria-live="polite">
                    {move || match en_vivo.get() {
                        Some(c) => {
                            let k = clave.get();
                            view! {
                                <span class="midi-live-chord">{chord_symbol(&c)}</span>
                                <span class="midi-live-sub">{format!("{} · {}", romans_from_progression(&k, &[c.clone()])[0], chord_label(&c))}</span>
                            }.into_any()
                        }
                        None => {
                            let held = kb.with(|k| k.held.clone());
                            let mut orden = held.clone();
                            orden.sort();
                            let nombres = orden.iter().map(|m| note_to_string(&from_midi(*m, false))).collect::<Vec<_>>().join(" ");
                            let texto = if held.len() == 1 {
                                format!("Nota {nombres}: añade al menos otra para formar un acorde")
                            } else if held.len() > 1 {
                                format!("{nombres}: no se reconoce como acorde")
                            } else if modo.get() == "release" {
                                "Mantén un acorde y suéltalo para añadirlo".into()
                            } else {
                                "Mantén un acorde y pulsa el pad 1 o el pedal para añadirlo".into()
                            };
                            view! { <span class="midi-live-chord none">{texto}</span> }.into_any()
                        }
                    }}
                    <div class="spacer"></div>
                    {move || (modo.get() == "manual").then(|| view! {
                        <button class="btn small" on:click=move |_| anadir_actual(&kb.get_untracked().held)
                            disabled=move || en_vivo.get().is_none() && ultimo.with(Option::is_none)>
                            {move || format!("Añadir {}", en_vivo.get().or_else(|| ultimo.get()).map(|c| chord_symbol(&c)).unwrap_or_default())}
                        </button>
                    })}
                </div>

                <div class="midi-prog">
                    {move || {
                        let lista = acordes.get();
                        let romanos = romans_from_progression(&clave.get(), &lista);
                        lista.iter().enumerate().map(|(i, c)| {
                            let s = chord_symbol(c);
                            view! {
                                <span class="midi-prog-chord">
                                    {s.clone()}" "<small>{romanos[i].clone()}</small>
                                    <button type="button" on:click=move |_| cambiar(&|v| { v.remove(i); })
                                        aria-label=format!("Quitar {s}") title="Quitar">
                                        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" inner_html=CERRAR></svg>
                                    </button>
                                </span>
                            }
                        }).collect_view()
                    }}
                    {move || vacia().then(|| view! { <span class="muted" style="font-size: 13px">"Aún no hay acordes."</span> })}
                </div>

                <div class="row">
                    <button class="btn small" on:click=move |_| al_tocar.run(acordes.get_untracked()) disabled=vacia>"Escuchar"</button>
                    <button class="btn ghost small" on:click=move |_| como_tocarla.run(acordes.get_untracked()) disabled=vacia>"Cómo tocarla"</button>
                    <button class="btn ghost small" on:click=move |_| exportar.run(acordes.get_untracked()) disabled=vacia>"Exportar MIDI"</button>
                    <button class="btn ghost small" on:click=move |_| borrar_ultimo() disabled=vacia>"Borrar el último"</button>
                    <button class="btn ghost small" on:click=move |_| cambiar(&|v| v.clear()) disabled=vacia>"Vaciar"</button>
                </div>

                <div style="margin-top: 12px">{leyenda_pads(pad_hit)}</div>
            </div>
        }
        .into_any()
    }
}
