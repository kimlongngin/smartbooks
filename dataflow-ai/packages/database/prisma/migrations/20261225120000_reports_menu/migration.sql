-- QuickBooks-style Reports menu: memorized, commented and scheduled reports, budgets/forecasts, company mail account.

CREATE TABLE "memorized_reports" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "group_name" TEXT,
    "report_key" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" UUID,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "memorized_reports_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "memorized_reports_company_id_group_name_idx" ON "memorized_reports"("company_id", "group_name");

CREATE TABLE "commented_reports" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "report_key" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "snapshot" JSONB NOT NULL,
    "comments" JSONB NOT NULL DEFAULT '[]',
    "created_by_id" UUID,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "commented_reports_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "commented_reports_company_id_created_at_idx" ON "commented_reports"("company_id", "created_at");

CREATE TABLE "scheduled_reports" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "reports" JSONB NOT NULL,
    "frequency" TEXT NOT NULL DEFAULT 'WEEKLY',
    "day_of_week" INTEGER,
    "day_of_month" INTEGER,
    "hour" INTEGER NOT NULL DEFAULT 8,
    "format" TEXT NOT NULL DEFAULT 'PDF',
    "recipients" JSONB NOT NULL DEFAULT '[]',
    "in_app" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMP(3) NOT NULL,
    "last_run_at" TIMESTAMP(3),
    "last_status" TEXT,
    "last_error" TEXT,
    "created_by_id" UUID,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "scheduled_reports_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "scheduled_reports_active_next_run_at_idx" ON "scheduled_reports"("active", "next_run_at");
CREATE INDEX "scheduled_reports_company_id_idx" ON "scheduled_reports"("company_id");

CREATE TABLE "budgets" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "fiscal_year" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'BUDGET',
    "notes" TEXT,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "budgets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "budgets_company_id_kind_fiscal_year_name_key" ON "budgets"("company_id", "kind", "fiscal_year", "name");

CREATE TABLE "budget_lines" (
    "id" UUID NOT NULL,
    "budget_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "amounts" JSONB NOT NULL DEFAULT '[]',
    CONSTRAINT "budget_lines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "budget_lines_budget_id_account_id_key" ON "budget_lines"("budget_id", "account_id");
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_budget_id_fkey" FOREIGN KEY ("budget_id") REFERENCES "budgets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "company_mail_settings" (
    "company_id" UUID NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL DEFAULT 587,
    "secure" BOOLEAN NOT NULL DEFAULT false,
    "username" TEXT NOT NULL,
    "password_enc" TEXT NOT NULL,
    "from_name" TEXT,
    "from_email" TEXT NOT NULL,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "company_mail_settings_pkey" PRIMARY KEY ("company_id")
);
