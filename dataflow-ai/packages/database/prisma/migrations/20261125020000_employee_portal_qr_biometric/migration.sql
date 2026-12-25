-- Employee Self-Service Portal, Action Permissions, Seat Classes, Rotating QR Attendance & Biometric Device Adapter

ALTER TABLE "app"."company_members"
  ADD COLUMN IF NOT EXISTS "seat_class" TEXT NOT NULL DEFAULT 'BUSINESS',
  ADD COLUMN IF NOT EXISTS "action_permissions" JSONB;

CREATE INDEX IF NOT EXISTS "company_members_company_id_status_seat_class_idx"
  ON "app"."company_members"("company_id", "status", "seat_class");

CREATE TABLE IF NOT EXISTS "app"."employee_user_links" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "user_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "seat_class" TEXT NOT NULL DEFAULT 'EMPLOYEE_SELF_SERVICE',
  "activation_token_hash" TEXT,
  "activation_expires_at" TIMESTAMPTZ(6),
  "activated_at" TIMESTAMPTZ(6),
  "offboarded_at" TIMESTAMPTZ(6),
  "linked_by_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_user_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "employee_user_links_company_id_employee_id_key"
  ON "app"."employee_user_links"("company_id", "employee_id");
CREATE UNIQUE INDEX IF NOT EXISTS "employee_user_links_activation_token_hash_key"
  ON "app"."employee_user_links"("activation_token_hash");
CREATE INDEX IF NOT EXISTS "employee_user_links_company_id_user_id_idx"
  ON "app"."employee_user_links"("company_id", "user_id");
CREATE INDEX IF NOT EXISTS "employee_user_links_company_id_status_idx"
  ON "app"."employee_user_links"("company_id", "status");

CREATE TABLE IF NOT EXISTS "app"."attendance_qr_sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "branch_id" UUID,
  "label" TEXT NOT NULL,
  "secret_key" TEXT NOT NULL,
  "rotation_seconds" INTEGER NOT NULL DEFAULT 60,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "expires_at" TIMESTAMPTZ(6),
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "attendance_qr_sessions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "attendance_qr_sessions_company_id_is_active_idx"
  ON "app"."attendance_qr_sessions"("company_id", "is_active");

CREATE TABLE IF NOT EXISTS "app"."attendance_devices" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "branch_id" UUID,
  "device_code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "vendor" TEXT NOT NULL DEFAULT 'GENERIC_WEBHOOK',
  "model" TEXT,
  "connection_mode" TEXT NOT NULL DEFAULT 'CLOUD_WEBHOOK',
  "api_secret_hash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "privacy_notice_accepted" BOOLEAN NOT NULL DEFAULT false,
  "last_sync_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "attendance_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "attendance_devices_company_id_device_code_key"
  ON "app"."attendance_devices"("company_id", "device_code");
CREATE INDEX IF NOT EXISTS "attendance_devices_company_id_status_idx"
  ON "app"."attendance_devices"("company_id", "status");

CREATE TABLE IF NOT EXISTS "app"."attendance_device_employee_mappings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "device_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "vendor_employee_ref" TEXT NOT NULL,
  "consent_recorded_at" TIMESTAMPTZ(6),
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "attendance_device_employee_mappings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "attendance_device_employee_mappings_device_id_fkey"
    FOREIGN KEY ("device_id") REFERENCES "app"."attendance_devices"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "attendance_device_employee_mappings_device_id_vendor_employee_ref_key"
  ON "app"."attendance_device_employee_mappings"("device_id", "vendor_employee_ref");
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_device_employee_mappings_device_id_employee_id_key"
  ON "app"."attendance_device_employee_mappings"("device_id", "employee_id");
CREATE INDEX IF NOT EXISTS "attendance_device_employee_mappings_company_id_employee_id_idx"
  ON "app"."attendance_device_employee_mappings"("company_id", "employee_id");

CREATE TABLE IF NOT EXISTS "app"."employee_access_audit_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "employee_id" UUID,
  "user_id" UUID,
  "action" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'ESS_PORTAL',
  "details" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_access_audit_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "employee_access_audit_events_company_id_created_at_idx"
  ON "app"."employee_access_audit_events"("company_id", "created_at");
CREATE INDEX IF NOT EXISTS "employee_access_audit_events_company_id_employee_id_idx"
  ON "app"."employee_access_audit_events"("company_id", "employee_id");
