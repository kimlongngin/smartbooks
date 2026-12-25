import { Router } from 'express';
import { aiLimitReply, useAiReply } from '../lib/planLimits';
import type { Prisma } from '@dataflow/database';
import argon2 from 'argon2';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { loginSchema, hasCompanyRole, type CompanyRole } from '@dataflow/shared';
import { prisma, ah, parse, HttpError, audit } from '../lib/core';
import { createSession, destroySession, isAdmin, requireAuth } from '../middleware/auth';
import { resolveActiveCompany } from '../middleware/company';
import { resolveMobileAccess, pickPersona } from '../lib/mobileAccess';
import { normalizeVariants, variantSellingPrice } from '../lib/scanPosService';
import { resolveUserFormCaps, submitSmartForm } from './smartForms';
import { assertPlainCheckInAllowed } from './employeePortal';
import { assertOnWorkNetwork } from '../lib/attendanceNetwork';
import { updateCompanyMember } from './companies';
import { ACTIVITY_KINDS, actionsOfKind, describeActivity, sensitiveActions, type ActivityKind } from '../lib/staffActivity';
import { resolveMemberModulePermission, resolveMemberStockPermission, assertStockAccess, assertModuleEntitlement } from '../lib/entitlements';
import { assistantFacts, answerAssistant, type AssistantTurn } from '../lib/mobileAssistant';
import { assistantExtras } from '../lib/assistantBlocks';
import { companyKnowledgeFacts, entityLookupFacts } from '../lib/assistantKnowledge';
import { webChatUrl } from '../lib/webChat';
import { canSee, loadViewer } from '../lib/salesInboxEngine';
import { renderChatPoster } from '../lib/chatPoster';
import QRCode from 'qrcode';
import { renderAssistantPdf } from '../lib/assistantPdf';
import { channelRuleFor, llmStatus, loadAgentSettings, modelFor } from '../lib/aiSalesAgent';
import { listWarehouses, stockMatrix } from '../lib/warehouseService';
import { deliveryBoard, markPickedUp, updateDelivery } from '../lib/deliveries';
import { DELIVERY_METHODS, updateOrderStatus } from '../lib/salesOrderLifecycle';
import {
  approveTransfer,
  createTransfer,
  dispatchTransfer,
  receiveTransfer,
  submitTransfer,
  type Actor,
} from '../lib/stockTransferService';

/**
 * Versioned Mobile API for AutoBooks Business (Flutter Android & iOS).
 * Mounted at /api/v1/mobile.
 * Reuses all existing PostgreSQL tables, RBAC, and subscription entitlements.
 */
export const mobileRouter = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.AUTH_RATE_LIMIT ?? 40),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const DUMMY_HASH = argon2.hash('dummy-mobile-password-for-timing', { type: argon2.argon2id });

async function listUserCompanies(userId: string, platformAdmin: boolean) {
  const memberships = await prisma.companyMember.findMany({
    where: { userId, status: 'ACTIVE', company: { status: 'ACTIVE' } },
    include: {
      company: {
        select: { id: true, name: true, displayName: true, baseCurrency: true, industry: true, logoUrl: true },
      },
    },
    orderBy: { joinedAt: 'asc' },
  });
  if (memberships.length > 0 || !platformAdmin) {
    return memberships.map((m) => ({
      id: m.company.id,
      name: m.company.displayName || m.company.name,
      baseCurrency: m.company.baseCurrency,
      industry: m.company.industry,
      logoUrl: m.company.logoUrl,
      role: m.role,
    }));
  }
  const all = await prisma.company.findMany({
    where: { status: 'ACTIVE' },
    select: { id: true, name: true, displayName: true, baseCurrency: true, industry: true, logoUrl: true },
    take: 25,
    orderBy: { createdAt: 'asc' },
  });
  return all.map((c) => ({
    id: c.id,
    name: c.displayName || c.name,
    baseCurrency: c.baseCurrency,
    industry: c.industry,
    logoUrl: c.logoUrl,
    role: 'OWNER',
  }));
}

// ───────────────────────── Mobile Auth (Bearer Token + Rotation) ─────────────────────────

mobileRouter.post(
  '/auth/login',
  authLimiter,
  ah(async (req, res) => {
    const body = parse(loginSchema, req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email }, include: { role: true } });
    const ok = user ? await argon2.verify(user.passwordHash, body.password) : (await argon2.verify(await DUMMY_HASH, body.password), false);
    if (!user || !ok) throw new HttpError(401, 'Invalid email or password');
    if (!user.isActive) throw new HttpError(403, 'This account has been deactivated');

    const { token, csrfToken, expiresAt } = await createSession(req, res, user.id);
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const companies = await listUserCompanies(user.id, user.role.name === 'ADMIN');
    const pref = await prisma.userPreference.findUnique({ where: { userId: user.id }, select: { lastCompanyId: true } });

    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      title: user.title,
      role: user.role.name as 'USER' | 'ADMIN',
      sessionId: '',
      csrfToken,
    };
    await audit(req, 'mobile.auth.login', 'user', user.id);

    res.json({
      accessToken: token,
      expiresAt: expiresAt.toISOString(),
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        title: user.title,
        role: user.role.name,
      },
      lastCompanyId: pref?.lastCompanyId ?? companies[0]?.id ?? null,
      companies,
    });
  }),
);

mobileRouter.post(
  '/auth/refresh',
  requireAuth,
  ah(async (req, res) => {
    const user = req.user!;
    await prisma.session.deleteMany({ where: { id: user.sessionId } });
    const { token, expiresAt } = await createSession(req, res, user.id);
    res.json({ accessToken: token, expiresAt: expiresAt.toISOString() });
  }),
);

mobileRouter.post(
  '/auth/logout',
  requireAuth,
  ah(async (req, res) => {
    await audit(req, 'mobile.auth.logout', 'user', req.user!.id);
    await destroySession(req, res);
    res.status(204).end();
  }),
);

// ───────────────────────── Dynamic Bootstrap (RBAC + Subscriptions) ─────────────────────────

mobileRouter.get(
  '/bootstrap',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const platformAdmin = isAdmin(req);
    const companies = await listUserCompanies(u.id, platformAdmin);
    const company = await resolveActiveCompany(req, { required: false });
    const activeCompanyId = company?.id ?? companies[0]?.id ?? null;
    const role = (company?.role ?? companies.find((c) => c.id === activeCompanyId)?.role ?? 'VIEWER') as CompanyRole;
    const access = activeCompanyId
      ? await resolveMobileAccess({ companyId: activeCompanyId, userId: u.id, role, platformAdmin })
      : null;
    const isManager = access?.isManager ?? platformAdmin;
    const ent = access?.entitlements ?? null;
    const enabledModules = Object.values(ent?.modules ?? {})
      .filter((m) => m.enabled && m.canRead)
      .map((m) => m.code);
    const subscriptionStatus = ent?.subscription?.status ?? 'ACTIVE';
    const planName = ent?.subscription?.planName ?? 'Standard';
    // What this person may open, by the same rules the API enforces on each route.
    const canRead = (code: string) => Boolean(access?.modules[code]?.canRead);
    const canWrite = (code: string) => Boolean(access?.modules[code]?.canWrite);

    const empRow = access?.employeeId
      ? await prisma.employee.findUnique({
          where: { id: access.employeeId },
          select: { id: true, employeeCode: true, firstName: true, lastName: true, fullNameKm: true, position: true, status: true, annualLeaveBalance: true, sickLeaveBalance: true },
        })
      : null;

    const employee = empRow
      ? {
          id: empRow.id,
          employeeCode: empRow.employeeCode,
          fullName: `${empRow.firstName} ${empRow.lastName}`.trim(),
          fullNameKm: empRow.fullNameKm,
          position: empRow.position,
          status: empRow.status,
          annualLeaveBalance: empRow.annualLeaveBalance,
          sickLeaveBalance: empRow.sickLeaveBalance,
        }
      : null;

    const permissions = {
      role,
      dashboardMode: isManager ? 'MANAGER' : 'EMPLOYEE',
      dataScope: isManager ? 'COMPANY' : 'OWN',
      enabledModules,
      personas: access?.personas ?? [],
      primaryPersona: access?.primaryPersona ?? null,
      moduleAccess: access?.modules ?? {},
      modules: {
        salesPos: canWrite('sales_commerce'),
        inventory: canRead('sales_commerce'),
        orders: canRead('sales_commerce'),
        hrAttendance: Boolean(access?.employeeId),
        crmInbox: canRead('sales_commerce'),
        accounting: canRead('accounting_finance'),
        forms: canRead('smart_forms'),
        aiAssistant: (access?.personas.length ?? 0) > 0,
        adminControl: isManager,
        reports: isManager,
        workflows: true,
      },
      actions: {
        approveLeave: isManager,
        manageStaff: isManager,
        createTask: isManager || canWrite('crm'),
        assignTask: isManager,
        viewReports: isManager,
        viewFinance: canRead('accounting_finance'),
        createOrder: canWrite('sales_commerce'),
        sellOrders: canWrite('sales_commerce'),
        replyChats: canWrite('sales_commerce'),
        recordPayment: canWrite('sales_commerce'),
      },
    };

    res.json({
      user: { id: u.id, email: u.email, name: u.name, title: u.title, role: u.role, isPlatformAdmin: platformAdmin },
      activeCompanyId,
      activeCompany: companies.find((c) => c.id === activeCompanyId) ?? null,
      companies: companies.map((c) => ({ ...c, currency: c.baseCurrency })),
      companyRole: role,
      dashboardMode: isManager ? 'MANAGER' : 'EMPLOYEE',
      subscription: { status: subscriptionStatus, planName, enabledModules },
      employee,
      permissions,
    });
  }),
);

// ───────────────────────── Role-Adaptive Mobile Dashboard ─────────────────────────

mobileRouter.get(
  '/dashboard',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const isManager = isAdmin(req) || hasCompanyRole(role, 'ADMIN');

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [orders, lowStockCount, openInboxCount, crmLeadsCount, pendingLeaves, staffCount, unreadNotifications, empRow] = await Promise.all([
      isManager
        ? prisma.salesOrder.findMany({
            where: { companyId, status: { not: 'CANCELLED' } },
            select: { grandTotal: true, paidAmount: true, currency: true, orderDate: true },
            take: 500,
          })
        : Promise.resolve([] as { grandTotal: number; paidAmount: number; currency: string; orderDate: Date }[]),
      isManager
        ? prisma.product.count({ where: { companyId, status: 'PUBLISHED', trackInventory: true, stockQty: { lte: 5 } } })
        : Promise.resolve(0),
      prisma.salesConversation.count({ where: { companyId, status: { in: ['NEW', 'REPLIED', 'WAITING'] } } }),
      isManager ? prisma.crmLead.count({ where: { companyId, status: { not: 'DISQUALIFIED' } } }) : Promise.resolve(0),
      isManager ? prisma.leaveRequest.count({ where: { companyId, status: 'PENDING' } }).catch(() => 0) : Promise.resolve(0),
      isManager ? prisma.companyMember.count({ where: { companyId, status: 'ACTIVE' } }).catch(() => 0) : Promise.resolve(0),
      prisma.appNotification.count({ where: { companyId, isRead: false, OR: [{ userId: null }, { userId: u.id }] } }).catch(() => 0),
      prisma.employee.findFirst({
        where: { companyId, OR: [{ userId: u.id }, { email: u.email }] },
        select: { id: true, employeeCode: true, firstName: true, lastName: true, position: true, annualLeaveBalance: true, sickLeaveBalance: true },
      }),
    ]);

    const todayOrdersList = orders.filter((o) => o.orderDate >= todayStart && o.currency !== 'KHR');
    const todayRevenue = Math.round(todayOrdersList.reduce((s, o) => s + o.grandTotal, 0) * 100) / 100;
    const totalRevenue = Math.round(orders.filter((o) => o.currency !== 'KHR').reduce((s, o) => s + o.grandTotal, 0) * 100) / 100;
    const unpaidBalance =
      Math.round(orders.filter((o) => o.currency !== 'KHR').reduce((s, o) => s + Math.max(0, o.grandTotal - o.paidAmount), 0) * 100) / 100;

    const todayAttendance = empRow
      ? await prisma.attendanceRecord
          .findFirst({
            where: { companyId, employeeId: empRow.id, workDate: { gte: todayStart } },
            select: { id: true, checkIn: true, checkOut: true, status: true },
          })
          .catch(() => null)
      : null;

    const myTasksCount = await prisma.crmTask
      .count({ where: { companyId, status: { not: 'DONE' }, ...(isManager ? {} : { ownerUserId: u.id }) } })
      .catch(() => 0);

    res.json({
      mode: isManager ? 'MANAGER' : 'EMPLOYEE',
      company: { id: company!.id, name: company!.name, currency: 'USD' },
      manager: isManager
        ? {
            todayRevenue,
            todayOrders: todayOrdersList.length,
            totalRevenue,
            totalOrders: orders.length,
            unpaidBalance,
            lowStockCount,
            openChats: openInboxCount,
            leadsCount: crmLeadsCount,
            pendingApprovals: pendingLeaves,
            staffCount,
          }
        : null,
      employee: {
        checkedInToday: Boolean(todayAttendance?.checkIn),
        checkInAt: todayAttendance?.checkIn ?? null,
        checkOutAt: todayAttendance?.checkOut ?? null,
        annualLeaveBalance: empRow?.annualLeaveBalance ?? 0,
        sickLeaveBalance: empRow?.sickLeaveBalance ?? 0,
        assignedTasks: myTasksCount,
        unreadNotifications,
      },
    });
  }),
);

// ───────────────────────── Admin Executive Reports (Admin Only) ─────────────────────────

mobileRouter.get(
  '/reports',
  requireAuth,
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const isManager = isAdmin(req) || hasCompanyRole(role, 'ADMIN');
    if (!isManager) throw new HttpError(403, 'Admin or Manager permission required to view company reports');

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [orders, products, totalEmployees, presentToday, pendingLeaves, openTasks, doneTasks] = await Promise.all([
      prisma.salesOrder.findMany({
        where: { companyId, status: { not: 'CANCELLED' } },
        select: { grandTotal: true, paidAmount: true, currency: true, channel: true, orderDate: true },
        take: 1000,
      }),
      prisma.product.findMany({
        where: { companyId, status: 'PUBLISHED' },
        select: { id: true, name: true, sku: true, sellingPrice: true, stockQty: true, trackInventory: true },
        orderBy: { stockQty: 'asc' },
        take: 200,
      }),
      prisma.employee.count({ where: { companyId, status: { not: 'TERMINATED' } } }).catch(() => 0),
      prisma.attendanceRecord.count({ where: { companyId, workDate: { gte: todayStart } } }).catch(() => 0),
      prisma.leaveRequest.count({ where: { companyId, status: 'PENDING' } }).catch(() => 0),
      prisma.crmTask.count({ where: { companyId, status: { not: 'DONE' } } }).catch(() => 0),
      prisma.crmTask.count({ where: { companyId, status: 'DONE' } }).catch(() => 0),
    ]);

    const usdOrders = orders.filter((o) => o.currency !== 'KHR');
    const totalRevenue = Math.round(usdOrders.reduce((s, o) => s + o.grandTotal, 0) * 100) / 100;
    const totalPaid = Math.round(usdOrders.reduce((s, o) => s + o.paidAmount, 0) * 100) / 100;
    const unpaidBalance = Math.round(usdOrders.reduce((s, o) => s + Math.max(0, o.grandTotal - o.paidAmount), 0) * 100) / 100;
    const todayRevenue =
      Math.round(usdOrders.filter((o) => o.orderDate >= todayStart).reduce((s, o) => s + o.grandTotal, 0) * 100) / 100;
    const avgOrderValue = usdOrders.length > 0 ? Math.round((totalRevenue / usdOrders.length) * 100) / 100 : 0;

    const channelMap = new Map<string, { channel: string; orders: number; revenue: number }>();
    for (const o of usdOrders) {
      const ch = o.channel || 'POS';
      const cur = channelMap.get(ch) ?? { channel: ch, orders: 0, revenue: 0 };
      cur.orders += 1;
      cur.revenue = Math.round((cur.revenue + o.grandTotal) * 100) / 100;
      channelMap.set(ch, cur);
    }

    const lowStockProducts = products.filter((p) => p.trackInventory && p.stockQty <= 5);
    const stockValue = Math.round(products.reduce((s, p) => s + Number(p.sellingPrice ?? 0) * Math.max(0, p.stockQty), 0) * 100) / 100;

    res.json({
      sales: {
        totalRevenue,
        todayRevenue,
        totalPaid,
        unpaidBalance,
        orderCount: usdOrders.length,
        avgOrderValue,
        byChannel: Array.from(channelMap.values()).sort((a, b) => b.revenue - a.revenue),
      },
      inventory: {
        totalProducts: products.length,
        lowStockCount: lowStockProducts.length,
        outOfStockCount: products.filter((p) => p.trackInventory && p.stockQty <= 0).length,
        stockValue,
        lowStockItems: lowStockProducts.slice(0, 10).map((p) => ({
          id: p.id,
          name: p.name,
          sku: p.sku,
          stockQty: p.stockQty,
          price: Number(p.sellingPrice ?? 0),
        })),
      },
      workflow: {
        totalEmployees,
        presentToday,
        pendingLeaves,
        openTasks,
        doneTasks,
      },
    });
  }),
);

// ───────────────────────── Admin Staff & Role Control (Admin Only) ─────────────────────────

const STAFF_MODULES = ['sales_commerce', 'social_commerce', 'crm', 'accounting_finance', 'payroll_hr', 'smart_forms'] as const;

async function requireStaffManager(req: Parameters<typeof resolveActiveCompany>[0]) {
  const company = await resolveActiveCompany(req, { required: true });
  const role = (company!.role ?? 'VIEWER') as CompanyRole;
  if (!(isAdmin(req) || hasCompanyRole(role, 'ADMIN'))) throw new HttpError(403, 'Only the owner or an admin can manage staff');
  return { companyId: company!.id, role };
}

/** The team, with what each person did today and what they may open. */
mobileRouter.get(
  '/staff',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireStaffManager(req);
    const members = await prisma.companyMember.findMany({
      where: { companyId, status: { not: 'REMOVED' } },
      include: { user: { select: { id: true, name: true, email: true, title: true, lastLoginAt: true } } },
      orderBy: { joinedAt: 'asc' },
    });
    const userIds = members.map((m) => m.userId);
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const flagged = sensitiveActions();
    const [sales, actions, risky, lastSeen] = await Promise.all([
      prisma.salesOrder.groupBy({
        by: ['sellerId', 'currency'],
        where: { companyId, sellerId: { in: userIds }, orderDate: { gte: todayStart }, status: { notIn: ['CANCELLED', 'REFUNDED'] } },
        _count: true,
        _sum: { grandTotal: true },
      }),
      prisma.auditLog.groupBy({ by: ['actorId'], where: { companyId, actorId: { in: userIds }, createdAt: { gte: todayStart } }, _count: true }),
      prisma.auditLog.groupBy({ by: ['actorId'], where: { companyId, actorId: { in: userIds }, createdAt: { gte: todayStart }, action: { in: flagged } }, _count: true }),
      prisma.auditLog.groupBy({ by: ['actorId'], where: { companyId, actorId: { in: userIds } }, _max: { createdAt: true } }),
    ]);
    const settings = await prisma.accountingSetting.findUnique({ where: { companyId }, select: { defaultExchangeRateKhr: true } });
    const rate = settings?.defaultExchangeRateKhr ?? 4100;
    const r2 = (n: number) => Math.round(n * 100) / 100;

    res.json({
      staff: members.map((m) => {
        const mine = sales.filter((x) => x.sellerId === m.userId);
        return {
          memberId: m.id,
          userId: m.userId,
          name: m.user.name,
          email: m.user.email,
          title: m.user.title,
          role: m.role,
          status: m.status,
          seatClass: m.seatClass,
          isMe: m.userId === req.user!.id,
          lastLoginAt: m.user.lastLoginAt,
          lastActiveAt: lastSeen.find((x) => x.actorId === m.userId)?._max.createdAt ?? m.user.lastLoginAt ?? null,
          today: {
            orders: mine.reduce((a, x) => a + x._count, 0),
            salesUsd: r2(mine.reduce((a, x) => a + (x.currency === 'KHR' ? (x._sum.grandTotal ?? 0) / rate : (x._sum.grandTotal ?? 0)), 0)),
            actions: actions.find((x) => x.actorId === m.userId)?._count ?? 0,
            flagged: risky.find((x) => x.actorId === m.userId)?._count ?? 0,
          },
          access: Object.fromEntries(
            STAFF_MODULES.map((code) => [code, resolveMemberModulePermission(m.role, m.modulePermissions, code, false, m.seatClass)]),
          ),
          stock: resolveMemberStockPermission(m.role, m.modulePermissions, false, m.seatClass),
        };
      }),
      modules: STAFF_MODULES,
    });
  }),
);

/** What the team did, newest first: everyone or one person, one kind, or only what moves money, stock or access. */
mobileRouter.get(
  '/staff/activity',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireStaffManager(req);
    const q = parse(
      z.object({
        userId: z.string().uuid().optional(),
        kind: z.enum(ACTIVITY_KINDS as [ActivityKind, ...ActivityKind[]]).optional(),
        flagged: z.enum(['1', 'true']).optional(),
        days: z.coerce.number().int().min(1).max(90).default(7),
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(40),
      }),
      req.query,
    );
    const memberIds = (await prisma.companyMember.findMany({ where: { companyId }, select: { userId: true } })).map((m) => m.userId);
    const since = new Date(Date.now() - q.days * 86_400_000);
    const kindFilter = q.kind ? actionsOfKind(q.kind) : null;
    const where: Prisma.AuditLogWhereInput = {
      companyId,
      createdAt: { gte: since },
      actorId: q.userId ? (memberIds.includes(q.userId) ? q.userId : '00000000-0000-0000-0000-000000000000') : { in: memberIds },
      ...(q.before ? { id: { lt: BigInt(q.before) } } : {}),
      ...(q.flagged ? { action: { in: sensitiveActions() } } : {}),
      ...(kindFilter
        ? { OR: [{ action: { in: kindFilter.exact } }, ...kindFilter.prefixes.map((p) => ({ action: { startsWith: p } }))] }
        : {}),
    };
    const rows = await prisma.auditLog.findMany({
      where,
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      select: { id: true, action: true, entityType: true, entityId: true, details: true, createdAt: true, actor: { select: { id: true, name: true } } },
    });
    const page = rows.slice(0, q.limit);
    const items = page
      .map((r) => ({
        id: r.id.toString(),
        at: r.createdAt,
        userId: r.actor?.id ?? null,
        userName: r.actor?.name ?? 'Someone',
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        ...describeActivity(r.action, r.details),
      }))
      // A kind picked by prefix can catch codes mapped elsewhere; keep what the person asked for.
      .filter((it) => !q.kind || it.kind === q.kind);
    res.json({ items, hasMore: rows.length > q.limit, nextBefore: page.length ? page[page.length - 1].id.toString() : null, days: q.days });
  }),
);

/** Change a person's role, status or module access from the phone, with the same rules as the company settings page. */
mobileRouter.patch(
  '/staff/:memberId',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireStaffManager(req);
    const body = parse(
      z.object({
        role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']).optional(),
        status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
        modules: z.record(z.enum(STAFF_MODULES), z.enum(['NONE', 'READ', 'WRITE', 'APPROVE'])).optional(),
        /** Products & stock (separate from selling): READ look, WRITE stock keeper, APPROVE stock manager. */
        stock: z.enum(['NONE', 'READ', 'WRITE', 'APPROVE']).optional(),
      }),
      req.body ?? {},
    );
    const memberId = String(req.params.memberId);
    let modulePermissions: Record<string, unknown> | undefined;
    if (body.modules || body.stock) {
      const existing = await prisma.companyMember.findFirst({ where: { id: memberId, companyId }, select: { modulePermissions: true } });
      const current = (existing?.modulePermissions ?? {}) as { modules?: Record<string, string>; stock?: string };
      modulePermissions = { ...current, modules: { ...(current.modules ?? {}), ...(body.modules ?? {}) }, ...(body.stock ? { stock: body.stock } : {}) };
    }
    const updated = await updateCompanyMember(req, companyId, memberId, {
      ...(body.role ? { role: body.role } : {}),
      ...(body.status ? { status: body.status } : {}),
      ...(modulePermissions ? { modulePermissions } : {}),
    });
    // Logged once, as company.member_update, by updateCompanyMember (with before and after).
    res.json({
      ok: true,
      member: {
        memberId: updated.id,
        role: updated.role,
        status: updated.status,
        access: Object.fromEntries(
          STAFF_MODULES.map((code) => [code, resolveMemberModulePermission(updated.role, updated.modulePermissions, code, false, updated.seatClass)]),
        ),
        stock: resolveMemberStockPermission(updated.role, updated.modulePermissions, false, updated.seatClass),
      },
    });
  }),
);

// ───────────────────────── Unified Tasks, Workflows & Approvals ─────────────────────────

mobileRouter.get(
  '/tasks',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const isManager = isAdmin(req) || hasCompanyRole(role, 'ADMIN');

    const [crmTasks, leaveApprovals, staffMembers] = await Promise.all([
      prisma.crmTask
        .findMany({
          where: { companyId, ...(isManager ? {} : { ownerUserId: u.id }) },
          orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
          take: 50,
          select: { id: true, title: true, type: true, status: true, dueAt: true, ownerUserId: true, ownerUserName: true },
        })
        .catch(() => []),
      isManager
        ? prisma.leaveRequest
            .findMany({
              where: { companyId, status: 'PENDING' },
              orderBy: { createdAt: 'desc' },
              take: 25,
              include: { employee: { select: { firstName: true, lastName: true } } },
            })
            .catch(() => [])
        : Promise.resolve([]),
      isManager
        ? prisma.companyMember
            .findMany({
              where: { companyId, status: 'ACTIVE' },
              include: { user: { select: { id: true, name: true } } },
              take: 50,
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    const nameByUserId = new Map(staffMembers.map((m) => [m.userId, m.user.name]));

    res.json({
      isManager,
      tasks: crmTasks.map((t) => ({
        ...t,
        assigneeName: t.ownerUserName || (t.ownerUserId ? nameByUserId.get(t.ownerUserId) ?? null : null),
      })),
      approvals: leaveApprovals.map((l) => ({
        id: l.id,
        kind: 'LEAVE' as const,
        title: `${l.employee.firstName} ${l.employee.lastName} · ${l.leaveType}`,
        subtitle: `${l.startDate.toISOString().slice(0, 10)} → ${l.endDate.toISOString().slice(0, 10)} (${l.days}d)`,
        status: l.status,
        createdAt: l.createdAt,
      })),
      staffOptions: staffMembers.map((m) => ({ userId: m.userId, name: m.user.name, role: m.role })),
    });
  }),
);

mobileRouter.post(
  '/tasks',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const isManager = isAdmin(req) || hasCompanyRole(role, 'ADMIN');

    const title = String(req.body?.title ?? '').trim();
    if (!title) throw new HttpError(400, 'Task title is required');
    const type = String(req.body?.type ?? 'FOLLOW_UP').toUpperCase();
    const ownerUserId = isManager && req.body?.ownerId ? String(req.body.ownerId) : u.id;
    const ownerUser = ownerUserId === u.id ? u : await prisma.user.findUnique({ where: { id: ownerUserId }, select: { name: true } });

    const created = await prisma.crmTask.create({
      data: {
        companyId,
        ownerUserId,
        ownerUserName: ownerUser?.name ?? u.name,
        title,
        type: ['CALL', 'MEETING', 'EMAIL', 'FOLLOW_UP', 'DEMO'].includes(type) ? type : 'FOLLOW_UP',
        status: 'OPEN',
        dueAt: req.body?.dueAt ? new Date(String(req.body.dueAt)) : new Date(Date.now() + 86400_000),
      },
    });
    res.status(201).json({ ok: true, task: created });
  }),
);

mobileRouter.patch(
  '/tasks/:id',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const isManager = isAdmin(req) || hasCompanyRole(role, 'ADMIN');

    const id = String(req.params.id);
    const task = await prisma.crmTask.findFirst({ where: { id, companyId } });
    if (!task) throw new HttpError(404, 'Task not found');
    if (!isManager && task.ownerUserId !== u.id) throw new HttpError(403, 'You can only update your own tasks');

    const nextStatus = String(req.body?.status ?? (task.status === 'DONE' ? 'OPEN' : 'DONE')).toUpperCase();
    const updated = await prisma.crmTask.update({
      where: { id },
      data: { status: nextStatus === 'DONE' ? 'DONE' : 'OPEN' },
    });
    res.json({ ok: true, task: updated });
  }),
);

mobileRouter.post(
  '/approvals/leave/:id',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const isManager = isAdmin(req) || hasCompanyRole(role, 'ADMIN');
    if (!isManager) throw new HttpError(403, 'Only Admins or Managers can approve leave requests');

    const id = String(req.params.id);
    const action = String(req.body?.action ?? '').toLowerCase();
    if (!['approve', 'reject'].includes(action)) throw new HttpError(400, 'Action must be approve or reject');

    const leave = await prisma.leaveRequest.findFirst({ where: { id, companyId } });
    if (!leave) throw new HttpError(404, 'Leave request not found');

    const updated = await prisma.leaveRequest.update({
      where: { id },
      data: {
        status: action === 'approve' ? 'APPROVED' : 'REJECTED',
        approvedById: u.id,
        approvedAt: new Date(),
      },
    });
    res.json({ ok: true, leave: updated });
  }),
);

// ───────────────────────── Attendance (Check-In / Check-Out) ─────────────────────────

mobileRouter.post(
  '/attendance/check-in',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    await assertPlainCheckInAllowed(companyId);
    await assertOnWorkNetwork(req, companyId);
    const emp = await prisma.employee.findFirst({
      where: { companyId, OR: [{ userId: u.id }, { email: u.email }] },
    });
    if (!emp) throw new HttpError(404, 'No employee profile linked to your account in this company');

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const existing = await prisma.attendanceRecord.findFirst({
      where: { companyId, employeeId: emp.id, workDate: { gte: today } },
    });
    if (existing?.checkIn) return res.json({ ok: true, alreadyCheckedIn: true, record: existing });

    const nowHhMm = new Date().toTimeString().slice(0, 5);
    const record = existing
      ? await prisma.attendanceRecord.update({
          where: { id: existing.id },
          data: { checkIn: nowHhMm, status: 'PRESENT' },
        })
      : await prisma.attendanceRecord.create({
          data: { companyId, employeeId: emp.id, workDate: today, checkIn: nowHhMm, status: 'PRESENT' },
        });
    res.json({ ok: true, record });
  }),
);

mobileRouter.post(
  '/attendance/check-out',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    await assertPlainCheckInAllowed(companyId);
    await assertOnWorkNetwork(req, companyId);
    const emp = await prisma.employee.findFirst({
      where: { companyId, OR: [{ userId: u.id }, { email: u.email }] },
    });
    if (!emp) throw new HttpError(404, 'No employee profile linked to your account');

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const existing = await prisma.attendanceRecord.findFirst({
      where: { companyId, employeeId: emp.id, workDate: { gte: today } },
    });
    if (!existing) throw new HttpError(400, 'Please check in first');

    const record = await prisma.attendanceRecord.update({
      where: { id: existing.id },
      data: { checkOut: new Date().toTimeString().slice(0, 5) },
    });
    res.json({ ok: true, record });
  }),
);

// ───────────────────────── POS Products, Sales Inbox, Finance, Forms & AI Assistant ─────────────────────────

const PRODUCT_SORTS = ['name', 'price_asc', 'price_desc', 'newest', 'stock'] as const;

export const productCardSelect = {
  id: true,
  name: true,
  nameKm: true,
  sku: true,
  barcode: true,
  unit: true,
  imageUrl: true,
  galleryUrls: true,
  sellingPrice: true,
  discountAmount: true,
  currency: true,
  stockQty: true,
  reservedQty: true,
  trackInventory: true,
  allowNegativeStock: true,
  lowStockThreshold: true,
  variants: true,
  category: { select: { id: true, name: true, nameKm: true } },
} as const;

export type ProductCardRow = {
  id: string;
  name: string;
  nameKm: string | null;
  sku: string;
  barcode: string | null;
  unit: string;
  imageUrl: string | null;
  galleryUrls: unknown;
  sellingPrice: number;
  discountAmount: number;
  currency: string;
  stockQty: number;
  reservedQty: number;
  trackInventory: boolean;
  allowNegativeStock: boolean;
  lowStockThreshold: number;
  variants: unknown;
  category: { id: string; name: string; nameKm: string | null } | null;
};

const money2 = (n: number) => Math.max(0, Math.round(n * 100) / 100);

/** One product as the app shows it: what the customer pays (after the standing discount), what can be sold now, and pictures. */
export function productCard(p: ProductCardRow) {
  const discount = Math.max(0, Number(p.discountAmount ?? 0));
  const listPrice = money2(Number(p.sellingPrice ?? 0));
  const available = p.stockQty - p.reservedQty;
  const limited = p.trackInventory && !p.allowNegativeStock;
  const stockStatus = !p.trackInventory
    ? 'UNTRACKED'
    : available <= 0
      ? 'OUT'
      : available <= p.lowStockThreshold
        ? 'LOW'
        : 'IN';
  const gallery = Array.isArray(p.galleryUrls) ? p.galleryUrls.filter((u): u is string => typeof u === 'string' && u.trim() !== '') : [];
  const images = [...new Set([p.imageUrl, ...gallery].filter((u): u is string => Boolean(u)))];
  return {
    id: p.id,
    name: p.name,
    nameKm: p.nameKm,
    sku: p.sku,
    barcode: p.barcode,
    unit: p.unit,
    currency: p.currency || 'USD',
    // `price` is what one unit sells for today; `listPrice` is before the standing discount.
    price: money2(listPrice - discount),
    listPrice,
    discountAmount: discount,
    imageUrl: images[0] ?? null,
    images,
    stockQty: p.stockQty,
    availableQty: available,
    trackInventory: p.trackInventory,
    allowNegativeStock: p.allowNegativeStock,
    lowStockThreshold: p.lowStockThreshold,
    stockStatus,
    canSell: !limited || available > 0,
    category: p.category,
    variants: normalizeVariants(p.variants).map((v) => ({
      index: v.index,
      label: v.label,
      sku: v.sku,
      barcode: v.barcode,
      price: money2(variantSellingPrice({ sellingPrice: listPrice }, v) - discount),
    })),
  };
}

async function requireSalesRead(req: Parameters<typeof resolveActiveCompany>[0]) {
  const company = await resolveActiveCompany(req, { required: true });
  const role = (company!.role ?? 'VIEWER') as CompanyRole;
  const access = await resolveMobileAccess({ companyId: company!.id, userId: req.user!.id, role, platformAdmin: isAdmin(req) });
  if (!access.modules.sales_commerce?.canRead) throw new HttpError(403, 'Products are open to people with Sales access. Ask your admin.');
  return { companyId: company!.id, canSell: Boolean(access.modules.sales_commerce?.canWrite) };
}

// ───────────────────────── AI control (the sales agent, channel by channel) ─────────────────────────

const AI_CONTROL_CHANNELS: { channel: string; platform: string | null; live: boolean }[] = [
  { channel: 'TELEGRAM', platform: 'TELEGRAM_CHANNEL', live: true },
  { channel: 'FACEBOOK_MESSENGER', platform: 'FACEBOOK_PAGE', live: true },
  { channel: 'FACEBOOK_COMMENT', platform: 'FACEBOOK_PAGE', live: true },
  // TikTok has no API for reading or answering comments: shown so the owner knows why it is off.
  { channel: 'TIKTOK_COMMENT', platform: 'TIKTOK', live: false },
];

/** Everything the AI control screen shows: the agent, each channel's rule and accounts, drafts waiting, a 7-day report. */
mobileRouter.get(
  '/ai',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireSalesRead(req);
    const company = await resolveActiveCompany(req, { required: true });
    const canManage = isAdmin(req) || hasCompanyRole((company!.role ?? 'VIEWER') as CompanyRole, 'ADMIN');
    const settings = await loadAgentSettings(companyId);
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [accounts, drafts, handoffsOpen, turns, llm] = await Promise.all([
      prisma.socialAccount.findMany({
        where: { companyId, status: { not: 'DISCONNECTED' } },
        select: { id: true, platform: true, pageName: true, inboxEnabled: true, inboxError: true, inboxCheckedAt: true, status: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.aiSalesTurn.count({ where: { companyId, status: 'DRAFT', conversationId: { not: null } } }),
      prisma.salesConversation.count({ where: { companyId, aiPaused: true, status: { in: ['NEW', 'REPLIED', 'WAITING'] } } }),
      prisma.aiSalesTurn.findMany({
        where: { companyId, createdAt: { gte: since }, testChatId: null, conversationId: { not: null } },
        select: { status: true, mode: true, conversationId: true, orderId: true },
        take: 5000,
      }),
      llmStatus(modelFor(settings)).catch(() => null),
    ]);
    const convChannel = new Map(
      (await prisma.salesConversation.findMany({ where: { companyId, id: { in: [...new Set(turns.map((t) => t.conversationId!))] } }, select: { id: true, channel: true } })).map((c) => [c.id, c.channel]),
    );
    // Drafts waiting for approval, only in chats this person may see (sellers: their own and their team's).
    const viewer = await loadViewer(companyId, req.user!.id, (company!.role ?? null) as CompanyRole | null, isAdmin(req));
    const draftTurns = await prisma.aiSalesTurn.findMany({
      where: { companyId, status: 'DRAFT', conversationId: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: 60,
      select: { id: true, conversationId: true, customerText: true, replyText: true, createdAt: true },
    });
    const draftConvs = await prisma.salesConversation.findMany({
      where: { companyId, id: { in: [...new Set(draftTurns.map((t) => t.conversationId!))] } },
      select: { id: true, channel: true, customerName: true, assignedUserId: true, teamId: true, status: true },
    });
    const convById = new Map(draftConvs.map((c) => [c.id, c]));
    const draftList = draftTurns
      .filter((t) => {
        const c = convById.get(t.conversationId!);
        return c && canSee(viewer, c);
      })
      .slice(0, 20)
      .map((t) => {
        const c = convById.get(t.conversationId!)!;
        return { turnId: t.id, conversationId: c.id, channel: c.channel, customerName: c.customerName, customerText: t.customerText.slice(0, 200), replyText: t.replyText.slice(0, 400), createdAt: t.createdAt };
      });
    const report = (channel: string) => {
      const mine = turns.filter((t) => convChannel.get(t.conversationId!) === channel);
      return {
        answers: mine.length,
        autoSent: mine.filter((t) => t.status === 'SENT' && t.mode === 'AUTO').length,
        approved: mine.filter((t) => t.status === 'SENT' && t.mode === 'SUGGEST').length,
        drafts: mine.filter((t) => t.status === 'DRAFT').length,
        handoffs: mine.filter((t) => t.status === 'HANDOFF').length,
        orders: new Set(mine.map((t) => t.orderId).filter(Boolean)).size,
      };
    };
    res.json({
      canManage,
      agent: {
        enabled: settings.enabled,
        mode: settings.mode,
        name: settings.agentName,
        // The AI model (Ollama) must be running with the model installed, or nothing gets answered.
        modelReady: Boolean(llm?.reachable && llm.installed),
      },
      drafts,
      handoffsOpen,
      channels: AI_CONTROL_CHANNELS.map((c) => {
        const rule = channelRuleFor(settings, c.channel);
        const own = settings.channelRules[c.channel as keyof typeof settings.channelRules];
        const linked = accounts.filter((a) => a.platform === c.platform);
        return {
          channel: c.channel,
          supported: c.live,
          enabled: rule.enabled,
          mode: rule.mode,
          custom: Boolean(own),
          accounts: linked.map((a) => ({ id: a.id, name: a.pageName, inboxEnabled: a.inboxEnabled, inboxError: a.inboxError, inboxCheckedAt: a.inboxCheckedAt, connected: a.status === 'CONNECTED' })),
          receiving: c.live && linked.some((a) => a.inboxEnabled && a.status === 'CONNECTED'),
          week: report(c.channel),
        };
      }),
      draftList,
      webChat: {
        enabled: settings.webChatEnabled,
        url: settings.webChatSlug ? webChatUrl(settings.webChatSlug) : null,
        holdMinutes: settings.webChatHoldMinutes,
        maxOrderTotal: settings.webChatMaxOrderTotal,
        week: report('WEB_CHAT'),
      },
      week: {
        answers: turns.length,
        autoSent: turns.filter((t) => t.status === 'SENT' && t.mode === 'AUTO').length,
        approved: turns.filter((t) => t.status === 'SENT' && t.mode === 'SUGGEST').length,
        handoffs: turns.filter((t) => t.status === 'HANDOFF').length,
        orders: new Set(turns.map((t) => t.orderId).filter(Boolean)).size,
      },
    });
  }),
);

async function webChatLinkFor(companyId: string) {
  const s = await prisma.aiSalesAgentSettings.findUnique({ where: { companyId }, select: { enabled: true, webChatEnabled: true, webChatSlug: true } });
  if (!s?.webChatSlug || !s.webChatEnabled) throw new HttpError(409, 'Turn on the web chat link first.');
  return webChatUrl(s.webChatSlug);
}

/** The shop's chat link as a QR image (PNG), to show on the phone for a customer to scan. */
mobileRouter.get(
  '/ai/web-chat/qr',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireSalesRead(req);
    const png = await QRCode.toBuffer(await webChatLinkFor(companyId), { width: 600, margin: 2, errorCorrectionLevel: 'M' });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(png);
  }),
);

/** A printable A5 poster for the counter or door: "Chat & order with us" with the QR and the link. */
mobileRouter.get(
  '/ai/web-chat/poster',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireSalesRead(req);
    const url = await webChatLinkFor(companyId);
    const [company, branding] = await Promise.all([
      prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true } }),
      prisma.salesStoreBranding.findUnique({ where: { companyId }, select: { brandName: true } }),
    ]);
    const pdf = await renderChatPoster({ url, shopName: branding?.brandName || company?.displayName || company?.name || 'Our shop' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="chat-qr-poster.pdf"');
    res.send(pdf);
  }),
);

/** Product catalog for the app: search, category filter, sort and paging. Only products that are on sale (PUBLISHED). */
mobileRouter.get(
  '/products',
  requireAuth,
  ah(async (req, res) => {
    const { companyId, canSell } = await requireSalesRead(req);
    const qs = req.query as Record<string, string | undefined>;
    const q = (qs.q ?? '').trim().slice(0, 100);
    const categoryId = qs.categoryId && /^[0-9a-f-]{36}$/i.test(qs.categoryId) ? qs.categoryId : null;
    const inStock = qs.inStock === '1' || qs.inStock === 'true';
    const sort = (PRODUCT_SORTS as readonly string[]).includes(qs.sort ?? '') ? (qs.sort as (typeof PRODUCT_SORTS)[number]) : 'name';
    const limit = Math.min(100, Math.max(1, Number.parseInt(qs.limit ?? '', 10) || 40));
    const offset = Math.min(100_000, Math.max(0, Number.parseInt(qs.offset ?? '', 10) || 0));

    const where: Prisma.ProductWhereInput = { companyId, status: 'PUBLISHED' };
    const and: Prisma.ProductWhereInput[] = [];
    if (q) {
      and.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { nameKm: { contains: q, mode: 'insensitive' } },
          { sku: { contains: q, mode: 'insensitive' } },
          { barcode: { contains: q, mode: 'insensitive' } },
        ],
      });
    }
    if (categoryId) and.push({ categoryId });
    // "In stock" means sellable now: untracked, negative stock allowed, or on hand. (Reserved stock is checked per item at checkout.)
    if (inStock) and.push({ OR: [{ trackInventory: false }, { allowNegativeStock: true }, { stockQty: { gt: 0 } }] });
    if (and.length) where.AND = and;

    const orderBy: Prisma.ProductOrderByWithRelationInput[] =
      sort === 'price_asc'
        ? [{ sellingPrice: 'asc' }, { name: 'asc' }]
        : sort === 'price_desc'
          ? [{ sellingPrice: 'desc' }, { name: 'asc' }]
          : sort === 'newest'
            ? [{ createdAt: 'desc' }, { id: 'asc' }]
            : sort === 'stock'
              ? [{ stockQty: 'desc' }, { name: 'asc' }]
              : [{ name: 'asc' }, { id: 'asc' }];

    const [rows, total, categories] = await Promise.all([
      prisma.product.findMany({ where, orderBy, skip: offset, take: limit, select: productCardSelect }),
      prisma.product.count({ where }),
      offset === 0
        ? prisma.productCategory.findMany({
            where: { companyId, isArchived: false, products: { some: { status: 'PUBLISHED' } } },
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
            select: { id: true, name: true, nameKm: true, _count: { select: { products: { where: { status: 'PUBLISHED' } } } } },
          })
        : Promise.resolve(null),
    ]);

    res.json({
      products: rows.map((p) => productCard(p as ProductCardRow)),
      total,
      offset,
      limit,
      hasMore: offset + rows.length < total,
      canSell,
      ...(categories
        ? { categories: categories.map((c) => ({ id: c.id, name: c.name, nameKm: c.nameKm, count: c._count.products })) }
        : {}),
    });
  }),
);

mobileRouter.get(
  '/products/:id',
  requireAuth,
  ah(async (req, res) => {
    const { companyId, canSell } = await requireSalesRead(req);
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'Product not found');
    const p = await prisma.product.findFirst({
      where: { id, companyId, status: 'PUBLISHED' },
      select: { ...productCardSelect, description: true },
    });
    if (!p) throw new HttpError(404, 'Product not found');
    res.json({ product: { ...productCard(p as ProductCardRow), description: p.description }, canSell });
  }),
);

mobileRouter.post(
  '/inbox/:id/toggle-ai',
  requireAuth,
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const id = String(req.params.id);
    const conv = await prisma.salesConversation.findFirst({ where: { id, companyId: company!.id } });
    if (!conv) throw new HttpError(404, 'Conversation not found');
    const updated = await prisma.salesConversation.update({
      where: { id },
      data: { aiPaused: !conv.aiPaused },
    });
    res.json({ ok: true, humanTakeover: updated.aiPaused });
  }),
);

mobileRouter.get(
  '/inbox',
  requireAuth,
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const threads = await prisma.salesConversation
      .findMany({
        where: { companyId },
        orderBy: { lastMessageAt: 'desc' },
        take: 40,
      })
      .catch(() => []);
    res.json({
      threads: threads.map((t) => ({
        id: t.id,
        channel: t.channel,
        customerName: t.customerName || 'Customer',
        status: t.status,
        lastMessagePreview: t.lastPreview || '',
        humanTakeover: t.aiPaused,
        lastMessageAt: t.lastMessageAt,
      })),
    });
  }),
);

mobileRouter.get(
  '/finance',
  requireAuth,
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const access = await resolveMobileAccess({ companyId, userId: req.user!.id, role, platformAdmin: isAdmin(req) });
    if (!access.modules.accounting_finance?.canRead) throw new HttpError(403, 'Finance is open to Owners, Admins and people given Accounting access.');

    const orders = await prisma.salesOrder.findMany({
      where: { companyId, status: { not: 'CANCELLED' } },
      select: { grandTotal: true, paidAmount: true, currency: true },
      take: 1000,
    });
    const usd = orders.filter((o) => o.currency !== 'KHR');
    const grossSales = Math.round(usd.reduce((s, o) => s + o.grandTotal, 0) * 100) / 100;
    const collected = Math.round(usd.reduce((s, o) => s + o.paidAmount, 0) * 100) / 100;
    const receivables = Math.round((grossSales - collected) * 100) / 100;

    res.json({
      'Gross Sales (USD)': `$${grossSales.toFixed(2)}`,
      'Collected Cash (USD)': `$${collected.toFixed(2)}`,
      'Accounts Receivable': `$${receivables.toFixed(2)}`,
      'Total Orders': usd.length,
    });
  }),
);

// ───────────────────────── Dynamic forms: fill in and submit from the phone ─────────────────────────

async function requireFormsAccess(req: Parameters<typeof resolveActiveCompany>[0]) {
  const company = await resolveActiveCompany(req, { required: true });
  const role = (company!.role ?? 'VIEWER') as CompanyRole;
  const access = await resolveMobileAccess({ companyId: company!.id, userId: req.user!.id, role, platformAdmin: isAdmin(req) });
  if (!access.modules.smart_forms?.canRead) throw new HttpError(403, 'Forms are not part of your access. Ask your admin.');
  return { companyId: company!.id, role };
}

const formTitle = (f: { name: string; nameKm: string | null; description: string | null; descriptionKm: string | null }) => ({
  title: f.name,
  titleKm: f.nameKm,
  description: f.description,
  descriptionKm: f.descriptionKm,
});

/** Published forms this person may fill in, and their own recent submissions. */
mobileRouter.get(
  '/forms',
  requireAuth,
  ah(async (req, res) => {
    const { companyId, role } = await requireFormsAccess(req);
    const forms = await prisma.smartForm.findMany({
      where: { companyId, status: 'PUBLISHED', currentVersionId: { not: null } },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
      take: 100,
      select: { id: true, name: true, nameKm: true, description: true, descriptionKm: true, category: true, currentVersionId: true, updatedAt: true },
    });
    const versions = await prisma.smartFormVersion.findMany({
      where: { id: { in: forms.map((f) => f.currentVersionId!) } },
      select: { id: true, version: true, schema: true },
    });
    const versionById = new Map(versions.map((v) => [v.id, v]));
    const withCaps = await Promise.all(
      forms.map(async (f) => ({ f, caps: await resolveUserFormCaps(f.id, req.user!.id, role, isAdmin(req)) })),
    );
    const mine = await prisma.smartFormSubmission.findMany({
      where: { companyId, submittedById: req.user!.id },
      orderBy: { updatedAt: 'desc' },
      take: 30,
      select: { id: true, formId: true, status: true, createdAt: true, submittedAt: true, updatedAt: true, form: { select: { name: true, nameKm: true } } },
    });
    res.json({
      forms: withCaps
        .filter(({ caps }) => caps.canSubmit)
        .map(({ f }) => {
          const v = versionById.get(f.currentVersionId!);
          const schema = Array.isArray(v?.schema) ? (v!.schema as unknown[]) : [];
          return {
            id: f.id,
            ...formTitle(f),
            category: f.category,
            version: v?.version ?? 1,
            fieldCount: schema.length,
            drafts: mine.filter((m) => m.formId === f.id && m.status === 'DRAFT').length,
            updatedAt: f.updatedAt,
          };
        }),
      submissions: mine.map((m) => ({
        id: m.id,
        formId: m.formId,
        formTitle: m.form.name,
        formTitleKm: m.form.nameKm,
        status: m.status,
        createdAt: m.createdAt,
        submittedAt: m.submittedAt,
        updatedAt: m.updatedAt,
      })),
    });
  }),
);

/** One form to fill in: the published fields, in order. */
mobileRouter.get(
  '/forms/:id',
  requireAuth,
  ah(async (req, res) => {
    const { companyId, role } = await requireFormsAccess(req);
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'Form not found');
    const form = await prisma.smartForm.findFirst({ where: { id, companyId, status: 'PUBLISHED' } });
    if (!form?.currentVersionId) throw new HttpError(404, 'Form not found');
    const caps = await resolveUserFormCaps(form.id, req.user!.id, role, isAdmin(req));
    if (!caps.canSubmit && !caps.canView) throw new HttpError(403, 'You cannot open this form');
    const version = await prisma.smartFormVersion.findUniqueOrThrow({ where: { id: form.currentVersionId } });
    const fields = (Array.isArray(version.schema) ? (version.schema as Record<string, unknown>[]) : [])
      .slice()
      .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
    const settings = (form.settings ?? {}) as { approvalRequired?: boolean; allowDrafts?: boolean };
    res.json({
      form: {
        id: form.id,
        ...formTitle(form),
        category: form.category,
        version: version.version,
        needsApproval: Boolean(settings.approvalRequired),
        allowDrafts: settings.allowDrafts !== false,
      },
      fields,
      canSubmit: caps.canSubmit,
    });
  }),
);

/** Submit (or save as draft) from the phone: same checks as the web, so the same rules and approvals apply. */
mobileRouter.post(
  '/forms/:id/submissions',
  requireAuth,
  ah(async (req, res) => {
    const { role } = await requireFormsAccess(req);
    if (role === 'VIEWER') throw new HttpError(403, 'Viewers cannot submit forms');
    const body = parse(
      z.object({ values: z.record(z.any()).default({}), isDraft: z.boolean().default(false), draftId: z.string().uuid().optional() }),
      req.body ?? {},
    );
    const out = await submitSmartForm(req, { formId: String(req.params.id), values: body.values, isDraft: body.isDraft, draftId: body.draftId });
    if ('validationErrors' in out) return res.status(422).json({ error: 'Please check the form', validationErrors: out.validationErrors });
    const s = out.submission;
    res.status(201).json({ submission: { id: s.id, status: s.status, submittedAt: s.submittedAt, values: s.values, computedValues: s.computedValues } });
  }),
);

/** One of my own submissions: what I sent and where it is in approval. */
mobileRouter.get(
  '/forms/submissions/:subId',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireFormsAccess(req);
    const subId = String(req.params.subId);
    if (!/^[0-9a-f-]{36}$/i.test(subId)) throw new HttpError(404, 'Submission not found');
    const sub = await prisma.smartFormSubmission.findFirst({
      where: { id: subId, companyId, submittedById: req.user!.id },
      include: {
        form: { select: { id: true, name: true, nameKm: true } },
        version: { select: { version: true, schema: true } },
        approvalActions: { orderBy: { createdAt: 'asc' }, select: { action: true, actorName: true, comment: true, createdAt: true } },
      },
    });
    if (!sub) throw new HttpError(404, 'Submission not found');
    res.json({
      submission: {
        id: sub.id,
        status: sub.status,
        createdAt: sub.createdAt,
        submittedAt: sub.submittedAt,
        values: sub.values,
        computedValues: sub.computedValues,
        form: { id: sub.form.id, title: sub.form.name, titleKm: sub.form.nameKm, version: sub.version.version },
        canContinue: sub.status === 'DRAFT',
        fields: sub.version.schema,
        history: sub.approvalActions,
      },
    });
  }),
);

mobileRouter.post(
  '/ai/chat',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const question = String(req.body?.message ?? '').trim().slice(0, 1000);
    if (!question) throw new HttpError(400, 'Message is required');

    const access = await resolveMobileAccess({ companyId, userId: u.id, role, platformAdmin: isAdmin(req) });
    // The app says which workspace the person is in; they only ever get facts for a role they really hold.
    const persona = pickPersona(access, req.body?.persona);
    if (!persona) throw new HttpError(403, 'Your account has no workspace in this company yet. Ask your admin for access.');

    const rawHistory: unknown[] = Array.isArray(req.body?.history) ? req.body.history : [];
    const history: AssistantTurn[] = rawHistory
      .filter((t): t is { role: string; content: string } => Boolean(t) && typeof (t as { content?: unknown }).content === 'string')
      .map((t) => ({ role: t.role === 'assistant' ? ('assistant' as const) : ('user' as const), content: t.content }))
      .slice(-6);

    const [facts, extras, knowledgeFacts, lookupFacts] = await Promise.all([
      assistantFacts({ persona, companyId, userId: u.id, employeeId: access.employeeId }),
      assistantExtras({ persona, access, companyId, userId: u.id, employeeId: access.employeeId, question }),
      companyKnowledgeFacts({ companyId, persona, access, userId: u.id }),
      entityLookupFacts({ companyId, persona, access, question }),
    ]);
    if (extras.policyReply) {
      // Outside this person's access: say so plainly instead of asking the model.
      return res.json({ reply: extras.policyReply, source: 'policy', persona, facts: [], blocks: extras.blocks.filter((b) => b.type !== 'notice'), followUps: [] });
    }
    if (!(await useAiReply(companyId))) {
      return res.json({ reply: aiLimitReply(/[ក-៿]/.test(question)), source: 'policy', persona, facts: [], blocks: extras.blocks, followUps: [] });
    }
    const answer = await answerAssistant({
      persona,
      companyName: company!.name,
      userName: u.name,
      question,
      history,
      facts: [...facts, ...knowledgeFacts, ...lookupFacts, ...extras.facts],
      hasBlocks: extras.blocks.some((b) => b.type === 'table' || b.type === 'products'),
    });
    res.json({ ...answer, persona, facts, blocks: extras.blocks, followUps: extras.followUps });
  }),
);

/** A PDF of one assistant answer (text, tables, product list) for printing or sharing. */
mobileRouter.post(
  '/ai/print',
  requireAuth,
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const body = parse(
      z.object({
        question: z.string().max(1000).default(''),
        reply: z.string().max(8000).default(''),
        blocks: z.array(z.record(z.unknown())).max(12).default([]),
      }),
      req.body ?? {},
    );
    const pdf = await renderAssistantPdf({ companyId: company!.id, companyName: company!.name, userName: req.user!.name, ...body });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="nexora-assistant.pdf"');
    res.send(pdf);
  }),
);

// ───────────────────────── Sales home (a seller's own numbers) ─────────────────────────

mobileRouter.get(
  '/sales-home',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const access = await resolveMobileAccess({ companyId, userId: u.id, role, platformAdmin: isAdmin(req) });
    if (!access.modules.sales_commerce?.canRead) throw new HttpError(403, 'Sales is not part of your access. Ask your admin.');

    const now = new Date();
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const month = new Date(now.getFullYear(), now.getMonth(), 1);
    const mine = { companyId, sellerId: u.id, status: { not: 'CANCELLED' } };
    const OPEN = ['NEW', 'REPLIED', 'WAITING'];

    const [monthOrders, openOrders, myChats, unassigned, drafts, recent] = await Promise.all([
      prisma.salesOrder.findMany({ where: { ...mine, orderDate: { gte: month } }, select: { grandTotal: true, paidAmount: true, currency: true, orderDate: true } }),
      prisma.salesOrder.findMany({ where: { ...mine, archivedAt: null }, select: { grandTotal: true, paidAmount: true, currency: true }, take: 500 }),
      prisma.salesConversation.count({ where: { companyId, assignedUserId: u.id, status: { in: OPEN } } }),
      prisma.salesConversation.count({ where: { companyId, assignedUserId: null, status: { in: OPEN } } }),
      prisma.salesConversation
        .findMany({ where: { companyId, status: { in: OPEN }, OR: [{ assignedUserId: u.id }, { assignedUserId: null }] }, select: { id: true }, take: 500 })
        .then((rows) => (rows.length ? prisma.aiSalesTurn.count({ where: { companyId, status: 'DRAFT', conversationId: { in: rows.map((r) => r.id) } } }) : 0)),
      prisma.salesOrder.findMany({
        where: { companyId, sellerId: u.id },
        orderBy: { orderDate: 'desc' },
        take: 5,
        select: { id: true, orderNumber: true, customerName: true, grandTotal: true, paidAmount: true, currency: true, status: true, paymentStatus: true, orderDate: true, channel: true },
      }),
    ]);
    const usd = <T extends { currency: string }>(rows: T[]) => rows.filter((o) => o.currency !== 'KHR');
    const round = (n: number) => Math.round(n * 100) / 100;
    const m = usd(monthOrders);
    const t = m.filter((o) => o.orderDate >= today);
    const owing = usd(openOrders).filter((o) => o.grandTotal - o.paidAmount > 0.009);
    res.json({
      today: { orders: t.length, revenue: round(t.reduce((a, o) => a + o.grandTotal, 0)) },
      month: { orders: m.length, revenue: round(m.reduce((a, o) => a + o.grandTotal, 0)), collected: round(m.reduce((a, o) => a + o.paidAmount, 0)) },
      unpaid: { count: owing.length, balance: round(owing.reduce((a, o) => a + (o.grandTotal - o.paidAmount), 0)) },
      inbox: { mine: myChats, unassigned, drafts },
      recentOrders: recent,
      canSell: Boolean(access.modules.sales_commerce?.canWrite),
    });
  }),
);

// ───────────────────────── Multi-Warehouse Stock & Stock-to-Stock Transfer ─────────────────────────

mobileRouter.get(
  '/stock/warehouses',
  requireAuth,
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const [warehouses, matrix] = await Promise.all([
      listWarehouses(companyId, { includeInactive: false }),
      stockMatrix(companyId, { limit: 2000 }),
    ]);

    const nameByWh = new Map(warehouses.map((w) => [w.id, w.name]));
    const byProduct: Record<string, { warehouseId: string; warehouseName: string; qty: number }[]> = {};
    for (const row of matrix.rows) {
      byProduct[row.productId] = row.cells.map((cell) => ({
        warehouseId: cell.warehouseId,
        warehouseName: nameByWh.get(cell.warehouseId) ?? 'Stock',
        qty: cell.onHand,
      }));
    }

    res.json({
      warehouses: warehouses.map((w, idx) => ({
        id: w.id,
        code: w.code,
        name: w.name,
        type: w.type,
        isDefault: idx === 0,
      })),
      byProduct,
    });
  }),
);

mobileRouter.post(
  '/stock/move',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    if (!isAdmin(req) && !hasCompanyRole(role, 'MEMBER')) {
      throw new HttpError(403, 'Staff or Admin permission required to move stock');
    }
    // Moving stock is a stock keeper's job (Products & stock WRITE), not every staff member's.
    await assertModuleEntitlement(companyId, 'sales_commerce', 'WRITE');
    await assertStockAccess(req, company!, 'WRITE');

    const body = parse(
      z.object({
        productId: z.string().uuid(),
        fromWarehouseId: z.string().uuid(),
        toWarehouseId: z.string().uuid(),
        qty: z.coerce.number().int().min(1).max(100000),
        reason: z.string().trim().max(300).optional().nullable(),
        instant: z.boolean().optional(),
      }),
      req.body,
    );

    if (body.fromWarehouseId === body.toWarehouseId) {
      throw new HttpError(400, 'Source and destination stock must be different');
    }

    const isManager = isAdmin(req) || hasCompanyRole(role, 'ADMIN');
    const actor: Actor = {
      id: u.id,
      name: u.name,
      role,
      isPlatformAdmin: Boolean(company!.isPlatformAdminOverride && isAdmin(req)),
    };

    let transfer = await createTransfer(companyId, actor, {
      fromWarehouseId: body.fromWarehouseId,
      toWarehouseId: body.toWarehouseId,
      reason: body.reason || 'Mobile stock transfer',
      lines: [{ productId: body.productId, qty: body.qty }],
    });

    transfer = await submitTransfer(companyId, actor, transfer.id);

    if (isManager && body.instant !== false) {
      if (transfer.status === 'PENDING_APPROVAL') {
        transfer = await approveTransfer(companyId, actor, transfer.id, 'Approved via mobile');
      }
      if (transfer.status === 'APPROVED') {
        transfer = await dispatchTransfer(companyId, actor, transfer.id, { note: 'Dispatched via mobile' });
      }
      if (transfer.status === 'IN_TRANSIT') {
        const lines = (transfer.lines ?? []).map((l) => ({
          lineId: l.id,
          qtyReceived: l.qtyDispatched || l.qtyRequested,
        }));
        transfer = await receiveTransfer(companyId, actor, transfer.id, {
          lines,
          close: true,
          note: 'Received via mobile',
        });
      }
    }

    await audit(req, 'mobile.stock.move', 'stock_transfer', transfer.id, {
      companyId,
      transferNumber: transfer.transferNumber,
      status: transfer.status,
      productId: body.productId,
      qty: body.qty,
    });

    res.status(201).json({
      ok: true,
      transfer: {
        id: transfer.id,
        transferNumber: transfer.transferNumber,
        status: transfer.status,
      },
    });
  }),
);

// ───────────────────────── Manager HR & Staff Activity Tracking (Attendance, Late, Leave, OT) ─────────────────────────

mobileRouter.get(
  '/staff/hr-tracking',
  requireAuth,
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const companyId = company!.id;
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const isManager = isAdmin(req) || hasCompanyRole(role, 'ADMIN');
    if (!isManager) throw new HttpError(403, 'Manager or Admin permission required to view team HR tracking');

    const range = String(req.query.range ?? 'week').toLowerCase();
    const daysBack = range === 'today' ? 0 : range === 'month' ? 30 : 7;

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date(todayStart.getTime() + 86400_000);
    const rangeStart = new Date(todayStart.getTime() - daysBack * 86400_000);

    const [totalEmployees, attendanceRows, leaveRows] = await Promise.all([
      prisma.employee.count({ where: { companyId, status: { not: 'TERMINATED' } } }).catch(() => 0),
      prisma.attendanceRecord
        .findMany({
          where: { companyId, workDate: { gte: rangeStart } },
          orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
          take: 150,
          include: {
            employee: {
              select: { id: true, employeeCode: true, firstName: true, lastName: true, position: true },
            },
          },
        })
        .catch(() => []),
      prisma.leaveRequest
        .findMany({
          where: { companyId },
          orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
          take: 80,
          include: {
            employee: {
              select: { id: true, employeeCode: true, firstName: true, lastName: true, position: true },
            },
          },
        })
        .catch(() => []),
    ]);

    const todayAttendance = attendanceRows.filter((a) => a.workDate >= todayStart && a.workDate < todayEnd);
    const presentToday = todayAttendance.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length;
    const lateToday = todayAttendance.filter((a) => a.status === 'LATE' || a.lateMinutes > 0).length;
    const onLeaveToday = leaveRows.filter(
      (l) => l.status === 'APPROVED' && l.startDate <= todayEnd && l.endDate >= todayStart,
    ).length;
    const absentToday = Math.max(0, totalEmployees - presentToday - onLeaveToday);
    const pendingLeaves = leaveRows.filter((l) => l.status === 'PENDING').length;
    const totalOvertimeHours = Math.round(attendanceRows.reduce((s, a) => s + (a.overtimeHours || 0), 0) * 100) / 100;
    const totalLateMinutes = attendanceRows.reduce((s, a) => s + (a.lateMinutes || 0), 0);

    const formattedAttendance = attendanceRows.map((a) => ({
      id: a.id,
      employeeId: a.employeeId,
      employeeName: `${a.employee.firstName} ${a.employee.lastName}`.trim(),
      employeeCode: a.employee.employeeCode,
      position: a.employee.position,
      workDate: a.workDate.toISOString().slice(0, 10),
      checkIn: a.checkIn,
      checkOut: a.checkOut,
      status: a.status,
      lateMinutes: a.lateMinutes,
      overtimeHours: a.overtimeHours,
      overtimeMultiplier: a.overtimeMultiplier,
      notes: a.notes,
    }));

    const formattedLeaves = leaveRows.map((l) => ({
      id: l.id,
      employeeId: l.employeeId,
      employeeName: `${l.employee.firstName} ${l.employee.lastName}`.trim(),
      position: l.employee.position,
      leaveType: l.leaveType,
      startDate: l.startDate.toISOString().slice(0, 10),
      endDate: l.endDate.toISOString().slice(0, 10),
      days: l.days,
      reason: l.reason,
      status: l.status,
      approvedByName: l.approvedByName,
    }));

    res.json({
      range,
      summary: {
        totalEmployees,
        presentToday,
        lateToday,
        absentToday,
        onLeaveToday,
        pendingLeaves,
        totalOvertimeHours,
        totalLateMinutes,
      },
      attendance: formattedAttendance,
      leaves: formattedLeaves,
      overtime: formattedAttendance.filter((a) => a.overtimeHours > 0),
    });
  }),
);

// ───────────────────────── Mobile Deliveries Board & Actions ─────────────────────────

const mobileDeliverySchema = z.object({
  method: z.enum(DELIVERY_METHODS).optional().nullable(),
  courierName: z.string().trim().max(120).optional().nullable(),
  trackingNumber: z.string().trim().max(120).optional().nullable(),
  driverName: z.string().trim().max(120).optional().nullable(),
  driverPhone: z.string().trim().max(60).optional().nullable(),
  expectedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

async function requireSalesPerm(req: Parameters<typeof resolveActiveCompany>[0], level: 'READ' | 'WRITE') {
  const company = await resolveActiveCompany(req, { required: true });
  const companyId = company!.id;
  await assertModuleEntitlement(companyId, 'sales_commerce');
  if (!isAdmin(req)) {
    const role = (company!.role ?? 'VIEWER') as CompanyRole;
    const perm = await resolveMemberModulePermission(companyId, req.user!.id, 'sales_commerce', false);
    if (level === 'READ' && perm === 'NONE') throw new HttpError(403, 'Sales & Commerce access required');
    if (level === 'WRITE' && perm !== 'WRITE') throw new HttpError(403, 'Sales & Commerce write permission required');
  }
  return { companyId, role: (company!.role ?? 'VIEWER') as CompanyRole };
}

mobileRouter.get(
  '/deliveries',
  requireAuth,
  ah(async (req, res) => {
    const { companyId, role } = await requireSalesPerm(req, 'READ');
    const canWrite = isAdmin(req) || (await resolveMemberModulePermission(companyId, req.user!.id, 'sales_commerce', false)) === 'WRITE';
    const board = await deliveryBoard(companyId);
    const mapRow = <T extends { collectOnDelivery: number; items: number }>(r: T) => ({
      ...r,
      codAmount: r.collectOnDelivery,
      itemCount: r.items,
    });
    res.json({
      ...board,
      ready: board.ready.map(mapRow),
      onTheWay: board.onTheWay.map(mapRow),
      problem: board.notReceived.map(mapRow),
      delivered: board.delivered.map(mapRow),
      counts: {
        ready: board.summary.ready,
        onTheWay: board.summary.onTheWay,
        problem: board.summary.notReceived,
        delivered: board.delivered.length,
        late: board.summary.late,
        codTotal: board.summary.toCollect,
      },
      canWrite,
    });
  }),
);

mobileRouter.post(
  '/deliveries/:orderId/send',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireSalesPerm(req, 'WRITE');
    const body = parse(mobileDeliverySchema, req.body);
    const result = await updateOrderStatus({
      companyId,
      orderId: req.params.orderId,
      toStatus: 'SENT',
      notes: body.notes ?? null,
      delivery: {
        method: body.method ?? null,
        courierName: body.courierName ?? null,
        trackingNumber: body.trackingNumber ?? null,
        driverName: body.driverName ?? null,
        driverPhone: body.driverPhone ?? null,
        expectedDate: body.expectedAt ?? null,
      },
      actor: { id: req.user!.id, name: req.user!.name },
    });
    await audit(req, 'mobile.delivery.send', 'sales_order', req.params.orderId, {
      companyId,
      method: body.method ?? null,
      courierName: body.courierName ?? null,
      trackingNumber: body.trackingNumber ?? null,
    });
    res.json({ ok: true, order: { id: result.order.id, status: result.order.status } });
  }),
);

mobileRouter.patch(
  '/deliveries/:orderId',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireSalesPerm(req, 'WRITE');
    const body = parse(mobileDeliverySchema, req.body);
    const updated = await updateDelivery(companyId, req.params.orderId, {
      method: body.method ?? null,
      courierName: body.courierName ?? null,
      trackingNumber: body.trackingNumber ?? null,
      driverName: body.driverName ?? null,
      driverPhone: body.driverPhone ?? null,
      expectedDate: body.expectedAt ?? null,
    });
    await audit(req, 'mobile.delivery.update', 'sales_order', req.params.orderId, {
      companyId,
      courierName: body.courierName ?? null,
      trackingNumber: body.trackingNumber ?? null,
    });
    res.json({ ok: true, delivery: updated });
  }),
);

mobileRouter.post(
  '/deliveries/:orderId/delivered',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireSalesPerm(req, 'WRITE');
    const body = parse(z.object({ notes: z.string().trim().max(500).optional().nullable() }), req.body ?? {});
    const result = await updateOrderStatus({
      companyId,
      orderId: req.params.orderId,
      toStatus: 'RECEIVED',
      notes: body.notes ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    await audit(req, 'mobile.delivery.delivered', 'sales_order', req.params.orderId, { companyId });
    res.json({ ok: true, order: { id: result.order.id, status: result.order.status } });
  }),
);

mobileRouter.post(
  '/deliveries/:orderId/picked-up',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireSalesPerm(req, 'WRITE');
    const body = parse(z.object({ notes: z.string().trim().max(500).optional().nullable() }), req.body ?? {});
    await markPickedUp(companyId, req.params.orderId, { id: req.user!.id, name: req.user!.name }, body.notes ?? null);
    await audit(req, 'mobile.delivery.picked_up', 'sales_order', req.params.orderId, { companyId });
    res.json({ ok: true });
  }),
);

mobileRouter.post(
  '/deliveries/:orderId/not-received',
  requireAuth,
  ah(async (req, res) => {
    const { companyId } = await requireSalesPerm(req, 'WRITE');
    const body = parse(z.object({ notes: z.string().trim().max(500).optional().nullable() }), req.body ?? {});
    const result = await updateOrderStatus({
      companyId,
      orderId: req.params.orderId,
      toStatus: 'NOT_RECEIVED',
      notes: body.notes ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    await audit(req, 'mobile.delivery.not_received', 'sales_order', req.params.orderId, { companyId });
    res.json({ ok: true, order: { id: result.order.id, status: result.order.status } });
  }),
);
