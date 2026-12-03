//! Generador de melodías y desarrollo de motivos (melody/generator.ts).
//!
//! Con la misma semilla y opciones da la misma melodía que en TS: el RNG se consume en el mismo orden
//! (una `chance(density)` por subdivisión salvo en el pulso 0, un `weighted` para la altura y otro para la
//! duración por cada nota).
use serde::{Deserialize, Serialize};

use crate::melody::random::{create_rng, Rng};
use crate::theory::note::{chroma, from_midi, to_midi, Note, Pitch};
use crate::theory::progression::Progression;
use crate::theory::scale::Scale;

/// Una nota dentro de una melodía, con posición y duración en pulsos.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MelodyNote {
    pub pitch: Pitch,
    /// Inicio en pulsos desde el comienzo.
    pub start: f64,
    /// Duración en pulsos.
    pub duration: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Melody {
    pub notes: Vec<MelodyNote>,
    pub beats_per_bar: f64,
    pub bars: f64,
    pub seed: f64,
}

/// Contorno: 'wave' | 'ascending' | 'descending' | 'arch' | 'random' (cualquier otro texto = 'wave').
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MelodyOptions {
    pub scale: Scale,
    #[serde(default)]
    pub progression: Option<Progression>,
    #[serde(default)]
    pub bars: Option<f64>,
    #[serde(default)]
    pub beats_per_bar: Option<f64>,
    #[serde(default)]
    pub center_octave: Option<i32>,
    #[serde(default)]
    pub range: Option<i32>,
    #[serde(default)]
    pub density: Option<f64>,
    #[serde(default)]
    pub stepwise_bias: Option<f64>,
    #[serde(default)]
    pub contour: Option<String>,
    #[serde(default)]
    pub seed: Option<f64>,
}

const SUBDIVISION: f64 = 0.5; // corcheas

/// Genera una melodía. Con la misma `seed` y opciones produce siempre el mismo resultado.
pub fn generate_melody(options: &MelodyOptions) -> Melody {
    let bars = options.bars.unwrap_or(4.0);
    let beats_per_bar = options.beats_per_bar.unwrap_or(4.0);
    let center_octave = options.center_octave.unwrap_or(4);
    let range = options.range.unwrap_or(1);
    let density = options.density.unwrap_or(0.65);
    let stepwise_bias = options.stepwise_bias.unwrap_or(0.7);
    let contour = options.contour.as_deref().unwrap_or("wave");
    let seed = options.seed.unwrap_or(1.0);

    let mut rng = create_rng(seed);
    let total_beats = bars * beats_per_bar;
    let palette = build_pitch_palette(&options.scale, center_octave, range);
    if palette.is_empty() {
        return Melody { notes: vec![], beats_per_bar, bars, seed };
    }

    let mut notes = Vec::new();
    let mut prev_index = palette.len() / 2;
    let mut pos = 0.0;

    while pos < total_beats {
        let is_onset = pos == 0.0 || rng.chance(density);
        if !is_onset {
            pos += SUBDIVISION;
            continue;
        }

        let beat_in_bar = pos % beats_per_bar;
        let strong = beat_in_bar == 0.0 || beat_in_bar == (beats_per_bar / 2.0).floor();
        let chord_chromas = chord_chromas_at(options.progression.as_ref(), pos, total_beats);

        let index = choose_index(&mut rng, &palette, prev_index, strong, stepwise_bias, contour, pos / total_beats, &chord_chromas);

        let duration = choose_duration(&mut rng, pos, beats_per_bar, total_beats);
        notes.push(MelodyNote { pitch: palette[index], start: pos, duration });
        prev_index = index;
        pos += duration;
    }

    Melody { notes, beats_per_bar, bars, seed }
}

/// Conjunto de alturas disponibles (escala × octavas del rango), ordenado por MIDI (orden estable).
fn build_pitch_palette(scale: &Scale, center: i32, range: i32) -> Vec<Pitch> {
    let mut out = Vec::new();
    let mut oct = center - range;
    while oct <= center + range {
        for n in &scale.notes {
            out.push(Note { letter: n.letter, accidental: n.accidental, octave: Some(oct) });
        }
        oct += 1;
    }
    out.sort_by_key(to_midi);
    out
}

/// Math.sign de JS (0 → 0).
fn js_sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

#[allow(clippy::too_many_arguments)]
fn choose_index(
    rng: &mut Rng,
    palette: &[Pitch],
    prev_index: usize,
    strong: bool,
    stepwise_bias: f64,
    contour: &str,
    progress: f64,
    chord_chromas: &[i32],
) -> usize {
    let weights: Vec<f64> = palette
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let distance = (i as f64 - prev_index as f64).abs();
            // Preferencia por cercanía (grados conjuntos).
            let mut w = if distance == 0.0 { 0.3 } else { stepwise_bias.powf(distance) };
            // En tiempo fuerte, favorecer notas del acorde activo.
            if !chord_chromas.is_empty() {
                let in_chord = chord_chromas.contains(&chroma(p));
                w *= if in_chord {
                    if strong {
                        4.0
                    } else {
                        1.5
                    }
                } else if strong {
                    0.4
                } else {
                    1.0
                };
            }
            // Sesgo de contorno.
            w *= contour_bias(contour, i as f64, prev_index as f64, palette.len() as f64, progress);
            w
        })
        .collect();
    rng.weighted(&weights)
}

fn contour_bias(contour: &str, index: f64, prev_index: f64, size: f64, progress: f64) -> f64 {
    let dir = index - prev_index;
    match contour {
        "ascending" => {
            if dir > 0.0 {
                1.6
            } else if dir < 0.0 {
                0.6
            } else {
                1.0
            }
        }
        "descending" => {
            if dir < 0.0 {
                1.6
            } else if dir > 0.0 {
                0.6
            } else {
                1.0
            }
        }
        "arch" => {
            // Sube en la primera mitad, baja en la segunda.
            let want_up = progress < 0.5;
            let a_favor = if want_up { dir > 0.0 } else { dir < 0.0 };
            if a_favor {
                1.6
            } else {
                0.7
            }
        }
        "random" => 1.0,
        _ => {
            // 'wave' (y cualquier otro): tiende a volver al centro del registro.
            let center = size / 2.0;
            if js_sign(center - prev_index) == js_sign(dir) {
                1.3
            } else {
                1.0
            }
        }
    }
}

fn choose_duration(rng: &mut Rng, pos: f64, beats_per_bar: f64, total: f64) -> f64 {
    let remaining = total - pos;
    let beat_in_bar = pos % beats_per_bar;
    // Corchea, negra, negra con puntillo, blanca.
    let candidates: Vec<f64> = [0.5, 1.0, 1.5, 2.0].into_iter().filter(|d| *d <= remaining).collect();
    if candidates.is_empty() {
        return remaining;
    }
    // En tiempo fuerte, favorecer duraciones más largas.
    let strong = beat_in_bar == 0.0;
    let weights: Vec<f64> = candidates.iter().map(|d| if strong { *d } else { 1.0 / d }).collect();
    candidates[rng.weighted(&weights)]
}

/// Clases de altura del acorde activo en una posición de la progresión.
fn chord_chromas_at(progression: Option<&Progression>, pos: f64, total_beats: f64) -> Vec<i32> {
    let Some(p) = progression else { return vec![] };
    if p.chords.is_empty() {
        return vec![];
    }
    let n = p.chords.len();
    let per_chord = total_beats / n as f64;
    let idx = ((n - 1) as f64).min((pos / per_chord).floor()) as usize;
    p.chords[idx].notes.iter().map(chroma).collect()
}

// --- Desarrollo de motivos -------------------------------------------------

/// Transpone un motivo por un número de semitonos (reescribiendo ortografía).
pub fn transpose_motif(motif: &[MelodyNote], semitones: i32) -> Vec<MelodyNote> {
    motif.iter().map(|m| MelodyNote { pitch: from_midi(to_midi(&m.pitch) + semitones, false), ..m.clone() }).collect()
}

/// Inversión melódica: refleja los intervalos respecto a la primera nota.
pub fn invert_motif(motif: &[MelodyNote]) -> Vec<MelodyNote> {
    let Some(first) = motif.first() else { return vec![] };
    let axis = to_midi(&first.pitch);
    motif.iter().map(|m| MelodyNote { pitch: from_midi(2 * axis - to_midi(&m.pitch), false), ..m.clone() }).collect()
}

/// Retrogradación: invierte el orden temporal conservando las duraciones.
pub fn retrograde_motif(motif: &[MelodyNote]) -> Vec<MelodyNote> {
    let mut start = motif.first().map_or(0.0, |m| m.start);
    motif
        .iter()
        .rev()
        .map(|m| {
            let note = MelodyNote { start, ..m.clone() };
            start += m.duration;
            note
        })
        .collect()
}

/// Escala el tiempo del motivo por un factor (2 = aumentación, 0.5 = disminución).
pub fn scale_time(motif: &[MelodyNote], factor: f64) -> Vec<MelodyNote> {
    motif.iter().map(|m| MelodyNote { start: m.start * factor, duration: m.duration * factor, ..m.clone() }).collect()
}
