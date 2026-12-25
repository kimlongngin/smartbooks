import { Router } from 'express';
import { z } from 'zod';
import { prisma, ah, readerPool, businessPool, parse, audit } from '../lib/core';
import { requireAuth, isAdmin } from '../middleware/auth';
import { resolveActiveCompany, isUuid } from '../middleware/company';
import { executeSeries } from '@dataflow/dashboard-engine';
import { loadDashboardFull, contextFor } from '../lib/dashboards';
import { navAttention } from '../lib/navAttention';

export const meRouter = Router();
meRouter.use(requireAuth);

meRouter.get(
  '/preferences',
  ah(async (req, res) => {
    const pref = await prisma.userPreference.findUnique({ where: { userId: req.user!.id } });
    res.json({ lastCompanyId: pref?.lastCompanyId ?? null });
  }),
);

meRouter.patch(
  '/preferences',
  ah(async (req, res) => {
    const body = parse(z.object({ lastCompanyId: z.string().uuid().nullable() }), req.body);
    if (body.lastCompanyId) {
      if (!isUuid(body.lastCompanyId)) throw new Error('Invalid company ID');
      // Verify active membership (or platform ADMIN) before persisting preference
      await resolveActiveCompany(req, { explicitCompanyId: body.lastCompanyId, required: true });
    }
    const pref = await prisma.userPreference.upsert({
      where: { userId: req.user!.id },
      update: { lastCompanyId: body.lastCompanyId },
      create: { userId: req.user!.id, lastCompanyId: body.lastCompanyId },
    });
    if (body.lastCompanyId) {
      await audit(req, 'company.switch', 'company', body.lastCompanyId, { companyId: body.lastCompanyId });
    }
    res.json({ lastCompanyId: pref.lastCompanyId });
  }),
);

/** KPIs for the user home screen — strictly scoped to the caller's active company workspace. */
meRouter.get(
  '/overview',
  ah(async (req, res) => {
    const uid = req.user!.id;
    const company = await resolveActiveCompany(req, { required: false });
    if (!company) {
      return res.json({
        company: null,
        kpis: {
          uploadedFiles: 0,
          bytesUploaded: 0,
          completedJobs: 0,
          failedJobs: 0,
          activeJobs: 0,
          avgRuntimeSeconds: null,
          publishedDashboards: 0,
          sharedWithMe: 0,
          readyDatasets: 0,
          rowsLoaded: 0,
          rowsRejected: 0,
          loadSuccessRate: null,
          lastSync: null,
        },
        recentUploads: [],
        recentDashboards: [],
        recentActivity: [],
      });
    }
    const cid = company.id;
    const [files, bytes, jobsDone, jobsFailed, jobsActive, dashboards, sharedWithMe, datasetsReady, lastJob, runtime, loaded, recentUploads, recentDashboards, recentActivity] = await Promise.all([
      prisma.uploadedFile.count({ where: { companyId: cid, status: { not: 'DELETED' } } }),
      prisma.uploadedFile.aggregate({ where: { companyId: cid, status: { not: 'DELETED' } }, _sum: { sizeBytes: true } }),
      prisma.etlJob.count({ where: { companyId: cid, status: 'SUCCEEDED' } }),
      prisma.etlJob.count({ where: { companyId: cid, status: 'FAILED' } }),
      prisma.etlJob.count({ where: { companyId: cid, status: { in: ['QUEUED', 'RUNNING'] } } }),
      prisma.dashboard.count({ where: { companyId: cid, status: 'PUBLISHED' } }),
      prisma.dashboardPermission.count({ where: { userId: uid, dashboard: { companyId: cid, status: 'PUBLISHED' } } }),
      prisma.dataset.count({ where: { companyId: cid, status: 'READY' } }),
      prisma.etlJob.findFirst({ where: { companyId: cid, status: 'SUCCEEDED' }, orderBy: { finishedAt: 'desc' }, select: { id: true, finishedAt: true, dataset: { select: { name: true } } } }),
      businessPool.query(
        `SELECT AVG(EXTRACT(EPOCH FROM (finished_at - started_at)))::float AS avg_s FROM app.etl_jobs WHERE company_id = $1::uuid AND status = 'SUCCEEDED' AND started_at IS NOT NULL`,
        [cid],
      ),
      prisma.etlJob.aggregate({ where: { companyId: cid, status: 'SUCCEEDED' }, _sum: { rowsLoaded: true, rowsRejected: true, rowsTotal: true } }),
      prisma.uploadedFile.findMany({
        where: { companyId: cid, status: { not: 'DELETED' } },
        orderBy: { createdAt: 'desc' },
        take: 4,
        select: {
          id: true,
          originalName: true,
          extension: true,
          sizeBytes: true,
          status: true,
          sheets: true,
          createdAt: true,
          owner: { select: { name: true } },
          datasets: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              id: true,
              status: true,
              rowCount: true,
              columnCount: true,
              dashboards: { select: { id: true }, take: 1 },
              etlJobs: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true, currentStage: true, progress: true } },
            },
          },
        },
      }),
      prisma.dashboard.findMany({
        where: { companyId: cid, OR: [{ status: 'PUBLISHED' }, { ownerId: uid }] },
        orderBy: [{ lastViewedAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
        take: 3,
        include: { dataset: { select: { name: true, file: { select: { originalName: true } } } }, widgets: { select: { type: true, key: true } } },
      }),
      prisma.auditLog.findMany({
        where: { companyId: cid },
        orderBy: { createdAt: 'desc' },
        take: 6,
        include: { actor: { select: { name: true } } },
      }),
    ]);

    const previews: Record<string, unknown> = {};
    for (const d of recentDashboards) {
      const full = await loadDashboardFull(d.id);
      const w = full?.widgets.find((x) => ['AREA', 'LINE', 'BAR', 'HBAR', 'DONUT'].includes(x.type) && x.binding);
      if (!full?.datasetId || !w?.binding) continue;
      try {
        previews[d.id] = {
          title: w.title,
          type: w.type,
          ...(await executeSeries(readerPool, { sourceKind: w.binding.sourceKind as 'sales_3nf' | 'generic', query: w.binding.query as never }, contextFor(full, {}))),
        };
      } catch {
        /* preview is optional */
      }
    }
    const s = loaded._sum;
    res.json({
      company: {
        id: company.id,
        name: company.name,
        displayName: company.displayName,
        baseCurrency: company.baseCurrency,
        timezone: company.timezone,
        role: company.role,
      },
      kpis: {
        uploadedFiles: files,
        bytesUploaded: Number(bytes._sum.sizeBytes ?? 0),
        completedJobs: jobsDone,
        failedJobs: jobsFailed,
        activeJobs: jobsActive,
        avgRuntimeSeconds: runtime.rows[0]?.avg_s ?? null,
        publishedDashboards: dashboards,
        sharedWithMe,
        readyDatasets: datasetsReady,
        rowsLoaded: s.rowsLoaded ?? 0,
        rowsRejected: s.rowsRejected ?? 0,
        loadSuccessRate: s.rowsTotal ? (s.rowsLoaded ?? 0) / s.rowsTotal : null,
        lastSync: lastJob ? { at: lastJob.finishedAt, jobId: lastJob.id, dataset: lastJob.dataset.name } : null,
      },
      recentUploads,
      recentDashboards: recentDashboards.map((d) => ({
        id: d.id,
        title: d.title,
        status: d.status,
        lastViewedAt: d.lastViewedAt,
        updatedAt: d.updatedAt,
        source: d.dataset?.file.originalName ?? d.dataset?.name,
        kpiCount: d.widgets.filter((w) => w.type === 'KPI').length,
        chartCount: d.widgets.filter((w) => !['KPI', 'TABLE'].includes(w.type)).length,
        preview: previews[d.id] ?? null,
      })),
      recentActivity,
    });
  }),
);

/** Lightweight numeric badges for the left navigation menu, scoped to the active company. */
meRouter.get(
  '/nav-counts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: false });
    if (!company) return res.json({ counts: {}, alerts: {} });
    const cid = company.id;

    const [
      activeOrders,
      archivedOrders,
      attention,
      openInbox,
      openLeads,
      openOpps,
      customers,
      openTasks,
      salesInvoices,
      dashboards,
      datasets,
      docTemplates,
    ] = await Promise.all([
      prisma.salesOrder.count({ where: { companyId: cid, archivedAt: null } }).catch(() => 0),
      prisma.salesOrder.count({ where: { companyId: cid, archivedAt: { not: null } } }).catch(() => 0),
      navAttention(cid, req.user?.id, isAdmin(req)).catch(() => null),
      prisma.salesConversation.count({ where: { companyId: cid, status: { in: ['NEW', 'REPLIED', 'WAITING'] } } }).catch(() => 0),
      prisma.crmLead.count({ where: { companyId: cid, status: { in: ['NEW', 'CONTACTED', 'QUALIFIED'] } } }).catch(() => 0),
      prisma.crmOpportunity.count({ where: { companyId: cid, stage: { kind: 'OPEN' } } }).catch(() => 0),
      prisma.customer.count({ where: { companyId: cid } }).catch(() => 0),
      prisma.crmTask.count({ where: { companyId: cid, status: 'OPEN' } }).catch(() => 0),
      prisma.generatedDocument.count({ where: { companyId: cid, docType: 'SALES_INVOICE' } }).catch(() => 0),
      prisma.dashboard.count({ where: { companyId: cid, status: 'PUBLISHED' } }).catch(() => 0),
      prisma.dataset.count({ where: { companyId: cid, status: 'READY' } }).catch(() => 0),
      prisma.documentTemplate.count({ where: { companyId: cid } }).catch(() => 0),
    ]);

    // Red = work waiting for this person (by role); the plain grey numbers are just totals.
    const work = attention?.counts ?? {};
    res.json({
      counts: {
        '/app/sales-inbox': openInbox,
        '/app/crm/leads': openLeads,
        '/app/crm/pipeline': openOpps,
        '/app/crm/customers': customers,
        '/app/crm/tasks': openTasks,
        '/app/sales-invoices': salesInvoices,
        ...work,
        '/app/dashboards': dashboards,
        '/app/datasets': datasets,
        '/app/documents': docTemplates,
      },
      alerts: {
        '/app/sales-inbox': openInbox > 0,
        ...Object.fromEntries(Object.keys(work).map((k) => [k, true])),
      },
      // Per page: what the red number is made of, so menu totals count the same work once.
      parts: { ...(attention?.parts ?? {}), ...(openInbox > 0 ? { '/app/sales-inbox': { inbox: openInbox } } : {}) },
      meta: { activeOrders, archivedOrders },
      orders: attention?.orders ?? null,
    });
  }),
);
