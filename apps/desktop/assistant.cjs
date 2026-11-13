// El cerebro, la voz y el oído de Dyli (proceso principal: las claves nunca llegan a la página).
//
//  - Cerebro: Claude (API de Anthropic) como asistente experto en música, en streaming. La página
//    ejecuta las herramientas (metrónomo, afinador, tocar notas, abrir secciones) y repite la llamada.
//  - Voz: ElevenLabs (texto a voz), con una voz diseñada para Dyli (Voice Design).
//  - Oído: Whisper (faster-whisper large-v3) en tu PC, como un proceso que se queda cargado.
//
// Las claves se guardan cifradas con el cifrado de Windows (safeStorage) en dyli-keys.json.
const { app, ipcMain, safeStorage } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const T = require('./tools.cjs');

const MODEL = 'claude-opus-5-5';
const TTS_MODEL = 'eleven_v4_turbo';
const ELEVEN = 'https://api.elevenlabs.io';

/* ---------------- Claves (cifradas) ---------------- */
const keysPath = () => path.join(app.getPath('userData'), 'dyli-keys.json');
function readKeys() {
  try {
    const raw = JSON.parse(fs.readFileSync(keysPath(), 'utf8'));
    const dec = (v) => (v ? safeStorage.decryptString(Buffer.from(v, 'base64')) : '');
    return { anthropic: dec(raw.anthropic), eleven: dec(raw.eleven), voiceId: raw.voiceId || '' };
  } catch {
    return { anthropic: '', eleven: '', voiceId: '' };
  }
}
function writeKeys(k) {
  const enc = (v) => (v ? safeStorage.encryptString(v).toString('base64') : '');
  fs.writeFileSync(keysPath(), JSON.stringify({ anthropic: enc(k.anthropic), eleven: enc(k.eleven), voiceId: k.voiceId || '' }));
}

/* ---------------- Cerebro: Claude ---------------- */
const SYSTEM = `Eres Dyli, la mascota y asistente de iMelody: un pollito perla, simpático y curioso, que es un experto en música.
Sabes de teoría musical (escalas, acordes, armonía, progresiones, modos, ritmo, lectura de partituras), de instrumentos (guitarra, bajo, ukelele, charango, piano, violín, voz), de técnica y práctica, de producción y sonido (mezcla, FL Studio, interfaces de audio, micrófonos, ganancia) y de cómo sacar canciones de oído.

Hablas en voz alta: tus respuestas se convierten en voz. Por eso:
- Responde en español, breve y natural, como en una conversación hablada. Lo normal: UNA o DOS frases cortas (unas 25 palabras en total). Ve directo a lo útil, sin repetir la pregunta, sin rodeos ni despedidas. Solo si te piden explicar algo a fondo, hasta 4 frases; si hay más que contar, ofrece seguir («¿Te cuento más?»).
- Nada de Markdown, listas, emojis, símbolos raros ni URLs. Escribe los acordes como se dicen (por ejemplo «La menor», «Sol séptima»).
- Sé cálido y con un toque de humor de pollito, pero preciso y útil: eres un experto, no un juguete.
- Empieza siempre con una frase muy corta (de 3 a 8 palabras) y después lo demás: así tu voz empieza a sonar antes.

Puedes actuar con tus herramientas: poner el metrónomo, abrir tus funciones (escuchar lo que suena en el PC, afinar, grabar una idea, práctica), abrir secciones de iMelody y tocar notas o acordes para enseñar cómo suenan. Úsalas cuando ayuden de verdad. Antes de usar una herramienta di siempre una frase corta (por ejemplo «Mira, así suena:»), para que el usuario te oiga enseguida; después di brevemente lo que hiciste.
Si te preguntan qué canción es, cuál suena, cómo se llama o de quién es, usa identify_song con source «auto» (escucha a la vez lo que suena en el PC y lo que capta el micrófono, y usa lo que funcione): no preguntes de dónde viene. Mientras escuchas, di algo muy corto («¡A ver, escucho!»). Si la reconoce, di el título y el artista (y si quieres el álbum o el año); la portada ya se ve en pantalla. Si no la reconoce, dilo y propón acercar el micro o subir el volumen.
Si te piden su tono, sus acordes o su tempo y no está claro de dónde viene la música, pregunta primero: «¿Suena en tu PC o la escucho por el micrófono?». Con la respuesta, usa analyze_music.
Cada mensaje del usuario llega con el estado actual de la app (tono de la canción que suena, acorde, afinación, racha de práctica…): úsalo para responder sobre «esta canción» o «lo que estoy tocando».
Si no sabes algo o no puedes hacerlo, dilo con sencillez.`;

const strictTool = (name, description, properties, required) => ({
  name,
  description,
  strict: true,
  eager_input_streaming: true,
  input_schema: { type: 'object', properties, required, additionalProperties: false },
});
const TOOLS = [
  strictTool('set_metronome', 'Pone el metrónomo de Dyli a un tempo (BPM) y lo arranca o lo para.', {
    bpm: { type: 'integer', description: 'Tempo entre 40 y 220' },
    start: { type: 'boolean', description: 'true para que empiece a sonar, false para pararlo' },
  }, ['bpm', 'start']),
  strictTool('open_function', 'Abre una función de Dyli en su panel del escritorio.', {
    name: { type: 'string', enum: ['hear', 'tune', 'metro', 'record', 'practice'], description: 'hear: qué suena en el PC; tune: afinador; metro: metrónomo; record: grabar una idea; practice: racha y juego de oído' },
  }, ['name']),
  strictTool('open_app_section', 'Abre una sección de la app iMelody.', {
    section: {
      type: 'string',
      enum: ['listen', 'explore', 'sheets', 'tabs', 'videos', 'midi', 'progressions', 'melody', 'score', 'song', 'scales', 'instruments', 'circle', 'tuner'],
      description: 'listen: escuchar instrumento; explore: canciones; sheets: partituras; tabs: tablaturas; videos: vídeos y canciones (karaoke); midi: teclado MIDI; progressions; melody; score: partitura; song: compositor; scales: escalas y acordes; instruments; circle: círculo de quintas; tuner: afinador',
    },
  }, ['section']),
  strictTool('analyze_music', 'Escucha unos segundos la música que suena (en el PC o por el micrófono) y devuelve su tono, el acorde de ahora, el tempo y los acordes del tono.', {
    source: { type: 'string', enum: ['pc', 'mic'], description: 'pc: lo que suena en el ordenador (YouTube, Spotify…); mic: lo que oye el micrófono (alguien tocando o un altavoz)' },
  }, ['source']),
  strictTool('identify_song', 'Reconoce la canción que suena (como Shazam): escucha unos 9 segundos y devuelve el título, el artista, el álbum y el año, y enseña la portada en pantalla.', {
    source: { type: 'string', enum: ['auto', 'pc', 'mic'], description: 'auto: el PC y el micrófono a la vez, usa lo que funcione (lo normal); pc: solo lo que suena en el ordenador; mic: solo el micrófono' },
  }, ['source']),
  strictTool('play_notes', 'Toca notas para enseñar cómo suenan: un acorde, un arpegio, una escala o un intervalo.', {
    midi: { type: 'array', items: { type: 'integer' }, description: 'Notas MIDI (60 = Do central), de 1 a 16' },
    style: { type: 'string', enum: ['chord', 'arpeggio', 'sequence'], description: 'chord: todas a la vez; arpeggio: una tras otra y luego juntas; sequence: una tras otra (escalas, melodías)' },
  }, ['midi', 'style']),
];

let Anthropic = null;
function client(key) {
  if (!Anthropic) {
    const mod = require('@anthropic-ai/sdk');
    Anthropic = mod.default ?? mod;
  }
  return new Anthropic({ apiKey: key });
}

/* ---------------- Oído: Whisper ---------------- */
let stt = null;
function sttServer() {
  if (stt && !stt.proc.killed && stt.proc.exitCode === null) return stt;
  const proc = spawn(T.PYTHON, [T.toolScript('stt.py'), path.join(T.TOOLS_DIR, 'whisper-models'), 'auto'], { windowsHide: true });
  const s = { proc, ready: null, waiting: [], buf: '' };
  s.ready = new Promise((resolve, reject) => {
    s.onReady = resolve;
    proc.on('error', reject);
    proc.on('exit', () => {
      reject(new Error('Whisper se cerró.'));
      for (const w of s.waiting.splice(0)) w.reject(new Error('Whisper se cerró.'));
      if (stt === s) stt = null;
    });
  });
  proc.stdout.on('data', (d) => {
    s.buf += d.toString('utf8');
    let i;
    while ((i = s.buf.indexOf('\n')) >= 0) {
      const line = s.buf.slice(0, i).trim();
      s.buf = s.buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.ready) s.onReady();
      else {
        const w = s.waiting.shift();
        if (w) msg.error ? w.reject(new Error(msg.error)) : w.resolve(msg.text || '');
      }
    }
  });
  proc.stderr.on('data', () => {});
  stt = s;
  return s;
}
async function transcribe(bytes) {
  const s = sttServer();
  await s.ready;
  const dir = path.join(app.getPath('userData'), 'dyli-stt');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `voz-${Date.now()}.wav`);
  fs.writeFileSync(file, bytes);
  try {
    return await new Promise((resolve, reject) => {
      s.waiting.push({ resolve, reject });
      s.proc.stdin.write(`${file}\n`);
    });
  } finally {
    fs.rm(file, { force: true }, () => {});
  }
}

/* ---------------- Voz: ElevenLabs ---------------- */
// Voz tierna y cálida, de tono medio (el usuario: «menos agudas, pero que suenen tiernas»).
// El usuario: tierna pero con energía, de tono medio, y que no suene a niña. Dos descripciones distintas
// (cada una da 3 muestras) para tener 6 opciones variadas.
const VOICE_DESCRIPTIONS = [
  'An energetic, upbeat and friendly young adult voice with a medium pitch: bright, expressive and lively, with a smile ' +
    'in the voice, warm and tender at heart. Clearly an adult, never childish, girlish or squeaky. Confident and ' +
    'enthusiastic when explaining music, clear diction. Native Spanish speaker with a neutral Latin American accent.',
  'A lively, cheerful and charismatic young adult voice, medium to slightly low pitch, gender-neutral or youthful male ' +
    'leaning: playful energy and warmth, like an enthusiastic music teacher who loves his students. Not childish, not ' +
    'high-pitched. Clear diction. Native Spanish speaker with a neutral Latin American accent.',
];
const VOICE_DESCRIPTION = VOICE_DESCRIPTIONS[0];
const VOICE_SAMPLE =
  '¡Hola! Soy Dyli, tu compañero de música. ¿Sabes qué me encanta? Escuchar contigo una canción y descubrir en qué ' +
  'tono está, ayudarte a afinar la guitarra o explicarte por qué ese acorde suena tan bonito. ¡Venga, tocamos algo ' +
  'juntos! Yo marco el ritmo y tú pones la melodía.';

/** Lo que falla con ElevenLabs o Claude se apunta en dyli-errors.log (para revisarlo aunque se cierre la app). */
function logError(where, err) {
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'dyli-errors.log'), `${new Date().toISOString()} ${where}: ${String(err?.message ?? err)}
`);
  } catch {
    /* sin registro */
  }
}

// Planes de ElevenLabs con pocas peticiones simultáneas (Starter: 3): como mucho 2 a la vez desde Dyli, y si aun
// así responde «demasiadas a la vez» (429), se espera y se reintenta.
let elevenActive = 0;
const elevenQueue = [];
async function elevenSlot() {
  if (elevenActive < 2) {
    elevenActive++;
    return;
  }
  await new Promise((resolve) => elevenQueue.push(resolve));
  elevenActive++;
}
function elevenRelease() {
  elevenActive--;
  elevenQueue.shift()?.();
}
async function eleven(urlPath, init, key) {
  await elevenSlot();
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return await elevenOnce(urlPath, init, key);
      } catch (e) {
        if (e.status !== 429 || attempt >= 4) throw e;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
  } finally {
    elevenRelease();
  }
}
async function elevenOnce(urlPath, init, key) {
  const r = await fetch(`${ELEVEN}${urlPath}`, { ...init, headers: { 'xi-api-key': key, 'Content-Type': 'application/json', ...(init.headers || {}) } });
  if (!r.ok) {
    let detail = '';
    try {
      const j = await r.json();
      detail = (typeof j?.detail === 'string' ? j.detail : j?.detail?.message) || JSON.stringify(j).slice(0, 300);
    } catch {
      /* sin detalle */
    }
    const e = new Error(
      r.status === 401 && !/permission|missing/i.test(detail) ? 'La clave de ElevenLabs no es válida.' : `ElevenLabs (${r.status}): ${detail || 'error sin detalle'}`,
    );
    if (r.status !== 429) logError(urlPath.split('?')[0], e);
    e.status = r.status;
    throw e;
  }
  return r;
}

function registerAssistant() {
  ipcMain.handle('assistant:status', () => {
    const k = readKeys();
    return { anthropic: !!k.anthropic, eleven: !!k.eleven, voice: !!k.voiceId, encryption: safeStorage.isEncryptionAvailable() };
  });
  ipcMain.handle('assistant:set-keys', (_e, patch) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows no permite guardar claves cifradas en este equipo.');
    const k = readKeys();
    if (typeof patch?.anthropic === 'string') k.anthropic = patch.anthropic.trim();
    if (typeof patch?.eleven === 'string') {
      if (patch.eleven.trim() !== k.eleven) k.voiceId = '';
      k.eleven = patch.eleven.trim();
    }
    writeKeys(k);
    return { anthropic: !!k.anthropic, eleven: !!k.eleven, voice: !!k.voiceId };
  });

  // Conversación: un paso (una respuesta de Claude). El texto llega en trozos a la página mientras se escribe.
  ipcMain.handle('assistant:chat', async (event, requestId, messages) => {
    const k = readKeys();
    if (!k.anthropic) return { error: 'Falta la clave de Claude (Anthropic).', kind: 'nokey' };
    const c = client(k.anthropic);
    // Modo rápido (speed: 'fast'): el mismo modelo, hasta 2,5× más tokens por segundo (al doble de precio por
    // token; las respuestas de Dyli son cortas). Si el modo rápido no está disponible o se agota su límite, la
    // pregunta se repite a velocidad normal (solo si aún no se había enviado texto a la página).
    const run = async (fast) => {
      let sent = false;
      const stream = c.beta.messages.stream({
        model: MODEL,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low' },
        ...(fast ? { speed: 'fast' } : {}),
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
        tools: TOOLS,
        messages,
      });
      try {
        for await (const ev of stream) {
          if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta' && !event.sender.isDestroyed()) {
            sent = true;
            event.sender.send('assistant:delta', requestId, ev.delta.text);
          }
        }
      } catch (err) {
        err.dyliSent = sent;
        throw err;
      }
      return stream.finalMessage();
    };
    try {
      let final;
      try {
        final = await run(true);
      } catch (err) {
        const fastIssue = Anthropic && (err instanceof Anthropic.RateLimitError || err instanceof Anthropic.BadRequestError);
        if (!fastIssue || err.dyliSent) throw err;
        logError('chat (modo rápido, se repite a velocidad normal)', err);
        final = await run(false);
      }
      return { content: final.content, stop_reason: final.stop_reason };
    } catch (err) {
      if (Anthropic && err instanceof Anthropic.AuthenticationError) return { error: 'La clave de Claude no es válida.', kind: 'auth' };
      if (Anthropic && err instanceof Anthropic.RateLimitError) return { error: 'Demasiadas preguntas seguidas; espera un momento.', kind: 'rate' };
      if (Anthropic && err instanceof Anthropic.APIConnectionError) return { error: 'No hay conexión con Claude.', kind: 'net' };
      if (Anthropic && err instanceof Anthropic.APIError) return { error: `Claude respondió ${err.status ?? ''}: ${String(err.message).slice(0, 200)}`, kind: 'api' };
      logError('chat', err);
      return { error: String(err?.message ?? err).slice(0, 200), kind: 'other' };
    }
  });

  // Voz de una frase (MP3).
  ipcMain.handle('assistant:speak', async (_e, text) => {
    const k = readKeys();
    if (!k.eleven || !k.voiceId) return null;
    const r = await eleven(`/v1/text-to-speech/${encodeURIComponent(k.voiceId)}/stream?output_format=mp3_44100_128`, {
      method: 'POST',
      body: JSON.stringify({
        text: String(text).slice(0, 2000),
        model_id: TTS_MODEL,
        voice_settings: { stability: 0.42, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true, speed: 1.04 },
      }),
    }, k.eleven);
    return new Uint8Array(await r.arrayBuffer());
  });

  // Voz en streaming: cada trozo del MP3 se manda a la página en cuanto llega (empieza a sonar sin esperar al final).
  ipcMain.handle('assistant:speak-stream', async (event, reqId, text) => {
    // Nada que decir (solo signos o emojis): ElevenLabs respondía 400 «empty text».
    if (typeof text !== 'string' || !/[\p{L}\p{N}]/u.test(text)) {
      if (!event.sender.isDestroyed()) event.sender.send('assistant:audio-end', reqId);
      return false;
    }
    const k = readKeys();
    if (!k.eleven || !k.voiceId) return false;
    const send = (ch, ...args) => !event.sender.isDestroyed() && event.sender.send(ch, reqId, ...args);
    await elevenSlot();
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const r = await elevenOnce(`/v1/text-to-speech/${encodeURIComponent(k.voiceId)}/stream?output_format=mp3_44100_128`, {
            method: 'POST',
            body: JSON.stringify({
              text: String(text).slice(0, 2000),
              model_id: TTS_MODEL,
              voice_settings: { stability: 0.42, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true, speed: 1.04 },
            }),
          }, k.eleven);
          const reader = r.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value?.length) send('assistant:audio', new Uint8Array(value));
          }
          send('assistant:audio-end');
          return true;
        } catch (e) {
          if (e.status !== 429 || attempt >= 4) throw e;
          await new Promise((res) => setTimeout(res, 1200 * (attempt + 1)));
        }
      }
    } catch (e) {
      send('assistant:audio-end');
      logError('speak-stream', e);
      return false;
    } finally {
      elevenRelease();
    }
  });

  // Diseñar la voz de Dyli: varias muestras para elegir; luego se guarda la elegida.
  ipcMain.handle('assistant:design-voice', async () => {
    const k = readKeys();
    if (!k.eleven) throw new Error('Falta la clave de ElevenLabs.');
    // Las dos descripciones a la vez: 6 voces para elegir.
    const sets = [];
    for (const desc of VOICE_DESCRIPTIONS) {
      sets.push(
        await (async () => {
        const r = await eleven('/v1/text-to-voice/design?output_format=mp3_44100_128', {
          method: 'POST',
          body: JSON.stringify({ voice_description: desc, text: VOICE_SAMPLE, model_id: 'eleven_ttv_v3' }),
        }, k.eleven);
        const data = await r.json();
        return (data.previews || []).map((p) => ({ id: p.generated_voice_id, audio: new Uint8Array(Buffer.from(p.audio_base_64, 'base64')) }));
        })(),
      );
    }
    return sets.flat();
  });
  // Las voces de tu cuenta de ElevenLabs (las tuyas primero) y elegir una para Dyli.
  ipcMain.handle('assistant:my-voices', async () => {
    const k = readKeys();
    if (!k.eleven) throw new Error('Falta la clave de ElevenLabs.');
    const r = await eleven('/v1/voices', { method: 'GET' }, k.eleven);
    const data = await r.json();
    const mine = (data.voices || []).map((v) => ({ id: v.voice_id, name: v.name, category: v.category || '' }));
    mine.sort((a, b) => Number(b.category !== 'premade') - Number(a.category !== 'premade') || a.name.localeCompare(b.name));
    return { voices: mine, current: k.voiceId || null };
  });
  ipcMain.handle('assistant:use-voice', async (_e, voiceId) => {
    const k = readKeys();
    if (!k.eleven) throw new Error('Falta la clave de ElevenLabs.');
    const r = await eleven('/v1/voices', { method: 'GET' }, k.eleven);
    const data = await r.json();
    const v = (data.voices || []).find((x) => x.voice_id === String(voiceId));
    if (!v) throw new Error('Esa voz no está en tu cuenta.');
    k.voiceId = v.voice_id;
    writeKeys(k);
    return { id: v.voice_id, name: v.name };
  });
  ipcMain.handle('assistant:save-voice', async (_e, generatedId) => {
    const k = readKeys();
    if (!k.eleven) throw new Error('Falta la clave de ElevenLabs.');
    const r = await eleven('/v1/text-to-voice', {
      method: 'POST',
      body: JSON.stringify({ voice_name: 'Dyli (iMelody)', voice_description: VOICE_DESCRIPTION, generated_voice_id: String(generatedId) }),
    }, k.eleven);
    const data = await r.json();
    if (!data.voice_id) throw new Error('ElevenLabs no devolvió la voz.');
    k.voiceId = data.voice_id;
    writeKeys(k);
    return true;
  });

  // Oído: tu voz (WAV) a texto.
  ipcMain.handle('assistant:transcribe', async (_e, bytes) => {
    if (!(bytes instanceof Uint8Array) || bytes.length < 1000) return '';
    return transcribe(bytes);
  });
  // Precargar Whisper (al abrir la función de hablar) para que la primera frase no espere.
  ipcMain.handle('assistant:warm-ear', async () => {
    try {
      await sttServer().ready;
      return true;
    } catch {
      return false;
    }
  });
  // ¿Qué canción es? Trozos de audio (WAV; el primero, el que más se oye) → Shazam (song_id.py).
  ipcMain.handle('assistant:identify-song', async (_e, wavs) => {
    const list = (Array.isArray(wavs) ? wavs : []).filter((b) => b instanceof Uint8Array && b.length > 20000).slice(0, 3);
    if (!list.length) return { ok: false, error: 'no se oyó nada' };
    return identifySong(list);
  });
  app.on('before-quit', () => stt?.proc.kill());
}

/* ---------------- ¿Qué canción es? (Shazam, con la librería shazamio) ---------------- */
let shazamReady = null;
/** Instala shazamio la primera vez (en el Python de las herramientas). */
function ensureShazam() {
  shazamReady ??= T.runTool(T.PYTHON, ['-c', 'import shazamio'], { timeoutMs: 60 * 1000 })
    .catch(() => T.runTool(T.PYTHON, ['-m', 'pip', 'install', '--quiet', 'shazamio'], { timeoutMs: 10 * 60 * 1000 }))
    .catch((e) => {
      shazamReady = null;
      throw e;
    });
  return shazamReady;
}
async function identifySong(wavs) {
  const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'dyli-song-'));
  try {
    const files = wavs.map((b, i) => {
      const f = path.join(dir, `trozo-${i}.wav`);
      fs.writeFileSync(f, Buffer.from(b));
      return f;
    });
    await ensureShazam();
    const out = await T.runTool(T.PYTHON, ['-I', T.toolScript('song_id.py'), ...files], { timeoutMs: 45 * 1000 });
    const line = String(out ?? '').split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
    return line ? JSON.parse(line) : { ok: false, error: 'Shazam no respondió' };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 200) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { registerAssistant };
