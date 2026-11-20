/**
 * Dyli habla: le preguntas con la voz (o escribiendo), Whisper lo pasa a texto en tu PC, Claude responde como
 * experto en música (y puede actuar: metrónomo, afinador, tocar notas…) y ElevenLabs lo dice con su voz,
 * frase a frase según se escribe, para que empiece a hablar enseguida. El pico se mueve con su voz.
 *
 * Las llamadas a Claude, ElevenLabs y Whisper las hace el proceso principal (apps/desktop/assistant.cjs): aquí
 * no hay claves. La conversación se guarda solo en memoria (se olvida tras 20 min sin hablar).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { encodePcm16Wav, pickWorkingAudioInput } from '@imelody/audio';
import { OwnVoiceTrack, isHallucination, isStopPhrase, pcReference } from './ownVoice';
import { mascot } from '../store';
import { SpeechStream, playStream } from './speechStream';
import { startBargeIn } from './bargeIn';

export type Phase = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking';

interface ContentBlock {
  type: string;
  id?: string;
  name?: string;
  input?: unknown;
  text?: string;
}
type Message = { role: 'user' | 'assistant' | 'system'; content: unknown };

interface AssistantBridge {
  status(): Promise<{ anthropic: boolean; eleven: boolean; voice: boolean; encryption?: boolean }>;
  setKeys(patch: { anthropic?: string; eleven?: string }): Promise<{ anthropic: boolean; eleven: boolean; voice: boolean }>;
  chat(id: number, messages: Message[]): Promise<{ content?: ContentBlock[]; stop_reason?: string; error?: string; kind?: string }>;
  onDelta(fn: (id: number, text: string) => void): () => void;
  speak(text: string): Promise<Uint8Array | null>;
  speakStream(reqId: number, text: string): Promise<boolean>;
  onAudio(fn: (id: number, bytes: Uint8Array | null) => void): () => void;
  designVoice(): Promise<{ id: string; audio: Uint8Array }[]>;
  saveVoice(id: string): Promise<boolean>;
  myVoices(): Promise<{ voices: { id: string; name: string; category: string }[]; current: string | null }>;
  useVoice(id: string): Promise<{ id: string; name: string }>;
  transcribe(bytes: Uint8Array): Promise<string>;
  warmEar(): Promise<boolean>;
  identifySong?(wavs: Uint8Array[]): Promise<SongMatch>;
}
/** Lo que devuelve Shazam (ver tools/song_id.py). `source`: cuál de los trozos se reconoció. */
export type SongMatch =
  | { ok: true; title: string; artist: string; cover: string | null; album: string | null; year: string | null; genre?: string | null; url?: string | null; source: number }
  | { ok: false; error: string };
export const assistantBridge = (): AssistantBridge | null =>
  (window as unknown as { imelodyDesktop?: { assistant?: AssistantBridge } }).imelodyDesktop?.assistant ?? null;

/** Ejecuta una herramienta pedida por Claude; devuelve el texto del resultado (o lanza si la entrada no vale). */
export type ToolRunner = (name: string, input: Record<string, unknown>) => Promise<string>;

/* ---------------- Reproducción de su voz (con el pico sincronizado) ---------------- */
let ctx: AudioContext | null = null;
const audioCtx = () => (ctx ??= new AudioContext());

async function playMp3(bytes: Uint8Array, stopped: () => boolean): Promise<void> {
  const c = audioCtx();
  await c.resume();
  const buf = await c.decodeAudioData(bytes.slice().buffer);
  if (stopped()) return;
  const src = c.createBufferSource();
  src.buffer = buf;
  const an = c.createAnalyser();
  an.fftSize = 1024;
  src.connect(an);
  an.connect(c.destination);
  const data = new Float32Array(an.fftSize);
  let raf = 0;
  const level = () => {
    an.getFloatTimeDomainData(data);
    let s = 0;
    for (let i = 0; i < data.length; i++) s += data[i]! * data[i]!;
    const rms = Math.sqrt(s / data.length);
    mascot.speaking = mascot.speaking * 0.5 + Math.min(1, rms * 5) * 0.5;
    raf = requestAnimationFrame(level);
  };
  await new Promise<void>((resolve) => {
    src.onended = () => resolve();
    src.start();
    raf = requestAnimationFrame(level);
    const poll = window.setInterval(() => {
      if (stopped()) {
        try {
          src.stop();
        } catch {
          /* ya parado */
        }
        window.clearInterval(poll);
        resolve();
      }
    }, 100);
    src.addEventListener('ended', () => window.clearInterval(poll));
  });
  cancelAnimationFrame(raf);
  mascot.speaking = 0;
}

/* ---------------- Grabar tu pregunta (se para sola al dejar de hablar) ---------------- */
/** `ctl.mode`: 'run' graba; 'finish' termina ya y devuelve lo grabado; 'cancel' lo descarta. */
async function recordQuestion(onLevel: (l: number) => void, ctl: { mode: 'run' | 'finish' | 'cancel' }, hold = false, idleMs = 6000): Promise<Uint8Array | null> {
  let deviceId: string | undefined;
  try {
    // La interfaz elegida o, sin ella, el mejor micro de verdad (no uno virtual y mudo como Iriun).
    deviceId = (await pickWorkingAudioInput(localStorage.getItem('imelody.listen.device'))).id;
  } catch {
    /* entrada por defecto */
  }
  // Lo que suena en el PC, para no tomar por tuya la voz de un vídeo (ver ownVoice.ts).
  const pc = await pcReference();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 2 } },
  });
  const c = new AudioContext();
  const src = c.createMediaStreamSource(stream);
  const channels = Math.min(2, src.channelCount || 1);
  const proc = c.createScriptProcessor(2048, channels, 1);
  src.connect(proc);
  const mute = c.createGain();
  mute.gain.value = 0;
  proc.connect(mute).connect(c.destination);
  const chunks: Float32Array[] = [];
  const energy = [0, 0];
  const own = new OwnVoiceTrack();
  let spoke = false;
  /** Tiempo con TU voz (no la de un vídeo): hace falta un cuarto de segundo para contar como que hablaste. */
  let ownMs = 0;
  let quietMs = 0;
  let totalMs = 0;
  let floor = 0.004;
  await new Promise<void>((resolve) => {
    proc.onaudioprocess = (e) => {
      const ins = Array.from({ length: channels }, (_, i) => e.inputBuffer.getChannelData(i));
      ins.forEach((d, i) => {
        let s = 0;
        for (let k = 0; k < d.length; k += 4) s += d[k]! * d[k]!;
        energy[i] = energy[i]! * 0.9 + s * 0.1;
      });
      const ch = channels > 1 && energy[1]! > energy[0]! * 1.5 ? 1 : 0;
      const d = new Float32Array(ins[ch]!);
      chunks.push(d);
      let s = 0;
      for (let k = 0; k < d.length; k++) s += d[k]! * d[k]!;
      const rms = Math.sqrt(s / d.length);
      onLevel(Math.min(1, rms * 6));
      const ms = (d.length / c.sampleRate) * 1000;
      totalMs += ms;
      // Ruido de fondo: lo más bajo de los primeros instantes y con tope (si empezabas a hablar justo tras el aviso,
      // antes se tomaba tu propia voz como «ruido» y luego no te oía).
      if (totalMs < 400) floor = totalMs <= ms + 1 ? Math.min(0.01, rms * 1.3) : Math.min(floor, 0.01, rms * 1.3);
      const loud = rms > Math.max(0.007, floor * 2.2);
      // Solo cuenta lo que es tu voz: si el PC suena (un vídeo, música), el micro tiene que estar claramente por
      // encima de lo que se cuela de él. Así un vídeo de fondo ni empieza ni alarga tu pregunta.
      const mine = own.judge(20 * Math.log10(rms + 1e-9), pc ? pc.db() : -120);
      if (loud && mine) {
        ownMs += ms;
        if (ownMs >= 250) spoke = true;
        quietMs = 0;
      } else quietMs += ms;
      // Para sola: 0,65 s de silencio tras hablar (antes 0,9), 15 s como mucho o 6 s sin decir nada. Manteniendo
      // pulsado a Dyli, solo para al soltar (o a los 30 s).
      if (ctl.mode !== 'run' || (!hold && ((spoke && quietMs > 650) || totalMs > 15000 || (!spoke && totalMs > idleMs))) || totalMs > 30000) resolve();
    };
  });
  proc.disconnect();
  for (const t of stream.getTracks()) t.stop();
  const sr = c.sampleRate;
  void c.close();
  onLevel(0);
  if (!spoke || ctl.mode === 'cancel') return null;
  const all = new Float32Array(chunks.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of chunks) {
    all.set(x, o);
    o += x.length;
  }
  return encodePcm16Wav([all], sr);
}

/** Despedidas (en español o inglés): terminan la conversación seguida después de responder. */
const GOODBYE = /(?:^|[^\p{L}])(adi[oó]s|chao|chau|hasta (luego|pronto|mañana|la próxima)|nos vemos|bye|good ?bye|see you|eso es todo|nada m[aá]s|ya est[aá]|me voy|gracias,? (dyli|eso es todo|ya))(?![\p{L}])/iu;

/* ---------------- La conversación ---------------- */
export function useAssistant(context: () => string, runTool: ToolRunner) {
  const [phase, setPhaseState] = useState<Phase>('idle');
  /* La fase también va al estado de Dyli (18-nov): «pensando» (mascot.busy) solo mientras pasa tu voz a texto o espera
     a Claude, NO mientras habla (antes seguía «pensando» hasta acabar de hablar). Los ojos del orbe animan la carga
     con esto. */
  const setPhase = useCallback((p: Phase) => {
    setPhaseState(p);
    mascot.status('dyli-ask', p === 'thinking' || p === 'transcribing' ? 'Pensando…' : null);
  }, []);
  const [heard, setHeard] = useState('');
  const [reply, setReply] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [status, setStatus] = useState<{ anthropic: boolean; eleven: boolean; voice: boolean; encryption?: boolean } | null>(null);
  const history = useRef<Message[]>([]);
  const lastAt = useRef(0);
  const turn = useRef(0);
  const cancelRec = useRef<{ mode: 'run' | 'finish' | 'cancel' }>({ mode: 'run' });
  const ctxRef = useRef(context);
  ctxRef.current = context;
  const toolRef = useRef(runTool);
  toolRef.current = runTool;

  const refresh = useCallback(async () => {
    const b = assistantBridge();
    if (b) setStatus(await b.status());
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Corta lo que esté haciendo (escuchar, pensar o hablar). */
  const stop = useCallback(() => {
    turn.current++;
    cancelRec.current.mode = 'cancel';
    mascot.speaking = 0;
    setPhase('idle');
  }, []);

  const ask = useCallback(async (question: string): Promise<string> => {
    const b = assistantBridge();
    if (!b || !question.trim()) return '';
    const my = ++turn.current;
    const alive = () => turn.current === my;
    setError(null);
    setHeard(question);
    setReply('');
    setPhase('thinking');
    if (performance.now() - lastAt.current > 20 * 60 * 1000) history.current = [];
    lastAt.current = performance.now();
    const msgs = history.current;
    const before = msgs.length;
    msgs.push({ role: 'user', content: question });
    // El estado de la app, como mensaje del sistema tras la pregunta (no rompe la caché del principio).
    msgs.push({ role: 'system', content: `Estado de la app ahora mismo: ${ctxRef.current()}` });

    // Voz: cada frase completa se pide en cuanto está escrita y se dice en orden.
    const st = await b.status();
    const voice = st.eleven && st.voice;
    let pending = '';
    let spoken = Promise.resolve();
    let full = '';
    const say = (sentence: string) => {
      const t = sentence.trim();
      // Sin ninguna letra ni número («…», «.», un emoji) no hay nada que decir: ElevenLabs lo rechazaba con un error
      // («empty text», en el registro) y esa frase se perdía.
      if (!t || !voice || !/[\p{L}\p{N}]/u.test(t)) return;
      // Se pide ya (en streaming) y suena en orden en cuanto llegan sus primeros trozos.
      const stream = new SpeechStream(b, t);
      spoken = spoken.then(async () => {
        if (!alive()) return;
        setPhase('speaking');
        await playStream(stream, () => !alive());
      });
    };
    let firstSaid = false;
    const flushSentences = (final: boolean) => {
      for (;;) {
        // La primera frase sale enseguida aunque sea corta (y puede cortarse en una coma): Dyli empieza a hablar antes.
        if (!firstSaid) {
          const first = /^([\s\S]*?[.!?…:;,])(\s+)/.exec(pending);
          if (first && first[1]!.trim().length >= 3) {
            firstSaid = true;
            say(first[1]!);
            pending = pending.slice(first[0].length);
            continue;
          }
        }
        const m = /^([\s\S]*?[.!?…:;])(\s+)/.exec(pending);
        if (!m || (m[1]!.length < 18 && !final)) {
          if (m && m[1]!.length < 18) {
            // Frase muy corta («¡Claro!»): se junta con la siguiente.
            const next = /^([\s\S]*?[.!?…:;][\s\S]*?[.!?…:;])(\s+)/.exec(pending);
            if (!next) break;
            say(next[1]!);
            pending = pending.slice(next[0].length);
            continue;
          }
          break;
        }
        say(m[1]!);
        pending = pending.slice(m[0].length);
      }
      if (final && pending.trim()) {
        say(pending);
        pending = '';
      }
    };
    const off = b.onDelta((id, text) => {
      if (id !== my || !alive()) return;
      full += text;
      pending += text;
      setReply(full);
      flushSentences(false);
    });
    try {
      for (let step = 0; step < 6 && alive(); step++) {
        const res = await b.chat(my, msgs);
        if (!alive()) return full.trim();
        if (res.error || !res.content) {
          msgs.length = before; // pregunta sin responder: fuera del historial
          setError(res.error ?? 'No pude pensar la respuesta.');
          mascot.react('sad');
          full = full || `(error: ${res.error ?? 'no pude pensar la respuesta'})`;
          break;
        }
        msgs.push({ role: 'assistant', content: res.content });
        flushSentences(true);
        if (res.stop_reason === 'refusal') {
          setReply((r) => r || 'Eso prefiero no contestarlo.');
          break;
        }
        const uses = res.content.filter((c) => c.type === 'tool_use');
        if (res.stop_reason !== 'tool_use' || !uses.length) break;
        if (full && !/\s$/.test(full)) {
          full += ' ';
          pending += ' ';
        }
        // Herramientas: se validan y se ejecutan; los resultados van juntos en un solo mensaje.
        const results = await Promise.all(
          uses.map(async (u) => {
            const input = u.input && typeof u.input === 'object' && !Array.isArray(u.input) ? (u.input as Record<string, unknown>) : null;
            if (res.stop_reason === 'max_tokens' || !input) {
              return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: JSON.stringify({ INVALID_JSON: JSON.stringify(u.input ?? null) }) };
            }
            try {
              return { type: 'tool_result', tool_use_id: u.id, content: await toolRef.current(u.name ?? '', input) };
            } catch (e) {
              return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: e instanceof Error ? e.message : 'No se pudo.' };
            }
          }),
        );
        msgs.push({ role: 'user', content: results });
        setPhase('thinking');
      }
      await spoken;
    } finally {
      off();
      mascot.status('dyli-ask', null);
      // Si se cortó a medias (le interrumpiste), el historial queda válido para Claude: sin respuesta, fuera la
      // pregunta; con herramientas pedidas y sin resultados, se cierran como interrumpidas.
      if (!alive()) {
        const last = msgs[msgs.length - 1];
        if (msgs.length > before && !msgs.slice(before).some((m) => m.role === 'assistant')) msgs.length = before;
        else if (last?.role === 'assistant' && Array.isArray(last.content)) {
          const uses = (last.content as ContentBlock[]).filter((c) => c.type === 'tool_use');
          if (uses.length) msgs.push({ role: 'user', content: uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'Interrumpido por el usuario.' })) });
        }
      }
      if (alive()) {
        setPhase('idle');
        lastAt.current = performance.now();
      }
    }
    return full.trim();
  }, []);

  /**
   * Escucha una frase y la devuelve en texto (null si no oyó nada o se canceló). `followUp`: en mitad de una
   * conversación (sin avisos de error: si no dices nada, la conversación termina sola).
   */
  const hearOnce = useCallback(async (opts: { hold?: boolean; quiet?: boolean; followUp?: boolean } = {}): Promise<string | null> => {
    const b = assistantBridge();
    if (!b) return null;
    turn.current++;
    cancelRec.current.mode = 'cancel';
    const my = turn.current;
    cancelRec.current = { mode: 'run' };
    setError(null);
    if (!opts.followUp) {
      setHeard('');
      setReply('');
    }
    setPhase('listening');
    if (!opts.quiet) mascot.sound('pip');
    try {
      void b.warmEar();
      // Seguir la conversación: 5 s para empezar a hablar (antes 8: con un vídeo de fondo parecía no acabar nunca).
      const wav = await recordQuestion(setLevel, cancelRec.current, !!opts.hold, opts.followUp ? 5000 : 6000);
      if (turn.current !== my) return null;
      if (!wav) {
        setPhase('idle');
        if (!opts.followUp) setError('No te oí. Habla un poco más cerca del micro.');
        return null;
      }
      setPhase('transcribing');
      // Whisper a veces escribe su nombre como suena («Dili», «Daily»…).
      const text = (await b.transcribe(wav)).trim().replace(/\b(lira|laira|lyla|leira|lyrah)\b/gi, 'Lyra');
      if (turn.current !== my) return null;
      // Lo que Whisper se inventa con el ruido («Gracias.», «Subtítulos por Amara.org»): nadie habló.
      if (!text || (isHallucination(text) && !isStopPhrase(text))) {
        setPhase('idle');
        if (!opts.followUp) setError('No entendí lo que dijiste.');
        return null;
      }
      return text;
    } catch {
      if (turn.current === my) {
        setPhase('idle');
        setError('No pude usar el micrófono (¿lo tiene ocupado otro programa?).');
      }
      return null;
    }
  }, []);

  /** Escucha tu pregunta (se para sola al terminar de hablar), la transcribe y la pregunta. */
  const listen = useCallback(
    async (opts: { hold?: boolean; quiet?: boolean } = {}) => {
      const text = await hearOnce(opts);
      if (text) await ask(text);
    },
    [ask, hearOnce],
  );

  /**
   * Conversación seguida (cuando le llamas con la voz): tras cada respuesta te vuelve a escuchar sin que repitas
   * su nombre, hasta que te despides o pasan unos segundos sin que digas nada.
   */
  const convo = useRef(false);
  const [conversing, setConversing] = useState(false);
  const converse = useCallback(
    async (first: { text?: string; hold?: boolean } = {}) => {
      convo.current = true;
      setConversing(true);
      let next: string | null = first.text?.trim() || null;
      let firstTurn = true;
      try {
        while (convo.current) {
          let text = next;
          next = null;
          if (text === null) {
            text = await hearOnce({ quiet: true, followUp: !firstTurn, hold: firstTurn && first.hold });
            if (!text || !convo.current) break;
          }
          firstTurn = false;
          // «Para», «basta», «cállate», «gracias»…: se corta ya, sin preguntarle a Claude (como Siri).
          if (isStopPhrase(text)) {
            setHeard(text);
            setReply('');
            setPhase('idle');
            mascot.sound('pip');
            break;
          }
          const bye = GOODBYE.test(text);
          // Mientras piensa o habla, tu voz puede interrumpirle: se calla y lo que dices es la nueva petición.
          const barge = startBargeIn(() => {
            turn.current++;
            mascot.speaking = 0;
            setPhase('listening');
          });
          await ask(text);
          if (barge.triggered) {
            const wav = await barge.result;
            const b = assistantBridge();
            if (wav && b && convo.current) {
              setPhase('transcribing');
              const said = (await b.transcribe(wav).catch(() => '')).trim();
              if (said && isStopPhrase(said)) {
                setPhase('idle');
                break;
              }
              if (said && !isHallucination(said)) {
                next = said;
                continue;
              }
            }
            setPhase('idle');
          } else barge.stop();
          if (bye) break;
          await new Promise((r) => window.setTimeout(r, 200));
        }
      } finally {
        convo.current = false;
        setConversing(false);
      }
    },
    [ask, hearOnce],
  );
  /** Cuelga la conversación (y corta lo que esté diciendo). */
  const endConversation = useCallback(() => {
    convo.current = false;
    setConversing(false);
    stop();
  }, [stop]);

  /** Terminar de escuchar ya (sin esperar al silencio). */
  const finishListening = useCallback(() => {
    cancelRec.current.mode = 'finish';
  }, []);

  useEffect(() => () => stop(), [stop]);
  return { phase, heard, reply, error, level, status, refresh, ask, listen, stop, finishListening, setError, converse, conversing, endConversation };
}
