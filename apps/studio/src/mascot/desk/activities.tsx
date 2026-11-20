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

export type DyliActivity = 'read' | 'sing' | 'dance';

/** La actividad en curso (Orb.tsx la lee para la cara y el cuerpo). */
export const dyliActivity = { kind: null as DyliActivity | null, at: 0, until: 0 };
/** Dónde está su cara ahora (px de página desde el centro de su caja) y hacia dónde miran sus ojos (px). */
export const orbFace = { x: 0, y: 0, lx: 0, ly: 0, r: 30 };
/** Pedir un arrancón (useDrift lo atiende). */
export const dashRequest = { at: 0 };

const DUR: Record<DyliActivity, number> = { read: 14000, sing: 9000, dance: 11000 };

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
      // leer solo posado en la barra (el libro está apoyado en ella): si se levanta o se va, guarda el libro
      if (a.kind === 'read' && !winMotion.resting) { a.kind = null; setKind(null); next = now + 15000; return; }
      if (a.kind && interrupted && winMotion.dragging && (a.kind === 'read' || a.kind === 'dance')) mascot.react('annoyed');
      if (a.kind && (now > a.until || interrupted)) {
        a.kind = null;
        setKind(null);
        next = now + (interrupted ? 15000 : 25000 + Math.random() * 35000);
        return;
      }
      // Suena música (instrumentos) en el PC: baila mientras dure (lo demás puede esperar).
      // solo con instrumentos (música), no con voces hablando
      const playing = musicEar.active && musicEar.level > 0.1 && musicEar.instrument > 0.6;
      if (playing) musicOn = musicOn || now;
      else musicOn = 0;
      if (musicOn && now - musicOn > 1200 && !interrupted) {
        if (a.kind !== 'dance') { a.kind = 'dance'; a.at = now; setKind('dance'); mascot.react('excited', false); }
        a.until = Math.max(a.until, now + 2500);
        return;
      }
      if (a.kind || interrupted || now < next) return;
      const hour = new Date().getHours();
      if (hour >= 23 || hour < 7) { next = now + 60000; return; } // de noche, tranquilo
      const music = musicEar.active && musicEar.level > 0.08 && musicEar.instrument > 0.6;
      const r = Math.random();
      let k: DyliActivity | 'dash';
      if (music) k = r < 0.7 ? 'dance' : r < 0.9 ? 'sing' : 'dash';
      else k = r < 0.45 && winMotion.resting ? 'read' : r < 0.75 ? 'sing' : 'dash';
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
    (window as unknown as { __dyliReact?: (k: string) => void }).__dyliReact = (k) => mascot.react(k as Parameters<typeof mascot.react>[0]);
    // Para probar: __dyliAct('read' | 'sing' | 'dance' | 'dash')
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

/** Dónde van el libro y la guitarra respecto al centro de su cuerpo (px de página): las «manos» de líquido de Orb.tsx
 *  se colocan en los mismos sitios para sujetarlos. */
/** bookShow: cuánto del libro asoma por encima de la barra de tareas (el resto queda detrás de ella). */
export const PROP_GEOM = { bookShow: 14, bookHalfW: 31, guitarHole: { x: -10, y: 22 }, guitarNeck: { x: 18, y: 12 } };
/** Cuándo rasgueó por última vez (las cuerdas vibran). */
export const strumState = { at: -1e9 };

/**
 * Los accesorios (18-nov, 2.ª versión: «me gustaban más antes sus lentes; el libro y la guitarra, más realistas pero sin
 * perder su estilo»): dibujos de verdad en la paleta de Dyli (perla, lavanda, menta, grafito), pegados a su cara.
 * Entran con su animación (ponerse las gafas, abrir el libro, coger la guitarra) y salen con la inversa (quitárselas,
 * cerrarlo, guardarla). Sus manos son de su propio líquido (Orb.tsx) y los sujetan.
 */
export function DyliProps({ kind }: { kind: DyliActivity | null }) {
  // se quedan montados un momento al terminar, para la animación de guardarlos
  const [shown, setShown] = useState<DyliActivity | null>(kind);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (kind) { setShown(kind); setLeaving(false); return undefined; }
    if (!shown) return undefined;
    setLeaving(true);
    const id = window.setTimeout(() => { setShown(null); setLeaving(false); }, 650);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  const faceRef = useRef<HTMLDivElement>(null);
  const glassesRef = useRef<SVGSVGElement>(null);
  const bookRef = useRef<HTMLDivElement>(null);
  const guitarRef = useRef<HTMLDivElement>(null);
  const stringsRef = useRef<SVGGElement>(null);
  useEffect(() => {
    if (!shown) return undefined;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const f = faceRef.current;
      if (f) f.style.transform = `translate(${orbFace.x.toFixed(1)}px, ${orbFace.y.toFixed(1)}px)`;
      const g = glassesRef.current;
      if (g) g.style.translate = `${(orbFace.lx * 0.85).toFixed(1)}px ${(orbFace.ly * 0.85).toFixed(1)}px`;
      // el libro está apoyado en la barra de tareas: su ventana acaba justo en el borde (solo se ve la parte de arriba)
      const bk = bookRef.current;
      if (bk) bk.style.top = `${(winMotion.floor - orbFace.y - PROP_GEOM.bookShow - 2).toFixed(1)}px`;
      const gt = guitarRef.current;
      if (gt) gt.style.translate = `0 ${Math.min(0, winMotion.floor - orbFace.y - 40).toFixed(1)}px`;
      // cuerdas que vibran después de cada rasgueo
      const st = stringsRef.current;
      if (st) {
        const e = Math.exp(-(performance.now() - strumState.at) / 260);
        st.style.transform = `translateX(${(Math.sin(performance.now() / 9) * 0.7 * e).toFixed(2)}px)`;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [shown]);
  if (!shown) return null;
  return (
    <div className={`dyli-props ${shown} ${leaving ? 'leaving' : ''}`} aria-hidden>
      <div className="dyli-face" ref={faceRef}>
        {shown === 'read' && (
          <>
            <svg className="dyli-glasses" ref={glassesRef} viewBox="-30 -12 60 24" width="60" height="24">
              <defs>
                <linearGradient id="dyliLens" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#ffffff" stopOpacity="0.28" />
                  <stop offset="0.45" stopColor="#e4dcf6" stopOpacity="0.06" />
                  <stop offset="1" stopColor="#c9ecdf" stopOpacity="0.16" />
                </linearGradient>
              </defs>
              <circle cx="-9.5" cy="0" r="8.2" fill="url(#dyliLens)" />
              <circle cx="9.5" cy="0" r="8.2" fill="url(#dyliLens)" />
              <path className="glint" d="M-14.5 -3.5 Q-12.5 -6.2 -9.5 -6.6 M4.5 -3.5 Q6.5 -6.2 9.5 -6.6" />
              <circle className="rim" cx="-9.5" cy="0" r="8.2" />
              <circle className="rim" cx="9.5" cy="0" r="8.2" />
              <path className="rim" d="M-1.6 -1.2 Q0 -3 1.6 -1.2 M-17.6 -1.5 L-24 -4 M17.6 -1.5 L24 -4" />
            </svg>
            {/* el libro, de pie sobre la barra de tareas y abierto hacia él: vemos su tapa de atrás, el canto de las
                páginas y el lomo; el resto queda detrás de la barra */}
            <div className="dyli-bookbar" ref={bookRef} style={{ height: PROP_GEOM.bookShow + 2 }}>
              <div className="dyli-bookback">
                <div className="pages" />
                <div className="cover l" />
                <div className="cover r" />
                <div className="spine" />
                <div className="title" />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
