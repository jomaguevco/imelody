/**
 * «¿Qué canción es esta?»: graba unos segundos de lo que suena en el PC y de lo que capta el micrófono A LA VEZ y se
 * los pasa a Shazam (proceso principal → tools/song_id.py), el que más se oye primero. Lo del PC llega limpio
 * (digital), así que si suena algo en el PC suele ser lo más eficaz; si no (un altavoz, alguien cantando), el micro.
 */
import { encodePcm16Wav, pickWorkingAudioInput } from '@imelody/audio';
import { type SongMatch, assistantBridge } from './useAssistant';
import { captureSystemAudio } from '../../pcAudio';

export type SongSource = 'auto' | 'pc' | 'mic';
export type SongResult = SongMatch & { from?: 'pc' | 'mic' };

const db = (x: Float32Array) => {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i]! * x[i]!;
  return 10 * Math.log10(s / Math.max(1, x.length) + 1e-12);
};

/** Graba `seconds` de cada fuente pedida (mono). Devuelve las que tienen sonido, la más fuerte primero. */
async function record(source: SongSource, seconds: number, onLevel?: (l: number) => void) {
  const streams: { from: 'pc' | 'mic'; stream: MediaStream }[] = [];
  if (source !== 'mic') {
    try {
      // En la app de escritorio, «loopback» = todo lo que suena en el PC (la imagen se descarta al momento).
      const s = await captureSystemAudio();
      for (const t of s.getVideoTracks()) t.stop();
      if (s.getAudioTracks().length) streams.push({ from: 'pc', stream: new MediaStream(s.getAudioTracks()) });
    } catch {
      /* sin sonido del PC: queda el micro */
    }
  }
  if (source !== 'pc') {
    try {
      const dev = await pickWorkingAudioInput(localStorage.getItem('imelody.listen.device'));
      // Sin quitar eco ni ruido (Shazam quiere la música tal cual), con ganancia automática: un altavoz lejano se oye bajo.
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: dev.id ? { exact: dev.id } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
      });
      streams.push({ from: 'mic', stream: s });
    } catch {
      /* sin micro */
    }
  }
  if (!streams.length) return [];
  const ctx = new AudioContext();
  await ctx.resume();
  const sink = ctx.createGain();
  sink.gain.value = 0;
  sink.connect(ctx.destination);
  const target = Math.round(seconds * ctx.sampleRate);
  const taken = streams.map(({ from, stream }) => {
    const chunks: Float32Array[] = [];
    let n = 0;
    const src = ctx.createMediaStreamSource(stream);
    const mono = ctx.createGain();
    mono.channelCount = 1;
    mono.channelCountMode = 'explicit';
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    src.connect(mono).connect(proc).connect(sink);
    const done = new Promise<void>((resolve) => {
      proc.onaudioprocess = (e) => {
        if (n >= target) return;
        const d = new Float32Array(e.inputBuffer.getChannelData(0));
        chunks.push(d);
        n += d.length;
        if (from === streams[0]!.from && onLevel) onLevel(Math.min(1, Math.max(0, (db(d) + 60) / 50)));
        if (n >= target) resolve();
      };
    });
    return { from, stream, chunks, done, proc, src };
  });
  // Como mucho `seconds` + 3 s (por si una fuente se queda sin datos).
  await Promise.race([Promise.all(taken.map((t) => t.done)), new Promise((r) => window.setTimeout(r, (seconds + 3) * 1000))]);
  const out: { from: 'pc' | 'mic'; wav: Uint8Array; level: number }[] = [];
  for (const t of taken) {
    t.proc.disconnect();
    t.src.disconnect();
    for (const tr of t.stream.getTracks()) tr.stop();
    const all = new Float32Array(t.chunks.reduce((a, c) => a + c.length, 0));
    let o = 0;
    for (const c of t.chunks) {
      all.set(c, o);
      o += c.length;
    }
    const level = db(all);
    if (level < -62) continue; // silencio: no vale la pena
    // Al máximo sin saturar (un micro lejano llega muy bajo).
    let pk = 0;
    for (let i = 0; i < all.length; i++) pk = Math.max(pk, Math.abs(all[i]!));
    const g = pk > 0 ? Math.min(20, 0.89 / pk) : 1;
    for (let i = 0; i < all.length; i++) all[i] = all[i]! * g;
    out.push({ from: t.from, wav: encodePcm16Wav([all], ctx.sampleRate), level });
  }
  void ctx.close().catch(() => {});
  // El PC primero si suena con claridad (llega limpio); si no, el que más se oye.
  out.sort((a, b) => (a.from === 'pc' && a.level > -50 ? -1 : b.from === 'pc' && b.level > -50 ? 1 : b.level - a.level));
  return out;
}

/** Escucha y pregunta a Shazam. `onLevel`: nivel de lo que se oye (0-1), para animar mientras escucha. */
export async function identifySong(source: SongSource = 'auto', onLevel?: (l: number) => void): Promise<SongResult> {
  const b = assistantBridge();
  if (!b?.identifySong) return { ok: false, error: 'solo en la app de escritorio' };
  const takes = await record(source, 9, onLevel);
  if (!takes.length) return { ok: false, error: source === 'pc' ? 'no suena nada en el PC' : source === 'mic' ? 'el micrófono no oye nada' : 'no se oye nada ni en el PC ni en el micrófono' };
  const r = await b.identifySong(takes.map((t) => t.wav));
  return r.ok ? { ...r, from: takes[r.source]?.from } : r;
}
