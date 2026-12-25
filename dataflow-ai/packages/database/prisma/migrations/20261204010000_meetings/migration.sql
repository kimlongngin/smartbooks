-- Meetings: folders → meetings → transcripts (live speech-to-text). Additive only; audio is never stored.

CREATE TABLE IF NOT EXISTS "app"."meeting_folders" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "parent_id" UUID,
  "name" TEXT NOT NULL,
  "created_by_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "meeting_folders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "meeting_folders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "meeting_folders_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "app"."meeting_folders"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "meeting_folders_company_id_parent_id_idx" ON "app"."meeting_folders"("company_id", "parent_id");
-- Two folders in the same place may not share a name (case-insensitive); top-level folders have no parent.
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_folders_unique_name" ON "app"."meeting_folders"
  ("company_id", COALESCE("parent_id", '00000000-0000-0000-0000-000000000000'::uuid), lower("name"));

CREATE TABLE IF NOT EXISTS "app"."meetings" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "folder_id" UUID,
  "title" TEXT NOT NULL,
  "started_at" VARCHAR(16) NOT NULL,
  "location" TEXT NOT NULL DEFAULT '',
  "participants" JSONB NOT NULL DEFAULT '[]',
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "meetings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "meetings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "meetings_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "app"."meeting_folders"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "meetings_company_id_folder_id_idx" ON "app"."meetings"("company_id", "folder_id");
CREATE INDEX IF NOT EXISTS "meetings_company_id_started_at_idx" ON "app"."meetings"("company_id", "started_at");

CREATE TABLE IF NOT EXISTS "app"."meeting_transcripts" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "meeting_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "started_at" VARCHAR(16) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ENDED',
  "language" TEXT NOT NULL DEFAULT 'en',
  "translate" BOOLEAN NOT NULL DEFAULT false,
  "duration_seconds" INTEGER NOT NULL DEFAULT 0,
  "lines" JSONB NOT NULL DEFAULT '[]',
  "line_count" INTEGER NOT NULL DEFAULT 0,
  "live_session_id" UUID,
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "meeting_transcripts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "meeting_transcripts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "meeting_transcripts_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "app"."meetings"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "meeting_transcripts_company_id_meeting_id_idx" ON "app"."meeting_transcripts"("company_id", "meeting_id");
CREATE INDEX IF NOT EXISTS "meeting_transcripts_company_id_status_idx" ON "app"."meeting_transcripts"("company_id", "status");
