-- Short courses: optional "accept registrations first" per class, and a note on the registration status
ALTER TABLE "app"."course_classes" ADD COLUMN IF NOT EXISTS "require_approval" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "app"."course_enrollments" ADD COLUMN IF NOT EXISTS "status_note" TEXT;
