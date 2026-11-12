/**
 * Renderizado de audio fuera de línea (offline) y exportación a WAV.
 *
 * Usa `Tone.Offline` para sintetizar la canción/melodía más rápido que en
 * tiempo real y sin necesidad de un gesto del usuario (OfflineAudioContext no
 * requiere desbloqueo). El búfer resultante se codifica a WAV PCM de 16 bits a
 * mano, sin dependencias (igual que el exportador MIDI).
 *
 * Nota: el MP3 necesitaría un codificador externo (p. ej. lamejs); aquí se
 * exporta WAV, que abre cualquier reproductor o editor de audio.
 */

import {
  type Song,
  type Melody,
  type Progression,
  toFrequency,
  voicing,
  arrangedSections,
  drumHits,
} from '@imelody/core';
import { buildInstrument, buildDrumKit, buildOutput, prepareInstrument, DEFAULT_INSTRUMENT } from './player.js';

type ToneModule = typeof import('tone');

export interface RenderOptions {
  /** Instrumento melódico/armónico (id de INSTRUMENTS). */
  instrumentId?: string;
  /** Cola de silencio al final, en segundos, para no cortar las resonancias. */
  tailSeconds?: number;
}

const BASE_OCTAVE = 4;
const TUNING = 440;
const freq = (p: Parameters<typeof toFrequency>[0]) => toFrequency(p, TUNING);

/** Duración de una sección en pulsos (lo más largo entre acordes y melodías). */
function sectionDurationBeats(section: Song['sections'][number]): number {
  const chordBeats = section.chords.reduce((s, c) => s + c.beats, 0);
  const melodyBeats = section.melodies.reduce((m, me) => Math.max(m, me.bars * me.beatsPerBar), 0);
  return Math.max(chordBeats, melodyBeats);
}

/** Programa toda la canción en el transport (offline) y lo arranca. */
function scheduleSong(Tone: ToneModule, song: Song, instrumentId: string): number {
  const synth = buildInstrument(Tone, instrumentId).connect(buildOutput(Tone));
  const { kit } = buildDrumKit(Tone);
  const transport = Tone.getTransport();
  const secPerBeat = 60 / song.tempo;
  let beatOffset = 0;

  for (const section of arrangedSections(song)) {
    let slotBeat = beatOffset;
    for (const slot of section.chords) {
      const freqs = voicing(slot.chord, BASE_OCTAVE).map(freq);
      const dur = slot.beats * secPerBeat * 0.95;
      transport.schedule((time) => synth.triggerAttackRelease(freqs, dur, time), slotBeat * secPerBeat);
      slotBeat += slot.beats;
    }
    for (const melody of section.melodies) {
      for (const n of melody.notes) {
        const dur = n.duration * secPerBeat * 0.95;
        transport.schedule((time) => synth.triggerAttackRelease(freq(n.pitch), dur, time), (beatOffset + n.start) * secPerBeat);
      }
    }
    const sectionDur = sectionDurationBeats(section);
    if (section.drums && sectionDur > 0) {
      for (const { voice, beat } of drumHits(section.drums, sectionDur)) {
        transport.schedule((time) => kit[voice]?.(time), (beatOffset + beat) * secPerBeat);
      }
    }
    beatOffset += sectionDur;
  }

  transport.start();
  return beatOffset * secPerBeat;
}

/** Programa una melodía (con acompañamiento opcional) en el transport offline. */
function scheduleMelody(
  Tone: ToneModule,
  melody: Melody,
  bpm: number,
  instrumentId: string,
  progression?: Progression,
): number {
  const synth = buildInstrument(Tone, instrumentId).connect(buildOutput(Tone));
  const transport = Tone.getTransport();
  const secPerBeat = 60 / bpm;
  let end = 0;

  for (const n of melody.notes) {
    const dur = n.duration * secPerBeat * 0.95;
    transport.schedule((time) => synth.triggerAttackRelease(freq(n.pitch), dur, time), n.start * secPerBeat);
    end = Math.max(end, (n.start + n.duration) * secPerBeat);
  }

  if (progression && progression.chords.length > 0) {
    const totalBeats = melody.bars * melody.beatsPerBar;
    const perChord = totalBeats / progression.chords.length;
    progression.chords.forEach((chord, i) => {
      const freqs = voicing(chord, BASE_OCTAVE).map(freq);
      const dur = perChord * secPerBeat * 0.95;
      transport.schedule((time) => synth.triggerAttackRelease(freqs, dur, time), i * perChord * secPerBeat);
    });
    end = Math.max(end, totalBeats * secPerBeat);
  }

  transport.start();
  return end;
}

/** Codifica un ToneAudioBuffer a WAV PCM de 16 bits (entrelazado). */
function encodeWav(buffer: import('tone').ToneAudioBuffer): Uint8Array {
  const data = buffer.toArray();
  const channels: Float32Array[] = Array.isArray(data) ? data : [data];
  const numCh = channels.length;
  const numFrames = channels[0]?.length ?? 0;
  const sampleRate = buffer.sampleRate;
  const bytesPerSample = 2;
  const blockAlign = numCh * bytesPerSample;
  const dataSize = numFrames * blockAlign;

  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numCh; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch]![i] ?? 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Uint8Array(out);
}

/** Renderiza una canción completa a WAV. */
export async function renderSongToWav(song: Song, opts: RenderOptions = {}): Promise<Uint8Array> {
  const instrumentId = opts.instrumentId ?? DEFAULT_INSTRUMENT;
  await prepareInstrument(instrumentId);
  const tail = opts.tailSeconds ?? 1.5;
  const secPerBeat = 60 / song.tempo;
  const totalBeats = arrangedSections(song).reduce((sum, s) => sum + sectionDurationBeats(s), 0);
  const duration = totalBeats * secPerBeat;
  const Tone = await import('tone');
  const buffer = await Tone.Offline(() => {
    scheduleSong(Tone, song, instrumentId);
  }, Math.max(0.1, duration) + tail);
  return encodeWav(buffer);
}

/** Renderiza una melodía (con acompañamiento opcional) a WAV. */
export async function renderMelodyToWav(
  melody: Melody,
  bpm = 120,
  opts: RenderOptions & { progression?: Progression } = {},
): Promise<Uint8Array> {
  const instrumentId = opts.instrumentId ?? DEFAULT_INSTRUMENT;
  await prepareInstrument(instrumentId);
  const tail = opts.tailSeconds ?? 1.5;
  const secPerBeat = 60 / bpm;
  const noteEnd = melody.notes.reduce((m, n) => Math.max(m, n.start + n.duration), 0);
  const progEnd = opts.progression ? melody.bars * melody.beatsPerBar : 0;
  const duration = Math.max(noteEnd, progEnd) * secPerBeat;
  const Tone = await import('tone');
  const buffer = await Tone.Offline(() => {
    scheduleMelody(Tone, melody, bpm, instrumentId, opts.progression);
  }, Math.max(0.1, duration) + tail);
  return encodeWav(buffer);
}

/** Crea un Blob WAV descargable. */
export function wavBlob(bytes: Uint8Array): Blob {
  return new Blob([bytes as unknown as BlobPart], { type: 'audio/wav' });
}

/** Dispara la descarga de un archivo WAV en el navegador. */
export function downloadWav(bytes: Uint8Array, filename = 'imelody.wav'): void {
  const url = URL.createObjectURL(wavBlob(bytes));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.wav') ? filename : `${filename}.wav`;
  a.click();
  URL.revokeObjectURL(url);
}
