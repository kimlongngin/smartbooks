CREATE TABLE IF NOT EXISTS "social_comments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "social_post_id" UUID,
    "product_id" UUID,
    "platform" TEXT NOT NULL DEFAULT 'FACEBOOK',
    "author_name" TEXT NOT NULL,
    "author_handle" TEXT,
    "author_phone" TEXT,
    "message" TEXT NOT NULL,
    "reply_text" TEXT,
    "replied_at" TIMESTAMP(3),
    "replied_by_name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "order_intent" BOOLEAN NOT NULL DEFAULT false,
    "linked_order_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_comments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "social_comments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "social_comments_social_post_id_fkey" FOREIGN KEY ("social_post_id") REFERENCES "social_posts"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "social_comments_company_id_status_created_at_idx" ON "social_comments"("company_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "social_comments_social_post_id_idx" ON "social_comments"("social_post_id");

CREATE TABLE IF NOT EXISTS "social_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'FACEBOOK_MESSENGER',
    "thread_key" TEXT NOT NULL,
    "customer_name" TEXT NOT NULL,
    "customer_phone" TEXT,
    "product_id" UUID,
    "direction" TEXT NOT NULL DEFAULT 'INBOUND',
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "linked_order_id" UUID,
    "sent_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "social_messages_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "social_messages_company_id_thread_key_created_at_idx" ON "social_messages"("company_id", "thread_key", "created_at");
CREATE INDEX IF NOT EXISTS "social_messages_company_id_status_created_at_idx" ON "social_messages"("company_id", "status", "created_at");
