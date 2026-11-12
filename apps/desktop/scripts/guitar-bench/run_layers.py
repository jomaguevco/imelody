"""Variante «capas»: separa la guitarra por el estéreo, transcribe cada capa y decide cuál es la solista.

Uso: python run_layers.py <carpeta de mezclas> [stem=guitar_demucs.wav] [variante=demucs_bp]
Deja notes_<variante>L_lead.json y notes_<variante>L_rhythm.json (o nada si no hay capas).
"""
import json
import os
import subprocess
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "..", "tools"))
from run_bench import basic_pitch, f1  # noqa: E402
from guitar_roles import pick_roles  # noqa: E402

PY = sys.executable
LAYERS = os.path.join(HERE, "..", "..", "tools", "guitar_layers.py")


def main():
    root = sys.argv[1]
    stem = sys.argv[2] if len(sys.argv) > 2 else "guitar_demucs.wav"
    variant = (sys.argv[3] if len(sys.argv) > 3 else "demucs_bp") + "L"
    for name in sorted(os.listdir(root)):
        d = os.path.join(root, name)
        src = os.path.join(d, stem)
        if not os.path.exists(src):
            continue
        ld = os.path.join(d, "layers_" + stem.split(".")[0])
        if not os.path.exists(os.path.join(ld, "layers.json")):
            subprocess.run([PY, LAYERS, src, ld], check=True, capture_output=True)
        info = json.load(open(os.path.join(ld, "layers.json")))
        files = sorted(f for f in os.listdir(ld) if f.endswith(".wav"))
        if info.get("split") in (None, "none") or not files:
            print(name, "sin capas", info.get("sideEnergy"))
            for f in ("lead", "rhythm"):
                p = os.path.join(d, f"notes_{variant}_{f}.json")
                if os.path.exists(p):
                    os.remove(p)
            continue
        layer_notes = {}
        for f in files:
            cache = os.path.join(ld, f + ".notes.json")
            if not os.path.exists(cache):
                json.dump(basic_pitch(os.path.join(ld, f)), open(cache, "w"))
            layer_notes[f] = json.load(open(cache))
        lead, rhythm, why = pick_roles(layer_notes, info.get("hint"), info.get("stats"))
        json.dump(lead, open(os.path.join(d, f"notes_{variant}_lead.json"), "w"))
        json.dump(rhythm, open(os.path.join(d, f"notes_{variant}_rhythm.json"), "w"))
        truth = json.load(open(os.path.join(d, "truth.json"), encoding="utf-8"))
        print(name, info["split"], [round(p, 2) for p in info.get("peaks", [])], why,
              "F1 solista %.2f acomp %.2f" % (f1(lead, truth["solo"])[2], f1(rhythm, truth["comp"])[2]), flush=True)


if __name__ == "__main__":
    main()
