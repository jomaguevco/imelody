"""Qué capa de guitarra es la solista y cuál el acompañamiento.

Las capas salen de separar la pista de guitarra por el estéreo (guitar_layers.py) y transcribir
cada una. La separación no es perfecta: una nota fuerte de una guitarra se cuela en la otra capa
más flojita. Así que primero cada nota repetida en dos capas se queda solo en la que suena más
fuerte, y después se mira cómo toca cada capa: la solista toca notas sueltas (una línea), más
agudas; el acompañamiento, golpes de varias cuerdas y en el registro medio.
"""
import numpy as np


def dedupe(layers):
    """Una nota que aparece en varias capas (misma altura, inicio ±60 ms) va a la más fuerte."""
    flat = []
    for k, notes in enumerate(layers):
        for n in notes:
            flat.append((n[0], n[2], n[3] if len(n) > 3 else 0.5, k, n))
    flat.sort()
    keep = [[] for _ in layers]
    used = [False] * len(flat)
    for i, (t, m, a, k, n) in enumerate(flat):
        if used[i]:
            continue
        best = (a, k, n)
        j = i + 1
        while j < len(flat) and flat[j][0] - t <= 0.06:
            if not used[j] and flat[j][1] == m and flat[j][3] != k:
                used[j] = True
                if flat[j][2] > best[0]:
                    best = (flat[j][2], flat[j][3], flat[j][4])
            j += 1
        keep[best[1]].append(best[2])
    return [sorted(x) for x in keep]


def style(notes):
    """Rasgos de cómo toca una capa."""
    if not notes:
        return {"n": 0, "poly": 0.0, "single": 0.0, "pitch": 0.0, "overlap": 1.0}
    hits = []
    for n in sorted(notes):
        if hits and n[0] - hits[-1][0] < 0.08:
            hits[-1][1].append(n[2])
        else:
            hits.append([n[0], [n[2]]])
    sizes = np.array([len(h[1]) for h in hits])
    tops = [max(h[1]) for h in hits]
    # Notas que suenan a la vez que otra: el acompañamiento deja sonar los acordes (casi todas), la
    # solista es una línea (en GuitarSet, 97 % frente a 39 %).
    ns = sorted(notes)
    over = 0
    for i, a in enumerate(ns):
        if any(b[0] < a[1] - 0.05 and b[1] > a[0] + 0.05 for b in ns[max(0, i - 8) : i] + ns[i + 1 : i + 8]):
            over += 1
    return {"n": len(notes), "poly": float(sizes.mean()), "single": float((sizes == 1).mean()), "pitch": float(np.median(tops)), "overlap": over / len(ns)}


def pick_roles(layer_notes, hint=None, stats=None):
    """De {nombre: notas} devuelve (solista, acompañamiento, por qué). Sin solista clara, todo es acompañamiento.

    `hint` es la capa que el estéreo señala como solista (la del centro cuando a los lados hay una
    guitarra doblada): pesa a su favor. `stats` (de guitar_layers.py) dice en qué tramos cada capa
    suena como una guitarra propia; la solista solo se queda con sus notas de esos tramos (en las
    canciones reales aparece y desaparece) y el resto de la capa vuelve al acompañamiento: el centro
    de una guitarra doblada o la reverb de una sola no son otra guitarra (sin esto se inventaba una
    solista en 9 de cada 12 canciones del banco de pruebas que no la tenían).
    """
    names = list(layer_notes)
    layers = dedupe([layer_notes[k] for k in names])
    everything = lambda: sorted(n for x in layers for n in x)  # noqa: E731

    def inside(notes, spans):
        return [n for n in notes if any(p <= n[0] < q for p, q in spans)]

    total = sum(len(x) for x in layers) or 1
    cands = []
    for i, name in enumerate(names):
        # Con dos lados simétricos (guitarra doblada) solo el centro puede ser la solista.
        if hint and hint.startswith("layer") and len(names) == 3 and name != hint:
            continue
        spans = (stats or {}).get(name, {}).get("windows") if stats else [[0, 1e9]]
        if not spans:
            continue
        own = inside(layers[i], spans)
        # Al menos 15 s de solista en la canción y algo de cuerpo.
        if sum(q - p for p, q in spans) < 15 or len(own) < max(20, total * 0.03):
            continue
        st = style(own)
        score = st["single"] - st["overlap"] * 1.5 + (st["pitch"] - 60) / 24 + (0.3 if name == hint else 0)
        cands.append((score, i, spans, own, st))
    if not cands:
        return [], everything(), "sin otra guitarra propia"
    cands.sort(key=lambda c: -c[0])
    score, i, spans, own, st = cands[0]
    # Tiene que tocar como una solista (una línea, no acordes que suenan juntos), y más que las demás.
    others = [style(inside(layers[j], spans)) for j in range(len(layers)) if j != i]
    other_score = max((o["single"] - o["overlap"] * 1.5 + (o["pitch"] - 60) / 24 for o in others if o["n"] >= 10), default=-9)
    if st["overlap"] > 0.85 or score - other_score < 0.15:
        return [], everything(), "sin solista clara"
    lead = own
    lead_set = {(n[0], n[2]) for n in lead}
    rhythm = sorted(n for j, x in enumerate(layers) for n in x if j != i or (n[0], n[2]) not in lead_set)
    secs = sum(q - p for p, q in spans)
    why = f"solista={names[i]} en {len(spans)} tramos ({secs:.0f} s) single={st['single']:.2f} overlap={st['overlap']:.2f}"
    return lead, rhythm, why
