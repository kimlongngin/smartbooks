import type { Request } from 'express';
import type { Prisma } from '@dataflow/database';
import { hasCompanyRole, type CompanyRole } from '@dataflow/shared';
import { prisma, HttpError } from './core';
import { resolveMemberModulePermission, type ModulePermissionLevel, type MemberModulePermissions } from './entitlements';
import { normalizePhone } from './salesInboxEngine';
import { isAdmin } from '../middleware/auth';
import type { ActiveCompanyContext } from '../middleware/company';

// ───────────────────────── Constants ─────────────────────────

export const LEAD_STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED', 'DISQUALIFIED'] as const;
export const LEAD_SOURCES = ['MANUAL', 'FACEBOOK', 'MESSENGER', 'WEBSITE', 'SMART_FORM', 'REFERRAL', 'IMPORT', 'SALES_INBOX', 'WALK_IN', 'PHONE'] as const;
export const STAGE_KINDS = ['OPEN', 'WON', 'LOST'] as const;
export const STAGE_REQUIREMENTS = ['NONE', 'QUOTATION', 'OUTCOME', 'LOSS_REASON'] as const;
export const ACTIVITY_TYPES = ['NOTE', 'CALL', 'MEETING', 'EMAIL', 'MESSAGE'] as const; // user-loggable
export const TASK_TYPES = ['FOLLOW_UP', 'CALL', 'QUOTATION_FOLLOW_UP', 'PAYMENT_COLLECTION', 'SERVICE_FOLLOW_UP', 'OTHER'] as const;
export const TASK_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'] as const;

/** Default pipeline. Companies with crm APPROVE / company ADMIN can rename, reorder and re-weight it. */
export const DEFAULT_STAGES: { name: string; nameKm: string; probabilityPct: number; kind: 'OPEN' | 'WON' | 'LOST'; requirement: (typeof STAGE_REQUIREMENTS)[number] }[] = [
  { name: 'New', nameKm: 'ថ្មី', probabilityPct: 10, kind: 'OPEN', requirement: 'NONE' },
  { name: 'Contacted', nameKm: 'បានទាក់ទង', probabilityPct: 20, kind: 'OPEN', requirement: 'NONE' },
  { name: 'Qualified', nameKm: 'មានសក្តានុពល', probabilityPct: 40, kind: 'OPEN', requirement: 'NONE' },
  { name: 'Quotation', nameKm: 'សម្រង់តម្លៃ', probabilityPct: 60, kind: 'OPEN', requirement: 'QUOTATION' },
  { name: 'Negotiation', nameKm: 'ចរចា', probabilityPct: 80, kind: 'OPEN', requirement: 'NONE' },
  { name: 'Won', nameKm: 'ទទួលបាន', probabilityPct: 100, kind: 'WON', requirement: 'OUTCOME' },
  { name: 'Lost', nameKm: 'បាត់បង់', probabilityPct: 0, kind: 'LOST', requirement: 'LOSS_REASON' },
];

const PERM_RANK: Record<ModulePermissionLevel, number> = { NONE: 0, READ: 1, WRITE: 2, APPROVE: 3 };
const round2 = (n: number) => Math.round(n * 100) / 100;

export function normalizeEmail(email?: string | null): string | null {
  const e = (email ?? '').trim().toLowerCase();
  return e.includes('@') ? e : null;
}
export { normalizePhone };

// ───────────────────────── Viewer & record scope ─────────────────────────

export interface CrmViewer {
  companyId: string;
  userId: string;
  userName: string;
  companyRole: CompanyRole | null;
  isPlatformAdmin: boolean;
  level: ModulePermissionLevel;
  /** Teams where the viewer is LEAD or MANAGER: they see and reassign those teams' records. */
  ledTeamIds: string[];
  seesAll: boolean;
  canSeeFinancials: boolean;
  canExport: boolean;
  canConfigure: boolean;
}

export async function loadCrmViewer(req: Request, ctx: ActiveCompanyContext): Promise<CrmViewer> {
  const platformAdmin = isAdmin(req);
  const [member, ledTeams] = await Promise.all([
    prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: ctx.id, userId: req.user!.id } },
      select: { role: true, modulePermissions: true, seatClass: true },
    }),
    prisma.salesTeamMember.findMany({
      where: { companyId: ctx.id, userId: req.user!.id, isActive: true, role: { in: ['LEAD', 'MANAGER'] }, team: { isActive: true } },
      select: { teamId: true },
    }),
  ]);
  const role = (member?.role as CompanyRole | undefined) ?? ctx.role;
  const level = resolveMemberModulePermission(role, member?.modulePermissions, 'crm', platformAdmin, member?.seatClass);
  const finance = resolveMemberModulePermission(role, member?.modulePermissions, 'accounting_finance', platformAdmin, member?.seatClass);
  const companyAdmin = platformAdmin || hasCompanyRole(role, 'ADMIN');
  const seesAll = companyAdmin || level === 'APPROVE';
  const perms = (member?.modulePermissions && typeof member.modulePermissions === 'object' ? member.modulePermissions : {}) as MemberModulePermissions;
  return {
    companyId: ctx.id,
    userId: req.user!.id,
    userName: req.user!.name,
    companyRole: role,
    isPlatformAdmin: platformAdmin,
    level,
    ledTeamIds: ledTeams.map((t) => t.teamId),
    seesAll,
    canSeeFinancials: seesAll || PERM_RANK[finance] >= PERM_RANK.READ,
    canExport: companyAdmin || perms.canExportData === true,
    canConfigure: seesAll,
  };
}

export function assertCrmLevel(v: CrmViewer, min: ModulePermissionLevel, what = 'this action') {
  if (v.isPlatformAdmin || hasCompanyRole(v.companyRole, 'ADMIN')) return;
  if (PERM_RANK[v.level] < PERM_RANK[min]) throw new HttpError(403, `Smart CRM ${min} permission is required for ${what}.`);
}

/** Owner/team scope for leads, opportunities and tasks. Managers (APPROVE) and company admins see everything. */
export function ownerScope(v: CrmViewer): { OR?: { ownerUserId?: string; teamId?: { in: string[] } }[] } {
  if (v.seesAll) return {};
  const or: { ownerUserId?: string; teamId?: { in: string[] } }[] = [{ ownerUserId: v.userId }];
  if (v.ledTeamIds.length) or.push({ teamId: { in: v.ledTeamIds } });
  return { OR: or };
}

export function inScope(v: CrmViewer, rec: { ownerUserId: string | null; teamId: string | null }) {
  return v.seesAll || rec.ownerUserId === v.userId || (rec.teamId !== null && v.ledTeamIds.includes(rec.teamId));
}

/** Can the viewer reassign a record (to someone else)? */
export function canReassign(v: CrmViewer, rec: { teamId: string | null }) {
  return v.seesAll || (rec.teamId !== null && v.ledTeamIds.includes(rec.teamId));
}

/** Customers: owned / team, plus any customer the viewer works through a lead, opportunity or task. */
export async function customerScope(v: CrmViewer): Promise<Prisma.CustomerWhereInput> {
  if (v.seesAll) return {};
  const scope = ownerScope(v);
  const [leads, opps, tasks] = await Promise.all([
    prisma.crmLead.findMany({ where: { companyId: v.companyId, customerId: { not: null }, ...scope }, select: { customerId: true }, take: 2000 }),
    prisma.crmOpportunity.findMany({ where: { companyId: v.companyId, customerId: { not: null }, ...scope }, select: { customerId: true }, take: 2000 }),
    prisma.crmTask.findMany({ where: { companyId: v.companyId, customerId: { not: null }, ...scope }, select: { customerId: true }, take: 2000 }),
  ]);
  const ids = [...new Set([...leads, ...opps, ...tasks].map((r) => r.customerId!))];
  return { OR: [...(scope.OR ?? []), ...(ids.length ? [{ id: { in: ids } }] : [])] };
}

export async function assertCustomerVisible(v: CrmViewer, customerId: string) {
  const c = await prisma.customer.findFirst({ where: { id: customerId, companyId: v.companyId, AND: [await customerScope(v)] } });
  if (!c) throw new HttpError(404, 'Customer not found');
  return c;
}

/** The assignee must be an active business-seat member of this company with CRM WRITE (an "authorized sales employee"). */
export async function resolveAssignee(companyId: string, userId: string) {
  const m = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId } },
    include: { user: { select: { id: true, name: true } } },
  });
  if (!m || m.status !== 'ACTIVE' || m.seatClass !== 'BUSINESS') throw new HttpError(400, 'The assignee must be an active member of this company.');
  const level = resolveMemberModulePermission(m.role, m.modulePermissions, 'crm', false, m.seatClass);
  if (PERM_RANK[level] < PERM_RANK.WRITE) throw new HttpError(400, `${m.user.name} does not have Smart CRM access. Grant it in Company Members first.`);
  return { userId: m.user.id, userName: m.user.name };
}

/**
 * Routes a new lead inside a Sales Team (same teams and routing modes as the Sales Inbox):
 * ROUND_ROBIN bumps the team cursor atomically, LEAST_BUSY picks the seller with the fewest open leads, MANUAL leaves it in the team pool.
 */
export async function routeToTeam(companyId: string, teamId: string): Promise<{ userId: string; userName: string } | null> {
  const team = await prisma.salesTeam.findFirst({
    where: { id: teamId, companyId, isActive: true },
    include: { members: { where: { isActive: true, role: { in: ['SELLER', 'LEAD'] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
  });
  if (!team) throw new HttpError(400, 'Sales team not found');
  if (team.routingMode === 'MANUAL' || !team.members.length) return null;
  const eligible: { userId: string; userName: string }[] = [];
  for (const m of team.members) {
    try {
      eligible.push(await resolveAssignee(companyId, m.userId));
    } catch {
      /* member without CRM access or inactive: skipped */
    }
  }
  if (!eligible.length) return null;
  if (team.routingMode === 'LEAST_BUSY') {
    const loads = await prisma.crmLead.groupBy({
      by: ['ownerUserId'],
      where: { companyId, ownerUserId: { in: eligible.map((e) => e.userId) }, status: { in: ['NEW', 'CONTACTED'] } },
      _count: { _all: true },
    });
    const load = new Map(loads.map((l) => [l.ownerUserId, l._count._all]));
    return eligible.reduce((best, m) => ((load.get(m.userId) ?? 0) < (load.get(best.userId) ?? 0) ? m : best), eligible[0]);
  }
  const [{ rr_cursor }] = await prisma.$queryRaw<{ rr_cursor: number }[]>`
    UPDATE "app"."sales_teams" SET "rr_cursor" = "rr_cursor" + 1 WHERE "id" = ${team.id}::uuid RETURNING "rr_cursor"`;
  return eligible[(rr_cursor - 1) % eligible.length];
}

// ───────────────────────── Pipeline stages ─────────────────────────

export async function ensureDefaultStages(companyId: string) {
  const count = await prisma.crmPipelineStage.count({ where: { companyId } });
  if (count > 0) return;
  await prisma.crmPipelineStage.createMany({
    data: DEFAULT_STAGES.map((s, i) => ({ companyId, ...s, sortOrder: i })),
    skipDuplicates: true,
  });
}

export async function listStages(companyId: string) {
  await ensureDefaultStages(companyId);
  return prisma.crmPipelineStage.findMany({ where: { companyId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
}

// ───────────────────────── Activities ─────────────────────────

export async function logActivity(data: {
  companyId: string;
  type: string;
  body?: string;
  customerId?: string | null;
  leadId?: string | null;
  opportunityId?: string | null;
  meta?: Record<string, unknown>;
  actor?: { id: string; name: string } | null;
  occurredAt?: Date;
  tx?: Prisma.TransactionClient;
}) {
  const db = data.tx ?? prisma;
  return db.crmActivity.create({
    data: {
      companyId: data.companyId,
      type: data.type,
      body: data.body ?? '',
      customerId: data.customerId ?? null,
      leadId: data.leadId ?? null,
      opportunityId: data.opportunityId ?? null,
      meta: (data.meta ?? {}) as Prisma.InputJsonValue,
      actorId: data.actor?.id ?? null,
      actorName: data.actor?.name ?? null,
      occurredAt: data.occurredAt ?? new Date(),
    },
  });
}

// ───────────────────────── Duplicate matching ─────────────────────────

/** Existing (non-merged) customer with the same normalised phone or email. */
export async function matchCustomer(companyId: string, phone?: string | null, email?: string | null) {
  const p = normalizePhone(phone);
  const e = normalizeEmail(email);
  if (!p && !e) return null;
  return prisma.customer.findFirst({
    where: { companyId, status: { not: 'MERGED' }, OR: [...(p ? [{ phoneNormalized: p }] : []), ...(e ? [{ emailNormalized: e }] : [])] },
    orderBy: { createdAt: 'asc' },
  });
}

/** Open lead (NEW/CONTACTED/QUALIFIED, not yet converted) with the same phone or email. */
export async function matchOpenLead(companyId: string, phone?: string | null, email?: string | null, excludeId?: string) {
  const p = normalizePhone(phone);
  const e = normalizeEmail(email);
  if (!p && !e) return null;
  return prisma.crmLead.findFirst({
    where: {
      companyId,
      status: { in: ['NEW', 'CONTACTED', 'QUALIFIED'] },
      opportunityId: null,
      ...(excludeId ? { id: { not: excludeId } } : {}),
      OR: [...(p ? [{ phoneNormalized: p }] : []), ...(e ? [{ emailNormalized: e }] : [])],
    },
    orderBy: { createdAt: 'asc' },
  });
}

/** Groups of active customers that share a phone, an email, or an exact (case-insensitive) name. */
export async function findDuplicateGroups(companyId: string, where: Prisma.CustomerWhereInput = {}) {
  const customers = await prisma.customer.findMany({
    where: { companyId, status: { not: 'MERGED' }, AND: [where] },
    select: { id: true, name: true, phone: true, email: true, phoneNormalized: true, emailNormalized: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
    take: 5000,
  });
  const groups = new Map<string, typeof customers>();
  for (const c of customers) {
    const keys = [
      c.phoneNormalized ? `phone:${c.phoneNormalized}` : null,
      c.emailNormalized ? `email:${c.emailNormalized}` : null,
      c.name.trim() ? `name:${c.name.trim().toLowerCase()}` : null,
    ].filter(Boolean) as string[];
    for (const k of keys) groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const seen = new Set<string>();
  const out: { reason: string; value: string; customers: typeof customers }[] = [];
  for (const [k, list] of groups) {
    if (list.length < 2) continue;
    const sig = list.map((c) => c.id).sort().join(',');
    if (seen.has(sig)) continue;
    seen.add(sig);
    const [reason, ...rest] = k.split(':');
    out.push({ reason: reason.toUpperCase(), value: rest.join(':'), customers: list });
  }
  return out;
}

/**
 * Controlled merge: re-links every relationship and transaction reference from `sourceId` to `targetId`, then marks the
 * source MERGED. Nothing is deleted and no amounts, invoices or journal entries are changed.
 */
export async function mergeCustomers(companyId: string, targetId: string, sourceId: string, actor: { id: string; name: string }) {
  if (targetId === sourceId) throw new HttpError(400, 'Choose two different customers to merge.');
  return prisma.$transaction(async (tx) => {
    const [target, source] = await Promise.all([
      tx.customer.findFirst({ where: { id: targetId, companyId } }),
      tx.customer.findFirst({ where: { id: sourceId, companyId } }),
    ]);
    if (!target || !source) throw new HttpError(404, 'Customer not found');
    if (target.status === 'MERGED' || source.status === 'MERGED') throw new HttpError(409, 'One of these customers was already merged.');

    const moved = {
      orders: (await tx.salesOrder.updateMany({ where: { companyId, customerId: sourceId }, data: { customerId: targetId } })).count,
      leads: (await tx.crmLead.updateMany({ where: { companyId, customerId: sourceId }, data: { customerId: targetId } })).count,
      opportunities: (await tx.crmOpportunity.updateMany({ where: { companyId, customerId: sourceId }, data: { customerId: targetId } })).count,
      quotations: (await tx.crmQuotation.updateMany({ where: { companyId, customerId: sourceId }, data: { customerId: targetId } })).count,
      tasks: (await tx.crmTask.updateMany({ where: { companyId, customerId: sourceId }, data: { customerId: targetId } })).count,
      activities: (await tx.crmActivity.updateMany({ where: { companyId, customerId: sourceId }, data: { customerId: targetId } })).count,
      contacts: (await tx.crmContact.updateMany({ where: { companyId, customerId: sourceId }, data: { customerId: targetId } })).count,
    };

    // Fill gaps on the surviving record only (never overwrite what is already there).
    const tags = [...new Set([...(Array.isArray(target.tags) ? (target.tags as string[]) : []), ...(Array.isArray(source.tags) ? (source.tags as string[]) : [])])];
    await tx.customer.update({
      where: { id: targetId },
      data: {
        phone: target.phone ?? source.phone,
        phoneNormalized: target.phoneNormalized ?? source.phoneNormalized,
        email: target.email ?? source.email,
        emailNormalized: target.emailNormalized ?? source.emailNormalized,
        address: target.address ?? source.address,
        nameKm: target.nameKm ?? source.nameKm,
        ownerUserId: target.ownerUserId ?? source.ownerUserId,
        ownerUserName: target.ownerUserId ? target.ownerUserName : source.ownerUserName,
        tags,
      },
    });
    await tx.customer.update({ where: { id: sourceId }, data: { status: 'MERGED', mergedIntoId: targetId } });
    await logActivity({
      tx,
      companyId,
      type: 'MERGE',
      customerId: targetId,
      body: `Merged duplicate customer "${source.name}" into this profile.`,
      meta: { sourceId, sourceName: source.name, moved },
      actor,
    });
    return moved;
  });
}

// ───────────────────────── Customer 360° ─────────────────────────

const ACTIVE_ORDER = (o: { status: string }) => o.status !== 'CANCELLED' && o.status !== 'REFUNDED';

export async function customerSummary(companyId: string, customerId: string) {
  const orders = await prisma.salesOrder.findMany({
    where: { companyId, customerId },
    select: { id: true, grandTotal: true, paidAmount: true, status: true, orderDate: true, currency: true },
  });
  const active = orders.filter(ACTIVE_ORDER);
  const lifetime = round2(active.reduce((s, o) => s + o.grandTotal, 0));
  const paid = round2(active.reduce((s, o) => s + o.paidAmount, 0));
  const outstanding = round2(active.reduce((s, o) => s + Math.max(0, o.grandTotal - o.paidAmount), 0));
  const last = active.reduce<Date | null>((m, o) => (!m || o.orderDate > m ? o.orderDate : m), null);
  return {
    ordersCount: active.length,
    lifetimePurchases: lifetime,
    paidTotal: paid,
    outstandingBalance: outstanding,
    averageOrderValue: active.length ? round2(lifetime / active.length) : 0,
    lastPurchaseAt: last,
    openInvoices: active.filter((o) => o.grandTotal - o.paidAmount > 0.009).length,
  };
}

export interface TimelineItem {
  id: string;
  kind: 'ACTIVITY' | 'ORDER' | 'PAYMENT' | 'INVOICE' | 'CONVERSATION';
  type: string;
  at: Date;
  title: string;
  body?: string;
  actorName?: string | null;
  amount?: number | null;
  ref?: { type: string; id: string } | null;
}

/** Unified relationship history, composed from the source tables at read time. */
export async function customerTimeline(companyId: string, customer: { id: string; phoneNormalized: string | null }, showFinancials: boolean, limit = 120) {
  const [activities, orders, conversations] = await Promise.all([
    prisma.crmActivity.findMany({ where: { companyId, customerId: customer.id }, orderBy: { occurredAt: 'desc' }, take: limit }),
    prisma.salesOrder.findMany({
      where: { companyId, customerId: customer.id },
      orderBy: { orderDate: 'desc' },
      take: limit,
      include: { payments: { select: { id: true, amount: true, method: true, status: true, createdAt: true } } },
    }),
    customer.phoneNormalized
      ? prisma.salesConversation.findMany({ where: { companyId, customerKey: `phone:${customer.phoneNormalized}` }, orderBy: { lastMessageAt: 'desc' }, take: 30 })
      : Promise.resolve([]),
  ]);
  const invoiceIds = orders.map((o) => o.invoiceDocumentId).filter(Boolean) as string[];
  const invoices = invoiceIds.length
    ? await prisma.generatedDocument.findMany({ where: { companyId, id: { in: invoiceIds } }, select: { id: true, documentNumber: true, issuedAt: true, createdAt: true, totalAmount: true, sourceId: true } })
    : [];

  const items: TimelineItem[] = [];
  for (const a of activities) {
    items.push({ id: `a:${a.id}`, kind: 'ACTIVITY', type: a.type, at: a.occurredAt, title: a.type.replace(/_/g, ' '), body: a.body, actorName: a.actorName, ref: a.opportunityId ? { type: 'opportunity', id: a.opportunityId } : a.leadId ? { type: 'lead', id: a.leadId } : null });
  }
  for (const o of orders) {
    items.push({ id: `o:${o.id}`, kind: 'ORDER', type: o.status, at: o.orderDate, title: `Order ${o.orderNumber} · ${o.status.toLowerCase()}`, body: `${o.channel} · ${o.sellerName ?? ''}`.trim(), amount: showFinancials ? o.grandTotal : null, ref: { type: 'order', id: o.id } });
    for (const p of o.payments) {
      items.push({ id: `p:${p.id}`, kind: 'PAYMENT', type: p.status, at: p.createdAt, title: `Payment ${p.status.toLowerCase()} · ${o.orderNumber}`, body: p.method, amount: showFinancials ? p.amount : null, ref: { type: 'order', id: o.id } });
    }
  }
  for (const d of invoices) {
    items.push({ id: `i:${d.id}`, kind: 'INVOICE', type: 'ISSUED', at: d.issuedAt ?? d.createdAt, title: `Invoice ${d.documentNumber} issued`, amount: showFinancials ? d.totalAmount : null, ref: { type: 'document', id: d.id } });
  }
  for (const c of conversations) {
    items.push({ id: `c:${c.id}`, kind: 'CONVERSATION', type: c.status, at: c.lastMessageAt, title: `${c.channel.replace(/_/g, ' ').toLowerCase()} conversation · ${c.status.toLowerCase()}`, body: c.lastPreview, actorName: c.assignedUserName, ref: { type: 'conversation', id: c.id } });
  }
  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}

// ───────────────────────── Overview KPIs ─────────────────────────

export async function crmOverview(v: CrmViewer, filter: { from: Date; to: Date; ownerUserId?: string; teamId?: string }) {
  const companyId = v.companyId;
  const scope = ownerScope(v);
  const narrow = { ...(filter.ownerUserId ? { ownerUserId: filter.ownerUserId } : {}), ...(filter.teamId ? { teamId: filter.teamId } : {}) };
  const range = { gte: filter.from, lte: filter.to };
  const now = new Date();

  const stages = await listStages(companyId);
  const openStageIds = stages.filter((s) => s.kind === 'OPEN').map((s) => s.id);

  const [leads, openOpps, wonOpps, lostCount, tasksOpen, tasksOverdue, contacted] = await Promise.all([
    prisma.crmLead.findMany({ where: { companyId, createdAt: range, ...scope, ...narrow }, select: { status: true, source: true, opportunityId: true, ownerUserId: true, ownerUserName: true } }),
    prisma.crmOpportunity.findMany({ where: { companyId, stageId: { in: openStageIds }, ...scope, ...narrow }, select: { value: true, stageId: true, ownerUserId: true, stage: { select: { probabilityPct: true } } } }),
    prisma.crmOpportunity.findMany({ where: { companyId, wonAt: range, ...scope, ...narrow }, select: { value: true, orderId: true, ownerUserId: true, ownerUserName: true } }),
    prisma.crmOpportunity.count({ where: { companyId, lostAt: range, ...scope, ...narrow } }),
    prisma.crmTask.count({ where: { companyId, status: 'OPEN', ...scope, ...narrow } }),
    prisma.crmTask.count({ where: { companyId, status: 'OPEN', dueAt: { lt: now }, ...scope, ...narrow } }),
    prisma.crmLead.findMany({ where: { companyId, firstContactedAt: range, ...scope, ...narrow }, select: { createdAt: true, firstContactedAt: true } }),
  ]);

  const orderIds = wonOpps.map((o) => o.orderId).filter(Boolean) as string[];
  const attributedOrders = orderIds.length
    ? await prisma.salesOrder.findMany({ where: { companyId, id: { in: orderIds } }, select: { grandTotal: true, paidAmount: true, status: true, invoiceDocumentId: true } })
    : [];
  const activeAttributed = attributedOrders.filter(ACTIVE_ORDER);

  const converted = leads.filter((l) => l.opportunityId).length;
  const bySource = new Map<string, { leads: number; converted: number }>();
  const byStatus: Record<string, number> = { NEW: 0, CONTACTED: 0, QUALIFIED: 0, DISQUALIFIED: 0 };
  for (const l of leads) {
    byStatus[l.status] = (byStatus[l.status] ?? 0) + 1;
    const s = bySource.get(l.source) ?? { leads: 0, converted: 0 };
    s.leads++;
    if (l.opportunityId) s.converted++;
    bySource.set(l.source, s);
  }

  const byStage = stages.map((s) => {
    const list = openOpps.filter((o) => o.stageId === s.id);
    return { stageId: s.id, name: s.name, nameKm: s.nameKm, kind: s.kind, count: list.length, value: round2(list.reduce((a, o) => a + o.value, 0)) };
  });

  // Salesperson performance (in viewer scope)
  const people = new Map<string, { userId: string; name: string; leads: number; converted: number; won: number; wonValue: number }>();
  const person = (id: string | null, name: string | null) => {
    const key = id ?? 'unassigned';
    if (!people.has(key)) people.set(key, { userId: key, name: name ?? 'Unassigned', leads: 0, converted: 0, won: 0, wonValue: 0 });
    return people.get(key)!;
  };
  for (const l of leads) {
    const p = person(l.ownerUserId, l.ownerUserName);
    p.leads++;
    if (l.opportunityId) p.converted++;
  }
  for (const o of wonOpps) {
    const p = person(o.ownerUserId, o.ownerUserName);
    p.won++;
    p.wonValue = round2(p.wonValue + o.value);
  }

  const responseMins = contacted.filter((l) => l.firstContactedAt).map((l) => (l.firstContactedAt!.getTime() - l.createdAt.getTime()) / 60000);
  const wonCount = wonOpps.length;

  return {
    range: { from: filter.from, to: filter.to },
    leads: {
      created: leads.length,
      converted,
      conversionRatePct: leads.length ? round2((converted / leads.length) * 100) : null,
      byStatus,
      bySource: [...bySource.entries()].map(([source, s]) => ({ source, ...s })).sort((a, b) => b.leads - a.leads),
      avgFirstResponseMinutes: responseMins.length ? Math.round(responseMins.reduce((a, b) => a + b, 0) / responseMins.length) : null,
    },
    pipeline: {
      openCount: openOpps.length,
      openValue: round2(openOpps.reduce((a, o) => a + o.value, 0)),
      weightedValue: round2(openOpps.reduce((a, o) => a + (o.value * o.stage.probabilityPct) / 100, 0)),
      byStage,
    },
    outcomes: {
      wonCount,
      wonValue: round2(wonOpps.reduce((a, o) => a + o.value, 0)),
      lostCount,
      winRatePct: wonCount + lostCount ? round2((wonCount / (wonCount + lostCount)) * 100) : null,
    },
    // Orders that came from won opportunities. Order value ≠ recognised revenue (see Accounting).
    attributedSales: v.canSeeFinancials
      ? {
          ordersCount: activeAttributed.length,
          orderValue: round2(activeAttributed.reduce((a, o) => a + o.grandTotal, 0)),
          invoicedValue: round2(activeAttributed.filter((o) => o.invoiceDocumentId).reduce((a, o) => a + o.grandTotal, 0)),
          cashCollected: round2(activeAttributed.reduce((a, o) => a + o.paidAmount, 0)),
        }
      : null,
    tasks: { open: tasksOpen, overdue: tasksOverdue },
    salespeople: [...people.values()].sort((a, b) => b.wonValue - a.wonValue || b.leads - a.leads),
    formulas: {
      conversionRatePct: 'leads created in range that converted to an opportunity ÷ leads created in range × 100',
      openValue: 'Σ value of opportunities in OPEN stages (not revenue)',
      weightedValue: 'Σ value × stage probability ÷ 100 over OPEN opportunities',
      winRatePct: 'won ÷ (won + lost) for opportunities closed in range × 100',
      orderValue: 'Σ grand total of non-cancelled orders linked to opportunities won in range',
      cashCollected: 'Σ paid amount of those orders',
      avgFirstResponseMinutes: 'mean(first contacted − created) of leads first contacted in range',
    },
  };
}
