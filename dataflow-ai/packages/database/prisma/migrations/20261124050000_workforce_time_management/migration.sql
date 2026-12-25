-- Workforce Time Management (Shifts, Holidays, Immutable Punches, Daily Summaries, Exceptions, Overtime, Imports)

CREATE TABLE IF NOT EXISTS "work_shifts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "shift_type" TEXT NOT NULL DEFAULT 'STANDARD',
  "start_time" TEXT NOT NULL DEFAULT '08:00',
  "end_time" TEXT NOT NULL DEFAULT '17:00',
  "is_overnight" BOOLEAN NOT NULL DEFAULT false,
  "break_minutes" INTEGER NOT NULL DEFAULT 60,
  "grace_late_minutes" INTEGER NOT NULL DEFAULT 15,
  "weekly_rest_days" JSONB NOT NULL DEFAULT '["SUN"]',
  "department_id" UUID,
  "branch_id" UUID,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "work_shifts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "work_shifts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "work_shifts_company_id_code_key" ON "work_shifts"("company_id", "code");
CREATE INDEX IF NOT EXISTS "work_shifts_company_id_is_active_idx" ON "work_shifts"("company_id", "is_active");

CREATE TABLE IF NOT EXISTS "employee_shift_assignments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "shift_id" UUID NOT NULL,
  "effective_from" TIMESTAMP(3) NOT NULL,
  "effective_to" TIMESTAMP(3),
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_shift_assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "employee_shift_assignments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "employee_shift_assignments_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "employee_shift_assignments_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "work_shifts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "employee_shift_assignments_company_id_employee_id_effective_from_idx" ON "employee_shift_assignments"("company_id", "employee_id", "effective_from");

CREATE TABLE IF NOT EXISTS "public_holidays" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "holiday_date" TIMESTAMP(3) NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "is_paid" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "public_holidays_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "public_holidays_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "public_holidays_company_id_holiday_date_key" ON "public_holidays"("company_id", "holiday_date");

CREATE TABLE IF NOT EXISTS "attendance_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "branch_id" UUID,
  "shift_id" UUID,
  "work_date" TIMESTAMP(3) NOT NULL,
  "event_type" TEXT NOT NULL,
  "server_timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "source" TEXT NOT NULL DEFAULT 'WEB_SELF_SERVICE',
  "device_ref" TEXT,
  "idempotency_key" TEXT NOT NULL,
  "recorded_by_id" UUID,
  "recorded_by_name" TEXT,
  "notes" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "attendance_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "attendance_events_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "attendance_events_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_events_company_id_idempotency_key_key" ON "attendance_events"("company_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "attendance_events_company_id_employee_id_work_date_idx" ON "attendance_events"("company_id", "employee_id", "work_date");

CREATE TABLE IF NOT EXISTS "attendance_daily_summaries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "shift_id" UUID,
  "work_date" TIMESTAMP(3) NOT NULL,
  "first_check_in" TIMESTAMP(3),
  "last_check_out" TIMESTAMP(3),
  "scheduled_hours" DOUBLE PRECISION NOT NULL DEFAULT 8,
  "actual_hours" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "break_deducted_minutes" INTEGER NOT NULL DEFAULT 0,
  "payable_hours" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "late_minutes" INTEGER NOT NULL DEFAULT 0,
  "early_departure_minutes" INTEGER NOT NULL DEFAULT 0,
  "overtime_candidate_hrs" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "approved_overtime_hrs" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "is_holiday_work" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'PRESENT',
  "approval_status" TEXT NOT NULL DEFAULT 'PENDING',
  "approved_by_id" UUID,
  "approved_by_name" TEXT,
  "approved_at" TIMESTAMP(3),
  "payroll_run_id" UUID,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "attendance_daily_summaries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "attendance_daily_summaries_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "attendance_daily_summaries_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "attendance_daily_summaries_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "work_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_daily_summaries_company_id_employee_id_work_date_key" ON "attendance_daily_summaries"("company_id", "employee_id", "work_date");
CREATE INDEX IF NOT EXISTS "attendance_daily_summaries_company_id_work_date_status_idx" ON "attendance_daily_summaries"("company_id", "work_date", "status");

CREATE TABLE IF NOT EXISTS "attendance_exceptions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "work_date" TIMESTAMP(3) NOT NULL,
  "exception_type" TEXT NOT NULL,
  "requested_check_in" TIMESTAMP(3),
  "requested_check_out" TIMESTAMP(3),
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "submitted_by_id" UUID,
  "submitted_by_name" TEXT,
  "reviewed_by_id" UUID,
  "reviewed_by_name" TEXT,
  "reviewer_comment" TEXT,
  "reviewed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "attendance_exceptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "attendance_exceptions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "attendance_exceptions_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "attendance_exceptions_company_id_status_work_date_idx" ON "attendance_exceptions"("company_id", "status", "work_date");

CREATE TABLE IF NOT EXISTS "overtime_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "work_date" TIMESTAMP(3) NOT NULL,
  "classification" TEXT NOT NULL DEFAULT 'NORMAL_OT',
  "requested_hours" DOUBLE PRECISION NOT NULL,
  "approved_hours" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "multiplier" DOUBLE PRECISION NOT NULL DEFAULT 1.5,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "submitted_by_id" UUID,
  "approved_by_id" UUID,
  "approved_by_name" TEXT,
  "verified_by_id" UUID,
  "verified_by_name" TEXT,
  "payroll_run_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "overtime_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "overtime_requests_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "overtime_requests_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "overtime_requests_company_id_status_work_date_idx" ON "overtime_requests"("company_id", "status", "work_date");

CREATE TABLE IF NOT EXISTS "attendance_import_jobs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "file_name" TEXT NOT NULL,
  "total_rows" INTEGER NOT NULL DEFAULT 0,
  "imported_rows" INTEGER NOT NULL DEFAULT 0,
  "skipped_rows" INTEGER NOT NULL DEFAULT 0,
  "error_rows" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'COMPLETED',
  "errors_json" JSONB NOT NULL DEFAULT '[]',
  "uploaded_by_id" UUID,
  "uploaded_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "attendance_import_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "attendance_import_jobs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "attendance_import_jobs_company_id_created_at_idx" ON "attendance_import_jobs"("company_id", "created_at");
