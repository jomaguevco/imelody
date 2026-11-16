/**
 * Un sitio donde puede estar Dyli (la tarjeta de la app o el escritorio). Si Dyli está aquí, se ve él (`children`);
 * si está en el otro lado, un huevo. Al tocar el huevo, Dyli se muda aquí: el huevo se agrieta y se rompe, y Dyli
 * sale con cara de asombro. Si Dyli se va al otro lado, aquí aparece el huevo con un rebote.
 */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Egg, type EggMode } from './Egg';
import { useKaraokeSinging } from './karaokeSignal';
import { mascot } from './store';

/**
 * `eggScale` (escritorio): mientras es huevo se ve más pequeño (abajo, centrado), discreto (semitransparente hasta que
 * pasas el ratón) y tranquilo; al romperse vuelve a su tamaño para que Dyli salga en su sitio.
 */
export function DyliSlot({ awake: here, size, onEggClick, eggTitle, children, eggScale = 1 }: { awake: boolean; size: number; onEggClick: () => void; eggTitle: string; children: ReactNode; eggScale?: number }) {
  const [hover, setHover] = useState(false);
  // Mientras cantas en el karaoke, Dyli se mete en su huevo (quieto, sin gastar gráfica) y sale al terminar; dentro
  // del karaoke aparece en estampas (lo eligió el usuario: a 4 fps se veía a tirones).
  const singing = useKaraokeSinging();
  const awake = here && !singing;
  const [phase, setPhase] = useState<'dyli' | 'egg' | 'hatching' | 'handover'>(awake ? 'dyli' : 'egg');
  const [eggMode, setEggMode] = useState<EggMode>('idle');
  const prev = useRef(awake);
  useEffect(() => {
    if (awake === prev.current) return;
    prev.current = awake;
    if (awake) {
      // Viene aquí: el huevo se rompe y, al terminar, sale Dyli.
      setPhase('hatching');
      setEggMode('crack');
    } else {
      // Se fue al otro lado: aquí aparece el huevo.
      setPhase('egg');
      setEggMode('appear');
    }
  }, [awake]);
  // Relevo sin costuras: al acabar de romperse, Dyli aparece DEBAJO del huevo (que en su último fotograma ya es Dyli)
  // y el huevo se quita un momento después, cuando Dyli ya se ha pintado. Antes se cambiaba un lienzo por otro de golpe
  // y podía verse un recuadro en blanco.
  useEffect(() => {
    if (phase !== 'handover') return undefined;
    const id = window.setTimeout(() => setPhase('dyli'), 120);
    return () => window.clearTimeout(id);
  }, [phase]);
  const showDyli = phase === 'dyli' || phase === 'handover';
  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      {/* Durante el relevo Dyli ya se está pintando, pero invisible: el huevo lo tapa por completo. */}
      {showDyli ? <div style={{ opacity: phase === 'handover' ? 0 : 1 }}>{children}</div> : null}
      {phase !== 'dyli' ? (
        <div
          onPointerEnter={() => setHover(true)}
          onPointerLeave={() => setHover(false)}
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: phase === 'handover' ? 'none' : undefined,
            transformOrigin: '50% 92%',
            transform: phase === 'egg' && eggScale !== 1 ? `scale(${eggScale})` : undefined,
            opacity: phase === 'egg' && eggScale !== 1 && !hover ? 0.55 : 1,
            transition: 'transform 0.35s ease, opacity 0.3s ease',
          }}
        >
          <Egg
            size={size}
            mode={eggMode}
            still={singing}
            calm={eggScale !== 1}
            title={phase === 'egg' ? (singing ? 'Dyli te mira desde su huevo mientras cantas' : eggTitle) : undefined}
            onClick={phase === 'egg' && !singing ? onEggClick : undefined}
            onHatched={() => {
              setPhase('handover');
              mascot.react('excited');
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
