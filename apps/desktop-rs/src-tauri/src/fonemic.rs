//! Micrófonos móviles para el karaoke (apps/desktop/phonemic.cjs): los móviles con «Lyra Mic» se unen a la sala
//! con un código y mandan su voz por la wifi de casa.
//!
//!  - Descubrimiento (UDP 47778): el móvil difunde «DYLI? <código>»; si hay una sala con ese código, el PC
//!    responde «DYLI! <puerto TCP>». (El texto «DYLI» se queda: es el protocolo de las apps ya instaladas.)
//!  - Conexión (TCP 47777): tramas [tipo 1 byte][longitud 4 bytes LE][datos]:
//!      1 HOLA (móvil → PC, JSON {code, name, rate})  ·  2 BIENVENIDA (PC → móvil, JSON {ok, player, error})
//!      3 AUDIO (PCM 16 bits mono, al ritmo `rate`)  ·  4 LATIDO  ·  5 ADIÓS
//!  - Micrófono web (HTTPS 47779): para iPhone o cualquier móvil sin instalar nada. Safari solo deja usar el
//!    micrófono en https, así que se hace un certificado propio (con el openssl de Git para Windows) y el
//!    móvil manda su voz con peticiones https cada ~50 ms.
//!  - Cada móvil es un cantante (1 y 2). Su audio va a la ventana que abrió la sala.
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::IpAddr;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use aes_gcm::aead::rand_core::RngCore;
use aes_gcm::aead::OsRng;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::{Method, Request, Response, StatusCode};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Window, WindowEvent};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::watch;
use tokio_rustls::rustls;

use crate::herramientas as h;

const TCP_PORT: u16 = 47777;
const UDP_PORT: u16 = 47778;
const WEB_PORT: u16 = 47779;
const MAX_JUGADORES: u8 = 2;
const PAGINA: &str = include_str!("../../../desktop/phonemic.html");

struct Jugador {
    player: u8,
    name: String,
    rate: f64,
    /// Los móviles web se identifican con un token en cada petición.
    token: Option<String>,
    ultimo: Instant,
}

struct Sala {
    /// Distingue una sala de la siguiente: lo que quede de una sala cerrada no toca la nueva.
    numero: u64,
    code: String,
    owner: String,
    players: HashMap<u64, Jugador>,
    cerrar: watch::Sender<bool>,
    web: Option<watch::Sender<bool>>,
    web_ip: Option<IpAddr>,
}

static SALA: Mutex<Option<Sala>> = Mutex::new(None);
static MEJOR_IP: Mutex<Option<IpAddr>> = Mutex::new(None);
static SIGUIENTE: AtomicU64 = AtomicU64::new(1);

fn sala() -> MutexGuard<'static, Option<Sala>> {
    SALA.lock().unwrap_or_else(|e| e.into_inner())
}

fn siguiente() -> u64 {
    SIGUIENTE.fetch_add(1, Ordering::Relaxed)
}

/// La dirección del PC en la wifi de casa: la de la ruta por defecto (se pregunta al sistema conectando un
/// socket UDP, que no manda nada).
fn refrescar_ip() -> Option<IpAddr> {
    let ip = std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|u| u.connect(("8.8.8.8", 53)).map(|_| u))
        .and_then(|u| u.local_addr())
        .ok()
        .map(|a| a.ip());
    let mut m = MEJOR_IP.lock().unwrap_or_else(|e| e.into_inner());
    if ip.is_some() {
        *m = ip;
    }
    *m
}

fn es_virtual(nombre: &str) -> bool {
    let n = nombre.to_lowercase();
    ["vethernet", "wsl", "hyper-v", "virtualbox", "vmware", "radmin", "zerotier", "tailscale", "hamachi", "vpn", "loopback", "bluetooth"]
        .iter()
        .any(|v| n.contains(v))
}

/// Las IPv4 del PC, primero la de la ruta por defecto y al final los adaptadores virtuales (WSL, VPN…).
fn ips_locales() -> Vec<String> {
    let mejor = *MEJOR_IP.lock().unwrap_or_else(|e| e.into_inner());
    let mut v: Vec<(u8, String)> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| !i.is_loopback() && i.ip().is_ipv4())
        .map(|i| {
            let p = if Some(i.ip()) == mejor { 0 } else if es_virtual(&i.name) { 2 } else { 1 };
            (p, i.ip().to_string())
        })
        .collect();
    v.sort_by_key(|x| x.0);
    let mut out: Vec<String> = Vec::new();
    for (_, ip) in v {
        if !out.contains(&ip) {
            out.push(ip);
        }
    }
    out
}

fn trama(tipo: u8, cuerpo: &[u8]) -> Vec<u8> {
    let mut v = Vec::with_capacity(5 + cuerpo.len());
    v.push(tipo);
    v.extend_from_slice(&(cuerpo.len() as u32).to_le_bytes());
    v.extend_from_slice(cuerpo);
    v
}

fn jugadores(s: &Sala) -> Value {
    let mut v: Vec<&Jugador> = s.players.values().collect();
    v.sort_by_key(|j| j.player);
    Value::Array(v.iter().map(|j| json!({ "player": j.player, "name": j.name, "rate": j.rate })).collect())
}

/// El evento lleva la lista como un único argumento (el puente reparte los arreglos en argumentos).
fn avisar(app: &AppHandle, s: &Sala) {
    let _ = app.emit_to(s.owner.as_str(), "phonemic:players", json!([jugadores(s)]));
}

fn libre(s: &Sala) -> u8 {
    (1..=MAX_JUGADORES).find(|k| !s.players.values().any(|p| p.player == *k)).unwrap_or(0)
}

/// String(x) de JavaScript para lo que manda el móvil.
fn texto(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_f64().map(|f| if f.fract() == 0.0 && f.abs() < 1e15 { format!("{}", f as i64) } else { f.to_string() }).unwrap_or_default(),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".into(),
        _ => String::new(),
    }
}

fn verdadero(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// HOLA de un móvil (por TCP o por la página): le da un número de cantante o dice por qué no.
fn unirse(app: &AppHandle, numero: u64, id: u64, hola: &Value, token: Option<String>) -> Result<u8, &'static str> {
    let mut g = sala();
    let Some(s) = g.as_mut().filter(|s| s.numero == numero) else { return Err("Código incorrecto") };
    if texto(&hola["code"]) != s.code {
        return Err("Código incorrecto");
    }
    let player = libre(s);
    if player == 0 {
        return Err("La sala está llena");
    }
    let name = if verdadero(&hola["name"]) { texto(&hola["name"]) } else { format!("Móvil {player}") };
    let rate = hola["rate"].as_f64().or_else(|| hola["rate"].as_str().and_then(|t| t.trim().parse().ok())).filter(|r| *r != 0.0 && !r.is_nan()).unwrap_or(48000.0);
    s.players.insert(id, Jugador { player, name: h::cortar_utf16(&name, 24), rate, token, ultimo: Instant::now() });
    avisar(app, s);
    Ok(player)
}

fn quitar(app: &AppHandle, numero: u64, id: u64) {
    let mut g = sala();
    if let Some(s) = g.as_mut().filter(|s| s.numero == numero) {
        if s.players.remove(&id).is_some() {
            avisar(app, s);
        }
    }
}

/// Audio de un móvil: a la ventana del karaoke, tal cual (PCM 16 bits), en base64 como el resto del audio.
/// Se emite con el candado tomado: si la sala se cierra o el puesto pasa a otro móvil, no se cuela audio viejo.
fn audio(app: &AppHandle, numero: u64, id: u64, bytes: &[u8]) {
    let mut g = sala();
    let Some(s) = g.as_mut().filter(|s| s.numero == numero) else { return };
    let Some(j) = s.players.get_mut(&id) else { return };
    j.ultimo = Instant::now();
    if !bytes.is_empty() {
        let _ = app.emit_to(s.owner.as_str(), "phonemic:audio", json!([j.player, B64.encode(bytes)]));
    }
}

fn cerrar_sala(app: &AppHandle) {
    cerrar_si(app, None);
}

/// Cierra la sala; con `numero`, solo si sigue siendo esa (comprobar y quitar con un solo candado).
fn cerrar_si(app: &AppHandle, numero: Option<u64>) {
    let Some(s) = ({
        let mut g = sala();
        if numero.is_some() && g.as_ref().map(|s| s.numero) != numero {
            return;
        }
        g.take()
    }) else {
        return;
    };
    let _ = s.cerrar.send(true);
    if let Some(w) = &s.web {
        let _ = w.send(true);
    }
    let _ = app.emit_to(s.owner.as_str(), "phonemic:players", json!([[]]));
}

/// Un puerto recién soltado por la sala anterior puede tardar un instante en quedar libre.
async fn escuchar_tcp(puerto: u16) -> Option<TcpListener> {
    for _ in 0..20 {
        if let Ok(l) = TcpListener::bind(("0.0.0.0", puerto)).await {
            return Some(l);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    None
}

async fn atender_tcp(app: AppHandle, mut sock: TcpStream, numero: u64, mut cerrar: watch::Receiver<bool>) {
    let _ = sock.set_nodelay(true);
    let id = siguiente();
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = vec![0u8; 64 * 1024];
    let mut dentro = false;
    'leer: loop {
        tokio::select! {
            r = sock.read(&mut tmp) => {
                let n = match r { Ok(0) | Err(_) => break, Ok(n) => n };
                buf.extend_from_slice(&tmp[..n]);
                while buf.len() >= 5 {
                    let len = u32::from_le_bytes([buf[1], buf[2], buf[3], buf[4]]) as usize;
                    if len > 1 << 20 {
                        break 'leer;
                    }
                    if buf.len() < 5 + len {
                        break;
                    }
                    let tipo = buf[0];
                    let cuerpo: Vec<u8> = buf[5..5 + len].to_vec();
                    buf.drain(..5 + len);
                    match tipo {
                        1 if !dentro => {
                            let hola: Value = serde_json::from_slice(&cuerpo).unwrap_or(json!({}));
                            match unirse(&app, numero, id, &hola, None) {
                                Ok(player) => {
                                    dentro = true;
                                    if sock.write_all(&trama(2, json!({ "ok": true, "player": player }).to_string().as_bytes())).await.is_err() {
                                        break 'leer;
                                    }
                                }
                                Err(e) => {
                                    let _ = sock.write_all(&trama(2, json!({ "ok": false, "error": e }).to_string().as_bytes())).await;
                                    let _ = sock.shutdown().await;
                                    return;
                                }
                            }
                        }
                        3 if dentro => audio(&app, numero, id, &cuerpo),
                        5 => {
                            let _ = sock.shutdown().await;
                            break 'leer;
                        }
                        _ => {}
                    }
                }
            }
            _ = cerrar.changed() => {
                let _ = sock.write_all(&trama(5, br#"{"bye":true}"#)).await;
                let _ = sock.shutdown().await;
                return;
            }
        }
    }
    quitar(&app, numero, id);
}

/// Las aperturas van de una en una: dos «abrir» seguidos no dejan dos salas a medias.
static APERTURA: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn abrir_sala(app: AppHandle, owner: String, numero: u64) -> Result<Value, String> {
    let _turno = APERTURA.lock().await;
    cerrar_sala(&app);
    // La sala queda puesta antes de esperar nada: un cierre durante la apertura la encuentra y la cierra, y
    // todo lo que se lance después ve la señal de cierre y termina.
    let code = (1000 + OsRng.next_u32() % 9000).to_string();
    let (tx, rx) = watch::channel(false);
    *sala() = Some(Sala { numero, code: code.clone(), owner, players: HashMap::new(), cerrar: tx, web: None, web_ip: None });
    let ip = tokio::task::spawn_blocking(refrescar_ip).await.ok().flatten();
    if let Some(s) = sala().as_mut().filter(|s| s.numero == numero) {
        s.web_ip = ip;
    }

    let Some(l) = escuchar_tcp(TCP_PORT).await else {
        cerrar_si(&app, Some(numero));
        return Err(format!("No se pudo abrir la sala: el puerto {TCP_PORT} lo está usando otro programa."));
    };
    {
        let (app, mut rx) = (app.clone(), rx.clone());
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    r = l.accept() => if let Ok((s, _)) = r {
                        tauri::async_runtime::spawn(atender_tcp(app.clone(), s, numero, rx.clone()));
                    },
                    _ = rx.changed() => break,
                }
            }
        });
    }
    // Sin SO_REUSEADDR el puerto UDP también puede tardar un instante en soltarse.
    let mut udp = None;
    for _ in 0..20 {
        if let Ok(u) = UdpSocket::bind(("0.0.0.0", UDP_PORT)).await {
            udp = Some(u);
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if let Some(u) = udp {
        let (mut rx, pregunta) = (rx.clone(), format!("DYLI? {code}"));
        tauri::async_runtime::spawn(async move {
            let mut b = [0u8; 512];
            loop {
                tokio::select! {
                    // En Windows, recv_from puede fallar tras responder a un puerto cerrado: se sigue.
                    r = u.recv_from(&mut b) => if let Ok((n, de)) = r {
                        if String::from_utf8_lossy(&b[..n]).trim() == pregunta {
                            let _ = u.send_to(format!("DYLI! {TCP_PORT}").as_bytes(), de).await;
                        }
                    },
                    _ = rx.changed() => break,
                }
            }
        });
    }
    let web = abrir_web(&app, numero).await;
    let hay_web = web.is_some();
    match sala().as_mut().filter(|s| s.numero == numero) {
        Some(s) => s.web = web,
        None => {
            if let Some(w) = web {
                let _ = w.send(true);
            }
        }
    }
    Ok(json!({ "code": code, "ips": ips_locales(), "port": TCP_PORT, "webPort": if hay_web { json!(WEB_PORT) } else { Value::Null } }))
}

/* ---------------- Micrófono web ---------------- */

type Credenciales = (Vec<rustls::pki_types::CertificateDer<'static>>, rustls::pki_types::PrivateKeyDer<'static>);

/// El certificado de la página, en los datos de la app. Se rehace si el PC tiene una dirección nueva.
fn certificado(datos: &Path) -> Option<Credenciales> {
    use rustls::pki_types::pem::PemObject;
    let dir = datos.join("phonemic-cert2");
    let (key, cert, info) = (dir.join("key.pem"), dir.join("cert.pem"), dir.join("ips.json"));
    let tenia: Vec<String> = h::leer_json(&info).and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
    let ips = ips_locales();
    let al_dia = ips.iter().all(|ip| tenia.contains(ip));
    if !al_dia || !key.exists() || !cert.exists() {
        let exe = [r"C:\Program Files\Git\usr\bin\openssl.exe", r"C:\Program Files\Git\mingw64\bin\openssl.exe"]
            .into_iter()
            .find(|c| Path::new(c).exists())
            .unwrap_or("openssl");
        std::fs::create_dir_all(&dir).ok()?;
        let san = std::iter::once("DNS:localhost".to_string()).chain(ips.iter().map(|ip| format!("IP:{ip}"))).collect::<Vec<_>>().join(",");
        let mut c = std::process::Command::new(exe);
        c.args(["req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-keyout"])
            .arg(&key)
            .arg("-out")
            .arg(&cert)
            .args(["-days", "397", "-subj", "/CN=iMelody Lyra Mic", "-addext"])
            .arg(format!("subjectAltName={san}"))
            .args(["-addext", "extendedKeyUsage=serverAuth", "-addext", "keyUsage=critical,digitalSignature,keyEncipherment"])
            .args(["-addext", "basicConstraints=critical,CA:FALSE"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000);
        }
        // Como en Electron: 30 s como mucho.
        let mut hijo = c.spawn().ok()?;
        let inicio = Instant::now();
        let ok = loop {
            match hijo.try_wait() {
                Ok(Some(e)) => break e.success(),
                Ok(None) if inicio.elapsed() < Duration::from_secs(30) => std::thread::sleep(Duration::from_millis(50)),
                _ => {
                    let _ = hijo.kill();
                    let _ = hijo.wait();
                    break false;
                }
            }
        };
        if !ok || !cert.exists() {
            return None;
        }
        let _ = h::escribir_json(&info, &json!(ips));
    }
    let certs = rustls::pki_types::CertificateDer::pem_file_iter(&cert).ok()?.collect::<Result<Vec<_>, _>>().ok()?;
    let clave = rustls::pki_types::PrivateKeyDer::from_pem_file(&key).ok()?;
    Some((certs, clave))
}

fn respuesta(estado: StatusCode, cuerpo: impl Into<Bytes>, tipo: &str) -> Response<Full<Bytes>> {
    Response::builder()
        .status(estado)
        .header("Content-Type", tipo)
        .header("Cache-Control", "no-store")
        .body(Full::new(cuerpo.into()))
        .unwrap()
}

fn json_r(estado: StatusCode, v: Value) -> Response<Full<Bytes>> {
    respuesta(estado, v.to_string(), "application/json")
}

async fn responder(app: AppHandle, numero: u64, req: Request<Incoming>) -> Result<Response<Full<Bytes>>, Infallible> {
    let ruta = req.uri().path().to_string();
    let token = req
        .uri()
        .query()
        .and_then(|q| url::form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == "t").map(|(_, v)| v.into_owned()))
        .unwrap_or_default();
    if req.method() == Method::GET && (ruta == "/" || ruta == "/index.html") {
        return Ok(respuesta(StatusCode::OK, PAGINA, "text/html; charset=utf-8"));
    }
    if req.method() != Method::POST {
        return Ok(json_r(StatusCode::NOT_FOUND, json!({ "ok": false })));
    }
    let Ok(cuerpo) = Limited::new(req.into_body(), 1 << 20).collect().await.map(|c| c.to_bytes()) else {
        return Ok(json_r(StatusCode::PAYLOAD_TOO_LARGE, json!({ "ok": false })));
    };
    if !sala().as_ref().is_some_and(|s| s.numero == numero) {
        return Ok(json_r(StatusCode::GONE, json!({ "ok": false, "error": "La sala se cerró" })));
    }
    if ruta == "/join" {
        let hola: Value = serde_json::from_slice(&cuerpo).unwrap_or(json!({}));
        let mut b = [0u8; 12];
        OsRng.fill_bytes(&mut b);
        let token: String = b.iter().map(|x| format!("{x:02x}")).collect();
        return Ok(match unirse(&app, numero, siguiente(), &hola, Some(token.clone())) {
            Ok(player) => json_r(StatusCode::OK, json!({ "ok": true, "player": player, "token": token })),
            Err(e) => json_r(StatusCode::OK, json!({ "ok": false, "error": e })),
        });
    }
    let id = sala()
        .as_ref()
        .filter(|s| s.numero == numero && !token.is_empty())
        .and_then(|s| s.players.iter().find(|(_, j)| j.token.as_deref() == Some(token.as_str())).map(|(id, _)| *id));
    let Some(id) = id else { return Ok(json_r(StatusCode::OK, json!({ "ok": false, "error": "gone" }))) };
    Ok(match ruta.as_str() {
        "/audio" => {
            audio(&app, numero, id, &cuerpo);
            json_r(StatusCode::OK, json!({ "ok": true }))
        }
        "/bye" => {
            quitar(&app, numero, id);
            json_r(StatusCode::OK, json!({ "ok": true }))
        }
        _ => json_r(StatusCode::NOT_FOUND, json!({ "ok": false })),
    })
}

/// Abre la página https; devuelve cómo cerrarla, o nada si no hay certificado o el puerto está ocupado.
async fn abrir_web(app: &AppHandle, numero: u64) -> Option<watch::Sender<bool>> {
    let datos = crate::asistente::datos(app);
    let (certs, clave) = tokio::task::spawn_blocking(move || certificado(&datos)).await.ok()??;
    let proveedor = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(proveedor)
        .with_safe_default_protocol_versions()
        .ok()?
        .with_no_client_auth()
        .with_single_cert(certs, clave)
        .ok()?;
    let tls = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let l = escuchar_tcp(WEB_PORT).await?;
    let (tx, rx) = watch::channel(false);
    {
        let (app, mut rx) = (app.clone(), rx.clone());
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    r = l.accept() => if let Ok((s, _)) = r {
                        let (app, tls, mut rx) = (app.clone(), tls.clone(), rx.clone());
                        tauri::async_runtime::spawn(async move {
                            let _ = s.set_nodelay(true);
                            // Una conexión sin peticiones durante 30 s se cierra (como keepAliveTimeout en Electron).
                            let actividad = Arc::new(Mutex::new(Instant::now()));
                            let marca = actividad.clone();
                            let conexion = async {
                                let Ok(Ok(t)) = tokio::time::timeout(Duration::from_secs(10), tls.accept(s)).await else { return };
                                let servicio = hyper::service::service_fn(move |req| {
                                    *marca.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
                                    responder(app.clone(), numero, req)
                                });
                                let _ = hyper::server::conn::http1::Builder::new()
                                    .keep_alive(true)
                                    .serve_connection(hyper_util::rt::TokioIo::new(t), servicio)
                                    .await;
                            };
                            let ociosa = async {
                                loop {
                                    tokio::time::sleep(Duration::from_secs(5)).await;
                                    if actividad.lock().unwrap_or_else(|e| e.into_inner()).elapsed() > Duration::from_secs(30) {
                                        break;
                                    }
                                }
                            };
                            tokio::select! { _ = conexion => {}, _ = rx.changed() => {}, _ = ociosa => {} }
                        });
                    },
                    _ = rx.changed() => break,
                }
            }
        });
    }
    // Un móvil que deja de mandar audio 5 s (cerró Safari, se bloqueó la pantalla) sale de la sala.
    {
        let (app, mut rx) = (app.clone(), rx.clone());
        tauri::async_runtime::spawn(async move {
            let mut t = tokio::time::interval(Duration::from_secs(1));
            loop {
                tokio::select! {
                    _ = t.tick() => {
                        let mut g = sala();
                        let Some(s) = g.as_mut().filter(|s| s.numero == numero) else { break };
                        let antes = s.players.len();
                        s.players.retain(|_, j| j.token.is_none() || j.ultimo.elapsed() <= Duration::from_secs(5));
                        if s.players.len() != antes {
                            avisar(&app, s);
                        }
                    }
                    _ = rx.changed() => break,
                }
            }
        });
    }
    Some(tx)
}

fn estado() -> Value {
    match sala().as_ref() {
        Some(s) => json!({
            "code": s.code,
            "ips": ips_locales(),
            "port": TCP_PORT,
            "webPort": if s.web.is_some() { json!(WEB_PORT) } else { Value::Null },
            "players": jugadores(s),
        }),
        None => Value::Null,
    }
}

/* ---------------- Comandos ---------------- */

#[tauri::command]
pub async fn phonemic_open(app: AppHandle, window: Window) -> Result<Value, String> {
    let numero = siguiente();
    // Si se cierra la ventana que abrió la sala (aunque sea a medio abrir), la sala se cierra con ella.
    let a = app.clone();
    window.on_window_event(move |e| {
        if let WindowEvent::Destroyed = e {
            cerrar_si(&a, Some(numero));
        }
    });
    abrir_sala(app, window.label().to_string(), numero).await
}

#[tauri::command]
pub fn phonemic_close(app: AppHandle) -> bool {
    cerrar_sala(&app);
    true
}

/// ¿Cambiaste de wifi? La página (y su certificado) se rehacen con la dirección nueva; el QR se actualiza solo.
#[tauri::command]
pub async fn phonemic_status(app: AppHandle) -> Result<Value, String> {
    if sala().is_none() {
        return Ok(Value::Null);
    }
    let ip = tokio::task::spawn_blocking(refrescar_ip).await.ok().flatten();
    let rehacer = {
        let mut g = sala();
        match g.as_mut() {
            Some(s) if s.web.is_some() && ip.is_some() && s.web_ip != ip => {
                if let Some(w) = s.web.take() {
                    let _ = w.send(true);
                }
                s.web_ip = ip;
                Some(s.numero)
            }
            _ => None,
        }
    };
    if let Some(numero) = rehacer {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let web = abrir_web(&app, numero).await;
        match sala().as_mut().filter(|s| s.numero == numero) {
            Some(s) => s.web = web,
            None => {
                if let Some(w) = web {
                    let _ = w.send(true);
                }
            }
        }
    }
    Ok(estado())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tramas_como_en_javascript() {
        assert_eq!(trama(2, b"{}"), vec![2, 2, 0, 0, 0, b'{', b'}']);
        assert_eq!(texto(&json!(1234)), "1234");
        assert_eq!(texto(&json!("1234")), "1234");
        assert!(!verdadero(&json!("")) && !verdadero(&json!(0)) && verdadero(&json!("Ana")));
    }

    #[test]
    fn adaptadores_virtuales_al_final() {
        assert!(es_virtual("vEthernet (WSL (Hyper-V firewall))"));
        assert!(es_virtual("Tailscale"));
        assert!(!es_virtual("Wi-Fi"));
    }
}
