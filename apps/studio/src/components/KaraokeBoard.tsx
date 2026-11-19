/**
 * Noche de karaoke: tabla de puntajes y turnos.
 *
 * Cada canción terminada se apunta con el nombre de quien cantó (el del móvil, o el que escribas para el micro del
 * PC). «La noche» empieza cuando pulsas «Empezar noche nueva» (o, si no, son las últimas 12 horas). El ranking suma
 * los puntos de cada persona en la noche; los turnos proponen a quien menos ha cantado (y, si empatan, a quien hace
 * más que no canta): esa persona elige su canción en «Mis vídeos».
 */
import { useEffect, useMemo, useState } from 'react';

export interface ScoreEntry {
  name: string;
  song: string;
  score: number;
  stars: number;
  accuracy: number;
  at: number;
}

const KEY = 'imelody.karaoke.scores';
const NIGHT = 'imelody.karaoke.night';
const NAME = 'imelody.karaoke.pcName';
const EVT = 'imelody-karaoke-scores';

function load(): ScoreEntry[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as ScoreEntry[];
  } catch {
    return [];
  }
}
export function recordScore(e: ScoreEntry): void {
  try {
    const all = load();
    all.push(e);
    localStorage.setItem(KEY, JSON.stringify(all.slice(-2000)));
  } catch {
    /* sin almacenamiento */
  }
  window.dispatchEvent(new Event(EVT));
}
function nightStart(): number {
  try {
    const v = Number(localStorage.getItem(NIGHT));
    if (v && Date.now() - v < 24 * 3600e3) return v;
  } catch {
    /* nada */
  }
  return Date.now() - 12 * 3600e3;
}
export function pcSingerName(): string {
  try {
    return localStorage.getItem(NAME) || 'Tú';
  } catch {
    return 'Tú';
  }
}

/** El récord de una canción (o null si nadie la ha cantado). */
export function songBest(song: string): ScoreEntry | null {
  let best: ScoreEntry | null = null;
  for (const e of load()) if (e.song === song && (!best || e.score > best.score)) best = e;
  return best;
}

/** Puesto de un puntaje entre los de esa canción (1 = récord). */
export function songRank(song: string, score: number): number {
  return load().filter((e) => e.song === song && e.score > score).length + 1;
}

export function KaraokeBoard({ song, present, onName }: { song: string; present: string[]; onName?: (n: string) => void }) {
  const [entries, setEntries] = useState(load);
  const [start, setStart] = useState(nightStart);
  const [pcName, setPcName] = useState(pcSingerName);
  useEffect(() => {
    const on = () => setEntries(load());
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);

  const night = useMemo(() => entries.filter((e) => e.at >= start), [entries, start]);
  const ranking = useMemo(() => {
    const m = new Map<string, { name: string; total: number; songs: number; best: ScoreEntry }>();
    for (const e of night) {
      const k = e.name.trim().toLowerCase();
      const r = m.get(k);
      if (!r) m.set(k, { name: e.name, total: e.score, songs: 1, best: e });
      else {
        r.total += e.score;
        r.songs++;
        if (e.score > r.best.score) r.best = e;
      }
    }
    return [...m.values()].sort((a, b) => b.total - a.total);
  }, [night]);
  const records = useMemo(() => entries.filter((e) => e.song === song).sort((a, b) => b.score - a.score).slice(0, 5), [entries, song]);
  // Turnos: quien está ahora (móviles conectados y el micro del PC) más quien ya cantó esta noche.
  const turns = useMemo(() => {
    const people = new Map<string, { name: string; songs: number; last: number }>();
    const add = (n: string) => {
      const k = n.trim().toLowerCase();
      if (k && !people.has(k)) people.set(k, { name: n.trim(), songs: 0, last: 0 });
    };
    present.forEach(add);
    night.forEach((e) => add(e.name));
    for (const e of night) {
      const p = people.get(e.name.trim().toLowerCase())!;
      p.songs++;
      p.last = Math.max(p.last, e.at);
    }
    return [...people.values()].sort((a, b) => a.songs - b.songs || a.last - b.last);
  }, [present, night]);

  const saveName = (n: string) => {
    setPcName(n);
    try {
      localStorage.setItem(NAME, n.trim() || 'Tú');
    } catch {
      /* nada */
    }
    onName?.(n.trim() || 'Tú');
  };
  const newNight = () => {
    const t = Date.now();
    try {
      localStorage.setItem(NIGHT, String(t));
    } catch {
      /* nada */
    }
    setStart(t);
  };
  const medal = (i: number) => (i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}`);

  return (
    <section className="sing-card karaoke-board">
      <header className="sing-card-head">
        <span className="sing-step kara-trophy" aria-hidden><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M8 4h8v5a4 4 0 0 1-8 0V4ZM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7" /></svg></span>
        <div>
          <h4>Noche de karaoke</h4>
          <span className="muted">Por turnos: cada uno elige su canción y compite por la tabla</span>
        </div>
        <div className="spacer" />
        <label className="board-name" title="El nombre de quien canta con el micro del PC (los móviles ponen el suyo al unirse)">
          <span className="sing-label">Micro del PC</span>
          <input value={pcName} maxLength={24} onChange={(e) => saveName(e.target.value)} placeholder="Tu nombre" />
        </label>
        <button className="btn ghost small" onClick={newNight} title="Pone el ranking y los turnos a cero (los récords de cada canción se guardan)">
          Empezar noche nueva
        </button>
      </header>
      <div className="board-cols">
        <div className="board-col">
          <span className="sing-label">Ranking de la noche</span>
          {ranking.length ? (
            <ol className="board-rank">
              {ranking.map((r, i) => (
                <li key={r.name} className={i < 3 ? `top top${i + 1}` : ''}>
                  <span className="board-pos">{medal(i)}</span>
                  <span className="board-who">
                    <b>{r.name}</b>
                    <span className="muted">
                      {r.songs} {r.songs === 1 ? 'canción' : 'canciones'} · mejor: {r.best.song} ({r.best.score.toLocaleString('es')})
                    </span>
                  </span>
                  <span className="board-pts">{r.total.toLocaleString('es')}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="sing-hint">Aún nadie ha terminado una canción esta noche. ¡Que empiece el primero!</p>
          )}
        </div>
        <div className="board-col">
          <span className="sing-label">Turnos</span>
          {turns.length ? (
            <>
              <div className="board-next">
                <span className="muted">Le toca a</span>
                <b>{turns[0]!.name}</b>
                <span className="sing-hint">Que elija su canción en «Mis vídeos» y pulse «Empezar a cantar».</span>
              </div>
              <ol className="board-queue">
                {turns.slice(1).map((t) => (
                  <li key={t.name}>
                    {t.name}
                    <span className="muted"> · {t.songs ? `${t.songs} cantada${t.songs === 1 ? '' : 's'}` : 'aún no canta'}</span>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <p className="sing-hint">Conecta los móviles (cada uno con su nombre) o escribe tu nombre arriba.</p>
          )}
        </div>
        <div className="board-col">
          <span className="sing-label">Récords de esta canción</span>
          {records.length ? (
            <ol className="board-rank small">
              {records.map((r, i) => (
                <li key={`${r.name}${r.at}`}>
                  <span className="board-pos">{medal(i)}</span>
                  <span className="board-who">
                    <b>{r.name}</b>
                    <span className="muted">
                      {'★'.repeat(r.stars)} · {Math.round(r.accuracy * 100)} % · {new Date(r.at).toLocaleDateString('es', { day: 'numeric', month: 'short' })}
                    </span>
                  </span>
                  <span className="board-pts">{r.score.toLocaleString('es')}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="sing-hint">Nadie la ha cantado entera todavía: el primero pone el récord.</p>
          )}
        </div>
      </div>
    </section>
  );
}
