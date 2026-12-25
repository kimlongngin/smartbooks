-- AlterTable: preserve legacy interest text on crm_leads and add manual_estimate flag
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "manual_estimate" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable: Company-scoped Units of Measure (shared across Inventory & CRM)
CREATE TABLE IF NOT EXISTS "units_of_measure" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_km" TEXT,
    "category" TEXT NOT NULL DEFAULT 'COUNT',
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "units_of_measure_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Product-specific packaging conversions (e.g., 1 box = 12 pcs)
CREATE TABLE IF NOT EXISTS "product_uom_conversions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "uom_code" TEXT NOT NULL,
    "base_qty" DOUBLE PRECISION NOT NULL,
    "override_price" DOUBLE PRECISION,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_uom_conversions_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Multi-product structured lead interest line items
CREATE TABLE IF NOT EXISTS "crm_lead_interest_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "product_id" UUID,
    "variant_label" TEXT,
    "custom_description" TEXT,
    "quantity" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "uom_code" TEXT NOT NULL DEFAULT 'pcs',
    "conversion_factor" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "estimated_unit_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "line_total" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "notes" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_lead_interest_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "units_of_measure_company_id_code_key" ON "units_of_measure"("company_id", "code");
CREATE INDEX IF NOT EXISTS "units_of_measure_company_id_is_active_sort_order_idx" ON "units_of_measure"("company_id", "is_active", "sort_order");

CREATE UNIQUE INDEX IF NOT EXISTS "product_uom_conversions_company_id_product_id_uom_code_key" ON "product_uom_conversions"("company_id", "product_id", "uom_code");
CREATE INDEX IF NOT EXISTS "product_uom_conversions_company_id_product_id_idx" ON "product_uom_conversions"("company_id", "product_id");

CREATE INDEX IF NOT EXISTS "crm_lead_interest_items_company_id_lead_id_sort_order_idx" ON "crm_lead_interest_items"("company_id", "lead_id", "sort_order");
CREATE INDEX IF NOT EXISTS "crm_lead_interest_items_company_id_product_id_idx" ON "crm_lead_interest_items"("company_id", "product_id");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "product_uom_conversions" ADD CONSTRAINT "product_uom_conversions_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "crm_lead_interest_items" ADD CONSTRAINT "crm_lead_interest_items_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "crm_leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "crm_lead_interest_items" ADD CONSTRAINT "crm_lead_interest_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
