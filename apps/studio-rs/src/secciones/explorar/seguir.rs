//! Lo que suena ahora (port de ChordFollow.tsx) y la barra que se llena fluida (SmoothFill de SmoothBar.tsx).
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;

use imelody_core::songs::songbook::SongBar;
use imelody_core::theory::chord::{chord_symbol, Chord};
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

use crate::js;
use crate::secciones::progresiones::diagramas::acorde_en;

/// La negra que suena (desde el principio), o None si no suena nada.
pub type Reloj = Arc<dyn Fn() -> Option<f64> + Send + Sync>;
/// El acorde tal como se toca (ya transportado). Lee señales: dentro de una vista, se sigue.
pub type AcordeDe = Arc<dyn Fn(&str) -> Option<Chord> + Send + Sync>;

/// Los golpes del rasgueo de un compás («A · A R · R A R» → ['A', '·', 'A', 'R', …]).
pub fn strum_tokens(strum: Option<&str>) -> Vec<String> {
    strum.unwrap_or("").split_whitespace().map(String::from).collect()
}

/// Llama a `f` en cada fotograma hasta que se desmonta el componente (su dueño).
pub fn bucle_raf(mut f: impl FnMut() + 'static) {
    let vivo = StoredValue::new(());
    let cb: Rc<RefCell<Option<Closure<dyn FnMut()>>>> = Rc::new(RefCell::new(None));
    let cb2 = cb.clone();
    *cb.borrow_mut() = Some(Closure::new(move || {
        if vivo.try_get_value().is_none() {
            // Se suelta el cierre después de esta llamada (rompe el ciclo).
            let c = cb2.clone();
            leptos::task::spawn_local(async move {
                c.borrow_mut().take();
            });
            return;
        }
        f();
        if let Some(c) = cb2.borrow().as_ref() {
            let _ = js::window().request_animation_frame(c.as_ref().unchecked_ref());
        }
    }));
    let primero = cb.borrow();
    if let Some(c) = primero.as_ref() {
        let _ = js::window().request_animation_frame(c.as_ref().unchecked_ref());
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Ahora {
    bar: usize,
    chord: usize,
    beat: i64,
    token: i64,
}

/// Lo que suena ahora mientras se reproduce una canción sin letra: el acorde grande con una barra que se va llenando
/// hasta que cambia, los tiempos del compás, el golpe del rasgueo que toca y el acorde que viene.
#[component]
pub fn ChordFollow(
    #[prop(into)] timeline: Signal<Vec<SongBar>>,
    beats: f64,
    #[prop(optional)] strum: Option<String>,
    get_beat: Reloj,
    chord_of: AcordeDe,
    #[prop(into)] kind: Signal<String>,
    #[prop(optional)] waiting_text: Option<&'static str>,
) -> impl IntoView {
    let waiting_text = waiting_text.unwrap_or("Cargando el sonido… (si no empieza, pulsa «Activar sonido» arriba)");
    let tokens = strum_tokens(strum.as_deref());
    let n_tokens = tokens.len();
    let fill = NodeRef::<html::Span>::new();
    let now = RwSignal::new(None::<Ahora>);
    let mut last = None::<Ahora>;
    bucle_raf(move || {
        let Some(b) = get_beat().filter(|b| *b >= 0.0) else { return };
        let Some(r) = timeline.try_with_untracked(|tl| {
            if tl.is_empty() {
                return None;
            }
            let bar = ((b / beats).floor().max(0.0) as usize).min(tl.len() - 1);
            let cur = &tl[bar];
            if cur.chords.is_empty() {
                return None;
            }
            let ci = cur.chords.iter().position(|c| b >= c.start && b < c.start + c.beats).unwrap_or(cur.chords.len() - 1);
            let c = &cur.chords[ci];
            // La barra se llena durante lo que dura el acorde, contando los compases seguidos con el mismo.
            let mut end = c.start + c.beats;
            if ci == cur.chords.len() - 1 {
                for k in bar + 1..tl.len() {
                    let Some(first) = tl[k].chords.first() else { break };
                    if first.symbol != c.symbol {
                        break;
                    }
                    end = first.start + first.beats;
                    if tl[k].chords.len() > 1 {
                        break;
                    }
                }
            }
            let mut start = c.start;
            if ci == 0 {
                for k in (0..bar).rev() {
                    let Some(lc) = tl[k].chords.last() else { break };
                    if lc.symbol != c.symbol {
                        break;
                    }
                    start = lc.start;
                    if tl[k].chords.len() > 1 {
                        break;
                    }
                }
            }
            let frac = ((b - start) / (end - start).max(0.001)).clamp(0.0, 1.0);
            let in_bar = b - bar as f64 * beats;
            let beat = in_bar.floor() as i64;
            let token = if n_tokens > 0 { ((in_bar / beats) * n_tokens as f64).floor() as i64 } else { -1 };
            Some((Ahora { bar, chord: ci, beat, token }, frac))
        }) else {
            return;
        };
        let Some((a, frac)) = r else { return };
        if let Some(el) = fill.get_untracked() {
            let _ = web_sys::HtmlElement::style(&el).set_property("width", &format!("{}%", frac * 100.0));
        }
        if last != Some(a) {
            last = Some(a);
            now.set(Some(a));
        }
    });

    let chord_of2 = chord_of.clone();
    let name = move |sym: &str| chord_of2(sym).map(|c| chord_symbol(&c)).unwrap_or_else(|| sym.to_string());
    move || {
        let Some(a) = now.get() else {
            return view! { <div class="chord-follow"><span class="muted">{waiting_text}</span></div> }.into_any();
        };
        let tl = timeline.get();
        let Some(bar) = tl.get(a.bar) else { return ().into_any() };
        let Some(c) = bar.chords.get(a.chord) else { return ().into_any() };
        // El siguiente acorde distinto y cuántos tiempos faltan.
        let mut next = None;
        'fuera: for k in a.bar..tl.len() {
            for x in &tl[k].chords {
                if x.start > c.start && x.symbol != c.symbol {
                    next = Some(x.clone());
                    break 'fuera;
                }
            }
        }
        let beat_now = a.bar as f64 * beats + a.beat as f64;
        let in_beats = next.as_ref().map(|n| imelody_core::analysis::listen::js_round(n.start - beat_now).max(0.0)).unwrap_or(0.0);
        let chord = chord_of(&c.symbol);
        let next_chord = next.as_ref().and_then(|n| chord_of(&n.symbol));
        let k = kind.get();
        let tiempos = (0..beats as i64)
            .map(|i| {
                let cls = format!("{} {}", if i == a.beat { "on" } else { "" }, if i == 0 { "first" } else { "" });
                view! { <span class=cls>{i + 1}</span> }
            })
            .collect_view();
        let rasgueo = (!tokens.is_empty()).then(|| {
            let golpes = tokens
                .iter()
                .enumerate()
                .map(|(i, t)| {
                    let cls = format!("{} {}", if i as i64 == a.token { "on" } else { "" }, if t == "·" { "rest" } else { "" });
                    let flecha = match t.as_str() {
                        "A" => "↓",
                        "R" => "↑",
                        _ => "·",
                    };
                    view! { <span class=cls>{flecha}</span> }
                })
                .collect_view();
            view! { <div class="chord-follow-strum" title="Rasgueo: A = abajo, R = arriba, · = no tocar">{golpes}</div> }
        });
        let luego = match &next {
            Some(n) => {
                let nombre = if next_chord.is_some() { name(&n.symbol) } else { n.symbol.clone() };
                let cuando = if in_beats <= 1.0 { view! { <em>"¡ya!"</em> }.into_any() } else { format!("en {in_beats} tiempos").into_any() };
                view! { "Luego " <strong>{nombre}</strong> " " {cuando} }.into_any()
            }
            None => "Último acorde".into_any(),
        };
        view! {
            <div class="chord-follow" aria-live="polite">
                <div class="chord-follow-main">
                    <span class="listen-eyebrow">{format!("{} · compás {} de {}", bar.section, a.bar + 1, tl.len())}</span>
                    <span class="chord-follow-name">{name(&c.symbol)}</span>
                    <span class="chord-follow-bar" title="Se llena hasta que cambia el acorde"><span node_ref=fill></span></span>
                    <div class="chord-follow-beats" aria-label=format!("Tiempo {} de {}", a.beat + 1, beats)>{tiempos}</div>
                    {rasgueo}
                    <span class="chord-follow-next">{luego}</span>
                </div>
                <div class="chord-follow-diagrams">
                    {chord.map(|c| acorde_en(&c, &k, true))}
                    {next_chord.map(|c| view! { <div class="chord-follow-upcoming">{acorde_en(&c, &k, true)}</div> })}
                </div>
            </div>
        }
        .into_any()
    }
}

/// Barra de relleno (0-1) que se mueve fluida (SmoothFill): cada cambio lanza una animación de `transform` desde donde
/// esté la barra en ese instante. Su caja debe tener `overflow: hidden`.
#[component]
pub fn SmoothFill(#[prop(into)] value: Signal<f64>) -> impl IntoView {
    let el = NodeRef::<html::I>::new();
    let fmt = |v: f64| format!("translate3d({:.3}%,0,0)", (v - 1.0) * 100.0);
    let estado = StoredValue::new_local((None::<f64>, 0.0_f64, None::<JsValue>));
    Effect::new(move |_| {
        let v = value.get();
        let v = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
        let Some(e) = el.get() else { return };
        let (to, from, anim) = estado.get_value();
        let Some(to) = to else {
            let _ = web_sys::HtmlElement::style(&e).set_property("transform", &fmt(v));
            estado.set_value((Some(v), v, None));
            return;
        };
        if (to - v).abs() < 1e-4 {
            return;
        }
        // Dónde está ahora (según el progreso real de su animación).
        let c = anim
            .as_ref()
            .and_then(|a| {
                let efecto = js::get(a, "effect");
                js::call(&efecto, "getComputedTiming", &[]).ok().map(|t| js::get(&t, "progress").as_f64())
            })
            .flatten()
            .map(|p| from + (to - from) * p)
            .unwrap_or(to);
        if let Some(a) = &anim {
            let _ = js::call(a, "cancel", &[]);
        }
        let _ = web_sys::HtmlElement::style(&e).set_property("transform", &fmt(v));
        let marcos = js_sys::Array::of2(&js::obj(&[("transform", fmt(c).into())]), &js::obj(&[("transform", fmt(v).into())]));
        let op = js::obj(&[("duration", 160.into()), ("easing", "cubic-bezier(0.25, 0.6, 0.35, 1)".into())]);
        let nueva = js::call(&e, "animate", &[marcos.into(), op]).ok();
        estado.set_value((Some(v), c, nueva));
    });
    view! { <i node_ref=el style="display: block; width: 100%; height: 100%; will-change: transform; transition: none;"></i> }
}
