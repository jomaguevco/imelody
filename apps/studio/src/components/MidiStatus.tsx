import { useMidiKeyboard } from '../useMidiKeyboard';
import '../midi.css';

/**
 * Indicador compacto del teclado MIDI: punto de estado + nombre del aparato.
 * Si no está conectado, un clic lo conecta. Se puede colocar en cualquier barra.
 */
export function MidiStatus({ compact = false }: { compact?: boolean }) {
  const kb = useMidiKeyboard();
  const busy = kb.ports.some((p) => p.busy);
  const hasDevice = kb.status === 'connected' && kb.ports.length > 0;

  let tone: 'on' | 'warn' | 'off' = 'off';
  let text = 'Conectar teclado MIDI';
  let title = 'Conecta un teclado o controlador MIDI (por ejemplo, Arturia MiniLab 3).';
  if (kb.status === 'unsupported') {
    text = 'MIDI no disponible';
    title = 'Este navegador no soporta Web MIDI. Usa la app de escritorio, Chrome o Edge.';
  } else if (kb.status === 'connecting') {
    text = 'Conectando MIDI…';
  } else if (kb.status === 'denied') {
    tone = 'warn';
    text = 'MIDI sin permiso';
    title = 'No se concedió acceso MIDI. Pulsa para volver a intentarlo.';
  } else if (kb.status === 'connected') {
    if (!hasDevice) {
      tone = 'warn';
      text = 'Sin teclado MIDI';
      title = 'No se detecta ningún aparato. Conéctalo por USB: aparecerá aquí solo.';
    } else if (busy) {
      tone = 'warn';
      text = `${kb.deviceLabel} en uso por otro programa`;
      title = 'Otro programa (por ejemplo, FL Studio) tiene abierto el puerto MIDI. Ciérralo o desactiva el puerto allí.';
    } else {
      tone = 'on';
      text = `${kb.deviceLabel} conectado`;
      title = kb.ports.map((p) => p.name + (p.main ? ' (principal)' : '')).join(' · ');
    }
  }

  const clickable = kb.status === 'idle' || kb.status === 'denied';
  return (
    <button
      type="button"
      className={`midi-status ${tone} ${compact ? 'compact' : ''}`}
      onClick={clickable ? () => void kb.connect() : undefined}
      disabled={!clickable}
      title={title}
      aria-live="polite"
    >
      <span className="midi-dot" aria-hidden="true" />
      <span className="midi-status-text">{text}</span>
      {hasDevice && kb.sustain && <span className="midi-tag">Pedal</span>}
    </button>
  );
}

/** Leyenda de los pads del controlador: qué hace cada uno en este panel. */
export function PadLegend({ items, active = -1 }: { items: (string | null)[]; active?: number }) {
  return (
    <div className="midi-pads" aria-label="Pads del controlador">
      {items.map((label, i) => (
        <div key={i} className={`midi-pad ${label ? '' : 'unused'} ${active === i ? 'hit' : ''}`}>
          <span className="midi-pad-n">Pad {i + 1}</span>
          <span className="midi-pad-label">{label ?? '—'}</span>
        </div>
      ))}
    </div>
  );
}
