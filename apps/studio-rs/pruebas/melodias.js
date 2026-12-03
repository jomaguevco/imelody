// «Melodías» en Rust frente a la versión React (index.html en un iframe del mismo origen):
// mismas melodías (texto de estado y SVG del pentagrama) con varias opciones, y grabación con el teclado en pantalla.
const { tab, seccion, elegir, esperar, errores } = ayuda;
localStorage.removeItem('imelody.midi.record');
await tab('Melodías');
const rs = seccion();
const o = {};
o.titulo = rs.querySelector('h2').textContent;
o.textos = rs.innerText.slice(0, 400);

// React en un iframe.
const ifr = document.createElement('iframe');
ifr.style.cssText = 'width:1400px;height:1000px;position:absolute;left:-3000px';
ifr.src = '/index.html';
document.body.appendChild(ifr);
let rd;
for (let i = 0; i < 120 && !rd; i++) {
  await esperar(250);
  rd = ifr.contentDocument;
  if (!rd || !rd.querySelector('.tab')) rd = null;
}
const rtab = [...rd.querySelectorAll('.tab')].find((b) => b.textContent.includes('Melodías'));
rtab.click();
await esperar(1200);
const rpanel = () => [...rd.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent === 'Descubridor de melodías');
const rp = rpanel();
o.react_titulo = rp?.querySelector('h2').textContent;
const elegirR = async (sel, valor) => {
  const setter = Object.getOwnPropertyDescriptor(ifr.contentWindow.HTMLSelectElement.prototype, 'value').set;
  setter.call(sel, valor);
  sel.dispatchEvent(new ifr.contentWindow.Event('change', { bubbles: true }));
  await esperar(400);
};
const rangoR = async (inp, valor) => {
  const setter = Object.getOwnPropertyDescriptor(ifr.contentWindow.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, valor);
  inp.dispatchEvent(new ifr.contentWindow.Event('input', { bubbles: true }));
  await esperar(400);
};
const rango = async (inp, valor) => { inp.value = valor; inp.dispatchEvent(new Event('input', { bubbles: true })); await esperar(300); };
const estado = (p) => [...p.querySelectorAll('.row span.muted')].find((s) => s.textContent.startsWith('semilla'))?.textContent;
const svg = (p) => (p.querySelector('.notation svg')?.innerHTML ?? '').replace(/vf-auto\d+/g, 'vf');
// DOM canónico: etiqueta, atributos ordenados (estilo sin «;» final; sin value/checked/selected, que React refleja
// como atributo y Leptos pone como propiedad), texto sin espacios; sin comentarios.
const canon = (n) => n.nodeType === 3 ? n.textContent.replace(/\s+/g, '') : n.nodeType !== 1 ? '' : '<' + n.tagName + [...n.attributes].filter((a) => !['value', 'checked', 'selected'].includes(a.name) || n.tagName === 'OPTION' && a.name === 'value').map((a) => a.name + '=' + (a.name === 'style' ? a.value.replace(/;\s*$/, '') : a.value).trim()).sort().join(' ') + '>' + [...n.childNodes].map(canon).join('') + '</>';
const comparar = (nombre) => ({
  caso: nombre,
  rust: estado(rs),
  react: estado(rpanel()),
  svg_igual: svg(rs) === svg(rpanel()) && svg(rs).length > 0,
  html_controles_igual: [0, 1].every((i) => canon(rs.querySelectorAll('.row.gap')[i]) === canon(rpanel().querySelectorAll('.row.gap')[i])),
});
const dif = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i >= a.length && a.length === b.length ? null : [a.slice(Math.max(0, i - 80), i + 120), b.slice(Math.max(0, i - 80), i + 120)]; };
o.dif0 = dif(canon(rs.querySelectorAll('.row.gap')[0]), canon(rpanel().querySelectorAll('.row.gap')[0]));
o.dif1 = dif(canon(rs.querySelectorAll('.row.gap')[1]), canon(rpanel().querySelectorAll('.row.gap')[1]));
o.difc = dif(canon(rs.querySelector('.card')), canon(rpanel().querySelector('.card')));
const casos = [];
casos.push(comparar('inicial'));
const sel = (p, i) => p.querySelectorAll('select')[i];
for (const [i, v, nombre] of [[1, 'arch', 'contorno arco'], [2, '8', '8 compases'], [0, 'dorian', 'dórica'], [3, null, 'otra progresión']]) {
  if (v === null) {
    const opts = [...sel(rs, 3).options].map((x) => x.value);
    await elegir(sel(rs, 3), opts[2]);
    await elegirR(sel(rpanel(), 3), opts[2]);
  } else {
    await elegir(sel(rs, i), v);
    await elegirR(sel(rpanel(), i), v);
  }
  casos.push(comparar(nombre));
}
await rango(rs.querySelector('input[type=range]'), '0.9');
await rangoR(rpanel().querySelector('input[type=range]'), '0.9');
casos.push({ ...comparar('densidad 90%'), etiqueta: rs.querySelectorAll('.field label')[3].textContent });
const chk = (p) => p.querySelector('input[type=checkbox]');
chk(rs).click(); chk(rpanel()).click();
await esperar(500);
casos.push({ ...comparar('sin progresión'), selects: rs.querySelectorAll('select').length });
// Tonalidad de la barra: A menor en Rust; en React su propia barra.
await elegir(document.querySelector('select[aria-label=Tónica]'), 'A');
await elegir(document.querySelector('select[aria-label=Modo]'), 'minor');
await elegirR(rd.querySelector('select[aria-label=Tónica]'), 'A');
await elegirR(rd.querySelector('select[aria-label=Modo]'), 'minor');
chk(rs).click(); chk(rpanel()).click();
await esperar(500);
casos.push({ ...comparar('A menor con progresión'), escala: sel(rs, 0).value, plantilla: sel(rs, 3).value, plantillaR: sel(rpanel(), 3).value });
o.casos = casos;

// Botones.
const boton = (txt) => [...rs.querySelectorAll('button')].find((b) => b.textContent.trim() === txt);
boton('Nueva variación').click();
await esperar(400);
o.tras_variacion = estado(rs);
boton('Escuchar').click();
await esperar(600);
boton('Exportar MIDI').click();
await esperar(600);
await window.imelodyIslands.player.stop();

// Grabación con el teclado en pantalla (sin metrónomo, para no esperar la cuenta atrás).
const card = rs.querySelector('.card');
o.card = card.innerText.slice(0, 300);
o.estado_midi = card.querySelector('.midi-status')?.className + ' / ' + card.querySelector('.midi-status')?.textContent;
o.react_estado_midi = rpanel().querySelector('.card .midi-status')?.className + ' / ' + rpanel().querySelector('.card .midi-status')?.textContent;
o.card_html_igual = canon(card) === canon(rpanel().querySelector('.card'));
card.querySelector('input[type=checkbox]').click();
await esperar(200);
[...card.querySelectorAll('.seg button')][0].click();
await esperar(200);
o.ajustes_guardados = localStorage.getItem('imelody.midi.record');
[...card.querySelectorAll('button')].find((b) => b.textContent.includes('Grabar')).click();
await esperar(300);
const kb = await window.imelodyIslands.midiKeyboard();
for (const m of [60, 62, 64, 65, 67]) {
  kb.press(m);
  await esperar(220);
  kb.release(m);
  await esperar(30);
}
o.grabando = card.querySelector('.row').nextElementSibling.nextElementSibling.lastElementChild.textContent;
[...card.querySelectorAll('button')].find((b) => b.textContent.includes('Detener')).click();
await esperar(500);
o.grabada = [...card.querySelectorAll('span.muted')].map((s) => s.textContent).find((t) => t.includes('compases'));
o.grabada_svg = !!card.querySelector('.notation svg');
o.botones_grabada = [...card.querySelectorAll('.row')].filter((r) => r.querySelector('.spacer')).at(-1)?.innerText;
[...card.querySelectorAll('button')].find((b) => b.textContent.includes('Descartar')).click();
await esperar(300);
o.tras_descartar = !card.querySelector('.notation');
ifr.remove();
o.ok = !o.dif0 && !o.dif1 && !o.difc && o.card_html_igual && o.casos.every((c) => c.rust === c.react && c.svg_igual && c.html_controles_igual)
  && o.grabada === '5 notas · 1 compases' && o.grabada_svg && o.tras_descartar && o.ajustes_guardados === '{"metronome":false,"grid":0.5}' && errores.length === 0;
return o;
