import type { CompanyRole } from '@dataflow/shared';
import { prisma, HttpError } from './core';

/**
 * Customer accounts (the QuickBooks "Customers" flow, AutoBooks style):
 * - payment terms → a due date on owed invoices; overdue = past the due date
 * - credit limit: a sale that would take the customer over it needs an owner/admin to allow it
 * - customer statements, the Income Tracker and the fulfillment worksheet
 * Amounts are USD; KHR orders use the company's exchange rate. Days are Cambodia time (UTC+7).
 */

const TZ_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
export const r2 = (n: number) => Math.round(n * 100) / 100;
/** YYYY-MM-DD → the UTC instant of local midnight */
export const localMidnight = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) - TZ_MS);
export const localYmd = (d: Date) => new Date(d.getTime() + TZ_MS).toISOString().slice(0, 10);
export const startOfLocalToday = () => localMidnight(localYmd(new Date()));
/** Orders that are real invoices on the customer's account */
export const ACCOUNT_STATUSES_EXCLUDED = ['PENDING', 'CANCELLED', 'REFUNDED'];

export async function usdConverter(companyId: string) {
  const s = await prisma.documentStudioSetting.findUnique({ where: { companyId }, select: { exchangeRateKhr: true } });
  const rate = s?.exchangeRateKhr || 4100;
  return { rate, fx: (cur: string, n: number) => (cur === 'KHR' ? n / rate : n) };
}

export async function defaultTermsDays(companyId: string) {
  const s = await prisma.accountingSetting.findUnique({ where: { companyId }, select: { defaultTermsDays: true } });
  return s?.defaultTermsDays ?? 0;
}

/** Due date for an owed sale: explicit date, else the order date + terms (customer's, else the company default). */
export function dueDateFor(orderDate: Date, termsDays: number, explicit?: string | null) {
  if (explicit) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(explicit)) throw new HttpError(400, 'Due date must be YYYY-MM-DD');
    return new Date(localMidnight(explicit).getTime() + DAY_MS - 1);
  }
  const end = localMidnight(localYmd(new Date(orderDate.getTime() + termsDays * DAY_MS)));
  return new Date(end.getTime() + DAY_MS - 1); // end of that day
}

export const isOverdue = (o: { dueDate: Date | null; orderDate: Date }, today = startOfLocalToday()) => (o.dueDate ?? new Date(o.orderDate.getTime())) < today;
export const daysOverdue = (o: { dueDate: Date | null; orderDate: Date }, today = startOfLocalToday()) =>
  Math.max(0, Math.floor((today.getTime() - (o.dueDate ?? o.orderDate).getTime()) / DAY_MS) + 1);

/** What a customer owes now, how much is overdue, and their limit. */
export async function customerCreditInfo(companyId: string, customerId: string) {
  const [customer, orders, conv, defTerms] = await Promise.all([
    prisma.customer.findFirst({ where: { id: customerId, companyId }, select: { id: true, name: true, customerType: true, creditLimit: true, creditTermsDays: true } }),
    prisma.salesOrder.findMany({
      where: { companyId, customerId, status: { notIn: ACCOUNT_STATUSES_EXCLUDED } },
      select: { grandTotal: true, paidAmount: true, currency: true, dueDate: true, orderDate: true },
    }),
    usdConverter(companyId),
    defaultTermsDays(companyId),
  ]);
  if (!customer) throw new HttpError(404, 'Customer not found');
  const today = startOfLocalToday();
  let owed = 0, overdue = 0, overdueCount = 0, openCount = 0;
  for (const o of orders) {
    const bal = conv.fx(o.currency, o.grandTotal - o.paidAmount);
    if (bal <= 0.004) continue;
    owed += bal;
    openCount += 1;
    if (isOverdue(o, today)) {
      overdue += bal;
      overdueCount += 1;
    }
  }
  const termsDays = customer.creditTermsDays ?? defTerms;
  return {
    customerId: customer.id,
    name: customer.name,
    customerType: customer.customerType,
    creditLimit: customer.creditLimit,
    termsDays,
    termsFromCustomer: customer.creditTermsDays !== null,
    owed: r2(owed),
    overdue: r2(overdue),
    overdueCount,
    openCount,
    available: customer.creditLimit === null ? null : r2(customer.creditLimit - owed),
  };
}

/**
 * Called by every sale before it is saved. Returns the due date to store (null when paid in full now).
 * Throws 409 CREDIT_LIMIT when the unpaid part would take the customer over their limit, unless an owner/admin allows it.
 */
export async function prepareSaleAccount(p: {
  companyId: string;
  customerId?: string | null;
  orderTotal: number;
  currency: string;
  payNow?: number;
  confirmed: boolean;
  dueDate?: string | null;
  creditOverride?: boolean;
  companyRole: CompanyRole | null;
  isPlatformAdmin: boolean;
}) {
  const unpaid = p.orderTotal - Math.min(p.payNow ?? 0, p.orderTotal);
  if (unpaid <= 0.004 && !p.dueDate) return { dueDate: null as Date | null };
  const now = new Date();
  if (!p.customerId) return { dueDate: dueDateFor(now, await defaultTermsDays(p.companyId), p.dueDate) };

  const info = await customerCreditInfo(p.companyId, p.customerId);
  if (p.confirmed && info.creditLimit !== null && unpaid > 0.004) {
    const { fx } = await usdConverter(p.companyId);
    const newBalance = r2(info.owed + fx(p.currency, unpaid));
    if (newBalance > info.creditLimit + 0.004) {
      const canAllow = p.isPlatformAdmin || p.companyRole === 'OWNER' || p.companyRole === 'ADMIN';
      if (!(p.creditOverride && canAllow)) {
        throw new HttpError(
          409,
          `${info.name} would owe $${newBalance.toFixed(2)}, over their credit limit of $${info.creditLimit.toFixed(2)}. ` +
            (canAllow ? 'Tick "Allow over credit limit" to sell anyway.' : 'Take payment now, or ask an owner or admin to allow it.'),
          { code: 'CREDIT_LIMIT', creditLimit: info.creditLimit, owed: info.owed, newBalance, over: r2(newBalance - info.creditLimit), canAllow },
        );
      }
    }
  }
  return { dueDate: dueDateFor(now, info.termsDays, p.dueDate) };
}

/* ───────────────────────── Customer statement ───────────────────────── */

export async function customerStatement(companyId: string, customerId: string, from: string, to: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new HttpError(400, 'Dates must be YYYY-MM-DD');
  const start = localMidnight(from);
  const end = new Date(localMidnight(to).getTime() + DAY_MS);
  if (end <= start) throw new HttpError(400, 'The end date is before the start date');

  const [customer, company, orders, conv] = await Promise.all([
    prisma.customer.findFirst({ where: { id: customerId, companyId }, select: { id: true, name: true, nameKm: true, phone: true, email: true, address: true, creditLimit: true, creditTermsDays: true, customerType: true } }),
    prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true, phone: true, address: true, taxIdentifier: true, logoUrl: true } }),
    prisma.salesOrder.findMany({
      where: { companyId, customerId, status: { notIn: ACCOUNT_STATUSES_EXCLUDED }, orderDate: { lt: end } },
      select: { id: true, orderNumber: true, orderDate: true, dueDate: true, grandTotal: true, paidAmount: true, currency: true, isFinanceCharge: true, payments: { select: { id: true, amount: true, currency: true, method: true, reference: true, status: true, createdAt: true } } },
      orderBy: { orderDate: 'asc' },
    }),
    usdConverter(companyId),
  ]);
  if (!customer) throw new HttpError(404, 'Customer not found');
  const { fx } = conv;

  type Line = { date: string; type: 'INVOICE' | 'FINANCE_CHARGE' | 'PAYMENT' | 'CREDIT_NOTE' | 'REFUND'; ref: string; detail: string; charge: number; credit: number; balance: number; dueDate?: string | null };
  const events: Omit<Line, 'balance'>[] = [];
  let opening = 0;
  for (const o of orders) {
    const total = fx(o.currency, o.grandTotal);
    if (o.orderDate < start) opening += total;
    else events.push({ date: o.orderDate.toISOString(), type: o.isFinanceCharge ? 'FINANCE_CHARGE' : 'INVOICE', ref: o.orderNumber, detail: o.isFinanceCharge ? 'Finance charge' : 'Invoice', charge: r2(total), credit: 0, dueDate: o.dueDate?.toISOString() ?? null });
    for (const p of o.payments) {
      if (p.createdAt >= end) continue;
      const amt = fx(p.currency, p.amount); // payments & credit notes are positive, refunds negative
      if (p.createdAt < start) {
        opening -= amt;
        continue;
      }
      const type = p.status === 'CREDIT_NOTE' ? 'CREDIT_NOTE' : amt < 0 ? 'REFUND' : 'PAYMENT';
      events.push({
        date: p.createdAt.toISOString(),
        type,
        ref: p.reference || o.orderNumber,
        detail: type === 'PAYMENT' ? `Payment (${p.method.replace(/_/g, ' ').toLowerCase()}) — ${o.orderNumber}` : type === 'CREDIT_NOTE' ? `Credit note — ${o.orderNumber}` : `Refund paid — ${o.orderNumber}`,
        charge: amt < 0 ? r2(-amt) : 0,
        credit: amt > 0 ? r2(amt) : 0,
      });
    }
  }
  events.sort((a, b) => a.date.localeCompare(b.date));
  let bal = r2(opening);
  const lines: Line[] = events.map((e) => {
    bal = r2(bal + e.charge - e.credit);
    return { ...e, balance: bal };
  });

  // Aging of what is still open at the end of the period (today's view when "to" is today)
  const asOf = end.getTime() - 1;
  const aging = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90: 0 };
  const open: { orderNumber: string; orderDate: string; dueDate: string | null; total: number; balance: number; daysOverdue: number }[] = [];
  for (const o of orders) {
    const paidByEnd = o.payments.filter((p) => p.createdAt < end).reduce((s, p) => s + fx(p.currency, p.amount), 0);
    const b = r2(fx(o.currency, o.grandTotal) - paidByEnd);
    if (b <= 0.004) continue;
    const due = (o.dueDate ?? o.orderDate).getTime();
    const late = due < asOf ? Math.floor((asOf - due) / DAY_MS) + 1 : 0;
    if (late === 0) aging.current += b;
    else if (late <= 30) aging.d1_30 += b;
    else if (late <= 60) aging.d31_60 += b;
    else if (late <= 90) aging.d61_90 += b;
    else aging.d90 += b;
    open.push({ orderNumber: o.orderNumber, orderDate: o.orderDate.toISOString(), dueDate: o.dueDate?.toISOString() ?? null, total: r2(fx(o.currency, o.grandTotal)), balance: b, daysOverdue: late });
  }
  const totals = lines.reduce((a, l) => ({ charges: a.charges + l.charge, credits: a.credits + l.credit }), { charges: 0, credits: 0 });
  return {
    company: { name: company?.displayName || company?.name || '', phone: company?.phone ?? null, address: company?.address ?? null, tin: company?.taxIdentifier ?? null, logoUrl: company?.logoUrl ?? null },
    customer,
    period: { from, to },
    openingBalance: r2(opening),
    lines,
    totals: { charges: r2(totals.charges), credits: r2(totals.credits) },
    closingBalance: bal,
    aging: Object.fromEntries(Object.entries(aging).map(([k, v]) => [k, r2(v)])) as typeof aging,
    openInvoices: open,
    generatedAt: new Date().toISOString(),
  };
}

/** Customers with a balance, for "statements for everyone who owes". */
export async function customersWithBalances(companyId: string) {
  const [orders, conv] = await Promise.all([
    prisma.salesOrder.findMany({
      where: { companyId, customerId: { not: null }, status: { notIn: ACCOUNT_STATUSES_EXCLUDED } },
      select: { customerId: true, customerName: true, grandTotal: true, paidAmount: true, currency: true, dueDate: true, orderDate: true },
    }),
    usdConverter(companyId),
  ]);
  const today = startOfLocalToday();
  const by = new Map<string, { customerId: string; name: string; balance: number; overdue: number; invoices: number }>();
  for (const o of orders) {
    const b = conv.fx(o.currency, o.grandTotal - o.paidAmount);
    if (b <= 0.004) continue;
    const g = by.get(o.customerId!) ?? { customerId: o.customerId!, name: o.customerName, balance: 0, overdue: 0, invoices: 0 };
    g.balance += b;
    g.invoices += 1;
    if (isOverdue(o, today)) g.overdue += b;
    by.set(o.customerId!, g);
  }
  return [...by.values()].map((g) => ({ ...g, balance: r2(g.balance), overdue: r2(g.overdue) })).sort((a, b) => b.balance - a.balance);
}

/* ───────────────────────── Income Tracker ───────────────────────── */

/**
 * Four boxes like QuickBooks: Unbilled (accepted quotes + pending orders not yet a sale), Unpaid (not due yet),
 * Overdue, and Paid in the last 30 days — with the rows behind each box.
 */
export async function incomeTracker(companyId: string) {
  const since = new Date(Date.now() - 30 * DAY_MS);
  const [orders, quotes, payments, conv] = await Promise.all([
    prisma.salesOrder.findMany({
      where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] } },
      select: { id: true, orderNumber: true, orderDate: true, dueDate: true, customerId: true, customerName: true, customerPhone: true, grandTotal: true, paidAmount: true, currency: true, status: true, paymentStatus: true, isFinanceCharge: true },
      orderBy: { orderDate: 'desc' },
      take: 5000,
    }),
    prisma.crmQuotation.findMany({
      where: { companyId, orderId: null, status: { in: ['ACCEPTED', 'ACCEPTING', 'SENT'] } },
      select: { id: true, quoteNumber: true, customerId: true, status: true, grandTotal: true, currency: true, createdAt: true, validUntil: true },
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
    prisma.commercePayment.findMany({
      where: { companyId, createdAt: { gte: since }, amount: { gt: 0 }, status: { notIn: ['CREDIT_NOTE', 'REFUNDED'] } },
      select: { id: true, amount: true, currency: true, method: true, createdAt: true, order: { select: { id: true, orderNumber: true, customerName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
    usdConverter(companyId),
  ]);
  const { fx } = conv;
  const today = startOfLocalToday();
  const custIds = [...new Set(quotes.map((q) => q.customerId).filter((x): x is string => !!x))];
  const names = new Map((custIds.length ? await prisma.customer.findMany({ where: { companyId, id: { in: custIds } }, select: { id: true, name: true } }) : []).map((c) => [c.id, c.name]));

  type Row = { kind: 'QUOTE' | 'ORDER'; id: string; number: string; customerId: string | null; customerName: string; phone?: string | null; date: string; dueDate: string | null; amount: number; balance: number; status: string; daysOverdue: number; isFinanceCharge?: boolean };
  const unbilled: Row[] = [];
  const unpaid: Row[] = [];
  const overdue: Row[] = [];
  for (const q of quotes) {
    if (q.status === 'SENT') continue; // only accepted (customer said yes) is "unbilled"
    unbilled.push({ kind: 'QUOTE', id: q.id, number: q.quoteNumber, customerId: q.customerId, customerName: (q.customerId && names.get(q.customerId)) || '—', date: q.createdAt.toISOString(), dueDate: null, amount: r2(fx(q.currency, q.grandTotal)), balance: r2(fx(q.currency, q.grandTotal)), status: q.status, daysOverdue: 0 });
  }
  for (const o of orders) {
    const amount = r2(fx(o.currency, o.grandTotal));
    const balance = r2(fx(o.currency, o.grandTotal - o.paidAmount));
    const base = { kind: 'ORDER' as const, id: o.id, number: o.orderNumber, customerId: o.customerId, customerName: o.customerName, phone: o.customerPhone, date: o.orderDate.toISOString(), dueDate: o.dueDate?.toISOString() ?? null, amount, balance, status: o.status, isFinanceCharge: o.isFinanceCharge };
    if (o.status === 'PENDING') {
      unbilled.push({ ...base, daysOverdue: 0 });
      continue;
    }
    if (balance <= 0.004) continue;
    if (isOverdue(o, today)) overdue.push({ ...base, daysOverdue: daysOverdue(o, today) });
    else unpaid.push({ ...base, daysOverdue: 0 });
  }
  overdue.sort((a, b) => b.daysOverdue - a.daysOverdue);
  unpaid.sort((a, b) => (a.dueDate ?? a.date).localeCompare(b.dueDate ?? b.date));
  const paid = payments.map((p) => ({ kind: 'PAYMENT' as const, id: p.id, number: p.order.orderNumber, orderId: p.order.id, customerName: p.order.customerName, date: p.createdAt.toISOString(), amount: r2(fx(p.currency, p.amount)), method: p.method }));
  const sum = (xs: { balance?: number; amount: number }[], k: 'balance' | 'amount') => r2(xs.reduce((s, x) => s + ((x as Record<string, number>)[k] ?? 0), 0));
  return {
    boxes: {
      unbilled: { count: unbilled.length, amount: sum(unbilled, 'amount') },
      unpaid: { count: unpaid.length, amount: sum(unpaid, 'balance') },
      overdue: { count: overdue.length, amount: sum(overdue, 'balance') },
      paid: { count: paid.length, amount: sum(paid, 'amount') },
    },
    unbilled,
    unpaid,
    overdue,
    paid,
  };
}

/* ───────────────────────── Fulfillment worksheet ───────────────────────── */

/**
 * Open orders whose stock has not been taken out yet, with what can be shipped from stock on hand.
 * Orders are filled oldest first, so stock "belongs" to earlier orders before later ones.
 */
export async function fulfillmentWorksheet(companyId: string) {
  const orders = await prisma.salesOrder.findMany({
    where: { companyId, stockDeducted: false, status: { in: ['PENDING', 'CONFIRMED'] }, archivedAt: null },
    select: {
      id: true, orderNumber: true, orderDate: true, status: true, channel: true, customerName: true, customerPhone: true, grandTotal: true, paidAmount: true, currency: true, paymentStatus: true, stockHeld: true,
      items: { select: { id: true, productId: true, productName: true, sku: true, quantity: true, fulfilledQty: true } },
    },
    orderBy: { orderDate: 'asc' },
    take: 500,
  });
  const ids = [...new Set(orders.flatMap((o) => o.items.map((i) => i.productId).filter((x): x is string => !!x)))];
  const prods = ids.length
    ? await prisma.product.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, name: true, stockQty: true, reservedQty: true, trackInventory: true, allowNegativeStock: true, purchaseCost: true, imageUrl: true } })
    : [];
  const left = new Map(prods.map((p) => [p.id, p.stockQty]));
  const pmap = new Map(prods.map((p) => [p.id, p]));
  const { fx } = await usdConverter(companyId);

  const rows = orders.map((o) => {
    let full = true, any = false, missingCost = false;
    const lines = o.items.map((it) => {
      const need = Math.max(0, it.quantity - it.fulfilledQty);
      const p = it.productId ? pmap.get(it.productId) : null;
      if (!p || !p.trackInventory || p.allowNegativeStock) {
        any = any || need > 0;
        return { ...it, need, onHand: p?.stockQty ?? null, canShip: need, tracked: false };
      }
      if (p.purchaseCost === null || p.purchaseCost <= 0) missingCost = true;
      const avail = Math.max(0, left.get(p.id) ?? 0);
      const canShip = Math.min(need, avail);
      if (canShip < need) full = false;
      if (canShip > 0) any = true;
      return { ...it, need, onHand: p.stockQty, canShip, tracked: true };
    });
    // Reserve only for orders that can go in full (that is what "Ship now" does)
    if (full) for (const l of lines) if (l.tracked && l.productId) left.set(l.productId, (left.get(l.productId) ?? 0) - l.need);
    return {
      id: o.id,
      orderNumber: o.orderNumber,
      orderDate: o.orderDate.toISOString(),
      status: o.status,
      channel: o.channel,
      customerName: o.customerName,
      customerPhone: o.customerPhone,
      total: r2(fx(o.currency, o.grandTotal)),
      paid: r2(fx(o.currency, o.paidAmount)),
      paymentStatus: o.paymentStatus,
      readiness: full ? ('READY' as const) : any ? ('PARTIAL' as const) : ('WAITING' as const),
      missingCost,
      lines,
    };
  });
  const short = new Map<string, { productId: string; name: string; onHand: number; needed: number }>();
  for (const r of rows)
    for (const l of r.lines)
      if (l.tracked && l.productId && l.canShip < l.need) {
        const p = pmap.get(l.productId)!;
        const g = short.get(l.productId) ?? { productId: l.productId, name: p.name, onHand: p.stockQty, needed: 0 };
        g.needed += l.need;
        short.set(l.productId, g);
      }
  return {
    orders: rows,
    counts: { ready: rows.filter((r) => r.readiness === 'READY').length, partial: rows.filter((r) => r.readiness === 'PARTIAL').length, waiting: rows.filter((r) => r.readiness === 'WAITING').length },
    shortages: [...short.values()].map((s) => ({ ...s, toOrder: Math.max(0, s.needed - s.onHand) })).sort((a, b) => b.toOrder - a.toOrder),
  };
}
