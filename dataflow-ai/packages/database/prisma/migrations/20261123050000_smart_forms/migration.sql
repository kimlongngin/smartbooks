-- Nexora Smart Forms: Metadata-Driven Form Engine, Approvals, RBAC & Idempotent ETL Analytics

ALTER TABLE "usage_counters" ADD COLUMN IF NOT EXISTS "form_submissions_count" INTEGER NOT NULL DEFAULT 0;

CREATE TYPE "SmartFormStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "SmartFormSubmissionStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'ARCHIVED');
CREATE TYPE "SmartFormRole" AS ENUM ('FORM_OWNER', 'FORM_DESIGNER', 'DATA_ENTRY', 'REVIEWER', 'DASHBOARD_VIEWER', 'WORKSPACE_ADMIN');

CREATE TABLE "forms" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_km" TEXT,
    "description" TEXT,
    "description_km" TEXT,
    "category" TEXT NOT NULL DEFAULT 'General',
    "status" "SmartFormStatus" NOT NULL DEFAULT 'DRAFT',
    "current_version_id" UUID,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "draft_schema" JSONB NOT NULL DEFAULT '[]',
    "draft_rules" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "forms_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "form_versions" (
    "id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "schema" JSONB NOT NULL DEFAULT '[]',
    "rules" JSONB NOT NULL DEFAULT '[]',
    "reporting_spec" JSONB NOT NULL DEFAULT '{}',
    "changelog" TEXT,
    "published_by_id" UUID NOT NULL,
    "published_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "form_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "form_fields" (
    "id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "version_id" UUID,
    "field_key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "label_km" TEXT,
    "description" TEXT,
    "field_type" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "default_value" JSONB,
    "options" JSONB NOT NULL DEFAULT '[]',
    "validation" JSONB NOT NULL DEFAULT '{}',
    "conditional_logic" JSONB NOT NULL DEFAULT '{}',
    "calculation_formula" TEXT,
    "lookup_dataset_id" UUID,
    "lookup_field" TEXT,
    "is_dimension" BOOLEAN NOT NULL DEFAULT false,
    "is_measure" BOOLEAN NOT NULL DEFAULT false,
    "section_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "form_fields_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "form_submissions" (
    "id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "submitted_by_id" UUID,
    "submitter_name" TEXT,
    "status" "SmartFormSubmissionStatus" NOT NULL DEFAULT 'DRAFT',
    "values" JSONB NOT NULL DEFAULT '{}',
    "computed_values" JSONB NOT NULL DEFAULT '{}',
    "current_step_order" INTEGER NOT NULL DEFAULT 0,
    "etl_synced_at" TIMESTAMP(3),
    "etl_sync_hash" TEXT,
    "submitted_at" TIMESTAMP(3),
    "approved_at" TIMESTAMP(3),
    "rejected_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "form_submissions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "form_attachments" (
    "id" UUID NOT NULL,
    "submission_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "field_key" TEXT NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage_path" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "form_attachments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "form_approval_steps" (
    "id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "step_order" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "approver_role" "SmartFormRole" NOT NULL DEFAULT 'REVIEWER',
    "approver_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "form_approval_steps_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "form_approval_actions" (
    "id" UUID NOT NULL,
    "submission_id" UUID NOT NULL,
    "step_id" UUID,
    "actor_id" UUID NOT NULL,
    "actor_name" TEXT,
    "action" TEXT NOT NULL,
    "comment" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "form_approval_actions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "form_permissions" (
    "id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "user_id" UUID,
    "role" "SmartFormRole" NOT NULL,
    "can_create" BOOLEAN NOT NULL DEFAULT false,
    "can_edit" BOOLEAN NOT NULL DEFAULT false,
    "can_submit" BOOLEAN NOT NULL DEFAULT true,
    "can_approve" BOOLEAN NOT NULL DEFAULT false,
    "can_export" BOOLEAN NOT NULL DEFAULT false,
    "can_view" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "form_permissions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "form_dashboard_mappings" (
    "id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "dashboard_id" UUID,
    "title" TEXT NOT NULL,
    "dimensions" JSONB NOT NULL DEFAULT '[]',
    "measures" JSONB NOT NULL DEFAULT '[]',
    "date_field_key" TEXT,
    "kpis" JSONB NOT NULL DEFAULT '[]',
    "charts" JSONB NOT NULL DEFAULT '[]',
    "auto_refresh" BOOLEAN NOT NULL DEFAULT true,
    "last_synced_at" TIMESTAMP(3),
    "synced_row_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "form_dashboard_mappings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "form_analytical_rows" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "submission_id" UUID NOT NULL,
    "record_date" TIMESTAMP(3) NOT NULL,
    "dimensions" JSONB NOT NULL DEFAULT '{}',
    "measures" JSONB NOT NULL DEFAULT '{}',
    "sync_hash" TEXT NOT NULL,
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "form_analytical_rows_pkey" PRIMARY KEY ("id")
);

-- Unique Constraints & Indexes
CREATE UNIQUE INDEX "forms_company_id_slug_key" ON "forms"("company_id", "slug");
CREATE INDEX "forms_company_id_status_idx" ON "forms"("company_id", "status");
CREATE INDEX "forms_company_id_updated_at_idx" ON "forms"("company_id", "updated_at");

CREATE UNIQUE INDEX "form_versions_form_id_version_key" ON "form_versions"("form_id", "version");
CREATE INDEX "form_versions_form_id_published_at_idx" ON "form_versions"("form_id", "published_at");

CREATE INDEX "form_fields_form_id_version_id_position_idx" ON "form_fields"("form_id", "version_id", "position");

CREATE INDEX "form_submissions_company_id_form_id_status_idx" ON "form_submissions"("company_id", "form_id", "status");
CREATE INDEX "form_submissions_company_id_created_at_idx" ON "form_submissions"("company_id", "created_at");
CREATE INDEX "form_submissions_form_id_status_submitted_at_idx" ON "form_submissions"("form_id", "status", "submitted_at");

CREATE INDEX "form_attachments_submission_id_idx" ON "form_attachments"("submission_id");
CREATE INDEX "form_attachments_company_id_created_at_idx" ON "form_attachments"("company_id", "created_at");

CREATE UNIQUE INDEX "form_approval_steps_form_id_step_order_key" ON "form_approval_steps"("form_id", "step_order");
CREATE INDEX "form_approval_actions_submission_id_created_at_idx" ON "form_approval_actions"("submission_id", "created_at");

CREATE INDEX "form_permissions_form_id_user_id_idx" ON "form_permissions"("form_id", "user_id");
CREATE INDEX "form_permissions_form_id_role_idx" ON "form_permissions"("form_id", "role");

CREATE UNIQUE INDEX "form_dashboard_mappings_form_id_key" ON "form_dashboard_mappings"("form_id");
CREATE INDEX "form_dashboard_mappings_company_id_idx" ON "form_dashboard_mappings"("company_id");

CREATE UNIQUE INDEX "form_analytical_rows_submission_id_key" ON "form_analytical_rows"("submission_id");
CREATE INDEX "form_analytical_rows_company_id_form_id_record_date_idx" ON "form_analytical_rows"("company_id", "form_id", "record_date");

-- Foreign Keys
ALTER TABLE "forms" ADD CONSTRAINT "forms_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_versions" ADD CONSTRAINT "form_versions_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_fields" ADD CONSTRAINT "form_fields_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_fields" ADD CONSTRAINT "form_fields_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "form_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "form_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_attachments" ADD CONSTRAINT "form_attachments_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "form_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_attachments" ADD CONSTRAINT "form_attachments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_approval_steps" ADD CONSTRAINT "form_approval_steps_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_approval_actions" ADD CONSTRAINT "form_approval_actions_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "form_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_approval_actions" ADD CONSTRAINT "form_approval_actions_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "form_approval_steps"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "form_permissions" ADD CONSTRAINT "form_permissions_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_dashboard_mappings" ADD CONSTRAINT "form_dashboard_mappings_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_analytical_rows" ADD CONSTRAINT "form_analytical_rows_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_analytical_rows" ADD CONSTRAINT "form_analytical_rows_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "form_analytical_rows" ADD CONSTRAINT "form_analytical_rows_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "form_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
