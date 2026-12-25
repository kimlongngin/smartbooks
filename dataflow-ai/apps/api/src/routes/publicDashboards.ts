import { Router } from 'express';
import { z } from 'zod';
import { executeRecords, filterOptions } from '@dataflow/dashboard-engine';
import { prisma, readerPool, ah, parse, HttpError } from '../lib/core';
import { assertPublicModuleActive } from '../lib/entitlements';
import { loadDashboardFull, runAllWidgets, parseFilters, contextFor } from '../lib/dashboards';

export const publicDashboardsRouter = Router();

const filterFields = (d: { filters: { field: string; filterType: string }[] }) =>
  d.filters.filter((f) => f.filterType === 'MULTI_SELECT').map((f) => f.field);

async function resolveValidLink(token: string) {
  const link = await prisma.dashboardPublicLink.findUnique({ where: { token } });
  if (!link) throw new HttpError(404, 'Share link not found');
  if (!link.isActive) throw new HttpError(410, 'This share link has been revoked by the owner');
  if (link.expiresAt && link.expiresAt.getTime() <= Date.now()) {
    throw new HttpError(410, 'This share link has expired');
  }
  const d = await loadDashboardFull(link.dashboardId);
  if (!d) throw new HttpError(404, 'Dashboard not found');
  if (d.companyId) await assertPublicModuleActive(d.companyId, 'bi_analytics', 'This shared dashboard');
  return { link, dashboard: d };
}

/** Public dashboard metadata + share expiry info (no auth required). */
publicDashboardsRouter.get(
  '/:token',
  ah(async (req, res) => {
    const { link, dashboard: d } = await resolveValidLink(req.params.token);
    await prisma.dashboardPublicLink.update({
      where: { id: link.id },
      data: { viewCount: { increment: 1 }, lastViewedAt: new Date() },
    });
    const latestJob = d.datasetId
      ? await prisma.etlJob.findFirst({
          where: { datasetId: d.datasetId, status: 'SUCCEEDED' },
          orderBy: { finishedAt: 'desc' },
          select: { id: true, finishedAt: true, rowsLoaded: true, rowsRejected: true },
        })
      : null;

    res.json({
      dashboard: d,
      latestJob,
      canEdit: false,
      share: {
        label: link.label,
        expiresAt: link.expiresAt,
        allowFilters: link.allowFilters,
        viewCount: link.viewCount + 1,
        createdAt: link.createdAt,
      },
    });
  }),
);

/** Public widget query execution (respects allowFilters). */
publicDashboardsRouter.post(
  '/:token/query',
  ah(async (req, res) => {
    const { link, dashboard: d } = await resolveValidLink(req.params.token);
    if (!d.datasetId) throw new HttpError(409, 'Dashboard has no dataset');
    const body = parse(z.object({ filters: z.unknown().optional(), widgetKeys: z.array(z.string().max(80)).max(100).optional() }), req.body ?? {});
    const filters = link.allowFilters ? parseFilters(body.filters, filterFields(d)) : {};
    const t0 = Date.now();
    const widgets = await runAllWidgets(d, filters, body.widgetKeys);
    res.json({ widgets, filters, generatedAt: new Date().toISOString(), latencyMs: Date.now() - t0 });
  }),
);

/** Public filter options for interactive shared dashboards. */
publicDashboardsRouter.get(
  '/:token/filter-options',
  ah(async (req, res) => {
    const { link, dashboard: d } = await resolveValidLink(req.params.token);
    if (!d.datasetId) throw new HttpError(409, 'Dashboard has no dataset');
    if (!link.allowFilters) return res.json({ options: {}, dateBounds: null });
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

/** Public paginated records for TABLE widgets on a shared dashboard. */
publicDashboardsRouter.post(
  '/:token/records',
  ah(async (req, res) => {
    const { link, dashboard: d } = await resolveValidLink(req.params.token);
    if (!d.datasetId) throw new HttpError(409, 'Dashboard has no dataset');
    const body = parse(recordsSchema, req.body ?? {});
    const filters = link.allowFilters ? parseFilters(body.filters, filterFields(d)) : {};
    const page = await executeRecords(readerPool, d.dataset!.storageKind as 'sales_3nf' | 'generic', contextFor(d, filters), body);
    res.json(page);
  }),
);
