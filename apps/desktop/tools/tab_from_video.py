"""Leer la tablatura que se ve en un vídeo (covers con «partitura + TAB» sobreimpresa).

Uso: python tab_from_video.py <video> <ffmpeg> <salida.json>

1. Dónde está la TAB: en unos fotogramas repartidos se buscan grupos de 4 (ukelele) o 6 (guitarra)
   líneas finas horizontales, igual de separadas. Se queda la posición más repetida.
2. Se recorre el vídeo a 10 fotogramas/s (solo la franja de la TAB). En cada uno se leen los números
   de cada cuerda con plantillas de cifras (Tesseract falla con cifras sueltas de 8x11 px) y las rayas
   de compás.
3. Los fotogramas seguidos con la misma TAB forman un «sistema». Cada número se decide por votación
   entre todos sus fotogramas.
4. Muchos vídeos marcan lo ya tocado (blanco) frente a lo que falta (gris): el momento en que cada
   número se ilumina es cuándo suena. Si no hay marca, se reparte el tiempo del sistema por posición.
"""
import json
import os
import subprocess
import sys
from collections import Counter, defaultdict

import numpy as np
from PIL import Image, ImageDraw, ImageFont

FPS = 10
GW, GH = 10, 14
FONT_DIR = os.path.join(os.environ.get('WINDIR', r'C:\Windows'), 'Fonts')
FONTS = [f for f in ['arialbd.ttf', 'segoeuib.ttf', 'calibrib.ttf', 'tahomabd.ttf', 'verdanab.ttf', 'arial.ttf', 'segoeui.ttf', 'trebucbd.ttf'] if os.path.exists(os.path.join(FONT_DIR, f))]
# De la cuerda de arriba a la de abajo (como se dibuja la TAB).
TUNINGS = {4: ('ukulele', [69, 64, 60, 67]), 6: ('guitar', [64, 59, 55, 50, 45, 40])}


def norm(g):
    g = g.astype(float)
    if g.size == 0 or g.max() <= 0:
        return None
    ys, xs = np.nonzero(g > g.max() * 0.35)
    if len(ys) == 0:
        return None
    g = g[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    h, w = g.shape
    sc = min(GW / w, GH / h)
    im = Image.fromarray((g / g.max() * 255).astype(np.uint8)).resize((max(1, round(w * sc)), max(1, round(h * sc))), Image.BILINEAR)
    out = np.zeros((GH, GW))
    oy, ox = (GH - im.height) // 2, (GW - im.width) // 2
    out[oy:oy + im.height, ox:ox + im.width] = np.asarray(im) / 255.0
    out -= out.mean()
    n = np.linalg.norm(out)
    return out / n if n > 0 else None


def make_templates(height):
    T = []
    for f in FONTS:
        font = ImageFont.truetype(os.path.join(FONT_DIR, f), 48)
        for d in '0123456789':
            im = Image.new('L', (80, 80), 0)
            ImageDraw.Draw(im).text((10, 5), d, fill=255, font=font)
            a = np.asarray(im)
            ys, xs = np.nonzero(a > 80)
            a = a[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
            small = Image.fromarray(a).resize((max(2, round(a.shape[1] * height / a.shape[0])), height), Image.BILINEAR)
            v = norm(np.asarray(small))
            if v is not None:
                T.append((d, v))
    return T


def classify(g, T):
    v = norm(g)
    if v is None:
        return None, 0.0
    best = max(((float((v * t).sum()), d) for d, t in T), key=lambda x: x[0])
    return best[1], best[0]


def line_peaks(im):
    up, dn = np.roll(im, 3, 0), np.roll(im, -3, 0)
    thin = (im - np.maximum(up, dn)) > 20
    frac = thin.mean(1)
    H = im.shape[0]
    return [y for y in range(3, H - 3) if frac[y] > 0.25 and frac[y] >= frac[y - 1] and frac[y] > frac[y + 1]], thin


def find_layout(frames):
    """Grupos de 4 o 6 líneas igual de separadas, que no sean un pentagrama (5)."""
    votes = Counter()
    extents = defaultdict(list)
    for im in frames:
        pk, thin = line_peaks(im)
        # Grupos de picos consecutivos con la misma separación.
        groups = []
        cur = [pk[0]] if pk else []
        for y in pk[1:]:
            if len(cur) >= 2 and abs((y - cur[-1]) - (cur[-1] - cur[-2])) > 2:
                groups.append(cur)
                cur = [cur[-1], y] if abs(y - cur[-1]) < 40 else [y]
            elif len(cur) == 1 and y - cur[-1] > 40:
                groups.append(cur)
                cur = [y]
            else:
                cur.append(y)
        if cur:
            groups.append(cur)
        for g in groups:
            if len(g) in (4, 6):
                sp = (g[-1] - g[0]) / (len(g) - 1)
                if sp < 8:
                    continue
                key = tuple(int(y) for y in g)
                votes[key] += 1
                cols = np.nonzero(thin[g[0]] | thin[g[0] + 1] | thin[g[0] - 1])[0]
                if len(cols):
                    extents[key].append((int(np.percentile(cols, 2)), int(np.percentile(cols, 98))))
    if not votes:
        return None
    key, n = votes.most_common(1)[0]
    if n < max(3, len(frames) * 0.15):
        return None
    ex = np.array(extents[key])
    return {'lines': list(key), 'x0': int(np.median(ex[:, 0])), 'x1': int(np.median(ex[:, 1])), 'frames': n}


def read_frame(im, lines, x0, x1, T):
    sp = (lines[-1] - lines[0]) / (len(lines) - 1)
    bg = float(np.median(im[lines[0]:lines[-1], x0:x1]))
    # Rayas de compás: columnas claras de la primera a la última línea.
    seg = im[lines[0] + 2:lines[-1] - 1, x0:x1]
    bars = [x0 + i for i in np.nonzero((seg > bg + 45).mean(0) > 0.9)[0]]
    barx = []
    for b in bars:
        if not barx or b - barx[-1][-1] > 2:
            barx.append([b])
        else:
            barx[-1].append(b)
    barx = [float(np.mean(b)) for b in barx]
    half = int(round(sp * 0.5))
    notes = []
    for s, y in enumerate(lines):
        band = im[y - half:y + half + 1, x0:x1]
        # Las filas de la línea (puede medir 1-2 px y estar 1 px más arriba o abajo): las que son claras casi de lado a lado.
        rowmed = np.median(band, 1)
        isline = rowmed > bg + 30
        mid = half
        if not isline.any():
            isline[mid] = True
        off = ~isline
        for r in np.nonzero(isline)[0]:
            if r - 1 >= 0 and rowmed[r - 1] > bg + 15:
                off[r - 1] = False
            if r + 1 < len(off) and rowmed[r + 1] > bg + 15:
                off[r + 1] = False
        if off.sum() < 3:
            continue
        col = band[off].max(0)
        dig = col > bg + 55
        runs = []
        i = 0
        while i < len(dig):
            if dig[i]:
                j = i
                while j + 1 < len(dig) and dig[j + 1]:
                    j += 1
                if j - i >= 1:
                    runs.append([i, j])
                i = j + 1
            else:
                i += 1
        merged = []
        for r in runs:
            if merged and r[0] - merged[-1][1] <= 2:
                merged[-1][1] = r[1]
            else:
                merged.append(r)
        glyphs = []
        for a, b in merged:
            xa = x0 + a
            if b - a + 1 > sp * 0.9:
                continue
            if any(abs(xa - bx) <= 3 or abs(x0 + b - bx) <= 3 for bx in barx) and b - a + 1 <= 3:
                continue
            g = band[:, a:b + 1].astype(float) - bg
            g[g < 0] = 0
            d, c = classify(g, T)
            if d is None or c < 0.55:
                continue
            glyphs.append((xa, x0 + b, d, c, float(band[:, a:b + 1].max())))
        for g in glyphs:
            if notes and notes[-1]['s'] == s and g[0] - notes[-1]['x1'] <= sp * 0.5:
                n = notes[-1]
                n['text'] += g[2]
                n['x1'] = g[1]
                n['conf'] = min(n['conf'], g[3])
                n['bright'] = max(n['bright'], g[4])
            else:
                notes.append({'s': s, 'x0': g[0], 'x1': g[1], 'text': g[2], 'conf': g[3], 'bright': g[4]})
    notes = [n for n in notes if len(n['text']) <= 2 and int(n['text']) <= 24]
    return notes, barx, bg


def same_system(a, b, sp):
    """¿Dos fotogramas muestran la misma TAB? (mismas posiciones de números)."""
    if not a or not b:
        return False
    ka = {(n['s'], round(n['x0'] / (sp * 0.6))) for n in a}
    kb = {(n['s'], round(n['x0'] / (sp * 0.6))) for n in b}
    inter = len(ka & kb)
    return inter / max(1, min(len(ka), len(kb))) > 0.7 and inter / max(len(ka), len(kb)) > 0.5


def sync_with_audio(video, ffmpeg, notes):
    """Ajusta los momentos al audio: la marca del vídeo puede ir algo adelantada o atrasada respecto al sonido
    (y a 10 fotogramas/s tiene ±0,05 s). 1) desfase global que mejor encaja los ataques del audio; 2) cada nota
    al ataque más cercano (±0,08 s). Devuelve el desfase global aplicado."""
    sr = 11025
    r = subprocess.run([ffmpeg, '-v', 'error', '-i', video, '-ac', '1', '-ar', str(sr), '-f', 'f32le', '-'], capture_output=True)
    x = np.frombuffer(r.stdout, np.float32)
    if len(x) < sr * 2 or not notes:
        return 0.0
    hop, n = 110, 1024  # 10 ms
    frames = (len(x) - n) // hop
    win = np.hanning(n)
    prev = None
    flux = np.zeros(frames)
    for i in range(frames):
        mag = np.log1p(100 * np.abs(np.fft.rfft(x[i * hop:i * hop + n] * win)))
        if prev is not None:
            flux[i] = np.maximum(mag - prev, 0).sum()
        prev = mag
    flux -= np.convolve(flux, np.ones(31) / 31, mode='same')
    flux = np.maximum(flux, 0)
    flux /= flux.max() + 1e-9
    # El ataque llega al final de la ventana: el instante es ~la mitad de la ventana después del inicio.
    fr_t = (np.arange(frames) * hop + n / 2) / sr
    def score_at(t):
        i = int(round((t - fr_t[0]) * sr / hop))
        return flux[max(0, i - 3):i + 4].max() if 0 <= i < frames else 0.0
    exact = [m for m in notes if not m.get('estimated')]
    if len(exact) < 10:
        return 0.0
    best = max(((sum(score_at(m['onset'] + d) for m in exact), d) for d in np.arange(-0.5, 0.51, 0.02)), key=lambda z: z[0])
    off = float(best[1])
    for m in notes:
        t = m['onset'] + off
        i = int(round((t - fr_t[0]) * sr / hop))
        lo, hi = max(0, i - 8), min(frames, i + 9)
        if hi > lo:
            j = lo + int(np.argmax(flux[lo:hi]))
            if flux[j] > 0.05:
                t = float(fr_t[j])
        m['onset'] = round(t, 3)
    return round(off, 3)


def align_to_notes(notes, heard, window=0.4, miss=0.3):
    """Cada número de la TAB al ataque de la MISMA nota que oye la red en el audio (Basic Pitch), cerca del
    momento que marca el vídeo y sin desordenar: programación dinámica (como alinear dos secuencias). Lo
    que no encaja se queda con el momento del vídeo. Devuelve cuántas se alinearon."""
    order = sorted(range(len(notes)), key=lambda i: notes[i]['onset'])
    cands = []
    for i in order:
        n = notes[i]
        c = [(h[0], abs(h[0] - n['onset'])) for h in heard if h[2] == n['midi'] and abs(h[0] - n['onset']) <= window]
        cands.append(c)
    # Estados: (índice de nota, candidato elegido o None). Coste: |desfase|, o `miss` si no se alinea.
    INF = float('inf')
    prev = [(0.0, -INF, None)]  # (coste, último instante usado, camino)
    for k, c in enumerate(cands):
        nxt = []
        best_skip = min(prev, key=lambda z: z[0])
        nxt.append((best_skip[0] + miss, best_skip[1], (best_skip[2], None)))
        for t, d in c:
            ok = [z for z in prev if z[1] <= t + 0.03]
            if ok:
                z = min(ok, key=lambda z: z[0])
                nxt.append((z[0] + d, t, (z[2], t)))
        # Poda: para cada último instante, el más barato.
        nxt.sort(key=lambda z: z[0])
        prev = nxt[:12]
    best = min(prev, key=lambda z: z[0])
    path = []
    node = best[2]
    while node is not None:
        node, t = node
        path.append(t)
    path.reverse()
    done = 0
    for i, t in zip(order, path):
        if t is not None:
            notes[i]['onset'] = round(float(t), 3)
            notes[i]['heard'] = True
            done += 1
    return done


def main():
    if sys.argv[1] == '--align':
        # Solo alinear una TAB ya leída con las notas que oye la red (cuando se tienen después).
        data = json.load(open(sys.argv[2], encoding='utf8'))
        heard = json.load(open(sys.argv[3], encoding='utf8')).get('notes', [])
        if data.get('found') and heard:
            data['aligned'] = align_to_notes(data['notes'], heard)
            data['notes'].sort(key=lambda n: (n['onset'], n['string']))
            json.dump(data, open(sys.argv[2], 'w', encoding='utf8'), ensure_ascii=False)
        print(json.dumps({'aligned': data.get('aligned', 0)}))
        return
    video, ffmpeg, out = sys.argv[1], sys.argv[2], sys.argv[3]
    probe = subprocess.run([ffmpeg, '-i', video], capture_output=True, text=True, errors='ignore').stderr
    import re
    m = re.search(r'Duration: (\d+):(\d+):([\d.]+)', probe)
    dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)) if m else 0
    m = re.search(r', (\d{3,5})x(\d{3,5})', probe)
    W, H = (int(m.group(1)), int(m.group(2))) if m else (1280, 720)
    # Escala a 720 p de alto como mucho (las plantillas valen para cualquier tamaño, pero así va rápido).
    if H > 720:
        W, H = round(W * 720 / H / 2) * 2, 720

    def frames_at(times):
        res = []
        for t in times:
            r = subprocess.run([ffmpeg, '-v', 'error', '-ss', f'{t:.2f}', '-i', video, '-frames:v', '1', '-vf', f'scale={W}:{H},format=gray', '-f', 'rawvideo', '-'], capture_output=True)
            if len(r.stdout) == W * H:
                res.append(np.frombuffer(r.stdout, np.uint8).reshape(H, W).astype(float))
        return res

    sample = frames_at([dur * (k + 0.5) / 30 for k in range(30)])
    layout = find_layout(sample)
    if not layout:
        json.dump({'found': False}, open(out, 'w', encoding='utf8'))
        print(json.dumps({'found': False}))
        return
    lines = layout['lines']
    sp = (lines[-1] - lines[0]) / (len(lines) - 1)
    T = make_templates(max(6, round(sp * 0.9)))
    instrument, tuning = TUNINGS[len(lines)]
    # Solo la franja de la TAB, a 10 fotogramas por segundo.
    y0 = max(0, int(lines[0] - sp))
    hh = int(lines[-1] - lines[0] + 2 * sp)
    hh += hh % 2
    rel = [y - y0 for y in lines]
    proc = subprocess.Popen([ffmpeg, '-v', 'error', '-i', video, '-vf', f'fps={FPS},scale={W}:{H},crop={W}:{hh}:0:{y0},format=gray', '-f', 'rawvideo', '-'], stdout=subprocess.PIPE)
    per = []
    k = 0
    while True:
        buf = proc.stdout.read(W * hh)
        if len(buf) < W * hh:
            break
        im = np.frombuffer(buf, np.uint8).reshape(hh, W).astype(float)
        notes, barx, bg = read_frame(im, rel, layout['x0'], layout['x1'], T)
        # ¿Se ve la TAB? (sus líneas)
        _, thin = line_peaks(im)
        visible = all(thin[max(0, y - 1):y + 2].mean(1).max() > 0.2 for y in rel)
        per.append({'t': k / FPS, 'notes': notes if visible else [], 'bars': barx})
        k += 1
    proc.wait()

    # Brillo de «ya tocado» frente a «por tocar», en todo el vídeo.
    allb = np.array([n['bright'] for f in per for n in f['notes']])
    hi_lo = None
    if len(allb) > 50:
        lo, hi = np.percentile(allb, 10), np.percentile(allb, 90)
        if hi - lo > 30:
            hi_lo = (lo, hi)
    thr = (hi_lo[0] + hi_lo[1]) / 2 if hi_lo else None
    lit = lambda f: (sum(1 for n in f['notes'] if n['bright'] >= thr) / max(1, len(f['notes']))) if thr else 0.0
    same_bars = lambda a, b: len(a) == len(b) and all(abs(x - y) <= 3 for x, y in zip(a, b))

    # Sistemas: tramos de fotogramas con la misma TAB. Dos sistemas seguidos pueden parecerse mucho (la
    # melodía se repite): también se corta si las rayas de compás se mueven o si la marca de «tocado» vuelve
    # a empezar (muchas notas encendidas y, de golpe, casi ninguna).
    systems = []
    for f in per:
        if not f['notes']:
            continue
        if systems:
            last = systems[-1]['frames'][-1]
            cont = same_system(last['notes'], f['notes'], sp) and f['t'] - last['t'] < 1.0 and same_bars(last['bars'], f['bars'])
            if cont and thr and lit(last) > 0.4 and lit(f) < 0.15:
                cont = False
            if cont:
                systems[-1]['frames'].append(f)
                continue
        systems.append({'frames': [f]})
    systems = [s for s in systems if len(s['frames']) >= 5]

    result = []
    bar_offset = 0
    for si, s in enumerate(systems):
        fr = s['frames']
        # Cada número: por posición (cuerda y x), votando el texto entre fotogramas.
        slots = []
        for f in fr:
            for n in f['notes']:
                slot = next((q for q in slots if q['s'] == n['s'] and abs(q['x'] - n['x0']) <= sp * 0.5), None)
                if slot is None:
                    slot = {'s': n['s'], 'x': n['x0'], 'texts': Counter(), 'seen': [], 'n': 0}
                    slots.append(slot)
                slot['texts'][n['text']] += n['conf']
                slot['seen'].append((f['t'], n['bright']))
                slot['n'] += 1
        # Fuera lo que está pegado al borde izquierdo (las letras «TAB» y la clave).
        slots = [q for q in slots if q['n'] >= max(3, len(fr) * 0.3) and q['x'] > layout['x0'] + sp * 1.5]
        bars = Counter(round(b / 3) for f in fr for b in f['bars'])
        barx = sorted(b * 3 for b, c in bars.items() if c >= len(fr) * 0.5)
        t0, t1 = fr[0]['t'], fr[-1]['t'] + 1 / FPS
        for q in slots:
            text = q['texts'].most_common(1)[0][0]
            onset = None
            if thr:
                on = [t for t, b in q['seen'] if b >= thr]
                if on:
                    onset = on[0]
                    if onset <= t0 + 0.05:
                        onset = None  # ya estaba encendido al aparecer: no se sabe cuándo sonó
            # Compás dentro del sistema: rayas a la izquierda (la primera raya es el borde).
            inner = [b for b in barx if b > layout['x0'] + sp * 2]
            bar = sum(1 for b in inner if b < q['x'])
            result.append({'system': si, 'bar': bar_offset + bar, 'string': q['s'] + 1, 'fret': int(text), 'midi': tuning[q['s']] + int(text), 'x': q['x'], 'onset': onset, 'sysStart': t0, 'sysEnd': t1, 'conf': round(q['texts'][text] / q['n'], 3)})
        nb = len([b for b in barx if b > layout['x0'] + sp * 2])
        bar_offset += max(1, nb + (0 if barx and barx[-1] > layout['x1'] - sp else 1))

    # Momento de cada nota: el encendido; si no, repartido por posición entre lo conocido.
    by_sys = defaultdict(list)
    for n in result:
        by_sys[n['system']].append(n)
    for si, ns in by_sys.items():
        ns.sort(key=lambda n: n['x'])
        xs = sorted({n['x'] for n in ns})
        known = [(n['x'], n['onset']) for n in ns if n['onset'] is not None]
        t0, t1 = ns[0]['sysStart'], ns[0]['sysEnd']
        for n in ns:
            if n['onset'] is None:
                left = [k for k in known if k[0] <= n['x']]
                right = [k for k in known if k[0] > n['x']]
                a = left[-1] if left else (layout['x0'], t0)
                b = right[0] if right else (layout['x1'], t1)
                n['onset'] = a[1] + (b[1] - a[1]) * (n['x'] - a[0]) / max(1, b[0] - a[0])
                n['estimated'] = True
    offset = sync_with_audio(video, ffmpeg, result)
    aligned = 0
    heard_path = sys.argv[4] if len(sys.argv) > 4 else None
    if heard_path and os.path.exists(heard_path):
        heard = json.load(open(heard_path, encoding='utf8')).get('notes', [])
        aligned = align_to_notes(result, heard)
    result.sort(key=lambda n: (n['onset'], n['string']))
    data = {'found': True, 'instrument': instrument, 'tuning': tuning, 'strings': len(lines), 'highlight': hi_lo is not None,
            'systems': len(systems), 'layout': layout, 'audioOffset': offset, 'aligned': aligned, 'notes': result, 'version': 1}
    json.dump(data, open(out, 'w', encoding='utf8'), ensure_ascii=False)
    print(json.dumps({'found': True, 'instrument': instrument, 'notes': len(result), 'systems': len(systems), 'highlight': hi_lo is not None}))


if __name__ == '__main__':
    main()
