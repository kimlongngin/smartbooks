CREATE TABLE "app"."order_alert_seen" (
    "user_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "area" TEXT NOT NULL,
    "seen_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "order_alert_seen_pkey" PRIMARY KEY ("user_id","company_id","area")
);
