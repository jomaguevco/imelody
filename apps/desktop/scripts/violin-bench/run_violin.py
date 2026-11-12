"""Corre y puntúa las variantes del violín sobre el banco.

Uso: python -I run_violin.py <carpeta de mezclas>
Variantes:
  techo      Basic Pitch sobre el violín limpio (lo mejor posible con este transcriptor).
  otros      Demucs → pista «otros» → Basic Pitch, todas las notas (lo que hace hoy la app).
  linea      lo mismo, quedándose con la línea más fuerte y seguida (como la melodía de la voz).
F1 de notas: inicio ±50 ms y altura exacta, contra el violín.
"""
import json
import os
import shutil
import subprocess
import sys

import numpy as np
import mir_eval

PY = sys.executable


def f1(est, ref):
    if not est or not ref:
        return 0.0, 0.0, 0.0
    hz = lambda m: 440.0 * 2 ** ((m - 69) / 12)  # noqa: E731
    ri = np.array([[n[0], max(n[1], n[0] + 0.01)] for n in ref])
    ei = np.array([[n[0], max(n[1], n[0] + 0.01)] for n in est])
    p, r, f, _ = mir_eval.transcription.precision_recall_f1_overlap(ri, np.array([hz(n[2]) for n in ref]), ei, np.array([hz(n[2]) for n in est]), onset_tolerance=0.05, offset_ratio=None)
    return p, r, f


def basic_pitch(src, lo=180, hi=3500, min_len=90):
    from basic_pitch import FilenameSuffix, build_icassp_2022_model_path
    from basic_pitch.inference import predict

    _, _, ev = predict(src, build_icassp_2022_model_path(FilenameSuffix.onnx), onset_threshold=0.5, frame_threshold=0.3, melodia_trick=True, minimum_frequency=lo, maximum_frequency=hi, minimum_note_length=min_len)
    return sorted([[float(s), float(e), int(p), float(a)] for s, e, p, a, *_ in ev])


def other_stem(d):
    out = os.path.join(d, "other.wav")
    if not os.path.exists(out):
        tmp = os.path.join(d, "sep")
        subprocess.run([PY, "-m", "demucs", "-n", "htdemucs_6s", "--device", "cuda", "-o", tmp, os.path.join(d, "mix.wav")], check=True, capture_output=True)
        shutil.move(os.path.join(tmp, "htdemucs_6s", "mix", "other.wav"), out)
        shutil.rmtree(tmp, ignore_errors=True)
    return out


def cached(d, name, fn):
    p = os.path.join(d, f"notes_{name}.json")
    if not os.path.exists(p):
        json.dump(fn(), open(p, "w"))
    return json.load(open(p))


def main():
    root = sys.argv[1]
    rows = {}
    for piece in sorted(os.listdir(root)):
        d = os.path.join(root, piece)
        if not os.path.isdir(d):
            continue
        t = json.load(open(os.path.join(d, "truth.json"), encoding="utf-8"))
        ref = t["violin"]
        res = {}
        res["techo"] = f1(cached(d, "techo", lambda: basic_pitch(os.path.join(d, "violin.wav"))), ref)
        other = cached(d, "otros", lambda: basic_pitch(other_stem(d)))
        res["otros"] = f1(other, ref)
        rows[piece] = res
        print(piece, "  ".join(f"{k} F={v[2]:.2f}" for k, v in res.items()), flush=True)
    for k in next(iter(rows.values())):
        a = np.array([r[k] for r in rows.values()])
        print(f"{k:8s} P={a[:, 0].mean():.3f} R={a[:, 1].mean():.3f} F={a[:, 2].mean():.3f}")


if __name__ == "__main__":
    main()
