"""Violín con YourMT3+: solo las notas que el modelo etiqueta como violín (programa MIDI 40).

Uso: python -I score_ymt3_violin.py <carpeta de mezclas> <ymt3.json>
"""
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from run_violin import f1  # noqa: E402


def main():
    root, res = sys.argv[1], json.load(open(sys.argv[2]))
    norm = {k.replace("\\", "/"): v for k, v in res.items()}
    rows = {}
    for piece in sorted(os.listdir(root)):
        d = os.path.join(root, piece)
        if not os.path.isdir(d):
            continue
        ref = json.load(open(os.path.join(d, "truth.json"), encoding="utf-8"))["violin"]
        for f in ("mix.wav", "other.wav", "violin.wav"):
            key = next((k for k in norm if k.endswith(f"{piece}/{f}")), None)
            if key is None:
                continue
            notes = norm[key]
            for label, keep in (("violín (40)", lambda p: p == 40), ("cuerdas (40-47)", lambda p: 40 <= p <= 47), ("todo menos batería", lambda p: p != 128)):
                rows.setdefault(f"{f} · {label}", []).append(f1([n for n in notes if keep(n[3])], ref))
    for k, v in rows.items():
        a = np.array(v)
        print(f"{k:34s} P={a[:, 0].mean():.3f} R={a[:, 1].mean():.3f} F={a[:, 2].mean():.3f} (n={len(v)})")


if __name__ == "__main__":
    main()
