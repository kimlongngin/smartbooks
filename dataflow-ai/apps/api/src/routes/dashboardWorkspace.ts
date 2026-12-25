import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@dataflow/database';
import { ah, audit, HttpError, paging, prisma } from '../lib/core';
import { isAdmin, requireAuth } from '../middleware/auth';
import { requireCompany } from '../middleware/company';
import { assertCountLimit } from '../lib/subscriptions';
import { computeCommerceAnalytics } from '../lib/commerceEngine';
import { buildSmeTaxSnapshot } from '../lib/gdtTaxEngine';

export const dashboardWorkspaceRouter = Router();
dashboardWorkspaceRouter.use(requireAuth, requireCompany('VIEWER'));

/** Live Operational BI Analytics for Sales & Commerce, Short Courses & Tuition, and Cambodia GDT Tax */
dashboardWorkspaceRouter.get(
  '/live-operations',
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const [commerce, orders, courseDocs, smeTax] = await Promise.all([
      computeCommerceAnalytics(companyId),
      prisma.salesOrder.findMany({
        where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] } },
        orderBy: { orderDate: 'asc' },
        select: { id: true, orderNumber: true, orderDate: true, grandTotal: true, paidAmount: true, taxAmount: true, channel: true, status: true, paymentStatus: true, customerName: true },
        take: 1000,
      }),
      prisma.generatedDocument.findMany({
        where: { companyId, docType: { in: ['SCHOOL_REGISTRATION', 'TUITION_RECEIPT'] }, status: { not: 'VOIDED' } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, documentNumber: true, docType: true, title: true, totalAmount: true, paidAmount: true, paymentStatus: true, counterpartyName: true, snapshotData: true, createdAt: true },
        take: 1000,
      }),
      buildSmeTaxSnapshot(companyId),
    ]);

    // 1. Commerce daily trend + VAT
    const commerceTrendMap = new Map<string, { date: string; revenue: number; collected: number; orders: number }>();
    let commerceOutputVat = 0;
    for (const o of orders) {
      const day = o.orderDate.toISOString().slice(0, 10);
      const cur = commerceTrendMap.get(day) ?? { date: day, revenue: 0, collected: 0, orders: 0 };
      cur.revenue = Number((cur.revenue + o.grandTotal).toFixed(2));
      cur.collected = Number((cur.collected + o.paidAmount).toFixed(2));
      cur.orders += 1;
      commerceTrendMap.set(day, cur);
      commerceOutputVat += o.taxAmount;
    }

    // 2. Short Courses & Tuition analytics
    const regs = courseDocs.filter((d) => d.docType === 'SCHOOL_REGISTRATION');
    const standaloneReceipts = courseDocs.filter((d) => d.docType === 'TUITION_RECEIPT' && !d.title.startsWith('Payment Receipt for'));
    const totalBilledUsd = Number((regs.reduce((s, d) => s + d.totalAmount, 0) + standaloneReceipts.reduce((s, d) => s + d.totalAmount, 0)).toFixed(2));
    const totalCollectedUsd = Number((regs.reduce((s, d) => s + d.paidAmount, 0) + standaloneReceipts.reduce((s, d) => s + d.paidAmount, 0)).toFixed(2));
    const outstandingUsd = Number(Math.max(0, totalBilledUsd - totalCollectedUsd).toFixed(2));
    const collectionRatePct = totalBilledUsd > 0 ? Math.round((totalCollectedUsd / totalBilledUsd) * 100) : 0;

    const byCourseMap = new Map<string, { course: string; enrollments: number; billed: number; collected: number }>();
    const courseTrendMap = new Map<string, { date: string; enrollments: number; collected: number }>();
    const payStatusMap = new Map<string, { status: string; count: number; amount: number }>();

    for (const d of [...regs, ...standaloneReceipts]) {
      const stu = (d.snapshotData && typeof d.snapshotData === 'object' ? (d.snapshotData as Record<string, unknown>).student : null) as Record<string, unknown> | null;
      const courseName = String(stu?.course || stu?.grade || 'General Short Course');
      const cCur = byCourseMap.get(courseName) ?? { course: courseName, enrollments: 0, billed: 0, collected: 0 };
      if (d.docType === 'SCHOOL_REGISTRATION') cCur.enrollments += 1;
      cCur.billed = Number((cCur.billed + d.totalAmount).toFixed(2));
      cCur.collected = Number((cCur.collected + d.paidAmount).toFixed(2));
      byCourseMap.set(courseName, cCur);

      const day = d.createdAt.toISOString().slice(0, 10);
      const tCur = courseTrendMap.get(day) ?? { date: day, enrollments: 0, collected: 0 };
      if (d.docType === 'SCHOOL_REGISTRATION') tCur.enrollments += 1;
      tCur.collected = Number((tCur.collected + d.paidAmount).toFixed(2));
      courseTrendMap.set(day, tCur);

      const pCur = payStatusMap.get(d.paymentStatus) ?? { status: d.paymentStatus, count: 0, amount: 0 };
      pCur.count += 1;
      pCur.amount = Number((pCur.amount + d.totalAmount).toFixed(2));
      payStatusMap.set(d.paymentStatus, pCur);
    }

    const combinedRevenueUsd = Number((commerce.kpis.orderedRevenue + totalBilledUsd).toFixed(2));
    const combinedCollectedUsd = Number((commerce.kpis.collectedCash + totalCollectedUsd).toFixed(2));

    res.json({
      commerce: {
        ...commerce,
        outputVatUsd: Number(commerceOutputVat.toFixed(2)),
        trend: [...commerceTrendMap.values()].slice(-14),
        recentOrders: orders.slice(-8).reverse(),
      },
      shortCourses: {
        kpis: {
          totalEnrollments: regs.length,
          totalReceipts: courseDocs.filter((d) => d.docType === 'TUITION_RECEIPT').length,
          totalBilledUsd,
          totalCollectedUsd,
          outstandingUsd,
          collectionRatePct,
          avgFeeUsd: regs.length > 0 ? Number((totalBilledUsd / regs.length).toFixed(2)) : 0,
        },
        byCourse: [...byCourseMap.values()].sort((a, b) => b.billed - a.billed),
        byPaymentStatus: [...payStatusMap.values()],
        trend: [...courseTrendMap.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-14),
        recentEnrollments: courseDocs.slice(0, 8).map((d) => {
          const stu = (d.snapshotData && typeof d.snapshotData === 'object' ? (d.snapshotData as Record<string, unknown>).student : null) as Record<string, unknown> | null;
          return {
            id: d.id,
            documentNumber: d.documentNumber,
            docType: d.docType,
            studentName: String(stu?.name || d.counterpartyName || 'Trainee'),
            course: String(stu?.course || stu?.grade || 'Short Course'),
            totalAmount: d.totalAmount,
            paidAmount: d.paidAmount,
            paymentStatus: d.paymentStatus,
            createdAt: d.createdAt,
          };
        }),
      },
      taxExecutive: {
        combinedRevenueUsd,
        combinedCollectedUsd,
        commerceSharePct: combinedRevenueUsd > 0 ? Math.round((commerce.kpis.orderedRevenue / combinedRevenueUsd) * 100) : 0,
        shortCoursesSharePct: combinedRevenueUsd > 0 ? Math.round((totalBilledUsd / combinedRevenueUsd) * 100) : 0,
        smeTax,
      },
    });
  }),
);

async function assertDashboardAccess(
  req: Parameters<typeof isAdmin>[0],
  dashboardId: string,
  requiredLevel: 'VIEW' | 'EDIT' | 'PUBLISH' | 'SHARE' | 'MANAGE' | 'DELETE',
) {
  const companyId = req.company!.id;
  const dash = await prisma.dashboard.findFirst({
    where: isAdmin(req) ? { id: dashboardId } : { id: dashboardId, companyId },
    include: { permissions: true },
  });
  if (!dash) throw new HttpError(404, 'Dashboard not found');
  if (isAdmin(req) || dash.ownerId === req.user!.id || req.company!.role === 'OWNER' || req.company!.role === 'ADMIN') {
    return dash;
  }
  const grant = dash.permissions.find((p) => p.userId === req.user!.id);
  const rank: Record<string, number> = { VIEW: 1, EDIT: 2, PUBLISH: 3, SHARE: 3, MANAGE: 4, DELETE: 4 };
  const userRank = grant ? (rank[grant.permission] ?? 1) : dash.visibility === 'WORKSPACE' && dash.status === 'PUBLISHED' ? 1 : 0;
  if (userRank < rank[requiredLevel]) {
    throw new HttpError(403, `Requires ${requiredLevel} permission on this dashboard`);
  }
  return dash;
}

/** Main BI Workspace Dashboards Query (Search, Smart Collections, Filters, Sort, Pagination, Refresh Status) */
dashboardWorkspaceRouter.get(
  '/dashboards',
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const userId = req.user!.id;
    const allScope = req.query.scope === 'all' && isAdmin(req);
    const { skip, take, page, pageSize } = paging(req.query);

    const collection = String(req.query.collection ?? 'all');
    const q = String(req.query.q ?? '').trim();
    const folderId = String(req.query.folderId ?? '').trim();
    const category = String(req.query.category ?? '').trim();
    const datasetId = String(req.query.datasetId ?? '').trim();
    const ownerId = String(req.query.ownerId ?? '').trim();
    const status = String(req.query.status ?? '').trim();
    const tag = String(req.query.tag ?? '').trim();
    const sortBy = String(req.query.sortBy ?? 'updated_desc');

    const baseScope: Prisma.DashboardWhereInput = allScope
      ? {}
      : {
          companyId,
          OR: [
            { ownerId: userId },
            { visibility: 'WORKSPACE' },
            { permissions: { some: { userId } } },
          ],
        };

    const where: Prisma.DashboardWhereInput = {
      ...baseScope,
      deletedAt: collection === 'trash' ? { not: null } : null,
    };

    if (collection === 'mine') where.ownerId = userId;
    else if (collection === 'favorites') where.favorites = { some: { userId } };
    else if (collection === 'published') where.status = 'PUBLISHED';
    else if (collection === 'drafts') where.status = 'DRAFT';
    else if (collection === 'archived') where.status = 'ARCHIVED';
    else if (collection === 'smart_forms') where.sourceType = 'SMART_FORM';
    else if (collection === 'excel_csv') where.sourceType = 'EXCEL_CSV';
    else if (collection === 'recent_viewed') where.lastViewedAt = { not: null };

    if (folderId === 'unfiled') where.folderId = null;
    else if (folderId) where.folderId = folderId;
    if (category) where.category = category;
    if (datasetId) where.datasetId = datasetId;
    if (ownerId) where.ownerId = ownerId;
    if (status && ['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(status)) where.status = status as any;
    if (tag) where.tags = { some: { tag: { name: tag } } };
    if (q) {
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : []),
        {
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
            { category: { contains: q, mode: 'insensitive' } },
            { dataset: { name: { contains: q, mode: 'insensitive' } } },
            { tags: { some: { tag: { name: { contains: q, mode: 'insensitive' } } } } },
          ],
        },
      ];
    }

    const orderBy: Prisma.DashboardOrderByWithRelationInput[] =
      sortBy === 'name_asc'
        ? [{ title: 'asc' }]
        : sortBy === 'name_desc'
          ? [{ title: 'desc' }]
          : sortBy === 'created_desc'
            ? [{ createdAt: 'desc' }]
            : sortBy === 'viewed_desc' || collection === 'recent_viewed'
              ? [{ lastViewedAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }]
              : sortBy === 'most_viewed'
                ? [{ viewCount: 'desc' }, { updatedAt: 'desc' }]
                : sortBy === 'custom'
                  ? [{ sortOrder: 'asc' }, { updatedAt: 'desc' }]
                  : [{ updatedAt: 'desc' }];

    const [items, total, folders, tags, pref, datasets, owners, favCount, draftCount, pubCount, archCount, trashCount] = await Promise.all([
      prisma.dashboard.findMany({
        where,
        orderBy,
        skip,
        take,
        include: {
          owner: { select: { id: true, name: true, email: true } },
          folder: { select: { id: true, name: true, color: true } },
          dataset: {
            select: {
              id: true,
              name: true,
              status: true,
              classification: true,
              etlJobs: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true, finishedAt: true, errorMessage: true } },
            },
          },
          tags: { include: { tag: { select: { id: true, name: true, color: true } } } },
          favorites: { where: { userId }, select: { userId: true } },
          _count: { select: { widgets: true, permissions: true, versions: true } },
          widgets: { select: { type: true } },
        },
      }),
      prisma.dashboard.count({ where }),
      prisma.dashboardFolder.findMany({
        where: { companyId, isArchived: false },
        include: { _count: { select: { dashboards: { where: { deletedAt: null } } } } },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      prisma.dashboardTag.findMany({ where: { companyId }, orderBy: { name: 'asc' } }),
      prisma.dashboardViewPreference.findUnique({ where: { userId_companyId: { userId, companyId } } }),
      prisma.dataset.findMany({ where: allScope ? {} : { companyId }, select: { id: true, name: true }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.user.findMany({
        where: { dashboards: { some: allScope ? { deletedAt: null } : { companyId, deletedAt: null } } },
        select: { id: true, name: true },
        take: 50,
      }),
      prisma.dashboard.count({ where: { ...baseScope, deletedAt: null, favorites: { some: { userId } } } }),
      prisma.dashboard.count({ where: { ...baseScope, deletedAt: null, status: 'DRAFT' } }),
      prisma.dashboard.count({ where: { ...baseScope, deletedAt: null, status: 'PUBLISHED' } }),
      prisma.dashboard.count({ where: { ...baseScope, deletedAt: null, status: 'ARCHIVED' } }),
      prisma.dashboard.count({ where: { ...baseScope, deletedAt: { not: null } } }),
    ]);

    const enriched = items.map((d) => {
      const lastJob = d.dataset?.etlJobs?.[0] ?? null;
      const refreshStatus = !d.dataset
        ? d.sourceType === 'SMART_FORM'
          ? 'SMART_FORM_LIVE'
          : 'MISSING_SOURCE'
        : d.dataset.status === 'FAILED' || lastJob?.status === 'FAILED'
          ? 'FAILED'
          : lastJob?.status === 'RUNNING' || lastJob?.status === 'QUEUED'
            ? 'REFRESHING'
            : lastJob?.status === 'SUCCEEDED' || d.dataset.status === 'READY'
              ? 'UP_TO_DATE'
              : 'UNKNOWN';

      return {
        id: d.id,
        title: d.title,
        description: d.description,
        status: d.status,
        category: d.category,
        visibility: d.visibility,
        sourceType: d.sourceType,
        sortOrder: d.sortOrder,
        viewCount: d.viewCount,
        isAutoGenerated: d.isAutoGenerated,
        publishedAt: d.publishedAt,
        lastViewedAt: d.lastViewedAt,
        deletedAt: d.deletedAt,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        owner: d.owner,
        folder: d.folder,
        dataset: d.dataset ? { id: d.dataset.id, name: d.dataset.name, status: d.dataset.status } : null,
        refreshStatus,
        lastRefreshedAt: lastJob?.finishedAt ?? null,
        refreshError: lastJob?.errorMessage ?? null,
        tags: d.tags.map((t) => t.tag),
        isFavorite: d.favorites.length > 0,
        _count: d._count,
        widgets: d.widgets,
      };
    });

    res.json({
      items: enriched,
      total,
      page,
      pageSize,
      folders,
      tags,
      datasets,
      owners,
      viewPreference: pref ?? { displayMode: 'GRID', sortBy: 'updated_desc', groupBy: 'none', defaultCollection: 'all' },
      collectionCounts: { favorites: favCount, drafts: draftCount, published: pubCount, archived: archCount, trash: trashCount },
    });
  }),
);

/** Persist per-user BI View Preferences */
dashboardWorkspaceRouter.put(
  '/preferences',
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const userId = req.user!.id;
    const body = z
      .object({
        displayMode: z.enum(['GRID', 'LIST', 'TABLE']).optional(),
        sortBy: z.string().max(40).optional(),
        groupBy: z.string().max(40).optional(),
        defaultCollection: z.string().max(40).optional(),
      })
      .parse(req.body);

    const pref = await prisma.dashboardViewPreference.upsert({
      where: { userId_companyId: { userId, companyId } },
      create: {
        userId,
        companyId,
        displayMode: body.displayMode ?? 'GRID',
        sortBy: body.sortBy ?? 'updated_desc',
        groupBy: body.groupBy ?? 'none',
        defaultCollection: body.defaultCollection ?? 'all',
      },
      update: body,
    });
    res.json({ viewPreference: pref });
  }),
);

// ───────────────────────────── Folders ─────────────────────────────

dashboardWorkspaceRouter.post(
  '/folders',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const body = z
      .object({
        name: z.string().trim().min(1).max(80),
        color: z.string().max(20).default('#4F46E5'),
        parentId: z.string().uuid().optional().nullable(),
      })
      .parse(req.body);
    const folder = await prisma.dashboardFolder.create({
      data: { companyId, createdById: req.user!.id, name: body.name, color: body.color, parentId: body.parentId ?? null },
    });
    await audit(req, 'dashboard.folder_created', 'dashboard_folder', folder.id, { companyId, name: folder.name });
    res.status(201).json({ folder });
  }),
);

dashboardWorkspaceRouter.patch(
  '/folders/:id',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const existing = await prisma.dashboardFolder.findFirst({ where: { id: req.params.id, companyId } });
    if (!existing) throw new HttpError(404, 'Folder not found');
    const body = z
      .object({
        name: z.string().trim().min(1).max(80).optional(),
        color: z.string().max(20).optional(),
        isArchived: z.boolean().optional(),
        sortOrder: z.number().int().optional(),
      })
      .parse(req.body);
    const folder = await prisma.dashboardFolder.update({ where: { id: existing.id }, data: body });
    res.json({ folder });
  }),
);

dashboardWorkspaceRouter.delete(
  '/folders/:id',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const existing = await prisma.dashboardFolder.findFirst({
      where: { id: req.params.id, companyId },
      include: { _count: { select: { dashboards: { where: { deletedAt: null } } } } },
    });
    if (!existing) throw new HttpError(404, 'Folder not found');
    if (existing._count.dashboards > 0) {
      throw new HttpError(409, `Folder "${existing.name}" is not empty (${existing._count.dashboards} dashboard(s)). Move dashboards first.`);
    }
    await prisma.dashboardFolder.delete({ where: { id: existing.id } });
    res.status(204).end();
  }),
);

// ───────────────────────────── Dashboard Actions, Favorites, Versions & Bulk ─────────────────────────────

dashboardWorkspaceRouter.post(
  '/dashboards/:id/favorite',
  ah(async (req, res) => {
    const dash = await assertDashboardAccess(req, req.params.id, 'VIEW');
    const key = { userId: req.user!.id, dashboardId: dash.id };
    const existing = await prisma.dashboardFavorite.findUnique({ where: { userId_dashboardId: key } });
    if (existing) {
      await prisma.dashboardFavorite.delete({ where: { userId_dashboardId: key } });
      return res.json({ isFavorite: false });
    }
    await prisma.dashboardFavorite.create({ data: key });
    res.json({ isFavorite: true });
  }),
);

dashboardWorkspaceRouter.patch(
  '/dashboards/:id/meta',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const dash = await assertDashboardAccess(req, req.params.id, 'EDIT');
    const companyId = dash.companyId ?? req.company!.id;
    const body = z
      .object({
        title: z.string().trim().min(2).max(150).optional(),
        description: z.string().trim().max(500).optional().nullable(),
        category: z.string().trim().min(1).max(60).optional(),
        folderId: z.string().uuid().optional().nullable(),
        visibility: z.enum(['PRIVATE', 'WORKSPACE', 'TEAM', 'SPECIFIC']).optional(),
        sortOrder: z.number().int().optional(),
        tags: z.array(z.string().trim().min(1).max(40)).max(15).optional(),
      })
      .parse(req.body);

    const updated = await prisma.$transaction(async (tx) => {
      if (body.tags) {
        await tx.dashboardTagRelation.deleteMany({ where: { dashboardId: dash.id } });
        for (const tagName of [...new Set(body.tags)]) {
          const t = await tx.dashboardTag.upsert({
            where: { companyId_name: { companyId, name: tagName } },
            create: { companyId, name: tagName },
            update: {},
          });
          await tx.dashboardTagRelation.create({ data: { dashboardId: dash.id, tagId: t.id } });
        }
      }
      return tx.dashboard.update({
        where: { id: dash.id },
        data: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.category !== undefined ? { category: body.category } : {}),
          ...(body.folderId !== undefined ? { folderId: body.folderId } : {}),
          ...(body.visibility !== undefined ? { visibility: body.visibility } : {}),
          ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        },
      });
    });

    await audit(req, 'dashboard.meta_updated', 'dashboard', dash.id, { companyId, fields: Object.keys(body) });
    res.json({ dashboard: updated });
  }),
);

dashboardWorkspaceRouter.post(
  '/dashboards/:id/duplicate',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    await assertCountLimit(companyId, 'dashboards');
    const src = await prisma.dashboard.findFirst({
      where: isAdmin(req) ? { id: req.params.id } : { id: req.params.id, companyId },
      include: { widgets: { include: { binding: true } }, filters: true },
    });
    if (!src) throw new HttpError(404, 'Dashboard not found');

    const copy = await prisma.$transaction(async (tx) => {
      const d = await tx.dashboard.create({
        data: {
          ownerId: req.user!.id,
          companyId: src.companyId ?? companyId,
          datasetId: src.datasetId,
          templateId: src.templateId,
          templateVersionId: src.templateVersionId,
          folderId: src.folderId,
          category: src.category,
          visibility: src.visibility,
          sourceType: src.sourceType,
          title: `${src.title} (Copy)`,
          description: src.description,
          status: 'DRAFT',
          layout: src.layout as Prisma.InputJsonValue,
        },
      });
      for (const w of src.widgets) {
        const nw = await tx.dashboardWidget.create({
          data: {
            dashboardId: d.id,
            key: w.key,
            type: w.type,
            title: w.title,
            config: w.config as Prisma.InputJsonValue,
            layout: w.layout as Prisma.InputJsonValue,
            orderIndex: w.orderIndex,
          },
        });
        if (w.binding) {
          await tx.widgetDataBinding.create({
            data: {
              widgetId: nw.id,
              datasetId: w.binding.datasetId,
              sourceKind: w.binding.sourceKind,
              sourceObject: w.binding.sourceObject,
              query: w.binding.query as Prisma.InputJsonValue,
              fieldMap: w.binding.fieldMap as Prisma.InputJsonValue,
              status: w.binding.status,
            },
          });
        }
      }
      if (src.filters.length) {
        await tx.dashboardFilter.createMany({
          data: src.filters.map((f) => ({
            dashboardId: d.id,
            field: f.field,
            label: f.label,
            filterType: f.filterType,
            config: f.config as Prisma.InputJsonValue,
            orderIndex: f.orderIndex,
          })),
        });
      }
      return d;
    });

    await audit(req, 'dashboard.duplicated', 'dashboard', copy.id, { companyId, sourceId: src.id });
    res.status(201).json({ dashboard: copy });
  }),
);

dashboardWorkspaceRouter.post(
  '/dashboards/:id/lifecycle',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const { action, changelog } = z
      .object({
        action: z.enum(['PUBLISH', 'UNPUBLISH', 'ARCHIVE', 'SOFT_DELETE', 'RESTORE']),
        changelog: z.string().max(300).optional(),
      })
      .parse(req.body);

    const reqPerm = action === 'PUBLISH' ? 'PUBLISH' : action === 'SOFT_DELETE' ? 'DELETE' : 'EDIT';
    const dash = await assertDashboardAccess(req, req.params.id, reqPerm);

    if (action === 'PUBLISH') {
      const full = await prisma.dashboard.findUnique({ where: { id: dash.id }, include: { widgets: true, filters: true, versions: { orderBy: { version: 'desc' }, take: 1 } } });
      const nextVer = (full?.versions[0]?.version ?? 0) + 1;
      await prisma.dashboardVersion.create({
        data: {
          dashboardId: dash.id,
          version: nextVer,
          title: dash.title,
          description: dash.description,
          status: 'PUBLISHED',
          layout: dash.layout as Prisma.InputJsonValue,
          widgetsSnapshot: (full?.widgets ?? []) as unknown as Prisma.InputJsonValue,
          filtersSnapshot: (full?.filters ?? []) as unknown as Prisma.InputJsonValue,
          changelog: changelog ?? `Published v${nextVer}`,
          createdById: req.user!.id,
        },
      });
    }

    const data: Prisma.DashboardUpdateInput =
      action === 'PUBLISH'
        ? { status: 'PUBLISHED', publishedAt: new Date(), deletedAt: null }
        : action === 'UNPUBLISH'
          ? { status: 'DRAFT' }
          : action === 'ARCHIVE'
            ? { status: 'ARCHIVED' }
            : action === 'SOFT_DELETE'
              ? { deletedAt: new Date() }
              : { deletedAt: null, status: 'DRAFT' };

    const updated = await prisma.dashboard.update({ where: { id: dash.id }, data });
    await audit(req, `dashboard.${action.toLowerCase()}`, 'dashboard', dash.id, { companyId: dash.companyId });
    res.json({ dashboard: updated });
  }),
);

dashboardWorkspaceRouter.get(
  '/dashboards/:id/versions',
  ah(async (req, res) => {
    const dash = await assertDashboardAccess(req, req.params.id, 'VIEW');
    const items = await prisma.dashboardVersion.findMany({ where: { dashboardId: dash.id }, orderBy: { version: 'desc' }, take: 30 });
    res.json({ items });
  }),
);

dashboardWorkspaceRouter.post(
  '/dashboards/:id/versions',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const dash = await assertDashboardAccess(req, req.params.id, 'EDIT');
    const { changelog } = z.object({ changelog: z.string().max(300).optional() }).parse(req.body ?? {});
    const full = await prisma.dashboard.findUnique({ where: { id: dash.id }, include: { widgets: true, filters: true, versions: { orderBy: { version: 'desc' }, take: 1 } } });
    const nextVer = (full?.versions[0]?.version ?? 0) + 1;
    const version = await prisma.dashboardVersion.create({
      data: {
        dashboardId: dash.id,
        version: nextVer,
        title: dash.title,
        description: dash.description,
        status: dash.status,
        layout: dash.layout as Prisma.InputJsonValue,
        widgetsSnapshot: (full?.widgets ?? []) as unknown as Prisma.InputJsonValue,
        filtersSnapshot: (full?.filters ?? []) as unknown as Prisma.InputJsonValue,
        changelog: changelog ?? `Snapshot v${nextVer}`,
        createdById: req.user!.id,
      },
    });
    res.status(201).json({ version });
  }),
);

dashboardWorkspaceRouter.post(
  '/dashboards/:id/versions/:versionId/restore',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const dash = await assertDashboardAccess(req, req.params.id, 'EDIT');
    const ver = await prisma.dashboardVersion.findFirst({ where: { id: req.params.versionId, dashboardId: dash.id } });
    if (!ver) throw new HttpError(404, 'Version not found');

    // Restores into DRAFT so published dashboards are never silently modified
    const updated = await prisma.dashboard.update({
      where: { id: dash.id },
      data: {
        title: ver.title,
        description: ver.description,
        layout: ver.layout as Prisma.InputJsonValue,
        status: 'DRAFT',
      },
    });
    await audit(req, 'dashboard.version_restored', 'dashboard', dash.id, { restoredVersion: ver.version });
    res.json({ dashboard: updated, restoredVersion: ver.version });
  }),
);

/** Bulk Actions */
dashboardWorkspaceRouter.post(
  '/dashboards/bulk',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const body = z
      .object({
        action: z.enum(['MOVE_FOLDER', 'SET_CATEGORY', 'ADD_TAG', 'ARCHIVE', 'RESTORE', 'SOFT_DELETE']),
        dashboardIds: z.array(z.string().uuid()).min(1).max(100),
        folderId: z.string().uuid().optional().nullable(),
        category: z.string().trim().min(1).max(60).optional(),
        tag: z.string().trim().min(1).max(40).optional(),
      })
      .parse(req.body);

    const eligible = await prisma.dashboard.findMany({
      where: isAdmin(req) ? { id: { in: body.dashboardIds } } : { id: { in: body.dashboardIds }, companyId },
      select: { id: true },
    });
    const ids = eligible.map((d) => d.id);
    if (ids.length === 0) return res.json({ affected: 0, skipped: body.dashboardIds.length });

    if (body.action === 'MOVE_FOLDER') {
      await prisma.dashboard.updateMany({ where: { id: { in: ids } }, data: { folderId: body.folderId ?? null } });
    } else if (body.action === 'SET_CATEGORY' && body.category) {
      await prisma.dashboard.updateMany({ where: { id: { in: ids } }, data: { category: body.category } });
    } else if (body.action === 'ADD_TAG' && body.tag) {
      const t = await prisma.dashboardTag.upsert({ where: { companyId_name: { companyId, name: body.tag } }, create: { companyId, name: body.tag }, update: {} });
      await prisma.dashboardTagRelation.createMany({ data: ids.map((dashboardId) => ({ dashboardId, tagId: t.id })), skipDuplicates: true });
    } else if (body.action === 'ARCHIVE') {
      await prisma.dashboard.updateMany({ where: { id: { in: ids } }, data: { status: 'ARCHIVED' } });
    } else if (body.action === 'RESTORE') {
      await prisma.dashboard.updateMany({ where: { id: { in: ids } }, data: { deletedAt: null, status: 'DRAFT' } });
    } else if (body.action === 'SOFT_DELETE') {
      await prisma.dashboard.updateMany({ where: { id: { in: ids } }, data: { deletedAt: new Date() } });
    }

    await audit(req, `dashboard.bulk_${body.action.toLowerCase()}`, 'dashboard', null, { companyId, count: ids.length });
    res.json({ affected: ids.length, skipped: body.dashboardIds.length - ids.length });
  }),
);

/** AI-Assisted Organization Recommendations (Read-only — requires user confirmation) */
dashboardWorkspaceRouter.post(
  '/ai-suggestions',
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const dashboards = await prisma.dashboard.findMany({
      where: isAdmin(req) && req.body?.scope === 'all' ? { deletedAt: null } : { companyId, deletedAt: null },
      select: { id: true, title: true, category: true, folderId: true, datasetId: true, dataset: { select: { name: true } } },
      take: 200,
    });

    const categorySuggestions: { dashboardId: string; title: string; currentCategory: string; suggestedCategory: string }[] = [];
    const byDataset = new Map<string, { id: string; title: string }[]>();

    for (const d of dashboards) {
      const text = `${d.title} ${d.dataset?.name ?? ''}`.toLowerCase();
      const suggested = /sale|revenue|pos|retail|order/.test(text)
        ? 'Sales'
        : /inventory|stock|warehouse|sku/.test(text)
          ? 'Inventory'
          : /finance|cash|expense|profit|tax/.test(text)
            ? 'Finance'
            : /hr|payroll|employee|staff/.test(text)
              ? 'HR & Payroll'
              : /crm|customer|lead|pipeline/.test(text)
                ? 'CRM'
                : 'Operations';
      if (d.category === 'General' && suggested !== 'Operations') {
        categorySuggestions.push({ dashboardId: d.id, title: d.title, currentCategory: d.category, suggestedCategory: suggested });
      }
      if (d.datasetId) {
        const list = byDataset.get(d.datasetId) ?? [];
        list.push({ id: d.id, title: d.title });
        byDataset.set(d.datasetId, list);
      }
    }

    const potentialDuplicates = [...byDataset.values()]
      .filter((g) => g.length >= 2)
      .slice(0, 8)
      .map((g) => ({ count: g.length, dashboards: g }));

    const unfiledCount = dashboards.filter((d) => !d.folderId).length;

    res.json({
      requiresConfirmation: true,
      unfiledCount,
      categorySuggestions: categorySuggestions.slice(0, 12),
      potentialDuplicates,
    });
  }),
);
