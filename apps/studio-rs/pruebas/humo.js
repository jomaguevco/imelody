// Recorre todas las secciones del menú (con cada instrumento) y comprueba que cada una pinta algo y sin errores.
const { tab, esperar, errores } = ayuda;
const r = {};
for (const inst of [0, 1, 5]) {
  document.querySelectorAll('.inst-pick-row button')[inst].click();
  await esperar(500);
  for (const b of [...document.querySelectorAll('.tab')]) {
    const nombre = b.textContent.trim();
    b.click();
    await esperar(700);
    const visible = [...document.querySelector('.workspace-main').children].find((c) => c.style.display !== 'none' && c.tagName !== 'P');
    r[nombre] = (visible?.innerText ?? '').trim().slice(0, 40) || 'VACÍA';
  }
}
document.querySelectorAll('.inst-pick-row button')[0].click();
return { secciones: r, errores: errores.length };
