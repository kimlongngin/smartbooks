-- Dynamic KHQR codes shown on order pay pages: kept so payments are verified after an API restart and in the
-- background after the customer closed the page (before, they lived only in the API's memory).
CREATE TABLE app.order_khqr_codes (
  id uuid NOT NULL,
  company_id uuid NOT NULL,
  order_id uuid NOT NULL,
  khqr_payload text NOT NULL,
  khqr_md5 text NOT NULL,
  amount_cents integer NOT NULL,
  currency text NOT NULL,
  account_name text NOT NULL,
  bank text NOT NULL,
  recipient_account_id text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE',
  expires_at timestamp(3) NOT NULL,
  last_checked_at timestamp(3),
  paid_at timestamp(3),
  created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT order_khqr_codes_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX order_khqr_codes_khqr_md5_key ON app.order_khqr_codes (khqr_md5);
CREATE INDEX order_khqr_codes_order_id_status_idx ON app.order_khqr_codes (order_id, status);
CREATE INDEX order_khqr_codes_status_expires_at_idx ON app.order_khqr_codes (status, expires_at);
ALTER TABLE app.order_khqr_codes ADD CONSTRAINT order_khqr_codes_company_id_fkey FOREIGN KEY (company_id) REFERENCES app.companies(id) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE app.order_khqr_codes ADD CONSTRAINT order_khqr_codes_order_id_fkey FOREIGN KEY (order_id) REFERENCES app.sales_orders(id) ON DELETE CASCADE ON UPDATE CASCADE;
