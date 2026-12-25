ALTER TABLE "app"."supplier_bills" ADD COLUMN "receipt_url" TEXT, ADD COLUMN "receipt_read" JSONB, ADD COLUMN "approved_by_name" TEXT, ADD COLUMN "approved_at" TIMESTAMP(3);

CREATE TABLE "app"."expense_claims" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "expense_date" TIMESTAMP(3) NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'OTHER',
  "merchant" TEXT,
  "description" TEXT,
  "amount_usd" DECIMAL(18,2) NOT NULL,
  "receipt_url" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "pay_via" TEXT,
  "period_key" TEXT,
  "payroll_adjustment_id" UUID,
  "decided_by_id" UUID,
  "decided_by_name" TEXT,
  "decided_at" TIMESTAMP(3),
  "reject_reason" TEXT,
  "paid_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "expense_claims_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "expense_claims_company_id_status_created_at_idx" ON "app"."expense_claims"("company_id", "status", "created_at");
CREATE INDEX "expense_claims_company_id_employee_id_created_at_idx" ON "app"."expense_claims"("company_id", "employee_id", "created_at");
ALTER TABLE "app"."expense_claims" ADD CONSTRAINT "expense_claims_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "app"."expense_claims" ADD CONSTRAINT "expense_claims_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "app"."employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
