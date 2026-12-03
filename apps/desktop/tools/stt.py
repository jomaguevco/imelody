"""Oído de Lyra: Whisper (faster-whisper large-v3) como servidor que se queda cargado.

Lee por la entrada estándar una ruta de WAV por línea y responde una línea JSON {"text": ...} (o
{"error": ...}). El modelo se carga una vez (unos segundos) y después cada frase tarda poco en la GPU.

Precisión ante todo (el usuario: «la transcripción exacta, lo mejor que puedas»): media precisión completa
(float16, no int8), búsqueda en haz de 5 y, si el idioma detectado no es español ni inglés (en frases cortas a
veces se equivoca), se repite en español.

Uso: python stt.py <carpeta de modelos> [idioma]
"""
import json
import os
import sys

PROMPT = (
    "Lyra, ¿qué acordes van en La menor? Pon el metrónomo a 90. Lyra, afina mi guitarra. Acordes, tonalidad, "
    "escala, metrónomo, afinador, BPM, Do, Re, Mi, Fa, Sol, La, Si, sostenido, bemol, menor, mayor, séptima, "
    "cejilla, FL Studio, iMelody."
)


def main() -> None:
    models_dir = sys.argv[1]
    # «auto»: español o inglés, lo que hables (a Dyli se le habla en los dos).
    lang_arg = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else "auto"
    language = None if lang_arg == "auto" else lang_arg
    import torch

    if os.name == "nt":
        os.add_dll_directory(os.path.join(os.path.dirname(torch.__file__), "lib"))
    from faster_whisper import WhisperModel

    cuda = torch.cuda.is_available()
    model = WhisperModel(
        "large-v3",
        device="cuda" if cuda else "cpu",
        compute_type="float16" if cuda else "int8",
        download_root=models_dir,
    )

    def run(path, lang):
        segments, info = model.transcribe(
            path,
            language=lang,
            beam_size=5,
            temperature=0.0,
            # La voz ya llega recortada (la app solo manda lo que se habla): sin filtro de silencios.
            vad_filter=False,
            without_timestamps=True,
            condition_on_previous_text=False,
            # Pistas para que entienda su nombre y los términos musicales.
            initial_prompt=PROMPT,
        )
        return " ".join(s.text.strip() for s in segments).strip(), info

    print(json.dumps({"ready": True, "device": "cuda" if cuda else "cpu"}), flush=True)
    for line in sys.stdin:
        path = line.strip()
        if not path:
            continue
        try:
            text, info = run(path, language)
            if language is None and getattr(info, "language", "es") not in ("es", "en"):
                text, _ = run(path, "es")
            print(json.dumps({"text": text}, ensure_ascii=False), flush=True)
        except Exception as e:  # noqa: BLE001 - se informa a la app y se sigue escuchando
            print(json.dumps({"error": str(e)}), flush=True)


if __name__ == "__main__":
    main()
