import { useEffect, useMemo, useRef, useState } from 'react';
import { type LyricLine, type LyricsData, alignLyrics, fitOfficialLyrics, lyricsDataLines, lyricsWithChords, retimeLine } from '@imelody/core';
import { type OfficialLyricsRecord, desktop } from '../desktop';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** De dónde sale la letra que se ve. */
export type LyricsSource = 'official' | 'transcribed' | 'edited';

/**
 * Letra del vídeo. Se saca sola: la oficial (LRCLIB, por el título) y lo que oye Whisper en la voz.
 * Se ve la oficial con el texto exacto, puesta en el tiempo con lo que oyó Whisper; si no hay
 * oficial (o se elige), la transcrita; y si se corrigió a mano, la corregida (nunca se pisa).
 * Se comparte con la práctica de canto.
 */
export function useLyrics(id: string | null, enabled = true) {
  const bridge = desktop()?.media;
  const [transcribed, setTranscribed] = useState<LyricsData | null>(null);
  const [official, setOfficial] = useState<OfficialLyricsRecord | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const idRef = useRef(id);
  idRef.current = id;

  const create = async (force = false, language?: string, quiet = false) => {
    if (!id || !bridge?.lyrics) return;
    setError(null);
    setWorking(quiet ? 'Mejorando la letra con el modelo preciso…' : 'Preparando la letra…');
    try {
      const l = await bridge.lyrics(id, { create: true, force, language });
      const o = (await bridge.officialLyrics?.(id, { cachedOnly: true }).catch(() => null)) ?? null;
      if (idRef.current !== id) return;
      if (l) setTranscribed(l);
      if (o) setOfficial(o);
      if (!l?.segments.length && !o?.match) setError('No se entiende ninguna letra en la voz (¿es instrumental?) ni se encontró la oficial.');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (idRef.current === id) setWorking(null);
    }
  };
  const createRef = useRef(create);
  createRef.current = create;

  useEffect(() => {
    setTranscribed(null);
    setOfficial(null);
    setError(null);
    setWorking(null);
    if (!id || !bridge?.lyrics) return;
    let alive = true;
    void (async () => {
      const l = await bridge.lyrics!(id).catch(() => null);
      if (!alive) return;
      // Sin pedir la letra al analizar el vídeo: solo se enseña la que ya hubiera, no se saca nada.
      if (!enabled) {
        if (l) setTranscribed(l);
        const o = await bridge.officialLyrics?.(id, { cachedOnly: true }).catch(() => null);
        if (alive && o) setOfficial(o);
        return;
      }
      if (!l) {
        // Aún sin letra: se saca sola (oficial y transcrita), sin pulsar nada.
        void createRef.current(false);
        return;
      }
      setTranscribed(l);
      // Letra sacada con el modelo anterior (menos preciso, a veces en otro idioma): se rehace sola
      // con el preciso, salvo si se corrigió a mano. Mientras, se ve la que había.
      if (l.segments.length && l.model !== 'whisper-large-v3' && !l.edited) void createRef.current(true, undefined, true);
      // La oficial: la guardada o, si nunca se buscó (canciones de antes), se busca ahora.
      const o = await bridge.officialLyrics?.(id).catch(() => null);
      if (alive && o) setOfficial(o);
    })();
    const off = bridge.onLyricsProgress?.((p) => {
      if (!alive || (p.id && p.id !== id)) return;
      if (p.done) {
        // Terminó un trabajo de letra (p. ej. el que se lanza al acabar de separar): se recarga.
        setWorking(null);
        void bridge.lyrics!(id).then((l) => alive && l && setTranscribed(l)).catch(() => {});
        void bridge.officialLyrics?.(id, { cachedOnly: true }).then((o) => alive && o && setOfficial(o)).catch(() => {});
      } else if (p.message) setWorking(p.message);
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [id, bridge, enabled]);

  const save = async (next: LyricsData) => {
    setTranscribed({ ...next, edited: true });
    if (id && bridge?.saveLyrics) await bridge.saveLyrics(id, next).catch(() => {});
  };

  /** La oficial con el texto exacto, en el tiempo de lo que oyó Whisper (o repartida en sus líneas si aún no). */
  const officialData = useMemo<LyricsData | null>(() => {
    const m = official?.match;
    if (!m) return null;
    const heard = transcribed?.edited ? [] : (transcribed?.segments ?? []).flatMap((s) => s.words);
    const segments = fitOfficialLyrics(m, heard, official?.duration ? { duration: official.duration } : {});
    return segments.length ? { model: 'lrclib', language: transcribed?.language ?? null, segments, source: 'lrclib' } : null;
  }, [official, transcribed]);

  const source: LyricsSource | null = transcribed?.edited
    ? 'edited'
    : officialData && official?.use !== 'transcribed'
      ? 'official'
      : transcribed?.segments.length
        ? 'transcribed'
        : officialData
          ? 'official'
          : null;
  const lyrics = source === 'edited' || source === 'transcribed' ? transcribed : source === 'official' ? officialData : null;

  /** Ver la oficial o la transcrita (se recuerda por canción). */
  const choose = async (use: 'official' | 'transcribed') => {
    setOfficial((o) => (o ? { ...o, use } : o));
    if (id) await bridge?.officialLyrics?.(id, { use }).catch(() => {});
  };

  /** «Buscar otra»: con el artista y la canción que escribe el usuario. Devuelve si la encontró. */
  const searchOfficial = async (artist: string, track: string): Promise<boolean> => {
    if (!id || !bridge?.officialLyrics) return false;
    const o = await bridge.officialLyrics(id, { artist, track });
    if (!o || o.notFound) return false;
    setOfficial(o);
    return true;
  };

  return {
    lyrics,
    source,
    official,
    hasTranscription: !!transcribed?.segments.length && !transcribed.edited,
    working,
    error,
    create,
    save,
    choose,
    searchOfficial,
    canSearch: !!bridge?.officialLyrics,
    available: !!bridge?.lyrics,
  };
}

/**
 * La letra con los acordes encima, a la par del vídeo: la línea que suena se resalta y la vista la
 * sigue; clic en una línea para ir a ese momento. Se puede corregir línea a línea.
 */
export function LyricsChords({
  lyricsState,
  chords,
  position,
  onSeek,
  shapeOf = (s) => s,
}: {
  lyricsState: ReturnType<typeof useLyrics>;
  chords: { start: number; end: number; symbol: string }[];
  position: number;
  onSeek: (t: number) => void;
  /** Cómo se escribe cada acorde (formas con cejilla, si está puesta). */
  shapeOf?: (symbol: string) => string;
}) {
  const { lyrics, working, error, create, save, source, official, hasTranscription, choose, searchOfficial, canSearch } = lyricsState;
  const lines = useMemo(() => (lyrics ? lyricsDataLines(lyrics) : []), [lyrics]);
  /** «Buscar otra»: artista y canción a mano, o null si no se está buscando. */
  const [search, setSearch] = useState<{ artist: string; track: string; busy: boolean; message: string | null } | null>(null);
  const openSearch = () => {
    const m = official?.match;
    const q = official?.query;
    setSearch({ artist: m?.artistName ?? q?.artist ?? '', track: m?.trackName ?? q?.track ?? q?.q ?? '', busy: false, message: null });
  };
  const runSearch = async () => {
    if (!search || !search.track.trim()) return;
    setSearch({ ...search, busy: true, message: null });
    try {
      const found = await searchOfficial(search.artist.trim(), search.track.trim());
      setSearch(found ? null : { ...search, busy: false, message: 'No se encontró en LRCLIB. Revisa cómo se escriben el artista y la canción.' });
    } catch (e) {
      setSearch({ ...search, busy: false, message: e instanceof Error ? e.message : String(e) });
    }
  };
  const searchForm = search && (
    <div className="row lyrics-search" style={{ gap: 6, alignItems: 'flex-end', flexWrap: 'wrap', margin: '6px 0' }}>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span className="field-label">Artista</span>
        <input value={search.artist} onChange={(e) => setSearch({ ...search, artist: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && void runSearch()} />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span className="field-label">Canción</span>
        <input value={search.track} autoFocus onChange={(e) => setSearch({ ...search, track: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && void runSearch()} />
      </label>
      <button className="btn small primary" disabled={search.busy || !search.track.trim()} onClick={() => void runSearch()}>{search.busy ? 'Buscando…' : 'Buscar'}</button>
      <button className="btn ghost small" onClick={() => setSearch(null)}>Cancelar</button>
      {search.message && <p className="notice-warn" style={{ flexBasis: '100%', margin: 0 }}>{search.message}</p>}
    </div>
  );
  const rows = useMemo(() => lyricsWithChords(lines, chords), [lines, chords]);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [follow, setFollow] = useState(true);
  /** Edición de la letra entera (o pegar una): el texto, o null si no se está editando. */
  const [fullDraft, setFullDraft] = useState<string | null>(null);
  const [language, setLanguage] = useState('auto');
  const boxRef = useRef<HTMLDivElement>(null);
  // La fila que suena: la última que ya ha empezado. En los huecos entre frases se queda la última
  // (la vista no se queda «parada» ni salta atrás).
  let currentIdx = -1;
  rows.forEach((r, i) => {
    if (position >= r.start - 0.2) currentIdx = i;
  });
  // El acorde que suena ahora (solo ese se resalta).
  const sounding = chords.find((c) => position >= c.start && position < c.end) ?? null;

  // La vista sigue a la línea que suena (dentro de su caja, sin mover la página).
  useEffect(() => {
    if (!follow || currentIdx < 0) return;
    const box = boxRef.current;
    const el = box?.querySelector<HTMLElement>(`[data-row="${currentIdx}"]`);
    if (box && el) box.scrollTo({ top: el.offsetTop - box.clientHeight / 3, behavior: 'smooth' });
  }, [currentIdx, follow]);

  if (!lyrics) {
    return (
      <div className="lyrics-empty">
        <p className="muted" style={{ margin: 0 }}>{working ?? (error ? '' : 'Preparando la letra…')}</p>
        {error && (
          <>
            <p className="notice-warn">{error}</p>
            <div className="row" style={{ gap: 6 }}>
              <button className="btn small" onClick={() => void create(true)}>Volver a intentarlo</button>
              {canSearch && <button className="btn ghost small" onClick={openSearch}>Buscar la letra oficial</button>}
            </div>
          </>
        )}
        {searchForm}
        <p className="muted" style={{ fontSize: 12 }}>
          La letra oficial se busca en LRCLIB con el título del vídeo; lo que se canta se escucha con Whisper en tu
          ordenador (la primera vez se descarga el modelo, unos 1,5 GB) para poner cada palabra en su momento.
        </p>
      </div>
    );
  }

  const doubtful = lines.reduce((n, l) => n + l.words.filter((w) => (w.prob ?? 1) < 0.5).length, 0);
  const precise = source !== 'transcribed' || lyrics.model === 'whisper-large-v3';
  const match = official?.match;
  const sourceLabel =
    source === 'official'
      ? 'Letra oficial · LRCLIB'
      : source === 'edited'
        ? 'Corregida a mano'
        : 'Transcrita de la voz';
  const saveFull = () => {
    if (fullDraft === null) return;
    // Lo escrito se pone en el tiempo de la canción alineándolo con lo que se oyó.
    const heard = (lyrics.segments ?? []).flatMap((sg) => sg.words);
    const segments = alignLyrics(heard, fullDraft);
    if (segments.length) void save({ ...lyrics, segments });
    setFullDraft(null);
  };

  if (fullDraft !== null) {
    return (
      <div>
        <p className="muted" style={{ margin: '0 0 6px', fontSize: 13 }}>
          Corrige lo que haga falta o pega la letra entera: un renglón por línea. Al guardar, cada palabra se coloca en
          su momento de la canción comparándola con lo que se oyó, así que el karaoke sigue sincronizado.
        </p>
        <textarea className="lyrics-full-edit" value={fullDraft} onChange={(e) => setFullDraft(e.target.value)} spellCheck autoFocus />
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <button className="btn small primary" onClick={saveFull}>Guardar la letra</button>
          <button className="btn ghost small" onClick={() => setFullDraft(null)}>Cancelar</button>
        </div>
      </div>
    );
  }

  const lineOfRow = (r: number) => rows.slice(0, r).filter((x) => x.kind === 'lyric').length;
  const saveLine = (r: number) => {
    const li = lineOfRow(r);
    const line = lines[li];
    if (!line) return;
    const fixed: LyricLine = retimeLine(line, draft);
    const nextLines = lines.map((l, i) => (i === li ? fixed : l));
    void save({ ...lyrics, segments: nextLines.map((l) => ({ start: l.start, end: l.end, text: l.words.map((w) => w.word).join(' '), words: l.words })) });
    setEditing(null);
  };

  return (
    <div className="lyrics-panel">
      <div className="row" style={{ gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <label className="muted" style={{ fontSize: 13 }}>
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Seguir la canción
        </label>
        <span className="muted" style={{ fontSize: 12 }} title={source === 'official' && match ? `${match.artistName ?? ''} - ${match.trackName ?? ''}${match.albumName ? ` (${match.albumName})` : ''}` : undefined}>
          {sourceLabel}
          {source === 'transcribed' && doubtful ? ` · ${doubtful} palabra${doubtful > 1 ? 's' : ''} dudosa${doubtful > 1 ? 's' : ''} (subrayadas): revísalas` : ''}
        </span>
        {source === 'official' && hasTranscription && (
          <button className="btn ghost small" onClick={() => void choose('transcribed')} title="Ver lo que se oye en la voz en lugar de la letra oficial">Ver la transcrita</button>
        )}
        {source === 'transcribed' && match && (
          <button className="btn ghost small" onClick={() => void choose('official')} title={`Letra oficial de ${match.artistName ?? ''} - ${match.trackName ?? ''}`}>Usar la oficial</button>
        )}
        {canSearch && source !== 'edited' && !search && (
          <button className="btn ghost small" onClick={openSearch} title={match ? 'Si la letra oficial es de otra canción, búscala con el artista y el título' : 'Buscar la letra oficial con el artista y el título'}>
            {match ? 'Buscar otra' : 'Buscar la oficial'}
          </button>
        )}
        <div className="spacer" />
        <button className="btn ghost small" onClick={() => setFullDraft(lines.map((l) => l.words.map((w) => w.word).join(' ')).join('\n'))} title="Corregir la letra entera o pegar la tuya">Editar la letra</button>
        {working ? (
          <span className="muted">{working}</span>
        ) : null}
        {!working && (
          <select className="video-mini-select" value={language} onChange={(e) => setLanguage(e.target.value)} title="Idioma en que se canta (si se equivoca de idioma, elígelo y vuelve a sacarla)" aria-label="Idioma de la letra">
            <option value="auto">Idioma: automático</option>
            <option value="es">Español</option>
            <option value="en">Inglés</option>
            <option value="pt">Portugués</option>
            <option value="it">Italiano</option>
            <option value="fr">Francés</option>
            <option value="ja">Japonés</option>
            <option value="ko">Coreano</option>
          </select>
        )}
        {working ? null : !precise && !lyrics.edited ? (
          <button className="btn small" onClick={() => void create(true, language === 'auto' ? undefined : language)} title="Volver a escuchar la voz con el modelo más preciso (large-v3)">Mejorar la letra</button>
        ) : (
          <button className="btn ghost small" onClick={() => void create(true, language === 'auto' ? undefined : language)} title="Volver a escuchar la voz (se pierden las correcciones)">↻ Volver a sacarla</button>
        )}
      </div>
      {searchForm}
      {error && <p className="notice-warn">{error}</p>}
      <div className="lyrics-box" ref={boxRef}>
        {rows.map((row, r) => {
          const now = r === currentIdx;
          if (row.kind === 'chords') {
            return (
              <div key={r} data-row={r} className={`lyrics-row lyrics-inst ${now ? 'now' : ''}`} onClick={() => onSeek(row.start)}>
                <span className="lyrics-time">{fmt(row.start)}</span>
                {row.chords.map((c, k) => (
                  <span key={k} className={`lyrics-chord-only ${sounding && Math.abs(sounding.start - c.start) < 0.01 ? 'now' : ''}`} onClick={(e) => {
                    e.stopPropagation();
                    onSeek(c.start);
                  }}>{shapeOf(c.symbol)}</span>
                ))}
              </div>
            );
          }
          if (editing === r) {
            return (
              <div key={r} data-row={r} className="lyrics-row now">
                <input className="lyrics-edit" value={draft} autoFocus onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => {
                  if (e.key === 'Enter') saveLine(r);
                  if (e.key === 'Escape') setEditing(null);
                }} />
                <button className="btn small" onClick={() => saveLine(r)}>Guardar</button>
                <button className="btn ghost small" onClick={() => setEditing(null)}>Cancelar</button>
              </div>
            );
          }
          return (
            <div key={r} data-row={r} className={`lyrics-row ${now ? 'now' : ''}`} onClick={() => onSeek(row.start)}>
              <span className="lyrics-time">{fmt(row.start)}</span>
              <span className="lyrics-words">
                {row.words.map((w, k) => (
                  <span key={k} className={`lyrics-word ${now && position >= w.start ? 'sung' : ''} ${(w.prob ?? 1) < 0.5 ? 'doubt' : ''}`} title={(w.prob ?? 1) < 0.5 ? 'Puede estar mal: corrígela con el lápiz de la línea' : undefined}>
                    <span className={`lyrics-chord ${w.chord && sounding && w.chordStart !== undefined && Math.abs(sounding.start - w.chordStart) < 0.01 ? 'now' : ''}`}>{w.chord ? shapeOf(w.chord) : ' '}</span>
                    <span>{w.text}</span>
                  </span>
                ))}
              </span>
              <button className="btn ghost small lyrics-fix" title="Corregir esta línea" onClick={(e) => {
                e.stopPropagation();
                setDraft(row.words.map((w) => w.text).join(' '));
                setEditing(r);
              }} aria-label="Corregir esta línea">
                <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" d="M4 20h4L19 9l-4-4L4 16v4Zm9-13 4 4" /></svg>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
