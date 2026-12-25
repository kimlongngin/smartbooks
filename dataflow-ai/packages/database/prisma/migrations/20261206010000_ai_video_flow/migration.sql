-- CreateTable: ai_video_workflows
CREATE TABLE IF NOT EXISTS "ai_video_workflows" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL DEFAULT 'Workflow 1',
    "template_key" TEXT NOT NULL DEFAULT 'CUSTOM',
    "aspect_ratio" TEXT NOT NULL DEFAULT '9:16',
    "nodes" JSONB NOT NULL DEFAULT '[]',
    "edges" JSONB NOT NULL DEFAULT '[]',
    "final_video_url" TEXT,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_video_workflows_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ai_video_workflows_company_id_updated_at_idx"
  ON "ai_video_workflows"("company_id", "updated_at");

-- CreateTable: ai_video_jobs
CREATE TABLE IF NOT EXISTS "ai_video_jobs" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "node_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT '',
    "prompt" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "output_url" TEXT,
    "mime_type" TEXT,
    "latency_ms" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_video_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ai_video_jobs_company_id_workflow_id_created_at_idx"
  ON "ai_video_jobs"("company_id", "workflow_id", "created_at");
