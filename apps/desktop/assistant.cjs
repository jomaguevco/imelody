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

const { MODEL, TTS_MODEL, VOICE_SETTINGS, SYSTEM, TOOLS, VOICE_DESCRIPTIONS, VOICE_DESCRIPTION, VOICE_SAMPLE } = require('./dyliBrain.cjs');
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
        voice_settings: VOICE_SETTINGS,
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
              voice_settings: VOICE_SETTINGS,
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
