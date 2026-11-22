/**
 * Descargar partituras, tablaturas y letras con acordes, y guardarlas en la biblioteca de siempre:
 * las partituras en «Partituras» (se convierten solas), las tablaturas en «Mis tablaturas» y las
 * letras con acordes en «Canciones con acordes».
 *
 * Fuentes con descarga directa: Mutopia (dominio público / CC) y el corpus de music21 (sin
 * internet) para partituras; LRCLIB para letras; y cualquier enlace o archivo (PDF, MusicXML, MIDI,
 * Guitar Pro 3-5, ChordPro o texto, o una página con la tablatura o el cifrado en texto). Los sitios
 * que piden cuenta o CAPTCHA se abren en el navegador.
 */
import { useMemo, useState } from 'react';
import {
  type ChordSheet,
  type TabColumn,
  TUNINGS,
  chordSheetChordCount,
  chordSheetToChordPro,
  chordSheetToText,
  parseChordSheet,
  parseTabText,
  transposeSymbol,
  tuningById,
} from '@imelody/core';
import { type BrowserSearchSite, type FetchedItem, type GpTrack, type ScoreMeta, type ScoreResult, desktop } from '../desktop';
import { songFromSheet, upsertUserSong } from '../userSongs';
import { type SavedTab, addSavedTab } from './TabsPanel';
import { ChordSheetView } from './ChordSheetView';

type Kind = 'scores' | 'tabs' | 'sheets';
const KINDS: { id: Kind; label: string; hint: string }[] = [
  { id: 'scores', label: 'Partituras', hint: 'PDF, MusicXML o MIDI de obras libres' },
  { id: 'tabs', label: 'Tablaturas', hint: 'Guitar Pro o texto' },
  { id: 'sheets', label: 'Letras con acordes', hint: 'ChordPro o cifrado en texto' },
];

const SITES: Record<Kind, { id: BrowserSearchSite; label: string }[]> = {
  scores: [
    { id: 'imslp', label: 'IMSLP' },
    { id: 'musescore', label: 'MuseScore' },
    { id: 'cpdl', label: 'CPDL (coro)' },
  ],
  tabs: [
    { id: 'songsterr', label: 'Songsterr' },
    { id: 'ultimateguitar', label: 'Ultimate Guitar' },
  ],
  sheets: [
    { id: 'lacuerda', label: 'LaCuerda' },
    { id: 'cifraclub', label: 'Cifra Club' },
    { id: 'ultimateguitar', label: 'Ultimate Guitar' },
  ],
};

const FORMAT_LABEL: Record<string, { label: string; hint: string }> = {
  midi: { label: 'MIDI', hint: 'Notas y ritmo exactos de la partitura (recomendado para tocar)' },
  pdf: { label: 'PDF', hint: 'La partitura impresa; se lee con Audiveris (puede tener errores)' },
  musicxml: { label: 'MusicXML', hint: 'Partitura exacta' },
};

const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

/* ---------------- Tablaturas: de Guitar Pro o de texto a «Mis tablaturas» ---------------- */

/** Una pista de Guitar Pro como tablatura: con sus trastes exactos si su afinación es una de las conocidas. */
function gpTrackToTab(track: GpTrack, title: string, tempo: number): Omit<SavedTab, 'id' | 'saved'> {
  const n = track.tuning.length;
  const exact = TUNINGS.find((t) => t.strings.length === n && t.strings.every((m, i) => m === track.tuning[i]));
  const bassLike = (track.tuning[0] ?? 40) < 36;
  const tuning = exact ?? TUNINGS.find((t) => t.strings.length === n && (bassLike ? t.instrument === 'bass' : t.instrument !== 'bass')) ?? TUNINGS[0]!;
  const byStart = new Map<number, GpTrack['notes']>();
  for (const note of track.notes) byStart.set(note[0], [...(byStart.get(note[0]) ?? []), note]);
  const columns: TabColumn[] = [...byStart.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start, notes]) => {
      const positions = notes.map(([, , string, fret]) => ({ string, fret, midi: track.tuning[string]! + fret }));
      return { start, duration: Math.max(...notes.map((x) => x[1])), midis: positions.map((p) => p.midi + track.capo), positions, missing: [] };
    });
  return {
    title,
    events: columns.map(({ start, duration, midis }) => ({ start, duration, midis })),
    beats: track.beats || 4,
    tempo: Math.round(tempo) || 90,
    tuningId: tuning.id,
    capo: track.capo,
    // Los trastes de Guitar Pro tal cual (solo si la afinación coincide: si no, se digita sola).
    ...(exact ? { fixed: columns } : {}),
  };
}

function textToTab(text: string, title: string): Omit<SavedTab, 'id' | 'saved'> {
  const parsed = parseTabText(text);
  return {
    title,
    events: parsed.columns.map(({ start, duration, midis }) => ({ start, duration, midis })),
    beats: 4,
    tempo: 80,
    tuningId: parsed.tuning.id,
    capo: 0,
    fixed: parsed.columns,
  };
}

/** ¿El texto es más tablatura que cifrado? (las webs de cifrados meten a veces un riff en TAB). */
function looksLikeTab(text: string): boolean {
  let tab = 0;
  try {
    tab = parseTabText(text).measures;
  } catch {
    return false;
  }
  const chords = chordSheetChordCount(parseChordSheet(text));
  return tab >= 2 && chords < tab * 2;
}

const cleanTitle = (t: string) => t.replace(/\s*[|·–—-]\s*(?:acordes|chords|tabs?|tablatura|cifra|letra|lyrics).*$/i, '').replace(/\s+/g, ' ').trim();

export function DownloadPanel({ onOpenScore, onOpenSong, onOpenTabs }: { onOpenScore: (id: string) => void; onOpenSong: (id: string) => void; onOpenTabs: () => void }) {
  const dl = desktop()?.downloads;
  const [kind, setKind] = useState<Kind>('scores');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; action?: { label: string; run: () => void } } | null>(null);
  const [url, setUrl] = useState('');
  const [links, setLinks] = useState<{ url: string; label: string; ext: string }[]>([]);

  // Partituras
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ScoreResult[]>([]);
  const [searched, setSearched] = useState('');
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [got, setGot] = useState<Record<string, ScoreMeta>>({});

  // Tablaturas
  const [tabText, setTabText] = useState('');
  const [tabTitle, setTabTitle] = useState('');
  const [gp, setGp] = useState<{ title: string; artist: string; tempo: number; tracks: GpTrack[] } | null>(null);

  // Letras con acordes
  const [sheetText, setSheetText] = useState('');
  const [sheetTitle, setSheetTitle] = useState('');
  const [sheetArtist, setSheetArtist] = useState('');
  const [sheetFrom, setSheetFrom] = useState<string | undefined>();
  const [semis, setSemis] = useState(0);
  const sheet: ChordSheet | null = useMemo(() => (sheetText.trim() ? parseChordSheet(sheetText) : null), [sheetText]);
  const sheetChords = sheet ? chordSheetChordCount(sheet) : 0;

  const tabPreview = useMemo(() => {
    if (!tabText.trim()) return null;
    try {
      const p = parseTabText(tabText);
      return { ok: true as const, text: `${p.measures} compases · ${p.columns.length} notas o acordes · ${tuningById(p.tuning.id).label}` };
    } catch (e) {
      return { ok: false as const, text: errText(e) };
    }
  }, [tabText]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  if (!dl) {
    return (
      <div className="panel">
        <h2>Descargar</h2>
        <p className="hint">Las descargas funcionan en la app de escritorio de iMelody.</p>
      </div>
    );
  }

  /* ---------- Lo que llega de un enlace o un archivo: cada cosa a su sitio ---------- */
  const scoreSaved = (meta: ScoreMeta) => {
    setKind('scores');
    setNotice({ text: `«${meta.title}» está en tu biblioteca de partituras${meta.status === 'ready' ? '' : ' (se está preparando)'}.`, action: { label: 'Abrir', run: () => onOpenScore(meta.id) } });
  };
  const receive = (item: FetchedItem | null, from?: string) => {
    if (!item) return;
    setLinks([]);
    if (item.kind === 'score') return scoreSaved(item.meta);
    if (item.kind === 'gp') {
      setKind('tabs');
      setGp(item.gp);
      setTabText('');
      setTabTitle([item.gp.title || item.title, item.gp.artist].filter(Boolean).join(' - '));
      return;
    }
    const text = item.text ?? '';
    if (item.kind === 'page') setLinks(item.links);
    if (!text.trim()) {
      setNotice({ text: item.kind === 'page' && item.links.length ? 'En esa página no hay tablatura ni cifrado en texto, pero enlaza a estos archivos:' : 'En esa página no encontré ninguna tablatura, cifrado ni archivo de partitura. Si la ves en el navegador, cópiala y pégala aquí.' });
      return;
    }
    const title = cleanTitle(item.title);
    if (looksLikeTab(text)) {
      setKind('tabs');
      setGp(null);
      setTabText(text);
      setTabTitle(title);
    } else {
      setKind('sheets');
      const parsed = parseChordSheet(text);
      setSheetText(text);
      setSheetTitle(parsed.title ?? (title.split(/\s+[-–—]\s+/)[0] || title));
      setSheetArtist(parsed.artist ?? title.split(/\s+[-–—]\s+/)[1] ?? '');
      setSheetFrom(from);
      setSemis(0);
    }
  };
  const fetchUrl = (u = url) => run('link', async () => receive(await dl.fetchUrl(u.trim()), u.trim()));
  const pickFile = () => run('file', async () => receive(await dl.pickFile()));

  /* ---------- Partituras ---------- */
  const search = (p = 0) =>
    run('search', async () => {
      const r = await dl.searchScores(query.trim(), p);
      setResults((prev) => (p ? [...prev, ...r.results] : r.results));
      setMore(r.more);
      setPage(p);
      setSearched(query.trim());
      if (r.errors.length && !r.results.length) setError(r.errors.join(' · '));
    });
  const keyOf = (r: ScoreResult, format: string) => `${r.source}|${r.page ?? r.path}|${r.number ?? ''}|${format}`;
  const getScore = (r: ScoreResult, f: ScoreResult['formats'][number]) =>
    run(keyOf(r, f.format), async () => {
      const meta = await dl.getScore({ ...r, format: f.format, url: f.url });
      setGot((g) => ({ ...g, [keyOf(r, f.format)]: meta }));
      scoreSaved(meta);
    });

  /* ---------- Guardar ---------- */
  const saveTab = (tab: Omit<SavedTab, 'id' | 'saved'>) => {
    addSavedTab(tab);
    setNotice({ text: `«${tab.title}» está en «Mis tablaturas» (${tuningById(tab.tuningId).label}${tab.capo ? `, cejilla en el ${tab.capo}` : ''}).`, action: { label: 'Ir a Tablaturas', run: onOpenTabs } });
  };
  const saveSheet = () => {
    if (!sheet) return;
    // Se guarda en el tono elegido.
    const shift = (s: string) => (semis ? transposeSymbol(s, semis) : s);
    const shifted: ChordSheet = {
      ...sheet,
      key: sheet.key ? shift(sheet.key) : sheet.key,
      sections: sheet.sections.map((sec) => ({ ...sec, lines: sec.lines.map((l) => ({ ...l, chords: l.chords.map((c) => ({ ...c, symbol: shift(c.symbol) })) })) })),
    };
    const song = songFromSheet(shifted, { title: sheetTitle, artist: sheetArtist, from: sheetFrom });
    upsertUserSong(song);
    setNotice({ text: `«${song.title}» está en «Canciones con acordes», con la letra y los acordes.`, action: { label: 'Abrir', run: () => onOpenSong(song.id) } });
  };
  const exportSheet = (ext: 'cho' | 'txt') =>
    run('export', async () => {
      if (!sheet) return;
      const named = { ...sheet, title: sheetTitle || sheet.title, artist: sheetArtist || sheet.artist };
      const shift = semis ? (s: string) => transposeSymbol(s, semis) : undefined;
      const file = await dl.saveText([named.title, named.artist].filter(Boolean).join(' - ') || 'cancion', ext === 'cho' ? chordSheetToChordPro(named, shift) : chordSheetToText(named, shift), ext);
      if (file) setNotice({ text: `Guardado en ${file}` });
    });
  const lyricsSearch = () =>
    run('lyrics', async () => {
      const r = await dl.lyrics({ artist: sheetArtist, track: sheetTitle });
      if (!r) {
        setError('LRCLIB no tiene esa letra. Revisa el título y el artista.');
        return;
      }
      setSheetTitle(r.title);
      setSheetArtist(r.artist);
      setSheetText(r.text);
      setSheetFrom('LRCLIB');
      setNotice({ text: 'Letra de LRCLIB (sin acordes). Añádelos entre corchetes donde cambian, por ejemplo «[Am]Hoy te [F]vi», o pon una línea de acordes encima de cada verso.' });
    });

  const siteQuery = kind === 'scores' ? query : kind === 'tabs' ? tabTitle : [sheetTitle, sheetArtist].filter(Boolean).join(' ');

  return (
    <div className="panel downloads-panel">
      <h2>Descargar</h2>
      <p className="hint">
        Busca y descarga partituras libres, o pega el enlace de cualquier partitura, tablatura o letra con acordes (o abre el
        archivo). Cada cosa se guarda en su sitio: «Partituras», «Mis tablaturas» o «Canciones con acordes». Tus carpetas de
        partituras del escritorio siguen igual.
      </p>

      <div className="row downloads-link">
        <input type="url" placeholder="Pega un enlace: PDF, MusicXML, MIDI, Guitar Pro, ChordPro o la página de una tablatura o un cifrado" value={url}
          onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && url.trim() && void fetchUrl()} style={{ flex: '1 1 320px' }} />
        <button className="btn small" disabled={!url.trim() || !!busy} onClick={() => void fetchUrl()}>{busy === 'link' ? 'Descargando…' : 'Descargar'}</button>
        <button className="btn ghost small" disabled={!!busy} onClick={() => void pickFile()}>{busy === 'file' ? 'Leyendo…' : 'Abrir archivo…'}</button>
      </div>

      {error && <p className="notice-warn">{error}</p>}
      {notice && (
        <p className="downloads-notice">
          {notice.text}
          {notice.action && <button className="btn small" onClick={notice.action.run}>{notice.action.label}</button>}
        </p>
      )}
      {links.length > 0 && (
        <div className="downloads-links">
          {links.map((l) => (
            <button key={l.url} className="chip" disabled={!!busy} onClick={() => void fetchUrl(l.url)} title={l.url}>
              ⬇ {l.label} <small>{l.ext}</small>
            </button>
          ))}
        </div>
      )}

      <div className="explore-categories" role="tablist">
        {KINDS.map((k) => (
          <button key={k.id} role="tab" aria-selected={kind === k.id} className={`explore-category ${kind === k.id ? 'active' : ''}`} onClick={() => setKind(k.id)}>
            {k.label} <small>{k.hint}</small>
          </button>
        ))}
      </div>

      {kind === 'scores' && (
        <>
          <div className="row" style={{ marginTop: 12 }}>
            <input type="text" placeholder="Obra, compositor o instrumento (en inglés funciona mejor: «minuet», «Bach», «guitar»)" value={query}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && query.trim() && void search()} style={{ flex: '1 1 320px' }} />
            <button className="btn small" disabled={!query.trim() || !!busy} onClick={() => void search()}>{busy === 'search' ? 'Buscando…' : 'Buscar'}</button>
          </div>
          <p className="muted downloads-sources">
            Busca en <strong>Mutopia Project</strong> (dominio público y Creative Commons) y en el <strong>corpus de music21</strong> (sin
            internet: corales de Bach, cuartetos, canciones populares). Lo descargado va a «Partituras» y se anota en FUENTES.txt.
          </p>
          {searched && !results.length && !busy && <p className="muted">No hay resultados para «{searched}».</p>}
          <div className="explore-grid">
            {results.map((r) => (
              <div key={`${r.source}|${r.page ?? r.path}|${r.number ?? ''}`} className="explore-card downloads-card">
                <strong>{r.title}</strong>
                <span className="muted">{[r.composer, r.opus].filter(Boolean).join(' · ') || 'Autor desconocido'}</span>
                <span className="explore-tags">
                  <em>{r.source === 'mutopia' ? 'Mutopia' : 'music21 · sin internet'}</em>
                  {r.instrument && <em>{r.instrument}</em>}
                  {r.style && <em>{r.style}</em>}
                  {r.license && <em title="Licencia">{r.license}</em>}
                </span>
                <div className="row downloads-formats">
                  {r.formats.length === 0 && <span className="muted" style={{ fontSize: 12 }}>Sin PDF ni MIDI sueltos: ábrela en Mutopia.</span>}
                  {r.formats.map((f) => {
                    const k = keyOf(r, f.format);
                    const done = got[k];
                    return done ? (
                      <button key={f.format} className="btn small" onClick={() => onOpenScore(done.id)}>✓ {FORMAT_LABEL[f.format]!.label} · Abrir</button>
                    ) : (
                      <button key={f.format} className="btn ghost small" disabled={!!busy} title={FORMAT_LABEL[f.format]!.hint} onClick={() => void getScore(r, f)}>
                        {busy === k ? 'Descargando…' : `⬇ ${FORMAT_LABEL[f.format]!.label}`}
                      </button>
                    );
                  })}
                  {r.page && <a className="muted downloads-more" href={r.page} target="_blank" rel="noreferrer">Ficha</a>}
                </div>
              </div>
            ))}
          </div>
          {more && <button className="btn ghost small" style={{ marginTop: 10 }} disabled={!!busy} onClick={() => void search(page + 1)}>Más resultados de Mutopia</button>}
        </>
      )}

      {kind === 'tabs' && (
        <>
          {gp ? (
            <div className="downloads-box">
              <h3 className="tabs-section">Guitar Pro · {[gp.title, gp.artist].filter(Boolean).join(' - ') || 'sin título'} · {Math.round(gp.tempo)} BPM</h3>
              <label className="muted" style={{ fontSize: 13 }}>Título: <input type="text" value={tabTitle} onChange={(e) => setTabTitle(e.target.value)} style={{ width: 280 }} /></label>
              <div className="explore-grid">
                {gp.tracks.map((t, i) => {
                  const tab = gpTrackToTab(t, tabTitle || gp.title || 'Tablatura', gp.tempo);
                  return (
                    <div key={i} className="explore-card downloads-card">
                      <strong>{t.name}</strong>
                      <span className="muted">{tuningById(tab.tuningId).label}{tab.fixed ? '' : ' (afinación aproximada: se digita sola)'}{t.capo ? ` · cejilla ${t.capo}` : ''}</span>
                      <span className="muted">{t.notes.length} notas</span>
                      <button className="btn small" disabled={!t.notes.length} onClick={() => saveTab({ ...tab, title: `${tab.title}${gp.tracks.length > 1 ? ` (${t.name})` : ''}` })}>Guardar en Mis tablaturas</button>
                    </div>
                  );
                })}
              </div>
              <button className="btn ghost small" style={{ marginTop: 10 }} onClick={() => setGp(null)}>Cerrar</button>
            </div>
          ) : (
            <div className="downloads-box">
              <p className="muted downloads-sources">
                Formatos: <strong>Guitar Pro 3, 4 y 5</strong> (.gp3/.gp4/.gp5, con los trastes y el ritmo exactos) y <strong>tablatura en texto</strong>.
                Pega el enlace arriba, abre el archivo o pega aquí el texto. Las tablaturas de texto no indican el ritmo: cada nota cae donde está en su compás.
              </p>
              <label className="muted" style={{ fontSize: 13 }}>Título: <input type="text" value={tabTitle} onChange={(e) => setTabTitle(e.target.value)} placeholder="Canción - Artista" style={{ width: 280 }} /></label>
              <textarea className="downloads-text" rows={12} spellCheck={false} placeholder={'e|-----0-----|\nB|---1---1---|\nG|-2-------2-|\n…'} value={tabText} onChange={(e) => setTabText(e.target.value)} />
              {tabPreview && <p className={tabPreview.ok ? 'muted' : 'notice-warn'} style={{ fontSize: 13 }}>{tabPreview.text}</p>}
              <div className="row">
                <button className="btn small" disabled={!tabPreview?.ok} onClick={() => saveTab(textToTab(tabText, tabTitle.trim() || 'Tablatura descargada'))}>Guardar en Mis tablaturas</button>
                {tabText.trim() && chordSheetChordCount(parseChordSheet(tabText)) > 0 && (
                  <button className="btn ghost small" onClick={() => { setSheetText(tabText); setSheetTitle(tabTitle); setKind('sheets'); }}>Es una letra con acordes</button>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {kind === 'sheets' && (
        <div className="downloads-box">
          <p className="muted downloads-sources">
            Formatos: <strong>ChordPro</strong> (.cho, .chordpro, .crd) y <strong>acordes sobre la letra</strong> en texto (lo que muestran casi todas las webs).
            Se entienden acordes americanos (Am, F#m7) y latinos (Lam, Fa#m7). También puedes buscar la letra en <strong>LRCLIB</strong> y ponerle tú los acordes.
          </p>
          <div className="row">
            <input type="text" placeholder="Título" value={sheetTitle} onChange={(e) => setSheetTitle(e.target.value)} style={{ flex: '1 1 200px' }} />
            <input type="text" placeholder="Artista" value={sheetArtist} onChange={(e) => setSheetArtist(e.target.value)} style={{ flex: '1 1 160px' }} />
            <button className="btn ghost small" disabled={!sheetTitle.trim() || !!busy} onClick={() => void lyricsSearch()}>{busy === 'lyrics' ? 'Buscando…' : 'Buscar la letra (LRCLIB)'}</button>
          </div>
          <div className="downloads-sheet">
            <textarea className="downloads-text" rows={18} spellCheck={false} value={sheetText} onChange={(e) => setSheetText(e.target.value)}
              placeholder={'[Estrofa]\nAm          F\nHoy te vi pasar\n\no en ChordPro:\n{title: Canción}\n[Am]Hoy te vi pa[F]sar'} />
            <div className="downloads-preview">
              {sheet && sheet.sections.length ? <ChordSheetView sheet={sheet} shapeOf={semis ? (s) => transposeSymbol(s, semis) : undefined} /> : <p className="muted">Aquí se ve la letra con sus acordes.</p>}
            </div>
          </div>
          {sheet && (
            <p className="muted" style={{ fontSize: 13 }}>
              {sheetChords} acordes en {sheet.sections.length} partes{sheet.key ? ` · tono ${semis ? transposeSymbol(sheet.key, semis) : sheet.key}` : ''}{sheet.capo ? ` · cejilla ${sheet.capo}` : ''}
            </p>
          )}
          <div className="row">
            <span className="muted" style={{ fontSize: 13 }}>Transportar:</span>
            <button className="btn ghost small" onClick={() => setSemis((s) => s - 1)} aria-label="Bajar un semitono">−</button>
            <span style={{ minWidth: 28, textAlign: 'center' }}>{semis > 0 ? `+${semis}` : semis}</span>
            <button className="btn ghost small" onClick={() => setSemis((s) => s + 1)} aria-label="Subir un semitono">+</button>
            <button className="btn small" disabled={!sheet || !sheetTitle.trim()} onClick={saveSheet} style={{ marginLeft: 'auto' }}>Guardar en Canciones con acordes</button>
            <button className="btn ghost small" disabled={!sheet} onClick={() => void exportSheet('cho')}>Guardar .cho</button>
            <button className="btn ghost small" disabled={!sheet} onClick={() => void exportSheet('txt')}>Guardar .txt</button>
          </div>
          {sheet && sheetChords === 0 && <p className="muted" style={{ fontSize: 13 }}>Aún no tiene acordes: se guardará solo la letra.</p>}
        </div>
      )}

      <div className="downloads-elsewhere">
        <span className="muted">Otros sitios (piden cuenta o CAPTCHA, se abren en el navegador):</span>
        {SITES[kind].map((s) => (
          <button key={s.id} className="btn ghost small" onClick={() => void dl.openSearch(s.id, siteQuery)}>{s.label} ↗</button>
        ))}
        {kind === 'scores' ? (
          <button className="btn ghost small" onClick={() => void dl.openInbox()}>Abrir «Añadir aquí»</button>
        ) : (
          <span className="muted" style={{ fontSize: 12 }}>Copia el enlace de la página y pégalo arriba, o copia el texto y pégalo aquí.</span>
        )}
      </div>
    </div>
  );
}
