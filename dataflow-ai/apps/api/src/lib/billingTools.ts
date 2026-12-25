import { randomUUID } from 'node:crypto';
import type { CompanyRole } from '@dataflow/shared';
import { prisma, HttpError } from './core';
import { getAccountMap } from './accountMap';
import { createSalesOrder } from './salesOrderService';
import { localYmd, r2, startOfLocalToday, usdConverter } from './customerBilling';
import { priceLines } from './pricing';

/**
 * Batch invoices (the same charge to many customers, e.g. monthly fees) and finance charges (interest on
 * overdue balances). Both make normal owed sales through createSalesOrder, so they post Dr A/R / Cr income like any
 * invoice and show up on statements, A/R and the Income Tracker.
 */

type Actor = { id: string; name: string };
interface Ctx {
  companyId: string;
  companyRole: CompanyRole | null;
  isPlatformAdmin: boolean;
  actor: Actor;
}

/* ───────────────────────── Batch invoices ───────────────────────── */

export interface BatchInvoiceInput {
  customerIds: string[];
  items: { productId?: string | null; productName: string; quantity: number; unitPrice: number }[];
  usePriceLevels: boolean;
  taxRatePct: number;
  dueDate?: string | null;
  notes?: string | null;
  cutStock: boolean;
  warehouseId?: string | null;
  creditOverride: boolean;
}

export async function createBatchInvoices(ctx: Ctx, input: BatchInvoiceInput) {
  const customers = await prisma.customer.findMany({
    where: { companyId: ctx.companyId, id: { in: input.customerIds }, status: { not: 'MERGED' } },
    select: { id: true, name: true, phone: true, address: true, customerType: true },
  });
  if (!customers.length) throw new HttpError(400, 'Choose at least one customer.');
  const batchRef = `BATCH-${localYmd(new Date()).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;
  const results: { customerId: string; name: string; ok: boolean; orderId?: string; orderNumber?: string; total?: number; error?: string }[] = [];
  for (const c of customers) {
    try {
      const priced = input.usePriceLevels
        ? await priceLines(ctx.companyId, { customerId: c.id, customerType: c.customerType }, input.items.map((i) => ({ productId: i.productId, quantity: i.quantity, basePrice: i.unitPrice })))
        : null;
      const order = await createSalesOrder({
        companyId: ctx.companyId,
        companyRole: ctx.companyRole,
        isPlatformAdmin: ctx.isPlatformAdmin,
        actor: ctx.actor,
        extra: { batchRef },
        input: {
          customerId: c.id,
          customerName: c.name,
          customerPhone: c.phone,
          customerAddress: c.address,
          channel: 'MANUAL',
          currency: 'USD',
          discountAmount: 0,
          taxRatePct: input.taxRatePct,
          confirmImmediately: true,
          generateInvoice: true,
          cutStock: input.cutStock,
          warehouseId: input.warehouseId ?? null,
          dueDate: input.dueDate ?? null,
          creditOverride: input.creditOverride,
          notes: input.notes ?? `Batch invoice ${batchRef}`,
          items: input.items.map((i, idx) => ({ productId: i.productId ?? null, productName: i.productName, quantity: i.quantity, unitPrice: priced ? priced[idx].price : i.unitPrice })),
        },
      });
      results.push({ customerId: c.id, name: c.name, ok: true, orderId: order.id, orderNumber: order.orderNumber, total: order.grandTotal });
    } catch (e) {
      results.push({ customerId: c.id, name: c.name, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { batchRef, created: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}

/** Earlier batches, newest first. */
export async function listBatches(companyId: string) {
  const rows = await prisma.salesOrder.groupBy({
    by: ['batchRef'],
    where: { companyId, batchRef: { not: null } },
    _count: { _all: true },
    _sum: { grandTotal: true, paidAmount: true },
    _min: { orderDate: true },
  });
  return rows
    .map((r) => ({ batchRef: r.batchRef!, invoices: r._count._all, total: r2(r._sum.grandTotal ?? 0), paid: r2(r._sum.paidAmount ?? 0), date: r._min.orderDate?.toISOString() ?? null }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
    .slice(0, 50);
}

/* ───────────────────────── Finance charges ───────────────────────── */

export async function financeChargeSettings(companyId: string) {
  const s = await prisma.accountingSetting.findUnique({ where: { companyId }, select: { financeChargeRatePct: true, financeChargeMin: true, financeChargeGraceDays: true, defaultTermsDays: true } });
  return { ratePct: s?.financeChargeRatePct ?? 0, minCharge: s?.financeChargeMin ?? 0, graceDays: s?.financeChargeGraceDays ?? 0, defaultTermsDays: s?.defaultTermsDays ?? 0 };
}

export async function saveFinanceChargeSettings(companyId: string, v: { ratePct: number; minCharge: number; graceDays: number; defaultTermsDays: number }) {
  const data = { financeChargeRatePct: v.ratePct, financeChargeMin: v.minCharge, financeChargeGraceDays: v.graceDays, defaultTermsDays: v.defaultTermsDays };
  await prisma.accountingSetting.upsert({ where: { companyId }, update: data, create: { companyId, ...data } });
  return financeChargeSettings(companyId);
}

/**
 * What would be charged today: per overdue invoice (past due + grace days), interest = balance × yearly % × days / 365,
 * counted from the due date (or the last time it was charged). A customer's total is at least the minimum charge.
 * Finance-charge invoices themselves are never charged again.
 */
export async function previewFinanceCharges(companyId: string) {
  const settings = await financeChargeSettings(companyId);
  const today = startOfLocalToday();
  const { fx } = await usdConverter(companyId);
  const orders = await prisma.salesOrder.findMany({
    where: { companyId, customerId: { not: null }, isFinanceCharge: false, status: { notIn: ['PENDING', 'CANCELLED', 'REFUNDED'] } },
    select: { id: true, orderNumber: true, orderDate: true, dueDate: true, financeChargedAt: true, grandTotal: true, paidAmount: true, currency: true, customerId: true, customerName: true },
    orderBy: { orderDate: 'asc' },
  });
  const graceMs = settings.graceDays * 86_400_000;
  const by = new Map<string, { customerId: string; customerName: string; total: number; lines: { orderId: string; orderNumber: string; dueDate: string; balance: number; days: number; charge: number }[] }>();
  for (const o of orders) {
    const balance = fx(o.currency, o.grandTotal - o.paidAmount);
    if (balance <= 0.004) continue;
    const due = o.dueDate ?? o.orderDate;
    if (due.getTime() + graceMs >= today.getTime()) continue;
    const from = o.financeChargedAt && o.financeChargedAt > due ? o.financeChargedAt : due;
    const days = Math.floor((today.getTime() - from.getTime()) / 86_400_000);
    if (days <= 0) continue;
    const charge = r2((balance * settings.ratePct * days) / 100 / 365);
    const g = by.get(o.customerId!) ?? { customerId: o.customerId!, customerName: o.customerName, total: 0, lines: [] };
    g.lines.push({ orderId: o.id, orderNumber: o.orderNumber, dueDate: due.toISOString(), balance: r2(balance), days, charge });
    g.total += charge;
    by.set(o.customerId!, g);
  }
  const customers = [...by.values()]
    .map((g) => ({ ...g, total: r2(Math.max(g.total, settings.minCharge)), minApplied: g.total < settings.minCharge }))
    .filter((g) => g.total > 0.004)
    .sort((a, b) => b.total - a.total);
  return { settings, asOf: localYmd(today), customers, total: r2(customers.reduce((s, c) => s + c.total, 0)) };
}

/** Built-in service item for finance charges; its income goes to Other income (4300 or the company's own account). */
async function financeChargeProduct(companyId: string) {
  const existing = await prisma.product.findFirst({ where: { companyId, sku: 'FIN-CHG' }, select: { id: true, name: true } });
  if (existing) return existing;
  const map = await getAccountMap(companyId);
  const income = await prisma.chartOfAccount.findFirst({ where: { companyId, code: map['4300'] ?? '4300', isActive: true }, select: { id: true } });
  return prisma.product.create({
    data: {
      companyId,
      sku: 'FIN-CHG',
      slug: `finance-charge-${randomUUID().slice(0, 6)}`,
      name: 'Finance charge',
      nameKm: 'ការប្រាក់លើប្រាក់ជំពាក់ហួសកំណត់',
      description: 'Interest on overdue customer balances (added by AutoBooks).',
      sellingPrice: 0,
      trackInventory: false,
      status: 'DRAFT',
      salesAccountId: income?.id ?? null,
    },
    select: { id: true, name: true },
  });
}

export async function assessFinanceCharges(ctx: Ctx, customerIds?: string[]) {
  const preview = await previewFinanceCharges(ctx.companyId);
  if (preview.settings.ratePct <= 0) throw new HttpError(400, 'Set the yearly finance charge % first.');
  const chosen = customerIds?.length ? preview.customers.filter((c) => customerIds.includes(c.customerId)) : preview.customers;
  if (!chosen.length) throw new HttpError(400, 'Nothing to charge today.');
  const product = await financeChargeProduct(ctx.companyId);
  const now = new Date();
  const results: { customerId: string; name: string; ok: boolean; orderNumber?: string; total?: number; error?: string }[] = [];
  for (const c of chosen) {
    try {
      const cust = await prisma.customer.findFirst({ where: { id: c.customerId, companyId: ctx.companyId }, select: { name: true, phone: true, address: true } });
      const sumLines = c.lines.reduce((s, l) => s + l.charge, 0);
      const order = await createSalesOrder({
        companyId: ctx.companyId,
        companyRole: ctx.companyRole,
        isPlatformAdmin: ctx.isPlatformAdmin,
        actor: ctx.actor,
        extra: { isFinanceCharge: true },
        input: {
          customerId: c.customerId,
          customerName: cust?.name ?? c.customerName,
          customerPhone: cust?.phone ?? null,
          customerAddress: cust?.address ?? null,
          channel: 'MANUAL',
          currency: 'USD',
          discountAmount: 0,
          taxRatePct: 0,
          confirmImmediately: true,
          generateInvoice: true,
          cutStock: false,
          creditOverride: true,
          notes: `Finance charge ${preview.settings.ratePct}%/year on overdue invoices (${preview.asOf})`,
          items: c.minApplied
            ? [{ productId: product.id, productName: `Finance charge (minimum) — ${c.lines.map((l) => l.orderNumber).join(', ')}`, quantity: 1, unitPrice: c.total }]
            : c.lines.map((l) => ({
                productId: product.id,
                productName: `Finance charge — ${l.orderNumber} (${l.days} days on $${l.balance.toFixed(2)})`,
                quantity: 1,
                unitPrice: sumLines ? r2(l.charge) : 0,
              })),
        },
      });
      await prisma.salesOrder.updateMany({ where: { companyId: ctx.companyId, id: { in: c.lines.map((l) => l.orderId) } }, data: { financeChargedAt: now } });
      results.push({ customerId: c.customerId, name: c.customerName, ok: true, orderNumber: order.orderNumber, total: order.grandTotal });
    } catch (e) {
      results.push({ customerId: c.customerId, name: c.customerName, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { created: results.filter((r) => r.ok).length, results };
}

/* ───────────────────────── Statement charges (Dr A/R / Cr Income) ───────────────────────── */

export interface StatementChargeInput {
  customerId: string;
  productId?: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRatePct: number;
  dueDate?: string | null;
  notes?: string | null;
}

export async function createStatementCharge(ctx: Ctx, input: StatementChargeInput) {
  const customer = await prisma.customer.findFirst({
    where: { companyId: ctx.companyId, id: input.customerId, status: { not: 'MERGED' } },
    select: { id: true, name: true, phone: true, address: true },
  });
  if (!customer) throw new HttpError(404, 'Customer not found.');
  const ref = `STMT-${localYmd(new Date()).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;
  const order = await createSalesOrder({
    companyId: ctx.companyId,
    companyRole: ctx.companyRole,
    isPlatformAdmin: ctx.isPlatformAdmin,
    actor: ctx.actor,
    extra: { batchRef: ref },
    input: {
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone,
      customerAddress: customer.address,
      channel: 'MANUAL',
      currency: 'USD',
      discountAmount: 0,
      taxRatePct: input.taxRatePct,
      confirmImmediately: true,
      generateInvoice: true,
      cutStock: false,
      creditOverride: true,
      dueDate: input.dueDate ?? null,
      notes: input.notes?.trim() ? `Statement charge: ${input.notes.trim()}` : `Statement charge (${ref})`,
      items: [{ productId: input.productId ?? null, productName: input.description.trim(), quantity: input.quantity, unitPrice: input.unitPrice }],
    },
  });
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    batchRef: ref,
    customerId: customer.id,
    customerName: customer.name,
    total: order.grandTotal,
    orderDate: order.orderDate.toISOString(),
  };
}

export async function listStatementCharges(companyId: string) {
  const rows = await prisma.salesOrder.findMany({
    where: { companyId, batchRef: { startsWith: 'STMT-' }, status: { not: 'CANCELLED' } },
    orderBy: { orderDate: 'desc' },
    take: 60,
    select: {
      id: true,
      orderNumber: true,
      batchRef: true,
      customerId: true,
      customerName: true,
      grandTotal: true,
      paidAmount: true,
      orderDate: true,
      dueDate: true,
      notes: true,
      items: { select: { productName: true, quantity: true, unitPrice: true }, take: 1 },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    orderNumber: r.orderNumber,
    ref: r.batchRef,
    customerId: r.customerId,
    customerName: r.customerName,
    description: r.items[0]?.productName ?? r.notes ?? 'Statement charge',
    total: r2(r.grandTotal),
    paid: r2(r.paidAmount),
    balance: r2(Math.max(0, r.grandTotal - r.paidAmount)),
    date: r.orderDate.toISOString(),
    dueDate: r.dueDate?.toISOString() ?? null,
  }));
}

/* ───────────────────────── Billable time (Enter Time — non-posting until invoiced) ───────────────────────── */

export async function listTimeEntries(companyId: string, filter?: { customerId?: string; status?: string }) {
  const rows = await prisma.customerTimeEntry.findMany({
    where: {
      companyId,
      ...(filter?.customerId ? { customerId: filter.customerId } : {}),
      ...(filter?.status ? { status: filter.status } : {}),
    },
    orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
    take: 200,
  });
  return rows.map((r) => ({
    id: r.id,
    customerId: r.customerId,
    customerName: r.customerName,
    workerName: r.workerName,
    serviceName: r.serviceName,
    productId: r.productId,
    workDate: r.workDate.toISOString().slice(0, 10),
    hours: r.hours,
    hourlyRate: r.hourlyRate,
    amount: r2(r.hours * r.hourlyRate),
    billable: r.billable,
    status: r.status,
    invoiceOrderId: r.invoiceOrderId,
    invoiceOrderNumber: r.invoiceOrderNumber,
    notes: r.notes,
  }));
}

export async function createTimeEntry(
  ctx: Ctx,
  input: {
    customerId: string;
    workerName: string;
    serviceName: string;
    productId?: string | null;
    workDate: string;
    hours: number;
    hourlyRate: number;
    billable: boolean;
    notes?: string | null;
  },
) {
  const customer = await prisma.customer.findFirst({
    where: { companyId: ctx.companyId, id: input.customerId, status: { not: 'MERGED' } },
    select: { id: true, name: true },
  });
  if (!customer) throw new HttpError(404, 'Customer not found.');
  return prisma.customerTimeEntry.create({
    data: {
      companyId: ctx.companyId,
      customerId: customer.id,
      customerName: customer.name,
      workerName: input.workerName.trim(),
      serviceName: input.serviceName.trim(),
      productId: input.productId ?? null,
      workDate: new Date(`${input.workDate}T00:00:00.000Z`),
      hours: input.hours,
      hourlyRate: input.hourlyRate,
      billable: input.billable,
      status: input.billable ? 'UNBILLED' : 'NON_BILLABLE',
      notes: input.notes?.trim() || null,
      createdByName: ctx.actor.name,
    },
  });
}

export async function deleteTimeEntry(companyId: string, id: string) {
  const existing = await prisma.customerTimeEntry.findFirst({ where: { companyId, id } });
  if (!existing) throw new HttpError(404, 'Time entry not found.');
  if (existing.status === 'INVOICED') throw new HttpError(409, 'Already invoiced time entries cannot be deleted.');
  await prisma.customerTimeEntry.delete({ where: { id: existing.id } });
  return { ok: true };
}

export async function invoiceTimeEntries(ctx: Ctx, input: { entryIds: string[]; taxRatePct: number; dueDate?: string | null; notes?: string | null }) {
  const entries = await prisma.customerTimeEntry.findMany({
    where: { companyId: ctx.companyId, id: { in: input.entryIds }, status: 'UNBILLED', billable: true },
    orderBy: { workDate: 'asc' },
  });
  if (!entries.length) throw new HttpError(400, 'Select at least one unbilled billable time entry.');
  const customerIds = [...new Set(entries.map((e) => e.customerId))];
  if (customerIds.length > 1) throw new HttpError(400, 'All selected time entries must belong to the same customer.');
  const customer = await prisma.customer.findFirst({
    where: { companyId: ctx.companyId, id: customerIds[0] },
    select: { id: true, name: true, phone: true, address: true },
  });
  if (!customer) throw new HttpError(404, 'Customer not found.');
  const order = await createSalesOrder({
    companyId: ctx.companyId,
    companyRole: ctx.companyRole,
    isPlatformAdmin: ctx.isPlatformAdmin,
    actor: ctx.actor,
    input: {
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone,
      customerAddress: customer.address,
      channel: 'MANUAL',
      currency: 'USD',
      discountAmount: 0,
      taxRatePct: input.taxRatePct,
      confirmImmediately: true,
      generateInvoice: true,
      cutStock: false,
      creditOverride: true,
      dueDate: input.dueDate ?? null,
      notes: input.notes?.trim() || `Billable time (${entries.reduce((s, e) => s + e.hours, 0).toFixed(2)} hrs)`,
      items: entries.map((e) => ({
        productId: e.productId ?? null,
        productName: `${e.serviceName} — ${e.workerName} (${e.workDate.toISOString().slice(0, 10)}, ${e.hours}h @ $${e.hourlyRate.toFixed(2)}/h)`,
        quantity: 1,
        unitPrice: r2(e.hours * e.hourlyRate),
      })),
    },
  });
  await prisma.customerTimeEntry.updateMany({
    where: { companyId: ctx.companyId, id: { in: entries.map((e) => e.id) } },
    data: { status: 'INVOICED', invoiceOrderId: order.id, invoiceOrderNumber: order.orderNumber },
  });
  return { orderId: order.id, orderNumber: order.orderNumber, total: order.grandTotal, count: entries.length };
}
