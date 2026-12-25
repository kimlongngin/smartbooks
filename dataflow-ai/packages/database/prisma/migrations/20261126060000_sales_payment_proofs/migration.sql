-- Proof of payment uploaded by customers on the public pay page (private files, staff-only access)
CREATE TABLE IF NOT EXISTS "app"."sales_payment_proofs" (
  "id" UUID NOT NULL,
  "company_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "stored_name" TEXT NOT NULL,
  "original_name" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "payer_name" TEXT,
  "reference" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_payment_proofs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "sales_payment_proofs_company_id_order_id_idx" ON "app"."sales_payment_proofs"("company_id", "order_id");
DO $$ BEGIN
  ALTER TABLE "app"."sales_payment_proofs" ADD CONSTRAINT "sales_payment_proofs_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "app"."sales_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
