// «Explorar» (Canciones con acordes) en Rust frente a la versión React (index.html en un iframe oculto del mismo
// origen), con los mismos pasos: lista y filtros, una canción (acordes, transporte, pestañas, melodía con tablatura,
// partes) y el editor (sin guardar nada). Corre en la app real: las claves de localStorage que toca se guardan al
// empezar y se dejan como estaban al terminar; no se crea, borra ni cambia ninguna canción.
const { tab, esperar, errores } = ayuda;

const CLAVES = [
  'imelody.explore.known', 'imelody.explore.instrument', 'imelody.explore.category', 'imelody.explore.songTab',
  'imelody.progressions.shared', 'imelody.tabs.request', 'imelody.songbook.user',
];
const guardadas = Object.fromEntries(CLAVES.map((k) => [k, localStorage.getItem(k)]));
const restaurar = () => {
  for (const [k, v] of Object.entries(guardadas)) {
    if (v === null) localStorage.removeItem(k);
    else if (localStorage.getItem(k) !== v) localStorage.setItem(k, v);
  }
};

// Normaliza el HTML para comparar: sin comentarios ni nodos de texto vacíos, estilos y atributos tal como los lee el
// DOM; sin las cajas `div.isla` (donde el port monta las piezas que siguen en React) ni lo que hay dentro.
const normal = (el) => {
  if (!el) return 'NADA';
  const c = el.cloneNode(true);
  c.querySelectorAll('div.isla').forEach((e) => e.remove());
  const w = document.createTreeWalker(c, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_TEXT);
  const quitar = [];
  while (w.nextNode()) if (w.currentNode.nodeType === 8 || w.currentNode.textContent === '') quitar.push(w.currentNode);
  quitar.forEach((n) => n.remove());
  [c, ...c.querySelectorAll('*')].forEach((e) => {
    const attrs = [...e.attributes]
      .filter((a) => !(e.tagName === 'OPTION' && a.name === 'selected') && !['value', 'checked'].includes(a.name) || (e.tagName === 'OPTION' && a.name === 'value'))
      .map((a) => [a.name, a.name === 'style' ? e.style.cssText : a.value.trim().replace(/\s+/g, ' ')])
      .sort();
    [...e.attributes].forEach((a) => e.removeAttribute(a.name));
    attrs.forEach(([k, v]) => e.setAttribute(k, v));
  });
  c.normalize();
  return c.outerHTML;
};

// Los mismos pasos en las dos versiones. `win`: la ventana (para los setters nativos de React).
const pasos = async (win, sec) => {
  const s = () => sec();
  const boton = (txt, dentro = s()) => [...dentro.querySelectorAll('button')].find((b) => b.textContent.trim() === txt);
  const pulsar = async (txt, ms = 300) => {
    const b = boton(txt);
    if (!b) throw new Error('no está el botón «' + txt + '»');
    b.click();
    await esperar(ms);
  };
  const elegirEn = async (sel, valor) => {
    Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value').set.call(sel, valor);
    sel.dispatchEvent(new win.Event('change', { bubbles: true }));
    await esperar(300);
  };
  const escribir = async (inp, valor) => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set.call(inp, valor);
    inp.dispatchEvent(new win.Event('input', { bubbles: true }));
    await esperar(300);
  };
  const sel = (aria) => s().querySelector(`select[aria-label="${aria}"]`);
  const fotos = {};
  const foto = (n, el) => (fotos[n] = normal(el));
  const tarjetas = () => [...s().querySelectorAll('.explore-card')];
  // Solo lo del cancionero (las tuyas y las partituras son las mismas, pero así no depende de la biblioteca).
  const lista = () => {
    const g = s().querySelector('.explore-grid').cloneNode(true);
    [...g.querySelectorAll('.explore-card')].slice(30).forEach((x) => x.remove());
    return g;
  };

  await pulsar('Guitarra');
  const cat = [...s().querySelectorAll('.explore-category')].find((b) => b.textContent.startsWith('Canciones'));
  cat.click();
  await esperar(300);
  await elegirEn(sel('Origen'), 'book');
  foto('cabecera', s().querySelector('.explore-categories'));
  foto('filtros', s().querySelectorAll('.row')[1]);
  foto('lista_cancionero', lista());
  await elegirEn(sel('Estilo'), 'rock');
  await elegirEn(sel('Dificultad'), '1');
  foto('lista_rock_facil', lista());
  await elegirEn(sel('Estilo'), 'all');
  await elegirEn(sel('Dificultad'), '0');
  await escribir(s().querySelector('input[type=text]'), 'blues');
  foto('busqueda_blues', lista());
  await escribir(s().querySelector('input[type=text]'), 'zzzz nada');
  foto('busqueda_vacia', s().querySelector('.explore-grid'));
  await pulsar('Quitar los filtros');
  await elegirEn(sel('Origen'), 'book');
  // Solo con los acordes que sé (sin marcar ninguno: la lista queda vacía y salen los chips).
  const chk = s().querySelector('label input[type=checkbox]');
  chk.click();
  await esperar(300);
  foto('solo_conocidos_chips', s().querySelector('.chips'));
  chk.click();
  await esperar(300);
  // Obras y partituras.
  [...s().querySelectorAll('.explore-category')].find((b) => b.textContent.startsWith('Obras')).click();
  await esperar(300);
  await elegirEn(sel('Origen'), 'book');
  foto('obras_clasicas', lista());
  [...s().querySelectorAll('.explore-category')].find((b) => b.textContent.startsWith('Canciones')).click();
  await esperar(300);
  await elegirEn(sel('Origen'), 'book');

  // Una canción con melodía (dominio público): todo lo de la canción.
  const conMelodia = tarjetas().find((c) => c.querySelector('.tag-melody'));
  const titulo = conMelodia?.querySelector('strong').textContent;
  conMelodia.click();
  await esperar(600);
  foto('nav', s().querySelector('.explore-nav'));
  foto('cabecera_cancion', s().querySelector('.explore-song > .row'));
  foto('barra', s().querySelector('.explore-toolbar'));
  foto('pestanas', s().querySelector('.page-tabs'));
  await pulsar('Acordesdiagramas y partes');
  foto('acordes', s().querySelector('.page-tab-body'));
  await pulsar('Ukelele');
  foto('acordes_ukelele', s().querySelector('.page-tab-body'));
  await pulsar('Piano');
  foto('acordes_piano', s().querySelector('.page-tab-body'));
  await pulsar('Guitarra');
  s().querySelector('button[aria-label="Subir un semitono"]').click();
  await esperar(400);
  foto('transportada_cabecera', s().querySelector('.explore-song > .row'));
  foto('transportada_acordes', s().querySelector('.page-tab-body'));
  await pulsar('Original');
  if (boton('Melodíanota a nota')) {
    await pulsar('Melodíanota a nota', 500);
    foto('melodia', s().querySelector('.page-tab-body'));
    await pulsar('Bajo', 500);
    foto('melodia_bajo', s().querySelector('.page-tab-body'));
    await pulsar('Piano', 500);
    foto('melodia_piano', s().querySelector('.page-tab-body'));
    await pulsar('Guitarra', 300);
  }
  await pulsar('Letra y acordesdesde tus vídeos');
  foto('letra', s().querySelector('.page-tab-body'));
  await pulsar('Partituras y tablaturasbajo, guitarra, piano…', 800);
  foto('partes', s().querySelector('.song-parts'));
  boton('Bajo', s().querySelector('.song-parts')).click();
  await esperar(500);
  foto('partes_bajo', s().querySelector('.song-parts'));
  // Entrenador de velocidad (sin tocar nada: solo los controles).
  s().querySelector('.explore-trainer-box summary').click();
  s().querySelector('.explore-trainer-box input[type=checkbox]').click();
  await esperar(300);
  await elegirEn(sel('Tempo inicial'), '60');
  foto('entrenador', s().querySelector('.explore-trainer-box'));
  s().querySelector('.explore-trainer-box input[type=checkbox]').click();
  await esperar(200);
  // Siguiente y vuelta a la lista.
  await pulsar('Siguiente ›', 500);
  foto('siguiente_nav', s().querySelector('.explore-nav'));
  await pulsar('← Volver a canciones', 500);
  foto('vuelta_lista', lista());

  // El editor: se abre, se intenta guardar sin título y se cancela (no se guarda nada).
  await pulsar('＋ Nueva canción', 400);
  foto('editor', s().querySelector('.explore-editor'));
  await escribir(s().querySelector('.explore-editor input[placeholder="Título"]'), '');
  await pulsar('Guardar');
  fotos.aviso = [...s().querySelectorAll('p.muted')].map((p) => p.textContent).find((t) => t.includes('título')) ?? 'SIN AVISO';
  await pulsar('Cancelar', 400);
  return { fotos, titulo };
};

// Rust.
restaurar();
await tab('Canciones con acordes');
const secRs = () => document.querySelector('.explore-panel');
const o = { titulo: secRs()?.querySelector('h2')?.textContent };
let rs;
try {
  rs = await pasos(window, secRs);
} catch (e) {
  restaurar();
  return { ...o, fallo_rust: String(e), errores };
}
o.cancion = rs.titulo;

// React, con los mismos pasos y el mismo localStorage de partida.
restaurar();
const ifr = document.createElement('iframe');
ifr.style.cssText = 'width:1400px;height:1000px;position:fixed;left:0;top:0;opacity:0;pointer-events:none';
ifr.src = '/index.html';
document.body.appendChild(ifr);
for (let i = 0; i < 80 && !ifr.contentDocument?.querySelector('.tab'); i++) await esperar(250);
const d = ifr.contentDocument;
o.erroresReact = [];
ifr.contentWindow.addEventListener('error', (e) => o.erroresReact.push(String(e.message).slice(0, 300)));
for (let i = 0; i < 120 && d.body.innerText.includes('Abriendo tus partituras'); i++) await esperar(250);
await esperar(500);
[...d.querySelectorAll('.tab')].find((b) => b.textContent.includes('Canciones con acordes')).click();
await esperar(800);
const secR = () => d.querySelector('.explore-panel');
let re;
try {
  re = await pasos(ifr.contentWindow, secR);
} catch (e) {
  ifr.remove();
  restaurar();
  return { ...o, fallo_react: String(e), erroresReact: o.erroresReact, errores };
}
ifr.remove();
restaurar();

o.misma_cancion = rs.titulo === re.titulo;
o.diferencias = Object.keys(rs.fotos).filter((k) => rs.fotos[k] !== re.fotos[k]);
o.iguales = Object.keys(rs.fotos).length - o.diferencias.length;
o.primeras = o.diferencias.slice(0, 4).map((k) => {
  const a = rs.fotos[k], b = re.fotos[k] ?? '';
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return { paso: k, rs: a.slice(Math.max(0, i - 120), i + 160), react: b.slice(Math.max(0, i - 120), i + 160) };
});
o.localStorage_restaurado = CLAVES.every((k) => localStorage.getItem(k) === guardadas[k]);
o.errores = errores;
return o;
