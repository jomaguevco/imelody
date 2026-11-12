"""
Banco de transcripción de bajo y guitarra con BabySlakh (Zenodo 4603870: 20 canciones con cada
instrumento por separado y sus notas MIDI exactas). Mide lo que hace la app (Demucs → Basic Pitch) y
alternativas, con F1 de notas de mir_eval (inicio ±50 ms; «+fin» exige además el final).

Uso: python run_slakh.py <carpeta bench/slakh> <método>
Métodos: bp (como la app) · ms:<json por canción> (notas ya sacadas por otra red, ver ms_notes.py).
"""
import glob
import json
import os
import subprocess
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS = os.path.join(HERE, "..", "..", "tools")
sys.path.insert(0, TOOLS)


def truth(track_dir, inst_class):
    import pretty_midi
    import yaml

    meta = yaml.safe_load(open(os.path.join(track_dir, "metadata.yaml"), encoding="utf-8"))
    notes = []
    for sid, st in meta["stems"].items():
        # En BabySlakh «audio_rendered» viene siempre a false: cuenta la pista si su audio existe (suena en la mezcla).
        if st.get("inst_class") != inst_class or not os.path.exists(os.path.join(track_dir, "stems", f"{sid}.wav")):
            continue
        mid = os.path.join(track_dir, "MIDI", f"{sid}.mid")
        if not os.path.exists(mid):
            continue
        for inst in pretty_midi.PrettyMIDI(mid).instruments:
            notes += [(n.start, n.end, n.pitch) for n in inst.notes]
    return notes


def separate(track_dir, out_root):
    name = os.path.basename(track_dir)
    out = os.path.join(out_root, "htdemucs_6s", "mix")
    dst = os.path.join(out_root, name)
    if os.path.exists(os.path.join(dst, "bass.wav")):
        return dst
    py = sys.executable
    subprocess.run([py, "-m", "demucs", "-n", "htdemucs_6s", "--device", "cuda", "-o", out_root, os.path.join(track_dir, "mix.wav")], check=True, capture_output=True)
    os.makedirs(dst, exist_ok=True)
    for f in os.listdir(out):
        os.replace(os.path.join(out, f), os.path.join(dst, f))
    return dst


def score(ref, est):
    import mir_eval

    if not ref:
        return None
    ri = np.array([[s, max(e, s + 0.01)] for s, e, _ in ref])
    rp = np.array([440 * 2 ** ((p - 69) / 12) for *_, p in ref])
    if not est:
        return 0.0, 0.0, 0.0, 0.0
    ei = np.array([[s, max(e, s + 0.01)] for s, e, *_ in est])
    ep = np.array([440 * 2 ** ((n[2] - 69) / 12) for n in est])
    # Slakh renderiza algunos instrumentos transpuestos una octava respecto a su MIDI (el bajo, casi siempre
    # una octava más grave de lo escrito): se compara con el MIDI en la octava que de verdad suena.
    best = None
    for k in (-1, 0, 1):
        rpk = rp * 2.0 ** k
        p, r, f, _ = mir_eval.transcription.precision_recall_f1_overlap(ri, rpk, ei, ep, offset_ratio=None)
        if best is None or f > best[2]:
            _, _, f2, _ = mir_eval.transcription.precision_recall_f1_overlap(ri, rpk, ei, ep)
            best = (p, r, f, f2)
    return best


def main():
    root, method = sys.argv[1], sys.argv[2]
    tracks = sorted(glob.glob(os.path.join(root, "babyslakh_16k", "Track*")))
    sep_root = os.path.join(root, "sep")
    res = {"bass": [], "guitar": []}
    for t in tracks:
        name = os.path.basename(t)
        est = {}
        if method == "bp":
            from stem_notes import transcribe

            d = separate(t, sep_root)
            for inst in ("bass", "guitar"):
                est[inst] = transcribe(os.path.join(d, f"{inst}.wav"), inst)
        elif method.startswith("ms:"):
            f = os.path.join(method[3:], f"{name}.json")
            if not os.path.exists(f):
                continue
            est = json.load(open(f, encoding="utf-8"))
        for inst, cls in (("bass", "Bass"), ("guitar", "Guitar")):
            sc = score(truth(t, cls), est.get(inst, []))
            if sc is not None:
                res[inst].append(sc)
                print(f"{name} {inst:6s} P {sc[0]:.2f} R {sc[1]:.2f} F1 {sc[2]:.2f} (+fin {sc[3]:.2f})", flush=True)
    for inst, rows in res.items():
        if rows:
            a = np.mean(rows, axis=0)
            print(f"== {method} {inst}: {len(rows)} canciones · P {a[0]:.3f} R {a[1]:.3f} F1 {a[2]:.3f} (+fin {a[3]:.3f})")


if __name__ == "__main__":
    main()
