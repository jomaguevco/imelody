/**
 * Dyli: un orbe perla blandito (como un squishy) con dos ojos en cápsula, y su cresta es un punto que flota
 * encima: el «punto de la i» de iMelody (cuerpo + punto = una «i»). En reposo es un círculo perfecto; al
 * tocarlo, aterrizar o marcar el pulso se aplasta y tiembla como gelatina, y vuelve.
 *
 * Material: sombreado de volumen profundo, brillo satinado (no espejo), brillo interior de goma translúcida,
 * grano de terciopelo, y dentro un «líquido» lila/menta/cielo que fluye; detrás, un aura iridiscente.
 *
 * Rendimiento (la app perdía fluidez con la versión anterior):
 *  - todo lo que no cambia se pinta UNA vez en lienzos aparte (cuerpo por debajo y por encima, manchas del
 *    líquido, aura, sombra, cresta); en cada fotograma solo se copian (~10 operaciones baratas);
 *  - 30 fps como mucho (un orbe que flota no necesita más);
 *  - si no se ve o la pestaña está oculta, no se dibuja; en «modo concentración» (karaoke y piano en
 *    marcha) casi se congela, para no quitarles fotogramas.
 */
import { type DyliSkin } from './skin';
import { Orb } from './Orb';
import { useEffect, useRef } from 'react';
import { createMascotGL } from './mascotGL';
import { type MascotState, mascot } from './store';
import { karaokeSinging } from './karaokeSignal';

function spring(x: number, v: number, target: number, w: number, dt: number, z = 1): [number, number] {
  const a = w * w * (target - x) - 2 * z * w * v;
  v += a * dt;
  return [x + v * dt, v];
}

const layer = (w: number, h = w) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
};

/** Grano de terciopelo (se crea una vez). */
let grainCanvas: HTMLCanvasElement | null = null;
function grainTile(): HTMLCanvasElement {
  if (grainCanvas) return grainCanvas;
  const c = layer(64);
  const g = c.getContext('2d')!;
  const img = g.createImageData(64, 64);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 115 + Math.random() * 140;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  grainCanvas = c;
  return c;
}

/**
 * La cresta: la BANDERA DE UNA CORCHEA (♪). Un mechón rojo que sale de la coronilla, sube y se riza hacia un
 * lado como la bandera de una nota musical: Dyli y su cresta forman una nota (iMelody). Trazo que se afila de la
 * base a la punta, en rojo perla (luz arriba, sombra abajo, filo de brillo). Se pinta una vez en un lienzo
 * pequeño; el pivote (la coronilla) queda en (px, py) = (0,30·CS, 0,86·CS) y desde ahí se mueve.
 */
function paintCrest(g: CanvasRenderingContext2D, CS: number, R: number): void {
  const px = CS * 0.3;
  const py = CS * 0.86;
  // Eje del mechón: sube desde la coronilla y se curva a la derecha y hacia abajo (la bandera).
  const P = [
    [px, py],
    [px - R * 0.02, py - R * 0.34],
    [px + R * 0.3, py - R * 0.42],
    [px + R * 0.34, py - R * 0.16],
  ] as const;
  const bez = (t: number): [number, number] => {
    const u = 1 - t;
    const x = u * u * u * P[0][0] + 3 * u * u * t * P[1][0] + 3 * u * t * t * P[2][0] + t * t * t * P[3][0];
    const y = u * u * u * P[0][1] + 3 * u * u * t * P[1][1] + 3 * u * t * t * P[2][1] + t * t * t * P[3][1];
    return [x, y];
  };
  const N = 40;
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const [x, y] = bez(t);
    const [x2, y2] = bez(Math.min(1, t + 0.01));
    const [x0, y0] = bez(Math.max(0, t - 0.01));
    const dx = x2 - x0;
    const dy = y2 - y0;
    const l = Math.hypot(dx, dy) || 1;
    const nx = -dy / l;
    const ny = dx / l;
    // Gruesa en la base, se afina hacia la punta (y engorda un poco en la curva, como una bandera).
    const w = R * (0.11 * (1 - t) + 0.03 + 0.05 * Math.sin(Math.PI * t) * t);
    left.push([x + nx * w * 0.5, y + ny * w * 0.5]);
    right.push([x - nx * w * 0.5, y - ny * w * 0.5]);
  }
  const path = new Path2D();
  left.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
  const [tx, ty] = bez(1);
  path.arc(tx, ty, R * 0.015, 0, Math.PI); // punta redondeada
  for (let i = right.length - 1; i >= 0; i--) path.lineTo(right[i]![0], right[i]![1]);
  path.closePath();
  const grad = g.createLinearGradient(0, py - R * 0.45, 0, py);
  grad.addColorStop(0, '#ff9aaa');
  grad.addColorStop(0.45, '#ec4560');
  grad.addColorStop(1, '#b8233f');
  g.fillStyle = grad;
  g.fill(path);
  // Filo de brillo por el borde de arriba de la curva (satinado, como el cuerpo).
  g.strokeStyle = 'rgba(255,255,255,0.6)';
  g.lineWidth = R * 0.018;
  g.lineCap = 'round';
  g.beginPath();
  for (let i = 4; i <= N * 0.75; i++) {
    const [x, y] = left[i]!;
    if (i === 4) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.stroke();
  // Base redondeada (donde nace de la cabeza).
  g.fillStyle = '#c42a46';
  g.beginPath();
  g.ellipse(px, py, R * 0.065, R * 0.035, 0, 0, Math.PI * 2);
  g.fill();
}

interface Layers {
  under: HTMLCanvasElement; // cuerpo: volumen, brillo interior, oclusión (debajo del líquido)
  over: HTMLCanvasElement; // terciopelo, satinado, filo de luz (encima del líquido)
  blobs: HTMLCanvasElement[]; // manchas del líquido
  aura: HTMLCanvasElement; // anillo iridiscente ya difuminado (se gira al copiarlo)
  shadow: HTMLCanvasElement;
  crest: HTMLCanvasElement;
  R: number;
}

function buildLayers(S: number): Layers {
  const R = S * 0.29;
  const pad = R * 0.35;
  const D = R * 2 + pad * 2;
  const c0 = D / 2;
  // --- Debajo ---
  const under = layer(D);
  let g = under.getContext('2d')!;
  g.beginPath();
  g.arc(c0, c0, R, 0, Math.PI * 2);
  g.clip();
  const fill = (f: string | CanvasGradient | CanvasPattern) => {
    g.fillStyle = f;
    g.fillRect(0, 0, D, D);
  };
  // Volumen profundo y suave (bordes más oscuros = más «gordito»).
  const base = g.createRadialGradient(c0 - R * 0.36, c0 - R * 0.46, R * 0.04, c0 - R * 0.08, c0 - R * 0.06, R * 1.42);
  base.addColorStop(0, '#ffffff');
  base.addColorStop(0.36, '#f3f0eb');
  base.addColorStop(0.7, '#dbd6cf');
  base.addColorStop(0.92, '#bab3aa');
  base.addColorStop(1, '#a39b92');
  fill(base);
  // Brillo interior: la luz atraviesa la goma y sale por abajo (translúcido, como un squishy).
  const sss = g.createRadialGradient(c0, c0 + R * 0.55, 0, c0, c0 + R * 0.5, R * 1.0);
  sss.addColorStop(0, 'rgba(248,232,244,0.6)');
  sss.addColorStop(0.6, 'rgba(240,232,250,0.2)');
  sss.addColorStop(1, 'rgba(240,232,250,0)');
  fill(sss);
  // Oclusión (peso contra el suelo).
  const ao = g.createLinearGradient(0, c0 + R * 0.45, 0, c0 + R);
  ao.addColorStop(0, 'rgba(70,62,56,0)');
  ao.addColorStop(1, 'rgba(70,62,56,0.22)');
  fill(ao);
  // --- Encima ---
  const over = layer(D);
  g = over.getContext('2d')!;
  g.save();
  g.beginPath();
  g.arc(c0, c0, R, 0, Math.PI * 2);
  g.clip();
  // Terciopelo: grano fino que se nota de cerca.
  const pat = g.createPattern(grainTile(), 'repeat');
  if (pat) {
    g.globalAlpha = 0.1;
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = pat;
    g.fillRect(0, 0, D, D);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }
  // Satinado: un brillo grande y suave (no de espejo) arriba a la izquierda…
  const sat = g.createRadialGradient(c0 - R * 0.34, c0 - R * 0.44, 0, c0 - R * 0.34, c0 - R * 0.44, R * 0.62);
  sat.addColorStop(0, 'rgba(255,255,255,0.7)');
  sat.addColorStop(0.5, 'rgba(255,255,255,0.22)');
  sat.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = sat;
  g.fillRect(0, 0, D, D);
  // …y luz de rebote fría abajo a la derecha (volumen).
  const bounce = g.createRadialGradient(c0 + R * 0.6, c0 + R * 0.62, 0, c0 + R * 0.6, c0 + R * 0.62, R * 0.7);
  bounce.addColorStop(0, 'rgba(200,216,244,0.32)');
  bounce.addColorStop(1, 'rgba(200,216,244,0)');
  g.fillStyle = bounce;
  g.fillRect(0, 0, D, D);
  g.restore();
  // Punto de brillo pequeño y nítido (vida).
  g.fillStyle = 'rgba(255,255,255,0.9)';
  g.beginPath();
  g.ellipse(c0 - R * 0.42, c0 - R * 0.5, R * 0.1, R * 0.06, -0.6, 0, Math.PI * 2);
  g.fill();
  // Filo suave (fresnel).
  const fres = g.createLinearGradient(c0 - R, c0 - R, c0 + R, c0 + R);
  fres.addColorStop(0, 'rgba(255,255,255,0.75)');
  fres.addColorStop(0.55, 'rgba(255,255,255,0.12)');
  fres.addColorStop(1, 'rgba(255,255,255,0.04)');
  g.strokeStyle = fres;
  g.lineWidth = R * 0.03;
  g.beginPath();
  g.arc(c0, c0, R * 0.985, 0, Math.PI * 2);
  g.stroke();
  // --- Manchas del líquido ---
  const blobs = ['214,200,246', '192,236,220', '186,212,246'].map((rgb) => {
    const r = R * 0.8;
    const c = layer(r * 2);
    const b = c.getContext('2d')!;
    const gr = b.createRadialGradient(r, r, 0, r, r, r);
    gr.addColorStop(0, `rgba(${rgb},0.5)`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    b.fillStyle = gr;
    b.fillRect(0, 0, r * 2, r * 2);
    return c;
  });
  // --- Aura: anillo iridiscente difuminado ---
  const AR = R * 1.6;
  const aura = layer(AR * 2);
  g = aura.getContext('2d')!;
  const conic = g.createConicGradient(0, AR, AR);
  conic.addColorStop(0, 'rgb(214,200,246)');
  conic.addColorStop(0.25, 'rgb(186,212,246)');
  conic.addColorStop(0.5, 'rgb(192,236,220)');
  conic.addColorStop(0.75, 'rgb(246,238,228)');
  conic.addColorStop(1, 'rgb(214,200,246)');
  g.fillStyle = conic;
  g.beginPath();
  g.arc(AR, AR, AR, 0, Math.PI * 2);
  g.fill();
  const mask = g.createRadialGradient(AR, AR, R * 0.95, AR, AR, AR);
  mask.addColorStop(0, 'rgba(0,0,0,0)');
  mask.addColorStop(0.2, 'rgba(0,0,0,0.6)');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  g.globalCompositeOperation = 'destination-in';
  g.fillStyle = mask;
  g.fillRect(0, 0, AR * 2, AR * 2);
  // --- Sombra ---
  const shadow = layer(R * 2, R * 0.4);
  g = shadow.getContext('2d')!;
  const sh = g.createRadialGradient(R, R * 0.2, 0, R, R * 0.2, R);
  sh.addColorStop(0, 'rgba(0,0,0,0.34)');
  sh.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = sh;
  g.fillRect(0, 0, R * 2, R * 0.4);
  // --- Cresta: el paréntesis-gorrito rojo (centrado en el cuerpo; se copia girándolo un poco) ---
  const CS = R * 0.62;
  const crest = layer(CS);
  paintCrest(crest.getContext('2d')!, CS, R);
  return { under, over, blobs, aura, shadow, crest, R };
}

/* Gestos de cuando está tranquilo. Nuevos (12-nov): «dance» (bailecito: se balancea y da dos saltitos), «peck» (dos
   picotazos rápidos hacia abajo, como un pollito), «stretch» (se estira hacia arriba entornando los ojos, como un
   bostezo) y «shake» (sacude la cabeza y la cresta se bambolea). Todos con los mismos muelles: se ven blanditos. */
/** Efectos que salen alrededor de Dyli (notas, destellos, corazones, «!»/«?»). */
type FxKind = 'note' | 'spark' | 'heart' | 'mark';
type Gesture = 'look' | 'hop' | 'glance' | 'wink' | 'curious' | 'dance' | 'peck' | 'stretch' | 'shake';

/**
 * Dyli (desde el 18-nov): el orbe sonoro. Mismas props que antes, así todos los sitios que lo usan siguen igual.
 * El pollito 3D de antes queda abajo como `LegacyChickMascot` (sin usar), por si hubiera que volver.
 */
export function Mascot(props: Parameters<typeof Orb>[0]) {
  const { onClick, getState } = props;
  // Tocarle: reacción con su sonido (mascot.poke) y luego lo que haga ese sitio (abrir su menú, un consejo…).
  const click = onClick
    ? () => {
        mascot.poke(getState().mood === 'sleep');
        onClick();
      }
    : undefined;
  return <Orb {...props} onClick={click} />;
}

export function LegacyChickMascot({
  size = 72,
  getState,
  beats = true,
  onClick,
  className,
  title,
  calm = false,
  skin,
}: {
  /** Traje fijo (para las vistas previas); sin él, el que eligió el usuario. */
  skin?: DyliSkin;
  size?: number;
  getState: () => MascotState;
  beats?: boolean;
  onClick?: () => void;
  className?: string;
  title?: string;
  /** Tranquilo: no muestra «pensando» (los tres puntos) ni reacciona (p. ej. en la pantalla de carga). */
  calm?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(getState);
  const skinRef = useRef(skin);
  skinRef.current = skin;
  stateRef.current = getState;
  const pokeRef = useRef(0);
  const hoverRef = useRef(0);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const S = Math.round(size * dpr);
    canvas.width = S;
    canvas.height = S;
    const L = buildLayers(S);
    // Dyli en 3D (WebGL): si no hay WebGL, se queda el dibujo 2D de siempre.
    const glCanvas = glRef.current;
    // Se pinta al doble y se reduce (antialias): el borde de la esfera salía dentado.
    const SS = dpr >= 2 ? 1 : 2;
    if (glCanvas) {
      glCanvas.width = S * SS;
      glCanvas.height = S * SS;
    }
    const glr = glCanvas ? createMascotGL(glCanvas) : null;
    const R0 = L.R;

    let visible = true;
    const io = new IntersectionObserver((e) => (visible = e[0]?.isIntersecting ?? true));
    io.observe(canvas);

    const look = { tx: 0, ty: 0, at: 0 };
    let moveQueued = false;
    let lastEv: PointerEvent | null = null;
    // El puntero se lee como mucho una vez por fotograma (no un getBoundingClientRect por evento).
    const onMove = (e: PointerEvent) => {
      lastEv = e;
      moveQueued = true;
    };
    window.addEventListener('pointermove', onMove, { passive: true });

    const t0 = performance.now();
    const a = {
      t: 0,
      jump: 0, jv: 0,
      sq: 0, sqv: 0, // aplastamiento de gelatina (0 = círculo perfecto)
      pulse: 0, pv: 0,
      lx: 0, lxv: 0, ly: 0, lyv: 0,
      eyeH: 1, eyeHv: 0,
      crestX: 0, crestXv: 0, crestY: 0, crestYv: 0, crestR: 0, crestRv: 0,
      zAt: 0, // última «z» al dormir
      // Transición de expresión de cada ojo: el actual se cierra y el nuevo se abre con un pequeño rebote.
      eyeTr: { '-1': { from: 'capsule', to: 'capsule', t0: 0 }, '1': { from: 'capsule', to: 'capsule', t0: 0 } } as Record<string, { from: string; to: string; t0: number }>,
      // Reacciones expresivas.
      lastReact: 0,
      hops: 0, // saltitos que le quedan (celebrar)
      celebUntil: 0, // celebrando (ojos felices, vaivén)
      laughUntil: 0, // se ríe a carcajadas
      angryUntil: 0, // se enoja (se pone rojo)
      cryUntil: 0, // llora (lágrimas 3D)
      anger: 0, // 0-1, suavizado (para el color de la cara)
      cry: 0, // 0-1, suavizado (para las lágrimas)
      dance: 0, // 0-1: bailando al ritmo de lo que suena
      loveUntil: 0,
      questionUntil: 0,
      qDir: 1,
      jumpAt: 0, // salto pendiente tras la anticipación
      jumpV: 0,
      roll: 0, rollv: 0, // inclinación del cuerpo
      sadUntil: 0,
      sad: 0,
      dizzyUntil: 0,
      excitedUntil: 0,
      brow: 0, // cuánto se ven las cejas (0-1)
      browKind: 'raised' as 'raised' | 'worried' | 'focused' | 'angry',
      wig: 0, // meneo de alegría (afinada)
      pokes: [] as number[],
      lastHover: 0,
      fx: [] as { k: FxKind; x: number; y: number; vx: number; vy: number; born: number; life: number; ch?: string; red?: boolean; size: number }[],
      zs: [] as { born: number; x: number; s: number }[],
      aura: 0,
      blinkAt: t0 + 2500,
      blink: 0,
      happy: 0,
      sleep: 0,
      surprise: 0,
      flow: 0,
      lastBeat: 0,
      lastCheer: 0,
      lastPoke: 0,
      lastActive: t0,
      gesture: null as null | { kind: Gesture; at: number; dir: number },
      nextGesture: t0 + 5000 + Math.random() * 4000,
    };
    // Diagnóstico (solo con «imelody.debug» = 1): lanzar un gesto a mano para verlo.
    try {
      if (localStorage.getItem('imelody.debug') === '1')
        (window as unknown as { __dyliGesture?: (k: Gesture) => void }).__dyliGesture = (kind) => {
          a.gesture = { kind, at: performance.now(), dir: 1 };
          if (kind === 'dance' && a.jump === 0) {
            a.jv = 1.1;
            a.hops = 1;
          }
          if (kind === 'hop' && a.jump === 0) a.jv = 1.3;
          if (kind === 'shake') a.crestRv += 6;
        };
      if (localStorage.getItem('imelody.debug') === '1') (window as unknown as { __dyliReact?: (k: string) => void }).__dyliReact = (k) => mascot.react(k as never);
      if (localStorage.getItem('imelody.debug') === '1') (window as unknown as { __dyliBeat?: () => void }).__dyliBeat = () => mascot.beat(false);
    } catch {
      /* sin almacenamiento */
    }
    let raf = 0;
    let last = performance.now();
    let drawnAt = 0;
    let singCheckAt = 0;
    let singingNow = false;

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (!visible || document.hidden) {
        last = now;
        return;
      }
      // A la frecuencia de la pantalla (cada fotograma solo copia capas ya pintadas: es barato); en modo
      // concentración (karaoke, piano), 4 fps. Con el tope de 30 fps se veía trabado.
      // Con el karaoke cantando (aunque sea en otra ventana), 4 fps: el karaoke necesita la gráfica. Si no, a la
      // frecuencia de la pantalla (un tope de 60 fps en una pantalla de 120 Hz saltaba a veces dos fotogramas y Dyli
      // se veía a tirones; lo notó el usuario).
      if (now - singCheckAt > 1000) {
        singCheckAt = now;
        singingNow = karaokeSinging();
      }
      const minGap = mascot.focused || singingNow ? 250 : 0;
      if (now - drawnAt < minGap) return;
      drawnAt = now;
      const dt = Math.min(0.06, (now - last) / 1000);
      last = now;
      a.t += dt;
      if (moveQueued && lastEv) {
        moveQueued = false;
        const r = canvas.getBoundingClientRect();
        const dx = lastEv.clientX - (r.left + r.width / 2);
        const dy = lastEv.clientY - (r.top + r.height / 2);
        const d = Math.hypot(dx, dy) || 1;
        const k = Math.min(1, d / 320);
        look.tx = (dx / d) * k;
        look.ty = (dy / d) * k;
        look.at = now;
      }
      const st = stateRef.current();
      const mood = st.mood;
      const busy = !calm && mascot.busy;
      if (mood !== 'idle' || busy || now - look.at < 4000 || now - mascot.beatAt < 3000 || now - mascot.cheerAt < 4000) a.lastActive = now;
      // Si no pasa nada en 45 s, se duerme (y le salen «z» de la cabeza).
      const sleepy = mood === 'sleep' || (mood === 'idle' && now - a.lastActive > 45000);
      if (sleepy) mascot.fellAsleep();
      else mascot.awake();

      if (beats && mascot.beatAt > a.lastBeat) {
        a.lastBeat = mascot.beatAt;
        a.sqv += mascot.accent ? 2.6 : 1.4; // gelatina al pulso
        a.crestRv += (mascot.accent ? 3 : 1.6) * (Math.random() < 0.5 ? -1 : 1);
      }
      if (!calm && mascot.cheerAt > a.lastCheer) {
        a.lastCheer = mascot.cheerAt;
        if (a.jump === 0) a.jv = 2.6;
        a.sqv -= 2;
      }
      // Efectos alrededor (notas, destellos, corazones, «!»/«?»): pocos y baratos.
      const spawn = (k: FxKind, n: number, extra: { ch?: string; red?: boolean } = {}) => {
        for (let i = 0; i < n && a.fx.length < 36; i++) {
          // Destellos: estallan hacia fuera desde el borde del cuerpo; notas y corazones suben desde encima de la cabeza.
          const ang = k === 'spark' ? -Math.PI / 2 + (Math.random() - 0.5) * 3.4 : -Math.PI / 2 + (Math.random() - 0.5) * (k === 'mark' ? 0 : 1.4);
          const sp = k === 'spark' ? 0.9 + Math.random() * 0.8 : k === 'mark' ? 0 : 0.35 + Math.random() * 0.3;
          const sx0 = k === 'spark' ? Math.cos(ang) * 1.08 : k === 'mark' ? 0.75 : (Math.random() - 0.5) * 1.3;
          const sy0 = k === 'spark' ? Math.sin(ang) * 1.08 : k === 'mark' ? -1.15 : -1.05 - Math.random() * 0.15;
          // Notas: una a cada lado de la cresta, subiendo despacio y separándose un poco (nada al azar: antes salían
          // en sitios y velocidades aleatorias y se veía desordenado).
          const side = i % 2 === 0 ? -1 : 1;
          const note = k === 'note';
          a.fx.push({
            k,
            x: note ? side * (0.42 + Math.random() * 0.06) : sx0,
            y: note ? -1.0 : sy0,
            vx: note ? side * 0.06 : Math.cos(ang) * sp,
            vy: note ? -0.34 : Math.sin(ang) * sp,
            born: now + i * (note ? 320 : 25),
            life: k === 'spark' ? 650 : k === 'mark' ? 1100 : note ? 1800 : 1500,
            size: k === 'note' ? 0.36 : k === 'heart' ? 0.2 + Math.random() * 0.06 : k === 'mark' ? 0.5 : 0.07 + Math.random() * 0.05,
            ch: extra.ch ?? (k === 'note' ? (i % 2 === 0 ? '♪' : '♫') : undefined),
            red: extra.red ?? Math.random() < 0.45,
          });
        }
      };
      /** Salto con anticipación: primero se encoge (como un muelle) y ~110 ms después sale disparado. */
      const leap = (v: number) => {
        if (a.jump > 0 || a.jumpAt) return;
        a.sqv += 3.2;
        a.jumpAt = now + 110;
        a.jumpV = v;
      };
      const startReaction = (kind: string) => {
        a.lastActive = now;
        if (kind === 'celebrate') {
          // Se agacha, salta dos veces balanceándose, ojos felices ^^ y mejillas.
          a.hops = 2;
          leap(2.5);
          a.celebUntil = now + 1700;
          a.crestRv += 5;
          if (!a.fx.some((f) => f.k === 'note')) spawn('note', 2);
        } else if (kind === 'surprise') {
          // Respingo: se estira hacia arriba, ojos redondos grandes, cejas arriba, echa la cabeza atrás.
          a.surprise = 1;
          a.sqv -= 2.4;
          a.lyv -= 3;
          a.rollv += (Math.random() < 0.5 ? -1 : 1) * 1.2;
          a.brow = 1;
          a.browKind = 'raised';
          spawn('mark', 1, { ch: '!' });
        } else if (kind === 'question') {
          // Ladea la cabeza y la mantiene, un ojo más grande que el otro.
          a.questionUntil = now + 1800;
          a.qDir = Math.random() < 0.5 ? -1 : 1;
          a.brow = 1;
          a.browKind = 'worried';
          a.crestRv += 3;
          spawn('mark', 1, { ch: '?' });
        } else if (kind === 'sad') {
          // Se desinfla un poco, mira al suelo, se inclina y la cresta cae.
          a.sadUntil = now + 2600;
          a.sqv += 1.5;
        } else if (kind === 'love') {
          // Ojos felices, mejillas, se mece de lado a lado.
          a.loveUntil = now + 1800;
          a.excitedUntil = now + 900;
          spawn('heart', 3, { red: true });
          leap(1.3);
        } else if (kind === 'dizzy') {
          a.dizzyUntil = now + 2300;
          a.crestRv += 8;
          a.rollv += 3;
        } else if (kind === 'excited') {
          a.excitedUntil = now + 700;
          leap(1.1);
        } else if (kind === 'laugh') {
          // Se ríe a carcajadas: ojos ^^ cerrados, abre y cierra el pico, rebota y se bambolea.
          a.laughUntil = now + 2200;
          a.hops = 2;
          leap(1.3);
          a.crestRv += 4;
        } else if (kind === 'angry') {
          // Se enoja: se pone rojo, frunce el ceño, entorna los ojos, se infla y tiembla.
          a.angryUntil = now + 2300;
          a.sqv += 3;
          a.brow = 1;
          a.browKind = 'angry';
          a.crestRv += 5;
        } else if (kind === 'cry') {
          // Llora: ojos apretados, cejas de pena, lágrimas que le caen por las mejillas, se desinfla y solloza.
          a.cryUntil = now + 3400;
          a.sqv += 1.5;
          a.brow = 1;
          a.browKind = 'worried';
        }
      };
      if (!calm && mascot.reaction && mascot.reaction.at > a.lastReact) {
        a.lastReact = mascot.reaction.at;
        startReaction(mascot.reaction.kind);
      }
      if (hoverRef.current > a.lastHover) {
        a.lastHover = hoverRef.current;
        if (now - a.excitedUntil > 4000 && !sleepy) startReaction('excited');
      }
      if (pokeRef.current > a.lastPoke) {
        a.lastPoke = pokeRef.current;
        // Cuántas veces seguidas lo tocas: 1 sorpresa, 2-3 cariño, 4 o más se marea.
        a.pokes = [...a.pokes.filter((t) => now - t < 2500), now];
        // Cosquillas: al tercer toque se ríe; al cuarto, se marea.
        // Si estaba dormido, despertarlo le enfada (un poco, de broma).
        if (a.sleep > 0.6 && a.pokes.length === 1) mascot.react('angry');
        else if (a.pokes.length >= 4) mascot.react('dizzy');
        else if (a.pokes.length === 3) mascot.react('laugh');
        else if (a.pokes.length >= 2) mascot.react('love');
        else mascot.react('surprise');
        if (!(a.sleep > 0.6 && a.pokes.length === 1)) a.surprise = 1;
        a.sqv += 5; // al tocarlo, se aplasta como un squishy…
        a.crestRv += 7 * (Math.random() < 0.5 ? -1 : 1);
        if (a.jump === 0) a.jv = 1.6; // …y rebota
        a.lastActive = now;
      }
      if (mood === 'tuned' && a.jump === 0 && Math.random() < dt * 0.5) a.jv = 1.4;
      if (!sleepy && mood === 'idle' && !busy && now > a.nextGesture) {
        const kinds: Gesture[] = ['look', 'glance', 'hop', 'wink', 'curious', 'look', 'dance', 'peck', 'stretch', 'shake'];
        const kind = kinds[Math.floor(Math.random() * kinds.length)]!;
        a.gesture = { kind, at: now, dir: Math.random() < 0.5 ? -1 : 1 };
        if (kind === 'hop' && a.jump === 0) a.jv = 1.3;
        if (kind === 'dance' && a.jump === 0) {
          a.jv = 1.1;
          a.hops = 1;
        }
        if (kind === 'shake') a.crestRv += 6 * (Math.random() < 0.5 ? -1 : 1);
        a.nextGesture = now + 7000 + Math.random() * 6000;
      }
      const g = a.gesture && now - a.gesture.at < 1800 ? a.gesture : null;
      const gp = g ? (now - g.at) / 1800 : 0;

      if (a.jumpAt && now >= a.jumpAt) {
        a.jumpAt = 0;
        if (a.jump === 0) a.jv = a.jumpV;
        a.sqv -= 1.6; // se estira un poco al despegar
      }
      a.jv -= 10 * dt;
      a.jump = Math.max(0, a.jump + a.jv * dt);
      if (a.jump === 0 && a.jv < 0) {
        if (a.jv < -0.8) a.sqv += -a.jv * 2.2; // aterriza: se aplasta y tiembla
        a.jv = 0;
        if (a.hops > 0) {
          a.hops--;
          a.jv = 1.9; // otro saltito (celebrando)
          a.rollv += (a.hops % 2 ? 2.2 : -2.2);
        }
      }
      // Gelatina: muelle poco amortiguado (tiembla un par de veces y vuelve al círculo).
      // Estirarse (gesto «stretch»): se alarga despacio hacia arriba y vuelve con un temblor de gelatina.
      const stretchSq = g?.kind === 'stretch' ? -0.05 * Math.sin(Math.PI * Math.min(1, gp * 1.4)) : 0;
      // Picotazos: dos aplastones rápidos al bajar la cabeza.
      if (g?.kind === 'peck' && gp < 0.5) a.sqv += Math.max(0, Math.sin(gp * Math.PI * 8)) * 18 * dt;
      // Emociones: orgullo (saca pecho: más alto), enfado (se infla a lo ancho), vergüenza (se encoge un poco).
      const emoSq =
        now < a.angryUntil ? 0.07 + 0.012 * Math.sin(a.t * 40) // se infla de rabia y tiembla
        : now < a.cryUntil ? 0.035 + 0.015 * Math.max(0, Math.sin(a.t * 7)) // desinflado, sollozando
        : now < a.laughUntil ? 0.035 * Math.abs(Math.sin(a.t * 13)) // carcajadas
        : a.dance > 0.05 ? 0.03 * a.dance * Math.max(0, 1 - ((performance.now() - mascot.beatAt) / Math.max(200, mascot.beatGap)) * 2)
        : 0;
      [a.sq, a.sqv] = spring(a.sq, a.sqv, a.jv > 0.4 ? -0.035 : stretchSq + emoSq, 12, dt, 0.36);
      a.sq = Math.max(-0.055, Math.min(0.2, a.sq)); // al estirarse (saltando) poco: si no, parece un huevo
      [a.pulse, a.pv] = spring(a.pulse, a.pv, 0, 14, dt, 0.5);
      let ltx = look.tx;
      let lty = look.ty;
      if (mood === 'thinking') [ltx, lty] = [0.5 * Math.sin(a.t * 0.9), -0.8];
      else if (mood === 'sharp') [ltx, lty] = [0, -0.95];
      else if (mood === 'flat') [ltx, lty] = [0, 0.95];
      else if (sleepy) [ltx, lty] = [0, 0.3];
      else if (now < a.sadUntil) [ltx, lty] = [0.15, 0.55];
      else if (now < a.questionUntil) [ltx, lty] = [0.35 * a.qDir, -0.25];
      else if (now < a.angryUntil) [ltx, lty] = [0.2 * Math.sin(a.t * 3), 0.2];
      else if (now < a.cryUntil) [ltx, lty] = [0.1 * Math.sin(a.t * 1.3), 0.45];
      else if (now < a.laughUntil) [ltx, lty] = [0, -0.3];
      else if (a.dance > 0.05) [ltx, lty] = [0.35 * a.dance * Math.cos(Math.PI * (mascot.beatCount + Math.min(1, (performance.now() - mascot.beatAt) / Math.max(200, mascot.beatGap)))), -0.1];
      else if (g?.kind === 'look') [ltx, lty] = [Math.sin(gp * Math.PI * 2) * 0.9 * g.dir, 0];
      else if (g?.kind === 'glance') [ltx, lty] = [0.7 * g.dir * Math.sin(Math.PI * gp), -0.3 * Math.sin(Math.PI * gp)];
      else if (g?.kind === 'peck') [ltx, lty] = [0.1 * g.dir, gp < 0.5 ? 0.9 * Math.max(0, Math.sin(gp * Math.PI * 8)) : 0];
      else if (g?.kind === 'shake') [ltx, lty] = [0.75 * Math.sin(gp * Math.PI * 8) * (1 - gp), 0];
      else if (g?.kind === 'stretch') [ltx, lty] = [0, -0.6 * Math.sin(Math.PI * gp)];
      else if (g?.kind === 'dance') [ltx, lty] = [0.5 * Math.sin(gp * Math.PI * 6), -0.15];
      else if (now - look.at > 6000) [ltx, lty] = [0.15 * Math.sin(a.t * 0.35), 0];
      [a.lx, a.lxv] = spring(a.lx, a.lxv, ltx, 7.5, dt);
      [a.ly, a.lyv] = spring(a.ly, a.lyv, lty, 7.5, dt);
      [a.crestX, a.crestXv] = spring(a.crestX, a.crestXv, a.lx * 0.4, 7, dt, 0.45);
      [a.crestY, a.crestYv] = spring(a.crestY, a.crestYv, a.jv * 0.1 + a.sq * 0.8, 9, dt, 0.35);
      // Bamboleo de la cresta: la empujan los saltos, el pulso, los toques y girar la cabeza.
      a.crestRv += (-a.lxv * 0.04 - a.sqv * 0.08) * dt * 60 * 0.15;
      [a.crestR, a.crestRv] = spring(a.crestR, a.crestRv, 0, 9, dt, 0.3);
      a.crestR = Math.max(-0.6, Math.min(0.6, a.crestR));
      // Inclinación de todo el cuerpo: ladeo de duda, vaivén de cariño y celebración, mareo, desánimo.
      const dz = now < a.dizzyUntil ? (a.dizzyUntil - now) / 2300 : 0;
      const rollT =
        now < a.questionUntil ? 0.2 * a.qDir
        : now < a.loveUntil ? 0.13 * Math.sin(a.t * 4.5)
        : dz > 0 ? 0.2 * dz * Math.sin(a.t * 7)
        : now < a.sadUntil ? -0.07
        : now < a.laughUntil ? 0.13 * Math.sin(a.t * 17)
        : now < a.angryUntil ? 0.05 * Math.sin(a.t * 30)
        : now < a.cryUntil ? 0.035 * Math.sin(a.t * 7)
        : a.dance > 0.05 ? 0.16 * a.dance * Math.cos(Math.PI * (mascot.beatCount + Math.min(1, (performance.now() - mascot.beatAt) / Math.max(200, mascot.beatGap))))
        : g?.kind === 'dance' ? 0.17 * Math.sin(gp * Math.PI * 6)
        : a.lx * 0.06 + a.wig * 0.06 * Math.sin(a.t * 11);
      [a.roll, a.rollv] = spring(a.roll, a.rollv, rollT, 9, dt, 0.32);
      a.roll = Math.max(-0.35, Math.min(0.35, a.roll));
      const eyeTarget = mood === 'thinking' ? 0.62 : mood === 'listening' ? 0.8 + st.level * 0.45 : mood === 'sharp' || mood === 'flat' ? 0.85 : 1;
      // Al estirarse entorna los ojos (como un bostezo).
      // Al estirarse entorna los ojos; enojado, los entorna con rabia.
      const eyeWant = now < a.angryUntil ? eyeTarget * 0.5 : g?.kind === 'stretch' ? eyeTarget * (1 - 0.65 * Math.sin(Math.PI * gp)) : eyeTarget;
      [a.eyeH, a.eyeHv] = spring(a.eyeH, a.eyeHv, eyeWant, 16, dt, 0.6);
      const auraTarget = (mood === 'thinking' || busy ? 0.9 : mood === 'listening' ? 0.35 + st.level * 0.6 : mood === 'tuned' ? 1 : mood === 'sharp' || mood === 'flat' ? 0.4 : sleepy ? 0.05 : 0.28) * (st.halo ?? 1);
      a.aura += (auraTarget - a.aura) * (1 - Math.exp(-dt * 2.5));
      const flowTarget = mood === 'thinking' || busy ? 2.2 : mood === 'listening' ? 1 + st.level * 2 : sleepy ? 0.15 : 0.5;
      a.flow += (flowTarget - a.flow) * (1 - Math.exp(-dt * 2));
      const happyTarget = (mood === 'happy' || mood === 'tuned' || now - mascot.cheerAt < 1600) && a.surprise < 0.3 ? 1 : 0;
      a.happy += (happyTarget - a.happy) * (1 - Math.exp(-dt * 9));
      a.sleep += ((sleepy ? 1 : 0) - a.sleep) * (1 - Math.exp(-dt * 2));
      a.surprise = Math.max(0, a.surprise - dt * 1.4);
      a.sad += ((now < a.sadUntil ? 1 : 0) - a.sad) * (1 - Math.exp(-dt * 4));
      // Cejas: aparecen con la sorpresa, la duda, la tristeza, el afinador fuera de nota y al pensar.
      const browWant =
        now < a.angryUntil ? 'angry' : now < a.cryUntil ? 'worried' : a.surprise > 0.3 ? 'raised' : a.sad > 0.3 || mood === 'sharp' || mood === 'flat' || now - a.lastReact < 1500 && mascot.reaction?.kind === 'question' ? 'worried' : mood === 'thinking' || busy ? 'focused' : null;
      if (browWant) a.browKind = browWant;
      // Emociones suavizadas (el color de la cara y las lágrimas entran y salen poco a poco).
      a.anger += ((now < a.angryUntil ? 1 : 0) - a.anger) * (1 - Math.exp(-dt * 6));
      a.cry += ((now < a.cryUntil ? 1 : 0) - a.cry) * (1 - Math.exp(-dt * 4));
      // Baila mientras le llegan pulsos (metrónomo, «¿Qué suena?»): hasta 1,6 pulsos sin ninguno, sigue bailando.
      const dancing = !sleepy && mascot.beatGap > 0 && performance.now() - mascot.beatAt < mascot.beatGap * 1.6;
      a.dance += ((dancing ? 1 : 0) - a.dance) * (1 - Math.exp(-dt * 5));
      a.brow += ((browWant ? 1 : 0) - a.brow) * (1 - Math.exp(-dt * 8));
      a.wig += ((mood === 'tuned' ? 1 : 0) - a.wig) * (1 - Math.exp(-dt * 4));
      if (now > a.blinkAt) {
        a.blink = 1;
        a.blinkAt = now + 2200 + Math.random() * 4200;
      }
      a.blink = Math.max(0, a.blink - dt * 8);

      // --- Dibujo: solo copias de capas ya pintadas + ojos ---
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, S, S);
      const scale = 1 + a.pulse * 0.05;
      const R = R0 * scale;
      // Respiración blandita (como el orbe de Meta AI: nunca quieto del todo): se ensancha y se estira muy
      // poco, con dos ondas lentas desfasadas, y al marcar el pulso o tocarlo tiembla como gelatina.
      const breath = 0.016 * Math.sin(a.t * (sleepy ? 1.0 : 1.8)) + 0.006 * Math.sin(a.t * 3.1 + 1.2);
      const sx = 1 + a.sq + breath + a.sad * 0.04;
      const sy = 1 - a.sq - breath * 0.8 - a.sad * 0.05;
      const cx = S / 2;
      const ground = S * 0.56 + R0 * 1.12;
      const cy = ground - R * sy * 1.04 - a.jump * S * 0.14 + Math.sin(a.t * 1.3) * S * 0.01;

      /** Qué ojos pone: mareo ✕, asombro ★, enfado (entornados), felices ^^ (celebrar, cariño, risa, orgullo, vergüenza)… */
      const eyeFor = (sd: number, winkEye: number): string =>
        now < a.dizzyUntil ? 'x'
        : now < a.cryUntil ? 'line'
        : now < a.celebUntil || now < a.loveUntil || now < a.laughUntil || a.dance > 0.5 ? 'smile'
        : a.sleep > 0.6 ? 'line'
        : (winkEye === sd || a.happy > 0.5) && a.sleep < 0.5 ? 'smile'
        : a.surprise > 0.4 ? 'round'
        : 'capsule';
      let fxS = cx;
      let fyS = cy;
      if (glr) {
        // --- Dyli en 3D ---
        const turn = a.lx * 0.55 + a.wig * Math.sin(a.t * 11) * 0.12;
        const tilt = a.ly * 0.42 + a.sad * 0.12;
        fxS = cx + Math.sin(turn) * R * 0.98 * sx;
        fyS = cy + R * (Math.sin(tilt) * 0.55 + 0.05) * sy;
        const winkEye = g?.kind === 'wink' && gp < 0.45 ? g.dir : 0;
        const curiousEye = g?.kind === 'curious' ? g.dir : 0;
        const STYLE: Record<string, number> = { capsule: 0, smile: 1, round: 2, line: 3, x: 4, star: 5 };
        const styles: [number, number] = [0, 0];
        const vss: [number, number] = [1, 1];
        const bigs: [number, number] = [1, 1];
        [-1, 1].forEach((sd, idx) => {
          const want =
            eyeFor(sd, winkEye);
          const tr = a.eyeTr[String(sd)]!;
          if (want !== tr.to) {
            tr.from = tr.to;
            tr.to = want;
            tr.t0 = now;
          }
          const q = Math.min(1, (now - tr.t0) / 160);
          if (q < 0.5) {
            styles[idx] = STYLE[tr.from] ?? 0;
            vss[idx] = 1 - q * 2;
          } else {
            const u = (q - 0.5) * 2;
            styles[idx] = STYLE[tr.to] ?? 0;
            vss[idx] = q >= 1 ? 1 : 1 + 2.2 * Math.pow(u - 1, 3) + 1.2 * Math.pow(u - 1, 2);
          }
          bigs[idx] = (curiousEye === sd ? 1 + 0.22 * Math.sin(Math.PI * gp) : 1) * (now < a.excitedUntil ? 1.18 : 1) * (1 + a.surprise * 0.12) * (now < a.questionUntil ? (sd === a.qDir ? 1.2 : 0.88) : 1);
        });
        const wave = a.happy * 0.18 * Math.sin(a.t * 9);
        const droop = a.sleep * 1.15 + a.sad * 0.5 + a.wig * Math.sin(a.t * 11) * 0.2;
        glr.render({
          size: S * SS,
          cx: cx * SS,
          cy: cy * SS,
          R: R * SS,
          time: a.t,
          sx,
          sy,
          turn,
          tilt,
          eyeStyle: styles,
          eyeVS: vss,
          eyeBig: bigs,
          eyeH: a.eyeH,
          blink: a.blink,
          sad: a.sad,
          // Mejillas: también con risa, orgullo y, sobre todo, vergüenza (colorado).
          happy: Math.max(a.happy, now < a.loveUntil || now < a.celebUntil || now < a.laughUntil ? 1 : 0, a.dance * 0.6),
          roll: a.roll,
          beakOpen: Math.max(mascot.beakOpen(now), a.surprise > 0.4 ? 0.8 : 0, now < a.celebUntil ? 0.55 : 0, now < a.laughUntil ? 0.35 + 0.35 * Math.sin(a.t * 22) : 0, now < a.cryUntil ? 0.12 + 0.08 * Math.sin(a.t * 7) : 0, mood === 'listening' ? Math.min(1, st.level * 1.6) : 0),
          crestAngle: a.lx * 0.3 + a.crestR + wave + droop,
          crestLag: a.crestY * 0.18,
          aura: Math.min(1, a.aura),
          groundY: ground * SS,
          shadowScale: Math.max(0.35, 1 - a.jump * 0.6) * (1 + a.sq * 0.6),
          shadowAlpha: Math.max(0.35, 1 - a.jump * 0.6),
          browKind: a.browKind === 'raised' ? 0 : a.browKind === 'worried' ? 1 : a.browKind === 'angry' ? 3 : 2,
          // Emociones en el cuerpo 3D: rojo de enfado y lágrimas que caen (fase continua).
          mood: [a.anger, a.cry, (a.t * 0.55) % 1],
          brow: a.sleep > 0.5 ? 0 : a.brow,
          skin: 0,
        });
      } else {
      if (a.aura > 0.02) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, a.aura);
        // Misma transformación que el cuerpo: se mueve, se aplasta y respira con él (antes solo le seguía la posición).
        ctx.translate(cx, cy);
        ctx.scale(sx * scale, sy * scale);
        ctx.rotate(a.t * 0.7);
        const AR = L.aura.width / 2;
        ctx.drawImage(L.aura, -AR, -AR, AR * 2, AR * 2);
        ctx.restore();
      }
      const shs = Math.max(0.35, 1 - a.jump * 0.6) * (1 + a.sq * 0.6);
      ctx.globalAlpha = Math.max(0.35, 1 - a.jump * 0.6);
      ctx.drawImage(L.shadow, cx - R0 * shs, ground - R0 * 0.2 * shs, R0 * 2 * shs, R0 * 0.4 * shs);
      ctx.globalAlpha = 1;

      // Cuerpo (aplastado como gelatina; en reposo, círculo perfecto).
      const D = L.under.width;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(sx * scale, sy * scale);
      ctx.drawImage(L.under, -D / 2, -D / 2);
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, R0, 0, Math.PI * 2);
      ctx.clip();
      const ft = a.t * (0.3 + a.flow * 0.3);
      ctx.globalAlpha = 0.7 + a.aura * 0.3;
      L.blobs.forEach((b, k) => {
        const ph = (k * Math.PI * 2) / 3;
        const bx = Math.cos(ft + ph) * R0 * 0.42;
        const by = Math.sin(ft * 1.3 + ph) * R0 * 0.38;
        ctx.drawImage(b, bx - b.width / 2, by - b.height / 2);
      });
      ctx.globalAlpha = 1;
      ctx.restore();
      ctx.drawImage(L.over, -D / 2, -D / 2);
      ctx.restore();

      // Cresta: el paréntesis-gorrito rojo. Va pegado a la coronilla (sube y baja con el aplastamiento), se
      // queda un poco atrás al saltar y se ladea al mirar a los lados.
      {
        // Nace de la coronilla y se mueve con ella: gira hacia donde mira, sube y baja con el aplastamiento,
        // se queda atrás al saltar, se bambolea como gelatina (muelle propio), ondea contento y cae dormido.
        const CS = L.crest.width;
        const top = cy - R * sy;
        const hx = cx + (Math.sin(a.lx * 0.55) * 0.24 + a.crestX * 0.1) * R * sx;
        const hy = top + R * 0.04 - a.crestY * R0 * 0.18 + a.ly * R * 0.04;
        const wave = a.happy * 0.18 * Math.sin(a.t * 9);
        const droop = a.sleep * 0.75 + a.sad * 0.5 + a.wig * Math.sin(a.t * 11) * 0.2;
        ctx.save();
        ctx.translate(hx, hy);
        ctx.rotate(-0.12 + a.lx * 0.3 + a.crestR + wave + droop);
        ctx.scale(scale * sx, scale * sy * (1 - a.sleep * 0.15));
        ctx.drawImage(L.crest, -CS * 0.3, -CS * 0.86);
        ctx.restore();
      }

      // --- Cara, envuelta en la esfera ---
      // Al girar la cabeza (mirar a un lado) los rasgos siguen la curva: cada ojo está en su ángulo sobre la
      // esfera, el lejano se estrecha y se acerca al borde, el cercano se ensancha. Así no parece una pegatina.
      const turn = a.lx * 0.55 + a.wig * Math.sin(a.t * 11) * 0.12;
      const tilt = a.ly * 0.42 + a.sad * 0.12;
      const fy = cy + R * (Math.sin(tilt) * 0.55 + 0.05) * sy;
      const vcos = Math.cos(tilt);
      const fx = cx + Math.sin(turn) * R * 0.98 * sx;
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#121010';
      ctx.fillStyle = '#121010';
      const closed = Math.max(a.sleep, a.blink);
      const eyeX: Record<string, number> = {};
      const eyeW: Record<string, number> = {};
      for (const sd of [-1, 1]) {
        const th = sd * 0.33 + turn;
        eyeX[sd] = cx + Math.sin(th) * R * sx;
        eyeW[sd] = Math.max(0.2, Math.cos(th));
      }
      // Mejillas (también sobre la esfera).
      if (a.happy > 0.05) {
        ctx.fillStyle = `rgba(236,178,196,${0.4 * a.happy})`;
        for (const sd of [-1, 1]) {
          const th = sd * 0.55 + turn;
          const k = Math.cos(th);
          if (k < 0.25) continue;
          ctx.beginPath();
          ctx.ellipse(cx + Math.sin(th) * R * sx, fy + R * 0.17 * vcos, R * 0.1 * k, R * 0.055 * vcos, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#121010';
      }
      const winkEye = g?.kind === 'wink' && gp < 0.45 ? g.dir : 0;
      const curiousEye = g?.kind === 'curious' ? g.dir : 0;
      /** Dibuja un ojo con su forma, ancho (curva de la esfera) y alto (escala vertical de la transición). */
      const drawEye = (style: string, ex: number, wk: number, vs: number, sd: number) => {
        if (vs <= 0.02) return;
        ctx.save();
        ctx.translate(ex, fy);
        ctx.scale(wk, vs * vcos);
        if (style === 'x') {
          const k = R * 0.07;
          ctx.lineWidth = R * 0.06;
          ctx.beginPath();
          ctx.moveTo(-k, -k);
          ctx.lineTo(k, k);
          ctx.moveTo(k, -k);
          ctx.lineTo(-k, k);
          ctx.stroke();
        } else if (style === 'star') {
          const pr = R * (0.15 + 0.02 * Math.sin(a.t * 18));
          ctx.beginPath();
          for (let k = 0; k < 8; k++) {
            const ang = (k * Math.PI) / 4 - Math.PI / 2;
            const rr = k % 2 === 0 ? pr : pr * 0.32;
            if (k === 0) ctx.moveTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
            else ctx.lineTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
          }
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.9)';
          ctx.beginPath();
          ctx.arc(pr * 0.18, -pr * 0.2, pr * 0.14, 0, Math.PI * 2);
          ctx.fill();
        } else if (style === 'smile') {
          ctx.lineWidth = R * 0.095;
          ctx.beginPath();
          ctx.arc(0, R * 0.06, R * 0.105, Math.PI * 1.15, Math.PI * 1.85);
          ctx.stroke();
        } else if (style === 'line') {
          ctx.lineWidth = R * 0.07;
          ctx.beginPath();
          ctx.moveTo(-R * 0.08, R * 0.02);
          ctx.quadraticCurveTo(0, R * 0.05, R * 0.08, R * 0.02);
          ctx.stroke();
        } else if (style === 'round') {
          ctx.beginPath();
          ctx.arc(0, 0, R * 0.115, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.beginPath();
          ctx.arc(R * 0.035, -R * 0.04, R * 0.03, 0, Math.PI * 2);
          ctx.fill();
        } else {
          const big = (curiousEye === sd ? 1 + 0.22 * Math.sin(Math.PI * gp) : 1) * (now < a.excitedUntil ? 1.18 : 1);
          const w = R * 0.13 * big;
          const h = Math.max(w, R * 0.3 * a.eyeH * big * (1 - a.blink) * sy);
          ctx.rotate(-sd * a.sad * 0.35);
          ctx.beginPath();
          ctx.roundRect(-w / 2, -h / 2, w, h, w / 2);
          ctx.fill();
          if (h > w * 1.3) {
            ctx.fillStyle = 'rgba(255,255,255,0.92)';
            ctx.beginPath();
            ctx.arc(w * 0.16, -h * 0.26, w * 0.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      };
      for (const sd of [-1, 1]) {
        const want =
          eyeFor(sd, winkEye);
        const tr = a.eyeTr[String(sd)]!;
        if (want !== tr.to) {
          tr.from = tr.to;
          tr.to = want;
          tr.t0 = now;
        }
        // Transición (160 ms): la forma vieja se cierra; la nueva se abre con un rebote que se asienta.
        const q = Math.min(1, (now - tr.t0) / 160);
        if (q < 0.5) drawEye(tr.from, eyeX[sd]!, eyeW[sd]!, 1 - q * 2, sd);
        else {
          const u = (q - 0.5) * 2;
          const back = 1 + 2.2 * Math.pow(u - 1, 3) + 1.2 * Math.pow(u - 1, 2); // «ease out back»
          drawEye(tr.to, eyeX[sd]!, eyeW[sd]!, q >= 1 ? 1 : back, sd);
        }
      }
      // Cejas: finas, solo cuando siente algo (sorpresa, duda/preocupación, concentración).
      if (a.brow > 0.03 && a.sleep < 0.5) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, a.brow);
        ctx.lineWidth = R * 0.045;
        for (const s of [-1, 1]) {
          const ex = eyeX[s]!;
          const by0 = fy - R * (a.browKind === 'raised' ? 0.3 : 0.24);
          const len = R * 0.085;
          const inner = ex - s * len;
          const outer = ex + s * len;
          const lift = R * 0.05 * a.brow;
          let iy = by0;
          let oy = by0;
          if (a.browKind === 'worried') {
            iy -= lift;
            oy += lift * 0.3;
          } else if (a.browKind === 'focused') {
            iy += lift * 0.7;
            oy -= lift * 0.2;
          }
          ctx.beginPath();
          ctx.moveTo(inner, iy);
          ctx.quadraticCurveTo(ex, Math.min(iy, oy) - R * (a.browKind === 'raised' ? 0.03 : 0.01), outer, oy);
          ctx.stroke();
        }
        ctx.restore();
      }
      // Pico de pollito visto de frente: dos mitades (arriba y abajo) en el mismo rojo perla que la cresta. Se
      // abre con cada pío (sincronizado con el sonido), al sorprenderse y al oír sonido.
      {
        const bx = fx;
        const bw = Math.max(0.3, Math.cos(turn));
        const by = fy + R * 0.2;
        const open = Math.max(mascot.beakOpen(now), a.surprise > 0.4 ? 0.8 : 0, mood === 'listening' ? Math.min(1, st.level * 1.6) : 0);
        const w = R * 0.115 * bw;
        const gapB = open * R * 0.075;
        // Boca (se ve al abrir).
        if (gapB > R * 0.01) {
          ctx.fillStyle = '#5a1d2a';
          ctx.beginPath();
          ctx.ellipse(bx, by + gapB * 0.45, w * 0.62, gapB * 0.62, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        // Mitad de arriba: ancha, con la punta hacia abajo.
        const up = ctx.createLinearGradient(bx, by - R * 0.07, bx, by + R * 0.03);
        up.addColorStop(0, '#ff9aaa');
        up.addColorStop(0.55, '#ec4a63');
        up.addColorStop(1, '#c42e4a');
        ctx.fillStyle = up;
        ctx.beginPath();
        ctx.moveTo(bx - w, by - R * 0.012);
        ctx.quadraticCurveTo(bx - w * 0.5, by - R * 0.075, bx, by - R * 0.078);
        ctx.quadraticCurveTo(bx + w * 0.5, by - R * 0.075, bx + w, by - R * 0.012);
        ctx.quadraticCurveTo(bx + w * 0.3, by + R * 0.015, bx, by + R * 0.045);
        ctx.quadraticCurveTo(bx - w * 0.3, by + R * 0.015, bx - w, by - R * 0.012);
        ctx.fill();
        // Brillo satinado arriba.
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.beginPath();
        ctx.ellipse(bx - w * 0.3, by - R * 0.048, w * 0.28, R * 0.012, -0.1, 0, Math.PI * 2);
        ctx.fill();
        // Mitad de abajo: más pequeña; baja al abrir.
        const lo = by + R * 0.018 + gapB;
        const dn = ctx.createLinearGradient(bx, lo, bx, lo + R * 0.06);
        dn.addColorStop(0, '#d6385a');
        dn.addColorStop(1, '#a51f3b');
        ctx.fillStyle = dn;
        ctx.beginPath();
        ctx.moveTo(bx - w * 0.62, lo);
        ctx.quadraticCurveTo(bx, lo + R * 0.012, bx + w * 0.62, lo);
        ctx.quadraticCurveTo(bx + w * 0.2, lo + R * 0.05, bx, lo + R * 0.058);
        ctx.quadraticCurveTo(bx - w * 0.2, lo + R * 0.05, bx - w * 0.62, lo);
        ctx.fill();
      }
        fxS = fx;
        fyS = fy;
      }
      if (mood === 'thinking' || busy) {
        for (let k = 0; k < 3; k++) {
          const ph = a.t * 5 - k * 0.7;
          ctx.fillStyle = `rgba(18,16,16,${0.25 + 0.45 * Math.max(0, Math.sin(ph))})`;
          ctx.beginPath();
          // A la altura de la pancita (antes, justo bajo el pico: el usuario los quería más abajo).
          ctx.arc(fxS + (k - 1) * R * 0.13, fyS + R * 0.66, R * 0.035, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Efectos: notas ♪ y destellos al celebrar, corazones con cariño, «!»/«?» encima de la cabeza.
      if (a.fx.length) {
        a.fx = a.fx.filter((f) => now - f.born < f.life);
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const f of a.fx) {
          const age = now - f.born;
          if (age < 0) continue;
          const p = age / f.life;
          const secs = age / 1000;
          // Vaivén suave y lento (antes rápido: parecía que temblaban).
          const x = cx + (f.x + f.vx * secs + (f.k === 'note' || f.k === 'heart' ? Math.sin(secs * 2.6 + f.x * 4) * 0.05 : 0)) * R0;
          // Notas y corazones: desde la altura de reposo de Dyli (si siguieran a `cy`, saltarían con él al celebrar).
          const baseY = f.k === 'note' || f.k === 'heart' ? ground - R0 * 1.04 : cy;
          const grav = f.k === 'spark' ? 0.6 : 0;
          const y = baseY + (f.y + f.vy * secs + grav * secs * secs) * R0;
          const alpha = p < 0.12 ? p / 0.12 : 1 - Math.pow((p - 0.12) / 0.88, 1.5);
          ctx.globalAlpha = Math.max(0, alpha);
          const col = f.red ? '#ec4a63' : '#f3f0ea';
          if (f.k === 'note') {
            ctx.fillStyle = col;
            ctx.font = `700 ${Math.round(R * f.size)}px system-ui, sans-serif`;
            ctx.fillText(f.ch ?? '♪', x, y);
          } else if (f.k === 'mark') {
            // Aparece de golpe un poco grande y se asienta.
            const pop = p < 0.12 ? 0.6 + (p / 0.12) * 0.6 : p < 0.25 ? 1.2 - ((p - 0.12) / 0.13) * 0.2 : 1;
            ctx.fillStyle = f.ch === '?' ? '#f3f0ea' : '#ec4a63';
            ctx.font = `800 ${Math.round(R * f.size * pop)}px Inter, system-ui, sans-serif`;
            ctx.fillText(f.ch ?? '!', cx + R * 0.78, cy - R * 1.12 - Math.sin(p * Math.PI) * R * 0.05);
          } else if (f.k === 'heart') {
            const hs = R * f.size;
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.moveTo(x, y + hs * 0.35);
            ctx.bezierCurveTo(x - hs, y - hs * 0.35, x - hs * 0.45, y - hs, x, y - hs * 0.45);
            ctx.bezierCurveTo(x + hs * 0.45, y - hs, x + hs, y - hs * 0.35, x, y + hs * 0.35);
            ctx.fill();
          } else {
            const r1 = R * f.size * (1 - p * 0.5);
            ctx.fillStyle = col;
            ctx.beginPath();
            for (let k = 0; k < 8; k++) {
              const ang = (k * Math.PI) / 4;
              const rr = k % 2 === 0 ? r1 : r1 * 0.3;
              const px = x + Math.cos(ang) * rr;
              const py = y + Math.sin(ang) * rr;
              if (k === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.fill();
          }
        }
        ctx.restore();
      }
      // Mareado: tres estrellitas que giran sobre la cabeza.
      if (now < a.dizzyUntil) {
        const left = (a.dizzyUntil - now) / 2300;
        ctx.save();
        ctx.globalAlpha = Math.min(1, left * 3);
        for (let k = 0; k < 3; k++) {
          const ang = a.t * 5 + (k * Math.PI * 2) / 3;
          const sxp = cx + Math.cos(ang) * R * 0.7;
          const syp = cy - R * 1.05 + Math.sin(ang) * R * 0.18;
          const r1 = R * 0.09;
          ctx.fillStyle = k === 1 ? '#ec4a63' : '#f3f0ea';
          ctx.beginPath();
          for (let q = 0; q < 10; q++) {
            const aa = (q * Math.PI) / 5 - Math.PI / 2;
            const rr = q % 2 === 0 ? r1 : r1 * 0.45;
            const px = sxp + Math.cos(aa) * rr;
            const py = syp + Math.sin(aa) * rr;
            if (q === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
      // Dormido: pequeñas «z» que salen de la cabeza, suben en diagonal, crecen y se desvanecen.
      if (a.sleep > 0.6) {
        if (now - a.zAt > 1100) {
          a.zAt = now;
          a.zs.push({ born: now, x: 0, s: 0.7 + Math.random() * 0.25 });
        }
      }
      a.zs = a.zs.filter((z) => now - z.born < 2600);
      if (a.zs.length) {
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const z of a.zs) {
          const p = (now - z.born) / 2600;
          const zx = cx + R * (0.45 + p * 0.55) + Math.sin(p * 6) * R * 0.06;
          const zy = cy - R * (0.95 + p * 0.9);
          ctx.globalAlpha = (p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85) * 0.85;
          ctx.fillStyle = '#ece9e3';
          ctx.font = `700 ${Math.round(R * (0.2 + p * 0.22) * z.s)}px Inter, system-ui, sans-serif`;
          ctx.fillText('z', zx, zy);
        }
        ctx.restore();
      }
    };
    raf = requestAnimationFrame(draw);
    // Oculto hasta tener ya pintados sus primeros fotogramas: un lienzo 3D recién creado puede verse un instante en
    // blanco (salía un recuadro al salir del huevo).
    const root = rootRef.current;
    if (root) root.style.opacity = '0';
    let reveal = requestAnimationFrame(() => (reveal = requestAnimationFrame(() => (reveal = requestAnimationFrame(() => root && (root.style.opacity = ''))))));
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(reveal);
      io.disconnect();
      glr?.dispose();
      window.removeEventListener('pointermove', onMove);
    };
  }, [size, beats, calm]);

  const click = () => {
    pokeRef.current = performance.now();
    onClick?.();
  };
  return (
    <div ref={rootRef} className={className} style={{ position: 'relative', width: size, height: size, cursor: 'pointer' }} onClick={click} onPointerEnter={() => (hoverRef.current = performance.now())} title={title} aria-hidden={!title}>
      <canvas ref={glRef} style={{ position: 'absolute', inset: 0, width: size, height: size }} />
      <canvas ref={ref} style={{ position: 'absolute', inset: 0, width: size, height: size }} />
    </div>
  );
}

/**
 * Retrato quieto de Dyli (para el logo): el mismo cuerpo, cresta, ojos y pico que la mascota, con las mismas capas,
 * así el logo es exactamente el personaje. Fondo transparente; el cuerpo ocupa casi todo el lienzo.
 */
export function mascotPortrait(size: number): HTMLCanvasElement {
  const R = size * 0.38;
  const L = buildLayers(R / 0.29);
  const c = layer(size);
  const g = c.getContext('2d')!;
  const cx = size / 2;
  const cy = size * 0.585;
  const D = L.under.width;
  g.drawImage(L.under, cx - D / 2, cy - D / 2);
  g.save();
  g.beginPath();
  g.arc(cx, cy, R, 0, Math.PI * 2);
  g.clip();
  g.globalAlpha = 0.75;
  L.blobs.forEach((b, k) => {
    const ph = (k * Math.PI * 2) / 3 + 0.6;
    g.drawImage(b, cx + Math.cos(ph) * R * 0.42 - b.width / 2, cy + Math.sin(ph * 1.3) * R * 0.38 - b.height / 2);
  });
  g.restore();
  g.drawImage(L.over, cx - D / 2, cy - D / 2);
  // Cresta.
  const CS = L.crest.width;
  g.save();
  g.translate(cx, cy - R + R * 0.04);
  g.rotate(-0.12);
  g.drawImage(L.crest, -CS * 0.3, -CS * 0.86);
  g.restore();
  // Ojos en cápsula con su punto de luz.
  const fy = cy + R * 0.05;
  for (const sd of [-1, 1]) {
    const ex = cx + Math.sin(sd * 0.33) * R;
    const w = R * 0.13;
    const h = R * 0.3;
    g.fillStyle = '#121010';
    g.beginPath();
    g.roundRect(ex - w / 2, fy - h / 2, w, h, w / 2);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.92)';
    g.beginPath();
    g.arc(ex + w * 0.16, fy - h * 0.26, w * 0.2, 0, Math.PI * 2);
    g.fill();
  }
  // Pico (cerrado).
  const bx = cx;
  const by = fy + R * 0.2;
  const w = R * 0.115;
  const up = g.createLinearGradient(bx, by - R * 0.07, bx, by + R * 0.03);
  up.addColorStop(0, '#ff9aaa');
  up.addColorStop(0.55, '#ec4a63');
  up.addColorStop(1, '#c42e4a');
  g.fillStyle = up;
  g.beginPath();
  g.moveTo(bx - w, by - R * 0.012);
  g.quadraticCurveTo(bx - w * 0.5, by - R * 0.075, bx, by - R * 0.078);
  g.quadraticCurveTo(bx + w * 0.5, by - R * 0.075, bx + w, by - R * 0.012);
  g.quadraticCurveTo(bx + w * 0.3, by + R * 0.015, bx, by + R * 0.045);
  g.quadraticCurveTo(bx - w * 0.3, by + R * 0.015, bx - w, by - R * 0.012);
  g.fill();
  g.fillStyle = 'rgba(255,255,255,0.55)';
  g.beginPath();
  g.ellipse(bx - w * 0.3, by - R * 0.048, w * 0.28, R * 0.012, -0.1, 0, Math.PI * 2);
  g.fill();
  const lo = by + R * 0.018;
  const dn = g.createLinearGradient(bx, lo, bx, lo + R * 0.06);
  dn.addColorStop(0, '#d6385a');
  dn.addColorStop(1, '#a51f3b');
  g.fillStyle = dn;
  g.beginPath();
  g.moveTo(bx - w * 0.62, lo);
  g.quadraticCurveTo(bx, lo + R * 0.012, bx + w * 0.62, lo);
  g.quadraticCurveTo(bx + w * 0.2, lo + R * 0.05, bx, lo + R * 0.058);
  g.quadraticCurveTo(bx - w * 0.2, lo + R * 0.05, bx - w * 0.62, lo);
  g.fill();
  return c;
}

