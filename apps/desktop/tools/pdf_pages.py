"""Convierte cada página de un PDF (o una imagen) en PNG en escala de grises a una resolución
que Audiveris acepte.

- Unos 300 ppp, pero nunca menos que un A4 a 300 ppp (3508 px de lado largo): hay PDF con
  páginas diminutas en las que el pentagrama quedaría demasiado pequeño para leerlo.
- Nunca más de 18 millones de píxeles por página (los escaneos enormes se reducen).
- Las páginas en blanco se saltan.

Uso: python pdf_pages.py <entrada.pdf|png|jpg> <carpeta_salida>
Escribe en la salida estándar una línea JSON: {"pages": [...], "blank": n}.
"""
import json
import os
import sys

import pymupdf

MAX_PIXELS = 18_000_000
TARGET_DPI = 300
MIN_LONG_SIDE = 3508
# Una página con menos de esta proporción de píxeles oscuros está en blanco.
MIN_INK = 0.002


def main() -> None:
    source, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    doc = pymupdf.open(source)
    pages = []
    blank = 0
    for i, page in enumerate(doc):
        rect = page.rect  # en puntos (1/72 de pulgada)
        long_side = max(rect.width, rect.height) or 1
        zoom = max(TARGET_DPI / 72, MIN_LONG_SIDE / long_side)
        pixels = rect.width * zoom * rect.height * zoom
        if pixels > MAX_PIXELS:
            zoom *= (MAX_PIXELS / pixels) ** 0.5
        pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csGRAY, alpha=False)
        samples = pix.samples
        step = max(1, len(samples) // 200_000)
        dark = sum(1 for b in samples[::step] if b < 128)
        if dark / max(1, len(samples[::step])) < MIN_INK:
            blank += 1
            continue
        target = os.path.join(out_dir, f"page-{i + 1:03d}.png")
        pix.save(target)
        pages.append(target)
    print(json.dumps({"pages": pages, "blank": blank}))


if __name__ == "__main__":
    main()
