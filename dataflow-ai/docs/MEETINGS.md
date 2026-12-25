# Meetings & Live Transcripts

Status: 2026-12-04. Ported from VideoLab's Live Meeting (core scope). Subscription module `meetings`.

Sidebar group **Meetings**, near the top just below Overview:

| Menu item | Address | Opens |
|---|---|---|
| All Meetings | `/app/meetings` | folders, meetings and transcripts |
| Live Transcription | `/app/meetings/live` | the record form (or the running meeting) |
| Upload SRT / Audio | `/app/meetings/upload` | the upload form |

## What it does

- **Folders** (nest up to 8 levels, unique names per level) hold **meetings**: name, date and time, location, participants.
- A meeting holds any number of **transcripts**, one per recording ("Part 1", "Morning session", …).
- **Live transcription** while people talk: English → Khmer, Khmer → English, or both (language decided per sentence),
  each finished sentence translated to the other language about a second later. Sources: microphone, a meeting tab's
  sound (Zoom/Meet/Teams in Chrome), or both.
- **Speakers**: buttons or keys 1–9 pick a participant, 0 = unknown; "+ New speaker" adds one. A line gets the speaker
  chosen at the middle of the sentence.
- **Corrections**: speaker, text or translation of any line (marked ✎). Correcting the text during the meeting
  re-translates it.
- **Upload a recording** (MP3, M4A, WAV, OGG, FLAC, MP4, MOV, MKV, WebM, … up to 500 MB). The server decodes it
  with ffmpeg and runs it through the same pipeline as a live meeting, usually faster than it plays. Lines and
  progress appear while it runs, and the uploader can stop it. The file is deleted once decoded.
- **Import subtitles** (`.srt` / `.vtt`, up to 5 MB) as a finished transcript:
  - a two-language cue keeps its translation (split by script: Khmer or not);
  - `Name: text` and VTT `<v Name>` keep the speaker, who is added to the participants;
  - formatting tags are removed.
- Either upload can create a new meeting or add a transcript to an existing one. Each transcript records its source
  (live, recording or subtitles) and the file name.
- **Downloads**: TXT per transcript or for the whole meeting (readable Khmer), bilingual SRT per transcript.
- Auto-stop after 2 minutes without sound or 4 hours. **Audio is never stored**: it is held in memory only while a
  sentence is recognised.

## How it runs

```
browser ──16 kHz PCM (POST /meetings/live-sessions/:id/audio, 250 ms chunks)──▶ API (LiveSession, in memory)
   ▲                                                                            │ segments speech, queues work
   └──── SSE /meetings/live-sessions/:id/events (lines, partial, speaker) ◀─────┤
                                                                                ▼ stdin/stdout JSON lines
                                              scripts/meeting/live_meeting.py (Whisper, Khmer Whisper, NLLB-200)
```

- `apps/web/public/pcm-recorder-worklet.js` resamples to 16 kHz mono int16.
- `apps/api/src/lib/meetings/speechSegmenter.ts` cuts sentences: a 0.6 s pause, a 0.3 s breath once the line is 5 s
  long, or the quietest point at 10 s.
- `apps/api/src/lib/meetings/liveMeetingEngine.ts` has two lanes: speech one at a time, and translations batched up
  to 8. It saves the transcript to PostgreSQL about every 1.5 s.
- Machine translations that look wrong are not shown ("No reliable translation"). That covers web boilerplate,
  Cambodian names the speaker never said, repetition loops, and untranslated Khmer.
- Uploads:
  - `POST /meetings/import/audio`: multipart with `file`, plus `meta` JSON holding `meetingId` or `meeting` and
    `folderId`, and optionally `title`, `startedAt`, `language` and `translate`.
  - It runs `ffmpeg … -ar 16000 -ac 1 -f s16le pipe:1` into a `LiveSession` with `source: 'file'`. Reading pauses
    while more than 2 sentences wait for the models. Idle and maximum-length limits do not apply to uploads.
  - `POST /meetings/import/subtitles` parses the file with `parseSubtitles` in `meetingText.ts` and saves the
    transcript at once.
- Storage is in schema `app`: `meeting_folders`, `meetings`, and `meeting_transcripts`, which holds the lines as
  JSONB. Every row is scoped to a company.
  - Migrations: `20261204010000_meetings`, and `20261204020000_meeting_transcript_source`, which adds `source`
    (`LIVE`, `AUDIO_UPLOAD` or `SUBTITLE_IMPORT`) and `source_file_name`.

## Setup on a server

1. **Models**: put them in `model_AI/` at the repo root (git-ignored), or point to another folder with
   `MEETING_MODELS_DIR`.
   - `Whisper-large-v3-turbo`: English speech, and telling English from Khmer. Always required.
   - `Khmer_Whisper_Final`: Khmer speech. Required for Khmer → English and Both.
   - `NLLB-200-distilled-600M`: translation. Optional; without it, transcripts have no translation.
2. **Python**: create `.local/meeting-venv` (git-ignored) from `scripts/meeting/requirements.txt`, or set
   `MEETING_PYTHON` to a Python that has those packages.
3. **Optional env**:
   - `MEETING_DEVICE`: `auto`, `mps` or `cpu`.
   - `MEETING_MAX_LIVE_SESSIONS`: default 1. Each session loads its own copy of the models (about 6 GB).
   - `MEETING_FFMPEG`: the ffmpeg binary (default `ffmpeg` on PATH; e.g. `/opt/homebrew/bin/ffmpeg`). Needed only
     for recording uploads; without it the upload form says so, and subtitle import still works.
   - `MEETING_MAX_UPLOAD_MB`: the recording size limit (default 500). Files wait in `storage/uploads/meeting-tmp/`
     only while they are decoded.

The Record page says which piece is missing. `GET /api/v1/meetings/status` reports it too.

## Permissions (existing Nexora RBAC)

| Action | Needs |
|---|---|
| See folders, meetings, transcripts; download TXT/SRT | `meetings` ≥ READ |
| Create/rename/move folders and meetings, record, upload recordings or subtitles, correct lines, rename transcripts | `meetings` ≥ WRITE |
| Delete a meeting or transcript | its creator, or `meetings` = APPROVE (Owner/Admin by default) |
| Delete a folder | empty folders only; its creator or APPROVE |
| Live session (audio, speaker, stop, events) | only the person recording (or uploading) |

- Everyone in the company with READ can see all of the company's meetings.
- An expired subscription keeps meetings readable and exportable but blocks recording and edits.
- Audited actions: start, stop, create, update, delete, line edit, download, and both kinds of import.

## Known limits

- **One live meeting or recording upload per server at a time** (`MEETING_MAX_LIVE_SESSIONS=1`). Other people get
  "busy" until it ends. More sessions need more GPU memory, or a separate speech service.
- **Sessions live in the API process.** Run a single API instance, or use sticky sessions, while this module is on.
  A restart ends running sessions; lines written so far are kept.
- **The Docker images have no models or Python.** The dockerised API reports "not installed". Run the API on the
  host that has the models (as `npm run dev:api` does), or add a GPU speech container.
- **Apple GPU threading**: the worker lets speech and translation take turns on the GPU. Without that, PyTorch MPS
  deadlocks, which happened in testing and is also present in VideoLab's original worker. If the worker still
  stops answering for 60 s, the session ends with an error and keeps the lines.
- **NLLB-200 is licensed CC-BY-NC-4.0 (non-commercial).** Check the licence before selling translation to customers.
- **Not ported (VideoLab extras):**
  - moving a transcript to another meeting;
  - moving between projects;
  - saving the SRT to a video library;
  - a page for live viewers other than the recorder (others see the saved transcript refresh every 3 s).

## Tests

- `tests/integration/meetings-http.test.ts` covers:
  - folders: nesting, unique names and no cycles;
  - meetings: company isolation, READ/WRITE/APPROVE and sanitising;
  - a whole live session through `tests/fixtures/fake_meeting_worker.py`: busy slot, owner-only audio, speaker,
    translation, live correction and stop;
  - line edits, TXT/SRT, delete rules, and expired subscriptions;
  - subtitle import (SRT with BOM/CRLF, VTT voices, bilingual cues, bad files, permissions, company isolation);
  - recording upload: a generated WAV through ffmpeg and the stand-in worker, the shared slot, temp-file cleanup and
    stopping a long upload. This test is skipped when ffmpeg is missing.
- `parseSubtitles` has unit tests in the same file.
- A real-model browser run (Chromium with a `say`-generated speech file as the microphone) gave 6 correct lines, all
  translated, then a bilingual SRT download.
- A real-model upload run in the browser:
  - a 10 s WAV gave 3 translated lines in about 22 s, including model loading;
  - a 6-cue bilingual SRT imported into the same meeting with the speaker kept.
