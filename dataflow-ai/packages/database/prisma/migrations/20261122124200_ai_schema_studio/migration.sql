-- CreateTable
CREATE TABLE "ai_schema_blueprints" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "dataset_id" UUID,
    "name" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT,
    "pg_schema_name" TEXT NOT NULL,
    "tables_json" JSONB NOT NULL DEFAULT '[]',
    "ddl_sql" TEXT NOT NULL,
    "prisma_schema" TEXT NOT NULL,
    "openapi_spec" JSONB NOT NULL DEFAULT '{}',
    "insights" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "loaded_at" TIMESTAMP(3),
    "loaded_row_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_schema_blueprints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_api_keys" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY['read']::TEXT[],
    "blueprint_id" UUID,
    "last_used_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_schema_blueprints_company_id_created_at_idx" ON "ai_schema_blueprints"("company_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "company_api_keys_key_hash_key" ON "company_api_keys"("key_hash");

-- CreateIndex
CREATE INDEX "company_api_keys_company_id_revoked_at_idx" ON "company_api_keys"("company_id", "revoked_at");

-- AddForeignKey
ALTER TABLE "ai_schema_blueprints" ADD CONSTRAINT "ai_schema_blueprints_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_api_keys" ADD CONSTRAINT "company_api_keys_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

