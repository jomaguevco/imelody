// Pruebas de paridad: pasa casos por el código JavaScript de la versión de Electron (apps/desktop) y
// guarda sus resultados en src-tauri/tests/paridad/*.json. Las pruebas de Rust exigen exactamente lo mismo.
// Se usan también las funciones internas (no exportadas) del módulo, cargándolo aparte.
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', 'src-tauri', 'tests', 'paridad');

function internals(file, names) {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'desktop', file), 'utf8');
  const m = { exports: {} };
  // eslint-disable-next-line no-new-func
  return new Function('module', 'exports', 'require', `${src}\n;return { ${names.join(', ')} };`)(m, m.exports, require);
}

/* ---------------- Letras (lyricsOnline.cjs) ---------------- */
const L = internals('lyricsOnline.cjs', ['parseTitle', 'stripNoise', 'norm', 'baseTrack', 'artistsOf', 'scoreResult']);
const TITULOS = [
  'Hoobastank - The Reason (Official Music Video)',
  'SHISHAMO「中庭の少女たち」',
  'Somewhere I Belong [4K UPGRADE] – Linkin Park',
  'Depressing-The Strokes',
  'Coldplay - Yellow (Official Video)',
  'Shakira - Hips Don\'t Lie (Official 4K Video) ft. Wyclef Jean',
  'Bad Bunny x Jhay Cortez - Dákiti (Video Oficial)',
  'Queen – Bohemian Rhapsody (Official Video Remastered)',
  'Mon Laferte - Tu Falta De Querer (Audio Oficial)',
  'The Beatles - Let It Be (Remastered 2009)',
  'Eminem - Lose Yourself [HD]',
  'YOASOBI「夜に駆ける」Official Music Video',
  'Aimer 『カタオモイ』MUSIC VIDEO（FULL ver.）',
  'Soda Stereo - De Música Ligera (El Último Concierto) (1997)',
  'Rosalía | MALAMENTE (Cap.1: Augurio)',
  'Babydoll',
  'Dominic Fike - Babydoll (Lyrics)',
  'Linkin Park: Numb [Official Music Video]',
  'Juanes ft. Nelly Furtado - Te Busqué (Official Music Video)',
  'MV  BTS(방탄소년단) _ Dynamite',
  '"Bohemian Rhapsody" by Queen',
  'Pink Floyd / Comfortably Numb / Live 1980',
  'ACDC - Back In Black (Official 4K Video)',
  'Café Tacvba ~ Eres',
  'Héroes del Silencio - Entre dos tierras (videoclip oficial)',
  'Adele - Hello (Official Music Video) | HD 1080p',
  'Imagine Dragons｜Believer',
  'Metallica - Nothing Else Matters (Live) [Official Video]',
  'Selena Gomez & Marshmello - Wolves (Visualizer)',
  'Vicente Fernández - Volver Volver (Letra Oficial)',
  'OneRepublic - Counting Stars',
  'Juan Gabriel - Querida (En Vivo Desde Bellas Artes, México/2013)',
  'Ed Sheeran - Shape of You [Official Lyric Video]',
  '  -- Official Audio -- ',
  'Muse - Uprising [Official Video] (full song)',
  'A-ha - Take On Me (Official Video) [Remastered in 4K]',
  'Natalia Lafourcade – Hasta la Raíz (En Manos de Los Macorinos)',
];
const PUNTOS = [
  { r: { id: 1, trackName: 'The Reason', artistName: 'Hoobastank', albumName: 'The Reason', duration: 232, syncedLyrics: '[00:01] x' }, pajar: 'Hoobastank - The Reason (Official Music Video)', duracion: 233 },
  { r: { id: 2, trackName: 'The Reason', artistName: 'Hoobastank', albumName: null, duration: 0, plainLyrics: 'x' }, pajar: 'Hoobastank - The Reason', duracion: 0 },
  { r: { id: 3, trackName: 'The Reason (Official Video)', artistName: 'Hoobastank', duration: 232, plainLyrics: 'x' }, pajar: 'Hoobastank - The Reason', duracion: 232 },
  { r: { id: 4, trackName: 'Yellow', artistName: 'Coldplay', albumName: 'Parachutes', duration: 300, syncedLyrics: 'x' }, pajar: 'Coldplay - Yellow', duracion: 266 },
  { r: { id: 5, trackName: 'Wolves', artistName: 'Selena Gomez & Marshmello', albumName: 'Wolves', duration: 197, syncedLyrics: 'x' }, pajar: 'Marshmello - Wolves', duracion: 197 },
  { r: { id: 6, trackName: 'Hello - Live', artistName: 'Adele', albumName: 'Live at the Royal Albert Hall', duration: 300, syncedLyrics: 'x' }, pajar: 'Adele - Hello', duracion: 298 },
  { r: { id: 7, trackName: 'Instrumental', artistName: 'X', duration: 100, instrumental: true }, pajar: 'X - Instrumental', duracion: 100 },
  { r: { id: 8, trackName: 'Numb', artistName: 'Linkin Park', albumName: 'LinkinParkVEVO', duration: 187, plainLyrics: 'x' }, pajar: 'Linkin Park: Numb', duracion: 185 },
  { r: { id: 9, trackName: 'Ya', artistName: 'Yo', albumName: 'Z', duration: 120, plainLyrics: 'x' }, pajar: 'yo - ya ya', duracion: 120 },
];
fs.writeFileSync(
  path.join(out, 'letras.json'),
  JSON.stringify(
    {
      titulos: TITULOS.map((t) => ({ entrada: t, salida: L.parseTitle(t), ruido: L.stripNoise(t), norm: L.norm(t), base: L.baseTrack(t), artistas: L.artistsOf(t) })),
      puntos: PUNTOS.map((p) => ({ ...p, salida: L.scoreResult(p.r, { haystack: p.pajar, duration: p.duracion }) })),
    },
    null,
    1,
  ),
);
console.log('letras.json:', TITULOS.length, 'títulos,', PUNTOS.length, 'resultados');

/* ---------------- Descargas (downloads.cjs) ---------------- */
// downloads.cjs pide Electron y otros módulos: se le dan versiones mínimas (solo se usan funciones puras).
const os = require('os');
const electronStub = { app: { getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [] }, dialog: {}, ipcMain: {}, shell: {} };
const stubRequire = (name) => {
  if (name === 'electron') return electronStub;
  if (name === './tools.cjs') return loadWith('tools.cjs', stubRequire);
  if (name === './scores.cjs' || name === './lyricsOnline.cjs') return {};
  return require(name);
};
function loadWith(file, req, names) {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'desktop', file), 'utf8');
  const m = { exports: {} };
  const ret = names ? `\n;return { ${names.join(', ')} };` : '\n;return module.exports;';
  // eslint-disable-next-line no-new-func
  return new Function('module', 'exports', 'require', '__dirname', src + ret)(m, m.exports, req, path.join(__dirname, '..', '..', 'desktop'));
}
const D = loadWith('downloads.cjs', stubRequire, ['readPage', 'extensionOf', 'decodeText', 'searchMutopia', 'fileTitle', 'stripTags']);
const T = loadWith('tools.cjs', stubRequire);

const b64 = (b) => Buffer.from(b).toString('base64');
const EXT = [
  { name: 'Sonata.PDF', type: '', bytes: 'x' },
  { name: '', type: '', bytes: '%PDF-1.4 ...' },
  { name: 'descarga', type: '', bytes: 'MThd\u0000\u0000' },
  { name: '', type: '', bytes: 'PK\u0003\u0004zip' },
  { name: 'x.bin', type: '', bytes: 'FICHIER GUITAR PRO v5.00' },
  { name: '', type: 'application/octet-stream', bytes: '<?xml version="1.0"?><score-partwise>' },
  { name: '', type: 'application/pdf', bytes: 'zz' },
  { name: '', type: 'audio/midi', bytes: 'zz' },
  { name: '', type: 'image/png', bytes: 'zz' },
  { name: '', type: 'image/jpeg', bytes: 'zz' },
  { name: '', type: 'text/html; charset=utf-8', bytes: '<html>' },
  { name: '', type: 'text/plain', bytes: 'Am G' },
  { name: 'raro.xyz', type: '', bytes: 'zz' },
  { name: 'tab.gp4', type: '', bytes: 'zz' },
  { name: 'cancion.CHO', type: '', bytes: 'zz' },
  { name: '', type: '', bytes: 'nada' },
].map((c) => ({ ...c, bytes: b64(c.bytes) }));
const TEXTOS = [
  { bytes: b64(Buffer.from('Canción con acordes: Am – G', 'utf8')), type: 'text/plain' },
  { bytes: b64(Buffer.from([0x43, 0x61, 0x6e, 0x63, 0x69, 0xf3, 0x6e, 0x20, 0x96, 0x20, 0x41, 0x6d])), type: '' },
  { bytes: b64(Buffer.from([0x45, 0x73, 0x70, 0x61, 0xf1, 0x61])), type: 'text/html; charset=ISO-8859-1' },
];
const PAGINA = `<html><head><title> Tabs &amp; Acordes  de  Canción </title></head><body>
<pre class="tab">e|-----0---|
B|---1-----|&nbsp;Am &lt;intro&gt;
G|-2-------|</pre><pre>corto</pre>
<PRE>[Verse]<br>Am        G<br/>Hola &aacute;rbol &#241; &#x263A;</PRE>
<a href="/files/song.gp5">Descargar <b>GP5</b></a>
<a href='partitura.pdf?x=1'>PDF</a><a href="https://otro.org/a.MID">MIDI</a>
<a href="imagen.png">imagen</a><a href="#arriba">arriba</a><a href="/files/song.gp5">repetido</a>
<a href="https://x.org/obra.mxl"></a><a href="mailto:a@b.c">correo</a></body></html>`;
const OBRAS = [
  { title: 'Suite No. 1', composer: 'Johann Sebastian Bach (1685–1750)' },
  { title: 'Bach Prelude', composer: 'J. S. Bach' },
  { title: 'Sin compositor', composer: '' },
  { title: 'Á/b: c?', composer: 'Fernando Sor' },
];
(async () => {
  const html = fs.readFileSync(path.join(out, 'mutopia-bach.html'));
  globalThis.fetch = async (u) => {
    const r = new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    Object.defineProperty(r, 'url', { value: String(u) });
    return r;
  };
  const mutopia = await D.searchMutopia('bach', 0);
  fs.writeFileSync(
    path.join(out, 'descargas.json'),
    JSON.stringify(
      {
        extensiones: EXT.map((c) => ({ ...c, salida: D.extensionOf({ name: c.name, type: c.type, bytes: Buffer.from(c.bytes, 'base64') }) })),
        textos: TEXTOS.map((c) => ({ ...c, salida: D.decodeText(Buffer.from(c.bytes, 'base64'), c.type) })),
        pagina: { html: PAGINA, base: 'https://tabs.example.com/canciones/hola.html', salida: D.readPage(PAGINA, 'https://tabs.example.com/canciones/hola.html') },
        mutopia,
        titulos: OBRAS.map((o) => ({ ...o, salida: D.fileTitle(o) })),
        nombres: ['  Bach:  Suite   (n.º 1)… ', '¿?', "L'été..", 'a/b\c<d>', 'x'.repeat(100)].map((n) => ({ entrada: n, salida: T.safeName(n) })),
      },
      null,
      1,
    ),
  );
  console.log('descargas.json:', EXT.length, 'extensiones,', mutopia.results.length, 'obras de Mutopia, más =', mutopia.more);
})();

/* ---------------- Medios (media.cjs): qué se analiza y errores de descarga ---------------- */
{
  const M = loadWith('media.cjs', stubRequire, ['sanitizePlan', 'mergePlans', 'friendlyDownloadError']);
  const PLANES = [
    null, 5, 'todo', {}, { chords: false }, { chords: true }, { lyrics: true }, { karaoke: true }, { videoTab: true },
    { parts: ['guitar', 'flauta', 'bass'] }, { parts: 'guitar' }, { parts: ['violin', 'violin'] }, { chords: 1, karaoke: 0, parts: [] },
    { parts: ['other', 'vocals', 'drums', 'piano', 'ukulele', 'violin', 'bass', 'guitar'] }, { chords: 'sí', lyrics: '' },
  ];
  const UNIONES = [
    [{ chords: true, lyrics: false, karaoke: false, parts: ['guitar'], videoTab: false }, { chords: true, lyrics: true, karaoke: true, parts: ['bass', 'guitar'], videoTab: false }],
    [{ chords: true, lyrics: false, karaoke: false, parts: [], videoTab: false }, { chords: true, lyrics: false, karaoke: false, parts: [], videoTab: true }],
  ];
  const ERRORES = [
    'ERROR: [youtube] abc: HTTP Error 403: Forbidden',
    'ERROR: [youtube] abc: Sign in to confirm you’re not a bot',
    'ERROR: [youtube] abc: Private video',
    'ERROR: Video unavailable',
    'ERROR: [youtube] x: This video may be inappropriate for some users.',
    'urlopen error [Errno 11001] getaddrinfo failed',
    'algo\nERROR: Unsupported URL: https://x.com/  \nmás',
    'Traceback (most recent call last): ' + 'x'.repeat(300) + ' fin ñ',
  ];
  fs.writeFileSync(
    path.join(out, 'medios.json'),
    JSON.stringify(
      {
        planes: PLANES.map((p) => ({ entrada: p, salida: M.sanitizePlan(p) })),
        uniones: UNIONES.map(([a, b]) => ({ a, b, salida: M.mergePlans(a, b) })),
        errores: ERRORES.map((e) => ({ entrada: e, salida: M.friendlyDownloadError(e) })),
      },
      null,
      1,
    ),
  );
  console.log('medios.json:', PLANES.length, 'planes,', ERRORES.length, 'errores');
}
