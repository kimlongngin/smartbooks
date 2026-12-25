-- AutoBooks Smart Banking & Treasury Management (Phase 1 + Phase 2 Foundation)
-- Extends existing bank_accounts and bank_transactions tables without breaking Prisma mappings,
-- and adds tenant-isolated tables for Undeposited Funds, Deposits, Transfers, Write Checks /
-- Credit Card Charges, Reconciliations, Loan Manager, and Other Names List.

SET search_path TO app, public;

-- 1. Extend existing bank_accounts table
ALTER TABLE bank_accounts
  ADD COLUMN IF NOT EXISTS account_type TEXT NOT NULL DEFAULT 'BANK',
  ADD COLUMN IF NOT EXISTS branch_name TEXT,
  ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(18, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS opening_balance_journal_id UUID,
  ADD COLUMN IF NOT EXISTS last_reconciled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_reconciled_balance NUMERIC(18, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_bank_accounts_company_type
  ON bank_accounts (company_id, account_type, is_active);

-- 2. Extend existing bank_transactions table
ALTER TABLE bank_transactions
  ADD COLUMN IF NOT EXISTS tx_type TEXT NOT NULL DEFAULT 'GENERAL',
  ADD COLUMN IF NOT EXISTS payee_type TEXT,
  ADD COLUMN IF NOT EXISTS payee_name TEXT,
  ADD COLUMN IF NOT EXISTS category_account_id UUID,
  ADD COLUMN IF NOT EXISTS reconciled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS reconciliation_id UUID,
  ADD COLUMN IF NOT EXISTS source_module TEXT NOT NULL DEFAULT 'BANKING',
  ADD COLUMN IF NOT EXISTS source_id UUID,
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 4100,
  ADD COLUMN IF NOT EXISTS original_amount NUMERIC(18, 2);

CREATE INDEX IF NOT EXISTS idx_bank_tx_company_account_date
  ON bank_transactions (company_id, bank_account_id, tx_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bank_tx_reconcile
  ON bank_transactions (company_id, bank_account_id, reconciled, status);

-- 3. Other Names List (non-posting master data for owners, partners, tax authorities, one-off payees)
CREATE TABLE IF NOT EXISTS banking_other_names (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'OTHER', -- OWNER | PARTNER | GOVERNMENT | LENDER | UTILITY | OTHER
  phone TEXT,
  email TEXT,
  address TEXT,
  tax_id TEXT,
  bank_info TEXT,
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_banking_other_names_company
  ON banking_other_names (company_id, is_active, name);

-- 4. Undeposited Funds receipts queue (two-step money-in control)
CREATE TABLE IF NOT EXISTS banking_undeposited_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  receipt_number TEXT NOT NULL,
  receipt_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source_type TEXT NOT NULL DEFAULT 'CUSTOMER_PAYMENT', -- CUSTOMER_PAYMENT | SALES_RECEIPT | POS | ONLINE | OTHER
  source_id UUID,
  payer_type TEXT NOT NULL DEFAULT 'CUSTOMER', -- CUSTOMER | VENDOR | OTHER_NAME
  payer_name TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'CASH', -- CASH | CHECK | KHQR | CARD | TRANSFER
  reference TEXT,
  memo TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 4100,
  amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
  credit_account_code TEXT NOT NULL DEFAULT '1200',
  status TEXT NOT NULL DEFAULT 'HELD', -- HELD | DEPOSITED | REVERSED
  journal_entry_id UUID,
  deposit_id UUID,
  deposited_at TIMESTAMPTZ,
  idempotency_key TEXT,
  created_by_id UUID,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_banking_undeposited_company_status
  ON banking_undeposited_receipts (company_id, status, receipt_date DESC);

-- 5. Bank Deposits (Make Deposits — groups undeposited receipts + optional direct funds)
CREATE TABLE IF NOT EXISTS banking_deposits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  deposit_number TEXT NOT NULL,
  bank_account_id UUID NOT NULL REFERENCES bank_accounts(id) ON DELETE RESTRICT,
  deposit_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reference TEXT,
  memo TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 4100,
  gross_amount NUMERIC(18, 2) NOT NULL CHECK (gross_amount > 0),
  provider_fee NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (provider_fee >= 0),
  net_amount NUMERIC(18, 2) NOT NULL CHECK (net_amount > 0),
  status TEXT NOT NULL DEFAULT 'POSTED', -- POSTED | REVERSED
  journal_entry_id UUID,
  bank_transaction_id UUID,
  idempotency_key TEXT,
  created_by_id UUID,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_banking_deposits_company_date
  ON banking_deposits (company_id, deposit_date DESC);

CREATE TABLE IF NOT EXISTS banking_deposit_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  deposit_id UUID NOT NULL REFERENCES banking_deposits(id) ON DELETE CASCADE,
  line_type TEXT NOT NULL DEFAULT 'UNDEPOSITED_RECEIPT', -- UNDEPOSITED_RECEIPT | DIRECT_RECEIPT
  undeposited_receipt_id UUID UNIQUE REFERENCES banking_undeposited_receipts(id) ON DELETE RESTRICT,
  received_from TEXT NOT NULL,
  credit_account_code TEXT NOT NULL,
  payment_method TEXT,
  reference TEXT,
  memo TEXT,
  amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_banking_deposit_lines_deposit
  ON banking_deposit_lines (deposit_id);

-- 6. Internal Fund Transfers (Balance sheet only: Dr Bank B / Cr Bank A)
CREATE TABLE IF NOT EXISTS banking_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  transfer_number TEXT NOT NULL,
  from_account_id UUID NOT NULL REFERENCES bank_accounts(id) ON DELETE RESTRICT,
  to_account_id UUID NOT NULL REFERENCES bank_accounts(id) ON DELETE RESTRICT,
  transfer_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
  from_currency TEXT NOT NULL DEFAULT 'USD',
  to_currency TEXT NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 1,
  converted_amount NUMERIC(18, 2) NOT NULL CHECK (converted_amount > 0),
  transfer_fee NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (transfer_fee >= 0),
  reference TEXT,
  memo TEXT,
  status TEXT NOT NULL DEFAULT 'POSTED', -- POSTED | REVERSED
  journal_entry_id UUID,
  from_bank_tx_id UUID,
  to_bank_tx_id UUID,
  idempotency_key TEXT,
  created_by_id UUID,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (from_account_id <> to_account_id),
  UNIQUE (company_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_banking_transfers_company_date
  ON banking_transfers (company_id, transfer_date DESC);

-- 7. Write Checks / Smart Direct Payments / Enter Credit Card Charges
CREATE TABLE IF NOT EXISTS banking_checks_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  voucher_number TEXT NOT NULL,
  payment_kind TEXT NOT NULL DEFAULT 'WRITE_CHECK', -- WRITE_CHECK | CREDIT_CARD_CHARGE | CREDIT_CARD_PAYMENT | DIRECT_EXPENSE | OWNER_DRAWING | TAX_PAYMENT | REIMBURSEMENT | ASSET_PURCHASE
  bank_account_id UUID NOT NULL REFERENCES bank_accounts(id) ON DELETE RESTRICT,
  payment_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payee_type TEXT NOT NULL DEFAULT 'OTHER_NAME', -- VENDOR | EMPLOYEE | CUSTOMER | OTHER_NAME
  payee_id UUID,
  payee_name TEXT NOT NULL,
  debit_account_code TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'CHECK', -- CHECK | CASH | BANK_TRANSFER | KHQR | CREDIT_CARD
  check_number TEXT,
  reference TEXT,
  memo TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 4100,
  amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'POSTED', -- POSTED | REVERSED
  journal_entry_id UUID,
  bank_transaction_id UUID,
  idempotency_key TEXT,
  created_by_id UUID,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_banking_checks_company_date
  ON banking_checks_payments (company_id, payment_date DESC);

-- 8. Bank Reconciliations (Beginning + Cleared Deposits - Cleared Payments = Statement Ending, Diff = 0.00)
CREATE TABLE IF NOT EXISTS banking_reconciliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  bank_account_id UUID NOT NULL REFERENCES bank_accounts(id) ON DELETE RESTRICT,
  statement_date TIMESTAMPTZ NOT NULL,
  beginning_balance NUMERIC(18, 2) NOT NULL DEFAULT 0,
  statement_ending_balance NUMERIC(18, 2) NOT NULL DEFAULT 0,
  cleared_deposits NUMERIC(18, 2) NOT NULL DEFAULT 0,
  cleared_payments NUMERIC(18, 2) NOT NULL DEFAULT 0,
  service_charge NUMERIC(18, 2) NOT NULL DEFAULT 0,
  interest_earned NUMERIC(18, 2) NOT NULL DEFAULT 0,
  cleared_ending_balance NUMERIC(18, 2) NOT NULL DEFAULT 0,
  difference NUMERIC(18, 2) NOT NULL DEFAULT 0,
  cleared_count INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'COMPLETED', -- COMPLETED | REOPENED
  charge_journal_id UUID,
  interest_journal_id UUID,
  notes TEXT,
  reconciled_by_id UUID,
  reconciled_by_name TEXT,
  reconciled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_banking_reconciliations_company_acc
  ON banking_reconciliations (company_id, bank_account_id, statement_date DESC);

-- 9. Loan Manager (Loans & Principal/Interest Split Repayments)
CREATE TABLE IF NOT EXISTS banking_loans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  loan_number TEXT NOT NULL,
  lender_name TEXT NOT NULL,
  loan_type TEXT NOT NULL DEFAULT 'BANK_LOAN', -- BANK_LOAN | BUSINESS_LOAN | SHAREHOLDER_LOAN | INSTALLMENT
  deposit_account_id UUID REFERENCES bank_accounts(id) ON DELETE RESTRICT,
  liability_account_code TEXT NOT NULL DEFAULT '2500',
  interest_account_code TEXT NOT NULL DEFAULT '6820',
  currency TEXT NOT NULL DEFAULT 'USD',
  principal_amount NUMERIC(18, 2) NOT NULL CHECK (principal_amount > 0),
  remaining_principal NUMERIC(18, 2) NOT NULL CHECK (remaining_principal >= 0),
  annual_interest_rate NUMERIC(9, 4) NOT NULL DEFAULT 0 CHECK (annual_interest_rate >= 0),
  term_months INT NOT NULL DEFAULT 12 CHECK (term_months > 0),
  start_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payment_frequency TEXT NOT NULL DEFAULT 'MONTHLY', -- MONTHLY | QUARTERLY
  monthly_payment NUMERIC(18, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | PAID_OFF | CLOSED
  disbursement_journal_id UUID,
  notes TEXT,
  created_by_id UUID,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_banking_loans_company_status
  ON banking_loans (company_id, status, start_date DESC);

CREATE TABLE IF NOT EXISTS banking_loan_repayments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  loan_id UUID NOT NULL REFERENCES banking_loans(id) ON DELETE CASCADE,
  bank_account_id UUID NOT NULL REFERENCES bank_accounts(id) ON DELETE RESTRICT,
  payment_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  principal_paid NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (principal_paid >= 0),
  interest_paid NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (interest_paid >= 0),
  fee_paid NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (fee_paid >= 0),
  total_paid NUMERIC(18, 2) NOT NULL CHECK (total_paid > 0),
  reference TEXT,
  memo TEXT,
  journal_entry_id UUID,
  bank_transaction_id UUID,
  idempotency_key TEXT,
  created_by_id UUID,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_banking_loan_repayments_loan
  ON banking_loan_repayments (loan_id, payment_date DESC);

-- 12. The bank register shows every journal movement on the account's ledger line (sales receipts, supplier
-- payments, payroll…), mirrored once per journal entry; and cash sales put in Undeposited Funds become held receipts.
CREATE INDEX IF NOT EXISTS idx_bank_tx_account_journal
  ON bank_transactions (bank_account_id, matched_journal_entry_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_tx_ledger_mirror
  ON bank_transactions (bank_account_id, matched_journal_entry_id)
  WHERE tx_type = 'LEDGER';

CREATE INDEX IF NOT EXISTS idx_banking_undeposited_journal
  ON banking_undeposited_receipts (company_id, journal_entry_id);

-- 13. Default accounts created twice by two requests at the same time ("Main Cash Register" ×2 on 1010): the later
-- copy is switched off when nothing uses it, so each ledger line has one bank account and its register is complete.
UPDATE bank_accounts d
   SET is_active = FALSE,
       name = d.name || ' (duplicate)'
 WHERE d.is_active
   AND EXISTS (SELECT 1 FROM bank_accounts k
                WHERE k.company_id = d.company_id AND k.ledger_account_id = d.ledger_account_id AND k.name = d.name
                  AND k.is_active AND (k.created_at, k.id) < (d.created_at, d.id))
   AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.bank_account_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM banking_deposits x WHERE x.bank_account_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM banking_transfers x WHERE x.from_account_id = d.id OR x.to_account_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM banking_checks_payments x WHERE x.bank_account_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM banking_reconciliations x WHERE x.bank_account_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM banking_loans x WHERE x.deposit_account_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM banking_loan_repayments x WHERE x.bank_account_id = d.id);

-- 14. Bank statement matching: which book entries a statement line is (one line ↔ one or several entries, e.g. a
-- day's receipts deposited together). A book entry belongs to at most one statement line.
ALTER TABLE bank_transactions ADD COLUMN IF NOT EXISTS statement_balance NUMERIC(18, 2);

CREATE TABLE IF NOT EXISTS banking_feed_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  feed_tx_id UUID NOT NULL REFERENCES bank_transactions(id) ON DELETE CASCADE,
  book_tx_id UUID NOT NULL REFERENCES bank_transactions(id) ON DELETE CASCADE,
  match_rule TEXT NOT NULL,
  matched_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (book_tx_id)
);

CREATE INDEX IF NOT EXISTS idx_banking_feed_matches_feed
  ON banking_feed_matches (company_id, feed_tx_id);
