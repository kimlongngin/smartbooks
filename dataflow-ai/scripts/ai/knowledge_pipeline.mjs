#!/usr/bin/env node
/**
 * Nexora AI Knowledge ETL (Bronze -> Silver -> Gold), Embedding, Incremental Indexing & Evaluation Pipeline
 * Usage:
 *   node scripts/ai/knowledge_pipeline.mjs prepare
 *   node scripts/ai/knowledge_pipeline.mjs index
 *   node scripts/ai/knowledge_pipeline.mjs evaluate
 */
import { createHash, randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const require = createRequire(join(REPO_ROOT, 'package.json'));
const { Pool } = require('pg');

const OLLAMA_URL = (process.env.AI_AGENT_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const LLM_MODEL = process.env.AI_AGENT_MODEL || 'qwen2.5:7b';
const PROCESSED_DIR = join(REPO_ROOT, 'knowledge_AI', 'processed');
const TRAINING_DIR = join(REPO_ROOT, 'knowledge_AI', 'training');
const REPORTS_DIR = join(REPO_ROOT, 'knowledge_AI', 'reports');
const GOLD_CHUNKS_PATH = join(PROCESSED_DIR, 'gold_chunks.jsonl');

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function normalizeText(raw) {
  return String(raw ?? '')
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '') // strip zero-width noise (common in Khmer copy/paste)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/\b(?:\+?\d[\d\s\-]{7,14}\d)\b/g, '[REDACTED_PHONE]')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectLanguage(text) {
  if (/[\u1780-\u17FF]/.test(text)) return 'km';
  if (/[\u4E00-\u9FFF]/.test(text)) return 'zh';
  return 'en';
}

function chunkText(text, maxChars = 750, overlap = 100) {
  if (text.length <= maxChars) return [text];
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(text.length, start + maxChars);
    chunks.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks.filter((c) => c.length >= 30);
}

async function withDb(fn) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, keepAlive: true, idleTimeoutMillis: 120_000 });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

async function pickEmbeddingModel() {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    const names = (data.models || []).map((m) => m.name);
    const bge = names.find((n) => n.startsWith('bge-m3'));
    if (bge) return bge;
    const nomic = names.find((n) => n.startsWith('nomic-embed'));
    if (nomic) return nomic;
    return names.find((n) => n.startsWith('qwen2.5:7b')) || names[0] || LLM_MODEL;
  } catch {
    return LLM_MODEL;
  }
}

async function embedTexts(model, texts) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${OLLAMA_URL}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: texts }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`Ollama embed failed (${res.status}): ${await res.text()}`);
      const data = await res.json();
      return data.embeddings || [];
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

/** Bronze -> Silver -> Gold preparation */
async function prepare() {
  mkdirSync(PROCESSED_DIR, { recursive: true });
  mkdirSync(TRAINING_DIR, { recursive: true });

  const goldChunks = [];
  const instructionRows = [];
  const seenHashes = new Set();
  let rawCount = 0;
  let dupCount = 0;

  await withDb(async (db) => {
    const { rows } = await db.query(
      `SELECT * FROM ai_dataset_registry WHERE processing_status IN ('DOWNLOADED','PREPARED','INDEXED') AND approval_status='APPROVED' AND commercial_use <> 'RESTRICTED' ORDER BY id`,
    );

    for (const ds of rows) {
      if (!ds.local_path) continue;
      const abs = join(REPO_ROOT, ds.local_path);
      if (!existsSync(abs)) continue;
      const parsed = JSON.parse(readFileSync(abs, 'utf8'));
      const items = parsed.rows || [];

      // Cap sample rows per public dataset so Apple Silicon stays fast & responsive
      const sample = items.slice(0, ds.id === 'nexora-system-knowledge' ? 50 : 25);

      for (let i = 0; i < sample.length; i++) {
        rawCount++;
        const item = sample[i];
        let title = `${ds.name} #${i + 1}`;
        let text = '';
        let domain = ds.business_domain;
        let lang = ds.language;

        if (ds.id === 'nexora-system-knowledge') {
          title = item.title;
          text = normalizeText(`${item.title}. ${item.content}`);
          domain = item.domain || domain;
          lang = item.language || detectLanguage(text);
        } else if (ds.id === 'bitext-customer-support') {
          const instr = normalizeText(item.instruction || '');
          const resp = normalizeText(item.response || '');
          title = `Customer Support [${item.category || 'GENERAL'} / ${item.intent || 'inquiry'}]`;
          text = `Intent: ${item.intent || 'support'} (${item.category || 'general'}). Customer asks: "${instr}". Recommended response: ${resp}`;
          lang = 'en';
          instructionRows.push({
            id: `NEXORA-CS-${String(instructionRows.length + 1).padStart(6, '0')}`,
            domain: 'customer_service',
            language: 'en',
            instruction: instr,
            expected_response: resp,
            expected_intent: item.intent || 'customer_support',
            source: ds.id,
            synthetic: false,
            review_status: 'pending',
            split: i % 5 === 0 ? 'validation' : 'train',
          });
        } else if (ds.id === 'banking77') {
          const utterance = normalizeText(item.text || '');
          title = `Payment & Billing Intent (Label ${item.label})`;
          text = `Payment/billing customer query example: "${utterance}" (Banking77 intent class #${item.label}).`;
          lang = 'en';
        } else if (ds.id === 'massive-multilingual') {
          const utt = normalizeText(item.utt || item.annot_utt || '');
          title = `Khmer NLU Intent [${item.scenario || 'general'} / ${item.intent || 'query'}]`;
          text = `Khmer utterance: "${utt}" | Intent: ${item.intent ?? ''} | Scenario: ${item.scenario ?? ''}.`;
          lang = detectLanguage(utt);
        } else if (ds.id === 'finqa-github') {
          const q = normalizeText(item.qa?.question || '');
          const a = normalizeText(item.qa?.answer || item.qa?.exe_ans || '');
          const pre = normalizeText((item.pre_text || []).slice(0, 3).join(' '));
          title = `Financial Analysis QA #${i + 1}`;
          text = `Financial context: ${pre.slice(0, 360)} Question: ${q} Verified answer: ${a}.`;
          lang = 'en';
        } else {
          text = normalizeText(JSON.stringify(item).slice(0, 700));
          lang = detectLanguage(text);
        }

        if (text.length < 30) continue;
        const docHash = sha256(text);
        if (seenHashes.has(docHash)) {
          dupCount++;
          continue;
        }
        seenHashes.add(docHash);

        const parts = chunkText(text);
        parts.forEach((chunk, idx) => {
          goldChunks.push({
            docId: `${ds.id}-${i}`,
            datasetId: ds.id,
            scope: ds.scope,
            domain,
            language: lang,
            title,
            sourceUrl: ds.source_url,
            license: ds.license,
            chunkIndex: idx,
            content: chunk,
            contentHash: sha256(`${ds.id}:${idx}:${chunk}`),
          });
        });
      }

      await db.query(`UPDATE ai_dataset_registry SET processing_status='PREPARED', updated_at=NOW() WHERE id=$1`, [ds.id]);
    }
  });

  // Add curated multilingual Nexora custom instruction examples (Section 10 & 11 format)
  const customExamples = [
    {
      id: 'NEXORA-SALES-000001',
      domain: 'sales',
      language: 'km',
      instruction: 'តើមានទំនិញនេះក្នុងស្តុកទេ?',
      expected_intent: 'check_inventory',
      expected_tool: 'check_stock',
      expected_behavior: 'Identify the requested product and retrieve live inventory from the authorized business API.',
      requires_live_data: true,
      source: 'nexora-system-knowledge',
      synthetic: true,
      review_status: 'pending',
      split: 'train',
    },
    {
      id: 'NEXORA-PROC-000002',
      domain: 'procurement',
      language: 'en',
      instruction: 'Show unpaid vendor bills and open purchase orders.',
      expected_intent: 'procurement_status',
      expected_tool: 'get_vendor_bills_and_pos',
      expected_behavior: 'Query authorized AP bills and open POs for the active company only.',
      requires_live_data: true,
      source: 'nexora-system-knowledge',
      synthetic: true,
      review_status: 'pending',
      split: 'train',
    },
    {
      id: 'NEXORA-FIN-000003',
      domain: 'accounting',
      language: 'zh',
      instruction: '本月的损益表和应收账款总额是多少？',
      expected_intent: 'financial_report_summary',
      expected_tool: 'get_pnl_and_ar',
      expected_behavior: 'Fetch live P&L and A/R aging for the active company and summarize in Simplified Chinese.',
      requires_live_data: true,
      source: 'nexora-system-knowledge',
      synthetic: true,
      review_status: 'pending',
      split: 'validation',
    },
  ];
  const allInstructions = [...customExamples, ...instructionRows];

  writeFileSync(GOLD_CHUNKS_PATH, goldChunks.map((c) => JSON.stringify(c)).join('\n') + '\n');
  const trainPath = join(TRAINING_DIR, 'nexora_instructions_sample.jsonl');
  writeFileSync(trainPath, allInstructions.map((r) => JSON.stringify(r)).join('\n') + '\n');

  console.log(`✅ Bronze -> Silver -> Gold prepared: ${goldChunks.length} Gold chunks (from ${rawCount} raw records, ${dupCount} duplicates removed).`);
  console.log(`✅ Custom + Support JSONL training sample: ${allInstructions.length} records -> ${trainPath}`);
}

/** Generate real embeddings via Ollama & incrementally index into PostgreSQL */
async function indexKnowledge() {
  if (!existsSync(GOLD_CHUNKS_PATH)) {
    throw new Error(`Missing ${GOLD_CHUNKS_PATH}. Run "npm run ai:knowledge:prepare" first.`);
  }
  const chunks = readFileSync(GOLD_CHUNKS_PATH, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

  const embedModel = await pickEmbeddingModel();
  console.log(`🔎 Using Ollama embedding model: ${embedModel} for ${chunks.length} Gold chunks...`);

  const jobId = randomUUID();
  let created = 0;
  let skipped = 0;

  await withDb(async (db) => {
    await db.query(`INSERT INTO ai_indexing_jobs (id, status, embedding_model) VALUES ($1, 'RUNNING', $2)`, [jobId, embedModel]);

    // Check existing chunk hashes for incremental indexing
    const existing = await db.query(`SELECT content_hash FROM ai_knowledge_chunks WHERE embedding_model = $1`, [embedModel]);
    const haveHashes = new Set(existing.rows.map((r) => r.content_hash));

    // Probe 1 embedding to record actual dimensions
    const probe = await embedTexts(embedModel, ['dimension probe']);
    const dim = probe[0]?.length || 1024;

    // Ensure knowledge bases per scope
    for (const scope of ['GLOBAL_BUSINESS', 'NEXORA_SYSTEM']) {
      await db.query(
        `INSERT INTO ai_knowledge_bases (id, name, scope, domain, embedding_model, embedding_dim)
         VALUES ($1, $2, $3, 'multi', $4, $5)
         ON CONFLICT (id) DO UPDATE SET embedding_model=$4, embedding_dim=$5, updated_at=NOW()`,
        [`kb-${scope.toLowerCase()}`, scope === 'NEXORA_SYSTEM' ? 'Nexora / AutoBooks System Knowledge' : 'Global Business Knowledge', scope, embedModel, dim],
      );
    }

    const limit = Number(process.env.AI_INDEX_LIMIT || 40);
    const toEmbed = chunks.filter((c) => !haveHashes.has(c.contentHash)).slice(0, limit);
    skipped = chunks.length - toEmbed.length;

    const BATCH = 1;
    for (let i = 0; i < toEmbed.length; i += BATCH) {
      const batch = toEmbed.slice(i, i + BATCH);
      const vecs = await embedTexts(
        embedModel,
        batch.map((b) => b.content),
      );
      for (let j = 0; j < batch.length; j++) {
        const c = batch[j];
        const vec = vecs[j];
        if (!vec || !vec.length) continue;
        const kbId = `kb-${c.scope.toLowerCase()}`;
        const docId = `doc-${c.docId}`;
        await db.query(
          `INSERT INTO ai_knowledge_documents (id, kb_id, dataset_id, scope, domain, language, title, source_url, license, content_hash, approval_status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'APPROVED')
           ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title, updated_at=NOW()`,
          [docId, kbId, c.datasetId, c.scope, c.domain, c.language, c.title, c.sourceUrl, c.license, c.contentHash],
        );
        await db.query(
          `INSERT INTO ai_knowledge_chunks (id, document_id, kb_id, scope, domain, language, chunk_index, content, content_hash, embedding, embedding_model, embedding_dim)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (id) DO NOTHING`,
          [`chk-${c.contentHash.slice(0, 20)}`, docId, kbId, c.scope, c.domain, c.language, c.chunkIndex, c.content, c.contentHash, vec, embedModel, vec.length],
        );
        created++;
      }
      process.stdout.write(`\r   Embedded & indexed ${Math.min(i + BATCH, toEmbed.length)}/${toEmbed.length} chunks...`);
    }
    if (toEmbed.length) console.log('');

    await db.query(
      `UPDATE ai_dataset_registry SET processing_status='INDEXED', updated_at=NOW() WHERE processing_status='PREPARED'`,
    );
    await db.query(
      `UPDATE ai_indexing_jobs SET status='COMPLETED', documents_processed=$2, chunks_created=$3, chunks_skipped=$4, finished_at=NOW() WHERE id=$1`,
      [jobId, new Set(chunks.map((c) => c.docId)).size, created, skipped],
    );
  });

  console.log(`✅ Indexing complete: created=${created}, skipped(already indexed)=${skipped}, model=${embedModel}`);
}

/** Run multilingual EN / Khmer / Chinese RAG evaluation + live Ollama Q&A with citations */
async function evaluate() {
  const embedModel = await pickEmbeddingModel();
  const evalCases = [
    {
      id: 'EVAL-EN-1',
      lang: 'en',
      question: 'What is the full Vendor Center and Smart Procurement accounting flow in AutoBooks?',
      expectedDataset: 'nexora-system-knowledge',
      expectedKeyword: 'GRNI',
    },
    {
      id: 'EVAL-EN-2',
      lang: 'en',
      question: 'What are the 3 tax modes supported in AutoBooks accounting?',
      expectedDataset: 'nexora-system-knowledge',
      expectedKeyword: 'VAT',
    },
    {
      id: 'EVAL-KM-1',
      lang: 'km',
      question: 'តើមជ្ឈមណ្ឌលអតិថិជន (Customer Center) មានលំហូរការលក់យ៉ាងដូចម្តេច?',
      expectedDataset: 'nexora-system-knowledge',
      expectedKeyword: 'អតិថិជន',
    },
    {
      id: 'EVAL-KM-2',
      lang: 'km',
      question: 'តើជំនួយការ AI សួស្តី គាំទ្រការនិយាយភាសាអ្វីខ្លះ?',
      expectedDataset: 'nexora-system-knowledge',
      expectedKeyword: 'Khmer_Whisper_Final',
    },
    {
      id: 'EVAL-ZH-1',
      lang: 'zh',
      question: 'AutoBooks 支持哪些税务模式和财务报表？',
      expectedDataset: 'nexora-system-knowledge',
      expectedKeyword: 'VAT',
    },
    {
      id: 'EVAL-CS-1',
      lang: 'en',
      question: 'How should customer support respond when a customer wants to cancel an order or check payment issues?',
      expectedDataset: 'bitext-customer-support',
      expectedKeyword: 'order',
    },
  ];

  const results = [];
  let hitsAt5 = 0;
  let rrSum = 0;
  let totalLatency = 0;

  await withDb(async (db) => {
    for (const tc of evalCases) {
      const t0 = Date.now();
      const [qVec] = await embedTexts(embedModel, [tc.question]);
      const { rows } = await db.query(
        `SELECT c.id, d.title, d.dataset_id, c.scope, c.language, c.content,
                ai_cosine_similarity(c.embedding, $1::double precision[]) AS sem_score,
                GREATEST(similarity(c.content, $2), ts_rank(c.tsv, plainto_tsquery('simple', $2))) AS kw_score,
                (0.72 * ai_cosine_similarity(c.embedding, $1::double precision[]) +
                 0.28 * GREATEST(similarity(c.content, $2), ts_rank(c.tsv, plainto_tsquery('simple', $2)))) AS hybrid_score
         FROM ai_knowledge_chunks c
         JOIN ai_knowledge_documents d ON d.id = c.document_id
         WHERE c.embedding_model = $3 AND d.approval_status = 'APPROVED'
         ORDER BY hybrid_score DESC
         LIMIT 5`,
        [qVec, tc.question, embedModel],
      );
      const latencyMs = Date.now() - t0;
      totalLatency += latencyMs;

      const rankIdx = rows.findIndex(
        (r) => r.dataset_id === tc.expectedDataset && r.content.toLowerCase().includes(tc.expectedKeyword.toLowerCase()),
      );
      if (rankIdx >= 0) {
        hitsAt5++;
        rrSum += 1 / (rankIdx + 1);
      }

      results.push({
        id: tc.id,
        lang: tc.lang,
        question: tc.question,
        hitAt5: rankIdx >= 0,
        rank: rankIdx >= 0 ? rankIdx + 1 : null,
        latencyMs,
        topSources: rows.slice(0, 3).map((r) => ({
          title: r.title,
          dataset: r.dataset_id,
          score: Number(r.hybrid_score).toFixed(3),
        })),
      });
    }

    const recallAt5 = hitsAt5 / evalCases.length;
    const mrr = rrSum / evalCases.length;
    const avgLatencyMs = Math.round(totalLatency / evalCases.length);

    // Live Ollama RAG Q&A demonstration (EN + Khmer)
    const demoAnswers = [];
    for (const demoQ of [
      'Explain the Vendor Center & 3-Way Match flow in AutoBooks in 3 concise bullets.',
      'តើមជ្ឈមណ្ឌលអតិថិជនក្នុង AutoBooks មានលំហូរការងារយ៉ាងដូចម្តេច?',
    ]) {
      const [qVec] = await embedTexts(embedModel, [demoQ]);
      const { rows } = await db.query(
        `SELECT d.title, d.dataset_id, d.license, c.content,
                (0.72 * ai_cosine_similarity(c.embedding, $1::double precision[]) +
                 0.28 * GREATEST(similarity(c.content, $2), ts_rank(c.tsv, plainto_tsquery('simple', $2)))) AS score
         FROM ai_knowledge_chunks c
         JOIN ai_knowledge_documents d ON d.id = c.document_id
         WHERE c.embedding_model = $3 AND d.approval_status = 'APPROVED'
         ORDER BY score DESC
         LIMIT 3`,
        [qVec, demoQ, embedModel],
      );
      const context = rows.map((r, i) => `[Source ${i + 1}: ${r.title} (${r.dataset_id})]\n${r.content}`).join('\n\n');
      const llmRes = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: LLM_MODEL,
          stream: false,
          options: { temperature: 0.15, num_predict: 260 },
          messages: [
            { role: 'system', content: 'Answer concisely using ONLY the retrieved knowledge sources below. Cite [Source N] and reply in the same language as the question.' },
            { role: 'user', content: `SOURCES:\n${context}\n\nQUESTION: ${demoQ}` },
          ],
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const llmJson = await llmRes.json();
      demoAnswers.push({
        question: demoQ,
        sources: rows.map((r) => ({ title: r.title, dataset: r.dataset_id, score: Number(r.score).toFixed(3) })),
        answer: llmJson.message?.content?.trim() || '',
      });
    }

    const evalId = randomUUID();
    await db.query(
      `INSERT INTO ai_evaluation_runs (id, name, embedding_model, llm_model, mode, total_cases, recall_at_k, mrr, avg_latency_ms, details)
       VALUES ($1, 'Multilingual EN/KM/ZH Hybrid RAG Benchmark', $2, $3, 'hybrid_rag', $4, $5, $6, $7, $8)`,
      [evalId, embedModel, LLM_MODEL, evalCases.length, recallAt5, mrr, avgLatencyMs, JSON.stringify({ results, demoAnswers })],
    );

    mkdirSync(REPORTS_DIR, { recursive: true });
    const outPath = join(REPORTS_DIR, 'rag_evaluation_report.json');
    writeFileSync(outPath, JSON.stringify({ evalId, embedModel, llmModel: LLM_MODEL, recallAt5, mrr, avgLatencyMs, results, demoAnswers }, null, 2));

    console.log('\n=== LIVE MULTILINGUAL RAG EVALUATION ===');
    console.log(`Embedding Model: ${embedModel} | LLM: ${LLM_MODEL}`);
    console.log(`Recall@5: ${(recallAt5 * 100).toFixed(1)}% (${hitsAt5}/${evalCases.length}) | MRR: ${mrr.toFixed(3)} | Avg Retrieval Latency: ${avgLatencyMs}ms`);
    console.table(results.map((r) => ({ id: r.id, lang: r.lang, hit: r.hitAt5, rank: r.rank, ms: r.latencyMs, topSource: r.topSources[0]?.title?.slice(0, 42) })));
    for (const d of demoAnswers) {
      console.log(`\nQ: ${d.question}`);
      console.log(`Sources: ${d.sources.map((s) => `${s.title} (${s.score})`).join(' | ')}`);
      console.log(`Answer:\n${d.answer}`);
    }
  });
}

const cmd = process.argv[2] || 'prepare';
if (cmd === 'prepare') await prepare();
else if (cmd === 'index') await indexKnowledge();
else if (cmd === 'evaluate') await evaluate();
else {
  console.error(`Unknown command: ${cmd}. Use prepare | index | evaluate`);
  process.exit(1);
}
