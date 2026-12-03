/**
 * Dyli en 3D (WebGL 2, en la tarjeta gráfica): aspecto de juguete de vinilo «tipo Pixar».
 *
 * Técnica: «ray marching» de funciones de distancia (SDF) en un sombreador de fragmentos. La escena es el cuerpo
 * (esfera blandita, se aplasta conservando el volumen), el pico (dos elipsoides, el de abajo baja al piar) y la
 * cresta (un tubo que sigue una curva de Bézier y se afina: la bandera de una corchea). Los ojos, las cejas y el
 * rubor son «calcomanías» sobre la superficie en coordenadas esféricas de la cara: así se curvan con la esfera al
 * girar la cabeza. Luz de estudio: principal cálida arriba a la izquierda (con sombra suave), relleno frío, cielo
 * ambiental con oclusión, luz que atraviesa el material (subsurface), filo de luz y barniz (dos brillos).
 * Detrás, el aura iridiscente y la sombra en el suelo, en el mismo sombreador.
 */
export interface MascotGLParams {
  /** Tamaño del lienzo (px de dispositivo), centro del cuerpo (px, origen arriba a la izquierda) y radio (px). */
  size: number;
  cx: number;
  cy: number;
  R: number;
  time: number;
  sx: number;
  sy: number;
  /** Giro de la cara (rad, + derecha) y cabeceo (rad, + abajo). */
  turn: number;
  tilt: number;
  /** Estilo de cada ojo (0 cápsula, 1 sonrisa, 2 redondo, 3 línea, 4 «x», 5 estrella), escala vertical (transición) y tamaño. */
  eyeStyle: [number, number];
  eyeVS: [number, number];
  eyeBig: [number, number];
  eyeH: number;
  blink: number;
  sad: number;
  happy: number;
  /** Inclinación de todo el cuerpo (rad), apoyado en su base. */
  roll: number;
  beakOpen: number;
  /** Cresta: ángulo (rad) y retraso vertical. */
  crestAngle: number;
  crestLag: number;
  aura: number;
  /** Suelo (px desde arriba), escala y opacidad de la sombra. */
  groundY: number;
  shadowScale: number;
  shadowAlpha: number;
  /** Cejas: tipo (0 sorpresa, 1 preocupación, 2 concentración, 3 enfado) y cuánto. */
  browKind: number;
  brow: number;
  /** El huevo (en vez de Dyli): [activo 0/1, grieta 0-1, se parte 0-1]. */
  egg?: [number, number, number];
  /** Emociones en el cuerpo: [enfado 0-1 (se pone rojo), llanto 0-1 (lágrimas 3D), fase de las lágrimas 0-1]. */
  mood?: [number, number, number];
  /** Traje: 0 pollito, 1 zorro, 2 pavo real, 3 oso. */
  skin?: number;
}

const VS = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
out vec4 outColor;
uniform vec2 uRes;
uniform vec2 uCenter;
uniform float uR;
uniform float uTime;
uniform vec2 uSquash;
uniform vec2 uLook;
uniform vec2 uEyeStyle;
uniform vec2 uEyeVS;
uniform vec2 uEyeBig;
uniform float uEyeH;
uniform float uBlink;
uniform float uSad;
uniform float uHappy;
uniform float uRoll;
uniform float uBeakOpen;
uniform vec2 uCrest;
uniform float uAura;
uniform vec3 uShadow;
uniform vec2 uBrow;
uniform vec3 uEgg;
uniform vec3 uMood;
uniform float uSkin;

mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

mat3 faceM;
mat3 faceInv;

#define CREST_COMB 1
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}
float sdEllipsoid(vec3 p, vec3 r) {
  float k0 = length(p / r);
  float k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / k1;
}

// Distancia a una curva de Bézier cuadrática y su parámetro t (Inigo Quilez).
vec2 sdBezier(vec2 pos, vec2 A, vec2 B, vec2 C) {
  vec2 a = B - A;
  vec2 b = A - 2.0 * B + C;
  vec2 c = a * 2.0;
  vec2 d = A - pos;
  float kk = 1.0 / dot(b, b);
  float kx = kk * dot(a, b);
  float ky = kk * (2.0 * dot(a, a) + dot(d, b)) / 3.0;
  float kz = kk * dot(d, a);
  float res;
  float t;
  float p = ky - kx * kx;
  float p3 = p * p * p;
  float q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
  float h = q * q + 4.0 * p3;
  if (h >= 0.0) {
    h = sqrt(h);
    vec2 x = (vec2(h, -h) - q) / 2.0;
    vec2 uv = sign(x) * pow(abs(x), vec2(1.0 / 3.0));
    t = clamp(uv.x + uv.y - kx, 0.0, 1.0);
    vec2 qq = d + (c + b * t) * t;
    res = dot(qq, qq);
  } else {
    float z = sqrt(-p);
    float v = acos(q / (p * z * 2.0)) / 3.0;
    float m = cos(v);
    float n = sin(v) * 1.732050808;
    vec3 tt = clamp(vec3(m + m, -n - m, n - m) * z - kx, 0.0, 1.0);
    vec2 qx = d + (c + b * tt.x) * tt.x;
    float dx = dot(qx, qx);
    vec2 qy = d + (c + b * tt.y) * tt.y;
    float dy = dot(qy, qy);
    if (dx < dy) { res = dx; t = tt.x; } else { res = dy; t = tt.y; }
  }
  return vec2(sqrt(res), t);
}

// --- El huevo (cuando Dyli está en el otro lado): mismo motor, misma luz. ---
float hash3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
// Forma de huevo: más estrecho arriba (el radio horizontal se encoge al subir).
float eggSDF(vec3 p) {
  float k = 1.0 + 0.17 * p.y;
  vec3 q = vec3(p.x * k / 0.9, p.y / 1.2, p.z * k / 0.9);
  return (length(q) - 1.0) * 0.8;
}
// La grieta: un zigzag alrededor del ecuador (7 dientes), un poco por encima del medio.
float zigY(vec3 p) {
  float th = atan(p.x, p.z);
  float tri = abs(fract(th * 7.0 / 6.2831853) * 2.0 - 1.0) * 2.0 - 1.0;
  return 0.08 + 0.085 * tri;
}
float topScale() { return max(1.0 - smoothstep(0.3, 0.85, uEgg.z), 0.02); }
// La mitad de abajo se hunde en el suelo al final, cuando Dyli ya está fuera (si no, desaparecía de golpe).
// Se encoge hacia el centro de Dyli: queda escondida DENTRO de su cuerpo y se quita sin que se vea (encogiéndose hacia
// el suelo asomaba por fuera del cuerpo y dejaba una mancha al final).
float botScale() { return 1.0 - 0.18 * smoothstep(0.55, 0.88, uEgg.z); }
vec3 eggBot(vec3 p) { vec3 g = vec3(0.0, -0.16, 0.0); return (p - g) / botScale() + g; }
vec3 eggTop(vec3 p) {
  // La mitad de arriba: sube, se aparta y gira al partirse.
  float s = uEgg.z;
  // Sube poco y se va hacia un lado girando (subiendo mucho se salía por arriba del lienzo y se veía cortada).
  p -= vec3(0.6, 1.05, 0.3) * s;
  p.xy = rot2(1.7 * s) * p.xy;
  p.yz = rot2(-0.5 * s) * p.yz;
  // Se encoge al irse: así no se sale del lienzo (antes se veía cortada por la derecha).
  return p / topScale();
}
vec2 eggMap(vec3 p) {
  vec3 q = p / vec3(uSquash.x, uSquash.y, uSquash.x);
  float sc = min(uSquash.x, uSquash.y);
  if (uEgg.z <= 0.0) return vec2(eggSDF(q) * sc, 4.0);
  // Partido: dos cáscaras huecas (grosor 0,05), cortadas por la grieta.
  vec3 qb = eggBot(q);
  float eb = eggSDF(qb);
  float bottom = max(max(eb, -(eb + 0.07)), qb.y - zigY(qb)) * botScale();
  vec3 qt = eggTop(q);
  float et = eggSDF(qt);
  float top = max(max(et, -(et + 0.07)), zigY(qt) - qt.y) * topScale();
  // Ya diminuta: fuera del todo (si no, quedaba un puntito blanco).
  if (topScale() < 0.06) top = 1e3;
  return top < bottom ? vec2(top * sc, 5.0) : vec2(bottom * sc, 4.0);
}

// Lágrimas (llorar): dos gotas que bajan por las mejillas, en el espacio de la cara (se curvan con ella).
float tearSDF(vec3 p, float side, float phase) {
  float v = mix(-0.12, -0.62, phase);
  float u = side * mix(0.33, 0.38, phase);
  vec3 c = faceM * (vec3(sin(u) * cos(v), sin(v), cos(u) * cos(v)) * 1.035);
  float r = 0.072 * (1.0 - 0.3 * phase) * uMood.y;
  vec3 d = p - c;
  d.y *= 0.82; // un poco alargada, como una gota
  return length(d) - r;
}

// --- Trajes (18-nov): zorro, pavo real y oso, con el mismo cuerpo redondo de juguete de vinilo ---
// Oreja puntiaguda: un elipsoide que se estrecha hacia la punta (corrección de Lipschitz con el 0,6).
float pointyEar(vec3 e, vec3 r) {
  float k = clamp((e.y + r.y) / (2.0 * r.y), 0.0, 1.0);
  e.x /= mix(1.0, 0.28, k);
  e.z /= mix(1.0, 0.5, k);
  return sdEllipsoid(e, r) * 0.6;
}
float capsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
// Materiales nuevos: 6 pelo claro (hocico, pecho, punta de la cola, interior de las orejas), 7 abanico del pavo real,
// 8 bolitas de la cresta del pavo real.
vec2 critterMap(vec3 q, vec3 f, float s, float body) {
  vec2 res = vec2(body, 1.0);
  float sway = sin(uTime * 1.7) * 0.12;
  if (uSkin < 1.5) {
    // ZORRO: orejas puntiagudas (se mueven con la «cresta»), hocico blanco, nariz negra y cola con la punta blanca.
    for (int k = 0; k < 2; k++) {
      float sd = k == 0 ? -1.0 : 1.0;
      vec3 e = f - vec3(sd * 0.5, 0.86, -0.02);
      e.xy = rot2(sd * (0.42 + uCrest.x * 0.25)) * e.xy;
      float ear = pointyEar(e, vec3(0.24, 0.42, 0.13));
      res.x = smin(res.x, ear * s, 0.06);
    }
    float muzzle = sdEllipsoid(f - vec3(0.0, -0.24, 0.84), vec3(0.26, 0.17, 0.3)) * s;
    if (muzzle < res.x) res = vec2(muzzle, 6.0);
    float nose = sdEllipsoid(f - vec3(0.0, -0.17 + uBeakOpen * 0.03, 1.12), vec3(0.075, 0.055, 0.06)) * s;
    if (nose < res.x) res = vec2(nose, 2.0);
    vec3 t = q - vec3(0.78, -0.5, -0.4);
    t.xy = rot2(-0.75 + sway) * t.xy;
    float tail = sdEllipsoid(t - vec3(0.0, 0.35, 0.0), vec3(0.26, 0.5, 0.26)) * s;
    float tip = sdEllipsoid(t - vec3(0.0, 0.78, 0.0), vec3(0.18, 0.2, 0.18)) * s;
    if (tail < res.x) res = vec2(smin(tail, res.x, 0.05), 1.0);
    if (tip < res.x) res = vec2(tip, 6.0);
  } else if (uSkin < 2.5) {
    // PAVO REAL: pico pequeño, tres plumitas con bolita en la coronilla y el abanico de plumas detrás.
    float up = sdEllipsoid(f - vec3(0.0, -0.17, 0.96), vec3(0.11, 0.06, 0.12));
    float lo = sdEllipsoid(f - vec3(0.0, -0.23 - uBeakOpen * 0.06, 0.94), vec3(0.075, 0.04, 0.08));
    float beak = min(up, lo) * s;
    if (beak < res.x) res = vec2(beak, 2.0);
    for (int k = -1; k <= 1; k++) {
      float a = float(k) * 0.34 + uCrest.x * 0.3;
      vec3 base = vec3(0.0, 0.92, 0.0);
      vec3 tipP = base + vec3(sin(a) * 0.42, cos(a) * 0.42 + uCrest.y * 0.3, 0.02);
      float stalk = capsule(f, base, tipP, 0.018) * s;
      float ball = (length(f - tipP) - 0.075) * s;
      res.x = min(res.x, stalk);
      if (ball < res.x) res = vec2(ball, 8.0);
    }
    vec3 fp = q - vec3(0.0, 0.32, -0.72);
    fp.xy = rot2(sway * 0.25) * fp.xy;
    float fan = max(abs(fp.z) - 0.035, length(fp.xy) - 1.42) * s;
    fan = max(fan, (-fp.y - 0.55) * s);
    if (fan < res.x) res = vec2(fan, 7.0);
  } else {
    // OSO: orejas redondas (con el interior claro), hocico color miel y nariz negra.
    for (int k = 0; k < 2; k++) {
      float sd = k == 0 ? -1.0 : 1.0;
      vec3 e = f - vec3(sd * 0.62, 0.72, 0.0);
      e.xy = rot2(sd * uCrest.x * 0.15) * e.xy;
      float ear = sdEllipsoid(e, vec3(0.25, 0.24, 0.15)) * s;
      res.x = smin(res.x, ear, 0.05);
      float inner = sdEllipsoid(e - vec3(0.0, -0.01, 0.08), vec3(0.14, 0.13, 0.08)) * s;
      if (inner < res.x) res = vec2(inner, 6.0);
    }
    float muzzle = sdEllipsoid(f - vec3(0.0, -0.27, 0.82), vec3(0.3, 0.21, 0.26)) * s;
    if (muzzle < res.x) res = vec2(muzzle, 6.0);
    float nose = sdEllipsoid(f - vec3(0.0, -0.16 + uBeakOpen * 0.025, 1.06), vec3(0.1, 0.065, 0.07)) * s;
    if (nose < res.x) res = vec2(nose, 2.0);
  }
  return res;
}

// Escena: x = distancia, y = material (1 cuerpo, 2 rojo: pico y cresta, 3 lágrima, 4 cáscara del huevo).
// El pollito dentro del huevo al partirse: sale de la mitad de abajo creciendo hasta su sitio y tamaño normales.
vec3 chickOff = vec3(0.0);
float chickSc = 1.0;
vec2 dyliMap(vec3 p) {
  vec3 q = p / vec3(uSquash.x, uSquash.y, uSquash.x);
  float s = min(uSquash.x, uSquash.y);
  float body = (length(q) - 1.0) * s;
  vec3 f = faceInv * q;
  if (uSkin > 0.5) {
    vec2 r = critterMap(q, f, s, body);
    if (uMood.y > 0.02) {
      float ph = uMood.z;
      float tear = min(tearSDF(q, -1.0, ph), tearSDF(q, 1.0, fract(ph + 0.45))) * s;
      if (tear < r.x) r = vec2(tear, 3.0);
    }
    return r;
  }
  // Pico: dos mitades (la de abajo baja al piar).
  float up = sdEllipsoid(f - vec3(0.0, -0.175, 0.955), vec3(0.155, 0.078, 0.115));
  float lo = sdEllipsoid(f - vec3(0.0, -0.252 - uBeakOpen * 0.08, 0.935), vec3(0.1, 0.048, 0.085));
  float beak = min(up, lo) * s;
  // Cresta: tubo que se afina siguiendo la curva (la bandera de una corchea), girando desde la coronilla.
  vec3 cp = f - vec3(0.0, 0.94, 0.02);
  cp.xy = rot2(uCrest.x) * cp.xy;
  cp.y -= uCrest.y;
#if CREST_COMB
  // Cresta de pollo: una hoja carnosa y aplanada con tres lóbulos redondeados (el del centro más alto), que
  // nace de una base que abraza la coronilla. Los lóbulos se abren un poco hacia fuera, como en un pollo real.
  // Cresta de pollito animado, de frente: tres lóbulos redondos en abanico simétrico (el del centro más alto),
  // sobre una base que abraza la coronilla, inclinada un poco hacia delante para que se lea bien de cara.
  vec3 cq = cp;
  cq.yz = rot2(0.22) * cq.yz;
  float base = sdEllipsoid(cq - vec3(0.0, 0.03, 0.0), vec3(0.27, 0.1, 0.1));
  float l0 = sdEllipsoid(cq - vec3(0.0, 0.24, 0.0), vec3(0.125, 0.185, 0.09));
  vec3 ql = cq - vec3(-0.165, 0.16, 0.0);
  ql.xy = rot2(-0.5) * ql.xy;
  float l1 = sdEllipsoid(ql, vec3(0.105, 0.15, 0.085));
  vec3 qr = cq - vec3(0.165, 0.16, 0.0);
  qr.xy = rot2(0.5) * qr.xy;
  float l2 = sdEllipsoid(qr, vec3(0.105, 0.15, 0.085));
  float comb = smin(smin(base, l0, 0.07), smin(l1, l2, 0.05), 0.07);
  float crest = comb * s;
#else
  // Mechón de dos rizos (el grande hacia la derecha y uno pequeño hacia la izquierda): pelo, no un cuerno.
  vec2 bz = sdBezier(cp.xy, vec2(0.02, -0.06), vec2(-0.1, 0.72), vec2(0.5, 0.52));
  float c1 = length(vec2(bz.x, cp.z)) - mix(0.105, 0.04, pow(bz.y, 0.7));
  vec2 bz2 = sdBezier(cp.xy, vec2(-0.03, -0.05), vec2(-0.12, 0.42), vec2(-0.36, 0.34));
  float c2 = length(vec2(bz2.x, cp.z + 0.02)) - mix(0.08, 0.032, pow(bz2.y, 0.7));
  float crest = min(c1, c2) * s;
#endif
  float red = min(beak, crest);
  vec2 res = red < body ? vec2(red, 2.0) : vec2(body, 1.0);
  if (uMood.y > 0.02) {
    float ph = uMood.z;
    float tear = min(tearSDF(q, -1.0, ph), tearSDF(q, 1.0, fract(ph + 0.45))) * s;
    if (tear < res.x) res = vec2(tear, 3.0);
  }
  return res;
}

vec2 map(vec3 p) {
  if (uEgg.x > 0.5) {
    if (uEgg.z > 0.9) {
      vec2 d = dyliMap((p - chickOff) / chickSc);
      d.x *= chickSc;
      return d;
    }
    vec2 e = eggMap(p);
    if (uEgg.z > 0.0) {
      vec2 d = dyliMap((p - chickOff) / chickSc);
      d.x *= chickSc;
      if (d.x < e.x) return d;
    }
    return e;
  }
  return dyliMap(p);
}

vec3 calcNormal(vec3 p) {
  const vec2 e = vec2(1.0, -1.0) * 0.0015;
  return normalize(e.xyy * map(p + e.xyy).x + e.yyx * map(p + e.yyx).x + e.yxy * map(p + e.yxy).x + e.xxx * map(p + e.xxx).x);
}

float softShadow(vec3 ro, vec3 rd) {
  float res = 1.0;
  float t = 0.03;
  for (int i = 0; i < 14; i++) {
    float h = map(ro + rd * t).x;
    res = min(res, 8.0 * h / t);
    t += clamp(h, 0.02, 0.2);
    if (h < 0.001 || t > 2.5) break;
  }
  return clamp(res, 0.0, 1.0);
}

float calcAO(vec3 p, vec3 n) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 0; i < 5; i++) {
    float h = 0.02 + 0.07 * float(i);
    occ += (h - map(p + h * n).x) * sca;
    sca *= 0.8;
  }
  return clamp(1.0 - 2.2 * occ, 0.0, 1.0);
}

// --- Calcomanías de la cara (en coordenadas esféricas u, v de la cara) ---
float sdSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
float eyeSDF(vec2 d, float style, float vs, float big, float side) {
  d.y /= max(vs, 0.03);
  d /= big;
  if (style < 0.5) {
    float w = 0.074;
    float h = max(w, 0.172 * uEyeH * (1.0 - uBlink));
    d = rot2(side * uSad * 0.35) * d;
    vec2 q = vec2(d.x, max(abs(d.y) - (h - w), 0.0));
    return length(q) - w;
  } else if (style < 1.5) {
    vec2 c = d - vec2(0.0, -0.03);
    float ang = atan(c.x, c.y);
    float r = 0.055;
    if (abs(ang) < 1.05) return abs(length(c) - r) - 0.024;
    vec2 tip = r * vec2(sin(sign(ang) * 1.05), cos(1.05));
    return length(c - tip) - 0.024;
  } else if (style < 2.5) {
    return length(d) - 0.085;
  } else if (style < 3.5) {
    return sdSeg(d, vec2(-0.045, 0.0), vec2(0.045, 0.0)) - 0.016 + d.x * d.x * 2.0;
  } else if (style < 4.5) {
    return min(sdSeg(d, vec2(-0.058, -0.058), vec2(0.058, 0.058)), sdSeg(d, vec2(-0.058, 0.058), vec2(0.058, -0.058))) - 0.022;
  }
  vec2 a = abs(d);
  float pr = 0.1 + 0.01 * sin(uTime * 18.0);
  float r1 = (a.x * pr + a.y * 0.03) / length(vec2(pr, 0.03)) - pr * 0.03 / length(vec2(pr, 0.03));
  float r2 = (a.y * pr + a.x * 0.03) / length(vec2(pr, 0.03)) - pr * 0.03 / length(vec2(pr, 0.03));
  return min(r1, r2);
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y); // origen arriba a la izquierda
  vec2 p2 = (frag - uCenter) / uR;
  p2.y = -p2.y; // arriba = +y
  { vec2 piv = vec2(0.0, -uSquash.y); p2 = rot2(uRoll) * (p2 - piv) + piv; }
  float px = 1.0 / uR;
  faceM = rotY(uLook.x) * rotX(uLook.y);
  faceInv = transpose(faceM);
  {
    float e = clamp(uEgg.z, 0.0, 1.0);
    float k = e * e * (3.0 - 2.0 * e);
    chickSc = mix(0.55, 1.0, smoothstep(0.25, 0.9, e));
    // Termina donde se dibuja Dyli normalmente (0,16 más abajo que el centro del huevo): sin salto al cambiar.
    chickOff = vec3(0.0, mix(-0.5, -0.16, k), 0.0);
  }

  // Fondo: sombra en el suelo y aura (premultiplicados).
  vec4 bg = vec4(0.0);
  {
    vec2 g = (frag - vec2(uCenter.x, uShadow.x)) / uR;
    float dsh = length(g / vec2(0.95 * uShadow.y, 0.17 * uShadow.y));
    float a = (1.0 - smoothstep(0.2, 1.0, dsh)) * 0.34 * uShadow.z;
    bg = vec4(0.0, 0.0, 0.0, a);
    vec2 ap = p2 / uSquash;
    float r = length(ap);
    // Halo más ceñido y que se desvanece antes de llegar al borde del lienzo: así nunca se ve el cuadrado
    // recortado detrás (al saltar o en tarjetas de otro color).
    float ring = exp(-pow((r - 1.2) / 0.22, 2.0)) * uAura;
    float edge = min(min(frag.x, uRes.x - frag.x), min(frag.y, uRes.y - frag.y)) / uRes.x;
    ring *= smoothstep(0.0, 0.16, edge);
    float ang = atan(ap.y, ap.x) + uTime * 0.7;
    vec3 c1 = vec3(0.84, 0.78, 0.96), c2 = vec3(0.73, 0.83, 0.96), c3 = vec3(0.75, 0.92, 0.86);
    vec3 ac = mix(mix(c1, c2, 0.5 + 0.5 * sin(ang)), c3, 0.5 + 0.5 * sin(ang * 2.0 + 1.3));
    float aa = ring * 0.6;
    bg = vec4(ac * aa + bg.rgb * (1.0 - aa), aa + bg.a * (1.0 - aa));
  }

  // Fuera de la caja que contiene a Dyli (cuerpo + cresta): solo el fondo.
  if (uEgg.x < 0.5 && length(p2 - vec2(0.05, 0.25)) > (uSkin > 0.5 ? 2.1 : 1.75) * max(uSquash.x, uSquash.y)) { outColor = bg; return; }

  vec3 ro = vec3(p2, 3.0);
  vec3 rd = vec3(0.0, 0.0, -1.0);
  float t = 0.0;
  float dmin = 1e9;
  vec2 hit = vec2(-1.0);
  for (int i = 0; i < 80; i++) {
    vec2 h = map(ro + rd * t);
    dmin = min(dmin, h.x);
    if (h.x < 0.0008) { hit = vec2(t, h.y); break; }
    t += h.x * (uEgg.x > 0.5 ? 0.8 : 1.0);
    if (t > 6.0) break;
  }
  if (hit.x < 0.0) {
    // Borde suave (antialias) del contorno.
    float cov = 1.0 - smoothstep(0.0, 1.3 * px, dmin);
    outColor = bg * (1.0 - cov);
    return;
  }
  vec3 pos = ro + rd * hit.x;
  vec3 n = calcNormal(pos);
  vec3 v = vec3(0.0, 0.0, 1.0);
  float mat = hit.y;

  // Material base.
  // Colores de cada traje: cuerpo, «acento» (pico, nariz) y pelo claro.
  vec3 skinBody = uSkin < 0.5 ? vec3(0.86, 0.84, 0.80) : uSkin < 1.5 ? vec3(0.93, 0.5, 0.2) : uSkin < 2.5 ? vec3(0.1, 0.36, 0.72) : vec3(0.55, 0.36, 0.22);
  vec3 skinAccent = uSkin < 0.5 ? vec3(0.80, 0.07, 0.13) : uSkin < 1.5 ? vec3(0.06, 0.05, 0.05) : uSkin < 2.5 ? vec3(0.78, 0.74, 0.62) : vec3(0.07, 0.05, 0.05);
  vec3 skinLight = uSkin < 1.5 ? vec3(0.97, 0.95, 0.92) : vec3(0.88, 0.72, 0.52);
  vec3 albedo = mat > 7.5 ? vec3(0.12, 0.55, 0.78) : mat > 6.5 ? vec3(0.1, 0.42, 0.3) : mat > 5.5 ? skinLight : mat > 3.5 ? vec3(0.93, 0.91, 0.87) : mat > 2.5 ? vec3(0.62, 0.8, 0.95) : mat > 1.5 ? skinAccent : skinBody;
  float gloss = mat > 6.5 ? 90.0 : mat > 5.5 ? 22.0 : mat > 3.5 ? 55.0 : mat > 2.5 ? 140.0 : mat > 1.5 ? ((uSkin > 0.5 && uSkin < 1.5) || uSkin > 2.5 ? 120.0 : 70.0) : 34.0;
  float coat = mat > 2.5 && mat < 3.5 ? 2.2 : 1.0;
  vec3 emit = vec3(0.0);
  if (mat > 3.5) {
    // Cáscara: perla con motitas muy finas (como un huevo de verdad) y, si está partida, el interior más cremoso.
    vec3 q = pos / vec3(uSquash.x, uSquash.y, uSquash.x);
    bool top = mat > 4.5;
    vec3 lq = top ? eggTop(q) : uEgg.z > 0.0 ? eggBot(q) : q;
    float inner = step(eggSDF(lq), -0.02);
    float sp = hash3(floor(lq * 38.0));
    albedo *= 1.0 - 0.07 * step(0.93, sp) - 0.03 * hash3(floor(lq * 9.0));
    albedo = mix(albedo, vec3(0.97, 0.93, 0.84) * 0.8, inner);
    // La grieta, creciendo alrededor desde delante (antes de partirse).
    if (uEgg.y > 0.0 && uEgg.z <= 0.0) {
      float th = abs(atan(lq.x, lq.z));
      float reach = smoothstep(th - 0.25, th, uEgg.y * 3.3);
      float dc = abs(lq.y - zigY(lq));
      float line = (1.0 - smoothstep(0.006, 0.016, dc)) * reach;
      float lip = (1.0 - smoothstep(0.016, 0.03, dc)) * reach;
      albedo = mix(albedo, albedo * 1.08, lip);
      albedo = mix(albedo, vec3(0.16, 0.12, 0.1), line);
      gloss = mix(gloss, 8.0, line);
    }
  }
  if (mat > 2.5 && mat < 3.5) emit += vec3(0.25, 0.35, 0.45) * pow(1.0 - max(dot(n, v), 0.0), 2.0);
  if (mat > 6.5 && mat < 7.5) {
    // Abanico: plumas en rayos y, en dos anillos, ocelos (azul oscuro, turquesa, bronce) sobre verde.
    vec3 fq = pos / vec3(uSquash.x, uSquash.y, uSquash.x) - vec3(0.0, 0.32, -0.72);
    float r = length(fq.xy);
    float ang = atan(fq.x, fq.y);
    float nF = 15.0;
    float fu = fract((ang / 3.14159 * 0.5 + 0.5) * nF) - 0.5;
    vec3 green = mix(vec3(0.06, 0.32, 0.22), vec3(0.2, 0.55, 0.3), smoothstep(0.3, 1.4, r));
    albedo = green * (0.8 + 0.25 * cos(fu * 6.283));
    for (int k = 0; k < 2; k++) {
      float ringR = k == 0 ? 1.18 : 0.78;
      float off = k == 0 ? 0.0 : 0.5;
      float c2 = (ang / 3.14159 * 0.5 + 0.5) * nF + off;
      float u2 = (fract(c2) - 0.5) * (ringR * 6.283 / nF);
      vec2 d = vec2(u2, r - ringR) / vec2(1.0, 1.25);
      float dd = length(d);
      albedo = mix(albedo, vec3(0.75, 0.55, 0.2), 1.0 - smoothstep(0.1, 0.115, dd));
      albedo = mix(albedo, vec3(0.1, 0.65, 0.65), 1.0 - smoothstep(0.075, 0.088, dd));
      albedo = mix(albedo, vec3(0.04, 0.08, 0.35), 1.0 - smoothstep(0.042, 0.052, dd));
    }
    albedo *= 0.75 + 0.25 * smoothstep(1.42, 1.2, r);
  }
  if (mat < 1.5) {
    vec3 cpos = uEgg.x > 0.5 ? (pos - chickOff) / chickSc : pos;
    vec3 q = cpos / vec3(uSquash.x, uSquash.y, uSquash.x);
    vec3 f = normalize(faceInv * q);
    float u = atan(f.x, f.z);
    float vv = asin(clamp(f.y, -1.0, 1.0));
    if (f.z > 0.0) {
      // Rubor.
      for (int k = 0; k < 2; k++) {
        float sd = k == 0 ? -1.0 : 1.0;
        vec2 dd = (vec2(u, vv) - vec2(sd * 0.55, -0.16)) / vec2(0.1, 0.055);
        albedo = mix(albedo, vec3(0.95, 0.55, 0.62), exp(-dot(dd, dd)) * 0.7 * uHappy);
      }
      // Ojos (con su brillo) y cejas.
      for (int k = 0; k < 2; k++) {
        float sd = k == 0 ? -1.0 : 1.0;
        float style = k == 0 ? uEyeStyle.x : uEyeStyle.y;
        float vs = k == 0 ? uEyeVS.x : uEyeVS.y;
        float big = k == 0 ? uEyeBig.x : uEyeBig.y;
        vec2 d = vec2(u, vv) - vec2(sd * 0.34, 0.01);
        float e = eyeSDF(d, style, vs, big, sd);
        float aaw = px * 1.2;
        float cov = 1.0 - smoothstep(-aaw, aaw, e);
        albedo = mix(albedo, vec3(0.015, 0.012, 0.012), cov);
        gloss = mix(gloss, 90.0, cov);
        coat = mix(coat, 1.6, cov);
        // Punto de luz dibujado (además del brillo real de la luz): la mirada viva de los personajes animados.
        if (style < 0.5 || (style > 1.5 && style < 2.5)) {
          float hgt = style < 0.5 ? 0.172 * uEyeH * (1.0 - uBlink) : 0.085;
          vec2 cl = d - vec2(0.024, hgt * 0.42) * big;
          float spot = 1.0 - smoothstep(0.021 * big, 0.021 * big + aaw, length(cl));
          emit += vec3(1.0) * spot * cov * step(0.4, vs);
        }
        // Ceja.
        if (uBrow.y > 0.02) {
          float lift = 0.028 * uBrow.y;
          vec2 inner = vec2(sd * 0.34 - sd * 0.05, uBrow.x < 0.5 ? 0.2 : 0.17);
          vec2 outer = vec2(sd * 0.34 + sd * 0.05, inner.y);
          if (uBrow.x > 0.5 && uBrow.x < 1.5) { inner.y += lift; outer.y -= lift * 0.3; }
          else if (uBrow.x > 2.5) { inner.y -= lift * 1.9; outer.y += lift * 0.9; }
          else if (uBrow.x > 1.5) { inner.y -= lift * 0.7; outer.y += lift * 0.2; }
          else { inner.y += 0.02; outer.y += 0.02; }
          float b = sdSeg(vec2(u, vv), inner, outer) - 0.014;
          float bc = (1.0 - smoothstep(-aaw, aaw, b)) * uBrow.y;
          albedo = mix(albedo, vec3(0.05, 0.04, 0.04), bc);
        }
      }
    }
    // Trajes: pecho y mejillas claras (zorro), barriga de miel (oso), antifaz blanco alrededor del ojo y brillo
    // iridiscente (pavo real), puntas negras en las orejas (zorro).
    if (uSkin > 0.5) {
      float front = smoothstep(0.1, 0.5, f.z);
      if (uSkin < 1.5) {
        float chest = smoothstep(-0.25, -0.5, f.y) * front;
        float cheek = smoothstep(0.02, -0.12, vv) * smoothstep(0.85, 0.5, abs(u)) * front;
        albedo = mix(albedo, skinLight, max(chest, cheek));
        float earTip = smoothstep(1.05, 1.2, q.y) * smoothstep(0.2, 0.35, abs(q.x));
        albedo = mix(albedo, vec3(0.12, 0.08, 0.07), earTip);
      } else if (uSkin < 2.5) {
        float fr2 = pow(1.0 - max(dot(n, v), 0.0), 1.5);
        albedo = mix(albedo, vec3(0.1, 0.62, 0.6), fr2 * 0.6);
        albedo = mix(albedo, vec3(0.26, 0.18, 0.55), smoothstep(0.3, -0.8, f.y) * 0.35);
        for (int k = 0; k < 2; k++) {
          float sd = k == 0 ? -1.0 : 1.0;
          vec2 dd = (vec2(u, vv) - vec2(sd * 0.36, 0.0)) / vec2(0.16, 0.1);
          float l = length(dd);
          albedo = mix(albedo, vec3(0.96, 0.95, 0.92), (1.0 - smoothstep(0.85, 1.0, l)) * smoothstep(0.5, 0.66, l) * front);
        }
      } else {
        float belly = smoothstep(-0.3, -0.6, f.y) * front;
        albedo = mix(albedo, skinLight * 0.95, belly * 0.8);
      }
    }
    // Enfado: la cara se pone roja (más arriba, como cuando sube la sangre).
    if (uMood.x > 0.01) albedo = mix(albedo, vec3(0.93, 0.36, 0.33), uMood.x * (0.35 + 0.35 * smoothstep(-0.4, 0.6, pos.y)));
    // Iridiscencia suave en los bordes (lila a un lado, menta al otro).
    float fr = pow(1.0 - max(dot(n, v), 0.0), 2.0);
    albedo = mix(albedo, albedo * vec3(0.93, 0.9, 1.06), fr * smoothstep(0.2, -0.6, n.x));
    albedo = mix(albedo, albedo * vec3(0.92, 1.04, 0.98), fr * smoothstep(0.2, 0.7, n.x));
  }

  // Luz de estudio.
  vec3 L1 = normalize(vec3(-0.55, 0.62, 0.78));
  vec3 L2 = normalize(vec3(0.85, -0.15, 0.5));
  float sh = softShadow(pos + n * 0.012, L1);
  float ao = calcAO(pos, n);
  float d1 = clamp((dot(n, L1) + 0.38) / 1.38, 0.0, 1.0) * mix(0.32, 1.0, sh);
  float d2 = clamp((dot(n, L2) + 0.2) / 1.2, 0.0, 1.0);
  vec3 sky = mix(vec3(0.20, 0.17, 0.16), vec3(0.50, 0.53, 0.62), n.y * 0.5 + 0.5);
  vec3 col = albedo * (vec3(1.0, 0.96, 0.92) * 1.08 * d1 + vec3(0.55, 0.63, 0.82) * 0.33 * d2 + sky * 0.6 * ao);
  float fres = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  // Luz que atraviesa el vinilo (subsurface): más en el rojo y en los bordes.
  bool redPart = mat > 1.5 && mat < 2.5 && uSkin < 0.5;
  vec3 sssTint = redPart ? vec3(1.0, 0.25, 0.3) : vec3(1.0, 0.82, 0.86);
  col += albedo * sssTint * (fres * 0.45 + (1.0 - d1) * 0.1) * (redPart ? 1.2 : 0.7);
  // Brillos: uno ancho (satinado) y otro fino (barniz).
  vec3 h1 = normalize(L1 + v);
  float nh = max(dot(n, h1), 0.0);
  col += vec3(1.0, 0.98, 0.96) * min(pow(nh, gloss) * 0.35 + pow(nh, gloss * 5.0) * 0.9 * coat, 0.9) * (0.2 + 0.8 * sh);
  // Filo de luz (contraluz) y algo de entorno.
  col += vec3(0.86, 0.84, 1.0) * fres * 0.32 * ao;
  col += emit;
  col = pow(clamp(col, 0.0, 1.2), vec3(1.0 / 1.12));
  outColor = vec4(col, 1.0);
}`;

export interface MascotGL {
  render(p: MascotGLParams): void;
  dispose(): void;
}

export function createMascotGL(canvas: HTMLCanvasElement): MascotGL | null {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const sh = (type: number, src: string) => {
    const s = gl!.createShader(type)!;
    gl!.shaderSource(s, src);
    gl!.compileShader(s);
    if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS)) {
      console.warn('Lyra 3D:', gl!.getShaderInfoLog(s));
      return null;
    }
    return s;
  };
  const vs = sh(gl.VERTEX_SHADER, VS);
  const fs = sh(gl.FRAGMENT_SHADER, FS);
  if (!vs || !fs) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.warn('Lyra 3D:', gl.getProgramInfoLog(prog));
    return null;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = (n: string) => gl!.getUniformLocation(prog, n);
  const u = {
    res: U('uRes'), center: U('uCenter'), R: U('uR'), time: U('uTime'), squash: U('uSquash'), look: U('uLook'),
    eyeStyle: U('uEyeStyle'), eyeVS: U('uEyeVS'), eyeBig: U('uEyeBig'), eyeH: U('uEyeH'), blink: U('uBlink'), sad: U('uSad'),
    happy: U('uHappy'), roll: U('uRoll'), beak: U('uBeakOpen'), crest: U('uCrest'), aura: U('uAura'), shadow: U('uShadow'), brow: U('uBrow'),
    egg: U('uEgg'), mood: U('uMood'), skin: U('uSkin'),
  };
  return {
    render(p) {
      const g = gl;
      if (!g) return;
      g.viewport(0, 0, p.size, p.size);
      g.uniform2f(u.res, p.size, p.size);
      g.uniform2f(u.center, p.cx, p.cy);
      g.uniform1f(u.R, p.R);
      g.uniform1f(u.time, p.time);
      g.uniform2f(u.squash, p.sx, p.sy);
      g.uniform2f(u.look, p.turn, p.tilt);
      g.uniform2f(u.eyeStyle, p.eyeStyle[0], p.eyeStyle[1]);
      g.uniform2f(u.eyeVS, p.eyeVS[0], p.eyeVS[1]);
      g.uniform2f(u.eyeBig, p.eyeBig[0], p.eyeBig[1]);
      g.uniform1f(u.eyeH, p.eyeH);
      g.uniform1f(u.blink, p.blink);
      g.uniform1f(u.sad, p.sad);
      g.uniform1f(u.happy, p.happy);
      g.uniform1f(u.roll, p.roll);
      g.uniform1f(u.beak, p.beakOpen);
      g.uniform2f(u.crest, p.crestAngle, p.crestLag);
      g.uniform1f(u.aura, p.aura);
      g.uniform3f(u.shadow, p.groundY, p.shadowScale, p.shadowAlpha);
      g.uniform2f(u.brow, p.browKind, p.brow);
      g.uniform3f(u.egg, p.egg?.[0] ?? 0, p.egg?.[1] ?? 0, p.egg?.[2] ?? 0);
      g.uniform3f(u.mood, p.mood?.[0] ?? 0, p.mood?.[1] ?? 0, p.mood?.[2] ?? 0);
      g.uniform1f(u.skin, p.skin ?? 0);
      g.clearColor(0, 0, 0, 0);
      g.clear(g.COLOR_BUFFER_BIT);
      g.drawArrays(g.TRIANGLES, 0, 3);
    },
    dispose() {
      // Liberar el contexto en el mismo instante en que se quita el lienzo hacía que se viera un fotograma en blanco
      // (el «recuadro blanco» al salir del huevo): se libera un poco después, cuando ya no está en pantalla.
      const g = gl;
      gl = null;
      window.setTimeout(() => g?.getExtension('WEBGL_lose_context')?.loseContext(), 1000);
    },
  };
}
