//! Patrones de batería (song/drums.ts).
//!
//! Un patrón es una rejilla de un compás: para cada voz guarda qué pasos (semicorcheas) están activos.
//! En TS `hits` es un objeto y su orden de claves (orden de inserción) decide el orden de `drumHits`; aquí
//! es una lista ordenada de (voz, pasos) que se lee y se escribe como objeto en ese mismo orden.
//! Las voces son texto (como en TS, una clave desconocida se conserva y `drumHits` la recorre).
use std::fmt;
use std::sync::LazyLock;

use serde::de::{MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// Golpes por voz, en el orden de inserción de las claves del objeto de TS.
/// `None` = la clave existe con valor `null`/ausente (TS lo trata como `[]` con `?? []`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DrumHits(pub Vec<(String, Option<Vec<f64>>)>);

impl DrumHits {
    pub fn get(&self, voice: &str) -> Option<&Vec<f64>> {
        self.0.iter().find(|(v, _)| v == voice).and_then(|(_, h)| h.as_ref())
    }
    /// `{ ...hits, [voice]: steps }`: una clave existente conserva su posición; una nueva va al final.
    pub fn set(&mut self, voice: &str, steps: Vec<f64>) {
        match self.0.iter_mut().find(|(v, _)| v == voice) {
            Some((_, h)) => *h = Some(steps),
            None => self.0.push((voice.to_string(), Some(steps))),
        }
    }
}

impl Serialize for DrumHits {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(Some(self.0.len()))?;
        for (k, v) in &self.0 {
            m.serialize_entry(k, v)?;
        }
        m.end()
    }
}

impl<'de> Deserialize<'de> for DrumHits {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = DrumHits;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("un objeto voz → pasos")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<DrumHits, A::Error> {
                let mut out: Vec<(String, Option<Vec<f64>>)> = Vec::new();
                while let Some((k, v)) = m.next_entry::<String, Option<Vec<f64>>>()? {
                    // Clave repetida en JSON: gana el último valor en la posición de la primera (JSON.parse).
                    match out.iter_mut().find(|(x, _)| *x == k) {
                        Some((_, h)) => *h = v,
                        None => out.push((k, v)),
                    }
                }
                Ok(DrumHits(out))
            }
        }
        d.deserialize_map(V)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DrumPattern {
    /// Pasos por compás (semicorcheas).
    pub steps: f64,
    /// Para cada voz, los índices de paso activos (0..steps-1), ordenados.
    pub hits: DrumHits,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DrumVoiceInfo {
    pub id: &'static str,
    pub label: &'static str,
    pub midi: i32,
}

/// Voces disponibles, con etiqueta y nota MIDI de percusión (canal 10, GM).
pub const DRUM_VOICES: [DrumVoiceInfo; 6] = [
    DrumVoiceInfo { id: "kick", label: "Bombo", midi: 36 },
    DrumVoiceInfo { id: "snare", label: "Caja", midi: 38 },
    DrumVoiceInfo { id: "clap", label: "Palmas", midi: 39 },
    DrumVoiceInfo { id: "hihat", label: "Charles", midi: 42 },
    DrumVoiceInfo { id: "openhat", label: "Charles abierto", midi: 46 },
    DrumVoiceInfo { id: "tom", label: "Tom", midi: 45 },
];

/// Pasos por pulso (semicorcheas).
pub const STEPS_PER_BEAT: f64 = 4.0;

/// Crea un patrón vacío con el número de pasos dado.
pub fn create_drum_pattern(steps: f64) -> DrumPattern {
    DrumPattern { steps, hits: DrumHits::default() }
}

/// Copia profunda (solo las voces conocidas, en el orden de DRUM_VOICES).
pub fn clone_drum_pattern(pattern: &DrumPattern) -> DrumPattern {
    let mut hits = DrumHits::default();
    for v in &DRUM_VOICES {
        if let Some(arr) = pattern.hits.get(v.id) {
            hits.set(v.id, arr.clone());
        }
    }
    DrumPattern { steps: pattern.steps, hits }
}

/// ¿Está activo el golpe de `voice` en `step`?
pub fn has_drum_hit(pattern: &DrumPattern, voice: &str, step: f64) -> bool {
    pattern.hits.get(voice).is_some_and(|h| h.contains(&step))
}

/// Activa/desactiva un golpe y devuelve un patrón nuevo.
pub fn toggle_drum_hit(pattern: &DrumPattern, voice: &str, step: f64) -> DrumPattern {
    let current = pattern.hits.get(voice).cloned().unwrap_or_default();
    let next = if current.contains(&step) {
        current.into_iter().filter(|s| *s != step).collect()
    } else {
        let mut v = current;
        v.push(step);
        // sort((a, b) => a - b): estable; con NaN el comparador da NaN (= «iguales»).
        v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        v
    };
    let mut hits = pattern.hits.clone();
    hits.set(voice, next);
    DrumPattern { steps: pattern.steps, hits }
}

/// ¿El patrón no tiene ningún golpe (en las voces conocidas)?
pub fn is_drum_pattern_empty(pattern: &DrumPattern) -> bool {
    DRUM_VOICES.iter().all(|v| pattern.hits.get(v.id).map_or(0, |h| h.len()) == 0)
}

/// Reajusta un patrón a otro número de pasos, conservando los golpes que quepan.
pub fn resize_drum_pattern(pattern: &DrumPattern, steps: f64) -> DrumPattern {
    if pattern.steps == steps {
        return pattern.clone();
    }
    let mut hits = DrumHits::default();
    for v in &DRUM_VOICES {
        if let Some(arr) = pattern.hits.get(v.id) {
            hits.set(v.id, arr.iter().copied().filter(|s| *s < steps).collect());
        }
    }
    DrumPattern { steps, hits }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DrumHit {
    pub voice: String,
    pub beat: f64,
}

/// Todos los golpes de un patrón a lo largo de `duration_beats`, repitiéndolo en bucle.
pub fn drum_hits(pattern: &DrumPattern, duration_beats: f64) -> Vec<DrumHit> {
    let step_beats = 1.0 / STEPS_PER_BEAT;
    let pattern_beats = pattern.steps * step_beats;
    let mut out = Vec::new();
    if pattern_beats <= 0.0 {
        return out;
    }
    let mut bar = 0.0;
    while bar * pattern_beats < duration_beats - 1e-6 {
        for (voice, steps) in &pattern.hits.0 {
            for step in steps.iter().flatten() {
                let beat = bar * pattern_beats + step * step_beats;
                if beat >= duration_beats - 1e-6 {
                    continue;
                }
                out.push(DrumHit { voice: voice.clone(), beat });
            }
        }
        bar += 1.0;
    }
    out
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DrumPreset {
    pub id: String,
    pub name: String,
    pub pattern: DrumPattern,
}

fn preset(id: &str, name: &str, hits: &[(&str, &[f64])]) -> DrumPreset {
    DrumPreset {
        id: id.into(),
        name: name.into(),
        pattern: DrumPattern { steps: 16.0, hits: DrumHits(hits.iter().map(|(v, h)| (v.to_string(), Some(h.to_vec()))).collect()) },
    }
}

/// Grooves de un compás (16 pasos = 4/4) para arrancar rápido.
pub static DRUM_PRESETS: LazyLock<Vec<DrumPreset>> = LazyLock::new(|| {
    const HH8: &[f64] = &[0.0, 2.0, 4.0, 6.0, 8.0, 10.0, 12.0, 14.0];
    vec![
        preset("rock", "Rock básico", &[("kick", &[0.0, 8.0]), ("snare", &[4.0, 12.0]), ("hihat", HH8)]),
        preset("pop", "Pop", &[("kick", &[0.0, 6.0, 8.0]), ("snare", &[4.0, 12.0]), ("hihat", HH8)]),
        preset(
            "four-floor",
            "Four on the floor",
            &[("kick", &[0.0, 4.0, 8.0, 12.0]), ("clap", &[4.0, 12.0]), ("hihat", &[2.0, 6.0, 10.0, 14.0])],
        ),
        preset("hiphop", "Hip-hop", &[("kick", &[0.0, 10.0]), ("snare", &[4.0, 12.0]), ("hihat", HH8)]),
    ]
});
