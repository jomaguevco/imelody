//! Las partes de cada instrumento de una canción de la que solo se conocen los acordes (port de SongParts.tsx): bajo
//! con raíz y quinta; guitarra, ukelele y charango con el rasgueo; piano con la raíz y un arpegio. Lo que calcula va
//! en Rust; la tablatura que sigue (FollowTab), la partitura (LeadSheetView) y el tutorial de piano (PianoFall)
//! siguen siendo React (`imelodyIslands.explorar.pieza`).
use imelody_core::songs::songbook::{SongBar, SongBarChord};
use imelody_core::tab::tab::{tuning_by_id, Hint, TabEvent};
use imelody_core::theory::chord::chord_symbol;
use imelody_core::theory::instrument::{chord_highlight, get_string_instrument, suggest_chord_shape};
use imelody_core::theory::key::Key;
use imelody_core::theory::note::{chroma, to_midi};
use leptos::prelude::*;
use serde::Serialize;
use wasm_bindgen::prelude::*;

use super::puente::Pieza;
use super::datos::transposed;
use super::seguir::{strum_tokens, Reloj};
use crate::js;

const PARTS: [(&str, &str, Option<&str>); 5] =
    [("guitar", "Guitarra", Some("guitar")), ("bass", "Bajo", Some("bass")), ("ukelele", "Ukelele", Some("ukulele")), ("charango", "Charango", Some("charango")), ("piano", "Piano", None)];

/// El acorde de cada momento del compás (en negras desde el principio).
fn chord_at(bar: &SongBar, beat: f64) -> Option<&SongBarChord> {
    bar.chords.iter().find(|c| beat >= c.start - 1e-6 && beat < c.start + c.beats - 1e-6).or(bar.chords.last())
}

#[derive(Clone, Serialize, PartialEq)]
struct Compas {
    start: f64,
    end: f64,
    bar: String,
}

type Notas = Vec<[f64; 4]>;

#[component]
pub fn SongParts(
    #[prop(into)] timeline: Signal<Vec<SongBar>>,
    beats: f64,
    tempo: f64,
    strum: Option<String>,
    #[prop(into)] song_key: Signal<Key>,
    title: String,
    /// El tono elegido arriba: los acordes se tocan transportados.
    #[prop(into)] semis: Signal<i32>,
    #[prop(into)] key: Signal<Option<Key>>,
    initial: String,
    get_beat: Reloj,
    #[prop(into)] playing: Signal<bool>,
) -> impl IntoView {
    let part = RwSignal::new(if PARTS.iter().any(|p| p.0 == initial) { initial } else { "guitar".to_string() });
    let spb = 60.0 / tempo;
    // El acorde tal como se toca (ya transportado).
    let chord_of = move |sym: &str| {
        let k = key.get()?;
        transposed(sym, semis.get(), &k)
    };
    let co = chord_of;
    // Compases con su momento (segundos a tempo original) y sus acordes ya transportados.
    let bars = Memo::new(move |_| {
        timeline.with(|tl| {
            tl.iter()
                .map(|b| Compas {
                    start: b.start * spb,
                    end: (b.start + beats) * spb,
                    bar: b.chords.iter().map(|c| co(&c.symbol).map(|ch| chord_symbol(&ch)).unwrap_or_else(|| c.symbol.clone())).collect::<Vec<_>>().join(" "),
                })
                .collect::<Vec<_>>()
        })
    });
    // Reloj: la negra del acompañamiento pasada a segundos del tempo original (así casa con `bars`).
    let gb = get_beat.clone();
    let get_position: JsValue = Closure::<dyn Fn() -> f64>::new(move || match gb() {
        Some(b) if b >= 0.0 => b * spb,
        _ => -1.0,
    })
    .into_js_value();
    let get_position = StoredValue::new_local(get_position);

    /* ---------- Bajo: raíz y, si el acorde dura, la quinta en la segunda mitad ---------- */
    let co = chord_of;
    let bass_notes = Memo::new(move |_| {
        let mut out: Notas = vec![];
        timeline.with(|tl| {
            for bar in tl {
                for c in &bar.chords {
                    let Some(ch) = co(&c.symbol) else { continue };
                    let root = 28.0 + ((chroma(&ch.root) - 4 + 12) % 12) as f64; // de Mi1 a Re#2: cabe en el bajo de 4 cuerdas
                    let s = c.start * spb;
                    let e = (c.start + c.beats) * spb;
                    if c.beats >= 2.0 && beats % 2.0 == 0.0 {
                        let mid = (c.start + c.beats / 2.0) * spb;
                        out.push([s, mid, root, 1.0]);
                        out.push([mid, e, root + 7.0, 1.0]);
                    } else {
                        out.push([s, e, root, 1.0]);
                    }
                }
            }
        });
        out
    });
    let bass_events = Memo::new(move |_| {
        bass_notes.with(|n| n.iter().map(|n| TabEvent { start: n[0] / spb, duration: (n[1] - n[0]) / spb, midis: vec![n[2]], hint: None, exact: None }).collect::<Vec<_>>())
    });

    /* ---------- Cuerdas: el rasgueo con la forma del acorde ---------- */
    let co = chord_of;
    let strum2 = strum.clone();
    let strum_events = Memo::new(move |_| {
        let p = part.get();
        if p == "bass" || p == "piano" {
            return vec![];
        }
        let Some(inst) = get_string_instrument(&p) else { return vec![] };
        let tuning = tuning_by_id(PARTS.iter().find(|x| x.0 == p).and_then(|x| x.2).unwrap_or("guitar"));
        let tokens = strum_tokens(strum2.as_deref());
        let hits: Vec<(usize, &String)> = tokens.iter().enumerate().filter(|(_, t)| *t == "A" || *t == "R").collect();
        let slot = if tokens.is_empty() { beats } else { beats / tokens.len() as f64 };
        let mut cache: Vec<(String, Option<(Vec<f64>, Option<Vec<Hint>>)>)> = vec![];
        let mut shape_of = |sym: &str| {
            if let Some(x) = cache.iter().find(|x| x.0 == sym) {
                return x.1.clone();
            }
            let ch = co(sym);
            let shape = ch.as_ref().and_then(|ch| suggest_chord_shape(&inst, Some(chroma(&ch.root)), &ch.kind, &chord_highlight(ch)));
            let v = shape.map(|shape| {
                let played: Vec<(f64, f64)> = shape.frets.iter().enumerate().filter_map(|(i, f)| f.map(|f| (i as f64, (to_midi(&inst.strings[i]) + f) as f64))).collect();
                let hint = (inst.strings.len() == tuning.strings.len()).then(|| played.iter().map(|(s, m)| Hint { string: *s, midi: *m }).collect::<Vec<_>>());
                (played.iter().map(|p| p.1).collect::<Vec<_>>(), hint)
            });
            cache.push((sym.to_string(), v.clone()));
            v
        };
        let mut out = vec![];
        timeline.with(|tl| {
            for bar in tl {
                let marks: Vec<(f64, bool, f64)> = if !hits.is_empty() {
                    hits.iter()
                        .enumerate()
                        .map(|(i, (k, t))| {
                            let next_k = hits.get(i + 1).map(|h| h.0).unwrap_or(tokens.len());
                            (bar.start + *k as f64 * slot, *t == "R", (next_k - k) as f64 * slot)
                        })
                        .collect()
                } else {
                    bar.chords.iter().map(|c| (c.start, false, c.beats)).collect()
                };
                for (beat, up, len) in marks {
                    let Some(c) = chord_at(bar, beat) else { continue };
                    let Some((midis, hint)) = shape_of(&c.symbol) else { continue };
                    if midis.is_empty() {
                        continue;
                    }
                    // Hacia arriba se rozan solo las cuerdas agudas.
                    let keep = if up { 2.max(midis.len().div_ceil(2)) } else { midis.len() };
                    let desde = midis.len().saturating_sub(keep);
                    let hint = hint.map(|h| h[h.len().saturating_sub(keep)..].to_vec());
                    out.push(TabEvent { start: beat, duration: len.max(0.25), midis: midis[desde..].to_vec(), hint, exact: None });
                }
            }
        });
        out
    });

    /* ---------- Piano: mano izquierda en la raíz; derecha, arpegio en corcheas ---------- */
    let co = chord_of;
    let piano_left = Memo::new(move |_| {
        let mut out: Notas = vec![];
        timeline.with(|tl| {
            for bar in tl {
                for c in &bar.chords {
                    if let Some(ch) = co(&c.symbol) {
                        out.push([c.start * spb, (c.start + c.beats) * spb, 48.0 + chroma(&ch.root) as f64, 1.0]);
                    }
                }
            }
        });
        out
    });
    let co = chord_of;
    let piano_right = Memo::new(move |_| {
        let mut out: Notas = vec![];
        timeline.with(|tl| {
            for bar in tl {
                for c in &bar.chords {
                    let Some(ch) = co(&c.symbol) else { continue };
                    let root = 60 + chroma(&ch.root);
                    let tones: Vec<i32> = ch
                        .notes
                        .iter()
                        .take(4)
                        .map(|n| {
                            let mut m = 60 + chroma(n);
                            while m < root {
                                m += 12;
                            }
                            m
                        })
                        .collect();
                    // Subir y bajar por el acorde (1-3-5-3…), una nota por corchea.
                    let pattern = if tones.len() >= 3 { vec![tones[0], tones[1], tones[2], tones[1]] } else { tones };
                    if pattern.is_empty() {
                        continue;
                    }
                    let mut k = 0;
                    while (k as f64) < c.beats * 2.0 {
                        let s = (c.start + k as f64 / 2.0) * spb;
                        out.push([s, s + spb / 2.0, pattern[k % pattern.len()] as f64, 1.0]);
                        k += 1;
                    }
                }
            }
        });
        out
    });
    let piano_both = Memo::new(move |_| {
        let mut v = piano_left.get();
        v.extend(piano_right.get());
        v
    });

    let gp = move || get_position.get_value();
    let follow_tab = move |events: Memo<Vec<TabEvent>>, tuning: &'static str| {
        view! {
            <Pieza nombre="FollowTab" props=Box::new(move || js::obj(&[
                ("events", js::to_js(&events.get())),
                ("tuningId", tuning.into()),
                ("bars", js::to_js(&bars.get())),
                ("position", 0.into()),
                ("getPosition", gp()),
                ("beatsPerBar", beats.into()),
            ])) />
        }
    };
    let title = StoredValue::new(title);
    let lead = move |notes: Memo<Notas>, heading: &'static str, part_name: &'static str, clef: Option<&'static str>, save: &'static str| {
        view! {
            <Pieza nombre="LeadSheetView" props=Box::new(move || {
                let t = title.get_value();
                let mut pares = vec![
                    ("notes", js::to_js(&notes.get())),
                    ("exact", true.into()),
                    ("bars", js::to_js(&bars.get())),
                    ("beatsPerBar", beats.into()),
                    ("songKey", js::to_js(&song_key.get())),
                    ("bpm", tempo.into()),
                    ("getPosition", gp()),
                    ("title", t.as_str().into()),
                    ("heading", heading.into()),
                    ("partName", part_name.into()),
                    ("saveKey", format!("song:{t}:{save}").into()),
                ];
                if let Some(c) = clef {
                    pares.push(("clef", c.into()));
                }
                js::obj(&pares)
            }) />
        }
    };

    let label = move || PARTS.iter().find(|p| p.0 == part.get()).map(|p| p.1).unwrap_or("");
    let strum3 = strum.clone();
    view! {
        <div class="song-parts">
            <p class="muted" style="margin: 0px 0px 8px; font-size: 13px;">
                "De esta canción solo se conocen los acordes, así que aquí va lo que tocaría cada instrumento para acompañarla (la melodía y la letra no están). Pulsa «▶ Acompañamiento a tempo» y la tablatura y la partitura avanzan con él."
            </p>
            <div class="explore-categories" role="tablist">
                {PARTS.iter().map(|(id, l, _)| {
                    let id = *id;
                    view! {
                        <button role="tab" aria-selected=move || (part.get() == id).to_string() class=move || format!("explore-category {}", if part.get() == id { "active" } else { "" }) on:click=move |_| part.set(id.to_string())>{*l}</button>
                    }
                }).collect_view()}
            </div>
            <div style="margin-top: 10px;">
                {move || {
                    let p = part.get();
                    match p.as_str() {
                        "bass" => view! {
                            <details class="inst-sheet" open>
                                <summary>"Tablatura del bajo (raíz y quinta)"</summary>
                                {follow_tab(bass_events, "bass")}
                            </details>
                            <details class="inst-sheet">
                                <summary>"Partitura del bajo"</summary>
                                {lead(bass_notes, "Bajo", "Bajo", Some("F"), "bass")}
                            </details>
                        }.into_any(),
                        "guitar" | "ukelele" | "charango" => {
                            let tuning = PARTS.iter().find(|x| x.0 == p).and_then(|x| x.2).unwrap_or("guitar");
                            if strum_events.with(|e| !e.is_empty()) {
                                let sufijo = strum3.as_ref().map(|s| format!(" ({s})")).unwrap_or_default();
                                view! {
                                    <details class="inst-sheet" open>
                                        <summary>{format!("Tablatura de {} con el rasgueo{sufijo}", label().to_lowercase())}</summary>
                                        {follow_tab(strum_events, tuning)}
                                        <p class="muted" style="font-size: 12px; margin: 6px 0px 0px;">"Cada columna es un golpe: hacia abajo se tocan todas las cuerdas; hacia arriba, solo las agudas."</p>
                                    </details>
                                }.into_any()
                            } else {
                                view! { <p class="muted">{format!("No hay digitaciones para estos acordes en {}.", label().to_lowercase())}</p> }.into_any()
                            }
                        }
                        _ => view! {
                            <details class="inst-sheet" open>
                                <summary>"Tutorial: las notas caen sobre el teclado"</summary>
                                <Pieza nombre="PianoFall" props=Box::new(move || js::obj(&[
                                    ("notes", js::to_js(&piano_both.get())),
                                    ("bars", js::to_js(&bars.get())),
                                    ("getPosition", gp()),
                                    ("playing", playing.get().into()),
                                ])) />
                            </details>
                            <details class="inst-sheet">
                                <summary>"Mano derecha: arpegio del acorde"</summary>
                                {lead(piano_right, "Piano · mano derecha", "Piano", None, "piano-right")}
                            </details>
                            <details class="inst-sheet" open>
                                <summary>"Mano izquierda: la raíz de cada acorde"</summary>
                                {lead(piano_left, "Piano · mano izquierda", "Piano (izquierda)", Some("F"), "piano-left")}
                            </details>
                        }.into_any(),
                    }
                }}
            </div>
        </div>
    }
}
