//! Entrenador de melodía (port de MelodyCoach.tsx): con la progresión elegida, tocas notas sueltas y te dice si
//! encajan; lo que tocas se va guardando como melodía.
use std::rc::Rc;

use imelody_core::analysis::listen::{chords_with_note, spell_pitch_class, NoteFit};
use imelody_core::melody::generator::{Melody, MelodyNote};
use imelody_core::theory::chord::{chord_symbol, Chord};
use imelody_core::theory::key::Key;
use imelody_core::theory::note::{chroma, from_midi, note_to_string, Note};
use leptos::prelude::*;
use serde::{Deserialize, Serialize};

use super::puente::{a_fl_studio, a_js, llamar, parar_player, tocar};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotaMelodia {
    pub midi: i32,
    /// Acorde de la progresión sobre el que se tocó.
    pub chord_index: i32,
    pub fit: NoteFit,
}

/// `buildMelody`: reparte las notas de cada acorde a partes iguales dentro de su duración.
pub fn construir(entradas: &[NotaMelodia], n_acordes: usize, pulsos: f64) -> Melody {
    let mut notas = Vec::new();
    for i in 0..n_acordes {
        let propias: Vec<&NotaMelodia> = entradas.iter().filter(|e| e.chord_index == i as i32).collect();
        let paso = if propias.is_empty() { 0.0 } else { pulsos / propias.len() as f64 };
        for (j, e) in propias.iter().enumerate() {
            notas.push(MelodyNote { pitch: from_midi(e.midi, false), start: i as f64 * pulsos + j as f64 * paso, duration: paso });
        }
    }
    Melody { notes: notas, beats_per_bar: 4.0, bars: ((n_acordes as f64 * pulsos) / 4.0).ceil().max(1.0), seed: 0.0 }
}

/// La nota con la ortografía de la tonalidad y su octava.
pub fn nombre_nota(midi: i32, k: &Key) -> String {
    let n = spell_pitch_class(midi, Some(k));
    note_to_string(&Note { octave: Some(midi.div_euclid(12) - 1), ..n })
}

#[component]
pub fn Melodia(
    #[prop(into)] acordes: Signal<Vec<Chord>>,
    #[prop(into)] clave: Signal<Key>,
    #[prop(into)] tempo: Signal<f64>,
    #[prop(into)] pulsos: Signal<f64>,
    #[prop(into)] escuchando: Signal<bool>,
    entradas: RwSignal<Vec<NotaMelodia>>,
    /// Dónde dejar el manejador de cada nota detectada (None al desmontar).
    manejador: StoredValue<Option<Rc<dyn Fn(i32)>>, LocalStorage>,
    mensaje: Callback<String>,
    error: Callback<String>,
) -> impl IntoView {
    let activo = RwSignal::new(0usize);
    let fondo = RwSignal::new(false);
    let guardando = RwSignal::new(true);
    let ultima_oida = RwSignal::new(None::<(i32, NoteFit)>);

    manejador.set_value(Some(Rc::new(move |midi: i32| {
        let cs = acordes.get_untracked();
        if cs.get(activo.get_untracked()).is_none() {
            return;
        }
        // Verde si la nota está en algún acorde de la progresión, rojo si no.
        let fit = if chords_with_note(midi, &cs).is_empty() { NoteFit::Outside } else { NoteFit::Chord };
        ultima_oida.set(Some((midi, fit)));
        if guardando.get_untracked() {
            let i = activo.get_untracked() as i32;
            entradas.update(|e| e.push(NotaMelodia { midi, chord_index: i, fit }));
        }
    })));
    on_cleanup(move || {
        manejador.try_set_value(None);
    });

    // Acordes de fondo: suenan en bucle y el acorde activo avanza con ellos.
    let intervalo = StoredValue::new_local(None::<IntervalHandle>);
    let soltar = move || {
        if let Some(Some(h)) = intervalo.try_get_value() {
            h.clear();
            intervalo.try_set_value(None);
            parar_player();
        }
    };
    Effect::new(move |_| {
        let (sonar, cs, t, b) = (fondo.get(), acordes.get(), tempo.get(), pulsos.get());
        soltar();
        if !sonar || cs.is_empty() {
            return;
        }
        let segundos = (60.0 / t) * b;
        let indice = std::cell::Cell::new(activo.get_untracked() % cs.len());
        let tocar_uno = move || {
            let i = indice.get();
            activo.set(i);
            tocar("playChord", vec![a_js(&cs[i]), (segundos * 0.95).into()], None);
            indice.set((i + 1) % cs.len());
        };
        tocar_uno();
        intervalo.set_value(set_interval_with_handle(tocar_uno, std::time::Duration::from_secs_f64(segundos)).ok());
    });
    on_cleanup(soltar);

    let activo_seguro = move || activo.get().min(acordes.with(|c| c.len().saturating_sub(1)));
    let notas_progresion = move || {
        let mut vistas: Vec<(i32, String)> = Vec::new();
        for c in acordes.get() {
            for n in &c.notes {
                if !vistas.iter().any(|(pc, _)| *pc == chroma(n)) {
                    vistas.push((chroma(n), note_to_string(n)));
                }
            }
        }
        vistas.into_iter().map(|(_, s)| s).collect::<Vec<_>>().join(" · ")
    };
    let melodia = move || construir(&entradas.get(), acordes.with(|c| c.len()), pulsos.get());

    let escuchar_melodia = move || {
        fondo.set(false);
        parar_player();
        let e = error;
        tocar("playMelody", vec![a_js(&melodia()), tempo.get_untracked().into()], Some(Rc::new(move |m| e.run(m))));
    };
    let a_fl = move || {
        let m = melodia();
        let t = tempo.get_untracked();
        let nombre: String = format!("Melodia sobre {}", acordes.get_untracked().iter().map(chord_symbol).collect::<Vec<_>>().join(" ")).replace('/', "-").chars().take(70).collect();
        leptos::task::spawn_local(async move {
            let bytes = llamar("melodyToMidi", &[a_js(&m), t.into()]).unwrap_or(wasm_bindgen::JsValue::NULL);
            let r = a_fl_studio(bytes, &nombre).await;
            mensaje.run(r.message.unwrap_or_default());
        });
    };

    move || {
        if acordes.with(|c| c.is_empty()) {
            return view! { <p class="muted" style="margin: 0px;">"Primero toca o elige los acordes de tu progresión."</p> }.into_any();
        }
        view! {
            <p class="muted" style="font-size: 13px; margin: 0px 0px 10px;">
                "Toca notas sueltas: en verde las que están en tu progresión, en rojo las que no. Mientras tanto no se guardan acordes."
            </p>

            <div class="listen-prog" style="margin-top: 0px;">
                {move || acordes.get().iter().enumerate().map(|(i, c)| view! {
                    <button class=move || format!("listen-melody-chord {}", if i == activo_seguro() { "active" } else { "" }) on:click=move |_| activo.set(i)>
                        {chord_symbol(c)}
                    </button>
                }).collect_view()}
            </div>

            <div class="row" style="margin-top: 10px;">
                <button class=move || format!("btn small {}", if fondo.get() { "" } else { "ghost" }) on:click=move |_| fondo.update(|f| *f = !*f)>
                    {move || if fondo.get() { "■ Parar acordes" } else { "▶ Acordes de fondo" }}
                </button>
                <label class="muted" style="font-size: 13px; display: inline-flex; gap: 6px; align-items: center;">
                    <input type="checkbox" prop:checked=move || guardando.get() on:change=move |e| guardando.set(event_target_checked(&e)) />
                    "Guardar lo que toco"
                </label>
            </div>

            <div class=move || format!("listen-melody-verdict {}", match ultima_oida.get() { Some((_, NoteFit::Chord)) => "chord", Some((_, NoteFit::Outside)) => "outside", Some((_, NoteFit::Scale)) => "scale", None => "" }) aria-live="polite">
                {move || match ultima_oida.get() {
                    Some((midi, fit)) => {
                        let en: Vec<String> = chords_with_note(midi, &acordes.get()).iter().map(chord_symbol).fold(Vec::new(), |mut v, s| { if !v.contains(&s) { v.push(s); } v });
                        view! {
                            <span class="listen-melody-note">{nombre_nota(midi, &clave.get())}</span>
                            <span>
                                <strong>{if fit == NoteFit::Chord { "✓ Está en tu progresión" } else { "✕ No está en tu progresión" }}</strong>
                                <br />
                                <span class="muted" style="font-size: 13px;">
                                    {if en.is_empty() { "No forma parte de ninguno de tus acordes.".to_string() } else { format!("Aparece en {}.", en.join(", ")) }}
                                </span>
                            </span>
                        }.into_any()
                    }
                    None => view! {
                        <span class="muted">{move || if escuchando.get() { "Toca una nota suelta…" } else { "Pulsa “Empezar a escuchar” y toca una nota." }}</span>
                    }.into_any(),
                }}
            </div>

            <p style="font-size: 14px; margin: 10px 0px 0px;">
                "Notas de tu progresión: "<span class="listen-fit chord">{notas_progresion}</span>
            </p>

            {move || (!entradas.with(|e| e.is_empty())).then(|| {
                let lista = entradas.get();
                let k = clave.get();
                let cs = acordes.get();
                let dentro = lista.iter().filter(|e| e.fit == NoteFit::Chord).count();
                let fuera = lista.iter().filter(|e| e.fit == NoteFit::Outside).count();
                let ultima_fuera = lista.last().is_some_and(|e| e.fit == NoteFit::Outside);
                view! {
                    <div class="listen-melody-notes">
                        {lista.iter().enumerate().map(|(i, e)| {
                            let clase = match e.fit { NoteFit::Chord => "listen-note ok", NoteFit::Outside => "listen-note extra", NoteFit::Scale => "listen-note pass" };
                            let sobre = cs.get(e.chord_index as usize).map(chord_symbol).unwrap_or_default();
                            view! {
                                <button class=clase title=format!("Quitar · sobre {sobre}") on:click=move |_| entradas.update(|v| { if i < v.len() { v.remove(i); } })>
                                    {nombre_nota(e.midi, &k)}
                                </button>
                            }
                        }).collect_view()}
                    </div>
                    <p class="muted" style="font-size: 13px; margin: 8px 0px 0px;">
                        {format!("{dentro} en la progresión · {fuera} fuera. Pulsa una nota para quitarla.")}
                        {ultima_fuera.then_some(" La última está fuera: quítala si no te convence.")}
                    </p>
                    <div class="row" style="margin-top: 10px;">
                        <button class="btn ghost small" on:click=move |_| escuchar_melodia()>"▶ Escuchar melodía"</button>
                        <button class="btn small" on:click=move |_| a_fl()>"Melodía a FL Studio"</button>
                        <button class="btn ghost small" on:click=move |_| entradas.set(vec![])>"Borrar"</button>
                    </div>
                    <p class="muted" style="font-size: 12px; margin: 8px 0px 0px;">
                        "Guarda qué notas tocaste y sobre qué acorde, repartidas a partes iguales: el ritmo lo ajustas en FL Studio."
                    </p>
                }
            })}
        }.into_any()
    }
}
