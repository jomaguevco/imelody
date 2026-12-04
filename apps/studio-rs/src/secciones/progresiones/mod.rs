//! «Progresiones» (port de apps/studio/src/components/ProgressionPanel.tsx). Progresiones para practicar en tu
//! tonalidad, el catálogo por estilo y ánimo, las tuyas (de Escuchar o de otra pestaña) y crear (teclado MIDI o
//! grados). «Cómo tocarla» enseña cada acorde en el instrumento elegido.
pub mod diagramas;
mod midi;

use std::time::Duration;

use imelody_core::songs::songbook::{song_chords, SongbookEntry, SONGBOOK};
use imelody_core::songs::structure::transpose_symbol;
use imelody_core::theory::chord::{chord_label, chord_symbol, parse_chord_symbol, Chord};
use imelody_core::theory::key::{key, key_to_string, relative_key, Key, Mode};
use imelody_core::theory::note::{chroma, note_to_string};
use imelody_core::theory::progression::{
    detect_cadence, progression_from, progression_genres, suggest_progressions, Progression, ProgressionFilter, PRACTICE_TEMPLATE, PROGRESSION_TEMPLATES,
};
use imelody_core::theory::roman::romans_from_progression;
use leptos::prelude::*;
use serde_json::{json, Value};
use wasm_bindgen::JsValue;

use crate::ctx::Ctx;
use crate::js;
use diagramas::{acorde_en, INSTRUMENTOS};
use midi::MidiProgresion;

const MOODS: [(&str, &str); 8] = [
    ("happy", "Alegre"),
    ("sad", "Triste"),
    ("epic", "Épico"),
    ("tense", "Tenso"),
    ("dreamy", "Soñador"),
    ("nostalgic", "Nostálgico"),
    ("dark", "Oscuro"),
    ("jazzy", "Jazz"),
];

fn cadencia(c: &str) -> &'static str {
    match c {
        "authentic" => "Cadencia auténtica (V–I)",
        "plagal" => "Cadencia plagal (IV–I)",
        "half" => "Semicadencia (→V)",
        "deceptive" => "Cadencia rota",
        _ => "",
    }
}

/// PROGRESSION_STYLES de @imelody/audio (player.ts): id, etiqueta, pista.
const ESTILOS: [(&str, &str, &str); 6] = [
    ("pop", "Rasgueo pop", "Abajo, abajo-arriba, arriba-abajo-arriba: el de la mayoría de canciones"),
    ("balada", "Balada", "Rasgueo suave y abierto, deja sonar las cuerdas"),
    ("rock", "Rock", "Corcheas hacia abajo con acento en cada pulso"),
    ("reggae", "Reggae / ska", "Golpes cortos a contratiempo"),
    ("arpegio", "Arpegio", "Punteado nota a nota (bajo y luego las agudas)"),
    ("bloque", "Acorde entero", "Cada acorde de golpe, como antes"),
];

const INSTRUMENT_KEY: &str = "imelody.progressions.instrument";
const STYLE_KEY: &str = "imelody.progressions.style";
/// Progresión que otras pestañas (Escuchar, Partituras, Vídeos) mandan a esta para tocarla.
const SHARED_PROGRESSION_KEY: &str = "imelody.progressions.shared";
const LISTEN_SESSION_KEY: &str = "imelody.listen.session";

/// Notas de cómo tocar cada instrumento que no se ven en el diagrama.
fn consejo(kind: &str) -> &'static str {
    match kind {
        "guitar" => "Rasguea de la cuerda marcada hacia la aguda; las cuerdas marcadas con una cruz no se tocan.",
        "ukelele" => "La 4.ª cuerda (Sol) es aguda: el acorde suena \"abierto\" aunque la toques.",
        "bass" => "En el bajo se toca sobre todo la fundamental (la marcada en lila): prueba fundamental + quinta, o un arpegio.",
        "charango" => "Cada orden son dos cuerdas: pisa las dos a la vez. Rasguea suave y rápido.",
        "violin" => "Toca las notas marcadas como arpegio o en dobles cuerdas (dos cuerdas vecinas a la vez).",
        "piano" => "Mano derecha: las teclas marcadas. Mano izquierda: la fundamental (en lila) una o dos octavas más abajo.",
        _ => "",
    }
}

/// Progresiones para practicar (las «Ejercicio» del cancionero).
fn practica() -> Vec<&'static SongbookEntry> {
    SONGBOOK.iter().filter(|s| s.artist.contains("Ejercicio")).collect()
}

/// Canciones de ejemplo de una progresión de estudio del cancionero (las de su plantilla).
fn canciones_practica(id: &str) -> Vec<String> {
    let t = PRACTICE_TEMPLATE.get(id).and_then(|p| PROGRESSION_TEMPLATES.iter().find(|x| &x.id == p));
    t.and_then(|t| t.songs.clone()).unwrap_or_default()
}

/// El tono escrito en el cancionero («Am», «Bb») como tonalidad.
fn tono_de(s: &SongbookEntry) -> Option<Key> {
    let c = parse_chord_symbol(&s.key)?;
    let menor = s.key.ends_with('m') && !s.key.to_lowercase().contains("maj");
    Some(key(&c.root, if menor { Mode::Minor } else { Mode::Major }))
}

/// Las progresiones de estudio, en TU tonalidad: se pasan a grados en su tono y se rehacen en el tuyo (las menores,
/// en tu relativa menor si estás en mayor, y al revés).
fn practica_en(s: &SongbookEntry, k: &Key) -> (Vec<Chord>, Key) {
    let acordes = song_chords(s);
    let Some(desde) = tono_de(s) else { return (acordes, *k) };
    let a = if desde.mode == k.mode { *k } else { relative_key(k) };
    let p = progression_from(&a, &romans_from_progression(&desde, &acordes));
    if p.chords.len() == acordes.len() {
        return (p.chords, a);
    }
    // Algún acorde sin grado claro: se transporta por semitonos.
    let semis = (chroma(&a.tonic) - chroma(&desde.tonic)).rem_euclid(12);
    let movidos = acordes.iter().map(|c| parse_chord_symbol(&transpose_symbol(&chord_symbol(c), semis as f64)).unwrap_or_else(|| c.clone())).collect();
    (movidos, a)
}

/// `texto.replace(/patrón/flags, por)` con la expresión regular de JS (misma semántica que en React).
fn reemplazar(texto: &str, patron: &str, flags: &str, por: &str) -> String {
    js_sys::JsString::from(texto).replace_by_pattern(&js_sys::RegExp::new(patron, flags), por).into()
}

/// El título sin el tono fijo («ii–V–I en Do» → «ii–V–I»): ahora suena en el tuyo.
fn titulo_sin_tono(t: &str) -> String {
    reemplazar(t, r" en (Do|Re|Mi|Fa|Sol|La|Si)( ?(♭|♯|#|b|bemol|sostenido))?( menor| mayor)?(?=$| \(|\))", "", "")
}

fn acordes_de(v: &Value) -> Vec<Chord> {
    v.as_array().map(|a| a.iter().filter_map(|c| serde_json::from_value(c.clone()).ok()).collect()).unwrap_or_default()
}

/// La progresión que guardaste escuchando tu instrumento.
fn escuchadas() -> Vec<Chord> {
    let v: Value = js::storage_get(LISTEN_SESSION_KEY).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
    v.get("chords").and_then(Value::as_array).map(|a| a.iter().filter_map(|c| c.get("chord").and_then(|c| serde_json::from_value(c.clone()).ok())).collect()).unwrap_or_default()
}

#[derive(Clone, PartialEq)]
struct Compartida {
    title: String,
    chords: Vec<Chord>,
    pending: bool,
    json: Value,
}

/// La que mandó otra pestaña (desglose de una partitura o de un vídeo).
fn compartida() -> Option<Compartida> {
    let v: Value = js::storage_get(SHARED_PROGRESSION_KEY).and_then(|s| serde_json::from_str(&s).ok())?;
    let chords = acordes_de(v.get("chords")?);
    if chords.is_empty() {
        return None;
    }
    Some(Compartida {
        title: v.get("title").and_then(Value::as_str).unwrap_or("").to_string(),
        chords,
        pending: v.get("pending").and_then(Value::as_bool).unwrap_or(false),
        json: v,
    })
}

fn mayuscula(g: &str) -> String {
    let mut c = g.chars();
    c.next().map(|p| p.to_uppercase().chain(c).collect()).unwrap_or_default()
}

fn player() -> JsValue {
    js::get(&js::islas(), "player")
}

/// Llama al reproductor sin esperar (como el `void player.…` de React).
fn tocar(metodo: &'static str, args: Vec<JsValue>) {
    leptos::task::spawn_local(async move {
        if let Err(e) = js::call_async(&player(), metodo, &args).await {
            web_sys::console::warn_2(&format!("reproductor.{metodo}:").into(), &e);
        }
    });
}

fn parar() {
    let _ = js::call(&player(), "stop", &[]);
}

#[component]
pub fn Progresiones(ctx: Ctx) -> impl IntoView {
    let clave = ctx.clave;
    let tempo = ctx.tempo;
    let mood = RwSignal::new("all".to_string());
    let genre = RwSignal::new("all".to_string());
    let genres = StoredValue::new(progression_genres());
    let custom = RwSignal::new("I V vi IV".to_string());
    let kind = RwSignal::new(js::storage_get(INSTRUMENT_KEY).filter(|s| INSTRUMENTOS.iter().any(|i| i.0 == s)).unwrap_or_else(|| "guitar".into()));
    let selected = RwSignal::new(None::<(String, Vec<Chord>)>);
    let mine = RwSignal::new(escuchadas());
    let shared = RwSignal::new(None::<Compartida>);
    let style = RwSignal::new(js::storage_get(STYLE_KEY).filter(|s| ESTILOS.iter().any(|e| e.0 == s)).unwrap_or_else(|| "pop".into()));
    let tab = RwSignal::new("popular");
    let playing = RwSignal::new(None::<String>);
    let temporizador = StoredValue::new(None::<TimeoutHandle>);

    // Al abrir la pestaña se recoge lo último que guardaste escuchando o lo que mandó otra pestaña. Solo se abre
    // sola si acaba de llegar de otra pestaña; luego queda como tarjeta, sin reabrirse.
    {
        let s = compartida();
        if let Some(s) = s.as_ref().filter(|s| s.pending) {
            selected.set(Some((s.title.clone(), s.chords.clone())));
            let mut j = s.json.clone();
            j["pending"] = json!(false);
            js::storage_set(SHARED_PROGRESSION_KEY, &j.to_string());
            tab.set("mine");
        }
        shared.set(s);
    }

    let suggestions = Memo::new(move |_| {
        let (m, g) = (mood.get(), genre.get());
        let f = ProgressionFilter { mood: (m != "all").then_some(m), genre: (g != "all").then_some(g) };
        suggest_progressions(&clave.get(), &f)
    });
    let custom_prog = Memo::new(move |_| {
        let romanos: Vec<String> = custom.get().split_whitespace().map(String::from).collect();
        progression_from(&clave.get(), &romanos)
    });
    let pulsos = move || if style.get_untracked() == "bloque" { 2.0 } else { 4.0 };

    // Rasgueos y arpegio: un compás por acorde; en bloque, 2 pulsos.
    let play = move |chords: Vec<Chord>| {
        if chords.is_empty() {
            return;
        }
        parar();
        let opts = js::obj(&[("beatsPerChord", pulsos().into())]);
        tocar("playProgressionStyled", vec![js::to_js(&chords), tempo.get_untracked().into(), style.get_untracked().into(), opts]);
    };
    let hear = move |c: &Chord| {
        parar();
        tocar("playChord", vec![js::to_js(c), 1.2.into()]);
    };
    let export_midi = move |p: &Progression, nombre: &str| {
        let _ = js::call(&js::islas(), "descargarProgresionMidi", &[js::to_js(p), tempo.get_untracked().into(), 2.into(), nombre.into()]);
    };
    let choose = move |title: String, chords: Vec<Chord>| {
        selected.set(Some((title, chords)));
        request_animation_frame(|| {
            if let Some(el) = document().get_element_by_id("prog-howto") {
                let _ = js::call(&el.into(), "scrollIntoView", &[js::obj(&[("behavior", "smooth".into()), ("block", "start".into())])]);
            }
        });
    };
    // Qué fila está sonando (para el botón ▶/■).
    let toggle = move |id: String, chords: Vec<Chord>| {
        if let Some(t) = temporizador.get_value() {
            t.clear();
            temporizador.set_value(None);
        }
        if playing.get_untracked().as_deref() == Some(id.as_str()) {
            parar();
            playing.set(None);
            return;
        }
        let largo = chords.len() as f64 * pulsos() * (60.0 / tempo.get_untracked()) * 1000.0 + 600.0;
        play(chords);
        playing.set(Some(id));
        if let Ok(t) = set_timeout_with_handle(move || playing.try_set(None).map_or((), |_| ()), Duration::from_millis(largo.max(0.0) as u64)) {
            temporizador.set_value(Some(t));
        }
    };
    on_cleanup(move || {
        if let Some(Some(t)) = temporizador.try_get_value() {
            t.clear();
        }
    });
    let sonando = move |id: &str| playing.with(|p| p.as_deref() == Some(id));

    let has_mine = move || mine.with(|m| !m.is_empty()) || shared.with(Option::is_some);

    // Todas, ordenadas por estilo (el primero de cada plantilla) y dentro, por fama (el orden del catálogo).
    let groups = Memo::new(move |_| {
        let g = genre.get();
        let mut m: Vec<(String, Vec<Progression>)> = Vec::new();
        for p in suggestions.get() {
            let grupo = if g != "all" { g.clone() } else { p.template.as_ref().and_then(|t| t.genres.first().cloned()).unwrap_or_else(|| "otras".into()) };
            match m.iter_mut().find(|x| x.0 == grupo) {
                Some(x) => x.1.push(p),
                None => m.push((grupo, vec![p])),
            }
        }
        let pos = |x: &str| genres.with_value(|gs| gs.iter().position(|y| y == x).map_or(-1, |i| i as i64));
        m.sort_by_key(|x| pos(&x.0));
        m
    });
    let style_hint = move || ESTILOS.iter().find(|e| e.0 == style.get()).map(|e| e.2);

    let cambiar_kind = move |k: String| {
        js::storage_set(INSTRUMENT_KEY, &k);
        kind.set(k);
    };
    let cambiar_style = move |s: String| {
        js::storage_set(STYLE_KEY, &s);
        style.set(s);
    };

    let fila = move |f: Fila| prog_row(f, playing, toggle, choose);

    view! {
        <div class="panel prog-panel">
            <div class="row prog-top">
                <h2 style="margin: 0">"Progresiones"</h2>
                <span class="muted" style="font-size: 13px">{move || format!("en {} · {} BPM", key_to_string(&clave.get()), tempo.get())}</span>
                <div class="spacer"></div>
                <label class="prog-pick">
                    <span>"Tocar con"</span>
                    <select prop:value=move || kind.get() on:change=move |e| cambiar_kind(event_target_value(&e))>
                        {INSTRUMENTOS.iter().map(|(k, l)| view! { <option value=*k>{*l}</option> }).collect_view()}
                    </select>
                </label>
                <label class="prog-pick" title=style_hint>
                    <span>"Ritmo"</span>
                    <select prop:value=move || style.get() on:change=move |e| cambiar_style(event_target_value(&e))>
                        {ESTILOS.iter().map(|(id, l, _)| view! { <option value=*id>{*l}</option> }).collect_view()}
                    </select>
                </label>
            </div>
            {move || style_hint().map(|h| view! { <p class="muted prog-stylehint">{h}</p> })}

            {move || selected.get().map(|(title, chords)| {
                let k = kind.get();
                let etiqueta = INSTRUMENTOS.iter().find(|i| i.0 == k).map(|i| i.1.to_lowercase()).unwrap_or_default();
                let clave_ahora = clave.get();
                let todos = chords.clone();
                view! {
                    <div class="card prog-howto" id="prog-howto" style="margin-top: 10px">
                        <div class="row">
                            <h3 style="margin: 0">{title}</h3>
                            <span class="muted" style="font-size: 13px">{format!("en {etiqueta}")}</span>
                            <div class="spacer"></div>
                            <button class="btn small" on:click=move |_| toggle("howto".into(), todos.clone())>
                                {move || if sonando("howto") { "■ Parar" } else { "▶ Escuchar todo" }}
                            </button>
                            <button class="icon-btn" on:click=move |_| selected.set(None) aria-label="Cerrar" title="Cerrar">
                                <svg width="12" height="12" viewBox="0 0 10 10" aria-hidden="true" inner_html=r#"<path d="M1 1l8 8M9 1L1 9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"></path>"#></svg>
                            </button>
                        </div>
                        <p class="muted" style="font-size: 13px; margin: 8px 0 0">{consejo(&k)}</p>
                        <div class="prog-shapes">
                            {chords.into_iter().map(|c| {
                                let simbolo = chord_symbol(&c);
                                let romano = romans_from_progression(&clave_ahora, &[c.clone()]).remove(0);
                                let diagrama = acorde_en(&c, &k, true);
                                view! {
                                    <div class="prog-shape">
                                        <div class="row" style="justify-content: space-between; gap: 6px">
                                            <strong>{simbolo.clone()}</strong>
                                            <span class="muted" style="font-size: 12px">{romano}</span>
                                        </div>
                                        <span class="muted" style="font-size: 11px">{chord_label(&c)}</span>
                                        {diagrama}
                                        <button class="btn ghost small" on:click=move |_| hear(&c) aria-label=format!("Escuchar {simbolo}")>"Escuchar"</button>
                                    </div>
                                }
                            }).collect_view()}
                        </div>
                    </div>
                }
            })}

            <div class="seg prog-tabs" role="tablist">
                <button class=move || if tab.get() == "popular" { "active" } else { "" } on:click=move |_| tab.set("popular")>"Para practicar"</button>
                <button class=move || if tab.get() == "all" { "active" } else { "" } on:click=move |_| tab.set("all")>
                    {move || format!("Todas ({})", suggestions.with(Vec::len))}
                </button>
                {move || has_mine().then(|| view! {
                    <button class=move || if tab.get() == "mine" { "active" } else { "" } on:click=move |_| tab.set("mine")>"Las mías"</button>
                })}
                <button class=move || if tab.get() == "create" { "active" } else { "" } on:click=move |_| tab.set("create")>"Crear"</button>
            </div>

            {move || match tab.get() {
                "popular" => {
                    let k = clave.get();
                    view! {
                        <div class="prog-list">
                            {practica().into_iter().map(|s| {
                                let (chords, en) = practica_en(s, &k);
                                let title = titulo_sin_tono(&s.title);
                                let id = s.id.clone();
                                fila(Fila {
                                    id: s.id.clone(),
                                    tip: s.tip.clone().unwrap_or_default(),
                                    meta: format!("{} · en {}", s.genre, key_to_string(&en)),
                                    romans: romans_from_progression(&en, &chords),
                                    songs: canciones_practica(&s.id),
                                    song_key: en,
                                    title,
                                    chords,
                                    extra: view! {
                                        <button class="btn small ghost" on:click=move |_| ctx.abrir_explorar(json!(id.clone()), json!("progressions"))
                                            title="Con metrónomo, escuchándote por el micro">"Practicar"</button>
                                    }.into_any(),
                                    como: None,
                                })
                            }).collect_view()}
                        </div>
                    }.into_any()
                }
                "all" => view! {
                    <div class="row prog-filters">
                        <label class="prog-pick">
                            <span>"Estilo"</span>
                            <select prop:value=move || genre.get() on:change=move |e| genre.set(event_target_value(&e))>
                                <option value="all">"Todos"</option>
                                {genres.get_value().into_iter().map(|g| view! { <option value=g.clone()>{mayuscula(&g)}</option> }).collect_view()}
                            </select>
                        </label>
                        <label class="prog-pick">
                            <span>"Ánimo"</span>
                            <select prop:value=move || mood.get() on:change=move |e| mood.set(event_target_value(&e))>
                                <option value="all">"Todos"</option>
                                {MOODS.iter().map(|(id, l)| view! { <option value=*id>{*l}</option> }).collect_view()}
                            </select>
                        </label>
                    </div>
                    {move || {
                        let modo = clave.get().mode;
                        groups.get().into_iter().map(|(g, lista)| view! {
                            <div>
                                <h4 class="prog-group">{mayuscula(&g)}</h4>
                                <div class="prog-list">
                                    {lista.into_iter().map(|p| {
                                        let t = p.template.clone();
                                        let tid = t.as_ref().map(|t| t.id.clone()).unwrap_or_default();
                                        let nombre = t.as_ref().map(|t| t.name.clone()).unwrap_or_else(|| "Progresión".into());
                                        let tip = [t.as_ref().and_then(|t| t.description.clone()).unwrap_or_default(), cadencia(detect_cadence(&p)).to_string()]
                                            .into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · ");
                                        let archivo = if tid.is_empty() { "progresion".to_string() } else { tid.clone() };
                                        let pm = p.clone();
                                        fila(Fila {
                                            id: format!("t-{tid}"),
                                            title: nombre,
                                            tip,
                                            meta: if p.key.mode != modo { format!("en {}", key_to_string(&p.key)) } else { String::new() },
                                            romans: romans_from_progression(&p.key, &p.chords),
                                            songs: t.and_then(|t| t.songs).unwrap_or_default(),
                                            song_key: p.key,
                                            chords: p.chords,
                                            extra: view! {
                                                <button class="btn small ghost" on:click=move |_| export_midi(&pm, &archivo) title="Exportar MIDI">"MIDI"</button>
                                            }.into_any(),
                                            como: None,
                                        })
                                    }).collect_view()}
                                </div>
                            </div>
                        }).collect_view()
                    }}
                    {move || suggestions.with(Vec::is_empty).then(|| view! { <p class="muted">"No hay progresiones con ese estilo y ese ánimo."</p> })}
                }.into_any(),
                "mine" => {
                    if !has_mine() {
                        return ().into_any();
                    }
                    let k = clave.get();
                    let m = mine.get();
                    view! {
                        <div class="prog-list">
                            {(!m.is_empty()).then(|| fila(Fila {
                                id: "mine".into(),
                                title: "Tu progresión (de Escuchar)".into(),
                                tip: String::new(),
                                meta: String::new(),
                                romans: romans_from_progression(&k, &m),
                                chords: m.clone(),
                                songs: vec![],
                                song_key: k,
                                extra: ().into_any(),
                                como: Some("Tu progresión"),
                            }))}
                            {shared.get().map(|s| fila(Fila {
                                id: "shared".into(),
                                title: s.title.clone(),
                                tip: String::new(),
                                meta: String::new(),
                                romans: romans_from_progression(&k, &s.chords),
                                chords: s.chords,
                                songs: vec![],
                                song_key: k,
                                extra: ().into_any(),
                                como: None,
                            }))}
                        </div>
                    }.into_any()
                }
                _ => {
                    let al_tocar = Callback::new(move |c: Vec<Chord>| play(c));
                    let al_parar = Callback::new(move |_: ()| parar());
                    let como_tocarla = Callback::new(move |c: Vec<Chord>| choose("Tu progresión del teclado".into(), c));
                    let exportar = Callback::new(move |chords: Vec<Chord>| {
                        let k = clave.get_untracked();
                        let romans = romans_from_progression(&k, &chords);
                        export_midi(&Progression { key: k, chords, romans, template: None }, "progresion-teclado");
                    });
                    let sin_acordes = move || custom_prog.with(|p| p.chords.is_empty());
                    view! {
                        <MidiProgresion clave al_tocar al_parar como_tocarla exportar />
                        <div class="card" style="margin-top: 14px">
                            <h3 style="margin-top: 0">"Escribir con grados"</h3>
                            <p class="muted">"Números romanos, por ejemplo "<code>"ii7 V7 Imaj7"</code>" o "<code>"i bVII bVI V"</code>"."</p>
                            <div class="row">
                                <input type="text" prop:value=move || custom.get() on:input=move |e| custom.set(event_target_value(&e)) style="flex: 1; min-width: 220px" />
                                <button class="btn" on:click=move |_| toggle("custom".into(), custom_prog.get_untracked().chords)>
                                    {move || if sonando("custom") { "■ Parar" } else { "▶ Tocar" }}
                                </button>
                                <button class="btn ghost" on:click=move |_| choose("Progresión personalizada".into(), custom_prog.get_untracked().chords) disabled=sin_acordes>"Cómo tocarla"</button>
                                <button class="btn ghost" on:click=move |_| export_midi(&custom_prog.get_untracked(), "progresion-custom") disabled=sin_acordes>"MIDI"</button>
                            </div>
                            <p class="romans" style="margin-top: 10px">{move || {
                                let s = custom_prog.with(|p| p.chords.iter().map(chord_symbol).collect::<Vec<_>>().join("  ·  "));
                                if s.is_empty() { "—".to_string() } else { s }
                            }}</p>
                        </div>
                    }.into_any()
                }
            }}
        </div>
    }
}

/// Una progresión en una fila: ▶, nombre, acordes, grados y canciones de ejemplo.
struct Fila {
    id: String,
    title: String,
    tip: String,
    meta: String,
    romans: Vec<String>,
    chords: Vec<Chord>,
    songs: Vec<String>,
    /// El tono en que suena la progresión aquí: primero las canciones que suenan en él.
    song_key: Key,
    extra: AnyView,
    /// Título de «Cómo tocarla» si no es el de la fila.
    como: Option<&'static str>,
}

fn prog_row(
    f: Fila,
    playing: RwSignal<Option<String>>,
    toggle: impl Fn(String, Vec<Chord>) + Copy + 'static,
    choose: impl Fn(String, Vec<Chord>) + Copy + 'static,
) -> impl IntoView {
    let como = f.como;
    let id = StoredValue::new(f.id.clone());
    let sonando = move || playing.with(|p| id.with_value(|id| p.as_deref() == Some(id.as_str())));
    let (titulo, acordes) = (f.title.clone(), f.chords.clone());
    let (titulo_como, acordes_como) = (como.map(String::from).unwrap_or_else(|| f.title.clone()), f.chords.clone());
    let simbolos = f.chords.iter().map(chord_symbol).collect::<Vec<_>>().join("  ");
    let escuchar = format!("Escuchar {}", f.title);
    view! {
        <div class=move || if sonando() { "prog-row playing" } else { "prog-row" }>
            <button class="prog-play" on:click=move |_| toggle(id.get_value(), acordes.clone())
                aria-label=move || if sonando() { "Parar".to_string() } else { escuchar.clone() } title=move || if sonando() { "Parar" } else { "Escuchar" }>
                {move || if sonando() { "■" } else { "▶" }}
            </button>
            <div class="prog-body">
                <div class="prog-line">
                    <strong title=(!f.tip.is_empty()).then_some(f.tip)>{titulo}</strong>
                    {(!f.meta.is_empty()).then(|| view! { <span class="muted prog-meta">{f.meta}</span> })}
                </div>
                <div class="prog-line">
                    <span class="prog-chords">{simbolos}</span>
                    <span class="muted prog-romans">{f.romans.join(" – ")}</span>
                </div>
                {(!f.songs.is_empty()).then(|| lista_canciones(&f.songs, &f.song_key))}
            </div>
            <div class="prog-actions">
                <button class="btn small ghost" on:click=move |_| choose(titulo_como.clone(), acordes_como.clone())>"Cómo tocarla"</button>
                {f.extra}
            </div>
        </div>
    }
}

/// Abre la canción en YouTube (en el navegador del sistema) para escucharla.
fn abrir_cancion(cancion: &str) {
    let q = String::from(js_sys::encode_uri_component(&reemplazar(cancion, r"\s*\(.*?\)\s*", "g", " ")));
    let _ = js::window().open_with_url_and_target(&format!("https://www.youtube.com/results?search_query={q}"), "_blank");
}

struct Ejemplo {
    title: String,
    /// Tono en que suena grabada (en el modo de la progresión); None en los ejemplos generales.
    key: Option<Key>,
    here: bool,
    /// Semitonos hasta tu tono (para ordenar).
    dist: i32,
}

/// Las canciones de la progresión vistas desde un tono: primero las que suenan en ese tono, luego las de tonos más
/// cercanos y al final los ejemplos generales.
fn canciones_en(songs: &[String], k: &Key) -> Vec<Ejemplo> {
    let mut v: Vec<Ejemplo> = songs
        .iter()
        .map(|raw| {
            let general = Ejemplo { title: raw.clone(), key: None, here: false, dist: 99 };
            // / @([A-G][b#]?)(m?)$/
            let Some(i) = raw.rfind(" @") else { return general };
            let resto = &raw[i + 2..];
            let menor = resto.ends_with('m') && resto.len() > 1;
            let tono = if menor { &resto[..resto.len() - 1] } else { resto };
            let valido = matches!(tono.as_bytes(), [b'A'..=b'G'] | [b'A'..=b'G', b'b' | b'#']);
            let Some(c) = valido.then(|| parse_chord_symbol(tono)).flatten() else { return general };
            let sk = key(&c.root, if menor { Mode::Minor } else { Mode::Major });
            let d = (chroma(&sk.tonic) - chroma(&k.tonic)).rem_euclid(12);
            Ejemplo { title: raw[..i].to_string(), key: Some(sk), here: d == 0 && sk.mode == k.mode, dist: d.min(12 - d) }
        })
        .collect();
    v.sort_by_key(|x| x.dist);
    v
}

fn lista_canciones(songs: &[String], k: &Key) -> impl IntoView {
    let lista = canciones_en(songs, k);
    let con_tono = lista.iter().filter(|x| x.key.is_some()).count();
    let ninguna = con_tono > 0 && !lista.iter().any(|x| x.key.is_some() && x.here);
    let k = *k;
    view! {
        <div class="prog-songs">
            {ninguna.then(|| view! { <span class="muted prog-song-note">{format!("Ninguna conocida en {}; en otros tonos:", key_to_string(&k))}</span> })}
            {lista.into_iter().map(|x| match x.key {
                Some(sk) => {
                    let titulo = x.title.clone();
                    let tono = key_to_string(&sk);
                    let ayuda = if x.here {
                        format!("Suena en {tono}, tu tono: tócala encima. Clic: escucharla en YouTube")
                    } else {
                        format!("Suena en {tono}. Clic: escucharla en YouTube")
                    };
                    let marca = if x.here { "en tu tono".to_string() } else { format!("{}{}", note_to_string(&sk.tonic), if sk.mode == Mode::Minor { "m" } else { "" }) };
                    view! {
                        <button class=if x.here { "prog-song here" } else { "prog-song" } on:click=move |_| abrir_cancion(&titulo) title=ayuda>
                            {format!("♪ {}", x.title)}
                            <span class="prog-song-key">{marca}</span>
                        </button>
                    }.into_any()
                }
                None => view! { <span class="prog-song plain">{x.title}</span> }.into_any(),
            }).collect_view()}
        </div>
    }
}
