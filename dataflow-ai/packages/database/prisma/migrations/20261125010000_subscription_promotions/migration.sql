-- Subscription Promotions & Discount Codes (Authoritative Backend Pricing)

CREATE TABLE IF NOT EXISTS "app"."subscription_promotions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "discount_type" TEXT NOT NULL DEFAULT 'PERCENT',
  "discount_value" INTEGER NOT NULL DEFAULT 10,
  "applicable_plans" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "max_redemptions" INTEGER,
  "redemptions_count" INTEGER NOT NULL DEFAULT 0,
  "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "valid_until" TIMESTAMPTZ(6),
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "subscription_promotions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "subscription_promotions_code_key"
  ON "app"."subscription_promotions"("code");

CREATE INDEX IF NOT EXISTS "subscription_promotions_is_active_valid_until_idx"
  ON "app"."subscription_promotions"("is_active", "valid_until");
