/**
 * «Se está cantando en el karaoke»: una señal entre ventanas (la principal y la de Dyli en el escritorio comparten
 * localStorage). El karaoke escribe la hora cada pocos segundos mientras cantas; si la app se cierra de golpe, la
 * señal caduca sola a los 12 s y Dyli no se queda sordo ni congelado.
 */
import { useEffect, useState } from 'react';

export const KARAOKE_ACTIVE_KEY = 'imelody.karaoke.active';
const EVT = 'imelody-karaoke-active';

/** El karaoke avisa en esta misma ventana (el evento «storage» solo llega a las otras). */
export function karaokeSignalChanged(): void {
  window.dispatchEvent(new Event(EVT));
}

export function karaokeSinging(): boolean {
  try {
    return Date.now() - Number(localStorage.getItem(KARAOKE_ACTIVE_KEY) ?? 0) < 12000;
  } catch {
    return false;
  }
}

/** ¿Se está cantando? Se actualiza al empezar/terminar en cualquier ventana (y caduca sola si la app se cierra). */
export function useKaraokeSinging(): boolean {
  const [on, setOn] = useState(karaokeSinging);
  useEffect(() => {
    const sync = () => setOn(karaokeSinging());
    const onStorage = (e: StorageEvent) => {
      if (e.key === KARAOKE_ACTIVE_KEY) sync();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(EVT, sync);
    const id = window.setInterval(sync, 3000);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(EVT, sync);
      window.clearInterval(id);
    };
  }, []);
  return on;
}
