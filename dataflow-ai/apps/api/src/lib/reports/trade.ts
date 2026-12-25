/** Customers & Receivables, Sales, Jobs/Time, Vendors & Payables, Purchases. */
import { prisma } from '../core';
import {
  AGING,
  AGING_COLS,
  C,
  NOT_SALE_STATUSES,
  agingOf,
  asOfText,
  c,
  data,
  groupBy,
  header,
  inRange,
  n,
  pct,
  r2,
  rangeText,
  subtotal,
  total,
  ymd,
  type AgingKey,
  type ReportBody,
  type ReportCtx,
  type ReportDef,
  type ReportRow,
} from './core';

// ── receivables ─────────────────────────────────────────────────────────────

interface OpenInvoice {
  id: string;
  num: string;
  customerId: string | null;
  customer: string;
  phone: string | null;
  date: Date;
  due: Date;
  total: number;
  open: number;
}

/** Sales with money still to collect, as of the report date (payments and credit notes to date). */
async function openInvoices(ctx: ReportCtx): Promise<OpenInvoice[]> {
  const orders = await prisma.salesOrder.findMany({
    where: {
      companyId: ctx.companyId,
      status: { notIn: ['CANCELLED', 'REFUNDED'] },
      orderDate: { lte: ctx.to },
      ...(ctx.params.customerId ? { customerId: ctx.params.customerId } : {}),
    },
    select: { id: true, orderNumber: true, customerId: true, customerName: true, customerPhone: true, orderDate: true, dueDate: true, grandTotal: true, paidAmount: true, customer: { select: { creditTermsDays: true } } },
  });
  const owed = orders.filter((o) => o.grandTotal - o.paidAmount > 0.004);
  const credits = owed.length
    ? await prisma.commercePayment.groupBy({ by: ['orderId'], where: { companyId: ctx.companyId, orderId: { in: owed.map((o) => o.id) }, status: 'CREDIT_NOTE' }, _sum: { amount: true } })
    : [];
  const cn = new Map(credits.map((x) => [x.orderId, n(x._sum.amount)]));
  return owed
    .map((o) => {
      const due = o.dueDate ?? new Date(o.orderDate.getTime() + (o.customer?.creditTermsDays ?? 0) * 86400_000);
      return { id: o.id, num: o.orderNumber, customerId: o.customerId, customer: o.customerName || 'Walk-in', phone: o.customerPhone, date: o.orderDate, due, total: o.grandTotal, open: r2(o.grandTotal - o.paidAmount - (cn.get(o.id) ?? 0)) };
    })
    .filter((o) => o.open > 0.004)
    .sort((a, b) => a.due.getTime() - b.due.getTime());
}

const blankAging = () => Object.fromEntries([...AGING, 'total'].map((k) => [k, 0])) as Record<AgingKey | 'total', number>;

function agingSummary(items: Array<{ name: string; id: string | null; due: Date; open: number }>, asOf: Date, linkKind: 'customer' | 'vendor'): ReportRow[] {
  const by = groupBy(items, (x) => x.name);
  const rows: ReportRow[] = [];
  const tot = blankAging();
  for (const [name, list] of [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const v = blankAging();
    for (const it of list) {
      const { key } = agingOf(it.due, asOf);
      v[key] = r2(v[key] + it.open);
      v.total = r2(v.total + it.open);
    }
    for (const k of Object.keys(v) as Array<keyof typeof v>) tot[k] = r2(tot[k] + v[k]);
    const id = list[0].id;
    rows.push(data({ name, ...v }, 0, id ? { kind: linkKind, id } : undefined));
  }
  rows.push(total({ name: 'TOTAL', ...tot }));
  return rows;
}

function agingDetail(items: Array<{ id: string; type: string; num: string; name: string; date: Date; due: Date; open: number }>, asOf: Date, linkKind: 'order' | 'bill'): ReportRow[] {
  const rows: ReportRow[] = [];
  const labels: Record<AgingKey, string> = { current: 'Current', d1_30: '1 - 30 days past due', d31_60: '31 - 60 days past due', d61_90: '61 - 90 days past due', d90: '> 90 days past due' };
  let grand = 0;
  for (const key of AGING) {
    const list = items.map((x) => ({ ...x, ag: agingOf(x.due, asOf) })).filter((x) => x.ag.key === key);
    if (!list.length) continue;
    rows.push(header(labels[key]));
    let t = 0;
    for (const x of list) {
      t = r2(t + x.open);
      rows.push(data({ type: x.type, date: ymd(x.date), num: x.num, name: x.name, due: ymd(x.due), aging: x.ag.days, open: x.open }, 1, { kind: linkKind, id: x.id }));
    }
    rows.push(subtotal({ name: `Total ${labels[key]}`, open: t }));
    grand = r2(grand + t);
  }
  rows.push(total({ name: 'TOTAL', open: grand }));
  return rows;
}

const AGING_DETAIL_COLS = [C.type(), C.date(), C.num(), C.name(), C.date('due', 'Due Date', 'ថ្ងៃកំណត់'), c('aging', 'Aging', 'ចំនួនថ្ងៃ', 'number'), C.amount('open', 'Open Balance', 'សមតុល្យនៅសល់')];

async function arAgingSummary(ctx: ReportCtx): Promise<ReportBody> {
  const inv = await openInvoices(ctx);
  return { subtitle: asOfText(ctx), columns: [C.name('Customer', 'អតិថិជន'), ...AGING_COLS, C.amount('total', 'TOTAL', 'សរុប')], rows: agingSummary(inv.map((i) => ({ name: i.customer, id: i.customerId, due: i.due, open: i.open })), ctx.to, 'customer') };
}
async function arAgingDetail(ctx: ReportCtx): Promise<ReportBody> {
  const inv = await openInvoices(ctx);
  return { subtitle: asOfText(ctx), columns: AGING_DETAIL_COLS, rows: agingDetail(inv.map((i) => ({ id: i.id, type: 'Invoice', num: i.num, name: i.customer, date: i.date, due: i.due, open: i.open })), ctx.to, 'order') };
}
async function customerBalanceSummary(ctx: ReportCtx): Promise<ReportBody> {
  const inv = await openInvoices(ctx);
  const by = groupBy(inv, (i) => i.customer);
  const rows: ReportRow[] = [...by.entries()]
    .map(([name, list]) => ({ name, id: list[0].customerId, count: list.length, bal: r2(list.reduce((s, x) => s + x.open, 0)) }))
    .sort((a, b) => b.bal - a.bal)
    .map((x) => data({ name: x.name, count: x.count, balance: x.bal }, 0, x.id ? { kind: 'customer', id: x.id } : undefined));
  rows.push(total({ name: 'TOTAL', count: inv.length, balance: r2(inv.reduce((s, x) => s + x.open, 0)) }));
  return { subtitle: asOfText(ctx), columns: [C.name('Customer', 'អតិថិជន'), c('count', 'Open invoices', 'វិក្កយបត្រនៅជំពាក់', 'number'), C.balance()], rows };
}
async function customerBalanceDetail(ctx: ReportCtx): Promise<ReportBody> {
  const where = { companyId: ctx.companyId, ...(ctx.params.customerId ? { customerId: ctx.params.customerId } : {}) };
  const [orders, pays] = await Promise.all([
    prisma.salesOrder.findMany({ where: { ...where, status: { notIn: ['CANCELLED', 'REFUNDED'] }, orderDate: inRange(ctx) }, select: { id: true, orderNumber: true, customerId: true, customerName: true, orderDate: true, grandTotal: true } }),
    prisma.commercePayment.findMany({
      where: { companyId: ctx.companyId, createdAt: inRange(ctx), status: { in: ['VERIFIED', 'CREDIT_NOTE'] }, order: ctx.params.customerId ? { customerId: ctx.params.customerId } : {} },
      select: { id: true, orderId: true, amount: true, method: true, status: true, createdAt: true, order: { select: { orderNumber: true, customerId: true, customerName: true } } },
    }),
  ]);
  type T = { cust: string; custId: string | null; date: Date; type: string; num: string; amt: number; link: { kind: 'order'; id: string } };
  const txns: T[] = [
    ...orders.map((o) => ({ cust: o.customerName || 'Walk-in', custId: o.customerId, date: o.orderDate, type: 'Invoice', num: o.orderNumber, amt: o.grandTotal, link: { kind: 'order' as const, id: o.id } })),
    ...pays.map((p) => ({ cust: p.order?.customerName || 'Walk-in', custId: p.order?.customerId ?? null, date: p.createdAt, type: p.status === 'CREDIT_NOTE' ? 'Credit Memo' : `Payment (${p.method})`, num: p.order?.orderNumber ?? '', amt: -n(p.amount), link: { kind: 'order' as const, id: p.orderId } })),
  ];
  const by = groupBy(txns.sort((a, b) => a.cust.localeCompare(b.cust) || a.date.getTime() - b.date.getTime()), (t) => t.cust);
  const rows: ReportRow[] = [];
  let grand = 0;
  for (const [cust, list] of by) {
    rows.push({ ...header(cust), ...(list[0].custId ? { link: { kind: 'customer' as const, id: list[0].custId } } : {}) });
    let bal = 0;
    for (const t of list) {
      bal = r2(bal + t.amt);
      rows.push(data({ type: t.type, date: ymd(t.date), num: t.num, amount: r2(t.amt), balance: bal }, 1, t.link));
    }
    rows.push(subtotal({ name: `Total ${cust}`, amount: bal, balance: bal }));
    grand = r2(grand + bal);
  }
  rows.push(total({ name: 'TOTAL', amount: grand }));
  return { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.name(), C.amount(), C.balance()], rows, notes: ['Net change in the period: invoices less payments and credit memos.'] };
}
async function openInvoicesReport(ctx: ReportCtx): Promise<ReportBody> {
  const inv = await openInvoices(ctx);
  const by = groupBy(inv, (i) => i.customer);
  const rows: ReportRow[] = [];
  for (const [cust, list] of [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    rows.push({ ...header(cust), ...(list[0].customerId ? { link: { kind: 'customer' as const, id: list[0].customerId } } : {}) });
    for (const i of list) rows.push(data({ type: 'Invoice', date: ymd(i.date), num: i.num, due: ymd(i.due), aging: agingOf(i.due, ctx.to).days, amount: i.total, open: i.open }, 1, { kind: 'order', id: i.id }));
    rows.push(subtotal({ name: `Total ${cust}`, amount: r2(list.reduce((s, x) => s + x.total, 0)), open: r2(list.reduce((s, x) => s + x.open, 0)) }));
  }
  rows.push(total({ name: 'TOTAL', amount: r2(inv.reduce((s, x) => s + x.total, 0)), open: r2(inv.reduce((s, x) => s + x.open, 0)) }));
  return { subtitle: asOfText(ctx), columns: [C.type(), C.date(), C.num(), C.name(), C.date('due', 'Due Date', 'ថ្ងៃកំណត់'), c('aging', 'Aging', 'ចំនួនថ្ងៃ', 'number'), C.amount('amount', 'Amount', 'ចំនួន'), C.amount('open', 'Open Balance', 'នៅសល់')], rows };
}
async function collections(ctx: ReportCtx): Promise<ReportBody> {
  const inv = (await openInvoices(ctx)).filter((i) => i.due.getTime() < ctx.to.getTime() - 86400_000 + 1);
  const ids = [...new Set(inv.map((i) => i.customerId).filter((x): x is string => !!x))];
  const custs = ids.length ? await prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, phone: true, email: true } }) : [];
  const cm = new Map(custs.map((x) => [x.id, x]));
  const by = groupBy(inv, (i) => i.customer);
  const rows: ReportRow[] = [];
  for (const [cust, list] of by) {
    const info = list[0].customerId ? cm.get(list[0].customerId) : undefined;
    rows.push({ cells: { name: cust, phone: info?.phone ?? list[0].phone ?? '', email: info?.email ?? '' }, level: 0, kind: 'header', ...(list[0].customerId ? { link: { kind: 'customer' as const, id: list[0].customerId } } : {}) });
    for (const i of list) rows.push(data({ num: i.num, date: ymd(i.date), due: ymd(i.due), aging: agingOf(i.due, ctx.to).days, open: i.open }, 1, { kind: 'order', id: i.id }));
    rows.push(subtotal({ name: `Total ${cust}`, open: r2(list.reduce((s, x) => s + x.open, 0)) }));
  }
  rows.push(total({ name: 'TOTAL', open: r2(inv.reduce((s, x) => s + x.open, 0)) }));
  return { subtitle: asOfText(ctx), columns: [C.name('Customer', 'អតិថិជន'), c('phone', 'Phone', 'ទូរស័ព្ទ'), c('email', 'Email', 'អ៊ីមែល'), C.num(), C.date(), C.date('due', 'Due Date', 'ថ្ងៃកំណត់'), c('aging', 'Days overdue', 'ហួសថ្ងៃ', 'number'), C.amount('open', 'Open Balance', 'នៅសល់')], rows };
}

// ── sales ───────────────────────────────────────────────────────────────────

const saleWhere = (ctx: ReportCtx) => ({
  companyId: ctx.companyId,
  status: { notIn: NOT_SALE_STATUSES },
  orderDate: inRange(ctx),
  ...(ctx.params.customerId ? { customerId: ctx.params.customerId } : {}),
});

async function salesByCustomerSummary(ctx: ReportCtx): Promise<ReportBody> {
  const orders = await prisma.salesOrder.findMany({ where: saleWhere(ctx), select: { customerId: true, customerName: true, grandTotal: true, taxAmount: true, discountAmount: true } });
  const by = groupBy(orders, (o) => o.customerName || 'Walk-in');
  const list = [...by.entries()].map(([name, l]) => ({ name, id: l[0].customerId, count: l.length, discount: r2(l.reduce((s, o) => s + o.discountAmount, 0)), amount: r2(l.reduce((s, o) => s + o.grandTotal - o.taxAmount, 0)) })).sort((a, b) => b.amount - a.amount);
  const tot = r2(list.reduce((s, x) => s + x.amount, 0));
  const rows = list.map((x) => data({ name: x.name, count: x.count, discount: x.discount, amount: x.amount, pct: pct(x.amount, tot) }, 0, x.id ? { kind: 'customer', id: x.id } : undefined));
  rows.push(total({ name: 'TOTAL', count: orders.length, discount: r2(list.reduce((s, x) => s + x.discount, 0)), amount: tot, pct: 100 }));
  return { subtitle: rangeText(ctx), columns: [C.name('Customer', 'អតិថិជន'), c('count', 'Sales', 'ការលក់', 'number'), C.amount('discount', 'Discount', 'បញ្ចុះតម្លៃ'), C.amount('amount', 'Amount (excl. VAT)', 'ចំនួន'), C.pct('pct', '% of Sales', '%')], rows };
}

async function salesLines(ctx: ReportCtx) {
  return prisma.salesOrderItem.findMany({
    where: { order: saleWhere(ctx), ...(ctx.params.productId ? { productId: ctx.params.productId } : {}) },
    take: 20000,
    select: { productId: true, sku: true, productName: true, quantity: true, unitPrice: true, unitCost: true, lineTotal: true, order: { select: { id: true, orderNumber: true, orderDate: true, customerName: true, sellerName: true } } },
    orderBy: { order: { orderDate: 'asc' } },
  });
}

async function salesByCustomerDetail(ctx: ReportCtx): Promise<ReportBody> {
  const lines = await salesLines(ctx);
  const by = groupBy(lines.sort((a, b) => (a.order.customerName || '').localeCompare(b.order.customerName || '')), (l) => l.order.customerName || 'Walk-in');
  const rows: ReportRow[] = [];
  let grand = 0;
  for (const [cust, list] of by) {
    rows.push(header(cust));
    let t = 0;
    for (const l of list) {
      t = r2(t + l.lineTotal);
      rows.push(data({ date: ymd(l.order.orderDate), num: l.order.orderNumber, item: l.productName, qty: l.quantity, price: l.unitPrice, amount: l.lineTotal, balance: t }, 1, { kind: 'order', id: l.order.id }));
    }
    rows.push(subtotal({ name: `Total ${cust}`, qty: list.reduce((s, l) => s + l.quantity, 0), amount: t }));
    grand = r2(grand + t);
  }
  rows.push(total({ name: 'TOTAL', amount: grand }));
  return { subtitle: rangeText(ctx), columns: [C.date(), C.num(), C.name(), c('item', 'Item', 'ទំនិញ'), C.qty(), C.amount('price', 'Sales Price', 'តម្លៃលក់'), C.amount(), C.balance()], rows, notes: ['Line amounts before the whole-order discount and VAT.'] };
}

async function salesByItemSummary(ctx: ReportCtx): Promise<ReportBody> {
  const lines = await salesLines(ctx);
  const by = groupBy(lines, (l) => l.productId ?? `name:${l.productName}`);
  const list = [...by.values()].map((l) => {
    const qty = l.reduce((s, x) => s + x.quantity, 0);
    const amount = r2(l.reduce((s, x) => s + x.lineTotal, 0));
    const cogs = r2(l.reduce((s, x) => s + (x.unitCost ?? 0) * x.quantity, 0));
    return { id: l[0].productId, name: l[0].sku ? `${l[0].productName} (${l[0].sku})` : l[0].productName, qty, amount, cogs, avg: qty ? r2(amount / qty) : 0 };
  });
  list.sort((a, b) => b.amount - a.amount);
  const tot = r2(list.reduce((s, x) => s + x.amount, 0));
  const totCogs = r2(list.reduce((s, x) => s + x.cogs, 0));
  const rows = list.map((x) => data({ name: x.name, qty: x.qty, amount: x.amount, pct: pct(x.amount, tot), avg: x.avg, cogs: x.cogs, margin: r2(x.amount - x.cogs), marginPct: pct(x.amount - x.cogs, x.amount) }, 0, x.id ? { kind: 'item', id: x.id } : undefined));
  rows.push(total({ name: 'TOTAL', qty: list.reduce((s, x) => s + x.qty, 0), amount: tot, pct: 100, cogs: totCogs, margin: r2(tot - totCogs), marginPct: pct(tot - totCogs, tot) }));
  return {
    subtitle: rangeText(ctx),
    columns: [C.name('Item', 'ទំនិញ'), C.qty(), C.amount(), C.pct('pct', '% of Sales', '%'), C.amount('avg', 'Avg Price', 'តម្លៃមធ្យម'), C.amount('cogs', 'COGS', 'ថ្លៃដើម'), C.amount('margin', 'Gross Margin', 'ចំណេញដុល'), C.pct('marginPct', 'Margin %', 'ចំណេញ %')],
    rows,
  };
}

async function salesByItemDetail(ctx: ReportCtx): Promise<ReportBody> {
  const lines = await salesLines(ctx);
  const by = groupBy(lines, (l) => l.productId ?? `name:${l.productName}`);
  const rows: ReportRow[] = [];
  let grand = 0;
  for (const list of by.values()) {
    rows.push({ ...header(list[0].productName), ...(list[0].productId ? { link: { kind: 'item' as const, id: list[0].productId } } : {}) });
    let t = 0;
    for (const l of list) {
      t = r2(t + l.lineTotal);
      rows.push(data({ date: ymd(l.order.orderDate), num: l.order.orderNumber, name: l.order.customerName, qty: l.quantity, price: l.unitPrice, amount: l.lineTotal, balance: t }, 1, { kind: 'order', id: l.order.id }));
    }
    rows.push(subtotal({ name: `Total ${list[0].productName}`, qty: list.reduce((s, l) => s + l.quantity, 0), amount: t }));
    grand = r2(grand + t);
  }
  rows.push(total({ name: 'TOTAL', amount: grand }));
  return { subtitle: rangeText(ctx), columns: [C.date(), C.num(), C.name('Customer', 'អតិថិជន'), C.qty(), C.amount('price', 'Sales Price', 'តម្លៃលក់'), C.amount(), C.balance()], rows };
}

async function salesByRep(ctx: ReportCtx): Promise<ReportBody> {
  const orders = await prisma.salesOrder.findMany({ where: saleWhere(ctx), select: { sellerName: true, grandTotal: true, taxAmount: true, paidAmount: true } });
  const by = groupBy(orders, (o) => o.sellerName || 'No sales rep');
  const list = [...by.entries()].map(([name, l]) => ({ name, count: l.length, amount: r2(l.reduce((s, o) => s + o.grandTotal - o.taxAmount, 0)), paid: r2(l.reduce((s, o) => s + o.paidAmount, 0)) })).sort((a, b) => b.amount - a.amount);
  const tot = r2(list.reduce((s, x) => s + x.amount, 0));
  const rows = list.map((x) => data({ name: x.name, count: x.count, amount: x.amount, avg: x.count ? r2(x.amount / x.count) : 0, paid: x.paid, pct: pct(x.amount, tot) }, 0));
  rows.push(total({ name: 'TOTAL', count: orders.length, amount: tot, paid: r2(list.reduce((s, x) => s + x.paid, 0)), pct: 100 }));
  return { subtitle: rangeText(ctx), columns: [C.name('Sales Rep', 'អ្នកលក់'), c('count', 'Sales', 'ការលក់', 'number'), C.amount('amount', 'Amount (excl. VAT)', 'ចំនួន'), C.amount('avg', 'Avg sale', 'មធ្យម'), C.amount('paid', 'Collected', 'បានទទួល'), C.pct('pct', '% of Sales', '%')], rows };
}

async function openSalesOrders(ctx: ReportCtx): Promise<ReportBody> {
  const orders = await prisma.salesOrder.findMany({
    where: { companyId: ctx.companyId, status: { in: ['PENDING', 'CONFIRMED'] }, fulfillmentStatus: { not: 'FULFILLED' }, orderDate: { lte: ctx.to } },
    orderBy: { orderDate: 'asc' },
    take: 2000,
    select: { id: true, orderNumber: true, orderDate: true, customerName: true, status: true, fulfillmentStatus: true, deliveryMethod: true, grandTotal: true, paidAmount: true },
  });
  const rows = orders.map((o) => data({ date: ymd(o.orderDate), num: o.orderNumber, name: o.customerName, status: o.status, fulfil: o.fulfillmentStatus, delivery: o.deliveryMethod ?? '', amount: o.grandTotal, open: r2(o.grandTotal - o.paidAmount) }, 0, { kind: 'order', id: o.id }));
  rows.push(total({ name: 'TOTAL', amount: r2(orders.reduce((s, o) => s + o.grandTotal, 0)), open: r2(orders.reduce((s, o) => s + o.grandTotal - o.paidAmount, 0)) }));
  return { subtitle: asOfText(ctx), columns: [C.date(), C.num(), C.name('Customer', 'អតិថិជន'), c('status', 'Status', 'ស្ថានភាព'), c('fulfil', 'Fulfilment', 'ការដឹកជញ្ជូន'), c('delivery', 'Delivery', 'វិធីដឹក'), C.amount(), C.amount('open', 'Unpaid', 'មិនទាន់បង់')], rows };
}

async function salesByChannel(ctx: ReportCtx): Promise<ReportBody> {
  const orders = await prisma.salesOrder.findMany({ where: saleWhere(ctx), select: { channel: true, grandTotal: true, taxAmount: true } });
  const by = groupBy(orders, (o) => o.channel || 'POS');
  const list = [...by.entries()].map(([name, l]) => ({ name, count: l.length, amount: r2(l.reduce((s, o) => s + o.grandTotal - o.taxAmount, 0)) })).sort((a, b) => b.amount - a.amount);
  const tot = r2(list.reduce((s, x) => s + x.amount, 0));
  const rows = list.map((x) => data({ name: x.name, count: x.count, amount: x.amount, avg: x.count ? r2(x.amount / x.count) : 0, pct: pct(x.amount, tot) }, 0));
  rows.push(total({ name: 'TOTAL', count: orders.length, amount: tot, pct: 100 }));
  return { subtitle: rangeText(ctx), columns: [C.name('Channel', 'ឆានែល'), c('count', 'Sales', 'ការលក់', 'number'), C.amount('amount', 'Amount (excl. VAT)', 'ចំនួន'), C.amount('avg', 'Avg sale', 'មធ្យម'), C.pct('pct', '% of Sales', '%')], rows };
}

async function dailySales(ctx: ReportCtx): Promise<ReportBody> {
  const orders = await prisma.salesOrder.findMany({ where: saleWhere(ctx), select: { orderDate: true, grandTotal: true, taxAmount: true, discountAmount: true, paidAmount: true } });
  const by = groupBy(
    orders.sort((a, b) => a.orderDate.getTime() - b.orderDate.getTime()),
    (o) => ymd(new Date(o.orderDate.getTime() + 7 * 3600_000)),
  );
  const rows: ReportRow[] = [...by.entries()].map(([d, l]) =>
    data({ date: d, count: l.length, discount: r2(l.reduce((s, o) => s + o.discountAmount, 0)), net: r2(l.reduce((s, o) => s + o.grandTotal - o.taxAmount, 0)), vat: r2(l.reduce((s, o) => s + o.taxAmount, 0)), gross: r2(l.reduce((s, o) => s + o.grandTotal, 0)), paid: r2(l.reduce((s, o) => s + o.paidAmount, 0)) }, 0),
  );
  rows.push(total({ date: 'TOTAL', count: orders.length, discount: r2(orders.reduce((s, o) => s + o.discountAmount, 0)), net: r2(orders.reduce((s, o) => s + o.grandTotal - o.taxAmount, 0)), vat: r2(orders.reduce((s, o) => s + o.taxAmount, 0)), gross: r2(orders.reduce((s, o) => s + o.grandTotal, 0)), paid: r2(orders.reduce((s, o) => s + o.paidAmount, 0)) }));
  return { subtitle: rangeText(ctx), columns: [C.date(), c('count', 'Sales', 'ការលក់', 'number'), C.amount('discount', 'Discount', 'បញ្ចុះ'), C.amount('net', 'Net sales', 'លក់សុទ្ធ'), C.amount('vat', 'VAT', 'អាករ'), C.amount('gross', 'Total', 'សរុប'), C.amount('paid', 'Collected', 'បានទទួល')], rows };
}

// ── jobs, time & mileage ────────────────────────────────────────────────────

async function timeEntries(ctx: ReportCtx, extra: Record<string, unknown> = {}) {
  return prisma.customerTimeEntry.findMany({
    where: { companyId: ctx.companyId, workDate: inRange(ctx), ...(ctx.params.customerId ? { customerId: ctx.params.customerId } : {}), ...extra },
    orderBy: { workDate: 'asc' },
    take: 10000,
  });
}
async function timeByCustomer(ctx: ReportCtx): Promise<ReportBody> {
  const list = await timeEntries(ctx);
  const by = groupBy(list, (t) => t.customerName);
  const rows: ReportRow[] = [];
  for (const [cust, l] of by) {
    rows.push({ ...header(cust), link: { kind: 'customer', id: l[0].customerId } });
    for (const [svc, s] of groupBy(l, (t) => t.serviceName)) rows.push(data({ name: svc, hours: r2(s.reduce((a, t) => a + t.hours, 0)), amount: r2(s.reduce((a, t) => a + (t.billable ? t.hours * t.hourlyRate : 0), 0)) }, 1));
    rows.push(subtotal({ name: `Total ${cust}`, hours: r2(l.reduce((a, t) => a + t.hours, 0)), amount: r2(l.reduce((a, t) => a + (t.billable ? t.hours * t.hourlyRate : 0), 0)) }));
  }
  rows.push(total({ name: 'TOTAL', hours: r2(list.reduce((a, t) => a + t.hours, 0)), amount: r2(list.reduce((a, t) => a + (t.billable ? t.hours * t.hourlyRate : 0), 0)) }));
  return { subtitle: rangeText(ctx), columns: [C.name('Customer / Service', 'អតិថិជន / សេវា'), c('hours', 'Hours', 'ម៉ោង', 'number'), C.amount('amount', 'Billable value', 'តម្លៃគិតប្រាក់')], rows };
}
async function timeByName(ctx: ReportCtx): Promise<ReportBody> {
  const list = await timeEntries(ctx);
  const by = groupBy(list, (t) => t.workerName);
  const rows: ReportRow[] = [];
  for (const [w, l] of by) {
    rows.push(header(w));
    for (const [cust, s] of groupBy(l, (t) => t.customerName)) rows.push(data({ name: cust, hours: r2(s.reduce((a, t) => a + t.hours, 0)), billable: r2(s.filter((t) => t.billable).reduce((a, t) => a + t.hours, 0)) }, 1, { kind: 'customer', id: s[0].customerId }));
    rows.push(subtotal({ name: `Total ${w}`, hours: r2(l.reduce((a, t) => a + t.hours, 0)), billable: r2(l.filter((t) => t.billable).reduce((a, t) => a + t.hours, 0)) }));
  }
  rows.push(total({ name: 'TOTAL', hours: r2(list.reduce((a, t) => a + t.hours, 0)), billable: r2(list.filter((t) => t.billable).reduce((a, t) => a + t.hours, 0)) }));
  return { subtitle: rangeText(ctx), columns: [C.name('Worker / Customer', 'បុគ្គលិក / អតិថិជន'), c('hours', 'Hours', 'ម៉ោង', 'number'), c('billable', 'Billable hours', 'ម៉ោងគិតប្រាក់', 'number')], rows };
}
const timeRow = (t: Awaited<ReturnType<typeof timeEntries>>[number]) =>
  data({ date: ymd(t.workDate), name: t.workerName, customer: t.customerName, service: t.serviceName, hours: t.hours, rate: t.hourlyRate, amount: r2(t.billable ? t.hours * t.hourlyRate : 0), status: t.status, invoice: t.invoiceOrderNumber ?? '' }, 0, t.invoiceOrderId ? { kind: 'order', id: t.invoiceOrderId } : { kind: 'customer', id: t.customerId });
const TIME_COLS = [C.date(), C.name('Worker', 'បុគ្គលិក'), c('customer', 'Customer', 'អតិថិជន'), c('service', 'Service', 'សេវា'), c('hours', 'Hours', 'ម៉ោង', 'number'), C.amount('rate', 'Rate', 'អត្រា'), C.amount(), c('status', 'Status', 'ស្ថានភាព'), c('invoice', 'Invoice', 'វិក្កយបត្រ')];
async function timeDetail(ctx: ReportCtx): Promise<ReportBody> {
  const list = await timeEntries(ctx);
  const rows = list.map(timeRow);
  rows.push(total({ date: 'TOTAL', hours: r2(list.reduce((a, t) => a + t.hours, 0)), amount: r2(list.reduce((a, t) => a + (t.billable ? t.hours * t.hourlyRate : 0), 0)) }));
  return { subtitle: rangeText(ctx), columns: TIME_COLS, rows };
}
async function unbilledTime(ctx: ReportCtx): Promise<ReportBody> {
  const list = await timeEntries(ctx, { status: 'UNBILLED', billable: true });
  const rows = list.map(timeRow);
  rows.push(total({ date: 'TOTAL', hours: r2(list.reduce((a, t) => a + t.hours, 0)), amount: r2(list.reduce((a, t) => a + t.hours * t.hourlyRate, 0)) }));
  return { subtitle: rangeText(ctx), columns: TIME_COLS, rows, notes: ['Billable time not yet put on an invoice.'] };
}
async function estimatesVsActuals(ctx: ReportCtx): Promise<ReportBody> {
  const quotes = await prisma.crmQuotation.findMany({
    where: { companyId: ctx.companyId, createdAt: inRange(ctx), ...(ctx.params.customerId ? { customerId: ctx.params.customerId } : {}) },
    orderBy: { createdAt: 'asc' },
    take: 2000,
    select: { id: true, quoteNumber: true, status: true, grandTotal: true, orderId: true, createdAt: true, customerId: true },
  });
  const orderIds = quotes.map((q) => q.orderId).filter((x): x is string => !!x);
  const custIds = [...new Set(quotes.map((q) => q.customerId).filter((x): x is string => !!x))];
  const [orders, custs] = await Promise.all([
    orderIds.length ? prisma.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, orderNumber: true, grandTotal: true, status: true } }) : [],
    custIds.length ? prisma.customer.findMany({ where: { id: { in: custIds } }, select: { id: true, name: true } }) : [],
  ]);
  const om = new Map(orders.map((o) => [o.id, o]));
  const cm = new Map(custs.map((x) => [x.id, x.name]));
  let te = 0;
  let ta = 0;
  const rows = quotes.map((q) => {
    const o = q.orderId ? om.get(q.orderId) : undefined;
    const actual = o && o.status !== 'CANCELLED' ? o.grandTotal : 0;
    te = r2(te + n(q.grandTotal));
    ta = r2(ta + actual);
    return data({ date: ymd(q.createdAt), num: q.quoteNumber, name: (q.customerId && cm.get(q.customerId)) || '', status: q.status, est: n(q.grandTotal), invoice: o?.orderNumber ?? '', actual, diff: r2(actual - n(q.grandTotal)), pct: pct(actual, n(q.grandTotal)) }, 0, o ? { kind: 'order', id: o.id } : undefined);
  });
  rows.push(total({ date: 'TOTAL', est: te, actual: ta, diff: r2(ta - te), pct: pct(ta, te) }));
  return { subtitle: rangeText(ctx), columns: [C.date(), C.num('num', 'Estimate', 'សម្រង់តម្លៃ'), C.name('Customer', 'អតិថិជន'), c('status', 'Status', 'ស្ថានភាព'), C.amount('est', 'Est. Cost', 'តម្លៃប៉ាន់'), c('invoice', 'Invoice', 'វិក្កយបត្រ'), C.amount('actual', 'Actual', 'ជាក់ស្តែង'), C.amount('diff', '($) Diff.', 'ខុសគ្នា'), C.pct('pct', '% of Est.', '%')], rows };
}
async function jobProfitability(ctx: ReportCtx): Promise<ReportBody> {
  const lines = await salesLines(ctx);
  const by = groupBy(lines, (l) => l.order.customerName || 'Walk-in');
  const list = [...by.entries()].map(([name, l]) => {
    const rev = r2(l.reduce((s, x) => s + x.lineTotal, 0));
    const cost = r2(l.reduce((s, x) => s + (x.unitCost ?? 0) * x.quantity, 0));
    return { name, rev, cost, profit: r2(rev - cost) };
  }).sort((a, b) => b.profit - a.profit);
  const rows = list.map((x) => data({ name: x.name, cost: x.cost, rev: x.rev, profit: x.profit, pct: pct(x.profit, x.rev) }, 0));
  const tr = r2(list.reduce((s, x) => s + x.rev, 0));
  const tc = r2(list.reduce((s, x) => s + x.cost, 0));
  rows.push(total({ name: 'TOTAL', cost: tc, rev: tr, profit: r2(tr - tc), pct: pct(tr - tc, tr) }));
  return { subtitle: rangeText(ctx), columns: [C.name('Customer / Job', 'អតិថិជន / ការងារ'), C.amount('cost', 'Act. Cost', 'ថ្លៃដើម'), C.amount('rev', 'Act. Revenue', 'ចំណូល'), C.amount('profit', '($) Diff.', 'ចំណេញ'), C.pct('pct', 'Margin %', 'ចំណេញ %')], rows, notes: ['Cost is the item cost recorded on each sale line.'] };
}

// ── payables ────────────────────────────────────────────────────────────────

async function openBills(ctx: ReportCtx) {
  const bills = await prisma.supplierBill.findMany({
    where: { companyId: ctx.companyId, status: { notIn: ['VOIDED', 'DRAFT'] }, billDate: { lte: ctx.to }, ...(ctx.params.vendorId ? { vendorId: ctx.params.vendorId } : {}) },
    select: { id: true, billNumber: true, vendorId: true, supplierName: true, billDate: true, dueDate: true, totalAmount: true, paidAmount: true, vendorInvoiceRef: true },
  });
  return bills
    .map((b) => ({ id: b.id, num: b.billNumber, ref: b.vendorInvoiceRef, vendorId: b.vendorId, vendor: b.supplierName, date: b.billDate, due: b.dueDate ?? b.billDate, total: n(b.totalAmount), open: r2(n(b.totalAmount) - n(b.paidAmount)) }))
    .filter((b) => b.open > 0.004)
    .sort((a, b) => a.due.getTime() - b.due.getTime());
}
async function apAgingSummary(ctx: ReportCtx): Promise<ReportBody> {
  const bills = await openBills(ctx);
  return { subtitle: asOfText(ctx), columns: [C.name('Vendor', 'អ្នកផ្គត់ផ្គង់'), ...AGING_COLS, C.amount('total', 'TOTAL', 'សរុប')], rows: agingSummary(bills.map((b) => ({ name: b.vendor, id: b.vendorId, due: b.due, open: b.open })), ctx.to, 'vendor') };
}
async function apAgingDetail(ctx: ReportCtx): Promise<ReportBody> {
  const bills = await openBills(ctx);
  return { subtitle: asOfText(ctx), columns: AGING_DETAIL_COLS, rows: agingDetail(bills.map((b) => ({ id: b.id, type: 'Bill', num: b.num, name: b.vendor, date: b.date, due: b.due, open: b.open })), ctx.to, 'bill') };
}
async function vendorBalanceSummary(ctx: ReportCtx): Promise<ReportBody> {
  const bills = await openBills(ctx);
  const by = groupBy(bills, (b) => b.vendor);
  const rows: ReportRow[] = [...by.entries()]
    .map(([name, l]) => ({ name, id: l[0].vendorId, count: l.length, bal: r2(l.reduce((s, x) => s + x.open, 0)) }))
    .sort((a, b) => b.bal - a.bal)
    .map((x) => data({ name: x.name, count: x.count, balance: x.bal }, 0, x.id ? { kind: 'vendor', id: x.id } : undefined));
  rows.push(total({ name: 'TOTAL', count: bills.length, balance: r2(bills.reduce((s, x) => s + x.open, 0)) }));
  return { subtitle: asOfText(ctx), columns: [C.name('Vendor', 'អ្នកផ្គត់ផ្គង់'), c('count', 'Unpaid bills', 'វិក្កយបត្រមិនទាន់បង់', 'number'), C.balance()], rows };
}
async function vendorBalanceDetail(ctx: ReportCtx): Promise<ReportBody> {
  const vf = ctx.params.vendorId ? { vendorId: ctx.params.vendorId } : {};
  const [bills, pays] = await Promise.all([
    prisma.supplierBill.findMany({ where: { companyId: ctx.companyId, status: { notIn: ['VOIDED', 'DRAFT'] }, billDate: inRange(ctx), ...vf }, select: { id: true, billNumber: true, vendorId: true, supplierName: true, billDate: true, totalAmount: true } }),
    prisma.vendorPayment.findMany({ where: { companyId: ctx.companyId, status: 'COMPLETED', paymentDate: inRange(ctx), ...vf }, select: { id: true, paymentNumber: true, vendorId: true, vendorName: true, paymentDate: true, amount: true, method: true } }),
  ]);
  type T = { vendor: string; vid: string | null; date: Date; type: string; num: string; amt: number; link?: { kind: 'bill'; id: string } };
  const txns: T[] = [
    ...bills.map((b) => ({ vendor: b.supplierName, vid: b.vendorId, date: b.billDate, type: 'Bill', num: b.billNumber, amt: n(b.totalAmount), link: { kind: 'bill' as const, id: b.id } })),
    ...pays.map((p) => ({ vendor: p.vendorName, vid: p.vendorId, date: p.paymentDate, type: `Bill Pmt (${p.method})`, num: p.paymentNumber, amt: -n(p.amount) })),
  ];
  const by = groupBy(txns.sort((a, b) => a.vendor.localeCompare(b.vendor) || a.date.getTime() - b.date.getTime()), (t) => t.vendor);
  const rows: ReportRow[] = [];
  let grand = 0;
  for (const [v, list] of by) {
    rows.push({ ...header(v), ...(list[0].vid ? { link: { kind: 'vendor' as const, id: list[0].vid } } : {}) });
    let bal = 0;
    for (const t of list) {
      bal = r2(bal + t.amt);
      rows.push(data({ type: t.type, date: ymd(t.date), num: t.num, amount: r2(t.amt), balance: bal }, 1, t.link));
    }
    rows.push(subtotal({ name: `Total ${v}`, amount: bal, balance: bal }));
    grand = r2(grand + bal);
  }
  rows.push(total({ name: 'TOTAL', amount: grand }));
  return { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.name(), C.amount(), C.balance()], rows };
}
async function unpaidBills(ctx: ReportCtx): Promise<ReportBody> {
  const bills = await openBills(ctx);
  const by = groupBy(bills, (b) => b.vendor);
  const rows: ReportRow[] = [];
  for (const [v, list] of [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    rows.push({ ...header(v), ...(list[0].vendorId ? { link: { kind: 'vendor' as const, id: list[0].vendorId } } : {}) });
    for (const b of list) rows.push(data({ type: 'Bill', date: ymd(b.date), num: b.num, ref: b.ref ?? '', due: ymd(b.due), aging: agingOf(b.due, ctx.to).days, open: b.open }, 1, { kind: 'bill', id: b.id }));
    rows.push(subtotal({ name: `Total ${v}`, open: r2(list.reduce((s, x) => s + x.open, 0)) }));
  }
  rows.push(total({ name: 'TOTAL', open: r2(bills.reduce((s, x) => s + x.open, 0)) }));
  return { subtitle: asOfText(ctx), columns: [C.type(), C.date(), C.num(), C.name(), c('ref', 'Vendor ref', 'លេខយោង'), C.date('due', 'Due Date', 'ថ្ងៃកំណត់'), c('aging', 'Aging', 'ចំនួនថ្ងៃ', 'number'), C.amount('open', 'Open Balance', 'នៅសល់')], rows };
}

// ── purchases ───────────────────────────────────────────────────────────────

const billWhere = (ctx: ReportCtx) => ({ companyId: ctx.companyId, status: { notIn: ['VOIDED', 'DRAFT'] }, billDate: inRange(ctx), ...(ctx.params.vendorId ? { vendorId: ctx.params.vendorId } : {}) });

async function purchasesByVendorSummary(ctx: ReportCtx): Promise<ReportBody> {
  const bills = await prisma.supplierBill.findMany({ where: billWhere(ctx), select: { vendorId: true, supplierName: true, subtotal: true, taxAmount: true, totalAmount: true } });
  const by = groupBy(bills, (b) => b.supplierName);
  const list = [...by.entries()].map(([name, l]) => ({ name, id: l[0].vendorId, count: l.length, sub: r2(l.reduce((s, b) => s + n(b.subtotal), 0)), tax: r2(l.reduce((s, b) => s + n(b.taxAmount), 0)), tot: r2(l.reduce((s, b) => s + n(b.totalAmount), 0)) })).sort((a, b) => b.tot - a.tot);
  const rows = list.map((x) => data({ name: x.name, count: x.count, sub: x.sub, tax: x.tax, amount: x.tot }, 0, x.id ? { kind: 'vendor', id: x.id } : undefined));
  rows.push(total({ name: 'TOTAL', count: bills.length, sub: r2(list.reduce((s, x) => s + x.sub, 0)), tax: r2(list.reduce((s, x) => s + x.tax, 0)), amount: r2(list.reduce((s, x) => s + x.tot, 0)) }));
  return { subtitle: rangeText(ctx), columns: [C.name('Vendor', 'អ្នកផ្គត់ផ្គង់'), c('count', 'Bills', 'វិក្កយបត្រ', 'number'), C.amount('sub', 'Before VAT', 'មុនអាករ'), C.amount('tax', 'VAT', 'អាករ'), C.amount()], rows };
}
async function billLines(ctx: ReportCtx) {
  return prisma.supplierBillLine.findMany({
    where: { bill: billWhere(ctx), ...(ctx.params.productId ? { productId: ctx.params.productId } : {}) },
    take: 20000,
    select: { productId: true, description: true, quantity: true, unitPrice: true, lineTotal: true, accountCode: true, bill: { select: { id: true, billNumber: true, billDate: true, supplierName: true, vendorId: true } } },
    orderBy: { bill: { billDate: 'asc' } },
  });
}
async function purchasesByVendorDetail(ctx: ReportCtx): Promise<ReportBody> {
  const lines = await billLines(ctx);
  const by = groupBy(lines.sort((a, b) => a.bill.supplierName.localeCompare(b.bill.supplierName)), (l) => l.bill.supplierName);
  const rows: ReportRow[] = [];
  let grand = 0;
  for (const [v, list] of by) {
    rows.push({ ...header(v), ...(list[0].bill.vendorId ? { link: { kind: 'vendor' as const, id: list[0].bill.vendorId } } : {}) });
    let t = 0;
    for (const l of list) {
      t = r2(t + n(l.lineTotal));
      rows.push(data({ date: ymd(l.bill.billDate), num: l.bill.billNumber, item: l.description, qty: l.quantity, cost: n(l.unitPrice), amount: n(l.lineTotal), balance: t }, 1, { kind: 'bill', id: l.bill.id }));
    }
    rows.push(subtotal({ name: `Total ${v}`, qty: list.reduce((s, l) => s + l.quantity, 0), amount: t }));
    grand = r2(grand + t);
  }
  rows.push(total({ name: 'TOTAL', amount: grand }));
  return { subtitle: rangeText(ctx), columns: [C.date(), C.num(), C.name(), c('item', 'Item / Memo', 'ទំនិញ'), C.qty(), C.amount('cost', 'Cost Price', 'តម្លៃទិញ'), C.amount(), C.balance()], rows };
}
async function purchasesByItemSummary(ctx: ReportCtx): Promise<ReportBody> {
  const lines = await billLines(ctx);
  const by = groupBy(lines, (l) => l.productId ?? `desc:${l.description}`);
  const list = [...by.values()].map((l) => {
    const qty = l.reduce((s, x) => s + x.quantity, 0);
    const amount = r2(l.reduce((s, x) => s + n(x.lineTotal), 0));
    return { id: l[0].productId, name: l[0].description, qty, amount, avg: qty ? r2(amount / qty) : 0 };
  }).sort((a, b) => b.amount - a.amount);
  const tot = r2(list.reduce((s, x) => s + x.amount, 0));
  const rows = list.map((x) => data({ name: x.name, qty: x.qty, amount: x.amount, pct: pct(x.amount, tot), avg: x.avg }, 0, x.id ? { kind: 'item', id: x.id } : undefined));
  rows.push(total({ name: 'TOTAL', qty: list.reduce((s, x) => s + x.qty, 0), amount: tot, pct: 100 }));
  return { subtitle: rangeText(ctx), columns: [C.name('Item', 'ទំនិញ'), C.qty(), C.amount(), C.pct('pct', '% of Purchases', '%'), C.amount('avg', 'Avg Cost', 'ថ្លៃមធ្យម')], rows };
}
async function purchasesByItemDetail(ctx: ReportCtx): Promise<ReportBody> {
  const lines = await billLines(ctx);
  const by = groupBy(lines, (l) => l.productId ?? `desc:${l.description}`);
  const rows: ReportRow[] = [];
  let grand = 0;
  for (const list of by.values()) {
    rows.push({ ...header(list[0].description), ...(list[0].productId ? { link: { kind: 'item' as const, id: list[0].productId } } : {}) });
    let t = 0;
    for (const l of list) {
      t = r2(t + n(l.lineTotal));
      rows.push(data({ date: ymd(l.bill.billDate), num: l.bill.billNumber, name: l.bill.supplierName, qty: l.quantity, cost: n(l.unitPrice), amount: n(l.lineTotal), balance: t }, 1, { kind: 'bill', id: l.bill.id }));
    }
    rows.push(subtotal({ name: `Total ${list[0].description}`, qty: list.reduce((s, l) => s + l.quantity, 0), amount: t }));
    grand = r2(grand + t);
  }
  rows.push(total({ name: 'TOTAL', amount: grand }));
  return { subtitle: rangeText(ctx), columns: [C.date(), C.num(), C.name('Vendor', 'អ្នកផ្គត់ផ្គង់'), C.qty(), C.amount('cost', 'Cost Price', 'តម្លៃទិញ'), C.amount(), C.balance()], rows };
}
export async function openPoLines(companyId: string, productId?: string) {
  return prisma.purchaseOrderLine.findMany({
    where: { po: { companyId, status: { notIn: ['DRAFT', 'RECEIVED', 'CLOSED', 'CANCELLED', 'REJECTED'] } }, ...(productId ? { productId } : {}) },
    select: { productId: true, description: true, sku: true, orderedQty: true, receivedQty: true, unitPrice: true, po: { select: { id: true, poNumber: true, vendorName: true, vendorId: true, orderDate: true, expectedDate: true, status: true } } },
  });
}
async function openPurchaseOrders(ctx: ReportCtx): Promise<ReportBody> {
  const lines = (await openPoLines(ctx.companyId, ctx.params.productId)).filter((l) => l.orderedQty > l.receivedQty && (!ctx.params.vendorId || l.po.vendorId === ctx.params.vendorId));
  const by = groupBy(lines, (l) => l.po.vendorName);
  const rows: ReportRow[] = [];
  let grand = 0;
  for (const [v, list] of by) {
    rows.push(header(v));
    let t = 0;
    for (const l of list) {
      const open = l.orderedQty - l.receivedQty;
      const amt = r2(open * n(l.unitPrice));
      t = r2(t + amt);
      rows.push(data({ date: ymd(l.po.orderDate), num: l.po.poNumber, item: l.description, deliv: ymd(l.po.expectedDate), ordered: l.orderedQty, received: l.receivedQty, open, amount: amt }, 1, { kind: 'po', id: l.po.id }));
    }
    rows.push(subtotal({ name: `Total ${v}`, amount: t }));
    grand = r2(grand + t);
  }
  rows.push(total({ name: 'TOTAL', amount: grand }));
  return { subtitle: asOfText(ctx), columns: [C.date(), C.num(), C.name(), c('item', 'Item', 'ទំនិញ'), C.date('deliv', 'Deliv Date', 'ថ្ងៃដឹក'), C.qty('ordered', 'Ordered', 'បានបញ្ជា'), C.qty('received', 'Received', 'បានទទួល'), C.qty('open', 'Open Qty', 'នៅសល់'), C.amount('amount', 'Open Amount', 'ទឹកប្រាក់នៅសល់')], rows };
}

export const TRADE_REPORTS: ReportDef[] = [
  { key: 'ar-aging-summary', category: 'customers', title: 'A/R Aging Summary', titleKm: 'អាយុបំណុលអតិថិជន (សង្ខេប)', description: 'How much each customer owes, split by how late it is.', descriptionKm: 'អតិថិជនជំពាក់ប៉ុន្មាន បែងចែកតាមរយៈពេលហួស', dateMode: 'asOf', filters: ['customer'], run: arAgingSummary },
  { key: 'ar-aging-detail', category: 'customers', title: 'A/R Aging Detail', titleKm: 'អាយុបំណុលអតិថិជន (លម្អិត)', description: 'Each open invoice in its aging bucket.', descriptionKm: 'វិក្កយបត្រនីមួយៗ តាមអាយុបំណុល', dateMode: 'asOf', filters: ['customer'], run: arAgingDetail },
  { key: 'customer-balance-summary', category: 'customers', title: 'Customer Balance Summary', titleKm: 'សមតុល្យអតិថិជន (សង្ខេប)', description: 'What each customer owes you today.', descriptionKm: 'ទឹកប្រាក់ដែលអតិថិជននីមួយៗជំពាក់', dateMode: 'asOf', filters: ['customer'], run: customerBalanceSummary },
  { key: 'customer-balance-detail', category: 'customers', title: 'Customer Balance Detail', titleKm: 'សមតុល្យអតិថិជន (លម្អិត)', description: 'Invoices, payments and credits per customer with a running balance.', descriptionKm: 'វិក្កយបត្រ ការបង់ និងឥណទាន តាមអតិថិជន', dateMode: 'range', filters: ['customer'], run: customerBalanceDetail },
  { key: 'open-invoices', category: 'customers', title: 'Open Invoices', titleKm: 'វិក្កយបត្រមិនទាន់បង់', description: 'Invoices not fully paid, with due dates.', descriptionKm: 'វិក្កយបត្រដែលមិនទាន់បង់គ្រប់', dateMode: 'asOf', filters: ['customer'], run: openInvoicesReport },
  { key: 'collections', category: 'customers', title: 'Collections Report', titleKm: 'របាយការណ៍ប្រមូលបំណុល', description: 'Overdue invoices with the customer phone and email to call.', descriptionKm: 'វិក្កយបត្រហួសកំណត់ ជាមួយលេខទូរស័ព្ទ', dateMode: 'asOf', filters: ['customer'], run: collections },

  { key: 'sales-by-customer-summary', category: 'sales', title: 'Sales by Customer Summary', titleKm: 'ការលក់តាមអតិថិជន (សង្ខេប)', description: 'Total sales to each customer.', descriptionKm: 'ការលក់សរុប ទៅអតិថិជននីមួយៗ', dateMode: 'range', filters: ['customer'], run: salesByCustomerSummary },
  { key: 'sales-by-customer-detail', category: 'sales', title: 'Sales by Customer Detail', titleKm: 'ការលក់តាមអតិថិជន (លម្អិត)', description: 'Every item sold to each customer.', descriptionKm: 'ទំនិញនីមួយៗ ដែលលក់ឲ្យអតិថិជន', dateMode: 'range', filters: ['customer', 'item'], run: salesByCustomerDetail },
  { key: 'sales-by-item-summary', category: 'sales', title: 'Sales by Item Summary', titleKm: 'ការលក់តាមទំនិញ (សង្ខេប)', description: 'Quantity, sales, cost and margin for each item.', descriptionKm: 'បរិមាណ ការលក់ ថ្លៃដើម និងចំណេញ តាមទំនិញ', dateMode: 'range', filters: ['customer', 'item'], run: salesByItemSummary },
  { key: 'sales-by-item-detail', category: 'sales', title: 'Sales by Item Detail', titleKm: 'ការលក់តាមទំនិញ (លម្អិត)', description: 'Each sale of each item.', descriptionKm: 'ការលក់នីមួយៗ តាមទំនិញ', dateMode: 'range', filters: ['customer', 'item'], run: salesByItemDetail },
  { key: 'sales-by-rep-summary', category: 'sales', title: 'Sales by Rep Summary', titleKm: 'ការលក់តាមអ្នកលក់', description: 'Sales made by each seller.', descriptionKm: 'ការលក់ដោយអ្នកលក់នីមួយៗ', dateMode: 'range', run: salesByRep },
  { key: 'open-sales-orders', category: 'sales', title: 'Open Sales Orders', titleKm: 'ការបញ្ជាទិញមិនទាន់ដឹក', description: 'Orders not yet delivered.', descriptionKm: 'ការបញ្ជាទិញដែលមិនទាន់ដឹកជញ្ជូន', dateMode: 'asOf', run: openSalesOrders },

  { key: 'time-by-customer', category: 'jobs', title: 'Time by Job Summary', titleKm: 'ម៉ោងការងារ តាមអតិថិជន', description: 'Hours worked for each customer and service.', descriptionKm: 'ម៉ោងធ្វើការ សម្រាប់អតិថិជន និងសេវា', dateMode: 'range', filters: ['customer'], run: timeByCustomer },
  { key: 'time-by-name', category: 'jobs', title: 'Time by Name', titleKm: 'ម៉ោងការងារ តាមបុគ្គលិក', description: 'Hours each worker spent for each customer.', descriptionKm: 'ម៉ោងដែលបុគ្គលិកនីមួយៗធ្វើ', dateMode: 'range', run: timeByName },
  { key: 'time-detail', category: 'jobs', title: 'Time by Job Detail', titleKm: 'ម៉ោងការងារ លម្អិត', description: 'Every time entry with rate and invoice.', descriptionKm: 'ការកត់ម៉ោងនីមួយៗ', dateMode: 'range', filters: ['customer'], run: timeDetail },
  { key: 'unbilled-time', category: 'jobs', title: 'Unbilled Costs by Job', titleKm: 'ម៉ោងមិនទាន់ចេញវិក្កយបត្រ', description: 'Billable time not yet invoiced.', descriptionKm: 'ម៉ោងគិតប្រាក់ដែលមិនទាន់ចេញវិក្កយបត្រ', dateMode: 'range', defaultRange: 'all', filters: ['customer'], run: unbilledTime },
  { key: 'estimates-vs-actuals', category: 'jobs', title: 'Job Estimates vs. Actuals', titleKm: 'សម្រង់តម្លៃ ធៀបជាក់ស្តែង', description: 'Each quotation against what was actually invoiced.', descriptionKm: 'សម្រង់តម្លៃ ធៀបនឹងវិក្កយបត្រជាក់ស្តែង', dateMode: 'range', defaultRange: 'thisYearToDate', filters: ['customer'], run: estimatesVsActuals },
  { key: 'job-profitability', category: 'jobs', title: 'Job Profitability Summary', titleKm: 'ចំណេញតាមការងារ', description: 'Revenue less item cost for each customer job.', descriptionKm: 'ចំណូល ដកថ្លៃដើម តាមអតិថិជន', dateMode: 'range', filters: ['customer'], run: jobProfitability },

  { key: 'ap-aging-summary', category: 'vendors', title: 'A/P Aging Summary', titleKm: 'អាយុបំណុលអ្នកផ្គត់ផ្គង់ (សង្ខេប)', description: 'What you owe each vendor, split by how late it is.', descriptionKm: 'ទឹកប្រាក់ជំពាក់អ្នកផ្គត់ផ្គង់ តាមរយៈពេលហួស', dateMode: 'asOf', filters: ['vendor'], run: apAgingSummary },
  { key: 'ap-aging-detail', category: 'vendors', title: 'A/P Aging Detail', titleKm: 'អាយុបំណុលអ្នកផ្គត់ផ្គង់ (លម្អិត)', description: 'Each unpaid bill in its aging bucket.', descriptionKm: 'វិក្កយបត្រមិនទាន់បង់ តាមអាយុ', dateMode: 'asOf', filters: ['vendor'], run: apAgingDetail },
  { key: 'vendor-balance-summary', category: 'vendors', title: 'Vendor Balance Summary', titleKm: 'សមតុល្យអ្នកផ្គត់ផ្គង់ (សង្ខេប)', description: 'What you owe each vendor today.', descriptionKm: 'ទឹកប្រាក់ជំពាក់អ្នកផ្គត់ផ្គង់នីមួយៗ', dateMode: 'asOf', filters: ['vendor'], run: vendorBalanceSummary },
  { key: 'vendor-balance-detail', category: 'vendors', title: 'Vendor Balance Detail', titleKm: 'សមតុល្យអ្នកផ្គត់ផ្គង់ (លម្អិត)', description: 'Bills and bill payments per vendor with a running balance.', descriptionKm: 'វិក្កយបត្រ និងការបង់ តាមអ្នកផ្គត់ផ្គង់', dateMode: 'range', filters: ['vendor'], run: vendorBalanceDetail },
  { key: 'unpaid-bills', category: 'vendors', title: 'Unpaid Bills Detail', titleKm: 'វិក្កយបត្រមិនទាន់បង់', description: 'Every bill still to pay, by vendor.', descriptionKm: 'វិក្កយបត្រដែលត្រូវបង់ តាមអ្នកផ្គត់ផ្គង់', dateMode: 'asOf', filters: ['vendor'], run: unpaidBills },

  { key: 'purchases-by-vendor-summary', category: 'purchases', title: 'Purchases by Vendor Summary', titleKm: 'ការទិញតាមអ្នកផ្គត់ផ្គង់ (សង្ខេប)', description: 'Total bought from each vendor.', descriptionKm: 'ការទិញសរុប ពីអ្នកផ្គត់ផ្គង់នីមួយៗ', dateMode: 'range', filters: ['vendor'], run: purchasesByVendorSummary },
  { key: 'purchases-by-vendor-detail', category: 'purchases', title: 'Purchases by Vendor Detail', titleKm: 'ការទិញតាមអ្នកផ្គត់ផ្គង់ (លម្អិត)', description: 'Each bill line from each vendor.', descriptionKm: 'បន្ទាត់វិក្កយបត្រ ពីអ្នកផ្គត់ផ្គង់', dateMode: 'range', filters: ['vendor', 'item'], run: purchasesByVendorDetail },
  { key: 'purchases-by-item-summary', category: 'purchases', title: 'Purchases by Item Summary', titleKm: 'ការទិញតាមទំនិញ (សង្ខេប)', description: 'Quantity and cost bought of each item.', descriptionKm: 'បរិមាណ និងថ្លៃទិញ តាមទំនិញ', dateMode: 'range', filters: ['vendor', 'item'], run: purchasesByItemSummary },
  { key: 'purchases-by-item-detail', category: 'purchases', title: 'Purchases by Item Detail', titleKm: 'ការទិញតាមទំនិញ (លម្អិត)', description: 'Each purchase of each item.', descriptionKm: 'ការទិញនីមួយៗ តាមទំនិញ', dateMode: 'range', filters: ['vendor', 'item'], run: purchasesByItemDetail },
  { key: 'open-purchase-orders', category: 'purchases', title: 'Open Purchase Orders', titleKm: 'ការបញ្ជាទិញនៅចំហ', description: 'Purchase orders with items still to receive.', descriptionKm: 'ការបញ្ជាទិញ ដែលមិនទាន់ទទួលទំនិញគ្រប់', dateMode: 'none', filters: ['vendor', 'item'], run: openPurchaseOrders },

  { key: 'sales-by-channel', category: 'industry', title: 'Sales by Channel (Retail)', titleKm: 'ការលក់តាមឆានែល', description: 'Shop, Facebook, Telegram, web link and table sales compared.', descriptionKm: 'ការលក់ក្នុងហាង Facebook Telegram និងតុ', dateMode: 'range', run: salesByChannel },
  { key: 'daily-sales-summary', category: 'industry', title: 'Daily Sales Summary (Retail)', titleKm: 'សង្ខេបការលក់ប្រចាំថ្ងៃ', description: 'Net sales, VAT and cash collected each day.', descriptionKm: 'ការលក់សុទ្ធ អាករ និងប្រាក់ទទួល ប្រចាំថ្ងៃ', dateMode: 'range', run: dailySales },
];
