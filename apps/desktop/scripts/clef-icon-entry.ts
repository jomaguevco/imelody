// Página que renderiza el logo 3D una vez (la usa make-clef-icon.py con Chrome sin ventana).
import { createClefRenderer } from '../../studio/src/brand/clef3d';

const q = new URLSearchParams(location.search);
const size = Number(q.get('size') || 1024);
const c = document.createElement('canvas');
c.width = c.height = size;
c.style.cssText = `width:${size}px;height:${size}px;display:block`;
document.body.appendChild(c);
const r = createClefRenderer(c, true, Number(q.get('thick') || 1.55));
if (!r) document.title = 'nogl';
else {
  r.draw(Number(q.get('t') || 2.2), { yaw: Number(q.get('yaw') || -0.32), pitch: Number(q.get('pitch') || 0.06), zoom: Number(q.get('zoom') || 1.08), hue: Number(q.get('hue') || 0), style: Number(q.get('style') || 0) });
  document.title = 'done';
}
