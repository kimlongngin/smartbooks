"""Whisper helpers for the live meeting worker (ported from VideoLab's khmer_lyrics_asr.py).

Only what live_meeting.py needs: text clean-up, the local Whisper pipeline loader and
the hallucination / loop filters. No audio files are read or written here.
"""
import json
import re
import unicodedata
from pathlib import Path

import torch
from transformers import (
    AutoModelForSpeechSeq2Seq,
    PreTrainedTokenizerFast,
    WhisperFeatureExtractor,
    WhisperTokenizerFast,
    pipeline,
)


def normalize_text(text: str) -> str:
    # Whisper can end a segment mid-character; drop the resulting U+FFFD replacement marks
    # and convert SentencePiece space markers to ordinary spaces.
    cleaned = unicodedata.normalize(
        "NFC", (text or "").replace("�", "").replace("▁", " ")
    )
    # A Khmer coeng (subscript sign) must be followed by a consonant; a stray one is
    # a broken character, not a letter.
    cleaned = re.sub(r"្(?![ក-អ])", "", cleaned)
    # The same vowel sign twice in a row (ាា) is never valid Khmer.
    cleaned = re.sub(r"([ា-ៅ])\1+", r"\1", cleaned)
    return " ".join(cleaned.split()).strip()


def load_whisper_pipeline(model_id: str, device: str, chunk_length: int):
    model_path = Path(model_id)
    if not model_path.is_dir():
        raise FileNotFoundError(f"Whisper model folder not found: {model_id}")
    dtype = torch.float16 if device == "mps" else torch.float32
    model = AutoModelForSpeechSeq2Seq.from_pretrained(
        str(model_path),
        local_files_only=True,
        dtype=dtype,
        low_cpu_mem_usage=True,
    )
    if isinstance(model.generation_config.eos_token_id, list):
        model.generation_config.eos_token_id = int(model.generation_config.eos_token_id[0])
    if isinstance(model.config.eos_token_id, list):
        model.config.eos_token_id = int(model.config.eos_token_id[0])
    processor_cfg = model_path / "processor_config.json"
    fe_kwargs = {
        "feature_size": 128,
        "sampling_rate": 16000,
        "chunk_length": 30,
        "hop_length": 160,
        "n_fft": 400,
        "nb_max_frames": 3000,
    }
    if processor_cfg.exists():
        raw = json.loads(processor_cfg.read_text(encoding="utf-8"))
        if isinstance(raw.get("feature_extractor"), dict):
            fe_kwargs.update(
                {k: v for k, v in raw["feature_extractor"].items() if k != "feature_extractor_type"}
            )
    feature_extractor = WhisperFeatureExtractor(**fe_kwargs)
    tok_file = model_path / "tokenizer.json"
    try:
        tokenizer = WhisperTokenizerFast(tokenizer_file=str(tok_file))
    except Exception:
        tokenizer = PreTrainedTokenizerFast(tokenizer_file=str(tok_file))
    return pipeline(
        "automatic-speech-recognition",
        model=model,
        tokenizer=tokenizer,
        feature_extractor=feature_extractor,
        device=device,
        **({"chunk_length_s": chunk_length} if chunk_length else {}),
    )


LANGUAGE_CODES = ["km", "zh", "en", "th", "vi", "lo", "ja", "ko", "yue", "ms", "id", "tl", "hi", "fr", "es"]

HALLUCINATIONS = {
    "感谢您的观看", "感谢观看", "谢谢观看", "谢谢大家观看", "谢谢收看", "请不吝点赞订阅转发打赏支持明镜与点点栏目",
    "字幕由amara.org社区提供", "小编字幕由amara.org社区提供", "中文字幕志愿者李宗盛",
    "thank you for watching", "thanks for watching", "please subscribe",
}

# Caption credits that never belong to real dialogue, matched anywhere in a segment.
HALLUCINATION_MARKERS = (
    "mingpao", "amara.org", "明镜与点点", "字幕志愿者", "优优独播剧场", "yoyotelevision",
    "点赞订阅", "订阅我的频道", "字幕组", "subtitlesby",
)


def is_hallucination(text: str) -> bool:
    key = "".join(c for c in unicodedata.normalize("NFKC", text).lower() if c.isalnum() or c == ".")
    if any(marker in key for marker in HALLUCINATION_MARKERS):
        return True
    return key in {"".join(c for c in h if c.isalnum() or c == ".") for h in HALLUCINATIONS}


def collapse_repeats(text: str) -> str:
    """Drops Whisper's runaway loops (e.g. the same syllable 20 times)."""
    words = text.split()
    out = []
    for word in words:
        if len(out) >= 3 and out[-1] == word and out[-2] == word and out[-3] == word:
            continue
        out.append(word)
    text = " ".join(out)
    # Loops without spaces: a unit of up to 15 characters repeated more than 4 times in a row.
    return re.sub(r"(.{1,15}?)\1{4,}", r"\1\1", text)
