-- Scan-first POS hardening (docs/SCAN_POS_DESIGN.md §6). Additive only: no existing rows are rewritten.

-- 1. POS checkout replay protection: one sales order per (company, idempotency key)
ALTER TABLE "sales_orders" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "sales_orders_company_id_idempotency_key_key"
  ON "sales_orders"("company_id", "idempotency_key");

-- 2. The checkout payment is recorded once per checkout
ALTER TABLE "commerce_payments" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "commerce_payments_company_id_idempotency_key_key"
  ON "commerce_payments"("company_id", "idempotency_key");

-- 3. Inventory insights (stock received / adjustments by period)
CREATE INDEX IF NOT EXISTS "inventory_movements_company_id_movement_type_created_at_idx"
  ON "inventory_movements"("company_id", "movement_type", "created_at");
