// Puente Cosmo → Lyra (19-nov: «Cosmo se contactará con Lyra, que sea un ecosistema autónomo»).
// Un servidor HTTP solo en 127.0.0.1, con un puerto al azar y una ficha secreta que cambia en cada arranque; ambos se
// dejan en %APPDATA%\iMelody\puente-lyra.json (solo tu usuario de Windows lo lee). Cosmo manda una frase; Lyra la
// atiende como si se la hubieras dicho tú (con sus herramientas de música) y devuelve lo que contestó.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app, ipcMain } = require('electron');

const pending = new Map();
let file = '';

function register(mainWindow) {
  const token = crypto.randomBytes(24).toString('hex');
  file = path.join(app.getPath('userData'), 'puente-lyra.json');
  ipcMain.on('lyra:answer', (_e, id, text) => {
    const done = pending.get(id);
    if (done) done(String(text || ''));
  });
  const srv = http.createServer((req, res) => {
    const end = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    const tok = Buffer.from(String(req.headers['x-cosmo-token'] || ''));
    if (req.method !== 'POST' || req.url !== '/lyra' || tok.length !== token.length || !crypto.timingSafeEqual(tok, Buffer.from(token))) return end(403, { error: 'no' });
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d) => { body += d; if (body.length > 20000) req.destroy(); });
    req.on('end', () => {
      let text = '';
      try { text = String(JSON.parse(body).text || '').slice(0, 4000); } catch { return end(400, { error: 'json' }); }
      const w = mainWindow();
      if (!w || w.isDestroyed()) return end(503, { error: 'iMelody sin ventana' });
      if (w.isMinimized()) w.restore();
      if (!w.isVisible()) w.showInactive();
      const id = crypto.randomUUID();
      const timer = setTimeout(() => { pending.delete(id); end(504, { error: 'Lyra no contestó a tiempo' }); }, 120000);
      pending.set(id, (answer) => { clearTimeout(timer); pending.delete(id); end(200, { answer }); });
      w.webContents.send('lyra:ask', id, text);
    });
  });
  srv.listen(0, '127.0.0.1', () => {
    try { fs.writeFileSync(file, JSON.stringify({ port: srv.address().port, token, pid: process.pid })); } catch { /* sin puente */ }
  });
  app.on('will-quit', () => { try { fs.unlinkSync(file); } catch { /* ya no está */ } });
}

module.exports = { registerLyraBridge: register };
