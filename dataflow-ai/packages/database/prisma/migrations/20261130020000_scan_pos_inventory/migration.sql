-- 1. Product barcode format, unit of measure, supplier, and unique active barcode per company
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "barcode_format" TEXT;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "unit" TEXT NOT NULL DEFAULT 'pcs';
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "supplier_name" TEXT;

-- Prevent ambiguous duplicate barcodes among non-archived products in the same company
CREATE UNIQUE INDEX IF NOT EXISTS "products_company_active_barcode_uidx"
  ON "products"("company_id", UPPER(BTRIM("barcode")))
  WHERE "barcode" IS NOT NULL AND BTRIM("barcode") <> '' AND "status" <> 'ARCHIVED';

-- 2. Auditable Physical Stock Count Sessions & Lines
CREATE TABLE IF NOT EXISTS "stock_count_sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "session_number" TEXT NOT NULL,
  "warehouse" TEXT NOT NULL DEFAULT 'Main Warehouse',
  "status" TEXT NOT NULL DEFAULT 'IN_PROGRESS',
  "notes" TEXT,
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "submitted_at" TIMESTAMPTZ(6),
  "approved_by_id" UUID,
  "approved_by_name" TEXT,
  "approved_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "stock_count_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "stock_count_sessions_company_id_session_number_key"
  ON "stock_count_sessions"("company_id", "session_number");
CREATE INDEX IF NOT EXISTS "stock_count_sessions_company_id_status_created_at_idx"
  ON "stock_count_sessions"("company_id", "status", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "stock_count_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "session_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "sku" TEXT NOT NULL,
  "barcode" TEXT,
  "product_name" TEXT NOT NULL,
  "expected_qty" INTEGER NOT NULL,
  "counted_qty" INTEGER NOT NULL,
  "variance" INTEGER NOT NULL,
  "notes" TEXT,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_count_lines_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "stock_count_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "stock_count_lines_session_id_product_id_key"
  ON "stock_count_lines"("session_id", "product_id");

-- 3. Structured Scan-to-Receive Goods Receipts & Lines
CREATE TABLE IF NOT EXISTS "goods_receipts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "receipt_number" TEXT NOT NULL,
  "supplier_name" TEXT,
  "purchase_order_ref" TEXT,
  "warehouse" TEXT NOT NULL DEFAULT 'Main Warehouse',
  "status" TEXT NOT NULL DEFAULT 'CONFIRMED',
  "notes" TEXT,
  "idempotency_key" TEXT,
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "confirmed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "goods_receipts_company_id_receipt_number_key"
  ON "goods_receipts"("company_id", "receipt_number");
CREATE UNIQUE INDEX IF NOT EXISTS "goods_receipts_company_id_idempotency_key_key"
  ON "goods_receipts"("company_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "goods_receipts_company_id_created_at_idx"
  ON "goods_receipts"("company_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "goods_receipt_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "receipt_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "sku" TEXT NOT NULL,
  "barcode" TEXT,
  "product_name" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "unit_cost" DOUBLE PRECISION,
  "batch_number" TEXT,
  "expiry_date" TIMESTAMPTZ(6),
  CONSTRAINT "goods_receipt_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "goods_receipt_lines_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "goods_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "goods_receipt_lines_receipt_id_idx"
  ON "goods_receipt_lines"("receipt_id");

-- 4. Scan Activity Logs (diagnostic / non-financial)
CREATE TABLE IF NOT EXISTS "scan_activity_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "user_id" UUID,
  "context" TEXT NOT NULL,
  "raw_code" TEXT NOT NULL,
  "normalized" TEXT NOT NULL,
  "format" TEXT,
  "matched" BOOLEAN NOT NULL DEFAULT false,
  "product_id" UUID,
  "variant_sku" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "scan_activity_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "scan_activity_logs_company_id_created_at_idx"
  ON "scan_activity_logs"("company_id", "created_at" DESC);
