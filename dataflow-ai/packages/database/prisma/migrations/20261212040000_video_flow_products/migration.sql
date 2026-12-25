-- AI Video Flow: link a workflow to the stock products it promotes.
ALTER TABLE "app"."ai_video_workflows" ADD COLUMN IF NOT EXISTS "product_ids" JSONB NOT NULL DEFAULT '[]';
