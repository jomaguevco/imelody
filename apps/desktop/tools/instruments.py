"""Qué instrumentos suenan en una canción y cuándo, con un clasificador de sonidos entrenado en
AudioSet (Audio Spectrogram Transformer, MIT, mAP 0,459; pesos en safetensors).

Uso: python instruments.py <salida.json> <pista.mp3> [<pista.mp3> ...]
Escucha cada pista separada en ventanas de 4 s (cada 2 s) y escribe
{"instruments": [{"id", "label", "stems", "confidence", "segments": [[ini, fin], ...]}], "model": ...}.
Solo se nombra un instrumento si aparece claro en varias ventanas seguidas: preferimos callar a
inventar. El modelo no distingue bongós ni congas de una batería: no los nombra (mejor callar que inventar).
"""
import json
import os
import sys
import warnings

warnings.filterwarnings("ignore")
os.environ.setdefault("TRANSFORMERS_NO_ADVISORY_WARNINGS", "1")

import numpy as np  # noqa: E402
import librosa  # noqa: E402
import torch  # noqa: E402

MODEL = "MIT/ast-finetuned-audioset-10-10-0.4593"
# Etiqueta de AudioSet → (id, nombre en la app). Varias etiquetas pueden ir al mismo instrumento.
INSTRUMENTS = {
    "Violin, fiddle": ("violin", "Violín"),
    "Cello": ("cello", "Violonchelo"),
    "Double bass": ("contrabajo", "Contrabajo"),
    "String section": ("cuerdas", "Sección de cuerdas"),
    "Bowed string instrument": ("cuerdas", "Sección de cuerdas"),
    "Orchestra": ("orquesta", "Orquesta"),
    "Trumpet": ("trompeta", "Trompeta"),
    "Trombone": ("trombon", "Trombón"),
    "French horn": ("trompa", "Trompa"),
    "Brass instrument": ("metales", "Metales"),
    "Saxophone": ("saxo", "Saxofón"),
    "Clarinet": ("clarinete", "Clarinete"),
    "Flute": ("flauta", "Flauta"),
    "Harmonica": ("armonica", "Armónica"),
    "Accordion": ("acordeon", "Acordeón"),
    "Bagpipes": ("gaita", "Gaita"),
    "Harp": ("arpa", "Arpa"),
    "Banjo": ("banjo", "Banjo"),
    "Mandolin": ("mandolina", "Mandolina"),
    "Ukulele": ("ukelele", "Ukelele"),
    "Organ": ("organo", "Órgano"),
    "Hammond organ": ("organo", "Órgano"),
    "Electronic organ": ("organo", "Órgano"),
    "Synthesizer": ("sinte", "Sintetizador"),
    "Harpsichord": ("clave", "Clave (clavecín)"),
    "Marimba, xylophone": ("marimba", "Marimba / xilófono"),
    "Glockenspiel": ("glockenspiel", "Glockenspiel"),
    "Vibraphone": ("vibrafono", "Vibráfono"),
    "Steelpan": ("steelpan", "Steelpan"),
    "Tubular bells": ("campanas", "Campanas"),
    "Tabla": ("tabla", "Tabla"),
    "Tambourine": ("pandereta", "Pandereta"),
    "Cowbell": ("cencerro", "Cencerro"),
    "Wood block": ("woodblock", "Wood block"),
    "Gong": ("gong", "Gong"),
}
WIN, HOP, SR = 4.0, 2.0, 16000
THRESHOLD = 0.25  # probabilidad mínima en una ventana
MIN_WINDOWS = 3  # ventanas seguidas (≈ 8 s) para creérselo


def main():
    out, files = sys.argv[1], sys.argv[2:]
    from transformers import ASTFeatureExtractor, ASTForAudioClassification

    fe = ASTFeatureExtractor.from_pretrained(MODEL)
    model = ASTForAudioClassification.from_pretrained(MODEL, use_safetensors=True).eval()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = model.to(device)
    label_ids = {lab: i for i, lab in model.config.id2label.items() if lab in INSTRUMENTS}
    found = {}
    for f in files:
        stem = os.path.splitext(os.path.basename(f))[0]
        y, _ = librosa.load(f, sr=SR, mono=True)
        starts = np.arange(0, max(1, len(y) / SR - WIN / 2), HOP)
        probs = []
        for k in range(0, len(starts), 16):
            batch = [y[int(s * SR) : int((s + WIN) * SR)] for s in starts[k : k + 16]]
            batch = [b if len(b) >= SR else np.pad(b, (0, SR - len(b))) for b in batch]
            # Una ventana casi en silencio no dice nada (y el modelo inventa en el ruido).
            loud = [float(np.sqrt(np.mean(b**2))) > 0.004 for b in batch]
            feats = fe(batch, sampling_rate=SR, return_tensors="pt")
            with torch.inference_mode():
                logits = model(**{k2: v.to(device) for k2, v in feats.items()}).logits
            p = torch.sigmoid(logits).cpu().numpy()
            for row, ok in zip(p, loud):
                probs.append(row if ok else np.zeros_like(row))
        probs = np.array(probs)
        for lab, idx in label_ids.items():
            iid, name = INSTRUMENTS[lab]
            on = probs[:, idx] >= THRESHOLD
            segs, run = [], None
            for w, flag in enumerate(on):
                if flag and run is None:
                    run = w
                if (not flag or w == len(on) - 1) and run is not None:
                    end = w if flag else w - 1
                    if end - run + 1 >= MIN_WINDOWS:
                        segs.append([float(starts[run]), float(starts[end] + WIN), float(probs[run : end + 1, idx].mean())])
                    run = None
            if not segs:
                continue
            item = found.setdefault(iid, {"id": iid, "label": name, "stems": [], "segments": [], "conf": []})
            if stem not in item["stems"]:
                item["stems"].append(stem)
            item["segments"] += [[round(a, 1), round(b, 1)] for a, b, _ in segs]
            item["conf"] += [c for *_, c in segs]
        print(f"{stem}: {len(starts)} ventanas", flush=True)
    instruments = []
    for item in found.values():
        segs = sorted(item["segments"])
        merged = []
        for a, b in segs:
            if merged and a <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], b)
            else:
                merged.append([a, b])
        total = sum(b - a for a, b in merged)
        instruments.append({"id": item["id"], "label": item["label"], "stems": item["stems"], "confidence": round(float(np.mean(item["conf"])), 3), "seconds": round(total, 1), "segments": merged})
    instruments.sort(key=lambda x: -x["seconds"])
    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"model": MODEL, "threshold": THRESHOLD, "instruments": instruments}, fh, ensure_ascii=False)
    for i in instruments:
        print(f"  {i['label']}: {i['seconds']:.0f} s (confianza {i['confidence']:.2f}) en {', '.join(i['stems'])}")


if __name__ == "__main__":
    main()
