-- Post once → Telegram channel, Facebook Page and TikTok; per-post tracked order links.
ALTER TABLE "social_accounts" ADD COLUMN "publish_mode" TEXT NOT NULL DEFAULT 'API',
  ADD COLUMN "refresh_token_encrypted" TEXT;

ALTER TABLE "social_posts" ADD COLUMN "video_url" TEXT,
  ADD COLUMN "campaign_id" UUID,
  ADD COLUMN "campaign_name" TEXT,
  ADD COLUMN "tracking_code" TEXT,
  ADD COLUMN "clicks" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "external_publish_id" TEXT;
CREATE UNIQUE INDEX "social_posts_tracking_code_key" ON "social_posts"("tracking_code");
CREATE INDEX "social_posts_company_id_campaign_id_idx" ON "social_posts"("company_id", "campaign_id");

ALTER TABLE "sales_orders" ADD COLUMN "social_post_id" UUID;
CREATE INDEX "sales_orders_social_post_id_idx" ON "sales_orders"("social_post_id");
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_social_post_id_fkey" FOREIGN KEY ("social_post_id") REFERENCES "social_posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
