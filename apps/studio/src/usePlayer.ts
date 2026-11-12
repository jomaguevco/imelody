import { Player } from '@imelody/audio';
import { onMasterVolume, perceptualGain } from './masterVolume';

// Una única instancia para toda la app: comparte el mismo contexto de audio y
// sintetizador entre todos los paneles.
let singleton: Player | null = null;

/** El instrumento elegido se recuerda entre sesiones. */
export const INSTRUMENT_STORAGE_KEY = 'imelody.instrument';
let unlockAttached = false;

/** Devuelve el reproductor compartido de la app. */
export function usePlayer(): Player {
  if (!singleton) {
    let saved: string | undefined;
    try {
      saved = localStorage.getItem(INSTRUMENT_STORAGE_KEY) ?? undefined;
    } catch {
      /* sin almacenamiento: el instrumento por defecto */
    }
    singleton = new Player({ volumeDb: -8, oscillator: saved });
    const p = singleton;
    onMasterVolume((v) => p.setMasterGain(perceptualGain(v)));
  }
  if (!unlockAttached && typeof document !== 'undefined') {
    singleton.attachAutoUnlock(document);
    unlockAttached = true;
  }
  return singleton;
}

/** Evento que piden parar a los reproductores propios de cada panel (pistas de un vídeo, tomas…). */
export const STOP_PLAYBACK_EVENT = 'imelody:stop-playback';

/**
 * Para todo lo que esté sonando: la reproducción del reproductor compartido y los
 * reproductores propios de los paneles. Se llama al volver atrás o cambiar de pestaña,
 * para que no siga sonando lo que ya no está en pantalla. El metrónomo no se toca:
 * es una herramienta que el usuario enciende y apaga a propósito.
 */
export function stopAllPlayback(): void {
  singleton?.stop();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(STOP_PLAYBACK_EVENT));
}
