// «Descargar» en Rust frente a la versión React (index.html en un iframe oculto del mismo origen), con los mismos pasos.
// NO descarga nada: `imelodyDesktop.downloads` se sustituye por uno falso (resultados de búsqueda, enlaces y archivos
// inventados, sin red ni disco) mientras dura la prueba. Lo que se guarda («Mis tablaturas», «Canciones con acordes»)
// va delante de lo del usuario y al final se restauran esas claves tal como estaban.
const { tab, esperar, errores } = ayuda;

const CLAVES = ['imelody.tabs.saved', 'imelody.songbook.user'];
const antes = Object.fromEntries(CLAVES.map((k) => [k, localStorage.getItem(k)]));
const restaurar = () => {
  for (const [k, v] of Object.entries(antes)) {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  }
  window.dispatchEvent(new Event('imelody-user-songs'));
};

const CIFRADO = '{title: Cielito lindo}\n{artist: Tradicional}\n{key: G}\n[Estribillo]\n[G]Ay, ay, ay, [D]ay\ncanta y no [G]llores';
const TAB = 'e|-------0-------|-------0-------|\nB|-----1---1-----|-----1---1-----|\nG|---2-------2---|---0-------0---|\nD|-2-------------|---------------|\nA|0--------------|-3-------------|\nE|---------------|---------------|';
const resultado = (n) => ({
  source: 'mutopia', title: 'Minuet ' + n, composer: 'J. S. Bach', opus: 'BWV Anh. 114', instrument: 'Piano', style: 'Baroque', license: 'Public Domain',
  page: 'https://example.invalid/ficha' + n, preview: null, formats: [{ format: 'midi', url: 'https://example.invalid/m' + n + '.mid' }, { format: 'pdf', url: 'https://example.invalid/m' + n + '.pdf' }],
});
// Puente falso: devuelve siempre lo mismo y anota las llamadas.
const falso = (llamadas, Err) => ({
  async searchScores(q, p = 0) {
    llamadas.push(['searchScores', q, p]);
    if (q === 'nada') return { results: [], more: false, errors: ['Mutopia no responde'] };
    return { results: p ? [resultado(3)] : [resultado(1), resultado(2), { source: 'corpus', title: 'Coral', composer: '', license: 'CC', path: 'bach/bwv1', number: null, formats: [] }], more: !p, errors: [] };
  },
  async getScore(item) {
    llamadas.push(['getScore', item.title, item.format, item.url]);
    return { id: 'prueba-' + item.format, title: item.title, status: 'converting' };
  },
  async fetchUrl(u) {
    llamadas.push(['fetchUrl', u]);
    if (u.endsWith('/error')) throw new Err("Error invoking remote method 'downloads:fetchUrl': Error: No se pudo leer la página");
    if (u.endsWith('/pagina')) return { kind: 'page', title: 'Página', text: '', links: [{ url: 'https://example.invalid/a.gp5', label: 'Canción', ext: 'GP5' }] };
    if (u.endsWith('/texto')) return { kind: 'text', title: 'Cielito lindo - Tradicional | Acordes', text: CIFRADO };
    if (u.endsWith('/tab')) return { kind: 'text', title: 'Arpegio - Prueba · Tablatura', text: TAB };
    return {
      kind: 'gp', title: 'archivo.gp5',
      gp: {
        title: 'Canción GP', artist: 'Banda', tempo: 96.4, tracks: [
          { name: 'Guitarra', tuning: [40, 45, 50, 55, 59, 64], capo: 0, beats: 4, notes: [[0, 1, 0, 3], [1, 1, 1, 2], [1, 1, 2, 0], [2, 2, 5, 0]] },
          { name: 'Bajo raro', tuning: [30, 35, 40, 45], capo: 2, beats: 3, notes: [[0, 1, 1, 0], [1, 1, 2, 2]] },
          { name: 'Vacía', tuning: [40, 45, 50, 55, 59, 64], capo: 0, beats: 4, notes: [] },
        ],
      },
    };
  },
  async pickFile() { llamadas.push(['pickFile']); return null; },
  async lyrics(q) { llamadas.push(['lyrics', q.artist, q.track]); return { title: 'Cielito lindo', artist: 'Tradicional', text: 'De la Sierra Morena\ncielito lindo vienen bajando' }; },
  async openSearch(site, q) { llamadas.push(['openSearch', site, q]); return true; },
  async openInbox() { llamadas.push(['openInbox']); return true; },
  async saveText(name, text, ext) { llamadas.push(['saveText', name, ext, text]); return 'C:/prueba/' + name + '.' + ext; },
});

const canon = (n) => n.nodeType === 3 ? n.textContent.replace(/\s+/g, '') : n.nodeType !== 1 ? '' : '<' + n.tagName.toLowerCase() + [...n.attributes]
  .filter((a) => !['value', 'checked', 'selected'].includes(a.name))
  .map((a) => ' ' + a.name + '=' + (a.name === 'style' ? a.value.replace(/;\s*$/, '') : a.value).trim()).sort().join('') + '>' + [...n.childNodes].map(canon).join('') + '</>';
const texto = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : 'SIN PANEL');
// Lo guardado, sin lo que cambia en cada vez (ids y fechas) y con las claves en orden (el orden no importa al leerlo).
const orden = (v) => (Array.isArray(v) ? v.map(orden) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, orden(v[k])])) : v);
const sinIds = (raw, n) => JSON.parse(raw ?? '[]').slice(0, n).map(({ id, saved, created, ...r }) => orden(r));

const pasos = async (doc, win, irA) => {
  const panel = () => doc.querySelector('.panel.downloads-panel');
  const boton = (txt) => [...panel().querySelectorAll('button')].find((b) => b.textContent.trim() === txt);
  const clic = async (el, ms = 300) => { if (!el) throw new Error('falta un elemento: ' + texto(panel()).slice(0, 200)); el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); await esperar(ms); };
  const escribir = async (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
    await esperar(250);
  };
  const enlace = async (u) => {
    await escribir(panel().querySelector('.downloads-link input'), u);
    await clic(boton('Descargar'), 400);
  };
  const fotos = {};
  const foto = (n) => { fotos[n] = { texto: texto(panel()), html: panel() ? canon(panel()) : '' }; };

  await irA('Descargar');
  foto('inicio');
  await escribir(panel().querySelector('.row input[type="text"]'), 'minuet');
  await clic(boton('Buscar'), 400);
  foto('busqueda');
  await clic(boton('Más resultados de Mutopia'), 400);
  foto('mas_resultados');
  await clic(boton('⬇ MIDI'), 400);
  foto('midi_a_la_biblioteca');
  await escribir(panel().querySelector('.row input[type="text"]'), 'nada');
  await clic(boton('Buscar'), 400);
  foto('sin_resultados');
  await clic(boton('Abrir «Añadir aquí»'));
  await clic(boton('IMSLP ↗'));

  await enlace('https://example.invalid/error');
  foto('error_enlace');
  await enlace('https://example.invalid/pagina');
  foto('pagina_con_enlaces');

  // Letra con acordes: transportar, exportar, guardar y buscar la letra.
  await enlace('https://example.invalid/texto');
  foto('cifrado');
  await clic(panel().querySelector('[aria-label="Subir un semitono"]'));
  await clic(panel().querySelector('[aria-label="Subir un semitono"]'));
  foto('cifrado_+2');
  await clic(boton('Guardar .cho'), 400);
  foto('exportado');
  await clic(boton('Guardar en Canciones con acordes'), 400);
  foto('cancion_guardada');
  await clic(boton('LaCuerda ↗'));
  await clic(boton('Buscar la letra (LRCLIB)'), 400);
  foto('letra');

  // Tablaturas: de texto y de Guitar Pro.
  await enlace('https://example.invalid/tab');
  foto('tab_texto');
  await clic(boton('Guardar en Mis tablaturas'));
  foto('tab_texto_guardada');
  await enlace('https://example.invalid/gp');
  foto('gp');
  await clic(panel().querySelector('.downloads-card .btn'));
  await clic(panel().querySelectorAll('.downloads-card .btn')[1]);
  foto('gp_guardadas');
  await clic(boton('Cerrar'));
  await escribir(panel().querySelector('textarea'), 'Am        F\nHoy te vi pasar');
  foto('texto_con_acordes');
  await clic(boton('Es una letra con acordes'));
  foto('pasado_a_letras');
  await clic(panel().querySelectorAll('.explore-category')[1]);
  await clic(boton('Songsterr ↗'));
  return {
    fotos,
    tabs: sinIds(localStorage.getItem('imelody.tabs.saved'), 3),
    cancion: sinIds(localStorage.getItem('imelody.songbook.user'), 1),
  };
};

const o = {};
let rs, re;
const real = window.imelodyDesktop;
const llamadasRs = [], llamadasRe = [];
try {
  await tab('Escalas');
  window.imelodyDesktop = { ...(real ?? {}), downloads: falso(llamadasRs, Error) };
  if (window.imelodyDesktop?.downloads?.pickFile === undefined) throw new Error('no se pudo poner el puente falso');
  rs = await pasos(document, window, tab);
  await tab('Escalas');
  window.imelodyDesktop = real;

  const ifr = document.createElement('iframe');
  ifr.style.cssText = 'width:1400px;height:1000px;position:fixed;left:-5000px;top:0';
  ifr.src = '/index.html';
  document.body.appendChild(ifr);
  try {
    for (let i = 0; i < 80 && !ifr.contentDocument?.querySelector('.tab'); i++) await esperar(250);
    const w = ifr.contentWindow;
    const d = ifr.contentDocument;
    o.erroresReact = [];
    w.addEventListener('error', (e) => o.erroresReact.push(String(e.message).slice(0, 300)));
    for (let i = 0; i < 120 && d.body.innerText.includes('Abriendo tus partituras'); i++) await esperar(250);
    await esperar(500);
    w.imelodyDesktop = { ...(w.imelodyDesktop ?? {}), downloads: falso(llamadasRe, w.Error) };
    const irR = async (t) => { [...d.querySelectorAll('.tab')].find((b) => b.textContent.includes(t)).click(); await esperar(600); };
    re = await pasos(d, w, irR);
  } finally {
    ifr.remove();
  }
} catch (e) {
  o.fallo = String((e && e.stack) || e);
} finally {
  window.imelodyDesktop = real;
  restaurar();
}
if (rs && re) {
  const dif = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return [a.slice(Math.max(0, i - 100), i + 140), b.slice(Math.max(0, i - 100), i + 140)]; };
  o.texto_distinto = Object.keys(rs.fotos).filter((k) => rs.fotos[k].texto !== re.fotos[k]?.texto);
  o.html_distinto = Object.keys(rs.fotos).filter((k) => rs.fotos[k].html !== re.fotos[k]?.html);
  if (o.texto_distinto.length) o.primer_texto = { paso: o.texto_distinto[0], dif: dif(rs.fotos[o.texto_distinto[0]].texto, re.fotos[o.texto_distinto[0]].texto) };
  if (o.html_distinto.length) o.primer_html = { paso: o.html_distinto[0], dif: dif(rs.fotos[o.html_distinto[0]].html, re.fotos[o.html_distinto[0]].html) };
  o.iguales = Object.keys(rs.fotos).length - new Set([...o.texto_distinto, ...o.html_distinto]).size + ' de ' + Object.keys(rs.fotos).length;
  o.llamadas_iguales = JSON.stringify(llamadasRs) === JSON.stringify(llamadasRe);
  if (!o.llamadas_iguales) o.llamadas = { rust: llamadasRs, react: llamadasRe };
  o.tabs_guardadas_iguales = JSON.stringify(rs.tabs) === JSON.stringify(re.tabs);
  o.cancion_igual = JSON.stringify(rs.cancion) === JSON.stringify(re.cancion);
  if (!o.tabs_guardadas_iguales) o.tabs = { rust: rs.tabs, react: re.tabs };
  if (!o.cancion_igual) o.cancion = { rust: rs.cancion, react: re.cancion };
  o.rust = Object.fromEntries(Object.entries(rs.fotos).map(([k, v]) => [k, v.texto.slice(0, 140)]));
}
o.errores = errores;
return o;
