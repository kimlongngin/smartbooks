-- Modular Subscription Feature Catalog, Workspace Module Entitlements, Granular Member Permissions & Expanded Quotas

ALTER TABLE "app"."company_members"
  ADD COLUMN IF NOT EXISTS "module_permissions" JSONB;

ALTER TABLE "app"."workspace_subscriptions"
  ADD COLUMN IF NOT EXISTS "trial_reminder_3d_sent_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "trial_reminder_1d_sent_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "extra_seats" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pending_change" JSONB,
  ADD COLUMN IF NOT EXISTS "business_identity_hash" TEXT;

CREATE INDEX IF NOT EXISTS "workspace_subscriptions_business_identity_hash_idx"
  ON "app"."workspace_subscriptions"("business_identity_hash");

ALTER TABLE "app"."usage_counters"
  ADD COLUMN IF NOT EXISTS "documents_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "payroll_runs_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "social_posts_count" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "app"."billing_invoices"
  ADD COLUMN IF NOT EXISTS "selected_modules" JSONB,
  ADD COLUMN IF NOT EXISTS "extra_seats" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "price_breakdown" JSONB;

CREATE TABLE IF NOT EXISTS "app"."subscription_feature_modules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "description" TEXT,
  "category" TEXT NOT NULL DEFAULT 'BUSINESS',
  "monthly_price_cents" INTEGER NOT NULL DEFAULT 0,
  "annual_price_cents" INTEGER NOT NULL DEFAULT 0,
  "is_core" BOOLEAN NOT NULL DEFAULT false,
  "is_trial_eligible" BOOLEAN NOT NULL DEFAULT true,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "depends_on_codes" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "included_in_plans" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "effective_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "subscription_feature_modules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "subscription_feature_modules_code_key"
  ON "app"."subscription_feature_modules"("code");

CREATE INDEX IF NOT EXISTS "subscription_feature_modules_is_active_sort_order_idx"
  ON "app"."subscription_feature_modules"("is_active", "sort_order");

CREATE TABLE IF NOT EXISTS "app"."workspace_module_entitlements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "subscription_id" UUID NOT NULL,
  "module_code" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'PLAN',
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "price_cents" INTEGER NOT NULL DEFAULT 0,
  "billing_cycle" "app"."BillingCycle" NOT NULL DEFAULT 'MONTHLY',
  "activated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "workspace_module_entitlements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workspace_module_entitlements_subscription_id_fkey"
    FOREIGN KEY ("subscription_id") REFERENCES "app"."workspace_subscriptions"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "workspace_module_entitlements_company_id_module_code_key"
  ON "app"."workspace_module_entitlements"("company_id", "module_code");

CREATE INDEX IF NOT EXISTS "workspace_module_entitlements_company_id_status_idx"
  ON "app"."workspace_module_entitlements"("company_id", "status");

CREATE INDEX IF NOT EXISTS "workspace_module_entitlements_subscription_id_idx"
  ON "app"."workspace_module_entitlements"("subscription_id");
