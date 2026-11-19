/**
 * Lo que Dyli hace por su cuenta en el escritorio (18-nov: «sigo sin sentir que está vivo… colócale lentes, que se
 * mueva de repente, que tenga personalidad: haciendo acciones, cantando, leyendo, tocando algún instrumento»).
 *
 * Cada cierto tiempo, si nadie le pide nada, elige una actividad según el momento:
 *  - LEER: se pone sus gafas redondas, aparece un librito y sus ojos recorren las líneas (y pasa la página).
 *  - CANTAR: cierra los ojos contento, se mece y le salen notas; tararea bajito (si no está silenciado).
 *  - TOCAR: aparece una guitarrita a su lado, rasguea a ritmo y salen notas. Con música sonando, toca más a menudo.
 *  - ARRANCÓN: de repente sale disparado un poco por la barra y frena (lo hace desk/useDrift.ts).
 * Se interrumpe en cuanto le haces caso (menú, hablarle, arrastrarlo) o se esconde. Los accesorios son SVG encima de
 * su cuerpo, colocados en cada fotograma donde está su cara (orbFace, que escribe Orb.tsx).
 */
import { useEffect, useRef, useState } from 'react';
import { mascot } from '../store';
import { musicEar } from '../musicEar';
import { winMotion } from './useDrift';

export type DyliActivity = 'read' | 'sing' | 'play';

/** La actividad en curso (Orb.tsx la lee para la cara y el cuerpo). */
export const dyliActivity = { kind: null as DyliActivity | null, at: 0, until: 0 };
/** Dónde está su cara ahora (px de página desde el centro de su caja) y hacia dónde miran sus ojos (px). */
export const orbFace = { x: 0, y: 0, lx: 0, ly: 0, r: 30 };
/** Pedir un arrancón (useDrift lo atiende). */
export const dashRequest = { at: 0 };

const DUR: Record<DyliActivity, number> = { read: 14000, sing: 9000, play: 11000 };

export function useActivities(enabled: boolean, busy: boolean, hum: () => void): DyliActivity | null {
  const [kind, setKind] = useState<DyliActivity | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const humRef = useRef(hum);
  humRef.current = hum;
  useEffect(() => {
    if (!enabled) return undefined;
    let next = performance.now() + 20000 + Math.random() * 15000;
    let musicOn = 0;
    const id = window.setInterval(() => {
      const now = performance.now();
      const a = dyliActivity;
      const interrupted = busyRef.current || winMotion.hidden || winMotion.dragging;
      if (a.kind && (now > a.until || interrupted)) {
        a.kind = null;
        setKind(null);
        next = now + (interrupted ? 15000 : 25000 + Math.random() * 35000);
        return;
      }
      // Suena música o un instrumento: saca la guitarra y toca contigo mientras dure (lo demás puede esperar).
      const playing = musicEar.active && musicEar.level > 0.12;
      if (playing) musicOn = musicOn || now;
      else musicOn = 0;
      if (musicOn && now - musicOn > 1200 && !interrupted) {
        if (a.kind !== 'play') { a.kind = 'play'; a.at = now; setKind('play'); }
        a.until = Math.max(a.until, now + 2500);
        return;
      }
      if (a.kind || interrupted || now < next) return;
      const hour = new Date().getHours();
      if (hour >= 23 || hour < 7) { next = now + 60000; return; } // de noche, tranquilo
      const music = musicEar.active && musicEar.level > 0.08;
      const r = Math.random();
      let k: DyliActivity | 'dash';
      if (music) k = r < 0.55 ? 'play' : r < 0.9 ? 'sing' : 'dash';
      else k = r < 0.4 ? 'read' : r < 0.62 ? 'sing' : r < 0.82 ? 'play' : 'dash';
      if (k === 'dash') {
        dashRequest.at = now;
        next = now + 20000 + Math.random() * 25000;
        return;
      }
      a.kind = k;
      a.at = now;
      a.until = now + DUR[k] * (0.8 + Math.random() * 0.4);
      setKind(k);
      if (k === 'sing') humRef.current();
      if (k === 'read') mascot.react('question', false);
    }, 400);
    // Para probar: __dyliAct('read' | 'sing' | 'play' | 'dash')
    (window as unknown as { __dyliAct?: (k: string) => void }).__dyliAct = (k) => {
      const now = performance.now();
      if (k === 'dash') { dashRequest.at = now; return; }
      Object.assign(dyliActivity, { kind: k as DyliActivity, at: now, until: now + 12000 });
      setKind(k as DyliActivity);
    };
    return () => {
      window.clearInterval(id);
      dyliActivity.kind = null;
    };
  }, [enabled]);
  return kind;
}

/** Los accesorios encima de Dyli (gafas, libro, guitarra, notas), pegados a su cara. */
export function DyliProps({ kind }: { kind: DyliActivity | null }) {
  const faceRef = useRef<HTMLDivElement>(null);
  const glassesRef = useRef<SVGSVGElement>(null);
  const bookRef = useRef<SVGSVGElement>(null);
  const guitarRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!kind) return undefined;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const f = faceRef.current;
      if (f) f.style.transform = `translate(${orbFace.x.toFixed(1)}px, ${orbFace.y.toFixed(1)}px)`;
      // las gafas siguen a los ojos (un poco menos: están apoyadas en la cara)
      const g = glassesRef.current;
      // el libro, delante de su cuerpo pero nunca por debajo de la barra de tareas (bloque sólido)
      const bk = bookRef.current;
      if (bk) bk.style.top = `${Math.min(4, winMotion.floor - orbFace.y - 29).toFixed(1)}px`;
      const gt = guitarRef.current;
      if (gt) gt.style.top = `${Math.min(-26, winMotion.floor - orbFace.y - 64).toFixed(1)}px`;
      if (g) g.style.translate = `${(orbFace.lx * 0.85).toFixed(1)}px ${(orbFace.ly * 0.85).toFixed(1)}px`;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [kind]);
  if (!kind) return null;
  return (
    <div className={`dyli-props ${kind}`} aria-hidden>
      <div className="dyli-face" ref={faceRef}>
        {kind === 'read' && (
          <>
            <svg className="dyli-glasses" ref={glassesRef} viewBox="-30 -12 60 24" width="60" height="24">
              <circle cx="-9.5" cy="0" r="8.2" />
              <circle cx="9.5" cy="0" r="8.2" />
              <path d="M-1.6 -1.2 Q0 -3 1.6 -1.2 M-17.6 -1.5 L-24 -4 M17.6 -1.5 L24 -4" />
            </svg>
            <svg className="dyli-book" ref={bookRef} viewBox="-26 -14 52 28" width="52" height="28">
              <path className="cover" d="M0 -9 C-8 -13 -17 -12 -24 -9 L-24 11 C-17 8 -8 8 0 12 C8 8 17 8 24 11 L24 -9 C17 -12 8 -13 0 -9 Z" />
              <path className="pages" d="M0 -8 C-7 -11 -15 -11 -21 -8 L-21 8 C-15 6 -7 6 0 9 Z M0 -8 C7 -11 15 -11 21 -8 L21 8 C15 6 7 6 0 9 Z" />
              <path className="lines" d="M-17 -4 H-5 M-17 0 H-4 M-17 4 H-7 M5 -4 H17 M4 0 H17 M6 4 H15" />
              <path className="flip" d="M0 -8 C7 -11 15 -11 21 -8 L21 8 C15 6 7 6 0 9 Z" />
            </svg>
          </>
        )}
        {kind === 'play' && (
          <svg className="dyli-guitar" ref={guitarRef} viewBox="-20 -40 40 80" width="34" height="68">
            <path className="neck" d="M-2 -38 H2 V2 H-2 Z" />
            <path className="body" d="M0 -2 C9 -2 11 6 8 11 C14 15 13 30 0 31 C-13 30 -14 15 -8 11 C-11 6 -9 -2 0 -2 Z" />
            <circle className="hole" cx="0" cy="13" r="3.6" />
            <path className="strings" d="M-1.2 -36 V26 M0 -36 V26 M1.2 -36 V26" />
          </svg>
        )}
        {(kind === 'sing' || kind === 'play') && (
          <div className="dyli-notes">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} style={{ '--i': i } as React.CSSProperties}>
                {i % 2 ? (
                  <svg viewBox="0 0 16 18" width="15" height="17"><path d="M5 3 L14 1 V12.5" /><path d="M5 3 V14" /><ellipse cx="3.2" cy="14.5" rx="3" ry="2.3" /><ellipse cx="12.2" cy="13" rx="3" ry="2.3" /></svg>
                ) : (
                  <svg viewBox="0 0 12 18" width="11" height="17"><path d="M5 14 V1.5 Q9 3 10 7" /><ellipse cx="3.2" cy="14.5" rx="3.2" ry="2.4" /></svg>
                )}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
