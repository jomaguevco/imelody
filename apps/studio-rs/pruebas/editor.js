// «Escribir partitura» en Rust frente a la versión React (index.html en un iframe del mismo origen): mismo HTML y
// mismo pentagrama al añadir notas clicando, con otras figuras/alteraciones/compás, letra, cursor al reproducir,
// borrar y vaciar. No exporta (las descargas abrirían diálogos). No toca datos guardados (y por si acaso, deja
// localStorage como estaba).
const { tab, seccion, elegir, esperar, errores } = ayuda;
const o = {};
const foto = { ...localStorage };
const restaurar = () => {
  for (const k of Object.keys(localStorage)) if (!(k in foto)) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(foto)) if (localStorage.getItem(k) !== v) localStorage.setItem(k, v);
};
let ifr = null;
try {
  await tab('Escribir partitura');
  const rs = seccion();
  o.titulo = rs.querySelector('h2')?.textContent;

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
  [...rd.querySelectorAll('.tab')].find((b) => b.textContent.includes('Escribir partitura')).click();
  await esperar(1200);
  const W = ifr.contentWindow;
  const rp = () => [...rd.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent === 'Editor de partitura');
  o.react_titulo = rp()?.querySelector('h2').textContent;

  const canon = (n) => n.nodeType === 3 ? n.textContent.replace(/\s+/g, '') : n.nodeType !== 1 ? '' : '<' + n.tagName + [...n.attributes].filter((a) => !['value', 'checked', 'selected'].includes(a.name) || n.tagName === 'OPTION' && a.name === 'value').map((a) => a.name + '=' + (a.name === 'style' ? a.value.replace(/;\s*$/, '') : a.value).trim()).sort().join(' ') + '>' + [...n.childNodes].map(canon).join('') + '</>';
  const dif = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i >= a.length && a.length === b.length ? null : [a.slice(Math.max(0, i - 80), i + 120), b.slice(Math.max(0, i - 80), i + 120)]; };
  // Sin el SVG (se compara aparte, sin los ids de VexFlow) ni el <textarea> (React pone el texto inicial como hijo).
  const limpio = (p) => {
    const c = p.cloneNode(true);
    c.querySelectorAll('.score-staff, textarea').forEach((x) => x.replaceChildren());
    // El cursor solo se mueve en Rust (no se reproduce en el iframe): su estilo se compara aparte al principio.
    c.querySelectorAll('.score-cursor').forEach((x) => x.removeAttribute('style'));
    return canon(c);
  };
  const svg = (p) => (p.querySelector('.score-staff svg')?.innerHTML ?? '').replace(/vf-auto\d+/g, 'vf');
  const estado = (p) => p.querySelector('.row.gap > span.muted')?.textContent;
  const comparar = (nombre) => {
    const a = limpio(rs), b = limpio(rp());
    return { caso: nombre, rust: estado(rs), react: estado(rp()), html_igual: a === b, svg_igual: svg(rs) === svg(rp()) && svg(rs).length > 0, dif: dif(a, b) };
  };
  const boton = (p, f) => [...p.querySelectorAll('button')].find(f);
  const casos = [];
  casos.push(comparar('inicial'));
  o.cursor = [rs.querySelector('.score-cursor').style.cssText, rp().querySelector('.score-cursor').style.cssText];
  o.lienzo = [rs.querySelector('.score-inner').style.cssText, rp().querySelector('.score-inner').style.cssText];

  // Clic en el pentagrama a la misma altura en los dos.
  const clic = (p, win, dy) => {
    const s = p.querySelector('.score-staff');
    const r = s.querySelector('svg').getBoundingClientRect();
    s.dispatchEvent(new win.MouseEvent('click', { bubbles: true, clientX: r.left + 200, clientY: r.top + dy }));
  };
  for (const [dy, figura, alteracion] of [[40, null, null], [70, 'Corchea', '♯'], [95, 'Blanca', '♭'], [120, 'Semicorchea', '♮'], [10, 'Negra c/puntillo', null]]) {
    for (const [p, win] of [[rs, window], [rp(), W]]) {
      if (figura) boton(p, (b) => b.title === figura).click();
      if (alteracion) boton(p, (b) => b.textContent === alteracion).click();
    }
    await esperar(150);
    clic(rs, window, dy);
    clic(rp(), W, dy);
    await esperar(300);
    casos.push(comparar(`clic ${dy} ${figura ?? ''} ${alteracion ?? ''}`));
  }
  // Compás 3/4.
  const elegirR = async (sel, valor) => {
    Object.getOwnPropertyDescriptor(W.HTMLSelectElement.prototype, 'value').set.call(sel, valor);
    sel.dispatchEvent(new W.Event('change', { bubbles: true }));
    await esperar(300);
  };
  await elegir(rs.querySelector('select'), '3');
  await elegirR(rp().querySelector('select'), '3');
  casos.push(comparar('3/4'));

  // Letra.
  const letra = async (t, win, valor) => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set.call(t, valor);
    t.dispatchEvent(new win.Event('input', { bubbles: true }));
    await esperar(200);
  };
  await letra(rs.querySelector('textarea'), window, '  la  vi-da es   be lla  ');
  await letra(rp().querySelector('textarea'), W, '  la  vi-da es   be lla  ');
  casos.push({ ...comparar('letra'), silabas: [...rs.querySelectorAll('.score-syllable')].map((s) => s.textContent + '@' + s.style.left).join(' ') });

  // Reproducir: cursor visible y una sílaba activa; Detener lo oculta.
  boton(rs, (b) => b.textContent.includes('Reproducir')).click();
  await esperar(700);
  const cursor = rs.querySelector('.score-cursor');
  o.reproduciendo = { boton: boton(rs, (b) => b.textContent.includes('Detener'))?.textContent, opacidad: cursor.style.opacity, transform: cursor.style.transform, activa: rs.querySelector('.score-syllable.active')?.textContent };
  boton(rs, (b) => b.textContent.includes('Detener')).click();
  await esperar(200);
  o.detenido = { boton: boton(rs, (b) => b.textContent.includes('Reproducir'))?.textContent, opacidad: cursor.style.opacity, activa: !!rs.querySelector('.score-syllable.active') };
  await window.imelodyIslands.player.stop();

  // Borrar la última y vaciar.
  for (const p of [rs, rp()]) boton(p, (b) => b.textContent.includes('Borrar última')).click();
  await esperar(300);
  casos.push(comparar('borrar última'));
  for (const p of [rs, rp()]) boton(p, (b) => b.textContent === 'Vaciar').click();
  await esperar(300);
  const vacio = comparar('vacío');
  vacio.svg_igual = svg(rs) === svg(rp());
  casos.push(vacio);
  o.vacio = { estado: estado(rs), deshabilitados: [...rs.querySelectorAll('.row:not(.gap) button')].map((b) => b.textContent + (b.disabled ? '(x)' : '')).join(' ') };
  o.casos = casos;
  o.ok = casos.every((c) => c.html_igual && c.svg_igual && c.rust === c.react) && o.cursor[0] === o.cursor[1] && o.lienzo[0] === o.lienzo[1] && o.reproduciendo.opacidad === '1' && !!o.reproduciendo.activa
    && o.detenido.opacidad === '0' && !o.detenido.activa && o.vacio.estado === '0 notas · última: —' && errores.length === 0;
} finally {
  ifr?.remove();
  restaurar();
}
return o;
