-- AlterTable: ai_sales_agent_settings
ALTER TABLE "ai_sales_agent_settings"
  ADD COLUMN IF NOT EXISTS "default_language" TEXT NOT NULL DEFAULT 'km',
  ADD COLUMN IF NOT EXISTS "welcome_message" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "fallback_message" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "custom_instructions" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "business_hours" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0.3,
  ADD COLUMN IF NOT EXISTS "max_output_tokens" INTEGER NOT NULL DEFAULT 512,
  ADD COLUMN IF NOT EXISTS "keep_alive" TEXT NOT NULL DEFAULT '30m',
  ADD COLUMN IF NOT EXISTS "voice_mode" TEXT NOT NULL DEFAULT 'TEXT_AND_VOICE',
  ADD COLUMN IF NOT EXISTS "asr_provider" TEXT NOT NULL DEFAULT 'BROWSER_SPEECH',
  ADD COLUMN IF NOT EXISTS "tts_provider" TEXT NOT NULL DEFAULT 'BROWSER_TTS',
  ADD COLUMN IF NOT EXISTS "tts_voice" TEXT NOT NULL DEFAULT 'km-KH',
  ADD COLUMN IF NOT EXISTS "tts_rate" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  ADD COLUMN IF NOT EXISTS "workflow_rules" JSONB NOT NULL DEFAULT '{}';

-- AlterTable: ai_customer_memories
ALTER TABLE "ai_customer_memories"
  ADD COLUMN IF NOT EXISTS "confirmed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: ai_test_chats
ALTER TABLE "ai_test_chats"
  ADD COLUMN IF NOT EXISTS "channel" TEXT NOT NULL DEFAULT 'TEST_STUDIO',
  ADD COLUMN IF NOT EXISTS "preferred_lang" TEXT NOT NULL DEFAULT 'km',
  ADD COLUMN IF NOT EXISTS "budget" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "interests" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "pipeline_stage" TEXT NOT NULL DEFAULT 'NEW_LEAD',
  ADD COLUMN IF NOT EXISTS "cart_items" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "payment_status" TEXT NOT NULL DEFAULT 'UNPAID',
  ADD COLUMN IF NOT EXISTS "customer_summary" TEXT NOT NULL DEFAULT '';

-- CreateTable: ai_knowledge_entries
CREATE TABLE IF NOT EXISTS "ai_knowledge_entries" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'FAQ',
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "tags" JSONB NOT NULL DEFAULT '[]',
    "source_name" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "chunk_count" INTEGER NOT NULL DEFAULT 1,
    "indexed_at" TIMESTAMP(3),
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_knowledge_entries_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ai_knowledge_entries_company_id_is_active_category_idx"
  ON "ai_knowledge_entries"("company_id", "is_active", "category");

-- CreateTable: ai_turn_feedback
CREATE TABLE IF NOT EXISTS "ai_turn_feedback" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "turn_id" UUID NOT NULL,
    "rating" TEXT NOT NULL,
    "reason" TEXT,
    "customer_prompt" TEXT NOT NULL DEFAULT '',
    "original_reply" TEXT NOT NULL DEFAULT '',
    "corrected_reply" TEXT,
    "approved_for_training" BOOLEAN NOT NULL DEFAULT false,
    "dataset_name" TEXT NOT NULL DEFAULT 'default',
    "reviewed_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_turn_feedback_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ai_turn_feedback_turn_id_key"
  ON "ai_turn_feedback"("turn_id");

CREATE INDEX IF NOT EXISTS "ai_turn_feedback_company_id_approved_for_training_created_at_idx"
  ON "ai_turn_feedback"("company_id", "approved_for_training", "created_at");
