-- The warehouse a sale takes its stock from (null = each product's default warehouse, as before).
ALTER TABLE "app"."sales_orders" ADD COLUMN "warehouse_id" UUID;
ALTER TABLE "app"."sales_orders"
  ADD CONSTRAINT "sales_orders_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "app"."warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "sales_orders_company_id_warehouse_id_idx" ON "app"."sales_orders"("company_id", "warehouse_id");
