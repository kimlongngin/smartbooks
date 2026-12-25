#!/usr/bin/env python3
"""
Persistent stdin/stdout JSON-lines ASR worker for Ask Suosdey / AutoBooks Voice Input.
Uses local Khmer_Whisper_Final for Khmer (km) and Whisper-large-v3-turbo for Auto / English / Chinese.
Reads:  {"id": "...", "pcm_path": "/tmp/...", "hint": "auto"|"km"|"en"|"zh"}
Writes: {"id": "...", "ok": true, "text": "...", "language": "km"|"en"|"zh"}
"""
import argparse
import json
import os
import sys
import traceback
import numpy as np
import torch
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def pick_device(req: str):
    if req == "cpu":
        return "cpu", torch.float32
    if torch.cuda.is_available():
        return "cuda", torch.float16
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps", torch.float32
    return "cpu", torch.float32


class ModelHolder:
    def __init__(self, whisper_dir: str, khmer_dir: str, device: str, dtype):
        self.whisper_dir = whisper_dir
        self.khmer_dir = khmer_dir
        self.device = device
        self.dtype = dtype
        self._turbo = None
        self._khmer = None

    def load_khmer(self):
        if self._khmer is None:
            proc = AutoProcessor.from_pretrained(self.khmer_dir, local_files_only=True)
            model = AutoModelForSpeechSeq2Seq.from_pretrained(
                self.khmer_dir, torch_dtype=self.dtype, local_files_only=True
            ).to(self.device)
            model.eval()
            self._khmer = (proc, model)
        return self._khmer

    def load_turbo(self):
        if self._turbo is None:
            proc = AutoProcessor.from_pretrained(self.whisper_dir, local_files_only=True)
            model = AutoModelForSpeechSeq2Seq.from_pretrained(
                self.whisper_dir, torch_dtype=self.dtype, local_files_only=True
            ).to(self.device)
            model.eval()
            self._turbo = (proc, model)
        return self._turbo


def detect_script(text: str) -> str:
    for ch in text:
        cp = ord(ch)
        if 0x1780 <= cp <= 0x17FF:
            return "km"
    for ch in text:
        cp = ord(ch)
        if 0x4E00 <= cp <= 0x9FFF:
            return "zh"
    return "en"


def transcribe_with(proc, model, audio: np.ndarray, device: str, dtype, language: str | None):
    inputs = proc(audio, sampling_rate=16000, return_tensors="pt")
    feats = inputs.input_features.to(device=device, dtype=dtype)
    gen_kwargs = {"max_new_tokens": 160}
    if language:
        gen_kwargs["language"] = language
        gen_kwargs["task"] = "transcribe"
    with torch.no_grad():
        ids = model.generate(feats, **gen_kwargs)
    text = proc.batch_decode(ids, skip_special_tokens=True)[0].strip()
    return text


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--whisper", required=True)
    ap.add_argument("--khmer-whisper", required=True)
    ap.add_argument("--device", default="auto")
    args = ap.parse_args()

    device, dtype = pick_device(args.device)
    holder = ModelHolder(args.whisper, args.khmer_whisper, device, dtype)

    # Signal ready immediately; models lazy-load on first request for instant startup
    print(json.dumps({"ready": True, "device": device}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = ""
        try:
            req = json.loads(line)
            req_id = str(req.get("id", ""))
            pcm_path = req["pcm_path"]
            hint = str(req.get("hint", "auto")).lower()

            raw = open(pcm_path, "rb").read()
            audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            if audio.size < 1600:
                print(json.dumps({"id": req_id, "ok": True, "text": "", "language": hint if hint in ("km", "en", "zh") else "en"}), flush=True)
                continue

            if hint == "km":
                proc, model = holder.load_khmer()
                text = transcribe_with(proc, model, audio, device, dtype, "km")
                lang = "km"
            elif hint in ("en", "zh"):
                proc, model = holder.load_turbo()
                text = transcribe_with(proc, model, audio, device, dtype, hint)
                lang = hint
            else:
                # Auto-detect with Whisper-large-v3-turbo; if Khmer is detected, re-run with Khmer_Whisper_Final for best accuracy
                proc, model = holder.load_turbo()
                text = transcribe_with(proc, model, audio, device, dtype, None)
                lang = detect_script(text)
                if lang == "km":
                    kproc, kmodel = holder.load_khmer()
                    ktext = transcribe_with(kproc, kmodel, audio, device, dtype, "km")
                    if ktext:
                        text = ktext

            print(json.dumps({"id": req_id, "ok": True, "text": text, "language": lang}), flush=True)
        except Exception as e:
            print(json.dumps({"id": req_id, "ok": False, "error": str(e), "trace": traceback.format_exc()[-400:]}), flush=True)


if __name__ == "__main__":
    main()
