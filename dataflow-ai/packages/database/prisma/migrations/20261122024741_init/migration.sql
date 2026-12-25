-- CreateEnum
CREATE TYPE "FileStatus" AS ENUM ('UPLOADED', 'PARSED', 'FAILED', 'DELETED');

-- CreateEnum
CREATE TYPE "DatasetStatus" AS ENUM ('DRAFT', 'PROFILED', 'PROCESSING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('INFO', 'WARNING', 'ERROR');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DashboardStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "roles" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT,
    "password_hash" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "csrf_token" TEXT NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT,
    "details" JSONB,
    "ip" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "description" TEXT,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "uploaded_files" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "original_name" TEXT NOT NULL,
    "stored_path" TEXT NOT NULL,
    "mime_type" TEXT,
    "extension" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "status" "FileStatus" NOT NULL DEFAULT 'UPLOADED',
    "sheets" JSONB NOT NULL DEFAULT '[]',
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "uploaded_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "datasets" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sheet_name" TEXT NOT NULL,
    "header_row" INTEGER NOT NULL,
    "status" "DatasetStatus" NOT NULL DEFAULT 'DRAFT',
    "classification" TEXT,
    "classification_confidence" DOUBLE PRECISION,
    "classification_evidence" JSONB,
    "storage_kind" TEXT,
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "column_count" INTEGER NOT NULL DEFAULT 0,
    "quality_score" DOUBLE PRECISION,
    "profile_summary" JSONB,
    "current_version_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "datasets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dataset_versions" (
    "id" UUID NOT NULL,
    "dataset_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "source_row_count" INTEGER NOT NULL DEFAULT 0,
    "loaded_row_count" INTEGER NOT NULL DEFAULT 0,
    "rejected_row_count" INTEGER NOT NULL DEFAULT 0,
    "applied_rules" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committed_at" TIMESTAMP(3),

    CONSTRAINT "dataset_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dataset_columns" (
    "id" UUID NOT NULL,
    "dataset_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "source_name" TEXT NOT NULL,
    "normalized_name" TEXT NOT NULL,
    "inferred_type" TEXT NOT NULL,
    "semantic_role" TEXT NOT NULL,
    "canonical_field" TEXT,
    "is_sensitive" BOOLEAN NOT NULL DEFAULT false,
    "null_count" INTEGER NOT NULL DEFAULT 0,
    "distinct_count" INTEGER NOT NULL DEFAULT 0,
    "invalid_count" INTEGER NOT NULL DEFAULT 0,
    "stats" JSONB NOT NULL DEFAULT '{}',
    "sample_values" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "dataset_columns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_quality_results" (
    "id" UUID NOT NULL,
    "dataset_id" UUID NOT NULL,
    "version_id" UUID,
    "check_type" TEXT NOT NULL,
    "severity" "Severity" NOT NULL,
    "column_name" TEXT,
    "affected_rows" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_quality_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transformation_rules" (
    "id" UUID NOT NULL,
    "dataset_id" UUID NOT NULL,
    "rule_type" TEXT NOT NULL,
    "column_name" TEXT,
    "params" JSONB NOT NULL DEFAULT '{}',
    "origin" TEXT NOT NULL DEFAULT 'SYSTEM_SUGGESTED',
    "status" TEXT NOT NULL DEFAULT 'SUGGESTED',
    "order_index" INTEGER NOT NULL DEFAULT 0,
    "touches_sensitive" BOOLEAN NOT NULL DEFAULT false,
    "rationale" TEXT,
    "affected_rows" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transformation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staging_metadata" (
    "id" UUID NOT NULL,
    "dataset_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "job_id" UUID,
    "staging_schema" TEXT NOT NULL,
    "staging_table" TEXT NOT NULL,
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "purged_at" TIMESTAMP(3),

    CONSTRAINT "staging_metadata_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pipeline_definitions" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "stages" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pipeline_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "etl_jobs" (
    "id" UUID NOT NULL,
    "dataset_id" UUID NOT NULL,
    "version_id" UUID,
    "owner_id" UUID NOT NULL,
    "pipeline_id" UUID,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "current_stage" TEXT,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "retry_of_id" UUID,
    "queue_job_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "rows_total" INTEGER NOT NULL DEFAULT 0,
    "rows_processed" INTEGER NOT NULL DEFAULT 0,
    "rows_loaded" INTEGER NOT NULL DEFAULT 0,
    "rows_rejected" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "dashboard_id" UUID,
    "worker_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "etl_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "etl_job_steps" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "rows_in" INTEGER,
    "rows_out" INTEGER,
    "message" TEXT,
    "metrics" JSONB NOT NULL DEFAULT '{}',
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "etl_job_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "etl_job_logs" (
    "id" BIGSERIAL NOT NULL,
    "job_id" UUID NOT NULL,
    "stage" TEXT,
    "level" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "context" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "etl_job_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rejected_records" (
    "id" BIGSERIAL NOT NULL,
    "job_id" UUID NOT NULL,
    "dataset_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "stage" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "raw_data" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rejected_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_templates" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "current_version_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dashboard_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_template_versions" (
    "id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "definition" JSONB NOT NULL,
    "changelog" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMP(3),

    CONSTRAINT "dashboard_template_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboards" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "dataset_id" UUID,
    "template_id" UUID,
    "template_version_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "DashboardStatus" NOT NULL DEFAULT 'DRAFT',
    "is_auto_generated" BOOLEAN NOT NULL DEFAULT false,
    "layout" JSONB NOT NULL DEFAULT '{}',
    "published_at" TIMESTAMP(3),
    "last_viewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dashboards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_widgets" (
    "id" UUID NOT NULL,
    "dashboard_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "layout" JSONB NOT NULL DEFAULT '{}',
    "order_index" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dashboard_widgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "widget_data_bindings" (
    "id" UUID NOT NULL,
    "widget_id" UUID NOT NULL,
    "dataset_id" UUID NOT NULL,
    "source_kind" TEXT NOT NULL,
    "source_object" TEXT NOT NULL,
    "query" JSONB NOT NULL,
    "field_map" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'VALID',
    "validation_error" TEXT,
    "last_validated_at" TIMESTAMP(3),

    CONSTRAINT "widget_data_bindings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_filters" (
    "id" UUID NOT NULL,
    "dashboard_id" UUID NOT NULL,
    "field" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "filter_type" TEXT NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "order_index" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "dashboard_filters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_permissions" (
    "id" UUID NOT NULL,
    "dashboard_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "permission" TEXT NOT NULL DEFAULT 'VIEW',
    "granted_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dashboard_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog_assets" (
    "id" UUID NOT NULL,
    "asset_type" TEXT NOT NULL,
    "qualified_name" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "dataset_id" UUID,
    "owner_id" UUID,
    "description" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "catalog_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog_columns" (
    "id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "data_type" TEXT NOT NULL,
    "nullable" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL,
    "description" TEXT,

    CONSTRAINT "catalog_columns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lineage_edges" (
    "id" UUID NOT NULL,
    "source_asset_id" UUID NOT NULL,
    "target_asset_id" UUID NOT NULL,
    "edge_type" TEXT NOT NULL,
    "job_id" UUID,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lineage_edges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schema_snapshots" (
    "id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "schemas" TEXT[],
    "snapshot" JSONB NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schema_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "migration_proposals" (
    "id" UUID NOT NULL,
    "proposal_type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "target_object" TEXT,
    "sql_text" TEXT,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "analysis" JSONB,
    "base_snapshot_id" UUID,
    "created_by_id" UUID,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "migration_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dependency_checks" (
    "id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "object_type" TEXT NOT NULL,
    "object_name" TEXT NOT NULL,
    "impact" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dependency_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "roles_name_key" ON "roles"("name");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_role_id_idx" ON "users"("role_id");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_idx" ON "audit_logs"("actor_id");

-- CreateIndex
CREATE INDEX "uploaded_files_owner_id_created_at_idx" ON "uploaded_files"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "uploaded_files_sha256_idx" ON "uploaded_files"("sha256");

-- CreateIndex
CREATE INDEX "datasets_owner_id_created_at_idx" ON "datasets"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "datasets_status_idx" ON "datasets"("status");

-- CreateIndex
CREATE UNIQUE INDEX "dataset_versions_dataset_id_version_key" ON "dataset_versions"("dataset_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "dataset_columns_dataset_id_position_key" ON "dataset_columns"("dataset_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "dataset_columns_dataset_id_normalized_name_key" ON "dataset_columns"("dataset_id", "normalized_name");

-- CreateIndex
CREATE INDEX "data_quality_results_dataset_id_idx" ON "data_quality_results"("dataset_id");

-- CreateIndex
CREATE INDEX "transformation_rules_dataset_id_order_index_idx" ON "transformation_rules"("dataset_id", "order_index");

-- CreateIndex
CREATE INDEX "staging_metadata_dataset_id_idx" ON "staging_metadata"("dataset_id");

-- CreateIndex
CREATE UNIQUE INDEX "pipeline_definitions_key_key" ON "pipeline_definitions"("key");

-- CreateIndex
CREATE UNIQUE INDEX "etl_jobs_idempotency_key_key" ON "etl_jobs"("idempotency_key");

-- CreateIndex
CREATE INDEX "etl_jobs_owner_id_created_at_idx" ON "etl_jobs"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "etl_jobs_dataset_id_idx" ON "etl_jobs"("dataset_id");

-- CreateIndex
CREATE INDEX "etl_jobs_status_idx" ON "etl_jobs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "etl_job_steps_job_id_stage_key" ON "etl_job_steps"("job_id", "stage");

-- CreateIndex
CREATE INDEX "etl_job_logs_job_id_created_at_idx" ON "etl_job_logs"("job_id", "created_at");

-- CreateIndex
CREATE INDEX "etl_job_logs_level_created_at_idx" ON "etl_job_logs"("level", "created_at");

-- CreateIndex
CREATE INDEX "rejected_records_job_id_idx" ON "rejected_records"("job_id");

-- CreateIndex
CREATE INDEX "rejected_records_dataset_id_idx" ON "rejected_records"("dataset_id");

-- CreateIndex
CREATE UNIQUE INDEX "dashboard_templates_key_key" ON "dashboard_templates"("key");

-- CreateIndex
CREATE UNIQUE INDEX "dashboard_template_versions_template_id_version_key" ON "dashboard_template_versions"("template_id", "version");

-- CreateIndex
CREATE INDEX "dashboards_owner_id_created_at_idx" ON "dashboards"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "dashboards_dataset_id_idx" ON "dashboards"("dataset_id");

-- CreateIndex
CREATE UNIQUE INDEX "dashboard_widgets_dashboard_id_key_key" ON "dashboard_widgets"("dashboard_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "widget_data_bindings_widget_id_key" ON "widget_data_bindings"("widget_id");

-- CreateIndex
CREATE INDEX "widget_data_bindings_dataset_id_idx" ON "widget_data_bindings"("dataset_id");

-- CreateIndex
CREATE UNIQUE INDEX "dashboard_filters_dashboard_id_field_key" ON "dashboard_filters"("dashboard_id", "field");

-- CreateIndex
CREATE INDEX "dashboard_permissions_user_id_idx" ON "dashboard_permissions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "dashboard_permissions_dashboard_id_user_id_key" ON "dashboard_permissions"("dashboard_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "catalog_assets_qualified_name_key" ON "catalog_assets"("qualified_name");

-- CreateIndex
CREATE INDEX "catalog_assets_asset_type_idx" ON "catalog_assets"("asset_type");

-- CreateIndex
CREATE INDEX "catalog_assets_dataset_id_idx" ON "catalog_assets"("dataset_id");

-- CreateIndex
CREATE UNIQUE INDEX "catalog_columns_asset_id_name_key" ON "catalog_columns"("asset_id", "name");

-- CreateIndex
CREATE INDEX "lineage_edges_target_asset_id_idx" ON "lineage_edges"("target_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "lineage_edges_source_asset_id_target_asset_id_edge_type_key" ON "lineage_edges"("source_asset_id", "target_asset_id", "edge_type");

-- CreateIndex
CREATE INDEX "migration_proposals_proposal_type_status_idx" ON "migration_proposals"("proposal_type", "status");

-- CreateIndex
CREATE INDEX "dependency_checks_proposal_id_idx" ON "dependency_checks"("proposal_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "datasets" ADD CONSTRAINT "datasets_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "datasets" ADD CONSTRAINT "datasets_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "uploaded_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dataset_versions" ADD CONSTRAINT "dataset_versions_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dataset_columns" ADD CONSTRAINT "dataset_columns_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_quality_results" ADD CONSTRAINT "data_quality_results_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transformation_rules" ADD CONSTRAINT "transformation_rules_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staging_metadata" ADD CONSTRAINT "staging_metadata_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "etl_jobs" ADD CONSTRAINT "etl_jobs_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "etl_jobs" ADD CONSTRAINT "etl_jobs_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "dataset_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "etl_jobs" ADD CONSTRAINT "etl_jobs_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "etl_jobs" ADD CONSTRAINT "etl_jobs_pipeline_id_fkey" FOREIGN KEY ("pipeline_id") REFERENCES "pipeline_definitions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "etl_job_steps" ADD CONSTRAINT "etl_job_steps_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "etl_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "etl_job_logs" ADD CONSTRAINT "etl_job_logs_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "etl_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rejected_records" ADD CONSTRAINT "rejected_records_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "etl_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rejected_records" ADD CONSTRAINT "rejected_records_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_template_versions" ADD CONSTRAINT "dashboard_template_versions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "dashboard_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "dashboard_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "dashboard_template_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_widgets" ADD CONSTRAINT "dashboard_widgets_dashboard_id_fkey" FOREIGN KEY ("dashboard_id") REFERENCES "dashboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "widget_data_bindings" ADD CONSTRAINT "widget_data_bindings_widget_id_fkey" FOREIGN KEY ("widget_id") REFERENCES "dashboard_widgets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "widget_data_bindings" ADD CONSTRAINT "widget_data_bindings_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_filters" ADD CONSTRAINT "dashboard_filters_dashboard_id_fkey" FOREIGN KEY ("dashboard_id") REFERENCES "dashboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_permissions" ADD CONSTRAINT "dashboard_permissions_dashboard_id_fkey" FOREIGN KEY ("dashboard_id") REFERENCES "dashboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_permissions" ADD CONSTRAINT "dashboard_permissions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_permissions" ADD CONSTRAINT "dashboard_permissions_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_assets" ADD CONSTRAINT "catalog_assets_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_columns" ADD CONSTRAINT "catalog_columns_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "catalog_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lineage_edges" ADD CONSTRAINT "lineage_edges_source_asset_id_fkey" FOREIGN KEY ("source_asset_id") REFERENCES "catalog_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lineage_edges" ADD CONSTRAINT "lineage_edges_target_asset_id_fkey" FOREIGN KEY ("target_asset_id") REFERENCES "catalog_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "migration_proposals" ADD CONSTRAINT "migration_proposals_base_snapshot_id_fkey" FOREIGN KEY ("base_snapshot_id") REFERENCES "schema_snapshots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dependency_checks" ADD CONSTRAINT "dependency_checks_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "migration_proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
