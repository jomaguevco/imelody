/**
 * Dónde está Dyli: solo puede estar en un sitio a la vez (lo pidió el usuario). Despierto en la app o en el
 * escritorio; en el otro lado se ve un huevo. Al tocar el huevo, se rompe y Dyli sale ahí (y el otro lado se vuelve
 * huevo). La app y la ventana del escritorio comparten localStorage, así que el cambio llega a las dos al momento
 * (evento «storage» en la otra ventana y uno propio en esta).
 */
import { useEffect, useState } from 'react';

export type DyliHome = 'app' | 'desk';
const KEY = 'imelody.dyli.home';
const EVT = 'imelody-dyli-home';

export function getDyliHome(): DyliHome {
  try {
    return localStorage.getItem(KEY) === 'desk' ? 'desk' : 'app';
  } catch {
    return 'app';
  }
}

export function setDyliHome(home: DyliHome): void {
  try {
    if (localStorage.getItem(KEY) === home) return;
    localStorage.setItem(KEY, home);
  } catch {
    /* sin almacenamiento: solo esta ventana */
  }
  window.dispatchEvent(new CustomEvent(EVT, { detail: home }));
}

/** Dónde está Dyli ahora (se actualiza solo al cambiar en cualquiera de las dos ventanas). */
export function useDyliHome(): DyliHome {
  const [home, setHome] = useState<DyliHome>(getDyliHome);
  useEffect(() => {
    const sync = () => setHome(getDyliHome());
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) sync();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(EVT, sync);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(EVT, sync);
    };
  }, []);
  return home;
}
