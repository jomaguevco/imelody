//! Letra oficial de una canción en LRCLIB (https://lrclib.net: libre, sin clave). Solo se envían el
//! artista, el título y la duración; nada del usuario. Es lyricsOnline.cjs de la versión de Electron.
//!
//! Los títulos de YouTube vienen sucios («Hoobastank - The Reason (Official Music Video)»,
//! «SHISHAMO「中庭の少女たち」»): se limpian, se prueban los dos órdenes (artista - canción y canción -
//! artista) y, si no, una búsqueda libre. Solo se acepta un resultado cuyo título Y artista aparezcan en lo
//! que se sabe del vídeo y que dure lo mismo (±8 s): mejor sin letra oficial que con la de otra canción.
//! Las pruebas de paridad (tests/paridad/letras.json) comprueban que todo da lo mismo que en JavaScript.
use regex::Regex;
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;
use unicode_normalization::UnicodeNormalization;

const API: &str = "https://lrclib.net/api";
const USER_AGENT: &str = "iMelody (https://github.com/)";
const MAX_DIF_DURACION: f64 = 8.0;

/// Palabras que en un título de vídeo no son ni el artista ni la canción (en este orden, como en JS).
const RUIDO: &[&str] = &[
    "official music video", "official lyric video", "official lyrics video", "official video", "official audio", "official visualizer",
    "official tour lyric video", "official soundtrack", "music video", "lyric video", "lyrics video", "video oficial", "video clip", "videoclip",
    "audio oficial", "letra oficial", "con letra", "official", "oficial", "lyrics", "lyric", "letra", "audio", "video", "visualizer",
    "mv", "pv", "hd", "hq", "4k", "1080p", "720p", "remastered", "remaster", "upgrade", "clip", "full song", "full version",
];

macro_rules! re {
    ($s:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        R.get_or_init(|| Regex::new($s).unwrap())
    }};
}

/// Para comparar: minúsculas, sin tildes ni signos (deja letras de cualquier alfabeto y números).
pub fn norm(s: &str) -> String {
    let sin_tildes: String = s.nfkd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect::<String>().to_lowercase();
    re!(r"[^\p{L}\p{N}]+").replace_all(&sin_tildes, " ").trim().to_string()
}

pub fn compacto(s: &str) -> String {
    norm(s).replace(' ', "")
}

fn sep_antes(c: char) -> bool {
    c.is_whitespace() || "-_|/".contains(c)
}

fn sep_despues(c: char) -> bool {
    c.is_whitespace() || "-_|/.,!".contains(c)
}

/// ¿Empieza `t` con la palabra (sin distinguir mayúsculas; un espacio de la palabra vale por varios)?
/// Devuelve cuántos bytes ocupa.
fn empieza_con(t: &str, palabra: &str) -> Option<usize> {
    let mut it = t.char_indices().peekable();
    for w in palabra.chars() {
        if w == ' ' {
            let mut alguno = false;
            while let Some((_, c)) = it.peek() {
                if c.is_whitespace() {
                    alguno = true;
                    it.next();
                } else {
                    break;
                }
            }
            if !alguno {
                return None;
            }
        } else {
            let (_, c) = it.next()?;
            if !c.to_lowercase().eq(w.to_lowercase()) {
                return None;
            }
        }
    }
    Some(it.peek().map_or(t.len(), |(i, _)| *i))
}

/// Una pasada de NOISE_RE con reemplazo '$1': `(^|[\s\-_|/])(palabras)(?=$|[\s\-_|/.,!])`, global.
/// Igual que el motor de JS: en cada posición prueba primero «^» (solo al principio) y luego un separador;
/// dentro de cada uno, las palabras en orden, y vale la primera seguida de fin o separador.
fn quitar_ruido_una_vez(t: &str) -> String {
    let mut out = String::with_capacity(t.len());
    let mut i = 0;
    'fuera: while i < t.len() {
        let c = t[i..].chars().next().unwrap();
        let mut intentos: Vec<(usize, usize)> = Vec::new(); // (largo del separador, dónde empieza la palabra)
        if i == 0 {
            intentos.push((0, 0));
        }
        if sep_antes(c) {
            intentos.push((c.len_utf8(), i + c.len_utf8()));
        }
        for (pre, ini) in intentos {
            for p in RUIDO {
                if let Some(n) = empieza_con(&t[ini..], p) {
                    let fin = ini + n;
                    if fin == t.len() || t[fin..].chars().next().is_some_and(sep_despues) {
                        out.push_str(&t[i..i + pre]);
                        i = fin;
                        continue 'fuera;
                    }
                }
            }
        }
        out.push(c);
        i += c.len_utf8();
    }
    out
}

/// Quita el ruido de un trozo de título: «(Official Video)», «ft. Alguien», «(1972)», «MV»…
pub fn quitar_ruido(s: &str) -> String {
    let mut t = re!(r"(?i)\s+(?:ft|feat|featuring)\.?\s+.*$").replace(s, " ").into_owned();
    t = re!(r"\((?:19|20)\d\d\)").replace_all(&t, " ").into_owned();
    for _ in 0..3 {
        t = quitar_ruido_una_vez(&t);
    }
    t = re!(r#"["“”「」『』]"#).replace_all(&t, " ").into_owned();
    t = re!(r"\s+").replace_all(&t, " ").into_owned();
    t = re!(r"^[\s\-–—|/:·.,]+|[\s\-–—|/:·,]+$").replace_all(&t, "").into_owned();
    t.trim().to_string()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Par {
    pub artist: String,
    pub track: String,
}

/// Las parejas (artista, canción) que pueden estar en un título, de más a menos probable, y el título
/// limpio para una búsqueda libre.
pub fn analizar_titulo(crudo: &str) -> (Vec<Par>, String) {
    let titulo: String = crudo.nfkc().collect();
    let mut pares: Vec<Par> = Vec::new();
    let mut agregar = |a: &str, t: &str| {
        let (a, t) = (quitar_ruido(a), quitar_ruido(t));
        if t.is_empty() || a.is_empty() || compacto(&a) == compacto(&t) {
            return;
        }
        if !pares.iter().any(|p| compacto(&p.artist) == compacto(&a) && compacto(&p.track) == compacto(&t)) {
            pares.push(Par { artist: a, track: t });
        }
    };
    // Japonés: «ARTISTA「CANCIÓN」» (también 『』 y comillas).
    for m in re!(r#"([^「『"“【\[(（|]*?)\s*[「『"“]([^」』"”]+)[」』"”]"#).captures_iter(&titulo) {
        let antes = re!(r"^.*[】\])）|]").replace(&m[1], "").into_owned();
        if !antes.trim().is_empty() {
            agregar(&antes, &m[2]);
        }
    }
    let mut pelado = re!(r"[「『“]([^」』”]*)[」』”]").replace_all(&titulo, " - $1 - ").into_owned();
    loop {
        let nuevo = re!(r"\([^()]*\)|\[[^\[\]]*\]|【[^【】]*】|（[^（）]*）").replace_all(&pelado, " ").into_owned();
        if nuevo == pelado {
            break;
        }
        pelado = nuevo;
    }
    pelado = re!(r"\s+").replace_all(&pelado, " ").trim().to_string();
    let mut partes: Vec<String> = re!(r"\s+[-–—|/~]\s+|\s*[|｜]\s*|:\s+|\s+[-–—]|[-–—]\s+")
        .split(&pelado)
        .map(quitar_ruido)
        .filter(|s| !s.is_empty())
        .collect();
    if partes.len() < 2 {
        // «Depressing-The Strokes»: un guion sin espacios, solo si deja dos trozos con letras.
        let cs: Vec<(usize, char)> = pelado.char_indices().collect();
        let mut trozos = Vec::new();
        let mut desde = 0;
        for k in 1..cs.len().saturating_sub(1) {
            if cs[k].1 == '-' && cs[k - 1].1.is_alphabetic() && cs[k + 1].1.is_uppercase() {
                trozos.push(&pelado[desde..cs[k].0]);
                desde = cs[k].0 + 1;
            }
        }
        trozos.push(&pelado[desde..]);
        let apretados: Vec<String> = trozos.into_iter().map(quitar_ruido).filter(|s| !s.is_empty()).collect();
        if apretados.len() == 2 {
            partes = apretados;
        }
    }
    partes.truncate(4);
    for i in 0..partes.len() {
        for j in 0..partes.len() {
            if i != j {
                agregar(&partes[i], &partes[j]);
            }
        }
    }
    let limpio = [quitar_ruido(&partes.join(" ")), quitar_ruido(&pelado), titulo.clone()]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or_default();
    (pares, limpio)
}

/// El título de la canción en LRCLIB sin añadidos («(Remastered 2011)», «- Live»).
pub fn tema_base(t: &str) -> String {
    let a = re!(r"\s*[(\[].*?[)\]]").replace_all(t, " ");
    let b = re!(r"\s+-\s+.*$").replace(&a, "");
    let b = b.trim();
    if b.is_empty() { t.to_string() } else { b.to_string() }
}

/// Los artistas de un resultado («A, B & C feat. D» → cada uno).
pub fn artistas(a: &str) -> Vec<String> {
    re!(r"(?i)\s*(?:,|&|(?-u:\b)and(?-u:\b)|(?-u:\b)y(?-u:\b)|(?-u:\b)feat\.?|(?-u:\b)ft\.?|(?-u:\b)x(?-u:\b)|;|/)\s*")
        .split(a)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// ¿Aparece `aguja` en lo que se sabe del vídeo? Sin espacios (OneRepublic = One Republic).
pub fn contiene(pajar: &str, aguja: &str) -> bool {
    let n = compacto(aguja);
    if n.is_empty() {
        return false;
    }
    if n.chars().count() <= 2 {
        return format!(" {} ", norm(pajar)).contains(&format!(" {} ", norm(aguja)));
    }
    compacto(pajar).contains(&n)
}

fn texto(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        o => o.to_string(),
    }
}

fn hay(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(false) => false,
        Value::String(s) => !s.is_empty(),
        Value::Number(n) => n.as_f64() != Some(0.0),
        _ => true,
    }
}

/// Si un resultado de LRCLIB es la canción del vídeo, su puntuación; si no, None.
pub fn puntuar(r: &Value, pajar: &str, duracion: f64) -> Option<f64> {
    if !r.is_object() || hay(&r["instrumental"]) || (!hay(&r["syncedLyrics"]) && !hay(&r["plainLyrics"])) {
        return None;
    }
    let (tema, artista) = (texto(&r["trackName"]), texto(&r["artistName"]));
    // Entradas subidas con el título del vídeo tal cual: basura.
    if re!(r"(?i)official|music video|lyric video|\[|\]|【|】|(?-u:\b)4k(?-u:\b)").is_match(&format!("{tema} {artista}")) {
        return None;
    }
    let rd = r["duration"].as_f64().unwrap_or(0.0);
    let conocida = duracion > 0.0 && rd > 0.0;
    let dif = if conocida { (rd - duracion).abs() } else { 0.0 };
    if dif > MAX_DIF_DURACION {
        return None;
    }
    if !contiene(pajar, &tema_base(&tema)) && !contiene(pajar, &tema) {
        return None;
    }
    if !artistas(&artista).iter().any(|a| contiene(pajar, a)) && !contiene(pajar, &artista) {
        return None;
    }
    let album = texto(&r["albumName"]);
    let mut p = if hay(&r["syncedLyrics"]) { 10.0 } else { 0.0 } - dif;
    if !conocida {
        p -= 6.0; // sin duración no se puede comprobar que sea la misma versión
    }
    if re!(r"(?i)(?-u:\b)live(?-u:\b)|en vivo|karaoke|instrumental").is_match(&format!("{tema} {album}")) {
        p -= 3.0;
    }
    if album.is_empty() || re!(r"(?i)vevo|videos?$").is_match(&album) {
        p -= 1.0; // subida desde un vídeo, no desde el disco
    }
    Some(p)
}

fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| reqwest::Client::builder().user_agent(USER_AGENT).build().unwrap())
}

async fn pedir(params: &[(&str, &str)], limite: Duration) -> Result<Value, String> {
    let params: Vec<(&str, &str)> = params.iter().copied().filter(|(_, v)| !v.is_empty()).collect();
    let r = http()
        .get(format!("{API}/search"))
        .query(&params)
        .header("Lrclib-Client", USER_AGENT)
        .timeout(limite)
        .send()
        .await
        .map_err(|e| format!("LRCLIB: {e}"))?;
    if r.status().as_u16() == 404 {
        return Ok(Value::Null);
    }
    if !r.status().is_success() {
        return Err(format!("LRCLIB respondió {}", r.status().as_u16()));
    }
    r.json().await.map_err(|e| e.to_string())
}

fn resumen(r: &Value) -> Value {
    json!({
        "id": r["id"], "trackName": r["trackName"], "artistName": r["artistName"], "albumName": r["albumName"],
        "duration": r["duration"],
        "syncedLyrics": if hay(&r["syncedLyrics"]) { r["syncedLyrics"].clone() } else { Value::Null },
        "plainLyrics": if hay(&r["plainLyrics"]) { r["plainLyrics"].clone() } else { Value::Null },
    })
}

/// Busca la letra oficial. `info`: { title, duration (s), artist?, track?, uploader? }. Devuelve
/// { match, query } o { match: null, query }. Falla si no hay conexión (para no guardar «no encontrada»
/// cuando solo faltaba internet).
pub async fn buscar_oficial(info: &Value, limite: Duration) -> Result<Value, String> {
    let duracion = info["duration"].as_f64().unwrap_or(0.0);
    let (mut pares, limpio) = analizar_titulo(&texto(&info["title"]));
    let (artista, tema, subidor) = (texto(&info["artist"]), texto(&info["track"]), texto(&info["uploader"]));
    if !artista.is_empty() && !tema.is_empty() {
        pares.insert(0, Par { artist: quitar_ruido(&artista), track: quitar_ruido(&tema) });
    }
    if !subidor.is_empty() && subidor != artista {
        let up = re!(r"(?i)\s*-\s*Topic$").replace(&subidor, "");
        let up = re!(r"(?i)VEVO$").replace(&up, "").into_owned();
        for p in pares.clone() {
            if !pares.iter().any(|q| q.artist == up && q.track == p.track) {
                pares.push(Par { artist: up.clone(), track: p.track });
            }
        }
        if !pares.iter().any(|p| p.artist == up) {
            pares.push(Par { artist: up, track: limpio.clone() });
        }
    }
    let pajar = [texto(&info["title"]), artista.clone(), tema.clone(), subidor]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
    let mut vistos = std::collections::HashSet::new();
    let mut mejor: Option<(f64, Value, Value)> = None;
    let mut considerar = |res: Value, q: Value, mejor: &mut Option<(f64, Value, Value)>| {
        let lista = match res {
            Value::Array(a) => a,
            Value::Null => vec![],
            o => vec![o],
        };
        for r in lista {
            if !vistos.insert(r["id"].to_string()) {
                continue;
            }
            if let Some(s) = puntuar(&r, &pajar, duracion) {
                if mejor.as_ref().map_or(true, |(b, _, _)| s > *b) {
                    *mejor = Some((s, r, q.clone()));
                }
            }
        }
    };
    // 1. Artista y canción, en los dos órdenes (los primeros, los más probables).
    for p in pares.iter().take(6) {
        let res = pedir(&[("track_name", &p.track), ("artist_name", &p.artist)], limite).await?;
        considerar(res, json!({ "artist": p.artist, "track": p.track }), &mut mejor);
        if mejor.as_ref().is_some_and(|(_, r, _)| hay(&r["syncedLyrics"])) {
            break;
        }
    }
    // 2. Búsqueda libre con el título limpio.
    if mejor.is_none() {
        let mut consultas = vec![limpio.clone()];
        if !tema.is_empty() && !artista.is_empty() {
            let q = format!("{artista} {tema}");
            if q != limpio {
                consultas.push(q);
            }
        }
        for q in consultas {
            let res = pedir(&[("q", &q)], limite).await?;
            considerar(res, json!({ "q": q }), &mut mejor);
            if mejor.is_some() {
                break;
            }
        }
    }
    Ok(match mejor {
        Some((_, r, q)) => json!({ "match": resumen(&r), "query": q }),
        None => {
            let q = pares.first().map(|p| json!({ "artist": p.artist, "track": p.track })).unwrap_or(json!({ "q": limpio }));
            json!({ "match": null, "query": q })
        }
    })
}

/// Búsqueda con el artista y la canción que escribe el usuario («Buscar otra»): sin exigir que aparezcan
/// en el título; se admite otra versión (±30 s), pero se prefiere la más parecida.
pub async fn buscar_exacta(artista: &str, tema: &str, duracion: f64, limite: Duration) -> Result<Value, String> {
    let res = pedir(&[("track_name", tema), ("artist_name", artista)], limite).await?;
    let mut ok: Vec<(Value, f64)> = res
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|r| !hay(&r["instrumental"]) && (hay(&r["syncedLyrics"]) || hay(&r["plainLyrics"])))
        .map(|r| {
            let rd = r["duration"].as_f64().unwrap_or(0.0);
            let d = if duracion > 0.0 && rd > 0.0 { (rd - duracion).abs() } else { 0.0 };
            (r, d)
        })
        .filter(|(_, d)| *d <= 30.0)
        .collect();
    ok.sort_by(|(a, da), (b, db)| {
        let (sa, sb) = (hay(&a["syncedLyrics"]) as u8, hay(&b["syncedLyrics"]) as u8);
        sb.cmp(&sa).then(da.partial_cmp(db).unwrap_or(std::cmp::Ordering::Equal))
    });
    Ok(match ok.first() {
        Some((r, _)) => json!({ "match": resumen(r), "query": { "artist": artista, "track": tema } }),
        None => json!({ "match": null, "query": { "artist": artista, "track": tema } }),
    })
}

/// El canal de un vídeo de YouTube (oEmbed público, sin clave): en vídeos con solo el título, el canal es
/// el artista («Dominic Fike - Topic»). Solo se envía el enlace del vídeo a YouTube.
pub async fn canal_youtube(url: &str) -> Option<String> {
    let u = reqwest::Url::parse(url).ok()?;
    let host = u.host_str()?.to_lowercase();
    let es_yt = ["youtube.com", "youtu.be"].iter().any(|d| host == *d || host.ends_with(&format!(".{d}")));
    if !es_yt {
        return None;
    }
    let r = http()
        .get("https://www.youtube.com/oembed")
        .query(&[("format", "json"), ("url", u.as_str())])
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !r.status().is_success() {
        return None;
    }
    let j: Value = r.json().await.ok()?;
    let a = j["author_name"].as_str()?;
    Some(re!(r"(?i)\s*-\s*Topic$").replace(a, "").trim().to_string())
}

#[cfg(test)]
mod pruebas {
    use super::*;

    /// Los mismos casos pasados por lyricsOnline.cjs (scripts/paridad.cjs): deben dar exactamente lo mismo.
    #[test]
    fn paridad_con_javascript() {
        let casos: Value = serde_json::from_str(include_str!("../tests/paridad/letras.json")).unwrap();
        let mut fallos = Vec::new();
        for c in casos["titulos"].as_array().unwrap() {
            let t = c["entrada"].as_str().unwrap();
            let (pares, limpio) = analizar_titulo(t);
            let pares: Vec<Value> = pares.iter().map(|p| json!({ "artist": p.artist, "track": p.track })).collect();
            let esperado = &c["salida"];
            if json!(pares) != esperado["pairs"] || limpio != esperado["cleaned"] {
                fallos.push(format!("{t}\n  JS:   {} | {}\n  Rust: {} | {limpio}", esperado["pairs"], esperado["cleaned"], json!(pares)));
            }
            if quitar_ruido(t) != c["ruido"] {
                fallos.push(format!("quitar_ruido({t}): JS {} / Rust {}", c["ruido"], quitar_ruido(t)));
            }
            if norm(t) != c["norm"] {
                fallos.push(format!("norm({t}): JS {} / Rust {}", c["norm"], norm(t)));
            }
            if tema_base(t) != c["base"] {
                fallos.push(format!("tema_base({t}): JS {} / Rust {}", c["base"], tema_base(t)));
            }
            if json!(artistas(t)) != c["artistas"] {
                fallos.push(format!("artistas({t}): JS {} / Rust {:?}", c["artistas"], artistas(t)));
            }
        }
        for c in casos["puntos"].as_array().unwrap() {
            let p = puntuar(&c["r"], c["pajar"].as_str().unwrap(), c["duracion"].as_f64().unwrap());
            if p != c["salida"].as_f64() {
                fallos.push(format!("puntuar {}: JS {} / Rust {:?}", c["r"]["trackName"], c["salida"], p));
            }
        }
        assert!(fallos.is_empty(), "{} diferencias:\n{}", fallos.len(), fallos.join("\n"));
    }
}
