-- Isolated online sales storefront & payment branding (independent from Company Setup).

CREATE TABLE IF NOT EXISTS "app"."sales_store_brandings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "brand_name" TEXT,
  "brand_name_km" TEXT,
  "logo_url" TEXT,
  "qr_image_url" TEXT,
  "bakong_account_id" TEXT,
  "bank_name" TEXT,
  "account_name" TEXT,
  "contact_name" TEXT,
  "contact_phone" TEXT,
  "contact_email" TEXT,
  "telegram_group_url" TEXT,
  "telegram_contact_url" TEXT,
  "facebook_page_url" TEXT,
  "facebook_group_url" TEXT,
  "messenger_url" TEXT,
  "whatsapp_url" TEXT,
  "tiktok_url" TEXT,
  "website_url" TEXT,
  "payment_note" TEXT,
  "updated_by_name" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_store_brandings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sales_store_brandings_company_id_key"
  ON "app"."sales_store_brandings" ("company_id");
