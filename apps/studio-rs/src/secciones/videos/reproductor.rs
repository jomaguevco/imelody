//! Las pistas separadas sonando juntas (port de la clase StemPlayer de VideoPanel.tsx), con volumen, silencio y solo
//! por pista. Cada pista suena con un elemento de audio del navegador, que cambia la velocidad SIN cambiar el tono.
//! Las pistas solo se descomprimen (`decode`) cuando hacen falta: para analizar un vídeo nuevo, para el karaoke o para
//! cambiar el tono.
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use js_sys::{Array, Promise, Reflect, Uint8Array};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;
use web_sys::{AudioBuffer, AudioContext, Blob, BlobPropertyBag, GainNode, HtmlAudioElement, MediaStream, Url};

use crate::js;

pub struct Pistas {
    pub ctx: AudioContext,
    buffers: RefCell<HashMap<String, AudioBuffer>>,
    mp3: RefCell<HashMap<String, Uint8Array>>,
    decoding: RefCell<HashMap<String, Promise>>,
    /// Las que suenan ahora (la primera manda el reloj).
    els: RefCell<Vec<(String, HtmlAudioElement)>>,
    /// Los elementos con el MP3 tal cual (tono original).
    orig_els: RefCell<Vec<(String, HtmlAudioElement)>>,
    /// Los de la versión en otro tono (WAV hecho al momento) y sus URL.
    shifted_els: RefCell<Vec<(String, HtmlAudioElement)>>,
    shifted_urls: RefCell<Vec<String>>,
    gains: RefCell<HashMap<String, GainNode>>,
    /// Semitonos que se sube (+) o baja (−) la canción, y su factor de frecuencia.
    pub semis: Cell<i32>,
    factor: Cell<f64>,
    /// Volumen general: todas las pistas pasan por aquí.
    out: GainNode,
    /// Lo que suena (para restarlo del sonido del PC al cantar con amigos).
    pub stream: MediaStream,
    off_volume: RefCell<Option<JsValue>>,
    urls: RefCell<Vec<String>>,
    resync_at: RefCell<Vec<(HtmlAudioElement, f64)>>,
    closed: Cell<bool>,
    offset: Cell<f64>,
    pub playing: Cell<bool>,
    pub rate: Cell<f64>,
    /// Tramo que se repite (segundos).
    pub bucle: Cell<Option<(f64, f64)>>,
    pub on_ended: RefCell<Option<Box<dyn Fn()>>>,
}

fn ahora() -> f64 {
    js::window().performance().map(|p| p.now()).unwrap_or(0.0)
}

fn audio(url: &str) -> Option<HtmlAudioElement> {
    let el = HtmlAudioElement::new_with_src(url).ok()?;
    el.set_preload("auto");
    let _ = Reflect::set(&el, &"preservesPitch".into(), &true.into());
    Some(el)
}

fn blob(bytes: &Uint8Array, tipo: &str) -> Option<Blob> {
    let partes = Array::of1(bytes);
    let opts = BlobPropertyBag::new();
    opts.set_type(tipo);
    Blob::new_with_u8_array_sequence_and_options(&partes, &opts).ok()
}

/// Una pista como WAV de 16 bits, con la frecuencia de muestreo que se indique en la cabecera.
fn wav_blob(buf: &AudioBuffer, rate: u32) -> Option<Blob> {
    let ch = buf.number_of_channels().min(2) as usize;
    let n = buf.length() as usize;
    let mut v: Vec<u8> = Vec::with_capacity(44 + n * ch * 2);
    let u32le = |v: &mut Vec<u8>, x: u32| v.extend_from_slice(&x.to_le_bytes());
    let u16le = |v: &mut Vec<u8>, x: u16| v.extend_from_slice(&x.to_le_bytes());
    v.extend_from_slice(b"RIFF");
    u32le(&mut v, (36 + n * ch * 2) as u32);
    v.extend_from_slice(b"WAVE");
    v.extend_from_slice(b"fmt ");
    u32le(&mut v, 16);
    u16le(&mut v, 1);
    u16le(&mut v, ch as u16);
    u32le(&mut v, rate);
    u32le(&mut v, rate * ch as u32 * 2);
    u16le(&mut v, (ch * 2) as u16);
    u16le(&mut v, 16);
    v.extend_from_slice(b"data");
    u32le(&mut v, (n * ch * 2) as u32);
    let chans: Vec<Vec<f32>> = (0..ch).map(|c| buf.get_channel_data(c as u32).unwrap_or_default()).collect();
    for i in 0..n {
        for c in &chans {
            let x = c.get(i).copied().unwrap_or(0.0) as f64;
            let s: i16 = if x <= -1.0 {
                -32768
            } else if x >= 1.0 {
                32767
            } else {
                js_sys::Math::round(x * 32767.0) as i16
            };
            v.extend_from_slice(&s.to_le_bytes());
        }
    }
    blob(&Uint8Array::from(&v[..]), "audio/wav")
}

impl Pistas {
    pub fn new() -> Option<Rc<Pistas>> {
        let ctx = AudioContext::new().ok()?;
        let out = ctx.create_gain().ok()?;
        out.connect_with_audio_node(&ctx.destination()).ok()?;
        let d = ctx.create_media_stream_destination().ok()?;
        out.connect_with_audio_node(&d).ok()?;
        let p = Rc::new(Pistas {
            stream: d.stream(),
            ctx,
            buffers: Default::default(),
            mp3: Default::default(),
            decoding: Default::default(),
            els: Default::default(),
            orig_els: Default::default(),
            shifted_els: Default::default(),
            shifted_urls: Default::default(),
            gains: Default::default(),
            semis: Cell::new(0),
            factor: Cell::new(1.0),
            out,
            off_volume: Default::default(),
            urls: Default::default(),
            resync_at: Default::default(),
            closed: Cell::new(false),
            offset: Cell::new(0.0),
            playing: Cell::new(false),
            rate: Cell::new(1.0),
            bucle: Cell::new(None),
            on_ended: Default::default(),
        });
        // onMasterVolume: avisa al suscribirse y en cada cambio.
        let debil = Rc::downgrade(&p);
        let cb = js::cb1(move |v| {
            if let Some(p) = debil.upgrade() {
                let v = v.as_f64().unwrap_or(0.8);
                let _ = p.out.gain().set_target_at_time((v * v) as f32, p.ctx.current_time(), 0.03);
            }
        });
        let p2 = p.clone();
        leptos::task::spawn_local(async move {
            let videos = js::get(&js::islas(), "videos");
            if let Ok(off) = js::call_async(&videos, "alVolumen", &[cb]).await {
                if p2.closed.get() {
                    let _ = off.dyn_ref::<js_sys::Function>().map(|f| f.call0(&JsValue::NULL));
                } else {
                    *p2.off_volume.borrow_mut() = Some(off);
                }
            }
        });
        Some(p)
    }

    /// La pista descomprimida (solo la primera vez se descomprime; luego queda guardada). Promesa de AudioBuffer o
    /// `undefined`.
    pub fn decode(self: &Rc<Self>, stem: &str) -> Promise {
        if let Some(b) = self.buffers.borrow().get(stem) {
            return Promise::resolve(&JsValue::from(b.clone()));
        }
        if let Some(p) = self.decoding.borrow().get(stem) {
            return p.clone();
        }
        let bytes = self.mp3.borrow().get(stem).cloned();
        let yo = self.clone();
        let s = stem.to_string();
        let p = wasm_bindgen_futures::future_to_promise(async move {
            let Some(bytes) = bytes else { return Ok(JsValue::UNDEFINED) };
            let copia = bytes.slice(0, bytes.length()).buffer();
            let Ok(pr) = yo.ctx.decode_audio_data(&copia) else { return Ok(JsValue::UNDEFINED) };
            match JsFuture::from(pr).await {
                Ok(b) => {
                    if let Ok(buf) = b.clone().dyn_into::<AudioBuffer>() {
                        yo.buffers.borrow_mut().insert(s, buf);
                    }
                    Ok(b)
                }
                Err(_) => Ok(JsValue::UNDEFINED),
            }
        });
        self.decoding.borrow_mut().insert(stem.to_string(), p.clone());
        p
    }

    pub async fn decoded(self: &Rc<Self>, stem: &str) -> Option<AudioBuffer> {
        JsFuture::from(self.decode(stem)).await.ok().and_then(|b| b.dyn_into::<AudioBuffer>().ok())
    }

    pub fn add(&self, stem: &str, mp3: Uint8Array) {
        self.mp3.borrow_mut().insert(stem.to_string(), mp3.clone());
        let Some(b) = blob(&mp3, "audio/mpeg") else { return };
        let Ok(url) = Url::create_object_url_with_blob(&b) else { return };
        self.urls.borrow_mut().push(url.clone());
        let Some(el) = audio(&url) else { return };
        let Ok(gain) = self.ctx.create_gain() else { return };
        if let Ok(src) = self.ctx.create_media_element_source(&el) {
            let _ = src.connect_with_audio_node(&gain);
        }
        let _ = gain.connect_with_audio_node(&self.out);
        self.els.borrow_mut().push((stem.to_string(), el.clone()));
        self.orig_els.borrow_mut().push((stem.to_string(), el));
        self.gains.borrow_mut().insert(stem.to_string(), gain);
    }

    /// Sube o baja el tono sin cambiar el tempo: cada pista se descomprime, se guarda como WAV diciendo que va a una
    /// frecuencia ×factor y se reproduce a velocidad 1/factor conservando el tono.
    pub async fn set_pitch(self: &Rc<Self>, semis: i32) {
        let n = semis.clamp(-12, 12);
        if n == self.semis.get() {
            return;
        }
        let was_playing = self.playing.get();
        let at = self.position();
        let mut next: Vec<(String, HtmlAudioElement)> = vec![];
        let mut urls: Vec<String> = vec![];
        let factor = 2f64.powf(n as f64 / 12.0);
        if n != 0 {
            let origs: Vec<String> = self.orig_els.borrow().iter().map(|(s, _)| s.clone()).collect();
            for stem in &origs {
                let buf = self.decoded(stem).await;
                if self.closed.get() {
                    return;
                }
                let Some(buf) = buf else { continue };
                let Some(b) = wav_blob(&buf, js_sys::Math::round(buf.sample_rate() as f64 * factor) as u32) else { continue };
                let Ok(url) = Url::create_object_url_with_blob(&b) else { continue };
                urls.push(url.clone());
                let Some(el) = audio(&url) else { continue };
                if let (Ok(src), Some(g)) = (self.ctx.create_media_element_source(&el), self.gains.borrow().get(stem)) {
                    let _ = src.connect_with_audio_node(g);
                }
                next.push((stem.clone(), el));
            }
            if next.len() < origs.len() {
                next.clear(); // alguna pista no se pudo: mejor no mezclar tonos
            }
            if next.is_empty() {
                return;
            }
        }
        if self.closed.get() {
            return;
        }
        for (_, el) in self.els.borrow().iter() {
            let _ = el.pause();
        }
        let old_shifted = std::mem::take(&mut *self.shifted_els.borrow_mut());
        let old_urls = std::mem::take(&mut *self.shifted_urls.borrow_mut());
        let hay = !next.is_empty();
        self.semis.set(if hay { n } else { 0 });
        self.factor.set(if hay { factor } else { 1.0 });
        {
            let mut els = self.els.borrow_mut();
            els.clear();
            for (stem, el) in self.orig_els.borrow().iter() {
                let e = next.iter().find(|(s, _)| s == stem).map(|(_, e)| e.clone()).unwrap_or_else(|| el.clone());
                els.push((stem.clone(), e));
            }
        }
        *self.shifted_els.borrow_mut() = next;
        *self.shifted_urls.borrow_mut() = urls;
        for (_, el) in old_shifted {
            let _ = el.remove_attribute("src");
        }
        for u in old_urls {
            let _ = Url::revoke_object_url(&u);
        }
        self.playing.set(false);
        self.offset.set(at);
        for (_, el) in self.els.borrow().iter() {
            el.set_current_time(at / self.factor.get());
        }
        if was_playing {
            self.play(Some(at)).await;
        }
    }

    pub fn duration(&self) -> f64 {
        let f = self.factor.get();
        let mut d: f64 = 0.0;
        for (_, e) in self.els.borrow().iter() {
            let x = e.duration();
            d = d.max(if x.is_finite() { x * f } else { 0.0 });
        }
        for b in self.buffers.borrow().values() {
            d = d.max(b.duration());
        }
        d
    }

    fn master(&self) -> Option<HtmlAudioElement> {
        self.els.borrow().first().map(|(_, e)| e.clone())
    }

    pub fn position(&self) -> f64 {
        match self.master() {
            Some(m) => m.current_time() * self.factor.get(),
            None => self.offset.get(),
        }
    }

    pub async fn play(self: &Rc<Self>, from: Option<f64>) {
        if let Ok(p) = self.ctx.resume() {
            let _ = JsFuture::from(p).await;
        }
        let t = from.unwrap_or_else(|| self.position());
        let els: Vec<HtmlAudioElement> = self.els.borrow().iter().map(|(_, e)| e.clone()).collect();
        let f = self.factor.get();
        for el in &els {
            el.set_current_time(t / f);
            el.set_playback_rate(self.rate.get() / f);
        }
        let ps: Vec<Promise> = els.iter().filter_map(|el| el.play().ok()).collect();
        for p in ps {
            let _ = JsFuture::from(p).await;
        }
        self.playing.set(true);
    }

    pub fn pause(&self) {
        self.offset.set(self.position());
        for (_, el) in self.els.borrow().iter() {
            let _ = el.pause();
        }
        self.playing.set(false);
    }

    pub fn seek(&self, t: f64) {
        let target = t.min(self.duration()).max(0.0);
        self.offset.set(target);
        for (_, el) in self.els.borrow().iter() {
            el.set_current_time(target / self.factor.get());
        }
    }

    pub fn set_rate(&self, rate: f64) {
        self.rate.set(rate);
        for (_, el) in self.els.borrow().iter() {
            el.set_playback_rate(rate / self.factor.get());
        }
    }

    /// Cada pocos ms: mantiene las pistas juntas, repite el tramo del bucle y avisa del final.
    pub fn tick(self: &Rc<Self>) {
        let Some(m) = self.master() else { return };
        if !self.playing.get() {
            return;
        }
        let t = m.current_time();
        let song = t * self.factor.get();
        if let Some((start, end)) = self.bucle.get() {
            // Un bucle que llega al final de la canción: el audio «termina» antes de llegar a su final.
            if m.ended() {
                let yo = self.clone();
                leptos::task::spawn_local(async move { yo.play(Some(start)).await });
                return;
            }
            if song >= end || song < start - 0.5 {
                self.seek(start);
                return;
            }
        }
        let now = ahora();
        let els: Vec<HtmlAudioElement> = self.els.borrow().iter().map(|(_, e)| e.clone()).collect();
        for el in &els {
            if *el == m || el.seeking() || el.ready_state() < 3 {
                continue;
            }
            let antes = self.resync_at.borrow().iter().find(|(e, _)| e == el).map(|(_, t)| *t).unwrap_or(0.0);
            if (el.current_time() - t).abs() > 0.12 && now - antes > 500.0 {
                el.set_current_time(t);
                let mut r = self.resync_at.borrow_mut();
                r.retain(|(e, _)| e != el);
                r.push((el.clone(), now));
            }
        }
        if m.ended() {
            self.playing.set(false);
            self.offset.set(0.0);
            for el in &els {
                let _ = el.pause();
                el.set_current_time(0.0);
            }
            if let Some(f) = self.on_ended.borrow().as_ref() {
                f();
            }
        }
    }

    pub fn set_gain(&self, stem: &str, value: f64) {
        if let Some(g) = self.gains.borrow().get(stem) {
            let _ = g.gain().set_target_at_time(value as f32, self.ctx.current_time(), 0.02);
        }
    }

    pub fn close(&self) {
        if self.closed.replace(true) {
            return;
        }
        if let Some(off) = self.off_volume.borrow_mut().take() {
            let _ = off.dyn_ref::<js_sys::Function>().map(|f| f.call0(&JsValue::NULL));
        }
        for (_, el) in self.orig_els.borrow().iter().chain(self.shifted_els.borrow().iter()) {
            let _ = el.pause();
            let _ = el.remove_attribute("src");
        }
        for u in self.urls.borrow().iter().chain(self.shifted_urls.borrow().iter()) {
            let _ = Url::revoke_object_url(u);
        }
        if let Ok(p) = self.ctx.close() {
            leptos::task::spawn_local(async move {
                let _ = JsFuture::from(p).await;
            });
        }
    }
}

/// Mezcla a mono las pistas indicadas (como en JS: suma en doble precisión y se guarda en Float32Array).
pub fn mono_mix(buffers: &[AudioBuffer]) -> Option<js_sys::Float32Array> {
    if buffers.is_empty() {
        return None;
    }
    let length = buffers.iter().map(|b| b.length() as usize).max().unwrap_or(0);
    let mut out = vec![0f32; length];
    for b in buffers {
        let n = b.number_of_channels();
        let g = 1.0 / n as f64;
        for c in 0..n {
            let data = b.get_channel_data(c).unwrap_or_default();
            for (i, x) in data.iter().enumerate() {
                out[i] = (out[i] as f64 + *x as f64 * g) as f32;
            }
        }
    }
    Some(js_sys::Float32Array::from(&out[..]))
}
