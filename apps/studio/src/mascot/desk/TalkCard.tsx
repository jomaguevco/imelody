/**
 * Tarjeta «Hablar con Dyli»: el botón para preguntarle con la voz (o un cuadro para escribir), lo que oyó y lo
 * que responde. Si faltan las claves, primero las pide (se guardan cifradas en el proceso principal) y ayuda a
 * crear su voz con ElevenLabs (varias muestras para elegir).
 */
import { useEffect, useState } from 'react';
import { assistantBridge, type useAssistant } from './useAssistant';

type Assistant = ReturnType<typeof useAssistant>;

/** El mensaje de verdad, sin el «Error invoking remote method…» que añade Electron. */
const clean = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : fallback;

let previewCtx: AudioContext | null = null;
let previewSrc: AudioBufferSourceNode | null = null;
/** Para la muestra que esté sonando. */
function stopPreview() {
  try {
    previewSrc?.stop();
  } catch {
    /* ya parada */
  }
  previewSrc = null;
}
/** Suena una muestra (y se calla la anterior: no se pisan). */
async function playPreview(bytes: Uint8Array, onEnd?: () => void) {
  stopPreview();
  previewCtx ??= new AudioContext();
  const buf = await previewCtx.decodeAudioData(bytes.slice().buffer);
  stopPreview();
  const src = previewCtx.createBufferSource();
  src.buffer = buf;
  src.connect(previewCtx.destination);
  src.onended = () => {
    if (previewSrc === src) previewSrc = null;
    onEnd?.();
  };
  previewSrc = src;
  src.start();
}

/** Elegir una voz que ya tienes en tu cuenta de ElevenLabs (creada allí o guardada antes). */
function VoicePicker({ a }: { a: Assistant }) {
  const [list, setList] = useState<{ id: string; name: string; category: string }[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    void assistantBridge()
      ?.myVoices()
      .then((r) => {
        setList(r.voices);
        setCurrent(r.current);
      })
      .catch((e) => setMsg(clean(e, 'No pude leer tus voces.')));
  }, []);
  if (!list) return msg ? <p className="dyli-warn">{msg}</p> : <p className="dyli-hint">Leyendo tus voces…</p>;
  return (
    <label className="dyli-voicepick">
      Voz de Dyli (de tu cuenta de ElevenLabs)
      <select
        value={current ?? ''}
        onChange={async (e) => {
          const id = e.target.value;
          if (!id) return;
          try {
            const v = await assistantBridge()!.useVoice(id);
            setCurrent(v.id);
            setMsg(`Ahora Lyra habla con la voz «${v.name}».`);
            await a.refresh();
          } catch (err) {
            setMsg(clean(err, 'No pude usar esa voz.'));
          }
        }}
      >
        <option value="">— elige una voz —</option>
        {list.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
            {v.category === 'premade' ? ' (de ElevenLabs)' : ''}
          </option>
        ))}
      </select>
      {msg && <small>{msg}</small>}
    </label>
  );
}

export function TalkCard({ a, wake }: { a: Assistant; wake?: { on: boolean; set: (on: boolean) => void; listening: boolean } }) {
  const [setup, setSetup] = useState(false);
  const [claudeKey, setClaudeKey] = useState('');
  const [elevenKey, setElevenKey] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [previews, setPreviews] = useState<{ id: string; audio: Uint8Array }[] | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const play = (p: { id: string; audio: Uint8Array }) => {
    if (playing === p.id) {
      stopPreview();
      setPlaying(null);
      return;
    }
    setPlaying(p.id);
    void playPreview(p.audio, () => setPlaying((cur) => (cur === p.id ? null : cur)));
  };
  useEffect(() => () => stopPreview(), []);
  const st = a.status;

  const saveKeys = async () => {
    const b = assistantBridge();
    if (!b) return;
    setBusy('Guardando…');
    try {
      await b.setKeys({ ...(claudeKey ? { anthropic: claudeKey } : {}), ...(elevenKey ? { eleven: elevenKey } : {}) });
      setClaudeKey('');
      setElevenKey('');
      await a.refresh();
      setSetup(false);
    } catch (e) {
      a.setError(clean(e, 'No pude guardar las claves.'));
    } finally {
      setBusy(null);
    }
  };
  const design = async () => {
    const b = assistantBridge();
    if (!b) return;
    stopPreview();
    setPlaying(null);
    setBusy('Creando 6 voces para Lyra (unos segundos)…');
    try {
      const p = await b.designVoice();
      setPreviews(p);
      if (p[0]) play(p[0]);
    } catch (e) {
      a.setError(clean(e, 'No pude crear la voz.'));
    } finally {
      setBusy(null);
    }
  };
  const choose = async (id: string) => {
    const b = assistantBridge();
    if (!b) return;
    stopPreview();
    setPlaying(null);
    setBusy('Guardando su voz…');
    try {
      await b.saveVoice(id);
      setPreviews(null);
      await a.refresh();
    } catch (e) {
      a.setError(clean(e, 'No pude guardar la voz.'));
    } finally {
      setBusy(null);
    }
  };

  if (!st) return <p className="dyli-hint">Cargando…</p>;
  if (setup || !st.anthropic) {
    return (
      <div className="dyli-setup">
        <p className="dyli-hint">
          Para conversar, Dyli usa Claude (su cerebro) y ElevenLabs (su voz). Pega tus claves: se guardan cifradas en este ordenador y nunca se muestran.
        </p>
        <label>
          Clave de Claude (console.anthropic.com){st.anthropic ? ' · guardada' : ''}
          <input type="password" autoComplete="off" value={claudeKey} onChange={(e) => setClaudeKey(e.target.value)} placeholder={st.anthropic ? '•••••• (déjala vacía para no cambiarla)' : 'sk-ant-…'} />
        </label>
        <label>
          Clave de ElevenLabs (elevenlabs.io){st.eleven ? ' · guardada' : ''}
          <input type="password" autoComplete="off" value={elevenKey} onChange={(e) => setElevenKey(e.target.value)} placeholder={st.eleven ? '•••••• (déjala vacía para no cambiarla)' : 'opcional: sin ella responde por escrito'} />
        </label>
        {st.eleven && <VoicePicker a={a} />}
        <div className="dyli-actions">
          <button className="dyli-btn" disabled={!!busy || (!claudeKey && !elevenKey)} onClick={() => void saveKeys()}>Guardar</button>
          {st.anthropic && <button className="dyli-btn ghost narrow" onClick={() => setSetup(false)}>Volver</button>}
        </div>
        {busy && <p className="dyli-hint">{busy}</p>}
        {a.error && <p className="dyli-warn">{a.error}</p>}
      </div>
    );
  }
  if (st.eleven && !st.voice) {
    return (
      <div className="dyli-setup">
        <VoicePicker a={a} />
        <p className="dyli-hint">O crea una nueva: creo varias con ElevenLabs (tiernas y cálidas) y eliges la que más te guste; si ninguna te convence, pide otras.</p>
        {!previews ? (
          <button className="dyli-btn" disabled={!!busy} onClick={() => void design()}>Crear la voz de Lyra</button>
        ) : (
          <div className="dyli-voices">
            {previews.map((p, i) => (
              <div key={p.id}>
                <button className={`dyli-btn ghost ${playing === p.id ? 'on' : ''}`} onClick={() => play(p)}>{playing === p.id ? '■' : '▶'} Voz {i + 1}</button>
                <button className="dyli-btn narrow" disabled={!!busy} onClick={() => void choose(p.id)}>Elegir</button>
              </div>
            ))}
            <button className="dyli-link" onClick={() => void design()}>Otras voces</button>
          </div>
        )}
        {busy && <p className="dyli-hint">{busy}</p>}
        {a.error && <p className="dyli-warn">{a.error}</p>}
      </div>
    );
  }

  const label =
    a.phase === 'listening' ? 'Te escucho… (pulsa para terminar)' : a.phase === 'transcribing' ? 'Entendiendo…' : a.phase === 'thinking' ? 'Pensando…' : a.phase === 'speaking' ? 'Hablando… (pulsa para callar)' : 'Pulsa y pregúntame';
  const onMic = () => {
    if (a.phase === 'listening') a.finishListening();
    else if (a.phase === 'idle') void a.listen();
    else a.stop();
  };
  return (
    <div className="dyli-talk">
      <button className={`dyli-mic ${a.phase}`} onClick={onMic} style={{ '--lv': a.level } as React.CSSProperties}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3" />
        </svg>
        <span>{label}</span>
      </button>
      {a.heard && <p className="dyli-said"><b>Tú:</b> {a.heard}</p>}
      {a.reply && <p className="dyli-reply">{a.reply}</p>}
      {a.error && <p className="dyli-warn">{a.error}</p>}
      <form
        className="dyli-type"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim()) {
            void a.ask(typed.trim());
            setTyped('');
          }
        }}
      >
        <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="…o escríbeme aquí" />
      </form>
      {wake && (
        <label className="dyli-check">
          <input type="checkbox" checked={wake.on} onChange={(e) => wake.set(e.target.checked)} />
          Escuchar «Hola, Dyli» siempre {wake.on && <span className={`dyli-wake ${wake.listening ? 'on' : ''}`}>{wake.listening ? '· atento' : '· preparando…'}</span>}
        </label>
      )}
      <div className="dyli-talk-foot">
        <small>Di «Hola, Lyra», mantenlo pulsado o Ctrl+Alt+D{!st.voice ? ' · sin voz: añade la clave de ElevenLabs' : ''}</small>
        <button className="dyli-link" onClick={() => setSetup(true)}>Claves</button>
      </div>
    </div>
  );
}
