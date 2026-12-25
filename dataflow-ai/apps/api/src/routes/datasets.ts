import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { RULE_TYPES, type RuleType } from '@dataflow/shared';
import type { Prisma as P } from '@dataflow/database';
import { validateRuleParams, type RuleSpec } from '@dataflow/etl-engine';
import { ETL_STAGES } from '@dataflow/shared';
import { config } from '../config';
import { reserveQuota } from '../lib/subscriptions';
import * as XLSX from 'xlsx';
import { sanitizeExportCell } from '@dataflow/shared';
import { executeRecords, type GenericColumn } from '@dataflow/dashboard-engine';
import { prisma, ah, parse, HttpError, audit, paging, notFound, getQueue, getSetting, businessPool, readerPool, getCompanyName, fileSlug, forbidden } from '../lib/core';
import { requireAuth, datasetForUser, isAdmin } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { analyzeSheet, previewRules } from '../lib/workbooks';
import { buildDatasetSqlExplorer } from '../lib/datasetSqlExplorer';
import {
  generateDatasetExcelTemplate,
  getDatasetEntrySchema,
  insertDatasetRows,
  parseUploadedExcelRows,
} from '../lib/datasetDataEntry';

const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

export const datasetsRouter = Router();
datasetsRouter.use(requireAuth);

const createSchema = z.object({
  fileId: z.string().uuid(),
  sheetName: z.string().min(1).max(200),
  headerRow: z.number().int().min(1).max(1000).optional(),
  name: z.string().min(1).max(200).optional(),
});

/** Creates a dataset from a sheet: full extraction, deterministic profiling, suggested rules. */
datasetsRouter.post(
  '/',
  ah(async (req, res) => {
    const body = parse(createSchema, req.body);
    const file = await prisma.uploadedFile.findUnique({ where: { id: body.fileId } });
    if (!file || file.status !== 'PARSED') throw notFound('File');
    let companyId = file.companyId;
    if (companyId) {
      const ctx = await resolveActiveCompany(req, { explicitCompanyId: companyId, required: true });
      assertCompanyRole(req, ctx!, 'MEMBER');
    } else if (file.ownerId !== req.user!.id && !isAdmin(req)) {
      throw notFound('File');
    } else {
      const ctx = await resolveActiveCompany(req, { required: false });
      companyId = ctx?.id ?? null;
    }
    if (!(file.sheets as { name: string }[]).some((s) => s.name === body.sheetName)) throw notFound('Sheet');
    const t0 = Date.now();
    const ex = await analyzeSheet(`${companyId ?? 'global'}:${file.id}`, file.storedPath, file.extension, config.maxSheetRows, body.sheetName, body.headerRow);
    if (ex.rowCount === 0) throw new HttpError(422, 'The selected sheet has no data rows below the header');
    if (ex.rowCount > config.maxSheetRows || !ex.profile) throw new HttpError(413, `Sheet has ${ex.rowCount} rows; the limit is ${config.maxSheetRows}`);
    const { profile, suggestions } = ex;
    const durationMs = Date.now() - t0;
    const storageKind = profile.classification.type === 'beverage_sales' ? 'sales_3nf' : 'generic';
    const baseName = body.name ?? `${file.originalName.replace(/\.[^.]+$/, '')}${(file.sheets as unknown[]).length > 1 ? ` / ${body.sheetName}` : ''}`;

    const dataset = await prisma.$transaction(async (tx) => {
      const ds = await tx.dataset.create({
        data: {
          ownerId: req.user!.id,
          companyId,
          fileId: file.id,
          name: baseName.slice(0, 200),
          sheetName: body.sheetName,
          headerRow: ex.headerRow,
          status: 'PROFILED',
          classification: profile.classification.type,
          classificationConfidence: profile.classification.confidence,
          classificationEvidence: profile.classification.evidence as P.InputJsonValue,
          storageKind,
          rowCount: profile.rowCount,
          columnCount: profile.columnCount,
          qualityScore: profile.metrics.score,
          profileSummary: {
            metrics: profile.metrics,
            duplicateRowCount: profile.duplicateRowCount,
            potentialKeys: profile.potentialKeys,
            crossField: profile.crossField,
            durationMs,
            engine: 'deterministic-profiler v1 (no AI service configured)',
          } as unknown as P.InputJsonValue,
        },
      });
      await tx.datasetColumn.createMany({
        data: profile.columns.map((c) => ({
          datasetId: ds.id,
          position: c.position,
          sourceName: c.sourceName,
          normalizedName: c.normalizedName,
          inferredType: c.inferredType,
          semanticRole: c.semanticRole,
          canonicalField: c.canonicalField,
          isSensitive: c.isSensitive,
          nullCount: c.nullCount,
          distinctCount: c.distinctCount,
          invalidCount: c.invalidCount,
          stats: { ...c.stats, whitespaceCount: c.whitespaceCount, numericTextCount: c.numericTextCount, caseVariantGroups: c.caseVariantGroups, nonNullCount: c.nonNullCount } as P.InputJsonValue,
          sampleValues: c.sampleValues as P.InputJsonValue,
        })),
      });
      await tx.dataQualityResult.createMany({
        data: profile.findings.map((f) => ({ datasetId: ds.id, checkType: f.checkType, severity: f.severity, columnName: f.columnName, affectedRows: f.affectedRows, message: f.message, details: f.details as P.InputJsonValue })),
      });
      await tx.transformationRule.createMany({
        data: suggestions.map((s) => ({
          datasetId: ds.id,
          ruleType: s.ruleType,
          columnName: s.columnName,
          params: s.params as P.InputJsonValue,
          origin: 'SYSTEM_SUGGESTED',
          status: 'SUGGESTED',
          orderIndex: s.orderIndex,
          touchesSensitive: s.touchesSensitive,
          rationale: s.rationale,
          affectedRows: s.affectedRows,
        })),
      });
      return ds;
    });
    await audit(req, 'dataset.create', 'dataset', dataset.id, { fileId: file.id, sheet: body.sheetName, classification: profile.classification.type });
    res.status(201).json({ dataset });
  }),
);

datasetsRouter.get(
  '/',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const q = parse(z.object({ status: z.enum(['DRAFT', 'PROFILED', 'PROCESSING', 'READY', 'FAILED']).optional(), q: z.string().max(200).optional(), scope: z.enum(['mine', 'all']).optional() }), req.query);
    const allScope = q.scope === 'all' && isAdmin(req);
    const company = allScope ? null : await resolveActiveCompany(req, { required: false });
    if (!allScope && !company) return res.json({ items: [], total: 0, page, pageSize });
    const where: P.DatasetWhereInput = {
      ...(allScope ? {} : { companyId: company!.id }),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.dataset.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take,
        include: {
          file: { select: { id: true, originalName: true, extension: true, sizeBytes: true } },
          owner: { select: { id: true, name: true } },
          dashboards: { select: { id: true, title: true, status: true } },
          etlJobs: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true, progress: true, finishedAt: true, rowsLoaded: true, rowsRejected: true } },
        },
      }),
      prisma.dataset.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

datasetsRouter.get(
  '/:id',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id);
    const full = await prisma.dataset.findUnique({
      where: { id: ds.id },
      include: {
        file: { select: { id: true, originalName: true, extension: true, sizeBytes: true, createdAt: true, sheets: true } },
        owner: { select: { id: true, name: true, email: true } },
        columns: { orderBy: { position: 'asc' } },
        qualityResults: { where: { versionId: null }, orderBy: [{ severity: 'desc' }, { affectedRows: 'desc' }] },
        transformationRules: { orderBy: { orderIndex: 'asc' } },
        etlJobs: { orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, status: true, progress: true, currentStage: true, createdAt: true, finishedAt: true, rowsLoaded: true, rowsRejected: true, dashboardId: true } },
        dashboards: { select: { id: true, title: true, status: true } },
        versions: { orderBy: { version: 'desc' }, take: 5 },
      },
    });
    res.json({ dataset: full });
  }),
);

/** 3NF Database Tables, CREATE TABLE DDL, SQL statement options, and live table row preview. */
datasetsRouter.get(
  '/:id/database-sql',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id);
    const columns = await prisma.datasetColumn.findMany({
      where: { datasetId: ds.id },
      orderBy: { position: 'asc' },
      select: { normalizedName: true, sourceName: true, inferredType: true, semanticRole: true, distinctCount: true, nullCount: true },
    });
    const payload = await buildDatasetSqlExplorer(readerPool, {
      id: ds.id,
      name: ds.name,
      storageKind: ds.storageKind ?? 'generic',
      classification: ds.classification ?? 'generic',
      rowCount: ds.rowCount,
      columnCount: ds.columnCount,
      columns,
    });
    res.json(payload);
  }),
);

/** Form field schema for user-friendly manual data entry into a dataset's database table. */
datasetsRouter.get(
  '/:id/entry-schema',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id);
    const schema = await getDatasetEntrySchema(ds.id);
    res.json(schema);
  }),
);

/** Download a formatted Excel (.xlsx) import template for this dataset's database table. */
datasetsRouter.get(
  '/:id/excel-template',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id);
    const { buffer, filename } = await generateDatasetExcelTemplate(ds.id);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);

/** Insert one or more rows directly into this dataset's PostgreSQL table from the Data Entry form. */
datasetsRouter.post(
  '/:id/rows',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id, 'MEMBER');
    const body = parse(
      z.object({
        row: z.record(z.unknown()).optional(),
        rows: z.array(z.record(z.unknown())).min(1).max(500).optional(),
      }),
      req.body,
    );
    const rows = body.rows ?? (body.row ? [body.row] : []);
    if (rows.length === 0) throw new HttpError(400, 'Provide row or rows to insert');
    const result = await insertDatasetRows(businessPool, ds.id, rows);
    await audit(req, 'dataset.rows_insert', 'dataset', ds.id, { inserted: result.inserted, rejected: result.rejectedCount, companyId: ds.companyId ?? undefined });
    res.status(201).json(result);
  }),
);

/** Bulk import rows from an uploaded Excel (.xlsx/.xls) or CSV file into this dataset's PostgreSQL table. */
datasetsRouter.post(
  '/:id/import-excel',
  importUpload.single('file'),
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id, 'MEMBER');
    if (!req.file) throw new HttpError(400, 'Please upload an Excel (.xlsx/.xls) or CSV file');
    const { fields } = await getDatasetEntrySchema(ds.id);
    const mappedRows = parseUploadedExcelRows(req.file.buffer, fields);
    if (mappedRows.length === 0) throw new HttpError(400, 'No matching columns or non-empty rows found. Download the Excel template to verify column headers.');
    const result = await insertDatasetRows(businessPool, ds.id, mappedRows);
    await audit(req, 'dataset.excel_import', 'dataset', ds.id, {
      fileName: req.file.originalname,
      inserted: result.inserted,
      rejected: result.rejectedCount,
      companyId: ds.companyId ?? undefined,
    });
    res.status(201).json(result);
  }),
);

/**
 * Before/after preview. Rules are applied over the full sheet (up to 200k rows) so the affected
 * and quarantined counts are exact; only the first `limit` rows are returned.
 */
datasetsRouter.get(
  '/:id/preview',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(15), rules: z.enum(['accepted', 'accepted_and_suggested']).default('accepted') }), req.query);
    const file = await prisma.uploadedFile.findUniqueOrThrow({ where: { id: ds.fileId } });
    const [columns, rules] = await Promise.all([
      prisma.datasetColumn.findMany({ where: { datasetId: ds.id }, orderBy: { position: 'asc' } }),
      prisma.transformationRule.findMany({ where: { datasetId: ds.id, status: q.rules === 'accepted' ? 'ACCEPTED' : { in: ['ACCEPTED', 'SUGGESTED'] } } }),
    ]);
    const cols = columns.map((c) => ({ normalizedName: c.normalizedName, sourceName: c.sourceName, inferredType: c.inferredType, canonicalField: ds.storageKind === 'sales_3nf' ? (c.canonicalField as never) : null }));
    const specs: RuleSpec[] = rules.map((r) => ({ id: r.id, ruleType: r.ruleType as RuleType, columnName: r.columnName, params: r.params as Record<string, unknown>, orderIndex: r.orderIndex }));
    const result = await previewRules(`${ds.companyId ?? 'global'}:${file.id}`, file.storedPath, file.extension, config.maxSheetRows, {
      sheet: ds.sheetName,
      headerRow: ds.headerRow,
      cols,
      specs,
      limit: q.limit,
    });
    res.json({ columns: cols.map((c) => ({ name: c.normalizedName, sourceName: c.sourceName, type: c.inferredType })), ...result });
  }),
);

const ruleCreate = z.object({
  ruleType: z.enum(RULE_TYPES),
  columnName: z.string().max(100).nullable().optional(),
  params: z.record(z.unknown()).default({}),
  rationale: z.string().max(500).optional(),
});

datasetsRouter.post(
  '/:id/rules',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id, 'MEMBER');
    const body = parse(ruleCreate, req.body);
    const params = validateRuleParams(body.ruleType, body.params);
    const columns = await prisma.datasetColumn.findMany({ where: { datasetId: ds.id } });
    const names = new Set(columns.map((c) => c.normalizedName));
    const needsColumn = !['DEDUPLICATE', 'DERIVED'].includes(body.ruleType) && !(body.ruleType === 'VALIDATE' && ['total_equals_price_x_units', 'margin_consistent'].includes((params as { check?: string }).check ?? ''));
    if (needsColumn && (!body.columnName || !names.has(body.columnName))) throw new HttpError(400, 'A valid column is required for this rule');
    if (body.ruleType === 'DEDUPLICATE' && (params as { keyColumns: string[] }).keyColumns.some((k) => !names.has(k))) throw new HttpError(400, 'Unknown key column');
    if (body.ruleType === 'DERIVED') {
      const p = params as { left: string; right: string; name: string };
      if (!names.has(p.left) || !names.has(p.right)) throw new HttpError(400, 'Unknown operand column');
      if (names.has(p.name)) throw new HttpError(400, 'Derived column name already exists');
    }
    const col = columns.find((c) => c.normalizedName === body.columnName);
    const max = await prisma.transformationRule.aggregate({ where: { datasetId: ds.id }, _max: { orderIndex: true } });
    const rule = await prisma.transformationRule.create({
      data: {
        datasetId: ds.id,
        ruleType: body.ruleType,
        columnName: body.columnName ?? null,
        params: params as P.InputJsonValue,
        origin: 'USER',
        status: 'ACCEPTED',
        orderIndex: (max._max.orderIndex ?? 0) + 1,
        touchesSensitive: Boolean(col?.isSensitive) || body.ruleType === 'DEDUPLICATE',
        rationale: body.rationale ?? 'Added by user',
      },
    });
    await audit(req, 'rule.create', 'transformation_rule', rule.id, { datasetId: ds.id, ruleType: body.ruleType });
    res.status(201).json({ rule });
  }),
);

datasetsRouter.patch(
  '/:id/rules/:ruleId',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id, 'MEMBER');
    const body = parse(z.object({ status: z.enum(['SUGGESTED', 'ACCEPTED', 'REJECTED']).optional(), params: z.record(z.unknown()).optional() }), req.body);
    const rule = await prisma.transformationRule.findFirst({ where: { id: req.params.ruleId, datasetId: ds.id } });
    if (!rule) throw notFound('Rule');
    const params = body.params ? validateRuleParams(rule.ruleType as RuleType, body.params) : undefined;
    const updated = await prisma.transformationRule.update({ where: { id: rule.id }, data: { status: body.status, ...(params ? { params: params as P.InputJsonValue } : {}) } });
    await audit(req, 'rule.update', 'transformation_rule', rule.id, { status: body.status, paramsChanged: Boolean(params) });
    res.json({ rule: updated });
  }),
);

datasetsRouter.delete(
  '/:id/rules/:ruleId',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id, 'MEMBER');
    const rule = await prisma.transformationRule.findFirst({ where: { id: req.params.ruleId, datasetId: ds.id } });
    if (!rule) throw notFound('Rule');
    if (rule.origin !== 'USER') throw new HttpError(400, 'System suggestions cannot be deleted; reject them instead');
    await prisma.transformationRule.delete({ where: { id: rule.id } });
    await audit(req, 'rule.delete', 'transformation_rule', rule.id);
    res.status(204).end();
  }),
);

/** Accept all suggestions. Rules touching sensitive/financial data require includeSensitive=true. */
datasetsRouter.post(
  '/:id/rules/accept-all',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id, 'MEMBER');
    const body = parse(z.object({ includeSensitive: z.boolean().default(false) }), req.body ?? {});
    const r = await prisma.transformationRule.updateMany({
      where: { datasetId: ds.id, status: 'SUGGESTED', ...(body.includeSensitive ? {} : { touchesSensitive: false }) },
      data: { status: 'ACCEPTED' },
    });
    await audit(req, 'rule.accept_all', 'dataset', ds.id, { count: r.count, includeSensitive: body.includeSensitive });
    res.json({ accepted: r.count });
  }),
);

export async function enqueueEtl(datasetId: string, ownerId: string, opts: { companyId?: string | null; idempotencyKey?: string; retryOfId?: string; attempt?: number }) {
  const active = await prisma.etlJob.findFirst({ where: { datasetId, status: { in: ['QUEUED', 'RUNNING'] } } });
  if (active) throw new HttpError(409, 'An ETL job is already active for this dataset', { jobId: active.id });
  const key = opts.idempotencyKey ?? `${datasetId}:${Date.now()}`;
  const existing = await prisma.etlJob.findUnique({ where: { idempotencyKey: key } });
  if (existing) return existing;
  const pipeline = await prisma.pipelineDefinition.findUnique({ where: { key: 'excel_to_postgres' } });
  const ds = opts.companyId === undefined ? await prisma.dataset.findUnique({ where: { id: datasetId }, select: { companyId: true } }) : null;
  const companyId = opts.companyId ?? ds?.companyId ?? null;
  if (companyId) {
    await reserveQuota(companyId, 'etl');
  }
  const job = await prisma.etlJob.create({
    data: {
      datasetId,
      ownerId,
      companyId,
      pipelineId: pipeline?.id,
      idempotencyKey: key,
      attempt: opts.attempt ?? 1,
      retryOfId: opts.retryOfId,
      steps: { create: ETL_STAGES.map((stage, position) => ({ stage, position })) },
    },
  });
  const attempts = Number(await getSetting('etl.max_attempts', 1)) || 1;
  await getQueue().add('etl', { jobId: job.id, companyId }, { jobId: job.id, attempts, removeOnComplete: 1000, removeOnFail: 5000 });
  await prisma.etlJob.update({ where: { id: job.id }, data: { queueJobId: job.id } });
  await prisma.etlJobLog.create({ data: { jobId: job.id, stage: 'UPLOAD', level: 'info', message: `Job queued (attempt ${job.attempt})` } });
  return job;
}

datasetsRouter.post(
  '/:id/etl',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id, 'MEMBER');
    const body = parse(z.object({ idempotencyKey: z.string().min(8).max(100).optional() }), req.body ?? {});
    if (ds.status === 'DRAFT') throw new HttpError(409, 'Dataset must be profiled first');
    const job = await enqueueEtl(ds.id, req.user!.id, { companyId: ds.companyId, idempotencyKey: body.idempotencyKey ? `${ds.id}:${body.idempotencyKey}` : undefined });
    await audit(req, 'etl.start', 'etl_job', job.id, { datasetId: ds.id, companyId: ds.companyId ?? undefined });
    res.status(202).json({ job });
  }),
);

datasetsRouter.get(
  '/:id/quarantine',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id);
    const { skip, take, page, pageSize } = paging(req.query, 200);
    const latest = await prisma.etlJob.findFirst({ where: { datasetId: ds.id, status: { in: ['SUCCEEDED', 'FAILED'] } }, orderBy: { createdAt: 'desc' } });
    const jobId = typeof req.query.jobId === 'string' ? req.query.jobId : latest?.id;
    if (!jobId) return res.json({ items: [], total: 0, page, pageSize, jobId: null });
    const where = { datasetId: ds.id, jobId };
    const [items, total] = await Promise.all([prisma.rejectedRecord.findMany({ where, orderBy: { rowNumber: 'asc' }, skip, take }), prisma.rejectedRecord.count({ where })]);
    res.json({ items, total, page, pageSize, jobId });
  }),
);




const DATASET_EXPORT_CAP = 200000;

/**
 * Exports the curated rows of a dataset exactly as committed to PostgreSQL by the last successful ETL
 * (sales.v_sale_detail for the 3NF model, ds.dataset_rows for generic datasets). Owner/admin only.
 */
datasetsRouter.get(
  '/:id/export',
  ah(async (req, res) => {
    const ds = await datasetForUser(req, req.params.id);
    const format = parse(z.enum(['csv', 'xlsx']), req.query.format ?? 'csv');
    if (!ds.currentVersionId) throw new HttpError(409, 'This dataset has no committed data yet. Run the ETL pipeline first.');
    const version = await prisma.datasetVersion.findUnique({ where: { id: ds.currentVersionId } });
    const kind = (ds.storageKind ?? 'generic') as 'sales_3nf' | 'generic';
    const columns: GenericColumn[] = ((version?.outputSchema ?? []) as { name: string; type: string }[]).map((c) => ({ name: c.name, label: c.name, type: c.type, semanticRole: 'dimension' }));
    const ctx = { datasetId: ds.id, companyId: ds.companyId ?? undefined, filters: {}, columns };
    const companyRec = ds.companyId ? await prisma.company.findUnique({ where: { id: ds.companyId }, select: { name: true, displayName: true } }) : null;
    const company = companyRec?.displayName ?? companyRec?.name ?? (await getCompanyName());
    const base = `${fileSlug(company, 'company')}_${fileSlug(ds.name, 'dataset')}`;
    await audit(req, 'dataset.export', 'dataset', ds.id, { format, companyId: ds.companyId ?? undefined });

    const pages = async function* () {
      let page = 1;
      let sent = 0;
      let total: number | undefined;
      for (;;) {
        const r = await executeRecords(readerPool, kind, ctx, { page, pageSize: 5000, maxPageSize: 5000, knownTotal: total });
        total = r.total;
        yield { columns: r.columns.filter((c) => c !== 'sale_id'), rows: r.rows.slice(0, Math.max(0, DATASET_EXPORT_CAP - sent)), total: r.total };
        sent += r.rows.length;
        if (sent >= DATASET_EXPORT_CAP || page * 5000 >= r.total) return;
        page++;
      }
    };

    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(sanitizeExportCell(v));
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      res.write('\uFEFF');
      let header = false;
      for await (const p of pages()) {
        if (!header) {
          res.write(p.columns.map(esc).join(',') + '\n');
          header = true;
        }
        for (const row of p.rows) res.write(p.columns.map((c) => esc((row as Record<string, unknown>)[c])).join(',') + '\n');
      }
      return res.end();
    }

    const rows: Record<string, unknown>[] = [];
    let cols: string[] = [];
    let total = 0;
    for await (const p of pages()) {
      cols = p.columns;
      total = p.total;
      for (const r of p.rows) rows.push(Object.fromEntries(cols.map((c) => [c, sanitizeExportCell((r as Record<string, unknown>)[c])])));
    }
    const wb = XLSX.utils.book_new();
    const about = [
      ['Company', company],
      ['Dataset', ds.name],
      ['Sheet', ds.sheetName],
      ['Storage', kind === 'sales_3nf' ? 'sales.v_sale_detail (3NF)' : 'ds.dataset_rows (generic)'],
      ['Version committed', version?.committedAt?.toISOString() ?? ''],
      ['Rows exported', rows.length],
      ['Rows in dataset', total],
      ['Exported', new Date().toISOString()],
    ].map((r) => r.map((c) => sanitizeExportCell(c) as string | number));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows, { header: cols }), 'Data');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(about), 'About');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
    res.send(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }));
  }),
);
