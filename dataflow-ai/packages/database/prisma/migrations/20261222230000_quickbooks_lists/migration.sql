-- QuickBooks-style Lists: fixed asset register + depreciation, memorized transactions, billing rates, profile lists.
-- Written by hand from the Prisma diff: only these tables (the banking tables are managed by banking_treasury.sql).

ALTER TABLE "vendors" ADD COLUMN     "vendor_type" TEXT;

CREATE TABLE "fixed_assets" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "asset_number" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_km" TEXT,
    "category" TEXT NOT NULL DEFAULT 'EQUIPMENT',
    "serial_number" TEXT,
    "location" TEXT,
    "description" TEXT,
    "purchase_date" TIMESTAMP(3) NOT NULL,
    "cost" DECIMAL(18,2) NOT NULL,
    "salvage_value" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "useful_life_months" INTEGER NOT NULL,
    "depreciation_start" TIMESTAMP(3) NOT NULL,
    "asset_account_code" TEXT NOT NULL DEFAULT '1600',
    "accumulated_account_code" TEXT NOT NULL DEFAULT '1690',
    "expense_account_code" TEXT NOT NULL DEFAULT '6850',
    "accumulated_depreciation" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "last_depreciated_period" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "disposed_at" TIMESTAMP(3),
    "disposal_amount" DECIMAL(18,2),
    "disposal_journal_entry_id" UUID,
    "supplier_bill_id" UUID,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fixed_assets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "fixed_asset_depreciations" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "period_key" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fixed_asset_depreciations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "memorized_transactions" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "group_name" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'JOURNAL',
    "description" TEXT,
    "reference" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "lines" JSONB NOT NULL,
    "frequency" TEXT NOT NULL DEFAULT 'MONTHLY',
    "next_date" TIMESTAMP(3) NOT NULL,
    "end_date" TIMESTAMP(3),
    "remaining" INTEGER,
    "mode" TEXT NOT NULL DEFAULT 'REMIND',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "last_posted_at" TIMESTAMP(3),
    "last_journal_entry_id" UUID,
    "last_error" TEXT,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "memorized_transactions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "billing_rates" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_km" TEXT,
    "hourly_rate" DECIMAL(18,2) NOT NULL,
    "workers" JSONB NOT NULL DEFAULT '[]',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "billing_rates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "profile_list_items" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "list_type" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_km" TEXT,
    "days" INTEGER,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "profile_list_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "fixed_assets_company_id_status_idx" ON "fixed_assets"("company_id", "status");

CREATE UNIQUE INDEX "fixed_assets_company_id_asset_number_key" ON "fixed_assets"("company_id", "asset_number");

CREATE INDEX "fixed_asset_depreciations_company_id_period_key_idx" ON "fixed_asset_depreciations"("company_id", "period_key");

CREATE UNIQUE INDEX "fixed_asset_depreciations_asset_id_period_key_key" ON "fixed_asset_depreciations"("asset_id", "period_key");

CREATE INDEX "memorized_transactions_company_id_active_next_date_idx" ON "memorized_transactions"("company_id", "active", "next_date");

CREATE UNIQUE INDEX "billing_rates_company_id_name_key" ON "billing_rates"("company_id", "name");

CREATE INDEX "profile_list_items_company_id_list_type_active_idx" ON "profile_list_items"("company_id", "list_type", "active");

CREATE UNIQUE INDEX "profile_list_items_company_id_list_type_code_key" ON "profile_list_items"("company_id", "list_type", "code");

ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "fixed_asset_depreciations" ADD CONSTRAINT "fixed_asset_depreciations_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "memorized_transactions" ADD CONSTRAINT "memorized_transactions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "billing_rates" ADD CONSTRAINT "billing_rates_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "profile_list_items" ADD CONSTRAINT "profile_list_items_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
