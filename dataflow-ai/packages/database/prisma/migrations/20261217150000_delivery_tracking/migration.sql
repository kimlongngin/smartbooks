-- Delivery tracking: who took the order, tracking number, when it left / should arrive / arrived, failed tries.
ALTER TABLE "app"."sales_orders"
  ADD COLUMN "delivery_method"   TEXT,          -- DRIVER | COURIER | TAXI | PICKUP
  ADD COLUMN "courier_name"      TEXT,
  ADD COLUMN "tracking_number"   TEXT,
  ADD COLUMN "driver_name"       TEXT,
  ADD COLUMN "driver_phone"      TEXT,
  ADD COLUMN "sent_at"           TIMESTAMPTZ(3),
  ADD COLUMN "expected_at"       TIMESTAMPTZ(3),
  ADD COLUMN "delivered_at"      TIMESTAMPTZ(3),
  ADD COLUMN "delivery_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "delivery_issue"    TEXT;

-- Orders already sent / delivered: take the dates from their status history.
UPDATE "app"."sales_orders" o
   SET sent_at = h.at, delivery_attempts = GREATEST(o.delivery_attempts, 1)
  FROM (SELECT order_id, MAX(created_at) AS at FROM "app"."sales_order_status_history" WHERE to_status = 'SENT' GROUP BY order_id) h
 WHERE h.order_id = o.id AND o.status IN ('SENT', 'NOT_RECEIVED', 'RECEIVED', 'COMPLETED');
UPDATE "app"."sales_orders" SET delivered_at = received_confirmed_at WHERE received_confirmed_at IS NOT NULL;

CREATE INDEX "sales_orders_company_id_status_expected_at_idx" ON "app"."sales_orders"("company_id", "status", "expected_at");
