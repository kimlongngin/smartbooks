#!/usr/bin/env python3
"""Stand-in for scripts/meeting/live_meeting.py in tests: same stdin/stdout protocol, no models.

Every finished sentence is "Good morning everyone" (English); translation returns fixed Khmer, or English for Khmer
input. Lets the HTTP tests drive a whole live session (start → audio → lines → translation → stop) in seconds.
"""
import base64
import json
import sys


def reply(message):
    sys.stdout.write("@@" + json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


args = sys.argv[1:]
language = args[args.index("--language") + 1] if "--language" in args else "en"
translate = "--nllb" in args
print("loading fake models")  # library noise on stdout must be ignored
reply({"op": "ready", "device": "cpu", "loadSeconds": 0.01, "translate": translate, "language": language})

for raw in sys.stdin:
    try:
        request = json.loads(raw)
    except ValueError:
        continue
    op = request.get("op")
    if op == "quit":
        break
    if op == "asr":
        samples = len(base64.b64decode(request.get("pcm", ""))) // 2
        text = ("Good morning everyone" if request.get("final") else "Good morning") if samples else ""
        reply({"op": "asr", "id": request["id"], "final": bool(request.get("final")), "text": text, "language": "en",
               "detected": "en", "confidence": 0.99, "seconds": 0.01})
    elif op == "translate":
        source = request.get("source")
        translation = "អរុណសួស្តី អ្នកទាំងអស់គ្នា" if source == "en" else "Hello everyone"
        reply({"op": "translate", "id": request["id"], "translation": translation, "batch": 1, "seconds": 0.01})
