-- Which Cash / Bank account in the chart of accounts a payment went into (or a refund came out of).
ALTER TABLE "app"."commerce_payments" ADD COLUMN IF NOT EXISTS "ledger_account_code" TEXT;
