"""
Pasa las 20 canciones de BabySlakh por MuScriptor (mezcla entera) y deja un JSON por canción con las notas
de bajo y guitarra, para run_slakh.py (método ms:<carpeta>). Corre con el Python del entorno de MuScriptor.

Uso: python ms_slakh.py <carpeta bench/slakh> <salida> [tamaño] [mix|stems]
  mix: la mezcla entera · stems: las pistas de Demucs (sep/) con el instrumento fijado.
"""
import glob
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "tools"))


def main():
    import torch
    from muscriptor import NoteEndEvent, TranscriptionModel
    from ms_notes import GROUPS

    root, out = sys.argv[1], sys.argv[2]
    size = sys.argv[3] if len(sys.argv) > 3 else "large"
    mode = sys.argv[4] if len(sys.argv) > 4 else "mix"
    os.makedirs(out, exist_ok=True)
    model = TranscriptionModel.load_model(size, device="cuda" if torch.cuda.is_available() else "cpu", dtype="float16")

    def run(src, instruments=None):
        raw = {}
        for ev in model.transcribe(src, instruments=instruments):
            if isinstance(ev, NoteEndEvent):
                s = ev.start_event
                raw.setdefault(s.instrument, []).append([s.start_time, max(ev.end_time, s.start_time + 0.03), int(s.pitch)])
        return raw

    for t in sorted(glob.glob(os.path.join(root, "babyslakh_16k", "Track*"))):
        name = os.path.basename(t)
        dst = os.path.join(out, f"{name}.json")
        if os.path.exists(dst):
            continue
        t0 = time.time()
        res = {}
        if mode == "mix":
            raw = run(os.path.join(t, "mix.wav"))
            for g in ("bass", "guitar"):
                res[g] = sorted((n for k in GROUPS[g] for n in raw.get(k, [])), key=lambda n: n[0])
        else:
            for g in ("bass", "guitar"):
                stem = os.path.join(root, "sep", name, f"{g}.wav")
                raw = run(stem, list(GROUPS[g]))
                res[g] = sorted((n for k in GROUPS[g] for n in raw.get(k, [])), key=lambda n: n[0])
        json.dump(res, open(dst, "w", encoding="utf-8"))
        print(f"{name}: {time.time() - t0:.0f} s · bajo {len(res['bass'])} · guitarra {len(res['guitar'])}", flush=True)


if __name__ == "__main__":
    main()
