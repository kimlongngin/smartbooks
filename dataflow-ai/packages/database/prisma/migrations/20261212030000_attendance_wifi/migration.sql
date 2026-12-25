-- Attendance only from the office WiFi (manual button and QR scan).
ALTER TABLE "app"."companies" ADD COLUMN IF NOT EXISTS "attendance_wifi_only" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "app"."companies" ADD COLUMN IF NOT EXISTS "attendance_networks" JSONB NOT NULL DEFAULT '[]';
