import { Router } from 'express';
import { z } from 'zod';
import { prisma, ah, parse, HttpError, audit, notFound } from '../lib/core';
import { isAdmin } from '../middleware/auth';
import { assertCompanyRole, resolveActiveCompany } from '../middleware/company';
import { customerCreditInfo, customerStatement, customersWithBalances, fulfillmentWorksheet, incomeTracker, localYmd } from '../lib/customerBilling';
import { PRICE_RULE_KINDS, bulkPriceChange, priceLines } from '../lib/pricing';
import { customerTypeCodes, rateForWorker } from '../lib/lists';
import {
  assessFinanceCharges,
  createBatchInvoices,
  createStatementCharge,
  createTimeEntry,
  deleteTimeEntry,
  financeChargeSettings,
  invoiceTimeEntries,
  listBatches,
  listStatementCharges,
  listTimeEntries,
  previewFinanceCharges,
  saveFinanceChargeSettings,
} from '../lib/billingTools';

/**
 * Customers & billing tools (mounted under /commerce): credit info, statements, Income Tracker, fulfillment
 * worksheet, price rules, bulk price change, batch invoices and finance charges.
 */
export const customerToolsRouter = Router();

const company = async (req: Parameters<typeof resolveActiveCompany>[0]) => (await resolveActiveCompany(req, { required: true }))!;
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/* ── Credit info (sales forms show it under the customer) ── */
customerToolsRouter.get(
  '/customer-tools/customers/:id/credit',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const info = await customerCreditInfo(c.id, req.params.id);
    res.json({ ...info, canAllowOverLimit: isAdmin(req) || c.role === 'OWNER' || c.role === 'ADMIN' });
  }),
);

/* ── Statements ── */
customerToolsRouter.get(
  '/customer-tools/statements',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    res.json({ customers: await customersWithBalances(c.id) });
  }),
);
customerToolsRouter.get(
  '/customer-tools/customers/:id/statement',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const q = parse(z.object({ from: ymd, to: ymd }), req.query);
    res.json(await customerStatement(c.id, req.params.id, q.from, q.to));
  }),
);

/* ── Income Tracker ── */
customerToolsRouter.get(
  '/customer-tools/income-tracker',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    res.json(await incomeTracker(c.id));
  }),
);

/* ── Fulfillment worksheet ── */
customerToolsRouter.get(
  '/customer-tools/fulfillment',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    res.json(await fulfillmentWorksheet(c.id));
  }),
);

/* ── Price rules (price levels & promotions) ── */
const ruleBody = z.object({
  name: z.string().trim().min(1).max(120),
  // A code from the company's Customer Type list (Lists → Customer & Vendor Profile Lists), e.g. RETAIL, VIP.
  customerType: z.string().trim().toUpperCase().max(30).nullable().optional(),
  productId: z.string().uuid().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  kind: z.enum(PRICE_RULE_KINDS),
  value: z.number().min(0).max(1_000_000),
  minQty: z.number().int().min(1).max(100000).default(1),
  startsAt: ymd.nullable().optional(),
  endsAt: ymd.nullable().optional(),
  active: z.boolean().default(true),
});
const toDates = (b: { startsAt?: string | null; endsAt?: string | null }) => ({
  ...(b.startsAt !== undefined ? { startsAt: b.startsAt ? new Date(Date.parse(`${b.startsAt}T00:00:00+07:00`)) : null } : {}),
  ...(b.endsAt !== undefined ? { endsAt: b.endsAt ? new Date(Date.parse(`${b.endsAt}T23:59:59.999+07:00`)) : null } : {}),
});
async function assertRuleTargets(companyId: string, b: { productId?: string | null; categoryId?: string | null; kind?: string; value?: number; customerType?: string | null }) {
  if (b.customerType && !(await customerTypeCodes(companyId)).includes(b.customerType)) throw new HttpError(400, `Customer type ${b.customerType} is not in the Customer Type list`);
  if (b.productId && !(await prisma.product.findFirst({ where: { id: b.productId, companyId }, select: { id: true } }))) throw new HttpError(400, 'Product not found');
  if (b.categoryId && !(await prisma.productCategory.findFirst({ where: { id: b.categoryId, companyId }, select: { id: true } }))) throw new HttpError(400, 'Category not found');
  if (b.kind === 'PERCENT_OFF' && (b.value ?? 0) > 100) throw new HttpError(400, 'A percent off can be at most 100%.');
}

customerToolsRouter.get(
  '/customer-tools/price-rules',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const rules = await prisma.priceRule.findMany({ where: { companyId: c.id }, orderBy: [{ active: 'desc' }, { createdAt: 'desc' }] });
    const pIds = rules.map((r) => r.productId).filter((x): x is string => !!x);
    const cIds = rules.map((r) => r.categoryId).filter((x): x is string => !!x);
    const [prods, cats] = await Promise.all([
      pIds.length ? prisma.product.findMany({ where: { companyId: c.id, id: { in: pIds } }, select: { id: true, name: true, sku: true, sellingPrice: true } }) : [],
      cIds.length ? prisma.productCategory.findMany({ where: { companyId: c.id, id: { in: cIds } }, select: { id: true, name: true } }) : [],
    ]);
    const pm = new Map(prods.map((p) => [p.id, p]));
    const cm = new Map(cats.map((x) => [x.id, x.name]));
    const now = new Date();
    res.json({
      rules: rules.map((r) => ({
        ...r,
        startsAt: r.startsAt ? localYmd(r.startsAt) : null,
        endsAt: r.endsAt ? localYmd(r.endsAt) : null,
        product: r.productId ? (pm.get(r.productId) ?? null) : null,
        categoryName: r.categoryId ? (cm.get(r.categoryId) ?? null) : null,
        state: !r.active ? 'OFF' : r.startsAt && r.startsAt > now ? 'SCHEDULED' : r.endsAt && r.endsAt < now ? 'ENDED' : 'ON',
      })),
      canEdit: isAdmin(req) || c.role === 'OWNER' || c.role === 'ADMIN',
    });
  }),
);
customerToolsRouter.post(
  '/customer-tools/price-rules',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const b = parse(ruleBody, req.body);
    await assertRuleTargets(c.id, b);
    const rule = await prisma.priceRule.create({
      data: { companyId: c.id, name: b.name, customerType: b.customerType ?? null, productId: b.productId ?? null, categoryId: b.categoryId ?? null, kind: b.kind, value: b.value, minQty: b.minQty, active: b.active, createdByName: req.user!.name, ...toDates(b) },
    });
    await audit(req, 'commerce.price_rule_create', 'price_rule', rule.id, { companyId: c.id, name: rule.name });
    res.status(201).json({ rule });
  }),
);
customerToolsRouter.patch(
  '/customer-tools/price-rules/:id',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const existing = await prisma.priceRule.findFirst({ where: { id: req.params.id, companyId: c.id } });
    if (!existing) throw notFound('Price rule');
    const b = parse(ruleBody.partial(), req.body);
    await assertRuleTargets(c.id, { ...b, kind: b.kind ?? existing.kind, value: b.value ?? existing.value });
    const { startsAt, endsAt, ...rest } = b;
    const rule = await prisma.priceRule.update({ where: { id: existing.id }, data: { ...rest, ...toDates({ startsAt, endsAt }) } });
    await audit(req, 'commerce.price_rule_update', 'price_rule', rule.id, { companyId: c.id });
    res.json({ rule });
  }),
);
customerToolsRouter.delete(
  '/customer-tools/price-rules/:id',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const r = await prisma.priceRule.deleteMany({ where: { id: req.params.id, companyId: c.id } });
    if (!r.count) throw notFound('Price rule');
    await audit(req, 'commerce.price_rule_delete', 'price_rule', req.params.id, { companyId: c.id });
    res.json({ ok: true });
  }),
);
/** The price a customer gets for some products today (sales forms preview it). */
customerToolsRouter.post(
  '/customer-tools/prices',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const b = parse(
      z.object({
        customerId: z.string().uuid().nullable().optional(),
        customerType: z.string().trim().toUpperCase().max(30).nullable().optional(),
        lines: z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).default(1), basePrice: z.number().min(0) })).max(300),
      }),
      req.body,
    );
    const priced = await priceLines(c.id, { customerId: b.customerId ?? null, customerType: b.customerType ?? null }, b.lines);
    res.json({ lines: b.lines.map((l, i) => ({ productId: l.productId, basePrice: l.basePrice, price: priced[i].price, rule: priced[i].rule })) });
  }),
);

/* ── Bulk price change ── */
customerToolsRouter.post(
  '/customer-tools/bulk-price',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const b = parse(
      z.object({
        productIds: z.array(z.string().uuid()).max(2000).optional(),
        categoryId: z.string().uuid().nullable().optional(),
        all: z.boolean().optional(),
        field: z.enum(['sellingPrice', 'purchaseCost']).default('sellingPrice'),
        mode: z.enum(['PERCENT', 'AMOUNT', 'SET']),
        value: z.number().min(-1_000_000).max(1_000_000),
        rounding: z.enum(['NONE', 'CENTS_05', 'CENTS_10', 'WHOLE', 'END_99']).default('NONE'),
        apply: z.boolean().default(false),
      }),
      req.body,
    );
    if (b.mode === 'SET' && b.value < 0) throw new HttpError(400, 'A price cannot be below 0.');
    if (b.mode === 'PERCENT' && b.value < -100) throw new HttpError(400, 'A price cannot go down more than 100%.');
    const r = await bulkPriceChange(c.id, b, b.apply);
    if (b.apply) await audit(req, 'commerce.bulk_price_change', 'product', null, { companyId: c.id, field: b.field, mode: b.mode, value: b.value, changed: r.changed });
    res.json(r);
  }),
);

/* ── Batch invoices ── */
customerToolsRouter.get(
  '/customer-tools/batch-invoices',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    res.json({ batches: await listBatches(c.id) });
  }),
);
customerToolsRouter.post(
  '/customer-tools/batch-invoices',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const b = parse(
      z.object({
        customerIds: z.array(z.string().uuid()).min(1).max(500),
        items: z.array(z.object({ productId: z.string().uuid().nullable().optional(), productName: z.string().trim().min(1).max(160), quantity: z.number().int().min(1), unitPrice: z.number().min(0) })).min(1).max(50),
        usePriceLevels: z.boolean().default(true),
        taxRatePct: z.number().min(0).max(50).default(10),
        dueDate: ymd.nullable().optional(),
        notes: z.string().trim().max(500).nullable().optional(),
        cutStock: z.boolean().default(true),
        warehouseId: z.string().uuid().nullable().optional(),
        creditOverride: z.boolean().default(false),
      }),
      req.body,
    );
    const r = await createBatchInvoices({ companyId: c.id, companyRole: c.role, isPlatformAdmin: isAdmin(req), actor: { id: req.user!.id, name: req.user!.name } }, b);
    await audit(req, 'commerce.batch_invoices', 'sales_order', null, { companyId: c.id, batchRef: r.batchRef, created: r.created, failed: r.failed });
    res.status(201).json(r);
  }),
);

/* ── Finance charges ── */
customerToolsRouter.get(
  '/customer-tools/finance-charges',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    res.json({ ...(await previewFinanceCharges(c.id)), canEdit: isAdmin(req) || c.role === 'OWNER' || c.role === 'ADMIN' });
  }),
);
customerToolsRouter.put(
  '/customer-tools/finance-charges/settings',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const b = parse(z.object({ ratePct: z.number().min(0).max(60), minCharge: z.number().min(0).max(10000), graceDays: z.number().int().min(0).max(365), defaultTermsDays: z.number().int().min(0).max(365) }), req.body);
    const s = await saveFinanceChargeSettings(c.id, b);
    await audit(req, 'accounting.finance_charge_settings', 'accounting_setting', null, { companyId: c.id, ...b });
    res.json({ settings: s });
  }),
);
customerToolsRouter.post(
  '/customer-tools/finance-charges/assess',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const b = parse(z.object({ customerIds: z.array(z.string().uuid()).max(500).optional() }), req.body);
    const r = await assessFinanceCharges({ companyId: c.id, companyRole: c.role, isPlatformAdmin: isAdmin(req), actor: { id: req.user!.id, name: req.user!.name } }, b.customerIds);
    await audit(req, 'accounting.finance_charges_assess', 'sales_order', null, { companyId: c.id, created: r.created });
    res.status(201).json(r);
  }),
);

/* ── Statement charges (Dr A/R / Cr Income) ── */
customerToolsRouter.get(
  '/customer-tools/statement-charges',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    res.json({ charges: await listStatementCharges(c.id) });
  }),
);
customerToolsRouter.post(
  '/customer-tools/statement-charges',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const b = parse(
      z.object({
        customerId: z.string().uuid(),
        productId: z.string().uuid().nullable().optional(),
        description: z.string().trim().min(1).max(160),
        quantity: z.number().int().min(1).default(1),
        unitPrice: z.number().min(0.01),
        taxRatePct: z.number().min(0).max(50).default(0),
        dueDate: ymd.nullable().optional(),
        notes: z.string().trim().max(400).nullable().optional(),
      }),
      req.body,
    );
    const charge = await createStatementCharge({ companyId: c.id, companyRole: c.role, isPlatformAdmin: isAdmin(req), actor: { id: req.user!.id, name: req.user!.name } }, b);
    await audit(req, 'commerce.statement_charge', 'sales_order', charge.id, { companyId: c.id, orderNumber: charge.orderNumber, total: charge.total });
    res.status(201).json({ charge });
  }),
);

/* ── Enter Time (billable hours, non-posting until invoiced) ── */
customerToolsRouter.get(
  '/customer-tools/time-entries',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const q = parse(z.object({ customerId: z.string().uuid().optional(), status: z.enum(['UNBILLED', 'INVOICED', 'NON_BILLABLE']).optional() }), req.query);
    res.json({ entries: await listTimeEntries(c.id, q) });
  }),
);
customerToolsRouter.post(
  '/customer-tools/time-entries',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const b = parse(
      z.object({
        customerId: z.string().uuid(),
        workerName: z.string().trim().min(1).max(120),
        serviceName: z.string().trim().min(1).max(160),
        productId: z.string().uuid().nullable().optional(),
        workDate: ymd,
        hours: z.number().positive().max(240),
        // Left out: the rate of the worker's billing rate level (Lists → Billing Rate Level List).
        hourlyRate: z.number().min(0).max(100000).optional(),
        billable: z.boolean().default(true),
        notes: z.string().trim().max(500).nullable().optional(),
      }),
      req.body,
    );
    const hourlyRate = b.hourlyRate ?? (await rateForWorker(c.id, b.workerName))?.hourlyRate ?? 0;
    const entry = await createTimeEntry({ companyId: c.id, companyRole: c.role, isPlatformAdmin: isAdmin(req), actor: { id: req.user!.id, name: req.user!.name } }, { ...b, hourlyRate });
    await audit(req, 'commerce.time_entry.create', 'customer_time_entry', entry.id, { companyId: c.id, customerId: b.customerId, hours: b.hours });
    res.status(201).json({ entry });
  }),
);
customerToolsRouter.delete(
  '/customer-tools/time-entries/:id',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    res.json(await deleteTimeEntry(c.id, req.params.id));
  }),
);
customerToolsRouter.post(
  '/customer-tools/time-entries/invoice',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const b = parse(
      z.object({
        entryIds: z.array(z.string().uuid()).min(1).max(200),
        taxRatePct: z.number().min(0).max(50).default(0),
        dueDate: ymd.nullable().optional(),
        notes: z.string().trim().max(400).nullable().optional(),
      }),
      req.body,
    );
    const result = await invoiceTimeEntries({ companyId: c.id, companyRole: c.role, isPlatformAdmin: isAdmin(req), actor: { id: req.user!.id, name: req.user!.name } }, b);
    await audit(req, 'commerce.time_entry.invoice', 'sales_order', result.orderId, { companyId: c.id, orderNumber: result.orderNumber, count: result.count });
    res.status(201).json(result);
  }),
);
