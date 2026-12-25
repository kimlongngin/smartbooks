#!/usr/bin/env python3
"""Live meeting speech-to-text, English and/or Khmer, with translation both ways.

A long-running worker. It loads, once per session:
  - Whisper large-v3-turbo (model_AI/Whisper-large-v3-turbo) for English speech
    and for telling English from Khmer,
  - the Khmer fine-tuned Whisper (model_AI/Khmer_Whisper_Final) for Khmer speech,
  - NLLB-200 (model_AI/NLLB-200-distilled-600M) for English <-> Khmer,
as the spoken --language (en, km or auto) needs. Then it answers requests on
stdin, one JSON object per line:

  {"op": "asr", "id": n, "pcm": "<base64 int16 LE, 16 kHz mono>", "final": bool,
   "previous": "en"|"km"}           -> {"text", "language", "detected", "confidence"}
  {"op": "translate", "id": n, "text": str, "source": "en"|"km"} -> {"translation"}
  {"op": "quit"}

Replies go to stdout as lines starting with "@@" followed by JSON, so library
messages on stdout can never be mistaken for a reply. Everything runs offline:
no audio, text or model request leaves the machine.
"""
import argparse
import base64
import contextlib
import json
import queue
import threading
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np
import torch

from whisper_helpers import LANGUAGE_CODES, collapse_repeats, is_hallucination, load_whisper_pipeline, normalize_text

RATE = 16000
# Cambodian place names NLLB often leaves in Latin letters inside Khmer output.
PLACES = {
    "Phnom Penh": "ភ្នំពេញ", "Siem Reap": "សៀមរាប", "Battambang": "បាត់ដំបង",
    "Sihanoukville": "ក្រុងព្រះសីហនុ", "Kampot": "កំពត", "Kep": "កែប", "Takeo": "តាកែវ",
    "Kandal": "កណ្ដាល", "Kampong Cham": "កំពង់ចាម", "Kampong Speu": "កំពង់ស្ពឺ",
    "Kampong Thom": "កំពង់ធំ", "Kampong Chhnang": "កំពង់ឆ្នាំង", "Prey Veng": "ព្រៃវែង",
    "Svay Rieng": "ស្វាយរៀង", "Pursat": "ពោធិ៍សាត់", "Koh Kong": "កោះកុង", "Kratie": "ក្រចេះ",
    "Mondulkiri": "មណ្ឌលគិរី", "Ratanakiri": "រតនគិរី", "Stung Treng": "ស្ទឹងត្រែង",
    "Preah Vihear": "ព្រះវិហារ", "Oddar Meanchey": "ឧត្ដរមានជ័យ", "Banteay Meanchey": "បន្ទាយមានជ័យ",
    "Pailin": "ប៉ៃលិន", "Tbong Khmum": "ត្បូងឃ្មុំ", "Cambodia": "កម្ពុជា", "Angkor Wat": "អង្គរវត្ត",
}
PLACE_PATTERN = re.compile(r"\b(" + "|".join(sorted(map(re.escape, PLACES), key=len, reverse=True)) + r")\b")

# A sentence ends at . ! or ? followed by a space and a capital letter or digit.
SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'])")
# Whisper often "hears" these in near-silence or noise; they are never shown.
SILENCE_PHRASES = {
    "you", "thank you", "thank you.", "thanks.", "bye.", "bye", "okay.", "so", "the end.",
    "thank you for watching.", "thanks for watching!", "please subscribe.",
}


REPLY_LOCK = threading.Lock()
# PyTorch on Apple GPUs (MPS) deadlocks when two Python threads use the GPU at once: one thread holds the GIL
# while waiting on the GPU's serial command queue, and the queue's current block needs the GIL to finish.
# The GPU runs one job at a time anyway, so speech and translation take turns on it (Nexora fix; VideoLab's
# original worker had no lock).
GPU_LOCK = threading.Lock()


def reply(message):
    line = "@@" + json.dumps(message, ensure_ascii=False) + "\n"
    with REPLY_LOCK:  # the speech and translation threads both reply
        sys.stdout.write(line)
        sys.stdout.flush()


def pick_device(requested):
    if requested != "auto":
        return requested
    return "mps" if torch.backends.mps.is_available() else "cpu"


def fix_known_mistakes(english, khmer):
    """NLLB-600M renders "Good morning" as "good Sunday" (ថ្ងៃអាទិត្យល្អ /
    ថ្ងៃអាទិត្យសុភមង្គល) — seen in every test. Fixed only when the English does
    not mention Sunday."""
    if re.search(r"\bgood morning\b", english, re.I) and not re.search(r"\bsunday\b", english, re.I):
        khmer = re.sub(r"ថ្ងៃ\s*អាទិត្យ\s*(ល្អ|សុភមង្គល)", "អរុណសួស្តី", khmer)
    return khmer


NLLB_CODES = {"en": "eng_Latn", "km": "khm_Khmr"}
# Khmer sentences end with ។ (or ? !), English ones with . ? ! before a capital/digit.
KHMER_SENTENCE_END = re.compile(r"(?<=[។?!៕])\s*")


class Translator:
    """NLLB-200 in both directions: English → Khmer and Khmer → English."""

    def __init__(self, model_dir, device, beams=4):
        from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

        self.beams = beams
        self.tokenizer = AutoTokenizer.from_pretrained(model_dir, local_files_only=True)
        # float32: NLLB in float16 on Apple MPS can overflow to NaN.
        self.model = AutoModelForSeq2SeqLM.from_pretrained(model_dir, local_files_only=True, dtype=torch.float32)
        self.device = device
        self.model.to(device).eval()

    def __call__(self, text, source="en"):
        return self.batch([(text, source)])[0]

    def batch(self, items):
        """Translates several lines at once: [(text, "en"|"km")] -> [translation].

        NLLB tends to drop one sentence when given two at once, so every
        sentence is translated on its own; all sentences of all waiting lines
        of one source language go through the model in a single batch.
        """
        results = [""] * len(items)
        for source in ("en", "km"):
            target = "en" if source == "km" else "km"
            splitter = KHMER_SENTENCE_END if source == "km" else SENTENCE_END
            sentences, owners = [], []
            for i, (text, src) in enumerate(items):
                if src != source or not text.strip():
                    continue
                for sentence in [p for p in splitter.split(text.strip()) if p.strip()] or [text]:
                    sentences.append(sentence)
                    owners.append(i)
            if not sentences:
                continue
            self.tokenizer.src_lang = NLLB_CODES[source]
            encoded = self.tokenizer(sentences, return_tensors="pt", padding=True, truncation=True, max_length=256).to(self.device)
            longest = int(encoded["input_ids"].shape[1])
            with torch.no_grad():
                out = self.model.generate(
                    **encoded,
                    forced_bos_token_id=self.tokenizer.convert_tokens_to_ids(NLLB_CODES[target]),
                    num_beams=self.beams,
                    max_new_tokens=min(400, 24 + longest * 3),
                    no_repeat_ngram_size=4,
                )
            parts = {}
            for sentence, owner, decoded in zip(sentences, owners, self.tokenizer.batch_decode(out, skip_special_tokens=True)):
                decoded = " ".join(decoded.split())
                if target == "km":
                    decoded = fix_known_mistakes(sentence, decoded)
                parts.setdefault(owner, []).append(decoded)
            for owner, pieces in parts.items():
                result = " ".join(pieces)
                results[owner] = PLACE_PATTERN.sub(lambda m: PLACES[m.group(1)], result) if target == "km" else result
        return results


def to_audio(pcm):
    return np.frombuffer(pcm, dtype="<i2").astype("float32") / 32768.0


def english_or_khmer(asr, audio):
    """English or Khmer for one sentence: (code, confidence 0.5–1).

    Whisper's language ID barely knows Khmer (it scored real Khmer 0.0 for
    Khmer and ~0.9 for Thai in testing), but it recognises English reliably
    (1.0 for English, 0.03–0.08 for Khmer). In an English/Khmer meeting,
    "not English" therefore means Khmer.
    """
    model, extractor, tokenizer = asr.model, asr.feature_extractor, asr.tokenizer
    ids = [i for i in (tokenizer.convert_tokens_to_ids(f"<|{c}|>") for c in LANGUAGE_CODES) if isinstance(i, int) and i >= 0]
    english = tokenizer.convert_tokens_to_ids("<|en|>")
    sot = tokenizer.convert_tokens_to_ids("<|startoftranscript|>")
    features = extractor(audio, sampling_rate=RATE, return_tensors="pt").input_features.to(model.device, model.dtype)
    with torch.no_grad():
        logits = model(input_features=features, decoder_input_ids=torch.tensor([[sot]], device=model.device)).logits[0, -1].float()
    p_english = float(torch.softmax(logits[ids], 0)[ids.index(english)].cpu())
    return ("en", p_english) if p_english >= 0.5 else ("km", 1 - p_english)


def token_budget(language, seconds):
    """Khmer needs ~40 Whisper tokens per second of speech (measured: 158 tokens
    for a 4 s sentence); English ~3–4. Whisper can write at most ~444."""
    if language == "km":
        return int(min(440, 48 + 48 * seconds))
    return int(min(220, 20 + 12 * seconds))


def transcribe(asr, audio, language):
    seconds = len(audio) / RATE
    if seconds < 0.3:
        return ""
    if language == "km":
        # A little silence after the last syllable keeps the Khmer model from dropping it.
        audio = np.concatenate([audio, np.zeros(int(RATE * 0.4), dtype=audio.dtype)])
    result = asr(
        {"raw": audio, "sampling_rate": RATE},
        generate_kwargs={
            "language": language,
            "task": "transcribe",
            "max_new_tokens": token_budget(language, seconds),
            # Not for Khmer: a word is 6-16 tokens, so the ban broke repeated words.
            **({} if language == "km" else {"no_repeat_ngram_size": 6}),
        },
    )
    text = collapse_repeats(normalize_text(result.get("text", ""))).strip()
    if not text or is_hallucination(text) or text.lower() in SILENCE_PHRASES:
        return ""
    if language == "km" and not re.search(r"[\u1780-\u17ff]", text):
        return ""  # the Khmer model wrote no Khmer at all: noise, not speech
    return text


def load(path, device):
    try:
        return load_whisper_pipeline(path, device, 0), device
    except Exception as exc:  # noqa: BLE001 - MPS can fail on some ops
        print(f"MPS load failed ({exc}); using CPU", file=sys.stderr)
        return load_whisper_pipeline(path, "cpu", 0), "cpu"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--whisper", required=True, help="Multilingual Whisper (English speech, language ID)")
    parser.add_argument("--khmer-whisper", default="", help="Khmer fine-tuned Whisper (Khmer speech)")
    parser.add_argument("--nllb", default="")
    parser.add_argument("--language", default="en", choices=["en", "km", "auto"],
                        help="Spoken language: en, km, or auto (English or Khmer, decided per sentence)")
    parser.add_argument("--device", default="auto", choices=["auto", "mps", "cpu"])
    parser.add_argument("--translate-device", default="same", choices=["same", "mps", "cpu"],
                        help="Where NLLB runs; cpu lets translation run truly in parallel with speech on the GPU")
    parser.add_argument("--beams", type=int, default=4, help="NLLB beam search width (measured: 4 = 0.9 s/line on MPS; fewer beams mistranslate)")
    args = parser.parse_args()
    if args.language != "en" and not args.khmer_whisper:
        parser.error("--khmer-whisper is required for Khmer speech")

    device = pick_device(args.device)
    started = time.time()
    silence = np.zeros(RATE, dtype="float32")
    # The multilingual model writes English and tells English from Khmer.
    english = None
    if args.language in ("en", "auto"):
        english, device = load(args.whisper, device)
        transcribe(english, silence, "en")  # warm-up
    khmer = None
    if args.language in ("km", "auto"):
        khmer, device = load(args.khmer_whisper, device)
        transcribe(khmer, silence, "km")  # warm-up
    translate_device = device if args.translate_device == "same" else args.translate_device
    gpu_turn = (lambda: GPU_LOCK) if "mps" in (device, translate_device) else contextlib.nullcontext
    translator = Translator(args.nllb, translate_device, max(1, min(4, args.beams))) if args.nllb else None
    if translator:
        translator("Hello.", "en")  # warm-up
    reply({"op": "ready", "device": device, "loadSeconds": round(time.time() - started, 2), "translate": bool(translator),
           "language": args.language})

    def speech(request):
        t0 = time.time()
        audio = to_audio(base64.b64decode(request.get("pcm", "")))
        detected, confidence = (None, 0.0)
        if english is not None and len(audio) >= RATE * 0.5:
            detected, confidence = english_or_khmer(english, audio)
        if args.language == "auto":
            # An unsure guess follows the language of the previous sentence.
            hint = request.get("previous") if request.get("previous") in ("en", "km") else None
            spoken = hint if confidence < 0.7 and hint else (detected or hint or "en")
        else:
            spoken = args.language
        text = transcribe(khmer if spoken == "km" else english, audio, spoken)
        reply({"op": "asr", "id": request.get("id"), "final": bool(request.get("final")), "text": text,
               "language": spoken, "detected": detected, "confidence": round(confidence, 3),
               "seconds": round(time.time() - t0, 3)})

    def translations(requests):
        t0 = time.time()
        if not translator:
            raise RuntimeError("translation is not enabled")
        items = [(str(r.get("text", ""))[:2000], "km" if r.get("source") == "km" else "en") for r in requests]
        with gpu_turn():
            results = translator.batch(items)
        for request, (_, source), result in zip(requests, items, results):
            reply({"op": "translate", "id": request.get("id"), "translation": result,
                   "khmer": result if source == "en" else "", "batch": len(requests),
                   "seconds": round(time.time() - t0, 3)})

    # Speech and translation run in their own threads, so a long translation
    # never holds up the next sentence's text (and the other way round).
    speech_jobs, translate_jobs = queue.Queue(), queue.Queue()

    def speech_worker():
        while (request := speech_jobs.get()) is not None:
            try:
                with gpu_turn():
                    speech(request)
            except Exception as exc:  # noqa: BLE001 - reported to the caller, worker keeps running
                reply({"op": "asr", "id": request.get("id"), "error": str(exc)[:400]})

    def translate_worker():
        while (request := translate_jobs.get()) is not None:
            batch, stop = [request], False
            # Lines that piled up meanwhile are translated together.
            while len(batch) < 8:
                try:
                    extra = translate_jobs.get_nowait()
                except queue.Empty:
                    break
                if extra is None:
                    stop = True
                    break
                batch.append(extra)
            try:
                translations(batch)
            except Exception as exc:  # noqa: BLE001
                for r in batch:
                    reply({"op": "translate", "id": r.get("id"), "error": str(exc)[:400]})
            if stop:
                break

    workers = [threading.Thread(target=speech_worker, daemon=True), threading.Thread(target=translate_worker, daemon=True)]
    for worker in workers:
        worker.start()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            continue
        op = request.get("op")
        if op == "quit":
            break
        if op == "asr":
            speech_jobs.put(request)
        elif op == "translate":
            translate_jobs.put(request)
    speech_jobs.put(None)
    translate_jobs.put(None)
    for worker in workers:
        worker.join(timeout=30)


if __name__ == "__main__":
    main()
