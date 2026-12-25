-- CreateTable
CREATE TABLE IF NOT EXISTS "document_share_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "target_type" TEXT NOT NULL,
    "document_id" UUID,
    "quotation_id" UUID,
    "sales_order_id" UUID,
    "customer_id" UUID,
    "opportunity_id" UUID,
    "document_version" INTEGER NOT NULL DEFAULT 1,
    "document_hash" TEXT,
    "token_hash" TEXT NOT NULL,
    "token_prefix" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "allow_pdf_download" BOOLEAN NOT NULL DEFAULT true,
    "allow_customer_actions" BOOLEAN NOT NULL DEFAULT true,
    "require_otp" BOOLEAN NOT NULL DEFAULT false,
    "otp_recipient" TEXT,
    "otp_code_hash" TEXT,
    "otp_expires_at" TIMESTAMP(3),
    "otp_verified_at" TIMESTAMP(3),
    "otp_attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revoked_by_id" UUID,
    "revoked_by_name" TEXT,
    "revoke_reason" TEXT,
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "last_viewed_at" TIMESTAMP(3),
    "download_count" INTEGER NOT NULL DEFAULT 0,
    "last_downloaded_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_share_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "document_share_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "share_link_id" UUID NOT NULL,
    "action_type" TEXT NOT NULL,
    "document_version" INTEGER NOT NULL DEFAULT 1,
    "actor_name" TEXT,
    "actor_email" TEXT,
    "actor_phone" TEXT,
    "comment" TEXT,
    "evidence_meta" JSONB NOT NULL DEFAULT '{}',
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_share_actions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "document_share_links_token_hash_key" ON "document_share_links"("token_hash");
CREATE INDEX IF NOT EXISTS "document_share_links_company_id_target_type_status_idx" ON "document_share_links"("company_id", "target_type", "status");
CREATE INDEX IF NOT EXISTS "document_share_links_company_id_document_id_idx" ON "document_share_links"("company_id", "document_id");
CREATE INDEX IF NOT EXISTS "document_share_links_company_id_quotation_id_idx" ON "document_share_links"("company_id", "quotation_id");
CREATE INDEX IF NOT EXISTS "document_share_links_company_id_customer_id_idx" ON "document_share_links"("company_id", "customer_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "document_share_actions_company_id_share_link_id_created_at_idx" ON "document_share_actions"("company_id", "share_link_id", "created_at");
CREATE INDEX IF NOT EXISTS "document_share_actions_share_link_id_action_type_idx" ON "document_share_actions"("share_link_id", "action_type");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "document_share_links" ADD CONSTRAINT "document_share_links_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "generated_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "document_share_actions" ADD CONSTRAINT "document_share_actions_share_link_id_fkey" FOREIGN KEY ("share_link_id") REFERENCES "document_share_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
