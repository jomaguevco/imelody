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
  x: 0, y: 0, vx: 0, vy: 0, fx: 0, fy: 0, driven: false, rise: 1, hidden: false, scale: 1,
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
  trail: [] as { x: number; y: number; at: number }[],
};

/** Altura del centro del orbe sobre el borde de abajo del área de trabajo cuando reposa (la gota toca la barra). */
/** Hueco entre la gota y la barra de tareas (px de página). */
const LIFT = 34;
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
      lastTrailAt: 0, lastDash: 0, fast: false, departAt: 0, nextIdle: now0 + 15000, flinchAt: 0, scoot: false, dragUntil: 0, appFront: false, slot: null as Slot, summoned: false, scale: 1,
    };
    const restY = () => (info ? info.area.y + info.area.height - (restBottom + ((window as unknown as { __dyliGap?: number }).__dyliGap ?? GAP)) * zoom() : st.y);
    const bounds = () => {
      const a = info!.area;
      return { x0: a.x + 60, x1: a.x + a.width - 60, y0: a.y + 90, y1: restY() };
    };
    const clampTo = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const saveHome = () => {
      try {
        if (info) localStorage.setItem('imelody.dyli.homeX', String(Math.round(st.home.x - info.area.x)));
      } catch { /* sin almacenamiento */ }
    };
    const setFront = (front: boolean, slot: Slot, instant = false) => {
      if ((window as unknown as { __dyliNoFront?: boolean }).__dyliNoFront) return; // pruebas
      st.appFront = front;
      if (slot) st.slot = slot;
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
        st.home.y = restY();
      });
    };
    const offFront = bridge.onAppFront?.((f, slot) => setFront(f, slot));
    dragHandler = (dx, dy) => {
      if (winMotion.hidden) return;
      // el ratón da saltos irregulares (60-125 por segundo): no se mueve a Dyli directamente sino un objetivo, y Dyli lo
      // sigue con un muelle rápido y suave (aceleración continua: su líquido no tiembla ni se rompe con cada salto)
      if (!dragTarget.on) { dragTarget.x = st.x; dragTarget.y = st.y; dragTarget.on = true; }
      dragTarget.x += dx;
      // no se puede meter por debajo del borde de la barra de tareas
      dragTarget.y = Math.min(restY(), dragTarget.y + dy);
      // mientras lo sujetas (aunque no muevas el ratón) sigue en tu mano; cae al soltar (releaseDyli)
      st.dragUntil = performance.now() + 60000;
      st.trace = null;
      st.mode = 'home';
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
      restBottom += (Math.max(10, Math.min(60, winMotion.bottom)) - restBottom) * (1 - Math.exp(-dt * 2));
      // Con sus opciones abiertas se eleva un poco: así ninguna (tampoco las de las esquinas) queda tras la barra.
      const homeY = () => restY() - (pausedRef.current ? LIFT * zoom() : 0);
      if (st.mode === 'home' && !st.target) st.home.y = homeY();
      const music = musicEar.active && musicEar.level > 0.08;
      const engagedNow = engagedRef.current || mascot.busy || mascot.speaking > 0.02;
      // Llamado por voz con la app delante: cuando terminas con él, vuelve a la app.
      if (st.summoned && !engagedNow && now - (mascot.reaction?.at ?? 0) > 3000) {
        st.summoned = false;
        if (st.appFront && st.slot && st.mode !== 'toApp' && st.mode !== 'inApp') { st.trace = null; st.mode = 'toApp'; }
      }

      const hour = new Date().getHours();
      const night = hour >= 22 || hour < 7;
      const dCur = Math.hypot(cursor.x - st.x, cursor.y - st.y);
      // Se sobresalta si el cursor pasa muy deprisa a su lado (y se aparta un poco).
      if (cursor.speed > 2600 && dCur < 170 && now - cursor.at < 60 && now - st.flinchAt > 5000 && st.mode === 'home' && !winMotion.hidden) {
        st.flinchAt = now;
        mascot.react('surprise');
        st.vx += ((st.x - cursor.x) / Math.max(1, dCur)) * 260;
      }
      // Se inclina hacia el cursor cuando te acercas despacio (te presta atención).
      const leanT = dCur < 320 && now - cursor.at < 4000 ? Math.max(-1, Math.min(1, (cursor.x - st.x) / 220)) * (1 - dCur / 320) : 0;
      winMotion.lean += (leanT - winMotion.lean) * (1 - Math.exp(-dt * 3));
      const near = dCur < 170 && now - cursor.at < 3000;
      const still = pausedRef.current || near || engagedNow || document.hidden;
      let tvx = 0, tvy = 0, follow = 2.2;
      const dragging = now < st.dragUntil;
      if (!dragging && wasDragging) {
        // lo soltaste: cae recto, sin velocidad de lado
        wasDragging = false;
        dragTarget.on = false;
        st.vx = 0;
        st.vy = Math.max(0, Math.min(st.vy, 400));
        st.home.x = st.x;
        saveHome();
      }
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
      } else if (!still) {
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
          if (r < 0.38) {
            // mirar alrededor: dos puntos del escritorio, uno tras otro
            const p1 = { x: a2.x + Math.random() * a2.width, y: a2.y + Math.random() * a2.height * 0.8 };
            winMotion.look = { ...p1, at: now };
            window.setTimeout(() => { winMotion.look = { x: a2.x + Math.random() * a2.width, y: a2.y + Math.random() * a2.height * 0.8, at: performance.now() }; }, 1500);
          } else if (r < 0.62) {
            winMotion.stretchAt = now; // se estira hacia arriba y vuelve a asentarse
          } else {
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
        if (st.mode === 'home' && dashRequest.at > st.lastDash) {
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
              goTo({ x: clampTo(cursor.x + side * 110, b.x0, b.x1), y: clampTo(cursor.y + 50, b.y0, b.y1) });
              st.mode = 'visit';
              st.scoot = false;
              st.until = 0;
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
        if (st.mode === 'visit' && st.target && Math.hypot(st.target.x - st.x, st.target.y - st.y) < 4) {
          if (!st.until) {
            st.until = now + (st.scoot ? 1500 + Math.random() * 1500 : 4500);
            if (st.fast) { st.fast = false; mascot.react('excited', false); }
          }
          if (now > st.until) { st.mode = 'return'; st.until = now; }
        }
        if (st.mode === 'return') {
          if (now > st.until && st.target !== st.home) { st.target = st.home; st.departAt = now + 300; winMotion.look = { x: st.home.x, y: st.home.y, at: now }; }
          if (now <= st.until) st.target = null;
          if (Math.hypot(st.home.x - st.x, st.home.y - st.y) < 2.5) st.mode = 'home';
        }
        if (st.target && !(st.mode === 'trace' && !st.target)) {
          const dx = st.target.x - st.x, dy = st.target.y - st.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 0.5 && now > st.departAt) {
            // de vuelta desde lejos (la app, una visita) fluye más deprisa; cerca, despacio como una gota
            const vmax = st.mode === 'return' ? 150 + Math.min(750, dist * 0.7) : 150;
            const v = st.fast && st.mode === 'visit' ? Math.min(950, 60 + dist * 9) : Math.min(vmax * (night ? 0.7 : 1), 25 + dist * 1.2);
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
      dragPrev.x = st.x;
      dragPrev.y = st.y;
      const tracing = st.mode === 'trace' && st.trace && !st.target && !still;
      if (!tracing && !dragging && st.mode !== 'inApp') {
        // Soltado en el aire: cae con gravedad hasta la barra de tareas (como una gota) y rebota un poco.
        // (siempre cae, aunque al soltarlo se abra su menú: antes se quedaba flotando a media pantalla)
        const air = st.mode === 'home' && st.y < st.home.y - 2;
        if (air) {
          st.vy += 2600 * dt; // cae como una gota (rápido, directo a la barra)
          st.vx = 0;
          st.x += st.vx * dt;
          st.y += st.vy * dt;
          if (st.y >= st.home.y) {
            // ¡Plaf! Toca la barra: salpica (Orb.tsx) y se reagrupa.
            if (now - landed > 300) { landed = now; winMotion.landAt = now; winMotion.landV = st.vy; }
            st.y = st.home.y;
            st.vy = 0;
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
    };
  }, []);
}
