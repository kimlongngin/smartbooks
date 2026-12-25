#!/usr/bin/env python3
"""
Persistent stdin/stdout JSON-lines translation worker (English <-> Khmer) for the AI Sales Agent.
Uses the same NLLB-200 Translator as live meetings (live_meeting.py), so fixes made there apply here too.
Reads:  {"id": "...", "texts": ["...", "..."], "source": "en"|"km"}
Writes: {"ready": true} once loaded, then {"id": "...", "ok": true, "texts": ["...", "..."]}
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


def say(msg):
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--nllb", required=True)
    ap.add_argument("--device", default="auto")
    ap.add_argument("--beams", type=int, default=4)
    args = ap.parse_args()

    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import torch
    from live_meeting import Translator

    device = args.device if args.device != "auto" else ("mps" if torch.backends.mps.is_available() else "cpu")
    tr = Translator(args.nllb, device, max(1, min(4, args.beams)))
    say({"ready": True, "device": device})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            source = "km" if req.get("source") == "km" else "en"
            texts = [str(t) for t in (req.get("texts") or [])][:40]
            out = tr.batch([(t, source) for t in texts]) if texts else []
            say({"id": req_id, "ok": True, "texts": out})
        except Exception as e:
            traceback.print_exc(file=sys.stderr)
            say({"id": req_id, "ok": False, "error": str(e)[:300]})


if __name__ == "__main__":
    main()
