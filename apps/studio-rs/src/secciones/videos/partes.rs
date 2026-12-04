//! Piezas de la página de un vídeo: el marco de los apartados (SectionCard.tsx, siempre «plano» dentro de las
//! pestañas del vídeo), la guía de bajo (BassGuide.tsx), la progresión para tocar (PlayableProgression.tsx) y el
//! aviso de lo que no se pidió analizar (NotAsked de VideoPanel.tsx).
use std::collections::HashSet;

use imelody_core::analysis::song_chords::AudioBar;
use imelody_core::songs::songbook::{timed_bars, ChordTime};
use imelody_core::songs::structure::{playable_song, simplify_bar, suggest_capo, transpose_symbol, MainProgression};
use imelody_core::theory::chord::{parse_chord_symbol, Chord};
use imelody_core::theory::note::{chroma, note_to_string};
use leptos::prelude::*;
use wasm_bindgen::JsValue;

use crate::js;
use crate::secciones::progresiones::diagramas::acorde_en;

/// Un apartado dentro de una pestaña del vídeo: abierto y sin flecha (SectionCard con SectionCardFlat).
#[component]
pub fn SectionCardFlat(#[prop(optional)] actions: Option<AnyView>, children: Children) -> impl IntoView {
    view! {
        <section class="section-card open flat">
            {actions.map(|a| view! { <header class="section-card-head"><div class="section-card-actions">{a}</div></header> })}
            <div class="section-card-body">{children()}</div>
        </section>
    }
}

/// Algo que no se pidió al añadir el vídeo: se dice y se puede pedir ahora.
#[component]
pub fn NotAsked(what: &'static str, on_ask: Option<Callback<()>>) -> impl IntoView {
    view! {
        <div class="ana-notasked">
            <p class="muted">{format!("No pediste {what} al analizar este vídeo.")}</p>
            {on_ask.map(|f| view! { <button class="btn small" on:click=move |_| f.run(())>{format!("Analizar {what} ahora")}</button> })}
        </div>
    }
}

/* ---------------- Guía de bajo ---------------- */

/// Cuerdas al aire de un bajo de 4 cuerdas (Mi1, La1, Re2, Sol2), en semitonos.
const OPEN: [i32; 4] = [4, 9, 2, 7];
const NAMES: [&str; 4] = ["Mi", "La", "Re", "Sol"];
const FRETS: i32 = 5;

/// (cuerda, traste, papel «R» | «5» | «8»).
pub fn bass_shape(c: &Chord) -> [(i32, i32, &'static str); 3] {
    let r = chroma(&c.root);
    let tones: Vec<i32> = c.notes.iter().map(|n| (chroma(n) - r + 12).rem_euclid(12)).collect();
    let fifth = if tones.contains(&7) {
        7
    } else if tones.contains(&6) {
        6
    } else if tones.contains(&8) {
        8
    } else {
        7
    };
    let fe = (r - OPEN[0] + 12).rem_euclid(12);
    let fa = (r - OPEN[1] + 12).rem_euclid(12);
    let on_e = fe <= fa;
    let string = if on_e { 0 } else { 1 };
    let fret = if on_e { fe } else { fa };
    [(string, fret, "R"), (string + 1, fret + (fifth - 5), "5"), (string + 2, fret + 2, "8")]
}

fn n(x: f64) -> String {
    format!("{x}")
}

/// La guía de bajo de un acorde: raíz, quinta y octava en el mástil, y la raíz del siguiente.
#[component]
pub fn BassGuide(chord: Chord, next: Option<Chord>) -> impl IntoView {
    let shape = bass_shape(&chord);
    let lo = (shape.iter().map(|p| p.1).min().unwrap_or(0) - 1).max(0);
    let from = lo;
    let (w, h, left, top) = (220.0, 104.0, 30.0, 14.0);
    let fw = (w - left - 10.0) / FRETS as f64;
    let sh = (h - top - 18.0) / 3.0;
    let y = move |s: i32| top + (3 - s) as f64 * sh;
    let x = move |f: i32| left + (f as f64 - from as f64 - 0.5) * fw;
    let next_root = next.as_ref().map(|c| bass_shape(c)[0]);
    let root_name = note_to_string(&chord.root);
    let rc = chroma(&chord.root);
    let fifth_note = chord.notes.iter().find(|nn| {
        let d = (chroma(nn) - rc + 12).rem_euclid(12);
        (6..=8).contains(&d)
    });
    view! {
        <div class="bass-guide">
            <svg viewBox=format!("0 0 {w} {h}") width=n(w) height=n(h) role="img" aria-label=format!("Guía de bajo de {root_name}")>
                {(from == 0).then(|| view! { <rect x=n(left - 3.0) y=n(top - 2.0) width="3" height=n(3.0 * sh + 4.0) fill="var(--text)"></rect> })}
                {(0..=FRETS)
                    .map(|k| {
                        let xx = n(left + k as f64 * fw);
                        view! { <line x1=xx.clone() x2=xx y1=n(top) y2=n(top + 3.0 * sh) stroke="var(--border-soft)" stroke-width="1.5"></line> }
                    })
                    .collect_view()}
                {[0, 1, 2, 3]
                    .into_iter()
                    .map(|s| {
                        view! {
                            <g>
                                <line x1=n(left) x2=n(w - 10.0) y1=n(y(s)) y2=n(y(s)) stroke="var(--muted)" stroke-width=n(1.0 + (3 - s) as f64 * 0.5)></line>
                                <text x="4" y=n(y(s) + 4.0) font-size="10" fill="var(--muted)">{NAMES[s as usize]}</text>
                            </g>
                        }
                    })
                    .collect_view()}
                {(from > 0).then(|| view! { <text x=n(left + fw / 2.0) y=n(h - 3.0) font-size="10" text-anchor="middle" fill="var(--muted)">{format!("{}.º", from + 1)}</text> })}
                {shape
                    .into_iter()
                    .map(|(string, fret, role)| {
                        let cx = if fret == 0 { left - 12.0 } else { x(fret) };
                        let fill = match role {
                            "R" => "var(--accent)",
                            "5" => "var(--accent-cyan)",
                            _ => "transparent",
                        };
                        view! {
                            <g>
                                <circle cx=n(cx) cy=n(y(string)) r="9" fill=fill stroke=if role == "8" { "var(--accent)" } else { "none" } stroke-width="2"></circle>
                                <text x=n(cx) y=n(y(string) + 4.0) font-size="10" font-weight="700" text-anchor="middle" fill=if role == "8" { "var(--accent)" } else { "#1d1407" }>{role}</text>
                            </g>
                        }
                    })
                    .collect_view()}
            </svg>
            <div class="bass-guide-legend">
                <span><strong>"R"</strong>{format!(" raíz {root_name} · cuerda de {}, traste {}", NAMES[shape[0].0 as usize], shape[0].1)}</span>
                {fifth_note.map(|f| view! { <span><strong>"5"</strong>{format!(" quinta {}", note_to_string(f))}</span> })}
                <span><strong>"8"</strong>" octava"</span>
                {next.as_ref().zip(next_root).map(|(c, r)| view! {
                    <span class="muted">{format!("Luego: {} (cuerda de {}, traste {})", note_to_string(&c.root), NAMES[r.0 as usize], r.1)}</span>
                })}
            </div>
        </div>
    }
}

/* ---------------- Progresión para tocar ---------------- */

#[derive(Clone, Debug, PartialEq)]
pub struct Segmento {
    pub start: f64,
    pub end: f64,
    pub symbol: String,
}

struct Cancion {
    timed: Vec<AudioBar>,
    bars: Vec<String>,
    main: Option<MainProgression>,
    loops: Vec<MainProgression>,
    phrase: usize,
    sections: Vec<imelody_core::songs::songbook::SongbookSection>,
    chords: Vec<String>,
    starts: Vec<f64>,
    /// Primer momento en que suena cada progresión y en qué compases suena.
    loop_info: Vec<(Option<f64>, HashSet<usize>)>,
    capo: f64,
}

fn cancion(segments: &[Segmento], given: &[AudioBar], bpm: Option<f64>, simple: bool) -> Cancion {
    let base: Vec<AudioBar> = if !given.is_empty() {
        given.to_vec()
    } else {
        let ct: Vec<ChordTime> = segments.iter().map(|s| ChordTime { start: s.start, end: s.end, symbol: s.symbol.clone() }).collect();
        timed_bars(&ct, bpm.unwrap_or(100.0), 4.0).into_iter().map(|b| AudioBar { start: b.start, end: b.end, bar: b.bar }).collect()
    };
    let timed: Vec<AudioBar> = base.into_iter().map(|b| if simple { AudioBar { bar: simplify_bar(&b.bar), ..b } } else { b }).collect();
    let bars: Vec<String> = timed.iter().map(|b| b.bar.clone()).collect();
    let playable = playable_song(&bars);
    let mut starts = vec![];
    let mut phrase_idx = 0usize;
    for s in &playable.sections {
        starts.push(timed.get(phrase_idx * playable.phrase).map(|b| b.start).unwrap_or(0.0));
        phrase_idx += s.repeat.unwrap_or(1.0) as usize;
    }
    let loop_info = playable
        .loops
        .iter()
        .map(|lp| {
            let n = lp.bars.len();
            let mut start = None;
            let mut at = HashSet::new();
            let mut i = 0;
            while i + n <= bars.len() {
                if bars[i..i + n] == lp.bars[..] {
                    if start.is_none() {
                        start = Some(timed[i].start);
                    }
                    for x in i..i + n {
                        at.insert(x);
                    }
                }
                i += 1;
            }
            (start, at)
        })
        .collect();
    let symbols: Vec<String> = bars.iter().flat_map(|b| b.split(' ').map(String::from)).collect();
    let capo = suggest_capo(&symbols, 7.0).capo;
    Cancion { timed, bars, main: playable.main, loops: playable.loops, phrase: playable.phrase, sections: playable.sections, chords: playable.chords, starts, loop_info, capo }
}

fn veces(r: Option<f64>) -> String {
    match r {
        Some(r) if r > 1.0 => format!(" ×{r}"),
        _ => String::new(),
    }
}

/// La canción de un vídeo convertida en algo que se puede tocar: la progresión que se repite, las partes, los
/// diagramas de cada acorde y la cejilla para la guitarra.
#[component]
pub fn PlayableProgression(
    #[prop(into)] segments: Signal<Vec<Segmento>>,
    #[prop(into)] bars: Signal<Vec<AudioBar>>,
    #[prop(into)] bpm: Signal<Option<f64>>,
    #[prop(into)] position: Signal<f64>,
    #[prop(into)] kind: Signal<String>,
    on_seek: Callback<f64>,
    on_send: Callback<(Vec<Chord>, String)>,
    #[prop(into)] on_open_explore: Signal<Option<Callback<()>>>,
    simple: RwSignal<bool>,
    use_capo: RwSignal<bool>,
) -> impl IntoView {
    let copied = RwSignal::new(false);
    // Se rehace al cambiar la canción o «Acordes sencillos» (el useMemo de React).
    move || {
        let s = std::rc::Rc::new(cancion(&segments.get(), &bars.get(), bpm.get(), simple.get()));
        if s.bars.is_empty() {
            return ().into_any();
        }
        let s2 = s.clone();
        let guitar_like = move || kind.get() == "guitar";
        let capo_de = move |sc: f64| if guitar_like() && use_capo.get() && sc > 0.0 { sc } else { 0.0 };
        let sc = s.capo;
        let shape = move |sym: &str| {
            let capo = capo_de(sc);
            if capo > 0.0 {
                let t = transpose_symbol(sym, -capo);
                t.split('/').next().unwrap_or("").to_string()
            } else {
                sym.to_string()
            }
        };
        let show_bar = move |bar: &str| bar.split(' ').map(shape).collect::<Vec<_>>().join(" ");
        let to_chords = move |syms: Vec<String>| syms.iter().filter_map(|x| parse_chord_symbol(&shape(x))).collect::<Vec<Chord>>();

        let timed = StoredValue::new(s.timed.iter().map(|b| (b.start, b.end, b.bar.clone())).collect::<Vec<_>>());
        let bar_idx = Memo::new(move |_| {
            let p = position.get();
            timed.with_value(|t| t.iter().position(|b| p >= b.0 && p < b.1).map(|i| i as i64).unwrap_or(-1))
        });
        let current_bar = move || {
            let i = bar_idx.get();
            if i >= 0 {
                timed.with_value(|t| Some(t[i as usize].2.clone()))
            } else {
                None
            }
        };
        let phrase = s.phrase.max(1);
        let reps: Vec<usize> = s.sections.iter().map(|x| x.repeat.unwrap_or(1.0) as usize).collect();
        let section_now = Memo::new(move |_| {
            let i = bar_idx.get();
            let phrase_now = if i >= 0 { i / phrase as i64 } else { -1 };
            let mut now = -1i64;
            let mut p = 0i64;
            for (k, r) in reps.iter().enumerate() {
                if phrase_now >= p && phrase_now < p + *r as i64 {
                    now = k as i64;
                }
                p += *r as i64;
            }
            now
        });

        let main_bars: Vec<String> = s.main.as_ref().map(|m| m.bars.clone()).unwrap_or_else(|| s.bars.iter().take(4).cloned().collect());
        let mut main_chords: Vec<String> = vec![];
        for b in s.loops.iter().flat_map(|l| l.bars.iter()).chain(main_bars.iter()) {
            for c in b.split(' ') {
                if !main_chords.iter().any(|x| x == c) {
                    main_chords.push(c.to_string());
                }
            }
        }
        let mut diagram_chords: Vec<String> = vec![];
        for c in main_chords.iter().chain(s.chords.iter()) {
            if !diagram_chords.contains(c) {
                diagram_chords.push(c.clone());
            }
        }
        diagram_chords.truncate(10);
        let main_chords_txt = main_chords.join(", ");

        let practicar_todo: Vec<String> = {
            let mut v: Vec<String> = s.loops.iter().flat_map(|l| l.bars.clone()).collect();
            if s.loops.is_empty() {
                v.extend(main_bars.iter().cloned());
            }
            v.iter().flat_map(|b| b.split(' ').map(String::from).collect::<Vec<_>>()).collect()
        };
        let s3 = s.clone();
        let as_text = move || {
            let capo = capo_de(sc);
            let mut lines = vec![if capo > 0.0 { format!("Cejilla en el traste {capo} (formas)") } else { "Sin cejilla".into() }, String::new()];
            for (i, l) in s3.loops.iter().enumerate() {
                lines.push(format!("Progresión {} (×{}): | {} |", i + 1, l.count, l.bars.iter().map(|b| show_bar(b)).collect::<Vec<_>>().join(" | ")));
            }
            lines.push(String::new());
            for sec in &s3.sections {
                lines.push(format!("{}{}: | {} |", sec.name, veces(sec.repeat), sec.bars.iter().map(|b| show_bar(b)).collect::<Vec<_>>().join(" | ")));
            }
            lines.join("\n")
        };
        let as_text = StoredValue::new_local(as_text);
        let copy = move || {
            let texto = as_text.with_value(|f| f());
            leptos::task::spawn_local(async move {
                let nav: JsValue = js::window().navigator().into();
                if js::call_async(&js::get(&nav, "clipboard"), "writeText", &[texto.into()]).await.is_ok() {
                    copied.try_set(true);
                    set_timeout(
                        move || {
                            copied.try_set(false);
                        },
                        std::time::Duration::from_millis(1800),
                    );
                }
            });
        };
        let note = move || {
            let capo = capo_de(sc);
            if capo > 0.0 { format!("cejilla {capo}") } else { String::new() }
        };
        let capo_s = sc;

        let acciones = view! {
            <div class="row" style="gap: 4px">
                <button class=move || format!("btn small {}", if simple.get() { "" } else { "ghost" }) on:click=move |_| simple.set(true) title="Tríadas: Dm7 → Dm, Bb5 → Bb">"Acordes sencillos"</button>
                <button class=move || format!("btn small {}", if simple.get() { "ghost" } else { "" }) on:click=move |_| simple.set(false)>"Tal cual se detectaron"</button>
            </div>
            {move || (guitar_like() && capo_s > 0.0).then(|| view! {
                <div class="row" style="gap: 4px">
                    <button class=move || format!("btn small {}", if use_capo.get() { "" } else { "ghost" }) on:click=move |_| use_capo.set(true)>{format!("Con cejilla en el {capo_s}")}</button>
                    <button class=move || format!("btn small {}", if use_capo.get() { "ghost" } else { "" }) on:click=move |_| use_capo.set(false)>"Acordes reales"</button>
                </div>
            })}
        }
        .into_any();

        let loops = s2.loops.clone();
        let loop_info = s2.loop_info.clone();
        let n_loops = loops.len();
        let sections = s2.sections.clone();
        let starts = s2.starts.clone();
        view! {
            <SectionCardFlat actions=acciones>
                <div class="play-prog">
                    {move || (capo_de(sc) > 0.0).then(|| view! {
                        <p class="muted" style="margin: 4px 0px 0px">
                            "Pon la cejilla en el "<strong>{format!("traste {}", capo_de(sc))}</strong>
                            " y toca estas formas fáciles; sonará igual que la canción (suenan "{main_chords_txt.clone()}")."
                        </p>
                    })}

                    {(n_loops > 0).then(|| view! {
                        <h4 class="play-prog-h">
                            {if n_loops > 1 { "Las progresiones de la canción" } else { "Progresión principal" }}
                            <span class="muted">" · cada una es una parte (estrofa, estribillo, puente…); la primera es la que más se repite"</span>
                        </h4>
                    })}
                    {loops
                        .into_iter()
                        .zip(loop_info)
                        .enumerate()
                        .map(|(li, (lp, (start, at)))| {
                            let at = StoredValue::new(at);
                            let playing_here = move || {
                                let i = bar_idx.get();
                                i >= 0 && at.with_value(|a| a.contains(&(i as usize)))
                            };
                            let lbars = StoredValue::new(lp.bars.clone());
                            view! {
                                <div class=move || format!("play-prog-loop {}", if playing_here() { "now" } else { "" })>
                                    <span class="play-prog-loop-name">{if li == 0 { "Principal".to_string() } else { format!("Parte {}", li + 1) }}<small class="muted">{format!(" ×{}", lp.count)}</small></span>
                                    <div class=format!("play-prog-bars {}", if li == 0 { "big" } else { "" })>
                                        {lp.bars
                                            .iter()
                                            .map(|b| {
                                                let b2 = b.clone();
                                                let b3 = b.clone();
                                                view! { <span class=move || format!("play-prog-bar {}", if playing_here() && current_bar().as_deref() == Some(b2.as_str()) { "now" } else { "" })>{move || show_bar(&b3)}</span> }
                                            })
                                            .collect_view()}
                                    </div>
                                    <div class="spacer"></div>
                                    {start.map(|t| view! { <button class="btn ghost small" on:click=move |_| on_seek.run(t)>"▶ Escuchar"</button> })}
                                    <button class="btn ghost small" on:click=move |_| {
                                        let syms: Vec<String> = lbars.with_value(|b| b.iter().flat_map(|x| x.split(' ').map(String::from).collect::<Vec<_>>()).collect());
                                        on_send.run((to_chords(syms), note()));
                                    }>"Practicar"</button>
                                </div>
                            }
                        })
                        .collect_view()}

                    <div class="play-prog-diagrams">
                        {diagram_chords
                            .into_iter()
                            .map(|sym| {
                                let sym = StoredValue::new(sym);
                                move || {
                                    let raw = sym.get_value();
                                    let shp = shape(&raw);
                                    let c = parse_chord_symbol(&shp)?;
                                    let now = current_bar().is_some_and(|b| b.split(' ').any(|x| x == raw));
                                    let k = kind.get();
                                    let capo = capo_de(sc);
                                    Some(view! {
                                        <div class=format!("play-prog-diagram {}", if now { "now" } else { "" })>
                                            <strong>{shp}</strong>
                                            {(capo > 0.0).then(|| view! { <span class="muted" style="font-size: 11px">{format!("suena {raw}")}</span> })}
                                            {acorde_en(&c, &k, true)}
                                        </div>
                                    })
                                }
                            })
                            .collect_view()}
                    </div>

                    <h4 class="play-prog-h">"Estructura "<span class="muted">"· clic en una parte para ir a ese momento"</span></h4>
                    <div class="play-prog-sections">
                        {sections
                            .into_iter()
                            .enumerate()
                            .map(|(i, sec)| {
                                let t = starts.get(i).copied().unwrap_or(0.0);
                                view! {
                                    <button class=move || format!("play-prog-section {}", if section_now.get() == i as i64 { "now" } else { "" }) on:click=move |_| on_seek.run(t)>
                                        <strong>{format!("{}{}", sec.name, veces(sec.repeat))}</strong>
                                        <span class="play-prog-bars">
                                            {sec.bars.iter().map(|b| { let b = b.clone(); view! { <span class="play-prog-bar">{move || show_bar(&b)}</span> } }).collect_view()}
                                        </span>
                                    </button>
                                }
                            })
                            .collect_view()}
                    </div>

                    <div class="row" style="margin-top: 10px; flex-wrap: wrap; gap: 8px">
                        <button class="btn" on:click={
                            let syms = practicar_todo.clone();
                            move |_| on_send.run((to_chords(syms.clone()), note()))
                        }>"Practicar todas las progresiones"</button>
                        {move || on_open_explore.get().map(|f| view! { <button class="btn ghost" on:click=move |_| f.run(())>"Tocar la canción entera en Explorar"</button> })}
                        <button class="btn ghost" on:click=move |_| copy()>{move || if copied.get() { "Copiada" } else { "Copiar acordes" }}</button>
                    </div>
                    <p class="muted" style="font-size: 12px; margin: 6px 0px 0px">
                        "Sale del audio, así que puede fallar algún acorde: en Explorar puedes corregirlo con «Editar». Truco: silencia la guitarra (M) arriba y toca tú encima."
                    </p>
                </div>
            </SectionCardFlat>
        }
        .into_any()
    }
}
