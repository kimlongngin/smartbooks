import { Router } from 'express';
import multer from 'multer';
import { randomUUID, createHash } from 'node:crypto';
import { closeSync, createReadStream, mkdirSync, openSync, readSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { extname, join } from 'node:path';
import { z } from 'zod';
import * as XLSX from 'xlsx';
import type { Prisma as P } from '@dataflow/database';
import { SUPPORTED_EXTENSIONS, verifyFileSignature, type SupportedExtension } from '@dataflow/etl-engine';
import { hasCompanyRole, type CompanyRole } from '@dataflow/shared';
import { config } from '../config';
import { prisma, ah, parse, HttpError, audit, paging, getSetting, notFound, forbidden, fileSlug } from '../lib/core';
import { isAdmin, requireAuth } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole, requestedCompanyId } from '../middleware/company';
import { getSheet, getSummary, previewSheet, analyzeSheet } from '../lib/workbooks';
import { assertFileAndStorageLimits, reserveQuota } from '../lib/subscriptions';
import { mergeExtractedSheets } from '../lib/mergeWorkbooks';

export const uploadsRouter = Router();
uploadsRouter.use(requireAuth);

mkdirSync(config.uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, config.uploadDir),
  // Random server-side name: the user-supplied filename never touches the filesystem path
  filename: (_req, file, cb) => cb(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`),
});

function readHead(path: string, bytes: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('error', reject)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')));
  });
}

async function uploadLimitBytes() {
  const mb = Math.min(config.maxUploadMbHard, Number(await getSetting('uploads.max_file_mb', config.maxUploadMbHard)) || config.maxUploadMbHard);
  return mb * 1024 * 1024;
}

uploadsRouter.get(
  '/limits',
  ah(async (_req, res) => {
    const bytes = await uploadLimitBytes();
    res.json({ maxBytes: bytes, maxMb: bytes / 1024 / 1024, extensions: SUPPORTED_EXTENSIONS, maxSheetRows: config.maxSheetRows, designAdvertisedMb: 250 });
  }),
);

uploadsRouter.post(
  '/',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const companyUploadDir = join(config.uploadDir, company!.id);
    mkdirSync(companyUploadDir, { recursive: true });
    const companyStorage = multer.diskStorage({
      destination: (_r, _f, cb) => cb(null, companyUploadDir),
      filename: (_r, file, cb) => cb(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`),
    });
    const limit = await uploadLimitBytes();
    const upload = multer({
      storage: companyStorage,
      limits: { fileSize: limit, files: 1, fields: 5 },
      fileFilter: (_req, file, cb) => {
        const ext = extname(file.originalname).slice(1).toLowerCase();
        if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) return cb(new HttpError(415, `Unsupported file type ".${ext}". Allowed: ${SUPPORTED_EXTENSIONS.join(', ')}`));
        cb(null, true);
      },
    }).single('file');
    await new Promise<void>((resolve, reject) => upload(req, res, (err: unknown) => (err ? reject(err) : resolve())));
    const f = req.file;
    if (!f) throw new HttpError(400, 'No file provided (multipart field "file")');
    try {
      await assertFileAndStorageLimits(company!.id, f.size);
      await reserveQuota(company!.id, 'uploads');
    } catch (err) {
      try { unlinkSync(f.path); } catch { /* ignore */ }
      throw err;
    }
    const ext = extname(f.originalname).slice(1).toLowerCase() as SupportedExtension;
    // Only the head is needed for the signature check; the hash is streamed (no whole-file buffer on the API thread).
    const sig = verifyFileSignature(readHead(f.path, 65536), ext);
    if (!sig.ok) {
      unlinkSync(f.path);
      throw new HttpError(422, sig.reason ?? 'Invalid file content');
    }
    const sha256 = await sha256File(f.path);
    const safeName = f.originalname.replace(/[\u0000-\u001f<>]/g, '').slice(0, 255);
    let sheets: Awaited<ReturnType<typeof getSummary>> = [];
    let status: 'PARSED' | 'FAILED' = 'PARSED';
    let errorMessage: string | null = null;
    const id = randomUUID();
    try {
      sheets = await getSummary(`${company!.id}:${id}`, f.path, ext, config.maxSheetRows);
      if (!sheets.some((s) => s.dataRowCount > 0)) {
        status = 'FAILED';
        errorMessage = 'No data rows were found in any sheet';
      }
    } catch (e) {
      status = 'FAILED';
      errorMessage = `Could not parse file: ${(e as Error).message}`;
    }
    const file = await prisma.uploadedFile.create({
      data: {
        id,
        ownerId: req.user!.id,
        companyId: company!.id,
        originalName: safeName,
        storedPath: f.path,
        mimeType: f.mimetype,
        extension: ext,
        sizeBytes: BigInt(f.size),
        sha256,
        status,
        errorMessage,
        sheets: sheets.map((s) => ({ name: s.name, headerRow: s.headerRow, headers: s.headers, dataRowCount: s.dataRowCount, columnCount: s.columnCount, range: s.range })),
      },
    });
    await audit(req, 'upload.create', 'uploaded_file', file.id, { name: safeName, size: f.size, status, companyId: company!.id });
    if (status === 'FAILED') throw new HttpError(422, errorMessage!, { fileId: file.id });
    res.status(201).json({ file: { ...file, storedPath: undefined } });
  }),
);

uploadsRouter.get(
  '/',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const q = parse(z.object({ status: z.enum(['UPLOADED', 'PARSED', 'FAILED']).optional(), q: z.string().max(200).optional(), scope: z.enum(['mine', 'all']).optional() }), req.query);
    const allScope = q.scope === 'all' && isAdmin(req);
    const company = allScope ? null : await resolveActiveCompany(req, { required: false });
    if (!allScope && !company) return res.json({ items: [], total: 0, page, pageSize });
    const where = {
      ...(allScope ? {} : { companyId: company!.id }),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { originalName: { contains: q.q, mode: 'insensitive' as const } } : {}),
      status: q.status ?? { not: 'DELETED' as const },
    };
    const [items, total] = await Promise.all([
      prisma.uploadedFile.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          originalName: true,
          extension: true,
          sizeBytes: true,
          status: true,
          sheets: true,
          errorMessage: true,
          createdAt: true,
          sha256: true,
          owner: { select: { id: true, name: true, email: true } },
          datasets: {
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              name: true,
              sheetName: true,
              status: true,
              rowCount: true,
              columnCount: true,
              qualityScore: true,
              classification: true,
              dashboards: { select: { id: true, title: true, status: true }, take: 1 },
              etlJobs: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true, progress: true, currentStage: true, rowsLoaded: true, rowsRejected: true, createdAt: true, finishedAt: true } },
            },
          },
        },
      }),
      prisma.uploadedFile.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

async function fileForUser(req: Express.Request, id: string, minRole: CompanyRole = 'VIEWER') {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('File');
  const f = await prisma.uploadedFile.findUnique({ where: { id } });
  if (!f) throw notFound('File');
  if (req.user!.role === 'ADMIN') return f;
  const headerCompanyId = requestedCompanyId(req as never);
  if (f.companyId) {
    if (headerCompanyId && headerCompanyId !== f.companyId) throw notFound('File');
    const member = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: f.companyId, userId: req.user!.id } },
      include: { company: { select: { status: true } } },
    });
    if (!member || member.status !== 'ACTIVE' || member.company.status !== 'ACTIVE') throw notFound('File');
    if (!hasCompanyRole(member.role as CompanyRole, minRole)) {
      throw forbidden(`Company ${minRole} role or higher is required`);
    }
    return f;
  }
  if (f.ownerId !== req.user!.id) throw notFound('File');
  return f;
}

uploadsRouter.get(
  '/:id',
  ah(async (req, res) => {
    const f = await fileForUser(req, req.params.id, 'VIEWER');
    res.json({ file: { ...f, storedPath: undefined } });
  }),
);

/** Sheet preview: header + first rows + quick type inference. Only the requested rows are sent to the browser. */
uploadsRouter.get(
  '/:id/sheets/:sheet/preview',
  ah(async (req, res) => {
    const f = await fileForUser(req, req.params.id, 'VIEWER');
    const q = parse(z.object({ headerRow: z.coerce.number().int().min(1).max(1000).optional(), limit: z.coerce.number().int().min(1).max(200).default(25) }), req.query);
    const sheets = f.sheets as { name: string }[];
    if (!sheets.some((s) => s.name === req.params.sheet)) throw notFound('Sheet');
    res.json(await previewSheet(`${f.companyId ?? 'global'}:${f.id}`, f.storedPath, f.extension, config.maxSheetRows, req.params.sheet, q.headerRow, q.limit));
  }),
);

uploadsRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const f = await fileForUser(req, req.params.id, 'MEMBER');
    const active = await prisma.etlJob.count({ where: { dataset: { fileId: f.id }, status: { in: ['QUEUED', 'RUNNING'] } } });
    if (active) throw new HttpError(409, 'File has an active ETL job');
    const committed = await prisma.dataset.count({ where: { fileId: f.id, status: 'READY' } });
    if (committed) throw new HttpError(409, 'File has loaded datasets; delete the dataset first');
    try {
      unlinkSync(f.storedPath);
    } catch {
      /* already removed */
    }
    await prisma.uploadedFile.update({ where: { id: f.id }, data: { status: 'DELETED' } });
    await audit(req, 'upload.delete', 'uploaded_file', f.id, { companyId: f.companyId ?? undefined });
    res.status(204).end();
  }),
);

/** Authorized download of an uploaded or merged spreadsheet file. */
uploadsRouter.get(
  '/:id/download',
  ah(async (req, res) => {
    const f = await fileForUser(req, req.params.id, 'VIEWER');
    const size = statSync(f.storedPath).size;
    const mime =
      f.extension === 'csv'
        ? 'text/csv; charset=utf-8'
        : f.extension === 'xls'
          ? 'application/vnd.ms-excel'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', `attachment; filename="${fileSlug(f.originalName.replace(/\.[^.]+$/, ''), 'workbook')}.${f.extension}"`);
    res.setHeader('Content-Length', String(size));
    // Streamed: large files are not loaded into memory. A client that disconnects mid-download is not an API error.
    await pipeline(createReadStream(f.storedPath), res).catch((e) => {
      if (!res.headersSent) throw e;
      res.destroy();
    });
  }),
);

const mergeSchema = z.object({
  name: z.string().trim().min(2).max(160),
  mode: z.enum(['append', 'join']).default('append'),
  columnStrategy: z.enum(['union', 'intersection']).default('union'),
  joinType: z.enum(['left', 'inner']).default('left'),
  joinKey: z.string().trim().max(120).optional(),
  includeSourceColumns: z.boolean().default(true),
  deduplicate: z.boolean().default(false),
  createDataset: z.boolean().default(true),
  sources: z
    .array(
      z.object({
        fileId: z.string().uuid(),
        sheetName: z.string().min(1).max(200),
        headerRow: z.number().int().min(1).max(1000).optional(),
      }),
    )
    .min(2, 'Select at least 2 sheets or files to merge')
    .max(50),
});

/**
 * Merges multiple sheets from one Excel workbook and/or multiple uploaded Excel/CSV files
 * into a new company-isolated `.xlsx` file (and optionally creates a profiled Dataset ready for ETL).
 */
uploadsRouter.post(
  '/merge',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(mergeSchema, req.body);

    const extractedSources = [];
    for (const src of body.sources) {
      const f = await fileForUser(req, src.fileId, 'VIEWER');
      if (f.status !== 'PARSED') throw new HttpError(409, `File "${f.originalName}" is not parsed`);
      const sheets = f.sheets as { name: string }[];
      if (!sheets.some((s) => s.name === src.sheetName)) {
        throw notFound(`Sheet "${src.sheetName}" in ${f.originalName}`);
      }
      const extracted = await getSheet(`${f.companyId ?? 'global'}:${f.id}`, f.storedPath, f.extension, config.maxSheetRows, src.sheetName, src.headerRow);
      extractedSources.push({ fileName: f.originalName, sheetName: src.sheetName, extracted });
    }

    let merged;
    try {
      merged = mergeExtractedSheets(extractedSources, {
        mode: body.mode,
        columnStrategy: body.columnStrategy,
        joinType: body.joinType,
        joinKey: body.joinKey,
        includeSourceColumns: body.includeSourceColumns,
        deduplicate: body.deduplicate,
        maxRows: config.maxSheetRows,
      });
    } catch (e) {
      throw new HttpError(422, (e as Error).message);
    }

    if (merged.rows.length === 0) {
      throw new HttpError(422, 'The merge produced 0 rows (check join key or sheet contents)');
    }

    // Write merged workbook to company-isolated storage
    const id = randomUUID();
    const companyUploadDir = join(config.uploadDir, company!.id);
    mkdirSync(companyUploadDir, { recursive: true });
    const storedPath = join(companyUploadDir, `${id}.xlsx`);
    const sheetTitle = 'Merged';
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([merged.headers, ...merged.rows]);
    XLSX.utils.book_append_sheet(wb, ws, sheetTitle);
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
    writeFileSync(storedPath, buf);

    const sizeBytes = statSync(storedPath).size;
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const originalName = `${fileSlug(body.name, 'merged_workbook')}.xlsx`;
    const sheetsSummary = await getSummary(`${company!.id}:${id}`, storedPath, 'xlsx', config.maxSheetRows);

    const file = await prisma.uploadedFile.create({
      data: {
        id,
        ownerId: req.user!.id,
        companyId: company!.id,
        originalName,
        storedPath,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        extension: 'xlsx',
        sizeBytes: BigInt(sizeBytes),
        sha256,
        status: 'PARSED',
        sheets: sheetsSummary.map((s) => ({
          name: s.name,
          headerRow: s.headerRow,
          headers: s.headers,
          dataRowCount: s.dataRowCount,
          columnCount: s.columnCount,
          range: s.range,
        })),
      },
    });

    let dataset = null;
    if (body.createDataset) {
      const t0 = Date.now();
      const extracted = await analyzeSheet(`${company!.id}:${id}`, storedPath, 'xlsx', config.maxSheetRows, sheetTitle, 1, true);
      const profile = extracted.profile!;
      const suggestions = extracted.suggestions;
      const storageKind = profile.classification.type === 'beverage_sales' ? 'sales_3nf' : 'generic';

      dataset = await prisma.$transaction(async (tx) => {
        const ds = await tx.dataset.create({
          data: {
            ownerId: req.user!.id,
            companyId: company!.id,
            fileId: file.id,
            name: body.name.slice(0, 200),
            sheetName: sheetTitle,
            headerRow: extracted.headerRow,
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
              durationMs: Date.now() - t0,
              engine: 'multi-excel-merger + deterministic-profiler v1',
              merge: { mode: body.mode, sources: body.sources.length, duplicatesRemoved: merged.stats.duplicatesRemoved },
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
          data: profile.findings.map((f) => ({
            datasetId: ds.id,
            checkType: f.checkType,
            severity: f.severity,
            columnName: f.columnName,
            affectedRows: f.affectedRows,
            message: f.message,
            details: f.details as P.InputJsonValue,
          })),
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
    }

    await audit(req, 'upload.merge', 'uploaded_file', file.id, {
      companyId: company!.id,
      mode: body.mode,
      sourceCount: body.sources.length,
      outputRows: merged.stats.outputRows,
      datasetId: dataset?.id ?? null,
    });

    res.status(201).json({
      file: { ...file, storedPath: undefined },
      dataset,
      stats: merged.stats,
      headers: merged.headers,
      previewRows: merged.rows.slice(0, 15),
    });
  }),
);


