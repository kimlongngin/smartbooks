-- Public time-limited share links for full-screen dashboard viewing
CREATE TABLE IF NOT EXISTS "app"."dashboard_public_links" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "dashboard_id" UUID NOT NULL,
  "created_by_id" UUID NOT NULL,
  "token" TEXT NOT NULL,
  "label" TEXT,
  "expires_at" TIMESTAMPTZ(6),
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "allow_filters" BOOLEAN NOT NULL DEFAULT true,
  "view_count" INTEGER NOT NULL DEFAULT 0,
  "last_viewed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "dashboard_public_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dashboard_public_links_token_key" UNIQUE ("token"),
  CONSTRAINT "dashboard_public_links_dashboard_id_fkey"
    FOREIGN KEY ("dashboard_id") REFERENCES "app"."dashboards"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "dashboard_public_links_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "dashboard_public_links_dashboard_id_is_active_idx"
  ON "app"."dashboard_public_links" ("dashboard_id", "is_active");

CREATE INDEX IF NOT EXISTS "dashboard_public_links_token_idx"
  ON "app"."dashboard_public_links" ("token");
