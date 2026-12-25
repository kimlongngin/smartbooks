#!/usr/bin/env python3
"""
Persistent stdin/stdout JSON-lines text-to-speech worker for AutoBooks voice replies (Sales Inbox, web chat).
Uses the local VoxCPM2 model (model_AI/VoxCPM2-TTS: 30 languages including Khmer, 48 kHz).
Reads:  {"id": "...", "text": "...", "out_path": "/tmp/....wav", "voice": "(A warm young woman)", "steps": 10, "cfg": 2.0}
Writes: {"ready": true} once loaded, then {"id": "...", "ok": true, "seconds": 3.2, "sample_rate": 48000}
"""
import argparse
import json
import os
import sys
import traceback

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
# VoxCPM uses float32 on Apple GPUs by default (~9 GB, 80-90 s a sentence on a 16 GB Mac). bfloat16 measured at
# 7-9 s a sentence with the same Whisper round-trip text, so it is the default here; set VOXCPM_MPS_DTYPE=float32 to undo.
os.environ.setdefault("VOXCPM_MPS_DTYPE", "bfloat16")


def say(msg: dict):
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, help="Local VoxCPM2 directory")
    args = ap.parse_args()

    import numpy as np
    import soundfile as sf
    from voxcpm import VoxCPM

    # torch.compile only works on CUDA; on a Mac it would only print a warning.
    model = VoxCPM.from_pretrained(args.model, load_denoiser=False, optimize=False)
    rate = int(model.tts_model.sample_rate)
    say({"ready": True, "sample_rate": rate})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            text = (req.get("text") or "").strip()
            if not text:
                raise ValueError("No text to speak")
            voice = (req.get("voice") or "").strip()
            wav = model.generate(
                text=f"{voice}{text}" if voice else text,
                cfg_value=float(req.get("cfg") or 2.0),
                inference_timesteps=int(req.get("steps") or 10),
            )
            wav = np.asarray(wav, dtype=np.float32).reshape(-1)
            sf.write(req["out_path"], wav, rate)
            say({"id": req_id, "ok": True, "seconds": round(len(wav) / rate, 2), "sample_rate": rate})
        except Exception as e:  # one bad request must not stop the worker
            traceback.print_exc(file=sys.stderr)
            say({"id": req_id, "ok": False, "error": str(e)[:300]})


if __name__ == "__main__":
    main()
