import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@dataflow/database';
import { WIDGET_TYPES } from '@dataflow/shared';
import {
  SALES_METRICS,
  SALES_DIMENSIONS,
  SALES_FILTER_FIELDS,
  findBrokenReferences,
  executeKpi,
  executeSeries,
  BindingError,
  type BindingInput,
  type WidgetQuerySpec,
} from '@dataflow/dashboard-engine';
import { prisma, readerPool, ah, parse, HttpError, audit, paging, notFound } from '../../lib/core';
import { loadDashboardFull, dashboardColumns, contextFor, runWidget, parseFilters } from '../../lib/dashboards';

export const adminBuilderRouter = Router();

// ───────── Templates ─────────

const layoutSchema = z.object({ x: z.number().int().min(0).max(11), y: z.number().int().min(0).max(500), w: z.number().int().min(1).max(12), h: z.number().int().min(1).max(20) });
const templateDefinitionSchema = z.object({
  domain: z.enum(['beverage_sales', 'generic']),
  requiredFields: z.array(z.string().max(60)).max(40),
  optionalFields: z.array(z.string().max(60)).max(40).default([]),
  kpis: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]{1,60}$/), title: z.string().min(1).max(80), metric: z.string().max(60), format: z.enum(['currency', 'number', 'percent', 'integer']), icon: z.string().max(40).optional() })).max(12),
  charts: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z0-9_]{1,60}$/),
        type: z.enum(['LINE', 'AREA', 'BAR', 'HBAR', 'DONUT']),
        title: z.string().min(1).max(120),
        subtitle: z.string().max(200).optional(),
        metrics: z.array(z.string().max(60)).min(1).max(4),
        dimension: z.string().max(60),
        limit: z.number().int().min(1).max(500).optional(),
        sort: z.enum(['metric_desc', 'dimension_asc']).optional(),
        layout: layoutSchema,
      }),
    )
    .max(20),
  table: z.object({ key: z.string(), title: z.string().max(120), columns: z.array(z.string()).max(40), layout: layoutSchema }).optional(),
  filters: z.array(z.object({ field: z.string().max(60), label: z.string().max(80), type: z.enum(['DATE_RANGE', 'MULTI_SELECT']) })).max(10),
  generic: z
    .object({
      maxKpis: z.number().int().min(0).max(8),
      maxCategoryCharts: z.number().int().min(0).max(6),
      includeTrend: z.boolean(),
      includeQuality: z.boolean(),
      includeTable: z.boolean(),
      titleSuffix: z.string().max(80).optional(),
      preferredMeasures: z.array(z.string().max(60)).max(30).optional(),
      preferredDimensions: z.array(z.string().max(60)).max(30).optional(),
      chartTypes: z.array(z.enum(['BAR', 'HBAR', 'DONUT'])).max(6).optional(),
      currencyMeasures: z.boolean().optional(),
    })
    .optional(),
});

function validateTemplate(def: z.infer<typeof templateDefinitionSchema>) {
  const errors: string[] = [];
  if (def.domain === 'beverage_sales') {
    for (const k of def.kpis) if (!SALES_METRICS[k.metric]) errors.push(`KPI ${k.key}: unknown metric "${k.metric}"`);
    for (const c of def.charts) {
      for (const m of c.metrics) if (!SALES_METRICS[m]) errors.push(`Chart ${c.key}: unknown metric "${m}"`);
      if (!SALES_DIMENSIONS[c.dimension]) errors.push(`Chart ${c.key}: unknown dimension "${c.dimension}"`);
    }
    for (const f of def.filters) if (f.type === 'MULTI_SELECT' && !(SALES_FILTER_FIELDS as readonly string[]).includes(f.field)) errors.push(`Filter ${f.field} is not filterable`);
  }
  const keys = [...def.kpis.map((k) => k.key), ...def.charts.map((c) => c.key)];
  if (new Set(keys).size !== keys.length) errors.push('Widget keys must be unique');
  return errors;
}

adminBuilderRouter.get(
  '/templates',
  ah(async (_req, res) => {
    const items = await prisma.dashboardTemplate.findMany({
      orderBy: { createdAt: 'asc' },
      include: { versions: { orderBy: { version: 'desc' } }, _count: { select: { dashboards: true } } },
    });
    res.json({ items, catalog: { metrics: SALES_METRICS, dimensions: Object.fromEntries(Object.entries(SALES_DIMENSIONS).map(([k, v]) => [k, v.label])), filterFields: SALES_FILTER_FIELDS } });
  }),
);

adminBuilderRouter.get(
  '/templates/:id',
  ah(async (req, res) => {
    const t = await prisma.dashboardTemplate.findUnique({ where: { id: req.params.id }, include: { versions: { orderBy: { version: 'desc' } }, _count: { select: { dashboards: true } } } });
    if (!t) throw notFound('Template');
    res.json({ template: t });
  }),
);

adminBuilderRouter.post(
  '/templates',
  ah(async (req, res) => {
    const body = parse(z.object({ key: z.string().regex(/^[a-z0-9_]{3,60}$/), name: z.string().min(3).max(120), description: z.string().max(500).optional(), category: z.string().max(60).default('Custom'), definition: templateDefinitionSchema }), req.body);
    const errors = validateTemplate(body.definition);
    if (errors.length) throw new HttpError(400, 'Template definition is invalid', errors);
    if (await prisma.dashboardTemplate.findUnique({ where: { key: body.key } })) throw new HttpError(409, 'Template key already exists');
    const t = await prisma.dashboardTemplate.create({
      data: { key: body.key, name: body.name, description: body.description, category: body.category, status: 'DRAFT', versions: { create: { version: 1, definition: body.definition as Prisma.InputJsonValue, changelog: 'Created', createdById: req.user!.id } } },
      include: { versions: true },
    });
    await audit(req, 'template.create', 'dashboard_template', t.id);
    res.status(201).json({ template: t });
  }),
);

adminBuilderRouter.patch(
  '/templates/:id',
  ah(async (req, res) => {
    const body = parse(z.object({ name: z.string().min(3).max(120).optional(), description: z.string().max(500).optional(), category: z.string().max(60).optional(), status: z.enum(['DRAFT', 'PUBLISHED', 'DEPRECATED']).optional() }), req.body);
    const t = await prisma.dashboardTemplate.findUnique({ where: { id: req.params.id } });
    if (!t) throw notFound('Template');
    if (body.status === 'PUBLISHED' && !t.currentVersionId) throw new HttpError(409, 'Publish a version first');
    const updated = await prisma.dashboardTemplate.update({ where: { id: t.id }, data: body });
    await audit(req, 'template.update', 'dashboard_template', t.id, body);
    res.json({ template: updated });
  }),
);

adminBuilderRouter.post(
  '/templates/:id/versions',
  ah(async (req, res) => {
    const body = parse(z.object({ definition: templateDefinitionSchema, changelog: z.string().max(500).optional() }), req.body);
    const t = await prisma.dashboardTemplate.findUnique({ where: { id: req.params.id }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
    if (!t) throw notFound('Template');
    const errors = validateTemplate(body.definition);
    if (errors.length) throw new HttpError(400, 'Template definition is invalid', errors);
    const v = await prisma.dashboardTemplateVersion.create({
      data: { templateId: t.id, version: (t.versions[0]?.version ?? 0) + 1, definition: body.definition as Prisma.InputJsonValue, changelog: body.changelog, createdById: req.user!.id },
    });
    await audit(req, 'template.version.create', 'dashboard_template', t.id, { version: v.version });
    res.status(201).json({ version: v });
  }),
);

adminBuilderRouter.post(
  '/templates/:id/versions/:versionId/publish',
  ah(async (req, res) => {
    const v = await prisma.dashboardTemplateVersion.findFirst({ where: { id: req.params.versionId, templateId: req.params.id } });
    if (!v) throw notFound('Template version');
    await prisma.$transaction([
      prisma.dashboardTemplateVersion.updateMany({ where: { templateId: v.templateId, status: 'PUBLISHED' }, data: { status: 'SUPERSEDED' } }),
      prisma.dashboardTemplateVersion.update({ where: { id: v.id }, data: { status: 'PUBLISHED', publishedAt: new Date() } }),
      prisma.dashboardTemplate.update({ where: { id: v.templateId }, data: { currentVersionId: v.id, status: 'PUBLISHED' } }),
    ]);
    await audit(req, 'template.version.publish', 'dashboard_template', v.templateId, { version: v.version });
    res.json({ published: v.id, note: 'New ETL runs use this version. Existing dashboards keep their widgets until regenerated.' });
  }),
);

// ───────── Dashboard builder ─────────

adminBuilderRouter.get(
  '/dashboards',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const [items, total] = await Promise.all([
      prisma.dashboard.findMany({
        orderBy: { updatedAt: 'desc' },
        skip,
        take,
        include: { owner: { select: { name: true, email: true } }, dataset: { select: { name: true, classification: true } }, _count: { select: { widgets: true, permissions: true } } },
      }),
      prisma.dashboard.count(),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

function availableFields(d: NonNullable<Awaited<ReturnType<typeof loadDashboardFull>>>) {
  if (d.dataset?.storageKind === 'sales_3nf') {
    return {
      sourceKind: 'sales_3nf',
      metrics: Object.entries(SALES_METRICS).map(([key, v]) => ({ key, label: v.label, format: v.format })),
      dimensions: Object.entries(SALES_DIMENSIONS).map(([key, v]) => ({ key, label: v.label })),
      filterFields: [...SALES_FILTER_FIELDS],
    };
  }
  const cols = dashboardColumns(d);
  const numeric = cols.filter((c) => c.type === 'integer' || c.type === 'decimal');
  return {
    sourceKind: 'generic',
    metrics: [{ key: 'count', label: 'Record count', format: 'integer' }, ...numeric.flatMap((c) => ['sum', 'avg', 'min', 'max'].map((a) => ({ key: `${a}:${c.name}`, label: `${a.toUpperCase()} of ${c.label}`, format: 'number' })))],
    dimensions: [...cols.filter((c) => c.type !== 'decimal').map((c) => ({ key: c.name, label: c.label })), ...cols.filter((c) => c.type === 'date').map((c) => ({ key: `month:${c.name}`, label: `Month of ${c.label}` }))],
    filterFields: cols.filter((c) => c.semanticRole === 'dimension').map((c) => c.name),
  };
}

adminBuilderRouter.get(
  '/dashboards/:id',
  ah(async (req, res) => {
    const d = await loadDashboardFull(req.params.id);
    if (!d) throw notFound('Dashboard');
    res.json({ dashboard: d, fields: d.datasetId ? availableFields(d) : null, widgetTypes: WIDGET_TYPES });
  }),
);

const widgetSchema = z.object({
  key: z.string().regex(/^[a-z0-9_]{1,60}$/),
  type: z.enum(WIDGET_TYPES),
  title: z.string().min(1).max(120),
  config: z.record(z.unknown()).default({}),
  layout: layoutSchema,
  query: z.object({
    kind: z.enum(['kpi', 'series', 'quality', 'records']),
    metrics: z.array(z.string().max(80)).max(4).default([]),
    dimension: z.string().max(80).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    sort: z.enum(['metric_desc', 'dimension_asc']).optional(),
  }),
});

function kindFor(type: string) {
  return type === 'KPI' ? 'kpi' : type === 'TABLE' ? 'records' : type === 'QUALITY' ? 'quality' : 'series';
}

adminBuilderRouter.put(
  '/dashboards/:id',
  ah(async (req, res) => {
    const d = await loadDashboardFull(req.params.id);
    if (!d || !d.datasetId) throw notFound('Dashboard');
    const body = parse(
      z.object({
        title: z.string().min(1).max(200),
        description: z.string().max(1000).nullable().optional(),
        widgets: z.array(widgetSchema).max(40),
        filters: z.array(z.object({ field: z.string().max(80), label: z.string().max(80), filterType: z.enum(['DATE_RANGE', 'MULTI_SELECT']) })).max(10),
      }),
      req.body,
    );
    const fields = availableFields(d);
    const cols = dashboardColumns(d);
    const errors: string[] = [];
    const keys = new Set<string>();
    for (const w of body.widgets) {
      if (keys.has(w.key)) errors.push(`Duplicate widget key ${w.key}`);
      keys.add(w.key);
      if (w.query.kind !== kindFor(w.type)) errors.push(`Widget ${w.key}: query kind ${w.query.kind} does not match type ${w.type}`);
      if (w.query.kind === 'series' && !w.query.dimension) errors.push(`Widget ${w.key}: a dimension is required`);
      if ((w.query.kind === 'kpi' || w.query.kind === 'series') && !w.query.metrics.length) errors.push(`Widget ${w.key}: at least one metric is required`);
      const broken = findBrokenReferences({ sourceKind: fields.sourceKind as BindingInput['sourceKind'], query: w.query }, cols);
      if (broken.length) errors.push(`Widget ${w.key}: unknown field(s) ${broken.join(', ')}`);
    }
    for (const f of body.filters) if (f.filterType === 'MULTI_SELECT' && !fields.filterFields.includes(f.field)) errors.push(`Filter ${f.field} is not filterable`);
    if (errors.length) throw new HttpError(400, 'Dashboard definition is invalid', errors);

    const sourceObject = fields.sourceKind === 'sales_3nf' ? 'sales.v_sale_detail' : 'ds.dataset_rows';
    await prisma.$transaction(async (tx) => {
      await tx.dashboard.update({ where: { id: d.id }, data: { title: body.title, description: body.description ?? null, status: 'DRAFT' } });
      await tx.dashboardWidget.deleteMany({ where: { dashboardId: d.id, key: { notIn: body.widgets.map((w) => w.key) } } });
      for (const [i, w] of body.widgets.entries()) {
        const widget = await tx.dashboardWidget.upsert({
          where: { dashboardId_key: { dashboardId: d.id, key: w.key } },
          update: { type: w.type, title: w.title, config: w.config as Prisma.InputJsonValue, layout: w.layout, orderIndex: i },
          create: { dashboardId: d.id, key: w.key, type: w.type, title: w.title, config: w.config as Prisma.InputJsonValue, layout: w.layout, orderIndex: i },
        });
        await tx.widgetDataBinding.upsert({
          where: { widgetId: widget.id },
          update: { query: w.query as Prisma.InputJsonValue, status: 'VALID', validationError: null, lastValidatedAt: new Date() },
          create: { widgetId: widget.id, datasetId: d.datasetId!, sourceKind: fields.sourceKind, sourceObject, query: w.query as Prisma.InputJsonValue, status: 'VALID', lastValidatedAt: new Date() },
        });
      }
      await tx.dashboardFilter.deleteMany({ where: { dashboardId: d.id } });
      await tx.dashboardFilter.createMany({ data: body.filters.map((f, i) => ({ dashboardId: d.id, field: f.field, label: f.label, filterType: f.filterType, orderIndex: i })) });
    });
    await audit(req, 'dashboard.save_draft', 'dashboard', d.id, { widgets: body.widgets.length });
    res.json({ dashboard: await loadDashboardFull(d.id) });
  }),
);

adminBuilderRouter.post(
  '/dashboards/:id/publish',
  ah(async (req, res) => {
    const d = await prisma.dashboard.findUnique({ where: { id: req.params.id } });
    if (!d) throw notFound('Dashboard');
    const updated = await prisma.dashboard.update({ where: { id: d.id }, data: { status: 'PUBLISHED', publishedAt: new Date() } });
    await audit(req, 'dashboard.publish', 'dashboard', d.id);
    res.json({ dashboard: updated });
  }),
);

/** Runs a widget definition without saving it (builder preview). */
adminBuilderRouter.post(
  '/dashboards/:id/preview-widget',
  ah(async (req, res) => {
    const d = await loadDashboardFull(req.params.id);
    if (!d || !d.datasetId) throw notFound('Dashboard');
    const body = parse(z.object({ widget: widgetSchema, filters: z.unknown().optional() }), req.body);
    const fields = availableFields(d);
    const filters = parseFilters(body.filters, fields.filterFields);
    try {
      const data = await runWidget({ type: body.widget.type, binding: { sourceKind: fields.sourceKind, query: body.widget.query } }, d, contextFor(d, filters));
      res.json({ data });
    } catch (e) {
      if (e instanceof BindingError) throw new HttpError(400, e.message, e.refs);
      throw e;
    }
  }),
);

// ───────── Widget mapping / patch inspector ─────────

/** Captures the SQL the engine would run, without touching the database. */
async function captureSql(binding: BindingInput, ctx: ReturnType<typeof contextFor>) {
  const captured: { sql: string; params: unknown[] }[] = [];
  const fake = { query: async (sql: string, params: unknown[]) => (captured.push({ sql: sql.replace(/\s+/g, ' ').trim(), params }), { rows: [{}] }) } as unknown as typeof readerPool;
  try {
    if (binding.query.kind === 'kpi') await executeKpi(fake, binding, ctx);
    else if (binding.query.kind === 'series') await executeSeries(fake, binding, ctx);
  } catch (e) {
    if (!(e instanceof BindingError)) throw e;
    return { captured, error: e.message, refs: e.refs };
  }
  return { captured };
}

adminBuilderRouter.get(
  '/widget-patches',
  ah(async (_req, res) => {
    const widgets = await prisma.dashboardWidget.findMany({ include: { binding: true, dashboard: { select: { id: true, title: true, layout: true, dataset: { select: { name: true } } } } }, orderBy: { updatedAt: 'desc' }, take: 500 });
    const items = widgets.map((w) => {
      const broken = w.binding ? findBrokenReferences({ sourceKind: w.binding.sourceKind as BindingInput['sourceKind'], query: w.binding.query as unknown as WidgetQuerySpec }, dashboardColumns(w.dashboard)) : ['binding'];
      return { id: w.id, key: w.key, title: w.title, type: w.type, dashboardId: w.dashboard.id, dashboard: w.dashboard.title, dataset: w.dashboard.dataset?.name, status: broken.length ? 'BROKEN' : 'VALID', brokenRefs: broken };
    });
    res.json({ items, summary: { total: items.length, broken: items.filter((i) => i.status === 'BROKEN').length } });
  }),
);

adminBuilderRouter.get(
  '/widget-patches/:widgetId',
  ah(async (req, res) => {
    const w = await prisma.dashboardWidget.findUnique({ where: { id: req.params.widgetId }, include: { binding: true } });
    if (!w || !w.binding) throw notFound('Widget');
    const d = await loadDashboardFull(w.dashboardId);
    const binding: BindingInput = { sourceKind: w.binding.sourceKind as BindingInput['sourceKind'], query: w.binding.query as unknown as WidgetQuerySpec };
    const broken = findBrokenReferences(binding, dashboardColumns(d!));
    const sql = await captureSql(binding, contextFor(d!, {}));
    const history = await prisma.migrationProposal.findMany({ where: { proposalType: 'WIDGET_PATCH', targetObject: w.id }, orderBy: { createdAt: 'desc' }, take: 20 });
    if ((broken.length > 0) !== (w.binding.status === 'BROKEN'))
      await prisma.widgetDataBinding.update({ where: { id: w.binding.id }, data: { status: broken.length ? 'BROKEN' : 'VALID', validationError: broken.length ? `Unknown: ${broken.join(', ')}` : null, lastValidatedAt: new Date() } });
    res.json({ widget: w, dashboard: { id: d!.id, title: d!.title }, binding, brokenRefs: broken, sqlPreview: sql, fields: availableFields(d!), history });
  }),
);

adminBuilderRouter.post(
  '/widget-patches/:widgetId/validate',
  ah(async (req, res) => {
    const w = await prisma.dashboardWidget.findUnique({ where: { id: req.params.widgetId }, include: { binding: true } });
    if (!w || !w.binding) throw notFound('Widget');
    const d = await loadDashboardFull(w.dashboardId);
    const query = widgetSchema.shape.query.parse((req.body as { query?: unknown })?.query);
    const binding: BindingInput = { sourceKind: w.binding.sourceKind as BindingInput['sourceKind'], query };
    const broken = findBrokenReferences(binding, dashboardColumns(d!));
    const sql = await captureSql(binding, contextFor(d!, {}));
    let sample: unknown = null;
    let error: string | null = null;
    if (!broken.length) {
      try {
        // Executed with the restricted read-only reader role (statement timeout 15s)
        sample = await runWidget({ type: w.type, binding }, d!, contextFor(d!, {}));
      } catch (e) {
        error = (e as Error).message;
      }
    }
    res.json({ valid: !broken.length && !error, brokenRefs: broken, error, sqlPreview: sql, sample, environment: 'restricted read-only role (dataflow_reader)' });
  }),
);

adminBuilderRouter.post(
  '/widget-patches/:widgetId/apply',
  ah(async (req, res) => {
    const body = parse(z.object({ query: widgetSchema.shape.query, note: z.string().min(3).max(1000), confirm: z.literal(true) }), req.body);
    const w = await prisma.dashboardWidget.findUnique({ where: { id: req.params.widgetId }, include: { binding: true } });
    if (!w || !w.binding) throw notFound('Widget');
    const d = await loadDashboardFull(w.dashboardId);
    const binding: BindingInput = { sourceKind: w.binding.sourceKind as BindingInput['sourceKind'], query: body.query };
    const broken = findBrokenReferences(binding, dashboardColumns(d!));
    if (broken.length) throw new HttpError(400, 'Patch still has broken references', broken);
    await runWidget({ type: w.type, binding }, d!, contextFor(d!, {})); // must execute successfully
    const before = w.binding.query;
    await prisma.$transaction([
      prisma.widgetDataBinding.update({ where: { id: w.binding.id }, data: { query: body.query as Prisma.InputJsonValue, status: 'VALID', validationError: null, lastValidatedAt: new Date() } }),
      prisma.migrationProposal.create({
        data: {
          proposalType: 'WIDGET_PATCH',
          title: `Remap widget "${w.title}"`,
          targetObject: w.id,
          payload: { before, after: body.query } as Prisma.InputJsonValue,
          status: 'APPLIED',
          createdById: req.user!.id,
          reviewedById: req.user!.id,
          reviewedAt: new Date(),
          reviewNote: body.note,
        },
      }),
    ]);
    await audit(req, 'widget.patch', 'dashboard_widget', w.id, { before, after: body.query, note: body.note });
    res.json({ ok: true, note: 'Only widget metadata changed; no database SQL was rewritten or executed.' });
  }),
);
