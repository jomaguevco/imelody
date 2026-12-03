//! Descargar partituras, tablaturas y letras con acordes. Es downloads.cjs de la versión de Electron.
//!
//! Fuentes:
//!  - Partituras: Mutopia Project (dominio público y Creative Commons; PDF o MIDI exacto de la partitura)
//!    y el corpus de music21 (sin internet, MusicXML). IMSLP, CPDL y MuseScore piden CAPTCHA o cuenta: se
//!    abren en el navegador y lo que bajes se suelta en «Añadir aquí».
//!  - Cualquier enlace directo: PDF, MusicXML/MXL, MIDI, imagen, Guitar Pro (.gp3/.gp4/.gp5), ChordPro o
//!    texto. De una página web se toman sus bloques de texto preformateado y los enlaces a archivos.
//!  - Letras: LRCLIB (libre, sin clave), para ponerles tú los acordes.
//! No se envía nada del usuario: solo lo que busca. Las pruebas de paridad (tests/paridad/descargas.json)
//! comprueban que se lee todo igual que en JavaScript.
use crate::herramientas::{self as h, cortar_utf16};
use crate::{letras, partituras};
use regex::Regex;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::AppHandle;

const USER_AGENT: &str = "iMelody/0.2 (aplicación de escritorio)";
const MAX_BYTES: usize = 30 * 1024 * 1024;
const MUTOPIA: &str = "https://www.mutopiaproject.org/cgibin/make-table.cgi";

const EXT_PARTITURA: &[&str] = &[".pdf", ".mxl", ".musicxml", ".xml", ".mid", ".midi", ".png", ".jpg", ".jpeg", ".tif", ".tiff"];
const EXT_GP: &[&str] = &[".gp3", ".gp4", ".gp5"];
const EXT_GP_NUEVO: &[&str] = &[".gp", ".gpx", ".gp6", ".gp7"];
const EXT_TEXTO: &[&str] = &[".txt", ".cho", ".chopro", ".chordpro", ".crd", ".pro", ".tab", ".chord"];

macro_rules! re {
    ($s:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        R.get_or_init(|| Regex::new($s).unwrap())
    }};
}

/* ---------------- Utilidades de texto (las mismas reglas que en JS) ---------------- */

/// Como path.extname: la extensión del último trozo, con su punto («.PDF»); nada si no hay o si el nombre
/// empieza por punto y no tiene otro.
pub fn extname(nombre: &str) -> String {
    let base = nombre.rsplit(['/', '\\']).next().unwrap_or("");
    match base.rfind('.') {
        Some(i) if i > 0 => base[i..].to_string(),
        _ => String::new(),
    }
}

fn basename(nombre: &str) -> String {
    nombre.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or("").to_string()
}

fn largo_js(s: &str) -> usize {
    s.encode_utf16().count()
}

/// La extensión de lo descargado: la del nombre o, si no trae, la que dice su tipo o su contenido.
pub fn extension(nombre: &str, tipo: &str, bytes: &[u8]) -> String {
    let ext = extname(nombre).to_lowercase();
    let conocidas = [EXT_PARTITURA, EXT_GP, EXT_GP_NUEVO, EXT_TEXTO, &[".html", ".htm"]].concat();
    if !ext.is_empty() && conocidas.contains(&ext.as_str()) {
        return ext;
    }
    let cabeza: String = bytes[..bytes.len().min(512)].iter().map(|b| *b as char).collect(); // latin1
    if cabeza.starts_with("%PDF") {
        return ".pdf".into();
    }
    if cabeza.starts_with("MThd") {
        return ".mid".into();
    }
    if cabeza.starts_with("PK") {
        return ".mxl".into();
    }
    for v in ["3", "4", "5"] {
        if cabeza.contains(&format!("FICHIER GUITAR PRO v{v}")) {
            return format!(".gp{v}");
        }
    }
    let inicio = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]);
    if inicio.contains("<score-partwise") || inicio.contains("<score-timewise") {
        return ".musicxml".into();
    }
    let t = tipo;
    let por_tipo = [("pdf", ".pdf"), ("midi", ".mid"), ("image/png", ".png"), ("image/jpeg", ".jpg"), ("html", ".html")];
    if let Some((_, e)) = por_tipo.iter().find(|(k, _)| t.contains(k)) {
        return e.to_string();
    }
    if t.starts_with("text/") {
        return ".txt".into();
    }
    ext
}

/// Texto en su codificación (UTF-8 o, si no lo es, Windows-1252: muchas webs de cifrados antiguas).
pub fn decodificar(bytes: &[u8], tipo: &str) -> String {
    let declarada = re!(r"(?i)charset=([\w-]+)").captures(tipo).map(|c| c[1].to_lowercase());
    if let Some(d) = declarada.filter(|d| d != "utf-8" && d != "utf8") {
        if let Some(enc) = encoding_rs::Encoding::for_label(d.as_bytes()) {
            return enc.decode_without_bom_handling(bytes).0.into_owned();
        }
    }
    let utf8 = String::from_utf8_lossy(bytes);
    if utf8.contains('\u{FFFD}') {
        encoding_rs::WINDOWS_1252.decode_without_bom_handling(bytes).0.into_owned()
    } else {
        utf8.into_owned()
    }
}

const ENTIDADES: &[(&str, &str)] = &[
    ("amp", "&"), ("lt", "<"), ("gt", ">"), ("quot", "\""), ("apos", "'"), ("nbsp", " "), ("ntilde", "ñ"), ("Ntilde", "Ñ"),
    ("aacute", "á"), ("eacute", "é"), ("iacute", "í"), ("oacute", "ó"), ("uacute", "ú"), ("uuml", "ü"), ("Aacute", "Á"),
    ("Eacute", "É"), ("Iacute", "Í"), ("Oacute", "Ó"), ("Uacute", "Ú"), ("iexcl", "¡"), ("iquest", "¿"),
];

pub fn entidades(s: &str) -> String {
    re!(r"(?i)&(#x[0-9a-f]+|#\d+|[a-z]+);")
        .replace_all(s, |c: &regex::Captures| {
            let e = &c[1];
            if let Some(num) = e.strip_prefix('#') {
                let n = match num.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => num.parse().ok(),
                };
                n.and_then(char::from_u32).map(String::from).unwrap_or_else(|| c[0].to_string())
            } else {
                ENTIDADES.iter().find(|(k, _)| *k == e).map(|(_, v)| v.to_string()).unwrap_or_else(|| c[0].to_string())
            }
        })
        .into_owned()
}

pub fn sin_etiquetas(s: &str) -> String {
    let a = re!(r"(?i)<br\s*/?>").replace_all(s, "\n");
    entidades(&re!(r"<[^>]+>").replace_all(&a, ""))
}

fn espacios(s: &str) -> String {
    re!(r"\s+").replace_all(s, " ").trim().to_string()
}

/// De una página web: su título, sus bloques preformateados (tablaturas, cifrados) y los enlaces a
/// archivos de partitura o tablatura. Nada específico de ningún sitio.
pub fn leer_pagina(html: &str, base: &str) -> Value {
    let titulo = espacios(&sin_etiquetas(re!(r"(?is)<title[^>]*>(.*?)</title>").captures(html).map_or("", |c| c.get(1).unwrap().as_str())));
    let mut bloques: Vec<String> = re!(r"(?is)<pre[^>]*>(.*?)</pre>")
        .captures_iter(html)
        .map(|c| sin_etiquetas(&c[1]).replace('\r', ""))
        .filter(|t| largo_js(t.trim()) > 20)
        .collect();
    bloques.sort_by_key(|b| std::cmp::Reverse(largo_js(b)));
    bloques.truncate(3);
    let base_url = reqwest::Url::parse(base).ok();
    let validas: Vec<&str> = EXT_PARTITURA
        .iter()
        .copied()
        .filter(|e| ![".png", ".jpg", ".jpeg", ".xml"].contains(e))
        .chain(EXT_GP.iter().copied())
        .chain([".cho", ".chordpro", ".crd"])
        .collect();
    let mut enlaces = Vec::new();
    let mut vistos = std::collections::HashSet::new();
    for c in re!(r#"(?is)<a\s[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>(.*?)</a>"#).captures_iter(html) {
        let Some(u) = base_url.as_ref().and_then(|b| b.join(&entidades(&c[1])).ok()) else { continue };
        let href = u.to_string();
        let ext = extname(u.path()).to_lowercase();
        if !validas.contains(&ext.as_str()) || vistos.contains(&href) {
            continue;
        }
        vistos.insert(href.clone());
        let etiqueta = cortar_utf16(&espacios(&sin_etiquetas(&c[2])), 80);
        let etiqueta = if etiqueta.is_empty() { basename(u.path()) } else { etiqueta };
        enlaces.push(json!({ "url": href, "label": etiqueta, "ext": ext }));
        if enlaces.len() >= 40 {
            break;
        }
    }
    json!({ "title": titulo, "text": bloques.join("\n\n"), "links": enlaces })
}

/* ---------------- Red ---------------- */

pub struct Descarga {
    pub bytes: Vec<u8>,
    pub tipo: String,
    pub nombre: String,
    pub url_final: String,
}

fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    // El agente lleva una tilde («aplicación»), como en Electron: como texto, una cabecera solo admite
    // ASCII; como bytes se manda igual que lo mandaba Node.
    C.get_or_init(|| {
        let ua = reqwest::header::HeaderValue::from_bytes(USER_AGENT.as_bytes()).expect("agente válido");
        // Cada salto de una redirección pasa el mismo control que el enlace de partida.
        let saltos = reqwest::redirect::Policy::custom(|a| {
            if a.previous().len() >= 10 {
                a.error("demasiadas redirecciones")
            } else if let Err(e) = url_permitida(a.url()) {
                a.error(e)
            } else {
                a.follow()
            }
        });
        reqwest::Client::builder().user_agent(ua).redirect(saltos).build().expect("cliente http")
    })
}

fn decodificar_uri(s: &str) -> String {
    percent_encoding::percent_decode_str(s).decode_utf8_lossy().into_owned()
}

/// Solo http(s), sin usuario ni contraseña en el enlace (reqwest los mandaría como cabecera) y nunca
/// hacia este equipo o la red local: una página o una redirección no puede hacer que la app hable con
/// servicios internos.
pub fn url_permitida(u: &reqwest::Url) -> Result<(), String> {
    if u.scheme() != "https" && u.scheme() != "http" {
        return Err("Solo se pueden descargar enlaces http o https.".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("Ese enlace lleva usuario o contraseña: no se descarga.".into());
    }
    let interna = match u.host() {
        None => true,
        Some(url::Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            d == "localhost" || d.ends_with(".localhost") || d.ends_with(".local")
        }
        Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local() || ip.is_unspecified() || ip.is_broadcast(),
        Some(url::Host::Ipv6(ip)) => {
            let v4 = ip.to_ipv4_mapped();
            ip.is_loopback() || ip.is_unspecified() || (ip.segments()[0] & 0xfe00) == 0xfc00 || (ip.segments()[0] & 0xffc0) == 0xfe80
                || v4.is_some_and(|v| v.is_loopback() || v.is_private() || v.is_link_local())
        }
    };
    if interna {
        return Err("Ese enlace apunta a este equipo o a la red local: no se descarga.".into());
    }
    Ok(())
}

/// Descarga con tiempo y tamaño máximos. Devuelve los bytes, el tipo y el nombre que trae.
pub async fn descargar(url: &str, limite: Duration) -> Result<Descarga, String> {
    let u = reqwest::Url::parse(url.trim()).map_err(|_| "Ese enlace no es válido.".to_string())?;
    url_permitida(&u)?;
    let r = http().get(u).header("Accept", "*/*").timeout(limite).send().await.map_err(|e| {
        if e.is_timeout() { "La descarga tardó demasiado.".to_string() } else { "No hay conexión o el sitio no responde.".to_string() }
    })?;
    let st = r.status().as_u16();
    if st == 403 || st == 401 {
        return Err("Ese sitio no deja descargar sin entrar con tu cuenta o resolver un CAPTCHA: ábrelo en el navegador, descárgalo y suéltalo en «Añadir aquí».".into());
    }
    if !r.status().is_success() {
        return Err(format!("El sitio respondió {st}."));
    }
    let cabecera = |k: &str| r.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let declarado: usize = cabecera("content-length").parse().unwrap_or(0);
    if declarado > MAX_BYTES {
        return Err("El archivo es demasiado grande (más de 30 MB).".into());
    }
    let disposicion = cabecera("content-disposition");
    let tipo = cabecera("content-type").to_lowercase();
    let url_final = r.url().to_string();
    let ruta_final = r.url().path().to_string();
    let mut bytes = Vec::new();
    let mut s = r.bytes_stream();
    use futures_util::StreamExt;
    while let Some(t) = s.next().await {
        let t = t.map_err(|e| if e.is_timeout() { "La descarga tardó demasiado.".to_string() } else { e.to_string() })?;
        bytes.extend_from_slice(&t);
        if bytes.len() > MAX_BYTES {
            return Err("El archivo es demasiado grande (más de 30 MB).".into());
        }
    }
    let nombre = match re!(r#"(?i)filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?"#).captures(&disposicion) {
        Some(c) => decodificar_uri(c.get(1).or(c.get(2)).unwrap().as_str()),
        None => decodificar_uri(&basename(&ruta_final)),
    };
    Ok(Descarga { bytes, tipo, nombre, url_final })
}

/* ---------------- Mutopia ---------------- */

/// Los resultados de una página de búsqueda de Mutopia.
pub fn leer_mutopia(html: &str) -> Value {
    let mut resultados = Vec::new();
    for bloque in html.split("<table class=\"table-bordered result-table\">").skip(1) {
        let tabla = bloque.split("</table>").next().unwrap_or("");
        let celdas: Vec<String> = re!(r"(?is)<td[^>]*>(.*?)</td>").captures_iter(tabla).map(|c| espacios(&sin_etiquetas(&c[1]))).collect();
        let enlace = |fin: &str| -> Option<String> {
            Regex::new(&format!(r#"(?i)href="(https?://[^"]+{fin})""#)).ok()?.captures(tabla).map(|c| c[1].to_string())
        };
        let id = re!(r"piece-info\.cgi\?id=(\d+)").captures(tabla).map(|c| c[1].to_string());
        let instrumento = celdas
            .iter()
            .find(|c| re!(r"(?i)^for ").is_match(c))
            .map(|c| re!(r"(?i)^for ").replace(c, "").into_owned())
            .unwrap_or_default();
        let licencia = celdas.iter().find(|c| re!(r"(?i)public domain|creative commons|cc[- ]by").is_match(c)).cloned().unwrap_or_default();
        let celda = |i: usize| celdas.get(i).cloned();
        let mut formatos = Vec::new();
        if let Some(m) = enlace(r"\.mid") {
            formatos.push(json!({ "format": "midi", "url": m }));
        }
        if let Some(p) = enlace(r"-a4\.pdf").or_else(|| enlace(r"-let\.pdf")) {
            formatos.push(json!({ "format": "pdf", "url": p }));
        }
        let opus = celda(2).filter(|c| !c.is_empty() && c != " ").unwrap_or_default();
        resultados.push(json!({
            "source": "mutopia",
            "title": celda(0).unwrap_or_else(|| "Sin título".into()),
            "composer": re!(r"(?i)^by\s+").replace(&celda(1).unwrap_or_default(), "").into_owned(),
            "opus": opus,
            "instrument": instrumento,
            "style": celda(6).unwrap_or_default(),
            "license": licencia,
            "page": id.map(|i| format!("https://www.mutopiaproject.org/cgibin/piece-info.cgi?id={i}")),
            "preview": enlace(r"-preview\.png"),
            "formats": formatos,
        }));
    }
    json!({ "results": resultados, "more": re!(r#"(?i)startat=\d+[^"]*">Next"#).is_match(html) })
}

async fn buscar_mutopia(consulta: &str, pagina: u32) -> Result<Value, String> {
    let mut u = reqwest::Url::parse(MUTOPIA).unwrap();
    u.query_pairs_mut().append_pair("searchingfor", consulta);
    if pagina > 0 {
        u.query_pairs_mut().append_pair("startat", &(pagina.min(10_000) * 10).to_string());
    }
    let d = descargar(u.as_str(), Duration::from_secs(15)).await?;
    Ok(leer_mutopia(&String::from_utf8_lossy(&d.bytes)))
}

/* ---------------- Corpus de music21 y Guitar Pro (score_tools.py) ---------------- */

async fn herramienta_python(app: &AppHandle, args: &[&std::ffi::OsStr], segundos: u64) -> Result<Value, String> {
    if !h::python().exists() {
        return Err("Falta Python en la carpeta de herramientas de iMelody.".into());
    }
    let script = h::script(app, "score_tools.py");
    let mut todos: Vec<&std::ffi::OsStr> = vec!["-I".as_ref(), "-X".as_ref(), "utf8".as_ref(), script.as_os_str()];
    todos.extend_from_slice(args);
    let out = h::ejecutar(&h::python(), &todos, h::con_limite(segundos))
        .await
        .map_err(|_| "La herramienta de partituras falló (¿falta music21 en la carpeta de herramientas?).".to_string())?;
    let ultima = out.trim().lines().last().unwrap_or("");
    let r: Value = serde_json::from_str(ultima).map_err(|_| "La herramienta de partituras no respondió.".to_string())?;
    if r["error"] == "missing-guitarpro" {
        return Err("Para leer Guitar Pro falta un componente. Instálalo una vez con: \"%LOCALAPPDATA%\\iMelody\\tools\\separator\\Scripts\\python.exe\" -m pip install PyGuitarPro".into());
    }
    if let Some(e) = r["error"].as_str() {
        return Err(e.to_string());
    }
    Ok(r)
}

async fn buscar_corpus(app: &AppHandle, consulta: &str) -> Result<Vec<Value>, String> {
    let r = herramienta_python(app, &["corpus-search".as_ref(), consulta.as_ref()], 120).await?;
    Ok(r["results"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|x| {
            let mut o = json!({ "source": "corpus" });
            for (k, v) in x.as_object().cloned().unwrap_or_default() {
                o[k] = v;
            }
            o["license"] = json!("Corpus de music21 (libre)");
            o["formats"] = json!([{ "format": "musicxml" }]);
            o
        })
        .collect())
}

/* ---------------- Guardar en la biblioteca ---------------- */

fn carpeta_fuente(s: &str) -> &'static str {
    match s {
        "mutopia" => "Mutopia",
        "corpus" => "Corpus music21",
        "link" => "De enlaces",
        _ => "Otras",
    }
}

fn nombre_fuente(s: &str) -> String {
    match s {
        "mutopia" => "Mutopia Project".into(),
        "corpus" => "Corpus de music21".into(),
        "link" => "Enlace".into(),
        o => o.into(),
    }
}

fn s(v: &Value) -> String {
    match v {
        Value::String(t) => t.clone(),
        Value::Null => String::new(),
        o => o.to_string(),
    }
}

/// Anota en el FUENTES.txt de la carpeta de dónde salió cada archivo.
fn anotar_fuente(dir: &Path, archivo: &Path, item: &Value) {
    let compositor = s(&item["composer"]);
    let mut l = vec![
        format!("* {}", archivo.file_name().unwrap_or_default().to_string_lossy()),
        format!("    {} — {}{}", nombre_fuente(&s(&item["source"])), s(&item["title"]), if compositor.is_empty() { String::new() } else { format!(" · {compositor}") }),
    ];
    if !s(&item["page"]).is_empty() {
        l.push(format!("    Página: {}", s(&item["page"])));
    }
    if !s(&item["url"]).is_empty() {
        l.push(format!("    Archivo: {}", s(&item["url"])));
    } else if !s(&item["path"]).is_empty() {
        let num = if item["number"].is_null() { String::new() } else { format!(" n.º {}", s(&item["number"])) };
        l.push(format!("    Corpus: {}{num}", s(&item["path"])));
    }
    let lic = s(&item["license"]);
    l.push(if lic.is_empty() { "    Licencia/estado: la que indique el sitio de origen".into() } else { format!("    Licencia/estado: {lic}") });
    l.push(format!("    Descargado: {}", chrono::Local::now().format("%-d/%-m/%Y")));
    let notas = dir.join("FUENTES.txt");
    use std::io::Write;
    let nuevo = !notas.exists();
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&notas) {
        if nuevo {
            let carpeta = dir.file_name().unwrap_or_default().to_string_lossy();
            let _ = write!(f, "FUENTES — {carpeta}\nDescargado con iMelody. De dónde salió cada archivo y con qué licencia.\n\n");
        }
        let _ = write!(f, "{}\n\n", l.join("\n"));
    }
}

/// Nombre de archivo para una obra: «Compositor - Título».
pub fn titulo_archivo(item: &Value) -> String {
    let compositor = re!(r"\s*\(.*?\)\s*").replace_all(&s(&item["composer"]), " ").trim().to_string();
    let ultimo = compositor.split_whitespace().last().unwrap_or("").to_string();
    let titulo = s(&item["title"]);
    let n = if !ultimo.is_empty() && !titulo.contains(&ultimo) { format!("{ultimo} - {titulo}") } else { titulo };
    h::nombre_seguro(&n)
}

/// Carpeta temporal nueva y solo nuestra (como mkdtemp): create_dir falla si ya existe.
fn carpeta_temporal(prefijo: &str) -> Result<PathBuf, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    loop {
        let n = N.fetch_add(1, Ordering::Relaxed);
        let d = std::env::temp_dir().join(format!("{prefijo}-{}-{}-{n}", std::process::id(), chrono::Utc::now().timestamp_micros()));
        match std::fs::create_dir(&d) {
            Ok(()) => return Ok(d),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
}

fn archivo_libre(dir: &Path, base: &str, ext: &str) -> PathBuf {
    let mut f = dir.join(format!("{base}{ext}"));
    let mut i = 2;
    while f.exists() {
        f = dir.join(format!("{base} {i}{ext}"));
        i += 1;
    }
    f
}

/// Guarda una partitura descargada y la pasa a la biblioteca (que la convierte sola).
fn guardar_partitura(app: &AppHandle, item: &Value, bytes: &[u8], ext: &str) -> Result<Value, String> {
    // De una en una, como en Electron (era síncrono): elegir nombre libre, ver si ya está y escribir no
    // pueden mezclarse entre dos descargas que terminan a la vez.
    static UNA: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _turno = UNA.lock().unwrap_or_else(|e| e.into_inner());
    let fuente = s(&item["source"]);
    let grupo = if fuente == "link" { "Descargadas de enlaces" } else { "Descargadas (dominio público)" };
    let dir = partituras::bandeja(app).join(grupo).join(carpeta_fuente(&fuente));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let archivo = archivo_libre(&dir, &titulo_archivo(item), ext);
    let origen = [s(&item["page"]), s(&item["url"])].into_iter().find(|x| !x.is_empty());
    let lic = Some(s(&item["license"])).filter(|x| !x.is_empty());
    let extra = json!({ "sourceUrl": origen, "license": lic, "downloadedFrom": fuente });
    let (meta, nueva) = partituras::importar_bytes(app, bytes, &archivo, extra)?;
    if nueva {
        anotar_fuente(&dir, &archivo, item);
    }
    Ok(meta)
}

async fn obtener_partitura(app: &AppHandle, item: &Value) -> Result<Value, String> {
    if item["source"] == "corpus" {
        let tmp = carpeta_temporal("imelody-corpus")?;
        let destino = tmp.join("obra.musicxml");
        let numero = if item["number"].is_null() { "-".to_string() } else { s(&item["number"]) };
        let ruta = s(&item["path"]);
        let r = herramienta_python(app, &["corpus-export".as_ref(), ruta.as_ref(), numero.as_ref(), destino.as_os_str()], 120).await;
        let r = r.and_then(|_| std::fs::read(&destino).map_err(|e| e.to_string())).and_then(|b| guardar_partitura(app, item, &b, ".musicxml"));
        let _ = std::fs::remove_dir_all(&tmp);
        return r;
    }
    let url = s(&item["url"]);
    // Solo enlaces de Mutopia para lo que viene de su búsqueda.
    if item["source"] == "mutopia" && !url.starts_with("https://www.mutopiaproject.org/") {
        return Err("Enlace no válido.".into());
    }
    let d = descargar(&url, Duration::from_secs(30)).await?;
    if item["source"] == "mutopia" && !d.url_final.starts_with("https://www.mutopiaproject.org/") {
        return Err("Enlace no válido.".into());
    }
    let ext = extension(&d.nombre, &d.tipo, &d.bytes);
    if item["format"] == "midi" || ext == ".mid" || ext == ".midi" {
        return guardar_partitura(app, item, &d.bytes, ".mid");
    }
    if !EXT_PARTITURA.contains(&ext.as_str()) {
        return Err("Lo descargado no es una partitura.".into());
    }
    guardar_partitura(app, item, &d.bytes, &ext)
}

/* ---------------- Tablaturas y cifrados ---------------- */

async fn leer_gp(app: &AppHandle, bytes: &[u8], ext: &str) -> Result<Value, String> {
    let tmp = carpeta_temporal("imelody-gp")?;
    let f = tmp.join(format!("tab{ext}"));
    let r = match std::fs::write(&f, bytes) {
        Ok(()) => herramienta_python(app, &["gp".as_ref(), f.as_os_str()], 60).await,
        Err(e) => Err(e.to_string()),
    };
    let _ = std::fs::remove_dir_all(&tmp);
    r
}

/// Lo que hay en un archivo descargado o elegido: partitura (ya guardada), Guitar Pro, texto o página.
async fn clasificar(app: &AppHandle, bytes: &[u8], tipo: &str, nombre: &str, url: Option<&str>) -> Result<Value, String> {
    let ext = extension(nombre, tipo, bytes);
    let ext_nombre = extname(nombre);
    let tallo = basename(nombre);
    let tallo = tallo.strip_suffix(&ext_nombre).unwrap_or(&tallo);
    let titulo = re!(r"[_+]").replace_all(tallo, " ").trim().to_string();
    if EXT_GP_NUEVO.contains(&ext.as_str()) {
        return Err("Ese Guitar Pro es de la versión 6 o posterior (.gp/.gpx): ábrelo en Guitar Pro o TuxGuitar y expórtalo como .gp5, o como MusicXML para Partituras.".into());
    }
    if EXT_GP.contains(&ext.as_str()) {
        return Ok(json!({ "kind": "gp", "title": titulo, "gp": leer_gp(app, bytes, &ext).await? }));
    }
    if ext == ".html" || ext == ".htm" {
        let p = leer_pagina(&decodificar(bytes, tipo), url.unwrap_or("https://localhost/"));
        let t = if p["title"].as_str().unwrap_or("").is_empty() { json!(titulo) } else { p["title"].clone() };
        return Ok(json!({ "kind": "page", "title": t, "text": p["text"], "links": p["links"] }));
    }
    if EXT_TEXTO.contains(&ext.as_str()) || (ext.is_empty() && tipo.starts_with("text/")) {
        return Ok(json!({ "kind": "text", "title": titulo, "text": decodificar(bytes, tipo), "ext": ext }));
    }
    if EXT_PARTITURA.contains(&ext.as_str()) {
        if ext == ".xml" && !re!(r"<score-(partwise|timewise)").is_match(&String::from_utf8_lossy(&bytes[..bytes.len().min(8192)])) {
            return Err("Ese XML no es una partitura MusicXML.".into());
        }
        let t = if titulo.is_empty() { "Partitura".to_string() } else { titulo };
        let item = json!({ "source": "link", "title": t, "url": url });
        let e = if ext == ".midi" { ".mid" } else { &ext };
        return Ok(json!({ "kind": "score", "meta": guardar_partitura(app, &item, bytes, e)? }));
    }
    Err("No sé qué hacer con ese archivo. Formatos: PDF, MusicXML/MXL, MIDI, imagen, Guitar Pro 3-5, ChordPro o texto.".into())
}

/* ---------------- Comandos ---------------- */

#[tauri::command]
pub async fn dl_search_scores(app: AppHandle, query: String, page: Option<u32>) -> Value {
    let q = cortar_utf16(query.trim(), 120);
    if q.is_empty() {
        return json!({ "results": [], "more": false, "errors": [] });
    }
    let pagina = page.unwrap_or(0);
    let (m, c) = tokio::join!(buscar_mutopia(&q, pagina), async {
        if pagina > 0 { Ok(Vec::new()) } else { buscar_corpus(&app, &q).await }
    });
    let mut errores = Vec::new();
    let m = m.unwrap_or_else(|e| {
        errores.push(format!("Mutopia: {e}"));
        json!({ "results": [], "more": false })
    });
    let c = c.unwrap_or_else(|e| {
        errores.push(format!("Corpus: {e}"));
        Vec::new()
    });
    let mut res = m["results"].as_array().cloned().unwrap_or_default();
    res.extend(c);
    json!({ "results": res, "more": m["more"], "errors": errores })
}

#[tauri::command]
pub async fn dl_get_score(app: AppHandle, item: Option<Value>) -> Result<Value, String> {
    obtener_partitura(&app, &item.unwrap_or(json!({}))).await
}

#[tauri::command]
pub async fn dl_fetch_url(app: AppHandle, url: String) -> Result<Value, String> {
    let d = descargar(&url, Duration::from_secs(30)).await?;
    clasificar(&app, &d.bytes, &d.tipo, &d.nombre, Some(&d.url_final)).await
}

#[tauri::command]
pub async fn dl_pick_file(app: AppHandle) -> Result<Value, String> {
    let exts = [EXT_GP, EXT_TEXTO, EXT_PARTITURA].concat();
    let Some(f) = partituras::elegir(&app, "Abrir tablatura, cifrado o partitura", "Tablaturas, cifrados y partituras", &exts, false).await.into_iter().next() else {
        return Ok(Value::Null);
    };
    if std::fs::metadata(&f).map(|m| m.len() as usize).unwrap_or(0) > MAX_BYTES {
        return Err("El archivo es demasiado grande (más de 30 MB).".into());
    }
    let b = std::fs::read(&f).map_err(|e| e.to_string())?;
    clasificar(&app, &b, "", &f.file_name().unwrap_or_default().to_string_lossy(), None).await
}

#[tauri::command]
pub async fn dl_lyrics(query: Option<Value>) -> Result<Value, String> {
    let q = query.unwrap_or(json!({}));
    let artista = cortar_utf16(s(&q["artist"]).trim(), 120);
    let tema = cortar_utf16(s(&q["track"]).trim(), 160);
    if tema.is_empty() {
        return Err("Escribe al menos el título de la canción.".into());
    }
    let r = letras::buscar_exacta(&artista, &tema, 0.0, Duration::from_secs(8)).await?;
    let m = &r["match"];
    if m.is_null() {
        return Ok(Value::Null);
    }
    let texto = match m["plainLyrics"].as_str().filter(|t| !t.is_empty()) {
        Some(t) => t.to_string(),
        None => re!(r"(?m)^\[[\d:.]+\]\s?").replace_all(&s(&m["syncedLyrics"]), "").into_owned(),
    };
    Ok(json!({ "title": m["trackName"], "artist": m["artistName"], "album": m["albumName"], "text": texto }))
}

#[tauri::command]
pub fn dl_open_search(app: AppHandle, site: String, query: Option<String>) -> bool {
    let q = cortar_utf16(query.unwrap_or_default().trim(), 120);
    let e: String = percent_encoding::utf8_percent_encode(&q, URI_COMPONENTE).to_string();
    let url = match site.as_str() {
        "imslp" => format!("https://imslp.org/index.php?title=Special:Search&search={e}"),
        "musescore" => format!("https://musescore.com/sheetmusic?text={e}"),
        "cpdl" => format!("https://www.cpdl.org/wiki/index.php?search={e}"),
        "songsterr" => format!("https://www.songsterr.com/?pattern={e}"),
        "ultimateguitar" => format!("https://www.ultimate-guitar.com/search.php?search_type=title&value={e}"),
        "cifraclub" => format!("https://www.cifraclub.com/?q={e}"),
        "lacuerda" => format!("https://acordes.lacuerda.net/busca.php?exp={e}"),
        _ => return false,
    };
    use tauri_plugin_opener::OpenerExt;
    let _ = app.opener().open_url(url, None::<&str>);
    true
}

/// Lo que encodeURIComponent deja sin codificar: letras, números y - _ . ! ~ * ' ( ).
const URI_COMPONENTE: &percent_encoding::AsciiSet =
    &percent_encoding::NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~').remove(b'*').remove(b'\'').remove(b'(').remove(b')');

#[tauri::command]
pub fn dl_open_inbox(app: AppHandle) -> bool {
    partituras::abrir(&app, &partituras::bandeja(&app));
    true
}

/// Guardar en disco un texto hecho en la app (cifrado en ChordPro o texto, tablatura).
#[tauri::command]
pub async fn dl_save_text(app: AppHandle, name: Option<String>, text: Option<String>, ext: Option<String>) -> Result<Value, String> {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;
    let ext = ext.filter(|e| ["txt", "cho", "chordpro"].contains(&e.as_str())).unwrap_or_else(|| "txt".into());
    let n = h::nombre_seguro(&name.unwrap_or_default());
    let n = if n == "sin nombre" { "cancion".to_string() } else { n };
    let docs = app.path().document_dir().map_err(|e| e.to_string())?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Guardar")
        .set_directory(&docs)
        .set_file_name(format!("{n}.{ext}"))
        .add_filter(if ext == "txt" { "Texto" } else { "ChordPro" }, &[ext.as_str()])
        .save_file(move |r| {
            let _ = tx.send(r);
        });
    let Some(destino) = rx.await.ok().flatten().and_then(|p| p.into_path().ok()) else { return Ok(Value::Null) };
    std::fs::write(&destino, text.unwrap_or_default()).map_err(|e| e.to_string())?;
    Ok(json!(destino))
}

#[cfg(test)]
mod pruebas {
    use super::*;
    use base64::Engine;

    #[test]
    fn el_cliente_http_se_crea_con_el_agente_con_tilde() {
        let _ = http();
    }

    #[test]
    fn solo_enlaces_publicos_sin_credenciales() {
        let ok = |u: &str| url_permitida(&reqwest::Url::parse(u).unwrap()).is_ok();
        assert!(ok("https://www.mutopiaproject.org/ftp/a.mid"));
        assert!(ok("http://8.8.8.8/x.pdf"));
        for malo in [
            "ftp://x.org/a", "file:///C:/a.pdf", "https://user:clave@x.org/a.pdf", "https://user@x.org/a",
            "http://localhost:8080/", "http://LOCALHOST./", "http://a.localhost/", "http://impresora.local/",
            "http://127.0.0.1/", "http://10.0.0.5/", "http://192.168.1.1/", "http://172.16.0.1/", "http://169.254.169.254/",
            "http://0.0.0.0/", "http://[::1]/", "http://[fd00::1]/", "http://[fe80::1]/", "http://[::ffff:127.0.0.1]/",
        ] {
            assert!(!ok(malo), "{malo} no debería pasar");
        }
    }

    #[test]
    fn carpetas_temporales_distintas() {
        let a = carpeta_temporal("imelody-prueba").unwrap();
        let b = carpeta_temporal("imelody-prueba").unwrap();
        assert_ne!(a, b);
        let _ = std::fs::remove_dir(a);
        let _ = std::fs::remove_dir(b);
    }

    /// Los mismos casos pasados por downloads.cjs y tools.cjs (scripts/paridad.cjs).
    #[test]
    fn paridad_con_javascript() {
        let c: Value = serde_json::from_str(include_str!("../tests/paridad/descargas.json")).unwrap();
        let b64 = |v: &Value| base64::engine::general_purpose::STANDARD.decode(v.as_str().unwrap()).unwrap();
        let mut fallos = Vec::new();
        for e in c["extensiones"].as_array().unwrap() {
            let r = extension(e["name"].as_str().unwrap(), e["type"].as_str().unwrap(), &b64(&e["bytes"]));
            if r != e["salida"] {
                fallos.push(format!("extension({}, {}): JS {} / Rust {r}", e["name"], e["type"], e["salida"]));
            }
        }
        for t in c["textos"].as_array().unwrap() {
            let r = decodificar(&b64(&t["bytes"]), t["type"].as_str().unwrap());
            // Diferencia intencional: el TextDecoder('windows-1252') de Node trata ese texto como Latin-1 y
            // deja el byte 0x96 como un carácter de control invisible (U+0096). Windows-1252 de verdad (lo
            // que dicen el comentario de JS y el estándar WHATWG) es la raya «–» (U+2013): Rust hace eso.
            let esperado = t["salida"].as_str().unwrap().replace('\u{96}', "\u{2013}");
            if r != esperado {
                fallos.push(format!("decodificar: JS {} / Rust {r:?}", t["salida"]));
            }
        }
        let p = &c["pagina"];
        let r = leer_pagina(p["html"].as_str().unwrap(), p["base"].as_str().unwrap());
        if r != p["salida"] {
            fallos.push(format!("leer_pagina:\n  JS:   {}\n  Rust: {r}", p["salida"]));
        }
        let html = include_str!("../tests/paridad/mutopia-bach.html");
        let r = leer_mutopia(html);
        if r != c["mutopia"] {
            fallos.push(format!("leer_mutopia:\n  JS:   {}\n  Rust: {r}", c["mutopia"]));
        }
        for t in c["titulos"].as_array().unwrap() {
            let r = titulo_archivo(t);
            if r != t["salida"] {
                fallos.push(format!("titulo_archivo: JS {} / Rust {r}", t["salida"]));
            }
        }
        for n in c["nombres"].as_array().unwrap() {
            let r = h::nombre_seguro(n["entrada"].as_str().unwrap());
            if r != n["salida"] {
                fallos.push(format!("nombre_seguro({}): JS {} / Rust {r}", n["entrada"], n["salida"]));
            }
        }
        assert!(fallos.is_empty(), "{} diferencias:\n{}", fallos.len(), fallos.join("\n"));
    }
}
