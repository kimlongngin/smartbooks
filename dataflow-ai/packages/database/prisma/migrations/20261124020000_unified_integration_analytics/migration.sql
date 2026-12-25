-- Unified Business Integration, Commission Ledger, Payroll Adjustments & Analytics Star-Schema

CREATE TABLE IF NOT EXISTS "integration_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "event_type" TEXT NOT NULL,
  "event_version" TEXT NOT NULL DEFAULT '1.0',
  "idempotency_key" TEXT NOT NULL,
  "source_module" TEXT NOT NULL,
  "source_entity_type" TEXT NOT NULL,
  "source_entity_id" TEXT NOT NULL,
  "target_module" TEXT NOT NULL,
  "payload" JSONB NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 3,
  "last_error" TEXT,
  "result_summary" JSONB,
  "processed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "integration_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "integration_events_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "integration_events_company_id_idempotency_key_key" ON "integration_events"("company_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "integration_events_company_id_event_type_status_idx" ON "integration_events"("company_id", "event_type", "status");
CREATE INDEX IF NOT EXISTS "integration_events_company_id_created_at_idx" ON "integration_events"("company_id", "created_at");

CREATE TABLE IF NOT EXISTS "automation_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "rule_key" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "trigger_event" TEXT NOT NULL,
  "source_module" TEXT NOT NULL,
  "target_module" TEXT NOT NULL,
  "action_type" TEXT NOT NULL,
  "is_enabled" BOOLEAN NOT NULL DEFAULT true,
  "schedule_cron" TEXT,
  "last_executed_at" TIMESTAMP(3),
  "next_scheduled_at" TIMESTAMP(3),
  "last_status" TEXT,
  "last_result" JSONB,
  "last_error" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "automation_rules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "automation_rules_company_id_rule_key_key" ON "automation_rules"("company_id", "rule_key");
CREATE INDEX IF NOT EXISTS "automation_rules_company_id_trigger_event_is_enabled_idx" ON "automation_rules"("company_id", "trigger_event", "is_enabled");

CREATE TABLE IF NOT EXISTS "commission_policies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "calc_type" TEXT NOT NULL DEFAULT 'PERCENTAGE',
  "rate_pct" DECIMAL(8,4) NOT NULL DEFAULT 5,
  "fixed_amount_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "trigger_basis" TEXT NOT NULL DEFAULT 'VERIFIED_SALE',
  "eligible_category" TEXT,
  "requires_approval" BOOLEAN NOT NULL DEFAULT false,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commission_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "commission_policies_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "commission_policies_company_id_is_active_idx" ON "commission_policies"("company_id", "is_active");

CREATE TABLE IF NOT EXISTS "sales_commission_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "policy_id" UUID NOT NULL,
  "sales_order_id" UUID NOT NULL,
  "period_key" TEXT NOT NULL,
  "sale_amount_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "commission_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'APPROVED',
  "payroll_run_id" UUID,
  "reversal_of_id" UUID,
  "idempotency_key" TEXT NOT NULL,
  "notes" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_commission_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_commission_entries_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sales_commission_entries_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "commission_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "sales_commission_entries_company_id_idempotency_key_key" ON "sales_commission_entries"("company_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "sales_commission_entries_company_id_employee_id_period_key_status_idx" ON "sales_commission_entries"("company_id", "employee_id", "period_key", "status");
CREATE INDEX IF NOT EXISTS "sales_commission_entries_company_id_sales_order_id_idx" ON "sales_commission_entries"("company_id", "sales_order_id");

CREATE TABLE IF NOT EXISTS "payroll_adjustments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "period_key" TEXT NOT NULL,
  "adjustment_type" TEXT NOT NULL,
  "amount_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "is_taxable" BOOLEAN NOT NULL DEFAULT false,
  "source_module" TEXT NOT NULL DEFAULT 'SMART_FORMS',
  "source_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'APPROVED',
  "payroll_run_id" UUID,
  "idempotency_key" TEXT NOT NULL,
  "approved_by_name" TEXT,
  "notes" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payroll_adjustments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_adjustments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_adjustments_company_id_idempotency_key_key" ON "payroll_adjustments"("company_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "payroll_adjustments_company_id_employee_id_period_key_status_idx" ON "payroll_adjustments"("company_id", "employee_id", "period_key", "status");

CREATE TABLE IF NOT EXISTS "analytics_fact_payroll" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "payroll_run_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "employee_code" TEXT NOT NULL,
  "employee_name" TEXT NOT NULL,
  "department" TEXT NOT NULL,
  "branch" TEXT NOT NULL DEFAULT 'Main Branch',
  "period_key" TEXT NOT NULL,
  "run_status" TEXT NOT NULL,
  "payment_status" TEXT NOT NULL,
  "base_salary_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "overtime_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "commissions_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "reimbursements_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "unpaid_leave_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "gross_salary_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "tax_on_salary_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "employee_nssf_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "employer_nssf_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "total_employer_cost_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "net_salary_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "gl_reconciled" BOOLEAN NOT NULL DEFAULT false,
  "refreshed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "analytics_fact_payroll_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "analytics_fact_payroll_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "analytics_fact_payroll_company_id_payroll_run_id_employee_id_key" ON "analytics_fact_payroll"("company_id", "payroll_run_id", "employee_id");
CREATE INDEX IF NOT EXISTS "analytics_fact_payroll_company_id_period_key_department_idx" ON "analytics_fact_payroll"("company_id", "period_key", "department");

CREATE TABLE IF NOT EXISTS "analytics_refresh_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "trigger_event" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SUCCESS',
  "rows_synced" INTEGER NOT NULL DEFAULT 0,
  "duration_ms" INTEGER NOT NULL DEFAULT 0,
  "error_message" TEXT,
  "refreshed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "analytics_refresh_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "analytics_refresh_logs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "analytics_refresh_logs_company_id_refreshed_at_idx" ON "analytics_refresh_logs"("company_id", "refreshed_at");
