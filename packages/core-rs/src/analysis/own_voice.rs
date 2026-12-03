//! ¿Es TU voz o la de un vídeo que suena en el PC? (analysis/ownVoice.ts).
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

use super::lyrics::{is_js_space, js_trim};

/// El PC suena si pasa de esto (dBFS RMS).
pub const PC_AUDIBLE_DB: f64 = -55.0;
/// Cuánto por encima de lo que explicaría el PC tiene que estar el micro para ser tu voz (solo por nivel).
const MARGIN: f64 = 10.0;

fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Una decisión registrada: [micro, PC, acoplamiento, ¿tu voz?] (redondeados como en TS).
pub type LogEntry = (f64, f64, Option<f64>, bool);

#[derive(Default, Serialize)]
pub struct OwnVoiceGate {
    diffs: Vec<f64>,
    pub log: Vec<LogEntry>,
}

impl OwnVoiceGate {
    pub fn new() -> Self {
        Self::default()
    }

    /// Un trozo de micro con el PC sonando a `pc_db`: ¿es tu voz? (y aprende de paso).
    pub fn judge(&mut self, mic_db: f64, pc_db: f64) -> bool {
        if pc_db < PC_AUDIBLE_DB {
            return self.note(mic_db, pc_db, None, true);
        }
        let diff = mic_db - pc_db;
        self.diffs.push(diff);
        if self.diffs.len() > 900 {
            self.diffs.remove(0);
        }
        match self.coupling() {
            None => self.note(mic_db, pc_db, None, diff > 6.0),
            Some(cpl) => self.note(mic_db, pc_db, Some(cpl), diff > cpl + MARGIN),
        }
    }

    /// Lo normal que se cuela del PC (micro − PC, dB; percentil 25), o None si aún no se sabe.
    pub fn coupling(&self) -> Option<f64> {
        if self.diffs.len() < 25 {
            return None;
        }
        let mut s = self.diffs.clone();
        s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        Some(s[(s.len() as f64 * 0.25).floor() as usize])
    }

    fn note(&mut self, m: f64, p: f64, c: Option<f64>, v: bool) -> bool {
        self.log.push((js_round(m), js_round(p), c.map(js_round), v));
        if self.log.len() > 600 {
            self.log.remove(0);
        }
        v
    }
}

thread_local! {
    /// El aprendizaje compartido (`ownVoice` de TS).
    pub static OWN_VOICE: Rc<RefCell<OwnVoiceGate>> = Rc::new(RefCell::new(OwnVoiceGate::new()));
}

/// Por encima de esta correlación, el micro va al ritmo del PC: es el PC.
const FOLLOWS: f64 = 0.55;
/// Por debajo, el micro claramente no sigue al PC.
const INDEPENDENT: f64 = 0.25;

pub struct OwnVoiceTrack {
    mic: Vec<f64>,
    pc: Vec<f64>,
    /// Última correlación medida.
    pub corr: f64,
    gate: Rc<RefCell<OwnVoiceGate>>,
}

impl Default for OwnVoiceTrack {
    fn default() -> Self {
        OwnVoiceTrack::new(OWN_VOICE.with(|g| g.clone()))
    }
}

impl OwnVoiceTrack {
    pub fn new(gate: Rc<RefCell<OwnVoiceGate>>) -> Self {
        OwnVoiceTrack { mic: Vec::new(), pc: Vec::new(), corr: 0.0, gate }
    }

    pub fn judge(&mut self, mic_db: f64, pc_db: f64) -> bool {
        self.mic.push(mic_db);
        self.pc.push(pc_db);
        if self.mic.len() > 28 {
            self.mic.remove(0);
            self.pc.remove(0);
        }
        let by_level = self.gate.borrow_mut().judge(mic_db, pc_db);
        if pc_db < PC_AUDIBLE_DB {
            return by_level;
        }
        self.corr = self.follow();
        if self.corr > FOLLOWS {
            return false;
        }
        let cpl = self.gate.borrow().coupling();
        by_level || (self.corr < INDEPENDENT && cpl.is_none_or(|c| mic_db - pc_db > c))
    }

    /// Correlación máxima entre los volúmenes del micro y del PC (retrasos de 0 a 3 trozos).
    fn follow(&self) -> f64 {
        let n = self.mic.len();
        if n < 12 {
            return 0.0;
        }
        let mut best = 0.0;
        for lag in 0..=3 {
            let k = n - lag;
            let (mut mm, mut pm) = (0.0, 0.0);
            for i in 0..k {
                mm += self.mic[i + lag];
                pm += self.pc[i];
            }
            mm /= k as f64;
            pm /= k as f64;
            let (mut sxy, mut sxx, mut syy) = (0.0, 0.0, 0.0);
            for i in 0..k {
                let a = self.mic[i + lag] - mm;
                let b = self.pc[i] - pm;
                sxy += a * b;
                sxx += a * a;
                syy += b * b;
            }
            let r = if sxx > 1e-6 && syy > 1e-6 { sxy / (sxx * syy).sqrt() } else { 0.0 };
            if r > best {
                best = r;
            }
        }
        best
    }
}

/// Volumen RMS de un trozo (muestras `Float32Array`), en dBFS.
pub fn rms_db(d: &[f32]) -> f64 {
    let mut s = 0.0;
    for &x in d {
        s += x as f64 * x as f64;
    }
    10.0 * (s / 1f64.max(d.len() as f64) + 1e-12).log10()
}

/// Canonicalize de las expresiones /i de JS (sin la bandera u): mayúscula simple por unidad UTF-16, sin pasar de
/// no ASCII a ASCII. Se aplica a la entrada y el patrón se escribe ya en mayúsculas.
fn js_canon(text: &str) -> String {
    text.chars()
        .map(|c| {
            if (c as u32) > 0xFFFF {
                return c;
            }
            let mut up = c.to_uppercase();
            match (up.next(), up.next()) {
                (Some(u), None) if (u as u32) <= 0xFFFF && !((c as u32) >= 128 && (u as u32) < 128) => u,
                _ => c,
            }
        })
        .collect()
}

const S: &str = r"[\t\n\x0B\x0C\r \u{A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}]";
const DOT: &str = r"[^\n\r\u{2028}\u{2029}]";

static HALLUCINATION: LazyLock<Regex> = LazyLock::new(|| {
    let p = r"^S*[¡¿]?S*(GRACIAS( POR (VER|MIRAR|SU ATENCI[OÓ]N))?|MUCHAS GRACIAS|THANK YOU( FOR WATCHING)?|THANKS( FOR WATCHING)?|BYE|SUBT[IÍ]TULOS.*AMARA\.ORG.*|SUBT[IÍ]TULOS (REALIZADOS|HECHOS) POR.*|SUSCR[IÍ]BETE.*|AMARA\.ORG|\.+|…|M+|E?H+M+|MUSIC|M[UÚ]SICA)S*[.!?…]*S*$";
    Regex::new(&p.replace("S*", &format!("{S}*")).replace(".*", &format!("{DOT}*"))).unwrap()
});

static STOP: LazyLock<Regex> = LazyLock::new(|| {
    let p = r"^S*[¡¿]?S*((OK(EY)?|VALE|BUENO|NO),?S*)?(PARA|P[AÁ]RALE|BASTA|YA BASTA|C[AÁ]LLATE|SILENCIO|STOP|CANCELA(R)?|OLV[IÍ]DALO|D[EÉ]JALO|YA( EST[AÁ])?|LISTO|NADA|NO,? GRACIAS|GRACIAS|ESO ES TODO|YA NO|DET[EÉ]NTE|SHH+|ADI[OÓ]S|CHAO|CHAU)(,?S*(DYLI|DILI|DAILY))?S*[.!?…]*S*$";
    Regex::new(&p.replace("S*", &format!("{S}*"))).unwrap()
});

/// Lo que Whisper «oye» en el ruido o en los silencios: no es nadie hablando.
pub fn is_hallucination(text: &str) -> bool {
    let t = js_trim(text);
    t.is_empty() || HALLUCINATION.is_match(&js_canon(t))
}

/// «Para», «basta», «cállate»…: frases cortas (hasta 4 palabras) que cortan la conversación.
pub fn is_stop_phrase(text: &str) -> bool {
    let t = js_trim(text);
    // `"".split(/\s+/)` da [""]: una parte.
    let mut parts = 1;
    let mut in_ws = false;
    for c in t.chars() {
        if is_js_space(c) {
            if !in_ws {
                parts += 1;
            }
            in_ws = true;
        } else {
            in_ws = false;
        }
    }
    parts <= 4 && STOP.is_match(&js_canon(text))
}
