/**
 * Pantalla de carga (17-nov, rehecha con más detalle, en el estilo perla/cristal de la app):
 * - fondo de piedra oscura con grano y orbes pastel (menta, lavanda, melocotón, cielo) que flotan despacio;
 * - un pentagrama ondulado que cruza la pantalla y por el que pasa un brillo;
 * - Dyli en el centro, sobre un reflejo, con ondas de sonido que salen de él y notas que suben;
 * - el nombre letra a letra, una línea debajo, un ecualizador perla y lo que se está preparando.
 * Se desvanece sola (mínimo ~3 s para verla) y luego se quita del todo (no gasta nada después).
 */
import { useEffect, useState } from 'react';
import { Mascot } from './Mascot';
import type { MascotState } from './store';

const STEPS = ['Afinando las cuerdas…', 'Despertando a Dyli…', 'Preparando tus canciones…', 'Todo listo'];
const NOTES = ['♪', '♫', '♩', '♬', '♪', '♫', '♩', '♪'];
/** Pentagrama ondulado: cinco líneas paralelas que suben y bajan suavemente a lo ancho. */
const staffPath = (k: number) => {
  const y0 = 300 + k * 14;
  let d = `M -50 ${y0}`;
  for (let x = -50; x <= 1650; x += 25) d += ` L ${x} ${(y0 + Math.sin(x / 260) * 46 + Math.sin(x / 97 + 1.3) * 6).toFixed(1)}`;
  return d;
};

export function Splash() {
  const [phase, setPhase] = useState<'in' | 'out' | 'gone'>('in');
  const [step, setStep] = useState(0);
  useEffect(() => {
    // El tiempo empieza a contar en el primer fotograma (cuando la ventana ya se ve).
    let out = 0;
    let gone = 0;
    let tick = 0;
    const raf = requestAnimationFrame(() => {
      tick = window.setInterval(() => setStep((s) => Math.min(STEPS.length - 1, s + 1)), 850);
      out = window.setTimeout(() => setPhase('out'), 3400);
      gone = window.setTimeout(() => setPhase('gone'), 4300);
    });
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(out);
      window.clearTimeout(gone);
      window.clearInterval(tick);
    };
  }, []);
  if (phase === 'gone') return null;
  // Tranquilo (solo respira y parpadea): con «contento» daba saltitos mientras la app cargaba y se veía errático.
  const state = (): MascotState => ({ mood: 'idle', lean: 0, level: 0 });
  return (
    <div className={`splash ${phase === 'out' ? 'out' : ''}`} aria-hidden>
      <div className="splash-orbs">
        <i className="o1" />
        <i className="o2" />
        <i className="o3" />
        <i className="o4" />
      </div>
      <svg className="splash-staff" viewBox="0 0 1600 700" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="splash-shine" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="#fff" stopOpacity="0" />
            <stop offset="0.5" stopColor="#fff" stopOpacity="0.55" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3, 4].map((k) => (
          <path key={k} d={staffPath(k)} className="splash-line" />
        ))}
        {[0, 1, 2, 3, 4].map((k) => (
          <path key={`s${k}`} d={staffPath(k)} className="splash-line-shine" style={{ animationDelay: `${k * 60}ms` }} />
        ))}
      </svg>
      <div className="splash-notes">
        {NOTES.map((n, i) => (
          <span key={i} style={{ left: `${8 + i * 12}%`, animationDelay: `${(i * 370) % 2200}ms`, fontSize: `${16 + ((i * 7) % 12)}px` }}>
            {n}
          </span>
        ))}
      </div>
      <div className="splash-center">
        <div className="splash-rings">
          <i />
          <i />
          <i />
        </div>
        <div className="splash-floor" />
        <div className="splash-dyli">
          <Mascot size={210} getState={state} beats={false} calm />
        </div>
      </div>
      <div className="splash-name">
        {'iMelody'.split('').map((c, i) => (
          <span key={i} style={{ animationDelay: `${520 + i * 55}ms` }}>
            {c}
          </span>
        ))}
      </div>
      <div className="splash-tag">Tu estudio de música</div>
      <div className="splash-eq">
        {Array.from({ length: 9 }, (_, i) => (
          <i key={i} style={{ animationDelay: `${(i * 137) % 900}ms`, animationDuration: `${780 + ((i * 211) % 420)}ms` }} />
        ))}
      </div>
      <div className="splash-step" key={step}>
        {STEPS[step]}
      </div>
    </div>
  );
}
