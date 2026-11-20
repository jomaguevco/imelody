/**
 * Dyli como orbe sonoro (18-nov; el usuario eligió «orbe sonoro sin cara»: el pollito «no tenía nada que ver con la
 * música»). Mismo lenguaje que el logo de la clave de sol: trazo perla luminoso sobre grafito.
 *
 * Una esfera de cristal oscuro (sin ray marching: la esfera es analítica, cuesta muy poco) con:
 * - filo perla iridiscente (lila ↔ menta, gira despacio) y dos brillos de barniz;
 * - dentro, tres ondas de luz (como un osciloscopio) que se mueven al hablar/cantar, o siete barras de ecualizador
 *   cuando escucha; se desplazan arriba/abajo en el afinador (nota alta/baja);
 * - halo alrededor (se apaga antes del borde del lienzo), arco que orbita cuando piensa y onda expansiva al tocarlo.
 * Las emociones son color (tinte), brillo, ritmo y forma de las ondas; no hay cara.
 */
import { INK_EXT, type InkForces, InkSim } from './inkSim';

export interface OrbPalette {
  body: [number, number, number];
  rimA: [number, number, number];
  rimB: [number, number, number];
  line: [number, number, number];
  /** Óleo pastel del interior (18-nov, estilo ElevenLabs): hondo, A, B, C y crema. */
  oil?: [number, number, number][];
}

export interface OrbParams {
  /** Lienzo (px de dispositivo), centro (px, origen arriba a la izquierda) y radio (px). */
  size: number;
  /** Alto del lienzo si no es cuadrado (en el escritorio es ancho). */
  sizeY?: number;
  cx: number;
  cy: number;
  R: number;
  time: number;
  sx: number;
  sy: number;
  /** Amplitud de las ondas 0-1 y su velocidad (rad/s aprox.). */
  wave: number;
  waveSpeed: number;
  /** Desplazamiento vertical de las ondas -1…1 (afinador) y giro de las ondas (rad). */
  shift: number;
  tiltLine: number;
  /** Cuánto se ven las barras (escuchar) y sus alturas 0-1. */
  barsAmt: number;
  bars: number[];
  think: number;
  tint: [number, number, number];
  tintAmt: number;
  glow: number;
  dim: number;
  halo: number;
  /** Onda al tocarlo: 0-1 de avance, negativo = ninguna. */
  ripple: number;
  jitter: number;
  palette: OrbPalette;
  /** Ojos (19-nov): dos píldoras largas en el centro que al hablar se funden en una onda. */
  eyes: OrbEyes;
  /** Fluido (19-nov): el orbe es una gota de líquido con corrientes dentro que expresan la emoción. */
  fluid?: OrbFluid;
  /** Slime (19-nov): punto donde lo agarras, relativo al centro del cuerpo (en radios, y hacia arriba), y cuánto
   *  tira (0 = suelto). El cuerpo y ese punto se unen con un hilo elástico que adelgaza al estirarse. */
  anchor?: { x: number; y: number; amt: number };
  /** Gota de agua (cuerpo blando, softBody.ts): distancia del centro al borde en 32 ángulos (de -π a π). */
  ring?: Float32Array;
  /** Gotas del menú (drops.ts): centro (radios, relativo al cuerpo, y arriba), radio y cuánto han brotado 0-1;
   *  y por gota: hilo 0-1 (unida al cuerpo) y estado (1 ratón encima, 2 activa, 3 ambas). */
  drops?: { x: number; y: number; r: number; e: number; strand: number; state: number; vx?: number; vy?: number; flat?: number; wob?: number }[];
  /** Objetos hechos de su propio líquido (desk/activities.tsx): cuánto han brotado gafas, libro, guitarra y notas
   *  (0-1), la página que pasa, el rasgueo, y las notas que flotan (x, y, tamaño, opacidad; radios desde el cuerpo). */
  props?: { glasses: number; book: number; guitar: number; flip: number; strum: number; notes: { x: number; y: number; s: number; a: number }[] };
  /** Globo de nieve (liquid.ts): purpurina empaquetada, giro acumulado del remolino, chapoteo y turbulencia. */
  liquid?: { a: Float32Array; b: Float32Array; theta: number; sx: number; sy: number; turb: number };
  /** Gota sobre un altavoz (musicEar.ts): graves, agudos, nº de ondas de la corona (2-9) y su fase. */
  audio?: { bass: number; high: number; modes: number; phase: number };
  /** Tinta en agua (inkSim.ts): fuerzas de este fotograma (y dt). Sin ellas, el interior de antes (corrientes). */
  ink?: InkForces & { dt: number };
  /** Estela que forma parte del cuerpo (paseo por el escritorio): puntos (radios, relativos al cuerpo, y arriba) y
   *  radio de cada uno; se unen entre sí y con el cuerpo como un hilo de agua que adelgaza. */
  trail?: Float32Array;
  trailN?: number;
  /** Borde de arriba de la barra de tareas (px del lienzo desde arriba; sin él, nada): por debajo no se pinta nada. */
  floorY?: number;
  /** Alas de su propio líquido para volar por el medio del escritorio: cuánto han salido 0-1 y el aleteo (rad). */
  wings?: { amt: number; flap: number };
}

export interface OrbFluid {
  /** Cuánto se ven las corrientes 0-1, su velocidad, turbulencia (hervir) y giro (remolino). */
  amount: number;
  speed: number;
  turb: number;
  swirl: number;
  /** Empuje hacia fuera (sorpresa: estalla) o hacia abajo (pena: gotea), -1…1. */
  push: number;
  sag: number;
  /** Colores de las corrientes (lineales 0-1). */
  c1: [number, number, number];
  c2: [number, number, number];
  /** Ondulación de la superficie (gota): amplitud, «púas» 0-1 (enfado), y velocidad. */
  wob: number;
  spiky: number;
  wobSpeed: number;
  /** Velocidad de la ventana en el escritorio (radios/s): la gota se estira hacia atrás al moverse. */
  vx: number;
  vy: number;
  /** Tiempos propios del fluido y de la ondulación (los lleva el que anima: cambiar de velocidad no da saltos). */
  phase: number;
  wobPhase: number;
}

export const FLUID_REST: OrbFluid = {
  amount: 0.45, speed: 0.35, turb: 0.25, swirl: 0.2, push: 0, sag: 0,
  c1: [0.86, 0.81, 0.98], c2: [0.76, 0.94, 0.88], wob: 0.012, spiky: 0, wobSpeed: 1, vx: 0, vy: 0, phase: 0, wobPhase: 0,
};

export interface OrbEyes {
  /** Mirada -1…1 (x a la derecha, y arriba). */
  lx: number;
  ly: number;
  /** Abiertos 0-1 (parpadeo, sueño). */
  open: number;
  /** Sonrisa de ojos ^^ 0-1. */
  happy: number;
  /** Párpados inclinados: +1 enfado (hacia dentro), -1 pena (hacia fuera); lidAmt cuánto tapan. */
  lid: number;
  lidAmt: number;
  /** 0-1: los ojos se funden en la onda de la voz. */
  talk: number;
  /** Tamaño 1 = normal (sorpresa > 1). */
  size: number;
  /** Ojo izquierdo más cerrado (<0) o el derecho (>0): duda, picardía. */
  squint: number;
  /** Giro de los ojos (rad): curiosidad, mareo. */
  tilt: number;
  /** 0-1: «pensando»: los ojos se vuelven dos puntos que giran en círculo con estela (rueda de carga). */
  spin: number;
  /** Ángulo de la rueda (rad), lo lleva el que anima. */
  spinPhase: number;
  /** 0-1: ojos de corazón (cariño). */
  heart: number;
  /** Lágrima: avance 0-1 de la gota que cae (negativo = ninguna). */
  tear: number;
}

const ONES32 = new Float32Array(32).fill(1);
const oilBuf = new Float32Array(15);
/** Óleo perla: lavanda honda, melocotón, cielo, menta y crema. */
export const OIL_DEFAULT: [number, number, number][] = [[0.62, 0.58, 0.82], [1.0, 0.76, 0.66], [0.68, 0.8, 1.0], [0.68, 0.95, 0.85], [1.0, 0.97, 0.93]];
const NO_PARTS = new Float32Array(36 * 4); // tamaño 0: sin purpurina (retratos)
const dropBuf = new Float32Array(48);
const dropSBuf = new Float32Array(24);
const dropVBuf = new Float32Array(48);
const noteBuf = new Float32Array(16);

export const EYES_REST: OrbEyes = { lx: 0, ly: 0, open: 1, happy: 0, lid: 0, lidAmt: 0, talk: 0, size: 1, squint: 0, tilt: 0, spin: 0, spinPhase: 0, heart: 0, tear: -1 };

const VS = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
out vec4 outColor;
uniform vec2 uCenter;
uniform vec2 uSize;
uniform float uR;
uniform float uTime;
uniform vec2 uScale;
uniform vec2 uWave;
uniform vec2 uShift;
uniform float uBarsAmt;
uniform float uBars[7];
uniform float uThink;
uniform vec4 uTint;
uniform vec3 uFx;
uniform vec2 uRipJit;
uniform vec3 uBody;
uniform vec3 uRimA;
uniform vec3 uRimB;
uniform vec3 uLine;
uniform vec4 uEyeA; // mirada x, y, abiertos, tamaño
uniform vec4 uEyeB; // sonrisa, inclinación párpado, cuánto tapa, onda
uniform vec2 uEyeC; // guiño, giro
uniform vec4 uEyeD; // rueda de carga, su ángulo, corazón, lágrima
uniform vec4 uFlow;  // cantidad, turbulencia, remolino, fase
uniform vec2 uFlow2; // empuje (estalla), caída (gotea)
uniform vec3 uFC1;
uniform vec3 uFC2;
uniform vec4 uWob;   // amplitud, púas, fase de la ondulación, -
uniform vec2 uVel;
uniform vec3 uAnchor; // x, y (radios, relativo al cuerpo), cuánto tira
uniform float uRing[32]; // perfil de la gota de agua
uniform vec4 uDrop[12];
uniform vec2 uDropS[12];
uniform vec4 uDropV[12]; // por gota: velocidad x, y (radios/s), aplastada 0-1, temblor 0-1
uniform vec4 uProp;      // gafas, libro, guitarra, notas (cuánto han brotado)
uniform vec4 uProp2;     // página que pasa 0-1, rasgueo (rad), ojos x, y (radios)
uniform vec4 uNote[4];   // notas que flotan: x, y, tamaño, opacidad
uniform int uDropN;
uniform vec4 uPartA[36]; // purpurina: x, y, estela
uniform vec4 uPartB[36]; // tamaño, brillo, profundidad, destello
uniform vec4 uLiq;       // giro acumulado, chapoteo x, y, turbulencia
uniform vec4 uAud;       // graves, agudos, nº de ondas, fase
uniform vec3 uOil[5];    // óleo: hondo, A, B, C, crema
uniform sampler2D uDye;  // tinta (inkSim)
uniform float uInk;      // 1 = hay tinta
uniform vec3 uTrail[16]; // estela del cuerpo: x, y, radio
uniform int uTrailN;
uniform vec2 uWing;    // alas: cuánto, aleteo
uniform float uFloorY;   // barra de tareas: bloque sólido (px del lienzo desde arriba; <0 = no hay)

float sdPill(vec2 p, vec2 b) { // rectángulo de esquinas redondas (radio = media anchura): píldora
  float r = min(b.x, b.y);
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float dot2(vec2 v) { return dot(v, v); }
float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; }
  return s;
}
float sdHeart(vec2 p) { // iq: corazón de alto ~1, punta abajo en el origen
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return sqrt(dot2(p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;
  return sqrt(min(dot2(p - vec2(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y);
}
// Campo del slime en radios (negativo dentro): el cuerpo con su superficie ondulada, la bolita del punto agarrado y el
// hilo que los une (más fino cuanto más se estira), todo fundido con unión suave.
float ringR(float a) {
  // Catmull-Rom cíclico sobre los 32 radios.
  float x = (a + 3.14159265) / 6.2831853 * 32.0;
  int i1 = int(floor(x));
  float t = x - float(i1);
  int i0 = (i1 + 31) % 32, i2 = (i1 + 1) % 32, i3 = (i1 + 2) % 32;
  i1 = i1 % 32;
  float p0 = uRing[i0], p1 = uRing[i1], p2 = uRing[i2], p3 = uRing[i3];
  return 0.5 * ((2.0 * p1) + (-p0 + p2) * t + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t * t + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t * t * t);
}
float bodyF(vec2 p) {
  float a0 = atan(p.y, p.x);
  float wph = uWob.z;
  float wob = (ringR(a0) - 1.0) + uWob.x * (0.55 * sin(3.0 * a0 + wph * 1.3) + 0.35 * sin(5.0 * a0 - wph * 1.9) + 0.3 * sin(2.0 * a0 + wph * 0.7));
  wob += uWob.x * uWob.y * 0.9 * sin(11.0 * a0 + wph * 6.0) * (0.6 + 0.4 * sin(wph * 3.1 + a0 * 4.0));
  wob += uFlow2.y * 0.06 * smoothstep(0.0, -1.0, sin(a0));
  // Gota sobre un altavoz: los graves la ovalan (modos 2 y 3 de Rayleigh) y lo agudo levanta una corona de ondas
  // pequeñas (ondas de Faraday); n no entero = mezcla de los dos enteros vecinos (sin costura en ±π).
  if (uAud.x + uAud.y > 0.002) {
    float ph = uAud.w;
    wob += uAud.x * (0.05 * cos(2.0 * a0 + 0.4) * sin(ph * 2.0) + 0.032 * cos(3.0 * a0 - 0.7) * sin(ph * 3.0 + 1.1));
    float n0 = floor(uAud.z), nf = uAud.z - n0;
    float cr = mix(cos(n0 * a0 + ph * 0.3), cos((n0 + 1.0) * a0 - ph * 0.3), nf);
    wob += uAud.y * 0.026 * cr * sin(ph * 7.0);
  }
  return length(p) - (1.0 + wob);
}
// campo del cuerpo solo (sin gotas): el halo sale de aquí (antes cada gota llevaba su halo y parecía un «fondo»)
float gBodyF = 1e3;
float smin2(float a, float b, float k) { float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0); return mix(b, a, h) - k * h * (1.0 - h); }
float slimeF(vec2 p) {
  float f = bodyF(p);
  float amt = uAnchor.z;
  if (amt > 0.002) {
    vec2 A = uAnchor.xy;
    float L = length(A);
    float rA = 0.26 * amt;
    float fa = length(p - A) - rA;
    // hilo: cápsula del centro al ancla con radio que se estrecha en medio y adelgaza al estirarse
    vec2 ba = A;
    float h = clamp(dot(p, ba) / max(1e-4, dot(ba, ba)), 0.0, 1.0);
    float thin = 1.0 / (1.0 + 0.9 * max(0.0, L - 1.0));
    float rad = mix(0.55, rA * 0.9, h) * mix(1.0, 0.45 + 0.55 * thin, sin(h * 3.14159)) * amt;
    float fs = length(p - ba * h) - rad;
    f = smin2(f, smin2(fs, fa, 0.12), 0.32 * amt + 0.02);
  }
  // Alas de líquido: dos membranas que nacen de los hombros y aletean (para cruzar el escritorio por el aire)
  if (uWing.x > 0.01) {
    for (int k = 0; k < 2; k++) {
      float sd = k == 0 ? -1.0 : 1.0;
      float a = 0.35 + 0.55 * sin(uWing.y);
      vec2 sh = vec2(sd * 0.72, 0.18);
      vec2 dir = vec2(sd * cos(a), sin(a));
      vec2 q = p - sh - dir * 0.55 * uWing.x;
      vec2 qq = vec2(dot(q, dir), dot(q, vec2(-dir.y, dir.x)));
      // gota alargada: ancha en el medio, fina en la punta
      float wl = 0.62 * uWing.x, wt = 0.2 * uWing.x * (1.0 - 0.35 * clamp(qq.x / max(0.01, wl), -1.0, 1.0));
      float wd = length(qq / vec2(wl, max(0.02, wt))) - 1.0;
      wd *= min(wl, wt);
      f = smin2(f, wd, 0.14);
    }
  }
  gBodyF = f;
  // Gotas (las del menú y los trozos de su cuerpo que salpican): se comportan como líquido. Se estiran en la
  // dirección en que vuelan, se aplastan en charquitos al tocar la barra, tiemblan al chocar, se funden entre sí al
  // tocarse (unión suave) y, unidas a él por un hilo que adelgaza, vuelven a su cuerpo.
  float fdAll = 1e3;
  float maxSt = 0.0;
  for (int i = 0; i < 12; i++) {
    if (i >= uDropN) break;
    vec4 D = uDrop[i];
    if (D.w <= 0.001) continue;
    vec2 c = D.xy;
    vec2 dv = p - c;
    vec4 V = uDropV[i];
    float sp = length(V.xy);
    if (sp > 0.05) {
      vec2 u = V.xy / sp, w = vec2(-u.y, u.x);
      float stv = 1.0 + min(0.12, sp * 0.02); // en el aire casi redondas (tensión superficial)
      dv = u * (dot(dv, u) / stv) + w * (dot(dv, w) * sqrt(stv));
    }
    // charquito: más ancho y más bajo, apoyado por abajo
    dv.x /= 1.0 + 0.45 * V.z;
    dv.y = (dv.y + D.z * 0.3 * V.z) / (1.0 - 0.3 * V.z);
    float an = atan(dv.y, dv.x);
    float wob = 0.02 * sin(3.0 * an + uTime * 1.2 + float(i) * 1.7) * D.w + V.w * 0.08 * sin(2.0 * an + uTime * 9.0 + float(i));
    float fd = length(dv) - D.z * (1.0 + wob);
    float st = uDropS[i].x;
    if (st > 0.01) {
      float h = clamp(dot(p, c) / max(1e-4, dot(c, c)), 0.0, 1.0);
      float rad = mix(0.4, D.z * 0.75, h) * (1.0 - 0.72 * sin(h * 3.14159)) * st;
      fd = smin2(fd, length(p - c * h) - rad, 0.08);
      maxSt = max(maxSt, st);
    }
    fdAll = smin2(fdAll, fd, 0.06);
  }
  if (fdAll < 1e2) f = smin2(f, fdAll, 0.05 + 0.16 * maxSt);
  // Estela del cuerpo: cápsulas de un punto al siguiente (desde el cuerpo hacia atrás), cada vez más finas, fundidas
  // con unión suave: un hilo de agua que sale de Dyli y sigue el trazo de la figura.
  if (uTrailN > 0) {
    vec3 prev = vec3(0.0, 0.0, 0.55);
    float ft = 1e3;
    for (int i = 0; i < 16; i++) {
      if (i >= uTrailN) break;
      vec3 cur = uTrail[i];
      vec2 ba = cur.xy - prev.xy, pa = p - prev.xy;
      float h = clamp(dot(pa, ba) / max(1e-5, dot(ba, ba)), 0.0, 1.0);
      ft = min(ft, length(pa - ba * h) - mix(prev.z, cur.z, h));
      prev = cur;
    }
    f = smin2(f, ft, 0.22);
  }
  return f;
}
#ifdef PROPS
// ---- Objetos de su propio líquido: gafas, libro, guitarra y notas (brotan del cuerpo y se reabsorben) ----
float sdCap(vec2 p, vec2 a, vec2 b, float r) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h) - r; }
float sdRBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
vec2 rot2(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x + s * p.y, -s * p.x + c * p.y); }
float gGuit = 1e3;
float propsF(vec2 p) {
  float d = 1e3;
  gGuit = 1e3;
  // Gafas: dos aros de líquido alrededor de los ojos, el puente y las patillas que se funden con los lados del cuerpo.
  float gA = uProp.x;
  if (gA > 0.01) {
    vec2 e = uProp2.zw;
    float rr = 0.17 * gA, w = 0.024 * gA;
    for (int k = 0; k < 2; k++) {
      float sd = k == 0 ? -1.0 : 1.0;
      d = min(d, abs(length(p - e - vec2(sd * 0.205, 0.0)) - rr) - w);
      d = min(d, sdCap(p, e + vec2(sd * (0.205 + rr), 0.03), vec2(sd * mix(0.4, 0.98, gA), 0.1 + e.y * 0.5), w * 0.8));
    }
    d = min(d, sdCap(p, e + vec2(-0.205 + rr * 0.9, 0.04), e + vec2(0.205 - rr * 0.9, 0.04), w * 0.8));
  }
  // Libro: dos páginas abiertas en V delante del cuerpo, sostenidas por dos bracitos; una página pasa.
  float bA = uProp.y;
  if (bA > 0.01) {
    vec2 o = vec2(0.0, -0.42);
    vec2 q = (p - o) / max(0.05, bA);
    float pg = min(sdRBox(rot2(q - vec2(-0.2, 0.0), -0.22), vec2(0.19, 0.13), 0.03), sdRBox(rot2(q - vec2(0.2, 0.0), 0.22), vec2(0.19, 0.13), 0.03));
    float fl = uProp2.x;
    if (fl > 0.0 && fl < 1.0) {
      float cx = cos(fl * 3.14159);
      vec2 fq = q - vec2(0.2 * cx, 0.03 * sin(fl * 3.14159));
      pg = min(pg, sdRBox(vec2(fq.x / max(0.08, abs(cx)), fq.y), vec2(0.19, 0.12), 0.03) * max(0.08, abs(cx)));
    }
    d = min(d, pg * bA);
    d = min(d, sdCap(p, vec2(-0.55, -0.15), o + vec2(-0.36, 0.02) * bA, 0.04 * bA));
    d = min(d, sdCap(p, vec2(0.55, -0.15), o + vec2(0.36, 0.02) * bA, 0.04 * bA));
  }
  // Guitarra: a su lado, unida por un brazo de líquido que rasguea.
  float tA = uProp.z;
  if (tA > 0.01) {
    vec2 o = vec2(1.08, -0.18);
    vec2 q = rot2(p - o, 0.55 + 0.06 * sin(uProp2.y)) / max(0.05, tA * 1.3);
    float gb = min(length(q - vec2(0.0, -0.12)) - 0.24, length(q - vec2(0.0, 0.16)) - 0.18);
    gb = smin2(gb, sdCap(q, vec2(0.0, 0.2), vec2(0.0, 0.85), 0.045), 0.04);
    gb = min(gb, sdRBox(q - vec2(0.0, 0.92), vec2(0.07, 0.09), 0.03));
    // brazo grueso que sale de su cuerpo (unión suave): la guitarra es una parte más de él
    float arm = sdCap(p, vec2(0.45, -0.05), o + rot2(vec2(0.0, -0.05), -0.55) * tA + vec2(-0.08, 0.06 * sin(uProp2.y * 2.0)) * tA, 0.1 * tA);
    gGuit = smin2(gb * tA * 1.3, arm, 0.08);
    d = min(d, gGuit);
  }
  // Notas: gotitas con forma de corchea que suben y se evaporan.
  if (uProp.w > 0.01) {
    for (int i = 0; i < 4; i++) {
      vec4 N = uNote[i];
      if (N.w <= 0.01) continue;
      vec2 q = (p - N.xy) / N.z;
      float nd = length((q - vec2(-0.1, -0.45)) * vec2(1.0, 1.35)) - 0.22;
      nd = min(nd, sdCap(q, vec2(0.1, -0.42), vec2(0.1, 0.5), 0.05));
      nd = min(nd, sdCap(q, vec2(0.1, 0.5), vec2(0.38, 0.12), 0.05));
      d = min(d, nd * N.z + (1.0 - N.w) * 0.06);
    }
  }
  return d;
}
#endif
// Normal sin pliegues: esfera en el cuerpo, tubo en el hilo y esfera en la bolita, mezcladas según quién domina.
vec3 sphereN(vec2 v, float r) { vec2 q = v / max(r, 1e-4); float l2 = min(dot(q, q), 1.0); return vec3(q, sqrt(1.0 - l2)); }
vec3 slimeN0(vec2 p);
vec3 slimeN(vec2 p) {
  vec3 n0 = slimeN0(p);
  if (uDropN == 0) return n0;
  float best = 1e3; vec3 nd = vec3(0.0, 0.0, 1.0);
  for (int i = 0; i < 12; i++) {
    if (i >= uDropN) break;
    vec4 D = uDrop[i];
    if (D.w <= 0.001) continue;
    float fd = length(p - D.xy) - D.z;
    if (fd < best) { best = fd; nd = sphereN(p - D.xy, D.z); }
  }
  float fb = bodyF(p);
  float w = clamp(0.5 + 0.5 * (fb - best) / 0.12, 0.0, 1.0);
  return normalize(mix(n0, nd, w));
}
vec3 slimeN0(vec2 p) {
  float fb = bodyF(p);
  vec3 nb = sphereN(p, length(p) - fb);
  float amt = uAnchor.z;
  if (amt <= 0.002) return nb;
  vec2 A = uAnchor.xy;
  float L = length(A);
  float rA = 0.26 * amt;
  float h = clamp(dot(p, A) / max(1e-4, dot(A, A)), 0.0, 1.0);
  float thin = 1.0 / (1.0 + 0.9 * max(0.0, L - 1.0));
  float rad = mix(0.55, rA * 0.9, h) * mix(1.0, 0.45 + 0.55 * thin, sin(h * 3.14159)) * amt;
  vec2 v = p - A * h;
  float fs = length(v) - rad;
  float fa = length(p - A) - rA;
  vec3 nt = sphereN(v, rad);
  vec3 na = sphereN(p - A, rA);
  // pesos suaves (como la unión suave)
  float wsa = clamp(0.5 + 0.5 * (fs - fa) / 0.12, 0.0, 1.0);
  vec3 nsa = normalize(mix(nt, na, wsa));
  float fsa = min(fs, fa);
  float wb = clamp(0.5 + 0.5 * (fsa - fb) / (0.32 * amt + 0.02), 0.0, 1.0);
  return normalize(mix(nsa, nb, wb));
}
float smin(float a, float b, float k) { float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0); return mix(b, a, h) - k * h * (1.0 - h); }
// Un ojo: píldora alta, con párpado de arriba inclinado y la mejilla de abajo que lo vuelve ^ al sonreír.
// side = -1 izquierdo, +1 derecho.
float eye(vec2 p, float side, float hw, float hh) {
  float d = sdPill(p, vec2(hw, hh));
  // Párpado: plano inclinado (enfado: baja hacia la nariz; pena: baja hacia fuera).
  float ang = -uEyeB.y * 0.55 * side;
  vec2 n = vec2(sin(ang), cos(ang));
  float lidY = hh * (1.0 - 1.7 * uEyeB.z);
  d = max(d, dot(p, n) - lidY);
  // Sonrisa de ojos: la píldora se transforma en un arco ^ (mezcla de distancias = morph suave).
  float hp = uEyeB.x;
  if (hp > 0.001) {
    vec2 a = p - vec2(0.0, -hh * 0.35);
    a.x = abs(a.x);
    float ap = 1.05;
    vec2 sc = vec2(sin(ap), cos(ap));
    float ra = hw * 1.25 + hh * 0.12;
    float rb = hw * 0.62;
    float dArc = ((sc.y * a.x > sc.x * a.y) ? length(a - sc * ra) : abs(length(a) - ra)) - rb;
    d = mix(d, dArc, hp);
  }
  return d;
}
vec3 tinted(vec3 c) { return mix(c, uTint.rgb * (0.55 + 0.45 * dot(c, vec3(0.333))), uTint.a); }

void main() {
  // La barra de tareas es un bloque sólido: nada de Dyli (cuerpo, brillo, salpicaduras, saltos) se pinta por debajo.
  float fyTop = uSize.y - gl_FragCoord.y;
  if (uFloorY >= 0.0 && fyTop > uFloorY + 0.5) { outColor = vec4(0.0); return; }
  vec2 p = (gl_FragCoord.xy - uCenter) / uR;
  p /= uScale;
  // Gota: al moverse por el escritorio se estira hacia atrás (cola) y se aplana por delante.
  vec2 vel = uVel;
  float vl = length(vel);
  if (vl > 1e-3) {
    vec2 vd = vel / vl;
    float along = dot(p, vd);
    float st = clamp(vl * 0.18, 0.0, 0.28);
    // detrás (along<0) se alarga, delante se comprime un poco
    float k = along < 0.0 ? 1.0 / (1.0 + st) : 1.0 + st * 0.35;
    p += vd * along * (k - 1.0);
  }
  // Superficie líquida (bodyF: ondas que recorren el borde, púas con enfado, gota que cuelga con pena) + slime.
  float Fb = slimeF(p);
#ifdef PROPS
  bool hasProps = uProp.x + uProp.y + uProp.z + uProp.w > 0.01;
  float dP = hasProps ? propsF(p) : 1e3;
#else
  bool hasProps = false;
  float dP = 1e3;
#endif
  // los objetos brotan de él: unión suave (donde tocan el cuerpo no hay costura)
  float F = hasProps ? smin2(Fb, dP, 0.12) : Fb;
  float d = 1.0 + F;
  if (d > 1.42) { outColor = vec4(0.0); return; }
  // el halo y los anillos de fuera, solo alrededor del cuerpo
  float dH = 1.0 + gBodyF;
  vec3 nS = slimeN(p);
  float t = uTime;
  float glow = uFx.x, dim = uFx.y, halo = uFx.z;
  float px = 1.0 / uR;
  float ang = atan(p.y, p.x);
  vec3 iri = tinted(mix(uRimA, uRimB, 0.5 + 0.5 * sin(ang + t * 0.5)));
  float bright = 1.0 - 0.55 * dim;

  // ---- Fuera: halo, arco de «pensando» y onda al tocar ----
  float h = exp(-pow((dH - 1.0) / (0.2 + 0.2 * glow), 2.0)) * (0.22 + 0.6 * glow) * halo * bright;
  h *= smoothstep(1.38, 1.12, dH);
  // Nunca tocar el borde del lienzo (al saltar, el halo se cortaba en recto).
  vec2 eg = min(gl_FragCoord.xy, uSize - gl_FragCoord.xy) / min(uSize.x, uSize.y);
  float edgeFade = smoothstep(0.0, 0.1, min(eg.x, eg.y));
  h *= edgeFade;
  float head = t * 3.4;
  float behind = mod(head - ang, 6.2831853);
  float arc = uThink * exp(-behind * 1.4) * exp(-pow((dH - 1.13) / max(0.028, 1.4 * px), 2.0));
  float rip = 0.0;
  if (uRipJit.x >= 0.0) {
    float rr = 1.0 + 0.32 * uRipJit.x;
    rip = (1.0 - uRipJit.x) * exp(-pow((dH - rr) / max(0.03, 1.4 * px), 2.0)) * 0.9;
  }
  vec3 haloC = tinted(mix(uOil[1], uOil[2], 0.5 + 0.5 * sin(ang + t * 0.4)));
  float outA = clamp(h + arc + rip * edgeFade, 0.0, 1.0);
  vec3 outC = haloC * h + (tinted(uLine) * arc + iri * rip) * edgeFade;

  // ---- Dentro: el cristal ----
  float inside = smoothstep(1.0, 1.0 - 1.6 * px, d);
  if (inside > 0.0) {
    vec3 n = nS;
    vec3 L = normalize(vec3(-0.55, 0.65, 0.6));
    float wrap = (dot(n, L) + 0.6) / 1.6;
    // ---- Interior (18-nov: el usuario prefirió el cristal grafito al óleo claro: «vuelve a como estaba, con un toque
    // pastel»). Cristal oscuro con corrientes de luz, capa densa y purpurina de globo de nieve; el toque pastel: las
    // corrientes y la purpurina toman los tonos uOil (melocotón, cielo, menta) además de lila/menta, y el cristal
    // lleva un velo lavanda muy suave.
    vec3 c = mix(uBody, tinted(uBody), 0.5) * (0.55 + 0.9 * wrap);
    c = mix(c, uOil[0] * 0.32, 0.22);
    // 19-nov: «ese color negro no me gustaba»: cristal ahumado gris lavanda en vez de casi negro
    c = mix(c, vec3(0.44, 0.43, 0.5) * (0.6 + 0.6 * wrap), 0.3);
    float core = exp(-dot(p, p) / 0.42);
    c += iri * core * (0.07 + 0.18 * uWave.x + 0.3 * glow) * bright;
    if (uInk > 0.5) {
      // ---- Tinta pastel en agua (simulación de fluidos, inkSim.ts) ----
      vec2 iuv = p / (2.0 * ${INK_EXT.toFixed(3)}) + 0.5;
      vec3 ink = texture(uDye, iuv).rgb;
      float m = max(ink.r, max(ink.g, ink.b));
      float a = clamp(m * 1.15, 0.0, 0.92) * smoothstep(1.0, 0.82, d);
      vec3 icol = ink / max(1e-3, m);
      // donde se mezclan colores la tinta se agrisaba: se le devuelve la saturación (pastel, no barro)
      float gy = dot(icol, vec3(0.333));
      icol = tinted(clamp(mix(vec3(gy), icol, 1.6), 0.0, 1.0));
      // la tinta espesa se ve más clara y opaca; los hilos finos, translúcidos (como humo de tinta en agua)
      c = mix(c, icol * (0.72 + 0.35 * wrap) * bright, a * 0.88);
      c += icol * a * a * 0.22 * bright;
    } else if (uFlow.x > 0.001) {
      float ft = uFlow.w;
      vec2 fp = p * 1.35;
      float sw = uFlow.z * (1.2 - 0.8 * d) * ft * 0.9 + uLiq.x * (1.25 - 0.7 * d);
      fp -= uLiq.yz * 1.6;
      fp = mat2(cos(sw), -sin(sw), sin(sw), cos(sw)) * fp;
      fp -= normalize(p + 1e-4) * uFlow2.x * 0.6 * (1.0 - d);
      fp.y += uFlow2.y * ft * 0.5;
      vec2 w1 = vec2(fbm(fp + vec2(0.0, ft * 0.6)), fbm(fp + vec2(5.2, -ft * 0.5)));
      vec2 w2 = vec2(fbm(fp + 2.2 * w1 + vec2(1.7, 9.2) + ft * (0.3 + uFlow.y)), fbm(fp + 2.2 * w1 + vec2(8.3, 2.8) - ft * 0.25));
      float f = fbm(fp + (1.6 + 2.2 * uFlow.y + 1.4 * uLiq.w) * w2);
      float band = smoothstep(0.36, 0.72, f) * (0.6 + 0.4 * sin(f * 12.0 + ft * 2.0));
      float vein = exp(-pow((fract(f * 4.0 + ft * 0.15) - 0.5) / 0.07, 2.0)) * smoothstep(0.3, 0.6, f);
      vec3 fc = mix(tinted(uFC1), tinted(uFC2), clamp(w2.x * 1.6 - 0.3, 0.0, 1.0));
      // toque pastel: vetas melocotón y cielo entre el lila y la menta
      fc = mix(fc, tinted(uOil[1]), smoothstep(0.5, 0.78, w1.y) * 0.55);
      fc = mix(fc, tinted(uOil[2]), smoothstep(0.55, 0.8, w1.x) * 0.4);
      fc = mix(fc, fc * fc * 1.3, 0.55); // más color (sobre el cristal oscuro el pastel se veía gris)
      float depth = smoothstep(1.0, 0.2, d) * (0.75 + 0.25 * smoothstep(0.6, -0.8, p.y + uLiq.y * 1.5));
      // (un poco menos de luz que antes: tapaba los ojos)
      c += fc * band * depth * uFlow.x * 0.95 * bright;
      c += fc * vein * depth * uFlow.x * 0.45 * bright;
      c += fc * f * f * depth * uFlow.x * 0.28 * bright;
    }
    {
      float ct = uTime * 0.35 + uFlow.w * 0.2;
      vec2 cq = p * 2.6 + vec2(ct * 0.4, -ct * 0.25);
      float r1 = abs(fbm(cq + fbm(cq * 0.7 + ct) * 1.3) - 0.5);
      float caust = smoothstep(0.18, 0.0, r1) * smoothstep(1.0, 0.3, d);
      c += mix(iri, vec3(1.0), 0.2) * caust * caust * 0.12 * bright;
      float base = exp(-pow((d - 0.82) / 0.12, 2.0)) * smoothstep(0.1, -0.9, p.y) * smoothstep(-0.9, 0.2, p.x);
      c += mix(iri, tinted(uOil[1]), 0.4) * base * 0.4 * bright;
    }
    // Líquido más denso abajo: un degradado (sin raya) que se inclina con el chapoteo y se riza.
    if (uInk < 0.5) {
      float tilt = clamp(uLiq.y * 2.6, -0.9, 0.9);
      float lvl = -0.28 + 0.12 * uFlow2.y - 0.1 * uFlow2.x - uLiq.z * 0.8;
      float wv = (0.025 + 0.06 * uLiq.w + 0.05 * uAud.x) * sin(p.x * 7.0 + uFlow.w * 2.4 + uLiq.x) + 0.02 * sin(p.x * 13.0 - uTime * 2.1);
      float surf = p.y - (lvl + tilt * p.x + wv);
      float under = smoothstep(0.12, -0.35, surf) * smoothstep(1.0, 0.75, d);
      vec3 deep = mix(tinted(uFC1), tinted(uOil[2]), 0.5 + 0.5 * sin(p.x * 2.0 + uLiq.x));
      c = mix(c, c * 0.78 + deep * 0.22 * bright, under * 0.5);
    }
    // Purpurina pastel del globo de nieve; más tenue delante de los ojos (que nunca los tape).
    if (uInk < 0.5) {
      vec3 glit = vec3(0.0);
      for (int i = 0; i < 36; i++) {
        vec4 A = uPartA[i];
        vec4 B = uPartB[i];
        vec2 ba = A.zw;
        vec2 pa = p - A.xy;
        float hh = clamp(dot(pa, ba) / max(1e-6, dot(ba, ba)), 0.0, 1.0);
        float dq = length(pa - ba * hh);
        float sz = B.x;
        if (sz <= 0.0 || dq > sz * 6.0) continue;
        float core2 = exp(-pow(dq / sz, 2.0));
        float halo3 = exp(-dq / (sz * 2.6)) * 0.4;
        float stretch = 1.0 / (1.0 + length(ba) / (sz * 2.0));
        float k3 = fract(float(i) * 0.618) * 3.0;
        vec3 col = k3 < 1.0 ? uOil[1] : k3 < 2.0 ? uOil[2] : uOil[3];
        col = mix(col, vec3(1.0), 0.25 + 0.5 * B.w);
        glit += tinted(col) * (core2 * (0.6 + 1.1 * B.w) + halo3) * B.y * mix(1.0, stretch, 0.6);
      }
      float eyeZone = exp(-(p.x * p.x / 0.16 + p.y * p.y / 0.1));
      c += glit * smoothstep(1.0, 0.86, d) * bright * (1.0 - 0.6 * eyeZone);
    }
    // Gotas del menú: más luz con el ratón encima y anillo perla si está activa.
    if (uDropN > 0) {
      for (int i = 0; i < 12; i++) {
        if (i >= uDropN) break;
        vec4 D = uDrop[i];
        float dd = length(p - D.xy);
        if (D.w > 0.001 && dd < D.z * 1.05) {
          float stt = uDropS[i].y;
          float hov = mod(stt, 2.0) >= 1.0 ? 1.0 : 0.0;
          float act = stt >= 2.0 ? 1.0 : 0.0;
          c += iri * (0.18 + 0.35 * hov) * exp(-pow(dd / (D.z * 0.6), 2.0));
          c += mix(iri, vec3(1.0), 0.4) * act * exp(-pow((dd - D.z * 0.82) / (D.z * 0.09), 2.0)) * 0.9;
        }
      }
    }
    // Filo perla iridiscente.
    float fr = pow(1.0 - n.z, 2.4);
    c = mix(c, iri * 1.05, clamp(fr * 0.9, 0.0, 1.0));

    // ---- Ojos: dos píldoras largas; al hablar se aplastan y una onda nace entre ellos y los une ----
    vec2 q = p;
    float tl = uEyeC.y + uShift.y;
    float cs = cos(tl), sn = sin(tl);
    q = vec2(cs * q.x + sn * q.y, -sn * q.x + cs * q.y);
    q -= vec2(uEyeA.x * 0.2, uEyeA.y * 0.16 + uShift.x * 0.12);
    q.x += uRipJit.y * 0.012 * sin(t * 53.0);
    float talk = clamp(uEyeB.w, 0.0, 1.0);
    float sz = uEyeA.w;
    float gap = 0.205 * mix(sz, 1.0, 0.5);
    float open = clamp(uEyeA.z, 0.0, 1.0);
    float hw = 0.072 * sz;
    float hh0 = 0.205 * sz;
    // La onda de la voz (fase llevada desde fuera: time*speed).
    float wx = q.x;
    float amp = uWave.x * 0.32;
    float ph = t * uWave.y;
    float envw = max(0.0, 1.0 - pow(wx / 0.78, 2.0));
    float wy = amp * envw * (sin(wx * 9.0 + ph) * 0.65 + sin(wx * 15.0 - ph * 1.37) * 0.35);
    float dEyes = 1e3;
    float heart = clamp(uEyeD.z, 0.0, 1.0);
    for (int k = 0; k < 2; k++) {
      float side = k == 0 ? -1.0 : 1.0;
      float sq = 1.0 - max(0.0, side * uEyeC.x) * 0.75;      // guiño de un lado
      float shut = 1.0 - open * sq;
      float hh = max(0.024, hh0 * open * sq);
      hh = mix(hh, 0.034, talk);
      float ex = side * gap;
      float ey = mix(0.0, amp * max(0.0, 1.0 - pow(ex / 0.78, 2.0)) * (sin(ex * 9.0 + ph) * 0.65 + sin(ex * 15.0 - ph * 1.37) * 0.35), talk);
      float w = mix(hw * (1.0 + 0.45 * shut * shut), 0.05, talk);
      vec2 lp = q - vec2(ex, ey);
      float de = eye(lp, side, w, hh);
      // Corazón (cariño).
      if (heart > 0.001) {
        float hs = 0.2 * mix(1.0, sz, 0.5);
        float dh = sdHeart(lp / hs + vec2(0.0, 0.5)) * hs;
        de = mix(de, dh, heart);
      }
      dEyes = min(dEyes, de);
    }
    // Lágrima: una gota que cae bajo el ojo izquierdo.
    if (uEyeD.w >= 0.0) {
      float tt = uEyeD.w;
      vec2 tp = q - vec2(-gap - 0.02, -hh0 * 0.9 - 0.04 - tt * 0.32);
      float r0 = 0.046 * (1.0 - 0.35 * tt);
      float dt0 = length(tp * vec2(1.0, 0.82)) - r0;
      dEyes = min(dEyes, dt0 + smoothstep(0.7, 1.0, tt) * 0.05);
    }
    // La onda crece desde los ojos hacia fuera y entre ellos.
    float ext = mix(gap * 0.6, 0.8, talk);
    float slope = amp * 9.0;
    float dWave = abs(q.y - wy) / sqrt(1.0 + slope * slope * 0.35) - mix(0.004, 0.019, talk);
    dWave = max(dWave, abs(wx) - ext);
    float dd = talk > 0.01 ? smin(dEyes, dWave + (1.0 - talk) * 0.08, 0.05) : dEyes;
    float fill = smoothstep(1.4 * px, -1.4 * px, dd);
    float halo2 = exp(-max(dd, 0.0) * 16.0) * 0.38 + exp(-max(dd, 0.0) * 5.0) * 0.1;
    vec3 eyeC = tinted(uLine);
    vec3 lc = eyeC * fill * 1.08 + iri * halo2 * (0.7 + 0.6 * glow);
    // Escuchar: un anillo fino que late con el nivel alrededor de los ojos.
    float ring = uBarsAmt * exp(-pow((length(p) - 0.62 - 0.08 * uBars[3]) / max(0.012, 1.2 * px), 2.0)) * (0.35 + 0.65 * uBars[3]);
    lc += iri * ring;
    // Los ojos tapan lo que hay detrás (corrientes, purpurina): siempre se leen.
    c = mix(c, c * 0.3, fill * 0.85);
    c += lc * smoothstep(0.0, 0.35, n.z) * bright;

    // Objetos de líquido perla (gafas, libro, guitarra, notas) y el puente líquido que los une al cuerpo.
#ifdef PROPS
    if (hasProps) {
      float wP = max(smoothstep(1.4 * px, -1.4 * px, dP), Fb > 0.0 ? 1.0 : 0.0);
      if (wP > 0.0) {
        // relieve de tubo de líquido: normal a partir del campo
        // (derivadas de pantalla: evaluar la forma 4 veces más hacía que el sombreador tardara segundos en compilar)
        vec2 gP = vec2(dFdx(dP), dFdy(dP));
        float th = clamp(-min(dP, F) / 0.045, 0.0, 1.0);
        vec3 nP = normalize(vec3(-normalize(gP + 1e-6) * (1.0 - th), 0.35 + th));
        vec3 base = mix(iri, vec3(1.0), 0.38);
        // páginas del libro: líneas de texto como ondas finas en el líquido
        if (uProp.y > 0.5 && p.y < -0.25 && p.y > -0.62 && abs(p.x) < 0.42)
          base *= 1.0 - 0.18 * smoothstep(0.35, 0.0, abs(fract(p.y * 18.0) - 0.5)) * step(0.05, abs(p.x));
        vec3 Lp = normalize(vec3(-0.55, 0.65, 0.6));
        float difP = 0.55 + 0.5 * max(0.0, dot(nP, Lp));
        float specP = pow(max(0.0, dot(nP, normalize(Lp + vec3(0.0, 0.0, 1.0)))), 40.0) * 0.8;
        vec3 pc = base * difP + vec3(specP) + iri * pow(1.0 - nP.z, 2.0) * 0.4;
        // la guitarra (y su brazo) son del MISMO cristal oscuro que Dyli, con su filo iridiscente y sus brillos
        if (gGuit <= dP + 0.002) {
          float wrapP = (dot(nP, Lp) + 0.6) / 1.6;
          vec3 gc = mix(uBody, tinted(uBody), 0.5) * (0.55 + 0.9 * wrapP);
          gc += iri * pow(1.0 - nP.z, 2.4) * 0.95 + vec3(specP) * 0.9;
          // boca y cuerdas, como luz dentro del cristal
          vec2 gq = rot2(p - vec2(1.08, -0.18), 0.55 + 0.06 * sin(uProp2.y)) / max(0.05, uProp.z * 1.3);
          float hole = abs(length(gq - vec2(0.0, 0.16)) - 0.07);
          gc += iri * smoothstep(0.02, 0.0, hole) * 0.8;
          float strings = smoothstep(0.012, 0.0, abs(fract(gq.x * 22.0 + 0.5) - 0.5) / 22.0) * step(abs(gq.x), 0.035) * step(-0.05, gq.y) * step(gq.y, 0.85);
          gc += vec3(1.0) * strings * 0.45;
          pc = gc;
        }
        c = mix(c, pc * bright, wP);
      }
    }
#endif
    // Barniz: un reflejo nítido arriba a la izquierda y otro ancho y suave.
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 Hh = normalize(L + V);
    // Reflejo de ventana (alargado, suave): un punto redondo nítido parecía un ojo.
    float spec = pow(max(0.0, dot(n, Hh)), 26.0) * 0.22;
    vec2 wq = (p - vec2(-0.3, 0.5)) * mat2(0.86, 0.5, -0.5, 0.86);
    float win = smoothstep(0.32, 0.0, length(wq * vec2(0.9, 3.2))) * 0.22;
    c += vec3(1.0) * (spec + win);
    // Sombra suave abajo (volumen).
    c *= 1.0 - 0.25 * smoothstep(0.0, -1.0, p.y) * (1.0 - fr);
    c *= bright;
    outC = mix(outC, c, inside);
    outA = mix(outA, 1.0, inside);
  }
  float floorCut = uFloorY >= 0.0 ? clamp(uFloorY + 0.5 - fyTop, 0.0, 1.0) : 1.0;
  outColor = vec4(outC, outA) * floorCut;
}`;

export interface OrbGL {
  /** ¿Ya compiló? (sin bloquear). Mientras no, render() no pinta nada. */
  ready(): boolean;
  /** La tinta (si se pidió y la tarjeta lo permite): para añadir gotas y empujones. */
  ink: InkSim | null;
  render(p: OrbParams): void;
  dispose(): void;
}

/** `blocking`: esperar a la compilación en el primer render (los retratos se pintan una sola vez, al instante). */
export function createOrbGL(canvas: HTMLCanvasElement, blocking = false, opts: { ink?: boolean } = {}): OrbGL | null {
  let gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: false });
  if (!gl) return null;
  // Compilación en paralelo (18-nov, fluidez): preguntar por el resultado justo después de compilar obliga a la
  // tarjeta a terminar en ese instante, y en la AMD eso congelaba la pantalla entera ~80 ms al abrir la app. Con
  // KHR_parallel_shader_compile se compila aparte y se pinta cuando esté listo (unos fotogramas después).
  const par = gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
  const sh = (type: number, src: string) => {
    const sh0 = gl!.createShader(type)!;
    gl!.shaderSource(sh0, src);
    gl!.compileShader(sh0);
    return sh0;
  };
  const vs = sh(gl.VERTEX_SHADER, VS);
  // Dos versiones del sombreador (18-nov): sin objetos (la de siempre, la que se ve al abrir) y con los objetos de su
  // líquido (gafas, libro, guitarra, notas), que es más cara de compilar (+1 s en frío) y se prepara en segundo plano
  // un rato después; solo se usa mientras los lleva.
  type Prog = { prog: WebGLProgram; fs: WebGLShader; state: 'pending' | 'ok' | 'failed'; u: ReturnType<typeof uniformsOf> | null };
  const build = (props: boolean): Prog => {
    const fs = sh(gl!.FRAGMENT_SHADER, props ? FS.replace('precision highp float;', 'precision highp float;\n#define PROPS 1') : FS);
    const prog = gl!.createProgram()!;
    gl!.attachShader(prog, vs);
    gl!.attachShader(prog, fs);
    gl!.bindAttribLocation(prog, 0, 'aPos');
    gl!.linkProgram(prog);
    return { prog, fs, state: 'pending', u: null };
  };
  const isReady = (pr: Prog, block: boolean): boolean => {
    if (pr.state !== 'pending') return pr.state === 'ok';
    if (par && !block && !gl!.getProgramParameter(pr.prog, par.COMPLETION_STATUS_KHR)) return false;
    if (!gl!.getProgramParameter(pr.prog, gl!.LINK_STATUS)) {
      console.warn('Dyli orbe:', gl!.getShaderInfoLog(pr.fs), gl!.getProgramInfoLog(pr.prog));
      pr.state = 'failed';
      return false;
    }
    pr.state = 'ok';
    return true;
  };
  const base = build(false);
  let withProps: Prog | null = null;
  const ready = () => isReady(base, blocking);
  if (opts.ink) window.setTimeout(() => { if (gl) withProps = build(true); }, 9000);
  const sim = opts.ink ? new InkSim(gl) : null;
  const ink = sim && sim.ok ? sim : null;
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  function uniformsOf(prog: WebGLProgram) {
  const U = (n: string) => gl!.getUniformLocation(prog, n);
  return {
    center: U('uCenter'), size: U('uSize'), R: U('uR'), time: U('uTime'), scale: U('uScale'), wave: U('uWave'), shift: U('uShift'),
    barsAmt: U('uBarsAmt'), bars: U('uBars'), think: U('uThink'), tint: U('uTint'), fx: U('uFx'), ripJit: U('uRipJit'),
    body: U('uBody'), rimA: U('uRimA'), rimB: U('uRimB'), line: U('uLine'), eyeA: U('uEyeA'), eyeB: U('uEyeB'), eyeC: U('uEyeC'), eyeD: U('uEyeD'), flow: U('uFlow'), flow2: U('uFlow2'), fc1: U('uFC1'), fc2: U('uFC2'), wob: U('uWob'), vel: U('uVel'), anchor: U('uAnchor'), ring: U('uRing'), drop: U('uDrop'), dropS: U('uDropS'), dropV: U('uDropV'), prop: U('uProp'), prop2: U('uProp2'), note: U('uNote'), dropN: U('uDropN'), partA: U('uPartA'), partB: U('uPartB'), liq: U('uLiq'), aud: U('uAud'), wing: U('uWing'), oil: U('uOil'), dye: U('uDye'), inkOn: U('uInk'), trail: U('uTrail'), trailN: U('uTrailN'), floorY: U('uFloorY'),
  };
  }
  const bars = new Float32Array(7);
  return {
    ready: () => ready() && (!ink || ink.ready(par)),
    ink,
    render(p) {
      const g = gl;
      if (!g || !ready()) return;
      // La tinta da un paso (si está lista).
      let inkOn = 0;
      if (ink && p.ink && ink.ok && ink.ready(par)) {
        ink.step(p.ink.dt, p.ink);
        inkOn = 1;
      }
      // con objetos (si ya compiló esa versión) o la de siempre
      const cur = p.props && withProps && isReady(withProps, false) ? withProps : base;
      g.useProgram(cur.prog);
      if (!cur.u) cur.u = uniformsOf(cur.prog);
      const u = cur.u;
      g.bindFramebuffer(g.FRAMEBUFFER, null);
      g.uniform1f(u.inkOn, inkOn);
      if (inkOn && ink!.dyeTexture) {
        g.activeTexture(g.TEXTURE0);
        g.bindTexture(g.TEXTURE_2D, ink!.dyeTexture);
        g.uniform1i(u.dye, 0);
      }
      g.uniform1f(u.floorY, p.floorY ?? -1);
      g.uniform2f(u.wing, p.wings?.amt ?? 0, p.wings?.flap ?? 0);
      const pr = p.props;
      g.uniform4f(u.prop, pr?.glasses ?? 0, pr?.book ?? 0, pr?.guitar ?? 0, pr && pr.notes.length ? 1 : 0);
      const eo = p.eyes ?? EYES_REST;
      g.uniform4f(u.prop2, pr?.flip ?? 0, pr?.strum ?? 0, eo.lx * 0.2, eo.ly * 0.16);
      noteBuf.fill(0);
      if (pr) pr.notes.slice(0, 4).forEach((n, k) => noteBuf.set([n.x, n.y, n.s, n.a], k * 4));
      g.uniform4fv(u.note, noteBuf);
      g.uniform1i(u.trailN, p.trail ? Math.min(16, p.trailN ?? 0) : 0);
      if (p.trail && p.trailN) g.uniform3fv(u.trail, p.trail);
      const sy = p.sizeY ?? p.size;
      g.viewport(0, 0, p.size, sy);
      g.uniform2f(u.center, p.cx, sy - p.cy);
      g.uniform2f(u.size, p.size, sy);
      g.uniform1f(u.R, p.R);
      g.uniform1f(u.time, p.time);
      g.uniform2f(u.scale, p.sx, p.sy);
      g.uniform2f(u.wave, p.wave, p.waveSpeed);
      g.uniform2f(u.shift, p.shift, p.tiltLine);
      g.uniform1f(u.barsAmt, p.barsAmt);
      for (let i = 0; i < 7; i++) bars[i] = p.bars[i] ?? 0;
      g.uniform1fv(u.bars, bars);
      g.uniform1f(u.think, p.think);
      g.uniform4f(u.tint, p.tint[0], p.tint[1], p.tint[2], p.tintAmt);
      g.uniform3f(u.fx, p.glow, p.dim, p.halo);
      g.uniform2f(u.ripJit, p.ripple, p.jitter);
      g.uniform3f(u.body, ...p.palette.body);
      g.uniform3f(u.rimA, ...p.palette.rimA);
      g.uniform3f(u.rimB, ...p.palette.rimB);
      g.uniform3f(u.line, ...p.palette.line);
      const oil = p.palette.oil ?? OIL_DEFAULT;
      for (let i = 0; i < 5; i++) oilBuf.set(oil[i]!, i * 3);
      g.uniform3fv(u.oil, oilBuf);
      const e = p.eyes ?? EYES_REST;
      g.uniform4f(u.eyeA, e.lx, e.ly, e.open, e.size);
      g.uniform4f(u.eyeB, e.happy, e.lid, e.lidAmt, e.talk);
      g.uniform2f(u.eyeC, e.squint, e.tilt);
      g.uniform4f(u.eyeD, e.spin ?? 0, e.spinPhase ?? 0, e.heart ?? 0, e.tear ?? -1);
      const f = p.fluid ?? FLUID_REST;
      g.uniform4f(u.flow, f.amount, f.turb, f.swirl, f.phase || p.time * f.speed);
      g.uniform2f(u.flow2, f.push, f.sag);
      g.uniform3f(u.fc1, ...f.c1);
      g.uniform3f(u.fc2, ...f.c2);
      g.uniform4f(u.wob, f.wob, f.spiky, f.wobPhase || p.time * f.wobSpeed * 2.0, 0);
      g.uniform2f(u.vel, f.vx, f.vy);
      const an = p.anchor;
      g.uniform3f(u.anchor, an?.x ?? 0, an?.y ?? 0, an?.amt ?? 0);
      g.uniform1fv(u.ring, p.ring ?? ONES32);
      const ds = p.drops ?? [];
      const n = Math.min(12, ds.length);
      for (let i = 0; i < n; i++) {
        const q = ds[i]!;
        dropBuf.set([q.x, q.y, q.r, q.e], i * 4);
        dropSBuf.set([q.strand, q.state], i * 2);
        dropVBuf.set([q.vx ?? 0, q.vy ?? 0, q.flat ?? 0, q.wob ?? 0], i * 4);
      }
      g.uniform1i(u.dropN, n);
      if (n) {
        g.uniform4fv(u.drop, dropBuf);
        g.uniform2fv(u.dropS, dropSBuf);
        g.uniform4fv(u.dropV, dropVBuf);
      }
      const lq = p.liquid;
      if (lq) {
        g.uniform4fv(u.partA, lq.a);
        g.uniform4fv(u.partB, lq.b);
        g.uniform4f(u.liq, lq.theta, lq.sx, lq.sy, lq.turb);
      } else {
        g.uniform4fv(u.partB, NO_PARTS);
        g.uniform4f(u.liq, 0, 0, 0, 0);
      }
      const au = p.audio;
      g.uniform4f(u.aud, au?.bass ?? 0, au?.high ?? 0, au?.modes ?? 5, au?.phase ?? 0);
      g.clearColor(0, 0, 0, 0);
      g.clear(g.COLOR_BUFFER_BIT);
      g.drawArrays(g.TRIANGLES, 0, 3);
    },
    dispose() {
      // Liberar el contexto un poco después de quitar el lienzo (si no, puede verse un fotograma en blanco).
      const g = gl;
      gl = null;
      window.setTimeout(() => g?.getExtension('WEBGL_lose_context')?.loseContext(), 1000);
    },
  };
}

/** Parámetros en reposo (para retratos y el primer fotograma). */
export function restingOrb(size: number, palette: OrbPalette): OrbParams {
  return {
    size, cx: size / 2, cy: size / 2, R: size * 0.36, time: 0, sx: 1, sy: 1, wave: 0.14, waveSpeed: 1.2, shift: 0, tiltLine: 0,
    barsAmt: 0, bars: [0, 0, 0, 0, 0, 0, 0], think: 0, tint: [1, 1, 1], tintAmt: 0, glow: 0, dim: 0, halo: 1, ripple: -1, jitter: 0, palette, eyes: { ...EYES_REST },
  };
}
