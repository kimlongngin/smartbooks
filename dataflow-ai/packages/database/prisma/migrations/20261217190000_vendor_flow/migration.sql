-- Vendor flow (QuickBooks style): vendor default expense account, receipt lines that know how much is billed,
-- bill lines that point at the receipt line they bill, and the cash/bank account a vendor payment left from.
ALTER TABLE app.vendors ADD COLUMN IF NOT EXISTS default_expense_account_code text;

ALTER TABLE app.goods_receipt_lines ADD COLUMN IF NOT EXISTS billed_qty integer NOT NULL DEFAULT 0;

ALTER TABLE app.supplier_bill_lines ADD COLUMN IF NOT EXISTS goods_receipt_line_id uuid;
ALTER TABLE app.supplier_bill_lines ADD COLUMN IF NOT EXISTS account_code text;
CREATE INDEX IF NOT EXISTS supplier_bill_lines_grn_line_idx ON app.supplier_bill_lines (goods_receipt_line_id);

ALTER TABLE app.vendor_payments ADD COLUMN IF NOT EXISTS ledger_account_code text;
