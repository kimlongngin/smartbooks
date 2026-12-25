-- Short courses: catalogue, classes (intakes), students, enrolments with installments, payments,

-- sessions & QR attendance, certificates, Telegram alerts. Payment proofs can belong to an enrolment.

ALTER TABLE "app"."sales_payment_proofs" ALTER COLUMN "order_id" DROP NOT NULL;

ALTER TABLE "app"."sales_payment_proofs" ADD COLUMN IF NOT EXISTS "enrollment_id" UUID;

CREATE TABLE IF NOT EXISTS "app"."short_courses" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "title_km" TEXT,
    "category" TEXT,
    "description" TEXT,
    "description_km" TEXT,
    "poster_url" TEXT,
    "certificate_enabled" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "legacy_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "short_courses_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "app"."course_classes" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "start_date" TIMESTAMPTZ(6),
    "end_date" TIMESTAMPTZ(6),
    "schedule" TEXT,
    "teacher_name" TEXT,
    "location" TEXT,
    "capacity" INTEGER,
    "price" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "early_bird_price" DOUBLE PRECISION,
    "early_bird_until" TIMESTAMPTZ(6),
    "installment_plan" JSONB,
    "page_views" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "course_classes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "app"."trainees" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "phone_key" TEXT NOT NULL,
    "telegram" TEXT,
    "gender" TEXT,
    "guardian_name" TEXT,
    "guardian_phone" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "trainees_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "app"."course_enrollments" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "trainee_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
    "source" TEXT NOT NULL DEFAULT 'STAFF',
    "is_minor" BOOLEAN NOT NULL DEFAULT false,
    "experience_level" TEXT,
    "experience" TEXT,
    "list_price" DOUBLE PRECISION NOT NULL,
    "discount_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "discount_reason" TEXT,
    "total" DOUBLE PRECISION NOT NULL,
    "paid_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "payment_status" TEXT NOT NULL DEFAULT 'UNPAID',
    "pay_plan" TEXT NOT NULL DEFAULT 'FULL',
    "installments" JSONB NOT NULL,
    "payment_link_token" TEXT,
    "payment_claimed_at" TIMESTAMPTZ(6),
    "payment_claim_note" TEXT,
    "registration_document_id" UUID,
    "certificate_no" TEXT,
    "certificate_token" TEXT,
    "certificate_issued_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "course_enrollments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "app"."enrollment_payments" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "receipt_document_id" UUID,
    "recorded_by_name" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enrollment_payments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "app"."course_sessions" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "title" TEXT,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "checkin_secret" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "app"."session_attendance" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'QR',
    "checked_in_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "session_attendance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "app"."education_settings" (
    "company_id" UUID NOT NULL,
    "telegram_bot_token_enc" TEXT,
    "telegram_chat_id" TEXT,
    "notify_registrations" BOOLEAN NOT NULL DEFAULT true,
    "notify_payment_claims" BOOLEAN NOT NULL DEFAULT true,
    "last_telegram_error" TEXT,
    "cert_min_attendance_pct" INTEGER NOT NULL DEFAULT 80,
    "cert_require_full_payment" BOOLEAN NOT NULL DEFAULT true,
    "cert_signatory_name" TEXT,
    "cert_signatory_title" TEXT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "education_settings_pkey" PRIMARY KEY ("company_id")
);

CREATE INDEX IF NOT EXISTS "short_courses_company_id_is_active_idx" ON "app"."short_courses"("company_id", "is_active");

CREATE UNIQUE INDEX IF NOT EXISTS "course_classes_slug_key" ON "app"."course_classes"("slug");

CREATE INDEX IF NOT EXISTS "course_classes_company_id_status_idx" ON "app"."course_classes"("company_id", "status");

CREATE INDEX IF NOT EXISTS "course_classes_course_id_idx" ON "app"."course_classes"("course_id");

CREATE UNIQUE INDEX IF NOT EXISTS "trainees_company_id_phone_key_key" ON "app"."trainees"("company_id", "phone_key");

CREATE UNIQUE INDEX IF NOT EXISTS "trainees_company_id_code_key" ON "app"."trainees"("company_id", "code");

CREATE UNIQUE INDEX IF NOT EXISTS "course_enrollments_payment_link_token_key" ON "app"."course_enrollments"("payment_link_token");

CREATE UNIQUE INDEX IF NOT EXISTS "course_enrollments_certificate_token_key" ON "app"."course_enrollments"("certificate_token");

CREATE INDEX IF NOT EXISTS "course_enrollments_company_id_status_idx" ON "app"."course_enrollments"("company_id", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "course_enrollments_class_id_trainee_id_key" ON "app"."course_enrollments"("class_id", "trainee_id");

CREATE INDEX IF NOT EXISTS "enrollment_payments_enrollment_id_idx" ON "app"."enrollment_payments"("enrollment_id");

CREATE UNIQUE INDEX IF NOT EXISTS "course_sessions_class_id_seq_key" ON "app"."course_sessions"("class_id", "seq");

CREATE UNIQUE INDEX IF NOT EXISTS "session_attendance_session_id_enrollment_id_key" ON "app"."session_attendance"("session_id", "enrollment_id");

CREATE INDEX IF NOT EXISTS "sales_payment_proofs_company_id_enrollment_id_idx" ON "app"."sales_payment_proofs"("company_id", "enrollment_id");

DO $$ BEGIN
  ALTER TABLE "app"."sales_payment_proofs" ADD CONSTRAINT "sales_payment_proofs_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "app"."course_enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "app"."course_classes" ADD CONSTRAINT "course_classes_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "app"."short_courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "app"."course_enrollments" ADD CONSTRAINT "course_enrollments_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "app"."course_classes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "app"."course_enrollments" ADD CONSTRAINT "course_enrollments_trainee_id_fkey" FOREIGN KEY ("trainee_id") REFERENCES "app"."trainees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "app"."enrollment_payments" ADD CONSTRAINT "enrollment_payments_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "app"."course_enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "app"."course_sessions" ADD CONSTRAINT "course_sessions_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "app"."course_classes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "app"."session_attendance" ADD CONSTRAINT "session_attendance_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "app"."course_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "app"."session_attendance" ADD CONSTRAINT "session_attendance_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "app"."course_enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
