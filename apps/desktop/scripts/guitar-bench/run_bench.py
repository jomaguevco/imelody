"""Corre las variantes de separación + transcripción sobre las mezclas del banco y las puntúa.

Uso: python run_bench.py <carpeta de mezclas> <tools de imelody> [variantes separadas por comas]
Por cada mezcla y variante deja notes_<variante>.json ([[ini, fin, midi, intensidad]]) y escribe
scores.json con la F1 de notas (inicio ±50 ms, altura exacta) contra las dos guitarras juntas.
"""
import json
import os
import subprocess
import sys
import shutil

import numpy as np
import mir_eval

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS = os.path.join(HERE, "..", "..", "tools")
PY = sys.executable


def separate_demucs(d, models):
    out = os.path.join(d, "guitar_demucs.wav")
    if os.path.exists(out):
        return out
    tmp = os.path.join(d, "sep")
    subprocess.run([PY, "-m", "demucs", "-n", "htdemucs_6s", "--device", "cuda", "-o", tmp, os.path.join(d, "mix.wav")], check=True, capture_output=True)
    shutil.move(os.path.join(tmp, "htdemucs_6s", "mix", "guitar.wav"), out)
    shutil.rmtree(tmp, ignore_errors=True)
    return out


def basic_pitch(src, onset=0.5, frame=0.3, melodia=True, min_len=80):
    from basic_pitch import FilenameSuffix, build_icassp_2022_model_path
    from basic_pitch.inference import predict

    _, _, events = predict(src, build_icassp_2022_model_path(FilenameSuffix.onnx), onset_threshold=onset, frame_threshold=frame,
                           melodia_trick=melodia, minimum_frequency=75, maximum_frequency=1400, minimum_note_length=min_len)
    return sorted([[float(s), float(e), int(p), float(a)] for s, e, p, a, *_ in events])


def f1(est, ref):
    if not est or not ref:
        return 0.0, 0.0, 0.0
    ri = np.array([[n[0], max(n[1], n[0] + 0.01)] for n in ref])
    rp = np.array([440.0 * 2 ** ((n[2] - 69) / 12) for n in ref])
    ei = np.array([[n[0], max(n[1], n[0] + 0.01)] for n in est])
    ep = np.array([440.0 * 2 ** ((n[2] - 69) / 12) for n in est])
    p, r, f, _ = mir_eval.transcription.precision_recall_f1_overlap(ri, rp, ei, ep, onset_tolerance=0.05, offset_ratio=None)
    return p, r, f


VARIANTS = {
    "demucs_bp": (separate_demucs, {}),
}


def main():
    root, models = sys.argv[1], sys.argv[2]
    names = sys.argv[3].split(",") if len(sys.argv) > 3 else list(VARIANTS)
    scores = {}
    for name in sorted(os.listdir(root)):
        d = os.path.join(root, name)
        if not os.path.isdir(d):
            continue
        truth = json.load(open(os.path.join(d, "truth.json"), encoding="utf-8"))
        ref = truth["comp"] + truth["solo"]
        scores[name] = {}
        for v in names:
            sep, kw = VARIANTS[v]
            cache = os.path.join(d, f"notes_{v}.json")
            if os.path.exists(cache):
                notes = json.load(open(cache))
            else:
                notes = basic_pitch(sep(d, models), **kw)
                json.dump(notes, open(cache, "w"))
            scores[name][v] = f1(notes, ref)
            print(name, v, "P=%.2f R=%.2f F=%.2f" % scores[name][v], flush=True)
    json.dump(scores, open(os.path.join(root, "scores.json"), "w"), indent=1)
    for v in names:
        for cond in ("center", "wide"):
            fs = [s[v][2] for k, s in scores.items() if k.endswith(cond) and v in s]
            if fs:
                print(f"{v:12s} {cond:6s} F1 media {np.mean(fs):.3f}  (n={len(fs)})")


if __name__ == "__main__":
    main()
