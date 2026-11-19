/**
 * Obras (18-nov): la portada de la app, organizada por el instrumento que tocas. Junta en un solo sitio lo que antes
 * vivía en secciones separadas (partituras, vídeos, canciones con acordes, tablaturas) y abre cada obra directamente
 * en la vista de tu instrumento: piano → cascada, cuerdas → tablatura, violín → partitura, voz → karaoke.
 */
import { useEffect, useMemo, useState } from 'react';
import { desktop, type MediaMeta, type ScoreMeta } from '../desktop';
import { type MyInstrument, MY_INSTRUMENTS, instrumentInfo, useMyInstrument } from '../myInstrument';
import { useScoreTags, useVideoPlays, videoInstruments } from '../scoreTags';
import { InstIcon } from './SheetPanel';

const HOW: Record<MyInstrument, string> = {
  piano: 'Se abren en la cascada de piano, con la partitura a un clic. Practica con tu teclado MIDI o con el micrófono.',
  guitar: 'Se abren en la tablatura que corre con la música, con la partitura y los acordes a un clic.',
  bass: 'Se abren en la tablatura de bajo que corre con la música.',
  ukulele: 'Se abren en la tablatura de ukelele (los vídeos, con su arreglo para ukelele).',
  violin: 'Se abren en la partitura con el cursor; practica nota a nota con el micrófono.',
  voice: 'Los vídeos se abren en el karaoke; las partituras, con la melodía para cantarla.',
};

function splitTitle(t: string): { name: string; composer: string } {
  const base = t.replace(/\s*\([^()]+\)\s*$/, '');
  const dash = base.indexOf(' - ');
  return { name: dash > 0 ? base.slice(dash + 3) : base, composer: dash > 0 ? base.slice(0, dash) : '' };
}

export function WorksPanel({
  onOpenScore,
  onOpenVideo,
  onGo,
}: {
  onOpenScore: (id: string) => void;
  onOpenVideo: (id: string) => void;
  onGo: (tab: 'sheets' | 'videos' | 'explore' | 'tabs') => void;
}) {
  const [inst, setInst] = useMyInstrument();
  const info = instrumentInfo(inst);
  const scores = desktop()?.scores;
  const media = desktop()?.media;
  const [library, setLibrary] = useState<ScoreMeta[]>([]);
  const [videos, setVideos] = useState<MediaMeta[]>([]);
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    if (!scores) return;
    void scores.list().then(setLibrary);
    return scores.onChanged((meta) =>
      setLibrary((list) => (meta.deleted ? list.filter((m) => m.id !== meta.id) : [...list.filter((m) => m.id !== meta.id), meta])),
    );
  }, [scores]);
  useEffect(() => {
    if (!media) return;
    void media.list().then(setVideos);
    return media.onChanged?.((meta: MediaMeta) =>
      setVideos((list) => (meta.deleted ? list.filter((m) => m.id !== meta.id) : [...list.filter((m) => m.id !== meta.id), meta])),
    );
  }, [media]);

  const match = (t: string) => !q || t.toLowerCase().includes(q.toLowerCase());
  // Solo lo que tiene un vínculo directo con tu instrumento (la partitura es para él; en el vídeo suena de verdad).
  const tagsOf = useScoreTags(library);
  const readyVideos = useMemo(() => videos.filter((v) => v.status === 'ready'), [videos]);
  const playsOf = useVideoPlays(readyVideos.map((v) => v.id));
  const checking = readyVideos.filter((v) => playsOf(v.id) === undefined).length;
  // (sin memo: las etiquetas van llegando en segundo plano y cada una redibuja)
  const myScores = library.filter((m) => m.status === 'ready' && tagsOf(m).includes(inst) && match(m.title)).sort((a, b) => a.title.localeCompare(b.title, 'es'));
  const myVideos = useMemo(() => {
    return readyVideos.filter((v) => match(v.title) && videoInstruments(v.title, playsOf(v.id)).includes(inst)).sort((a, b) => b.added.localeCompare(a.added));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyVideos, inst, q, checking]);
  const pending = library.filter((m) => m.status === 'pending' || m.status === 'converting').length + videos.filter((v) => v.status === 'pending' || v.status === 'working').length;
  const LIMIT = 12;
  const scoreList = showAll ? myScores : myScores.slice(0, LIMIT);

  return (
    <div className="panel works">
      <div className="works-hero">
        <div className="works-hero-icon"><InstIcon id={inst} size={34} /></div>
        <div>
          <span className="works-eyebrow">Tu instrumento</span>
          <h2>Obras {info.of}</h2>
          <p className="hint" style={{ margin: 0 }}>{HOW[inst]}</p>
        </div>
        <div className="spacer" />
        <div className="works-switch" role="radiogroup" aria-label="Tu instrumento">
          {MY_INSTRUMENTS.map((i) => (
            <button key={i.id} role="radio" aria-checked={i.id === inst} className={i.id === inst ? 'active' : ''} onClick={() => setInst(i.id)} title={i.label}>
              <InstIcon id={i.id} size={20} />
              <span>{i.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="lib-filters">
        <input type="text" placeholder="Buscar en tus obras…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 280 }} />
        {pending > 0 && <span className="muted" style={{ fontSize: 13 }}>Preparando {pending} obra{pending > 1 ? 's' : ''} nueva{pending > 1 ? 's' : ''}…</span>}
        <div className="spacer" />
        <button className="btn ghost small" onClick={() => onGo('videos')}>＋ Añadir vídeo</button>
        <button className="btn ghost small" onClick={() => onGo('sheets')}>＋ Añadir partitura</button>
      </div>

      <section className="works-section">
        <div className="works-section-head">
          <h3>Partituras {info.of}</h3>
          <span className="muted">{myScores.length}</span>
          <div className="spacer" />
          <button className="btn ghost small" onClick={() => onGo('sheets')}>Todas las partituras →</button>
        </div>
        {scoreList.length ? (
          <div className="lib-grid">
            {scoreList.map((m) => {
              const t = splitTitle(m.title);
              return (
                <button key={m.id} className="lib-card lib-card-main works-card" onClick={() => onOpenScore(m.id)} title={m.title}>
                  <span className="works-kind">Partitura</span>
                  <strong>{t.name}</strong>
                  <span className="muted">{t.composer || ' '}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="muted">{q ? 'Ninguna coincide.' : `Aún no hay partituras ${info.of}. Añade un PDF o MusicXML.`}</p>
        )}
        {myScores.length > LIMIT && (
          <button className="btn ghost small" style={{ marginTop: 10 }} onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Ver menos' : `Ver las ${myScores.length}`}
          </button>
        )}
      </section>

      <section className="works-section">
        <div className="works-section-head">
          <h3>De tus vídeos</h3>
          <span className="muted">{myVideos.length}</span>
          <div className="spacer" />
          <button className="btn ghost small" onClick={() => onGo('videos')}>Mis vídeos →</button>
        </div>
        {myVideos.length ? (
          <div className="lib-grid">
            {myVideos.slice(0, 12).map((v) => {
              return (
                <button key={v.id} className="lib-card lib-card-main works-card video" onClick={() => onOpenVideo(v.id)} title={v.title}>
                  <span className="works-kind">{inst === 'voice' ? 'Karaoke' : `Suena ${info.label.toLowerCase()}`}</span>
                  <strong>{v.title}</strong>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="muted">{checking ? 'Mirando qué suena en cada vídeo…' : `Ninguno de tus vídeos tiene ${info.label.toLowerCase()}. Añade uno (o un enlace de YouTube) donde suene.`}</p>
        )}
      </section>

      <section className="works-section works-more">
        <button className="works-link" onClick={() => onGo('explore')}>
          <strong>Canciones con acordes</strong>
          <span className="muted">El cancionero: rock, pop, anime… con sus acordes {inst === 'piano' ? 'y el acompañamiento de piano' : inst === 'voice' ? 'para acompañarte' : 'y el rasgueo'}.</span>
        </button>
        {info.tuning && inst !== 'violin' && (
          <button className="works-link" onClick={() => onGo('tabs')}>
            <strong>Tablaturas guardadas</strong>
            <span className="muted">Las que editaste o guardaste desde una partitura o un vídeo.</span>
          </button>
        )}
      </section>
    </div>
  );
}
