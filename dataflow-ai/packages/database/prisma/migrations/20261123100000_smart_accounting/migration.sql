CREATE TABLE IF NOT EXISTS "accounting_settings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "framework" TEXT NOT NULL DEFAULT 'CIFRS_SME',
    "functional_currency" TEXT NOT NULL DEFAULT 'USD',
    "default_exchange_rate_khr" INTEGER NOT NULL DEFAULT 4100,
    "fiscal_year_start_month" INTEGER NOT NULL DEFAULT 1,
    "auto_post_sales" BOOLEAN NOT NULL DEFAULT true,
    "auto_post_payments" BOOLEAN NOT NULL DEFAULT true,
    "auto_post_cogs" BOOLEAN NOT NULL DEFAULT true,
    "auto_post_tuition" BOOLEAN NOT NULL DEFAULT true,
    "tuition_recognition" TEXT NOT NULL DEFAULT 'EARNED_IMMEDIATELY',
    "accountant_reviewed" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_settings_company_id_key" UNIQUE ("company_id"),
    CONSTRAINT "accounting_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "chart_of_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_km" TEXT,
    "account_type" TEXT NOT NULL,
    "sub_type" TEXT NOT NULL DEFAULT 'GENERAL',
    "normal_balance" TEXT NOT NULL DEFAULT 'DEBIT',
    "parent_id" UUID,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "tax_tag" TEXT,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "chart_of_accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chart_of_accounts_company_id_code_key" UNIQUE ("company_id", "code"),
    CONSTRAINT "chart_of_accounts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "chart_of_accounts_company_id_account_type_is_active_idx" ON "chart_of_accounts"("company_id", "account_type", "is_active");

CREATE TABLE IF NOT EXISTS "accounting_periods" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "period_key" TEXT NOT NULL,
    "start_date" TIMESTAMP(3) NOT NULL,
    "end_date" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "closed_by_id" UUID,
    "closed_by_name" TEXT,
    "closed_at" TIMESTAMP(3),
    "reopen_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_periods_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_periods_company_id_period_key_key" UNIQUE ("company_id", "period_key"),
    CONSTRAINT "accounting_periods_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "accounting_periods_company_id_status_idx" ON "accounting_periods"("company_id", "status");

CREATE TABLE IF NOT EXISTS "accounting_journals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_km" TEXT,
    "journal_type" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_journals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_journals_company_id_code_key" UNIQUE ("company_id", "code"),
    CONSTRAINT "accounting_journals_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "journal_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "entry_number" TEXT NOT NULL,
    "journal_id" UUID NOT NULL,
    "period_id" UUID,
    "entry_date" TIMESTAMP(3) NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "source_type" TEXT NOT NULL DEFAULT 'MANUAL',
    "source_id" TEXT,
    "idempotency_key" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "exchange_rate" DOUBLE PRECISION NOT NULL DEFAULT 4100,
    "total_debit" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "total_credit" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "reversed_entry_id" UUID,
    "posted_by_id" UUID,
    "posted_by_name" TEXT,
    "posted_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "journal_entries_company_id_entry_number_key" UNIQUE ("company_id", "entry_number"),
    CONSTRAINT "journal_entries_company_id_idempotency_key_key" UNIQUE ("company_id", "idempotency_key"),
    CONSTRAINT "journal_entries_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "journal_entries_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "accounting_journals"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "journal_entries_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "accounting_periods"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "journal_entries_company_id_entry_date_status_idx" ON "journal_entries"("company_id", "entry_date", "status");
CREATE INDEX IF NOT EXISTS "journal_entries_company_id_source_type_source_id_idx" ON "journal_entries"("company_id", "source_type", "source_id");

CREATE TABLE IF NOT EXISTS "journal_entry_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "journal_entry_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL DEFAULT 1,
    "description" TEXT,
    "debit" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "original_amount" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "exchange_rate" DOUBLE PRECISION NOT NULL DEFAULT 4100,
    "partner_type" TEXT,
    "partner_name" TEXT,
    "tax_code" TEXT,
    CONSTRAINT "journal_entry_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "journal_entry_lines_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "journal_entry_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "journal_entry_lines_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "journal_entry_lines_company_id_account_id_idx" ON "journal_entry_lines"("company_id", "account_id");
CREATE INDEX IF NOT EXISTS "journal_entry_lines_journal_entry_id_idx" ON "journal_entry_lines"("journal_entry_id");

CREATE TABLE IF NOT EXISTS "posting_rules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "trigger_event" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_km" TEXT,
    "debit_account_code" TEXT NOT NULL,
    "credit_account_code" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "requires_review" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "posting_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "posting_rules_company_id_trigger_event_key" UNIQUE ("company_id", "trigger_event"),
    CONSTRAINT "posting_rules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "bank_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "account_number" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "ledger_account_id" UUID NOT NULL,
    "opening_balance" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bank_accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bank_accounts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "bank_accounts_ledger_account_id_fkey" FOREIGN KEY ("ledger_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "bank_accounts_company_id_is_active_idx" ON "bank_accounts"("company_id", "is_active");

CREATE TABLE IF NOT EXISTS "bank_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "bank_account_id" UUID NOT NULL,
    "tx_date" TIMESTAMP(3) NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "amount" DECIMAL(18, 2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'UNMATCHED',
    "matched_journal_entry_id" UUID,
    "matched_at" TIMESTAMP(3),
    "matched_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bank_transactions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bank_transactions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "bank_transactions_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "bank_transactions_company_id_bank_account_id_status_idx" ON "bank_transactions"("company_id", "bank_account_id", "status");

CREATE TABLE IF NOT EXISTS "supplier_bills" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "bill_number" TEXT NOT NULL,
    "supplier_name" TEXT NOT NULL,
    "supplier_phone" TEXT,
    "bill_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_date" TIMESTAMP(3),
    "category" TEXT NOT NULL DEFAULT 'EXPENSE',
    "expense_account_id" UUID NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "subtotal" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "paid_amount" DECIMAL(18, 2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "journal_entry_id" UUID,
    "notes" TEXT,
    "created_by_id" UUID,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "supplier_bills_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "supplier_bills_company_id_bill_number_key" UNIQUE ("company_id", "bill_number"),
    CONSTRAINT "supplier_bills_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "supplier_bills_expense_account_id_fkey" FOREIGN KEY ("expense_account_id") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "supplier_bills_company_id_status_bill_date_idx" ON "supplier_bills"("company_id", "status", "bill_date");

CREATE TABLE IF NOT EXISTS "accounting_audit_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "actor_id" UUID,
    "actor_name" TEXT,
    "details" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_audit_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_audit_events_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "accounting_audit_events_company_id_created_at_idx" ON "accounting_audit_events"("company_id", "created_at");
