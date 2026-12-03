//! Prueba de voz del karaoke («así canto yo»), analysis/voiceProfile.ts.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VoiceTestFrame {
    pub t: f64,
    pub db: f64,
    #[serde(default)]
    pub midi: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceProfile {
    pub noise_db: f64,
    pub voice_db: f64,
    #[serde(default)]
    pub hold_midi: Option<f64>,
    pub wobble: f64,
    #[serde(default)]
    pub low: Option<f64>,
    #[serde(default)]
    pub high: Option<f64>,
    pub clarity: f64,
    pub at: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    pub gate_db: Option<f64>,
    pub deadzone: f64,
    pub offset_tau: f64,
}

/// Tramos de la prueba (s): silencio, «aaa», sirena y total.
pub struct VoiceTestRanges {
    pub silence: [f64; 2],
    pub hold: [f64; 2],
    pub siren: [f64; 2],
    pub total: f64,
}

pub const VOICE_TEST: VoiceTestRanges = VoiceTestRanges { silence: [0.3, 2.0], hold: [2.6, 6.0], siren: [6.2, 10.0], total: 10.0 };

fn sorted(a: &[f64]) -> Vec<f64> {
    let mut s = a.to_vec();
    s.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
    s
}

pub(crate) fn median(a: &[f64]) -> Option<f64> {
    if a.is_empty() {
        return None;
    }
    let s = sorted(a);
    Some(s[s.len() >> 1])
}

pub(crate) fn pct(a: &[f64], p: f64) -> Option<f64> {
    if a.is_empty() {
        return None;
    }
    let s = sorted(a);
    let i = ((s.len() - 1) as f64).min((s.len() as f64 * p).floor());
    Some(s[i as usize])
}

pub fn analyze_voice_test(frames: &[VoiceTestFrame], now: f64) -> VoiceProfile {
    let in_r = |r: [f64; 2]| frames.iter().filter(|f| f.t >= r[0] && f.t < r[1]).cloned().collect::<Vec<_>>();
    let sil = in_r(VOICE_TEST.silence);
    let hold = in_r(VOICE_TEST.hold);
    let siren = in_r(VOICE_TEST.siren);
    let noise_db = median(&sil.iter().map(|f| f.db).collect::<Vec<_>>()).unwrap_or(-60.0);
    let voiced: Vec<&VoiceTestFrame> = hold.iter().filter(|f| f.midi.is_some()).collect();
    let voice_db = median(&voiced.iter().map(|f| f.db).collect::<Vec<_>>())
        .or_else(|| median(&hold.iter().map(|f| f.db).collect::<Vec<_>>()))
        .unwrap_or(noise_db);
    let hold_midi = median(&voiced.iter().map(|f| f.midi.unwrap()).collect::<Vec<_>>());
    let mut dev = Vec::new();
    for f in &voiced {
        let near: Vec<f64> = voiced.iter().filter(|g| (g.t - f.t).abs() <= 0.25).map(|g| g.midi.unwrap()).collect();
        if let Some(m) = median(&near) {
            if near.len() >= 3 {
                dev.push((f.midi.unwrap() - m).abs());
            }
        }
    }
    let siren_midi: Vec<f64> = siren.iter().filter_map(|f| f.midi).collect();
    VoiceProfile {
        noise_db,
        voice_db,
        hold_midi,
        wobble: median(&dev).unwrap_or(0.5),
        low: pct(&siren_midi, 0.05),
        high: pct(&siren_midi, 0.95),
        clarity: if hold.is_empty() { 0.0 } else { voiced.len() as f64 / hold.len() as f64 },
        at: now,
    }
}

/// Del perfil a los ajustes del karaoke. Sin perfil (o con una prueba que no oyó la voz), los de siempre.
pub fn voice_settings(p: Option<&VoiceProfile>) -> VoiceSettings {
    let base = VoiceSettings { gate_db: None, deadzone: 1.0, offset_tau: 0.4 };
    let Some(p) = p else { return base };
    if p.clarity < 0.3 || p.voice_db - p.noise_db < 6.0 {
        return base;
    }
    let gate_db = (-58f64).max((-18f64).min(p.noise_db + 0.35 * (p.voice_db - p.noise_db)));
    let w = 0f64.max(1f64.min((p.wobble - 0.15) / 0.6));
    VoiceSettings { gate_db: Some(gate_db), deadzone: 1.0 + 1.2 * w, offset_tau: 0.4 + 0.3 * w }
}
