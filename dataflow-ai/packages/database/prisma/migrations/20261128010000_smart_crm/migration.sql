-- Nexora Smart CRM: customer 360° columns on the existing customers table + CRM relationship tables.
-- Additive only: no existing rows or business transactions are rewritten.

ALTER TABLE "app"."customers"
  ADD COLUMN IF NOT EXISTS "name_km" TEXT,
  ADD COLUMN IF NOT EXISTS "party_type" TEXT NOT NULL DEFAULT 'INDIVIDUAL',
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "merged_into_id" UUID,
  ADD COLUMN IF NOT EXISTS "phone_normalized" TEXT,
  ADD COLUMN IF NOT EXISTS "email_normalized" TEXT,
  ADD COLUMN IF NOT EXISTS "lead_source" TEXT,
  ADD COLUMN IF NOT EXISTS "owner_user_id" UUID,
  ADD COLUMN IF NOT EXISTS "owner_user_name" TEXT,
  ADD COLUMN IF NOT EXISTS "team_id" UUID,
  ADD COLUMN IF NOT EXISTS "tags" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "preferred_language" TEXT,
  ADD COLUMN IF NOT EXISTS "preferred_channel" TEXT,
  ADD COLUMN IF NOT EXISTS "consent_marketing" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "consent_updated_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "credit_terms_days" INTEGER,
  ADD COLUMN IF NOT EXISTS "source_system" TEXT,
  ADD COLUMN IF NOT EXISTS "source_ref" TEXT;

-- Backfill normalised identifiers for duplicate matching. Mirrors normalizePhone() in salesInboxEngine.ts:
-- digits only, drop the 00855 / 855 country code and the trunk 0; fewer than 8 digits = no usable phone.
WITH d AS (
  SELECT id, regexp_replace(phone, '\D', '', 'g') AS digits FROM "app"."customers" WHERE phone IS NOT NULL AND "phone_normalized" IS NULL
), n AS (
  SELECT id, regexp_replace(
           CASE WHEN digits LIKE '00855%' THEN substr(digits, 6)
                WHEN digits LIKE '855%' AND length(digits) >= 11 THEN substr(digits, 4)
                ELSE digits END,
           '^0+', '') AS national
  FROM d
)
UPDATE "app"."customers" c SET "phone_normalized" = n.national
FROM n WHERE c.id = n.id AND length(n.national) >= 8;
UPDATE "app"."customers" SET "email_normalized" = lower(trim(email))
WHERE email IS NOT NULL AND trim(email) <> '' AND "email_normalized" IS NULL;

CREATE INDEX IF NOT EXISTS "customers_company_id_phone_normalized_idx" ON "app"."customers"("company_id", "phone_normalized");
CREATE INDEX IF NOT EXISTS "customers_company_id_email_normalized_idx" ON "app"."customers"("company_id", "email_normalized");
CREATE INDEX IF NOT EXISTS "customers_company_id_owner_user_id_idx" ON "app"."customers"("company_id", "owner_user_id");
CREATE INDEX IF NOT EXISTS "customers_company_id_status_idx" ON "app"."customers"("company_id", "status");

CREATE TABLE IF NOT EXISTS "app"."crm_contacts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "customer_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "job_title" TEXT,
  "phone" TEXT,
  "email" TEXT,
  "is_primary" BOOLEAN NOT NULL DEFAULT false,
  "notes" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crm_contacts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crm_contacts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "crm_contacts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "crm_contacts_company_id_customer_id_idx" ON "app"."crm_contacts"("company_id", "customer_id");

CREATE TABLE IF NOT EXISTS "app"."crm_pipeline_stages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "probability_pct" INTEGER NOT NULL DEFAULT 0,
  "kind" TEXT NOT NULL DEFAULT 'OPEN',
  "requirement" TEXT NOT NULL DEFAULT 'NONE',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crm_pipeline_stages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crm_pipeline_stages_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "crm_pipeline_stages_company_id_name_key" ON "app"."crm_pipeline_stages"("company_id", "name");
CREATE INDEX IF NOT EXISTS "crm_pipeline_stages_company_id_sort_order_idx" ON "app"."crm_pipeline_stages"("company_id", "sort_order");

CREATE TABLE IF NOT EXISTS "app"."crm_leads" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "company_name" TEXT,
  "phone" TEXT,
  "phone_normalized" TEXT,
  "email" TEXT,
  "email_normalized" TEXT,
  "source" TEXT NOT NULL DEFAULT 'MANUAL',
  "source_ref" TEXT,
  "source_campaign" TEXT,
  "status" TEXT NOT NULL DEFAULT 'NEW',
  "disqualify_reason" TEXT,
  "interest" TEXT,
  "product_id" UUID,
  "estimated_value" DOUBLE PRECISION,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "owner_user_id" UUID,
  "owner_user_name" TEXT,
  "team_id" UUID,
  "assigned_at" TIMESTAMP(3),
  "customer_id" UUID,
  "opportunity_id" UUID,
  "conversation_id" UUID,
  "consent_marketing" BOOLEAN NOT NULL DEFAULT false,
  "preferred_language" TEXT,
  "notes" TEXT,
  "first_contacted_at" TIMESTAMP(3),
  "qualified_at" TIMESTAMP(3),
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crm_leads_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crm_leads_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "crm_leads_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "crm_leads_company_id_source_source_ref_key" ON "app"."crm_leads"("company_id", "source", "source_ref");
CREATE INDEX IF NOT EXISTS "crm_leads_company_id_status_created_at_idx" ON "app"."crm_leads"("company_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "crm_leads_company_id_owner_user_id_status_idx" ON "app"."crm_leads"("company_id", "owner_user_id", "status");
CREATE INDEX IF NOT EXISTS "crm_leads_company_id_phone_normalized_idx" ON "app"."crm_leads"("company_id", "phone_normalized");
CREATE INDEX IF NOT EXISTS "crm_leads_company_id_email_normalized_idx" ON "app"."crm_leads"("company_id", "email_normalized");
CREATE INDEX IF NOT EXISTS "crm_leads_company_id_customer_id_idx" ON "app"."crm_leads"("company_id", "customer_id");

CREATE TABLE IF NOT EXISTS "app"."crm_opportunities" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "customer_id" UUID,
  "lead_id" UUID,
  "stage_id" UUID NOT NULL,
  "value" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "probability_pct" INTEGER NOT NULL DEFAULT 0,
  "expected_close_date" TIMESTAMP(3),
  "owner_user_id" UUID,
  "owner_user_name" TEXT,
  "team_id" UUID,
  "products" JSONB NOT NULL DEFAULT '[]',
  "source" TEXT,
  "source_campaign" TEXT,
  "next_follow_up_at" TIMESTAMP(3),
  "loss_reason" TEXT,
  "outcome_note" TEXT,
  "order_id" UUID,
  "won_at" TIMESTAMP(3),
  "lost_at" TIMESTAMP(3),
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crm_opportunities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crm_opportunities_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "crm_opportunities_stage_id_fkey" FOREIGN KEY ("stage_id") REFERENCES "app"."crm_pipeline_stages"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "crm_opportunities_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "crm_opportunities_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "app"."sales_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "crm_opportunities_company_id_lead_id_key" ON "app"."crm_opportunities"("company_id", "lead_id");
CREATE INDEX IF NOT EXISTS "crm_opportunities_company_id_stage_id_idx" ON "app"."crm_opportunities"("company_id", "stage_id");
CREATE INDEX IF NOT EXISTS "crm_opportunities_company_id_owner_user_id_idx" ON "app"."crm_opportunities"("company_id", "owner_user_id");
CREATE INDEX IF NOT EXISTS "crm_opportunities_company_id_customer_id_idx" ON "app"."crm_opportunities"("company_id", "customer_id");
CREATE INDEX IF NOT EXISTS "crm_opportunities_company_id_won_at_idx" ON "app"."crm_opportunities"("company_id", "won_at");

CREATE TABLE IF NOT EXISTS "app"."crm_quotations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "quote_number" TEXT NOT NULL,
  "opportunity_id" UUID NOT NULL,
  "customer_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "items" JSONB NOT NULL DEFAULT '[]',
  "subtotal" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "tax_rate_pct" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "tax_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "grand_total" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "valid_until" TIMESTAMP(3),
  "notes" TEXT,
  "document_id" UUID,
  "order_id" UUID,
  "sent_at" TIMESTAMP(3),
  "decided_at" TIMESTAMP(3),
  "reject_reason" TEXT,
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crm_quotations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crm_quotations_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "crm_quotations_opportunity_id_fkey" FOREIGN KEY ("opportunity_id") REFERENCES "app"."crm_opportunities"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "crm_quotations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "app"."sales_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "crm_quotations_company_id_quote_number_key" ON "app"."crm_quotations"("company_id", "quote_number");
CREATE UNIQUE INDEX IF NOT EXISTS "crm_quotations_order_id_key" ON "app"."crm_quotations"("order_id");
CREATE INDEX IF NOT EXISTS "crm_quotations_company_id_opportunity_id_idx" ON "app"."crm_quotations"("company_id", "opportunity_id");
CREATE INDEX IF NOT EXISTS "crm_quotations_company_id_status_idx" ON "app"."crm_quotations"("company_id", "status");

CREATE TABLE IF NOT EXISTS "app"."crm_activities" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "type" TEXT NOT NULL,
  "customer_id" UUID,
  "lead_id" UUID,
  "opportunity_id" UUID,
  "body" TEXT NOT NULL DEFAULT '',
  "meta" JSONB NOT NULL DEFAULT '{}',
  "actor_id" UUID,
  "actor_name" TEXT,
  "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crm_activities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crm_activities_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "crm_activities_company_id_customer_id_occurred_at_idx" ON "app"."crm_activities"("company_id", "customer_id", "occurred_at");
CREATE INDEX IF NOT EXISTS "crm_activities_company_id_lead_id_occurred_at_idx" ON "app"."crm_activities"("company_id", "lead_id", "occurred_at");
CREATE INDEX IF NOT EXISTS "crm_activities_company_id_opportunity_id_occurred_at_idx" ON "app"."crm_activities"("company_id", "opportunity_id", "occurred_at");

CREATE TABLE IF NOT EXISTS "app"."crm_tasks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "type" TEXT NOT NULL DEFAULT 'FOLLOW_UP',
  "title" TEXT NOT NULL,
  "description" TEXT,
  "due_at" TIMESTAMP(3),
  "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "owner_user_id" UUID,
  "owner_user_name" TEXT,
  "team_id" UUID,
  "customer_id" UUID,
  "lead_id" UUID,
  "opportunity_id" UUID,
  "order_id" UUID,
  "idempotency_key" TEXT,
  "completed_at" TIMESTAMP(3),
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crm_tasks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crm_tasks_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "crm_tasks_company_id_idempotency_key_key" ON "app"."crm_tasks"("company_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "crm_tasks_company_id_owner_user_id_status_due_at_idx" ON "app"."crm_tasks"("company_id", "owner_user_id", "status", "due_at");
CREATE INDEX IF NOT EXISTS "crm_tasks_company_id_status_due_at_idx" ON "app"."crm_tasks"("company_id", "status", "due_at");
CREATE INDEX IF NOT EXISTS "crm_tasks_company_id_customer_id_idx" ON "app"."crm_tasks"("company_id", "customer_id");
