// «Tocar libre» (Escuchar) en Rust frente a la versión React (index.html en un iframe oculto del mismo origen).
// Corre en la app real del usuario, así que:
//  - guarda localStorage entero al empezar y lo deja exactamente igual al terminar;
//  - no graba muestras, no borra la toma, no exporta ni envía nada (FL Studio, Compositor, MIDI);
//  - lo que cambia en la progresión (añadir un acorde sugerido) se deshace con «↶ Deshacer» en las dos versiones, y
//    los selectores que se tocan vuelven a su valor;
//  - el audio, solo una señal sintética puesta en `imelodyIslands.afinador.streamPrueba` (y se quita al final).
const { tab, esperar, elegir, errores } = ayuda;
const o = {};

const copia = {};
for (let i = 0; i < localStorage.length; i++) {
  const k = localStorage.key(i);
  copia[k] = localStorage.getItem(k);
}
const restaurar = () => {
  for (const k of Object.keys(localStorage)) if (!(k in copia)) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(copia)) if (localStorage.getItem(k) !== v) localStorage.setItem(k, v);
};

// El script de FL se reescribe con cada cambio de la progresión: mientras dura la prueba no se toca (si se puede).
const fl = { dk: window.imelodyDesktop, orig: window.imelodyDesktop?.updateFlScript, ok: false };
try {
  if (fl.dk && fl.orig) {
    fl.dk.updateFlScript = async () => true;
    fl.ok = fl.dk.updateFlScript !== fl.orig;
  }
} catch {
  /* puente congelado: al final la progresión vuelve a la original y el script se reescribe igual que estaba */
}
o.fl_sin_tocar = fl.ok;
const prueba = window.imelodyIslands.afinador;
const pruebaAntes = prueba.streamPrueba;
let ifr = null;
let ctxAudio = null;

// DOM canónico: etiqueta, atributos ordenados (sin value/checked/selected, que React refleja como atributo y Leptos
// pone como propiedad; estilo leído del CSSOM y sin `transform`, que mueven las barras animadas), texto sin espacios.
const canon = (n) =>
  n.nodeType === 3
    ? n.textContent.replace(/\s+/g, '')
    : n.nodeType !== 1
      ? ''
      : '<' + n.tagName.toLowerCase() +
        [...n.attributes]
          .filter((a) => !['value', 'checked', 'selected'].includes(a.name) || (n.tagName === 'OPTION' && a.name === 'value'))
          .map((a) => a.name + '=' + (a.name === 'style' ? n.style.cssText.replace(/transform:[^;]*;?/g, '').replace(/;\s*$/, '').trim() : a.value.trim()))
          .sort()
          .join(' ') +
        '>' + [...n.childNodes].map(canon).join('') + '</>';
const dif = (a, b) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i >= a.length && a.length === b.length ? null : [a.slice(Math.max(0, i - 100), i + 160), b.slice(Math.max(0, i - 100), i + 160)];
};

try {
  const tieneTab = [...document.querySelectorAll('.tab')].some((b) => b.textContent.includes('Tocar libre'));
  if (!tieneTab) return { saltado: 'Con «Voz» como instrumento no hay pestaña «Tocar libre».' };
  await tab('Tocar libre');
  const rs = () => [...document.querySelectorAll('.workspace-main .panel')].find((p) => p.querySelector('h2')?.textContent.startsWith('Escuchar '));
  o.titulo = rs()?.querySelector('h2')?.textContent;

  // React en un iframe oculto, con la misma tonalidad y tempo que la barra de la app de Rust.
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
  const W = ifr.contentWindow;
  try {
    if (W.imelodyDesktop?.updateFlScript) W.imelodyDesktop.updateFlScript = async () => true;
  } catch {
    /* igual que arriba */
  }
  [...rd.querySelectorAll('.tab')].find((b) => b.textContent.includes('Tocar libre')).click();
  await esperar(1200);
  const elegirR = async (sel, valor) => {
    Object.getOwnPropertyDescriptor(W.HTMLSelectElement.prototype, 'value').set.call(sel, valor);
    sel.dispatchEvent(new W.Event('change', { bubbles: true }));
    await esperar(400);
  };
  const rangoR = async (inp, valor) => {
    Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype, 'value').set.call(inp, valor);
    inp.dispatchEvent(new W.Event('input', { bubbles: true }));
    inp.dispatchEvent(new W.Event('change', { bubbles: true }));
    await esperar(400);
  };
  for (const l of ['Tónica', 'Modo']) {
    const a = document.querySelector(`select[aria-label=${l}]`);
    const b = rd.querySelector(`select[aria-label=${l}]`);
    if (a && b && a.value !== b.value) await elegirR(b, a.value);
  }
  const tempoRs = document.querySelector('.tb-tempo')?.value;
  if (tempoRs && rd.querySelector('.tb-tempo')) await rangoR(rd.querySelector('.tb-tempo'), tempoRs);
  const rp = () => [...rd.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent.startsWith('Escuchar '));
  o.react_titulo = rp()?.querySelector('h2')?.textContent;

  const casos = [];
  const comparar = (nombre, sel = null) => {
    const a = sel ? rs().querySelector(sel) : rs();
    const b = sel ? rp().querySelector(sel) : rp();
    const ca = a ? canon(a) : 'NADA';
    const cb = b ? canon(b) : 'NADA';
    const d = dif(ca, cb);
    casos.push({ caso: nombre, igual: !d, ...(d ? { dif: d } : {}) });
  };
  const botonEn = (p, txt) => [...p.querySelectorAll('button')].find((b) => b.textContent.trim() === txt);
  const clicAmbos = async (f) => {
    f(rs())?.click();
    f(rp())?.click();
    await esperar(500);
  };
  const selPor = (p, texto) => [...p.querySelectorAll('.field')].find((f) => f.querySelector('label')?.textContent.trim() === texto)?.querySelector('select');
  const elegirAmbos = async (etiqueta, valor) => {
    await elegir(selPor(rs(), etiqueta), valor);
    await elegirR(selPor(rp(), etiqueta), valor);
    await esperar(200);
  };

  comparar('inicial');
  o.acordes_inicio = rs().querySelectorAll('.listen-prog-chord').length;

  // Reconocer: solo los de la tonalidad, y vuelta.
  const conjunto = selPor(rs(), 'Reconocer').value;
  await elegirAmbos('Reconocer', 'key');
  comparar('reconocer tonalidad');
  o.guardado_conjunto = localStorage.getItem('imelody.listen.chordset');
  await elegirAmbos('Reconocer', conjunto);

  // Capturar al tocar desactivado: aparece «＋ Añadir».
  const captura = (p) => [...p.querySelectorAll('label')].find((l) => l.textContent.includes('Capturar al tocar'))?.querySelector('input');
  await clicAmbos(captura);
  comparar('sin captura', '.card');
  await clicAmbos(captura);

  // Instrumento: piano y batería, y vuelta al de antes.
  const inst = rs().querySelector('select[aria-label="Instrumento que se escucha"]').value;
  for (const v of ['piano', 'drums', 'bass']) {
    await elegir(rs().querySelector('select[aria-label="Instrumento que se escucha"]'), v);
    await elegirR(rp().querySelector('select[aria-label="Instrumento que se escucha"]'), v);
    comparar(`instrumento ${v}`);
  }
  await elegir(rs().querySelector('select[aria-label="Instrumento que se escucha"]'), inst);
  await elegirR(rp().querySelector('select[aria-label="Instrumento que se escucha"]'), inst);
  o.instrumento_guardado = localStorage.getItem('imelody.listen.instrument') === inst;

  // Una sugerencia: «Practicar» abre la tarjeta del acorde (sin tocar nada).
  const practicar = (p) => p.querySelector('.listen-suggestion button[aria-label^="Practicar"]');
  if (practicar(rs())) {
    await clicAmbos(practicar);
    comparar('practicar sugerencia', '.listen-study');
    await clicAmbos((p) => botonEn(p, '✕ Cerrar y seguir capturando'));
  }

  // Añadir la primera sugerencia (se deshace después): progresión, sugerencias, práctica, melodía y FL.
  const anadir = (p) => p.querySelector('.listen-suggestion button[aria-label^="Añadir"]');
  if (anadir(rs())) {
    await clicAmbos(anadir);
    o.acordes_tras_anadir = rs().querySelectorAll('.listen-prog-chord').length;
    o.aviso_deshacer = rs().querySelector('.listen-undo')?.textContent;
    comparar('añadido');
    // Duración: 2 compases (y vuelta).
    await elegirAmbos('Duración', '8');
    comparar('2 compases', '.listen-send');
    await elegirAmbos('Duración', '4');
    // Melodía: abrir y cerrar.
    await clicAmbos((p) => botonEn(p, 'Tocar notas sobre estos acordes'));
    comparar('melodía abierta');
    await clicAmbos((p) => botonEn(p, '■ Terminar melodía'));
    // Clic en el acorde añadido: tarjeta de práctica y «¿No era…?».
    await clicAmbos((p) => [...p.querySelectorAll('.listen-prog-main')].at(-1));
    comparar('estudio del añadido', '.listen-study');
    comparar('corregir', '.listen-fix');
    await clicAmbos((p) => botonEn(p, '✕ Cerrar y seguir capturando'));
    // Deshacer hasta volver a la progresión del principio.
    for (let i = 0; i < 5 && rs().querySelector('.listen-prog-chord') && rs().querySelectorAll('.listen-prog-chord').length > o.acordes_inicio; i++) {
      await clicAmbos((p) => botonEn(p, '↶ Deshacer'));
    }
    o.acordes_tras_deshacer = rs().querySelectorAll('.listen-prog-chord').length;
    comparar('deshecho');
  }

  // Sesión: misma clave y forma que React.
  const ses = JSON.parse(localStorage.getItem('imelody.listen.session') ?? '{}');
  o.sesion = { claves: Object.keys(ses), acordes: ses.chords?.length, melodia: ses.melody?.length, toma: ses.take === null ? null : typeof ses.take };
  o.sesion_igual = localStorage.getItem('imelody.listen.session') === copia['imelody.listen.session'] || copia['imelody.listen.session'] === undefined;
  ifr.remove();
  ifr = null;

  // Señal sintética (solo Rust; React no lee streamPrueba). Sin capturar, para no guardar nada.
  const capturaAntes = captura(rs()).checked;
  if (capturaAntes) captura(rs()).click();
  await esperar(200);
  ctxAudio = new AudioContext();
  const dest = ctxAudio.createMediaStreamDestination();
  const g = ctxAudio.createGain();
  g.gain.value = 0.15;
  g.connect(dest);
  const osc = [];
  const tocar = (hzs) => {
    osc.splice(0).forEach((x) => x.stop());
    for (const hz of hzs) {
      const x = ctxAudio.createOscillator();
      x.type = 'sawtooth';
      x.frequency.value = hz;
      x.connect(g);
      x.start();
      osc.push(x);
    }
  };
  const leer = () => ({
    ahora: rs().querySelector('.listen-now')?.innerText.replace(/\s+/g, ' ').trim(),
    nivel: rs().querySelector('.listen-level')?.innerText.replace(/\s+/g, ' ').trim(),
    boton: [...rs().querySelectorAll('button')].find((b) => /escuchar|Conectando/.test(b.textContent) && b.closest('.row'))?.textContent,
    error: rs().querySelector('.notice-warn')?.textContent ?? null,
  });
  prueba.streamPrueba = dest.stream;
  const inst2 = rs().querySelector('select[aria-label="Instrumento que se escucha"]').value;
  if (inst2 !== 'electric') await elegir(rs().querySelector('select[aria-label="Instrumento que se escucha"]'), 'electric');
  tocar([130.81, 164.81, 196.0]); // Do mayor (C3 E3 G3)
  botonEn(rs(), 'Empezar a escuchar')?.click();
  await esperar(3500);
  o.do_mayor = leer();
  tocar([220]); // La3 sola
  await esperar(2500);
  o.la3 = leer();
  osc.splice(0).forEach((x) => x.stop());
  await esperar(1200);
  o.silencio = leer();
  botonEn(rs(), '■ Dejar de escuchar')?.click();
  await esperar(400);
  o.parado = leer();
  if (inst2 !== 'electric') await elegir(rs().querySelector('select[aria-label="Instrumento que se escucha"]'), inst2);
  if (captura(rs()).checked !== capturaAntes) captura(rs()).click();
  o.acordes_final = rs().querySelectorAll('.listen-prog-chord').length;

  o.casos = casos;
  o.ok =
    casos.every((c) => c.igual) &&
    o.acordes_final === o.acordes_inicio &&
    (o.acordes_tras_deshacer === undefined || o.acordes_tras_deshacer === o.acordes_inicio) &&
    /escuchar/i.test(o.parado.boton ?? '') &&
    errores.length === 0;
} finally {
  prueba.streamPrueba = pruebaAntes;
  if (ctxAudio) await ctxAudio.close().catch(() => {});
  if (ifr) ifr.remove();
  try {
    if (fl.ok) fl.dk.updateFlScript = fl.orig;
  } catch {
    /* nada */
  }
  await esperar(300);
  restaurar();
}
o.storage_restaurado = Object.keys(copia).length === localStorage.length && Object.entries(copia).every(([k, v]) => localStorage.getItem(k) === v);
return o;
