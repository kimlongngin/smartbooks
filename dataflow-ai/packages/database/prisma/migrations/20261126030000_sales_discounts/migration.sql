-- Sales discounts: per-line and whole-order discounts (% or amount), reasons, show/hide on invoice,
-- approval requests above a seller's limit, and a per-company discount policy.
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "discount_type" TEXT;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "discount_value" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "discount_reason" TEXT;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "discount_note" TEXT;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "show_discount" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "discount_approved_by_name" TEXT;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "discount_request" JSONB;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "discount_request_status" TEXT;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "tax_rate_pct" DOUBLE PRECISION;

-- Existing whole-order discounts were fixed amounts
UPDATE "app"."sales_orders" SET "discount_type" = 'AMOUNT', "discount_value" = "discount_amount"
WHERE "discount_amount" > 0 AND "discount_type" IS NULL;

ALTER TABLE "app"."sales_order_items" ADD COLUMN IF NOT EXISTS "discount_type" TEXT;
ALTER TABLE "app"."sales_order_items" ADD COLUMN IF NOT EXISTS "discount_value" DOUBLE PRECISION NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "app"."sales_discount_policies" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "seller_max_pct" DOUBLE PRECISION NOT NULL DEFAULT 10,
  "lead_max_pct" DOUBLE PRECISION NOT NULL DEFAULT 20,
  "require_reason" BOOLEAN NOT NULL DEFAULT true,
  "show_discount_by_default" BOOLEAN NOT NULL DEFAULT true,
  "updated_by_name" TEXT,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "sales_discount_policies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "sales_discount_policies_company_id_key" ON "app"."sales_discount_policies"("company_id");
DO $$ BEGIN
  ALTER TABLE "app"."sales_discount_policies" ADD CONSTRAINT "sales_discount_policies_company_id_fkey"
    FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
