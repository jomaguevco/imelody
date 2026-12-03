// En la app de escritorio: «Obras» en Rust contra la de React (index.html en un iframe) con la biblioteca real.
const { tab, esperar } = ayuda;
const texto = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : 'SIN PANEL');
const o = {};
for (const inst of ['Piano', 'Guitarra', 'Voz']) {
  document.querySelector(`.inst-pick-row button[title="${inst}"]`).click();
  await esperar(600);
  await tab('Obras');
  await esperar(1500);
  o[inst] = texto(document.querySelector('.panel.works'));
}
const fr = document.createElement('iframe');
fr.style.cssText = 'position:fixed;left:-5000px;width:1400px;height:1000px';
fr.src = 'index.html';
document.body.appendChild(fr);
for (let i = 0; i < 80 && !fr.contentDocument?.querySelector('nav.tabs'); i++) await esperar(250);
await esperar(2500);
const w = fr.contentWindow;
const r = {};
for (const inst of ['Piano', 'Guitarra', 'Voz']) {
  w.document.querySelector(`.inst-pick-row button[title="${inst}"]`).click();
  await esperar(600);
  [...w.document.querySelectorAll('.tab')].find((b) => b.textContent.startsWith('Obras')).click();
  await esperar(1500);
  r[inst] = texto(w.document.querySelector('.panel.works'));
}
fr.remove();
document.querySelector('.inst-pick-row button[title="Piano"]').click();
await esperar(300);
return { iguales: Object.keys(o).map((k) => [k, o[k] === r[k]]), rust: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.slice(0, 300)])), react: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.slice(0, 300)])) };
