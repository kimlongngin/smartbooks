-- Sales Teams, Unified Sales Inbox (assignment & status per customer thread) and public order payment links

ALTER TABLE "app"."company_payment_methods"
  ADD COLUMN IF NOT EXISTS "bakong_account_id" TEXT;

ALTER TABLE "app"."sales_orders"
  ADD COLUMN IF NOT EXISTS "payment_link_token" TEXT,
  ADD COLUMN IF NOT EXISTS "payment_claimed_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "payment_claim_note" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "sales_orders_payment_link_token_key"
  ON "app"."sales_orders"("payment_link_token");

CREATE TABLE IF NOT EXISTS "app"."sales_teams" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "routing_mode" TEXT NOT NULL DEFAULT 'ROUND_ROBIN',
  "channels" JSONB NOT NULL DEFAULT '[]',
  "rr_cursor" INTEGER NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_teams_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_teams_company_id_fkey"
    FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "sales_teams_company_id_name_key"
  ON "app"."sales_teams"("company_id", "name");
CREATE INDEX IF NOT EXISTS "sales_teams_company_id_is_active_sort_order_idx"
  ON "app"."sales_teams"("company_id", "is_active", "sort_order");

CREATE TABLE IF NOT EXISTS "app"."sales_team_members" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "team_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "user_name" TEXT NOT NULL,
  "role" TEXT NOT NULL DEFAULT 'SELLER',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_team_members_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_team_members_team_id_fkey"
    FOREIGN KEY ("team_id") REFERENCES "app"."sales_teams"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "sales_team_members_team_id_user_id_key"
  ON "app"."sales_team_members"("team_id", "user_id");
CREATE INDEX IF NOT EXISTS "sales_team_members_company_id_user_id_idx"
  ON "app"."sales_team_members"("company_id", "user_id");

CREATE TABLE IF NOT EXISTS "app"."sales_conversations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "channel" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "customer_name" TEXT NOT NULL,
  "customer_handle" TEXT,
  "customer_phone" TEXT,
  "customer_key" TEXT NOT NULL,
  "product_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'NEW',
  "team_id" UUID,
  "assigned_user_id" UUID,
  "assigned_user_name" TEXT,
  "assigned_at" TIMESTAMPTZ(6),
  "assignment_reason" TEXT,
  "first_inbound_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "first_response_at" TIMESTAMPTZ(6),
  "last_message_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_preview" TEXT NOT NULL DEFAULT '',
  "last_direction" TEXT NOT NULL DEFAULT 'INBOUND',
  "linked_order_id" UUID,
  "lost_reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_conversations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_conversations_company_id_fkey"
    FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sales_conversations_team_id_fkey"
    FOREIGN KEY ("team_id") REFERENCES "app"."sales_teams"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "sales_conversations_company_id_channel_thread_key_key"
  ON "app"."sales_conversations"("company_id", "channel", "thread_key");
CREATE INDEX IF NOT EXISTS "sales_conversations_company_id_status_last_message_at_idx"
  ON "app"."sales_conversations"("company_id", "status", "last_message_at");
CREATE INDEX IF NOT EXISTS "sales_conversations_company_id_assigned_user_id_status_idx"
  ON "app"."sales_conversations"("company_id", "assigned_user_id", "status");
CREATE INDEX IF NOT EXISTS "sales_conversations_company_id_customer_key_idx"
  ON "app"."sales_conversations"("company_id", "customer_key");
