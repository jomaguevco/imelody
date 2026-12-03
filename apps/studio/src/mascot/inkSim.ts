/**
 * Tinta pastel en agua: simulación de fluidos de verdad dentro de Dyli (18-nov, elegido por el usuario: «tinta pastel
 * en agua»; antes: «sigue sin convencerme cómo se ve por dentro… tiene que verse como si fuera un líquido»).
 *
 * Es el método «Stable Fluids» (Jos Stam, 1999), el estándar para fluidos incompresibles en tiempo real, en la tarjeta
 * gráfica sobre una rejilla de 128×128 que cubre el interior de la gota:
 *  1. Fuerzas: empujones puntuales (reacciones, golpes de música, tocarlo), remolino (giro sólido hacia Ω), y
 *     flotabilidad de la tinta (aproximación de Boussinesq): la tinta es algo más densa que el agua, así que cuando la
 *     gota acelera o «pesa» (tristeza) la tinta se queda atrás o se hunde. (Una fuerza uniforme sola no movería nada:
 *     en un recipiente cerrado la presión la anula; por eso la inercia se nota a través de la densidad de la tinta.)
 *  2. Confinamiento de vorticidad (Fedkiw, Stam y Jensen, 2001): devuelve los remolinos pequeños que la rejilla
 *     difumina; es lo que hace que la tinta se enrosque como en un vaso de agua.
 *  3. Advección semilagrangiana de la velocidad y de la tinta (cada punto mira hacia atrás por la corriente).
 *  4. Proyección: se resuelve la presión (Jacobi) y se resta su gradiente → el agua no se comprime (divergencia 0).
 * Pared: un círculo (el cristal); fuera, la velocidad es 0.
 * Coste: ~30 pasadas de 16 mil píxeles por fotograma, una fracción de milisegundo.
 */
const N = 192;
/** El dominio cubre [-EXT, EXT] radios en x e y. */
export const INK_EXT = 1.15;

export interface InkSplat {
  /** Centro (radios, y arriba), radio (radios), velocidad que añade (radios/s) y color que añade (0-1). */
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  color?: [number, number, number];
}

export interface InkForces {
  /** Aceleración que siente la tinta (radios/s², y arriba): la de la ventana al revés + la gravedad de la emoción. */
  ax: number;
  ay: number;
  /** Remolino deseado (rad/s) y cuánto manda (0-1). */
  omega: number;
  spin: number;
  /** Agitación (ruido sin divergencia) 0-~1.5 y confinamiento de vorticidad. */
  stir: number;
  curl: number;
  /** Cuánto se conserva la tinta por segundo (0,9 = se aclara deprisa). */
  keep: number;
}

const VS = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vUv; out vec4 o;
uniform vec2 uTx;
const float EXT = ${INK_EXT.toFixed(3)};
vec2 P(vec2 uv){ return (uv - 0.5) * 2.0 * EXT; }
float wall(vec2 uv){ return smoothstep(1.0, 0.96, length(P(uv))); }
`;

const ADVECT = HEAD + `
uniform sampler2D uVel; uniform sampler2D uSrc; uniform float uDt; uniform float uKeep;
void main(){
  vec2 v = texture(uVel, vUv).xy;
  vec2 back = vUv - uDt * v / (2.0 * EXT);
  o = uKeep * texture(uSrc, back) * wall(vUv);
}`;

const FORCE = HEAD + `
uniform sampler2D uVel; uniform sampler2D uDye; uniform float uDt; uniform vec2 uAcc; uniform vec2 uSpin; uniform float uStir; uniform float uTime;
void main(){
  vec2 p = P(vUv);
  vec2 v = texture(uVel, vUv).xy;
  float rho = dot(texture(uDye, vUv).rgb, vec3(0.333));
  // flotabilidad de la tinta: siente la aceleración del recipiente al revés (y la «gravedad» de la emoción)
  v += uDt * uAcc * rho * 2.2;
  // remolino: tira hacia el giro sólido Ω × r
  v += uDt * uSpin.y * 2.5 * (uSpin.x * vec2(-p.y, p.x) - v);
  // agitación: un campo sin divergencia (rotacional de una función de corriente que viaja)
  float t = uTime;
  vec2 cn = vec2(0.0);
  cn += 0.9 * vec2(cos(2.3 * p.y + 1.7 * t) * 2.3, -cos(2.1 * p.x - 1.3 * t) * 2.1);
  cn += 0.6 * vec2(cos(3.7 * p.y - 2.1 * t + 1.0) * 3.7, -cos(3.3 * p.x + 1.9 * t + 2.0) * 3.3);
  v += uDt * uStir * 0.55 * cn;
  // viscosidad muy leve
  v *= exp(-uDt * 0.15);
  o = vec4(v * wall(vUv), 0.0, 1.0);
}`;

const SPLAT = HEAD + `
uniform sampler2D uSrc; uniform vec2 uPt; uniform float uR; uniform vec3 uVal;
void main(){
  vec2 d = P(vUv) - uPt;
  float g = exp(-dot(d, d) / (uR * uR));
  vec4 s = texture(uSrc, vUv);
  o = vec4(s.rgb + uVal * g, 1.0) * vec4(vec3(wall(vUv)), 1.0);
}`;

const CURL = HEAD + `
uniform sampler2D uVel;
void main(){
  float l = texture(uVel, vUv - vec2(uTx.x, 0.0)).y, r = texture(uVel, vUv + vec2(uTx.x, 0.0)).y;
  float b = texture(uVel, vUv - vec2(0.0, uTx.y)).x, t = texture(uVel, vUv + vec2(0.0, uTx.y)).x;
  o = vec4(0.5 * ((r - l) - (t - b)), 0.0, 0.0, 1.0);
}`;

const VORT = HEAD + `
uniform sampler2D uVel; uniform sampler2D uCurl; uniform float uDt; uniform float uAmt;
void main(){
  float l = texture(uCurl, vUv - vec2(uTx.x, 0.0)).x, r = texture(uCurl, vUv + vec2(uTx.x, 0.0)).x;
  float b = texture(uCurl, vUv - vec2(0.0, uTx.y)).x, t = texture(uCurl, vUv + vec2(0.0, uTx.y)).x;
  float c = texture(uCurl, vUv).x;
  vec2 f = 0.5 * vec2(abs(t) - abs(b), abs(r) - abs(l));
  f /= length(f) + 1e-4;
  f *= uAmt * c * vec2(1.0, -1.0);
  vec2 v = texture(uVel, vUv).xy + f * uDt;
  o = vec4(v * wall(vUv), 0.0, 1.0);
}`;

const DIV = HEAD + `
uniform sampler2D uVel;
void main(){
  float l = texture(uVel, vUv - vec2(uTx.x, 0.0)).x, r = texture(uVel, vUv + vec2(uTx.x, 0.0)).x;
  float b = texture(uVel, vUv - vec2(0.0, uTx.y)).y, t = texture(uVel, vUv + vec2(0.0, uTx.y)).y;
  o = vec4(0.5 * (r - l + t - b), 0.0, 0.0, 1.0);
}`;

const JACOBI = HEAD + `
uniform sampler2D uP; uniform sampler2D uDiv;
void main(){
  float l = texture(uP, vUv - vec2(uTx.x, 0.0)).x, r = texture(uP, vUv + vec2(uTx.x, 0.0)).x;
  float b = texture(uP, vUv - vec2(0.0, uTx.y)).x, t = texture(uP, vUv + vec2(0.0, uTx.y)).x;
  o = vec4((l + r + b + t - texture(uDiv, vUv).x) * 0.25, 0.0, 0.0, 1.0);
}`;

const GRAD = HEAD + `
uniform sampler2D uP; uniform sampler2D uVel;
void main(){
  float l = texture(uP, vUv - vec2(uTx.x, 0.0)).x, r = texture(uP, vUv + vec2(uTx.x, 0.0)).x;
  float b = texture(uP, vUv - vec2(0.0, uTx.y)).x, t = texture(uP, vUv + vec2(0.0, uTx.y)).x;
  vec2 v = texture(uVel, vUv).xy - 0.5 * vec2(r - l, t - b);
  o = vec4(v * wall(vUv), 0.0, 1.0);
}`;

type Prog = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
type Target = { tex: WebGLTexture; fb: WebGLFramebuffer };
type Pair = { read: Target; write: Target; swap(): void };

export class InkSim {
  readonly ok: boolean = false;
  private gl: WebGL2RenderingContext;
  private progs: Record<string, Prog> = {};
  private vel!: Pair;
  private dye!: Pair;
  private pres!: Pair;
  private div!: Target;
  private curl!: Target;
  private time = 0;
  private pending: InkSplat[] = [];

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    // Texturas de coma flotante en las que se pueda pintar (casi todas las tarjetas con WebGL 2).
    if (!gl.getExtension('EXT_color_buffer_float')) return;
    gl.getExtension('OES_texture_float_linear');
    const vs = this.shader(gl.VERTEX_SHADER, VS);
    const srcs: Record<string, string> = { advect: ADVECT, force: FORCE, splat: SPLAT, curl: CURL, vort: VORT, div: DIV, jacobi: JACOBI, grad: GRAD };
    for (const [k, src] of Object.entries(srcs)) {
      const p = gl.createProgram()!;
      gl.attachShader(p, vs);
      gl.attachShader(p, this.shader(gl.FRAGMENT_SHADER, src));
      gl.bindAttribLocation(p, 0, 'aPos');
      gl.linkProgram(p);
      this.progs[k] = { p, u: {} };
    }
    const mk = (): Target => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, N, N, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return { tex, fb };
    };
    const pair = (): Pair => {
      const o = { read: mk(), write: mk(), swap() { const t = o.read; o.read = o.write; o.write = t; } };
      return o;
    };
    this.vel = pair();
    this.dye = pair();
    this.pres = pair();
    this.div = mk();
    this.curl = mk();
    const okFb = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    (this as { ok: boolean }).ok = okFb;
  }

  private shader(type: number, src: string): WebGLShader {
    const s = this.gl.createShader(type)!;
    this.gl.shaderSource(s, src);
    this.gl.compileShader(s);
    return s;
  }

  /** ¿Ya compilaron todos los programas? (compilación en paralelo: no bloquea) */
  ready(par: { COMPLETION_STATUS_KHR: number } | null): boolean {
    const gl = this.gl;
    for (const pr of Object.values(this.progs)) {
      if (par && !gl.getProgramParameter(pr.p, par.COMPLETION_STATUS_KHR)) return false;
      if (!gl.getProgramParameter(pr.p, gl.LINK_STATUS)) {
        console.warn('Lyra tinta:', gl.getProgramInfoLog(pr.p));
        (this as { ok: boolean }).ok = false;
        return false;
      }
    }
    return true;
  }

  splat(s: InkSplat): void {
    if (this.pending.length < 24) this.pending.push(s);
  }

  get dyeTexture(): WebGLTexture | null {
    return this.ok ? this.dye.read.tex : null;
  }

  private use(name: string): Prog {
    const pr = this.progs[name]!;
    this.gl.useProgram(pr.p);
    return pr;
  }
  private U(pr: Prog, n: string): WebGLUniformLocation | null {
    if (!(n in pr.u)) pr.u[n] = this.gl.getUniformLocation(pr.p, n);
    return pr.u[n]!;
  }
  private tex(pr: Prog, n: string, t: WebGLTexture, unit: number): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.uniform1i(this.U(pr, n), unit);
  }
  private draw(target: Target): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  step(dt: number, f: InkForces): void {
    if (!this.ok) return;
    const gl = this.gl;
    dt = Math.min(dt, 1 / 30);
    this.time += dt;
    gl.viewport(0, 0, N, N);
    gl.disable(gl.BLEND);
    const tx = 1 / N;
    const setTx = (pr: Prog) => gl.uniform2f(this.U(pr, 'uTx'), tx, tx);

    // Empujones y gotas de tinta.
    for (const s of this.pending) {
      let pr = this.use('splat');
      setTx(pr);
      this.tex(pr, 'uSrc', this.vel.read.tex, 0);
      gl.uniform2f(this.U(pr, 'uPt'), s.x, s.y);
      gl.uniform1f(this.U(pr, 'uR'), s.r);
      gl.uniform3f(this.U(pr, 'uVal'), s.vx, s.vy, 0);
      this.draw(this.vel.write);
      this.vel.swap();
      if (s.color) {
        pr = this.use('splat');
        this.tex(pr, 'uSrc', this.dye.read.tex, 0);
        gl.uniform2f(this.U(pr, 'uPt'), s.x, s.y);
        gl.uniform1f(this.U(pr, 'uR'), s.r * 0.8);
        gl.uniform3f(this.U(pr, 'uVal'), s.color[0], s.color[1], s.color[2]);
        this.draw(this.dye.write);
        this.dye.swap();
      }
    }
    this.pending.length = 0;

    // Fuerzas.
    let pr = this.use('force');
    setTx(pr);
    this.tex(pr, 'uVel', this.vel.read.tex, 0);
    this.tex(pr, 'uDye', this.dye.read.tex, 1);
    gl.uniform1f(this.U(pr, 'uDt'), dt);
    gl.uniform2f(this.U(pr, 'uAcc'), f.ax, f.ay);
    gl.uniform2f(this.U(pr, 'uSpin'), f.omega, f.spin);
    gl.uniform1f(this.U(pr, 'uStir'), f.stir);
    gl.uniform1f(this.U(pr, 'uTime'), this.time);
    this.draw(this.vel.write);
    this.vel.swap();

    // Confinamiento de vorticidad.
    pr = this.use('curl');
    setTx(pr);
    this.tex(pr, 'uVel', this.vel.read.tex, 0);
    this.draw(this.curl);
    pr = this.use('vort');
    setTx(pr);
    this.tex(pr, 'uVel', this.vel.read.tex, 0);
    this.tex(pr, 'uCurl', this.curl.tex, 1);
    gl.uniform1f(this.U(pr, 'uDt'), dt);
    gl.uniform1f(this.U(pr, 'uAmt'), f.curl);
    this.draw(this.vel.write);
    this.vel.swap();

    // Proyección (sin compresión).
    pr = this.use('div');
    setTx(pr);
    this.tex(pr, 'uVel', this.vel.read.tex, 0);
    this.draw(this.div);
    pr = this.use('jacobi');
    setTx(pr);
    this.tex(pr, 'uDiv', this.div.tex, 1);
    for (let i = 0; i < 18; i++) {
      this.tex(pr, 'uP', this.pres.read.tex, 0);
      this.draw(this.pres.write);
      this.pres.swap();
    }
    pr = this.use('grad');
    setTx(pr);
    this.tex(pr, 'uP', this.pres.read.tex, 0);
    this.tex(pr, 'uVel', this.vel.read.tex, 1);
    this.draw(this.vel.write);
    this.vel.swap();

    // Advección: velocidad y tinta.
    pr = this.use('advect');
    setTx(pr);
    this.tex(pr, 'uVel', this.vel.read.tex, 0);
    this.tex(pr, 'uSrc', this.vel.read.tex, 1);
    gl.uniform1f(this.U(pr, 'uDt'), dt);
    gl.uniform1f(this.U(pr, 'uKeep'), 1);
    this.draw(this.vel.write);
    this.vel.swap();
    this.tex(pr, 'uVel', this.vel.read.tex, 0);
    this.tex(pr, 'uSrc', this.dye.read.tex, 1);
    gl.uniform1f(this.U(pr, 'uKeep'), Math.pow(f.keep, dt));
    this.draw(this.dye.write);
    this.dye.swap();

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    /* el contexto se pierde entero con el orbe */
  }
}
