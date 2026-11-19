"""Logo de iMelody (18-nov, 2.ª versión): clave de sol 3D de perla iridiscente, SIN fondo.
Fuente única: apps/studio/src/brand/clef3d.ts (la misma que anima la pantalla de carga).
Genera: apps/studio/public/icon.png (512, carga y respaldo), apps/studio/public/icon.svg (barra de la app; envuelve el PNG),
apps/desktop/assets/icon.png (1024) y apps/desktop/assets/icon.ico (16..256).
Empaqueta clef-icon-entry.ts con esbuild y lo renderiza con Chrome sin ventana (WebGL2 por SwiftShader, fondo transparente)
a 2048 px; luego reduce (antialias). Uso: python apps/desktop/scripts/make-clef-icon.py
"""
import base64, io, os, subprocess, tempfile
from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
desktop = os.path.dirname(here)
repo = os.path.dirname(os.path.dirname(desktop))
chrome = r'C:\Program Files\Google\Chrome\Application\chrome.exe'
tmp = tempfile.mkdtemp()
js = os.path.join(tmp, 'entry.js')
esbuild = os.path.join(repo, 'node_modules', '.bin', 'esbuild.cmd' if os.name == 'nt' else 'esbuild')
subprocess.run([esbuild, os.path.join(here, 'clef-icon-entry.ts'), '--bundle', '--format=iife', f'--outfile={js}', '--log-level=error'], check=True)
html = os.path.join(tmp, 'r.html')
open(html, 'w').write('<html><body style="margin:0;background:transparent"><script src="entry.js"></script></body></html>')
SIZE = 2048
png = os.path.join(tmp, 'r.png')
url = 'file:///' + html.replace(os.sep, '/') + f'?size={SIZE}'
subprocess.run([chrome, '--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--allow-file-access-from-files',
                '--hide-scrollbars', '--default-background-color=00000000', f'--window-size={SIZE},{SIZE}',
                '--virtual-time-budget=20000', f'--screenshot={png}', url], check=True, capture_output=True)
big = Image.open(png).convert('RGBA').crop((0, 0, SIZE, SIZE))
if big.getbbox() is None:
    raise SystemExit('render vacío (¿WebGL2?)')
# Encuadre: la clave es alta y estrecha; se centra en un cuadrado con un pequeño margen.
x0, y0, x1, y1 = big.getbbox()
side = int(max(x1 - x0, y1 - y0) * 1.04)
cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
sq = Image.new('RGBA', (side, side), (0, 0, 0, 0))
sq.paste(big.crop((cx - side // 2, cy - side // 2, cx - side // 2 + side, cy - side // 2 + side)), (0, 0))
icon = sq.resize((1024, 1024), Image.LANCZOS)
icon.save(os.path.join(desktop, 'assets', 'icon.png'))
icon.save(os.path.join(desktop, 'assets', 'icon.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
pub = os.path.join(repo, 'apps', 'studio', 'public')
icon.resize((512, 512), Image.LANCZOS).save(os.path.join(pub, 'icon.png'))
buf = io.BytesIO()
icon.resize((256, 256), Image.LANCZOS).save(buf, 'PNG')
b64 = base64.b64encode(buf.getvalue()).decode()
open(os.path.join(pub, 'icon.svg'), 'w').write(
    f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">'
    f'<image width="256" height="256" href="data:image/png;base64,{b64}"/></svg>')
print('ok', (x0, y0, x1, y1))
