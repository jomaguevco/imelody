// Letra oficial de una canción en LRCLIB (https://lrclib.net: libre, sin clave). Solo se envían el
// artista, el título y la duración; nada del usuario. La letra transcrita (Whisper) sigue sirviendo
// para poner cada palabra en su momento, pero el texto es el oficial: sin errores de transcripción.
//
// Los títulos de YouTube vienen sucios («Hoobastank - The Reason (Official Music Video)»,
// «SHISHAMO「中庭の少女たち」», «Somewhere I Belong [4K UPGRADE] – Linkin Park»): se limpian, se
// prueban los dos órdenes (artista - canción y canción - artista) y, si no, una búsqueda libre. Solo
// se acepta un resultado cuyo título Y artista aparezcan en lo que se sabe del vídeo y que dure lo
// mismo (±8 s): mejor sin letra oficial que con la de otra canción.

const API = 'https://lrclib.net/api';
const USER_AGENT = 'iMelody (https://github.com/)';
const MAX_DURATION_DIFF = 8;

/** Palabras que en un título de vídeo no son ni el artista ni la canción. */
const NOISE = [
  'official music video', 'official lyric video', 'official lyrics video', 'official video', 'official audio', 'official visualizer',
  'official tour lyric video', 'official soundtrack', 'music video', 'lyric video', 'lyrics video', 'video oficial', 'video clip', 'videoclip',
  'audio oficial', 'letra oficial', 'con letra', 'official', 'oficial', 'lyrics', 'lyric', 'letra', 'audio', 'video', 'visualizer',
  'mv', 'pv', 'hd', 'hq', '4k', '1080p', '720p', 'remastered', 'remaster', 'upgrade', 'clip', 'full song', 'full version',
];
const NOISE_RE = new RegExp(`(^|[\\s\\-_|/])(${NOISE.map((w) => w.replace(/ /g, '\\s+')).join('|')})(?=$|[\\s\\-_|/.,!])`, 'giu');

/** Para comparar: minúsculas, sin tildes ni signos (deja letras de cualquier alfabeto y números). */
function norm(s) {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
const compact = (s) => norm(s).replace(/ /g, '');

/** Quita el ruido de un trozo de título: «(Official Video)», «ft. Alguien», «(1972)», «MV»… */
function stripNoise(s) {
  let t = String(s ?? '');
  t = t.replace(/\s+(?:ft|feat|featuring)\.?\s+.*$/iu, ' '); // colaboraciones hasta el final del trozo
  t = t.replace(/\((?:19|20)\d\d\)/g, ' ');
  for (let i = 0; i < 3; i++) t = t.replace(NOISE_RE, '$1');
  return t
    .replace(/["“”「」『』]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—|/:·.,]+|[\s\-–—|/:·,]+$/g, '')
    .trim();
}

/**
 * Las parejas (artista, canción) que pueden estar en un título, de más a menos probable.
 * También devuelve el título limpio para una búsqueda libre.
 */
function parseTitle(rawTitle) {
  const title = String(rawTitle ?? '').normalize('NFKC');
  const pairs = [];
  const add = (artist, track) => {
    const a = stripNoise(artist);
    const t = stripNoise(track);
    if (!t || !a || compact(a) === compact(t)) return;
    if (!pairs.some((p) => compact(p.artist) === compact(a) && compact(p.track) === compact(t))) pairs.push({ artist: a, track: t });
  };
  // Japonés: «ARTISTA「CANCIÓN」» (también 『』 y comillas): el título entre comillas, el artista justo antes.
  const quoted = /([^「『"“【\[(（|]*?)\s*[「『"“]([^」』"”]+)[」』"”]/gu;
  for (const m of title.matchAll(quoted)) {
    const before = m[1].replace(/.*[】\])）|]/u, '');
    if (before.trim()) add(before, m[2]);
  }
  // Sin los grupos entre paréntesis o corchetes (casi siempre ruido: «(Official Video)», «【MV】»).
  let bare = title.replace(/[「『“]([^」』”]*)[」』”]/gu, ' - $1 - ');
  for (let prev = ''; prev !== bare; ) {
    prev = bare;
    bare = bare.replace(/\([^()]*\)|\[[^[\]]*\]|【[^【】]*】|（[^（）]*）/gu, ' '); // de dentro afuera (grupos anidados)
  }
  bare = bare.replace(/\s+/g, ' ').trim();
  // Separadores entre artista y canción.
  let parts = bare.split(/\s+[-–—|/~]\s+|\s*[|｜]\s*|:\s+|\s+[-–—]|[-–—]\s+/u).map(stripNoise).filter(Boolean);
  if (parts.length < 2) {
    // «Depressing-The Strokes»: un guion sin espacios, solo si deja dos trozos con letras.
    const tight = bare.split(/(?<=\p{L})-(?=\p{Lu})/u).map(stripNoise).filter(Boolean);
    if (tight.length === 2) parts = tight;
  }
  parts = parts.slice(0, 4);
  for (let i = 0; i < parts.length; i++) {
    for (let j = 0; j < parts.length; j++) if (i !== j) add(parts[i], parts[j]);
  }
  const cleaned = stripNoise(parts.join(' ')) || stripNoise(bare) || title;
  return { pairs, cleaned, parts };
}

async function getJson(url, timeoutMs) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, 'Lrclib-Client': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`LRCLIB respondió ${res.status}`);
  return res.json();
}

/** El título de la canción en LRCLIB sin añadidos («(Remastered 2011)», «- Live»). */
const baseTrack = (t) => String(t ?? '').replace(/\s*[([].*?[)\]]/g, ' ').replace(/\s+-\s+.*$/, '').trim() || String(t ?? '');
/** Los artistas de un resultado («A, B & C feat. D» → cada uno). */
const artistsOf = (a) => String(a ?? '').split(/\s*(?:,|&|\band\b|\by\b|\bfeat\.?|\bft\.?|\bx\b|;|\/)\s*/iu).map((s) => s.trim()).filter(Boolean);

/** ¿Aparece `needle` en lo que se sabe del vídeo? Comparación sin espacios (OneRepublic = One Republic). */
function contains(hay, needle) {
  const n = compact(needle);
  if (!n) return false;
  if (n.length <= 2) return ` ${norm(hay)} `.includes(` ${norm(needle)} `);
  return compact(hay).includes(n);
}

/** Si un resultado de LRCLIB es la canción del vídeo, su puntuación; si no, null. */
function scoreResult(r, { haystack, duration }) {
  if (!r || r.instrumental || (!r.syncedLyrics && !r.plainLyrics)) return null;
  // Entradas subidas con el título del vídeo tal cual («… (Official Music Video) [4K UPGRADE]»): basura.
  if (/official|music video|lyric video|\[|\]|【|】|\b4k\b/i.test(`${r.trackName} ${r.artistName}`)) return null;
  const known = duration > 0 && r.duration > 0;
  const diff = known ? Math.abs(r.duration - duration) : 0;
  if (diff > MAX_DURATION_DIFF) return null;
  if (!contains(haystack, baseTrack(r.trackName)) && !contains(haystack, r.trackName)) return null;
  if (!artistsOf(r.artistName).some((a) => contains(haystack, a)) && !contains(haystack, r.artistName)) return null;
  return (
    (r.syncedLyrics ? 10 : 0) -
    diff -
    (known ? 0 : 6) - // sin duración no se puede comprobar que sea la misma versión
    (/\blive\b|en vivo|karaoke|instrumental/i.test(`${r.trackName} ${r.albumName ?? ''}`) ? 3 : 0) -
    (!r.albumName || /vevo|videos?$/i.test(r.albumName) ? 1 : 0) // subida desde un vídeo, no desde el disco
  );
}

/**
 * Busca la letra oficial. `info`: { title, duration (s), artist?, track?, uploader? } (artista y
 * canción de los metadatos de YouTube, si los hay). Devuelve { match, query } o { match: null }.
 * Lanza si no hay conexión (para no guardar «no encontrada» cuando solo faltaba internet).
 */
async function findOfficialLyrics(info, { timeoutMs = 8000, log } = {}) {
  const duration = Number(info.duration) || 0;
  const { pairs, cleaned } = parseTitle(info.title);
  if (info.artist && info.track) pairs.unshift({ artist: stripNoise(info.artist), track: stripNoise(info.track) });
  if (info.uploader && info.uploader !== info.artist) {
    const up = String(info.uploader).replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '');
    for (const p of [...pairs]) if (!pairs.some((q) => q.artist === up && q.track === p.track)) pairs.push({ artist: up, track: p.track });
    if (!pairs.some((p) => p.artist === up)) pairs.push({ artist: up, track: cleaned });
  }
  const haystack = [info.title, info.artist, info.track, info.uploader].filter(Boolean).join(' · ');
  const seen = new Map();
  let best = null;
  let bestQuery = null;
  const consider = (results, query) => {
    for (const r of Array.isArray(results) ? results : results ? [results] : []) {
      if (seen.has(r.id)) continue;
      const s = scoreResult(r, { haystack, duration });
      seen.set(r.id, s);
      if (s !== null && (!best || s > best.score)) {
        best = { score: s, r };
        bestQuery = query;
      }
    }
  };
  const params = (o) => new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v))).toString();
  // 1. Artista y canción, en los dos órdenes (los primeros, los más probables).
  for (const p of pairs.slice(0, 6)) {
    log?.(`buscar ${p.artist} / ${p.track}`);
    consider(await getJson(`${API}/search?${params({ track_name: p.track, artist_name: p.artist })}`, timeoutMs), p);
    if (best && best.r.syncedLyrics) break;
  }
  // 2. Búsqueda libre con el título limpio.
  if (!best) {
    const queries = [cleaned, info.track && info.artist ? `${info.artist} ${info.track}` : null].filter(Boolean);
    for (const q of [...new Set(queries)]) {
      log?.(`buscar «${q}»`);
      consider(await getJson(`${API}/search?${params({ q })}`, timeoutMs), { q });
      if (best) break;
    }
  }
  if (!best) return { match: null, query: pairs[0] ?? { q: cleaned } };
  const r = best.r;
  return {
    match: { id: r.id, trackName: r.trackName, artistName: r.artistName, albumName: r.albumName, duration: r.duration, syncedLyrics: r.syncedLyrics || null, plainLyrics: r.plainLyrics || null },
    query: bestQuery,
  };
}

/** Búsqueda con el artista y la canción que escribe el usuario («Buscar otra»): sin exigir que aparezcan en el título. */
async function searchExact({ artist, track, duration }, { timeoutMs = 8000 } = {}) {
  const params = new URLSearchParams({ track_name: track, ...(artist ? { artist_name: artist } : {}) });
  const results = (await getJson(`${API}/search?${params}`, timeoutMs)) ?? [];
  const d = Number(duration) || 0;
  const ok = results
    .filter((r) => !r.instrumental && (r.syncedLyrics || r.plainLyrics))
    .map((r) => ({ r, diff: d > 0 && r.duration > 0 ? Math.abs(r.duration - d) : 0 }))
    // Aquí manda el usuario: se admite más diferencia de duración (otra versión), pero se prefiere la más parecida.
    .filter((x) => x.diff <= 30)
    .sort((a, b) => (b.r.syncedLyrics ? 1 : 0) - (a.r.syncedLyrics ? 1 : 0) || a.diff - b.diff);
  const r = ok[0]?.r;
  if (!r) return { match: null, query: { artist, track } };
  return {
    match: { id: r.id, trackName: r.trackName, artistName: r.artistName, albumName: r.albumName, duration: r.duration, syncedLyrics: r.syncedLyrics || null, plainLyrics: r.plainLyrics || null },
    query: { artist, track },
  };
}

/**
 * El canal de un vídeo de YouTube (oEmbed público, sin clave): en los vídeos con solo el título
 * («Babydoll»), el canal es el artista («Dominic Fike - Topic»). Solo se envía el enlace del vídeo
 * a YouTube, que es de donde ya se descargó.
 */
async function youtubeChannel(url, { timeoutMs = 6000 } = {}) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  if (!/(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname)) return null;
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u.toString())}`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) return null;
  const j = await res.json();
  return typeof j.author_name === 'string' ? j.author_name.replace(/\s*-\s*Topic$/i, '').trim() : null;
}

module.exports = { youtubeChannel, parseTitle, findOfficialLyrics, searchExact, stripNoise };
