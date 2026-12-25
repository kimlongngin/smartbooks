import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import * as XLSX from 'xlsx';
import PDFDocument from 'pdfkit';
import type { Prisma } from '@dataflow/database';
import { sanitizeExportCell } from '@dataflow/shared';
import { executeRecords, filterOptions, generateDashboard, SALES_METRICS, SALES_DIMENSIONS, TemplateMismatchError, type GenericColumn, type KpiResult, type SeriesResult, type TemplateDefinition } from '@dataflow/dashboard-engine';
import { prisma, readerPool, ah, parse, HttpError, audit, paging, notFound, getCompanyName, fileSlug } from '../lib/core';
import { requireAuth, dashboardForUser, datasetForUser, isAdmin } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { assertCountLimit } from '../lib/subscriptions';
import { loadDashboardFull, runAllWidgets, parseFilters, filtersFromQuery, contextFor, dashboardColumns } from '../lib/dashboards';
import { buildExcelDashboard, type ExcelChart, type ExcelKpi, type ExcelRecordColumn, type ValueFormat } from '../lib/excelDashboard';

export const dashboardsRouter = Router();
dashboardsRouter.use(requireAuth);

const filterFields = (d: { filters: { field: string; filterType: string }[] }) => d.filters.filter((f) => f.filterType === 'MULTI_SELECT').map((f) => f.field);

dashboardsRouter.get(
  '/',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const q = parse(z.object({ scope: z.enum(['mine', 'all']).optional(), q: z.string().max(200).optional(), status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional() }), req.query);
    const allScope = q.scope === 'all' && isAdmin(req);
    const company = allScope ? null : await resolveActiveCompany(req, { required: false });
    if (!allScope && !company) return res.json({ items: [], total: 0, page, pageSize });
    const where: Prisma.DashboardWhereInput = allScope
      ? {}
      : {
          companyId: company!.id,
          OR: [{ status: 'PUBLISHED' }, { ownerId: req.user!.id }, { permissions: { some: { userId: req.user!.id } } }],
        };
    if (q.q) where.title = { contains: q.q, mode: 'insensitive' };
    if (q.status) where.status = q.status;
    const [items, total] = await Promise.all([
      prisma.dashboard.findMany({
        where,
        orderBy: [{ lastViewedAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
        skip,
        take,
        include: {
          dataset: { select: { id: true, name: true, classification: true, file: { select: { originalName: true } } } },
          owner: { select: { id: true, name: true } },
          template: { select: { key: true, name: true } },
          _count: { select: { widgets: true } },
          widgets: { select: { type: true } },
        },
      }),
      prisma.dashboard.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

/** Lists all published SME dashboard templates available to the active company (global + company-specific). */
dashboardsRouter.get(
  '/templates',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: false });
    const items = await prisma.dashboardTemplate.findMany({
      where: {
        status: 'PUBLISHED',
        currentVersionId: { not: null },
        OR: [{ companyId: null }, ...(company ? [{ companyId: company.id }] : [])],
      },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
      include: {
        versions: { where: { status: 'PUBLISHED' }, orderBy: { version: 'desc' }, take: 1, select: { id: true, version: true, definition: true } },
        _count: { select: { dashboards: true } },
      },
    });
    res.json({
      items: items.map((t) => ({
        ...t,
        isCustom: Boolean(t.companyId),
      })),
    });
  }),
);

const customTemplateSchema = z.object({
  name: z.string().trim().min(2, 'Template name must be at least 2 characters').max(120),
  category: z.string().trim().min(2).max(60).default('Custom'),
  description: z.string().trim().max(500).optional().nullable(),
  titleSuffix: z.string().trim().max(80).optional(),
  maxKpis: z.number().int().min(1).max(6).default(3),
  maxCategoryCharts: z.number().int().min(1).max(6).default(3),
  includeTrend: z.boolean().default(true),
  includeQuality: z.boolean().default(false),
  includeTable: z.boolean().default(true),
  currencyMeasures: z.boolean().default(true),
  chartTypes: z.array(z.enum(['BAR', 'HBAR', 'DONUT'])).min(1).max(6).default(['BAR', 'DONUT', 'HBAR']),
  preferredMeasures: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  preferredDimensions: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
});

function buildCustomDefinition(body: z.infer<typeof customTemplateSchema>): TemplateDefinition {
  return {
    domain: 'generic',
    requiredFields: [],
    optionalFields: [...body.preferredMeasures, ...body.preferredDimensions],
    kpis: [],
    charts: [],
    filters: [],
    generic: {
      maxKpis: body.maxKpis,
      maxCategoryCharts: body.maxCategoryCharts,
      includeTrend: body.includeTrend,
      includeQuality: body.includeQuality,
      includeTable: body.includeTable,
      titleSuffix: body.titleSuffix || body.name,
      preferredMeasures: body.preferredMeasures,
      preferredDimensions: body.preferredDimensions,
      chartTypes: body.chartTypes,
      currencyMeasures: body.currencyMeasures,
    },
  };
}

/** Creates a company-scoped custom SME report template (published immediately for company members). */
dashboardsRouter.post(
  '/templates',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(customTemplateSchema, req.body);
    const slugBase = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'custom';
    const key = `custom_${company!.id.slice(0, 6)}_${slugBase}_${Date.now().toString(36).slice(-4)}`;
    const definition = buildCustomDefinition(body);

    const template = await prisma.$transaction(async (tx) => {
      const created = await tx.dashboardTemplate.create({
        data: {
          companyId: company!.id,
          key,
          name: body.name,
          description: body.description ?? null,
          category: body.category,
          status: 'PUBLISHED',
        },
      });
      const v = await tx.dashboardTemplateVersion.create({
        data: {
          templateId: created.id,
          version: 1,
          status: 'PUBLISHED',
          definition: definition as unknown as Prisma.InputJsonValue,
          changelog: 'Created custom company template',
          createdById: req.user!.id,
          publishedAt: new Date(),
        },
      });
      return tx.dashboardTemplate.update({
        where: { id: created.id },
        data: { currentVersionId: v.id },
        include: { versions: { orderBy: { version: 'desc' }, take: 1 }, _count: { select: { dashboards: true } } },
      });
    });

    await audit(req, 'template.custom_create', 'dashboard_template', template.id, { companyId: company!.id, name: body.name });
    res.status(201).json({ template: { ...template, isCustom: true } });
  }),
);

/** Updates a company-scoped custom template (publishes a new version cleanly). */
dashboardsRouter.patch(
  '/templates/:templateId',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.dashboardTemplate.findFirst({
      where: { id: req.params.templateId, companyId: company!.id },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    if (!existing) throw notFound('Custom template');
    const body = parse(customTemplateSchema, req.body);
    const definition = buildCustomDefinition(body);
    const nextVer = (existing.versions[0]?.version ?? 0) + 1;

    const updated = await prisma.$transaction(async (tx) => {
      await tx.dashboardTemplateVersion.updateMany({ where: { templateId: existing.id, status: 'PUBLISHED' }, data: { status: 'SUPERSEDED' } });
      const v = await tx.dashboardTemplateVersion.create({
        data: {
          templateId: existing.id,
          version: nextVer,
          status: 'PUBLISHED',
          definition: definition as unknown as Prisma.InputJsonValue,
          changelog: `Updated by ${req.user!.name}`,
          createdById: req.user!.id,
          publishedAt: new Date(),
        },
      });
      return tx.dashboardTemplate.update({
        where: { id: existing.id },
        data: { name: body.name, category: body.category, description: body.description ?? null, currentVersionId: v.id, status: 'PUBLISHED' },
        include: { versions: { orderBy: { version: 'desc' }, take: 1 }, _count: { select: { dashboards: true } } },
      });
    });

    await audit(req, 'template.custom_update', 'dashboard_template', existing.id, { companyId: company!.id, version: nextVer });
    res.json({ template: { ...updated, isCustom: true } });
  }),
);

/** Deletes a company-scoped custom template. */
dashboardsRouter.delete(
  '/templates/:templateId',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.dashboardTemplate.findFirst({ where: { id: req.params.templateId, companyId: company!.id } });
    if (!existing) throw notFound('Custom template');
    await prisma.dashboardTemplate.delete({ where: { id: existing.id } });
    await audit(req, 'template.custom_delete', 'dashboard_template', existing.id, { companyId: company!.id });
    res.status(204).end();
  }),
);

/** Generates a new dashboard from any published SME template on a READY dataset in the active company. */
dashboardsRouter.post(
  '/from-template',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        datasetId: z.string().uuid(),
        templateId: z.string().uuid(),
        title: z.string().trim().min(2).max(160).optional(),
      }),
      req.body,
    );
    await assertCountLimit(company!.id, 'dashboards');
    const ds = await datasetForUser(req, body.datasetId, 'MEMBER');
    if (ds.status !== 'READY' || !ds.currentVersionId) {
      throw new HttpError(409, 'Dataset must finish ETL processing before applying a dashboard template');
    }
    const tpl = await prisma.dashboardTemplate.findFirst({
      where: {
        id: body.templateId,
        status: 'PUBLISHED',
        OR: [{ companyId: null }, { companyId: company!.id }],
      },
    });
    if (!tpl || !tpl.currentVersionId) throw notFound('Template');
    const tv = await prisma.dashboardTemplateVersion.findUnique({ where: { id: tpl.currentVersionId } });
    if (!tv) throw notFound('Template version');

    const [cols, version] = await Promise.all([
      prisma.datasetColumn.findMany({ where: { datasetId: ds.id }, orderBy: { position: 'asc' } }),
      prisma.datasetVersion.findUnique({ where: { id: ds.currentVersionId } }),
    ]);
    const colMeta = new Map(cols.map((c) => [c.normalizedName, c]));
    const outSchema = (version?.outputSchema ?? []) as { name: string; type: string; from?: string }[];
    const genericColumns: GenericColumn[] = outSchema.length
      ? outSchema.map((c) => {
          const src = c.from ? colMeta.get(c.from) : colMeta.get(c.name);
          return { name: c.name, label: src ? src.sourceName : c.name, type: c.type, semanticRole: src?.semanticRole ?? 'measure' };
        })
      : cols.map((c) => ({ name: c.normalizedName, label: c.sourceName, type: c.inferredType, semanticRole: c.semanticRole }));

    const canonicalMap: Record<string, string> = {};
    for (const c of cols) if (c.canonicalField) canonicalMap[c.canonicalField] = c.sourceName;

    let spec;
    try {
      spec = generateDashboard(
        {
          name: ds.name,
          classification: (ds.classification ?? 'generic') as 'beverage_sales' | 'generic',
          canonicalMap,
          columns: genericColumns,
          rowCount: ds.rowCount,
        },
        tv.definition as unknown as TemplateDefinition,
      );
    } catch (e) {
      if (e instanceof TemplateMismatchError) throw new HttpError(422, e.message, e.missing);
      throw e;
    }

    // If a generic SME template is applied to a sales_3nf dataset, adapt bindings to read sales_3nf or ensure compatible storage
    if (ds.storageKind === 'sales_3nf' && (tv.definition as { domain?: string }).domain === 'generic') {
      throw new HttpError(422, 'This dataset uses the 3NF Beverage Sales model; use the Executive Sales & Profit template for it.');
    }

    const dashboard = await prisma.$transaction(async (tx) => {
      const d = await tx.dashboard.create({
        data: {
          ownerId: req.user!.id,
          companyId: company!.id,
          datasetId: ds.id,
          templateId: tpl.id,
          templateVersionId: tv.id,
          title: body.title ?? spec.title,
          description: spec.description,
          status: 'PUBLISHED',
          isAutoGenerated: false,
          publishedAt: new Date(),
          layout: { ...spec.layout, columns: genericColumns } as unknown as Prisma.InputJsonValue,
        },
      });
      for (const [i, w] of spec.widgets.entries()) {
        await tx.dashboardWidget.create({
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
                datasetId: ds.id,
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
      }
      await tx.dashboardFilter.createMany({
        data: spec.filters.map((f, i) => ({
          dashboardId: d.id,
          field: f.field,
          label: f.label,
          filterType: f.filterType,
          config: f.config as Prisma.InputJsonValue,
          orderIndex: i,
        })),
      });
      return d;
    });

    await audit(req, 'dashboard.create_from_template', 'dashboard', dashboard.id, {
      companyId: company!.id,
      templateKey: tpl.key,
      datasetId: ds.id,
    });
    res.status(201).json({ dashboard });
  }),
);

dashboardsRouter.get(
  '/:id',
  ah(async (req, res) => {
    await dashboardForUser(req, req.params.id);
    const d = await loadDashboardFull(req.params.id);
    if (!d) throw notFound('Dashboard');
    await prisma.dashboard.update({ where: { id: d.id }, data: { lastViewedAt: new Date() } });
    const latestJob = d.datasetId
      ? await prisma.etlJob.findFirst({ where: { datasetId: d.datasetId, status: 'SUCCEEDED' }, orderBy: { finishedAt: 'desc' }, select: { id: true, finishedAt: true, rowsLoaded: true, rowsRejected: true } })
      : null;
    res.json({ dashboard: d, latestJob, canEdit: isAdmin(req) || d.ownerId === req.user!.id });
  }),
);

dashboardsRouter.post(
  '/:id/query',
  ah(async (req, res) => {
    await dashboardForUser(req, req.params.id);
    const d = await loadDashboardFull(req.params.id);
    if (!d?.datasetId) throw new HttpError(409, 'Dashboard has no dataset');
    const body = parse(z.object({ filters: z.unknown().optional(), widgetKeys: z.array(z.string().max(80)).max(100).optional() }), req.body ?? {});
    const filters = parseFilters(body.filters, filterFields(d));
    const widgets = await runAllWidgets(d, filters, body.widgetKeys);
    res.json({ widgets, filters, generatedAt: new Date().toISOString() });
  }),
);

dashboardsRouter.get(
  '/:id/filter-options',
  ah(async (req, res) => {
    await dashboardForUser(req, req.params.id);
    const d = await loadDashboardFull(req.params.id);
    if (!d?.datasetId) throw new HttpError(409, 'Dashboard has no dataset');
    const r = await filterOptions(readerPool, d.dataset!.storageKind as 'sales_3nf' | 'generic', contextFor(d, {}), filterFields(d));
    res.json(r);
  }),
);

const recordsSchema = z.object({
  filters: z.unknown().optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(200).default(25),
  sort: z.string().max(60).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
});

dashboardsRouter.post(
  '/:id/records',
  ah(async (req, res) => {
    await dashboardForUser(req, req.params.id);
    const d = await loadDashboardFull(req.params.id);
    if (!d?.datasetId) throw new HttpError(409, 'Dashboard has no dataset');
    const body = parse(recordsSchema, req.body ?? {});
    const filters = parseFilters(body.filters, filterFields(d));
    const page = await executeRecords(readerPool, d.dataset!.storageKind as 'sales_3nf' | 'generic', contextFor(d, filters), body);
    res.json(page);
  }),
);

/** List public time-limited share links for this dashboard (owner or admin). */
dashboardsRouter.get(
  '/:id/public-links',
  ah(async (req, res) => {
    const d = await dashboardForUser(req, req.params.id);
    if (d.ownerId !== req.user!.id && !isAdmin(req)) throw new HttpError(403, 'Only the dashboard owner or admin can manage public links');
    const links = await prisma.dashboardPublicLink.findMany({
      where: { dashboardId: d.id, isActive: true },
      orderBy: { createdAt: 'desc' },
      include: { createdBy: { select: { id: true, name: true } } },
    });
    const now = Date.now();
    res.json({
      items: links.map((l) => ({
        ...l,
        isExpired: Boolean(l.expiresAt && l.expiresAt.getTime() <= now),
      })),
    });
  }),
);

/** Create a new public share link with optional time limit (hours or custom timestamp). */
dashboardsRouter.post(
  '/:id/public-links',
  ah(async (req, res) => {
    const d = await dashboardForUser(req, req.params.id);
    if (d.ownerId !== req.user!.id && !isAdmin(req)) throw new HttpError(403, 'Only the dashboard owner or admin can create public links');
    const body = parse(
      z.object({
        label: z.string().trim().max(120).optional().nullable(),
        expiresInHours: z.number().min(0.25).max(8760).optional().nullable(),
        expiresAt: z.string().datetime().optional().nullable(),
        allowFilters: z.boolean().default(true),
      }),
      req.body ?? {},
    );

    let expiresAt: Date | null = null;
    if (body.expiresAt) {
      expiresAt = new Date(body.expiresAt);
      if (expiresAt.getTime() <= Date.now()) throw new HttpError(400, 'Expiration date must be in the future');
    } else if (body.expiresInHours) {
      expiresAt = new Date(Date.now() + body.expiresInHours * 3600 * 1000);
    }

    const token = crypto.randomBytes(24).toString('base64url');
    const link = await prisma.dashboardPublicLink.create({
      data: {
        dashboardId: d.id,
        createdById: req.user!.id,
        token,
        label: body.label || null,
        expiresAt,
        allowFilters: body.allowFilters,
      },
      include: { createdBy: { select: { id: true, name: true } } },
    });
    await audit(req, 'dashboard.public_link_create', 'dashboard', d.id, {
      linkId: link.id,
      expiresAt: expiresAt?.toISOString() ?? null,
      companyId: d.companyId ?? undefined,
    });
    res.status(201).json({ link: { ...link, isExpired: false } });
  }),
);

/** Revoke / delete a public share link immediately. */
dashboardsRouter.delete(
  '/:id/public-links/:linkId',
  ah(async (req, res) => {
    const d = await dashboardForUser(req, req.params.id);
    if (d.ownerId !== req.user!.id && !isAdmin(req)) throw new HttpError(403, 'Only the dashboard owner or admin can revoke public links');
    const existing = await prisma.dashboardPublicLink.findFirst({ where: { id: req.params.linkId, dashboardId: d.id } });
    if (!existing) throw notFound('Public share link');
    await prisma.dashboardPublicLink.update({ where: { id: existing.id }, data: { isActive: false } });
    await audit(req, 'dashboard.public_link_revoke', 'dashboard', d.id, { linkId: existing.id, companyId: d.companyId ?? undefined });
    res.status(204).end();
  }),
);

async function* allRecords(d: NonNullable<Awaited<ReturnType<typeof loadDashboardFull>>>, filters: Parameters<typeof contextFor>[1], cap: number) {
  let page = 1;
  let sent = 0;
  let total: number | undefined;
  for (;;) {
    const r = await executeRecords(readerPool, d.dataset!.storageKind as 'sales_3nf' | 'generic', contextFor(d, filters), { page, pageSize: 5000, maxPageSize: 5000, knownTotal: total });
    total = r.total;
    if (page === 1) yield { columns: r.columns, total: r.total };
    for (const row of r.rows) {
      if (sent >= cap) return;
      sent++;
      yield { row };
    }
    if (page * 5000 >= r.total) return;
    page++;
  }
}

const EXPORT_CAP = 200000;

/** Exports only data the caller is authorized to view, with the active filters applied. */
dashboardsRouter.get(
  '/:id/export',
  ah(async (req, res) => {
    await dashboardForUser(req, req.params.id);
    const d = await loadDashboardFull(req.params.id);
    if (!d?.datasetId) throw new HttpError(409, 'Dashboard has no dataset');
    const format = parse(z.enum(['csv', 'xlsx', 'pdf', 'json']), req.query.format ?? 'csv');
    const filters = filtersFromQuery(req, filterFields(d));
    const company = d.company?.displayName ?? d.company?.name ?? (await getCompanyName());
    const base = `${fileSlug(company, 'company')}_${fileSlug(d.title, 'dashboard')}`;
    await audit(req, 'dashboard.export', 'dashboard', d.id, { format, filters, companyId: d.companyId ?? undefined });

    if (format === 'json') {
      // Portable dashboard definition (layout, widgets, bindings, filters) — no business data.
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.dashboard.json"`);
      return res.send(
        JSON.stringify(
          {
            format: 'dataflow-ai/dashboard@1',
            exportedAt: new Date().toISOString(),
            company,
            dashboard: { title: d.title, description: d.description, status: d.status, layout: { ...(d.layout as object), columns: undefined } },
            template: d.template ? { key: d.template.key, name: d.template.name, version: d.templateVersion?.version ?? null } : null,
            dataset: d.dataset ? { name: d.dataset.name, classification: d.dataset.classification, storageKind: d.dataset.storageKind } : null,
            widgets: d.widgets.map((w) => ({ key: w.key, type: w.type, title: w.title, config: w.config, layout: w.layout, query: w.binding?.query ?? null, sourceKind: w.binding?.sourceKind ?? null })),
            filters: d.filters.map((f) => ({ field: f.field, label: f.label, filterType: f.filterType })),
          },
          null,
          2,
        ),
      );
    }

    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(sanitizeExportCell(v));
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      let cols: string[] = [];
      res.write('\uFEFF');
      for await (const item of allRecords(d, filters, EXPORT_CAP)) {
        if ('columns' in item) {
          cols = item.columns ?? [];
          res.write(cols.map(esc).join(',') + '\n');
        } else res.write(cols.map((c) => esc((item.row as Record<string, unknown>)[c])).join(',') + '\n');
      }
      return res.end();
    }

    const results = await runAllWidgets(d, filters);
    if (format === 'xlsx') {
      const buf = await buildDashboardWorkbook(d, filters, results, company);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
      return res.send(buf);
    }

    // PDF summary report
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    doc.pipe(res);
    const fmt = (v: number | null | undefined, f?: string) =>
      v === null || v === undefined ? '—' : f === 'percent' ? `${(v * 100).toFixed(2)}%` : f === 'currency' ? `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
    doc.fillColor('#4F46E5').fontSize(10).text(company.toUpperCase(), { characterSpacing: 1 });
    doc.moveDown(0.2).fillColor('#101828').fontSize(18).text(d.title);
    doc.moveDown(0.3).fontSize(9).fillColor('#64748B').text(`Dataset: ${d.dataset?.name ?? ''}  •  Generated ${new Date().toISOString()}  •  Source: PostgreSQL`);
    doc.text(`Filters: ${filters.dateFrom || filters.dateTo ? `${filters.dateFrom ?? '…'} → ${filters.dateTo ?? '…'}` : 'all dates'}${Object.entries(filters.categories ?? {}).map(([k, v]) => `; ${k}: ${v.join(', ')}`).join('')}`);
    doc.moveDown();
    doc.fillColor('#4F46E5').fontSize(12).text('Key metrics');
    doc.moveDown(0.3).fillColor('#101828').fontSize(10);
    for (const w of d.widgets.filter((x) => x.type === 'KPI')) {
      const r = results[w.key]?.data as KpiResult | undefined;
      const m = (w.binding?.query as { metrics: string[] })?.metrics?.[0];
      const f = (w.config as { format?: string })?.format ?? SALES_METRICS[m ?? '']?.format;
      const delta = r?.deltaPct?.[m!];
      doc.text(`${w.title}: ${fmt(r?.values[m!], f)}${delta !== null && delta !== undefined ? `   (${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}% vs previous period)` : ''}`);
    }
    for (const w of d.widgets.filter((x) => ['BAR', 'HBAR', 'DONUT', 'LINE', 'AREA'].includes(x.type))) {
      const r = results[w.key]?.data as SeriesResult | undefined;
      if (!r) continue;
      doc.moveDown().fillColor('#4F46E5').fontSize(12).text(w.title);
      doc.moveDown(0.2).fillColor('#101828').fontSize(9);
      for (const row of r.rows.slice(0, 24)) {
        doc.text(`${String(row[r.dimension])}: ${r.metrics.map((m) => `${SALES_METRICS[m]?.label ?? m} ${fmt(row[m] as number, SALES_METRICS[m]?.format)}`).join('   ')}`);
      }
    }
    doc.end();
  }),
);

dashboardsRouter.post(
  '/:id/permissions',
  ah(async (req, res) => {
    const dash = await dashboardForUser(req, req.params.id, 'EDIT');
    if (!isAdmin(req) && dash.ownerId !== req.user!.id) throw new HttpError(403, 'Only the owner can share');
    const body = parse(z.object({ email: z.string().email(), permission: z.enum(['VIEW', 'EDIT']).default('VIEW') }), req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email.toLowerCase() } });
    if (!user) throw notFound('User');
    const p = await prisma.dashboardPermission.upsert({
      where: { dashboardId_userId: { dashboardId: dash.id, userId: user.id } },
      update: { permission: body.permission, grantedById: req.user!.id },
      create: { dashboardId: dash.id, userId: user.id, permission: body.permission, grantedById: req.user!.id },
    });
    await audit(req, 'dashboard.share', 'dashboard', dash.id, { userId: user.id, permission: body.permission });
    res.status(201).json({ permission: p });
  }),
);

dashboardsRouter.get(
  '/:id/permissions',
  ah(async (req, res) => {
    const dash = await dashboardForUser(req, req.params.id);
    const items = await prisma.dashboardPermission.findMany({ where: { dashboardId: dash.id }, include: { user: { select: { id: true, name: true, email: true } } } });
    res.json({ items });
  }),
);

dashboardsRouter.delete(
  '/:id/permissions/:userId',
  ah(async (req, res) => {
    const dash = await dashboardForUser(req, req.params.id, 'EDIT');
    if (!isAdmin(req) && dash.ownerId !== req.user!.id) throw new HttpError(403, 'Only the owner can change sharing');
    await prisma.dashboardPermission.deleteMany({ where: { dashboardId: dash.id, userId: req.params.userId } });
    await audit(req, 'dashboard.unshare', 'dashboard', dash.id, { userId: req.params.userId });
    res.status(204).end();
  }),
);


// ───────────────────────── Native Excel dashboard ─────────────────────────

type FullDashboard = NonNullable<Awaited<ReturnType<typeof loadDashboardFull>>>;

const SALES_RECORD_META: Record<string, { header: string; format: ValueFormat }> = {
  invoice_date: { header: 'Invoice Date', format: 'date' },
  retailer: { header: 'Retailer', format: 'text' },
  source_retailer_id: { header: 'Retailer ID', format: 'integer' },
  region: { header: 'Region', format: 'text' },
  state: { header: 'State', format: 'text' },
  city: { header: 'City', format: 'text' },
  beverage_brand: { header: 'Beverage Brand', format: 'text' },
  price_per_unit: { header: 'Price per Unit', format: 'currency' },
  units_sold: { header: 'Units Sold', format: 'integer' },
  total_sales: { header: 'Total Sales', format: 'currency' },
  operating_profit: { header: 'Operating Profit', format: 'currency' },
  operating_margin: { header: 'Operating Margin', format: 'percent' },
};
const SALES_KPI_FORMULA: Record<string, string> = {
  total_sales: 'SUM(Records[Total Sales])',
  operating_profit: 'SUM(Records[Operating Profit])',
  units_sold: 'SUM(Records[Units Sold])',
  operating_margin: 'IFERROR(SUM(Records[Operating Profit])/SUM(Records[Total Sales]),0)',
  record_count: 'ROWS(Records)',
  avg_price_per_unit: 'IFERROR(SUM(Records[Total Sales])/SUM(Records[Units Sold]),0)',
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (v: string) => (/^\d{4}-\d{2}$/.test(v) ? `${MONTHS[Number(v.slice(5)) - 1]} ${v.slice(0, 4)}` : v);
const toFormat = (f?: string): ValueFormat => (f === 'currency' || f === 'percent' || f === 'integer' ? f : 'number');

async function buildDashboardWorkbook(d: FullDashboard, filters: Parameters<typeof contextFor>[1], results: Record<string, { data?: unknown; error?: string }>, company: string) {
  const sales = d.dataset?.storageKind === 'sales_3nf';
  const gcols = dashboardColumns(d);
  // Records columns + header names (unique; used by KPI structured-reference formulas)
  const recordCols: ExcelRecordColumn[] = [];
  const headerFor = new Map<string, string>();
  const used = new Set<string>();
  const addCol = (key: string, header: string, format: ValueFormat) => {
    let h = header.replace(/[\[\]#'@]/g, ' ').replace(/\s+/g, ' ').trim() || key;
    for (let i = 2; used.has(h.toLowerCase()); i++) h = `${header} (${i})`;
    used.add(h.toLowerCase());
    headerFor.set(key, h);
    recordCols.push({ key, header: h, format });
  };
  if (sales) for (const [k, m] of Object.entries(SALES_RECORD_META)) addCol(k, m.header, m.format);
  else {
    addCol('source_row_number', 'Source Row', 'integer');
    for (const c of gcols) addCol(c.name, c.label, c.type === 'integer' ? 'integer' : c.type === 'decimal' ? 'number' : c.type === 'date' ? 'date' : 'text');
  }
  const rows: Record<string, unknown>[] = [];
  let total = 0;
  for await (const item of allRecords(d, filters, 100000)) {
    if ('total' in item) total = item.total ?? 0;
    else rows.push(item.row as Record<string, unknown>);
  }

  const genericLabel = (m: string) => {
    if (m === 'count') return 'Records';
    const [agg, col] = m.split(':');
    return `${agg.toUpperCase()} of ${gcols.find((c) => c.name === col)?.label ?? col}`;
  };
  const metricLabel = (m: string) => (sales ? SALES_METRICS[m]?.label ?? m : genericLabel(m));
  const metricFormat = (m: string, fallback?: string): ValueFormat => (sales ? toFormat(SALES_METRICS[m]?.format) : m === 'count' ? 'integer' : toFormat(fallback));
  const genericFormula = (m: string) => {
    if (m === 'count') return 'ROWS(Records)';
    const [agg, col] = m.split(':');
    const h = headerFor.get(col);
    const fn = { sum: 'SUM', avg: 'AVERAGE', min: 'MIN', max: 'MAX' }[agg];
    return h && fn ? `${fn}(Records[${h}])` : null;
  };

  const metricColumnAndAgg = (m: string): { columnKey: string | null; agg: 'sum' | 'avg' | 'count' | 'ratio'; denominatorKey?: string } => {
    if (sales) {
      if (m === 'record_count') return { columnKey: null, agg: 'count' };
      if (m === 'operating_margin') return { columnKey: 'operating_profit', agg: 'ratio', denominatorKey: 'total_sales' };
      if (m === 'avg_price_per_unit') return { columnKey: 'total_sales', agg: 'ratio', denominatorKey: 'units_sold' };
      return { columnKey: m, agg: 'sum' };
    }
    if (m === 'count') return { columnKey: null, agg: 'count' };
    const [agg, col] = m.split(':');
    return { columnKey: col ?? null, agg: agg === 'avg' ? 'avg' : 'sum' };
  };

  const kpis: ExcelKpi[] = [];
  const charts: ExcelChart[] = [];
  for (const w of d.widgets) {
    const q = w.binding?.query as { metrics?: string[]; dimension?: string } | undefined;
    const data = results[w.key]?.data;
    if (w.type === 'KPI' && q?.metrics?.[0] && data) {
      const m = q.metrics[0];
      const r = data as KpiResult;
      const meta = metricColumnAndAgg(m);
      kpis.push({
        title: w.title,
        value: r.values[m] ?? null,
        previous: r.previous?.[m] ?? null,
        delta: r.deltaPct?.[m] ?? null,
        format: toFormat((w.config as { format?: string })?.format ?? SALES_METRICS[m]?.format),
        formula: sales ? SALES_KPI_FORMULA[m] ?? null : genericFormula(m),
        columnKey: meta.columnKey,
        agg: meta.agg,
        denominatorKey: meta.denominatorKey ?? null,
        periodText: r.period?.from ? `${r.period.from} → ${r.period.to}` : undefined,
      });
    } else if (['LINE', 'AREA', 'BAR', 'HBAR', 'DONUT'].includes(w.type) && data && q?.dimension) {
      const r = data as SeriesResult;
      const first = metricFormat(r.metrics[0], (w.config as { format?: string })?.format);
      // one value axis per chart: keep series that share the first metric's format
      const metrics = w.type === 'DONUT' ? r.metrics.slice(0, 1) : r.metrics.filter((m) => metricFormat(m) === first).slice(0, 4);
      const dimKey = q.dimension;
      const isMonth = dimKey === 'month' || dimKey.startsWith('month:');
      charts.push({
        title: w.title,
        subtitle: (w.config as { subtitle?: string })?.subtitle,
        type: w.type as ExcelChart['type'],
        wide: ((w.layout as { w?: number })?.w ?? 6) >= 8,
        dimensionLabel: sales ? SALES_DIMENSIONS[dimKey]?.label ?? dimKey : isMonth ? 'Month' : gcols.find((c) => c.name === dimKey)?.label ?? dimKey,
        dimensionKey: isMonth ? null : dimKey,
        isMonth,
        categories: r.rows.map((row) => (isMonth ? monthLabel(String(row[r.dimension])) : String(row[r.dimension] ?? ''))),
        series: metrics.map((m) => {
          const meta = metricColumnAndAgg(m);
          return {
            name: metricLabel(m),
            format: metricFormat(m),
            columnKey: meta.columnKey,
            agg: meta.agg === 'ratio' ? 'sum' : meta.agg,
            values: r.rows.map((row) => (row[m] === null || row[m] === undefined ? null : Number(row[m]))),
          };
        }),
      });
    }
  }
  const f = filters;
  const filtersText =
    [f.dateFrom || f.dateTo ? `${f.dateFrom ?? '…'} → ${f.dateTo ?? '…'}` : 'All dates', ...Object.entries(f.categories ?? {}).filter(([, v]) => v.length).map(([k, v]) => `${k}: ${v.join(', ')}`)].join('; ');
  return buildExcelDashboard({
    company,
    title: d.title,
    datasetName: d.dataset?.name ?? '',
    sourceFile: d.dataset?.file?.originalName ?? null,
    templateName: d.template ? `${d.template.name}${d.templateVersion ? ` v${d.templateVersion.version}` : ''}` : null,
    filtersText,
    generatedAt: new Date(),
    kpis,
    charts,
    records: { columns: recordCols, rows, total },
  });
}
