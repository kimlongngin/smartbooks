import { Router } from 'express';
import { thinkingOff, withoutThinking } from '../lib/ollamaText';
import { ah, HttpError, prisma } from '../lib/core';
import { requireAuth } from '../middleware/auth';
import { resolveActiveCompany } from '../middleware/company';
import { searchKnowledge, type KnowledgeScope } from '../lib/ragService';
import { config } from '../config';

/**
 * AI Knowledge Acquisition, Dataset Registry, Hybrid RAG Search & Evaluation API (/api/v1/knowledge)
 */
export const aiKnowledgeRouter = Router();
aiKnowledgeRouter.use(requireAuth);

aiKnowledgeRouter.get(
  '/datasets',
  ah(async (_req, res) => {
    const items = await prisma.$queryRawUnsafe(`SELECT * FROM ai_dataset_registry ORDER BY approval_status ASC, id ASC`);
    res.json({ items });
  }),
);

aiKnowledgeRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: false });
    const [datasets, docs, chunks, jobs, evals] = await Promise.all([
      prisma.$queryRawUnsafe<{ total: number; indexed: number; rejected: number }[]>(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE processing_status = 'INDEXED')::int AS indexed,
                COUNT(*) FILTER (WHERE approval_status = 'REJECTED')::int AS rejected
         FROM ai_dataset_registry`,
      ),
      prisma.$queryRawUnsafe<{ total: number }[]>(
        `SELECT COUNT(*)::int AS total FROM ai_knowledge_documents WHERE company_id IS NULL OR company_id = $1`,
        company?.id ?? null,
      ),
      prisma.$queryRawUnsafe<{ total: number; model: string | null }[]>(
        `SELECT COUNT(*)::int AS total, MAX(embedding_model) AS model FROM ai_knowledge_chunks WHERE company_id IS NULL OR company_id = $1`,
        company?.id ?? null,
      ),
      prisma.$queryRawUnsafe(`SELECT * FROM ai_indexing_jobs ORDER BY started_at DESC LIMIT 10`),
      prisma.$queryRawUnsafe(`SELECT id, name, embedding_model, llm_model, mode, total_cases, recall_at_k, mrr, avg_latency_ms, created_at FROM ai_evaluation_runs ORDER BY created_at DESC LIMIT 10`),
    ]);
    res.json({
      datasets: datasets[0] ?? { total: 0, indexed: 0, rejected: 0 },
      documentsCount: docs[0]?.total ?? 0,
      chunksCount: chunks[0]?.total ?? 0,
      embeddingModel: chunks[0]?.model ?? null,
      recentJobs: jobs,
      recentEvaluations: evals,
    });
  }),
);

aiKnowledgeRouter.post(
  '/search',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: false });
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query) throw new HttpError(400, 'query is required');
    const requestedScopes = Array.isArray(req.body?.scopes) ? req.body.scopes : ['NEXORA_SYSTEM', 'GLOBAL_BUSINESS', 'COMPANY_INTERNAL'];
    const allowed: KnowledgeScope[] = ['GLOBAL_BUSINESS', 'NEXORA_SYSTEM', 'COMPANY_INTERNAL', 'CUSTOMER_FACING'];
    const scopes = requestedScopes.filter((s: unknown): s is KnowledgeScope => typeof s === 'string' && allowed.includes(s as KnowledgeScope));
    const out = await searchKnowledge({
      query,
      companyId: company?.id ?? null,
      scopes: scopes.length ? scopes : ['NEXORA_SYSTEM', 'GLOBAL_BUSINESS'],
      domain: typeof req.body?.domain === 'string' ? req.body.domain : null,
      topK: typeof req.body?.topK === 'number' ? req.body.topK : 5,
    });
    res.json(out);
  }),
);

aiKnowledgeRouter.post(
  '/ask',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: false });
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question) throw new HttpError(400, 'question is required');
    const search = await searchKnowledge({
      query: question,
      companyId: company?.id ?? null,
      scopes: ['NEXORA_SYSTEM', 'GLOBAL_BUSINESS', 'COMPANY_INTERNAL'],
      topK: 4,
    });
    const context = search.hits
      .map((h, i) => `[Source ${i + 1}: ${h.title} (${h.datasetId || h.scope})]\n${h.content}`)
      .join('\n\n');

    const llmRes = await fetch(`${config.aiAgent.ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.aiAgent.model,
        stream: false,
        ...thinkingOff(config.aiAgent.model),
        options: { temperature: 0.15, num_predict: 320 },
        messages: [
          {
            role: 'system',
            content:
              'You are Nexora / AutoBooks AI Knowledge Assistant. Answer accurately and concisely using ONLY the retrieved SOURCES below. Cite [Source N]. Reply in the same language as the user question (Khmer, English, or Chinese). Never fabricate numbers or legal rules.',
          },
          { role: 'user', content: `SOURCES:\n${context}\n\nQUESTION: ${question}` },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const llmJson = (await llmRes.json()) as { message?: { content?: string } };
    res.json({
      answer: withoutThinking(llmJson.message?.content ?? ''),
      embeddingModel: search.model,
      llmModel: config.aiAgent.model,
      retrievalLatencyMs: search.latencyMs,
      sources: search.hits.map((h) => ({
        title: h.title,
        datasetId: h.datasetId,
        scope: h.scope,
        language: h.language,
        license: h.license,
        score: Number(h.hybridScore.toFixed(3)),
      })),
    });
  }),
);
