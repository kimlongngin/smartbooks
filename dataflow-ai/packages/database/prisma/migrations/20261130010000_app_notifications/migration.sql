CREATE TABLE IF NOT EXISTS "app_notifications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID,
  "user_id" UUID,
  "category" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "title_km" TEXT,
  "body" TEXT,
  "body_km" TEXT,
  "link" TEXT,
  "entity_type" TEXT,
  "entity_id" TEXT,
  "is_read" BOOLEAN NOT NULL DEFAULT false,
  "read_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "app_notifications_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "app_notifications_company_id_created_at_idx" ON "app_notifications"("company_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "app_notifications_company_id_is_read_idx" ON "app_notifications"("company_id", "is_read");
CREATE INDEX IF NOT EXISTS "app_notifications_user_id_is_read_idx" ON "app_notifications"("user_id", "is_read");
