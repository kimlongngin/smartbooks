import { config } from '../config';
import { prisma } from './core';

export type KnowledgeScope = 'GLOBAL_BUSINESS' | 'NEXORA_SYSTEM' | 'COMPANY_INTERNAL' | 'CUSTOMER_FACING';

export interface RagChunkHit {
  id: string;
  documentId: string;
  datasetId: string | null;
  title: string;
  scope: string;
  domain: string;
  language: string;
  content: string;
  sourceUrl: string | null;
  license: string | null;
  semanticScore: number;
  keywordScore: number;
  hybridScore: number;
}

let cachedEmbedModel: string | null = null;

export async function resolveEmbeddingModel(): Promise<string> {
  if (cachedEmbedModel) return cachedEmbedModel;
  try {
    const res = await fetch(`${config.aiAgent.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(4000) });
    const data = (await res.json()) as { models?: { name: string }[] };
    const names = (data.models ?? []).map((m) => m.name);
    cachedEmbedModel =
      names.find((n) => n.startsWith('bge-m3')) ??
      names.find((n) => n.startsWith('nomic-embed')) ??
      names.find((n) => n.startsWith(config.aiAgent.model)) ??
      names[0] ??
      config.aiAgent.model;
  } catch {
    cachedEmbedModel = config.aiAgent.model;
  }
  return cachedEmbedModel;
}

export async function embedQuery(text: string): Promise<{ model: string; vector: number[] } | null> {
  const model = await resolveEmbeddingModel();
  try {
    const res = await fetch(`${config.aiAgent.ollamaUrl}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: [text] }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { embeddings?: number[][] };
    const vector = data.embeddings?.[0];
    return vector?.length ? { model, vector } : null;
  } catch {
    return null;
  }
}

/**
 * Tenant-isolated, scope-filtered Hybrid Semantic + Keyword RAG search over PostgreSQL ai_knowledge_chunks.
 * - Customer-facing agents MUST pass scopes=['CUSTOMER_FACING'] (never GLOBAL_BUSINESS internal or COMPANY_INTERNAL).
 * - Internal ERP staff may query ['NEXORA_SYSTEM', 'GLOBAL_BUSINESS', 'COMPANY_INTERNAL'] scoped to their companyId.
 */
export async function searchKnowledge(params: {
  query: string;
  companyId?: string | null;
  scopes: KnowledgeScope[];
  domain?: string | null;
  topK?: number;
}): Promise<{ model: string; hits: RagChunkHit[]; latencyMs: number }> {
  const t0 = Date.now();
  const topK = Math.min(Math.max(params.topK ?? 5, 1), 20);
  const embedded = await embedQuery(params.query);
  const model = embedded?.model ?? (await resolveEmbeddingModel());

  const rows = embedded
    ? await prisma.$queryRawUnsafe<
        {
          id: string;
          document_id: string;
          dataset_id: string | null;
          title: string;
          scope: string;
          domain: string;
          language: string;
          content: string;
          source_url: string | null;
          license: string | null;
          sem_score: number;
          kw_score: number;
          hybrid_score: number;
        }[]
      >(
        `SELECT c.id, c.document_id, d.dataset_id, d.title, c.scope, c.domain, c.language, c.content, d.source_url, d.license,
                ai_cosine_similarity(c.embedding, $1::double precision[]) AS sem_score,
                GREATEST(similarity(c.content, $2), ts_rank(c.tsv, plainto_tsquery('simple', $2))) AS kw_score,
                (0.72 * ai_cosine_similarity(c.embedding, $1::double precision[]) +
                 0.28 * GREATEST(similarity(c.content, $2), ts_rank(c.tsv, plainto_tsquery('simple', $2)))) AS hybrid_score
         FROM ai_knowledge_chunks c
         JOIN ai_knowledge_documents d ON d.id = c.document_id
         WHERE d.approval_status = 'APPROVED'
           AND c.embedding_model = $3
           AND c.scope = ANY($4::text[])
           AND (c.company_id IS NULL OR c.company_id = $5)
           AND ($6::text IS NULL OR c.domain = $6)
         ORDER BY hybrid_score DESC
         LIMIT $7`,
        embedded.vector,
        params.query,
        model,
        params.scopes,
        params.companyId ?? null,
        params.domain ?? null,
        topK,
      )
    : await prisma.$queryRawUnsafe<
        {
          id: string;
          document_id: string;
          dataset_id: string | null;
          title: string;
          scope: string;
          domain: string;
          language: string;
          content: string;
          source_url: string | null;
          license: string | null;
          sem_score: number;
          kw_score: number;
          hybrid_score: number;
        }[]
      >(
        `SELECT c.id, c.document_id, d.dataset_id, d.title, c.scope, c.domain, c.language, c.content, d.source_url, d.license,
                0::double precision AS sem_score,
                GREATEST(similarity(c.content, $1), ts_rank(c.tsv, plainto_tsquery('simple', $1))) AS kw_score,
                GREATEST(similarity(c.content, $1), ts_rank(c.tsv, plainto_tsquery('simple', $1))) AS hybrid_score
         FROM ai_knowledge_chunks c
         JOIN ai_knowledge_documents d ON d.id = c.document_id
         WHERE d.approval_status = 'APPROVED'
           AND c.scope = ANY($2::text[])
           AND (c.company_id IS NULL OR c.company_id = $3)
           AND ($4::text IS NULL OR c.domain = $4)
         ORDER BY hybrid_score DESC
         LIMIT $5`,
        params.query,
        params.scopes,
        params.companyId ?? null,
        params.domain ?? null,
        topK,
      );

  return {
    model,
    latencyMs: Date.now() - t0,
    hits: rows.map((r) => ({
      id: r.id,
      documentId: r.document_id,
      datasetId: r.dataset_id,
      title: r.title,
      scope: r.scope,
      domain: r.domain,
      language: r.language,
      content: r.content,
      sourceUrl: r.source_url,
      license: r.license,
      semanticScore: Number(r.sem_score ?? 0),
      keywordScore: Number(r.kw_score ?? 0),
      hybridScore: Number(r.hybrid_score ?? 0),
    })),
  };
}
