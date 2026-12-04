//! `FollowTab` (apps/studio/src/components/FollowTab.tsx): tablatura que corre a la par de la obra. La línea clara es
//! lo que suena ahora y la tablatura se desplaza sola; pulsar en ella lleva la obra a ese punto.
use std::rc::Rc;

use imelody_core::songs::structure::simplify_chord;
use imelody_core::tab::tab::{finger_tab, tuning_by_id, TabEvent, TabOptions};
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::JsCast;

use super::datos::num;
use super::reloj::Compas;
use super::util::{bucle_del_componente, en_pantalla};

const PX_PER_BEAT: f64 = 50.0;
const ROW: f64 = 24.0;
const TOP: f64 = 36.0;

#[component]
pub fn FollowTab(
    events: Vec<TabEvent>,
    tuning_id: String,
    bars: Vec<Compas>,
    get_position: Rc<dyn Fn() -> f64>,
    on_seek: Callback<f64>,
    beats_per_bar: f64,
) -> impl IntoView {
    let tuning = tuning_by_id(&tuning_id);
    let columns = std::sync::Arc::new(finger_tab(&events, &tuning, &TabOptions::default()));
    if columns.is_empty() {
        return view! { <p class="muted" style="margin: 0">"No hay notas para la tablatura."</p> }.into_any();
    }
    let strings = tuning.strings.len();
    let height = TOP + (strings as f64 - 1.0) * ROW + 16.0;
    let width = 1f64.max(bars.len() as f64 * beats_per_bar * PX_PER_BEAT + 40.0);
    // La aguda arriba, como en cualquier tablatura.
    let y_of = move |s: f64| TOP + (strings as f64 - 1.0 - s) * ROW;
    let bars = Rc::new(bars);

    // Segundo de la obra → negra, dentro del compás que suena.
    let beat_at = {
        let bars = bars.clone();
        move |t: f64| -> f64 {
            let mut i: i64 = -1;
            if !bars.is_empty() && t >= bars[0].start && t < bars[bars.len() - 1].end {
                let (mut lo, mut hi) = (0usize, bars.len() - 1);
                while lo < hi {
                    let mid = (lo + hi).div_ceil(2);
                    if bars[mid].start <= t {
                        lo = mid;
                    } else {
                        hi = mid - 1;
                    }
                }
                i = if t < bars[lo].end { lo as i64 } else { -1 };
            }
            if i < 0 {
                return if t < bars.first().map(|b| b.start).unwrap_or(0.0) { -1.0 } else { bars.len() as f64 * beats_per_bar };
            }
            let b = &bars[i as usize];
            (i as f64 + (t - b.start) / (b.end - b.start)) * beats_per_bar
        }
    };

    let now_key = RwSignal::new(String::new());
    let head = NodeRef::<leptos::svg::Line>::new();
    let caja = NodeRef::<html::Div>::new();
    let visible = en_pantalla(caja);
    {
        let columns = columns.clone();
        let mut scroll = -1.0_f64;
        bucle_del_componente(move |_| {
            // Fuera de la vista (o en un apartado plegado), nada que mover.
            if !visible.get() {
                return true;
            }
            let beat = beat_at(get_position());
            let x = 20.0 + beat * PX_PER_BEAT;
            if let Some(h) = head.get_untracked() {
                let _ = h.style().set_property("opacity", if beat >= 0.0 { "1" } else { "0" });
                let _ = h.set_attribute("transform", &format!("translate({} 0)", num(x)));
            }
            if let Some(el) = caja.get_untracked() {
                if beat >= 0.0 {
                    // La línea, a un tercio del ancho: se ve lo que viene. Se acerca con suavidad al objetivo.
                    let cw = el.client_width() as f64;
                    let target = 0f64.max(x - cw / 3.0);
                    if scroll < 0.0 || (target - scroll).abs() > cw {
                        scroll = target;
                    } else {
                        scroll += (target - scroll) * 0.35;
                    }
                    if (el.scroll_left() as f64 - scroll).abs() > 0.5 {
                        el.set_scroll_left(scroll as i32);
                    }
                }
            }
            // Las columnas que suenan: búsqueda binaria y se mira hacia atrás unas pocas.
            let (mut lo, mut hi) = (0usize, columns.len());
            while lo < hi {
                let mid = (lo + hi) >> 1;
                if columns[mid].event.start <= beat + 0.05 {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            let mut sounding = Vec::new();
            let mut i = lo as i64 - 1;
            while i >= 0 && i >= lo as i64 - 48 {
                let c = &columns[i as usize];
                if beat < c.event.start + 0.25f64.max(c.event.duration) {
                    sounding.push(i);
                }
                i -= 1;
            }
            sounding.reverse();
            let k = sounding.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
            if now_key.try_with_untracked(|p| *p != k) == Some(true) {
                now_key.set(k);
            }
            now_key.try_get_untracked().is_some()
        });
    }

    let click = {
        let bars = bars.clone();
        move |e: web_sys::MouseEvent| {
            let Some(el) = e.current_target().and_then(|t| t.dyn_into::<web_sys::Element>().ok()) else { return };
            let r = el.get_bounding_client_rect();
            let b = (e.client_x() as f64 - r.left() - 20.0) / PX_PER_BEAT;
            let i = (b / beats_per_bar).floor();
            let idx = (bars.len() as f64 - 1.0).min(0f64.max(i));
            if let Some(bar) = bars.get(idx as usize).filter(|_| !bars.is_empty()) {
                on_seek.run(bar.start + (b / beats_per_bar - i) * (bar.end - bar.start));
            }
        }
    };

    let nombres = tuning.names.iter().enumerate().map(|(s, n)| view! { <text x="4" y=num(y_of(s as f64) + 4.0) class="ftab-name">{n.clone()}</text> }).collect_view();
    let cuerdas = (0..strings).map(|s| view! { <line x1="0" x2=num(width) y1=num(y_of(s as f64)) y2=num(y_of(s as f64)) class="ftab-string"></line> }).collect_view();
    let compases = bars
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let bx = 20.0 + i as f64 * beats_per_bar * PX_PER_BEAT;
            let mut acordes: Vec<String> = Vec::new();
            for c in b.bar.split(' ').filter(|s| !s.is_empty()).map(simplify_chord) {
                if !acordes.contains(&c) {
                    acordes.push(c);
                }
            }
            view! {
                <g>
                    <line x1=num(bx) x2=num(bx) y1=num(y_of(strings as f64 - 1.0)) y2=num(y_of(0.0)) class="ftab-bar"></line>
                    <text x=num(bx + 3.0) y="14" class="ftab-num">{i + 1}</text>
                    <text x=num(bx + 24.0) y="14" class="ftab-chord">{acordes.join(" ")}</text>
                </g>
            }
        })
        .collect_view();
    let trastes = columns
        .iter()
        .flat_map(|c| {
            c.positions
                .iter()
                .map(|p| view! { <text x=num(20.0 + c.event.start * PX_PER_BEAT + 4.0) y=num(y_of(p.string) + 5.0) class="ftab-fret">{num(p.fret)}</text> })
                .collect::<Vec<_>>()
        })
        .collect_view();
    let ahora = {
        let columns = columns.clone();
        move || {
            let k = now_key.get();
            if k.is_empty() {
                return vec![];
            }
            k.split(',')
                .filter_map(|i| i.parse::<usize>().ok().and_then(|i| columns.get(i)))
                .flat_map(|c| {
                    c.positions
                        .iter()
                        .map(|p| {
                            let cx = 20.0 + c.event.start * PX_PER_BEAT + 4.0 + num(p.fret).len() as f64 * 4.0;
                            view! { <circle cx=num(cx) cy=num(y_of(p.string)) r="11" class="ftab-now"></circle> }
                        })
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>()
        }
    };

    view! {
        <div class="ftab" node_ref=caja>
            <svg width=num(width) height=num(height) on:click=click style="cursor: pointer">
                <g class="ftab-names">{nombres}</g>
                {cuerdas}
                {compases}
                {trastes}
                {ahora}
                <line node_ref=head x1="0" x2="0" y1=num(TOP - 12.0) y2=num(y_of(0.0) + 10.0) class="ftab-head"></line>
            </svg>
        </div>
    }
    .into_any()
}
