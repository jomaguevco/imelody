//! «Explorar» (port de apps/studio/src/components/ExplorePanel.tsx): el cancionero, tus canciones, las de tus vídeos
//! y las partituras de tu biblioteca; abrir una canción, transportarla, oír el acompañamiento a tempo (con el
//! entrenador de velocidad), practicarla escuchándote, sus acordes en tu instrumento, la letra, las partes y la
//! melodía; y el editor de canciones propias.
//!
//! Subcomponentes: ChordFollow y SmoothFill (`seguir.rs`), SongParts (`partes.rs`), versiones propias de TabView y
//! ChordSheetView (`vistas.rs`), InstrumentChord = `progresiones::diagramas::acorde_en`. Siguen en React, por el
//! puente `imelodyIslands.explorar` (`puente.rs`): FollowTab, LeadSheetView y PianoFall (dentro de SongParts) y la
//! canción de un vídeo (useVideoSong, useLyrics, LyricsChords, VideoInstruments con SectionCardFlat).
mod datos;
mod partes;
mod puente;
mod seguir;
mod vistas;

use std::sync::Arc;
use std::time::Duration;

use imelody_core::analysis::listen::{analyze_frame, js_round, recommended_frame_size, AnalyzeOptions, ChordTracker, CheckStatus, UpdateOptions};
use imelody_core::analysis::take::ProgressionPractice;
use imelody_core::score::follower::{FollowOptions, FollowStatus, PracticeStep, ScoreFollower};
use imelody_core::songs::chord_sheet::{chord_sheet_to_chord_pro, chord_sheet_to_text, ChordSheet};
use imelody_core::songs::songbook::{parse_sections_text, sections_to_text, song_chord_symbols, song_melody, song_timeline, SongBar, SongMelodyNote, SongbookEntry};
use imelody_core::songs::structure::transpose_symbol;
use imelody_core::tab::tab::{finger_tab, tuning_by_id, TabEvent, TabOptions, Tuning};
use imelody_core::theory::chord::{chord_symbol, parse_chord_symbol, Chord};
use imelody_core::theory::key::{Key, Mode};
use imelody_core::theory::note::{chroma, from_midi, note_to_string};
use leptos::html;
use leptos::prelude::*;
use serde_json::{json, Map, Value};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

use crate::ctx::Ctx;
use crate::js;
use crate::secciones::progresiones::diagramas::{acorde_en, INSTRUMENTOS};
use datos::*;
use partes::SongParts;
use puente::{CancionVideo, Hueco};
use seguir::{strum_tokens, AcordeDe, ChordFollow, Reloj, SmoothFill};
use vistas::{ChordSheetView, TabView};

/* ---------------- Utilidades ---------------- */

fn player() -> JsValue {
    js::get(&js::islas(), "player")
}

fn player_call(metodo: &'static str, args: Vec<JsValue>) {
    leptos::task::spawn_local(async move {
        if let Err(e) = js::call_async(&player(), metodo, &args).await {
            web_sys::console::warn_2(&format!("reproductor.{metodo}:").into(), &e);
        }
    });
}

fn stop_all_playback() {
    let _ = js::call(&js::islas(), "stopAllPlayback", &[]);
}

fn desktop() -> JsValue {
    js::get(&js::window(), "imelodyDesktop")
}

fn existe(v: &JsValue) -> bool {
    !v.is_undefined() && !v.is_null()
}

fn main_el() -> Option<web_sys::Element> {
    js::window().document()?.query_selector("main.workspace-main").ok().flatten()
}

fn raf(f: impl FnOnce() + 'static) {
    let cb = Closure::once_into_js(f);
    let _ = js::window().request_animation_frame(cb.unchecked_ref());
}

fn scroll_main(top: f64) {
    raf(move || {
        if let Some(m) = main_el() {
            let _ = js::call(&m, "scrollTo", &[js::obj(&[("top", top.into())])]);
        }
    });
}

fn main_scroll_top() -> f64 {
    main_el().map(|m| m.scroll_top() as f64).unwrap_or(0.0)
}

/// Escucha un evento mientras exista el componente.
fn escuchar(objetivo: web_sys::EventTarget, evento: &'static str, f: impl Fn(web_sys::Event) + 'static) {
    let cb = Closure::<dyn Fn(web_sys::Event)>::new(f);
    let _ = objetivo.add_event_listener_with_callback(evento, cb.as_ref().unchecked_ref());
    let guardado = StoredValue::new_local(Some((objetivo, cb)));
    on_cleanup(move || {
        if let Some(Some((t, cb))) = guardado.try_update_value(|v| v.take()) {
            let _ = t.remove_event_listener_with_callback(evento, cb.as_ref().unchecked_ref());
        }
    });
}

/// `s.split(/\s+/)` de JS (un espacio al principio o al final deja un trozo vacío).
fn split_ws(s: &str) -> Vec<&str> {
    let mut out = vec![];
    let mut start = 0;
    let mut in_ws = false;
    for (i, c) in s.char_indices() {
        if c.is_whitespace() {
            if !in_ws {
                out.push(&s[start..i]);
                in_ws = true;
            }
        } else if in_ws {
            start = i;
            in_ws = false;
        }
    }
    out.push(if in_ws { "" } else { &s[start..] });
    out
}

fn fmt_time(s: f64) -> String {
    format!("{}:{:02}", (s / 60.0).floor(), (s % 60.0).floor() as i64)
}

/// Quitar tildes y signos para comparar títulos.
fn norm(s: &str) -> String {
    let nfd: String = js_sys::JsString::from(s).normalize("NFD").into();
    let limpio: String = nfd
        .chars()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .collect::<String>()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() || c == ' ' { c } else { ' ' })
        .collect();
    limpio.split(' ').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

fn locale_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    js_sys::JsString::from(a).locale_compare(b, &js_sys::Array::new(), &js_sys::Object::new()).cmp(&0)
}

/// Guardar un texto como archivo (descarga del navegador).
fn descargar(texto: &str, tipo: &str, nombre: &str) {
    let partes = js_sys::Array::of1(&JsValue::from_str(texto));
    let op = web_sys::BlobPropertyBag::new();
    op.set_type(tipo);
    let Ok(blob) = web_sys::Blob::new_with_str_sequence_and_options(&partes, &op) else { return };
    let Ok(url) = web_sys::Url::create_object_url_with_blob(&blob) else { return };
    if let Some(a) = js::window().document().and_then(|d| d.create_element("a").ok()).and_then(|a| a.dyn_into::<web_sys::HtmlAnchorElement>().ok()) {
        a.set_href(&url);
        a.set_download(nombre);
        a.click();
    }
    set_timeout(move || { let _ = web_sys::Url::revoke_object_url(&url); }, Duration::from_millis(2000));
}

const STATUS: [(&str, &str); 4] = [("silent", "Toca este acorde…"), ("correct", "✓ ¡Bien!"), ("close", "Casi: revisa alguna cuerda"), ("wrong", "✕ Ese no es")];

fn check_status(c: &CheckStatus) -> &'static str {
    match c {
        CheckStatus::Silent => "silent",
        CheckStatus::Correct => "correct",
        CheckStatus::Close => "close",
        CheckStatus::Wrong => "wrong",
    }
}

fn follow_status(s: &FollowStatus) -> &'static str {
    match s {
        FollowStatus::Waiting => "waiting",
        FollowStatus::Correct => "correct",
        FollowStatus::Wrong => "wrong",
        FollowStatus::Done => "done",
    }
}

/* ---------------- Estado ---------------- */

#[derive(Clone, Copy)]
struct S {
    ctx: Ctx,
    return_to: RwSignal<Option<String>>,
    confirm_delete: RwSignal<Option<String>>,
    query: RwSignal<String>,
    kind: RwSignal<String>,
    difficulty: RwSignal<f64>,
    origin: RwSignal<String>,
    category: RwSignal<String>,
    family: RwSignal<String>,
    only_known: RwSignal<bool>,
    known: RwSignal<Vec<String>>,
    user_songs: RwSignal<Vec<Value>>,
    scores: RwSignal<Vec<Value>>,
    scores_loaded: RwSignal<bool>,
    /// Partituras ya abiertas: id → (canción, melódica, para qué instrumentos).
    score_songs: RwSignal<Vec<(String, Arc<SongbookEntry>, bool, String)>>,
    open_id: RwSignal<Option<String>>,
    loading_score: RwSignal<Option<String>>,
    semis: RwSignal<i32>,
    playing_bar: RwSignal<i64>,
    draft: RwSignal<Option<Borrador>>,
    notice: RwSignal<Option<String>>,
    list_scroll: StoredValue<f64>,
    entries: Memo<Vec<Entrada>>,
    shown: Memo<Vec<Entrada>>,
    entry: Memo<Option<Entrada>>,
    song: Memo<Option<Arc<SongbookEntry>>>,
    key: Memo<Option<Key>>,
    timeline: Memo<Vec<SongBar>>,
    distinct: Memo<Vec<Chord>>,
    sequence: Memo<Vec<Chord>>,
    melody_notes: Memo<Vec<SongMelodyNote>>,
    tuning: Memo<Option<Tuning>>,
    video_id: Memo<Option<String>>,
    video: CancionVideo,
    lyrics_wanted: RwSignal<bool>,
    song_tab: RwSignal<String>,
    // Entrenador de velocidad.
    trainer: RwSignal<bool>,
    start_pct: RwSignal<f64>,
    step_pct: RwSignal<f64>,
    pct: RwSignal<f64>,
    metronome: RwSignal<bool>,
    // Acompañamiento.
    play_clock: StoredValue<Option<f64>>,
    play_timer: StoredValue<Option<IntervalHandle>>,
    // Práctica escuchándote.
    practice: RwSignal<Option<&'static str>>,
    chord_index: RwSignal<usize>,
    chord_status: RwSignal<&'static str>,
    holding: RwSignal<f64>,
    melody_index: RwSignal<i64>,
    melody_status: RwSignal<&'static str>,
    tracker: StoredValue<ChordTracker, LocalStorage>,
    progress: StoredValue<Option<ProgressionPractice>, LocalStorage>,
    follower: StoredValue<Option<ScoreFollower>, LocalStorage>,
    round: StoredValue<u32>,
    pct_ref: StoredValue<f64>,
    listening: RwSignal<bool>,
    input_error: RwSignal<Option<String>>,
    entrada: StoredValue<Option<JsValue>, LocalStorage>,
    arrancando: StoredValue<u32>,
}

impl S {
    fn song_u(self) -> Option<Arc<SongbookEntry>> {
        self.song.get_untracked()
    }

    /// El acorde tal como se toca ahora (con el transporte de tono aplicado).
    fn chord_of(self, sym: &str) -> Option<Chord> {
        let k = self.key.get()?;
        transposed(sym, self.semis.get(), &k)
    }

    fn bpm_at(self, p: f64) -> f64 {
        js_round(self.song.with_untracked(|s| s.as_ref().map(|s| s.tempo).unwrap_or(90.0)) * p / 100.0)
    }

    fn bpm_at_tracked(self, p: f64) -> f64 {
        js_round(self.song.with(|s| s.as_ref().map(|s| s.tempo).unwrap_or(90.0)) * p / 100.0)
    }

    /* ---------- Navegación ---------- */

    fn open(self, e: Entrada) {
        let id = e.id();
        self.open_id.set(Some(id));
        if e.origen == "score" && e.song.is_none() {
            let meta = e.meta.clone().unwrap();
            self.loading_score.set(Some(texto(&meta, "title")));
            leptos::task::spawn_local(async move {
                match song_from_score(&meta).await {
                    Ok((s, melodic, parts)) => {
                        let mid = texto(&meta, "id");
                        self.score_songs.try_update(|m| {
                            m.retain(|x| x.0 != mid);
                            m.push((mid, Arc::new(s), melodic, parts));
                        });
                    }
                    Err(err) => {
                        self.notice.try_set(Some(err));
                    }
                }
                self.loading_score.try_set(None);
            });
        }
    }

    fn go_to(self, e: Entrada) {
        if self.open_id.get_untracked().is_none() && self.draft.get_untracked().is_none() {
            self.list_scroll.set_value(main_scroll_top());
        }
        // Otra canción: el «Volver al vídeo» era de la anterior.
        if Some(e.id()) != self.open_id.get_untracked() {
            self.return_to.set(None);
            stop_all_playback();
        }
        self.open(e);
        scroll_main(0.0);
    }

    fn back(self) {
        stop_all_playback();
        self.open_id.set(None);
        self.draft.set(None);
        self.return_to.set(None);
        scroll_main(self.list_scroll.get_value());
    }

    /// Salir del editor: a la canción que editabas, o a la lista si era nueva.
    fn cancel_draft(self) {
        if self.draft.with_untracked(|d| d.as_ref().is_some_and(|d| !d.id.is_empty())) {
            self.draft.set(None);
        } else {
            self.back();
        }
    }

    /* ---------- Acompañamiento ---------- */

    fn get_beat(self) -> Option<f64> {
        let sp = js::get(&player(), "sequencePosition").as_f64();
        let c = self.play_clock.try_get_value().flatten();
        match (c, sp) {
            (Some(tempo), Some(sp)) => Some(sp * tempo / 60.0),
            _ => None,
        }
    }

    fn clear_timer(self) {
        if let Some(Some(h)) = self.play_timer.try_get_value() {
            h.clear();
        }
        self.play_timer.try_set_value(None);
    }

    fn stop_play(self) {
        let _ = js::call(&player(), "stop", &[]);
        self.clear_timer();
        self.play_clock.try_set_value(None);
        self.playing_bar.try_set(-1);
    }

    fn play_along(self, at_pct: f64) {
        let (Some(song), Some(key)) = (self.song_u(), self.key.get_untracked()) else { return };
        self.video.pause();
        let _ = js::call(&player(), "stop", &[]);
        self.clear_timer();
        self.pct.set(at_pct);
        let tempo = self.bpm_at(at_pct);
        let semis = self.semis.get_untracked();
        let timeline = self.timeline.get_untracked();
        let voicing_of = |symbol: &str| {
            let ch = transposed(symbol, semis, &key)?;
            let root_midi = 48 + chroma(&ch.root);
            let tones: Vec<i32> = ch
                .notes
                .iter()
                .map(|n| {
                    let mut m = 60 + chroma(n);
                    while m < root_midi + 12 {
                        m += 12;
                    }
                    m
                })
                .collect();
            Some((root_midi, tones))
        };
        // Con rasgueo escrito, los acordes suenan con su ritmo (abajo: entero; arriba: solo los agudos); sin él, un
        // acorde largo por cada cambio.
        let tokens = strum_tokens(song.strum.as_deref());
        let hits: Vec<(usize, &String)> = tokens.iter().enumerate().filter(|(_, t)| *t == "A" || *t == "R").collect();
        let mut notes: Vec<Value> = vec![];
        let nota = |m: i32, start: f64, duration: f64| json!({ "pitch": from_midi(m, false), "start": start, "duration": duration });
        for bar in &timeline {
            if hits.is_empty() {
                for c in &bar.chords {
                    if let Some((r, tones)) = voicing_of(&c.symbol) {
                        for m in std::iter::once(r).chain(tones) {
                            notes.push(nota(m, c.start, c.beats * 0.95));
                        }
                    }
                }
                continue;
            }
            let slot = song.beats / tokens.len() as f64;
            for (i, (k, t)) in hits.iter().enumerate() {
                let start = bar.start + *k as f64 * slot;
                let c = bar.chords.iter().find(|x| start >= x.start - 1e-6 && start < x.start + x.beats - 1e-6).or(bar.chords.last());
                let Some((r, tones)) = c.and_then(|c| voicing_of(&c.symbol)) else { continue };
                let next_k = hits.get(i + 1).map(|h| h.0).unwrap_or(tokens.len());
                let duration = 0.2_f64.max((next_k - k) as f64 * slot * 0.95);
                let pitches: Vec<i32> = if *t == "A" { std::iter::once(r).chain(tones).collect() } else { tones };
                for m in pitches {
                    notes.push(nota(m, start, duration));
                }
            }
        }
        self.play_clock.set_value(Some(tempo));
        let melody = json!({ "notes": notes, "beatsPerBar": song.beats, "bars": timeline.len(), "seed": 0 });
        // El compás que suena sale del reloj del audio (no de un temporizador aparte, que se desfasaba).
        let started = std::cell::Cell::new(false);
        let waited = std::cell::Cell::new(0);
        let n_bars = timeline.len() as i64;
        let beats = song.beats;
        let h = set_interval_with_handle(
            move || {
                if self.playing_bar.try_get_untracked().is_none() {
                    return;
                }
                let beat = self.get_beat();
                // La primera vez el instrumento tarda en cargar: se espera hasta 30 s a que empiece a sonar.
                if beat.is_none() && !started.get() {
                    waited.set(waited.get() + 1);
                    if waited.get() < 300 {
                        self.playing_bar.set(0);
                        return;
                    }
                }
                if beat.is_some() {
                    started.set(true);
                }
                let bar = beat.map(|b| (b / beats).floor() as i64).unwrap_or(n_bars);
                if bar < n_bars {
                    self.playing_bar.set(bar);
                    return;
                }
                // Una vuelta más, un poco más rápida, hasta llegar al tempo original.
                if self.trainer.get_untracked() && at_pct < 100.0 {
                    self.play_along(100.0_f64.min(at_pct + self.step_pct.get_untracked()));
                } else {
                    self.stop_play();
                }
            },
            Duration::from_millis(100),
        )
        .ok();
        self.play_timer.set_value(h);
        player_call("playMelody", vec![js::to_js(&melody), tempo.into()]);
    }

    fn toggle_original(self) {
        // El acompañamiento sintetizado y la grabación no suenan a la vez.
        if !self.video.estado.with_untracked(|e| e.playing) {
            self.stop_play();
        }
        self.video.toggle();
    }

    /* ---------- Práctica escuchándote ---------- */

    fn on_analysis(self, samples: Vec<f64>, sample_rate: f64, time_ms: f64) {
        let kind = self.kind.get_untracked();
        let opciones = AnalyzeOptions { instrument: Some(listen(&kind)), ..Default::default() };
        let Ok(a) = analyze_frame(&samples, sample_rate, &opciones) else { return };
        let mut avance = None;
        self.progress.update_value(|p| {
            let Some(p) = p.as_mut() else { return };
            let st = self.tracker.try_update_value(|t| t.update(&a, time_ms, &UpdateOptions { instrument: Some(listen(&kind)), ..Default::default() }));
            let Some(st) = st else { return };
            if let Ok(r) = p.update(&st.heard, st.onset, time_ms) {
                avance = Some(r);
            }
        });
        if let Some(r) = avance {
            self.chord_index.set(r.index);
            self.chord_status.set(check_status(&r.check.status));
            self.holding.set(r.holding);
            // Cada vuelta completa a la progresión, el metrónomo sube un poco.
            if r.round > self.round.get_value() {
                self.round.set_value(r.round);
                if let Some(song) = self.song_u().filter(|_| self.trainer.get_untracked() && self.pct_ref.get_value() < 100.0) {
                    let p = 100.0_f64.min(self.pct_ref.get_value() + self.step_pct.get_untracked());
                    self.pct_ref.set_value(p);
                    self.pct.set(p);
                    if self.metronome.get_untracked() {
                        let _ = js::call(&player(), "updateMetronome", &[self.bpm_at(p).into(), song.beats.into()]);
                    }
                }
            }
        }
        let mut seguido = None;
        self.follower.update_value(|f| {
            if let Some(f) = f.as_mut() {
                seguido = Some(f.update(&a, time_ms));
            }
        });
        if let Some(st) = seguido {
            if st.advanced || st.status != FollowStatus::Waiting {
                self.melody_status.set(follow_status(&st.status));
            }
            if st.advanced {
                self.melody_index.set(st.index as i64);
            }
        }
    }

    fn stop_input(self) {
        if let Some(Some(e)) = self.entrada.try_get_value() {
            let _ = js::call(&e, "stop", &[]);
        }
        self.entrada.try_set_value(None);
        self.listening.try_set(false);
    }

    /// Abre la entrada de audio (la misma interfaz y canal que en «Escuchar instrumento»).
    fn start_input(self) {
        self.input_error.set(None);
        self.stop_input();
        let intento = self.arrancando.get_value() + 1;
        self.arrancando.set_value(intento);
        let on_frame = Closure::<dyn FnMut(JsValue)>::new(move |frame: JsValue| {
            if self.listening.try_get_untracked().is_none() {
                return; // la sección ya no existe
            }
            let samples = js::get(&frame, "samples").unchecked_into::<js_sys::Float32Array>().to_vec();
            let sr = js::get(&frame, "sampleRate").as_f64().unwrap_or(48000.0);
            let t = js::get(&frame, "timeMs").as_f64().unwrap_or(0.0);
            self.on_analysis(samples.into_iter().map(f64::from).collect(), sr, t);
        })
        .into_js_value();
        let on_error = js::cb1(move |m| {
            self.input_error.try_set(m.as_string());
            self.stop_input();
        });
        let frame_size = Closure::<dyn Fn(f64) -> f64>::new(|sr: f64| recommended_frame_size(sr) as f64).into_js_value();
        leptos::task::spawn_local(async move {
            let r = js::call_async(&js::get(&js::islas(), "afinador"), "start", &[on_frame, on_error, frame_size]).await;
            let vigente = self.arrancando.try_get_value() == Some(intento);
            match r {
                Ok(e) if vigente => {
                    self.entrada.set_value(Some(e));
                    self.listening.set(true);
                }
                Ok(e) => {
                    let _ = js::call(&e, "stop", &[]);
                }
                Err(m) if vigente => {
                    self.input_error.set(Some(m.as_string().unwrap_or_else(|| "No se pudo abrir la entrada de audio.".into())));
                    self.listening.set(false);
                }
                Err(_) => {}
            }
        });
    }

    fn start_metronome_at(self, p: f64) {
        self.pct_ref.set_value(p);
        self.pct.set(p);
        if let Some(song) = self.song_u().filter(|_| self.metronome.get_untracked()) {
            let o = js::obj(&[("bpm", self.bpm_at(p).into()), ("beatsPerBar", song.beats.into())]);
            player_call("startMetronome", vec![o]);
        }
    }

    fn start_chords(self) {
        let seq = self.sequence.get_untracked();
        if seq.is_empty() {
            return;
        }
        self.follower.set_value(None);
        self.tracker.set_value(ChordTracker::default());
        self.progress.set_value(Some(ProgressionPractice::new(seq)));
        self.round.set_value(0);
        self.chord_index.set(0);
        self.chord_status.set("silent");
        self.practice.set(Some("chords"));
        self.start_metronome_at(if self.trainer.get_untracked() { self.start_pct.get_untracked() } else { 100.0 });
        if !self.listening.get_untracked() {
            self.start_input();
        }
    }

    fn melody_steps(self) -> Vec<PracticeStep> {
        self.melody_notes
            .get_untracked()
            .iter()
            .enumerate()
            .map(|(index, n)| PracticeStep { index, start: n.start, measure: n.bar, label: (n.bar + 1).to_string(), midis: vec![n.midi as f64] })
            .collect()
    }

    fn start_melody(self) {
        self.progress.set_value(None);
        let kind = self.kind.get_untracked();
        self.follower.set_value(Some(ScoreFollower::new(self.melody_steps(), FollowOptions { instrument: Some(listen(&kind)), ..Default::default() })));
        self.melody_index.set(0);
        self.melody_status.set("waiting");
        self.practice.set(Some("melody"));
        self.start_metronome_at(if self.trainer.get_untracked() { self.start_pct.get_untracked() } else { 100.0 });
        if !self.listening.get_untracked() {
            self.start_input();
        }
    }

    fn stop_practice(self) {
        self.stop_input();
        let _ = js::call(&player(), "stopMetronome", &[]);
        self.progress.try_set_value(None);
        self.follower.try_set_value(None);
        self.practice.try_set(None);
        self.melody_index.try_set(-1);
    }

    /* ---------- Enviar a otras pestañas ---------- */

    fn to_progressions(self) {
        let Some(song) = self.song_u() else { return };
        let v = json!({ "title": format!("{} — {}", song.title, song.artist), "chords": self.sequence.get_untracked(), "pending": true });
        js::storage_set(SHARED_PROGRESSION_KEY, &v.to_string());
        self.ctx.ir("progressions");
    }

    fn to_tabs(self) {
        let Some(song) = self.song_u() else { return };
        let entry = self.entry.get_untracked();
        let semis = self.semis.get_untracked();
        let kind = self.kind.get_untracked();
        let open_id = self.open_id.get_untracked();
        let return_to = self.return_to.get_untracked();
        let mut events: Vec<TabEvent> =
            self.melody_notes.get_untracked().iter().map(|n| TabEvent { start: n.start, duration: n.duration, midis: vec![n.midi as f64], hint: None, exact: None }).collect();
        leptos::task::spawn_local(async move {
            if events.is_empty() {
                if let Some(meta) = entry.as_ref().filter(|e| e.origen == "score").and_then(|e| e.meta.clone()) {
                    match load_library_score(&meta).await {
                        Ok(score) => {
                            events = score_events(&score, 0)
                                .into_iter()
                                .map(|mut e| {
                                    e.midis = e.midis.iter().map(|m| m + semis as f64).collect();
                                    e
                                })
                                .collect();
                        }
                        Err(e) => web_sys::console::warn_1(&e.into()),
                    }
                }
            }
            if events.is_empty() {
                return;
            }
            let mut req = Map::new();
            req.insert("title".into(), json!(song.title));
            req.insert("events".into(), serde_json::to_value(&events).unwrap_or(Value::Null));
            req.insert("beats".into(), json!(song.beats));
            req.insert("tempo".into(), json!(song.tempo));
            req.insert("tuningId".into(), json!(tuning_id(&kind).unwrap_or("guitar")));
            req.insert("returnTo".into(), json!("explore"));
            if let Some(id) = open_id {
                req.insert("returnSongId".into(), json!(id));
            }
            if let Some(r) = return_to {
                req.insert("returnChain".into(), json!(r));
            }
            let mut v = Value::Object(req);
            enteros(&mut v);
            js::storage_set(TAB_REQUEST_KEY, &v.to_string());
            self.ctx.ir("tabs");
        });
    }

    /* ---------- Editor de canciones propias ---------- */

    fn edit_song(self, s: &Value) {
        let song: Option<SongbookEntry> = serde_json::from_value(s.clone()).ok();
        let num = |k: &str, d: f64| s.get(k).and_then(Value::as_f64).unwrap_or(d);
        self.draft.set(Some(Borrador {
            id: texto(s, "id"),
            title: texto(s, "title"),
            artist: texto(s, "artist"),
            key: texto(s, "key"),
            tempo: num("tempo", 0.0),
            beats: num("beats", 0.0),
            capo: num("capo", 0.0),
            strum: texto(s, "strum"),
            text: song.map(|x| sections_to_text(&x.sections)).unwrap_or_default(),
            tip: texto(s, "tip"),
        }));
    }

    fn import_listen(self) {
        let saved: Value = match serde_json::from_str(&js::storage_get(LISTEN_SESSION_KEY).unwrap_or_else(|| "{}".into())) {
            Ok(v) => v,
            Err(_) => {
                self.notice.set(Some("No se pudo leer la progresión de Escuchar.".into()));
                return;
            }
        };
        let lista = saved.get("chords").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut chords = vec![];
        for c in &lista {
            match c.get("chord").and_then(|c| serde_json::from_value::<Chord>(c.clone()).ok()) {
                Some(ch) => chords.push(chord_symbol(&ch)),
                None => {
                    self.notice.set(Some("No se pudo leer la progresión de Escuchar.".into()));
                    return;
                }
            }
        }
        if chords.is_empty() {
            self.notice.set(Some("No hay progresión guardada en «Escuchar instrumento».".into()));
            return;
        }
        self.draft.update(|d| {
            let mut n = d.clone().unwrap_or_else(Borrador::vacio);
            if n.title.is_empty() {
                n.title = "Mi progresión".into();
            }
            n.text = format!("Progresión: {}", chords.join(" | "));
            *d = Some(n);
        });
    }

    fn save_draft(self) {
        let Some(draft) = self.draft.get_untracked() else { return };
        let parsed = parse_sections_text(&draft.text);
        if draft.title.trim().is_empty() {
            self.notice.set(Some("Ponle un título.".into()));
            return;
        }
        if parsed.sections.is_empty() {
            self.notice.set(Some("Escribe al menos una sección con acordes.".into()));
            return;
        }
        if !parsed.invalid.is_empty() {
            self.notice.set(Some(format!("No entiendo estos acordes: {}", parsed.invalid.join(", "))));
            return;
        }
        let existing = self.user_songs.get_untracked().into_iter().find(|s| texto(s, "id") == draft.id && !draft.id.is_empty());
        let ex = |k: &str| existing.as_ref().and_then(|e| e.get(k)).filter(|v| !v.is_null()).cloned();
        let o_nan = |x: f64, d: f64| if x.is_nan() || x == 0.0 { d } else { x };
        let mut s = Map::new();
        let id = if draft.id.is_empty() { new_song_id() } else { draft.id.clone() };
        s.insert("id".into(), json!(id));
        s.insert("title".into(), json!(draft.title.trim()));
        s.insert("artist".into(), json!(if draft.artist.trim().is_empty() { "Yo" } else { draft.artist.trim() }));
        s.insert("genre".into(), ex("genre").unwrap_or(json!("Mis canciones")));
        s.insert("key".into(), json!(if parse_chord_symbol(&draft.key).is_some() { draft.key.as_str() } else { "C" }));
        s.insert("tempo".into(), json!(30.0_f64.max(260.0_f64.min(o_nan(draft.tempo, 90.0)))));
        s.insert("beats".into(), json!(2.0_f64.max(12.0_f64.min(o_nan(draft.beats, 4.0)))));
        s.insert("difficulty".into(), ex("difficulty").unwrap_or(json!(1)));
        if draft.capo != 0.0 && !draft.capo.is_nan() {
            s.insert("capo".into(), json!(draft.capo));
        }
        if !draft.strum.is_empty() {
            s.insert("strum".into(), json!(draft.strum));
        }
        s.insert("sections".into(), serde_json::to_value(&parsed.sections).unwrap_or(Value::Null));
        s.insert("goodFor".into(), ex("goodFor").unwrap_or(json!(["guitar", "ukulele", "piano", "bass", "charango", "violin"])));
        s.insert("publicDomain".into(), json!(false));
        if !draft.tip.is_empty() {
            s.insert("tip".into(), json!(draft.tip));
        }
        if let Some(a) = existing.as_ref().and_then(|e| e.get("analysis")).cloned() {
            s.insert("analysis".into(), a);
        }
        s.insert("origin".into(), ex("origin").unwrap_or(json!("user")));
        // Editar los acordes no borra la letra descargada.
        for k in ["sourceId", "sheet", "downloadedFrom"] {
            if let Some(v) = existing.as_ref().and_then(|e| e.get(k)).cloned() {
                s.insert(k.into(), v);
            }
        }
        s.insert("edited".into(), json!(true));
        s.insert("created".into(), ex("created").unwrap_or_else(|| json!(now_iso())));
        let mut v = Value::Object(s);
        enteros(&mut v);
        let title = draft.title.trim().to_string();
        upsert_user_song(v);
        self.draft.set(None);
        self.category.set("songs".into());
        self.open_id.set(Some(id));
        self.notice.set(Some(format!("Guardada «{title}».")));
    }

    fn export_mine(self) {
        let list = self.user_songs.get_untracked();
        descargar(&serde_json::to_string_pretty(&list).unwrap_or_default(), "application/json", "mi-cancionero-imelody.json");
    }

    fn import_mine(self, file: web_sys::File) {
        leptos::task::spawn_local(async move {
            let text = js::call_async(&file, "text", &[]).await.ok().and_then(|t| t.as_string()).unwrap_or_default();
            let list: Option<Vec<Value>> = serde_json::from_str::<Value>(&text).ok().and_then(|v| v.as_array().cloned());
            let Some(list) = list else {
                self.notice.set(Some("Ese archivo no es un cancionero de iMelody.".into()));
                return;
            };
            let valid: Vec<Value> = list
                .into_iter()
                .filter(|s| s.is_object() && s.get("title").is_some_and(|t| !matches!(t, Value::Null | Value::Bool(false)) && t.as_str() != Some("") && t.as_f64() != Some(0.0)) && s.get("sections").is_some_and(Value::is_array))
                .collect();
            let mut by_id: Vec<(String, Value)> = self.user_songs.get_untracked().into_iter().map(|s| (texto(&s, "id"), s)).collect();
            for s in &valid {
                let id = s.get("id").and_then(Value::as_str).filter(|x| !x.is_empty()).map(String::from).unwrap_or_else(new_song_id);
                let mut o = s.as_object().cloned().unwrap_or_default();
                o.insert("id".into(), json!(id));
                if o.get("origin").is_none_or(Value::is_null) {
                    o.insert("origin".into(), json!("user"));
                }
                match by_id.iter_mut().find(|x| x.0 == id) {
                    Some(x) => x.1 = Value::Object(o),
                    None => by_id.push((id, Value::Object(o))),
                }
            }
            save_user_songs(&by_id.into_iter().map(|x| x.1).collect::<Vec<_>>());
            self.notice.set(Some(format!("Importadas {} canciones.", valid.len())));
        });
    }

    fn toggle_known(self, c: &str) {
        self.known.update(|k| {
            if k.iter().any(|x| x == c) {
                k.retain(|x| x != c);
            } else {
                k.push(c.to_string());
            }
        });
    }

    fn export_sheet(self, ext: &'static str) {
        let Some(e) = self.entry.get_untracked() else { return };
        let dl = js::get(&desktop(), "downloads");
        let Some(raw) = e.crudo.clone().filter(|_| e.origen == "user") else { return };
        let Some(mut sheet) = raw.get("sheet").and_then(|s| serde_json::from_value::<ChordSheet>(s.clone()).ok()) else { return };
        if !existe(&dl) {
            return;
        }
        let title = texto(&raw, "title");
        let artist = texto(&raw, "artist");
        sheet.title = Some(title.clone());
        sheet.artist = Some(artist.clone());
        let semis = self.semis.get_untracked();
        let shift = move |x: &str| transpose_symbol(x, semis as f64);
        let shift_ref: Option<&dyn Fn(&str) -> String> = if semis != 0 { Some(&shift) } else { None };
        let text = if ext == "cho" { chord_sheet_to_chord_pro(&sheet, shift_ref) } else { chord_sheet_to_text(&sheet, shift_ref) };
        leptos::task::spawn_local(async move {
            match js::call_async(&dl, "saveText", &[format!("{title} - {artist}").into(), text.into(), ext.into()]).await {
                Ok(f) => {
                    if let Some(f) = f.as_string().filter(|f| !f.is_empty()) {
                        self.notice.set(Some(format!("Guardado en {f}")));
                    }
                }
                Err(e) => self.notice.set(Some(js::get(&e, "message").as_string().or_else(|| e.as_string()).unwrap_or_default())),
            }
        });
    }
}

/* ---------------- El panel ---------------- */

#[component]
pub fn Explorar(ctx: Ctx) -> impl IntoView {
    let kind0 = js::storage_get(KIND_KEY).filter(|k| INSTRUMENTOS.iter().any(|i| i.0 == k)).unwrap_or_else(|| "guitar".into());
    let category0 = js::storage_get(CATEGORY_KEY).filter(|c| CATEGORIES.iter().any(|x| x.0 == c)).unwrap_or_else(|| "songs".into());
    let known0: Vec<String> = js::storage_get(KNOWN_KEY)
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()))
        .unwrap_or_default();
    let song_tab0 = js::storage_get(SONG_TAB_KEY).filter(|v| ["chords", "lyrics", "parts", "melody"].contains(&v.as_str())).unwrap_or_else(|| "chords".into());

    let user_songs = RwSignal::new(load_user_songs());
    let scores = RwSignal::new(Vec::<Value>::new());
    let score_songs = RwSignal::new(Vec::<(String, Arc<SongbookEntry>, bool, String)>::new());
    let entries = Memo::new(move |_| {
        let mut v: Vec<Entrada> = user_songs.with(|u| u.iter().cloned().filter_map(entrada_propia).collect());
        v.extend(BOOK.iter().map(|s| Entrada { origen: "book", song: Some(s.clone()), crudo: None, meta: None, melodic: false, parts_text: String::new() }));
        score_songs.with(|ss| {
            scores.with(|sc| {
                for m in sc {
                    let id = texto(m, "id");
                    let hecho = ss.iter().find(|x| x.0 == id);
                    v.push(Entrada {
                        origen: "score",
                        song: hecho.map(|x| x.1.clone()),
                        crudo: None,
                        meta: Some(Arc::new(m.clone())),
                        melodic: hecho.is_some_and(|x| x.2),
                        parts_text: hecho.map(|x| x.3.clone()).unwrap_or_default(),
                    });
                }
            })
        });
        v
    });
    let query = RwSignal::new(String::new());
    let kind = RwSignal::new(kind0);
    let difficulty = RwSignal::new(0.0);
    let origin = RwSignal::new("all".to_string());
    let category = RwSignal::new(category0);
    let family = RwSignal::new("all".to_string());
    let only_known = RwSignal::new(false);
    let known = RwSignal::new(known0);
    let shown = Memo::new(move |_| {
        let q = query.get().trim().to_lowercase();
        let (origin, family, difficulty, only_known, kind, category) = (origin.get(), family.get(), difficulty.get(), only_known.get(), kind.get(), category.get());
        let known = known.get();
        let mut out: Vec<Entrada> = entries
            .get()
            .into_iter()
            .filter(|e| {
                let text = match (&e.meta, &e.song) {
                    (Some(m), _) => format!("{} partitura", texto(m, "title")),
                    (None, Some(s)) => format!("{} {} {}", s.title, s.artist, s.genre),
                    _ => String::new(),
                };
                if !q.is_empty() && !text.to_lowercase().contains(&q) {
                    return false;
                }
                // Buscando, se mira en todos los apartados; si no, solo en el elegido. Las progresiones de estudio
                // viven en Progresiones (se abren aquí solo para practicarlas escuchándote).
                let cat = e.category();
                if cat == "exercises" || (q.is_empty() && cat != category) {
                    return false;
                }
                match origin.as_str() {
                    "book" if e.origen != "book" => return false,
                    "mine" if !matches!(e.origen, "user" | "listen") => return false,
                    "video" if e.origen != "video" => return false,
                    "score" if e.origen != "score" => return false,
                    _ => {}
                }
                if family != "all" && (e.origen == "score" || e.song.as_ref().is_none_or(|s| family_of(&s.genre) != family)) {
                    return false;
                }
                match &e.song {
                    Some(s) => {
                        if difficulty != 0.0 && s.difficulty != difficulty {
                            return false;
                        }
                        if only_known && !song_chord_symbols(s).iter().all(|c| known.contains(c)) {
                            return false;
                        }
                    }
                    None if only_known => return false,
                    None => {}
                }
                true
            })
            .collect();
        let gf = good_for(&kind);
        let fit = |e: &Entrada| (e.origen != "score" && e.song.as_ref().is_some_and(|s| s.good_for.iter().any(|g| g == gf))) as i32;
        let mine = |e: &Entrada| e.mine() as i32;
        let dif = |e: &Entrada| e.song.as_ref().map(|s| s.difficulty).unwrap_or(2.0);
        out.sort_by(|a, b| (mine(b) - mine(a)).cmp(&0).then((fit(b) - fit(a)).cmp(&0)).then(dif(a).partial_cmp(&dif(b)).unwrap_or(std::cmp::Ordering::Equal)));
        out
    });
    let open_id = RwSignal::new(None::<String>);
    let entry = Memo::new(move |_| {
        let id = open_id.get()?;
        entries.with(|es| es.iter().find(|e| e.id() == id).cloned())
    });
    let song = Memo::new(move |_| entry.with(|e| e.as_ref().and_then(|e| e.song.clone())));
    let semis = RwSignal::new(0_i32);
    let key = Memo::new(move |_| song.with(|s| s.as_ref().map(|s| song_key(s, semis.get()))));
    let timeline = Memo::new(move |_| song.with(|s| s.as_ref().map(|s| song_timeline(s)).unwrap_or_default()));
    let distinct = Memo::new(move |_| {
        let (Some(s), Some(k)) = (song.get(), key.get()) else { return vec![] };
        song_chord_symbols(&s).iter().filter_map(|x| transposed(x, semis.get(), &k)).collect::<Vec<_>>()
    });
    let sequence = Memo::new(move |_| {
        let (Some(_), Some(k)) = (song.get(), key.get()) else { return vec![] };
        let mut out: Vec<Chord> = vec![];
        timeline.with(|tl| {
            for bar in tl {
                for c in &bar.chords {
                    if let Some(ch) = transposed(&c.symbol, semis.get(), &k) {
                        if out.last().is_none_or(|l| chord_symbol(l) != chord_symbol(&ch)) {
                            out.push(ch);
                        }
                    }
                }
            }
        });
        out
    });
    let melody_notes = Memo::new(move |_| {
        let Some(s) = song.get() else { return vec![] };
        let d = semis.get();
        song_melody(&s)
            .unwrap_or_default()
            .into_iter()
            .map(|mut n| {
                n.midi += d;
                n
            })
            .collect::<Vec<_>>()
    });
    let tuning = Memo::new(move |_| tuning_id(&kind.get()).map(tuning_by_id));
    let video_id = Memo::new(move |_| entry.with(|e| e.as_ref().and_then(Entrada::source_id)));

    let s = S {
        ctx,
        return_to: RwSignal::new(None),
        confirm_delete: RwSignal::new(None),
        query,
        kind,
        difficulty,
        origin,
        category,
        family,
        only_known,
        known,
        user_songs,
        scores,
        scores_loaded: RwSignal::new(false),
        score_songs,
        open_id,
        loading_score: RwSignal::new(None),
        semis,
        playing_bar: RwSignal::new(-1),
        draft: RwSignal::new(None),
        notice: RwSignal::new(None),
        list_scroll: StoredValue::new(0.0),
        entries,
        shown,
        entry,
        song,
        key,
        timeline,
        distinct,
        sequence,
        melody_notes,
        tuning,
        video_id,
        video: CancionVideo::nueva(),
        lyrics_wanted: RwSignal::new(false),
        song_tab: RwSignal::new(song_tab0),
        trainer: RwSignal::new(false),
        start_pct: RwSignal::new(70.0),
        step_pct: RwSignal::new(5.0),
        pct: RwSignal::new(100.0),
        metronome: RwSignal::new(false),
        play_clock: StoredValue::new(None),
        play_timer: StoredValue::new(None),
        practice: RwSignal::new(None),
        chord_index: RwSignal::new(0),
        chord_status: RwSignal::new("silent"),
        holding: RwSignal::new(0.0),
        melody_index: RwSignal::new(-1),
        melody_status: RwSignal::new("waiting"),
        tracker: StoredValue::new_local(ChordTracker::default()),
        progress: StoredValue::new_local(None),
        follower: StoredValue::new_local(None),
        round: StoredValue::new(0),
        pct_ref: StoredValue::new(100.0),
        listening: RwSignal::new(false),
        input_error: RwSignal::new(None),
        entrada: StoredValue::new_local(None),
        arrancando: StoredValue::new(0),
    };

    /* ---------- Efectos ---------- */
    Effect::new(move |_| js::storage_set(CATEGORY_KEY, &category.get()));
    Effect::new(move |_| js::storage_set(KIND_KEY, &kind.get()));
    Effect::new(move |_| js::storage_set(KNOWN_KEY, &serde_json::to_string(&known.get()).unwrap_or_else(|_| "[]".into())));

    escuchar(js::window().into(), USER_SONGS_EVENT, move |_| user_songs.set(load_user_songs()));
    {
        let lib = js::get(&desktop(), "scores");
        if existe(&lib) {
            leptos::task::spawn_local(async move {
                if let Ok(v) = js::call_async(&lib, "list", &[]).await {
                    if let Value::Array(a) = js::to_js_value(&v) {
                        s.scores.try_set(a.into_iter().filter(|m| texto(m, "status") == "ready").collect());
                    }
                }
                s.scores_loaded.try_set(true);
            });
        } else {
            s.scores_loaded.set(true);
        }
    }

    // Una canción pedida desde otra pestaña (la de un vídeo, Progresiones, Tablaturas): se abre directamente.
    Effect::new(move |_| {
        let req = ctx.explore_req.get();
        let loaded = s.scores_loaded.get();
        if req.is_null() {
            return;
        }
        let id = texto(&req, "id");
        let e = entries.with_untracked(|es| es.iter().find(|x| x.id() == id).cloned());
        // Una obra de la biblioteca aparece cuando llega la lista de partituras: hay que esperarla.
        if e.is_none() && !loaded {
            return;
        }
        match e {
            Some(e) => {
                s.category.set(e.category().to_string());
                s.return_to.set(req.get("returnTo").and_then(Value::as_str).map(String::from));
                s.open(e);
            }
            None => s.notice.set(Some("Esa canción ya no está en Explorar (¿la borraste?). Vuelve a abrir el vídeo para crearla de nuevo.".into())),
        }
        ctx.explore_req.set(Value::Null);
    });

    // Esc vuelve a la lista (si no estás escribiendo).
    if let Some(doc) = js::window().document() {
        escuchar(doc.into(), "keydown", move |ev| {
            let Some(ev) = ev.dyn_ref::<web_sys::KeyboardEvent>() else { return };
            let escribiendo = ev.target().and_then(|t| t.dyn_into::<web_sys::Element>().ok()).is_some_and(|t| matches!(t.tag_name().as_str(), "INPUT" | "TEXTAREA" | "SELECT"));
            if ev.key() != "Escape" || escribiendo {
                return;
            }
            if s.draft.get_untracked().is_some() {
                s.cancel_draft();
            } else if s.open_id.get_untracked().is_some() {
                s.back();
            }
        });
    }
    // Si se vuelve atrás o se cambia de pestaña, deja de sonar.
    escuchar(js::window().into(), "imelody:stop-playback", move |_| s.stop_play());

    // Otra canción: se para todo y vuelve a su tono.
    Effect::new(move |_| {
        open_id.track();
        s.stop_practice();
        s.stop_play();
        s.semis.set(0);
    });
    Effect::new(move |_| {
        kind.track();
        semis.track();
        s.stop_practice();
    });
    on_cleanup(move || {
        s.clear_timer();
        s.arrancando.try_set_value(u32::MAX);
        s.stop_input();
    });
    // La canción del vídeo (y su letra, solo al mirarla).
    Effect::new(move |_| s.video.poner(video_id.get(), s.lyrics_wanted.get()));

    /* ---------- Vista ---------- */
    let list_mode = Memo::new(move |_| open_id.get().is_none() && s.draft.with(Option::is_none));
    let draft_open = Memo::new(move |_| s.draft.with(Option::is_some));
    let loading_view = Memo::new(move |_| open_id.with(Option::is_some) && song.with(Option::is_none));
    // La canción abierta (se rehace solo al cambiar de canción o al cerrar el editor).
    let song_view = Memo::new(move |_| if song.with(Option::is_some) && key.with(Option::is_some) && !draft_open.get() { open_id.get() } else { None });

    view! {
        <div class="panel explore-panel">
            <h2>"Explorar canciones"</h2>
            {move || open_id.with(Option::is_none).then(|| view! {
                <p class="hint">
                    "Canciones y progresiones para tocar con tu instrumento, las tuyas, las que analizas en «Vídeos» (entran solas) y las partituras de tu biblioteca. De las canciones con derechos de autor solo se incluye la progresión de acordes; las de dominio público traen también la melodía."
                </p>
            })}
            <div class="row prog-instruments">
                <span class="muted" style="font-size: 13px;">"Tocar con:"</span>
                {INSTRUMENTOS.iter().map(|(k, l)| {
                    let k = *k;
                    view! { <button class=move || format!("btn small {}", if kind.get() == k { "" } else { "ghost" }) on:click=move |_| kind.set(k.to_string())>{*l}</button> }
                }).collect_view()}
            </div>
            {move || list_mode.get().then(|| lista(s))}
            {move || draft_open.get().then(|| editor(s))}
            {move || s.notice.get().map(|n| view! { <p class="muted" style="font-size: 13px;" on:click=move |_| s.notice.set(None)>{n}</p> })}
            {move || loading_view.get().then(|| view! {
                <div class="explore-nav">
                    <button class="btn ghost small" on:click=move |_| s.back()>"← Volver a canciones"</button>
                    <span class="muted">{move || s.loading_score.get().map(|t| format!("Abriendo «{t}»…")).unwrap_or_else(|| "Cargando…".into())}</span>
                </div>
            })}
            {move || song_view.get().map(|_| cancion(s))}
        </div>
    }
}

/* ---------------- La lista ---------------- */

fn lista(s: S) -> impl IntoView {
    let S { category, origin, family, query, difficulty, only_known, known, entries, shown, .. } = s;
    let all_chords = Memo::new(move |_| {
        let mut v: Vec<String> = vec![];
        for x in BOOK.iter().map(|b| song_chord_symbols(b)).chain(s.user_songs.with(|u| u.iter().filter_map(|x| serde_json::from_value::<SongbookEntry>(x.clone()).ok()).map(|x| song_chord_symbols(&x)).collect::<Vec<_>>())) {
            for c in x {
                if !v.contains(&c) {
                    v.push(c);
                }
            }
        }
        v.sort_by(|a, b| locale_cmp(a, b));
        v
    });
    let familias = move || {
        let es = entries.get();
        let de = |f: &str| es.iter().any(|e| e.origen != "score" && e.category() == "songs" && e.song.as_ref().is_some_and(|x| family_of(&x.genre) == f));
        let mut v: Vec<(&'static str, &'static str)> = FAMILIES.iter().filter(|f| de(f.0)).map(|f| (f.0, f.1)).collect();
        if de("other") {
            v.push(("other", "Otros"));
        }
        v
    };
    let tarjetas = move || {
        let q = query.get();
        let cat = category.get();
        let abierta = s.open_id.get();
        shown
            .get()
            .into_iter()
            .map(|e| {
                let id = e.id();
                let titulo = e.title();
                let ec = e.category();
                let cls = format!("explore-card origin-{} {}", e.origen, if abierta.as_deref() == Some(id.as_str()) { "active" } else { "" });
                let autor = if e.origen == "video" {
                    "De tus vídeos".to_string()
                } else if let Some(x) = &e.song {
                    format!("{}{}", x.artist, x.year.map(|y| format!(" · {y}")).unwrap_or_default())
                } else {
                    "Partitura de tu biblioteca".into()
                };
                let sg = e.song.clone();
                let etiquetas = view! {
                    {(!q.trim().is_empty() && ec != cat).then(|| view! { <em class="tag-origin">{category_label(ec)}</em> })}
                    {(!origin_label(e.origen).is_empty() && e.origen != "video").then(|| view! { <em class="tag-origin">{origin_label(e.origen)}</em> })}
                    {(e.origen == "score" && e.melodic).then(|| view! { <em class="tag-melody">"♪ solo melodía"</em> })}
                    {sg.as_ref().map(|x| view! { <em>{DIFF.get(x.difficulty as usize).copied().unwrap_or("")}</em> })}
                    {sg.as_ref().filter(|_| e.origen != "video").map(|x| view! { <em>{x.genre.clone()}</em> })}
                    {sg.as_ref().filter(|x| x.melody.as_deref().is_some_and(|m| !m.is_empty())).map(|_| view! { <em class="tag-melody">"♪ melodía"</em> })}
                    {sg.as_ref().and_then(|x| x.capo).filter(|c| *c != 0.0 && !c.is_nan()).map(|c| view! { <em>{format!("cejilla {c}")}</em> })}
                };
                let acordes = sg.as_ref().filter(|_| ec != "works").map(|x| {
                    let cs = song_chord_symbols(x);
                    let t = format!("{}{}", cs.iter().take(10).cloned().collect::<Vec<_>>().join(" · "), if cs.len() > 10 { "…" } else { "" });
                    view! { <span class="explore-chords">{t}</span> }
                });
                let obra = (ec == "works").then(|| {
                    let t = if e.origen == "score" {
                        "Partitura de tu biblioteca · se toca nota a nota"
                    } else if sg.as_ref().is_some_and(|x| x.melody.as_deref().is_some_and(|m| !m.is_empty())) {
                        "Melodía escrita + armonía para acompañar"
                    } else {
                        ""
                    };
                    view! { <span class="explore-chords">{t}</span> }
                });
                let e2 = e.clone();
                view! {
                    <button class=cls on:click=move |_| s.go_to(e2.clone())>
                        <strong>{titulo}</strong>
                        <span class=if e.origen == "video" { "explore-from-video" } else { "muted" }>{autor}</span>
                        <span class="explore-tags">{etiquetas}</span>
                        {acordes}
                        {obra}
                    </button>
                }
            })
            .collect_view()
    };
    view! {
        <div class="explore-categories" role="tablist">
            {CATEGORIES.iter().map(|(id, label, _)| {
                let id = *id;
                let count = move || entries.with(|es| es.iter().filter(|e| e.category() == id).count());
                view! {
                    <button role="tab" aria-selected=move || (category.get() == id).to_string() class=move || format!("explore-category {}", if category.get() == id { "active" } else { "" })
                        on:click=move |_| { category.set(id.into()); origin.set("all".into()); family.set("all".into()); }>
                        {*label}" "<small>{count}</small>
                    </button>
                }
            }).collect_view()}
        </div>
        <p class="muted" style="font-size: 13px; margin: 6px 0px 0px;">{move || CATEGORIES.iter().find(|c| c.0 == category.get()).map(|c| c.2).unwrap_or("")}</p>
        <div class="row" style="margin-top: 8px;">
            <input type="text" placeholder="Buscar en todo: canción, obra, artista o estilo…" prop:value=move || query.get() on:input=move |e| query.set(event_target_value(&e)) style="flex: 1 1 220px;" />
            {move || (category.get() == "songs").then(|| view! {
                <select prop:value=move || origin.get() on:change=move |e| origin.set(event_target_value(&e)) aria-label="Origen">
                    <option value="all">"Todas"</option>
                    <option value="book">"Del cancionero"</option>
                    <option value="mine">"Escritas por mí"</option>
                    <option value="video">"De mis vídeos"</option>
                </select>
            })}
            {move || (category.get() == "songs").then(|| view! {
                <select prop:value=move || family.get() on:change=move |e| family.set(event_target_value(&e)) aria-label="Estilo">
                    <option value="all">"Todos los estilos"</option>
                    {move || familias().into_iter().map(|(id, l)| view! { <option value=id prop:selected=move || family.get_untracked() == id>{l}</option> }).collect_view()}
                </select>
            })}
            {move || (category.get() == "works").then(|| view! {
                <select prop:value=move || origin.get() on:change=move |e| origin.set(event_target_value(&e)) aria-label="Origen">
                    <option value="all">"Todas"</option>
                    <option value="score">"Mis partituras"</option>
                    <option value="book">"Clásicas del cancionero"</option>
                </select>
            })}
            <select prop:value=move || difficulty.get().to_string() on:change=move |e| difficulty.set(numero(&event_target_value(&e))) aria-label="Dificultad">
                <option value="0">"Todas las dificultades"</option>
                <option value="1">"Fácil"</option>
                <option value="2">"Intermedia"</option>
                <option value="3">"Avanzada"</option>
            </select>
            <label class="muted" style="font-size: 13px; display: inline-flex; gap: 6px; align-items: center;">
                <input type="checkbox" prop:checked=move || only_known.get() on:change=move |e| only_known.set(event_target_checked(&e)) />
                "Solo con los acordes que sé"
            </label>
        </div>
        <div class="row" style="margin-top: 8px;">
            <button class="btn small" on:click=move |_| { s.list_scroll.set_value(main_scroll_top()); s.draft.set(Some(Borrador::vacio())); scroll_main(0.0); }>"＋ Nueva canción"</button>
            <button class="btn ghost small" on:click=move |_| s.export_mine() disabled=move || s.user_songs.with(Vec::is_empty)>"Exportar mis canciones"</button>
            <label class="btn ghost small" style="cursor: pointer;">
                "Importar"
                <input type="file" accept=".json,application/json" style="display: none;" on:change=move |e| {
                    let Some(inp) = e.target().and_then(|t| t.dyn_into::<web_sys::HtmlInputElement>().ok()) else { return };
                    if let Some(f) = inp.files().and_then(|l| l.item(0)) {
                        s.import_mine(f);
                    }
                    inp.set_value("");
                } />
            </label>
            <span class="muted" style="font-size: 12px;">{move || format!("{} del cancionero · {} tuyas · {} partituras", BOOK.len(), s.user_songs.with(Vec::len), s.scores.with(Vec::len))}</span>
        </div>
        {move || only_known.get().then(|| view! {
            <div class="chips" style="margin-top: 6px;">
                <span class="muted" style="font-size: 12px; align-self: center;">"Marca los que sabes:"</span>
                {move || all_chords.get().into_iter().map(|c| {
                    let c2 = c.clone();
                    let c3 = c.clone();
                    view! { <button class=move || format!("chip {}", if known.with(|k| k.contains(&c2)) { "chip-on" } else { "" }) on:click=move |_| s.toggle_known(&c3)>{c}</button> }
                }).collect_view()}
            </div>
        })}
        <div class="explore-grid">
            {tarjetas}
            {move || shown.with(Vec::is_empty).then(|| view! {
                <p class="muted">
                    "Nada cumple el filtro. "
                    <button class="btn ghost small" on:click=move |_| { query.set(String::new()); origin.set("all".into()); family.set("all".into()); difficulty.set(0.0); only_known.set(false); }>"Quitar los filtros"</button>
                </p>
            })}
        </div>
    }
}

/* ---------------- El editor ---------------- */

fn editor(s: S) -> impl IntoView {
    let d = s.draft;
    let campo = move |f: fn(&Borrador) -> String| move || d.with(|x| x.as_ref().map(f).unwrap_or_default());
    let poner = move |f: fn(&mut Borrador, String)| move |e: web_sys::Event| d.update(|x| if let Some(x) = x.as_mut() { f(x, event_target_value(&e)) });
    let invalid = Memo::new(move |_| d.with(|x| x.as_ref().map(|x| parse_sections_text(&x.text).invalid).unwrap_or_default()));
    view! {
        <div class="card explore-editor" style="margin-top: 12px;">
            <div class="row">
                <button class="btn ghost small" on:click=move |_| s.cancel_draft()>"← Volver"</button>
                <h3 style="margin: 0px;">{move || if d.with(|x| x.as_ref().is_some_and(|x| !x.id.is_empty())) { "Editar canción" } else { "Nueva canción" }}</h3>
                <div class="spacer"></div>
                <button class="btn ghost small" on:click=move |_| s.import_listen()>"Usar mi progresión de «Escuchar»"</button>
            </div>
            <div class="row" style="margin-top: 8px;">
                <input type="text" placeholder="Título" prop:value=campo(|x| x.title.clone()) on:input=poner(|x, v| x.title = v) style="flex: 2 1 200px;" />
                <input type="text" placeholder="Artista" prop:value=campo(|x| x.artist.clone()) on:input=poner(|x, v| x.artist = v) style="flex: 1 1 140px;" />
                <label class="muted" style="font-size: 13px;">"Tono "<input type="text" prop:value=campo(|x| x.key.clone()) on:input=poner(|x, v| x.key = v) style="width: 56px;" /></label>
                <label class="muted" style="font-size: 13px;">"BPM "<input type="number" prop:value=campo(|x| x.tempo.to_string()) on:input=poner(|x, v| x.tempo = numero(&v)) style="width: 64px;" /></label>
                <label class="muted" style="font-size: 13px;">"Pulsos "<input type="number" prop:value=campo(|x| x.beats.to_string()) on:input=poner(|x, v| x.beats = numero(&v)) style="width: 52px;" /></label>
                <label class="muted" style="font-size: 13px;">"Cejilla "<input type="number" min="0" max="9" prop:value=campo(|x| x.capo.to_string()) on:input=poner(|x, v| x.capo = numero(&v)) style="width: 52px;" /></label>
            </div>
            <textarea rows="5" prop:value=campo(|x| x.text.clone()) on:input=poner(|x, v| x.text = v) style="width: 100%; margin-top: 8px; font-family: monospace;" aria-label="Secciones"></textarea>
            <p class="muted" style="font-size: 12px; margin: 4px 0px;">
                "Una sección por línea: "<code>"Estrofa: C G | Am F x2"</code>". Cada "<code>"|"</code>" separa compases; dos acordes en un compás se reparten el tiempo."
                {move || { let i = invalid.get(); (!i.is_empty()).then(|| view! { <span style="color: var(--warn);">{format!(" No entiendo: {}", i.join(", "))}</span> }) }}
            </p>
            <div class="row">
                <input type="text" placeholder="Rasgueo (A = abajo, R = arriba)" prop:value=campo(|x| x.strum.clone()) on:input=poner(|x, v| x.strum = v) style="flex: 1 1 200px;" />
                <input type="text" placeholder="Notas o consejo" prop:value=campo(|x| x.tip.clone()) on:input=poner(|x, v| x.tip = v) style="flex: 2 1 240px;" />
                <button class="btn" on:click=move |_| s.save_draft()>"Guardar"</button>
                <button class="btn ghost" on:click=move |_| s.cancel_draft()>"Cancelar"</button>
            </div>
        </div>
    }
}

/* ---------------- La canción abierta ---------------- */

fn cancion(s: S) -> impl IntoView {
    let S { song, key, entry, semis, kind, video, playing_bar, practice, trainer, start_pct, step_pct, pct, metronome, .. } = s;
    let Some(sg) = song.get_untracked() else { return ().into_any() };
    let Some(en) = entry.get_untracked() else { return ().into_any() };
    let vs_ready = Memo::new(move |_| video.estado.with(|e| e.status == "ready"));
    let has_video = Memo::new(move |_| s.video_id.with(Option::is_some));
    let is_mine = en.mine();
    let is_work = en.category() == "works";
    let melodic_score = en.origen == "score" && en.melodic;
    let sheet: Option<ChordSheet> = en.crudo.as_ref().filter(|_| en.origen == "user").and_then(|c| c.get("sheet")).and_then(|x| serde_json::from_value(x.clone()).ok());
    let downloaded_from = en.crudo.as_ref().map(|c| texto(c, "downloadedFrom")).unwrap_or_default();
    let meta_id = en.meta.as_ref().map(|m| texto(m, "id"));
    let song_id = sg.id.clone();
    let title = sg.title.clone();
    let artist = sg.artist.clone();
    let has_sheet = sheet.is_some();

    let position = Memo::new(move |_| {
        let id = s.open_id.get();
        s.shown.with(|sh| sh.iter().position(|e| Some(e.id()) == id).map(|p| p as i64).unwrap_or(-1))
    });
    let neighbour = move |d: i64| {
        let p = position.get();
        if p < 0 {
            return None;
        }
        s.shown.with(|sh| sh.get((p + d) as usize).cloned().filter(|_| p + d >= 0))
    };
    let sonando = Memo::new(move |_| playing_bar.get() >= 0);
    let video_sigue = Memo::new(move |_| video.estado.with(|e| e.playing) && playing_bar.get() < 0);

    // Las pestañas de la canción.
    let song_tabs = Memo::new(move |_| {
        let v = has_video.get();
        let mut t: Vec<(&'static str, &'static str, &'static str)> = vec![];
        if !melodic_score {
            t.push(("chords", "Acordes", "diagramas y partes"));
        }
        if !is_work && en.origen != "score" {
            t.push(("lyrics", "Letra y acordes", if v { "sincronizada" } else if has_sheet { "descargada" } else { "desde tus vídeos" }));
        }
        t.push(("parts", "Partituras y tablaturas", if v { "cada instrumento" } else { "bajo, guitarra, piano…" }));
        if s.melody_notes.with(|m| !m.is_empty()) {
            t.push(("melody", "Melodía", "nota a nota"));
        }
        t
    });
    let shown_tab = Memo::new(move |_| {
        let t = s.song_tab.get();
        song_tabs.with(|ts| if ts.iter().any(|x| x.0 == t) { ts.iter().find(|x| x.0 == t).unwrap().0 } else { ts[0].0 })
    });
    Effect::new(move |_| {
        if shown_tab.get() == "lyrics" && !s.lyrics_wanted.get_untracked() {
            s.lyrics_wanted.set(true);
        }
    });

    let reloj: Reloj = Arc::new(move || s.get_beat());
    let reloj_video: Reloj = Arc::new(move || video.get_beat());
    let acorde: AcordeDe = Arc::new(move |x: &str| s.chord_of(x));
    let cuerpo = NodeRef::<html::Div>::new();

    let nav = {
        let title = title.clone();
        view! {
            <div class="explore-nav">
                {move || match s.return_to.get() {
                    Some(r) => {
                        let r2 = r.clone();
                        view! {
                            <button class="btn small" on:click=move |_| { s.return_to.set(None); s.back(); s.ctx.ir(&r2); }>{if r == "progressions" { "← Volver a Progresiones" } else { "← Volver al vídeo" }}</button>
                            <button class="btn ghost small" on:click=move |_| { s.return_to.set(None); s.back(); }>"Lista de canciones"</button>
                        }.into_any()
                    }
                    None => view! { <button class="btn small" on:click=move |_| s.back()>"← Volver a canciones"</button> }.into_any(),
                }}
                <span class="explore-nav-title">{title}</span>
                <div class="spacer"></div>
                <span class="muted" style="font-size: 12px;">{move || format!("{} de {}", position.get() + 1, s.shown.with(Vec::len))}</span>
                <button class="btn ghost small" disabled=move || neighbour(-1).is_none() on:click=move |_| { if let Some(n) = neighbour(-1) { s.go_to(n) } }>"‹ Anterior"</button>
                <button class="btn ghost small" disabled=move || neighbour(1).is_none() on:click=move |_| { if let Some(n) = neighbour(1) { s.go_to(n) } }>"Siguiente ›"</button>
            </div>
        }
    };

    let cabecera = {
        let raw = en.crudo.clone();
        let sid = song_id.clone();
        let t2 = title.clone();
        let meta_id = meta_id.clone();
        view! {
            <div class="row">
                <h3 style="margin: 0px;">{title.clone()}</h3>
                <span class="muted">{artist.clone()}</span>
                <div class="spacer"></div>
                {is_mine.then(|| {
                    let raw = raw.clone();
                    let sid = sid.clone();
                    let t2 = t2.clone();
                    view! {
                        <button class="btn ghost small" on:click=move |_| { if let Some(r) = &raw { s.edit_song(r) } }>"Editar"</button>
                        {move || if s.confirm_delete.get().as_deref() == Some(sid.as_str()) {
                            let sid = sid.clone();
                            let t2 = t2.clone();
                            view! {
                                <button class="btn small" on:click=move |_| { remove_user_song(&sid); s.confirm_delete.set(None); s.back(); s.notice.set(Some(format!("Borrada «{t2}»."))); }>"Sí, borrar"</button>
                                <button class="btn ghost small" on:click=move |_| s.confirm_delete.set(None)>"No"</button>
                            }.into_any()
                        } else {
                            let sid = sid.clone();
                            view! { <button class="btn ghost small" on:click=move |_| s.confirm_delete.set(Some(sid.clone()))>"Borrar"</button> }.into_any()
                        }}
                    }
                })}
                {(en.origen == "score" && !melodic_score).then(|| {
                    let id = meta_id.clone().unwrap_or_default();
                    view! { <button class="btn small" on:click=move |_| abrir_partitura(s, &id, false)>"Practicar con la partitura"</button> }
                })}
                <span class="muted" style="font-size: 13px;">
                    "Tono: "<strong>{move || key.get().map(|k| format!("{}{}", note_to_string(&k.tonic), if k.mode == Mode::Minor { "m" } else { "" })).unwrap_or_default()}</strong>
                </span>
                <button class="btn ghost small" on:click=move |_| semis.update(|x| *x -= 1) aria-label="Bajar un semitono">"−"</button>
                <button class="btn ghost small" on:click=move |_| semis.update(|x| *x += 1) aria-label="Subir un semitono">"＋"</button>
                {move || (semis.get() != 0).then(|| view! { <button class="btn ghost small" on:click=move |_| semis.set(0)>"Original"</button> })}
            </div>
        }
    };

    let sg2 = sg.clone();
    let datos_linea = move || {
        let capo = sg2.capo.filter(|c| *c != 0.0 && !c.is_nan() && kind.get() == "guitar").map(|c| format!(" · cejilla en el traste {c}")).unwrap_or_default();
        let strum = sg2.strum.as_ref().filter(|x| !x.is_empty()).map(|x| format!(" · rasgueo: {x}")).unwrap_or_default();
        format!("{}/4 · {} BPM{capo}{strum}", sg2.beats, sg2.tempo)
    };

    let obra_melodica = (melodic_score).then(|| {
        let id = meta_id.clone().unwrap_or_default();
        let parts = en.parts_text.clone();
        view! {
            <div class="explore-work-box">
                <strong>"Obra melódica: se toca nota a nota"</strong>
                <p class="muted" style="margin: 4px 0px 8px; font-size: 13px;">
                    {if parts.is_empty() { String::new() } else { format!("Escrita para {parts}. ") }}
                    "No lleva acordes: es una línea melódica, así que aquí no se inventan acordes. Practícala leyendo la partitura (la app te escucha y espera a que aciertes cada nota) o con su tablatura."
                </p>
                <div class="row">
                    <button class="btn" on:click=move |_| abrir_partitura(s, &id, false)>"Practicar con la partitura"</button>
                    {move || s.tuning.get().map(|_| view! {
                        <button class="btn ghost" on:click=move |_| s.to_tabs()>{move || format!("Ver como tablatura ({})", INSTRUMENTOS.iter().find(|i| i.0 == kind.get()).map(|i| i.1).unwrap_or(""))}</button>
                    })}
                </div>
            </div>
        }
    });

    let herramientas = (!melodic_score).then(|| {
        let en_score = en.origen == "score";
        let strum = sg.strum.clone();
        let beats = sg.beats;
        let reloj = reloj.clone();
        let reloj_video = reloj_video.clone();
        let acorde = acorde.clone();
        let acorde2 = acorde.clone();
        view! {
            // Escuchar: la canción original (si viene de un vídeo) o el acompañamiento con sus acordes.
            <div class="explore-toolbar">
                {move || (has_video.get() && vs_ready.get()).then(|| view! {
                    <div class="explore-original">
                        <button class="video-play-btn" on:click=move |_| s.toggle_original() disabled=move || !video.estado.with(|e| e.audio_ready)
                            aria-label=move || if video.estado.with(|e| e.playing) { "Pausa" } else { "Reproducir la canción original" }
                            title=move || if video.estado.with(|e| e.playing) { "Pausa" } else { "La grabación original, con los acordes, la letra y las partituras siguiéndola" }
                            inner_html=move || if video.estado.with(|e| e.playing) {
                                r#"<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z"></path></svg>"#
                            } else {
                                r#"<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"></path></svg>"#
                            }>
                        </button>
                        <span class="explore-original-label">{move || if video.estado.with(|e| e.audio_ready) { "Canción original" } else { "Cargando la canción…" }}</span>
                        <span class="video-time">{move || fmt_time(video.estado.with(|e| e.position))}</span>
                        <input class="video-seek" type="range" min="0" max=move || { let d = video.estado.with(|e| e.duration); if d == 0.0 || d.is_nan() { "1".to_string() } else { d.to_string() } } step="0.1"
                            prop:value=move || video.estado.with(|e| e.position).to_string() on:input=move |e| video.seek(numero(&event_target_value(&e))) aria-label="Posición en la canción original" />
                        <span class="video-time muted">{move || fmt_time(video.estado.with(|e| e.duration))}</span>
                    </div>
                })}
                <div class="row" style=move || format!("margin-top: {}px;", if has_video.get() && vs_ready.get() { 8 } else { 0 })>
                    {move || if sonando.get() {
                        view! { <button class="btn" on:click=move |_| s.stop_play()>"■ Parar"</button> }.into_any()
                    } else {
                        let con_video = has_video.get() && vs_ready.get();
                        view! {
                            <button class=format!("btn {}", if con_video { "ghost" } else { "" }) on:click=move |_| s.play_along(if trainer.get_untracked() { start_pct.get_untracked() } else { 100.0 }) title="Los acordes sintetizados a tempo, con el rasgueo de la canción">
                                {format!("▶ {}", if con_video { "Solo los acordes" } else { "Acompañamiento a tempo" })}
                            </button>
                        }.into_any()
                    }}
                    {move || if practice.get() == Some("chords") {
                        view! { <button class="btn ghost" on:click=move |_| s.stop_practice()>"■ Parar práctica"</button> }.into_any()
                    } else {
                        view! { <button class="btn ghost" on:click=move |_| s.start_chords()>"Practicar los acordes escuchándome"</button> }.into_any()
                    }}
                    <button class="btn ghost" on:click=move |_| s.to_progressions()>"Mandar a Progresiones"</button>
                    {move || ((s.melody_notes.with(|m| !m.is_empty()) || en_score) && s.tuning.with(Option::is_some)).then(|| view! {
                        <button class="btn ghost" on:click=move |_| s.to_tabs()>"Abrir en Tablaturas"</button>
                    })}
                </div>
                <details class="explore-trainer-box">
                    <summary>
                        "Entrenador de velocidad"
                        {move || if trainer.get() { format!(" · empieza al {} %", start_pct.get()) } else { String::new() }}
                        {move || if sonando.get() || practice.get().is_some() { format!(" · ahora {} % ({} BPM)", pct.get(), s.bpm_at_tracked(pct.get())) } else { String::new() }}
                    </summary>
                    <div class="row" style="margin-top: 8px;">
                        <label style="display: inline-flex; gap: 6px; align-items: center;">
                            <input type="checkbox" prop:checked=move || trainer.get() on:change=move |e| trainer.set(event_target_checked(&e)) />
                            <strong>"Activado"</strong>
                        </label>
                        <label class="muted" style="font-size: 13px;">
                            "Empezar al "
                            <select prop:value=move || start_pct.get().to_string() on:change=move |e| start_pct.set(numero(&event_target_value(&e))) disabled=move || !trainer.get() aria-label="Tempo inicial">
                                {[50.0, 60.0, 70.0, 80.0, 90.0].into_iter().map(|p| view! { <option value=p.to_string()>{move || format!("{p} % ({} BPM)", s.bpm_at_tracked(p))}</option> }).collect_view()}
                            </select>
                        </label>
                        <label class="muted" style="font-size: 13px;">
                            "y subir "
                            <select prop:value=move || step_pct.get().to_string() on:change=move |e| step_pct.set(numero(&event_target_value(&e))) disabled=move || !trainer.get() aria-label="Subida por vuelta">
                                {[2.0, 5.0, 10.0].into_iter().map(|p| view! { <option value=p.to_string()>{format!("{p} % por vuelta")}</option> }).collect_view()}
                            </select>
                        </label>
                        <label class="muted" style="font-size: 13px; display: inline-flex; gap: 6px; align-items: center;">
                            <input type="checkbox" prop:checked=move || metronome.get() on:change=move |e| metronome.set(event_target_checked(&e)) />
                            "Metrónomo al practicar"
                        </label>
                    </div>
                </details>
            </div>
            {move || s.input_error.get().map(|e| view! { <p class="notice-warn">{e}</p> })}
            {move || {
                let (reloj, acorde, st) = (reloj.clone(), acorde.clone(), strum.clone().unwrap_or_default());
                sonando.get().then(move || view! { <ChordFollow timeline=s.timeline beats=beats strum=st get_beat=reloj chord_of=acorde kind=kind /> })
            }}
            {move || {
                let (reloj, acorde) = (reloj_video.clone(), acorde2.clone());
                video_sigue.get().then(move || view! { <ChordFollow timeline=video.compases beats=4.0 get_beat=reloj chord_of=acorde kind=kind waiting_text="Introducción: los acordes empiezan enseguida…" /> })
            }}
            {move || {
                if practice.get() != Some("chords") {
                    return None;
                }
                let seq = s.sequence.get();
                let i = s.chord_index.get();
                let actual = seq.get(i)?.clone();
                let st = s.chord_status.get();
                let siguiente = seq[(i + 1) % seq.len()].clone();
                Some(view! {
                    <div class=format!("sheet-now status-{}", match st { "correct" => "correct", "wrong" => "wrong", _ => "waiting" })>
                        <div>
                            <span class="listen-eyebrow">{format!("Acorde {} de {}", i + 1, seq.len())}</span>
                            <span class="sheet-target">{chord_symbol(&actual)}</span>
                            <span class="muted">{format!("Siguiente: {}", chord_symbol(&siguiente))}</span>
                        </div>
                        <div class="sheet-verdict">
                            <span class=match st { "correct" => "good", "wrong" => "bad", _ => "muted" }>{STATUS.iter().find(|x| x.0 == st).map(|x| x.1).unwrap_or("")}</span>
                            <div class="listen-confirm"><SmoothFill value=s.holding /></div>
                        </div>
                    </div>
                })
            }}
        }
    });

    let tip = sg.tip.clone().filter(|t| !t.is_empty());
    let sheet_view = sheet.clone();
    let video_title = title.clone();
    let cuerpo_tabs = move || {
        let tab = shown_tab.get();
        match tab {
            "chords" if !melodic_score => {
                let secciones = sg.sections.clone();
                view! {
                    <h4 style="margin: 4px 0px 6px;">{if is_work { "Armonía para acompañar (la obra se toca con su melodía)" } else { "Cómo se toca cada acorde" }}</h4>
                    <div class="prog-shapes">
                        {move || {
                            let k = kind.get();
                            s.distinct.get().into_iter().take(16).map(|c| {
                                let sym = chord_symbol(&c);
                                let c2 = c.clone();
                                view! {
                                    <div class="prog-shape">
                                        <strong>{sym.clone()}</strong>
                                        {acorde_en(&c, &k, true)}
                                        <button class="btn ghost small" on:click=move |_| { let _ = js::call(&player(), "stop", &[]); player_call("playChord", vec![js::to_js(&c2), 1.2.into()]); } aria-label=format!("Escuchar {sym}")>"▶"</button>
                                    </div>
                                }
                            }).collect_view()
                        }}
                    </div>
                    {secciones.into_iter().map(|sec| {
                        let nombre = sec.name.clone();
                        let first_index = s.timeline.with_untracked(|tl| tl.iter().position(|t| t.section == sec.name).map(|p| p as i64).unwrap_or(-1));
                        let n_bars = sec.bars.len() as i64;
                        let rep = sec.repeat.filter(|r| *r > 1.0).map(|r| format!(" ×{r}")).unwrap_or_default();
                        view! {
                            <div style="margin-top: 10px;">
                                <span class="listen-eyebrow">{format!("{nombre}{rep}")}</span>
                                <div class="explore-bars">
                                    {sec.bars.iter().enumerate().map(|(i, bar)| {
                                        let bar = bar.clone();
                                        let nombre = nombre.clone();
                                        let active = move || {
                                            let pb = playing_bar.get();
                                            pb >= 0 && s.timeline.with(|tl| tl.get(pb as usize).is_some_and(|t| t.section == nombre)) && n_bars > 0 && (pb - first_index) % n_bars == i as i64
                                        };
                                        view! {
                                            <span class=move || format!("explore-bar {}", if active() { "active" } else { "" })>
                                                {move || {
                                                    let (sm, k) = (semis.get(), key.get());
                                                    split_ws(&bar).into_iter().map(|sym| k.as_ref().and_then(|k| transposed(sym, sm, k)).map(|c| chord_symbol(&c)).unwrap_or_else(|| sym.to_string())).collect::<Vec<_>>().join("  ")
                                                }}
                                            </span>
                                        }
                                    }).collect_view()}
                                </div>
                            </div>
                        }
                    }).collect_view()}
                }.into_any()
            }
            "lyrics" => {
                if let Some(sh) = sheet_view.clone() {
                    let de = if downloaded_from.is_empty() { String::new() } else { format!("Descargada de {downloaded_from}. ") };
                    let dl = existe(&js::get(&desktop(), "downloads"));
                    view! {
                        <div class="explore-lyrics">
                            <div class="row" style="margin-bottom: 8px;">
                                <span class="muted" style="font-size: 13px;">{de}"Los acordes siguen el tono elegido arriba."</span>
                                {dl.then(|| view! {
                                    <button class="btn ghost small" style="margin-left: auto;" on:click=move |_| s.export_sheet("cho")>"Guardar .cho"</button>
                                    <button class="btn ghost small" on:click=move |_| s.export_sheet("txt")>"Guardar .txt"</button>
                                })}
                            </div>
                            <ChordSheetView sheet=sh semis=semis />
                        </div>
                    }.into_any()
                } else if has_video.get() {
                    let caja = NodeRef::<html::Div>::new();
                    (move || {
                        let st = video.estado.with(|e| (e.status.clone(), e.analysis));
                        if st.0 == "ready" && st.1 {
                            view! {
                                <div class="explore-lyrics" node_ref=caja>
                                    <p class="muted" style="margin: 0px 0px 8px; font-size: 13px;">
                                        "La misma letra que en «Letra y acordes» del vídeo, con cada acorde encima de la sílaba en la que cambia. Pulsa ▶ arriba (canción original) y la letra avanza con ella; clic en una línea para ir ahí."
                                    </p>
                                    <Hueco video=video metodo="letra" caja=caja props=Box::new(move || {
                                        let sm = semis.get();
                                        js::obj(&[
                                            ("onSeek", js::cb1(move |t| {
                                                video.seek(t.as_f64().unwrap_or(0.0));
                                                if !video.estado.with_untracked(|e| e.playing) {
                                                    s.toggle_original();
                                                }
                                            })),
                                            ("shapeOf", Closure::<dyn Fn(String) -> String>::new(move |x: String| if sm != 0 { transpose_symbol(&x, sm as f64) } else { x }).into_js_value()),
                                        ])
                                    }) />
                                </div>
                            }.into_any()
                        } else {
                            view! { <p class="muted tab-empty">{if st.0 == "loading" { "Cargando la letra…" } else { "Abre esta canción una vez en «Vídeos y canciones» para preparar su letra con acordes." }}</p> }.into_any()
                        }
                    }).into_any()
                } else {
                    view! {
                        <div class="tab-empty">
                            <p class="muted" style="margin-top: 0px;">
                                "Las canciones del cancionero no traen la letra (tiene derechos de autor). La letra con acordes sale del mismo sistema que «Letra y acordes» de los vídeos: analiza un vídeo o audio de esta canción en «Vídeos y canciones» y aparecerá aquí, sincronizada. Mientras, pulsa «▶ Acompañamiento a tempo»: el panel de arriba te va diciendo el acorde, los tiempos y cuándo cambia."
                            </p>
                            {move || video_twin(s).map(|t| {
                                let titulo = t.title();
                                view! { <button class="btn small" on:click=move |_| s.go_to(t.clone())>{format!("Abrir «{titulo}» de tus vídeos (con letra)")}</button> }
                            })}
                        </div>
                    }.into_any()
                }
            }
            "parts" => {
                if has_video.get() {
                    let video_title = video_title.clone();
                    (move || {
                        let (ok, loading) = video.estado.with(|e| (e.status == "ready" && e.analysis && e.meta, e.status == "loading"));
                        if ok {
                            let video_title = video_title.clone();
                            view! {
                                <Hueco video=video metodo="instrumentos" caja=cuerpo props=Box::new(move || js::obj(&[
                                    ("title", video_title.as_str().into()),
                                    ("onTogglePlay", js::cb0(move || s.toggle_original())),
                                    ("onOpenScore", js::cb1(move |id| abrir_partitura(s, &id.as_string().unwrap_or_default(), true))),
                                ])) />
                            }.into_any()
                        } else {
                            view! { <p class="muted tab-empty">{if loading { "Cargando las partituras…" } else { "Abre esta canción una vez en «Vídeos y canciones» para preparar las partituras y tablaturas de cada instrumento." }}</p> }.into_any()
                        }
                    }).into_any()
                } else if !melodic_score {
                    let sg = s.song_u().unwrap();
                    let k0 = key.get_untracked().unwrap();
                    view! {
                        <SongParts timeline=s.timeline beats=sg.beats tempo=sg.tempo strum=sg.strum.clone() song_key=Signal::derive(move || key.get().unwrap_or(k0)) title=sg.title.clone()
                            semis=semis key=key initial=kind.get_untracked() get_beat=Arc::new(move || s.get_beat()) playing=sonando />
                    }.into_any()
                } else {
                    view! { <p class="muted tab-empty">"Esta obra se toca con su partitura: ábrela con «Practicar con la partitura»."</p> }.into_any()
                }
            }
            "melody" => {
                let beats = sg.beats;
                let columns = Memo::new(move |_| {
                    let Some(t) = s.tuning.get() else { return vec![] };
                    s.melody_notes.with(|m| {
                        if m.is_empty() {
                            return vec![];
                        }
                        let ev: Vec<TabEvent> = m.iter().map(|n| TabEvent { start: n.start, duration: n.duration, midis: vec![n.midi as f64], hint: None, exact: None }).collect();
                        finger_tab(&ev, &t, &TabOptions::default())
                    })
                });
                view! {
                    {move || s.melody_notes.with(|m| !m.is_empty()).then(|| view! {
                        <p class="muted" style="font-size: 13px; margin: 0px 0px 6px;">{move || s.melody_notes.with(|m| m.iter().map(|n| note_to_string(&from_midi(n.midi, false))).collect::<Vec<_>>().join(" "))}</p>
                        <div class="row" style="margin-bottom: 6px;">
                            {move || if practice.get() == Some("melody") {
                                view! { <button class="btn ghost small" on:click=move |_| s.stop_practice()>"■ Parar práctica"</button> }.into_any()
                            } else {
                                view! { <button class="btn small" on:click=move |_| s.start_melody()>"Practicar la melodía escuchándome"</button> }.into_any()
                            }}
                        </div>
                        {move || (practice.get() == Some("melody")).then(|| {
                            let st = s.melody_status.get();
                            let i = s.melody_index.get();
                            let n = s.melody_notes.with(Vec::len) as i64;
                            let objetivo = s.melody_notes.with(|m| if i >= 0 { m.get(i as usize).map(|x| note_to_string(&from_midi(x.midi, false))) } else { None }).unwrap_or_else(|| "✓".into());
                            view! {
                                <div class=format!("sheet-now status-{st}")>
                                    <div>
                                        <span class="listen-eyebrow">{format!("Nota {} de {}", (i + 1).min(n), n)}</span>
                                        <span class="sheet-target">{objetivo}</span>
                                    </div>
                                    <div class="sheet-verdict">
                                        {(st == "wrong").then(|| view! { <span class="bad">"✕ Prueba otra vez"</span> })}
                                        {(st == "correct").then(|| view! { <span class="good">"✓ ¡Bien!"</span> })}
                                        {(st == "done").then(|| view! { <span class="good">"✓ ¡Terminaste!"</span> })}
                                    </div>
                                </div>
                            }
                        })}
                        {move || match s.tuning.get() {
                            Some(t) => view! {
                                <TabView columns=columns tuning=t beats=beats current=Signal::derive(move || if practice.get() == Some("melody") { s.melody_index.get() } else { -1 })
                                    on_select=move |i: usize| {
                                        let _ = js::call(&player(), "stop", &[]);
                                        if let Some(n) = s.melody_notes.with_untracked(|m| m.get(i).cloned()) {
                                            player_call("playPitches", vec![js::to_js(&[from_midi(n.midi, false)]), 0.6.into()]);
                                        }
                                    } />
                            }.into_any(),
                            None => view! { <p class="muted" style="font-size: 12px;">"En piano: sigue los nombres de las notas (la tablatura es para instrumentos de cuerda)."</p> }.into_any(),
                        }}
                    })}
                }.into_any()
            }
            _ => ().into_any(),
        }
    };

    view! {
        {nav}
        <div class="card explore-song" style="margin-top: 10px;">
            {cabecera}
            <p class="muted" style="font-size: 13px; margin: 6px 0px 0px;">{datos_linea}</p>
            {tip.map(|t| view! { <p style="font-size: 13px; margin: 6px 0px 0px;">{t}</p> })}
            {obra_melodica}
            {herramientas}
            // El resto, en pestañas.
            <div class="page-tabs" role="tablist" aria-label="Apartados de la canción">
                {move || song_tabs.get().into_iter().map(|(id, label, hint)| view! {
                    <button role="tab" aria-selected=move || (shown_tab.get() == id).to_string() class=move || format!("page-tab {}", if shown_tab.get() == id { "active" } else { "" })
                        on:click=move |_| { s.song_tab.set(id.into()); js::storage_set(SONG_TAB_KEY, id); }>
                        {label}
                        <small>{hint}</small>
                    </button>
                }).collect_view()}
            </div>
            <div class="page-tab-body" node_ref=cuerpo>{cuerpo_tabs}</div>
        </div>
    }
    .into_any()
}

/// Una canción del cancionero que también analizaste de un vídeo (esa sí tiene letra).
fn video_twin(s: S) -> Option<Entrada> {
    let e = s.entry.get()?;
    if e.origen != "book" {
        return None;
    }
    let t = norm(&e.title());
    s.entries.with(|es| es.iter().find(|x| x.origen == "video" && t.chars().count() > 3 && norm(&x.title()).contains(&t)).cloned())
}

/// Abre una partitura en Partituras; `con_vuelta`: volver a esta canción (si no, a la propia obra).
fn abrir_partitura(s: S, id: &str, con_vuelta: bool) {
    let vuelta = if con_vuelta { s.open_id.get_untracked() } else { None };
    let vuelta = vuelta.unwrap_or_else(|| format!("score-{id}"));
    s.ctx.abrir_partitura(json!(id), json!({ "returnSongId": vuelta }));
}
