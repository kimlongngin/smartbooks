import { prisma, HttpError } from './core';

/**
 * Sales report: one period (with the same-length period before it for comparison), in USD.
 * Counts sales that went ahead: not PENDING (not yet confirmed), CANCELLED or REFUNDED.
 * Pending and cancelled orders are reported separately so nothing is hidden.
 * Days, weekdays and hours are Cambodia time (UTC+7, no daylight saving).
 */

const TZ_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const NOT_SALES = new Set(['PENDING', 'CANCELLED', 'REFUNDED']);

const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (part: number, whole: number) => (whole ? r2((part / whole) * 100) : 0);
/** YYYY-MM-DD → UTC instant of local midnight */
const localMidnight = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) - TZ_MS);
const localYmd = (d: Date) => new Date(d.getTime() + TZ_MS).toISOString().slice(0, 10);
const localYm = (d: Date) => localYmd(d).slice(0, 7);

export interface SalesReportFilters {
  from: string; // YYYY-MM-DD (local, inclusive)
  to: string; // YYYY-MM-DD (local, inclusive)
  channel?: string;
  sellerId?: string;
}

type OrderRow = Awaited<ReturnType<typeof loadOrders>>[number];

async function loadOrders(companyId: string, start: Date, end: Date, f: SalesReportFilters) {
  return prisma.salesOrder.findMany({
    where: {
      companyId,
      orderDate: { gte: start, lt: end },
      ...(f.channel ? { channel: f.channel } : {}),
      ...(f.sellerId ? { sellerId: f.sellerId } : {}),
    },
    select: {
      id: true,
      orderNumber: true,
      orderDate: true,
      status: true,
      paymentStatus: true,
      channel: true,
      currency: true,
      subtotal: true,
      discountAmount: true,
      taxAmount: true,
      grandTotal: true,
      paidAmount: true,
      customerId: true,
      customerName: true,
      customerPhone: true,
      sellerId: true,
      sellerName: true,
      items: {
        select: {
          productId: true,
          sku: true,
          productName: true,
          quantity: true,
          unitPrice: true,
          unitCost: true,
          discountAmount: true,
          lineTotal: true,
          product: { select: { imageUrl: true, nameKm: true, category: { select: { id: true, name: true } } } },
        },
      },
    },
    orderBy: { orderDate: 'desc' },
  });
}

/** Profit of one order, counted only on lines with a known cost, after their share of the order discount. */
function orderProfit(o: OrderRow, fx: (cur: string, n: number) => number) {
  const lineSum = o.items.reduce((s, it) => s + it.lineTotal, 0);
  const keep = lineSum ? Math.max(0, 1 - o.discountAmount / lineSum) : 1;
  let profit = 0, costedNet = 0;
  for (const it of o.items) {
    if (it.unitCost === null || it.unitCost === undefined) continue;
    const net = it.lineTotal * keep;
    costedNet += fx(o.currency, net);
    profit += fx(o.currency, net - it.unitCost * it.quantity);
  }
  return { profit, costedNet };
}

/** Headline numbers for a set of orders (already converted with fx). */
function summarize(orders: OrderRow[], fx: (cur: string, n: number) => number) {
  let revenue = 0, discounts = 0, tax = 0, paid = 0, items = 0, costedRevenue = 0, lineRevenue = 0, grossProfit = 0, netCosted = 0;
  const customers = new Set<string>();
  for (const o of orders) {
    revenue += fx(o.currency, o.grandTotal);
    tax += fx(o.currency, o.taxAmount);
    paid += fx(o.currency, Math.min(o.paidAmount, o.grandTotal));
    discounts += fx(o.currency, o.discountAmount);
    customers.add(o.customerId ?? `${o.customerName}|${o.customerPhone ?? ''}`.toLowerCase());
    for (const it of o.items) {
      items += it.quantity;
      discounts += fx(o.currency, it.discountAmount);
      const line = fx(o.currency, it.lineTotal);
      lineRevenue += line;
      if (it.unitCost !== null && it.unitCost !== undefined) costedRevenue += line;
    }
    const op = orderProfit(o, fx);
    grossProfit += op.profit;
    netCosted += op.costedNet;
  }
  return {
    revenue: r2(revenue),
    netSales: r2(revenue - tax),
    orders: orders.length,
    avgOrder: orders.length ? r2(revenue / orders.length) : 0,
    itemsSold: items,
    customers: customers.size,
    discounts: r2(discounts),
    tax: r2(tax),
    collected: r2(paid),
    outstanding: r2(Math.max(0, revenue - paid)),
    grossProfit: r2(grossProfit),
    marginPct: pct(grossProfit, netCosted),
    costCoveragePct: pct(costedRevenue, lineRevenue),
  };
}


export async function buildSalesReport(companyId: string, f: SalesReportFilters) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.from) || !/^\d{4}-\d{2}-\d{2}$/.test(f.to)) throw new HttpError(400, 'Dates must be YYYY-MM-DD');
  const start = localMidnight(f.from);
  const end = new Date(localMidnight(f.to).getTime() + DAY_MS);
  if (end <= start) throw new HttpError(400, 'The end date is before the start date');
  const days = Math.round((end.getTime() - start.getTime()) / DAY_MS);
  if (days > 732) throw new HttpError(400, 'Choose two years or less');
  const prevStart = new Date(start.getTime() - days * DAY_MS);

  const [setting, all, prevAll, payments, refunds, sellers] = await Promise.all([
    prisma.documentStudioSetting.findUnique({ where: { companyId }, select: { exchangeRateKhr: true } }),
    loadOrders(companyId, start, end, f),
    loadOrders(companyId, prevStart, start, f),
    prisma.commercePayment.findMany({
      where: { companyId, createdAt: { gte: start, lt: end }, amount: { gt: 0 }, status: { notIn: ['REFUNDED', 'CREDIT_NOTE'] }, ...(f.channel || f.sellerId ? { order: { ...(f.channel ? { channel: f.channel } : {}), ...(f.sellerId ? { sellerId: f.sellerId } : {}) } } : {}) },
      select: { amount: true, currency: true, method: true },
    }),
    prisma.commercePayment.findMany({
      where: { companyId, createdAt: { gte: start, lt: end }, OR: [{ status: { in: ['REFUNDED', 'CREDIT_NOTE'] } }, { amount: { lt: 0 } }] },
      select: { amount: true, currency: true },
    }),
    prisma.salesOrder.findMany({ where: { companyId, sellerId: { not: null } }, distinct: ['sellerId'], select: { sellerId: true, sellerName: true } }),
  ]);
  const rate = setting?.exchangeRateKhr || 4100;
  const fx = (cur: string, n: number) => (cur === 'KHR' ? n / rate : n);

  const sales = all.filter((o) => !NOT_SALES.has(o.status));
  const prevSales = prevAll.filter((o) => !NOT_SALES.has(o.status));
  const pending = all.filter((o) => o.status === 'PENDING');
  const cancelled = all.filter((o) => o.status === 'CANCELLED' || o.status === 'REFUNDED');

  const kpis = summarize(sales, fx);
  const prev = summarize(prevSales, fx);

  // ── Trend (by day, or by month for long ranges) with the previous period alongside ──
  const monthly = days > 92;
  const buckets: { key: string; label: string; revenue: number; orders: number; profit: number; prevRevenue: number }[] = [];
  const idx = new Map<string, number>();
  if (monthly) {
    const d = new Date(Date.parse(`${f.from.slice(0, 7)}-01T00:00:00Z`));
    const last = f.to.slice(0, 7);
    while (d.toISOString().slice(0, 7) <= last) {
      const key = d.toISOString().slice(0, 7);
      idx.set(key, buckets.length);
      buckets.push({ key, label: key, revenue: 0, orders: 0, profit: 0, prevRevenue: 0 });
      d.setUTCMonth(d.getUTCMonth() + 1);
    }
  } else {
    for (let i = 0; i < days; i++) {
      const key = localYmd(new Date(start.getTime() + i * DAY_MS));
      idx.set(key, buckets.length);
      buckets.push({ key, label: key, revenue: 0, orders: 0, profit: 0, prevRevenue: 0 });
    }
  }
  const lineProfit = (o: OrderRow) => orderProfit(o, fx).profit;
  for (const o of sales) {
    const i = idx.get(monthly ? localYm(o.orderDate) : localYmd(o.orderDate));
    if (i === undefined) continue;
    buckets[i].revenue += fx(o.currency, o.grandTotal);
    buckets[i].orders += 1;
    buckets[i].profit += lineProfit(o);
  }
  for (const o of prevSales) {
    // same position in the previous period
    const offsetDays = Math.floor((o.orderDate.getTime() - prevStart.getTime()) / DAY_MS);
    const i = monthly ? Math.floor((offsetDays / days) * buckets.length) : offsetDays;
    if (i >= 0 && i < buckets.length) buckets[i].prevRevenue += fx(o.currency, o.grandTotal);
  }
  const trend = buckets.map((b) => ({ ...b, revenue: r2(b.revenue), profit: r2(b.profit), prevRevenue: r2(b.prevRevenue) }));

  // ── When people buy: weekday × hour ──
  const heat: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  const heatOrders: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const o of sales) {
    const local = new Date(o.orderDate.getTime() + TZ_MS);
    heat[local.getUTCDay()][local.getUTCHours()] += fx(o.currency, o.grandTotal);
    heatOrders[local.getUTCDay()][local.getUTCHours()] += 1;
  }

  // ── Breakdowns ──
  const group = <T extends { revenue: number; orders: number }>(map: Map<string, T>, key: string, init: () => T) => {
    let g = map.get(key);
    if (!g) map.set(key, (g = init()));
    return g;
  };
  const byChannel = new Map<string, { channel: string; revenue: number; orders: number }>();
  const bySeller = new Map<string, { sellerId: string | null; name: string; revenue: number; orders: number; items: number; profit: number }>();
  const byCustomer = new Map<string, { customerId: string | null; name: string; phone: string | null; revenue: number; orders: number; outstanding: number; lastOrder: Date }>();
  const byProduct = new Map<string, { productId: string | null; sku: string | null; name: string; nameKm: string | null; imageUrl: string | null; category: string | null; qty: number; revenue: number; orders: number; cost: number; costed: boolean; avgPrice: number }>();
  const byCategory = new Map<string, { category: string; revenue: number; orders: number; qty: number }>();
  const byPayStatus = new Map<string, { status: string; revenue: number; orders: number; outstanding: number }>();

  for (const o of sales) {
    const total = fx(o.currency, o.grandTotal);
    const due = Math.max(0, total - fx(o.currency, o.paidAmount));
    const ch = group(byChannel, o.channel, () => ({ channel: o.channel, revenue: 0, orders: 0 }));
    ch.revenue += total;
    ch.orders += 1;

    const sk = o.sellerId ?? `name:${o.sellerName ?? ''}`;
    const se = group(bySeller, sk, () => ({ sellerId: o.sellerId, name: o.sellerName || '—', revenue: 0, orders: 0, items: 0, profit: 0 }));
    se.revenue += total;
    se.orders += 1;
    se.items += o.items.reduce((s, it) => s + it.quantity, 0);
    se.profit += lineProfit(o);

    const ck = o.customerId ?? `${o.customerName}|${o.customerPhone ?? ''}`.toLowerCase();
    const cu = group(byCustomer, ck, () => ({ customerId: o.customerId, name: o.customerName || '—', phone: o.customerPhone, revenue: 0, orders: 0, outstanding: 0, lastOrder: o.orderDate }));
    cu.revenue += total;
    cu.orders += 1;
    cu.outstanding += due;
    if (o.orderDate > cu.lastOrder) cu.lastOrder = o.orderDate;

    const ps = group(byPayStatus, o.paymentStatus, () => ({ status: o.paymentStatus, revenue: 0, orders: 0, outstanding: 0 }));
    ps.revenue += total;
    ps.orders += 1;
    ps.outstanding += due;

    // order discount spread over its lines by value
    const lineSum = o.items.reduce((s, it) => s + it.lineTotal, 0);
    const keep = lineSum ? Math.max(0, 1 - o.discountAmount / lineSum) : 1;
    const seenCats = new Set<string>();
    for (const it of o.items) {
      const pk = it.productId ?? `name:${it.productName}`;
      const p = group(byProduct, pk, () => ({
        productId: it.productId,
        sku: it.sku,
        name: it.productName,
        nameKm: it.product?.nameKm ?? null,
        imageUrl: it.product?.imageUrl ?? null,
        category: it.product?.category?.name ?? null,
        qty: 0,
        revenue: 0,
        orders: 0,
        cost: 0,
        costed: true,
        avgPrice: 0,
      }));
      const line = fx(o.currency, it.lineTotal * keep);
      p.qty += it.quantity;
      p.revenue += line;
      p.orders += 1;
      if (it.unitCost === null || it.unitCost === undefined) p.costed = false;
      else p.cost += fx(o.currency, it.unitCost * it.quantity);

      const cat = it.product?.category?.name ?? '';
      const c = group(byCategory, cat, () => ({ category: cat, revenue: 0, orders: 0, qty: 0 }));
      c.revenue += line;
      c.qty += it.quantity;
      if (!seenCats.has(cat)) {
        c.orders += 1;
        seenCats.add(cat);
      }
    }
  }

  const byMethod = new Map<string, number>();
  for (const p of payments) byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + fx(p.currency, p.amount));
  const refundTotal = refunds.reduce((s, p) => s + Math.abs(fx(p.currency, p.amount)), 0);

  // New vs returning: customers whose first ever sale falls in this period
  const custIds = [...new Set(sales.map((o) => o.customerId).filter((x): x is string => Boolean(x)))];
  const earlier = custIds.length
    ? await prisma.salesOrder.findMany({
        where: { companyId, customerId: { in: custIds }, orderDate: { lt: start }, status: { notIn: [...NOT_SALES] } },
        distinct: ['customerId'],
        select: { customerId: true },
      })
    : [];
  const returning = new Set(earlier.map((e) => e.customerId));
  const newCustomers = custIds.filter((id) => !returning.has(id)).length;

  const sortRev = <T extends { revenue: number }>(xs: T[]) => xs.sort((a, b) => b.revenue - a.revenue);
  const rev = kpis.revenue || 1;

  return {
    period: { from: f.from, to: f.to, days, granularity: monthly ? 'month' : 'day', previous: { from: localYmd(prevStart), to: localYmd(new Date(start.getTime() - 1)) } },
    currency: 'USD',
    exchangeRateKhr: rate,
    kpis: {
      ...kpis,
      newCustomers,
      returningCustomers: custIds.length - newCustomers,
      refunds: r2(refundTotal),
      pending: { orders: pending.length, value: r2(pending.reduce((s, o) => s + fx(o.currency, o.grandTotal), 0)) },
      cancelled: { orders: cancelled.length, value: r2(cancelled.reduce((s, o) => s + fx(o.currency, o.grandTotal), 0)) },
    },
    previous: prev,
    trend,
    heatmap: { revenue: heat.map((row) => row.map(r2)), orders: heatOrders },
    channels: sortRev([...byChannel.values()]).map((c) => ({ ...c, revenue: r2(c.revenue), share: pct(c.revenue, rev) })),
    paymentMethods: [...byMethod.entries()].map(([method, amount]) => ({ method, amount: r2(amount) })).sort((a, b) => b.amount - a.amount),
    paymentStatus: [...byPayStatus.values()].map((p) => ({ ...p, revenue: r2(p.revenue), outstanding: r2(p.outstanding) })),
    products: sortRev([...byProduct.values()]).slice(0, 100).map((p) => ({
      ...p,
      revenue: r2(p.revenue),
      cost: p.costed ? r2(p.cost) : null,
      profit: p.costed ? r2(p.revenue - p.cost) : null,
      marginPct: p.costed ? pct(p.revenue - p.cost, p.revenue) : null,
      avgPrice: p.qty ? r2(p.revenue / p.qty) : 0,
      share: pct(p.revenue, rev),
    })),
    categories: sortRev([...byCategory.values()]).map((c) => ({ ...c, revenue: r2(c.revenue), share: pct(c.revenue, rev) })),
    customers: sortRev([...byCustomer.values()]).slice(0, 50).map((c) => ({ ...c, revenue: r2(c.revenue), outstanding: r2(c.outstanding), avgOrder: r2(c.revenue / c.orders), lastOrder: c.lastOrder.toISOString() })),
    sellers: sortRev([...bySeller.values()]).map((s) => ({ ...s, revenue: r2(s.revenue), profit: r2(s.profit), avgOrder: r2(s.revenue / s.orders), share: pct(s.revenue, rev) })),
    orders: all.slice(0, 300).map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      orderDate: o.orderDate.toISOString(),
      customerName: o.customerName,
      channel: o.channel,
      sellerName: o.sellerName,
      items: o.items.reduce((s, it) => s + it.quantity, 0),
      total: r2(fx(o.currency, o.grandTotal)),
      paid: r2(fx(o.currency, o.paidAmount)),
      status: o.status,
      paymentStatus: o.paymentStatus,
      counted: !NOT_SALES.has(o.status),
    })),
    ordersTruncated: all.length > 300,
    filterOptions: {
      sellers: sellers.filter((s) => s.sellerId).map((s) => ({ id: s.sellerId as string, name: s.sellerName || '—' })),
    },
  };
}
