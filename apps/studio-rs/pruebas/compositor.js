// «Compositor» en Rust frente a la versión React (index.html en un iframe del mismo origen): los dos parten de la
// misma canción guardada y se hacen los mismos cambios a la vez (metadatos, secciones, acordes, plantilla, melodía,
// batería, letra, arreglo, deshacer/rehacer con botones y teclado, abrir un proyecto y «Nueva»); se compara el HTML,
// los pentagramas y el JSON que guarda cada uno en `imelody.song.v1`.
// Corre dentro de la app real: guarda todo localStorage al empezar y lo deja igual al acabar (la canción del usuario
// incluida), y no exporta ni manda nada a FL Studio.
const { tab, seccion, elegir, esperar, errores } = ayuda;
const o = {};
const CLAVE = 'imelody.song.v1';
const foto = { ...localStorage };
const restaurar = () => {
  for (const k of Object.keys(localStorage)) if (!(k in foto)) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(foto)) if (localStorage.getItem(k) !== v) localStorage.setItem(k, v);
};
const azar0 = Math.random;
const confirmar0 = window.confirm;
let ifr = null;
let tonica0 = null;
let modo0 = null;
try {
  // Las dos versiones parten de la canción de ejemplo que crea Rust (y que React lee de localStorage).
  await tab('Melodías');
  localStorage.removeItem(CLAVE);
  await tab('Compositor');
  const rs = seccion();
  o.titulo = rs.querySelector('h2')?.textContent;
  const tonicaRs = document.querySelector('select[aria-label=Tónica]');
  const modoRs = document.querySelector('select[aria-label=Modo]');
  tonica0 = tonicaRs.value;
  modo0 = modoRs.value;
  o.guardada_al_abrir = !!localStorage.getItem(CLAVE);

  ifr = document.createElement('iframe');
  ifr.style.cssText = 'width:1400px;height:1000px;position:absolute;left:-3000px';
  ifr.src = '/index.html';
  document.body.appendChild(ifr);
  let rd;
  for (let i = 0; i < 120 && !rd; i++) {
    await esperar(250);
    rd = ifr.contentDocument;
    if (!rd || !rd.querySelector('.tab')) rd = null;
  }
  [...rd.querySelectorAll('.tab')].find((b) => b.textContent.trim() === 'Compositor').click();
  await esperar(1200);
  const W = ifr.contentWindow;
  const rp = () => [...rd.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent === 'Compositor de canciones');
  o.react_titulo = rp()?.querySelector('h2').textContent;
  // Semilla fija para «Generar melodía» / «Variación» en los dos.
  Math.random = () => 0.25;
  W.Math.random = () => 0.25;

  const canon = (n) => n.nodeType === 3 ? n.textContent.replace(/\s+/g, '') : n.nodeType !== 1 ? '' : '<' + n.tagName + [...n.attributes].filter((a) => !['value', 'checked', 'selected', 'open'].includes(a.name) || n.tagName === 'OPTION' && a.name === 'value').map((a) => a.name + '=' + (a.name === 'style' ? a.value.replace(/;\s*$/, '') : a.value).trim()).sort().join(' ') + '>' + [...n.childNodes].map(canon).join('') + '</>';
  const dif = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i >= a.length && a.length === b.length ? null : [a.slice(Math.max(0, i - 80), i + 120), b.slice(Math.max(0, i - 80), i + 120)]; };
  const limpio = (p) => {
    const c = p.cloneNode(true);
    c.querySelectorAll('.notation, textarea').forEach((x) => x.replaceChildren());
    return canon(c);
  };
  const svgs = (p) => [...p.querySelectorAll('.notation svg')].map((s) => s.innerHTML.replace(/vf-auto\d+/g, 'vf')).join('|');
  const valores = (p) => [...p.querySelectorAll('input[type=text], input[type=range], select, textarea')].map((x) => x.value).join('|');
  // Ids de canción y sección normalizados por orden de aparición (cada versión lleva su contador).
  const sinIds = (t) => {
    const m = new Map();
    return (t ?? '').replace(/"(song|sec)_[\d.e+-]+"/g, (x) => (m.has(x) ? m.get(x) : (m.set(x, `"id${m.size}"`), m.get(x))));
  };
  const casos = [];
  const comparar = (nombre) => {
    const a = limpio(rs), b = limpio(rp());
    const c = { caso: nombre, html_igual: a === b, svg_igual: svgs(rs) === svgs(rp()), valores_igual: valores(rs) === valores(rp()), dif: dif(a, b) };
    if (!c.valores_igual) c.valores = [valores(rs), valores(rp())];
    casos.push(c);
  };
  const enAmbos = async (f, ms = 650) => {
    f(rs, window);
    f(rp(), W);
    await esperar(ms);
  };
  const poner = (el, win, valor, evento) => {
    const proto = el.tagName === 'SELECT' ? win.HTMLSelectElement : el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement : win.HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, valor);
    el.dispatchEvent(new win.Event(evento, { bubbles: true }));
  };
  const boton = (raiz, texto) => [...raiz.querySelectorAll('button')].find((b) => b.textContent.trim() === texto);
  const tarjetas = (p) => [...p.querySelectorAll(':scope > .card')].slice(1);
  comparar('inicial');

  // Metadatos.
  await enAmbos((p, w) => poner(p.querySelector('.row.gap input[type=text]'), w, 'Prueba de canción', 'input'));
  await enAmbos((p, w) => poner(p.querySelector('input[type=range]'), w, '132', 'input'));
  await enAmbos((p, w) => poner(p.querySelectorAll('.row.gap select')[2], w, '3/4', 'change'));
  await enAmbos((p, w) => poner(p.querySelectorAll('.row.gap select')[0], w, 'D', 'change'));
  await enAmbos((p, w) => poner(p.querySelectorAll('.row.gap select')[1], w, 'minor', 'change'));
  comparar('metadatos');
  o.resumen = rs.querySelector(':scope > p.muted')?.textContent;

  // Una sección nueva con acordes, plantilla, melodía, batería y letra.
  await enAmbos((p) => boton(p, '+ Puente').click());
  comparar('+ Puente');
  const ultima = (p) => tarjetas(p).at(-1);
  await enAmbos((p, w) => {
    const inp = ultima(p).querySelector('input[placeholder^="ej."]');
    poner(inp, w, '  ii   V I  ', 'input');
    inp.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  comparar('acordes ii V I');
  await enAmbos((p, w) => poner(ultima(p).querySelectorAll('select')[1], w, '4', 'change'));
  comparar('4 pulsos por acorde');
  const plantilla = [...ultima(rs).querySelectorAll('select')[2].options][3]?.value;
  await enAmbos((p, w) => poner(ultima(p).querySelectorAll('select')[2], w, plantilla, 'change'));
  comparar('plantilla ' + plantilla);
  await enAmbos((p) => boton(ultima(p), 'Generar melodía').click());
  comparar('generar melodía');
  await enAmbos((p) => boton(ultima(p), 'Variación').click());
  comparar('variación');
  await enAmbos((p) => boton(ultima(p), '+ Añadir batería').click());
  await enAmbos((p) => ultima(p).querySelectorAll('.drum-cell')[2].click());
  comparar('batería');
  await enAmbos((p, w) => poner(ultima(p).querySelectorAll('select')[3], w, 'four-floor', 'change'));
  comparar('patrón four-floor');
  await enAmbos((p) => boton(ultima(p), 'Vaciar').click());
  comparar('batería vacía');
  await enAmbos((p, w) => poner(ultima(p).querySelector('textarea'), w, 'Una letra\nde prueba', 'input'));
  comparar('letra');
  await enAmbos((p) => boton(ultima(p), 'Quitar melodía').click());
  comparar('quitar melodía');

  // Arreglo.
  const arreglo = (p) => p.querySelector(':scope > .card');
  await enAmbos((p) => arreglo(p).querySelectorAll('.chip')[0].querySelector('[title=Bajar]').click());
  await enAmbos((p) => arreglo(p).querySelectorAll('.chip')[1].querySelector('[title="Quitar del arreglo"]').click());
  await enAmbos((p) => arreglo(p).querySelector('.row[style*="margin-top"] button').click());
  comparar('arreglo');
  o.arreglo = [...arreglo(rs).querySelectorAll('.chip strong')].map((s) => s.textContent);

  // Duplicar y eliminar.
  await enAmbos((p) => tarjetas(p)[0].querySelector('[title=Duplicar]').click());
  comparar('duplicar');
  await enAmbos((p) => tarjetas(p).at(-2).querySelector('[title="Eliminar sección"]').click());
  comparar('eliminar');

  // Deshacer/rehacer: botones y teclado (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y) fuera de los campos.
  await enAmbos((p) => boton(p, '↶ Deshacer').click());
  await enAmbos((p) => boton(p, '↶ Deshacer').click());
  comparar('deshacer x2');
  await enAmbos((p, w) => w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Z', ctrlKey: true, shiftKey: true, bubbles: true })));
  comparar('Ctrl+Shift+Z');
  await enAmbos((p, w) => w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })));
  comparar('Ctrl+Z');
  await enAmbos((p, w) => w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true })));
  comparar('Ctrl+Y');
  // Dentro de un campo de texto el atajo no es del compositor.
  await enAmbos((p, w) => p.querySelector('input[type=text]').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })));
  comparar('Ctrl+Z en un campo');
  o.botones_historial = [boton(rs, '↶ Deshacer').disabled, boton(rs, '↷ Rehacer').disabled];

  // Mismo JSON guardado: un cambio solo en Rust y el mismo solo en React.
  poner(rs.querySelector('.row.gap input[type=text]'), window, 'Guardada', 'input');
  await esperar(650);
  const jsonRs = localStorage.getItem(CLAVE);
  poner(rp().querySelector('.row.gap input[type=text]'), W, 'Guardada', 'input');
  await esperar(650);
  const jsonReact = localStorage.getItem(CLAVE);
  o.json_igual = sinIds(jsonRs) === sinIds(jsonReact) && jsonRs.length > 100;
  if (!o.json_igual) o.json = dif(sinIds(jsonRs), sinIds(jsonReact));
  comparar('título guardado');

  // Abrir un proyecto (el JSON de antes con otro título).
  const proyecto = JSON.parse(jsonRs);
  proyecto.title = 'Abierta desde archivo';
  const abrir = (p, w) => {
    const dt = new w.DataTransfer();
    dt.items.add(new w.File([JSON.stringify(proyecto, null, 2)], 'prueba.imelody.json', { type: 'application/json' }));
    const inp = p.querySelector('input[type=file][accept^=".json"]');
    inp.files = dt.files;
    inp.dispatchEvent(new w.Event('change', { bubbles: true }));
  };
  await enAmbos(abrir, 900);
  comparar('abrir');
  o.abierta = [rs.querySelector('.row.gap input[type=text]').value, boton(rs, '↶ Deshacer').disabled];
  // Un archivo que no es JSON: aviso y la canción no cambia. (Un JSON que no es una canción, React lo acepta y se
  // rompe al pintarlo; Rust lo rechaza con el mismo aviso: no se prueba en los dos.)
  const malo = (p, w) => {
    const dt = new w.DataTransfer();
    dt.items.add(new w.File(['esto no es un proyecto'], 'malo.json', { type: 'application/json' }));
    const inp = p.querySelector('input[type=file][accept^=".json"]');
    inp.files = dt.files;
    inp.dispatchEvent(new w.Event('change', { bubbles: true }));
  };
  await enAmbos(malo, 600);
  const aviso = (d) => d.querySelector('.workspace-main > p.notice-warn');
  o.aviso_malo = [aviso(document)?.textContent ?? null, aviso(rd)?.textContent ?? null];
  aviso(document)?.click();
  comparar('archivo no válido');

  // «Nueva» con la misma tonalidad en las dos barras (confirm respondido en la página, sin diálogo).
  await elegir(tonicaRs, 'G');
  await elegir(modoRs, 'major');
  poner(rd.querySelector('select[aria-label=Tónica]'), W, 'G', 'change');
  poner(rd.querySelector('select[aria-label=Modo]'), W, 'major', 'change');
  await esperar(300);
  let preguntas = 0;
  window.confirm = () => (preguntas++, true);
  W.confirm = () => (preguntas++, true);
  await enAmbos((p) => boton(p, 'Nueva').click(), 800);
  comparar('nueva');
  o.nueva = { preguntas, resumen: rs.querySelector(':scope > p.muted')?.textContent };

  o.casos = casos;
  o.ok = casos.every((c) => c.html_igual && c.svg_igual && c.valores_igual) && o.json_igual && o.guardada_al_abrir
    && o.abierta[0] === 'Abierta desde archivo' && o.abierta[1] === true && o.nueva.preguntas === 2
    && (o.aviso_malo[0] ?? '').startsWith('El archivo no es un proyecto iMelody válido.') && errores.length === 0;
} finally {
  Math.random = azar0;
  window.confirm = confirmar0;
  ifr?.remove();
  // Sale del compositor antes de devolver la canción del usuario (si no, la volvería a guardar al editar).
  if (tonica0 !== null) {
    await elegir(document.querySelector('select[aria-label=Tónica]'), tonica0);
    await elegir(document.querySelector('select[aria-label=Modo]'), modo0);
  }
  await tab('Melodías');
  restaurar();
}
return o;
