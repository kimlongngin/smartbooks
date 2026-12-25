-- Centralized Company Setup & Business Settings

CREATE TABLE IF NOT EXISTS "company_branding" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "name_km" TEXT,
  "alt_logo_url" TEXT,
  "signature_url" TEXT,
  "stamp_url" TEXT,
  "primary_color" TEXT NOT NULL DEFAULT '#4f46e5',
  "secondary_color" TEXT NOT NULL DEFAULT '#0f172a',
  "accent_color" TEXT NOT NULL DEFAULT '#10b981',
  "invoice_header_note" TEXT,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "company_branding_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_branding_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "company_branding_company_id_key" ON "company_branding"("company_id");

CREATE TABLE IF NOT EXISTS "company_branches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "is_head_office" BOOLEAN NOT NULL DEFAULT false,
  "phone" TEXT,
  "email" TEXT,
  "address" TEXT,
  "city" TEXT,
  "province" TEXT,
  "country" TEXT DEFAULT 'Cambodia',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "company_branches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_branches_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "company_branches_company_id_code_key" ON "company_branches"("company_id", "code");
CREATE INDEX IF NOT EXISTS "company_branches_company_id_is_active_idx" ON "company_branches"("company_id", "is_active");

CREATE TABLE IF NOT EXISTS "company_payment_methods" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "branch_id" UUID,
  "method_type" TEXT NOT NULL DEFAULT 'BAKONG_KHQR',
  "provider_name" TEXT NOT NULL,
  "account_display_name" TEXT NOT NULL,
  "account_owner_name" TEXT,
  "masked_account_ref" TEXT,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "is_primary" BOOLEAN NOT NULL DEFAULT false,
  "is_default_for_invoices" BOOLEAN NOT NULL DEFAULT false,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "static_qr_url" TEXT,
  "verification_capability" TEXT NOT NULL DEFAULT 'STATIC_QR_MANUAL',
  "provider_credential_ref" TEXT,
  "notes" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "company_payment_methods_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_payment_methods_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "company_payment_methods_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "company_branches"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "company_payment_methods_company_id_is_active_sort_order_idx" ON "company_payment_methods"("company_id", "is_active", "sort_order");
CREATE INDEX IF NOT EXISTS "company_payment_methods_company_id_branch_id_idx" ON "company_payment_methods"("company_id", "branch_id");

CREATE TABLE IF NOT EXISTS "company_policies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "policy_type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "title_km" TEXT,
  "content_en" TEXT NOT NULL,
  "content_km" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "updated_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "company_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_policies_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "company_policies_company_id_policy_type_is_active_idx" ON "company_policies"("company_id", "policy_type", "is_active");

CREATE TABLE IF NOT EXISTS "company_onboarding_progress" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "current_step" INTEGER NOT NULL DEFAULT 1,
  "completed_steps" JSONB NOT NULL DEFAULT '[]',
  "completion_pct" INTEGER NOT NULL DEFAULT 0,
  "is_completed" BOOLEAN NOT NULL DEFAULT false,
  "completed_at" TIMESTAMP(3),
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "company_onboarding_progress_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_onboarding_progress_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "company_onboarding_progress_company_id_key" ON "company_onboarding_progress"("company_id");

CREATE TABLE IF NOT EXISTS "company_settings_audit" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "section" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "entity_id" TEXT,
  "actor_id" UUID,
  "actor_name" TEXT,
  "before_json" JSONB,
  "after_json" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "company_settings_audit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_settings_audit_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "company_settings_audit_company_id_created_at_idx" ON "company_settings_audit"("company_id", "created_at");
