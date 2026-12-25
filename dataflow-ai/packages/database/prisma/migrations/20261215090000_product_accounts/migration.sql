-- Products link to their own Chart of Accounts lines (sales income, stock value, cost of goods sold).
ALTER TABLE "app"."products" ADD COLUMN "sales_account_id" UUID;
ALTER TABLE "app"."products" ADD COLUMN "inventory_account_id" UUID;
ALTER TABLE "app"."products" ADD COLUMN "cogs_account_id" UUID;

ALTER TABLE "app"."products" ADD CONSTRAINT "products_sales_account_id_fkey" FOREIGN KEY ("sales_account_id") REFERENCES "app"."chart_of_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "app"."products" ADD CONSTRAINT "products_inventory_account_id_fkey" FOREIGN KEY ("inventory_account_id") REFERENCES "app"."chart_of_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "app"."products" ADD CONSTRAINT "products_cogs_account_id_fkey" FOREIGN KEY ("cogs_account_id") REFERENCES "app"."chart_of_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
