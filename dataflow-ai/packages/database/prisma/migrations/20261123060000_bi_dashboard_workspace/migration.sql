-- BI Dashboard Management Workspace: Folders, Tags, Favorites, Versions, Soft Delete & View Preferences

CREATE TABLE "dashboard_folders" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "parent_id" UUID,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#4F46E5',
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "dashboard_folders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "dashboard_tags" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#6366F1',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dashboard_tags_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "dashboard_tag_relations" (
    "dashboard_id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,
    CONSTRAINT "dashboard_tag_relations_pkey" PRIMARY KEY ("dashboard_id","tag_id")
);

CREATE TABLE "dashboard_favorites" (
    "user_id" UUID NOT NULL,
    "dashboard_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dashboard_favorites_pkey" PRIMARY KEY ("user_id","dashboard_id")
);

CREATE TABLE "dashboard_versions" (
    "id" UUID NOT NULL,
    "dashboard_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "layout" JSONB NOT NULL DEFAULT '{}',
    "widgets_snapshot" JSONB NOT NULL DEFAULT '[]',
    "filters_snapshot" JSONB NOT NULL DEFAULT '[]',
    "changelog" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dashboard_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "dashboard_view_preferences" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "display_mode" TEXT NOT NULL DEFAULT 'GRID',
    "sort_by" TEXT NOT NULL DEFAULT 'updated_desc',
    "group_by" TEXT NOT NULL DEFAULT 'none',
    "default_collection" TEXT NOT NULL DEFAULT 'all',
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "dashboard_view_preferences_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "dashboards" ADD COLUMN IF NOT EXISTS "folder_id" UUID;
ALTER TABLE "dashboards" ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'General';
ALTER TABLE "dashboards" ADD COLUMN IF NOT EXISTS "visibility" TEXT NOT NULL DEFAULT 'WORKSPACE';
ALTER TABLE "dashboards" ADD COLUMN IF NOT EXISTS "source_type" TEXT NOT NULL DEFAULT 'EXCEL_CSV';
ALTER TABLE "dashboards" ADD COLUMN IF NOT EXISTS "smart_form_id" UUID;
ALTER TABLE "dashboards" ADD COLUMN IF NOT EXISTS "sort_order" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "dashboards" ADD COLUMN IF NOT EXISTS "view_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "dashboards" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3);

CREATE INDEX "dashboard_folders_company_id_is_archived_sort_order_idx" ON "dashboard_folders"("company_id", "is_archived", "sort_order");
CREATE UNIQUE INDEX "dashboard_tags_company_id_name_key" ON "dashboard_tags"("company_id", "name");
CREATE INDEX "dashboard_favorites_user_id_created_at_idx" ON "dashboard_favorites"("user_id", "created_at");
CREATE UNIQUE INDEX "dashboard_versions_dashboard_id_version_key" ON "dashboard_versions"("dashboard_id", "version");
CREATE INDEX "dashboard_versions_dashboard_id_created_at_idx" ON "dashboard_versions"("dashboard_id", "created_at");
CREATE UNIQUE INDEX "dashboard_view_preferences_user_id_company_id_key" ON "dashboard_view_preferences"("user_id", "company_id");

CREATE INDEX "dashboards_company_id_folder_id_idx" ON "dashboards"("company_id", "folder_id");
CREATE INDEX "dashboards_company_id_status_deleted_at_idx" ON "dashboards"("company_id", "status", "deleted_at");
CREATE INDEX "dashboards_company_id_category_idx" ON "dashboards"("company_id", "category");

ALTER TABLE "dashboard_folders" ADD CONSTRAINT "dashboard_folders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "dashboard_tags" ADD CONSTRAINT "dashboard_tags_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "dashboard_tag_relations" ADD CONSTRAINT "dashboard_tag_relations_dashboard_id_fkey" FOREIGN KEY ("dashboard_id") REFERENCES "dashboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "dashboard_tag_relations" ADD CONSTRAINT "dashboard_tag_relations_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "dashboard_tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "dashboard_favorites" ADD CONSTRAINT "dashboard_favorites_dashboard_id_fkey" FOREIGN KEY ("dashboard_id") REFERENCES "dashboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "dashboard_versions" ADD CONSTRAINT "dashboard_versions_dashboard_id_fkey" FOREIGN KEY ("dashboard_id") REFERENCES "dashboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "dashboard_folders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
