-- Cambodia GDT Tax & Compliance Module

CREATE TYPE "TaxReturnType" AS ENUM ('MONTHLY_TAX', 'ANNUAL_TOI', 'VAT_RETURN', 'WHT_RETURN', 'TOS_PAYROLL');
CREATE TYPE "TaxFilingStatus" AS ENUM ('DRAFT', 'VALIDATED', 'PENDING_REVIEW', 'APPROVED_FOR_FILING', 'FILED_CONFIRMED', 'PAID_CONFIRMED');
CREATE TYPE "TaxPaymentStatus" AS ENUM ('UNPAID', 'PARTIAL', 'PAID');

CREATE TABLE "tax_returns" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "return_type" "TaxReturnType" NOT NULL,
    "period_key" TEXT NOT NULL,
    "due_date" TIMESTAMP(3) NOT NULL,
    "rule_version_code" TEXT NOT NULL DEFAULT 'KH_TAX_2026_V1',
    "status" "TaxFilingStatus" NOT NULL DEFAULT 'DRAFT',
    "payment_status" "TaxPaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "source_summary" JSONB NOT NULL DEFAULT '{}',
    "nbc_exchange_rate" INTEGER NOT NULL DEFAULT 4100,
    "gross_sales_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "taxable_purchases_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "payroll_expense_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "wht_base_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "output_vat_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "input_vat_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "net_vat_payable_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "prepayment_toi_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "wht_payable_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "tos_payable_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "estimated_total_tax_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "estimated_total_tax_khr" BIGINT NOT NULL DEFAULT 0,
    "validation_issues" JSONB NOT NULL DEFAULT '[]',
    "reviewed_by_id" UUID,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_notes" TEXT,
    "gdt_portal_opened_at" TIMESTAMP(3),
    "gdt_portal_opened_by_id" UUID,
    "official_filing_ref" TEXT,
    "official_filed_at" TIMESTAMP(3),
    "official_filed_by_id" UUID,
    "official_payment_ref" TEXT,
    "official_paid_amount_khr" BIGINT,
    "official_paid_at" TIMESTAMP(3),
    "filing_notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tax_returns_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "tax_evidence_attachments" (
    "id" UUID NOT NULL,
    "tax_return_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'FILING_RECEIPT',
    "original_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage_path" TEXT NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tax_evidence_attachments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tax_returns_company_id_return_type_period_key_key" ON "tax_returns"("company_id", "return_type", "period_key");
CREATE INDEX "tax_returns_company_id_status_idx" ON "tax_returns"("company_id", "status");
CREATE INDEX "tax_returns_company_id_due_date_idx" ON "tax_returns"("company_id", "due_date");

CREATE INDEX "tax_evidence_attachments_tax_return_id_idx" ON "tax_evidence_attachments"("tax_return_id");
CREATE INDEX "tax_evidence_attachments_company_id_created_at_idx" ON "tax_evidence_attachments"("company_id", "created_at");

ALTER TABLE "tax_returns" ADD CONSTRAINT "tax_returns_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "tax_evidence_attachments" ADD CONSTRAINT "tax_evidence_attachments_tax_return_id_fkey" FOREIGN KEY ("tax_return_id") REFERENCES "tax_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "tax_evidence_attachments" ADD CONSTRAINT "tax_evidence_attachments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
