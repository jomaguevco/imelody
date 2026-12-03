//! Lector y escritor de XML mínimo, suficiente para MusicXML (score/xml.ts). Es el mismo analizador
//! escrito a mano que en TS, para que un documento mal formado dé el mismo resultado (o el mismo error).
use std::sync::LazyLock;

use regex::Regex;
use serde::de::Error as _;
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

#[derive(Debug, Clone, Default, PartialEq)]
pub struct XmlNode {
    pub name: String,
    /// Atributos en orden de inserción (como las claves de un objeto de JS).
    pub attrs: Vec<(String, String)>,
    pub children: Vec<XmlNode>,
    /// Texto directo del elemento (sin el de sus hijos).
    pub text: String,
}

impl XmlNode {
    pub fn new(name: &str, text: &str) -> XmlNode {
        XmlNode { name: name.to_string(), attrs: Vec::new(), children: Vec::new(), text: text.to_string() }
    }
    pub fn attr(&self, k: &str) -> Option<&str> {
        self.attrs.iter().find(|(a, _)| a == k).map(|(_, v)| v.as_str())
    }
    /// `attrs[k] = v` de JS: conserva la posición si ya existía. `__proto__` no crea una clave.
    pub fn set_attr(&mut self, k: &str, v: String) {
        if k == "__proto__" {
            return;
        }
        match self.attrs.iter_mut().find(|(a, _)| a == k) {
            Some(e) => e.1 = v,
            None => self.attrs.push((k.to_string(), v)),
        }
    }
    pub fn remove_attr(&mut self, k: &str) {
        self.attrs.retain(|(a, _)| a != k);
    }
    /// Orden de `Object.entries`: primero las claves que son índices enteros (de menor a mayor), luego el resto.
    pub fn attrs_in_js_order(&self) -> Vec<&(String, String)> {
        let mut idx: Vec<(u32, &(String, String))> = self.attrs.iter().filter_map(|e| array_index(&e.0).map(|i| (i, e))).collect();
        idx.sort_by_key(|x| x.0);
        let mut out: Vec<&(String, String)> = idx.into_iter().map(|x| x.1).collect();
        out.extend(self.attrs.iter().filter(|e| array_index(&e.0).is_none()));
        out
    }
}

/// Índice de array canónico de JS ("0", "12"; no "012" ni "4294967295").
fn array_index(k: &str) -> Option<u32> {
    if k.is_empty() || !k.bytes().all(|b| b.is_ascii_digit()) || (k.len() > 1 && k.starts_with('0')) {
        return None;
    }
    k.parse::<u64>().ok().filter(|&v| v < 4294967295).map(|v| v as u32)
}

impl Serialize for XmlNode {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        struct Attrs<'a>(&'a [(String, String)]);
        impl Serialize for Attrs<'_> {
            fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                let mut m = s.serialize_map(Some(self.0.len()))?;
                for (k, v) in self.0 {
                    m.serialize_entry(k, v)?;
                }
                m.end()
            }
        }
        let mut m = s.serialize_map(Some(4))?;
        m.serialize_entry("name", &self.name)?;
        m.serialize_entry("attrs", &Attrs(&self.attrs))?;
        m.serialize_entry("children", &self.children)?;
        m.serialize_entry("text", &self.text)?;
        m.end()
    }
}

impl<'de> Deserialize<'de> for XmlNode {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<XmlNode, D::Error> {
        #[derive(Deserialize)]
        struct Raw {
            name: String,
            #[serde(default)]
            attrs: serde_json::Map<String, serde_json::Value>,
            #[serde(default)]
            children: Vec<XmlNode>,
            #[serde(default)]
            text: String,
        }
        let r = Raw::deserialize(d)?;
        let mut attrs = Vec::new();
        for (k, v) in r.attrs {
            match v {
                serde_json::Value::String(s) => attrs.push((k, s)),
                _ => return Err(D::Error::custom("atributo que no es texto")),
            }
        }
        Ok(XmlNode { name: r.name, attrs, children: r.children, text: r.text })
    }
}

/// Espacio en blanco de JS (`\s` y `trim`).
pub fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// `String.prototype.trim` de JS.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// Lo que da `obj[nombre]` (convertido a texto) en un objeto literal de JS por las propiedades heredadas de
/// `Object.prototype` (p. ej. `&constructor;` en TS se sustituye por el texto de la función `Object`).
pub fn object_proto_text(name: &str) -> Option<String> {
    let f = |n: &str| Some(format!("function {n}() {{ [native code] }}"));
    match name {
        "constructor" => f("Object"),
        "__proto__" => Some("[object Object]".to_string()),
        "hasOwnProperty" | "isPrototypeOf" | "propertyIsEnumerable" | "toString" | "valueOf" | "toLocaleString" | "__defineGetter__" | "__defineSetter__" | "__lookupGetter__" | "__lookupSetter__" => f(name),
        _ => None,
    }
}

static ENTITY_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z0-9_]+);").unwrap());

fn decode(s: &str) -> Result<String, String> {
    if !s.contains('&') {
        return Ok(s.to_string());
    }
    let mut out = String::with_capacity(s.len());
    let mut last = 0;
    for c in ENTITY_RE.captures_iter(s) {
        let m = c.get(0).unwrap();
        let e = c.get(1).unwrap().as_str();
        out.push_str(&s[last..m.start()]);
        last = m.end();
        if let Some(rest) = e.strip_prefix('#') {
            let (digits, radix) = match rest.strip_prefix(['x', 'X']) {
                Some(h) => (h, 16.0),
                None => (rest, 10.0),
            };
            let code = digits.chars().fold(0.0f64, |a, ch| a * radix + ch.to_digit(16).unwrap() as f64);
            if !code.is_finite() {
                out.push_str(m.as_str());
            } else if code > 1114111.0 {
                // String.fromCodePoint lanza RangeError.
                return Err(format!("Invalid code point {code}"));
            } else {
                // Un sustituto suelto (D800-DFFF) no cabe en un String de Rust.
                out.push(char::from_u32(code as u32).unwrap_or('\u{fffd}'));
            }
            continue;
        }
        let v = match e {
            "amp" => Some("&".to_string()),
            "lt" => Some("<".to_string()),
            "gt" => Some(">".to_string()),
            "quot" => Some("\"".to_string()),
            "apos" => Some("'".to_string()),
            _ => object_proto_text(e),
        };
        out.push_str(v.as_deref().unwrap_or(m.as_str()));
    }
    out.push_str(&s[last..]);
    Ok(out)
}

fn encode(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

static ATTR_RE: LazyLock<Regex> = LazyLock::new(|| {
    let ws = r"\t\n\x0B\x0C\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
    Regex::new(&format!(r#"([^{ws}=]+)[{ws}]*=[{ws}]*("([^"]*)"|'([^']*)')"#)).unwrap()
});

fn find_from(s: &str, pat: &str, from: usize) -> Option<usize> {
    if from > s.len() {
        return None;
    }
    s[from..].find(pat).map(|p| p + from)
}

/// Devuelve el elemento raíz. Error si el documento no está bien formado.
pub fn parse_xml(source: &str) -> Result<XmlNode, String> {
    // Pila de nodos abiertos; el primero es el documento. Todos los delimitadores son ASCII, así que trabajar
    // por bytes da los mismos cortes que los índices UTF-16 de JS.
    let mut stack: Vec<XmlNode> = vec![XmlNode::new("#document", "")];
    let b = source.as_bytes();
    let n = b.len();
    let mut i = 0;
    let vacia = || "Cannot read properties of undefined".to_string();
    while i < n {
        let Some(lt) = find_from(source, "<", i) else { break };
        if lt > i {
            let t = decode(&source[i..lt])?;
            stack.last_mut().ok_or_else(vacia)?.text.push_str(&t);
        }
        let rest = &source[lt..];
        if rest.starts_with("<!--") {
            i = find_from(source, "-->", lt + 4).map_or(n, |e| e + 3);
            continue;
        }
        if rest.starts_with("<![CDATA[") {
            let end = find_from(source, "]]>", lt + 9);
            let t = &source[lt + 9..end.unwrap_or(n)];
            stack.last_mut().ok_or_else(vacia)?.text.push_str(t);
            i = end.map_or(n, |e| e + 3);
            continue;
        }
        if rest.starts_with("<?") {
            i = find_from(source, "?>", lt + 2).map_or(n, |e| e + 2);
            continue;
        }
        if rest.starts_with("<!") {
            let mut depth = 0i64;
            let mut j = lt + 2;
            while j < n {
                match b[j] {
                    b'[' => depth += 1,
                    b']' => depth -= 1,
                    b'>' if depth <= 0 => break,
                    _ => {}
                }
                j += 1;
            }
            i = j + 1;
            continue;
        }
        let gt = find_tag_end(b, lt + 1).ok_or("XML mal formado: etiqueta sin cerrar.")?;
        let raw = &source[lt + 1..gt];
        i = gt + 1;
        if let Some(close) = raw.strip_prefix('/') {
            let name = js_trim(close);
            let top = stack.pop().ok_or_else(vacia)?;
            if top.name != name {
                return Err(format!("XML mal formado: </{name}> inesperado."));
            }
            // Se cerró el propio documento («</#document>»): en TS cualquier paso siguiente falla.
            stack.last_mut().ok_or_else(vacia)?.children.push(top);
            continue;
        }
        let self_closing = raw.ends_with('/');
        let body = if self_closing { &raw[..raw.len() - 1] } else { raw };
        let name_end = body.find(is_js_space);
        let name = name_end.map_or(body, |e| &body[..e]);
        let mut node = XmlNode::new(name, "");
        let rest = name_end.map_or("", |e| &body[e..]);
        for c in ATTR_RE.captures_iter(rest) {
            let v = c.get(3).or(c.get(4)).map_or("", |m| m.as_str());
            node.set_attr(&c[1], decode(v)?);
        }
        if self_closing {
            stack.last_mut().ok_or_else(vacia)?.children.push(node);
        } else {
            stack.push(node);
        }
    }
    if stack.len() != 1 {
        return Err("XML mal formado: faltan etiquetas de cierre.".into());
    }
    let root = stack.pop().unwrap();
    root.children.into_iter().next().ok_or_else(|| "XML vacío.".to_string())
}

fn find_tag_end(s: &[u8], from: usize) -> Option<usize> {
    let mut quote: Option<u8> = None;
    for (j, &c) in s.iter().enumerate().skip(from) {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
        } else if c == b'"' || c == b'\'' {
            quote = Some(c);
        } else if c == b'>' {
            return Some(j);
        }
    }
    None
}

pub fn serialize_xml(node: &XmlNode, declaration: bool) -> String {
    let mut out = String::new();
    if declaration {
        out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    }
    fn write(x: &XmlNode, out: &mut String) {
        let mut attrs = String::new();
        for (k, v) in x.attrs_in_js_order() {
            attrs.push_str(&format!(" {k}=\"{}\"", encode(v)));
        }
        let text = js_trim(&x.text);
        if x.children.is_empty() && text.is_empty() {
            out.push_str(&format!("<{}{attrs}/>", x.name));
            return;
        }
        out.push_str(&format!("<{}{attrs}>", x.name));
        if !text.is_empty() {
            out.push_str(&encode(text));
        }
        for c in &x.children {
            write(c, out);
        }
        out.push_str(&format!("</{}>", x.name));
    }
    write(node, &mut out);
    out
}

/// Primer hijo con ese nombre.
pub fn child<'a>(node: Option<&'a XmlNode>, name: &str) -> Option<&'a XmlNode> {
    node?.children.iter().find(|c| c.name == name)
}

/// Todos los hijos con ese nombre.
pub fn children_of<'a>(node: Option<&'a XmlNode>, name: &str) -> Vec<&'a XmlNode> {
    node.map(|n| n.children.iter().filter(|c| c.name == name).collect()).unwrap_or_default()
}

/// Texto de un hijo, recortado.
pub fn text_of(node: Option<&XmlNode>, name: &str) -> Option<String> {
    child(node, name).map(|c| js_trim(&c.text).to_string())
}
