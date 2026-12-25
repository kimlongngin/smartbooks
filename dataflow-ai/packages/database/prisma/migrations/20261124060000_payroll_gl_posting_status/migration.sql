-- Separate Payroll Posting Status, Payment Status, Partial Payment Tracking & Linked GL Journal Numbers

ALTER TABLE "payroll_runs"
  ADD COLUMN IF NOT EXISTS "posting_status" TEXT NOT NULL DEFAULT 'NOT_POSTED',
  ADD COLUMN IF NOT EXISTS "posting_error" TEXT,
  ADD COLUMN IF NOT EXISTS "payment_status" TEXT NOT NULL DEFAULT 'UNPAID',
  ADD COLUMN IF NOT EXISTS "paid_total_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "approval_comment" TEXT,
  ADD COLUMN IF NOT EXISTS "accrual_journal_number" TEXT,
  ADD COLUMN IF NOT EXISTS "payment_journal_number" TEXT;

-- Backfill existing posted & paid payroll runs safely
UPDATE "payroll_runs" pr
SET "posting_status" = 'POSTED',
    "accrual_journal_number" = je."entry_number"
FROM "journal_entries" je
WHERE pr."accrual_journal_entry_id" = je."id"
  AND pr."posting_status" = 'NOT_POSTED';

UPDATE "payroll_runs" pr
SET "payment_status" = 'PAID',
    "paid_total_usd" = pr."total_net_usd",
    "payment_journal_number" = je."entry_number"
FROM "journal_entries" je
WHERE pr."payment_journal_entry_id" = je."id"
  AND pr."status" = 'PAID';
