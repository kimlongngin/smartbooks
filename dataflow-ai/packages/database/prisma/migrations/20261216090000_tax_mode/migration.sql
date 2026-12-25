-- VAT | NO_VAT | BOTH (choose VAT on each sale)
ALTER TABLE "app"."accounting_settings" ADD COLUMN IF NOT EXISTS "tax_mode" TEXT NOT NULL DEFAULT 'VAT';
