"""Compara cómo sacar el piano: Basic Pitch (lo de ahora) contra el modelo de piano de ByteDance
(Kong et al., 2021), con el piano solo, el dúo con violín y las pistas que deja Demucs del dúo.

Uso: python -I run_piano.py <mezclas> <modelo.pth>
F1 de notas: inicio ±50 ms y altura exacta (mir_eval), contra el MIDI de la obra.
"""
import json
import os
import shutil
import subprocess
import sys
import warnings

warnings.filterwarnings("ignore")
import librosa  # noqa: E402
import mir_eval  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

PY = sys.executable
_bd = None


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def f1(est, ref):
    if not est:
        return [0.0, 0.0, 0.0]
    ri = np.array([[n[0], max(n[1], n[0] + 0.05)] for n in ref])
    ei = np.array([[n[0], max(n[1], n[0] + 0.05)] for n in est])
    p, r, f, _ = mir_eval.transcription.precision_recall_f1_overlap(ri, np.array([hz(n[2]) for n in ref]), ei, np.array([hz(n[2]) for n in est]), onset_tolerance=0.05, offset_ratio=None)
    return [round(p, 3), round(r, 3), round(f, 3)]


def basic_pitch(src):
    from basic_pitch import FilenameSuffix, build_icassp_2022_model_path
    from basic_pitch.inference import predict

    _, _, ev = predict(src, build_icassp_2022_model_path(FilenameSuffix.onnx), onset_threshold=0.5, frame_threshold=0.3, melodia_trick=True, minimum_frequency=27, maximum_frequency=4200, minimum_note_length=60)
    return sorted([float(s), float(e), int(p)] for s, e, p, *_ in ev)


def bytedance(src, ckpt):
    global _bd
    import torch
    from piano_transcription_inference import PianoTranscription

    if _bd is None:
        _bd = PianoTranscription(checkpoint_path=ckpt, device=torch.device("cuda" if torch.cuda.is_available() else "cpu"))
    audio, _ = librosa.load(src, sr=16000, mono=True)
    res = _bd.transcribe(audio, None)
    return sorted([float(e["onset_time"]), float(e["offset_time"]), int(e["midi_note"])] for e in res["est_note_events"])


def stems(d):
    """Demucs (el mismo modelo que la app) sobre el dúo: la pista de piano y la suma sin «otros» ni batería."""
    sep = os.path.join(d, "sep", "htdemucs_6s", "duet")
    if not os.path.exists(os.path.join(sep, "piano.wav")):
        subprocess.run([PY, "-m", "demucs", "-n", "htdemucs_6s", "--device", "cuda", "-o", os.path.join(d, "sep"), os.path.join(d, "duet.wav")], check=True, capture_output=True)
    out = os.path.join(d, "stems_sum.wav")
    if not os.path.exists(out):
        parts = [sf.read(os.path.join(sep, f"{s}.wav"))[0] for s in ("piano", "guitar", "bass", "vocals")]
        sf.write(out, np.sum(parts, axis=0), 44100)
    return os.path.join(sep, "piano.wav"), out


def cached(d, name, fn):
    p = os.path.join(d, f"notes_{name}.json")
    if not os.path.exists(p):
        json.dump(fn(), open(p, "w"))
    return json.load(open(p))


def main():
    root, ckpt = sys.argv[1:3]
    table = {}
    for piece in sorted(os.listdir(root)):
        d = os.path.join(root, piece)
        if not os.path.isdir(d):
            continue
        ref = json.load(open(os.path.join(d, "truth.json"), encoding="utf-8"))["piano"]
        piano_stem, stem_sum = stems(d)
        srcs = {"solo": os.path.join(d, "piano.wav"), "duo": os.path.join(d, "duet.wav"), "pista_piano": piano_stem, "suma_pistas": stem_sum}
        res = {}
        for sname, src in srcs.items():
            res[f"bp/{sname}"] = f1(cached(d, f"bp_{sname}", lambda: basic_pitch(src)), ref)
            res[f"bd/{sname}"] = f1(cached(d, f"bd_{sname}", lambda: bytedance(src, ckpt)), ref)
        table[piece] = res
        print(piece, len(ref), json.dumps({k: v[2] for k, v in res.items()}), flush=True)
    keys = list(next(iter(table.values())).keys())
    print("\nMEDIA (precisión / exhaustividad / F1)")
    for k in keys:
        m = np.mean([table[p][k] for p in table], axis=0)
        print(f"  {k:18s} P={m[0]:.3f}  R={m[1]:.3f}  F1={m[2]:.3f}")
    json.dump(table, open(os.path.join(root, "results.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
