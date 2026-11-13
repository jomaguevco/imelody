/**
 * Medidores en vivo de las dos entradas de la interfaz (p. ej. la UMC22): para ver en cuál entra tu voz antes de
 * cantar. Abre la entrada elegida en estéreo y sin procesado (como la usa el karaoke) y mide el pico de cada canal.
 * Solo mientras `on` (fuera de la canción: cantando, el micro lo usa el karaoke).
 */
import { useEffect, useState } from 'react';
import { pickWorkingAudioInput } from '@imelody/audio';
import { useDeviceChanges } from './useDeviceChanges';

export function useInputMeters(on: boolean, deviceLabel: string) {
  const [levels, setLevels] = useState<[number, number]>([0, 0]);
  const [stereo, setStereo] = useState(true);
  /** El micro que se está midiendo (sin la interfaz, el que se eligió solo). */
  const [label, setLabel] = useState<string | null>(null);
  // Al enchufar o desenchufar la interfaz, los medidores se vuelven a abrir con lo que haya.
  const deviceGen = useDeviceChanges();
  useEffect(() => {
    if (!on) {
      setLevels([0, 0]);
      return undefined;
    }
    let stopped = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    void (async () => {
      try {
        const dev = await pickWorkingAudioInput(deviceLabel);
        if (!stopped) setLabel(dev.label ?? null);
        if (stopped) return;
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: dev.id ? { exact: dev.id } : undefined,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            channelCount: { ideal: 2 },
          },
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const channels = Math.min(2, Math.max(1, stream.getAudioTracks()[0]?.getSettings().channelCount ?? 1));
        setStereo(channels > 1);
        ctx = new AudioContext();
        const src = ctx.createMediaStreamSource(stream);
        const split = ctx.createChannelSplitter(2);
        src.connect(split);
        const an = [ctx.createAnalyser(), ctx.createAnalyser()];
        an.forEach((a, i) => {
          a.fftSize = 1024;
          split.connect(a, channels > 1 ? i : 0);
        });
        const buf = new Float32Array(1024);
        const held: [number, number] = [0, 0];
        let last = 0;
        const tick = (now: number) => {
          raf = requestAnimationFrame(tick);
          an.forEach((a, i) => {
            a.getFloatTimeDomainData(buf);
            let pk = 0;
            for (let k = 0; k < buf.length; k++) pk = Math.max(pk, Math.abs(buf[k]!));
            // En dB, de −60 a 0, con caída suave (como un vúmetro).
            const v = Math.max(0, Math.min(1, (20 * Math.log10(pk + 1e-9) + 60) / 60));
            held[i] = Math.max(v, held[i]! - 0.012);
          });
          if (now - last > 33) {
            last = now;
            setLevels([held[0], held[1]]);
          }
        };
        raf = requestAnimationFrame(tick);
      } catch {
        setLevels([0, 0]);
      }
    })();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => {});
    };
  }, [on, deviceLabel, deviceGen]);
  return { levels, stereo, label };
}
