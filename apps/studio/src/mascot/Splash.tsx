/**
 * Pantalla de carga: Dyli grande en el centro, sobre el fondo de la app (piedra oscura con los orbes y el grano),
 * con el nombre y una línea de carga fina. Se desvanece sola cuando la app ya está lista (mínimo ~1,3 s, para
 * que dé tiempo a verlo saludar) y luego se quita del todo (no gasta nada después).
 */
import { useEffect, useState } from 'react';
import { Mascot } from './Mascot';
import type { MascotState } from './store';

export function Splash() {
  const [phase, setPhase] = useState<'in' | 'out' | 'gone'>('in');
  useEffect(() => {
    // El tiempo empieza a contar en el primer fotograma (cuando la ventana ya se ve): antes contaba desde que
    // arrancaba el código, mientras la ventana aún no aparecía, y la pantalla de carga casi no se llegaba a ver.
    let out = 0;
    let gone = 0;
    const raf = requestAnimationFrame(() => {
      out = window.setTimeout(() => setPhase('out'), 3200);
      gone = window.setTimeout(() => setPhase('gone'), 4000);
    });
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(out);
      window.clearTimeout(gone);
    };
  }, []);
  if (phase === 'gone') return null;
  // Tranquilo (solo respira y parpadea): con «contento» daba saltitos mientras la app cargaba y se veía errático.
  const state = (): MascotState => ({ mood: 'idle', lean: 0, level: 0 });
  return (
    <div className={`splash ${phase === 'out' ? 'out' : ''}`} aria-hidden>
      <div className="splash-dyli">
        <Mascot size={240} getState={state} beats={false} calm />
      </div>
      <div className="splash-name">iMelody</div>
      <div className="splash-bar"><i /></div>
    </div>
  );
}
