import { Prisma } from '@prisma/client';
import { prisma, HttpError } from './core';

/**
 * Sales discounts (Sales & Commerce):
 * - a discount on each order line and/or the whole order, as a percent or an amount
 * - every discount has a reason; the invoice can show the discount or only net prices
 * - each person may give up to their limit alone (Seller 10%, Team lead 20% by default); above it the
 *   discount becomes a request that someone with a higher limit approves
 */

export const DISCOUNT_TYPES = ['PERCENT', 'AMOUNT'] as const;
export type DiscountType = (typeof DISCOUNT_TYPES)[number];
export interface DiscountInput {
  type: DiscountType;
  value: number;
}

export const DISCOUNT_REASONS = ['CUSTOMER_BARGAINED', 'LOYAL_CUSTOMER', 'BULK_ORDER', 'DAMAGED_ITEM', 'PROMOTION', 'OTHER'] as const;
export const DISCOUNT_REASON_LABELS: Record<string, { en: string; km: string }> = {
  CUSTOMER_BARGAINED: { en: 'Customer bargained', km: 'អតិថិជនតថ្លៃ' },
  LOYAL_CUSTOMER: { en: 'Loyal customer', km: 'អតិថិជនស្មោះត្រង់' },
  BULK_ORDER: { en: 'Bulk order', km: 'ទិញច្រើន' },
  DAMAGED_ITEM: { en: 'Damaged item', km: 'ទំនិញខូចខាត' },
  PROMOTION: { en: 'Promotion', km: 'ប្រូម៉ូសិន' },
  OTHER: { en: 'Other', km: 'ផ្សេងៗ' },
};

export const DEFAULT_DISCOUNT_POLICY = { sellerMaxPct: 10, leadMaxPct: 20, requireReason: true, showDiscountByDefault: true };

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export async function getDiscountPolicy(companyId: string) {
  const p = await prisma.salesDiscountPolicy.findUnique({ where: { companyId } });
  return p
    ? { sellerMaxPct: p.sellerMaxPct, leadMaxPct: p.leadMaxPct, requireReason: p.requireReason, showDiscountByDefault: p.showDiscountByDefault, updatedByName: p.updatedByName, updatedAt: p.updatedAt }
    : { ...DEFAULT_DISCOUNT_POLICY, updatedByName: null, updatedAt: null };
}

/** Discount of `base` from a % or amount, validated (no negatives, ≤ 100%, never more than the base). */
export function discountOf(base: number, d: DiscountInput | null | undefined, label: string): number {
  if (!d || !d.value) return 0;
  if (d.value < 0) throw new HttpError(400, `${label}: discount cannot be negative.`);
  if (d.type === 'PERCENT') {
    if (d.value > 100) throw new HttpError(400, `${label}: discount cannot be more than 100%.`);
    return r2((base * d.value) / 100);
  }
  if (d.value > base + 0.001) throw new HttpError(400, `${label}: discount ($${r2(d.value)}) is more than its price ($${r2(base)}).`);
  return r2(d.value);
}

export interface LineInput {
  quantity: number;
  unitPrice: number;
  discount?: DiscountInput | null;
}

/** All order maths in one place: line discounts, then the whole-order discount, then VAT on what's left. */
export function computeOrderTotals(lines: LineInput[], orderDiscount: DiscountInput | null | undefined, taxRatePct: number, names: string[] = []) {
  const items = lines.map((l, i) => {
    const gross = r2(l.quantity * l.unitPrice);
    const discountAmount = discountOf(gross, l.discount, names[i] ?? `Line ${i + 1}`);
    return {
      discountType: l.discount && l.discount.value ? l.discount.type : null,
      discountValue: l.discount && l.discount.value ? l.discount.value : 0,
      discountAmount,
      lineTotal: r2(gross - discountAmount),
      gross,
    };
  });
  const gross = r2(items.reduce((s, i) => s + i.gross, 0));
  const subtotal = r2(items.reduce((s, i) => s + i.lineTotal, 0));
  const orderDiscountAmount = discountOf(subtotal, orderDiscount, 'Order');
  const taxable = Math.max(0, r2(subtotal - orderDiscountAmount));
  const taxAmount = r2((taxable * taxRatePct) / 100);
  const grandTotal = r2(taxable + taxAmount);
  const totalDiscount = r2(gross - taxable);
  const discountPct = gross > 0 ? r2((totalDiscount / gross) * 100) : 0;
  return { items, gross, subtotal, orderDiscountAmount, taxable, taxAmount, grandTotal, totalDiscount, discountPct };
}

/** Tax rate of an existing order (stored, or worked out from its totals for orders made before it was stored). */
export function orderTaxRate(o: { taxRatePct: number | null; subtotal: number; discountAmount: number; taxAmount: number }) {
  if (o.taxRatePct !== null && o.taxRatePct !== undefined) return o.taxRatePct;
  const taxable = o.subtotal - o.discountAmount;
  return taxable > 0 ? Math.round((o.taxAmount / taxable) * 10000) / 100 : 0;
}

/**
 * The most discount (percent of the order before discounts) this person may give without approval.
 * Owners/Admins, platform admins, Sales "Full control" (APPROVE) and Sales-team Managers have no limit.
 */
export async function discountLimitPct(params: { companyId: string; userId: string; companyRole: string | null; isPlatformAdmin: boolean }) {
  const policy = await getDiscountPolicy(params.companyId);
  if (params.isPlatformAdmin || params.companyRole === 'OWNER' || params.companyRole === 'ADMIN') return { limitPct: 100, basis: 'ADMIN' as const, policy };
  const [member, teamRoles] = await Promise.all([
    prisma.companyMember.findUnique({ where: { companyId_userId: { companyId: params.companyId, userId: params.userId } }, select: { modulePermissions: true } }),
    prisma.salesTeamMember.findMany({
      where: { userId: params.userId, isActive: true, team: { companyId: params.companyId, isActive: true } },
      select: { role: true },
    }),
  ]);
  const salesLevel = ((member?.modulePermissions as { modules?: Record<string, string> } | null)?.modules ?? {}).sales_commerce;
  if (salesLevel === 'APPROVE') return { limitPct: 100, basis: 'FULL_CONTROL' as const, policy };
  const roles = new Set(teamRoles.map((t) => t.role));
  if (roles.has('MANAGER')) return { limitPct: 100, basis: 'MANAGER' as const, policy };
  if (roles.has('LEAD')) return { limitPct: policy.leadMaxPct, basis: 'LEAD' as const, policy };
  return { limitPct: policy.sellerMaxPct, basis: 'SELLER' as const, policy };
}

export interface OrderDiscountRequest {
  lines: { itemId: string; discount: DiscountInput | null }[];
  order: DiscountInput | null;
  reason: string | null;
  note: string | null;
  showDiscount: boolean;
}

type OrderWithItems = Prisma.SalesOrderGetPayload<{ include: { items: true } }>;

/** Works out the new totals for a discount on an existing order (does not save anything). */
export function previewOrderDiscount(order: OrderWithItems, req: OrderDiscountRequest) {
  const byId = new Map(req.lines.map((l) => [l.itemId, l.discount]));
  const unknown = req.lines.find((l) => !order.items.some((i) => i.id === l.itemId));
  if (unknown) throw new HttpError(400, 'One of the discounted lines is not on this order.');
  const lines = order.items.map((i) => ({
    quantity: i.quantity,
    unitPrice: i.unitPrice,
    discount: byId.has(i.id) ? byId.get(i.id) : i.discountType ? { type: i.discountType as DiscountType, value: i.discountValue } : null,
  }));
  return computeOrderTotals(lines, req.order, orderTaxRate(order), order.items.map((i) => i.productName));
}

/** Saves a discount on an existing order, then updates its invoice and (if already posted) the accounts. */
export async function applyOrderDiscount(
  companyId: string,
  orderId: string,
  req: OrderDiscountRequest,
  actor: { id: string; name: string },
  approvedByName?: string | null,
) {
  const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId }, include: { items: true } });
  if (!order) throw new HttpError(404, 'Sales order not found');
  assertDiscountable(order);
  const t = previewOrderDiscount(order, req);
  if (t.grandTotal + 0.001 < order.paidAmount) {
    throw new HttpError(409, `The customer already paid $${r2(order.paidAmount)}; the new total ($${t.grandTotal}) can't be lower than that.`);
  }

  const before = { subtotal: order.subtotal, discountAmount: order.discountAmount, taxAmount: order.taxAmount, grandTotal: order.grandTotal };
  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < order.items.length; i += 1) {
      const it = t.items[i];
      await tx.salesOrderItem.update({
        where: { id: order.items[i].id },
        data: { discountType: it.discountType, discountValue: it.discountValue, discountAmount: it.discountAmount, lineTotal: it.lineTotal },
      });
    }
    const paidUp = order.paidAmount > 0 && order.paidAmount + 0.001 >= t.grandTotal;
    await tx.salesOrder.update({
      where: { id: order.id },
      data: {
        subtotal: t.subtotal,
        discountType: req.order && req.order.value ? req.order.type : null,
        discountValue: req.order && req.order.value ? req.order.value : 0,
        discountAmount: t.orderDiscountAmount,
        discountReason: t.totalDiscount > 0 ? req.reason : null,
        discountNote: t.totalDiscount > 0 ? req.note : null,
        showDiscount: req.showDiscount,
        discountApprovedByName: approvedByName ?? null,
        // Applying a discount settles any request that was waiting for approval
        discountRequest: Prisma.DbNull,
        discountRequestStatus: approvedByName ? 'APPROVED' : null,
        taxRatePct: orderTaxRate(order),
        taxAmount: t.taxAmount,
        grandTotal: t.grandTotal,
        ...(paidUp ? { paymentStatus: 'PAID' } : {}),
      },
    });
  });

  await refreshInvoiceForOrder(companyId, order.id);
  await postDiscountAdjustment(companyId, order.id, before, { subtotal: t.subtotal, discountAmount: t.orderDiscountAmount, taxAmount: t.taxAmount, grandTotal: t.grandTotal }, actor);
  return t;
}

export function assertDiscountable(order: { status: string; paymentStatus: string }) {
  if (order.status === 'CANCELLED' || order.status === 'REFUNDED') throw new HttpError(409, 'This order is cancelled; it cannot be discounted.');
  if (order.paymentStatus === 'PAID' || order.paymentStatus === 'REFUNDED') throw new HttpError(409, 'This order is already fully paid; give a refund instead of a discount.');
}

/**
 * Lines and labels for invoices, receipts and the pay page.
 * showDiscount: lines at full price with "Discount" notes and a discount row in the totals.
 * Hidden: each line shows its final net price (the whole-order discount is spread across lines), no discount row.
 */
export function salesDocLines(order: {
  showDiscount: boolean;
  subtotal: number;
  discountAmount: number;
  discountType?: string | null;
  discountValue?: number;
  discountReason?: string | null;
  items: { productName: string; variantLabel?: string | null; quantity: number; unitPrice: number; discountType?: string | null; discountValue?: number; discountAmount: number; lineTotal: number }[];
}) {
  const name = (it: { productName: string; variantLabel?: string | null }) => (it.variantLabel ? `${it.productName} (${it.variantLabel})` : it.productName);
  const lineDiscounts = r2(order.items.reduce((s, i) => s + (i.discountAmount || 0), 0));
  const totalDiscount = r2(lineDiscounts + order.discountAmount);
  const reason = order.discountReason ? DISCOUNT_REASON_LABELS[order.discountReason] : null;

  if (order.showDiscount || totalDiscount <= 0) {
    const items = order.items.map((it) => {
      const pct = it.discountType === 'PERCENT' ? ` ${it.discountValue}%` : '';
      return {
        name: it.discountAmount > 0 ? `${name(it)}\nDiscount / បញ្ចុះតម្លៃ${pct}: -$${r2(it.discountAmount).toFixed(2)}` : name(it),
        quantity: it.quantity,
        unit_price: it.unitPrice,
        total: r2(it.quantity * it.unitPrice),
      };
    });
    const pct = order.discountType === 'PERCENT' && order.discountValue ? ` ${order.discountValue}%` : '';
    return {
      items,
      grossSubtotal: r2(order.subtotal + lineDiscounts),
      totalDiscount,
      hideDiscount: false,
      discountLabel: `Discount${pct}${reason ? ` (${reason.en})` : ''}`,
    };
  }

  // Net prices only: spread the whole-order discount over the lines by value
  const netTotal = r2(order.subtotal - order.discountAmount);
  let allocated = 0;
  const items = order.items.map((it, idx) => {
    const share = idx === order.items.length - 1 ? r2(order.discountAmount - allocated) : order.subtotal > 0 ? r2((order.discountAmount * it.lineTotal) / order.subtotal) : 0;
    allocated = r2(allocated + share);
    const lineNet = r2(it.lineTotal - share);
    return { name: name(it), quantity: it.quantity, unit_price: it.quantity > 0 ? r2(lineNet / it.quantity) : lineNet, total: lineNet };
  });
  return { items, grossSubtotal: netTotal, totalDiscount, hideDiscount: true, discountLabel: 'Discount' };
}

/** Rewrites the order's invoice (amounts + lines) after a discount, unless it was voided or the order is paid. */
export async function refreshInvoiceForOrder(companyId: string, orderId: string) {
  const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId }, include: { items: true } });
  if (!order?.invoiceDocumentId) return;
  const doc = await prisma.generatedDocument.findFirst({ where: { id: order.invoiceDocumentId, companyId } });
  if (!doc || doc.status === 'VOIDED') return;
  const lines = salesDocLines(order);
  const snap = (doc.snapshotData && typeof doc.snapshotData === 'object' ? doc.snapshotData : {}) as Record<string, unknown>;
  const inv = (snap.invoice && typeof snap.invoice === 'object' ? snap.invoice : {}) as Record<string, unknown>;
  await prisma.generatedDocument.update({
    where: { id: doc.id },
    data: {
      subtotal: lines.grossSubtotal,
      discountAmount: lines.totalDiscount,
      taxAmount: order.taxAmount,
      totalAmount: order.grandTotal,
      paidAmount: order.paidAmount,
      paymentStatus: order.paymentStatus,
      snapshotData: {
        ...snap,
        items: lines.items,
        invoice: {
          ...inv,
          total: `${order.currency === 'KHR' ? 'KHR ' : '$'}${order.grandTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}`,
          discount_label: lines.discountLabel,
          hide_discount: lines.hideDiscount,
        },
      } as Prisma.InputJsonValue,
    },
  });
}

/**
 * The invoice was already posted to the books (Dr AR / Cr Sales / Cr VAT): book the change as a separate
 * adjusting entry (posted entries are never edited). A bigger discount debits Sales and VAT and credits AR.
 */
async function postDiscountAdjustment(
  companyId: string,
  orderId: string,
  before: { subtotal: number; discountAmount: number; taxAmount: number; grandTotal: number },
  after: { subtotal: number; discountAmount: number; taxAmount: number; grandTotal: number },
  actor: { id: string; name: string },
) {
  const posted = await prisma.journalEntry.findUnique({
    where: { companyId_idempotencyKey: { companyId, idempotencyKey: `acct:sales-order:${orderId}` } },
    select: { id: true },
  });
  if (!posted) return; // not in the books yet: the invoice posting will use the new totals
  const dNet = r2(before.subtotal - before.discountAmount - (after.subtotal - after.discountAmount));
  const dTax = r2(before.taxAmount - after.taxAmount);
  const dTotal = r2(dNet + dTax);
  if (Math.abs(dTotal) < 0.005 && Math.abs(dNet) < 0.005) return;

  const order = await prisma.salesOrder.findUniqueOrThrow({ where: { id: orderId }, select: { orderNumber: true, customerName: true, currency: true } });
  const { postJournalEntry } = await import('./accountingEngine');
  const setting = await prisma.accountingSetting.findUnique({ where: { companyId } });
  const seq = await prisma.journalEntry.count({ where: { companyId, sourceType: 'SALES_DISCOUNT', sourceId: orderId } });
  const more = dTotal > 0; // discount went up
  const amt = (n: number) => Math.abs(n);
  const lines: { accountCode: string; debit: number; credit: number; description: string; partnerType?: string; partnerName?: string; taxCode?: string }[] = [];
  // The income account the sale was booked to (the largest one when products use different accounts)
  const saleRev = await prisma.journalEntryLine.findMany({
    where: { companyId, journalEntry: { sourceId: orderId, sourceType: 'SALES_ORDER', status: 'POSTED' }, account: { accountType: 'REVENUE' } },
    select: { credit: true, account: { select: { code: true } } },
  });
  const revenueCode = saleRev.sort((a, b) => Number(b.credit) - Number(a.credit))[0]?.account.code ?? '4100';
  if (amt(dNet) >= 0.005) lines.push({ accountCode: revenueCode, debit: more ? amt(dNet) : 0, credit: more ? 0 : amt(dNet), description: `Sales discount — ${order.orderNumber}` });
  if (amt(dTax) >= 0.005) lines.push({ accountCode: '2200', debit: more ? amt(dTax) : 0, credit: more ? 0 : amt(dTax), description: `VAT on discount — ${order.orderNumber}`, taxCode: 'OUTPUT_VAT' });
  lines.push({ accountCode: '1200', debit: more ? 0 : amt(dTotal), credit: more ? amt(dTotal) : 0, description: `Discount for ${order.customerName}`, partnerType: 'CUSTOMER', partnerName: order.customerName });
  if (lines.length < 2) return;

  await postJournalEntry({
    companyId,
    journalCode: 'SJ',
    entryDate: new Date(),
    description: `Discount after invoice — ${order.orderNumber}`,
    reference: order.orderNumber,
    sourceType: 'SALES_DISCOUNT',
    sourceId: orderId,
    idempotencyKey: `acct:sales-discount:${orderId}:${seq + 1}`,
    currency: order.currency,
    exchangeRate: setting?.defaultExchangeRateKhr ?? 4100,
    actorId: actor.id,
    actorName: actor.name,
    lines,
  });
}
