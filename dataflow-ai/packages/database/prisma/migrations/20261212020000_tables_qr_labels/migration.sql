-- Dine-in tables with QR ordering, table bills by round, QR-only attendance and station display links.
CREATE TABLE IF NOT EXISTS "app"."dining_tables" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "label" TEXT NOT NULL,
  "zone" TEXT,
  "seats" INTEGER NOT NULL DEFAULT 4,
  "token" TEXT NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "dining_tables_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dining_tables_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "dining_tables_token_key" ON "app"."dining_tables"("token");
CREATE UNIQUE INDEX IF NOT EXISTS "dining_tables_company_id_label_key" ON "app"."dining_tables"("company_id", "label");
CREATE INDEX IF NOT EXISTS "dining_tables_company_id_is_active_idx" ON "app"."dining_tables"("company_id", "is_active");

ALTER TABLE "app"."sales_orders" ADD COLUMN IF NOT EXISTS "table_id" UUID;
DO $$ BEGIN
  ALTER TABLE "app"."sales_orders" ADD CONSTRAINT "sales_orders_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "app"."dining_tables"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS "sales_orders_company_id_table_id_status_idx" ON "app"."sales_orders"("company_id", "table_id", "status");

ALTER TABLE "app"."sales_order_items" ADD COLUMN IF NOT EXISTS "round" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "app"."sales_order_items" ADD COLUMN IF NOT EXISTS "added_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "app"."sales_order_items" ADD COLUMN IF NOT EXISTS "served_at" TIMESTAMP(3);

ALTER TABLE "app"."companies" ADD COLUMN IF NOT EXISTS "attendance_qr_only" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "app"."attendance_qr_sessions" ADD COLUMN IF NOT EXISTS "display_key" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_qr_sessions_display_key_key" ON "app"."attendance_qr_sessions"("display_key");
