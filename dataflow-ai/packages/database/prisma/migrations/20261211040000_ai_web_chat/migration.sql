-- AI Sales Agent public web chat link: chat without an app or account; orders are pay-first with a stock hold.

-- Pay-first orders hold their stock (Product.reserved_qty) until paid, cancelled or the hold ends.
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "stock_held" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "stock_hold_until" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "sales_orders_stock_hold_until_idx" ON "app"."sales_orders"("stock_hold_until") WHERE "stock_held" = true;

ALTER TABLE "app"."ai_sales_agent_settings" ADD COLUMN IF NOT EXISTS "web_chat_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "app"."ai_sales_agent_settings" ADD COLUMN IF NOT EXISTS "web_chat_slug" TEXT;
ALTER TABLE "app"."ai_sales_agent_settings" ADD COLUMN IF NOT EXISTS "web_chat_hold_minutes" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "app"."ai_sales_agent_settings" ADD COLUMN IF NOT EXISTS "web_chat_max_order_total" DOUBLE PRECISION NOT NULL DEFAULT 200;
ALTER TABLE "app"."ai_sales_agent_settings" ADD COLUMN IF NOT EXISTS "web_chat_max_discount_pct" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "app"."ai_sales_agent_settings" ADD COLUMN IF NOT EXISTS "web_chat_max_unpaid" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "app"."ai_sales_agent_settings" ADD COLUMN IF NOT EXISTS "web_chat_message_limit" INTEGER NOT NULL DEFAULT 40;
CREATE UNIQUE INDEX IF NOT EXISTS "ai_sales_agent_settings_web_chat_slug_key" ON "app"."ai_sales_agent_settings"("web_chat_slug");

CREATE TABLE IF NOT EXISTS "app"."web_chat_sessions" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "key_hash" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "conversation_id" UUID,
  "customer_name" TEXT NOT NULL,
  "customer_phone" TEXT,
  "product_id" UUID,
  "source_code" TEXT,
  "ip_hash" TEXT NOT NULL,
  "message_count" INTEGER NOT NULL DEFAULT 0,
  "offer" JSONB,
  "order_id" UUID,
  "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "web_chat_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "web_chat_sessions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "web_chat_sessions_key_hash_key" ON "app"."web_chat_sessions"("key_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "web_chat_sessions_thread_key_key" ON "app"."web_chat_sessions"("thread_key");
CREATE INDEX IF NOT EXISTS "web_chat_sessions_company_id_created_at_idx" ON "app"."web_chat_sessions"("company_id", "created_at");
CREATE INDEX IF NOT EXISTS "web_chat_sessions_company_id_ip_hash_created_at_idx" ON "app"."web_chat_sessions"("company_id", "ip_hash", "created_at");
