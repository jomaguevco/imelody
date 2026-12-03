// Micrófonos móviles para el karaoke: los móviles con la app «Dyli Mic» se unen a la sala con un código y mandan
// su voz por la wifi de casa. Sin dependencias: TCP de Node (audio) y UDP (para encontrar el PC por el código).
//
//  - Descubrimiento (UDP 47778): el móvil difunde «DYLI? <código>»; si hay una sala abierta con ese código, el PC
//    responde «DYLI! <puerto TCP>» y el móvil ya sabe su dirección.
//  - Conexión (TCP 47777): tramas [tipo 1 byte][longitud 4 bytes LE][datos]:
//      1 HOLA (móvil → PC, JSON {code, name, rate})  ·  2 BIENVENIDA (PC → móvil, JSON {ok, player, error})
//      3 AUDIO (PCM 16 bits mono, al ritmo `rate`)  ·  4 LATIDO  ·  5 ADIÓS
//  - Cada móvil es un cantante (1 y 2). Su audio va a la ventana que abrió la sala, que lo convierte en un
//    «micrófono» más para el karaoke.
const { ipcMain } = require('electron');
const net = require('net');
const dgram = require('dgram');
const os = require('os');

const TCP_PORT = 47777;
const UDP_PORT = 47778;
const MAX_PLAYERS = 2;

let room = null; // { code, owner (webContents), tcp, udp, players: Map<socket, {player, name, rate}> }

/** La dirección del PC en la wifi de casa: la de la ruta por defecto (se pregunta al sistema conectando un socket
 *  UDP, que no manda nada). Los adaptadores virtuales (WSL, VirtualBox, VPN…) quedan detrás. */
let bestIp = null;
function refreshBestIp() {
  return new Promise((resolve) => {
    const u = dgram.createSocket('udp4');
    const done = (ip) => {
      try {
        u.close();
      } catch {
        /* nada */
      }
      if (ip) bestIp = ip;
      resolve(bestIp);
    };
    u.on('error', () => done(null));
    try {
      u.connect(53, '8.8.8.8', () => {
        try {
          done(u.address().address);
        } catch {
          done(null);
        }
      });
    } catch {
      done(null);
    }
  });
}
const VIRTUAL = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Radmin|ZeroTier|Tailscale|Hamachi|VPN|Loopback|Bluetooth/i;
function localIps() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces()))
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push({ ip: i.address, score: i.address === bestIp ? 0 : VIRTUAL.test(name) ? 2 : 1 });
  return out.sort((a, b) => a.score - b.score).map((x) => x.ip);
}

function frame(type, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload), 'utf8');
  const head = Buffer.alloc(5);
  head[0] = type;
  head.writeUInt32LE(body.length, 1);
  return Buffer.concat([head, body]);
}

function playersInfo() {
  return room ? [...room.players.values()].map((p) => ({ player: p.player, name: p.name, rate: p.rate })) : [];
}

function notify() {
  if (room && !room.owner.isDestroyed()) room.owner.send('phonemic:players', playersInfo());
}

function closeRoom() {
  if (!room) return;
  for (const s of room.players.keys()) {
    try {
      if (s.end) s.end(frame(5, { bye: true }));
    } catch {
      /* ya cerrado */
    }
  }
  if (room.web) {
    clearInterval(room.web.sweep);
    try {
      room.web.server.close();
      room.web.server.closeAllConnections?.();
    } catch {
      /* nada */
    }
  }
  try {
    room.tcp.close();
  } catch {
    /* nada */
  }
  try {
    room.udp.close();
  } catch {
    /* nada */
  }
  const owner = room.owner;
  room = null;
  if (!owner.isDestroyed()) owner.send('phonemic:players', []);
}

async function openRoom(owner) {
  closeRoom();
  await refreshBestIp();
  const code = String(1000 + Math.floor(Math.random() * 9000));
  const players = new Map();
  const tcp = net.createServer((sock) => {
    sock.setNoDelay(true);
    let buf = Buffer.alloc(0);
    let me = null;
    sock.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= 5) {
        const len = buf.readUInt32LE(1);
        if (len > 1 << 20) {
          sock.destroy();
          return;
        }
        if (buf.length < 5 + len) break;
        const type = buf[0];
        const body = buf.subarray(5, 5 + len);
        buf = buf.subarray(5 + len);
        if (type === 1 && !me) {
          let hello = {};
          try {
            hello = JSON.parse(body.toString('utf8'));
          } catch {
            /* mal formado */
          }
          if (!room || String(hello.code) !== room.code) {
            sock.end(frame(2, { ok: false, error: 'Código incorrecto' }));
            return;
          }
          const used = new Set([...players.values()].map((p) => p.player));
          let player = 0;
          for (let k = 1; k <= MAX_PLAYERS; k++) if (!used.has(k)) {
            player = k;
            break;
          }
          if (!player) {
            sock.end(frame(2, { ok: false, error: 'La sala está llena' }));
            return;
          }
          me = { player, name: String(hello.name || `Móvil ${player}`).slice(0, 24), rate: Number(hello.rate) || 48000 };
          players.set(sock, me);
          sock.write(frame(2, { ok: true, player }));
          notify();
        } else if (type === 3 && me && room && !room.owner.isDestroyed()) {
          // Audio: a la ventana del karaoke, tal cual (PCM 16 bits).
          room.owner.send('phonemic:audio', me.player, new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice());
        } else if (type === 5) {
          sock.end();
        }
      }
    });
    const gone = () => {
      if (players.delete(sock)) notify();
    };
    sock.on('close', gone);
    sock.on('error', gone);
  });
  tcp.on('error', () => {});
  tcp.listen(TCP_PORT, '0.0.0.0');
  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('message', (msg, rinfo) => {
    const text = msg.toString('utf8').trim();
    if (room && text === `DYLI? ${room.code}`) udp.send(Buffer.from(`DYLI! ${TCP_PORT}`), rinfo.port, rinfo.address);
  });
  udp.on('error', () => {});
  udp.bind(UDP_PORT, '0.0.0.0');
  room = { code, owner, tcp, udp, players, web: null };
  room.web = openWeb(room);
  room.webIp = bestIp;
  owner.once('destroyed', () => room && room.owner === owner && closeRoom());
  return { code, ips: localIps(), port: TCP_PORT, webPort: room.web ? WEB_PORT : null };
}

/* ---------------- Micrófono web (iPhone, o cualquier móvil sin instalar nada) ----------------
   Safari solo deja usar el micrófono en páginas seguras (https), así que iMelody se hace su propio certificado
   (con el openssl de Git para Windows) la primera vez y lo guarda en sus datos. El móvil abre
   https://<IP del PC>:47779, acepta el aviso del certificado (es el del propio PC) y manda su voz con peticiones
   https normales cada ~50 ms (los WebSocket con un certificado propio fallan en Safari aunque se acepte). */
const WEB_PORT = 47779;

function webCert() {
  const { app } = require('electron');
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(app.getPath('userData'), 'phonemic-cert2');
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const info = path.join(dir, 'ips.json');
  let had = [];
  try {
    had = JSON.parse(fs.readFileSync(info, 'utf8'));
  } catch {
    had = [];
  }
  const fresh = localIps().every((ip) => had.includes(ip));
  if (!fresh || !fs.existsSync(key) || !fs.existsSync(cert)) {
    const candidates = ['C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'openssl'];
    const exe = candidates.find((c) => c === 'openssl' || fs.existsSync(c));
    fs.mkdirSync(dir, { recursive: true });
    const san = ['DNS:localhost', ...localIps().map((ip) => `IP:${ip}`)].join(',');
    const r = require('child_process').spawnSync(
      exe,
      [
        'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-keyout', key, '-out', cert, '-days', '397', '-subj', '/CN=iMelody Lyra Mic',
        '-addext', `subjectAltName=${san}`,
        '-addext', 'extendedKeyUsage=serverAuth',
        '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment',
        '-addext', 'basicConstraints=critical,CA:FALSE',
      ],
      { windowsHide: true, timeout: 30000 },
    );
    if (r.status !== 0 || !fs.existsSync(cert)) return null;
    fs.writeFileSync(info, JSON.stringify(localIps()));
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

function openWeb(r) {
  let creds = null;
  try {
    creds = webCert();
  } catch {
    creds = null;
  }
  if (!creds) return null;
  const https = require('https');
  const crypto = require('crypto');
  const tokens = new Map(); // token -> clave del jugador en r.players
  const server = https.createServer(creds, (req, res) => {
    const url = new URL(req.url, 'https://x');
    const reply = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return reply(200, WEB_PAGE, 'text/html; charset=utf-8');
    if (req.method !== 'POST') return reply(404, { ok: false });
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1 << 20) req.destroy();
      else chunks.push(c);
    });
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (room !== r) return reply(410, { ok: false, error: 'La sala se cerró' });
      if (url.pathname === '/join') {
        let hello = {};
        try {
          hello = JSON.parse(body.toString('utf8'));
        } catch {
          /* mal formado */
        }
        if (String(hello.code) !== r.code) return reply(200, { ok: false, error: 'Código incorrecto' });
        const player = freePlayer(r);
        if (!player) return reply(200, { ok: false, error: 'La sala está llena' });
        const token = crypto.randomBytes(12).toString('hex');
        const me = { player, name: String(hello.name || `Móvil ${player}`).slice(0, 24), rate: Number(hello.rate) || 48000, last: Date.now() };
        const keyObj = { web: true, token };
        r.players.set(keyObj, me);
        tokens.set(token, keyObj);
        notify();
        return reply(200, { ok: true, player, token });
      }
      const keyObj = tokens.get(url.searchParams.get('t') || '');
      const me = keyObj && r.players.get(keyObj);
      if (!me) return reply(200, { ok: false, error: 'gone' });
      if (url.pathname === '/audio') {
        me.last = Date.now();
        if (body.length && !r.owner.isDestroyed()) r.owner.send('phonemic:audio', me.player, new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice());
        return reply(200, { ok: true });
      }
      if (url.pathname === '/bye') {
        r.players.delete(keyObj);
        tokens.delete(keyObj.token);
        notify();
        return reply(200, { ok: true });
      }
      return reply(404, { ok: false });
    });
  });
  server.keepAliveTimeout = 30000;
  server.on('error', () => {});
  server.listen(WEB_PORT, '0.0.0.0');
  // Un móvil que deja de mandar audio 5 s (cerró Safari, se bloqueó la pantalla) sale de la sala.
  const sweep = setInterval(() => {
    let changed = false;
    for (const [k, p] of r.players) {
      if (k.web && Date.now() - p.last > 5000) {
        r.players.delete(k);
        tokens.delete(k.token);
        changed = true;
      }
    }
    if (changed) notify();
  }, 1000);
  return { server, sweep };
}

function freePlayer(r) {
  const used = new Set([...r.players.values()].map((p) => p.player));
  for (let k = 1; k <= MAX_PLAYERS; k++) if (!used.has(k)) return k;
  return 0;
}

const WEB_PAGE = require('fs').readFileSync(require('path').join(__dirname, 'phonemic.html'), 'utf8');

function registerPhoneMic() {
  ipcMain.handle('phonemic:open', (e) => openRoom(e.sender));
  ipcMain.handle('phonemic:close', () => {
    closeRoom();
    return true;
  });
  ipcMain.handle('phonemic:status', async () => {
    // ¿Cambiaste de wifi? La página (y su certificado) se rehacen con la dirección nueva; el QR se actualiza solo.
    if (room) {
      await refreshBestIp();
      if (room && room.web && bestIp && room.webIp !== bestIp) {
        clearInterval(room.web.sweep);
        try {
          room.web.server.close();
          room.web.server.closeAllConnections?.();
        } catch {
          /* nada */
        }
        room.web = null;
        await new Promise((res) => setTimeout(res, 300));
        if (room) {
          room.web = openWeb(room);
          room.webIp = bestIp;
        }
      }
    }
    return room ? { code: room.code, ips: localIps(), port: TCP_PORT, webPort: room.web ? WEB_PORT : null, players: playersInfo() } : null;
  });
}

module.exports = { registerPhoneMic };
