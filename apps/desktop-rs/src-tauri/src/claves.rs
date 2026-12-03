//! Claves de Lyra (Claude y ElevenLabs), cifradas igual que las guardaba Electron (safeStorage), para que
//! las dos versiones de la app lean el mismo `dyli-keys.json` y nadie tenga que volver a escribirlas.
//!
//! Formato de Chromium en Windows: en `Local State`, `os_crypt.encrypted_key` es "DPAPI" + una llave AES-256
//! protegida con DPAPI (solo tu usuario de Windows la abre). Cada valor es "v10" + nonce de 12 bytes +
//! AES-256-GCM (texto cifrado y etiqueta), en base64.
use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Default, Clone)]
pub struct Claves {
    pub anthropic: String,
    pub eleven: String,
    pub voice_id: String,
}

#[derive(Serialize, Deserialize, Default)]
struct Archivo {
    #[serde(default)]
    anthropic: String,
    #[serde(default)]
    eleven: String,
    #[serde(default, rename = "voiceId")]
    voice_id: String,
}

fn archivo(dir: &Path) -> PathBuf {
    dir.join("dyli-keys.json")
}

/// Escribe un archivo entero o nada: primero a un temporal y luego lo cambia de nombre (un corte a mitad
/// nunca deja `Local State` ni las claves a medias).
fn escribir_atomico(destino: &Path, texto: &str) -> Result<(), String> {
    let tmp = destino.with_extension("imelody-tmp");
    std::fs::write(&tmp, texto).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, destino).map_err(|e| e.to_string())
}

/// La llave AES de `Local State`, si ya existe. Nunca escribe: si el archivo no se puede leer o no se
/// entiende, es un error (no «no hay llave»), para no crear otra encima y perder las claves guardadas.
fn leer_llave(dir: &Path) -> Result<Option<[u8; 32]>, String> {
    let texto = match std::fs::read_to_string(dir.join("Local State")) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Local State: {e}")),
    };
    let estado: Value = serde_json::from_str(&texto).map_err(|e| format!("Local State: {e}"))?;
    let Some(enc) = estado.pointer("/os_crypt/encrypted_key") else { return Ok(None) };
    let enc = enc.as_str().ok_or("Local State: encrypted_key no es texto")?;
    let raw = B64.decode(enc).map_err(|e| e.to_string())?;
    let protegida = raw.strip_prefix(b"DPAPI").ok_or("Local State: llave sin prefijo DPAPI")?;
    let abierta = dpapi::abrir(protegida)?;
    abierta.try_into().map(Some).map_err(|_| "Local State: llave de tamaño inesperado".into())
}

/// Para guardar: la llave que hay o, solo si de verdad no hay ninguna, una nueva protegida con DPAPI.
fn llave_para_guardar(dir: &Path) -> Result<[u8; 32], String> {
    if let Some(k) = leer_llave(dir)? {
        return Ok(k);
    }
    let ruta = dir.join("Local State");
    let mut estado: Value = match std::fs::read_to_string(&ruta) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| format!("Local State: {e}"))?,
        Err(_) => serde_json::json!({}),
    };
    let nueva: [u8; 32] = Aes256Gcm::generate_key(OsRng).into();
    let mut guardada = b"DPAPI".to_vec();
    guardada.extend(dpapi::proteger(&nueva)?);
    if !estado.get("os_crypt").is_some_and(Value::is_object) {
        estado["os_crypt"] = serde_json::json!({});
    }
    estado["os_crypt"]["encrypted_key"] = Value::String(B64.encode(guardada));
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    escribir_atomico(&ruta, &serde_json::to_string(&estado).unwrap())?;
    Ok(nueva)
}

/// "v10" + nonce + AES-GCM con la llave de `Local State`; o, en valores muy antiguos, DPAPI directo
/// (Chromium acepta los dos).
fn descifrar(llave: Option<&[u8; 32]>, v: &str) -> Result<String, String> {
    if v.is_empty() {
        return Ok(String::new());
    }
    let raw = B64.decode(v).map_err(|e| e.to_string())?;
    let plano = match raw.strip_prefix(b"v10") {
        Some(resto) => {
            let llave = llave.ok_or("no hay llave en Local State")?;
            if resto.len() < 12 + 16 {
                return Err("clave cifrada demasiado corta".into());
            }
            let (nonce, datos) = resto.split_at(12);
            Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(llave))
                .decrypt(Nonce::from_slice(nonce), datos)
                .map_err(|_| "no se pudo descifrar la clave (¿otro usuario de Windows?)")?
        }
        None => dpapi::abrir(&raw)?,
    };
    String::from_utf8(plano).map_err(|e| e.to_string())
}

fn cifrar(llave: &[u8; 32], v: &str) -> Result<String, String> {
    if v.is_empty() {
        return Ok(String::new());
    }
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let datos = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(llave))
        .encrypt(&nonce, v.as_bytes())
        .map_err(|_| "no se pudo cifrar la clave")?;
    let mut out = b"v10".to_vec();
    out.extend_from_slice(&nonce);
    out.extend(datos);
    Ok(B64.encode(out))
}

fn leer_archivo(dir: &Path) -> Result<Archivo, String> {
    match std::fs::read_to_string(archivo(dir)) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| format!("dyli-keys.json: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Archivo::default()),
        Err(e) => Err(format!("dyli-keys.json: {e}")),
    }
}

/// Lee las claves; lo que no se pueda abrir queda vacío (como en Electron). Nunca escribe nada.
pub fn leer(dir: &Path) -> Claves {
    let Ok(a) = leer_archivo(dir) else { return Claves::default() };
    let k = leer_llave(dir).ok().flatten();
    Claves {
        anthropic: descifrar(k.as_ref(), &a.anthropic).unwrap_or_default(),
        eleven: descifrar(k.as_ref(), &a.eleven).unwrap_or_default(),
        voice_id: a.voice_id,
    }
}

/// Cambia solo las claves indicadas; las demás se guardan tal cual estaban cifradas (aunque hoy no se
/// puedan abrir, no se pierden). Cambiar la de ElevenLabs olvida la voz elegida, que era de esa cuenta.
pub fn actualizar(dir: &Path, anthropic: Option<&str>, eleven: Option<&str>) -> Result<Claves, String> {
    let mut a = leer_archivo(dir)?;
    let k = llave_para_guardar(dir)?;
    if let Some(v) = anthropic {
        a.anthropic = cifrar(&k, v.trim())?;
    }
    if let Some(v) = eleven {
        let v = v.trim();
        if descifrar(Some(&k), &a.eleven).ok().as_deref() != Some(v) {
            a.voice_id.clear();
        }
        a.eleven = cifrar(&k, v)?;
    }
    escribir_atomico(&archivo(dir), &serde_json::to_string(&a).unwrap())?;
    Ok(leer(dir))
}

/// Guarda la voz elegida para Lyra (su id de ElevenLabs no es secreto: va sin cifrar, como en Electron).
pub fn poner_voz(dir: &Path, voice_id: &str) -> Result<(), String> {
    let mut a = leer_archivo(dir)?;
    a.voice_id = voice_id.to_string();
    escribir_atomico(&archivo(dir), &serde_json::to_string(&a).unwrap())
}

pub fn cifrado_disponible(dir: &Path) -> bool {
    match leer_llave(dir) {
        Ok(Some(_)) => true,
        Ok(None) => dpapi::proteger(b"prueba").is_ok(),
        Err(_) => false,
    }
}

#[cfg(windows)]
mod dpapi {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    fn llamar(datos: &[u8], proteger: bool) -> Result<Vec<u8>, String> {
        let entrada = CRYPT_INTEGER_BLOB { cbData: datos.len() as u32, pbData: datos.as_ptr() as *mut u8 };
        let mut salida = CRYPT_INTEGER_BLOB::default();
        // SAFETY: entrada apunta a `datos`, vivo durante la llamada; la salida la reserva Windows y se libera abajo.
        unsafe {
            let r = if proteger {
                CryptProtectData(&entrada, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut salida)
            } else {
                CryptUnprotectData(&entrada, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut salida)
            };
            r.map_err(|e| format!("DPAPI: {e}"))?;
            let v = std::slice::from_raw_parts(salida.pbData, salida.cbData as usize).to_vec();
            let _ = LocalFree(Some(HLOCAL(salida.pbData as _)));
            Ok(v)
        }
    }
    pub fn abrir(d: &[u8]) -> Result<Vec<u8>, String> {
        llamar(d, false)
    }
    pub fn proteger(d: &[u8]) -> Result<Vec<u8>, String> {
        llamar(d, true)
    }
}

#[cfg(not(windows))]
mod dpapi {
    pub fn abrir(_: &[u8]) -> Result<Vec<u8>, String> {
        Err("el cifrado de claves solo está hecho para Windows".into())
    }
    pub fn proteger(_: &[u8]) -> Result<Vec<u8>, String> {
        Err("el cifrado de claves solo está hecho para Windows".into())
    }
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn cifra_y_descifra_con_formato_v10() {
        let k = [7u8; 32];
        let c = cifrar(&k, "sk-prueba-123").unwrap();
        assert!(B64.decode(&c).unwrap().starts_with(b"v10"));
        assert_eq!(descifrar(Some(&k), &c).unwrap(), "sk-prueba-123");
        assert_eq!(descifrar(Some(&k), "").unwrap(), "");
        assert!(descifrar(Some(&[8u8; 32]), &c).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn guarda_y_lee_en_una_carpeta_nueva() {
        let dir = std::env::temp_dir().join(format!("imelody-claves-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let c = actualizar(&dir, Some("a1"), Some("e2")).unwrap();
        assert_eq!((c.anthropic.as_str(), c.eleven.as_str()), ("a1", "e2"));
        // Cambiar solo una clave conserva la otra tal cual estaba cifrada.
        let antes = std::fs::read_to_string(dir.join("dyli-keys.json")).unwrap();
        let antes: serde_json::Value = serde_json::from_str(&antes).unwrap();
        actualizar(&dir, Some("a2"), None).unwrap();
        let despues: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("dyli-keys.json")).unwrap()).unwrap();
        assert_eq!(antes["eleven"], despues["eleven"]);
        assert_eq!(leer(&dir).anthropic, "a2");
        // Un Local State dañado no se reemplaza por una llave nueva: guardar falla y el archivo queda igual.
        std::fs::write(dir.join("Local State"), "{roto").unwrap();
        assert!(actualizar(&dir, Some("a3"), None).is_err());
        assert!(!cifrado_disponible(&dir));
        assert_eq!(std::fs::read_to_string(dir.join("Local State")).unwrap(), "{roto");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(all(test, windows))]
mod compatibilidad {
    /// Con `cargo test -- --ignored`: abre las claves que guardó la versión de Electron (sin mostrarlas).
    #[test]
    #[ignore]
    fn lee_las_claves_de_electron() {
        let dir = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("@imelody").join("desktop");
        let c = super::leer(&dir);
        assert!(!c.anthropic.is_empty(), "no se pudo abrir la clave de Claude");
        assert!(!c.eleven.is_empty(), "no se pudo abrir la clave de ElevenLabs");
    }
}
