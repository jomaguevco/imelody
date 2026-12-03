// «Instrumentos»: elige instrumento, acorde y escala, comprueba lo que se pinta y lo compara con la versión React
// (index.html en un iframe del mismo origen, mismos pasos): el HTML de la sección debe ser idéntico.
const { tab, seccion, elegir, esperar, errores } = ayuda;

// Normaliza el HTML para comparar: sin comentarios ni nodos de texto vacíos, estilos y atributos tal como los lee el DOM.
const normal = (el) => {
  const c = el.cloneNode(true);
  const w = document.createTreeWalker(c, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_TEXT);
  const quitar = [];
  while (w.nextNode()) if (w.currentNode.nodeType === 8 || w.currentNode.textContent === '') quitar.push(w.currentNode);
  quitar.forEach((n) => n.remove());
  c.querySelectorAll('*').forEach((e) => {
    // `selected` en <option> lo pone el port a propósito (el valor del select se conserva al rehacer la lista).
    const attrs = [...e.attributes].filter((a) => !(e.tagName === 'OPTION' && a.name === 'selected')).map((a) => [a.name, a.name === 'style' ? e.style.cssText : a.value]).sort();
    [...e.attributes].forEach((a) => e.removeAttribute(a.name));
    attrs.forEach(([k, v]) => e.setAttribute(k, v));
  });
  c.normalize();
  return c.innerHTML;
};

// Pasos comunes a las dos versiones; devuelve lo que se ve en cada uno.
const pasos = async (doc, sec, elegirEn) => {
  const s = () => sec();
  const boton = (txt) => { if (!s()) throw new Error('sin sección antes de ' + txt + ': ' + doc.querySelector('.workspace-main')?.innerText.slice(0, 200)); return [...s().querySelectorAll('button')].find((b) => b.textContent.trim() === txt); };
  const capturas = {};
  const foto = (n) => (capturas[n] = !s() ? { html: "SIN SECCIÓN", h3: "", explica: "" } : { html: normal(s()), h3: s().querySelector('h3').textContent, explica: s().querySelector('.explain').textContent });
  boton('Guitarra').click(); await esperar(300);
  foto('guitarra_C');
  await elegirEn(s().querySelectorAll('select')[0], 'F'); // fundamental Fa → cejilla
  foto('guitarra_F');
  await elegirEn(s().querySelectorAll('select')[1], 'minor7');
  foto('guitarra_Fm7');
  boton('Grados').click(); await esperar(300);
  foto('guitarra_Fm7_grados');
  boton('Notas').click(); await esperar(200);
  boton('Piano').click(); await esperar(300);
  foto('piano_Fm7');
  boton('Escala').click(); await esperar(300);
  await elegirEn(s().querySelectorAll('select')[1], 'dorian');
  foto('piano_dorico');
  boton('Violín').click(); await esperar(300);
  foto('violin_dorico');
  boton('Acorde').click(); await esperar(300);
  for (const i of ['Ukelele', 'Bajo', 'Charango']) {
    boton(i).click(); await esperar(300);
    foto(i);
  }
  await elegirEn(s().querySelectorAll('select')[0], 'Ab');
  await elegirEn(s().querySelectorAll('select')[1], 'diminished7');
  foto('charango_Abdim7');
  // Sonidos: clic en una posición, una tecla, un chip y los botones (no deben dar errores).
  boton('Guitarra').click(); await esperar(300);
  s().querySelector('.fret-dot')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  s().querySelector('.chip').click();
  boton('▶ Escuchar').click();
  boton('▶ Rasguear')?.click();
  await esperar(400);
  return capturas;
};

await tab('Instrumentos');
const s = seccion();
const o = {
  titulo: s.querySelector('h2').textContent,
  inicio: s.querySelector('h3').textContent,
  instrumento: s.querySelector('.seg .active')?.textContent,
};
const rs = await pasos(document, seccion, elegir);
o.rs = Object.fromEntries(Object.entries(rs).map(([k, v]) => [k, v.h3 + ' | ' + v.explica.slice(0, 60)]));
o.diagrama_F = rs.guitarra_F.html.includes('<rect') ? 'cejilla' : 'sin cejilla';
o.digitacion_F = new DOMParser().parseFromString(rs.guitarra_F.html, 'text/html').querySelector('.chord-diagram .muted')?.textContent;
o.teclas_piano = (rs.piano_Fm7.html.match(/class="key /g) || []).length;

// La versión React, con los mismos pasos.
const ifr = document.createElement('iframe');
ifr.style.cssText = 'width:1400px;height:1000px;position:fixed;left:0;top:0;opacity:0';
ifr.src = '/index.html';
document.body.appendChild(ifr);
for (let i = 0; i < 80 && !ifr.contentDocument?.querySelector('.tab'); i++) await esperar(250);
const d = ifr.contentDocument;
o.erroresReact = [];
ifr.contentWindow.addEventListener('error', (e) => o.erroresReact.push(String(e.message).slice(0, 300)));
const oeR = ifr.contentWindow.console.error;
ifr.contentWindow.console.error = (...a) => { o.erroresReact.push(a.map(String).join(' ').slice(0, 300)); oeR(...a); };
// La app React cambia de sección al terminar de cargar la biblioteca: se espera a que acabe.
for (let i = 0; i < 120 && d.body.innerText.includes('Abriendo tus partituras'); i++) await esperar(250);
await esperar(500);
[...d.querySelectorAll('.tab')].find((b) => b.textContent.includes('Instrumentos')).click();
await esperar(800);
const secR = () => [...d.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent.startsWith('Instrumentos'));
const elegirR = async (sel, valor) => {
  const set = Object.getOwnPropertyDescriptor(ifr.contentWindow.HTMLSelectElement.prototype, 'value').set;
  set.call(sel, valor);
  sel.dispatchEvent(new ifr.contentWindow.Event('change', { bubbles: true }));
  await esperar(300);
};
if (!secR()) return { ...o, react: 'no se encontró la sección React', errores };
let re = {};
try { re = await pasos(d, secR, elegirR); } catch (e) { return { ...o, fallo: String(e), erroresReact: o.erroresReact, errores }; }
o.diferencias = Object.keys(rs).filter((k) => rs[k].html !== re[k]?.html);
if (o.diferencias.length) {
  const k = o.diferencias[0], a = rs[k].html, b = re[k].html;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  o.primera = { paso: k, rs: a.slice(Math.max(0, i - 120), i + 160), react: b.slice(Math.max(0, i - 120), i + 160) };
}
o.iguales = Object.keys(rs).length - o.diferencias.length;
return o;
