/**
 * «Graba esa idea»: graba lo que tocas o cantas por tu interfaz (la misma entrada y canal que la app) y, a la
 * vez, reconoce sus notas y acordes. Al parar tienes el audio (WAV), la melodía y los acordes con su tiempo,
 * listos para guardarlos en iMelody o abrirlos en FL Studio como MIDI.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { analyzeFrame, candidateToChord, chordSymbol, recommendedFrameSize, soloNote, toMidi, voicing, type ListenInstrument } from '@imelody/core';
import { encodePcm16Wav } from '@imelody/audio';
import { logPractice } from './practice';

export interface IdeaNote {
  midi: number;
  startMs: number;
  endMs: number;
}
export interface IdeaChord {
  symbol: string;
  midis: number[];
  startMs: number;
  endMs: number;
}
export interface Idea {
  durationMs: number;
  notes: IdeaNote[];
  chords: IdeaChord[];
  wav: Uint8Array;
}

const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

export function useIdeaRecorder(instrument: ListenInstrument) {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [live, setLive] = useState<{ note: number | null; chord: string | null; peakDb: number }>({ note: null, chord: null, peakDb: -120 });
  const [idea, setIdea] = useState<Idea | null>(null);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<{ ctx: AudioContext; stream: MediaStream; finish: () => Idea } | null>(null);
  const instRef = useRef(instrument);
  instRef.current = instrument;

  const stopStream = () => {
    const s = session.current;
    session.current = null;
    if (s) {
      for (const t of s.stream.getTracks()) t.stop();
      void s.ctx.close().catch(() => {});
    }
  };

  const start = useCallback(async () => {
    stopStream();
    setError(null);
    setIdea(null);
    try {
      const label = read('imelody.listen.device');
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
      const device = devices.find((d) => d.label === label);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: device ? { exact: device.deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
      });
      const ctx = new AudioContext();
      const sr = ctx.sampleRate;
      const src = ctx.createMediaStreamSource(stream);
      const channels = Math.min(2, src.channelCount || 1);
      const proc = ctx.createScriptProcessor(2048, channels, 1);
      src.connect(proc);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      proc.connect(silent).connect(ctx.destination);
      // Canal elegido en «Escuchar instrumento» (0, 1 o automático = el que más suena).
      const saved = read('imelody.listen.channel');
      const fixed = saved === '0' ? 0 : saved === '1' ? 1 : null;
      const energy = [0, 0];
      const chunks: Float32Array[] = [];
      const size = recommendedFrameSize(sr);
      const ring = new Float32Array(size);
      const frame = new Float32Array(size);
      let w = 0;
      let since = 0;
      const hop = Math.round(sr * 0.04);
      let samples = 0;
      const notes: IdeaNote[] = [];
      const chords: IdeaChord[] = [];
      let cand: { midi: number; since: number } | null = null;
      let chordCand: { symbol: string; midis: number[]; since: number } | null = null;
      let lastPaint = 0;
      let peak = -120;
      proc.onaudioprocess = (e) => {
        const ins = Array.from({ length: channels }, (_, c) => e.inputBuffer.getChannelData(c));
        for (let c = 0; c < channels; c++) {
          let s = 0;
          for (let i = 0; i < ins[c]!.length; i += 8) s += ins[c]![i]! * ins[c]![i]!;
          energy[c] = energy[c]! * 0.95 + s * 0.05;
        }
        const ch = fixed !== null && fixed < channels ? fixed : channels > 1 && energy[1]! > energy[0]! * 1.5 ? 1 : 0;
        const data = new Float32Array(ins[ch]!);
        chunks.push(data);
        let p = 0;
        for (let i = 0; i < data.length; i++) {
          ring[w] = data[i]!;
          w = (w + 1) % size;
          p = Math.max(p, Math.abs(data[i]!));
        }
        peak = Math.max(peak - 1.5, 20 * Math.log10(p + 1e-9));
        samples += data.length;
        since += data.length;
        if (since < hop) return;
        since = 0;
        for (let i = 0; i < size; i++) frame[i] = ring[(w + i) % size]!;
        const tMs = (samples / sr) * 1000;
        const a = analyzeFrame(frame, sr, { instrument: instRef.current });
        // Nota: la que se mantiene al menos 80 ms (sin saltos de un fotograma).
        const n = a.rms > 0.006 ? soloNote(a) : null;
        const midi = n ? Math.round(n.midi) : null;
        const cur = notes[notes.length - 1];
        if (midi === null) {
          cand = null;
          if (cur && cur.endMs >= tMs - 60) cur.endMs = tMs;
        } else if (cur && cur.midi === midi && cur.endMs >= tMs - 120) cur.endMs = tMs;
        else if (cand && cand.midi === midi) {
          if (tMs - cand.since >= 80) {
            notes.push({ midi, startMs: cand.since, endMs: tMs });
            cand = null;
          }
        } else cand = { midi, since: tMs };
        // Acorde: el candidato seguro que se mantiene 250 ms.
        const c = a.candidates[0];
        const chordObj = c && c.confidence > 0.55 && a.notes.length >= 3 ? candidateToChord(c) : null;
        const sym = chordObj ? chordSymbol(chordObj) : null;
        const lastC = chords[chords.length - 1];
        if (!sym) {
          chordCand = null;
          if (lastC && lastC.endMs >= tMs - 200) lastC.endMs = tMs;
        } else if (lastC && lastC.symbol === sym && lastC.endMs >= tMs - 300) lastC.endMs = tMs;
        else if (chordCand && chordCand.symbol === sym) {
          if (tMs - chordCand.since >= 250) {
            chords.push({ symbol: sym, midis: chordCand.midis, startMs: chordCand.since, endMs: tMs });
            chordCand = null;
          }
        } else if (chordObj) {
          chordCand = { symbol: sym, midis: voicing(chordObj, 3).map(toMidi), since: tMs };
        }
        const now = performance.now();
        if (now - lastPaint > 100) {
          lastPaint = now;
          setLive({ note: midi, chord: lastC && lastC.endMs >= tMs - 200 ? lastC.symbol : null, peakDb: peak });
          setElapsed(tMs);
        }
      };
      const t0 = performance.now();
      session.current = {
        ctx,
        stream,
        finish: () => {
          const all = new Float32Array(samples);
          let o = 0;
          for (const c of chunks) {
            all.set(c, o);
            o += c.length;
          }
          logPractice((performance.now() - t0) / 1000);
          return { durationMs: (samples / sr) * 1000, notes: notes.filter((n) => n.endMs - n.startMs >= 80), chords, wav: encodePcm16Wav([all], sr) };
        },
      };
      setElapsed(0);
      setRecording(true);
    } catch {
      stopStream();
      setError('No pude abrir tu interfaz de audio (¿la tiene ocupada FL Studio con ASIO?).');
    }
  }, []);

  const stop = useCallback(() => {
    const s = session.current;
    if (!s) return;
    const result = s.finish();
    stopStream();
    setRecording(false);
    setIdea(result.durationMs > 300 ? result : null);
  }, []);

  useEffect(() => () => stopStream(), []);
  return { recording, elapsed, live, idea, error, start, stop, clear: () => setIdea(null) };
}
