/// <reference lib="webworker" />
/**
 * Análisis de una canción completa, fuera del hilo de la interfaz: tempo y pulsos (con la
 * batería), acordes (con guitarra, piano y resto, y el bajo aparte para la raíz) y melodía de la voz.
 *
 * Los acordes no salen del detector en vivo (que reacciona a cada nota de paso), sino del motor
 * de canciones grabadas: suma por pulso, tonalidad y la secuencia más probable entera.
 */
import {
  DrumDetector,
  MelodyTracker,
  analyzeFrame,
  chordsFromAudio,
  neuralMeter,
  onsetEnvelope,
  recommendedFrameSize,
  regularBeats,
  noteChromaAt,
  transcribeGuitar,
  transcribeDrums,
  drumBars,
  drumGrooves,
  type DrumPattern,
  type DrumStroke,
  type DrumGroove,
  guitarPassages,
  type GuitarHit,
  type GuitarPassage,
  type PassageKind,
  songTuning,
  trackBeats,
  type Chord,
  type ChromaFrame,
  type Key,
} from '@imelody/core';

export interface MediaAnalysisRequest {
  sampleRate: number;
  /** Guitarra + piano + resto, en mono (o todo junto si faltan). */
  harmonic: Float32Array;
  bass: Float32Array | null;
  /** Notas del bajo de la red neuronal ([inicio, fin, midi, intensidad]): si están, mandan sobre la raíz. */
  bassNotes?: [number, number, number, number][] | null;
  /** Notas de guitarra y piano de la red neuronal (ordenadas): un cromagrama limpio que se mezcla con el del espectro. */
  harmonyNotes?: [number, number, number, number][] | null;
  /** La guitarra sola, para su tablatura. */
  guitar: Float32Array | null;
  drums: Float32Array | null;
  /** `drums` es la canción entera (Android, sin separar): sirve para el tempo, no para transcribir la batería. */
  drumsAreMix?: boolean;
  vocals: Float32Array | null;
  /** Pulsos y comienzos de compás de la red «Beat This!» (s): mandan sobre los de la batería. */
  neuralBeats?: { beats: number[]; downbeats: number[]; meter?: number } | null;
}

export interface ChordSegment {
  start: number;
  end: number;
  chord: Chord;
  symbol: string;
}

export interface MediaAnalysisResult {
  segments: ChordSegment[];
  /** Compases con su momento: uno o dos acordes cada uno, alineados al comienzo de compás. */
  bars: { start: number; end: number; bar: string }[];
  progression: Chord[];
  key: Key | null;
  bpm: number | null;
  /** Pulsos de la canción (s) y el primero que empieza compás: pasan el tiempo real a compases y tiempos. */
  beats: number[];
  downbeat: number;
  /** Tiempos por compás (3 o 4; si falta, 4). */
  beatsPerBar?: number;
  /** La batería pieza a pieza, compás a compás, y sus ritmos (el primero, el principal). */
  drums: { strokes: DrumStroke[]; bars: DrumPattern[]; grooves: DrumGroove[] } | null;
  /** Lo que hace la guitarra (rasgueo, arpegio, notas) y sus ataques, para la tablatura. */
  guitar: { hits: GuitarHit[]; barKinds: PassageKind[]; passages: GuitarPassage[]; source?: 'ia' | 'espectro' } | null;
  melody: { time: number; midi: number }[];
  /** Volumen (RMS) de la voz y de la guitarra en cada compás: dónde no se canta y la guitarra sube (solos). */
  levels?: { vocals: number[] | null; guitar: number[] | null };
}

const HOP_SECONDS = 0.1;

function frameAt(signal: Float32Array, end: number, size: number, out: Float32Array): Float32Array {
  out.fill(0);
  const start = end - size;
  for (let i = Math.max(0, start); i < end; i++) out[i - start] = signal[i]!;
  return out;
}

self.onmessage = (event: MessageEvent<MediaAnalysisRequest>) => {
  const { sampleRate, harmonic, bass, bassNotes, harmonyNotes, guitar, drums, drumsAreMix, vocals, neuralBeats } = event.data;
  const harmonyCursor = { i: 0 };
  // Notas del bajo ordenadas, para saber cuál suena en cada momento.
  const bassSorted = bassNotes?.length ? [...bassNotes].sort((a, b) => a[0] - b[0]) : null;
  let bassPtr = 0;
  const bassAt = (t: number): number | null => {
    if (!bassSorted) return null;
    while (bassPtr < bassSorted.length && bassSorted[bassPtr]![1] < t - 0.05) bassPtr++;
    let low: number | null = null;
    for (let i = bassPtr; i < bassSorted.length && bassSorted[i]![0] <= t + 0.05; i++) {
      const n = bassSorted[i]!;
      if (n[1] > t - 0.05 && (low === null || n[2] < low)) low = n[2];
    }
    return low === null ? null : low % 12;
  };
  const size = recommendedFrameSize(sampleRate);
  const frame = new Float32Array(size);
  const hop = Math.round(HOP_SECONDS * sampleRate);
  const total = Math.floor(harmonic.length / hop);
  const duration = harmonic.length / sampleRate;

  // 1. Tempo con la batería.
  let bpm: number | null = null;
  if (drums) {
    const detector = new DrumDetector();
    const seen: number[] = [];
    for (let k = 1; k <= total; k++) {
      const end = k * hop;
      detector.update(frameAt(drums, end, size, frame), sampleRate, (end / sampleRate) * 1000);
      if (k % 50 === 0) {
        const t = detector.tempo();
        if (t) seen.push(t);
      }
    }
    if (seen.length) {
      seen.sort((a, b) => a - b);
      bpm = seen[Math.floor(seen.length / 2)]!;
    }
  }
  self.postMessage({ progress: 0.15 });

  // 2. Afinación de toda la canción (una muestra de ventanas) y luego lo que suena cada 0,1 s.
  const tuningSamples: { cents: number; weight: number }[] = [];
  for (let k = 5; k <= total; k += 10) {
    const a = analyzeFrame(frameAt(harmonic, k * hop, size, frame), sampleRate);
    if (a.notes.length) tuningSamples.push({ cents: a.tuningCents, weight: a.rms });
  }
  const tuningCents = songTuning(tuningSamples);
  const frames: ChromaFrame[] = [];
  for (let k = 1; k <= total; k++) {
    const end = k * hop;
    const a = analyzeFrame(frameAt(harmonic, end, size, frame), sampleRate, { tuningCents });
    let bassPc: number | null = null;
    const center = end / sampleRate - size / sampleRate / 2;
    if (bassSorted) bassPc = bassAt(center);
    else if (bass) {
      const b = analyzeFrame(frameAt(bass, end, size, frame), sampleRate, { instrument: 'bass', tuningCents });
      const midi = b.pitch?.midi ?? b.lowestNote;
      if (midi != null) bassPc = ((Math.round(midi) % 12) + 12) % 12;
    } else if (a.lowestNote != null) bassPc = a.lowestNote % 12;
    // Con notas de la red: 60 % sus notas, 40 % el espectro (que recoge lo que la red no transcribe:
    // sintetizadores, cuerdas, la pista «resto»).
    let chroma = a.chroma;
    if (harmonyNotes?.length) {
      const nc = noteChromaAt(harmonyNotes, center, harmonyCursor, 0.15);
      const nmax = Math.max(...nc);
      if (nmax > 0) {
        const fmax = Math.max(...a.chroma) || 1;
        chroma = a.chroma.map((c, i) => 0.4 * (c / fmax) + 0.6 * (nc[i]! / nmax));
      }
    }
    frames.push({ time: center, chroma, bass: bassPc, rms: a.rms });
    if (k % 50 === 0) self.postMessage({ progress: 0.15 + (k / total) * 0.6 });
  }

  // 3. Pulsos y acordes.
  // Sin batería no hay tempo medido: pulsos regulares a 100 BPM, el mismo tempo que suponen el MIDI,
  // las tablaturas y la canción de Explorar cuando no hay BPM.
  // Con la red de pulsos (cualquier música, con o sin batería), sus pulsos y su compás; si no, los de
  // la batería o, sin ella, pulsos fijos.
  const beatsPerBar = neuralBeats?.meter === 3 ? 3 : 4;
  const meter = neuralBeats && neuralBeats.beats.length >= 8 ? neuralMeter(neuralBeats.beats, neuralBeats.downbeats, beatsPerBar) : null;
  if (meter?.bpm) bpm = meter.bpm;
  const beats = meter ? neuralBeats!.beats : bpm ? trackBeats(onsetEnvelope(drums!, sampleRate, 0.01), 0.01, bpm, duration) : regularBeats(duration, 0.6);
  const chords = chordsFromAudio(frames, beats, { beatsPerBar, ...(meter?.downbeat != null ? { downbeat: meter.downbeat } : {}) });
  const progression: Chord[] = [];
  for (const s of chords.segments) {
    const prev = progression[progression.length - 1];
    if (!prev || prev.root.letter !== s.chord.root.letter || prev.root.accidental !== s.chord.root.accidental || prev.type !== s.chord.type) progression.push(s.chord);
  }
  self.postMessage({ progress: 0.75 });

  // 4. La guitarra: qué toca en cada compás y sus notas (si tiene pista y suena de verdad).
  let guitarResult: MediaAnalysisResult['guitar'] = null;
  if (guitar) {
    let energy = 0;
    for (let i = 0; i < guitar.length; i += 64) energy += guitar[i]! * guitar[i]!;
    let total2 = 0;
    for (let i = 0; i < harmonic.length; i += 64) total2 += harmonic[i]! * harmonic[i]!;
    // Una «guitarra» con menos del 3 % de la energía es eco de otras pistas, no una guitarra.
    if (total2 > 0 && energy / total2 > 0.03) {
      const hits = transcribeGuitar(guitar, sampleRate, { tuningCents, onProgress: (p) => self.postMessage({ progress: 0.75 + p * 0.1 }) });
      guitarResult = { hits, ...guitarPassages(hits, chords.bars), source: 'espectro' };
    }
  }
  // 5. La batería pieza a pieza.
  let drumResult: MediaAnalysisResult['drums'] = null;
  if (drums && !drumsAreMix) {
    const strokes = transcribeDrums(drums, sampleRate);
    if (strokes.length >= 16) {
      const patterns = drumBars(strokes, chords.bars, 4);
      drumResult = { strokes, bars: patterns, grooves: drumGrooves(patterns) };
    }
  }
  self.postMessage({ progress: 0.85 });
  // 6. Melodía de la voz.
  const melody: { time: number; midi: number }[] = [];
  if (vocals) {
    const tracker = new MelodyTracker();
    for (let k = 1; k <= total; k++) {
      const end = k * hop;
      const a = analyzeFrame(frameAt(vocals, end, size, frame), sampleRate);
      const note = tracker.update(a, (end / sampleRate) * 1000);
      if (note !== null) melody.push({ time: tracker.lastNoteOnsetMs / 1000, midi: note });
      if (k % 100 === 0) self.postMessage({ progress: 0.85 + (k / total) * 0.15 });
    }
  }

  // 7. Volumen de la voz y de la guitarra por compás.
  const levelIn = (signal: Float32Array | null) =>
    signal
      ? chords.bars.map((b) => {
          let sum = 0;
          let n = 0;
          const to = Math.min(signal.length, Math.floor(b.end * sampleRate));
          for (let i = Math.max(0, Math.floor(b.start * sampleRate)); i < to; i += 32) {
            sum += signal[i]! * signal[i]!;
            n++;
          }
          return n ? Math.sqrt(sum / n) : 0;
        })
      : null;

  const result: MediaAnalysisResult = {
    segments: chords.segments,
    bars: chords.bars,
    progression,
    key: chords.key,
    bpm,
    beats: chords.beats,
    downbeat: chords.downbeat,
    beatsPerBar,
    drums: drumResult,
    guitar: guitarResult,
    melody,
    levels: { vocals: levelIn(vocals), guitar: levelIn(guitar) },
  };
  self.postMessage({ result });
};
