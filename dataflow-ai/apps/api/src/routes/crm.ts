import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma as P } from '@dataflow/database';
import { prisma, ah, parse, HttpError, audit, notFound } from '../lib/core';
import { requireAuth, isAdmin } from '../middleware/auth';
import { resolveActiveCompany } from '../middleware/company';
import { assertModuleEntitlement, assertUserModuleAccess } from '../lib/entitlements';
import { computeOrderTotals } from '../lib/salesDiscountEngine';
import { createSalesOrder } from '../lib/salesOrderService';
import { ensureWorkspaceDocumentPresets, nextDocumentNumber } from '../lib/documentStudioEngine';
import { ensureDefaultCompanyUoms, listCompanyUoms, normalizeLeadInterestItems } from '../lib/uomLeadInterestService';
import { markWon } from '../lib/salesInboxEngine';
import { createQuotation, issueQuotationDocument, makeSaleFromQuotation } from '../lib/quotationService';
import { PAYMENT_METHODS } from '../lib/posCheckoutService';
import { resolveSaleVatRate } from '../lib/taxMode';
import {
  ACTIVITY_TYPES,
  LEAD_SOURCES,
  LEAD_STATUSES,
  STAGE_KINDS,
  STAGE_REQUIREMENTS,
  TASK_PRIORITIES,
  TASK_TYPES,
  assertCrmLevel,
  assertCustomerVisible,
  canReassign,
  crmOverview,
  customerScope,
  customerSummary,
  customerTimeline,
  findDuplicateGroups,
  inScope,
  listStages,
  loadCrmViewer,
  logActivity,
  matchCustomer,
  matchOpenLead,
  mergeCustomers,
  normalizeEmail,
  normalizePhone,
  ownerScope,
  resolveAssignee,
  routeToTeam,
  type CrmViewer,
} from '../lib/crmEngine';

/**
 * AutoBooks Smart CRM. Relationship records only: orders, invoices and payments stay in Sales & Commerce and are joined in
 * at read time. Mounted behind requireModuleGuard('crm') (subscription + member permission, READ on GET / WRITE otherwise).
 */
export const crmRouter = Router();
crmRouter.use(requireAuth);

async function ctx(req: Request) {
  const company = (await resolveActiveCompany(req, { required: true }))!;
  const viewer = await loadCrmViewer(req, company);
  return { company, viewer, actor: { id: req.user!.id, name: req.user!.name } };
}

const optStr = (max: number) => z.string().trim().max(max).optional().nullable();
const isoDate = z.coerce.date().optional().nullable();
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Hides money fields from members without financial permission. */
function maskSummary<T extends Record<string, unknown>>(v: CrmViewer, summary: T) {
  if (v.canSeeFinancials) return { ...summary, financialsHidden: false };
  return { ordersCount: summary.ordersCount, lastPurchaseAt: summary.lastPurchaseAt, lifetimePurchases: null, paidTotal: null, outstandingBalance: null, averageOrderValue: null, openInvoices: null, financialsHidden: true };
}

async function findLead(v: CrmViewer, id: string) {
  const lead = await prisma.crmLead.findFirst({ where: { id, companyId: v.companyId } });
  if (!lead || !inScope(v, lead)) throw notFound('Lead');
  return lead;
}
async function findOpportunity(v: CrmViewer, id: string) {
  const opp = await prisma.crmOpportunity.findFirst({ where: { id, companyId: v.companyId }, include: { stage: true } });
  if (!opp || !inScope(v, opp)) throw notFound('Opportunity');
  return opp;
}
async function findQuotation(v: CrmViewer, id: string) {
  const q = await prisma.crmQuotation.findFirst({ where: { id, companyId: v.companyId }, include: { opportunity: { include: { stage: true } } } });
  if (!q || !inScope(v, q.opportunity)) throw notFound('Quotation');
  return q;
}

/** Owner for a new record: explicit (needs reassign rights unless it is yourself) → team routing → the creator. */
async function pickOwner(v: CrmViewer, opts: { ownerUserId?: string | null; teamId?: string | null; system?: boolean }) {
  if (opts.teamId) {
    const team = await prisma.salesTeam.findFirst({ where: { id: opts.teamId, companyId: v.companyId, isActive: true } });
    if (!team) throw new HttpError(400, 'Sales team not found');
  }
  if (opts.ownerUserId) {
    if (opts.ownerUserId !== v.userId && !canReassign(v, { teamId: opts.teamId ?? null })) {
      throw new HttpError(403, 'Only a sales manager or the team lead can assign records to someone else.');
    }
    const a = await resolveAssignee(v.companyId, opts.ownerUserId);
    return { ownerUserId: a.userId, ownerUserName: a.userName, teamId: opts.teamId ?? null, reason: 'MANUAL' };
  }
  if (opts.teamId) {
    const routed = await routeToTeam(v.companyId, opts.teamId);
    return { ownerUserId: routed?.userId ?? null, ownerUserName: routed?.userName ?? null, teamId: opts.teamId, reason: routed ? 'TEAM_ROUTING' : 'TEAM_POOL' };
  }
  if (opts.system) return { ownerUserId: null, ownerUserName: null, teamId: null, reason: 'UNASSIGNED' };
  return { ownerUserId: v.userId, ownerUserName: v.userName, teamId: null, reason: 'CREATOR' };
}

// ───────────────────────── Context ─────────────────────────

crmRouter.get(
  '/me',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    const [stages, teams, members] = await Promise.all([
      listStages(company.id),
      prisma.salesTeam.findMany({ where: { companyId: company.id, isActive: true }, orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, routingMode: true } }),
      prisma.companyMember.findMany({
        where: { companyId: company.id, status: 'ACTIVE', seatClass: 'BUSINESS' },
        include: { user: { select: { id: true, name: true } } },
        orderBy: { joinedAt: 'asc' },
      }),
    ]);
    const { resolveMemberModulePermission } = await import('../lib/entitlements');
    const assignable = members
      .filter((m) => ['WRITE', 'APPROVE'].includes(resolveMemberModulePermission(m.role, m.modulePermissions, 'crm', false, m.seatClass)))
      .map((m) => ({ userId: m.user.id, name: m.user.name }));
    res.json({
      viewer: {
        userId: viewer.userId,
        level: viewer.level,
        seesAll: viewer.seesAll,
        ledTeamIds: viewer.ledTeamIds,
        canSeeFinancials: viewer.canSeeFinancials,
        canExport: viewer.canExport,
        canConfigure: viewer.canConfigure,
        canWrite: viewer.seesAll || viewer.level === 'WRITE' || viewer.level === 'APPROVE',
      },
      stages,
      teams,
      assignable,
      constants: { leadStatuses: LEAD_STATUSES, leadSources: LEAD_SOURCES, taskTypes: TASK_TYPES, taskPriorities: TASK_PRIORITIES, activityTypes: ACTIVITY_TYPES },
    });
  }),
);

crmRouter.get(
  '/overview',
  ah(async (req, res) => {
    const { viewer } = await ctx(req);
    const q = parse(
      z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional(), ownerUserId: z.string().uuid().optional(), teamId: z.string().uuid().optional() }),
      req.query,
    );
    const to = q.to ?? new Date();
    const from = q.from ?? new Date(to.getTime() - 30 * 86400_000);
    if (from > to) throw new HttpError(400, '"from" must be before "to"');
    res.json(await crmOverview(viewer, { from, to, ownerUserId: q.ownerUserId, teamId: q.teamId }));
  }),
);

// ───────────────────────── Customers (existing customers table, extended) ─────────────────────────

const customerBody = z.object({
  name: z.string().trim().min(1).max(160),
  nameKm: optStr(160),
  partyType: z.enum(['INDIVIDUAL', 'BUSINESS']).default('INDIVIDUAL'),
  customerType: z.enum(['RETAIL', 'WHOLESALE', 'CORPORATE']).default('RETAIL'),
  phone: optStr(60),
  email: optStr(160),
  address: optStr(300),
  notes: optStr(1000),
  leadSource: z.enum(LEAD_SOURCES).optional().nullable(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  preferredLanguage: z.enum(['en', 'km']).optional().nullable(),
  preferredChannel: z.enum(['PHONE', 'MESSENGER', 'TELEGRAM', 'EMAIL', 'IN_PERSON']).optional().nullable(),
  consentMarketing: z.boolean().optional(),
  creditTermsDays: z.number().int().min(0).max(365).optional().nullable(),
  creditLimit: z.number().min(0).max(100_000_000).optional().nullable(),
  ownerUserId: z.string().uuid().optional().nullable(),
  teamId: z.string().uuid().optional().nullable(),
});

crmRouter.get(
  '/customers',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    const q = parse(
      z.object({
        q: z.string().trim().max(120).optional(),
        status: z.enum(['ACTIVE', 'INACTIVE', 'MERGED', 'ALL']).default('ACTIVE'),
        ownerUserId: z.string().uuid().optional(),
        tag: z.string().trim().max(40).optional(),
        take: z.coerce.number().int().min(1).max(500).default(200),
      }),
      req.query,
    );
    const phone = q.q ? normalizePhone(q.q) : null;
    const where: P.CustomerWhereInput = {
      companyId: company.id,
      ...(q.status === 'ALL' ? {} : { status: q.status }),
      ...(q.ownerUserId ? { ownerUserId: q.ownerUserId } : {}),
      ...(q.tag ? { tags: { array_contains: [q.tag] } } : {}),
      AND: [
        await customerScope(viewer),
        q.q
          ? {
              OR: [
                { name: { contains: q.q, mode: 'insensitive' } },
                { nameKm: { contains: q.q } },
                { email: { contains: q.q, mode: 'insensitive' } },
                ...(phone ? [{ phoneNormalized: { contains: phone } }] : []),
              ],
            }
          : {},
      ],
    };
    const customers = await prisma.customer.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: q.take,
      include: { orders: { select: { grandTotal: true, paidAmount: true, status: true, orderDate: true } } },
    });
    res.json({
      items: customers.map(({ orders, ...c }) => {
        const active = orders.filter((o) => o.status !== 'CANCELLED' && o.status !== 'REFUNDED');
        const last = active.reduce<Date | null>((m, o) => (!m || o.orderDate > m ? o.orderDate : m), null);
        return {
          ...c,
          ordersCount: active.length,
          lastPurchaseAt: last,
          lifetimePurchases: viewer.canSeeFinancials ? round2(active.reduce((s, o) => s + o.grandTotal, 0)) : null,
          outstandingBalance: viewer.canSeeFinancials ? round2(active.reduce((s, o) => s + Math.max(0, o.grandTotal - o.paidAmount), 0)) : null,
        };
      }),
      financialsHidden: !viewer.canSeeFinancials,
    });
  }),
);

crmRouter.post(
  '/customers',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'creating customers');
    const body = parse(customerBody.extend({ allowDuplicate: z.boolean().default(false) }), req.body);
    const existing = await matchCustomer(company.id, body.phone, body.email);
    if (existing && !body.allowDuplicate) {
      return res.status(409).json({ error: `A customer with this phone or email already exists: ${existing.name}.`, details: { duplicateOf: { id: existing.id, name: existing.name } } });
    }
    const owner = await pickOwner(viewer, { ownerUserId: body.ownerUserId, teamId: body.teamId });
    const { allowDuplicate: _a, ownerUserId: _o, teamId: _t, tags, consentMarketing, ...rest } = body;
    const customer = await prisma.customer.create({
      data: {
        ...rest,
        companyId: company.id,
        phoneNormalized: normalizePhone(body.phone),
        emailNormalized: normalizeEmail(body.email),
        tags: tags ?? [],
        consentMarketing: consentMarketing ?? false,
        consentUpdatedAt: consentMarketing !== undefined ? new Date() : null,
        ownerUserId: owner.ownerUserId,
        ownerUserName: owner.ownerUserName,
        teamId: owner.teamId,
        sourceSystem: 'CRM',
      },
    });
    await logActivity({ companyId: company.id, type: 'SYSTEM', customerId: customer.id, body: 'Customer profile created in Smart CRM.', actor });
    await audit(req, 'crm.customer_create', 'customer', customer.id, { companyId: company.id });
    res.status(201).json({ customer });
  }),
);

crmRouter.get(
  '/customers/duplicates',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    assertCrmLevel(viewer, 'APPROVE', 'reviewing duplicate customers');
    res.json({ groups: await findDuplicateGroups(company.id) });
  }),
);

crmRouter.get(
  '/customers/export.csv',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    if (!viewer.canExport) throw new HttpError(403, 'Exporting customers needs the "export data" permission. Ask your company admin.');
    const customers = await prisma.customer.findMany({ where: { companyId: company.id, status: { not: 'MERGED' }, AND: [await customerScope(viewer)] }, orderBy: { name: 'asc' }, take: 20000 });
    const esc = (v: unknown) => {
      let s = v === null || v === undefined ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection
      return `"${s.replace(/"/g, '""')}"`;
    };
    const cols = ['name', 'nameKm', 'partyType', 'customerType', 'phone', 'email', 'address', 'leadSource', 'ownerUserName', 'preferredLanguage', 'consentMarketing', 'createdAt'] as const;
    const lines = [cols.join(','), ...customers.map((c) => cols.map((k) => esc(c[k] instanceof Date ? (c[k] as Date).toISOString() : c[k])).join(','))];
    await audit(req, 'crm.customer_export', 'customer', null, { companyId: company.id, rows: customers.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="crm-customers.csv"');
    res.send('﻿' + lines.join('\r\n'));
  }),
);

crmRouter.get(
  '/customers/:id',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    const customer = await assertCustomerVisible(viewer, req.params.id);
    const scope = ownerScope(viewer);
    const [contacts, summary, leads, opportunities, quotations, tasks, timeline] = await Promise.all([
      prisma.crmContact.findMany({ where: { companyId: company.id, customerId: customer.id }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] }),
      customerSummary(company.id, customer.id),
      prisma.crmLead.findMany({ where: { companyId: company.id, customerId: customer.id, ...scope }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.crmOpportunity.findMany({ where: { companyId: company.id, customerId: customer.id, ...scope }, orderBy: { createdAt: 'desc' }, take: 50, include: { stage: true } }),
      prisma.crmQuotation.findMany({ where: { companyId: company.id, customerId: customer.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.crmTask.findMany({ where: { companyId: company.id, customerId: customer.id, status: 'OPEN', ...scope }, orderBy: { dueAt: 'asc' }, take: 50 }),
      customerTimeline(company.id, customer, viewer.canSeeFinancials),
    ]);
    const mergedInto = customer.mergedIntoId ? await prisma.customer.findFirst({ where: { id: customer.mergedIntoId, companyId: company.id }, select: { id: true, name: true } }) : null;
    res.json({
      customer,
      mergedInto,
      contacts,
      summary: maskSummary(viewer, summary),
      leads,
      opportunities,
      quotations: viewer.canSeeFinancials ? quotations : quotations.map((qq) => ({ ...qq, subtotal: null, taxAmount: null, grandTotal: null })),
      tasks,
      timeline,
      canReassign: canReassign(viewer, customer),
    });
  }),
);

crmRouter.patch(
  '/customers/:id',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'editing customers');
    const customer = await assertCustomerVisible(viewer, req.params.id);
    if (customer.status === 'MERGED') throw new HttpError(409, 'This customer was merged into another profile and is read-only.');
    const body = parse(customerBody.partial().extend({ status: z.enum(['ACTIVE', 'INACTIVE']).optional() }), req.body);
    const data: P.CustomerUpdateInput = {};
    const { ownerUserId, teamId, tags, consentMarketing, phone, email, ...rest } = body;
    Object.assign(data, rest);
    if (phone !== undefined) Object.assign(data, { phone, phoneNormalized: normalizePhone(phone) });
    if (email !== undefined) Object.assign(data, { email, emailNormalized: normalizeEmail(email) });
    if (tags !== undefined) data.tags = tags;
    if (consentMarketing !== undefined && consentMarketing !== customer.consentMarketing) {
      Object.assign(data, { consentMarketing, consentUpdatedAt: new Date() });
      await logActivity({ companyId: company.id, type: 'SYSTEM', customerId: customer.id, body: consentMarketing ? 'Marketing consent given.' : 'Marketing consent withdrawn.', actor });
    }
    if (ownerUserId !== undefined || teamId !== undefined) {
      if (!canReassign(viewer, customer) && !(teamId === undefined && ownerUserId === viewer.userId && !customer.ownerUserId)) {
        throw new HttpError(403, 'Only a sales manager or the team lead can reassign this customer.');
      }
      const a = ownerUserId ? await resolveAssignee(company.id, ownerUserId) : null;
      Object.assign(data, { ownerUserId: a?.userId ?? null, ownerUserName: a?.userName ?? null, ...(teamId !== undefined ? { teamId } : {}) });
      await logActivity({ companyId: company.id, type: 'ASSIGNMENT', customerId: customer.id, body: a ? `Owner set to ${a.userName}.` : 'Owner removed.', actor });
    }
    const updated = await prisma.customer.update({ where: { id: customer.id }, data });
    await audit(req, 'crm.customer_update', 'customer', customer.id, { companyId: company.id, fields: Object.keys(body) });
    res.json({ customer: updated });
  }),
);

crmRouter.post(
  '/customers/:id/merge',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'APPROVE', 'merging customers');
    const body = parse(z.object({ sourceId: z.string().uuid() }), req.body);
    const moved = await mergeCustomers(company.id, req.params.id, body.sourceId, actor);
    await audit(req, 'crm.customer_merge', 'customer', req.params.id, { companyId: company.id, sourceId: body.sourceId, moved });
    res.json({ ok: true, moved });
  }),
);

crmRouter.post(
  '/customers/:id/contacts',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'adding contacts');
    const customer = await assertCustomerVisible(viewer, req.params.id);
    const body = parse(z.object({ name: z.string().trim().min(1).max(160), nameKm: optStr(160), jobTitle: optStr(120), phone: optStr(60), email: optStr(160), isPrimary: z.boolean().default(false), notes: optStr(500) }), req.body);
    const contact = await prisma.$transaction(async (tx) => {
      if (body.isPrimary) await tx.crmContact.updateMany({ where: { companyId: company.id, customerId: customer.id }, data: { isPrimary: false } });
      return tx.crmContact.create({ data: { ...body, companyId: company.id, customerId: customer.id } });
    });
    res.status(201).json({ contact });
  }),
);

crmRouter.patch(
  '/customers/:id/contacts/:contactId',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'editing contacts');
    const customer = await assertCustomerVisible(viewer, req.params.id);
    const existing = await prisma.crmContact.findFirst({ where: { id: req.params.contactId, companyId: company.id, customerId: customer.id } });
    if (!existing) throw notFound('Contact');
    const body = parse(z.object({ name: z.string().trim().min(1).max(160), nameKm: optStr(160), jobTitle: optStr(120), phone: optStr(60), email: optStr(160), isPrimary: z.boolean(), notes: optStr(500) }).partial(), req.body);
    const contact = await prisma.$transaction(async (tx) => {
      if (body.isPrimary) await tx.crmContact.updateMany({ where: { companyId: company.id, customerId: customer.id, id: { not: existing.id } }, data: { isPrimary: false } });
      return tx.crmContact.update({ where: { id: existing.id }, data: body });
    });
    res.json({ contact });
  }),
);

const activityBody = z.object({ type: z.enum(ACTIVITY_TYPES), body: z.string().trim().min(1).max(4000), occurredAt: isoDate });

crmRouter.post(
  '/customers/:id/activities',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'logging activities');
    const customer = await assertCustomerVisible(viewer, req.params.id);
    const body = parse(activityBody, req.body);
    const activity = await logActivity({ companyId: company.id, type: body.type, body: body.body, customerId: customer.id, actor, occurredAt: body.occurredAt ?? undefined });
    res.status(201).json({ activity });
  }),
);

// ───────────────────────── Leads ─────────────────────────

const leadInterestItemSchema = z.object({
  productId: z.string().uuid().optional().nullable(),
  variantLabel: optStr(120),
  customDescription: optStr(300),
  quantity: z.coerce.number().positive().max(1e6),
  uomCode: z.string().trim().min(1).max(32).default('pcs'),
  estimatedUnitPrice: z.coerce.number().min(0).max(1e9).optional().nullable(),
  currency: z.enum(['USD', 'KHR']).optional(),
  notes: optStr(300),
});

const leadBody = z.object({
  name: z.string().trim().min(1).max(160),
  nameKm: optStr(160),
  companyName: optStr(160),
  phone: optStr(60),
  email: optStr(160),
  source: z.enum(LEAD_SOURCES).default('MANUAL'),
  sourceRef: optStr(200),
  sourceCampaign: optStr(160),
  interest: optStr(500),
  interestItems: z.array(leadInterestItemSchema).max(50).optional(),
  productId: z.string().uuid().optional().nullable(),
  estimatedValue: z.number().min(0).max(1e9).optional().nullable(),
  manualEstimate: z.boolean().optional(),
  currency: z.enum(['USD', 'KHR']).default('USD'),
  consentMarketing: z.boolean().default(false),
  preferredLanguage: z.enum(['en', 'km']).optional().nullable(),
  notes: optStr(2000),
  ownerUserId: z.string().uuid().optional().nullable(),
  teamId: z.string().uuid().optional().nullable(),
});
type LeadInput = z.infer<typeof leadBody>;

/**
 * Creates a lead with duplicate handling. Replays of the same (source, sourceRef) — webhooks, imports, double clicks —
 * return the existing lead. A matching customer is linked (never duplicated); a matching open lead blocks unless allowed.
 */
async function createLead(v: CrmViewer, actor: { id: string; name: string }, input: LeadInput, opts: { allowDuplicate: boolean; system?: boolean; conversationId?: string | null }) {
  const companyId = v.companyId;
  if (input.sourceRef) {
    const replay = await prisma.crmLead.findUnique({ where: { companyId_source_sourceRef: { companyId, source: input.source, sourceRef: input.sourceRef } } });
    if (replay) return { lead: replay, created: false as const, reason: 'REPLAY' as const };
  }
  if (input.productId) {
    const p = await prisma.product.findFirst({ where: { id: input.productId, companyId }, select: { id: true } });
    if (!p) throw new HttpError(400, 'Product not found');
  }
  const dup = await matchOpenLead(companyId, input.phone, input.email);
  if (dup && !opts.allowDuplicate) return { lead: dup, created: false as const, reason: 'DUPLICATE' as const };
  const customer = await matchCustomer(companyId, input.phone, input.email);
  const owner = await pickOwner(v, { ownerUserId: input.ownerUserId, teamId: input.teamId, system: opts.system });
  const { ownerUserId: _o, teamId: _t, interestItems: rawItems, manualEstimate, ...rest } = input;
  const normalized = rawItems?.length ? await normalizeLeadInterestItems(companyId, rawItems, input.currency) : { items: [], calculatedTotal: 0 };
  const isManual = Boolean(manualEstimate);
  const resolvedEstimate =
    !isManual && normalized.items.length > 0
      ? normalized.calculatedTotal
      : input.estimatedValue ?? (normalized.items.length > 0 ? normalized.calculatedTotal : null);

  try {
    const lead = await prisma.crmLead.create({
      data: {
        ...rest,
        companyId,
        estimatedValue: resolvedEstimate,
        manualEstimate: isManual,
        phoneNormalized: normalizePhone(input.phone),
        emailNormalized: normalizeEmail(input.email),
        customerId: customer?.id ?? null,
        conversationId: opts.conversationId ?? null,
        ownerUserId: owner.ownerUserId,
        ownerUserName: owner.ownerUserName,
        teamId: owner.teamId,
        assignedAt: owner.ownerUserId ? new Date() : null,
        createdById: actor.id,
        createdByName: actor.name,
        ...(normalized.items.length
          ? {
              interestItems: {
                create: normalized.items.map((it) => ({
                  companyId: it.companyId,
                  productId: it.productId,
                  variantLabel: it.variantLabel,
                  customDescription: it.customDescription,
                  quantity: it.quantity,
                  uomCode: it.uomCode,
                  conversionFactor: it.conversionFactor,
                  estimatedUnitPrice: it.estimatedUnitPrice,
                  lineTotal: it.lineTotal,
                  currency: it.currency,
                  notes: it.notes,
                  sortOrder: it.sortOrder,
                })),
              },
            }
          : {}),
      },
      include: {
        interestItems: {
          orderBy: { sortOrder: 'asc' },
          include: { product: { select: { id: true, sku: true, name: true, nameKm: true, unit: true, sellingPrice: true, currency: true } } },
        },
      },
    });
    await logActivity({
      companyId,
      type: 'SYSTEM',
      leadId: lead.id,
      customerId: lead.customerId,
      body: `Lead captured from ${input.source.replace(/_/g, ' ').toLowerCase()}${customer ? ` (matched existing customer ${customer.name})` : ''}.${owner.ownerUserName ? ` Assigned to ${owner.ownerUserName} (${owner.reason.toLowerCase().replace(/_/g, ' ')}).` : ''}`,
      meta: { assignment: owner.reason },
      actor,
    });
    return { lead, created: true as const, reason: null, matchedCustomer: customer ? { id: customer.id, name: customer.name } : null };
  } catch (e) {
    // Concurrent replay of the same source reference
    if ((e as { code?: string }).code === 'P2002' && input.sourceRef) {
      const replay = await prisma.crmLead.findUnique({ where: { companyId_source_sourceRef: { companyId, source: input.source, sourceRef: input.sourceRef } } });
      if (replay) return { lead: replay, created: false as const, reason: 'REPLAY' as const };
    }
    throw e;
  }
}

crmRouter.get(
  '/leads',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    const q = parse(
      z.object({
        status: z.string().optional(),
        source: z.string().optional(),
        q: z.string().trim().max(120).optional(),
        ownerUserId: z.string().optional(),
        take: z.coerce.number().int().min(1).max(500).default(200),
      }),
      req.query,
    );
    const statuses = q.status ? q.status.split(',').filter((s) => (LEAD_STATUSES as readonly string[]).includes(s)) : [];
    const phone = q.q ? normalizePhone(q.q) : null;
    const items = await prisma.crmLead.findMany({
      where: {
        companyId: company.id,
        ...ownerScope(viewer),
        ...(statuses.length ? { status: { in: statuses } } : {}),
        ...(q.source ? { source: q.source } : {}),
        ...(q.ownerUserId === 'unassigned' ? { ownerUserId: null } : q.ownerUserId ? { ownerUserId: q.ownerUserId } : {}),
        ...(q.q
          ? { AND: [{ OR: [{ name: { contains: q.q, mode: 'insensitive' as const } }, { companyName: { contains: q.q, mode: 'insensitive' as const } }, { email: { contains: q.q, mode: 'insensitive' as const } }, ...(phone ? [{ phoneNormalized: { contains: phone } }] : [])] }] }
          : {}),
      },
      include: {
        interestItems: {
          orderBy: { sortOrder: 'asc' },
          include: { product: { select: { id: true, sku: true, name: true, nameKm: true, unit: true, sellingPrice: true, currency: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: q.take,
    });
    const counts = await prisma.crmLead.groupBy({ by: ['status'], where: { companyId: company.id, ...ownerScope(viewer) }, _count: { _all: true } });
    res.json({ items, counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) });
  }),
);

crmRouter.post(
  '/leads',
  ah(async (req, res) => {
    const { viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'creating leads');
    const body = parse(leadBody.extend({ allowDuplicate: z.boolean().default(false) }), req.body);
    const { allowDuplicate, ...input } = body;
    const r = await createLead(viewer, actor, input, { allowDuplicate });
    if (r.reason === 'DUPLICATE') {
      return res.status(409).json({ error: `An open lead with this phone or email already exists: ${r.lead.name}.`, details: { duplicateOf: { id: r.lead.id, name: r.lead.name, visible: inScope(viewer, r.lead) } } });
    }
    if (r.created) await audit(req, 'crm.lead_create', 'crm_lead', r.lead.id, { companyId: viewer.companyId, source: input.source });
    res.status(r.created ? 201 : 200).json({ lead: r.lead, created: r.created, replay: r.reason === 'REPLAY', matchedCustomer: r.created ? r.matchedCustomer : null });
  }),
);

crmRouter.post(
  '/leads/import',
  ah(async (req, res) => {
    const { viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'importing leads');
    const body = parse(
      z.object({
        teamId: z.string().uuid().optional().nullable(),
        rows: z
          .array(
            z.object({
              name: z.string().trim().max(160).optional().nullable(),
              nameKm: optStr(160),
              companyName: optStr(160),
              phone: optStr(60),
              email: optStr(160),
              interest: optStr(500),
              estimatedValue: z.coerce.number().min(0).optional().nullable(),
              sourceRef: optStr(200),
              sourceCampaign: optStr(160),
            }),
          )
          .min(1)
          .max(1000),
      }),
      req.body,
    );
    const result = { created: 0, replays: 0, duplicates: 0, skipped: 0, errors: [] as { row: number; error: string }[] };
    for (const [i, row] of body.rows.entries()) {
      if (!row.name?.trim()) {
        result.skipped++;
        result.errors.push({ row: i + 1, error: 'Name is required' });
        continue;
      }
      try {
        const r = await createLead(
          viewer,
          actor,
          { ...row, name: row.name.trim(), source: 'IMPORT', currency: 'USD', consentMarketing: false, teamId: body.teamId ?? null, ownerUserId: null },
          { allowDuplicate: false, system: !body.teamId },
        );
        if (r.created) result.created++;
        else if (r.reason === 'REPLAY') result.replays++;
        else result.duplicates++;
      } catch (e) {
        result.errors.push({ row: i + 1, error: e instanceof Error ? e.message : 'Failed' });
      }
    }
    await audit(req, 'crm.lead_import', 'crm_lead', null, { companyId: viewer.companyId, ...result, errors: result.errors.length });
    res.json(result);
  }),
);

/** Sales Inbox conversation (Facebook / Messenger / Telegram …) → lead. Idempotent per conversation; nothing is sent to the platform. */
crmRouter.post(
  '/leads/from-conversation/:conversationId',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'creating leads');
    await assertUserModuleAccess(req, company, 'sales_commerce', 'READ');
    const conv = await prisma.salesConversation.findFirst({ where: { id: req.params.conversationId, companyId: company.id } });
    if (!conv) throw notFound('Conversation');
    if (!viewer.seesAll && conv.assignedUserId !== viewer.userId && !(conv.teamId && viewer.ledTeamIds.includes(conv.teamId))) throw notFound('Conversation');
    const body = parse(z.object({ interest: optStr(500), estimatedValue: z.number().min(0).optional().nullable() }), req.body ?? {});
    const source = conv.channel.startsWith('FACEBOOK') ? (conv.channel === 'FACEBOOK_MESSENGER' ? 'MESSENGER' : 'FACEBOOK') : 'SALES_INBOX';
    // Keep the conversation owner as lead owner when they have CRM access; else the person converting it.
    let ownerUserId: string | null = viewer.userId;
    if (conv.assignedUserId && conv.assignedUserId !== viewer.userId) {
      ownerUserId = await resolveAssignee(company.id, conv.assignedUserId).then((a) => a.userId, () => viewer.userId);
    }
    const r = await createLead(
      { ...viewer, seesAll: true }, // owner choice above is already authorised by conversation visibility
      actor,
      {
        name: conv.customerName,
        phone: conv.customerPhone,
        source,
        sourceRef: `conversation:${conv.id}`,
        interest: body.interest ?? (conv.lastPreview || null),
        productId: conv.productId,
        estimatedValue: body.estimatedValue ?? null,
        currency: 'USD',
        consentMarketing: false,
        ownerUserId,
        teamId: conv.teamId,
      },
      { allowDuplicate: true, conversationId: conv.id },
    );
    res.status(r.created ? 201 : 200).json({ lead: r.lead, created: r.created });
  }),
);

crmRouter.get(
  '/leads/:id',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    const lead = await findLead(viewer, req.params.id);
    const [activities, customer, opportunity, tasks, possibleCustomer, interestItems] = await Promise.all([
      prisma.crmActivity.findMany({ where: { companyId: company.id, leadId: lead.id }, orderBy: { occurredAt: 'desc' }, take: 100 }),
      lead.customerId ? prisma.customer.findFirst({ where: { id: lead.customerId, companyId: company.id }, select: { id: true, name: true, nameKm: true, phone: true } }) : null,
      lead.opportunityId ? prisma.crmOpportunity.findFirst({ where: { id: lead.opportunityId, companyId: company.id }, include: { stage: true } }) : null,
      prisma.crmTask.findMany({ where: { companyId: company.id, leadId: lead.id }, orderBy: { dueAt: 'asc' } }),
      lead.customerId ? null : matchCustomer(company.id, lead.phone, lead.email),
      prisma.crmLeadInterestItem.findMany({
        where: { companyId: company.id, leadId: lead.id },
        orderBy: { sortOrder: 'asc' },
        include: { product: { select: { id: true, sku: true, name: true, nameKm: true, unit: true, sellingPrice: true, currency: true } } },
      }),
    ]);
    res.json({
      lead: { ...lead, interestItems },
      activities,
      customer,
      opportunity,
      tasks,
      possibleCustomer: possibleCustomer ? { id: possibleCustomer.id, name: possibleCustomer.name } : null,
      canReassign: canReassign(viewer, lead),
    });
  }),
);

crmRouter.patch(
  '/leads/:id',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'updating leads');
    const lead = await findLead(viewer, req.params.id);
    const body = parse(
      leadBody
        .omit({ source: true, sourceRef: true, ownerUserId: true, teamId: true })
        .partial()
        .extend({ status: z.enum(LEAD_STATUSES).optional(), disqualifyReason: optStr(300) }),
      req.body,
    );
    const { status, phone, email, interestItems: rawItems, manualEstimate, ...rest } = body;
    const data: P.CrmLeadUpdateInput = { ...rest };
    if (manualEstimate !== undefined) data.manualEstimate = manualEstimate;
    if (phone !== undefined) Object.assign(data, { phone, phoneNormalized: normalizePhone(phone) });
    if (email !== undefined) Object.assign(data, { email, emailNormalized: normalizeEmail(email) });
    if (status && status !== lead.status) {
      if (lead.opportunityId && status === 'DISQUALIFIED') throw new HttpError(409, 'This lead already became an opportunity. Mark the opportunity as Lost instead.');
      if (status === 'DISQUALIFIED' && !(body.disqualifyReason ?? lead.disqualifyReason)) throw new HttpError(400, 'Give a reason to disqualify this lead.');
      data.status = status;
      if (status !== 'NEW' && !lead.firstContactedAt) data.firstContactedAt = new Date();
      if (status === 'QUALIFIED') data.qualifiedAt = new Date();
      await logActivity({ companyId: company.id, type: 'STATUS_CHANGE', leadId: lead.id, customerId: lead.customerId, body: `${lead.status} → ${status}${status === 'DISQUALIFIED' ? `: ${body.disqualifyReason ?? lead.disqualifyReason}` : ''}`, meta: { from: lead.status, to: status }, actor });
    }

    const normalized = rawItems !== undefined ? await normalizeLeadInterestItems(company.id, rawItems, body.currency ?? lead.currency) : null;
    const isManual = manualEstimate !== undefined ? manualEstimate : lead.manualEstimate;
    if (normalized && !isManual && normalized.items.length > 0) {
      data.estimatedValue = normalized.calculatedTotal;
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (normalized) {
        await tx.crmLeadInterestItem.deleteMany({ where: { companyId: company.id, leadId: lead.id } });
        if (normalized.items.length > 0) {
          await tx.crmLeadInterestItem.createMany({
            data: normalized.items.map((it) => ({
              companyId: it.companyId,
              leadId: lead.id,
              productId: it.productId,
              variantLabel: it.variantLabel,
              customDescription: it.customDescription,
              quantity: it.quantity,
              uomCode: it.uomCode,
              conversionFactor: it.conversionFactor,
              estimatedUnitPrice: it.estimatedUnitPrice,
              lineTotal: it.lineTotal,
              currency: it.currency,
              notes: it.notes,
              sortOrder: it.sortOrder,
            })),
          });
        }
      }
      return tx.crmLead.update({
        where: { id: lead.id },
        data,
        include: {
          interestItems: {
            orderBy: { sortOrder: 'asc' },
            include: { product: { select: { id: true, sku: true, name: true, nameKm: true, unit: true, sellingPrice: true, currency: true } } },
          },
        },
      });
    });
    res.json({ lead: updated });
  }),
);

crmRouter.post(
  '/leads/:id/assign',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'assigning leads');
    const lead = await prisma.crmLead.findFirst({ where: { id: req.params.id, companyId: company.id } });
    // Unassigned leads in a team pool can be claimed by that team's members; otherwise reassignment needs manager rights.
    if (!lead) throw notFound('Lead');
    const body = parse(z.object({ ownerUserId: z.string().uuid().nullable(), teamId: z.string().uuid().optional().nullable() }), req.body);
    const isClaim = !lead.ownerUserId && body.ownerUserId === viewer.userId && body.teamId === undefined;
    if (!isClaim) {
      if (!inScope(viewer, lead) || !canReassign(viewer, lead)) throw lead && inScope(viewer, lead) ? new HttpError(403, 'Only a sales manager or the team lead can reassign this lead.') : notFound('Lead');
      if (body.teamId && !viewer.seesAll && !viewer.ledTeamIds.includes(body.teamId)) throw new HttpError(403, 'You can only move leads into teams you lead.');
    } else if (!viewer.seesAll) {
      const member = lead.teamId ? await prisma.salesTeamMember.findFirst({ where: { companyId: company.id, teamId: lead.teamId, userId: viewer.userId, isActive: true } }) : null;
      if (!member) throw notFound('Lead');
    }
    const a = body.ownerUserId ? await resolveAssignee(company.id, body.ownerUserId) : null;
    const updated = await prisma.crmLead.update({
      where: { id: lead.id },
      data: { ownerUserId: a?.userId ?? null, ownerUserName: a?.userName ?? null, assignedAt: a ? new Date() : null, ...(body.teamId !== undefined ? { teamId: body.teamId } : {}) },
    });
    await logActivity({ companyId: company.id, type: 'ASSIGNMENT', leadId: lead.id, customerId: lead.customerId, body: a ? `${isClaim ? 'Claimed by' : 'Assigned to'} ${a.userName}.` : 'Unassigned.', meta: { from: lead.ownerUserId, to: a?.userId ?? null }, actor });
    await audit(req, 'crm.lead_assign', 'crm_lead', lead.id, { companyId: company.id, to: a?.userId ?? null });
    res.json({ lead: updated });
  }),
);

crmRouter.post(
  '/leads/:id/activities',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'logging activities');
    const lead = await findLead(viewer, req.params.id);
    const body = parse(activityBody, req.body);
    const activity = await logActivity({ companyId: company.id, type: body.type, body: body.body, leadId: lead.id, customerId: lead.customerId, actor, occurredAt: body.occurredAt ?? undefined });
    if (!lead.firstContactedAt && ['CALL', 'MEETING', 'EMAIL', 'MESSAGE'].includes(body.type)) {
      await prisma.crmLead.update({ where: { id: lead.id }, data: { firstContactedAt: activity.occurredAt, ...(lead.status === 'NEW' ? { status: 'CONTACTED' } : {}) } });
    }
    res.status(201).json({ activity });
  }),
);

/** Qualified lead → opportunity (+ customer profile). Creates no order. Idempotent: a lead converts once. */
crmRouter.post(
  '/leads/:id/convert',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'converting leads');
    const lead = await findLead(viewer, req.params.id);
    if (lead.opportunityId) {
      const existing = await prisma.crmOpportunity.findFirst({ where: { id: lead.opportunityId, companyId: company.id }, include: { stage: true } });
      if (existing) return res.json({ opportunity: existing, customerId: existing.customerId, created: false });
    }
    if (lead.status === 'DISQUALIFIED') throw new HttpError(409, 'A disqualified lead cannot be converted. Reopen it first.');
    const body = parse(
      z.object({
        title: z.string().trim().min(1).max(200).optional(),
        value: z.number().min(0).max(1e9).optional(),
        expectedCloseDate: isoDate,
        customerId: z.string().uuid().optional().nullable(), // link to this existing customer instead of the matched/new one
        stageId: z.string().uuid().optional(),
      }),
      req.body ?? {},
    );
    const stages = await listStages(company.id);
    const openStages = stages.filter((s) => s.kind === 'OPEN');
    const stage = body.stageId ? openStages.find((s) => s.id === body.stageId) : (openStages.find((s) => s.name === 'Qualified') ?? openStages[0]);
    if (!stage) throw new HttpError(400, 'Choose an open pipeline stage.');

    const result = await prisma.$transaction(async (tx) => {
      // Lock the lead row so two clicks cannot create two opportunities.
      await tx.$queryRaw`SELECT id FROM "app"."crm_leads" WHERE id = ${lead.id}::uuid FOR UPDATE`;
      const fresh = await tx.crmLead.findUniqueOrThrow({ where: { id: lead.id } });
      if (fresh.opportunityId) return { opportunityId: fresh.opportunityId, customerId: fresh.customerId, created: false };

      let customerId = body.customerId ?? fresh.customerId;
      if (body.customerId) {
        const c = await tx.customer.findFirst({ where: { id: body.customerId, companyId: company.id, status: { not: 'MERGED' } } });
        if (!c) throw new HttpError(400, 'Customer not found');
      }
      if (!customerId) {
        const c = await tx.customer.create({
          data: {
            companyId: company.id,
            name: fresh.companyName || fresh.name,
            nameKm: fresh.companyName ? null : fresh.nameKm, // a business lead's Khmer name belongs to the contact person
            partyType: fresh.companyName ? 'BUSINESS' : 'INDIVIDUAL',
            phone: fresh.phone,
            phoneNormalized: fresh.phoneNormalized,
            email: fresh.email,
            emailNormalized: fresh.emailNormalized,
            leadSource: fresh.source,
            ownerUserId: fresh.ownerUserId,
            ownerUserName: fresh.ownerUserName,
            teamId: fresh.teamId,
            preferredLanguage: fresh.preferredLanguage,
            consentMarketing: fresh.consentMarketing,
            consentUpdatedAt: fresh.consentMarketing ? new Date() : null,
            sourceSystem: 'CRM_LEAD',
            sourceRef: fresh.id,
          },
        });
        customerId = c.id;
        if (fresh.companyName) {
          await tx.crmContact.create({ data: { companyId: company.id, customerId: c.id, name: fresh.name, nameKm: fresh.nameKm, phone: fresh.phone, email: fresh.email, isPrimary: true } });
        }
      }
      const opp = await tx.crmOpportunity.create({
        data: {
          companyId: company.id,
          title: body.title ?? (fresh.interest ? `${fresh.companyName || fresh.name} — ${fresh.interest}`.slice(0, 200) : `${fresh.companyName || fresh.name} opportunity`),
          customerId,
          leadId: fresh.id,
          stageId: stage.id,
          probabilityPct: stage.probabilityPct,
          value: body.value ?? fresh.estimatedValue ?? 0,
          currency: fresh.currency,
          expectedCloseDate: body.expectedCloseDate ?? null,
          ownerUserId: fresh.ownerUserId ?? viewer.userId,
          ownerUserName: fresh.ownerUserName ?? viewer.userName,
          teamId: fresh.teamId,
          source: fresh.source,
          sourceCampaign: fresh.sourceCampaign,
          products: fresh.productId ? [{ productId: fresh.productId, name: fresh.interest ?? 'Product', quantity: 1, unitPrice: fresh.estimatedValue ?? 0 }] : [],
          createdById: actor.id,
          createdByName: actor.name,
        },
      });
      await tx.crmLead.update({
        where: { id: fresh.id },
        data: { opportunityId: opp.id, customerId, status: 'QUALIFIED', qualifiedAt: fresh.qualifiedAt ?? new Date(), firstContactedAt: fresh.firstContactedAt ?? new Date() },
      });
      await tx.crmActivity.updateMany({ where: { companyId: company.id, leadId: fresh.id, customerId: null }, data: { customerId } });
      await logActivity({ tx, companyId: company.id, type: 'STAGE_CHANGE', leadId: fresh.id, opportunityId: opp.id, customerId, body: `Lead converted to opportunity at stage "${stage.name}".`, meta: { to: stage.id }, actor });
      return { opportunityId: opp.id, customerId, created: true };
    });
    const opportunity = await prisma.crmOpportunity.findUniqueOrThrow({ where: { id: result.opportunityId }, include: { stage: true } });
    if (result.created) await audit(req, 'crm.lead_convert', 'crm_lead', lead.id, { companyId: company.id, opportunityId: opportunity.id });
    res.status(result.created ? 201 : 200).json({ opportunity, customerId: result.customerId, created: result.created });
  }),
);

// ───────────────────────── Pipeline & opportunities ─────────────────────────

crmRouter.get(
  '/pipeline',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    const q = parse(z.object({ ownerUserId: z.string().uuid().optional(), teamId: z.string().uuid().optional(), closedDays: z.coerce.number().int().min(0).max(365).default(30) }), req.query);
    const stages = await listStages(company.id);
    const since = new Date(Date.now() - q.closedDays * 86400_000);
    const opps = await prisma.crmOpportunity.findMany({
      where: {
        companyId: company.id,
        ...ownerScope(viewer),
        ...(q.ownerUserId ? { ownerUserId: q.ownerUserId } : {}),
        ...(q.teamId ? { teamId: q.teamId } : {}),
        OR: [{ stage: { kind: 'OPEN' } }, { wonAt: { gte: since } }, { lostAt: { gte: since } }],
      },
      orderBy: [{ updatedAt: 'desc' }],
      take: 1000,
    });
    const customerIds = [...new Set(opps.map((o) => o.customerId).filter(Boolean) as string[])];
    const customers = customerIds.length ? await prisma.customer.findMany({ where: { companyId: company.id, id: { in: customerIds } }, select: { id: true, name: true, nameKm: true } }) : [];
    const cmap = new Map(customers.map((c) => [c.id, c]));
    res.json({
      stages: stages.map((s) => {
        const list = opps.filter((o) => o.stageId === s.id);
        return { ...s, count: list.length, value: round2(list.reduce((a, o) => a + o.value, 0)) };
      }),
      opportunities: opps.map((o) => ({ ...o, customer: o.customerId ? (cmap.get(o.customerId) ?? null) : null, canReassign: canReassign(viewer, o) })),
    });
  }),
);

crmRouter.put(
  '/pipeline/stages',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    if (!viewer.canConfigure) throw new HttpError(403, 'Only a sales manager or company admin can configure the pipeline.');
    const body = parse(
      z.object({
        stages: z
          .array(
            z.object({
              id: z.string().uuid().optional(),
              name: z.string().trim().min(1).max(60),
              nameKm: optStr(60),
              probabilityPct: z.number().int().min(0).max(100),
              kind: z.enum(STAGE_KINDS),
              requirement: z.enum(STAGE_REQUIREMENTS).default('NONE'),
            }),
          )
          .min(3)
          .max(15),
      }),
      req.body,
    );
    const kinds = body.stages.map((s) => s.kind);
    if (!kinds.includes('OPEN') || kinds.filter((k) => k === 'WON').length !== 1 || kinds.filter((k) => k === 'LOST').length !== 1) {
      throw new HttpError(400, 'The pipeline needs at least one open stage, exactly one Won stage and exactly one Lost stage.');
    }
    const names = body.stages.map((s) => s.name.toLowerCase());
    if (new Set(names).size !== names.length) throw new HttpError(400, 'Stage names must be unique.');
    const current = await listStages(company.id);
    const keepIds = new Set(body.stages.map((s) => s.id).filter(Boolean));
    for (const id of keepIds) if (!current.some((c) => c.id === id)) throw new HttpError(400, 'Unknown stage in the list.');
    const removed = current.filter((c) => !keepIds.has(c.id));
    if (removed.length) {
      const inUse = await prisma.crmOpportunity.groupBy({ by: ['stageId'], where: { companyId: company.id, stageId: { in: removed.map((r) => r.id) } }, _count: { _all: true } });
      if (inUse.length) {
        const n = current.find((c) => c.id === inUse[0].stageId)?.name;
        throw new HttpError(409, `Stage "${n}" still has opportunities. Move them to another stage before removing it.`);
      }
    }
    await prisma.$transaction(async (tx) => {
      // Free names first so renames/swaps don't collide with the unique (company, name) index.
      for (const c of current) await tx.crmPipelineStage.update({ where: { id: c.id }, data: { name: `__tmp_${c.id}` } });
      for (const r of removed) await tx.crmPipelineStage.update({ where: { id: r.id }, data: { isActive: false, name: `${r.name} (removed ${r.id.slice(0, 8)})` } });
      for (const [i, s] of body.stages.entries()) {
        const data = { name: s.name, nameKm: s.nameKm ?? null, probabilityPct: s.probabilityPct, kind: s.kind, requirement: s.requirement, sortOrder: i, isActive: true };
        if (s.id) await tx.crmPipelineStage.update({ where: { id: s.id }, data });
        else await tx.crmPipelineStage.create({ data: { ...data, companyId: company.id } });
      }
    });
    await audit(req, 'crm.pipeline_configure', 'crm_pipeline', null, { companyId: company.id, stages: body.stages.map((s) => s.name) });
    res.json({ stages: await listStages(company.id) });
  }),
);

const productLine = z.object({ productId: z.string().uuid().optional().nullable(), name: z.string().trim().min(1).max(160), quantity: z.number().int().min(1).max(100000), unitPrice: z.number().min(0).max(1e9) });

crmRouter.post(
  '/opportunities',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'creating opportunities');
    const body = parse(
      z.object({
        title: z.string().trim().min(1).max(200),
        customerId: z.string().uuid(),
        stageId: z.string().uuid().optional(),
        value: z.number().min(0).max(1e9).default(0),
        currency: z.enum(['USD', 'KHR']).default('USD'),
        expectedCloseDate: isoDate,
        products: z.array(productLine).max(50).default([]),
        source: z.enum(LEAD_SOURCES).optional().nullable(),
        sourceCampaign: optStr(160),
        nextFollowUpAt: isoDate,
        ownerUserId: z.string().uuid().optional().nullable(),
        teamId: z.string().uuid().optional().nullable(),
      }),
      req.body,
    );
    const customer = await assertCustomerVisible(viewer, body.customerId);
    if (customer.status === 'MERGED') throw new HttpError(409, 'This customer was merged; use the surviving profile.');
    const stages = await listStages(company.id);
    const stage = body.stageId ? stages.find((s) => s.id === body.stageId && s.kind === 'OPEN') : stages.find((s) => s.kind === 'OPEN');
    if (!stage) throw new HttpError(400, 'Choose an open pipeline stage.');
    const owner = await pickOwner(viewer, { ownerUserId: body.ownerUserId, teamId: body.teamId });
    const value = body.value || round2(body.products.reduce((s, p) => s + p.quantity * p.unitPrice, 0));
    const opp = await prisma.crmOpportunity.create({
      data: {
        companyId: company.id,
        title: body.title,
        customerId: customer.id,
        stageId: stage.id,
        probabilityPct: stage.probabilityPct,
        value,
        currency: body.currency,
        expectedCloseDate: body.expectedCloseDate ?? null,
        products: body.products,
        source: body.source ?? customer.leadSource ?? 'MANUAL',
        sourceCampaign: body.sourceCampaign ?? null,
        nextFollowUpAt: body.nextFollowUpAt ?? null,
        ownerUserId: owner.ownerUserId,
        ownerUserName: owner.ownerUserName,
        teamId: owner.teamId,
        createdById: actor.id,
        createdByName: actor.name,
      },
      include: { stage: true },
    });
    await logActivity({ companyId: company.id, type: 'STAGE_CHANGE', opportunityId: opp.id, customerId: customer.id, body: `Opportunity created at stage "${stage.name}".`, actor });
    res.status(201).json({ opportunity: opp });
  }),
);

crmRouter.get(
  '/opportunities/:id',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    const opp = await findOpportunity(viewer, req.params.id);
    const [quotations, activities, tasks, customer, order, lead] = await Promise.all([
      prisma.crmQuotation.findMany({ where: { companyId: company.id, opportunityId: opp.id }, orderBy: { createdAt: 'desc' } }),
      prisma.crmActivity.findMany({ where: { companyId: company.id, OR: [{ opportunityId: opp.id }, ...(opp.leadId ? [{ leadId: opp.leadId }] : [])] }, orderBy: { occurredAt: 'desc' }, take: 100 }),
      prisma.crmTask.findMany({ where: { companyId: company.id, opportunityId: opp.id }, orderBy: { dueAt: 'asc' } }),
      opp.customerId ? prisma.customer.findFirst({ where: { id: opp.customerId, companyId: company.id }, select: { id: true, name: true, nameKm: true, phone: true, address: true } }) : null,
      opp.orderId ? prisma.salesOrder.findFirst({ where: { id: opp.orderId, companyId: company.id }, select: { id: true, orderNumber: true, status: true, paymentStatus: true, grandTotal: true, paidAmount: true, invoiceDocumentId: true } }) : null,
      opp.leadId ? prisma.crmLead.findFirst({ where: { id: opp.leadId, companyId: company.id }, select: { id: true, name: true, source: true, createdAt: true } }) : null,
    ]);
    res.json({
      opportunity: opp,
      quotations,
      activities,
      tasks,
      customer,
      lead,
      order: order && !viewer.canSeeFinancials ? { ...order, grandTotal: null, paidAmount: null } : order,
      canReassign: canReassign(viewer, opp),
    });
  }),
);

crmRouter.patch(
  '/opportunities/:id',
  ah(async (req, res) => {
    const { viewer } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'updating opportunities');
    const opp = await findOpportunity(viewer, req.params.id);
    const body = parse(
      z.object({
        title: z.string().trim().min(1).max(200),
        value: z.number().min(0).max(1e9),
        expectedCloseDate: isoDate,
        products: z.array(productLine).max(50),
        sourceCampaign: optStr(160),
        nextFollowUpAt: isoDate,
      }).partial(),
      req.body,
    );
    if (opp.orderId && body.value !== undefined && body.value !== opp.value) throw new HttpError(409, 'This opportunity is linked to a sales order; its value can no longer change.');
    const updated = await prisma.crmOpportunity.update({ where: { id: opp.id }, data: body as P.CrmOpportunityUpdateInput, include: { stage: true } });
    res.json({ opportunity: updated });
  }),
);

crmRouter.post(
  '/opportunities/:id/stage',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'moving opportunities');
    const opp = await findOpportunity(viewer, req.params.id);
    const body = parse(z.object({ stageId: z.string().uuid(), lossReason: optStr(300), outcomeNote: optStr(1000) }), req.body);
    const stage = await prisma.crmPipelineStage.findFirst({ where: { id: body.stageId, companyId: company.id, isActive: true } });
    if (!stage) throw new HttpError(400, 'Stage not found');
    if (stage.id === opp.stageId) return res.json({ opportunity: opp });
    if (opp.stage.kind === 'WON' && opp.orderId) throw new HttpError(409, 'This opportunity is won with a linked sales order. Cancel or refund the order in Sales & Commerce instead of reopening it.');

    if (stage.requirement === 'QUOTATION') {
      const q = await prisma.crmQuotation.count({ where: { companyId: company.id, opportunityId: opp.id, status: { in: ['DRAFT', 'SENT', 'ACCEPTED'] } } });
      if (!q) throw new HttpError(400, `Stage "${stage.name}" needs a quotation. Create one first.`);
    }
    if (stage.requirement === 'OUTCOME' && !opp.orderId && !(body.outcomeNote && body.outcomeNote.length >= 5)) {
      throw new HttpError(400, `Stage "${stage.name}" needs a documented outcome: accept a quotation (creates the sales order) or describe the outcome.`);
    }
    if (stage.requirement === 'LOSS_REASON' && !body.lossReason) throw new HttpError(400, 'Give a reason for losing this opportunity.');

    const now = new Date();
    const updated = await prisma.crmOpportunity.update({
      where: { id: opp.id },
      data: {
        stageId: stage.id,
        probabilityPct: stage.probabilityPct,
        wonAt: stage.kind === 'WON' ? now : null,
        lostAt: stage.kind === 'LOST' ? now : null,
        lossReason: stage.kind === 'LOST' ? body.lossReason : null,
        ...(body.outcomeNote ? { outcomeNote: body.outcomeNote } : {}),
      },
      include: { stage: true },
    });
    await logActivity({
      companyId: company.id,
      type: 'STAGE_CHANGE',
      opportunityId: opp.id,
      customerId: opp.customerId,
      body: `${opp.stage.name} → ${stage.name}${body.lossReason ? `: ${body.lossReason}` : ''}${body.outcomeNote ? ` — ${body.outcomeNote}` : ''}`,
      meta: { from: opp.stageId, to: stage.id },
      actor,
    });
    res.json({ opportunity: updated });
  }),
);

crmRouter.post(
  '/opportunities/:id/assign',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'assigning opportunities');
    const opp = await findOpportunity(viewer, req.params.id);
    if (!canReassign(viewer, opp)) throw new HttpError(403, 'Only a sales manager or the team lead can reassign this opportunity.');
    const body = parse(z.object({ ownerUserId: z.string().uuid() }), req.body);
    const a = await resolveAssignee(company.id, body.ownerUserId);
    const updated = await prisma.crmOpportunity.update({ where: { id: opp.id }, data: { ownerUserId: a.userId, ownerUserName: a.userName }, include: { stage: true } });
    await logActivity({ companyId: company.id, type: 'ASSIGNMENT', opportunityId: opp.id, customerId: opp.customerId, body: `Assigned to ${a.userName}.`, actor });
    await audit(req, 'crm.opportunity_assign', 'crm_opportunity', opp.id, { companyId: company.id, to: a.userId });
    res.json({ opportunity: updated });
  }),
);

crmRouter.post(
  '/opportunities/:id/activities',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'logging activities');
    const opp = await findOpportunity(viewer, req.params.id);
    const body = parse(activityBody, req.body);
    const activity = await logActivity({ companyId: company.id, type: body.type, body: body.body, opportunityId: opp.id, customerId: opp.customerId, actor, occurredAt: body.occurredAt ?? undefined });
    res.status(201).json({ activity });
  }),
);

// ───────────────────────── Quotations ─────────────────────────

crmRouter.post(
  '/opportunities/:id/quotations',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'creating quotations');
    const opp = await findOpportunity(viewer, req.params.id);
    if (opp.stage.kind !== 'OPEN') throw new HttpError(409, 'Quotations can only be made for open opportunities.');
    if (!opp.customerId) throw new HttpError(400, 'Link a customer to this opportunity first.');
    const body = parse(
      z.object({
        items: z.array(productLine).min(1).max(100),
        taxRatePct: z.number().min(0).max(50).default(10),
        validUntil: isoDate,
        notes: optStr(1000),
      }),
      req.body,
    );
    const quotation = await createQuotation({
      companyId: company.id,
      opportunityId: opp.id,
      customerId: opp.customerId,
      currency: opp.currency,
      items: body.items,
      taxRatePct: body.taxRatePct,
      validUntil: body.validUntil ?? null,
      notes: body.notes ?? null,
      actor,
    });
    res.status(201).json({ quotation });
  }),
);

crmRouter.patch(
  '/quotations/:id',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'updating quotations');
    const q = await findQuotation(viewer, req.params.id);
    const body = parse(z.object({ status: z.enum(['SENT', 'REJECTED', 'EXPIRED']), rejectReason: optStr(300) }), req.body);
    if (q.status === 'ACCEPTED' || q.orderId) throw new HttpError(409, 'This quotation was accepted and is now a sales order.');
    if (q.status === 'ACCEPTING') throw new HttpError(409, 'This quotation is being accepted right now.');
    if (body.status === 'SENT' && q.status !== 'DRAFT') throw new HttpError(409, 'Only a draft quotation can be marked as sent.');
    const updated = await prisma.crmQuotation.update({
      where: { id: q.id },
      data: { status: body.status, ...(body.status === 'SENT' ? { sentAt: new Date() } : { decidedAt: new Date(), rejectReason: body.rejectReason ?? null }) },
    });
    await logActivity({ companyId: company.id, type: 'QUOTATION', opportunityId: q.opportunityId, customerId: q.customerId, body: `Quotation ${q.quoteNumber} ${body.status.toLowerCase()}${body.rejectReason ? `: ${body.rejectReason}` : ''}.`, actor });
    res.json({ quotation: updated });
  }),
);

/** Quotation PDF through Document Studio (supports choosing any built-in or custom Quotation template). */
crmRouter.post(
  '/quotations/:id/document',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'issuing quotation documents');
    const q = await findQuotation(viewer, req.params.id);
    const body = parse(z.object({ templateId: z.string().uuid().optional().nullable(), regenerate: z.boolean().optional() }), req.body ?? {});
    const result = await issueQuotationDocument({ companyId: company.id, quotationId: q.id, actor, templateId: body.templateId, regenerate: body.regenerate });
    res.status(result.created ? 201 : 200).json(result);
  }),
);

/**
 * Customer accepted → one Sales Order through the shared quotation service (stock, invoice and ledger rules
 * unchanged). Also finishes a quotation the customer accepted online (its pending order is confirmed). Idempotent.
 */
crmRouter.post(
  '/quotations/:id/accept',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'accepting quotations');
    // Creating an order is a Sales & Commerce action: the company and the member both need it.
    await assertModuleEntitlement(company.id, 'sales_commerce', 'WRITE');
    await assertUserModuleAccess(req, company, 'sales_commerce', 'WRITE');
    const q = await findQuotation(viewer, req.params.id);
    const body = parse(
      z.object({
        confirmOrder: z.boolean().default(true),
        generateInvoice: z.boolean().default(true),
        customerAccepted: z.literal(true),
        deposit: z.object({ amount: z.number().positive(), method: z.enum(PAYMENT_METHODS).default('CASH'), reference: optStr(120) }).optional().nullable(),
        idempotencyKey: z.string().trim().min(8).max(120).optional().nullable(),
      }),
      req.body,
    );
    if (body.deposit && !body.idempotencyKey) throw new HttpError(400, 'idempotencyKey is required when taking a payment.');
    const r = await makeSaleFromQuotation({
      companyId: company.id,
      companyRole: company.role,
      isPlatformAdmin: isAdmin(req),
      quotationId: q.id,
      actor,
      confirm: body.confirmOrder,
      generateInvoice: body.generateInvoice,
      deposit: body.deposit ?? null,
      idempotencyKey: body.idempotencyKey ?? null,
      source: 'STAFF',
    });
    if (r.created || r.confirmed) await audit(req, 'crm.quotation_accept', 'crm_quotation', q.id, { companyId: company.id, orderId: r.order.id, orderNumber: r.order.orderNumber });
    res.status(r.created ? 201 : 200).json(r);
  }),
);

// ───────────────────────── Tasks & follow-ups ─────────────────────────

crmRouter.get(
  '/tasks',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    const q = parse(z.object({ view: z.enum(['mine', 'all', 'overdue', 'today', 'done']).default('mine'), type: z.enum(TASK_TYPES).optional() }), req.query);
    const now = new Date();
    const endOfDay = new Date(now);
    endOfDay.setHours(23, 59, 59, 999);
    const where: P.CrmTaskWhereInput = {
      companyId: company.id,
      ...ownerScope(viewer),
      ...(q.type ? { type: q.type } : {}),
      ...(q.view === 'mine' ? { ownerUserId: viewer.userId, status: 'OPEN' } : {}),
      ...(q.view === 'all' ? { status: 'OPEN' } : {}),
      ...(q.view === 'overdue' ? { status: 'OPEN', dueAt: { lt: now } } : {}),
      ...(q.view === 'today' ? { status: 'OPEN', dueAt: { lte: endOfDay } } : {}),
      ...(q.view === 'done' ? { status: { in: ['DONE', 'CANCELLED'] } } : {}),
    };
    const [items, overdue, today] = await Promise.all([
      prisma.crmTask.findMany({ where, orderBy: q.view === 'done' ? { completedAt: 'desc' } : [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }], take: 300 }),
      prisma.crmTask.count({ where: { companyId: company.id, ...ownerScope(viewer), status: 'OPEN', dueAt: { lt: now } } }),
      prisma.crmTask.count({ where: { companyId: company.id, ...ownerScope(viewer), status: 'OPEN', dueAt: { gte: now, lte: endOfDay } } }),
    ]);
    const customerIds = [...new Set(items.map((t) => t.customerId).filter(Boolean) as string[])];
    const customers = customerIds.length ? await prisma.customer.findMany({ where: { companyId: company.id, id: { in: customerIds } }, select: { id: true, name: true } }) : [];
    const cmap = new Map(customers.map((c) => [c.id, c.name]));
    res.json({
      items: items.map((t) => ({ ...t, customerName: t.customerId ? (cmap.get(t.customerId) ?? null) : null, isOverdue: t.status === 'OPEN' && !!t.dueAt && t.dueAt < now })),
      counts: { overdue, dueToday: today },
    });
  }),
);

crmRouter.post(
  '/tasks',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'creating tasks');
    const body = parse(
      z.object({
        type: z.enum(TASK_TYPES).default('FOLLOW_UP'),
        title: z.string().trim().min(1).max(200),
        description: optStr(2000),
        dueAt: isoDate,
        priority: z.enum(TASK_PRIORITIES).default('MEDIUM'),
        ownerUserId: z.string().uuid().optional().nullable(),
        customerId: z.string().uuid().optional().nullable(),
        leadId: z.string().uuid().optional().nullable(),
        opportunityId: z.string().uuid().optional().nullable(),
      }),
      req.body,
    );
    let teamId: string | null = null;
    let customerId = body.customerId ?? null;
    if (body.leadId) {
      const l = await findLead(viewer, body.leadId);
      teamId = l.teamId;
      customerId = customerId ?? l.customerId;
    }
    if (body.opportunityId) {
      const o = await findOpportunity(viewer, body.opportunityId);
      teamId = o.teamId;
      customerId = customerId ?? o.customerId;
    }
    if (customerId) await assertCustomerVisible(viewer, customerId);
    const owner = await pickOwner(viewer, { ownerUserId: body.ownerUserId ?? viewer.userId, teamId });
    const task = await prisma.crmTask.create({
      data: {
        companyId: company.id,
        type: body.type,
        title: body.title,
        description: body.description ?? null,
        dueAt: body.dueAt ?? null,
        priority: body.priority,
        ownerUserId: owner.ownerUserId,
        ownerUserName: owner.ownerUserName,
        teamId,
        customerId,
        leadId: body.leadId ?? null,
        opportunityId: body.opportunityId ?? null,
        createdById: actor.id,
        createdByName: actor.name,
      },
    });
    if (body.opportunityId && body.dueAt) await prisma.crmOpportunity.update({ where: { id: body.opportunityId }, data: { nextFollowUpAt: body.dueAt } });
    res.status(201).json({ task });
  }),
);

crmRouter.patch(
  '/tasks/:id',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'updating tasks');
    const task = await prisma.crmTask.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!task || !inScope(viewer, task)) throw notFound('Task');
    const body = parse(
      z.object({ status: z.enum(['OPEN', 'DONE', 'CANCELLED']), title: z.string().trim().min(1).max(200), description: optStr(2000), dueAt: isoDate, priority: z.enum(TASK_PRIORITIES), ownerUserId: z.string().uuid() }).partial(),
      req.body,
    );
    const { ownerUserId, ...rest } = body;
    const data: P.CrmTaskUpdateInput = { ...rest };
    if (body.status && body.status !== task.status) data.completedAt = body.status === 'OPEN' ? null : new Date();
    if (ownerUserId && ownerUserId !== task.ownerUserId) {
      if (!canReassign(viewer, task)) throw new HttpError(403, 'Only a sales manager or the team lead can reassign tasks.');
      const a = await resolveAssignee(company.id, ownerUserId);
      Object.assign(data, { ownerUserId: a.userId, ownerUserName: a.userName });
    }
    const updated = await prisma.crmTask.update({ where: { id: task.id }, data });
    if (body.status === 'DONE' && task.status !== 'DONE') {
      await logActivity({ companyId: company.id, type: 'SYSTEM', customerId: task.customerId, leadId: task.leadId, opportunityId: task.opportunityId, body: `Task completed: ${task.title}`, actor });
    }
    res.json({ task: updated });
  }),
);

/**
 * Payment collection follow-ups: one task per order with an outstanding balance older than `minDays`.
 * Reads balances from Sales & Commerce only; never records or changes payments. Idempotent by `collect:<orderId>`.
 */
crmRouter.post(
  '/tasks/generate-collections',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'APPROVE', 'generating collection tasks');
    const body = parse(z.object({ minDays: z.number().int().min(0).max(365).default(7), dueInDays: z.number().int().min(0).max(60).default(1) }), req.body ?? {});
    const cutoff = new Date(Date.now() - body.minDays * 86400_000);
    const orders = await prisma.salesOrder.findMany({
      where: { companyId: company.id, status: { notIn: ['CANCELLED', 'REFUNDED', 'PENDING'] }, paymentStatus: { in: ['UNPAID', 'PARTIAL'] }, orderDate: { lte: cutoff } },
      select: { id: true, orderNumber: true, grandTotal: true, paidAmount: true, currency: true, customerId: true, customerName: true, sellerId: true, sellerName: true },
      take: 2000,
    });
    let created = 0;
    let existing = 0;
    for (const o of orders) {
      const balance = round2(o.grandTotal - o.paidAmount);
      if (balance <= 0.009) continue;
      const customer = o.customerId ? await prisma.customer.findFirst({ where: { id: o.customerId, companyId: company.id }, select: { ownerUserId: true, ownerUserName: true, teamId: true } }) : null;
      const r = await prisma.crmTask.createMany({
        data: [
          {
            companyId: company.id,
            type: 'PAYMENT_COLLECTION',
            title: `Collect ${o.currency === 'KHR' ? 'KHR ' : '$'}${balance.toFixed(2)} on ${o.orderNumber} (${o.customerName})`,
            description: 'Generated from the outstanding balance in Sales & Commerce. Record the payment there; this task does not change any balance.',
            dueAt: new Date(Date.now() + body.dueInDays * 86400_000),
            priority: 'HIGH',
            ownerUserId: customer?.ownerUserId ?? o.sellerId ?? null,
            ownerUserName: customer?.ownerUserName ?? o.sellerName ?? null,
            teamId: customer?.teamId ?? null,
            customerId: o.customerId,
            orderId: o.id,
            idempotencyKey: `collect:${o.id}`,
            createdById: actor.id,
            createdByName: actor.name,
          },
        ],
        skipDuplicates: true,
      });
      if (r.count) created++;
      else existing++;
    }
    await audit(req, 'crm.collections_generate', 'crm_task', null, { companyId: company.id, created, existing });
    res.json({ created, existing, scanned: orders.length });
  }),
);

// ───────────────────────── Units of Measure & Product Packaging Conversions ─────────────────────────

crmRouter.get(
  '/uoms',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const includeInactive = req.query.includeInactive === 'true';
    const items = await listCompanyUoms(company.id, includeInactive);
    res.json({ items });
  }),
);

crmRouter.post(
  '/uoms',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    if (!viewer.canConfigure) throw new HttpError(403, 'Only sales managers and company admins can manage units of measure.');
    await ensureDefaultCompanyUoms(company.id);
    const body = parse(
      z.object({
        code: z.string().trim().min(1).max(24).regex(/^[A-Za-z0-9_.-]+$/, 'Unit code may only contain letters, numbers, dots, underscores or hyphens.'),
        name: z.string().trim().min(1).max(80),
        nameKm: optStr(80),
        category: z.enum(['COUNT', 'PACKAGING', 'WEIGHT', 'VOLUME', 'TIME', 'SERVICE']).default('COUNT'),
      }),
      req.body,
    );
    const created = await prisma.unitOfMeasure.create({
      data: {
        companyId: company.id,
        code: body.code,
        name: body.name,
        nameKm: body.nameKm ?? null,
        category: body.category,
        isSystem: false,
        isActive: true,
        sortOrder: 50,
      },
    });
    await audit(req, 'crm.uom_create', 'unit_of_measure', created.id, { companyId: company.id, code: created.code });
    res.status(201).json({ uom: created });
  }),
);

crmRouter.patch(
  '/uoms/:id',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    if (!viewer.canConfigure) throw new HttpError(403, 'Only sales managers and company admins can manage units of measure.');
    const existing = await prisma.unitOfMeasure.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!existing) throw notFound('Unit of measure');
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(80).optional(),
        nameKm: optStr(80),
        category: z.enum(['COUNT', 'PACKAGING', 'WEIGHT', 'VOLUME', 'TIME', 'SERVICE']).optional(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    const updated = await prisma.unitOfMeasure.update({ where: { id: existing.id }, data: body });
    res.json({ uom: updated });
  }),
);

/** Searchable product catalog with each product's base unit and packaging conversions (reuses existing Product Catalog). */
crmRouter.get(
  '/product-uoms',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    await ensureDefaultCompanyUoms(company.id);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const products = await prisma.product.findMany({
      where: {
        companyId: company.id,
        status: { not: 'ARCHIVED' },
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { nameKm: { contains: q, mode: 'insensitive' } },
                { sku: { contains: q, mode: 'insensitive' } },
                { barcode: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        sku: true,
        name: true,
        nameKm: true,
        unit: true,
        sellingPrice: true,
        discountAmount: true,
        currency: true,
        stockQty: true,
        variants: true,
        uomConversions: { where: { companyId: company.id, isActive: true }, orderBy: { baseQty: 'asc' } },
      },
      orderBy: { name: 'asc' },
      take: 100,
    });
    res.json({ items: products });
  }),
);

crmRouter.post(
  '/product-uoms',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    if (!viewer.canConfigure) throw new HttpError(403, 'Only sales managers and company admins can manage product packaging conversions.');
    const body = parse(
      z.object({
        productId: z.string().uuid(),
        uomCode: z.string().trim().min(1).max(24),
        baseQty: z.coerce.number().positive().max(1e6),
        overridePrice: z.coerce.number().min(0).max(1e9).optional().nullable(),
      }),
      req.body,
    );
    const prod = await prisma.product.findFirst({ where: { id: body.productId, companyId: company.id }, select: { id: true, name: true, unit: true } });
    if (!prod) throw notFound('Product');

    const conversion = await prisma.productUomConversion.upsert({
      where: { companyId_productId_uomCode: { companyId: company.id, productId: prod.id, uomCode: body.uomCode } },
      update: { baseQty: body.baseQty, overridePrice: body.overridePrice ?? null, isActive: true },
      create: { companyId: company.id, productId: prod.id, uomCode: body.uomCode, baseQty: body.baseQty, overridePrice: body.overridePrice ?? null, isActive: true },
    });
    await audit(req, 'crm.product_uom_upsert', 'product_uom_conversion', conversion.id, { companyId: company.id, productId: prod.id, uomCode: body.uomCode, baseQty: body.baseQty });
    res.status(201).json({ conversion });
  }),
);

crmRouter.delete(
  '/product-uoms/:id',
  ah(async (req, res) => {
    const { company, viewer } = await ctx(req);
    if (!viewer.canConfigure) throw new HttpError(403, 'Only sales managers and company admins can manage product packaging conversions.');
    const existing = await prisma.productUomConversion.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!existing) throw notFound('Packaging conversion');
    await prisma.productUomConversion.delete({ where: { id: existing.id } });
    res.json({ deleted: true });
  }),
);

/**
 * Create a CRM Quotation directly from a Lead's structured multi-product interest items.
 * Reuses existing CRM Lead->Opportunity conversion and CrmQuotation numbering/services.
 */
crmRouter.post(
  '/leads/:id/quotation',
  ah(async (req, res) => {
    const { company, viewer, actor } = await ctx(req);
    assertCrmLevel(viewer, 'WRITE', 'creating quotations from leads');
    const lead = await findLead(viewer, req.params.id);
    if (lead.status === 'DISQUALIFIED') {
      throw new HttpError(409, 'A disqualified lead cannot generate a quotation. Reopen the lead first.');
    }

    const interestItems = await prisma.crmLeadInterestItem.findMany({
      where: { companyId: company.id, leadId: lead.id },
      orderBy: { sortOrder: 'asc' },
      include: { product: { select: { id: true, sku: true, name: true, nameKm: true, unit: true } } },
    });
    if (interestItems.length === 0) {
      throw new HttpError(400, 'Add at least one interested product or service item to this lead before creating a quotation.');
    }

    const body = parse(
      z.object({
        taxRatePct: z.coerce.number().min(0).max(50).default(0),
        validInDays: z.coerce.number().int().min(1).max(180).default(14),
        notes: optStr(1000),
      }),
      req.body ?? {},
    );

    // Ensure the lead has a linked Opportunity & Customer (reusing existing pipeline stages)
    let opportunityId = lead.opportunityId;
    let customerId = lead.customerId;

    if (!opportunityId) {
      const stages = await listStages(company.id);
      const openStages = stages.filter((s) => s.kind === 'OPEN');
      const targetStage = openStages.find((s) => /quotation|proposal/i.test(s.name)) ?? openStages.find((s) => s.name === 'Qualified') ?? openStages[0];
      if (!targetStage) throw new HttpError(400, 'No open pipeline stage found.');

      const conv = await prisma.$transaction(async (tx) => {
        if (!customerId) {
          const c = await tx.customer.create({
            data: {
              companyId: company.id,
              name: lead.companyName || lead.name,
              nameKm: lead.companyName ? null : lead.nameKm,
              partyType: lead.companyName ? 'BUSINESS' : 'INDIVIDUAL',
              phone: lead.phone,
              phoneNormalized: lead.phoneNormalized,
              email: lead.email,
              emailNormalized: lead.emailNormalized,
              ownerUserId: lead.ownerUserId,
              ownerUserName: lead.ownerUserName,
              teamId: lead.teamId,
              leadSource: lead.source,
              consentMarketing: lead.consentMarketing,
              preferredLanguage: lead.preferredLanguage,
            },
          });
          customerId = c.id;
        }
        const totalEst = interestItems.reduce((s, it) => s + it.lineTotal, 0);
        const opp = await tx.crmOpportunity.create({
          data: {
            companyId: company.id,
            customerId: customerId!,
            leadId: lead.id,
            stageId: targetStage.id,
            title: `${lead.companyName || lead.name} — Quotation`,
            value: lead.estimatedValue ?? Number(totalEst.toFixed(2)),
            currency: lead.currency,
            ownerUserId: lead.ownerUserId,
            ownerUserName: lead.ownerUserName,
            teamId: lead.teamId,
            createdById: actor.id,
            createdByName: actor.name,
          },
        });
        await tx.crmLead.update({
          where: { id: lead.id },
          data: {
            customerId: customerId!,
            opportunityId: opp.id,
            status: 'QUALIFIED',
            qualifiedAt: lead.qualifiedAt ?? new Date(),
          },
        });
        return { oppId: opp.id, custId: customerId! };
      });
      opportunityId = conv.oppId;
      customerId = conv.custId;
    }

    const quoteItems = interestItems.map((it) => {
      const baseName = it.product?.name || it.customDescription || 'Item';
      const variantPart = it.variantLabel ? ` (${it.variantLabel})` : '';
      const uomPart =
        it.conversionFactor > 1 && it.product?.unit
          ? ` [${it.uomCode} = ${it.conversionFactor} ${it.product.unit}]`
          : ` [${it.uomCode}]`;
      const customNote = it.product && it.customDescription ? ` — ${it.customDescription}` : '';
      return {
        productId: it.productId,
        sku: it.product?.sku ?? null,
        name: `${baseName}${variantPart}${uomPart}${customNote}`,
        quantity: it.quantity,
        uomCode: it.uomCode,
        conversionFactor: it.conversionFactor,
        unitPrice: it.estimatedUnitPrice,
        lineTotal: it.lineTotal,
        notes: it.notes,
      };
    });

    const subtotal = Number(quoteItems.reduce((s, i) => s + i.lineTotal, 0).toFixed(2));
    body.taxRatePct = await resolveSaleVatRate(company.id, body.taxRatePct);
    const taxAmount = Number(((subtotal * body.taxRatePct) / 100).toFixed(2));
    const grandTotal = Number((subtotal + taxAmount).toFixed(2));
    const quoteNumber = await nextDocumentNumber(company.id, 'QUOTATION', 'QT');
    const validUntil = new Date(Date.now() + body.validInDays * 86400_000);

    const quotation = await prisma.crmQuotation.create({
      data: {
        companyId: company.id,
        quoteNumber,
        opportunityId: opportunityId!,
        customerId,
        status: 'DRAFT',
        currency: lead.currency,
        items: quoteItems as unknown as P.InputJsonValue,
        subtotal,
        taxRatePct: body.taxRatePct,
        taxAmount,
        grandTotal,
        validUntil,
        notes: body.notes ?? (lead.interest ? `Lead note: ${lead.interest}` : null),
        createdById: actor.id,
        createdByName: actor.name,
      },
    });

    await logActivity({
      companyId: company.id,
      type: 'QUOTATION',
      leadId: lead.id,
      opportunityId: opportunityId!,
      customerId,
      body: `Created quotation ${quoteNumber} from lead with ${quoteItems.length} product item(s) (${lead.currency} ${grandTotal.toFixed(2)}).`,
      meta: { quotationId: quotation.id, quoteNumber, itemCount: quoteItems.length },
      actor,
    });

    await audit(req, 'crm.quotation_from_lead', 'crm_quotation', quotation.id, {
      companyId: company.id,
      leadId: lead.id,
      opportunityId,
      quoteNumber,
    });

    res.status(201).json({ quotation, opportunityId, customerId });
  }),
);
