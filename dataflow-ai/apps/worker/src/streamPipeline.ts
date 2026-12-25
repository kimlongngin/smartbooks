import type { PrismaClient, Prisma } from '@dataflow/database';
import type pg from 'pg';
import type { EtlStage } from '@dataflow/shared';
import {
  openSheet,
  toWorkingRows,
  StreamingProfiler,
  StreamingTransformer,
  salesRecordValidator,
  copyStageChunk,
  copySalesLoadChunk,
  copyGenericLoadChunk,
  clearLoadRows,
  upsertSalesDimensionsFromLoad,
  publishSalesFromLoad,
  publishGenericFromLoad,
  DEFAULT_CHUNK_ROWS,
  type ColumnMeta,
  type RuleSpec,
  type Rejection,
  type SupportedExtension,
  type TransformResult,
} from '@dataflow/etl-engine';

/**
 * EXTRACT → PROFILE → TRANSFORM → LOAD for large files, in bounded memory.
 *
 * The file is read row by row (never as a whole workbook) in chunks of ETL_CHUNK_ROWS rows:
 *   pass 1: chunk → profile accumulator + COPY into staging
 *   pass 2: chunk → rules → validation → COPY into the load table; rejects quarantined per chunk
 *           (one extra pass before it per DEDUPLICATE rule that keeps the last occurrence)
 *   publish: one short transaction replaces the dataset's rows from the load table.
 * Each chunk is written before the next one is read, so a slow database slows the reader down
 * (backpressure) instead of filling memory. Cancellation is checked after every chunk.
 */

export interface StreamCtx {
  prisma: PrismaClient;
  pool: pg.Pool;
  jobId: string;
  companyId: string | null;
  storageKind: 'sales_3nf' | 'generic';
  maxRows: number;
  dataset: {
    id: string;
    sheetName: string;
    headerRow: number;
    rowCount: number;
    file: { storedPath: string; extension: string };
    columns: { normalizedName: string; sourceName: string; inferredType: string; canonicalField: string | null }[];
    transformationRules: { id: string; ruleType: string; columnName: string | null; params: unknown; orderIndex: number; status: string }[];
  };
  jlog: (level: 'info' | 'warn' | 'error' | 'debug', message: string, context?: Record<string, unknown>) => Promise<void>;
  checkCancel: () => Promise<void>;
  progress: (fraction: number, counters?: Partial<{ rowsProcessed: number; rowsLoaded: number; rowsRejected: number; rowsTotal: number }>, force?: boolean) => Promise<void>;
  startStage: (stage: EtlStage) => Promise<void>;
  endStage: (stage: EtlStage, data: { rowsIn?: number; rowsOut?: number; message?: string; metrics?: Record<string, unknown> }) => Promise<void>;
  quarantine: (stage: EtlStage, rejections: Rejection[]) => Promise<void>;
  setVersion: (id: string) => void;
  setCommitted: () => void;
}

export interface StreamResult {
  versionId: string;
  rowsTotal: number;
  outputColumns: TransformResult['outputColumns'];
  transformedRows: number;
  loaded: number;
  transformRejected: number;
  loadRejected: number;
  accepted: StreamCtx['dataset']['transformationRules'];
}

export async function runStreamingStages(ctx: StreamCtx): Promise<StreamResult> {
  const { prisma, pool, dataset, storageKind, companyId, jobId } = ctx;
  const path = dataset.file.storedPath;
  const ext = dataset.file.extension as SupportedExtension;
  const chunkRows = DEFAULT_CHUNK_ROWS;
  const open = () => openSheet(path, ext, { sheet: dataset.sheetName, headerRow: dataset.headerRow, maxRows: ctx.maxRows, chunkRows });

  // ── 2. EXTRACT: stream the sheet into staging with COPY (and profile it on the way) ──
  await ctx.startStage('EXTRACT');
  const reader = await open();
  const profiledHeaders = dataset.columns.map((c) => c.sourceName);
  if (JSON.stringify(profiledHeaders) !== JSON.stringify(reader.headers)) {
    throw new Error(`Sheet headers differ from the profiled columns. Re-run analysis. Expected [${profiledHeaders.join(', ')}]`);
  }
  const previous = await prisma.datasetVersion.findMany({ where: { datasetId: dataset.id }, select: { id: true, version: true } });
  // Load rows left behind by a crashed earlier run of this dataset are never published: drop them.
  await clearLoadRows(pool, previous.map((v) => v.id));
  const version = await prisma.datasetVersion.create({ data: { datasetId: dataset.id, version: Math.max(0, ...previous.map((v) => v.version)) + 1, sourceRowCount: 0 } });
  const versionId = version.id;
  ctx.setVersion(versionId);
  await prisma.etlJob.update({ where: { id: jobId }, data: { versionId, rowsTotal: dataset.rowCount || undefined } });

  const columns: ColumnMeta[] = dataset.columns.map((c) => ({
    normalizedName: c.normalizedName,
    sourceName: c.sourceName,
    inferredType: c.inferredType as ColumnMeta['inferredType'],
    canonicalField: (storageKind === 'sales_3nf' ? c.canonicalField : null) as never,
  }));
  let profiler: StreamingProfiler | null = new StreamingProfiler(reader.headers);
  const estimate = dataset.rowCount;
  let rowsTotal = 0;
  let staged = 0;
  const t0 = Date.now();
  const sc = await pool.connect();
  try {
    for await (const chunk of reader.chunks) {
      profiler!.add(chunk);
      staged += await copyStageChunk(sc, { storageKind, companyId, datasetId: dataset.id, versionId, columns, rows: toWorkingRows(columns, chunk) });
      rowsTotal += chunk.length;
      await ctx.progress(estimate ? Math.min(0.99, rowsTotal / estimate) : 0.5, { rowsProcessed: rowsTotal });
      await ctx.checkCancel();
    }
  } finally {
    sc.release();
  }
  await prisma.datasetVersion.update({ where: { id: versionId }, data: { sourceRowCount: rowsTotal } });
  await prisma.etlJob.update({ where: { id: jobId }, data: { rowsTotal } });
  const stagingSchema = storageKind === 'sales_3nf' ? 'sales' : 'ds';
  const stagingTable = storageKind === 'sales_3nf' ? 'stage_sales' : 'stage_rows';
  await prisma.stagingMetadata.create({ data: { datasetId: dataset.id, versionId, jobId, stagingSchema, stagingTable, rowCount: staged } });
  const extractMs = Date.now() - t0;
  await ctx.jlog('info', `Streamed ${rowsTotal.toLocaleString()} rows from sheet "${dataset.sheetName}" into ${stagingSchema}.${stagingTable} (COPY, ${chunkRows.toLocaleString()}-row chunks, ${extractMs} ms)`);
  await ctx.endStage('EXTRACT', { rowsIn: rowsTotal, rowsOut: staged, metrics: { stagingTable, streamed: true, chunkRows, ms: extractMs } });
  await ctx.progress(1, { rowsProcessed: rowsTotal }, true);
  await ctx.checkCancel();

  // ── 3. PROFILE & VALIDATE (full data, accumulated during extraction) ──
  await ctx.startStage('PROFILE');
  const profile = profiler!.finish();
  profiler = null; // its distinct-value state can be large: free it before the transform passes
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
  await ctx.jlog(errors.length ? 'warn' : 'info', `Quality score ${profile.metrics.score} (${errors.length} error finding(s), ${profile.findings.length} total)`, { metrics: profile.metrics });
  if (profile.approximate && (profile.approximate.distinctColumns.length || profile.approximate.duplicates)) {
    await ctx.jlog('info', 'Some profile counts are estimates (very many distinct values)', { approximate: profile.approximate });
  }
  await ctx.endStage('PROFILE', { rowsIn: rowsTotal, rowsOut: rowsTotal, metrics: { ...profile.metrics, findings: profile.findings.length, approximate: profile.approximate ?? null } });
  await ctx.checkCancel();

  // ── 4. TRANSFORM: rules per chunk; valid rows COPY'd into the (unpublished) load table ──
  await ctx.startStage('TRANSFORM');
  const accepted = dataset.transformationRules.filter((r) => r.status === 'ACCEPTED');
  const specs: RuleSpec[] = accepted.map((r) => ({ id: r.id, ruleType: r.ruleType as RuleSpec['ruleType'], columnName: r.columnName, params: r.params as Record<string, unknown>, orderIndex: r.orderIndex }));
  const lastMaps: (Map<string, number> | null)[] = [];
  const passes = StreamingTransformer.keepLastRules(specs);
  for (const [n, i] of passes.entries()) {
    const pre = new StreamingTransformer(columns, specs, { lastMaps, collectLastFor: i });
    let done = 0;
    for await (const chunk of (await open()).chunks) {
      pre.apply(toWorkingRows(columns, chunk));
      done += chunk.length;
      await ctx.progress(((n + done / Math.max(1, rowsTotal)) / (passes.length + 1)) * 0.9);
      await ctx.checkCancel();
    }
    lastMaps[i] = pre.lastOccurrence(i);
  }
  const t = new StreamingTransformer(columns, specs, { lastMaps });
  const validate = storageKind === 'sales_3nf' ? salesRecordValidator(t.outputColumns) : null;
  let processed = 0;
  let transformedRows = 0;
  let transformRejected = 0;
  let loadRejected = 0;
  let flagged = 0;
  const flaggedSample: unknown[] = [];
  const lc = await pool.connect();
  try {
    for await (const chunk of (await open()).chunks) {
      const r = t.apply(toWorkingRows(columns, chunk));
      await ctx.quarantine('TRANSFORM', r.rejected);
      transformRejected += r.rejected.length;
      flagged += r.flagged.length;
      for (const f of r.flagged) if (flaggedSample.length < 10) flaggedSample.push(f);
      transformedRows += r.rows.length;
      if (validate) {
        const v = validate(r.rows);
        await ctx.quarantine('LOAD', v.rejected);
        loadRejected += v.rejected.length;
        await copySalesLoadChunk(lc, versionId, v.records);
      } else {
        await copyGenericLoadChunk(lc, versionId, r.rows);
      }
      processed += chunk.length;
      await ctx.progress(((passes.length + processed / Math.max(1, rowsTotal)) / (passes.length + 1)) * 0.99, { rowsRejected: transformRejected + loadRejected });
      await ctx.checkCancel();
    }
  } finally {
    lc.release();
  }
  for (const r of accepted) {
    const s = t.ruleStats[r.id];
    await ctx.jlog('info', `Rule ${r.ruleType}${r.columnName ? ` on ${r.columnName}` : ''}: ${s.affected} affected, ${s.rejected} quarantined`, { ruleId: r.id });
  }
  if (flagged) await ctx.jlog('warn', `${flagged} row(s) flagged (kept) by validation rules`, { sample: flaggedSample });
  await prisma.datasetVersion.update({
    where: { id: versionId },
    data: {
      appliedRules: accepted.map((r) => ({ id: r.id, ruleType: r.ruleType, columnName: r.columnName, params: r.params })) as Prisma.InputJsonValue,
      ruleStats: t.ruleStats as Prisma.InputJsonValue,
      outputSchema: t.outputColumns as unknown as Prisma.InputJsonValue,
    },
  });
  await ctx.endStage('TRANSFORM', {
    rowsIn: rowsTotal,
    rowsOut: transformedRows,
    message: `${accepted.length} rule(s) applied`,
    metrics: { rejected: transformRejected, flagged, passes: passes.length + 1 },
  });
  await ctx.progress(1, { rowsRejected: transformRejected + loadRejected }, true);
  await ctx.checkCancel();

  // ── 5. LOAD: publish the load table in one short transaction ──
  await ctx.startStage('LOAD');
  let loaded = 0;
  const tl = Date.now();
  let dimsMs = 0;
  const pc = await pool.connect();
  try {
    if (storageKind === 'sales_3nf') {
      await pc.query('BEGIN');
      const dims = await upsertSalesDimensionsFromLoad(pc, companyId, versionId);
      await pc.query('COMMIT');
      dimsMs = Date.now() - tl;
      await ctx.quarantine('LOAD', dims.rejected);
      loadRejected += dims.rejected.length;
      await ctx.checkCancel();
      await ctx.progress(0.3, {}, true);
      await pc.query('BEGIN');
      loaded = (await publishSalesFromLoad(pc, { companyId, datasetId: dataset.id, versionId })).loaded;
      await pc.query('COMMIT');
    } else {
      await ctx.checkCancel();
      await pc.query('BEGIN');
      loaded = (await publishGenericFromLoad(pc, { companyId, datasetId: dataset.id, versionId })).loaded;
      await pc.query('COMMIT');
    }
    ctx.setCommitted();
  } catch (e) {
    await pc.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    pc.release();
  }
  await ctx.progress(1, { rowsLoaded: loaded }, true);
  await ctx.jlog('info', `Published ${loaded.toLocaleString()} row(s) in one transaction (dimensions ${dimsMs} ms, publish ${Date.now() - tl - dimsMs} ms)`);
  return { versionId, rowsTotal, outputColumns: t.outputColumns, transformedRows, loaded, transformRejected, loadRejected, accepted };
}
