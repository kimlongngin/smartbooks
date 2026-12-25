-- Nexora / AutoBooks AI Knowledge Acquisition, Hybrid RAG & Continuous Learning Schema
-- Forward-compatible with pgvector (HNSW) when PostgreSQL image includes pgvector;
-- immediately operational on standard PostgreSQL 16 via pg_trgm + tsvector + SQL cosine similarity.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Fast pure-SQL cosine similarity over DOUBLE PRECISION[] embeddings
CREATE OR REPLACE FUNCTION ai_cosine_similarity(a DOUBLE PRECISION[], b DOUBLE PRECISION[])
RETURNS DOUBLE PRECISION
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  n INT;
  dot DOUBLE PRECISION := 0;
  na DOUBLE PRECISION := 0;
  nb DOUBLE PRECISION := 0;
  i INT;
BEGIN
  n := array_length(a, 1);
  IF n IS NULL OR n <> array_length(b, 1) OR n = 0 THEN
    RETURN 0;
  END IF;
  FOR i IN 1..n LOOP
    dot := dot + a[i] * b[i];
    na := na + a[i] * a[i];
    nb := nb + b[i] * b[i];
  END LOOP;
  IF na = 0 OR nb = 0 THEN
    RETURN 0;
  END IF;
  RETURN dot / (sqrt(na) * sqrt(nb));
END;
$$;

CREATE TABLE IF NOT EXISTS ai_dataset_registry (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_url TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '1.0',
  license TEXT NOT NULL,
  commercial_use TEXT NOT NULL DEFAULT 'VERIFY_TERMS',
  download_date TIMESTAMPTZ,
  file_checksum TEXT,
  file_size_bytes BIGINT DEFAULT 0,
  record_count INT DEFAULT 0,
  language TEXT NOT NULL DEFAULT 'en',
  business_domain TEXT NOT NULL DEFAULT 'business_documents',
  scope TEXT NOT NULL DEFAULT 'GLOBAL_BUSINESS',
  intended_usage TEXT,
  processing_status TEXT NOT NULL DEFAULT 'REGISTERED',
  approval_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
  local_path TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_knowledge_bases (
  id TEXT PRIMARY KEY,
  company_id TEXT NULL,
  name TEXT NOT NULL,
  scope TEXT NOT NULL, -- GLOBAL_BUSINESS | NEXORA_SYSTEM | COMPANY_INTERNAL | CUSTOMER_FACING
  domain TEXT NOT NULL DEFAULT 'general',
  version INT NOT NULL DEFAULT 1,
  embedding_model TEXT NOT NULL DEFAULT 'bge-m3',
  embedding_dim INT NOT NULL DEFAULT 1024,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_knowledge_documents (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES ai_knowledge_bases(id) ON DELETE CASCADE,
  dataset_id TEXT NULL REFERENCES ai_dataset_registry(id) ON DELETE SET NULL,
  company_id TEXT NULL,
  scope TEXT NOT NULL,
  domain TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  title TEXT NOT NULL,
  source_url TEXT,
  license TEXT,
  content_hash TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  approval_status TEXT NOT NULL DEFAULT 'APPROVED',
  published_version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_kdocs_scope_company ON ai_knowledge_documents (scope, company_id, approval_status);
CREATE INDEX IF NOT EXISTS idx_ai_kdocs_hash ON ai_knowledge_documents (content_hash);

CREATE TABLE IF NOT EXISTS ai_knowledge_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES ai_knowledge_documents(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL REFERENCES ai_knowledge_bases(id) ON DELETE CASCADE,
  company_id TEXT NULL,
  scope TEXT NOT NULL,
  domain TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  chunk_index INT NOT NULL DEFAULT 0,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding DOUBLE PRECISION[],
  embedding_model TEXT NOT NULL,
  embedding_dim INT NOT NULL,
  tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', coalesce(content, ''))) STORED,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_kchunks_scope_company ON ai_knowledge_chunks (scope, company_id, domain);
CREATE INDEX IF NOT EXISTS idx_ai_kchunks_doc ON ai_knowledge_chunks (document_id);
CREATE INDEX IF NOT EXISTS idx_ai_kchunks_tsv ON ai_knowledge_chunks USING GIN (tsv);
CREATE INDEX IF NOT EXISTS idx_ai_kchunks_trgm ON ai_knowledge_chunks USING GIN (content gin_trgm_ops);

CREATE TABLE IF NOT EXISTS ai_indexing_jobs (
  id TEXT PRIMARY KEY,
  dataset_id TEXT NULL,
  kb_id TEXT NULL,
  status TEXT NOT NULL DEFAULT 'RUNNING',
  embedding_model TEXT NOT NULL,
  documents_processed INT NOT NULL DEFAULT 0,
  chunks_created INT NOT NULL DEFAULT 0,
  chunks_skipped INT NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS ai_evaluation_runs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  embedding_model TEXT NOT NULL,
  llm_model TEXT NOT NULL,
  mode TEXT NOT NULL, -- hybrid_rag | semantic_only | keyword_only | no_rag
  total_cases INT NOT NULL DEFAULT 0,
  recall_at_k DOUBLE PRECISION NOT NULL DEFAULT 0,
  mrr DOUBLE PRECISION NOT NULL DEFAULT 0,
  avg_latency_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  details JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_knowledge_feedback (
  id TEXT PRIMARY KEY,
  company_id TEXT NULL,
  user_id TEXT NULL,
  question TEXT NOT NULL,
  original_answer TEXT,
  corrected_answer TEXT,
  category TEXT NOT NULL DEFAULT 'CORRECTION',
  status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
  reviewed_by TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
