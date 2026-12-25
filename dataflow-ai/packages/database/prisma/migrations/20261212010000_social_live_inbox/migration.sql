-- Live social inbox: customers' Telegram and Facebook messages and comments come in, and replies (staff or AI)
-- go back out to the platform. Per-channel AI rules let the owner turn the AI on/off and pick Suggest/Auto per channel.

ALTER TABLE "app"."social_accounts" ADD COLUMN IF NOT EXISTS "inbox_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "app"."social_accounts" ADD COLUMN IF NOT EXISTS "inbox_cursor" TEXT;
ALTER TABLE "app"."social_accounts" ADD COLUMN IF NOT EXISTS "inbox_checked_at" TIMESTAMP(3);
ALTER TABLE "app"."social_accounts" ADD COLUMN IF NOT EXISTS "inbox_error" TEXT;

ALTER TABLE "app"."social_messages" ADD COLUMN IF NOT EXISTS "external_id" TEXT;
ALTER TABLE "app"."social_messages" ADD COLUMN IF NOT EXISTS "social_account_id" UUID;
ALTER TABLE "app"."social_messages" ADD COLUMN IF NOT EXISTS "delivery_status" TEXT;
ALTER TABLE "app"."social_messages" ADD COLUMN IF NOT EXISTS "delivery_error" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "social_messages_company_id_channel_external_id_key"
  ON "app"."social_messages" ("company_id", "channel", "external_id");

ALTER TABLE "app"."social_comments" ADD COLUMN IF NOT EXISTS "external_id" TEXT;
ALTER TABLE "app"."social_comments" ADD COLUMN IF NOT EXISTS "social_account_id" UUID;
ALTER TABLE "app"."social_comments" ADD COLUMN IF NOT EXISTS "delivery_status" TEXT;
ALTER TABLE "app"."social_comments" ADD COLUMN IF NOT EXISTS "delivery_error" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "social_comments_company_id_platform_external_id_key"
  ON "app"."social_comments" ("company_id", "platform", "external_id");

ALTER TABLE "app"."ai_sales_agent_settings" ADD COLUMN IF NOT EXISTS "channel_rules" JSONB NOT NULL DEFAULT '{}';
