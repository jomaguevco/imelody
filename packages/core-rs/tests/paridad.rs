//! Paridad con @imelody/core (TS): cada caso de tests/paridad/*.json se ejecutó en TS (paridad/generar.mjs);
//! Rust tiene que dar lo mismo. Números con tolerancia relativa 1e-9 (o la `tol` del caso); una clave ausente equivale a null.
use std::path::Path;

use serde_json::Value;

fn iguales(a: &Value, b: &Value, ruta: &str, tol: f64, dif: &mut Vec<String>) {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (x.as_f64().unwrap(), y.as_f64().unwrap());
            if (x - y).abs() > tol * x.abs().max(y.abs()).max(1.0) {
                dif.push(format!("{ruta}: TS {x} ≠ Rust {y}"));
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                dif.push(format!("{ruta}: longitud TS {} ≠ Rust {}", x.len(), y.len()));
                return;
            }
            for (i, (p, q)) in x.iter().zip(y).enumerate() {
                iguales(p, q, &format!("{ruta}[{i}]"), tol, dif);
            }
        }
        (Value::Object(x), Value::Object(y)) => {
            let mut claves: Vec<&String> = x.keys().chain(y.keys()).collect();
            claves.sort();
            claves.dedup();
            for k in claves {
                iguales(x.get(k).unwrap_or(&Value::Null), y.get(k).unwrap_or(&Value::Null), &format!("{ruta}.{k}"), tol, dif);
            }
        }
        _ if a == b => {}
        _ => dif.push(format!("{ruta}: TS {} ≠ Rust {}", corto(a), corto(b))),
    }
}

fn corto(v: &Value) -> String {
    let s = v.to_string();
    if s.chars().count() > 160 {
        format!("{}…", s.chars().take(160).collect::<String>())
    } else {
        s
    }
}

#[test]
fn paridad_con_typescript() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/paridad");
    let mut archivos: Vec<_> = std::fs::read_dir(&dir).expect("faltan los casos: node paridad/generar.mjs").flatten().map(|e| e.path()).collect();
    archivos.sort();
    let (mut total, mut fallos) = (0usize, Vec::<String>::new());
    for p in archivos.iter().filter(|p| p.extension().is_some_and(|e| e == "json")) {
        let casos: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
        let modulo = p.file_stem().unwrap().to_string_lossy().to_string();
        // PARIDAD=modulo prueba solo ese archivo de casos.
        if std::env::var("PARIDAD").is_ok_and(|m| !m.is_empty() && m != modulo) {
            continue;
        }
        let mut del_modulo = 0;
        for (i, c) in casos.iter().enumerate() {
            total += 1;
            let f = c["f"].as_str().unwrap();
            let args = c["args"].as_array().cloned().unwrap_or_default();
            let r = imelody_core::api::call(f, &args);
            let etiqueta = format!("{modulo}#{i} {f}({})", corto(&Value::Array(args.clone())));
            match (c.get("error").is_some(), r) {
                (true, Ok(v)) => fallos.push(format!("{etiqueta}: TS lanzó error, Rust dio {}", corto(&v))),
                (true, Err(_)) => {}
                (false, Err(e)) => fallos.push(format!("{etiqueta}: Rust falló: {e}")),
                (false, Ok(v)) => {
                    let mut dif = Vec::new();
                    iguales(&c["out"], &v, "", c["tol"].as_f64().unwrap_or(1e-9), &mut dif);
                    if !dif.is_empty() {
                        fallos.push(format!("{etiqueta}: {}", dif.iter().take(3).cloned().collect::<Vec<_>>().join(" | ")));
                    }
                }
            }
            del_modulo += 1;
        }
        println!("{modulo}: {del_modulo} casos");
    }
    for f in fallos.iter().take(40) {
        eprintln!("✗ {f}");
    }
    assert!(fallos.is_empty(), "{} de {total} casos distintos de TS", fallos.len());
    println!("{total} casos idénticos a TS");
}
