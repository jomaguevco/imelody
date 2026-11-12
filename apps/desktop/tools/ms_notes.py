"""
Notas de cada instrumento de una canción con MuScriptor (Kyutai / Mirelo / IRCAM, ISMIR 2026; pesos
CC BY-NC 4.0, código MIT; github.com/muscriptor/muscriptor). Transcribe la mezcla entera y dice qué
instrumento toca cada nota (se puede limitar a una lista con --instruments).

Corre en su propio entorno (%LOCALAPPDATA%\\iMelody\\tools\\muscriptor), con torch para CUDA 13.

Uso: python ms_notes.py <audio> <salida.json> [tamaño=large] [instrumentos separados por comas]
Escribe {"model", "groups": {"bass": [[ini, fin, midi, vel], ...], "guitar": [...], ...}, "raw": {instrumento: [...]}}.
"""
import json
import sys

GROUPS = {
    "bass": ("acoustic_bass", "electric_bass", "contrabass"),
    "guitar": ("acoustic_guitar", "clean_electric_guitar", "distorted_electric_guitar"),
    "piano": ("acoustic_piano", "electric_piano"),
    "vocals": ("voice",),
    "violin": ("violin",),
}


def transcribe(src: str, size: str = "large", instruments=None) -> dict:
    import torch
    from muscriptor import NoteEndEvent, TranscriptionModel

    # Media precisión: el modelo grande (1.400 M) cabe en una GPU de 6 GB (en 32 bits la llenaba y se arrastraba).
    model = TranscriptionModel.load_model(size, device="cuda" if torch.cuda.is_available() else "cpu", dtype="float16")
    raw: dict[str, list] = {}
    for ev in model.transcribe(src, instruments=instruments):
        if isinstance(ev, NoteEndEvent):
            s = ev.start_event
            raw.setdefault(s.instrument, []).append([round(s.start_time, 3), round(max(ev.end_time, s.start_time + 0.03), 3), int(s.pitch), 0.8])
    for v in raw.values():
        v.sort(key=lambda n: (n[0], n[2]))
    groups = {g: sorted((n for name in names for n in raw.get(name, [])), key=lambda n: (n[0], n[2])) for g, names in GROUPS.items()}
    return {"model": f"muscriptor-{size}", "groups": groups, "raw": raw}


def main() -> None:
    src, out = sys.argv[1], sys.argv[2]
    size = sys.argv[3] if len(sys.argv) > 3 else "large"
    inst = sys.argv[4].split(",") if len(sys.argv) > 4 and sys.argv[4] else None
    data = transcribe(src, size, inst)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f)


if __name__ == "__main__":
    main()
