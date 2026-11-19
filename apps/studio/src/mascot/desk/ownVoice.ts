/**
 * ¿Es TU voz o la de un vídeo que suena en el PC? Dyli oía igual a quien le hablaba que a un YouTube de fondo y
 * le respondía, o se cortaba a sí mismo. La lógica (la misma que separa tu voz de la canción en el karaoke):
 *
 *  - Se escucha también lo que suena en el PC («loopback»: todo lo que sale por los altavoces, incluida la voz de
 *    Dyli). Lo del PC llega al micro más bajo y SIEMPRE en la misma proporción (el acoplamiento altavoz → micro).
 *  - Se aprende ese acoplamiento (micro − PC, en dB) en los momentos en que el PC suena: lo normal (percentil 25)
 *    es «solo PC». Con auriculares sale muy bajo; con los altavoces del portátil, alto.
 *  - Un instante es «tu voz» si el micro está claramente por encima (10 dB) de lo que explicaría el PC. Si el PC
 *    está callado, cualquier voz es tuya.
 *
 * El aprendizaje es compartido (un solo objeto para el oído de su nombre, la conversación y las interrupciones):
 * el oído de su nombre escucha siempre, así que cuando le hablas ya sabe cuánto se cuela el PC.
 */

/** Lo que suena en el PC ahora (dBFS), o -120 si no hay captura. */
export interface PcReference {
  db(): number;
}

let shared: { ref: PcReference; stream: MediaStream; ctx: AudioContext; src: MediaStreamAudioSourceNode } | null = null;

/** El nodo con lo que suena en el PC (para quien quiera analizarlo: la gota de Dyli que baila con la música). */
export const pcTap = (): { ctx: AudioContext; src: MediaStreamAudioSourceNode } | null => (shared ? { ctx: shared.ctx, src: shared.src } : null);
let opening: Promise<PcReference | null> | null = null;

/** Abre (una sola vez) la captura de lo que suena en el PC. En la app de escritorio no pregunta nada. */
export function pcReference(): Promise<PcReference | null> {
  if (shared) return Promise.resolve(shared.ref);
  opening ??= (async () => {
    try {
      const s = await captureSystemAudio();
      for (const t of s.getVideoTracks()) t.stop();
      const tracks = s.getAudioTracks();
      if (!tracks.length) return null;
      const stream = new MediaStream(tracks);
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 2048;
      const src = ctx.createMediaStreamSource(stream);
      src.connect(an);
      void ctx.resume();
      const buf = new Float32Array(2048);
      let at = 0;
      let last = -120;
      const ref: PcReference = {
        db() {
          // Como mucho una medida cada 20 ms (la piden varios a la vez).
          const now = performance.now();
          if (now - at < 20) return last;
          at = now;
          an.getFloatTimeDomainData(buf);
          let s2 = 0;
          for (let i = 0; i < buf.length; i++) s2 += buf[i]! * buf[i]!;
          last = 10 * Math.log10(s2 / buf.length + 1e-12);
          return last;
        },
      };
      shared = { ref, stream, ctx, src };
      for (const t of tracks) t.addEventListener('ended', () => (shared = null));
      return ref;
    } catch {
      return null;
    } finally {
      opening = null;
    }
  })();
  return opening;
}

// La lógica (nivel, ritmo micro↔PC, frases de corte y alucinaciones de Whisper) vive en el núcleo, con sus pruebas.
export { OwnVoiceTrack, isHallucination, isStopPhrase, ownVoice, rmsDb } from '@imelody/core';
import { ownVoice } from '@imelody/core';
import { captureSystemAudio } from '../../pcAudio';
// Para medir desde fuera (CDP): las últimas decisiones.
(window as unknown as { __ownVoice?: typeof ownVoice }).__ownVoice = ownVoice;
