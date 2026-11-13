/**
 * Entrada de audio para practicar fuera de "Escuchar instrumento" (partituras, vídeos): usa la
 * misma interfaz y el mismo canal que elegiste allí.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { type FrameAnalysis, type ListenInstrument, analyzeFrame, recommendedFrameSize } from '@imelody/core';
import { type InputChannel, type LiveFrame, LiveInput, LiveInputError, pickWorkingAudioInput, resolveAudioInput } from '@imelody/audio';
import { trackPractice } from './mascot/desk/practice';

const DEVICE_KEY = 'imelody.listen.device';
const CHANNEL_KEY = 'imelody.listen.channel';

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

const ERRORS: Record<string, string> = {
  denied: 'No hay permiso para usar la entrada de audio.',
  'not-found': 'No se encontró la interfaz de audio. Revisa que esté conectada.',
  busy: 'Otro programa (FL Studio con ASIO4ALL) tiene ocupada la interfaz.',
  unsupported: 'Este navegador no permite capturar audio.',
};

export function useInstrumentInput(
  instrument: ListenInstrument,
  onAnalysis: (analysis: FrameAnalysis, frame: LiveFrame) => void,
  /** Claves propias para recordar la entrada (el piano no tiene por qué usar la de la guitarra). */
  keys: { device: string; channel: string } = { device: DEVICE_KEY, channel: CHANNEL_KEY },
) {
  const inputRef = useRef<LiveInput | null>(null);
  const handlerRef = useRef(onAnalysis);
  const instrumentRef = useRef(instrument);
  handlerRef.current = onAnalysis;
  instrumentRef.current = instrument;
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [peakDb, setPeakDb] = useState(-120);

  const stop = useCallback(() => {
    inputRef.current?.stop();
    inputRef.current = null;
    setListening(false);
  }, []);

  const start = useCallback(async () => {
    setError(null);
    inputRef.current?.stop();
    const input = new LiveInput();
    inputRef.current = input;
    try {
      const label = storageGet(keys.device);
      // La elegida o, sin ella, el mejor micro de verdad (no uno virtual y mudo como Iriun).
      const picked = await pickWorkingAudioInput(label);
      const device = picked.id ? { id: picked.id } : undefined;
      const savedChannel = storageGet(keys.channel);
      const channel: InputChannel = savedChannel === '0' ? 0 : savedChannel === '1' ? 1 : 'auto';
      let lastPaint = 0;
      await input.start({
        deviceId: device?.id,
        channel,
        frameSize: recommendedFrameSize,
        onInterrupted: () => {
          // ¿Desenchufada o acaparada por otro programa?
          void resolveAudioInput(label).then((now) => setError(now.missing || !device ? 'Se desconectó la entrada de audio. Conéctala y vuelve a empezar.' : ERRORS.busy!));
          stop();
        },
        onFrame: (frame) => {
          const analysis = analyzeFrame(frame.samples, frame.sampleRate, { instrument: instrumentRef.current });
          handlerRef.current(analysis, frame);
          if (frame.timeMs - lastPaint > 120) {
            lastPaint = frame.timeMs;
            setPeakDb(frame.peakDb);
          }
        },
      });
      setListening(true);
    } catch (e) {
      inputRef.current = null;
      const kind = e instanceof LiveInputError ? e.kind : 'unknown';
      setError(ERRORS[kind] ?? 'No se pudo abrir la entrada de audio.');
      setListening(false);
    }
  }, [stop, keys.device, keys.channel]);

  // Tocar con la entrada abierta cuenta como práctica (racha de Dyli).
  const listeningRef = useRef(false);
  listeningRef.current = listening;
  useEffect(() => trackPractice(() => listeningRef.current && !document.hidden), []);
  useEffect(() => () => inputRef.current?.stop(), []);
  return { listening, error, peakDb, start, stop };
}
