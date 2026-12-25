-- Customers: credit limit (terms already exist as credit_terms_days)
ALTER TABLE "app"."customers" ADD COLUMN IF NOT EXISTS "credit_limit" DOUBLE PRECISION;

-- Sales orders: due date, finance-charge and batch markers
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "due_date" TIMESTAMP(3);
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "is_finance_charge" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "finance_charged_at" TIMESTAMP(3);
ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "batch_ref" TEXT;
CREATE INDEX IF NOT EXISTS "sales_orders_company_id_due_date_idx" ON "app"."sales_orders"("company_id", "due_date");

-- Accounting settings: default payment terms and finance charges
ALTER TABLE "app"."accounting_settings" ADD COLUMN IF NOT EXISTS "default_terms_days" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "app"."accounting_settings" ADD COLUMN IF NOT EXISTS "finance_charge_rate_pct" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "app"."accounting_settings" ADD COLUMN IF NOT EXISTS "finance_charge_min" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "app"."accounting_settings" ADD COLUMN IF NOT EXISTS "finance_charge_grace_days" INTEGER NOT NULL DEFAULT 0;

-- Price rules: price levels by customer type, promotions by date, quantity breaks
CREATE TABLE IF NOT EXISTS "app"."price_rules" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "customer_type" TEXT,
  "product_id" UUID,
  "category_id" UUID,
  "kind" TEXT NOT NULL DEFAULT 'PERCENT_OFF',
  "value" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "min_qty" INTEGER NOT NULL DEFAULT 1,
  "starts_at" TIMESTAMP(3),
  "ends_at" TIMESTAMP(3),
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "price_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "price_rules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "price_rules_company_id_active_idx" ON "app"."price_rules"("company_id", "active");
