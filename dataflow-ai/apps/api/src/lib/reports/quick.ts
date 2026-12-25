/** For a selected record: QuickReport (all its transactions), Transaction History (linked records), Transaction Journal (debits/credits). */
import { prisma, HttpError } from '../core';
import { accountsOf, activity, signed } from './ledger';
import { C, buildCtx, c, normalizeBody, data, header, n, r2, rangeText, sourceLabel, subtotal, total, ymd, type LinkKind, type ReportParams, type ReportResult, type ReportRow, type ReportBody } from './core';

export type QuickKind = 'account' | 'customer' | 'vendor' | 'item' | 'employee';

async function wrap(companyId: string, key: string, title: string, titleKm: string, body: ReportBody, params: ReportParams): Promise<ReportResult> {
  normalizeBody(body);
  const co = await prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true } });
  return { key, title, titleKm, subtitle: body.subtitle ?? '', companyName: co?.displayName || co?.name || '', generatedAt: new Date().toISOString(), basis: 'Accrual Basis', params, columns: body.columns, rows: body.rows, notes: body.notes };
}

/** Search records to pick for QuickReport. */
export async function lookup(companyId: string, kind: string, q: string) {
  const s = q.trim();
  const ci = { contains: s, mode: 'insensitive' as const };
  if (kind === 'account') {
    const r = await prisma.chartOfAccount.findMany({ where: { companyId, ...(s ? { OR: [{ code: { startsWith: s } }, { name: ci }, { nameKm: ci }] } : {}) }, orderBy: { code: 'asc' }, take: 30, select: { id: true, code: true, name: true, accountType: true } });
    return r.map((x) => ({ id: x.id, label: `${x.code} · ${x.name}`, hint: x.accountType }));
  }
  if (kind === 'customer') {
    const r = await prisma.customer.findMany({ where: { companyId, status: { not: 'MERGED' }, ...(s ? { OR: [{ name: ci }, { phone: { contains: s } }] } : {}) }, orderBy: { name: 'asc' }, take: 30, select: { id: true, name: true, phone: true } });
    return r.map((x) => ({ id: x.id, label: x.name, hint: x.phone ?? '' }));
  }
  if (kind === 'vendor') {
    const r = await prisma.vendor.findMany({ where: { companyId, ...(s ? { OR: [{ companyName: ci }, { vendorCode: ci }] } : {}) }, orderBy: { companyName: 'asc' }, take: 30, select: { id: true, companyName: true, vendorCode: true } });
    return r.map((x) => ({ id: x.id, label: x.companyName, hint: x.vendorCode }));
  }
  if (kind === 'item') {
    const r = await prisma.product.findMany({ where: { companyId, ...(s ? { OR: [{ name: ci }, { sku: ci }, { shortCode: s }, { barcode: s }] } : {}) }, orderBy: { name: 'asc' }, take: 30, select: { id: true, name: true, sku: true } });
    return r.map((x) => ({ id: x.id, label: x.name, hint: x.sku }));
  }
  if (kind === 'employee') {
    const r = await prisma.employee.findMany({ where: { companyId, ...(s ? { OR: [{ firstName: ci }, { lastName: ci }, { employeeCode: ci }] } : {}) }, orderBy: { firstName: 'asc' }, take: 30, select: { id: true, firstName: true, lastName: true, employeeCode: true } });
    return r.map((x) => ({ id: x.id, label: `${x.firstName} ${x.lastName}`.trim(), hint: x.employeeCode }));
  }
  if (kind === 'order') {
    const r = await prisma.salesOrder.findMany({ where: { companyId, ...(s ? { OR: [{ orderNumber: ci }, { customerName: ci }] } : {}) }, orderBy: { orderDate: 'desc' }, take: 30, select: { id: true, orderNumber: true, customerName: true, grandTotal: true } });
    return r.map((x) => ({ id: x.id, label: `${x.orderNumber} · ${x.customerName}`, hint: `$${x.grandTotal.toFixed(2)}` }));
  }
  if (kind === 'bill') {
    const r = await prisma.supplierBill.findMany({ where: { companyId, ...(s ? { OR: [{ billNumber: ci }, { supplierName: ci }] } : {}) }, orderBy: { billDate: 'desc' }, take: 30, select: { id: true, billNumber: true, supplierName: true, totalAmount: true } });
    return r.map((x) => ({ id: x.id, label: `${x.billNumber} · ${x.supplierName}`, hint: `$${n(x.totalAmount).toFixed(2)}` }));
  }
  if (kind === 'entry') {
    const r = await prisma.journalEntry.findMany({ where: { companyId, ...(s ? { OR: [{ entryNumber: ci }, { description: ci }, { reference: ci }] } : {}) }, orderBy: { entryDate: 'desc' }, take: 30, select: { id: true, entryNumber: true, description: true, sourceType: true } });
    return r.map((x) => ({ id: x.id, label: `${x.entryNumber} · ${x.description}`.slice(0, 90), hint: sourceLabel(x.sourceType) }));
  }
  if (kind === 'warehouse') {
    const r = await prisma.warehouse.findMany({ where: { companyId, isActive: true, ...(s ? { name: ci } : {}) }, orderBy: { name: 'asc' }, take: 30, select: { id: true, name: true, code: true } });
    return r.map((x) => ({ id: x.id, label: x.name, hint: x.code }));
  }
  throw new HttpError(400, 'Unknown record type');
}

export async function quickReport(companyId: string, kind: QuickKind, id: string, params: ReportParams): Promise<ReportResult> {
  const ctx = buildCtx(companyId, { dateMode: 'range', defaultRange: 'thisYearToDate' }, params);
  const range = { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to };
  const rows: ReportRow[] = [];

  if (kind === 'account') {
    const acc = (await accountsOf(companyId)).find((a) => a.id === id);
    if (!acc) throw new HttpError(404, 'Account not found');
    const [open, lines] = await Promise.all([
      ctx.from ? activity(companyId, undefined, new Date(ctx.from.getTime() - 1)) : Promise.resolve(new Map<string, { debit: number; credit: number }>()),
      prisma.journalEntryLine.findMany({
        where: { companyId, accountId: id, journalEntry: { status: { in: ['POSTED', 'REVERSED'] }, entryDate: range } },
        orderBy: [{ journalEntry: { entryDate: 'asc' } }, { journalEntry: { entryNumber: 'asc' } }],
        take: 10000,
        select: { debit: true, credit: true, partnerName: true, description: true, journalEntry: { select: { id: true, entryNumber: true, entryDate: true, description: true, sourceType: true } } },
      }),
    ]);
    let bal = signed(acc, open.get(acc.id));
    rows.push(header(`${acc.code} · ${acc.name}`));
    rows.push(data({ name: 'Beginning balance', balance: bal }, 1));
    for (const l of lines) {
      const amt = signed(acc, { debit: n(l.debit), credit: n(l.credit) });
      bal = r2(bal + amt);
      rows.push(data({ type: sourceLabel(l.journalEntry.sourceType), date: ymd(l.journalEntry.entryDate), num: l.journalEntry.entryNumber, name: l.partnerName ?? '', memo: l.description ?? l.journalEntry.description, amount: amt, balance: bal }, 1, { kind: 'entry', id: l.journalEntry.id }));
    }
    rows.push(total({ name: `Total ${acc.name}`, amount: r2(lines.reduce((s, l) => s + signed(acc, { debit: n(l.debit), credit: n(l.credit) }), 0)), balance: bal }));
    return wrap(companyId, 'quickreport', `Account QuickReport — ${acc.name}`, `របាយការណ៍រហ័ស — ${acc.nameKm ?? acc.name}`, { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.name(), C.memo(), C.amount(), C.balance()], rows }, { ...params, from: ctx.fromYmd ?? undefined, to: ctx.toYmd });
  }

  if (kind === 'customer') {
    const cust = await prisma.customer.findFirst({ where: { id, companyId }, select: { name: true } });
    if (!cust) throw new HttpError(404, 'Customer not found');
    const [orders, pays] = await Promise.all([
      prisma.salesOrder.findMany({ where: { companyId, customerId: id, orderDate: range }, orderBy: { orderDate: 'asc' }, select: { id: true, orderNumber: true, orderDate: true, status: true, grandTotal: true, paidAmount: true, sellerName: true } }),
      prisma.commercePayment.findMany({ where: { companyId, order: { customerId: id }, createdAt: range }, orderBy: { createdAt: 'asc' }, select: { orderId: true, amount: true, method: true, status: true, createdAt: true, order: { select: { orderNumber: true } } } }),
    ]);
    const txns = [
      ...orders.map((o) => ({ d: o.orderDate, cells: { type: o.status === 'CANCELLED' ? 'Invoice (cancelled)' : 'Invoice', date: ymd(o.orderDate), num: o.orderNumber, memo: o.sellerName ?? '', amount: o.status === 'CANCELLED' ? 0 : o.grandTotal, open: r2(o.grandTotal - o.paidAmount) }, id: o.id })),
      ...pays.map((p) => ({ d: p.createdAt, cells: { type: p.status === 'CREDIT_NOTE' ? 'Credit Memo' : p.status === 'REFUNDED' ? 'Refund' : 'Payment', date: ymd(p.createdAt), num: p.order?.orderNumber ?? '', memo: p.method, amount: -n(p.amount), open: null }, id: p.orderId })),
    ].sort((a, b) => a.d.getTime() - b.d.getTime());
    let bal = 0;
    rows.push(header(cust.name));
    for (const t of txns) {
      bal = r2(bal + Number(t.cells.amount));
      rows.push(data({ ...t.cells, balance: bal }, 1, { kind: 'order', id: t.id }));
    }
    rows.push(total({ type: 'TOTAL', amount: bal }));
    return wrap(companyId, 'quickreport', `Customer QuickReport — ${cust.name}`, `របាយការណ៍រហ័ស — ${cust.name}`, { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.memo(), C.amount(), C.amount('open', 'Open', 'នៅសល់'), C.balance()], rows }, { ...params, from: ctx.fromYmd ?? undefined, to: ctx.toYmd });
  }

  if (kind === 'vendor') {
    const v = await prisma.vendor.findFirst({ where: { id, companyId }, select: { companyName: true } });
    if (!v) throw new HttpError(404, 'Vendor not found');
    const [bills, pays, pos] = await Promise.all([
      prisma.supplierBill.findMany({ where: { companyId, vendorId: id, billDate: range }, select: { id: true, billNumber: true, billDate: true, status: true, totalAmount: true, paidAmount: true } }),
      prisma.vendorPayment.findMany({ where: { companyId, vendorId: id, paymentDate: range }, select: { paymentNumber: true, paymentDate: true, amount: true, method: true, status: true } }),
      prisma.purchaseOrder.findMany({ where: { companyId, vendorId: id, orderDate: range }, select: { id: true, poNumber: true, orderDate: true, status: true, totalAmount: true } }),
    ]);
    const txns = [
      ...pos.map((p) => ({ d: p.orderDate, cells: { type: `Purchase Order (${p.status.toLowerCase()})`, date: ymd(p.orderDate), num: p.poNumber, amount: 0, memo: `$${n(p.totalAmount).toFixed(2)} ordered`, open: null }, link: { kind: 'po' as LinkKind, id: p.id } })),
      ...bills.map((b) => ({ d: b.billDate, cells: { type: b.status === 'VOIDED' ? 'Bill (void)' : 'Bill', date: ymd(b.billDate), num: b.billNumber, amount: b.status === 'VOIDED' ? 0 : n(b.totalAmount), memo: '', open: r2(n(b.totalAmount) - n(b.paidAmount)) }, link: { kind: 'bill' as LinkKind, id: b.id } })),
      ...pays.map((p) => ({ d: p.paymentDate, cells: { type: 'Bill Pmt', date: ymd(p.paymentDate), num: p.paymentNumber, amount: p.status === 'COMPLETED' ? -n(p.amount) : 0, memo: `${p.method} · ${p.status.toLowerCase()}`, open: null }, link: undefined })),
    ].sort((a, b) => a.d.getTime() - b.d.getTime());
    let bal = 0;
    rows.push(header(v.companyName));
    for (const t of txns) {
      bal = r2(bal + Number(t.cells.amount));
      rows.push(data({ ...t.cells, balance: bal }, 1, t.link));
    }
    rows.push(total({ type: 'TOTAL', amount: bal }));
    return wrap(companyId, 'quickreport', `Vendor QuickReport — ${v.companyName}`, `របាយការណ៍រហ័ស — ${v.companyName}`, { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.memo(), C.amount(), C.amount('open', 'Open', 'នៅសល់'), C.balance()], rows }, { ...params, from: ctx.fromYmd ?? undefined, to: ctx.toYmd });
  }

  if (kind === 'item') {
    const p = await prisma.product.findFirst({ where: { id, companyId }, select: { name: true, sku: true, stockQty: true } });
    if (!p) throw new HttpError(404, 'Item not found');
    const [sales, buys, moves] = await Promise.all([
      prisma.salesOrderItem.findMany({ where: { productId: id, order: { companyId, orderDate: range, status: { notIn: ['CANCELLED'] } } }, select: { quantity: true, unitPrice: true, lineTotal: true, order: { select: { id: true, orderNumber: true, orderDate: true, customerName: true, status: true } } } }),
      prisma.supplierBillLine.findMany({ where: { productId: id, bill: { companyId, billDate: range, status: { notIn: ['VOIDED'] } } }, select: { quantity: true, unitPrice: true, lineTotal: true, bill: { select: { id: true, billNumber: true, billDate: true, supplierName: true } } } }),
      prisma.inventoryMovement.findMany({ where: { companyId, productId: id, createdAt: range, movementType: { notIn: ['SALE_ISSUE'] } }, select: { movementType: true, quantityDelta: true, totalCost: true, createdAt: true, reason: true, journalEntryId: true, warehouse: true, targetWarehouse: true } }),
    ]);
    const txns = [
      ...sales.map((s) => ({ d: s.order.orderDate, counts: true, cells: { type: 'Invoice', date: ymd(s.order.orderDate), num: s.order.orderNumber, name: s.order.customerName, qty: -s.quantity, price: s.unitPrice, amount: s.lineTotal }, link: { kind: 'order' as LinkKind, id: s.order.id } })),
      // Bills are shown for their cost; the stock itself arrives as a receipt movement, so bill qty is not counted twice.
      ...buys.map((b) => ({ d: b.bill.billDate, counts: false, cells: { type: 'Bill', date: ymd(b.bill.billDate), num: b.bill.billNumber, name: b.bill.supplierName, qty: b.quantity, price: n(b.unitPrice), amount: n(b.lineTotal) }, link: { kind: 'bill' as LinkKind, id: b.bill.id } })),
      ...moves.map((m) => {
        const moved = m.movementType === 'TRANSFER';
        const amount = m.totalCost == null || moved ? null : r2(Math.sign(m.quantityDelta) * Math.abs(m.totalCost));
        const name = moved ? `moved ${m.quantityDelta}: ${m.warehouse} → ${m.targetWarehouse ?? '?'}` : m.reason ?? '';
        return { d: m.createdAt, counts: !moved, cells: { type: m.movementType.replace(/_/g, ' ').toLowerCase(), date: ymd(m.createdAt), num: '', name, qty: moved ? null : m.quantityDelta, price: null, amount }, link: m.journalEntryId ? { kind: 'entry' as LinkKind, id: m.journalEntryId } : undefined };
      }),
    ].sort((a, b) => a.d.getTime() - b.d.getTime());
    rows.push(header(`${p.name} (${p.sku}) — on hand now ${p.stockQty}`));
    for (const t of txns) rows.push(data(t.cells, 1, t.link));
    rows.push(total({ type: 'Net stock change', qty: txns.reduce((s, t) => s + (t.counts === false ? 0 : Number(t.cells.qty) || 0), 0) }));
    return wrap(companyId, 'quickreport', `Item QuickReport — ${p.name}`, `របាយការណ៍រហ័ស — ${p.name}`, { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.name(), C.qty(), C.amount('price', 'Price', 'តម្លៃ'), C.amount()], rows }, { ...params, from: ctx.fromYmd ?? undefined, to: ctx.toYmd });
  }

  // employee
  const e = await prisma.employee.findFirst({ where: { id, companyId }, select: { firstName: true, lastName: true, employeeCode: true } });
  if (!e) throw new HttpError(404, 'Employee not found');
  const items = await prisma.payrollRunItem.findMany({ where: { companyId, employeeId: id, payrollRun: { payDate: range } }, orderBy: { payrollRun: { payDate: 'asc' } }, include: { payrollRun: { select: { runNumber: true, periodKey: true, payDate: true, status: true, accrualJournalEntryId: true } } } });
  const name = `${e.firstName} ${e.lastName}`.trim();
  rows.push(header(`${name} (${e.employeeCode})`));
  for (const i of items) rows.push(data({ type: `Payroll (${i.payrollRun.status.toLowerCase()})`, date: ymd(i.payrollRun.payDate), num: i.payrollRun.runNumber, memo: i.payrollRun.periodKey, gross: n(i.grossSalaryUsd), tax: n(i.taxOnSalaryUsd), net: n(i.netSalaryUsd), status: i.paymentStatus }, 1, i.payrollRun.accrualJournalEntryId ? { kind: 'entry', id: i.payrollRun.accrualJournalEntryId } : undefined));
  rows.push(total({ type: 'TOTAL', gross: r2(items.reduce((s, i) => s + n(i.grossSalaryUsd), 0)), tax: r2(items.reduce((s, i) => s + n(i.taxOnSalaryUsd), 0)), net: r2(items.reduce((s, i) => s + n(i.netSalaryUsd), 0)) }));
  return wrap(companyId, 'quickreport', `Employee QuickReport — ${name}`, `របាយការណ៍រហ័ស — ${name}`, { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.memo(), C.amount('gross', 'Gross', 'ដុល'), C.amount('tax', 'Tax', 'ពន្ធ'), C.amount('net', 'Net', 'សុទ្ធ'), c('status', 'Paid', 'បានបង់')], rows }, { ...params, from: ctx.fromYmd ?? undefined, to: ctx.toYmd });
}

// ── Transaction History & Journal ───────────────────────────────────────────

type Link = { kind: LinkKind; id: string };

/** The records linked to a transaction and the journal entries behind them. */
async function relatedOf(companyId: string, kind: LinkKind, id: string) {
  const rows: Array<{ type: string; date: Date; num: string; name: string; status: string; amount: number; link?: Link; role: string }> = [];
  const sourceIds = new Set<string>([id]);
  let title = '';
  if (kind === 'order') {
    const o = await prisma.salesOrder.findFirst({ where: { id, companyId }, select: { id: true, orderNumber: true, orderDate: true, customerName: true, status: true, grandTotal: true } });
    if (!o) throw new HttpError(404, 'Sale not found');
    title = `Invoice ${o.orderNumber}`;
    rows.push({ role: 'This transaction', type: 'Invoice', date: o.orderDate, num: o.orderNumber, name: o.customerName, status: o.status, amount: o.grandTotal });
    const [pays, quote] = await Promise.all([
      prisma.commercePayment.findMany({ where: { companyId, orderId: id }, orderBy: { createdAt: 'asc' }, select: { id: true, amount: true, method: true, status: true, createdAt: true } }),
      prisma.crmQuotation.findFirst({ where: { companyId, orderId: id }, select: { quoteNumber: true, createdAt: true, status: true, grandTotal: true } }),
    ]);
    if (quote) rows.push({ role: 'Created from', type: 'Estimate', date: quote.createdAt, num: quote.quoteNumber, name: o.customerName, status: quote.status, amount: n(quote.grandTotal) });
    for (const p of pays) {
      sourceIds.add(p.id);
      rows.push({ role: 'Linked', type: p.status === 'CREDIT_NOTE' ? 'Credit Memo' : p.status === 'REFUNDED' ? 'Payment (refunded)' : `Payment (${p.method})`, date: p.createdAt, num: '', name: o.customerName, status: p.status, amount: n(p.amount) });
    }
  } else if (kind === 'bill') {
    const b = await prisma.supplierBill.findFirst({ where: { id, companyId }, select: { id: true, billNumber: true, billDate: true, supplierName: true, status: true, totalAmount: true, purchaseOrderId: true, goodsReceiptId: true } });
    if (!b) throw new HttpError(404, 'Bill not found');
    title = `Bill ${b.billNumber}`;
    rows.push({ role: 'This transaction', type: 'Bill', date: b.billDate, num: b.billNumber, name: b.supplierName, status: b.status, amount: n(b.totalAmount) });
    const [po, allocs] = await Promise.all([
      b.purchaseOrderId ? prisma.purchaseOrder.findFirst({ where: { id: b.purchaseOrderId, companyId }, select: { id: true, poNumber: true, orderDate: true, status: true, totalAmount: true } }) : null,
      prisma.vendorPaymentAllocation.findMany({ where: { billId: id }, include: { payment: { select: { id: true, paymentNumber: true, paymentDate: true, status: true, amount: true, vendorName: true } } } }),
    ]);
    if (po) rows.push({ role: 'Created from', type: 'Purchase Order', date: po.orderDate, num: po.poNumber, name: b.supplierName, status: po.status, amount: n(po.totalAmount), link: { kind: 'po', id: po.id } });
    if (b.goodsReceiptId) {
      const gr = await prisma.goodsReceipt.findFirst({ where: { id: b.goodsReceiptId }, select: { id: true } }).catch(() => null);
      if (gr) sourceIds.add(gr.id);
    }
    for (const a of allocs) {
      sourceIds.add(a.payment.id);
      rows.push({ role: 'Linked', type: 'Bill Pmt', date: a.payment.paymentDate, num: a.payment.paymentNumber, name: a.payment.vendorName, status: a.payment.status, amount: n(a.amount) });
    }
  } else if (kind === 'po') {
    const po = await prisma.purchaseOrder.findFirst({ where: { id, companyId }, select: { id: true, poNumber: true, orderDate: true, status: true, totalAmount: true, vendorName: true } });
    if (!po) throw new HttpError(404, 'Purchase order not found');
    title = `Purchase Order ${po.poNumber}`;
    rows.push({ role: 'This transaction', type: 'Purchase Order', date: po.orderDate, num: po.poNumber, name: po.vendorName, status: po.status, amount: n(po.totalAmount) });
    const bills = await prisma.supplierBill.findMany({ where: { companyId, purchaseOrderId: id }, select: { id: true, billNumber: true, billDate: true, status: true, totalAmount: true } });
    for (const b of bills) {
      sourceIds.add(b.id);
      rows.push({ role: 'Linked', type: 'Bill', date: b.billDate, num: b.billNumber, name: po.vendorName, status: b.status, amount: n(b.totalAmount), link: { kind: 'bill', id: b.id } });
    }
  } else if (kind === 'entry') {
    const e = await prisma.journalEntry.findFirst({ where: { id, companyId }, select: { id: true, entryNumber: true, entryDate: true, description: true, sourceType: true, sourceId: true, status: true, totalDebit: true, reversedEntryId: true } });
    if (!e) throw new HttpError(404, 'Journal entry not found');
    title = `${sourceLabel(e.sourceType)} ${e.entryNumber}`;
    rows.push({ role: 'This transaction', type: sourceLabel(e.sourceType), date: e.entryDate, num: e.entryNumber, name: e.description, status: e.status, amount: n(e.totalDebit) });
    if (e.sourceId) {
      sourceIds.add(e.sourceId);
      if (e.sourceType === 'SALES_ORDER') rows.push({ role: 'Source', type: 'Invoice', date: e.entryDate, num: '', name: 'Open the sale', status: '', amount: 0, link: { kind: 'order', id: e.sourceId } });
      if (e.sourceType === 'SUPPLIER_BILL') rows.push({ role: 'Source', type: 'Bill', date: e.entryDate, num: '', name: 'Open the bill', status: '', amount: 0, link: { kind: 'bill', id: e.sourceId } });
    }
    if (e.reversedEntryId) sourceIds.add(e.reversedEntryId);
  } else {
    throw new HttpError(400, 'Pick a sale, bill, purchase order or journal entry');
  }
  const ids = [...sourceIds];
  const entries = await prisma.journalEntry.findMany({
    where: { companyId, OR: [{ id: { in: ids } }, { sourceId: { in: ids } }, { reversedEntryId: { in: ids } }] },
    orderBy: [{ entryDate: 'asc' }, { entryNumber: 'asc' }],
    include: { lines: { orderBy: { lineNo: 'asc' }, include: { account: { select: { id: true, code: true, name: true } } } } },
  });
  return { title, rows, entries };
}

export async function transactionHistory(companyId: string, kind: LinkKind, id: string): Promise<ReportResult> {
  const { title, rows: rel, entries } = await relatedOf(companyId, kind, id);
  const rows: ReportRow[] = [];
  for (const role of ['This transaction', 'Created from', 'Source', 'Linked']) {
    const list = rel.filter((r) => r.role === role);
    if (!list.length) continue;
    rows.push(header(role));
    for (const r of list) rows.push(data({ type: r.type, date: ymd(r.date), num: r.num, name: r.name, status: r.status, amount: r.amount || null }, 1, r.link));
  }
  if (entries.length) {
    rows.push(header('Posted to the books'));
    for (const e of entries) rows.push(data({ type: sourceLabel(e.sourceType), date: ymd(e.entryDate), num: e.entryNumber, name: e.description, status: e.status, amount: n(e.totalDebit) }, 1, { kind: 'entry', id: e.id }));
  }
  return wrap(companyId, 'transaction-history', `Transaction History — ${title}`, `ប្រវត្តិប្រតិបត្តិការ — ${title}`, { columns: [C.type(), C.date(), C.num(), C.name(), c('status', 'Status', 'ស្ថានភាព'), C.amount()], rows }, {});
}

export async function transactionJournal(companyId: string, kind: LinkKind, id: string): Promise<ReportResult> {
  const { title, entries } = await relatedOf(companyId, kind, id);
  const rows: ReportRow[] = [];
  let td = 0;
  let tc = 0;
  for (const e of entries) {
    rows.push({ cells: { type: sourceLabel(e.sourceType), date: ymd(e.entryDate), num: e.entryNumber, name: e.description }, level: 0, kind: 'header' });
    let d = 0;
    let cr = 0;
    for (const l of e.lines) {
      d = r2(d + n(l.debit));
      cr = r2(cr + n(l.credit));
      rows.push(data({ account: `${l.account.code} · ${l.account.name}`, name: l.partnerName ?? '', memo: l.description ?? '', debit: n(l.debit) || null, credit: n(l.credit) || null }, 1, { kind: 'account', id: l.account.id }));
    }
    rows.push(subtotal({ name: e.status === 'REVERSED' ? 'Entry total (reversed later)' : 'Entry total', debit: d, credit: cr }, 1));
    td = r2(td + d);
    tc = r2(tc + cr);
  }
  if (!entries.length) rows.push(data({ name: 'Nothing has been posted to the books for this record yet.' }, 0));
  else rows.push(total({ name: 'TOTAL', debit: td, credit: tc }));
  return wrap(companyId, 'transaction-journal', `Transaction Journal — ${title}`, `ទិនានុប្បវត្តិប្រតិបត្តិការ — ${title}`, { columns: [C.type(), C.date(), C.num(), C.name(), c('account', 'Account', 'គណនី'), C.memo(), c('debit', 'Debit', 'ឥណពន្ធ', 'money'), c('credit', 'Credit', 'ឥណទាន', 'money')], rows }, {});
}
