-- Nexora Document Studio: Templates, Versions, Concurrency-Safe Sequences, Immutable Documents, Print Jobs, Automation & Settings

CREATE TABLE IF NOT EXISTS "app"."document_templates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "created_by_id" UUID,
  "name" TEXT NOT NULL,
  "name_km" TEXT,
  "description" TEXT,
  "doc_type" TEXT NOT NULL DEFAULT 'INVOICE',
  "category" TEXT NOT NULL DEFAULT 'Sales',
  "paper_size" TEXT NOT NULL DEFAULT 'A4',
  "orientation" TEXT NOT NULL DEFAULT 'PORTRAIT',
  "custom_width_mm" DOUBLE PRECISION,
  "custom_height_mm" DOUBLE PRECISION,
  "language" TEXT NOT NULL DEFAULT 'bilingual',
  "source_type" TEXT NOT NULL DEFAULT 'MANUAL',
  "source_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
  "current_version" INTEGER NOT NULL DEFAULT 1,
  "layout" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "branding" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "bindings" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "is_system_preset" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_templates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_templates_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "document_templates_company_type_status_idx" ON "app"."document_templates" ("company_id", "doc_type", "status");
CREATE INDEX IF NOT EXISTS "document_templates_company_source_idx" ON "app"."document_templates" ("company_id", "source_type", "source_id");

CREATE TABLE IF NOT EXISTS "app"."document_template_versions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "template_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "layout" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "branding" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "bindings" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "changelog" TEXT,
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_template_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_template_versions_template_ver_key" UNIQUE ("template_id", "version"),
  CONSTRAINT "document_template_versions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "app"."document_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "app"."document_number_sequences" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "doc_type" TEXT NOT NULL,
  "period_key" TEXT NOT NULL,
  "prefix" TEXT NOT NULL DEFAULT 'DOC',
  "last_number" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_number_sequences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_number_sequences_company_type_period_key" UNIQUE ("company_id", "doc_type", "period_key"),
  CONSTRAINT "document_number_sequences_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "app"."generated_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "template_id" UUID,
  "template_version" INTEGER NOT NULL DEFAULT 1,
  "document_number" TEXT NOT NULL,
  "doc_type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "payment_status" TEXT NOT NULL DEFAULT 'UNPAID',
  "paper_size" TEXT NOT NULL DEFAULT 'A4',
  "orientation" TEXT NOT NULL DEFAULT 'PORTRAIT',
  "language" TEXT NOT NULL DEFAULT 'bilingual',
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "subtotal" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "discount_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "tax_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "total_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "paid_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "payment_method" TEXT,
  "payment_reference" TEXT,
  "counterparty_name" TEXT,
  "source_type" TEXT,
  "source_id" TEXT,
  "idempotency_key" TEXT,
  "snapshot_data" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "snapshot_layout" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "snapshot_branding" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_id" UUID,
  "created_by_name" TEXT,
  "issued_at" TIMESTAMPTZ(6),
  "voided_at" TIMESTAMPTZ(6),
  "void_reason" TEXT,
  "due_date" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "generated_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "generated_documents_company_num_key" UNIQUE ("company_id", "document_number"),
  CONSTRAINT "generated_documents_company_idemp_key" UNIQUE ("company_id", "idempotency_key"),
  CONSTRAINT "generated_documents_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "generated_documents_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "app"."document_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "generated_documents_company_type_status_idx" ON "app"."generated_documents" ("company_id", "doc_type", "status");
CREATE INDEX IF NOT EXISTS "generated_documents_company_created_idx" ON "app"."generated_documents" ("company_id", "created_at");
CREATE INDEX IF NOT EXISTS "generated_documents_company_counterparty_idx" ON "app"."generated_documents" ("company_id", "counterparty_name");

CREATE TABLE IF NOT EXISTS "app"."document_print_jobs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "document_id" UUID NOT NULL,
  "requested_by_id" UUID,
  "requested_by" TEXT,
  "mode" TEXT NOT NULL DEFAULT 'PDF_EXPORT',
  "paper_size" TEXT NOT NULL DEFAULT 'A4',
  "copies" INTEGER NOT NULL DEFAULT 1,
  "printer_name" TEXT,
  "status" TEXT NOT NULL DEFAULT 'COMPLETED',
  "error_message" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_print_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_print_jobs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "document_print_jobs_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "app"."generated_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "document_print_jobs_company_created_idx" ON "app"."document_print_jobs" ("company_id", "created_at");
CREATE INDEX IF NOT EXISTS "document_print_jobs_document_idx" ON "app"."document_print_jobs" ("document_id");

CREATE TABLE IF NOT EXISTS "app"."document_automation_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "template_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "trigger_event" TEXT NOT NULL,
  "source_id" UUID,
  "auto_issue" BOOLEAN NOT NULL DEFAULT true,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "run_count" INTEGER NOT NULL DEFAULT 0,
  "last_run_at" TIMESTAMPTZ(6),
  "last_error" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_automation_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_automation_rules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "document_automation_rules_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "app"."document_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "document_automation_rules_company_trigger_idx" ON "app"."document_automation_rules" ("company_id", "trigger_event", "is_active");

CREATE TABLE IF NOT EXISTS "app"."document_studio_settings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "default_paper_size" TEXT NOT NULL DEFAULT 'A4',
  "thermal_width_mm" INTEGER NOT NULL DEFAULT 80,
  "default_language" TEXT NOT NULL DEFAULT 'bilingual',
  "default_currency" TEXT NOT NULL DEFAULT 'USD',
  "exchange_rate_khr" DOUBLE PRECISION NOT NULL DEFAULT 4100,
  "default_tax_rate_pct" DOUBLE PRECISION NOT NULL DEFAULT 10,
  "invoice_prefix" TEXT NOT NULL DEFAULT 'INV',
  "receipt_prefix" TEXT NOT NULL DEFAULT 'RCP',
  "school_prefix" TEXT NOT NULL DEFAULT 'EDU',
  "report_prefix" TEXT NOT NULL DEFAULT 'RPT',
  "footer_note_en" TEXT,
  "footer_note_km" TEXT,
  "business_reg_no" TEXT,
  "printer_adapter_mode" TEXT NOT NULL DEFAULT 'BROWSER_AND_PDF',
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_studio_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_studio_settings_company_id_key" UNIQUE ("company_id"),
  CONSTRAINT "document_studio_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
