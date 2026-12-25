import { randomUUID } from 'node:crypto';
import { prisma, HttpError } from './core';
import { needsProcurementApproval, type ProcurementActor } from './procurementService';
import { createProcurementBill, createVendorPayment, receiveGoodsAgainstPo } from './procurementExecutionService';

/**
 * Vendor work in the QuickBooks order:
 *  Enter Bills (expenses, or items received with the bill) · Write Checks (a bill paid on the spot)
 *  Receive Items → Enter Bill for Received Items · Pay Bills · Bill Tracker · A/P reports.
 * Bills live in supplier_bills whichever screen made them, so every list and report sees all of them.
 */

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (v == null ? 0 : Number(v));
const DAY = 86_400_000;

/** Today in Phnom Penh as a UTC-midnight date (bill dates are stored that way). */
function todayPp(): Date {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return new Date(`${ymd}T00:00:00.000Z`);
}
const daysBetween = (from: Date, to: Date) => Math.floor((to.getTime() - from.getTime()) / DAY);

const OPEN_STATUSES = ['APPROVED', 'PARTIAL'];

type MoneyOut = { method: 'CASH' | 'BANK_TRANSFER' | 'KHQR' | 'CHECK'; ledgerAccountCode?: string | null; reference?: string | null };

/* ───────────────────────── Enter Bills / Receive Items and Enter Bill / Write Checks ───────────────────────── */

export async function enterBill(
  companyId: string,
  input: {
    vendorId?: string | null;
    supplierName?: string | null;
    vendorInvoiceRef?: string | null;
    billDate?: string | null;
    dueDate?: string | null;
    taxRatePct?: number;
    notes?: string | null;
    /** From a purchase order: item lines carry its PO line ids. */
    purchaseOrderId?: string | null;
    /** Where received items go (Receive Items and Enter Bill). */
    warehouseId?: string | null;
    expenseAccountCode?: string | null;
    expenses?: { accountCode?: string | null; description: string; amount: number }[];
    items?: { poLineId?: string | null; productId: string; description?: string | null; quantity: number; unitPrice: number }[];
    /** Write Checks: the bill is paid now from this account. */
    paidNow?: MoneyOut | null;
    idempotencyKey?: string | null;
  },
  actor: ProcurementActor,
) {
  const expenses = (input.expenses ?? []).filter((e) => e.amount > 0);
  const items = (input.items ?? []).filter((i) => i.quantity > 0);
  if (!expenses.length && !items.length) throw new HttpError(422, 'Add at least one expense or item line.');

  const vendor = input.vendorId ? await prisma.vendor.findFirst({ where: { companyId, id: input.vendorId } }) : null;
  if (input.vendorId && !vendor) throw new HttpError(404, 'Vendor not found');
  if (vendor && vendor.status === 'BLOCKED') throw new HttpError(409, `${vendor.companyName} is blocked.`);
  const supplierName = (vendor?.companyName ?? input.supplierName ?? '').trim();
  if (!supplierName) throw new HttpError(422, 'Choose a vendor.');

  const po = input.purchaseOrderId
    ? await prisma.purchaseOrder.findFirst({ where: { companyId, id: input.purchaseOrderId }, include: { lines: true } })
    : null;
  if (input.purchaseOrderId && !po) throw new HttpError(404, 'Purchase order not found');
  if (po && !['APPROVED', 'SENT', 'PARTIAL_RECEIVED'].includes(po.status)) {
    throw new HttpError(409, `${po.poNumber} is ${po.status.toLowerCase().replace(/_/g, ' ')}: items can be received only on an approved, open order.`);
  }

  const subtotal = r2(expenses.reduce((s, e) => s + e.amount, 0) + items.reduce((s, i) => s + i.quantity * i.unitPrice, 0));
  const purchaseType = items.length ? 'INVENTORY' : 'EXPENSE';
  if (input.paidNow) {
    const check = await needsProcurementApproval(companyId, subtotal, purchaseType);
    if (check.required && !actor.isManager) {
      throw new HttpError(403, 'This amount needs a manager’s approval: save it as a bill (not paid now) so it can be approved first.');
    }
  }

  // Same vendor invoice number twice? Refuse before any stock comes in.
  if (input.vendorInvoiceRef?.trim()) {
    const dup = await prisma.supplierBill.findFirst({
      where: {
        companyId,
        status: { not: 'VOIDED' },
        vendorInvoiceRef: input.vendorInvoiceRef.trim(),
        supplierName: { equals: supplierName, mode: 'insensitive' },
      },
      select: { billNumber: true },
    });
    if (dup) throw new HttpError(409, `Vendor invoice ${input.vendorInvoiceRef} is already entered as ${dup.billNumber}.`);
  }

  const key = input.idempotencyKey?.trim() || `enter-bill:${randomUUID()}`;

  // Items: receive them into stock first (no "received, not billed" step: the bill is here now)
  let receiptId: string | null = null;
  const receiptLineFor = new Map<number, string>();
  if (items.length) {
    const receipt = await receiveGoodsAgainstPo(
      companyId,
      {
        purchaseOrderId: po?.id ?? null,
        vendorId: vendor?.id ?? po?.vendorId ?? null,
        supplierName,
        warehouseId: input.warehouseId ?? null,
        notes: input.vendorInvoiceRef ? `Received with vendor invoice ${input.vendorInvoiceRef}` : 'Received with the bill',
        idempotencyKey: `${key}:grn`,
        postGrni: false,
        lines: items.map((i) => ({ poLineId: i.poLineId ?? null, productId: i.productId, quantity: i.quantity, unitCost: i.unitPrice })),
      },
      actor,
    );
    receiptId = receipt.id;
    // A replay of the same save (double click, retry): the bill for this receipt is already there
    const already = await prisma.supplierBill.findFirst({ where: { companyId, goodsReceiptId: receipt.id, status: { not: 'VOIDED' } } });
    if (already) {
      const payment = input.paidNow ? await prisma.vendorPayment.findFirst({ where: { companyId, idempotencyKey: `${key}:pay` } }) : null;
      return {
        bill: { ...already, subtotal: num(already.subtotal), taxAmount: num(already.taxAmount), totalAmount: num(already.totalAmount), paidAmount: num(already.paidAmount) },
        match: null,
        payment,
      };
    }
    // Pair each item with its receipt line (same product, PO line and quantity)
    const used = new Set<string>();
    items.forEach((i, idx) => {
      const l = receipt.lines.find(
        (x) => !used.has(x.id) && x.productId === i.productId && (x.poLineId ?? null) === (i.poLineId ?? null) && x.quantity === i.quantity,
      );
      if (l) {
        used.add(l.id);
        receiptLineFor.set(idx, l.id);
      }
    });
  }

  const productNames = items.length
    ? new Map((await prisma.product.findMany({ where: { companyId, id: { in: items.map((i) => i.productId) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]))
    : new Map<string, string>();

  const out = await createProcurementBill(
    companyId,
    {
      vendorId: vendor?.id ?? po?.vendorId ?? null,
      supplierName,
      vendorInvoiceRef: input.vendorInvoiceRef ?? null,
      purchaseOrderId: po?.id ?? null,
      goodsReceiptId: receiptId,
      purchaseType,
      billDate: input.billDate ?? null,
      dueDate: input.dueDate ?? null,
      taxRatePct: input.taxRatePct ?? 0,
      expenseAccountCode: input.expenseAccountCode ?? null,
      notes: input.notes ?? null,
      // Stock is already in: a bill for received goods is not held back
      forceApprove: items.length > 0 || Boolean(input.paidNow),
      lines: [
        ...items.map((i, idx) => ({
          poLineId: i.poLineId ?? null,
          goodsReceiptLineId: receiptLineFor.get(idx) ?? null,
          productId: i.productId,
          description: i.description?.trim() || productNames.get(i.productId) || 'Item',
          quantity: i.quantity,
          unitPrice: i.unitPrice,
        })),
        ...expenses.map((e) => ({ accountCode: e.accountCode ?? null, description: e.description, quantity: 1, unitPrice: e.amount })),
      ],
    },
    actor,
  );

  let payment = null;
  if (input.paidNow && out.bill.status !== 'DRAFT') {
    payment = await createVendorPayment(
      companyId,
      {
        vendorId: out.bill.vendorId,
        vendorName: out.bill.supplierName,
        method: input.paidNow.method,
        ledgerAccountCode: input.paidNow.ledgerAccountCode ?? null,
        reference: input.paidNow.reference ?? null,
        paymentDate: input.billDate ?? null,
        amount: out.bill.totalAmount,
        idempotencyKey: `${key}:pay`,
        allocations: [{ billId: out.bill.id, amount: out.bill.totalAmount }],
      },
      actor,
    );
  }
  return { ...out, payment };
}

/* ───────────────────────── Enter Bill for Received Items ───────────────────────── */

/** Items received (Receive Items) that have no bill yet, per receipt. */
export async function unbilledReceipts(companyId: string, vendorId?: string | null) {
  const receipts = await prisma.goodsReceipt.findMany({
    where: {
      companyId,
      status: 'CONFIRMED',
      purchaseOrderId: { not: null },
      ...(vendorId ? { vendorId } : {}),
    },
    include: { lines: true },
    orderBy: { createdAt: 'asc' },
    take: 300,
  });
  return receipts
    .map((r) => {
      const lines = r.lines
        .filter((l) => l.quantity > l.billedQty)
        .map((l) => ({
          id: l.id,
          poLineId: l.poLineId,
          productId: l.productId,
          productName: l.productName,
          sku: l.sku,
          openQty: l.quantity - l.billedQty,
          receivedQty: l.quantity,
          unitCost: l.unitCost ?? 0,
          value: r2((l.quantity - l.billedQty) * (l.unitCost ?? 0)),
        }));
      return {
        id: r.id,
        receiptNumber: r.receiptNumber,
        purchaseOrderId: r.purchaseOrderId,
        purchaseOrderRef: r.purchaseOrderRef,
        vendorId: r.vendorId,
        supplierName: r.supplierName,
        warehouse: r.warehouse,
        receivedAt: r.confirmedAt ?? r.createdAt,
        accrued: Boolean(r.grniJournalId),
        lines,
        value: r2(lines.reduce((s, l) => s + l.value, 0)),
      };
    })
    .filter((r) => r.lines.length > 0);
}

export async function billForReceivedItems(
  companyId: string,
  input: {
    vendorInvoiceRef?: string | null;
    billDate?: string | null;
    dueDate?: string | null;
    taxRatePct?: number;
    notes?: string | null;
    lines: { goodsReceiptLineId: string; quantity: number; unitPrice: number }[];
  },
  actor: ProcurementActor,
) {
  const lines = input.lines.filter((l) => l.quantity > 0);
  if (!lines.length) throw new HttpError(422, 'Choose the received items to bill.');
  const grLines = await prisma.goodsReceiptLine.findMany({
    where: { id: { in: lines.map((l) => l.goodsReceiptLineId) }, receipt: { companyId } },
    include: { receipt: true },
  });
  if (grLines.length !== new Set(lines.map((l) => l.goodsReceiptLineId)).size) throw new HttpError(404, 'A received item was not found.');
  const vendorKeys = new Set(grLines.map((g) => g.receipt.vendorId ?? g.receipt.supplierName ?? ''));
  if (vendorKeys.size > 1) throw new HttpError(422, 'One bill is for one vendor: pick items received from the same vendor.');
  const poIds = new Set(grLines.map((g) => g.receipt.purchaseOrderId).filter(Boolean));
  const first = grLines[0]!.receipt;
  const byId = new Map(grLines.map((g) => [g.id, g]));

  return createProcurementBill(
    companyId,
    {
      vendorId: first.vendorId,
      supplierName: first.supplierName ?? 'Vendor',
      vendorInvoiceRef: input.vendorInvoiceRef ?? null,
      purchaseOrderId: poIds.size === 1 ? [...poIds][0]! : null,
      goodsReceiptId: new Set(grLines.map((g) => g.receiptId)).size === 1 ? first.id : null,
      purchaseType: 'INVENTORY',
      billDate: input.billDate ?? null,
      dueDate: input.dueDate ?? null,
      taxRatePct: input.taxRatePct ?? 0,
      notes: input.notes ?? null,
      lines: lines.map((l) => {
        const g = byId.get(l.goodsReceiptLineId)!;
        return {
          goodsReceiptLineId: g.id,
          poLineId: g.poLineId,
          productId: g.productId,
          description: g.productName,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
        };
      }),
    },
    actor,
  );
}

/* ───────────────────────── Pay Bills ───────────────────────── */

/** Open bills to pick from on Pay Bills: approved, with money still owed. */
export async function billsToPay(companyId: string, opts: { vendorId?: string | null; dueBy?: string | null }) {
  const today = todayPp();
  const vendor = opts.vendorId ? await prisma.vendor.findFirst({ where: { companyId, id: opts.vendorId }, select: { id: true, companyName: true } }) : null;
  const bills = await prisma.supplierBill.findMany({
    where: {
      companyId,
      status: { in: OPEN_STATUSES },
      ...(vendor ? { OR: [{ vendorId: vendor.id }, { vendorId: null, supplierName: { equals: vendor.companyName, mode: 'insensitive' } }] } : {}),
      ...(opts.dueBy ? { OR: [{ dueDate: null }, { dueDate: { lte: new Date(`${opts.dueBy}T00:00:00.000Z`) } }] } : {}),
    },
    orderBy: [{ dueDate: 'asc' }, { billDate: 'asc' }],
    take: 500,
  });
  return bills
    .map((b) => {
      const open = r2(num(b.totalAmount) - num(b.paidAmount));
      const payable = r2(Math.max(0, open - num(b.disputedAmount)));
      const due = b.dueDate ?? b.billDate;
      return {
        id: b.id,
        billNumber: b.billNumber,
        vendorInvoiceRef: b.vendorInvoiceRef,
        vendorId: b.vendorId,
        supplierName: b.supplierName,
        billDate: b.billDate,
        dueDate: b.dueDate,
        totalAmount: num(b.totalAmount),
        paidAmount: num(b.paidAmount),
        open,
        payable,
        onHold: num(b.disputedAmount) > 0.009,
        daysOverdue: Math.max(0, daysBetween(due, today)),
      };
    })
    .filter((b) => b.open > 0.009);
}

/**
 * Pays several bills at once from one cash / bank account. One payment per vendor (as QuickBooks does), each
 * allocated over that vendor's chosen bills.
 */
export async function payBills(
  companyId: string,
  input: MoneyOut & { paymentDate?: string | null; bills: { billId: string; amount: number }[]; idempotencyKey?: string | null },
  actor: ProcurementActor,
) {
  const chosen = input.bills.filter((b) => b.amount > 0);
  if (!chosen.length) throw new HttpError(422, 'Tick at least one bill to pay.');
  const bills = await prisma.supplierBill.findMany({ where: { companyId, id: { in: chosen.map((b) => b.billId) } } });
  if (bills.length !== new Set(chosen.map((b) => b.billId)).size) throw new HttpError(404, 'A bill was not found.');
  const byId = new Map(bills.map((b) => [b.id, b]));
  const groups = new Map<string, { vendorId: string | null; vendorName: string; allocations: { billId: string; amount: number }[] }>();
  for (const c of chosen) {
    const b = byId.get(c.billId)!;
    const k = b.vendorId ?? `name:${b.supplierName.trim().toLowerCase()}`;
    const g = groups.get(k) ?? { vendorId: b.vendorId, vendorName: b.supplierName, allocations: [] };
    g.allocations.push({ billId: b.id, amount: r2(c.amount) });
    groups.set(k, g);
  }
  const base = input.idempotencyKey?.trim() || `pay-bills:${randomUUID()}`;
  const payments = [];
  for (const [k, g] of groups) {
    payments.push(
      await createVendorPayment(
        companyId,
        {
          vendorId: g.vendorId,
          vendorName: g.vendorName,
          method: input.method,
          ledgerAccountCode: input.ledgerAccountCode ?? null,
          reference: input.reference ?? null,
          paymentDate: input.paymentDate ?? null,
          amount: r2(g.allocations.reduce((s, a) => s + a.amount, 0)),
          idempotencyKey: `${base}:${k}`,
          allocations: g.allocations,
        },
        actor,
      ),
    );
  }
  return { payments, total: r2(payments.reduce((s, p) => s + num(p.amount), 0)) };
}

/* ───────────────────────── Bill Tracker ───────────────────────── */

export async function billTracker(companyId: string) {
  const today = todayPp();
  const since30 = new Date(today.getTime() - 30 * DAY);
  const [pos, received, openBills, drafts, paid, payments] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where: { companyId, status: { in: ['PENDING_APPROVAL', 'APPROVED', 'SENT', 'PARTIAL_RECEIVED'] } },
      include: { lines: true },
      orderBy: { orderDate: 'desc' },
      take: 200,
    }),
    unbilledReceipts(companyId),
    prisma.supplierBill.findMany({ where: { companyId, status: { in: OPEN_STATUSES } }, orderBy: { dueDate: 'asc' }, take: 500 }),
    prisma.supplierBill.findMany({ where: { companyId, status: 'DRAFT' }, orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.supplierBill.findMany({ where: { companyId, status: 'PAID', updatedAt: { gte: since30 } }, orderBy: { updatedAt: 'desc' }, take: 100 }),
    prisma.vendorPayment.findMany({ where: { companyId, status: 'COMPLETED', paymentDate: { gte: since30 } }, select: { amount: true } }),
  ]);

  const poRows = pos.map((p) => {
    const openValue = r2(p.lines.reduce((s, l) => s + Math.max(0, l.orderedQty - l.receivedQty) * num(l.unitPrice), 0));
    return {
      id: p.id,
      poNumber: p.poNumber,
      vendorId: p.vendorId,
      vendorName: p.vendorName,
      status: p.status,
      orderDate: p.orderDate,
      expectedDate: p.expectedDate,
      totalAmount: num(p.totalAmount),
      openValue,
      late: !!p.expectedDate && p.expectedDate < today,
    };
  });
  const billRow = (b: (typeof openBills)[number]) => {
    const open = r2(num(b.totalAmount) - num(b.paidAmount));
    const due = b.dueDate ?? b.billDate;
    return {
      id: b.id,
      billNumber: b.billNumber,
      vendorInvoiceRef: b.vendorInvoiceRef,
      vendorId: b.vendorId,
      supplierName: b.supplierName,
      billDate: b.billDate,
      dueDate: b.dueDate,
      status: b.status,
      totalAmount: num(b.totalAmount),
      open,
      daysOverdue: Math.max(0, daysBetween(due, today)),
      dueInDays: daysBetween(today, due),
    };
  };
  const rows = openBills.map(billRow).filter((b) => b.open > 0.009);
  const overdue = rows.filter((b) => b.daysOverdue > 0);
  const unpaid = rows.filter((b) => b.daysOverdue === 0);
  const sum = (xs: { open: number }[]) => r2(xs.reduce((s, x) => s + x.open, 0));

  return {
    summary: {
      purchaseOrders: { count: poRows.length, amount: r2(poRows.reduce((s, p) => s + p.openValue, 0)) },
      toApprove: { count: poRows.filter((p) => p.status === 'PENDING_APPROVAL').length + drafts.length },
      receivedNotBilled: { count: received.length, amount: r2(received.reduce((s, r) => s + r.value, 0)) },
      unpaid: { count: unpaid.length, amount: sum(unpaid) },
      dueThisWeek: { count: unpaid.filter((b) => b.dueInDays <= 7).length, amount: sum(unpaid.filter((b) => b.dueInDays <= 7)) },
      overdue: { count: overdue.length, amount: sum(overdue) },
      paid30: { count: paid.length, amount: r2(payments.reduce((s, p) => s + num(p.amount), 0)) },
    },
    purchaseOrders: poRows,
    receivedNotBilled: received,
    unpaid,
    overdue,
    drafts: drafts.map((b) => ({ id: b.id, billNumber: b.billNumber, supplierName: b.supplierName, totalAmount: num(b.totalAmount), billDate: b.billDate, createdByName: b.createdByName })),
    paid: paid.map((b) => ({ id: b.id, billNumber: b.billNumber, supplierName: b.supplierName, totalAmount: num(b.totalAmount), paidAt: b.updatedAt })),
  };
}

/* ───────────────────────── Vendor Center & A/P reports ───────────────────────── */

const BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90plus'] as const;
type Bucket = (typeof BUCKETS)[number];
const bucketOf = (daysOverdue: number): Bucket =>
  daysOverdue <= 0 ? 'current' : daysOverdue <= 30 ? 'd1_30' : daysOverdue <= 60 ? 'd31_60' : daysOverdue <= 90 ? 'd61_90' : 'd90plus';

/**
 * What the company owes each vendor: open bills (by due date), less money paid ahead (unapplied advances).
 * Bills typed with only a name (no vendor record) are grouped by that name.
 */
export async function payablesByVendor(companyId: string) {
  const today = todayPp();
  const [vendors, bills, advances] = await Promise.all([
    prisma.vendor.findMany({ where: { companyId }, select: { id: true, vendorCode: true, companyName: true, phone: true, paymentTermsDays: true, status: true } }),
    prisma.supplierBill.findMany({ where: { companyId, status: { in: OPEN_STATUSES } }, orderBy: { dueDate: 'asc' } }),
    prisma.vendorPayment.findMany({ where: { companyId, status: 'COMPLETED', unappliedAmount: { gt: 0 } }, select: { vendorId: true, vendorName: true, unappliedAmount: true } }),
  ]);
  const byName = new Map(vendors.map((v) => [v.companyName.trim().toLowerCase(), v]));
  const keyOf = (vendorId: string | null, name: string) => vendorId ?? byName.get(name.trim().toLowerCase())?.id ?? `name:${name.trim().toLowerCase()}`;

  type Row = {
    key: string;
    vendorId: string | null;
    vendorCode: string | null;
    vendorName: string;
    phone: string | null;
    buckets: Record<Bucket, number>;
    open: number;
    overdue: number;
    advances: number;
    balance: number;
    bills: ReturnType<typeof detailRow>[];
  };
  const detailRow = (b: (typeof bills)[number]) => {
    const due = b.dueDate ?? b.billDate;
    const daysOverdue = daysBetween(due, today);
    return {
      id: b.id,
      billNumber: b.billNumber,
      vendorInvoiceRef: b.vendorInvoiceRef,
      billDate: b.billDate,
      dueDate: b.dueDate,
      totalAmount: num(b.totalAmount),
      open: r2(num(b.totalAmount) - num(b.paidAmount)),
      daysOverdue: Math.max(0, daysOverdue),
      bucket: bucketOf(daysOverdue),
      onHold: num(b.disputedAmount) > 0.009,
    };
  };
  const rows = new Map<string, Row>();
  const rowFor = (vendorId: string | null, name: string) => {
    const k = keyOf(vendorId, name);
    let r = rows.get(k);
    if (!r) {
      const v = vendors.find((x) => x.id === k);
      r = {
        key: k,
        vendorId: v?.id ?? null,
        vendorCode: v?.vendorCode ?? null,
        vendorName: v?.companyName ?? name,
        phone: v?.phone ?? null,
        buckets: { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 0 },
        open: 0,
        overdue: 0,
        advances: 0,
        balance: 0,
        bills: [],
      };
      rows.set(k, r);
    }
    return r;
  };
  for (const b of bills) {
    const d = detailRow(b);
    if (d.open <= 0.009) continue;
    const r = rowFor(b.vendorId, b.supplierName);
    r.bills.push(d);
    r.buckets[d.bucket] = r2(r.buckets[d.bucket] + d.open);
    r.open = r2(r.open + d.open);
    if (d.daysOverdue > 0) r.overdue = r2(r.overdue + d.open);
  }
  for (const a of advances) {
    const r = rowFor(a.vendorId, a.vendorName);
    r.advances = r2(r.advances + num(a.unappliedAmount));
  }
  const list = [...rows.values()].map((r) => ({ ...r, balance: r2(r.open - r.advances) })).sort((a, b) => b.balance - a.balance);
  const totals = {
    buckets: Object.fromEntries(BUCKETS.map((k) => [k, r2(list.reduce((s, r) => s + r.buckets[k], 0))])) as Record<Bucket, number>,
    open: r2(list.reduce((s, r) => s + r.open, 0)),
    overdue: r2(list.reduce((s, r) => s + r.overdue, 0)),
    advances: r2(list.reduce((s, r) => s + r.advances, 0)),
    balance: r2(list.reduce((s, r) => s + r.balance, 0)),
  };
  return { asOf: today.toISOString().slice(0, 10), vendors: list, totals, allVendors: vendors };
}

/** Vendor Center list: every vendor with what is owed, overdue, and its last bill / payment. */
export async function vendorCenter(companyId: string, q?: string | null) {
  const [ap, lastBills, lastPays] = await Promise.all([
    payablesByVendor(companyId),
    prisma.supplierBill.groupBy({ by: ['vendorId'], where: { companyId, vendorId: { not: null }, status: { not: 'VOIDED' } }, _max: { billDate: true }, _count: { _all: true } }),
    prisma.vendorPayment.groupBy({ by: ['vendorId'], where: { companyId, vendorId: { not: null }, status: 'COMPLETED' }, _max: { paymentDate: true } }),
  ]);
  const owe = new Map(ap.vendors.map((r) => [r.key, r]));
  const lastBill = new Map(lastBills.map((b) => [b.vendorId!, b]));
  const lastPay = new Map(lastPays.map((p) => [p.vendorId!, p._max.paymentDate]));
  const term = q?.trim().toLowerCase();
  const rows = ap.allVendors
    .filter((v) => !term || v.companyName.toLowerCase().includes(term) || v.vendorCode.toLowerCase().includes(term) || (v.phone ?? '').includes(term))
    .map((v) => {
      const o = owe.get(v.id);
      return {
        id: v.id,
        vendorCode: v.vendorCode,
        companyName: v.companyName,
        phone: v.phone,
        status: v.status,
        paymentTermsDays: v.paymentTermsDays,
        balance: o?.balance ?? 0,
        overdue: o?.overdue ?? 0,
        openBills: o?.bills.length ?? 0,
        bills: lastBill.get(v.id)?._count._all ?? 0,
        lastBillDate: lastBill.get(v.id)?._max.billDate ?? null,
        lastPaymentDate: lastPay.get(v.id) ?? null,
      };
    })
    .sort((a, b) => b.balance - a.balance || a.companyName.localeCompare(b.companyName));
  // Bills typed with a name only (no vendor record yet)
  const unlinked = ap.vendors.filter((r) => !r.vendorId).map((r) => ({ name: r.vendorName, balance: r.balance, openBills: r.bills.length }));
  return { vendors: rows, unlinked, totals: ap.totals };
}

/** A vendor's transactions, newest first: POs, receipts, bills, payments, returns. */
export async function vendorTransactions(companyId: string, vendorId: string) {
  const vendor = await prisma.vendor.findFirst({ where: { companyId, id: vendorId } });
  if (!vendor) throw new HttpError(404, 'Vendor not found');
  const nameMatch = { equals: vendor.companyName, mode: 'insensitive' as const };
  const [pos, receipts, bills, payments, returns] = await Promise.all([
    prisma.purchaseOrder.findMany({ where: { companyId, vendorId }, orderBy: { orderDate: 'desc' }, take: 60 }),
    prisma.goodsReceipt.findMany({ where: { companyId, vendorId }, include: { lines: true }, orderBy: { createdAt: 'desc' }, take: 60 }),
    prisma.supplierBill.findMany({ where: { companyId, OR: [{ vendorId }, { vendorId: null, supplierName: nameMatch }] }, orderBy: { billDate: 'desc' }, take: 120 }),
    prisma.vendorPayment.findMany({ where: { companyId, OR: [{ vendorId }, { vendorId: null, vendorName: nameMatch }] }, orderBy: { paymentDate: 'desc' }, take: 120 }),
    prisma.purchaseReturn.findMany({ where: { companyId, vendorId }, orderBy: { returnDate: 'desc' }, take: 40 }),
  ]);
  type Tx = { id: string; type: 'PO' | 'RECEIPT' | 'BILL' | 'PAYMENT' | 'RETURN'; number: string; date: Date; status: string; amount: number; open?: number; memo?: string | null };
  const rows: Tx[] = [
    ...pos.map((p) => ({ id: p.id, type: 'PO' as const, number: p.poNumber, date: p.orderDate, status: p.status, amount: num(p.totalAmount) })),
    ...receipts.map((r) => ({
      id: r.id,
      type: 'RECEIPT' as const,
      number: r.receiptNumber,
      date: r.confirmedAt ?? r.createdAt,
      status: r.lines.every((l) => l.billedQty >= l.quantity) ? 'BILLED' : 'NOT_BILLED',
      amount: r2(r.lines.reduce((s, l) => s + l.quantity * (l.unitCost ?? 0), 0)),
      memo: r.purchaseOrderRef,
    })),
    ...bills.map((b) => ({
      id: b.id,
      type: 'BILL' as const,
      number: b.billNumber,
      date: b.billDate,
      status: b.status,
      amount: num(b.totalAmount),
      open: r2(num(b.totalAmount) - num(b.paidAmount)),
      memo: b.vendorInvoiceRef,
    })),
    ...payments.map((p) => ({ id: p.id, type: 'PAYMENT' as const, number: p.paymentNumber, date: p.paymentDate, status: p.status, amount: num(p.amount), memo: p.reference })),
    ...returns.map((r) => ({ id: r.id, type: 'RETURN' as const, number: r.returnNumber, date: r.returnDate, status: r.status, amount: num(r.totalCredit) })),
  ].sort((a, b) => b.date.getTime() - a.date.getTime());

  const ap = await payablesByVendor(companyId);
  const owe = ap.vendors.find((r) => r.vendorId === vendorId);
  return {
    vendor: { ...vendor, openingBalance: num(vendor.openingBalance), creditLimit: num(vendor.creditLimit) },
    balance: owe?.balance ?? 0,
    overdue: owe?.overdue ?? 0,
    advances: owe?.advances ?? 0,
    buckets: owe?.buckets ?? { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 0 },
    openBills: owe?.bills ?? [],
    transactions: rows,
  };
}
