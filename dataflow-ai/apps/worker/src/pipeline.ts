import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { PrismaClient, Prisma } from '@dataflow/database';
import type pg from 'pg';
import type { Logger } from 'pino';
import { ETL_STAGES, computeProgress, type EtlStage } from '@dataflow/shared';
import {
  readWorkbook,
  extractSheet,
  profileDataset,
  applyRules,
  toWorkingRows,
  stageRows,
  prepareSalesRecords,
  upsertSalesDimensions,
  loadSalesFacts,
  loadGeneric,
  purgeSupersededStaging,
  clearLoadRows,
  copyRejections,
  shouldStream,
  DEFAULT_CHUNK_ROWS,
  type RuleSpec,
  type TransformResult,
  type Rejection,
  type SupportedExtension,
} from '@dataflow/etl-engine';
import { generateDashboard, type TemplateDefinition, type GenericColumn } from '@dataflow/dashboard-engine';
import { registerLineage } from './lineage';
import { runStreamingStages } from './streamPipeline';

export class CancelledError extends Error {}

interface Deps {
  prisma: PrismaClient;
  pool: pg.Pool;
  log: Logger;
  workerId: string;
  maxRows: number;
  expectedCompanyId?: string | null;
}

/**
 * Executes one ETL job end-to-end. Safe to re-run: each run creates a new dataset version and the
 * load step atomically replaces the dataset's rows, so retries are idempotent.
 */
export async function runEtlJob(jobId: string, deps: Deps): Promise<void> {
  const { prisma, pool, log } = deps;
  const job = await prisma.etlJob.findUnique({
    where: { id: jobId },
    include: { dataset: { include: { file: true, columns: { orderBy: { position: 'asc' } }, transformationRules: true } } },
  });
  if (!job) {
    log.warn({ jobId }, 'job not found');
    return;
  }
  if (job.status === 'SUCCEEDED' || job.status === 'CANCELLED') {
    log.info({ jobId, status: job.status }, 'job already finished; skipping (idempotent)');
    return;
  }
  if (job.cancelRequested) {
    await prisma.etlJob.update({ where: { id: jobId }, data: { status: 'CANCELLED', finishedAt: new Date() } });
    return;
  }
  const dataset = job.dataset;
  // Multi-tenant integrity check: ensure job, dataset, and file all belong to the same company
  const companyId = dataset.companyId ?? job.companyId ?? dataset.file.companyId ?? null;
  if (
    (deps.expectedCompanyId && companyId && deps.expectedCompanyId !== companyId) ||
    (job.companyId && dataset.companyId && job.companyId !== dataset.companyId) ||
    (dataset.companyId && dataset.file.companyId && dataset.companyId !== dataset.file.companyId)
  ) {
    const msg = 'Tenant isolation mismatch between ETL job, dataset, and uploaded file';
    await prisma.etlJob.update({ where: { id: jobId }, data: { status: 'FAILED', errorMessage: msg, finishedAt: new Date() } });
    log.error({ jobId, expectedCompanyId: deps.expectedCompanyId, jobCompanyId: job.companyId, datasetCompanyId: dataset.companyId, fileCompanyId: dataset.file.companyId }, msg);
    return;
  }

  // Defense-in-depth: enforce subscription state inside the background ETL worker
  if (companyId) {
    const sub = await prisma.workspaceSubscription.findUnique({ where: { companyId } });
    if (sub) {
      const expiredTrial = sub.status === 'TRIALING' && sub.trialEndsAt && sub.trialEndsAt.getTime() <= Date.now();
      if (expiredTrial || ['EXPIRED', 'CANCELED', 'SUSPENDED', 'PAST_DUE'].includes(sub.status)) {
        const msg = `Workspace subscription is ${expiredTrial ? 'EXPIRED' : sub.status}; ETL execution blocked`;
        await prisma.etlJob.update({ where: { id: jobId }, data: { status: 'FAILED', errorMessage: msg, finishedAt: new Date() } });
        log.warn({ jobId, companyId, status: sub.status }, msg);
        return;
      }
    }
  }
  const storageKind = (dataset.storageKind ?? 'generic') as 'sales_3nf' | 'generic';

  await prisma.etlJob.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date(), workerId: deps.workerId, errorMessage: null, progress: 0 },
  });
  await prisma.etlJobStep.updateMany({ where: { jobId }, data: { status: 'PENDING', startedAt: null, finishedAt: null, message: null } });
  await prisma.dataset.update({ where: { id: dataset.id }, data: { status: 'PROCESSING' } });

  let current: EtlStage = 'UPLOAD';
  let lastProgressWrite = 0;
  const jlog = async (level: 'info' | 'warn' | 'error' | 'debug', message: string, context?: Record<string, unknown>) => {
    log[level]({ jobId, stage: current, ...context }, message);
    await prisma.etlJobLog.create({ data: { jobId, stage: current, level, message, context: (context ?? undefined) as Prisma.InputJsonValue | undefined } });
  };
  const checkCancel = async () => {
    const j = await prisma.etlJob.findUnique({ where: { id: jobId }, select: { cancelRequested: true } });
    if (j?.cancelRequested) throw new CancelledError('Cancelled by user');
  };
  const progress = async (fraction: number, counters: Partial<{ rowsProcessed: number; rowsLoaded: number; rowsRejected: number; rowsTotal: number }> = {}, force = false) => {
    const now = Date.now();
    if (!force && now - lastProgressWrite < 400) return;
    lastProgressWrite = now;
    await prisma.etlJob.update({ where: { id: jobId }, data: { progress: computeProgress(current, fraction, false), currentStage: current, ...counters } });
  };
  const startStage = async (stage: EtlStage) => {
    current = stage;
    await prisma.etlJobStep.update({ where: { jobId_stage: { jobId, stage } }, data: { status: 'RUNNING', startedAt: new Date() } });
    await prisma.etlJob.update({ where: { id: jobId }, data: { currentStage: stage, progress: computeProgress(stage, 0, false) } });
  };
  const endStage = async (stage: EtlStage, data: { rowsIn?: number; rowsOut?: number; message?: string; metrics?: Record<string, unknown> }) => {
    await prisma.etlJobStep.update({
      where: { jobId_stage: { jobId, stage } },
      data: { status: 'SUCCEEDED', finishedAt: new Date(), rowsIn: data.rowsIn, rowsOut: data.rowsOut, message: data.message, metrics: (data.metrics ?? {}) as Prisma.InputJsonValue },
    });
    await prisma.etlJob.update({ where: { id: jobId }, data: { progress: computeProgress(stage, 1, true) } });
  };
  const quarantine = async (stage: EtlStage, rejections: Rejection[]) => {
    if (!rejections.length) return;
    const qc = await pool.connect();
    try {
      await copyRejections(qc, { jobId, datasetId: dataset.id, stage, rejections });
    } finally {
      qc.release();
    }
  };

  let versionId: string | null = null;
  let committed = false;
  try {
    // ── 1. UPLOAD: verify stored file integrity ──
    await startStage('UPLOAD');
    // Streamed hash: the file is not held in memory twice (the parser reads it again below).
    const sha = await sha256File(dataset.file.storedPath);
    const bytes = (await stat(dataset.file.storedPath)).size;
    if (sha !== dataset.file.sha256) throw new Error('Stored file checksum mismatch — file was modified after upload');
    await jlog('info', `Verified ${dataset.file.originalName} (${bytes.toLocaleString()} bytes, sha256 ${sha.slice(0, 12)}…)`);
    const streamed = shouldStream(dataset.file.storedPath, dataset.file.extension, bytes);
    await endStage('UPLOAD', { message: 'Checksum verified', metrics: { bytes, streamed } });
    await checkCancel();
    // A retry of this job starts its quarantine afresh (no duplicate rejected records).
    await prisma.rejectedRecord.deleteMany({ where: { jobId } });

    let rowsTotal: number;
    let outputColumns: TransformResult['outputColumns'];
    let transformedRows: number;
    let loaded: number;
    let loadQuarantined: number;
    let totalRejected: number;
    let accepted: typeof dataset.transformationRules;
    if (streamed) {
      // Large CSV/XLSX: bounded-memory streaming path (COPY staging, load table, controlled publish).
      await jlog('info', `Large file: streaming in ${DEFAULT_CHUNK_ROWS.toLocaleString()}-row chunks`);
      const r = await runStreamingStages({
        prisma,
        pool,
        jobId,
        companyId,
        storageKind,
        maxRows: deps.maxRows,
        dataset,
        jlog,
        checkCancel,
        progress,
        startStage,
        endStage,
        quarantine,
        setVersion: (id) => (versionId = id),
        setCommitted: () => (committed = true),
      });
      ({ rowsTotal, outputColumns, transformedRows, loaded } = r);
      accepted = dataset.transformationRules.filter((x) => x.status === 'ACCEPTED');
      loadQuarantined = r.loadRejected;
      totalRejected = r.transformRejected + r.loadRejected;
    } else {
      // ── 2. EXTRACT: parse sheet and write raw rows to staging ──
      await startStage('EXTRACT');
      const wb = readWorkbook(dataset.file.storedPath, dataset.file.extension as SupportedExtension, { maxRows: deps.maxRows });
      const extracted = extractSheet(wb, dataset.sheetName, dataset.headerRow);
      if (extracted.rows.length > deps.maxRows) throw new Error(`Sheet has ${extracted.rows.length} rows; limit is ${deps.maxRows}`);
      const profiledHeaders = dataset.columns.map((c) => c.sourceName);
      if (JSON.stringify(profiledHeaders) !== JSON.stringify(extracted.headers)) {
        throw new Error(`Sheet headers differ from the profiled columns. Re-run analysis. Expected [${profiledHeaders.join(', ')}]`);
      }
      rowsTotal = extracted.rows.length;
      const last = await prisma.datasetVersion.findFirst({ where: { datasetId: dataset.id }, orderBy: { version: 'desc' } });
      const version = await prisma.datasetVersion.create({ data: { datasetId: dataset.id, version: (last?.version ?? 0) + 1, sourceRowCount: rowsTotal } });
      versionId = version.id;
      await prisma.etlJob.update({ where: { id: jobId }, data: { versionId, rowsTotal } });
      const columns = dataset.columns.map((c) => ({
        normalizedName: c.normalizedName,
        sourceName: c.sourceName,
        inferredType: c.inferredType,
        canonicalField: (storageKind === 'sales_3nf' ? c.canonicalField : null) as never,
      }));
      const working = toWorkingRows(columns, extracted.rows);
      const client = await pool.connect();
      let rowToStage: Map<number, number>;
      try {
        rowToStage = await stageRows(client, { storageKind, companyId, datasetId: dataset.id, versionId, columns, rows: working }, (done) =>
          progress(done / Math.max(1, rowsTotal), { rowsProcessed: done }),
        );
      } finally {
        client.release();
      }
      const stagingTable = storageKind === 'sales_3nf' ? 'stage_sales' : 'stage_rows';
      await prisma.stagingMetadata.create({
        data: { datasetId: dataset.id, versionId, jobId, stagingSchema: storageKind === 'sales_3nf' ? 'sales' : 'ds', stagingTable, rowCount: rowToStage.size },
      });
      await jlog('info', `Extracted ${rowsTotal.toLocaleString()} rows from sheet "${dataset.sheetName}" into ${storageKind === 'sales_3nf' ? 'sales' : 'ds'}.${stagingTable}`);
      await endStage('EXTRACT', { rowsIn: rowsTotal, rowsOut: rowToStage.size, metrics: { stagingTable } });
      await progress(1, { rowsProcessed: rowsTotal }, true);
      await checkCancel();

      // ── 3. PROFILE & VALIDATE (full data) ──
      await startStage('PROFILE');
      const profile = profileDataset(extracted.headers, extracted.rows);
      await prisma.dataQualityResult.createMany({
        data: profile.findings.map((f) => ({
          datasetId: dataset.id,
          versionId,
          checkType: f.checkType,
          severity: f.severity,
          columnName: f.columnName,
          affectedRows: f.affectedRows,
          message: f.message,
          details: f.details as Prisma.InputJsonValue,
        })),
      });
      const errors = profile.findings.filter((f) => f.severity === 'ERROR');
      await jlog(errors.length ? 'warn' : 'info', `Quality score ${profile.metrics.score} (${errors.length} error finding(s), ${profile.findings.length} total)`, {
        metrics: profile.metrics,
      });
      await endStage('PROFILE', { rowsIn: rowsTotal, rowsOut: rowsTotal, metrics: { ...profile.metrics, findings: profile.findings.length } });
      await checkCancel();

      // ── 4. TRANSFORM: apply only user-accepted rules ──
      await startStage('TRANSFORM');
      accepted = dataset.transformationRules.filter((r) => r.status === 'ACCEPTED');
      const specs: RuleSpec[] = accepted.map((r) => ({ id: r.id, ruleType: r.ruleType as RuleSpec['ruleType'], columnName: r.columnName, params: r.params as Record<string, unknown>, orderIndex: r.orderIndex }));
      const t = applyRules(columns, working, specs);
      await quarantine('TRANSFORM', t.rejected);
      for (const r of accepted) {
        const s = t.ruleStats[r.id];
        await jlog('info', `Rule ${r.ruleType}${r.columnName ? ` on ${r.columnName}` : ''}: ${s.affected} affected, ${s.rejected} quarantined`, { ruleId: r.id });
      }
      if (t.flagged.length) await jlog('warn', `${t.flagged.length} row(s) flagged (kept) by validation rules`, { sample: t.flagged.slice(0, 10) });
      await prisma.datasetVersion.update({
        where: { id: versionId },
        data: {
          appliedRules: accepted.map((r) => ({ id: r.id, ruleType: r.ruleType, columnName: r.columnName, params: r.params })) as Prisma.InputJsonValue,
          ruleStats: t.ruleStats as Prisma.InputJsonValue,
          outputSchema: t.outputColumns as unknown as Prisma.InputJsonValue,
        },
      });
      await endStage('TRANSFORM', { rowsIn: rowsTotal, rowsOut: t.rows.length, message: `${accepted.length} rule(s) applied`, metrics: { rejected: t.rejected.length, flagged: t.flagged.length } });
      await progress(1, { rowsRejected: t.rejected.length }, true);
      await checkCancel();

      // ── 5. LOAD: single transaction; dataset rows replaced atomically ──
      await startStage('LOAD');
      loaded = 0;
      let loadRejected: Rejection[] = [];
      const lc = await pool.connect();
      try {
        if (storageKind === 'sales_3nf') {
          const prepared = prepareSalesRecords(t.rows, t.outputColumns, rowToStage);
          loadRejected = prepared.rejected;
          await checkCancel();
          // Shared dimensions first, in a short transaction of their own, so the cross-company
          // dimension lock is not held while this job's facts are written.
          await lc.query('BEGIN');
          const dims = await upsertSalesDimensions(lc, companyId, prepared.records);
          await lc.query('COMMIT');
          loadRejected = loadRejected.concat(dims.rejected);
          await checkCancel();
          await lc.query('BEGIN');
          const res = await loadSalesFacts(lc, { companyId, datasetId: dataset.id, versionId, dims }, (d) => progress(d / Math.max(1, dims.records.length), { rowsLoaded: d }));
          loaded = res.loaded;
          await lc.query('COMMIT');
        } else {
          await checkCancel();
          await lc.query('BEGIN');
          const res = await loadGeneric(lc, { companyId, datasetId: dataset.id, versionId, rows: t.rows }, (d) => progress(d / Math.max(1, t.rows.length), { rowsLoaded: d }));
          loaded = res.loaded;
          await lc.query('COMMIT');
        }
        committed = true;
      } catch (e) {
        await lc.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        lc.release();
      }
      await quarantine('LOAD', loadRejected);
      totalRejected = t.rejected.length + loadRejected.length;
      loadQuarantined = loadRejected.length;
      transformedRows = t.rows.length;
      outputColumns = t.outputColumns;
    }
    if (!versionId) throw new Error('Dataset version was not created');
    await prisma.$transaction([
      prisma.datasetVersion.updateMany({ where: { datasetId: dataset.id, id: { not: versionId }, status: 'COMMITTED' }, data: { status: 'SUPERSEDED' } }),
      prisma.datasetVersion.update({ where: { id: versionId }, data: { status: 'COMMITTED', committedAt: new Date(), loadedRowCount: loaded, rejectedRowCount: totalRejected } }),
      prisma.dataset.update({ where: { id: dataset.id }, data: { currentVersionId: versionId } }),
      prisma.etlJob.update({ where: { id: jobId }, data: { rowsLoaded: loaded, rowsRejected: totalRejected } }),
    ]);
    await jlog('info', `Committed ${loaded.toLocaleString()} row(s) to ${storageKind === 'sales_3nf' ? 'sales.sale (3NF)' : 'ds.dataset_rows'}; ${totalRejected} quarantined`);
    const pc = await pool.connect();
    try {
      // The monthly aggregate (sales.monthly_sales_agg) was rebuilt for this dataset inside the load transaction.
      const purged = await purgeSupersededStaging(pc, storageKind, dataset.id, versionId);
      if (purged) await jlog('info', `Purged ${purged} staging row(s) from superseded versions`);
    } finally {
      pc.release();
    }
    await endStage('LOAD', { rowsIn: transformedRows, rowsOut: loaded, metrics: { quarantined: loadQuarantined } });

    // ── 6. DASHBOARD (only after the load is committed) ──
    await startStage('DASHBOARD');
    // Plan dashboard limit: the data still loads, but no new auto-dashboard is created past the limit.
    if (companyId && !(await prisma.dashboard.findFirst({ where: { datasetId: dataset.id, isAutoGenerated: true }, select: { id: true } }))) {
      const max = await planDashboardLimit(prisma, companyId);
      const used = max >= 0 ? await prisma.dashboard.count({ where: { companyId, deletedAt: null, sourceType: { notIn: ['PAYROLL_BI', 'BUSINESS_BI'] } } }) : 0;
      if (max >= 0 && used >= max) {
        await prisma.dataset.update({ where: { id: dataset.id }, data: { status: 'READY' } });
        await jlog('warn', `Data loaded. Dashboard not created: your plan allows ${max} dashboards (${used} in use). Upgrade or delete one, then apply a template.`);
        await endStage('DASHBOARD', { rowsOut: 0, metrics: { skipped: 'dashboard_limit', limit: max } });
        await prisma.etlJob.update({ where: { id: jobId }, data: { status: 'SUCCEEDED', progress: 100, finishedAt: new Date(), currentStage: 'DASHBOARD' } });
        await jlog('info', 'Pipeline completed successfully');
        return;
      }
    }
    const templateKey = dataset.classification === 'beverage_sales' && storageKind === 'sales_3nf' ? 'executive_sales' : 'generic_overview';
    const template = await prisma.dashboardTemplate.findUnique({ where: { key: templateKey } });
    const tv = template?.currentVersionId ? await prisma.dashboardTemplateVersion.findUnique({ where: { id: template.currentVersionId } }) : null;
    if (!template || !tv) throw new Error(`No published template "${templateKey}" available`);
    const outCols = outputColumns;
    const colMeta = new Map(dataset.columns.map((c) => [c.normalizedName, c]));
    const genericColumns: GenericColumn[] = outCols.map((c) => {
      const src = c.from ? colMeta.get(c.from) : undefined;
      return { name: c.name, label: src && src.normalizedName === c.name ? src.sourceName : c.name, type: c.type, semanticRole: src?.semanticRole ?? 'measure' };
    });
    const canonicalMap: Record<string, string> = {};
    for (const c of dataset.columns) if (c.canonicalField) canonicalMap[c.canonicalField] = c.sourceName;
    const spec = generateDashboard(
      { name: dataset.name, classification: (dataset.classification ?? 'generic') as 'beverage_sales' | 'generic', canonicalMap, columns: genericColumns, rowCount: rowsTotal },
      tv.definition as unknown as TemplateDefinition,
    );
    const autoPublish = ((await prisma.systemSetting.findUnique({ where: { key: 'dashboards.auto_publish' } }))?.value ?? true) as boolean;
    const existing = await prisma.dashboard.findFirst({ where: { datasetId: dataset.id, isAutoGenerated: true } });
    const dashboard = await prisma.$transaction(async (tx) => {
      const data = {
        title: spec.title,
        description: spec.description,
        layout: { ...spec.layout, columns: genericColumns } as unknown as Prisma.InputJsonValue,
        templateId: template.id,
        templateVersionId: tv.id,
        status: autoPublish ? ('PUBLISHED' as const) : ('DRAFT' as const),
        publishedAt: autoPublish ? new Date() : null,
      };
      const d = existing
        ? await tx.dashboard.update({ where: { id: existing.id }, data: { ...data, companyId } })
        : await tx.dashboard.create({ data: { ...data, ownerId: dataset.ownerId, companyId, datasetId: dataset.id, isAutoGenerated: true } });
      await tx.dashboardWidget.deleteMany({ where: { dashboardId: d.id } });
      await tx.dashboardFilter.deleteMany({ where: { dashboardId: d.id } });
      const widgets = [];
      for (const [i, w] of spec.widgets.entries()) {
        const created = await tx.dashboardWidget.create({
          data: {
            dashboardId: d.id,
            key: w.key,
            type: w.type,
            title: w.title,
            config: w.config as Prisma.InputJsonValue,
            layout: w.layout,
            orderIndex: i,
            binding: {
              create: {
                datasetId: dataset.id,
                sourceKind: w.binding.sourceKind,
                sourceObject: w.binding.sourceObject,
                query: w.binding.query as unknown as Prisma.InputJsonValue,
                fieldMap: w.binding.fieldMap,
                status: 'VALID',
                lastValidatedAt: new Date(),
              },
            },
          },
        });
        widgets.push({ id: created.id, key: w.key, title: w.title, type: w.type, sourceObject: w.binding.sourceObject });
      }
      await tx.dashboardFilter.createMany({ data: spec.filters.map((f, i) => ({ dashboardId: d.id, field: f.field, label: f.label, filterType: f.filterType, config: f.config as Prisma.InputJsonValue, orderIndex: i })) });
      return { id: d.id, title: d.title, widgets };
    });
    await prisma.etlJob.update({ where: { id: jobId }, data: { dashboardId: dashboard.id } });
    await prisma.dataset.update({ where: { id: dataset.id }, data: { status: 'READY' } });
    await jlog('info', `Generated dashboard "${dashboard.title}" with ${dashboard.widgets.length} widget(s) from template ${templateKey} v${tv.version}`);
    try {
      await registerLineage(prisma, pool, {
        jobId,
        datasetId: dataset.id,
        companyId,
        ownerId: dataset.ownerId,
        file: dataset.file,
        storageKind,
        versionId,
        appliedRules: accepted.map((r) => ({ id: r.id, ruleType: r.ruleType, columnName: r.columnName })),
        dashboard,
        rowCounts: { staged: rowsTotal, loaded, rejected: totalRejected },
      });
    } catch (e) {
      await jlog('warn', `Lineage registration failed: ${(e as Error).message}`);
    }
    await endStage('DASHBOARD', { rowsOut: dashboard.widgets.length, metrics: { dashboardId: dashboard.id, template: templateKey } });
    await prisma.etlJob.update({ where: { id: jobId }, data: { status: 'SUCCEEDED', progress: 100, finishedAt: new Date(), currentStage: 'DASHBOARD' } });
    await jlog('info', 'Pipeline completed successfully');
  } catch (err) {
    const cancelled = err instanceof CancelledError;
    const message = (err as Error).message ?? String(err);
    await prisma.etlJobStep.update({ where: { jobId_stage: { jobId, stage: current } }, data: { status: cancelled ? 'CANCELLED' : 'FAILED', finishedAt: new Date(), message } }).catch(() => undefined);
    const idx = ETL_STAGES.indexOf(current);
    await prisma.etlJobStep.updateMany({ where: { jobId, stage: { in: ETL_STAGES.slice(idx + 1) as unknown as string[] } }, data: { status: 'SKIPPED' } });
    await prisma.etlJob.update({ where: { id: jobId }, data: { status: cancelled ? 'CANCELLED' : 'FAILED', errorMessage: message, finishedAt: new Date() } });
    // Unpublished load rows of a streamed import are never kept.
    if (versionId && !committed) await clearLoadRows(pool, [versionId]).catch(() => undefined);
    if (versionId && !committed) await prisma.datasetVersion.update({ where: { id: versionId }, data: { status: cancelled ? 'SUPERSEDED' : 'FAILED' } }).catch(() => undefined);
    const hasCommitted = await prisma.datasetVersion.count({ where: { datasetId: dataset.id, status: 'COMMITTED' } });
    await prisma.dataset.update({ where: { id: dataset.id }, data: { status: hasCommitted ? 'READY' : cancelled ? 'PROFILED' : 'FAILED' } });
    await jlog(cancelled ? 'warn' : 'error', cancelled ? 'Job cancelled before commit; no data was changed' : `Job failed: ${message}`, cancelled ? {} : { stack: (err as Error).stack?.split('\n').slice(0, 5) });
    if (!cancelled) throw err;
  }
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('error', reject)
      .on('data', (chunk) => h.update(chunk))
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** Plan's dashboard limit (-1 = unlimited): admin custom limit first, then the plan's, then the default of 10. */
async function planDashboardLimit(prisma: PrismaClient, companyId: string): Promise<number> {
  const sub = await prisma.workspaceSubscription.findUnique({ where: { companyId }, include: { plan: { select: { entitlements: true } } } });
  const pick = (j: unknown) => (j && typeof j === 'object' && 'maxDashboards' in j ? Number((j as { maxDashboards: unknown }).maxDashboards) : undefined);
  const v = pick(sub?.customEntitlements) ?? pick(sub?.plan?.entitlements) ?? 10;
  return Number.isFinite(v) ? v : 10;
}
