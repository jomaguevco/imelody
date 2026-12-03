const { tab, seccion, elegir, esperar } = ayuda;
await tab('Escalas');
const s = seccion();
const o = { titulo: s.querySelector('h2').textContent, notas: s.querySelector('p.muted').textContent, pentagrama: !!s.querySelector('.notation svg') };
await elegir(document.querySelector('select[aria-label=Tónica]'), 'A');
await elegir(document.querySelector('select[aria-label=Modo]'), 'minor');
o.la_menor = seccion().querySelector('p.muted').textContent;
o.acordes = [...seccion().querySelectorAll('.chips')[1].children].map((c) => c.firstChild.textContent);
return o;
