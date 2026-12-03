// «Círculo de quintas»: interactúa con la versión en Rust y la compara, nodo a nodo, con la de React (index.html en
// un iframe del mismo origen) en cada modo y tras elegir tonalidad.
const { tab, seccion, esperar, errores } = ayuda;

// Árbol normalizado: etiqueta, atributos (números redondeados, estilos canónicos) y texto.
const tmp = document.createElement('div');
const redondear = (v) => v.replace(/-?\d+\.\d+(e-?\d+)?/g, (n) => (Math.abs(+n) < 1e-6 ? 0 : +(+n).toFixed(3)).toString());
const canon = (el) => {
  if (el.nodeType === 3) return el.textContent ? el.textContent : null;
  if (el.nodeType !== 1) return null;
  const attrs = [...el.attributes]
    .filter((a) => a.name !== 'key')
    .map((a) => {
      let v = a.value;
      if (a.name === 'style') { tmp.setAttribute('style', v); v = tmp.style.cssText; }
      if (a.name === 'class') v = v.trim();
      return `${a.name}=${redondear(v)}`;
    })
    .sort();
  // Une los textos contiguos (React y Leptos los parten distinto).
  const hijos = [];
  for (const c of el.childNodes) {
    const x = canon(c);
    if (x === null) continue;
    if (typeof x === 'string' && typeof hijos[hijos.length - 1] === 'string') hijos[hijos.length - 1] += x;
    else hijos.push(x);
  }
  return { t: el.tagName.toLowerCase(), a: attrs, h: hijos };
};
const diferencias = (a, b, ruta = '', out = []) => {
  if (out.length > 10) return out;
  if (typeof a === 'string' || typeof b === 'string') {
    if (a !== b) out.push(`${ruta}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
    return out;
  }
  if (a.t !== b.t) { out.push(`${ruta}: <${a.t}> ≠ <${b.t}>`); return out; }
  if (a.a.join('|') !== b.a.join('|')) out.push(`${ruta}/${a.t} attrs: ${a.a.filter((x) => !b.a.includes(x))} ≠ ${b.a.filter((x) => !a.a.includes(x))}`);
  if (a.h.length !== b.h.length) out.push(`${ruta}/${a.t}: ${a.h.length} hijos ≠ ${b.h.length}`);
  for (let i = 0; i < Math.min(a.h.length, b.h.length); i++) diferencias(a.h[i], b.h[i], `${ruta}/${a.t}[${i}]`, out);
  return out;
};

// React en un iframe.
const marco = document.createElement('iframe');
marco.style.cssText = 'width:1400px;height:1000px;position:absolute;left:-3000px';
marco.src = '/index.html';
document.body.appendChild(marco);
let rd;
for (let i = 0; i < 80; i++) {
  await esperar(250);
  rd = marco.contentDocument;
  if (rd?.querySelector('.tab')) break;
}
const tabReact = async (texto) => { [...rd.querySelectorAll('.tab')].find((b) => b.textContent.includes(texto)).click(); await esperar(800); };
const panelReact = () => [...rd.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent === 'Círculo de quintas');
const panelRs = () => [...document.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent === 'Círculo de quintas');
await tabReact('Círculo');
await tab('Círculo');

const comparar = () => diferencias(canon(panelRs()), canon(panelReact()));
const modoBtn = async (panel, i) => { panel.querySelectorAll('.seg button')[i].click(); await esperar(300); };
const o = { titulo: seccion().querySelector('h2')?.textContent, comparaciones: {} };
o.comparaciones.inicial = comparar();
for (const [i, n] of [[1, 'armaduras'], [2, 'acordes'], [0, 'relaciones']]) {
  await modoBtn(panelRs(), i);
  await modoBtn(panelReact(), i);
  o.comparaciones[n] = comparar();
}

// Elegir tonalidad pulsando un sector: el 4.º sector mayor (A) y el sector menor de la posición 1 (Em).
const sectores = () => panelRs().querySelectorAll('path.cof-sector');
sectores()[3 * 2].dispatchEvent(new MouseEvent('click', { bubbles: true }));
await esperar(400);
o.tras_A = { barra: document.querySelector('select[aria-label=Tónica]')?.value, modo: document.querySelector('select[aria-label=Modo]')?.value, centro: panelRs().querySelector('.cof-center-key').textContent, h3: panelRs().querySelector('h3').textContent, kv: [...panelRs().querySelectorAll('.kv')].map((k) => k.textContent) };
// React con la misma tonalidad (su barra) para compararlo.
const rSel = (l) => rd.querySelector(`select[aria-label=${l}]`);
// React controla los selects: usa el setter nativo para que onChange lo vea.
const setNativo = async (sel, v) => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, v); sel.dispatchEvent(new Event('change', { bubbles: true })); await esperar(400); };
if (rSel('Tónica')) { await setNativo(rSel('Tónica'), 'A'); await setNativo(rSel('Modo'), 'major'); }
else panelReact().querySelectorAll('path.cof-sector')[6].dispatchEvent(new MouseEvent('click', { bubbles: true }));
await esperar(300);
o.comparaciones.A_mayor = comparar();

sectores()[1 * 2 + 1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
await esperar(400);
o.tras_Em = { barra: document.querySelector('select[aria-label=Tónica]')?.value, modo: document.querySelector('select[aria-label=Modo]')?.value, centro: panelRs().querySelector('.cof-center-key').textContent + ' ' + panelRs().querySelector('.cof-center-sub').textContent };
panelReact().querySelectorAll('path.cof-sector')[3].dispatchEvent(new MouseEvent('click', { bubbles: true }));
await esperar(400);
await modoBtn(panelRs(), 2);
await modoBtn(panelReact(), 2);
o.comparaciones.Em_acordes = comparar();
o.romanos_Em = [...panelRs().querySelectorAll('.cof-roman')].map((t) => t.textContent);

// Hover: muestra la distancia.
sectores()[5 * 2].dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
sectores()[5 * 2].dispatchEvent(new MouseEvent('mouseenter'));
await esperar(200);
o.hover = [...panelRs().querySelectorAll('.kv')].at(-1).textContent;
sectores()[5 * 2].dispatchEvent(new MouseEvent('mouseleave'));
await esperar(200);
o.sin_hover = [...panelRs().querySelectorAll('.kv')].at(-1).textContent;

// Botones: modular a la V (Em → Bm), escuchar, acordes y centro (sonido, sin errores).
[...panelRs().querySelectorAll('button')].find((b) => b.textContent.includes('Modular')).click();
await esperar(400);
o.tras_V = panelRs().querySelector('h3').textContent;
[...panelRs().querySelectorAll('button')].find((b) => b.textContent.includes('Escuchar')).click();
panelRs().querySelector('.chips .chip').click();
panelRs().querySelectorAll('svg > circle')[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
await esperar(800);
marco.remove();
return o;
