-- Seller-managed Online Sales Order Lifecycle, Manual Receipt Confirmation,
-- Customer Feedback, Partial/Full Returns, and Manual/Automatic Archiving.

ALTER TABLE "app"."companies"
  ADD COLUMN IF NOT EXISTS "order_auto_archive_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "order_auto_archive_wait_days" INTEGER NOT NULL DEFAULT 7;

ALTER TABLE "app"."sales_orders"
  ADD COLUMN IF NOT EXISTS "received_confirmed_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "received_confirmed_by_id" UUID,
  ADD COLUMN IF NOT EXISTS "received_confirmed_by_name" TEXT,
  ADD COLUMN IF NOT EXISTS "received_confirmation_source" TEXT,
  ADD COLUMN IF NOT EXISTS "received_confirmation_origin" TEXT,
  ADD COLUMN IF NOT EXISTS "received_confirmation_notes" TEXT,
  ADD COLUMN IF NOT EXISTS "customer_feedback" TEXT,
  ADD COLUMN IF NOT EXISTS "customer_feedback_notes" TEXT,
  ADD COLUMN IF NOT EXISTS "customer_feedback_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "customer_feedback_by_name" TEXT,
  ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "archived_by_id" UUID,
  ADD COLUMN IF NOT EXISTS "archived_by_name" TEXT,
  ADD COLUMN IF NOT EXISTS "archive_mode" TEXT,
  ADD COLUMN IF NOT EXISTS "archive_notes" TEXT;

CREATE INDEX IF NOT EXISTS "sales_orders_company_id_archived_at_idx"
  ON "app"."sales_orders" ("company_id", "archived_at");

CREATE TABLE IF NOT EXISTS "app"."sales_order_status_history" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "from_status" TEXT NOT NULL,
  "to_status" TEXT NOT NULL,
  "source" TEXT,
  "origin" TEXT,
  "notes" TEXT,
  "idempotency_key" TEXT,
  "updated_by_id" UUID,
  "updated_by_name" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_order_status_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_order_status_history_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "app"."sales_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "sales_order_status_history_company_id_idempotency_key_key"
  ON "app"."sales_order_status_history" ("company_id", "idempotency_key");

CREATE INDEX IF NOT EXISTS "sales_order_status_history_company_id_order_id_created_at_idx"
  ON "app"."sales_order_status_history" ("company_id", "order_id", "created_at");

CREATE TABLE IF NOT EXISTS "app"."sales_order_returns" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "return_number" TEXT NOT NULL,
  "return_type" TEXT NOT NULL DEFAULT 'PARTIAL',
  "status" TEXT NOT NULL DEFAULT 'REQUESTED',
  "reason" TEXT NOT NULL,
  "condition" TEXT NOT NULL DEFAULT 'GOOD',
  "resolution" TEXT NOT NULL DEFAULT 'REFUND',
  "refund_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "refunded_at" TIMESTAMPTZ,
  "refund_payment_id" UUID,
  "stock_restored" BOOLEAN NOT NULL DEFAULT false,
  "stock_restored_at" TIMESTAMPTZ,
  "inspected_at" TIMESTAMPTZ,
  "inspected_by_name" TEXT,
  "staff_id" UUID,
  "staff_name" TEXT,
  "notes" TEXT,
  "idempotency_key" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_order_returns_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_order_returns_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "app"."sales_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "sales_order_returns_company_id_return_number_key"
  ON "app"."sales_order_returns" ("company_id", "return_number");

CREATE UNIQUE INDEX IF NOT EXISTS "sales_order_returns_company_id_idempotency_key_key"
  ON "app"."sales_order_returns" ("company_id", "idempotency_key");

CREATE INDEX IF NOT EXISTS "sales_order_returns_company_id_order_id_idx"
  ON "app"."sales_order_returns" ("company_id", "order_id");

CREATE INDEX IF NOT EXISTS "sales_order_returns_company_id_status_idx"
  ON "app"."sales_order_returns" ("company_id", "status");

CREATE TABLE IF NOT EXISTS "app"."sales_order_return_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "return_id" UUID NOT NULL,
  "order_item_id" UUID NOT NULL,
  "product_id" UUID,
  "sku" TEXT,
  "product_name" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 1,
  "unit_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "unit_cost" DOUBLE PRECISION,
  "condition" TEXT NOT NULL DEFAULT 'GOOD',
  "restockable" BOOLEAN NOT NULL DEFAULT true,
  "restored_qty" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "sales_order_return_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_order_return_items_return_id_fkey"
    FOREIGN KEY ("return_id") REFERENCES "app"."sales_order_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "sales_order_return_items_return_id_idx"
  ON "app"."sales_order_return_items" ("return_id");

CREATE INDEX IF NOT EXISTS "sales_order_return_items_order_item_id_idx"
  ON "app"."sales_order_return_items" ("order_item_id");
