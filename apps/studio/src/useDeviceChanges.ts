/**
 * Un número que sube cada vez que se conecta o desconecta un aparato de audio (la UMC22, unos auriculares…).
 * Ponlo en las dependencias de un efecto que abre el micro y se volverá a abrir con lo que haya ahora.
 * Windows avisa varias veces seguidas al enchufar: se espera a que se calme (0,6 s).
 */
import { useEffect, useState } from 'react';
import { onAudioDevicesChanged } from '@imelody/audio';

export function useDeviceChanges(): number {
  const [gen, setGen] = useState(0);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = onAudioDevicesChanged(() => {
      clearTimeout(t);
      t = setTimeout(() => setGen((g) => g + 1), 600);
    });
    return () => {
      clearTimeout(t);
      off();
    };
  }, []);
  return gen;
}
