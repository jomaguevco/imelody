//! Lo que hay en Explorar (las tarjetas) y la lógica sin interfaz de ExplorePanel.tsx: apartados, estilos, canciones
//! propias en localStorage (userSongs.ts), tonalidad y transporte, y las partituras de la biblioteca como canciones.
use std::cell::RefCell;
use std::sync::{Arc, LazyLock};

use imelody_core::analysis::listen::{js_round, spell_pitch_class, ListenInstrument};
use imelody_core::score::analysis::analyze_score;
use imelody_core::score::musicxml::{merge_music_xml, parse_music_xml, repair_omr_pages, MusicXmlSource, Score};
use imelody_core::songs::songbook::{SongbookEntry, SongbookSection, SONGBOOK};
use imelody_core::tab::tab::TabEvent;
use imelody_core::theory::chord::{chord, chord_symbol, parse_chord_symbol, Chord};
use imelody_core::theory::key::{Key, Mode};
use imelody_core::theory::note::{chroma, note_to_ascii};
use serde_json::{json, Value};
use wasm_bindgen::JsValue;

use crate::js;

pub const KNOWN_KEY: &str = "imelody.explore.known";
pub const KIND_KEY: &str = "imelody.explore.instrument";
pub const CATEGORY_KEY: &str = "imelody.explore.category";
pub const SONG_TAB_KEY: &str = "imelody.explore.songTab";
pub const LISTEN_SESSION_KEY: &str = "imelody.listen.session";
pub const USER_SONGS_KEY: &str = "imelody.songbook.user";
/// Aviso a las pestañas abiertas de que el cancionero propio cambió (USER_SONGS_EVENT).
pub const USER_SONGS_EVENT: &str = "imelody-user-songs";
/// SHARED_PROGRESSION_KEY de ProgressionPanel y TAB_REQUEST_KEY de TabsPanel.
pub const SHARED_PROGRESSION_KEY: &str = "imelody.progressions.shared";
pub const TAB_REQUEST_KEY: &str = "imelody.tabs.request";

pub const DIFF: [&str; 4] = ["", "Fácil", "Intermedia", "Avanzada"];

/// Del diagrama al nombre del cancionero.
pub fn good_for(kind: &str) -> &'static str {
    match kind {
        "ukelele" => "ukulele",
        "bass" => "bass",
        "charango" => "charango",
        "violin" => "violin",
        "piano" => "piano",
        _ => "guitar",
    }
}

/// Lo que escucha la práctica.
pub fn listen(kind: &str) -> ListenInstrument {
    match kind {
        "ukelele" => ListenInstrument::Ukulele,
        "bass" => ListenInstrument::Bass,
        "charango" => ListenInstrument::Charango,
        "violin" => ListenInstrument::Violin,
        "piano" => ListenInstrument::Piano,
        _ => ListenInstrument::Acoustic,
    }
}

/// Afinación de la tablatura (el piano no tiene).
pub fn tuning_id(kind: &str) -> Option<&'static str> {
    match kind {
        "guitar" => Some("guitar"),
        "ukelele" => Some("ukulele"),
        "bass" => Some("bass"),
        "charango" => Some("charango"),
        "violin" => Some("violin"),
        _ => None,
    }
}

/* ---------------- Apartados y estilos ---------------- */

pub const CATEGORIES: [(&str, &str, &str); 2] = [
    ("songs", "Canciones", "Para acompañar con acordes: el cancionero, las tuyas y las que salen de tus vídeos."),
    (
        "works",
        "Obras y partituras",
        "Piezas escritas nota a nota (clásica y tus partituras): se tocan leyendo la melodía. Si una obra tiene armonía, se muestra aparte, solo para acompañar.",
    ),
];

pub const FAMILIES: [(&str, &str, &str); 10] = [
    ("rockroll", "Blues y rock and roll", "rock and roll|^blues|rhythm and blues|doo-wop"),
    ("japan", "Japonesa y anime", "j-pop|japonesa|anime"),
    ("latin", "Latina y flamenco", "latin|regguet|reguet|son |son$|cubano|mexican|jarocho|flamenco|cha-cha|bossa|reggae"),
    ("kids", "Infantil y tradicional", "infantil|navidad|celebraci|tradicional|gospel"),
    ("jazz", "Jazz", "jazz"),
    ("folk", "Folk y country", "folk|country"),
    ("electro", "Electrónica, disco y funk", "electr|disco|synth|funk"),
    ("ballad", "Baladas y soul", "balada|soul"),
    ("rock", "Rock", "rock|grunge|punk|britpop"),
    ("pop", "Pop", "pop"),
];

thread_local! {
    static FAMILY_RE: Vec<js_sys::RegExp> = FAMILIES.iter().map(|f| js_sys::RegExp::new(f.2, "i")).collect();
    static FAMILY_CACHE: RefCell<std::collections::HashMap<String, &'static str>> = RefCell::default();
}

/// La familia de un género (manda el primero: «Pop / rock» es pop; «Rock / country», rock).
pub fn family_of(genre: &str) -> &'static str {
    if let Some(f) = FAMILY_CACHE.with(|c| c.borrow().get(genre).copied()) {
        return f;
    }
    let first = genre.split('/').next().unwrap_or("").trim();
    let f = FAMILY_RE.with(|re| {
        let hit = |t: &str| re.iter().position(|r| r.test(t));
        hit(first).or_else(|| hit(genre)).map(|i| FAMILIES[i].0).unwrap_or("other")
    });
    FAMILY_CACHE.with(|c| c.borrow_mut().insert(genre.to_string(), f));
    f
}

/* ---------------- Las tarjetas ---------------- */

/// Una tarjeta de Explorar: del cancionero, tuya, de un vídeo o una partitura de tu biblioteca.
#[derive(Clone, Debug, PartialEq)]
pub struct Entrada {
    /// "book" | "user" | "video" | "listen" | "score".
    pub origen: &'static str,
    /// La canción (en una partitura, cuando ya se abrió).
    pub song: Option<Arc<SongbookEntry>>,
    /// La canción propia tal como está guardada (sourceId, sheet, downloadedFrom…).
    pub crudo: Option<Arc<Value>>,
    /// Partitura: su ScoreMeta.
    pub meta: Option<Arc<Value>>,
    /// Partitura de una sola línea melódica, y para qué instrumentos está escrita.
    pub melodic: bool,
    pub parts_text: String,
}

pub fn texto(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

impl Entrada {
    pub fn id(&self) -> String {
        match (&self.meta, &self.song) {
            (Some(m), _) => format!("score-{}", texto(m, "id")),
            (None, Some(s)) => s.id.clone(),
            _ => String::new(),
        }
    }
    pub fn title(&self) -> String {
        match (&self.song, &self.meta) {
            (Some(s), _) => s.title.clone(),
            (None, Some(m)) => texto(m, "title"),
            _ => String::new(),
        }
    }
    pub fn category(&self) -> &'static str {
        if self.origen == "score" {
            return "works";
        }
        if self.origen != "book" {
            return "songs";
        }
        let s = self.song.as_ref().unwrap();
        if s.artist.contains("Ejercicio") {
            return "exercises";
        }
        if s.genre.to_lowercase().contains("clásica") {
            return "works";
        }
        "songs"
    }
    pub fn mine(&self) -> bool {
        matches!(self.origen, "user" | "video" | "listen")
    }
    /// Vídeo del que salió la canción.
    pub fn source_id(&self) -> Option<String> {
        if self.origen != "video" {
            return None;
        }
        self.crudo.as_ref().and_then(|c| c.get("sourceId")).and_then(Value::as_str).map(String::from)
    }
}

pub fn origin_label(origen: &str) -> &'static str {
    match origen {
        "user" | "listen" => "Tuya",
        "video" => "De un vídeo",
        "score" => "Partitura",
        _ => "",
    }
}

pub fn category_label(id: &str) -> &'static str {
    CATEGORIES.iter().find(|c| c.0 == id).map(|c| c.1).unwrap_or("")
}

/// El cancionero, una sola vez.
pub static BOOK: LazyLock<Vec<Arc<SongbookEntry>>> = LazyLock::new(|| SONGBOOK.iter().cloned().map(Arc::new).collect());

/* ---------------- Canciones propias (userSongs.ts) ---------------- */

/// Las canciones propias guardadas (las que tienen id y secciones), tal cual.
pub fn load_user_songs() -> Vec<Value> {
    let list: Value = js::storage_get(USER_SONGS_KEY).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
    match list {
        Value::Array(a) => a
            .into_iter()
            .filter(|s| s.get("id").is_some_and(|id| !matches!(id, Value::Null | Value::Bool(false)) && id.as_str() != Some("")) && s.get("sections").is_some_and(Value::is_array))
            .collect(),
        _ => vec![],
    }
}

pub fn save_user_songs(list: &[Value]) {
    js::storage_set(USER_SONGS_KEY, &serde_json::to_string(list).unwrap_or_else(|_| "[]".into()));
    if let Ok(e) = web_sys::Event::new(USER_SONGS_EVENT) {
        let _ = js::window().dispatch_event(&e);
    }
}

pub fn upsert_user_song(song: Value) {
    let id = texto(&song, "id");
    let mut list: Vec<Value> = load_user_songs().into_iter().filter(|s| texto(s, "id") != id).collect();
    list.insert(0, song);
    save_user_songs(&list);
}

pub fn remove_user_song(id: &str) {
    let list: Vec<Value> = load_user_songs().into_iter().filter(|s| texto(s, "id") != id).collect();
    save_user_songs(&list);
}

/// `mia-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.
pub fn new_song_id() -> String {
    let base36 = |x: f64| js_sys::Number::from(x).to_string_with_radix(36).map(String::from).unwrap_or_default();
    let r = base36(js_sys::Math::random());
    format!("mia-{}-{}", base36(js_sys::Date::now()), r.chars().skip(2).take(4).collect::<String>())
}

pub fn now_iso() -> String {
    js_sys::Date::new_0().to_iso_string().into()
}

/// Los números enteros como los escribe JSON.stringify (90, no 90.0).
pub fn enteros(v: &mut Value) {
    match v {
        Value::Number(n) => {
            if let Some(f) = n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 9e15 && !n.is_i64() && !n.is_u64()) {
                *v = json!(f as i64);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(enteros),
        Value::Object(o) => o.values_mut().for_each(enteros),
        _ => {}
    }
}

/// Una canción propia como entrada del cancionero (para tocarla).
pub fn entrada_propia(v: Value) -> Option<Entrada> {
    let song: SongbookEntry = serde_json::from_value(v.clone()).ok()?;
    let origen = match v.get("origin").and_then(Value::as_str) {
        Some("video") => "video",
        Some("listen") => "listen",
        _ => "user",
    };
    Some(Entrada { origen, song: Some(Arc::new(song)), crudo: Some(Arc::new(v)), meta: None, melodic: false, parts_text: String::new() })
}

/* ---------------- Tonalidad y transporte ---------------- */

/// Tonalidad de la canción transportada, para escribir bien sostenidos y bemoles.
pub fn song_key(song: &SongbookEntry, semis: i32) -> Key {
    let c = parse_chord_symbol(&song.key).or_else(|| parse_chord_symbol("C")).unwrap();
    let pc = (chroma(&c.root) + semis + 120).rem_euclid(12);
    let mode = if c.kind == "minor" { Mode::Minor } else { Mode::Major };
    Key { tonic: spell_pitch_class(pc, Some(&Key { tonic: c.root, mode })), mode }
}

/// Un acorde del cancionero, transportado `semis` semitonos.
pub fn transposed(symbol: &str, semis: i32, k: &Key) -> Option<Chord> {
    let c = parse_chord_symbol(symbol)?;
    if semis == 0 {
        return Some(c);
    }
    let root = spell_pitch_class((chroma(&c.root) + semis + 120).rem_euclid(12), Some(k));
    let mut out = chord(&root, &c.kind).ok()?;
    if let Some(b) = &c.bass {
        out.bass = Some(spell_pitch_class((chroma(b) + semis + 120).rem_euclid(12), Some(k)));
    }
    Some(out)
}

/* ---------------- Partituras de la biblioteca ---------------- */

/// Instrumentos de un solo pentagrama en clave de sol: una clave de fa leída ahí es un error (TREBLE_HINT).
fn treble_hint(t: &str) -> bool {
    js_sys::RegExp::new(r"viol[ií]n(?!ch)|vln|flaut|flute|ukel|ukul|charango|oboe|clarinet|sax|trompet|trumpet|soprano", "i").test(t)
}

/// loadLibraryScore (scoreLoader.ts) sin el XML para dibujar: une páginas, repara lo leído de PDF y la lee.
pub async fn load_library_score(meta: &Value) -> Result<Score, String> {
    let bridge = js::get(&js::get(&js::window(), "imelodyDesktop"), "scores");
    if bridge.is_undefined() || bridge.is_null() {
        return Err("Necesita la app de escritorio.".into());
    }
    let id = texto(meta, "id");
    let pages = js::call_async(&bridge, "read", &[JsValue::from_str(&id)]).await.map_err(|e| e.as_string().unwrap_or_else(|| js_error(&e)))?;
    let pages: Vec<String> = serde_wasm_bindgen::from_value(pages).unwrap_or_default();
    if pages.is_empty() {
        return Err("La partitura no tiene páginas leídas.".into());
    }
    let read = if texto(meta, "kind") == "musicxml" { pages } else { repair_omr_pages(&pages, treble_hint(&format!("{} {}", texto(meta, "title"), texto(meta, "source"))))? };
    let merged = if read.len() > 1 { merge_music_xml(&read)? } else { read[0].clone() };
    let mut score = parse_music_xml(MusicXmlSource::Text(merged))?;
    if score.title.is_empty() {
        score.title = texto(meta, "title");
    }
    Ok(score)
}

fn js_error(e: &JsValue) -> String {
    let m = js::get(e, "message");
    m.as_string().unwrap_or_else(|| format!("{e:?}"))
}

/// Una partitura de la biblioteca como canción de Explorar: sus acordes compás a compás.
pub async fn song_from_score(meta: &Value) -> Result<(SongbookEntry, bool, String), String> {
    let score = load_library_score(meta).await?;
    let b = analyze_score(&score)?;
    let beats = b.time_signature.split('/').next().and_then(|x| x.trim().parse::<f64>().ok()).filter(|x| *x != 0.0 && x.is_finite()).unwrap_or(4.0);
    let mut by_measure: Vec<(usize, Vec<String>)> = vec![];
    for c in &b.chords {
        let Some(ch) = &c.chord else { continue };
        match by_measure.iter_mut().find(|x| x.0 == c.measure) {
            Some(x) => x.1.push(chord_symbol(ch)),
            None => by_measure.push((c.measure, vec![chord_symbol(ch)])),
        }
    }
    let mut bars: Vec<String> = vec![];
    let mut previous = String::new();
    for m in 0..b.measures {
        let list = by_measure.iter().find(|x| x.0 == m).map(|x| &x.1);
        let bar = match list {
            Some(l) if !l.is_empty() => l.join(" "),
            _ => previous.clone(),
        };
        if bar.is_empty() {
            continue;
        }
        bars.push(bar);
        if let Some(last) = list.and_then(|l| l.last()) {
            previous = last.clone();
        }
    }
    let mut sections = vec![];
    let mut i = 0;
    while i < bars.len() {
        let fin = bars.len().min(i + 8);
        sections.push(SongbookSection { name: format!("Compases {}–{}", i + 1, fin), bars: bars[i..fin].to_vec(), repeat: None });
        i += 8;
    }
    let melodic = b.max_chord <= 2 || b.mean_chord < 1.35;
    let parts_text = b.parts.iter().map(|p| p.name.clone()).filter(|n| !n.is_empty()).collect::<Vec<_>>().join(", ");
    let key = format!("{}{}", note_to_ascii(&b.key.tonic), if b.key.mode == Mode::Minor { "m" } else { "" });
    let song = SongbookEntry {
        id: format!("score-{}", texto(meta, "id")),
        title: if b.title.is_empty() { texto(meta, "title") } else { b.title.clone() },
        artist: if b.composer.is_empty() { "Tu biblioteca de partituras".into() } else { b.composer.clone() },
        year: None,
        genre: "Partitura".into(),
        key,
        tempo: js_round(b.tempo),
        beats,
        difficulty: if b.difficulty <= 2 { 1.0 } else if b.difficulty <= 3 { 2.0 } else { 3.0 },
        capo: None,
        strum: None,
        sections,
        melody: None,
        good_for: b.fits.iter().filter(|f| f.outside == 0).map(|f| f.id.to_string()).collect(),
        public_domain: false,
        tip: Some(if melodic {
            "Es una línea melódica escrita nota a nota: se toca leyendo la partitura o la tablatura, no con acordes.".into()
        } else {
            "La armonía está deducida de las notas de la partitura y sirve para acompañar; la obra se toca leyendo sus notas.".into()
        }),
    };
    Ok((song, melodic, parts_text))
}

/// Lo que suena en una parte, agrupado por momentos: para la tablatura (scoreEvents de scoreLoader.ts).
pub fn score_events(score: &Score, part: usize) -> Vec<TabEvent> {
    let notes = score.parts.get(part).map(|p| p.notes.as_slice()).unwrap_or(&[]);
    let mut by_start: Vec<TabEvent> = vec![];
    for n in notes {
        if n.tie_stop || n.grace {
            continue;
        }
        let key = js_round(n.start * 1000.0) / 1000.0;
        match by_start.iter_mut().find(|e| e.start == key) {
            Some(e) => {
                e.midis.push(n.midi);
                let d = if n.duration != 0.0 { n.duration } else { e.duration };
                e.duration = e.duration.min(d);
            }
            None => by_start.push(TabEvent { start: key, duration: n.duration, midis: vec![n.midi], hint: None, exact: None }),
        }
    }
    by_start.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
    by_start
}

/* ---------------- Editor ---------------- */

#[derive(Clone, Debug, PartialEq)]
pub struct Borrador {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub key: String,
    pub tempo: f64,
    pub beats: f64,
    pub capo: f64,
    pub strum: String,
    pub text: String,
    pub tip: String,
}

impl Borrador {
    pub fn vacio() -> Borrador {
        Borrador {
            id: String::new(),
            title: String::new(),
            artist: String::new(),
            key: "C".into(),
            tempo: 90.0,
            beats: 4.0,
            capo: 0.0,
            strum: "A · A R · R A R".into(),
            text: "Estrofa: C G | Am F x2\nEstribillo: F G | C".into(),
            tip: String::new(),
        }
    }
}

/// Un número de un input (Number(e.target.value)): vacío es 0, lo que no se entiende es NaN.
pub fn numero(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() {
        0.0
    } else {
        t.parse().unwrap_or(f64::NAN)
    }
}
