//! Escucha de instrumentos: del audio crudo a notas y acordes (analysis/listen.ts).
//!
//! Misma tubería que en TS: FFT con ventana de Hann, picos interpolados, afinación global,
//! estimación polifónica por series armónicas, comparación con el catálogo de acordes y
//! estabilización en el tiempo (`ChordTracker`, `ProgressionGate`, `MelodyTracker`).
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::Rc;
use std::sync::{Arc, LazyLock};

use serde::{Deserialize, Serialize};

use super::pitch::{estimate_pitch, PitchEstimate, PitchRange};
use crate::theory::chord::{chord, with_bass, Chord, CHORD_TYPES};
use crate::theory::key::{diatonic_chords, fifths, key as make_key, key_scale, key_signature, Key, Mode};
use crate::theory::note::{chroma, Letter, Note};

/* ------------------------------------------------------------------ *
 *  Números como en JS
 * ------------------------------------------------------------------ */

/// `Math.round` de JS.
pub fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// `Math.max(a, b)` de JS (NaN se propaga).
pub fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

/// `Math.min(a, b)` de JS (NaN se propaga).
pub fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

/// `Math.max(...xs)` de JS: -Infinity si está vacío.
pub fn js_max_of<I: IntoIterator<Item = f64>>(xs: I) -> f64 {
    xs.into_iter().fold(f64::NEG_INFINITY, js_max)
}

/// `Math.min(...xs)` de JS: Infinity si está vacío.
pub fn js_min_of<I: IntoIterator<Item = f64>>(xs: I) -> f64 {
    xs.into_iter().fold(f64::INFINITY, js_min)
}

/// `arr[i]` de JS: fuera de rango es `undefined` (NaN en una cuenta).
fn at(arr: &[f64], i: i64) -> f64 {
    if i < 0 {
        return f64::NAN;
    }
    arr.get(i as usize).copied().unwrap_or(f64::NAN)
}

/// Clase de altura de un MIDI (`((m % 12) + 12) % 12`).
pub fn pc_of(midi: i32) -> i32 {
    ((midi % 12) + 12) % 12
}

/// Map de JS: conserva el orden de inserción.
#[derive(Clone, Debug)]
pub struct OrderedMap<K, V>(pub Vec<(K, V)>);

impl<K, V> Default for OrderedMap<K, V> {
    fn default() -> Self {
        OrderedMap(Vec::new())
    }
}

impl<K: PartialEq + Clone, V> OrderedMap<K, V> {
    pub fn new() -> Self {
        OrderedMap(Vec::new())
    }
    pub fn get(&self, k: &K) -> Option<&V> {
        self.0.iter().find(|(x, _)| x == k).map(|(_, v)| v)
    }
    pub fn get_mut(&mut self, k: &K) -> Option<&mut V> {
        self.0.iter_mut().find(|(x, _)| x == k).map(|(_, v)| v)
    }
    pub fn has(&self, k: &K) -> bool {
        self.0.iter().any(|(x, _)| x == k)
    }
    pub fn set(&mut self, k: K, v: V) {
        match self.get_mut(&k) {
            Some(slot) => *slot = v,
            None => self.0.push((k, v)),
        }
    }
    pub fn delete(&mut self, k: &K) {
        self.0.retain(|(x, _)| x != k);
    }
    pub fn len(&self) -> usize {
        self.0.len()
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn clear(&mut self) {
        self.0.clear();
    }
}

/* ------------------------------------------------------------------ *
 *  Tipos
 * ------------------------------------------------------------------ */

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DetectedNote {
    pub midi: i32,
    pub frequency: f64,
    pub cents: f64,
    pub strength: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChordCandidate {
    pub root: i32,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub bass: Option<i32>,
    pub score: f64,
    pub confidence: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameAnalysis {
    pub rms: f64,
    pub rms_short: f64,
    pub tuning_cents: f64,
    pub notes: Vec<DetectedNote>,
    pub chroma: Vec<f64>,
    pub all_midis: Vec<i32>,
    pub attack_offset_ms: f64,
    pub attack_rise: f64,
    pub candidates: Vec<ChordCandidate>,
    #[serde(default)]
    pub lowest_note: Option<i32>,
    #[serde(default)]
    pub pitch: Option<PitchEstimate>,
    #[serde(default)]
    pub new_note: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distortion: Option<f64>,
}

/// Decide qué acordes se pueden proponer.
pub type ChordFilter = Arc<dyn Fn(i32, &str) -> bool + Send + Sync>;

const BASIC_TYPES: &[&str] = &["major", "minor", "dominant7", "minor7", "major7", "sus2", "sus4", "power"];

/// `basicChordsFilter`.
pub fn basic_chords_filter(_root: i32, kind: &str) -> bool {
    BASIC_TYPES.contains(&kind)
}

/// `basicChordsFilter` como `ChordFilter`.
pub fn basic_chords_filter_fn() -> ChordFilter {
    Arc::new(basic_chords_filter)
}

/// `keyChordsFilter(k)`.
pub fn key_chords_filter(k: &Key) -> ChordFilter {
    let mut allowed: HashSet<(i32, String)> = HashSet::new();
    let mut degrees: HashSet<i32> = HashSet::new();
    for c in diatonic_chords(k, false).iter().chain(diatonic_chords(k, true).iter()) {
        allowed.insert((chroma(&c.root), c.kind.clone()));
        degrees.insert(chroma(&c.root));
    }
    Arc::new(move |root, kind| {
        allowed.contains(&(root, kind.to_string())) || (degrees.contains(&root) && (kind == "power" || kind == "sus2" || kind == "sus4"))
    })
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeOptions {
    #[serde(default)]
    pub key: Option<Key>,
    #[serde(skip)]
    pub filter: Option<ChordFilter>,
    #[serde(default)]
    pub silence_rms: Option<f64>,
    #[serde(default)]
    pub instrument: Option<ListenInstrument>,
    #[serde(default)]
    pub tuning_cents: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ListenInstrument {
    Electric,
    Acoustic,
    Bass,
    Ukulele,
    Charango,
    Violin,
    Piano,
    Drums,
    /// Cualquier otro texto: en TS cae en la guitarra.
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListenProfile {
    pub label: &'static str,
    pub min_midi: i32,
    pub max_midi: i32,
    pub max_notes: usize,
    pub min_freq: f64,
    pub pitch: PitchRange,
    pub reentrant: bool,
    pub stretch: f64,
    pub pitched: bool,
    pub series_harmonics: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harmonic_decay: Option<f64>,
    pub power_chords: bool,
    pub min_chord_notes: usize,
}

const GUITAR_PROFILE: ListenProfile = ListenProfile {
    label: "Guitarra eléctrica",
    min_midi: 38,
    max_midi: 88,
    max_notes: 6,
    min_freq: 65.0,
    pitch: PitchRange { min_hz: 64.0, max_hz: 1400.0, window_seconds: 0.0215 },
    reentrant: false,
    stretch: 0.3,
    pitched: true,
    series_harmonics: 8,
    harmonic_decay: None,
    power_chords: true,
    min_chord_notes: 2,
};

/// `LISTEN_PROFILES`, en el orden de TS.
pub static LISTEN_PROFILES: [(ListenInstrument, &str, ListenProfile); 8] = [
    (ListenInstrument::Electric, "electric", GUITAR_PROFILE),
    (ListenInstrument::Acoustic, "acoustic", ListenProfile { label: "Guitarra acústica", ..GUITAR_PROFILE }),
    (
        ListenInstrument::Bass,
        "bass",
        ListenProfile {
            label: "Bajo",
            min_midi: 28,
            max_midi: 67,
            max_notes: 4,
            min_freq: 38.0,
            pitch: PitchRange { min_hz: 38.0, max_hz: 450.0, window_seconds: 0.05 },
            reentrant: false,
            stretch: 0.3,
            pitched: true,
            series_harmonics: 5,
            harmonic_decay: None,
            power_chords: true,
            min_chord_notes: 3,
        },
    ),
    (
        ListenInstrument::Ukulele,
        "ukulele",
        ListenProfile {
            label: "Ukelele",
            min_midi: 55,
            max_midi: 84,
            max_notes: 4,
            min_freq: 180.0,
            pitch: PitchRange { min_hz: 190.0, max_hz: 1400.0, window_seconds: 0.0215 },
            reentrant: true,
            stretch: 0.3,
            pitched: true,
            series_harmonics: 6,
            harmonic_decay: Some(1.5),
            power_chords: false,
            min_chord_notes: 2,
        },
    ),
    (
        ListenInstrument::Charango,
        "charango",
        ListenProfile {
            label: "Charango",
            min_midi: 64,
            max_midi: 93,
            max_notes: 5,
            min_freq: 300.0,
            pitch: PitchRange { min_hz: 310.0, max_hz: 1900.0, window_seconds: 0.0215 },
            reentrant: true,
            stretch: 0.3,
            pitched: true,
            series_harmonics: 6,
            harmonic_decay: Some(1.5),
            power_chords: false,
            min_chord_notes: 2,
        },
    ),
    (
        ListenInstrument::Violin,
        "violin",
        ListenProfile {
            label: "Violín",
            min_midi: 55,
            max_midi: 100,
            max_notes: 3,
            min_freq: 180.0,
            pitch: PitchRange { min_hz: 190.0, max_hz: 3200.0, window_seconds: 0.0215 },
            reentrant: false,
            stretch: 0.3,
            pitched: true,
            series_harmonics: 6,
            harmonic_decay: Some(1.0),
            power_chords: true,
            min_chord_notes: 2,
        },
    ),
    (
        ListenInstrument::Piano,
        "piano",
        ListenProfile {
            label: "Piano",
            min_midi: 24,
            max_midi: 100,
            max_notes: 10,
            min_freq: 30.0,
            pitch: PitchRange { min_hz: 31.0, max_hz: 2700.0, window_seconds: 0.045 },
            reentrant: false,
            stretch: 0.9,
            pitched: true,
            series_harmonics: 5,
            harmonic_decay: Some(1.0),
            power_chords: true,
            min_chord_notes: 2,
        },
    ),
    (ListenInstrument::Drums, "drums", ListenProfile { label: "Batería", pitched: false, ..GUITAR_PROFILE }),
];

/// `profileOf(instrument)`.
pub fn profile_of(instrument: Option<ListenInstrument>) -> &'static ListenProfile {
    let i = instrument.unwrap_or(ListenInstrument::Electric);
    LISTEN_PROFILES.iter().find(|(x, _, _)| *x == i).map(|(_, _, p)| p).unwrap_or(&LISTEN_PROFILES[0].2)
}

fn with_profile(filter: Option<&ChordFilter>, profile: &ListenProfile) -> Option<ChordFilter> {
    if profile.power_chords {
        return filter.cloned();
    }
    let inner = filter.cloned();
    Some(Arc::new(move |root, kind| kind != "power" && inner.as_ref().is_none_or(|f| f(root, kind))))
}

const MAX_FREQ: f64 = 5000.0;
const SHORT_WINDOW: usize = 1024;
const DEFAULT_SILENCE_RMS: f64 = 0.0008;

/* ------------------------------------------------------------------ *
 *  FFT
 * ------------------------------------------------------------------ */

struct Fft {
    size: usize,
    cos: Vec<f64>,
    sin: Vec<f64>,
    rev: Vec<usize>,
    window: Vec<f64>,
}

impl Fft {
    fn new(size: usize) -> Result<Fft, String> {
        if size < 2 || (size & (size - 1)) != 0 {
            return Err(format!("El tamaño de la FFT debe ser potencia de 2: {size}"));
        }
        let pi = std::f64::consts::PI;
        let mut cos = vec![0.0; size / 2];
        let mut sin = vec![0.0; size / 2];
        for i in 0..size / 2 {
            cos[i] = ((2.0 * pi * i as f64) / size as f64).cos();
            sin[i] = ((2.0 * pi * i as f64) / size as f64).sin();
        }
        let bits = size.trailing_zeros();
        let mut rev = vec![0usize; size];
        for (i, r) in rev.iter_mut().enumerate() {
            let mut x = 0usize;
            for b in 0..bits {
                if i & (1 << b) != 0 {
                    x |= 1 << (bits - 1 - b);
                }
            }
            *r = x;
        }
        let window = (0..size).map(|i| 0.5 - 0.5 * ((2.0 * pi * i as f64) / (size - 1) as f64).cos()).collect();
        Ok(Fft { size, cos, sin, rev, window })
    }

    fn magnitudes(&self, samples: &[f64]) -> Vec<f64> {
        let n = self.size;
        let mut re = vec![0.0f64; n];
        let mut im = vec![0.0f64; n];
        for i in 0..n {
            re[self.rev[i]] = at(samples, i as i64) * self.window[i];
        }
        let mut len = 2;
        while len <= n {
            let half = len >> 1;
            let step = n / len;
            let mut start = 0;
            while start < n {
                for j in 0..half {
                    let k = j * step;
                    let a = start + j;
                    let b = a + half;
                    let tr = re[b] * self.cos[k] + im[b] * self.sin[k];
                    let ti = im[b] * self.cos[k] - re[b] * self.sin[k];
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
                start += len;
            }
            len <<= 1;
        }
        (0..n / 2).map(|i| js_hypot(re[i], im[i])).collect()
    }
}

/// `Math.hypot(a, b)` de V8: normaliza por el mayor y suma con Kahan.
pub fn js_hypot(a: f64, b: f64) -> f64 {
    if a.is_infinite() || b.is_infinite() {
        return f64::INFINITY;
    }
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    let (x, y) = (a.abs(), b.abs());
    let max = if y > x { y } else { x };
    if max == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0f64;
    let mut compensation = 0.0f64;
    for v in [x, y] {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

thread_local! {
    static FFT_CACHE: RefCell<HashMap<usize, Rc<Fft>>> = RefCell::new(HashMap::new());
}

fn get_fft(size: usize) -> Result<Rc<Fft>, String> {
    if let Some(f) = FFT_CACHE.with(|c| c.borrow().get(&size).cloned()) {
        return Ok(f);
    }
    let f = Rc::new(Fft::new(size)?);
    FFT_CACHE.with(|c| c.borrow_mut().insert(size, f.clone()));
    Ok(f)
}

/// `magnitudeSpectrum(samples)`: magnitudes con ventana de Hann; el largo debe ser potencia de 2.
pub fn magnitude_spectrum(samples: &[f64]) -> Result<Vec<f64>, String> {
    Ok(get_fft(samples.len())?.magnitudes(samples))
}

/* ------------------------------------------------------------------ *
 *  Picos espectrales
 * ------------------------------------------------------------------ */

#[derive(Clone, Copy, Debug)]
struct Peak {
    freq: f64,
    amp: f64,
    raw: f64,
}

fn find_peaks(mags: &[f64], sample_rate: f64, fft_size: usize, min_freq: f64) -> Vec<Peak> {
    let bin_hz = sample_rate / fft_size as f64;
    let lo = 2f64.max((min_freq / bin_hz).floor()) as i64;
    let hi = ((mags.len() as f64 - 2.0).min((MAX_FREQ / bin_hz).ceil())) as i64;
    let mut max = 0.0;
    for i in lo..=hi {
        let m = at(mags, i);
        if m > max {
            max = m;
        }
    }
    if max <= 0.0 {
        return vec![];
    }
    let floor = max * 0.004;
    let mut peaks = Vec::new();
    for i in lo..=hi {
        let m = at(mags, i);
        let prev = at(mags, i - 1);
        let next = at(mags, i + 1);
        if m < floor || m < prev || m <= next {
            continue;
        }
        let a = (prev + 1e-12).ln();
        let b = (m + 1e-12).ln();
        let c = (next + 1e-12).ln();
        let denom = a - 2.0 * b + c;
        let d = if denom == 0.0 { 0.0 } else { (0.5 * (a - c)) / denom };
        let amp = (b - 0.25 * (a - c) * d).exp() / max;
        peaks.push(Peak { freq: (i as f64 + d) * bin_hz, amp: amp.sqrt(), raw: amp });
    }
    peaks
}

fn midi_to_freq(midi: f64, tuning_cents: f64) -> f64 {
    440.0 * 2f64.powf((midi - 69.0 + tuning_cents / 100.0) / 12.0)
}

fn freq_to_midi_float(f: f64) -> f64 {
    69.0 + 12.0 * (f / 440.0).log2()
}

fn lower_bound(peaks: &[Peak], lo: f64) -> usize {
    let (mut l, mut r) = (0usize, peaks.len());
    while l < r {
        let mid = (l + r) >> 1;
        if peaks[mid].freq < lo {
            l = mid + 1;
        } else {
            r = mid;
        }
    }
    l
}

/// Pico más fuerte en torno a `freq` (índice).
fn peak_near(peaks: &[Peak], freq: f64, tolerance_cents: f64) -> Option<usize> {
    let ratio = 2f64.powf(tolerance_cents / 1200.0);
    let lo = freq / ratio;
    let hi = freq * ratio;
    let mut best: Option<usize> = None;
    let mut i = lower_bound(peaks, lo);
    while i < peaks.len() && peaks[i].freq <= hi {
        if best.is_none_or(|b| peaks[i].raw > peaks[b].raw) {
            best = Some(i);
        }
        i += 1;
    }
    best
}

fn estimate_tuning(peaks: &[Peak]) -> f64 {
    let mut strong: Vec<&Peak> = peaks.iter().filter(|p| p.freq < 1200.0).collect();
    strong.sort_by(|a, b| b.raw.partial_cmp(&a.raw).unwrap_or(std::cmp::Ordering::Equal));
    strong.truncate(10);
    let (mut x, mut y) = (0.0f64, 0.0f64);
    for p in strong {
        let m = freq_to_midi_float(p.freq);
        let angle = 2.0 * std::f64::consts::PI * (m - js_round(m));
        x += angle.cos() * p.raw;
        y += angle.sin() * p.raw;
    }
    if x == 0.0 && y == 0.0 {
        return 0.0;
    }
    (y.atan2(x) / (2.0 * std::f64::consts::PI)) * 100.0
}

/* ------------------------------------------------------------------ *
 *  Estimación polifónica
 * ------------------------------------------------------------------ */

const NOTE_TOLERANCE_CENTS: f64 = 25.0;
const MAX_SEARCH_NOTES: usize = 8;
const SERIES_HARMONICS: i32 = 10;
const NOTE_MIN_SALIENCE: f64 = 0.45;
const WELL_FORMED_SALIENCE: f64 = 0.12;
const WELL_FORMED_FUNDAMENTAL: f64 = 0.2;
const WELL_FORMED_COVERAGE: f64 = 0.66;
const MIN_FUNDAMENTAL_RATIO: f64 = 0.25;
const OCTAVE_FLOOR: f64 = 0.25;
const PARTIAL_FLOOR: f64 = 0.12;
const SERIES_MATCH_CENTS: f64 = 30.0;
const HARMONIC_MODEL_MARGIN: f64 = 1.3;
const OWN_RESIDUAL: f64 = 0.4;
const CHORD_NOTE_STRENGTH: f64 = 0.25;

#[derive(Clone, Debug)]
struct FoundNote {
    midi: i32,
    freq: f64,
    amp: f64,
    salience: f64,
    own: bool,
}

fn partial_at(peaks: &[Peak], residual: &[f64], freq: f64, h: i32, stretch: f64) -> i64 {
    let hh = (h * h) as f64;
    let tolerance = SERIES_MATCH_CENTS + stretch * hh;
    let ratio = 2f64.powf(tolerance / 1200.0);
    let lo = freq / ratio;
    let hi = freq * ratio * 2f64.powf((stretch * hh) / 1200.0);
    let mut best: i64 = -1;
    let mut i = lower_bound(peaks, lo);
    while i < peaks.len() && peaks[i].freq <= hi {
        if best < 0 || residual[i] > residual[best as usize] {
            best = i as i64;
        }
        i += 1;
    }
    best
}

struct Best {
    midi: i32,
    freq: f64,
    salience: f64,
    series: Vec<i64>,
    fundamental: f64,
    coverage: f64,
    own_fundamental: bool,
}

fn estimate_notes(peaks: &[Peak], tuning_cents: f64, all_midis: &mut Vec<i32>, profile: &ListenProfile) -> Vec<DetectedNote> {
    let (min_midi, max_midi, stretch, decay) = (profile.min_midi, profile.max_midi, profile.stretch, profile.harmonic_decay);
    let search_notes = MAX_SEARCH_NOTES.max(profile.max_notes + 2);
    if peaks.is_empty() {
        return vec![];
    }
    let mut residual: Vec<f64> = peaks.iter().map(|p| p.amp).collect();
    let mut claimed = vec![false; peaks.len()];
    let mut found: Vec<FoundNote> = Vec::new();
    let mut first_salience = 0.0;
    let mut timbre: Option<Vec<f64>> = None;
    let mut rejected: HashSet<i32> = HashSet::new();

    let mut attempts = 0;
    while found.len() < search_notes && attempts < search_notes * 3 {
        attempts += 1;
        let mut best: Option<Best> = None;
        for m in min_midi..=max_midi {
            if rejected.contains(&m) || found.iter().any(|n| n.midi == m) {
                continue;
            }
            let first = peak_near(peaks, midi_to_freq(m as f64, tuning_cents), NOTE_TOLERANCE_CENTS);
            let f = match first {
                Some(i) => peaks[i].freq,
                None => midi_to_freq(m as f64, tuning_cents),
            };
            let mut series: Vec<i64> = Vec::new();
            let mut salience = 0.0;
            let mut levels: Vec<f64> = Vec::new();
            let mut h = 1;
            while h <= SERIES_HARMONICS && f * (h as f64) < MAX_FREQ {
                let a = partial_at(peaks, &residual, f * h as f64, h, stretch);
                let value = if a >= 0 { residual[a as usize] } else { 0.0 };
                series.push(a);
                levels.push(value);
                salience += value / (h as f64).sqrt();
                h += 1;
            }
            let fundamental = levels.first().copied().unwrap_or(0.0);
            let second = levels.get(1).copied().unwrap_or(0.0);
            let third = levels.get(2).copied().unwrap_or(0.0);
            if fundamental < PARTIAL_FLOOR && !(second >= PARTIAL_FLOOR && third >= PARTIAL_FLOOR) {
                continue;
            }
            if fundamental < second * MIN_FUNDAMENTAL_RATIO {
                continue;
            }
            let mut considered = 0;
            let mut low_present = 0;
            let first_at = series.first().copied().unwrap_or(-1);
            let reference = js_max(if first_at >= 0 { peaks[first_at as usize].amp } else { 0.0 }, second);
            let skip_coverage = timbre.is_none() && fundamental >= WELL_FORMED_FUNDAMENTAL;
            if !skip_coverage {
                for h in 2..=6.min(levels.len()) {
                    let expected = match decay {
                        Some(dc) => reference * (1.0 / h as f64).powf(dc),
                        None => match &timbre {
                            Some(t) => reference * t.get(h - 1).copied().unwrap_or(0.0),
                            None => PARTIAL_FLOOR,
                        },
                    };
                    if expected < PARTIAL_FLOOR {
                        continue;
                    }
                    considered += 1;
                    let a = series[h - 1];
                    if a >= 0 && peaks[a as usize].amp >= PARTIAL_FLOOR {
                        low_present += 1;
                    }
                }
            }
            if (low_present as f64) < (considered as f64 / 2.0).ceil() {
                continue;
            }
            if best.as_ref().is_none_or(|b| salience > b.salience) {
                let s0 = first_at;
                let own_fundamental = s0 >= 0 && (!claimed[s0 as usize] || (decay.is_some() && residual[s0 as usize] >= peaks[s0 as usize].amp * OWN_RESIDUAL));
                best = Some(Best {
                    midi: m,
                    freq: f,
                    salience,
                    series,
                    fundamental,
                    coverage: if considered > 0 { low_present as f64 / considered as f64 } else { 1.0 },
                    own_fundamental,
                });
            }
        }
        let Some(best) = best else { break };
        if found.is_empty() {
            first_salience = best.salience;
        }
        let clear = best.salience >= first_salience * NOTE_MIN_SALIENCE;
        let well_formed = best.own_fundamental
            && best.salience >= first_salience * WELL_FORMED_SALIENCE
            && best.fundamental >= WELL_FORMED_FUNDAMENTAL
            && best.coverage >= WELL_FORMED_COVERAGE;
        if !clear && !well_formed {
            rejected.insert(best.midi);
            continue;
        }
        found.push(FoundNote { midi: best.midi, freq: best.freq, amp: best.fundamental, salience: best.salience, own: best.own_fundamental });
        all_midis.push(best.midi);

        for below in [best.freq / 2.0, best.freq / 4.0] {
            if below < midi_to_freq(min_midi as f64, tuning_cents) * 0.97 {
                break;
            }
            let mut h = 3;
            while h <= SERIES_HARMONICS && below * (h as f64) < MAX_FREQ {
                let a = partial_at(peaks, &residual, below * h as f64, h, stretch);
                if a >= 0 {
                    claimed[a as usize] = true;
                }
                h += 2;
            }
        }

        let levels: Vec<f64> = best.series.iter().map(|&a| if a >= 0 { residual[a as usize] } else { 0.0 }).collect();
        if timbre.is_none() {
            let strongest = js_max_of([levels[0], levels.get(1).copied().unwrap_or(0.0), 1e-9]);
            timbre = Some(levels.iter().map(|&v| js_min(1.2, v / strongest)).collect());
        }
        for (i, &a) in best.series.iter().enumerate() {
            if a < 0 {
                continue;
            }
            let a = a as usize;
            claimed[a] = true;
            let mut neighbours = Vec::new();
            if i > 0 {
                neighbours.push(levels[i - 1]);
            }
            if let Some(&v) = levels.get(i + 1) {
                neighbours.push(v);
            }
            let mut envelope = if i == 0 { levels[0] } else { js_max_of(neighbours) * 1.1 };
            if i > 0 {
                if let Some(hd) = profile.harmonic_decay {
                    let mut model = 0.0;
                    for k in 0..i.min(2) {
                        model = js_max(model, levels[k] * ((k as f64 + 1.0) / (i as f64 + 1.0)).powf(hd));
                    }
                    envelope = js_min(envelope, model * HARMONIC_MODEL_MARGIN);
                }
            }
            residual[a] = js_max(0.0, residual[a] - envelope);
        }
    }

    // Octavas de notas ya encontradas.
    let mut classes: HashMap<i32, i32> = HashMap::new();
    for n in &found {
        let pc = pc_of(n.midi);
        let cur = classes.get(&pc).copied().unwrap_or(i32::MAX);
        classes.insert(pc, cur.min(n.midi));
    }
    for m in min_midi..=max_midi {
        let Some(&lowest) = classes.get(&pc_of(m)) else { continue };
        if m <= lowest || all_midis.contains(&m) {
            continue;
        }
        if let Some(p) = peak_near(peaks, midi_to_freq(m as f64, tuning_cents), NOTE_TOLERANCE_CENTS) {
            if peaks[p].amp >= OCTAVE_FLOOR {
                all_midis.push(m);
            }
        }
    }
    all_midis.sort();

    let mut sorted = found.clone();
    sorted.sort_by_key(|n| n.midi);
    let mut by_class: OrderedMap<i32, FoundNote> = OrderedMap::new();
    for n in sorted {
        let pc = pc_of(n.midi);
        if let Some(seen) = by_class.get_mut(&pc) {
            seen.salience = js_max(seen.salience, n.salience);
        } else {
            by_class.set(pc, n);
        }
    }
    let mut notes: Vec<FoundNote> = by_class.0.into_iter().map(|(_, v)| v).collect();
    notes.sort_by(|a, b| b.salience.partial_cmp(&a.salience).unwrap_or(std::cmp::Ordering::Equal));
    notes.truncate(profile.max_notes);
    let top = match notes.first() {
        Some(n) if n.salience != 0.0 && !n.salience.is_nan() => n.salience,
        _ => 1.0,
    };
    let loudest = js_max(js_max_of(notes.iter().map(|n| n.amp)), 1e-9);
    let mut out: Vec<DetectedNote> = notes
        .iter()
        .map(|n| {
            let s = js_max(n.salience / top, if n.own { n.amp / loudest } else { 0.0 });
            DetectedNote { midi: n.midi, frequency: n.freq, cents: (freq_to_midi_float(n.freq) - n.midi as f64) * 100.0, strength: s * s }
        })
        .collect();
    out.sort_by_key(|n| n.midi);
    out
}

/* ------------------------------------------------------------------ *
 *  Espectro completo
 * ------------------------------------------------------------------ */

fn spectral_chroma(peaks: &[Peak], tuning_cents: f64) -> Vec<f64> {
    let mut c = vec![0.0f64; 12];
    for p in peaks {
        if p.freq > 2200.0 {
            continue;
        }
        let m = freq_to_midi_float(p.freq) - tuning_cents / 100.0;
        let nearest = js_round(m);
        if (m - nearest).abs() > 0.4 {
            continue;
        }
        let pc = pc_of(nearest as i32) as usize;
        c[pc] += p.amp;
    }
    let max = js_max_of(c.iter().copied());
    if max > 0.0 {
        c.iter().map(|x| x / max).collect()
    } else {
        c
    }
}

const HARMONIC_PROFILE: [(i32, f64); 8] = [(0, 1.0), (0, 0.7), (7, 0.5), (0, 0.4), (4, 0.3), (7, 0.25), (10, 0.1), (0, 0.15)];

fn cosine(a: &[f64], b: &[f64]) -> f64 {
    let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
    for i in 0..12 {
        let (x, y) = (at(a, i), at(b, i));
        ab += x * y;
        aa += x * x;
        bb += y * y;
    }
    if aa > 0.0 && bb > 0.0 {
        ab / (aa * bb).sqrt()
    } else {
        0.0
    }
}

/* ------------------------------------------------------------------ *
 *  Identificación de acordes
 * ------------------------------------------------------------------ */

struct ChordTemplate {
    kind: &'static str,
    semis: Vec<i32>,
    weights: Vec<f64>,
    profile: Vec<f64>,
}

static DETECTABLE_TYPES: LazyLock<Vec<&'static str>> =
    LazyLock::new(|| CHORD_TYPES.iter().map(|d| d.key).filter(|t| *t != "dominant11" && *t != "dominant13").collect());

const SLASH_FRIENDLY: &[&str] = &["major", "minor", "dominant7", "minor7", "major7", "diminished", "diminished7", "halfDiminished7", "augmented"];

fn slash_bass_type(t: &str) -> bool {
    DETECTABLE_TYPES.contains(&t) && !SLASH_FRIENDLY.contains(&t)
}

static TEMPLATES: LazyLock<Vec<ChordTemplate>> = LazyLock::new(|| {
    let c_note = Note { letter: Letter::C, accidental: 0, octave: None };
    DETECTABLE_TYPES
        .iter()
        .map(|&kind| {
            let semis: Vec<i32> = chord(&c_note, kind).expect("tipo de acorde").notes.iter().map(chroma).collect();
            let weights: Vec<f64> = if kind == "power" {
                vec![1.0, 0.7]
            } else {
                (0..semis.len()).map(|i| [1.0, 1.0, 0.55, 1.0, 0.8].get(i).copied().unwrap_or(0.7)).collect()
            };
            let mut profile = vec![0.0f64; 12];
            for &s in &semis {
                for (offset, w) in HARMONIC_PROFILE {
                    profile[((s + offset) % 12) as usize] += w;
                }
            }
            ChordTemplate { kind, semis, weights, profile }
        })
        .collect()
});

const SPECTRAL_WEIGHT: f64 = 5.0;
const BASS_MIN_STRENGTH: f64 = 0.15;
const ROOT_MIN_WEIGHT: f64 = 0.5;

fn note_weight(strength: f64) -> f64 {
    0.4 + 0.6 * strength
}

const EXTENSION_MIN_WEIGHT: f64 = 0.68;
const DOMINANT7_MIN_WEIGHT: f64 = 0.56;
const ADDED_ROOT_TYPES: &[&str] = &["minor7", "major7"];
const NO_BASS: i32 = -1;

fn pitch_class_weights(notes: &[DetectedNote]) -> Vec<f64> {
    let mut w = vec![0.0f64; 12];
    for n in notes {
        let pc = pc_of(n.midi) as usize;
        w[pc] = js_max(w[pc], note_weight(n.strength));
    }
    w
}

fn lowest_sounding_note(notes: &[DetectedNote]) -> Option<i32> {
    notes.iter().find(|n| n.strength >= BASS_MIN_STRENGTH).or(notes.first()).map(|n| n.midi)
}

fn identify_chords(
    notes: &[DetectedNote],
    spectrum: &[f64],
    k: Option<&Key>,
    filter: Option<&ChordFilter>,
    distortion: f64,
    profile: &ListenProfile,
) -> Vec<ChordCandidate> {
    let Some(lowest) = lowest_sounding_note(notes) else { return vec![] };
    let classes: HashSet<i32> = notes.iter().map(|n| pc_of(n.midi)).collect();
    if classes.len() < profile.min_chord_notes {
        return vec![];
    }
    identify_from_weights(&pitch_class_weights(notes), if profile.reentrant { NO_BASS } else { pc_of(lowest) }, spectrum, k, filter, distortion)
}

const CLEAN_CREST_DB: f64 = 9.0;
const DISTORTED_CREST_DB: f64 = 5.0;
const DISTORTED_EXTENSION_MIN_WEIGHT: f64 = 0.85;

fn distortion_of(samples: &[f64], rms: f64) -> f64 {
    let mut peak = 0.0;
    for &s in samples {
        peak = js_max(peak, s.abs());
    }
    let crest_db = 20.0 * (peak / (if rms != 0.0 && !rms.is_nan() { rms } else { 1e-9 })).log10();
    js_min(1.0, js_max(0.0, (CLEAN_CREST_DB - crest_db) / (CLEAN_CREST_DB - DISTORTED_CREST_DB)))
}

fn identify_from_weights(
    weights: &[f64],
    bass: i32,
    spectrum: &[f64],
    k: Option<&Key>,
    filter: Option<&ChordFilter>,
    distortion: f64,
) -> Vec<ChordCandidate> {
    let extension_min = EXTENSION_MIN_WEIGHT + (DISTORTED_EXTENSION_MIN_WEIGHT - EXTENSION_MIN_WEIGHT) * distortion;
    let dominant7_min = DOMINANT7_MIN_WEIGHT + (DISTORTED_EXTENSION_MIN_WEIGHT - DOMINANT7_MIN_WEIGHT) * distortion;
    let sounding = weights.iter().filter(|&&x| x > 0.0).count();
    if sounding < 2 {
        return vec![];
    }
    let total: f64 = weights.iter().fold(0.0, |a, b| a + b);

    let mut diatonic: HashSet<(i32, String)> = HashSet::new();
    if let Some(k) = k {
        for c in diatonic_chords(k, false).iter().chain(diatonic_chords(k, true).iter()) {
            diatonic.insert((chroma(&c.root), c.kind.clone()));
        }
    }
    let w = |pc: i32| at(weights, pc as i64);

    let mut out: Vec<ChordCandidate> = Vec::new();
    for root in 0..12 {
        if w(root) == 0.0 {
            continue;
        }
        for t in TEMPLATES.iter() {
            if let Some(f) = filter {
                if !f(root, t.kind) {
                    continue;
                }
            }
            let mut in_chord: Vec<i32> = Vec::new();
            let mut score = 0.0;
            for (i, &s) in t.semis.iter().enumerate() {
                let pc = (root + s) % 12;
                if !in_chord.contains(&pc) {
                    in_chord.push(pc);
                }
                let wv = w(pc);
                let needs_clarity = i >= 3
                    || (i == 1 && (t.kind == "sus2" || t.kind == "sus4"))
                    || (i == 0 && ADDED_ROOT_TYPES.contains(&t.kind) && bass != root);
                let min_weight = if i == 3 && t.kind == "dominant7" { dominant7_min } else { extension_min };
                if needs_clarity && wv < min_weight {
                    score -= t.weights[i] * 0.75;
                } else {
                    score += t.weights[i] * wv - t.weights[i] * 0.75 * (1.0 - wv);
                }
            }
            let mut outside = 0.0;
            let mut outside_penalty = 0.0;
            for pc in 0..12 {
                if in_chord.contains(&pc) {
                    continue;
                }
                let wv = w(pc);
                outside += wv;
                outside_penalty += if wv < extension_min { wv * 0.35 } else { wv * 1.1 };
            }
            score -= outside_penalty;
            score -= 0.03 * t.semis.len() as f64;
            if w(root) < ROOT_MIN_WEIGHT {
                score -= 0.9;
            }
            if bass == NO_BASS {
            } else if bass == root {
                score += 0.65;
            } else if in_chord.contains(&bass) {
                score += if slash_bass_type(t.kind) { -0.3 } else { 0.1 };
            } else {
                score -= 0.4;
            }
            if diatonic.contains(&(root, t.kind.to_string())) {
                score += 0.12;
            }
            let expected: Vec<f64> = (0..12).map(|pc| t.profile[((pc - root + 12) % 12) as usize]).collect();
            score += SPECTRAL_WEIGHT * cosine(spectrum, &expected);

            out.push(ChordCandidate {
                root,
                kind: t.kind.to_string(),
                bass: if bass != root && in_chord.contains(&bass) { Some(bass) } else { None },
                score,
                confidence: (total - outside) / total,
            });
        }
    }

    out.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    let margin = if out.len() > 1 { out[0].score - out[1].score } else { 1.0 };
    if let Some(first) = out.first_mut() {
        first.confidence *= js_min(1.0, 0.55 + margin);
    }
    out.truncate(6);
    out
}

/* ------------------------------------------------------------------ *
 *  API de análisis
 * ------------------------------------------------------------------ */

/// `recommendedFrameSize(sampleRate)`.
pub fn recommended_frame_size(sample_rate: f64) -> usize {
    if sample_rate > 60000.0 {
        32768
    } else {
        16384
    }
}

fn rms_of(samples: &[f64], from: usize, to: usize) -> f64 {
    let mut sum = 0.0;
    for &s in &samples[from..to] {
        sum += s * s;
    }
    (sum / (to.saturating_sub(from)).max(1) as f64).sqrt()
}

fn locate_attack(samples: &[f64], sample_rate: f64) -> (f64, f64) {
    let hop = 1f64.max(js_round(sample_rate * 0.005)) as i64;
    let window = js_round(sample_rate * 0.015) as i64;
    let span = js_round(sample_rate * 0.12) as i64;
    let end = samples.len() as i64;
    let energy = |from: i64| {
        let mut sum = 0.0;
        for i in from..from + window {
            let s = at(samples, i);
            sum += s * s;
        }
        sum
    };
    let mut best = 0.0;
    let mut best_at = end;
    let mut p = end - span;
    while p + window <= end {
        if p - window >= 0 {
            let rise = energy(p) / (energy(p - window) + 1e-9);
            if rise > best {
                best = rise;
                best_at = p;
            }
        }
        p += hop;
    }
    ((((end - best_at) as f64) / sample_rate) * 1000.0, best)
}

#[derive(Clone, Default, Deserialize)]
pub struct PitchWeightsOptions {
    #[serde(default)]
    pub key: Option<Key>,
    #[serde(skip)]
    pub filter: Option<ChordFilter>,
}

/// `chordFromPitchWeights(weights, bass, options)`.
pub fn chord_from_pitch_weights(weights: &[f64], bass: Option<i32>, options: &PitchWeightsOptions) -> Option<ChordCandidate> {
    let max = js_max_of(weights.iter().copied());
    if !(max > 0.0) {
        return None;
    }
    let normalized: Vec<f64> = weights.iter().map(|&w| if w > 0.0 { note_weight(w / max) } else { 0.0 }).collect();
    let spectrum: Vec<f64> = weights.iter().map(|&w| w / max).collect();
    identify_from_weights(&normalized, bass.unwrap_or(NO_BASS), &spectrum, options.key.as_ref(), options.filter.as_ref(), 0.0).into_iter().next()
}

/// `analyzeFrame(samples, sampleRate, options)`. Falla (como TS) si el tamaño no es potencia de 2.
pub fn analyze_frame(samples: &[f64], sample_rate: f64, options: &AnalyzeOptions) -> Result<FrameAnalysis, String> {
    let size = samples.len();
    let rms = rms_of(samples, 0, size);
    let rms_short = rms_of(samples, size.saturating_sub(SHORT_WINDOW), size);
    let silent = FrameAnalysis {
        rms,
        rms_short,
        tuning_cents: 0.0,
        notes: vec![],
        chroma: vec![0.0; 12],
        all_midis: vec![],
        attack_offset_ms: 0.0,
        attack_rise: 0.0,
        candidates: vec![],
        lowest_note: None,
        pitch: None,
        new_note: None,
        distortion: None,
    };
    if rms < options.silence_rms.unwrap_or(DEFAULT_SILENCE_RMS) {
        return Ok(silent);
    }
    let profile = profile_of(options.instrument);
    let filter = with_profile(options.filter.as_ref(), profile);
    let peaks = find_peaks(&get_fft(size)?.magnitudes(samples), sample_rate, size, profile.min_freq);
    if peaks.is_empty() {
        return Ok(silent);
    }
    let tuning_cents = options.tuning_cents.unwrap_or_else(|| estimate_tuning(&peaks));
    let mut all_midis = Vec::new();
    let notes = estimate_notes(&peaks, tuning_cents, &mut all_midis, profile);
    let spectrum = spectral_chroma(&peaks, tuning_cents);
    let (attack_offset_ms, attack_rise) = locate_attack(samples, sample_rate);
    let distortion = distortion_of(samples, rms);
    let (mut pitch, new_note) = listen_to_recent_audio(samples, sample_rate, profile)?;
    if profile.harmonic_decay.is_some() {
        let strong: HashSet<i32> = notes.iter().filter(|n| n.strength >= CHORD_NOTE_STRENGTH).map(|n| pc_of(n.midi)).collect();
        if strong.len() >= 3 {
            pitch = None;
        }
    }
    let candidates = identify_chords(&notes, &spectrum, options.key.as_ref(), filter.as_ref(), distortion, profile);
    let lowest_note = lowest_sounding_note(&notes);
    Ok(FrameAnalysis {
        rms,
        rms_short,
        tuning_cents,
        notes,
        chroma: spectrum,
        all_midis,
        attack_offset_ms,
        attack_rise,
        candidates,
        lowest_note,
        pitch,
        new_note,
        distortion: Some(distortion),
    })
}

/// `soloNote(frame)`: la nota exacta si lo que suena es una sola.
pub fn solo_note(frame: &FrameAnalysis) -> Option<DetectedNote> {
    let p = frame.pitch.as_ref()?;
    if p.clarity < MELODY_MIN_CLARITY {
        return None;
    }
    let only_harmonics = frame.notes.iter().all(|n| {
        let ratio = n.frequency / p.frequency;
        let h = js_round(ratio);
        h >= 1.0 && (1200.0 * (ratio / h).log2()).abs() <= HARMONIC_SERIES_CENTS
    });
    if only_harmonics {
        Some(DetectedNote { midi: p.midi, frequency: p.frequency, cents: p.cents, strength: 1.0 })
    } else {
        None
    }
}

/* ------------------------------------------------------------------ *
 *  Lo que acaba de sonar
 * ------------------------------------------------------------------ */

const HARMONIC_SERIES_CENTS: f64 = 35.0;

fn recent_fft_size(sample_rate: f64) -> usize {
    if sample_rate > 60000.0 {
        8192
    } else {
        4096
    }
}

const NEW_ENERGY_MIN: f64 = 0.08;
const BEATING_MARGIN: f64 = 1.25;
const PARTIAL_PRESENT: f64 = 0.03;
const SERIES_MIN_PRESENT: f64 = 0.7;
const SERIES_MAX_HZ: f64 = 2500.0;

fn recent_magnitudes(samples: &[f64], size: usize, ends_before: usize) -> Result<Option<Vec<f64>>, String> {
    let start = samples.len() as i64 - size as i64 - ends_before as i64;
    if start < 0 {
        return Ok(None);
    }
    let start = start as usize;
    Ok(Some(get_fft(size)?.magnitudes(&samples[start..start + size])))
}

fn has_harmonic_series(frequency: f64, mags: &[f64], bin_hz: f64, harmonics: i32) -> bool {
    let mut levels: Vec<f64> = Vec::new();
    let mut h = 1;
    while h <= harmonics && (h == 1 || frequency * (h as f64) < SERIES_MAX_HZ) {
        let bin = js_round((frequency * h as f64) / bin_hz) as i64;
        if bin + 1 >= mags.len() as i64 {
            break;
        }
        levels.push(js_max_of([at(mags, bin - 1), at(mags, bin), at(mags, bin + 1)]));
        h += 1;
    }
    let mut peak = 0.0;
    for &m in mags {
        if m > peak {
            peak = m;
        }
    }
    if peak == 0.0 {
        return false;
    }
    let present = levels.iter().filter(|&&l| l >= peak * PARTIAL_PRESENT).count();
    present as f64 >= (levels.len() as f64 * SERIES_MIN_PRESENT).ceil()
}

fn find_new_note(now: &[f64], flux: &[f64], sample_rate: f64, size: usize, profile: &ListenProfile) -> Option<i32> {
    let mut new_energy = 0.0;
    let mut energy = 0.0;
    for i in 0..now.len() {
        new_energy += flux[i] * flux[i];
        energy += now[i] * now[i];
    }
    if energy == 0.0 || new_energy / energy < NEW_ENERGY_MIN {
        return None;
    }
    let peaks = find_peaks(flux, sample_rate, size, profile.min_freq);
    let mut best = None;
    let mut best_score = 0.0;
    for m in profile.min_midi..=profile.max_midi {
        let f = midi_to_freq(m as f64, 0.0);
        let mut score = 0.0;
        let mut h = 1;
        while h <= 8 && f * (h as f64) < MAX_FREQ {
            let sq = (h as f64).sqrt();
            match peak_near(&peaks, f * h as f64, 35.0) {
                Some(p) => score += peaks[p].amp / sq,
                None => score -= (if h == 1 { 0.25 } else { 0.12 }) / sq,
            }
            h += 1;
        }
        if score > best_score {
            best_score = score;
            best = Some(m);
        }
    }
    best
}

fn spectral_rise(now: &[f64], before: &[f64]) -> Vec<f64> {
    now.iter().zip(before).map(|(n, b)| js_max(0.0, n - b * BEATING_MARGIN)).collect()
}

fn listen_to_recent_audio(samples: &[f64], sample_rate: f64, profile: &ListenProfile) -> Result<(Option<PitchEstimate>, Option<i32>), String> {
    let size = recent_fft_size(sample_rate) * if profile.min_midi < 36 { 2 } else { 1 };
    let now = recent_magnitudes(samples, size, 0)?;
    let estimate = estimate_pitch(samples, sample_rate, &profile.pitch);
    let Some(now) = now else { return Ok((estimate, None)) };
    let bin_hz = sample_rate / size as f64;
    let mut pitch = estimate.filter(|e| has_harmonic_series(e.frequency, &now, bin_hz, profile.series_harmonics));
    if let Some(p) = pitch {
        if !partial_sounds(p.frequency, &now, bin_hz) && !partial_sounds(p.frequency * 2.0, &now, bin_hz) {
            pitch = None;
        }
    }
    let before = recent_magnitudes(samples, size, size)?;
    let flux = before.map(|b| spectral_rise(&now, &b));
    let new_note = match &flux {
        Some(f) => find_new_note(&now, f, sample_rate, size, profile),
        None => None,
    };
    if new_note.is_none() {
        return Ok((pitch, new_note));
    }
    let pitch_is_new = match (&pitch, &flux) {
        (Some(p), Some(f)) => {
            partial_sounds(p.frequency, f, bin_hz) || (partial_sounds(p.frequency * 2.0, f, bin_hz) && partial_sounds(p.frequency * 3.0, f, bin_hz))
        }
        _ => false,
    };
    if pitch_is_new {
        let p = pitch.unwrap();
        return Ok((pitch, Some(p.midi)));
    }
    Ok((None, new_note))
}

fn partial_sounds(frequency: f64, mags: &[f64], bin_hz: f64) -> bool {
    let bin = js_round(frequency / bin_hz) as i64;
    if bin + 1 >= mags.len() as i64 || bin < 1 {
        return false;
    }
    let mut peak = 0.0;
    for &m in mags {
        if m > peak {
            peak = m;
        }
    }
    js_max_of([at(mags, bin - 1), at(mags, bin), at(mags, bin + 1)]) >= peak * 0.1
}

/* ------------------------------------------------------------------ *
 *  Ortografía y conversión a Chord
 * ------------------------------------------------------------------ */

fn spellings(pc: i32) -> Vec<Note> {
    let n = |letter: Letter, accidental: i32| Note { letter, accidental, octave: None };
    use Letter::*;
    match pc {
        0 => vec![n(C, 0)],
        1 => vec![n(C, 1), n(D, -1)],
        2 => vec![n(D, 0)],
        3 => vec![n(D, 1), n(E, -1)],
        4 => vec![n(E, 0)],
        5 => vec![n(F, 0)],
        6 => vec![n(F, 1), n(G, -1)],
        7 => vec![n(G, 0)],
        8 => vec![n(G, 1), n(A, -1)],
        9 => vec![n(A, 0)],
        10 => vec![n(A, 1), n(B, -1)],
        _ => vec![n(B, 0)],
    }
}

/// `spellPitchClass(pc, k?)`.
pub fn spell_pitch_class(pc: i32, k: Option<&Key>) -> Note {
    let norm = ((pc % 12) + 12) % 12;
    let mut options = spellings(norm);
    let Some(k) = k else { return *options.last().unwrap() };
    if options.len() == 1 {
        return *options.last().unwrap();
    }
    if let Some(n) = key_scale(k).notes.iter().find(|n| chroma(n) == norm) {
        return *n;
    }
    let center = key_signature(k);
    options.sort_by_key(|o| (fifths(o) - center).abs());
    options[0]
}

/// `candidateToChord(c, k?)`.
pub fn candidate_to_chord(c: &ChordCandidate, k: Option<&Key>) -> Result<Chord, String> {
    let built = chord(&spell_pitch_class(c.root, k), &c.kind)?;
    let Some(bass) = c.bass else { return Ok(built) };
    let in_chord = built.notes.iter().find(|n| chroma(n) == bass).copied();
    Ok(with_bass(&built, &in_chord.unwrap_or_else(|| spell_pitch_class(bass, k))))
}

/* ------------------------------------------------------------------ *
 *  Estabilidad en el tiempo y captura
 * ------------------------------------------------------------------ */

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct HeardNote {
    pub pc: i32,
    pub strength: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackerState {
    pub chord: Option<ChordCandidate>,
    pub alternatives: Vec<ChordCandidate>,
    pub commit: Option<ChordCandidate>,
    pub commit_notes: Vec<i32>,
    pub commit_onset_ms: f64,
    pub confirming: f64,
    pub onset: bool,
    pub below_floor: bool,
    pub heard: Vec<HeardNote>,
}

#[derive(Clone, Default, Deserialize)]
pub struct UpdateOptions {
    #[serde(default)]
    pub key: Option<Key>,
    #[serde(skip)]
    pub filter: Option<ChordFilter>,
    #[serde(default)]
    pub instrument: Option<ListenInstrument>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackerOptions {
    #[serde(default)]
    pub vote_ms: Option<f64>,
    #[serde(default)]
    pub commit_ms: Option<f64>,
    #[serde(default)]
    pub new_notes_commit_ms: Option<f64>,
    #[serde(default)]
    pub commit_after_onset_ms: Option<f64>,
}

const FLOOR_WINDOW_MS: f64 = 60000.0;
const FLOOR_SAMPLE_MS: f64 = 400.0;
const SHOWN_HOLD_MS: f64 = 1200.0;
const SPECTRUM_TAU_MS: f64 = 300.0;
const MAX_FLOOR_RMS: f64 = 0.001;
const MIN_COMMIT_RMS: f64 = 0.0032;
const PLAYING_LEVEL_RATIO: f64 = 0.3;
const PLAYING_LEVEL_DECAY: f64 = 0.97;
const MAX_TUNING_DRIFT_CENTS: f64 = 12.0;
const TUNING_HISTORY: usize = 6;
const CALIBRATION_MS: f64 = 450.0;
const SHOW_OVER_FLOOR: f64 = 2.2;
const COMMIT_OVER_FLOOR: f64 = 5.0;
const MIN_COMMIT_CONFIDENCE: f64 = 0.55;
const PRESENCE_TAU_MS: f64 = 200.0;
const PRESENCE_TO_ACTIVATE: f64 = 0.5;
const NOTE_HOLD_MS: f64 = 1500.0;
const NOTE_HOLD_STRUM_MS: f64 = 300.0;
const STRUM_SETTLE_MS: f64 = 180.0;
const ONSET_GRACE_MS: f64 = 1100.0;
const CHALLENGER_MS: f64 = 350.0;
const CHALLENGER_LEVEL_RATIO: f64 = 0.6;
const CONTINUOUS_PLAYING_MS: f64 = 4000.0;
const COMMIT_AFTER_ONSET_MS: f64 = 420.0;
const COMMIT_HOLD_MS: f64 = 700.0;
const ATTACK_MIN_RISE: f64 = 2.5;
const ATTACK_MERGE_MS: f64 = 90.0;
const STRUM_SEARCH_MS: f64 = 950.0;
const STRUM_START_RATIO: f64 = 0.4;

fn label_of(root: i32, kind: &str) -> String {
    format!("{root}:{kind}")
}

fn template_semis(kind: &str) -> &'static [i32] {
    TEMPLATES.iter().find(|x| x.kind == kind).map(|x| x.semis.as_slice()).unwrap_or(&[])
}

fn chord_classes(root: i32, kind: &str) -> HashSet<i32> {
    template_semis(kind).iter().map(|s| (root + s) % 12).collect()
}

fn brings_new_notes(next: &ChordCandidate, previous: Option<&ChordCandidate>) -> bool {
    let Some(previous) = previous else { return true };
    let had = chord_classes(previous.root, &previous.kind);
    template_semis(&next.kind).iter().take(3).any(|s| !had.contains(&((next.root + s) % 12)))
}

#[derive(Clone, Debug)]
struct HeldNote {
    presence: f64,
    active: bool,
    last_seen: f64,
    strength: f64,
    lowest_midi: i32,
}

const PLAY_ATTACK_RISE: f64 = 4.0;
const PLAY_OVER_RECENT: f64 = 4.0;
const PLAY_RECENT_STEP: f64 = 0.05;
const PLAY_RELEASE_RATIO: f64 = 0.04;
const PLAY_WARMUP_FRAMES: u32 = 6;
const PLAY_WARMUP_RMS: f64 = 0.01;

#[derive(Clone, Debug, Default)]
struct PlayingDetector {
    playing: bool,
    peak: f64,
    recent: f64,
    frames: u32,
}

impl PlayingDetector {
    fn reset(&mut self) {
        *self = PlayingDetector::default();
    }

    fn update(&mut self, frame: &FrameAnalysis) -> bool {
        let before = self.recent;
        self.frames += 1;
        self.recent = if self.recent == 0.0 { frame.rms } else { self.recent + (frame.rms - self.recent) * PLAY_RECENT_STEP };
        let warming_up = self.frames <= PLAY_WARMUP_FRAMES;
        let attack = frame.attack_rise >= PLAY_ATTACK_RISE
            && frame.rms_short >= (if warming_up { PLAY_WARMUP_RMS } else { MIN_COMMIT_RMS })
            && (warming_up || frame.rms_short >= before * PLAY_OVER_RECENT);
        if attack || (self.playing && frame.attack_rise >= PLAY_ATTACK_RISE && frame.rms_short >= self.peak * 0.25) {
            self.peak = if self.playing { js_max(self.peak * 0.5, frame.rms) } else { frame.rms };
            self.playing = true;
        } else if self.playing {
            self.peak = js_max(self.peak, frame.rms);
            if frame.rms < self.peak * PLAY_RELEASE_RATIO {
                self.playing = false;
                self.peak = 0.0;
            }
        }
        self.playing
    }
}

#[derive(Clone, Debug)]
struct Attack {
    t: f64,
    rise: f64,
}

/// `ChordTracker`: convierte el flujo de análisis en acordes estables.
#[derive(Clone, Debug)]
pub struct ChordTracker {
    vote_ms: f64,
    commit_ms: f64,
    new_notes_commit_ms: f64,
    commit_after_onset_ms: f64,
    attacks: Vec<Attack>,
    votes: Vec<(f64, Option<ChordCandidate>)>,
    shown: Option<ChordCandidate>,
    shown_since: f64,
    last_committed: Option<ChordCandidate>,
    pending_onset: bool,
    slow_rms: f64,
    last_onset_at: f64,
    settle_at: Option<f64>,
    levels: Vec<(f64, f64)>,
    started_at: Option<f64>,
    commit_level: f64,
    held: OrderedMap<i32, HeldNote>,
    activations: Vec<f64>,
    last_time: Option<f64>,
    spectrum: Vec<f64>,
    last_chord_frame: f64,
    last_level_at: f64,
    playing_level: f64,
    tuning_history: Vec<f64>,
    armed: bool,
    last_commit_at: f64,
    heard_midis: BTreeSet<i32>,
    playing_detector: PlayingDetector,
    challenger: Option<(String, f64)>,
    shown_level: f64,
    distortion: f64,
}

impl Default for ChordTracker {
    fn default() -> Self {
        ChordTracker::new(TrackerOptions::default())
    }
}

impl ChordTracker {
    pub fn new(options: TrackerOptions) -> ChordTracker {
        ChordTracker {
            vote_ms: options.vote_ms.unwrap_or(220.0),
            commit_ms: options.commit_ms.unwrap_or(COMMIT_HOLD_MS),
            new_notes_commit_ms: options.new_notes_commit_ms.unwrap_or(COMMIT_HOLD_MS),
            commit_after_onset_ms: options.commit_after_onset_ms.unwrap_or(COMMIT_AFTER_ONSET_MS),
            attacks: vec![],
            votes: vec![],
            shown: None,
            shown_since: 0.0,
            last_committed: None,
            pending_onset: false,
            slow_rms: 0.0,
            last_onset_at: f64::NEG_INFINITY,
            settle_at: None,
            levels: vec![],
            started_at: None,
            commit_level: 0.0,
            held: OrderedMap::new(),
            activations: vec![],
            last_time: None,
            spectrum: vec![0.0; 12],
            last_chord_frame: f64::NEG_INFINITY,
            last_level_at: f64::NEG_INFINITY,
            playing_level: 0.0,
            tuning_history: vec![],
            armed: false,
            last_commit_at: f64::NEG_INFINITY,
            heard_midis: BTreeSet::new(),
            playing_detector: PlayingDetector::default(),
            challenger: None,
            shown_level: 0.0,
            distortion: 0.0,
        }
    }

    pub fn reset(&mut self) {
        let opts = TrackerOptions {
            vote_ms: Some(self.vote_ms),
            commit_ms: Some(self.commit_ms),
            new_notes_commit_ms: Some(self.new_notes_commit_ms),
            commit_after_onset_ms: Some(self.commit_after_onset_ms),
        };
        *self = ChordTracker::new(opts);
    }

    fn tuning_is_steady(&mut self, tuning_cents: f64, has_notes: bool) -> bool {
        if !has_notes {
            return true;
        }
        self.tuning_history.push(tuning_cents);
        if self.tuning_history.len() > TUNING_HISTORY {
            self.tuning_history.remove(0);
        }
        let reference = self.tuning_history[0];
        for &t in &self.tuning_history {
            let mut d = (t - reference).abs() % 100.0;
            if d > 50.0 {
                d = 100.0 - d;
            }
            if d > MAX_TUNING_DRIFT_CENTS {
                return false;
            }
        }
        true
    }

    fn noise_floor(&mut self, rms: f64, time_ms: f64) -> f64 {
        let started = *self.started_at.get_or_insert(time_ms);
        if time_ms - started < CALIBRATION_MS {
            return MAX_FLOOR_RMS;
        }
        if time_ms - self.last_level_at >= FLOOR_SAMPLE_MS {
            self.last_level_at = time_ms;
            self.levels.push((time_ms, rms));
            while !self.levels.is_empty() && time_ms - self.levels[0].0 > FLOOR_WINDOW_MS {
                self.levels.remove(0);
            }
        }
        let mut min = f64::INFINITY;
        for l in &self.levels {
            if l.1 < min {
                min = l.1;
            }
        }
        js_min(min, MAX_FLOOR_RMS)
    }

    /// Olvida el último capturado: permite volver a capturar el mismo acorde.
    pub fn forget_last_commit(&mut self) {
        self.last_committed = None;
    }

    fn update_held_notes(&mut self, notes: &[DetectedNote], time_ms: f64, reset_bass_on_strum: bool) -> (Vec<f64>, i32, usize, Vec<HeardNote>) {
        let dt = js_min(200.0, match self.last_time {
            None => 50.0,
            Some(lt) => js_max(1.0, time_ms - lt),
        });
        self.last_time = Some(time_ms);
        let step = 1.0 - (-dt / PRESENCE_TAU_MS).exp();

        let mut present: OrderedMap<i32, DetectedNote> = OrderedMap::new();
        for n in notes {
            let pc = pc_of(n.midi);
            let seen = present.get(&pc).cloned();
            match seen {
                None => present.set(pc, n.clone()),
                Some(s) if n.midi < s.midi => present.set(pc, DetectedNote { strength: js_max(n.strength, s.strength), ..n.clone() }),
                _ => {}
            }
        }

        if let Some(settle) = self.settle_at {
            if time_ms >= settle {
                self.settle_at = None;
                if present.len() >= 3 {
                    self.drop_absent(&present);
                    if reset_bass_on_strum {
                        for (pc, n) in &present.0 {
                            if let Some(h) = self.held.get_mut(pc) {
                                h.lowest_midi = n.midi;
                            }
                        }
                    }
                }
            }
        }

        for (pc, n) in &present.0 {
            if !self.held.has(pc) {
                self.held.set(*pc, HeldNote { presence: 0.0, active: false, last_seen: time_ms, strength: n.strength, lowest_midi: n.midi });
            }
        }

        let mut i = 0;
        while i < self.held.0.len() {
            let pc = self.held.0[i].0;
            let n = present.get(&pc);
            let h = &mut self.held.0[i].1;
            h.presence += ((if n.is_some() { 1.0 } else { 0.0 }) - h.presence) * step;
            h.strength += (n.map_or(0.0, |n| n.strength) - h.strength) * step;
            if let Some(n) = n {
                h.last_seen = time_ms;
                h.lowest_midi = if h.active { h.lowest_midi.min(n.midi) } else { n.midi };
            }
            if !h.active && h.presence >= PRESENCE_TO_ACTIVATE {
                h.active = true;
                self.activations.push(time_ms);
            }
            let hold = if present.len() >= 3 { NOTE_HOLD_STRUM_MS } else { NOTE_HOLD_MS };
            let expired = if h.active { time_ms - h.last_seen > hold } else { h.presence < 0.03 };
            if expired {
                self.held.0.remove(i);
            } else {
                i += 1;
            }
        }

        self.activations.retain(|&t| time_ms - t <= 250.0);
        if self.activations.len() >= 2 && present.len() >= 3 {
            self.drop_absent(&present);
            self.activations.clear();
        }

        let mut weights = vec![0.0f64; 12];
        let mut heard = Vec::new();
        let mut bass_midi = i32::MAX;
        let mut has_bass_midi = false;
        let mut bass = 0;
        let mut count = 0;
        for (pc, h) in &self.held.0 {
            if !h.active {
                continue;
            }
            weights[*pc as usize] = note_weight(h.strength);
            heard.push(HeardNote { pc: *pc, strength: h.strength });
            count += 1;
            if h.strength >= BASS_MIN_STRENGTH && (!has_bass_midi || h.lowest_midi < bass_midi) {
                bass_midi = h.lowest_midi;
                has_bass_midi = true;
                bass = *pc;
            }
        }
        (weights, bass, count, heard)
    }

    fn drop_absent(&mut self, present: &OrderedMap<i32, DetectedNote>) {
        self.spectrum = vec![0.0; 12];
        self.heard_midis.clear();
        self.held.0.retain(|(pc, _)| present.has(pc));
    }

    pub fn update(&mut self, frame: &FrameAnalysis, time_ms: f64, options: &UpdateOptions) -> TrackerState {
        let previous_time = self.last_time;
        if frame.attack_rise >= ATTACK_MIN_RISE && frame.rms_short >= MIN_COMMIT_RMS * 0.5 {
            let at = time_ms - frame.attack_offset_ms;
            match self.attacks.last_mut() {
                Some(last) if !(at - last.t > ATTACK_MERGE_MS) => last.rise = js_max(last.rise, frame.attack_rise),
                _ => self.attacks.push(Attack { t: at, rise: frame.attack_rise }),
            }
            while !self.attacks.is_empty() && time_ms - self.attacks[0].t > 3000.0 {
                self.attacks.remove(0);
            }
        }
        let floor = self.noise_floor(frame.rms, time_ms);
        let playing = self.playing_detector.update(frame);
        let below_floor = !playing || frame.rms < floor * SHOW_OVER_FLOOR;
        if !playing && self.shown.is_some() {
            self.shown = None;
            self.held.clear();
            self.votes.clear();
        }
        let steady = self.tuning_is_steady(frame.tuning_cents, !frame.notes.is_empty());
        self.playing_level = js_max(frame.rms, self.playing_level * PLAYING_LEVEL_DECAY.powf(0.05));
        let can_commit = steady && frame.rms >= MIN_COMMIT_RMS && frame.rms >= floor * COMMIT_OVER_FLOOR && frame.rms >= self.playing_level * PLAYING_LEVEL_RATIO;

        let onset = frame.rms_short > self.slow_rms * 1.5
            && frame.rms_short > floor * COMMIT_OVER_FLOOR
            && frame.rms_short > 0.001
            && time_ms - self.last_onset_at > 120.0;
        if onset {
            self.last_onset_at = time_ms;
            self.pending_onset = true;
            self.settle_at = Some(time_ms + STRUM_SETTLE_MS);
        }
        self.slow_rms = if self.slow_rms == 0.0 { frame.rms_short } else { self.slow_rms * 0.85 + frame.rms_short * 0.15 };

        let profile = profile_of(options.instrument);
        let (weights, bass, count, heard) = self.update_held_notes(if below_floor { &[] } else { &frame.notes }, time_ms, profile.harmonic_decay.is_some());
        if !below_floor {
            if self.distortion > 0.5 {
                for n in &frame.notes {
                    self.heard_midis.insert(n.midi);
                }
            } else {
                for &m in &frame.all_midis {
                    self.heard_midis.insert(m);
                }
            }
            let dt = match previous_time {
                None => 50.0,
                Some(p) => js_max(1.0, time_ms - p),
            };
            let step = 1.0 - (-dt / SPECTRUM_TAU_MS).exp();
            self.spectrum = self.spectrum.iter().enumerate().map(|(i, v)| v + (at(&frame.chroma, i as i64) - v) * step).collect();
        }
        if !below_floor {
            if let Some(d) = frame.distortion {
                self.distortion += (d - self.distortion) * 0.2;
            }
        }
        let bass_class = if profile.reentrant { NO_BASS } else { bass };
        let candidates = if count >= profile.min_chord_notes {
            let f = with_profile(options.filter.as_ref(), profile);
            identify_from_weights(&weights, bass_class, &self.spectrum, options.key.as_ref(), f.as_ref(), self.distortion)
        } else {
            vec![]
        };

        let top = candidates.first().cloned();
        self.votes.push((time_ms, top));
        let vote_ms = self.vote_ms;
        self.votes.retain(|v| time_ms - v.0 <= vote_ms);

        let mut tally: OrderedMap<String, (f64, u32, ChordCandidate)> = OrderedMap::new();
        let mut total_weight = 0.0;
        for (_, c) in &self.votes {
            let w = match c {
                Some(c) => js_max(0.15, c.confidence),
                None => 0.25,
            };
            total_weight += w;
            let Some(c) = c else { continue };
            let label = label_of(c.root, &c.kind);
            if let Some(e) = tally.get_mut(&label) {
                e.0 += w;
                e.1 += 1;
                e.2 = c.clone();
            } else {
                tally.set(label, (w, 1, c.clone()));
            }
        }
        let mut winner: Option<ChordCandidate> = None;
        for (_, e) in &tally.0 {
            if e.1 >= 2 && e.0 / total_weight >= 0.55 {
                winner = Some(e.2.clone());
                break;
            }
        }

        if count >= profile.min_chord_notes {
            self.last_chord_frame = time_ms;
        }
        if count < profile.min_chord_notes {
            if time_ms - self.last_chord_frame > SHOWN_HOLD_MS {
                self.shown = None;
            }
        } else if let Some(winner) = winner {
            let wl = label_of(winner.root, &winner.kind);
            let same_label = self.shown.as_ref().is_some_and(|s| label_of(s.root, &s.kind) == wl);
            if same_label {
                self.shown = Some(winner);
                self.challenger = None;
            } else {
                if self.challenger.as_ref().is_none_or(|c| c.0 != wl) {
                    self.challenger = Some((wl.clone(), time_ms));
                }
                let since = self.challenger.as_ref().unwrap().1;
                let persistent = time_ms - since >= CHALLENGER_MS && frame.rms >= self.shown_level * CHALLENGER_LEVEL_RATIO;
                if self.shown.is_none() || brings_new_notes(&winner, self.shown.as_ref()) || time_ms - self.last_onset_at <= ONSET_GRACE_MS || persistent {
                    self.shown = Some(winner);
                    self.shown_since = time_ms;
                    self.shown_level = frame.rms;
                    self.challenger = None;
                    self.armed = false;
                }
            }
        } else {
            self.challenger = None;
        }

        let shown = self.shown.clone();
        let mut commit = None;
        let mut commit_notes = vec![];
        let mut commit_onset_ms = time_ms;
        let mut confirming = 0.0;
        let is_new = shown.as_ref().is_some_and(|s| self.last_committed.as_ref().is_none_or(|l| label_of(s.root, &s.kind) != label_of(l.root, &l.kind)));
        if can_commit {
            self.armed = true;
        }
        match &shown {
            Some(s) if is_new && self.armed && steady && !below_floor && s.confidence >= MIN_COMMIT_CONFIDENCE => {
                let held_for = time_ms - self.shown_since;
                let only_adds_colour = self.last_committed.as_ref().is_some_and(|l| {
                    l.root == s.root && time_ms - self.last_commit_at <= CONTINUOUS_PLAYING_MS && !brings_new_notes(s, Some(l))
                });
                let by_strum = !only_adds_colour && self.pending_onset && held_for >= self.commit_ms && time_ms - self.last_onset_at >= self.commit_after_onset_ms;
                let by_new_notes = held_for >= self.new_notes_commit_ms
                    && time_ms - self.last_commit_at <= CONTINUOUS_PLAYING_MS
                    && frame.rms >= self.commit_level * 0.5
                    && brings_new_notes(s, self.last_committed.as_ref());
                confirming = js_min(1.0, held_for / self.commit_ms);
                if by_strum || by_new_notes {
                    commit = Some(s.clone());
                    let classes = chord_classes(s.root, &s.kind);
                    commit_notes = self.heard_midis.iter().copied().filter(|m| classes.contains(&pc_of(*m))).collect();
                    let shown_since = self.shown_since;
                    let near: Vec<&Attack> = self.attacks.iter().filter(|x| x.t <= shown_since && shown_since - x.t < STRUM_SEARCH_MS).collect();
                    let strongest = near.iter().fold(0.0, |m, x| js_max(m, x.rise));
                    let attack = near.iter().find(|x| x.rise >= strongest * STRUM_START_RATIO);
                    commit_onset_ms = match attack {
                        Some(a) => a.t,
                        None => shown_since - 200.0,
                    };
                    confirming = 0.0;
                    self.last_committed = Some(s.clone());
                    self.pending_onset = false;
                    self.commit_level = frame.rms;
                    self.last_commit_at = time_ms;
                }
            }
            Some(_) if !is_new && time_ms - self.shown_since >= self.commit_ms => {
                if time_ms - self.last_onset_at >= self.commit_ms {
                    self.pending_onset = false;
                }
            }
            _ => {}
        }

        TrackerState { chord: shown, alternatives: candidates, commit, commit_notes, commit_onset_ms, confirming, onset, below_floor, heard }
    }
}

/* ------------------------------------------------------------------ *
 *  Filtro de la progresión
 * ------------------------------------------------------------------ */

pub const PROGRESSION_HOLD_MS: f64 = 3000.0;
const GATE_MIN_RELIABILITY: f64 = 0.6;
const GATE_HIGH_RELIABILITY: f64 = 0.85;
const GATE_MIN_SHARE: f64 = 0.7;
const GATE_RECENT_MS: f64 = 500.0;
const GATE_FRAME_MARGIN_MS: f64 = 60.0;
const GATE_NOTE_SHARE: f64 = 0.25;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChordTrust {
    High,
    Medium,
    Low,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateState {
    pub chord: Option<ChordCandidate>,
    pub commit: Option<ChordCandidate>,
    pub commit_notes: Vec<i32>,
    pub progress: f64,
    pub reliability: f64,
    pub trust: Option<ChordTrust>,
    pub already_saved: bool,
}

fn gate_family(root: i32, t: &str) -> String {
    let quality = if t == "power" {
        "power"
    } else if t.starts_with("sus") {
        "sus"
    } else if t.starts_with("minor") {
        "minor"
    } else if t.contains("iminished") {
        "dim"
    } else {
        "major"
    };
    format!("{root}:{quality}")
}

fn trust_of(reliability: f64) -> ChordTrust {
    if reliability >= GATE_HIGH_RELIABILITY {
        ChordTrust::High
    } else if reliability >= GATE_MIN_RELIABILITY {
        ChordTrust::Medium
    } else {
        ChordTrust::Low
    }
}

#[derive(Clone, Debug)]
struct GateVote {
    t: f64,
    family: Option<String>,
    candidate: Option<ChordCandidate>,
    midis: Vec<i32>,
}

/// `ProgressionGate`: decide qué entra en la progresión.
#[derive(Clone, Debug)]
pub struct ProgressionGate {
    hold_ms: f64,
    votes: Vec<GateVote>,
    last_committed_family: Option<String>,
}

impl Default for ProgressionGate {
    fn default() -> Self {
        ProgressionGate::new(PROGRESSION_HOLD_MS)
    }
}

impl ProgressionGate {
    pub fn new(hold_ms: f64) -> ProgressionGate {
        ProgressionGate { hold_ms, votes: vec![], last_committed_family: None }
    }

    pub fn reset(&mut self) {
        self.votes.clear();
        self.last_committed_family = None;
    }

    pub fn forget_last_commit(&mut self) {
        self.last_committed_family = None;
    }

    fn current_family(&self, time_ms: f64) -> Option<String> {
        let mut counts: OrderedMap<Option<String>, u32> = OrderedMap::new();
        let mut total = 0;
        for v in &self.votes {
            if time_ms - v.t > GATE_RECENT_MS {
                continue;
            }
            let c = counts.get(&v.family).copied().unwrap_or(0);
            counts.set(v.family.clone(), c + 1);
            total += 1;
        }
        let mut best: Option<String> = None;
        let mut best_count = 0;
        for (family, n) in &counts.0 {
            if *n > best_count {
                best = family.clone();
                best_count = *n;
            }
        }
        if best_count * 2 >= total {
            best
        } else {
            None
        }
    }

    pub fn update(&mut self, frame: &FrameAnalysis, state: &TrackerState, time_ms: f64, instrument: Option<ListenInstrument>) -> GateState {
        let silent = state.below_floor || frame.rms < MIN_COMMIT_RMS;
        let mut solo = solo_note(frame);
        if let (Some(s), Some(c)) = (&solo, &state.chord) {
            if frame.new_note.is_none() && profile_of(instrument).harmonic_decay.is_some() && chord_classes(c.root, &c.kind).contains(&pc_of(s.midi)) {
                solo = None;
            }
        }
        let heard = if silent || solo.is_some() { None } else { state.chord.clone() };
        let midis = if frame.distortion.unwrap_or(0.0) > 0.5 { frame.notes.iter().map(|n| n.midi).collect() } else { frame.all_midis.clone() };
        self.votes.push(GateVote { t: time_ms, family: heard.as_ref().map(|h| gate_family(h.root, &h.kind)), candidate: heard, midis });
        let hold_ms = self.hold_ms;
        self.votes.retain(|v| time_ms - v.t <= hold_ms);

        let empty = GateState { chord: None, commit: None, commit_notes: vec![], progress: 0.0, reliability: 0.0, trust: None, already_saved: false };
        let Some(family) = self.current_family(time_ms) else { return empty };

        let first_at = self.votes.iter().position(|v| v.family.as_deref() == Some(family.as_str())).unwrap();
        let since = &self.votes[first_at..];
        let own: Vec<&GateVote> = since.iter().filter(|v| v.family.as_deref() == Some(family.as_str())).collect();
        let share = own.len() as f64 / since.len() as f64;
        let elapsed = time_ms - self.votes[first_at].t;

        let mut tally: OrderedMap<String, (u32, ChordCandidate)> = OrderedMap::new();
        let mut confidence = 0.0;
        for v in &own {
            let c = v.candidate.as_ref().unwrap();
            confidence += c.confidence;
            let bass = c.bass.map_or("null".to_string(), |b| b.to_string());
            let key = format!("{}:{}:{}", c.root, c.kind, bass);
            if let Some(e) = tally.get_mut(&key) {
                e.0 += 1;
                e.1 = c.clone();
            } else {
                tally.set(key, (1, c.clone()));
            }
        }
        let mut chosen = &tally.0[0].1;
        for (_, e) in &tally.0[1..] {
            if e.0 > chosen.0 {
                chosen = e;
            }
        }
        let chord = chosen.1.clone();
        let assurance = js_min(1.0, confidence / own.len() as f64 / 0.7);
        let reliability = 0.7 * share + 0.3 * assurance;
        let already_saved = self.last_committed_family.as_deref() == Some(family.as_str());
        let held = elapsed >= self.hold_ms - GATE_FRAME_MARGIN_MS;

        let mut commit = None;
        let mut commit_notes = vec![];
        if !already_saved && held && share >= GATE_MIN_SHARE && reliability >= GATE_MIN_RELIABILITY {
            commit = Some(chord.clone());
            let mut seen: OrderedMap<i32, u32> = OrderedMap::new();
            for v in &own {
                for &m in &v.midis {
                    let c = seen.get(&m).copied().unwrap_or(0);
                    seen.set(m, c + 1);
                }
            }
            let classes = chord_classes(chord.root, &chord.kind);
            commit_notes = seen.0.iter().filter(|(m, n)| *n as f64 >= own.len() as f64 * GATE_NOTE_SHARE && classes.contains(&pc_of(*m))).map(|(m, _)| *m).collect();
            commit_notes.sort();
            self.last_committed_family = Some(family.clone());
        }
        GateState {
            chord: Some(chord),
            commit_notes,
            progress: js_min(1.0, elapsed / self.hold_ms),
            reliability,
            trust: if elapsed >= self.hold_ms / 3.0 { Some(trust_of(reliability)) } else { None },
            already_saved: already_saved || commit.is_some(),
            commit,
        }
    }
}

/* ------------------------------------------------------------------ *
 *  Tutor
 * ------------------------------------------------------------------ */

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckStatus {
    Silent,
    Correct,
    Close,
    Wrong,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChordCheck {
    pub status: CheckStatus,
    pub played: Vec<i32>,
    pub missing: Vec<i32>,
    pub optional_missing: Vec<i32>,
    pub extra: Vec<i32>,
}

pub const EXTRA_MIN_STRENGTH: f64 = 0.3;

/// `checkAgainstChord(target, heard, extraMinStrength)`.
pub fn check_against_chord(target: &Chord, heard: &[HeardNote], extra_min_strength: f64) -> ChordCheck {
    if heard.is_empty() {
        return ChordCheck { status: CheckStatus::Silent, played: vec![], missing: vec![], optional_missing: vec![], extra: vec![] };
    }
    let tones: Vec<i32> = target.notes.iter().map(chroma).collect();
    let sounding: HashSet<i32> = heard.iter().map(|h| h.pc).collect();
    let optional: Vec<i32> = if tones.len() >= 3 { vec![tones[2]] } else { vec![] };
    let played: Vec<i32> = tones.iter().copied().filter(|pc| sounding.contains(pc)).collect();
    let missing: Vec<i32> = tones.iter().copied().filter(|pc| !sounding.contains(pc) && !optional.contains(pc)).collect();
    let optional_missing: Vec<i32> = tones.iter().copied().filter(|pc| !sounding.contains(pc) && optional.contains(pc)).collect();
    let extra: Vec<i32> = heard.iter().filter(|h| !tones.contains(&h.pc) && h.strength >= extra_min_strength).map(|h| h.pc).collect();
    let status = if missing.is_empty() && extra.is_empty() {
        CheckStatus::Correct
    } else if missing.len() + extra.len() <= 1 && played.len() >= 2 {
        CheckStatus::Close
    } else {
        CheckStatus::Wrong
    };
    ChordCheck { status, played, missing, optional_missing, extra }
}

/* ------------------------------------------------------------------ *
 *  Melodía
 * ------------------------------------------------------------------ */

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NoteFit {
    Chord,
    Scale,
    Outside,
}

/// `chordsWithNote(midiOrPc, chords)`.
pub fn chords_with_note(midi_or_pc: i32, chords: &[Chord]) -> Vec<Chord> {
    let pc = pc_of(midi_or_pc);
    chords.iter().filter(|c| c.notes.iter().any(|n| chroma(n) == pc)).cloned().collect()
}

/// `judgeMelodyNote(midiOrPc, current, k)`.
pub fn judge_melody_note(midi_or_pc: i32, current: &Chord, k: &Key) -> NoteFit {
    let pc = pc_of(midi_or_pc);
    if current.notes.iter().any(|n| chroma(n) == pc) {
        return NoteFit::Chord;
    }
    if key_scale(k).notes.iter().any(|n| chroma(n) == pc) {
        return NoteFit::Scale;
    }
    NoteFit::Outside
}

const MELODY_NOTE_MS: f64 = 130.0;
const MELODY_CLEAN_NOTE_MS: f64 = 40.0;
const MELODY_MIN_CLARITY: f64 = 0.8;
const MELODY_PITCH_WINDOW_MS: f64 = 40.0;
const MELODY_CLEAN_REPEAT_MS: f64 = 10.0;
const MELODY_REPEAT_RISE: f64 = 4.0;
const MELODY_SETTLE_MS: f64 = 320.0;

/// `MelodyTracker`: secuencia de notas sueltas.
#[derive(Clone, Debug)]
pub struct MelodyTracker {
    /// Cuándo empezó la última nota devuelta.
    pub last_note_onset_ms: f64,
    attack_ms: f64,
    last_midi: Option<i32>,
    candidate: Option<i32>,
    candidate_since: f64,
    slow_rms: f64,
    last_attack_at: f64,
    last_strong_attack_at: f64,
    last_note_at: f64,
    playing_detector: PlayingDetector,
}

impl Default for MelodyTracker {
    fn default() -> Self {
        MelodyTracker::new()
    }
}

impl MelodyTracker {
    pub fn new() -> MelodyTracker {
        MelodyTracker {
            last_note_onset_ms: 0.0,
            attack_ms: f64::NEG_INFINITY,
            last_midi: None,
            candidate: None,
            candidate_since: 0.0,
            slow_rms: 0.0,
            last_attack_at: f64::NEG_INFINITY,
            last_strong_attack_at: f64::NEG_INFINITY,
            last_note_at: f64::NEG_INFINITY,
            playing_detector: PlayingDetector::default(),
        }
    }

    pub fn reset(&mut self) {
        self.playing_detector.reset();
        self.candidate = None;
        self.candidate_since = 0.0;
        self.slow_rms = 0.0;
        self.last_attack_at = f64::NEG_INFINITY;
        self.last_strong_attack_at = f64::NEG_INFINITY;
        self.last_note_at = f64::NEG_INFINITY;
        self.attack_ms = f64::NEG_INFINITY;
        self.last_midi = None;
        self.last_note_onset_ms = 0.0;
    }

    /// Devuelve la nota (MIDI) si acaba de empezar una.
    pub fn update(&mut self, frame: &FrameAnalysis, time_ms: f64) -> Option<i32> {
        let attack = frame.rms_short > self.slow_rms * 1.25 && frame.rms_short > MIN_COMMIT_RMS && time_ms - self.last_attack_at > 100.0;
        if frame.attack_rise >= ATTACK_MIN_RISE && frame.rms_short >= MIN_COMMIT_RMS * 0.5 {
            self.attack_ms = time_ms - frame.attack_offset_ms;
        }
        if attack {
            self.last_attack_at = time_ms;
        }
        if frame.attack_rise >= MELODY_REPEAT_RISE && frame.rms_short >= MIN_COMMIT_RMS * 0.5 {
            self.last_strong_attack_at = time_ms - frame.attack_offset_ms;
        }
        self.slow_rms = if self.slow_rms == 0.0 { frame.rms_short } else { self.slow_rms * 0.85 + frame.rms_short * 0.15 };

        let playing = self.playing_detector.update(frame);
        if !playing || frame.rms < MIN_COMMIT_RMS || (frame.notes.is_empty() && frame.pitch.is_none()) {
            self.candidate = None;
            return None;
        }
        let clean = frame.pitch.as_ref().is_some_and(|p| p.clarity >= MELODY_MIN_CLARITY);
        let quick = clean || frame.new_note.is_some();
        let midi = if clean {
            frame.pitch.as_ref().map(|p| p.midi)
        } else if frame.new_note.is_some() {
            frame.new_note
        } else if let Some(first) = frame.notes.first() {
            let mut best = first;
            for n in &frame.notes[1..] {
                if n.strength > best.strength {
                    best = n;
                }
            }
            Some(best.midi)
        } else {
            None
        };
        let Some(midi) = midi else {
            self.candidate = None;
            return None;
        };
        if Some(midi) != self.candidate {
            self.candidate = Some(midi);
            self.candidate_since = time_ms;
            return None;
        }
        if time_ms - self.candidate_since < (if quick { MELODY_CLEAN_NOTE_MS } else { MELODY_NOTE_MS }) {
            return None;
        }

        let no_attack = self.last_strong_attack_at <= self.last_note_at && self.last_attack_at <= self.last_note_at;
        if Some(midi) == self.last_midi {
            let attacked = self.last_strong_attack_at > self.last_note_at + (if quick { MELODY_CLEAN_REPEAT_MS } else { 200.0 });
            if !attacked || time_ms - self.last_strong_attack_at < (if quick { MELODY_PITCH_WINDOW_MS } else { MELODY_SETTLE_MS }) {
                return None;
            }
        } else if no_attack && frame.new_note.is_none() {
            return None;
        }

        self.last_midi = Some(midi);
        self.last_note_at = time_ms;
        self.last_note_onset_ms = if time_ms - self.attack_ms < (if clean { 160.0 } else { 400.0 }) { self.attack_ms } else { self.candidate_since - 60.0 };
        Some(midi)
    }
}

/* ------------------------------------------------------------------ *
 *  Tonalidad a partir de los acordes
 * ------------------------------------------------------------------ */

fn note_from_name(name: &str) -> Note {
    let b = name.as_bytes();
    let accidental = match b.get(1) {
        Some(b'#') => 1,
        Some(b'b') => -1,
        _ => 0,
    };
    let letter = Letter::from_char(b[0] as char).expect("letra");
    Note { letter, accidental, octave: None }
}

const MAJOR_TONICS: [&str; 12] = ["C", "G", "D", "A", "E", "B", "F#", "Db", "Ab", "Eb", "Bb", "F"];
const MINOR_TONICS: [&str; 12] = ["A", "E", "B", "F#", "C#", "G#", "D#", "Bb", "F", "C", "G", "D"];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Family {
    Major,
    Minor,
    Dim,
    Open,
}

fn chord_family(t: &str) -> Family {
    if t == "power" || t == "sus2" || t == "sus4" {
        return Family::Open;
    }
    if t == "diminished" || t == "diminished7" || t == "halfDiminished7" {
        return Family::Dim;
    }
    if t.starts_with("minor") {
        return Family::Minor;
    }
    Family::Major
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct KeyEstimate {
    pub key: Key,
    pub score: f64,
}

/// `estimateKeyFromChords(chords)`.
pub fn estimate_key_from_chords(chords: &[Chord]) -> Vec<KeyEstimate> {
    if chords.is_empty() {
        return vec![];
    }
    let mut out = Vec::new();
    for (mode, tonics) in [(Mode::Major, MAJOR_TONICS), (Mode::Minor, MINOR_TONICS)] {
        for name in tonics {
            let tonic = note_from_name(name);
            let k = make_key(&tonic, mode);
            let degrees: Vec<(i32, Family)> = diatonic_chords(&k, false).iter().map(|c| (chroma(&c.root), chord_family(&c.kind))).collect();
            let tonic_pc = chroma(&tonic);
            let mut score = 0.0;
            for (i, c) in chords.iter().enumerate() {
                let pc = chroma(&c.root);
                let family = chord_family(&c.kind);
                let degree = degrees.iter().find(|d| d.0 == pc);
                if degree.is_some_and(|d| d.1 == family || family == Family::Open) {
                    score += 2.0;
                } else if mode == Mode::Minor && pc == (tonic_pc + 7) % 12 && family == Family::Major {
                    score += 1.5;
                } else if degree.is_some() {
                    score += 0.25;
                } else {
                    score -= 1.0;
                }
                let tonic_match = pc == tonic_pc && (family == Family::Open || family == (if mode == Mode::Major { Family::Major } else { Family::Minor }));
                if tonic_match {
                    score += 0.5;
                    if i == 0 {
                        score += 1.0;
                    }
                    if i == chords.len() - 1 {
                        score += 1.25;
                    }
                }
            }
            out.push(KeyEstimate { key: k, score });
        }
    }
    out.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    out
}
