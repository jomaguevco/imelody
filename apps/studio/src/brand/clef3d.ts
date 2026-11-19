/**
 * Logo de iMelody en 3D (18-nov, 2.ª petición): «me gustaba más con estilo 3D sin fondo, la clave de sol rediseñada,
 * estilizada… futurismo, como ElevenLabs». La clave es un tubo de perla iridiscente que cambia de grosor (fino en la
 * punta de la espiral y en el bucle de arriba, grueso en el vientre), con los cruces entrelazados en profundidad como
 * un lazo y una esfera al final del trazo.
 *
 * Se dibuja con raymarching (WebGL2). La misma función sirve para:
 *  - el icono de la app (apps/desktop/scripts/make-clef-icon.py lo renderiza una vez, fondo transparente);
 *  - la pantalla de carga, viva (clef3d.worker.ts, en un Worker con OffscreenCanvas para no trabarse).
 */

type Pt = [number, number];
type Cubic = [Pt, Pt, Pt, Pt];

// Trazo en la caja 0..100 del dibujo (y hacia abajo). Empieza en el ojo de la espiral, la rodea abrazando la línea de
// sol, sube cruzando el tallo hasta el bucle de arriba y baja por el tallo hasta el remate.
const L = (a: Pt, b: Pt): Cubic => [a, [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3], [a[0] + ((b[0] - a[0]) * 2) / 3, a[1] + ((b[1] - a[1]) * 2) / 3], b];
const PATH: Cubic[] = [
  [[51.5, 62.5], [46, 62.5], [45.5, 55], [51.5, 54.5]],
  [[51.5, 54.5], [59.5, 54], [62.5, 63], [57, 69]],
  [[57, 69], [50.5, 75.5], [37.5, 73], [36.8, 62]],
  [[36.8, 62], [36, 50], [47, 43.5], [55, 36.5]],
  [[55, 36.5], [64, 28.5], [62.5, 11.5], [55.5, 10.5]],
  [[55.5, 10.5], [48.5, 9.5], [45, 22], [47.3, 33]],
  L([47.3, 33], [52.6, 80]),
  [[52.6, 80], [53.6, 89.5], [45.5, 92.5], [41.5, 87.5]],
];
const BALL: [number, number, number] = [41.9, 86.6, 5.4]; // x, y, radio (en la caja 0..100)

const bez = (c: Cubic, t: number): Pt => {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
  return [a * c[0][0] + b * c[1][0] + d * c[2][0] + e * c[3][0], a * c[0][1] + b * c[1][1] + d * c[2][1] + e * c[3][1]];
};

export const CLEF_SEGS = 240;
export const CLEF_GROUP = 10; // segmentos por grupo (descarte jerárquico en el shader)

/** Puntos del tubo: (x, y, z, radio) en unidades del mundo, repartidos por longitud de arco. */
export function clefGeometry(thick = 1.3): { pts: Float32Array; ball: Float32Array; groups: Float32Array } {
  // Muestreo fino → longitud de arco → reparto uniforme.
  const dense: Pt[] = [];
  PATH.forEach((c, k) => {
    for (let i = k === 0 ? 0 : 1; i <= 60; i++) dense.push(bez(c, i / 60));
  });
  const acc = [0];
  for (let i = 1; i < dense.length; i++) acc.push(acc[i - 1]! + Math.hypot(dense[i]![0] - dense[i - 1]![0], dense[i]![1] - dense[i - 1]![1]));
  const total = acc[acc.length - 1]!;
  const N = CLEF_SEGS + 1;
  const P: Pt[] = [];
  let j = 0;
  for (let i = 0; i < N; i++) {
    const s = (i / (N - 1)) * total;
    while (j < acc.length - 2 && acc[j + 1]! < s) j++;
    const f = (s - acc[j]!) / Math.max(1e-6, acc[j + 1]! - acc[j]!);
    P.push([dense[j]![0] + (dense[j + 1]![0] - dense[j]![0]) * f, dense[j]![1] + (dense[j + 1]![1] - dense[j]![1]) * f]);
  }
  const W = (p: Pt): Pt => [(p[0] - 50) / 40, -(p[1] - 50) / 40];

  // Grosor caligráfico: nace en punta, engorda en el vientre, se afina arriba, tallo medio y remate.
  const prof: [number, number][] = [[0, 0.018], [0.1, 0.05], [0.24, 0.074], [0.36, 0.068], [0.48, 0.05], [0.58, 0.03], [0.66, 0.036], [0.74, 0.054], [0.9, 0.052], [1, 0.04]];
  const radius = (s: number) => {
    for (let k = 1; k < prof.length; k++)
      if (s <= prof[k]![0]) {
        const f = (s - prof[k - 1]![0]) / (prof[k]![0] - prof[k - 1]![0]);
        const e = f * f * (3 - 2 * f);
        return prof[k - 1]![1] + (prof[k]![1] - prof[k - 1]![1]) * e;
      }
    return prof[prof.length - 1]![1];
  };

  // Profundidad: en cada cruce del trazo consigo mismo, el tramo posterior pasa por delante (lazo entrelazado).
  const z = new Array(N).fill(0);
  const segX = (a: Pt, b: Pt, c: Pt, d: Pt) => {
    const r: Pt = [b[0] - a[0], b[1] - a[1]], q: Pt = [d[0] - c[0], d[1] - c[1]];
    const den = r[0] * q[1] - r[1] * q[0];
    if (Math.abs(den) < 1e-9) return false;
    const t = ((c[0] - a[0]) * q[1] - (c[1] - a[1]) * q[0]) / den;
    const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  };
  let front = 1;
  for (let a = 0; a < N - 1; a++)
    for (let b = a + 4; b < N - 1; b++)
      if (segX(P[a]!, P[a + 1]!, P[b]!, P[b + 1]!)) {
        const amp = 0.095;
        for (let i = 0; i < N; i++) {
          const g = (c: number) => Math.exp(-(((i - c) / 7.5) ** 2));
          z[i] += amp * front * (g(b) - g(a));
        }
        front = -front; // alterna por delante / por detrás como una trenza
      }

  const pts = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    const w = W(P[i]!);
    // Una leve curva hacia el espectador en el vientre: se lee como objeto, no como trazo plano.
    const bow = 0.06 * Math.exp(-((w[1] + 0.4) ** 2) / 0.18);
    pts.set([w[0], w[1], z[i]! + bow, radius(i / (N - 1)) * thick], i * 4);
  }
  const bw = W([BALL[0], BALL[1]]);
  const last = pts.subarray((N - 1) * 4, N * 4);
  const ball = new Float32Array([bw[0], bw[1], last[2] ?? 0, (BALL[2] / 40) * (0.55 + 0.45 * thick)]);
  // Esferas que envuelven cada grupo de segmentos: el shader salta los grupos lejanos.
  const G = CLEF_SEGS / CLEF_GROUP;
  const groups = new Float32Array(G * 4);
  for (let g = 0; g < G; g++) {
    let cx = 0, cy = 0, cz = 0;
    for (let i = g * CLEF_GROUP; i <= (g + 1) * CLEF_GROUP; i++) { cx += pts[i * 4]!; cy += pts[i * 4 + 1]!; cz += pts[i * 4 + 2]!; }
    const n = CLEF_GROUP + 1;
    cx /= n; cy /= n; cz /= n;
    let rad = 0;
    for (let i = g * CLEF_GROUP; i <= (g + 1) * CLEF_GROUP; i++)
      rad = Math.max(rad, Math.hypot(pts[i * 4]! - cx, pts[i * 4 + 1]! - cy, pts[i * 4 + 2]! - cz) + pts[i * 4 + 3]!);
    groups.set([cx, cy, cz, rad], g * 4);
  }
  return { pts, ball, groups };
}

const VERT = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main(){ vUv = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
#define N ${CLEF_SEGS + 1}
#define G ${CLEF_SEGS / CLEF_GROUP}
#define GS ${CLEF_GROUP}
in vec2 vUv; out vec4 outColor;
uniform vec2 uRes; uniform float uTime; uniform float uYaw; uniform float uPitch; uniform float uZoom;
uniform vec4 uP[N]; uniform vec4 uGrp[G]; uniform int uNG; uniform int uSteps;  uniform vec3 uBMin; uniform vec3 uBMax; uniform vec4 uBall; uniform float uGlow; uniform float uHue; uniform float uStyle;
// Trazo que se dibuja solo (18-nov, pantalla de carga): hasta dónde va el trazo 0-1, la gota líquida de la punta
// (xyz, radio; radio 0 = ninguna), cuánto ha brotado la esfera final 0-1 y la onda de luz que recorre el trazo.
uniform float uDraw; uniform vec4 uTip; uniform float uBallK; uniform float uSweep;

float smin(float a, float b, float k){ float h = clamp(0.5 + 0.5*(b-a)/k, 0.0, 1.0); return mix(b, a, h) - k*h*(1.0-h); }
// 18-nov (fluidez): los bucles usan límites que llegan como uniforms (uNG, uSteps). Con límites constantes, el
// compilador de Direct3D los desenrollaba con map() dentro y el sombreador tardaba 433 ms en compilar en la AMD:
// la pantalla entera se congelaba 0,6 s. Además la normal ya no se calcula por diferencias (4 llamadas más a map(),
// y con eps menor que un segmento se veían las facetas como bandas): sale exacta del punto más cercano del eje.
// Distancia al trazo. tube = (punto del eje más cercano, distancia al tubo); s = posición a lo largo (esfera = 1.05).
float mapX(vec3 p, out vec4 tube, out float s){
  float d = 1e9; vec3 c = p; s = 0.0;
  float lastF = uDraw*float(N-1); // hasta dónde llega el trazo (en segmentos)
  for (int g = 0; g < uNG; g++){
   if (float(g*GS) >= lastF) break; // aún sin dibujar
   vec4 gr = uGrp[g];
   if (length(p - gr.xyz) - gr.w > d) continue; // grupo lejano: ni se mira
   for (int j = 0; j < GS; j++){
    int i = g*GS + j;
    if (float(i) >= lastF) break;
    vec4 A = uP[i]; vec4 B = uP[i+1];
    vec3 ba = B.xyz - A.xyz; vec3 pa = p - A.xyz;
    float k = clamp(dot(pa, ba)/dot(ba, ba), 0.0, min(1.0, lastF - float(i)));
    vec3 q = A.xyz + ba*k;
    float di = length(p - q) - mix(A.w, B.w, k);
    if (di < d){ d = di; c = q; s = (float(i) + k)/float(N-1); }
   }
  }
  // La gota de la punta: un poco más gruesa que el trazo, unida con unión suave (menisco de líquido).
  if (uTip.w > 0.0){
    float dt = length(p - uTip.xyz) - uTip.w;
    if (dt < d) { c = uTip.xyz; s = uDraw; }
    d = smin(d, dt, 0.05);
  }
  tube = vec4(c, d);
  // (sin esfera no se mezcla con un 1e9: la unión suave lo cancelaba en coma flotante y todo salía «tocado»)
  if (uBallK <= 0.001) return d;
  float db = length(p - uBall.xyz) - uBall.w*uBallK;
  if (db < d) s = 1.05;
  return smin(d, db, 0.02);
}
float map1(vec3 p){ vec4 tb; float s; return mapX(p, tb, s); }
// Eje suave (Catmull-Rom por los puntos del trazo) en la posición s: el tubo es una cadena de tramos rectos y, si la
// normal sale del tramo más cercano, cada junta se ve como un anillo. Con el eje suave la luz corre continua.
vec3 axisSmooth(float s, out vec3 tg){
  float f = clamp(s, 0.0, 1.0)*float(N-1); int i = min(int(floor(f)), N-2); float k = f - float(i);
  vec3 p0 = uP[max(i-1, 0)].xyz, p1 = uP[i].xyz, p2 = uP[i+1].xyz, p3 = uP[min(i+2, N-1)].xyz;
  vec3 a = 2.0*p0 - 5.0*p1 + 4.0*p2 - p3, b = -p0 + 3.0*p1 - 3.0*p2 + p3;
  tg = normalize(0.5*((p2 - p0) + 2.0*a*k + 3.0*b*k*k));
  return 0.5*(2.0*p1 + (p2 - p0)*k + a*k*k + b*k*k*k);
}
// Normal suave: del eje suave hacia el punto (sin la componente a lo largo del trazo), fundida con la de la esfera.
vec3 nrmX(vec3 p, vec4 tube, float s){
  vec3 tg; vec3 c = axisSmooth(s, tg);
  vec3 dd = p - c; dd -= tg*dot(dd, tg);
  vec3 nt = s > 1.0 ? normalize(p - tube.xyz) : normalize(dd);
  vec3 nb = normalize(p - uBall.xyz);
  float db = length(p - uBall.xyz) - uBall.w;
  return normalize(mix(nb, nt, smoothstep(-0.025, 0.025, db - tube.w)));
}
mat3 rotY(float a){ float c = cos(a), s = sin(a); return mat3(c,0.,-s, 0.,1.,0., s,0.,c); }
mat3 rotX(float a){ float c = cos(a), s = sin(a); return mat3(1.,0.,0., 0.,c,s, 0.,-s,c); }

// Estudio oscuro con dos cajas de luz que giran despacio: los reflejos barren el tubo.
vec3 env(vec3 r){
  float up = r.y*0.5 + 0.5;
  vec3 c = mix(vec3(0.02,0.02,0.025), vec3(0.32,0.31,0.34), smoothstep(0.2, 1.0, up));
  float a = atan(r.x, r.z) + uTime*0.35;
  float box1 = smoothstep(0.55, 0.0, abs(sin(a*0.5 - 0.4))) * smoothstep(-0.25, 0.6, r.y) * 0.8;
  float box2 = smoothstep(0.16, 0.02, abs(sin(a*0.5 + 1.25))) * smoothstep(0.65, -0.1, abs(r.y - 0.1));
  float rim  = smoothstep(0.5, 1.0, -r.z) * 0.35;
  c += vec3(1.0, 0.99, 0.97)*box1*1.6 + vec3(0.92, 0.95, 1.0)*box2*1.1 + vec3(0.85,0.9,1.0)*rim;
  return c;
}
vec3 film(float x){
  // iridiscencia pastel: menta → cielo → lavanda → melocotón
  vec3 a = vec3(0.36,0.95,0.80), b = vec3(0.42,0.72,1.0), c = vec3(0.74,0.56,1.0), d = vec3(1.0,0.66,0.62);
  x = fract(x)*4.0;
  return x < 1.0 ? mix(a,b,x) : x < 2.0 ? mix(b,c,x-1.0) : x < 3.0 ? mix(c,d,x-2.0) : mix(d,a,x-3.0);
}

// Un rayo: color premultiplicado y cobertura. dminOut = lo más cerca que pasó (para el halo).
vec4 shadeRay(vec3 ro, vec3 rd, float fpx, out float dminOut, out float edgeOut){
  dminOut = 1e9; edgeOut = 0.0;
  vec3 inv = 1.0/rd; vec3 t0 = (uBMin - ro)*inv, t1 = (uBMax - ro)*inv;
  vec3 tlo = min(t0, t1), thi = max(t0, t1);
  float tin = max(max(tlo.x, tlo.y), tlo.z), tout = min(min(thi.x, thi.y), thi.z);
  if (tout < max(tin, 0.0)) return vec4(0.0);
  float t = max(tin, 0.0), dmin = 1e9, tmin = t; bool hit = false;
  vec4 tube = vec4(0.0); float s = 0.0;
  vec4 tubeMin = vec4(0.0); float sMin = 0.0;
  for (int i = 0; i < uSteps; i++){
    float d = mapX(ro + rd*t, tube, s);
    if (d < dmin){ dmin = d; tmin = t; tubeMin = tube; sMin = s; }
    if (d < 0.0004*t){ hit = true; break; }
    t += d * 0.9;
    if (t > tout) break;
  }
  dminOut = dmin;
  // Cobertura: dentro = 1; fuera, se desvanece en medio píxel (el resto del suavizado lo dan las submuestras).
  float cover = hit ? 1.0 : 1.0 - smoothstep(0.0, fpx*tmin, dmin);
  if (cover <= 0.0) return vec4(0.0);
  if (!hit){ t = tmin; tube = tubeMin; s = sMin; }
  vec3 p = ro + rd*t;
  vec3 n = nrmX(p, tube, s);
  vec3 v = -rd;
  float ndv = clamp(dot(n, v), 0.0, 1.0);
  edgeOut = hit ? 1.0 - ndv : 1.0;
  // Oclusión con una sola muestra (antes cuatro llamadas a map()).
  float occ = mix(0.55, 1.0, clamp(map1(p + n*0.09)/0.09, 0.0, 1.0));
  vec3 r = reflect(rd, n);
  float fres = 0.04 + 0.96*pow(1.0 - ndv, 5.0);
  vec3 ir = film(1.1*(1.0 - ndv) + 0.7*s + uHue + 0.06*sin(uTime*0.6));
  mat3 R = rotY(uYaw) * rotX(uPitch);
  vec3 L1 = normalize(R * vec3(-0.55, 0.65, 0.6));
  float dif = clamp(dot(n, L1), 0.0, 1.0);
  float wrap = clamp(dot(n, L1)*0.5 + 0.5, 0.0, 1.0);
  vec3 e = env(r);
  float hl = pow(clamp(dot(r, L1), 0.0, 1.0), 90.0);
  // Filo iridiscente más suave y más estrecho: el de antes se leía como un contorno dibujado («3D falso»).
  float edge = pow(1.0 - ndv, 3.2);
  vec3 baseA = mix(vec3(0.97, 0.96, 0.94), ir, 0.42);
  vec3 colA = baseA * (0.28 + 0.62*wrap*wrap + 0.2*dif) * mix(0.55, 1.0, occ);
  colA = mix(colA, e * mix(ir, vec3(1.0), 0.3), 0.6*fres);
  colA += max(e - 0.12, 0.0) * mix(ir, vec3(1.0), 0.45) * 0.6 + hl*1.1;
  colA += ir * edge * 0.55 * occ;
  vec3 colB = vec3(0.075, 0.07, 0.072) * (0.5 + 0.8*wrap) * occ;
  colB += e * mix(ir, vec3(1.0), 0.5) * (0.35 + 0.65*fres) * 1.15;
  colB += ir * edge * 0.6 * mix(0.6, 1.0, occ);
  colB += hl * 1.3;
  vec3 col = mix(colA, colB, uStyle);
  // Luz líquida que corre por el trazo: brilla justo detrás de la punta mientras se dibuja y, al completarse, una onda
  // de luz lo recorre de principio a fin.
  float sTr = min(s, 1.0);
  float em = uTip.w > 0.0 ? exp(-max(0.0, uDraw - sTr)*22.0) : 0.0;
  em += uSweep > -0.5 ? exp(-pow((sTr - uSweep)/0.06, 2.0)) * 0.9 : 0.0;
  col += mix(ir, vec3(1.0), 0.45) * em * 1.25;
  col = col / (1.0 + col*0.35);
  col = pow(col, vec3(0.92));
  return vec4(col*cover, cover);
}

void main(){
  float aspect = uRes.x/uRes.y;
  float px = 2.0/uRes.y;
  mat3 R = rotY(uYaw) * rotX(uPitch);
  vec3 ro = R * vec3(0.0, -0.06, 5.2);
  // Ancho de un píxel en el mundo por unidad de distancia.
  float fpx = px * uZoom / 5.2;
  vec2 uv = vUv * vec2(aspect, 1.0);
  float dmin, edg;
  vec4 c = shadeRay(ro, R * normalize(vec3(uv * uZoom, -5.2)), fpx, dmin, edg);
  // Halo suave alrededor (solo en la pantalla de carga).
  float glow = uGlow * exp(-dmin*9.0) * 0.55 * smoothstep(1.0, 0.6, abs(vUv.x)) * smoothstep(1.0, 0.75, abs(vUv.y));
  // Resplandor de la gota de la punta (la «tinta» de luz que va dibujando).
  if (uTip.w > 0.0){
    vec3 rd = R * normalize(vec3(uv * uZoom, -5.2));
    float dl = length(cross(uTip.xyz - ro, rd));
    float tg = exp(-dl*10.0) * 0.75 + exp(-dl*28.0) * 0.6;
    glow += tg;
  }
  outColor = vec4(c.rgb + vec3(0.85,0.88,1.0)*glow*(1.0 - c.a), min(1.0, max(c.a, glow)) );
}`;

export interface ClefView {
  yaw?: number; pitch?: number; zoom?: number; glow?: number; hue?: number; style?: number;
  /** Cuánto del trazo está dibujado 0-1 (sin él: entero), si se ve la gota de la punta, cuánto ha brotado la esfera
   *  final 0-1 (puede pasarse de 1: rebote) y la onda de luz que lo recorre (posición 0-1; sin ella, ninguna). */
  draw?: number; tip?: number; ball?: number; sweep?: number;
}

/** Dibuja la clave en un lienzo (normal u OffscreenCanvas). Devuelve null si no hay WebGL2. */
export function createClefRenderer(canvas: HTMLCanvasElement | OffscreenCanvas, preserve = false, thick = 1.3) {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: preserve }) as WebGL2RenderingContext | null;
  if (!gl) return null;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = (n: string) => gl.getUniformLocation(prog, n);
  const geo = clefGeometry(thick);
  gl.uniform4fv(U('uP'), geo.pts);
  gl.uniform4fv(U('uBall'), geo.ball);
  gl.uniform4fv(U('uGrp'), geo.groups);
  {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    const add = (x: number, y: number, z: number, r: number) => {
      [x, y, z].forEach((v, k) => { lo[k] = Math.min(lo[k]!, v - r); hi[k] = Math.max(hi[k]!, v + r); });
    };
    for (let i = 0; i < geo.pts.length; i += 4) add(geo.pts[i]!, geo.pts[i + 1]!, geo.pts[i + 2]!, geo.pts[i + 3]!);
    add(geo.ball[0]!, geo.ball[1]!, geo.ball[2]!, geo.ball[3]!);
    const pad = 0.32;
    gl.uniform3f(U('uBMin'), lo[0]! - pad, lo[1]! - pad, lo[2]! - pad);
    gl.uniform3f(U('uBMax'), hi[0]! + pad, hi[1]! + pad, hi[2]! + pad);
  }
  gl.uniform1i(U('uNG'), CLEF_SEGS / CLEF_GROUP);
  gl.uniform1i(U('uSteps'), 96);
  const uDraw = U('uDraw'), uTip = U('uTip'), uBallK = U('uBallK'), uSweep = U('uSweep');
  /** Punto del eje y radio en la posición s (0-1). */
  const at = (s: number): [number, number, number, number] => {
    const f = Math.max(0, Math.min(1, s)) * CLEF_SEGS;
    const i = Math.min(CLEF_SEGS - 1, Math.floor(f)), k = f - i;
    const P = geo.pts;
    const v = (j: number) => P[i * 4 + j]! + (P[(i + 1) * 4 + j]! - P[i * 4 + j]!) * k;
    return [v(0), v(1), v(2), v(3)];
  };
  const uRes = U('uRes'), uTime = U('uTime'), uYaw = U('uYaw'), uPitch = U('uPitch'), uZoom = U('uZoom'), uGlow = U('uGlow'), uHue = U('uHue'), uStyle = U('uStyle');
  return {
    draw(time: number, view: ClefView = {}) {
      const w = canvas.width, h = canvas.height;
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uRes, w, h);
      gl.uniform1f(uTime, time);
      gl.uniform1f(uYaw, view.yaw ?? 0);
      gl.uniform1f(uPitch, view.pitch ?? 0);
      gl.uniform1f(uZoom, view.zoom ?? 1.1);
      gl.uniform1f(uGlow, view.glow ?? 0);
      gl.uniform1f(uHue, view.hue ?? 0);
      gl.uniform1f(uStyle, view.style ?? 0);
      const draw = view.draw ?? 1;
      gl.uniform1f(uDraw, draw >= 1 ? 1.001 : draw);
      const tip = view.tip ?? 0;
      if (tip > 0 && draw > 0) {
        const [x, y, z, r] = at(draw);
        gl.uniform4f(uTip, x, y, z, r * (1.15 + 0.25 * tip) * Math.min(1, tip));
      } else gl.uniform4f(uTip, 0, 0, 0, 0);
      gl.uniform1f(uBallK, view.ball ?? (draw >= 1 ? 1 : 0));
      gl.uniform1f(uSweep, view.sweep ?? -1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    lose() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
