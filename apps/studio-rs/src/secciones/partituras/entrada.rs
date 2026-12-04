//! `useInstrumentInput` (apps/studio/src/useInstrumentInput.ts) para Rust: la captura de audio sigue en JS
//! (`imelodyIslands.afinador.start`: la misma entrada, canal y avisos, y cuenta como práctica); el análisis de cada
//! frame lo hace imelody-core.
use std::rc::Rc;

use imelody_core::analysis::listen::{analyze_frame, recommended_frame_size, AnalyzeOptions, FrameAnalysis, ListenInstrument};
use leptos::prelude::*;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

use crate::js;

type Analisis = Rc<dyn Fn(&FrameAnalysis, f64)>;

#[derive(Clone, Copy)]
pub struct Entrada {
    pub listening: RwSignal<bool>,
    pub error: RwSignal<Option<String>>,
    pub peak_db: RwSignal<f64>,
    handle: StoredValue<Option<JsValue>, LocalStorage>,
    intento: StoredValue<u32>,
    keys: Option<(&'static str, &'static str)>,
    instrument: StoredValue<Rc<dyn Fn() -> ListenInstrument>, LocalStorage>,
    on_analysis: StoredValue<Analisis, LocalStorage>,
}

impl Entrada {
    /// `instrument`: con qué perfil se analiza (se lee en cada frame). `on_analysis(análisis, timeMs)`.
    pub fn new(
        keys: Option<(&'static str, &'static str)>,
        instrument: impl Fn() -> ListenInstrument + 'static,
        on_analysis: impl Fn(&FrameAnalysis, f64) + 'static,
    ) -> Entrada {
        let e = Entrada {
            listening: RwSignal::new(false),
            error: RwSignal::new(None),
            peak_db: RwSignal::new(-120.0),
            handle: StoredValue::new_local(None),
            intento: StoredValue::new(0),
            keys,
            instrument: StoredValue::new_local(Rc::new(instrument)),
            on_analysis: StoredValue::new_local(Rc::new(on_analysis)),
        };
        on_cleanup(move || {
            e.intento.try_set_value(u32::MAX);
            if let Some(Some(h)) = e.handle.try_get_value() {
                let _ = js::call(&h, "stop", &[]);
            }
        });
        e
    }

    /// Cierra la entrada (y descarta un arranque que aún esté en camino).
    pub fn stop(self) {
        self.intento.try_update_value(|i| *i = i.wrapping_add(1));
        if let Some(Some(h)) = self.handle.try_get_value() {
            let _ = js::call(&h, "stop", &[]);
        }
        self.handle.try_set_value(None);
        self.listening.try_set(false);
    }

    /// Abre la entrada (desde un clic). Se resuelve cuando está abierta (o falló).
    pub async fn start(self) {
        self.error.set(None);
        if let Some(h) = self.handle.get_value() {
            let _ = js::call(&h, "stop", &[]);
        }
        self.handle.set_value(None);
        let intento = self.intento.get_value().wrapping_add(1);
        self.intento.set_value(intento);
        let mut ultimo_pintado = 0.0_f64;
        let on_frame = Closure::<dyn FnMut(JsValue)>::new(move |frame: JsValue| {
            if self.intento.try_get_value() != Some(intento) {
                return;
            }
            let samples: Vec<f64> = js::get(&frame, "samples").unchecked_into::<js_sys::Float32Array>().to_vec().into_iter().map(f64::from).collect();
            let sr = js::get(&frame, "sampleRate").as_f64().unwrap_or(48000.0);
            let t = js::get(&frame, "timeMs").as_f64().unwrap_or(0.0);
            let inst = self.instrument.with_value(|f| f());
            let opciones = AnalyzeOptions { instrument: Some(inst), ..Default::default() };
            if let Ok(a) = analyze_frame(&samples, sr, &opciones) {
                let f = self.on_analysis.get_value();
                f(&a, t);
            }
            if t - ultimo_pintado > 120.0 {
                ultimo_pintado = t;
                self.peak_db.try_set(js::get(&frame, "peakDb").as_f64().unwrap_or(-120.0));
            }
        })
        .into_js_value();
        let on_error = js::cb1(move |m| {
            if self.intento.try_get_value() != Some(intento) {
                return;
            }
            self.error.try_set(m.as_string());
            self.stop();
        });
        let frame_size = Closure::<dyn Fn(f64) -> f64>::new(|sr: f64| recommended_frame_size(sr) as f64).into_js_value();
        let mut args = vec![on_frame, on_error, frame_size];
        if let Some((device, channel)) = self.keys {
            args.push(js::obj(&[("device", device.into()), ("channel", channel.into())]));
        }
        let r = js::call_async(&js::get(&js::islas(), "afinador"), "start", &args).await;
        let vigente = self.intento.try_get_value() == Some(intento);
        match r {
            Ok(h) if vigente => {
                self.handle.set_value(Some(h));
                self.listening.set(true);
            }
            Ok(h) => {
                let _ = js::call(&h, "stop", &[]);
            }
            Err(m) if vigente => {
                self.error.set(Some(m.as_string().unwrap_or_else(|| "No se pudo abrir la entrada de audio.".into())));
                self.listening.set(false);
            }
            Err(_) => {}
        }
    }
}
