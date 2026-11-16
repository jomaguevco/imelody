/**
 * El huevo de Dyli (perla, como él): se ve en el lado donde Dyli NO está. Se mece despacio y de vez en cuando da un
 * golpecito (algo se mueve dentro). Al tocarlo: tiembla, se agrieta en zigzag por el medio, la mitad de arriba sale
 * volando girando y la de abajo cae, con destellos; entonces avisa (`onHatched`) para que salga Dyli. Al aparecer
 * (Dyli se fue al otro lado) entra con un rebote.
 *
 * Dibujado en 2D con sombreado de esfera (luz arriba a la izquierda, brillo especular, reflejos nacarados y sombra
 * en el suelo): se ve en 3D sin otro motor gráfico.
 */
import { useEffect, useRef } from 'react';
import { createMascotGL } from './mascotGL';

export type EggMode = 'idle' | 'crack' | 'appear';

const CRACK_MS = 850;
const APPEAR_MS = 480;

export function Egg({ size, mode, onClick, onHatched, title, still = false, calm = false }: { size: number; mode: EggMode; onClick?: () => void; onHatched?: () => void; title?: string; still?: boolean; calm?: boolean }) {
  /* `calm` (huevo del escritorio, 14-nov: «muy grande, que no sea llamativo»): casi quieto, sin golpecitos desde
     dentro y a ~20 fps (apenas gasta gráfica mientras usas otras aplicaciones). */
  const calmRef = useRef(calm);
  calmRef.current = calm;
  const ref = useRef<HTMLCanvasElement>(null);
  // Quieto (mientras cantas en el karaoke): se pinta una vez y no se vuelve a pintar; no gasta gráfica.
  const stillRef = useRef(still);
  stillRef.current = still;
  const modeRef = useRef<{ mode: EggMode; at: number }>({ mode, at: performance.now() });
  const hatchedRef = useRef(onHatched);
  hatchedRef.current = onHatched;
  useEffect(() => {
    modeRef.current = { mode, at: performance.now() };
  }, [mode]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const S = size;
    // Con 3D se pinta al doble y se reduce (como Dyli): sin esto el borde salía dentado.
    const SS = dpr >= 2 ? 1 : 2;
    canvas.width = Math.round(S * dpr) * SS;
    canvas.height = Math.round(S * dpr) * SS;
    // Con el mismo motor 3D que Dyli (ray marching en la tarjeta gráfica): cáscara perla con luz de estudio, sombras,
    // motitas, la grieta en 3D y, al partirse, dos mitades huecas. Si no hay WebGL, el dibujo 2D de antes.
    const glr = createMascotGL(canvas);
    const ctx = glr ? null : canvas.getContext('2d')!;
    if (!glr) {
      canvas.width = Math.round(S * dpr);
      canvas.height = Math.round(S * dpr);
    }
    let raf = 0;
    let done = false;
    const t0 = performance.now();
    let knockAt = t0 + 2500 + Math.random() * 3000;
    // Grieta en zigzag alrededor del ecuador (fija para este huevo).
    const zig = Array.from({ length: 9 }, (_, i) => ({ x: -1 + (2 * i) / 8, y: (i % 2 ? -1 : 1) * (0.07 + Math.random() * 0.05) }));
    const sparks = Array.from({ length: 14 }, () => ({ a: Math.random() * Math.PI * 2, v: 0.6 + Math.random() * 0.7, s: 0.6 + Math.random() * 0.8 }));

    /** El contorno del huevo (más estrecho arriba), centrado, de radio `w` (ancho) × `h` (alto). */
    const eggPath = (c: CanvasRenderingContext2D, w: number, h: number) => {
      c.beginPath();
      for (let k = 0; k <= 64; k++) {
        const th = (k / 64) * Math.PI * 2;
        const x = w * Math.sin(th) * (1 - 0.13 * Math.cos(th));
        const y = -h * Math.cos(th);
        if (k === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.closePath();
    };
    /** La cáscara con su sombreado de perla. */
    const shell = (c: CanvasRenderingContext2D, w: number, h: number) => {
      eggPath(c, w, h);
      const g = c.createRadialGradient(-w * 0.35, -h * 0.45, w * 0.1, 0, 0, h * 1.15);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.45, '#f4f1ec');
      g.addColorStop(0.8, '#ddd8d0');
      g.addColorStop(1, '#bdb6ad');
      c.fillStyle = g;
      c.fill();
      // Reflejos nacarados (menta y rosa, muy suaves), como el cuerpo de Dyli.
      c.save();
      eggPath(c, w, h);
      c.clip();
      const m = c.createRadialGradient(w * 0.55, h * 0.35, 0, w * 0.55, h * 0.35, w * 0.9);
      m.addColorStop(0, 'rgba(167,229,211,0.22)');
      m.addColorStop(1, 'rgba(167,229,211,0)');
      c.fillStyle = m;
      c.fillRect(-w * 1.5, -h * 1.5, w * 3, h * 3);
      const p = c.createRadialGradient(-w * 0.6, h * 0.45, 0, -w * 0.6, h * 0.45, w * 0.8);
      p.addColorStop(0, 'rgba(244,197,210,0.18)');
      p.addColorStop(1, 'rgba(244,197,210,0)');
      c.fillStyle = p;
      c.fillRect(-w * 1.5, -h * 1.5, w * 3, h * 3);
      c.restore();
      // Brillo especular arriba a la izquierda.
      c.save();
      c.translate(-w * 0.38, -h * 0.5);
      c.rotate(-0.5);
      const sp = c.createRadialGradient(0, 0, 0, 0, 0, w * 0.32);
      sp.addColorStop(0, 'rgba(255,255,255,0.95)');
      sp.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = sp;
      c.scale(1, 0.6);
      c.beginPath();
      c.arc(0, 0, w * 0.32, 0, Math.PI * 2);
      c.fill();
      c.restore();
    };
    /** La línea de la grieta (hasta `p` de su largo). */
    const crackLine = (c: CanvasRenderingContext2D, w: number, h: number, p: number) => {
      const n = Math.max(2, Math.round(zig.length * p));
      c.beginPath();
      for (let i = 0; i < n; i++) {
        const q = zig[i]!;
        const x = q.x * w * 0.98;
        const y = q.y * h;
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
    };

    /** El huevo en 3D: balanceo (inclinación), golpecitos (se aplasta), grieta y partirse. */
    const renderGL = (now: number, m: EggMode, age: number, t: number) => {
      const D = Math.round(S * dpr) * SS;
      const R = D * 0.29;
      let scale = 1;
      if (m === 'appear') {
        const p = Math.min(1, age / APPEAR_MS);
        scale = p < 1 ? 0.35 + 0.65 * (1 + 2.2 * Math.pow(p - 1, 3) + 1.2 * Math.pow(p - 1, 2)) : 1;
      }
      const quiet = calmRef.current && m === 'idle';
      let roll = (quiet ? 0.02 : 0.06) * Math.sin(t * 1.4);
      let knock = 0;
      if (quiet) knockAt = Math.max(knockAt, now + 1000);
      else if (now > knockAt) {
        const k = (now - knockAt) / 420;
        if (k < 1) {
          roll += 0.13 * Math.sin(k * Math.PI * 4) * (1 - k);
          knock = Math.sin(k * Math.PI) * (1 - k);
        } else knockAt = now + 3500 + Math.random() * 4000;
      }
      let crack = 0;
      let split = 0;
      if (m === 'crack') {
        const p = age / CRACK_MS;
        crack = Math.min(1, p / 0.5);
        roll = 0.17 * Math.sin(age / 28) * Math.min(1, p * 2) * (p < 0.5 ? 1 : 0);
        knock = p < 0.5 ? 0.6 * Math.abs(Math.sin(age / 40)) : 0;
        split = p < 0.5 ? 0 : Math.min(1, (p - 0.5) / 0.5);
        if (p >= 1 && !done) {
          done = true;
          hatchedRef.current?.();
        }
      }
      const r = R * scale;
      // El mismo suelo que Dyli (Mascot: S·0,56 + R·1,12): al salir del huevo queda exactamente donde luego está.
      const ground = D * 0.56 + R * 1.12;
      const sy = 1 - knock * 0.06;
      const sx = 1 + knock * 0.05;
      glr!.render({
        size: D,
        cx: D / 2,
        cy: ground - r * 1.2 * sy,
        R: r,
        time: t,
        sx,
        sy,
        turn: (quiet ? 0.08 : 0.25) * Math.sin(t * 0.5),
        tilt: 0,
        eyeStyle: split > 0 && split < 0.85 ? [1, 1] : [0, 0],
        eyeVS: [1, 1],
        eyeBig: [1, 1],
        eyeH: 1,
        blink: 0,
        sad: 0,
        happy: split > 0 ? 0.8 * Math.min(1, (1 - split) / 0.3) : 0,
        roll,
        beakOpen: 0,
        crestAngle: 0,
        crestLag: 0,
        aura: 0,
        groundY: ground,
        shadowScale: 1.05 * scale * (1 - split * 0.4),
        shadowAlpha: 1,
        browKind: 0,
        brow: 0,
        egg: [1, crack, split * 0.999 + 0.001 * (split > 0 ? 1 : 0)],
      });
    };
    let stillDrawn = false;
    let lastCalm = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const { mode: m, at } = modeRef.current;
      const age = now - at;
      if (stillRef.current && m !== 'crack' && (m !== 'appear' || age > APPEAR_MS)) {
        if (stillDrawn) return;
        stillDrawn = true;
      } else stillDrawn = false;
      if (calmRef.current && m === 'idle' && now - lastCalm < 48) return;
      lastCalm = now;
      const t = (now - t0) / 1000;
      if (glr) {
        renderGL(now, m, age, t);
        return;
      }
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, S, S);
      const cx = S / 2;
      const ground = S * 0.9;
      const w = size * 0.25;
      const h = size * 0.32;
      let scale = 1;
      let alpha = 1;
      if (m === 'appear') {
        const p = Math.min(1, age / APPEAR_MS);
        // Entra con un rebote (sale pequeño, se pasa un poco y se asienta).
        scale = p < 1 ? 0.35 + 0.65 * (1 + 2.2 * Math.pow(p - 1, 3) + 1.2 * Math.pow(p - 1, 2)) : 1;
        alpha = Math.min(1, p * 2.5);
      }
      // Balanceo suave y, de vez en cuando, un golpecito desde dentro.
      const quiet2 = calmRef.current && m === 'idle';
      let rot = (quiet2 ? 0.015 : 0.05) * Math.sin(t * 1.4);
      if (quiet2) knockAt = Math.max(knockAt, now + 1000);
      else if (now > knockAt) {
        const k = (now - knockAt) / 420;
        if (k < 1) rot += 0.12 * Math.sin(k * Math.PI * 4) * (1 - k);
        else knockAt = now + 3500 + Math.random() * 4000;
      }
      let crackP = 0;
      let split = 0;
      if (m === 'crack') {
        const p = age / CRACK_MS;
        crackP = Math.min(1, p / 0.5);
        rot = 0.16 * Math.sin(age / 28) * Math.min(1, p * 2) * (p < 0.5 ? 1 : 0);
        split = p < 0.5 ? 0 : Math.min(1, (p - 0.5) / 0.5);
        if (p >= 1 && !done) {
          done = true;
          hatchedRef.current?.();
        }
      }
      const cy = ground - h * scale;
      // Sombra en el suelo.
      ctx.globalAlpha = alpha * (1 - split * 0.8);
      const sh = ctx.createRadialGradient(cx, ground, 0, cx, ground, w * 1.2 * scale);
      sh.addColorStop(0, 'rgba(0,0,0,0.35)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.save();
      ctx.translate(cx, ground);
      ctx.scale(1, 0.25);
      ctx.beginPath();
      ctx.arc(0, 0, w * 1.2 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(cx, ground);
      ctx.rotate(rot);
      ctx.translate(0, -h * scale);
      ctx.scale(scale, scale);
      if (split <= 0) {
        shell(ctx, w, h);
        if (crackP > 0) {
          ctx.lineWidth = 2.2;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = 'rgba(70,60,52,0.85)';
          crackLine(ctx, w, h, crackP);
          ctx.stroke();
          ctx.lineWidth = 1;
          ctx.strokeStyle = 'rgba(255,255,255,0.7)';
          ctx.translate(0, 1.4);
          crackLine(ctx, w, h, crackP);
          ctx.stroke();
        }
      } else {
        // Se parte: la mitad de arriba sale volando girando; la de abajo baja y se desvanece.
        const e = split;
        const clipHalf = (top: boolean) => {
          ctx.beginPath();
          ctx.moveTo(-w * 1.6, top ? -h * 1.6 : h * 1.6);
          ctx.lineTo(-w * 1.6, zig[0]!.y * h);
          for (const q of zig) ctx.lineTo(q.x * w * 0.98, q.y * h);
          ctx.lineTo(w * 1.6, zig[zig.length - 1]!.y * h);
          ctx.lineTo(w * 1.6, top ? -h * 1.6 : h * 1.6);
          ctx.closePath();
          ctx.clip();
        };
        ctx.save();
        ctx.globalAlpha = alpha * (1 - e);
        ctx.translate(e * w * 0.5, -e * h * 1.6);
        ctx.rotate(e * 1.2);
        clipHalf(true);
        shell(ctx, w, h);
        ctx.restore();
        ctx.save();
        ctx.globalAlpha = alpha * (1 - e);
        ctx.translate(0, e * h * 0.25);
        clipHalf(false);
        shell(ctx, w, h);
        ctx.restore();
        // Destellos que salen del centro.
        ctx.globalAlpha = 1 - e;
        for (const s of sparks) {
          const r = (0.3 + e * 1.4 * s.v) * h;
          const x = Math.cos(s.a) * r;
          const y = Math.sin(s.a) * r * 0.8;
          const rr = 3.2 * s.s * (1 - e * 0.6);
          ctx.fillStyle = s.s > 1 ? '#ffd76a' : '#ffffff';
          ctx.beginPath();
          for (let k = 0; k < 8; k++) {
            const a = (k * Math.PI) / 4;
            const q = k % 2 === 0 ? rr : rr * 0.3;
            if (k === 0) ctx.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
            else ctx.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
          }
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      glr?.dispose();
    };
  }, [size]);

  return (
    <canvas
      ref={ref}
      className="dyli-egg"
      style={{ width: size, height: size, cursor: onClick ? 'pointer' : undefined }}
      onClick={onClick}
      title={title}
      role={onClick ? 'button' : undefined}
      aria-label={title}
    />
  );
}
