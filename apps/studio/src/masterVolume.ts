/**
 * Volumen general de la app (0–1): lo que suena en cualquier sitio (reproductor, pistas de los
 * vídeos, karaoke, tomas). Se recuerda entre sesiones; quien suena se suscribe.
 */
const KEY = 'imelody.volume';
const listeners = new Set<(v: number) => void>();

let value = (() => {
  try {
    const v = Number(localStorage.getItem(KEY));
    return localStorage.getItem(KEY) !== null && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.8;
  } catch {
    return 0.8;
  }
})();

export const getMasterVolume = () => value;

export function setMasterVolume(v: number): void {
  value = Math.max(0, Math.min(1, v));
  try {
    localStorage.setItem(KEY, String(value));
  } catch {
    /* sin almacenamiento */
  }
  for (const l of listeners) l(value);
}

/** Avisa de cada cambio (y una vez al suscribirse). Devuelve cómo darse de baja. */
export function onMasterVolume(cb: (v: number) => void): () => void {
  listeners.add(cb);
  cb(value);
  return () => listeners.delete(cb);
}

/** Ganancia que suena «natural» al oído: el control es lineal, el oído no. */
export const perceptualGain = (v: number) => v * v;
