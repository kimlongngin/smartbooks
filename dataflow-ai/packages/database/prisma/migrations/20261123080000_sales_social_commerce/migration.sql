-- Nexora Sales & Social Commerce: Categories, Products, Customers, Orders, Payments, Inventory, Meta Social Accounts & Publishing

CREATE TABLE IF NOT EXISTS "app"."product_categories" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "parent_id" UUID,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "image_url" TEXT,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "is_archived" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "product_categories_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "product_categories_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "product_categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "app"."product_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "product_categories_company_idx" ON "app"."product_categories" ("company_id", "is_archived", "sort_order");

CREATE TABLE IF NOT EXISTS "app"."products" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "category_id" UUID,
  "sku" TEXT NOT NULL,
  "barcode" TEXT,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "description" TEXT,
  "image_url" TEXT,
  "gallery_urls" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "video_url" TEXT,
  "variants" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "purchase_cost" DOUBLE PRECISION,
  "selling_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "discount_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "track_inventory" BOOLEAN NOT NULL DEFAULT true,
  "stock_qty" INTEGER NOT NULL DEFAULT 0,
  "low_stock_threshold" INTEGER NOT NULL DEFAULT 5,
  "tax_class" TEXT NOT NULL DEFAULT 'STANDARD_10',
  "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "products_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "products_company_sku_key" UNIQUE ("company_id", "sku"),
  CONSTRAINT "products_company_slug_key" UNIQUE ("company_id", "slug"),
  CONSTRAINT "products_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "products_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "app"."product_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "products_company_status_cat_idx" ON "app"."products" ("company_id", "status", "category_id");

CREATE TABLE IF NOT EXISTS "app"."customers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT,
  "email" TEXT,
  "address" TEXT,
  "customer_type" TEXT NOT NULL DEFAULT 'RETAIL',
  "notes" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "customers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "customers_company_name_idx" ON "app"."customers" ("company_id", "name");

CREATE TABLE IF NOT EXISTS "app"."sales_orders" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "order_number" TEXT NOT NULL,
  "customer_id" UUID,
  "customer_name" TEXT NOT NULL,
  "customer_phone" TEXT,
  "customer_address" TEXT,
  "seller_id" UUID,
  "seller_name" TEXT,
  "channel" TEXT NOT NULL DEFAULT 'POS',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "fulfillment_status" TEXT NOT NULL DEFAULT 'UNFULFILLED',
  "payment_status" TEXT NOT NULL DEFAULT 'UNPAID',
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "subtotal" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "discount_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "tax_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "grand_total" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "paid_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "invoice_document_id" UUID,
  "stock_deducted" BOOLEAN NOT NULL DEFAULT false,
  "notes" TEXT,
  "cancel_reason" TEXT,
  "order_date" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_orders_company_num_key" UNIQUE ("company_id", "order_number"),
  CONSTRAINT "sales_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sales_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sales_orders_company_status_date_idx" ON "app"."sales_orders" ("company_id", "status", "order_date");
CREATE INDEX IF NOT EXISTS "sales_orders_company_channel_idx" ON "app"."sales_orders" ("company_id", "channel");
CREATE INDEX IF NOT EXISTS "sales_orders_company_customer_idx" ON "app"."sales_orders" ("company_id", "customer_id");

CREATE TABLE IF NOT EXISTS "app"."sales_order_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL,
  "product_id" UUID,
  "sku" TEXT,
  "product_name" TEXT NOT NULL,
  "variant_label" TEXT,
  "quantity" INTEGER NOT NULL DEFAULT 1,
  "unit_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "unit_cost" DOUBLE PRECISION,
  "discount_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "line_total" DOUBLE PRECISION NOT NULL DEFAULT 0,
  CONSTRAINT "sales_order_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "app"."sales_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sales_order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "app"."products"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sales_order_items_order_idx" ON "app"."sales_order_items" ("order_id");
CREATE INDEX IF NOT EXISTS "sales_order_items_product_idx" ON "app"."sales_order_items" ("product_id");

CREATE TABLE IF NOT EXISTS "app"."commerce_payments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "amount" DOUBLE PRECISION NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "method" TEXT NOT NULL DEFAULT 'CASH',
  "reference" TEXT,
  "receiving_account" TEXT,
  "status" TEXT NOT NULL DEFAULT 'RECORDED',
  "receipt_document_id" UUID,
  "recorded_by_id" UUID,
  "recorded_by_name" TEXT,
  "notes" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commerce_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "commerce_payments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "commerce_payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "app"."sales_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "commerce_payments_company_created_idx" ON "app"."commerce_payments" ("company_id", "created_at");
CREATE INDEX IF NOT EXISTS "commerce_payments_order_idx" ON "app"."commerce_payments" ("order_id");

CREATE TABLE IF NOT EXISTS "app"."inventory_movements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "movement_type" TEXT NOT NULL,
  "quantity_delta" INTEGER NOT NULL,
  "balance_after" INTEGER NOT NULL,
  "reference_type" TEXT,
  "reference_id" TEXT,
  "idempotency_key" TEXT,
  "notes" TEXT,
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inventory_movements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inventory_movements_company_idemp_key" UNIQUE ("company_id", "idempotency_key"),
  CONSTRAINT "inventory_movements_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "inventory_movements_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "app"."products"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "inventory_movements_company_prod_idx" ON "app"."inventory_movements" ("company_id", "product_id", "created_at");

CREATE TABLE IF NOT EXISTS "app"."social_accounts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "platform" TEXT NOT NULL DEFAULT 'FACEBOOK_PAGE',
  "page_id" TEXT NOT NULL,
  "page_name" TEXT NOT NULL,
  "instagram_business_id" TEXT,
  "access_token_encrypted" TEXT NOT NULL,
  "token_expires_at" TIMESTAMPTZ(6),
  "scopes" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "status" TEXT NOT NULL DEFAULT 'CONNECTED',
  "connected_by_id" UUID,
  "connected_by_name" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "social_accounts_company_plat_page_key" UNIQUE ("company_id", "platform", "page_id"),
  CONSTRAINT "social_accounts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "social_accounts_company_status_idx" ON "app"."social_accounts" ("company_id", "status");

CREATE TABLE IF NOT EXISTS "app"."social_posts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "social_account_id" UUID NOT NULL,
  "caption" TEXT NOT NULL,
  "image_urls" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "product_ids" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "product_link" TEXT,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "scheduled_at" TIMESTAMPTZ(6),
  "published_at" TIMESTAMPTZ(6),
  "external_post_id" TEXT,
  "external_post_url" TEXT,
  "error_log" TEXT,
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "approved_by_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "social_posts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "social_posts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "social_posts_social_account_id_fkey" FOREIGN KEY ("social_account_id") REFERENCES "app"."social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "social_posts_company_status_idx" ON "app"."social_posts" ("company_id", "status", "created_at");
