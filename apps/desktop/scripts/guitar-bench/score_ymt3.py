"""Compara YourMT3+ con Basic Pitch en el banco (F1 de notas de las dos guitarras juntas).

Uso: python score_ymt3.py <carpeta de mezclas> <ymt3_all.json>
YourMT3+ etiqueta el instrumento de cada nota: se cuentan solo las de guitarra (programas 24-31).
"""
import json
import os
import sys
from collections import defaultdict

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from run_bench import f1  # noqa: E402


def main():
    root, res = sys.argv[1], json.load(open(sys.argv[2]))
    by = defaultdict(lambda: defaultdict(list))
    for name in sorted(os.listdir(root)):
        d = os.path.join(root, name)
        if not os.path.isdir(d):
            continue
        cond = name.rsplit("_", 1)[1]
        t = json.load(open(os.path.join(d, "truth.json"), encoding="utf-8"))
        ref = t["comp"] + t["solo"]
        bp = os.path.join(d, "notes_demucs_bp.json")
        if os.path.exists(bp):
            by[cond]["Basic Pitch (pista Demucs)"].append(f1(json.load(open(bp)), ref))
        for f, label in (("guitar_demucs.wav", "YourMT3+ (pista Demucs)"), ("mix.wav", "YourMT3+ (mezcla entera)")):
            key = next((k for k in res if k.replace("\\", "/").endswith(f"{name}/{f}")), None)
            if key is None:
                continue
            g = [n for n in res[key] if 24 <= n[3] <= 31]
            by[cond][label].append(f1(g, ref))
            by[cond][label + ", todo lo transcrito"].append(f1([n for n in res[key] if n[3] != 128], ref))
    for cond, rows in by.items():
        print(f"== {cond}")
        for label, v in rows.items():
            a = np.array(v)
            print(f"  {label:44s} P={a[:, 0].mean():.3f} R={a[:, 1].mean():.3f} F={a[:, 2].mean():.3f} (n={len(v)})")


if __name__ == "__main__":
    main()
