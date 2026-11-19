/**
 * Paquetes de sonido de Dyli (18-nov, pedido: «ponle sonidos… diferentes paquetes según el estilo de la app»).
 * Independientes del color del orbe: cada paquete toca los MISMOS motivos (contento, afinado, hecho, «¿sí?», nota
 * alta/baja, pensando, dormirse, «te escucho») con otro timbre. Se elige en el panel de Dyli y se recuerda; la app y
 * la ventana flotante comparten la elección.
 */
export type SoundPackId = 'ia' | 'pearl' | 'piano' | 'strings' | 'kalimba' | 'synth' | 'minimal';

export const SOUND_PACKS: { id: SoundPackId; label: string; hint: string }[] = [
  { id: 'ia', label: 'IA', hint: 'Cristal sintético que se afina al tono de la música que suena' },
  { id: 'pearl', label: 'Perla', hint: 'Campanas de cristal, suaves (el estilo de la app)' },
  { id: 'piano', label: 'Piano', hint: 'El piano de cola de la app, cálido' },
  { id: 'strings', label: 'Cuerdas', hint: 'Violín en pizzicato y chelo, clásico' },
  { id: 'kalimba', label: 'Kalimba', hint: 'Lengüetas metálicas, juguetón' },
  { id: 'synth', label: 'Sintetizador', hint: 'Analógico suave, futurista' },
  { id: 'minimal', label: 'Mínimo', hint: 'Toques cortos y discretos, casi nada' },
];

const KEY = 'imelody.dyli.sounds';
const EVT = 'imelody-dyli-sounds';
let current: SoundPackId | null = null;

export function getSoundPack(): SoundPackId {
  if (current) return current;
  try {
    let v = localStorage.getItem(KEY);
    // 18-nov: el sonido nuevo («IA») pasa a ser el de siempre; quien tenía el de antes por defecto (perla) lo estrena.
    if (localStorage.getItem('imelody.dyli.sounds.v2') !== '1') {
      localStorage.setItem('imelody.dyli.sounds.v2', '1');
      if (!v || v === 'pearl') { v = 'ia'; localStorage.setItem(KEY, v); }
    }
    current = v && SOUND_PACKS.some((p) => p.id === v) ? (v as SoundPackId) : 'ia';
  } catch {
    current = 'ia';
  }
  return current;
}

export function setSoundPack(p: SoundPackId): void {
  current = p;
  try {
    localStorage.setItem(KEY, p);
  } catch {
    /* solo esta sesión */
  }
  window.dispatchEvent(new CustomEvent(EVT));
}

export function onSoundPack(fn: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      current = null;
      fn();
    }
  };
  window.addEventListener(EVT, fn);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVT, fn);
    window.removeEventListener('storage', onStorage);
  };
}
