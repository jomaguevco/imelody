/**
 * Metrónomo y acordes de fondo de una toma. Se programan en el mismo AudioContext que
 * captura la guitarra: al compartir reloj, lo tocado se puede colocar con precisión.
 */

import { type SampleBuffers, nearestSample } from './samples.js';

export interface TakeSoundEvent {
  midis: number[];
  /** Inicio y duración en pulsos desde el comienzo de la toma (tras la cuenta). */
  beat: number;
  length: number;
}

export interface TakeScheduleOptions {
  bpm: number;
  beatsPerBar: number;
  countInBars: number;
  /** Compases de la toma, sin contar la cuenta previa. */
  bars: number;
  click: boolean;
  events?: TakeSoundEvent[];
  /** Margen antes del primer sonido, en segundos. */
  leadSeconds?: number;
  /** Grabaciones con las que tocar los acordes y notas; sin ellas suena un sintetizador. */
  samples?: SampleBuffers | null;
  /** Volumen general (ganancia 0–1). */
  volume?: number;
}

export interface TakeSchedule {
  /** Instante del pulso 0 de la toma, en segundos del reloj del contexto. */
  startTime: number;
  endTime: number;
  secondsPerBeat: number;
  countInBeats: number;
  stop(): void;
}

const midiToHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export function scheduleTake(context: AudioContext, options: TakeScheduleOptions): TakeSchedule {
  const { bpm, beatsPerBar, countInBars, bars, click, events = [] } = options;
  const spb = 60 / bpm;
  const countInBeats = countInBars * beatsPerBar;
  const firstClick = context.currentTime + (options.leadSeconds ?? 0.15);
  const startTime = firstClick + countInBeats * spb;
  const totalBeats = bars * beatsPerBar;
  const endTime = startTime + totalBeats * spb;

  const master = context.createGain();
  master.gain.value = options.volume ?? 1;
  master.connect(context.destination);
  const sources: AudioScheduledSourceNode[] = [];

  const tone = (type: OscillatorType, hz: number, at: number, seconds: number, level: number) => {
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = type;
    osc.frequency.value = hz;
    const attack = Math.min(0.012, seconds / 4);
    const release = Math.min(0.08, seconds / 3);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(level, at + attack);
    gain.gain.setValueAtTime(level, at + Math.max(attack, seconds - release));
    gain.gain.linearRampToValueAtTime(0, at + seconds);
    osc.connect(gain);
    gain.connect(master);
    osc.start(at);
    osc.stop(at + seconds + 0.01);
    sources.push(osc);
  };

  /** Nota grabada, reafinada desde la muestra más cercana, con un final suave. */
  const sampled = (buffers: SampleBuffers, midi: number, at: number, seconds: number, level: number) => {
    const { buffer, playbackRate } = nearestSample(buffers, midi);
    const src = context.createBufferSource();
    const gain = context.createGain();
    src.buffer = buffer;
    src.playbackRate.value = playbackRate;
    const release = Math.min(0.25, seconds / 3);
    gain.gain.setValueAtTime(level, at);
    gain.gain.setValueAtTime(level, at + seconds - release);
    gain.gain.linearRampToValueAtTime(0, at + seconds);
    src.connect(gain);
    gain.connect(master);
    src.start(at);
    src.stop(at + seconds + 0.01);
    sources.push(src);
  };

  if (click) {
    for (let beat = -countInBeats; beat < totalBeats; beat++) {
      const downbeat = ((beat % beatsPerBar) + beatsPerBar) % beatsPerBar === 0;
      tone('square', downbeat ? 1760 : 1175, startTime + beat * spb, 0.035, downbeat ? 0.2 : 0.12);
    }
  } else {
    // Sin metrónomo, la cuenta previa sigue siendo necesaria para entrar a tiempo.
    for (let beat = -countInBeats; beat < 0; beat++) tone('square', 1175, startTime + beat * spb, 0.035, 0.12);
  }

  for (const event of events) {
    const at = startTime + event.beat * spb;
    const seconds = Math.max(0.05, event.length * spb * 0.97);
    const level = 0.16 / Math.sqrt(Math.max(1, event.midis.length));
    for (const midi of event.midis) {
      if (options.samples) sampled(options.samples, midi, at, seconds, level * 3);
      else tone('triangle', midiToHz(midi), at, seconds, level);
    }
  }

  return {
    startTime,
    endTime,
    secondsPerBeat: spb,
    countInBeats,
    stop() {
      for (const s of sources) {
        try {
          s.stop();
        } catch {
          /* ya había terminado */
        }
      }
      master.disconnect();
    },
  };
}
