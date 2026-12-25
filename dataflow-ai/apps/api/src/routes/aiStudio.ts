import { Router } from 'express';
import multer from 'multer';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { extname, join } from 'node:path';
import { z } from 'zod';
import type { Prisma } from '@dataflow/database';
import { readWorkbook, extractSheet, profileDataset, type SupportedExtension } from '@dataflow/etl-engine';
import { config } from '../config';
import { prisma, businessPool, ah, parse, HttpError, audit, notFound, fileSlug } from '../lib/core';
import { requireAuth, datasetForUser, sha256 } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole, isUuid } from '../middleware/company';
import { analyzeDocumentForSchema, getAiProvidersStatus, type RequestedProvider } from '../lib/aiAnalyzer';
import { assertFeatureAllowed, reserveQuota } from '../lib/subscriptions';
import { assertModuleEntitlement } from '../lib/entitlements';
import {
  generateOpenApiSpec,
  generatePostgresDdl,
  generatePrismaSchema,
  loadBlueprintToPostgres,
  sanitizeIdent,
  tenantSchemaName,
  type DenormalizedViewSpec,
  type TableSpec,
} from '../lib/schemaGenerator';
import { getSheet } from '../lib/workbooks';

export const aiStudioRouter = Router();
aiStudioRouter.use(requireAuth);

const docUploadDir = join(config.uploadDir, '..', 'ai-docs');
mkdirSync(docUploadDir, { recursive: true });

const ALLOWED_DOC_EXTS = new Set(['xlsx', 'xls', 'csv', 'json', 'txt', 'md', 'pdf']);

// ───────────────────────── Provider Status ─────────────────────────

aiStudioRouter.get(
  '/status',
  ah(async (_req, res) => {
    res.json(getAiProvidersStatus());
  }),
);

// ───────────────────────── Analyze Dataset or Uploaded Document ─────────────────────────

aiStudioRouter.post(
  '/analyze',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');

    let sourceType: 'dataset' | 'document' = 'dataset';
    let sourceName = '';
    let tableNameHint = 'records';
    let datasetId: string | null = null;
    let columns: { name: string; type: string; sampleValues?: unknown[] }[] | undefined;
    let sampleRows: Record<string, unknown>[] | undefined;
    let rawText: string | undefined;
    let requestedProvider: RequestedProvider = 'auto';
    let customName: string | undefined;
    let tempFilePath: string | null = null;
    await reserveQuota(company!.id, 'ai');

    const ct = req.get('content-type') ?? '';
    if (ct.includes('multipart/form-data')) {
      const upload = multer({
        storage: multer.diskStorage({
          destination: (_r, _f, cb) => cb(null, docUploadDir),
          filename: (_r, f, cb) => cb(null, `${randomUUID()}${extname(f.originalname).toLowerCase()}`),
        }),
        limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 10 },
      }).single('file');
      await new Promise<void>((resolve, reject) => upload(req, res, (err: unknown) => (err ? reject(err) : resolve())));
      const f = req.file;
      if (!f) throw new HttpError(400, 'No document file uploaded (multipart field "file")');
      tempFilePath = f.path;
      const ext = extname(f.originalname).slice(1).toLowerCase();
      if (!ALLOWED_DOC_EXTS.has(ext)) {
        unlinkSync(f.path);
        throw new HttpError(415, `Unsupported document type ".${ext}". Allowed: ${[...ALLOWED_DOC_EXTS].join(', ')}`);
      }
      sourceType = 'document';
      sourceName = f.originalname.slice(0, 200);
      tableNameHint = sanitizeIdent(f.originalname.replace(/\.[^.]+$/, ''), 'document_records');
      requestedProvider = (['auto', 'gemini', 'claude', 'deterministic'].includes(String(req.body?.provider)) ? req.body.provider : 'auto') as RequestedProvider;
      customName = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 120) : undefined;

      if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') {
        const wb = readWorkbook(f.path, ext as SupportedExtension, { maxRows: 50000 });
        const sheetName = wb.SheetNames[0];
        const ex = extractSheet(wb, sheetName);
        const prof = profileDataset(ex.headers, ex.rows.slice(0, 2000));
        columns = prof.columns.map((c) => ({ name: c.sourceName, type: c.inferredType, sampleValues: c.sampleValues.slice(0, 5) }));
        sampleRows = ex.rows.slice(0, 1000).map((r) => {
          const obj: Record<string, unknown> = {};
          ex.headers.forEach((h, i) => {
            obj[h] = r.values[i] ?? null;
          });
          return obj;
        });
      } else if (ext === 'json') {
        const text = readFileSync(f.path, 'utf8');
        rawText = text.slice(0, 20000);
        try {
          const parsed = JSON.parse(text);
          const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed?.data) ? parsed.data : [parsed];
          if (arr.length && typeof arr[0] === 'object' && arr[0] !== null) {
            sampleRows = arr.slice(0, 1000) as Record<string, unknown>[];
          }
        } catch {
          /* keep as rawText */
        }
      } else {
        const buf = readFileSync(f.path);
        rawText = buf.toString('utf8').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').slice(0, 20000);
      }
    } else {
      const body = parse(
        z.object({
          datasetId: z.string().uuid(),
          provider: z.enum(['auto', 'gemini', 'claude', 'deterministic']).default('auto'),
          name: z.string().trim().min(1).max(120).optional(),
        }),
        req.body,
      );
      const ds = await datasetForUser(req, body.datasetId, 'MEMBER');
      const fullDs = await prisma.dataset.findUniqueOrThrow({
        where: { id: ds.id },
        include: { file: true, columns: { orderBy: { position: 'asc' } } },
      });
      sourceType = 'dataset';
      datasetId = fullDs.id;
      sourceName = fullDs.name;
      tableNameHint = sanitizeIdent(fullDs.name, 'dataset_records');
      requestedProvider = body.provider;
      customName = body.name;
      columns = fullDs.columns.map((c) => ({
        name: c.sourceName,
        type: c.inferredType,
        sampleValues: Array.isArray(c.sampleValues) ? (c.sampleValues as unknown[]).slice(0, 5) : [],
      }));
      try {
        const ex = await getSheet(`${company!.id}:${fullDs.file.id}`, fullDs.file.storedPath, fullDs.file.extension, config.maxSheetRows, fullDs.sheetName, fullDs.headerRow, 500);
        sampleRows = ex.rows.slice(0, 500).map((r) => {
          const obj: Record<string, unknown> = {};
          ex.headers.forEach((h, i) => {
            obj[h] = r.values[i] ?? null;
          });
          return obj;
        });
      } catch {
        /* sampleRows optional if file moved */
      }
    }

    try {
      const analysis = await analyzeDocumentForSchema({
        sourceName,
        tableNameHint,
        columns,
        sampleRows,
        rawText,
        requestedProvider,
      });

      const pgSchema = tenantSchemaName(company!.id);
      const ddlSql = generatePostgresDdl(pgSchema, analysis.blueprint.tables, analysis.blueprint.denormalizedViews);
      const prismaSchema = generatePrismaSchema(analysis.blueprint.tables);
      const openapiSpec = generateOpenApiSpec(company!.slug, pgSchema, analysis.blueprint.tables, analysis.blueprint.denormalizedViews);

      const blueprint = await prisma.aiSchemaBlueprint.create({
        data: {
          companyId: company!.id,
          createdById: req.user!.id,
          datasetId,
          name: customName ?? `${sourceName.replace(/\.[^.]+$/, '')} Schema`,
          sourceType,
          sourceName,
          provider: analysis.provider,
          model: analysis.model,
          pgSchemaName: pgSchema,
          tablesJson: analysis.blueprint.tables as unknown as Prisma.InputJsonValue,
          ddlSql,
          prismaSchema,
          openapiSpec: openapiSpec as unknown as Prisma.InputJsonValue,
          insights: {
            summary: analysis.blueprint.summary,
            domain: analysis.blueprint.domain,
            normalForm: analysis.blueprint.normalForm,
            denormalizedViews: analysis.blueprint.denormalizedViews,
            recommendations: analysis.blueprint.recommendations,
            fallbackReason: analysis.fallbackReason ?? null,
            inlineSampleRows: sourceType === 'document' && sampleRows ? sampleRows.slice(0, 1000) : undefined,
          } as unknown as Prisma.InputJsonValue,
          status: 'DRAFT',
        },
      });

      await audit(req, 'ai_studio.analyze', 'ai_schema_blueprint', blueprint.id, {
        companyId: company!.id,
        provider: analysis.provider,
        tables: analysis.blueprint.tables.length,
      });

      res.status(201).json({ blueprint });
    } finally {
      if (tempFilePath) {
        try {
          unlinkSync(tempFilePath);
        } catch {
          /* ignore */
        }
      }
    }
  }),
);

// ───────────────────────── List / Get / Load / Download / Delete Blueprints ─────────────────────────

aiStudioRouter.get(
  '/blueprints',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: false });
    if (!company) return res.json({ items: [] });
    const items = await prisma.aiSchemaBlueprint.findMany({
      where: { companyId: company.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({ items, companySlug: company.slug, pgSchemaName: tenantSchemaName(company.id) });
  }),
);

aiStudioRouter.get(
  '/blueprints/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    if (!isUuid(req.params.id)) throw notFound('Schema blueprint');
    const bp = await prisma.aiSchemaBlueprint.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!bp) throw notFound('Schema blueprint');
    res.json({ blueprint: bp, companySlug: company!.slug });
  }),
);

/** Executes the generated DDL into the company's isolated PostgreSQL schema and loads available rows. */
aiStudioRouter.post(
  '/blueprints/:id/load',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    if (!isUuid(req.params.id)) throw notFound('Schema blueprint');
    const bp = await prisma.aiSchemaBlueprint.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!bp) throw notFound('Schema blueprint');

    const tables = bp.tablesJson as unknown as TableSpec[];
    const insightsObj = (bp.insights ?? {}) as { denormalizedViews?: DenormalizedViewSpec[]; inlineSampleRows?: Record<string, unknown>[] };
    const denormalizedViews = Array.isArray(insightsObj.denormalizedViews) ? insightsObj.denormalizedViews : [];
    let rowsToLoad: Record<string, unknown>[] = [];

    if (bp.datasetId) {
      const ds = await prisma.dataset.findFirst({ where: { id: bp.datasetId, companyId: company!.id }, include: { file: true } });
      if (ds) {
        try {
          const ex = await getSheet(`${company!.id}:${ds.file.id}`, ds.file.storedPath, ds.file.extension, config.maxSheetRows, ds.sheetName, ds.headerRow, 10000);
          rowsToLoad = ex.rows.map((r) => {
            const obj: Record<string, unknown> = {};
            ex.headers.forEach((h, i) => {
              obj[h] = r.values[i] ?? null;
            });
            return obj;
          });
        } catch {
          /* load schema only if source file unavailable */
        }
      }
    } else if (Array.isArray(insightsObj.inlineSampleRows)) {
      rowsToLoad = insightsObj.inlineSampleRows;
    }

    const result = await loadBlueprintToPostgres(businessPool, bp.pgSchemaName, tables, denormalizedViews, rowsToLoad);
    const updated = await prisma.aiSchemaBlueprint.update({
      where: { id: bp.id },
      data: { status: 'LOADED', loadedAt: new Date(), loadedRowCount: result.rowsLoaded },
    });

    await audit(req, 'ai_studio.schema_load', 'ai_schema_blueprint', bp.id, {
      companyId: company!.id,
      pgSchemaName: bp.pgSchemaName,
      tablesCreated: result.tablesCreated,
      rowsLoaded: result.rowsLoaded,
    });

    res.json({ blueprint: updated, ...result, companySlug: company!.slug });
  }),
);

/** Download schema artifacts for multi-purpose external use (SQL, Prisma, JSON Blueprint, OpenAPI 3.0). */
aiStudioRouter.get(
  '/blueprints/:id/download',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    if (!isUuid(req.params.id)) throw notFound('Schema blueprint');
    const bp = await prisma.aiSchemaBlueprint.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!bp) throw notFound('Schema blueprint');

    const format = parse(z.enum(['sql', 'prisma', 'json', 'openapi']), req.query.format ?? 'sql');
    const base = `${fileSlug(company!.name, 'company')}_${fileSlug(bp.name, 'schema')}`;
    await audit(req, 'ai_studio.schema_download', 'ai_schema_blueprint', bp.id, { companyId: company!.id, format });

    if (format === 'sql') {
      res.setHeader('Content-Type', 'application/sql; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.sql"`);
      return res.send(bp.ddlSql);
    }
    if (format === 'prisma') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.prisma"`);
      return res.send(bp.prismaSchema);
    }
    if (format === 'openapi') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.openapi.json"`);
      return res.send(JSON.stringify(bp.openapiSpec, null, 2));
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.schema.json"`);
    return res.send(
      JSON.stringify(
        {
          name: bp.name,
          company: company!.name,
          pgSchemaName: bp.pgSchemaName,
          provider: bp.provider,
          model: bp.model,
          tables: bp.tablesJson,
          insights: bp.insights,
        },
        null,
        2,
      ),
    );
  }),
);

aiStudioRouter.delete(
  '/blueprints/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    await assertFeatureAllowed(company!.id, 'apiConnections');
    if (!isUuid(req.params.id)) throw notFound('Schema blueprint');
    const bp = await prisma.aiSchemaBlueprint.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!bp) throw notFound('Schema blueprint');
    await prisma.aiSchemaBlueprint.delete({ where: { id: bp.id } });
    await audit(req, 'ai_studio.blueprint_delete', 'ai_schema_blueprint', bp.id, { companyId: company!.id });
    res.status(204).end();
  }),
);

// ───────────────────────── Company Developer API Keys ─────────────────────────

aiStudioRouter.get(
  '/api-keys',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: false });
    if (!company) return res.json({ items: [] });
    const items = await prisma.companyApiKey.findMany({
      where: { companyId: company.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, keyPrefix: true, scopes: true, blueprintId: true, lastUsedAt: true, expiresAt: true, revokedAt: true, createdAt: true },
    });
    res.json({ items, companySlug: company.slug });
  }),
);

aiStudioRouter.post(
  '/api-keys',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    await assertFeatureAllowed(company!.id, 'apiConnections');
    await assertModuleEntitlement(company!.id, 'api_integration', 'WRITE');
    const body = parse(
      z.object({
        name: z.string().trim().min(2).max(100),
        scopes: z.array(z.enum(['read', 'write'])).min(1).default(['read']),
        blueprintId: z.string().uuid().optional().nullable(),
      }),
      req.body,
    );

    const rawSecret = `df_live_${randomBytes(24).toString('base64url')}`;
    const keyPrefix = rawSecret.slice(0, 14);
    const created = await prisma.companyApiKey.create({
      data: {
        companyId: company!.id,
        createdById: req.user!.id,
        name: body.name,
        keyPrefix,
        keyHash: sha256(rawSecret),
        scopes: [...new Set(body.scopes)],
        blueprintId: body.blueprintId ?? null,
      },
      select: { id: true, name: true, keyPrefix: true, scopes: true, createdAt: true },
    });

    await audit(req, 'ai_studio.api_key_create', 'company_api_key', created.id, { companyId: company!.id, scopes: created.scopes });
    res.status(201).json({ apiKey: created, secret: rawSecret, companySlug: company!.slug });
  }),
);

aiStudioRouter.delete(
  '/api-keys/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    await assertFeatureAllowed(company!.id, 'apiConnections');
    if (!isUuid(req.params.id)) throw notFound('API key');
    const k = await prisma.companyApiKey.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!k) throw notFound('API key');
    await prisma.companyApiKey.update({ where: { id: k.id }, data: { revokedAt: new Date() } });
    await audit(req, 'ai_studio.api_key_revoke', 'company_api_key', k.id, { companyId: company!.id });
    res.status(204).end();
  }),
);
