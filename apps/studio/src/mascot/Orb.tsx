/**
 * Dyli, el orbe sonoro (18-nov). Lee el mismo estado que el pollito (mascot store + getState) y lo traduce a luz:
 * - reposo: respira, tres ondas suaves;   - habla/canta: las ondas siguen su voz (mascot.beakOpen);
 * - escucha: siete barras con el nivel;   - piensa (o la app está ocupada): un arco que orbita;
 * - afinador: las ondas suben (alta) o bajan (baja) con tinte cálido/frío; afinada: brillo menta;
 * - metrónomo: late en cada pulso;        - duerme: se apaga y respira despacio;
 * - reacciones: celebrar (brillo y rebote), sorpresa (onda), duda (las ondas se inclinan), tristeza/llanto (azul,
 *   apagado, ondas caídas), cariño (rosa, doble latido), mareo (las ondas giran), emoción/risa (rebotes), enfado
 *   (rojo y ondas temblorosas).
 * Con el karaoke o el piano en marcha (mascot.focused) pinta a ~15 fps para no quitarles fotogramas.
 */
import { useEffect, useRef } from 'react';
import { EYES_REST, FLUID_REST, OIL_DEFAULT, createOrbGL, type OrbEyes, type OrbFluid, type OrbParams } from './orbGL';
import { FLUID_MOODS, blendFluid, type FluidMood } from './fluidMoods';
import { SOFT_REST, SoftBody, type SoftLook } from './softBody';
import { dropsState } from './drops';
import { GlobeLiquid } from './liquid';
import { hearMusic, musicEar, startMusicEar } from './musicEar';
import { winMotion } from './desk/useDrift';
import { PROP_GEOM, dyliActivity, orbFace, strumState } from './desk/activities';
import { type DyliSkin, SKIN_PALETTE, getDyliSkin, onDyliSkin } from './skin';
import { type MascotReaction, type MascotState, mascot } from './store';

type Tint = [number, number, number];
const WARM: Tint = [1, 0.62, 0.36];
const COOL: Tint = [0.45, 0.66, 1];
const MINT: Tint = [0.5, 1, 0.8];
const BLUE: Tint = [0.42, 0.58, 1];
const PINK: Tint = [1, 0.5, 0.72];
const RED: Tint = [1, 0.28, 0.24];
const GOLD: Tint = [1, 0.86, 0.5];

export interface OrbProps {
  size?: number;
  getState: () => MascotState;
  beats?: boolean;
  onClick?: () => void;
  className?: string;
  title?: string;
  /** Tranquilo: sin «pensando» ni reacciones. */
  calm?: boolean;
  /** Variante fija (vistas previas); sin ella, la elegida. */
  skin?: DyliSkin;
  /** Quieto: un solo fotograma (p. ej. mientras cantas en el karaoke). */
  still?: boolean;
}

const approach = (cur: number, target: number, rate: number, dt: number) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

// ---------- Animación de acciones (19-nov: «las animaciones de sus emociones no me convencen») ----------
// Principios: anticipación antes de cada salto, estirar al subir / aplastar al caer, rebote amortiguado al aterrizar,
// resortes con sobreimpulso (los ojos «llegan» y se pasan un poco) y acción secundaria (los ojos se retrasan al moverse).
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const easeOut = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
const easeInOut = (x: number) => {
  const u = clamp01(x);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
};
/** Oscilación amortiguada que empieza en t0 (sobreimpulsos y rebotes). */
const ring = (t: number, t0: number, hz: number, decay: number) => (t < t0 ? 0 : Math.exp(-(t - t0) * decay) * Math.sin((t - t0) * hz * Math.PI * 2));
/** Un salto: anticipación (se agacha), vuelo (sube estirado, baja), aterrizaje (se aplasta y rebota). y en radios. */
function jump(t: number, t0: number, dur: number, h: number): { y: number; sq: number } {
  const ant = 0.13;
  if (t < t0 - ant) return { y: 0, sq: 0 };
  if (t < t0) return { y: 0, sq: -0.13 * easeOut((t - (t0 - ant)) / ant) };
  if (t < t0 + dur) {
    const u = (t - t0) / dur;
    return { y: h * 4 * u * (1 - u), sq: 0.13 * (1 - 2 * u) };
  }
  return { y: 0, sq: -0.12 * Math.exp(-(t - t0 - dur) * 9) * Math.cos((t - t0 - dur) * 22) };
}
/** Muelle de segundo orden (los ojos llegan con un pequeño sobreimpulso). */
function spring(st: { v: number }, cur: number, target: number, k: number, c: number, dt: number) {
  const h = Math.min(dt, 1 / 60);
  let x = cur;
  for (let left = dt; left > 1e-6; left -= h) {
    const d = Math.min(h, left);
    st.v += ((target - x) * k - st.v * c) * d;
    x += st.v * d;
  }
  return x;
}

export function Orb({ size = 72, getState, beats = true, onClick, className, title, calm = false, skin, still = false }: OrbProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(getState);
  stateRef.current = getState;
  const skinRef = useRef(skin);
  skinRef.current = skin;
  const pokeRef = useRef(-1);
  const hoverRef = useRef(false);
  // Agarre del slime: dónde lo cogiste (radios desde el centro de la caja, y hacia arriba) y si lo sigues sujetando.
  const grabRef = useRef({ on: false, down: false, downX: 0, downY: 0, gx: 0, gy: 0 });
  const fluidRef = useRef<OrbFluid>({ ...FLUID_REST });
  const isDesk = typeof document !== 'undefined' && document.documentElement.classList.contains('dyli-window');
  // En el escritorio el lienzo es más grande que la caja: la estela del cuerpo y el slime caben sin cortarse.
  const room = still ? 1 : isDesk ? 6 : 1.6;
  // En el escritorio el lienzo es ANCHO (sus opciones salen en una fila a un lado) y de alto normal.
  const roomX = isDesk && !still ? 11 : room;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(room > 2 ? 1.25 : 2, window.devicePixelRatio || 1);
    // En el escritorio el lienzo es más grande que la caja (room): el cuerpo se queda atrás al moverse y el hilo del
    // slime se estira sin cortarse en el borde. La caja (y el diseño de alrededor) no cambia.
    const S = Math.round(size * roomX * dpr);
    const SY = Math.round(size * room * dpr);
    canvas.width = S;
    canvas.height = SY;
    // (19-nov: también quieto lleva su tinta pastel: «tiene que verse como en el escritorio» en el karaoke)
    const gl = createOrbGL(canvas, false, { ink: true });
    const ctx2d = gl ? null : canvas.getContext('2d');
    let palette = SKIN_PALETTE[skinRef.current ?? getDyliSkin()];
    const offSkin = onDyliSkin(() => {
      palette = SKIN_PALETTE[skinRef.current ?? getDyliSkin()];
    });

    const a = {
      wave: 0.14, speed: 1.2, shift: 0, tilt: 0, barsAmt: 0, bars: [0, 0, 0, 0, 0, 0, 0], think: 0,
      tint: [1, 1, 1] as Tint, tintAmt: 0, glow: 0, dim: 0, halo: 1, jitter: 0, pulse: 0, speak: 0, phase: 0,
      lastBeat: mascot.beatAt, lastReact: mascot.reaction?.at ?? 0, react: null as null | { kind: MascotReaction; at: number },
      lastDraw: 0, last: performance.now(), lastActive: performance.now(),
    };
    const p: OrbParams = {
      size: S, sizeY: SY, cx: S / 2, cy: SY / 2, R: size * dpr * 0.36, time: 0, sx: 1, sy: 1, wave: 0, waveSpeed: 1, shift: 0, tiltLine: 0, barsAmt: 0,
      bars: a.bars, think: 0, tint: a.tint, tintAmt: 0, glow: 0, dim: 0, halo: 1, ripple: -1, jitter: 0, palette,
      eyes: { ...EYES_REST },
    };
    // Ojos: estado suavizado + su «vida» propia (parpadeos, miradas, seguir el ratón).
    const e: OrbEyes = { ...EYES_REST };
    const life = {
      nextBlink: performance.now() + 1500 + Math.random() * 2500, blinkAt: -1, double: false,
      nextLook: performance.now() + 800, lookX: 0, lookY: 0, talkHold: 0,
      curiousAt: -1, nextCurious: performance.now() + 9000 + Math.random() * 9000,
    };
    const pointer = { x: 0, y: 0, at: -1e9 };
    const body = { y: 0, vy: 0, x: 0, sq: 0, sc: 0 };
    // Líquido: aspecto mezclado hacia la emoción del momento + velocidad de la ventana en la pantalla (en el escritorio
    // Dyli pasea: la gota se estira hacia atrás al moverse y tiembla al pararse).
    const grab = grabRef.current;
    const fluid: OrbFluid = { ...FLUID_REST, c1: [...FLUID_REST.c1], c2: [...FLUID_REST.c2] };
    fluidRef.current = fluid;
    const win = { x: window.screenX, y: window.screenY, vx: 0, vy: 0 };
    // Slime: el cuerpo se queda atrás cuando la ventana se mueve (muelle con rebote) y, si lo agarras, un hilo elástico
    // lo une al punto que sujetas. lag en radios (y hacia arriba).
    const slime = { lx: 0, ly: 0, vx: 0, vy: 0, amt: 0, menuAt: 0, menu: false };
    // En el escritorio Dyli es una gota de agua de verdad (cuerpo blando con presión e inercia).
    const soft = room > 1 ? new SoftBody() : null;
    const dropAnim = { list: [] as NonNullable<OrbParams["drops"]>, busy: false };
    let lastPoke = -1;
    let pokeTimes: number[] = [];
    const trailBuf = new Float32Array(48);
    // Salpicadura al caer en la barra de tareas: trocitos de su cuerpo que saltan y vuelven como atraídos por un imán.
    type Bit = { x: number; y: number; vx: number; vy: number; r: number; r0: number; born: number; delay: number; flat: number; wob: number; pinch: number; merge: number };
    const splash = { lastLand: winMotion.landAt, list: [] as Bit[], px: winMotion.x, py: winMotion.y, shedAt: 0 };
    // Objetos de su líquido (gafas, libro, guitarra) y notas que flotan.
    const prop = { glasses: 0, book: 0, guitar: 0, notes: [] as { x: number; y: number; s: number; a: number; vx: number; born: number }[], noteAt: 0 };
    const look: SoftLook = { ...SOFT_REST };
    const acc = { pvx: 0, pvy: 0, ax: 0, ay: 0 };
    // Globo de nieve: líquido con purpurina dentro (liquid.ts). Solo en el Dyli vivo (los retratos van quietos).
    const liquid = still ? null : new GlobeLiquid();
    const dance = { dir: 1, at: -1e9 };
    let strumAt = -1e9;
    // un paso de baile: bota, cambia de lado e inyecta color
    let danceStep = 0;
    const danceBeat = (tm: number) => {
      soft?.thump(1.1);
      dance.dir = -dance.dir;
      dance.at = tm;
      const P = inkPal();
      const col = P[1 + (danceStep++ % 3)]!;
      ink(dance.dir * 0.35, -0.55, 0.2, dance.dir * 2.2, 3, col, 0.65);
    };
    // inyecciones de color escalonadas (ráfagas que siguen llegando durante la emoción)
    const inkLater: { at: number; x: number; y: number; r: number; vx: number; vy: number; col: readonly number[]; k: number }[] = [];
    const burstSeq = (tm: number, n: number, gap: number, fn: (i: number) => { x: number; y: number; r: number; vx: number; vy: number; col: readonly number[]; k: number }) => {
      for (let i = 0; i < n; i++) inkLater.push({ at: tm + i * gap, ...fn(i) });
    };
    let floorCur = -1.06;
    let wasAsleep = false;
    let fallHold = -1e9;
    let wingPhase = 0;
    const menuAnchor = { on: false, x: 0, y: 0 };
    const liq = { prevBodyVy: 0, lastKick: musicEar.kickAt, audPhase: 0, bass: 0, high: 0, music: 0, lovePulse: 0 };
    if (!still) startMusicEar();
    // ---- Tinta en agua (inkSim.ts): gotas de color y empujones ----
    const inkPal = () => palette.oil ?? OIL_DEFAULT;
    const inkCol = (c: readonly number[], k = 0.5): [number, number, number] => [c[0]! * k, c[1]! * k, c[2]! * k];
    const ink = (x: number, y: number, r: number, vx: number, vy: number, col?: readonly number[], k = 0.5) =>
      gl?.ink?.splat({ x, y, r, vx, vy, color: col ? inkCol(col, k) : undefined });
    const inkState = { nextFeed: performance.now() + 300, feedI: 0, lastSpeakSplat: 0 };
    // Al nacer, unas gotas de tinta caen y se abren (para que no empiece vacío).
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.4;
      ink(Math.cos(a) * 0.45, Math.sin(a) * 0.45, 0.32, -Math.sin(a) * 1.2, Math.cos(a) * 1.2, (palette.oil ?? OIL_DEFAULT)[1 + (i % 3)]!, 0.75);
    }
    const sp = { lx: { v: 0 }, ly: { v: 0 }, size: { v: 0 }, tilt: { v: 0 }, heart: { v: 0 } };
    let rect = canvas.getBoundingClientRect();
    let rectAt = performance.now();
    const onMove = (ev: PointerEvent) => {
      pointer.x = ev.clientX;
      pointer.y = ev.clientY;
      pointer.at = performance.now();
      // Solo se «agarra» si de verdad arrastras (más de 5 px); un clic ya no estira el borde hacia el puntero.
      const g = grabRef.current;
      if (g.down && !g.on && Math.hypot(ev.clientX - g.downX, ev.clientY - g.downY) > 5) g.on = true;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    const onUp = () => {
      grabRef.current.down = false;
      if (!grabRef.current.on) return;
      grabRef.current.on = false;
      fluidRef.current.wob += 0.05; // al soltarlo, tiembla como gelatina
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);

    let raf = 0;
    const frame = (now: number) => {
      raf = still ? 0 : requestAnimationFrame(frame);
      // Ritmo (18-nov: «maximiza los fps»): un fotograma por cada refresco de la pantalla (60/120/144 Hz); el sombreador
      // cuesta ~0,3 ms. Solo con el karaoke o el piano en marcha se queda en ~30 para no quitarles fotogramas.
      if (mascot.focused && now - a.lastDraw < 30) return;
      // Escondido (se fue a la app, o en la app está en el escritorio): no pinta ni simula.
      if (!still && winMotion.hidden) { a.last = now; return; }
      a.lastDraw = now;
      // Quieto: un solo fotograma, ya en su estado final.
      const dt = still ? 10 : Math.min(0.1, (now - a.last) / 1000);
      a.last = now;
      const t = now / 1000;
      const s = stateRef.current();
      const mood = s.mood;
      const busy = !calm && mascot.busy;

      // Reacción nueva.
      if (!calm && mascot.reaction && mascot.reaction.at > a.lastReact) {
        a.lastReact = mascot.reaction.at;
        a.react = { ...mascot.reaction };
        if (a.react.kind === 'surprise') pokeRef.current = now;
        // El líquido de dentro se agita como un globo de nieve según la emoción.
        if (liquid) {
          const L = liquid;
          switch (a.react.kind) {
            case 'celebrate': L.spin(4.5); L.shake(0.7, 1.5); break;
            case 'excited': L.spin(2.5); L.shake(0.8, 1.1); break;
            case 'laugh': L.shake(0.6, 0.7); break;
            case 'angry': L.shake(1.5, 0.4); break;
            case 'surprise': L.burst(1.8); L.shake(0.6); break;
            case 'sad': case 'cry': L.omega *= 0.3; L.shake(0.15); break;
            case 'love': L.burst(0.5); L.spin(1.2); break;
            case 'dizzy': L.spin(8.5); L.shake(0.4); break;
            case 'question': L.spin(-1.8); break;
            default: L.shake(0.4, 0.4);
          }
          // La tinta: cada emoción echa su color y lo mueve a su manera (como agitar un vaso con tinta).
          const P = inkPal();
          const fc1 = FLUID_MOODS[({ celebrate: 'celebrate', excited: 'celebrate', laugh: 'happy', angry: 'angry', surprise: 'surprise', sad: 'sad', cry: 'sad', love: 'love', dizzy: 'dizzy', question: 'question' } as Record<string, FluidMood>)[a.react.kind] ?? 'rest'];
          // ráfagas que siguen llegando (más vida que una sola gota)
          const kind0 = a.react.kind;
          if (kind0 === 'celebrate' || kind0 === 'laugh' || kind0 === 'excited') burstSeq(now + 350, 3, 330, (i) => ({ x: (i - 1) * 0.5, y: -0.6, r: 0.18, vx: (i - 1) * 1.5, vy: 3.5, col: P[1 + (i % 3)]!, k: 0.7 }));
          if (kind0 === 'angry') burstSeq(now + 250, 4, 260, () => ({ x: (Math.random() - 0.5) * 0.9, y: (Math.random() - 0.5) * 0.9, r: 0.2, vx: (Math.random() - 0.5) * 7, vy: (Math.random() - 0.5) * 7, col: fc1.c1, k: 0.85 }));
          if (kind0 === 'dizzy') burstSeq(now + 150, 6, 220, (i) => { const an = i * 1.05; return { x: Math.cos(an) * 0.55, y: Math.sin(an) * 0.55, r: 0.18, vx: -Math.sin(an) * 4, vy: Math.cos(an) * 4, col: P[1 + (i % 3)]!, k: 0.7 }; });
          if (kind0 === 'love') burstSeq(now + 500, 3, 500, () => ({ x: 0, y: 0, r: 0.32, vx: 0, vy: 0, col: [1, 0.55, 0.75], k: 0.75 }));
          if (kind0 === 'sad' || kind0 === 'cry') burstSeq(now + 400, 3, 600, (i) => ({ x: (i - 1) * 0.35, y: 0.6, r: 0.2, vx: 0, vy: -1.4, col: [0.45, 0.6, 1], k: 0.6 }));
          if (kind0 === 'fear') burstSeq(now, 3, 160, (i) => ({ x: (i - 1) * 0.3, y: 0.1, r: 0.15, vx: (i - 1) * 4, vy: -2, col: [0.8, 0.92, 1], k: 0.75 }));
          if (kind0 === 'bored') burstSeq(now + 300, 2, 1400, (i) => ({ x: i ? 0.3 : -0.3, y: -0.2, r: 0.3, vx: 0, vy: 0.4, col: [0.6, 0.6, 0.66], k: 0.4 }));
          if (kind0 === 'curious') burstSeq(now + 100, 4, 180, (i) => { const an = i * 1.57 + 0.4; return { x: Math.cos(an) * 0.3, y: Math.sin(an) * 0.3, r: 0.12, vx: Math.cos(an) * 3, vy: Math.sin(an) * 3, col: i % 2 ? [0.55, 1, 0.9] : [0.7, 0.85, 1], k: 0.75 }; });
          if (kind0 === 'annoyed') burstSeq(now + 100, 2, 300, (i) => ({ x: i ? 0.4 : -0.4, y: 0, r: 0.25, vx: i ? -2 : 2, vy: 0.5, col: [0.62, 0.55, 0.78], k: 0.6 }));
          switch (a.react.kind) {
            case 'celebrate': case 'excited':
              for (let i = 0; i < 5; i++) { const x = -0.6 + i * 0.3; ink(x, -0.55, 0.22, (Math.random() - 0.5) * 2, 3.2 + Math.random() * 1.5, i % 2 ? fc1.c1 : fc1.c2, 0.7); }
              break;
            case 'laugh':
              for (let i = 0; i < 3; i++) ink((i - 1) * 0.4, -0.5, 0.2, 0, 2.2, P[1 + i]!, 0.5);
              break;
            case 'angry':
              for (let i = 0; i < 5; i++) ink((Math.random() - 0.5) * 1.1, (Math.random() - 0.5) * 1.1, 0.2, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, i % 2 ? fc1.c1 : fc1.c2, 0.8);
              break;
            case 'surprise':
              for (let i = 0; i < 6; i++) { const an = (i / 6) * Math.PI * 2; ink(Math.cos(an) * 0.15, Math.sin(an) * 0.15, 0.16, Math.cos(an) * 4, Math.sin(an) * 4, i % 2 ? fc1.c1 : fc1.c2, 0.7); }
              break;
            case 'sad': case 'cry':
              ink(0, 0.55, 0.3, 0, -1.6, fc1.c1, 0.7);
              ink(0.3, 0.6, 0.2, 0, -1.2, fc1.c2, 0.5);
              break;
            case 'love':
              ink(0, 0, 0.3, 0, 0, fc1.c1, 0.8);
              break;
            case 'dizzy':
              for (let i = 0; i < 3; i++) { const an = (i / 3) * Math.PI * 2; ink(Math.cos(an) * 0.5, Math.sin(an) * 0.5, 0.22, -Math.sin(an) * 3, Math.cos(an) * 3, P[1 + i]!, 0.6); }
              break;
            default:
              ink((Math.random() - 0.5) * 0.6, 0.3, 0.22, 0, -1.2, fc1.c1, 0.5);
          }
        }
      }
      const rk = a.react;
      const re = rk ? (now - rk.at) / 1000 : 99;
      const rIs = (k: MascotReaction, dur: number) => rk?.kind === k && re < dur;
      const fade = (dur: number) => Math.max(0, 1 - re / dur);

      // Pulso del metrónomo y del cariño.
      if (beats && mascot.beatAt > a.lastBeat) {
        a.lastBeat = mascot.beatAt;
        a.pulse = mascot.accent ? 1 : 0.6;
      }
      // Cariño: latido doble (lub-dub).
      if (rIs('love', 2.0)) { const ph = re % 0.85; if (a.pulse < 0.5 && (ph < 0.04 || (ph > 0.2 && ph < 0.24))) a.pulse = ph < 0.1 ? 1 : 0.7; }
      a.pulse *= Math.exp(-dt * 7);

      // Voz: lo que dice (o canta) mueve las ondas.
      // Solo su voz HABLADA funde los ojos en la onda. Los sonidos de las reacciones (píos) antes también lo hacían y,
      // al reaccionar, los ojos desaparecían en una raya (18-nov: «que las emociones no tengan esa línea… no
      // desaparezcas sus ojos»): ahora esos sonidos agitan el líquido de dentro.
      const voice = mascot.speaking > 0.02 ? Math.min(1, mascot.speaking * 1.6) : 0;
      const peep = voice ? 0 : mascot.beakOpen(now);
      a.speak = voice > a.speak ? approach(a.speak, voice, 30, dt) : approach(a.speak, voice, 8, dt);

      // Objetivos por estado.
      let wave = 0.14, speed = 1.3, shift = 0, tilt = 0, barsAmt = 0, think = 0, glow = 0, dim = 0, jitter = 0;
      let tint: Tint = [1, 1, 1], tintAmt = 0;
      if (mood === 'sleep') { wave = 0.03; speed = 0.4; dim = 0.55; }
      if (mood === 'happy') { wave = 0.3; speed = 2.2; glow = 0.25; }
      if (mood === 'listening') { barsAmt = 1; speed = 3; }
      if (mood === 'thinking' && !calm) { think = 1; wave = 0.1; }
      if (busy) think = Math.max(think, 0.8);
      if (mood === 'sharp' || mood === 'flat') {
        const l = Math.max(-1, Math.min(1, s.lean || (mood === 'sharp' ? 0.5 : -0.5)));
        shift = l; wave = 0.22; speed = 2.5;
        tint = l > 0 ? WARM : COOL; tintAmt = 0.25 + 0.3 * Math.abs(l);
      }
      if (mood === 'tuned') { tint = MINT; tintAmt = 0.4; glow = 0.75; wave = 0.2; speed = 1.6; }
      // Reacciones encima.
      if (rIs('celebrate', 2.1)) { glow = Math.max(glow, (0.5 + 0.5 * Math.max(0, Math.sin(re * 9))) * fade(2.1)); tint = GOLD; tintAmt = Math.max(tintAmt, 0.4 * fade(2.1)); }
      if (rIs('sad', 3.2) || rIs('cry', 3.8)) { const d = rk!.kind === 'cry' ? 3.8 : 3.2; const f = Math.min(easeOut(re / 0.8), 1 - easeInOut((re - d + 0.8) / 0.8)); tint = BLUE; tintAmt = Math.max(tintAmt, 0.5 * f); dim = Math.max(dim, 0.3 * f); }
      if (rIs('love', 2.6)) { const f = 1 - easeInOut((re - 2.0) / 0.6); tint = PINK; tintAmt = Math.max(tintAmt, 0.5 * f); glow = Math.max(glow, (0.25 + 0.5 * a.pulse) * f); }
      if (rIs('fear', 2.2)) { const f = Math.min(easeOut(re / 0.1), 1 - easeInOut((re - 1.6) / 0.6)); tint = [0.75, 0.88, 1]; tintAmt = Math.max(tintAmt, 0.5 * f); dim = Math.max(dim, -0.2 * f); }
      if (rIs('bored', 4.5)) { const f = Math.min(easeOut(re / 0.6), 1 - easeInOut((re - 3.8) / 0.7)); tint = [0.62, 0.62, 0.66]; tintAmt = Math.max(tintAmt, 0.45 * f); dim = Math.max(dim, 0.2 * f); }
      if (rIs('curious', 2.6)) { const f = Math.min(easeOut(re / 0.3), 1 - easeInOut((re - 2.0) / 0.6)); tint = [0.55, 1, 0.9]; tintAmt = Math.max(tintAmt, 0.35 * f); glow = Math.max(glow, 0.35 * f); }
      if (rIs('annoyed', 2.4)) { const f = Math.min(easeOut(re / 0.2), 1 - easeInOut((re - 1.8) / 0.6)); tint = [0.62, 0.55, 0.8]; tintAmt = Math.max(tintAmt, 0.4 * f); }
      if (rIs('angry', 2.4)) { const f = Math.min(easeOut(re / 0.25), 1 - easeInOut((re - 1.8) / 0.6)); tint = RED; tintAmt = Math.max(tintAmt, (0.45 + 0.15 * Math.sin(re * 14)) * f); }
      if (rIs('excited', 1.4) || rIs('laugh', 1.9)) glow = Math.max(glow, 0.3);
      if (rIs('surprise', 1.3)) glow = Math.max(glow, 0.7 * Math.exp(-re * 3));
      // Hablar manda sobre la amplitud.
      wave = Math.max(wave, 0.18 + 0.7 * a.speak);
      if (a.speak > 0.05) speed = Math.max(speed, 5);
      if (hoverRef.current) glow = Math.max(glow, 0.2);

      const level = Math.max(0, Math.min(1, s.level || 0));
      // ---------- Ojos ----------
      // Parpadeo: cada 2-6 s, a veces doble; nunca dormido (ya están cerrados).
      if (now > life.nextBlink && mood !== 'sleep') {
        life.blinkAt = now;
        life.double = Math.random() < 0.22;
        life.nextBlink = now + 2200 + Math.random() * 4200;
      }
      let blink = 1;
      if (life.blinkAt > 0) {
        const bt = (now - life.blinkAt) / 1000;
        const one = (x: number) => (x < 0 || x > 0.15 ? 1 : Math.abs(x - 0.075) / 0.075);
        blink = Math.min(one(bt), life.double ? one(bt - 0.2) : 1);
        if (bt > 0.4) life.blinkAt = -1;
      }
      // Mirada: si el ratón se movió hace poco, lo sigue; si no, mira aquí y allá.
      // El rectángulo se mide como mucho dos veces por segundo y solo si el ratón se movió (antes: cada fotograma → maquetación forzada).
      if (now - pointer.at < 2500 && now - rectAt > 500) { rect = canvas.getBoundingClientRect(); rectAt = now; }
      let tx = life.lookX, ty = life.lookY;
      if (now - pointer.at < 2500 && rect.width > 0) {
        const dx = pointer.x - (rect.left + rect.width / 2);
        const dy = pointer.y - (rect.top + rect.height / 2);
        const dist = Math.hypot(dx, dy);
        const reach = Math.min(1, dist / 260);
        tx = (dx / Math.max(1, dist)) * reach;
        ty = (-dy / Math.max(1, dist)) * reach;
      } else if (now > life.nextLook) {
        const r = Math.random();
        if (r < 0.45) { life.lookX = 0; life.lookY = 0; }
        else { life.lookX = (Math.random() * 2 - 1) * 0.8; life.lookY = (Math.random() * 2 - 1) * 0.5; }
        life.nextLook = now + 1200 + Math.random() * 3000;
        tx = life.lookX; ty = life.lookY;
      }
      // Mirada con intención (desk/useDrift.ts): antes de ir a un sitio lo mira; mirar alrededor cuando se aburre.
      if (isDesk && winMotion.look && now - winMotion.look.at < 1400 && now - pointer.at > 600) {
        const dx = winMotion.look.x - winMotion.x, dy = winMotion.look.y - winMotion.y;
        const dd = Math.hypot(dx, dy) || 1;
        const reach = Math.min(1, dd / 220);
        tx = (dx / dd) * reach;
        ty = (-dy / dd) * reach * 0.8;
      }
      // Actividades (desk/activities.tsx): leer = mira abajo al libro y recorre las líneas; tocar = mira la guitarra.
      const act = isDesk ? dyliActivity.kind : null;
      const actT = act ? (now - dyliActivity.at) / 1000 : 0;
      if (act === 'read') {
        const line = actT % 2.6;
        // lee: los ojos recorren la línea de izquierda a derecha despacio y vuelven rápido al principio de la siguiente
        tx = line < 2.1 ? -0.6 + (line / 2.1) * 1.2 : 0.6 - ((line - 2.1) / 0.5) * 1.2;
        ty = -0.28 - 0.04 * Math.floor((actT % 10.4) / 2.6);
      }
      if (act === 'dance') { tx = dance.dir * 0.35; ty = 0.15; }
      // Curiosidad: de vez en cuando ladea los ojos un instante.
      if (now > life.nextCurious && mood === 'idle') { life.curiousAt = now; life.nextCurious = now + 10000 + Math.random() * 12000; }
      const cu = life.curiousAt > 0 ? (now - life.curiousAt) / 1000 : 99;
      let eTilt = cu < 1.6 ? 0.22 * Math.sin((cu / 1.6) * Math.PI) : 0;
      let eOpen = 1, eHappy = 0, eLid = 0, eLidAmt = 0, eSize = 1, eSquint = 0;
      if (hoverRef.current) { eHappy = 0.55; }
      if (mood === 'happy') eHappy = 0.8;
      if (act === 'sing') eHappy = 1;
      if (act === 'dance') eHappy = 1;
      if (act === 'read') eSquint = 0.15 * Math.sin(actT * 0.7);
      // Con música: ojos contentos que siguen el vaivén del baile.
      if (liq.music > 0.2 && mood !== 'sleep') { eHappy = Math.max(eHappy, 0.6 * liq.music); tx += dance.dir * 0.25 * liq.music * Math.exp(-(now - dance.at) / 400); }
      if (mood === 'sleep') { eOpen = 0.08; ty = -0.4; tx = 0; }
      // Charco: ojos entornados y bajos; al levantarse se abren.
      // (los ojos suben a la cúpula: el centro de un charco queda casi en la base)
      if (isDesk && winMotion.rise < 0.98 && mood !== 'sleep') { eOpen = Math.min(eOpen, 0.5 + 0.5 * winMotion.rise); ty = Math.max(ty, 1.1 * (1 - winMotion.rise)); }
      if (mood === 'listening') { eSize = 1.08 + 0.12 * level; ty = Math.max(ty, 0.1); }
      const thinking = mood === 'thinking' || busy;
      // Pensando (18-nov: sin la «rueda de carga»: los ojos siguen siendo ojos): mira arriba a un lado, como quien
      // piensa, y el pensamiento se ve DENTRO: el líquido gira en remolino (ver más abajo).
      if (thinking) { tx = 0.45 + 0.12 * Math.sin(t * 0.9); ty = 0.5; think = 0; }
      if (mood === 'sharp' || mood === 'flat') { ty = shift * 0.9; tx = 0; eLid = shift > 0 ? 0.0 : -0.5; eLidAmt = 0.15; }
      if (mood === 'tuned') { eHappy = 1; }
      let eHeart = 0, eTear = -1, eLook = 1;
      // Celebrar: ^^ en cuanto se agacha para saltar.
      if (rIs('celebrate', 2.1)) eHappy = 1;
      // Reír: ^^ que tiemblan con la risa.
      if (rIs('laugh', 1.9)) { eHappy = 1; eSize = 1 + 0.06 * Math.sin(re * 26); }
      if (rIs('excited', 1.4)) { eHappy = 0.85; eSize = 1.08; }
      // Sorpresa: se abren de golpe (más grandes) y vuelven con un pequeño rebote.
      if (rIs('surprise', 1.3)) { eSize = re < 0.9 ? 1.32 : 1; eHappy = 0; ty = 0.15; tx = 0; }
      // Duda: mira arriba a un lado, un ojo se entorna y los ojos se ladean; al final asiente un poco.
      if (rIs('question', 1.9)) { const f = Math.min(easeOut(re / 0.35), 1 - easeInOut((re - 1.4) / 0.5)); eSquint = -0.6 * f; eTilt = 0.3 * f; tx = 0.55 * f; ty = 0.45 * f; }
      // Pena: los párpados caen poco a poco y mira al suelo.
      if (rIs('sad', 3.2) || rIs('cry', 3.8)) { const d = rk!.kind === 'cry' ? 3.8 : 3.2; const f = Math.min(easeOut(re / 0.7), 1 - easeInOut((re - d + 0.7) / 0.7)); eLid = -1; eLidAmt = 0.4 * f; ty = -0.6 * f; tx = 0; eHappy = 0; eOpen = 1 - 0.25 * f; eLook = 0.5; }
      if (rIs('cry', 3.8) && re > 0.5 && re < 3.2) eTear = ((re - 0.5) % 0.9) / 0.9;
      // Enfado: los párpados caen de golpe y los ojos se achican.
      if (rIs('angry', 2.4)) { const f = Math.min(easeOut(re / 0.12), 1 - easeInOut((re - 1.8) / 0.6)); eLid = 1; eLidAmt = 0.45 * f; eHappy = 0; ty = -0.15 * f; tx = 0; eSize = 1 - 0.08 * f; }
      // Cariño: corazones que laten con el pulso.
      if (rIs('love', 2.6)) { eHeart = 1; eHappy = 0; eSize = 1 + 0.12 * a.pulse; ty = 0.1; }
      // Miedo: ojos muy abiertos y pequeños que tiemblan, mirando al peligro (el cursor).
      if (rIs('fear', 2.2)) { const f = Math.min(easeOut(re / 0.1), 1 - easeInOut((re - 1.6) / 0.6)); eSize = 1 + 0.25 * f; eHappy = 0; eLid = -0.4; eLidAmt = 0.12 * f; tx += Math.sin(re * 40) * 0.08 * f; }
      // Aburrimiento: párpados caídos, mira lento de un lado a otro y bosteza (se estira).
      if (rIs('bored', 4.5)) { const f = Math.min(easeOut(re / 0.6), 1 - easeInOut((re - 3.8) / 0.7)); eLid = 0; eLidAmt = 0.55 * f; eHappy = 0; tx = Math.sin(re * 0.9) * 0.6 * f; ty = -0.2 * f; eOpen = Math.min(eOpen, 1 - 0.3 * f * Math.max(0, Math.sin(re * 1.4))); }
      // Curiosidad: ojos grandes y brillantes, ladea la cabeza y mira al cursor.
      if (rIs('curious', 2.6)) { const f = Math.min(easeOut(re / 0.3), 1 - easeInOut((re - 2.0) / 0.6)); eSize = 1 + 0.18 * f; eTilt = 0.32 * f * Math.sin(Math.min(1, re / 0.6) * Math.PI * 0.5); eSquint = -0.15 * f; }
      // Inconformidad: párpados planos a media altura, mira hacia otro lado y resopla.
      if (rIs('annoyed', 2.4)) { const f = Math.min(easeOut(re / 0.2), 1 - easeInOut((re - 1.8) / 0.6)); eLid = 0; eLidAmt = 0.5 * f; eHappy = 0; tx = -0.65 * f; ty = -0.1 * f; eSquint = 0.25 * f; }
      // Mareo: los ojos dan vueltas, cada vez más despacio.
      if (rIs('dizzy', 2.4)) { const spd = 11 * (1 - re / 2.4) + 2; const ang = re * spd; const f = 1 - easeInOut((re - 1.9) / 0.5); tx = Math.cos(ang) * 0.75 * f; ty = Math.sin(ang) * 0.6 * f; eTilt = Math.sin(re * 5) * 0.35 * f; eLook = 3; }
      // Hablar: los ojos se funden en la onda (con un poco de retención para que no parpadee entre palabras).
      if (a.speak > 0.06) life.talkHold = now;
      const talkT = now - life.talkHold < 380 ? 1 : 0;
      e.talk = approach(e.talk, talkT, talkT > e.talk ? 9 : 4, dt);
      // Mirada con muelle (llega y se pasa un poco) y con retraso respecto al cuerpo (acción secundaria).
      e.lx = spring(sp.lx, e.lx, tx, 260 * eLook, 26 * Math.sqrt(eLook), dt);
      e.ly = spring(sp.ly, e.ly, ty - body.vy * 0.35, 260 * eLook, 26 * Math.sqrt(eLook), dt);
      e.open = Math.min(approach(e.open, eOpen, 10, dt), blink);
      if (e.open < blink) e.open = approach(e.open, blink, 30, dt);
      e.happy = approach(e.happy, eHappy, 9, dt);
      e.lid = approach(e.lid, eLid, 8, dt);
      e.lidAmt = approach(e.lidAmt, eLidAmt, rIs('angry', 0.3) ? 30 : 8, dt);
      e.size = spring(sp.size, e.size, eSize, 420, 16, dt);
      e.squint = approach(e.squint, eSquint, 8, dt);
      e.tilt = spring(sp.tilt, e.tilt, eTilt, 160, 16, dt);
      // Pensando: rueda de carga con los ojos (gira más rápido al principio, como un spinner).
      e.spin = 0;
      e.heart = spring(sp.heart, e.heart ?? 0, eHeart, 300, 14, dt);
      e.tear = eTear;
      p.eyes = e;

      // ---------- Líquido ----------
      let fm: FluidMood = 'rest';
      if (mood === 'sleep') fm = 'sleep';
      else if (thinking) fm = 'thinking';
      else if (a.speak > 0.05) fm = 'speaking';
      else if (mood === 'listening') fm = 'listening';
      else if (mood === 'happy' || mood === 'tuned') fm = 'happy';
      if (rk && re < 3.6) {
        const map: Partial<Record<MascotReaction, FluidMood>> = {
          celebrate: 'celebrate', excited: 'celebrate', laugh: 'happy', angry: 'angry', surprise: 'surprise', sad: 'sad', cry: 'sad', love: 'love', dizzy: 'dizzy', question: 'question', annoyed: 'question', fear: 'surprise', bored: 'sleep', curious: 'listening',
        };
        const m = map[rk.kind];
        const dur = rk.kind === 'cry' ? 3.6 : rk.kind === 'sad' ? 3 : rk.kind === 'surprise' ? 1.2 : 2.2;
        if (m && re < dur) fm = m;
      }
      blendFluid(fluid, FLUID_MOODS[fm], fm === 'surprise' || fm === 'angry' ? 9 : 3.5, dt);
      // Velocidad de la ventana (px/s → radios/s), suavizada; al pararse, la gota se bambolea.
      // En el escritorio la velocidad la da el paseo con decimales (desk/useDrift.ts); leerla de screenX, que va a
      // píxeles enteros y llega con retraso, daba acelerones falsos y la gota temblaba.
      const sx0 = winMotion.driven ? winMotion.x : window.screenX, sy0 = winMotion.driven ? winMotion.y : window.screenY;
      const wvx = (sx0 - win.x) / Math.max(1e-3, dt), wvy = (sy0 - win.y) / Math.max(1e-3, dt);
      win.x = sx0;
      win.y = sy0;
      const rCss = p.R / dpr;
      win.vx = approach(win.vx, Math.max(-6, Math.min(6, wvx / rCss)), 8, dt);
      win.vy = approach(win.vy, Math.max(-6, Math.min(6, wvy / rCss)), 8, dt);
      // Slime: lo que se movió la ventana, el cuerpo lo «debe» y lo recupera con un muelle blando (se bambolea).
      if (room > 1) {
        if (now - slime.menuAt > 300) {
          slime.menuAt = now;
          slime.menu = !!document.querySelector('.dyli-arc.open');
        }
        // En caída libre (y justo al tocar la barra) el cuerpo va CON su caja: antes el muelle lo dejaba colgado arriba
        // al soltarlo (la caja bajaba y la gota no) y luego la alcanzaba de golpe: parecía que se paraba antes de caer.
        if (isDesk && (winMotion.falling || winMotion.dragging)) fallHold = now;
        const freeFall = isDesk && !winMotion.dragging && now - fallHold < 160;
        if (freeFall) {
          slime.lx = approach(slime.lx, 0, 14, dt); slime.ly = approach(slime.ly, 0, 14, dt);
          slime.vx = 0; slime.vy = 0;
        } else {
          slime.lx -= (wvx * dt) / rCss;
          slime.ly += (wvy * dt) / rCss;
        }
        const kk = grab.on ? 70 : 95;
        const cc = grab.on ? 8 : 7.5;
        const h = Math.min(dt, 1 / 60);
        for (let left = dt; left > 1e-6; left -= h) {
          const d = Math.min(h, left);
          slime.vx += (-slime.lx * kk - slime.vx * cc) * d;
          slime.vy += (-slime.ly * kk - slime.vy * cc) * d;
          slime.lx += slime.vx * d;
          slime.ly += slime.vy * d;
        }
        const lim = slime.menu ? 0.3 : 1.5;
        const ll = Math.hypot(slime.lx, slime.ly);
        if (ll > lim) { slime.lx *= lim / ll; slime.ly *= lim / ll; }
        slime.amt = approach(slime.amt, grab.on ? 1 : 0, grab.on ? 14 : 9, dt);
      }
      if (soft) {
        // Aceleración de la ventana (radios/s², y hacia arriba), suavizada: el agua la siente al revés.
        // velocidad ya suavizada (la posición de la ventana va en píxeles enteros y a saltos: derivarla en crudo
        // daba aceleraciones enormes y la gota se retorcía)
        const vxr = win.vx, vyr = -win.vy;
        const axr = (vxr - acc.pvx) / Math.max(1e-3, dt), ayr = (vyr - acc.pvy) / Math.max(1e-3, dt);
        acc.pvx = vxr;
        acc.pvy = vyr;
        // gelatina: siente más la inercia (se estira y se recoge más al arrancar y al frenar)
        acc.ax = approach(acc.ax, Math.max(-30, Math.min(30, axr)), 10, dt);
        acc.ay = approach(acc.ay, Math.max(-30, Math.min(30, ayr)), 10, dt);
        // Caída libre (19-nov, «que caiga de manera realista»): una gota que cae no siente la aceleración de su caída
        // (va «sin peso», casi redonda, oscilando apenas); el golpe lo da el aterrizaje (splat). Antes la caída la
        // empujaba hacia arriba con fuerza (se estiraba rara) y al frenar en seco la aplastaba dos veces.
        if (isDesk && winMotion.falling) { acc.ax = approach(acc.ax, 0, 12, dt); acc.ay = approach(acc.ay, 0, 20, dt); acc.pvy = 0; }
        // Cómo es el agua según lo que siente.
        const tl: SoftLook = { ...SOFT_REST };
        // (el mareo empujaba SUMANDO a acc.ax, que es el filtro de la aceleración: con varios clics seguidos se
        // acumulaba fotograma a fotograma y la gota salía disparada de un lado a otro)
        let dizzyAx = 0, dizzyAy = 0;
        // dormido se derrite poco a poco en un charquito; al despertar se rehace de un bote
        if (mood === 'sleep') { tl.gravity = 3.4; tl.stiff = 0.45; tl.pressure = 0.75; }
        if (mood !== 'sleep' && wasAsleep) soft.thump(2.2);
        wasAsleep = mood === 'sleep';
        if (mood === 'happy' || mood === 'tuned') tl.hop = 0.35;
        if (rk && re < 3) {
          if (rk.kind === 'celebrate' || rk.kind === 'excited') tl.hop = 1;
          if (rk.kind === 'laugh') { tl.hop = 0.6; tl.tremble = 0.12; }
          if (rk.kind === 'angry') { tl.tremble = 0.25; tl.stiff = 1.3; }
          if (rk.kind === 'sad' || rk.kind === 'cry') { tl.gravity = 3.2; tl.stiff = 0.7; }
          if (rk.kind === 'surprise' && re < 0.6) tl.pressure = 2.2;
          if (rk.kind === 'love') tl.pressure = 1 + 0.6 * a.pulse;
          if (rk.kind === 'dizzy') { dizzyAx = Math.cos(re * 7) * 2.5 * fade(2.4); dizzyAy = Math.sin(re * 7) * 1.2 * fade(2.4); }
        }
        // Al hablar, la voz la hace latir un poco.
        tl.pressure *= 1 + 0.25 * a.speak;
        // Reposo sobre la barra de tareas: lejos del cursor es un charco (pesa y se aplasta); se levanta poco a poco.
        if (isDesk) {
          // Estirarse (cuando se aburre): se alza alto un momento y se vuelve a asentar.
          const sa = (now - winMotion.stretchAt) / 1000;
          if (sa >= 0 && sa < 1.4) {
            const k = Math.sin((sa / 1.4) * Math.PI);
            tl.gravity *= 1 - 0.7 * k;
            tl.pressure *= 1 + 0.25 * k;
          }
          const rise = winMotion.rise;
          // gota posada: cúpula algo achatada (no lámina): poca gravedad extra y presión casi entera
          tl.gravity *= 1 + 1.3 * (1 - rise);
          tl.pressure *= 0.9 + 0.1 * rise;
        }
        if (isDesk && winMotion.falling) { tl.gravity = 0.12; tl.stiff = Math.max(tl.stiff, 1.15); tl.pressure = Math.max(tl.pressure, 1); }
        for (const k of ['stiff', 'pressure', 'damp', 'gravity', 'tremble', 'hop'] as const) look[k] = approach(look[k], tl[k], winMotion.falling && isDesk ? 14 : 6, dt);
        // Agarrar: el punto del borde que coges va con tu mano; el resto lo sigue como agua espesa.
        if (grab.on && !soft.grab && !isDesk) soft.grabAt(grab.gx, grab.gy - 0.3);
        if (soft.grab) {
          if (!grab.on) soft.grab = null;
          else { soft.grab.x = grab.gx; soft.grab.y = grab.gy - 0.3; }
        }
        // Dentro de la app la ventana no se mueve: corrientes lentas para que el agua se meza sola.
        let iax = acc.ax + dizzyAx, iay = acc.ay + dizzyAy;
        // Se inclina hacia ti cuando te acercas (atención).
        if (isDesk) iax += winMotion.lean * 3.2;
        // cantar: se mece despacio; tocar: rasguea a ritmo (golpecitos)
        if (act === 'sing') iax += Math.sin(t * 3.2) * 2.6;
        // bailar: se mece de lado a lado a ritmo y bota en cada golpe (sin golpes, a su propio ritmo)
        if (act === 'dance') {
          const ph = (now - dyliActivity.at) / 1000;
          iax += Math.sin(ph * Math.PI * 2 * 1.05) * 6;
          if (now - strumAt > 700 && Math.sin(ph * Math.PI * 2 * 2.1) > 0.97) { strumAt = now; danceBeat(now); }
        }
        // Baila con la música: en cada golpe se mece hacia el otro lado (y el golpe la hace botar: soft.thump).
        if (liq.music > 0.15) iax += dance.dir * 7 * liq.music * Math.exp(-(now - dance.at) / 200);
        if (!isDesk) {
          iax += 1.1 * Math.sin(t * 0.7) + 0.7 * Math.sin(t * 1.27 + 1.3);
          iay += 0.5 * Math.sin(t * 0.9 + 0.4);
        }
        // Tocarlo: el agua se hunde donde lo tocas y salen ondas.
        if (pokeRef.current >= 0 && pokeRef.current !== lastPoke) {
          lastPoke = pokeRef.current;
          // Varios clics seguidos: cada toque empuja menos (antes se sumaban enteros y la gota daba bandazos).
          pokeTimes = pokeTimes.filter((x) => now - x < 1500);
          pokeTimes.push(now);
          soft.poke(grab.gx, grab.gy - 0.3, 2.2 / (1 + 0.9 * (pokeTimes.length - 1)));
          liquid?.shake(0.5, 0.5);
          ink(grab.gx * 0.8, (grab.gy - 0.3) * 0.8, 0.25, -grab.gx * 3, -(grab.gy - 0.3) * 3, inkPal()[1 + (pokeTimes.length % 3)]!, 0.45);
        }
        // La barra de tareas es un suelo DE VERDAD para su cuerpo: se apoya, se aplasta y rebota contra ella. Si está
        // lejos (menú abierto, de visita, en el aire), flota sin suelo.
        // Pegado a una pared o al techo: esa es su superficie (la barra no cuenta); volando o en tu mano: sin suelo.
        soft.wall = null;
        if (isDesk && (winMotion.surface === 'left' || winMotion.surface === 'right' || winMotion.surface === 'top')) {
          const dd = -(winMotion.wallDist * dpr) / p.R + 0.05;
          soft.wall = winMotion.surface === 'left' ? { nx: 1, ny: 0, d: dd } : winMotion.surface === 'right' ? { nx: -1, ny: 0, d: dd } : { nx: 0, ny: -1, d: dd };
          soft.airborne = true;
        } else if (isDesk && winMotion.surface === 'air') {
          soft.airborne = true;
        } else if (isDesk && winMotion.floor < 1e8) {
          const f = -(winMotion.floor * dpr) / p.R - 0.3 - body.y * 0.3;
          let lowest = 9;
          for (const q of soft.pts) lowest = Math.min(lowest, q.y);
          if (f < -1.75) {
            soft.airborne = true;
            floorCur = lowest - 0.02; // en el aire el suelo «espera» justo debajo de la gota
          } else {
            soft.airborne = false;
            // al tocar la barra, el suelo sube hasta su sitio poco a poco (como una gota que se asienta), no de golpe:
            // aparecer de repente por encima de la gota la comprimía entera en un fotograma y casi desaparecía
            floorCur = Math.min(f, Math.max(floorCur, Math.min(f, lowest - 0.02)) + dt * 2.2);
            soft.floor = Math.max(-1.75, floorCur);
          }
        }
        soft.step(dt, iax, iay, look);
        p.ring = soft.ring;
      }
      // ---------- Música: gota sobre un altavoz (musicEar.ts) ----------
      if (liquid) {
        const ear = hearMusic(now);
        // Su propia voz también suena en el PC: mientras habla no «baila» con ella.
        // baila y salta solo con instrumentos (música), no con voces hablando
        const allow = ear.active && mood !== 'sleep' && a.speak < 0.05 ? Math.max(0, Math.min(1, (ear.instrument - 0.4) / 0.3)) : 0;
        liq.music = approach(liq.music, allow * Math.min(1, ear.level * 3), 3, dt);
        liq.bass = approach(liq.bass, ear.bass * liq.music, 18, dt);
        liq.high = approach(liq.high, ear.high * liq.music, 14, dt);
        liq.audPhase += dt * (9 + 10 * ear.centroid);
        if (ear.kickAt > liq.lastKick) {
          liq.lastKick = ear.kickAt;
          if (liq.music > 0.15) {
            dance.dir = -dance.dir;
            dance.at = now;
            // tocando contigo: rasguea en el golpe y toca una nota del acorde
            if (isDesk && dyliActivity.kind === 'dance') { strumAt = now; danceBeat(now); }
            const k = ear.kick * liq.music;
            liquid.shake(0.3 * k, 0.55 * k);
            // gota sobre un altavoz: cada golpe levanta tinta desde el fondo (graves cálidos, agudos fríos)
            const P = inkPal();
            ink((Math.random() - 0.5) * 0.7, -0.6, 0.2, (Math.random() - 0.5) * 1.5, 2.6 * k + 1, ear.centroid > 0.45 ? P[2 + (dance.dir > 0 ? 1 : 0)]! : P[1]!, 0.35 + 0.3 * k);
            soft?.thump(1.6 * k);
            a.pulse = Math.max(a.pulse, 0.45 * k);
          }
        }
        p.audio = { bass: liq.bass, high: liq.high, modes: 3.5 + 5.5 * ear.centroid, phase: liq.audPhase };
        // ---------- Globo de nieve ----------
        // Lo que siente el líquido: la ventana que acelera y el cuerpo que salta (al revés: se queda atrás).
        const bodyAy = (body.vy - liq.prevBodyVy) / Math.max(1e-3, dt);
        liq.prevBodyVy = body.vy;
        let stAx = soft ? acc.ax : 0;
        let stAy = (soft ? acc.ay : 0) + Math.max(-30, Math.min(30, bodyAy));
        if (!isDesk) { stAx += 1.2 * Math.sin(t * 0.7); stAy += 0.6 * Math.sin(t * 0.9 + 0.4); }
        // Remolino con estado: pensar = vórtice; enfado = hierve; risa = sacudidas; amor = late desde el centro.
        if (thinking) liquid.omega += (2.6 - liquid.omega) * (1 - Math.exp(-dt * 1.5));
        if (rIs('angry', 2.0)) liquid.turb = Math.max(liquid.turb, 1.1 * fade(2.0));
        if (rIs('laugh', 1.6) && Math.sin(re * 18) > 0.97) liquid.shake(0.12, 0.25);
        if (rIs('love', 2.4) && a.pulse > 0.9 && liq.lovePulse < 0.5) liquid.burst(0.45);
        liq.lovePulse = a.pulse;
        if (mood === 'listening') liquid.turb = Math.max(liquid.turb, 0.25 + 0.6 * level);
        if (a.speak > 0.05) liquid.turb = Math.max(liquid.turb, 0.35 * a.speak);
        if (peep > 0.2) liquid.turb = Math.max(liquid.turb, 0.3 * peep);
        // Peso de la purpurina: alegre flota, triste se hunde deprisa, dormido se posa.
        let wgt = 1;
        if (mood === 'happy' || mood === 'tuned' || rIs('celebrate', 3) || rIs('excited', 2)) wgt = 0.4;
        if (rIs('sad', 3.2) || rIs('cry', 3.8)) wgt = 3.2;
        if (mood === 'sleep') wgt = 2;
        liquid.weight = approach(liquid.weight, wgt, 2, dt);
        liquid.step(dt, { ax: stAx, ay: stAy });
        liquid.pack(0.035);
        p.liquid = { a: liquid.packA, b: liquid.packB, theta: liquid.theta, sx: liquid.sx, sy: liquid.sy, turb: liquid.turb };
        for (let i = inkLater.length - 1; i >= 0; i--) {
          const q2 = inkLater[i]!;
          if (now >= q2.at) { ink(q2.x, q2.y, q2.r, q2.vx, q2.vy, q2.col, q2.k); inkLater.splice(i, 1); }
        }
        if (gl?.ink) {
          // Tinta: se alimenta sola de vez en cuando (gotitas que entran por el borde y se enroscan), siente la inercia
          // y el peso de la emoción, gira con el remolino y hierve con la agitación.
          if (now > inkState.nextFeed) {
            // 19-nov: «su forma predeterminada, con óleo girando en su interior» (el negro no gustaba): entra óleo a
            // menudo para que llene el cristal
            inkState.nextFeed = now + (mood === 'sleep' ? 1800 : 420 + Math.random() * 380);
            const an = Math.random() * Math.PI * 2;
            const P = inkPal();
            const col = mood === 'idle' || mood === 'sleep' ? P[1 + (inkState.feedI++ % 3)]! : fluid.c1;
            // hilos finos a distintas distancias del centro: con el giro forman brazos, como una galaxia
            const rr = 0.4 + Math.random() * 0.35;
            ink(Math.cos(an) * rr, Math.sin(an) * rr, 0.09, -Math.sin(an) * 2.6 - Math.cos(an) * 0.5, Math.cos(an) * 2.6 - Math.sin(an) * 0.5, col, mood === 'sleep' ? 0.5 : 0.85);
          }
          if (a.speak > 0.3 && now - inkState.lastSpeakSplat > 260) {
            inkState.lastSpeakSplat = now;
            ink((Math.random() - 0.5) * 0.3, -0.25, 0.14, (Math.random() - 0.5) * 1.2, 1.4 * a.speak, fluid.c2, 0.3);
          }
          const gravity = (liquid.weight - 1) * 2.2;
          // siempre gira como una galaxia (el remolino que antes solo salía al pensar); pensando, más deprisa
          const galaxy = mood === 'sleep' ? 0.7 : 1.9;
          const om = Math.abs(liquid.omega) > galaxy ? liquid.omega : galaxy * (liquid.omega < 0 ? -1 : 1);
          p.ink = {
            dt,
            ax: -stAx * 0.35,
            ay: -stAy * 0.35 - gravity,
            omega: om,
            spin: Math.min(1, Math.abs(om) / 3) * 0.8,
            stir: 0.18 + liquid.turb * 0.9 + liq.music * 0.25,
            curl: 24,
            keep: mood === 'sleep' ? 0.84 : 0.88,
          };
        }
      }
      // La forma ya la da el retraso del cuerpo: el estirón por velocidad queda suave.
      fluid.vx = win.vx * (room > 1 ? 0.45 : 1);
      fluid.vy = -win.vy * (room > 1 ? 0.45 : 1);
      const moving = Math.min(1, Math.hypot(win.vx, win.vy) / 2);
      // (antes se SUMABA cada fotograma: al moverse la ondulación crecía sin límite y la gota se deformaba en estrella)
      fluid.wob = Math.min(fluid.wob, 0.06);
      fluid.phase += dt * (fluid.speed + 0.6 * moving);
      fluid.wobPhase += dt * (fluid.wobSpeed * 2 + 3 * moving);
      p.fluid = fluid;
      // La onda solo existe al hablar: su amplitud es la voz.
      wave = 0.25 + 0.75 * a.speak;

      a.wave = approach(a.wave, wave, 6, dt);
      a.speed = approach(a.speed, speed, 3, dt);
      a.phase += dt * a.speed;
      a.shift = approach(a.shift, shift, 7, dt);
      a.tilt = approach(a.tilt, tilt, 6, dt);
      a.barsAmt = approach(a.barsAmt, barsAmt, 6, dt);
      a.think = approach(a.think, think, 4, dt);
      a.glow = approach(a.glow, glow, 5, dt);
      a.dim = approach(a.dim, dim, 2.5, dt);
      a.jitter = approach(a.jitter, jitter, 8, dt);
      a.tintAmt = approach(a.tintAmt, tintAmt, 4, dt);
      for (let i = 0; i < 3; i++) a.tint[i] = approach(a.tint[i]!, tint[i]!, 4, dt);
      for (let j = 0; j < 7; j++) {
        const shape = 1 - Math.abs(j - 3) / 4.5;
        const noise = 0.55 + 0.45 * Math.sin(t * (7 + j * 1.7) + j * 2.3) * Math.sin(t * (3.1 + j) + j);
        const target = mood === 'listening' ? Math.min(1, 0.08 + level * 1.3 * shape * noise) : 0.1;
        a.bars[j] = approach(a.bars[j]!, target, target > a.bars[j]! ? 22 : 7, dt);
      }
      // Halo mínimo: sobre un escritorio claro, sin halo era una bola negra (ventana flotante).
      a.halo = approach(a.halo, Math.max(0.35, s.halo ?? 1), 5, dt);

      // ---------- Cuerpo ----------
      // y (radios, arriba +), x (radios), sq (+ estira, - aplasta), sc (escala).
      const breath = mood === 'sleep' ? 0.014 * Math.sin(t * 0.9) : 0.012 * Math.sin(t * 1.6);
      let by = 0, bx = 0, bsq = 0, bsc = 0;
      const add = (j: { y: number; sq: number }) => {
        by += j.y;
        bsq += j.sq;
      };
      if (rk && re < 4) {
        switch (rk.kind) {
          case 'celebrate':
            add(jump(re, 0.15, 0.42, 0.2));
            add(jump(re, 0.82, 0.32, 0.1));
            break;
          case 'excited':
            add(jump(re, 0.12, 0.26, 0.08));
            add(jump(re, 0.45, 0.26, 0.08));
            add(jump(re, 0.78, 0.26, 0.06));
            break;
          case 'laugh': {
            const f = Math.min(easeOut(re / 0.2), 1 - easeInOut((re - 1.4) / 0.5));
            by += 0.025 * Math.abs(Math.sin(re * 18)) * f;
            bsq += 0.045 * Math.sin(re * 36) * f;
            bx += 0.012 * Math.sin(re * 9) * f;
            break;
          }
          case 'surprise':
            bsc += 0.1 * ring(re, 0, 2.6, 5) + 0.06 * Math.exp(-re * 8);
            by += 0.05 * Math.exp(-re * 5) * Math.min(1, re / 0.06);
            bsq += 0.08 * ring(re, 0, 3.4, 6);
            break;
          case 'question': {
            const f = Math.min(easeOut(re / 0.35), 1 - easeInOut((re - 1.4) / 0.5));
            bx += 0.05 * f;
            by += 0.015 * f + 0.02 * ring(re, 1.25, 2.5, 6);
            break;
          }
          case 'sad':
          case 'cry': {
            const d = rk.kind === 'cry' ? 3.8 : 3.2;
            const f = Math.min(easeOut(re / 0.8), 1 - easeInOut((re - d + 0.8) / 0.8));
            by -= 0.07 * f;
            bsq -= 0.05 * f;
            by += 0.03 * Math.exp(-Math.pow((re - 0.5) / 0.18, 2)); // suspiro
            if (rk.kind === 'cry' && re > 0.6 && re < 3.2) {
              const ph = (re - 0.6) % 0.62; // sollozos
              by += 0.022 * Math.exp(-ph * 14) * Math.sin(ph * 30);
              bsq += 0.03 * Math.exp(-ph * 12);
            }
            break;
          }
          case 'angry': {
            const f = Math.min(easeOut(re / 0.15), 1 - easeInOut((re - 1.8) / 0.6));
            bx += 0.028 * Math.sin(re * 48) * f * (re < 1.2 ? 1 : 0.4);
            bsq -= 0.07 * f;
            bsc += 0.03 * f;
            break;
          }
          case 'love':
            by += 0.04 * easeOut(re / 0.6) * (1 - easeInOut((re - 2.0) / 0.6));
            bsq += 0.02 * Math.sin(re * 3);
            break;
          case 'fear': {
            // se encoge, se echa para atrás y tiembla
            const f = Math.min(easeOut(re / 0.08), 1 - easeInOut((re - 1.6) / 0.6));
            bsc -= 0.12 * f;
            bx += 0.02 * Math.sin(re * 55) * f;
            bsq -= 0.06 * f;
            break;
          }
          case 'bored': {
            // bostezo: se estira hacia arriba despacio y suspira hacia abajo
            const f = Math.min(easeOut(re / 0.6), 1 - easeInOut((re - 3.8) / 0.7));
            bsq += 0.09 * Math.max(0, Math.sin(re * 1.4)) * f - 0.04 * f;
            by -= 0.03 * f;
            break;
          }
          case 'curious': {
            // se inclina y se acerca un poco, con un saltito al darse cuenta
            const f = Math.min(easeOut(re / 0.3), 1 - easeInOut((re - 2.0) / 0.6));
            bx += 0.06 * f;
            by += 0.02 * Math.exp(-Math.pow((re - 0.25) / 0.12, 2));
            bsq += 0.04 * f;
            break;
          }
          case 'annoyed': {
            // resoplido: se encoge un poco y da una sacudida de lado
            const f = Math.min(easeOut(re / 0.15), 1 - easeInOut((re - 1.8) / 0.6));
            bsq -= 0.05 * f;
            bx += 0.03 * Math.sin(re * 22) * Math.exp(-re * 3);
            break;
          }
          case 'dizzy': {
            const f = 1 - easeInOut((re - 1.9) / 0.5);
            bx += 0.02 * Math.cos(re * 7) * f;
            by += 0.012 * Math.sin(re * 7) * f;
            bsq += 0.04 * Math.sin(re * 14) * f;
            break;
          }
          default:
            break;
        }
      }
      // Tocarlo: se hunde y rebota como gelatina.
      const pk = pokeRef.current >= 0 ? (now - pokeRef.current) / 1000 : 99;
      if (pk < 1) bsq += -0.12 * Math.exp(-pk * 7) * Math.cos(pk * 26);
      // Al hablar, el cuerpo acompaña la voz un poco; encima del ratón, se acerca un pelín.
      bsq += 0.03 * a.speak;
      bsc += hoverRef.current ? 0.03 : 0;
      const prevY = body.y;
      body.y = approach(body.y, by, 40, dt);
      body.vy = approach(body.vy, (body.y - prevY) / Math.max(1e-3, dt), 12, dt);
      body.x = approach(body.x, bx, 40, dt);
      body.sq = approach(body.sq, bsq, 40, dt);
      body.sc = approach(body.sc, bsc + 0.05 * a.pulse, 30, dt);
      const k = 1 + breath + body.sc;
      p.sx = k * (1 - body.sq * 0.55);
      p.sy = k * (1 + body.sq);
      // Apoyado: al aplastarse baja hacia el suelo en vez de encogerse hacia el centro.
      // Con el menú abierto se recoge un poco (deja sitio a las opciones).
      if (slime.menu) { p.sx *= 0.94; p.sy *= 0.94; }
      if (soft) {
        // Gota de agua: el centro es su centro de masas (el suelo está en el fondo de la caja).
        p.cx = S / 2 + (soft.cx + body.x * 0.3) * p.R;
        p.cy = SY / 2 - (soft.cy + 0.3 + body.y * 0.3) * p.R;
        p.sx = 1 + breath * 0.5;
        p.sy = 1 + breath * 0.5;
        p.anchor = undefined;
        // ---- Gotas del menú (drops.ts): brotan unidas por un hilo, flotan, y se reabsorben al cerrar ----
        const dl = dropsState.list;
        const since = (now - dropsState.at) / 1000;
        const out: typeof dropAnim.list = [];
        if (isDesk && dropsState.open && !menuAnchor.on) { menuAnchor.on = true; menuAnchor.x = winMotion.x; menuAnchor.y = winMotion.y; }
        if (!dropsState.open && since > 0.6) menuAnchor.on = false;
        // una vez fuera, las gotas son independientes: se quedan quietas en la pantalla aunque Dyli se acomode
        const mdx = menuAnchor.on ? (menuAnchor.x - winMotion.x) / rCss : 0, mdy = menuAnchor.on ? -(menuAnchor.y - winMotion.y) / rCss : 0;
        dropsState.shift.x = mdx * rCss;
        dropsState.shift.y = -mdy * rCss;
        if (isDesk && dl.length && (dropsState.open || since < 0.6)) {
          const bx = (p.cx - S / 2) / p.R, by = -(p.cy - SY / 2) / p.R;
          const c1 = 1.70158, c3 = c1 + 1;
          const backOut = (x: number) => 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
          dl.forEach((d, i) => {
            let e: number, strand: number;
            if (dropsState.open) {
              const u = Math.max(0, Math.min(1, (since - i * 0.04) / 0.5));
              e = u <= 0 ? 0 : backOut(u);
              strand = u <= 0 ? 0 : 1 - Math.max(0, Math.min(1, (u - 0.45) / 0.4));
            } else {
              const u = Math.max(0, Math.min(1, (since - (dl.length - 1 - i) * 0.03) / 0.35));
              e = 1 - u * u;
              strand = Math.max(0, Math.min(1, (u - 0.3) / 0.4));
            }
            if (e <= 0.001) return;
            // flotan ±4 px a su ritmo
            // flotan como gotas de mercurio suspendidas (cada una a su ritmo)
            // flotan muy poco (antes se movían demasiado en su sitio)
            // (19-nov: «tiemblan mucho, como gelatina»: casi quietas, un vaivén lento de 1 px)
            const fx = (0.5 * Math.sin(t * 0.8 + i * 1.7)) / rCss, fy = (0.9 * Math.cos(t * 0.7 + i * 2.3)) / rCss;
            const tx = d.x / rCss + fx * Math.min(1, e) + mdx * Math.min(1, e), ty = -d.y / rCss + fy * Math.min(1, e) + mdy * Math.min(1, e);
            const hov = dropsState.hover === i ? 1 : 0;
            const act = dropsState.active.includes(i) ? 2 : 0;
            const rr = (d.r / rCss) * (0.35 + 0.65 * Math.min(1, e)) * (hov ? 1.1 : 1);
            // líquidas: al brotar se estiran en su camino y tiemblan; con el ratón encima se hinchan y ondulan
            const sproutV = dropsState.open ? Math.max(0, 1 - Math.min(1, e)) * 5 : 0;
            // (18-nov: sin hilos: «salen líneas o estelas muy raras»; las gotas brotan y se funden solo al tocarse)
            void strand;
            out.push({ x: tx * e - bx, y: ty * e - by, r: rr, e: Math.min(1, e), strand: 0, state: hov + act, vx: tx * sproutV, vy: ty * sproutV, flat: 0, wob: dropsState.open ? 0.25 * Math.max(0, 1 - since / 0.7) : 0 });
            // El icono va DENTRO de su gota: sigue su posición, su tamaño y su vaivén (antes se quedaba quieto encima).
            const lv = (dropsState.live[i] ??= { dx: 0, dy: 0, s: 1, rot: 0, o: 0 });
            lv.dx = (tx - mdx * Math.min(1, e)) * e * rCss - d.x;
            lv.dy = -(ty - mdy * Math.min(1, e)) * e * rCss - d.y;
            lv.s = (rr * rCss) / d.r;
            lv.rot = 0;
            lv.o = Math.max(0, Math.min(1, (e - 0.55) / 0.35));
          });
        }
        for (let i = 0; i < dropsState.live.length; i++) if (i >= dl.length || !out.length) dropsState.live[i]!.o = 0;
        // ---- Gotas que se separan de su cuerpo (18-nov, rehecho mirando gotas reales de agua y mercurio) ----
        // Nacen de su superficie creciendo, con un cuello que se adelgaza y se corta; en el aire son redondas (tensión
        // superficial); al chocar con la barra rebotan un poco y quedan como perlitas; luego RUEDAN por la barra hacia él
        // y, al tocarlo, se forma un puente y se funden poco a poco. Pocas y de buen tamaño (nada de motas de polvo).
        const rS = rCss * Math.max(0.3, winMotion.scale);
        const bdx = (winMotion.x - splash.px) / rS, bdy = -(winMotion.y - splash.py) / rS;
        splash.px = winMotion.x;
        splash.py = winMotion.y;
        const floorY = isDesk && winMotion.floor < 1e8 ? (p.cy - (SY / 2 + winMotion.floor * dpr)) / p.R : -1.06 - (soft.cy + 0.3);
        const spawn = (ang: number, sp: number, r0: number, delay: number) => {
          if (splash.list.length >= 6) return;
          splash.list.push({ x: Math.cos(ang) * 0.8, y: Math.sin(ang) * 0.8, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, r: 0.03, r0, born: now, delay, flat: 0, wob: 0.4, pinch: 1, merge: 0 });
        };
        if (isDesk && winMotion.landAt > splash.lastLand) {
          splash.lastLand = winMotion.landAt;
          const impact = Math.max(0.05, Math.min(1.4, winMotion.landV / 2600));
          soft.splat(impact * 0.6);
          if (impact >= 0.45) {
            const n = 2 + Math.round(2.5 * impact);
            for (let k = 0; k < n; k++) {
              const side = k % 2 ? 1 : -1;
              // salen bajas, en abanico a los lados (como las coronas de una gota que cae)
              const ang = side > 0 ? 0.18 + Math.random() * 0.5 : Math.PI - 0.18 - Math.random() * 0.5;
              spawn(ang, (1.8 + Math.random() * 1.6) * impact, 0.12 + Math.random() * 0.07, 1.0 + Math.random() * 0.6);
            }
          }
        }
        if (isDesk && winMotion.dragging) {
          // agitarlo fuerte: se le escapa alguna gota grande por el lado de atrás (no polvo), que luego vuelve
          const spd = Math.hypot(bdx, bdy) / Math.max(1e-3, dt);
          if (false && spd > 22 && now - splash.shedAt > 420) {
            splash.shedAt = now;
            const ang = Math.atan2(-bdy, -bdx) + (Math.random() - 0.5) * 0.6;
            spawn(ang, 1.2, 0.15 + Math.random() * 0.06, 0.55);
          }
        }
        if (splash.list.length) {
          const keep: typeof splash.list = [];
          for (const d of splash.list) {
            const age = (now - d.born) / 1000;
            // las gotas están en la PANTALLA: si el cuerpo se mueve, ellas se quedan donde estaban
            d.x -= bdx;
            d.y -= bdy;
            // tamaño: crece al nacer (sale de él) y se funde al volver
            d.r += ((d.merge > 0 ? 0 : d.r0) - d.r) * (1 - Math.exp(-dt * (d.merge > 0 ? 5 : 14)));
            d.pinch = Math.max(0, d.pinch - dt / 0.2);
            const onFloor = d.y - d.r <= floorY + 0.005;
            const dist = Math.hypot(d.x, d.y);
            if (d.merge > 0) {
              // fundiéndose: se desliza hacia dentro por el puente
              d.merge = Math.min(1, d.merge + dt * 3);
              d.x += (-d.x) * (1 - Math.exp(-dt * 6));
              d.y += (-d.y) * (1 - Math.exp(-dt * 6));
            } else {
              d.vy -= 13 * dt; // gravedad
              if (age > d.delay && onFloor) {
                // rueda por la barra hacia él (como una gota de mercurio que vuelve a su charco)
                const dir = Math.sign(-d.x) || 1;
                d.vx += dir * 7 * dt;
                d.vx = Math.max(-2.6, Math.min(2.6, d.vx));
              } else if (age > d.delay && !onFloor && dist < 2.2) {
                // en el aire pero cerca: lo atrae (cohesión)
                d.vx += (-d.x / dist) * 9 * dt;
                d.vy += (-d.y / dist) * 9 * dt;
              }
              d.x += d.vx * dt;
              d.y += d.vy * dt;
              if (d.y - d.r < floorY) {
                if (d.vy < -1.2) { d.wob = Math.min(1, d.wob + Math.min(1, -d.vy / 5)); d.vy *= -0.28; } else d.vy = 0;
                d.y = floorY + d.r;
                if (age <= d.delay) d.vx *= Math.exp(-dt * 4);
              }
              // al tocar su cuerpo (o llegar rodando), puente y se funde
              if (age > d.delay * 0.6 && dist < 0.95 + d.r) d.merge = 0.01;
            }
            d.flat += ((onFloor ? 0.35 : 0) - d.flat) * (1 - Math.exp(-dt * 10));
            d.wob *= Math.exp(-dt * 4);
            if (dist > 5.2) { d.x *= 5.2 / dist; d.y *= 5.2 / dist; }
            if ((d.merge < 1 || d.r > 0.02) && age < 8) keep.push(d);
            if (out.length < 12 && d.r > 0.015) {
              // hilo: el cuello al nacer (se corta) y el puente al volver
              const neck = d.pinch > 0 && dist < 1.6 ? d.pinch : 0;
              const bridge = d.merge > 0 ? Math.min(1, d.merge * 3) : 0;
              void neck; void bridge;
              out.push({ x: d.x, y: d.y, r: d.r, e: 1, strand: 0, state: 0, vx: d.vx * 0.5, vy: d.vy * 0.5, flat: d.flat, wob: d.wob });
            }
          }
          // dos gotas que se tocan se funden (la grande se queda con el agua de la pequeña, sin saltos)
          for (const A of keep) for (const B of keep) {
            if (A === B || A.merge > 0 || B.merge > 0 || A.r0 < B.r0) continue;
            if (Math.hypot(A.x - B.x, A.y - B.y) < (A.r + B.r) * 0.85) {
              A.r0 = Math.sqrt(A.r0 * A.r0 + B.r0 * B.r0);
              A.wob = Math.min(1, A.wob + 0.4);
              B.r0 = 0;
              B.merge = 1;
              B.x = A.x;
              B.y = A.y;
            }
          }
          splash.list = keep;
        }
        // Manos de su propio líquido que sujetan el libro o tocan la guitarra (brazos = hilo grueso hasta el cuerpo).
        if (isDesk && dyliActivity.kind && out.length < 10) {
          const ak2 = dyliActivity.kind;
          const grow = Math.min(1, (now - dyliActivity.at) / 500);
          const hand = (px: number, py: number, r: number) => out.push({ x: px / rCss, y: -py / rCss, r: r * grow, e: 1, strand: 1, state: 0 });
          if (ak2 === 'read') {
            // sujeta el libro por arriba, por las dos esquinas que asoman sobre la barra
            const top = winMotion.floor - orbFace.y - PROP_GEOM.bookShow + 4;
            hand(-PROP_GEOM.bookHalfW + 3, top, 0.12);
            hand(PROP_GEOM.bookHalfW - 3, top, 0.12);
          }
        }
        // Estela que es su propio cuerpo (18-nov: «la estela de agua debe ser del cuerpo de Dyli»): un hilo de agua que
        // sale de él y sigue el camino que acaba de recorrer, cada vez más fino.
        p.trailN = 0;
        if (isDesk && winMotion.trail.length > 1) {
          const bxr = (p.cx - S / 2) / p.R, byr = -(p.cy - SY / 2) / p.R;
          const tr = winMotion.trail;
          const sc = Math.max(0.3, winMotion.scale);
          let n = 0;
          for (let k = tr.length - 1; k >= 0 && n < 16; k--) {
            const q = tr[k]!;
            const age = (now - q.at) / 1300;
            if (age >= 1) break;
            const rx = (q.x - winMotion.x) / (rCss * sc), ry = -(q.y - winMotion.y) / (rCss * sc);
            const dd = Math.hypot(rx, ry);
            if (dd < 0.35) continue;
            if (dd > room * 0.5 * (S / p.R / room) - 0.4) break;
            trailBuf[n * 3] = rx - bxr;
            trailBuf[n * 3 + 1] = ry - byr;
            trailBuf[n * 3 + 2] = 0.46 * Math.pow(1 - age, 1.4) + 0.02;
            n++;
          }
          p.trail = trailBuf;
          p.trailN = n;
        }
        dropAnim.busy = out.length > 0 && since < 1;
        p.drops = out;
      } else {
        p.cx = S / 2 + (body.x + slime.lx) * p.R;
        p.cy = SY / 2 - (body.y + slime.ly) * p.R + (1 - p.sy) * p.R * 0.6 - Math.sin(t * 1.1) * p.R * 0.017;
        p.anchor = slime.amt > 0.002 ? { x: grab.gx - body.x - slime.lx, y: grab.gy - body.y - slime.ly, amt: slime.amt } : undefined;
      }
      // Posición con decimales de la ventana que pasea (va a píxeles enteros): se dibuja la parte decimal.
      if (isDesk && winMotion.driven) {
        p.cx += winMotion.fx * dpr;
        p.cy += winMotion.fy * dpr;
      }
      // Dónde queda de verdad su borde de abajo (px de la página bajo el centro de la caja): la capa lo usa para que
      // repose justo encima de la barra de tareas (en charco baja más de lo que diría la cuenta).
      if (isDesk && soft) {
        let lo = 0;
        for (let k = 6; k <= 10; k++) {
          const ang = (k / 32) * Math.PI * 2 - Math.PI;
          lo = Math.max(lo, -Math.sin(ang) * soft.ring[k]! * p.sy);
        }
        winMotion.bottom = (p.cy - SY / 2 + lo * p.R * 1.06) / dpr;
      }
      p.floorY = isDesk && winMotion.floor < 1e8 ? SY / 2 + winMotion.floor * dpr : undefined;
      // alas de líquido: salen al volar y aletean
      wingPhase += dt * (winMotion.gliding ? 7 : 13);
      p.wings = isDesk && winMotion.flying > 0.02 ? { amt: winMotion.flying, flap: wingPhase } : undefined;
      // ---- Objetos de su propio líquido (desk/activities.tsx): brotan despacio y al terminar se reabsorben ----
      if (isDesk) {
        const ak = dyliActivity.kind;
        const at2 = ak ? (now - dyliActivity.at) / 1000 : 0;
        const toward = (cur: number, target: number) => cur + (target - cur) * (1 - Math.exp(-dt * (target > cur ? 2.6 : 3.2)));
        // (2.ª versión: gafas, libro y guitarra son dibujos de verdad en DyliProps; aquí solo las notas de líquido y sus
        // manos de líquido, que los sujetan)
        prop.glasses = 0;
        prop.book = 0;
        prop.guitar = 0;
        // notas: gotitas con forma de corchea que salen de arriba y suben meciéndose
        if ((ak === 'sing' || ak === 'dance') && now - prop.noteAt > 650 && prop.notes.length < 4) {
          prop.noteAt = now;
          prop.notes.push({ x: (ak === 'dance' ? (Math.random() - 0.5) * 1.2 : 0) + (Math.random() - 0.5) * 0.4, y: 0.9, s: 0.26 + Math.random() * 0.1, a: 0, vx: (Math.random() - 0.5) * 0.4, born: now });
        }
        prop.notes = prop.notes.filter((n) => {
          const age = (now - n.born) / 1000;
          n.y += dt * 0.75;
          n.x += dt * (n.vx + 0.25 * Math.sin(age * 3 + n.born));
          n.a = Math.min(1, age * 3) * Math.max(0, 1 - (age - 1.4) / 0.8);
          return age < 2.2;
        });
        const flipPh = ak === 'read' ? ((at2 - 2) % 3.2) / 0.8 : -1;
        p.props = prop.glasses + prop.book + prop.guitar > 0.01 || prop.notes.length
          ? { glasses: prop.glasses, book: prop.book, guitar: prop.guitar, flip: flipPh > 0 && flipPh < 1 ? flipPh : 0, strum: t * 5 + 3 * Math.exp(-(now - strumAt) / 140), notes: prop.notes }
          : undefined;
      }
      // Dónde está su cara (para las gafas, el libro y la guitarra de desk/activities.tsx).
      if (isDesk) {
        orbFace.x = (p.cx - S / 2) / dpr;
        orbFace.y = (p.cy - SY / 2) / dpr;
        orbFace.lx = (e.lx * 0.2 * p.R) / dpr;
        orbFace.ly = (-(e.ly * 0.16) * p.R) / dpr;
        orbFace.r = p.R / dpr;
      }
      p.time = t;
      p.wave = a.wave;
      // La fase la llevamos nosotros (cambiar la velocidad no hace saltar las ondas): el sombreador usa time*speed.
      p.waveSpeed = t > 0 ? a.phase / t : 1;
      p.shift = a.shift;
      p.tiltLine = a.tilt;
      p.barsAmt = a.barsAmt;
      p.think = a.think;
      p.tintAmt = a.tintAmt;
      p.glow = a.glow;
      p.dim = a.dim;
      p.halo = a.halo;
      p.jitter = a.jitter;
      p.palette = palette;
      const rp = pokeRef.current >= 0 ? (now - pokeRef.current) / 700 : -1;
      p.ripple = rp >= 0 && rp < 1 ? rp : -1;
      if (rp >= 1) pokeRef.current = -1;

      if (gl) {
        // Quieto: la tinta se simula un rato de golpe (gotas pastel que entran y se enroscan) y se pinta ya formada.
        if (still && gl.ink && gl.ready()) {
          const pal = palette.oil ?? OIL_DEFAULT;
          const calmInk = { dt: 1 / 60, ax: 0, ay: 0, omega: 1.9, spin: 0.5, stir: 0.22, curl: 24, keep: 0.85 };
          for (let i = 0; i < 220; i++) {
            if (i % 10 === 0) {
              const an = i * 0.83, rr = 0.35 + 0.35 * ((i * 0.618) % 1);
              const c = pal[1 + ((i / 10) % 3)]!;
              ink(Math.cos(an) * rr, Math.sin(an) * rr, 0.07, -Math.sin(an) * 2.8, Math.cos(an) * 2.8, c, 0.5);
            }
            gl.render({ ...p, ink: calmInk });
          }
          p.ink = calmInk;
        }
        gl.render(p);
        // Quieto pero aún compilando (compilación en paralelo): volver a intentarlo en el siguiente fotograma.
        if (still && !gl.ready()) raf = requestAnimationFrame(frame);
      }
      else if (ctx2d) {
        // Sin WebGL 2: un orbe sencillo en 2D.
        ctx2d.clearRect(0, 0, S, SY);
        const g = ctx2d.createRadialGradient(S * 0.42, S * 0.4, S * 0.02, S / 2, S / 2, p.R);
        g.addColorStop(0, '#3a3836');
        g.addColorStop(0.85, '#141312');
        g.addColorStop(1, '#d9d2f2');
        ctx2d.fillStyle = g;
        ctx2d.beginPath();
        ctx2d.arc(S / 2, p.cy, p.R * p.sx, 0, Math.PI * 2);
        ctx2d.fill();
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      offSkin();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      gl?.dispose();
    };
  }, [size, beats, calm, still, room, roomX]);

  return (
    <div
      className={`orb ${className ?? ''}`}
      style={{ position: 'relative', width: size, height: size, cursor: onClick ? 'pointer' : undefined }}
      title={title}
      onClick={
        onClick
          ? () => {
              pokeRef.current = performance.now();
              onClick();
            }
          : undefined
      }
      onPointerDown={(ev) => {
        const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
        const rc = size * 0.36;
        Object.assign(grabRef.current, { down: true, downX: ev.clientX, downY: ev.clientY, gx: (ev.clientX - (r.left + r.width / 2)) / rc, gy: -(ev.clientY - (r.top + r.height / 2)) / rc });
      }}
      onPointerEnter={() => (hoverRef.current = true)}
      onPointerLeave={() => (hoverRef.current = false)}
    >
      <canvas ref={ref} style={{ position: 'absolute', left: (-(roomX - 1) * size) / 2, top: (-(room - 1) * size) / 2, width: size * roomX, height: size * room, pointerEvents: 'none' }} />
    </div>
  );
}
