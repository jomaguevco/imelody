// «Tablaturas» en Rust frente a la versión React (index.html en un iframe oculto del mismo origen), con los mismos
// pasos: biblioteca por instrumento, buscar, abrir un ejercicio, cejilla, tono, afinación, editar una nota, melodía del
// cancionero, tablatura pegada, petición de otra sección (imelody.tabs.request), guardar y borrar en «Mis tablaturas».
// Corre en la app real: guarda y restaura las claves que toca (instrumento, afinación, «Mis tablaturas», petición).
// No prueba «Practicar escuchándome» (necesita micrófono).
const { tab, esperar, errores } = ayuda;

const CLAVES = [
  'imelody.tabs.saved', 'imelody.tabs.tuning', 'imelody.tabs.request', 'imelody.myInstrument', 'imelody.listen.instrument',
  'imelody.explore.instrument', 'imelody.progressions.instrument', 'imelody.tuner.tuning',
];
const antes = Object.fromEntries(CLAVES.map((k) => [k, localStorage.getItem(k)]));
const restaurar = () => {
  for (const [k, v] of Object.entries(antes)) {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  }
};
const instAntes = document.querySelector('.inst-pick-row button.active')?.getAttribute('title');

// DOM canónico: etiqueta, atributos ordenados (estilo sin «;» final; sin value/checked/selected, que React refleja como
// atributo y Leptos pone como propiedad), texto sin espacios; sin comentarios.
const canon = (n) => n.nodeType === 3 ? n.textContent.replace(/\s+/g, '') : n.nodeType !== 1 ? '' : '<' + n.tagName.toLowerCase() + [...n.attributes]
  .filter((a) => !['value', 'checked', 'selected'].includes(a.name) || (n.tagName === 'OPTION' && a.name === 'value'))
  .map((a) => ' ' + a.name + '=' + (a.name === 'style' ? a.value.replace(/;\s*$/, '') : a.value).trim()).sort().join('') + '>' + [...n.childNodes].map(canon).join('') + '</>';
const texto = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : 'SIN PANEL');

// Pasos comunes; `doc`/`win` son los del documento (Rust: esta página; React: el iframe).
const pasos = async (doc, win, irA) => {
  const panel = () => doc.querySelector('.panel.tabs-panel');
  const boton = (txt, raiz = panel()) => [...raiz.querySelectorAll('button')].find((b) => b.textContent.trim() === txt);
  const aria = (l) => panel().querySelector(`[aria-label="${l}"]`);
  const clic = async (el, ms = 300) => { if (!el) throw new Error('falta un elemento: ' + texto(panel()).slice(0, 160)); el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); await esperar(ms); };
  const elegir = async (sel, v) => {
    Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value').set.call(sel, v);
    sel.dispatchEvent(new win.Event('change', { bubbles: true }));
    await esperar(300);
  };
  const escribir = async (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
    await esperar(300);
  };
  const escape = async () => { doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await esperar(400); };
  const fotos = {};
  const foto = (n) => {
    const p = panel();
    const svg = p?.querySelector('.tab-view svg');
    fotos[n] = {
      texto: texto(p),
      html: p ? canon(p) : '',
      tab: svg ? {
        tam: svg.getAttribute('width') + 'x' + svg.getAttribute('height'),
        columnas: svg.querySelectorAll('.tab-col').length,
        trastes: [...svg.querySelectorAll('.tab-fret')].map((t) => t.textContent).join(' '),
      } : null,
    };
  };

  await irA('Tablaturas');
  await clic(boton('Guitarra'));
  foto('biblioteca_guitarra');
  for (const f of ['Bajo', 'Ukelele', 'Charango', 'Violín', 'Mandolina']) {
    await clic(boton(f));
    foto('biblioteca_' + f);
  }
  await clic(boton('Guitarra'));
  await escribir(panel().querySelector('input[placeholder="Buscar…"]'), 'mayor');
  foto('buscar_mayor');
  await escribir(panel().querySelector('input[placeholder="Buscar…"]'), '');

  // Un ejercicio.
  await clic(panel().querySelector('.tabs-panel > div > .explore-grid > .explore-card'), 500);
  foto('ejercicio');
  await elegir(aria('Cejilla'), '2');
  foto('ejercicio_cejilla2');
  await clic(aria('Subir un semitono'));
  foto('ejercicio_tono+1');
  await clic(boton('+8ª'));
  foto('ejercicio_tono+13');
  await elegir(aria('Cejilla'), '0');
  await clic(boton('−8ª'));
  await clic(aria('Bajar un semitono'));
  foto('ejercicio_sin_cambios');
  await clic(boton('Editar'));
  await clic(panel().querySelectorAll('.tab-col')[2]);
  foto('editor');
  await clic(aria('Un semitono arriba'));
  foto('editor_+½');
  await clic(boton('✓ Terminar de editar'));
  await elegir(aria('Afinación'), 'guitar-dropd');
  foto('drop_d');
  // Escuchar: el cursor sigue al sonido.
  await clic(boton('▶ Escuchar'), 1200);
  const cursorSonando = !!panel().querySelector('.tab-cursor');
  await clic(boton('■'));
  await clic(boton('☆ Guardar en mis tablaturas'));
  foto('guardada');
  await escape();
  foto('biblioteca_con_guardada');
  await clic(panel().querySelector('.tabs-saved .explore-card'), 500);
  foto('abrir_guardada');
  await escape();
  await clic(panel().querySelector('.tabs-saved button[aria-label^="Borrar"]'));
  foto('guardada_borrada');

  // Una melodía del cancionero.
  const melodias = [...panel().querySelectorAll('h3')].find((h) => h.textContent.startsWith('♪')).nextElementSibling;
  await clic(melodias.querySelector('.explore-card'), 500);
  foto('melodia');
  await escape();

  // Tablatura pegada (el ejemplo) y un texto que no es tablatura.
  await clic(boton('Probar con el ejemplo'), 500);
  foto('ejemplo');
  await escape();
  await escribir(panel().querySelector('textarea'), 'esto no es una tablatura');
  await clic(boton('Leer tablatura'));
  foto('texto_malo');
  await escribir(panel().querySelector('textarea'), '');

  // Lo que manda otra sección: se abre con «Volver a la canción».
  localStorage.setItem('imelody.tabs.request', JSON.stringify({
    title: 'Prueba de petición', beats: 3, tempo: 100, tuningId: 'ukulele', capo: 1, returnTo: 'explore', returnSongId: 'nada',
    events: [{ start: 0, duration: 1, midis: [60] }, { start: 1, duration: 1, midis: [64, 67] }, { start: 3, duration: 2, midis: [72] }],
  }));
  await irA('Escalas');
  await irA('Tablaturas');
  foto('peticion');
  await clic(boton('Biblioteca de tablaturas'));
  foto('tras_peticion');
  return { fotos, cursorSonando };
};

const o = {};
let rs, re;
try {
  document.querySelector('.inst-pick-row button[title="Guitarra"]').click();
  await esperar(500);
  // «Mis tablaturas» del usuario se quedan: la de prueba se guarda delante y se borra en los mismos pasos.
  localStorage.setItem('imelody.tabs.tuning', 'guitar');
  localStorage.removeItem('imelody.tabs.request');
  rs = await pasos(document, window, tab);
  o.rust = { cursorSonando: rs.cursorSonando, pasos: Object.fromEntries(Object.entries(rs.fotos).map(([k, v]) => [k, v.texto.slice(0, 160)])) };

  // La versión React, con los mismos pasos.
  localStorage.setItem('imelody.tabs.tuning', 'guitar');
  const ifr = document.createElement('iframe');
  ifr.style.cssText = 'width:1400px;height:1000px;position:fixed;left:-5000px;top:0';
  ifr.src = '/index.html';
  document.body.appendChild(ifr);
  try {
    for (let i = 0; i < 80 && !ifr.contentDocument?.querySelector('.tab'); i++) await esperar(250);
    const d = ifr.contentDocument;
    o.erroresReact = [];
    ifr.contentWindow.addEventListener('error', (e) => o.erroresReact.push(String(e.message).slice(0, 300)));
    for (let i = 0; i < 120 && d.body.innerText.includes('Abriendo tus partituras'); i++) await esperar(250);
    await esperar(500);
    const irR = async (t) => { [...d.querySelectorAll('.tab')].find((b) => b.textContent.includes(t)).click(); await esperar(600); };
    re = await pasos(d, ifr.contentWindow, irR);
  } finally {
    ifr.remove();
  }
} catch (e) {
  o.fallo = String(e && e.stack || e);
} finally {
  if (instAntes) document.querySelector(`.inst-pick-row button[title="${instAntes}"]`)?.click();
  await esperar(300);
  restaurar();
}
if (rs && re) {
  const dif = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return [a.slice(Math.max(0, i - 100), i + 140), b.slice(Math.max(0, i - 100), i + 140)]; };
  o.react_cursorSonando = re.cursorSonando;
  o.texto_distinto = Object.keys(rs.fotos).filter((k) => rs.fotos[k].texto !== re.fotos[k]?.texto);
  o.tab_distinta = Object.keys(rs.fotos).filter((k) => JSON.stringify(rs.fotos[k].tab) !== JSON.stringify(re.fotos[k]?.tab));
  o.html_distinto = Object.keys(rs.fotos).filter((k) => rs.fotos[k].html !== re.fotos[k]?.html);
  if (o.texto_distinto.length) o.primer_texto = { paso: o.texto_distinto[0], dif: dif(rs.fotos[o.texto_distinto[0]].texto, re.fotos[o.texto_distinto[0]].texto) };
  if (o.html_distinto.length) o.primer_html = { paso: o.html_distinto[0], dif: dif(rs.fotos[o.html_distinto[0]].html, re.fotos[o.html_distinto[0]].html) };
  o.ejemplo_tab = rs.fotos.ejemplo.tab;
  o.iguales = Object.keys(rs.fotos).length - new Set([...o.texto_distinto, ...o.tab_distinta, ...o.html_distinto]).size + ' de ' + Object.keys(rs.fotos).length;
}
o.errores = errores;
return o;
