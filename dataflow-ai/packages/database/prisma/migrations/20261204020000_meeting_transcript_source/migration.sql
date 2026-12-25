-- Meetings: where a transcript came from (live recording, uploaded audio/video, or an imported subtitle file).
ALTER TABLE "app"."meeting_transcripts" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'LIVE';
ALTER TABLE "app"."meeting_transcripts" ADD COLUMN IF NOT EXISTS "source_file_name" TEXT;
