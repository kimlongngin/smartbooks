-- HR Organization Setup & Master Data Management (Safe, Non-Destructive Migration)

CREATE TABLE IF NOT EXISTS "hr_cost_centers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "gl_account_code" TEXT DEFAULT '6100',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hr_cost_centers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hr_cost_centers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "hr_cost_centers_company_id_code_key" ON "hr_cost_centers"("company_id", "code");
CREATE INDEX IF NOT EXISTS "hr_cost_centers_company_id_is_active_idx" ON "hr_cost_centers"("company_id", "is_active");

CREATE TABLE IF NOT EXISTS "hr_departments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "description" TEXT,
  "parent_department_id" UUID,
  "manager_employee_id" UUID,
  "cost_center_id" UUID,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hr_departments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hr_departments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "hr_departments_cost_center_id_fkey" FOREIGN KEY ("cost_center_id") REFERENCES "hr_cost_centers"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "hr_departments_company_id_code_key" ON "hr_departments"("company_id", "code");
CREATE INDEX IF NOT EXISTS "hr_departments_company_id_is_active_idx" ON "hr_departments"("company_id", "is_active");

CREATE TABLE IF NOT EXISTS "hr_salary_grades" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "min_salary_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "mid_salary_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "max_salary_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hr_salary_grades_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hr_salary_grades_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "hr_salary_grades_company_id_code_key" ON "hr_salary_grades"("company_id", "code");
CREATE INDEX IF NOT EXISTS "hr_salary_grades_company_id_is_active_idx" ON "hr_salary_grades"("company_id", "is_active");

CREATE TABLE IF NOT EXISTS "hr_positions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "title_km" TEXT,
  "description" TEXT,
  "salary_grade_id" UUID,
  "allowed_department_ids" JSONB NOT NULL DEFAULT '[]',
  "reports_to_position_id" UUID,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hr_positions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hr_positions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "hr_positions_salary_grade_id_fkey" FOREIGN KEY ("salary_grade_id") REFERENCES "hr_salary_grades"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "hr_positions_company_id_code_key" ON "hr_positions"("company_id", "code");
CREATE INDEX IF NOT EXISTS "hr_positions_company_id_is_active_idx" ON "hr_positions"("company_id", "is_active");

CREATE TABLE IF NOT EXISTS "hr_work_schedules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "working_days_per_month" INTEGER NOT NULL DEFAULT 26,
  "working_hours_per_day" DOUBLE PRECISION NOT NULL DEFAULT 8,
  "overtime_normal_rate" DOUBLE PRECISION NOT NULL DEFAULT 1.5,
  "overtime_holiday_rate" DOUBLE PRECISION NOT NULL DEFAULT 2.0,
  "work_days_json" JSONB NOT NULL DEFAULT '["MON","TUE","WED","THU","FRI","SAT"]',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hr_work_schedules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hr_work_schedules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "hr_work_schedules_company_id_code_key" ON "hr_work_schedules"("company_id", "code");

CREATE TABLE IF NOT EXISTS "hr_leave_policies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "leave_type" TEXT NOT NULL DEFAULT 'ANNUAL',
  "annual_entitlement_days" DOUBLE PRECISION NOT NULL DEFAULT 18,
  "carry_over_max_days" DOUBLE PRECISION NOT NULL DEFAULT 5,
  "is_paid" BOOLEAN NOT NULL DEFAULT true,
  "requires_approval" BOOLEAN NOT NULL DEFAULT true,
  "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hr_leave_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hr_leave_policies_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "hr_leave_policies_company_id_code_key" ON "hr_leave_policies"("company_id", "code");

CREATE TABLE IF NOT EXISTS "hr_employee_assignments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "change_type" TEXT NOT NULL DEFAULT 'HIRE',
  "department_id" UUID,
  "department_name" TEXT NOT NULL,
  "position_id" UUID,
  "position_title" TEXT NOT NULL,
  "branch_id" UUID,
  "branch_name" TEXT,
  "manager_id" UUID,
  "salary_grade_id" UUID,
  "cost_center_id" UUID,
  "base_salary_usd" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "effective_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "end_date" TIMESTAMP(3),
  "notes" TEXT,
  "created_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hr_employee_assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hr_employee_assignments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "hr_employee_assignments_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "hr_employee_assignments_company_id_employee_id_effective_date_idx" ON "hr_employee_assignments"("company_id", "employee_id", "effective_date");

-- Add optional master-data foreign key columns to existing employees table (preserving legacy department & position text)
ALTER TABLE "employees"
  ADD COLUMN IF NOT EXISTS "department_id" UUID,
  ADD COLUMN IF NOT EXISTS "position_id" UUID,
  ADD COLUMN IF NOT EXISTS "branch_id" UUID,
  ADD COLUMN IF NOT EXISTS "manager_id" UUID,
  ADD COLUMN IF NOT EXISTS "salary_grade_id" UUID,
  ADD COLUMN IF NOT EXISTS "work_schedule_id" UUID,
  ADD COLUMN IF NOT EXISTS "cost_center_id" UUID;

DO $$ BEGIN
  ALTER TABLE "employees" ADD CONSTRAINT "employees_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "hr_departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employees" ADD CONSTRAINT "employees_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "hr_positions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Safely backfill existing free-text employee departments into hr_departments (without altering original strings)
INSERT INTO "hr_departments" ("company_id", "code", "name", "is_active")
SELECT DISTINCT
  e."company_id",
  UPPER(LEFT(REGEXP_REPLACE(TRIM(e."department"), '[^A-Za-z0-9]+', '_', 'g'), 18)),
  TRIM(e."department"),
  true
FROM "employees" e
WHERE TRIM(COALESCE(e."department", '')) <> ''
ON CONFLICT ("company_id", "code") DO NOTHING;

UPDATE "employees" e
SET "department_id" = d."id"
FROM "hr_departments" d
WHERE d."company_id" = e."company_id"
  AND LOWER(d."name") = LOWER(TRIM(e."department"))
  AND e."department_id" IS NULL;

-- Safely backfill existing free-text employee positions into hr_positions
INSERT INTO "hr_positions" ("company_id", "code", "title", "is_active")
SELECT DISTINCT
  e."company_id",
  UPPER(LEFT(REGEXP_REPLACE(TRIM(e."position"), '[^A-Za-z0-9]+', '_', 'g'), 18)),
  TRIM(e."position"),
  true
FROM "employees" e
WHERE TRIM(COALESCE(e."position", '')) <> ''
ON CONFLICT ("company_id", "code") DO NOTHING;

UPDATE "employees" e
SET "position_id" = p."id"
FROM "hr_positions" p
WHERE p."company_id" = e."company_id"
  AND LOWER(p."title") = LOWER(TRIM(e."position"))
  AND e."position_id" IS NULL;
