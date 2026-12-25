-- AI Sales Agent: settings, answer log, customer memory, test chats; hand-off flag on Sales Inbox conversations.
ALTER TABLE "app"."sales_conversations" ADD COLUMN IF NOT EXISTS "ai_paused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "app"."sales_conversations" ADD COLUMN IF NOT EXISTS "ai_handoff_reason" TEXT;

CREATE TABLE IF NOT EXISTS "app"."ai_sales_agent_settings" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "mode" TEXT NOT NULL DEFAULT 'SUGGEST',
  "agent_name" TEXT NOT NULL DEFAULT 'Nexora AI',
  "tone" TEXT NOT NULL DEFAULT 'FRIENDLY',
  "business_info" TEXT NOT NULL DEFAULT '',
  "max_discount_pct" DOUBLE PRECISION NOT NULL DEFAULT 5,
  "allow_orders" BOOLEAN NOT NULL DEFAULT true,
  "allow_pay_links" BOOLEAN NOT NULL DEFAULT true,
  "handoff_keywords" JSONB NOT NULL DEFAULT '[]',
  "model" TEXT,
  "updated_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_sales_agent_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_sales_agent_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_sales_agent_settings_company_id_key" ON "app"."ai_sales_agent_settings"("company_id");

CREATE TABLE IF NOT EXISTS "app"."ai_sales_turns" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "conversation_id" UUID,
  "test_chat_id" UUID,
  "trigger" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "customer_text" TEXT NOT NULL DEFAULT '',
  "reply_text" TEXT NOT NULL DEFAULT '',
  "sent_text" TEXT,
  "actions" JSONB NOT NULL DEFAULT '[]',
  "tool_log" JSONB NOT NULL DEFAULT '[]',
  "handoff_reason" TEXT,
  "order_id" UUID,
  "model" TEXT NOT NULL DEFAULT '',
  "latency_ms" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  "decided_by_id" UUID,
  "decided_by_name" TEXT,
  "decided_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_sales_turns_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_sales_turns_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ai_sales_turns_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "app"."sales_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ai_sales_turns_company_id_created_at_idx" ON "app"."ai_sales_turns"("company_id", "created_at");
CREATE INDEX IF NOT EXISTS "ai_sales_turns_company_id_conversation_id_created_at_idx" ON "app"."ai_sales_turns"("company_id", "conversation_id", "created_at");
CREATE INDEX IF NOT EXISTS "ai_sales_turns_company_id_status_idx" ON "app"."ai_sales_turns"("company_id", "status");

CREATE TABLE IF NOT EXISTS "app"."ai_customer_memories" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "customer_key" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'NOTE',
  "fact" TEXT NOT NULL,
  "turn_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_customer_memories_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_customer_memories_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ai_customer_memories_company_id_customer_key_created_at_idx" ON "app"."ai_customer_memories"("company_id", "customer_key", "created_at");

CREATE TABLE IF NOT EXISTS "app"."ai_test_chats" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "customer_name" TEXT NOT NULL DEFAULT 'Test customer',
  "messages" JSONB NOT NULL DEFAULT '[]',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_test_chats_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_test_chats_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ai_test_chats_company_id_user_id_updated_at_idx" ON "app"."ai_test_chats"("company_id", "user_id", "updated_at");
