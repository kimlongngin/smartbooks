-- Chinese account names, and each company's own codes for the automatic postings.
ALTER TABLE "app"."chart_of_accounts" ADD COLUMN "name_zh" TEXT;
ALTER TABLE "app"."accounting_settings" ADD COLUMN "account_map" JSONB;
