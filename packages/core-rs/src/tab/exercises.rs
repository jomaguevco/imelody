//! Tablaturas de ejercicio generadas a partir de la teoría (tab/exercises.ts): escalas, arpegios,
//! patrones de fingerstyle con las formas de acorde de siempre, líneas de bajo.
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use super::tab::{tuning_by_id, TabColumn, TabEvent, TabPosition};
use crate::theory::chord::parse_chord_symbol;
use crate::theory::instrument::library_frets;
use crate::theory::note::chroma;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabExercise {
    pub id: String,
    pub title: String,
    /// 'Escalas' | 'Arpegios' | 'Fingerstyle' | 'Bajo' | 'Técnica'
    pub category: String,
    pub instrument: String,
    pub tuning_id: String,
    pub tempo: f64,
    pub beats: f64,
    /// Notas en orden (se digitan solas al cambiar de afinación o de cejilla).
    pub events: Vec<TabEvent>,
    /// Digitación exacta pensada para la afinación indicada (formas de acorde reales).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixed: Option<Vec<TabColumn>>,
    pub tip: String,
}

const MAJOR: &[f64] = &[2.0, 2.0, 1.0, 2.0, 2.0, 2.0, 1.0];
const NATURAL_MINOR: &[f64] = &[2.0, 1.0, 2.0, 2.0, 1.0, 2.0, 2.0];
const MINOR_PENTA: &[f64] = &[3.0, 2.0, 2.0, 3.0, 2.0];
const MAJOR_PENTA: &[f64] = &[2.0, 2.0, 3.0, 2.0, 3.0];
const BLUES: &[f64] = &[3.0, 2.0, 1.0, 1.0, 3.0, 2.0];

fn ev(start: f64, duration: f64, midi: f64) -> TabEvent {
    TabEvent { start, duration, midis: vec![midi], hint: None, exact: None }
}

/// Escala subiendo y bajando (en corcheas por defecto).
fn scale(start: f64, steps: &[f64], octaves: usize, note_beats: f64) -> Vec<TabEvent> {
    let mut up = vec![start];
    for _ in 0..octaves {
        for s in steps {
            up.push(up[up.len() - 1] + s);
        }
    }
    let mut notes = up.clone();
    notes.extend(up[..up.len() - 1].iter().rev());
    notes.iter().enumerate().map(|(i, &m)| ev(i as f64 * note_beats, note_beats, m)).collect()
}

/// Posiciones de una forma de guitarra (de grave a aguda, solo las cuerdas que suenan).
fn guitar_shape(symbol: &str) -> Vec<TabPosition> {
    let Some(c) = parse_chord_symbol(symbol) else { return Vec::new() };
    let frets = library_frets("guitar", chroma(&c.root), &c.kind).unwrap_or_default();
    let open = tuning_by_id("guitar").strings;
    frets
        .iter()
        .enumerate()
        .filter_map(|(s, f)| f.map(|f| TabPosition { string: s as f64, fret: f as f64, midi: open[s] + f as f64 }))
        .collect()
}

#[derive(Clone, Copy)]
enum Pat {
    /// Cuerda del acorde: 0 = la más grave que suene, -1 = la más aguda.
    N(i64),
    /// Bajo alterno.
    Alt,
}

/// Patrón de dedos sobre una progresión.
fn fingerstyle(chords: &[&str], pattern: &[Pat], beats_per_chord: f64) -> (Vec<TabEvent>, Vec<TabColumn>) {
    let mut fixed: Vec<TabColumn> = Vec::new();
    let step = beats_per_chord / pattern.len() as f64;
    for (ci, symbol) in chords.iter().enumerate() {
        let shape = guitar_shape(symbol);
        if shape.is_empty() {
            continue;
        }
        let len = shape.len() as i64;
        let bass = shape[0];
        // Bajo alterno: la siguiente cuerda grave del acorde.
        let alt = shape.get(1).copied().unwrap_or(bass);
        for (k, p) in pattern.iter().enumerate() {
            let pos = match *p {
                Pat::Alt => alt,
                Pat::N(p) if p < 0 => {
                    let i = len + p;
                    if i >= 0 && i < len {
                        shape[i as usize]
                    } else {
                        shape[shape.len() - 1]
                    }
                }
                Pat::N(p) => shape[p.min(len - 1) as usize],
            };
            let start = ci as f64 * beats_per_chord + k as f64 * step;
            fixed.push(TabColumn { event: ev(start, step, pos.midi), positions: vec![pos], missing: Vec::new() });
        }
    }
    let events = fixed.iter().map(|c| ev(c.event.start, c.event.duration, c.event.midis[0])).collect();
    (events, fixed)
}

/// Línea de bajo: un patrón de intervalos sobre la fundamental de cada acorde.
fn bass_line(chords: &[&str], pattern: &[f64], low: f64) -> Vec<TabEvent> {
    let mut out = Vec::new();
    for (ci, symbol) in chords.iter().enumerate() {
        let Some(c) = parse_chord_symbol(symbol) else { continue };
        let mut root = low + ((chroma(&c.root) as f64 - (low % 12.0) + 12.0) % 12.0);
        if root > low + 7.0 {
            root -= 12.0;
        }
        if root < low {
            root += 12.0;
        }
        let beat = 4.0 / pattern.len() as f64;
        for (k, iv) in pattern.iter().enumerate() {
            out.push(ev(ci as f64 * 4.0 + k as f64 * beat, beat, root + iv));
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn ex(id: &str, title: &str, category: &str, instrument: &str, tuning_id: &str, tempo: f64, beats: f64, events: Vec<TabEvent>, fixed: Option<Vec<TabColumn>>, tip: &str) -> TabExercise {
    TabExercise {
        id: id.into(),
        title: title.into(),
        category: category.into(),
        instrument: instrument.into(),
        tuning_id: tuning_id.into(),
        tempo,
        beats,
        events,
        fixed,
        tip: tip.into(),
    }
}

static EXERCISES: LazyLock<Vec<TabExercise>> = LazyLock::new(build);

/// El catálogo (en TS se calcula una vez y se guarda; aquí igual).
pub fn tab_exercises() -> &'static [TabExercise] {
    &EXERCISES
}

fn build() -> Vec<TabExercise> {
    use Pat::{Alt, N};
    let mut v: Vec<TabExercise> = Vec::new();

    /* --- Guitarra: escalas --- */
    v.push(ex("g-c-major", "Escala de Do mayor (dos octavas)", "Escalas", "guitar", "guitar", 80.0, 4.0, scale(48.0, MAJOR, 2, 0.5), None, "Primera posición: casi todo entre los trastes 0 y 3, un dedo por traste."));
    v.push(ex("g-g-major", "Escala de Sol mayor (dos octavas)", "Escalas", "guitar", "guitar", 80.0, 4.0, scale(43.0, MAJOR, 2, 0.5), None, "Empieza en la 6.ª cuerda, traste 3. Toda la escala sin mover la mano."));
    v.push(ex("g-a-minor", "Escala de La menor natural", "Escalas", "guitar", "guitar", 80.0, 4.0, scale(45.0, NATURAL_MINOR, 2, 0.5), None, "La relativa menor de Do: las mismas notas empezando en La."));
    v.push(ex("g-a-penta", "Pentatónica menor de La (posición 1)", "Escalas", "guitar", "guitar", 90.0, 4.0, scale(45.0, MINOR_PENTA, 2, 0.5), None, "La escala del rock y del blues: dos notas por cuerda desde el traste 5."));
    v.push(ex("g-e-penta", "Pentatónica menor de Mi (cuerdas al aire)", "Escalas", "guitar", "guitar", 90.0, 4.0, scale(40.0, MINOR_PENTA, 2, 0.5), None, "En primera posición, con cuerdas al aire: suena enseguida."));
    v.push(ex("g-g-penta-major", "Pentatónica mayor de Sol", "Escalas", "guitar", "guitar", 90.0, 4.0, scale(43.0, MAJOR_PENTA, 2, 0.5), None, "Alegre y country: la mayor sin las notas que chocan."));
    v.push(ex("g-a-blues", "Escala de blues de La", "Escalas", "guitar", "guitar", 80.0, 4.0, scale(45.0, BLUES, 2, 0.5), None, "La pentatónica menor con la \"nota blue\" (la quinta disminuida)."));
    v.push(ex("g-e-major", "Escala de Mi mayor (dos octavas)", "Escalas", "guitar", "guitar", 80.0, 4.0, scale(40.0, MAJOR, 2, 0.5), None, "Desde la cuerda más grave al aire."));

    /* --- Guitarra: técnica --- */
    let mut spider: Vec<TabEvent> = Vec::new();
    let open = tuning_by_id("guitar").strings;
    for (s, o) in open.iter().enumerate() {
        for (k, f) in [1.0, 2.0, 3.0, 4.0].iter().enumerate() {
            spider.push(ev((s * 4 + k) as f64 * 0.5, 0.5, o + f));
        }
    }
    let spider_fixed: Vec<TabColumn> = spider
        .iter()
        .enumerate()
        .map(|(i, e)| TabColumn {
            event: e.clone(),
            positions: vec![TabPosition { string: (i / 4) as f64, fret: (i % 4) as f64 + 1.0, midi: e.midis[0] }],
            missing: Vec::new(),
        })
        .collect();
    v.push(ex("g-spider", "La araña: trastes 1-2-3-4 en cada cuerda", "Técnica", "guitar", "guitar", 70.0, 4.0, spider, Some(spider_fixed), "Un dedo por traste y sin levantar los demás: calentamiento y fuerza."));

    /* --- Guitarra: arpegios y fingerstyle con las formas de siempre --- */
    let (e, f) = fingerstyle(&["C", "Am", "F", "G"], &[N(0), N(2), N(3), N(-1), N(3), N(2), N(3), N(-1)], 4.0);
    v.push(ex("g-arp-pop", "Arpegio p-i-m-a: C – Am – F – G", "Arpegios", "guitar", "guitar", 80.0, 4.0, e, Some(f), "Pulgar en el bajo, índice, medio y anular en las tres agudas."));
    let (e, f) = fingerstyle(&["C", "G", "Am", "Em"], &[N(0), N(-1), Alt, N(-2), N(0), N(-1), Alt, N(-2)], 4.0);
    v.push(ex("g-travis", "Fingerstyle estilo Travis: C – G – Am – Em", "Fingerstyle", "guitar", "guitar", 90.0, 4.0, e, Some(f), "El pulgar alterna dos bajos sin parar; los dedos tocan entre medias."));
    let (e, f) = fingerstyle(&["G", "Em", "C", "D"], &[N(0), N(2), N(3), N(4), N(3), N(2), N(3), N(4)], 4.0);
    v.push(ex("g-ballad", "Arpegio de balada: G – Em – C – D", "Fingerstyle", "guitar", "guitar", 70.0, 4.0, e, Some(f), "El acompañamiento clásico de baladas: bajo y subida por las cuerdas."));
    let (e, f) = fingerstyle(&["Am", "G", "F", "E"], &[N(0), N(3), N(4), N(-1), N(4), N(3)], 4.0);
    v.push(ex("g-andaluza", "Arpegio de la cadencia andaluza: Am – G – F – E", "Fingerstyle", "guitar", "guitar", 90.0, 3.0, e, Some(f), "En 3/4: el sonido flamenco y latino."));
    let (e, f) = fingerstyle(&["Am", "Dm", "E", "Am"], &[N(0), N(2), N(3), N(-1), N(3), N(2)], 4.0);
    v.push(ex("g-minor-arp", "Arpegio en La menor: Am – Dm – E – Am", "Arpegios", "guitar", "guitar", 80.0, 3.0, e, Some(f), "Tónica, subdominante y dominante en menor, en compás de 3."));

    /* --- Bajo --- */
    v.push(ex("b-root-fifth", "Fundamental y quinta: C – G – Am – F", "Bajo", "bass", "bass", 90.0, 4.0, bass_line(&["C", "G", "Am", "F"], &[0.0, 7.0, 12.0, 7.0], 28.0), None, "La base de casi todo el pop: fundamental, quinta y octava."));
    v.push(ex("b-walking-blues", "Walking bass: blues en La", "Bajo", "bass", "bass", 100.0, 4.0, bass_line(&["A", "A", "A", "A", "D", "D", "A", "A", "E", "D", "A", "E"], &[0.0, 4.0, 7.0, 9.0], 33.0), None, "Fundamental, tercera, quinta y sexta: el bajo que camina del blues y el rock and roll."));
    v.push(ex("b-octaves", "Octavas de disco: Am – F – C – G", "Bajo", "bass", "bass", 110.0, 4.0, bass_line(&["Am", "F", "C", "G"], &[0.0, 12.0, 0.0, 12.0, 0.0, 12.0, 0.0, 12.0], 28.0), None, "Saltos de octava en corcheas: el bajo del disco y del funk."));
    v.push(ex("b-e-major", "Escala de Mi mayor en el bajo", "Escalas", "bass", "bass", 80.0, 4.0, scale(28.0, MAJOR, 1, 1.0), None, "Desde la 4.ª cuerda al aire, en negras."));
    v.push(ex("b-a-penta", "Pentatónica menor de La en el bajo", "Escalas", "bass", "bass", 80.0, 4.0, scale(33.0, MINOR_PENTA, 1, 1.0), None, "Las cinco notas que siempre quedan bien en un rock en La."));

    /* --- Ukelele --- */
    v.push(ex("u-c-major", "Escala de Do mayor en ukelele", "Escalas", "ukulele", "ukulele", 80.0, 4.0, scale(60.0, MAJOR, 1, 0.5), None, "Desde la 3.ª cuerda (Do) al aire."));
    v.push(ex("u-a-penta", "Pentatónica menor de La en ukelele", "Escalas", "ukulele", "ukulele", 90.0, 4.0, scale(69.0, MINOR_PENTA, 1, 0.5), None, "Para tus primeros solos en ukelele."));
    let uke = tuning_by_id("ukulele").strings;
    let uke_arp: Vec<TabEvent> = ["C", "G", "Am", "F"]
        .iter()
        .enumerate()
        .flat_map(|(ci, s)| {
            let c = parse_chord_symbol(s).expect("acorde del catálogo");
            let frets = library_frets("ukelele", chroma(&c.root), &c.kind).unwrap_or_else(|| vec![Some(0), Some(0), Some(0), Some(3)]);
            let order = [1usize, 2, 3, 0, 3, 2, 1, 0];
            let uke = &uke;
            order
                .into_iter()
                .enumerate()
                .map(move |(k, st)| ev(ci as f64 * 4.0 + k as f64 * 0.5, 0.5, uke[st] + frets.get(st).copied().flatten().unwrap_or(0) as f64))
                .collect::<Vec<_>>()
        })
        .collect();
    v.push(ex("u-arp", "Arpegio de ukelele: C – G – Am – F", "Arpegios", "ukulele", "ukulele", 80.0, 4.0, uke_arp, None, "Cuerdas 3-2-1-4 arriba y abajo: el sonido hawaiano."));

    /* --- Charango --- */
    v.push(ex("ch-c-major", "Escala de Do mayor en charango", "Escalas", "charango", "charango", 80.0, 4.0, scale(72.0, MAJOR, 1, 0.5), None, "Desde la 4.ª orden (Do) al aire."));
    v.push(ex("ch-a-minor", "Escala de La menor en charango", "Escalas", "charango", "charango", 80.0, 4.0, scale(69.0, NATURAL_MINOR, 1, 0.5), None, "El modo de muchos huaynos y canciones andinas."));

    /* --- Violín --- */
    v.push(ex("v-g-major", "Escala de Sol mayor (dos octavas)", "Escalas", "violin", "violin", 70.0, 4.0, scale(55.0, MAJOR, 2, 1.0), None, "Primera escala del violín: desde la cuerda Sol al aire."));
    v.push(ex("v-d-major", "Escala de Re mayor (dos octavas)", "Escalas", "violin", "violin", 70.0, 4.0, scale(62.0, MAJOR, 2, 1.0), None, "Desde la cuerda Re al aire; la segunda octava pide 3.ª posición o la cuerda Mi."));
    v.push(ex("v-a-major", "Escala de La mayor (una octava)", "Escalas", "violin", "violin", 70.0, 4.0, scale(69.0, MAJOR, 1, 1.0), None, "Desde la cuerda La: dedos 1, 2 alto y 3."));
    v.push(ex("v-a-minor", "Escala de La menor melódica (una octava)", "Escalas", "violin", "violin", 70.0, 4.0, scale(69.0, &[2.0, 1.0, 2.0, 2.0, 2.0, 2.0, 1.0], 1, 1.0), None, "Sube con Fa# y Sol#; en la versión clásica baja como la natural."));

    // En TS aquí se digitan las que no traen digitación fija solo para comprobar que se puede
    // (el resultado se descarta): no cambia nada, así que no se repite.
    v
}
