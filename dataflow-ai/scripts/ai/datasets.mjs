#!/usr/bin/env node
/**
 * Nexora AI Dataset Acquisition & Registry Engine (Bronze Layer)
 * Usage:
 *   node scripts/ai/datasets.mjs discover
 *   node scripts/ai/datasets.mjs download
 *   node scripts/ai/datasets.mjs validate
 */
import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const require = createRequire(join(REPO_ROOT, 'package.json'));
const { Client } = require('pg');

const MANIFEST_PATH = join(REPO_ROOT, 'knowledge_AI', 'registry', 'datasets.manifest.json');
const RAW_DIR = join(REPO_ROOT, 'knowledge_AI', 'raw');
const REPORTS_DIR = join(REPO_ROOT, 'knowledge_AI', 'reports');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function withDb(fn) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function fetchWithRetry(url, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Nexora-AI-Knowledge-Engine/1.0' },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
    }
  }
  throw lastErr;
}

/** Generate authoritative Nexora / AutoBooks System Knowledge from the real platform architecture (no secrets). */
function buildNexoraSystemDocs() {
  return [
    {
      id: 'nexora-sys-customers-flow',
      domain: 'sales',
      language: 'en',
      title: 'AutoBooks / Nexora Customer Center & Billing Workflow',
      content:
        'Customer Center manages customer profiles, contacts, credit limits, balances, and transaction history. The core sales flow is: Lead -> Customer -> Estimate (Quotation, non-posting) -> Sales Order -> Fulfillment Check -> Invoice (credit sale: Dr A/R, Cr Sales + VAT; Dr COGS, Cr Inventory) or Sales Receipt (cash sale: Dr Cash/Bank, Cr Sales) -> Statement / Finance Charges -> Receive Payment (Dr Bank/Cash, Cr A/R) -> Credit Memo / Refund. Automatic stock deduction runs on confirmed orders.',
    },
    {
      id: 'nexora-sys-customers-km',
      domain: 'sales',
      language: 'km',
      title: 'មជ្ឈមណ្ឌលអតិថិជន និងលំហូរការលក់ក្នុង AutoBooks',
      content:
        'មជ្ឈមណ្ឌលអតិថិជន (Customer Center) គ្រប់គ្រងព័ត៌មានអតិថិជន លេខទូរស័ព្ទ សមតុល្យជំពាក់ (A/R) និងប្រវត្តិទិញ។ លំហូរការងារ៖ លីដ (Lead) -> អតិថិជន -> សម្រង់តម្លៃ (Estimate) -> ការបញ្ជាទិញ -> វិក្កយបត្រ ឬបង្កាន់ដៃលក់ -> ទទួលប្រាក់ (Receive Payment) -> ការដឹកជញ្ជូន។ ប្រព័ន្ធកាត់ស្តុកដោយស្វ័យប្រវត្តិ និងកត់ត្រាចូលគណនេយ្យភ្លាមៗ។',
    },
    {
      id: 'nexora-sys-vendors-flow',
      domain: 'procurement',
      language: 'en',
      title: 'AutoBooks / Nexora Vendor Center & Smart Procurement Workflow',
      content:
        'Vendor Center mirrors QuickBooks purchasing with AI automation: Vendor Center -> Bill Tracker -> Enter Bills (Dr Expense/Inventory, Cr Accounts Payable) -> Pay Bills (Dr A/P, Cr Bank/Cash/KHQR) -> Create Purchase Orders (non-posting) -> Receive Items (GRN: Dr Inventory, Cr GRNI accrual) -> Enter Bill for Received Items (clears GRNI to A/P) -> 3-Way Match (PO vs GRN vs Bill tolerance checks) -> Returns & Vendor Credits. Purchase journal code is PJ.',
    },
    {
      id: 'nexora-sys-vendors-km',
      domain: 'procurement',
      language: 'km',
      title: 'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់ និងការទិញឆ្លាតវៃ (Smart Procurement)',
      content:
        'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់ (Vendor Center) ជួយគ្រប់គ្រងអ្នកផ្គត់ផ្គង់ សំណើទិញ (PR) ការប្រៀបធៀបសម្រង់តម្លៃ (RFQ) ប័ណ្ណបញ្ជាទិញ (PO) បង្កាន់ដៃទទួលទំនិញ (GRN) វិក្កយបត្រទិញ និងការផ្ទៀងផ្ទាត់ 3-Way Match។ អ្នកគ្រប់គ្រងអាចអនុម័តសំណើទិញ តាមដានវិក្កយបត្រជិតផុតកំណត់ (Bill Tracker) និងបង់ប្រាក់តាមធនាគារ សាច់ប្រាក់ ឬ KHQR។',
    },
    {
      id: 'nexora-sys-accounting-tax',
      domain: 'accounting',
      language: 'en',
      title: 'AutoBooks Accounting Engine, Reports & 3-Mode Tax Support',
      content:
        'AutoBooks includes a double-entry CIFRS-for-SMEs accounting engine with balanced journal entries, period locks, Profit & Loss (P&L), Balance Sheet, Trial Balance, General Ledger, Cash Flow, and A/R & A/P Aging reports. Companies can choose 3 tax modes in Settings: Tax-Connected (Standard 10% VAT, 1% Prepayment of Tax on Income PToI, Salary Tax), No-Tax (internal management only), or Both. All journal entries use idempotency keys and never allow unbalanced postings.',
    },
    {
      id: 'nexora-sys-accounting-zh',
      domain: 'accounting',
      language: 'zh',
      title: 'AutoBooks 财务会计、税务与多仓库库存指南',
      content:
        'AutoBooks 企业管理系统支持复式记账（损益表 P&L、资产负债表、试算平衡表、应收账款 A/R 与应付账款 A/P 账龄分析）、多仓库库存管理与调拨、供应商采购三单匹配（PO/GRN/账单），以及三种税务模式（连接税务标准10% VAT、无税内部管理、或双模式）。移动端支持 iPhone 与 iPad，支持英语、高棉语和中文语音提问。',
    },
    {
      id: 'nexora-sys-inventory-hr',
      domain: 'inventory',
      language: 'en',
      title: 'Multi-Warehouse Inventory, Barcode Scanning & HR/Payroll',
      content:
        'Inventory supports multiple warehouses, live stock balances per warehouse, stock transfers, barcode/QR scanning for receiving and shelf counting, Excel/CSV product import with sample templates, and low-stock alerts. HR & Payroll manages employee directory, QR door attendance stations, shift schedules, leave & overtime approvals, expense claims, and monthly payroll runs with automatic GL journal posting.',
    },
    {
      id: 'nexora-sys-voice-ai',
      domain: 'business_documents',
      language: 'km',
      title: 'ជំនួយការ AI សួស្តី (Ask Suosdey) ជាសំឡេង ខ្មែរ អង់គ្លេស និងចិន',
      content:
        'ជំនួយការ AI សួស្តី នៅលើវេបសាយ និងកម្មវិធីទូរស័ព្ទ/ថេប្លេត AutoBooks គាំទ្រការនិយាយសួរជាភាសាខ្មែរ (ប្រើ Khmer_Whisper_Final) អង់គ្លេស និងចិន ការដាក់សំណួរច្រើនជាជួរ (Question Queue) និងការស្តាប់ចម្លើយ។ AI ឆ្លើយផ្អែកលើទិន្នន័យពិតរបស់ក្រុមហ៊ុនតាមសិទ្ធិអ្នកប្រើប្រាស់ និងមិនបង្កើតតួលេខក្លែងក្លាយឡើយ។',
    },
  ];
}

async function discover() {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  await withDb(async (db) => {
    for (const d of manifest.datasets) {
      await db.query(
        `INSERT INTO ai_dataset_registry
          (id, name, source_type, source_url, version, license, commercial_use, language, business_domain, scope, intended_usage, approval_status, processing_status, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'REGISTERED',NOW())
         ON CONFLICT (id) DO UPDATE SET
           name=EXCLUDED.name, source_url=EXCLUDED.source_url, license=EXCLUDED.license,
           commercial_use=EXCLUDED.commercial_use, approval_status=EXCLUDED.approval_status,
           intended_usage=EXCLUDED.intended_usage, updated_at=NOW()`,
        [d.id, d.name, d.sourceType, d.sourceUrl, d.version, d.license, d.commercialUse, d.language, d.domain, d.scope, d.intendedUsage, d.approvalStatus],
      );
    }
  });
  console.log(`✅ Discovered & synced ${manifest.datasets.length} datasets into ai_dataset_registry.`);
  console.table(
    manifest.datasets.map((d) => ({
      id: d.id,
      license: d.license,
      commercial: d.commercialUse,
      approval: d.approvalStatus,
      autoSample: Boolean(d.autoDownloadSample),
    })),
  );
}

async function download() {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const results = [];

  for (const d of manifest.datasets) {
    if (!d.autoDownloadSample) continue;
    if (d.commercialUse === 'RESTRICTED' || d.approvalStatus !== 'APPROVED') {
      console.log(`⛔ Skipped ${d.id}: commercialUse=${d.commercialUse}, approval=${d.approvalStatus}`);
      continue;
    }

    const domainDir = join(RAW_DIR, d.domain);
    mkdirSync(domainDir, { recursive: true });
    const outPath = join(domainDir, `${d.id}.sample.json`);

    try {
      let payload;
      let recordCount = 0;

      if (d.sourceType === 'repository') {
        const docs = buildNexoraSystemDocs();
        payload = JSON.stringify({ datasetId: d.id, generatedAt: new Date().toISOString(), rows: docs }, null, 2);
        recordCount = docs.length;
      } else if (d.sourceType === 'huggingface' && d.sampleApiUrl) {
        const rawText = await fetchWithRetry(d.sampleApiUrl);
        const parsed = JSON.parse(rawText);
        const rows = (parsed.rows || []).map((r) => r.row || r);
        payload = JSON.stringify({ datasetId: d.id, sourceUrl: d.sourceUrl, fetchedAt: new Date().toISOString(), rows }, null, 2);
        recordCount = rows.length;
      } else if (d.sourceType === 'github' && d.sampleApiUrl) {
        const rawText = await fetchWithRetry(d.sampleApiUrl);
        const parsed = JSON.parse(rawText);
        const limit = d.maxSampleRecords || 60;
        const rows = Array.isArray(parsed) ? parsed.slice(0, limit) : [parsed];
        payload = JSON.stringify({ datasetId: d.id, sourceUrl: d.sourceUrl, fetchedAt: new Date().toISOString(), rows }, null, 2);
        recordCount = rows.length;
      } else {
        continue;
      }

      const buf = Buffer.from(payload, 'utf8');
      const checksum = sha256(buf);
      writeFileSync(outPath, buf);

      await withDb((db) =>
        db.query(
          `UPDATE ai_dataset_registry
           SET download_date=NOW(), file_checksum=$2, file_size_bytes=$3, record_count=$4,
               local_path=$5, processing_status='DOWNLOADED', updated_at=NOW()
           WHERE id=$1`,
          [d.id, checksum, buf.length, recordCount, outPath.replace(`${REPO_ROOT}/`, '')],
        ),
      );
      console.log(`✅ Downloaded [${d.id}] -> ${recordCount} records (${(buf.length / 1024).toFixed(1)} KB, sha256=${checksum.slice(0, 12)}…)`);
      results.push({ id: d.id, ok: true, records: recordCount, bytes: buf.length, checksum });
    } catch (err) {
      console.log(`⚠️ Failed [${d.id}]: ${err.message}`);
      await withDb((db) =>
        db.query(`UPDATE ai_dataset_registry SET processing_status='DOWNLOAD_FAILED', notes=$2, updated_at=NOW() WHERE id=$1`, [d.id, err.message]),
      );
      results.push({ id: d.id, ok: false, error: err.message });
    }
  }
  return results;
}

async function validate() {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const report = { generatedAt: new Date().toISOString(), datasets: [], warnings: [] };

  await withDb(async (db) => {
    const { rows } = await db.query(`SELECT * FROM ai_dataset_registry ORDER BY id`);
    for (const r of rows) {
      const entry = {
        id: r.id,
        license: r.license,
        commercialUse: r.commercial_use,
        approvalStatus: r.approval_status,
        processingStatus: r.processing_status,
        recordCount: r.record_count,
        checksumValid: null,
      };
      if (r.local_path) {
        const abs = join(REPO_ROOT, r.local_path);
        if (existsSync(abs)) {
          const actual = sha256(readFileSync(abs));
          entry.checksumValid = actual === r.file_checksum;
          entry.sizeBytes = statSync(abs).size;
          if (!entry.checksumValid) report.warnings.push(`Checksum mismatch on ${r.id}`);
        } else {
          entry.checksumValid = false;
          report.warnings.push(`Missing local file for ${r.id}: ${r.local_path}`);
        }
      }
      if (r.commercial_use === 'RESTRICTED') {
        report.warnings.push(`Dataset ${r.id} blocked for commercial use (${r.license})`);
      }
      report.datasets.push(entry);
    }
  });

  // Also include local model license audit
  report.localModels = manifest.installedLocalModels;
  mkdirSync(REPORTS_DIR, { recursive: true });
  const out = join(REPORTS_DIR, 'data_quality_report.json');
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(`✅ Validation complete -> ${out}`);
  console.log(`   Datasets verified: ${report.datasets.filter((d) => d.checksumValid === true).length}, warnings: ${report.warnings.length}`);
}

const cmd = process.argv[2] || 'discover';
if (cmd === 'discover') await discover();
else if (cmd === 'download') await download();
else if (cmd === 'validate') await validate();
else {
  console.error(`Unknown command: ${cmd}. Use discover | download | validate`);
  process.exit(1);
}
