-- Per-company choice: cash sales go to Undeposited Funds until a deposit is made (default off).
ALTER TABLE app.accounting_settings ADD COLUMN IF NOT EXISTS cash_to_undeposited BOOLEAN NOT NULL DEFAULT false;
