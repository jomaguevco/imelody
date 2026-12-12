/// <reference lib="webworker" />
/**
 * Notas de la canción entera con Basic Pitch (Spotify, Apache-2.0, ~0,9 MB) en el propio dispositivo.
 * Es lo que afina los acordes cuando no hay pistas separadas (Android): en el banco de 43 canciones del PC,
 * la coincidencia con el análisis completo pasa del 51 % al 71 % y el tono acertado de 23 a 35.
 * Recibe la mezcla mono a 22 050 Hz; devuelve [inicio_s, fin_s, midi, intensidad] ordenadas por inicio.
 */
import * as tf from '@tensorflow/tfjs';
import { setWasmPaths } from '@tensorflow/tfjs-backend-wasm';
import { BasicPitch, noteFramesToTime, outputToNotesPoly } from '@spotify/basic-pitch';

export interface BasicPitchRequest {
  audio: Float32Array;
  modelUrl: string;
  /** Carpeta con los .wasm de TensorFlow.js (models/tfjs-wasm/). */
  wasmUrl: string;
  /** Motores a probar en orden (por defecto wasm → webgl → cpu). */
  backends?: string[];
}
export type BasicPitchReply = { progress: number } | { notes: [number, number, number, number][]; backend: string } | { error: string };

/** El kernel Fill del motor WebAssembly (3.21) no deduce el tipo si no se lo dan (el de procesador sí) y Basic Pitch
 *  llama a fill sin tipo: «Unknown dtype undefined». Se envuelve para deducirlo igual que el de procesador. */
let fillPatched = false;
function patchWasmFill() {
  if (fillPatched) return;
  const k = tf.getKernel('Fill', 'wasm');
  if (!k) return;
  fillPatched = true;
  const orig = k.kernelFunc;
  tf.unregisterKernel('Fill', 'wasm');
  tf.registerKernel({
    ...k,
    kernelFunc: (args) => {
      const attrs = args.attrs ?? {};
      if (!attrs.dtype) args = { ...args, attrs: { ...attrs, dtype: typeof attrs.value === 'string' ? 'string' : 'float32' } };
      return orig(args);
    },
  });
}

self.onmessage = async (event: MessageEvent<BasicPitchRequest>) => {
  const { audio, modelUrl, wasmUrl, backends = ['wasm', 'webgl', 'cpu'] } = event.data;
  try {
    // WebAssembly primero: en la tablet de prueba WebGL dentro de un hilo aparte no acababa ni 10 s de audio en 90 s.
    setWasmPaths(wasmUrl);
    patchWasmFill();
    let chosen = '';
    for (const b of backends) {
      try {
        if (await tf.setBackend(b)) {
          await tf.ready();
          chosen = b;
          break;
        }
      } catch {
        /* el siguiente */
      }
    }
    if (!chosen) throw new Error('TensorFlow.js no pudo arrancar en este dispositivo');
    // El modelo se carga antes de los tramos: si se cargara dentro del primero, sus pesos se liberarían con él.
    const model = await tf.loadGraphModel(modelUrl);
    const bp = new BasicPitch(Promise.resolve(model));
    const frames: number[][] = [];
    const onsets: number[][] = [];
    // Por tramos de ~30 s (múltiplo de 256 muestras = un cuadro, así encajan exactos): Basic Pitch no libera los
    // tensores de cada ventana y con la canción entera de una vez la memoria crece con su duración.
    const CHUNK = 2584 * 256;
    for (let start = 0; start < audio.length; start += CHUNK) {
      const part = audio.subarray(start, Math.min(audio.length, start + CHUNK));
      if (part.length < 256) break;
      tf.engine().startScope();
      try {
        await bp.evaluateModel(
          part,
          (f, o) => {
            for (const x of f) frames.push(x);
            for (const x of o) onsets.push(x);
          },
          (p) => self.postMessage({ progress: (start + p * part.length) / audio.length } satisfies BasicPitchReply),
        );
      } finally {
        tf.engine().endScope();
      }
    }
    // Los mismos umbrales que la app de ejemplo de Spotify (inicio 0,5, nota 0,3, mínimo 11 cuadros ≈ 128 ms).
    const notes = noteFramesToTime(outputToNotesPoly(frames, onsets, 0.5, 0.3, 11))
      .map((n) => [n.startTimeSeconds, n.startTimeSeconds + n.durationSeconds, n.pitchMidi, n.amplitude] as [number, number, number, number])
      .sort((a, b) => a[0] - b[0]);
    self.postMessage({ notes, backend: tf.getBackend() } satisfies BasicPitchReply);
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? `${e.message} ${(e.stack ?? '').split('\n').slice(0, 14).join(' | ')}` : String(e) } satisfies BasicPitchReply);
  }
};
