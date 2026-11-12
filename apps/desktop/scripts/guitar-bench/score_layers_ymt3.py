"""Solista y acompañamiento por el estéreo, transcribiendo cada capa con YourMT3+ en vez de Basic Pitch.

Uso: python score_layers_ymt3.py <carpeta de mezclas> <ymt3_layers.json>
Escribe notes_ymt3L_lead.json / notes_ymt3L_rhythm.json (para eval_split.mjs ... ymt3L files) e
imprime la F1 de cada guitarra junto a la de Basic Pitch (notes_demucs_bpL_*).
"""
import json
import os
import sys
from collections import defaultdict

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "..", "tools"))
from run_bench import f1  # noqa: E402
from guitar_roles import pick_roles  # noqa: E402


def main():
    root, res = sys.argv[1], json.load(open(sys.argv[2]))
    norm = {k.replace("\\", "/"): v for k, v in res.items()}
    rows = defaultdict(lambda: defaultdict(list))
    for name in sorted(os.listdir(root)):
        ld = os.path.join(root, name, "layers_guitar_demucs")
        if not os.path.isdir(ld):
            continue
        info = json.load(open(os.path.join(ld, "layers.json")))
        files = sorted(f for f in os.listdir(ld) if f.endswith(".wav"))
        layer_notes = {}
        for f in files:
            key = next((k for k in norm if k.endswith(f"{name}/layers_guitar_demucs/{f}")), None)
            if key is None:
                break
            # [ini, fin, midi, programa] → [ini, fin, midi, intensidad]; solo lo que el modelo llama guitarra.
            layer_notes[f] = [[n[0], n[1], n[2], 0.5] for n in norm[key] if 24 <= n[3] <= 31]
        if len(layer_notes) != len(files) or not files:
            continue
        lead, rhythm, why = pick_roles(layer_notes, info.get("hint"), info.get("stats"))
        json.dump(lead, open(os.path.join(root, name, "notes_ymt3L_lead.json"), "w"))
        json.dump(rhythm, open(os.path.join(root, name, "notes_ymt3L_rhythm.json"), "w"))
        t = json.load(open(os.path.join(root, name, "truth.json"), encoding="utf-8"))
        cond = name.rsplit("_", 1)[1]
        rows[cond]["YourMT3+"].append((f1(lead, t["solo"])[2], f1(rhythm, t["comp"])[2]))
        bl = os.path.join(root, name, "notes_demucs_bpL_lead.json")
        if os.path.exists(bl):
            rows[cond]["Basic Pitch"].append((f1(json.load(open(bl)), t["solo"])[2], f1(json.load(open(os.path.join(root, name, "notes_demucs_bpL_rhythm.json"))), t["comp"])[2]))
    for cond, r in rows.items():
        for label, v in r.items():
            a = np.array(v)
            print(f"{cond:7s} {label:12s} F1 solista {a[:, 0].mean():.3f}  F1 acomp {a[:, 1].mean():.3f}  (n={len(v)})")


if __name__ == "__main__":
    main()
