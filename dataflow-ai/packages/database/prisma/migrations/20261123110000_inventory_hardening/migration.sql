ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "reserved_qty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "reorder_level" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "allow_negative_stock" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "default_warehouse" TEXT NOT NULL DEFAULT 'Main Warehouse';

ALTER TABLE "sales_order_items" ADD COLUMN IF NOT EXISTS "fulfilled_qty" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "inventory_movements" ADD COLUMN IF NOT EXISTS "unit_cost" DOUBLE PRECISION;
ALTER TABLE "inventory_movements" ADD COLUMN IF NOT EXISTS "total_cost" DOUBLE PRECISION;
ALTER TABLE "inventory_movements" ADD COLUMN IF NOT EXISTS "warehouse" TEXT NOT NULL DEFAULT 'Main Warehouse';
ALTER TABLE "inventory_movements" ADD COLUMN IF NOT EXISTS "target_warehouse" TEXT;
ALTER TABLE "inventory_movements" ADD COLUMN IF NOT EXISTS "reason" TEXT;
ALTER TABLE "inventory_movements" ADD COLUMN IF NOT EXISTS "journal_entry_id" UUID;
