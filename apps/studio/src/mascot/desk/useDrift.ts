/**
 * Cómo vive Dyli en el escritorio (rehecho 18-nov: «que repose justo arriba de la barra de tareas como un slime o
 * gota en reposo y, cuando ve que el cursor se acerca, se vaya levantando de a pocos»; «que no desaparezca del
 * escritorio»; «uno solo que viaja» entre la barra de tareas y la barra de arriba de la app; fluidez máxima).
 *
 * La ventana de Dyli es una capa transparente del tamaño del área de trabajo (buddy.cjs). Aquí se mueve la caja de
 * Dyli (.dyli-desk) con transform, con decimales y en cada fotograma (requestAnimationFrame): nada de mover ventanas
 * (Windows las mueve a píxeles enteros y con retraso: eso era lo que se veía a tirones).
 *
 * Todo va en coordenadas de PANTALLA del centro del orbe. Estados:
 *  - CASA: sobre la barra de tareas, donde lo dejaste (si lo sueltas en otro sitio, cae como una gota hasta la barra).
 *    Lejos del cursor reposa aplastado como un charco; al acercarse el cursor se levanta poco a poco (winMotion.rise).
 *  - DIBUJA: de vez en cuando (más con música) recorre una clave de sol, una corchea, una clave de fa o una onda; la
 *    estela es su propio cuerpo (Orb.tsx la pinta unida a él).
 *  - VISITA: si llevas rato sin mover el ratón lejos de él, va a tu lado un momento y vuelve.
 *  - A LA APP: con la app delante, fluye hasta su sitio en la barra de arriba (encogiéndose) y desaparece de la capa;
 *    al volver la app atrás, sale de ese sitio y baja a la barra de tareas. Si le llamas por voz con la app delante,
 *    sale a la capa (por encima de todo) para que lo veas, y al terminar vuelve a la app.
 */
import { useEffect, useRef } from 'react';
import { mascot } from '../store';
import { musicEar } from '../musicEar';
import { type Figure, figure, walker } from './figures';
import { dashRequest } from './activities';

type Area = { x: number; y: number; width: number; height: number };
type Slot = { x: number; y: number; size: number } | null;
type DriftInfo = { area: Area; layer?: Area; cursor: { x: number; y: number }; W: number; H: number; fromBottom: number; appFront?: boolean; slot?: Slot };
type DriftBridge = {
  driftInfo?: () => Promise<DriftInfo | null>;
  inApp?: (on: boolean) => void;
  onAppFront?: (fn: (front: boolean, slot: Slot) => void) => () => void;
};

/** Movimiento del orbe (px de pantalla, con decimales), la estela, cuánto está levantado (0 charco – 1 de pie) y si
 *  está escondido (se fue a la app). Lo leen Orb.tsx y DesktopBuddy. */
export const winMotion = {
  x: 0, y: 0, vx: 0, vy: 0, fx: 0, fy: 0, driven: false, falling: false, rise: 1, hidden: false, scale: 1,
  /** Borde de abajo real de la gota (px de página bajo el centro de su caja), medido por Orb.tsx. */
  bottom: 24,
  /** Hacia dónde mira a propósito (pantalla) y desde cuándo; cuánto se inclina hacia el cursor (-1…1); cuándo se
   *  estiró por última vez. Lo lee Orb.tsx: es lo que hace que «piense» antes de moverse. */
  look: null as null | { x: number; y: number; at: number },
  lean: 0,
  stretchAt: -1e9,
  /** Cuándo tocó la barra de tareas al caer y a qué velocidad (px/s): Orb.tsx salpica trocitos que vuelven. */
  landAt: -1e9,
  landV: 0,
  /** La barra de tareas es un bloque sólido: a cuántos px de página bajo el centro de su caja empieza (Orb.tsx no
   *  dibuja nada por debajo y los trozos rebotan ahí). Y si lo estás arrastrando. */
  floor: 1e9,
  dragging: false,
  /** Posado en la barra de tareas, quieto (para leer: el libro se apoya en la barra). */
  resting: false,
  /** Superficie a la que está pegado (18-nov: «una plasta gelatinosa pegajosa que se adhiere a superficies»): la barra
   *  de tareas (bottom), una pared o el techo; 'air' = volando con sus alas de líquido. wallDist = px de página del
   *  centro a esa superficie. flying 0-1 = cuánto han salido las alas. */
  surface: 'bottom' as 'bottom' | 'left' | 'right' | 'top' | 'air',
  wallDist: 30,
  flying: 0,
  /** Planeando con las alas abiertas tras soltarlo o lanzarlo (hasta posarse en la barra de tareas). */
  gliding: false,
  trail: [] as { x: number; y: number; at: number }[],
};

/** Altura del centro del orbe sobre el borde de abajo del área de trabajo cuando reposa (la gota toca la barra). */
/** Hueco entre la gota y la barra de tareas (px de página). */
const LIFT = 0; // (el menú sale a un lado: elevarlo hacía que las gotas se movieran raro al abrir)
const GAP = 0; // la base de la gota toca el borde de arriba de la barra de tareas: reposa EN ella
const FIGS: Figure['name'][] = ['sol', 'corchea', 'fa', 'onda'];

let dragHandler: ((dx: number, dy: number) => void) | null = null;
let summonHandler: (() => void) | null = null;
let releaseHandler: (() => void) | null = null;
/** Lo soltaste (DesktopBuddy, al levantar el botón): cae en ese instante. */
export const releaseDyli = () => releaseHandler?.();
/** Arrastrar a Dyli (DesktopBuddy, px de pantalla). */
export const dragDyli = (dx: number, dy: number) => dragHandler?.(dx, dy);
/** Le llamaste por voz: si está en la app, sale a la capa (por encima de todo) para que lo veas. */
export const summonDyli = () => summonHandler?.();

export function useDrift(paused: boolean, engaged = false): void {
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const engagedRef = useRef(engaged);
  engagedRef.current = engaged;

  useEffect(() => {
    const bridge = (window as unknown as { imelodyDesktop?: { buddy?: DriftBridge } }).imelodyDesktop?.buddy;
    // Solo en la capa del escritorio (la app también tiene el puente, pero ahí Dyli está en su barra).
    if (!bridge?.driftInfo || !document.documentElement.classList.contains('dyli-window')) return;
    winMotion.driven = true;

    let info: DriftInfo | null = null;
    let infoAt = 0;
    // El zoom de la interfaz (A−/A+) también se aplica a esta página (mismo origen): px de pantalla = px de página × z.
    // Sin tenerlo en cuenta, Dyli quedaba más abajo de lo calculado: debajo de la barra de tareas.
    const layer = () => info?.layer ?? info!.area;
    const zoom = () => (info && window.innerWidth > 0 ? layer().width / window.innerWidth : 1);
    const cursor = { x: -1e4, y: -1e4, at: performance.now(), speed: 0 };
    // La capa recibe el movimiento del ratón en todo el escritorio (aunque los clics la atraviesen).
    const onMove = (ev: MouseEvent) => {
      if (!info) return;
      const z = zoom();
      const x = layer().x + ev.clientX * z, y = layer().y + ev.clientY * z;
      const t = performance.now();
      // ¿lo estabas arrastrando y ya no hay botón pulsado? Se soltó (aunque el aviso de «soltar» se perdiera): cae
      if (st.dragUntil > t && (ev.buttons & 1) === 0 && t - dragStartAt > 120) st.dragUntil = 0;
      if (Math.abs(x - cursor.x) + Math.abs(y - cursor.y) > 2) {
        const dtc = Math.max(8, t - cursor.at);
        if (cursor.x > -1e3) cursor.speed = (Math.hypot(x - cursor.x, y - cursor.y) / dtc) * 1000;
        cursor.x = x; cursor.y = y; cursor.at = t;
      }
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    // por si el botón se suelta fuera de Dyli
    const onUp = () => releaseHandler?.();
    window.addEventListener('pointerup', onUp);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
    let dragStartAt = 0;

    // borde de abajo suavizado (la gota respira y ondula: que la casa no tiemble con ella)
    let restBottom = 30;
    const now0 = performance.now();
    const st = {
      x: 0, y: 0, vx: 0, vy: 0, placed: false,
      home: { x: 0, y: 0 },
      mode: 'home' as 'home' | 'trace' | 'visit' | 'return' | 'toApp' | 'inApp',
      nextFig: now0 + 60000, nextVisitCheck: now0 + 9000, until: 0, figIdx: Math.floor(Math.random() * FIGS.length),
      target: null as null | { x: number; y: number },
      trace: null as null | { w: ReturnType<typeof walker>; ox: number; oy: number; s: number; v: number },
      surface: 'bottom' as 'bottom' | 'left' | 'right' | 'top' | 'air', path: [] as { x: number; y: number; surf: 'bottom' | 'left' | 'right' | 'top' | 'air' }[],
      fly: false, climb: false, retRouted: false, dwellAt: 0, curiousAt: 0, boredAt: now0, lastInteract: now0,
      lastTrailAt: 0, lastDash: 0, fast: false, departAt: 0, nextIdle: now0 + 8000, flinchAt: 0, scoot: false, dragUntil: 0, appFront: false, slot: null as Slot, summoned: false, scale: 1, glide: false, glideAt: 0,
    };
    const restY = () => (info ? info.area.y + info.area.height - (restBottom + ((window as unknown as { __dyliGap?: number }).__dyliGap ?? GAP)) * zoom() : st.y);
    const bounds = () => {
      const a = info!.area;
      return { x0: a.x + 60, x1: a.x + a.width - 60, y0: a.y + 90, y1: restY() };
    };
    const clampTo = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    /** Hasta dónde puede llegar su centro sin que su cuerpo salga del área de trabajo (izquierda, derecha, arriba). */
    const edges = () => {
      const a = info!.area, off = (restBottom + 2) * zoom() * Math.max(0.35, st.scale);
      return { L: a.x + off, R: a.x + a.width - off, T: a.y + off };
    };
    /** Distancia del centro a una pared cuando está pegado a ella (lo que mide su cuerpo hacia abajo, en pantalla). */
    const wallOff = () => (restBottom + 2) * zoom();
    type Surf = 'bottom' | 'left' | 'right' | 'top' | 'air';
    /** Camino reptando por las superficies (por las esquinas) hasta un punto de otra superficie. */
    const route = (tx: number, ty: number, to: Surf) => {
      const a0 = info!.area, off = wallOff();
      const L = a0.x + off, R = a0.x + a0.width - off, T = a0.y + off, B = restY();
      const from = st.surface === 'air' ? 'bottom' : st.surface;
      const pts: { x: number; y: number; surf: Surf }[] = [];
      const corner = (x: number, y: number, surf: Surf) => pts.push({ x, y, surf });
      const sideOf = (x: number) => (x - a0.x < a0.width / 2 ? 'left' : 'right');
      if (from !== to) {
        if (from === 'bottom' && (to === 'left' || to === 'right')) corner(to === 'left' ? L : R, B, to);
        else if ((from === 'left' || from === 'right') && to === 'bottom') corner(from === 'left' ? L : R, B, 'bottom');
        else if ((from === 'left' || from === 'right') && to === 'top') corner(from === 'left' ? L : R, T, 'top');
        else if (from === 'top' && (to === 'left' || to === 'right')) corner(to === 'left' ? L : R, T, to);
        else if (from === 'bottom' && to === 'top') { const sd = sideOf(st.x); corner(sd === 'left' ? L : R, B, sd); corner(sd === 'left' ? L : R, T, 'top'); }
        else if (from === 'top' && to === 'bottom') { const sd = sideOf(st.x); corner(sd === 'left' ? L : R, T, sd); corner(sd === 'left' ? L : R, B, 'bottom'); }
        else if (from === 'left' && to === 'right') { corner(L, B, 'bottom'); corner(R, B, 'right'); }
        else if (from === 'right' && to === 'left') { corner(R, B, 'bottom'); corner(L, B, 'left'); }
      }
      pts.push({ x: tx, y: ty, surf: to });
      st.path = pts;
      st.target = { x: pts[0]!.x, y: pts[0]!.y };
      st.departAt = performance.now() + 380;
      winMotion.look = { x: pts[0]!.x, y: pts[0]!.y, at: performance.now() };
    };
    const saveHome = () => {
      try {
        if (info) localStorage.setItem('imelody.dyli.homeX', String(Math.round(st.home.x - info.area.x)));
      } catch { /* sin almacenamiento */ }
    };
    const setFront = (front: boolean, slot: Slot, instant = false) => {
      if ((window as unknown as { __dyliNoFront?: boolean }).__dyliNoFront) return; // pruebas
      st.appFront = front;
      if (slot) st.slot = slot;
      if (front && st.dragUntil > performance.now()) return; // lo tienes en la mano: irá al posarse
      if (front && (st.mode === 'inApp' || st.mode === 'toApp')) return; // ya va (o está): solo se actualiza el sitio
      if (front) {
        if (st.summoned || engagedRef.current) return; // está contigo en la capa: luego vuelve
        st.trace = null;
        if (instant || !st.slot) {
          st.mode = 'inApp';
          winMotion.hidden = true;
          bridge.inApp?.(true);
        } else {
          st.mode = 'toApp';
        }
      } else if (st.mode === 'inApp' || st.mode === 'toApp') {
        // Sale de su sitio en la barra de la app y baja a la barra de tareas.
        if (st.mode === 'inApp' && st.slot) { st.x = st.slot.x; st.y = st.slot.y; st.scale = Math.max(0.35, st.slot.size / 84); }
        winMotion.hidden = false;
        bridge.inApp?.(false);
        st.mode = 'return';
        st.until = 0;
        st.vx = st.vy = 0;
      }
    };
    const refresh = () => {
      void bridge.driftInfo!().then((r) => {
        if (!r) return;
        info = r;
        if (r.slot) st.slot = r.slot;
        if (!st.placed) {
          st.placed = true;
          let hx = r.area.width - 150;
          try {
            const v = Number(localStorage.getItem('imelody.dyli.homeX'));
            if (Number.isFinite(v) && v > 40 && v < r.area.width - 40) hx = v;
          } catch { /* por defecto */ }
          st.home = { x: r.area.x + hx, y: restY() };
          st.x = st.home.x;
          st.y = st.home.y;
          if (r.appFront) setFront(true, r.slot ?? null, true);
        }
        // (solo si su casa es la barra de tareas: pegado a una pared o al techo, antes resbalaba hasta abajo)
        if (homeSurf === 'bottom' && (st.surface === 'bottom' || st.surface === 'air')) st.home.y = restY();
      });
    };
    let homeSurf: 'bottom' | 'left' | 'right' | 'top' = 'bottom';
    const offFront = bridge.onAppFront?.((f, slot) => setFront(f, slot));
    dragHandler = (dx, dy) => {
      if (winMotion.hidden) return;
      // el ratón da saltos irregulares (60-125 por segundo): no se mueve a Dyli directamente sino un objetivo, y Dyli lo
      // sigue con un muelle rápido y suave (aceleración continua: su líquido no tiembla ni se rompe con cada salto)
      if (!dragTarget.on) { dragTarget.x = st.x; dragTarget.y = st.y; dragTarget.on = true; dragStartAt = performance.now(); }
      // 19-nov (2.ª): «que no salga de la pantalla por ningún motivo»: ni por los lados, ni por arriba, ni por debajo
      // de la barra de tareas. Si lo empujas contra un borde, se aplasta contra él (como contra un cristal).
      const { L, R, T } = edges();
      dragTarget.x = clampTo(dragTarget.x + dx, L, R);
      dragTarget.y = clampTo(dragTarget.y + dy, T, restY());
      // mientras lo sujetas (aunque no muevas el ratón) sigue en tu mano; cae al soltar (releaseDyli)
      st.dragUntil = performance.now() + 60000;
      st.trace = null;
      st.mode = 'home';
      st.path = [];
      st.surface = 'air';
      st.fly = false; st.climb = false; st.fast = false; st.scoot = false; st.until = 0; st.retRouted = false; st.glide = false;
      winMotion.gliding = false;
    };
    releaseHandler = () => {
      if (st.dragUntil > performance.now()) st.dragUntil = 0;
    };
    summonHandler = () => {
      st.summoned = true;
      if (st.mode === 'inApp' || st.mode === 'toApp') {
        if (st.mode === 'inApp' && st.slot) { st.x = st.slot.x; st.y = st.slot.y; st.scale = Math.max(0.35, st.slot.size / 84); }
        winMotion.hidden = false;
        bridge.inApp?.(false);
        st.mode = 'return';
        st.until = 0;
      }
    };
    refresh();

    let raf = 0;
    let last = performance.now();
    let landed = 0;
    let wasDragging = false;
    const dragTarget = { x: 0, y: 0, on: false, vx: 0, vy: 0 };
    const dragPrev = { x: 0, y: 0 };
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (now - infoAt > 600) { infoAt = now; refresh(); }
      const box = document.querySelector<HTMLElement>('.dyli-desk');
      if (!info || !box || !st.placed) return;
      // (con su menú o un panel abierto no se re-mide: al recogerse el cuerpo, Dyli y sus opciones subían y bajaban)
      if (!pausedRef.current) restBottom += (Math.max(10, Math.min(60, winMotion.bottom)) - restBottom) * (1 - Math.exp(-dt * 2));
      // Con sus opciones abiertas se eleva un poco: así ninguna (tampoco las de las esquinas) queda tras la barra.
      const homeY = () => restY() - (pausedRef.current ? LIFT * zoom() : 0);
      if (st.mode === 'home' && !st.target && st.surface === 'bottom' && !pausedRef.current) st.home.y = homeY();
      const music = musicEar.active && musicEar.level > 0.08 && musicEar.instrument > 0.6;
      const engagedNow = engagedRef.current || mascot.busy || mascot.speaking > 0.02;
      // Llamado por voz con la app delante: cuando terminas con él, vuelve a la app.
      if (st.summoned && !engagedNow && now - (mascot.reaction?.at ?? 0) > 3000) {
        st.summoned = false;
        if (st.appFront && st.slot && st.mode !== 'toApp' && st.mode !== 'inApp') { st.trace = null; st.mode = 'toApp'; }
      }

      // La app está delante y él sigue aquí (lo tenías en la mano, hablabais…): cuando se posa y nadie le usa, va a su sitio.
      if (st.appFront && st.slot && st.mode === 'home' && !st.summoned && !engagedNow && !pausedRef.current && now >= st.dragUntil
        && !winMotion.falling && Math.abs(st.y - st.home.y) < 3 && !(window as unknown as { __dyliNoFront?: boolean }).__dyliNoFront) {
        st.trace = null; st.mode = 'toApp';
      }
      const hour = new Date().getHours();
      const night = hour >= 22 || hour < 7;
      const dCur = Math.hypot(cursor.x - st.x, cursor.y - st.y);
      // Se sobresalta si el cursor pasa muy deprisa a su lado (y se aparta un poco).
      if (cursor.speed > 2600 && dCur < 170 && now - cursor.at < 60 && now - st.flinchAt > 5000 && st.mode === 'home' && !winMotion.hidden) {
        st.flinchAt = now;
        // miedo: el cursor se le echa encima de golpe
        mascot.react('fear');
        st.vx += ((st.x - cursor.x) / Math.max(1, dCur)) * 260;
      }
      // Se inclina hacia el cursor cuando te acercas despacio (te presta atención).
      const leanT = dCur < 320 && now - cursor.at < 4000 ? Math.max(-1, Math.min(1, (cursor.x - st.x) / 220)) * (1 - dCur / 320) : 0;
      winMotion.lean += (leanT - winMotion.lean) * (1 - Math.exp(-dt * 3));
      const near = dCur < 170 && now - cursor.at < 3000;
      const still = pausedRef.current || near || engagedNow || document.hidden;
      let tvx = 0, tvy = 0, follow = 2.2;
      const dragging = now < st.dragUntil;
      if (st.mode !== 'return') st.retRouted = false;
      // Ningún destino por debajo de la barra de tareas (es sólida): con el cuerpo respirando, «casa» quedaba unos px
      // por debajo, nunca llegaba y se quedaba esperando para siempre (sin pasear ni trepar).
      {
        const fy = restY();
        if (st.home.y > fy) st.home.y = fy;
        if (st.target && st.target.y > fy) st.target.y = fy;
        for (const q of st.path) if (q.y > fy) q.y = fy;
      }
      // En el aire (lanzado o en un saltito) no decide nada nuevo hasta tocar suelo: antes, un «arrancón» pendiente al
      // soltarlo le dejaba flotando a media pantalla.
      if (!dragging && wasDragging) {
        // lo soltaste: cae recto, sin velocidad de lado
        wasDragging = false;
        dragTarget.on = false;
        st.lastInteract = now;
        // 19-nov (3.ª): «siempre que lo lance o lo deje caer, que saque sus alas para aterrizar encima de la barra de
        // tareas»: sea donde sea que lo sueltes, planea hasta la barra.
        st.surface = 'bottom';
        st.home = { x: st.x, y: restY() };
        st.glide = st.home.y - st.y > 10 || st.vy < -60;
        st.glideAt = now;
        saveHome();
        // conserva el impulso con que lo sueltas (19-nov: «no cae de manera realista»): sale en parábola
        st.vx = Math.max(-1400, Math.min(1400, st.vx)) * 0.85;
        st.vy = Math.max(-1700, Math.min(st.vy, 1200)) * 0.9;
        homeSurf = 'bottom';
      }
      const inAir = !dragging && st.mode === 'home' && st.surface === 'bottom' && (st.y < st.home.y - 2 || st.vy < -1);
      if (dragging) {
        // lo llevas tú (ya se movió en dragHandler); donde lo sueltes, caerá en vertical a la barra de tareas y esa
        // será su casa (sin inercia de lado: antes salía disparado y luego «volvía para atrás»)
        // muelle con amortiguación crítica (ω = 32/s): llega en ~0,1 s, sin rebotes ni saltos
        const w0 = 32;
        const h = Math.min(dt, 1 / 120);
        for (let left = dt; left > 1e-6; left -= h) {
          const s2 = Math.min(h, left);
          dragTarget.vx += (w0 * w0 * (dragTarget.x - st.x) - 2 * w0 * dragTarget.vx) * s2;
          dragTarget.vy += (w0 * w0 * (dragTarget.y - st.y) - 2 * w0 * dragTarget.vy) * s2;
          st.x += dragTarget.vx * s2;
          st.y += dragTarget.vy * s2;
        }
        st.vx = dragTarget.vx;
        st.vy = dragTarget.vy;
        st.home = { x: clampTo(st.x, bounds().x0, bounds().x1), y: homeY() };
        wasDragging = true;
        saveHome();
      } else if (st.mode === 'toApp' && st.slot) {
        const dx = st.slot.x - st.x, dy = st.slot.y - st.y;
        const dist = Math.hypot(dx, dy);
        const v = Math.min(1600, 120 + dist * 6);
        tvx = (dx / Math.max(1e-3, dist)) * v;
        tvy = (dy / Math.max(1e-3, dist)) * v;
        follow = 9;
        st.scale += (Math.max(0.35, st.slot.size / 84) - st.scale) * (1 - Math.exp(-dt * 6));
        if (dist < 8) {
          st.mode = 'inApp';
          st.vx = st.vy = 0;
          winMotion.hidden = true;
          bridge.inApp?.(true);
        }
      } else if (st.mode === 'inApp') {
        // en la app: nada que hacer aquí
      } else if (!still && !inAir) {
        st.scale += (1 - st.scale) * (1 - Math.exp(-dt * 4));
        // Pensar antes de moverse: mira hacia donde va un instante y luego arranca (anticipación).
        const goTo = (t: { x: number; y: number }) => {
          st.target = t;
          st.departAt = now + 380;
          winMotion.look = { x: t.x, y: t.y, at: now };
        };
        if (st.mode === 'home' && now > st.nextIdle && !music) {
          // Cosas que hace solo cuando nadie le pide nada (como un ser vivo aburrido), con calma de noche.
          st.nextIdle = now + (14000 + Math.random() * 22000) * (night ? 1.8 : 1);
          const r = Math.random();
          const a2 = info.area;
          const a1 = info.area, off = wallOff();
          const Lx = a1.x + off, Rx = a1.x + a1.width - off, Ty = a1.y + off, By = restY();
          if (r < 0.55 && st.surface === 'bottom') {
            // Pasea pegado a los bordes del escritorio (19-nov: «no está caminando por los bordes»): trepa por la pared
            // más cercana; a veces da la vuelta entera por arriba y baja por la otra.
            const side = st.x - a1.x < a1.width / 2 ? 'left' : 'right';
            const sx = side === 'left' ? Lx : Rx, ox = side === 'left' ? Rx : Lx, other = side === 'left' ? 'right' : 'left';
            if (Math.random() < 0.35) {
              st.path = [
                { x: sx, y: By, surf: side }, { x: sx, y: Ty, surf: 'top' }, { x: ox, y: Ty, surf: other },
                { x: ox, y: By, surf: 'bottom' }, { x: st.home.x, y: st.home.y, surf: 'bottom' },
              ];
              st.target = { x: sx, y: By };
              st.departAt = now + 380;
              winMotion.look = { x: sx, y: By, at: now };
              st.climb = false;
            } else {
              route(sx, a1.y + a1.height * (0.25 + Math.random() * 0.4), side);
              st.climb = true;
            }
            st.mode = 'visit';
            st.scoot = false;
            st.until = 0;
          } else if (r < 0.7 && (st.surface === 'left' || st.surface === 'right')) {
            // pegado en una pared: repta por ella hacia arriba o abajo
            const wx = st.surface === 'left' ? Lx : Rx;
            goTo({ x: wx, y: clampTo(st.y + (Math.random() < 0.5 ? -1 : 1) * (80 + Math.random() * 200), Ty + 40, By - 40) });
            st.home = { ...st.target! };
            st.mode = 'visit';
            st.scoot = true;
            st.until = 0;
          } else if (r < 0.7 && st.surface === 'top') {
            goTo({ x: clampTo(st.x + (Math.random() < 0.5 ? -1 : 1) * (100 + Math.random() * 250), Lx + 40, Rx - 40), y: Ty });
            st.home = { ...st.target! };
            st.mode = 'visit';
            st.scoot = true;
            st.until = 0;
          } else if (r < 0.8 && st.surface === 'bottom') {
            // 19-nov (2.ª, «más vivo»): un saltito de gota, en el sitio o hacia un lado (cae con la física de verdad)
            const b = bounds();
            const dir = st.home.x < b.x0 + 120 ? 1 : st.home.x > b.x1 - 120 ? -1 : Math.random() < 0.5 ? -1 : 1;
            const z1 = zoom();
            st.vy = -(560 + Math.random() * 380) * z1;
            st.vx = Math.random() < 0.4 ? 0 : dir * (90 + Math.random() * 120) * z1;
            st.y -= 1;
            if (Math.random() < 0.5) mascot.react('excited', false);
          } else if (r < 0.84) {
            // mirar alrededor: dos puntos del escritorio, uno tras otro
            const p1 = { x: a2.x + Math.random() * a2.width, y: a2.y + Math.random() * a2.height * 0.8 };
            winMotion.look = { ...p1, at: now };
            window.setTimeout(() => { winMotion.look = { x: a2.x + Math.random() * a2.width, y: a2.y + Math.random() * a2.height * 0.8, at: performance.now() }; }, 1500);
          } else if (r < 0.88) {
            winMotion.stretchAt = now; // se estira hacia arriba y vuelve a asentarse
          } else if (st.surface === 'bottom') {
            // se desliza un poco por la barra de tareas y vuelve
            const b = bounds();
            const dir = Math.random() < 0.5 ? -1 : 1;
            goTo({ x: clampTo(st.home.x + dir * (60 + Math.random() * 110), b.x0, b.x1), y: st.home.y });
            st.mode = 'visit';
            st.scoot = true;
            st.until = 0;
          }
        }
        // Arrancón (activities.tsx): de repente sale disparado un poco por la barra, frena y vuelve tranquilo.
        if (st.mode === 'home' && dashRequest.at > st.lastDash && st.surface === 'bottom') {
          st.lastDash = dashRequest.at;
          const b = bounds();
          let dir = Math.random() < 0.5 ? -1 : 1;
          if (st.home.x + dir * 200 > b.x1 || st.home.x + dir * 200 < b.x0) dir = -dir;
          st.target = { x: clampTo(st.home.x + dir * (140 + Math.random() * 90), b.x0, b.x1), y: st.home.y };
          st.departAt = now + 120;
          st.fast = true;
          st.mode = 'visit';
          st.scoot = true;
          st.until = 0;
        }
        if (st.mode === 'home') {
          if (now > st.nextFig) {
            const f = figure(FIGS[st.figIdx++ % FIGS.length]!);
            const w = walker(f.pts);
            const b = bounds();
            let mnx = 0, mxx = 0, mny = 0, mxy = 0;
            for (const [x, y] of f.pts) { mnx = Math.min(mnx, x); mxx = Math.max(mxx, x); mny = Math.min(mny, y); mxy = Math.max(mxy, y); }
            const ox = clampTo(st.x, b.x0 - mnx, b.x1 - mxx), oy = clampTo(st.y, b.y0 - mny, b.y1 - mxy);
            st.trace = { w, ox, oy, s: 0, v: 0 };
            st.target = Math.hypot(ox - st.x, oy - st.y) > 4 ? { x: ox, y: oy } : null;
            st.mode = 'trace';
            st.fly = true; // las figuras las dibuja volando
            st.surface = 'air';
            // con música dibuja a menudo (es su forma de bailar); sin ella, solo de vez en cuando (cuando se aburre)
            st.nextFig = now + (music ? 16000 + Math.random() * 12000 : 150000 + Math.random() * 150000);
            winMotion.look = { x: ox, y: oy, at: now };
            st.departAt = now + 380;
          } else if (now > st.nextVisitCheck) {
            st.nextVisitCheck = now + 8000;
            const far = Math.hypot(cursor.x - st.x, cursor.y - st.y) > 380;
            if (now - cursor.at > 6000 && far && cursor.x > -1e3 && Math.random() < 0.3) {
              const b = bounds();
              const side = cursor.x > st.x ? -1 : 1;
              const vy0 = clampTo(cursor.y + 50, b.y0, b.y1);
              const a5 = info.area, off5 = wallOff();
              const dl = cursor.x - a5.x, dr = a5.x + a5.width - cursor.x, dt5 = cursor.y - a5.y;
              st.mode = 'visit';
              st.scoot = false;
              st.until = 0;
              st.fly = false;
              if (vy0 >= restY() - 90) goTo({ x: clampTo(cursor.x + side * 110, b.x0, b.x1), y: restY() });
              else if (dl < 300 && dl <= dr) route(a5.x + off5, clampTo(cursor.y + 60, a5.y + off5 + 40, restY() - 40), 'left');
              else if (dr < 300) route(a5.x + a5.width - off5, clampTo(cursor.y + 60, a5.y + off5 + 40, restY() - 40), 'right');
              else if (dt5 < 260) route(clampTo(cursor.x + side * 110, a5.x + off5 + 40, a5.x + a5.width - off5 - 40), a5.y + off5, 'top');
              else {
                // por el medio del escritorio: volando con sus alas
                goTo({ x: clampTo(cursor.x + side * 110, b.x0, b.x1), y: vy0 });
                st.fly = true;
                st.surface = 'air';
              }
            }
          }
          if (st.mode === 'home') st.target = Math.hypot(st.home.x - st.x, st.home.y - st.y) > 1.5 ? st.home : null;
        }
        if (st.mode === 'trace' && st.trace) {
          const tr = st.trace;
          if (st.target) {
            if (Math.hypot(st.target.x - st.x, st.target.y - st.y) < 3) st.target = null;
          } else {
            const vmax = music ? 150 : 115;
            const left = tr.w.total - tr.s;
            const want = Math.min(vmax, 30 + left * 1.4, 30 + tr.s * 2.2);
            tr.v += (want - tr.v) * (1 - Math.exp(-dt * 3));
            tr.s += tr.v * dt;
            const [px, py] = tr.w.at(tr.s);
            const nx = tr.ox + px, ny = tr.oy + py;
            st.vx = (nx - st.x) / Math.max(1e-3, dt);
            st.vy = (ny - st.y) / Math.max(1e-3, dt);
            st.x = nx;
            st.y = ny;
            if (tr.s >= tr.w.total - 0.5) { st.trace = null; st.mode = 'return'; st.until = now + 1400; }
          }
        }
        if (st.mode === 'visit' && st.target && !st.path.length && Math.hypot(st.target.x - st.x, st.target.y - st.y) < 4) {
          if (!st.until) {
            st.until = now + (st.scoot ? 1500 + Math.random() * 1500 : 4500);
            if (st.fast) { st.fast = false; mascot.react('excited', false); }
          }
          if (now > st.until) { st.mode = 'return'; st.until = now; }
        }
        if (st.mode === 'return') {
          // (una sola vez por vuelta: antes route() creaba un objetivo nuevo en cada fotograma y su «pensar antes de
          // moverse» se reiniciaba siempre: se quedaba parado y nunca volvía reptando por las paredes)
          if (now > st.until && !st.path.length && !st.retRouted) {
            st.retRouted = true;
            if (st.climb && (st.surface === 'left' || st.surface === 'right') && Math.random() < 0.35) {
              // se suelta de la pared y cae (¡plaf!)
              st.climb = false;
              const wasLeft = st.surface === 'left';
              st.surface = 'bottom';
              homeSurf = 'bottom';
              st.mode = 'home';
              st.home = { x: clampTo(st.x + (wasLeft ? 30 : -30), bounds().x0, bounds().x1), y: restY() };
              st.target = null;
            } else if (st.fly || st.surface === 'air') {
              // vuelve volando a casa
              st.target = st.home; st.departAt = now + 300; winMotion.look = { x: st.home.x, y: st.home.y, at: now };
            } else {
              route(st.home.x, st.home.y, homeSurf);
            }
            st.climb = false;
          }
          if (now <= st.until) st.target = null;
          if (Math.hypot(st.home.x - st.x, st.home.y - st.y) < 4 && !st.path.length) { st.mode = 'home'; st.fly = false; st.surface = homeSurf; }
        }
        if (st.path.length && st.target && Math.hypot(st.target.x - st.x, st.target.y - st.y) < 3) {
          const reached = st.path.shift()!;
          st.surface = reached.surf;
          st.target = st.path.length ? { x: st.path[0]!.x, y: st.path[0]!.y } : st.mode === 'return' ? st.home : { x: reached.x, y: reached.y };
        }
        if (st.target && !(st.mode === 'trace' && !st.target)) {
          const dx = st.target.x - st.x, dy = st.target.y - st.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 0.5 && now > st.departAt) {
            // de vuelta desde lejos (la app, una visita) fluye más deprisa; cerca, despacio como una gota
            const vmax = st.mode === 'return' ? 150 + Math.min(750, dist * 0.7) : 150;
            // repta (pegado) a oleadas; volando va más ligero
            const crawl = st.fly ? 1 : 0.75 + 0.35 * Math.max(0, Math.sin(now / 1000 * 6));
            const v = st.fast && st.mode === 'visit' ? Math.min(950, 60 + dist * 9) : Math.min(vmax * (night ? 0.7 : 1) * crawl * (st.fly ? 1.4 : 1), 25 + dist * 1.2);
            tvx = (dx / dist) * v;
            tvy = (dy / dist) * v;
          }
        }
      } else {
        if (st.mode === 'trace') { st.trace = null; st.mode = 'return'; st.until = now + 2500; }
        // con el menú abierto sube suave a su altura elevada (y baja al cerrarlo, cayendo como una gota)
        if (st.mode === 'home' && st.y > st.home.y + 1) tvy = (st.home.y - st.y) * 6;
        st.scale += (1 - st.scale) * (1 - Math.exp(-dt * 4));
      }
      // La barra de tareas es un bloque sólido también para su movimiento: nunca baja de ella. Si llega con velocidad,
      // es un aterrizaje (salpica según lo fuerte que caiga). (Antes, cerca del suelo dejaba de detectarlo y seguía
      // bajando hasta 90 px por debajo: quedaba recortado e «invisible».)
      const floorY = restY();
      if (!dragging && st.mode !== 'inApp' && st.y > floorY) {
        if (st.vy > 120 && now - landed > 300) { landed = now; winMotion.landAt = now; winMotion.landV = st.vy; }
        st.y = floorY;
        if (st.vy > 0) st.vy = 0;
      }
      if (!dragging && info) {
        const a4 = info.area, off = wallOff();
        if (st.surface === 'left') st.x = Math.max(st.x, a4.x + off);
        if (st.surface === 'right') st.x = Math.min(st.x, a4.x + a4.width - off);
        if (st.surface === 'top') st.y = Math.max(st.y, a4.y + off);
      }
      if (st.mode !== 'inApp' && st.mode !== 'toApp') {
        const { L, R, T } = edges();
        const B = restY();
        if (st.x < L) { st.x = L; if (st.vx < 0) st.vx = 0; }
        if (st.x > R) { st.x = R; if (st.vx > 0) st.vx = 0; }
        if (st.y < T) { st.y = T; if (st.vy < 0) st.vy = 0; }
        st.home.x = clampTo(st.home.x, L, R);
        st.home.y = clampTo(st.home.y, T, B);
        if (st.target) { st.target.x = clampTo(st.target.x, L, R); st.target.y = clampTo(st.target.y, T, B); }
        for (const q of st.path) { q.x = clampTo(q.x, L, R); q.y = clampTo(q.y, T, B); }
        if (dragTarget.on) { dragTarget.x = clampTo(dragTarget.x, L, R); dragTarget.y = clampTo(dragTarget.y, T, B); }
      }
      dragPrev.x = st.x;
      dragPrev.y = st.y;
      const tracing = st.mode === 'trace' && st.trace && !st.target && !still;
      if (!tracing && !dragging && st.mode !== 'inApp') {
        // Soltado en el aire: cae con gravedad hasta la barra de tareas (como una gota) y rebota un poco.
        // (siempre cae, aunque al soltarlo se abra su menú: antes se quedaba flotando a media pantalla)
        const air = st.mode === 'home' && (st.y < st.home.y - 2 || st.vy < -1) && st.surface === 'bottom';
        winMotion.falling = air && (st.home.y - st.y > 16 || st.vy < -1);
        if (!air) st.glide = false;
        winMotion.gliding = air && st.glide;
        if (air) {
          // Caída libre de verdad: gravedad constante, el impulso de lado se conserva (con un poco de aire) y rebota
          // contra los lados de la pantalla; donde toca la barra, ahí se queda (sin volver atrás).
          const z0 = zoom();
          st.vy += 5200 * z0 * dt; // (2400 era de globo: tardaba en arrancar y parecía pararse antes de caer)
          const tg = (now - st.glideAt) / 1000;
          if (st.glide && tg > 0.1) {
            // alas abiertas: frena la caída a un planeo (al llegar abajo, abre más y se posa suave) y va perdiendo el
            // impulso de lado como un pájaro que se deja llevar
            const left = st.home.y - st.y;
            const vg = (left < 170 * z0 ? 70 * z0 + left * 1.4 : 330 * z0) * (0.85 + 0.15 * Math.sin(tg * 9));
            // (la gravedad ya se sumó arriba: se deshace y solo empuja hasta la velocidad de planeo)
            st.vy -= 5200 * z0 * dt;
            if (st.vy < vg) st.vy = Math.min(vg, st.vy + 5200 * z0 * dt);
            else st.vy = vg + (st.vy - vg) * Math.exp(-dt * 7);
            st.vx *= Math.exp(-dt * 1.3);
          } else st.vx *= Math.exp(-dt * 0.6);
          st.x += st.vx * dt;
          st.y += st.vy * dt;
          const a6 = info.area, off6 = wallOff();
          if (st.x < a6.x + off6) { st.x = a6.x + off6; st.vx = Math.abs(st.vx) * 0.35; winMotion.landAt = now; winMotion.landV = 300; }
          if (st.x > a6.x + a6.width - off6) { st.x = a6.x + a6.width - off6; st.vx = -Math.abs(st.vx) * 0.35; winMotion.landAt = now; winMotion.landV = 300; }
          // lanzado hacia arriba con fuerza: choca con el borde de arriba de la pantalla y cae (¡plof!)
          if (st.y < a6.y + off6) { st.y = a6.y + off6; if (st.vy < 0) { winMotion.landAt = now; winMotion.landV = Math.min(500, -st.vy); st.vy = Math.abs(st.vy) * 0.25; } }
          st.home.x = clampTo(st.x, bounds().x0, bounds().x1);
          if (st.y >= st.home.y) {
            // ¡Plaf! Toca la barra: se aplasta, salpica (Orb.tsx) y se reagrupa; resbala un poquito y frena.
            if (now - landed > 300) { landed = now; winMotion.landAt = now; winMotion.landV = st.vy; }
            st.y = st.home.y;
            st.vy = 0;
            st.home.x = clampTo(st.x + st.vx * 0.08, bounds().x0, bounds().x1);
            st.vx = 0;
            st.glide = false;
            saveHome();
          }
        } else {
          const k = 1 - Math.exp(-dt * follow);
          st.vx += (tvx - st.vx) * k;
          st.vy += (tvy - st.vy) * k;
          if (Math.hypot(st.vx, st.vy) < 0.5 && !tvx && !tvy) st.vx = st.vy = 0;
          st.x += st.vx * dt;
          st.y += st.vy * dt;
        }
      }
      // (18-nov: sin estela: «las formas las hace con su propio cuerpo, como una gota haciendo un recorrido»)
      while (winMotion.trail.length && now - winMotion.trail[0]!.at > 1300) winMotion.trail.shift();

      // ¿Cuánto se levanta? De pie si pasa algo o está cerca el cursor; si no, charco.
      const d = Math.hypot(cursor.x - st.x, cursor.y - st.y);
      const prox = Math.max(0, Math.min(1, (330 - d) / 220));
      const active = pausedRef.current || engagedNow || st.mode !== 'home' || !!st.target || music || (!!mascot.reaction && now - mascot.reaction.at < 3000);
      const riseT = active ? 1 : prox * prox * (3 - 2 * prox);
      winMotion.rise += (riseT - winMotion.rise) * (1 - Math.exp(-dt * (riseT > winMotion.rise ? 1.6 : 0.6)));

      // Colocar la caja (transform con decimales: ni tirones ni saltos de píxel).
      const a = info.area;
      const z = zoom();
      const L = layer();
      const bx = (st.x - L.x) / z - info.W / 2, by = (st.y - L.y) / z - (info.H - info.fromBottom);
      box.style.transform = `translate3d(${bx.toFixed(2)}px, ${by.toFixed(2)}px, 0) scale(${st.scale.toFixed(3)})`;
      box.style.opacity = winMotion.hidden ? '0' : '1';
      winMotion.scale = st.scale;
      winMotion.floor = (info.area.y + info.area.height - st.y) / (z * Math.max(0.05, st.scale));
      winMotion.dragging = dragging;
      let press: 'air' | 'left' | 'right' | 'top' | 'bottom' = 'air';
      if (dragging) {
        const { L, R, T } = edges();
        if (dragTarget.x <= L + 0.5 && st.x <= L + 3) press = 'left';
        else if (dragTarget.x >= R - 0.5 && st.x >= R - 3) press = 'right';
        else if (dragTarget.y <= T + 0.5 && st.y <= T + 3) press = 'top';
        else if (dragTarget.y >= restY() - 0.5 && st.y >= restY() - 3) press = 'bottom';
      }
      winMotion.surface = dragging ? press : st.fly && (st.mode === 'trace' || st.mode === 'visit' || st.mode === 'return') ? 'air' : st.surface;
      {
        const a3 = info.area;
        const sf = dragging ? press : st.surface;
        winMotion.wallDist = (sf === 'left' ? st.x - a3.x : sf === 'right' ? a3.x + a3.width - st.x : sf === 'top' ? st.y - a3.y : 999) / z;
      }
      const wingsOut = winMotion.gliding || (winMotion.surface === 'air' && !dragging && (st.mode === 'trace' || st.mode === 'visit' || st.mode === 'return'));
      winMotion.flying += ((wingsOut ? 1 : 0) - winMotion.flying) * (1 - Math.exp(-dt * (winMotion.gliding ? 8 : 4)));
      if (dragging) winMotion.gliding = false;
      // Emociones por lo que haces con el cursor (18-nov): curiosidad si te acercas y te quedas quieto cerca; aburrimiento
      // si pasa mucho rato sin nada; el miedo lo da el sobresalto (más arriba).
      if (dCur < 230 && cursor.speed < 400) { if (!st.dwellAt) st.dwellAt = now; } else st.dwellAt = 0;
      if (st.dwellAt && now - st.dwellAt > 1600 && now - st.curiousAt > 20000 && !pausedRef.current && !winMotion.hidden) { st.curiousAt = now; mascot.react('curious'); }
      if (dCur < 300 || pausedRef.current || engagedNow || music || dragging) st.lastInteract = now;
      if (now - st.lastInteract > 90000 && now - st.boredAt > 180000 && !winMotion.hidden && mascot.current()?.text == null) { st.boredAt = now; mascot.react('bored'); winMotion.stretchAt = now + 400; }
      winMotion.resting = !dragging && st.mode === 'home' && !st.target && Math.abs(st.y - restY()) < 8 && Math.abs(st.vy) < 40;
      Object.assign(winMotion, { x: st.x, y: st.y, vx: st.vx, vy: st.vy, fx: 0, fy: 0 });
    };
    raf = requestAnimationFrame(frame);
    (window as unknown as { __dyliFigure?: () => void }).__dyliFigure = () => { st.nextFig = 0; st.mode = 'home'; };
    (window as unknown as { __dyliDrift?: unknown }).__dyliDrift = { st, get info() { return info; }, cursor, setFront, winMotion, get restBottom() { return restBottom; } };
    return () => {
      cancelAnimationFrame(raf);
      winMotion.driven = false;
      dragHandler = null;
      summonHandler = null;
      releaseHandler = null;
      offFront?.();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
    };
  }, []);
}
