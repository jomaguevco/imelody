"""
Banco del pulso y el compás con GTZAN (1000 fragmentos de 30 s, pulsos y compases anotados a mano por
Marchand y Peeters; la red «Beat This!» NO se entrenó con ellos). Datos de Zenodo 13922116: gtzan.zip
(espectrogramas) y beat_this_annotations.zip.

Uso: python run_gtzan.py <carpeta bench/beats> [n] [metodo...]
Métodos: raw (picos de la red, como antes) · hmm (seguidor de compás de beat_hmm.py).
Mide F de pulsos y de comienzos de compás (±70 ms, mir_eval), CMLt/AMLt y el compás (3 o 4).
"""
import os
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "tools"))
import beat_hmm  # noqa: E402


def main():
    root = sys.argv[1]
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 200
    methods = sys.argv[3:] or ["raw", "hmm"]
    import mir_eval
    import torch
    from beat_this.inference import Spect2Frames, Postprocessor

    ck = os.path.join(os.environ["LOCALAPPDATA"], "iMelody", "tools", "models", "beat_this", "final0.ckpt")
    s2f = Spect2Frames(ck if os.path.exists(ck) else "final0", device="cuda" if torch.cuda.is_available() else "cpu")
    post = Postprocessor(type="minimal")
    z = np.load(os.path.join(root, "gtzan", "gtzan.npz"))
    keys = sorted(z.keys())
    # Repartidas entre los 10 géneros.
    keys = keys[:: max(1, len(keys) // n)][:n]
    ann_dir = os.path.join(root, "ann", "beat_this_annotations-1.0", "gtzan", "annotations", "beats")
    res = {m: {"F": [], "dF": [], "CMLt": [], "AMLt": [], "meter": []} for m in methods}
    t0 = time.time()
    for key in keys:
        name = key.split("/")[0]
        ann_file = os.path.join(ann_dir, name + ".beats")
        if not os.path.exists(ann_file):
            continue
        ann = np.loadtxt(ann_file, ndmin=2)
        ref_beats = ann[:, 0]
        ref_down = ann[ann[:, 1] == 1, 0] if ann.shape[1] > 1 else np.array([])
        ref_meter = int(ann[:, 1].max()) if ann.shape[1] > 1 else 0
        spect = torch.tensor(z[key].astype(np.float32), device=s2f.device)
        bl, dl = s2f(spect)
        bl = bl.cpu().numpy()
        dl = dl.cpu().numpy()
        for m in methods:
            if m in ("raw", "rawm"):
                b, d = post(torch.tensor(bl), torch.tensor(dl))
                meter = 4
                if m == "rawm":
                    meter = beat_hmm.meter_from(np.asarray(b), np.asarray(d))
            else:
                kw = dict(x.split('=') for x in m.split(':')[1:])
                b, d, meter = beat_hmm.track(bl, dl, tempo_lambda=float(kw.get('tl', 100)), obs_lambda=int(kw.get('ol', 16)), max_tempo_step=int(kw.get('ts', 2)))
            b = mir_eval.beat.trim_beats(np.asarray(b, dtype=float))
            rb = mir_eval.beat.trim_beats(ref_beats)
            res[m]["F"].append(mir_eval.beat.f_measure(rb, b))
            if len(ref_down) > 2:
                res[m]["dF"].append(mir_eval.beat.f_measure(mir_eval.beat.trim_beats(ref_down), mir_eval.beat.trim_beats(np.asarray(d, dtype=float))))
            cmlc, cmlt, amlc, amlt = mir_eval.beat.continuity(rb, b)
            res[m]["CMLt"].append(cmlt)
            res[m]["AMLt"].append(amlt)
            if ref_meter in (3, 4):
                res[m]["meter"].append(meter == ref_meter)
    print(f"{len(res[methods[0]]['F'])} fragmentos en {time.time() - t0:.0f} s")
    for m in methods:
        r = res[m]
        print(f"{m:5s} pulso F {np.mean(r['F']):.3f} · compás F {np.mean(r['dF']):.3f} · CMLt {np.mean(r['CMLt']):.3f} · AMLt {np.mean(r['AMLt']):.3f} · compás 3/4 acertado {np.mean(r['meter']):.3f} ({len(r['meter'])})")


if __name__ == "__main__":
    main()
