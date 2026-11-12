"""Notas de una pista con YourMT3+ (Chang et al., 2024; transcripción multiinstrumento, Perceiver-TF + MoE).

Uso: python ymt3_notes.py <carpeta yourmt3/space> <salida.json> <audio> [<audio> ...]
Por cada audio escribe en el JSON {audio: [[inicio_s, fin_s, midi, programa], ...]} (programa MIDI
general: 24-31 guitarras, 32-39 bajos, 0-7 pianos, 128 batería). El modelo se carga una vez.
"""
import json
import os
import sys
import warnings

warnings.filterwarnings("ignore")

ARGS = [
    "mc13_256_g4_all_v7_mt3f_sqr_rms_moe_wf4_n8k2_silu_rope_rp_b36_nops@last.ckpt", "-p", "2024",
    "-tk", "mc13_full_plus_256", "-dec", "multi-t5", "-nl", "26", "-enc", "perceiver-tf", "-sqr", "1",
    "-ff", "moe", "-wf", "4", "-nmoe", "8", "-kmoe", "2", "-act", "silu", "-epe", "rope", "-rp", "1",
    "-ac", "spec", "-hop", "300", "-atc", "1", "-pr", "32",
]


def main():
    space, out, files = sys.argv[1], sys.argv[2], sys.argv[3:]
    space = os.path.abspath(space)
    os.chdir(space)  # el modelo busca sus pesos en amt/logs, relativo a la carpeta
    sys.path.insert(0, os.path.join(space, "amt", "src"))
    sys.path.insert(0, space)
    import torch
    import torchaudio
    from model_helper import load_model_checkpoint  # noqa: E402
    from utils.audio import slice_padded_array  # noqa: E402
    from utils.note2event import mix_notes  # noqa: E402
    from utils.event2note import merge_zipped_note_events_and_ties_to_notes  # noqa: E402

    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = load_model_checkpoint(args=ARGS, device="cpu").to(device)
    results = {}
    for f in files:
        audio, sr = torchaudio.load(f)
        audio = torch.mean(audio, dim=0).unsqueeze(0)
        audio = torchaudio.functional.resample(audio, sr, model.audio_cfg["sample_rate"])
        segs = slice_padded_array(audio.numpy(), model.audio_cfg["input_frames"], model.audio_cfg["input_frames"])
        segs = torch.from_numpy(segs.astype("float32")).to(device).unsqueeze(1)
        with torch.inference_mode():
            tokens, _ = model.inference_file(bsz=4, audio_segments=segs)
        starts = [model.audio_cfg["input_frames"] * i / model.audio_cfg["sample_rate"] for i in range(segs.shape[0])]
        per_channel = []
        for ch in range(model.task_manager.num_decoding_channels):
            arr = [a[:, ch, :] for a in tokens]
            zipped, _, _ = model.task_manager.detokenize_list_batches(arr, starts, return_events=True)
            notes, _ = merge_zipped_note_events_and_ties_to_notes(zipped)
            per_channel.append(notes)
        notes = mix_notes(per_channel)
        results[f] = sorted(
            [round(float(n.onset), 3), round(float(n.offset), 3), int(n.pitch), 128 if n.is_drum else int(n.program)] for n in notes
        )
        print(f"{len(results[f])} notas: {os.path.basename(f)}", flush=True)
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(results, fh)


if __name__ == "__main__":
    main()
