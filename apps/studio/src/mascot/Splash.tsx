/**
 * Pantalla de carga (19-nov, 7.ª versión). Queja: «sigo sintiendo que la pantalla de carga no forma parte de la
 * aplicación, tiene problemas de integración estética». Referencia: ElevenLabs no tiene «pantalla aparte», todo usa los
 * mismos componentes. Así que ahora la carga ES la app:
 * - la app se monta detrás a los 120 ms y se ve a través de un cristal esmerilado (backdrop-filter), con su barra y su
 *   menú reales;
 * - en el centro, una tarjeta igual que las de la app (borde de 1 px, radio 22, lavado lila/menta, misma letra Manrope e
 *   Inter, mismo rótulo en versalitas) con la pintura clásica dentro, a media luz, y la clave 3D (vídeo con alfa);
 * - al terminar, la clave y el nombre VUELAN a su sitio en la barra superior (el logo y «iMelody» de la app) mientras el
 *   cristal se aclara: no hay corte entre la carga y la app.
 * Todo con Web Animations (opacidad y transform → GPU). Suena la sintonía de violín (sounds.ts → playIntro).
 *
 * 19-nov (8.ª): «me gusta pero aún no me convence» + «explotar la estética» + FPS estrictos:
 * - fuera el cristal esmerilado de pantalla completa (desenfocaba la app ENTERA mientras se montaba, cada fotograma):
 *   ahora es un velo oscuro que solo cambia de opacidad;
 * - el agua de Dyli: al aparecer la clave cae una gota y se abren ondas sobre una superficie (anillos elípticos con
 *   filo lila/menta), y un brillo de agua pasa por la tarjeta;
 * - la pintura clásica se ve más (el usuario la quiso de vuelta) y sin filtro animado (oscurecida con un degradado);
 * - la barra de progreso lleva una gotita de luz en la punta.
 *
 * 18-nov (9.ª): «que el logo se mueva al cargar, que se complete; haz más interesante la carga»:
 * - la clave se DIBUJA sola al ritmo de la barra (brand/clefTimeline.ts: misma curva y mismos tiempos), con una gota de
 *   luz líquida en la punta; al completarse brota la esfera final con rebote y una onda de luz recorre el trazo;
 * - en ese instante (medido sobre el propio vídeo con requestVideoFrameCallback) se abren las ondas de agua;
 * - el porcentaje cuenta con la barra y las letras de «iMelody» caen una a una como gotas.
 */
import { useEffect, useRef, useState } from 'react';
import { playIntro } from './sounds';
import { BAR_DELAY, BAR_S, cssBezier } from '../brand/clefTimeline';

const STEPS = ['Afinando el violín', 'Despertando a Lyra', 'Abriendo tus partituras', 'Todo listo'];
const LOAD_MS = BAR_S * 1000;
const BAR_DELAY_MS = BAR_DELAY * 1000;
/** Segundo del vídeo en que se completa la clave (brota la esfera): ver clefTimeline (BAR_DELAY + BAR_S − 0,2). */
const CLEF_DONE_S = BAR_DELAY + BAR_S - 0.2;
const OUT_MS = 3150;
const FLY_MS = 820;
const EASE = 'cubic-bezier(.22,.7,.2,1)';
const FLY_EASE = 'cubic-bezier(.65,0,.2,1)';
const PAINTINGS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'];

export function Splash({ onMountApp }: { onMountApp?: () => void }) {
  const [gone, setGone] = useState(false);
  const [step, setStep] = useState(0);
  const [live, setLive] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pctRef = useRef<HTMLElement>(null);
  const [pic] = useState(() => PAINTINGS[Math.floor(Math.random() * PAINTINGS.length)]!);

  const stageH = Math.round(Math.max(170, Math.min(250, window.innerHeight * 0.3)));
  const stageW = Math.round(stageH * 0.62);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    playIntro();
    const q = <T extends Element>(s: string) => Array.from(root.querySelectorAll<T>(s));
    const one = (s: string) => root.querySelector<HTMLElement>(s);
    const anims: Animation[] = [];
    const run = (el: Element | null | undefined, kf: Keyframe[], o: KeyframeAnimationOptions) => {
      if (el) anims.push(el.animate(kf, { fill: 'both', easing: EASE, ...o }));
    };

    const video = videoRef.current;
    // Las ondas grandes se abren justo cuando la clave se completa: se mira el propio vídeo (si tarda en arrancar,
    // siguen en sincronía), con un temporizador de reserva.
    let popped = false;
    const pop = () => {
      if (popped) return;
      popped = true;
      q('.fs-ripple').slice(1).forEach((r, i) =>
        run(r, [{ transform: 'translate(-50%, -50%) scale(.08)', opacity: 0 }, { opacity: 0.95, offset: 0.1 }, { transform: 'translate(-50%, -50%) scale(1.15)', opacity: 0 }], { duration: 1500, delay: i * 230, easing: 'cubic-bezier(.2,.6,.35,1)' }),
      );
    };
    const popFallback = window.setTimeout(pop, CLEF_DONE_S * 1000 + 400);
    if (video) {
      video.onplaying = () => setLive(true);
      video.currentTime = 0;
      video.play().catch(() => undefined);
      const rvfc = (video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (n: number, m: { mediaTime: number }) => void) => number }).requestVideoFrameCallback;
      if (rvfc) {
        const watch = (_n: number, m: { mediaTime: number }) => {
          if (m.mediaTime >= CLEF_DONE_S - 0.02) pop();
          else if (!popped) rvfc.call(video, watch);
        };
        rvfc.call(video, watch);
      }
    }
    // Porcentaje con la misma curva que la barra (sin re-renderizar React en cada fotograma).
    const t0 = performance.now();
    let pctRaf = 0;
    const pct = () => {
      const u = (performance.now() - t0 - BAR_DELAY_MS) / LOAD_MS;
      if (pctRef.current) pctRef.current.textContent = `${Math.round(100 * cssBezier(0.4, 0.1, 0.3, 1, u))}%`;
      if (u < 1) pctRaf = requestAnimationFrame(pct);
    };
    pctRaf = requestAnimationFrame(pct);

    // El velo opaco se aclara en cuanto la app está montada detrás: queda el cristal esmerilado sobre la app real.
    run(one('.fs-solid'), [{ opacity: 1 }, { opacity: 0 }], { duration: 700, delay: 380, easing: 'ease-out' });
    // Tarjeta: sube y aparece como cualquier tarjeta de la app.
    run(one('.fs-card-bg'), [{ opacity: 0, transform: 'translateY(10px) scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 750, delay: 120 });
    const img = one('.fs-card-pic img') as HTMLImageElement | null;
    const showPic = () => {
      run(img, [{ opacity: 0 }, { opacity: 1 }], { duration: 1200, delay: 250, easing: 'ease-out' });
      run(img, [{ transform: 'scale(1.06) translate(-1%, 1%)' }, { transform: 'scale(1.14) translate(1%, -1%)' }], { duration: OUT_MS + FLY_MS, easing: 'linear' });
    };
    if (img) img.decode().then(showPic, showPic);
    run(one('.fs-stage'), [{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: 900, delay: 180 });
    q('.fs-text > *').forEach((el, i) => run(el, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 650, delay: 380 + i * 90 }));
    // Las letras del nombre caen una a una como gotas (se estiran al caer, se aplastan al llegar y se asientan).
    q('.fs-ch').forEach((el, i) =>
      run(el, [
        { opacity: 0, transform: 'translateY(-22px) scale(.86, 1.3)' },
        { opacity: 1, transform: 'translateY(2px) scale(1.12, .84)', offset: 0.55 },
        { opacity: 1, transform: 'translateY(-1px) scale(.97, 1.04)', offset: 0.8 },
        { opacity: 1, transform: 'none' },
      ], { duration: 620, delay: 470 + i * 70, easing: 'cubic-bezier(.3,.6,.4,1)' }),
    );
    run(one('.fs-bar > i'), [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: LOAD_MS, delay: BAR_DELAY_MS, easing: 'cubic-bezier(.4,.1,.3,1)' });
    // La gotita de luz en la punta de la barra (mismo ritmo).
    const barW = one('.fs-bar')?.getBoundingClientRect().width ?? 0;
    run(one('.fs-bar > b'), [{ transform: 'translateX(0)', opacity: 0 }, { opacity: 1, offset: 0.06 }, { transform: `translateX(${barW}px)`, opacity: 1 }], { duration: LOAD_MS, delay: BAR_DELAY_MS, easing: 'cubic-bezier(.4,.1,.3,1)' });
    // El agua: una gota cae sobre la superficie al pie de la clave y se abren tres ondas.
    run(one('.fs-drop'), [{ transform: 'translateY(-150px) scale(.7, 1.4)', opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: 'translateY(0) scale(1)', opacity: 1, offset: 0.92 }, { transform: 'translateY(0) scale(1.6, .3)', opacity: 0 }], { duration: 520, delay: 160, easing: 'cubic-bezier(.55,0,.9,.4)' });
    run(one('.fs-ripple'), [{ transform: 'translate(-50%, -50%) scale(.08)', opacity: 0 }, { opacity: 0.7, offset: 0.12 }, { transform: 'translate(-50%, -50%) scale(.7)', opacity: 0 }], { duration: 1500, delay: 640, easing: 'cubic-bezier(.2,.6,.35,1)' });
    // Un brillo de agua cruza la tarjeta una vez.
    run(one('.fs-sheen'), [{ transform: 'translateX(-120%) skewX(-16deg)' }, { transform: 'translateX(260%) skewX(-16deg)' }], { duration: 1500, delay: 900, easing: 'cubic-bezier(.45,0,.25,1)' });

    const mount = window.setTimeout(() => onMountApp?.(), 120);
    const timers = STEPS.slice(1).map((_, i) => window.setTimeout(() => setStep(i + 1), BAR_DELAY_MS + ((i + 1) * LOAD_MS) / (STEPS.length - 1)));

    // Salida: la clave y el nombre vuelan al logo y al título de la barra superior; lo demás se funde.
    const flyTo = (el: HTMLElement | null, target: Element | null, fit: 'height' | 'font') => {
      if (!el || !target) return false;
      const a = el.getBoundingClientRect();
      const b = target.getBoundingClientRect();
      if (!a.width || !b.width) return false;
      el.style.transformOrigin = 'center'; // los centros se calculan con el origen en el centro
      let s: number;
      if (fit === 'height') s = b.height / (a.height * 0.86); // la clave ocupa ~86 % del alto del vídeo
      else s = parseFloat(getComputedStyle(target).fontSize) / parseFloat(getComputedStyle(el).fontSize);
      const dx = b.left + b.width / 2 - (a.left + a.width / 2);
      const dy = b.top + b.height / 2 - (a.top + a.height / 2);
      el.animate([{ transform: 'none' }, { transform: `translate(${dx}px, ${dy}px) scale(${s})` }], { duration: FLY_MS, easing: FLY_EASE, fill: 'both' });
      el.animate([{ opacity: 1 }, { opacity: 1, offset: 0.82 }, { opacity: 0 }], { duration: FLY_MS, easing: 'linear', fill: 'both' });
      return true;
    };
    const out = window.setTimeout(() => {
      root.style.pointerEvents = 'none';
      const flewLogo = flyTo(one('.fs-stage'), document.querySelector('.topbar .logo'), 'height');
      const flewName = flyTo(one('.fs-name'), document.querySelector('.topbar .brand h1'), 'font');
      if (!flewLogo) one('.fs-stage')?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'both' });
      if (!flewName) one('.fs-name')?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'both' });
      const fade = (el: Element | null, d: number, delay = 0) => el?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: d, delay, easing: 'ease-in', fill: 'both' });
      fade(one('.fs-card-bg'), 380);
      q('.fs-text > *:not(.fs-name)').forEach((el) => fade(el, 260));
      fade(one('.fs-glass'), FLY_MS * 0.85, 120);
    }, OUT_MS);
    const end = window.setTimeout(() => setGone(true), OUT_MS + FLY_MS + 60);
    return () => {
      [mount, out, end, popFallback, ...timers].forEach((t) => window.clearTimeout(t));
      cancelAnimationFrame(pctRaf);
      anims.forEach((a) => a.cancel());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (gone) return null;
  return (
    <div className="fsplash" ref={rootRef} aria-hidden>
      <div className="fs-glass" />
      <div className="fs-solid" />
      <div className="fs-card">
        <div className="fs-card-bg">
          <div className="fs-card-pic">
            <img src={`${import.meta.env.BASE_URL}splash/${pic}.jpg`} alt="" decoding="async" />
          </div>
          <i className="fs-sheen" />
        </div>
        <div className="fs-stage" style={{ width: stageW, height: stageH }}>
          {/* La superficie del agua al pie de la clave: la gota y sus ondas (detrás de la clave). */}
          <div className="fs-water">
            <span className="fs-ripple" />
            <span className="fs-ripple" />
            <span className="fs-ripple" />
            <span className="fs-drop" />
          </div>
          <img className={`fs-still${live ? ' off' : ''}`} src={`${import.meta.env.BASE_URL}splash/clef-first.png`} alt="" />
          <video ref={videoRef} className={`fs-live${live ? ' on' : ''}`} src={`${import.meta.env.BASE_URL}splash/clef.webm`} muted playsInline preload="auto" />
        </div>
        <div className="fs-text">
          <span className="fs-eyebrow">Tu estudio de música</span>
          <h1 className="fs-name" aria-label="iMelody">
            {'iMelody'.split('').map((ch, i) => (
              <span className="fs-ch" key={i}>{ch}</span>
            ))}
          </h1>
          <p className="fs-lede">Partituras, vídeos e instrumentos en un solo sitio, con Lyra a tu lado.</p>
          <div className="fs-foot">
            <div className="fs-bar"><i /><b /></div>
            <div className="fs-step">
              <b ref={pctRef}>0%</b> {STEPS[step]}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
