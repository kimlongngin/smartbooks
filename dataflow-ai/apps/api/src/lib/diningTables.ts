import { randomBytes } from 'node:crypto';
import { assertFeatureAllowed } from './subscriptions';
import { assertPlanCount } from './planLimits';
import type { Prisma } from '@dataflow/database';
import { prisma, HttpError } from './core';
import { publicWebUrl } from './payLinks';
import { nextDocumentNumber } from './documentStudioEngine';
import { computeOrderTotals, type DiscountInput } from './salesDiscountEngine';
import { deductOrderStockIdempotent, issueInvoiceFromSalesOrder } from './commerceEngine';
import { PAYMENT_METHODS, recordOrderPayment } from './posCheckoutService';
import { emitNotification } from './notificationsEngine';

/**
 * Dine-in tables. Each table's QR opens the public menu with a random token, so a table cannot be guessed or faked
 * by editing the link. All rounds a table orders go onto one open bill (a PENDING sales order); staff close the bill
 * when the customer pays, which confirms the order (stock issued, invoice posted) and records the payment (receipt).
 */

export const TABLE_CHANNEL = 'QR_TABLE';
/** Customers may send at most this many rounds per table in ROUND_WINDOW_MS (stops a pasted link being abused). */
const MAX_ROUNDS_PER_WINDOW = 8;
const ROUND_WINDOW_MS = 10 * 60 * 1000;

export function newTableToken() {
  return randomBytes(12).toString('base64url');
}

export function tableMenuUrl(companySlug: string, token: string, visitorHost?: string) {
  return `${publicWebUrl(visitorHost)}/table/${encodeURIComponent(companySlug)}?t=${encodeURIComponent(token)}`;
}

const billInclude = { items: { orderBy: [{ round: 'asc' }, { addedAt: 'asc' }] } } satisfies Prisma.SalesOrderInclude;
type BillOrder = Prisma.SalesOrderGetPayload<{ include: typeof billInclude }>;

export async function openBillFor(companyId: string, tableId: string) {
  return prisma.salesOrder.findFirst({
    where: { companyId, tableId, status: 'PENDING' },
    orderBy: { createdAt: 'asc' },
    include: billInclude,
  });
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The bill as staff or the customer sees it. The customer view leaves out names, phone numbers and internal ids
 * other than line ids (which mean nothing outside the bill).
 */
export function billView(order: BillOrder | null, opts: { forCustomer?: boolean } = {}) {
  if (!order) return null;
  const rounds = new Map<number, { round: number; at: Date; items: ReturnType<typeof lineView>[] }>();
  function lineView(i: BillOrder['items'][number]) {
    return {
      id: i.id,
      productId: i.productId,
      name: i.productName,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      lineTotal: i.lineTotal,
      served: Boolean(i.servedAt),
      servedAt: i.servedAt,
    };
  }
  for (const i of order.items) {
    const r = rounds.get(i.round) ?? { round: i.round, at: i.addedAt, items: [] };
    if (i.addedAt < r.at) r.at = i.addedAt;
    r.items.push(lineView(i));
    rounds.set(i.round, r);
  }
  const roundList = [...rounds.values()].sort((a, b) => a.round - b.round);
  const lastOrderAt = order.items.reduce<Date | null>((m, i) => (!m || i.addedAt > m ? i.addedAt : m), null);
  return {
    ...(opts.forCustomer ? {} : { orderId: order.id, customerName: order.customerName, customerPhone: order.customerPhone, notes: order.notes }),
    orderNumber: order.orderNumber,
    currency: order.currency,
    subtotal: order.subtotal,
    discountAmount: order.discountAmount,
    taxAmount: order.taxAmount,
    total: order.grandTotal,
    paidAmount: order.paidAmount,
    itemCount: order.items.reduce((s, i) => s + i.quantity, 0),
    unservedCount: order.items.filter((i) => !i.servedAt).reduce((s, i) => s + i.quantity, 0),
    openedAt: order.createdAt,
    lastOrderAt,
    rounds: roundList,
  };
}

/** Work the bill's totals out again from its lines, keeping any whole-order discount and tax rate already on it. */
async function retotal(tx: Prisma.TransactionClient, orderId: string) {
  const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: orderId }, include: { items: true } });
  const disc: DiscountInput | null =
    order.discountType && order.discountValue ? { type: order.discountType as DiscountInput['type'], value: order.discountValue } : null;
  const t = computeOrderTotals(
    order.items.map((i) => ({ quantity: i.quantity, unitPrice: i.unitPrice, discount: i.discountType && i.discountValue ? { type: i.discountType as DiscountInput['type'], value: i.discountValue } : null })),
    disc,
    order.taxRatePct ?? 0,
    order.items.map((i) => i.productName),
  );
  await tx.salesOrder.update({
    where: { id: order.id },
    data: { subtotal: t.subtotal, discountAmount: t.orderDiscountAmount, taxAmount: t.taxAmount, grandTotal: t.grandTotal },
  });
}

export interface RoundItem {
  productId: string;
  quantity: number;
}

/**
 * Add a round of items to the table's open bill (opening one when there is none). Prices always come from the
 * catalog; only published, in-stock products are accepted. Stock is checked against what other open table bills
 * already want, and issued when the bill is closed.
 */
export async function addRound(params: {
  companyId: string;
  table: { id: string; label: string; zone: string | null };
  items: RoundItem[];
  source: 'CUSTOMER' | 'STAFF';
  customerName?: string | null;
  customerPhone?: string | null;
  note?: string | null;
  actor?: { id: string; name: string } | null;
}) {
  const { companyId, table } = params;
  await assertFeatureAllowed(companyId, 'tableOrdering').catch((err) => {
    if (params.source === 'CUSTOMER') throw new HttpError(409, 'Ordering from the table is not available right now. Please ask the staff.');
    throw err;
  });
  const qty = new Map<string, number>();
  for (const it of params.items) qty.set(it.productId, (qty.get(it.productId) ?? 0) + it.quantity);
  const ids = [...qty.keys()];

  const products = await prisma.product.findMany({ where: { companyId, id: { in: ids }, status: 'PUBLISHED' } });
  const byId = new Map(products.map((p) => [p.id, p]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length === ids.length) throw new HttpError(400, 'None of these items are on the menu any more. Please refresh the menu.');
  if (missing.length) throw new HttpError(409, 'Some items are no longer on the menu. Please refresh the menu and try again.', { unavailable: missing });

  const tableTag = table.zone ? `Table ${table.label} (${table.zone})` : `Table ${table.label}`;

  const result = await prisma.$transaction(async (tx) => {
    // One round at a time per table, so two phones at the same table never open two bills.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dining-table:${table.id}`}))`;

    if (params.source === 'CUSTOMER') {
      const since = new Date(Date.now() - ROUND_WINDOW_MS);
      const recent = await tx.salesOrderItem.findMany({
        where: { order: { companyId, tableId: table.id }, addedAt: { gte: since } },
        select: { orderId: true, round: true },
        distinct: ['orderId', 'round'],
      });
      if (recent.length >= MAX_ROUNDS_PER_WINDOW) {
        throw new HttpError(429, 'This table has sent many orders in a short time. Please ask our staff to help.');
      }
    }

    // Stock still free = on hand − held − already wanted by open table bills (those are issued at payment).
    const tracked = products.filter((p) => p.trackInventory);
    if (tracked.length) {
      const wanted = await tx.salesOrderItem.groupBy({
        by: ['productId'],
        where: { productId: { in: tracked.map((p) => p.id) }, order: { companyId, status: 'PENDING', tableId: { not: null }, stockDeducted: false } },
        _sum: { quantity: true },
      });
      const wantedBy = new Map(wanted.map((w) => [w.productId, w._sum.quantity ?? 0]));
      const short = tracked
        .map((p) => ({ productId: p.id, name: p.name, available: Math.max(0, p.stockQty - p.reservedQty - (wantedBy.get(p.id) ?? 0)), requested: qty.get(p.id) ?? 0 }))
        .filter((s) => s.requested > s.available);
      if (short.length) {
        throw new HttpError(409, `Sorry, not enough left: ${short.map((s) => (s.available > 0 ? `${s.name} (only ${s.available} left)` : `${s.name} (sold out)`)).join(', ')}`, {
          insufficientStock: short,
        });
      }
    }

    let order = await tx.salesOrder.findFirst({ where: { companyId, tableId: table.id, status: 'PENDING' }, orderBy: { createdAt: 'asc' } });
    let opened = false;
    if (!order) {
      const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { baseCurrency: true } });
      await assertPlanCount(companyId, 'sales_month');
      const orderNumber = await nextDocumentNumber(companyId, 'ORDER', 'ORD');
      order = await tx.salesOrder.create({
        data: {
          companyId,
          orderNumber,
          tableId: table.id,
          customerName: params.customerName?.trim() ? `${params.customerName.trim()} · ${tableTag}` : tableTag,
          customerPhone: params.customerPhone?.trim() || null,
          channel: TABLE_CHANNEL,
          status: 'PENDING',
          currency: products[0]?.currency || company.baseCurrency || 'USD',
          taxRatePct: 0,
          notes: tableTag,
          ...(params.source === 'STAFF' && params.actor ? { sellerId: params.actor.id, sellerName: params.actor.name } : {}),
        },
      });
      opened = true;
    }

    const last = await tx.salesOrderItem.aggregate({ where: { orderId: order.id }, _max: { round: true } });
    const round = (last._max.round ?? 0) + 1;
    const now = new Date();
    for (const [productId, quantity] of qty) {
      const p = byId.get(productId)!;
      const unitPrice = Math.max(0, r2(p.sellingPrice - p.discountAmount));
      await tx.salesOrderItem.create({
        data: {
          orderId: order.id,
          productId: p.id,
          sku: p.sku,
          productName: p.name,
          quantity,
          unitPrice,
          unitCost: p.purchaseCost ?? null,
          lineTotal: r2(unitPrice * quantity),
          round,
          addedAt: now,
        },
      });
    }
    const note = params.note?.trim();
    if (note) {
      await tx.salesOrder.update({ where: { id: order.id }, data: { notes: [order.notes, `Round ${round}: ${note}`].filter(Boolean).join('\n').slice(0, 2000) } });
    }
    if (!opened && params.customerPhone?.trim() && !order.customerPhone) {
      await tx.salesOrder.update({ where: { id: order.id }, data: { customerPhone: params.customerPhone.trim() } });
    }
    await retotal(tx, order.id);
    return { orderId: order.id, round, opened };
  });

  const bill = await prisma.salesOrder.findUniqueOrThrow({ where: { id: result.orderId }, include: billInclude });
  const roundItems = bill.items.filter((i) => i.round === result.round);
  const count = roundItems.reduce((s, i) => s + i.quantity, 0);
  void emitNotification({
    companyId,
    category: 'SALE',
    title: `${tableTag} · ${result.round === 1 ? 'new order' : `round ${result.round}`}`,
    titleKm: `${tableTag.replace('Table', 'តុ')} · ${result.round === 1 ? 'ការកម្ម៉ង់ថ្មី' : `លើកទី ${result.round}`}`,
    body: `${count} item(s): ${roundItems.map((i) => `${i.quantity}× ${i.productName}`).join(', ')}`.slice(0, 300),
    bodyKm: `${count} មុខ: ${roundItems.map((i) => `${i.quantity}× ${i.productName}`).join(', ')}`.slice(0, 300),
    link: '/app/commerce?tab=table_qr',
    entityType: 'sales_order',
    entityId: bill.id,
  }).catch(() => {});

  return { bill, round: result.round, opened: result.opened };
}

/** Mark lines as served (all unserved lines when no ids are given). */
export async function markServed(companyId: string, tableId: string, itemIds?: string[]) {
  const bill = await openBillFor(companyId, tableId);
  if (!bill) throw new HttpError(404, 'This table has no open bill');
  const ids = itemIds?.length ? itemIds.filter((id) => bill.items.some((i) => i.id === id)) : bill.items.filter((i) => !i.servedAt).map((i) => i.id);
  if (ids.length) await prisma.salesOrderItem.updateMany({ where: { id: { in: ids }, orderId: bill.id, servedAt: null }, data: { servedAt: new Date() } });
  return openBillFor(companyId, tableId);
}

/** Take a line off the open bill (ordered by mistake). Served lines can only be removed by cancelling the bill. */
export async function removeLine(companyId: string, tableId: string, itemId: string) {
  const bill = await openBillFor(companyId, tableId);
  if (!bill) throw new HttpError(404, 'This table has no open bill');
  const line = bill.items.find((i) => i.id === itemId);
  if (!line) throw new HttpError(404, 'That item is not on this bill');
  if (line.servedAt) throw new HttpError(409, 'This item was already served. Cancel the whole bill instead if it must not be charged.');
  if (bill.items.length === 1) throw new HttpError(409, 'This is the only item on the bill. Cancel the bill instead.');
  await prisma.$transaction(async (tx) => {
    await tx.salesOrderItem.delete({ where: { id: line.id } });
    await retotal(tx, bill.id);
  });
  return openBillFor(companyId, tableId);
}

/**
 * Close the table's bill: issue the stock, post the invoice and record the payment (which issues the receipt).
 * Safe to retry with the same idempotency key: the second call returns the first result.
 */
export async function closeBill(params: {
  companyId: string;
  tableId: string;
  method: (typeof PAYMENT_METHODS)[number];
  tendered?: number | null;
  reference?: string | null;
  idempotencyKey: string;
  actor: { id: string; name: string };
}) {
  const { companyId, actor } = params;
  const paymentKey = `table-close:${params.idempotencyKey}`;
  const earlier = await prisma.commercePayment.findFirst({ where: { companyId, idempotencyKey: paymentKey } });
  if (earlier) {
    const order = await prisma.salesOrder.findUniqueOrThrow({ where: { id: earlier.orderId }, include: { items: true, payments: true } });
    return { order, receiptDocumentId: earlier.receiptDocumentId, invoiceDocumentId: order.invoiceDocumentId, change: 0, duplicate: true };
  }

  const bill = await openBillFor(companyId, params.tableId);
  if (!bill) throw new HttpError(404, 'This table has no open bill');
  if (!bill.items.length) throw new HttpError(409, 'The bill has no items');

  const due = r2(bill.grandTotal - bill.paidAmount);
  if (params.method === 'CASH' && params.tendered != null && params.tendered + 0.001 < due) {
    throw new HttpError(422, `Cash received (${params.tendered.toFixed(2)}) is less than the bill (${due.toFixed(2)}).`);
  }

  // Check stock before anything is issued, so a short item never leaves a half-closed bill.
  const productIds = [...new Set(bill.items.map((i) => i.productId).filter((x): x is string => Boolean(x)))];
  const products = await prisma.product.findMany({ where: { companyId, id: { in: productIds } } });
  const need = new Map<string, number>();
  for (const i of bill.items) if (i.productId) need.set(i.productId, (need.get(i.productId) ?? 0) + i.quantity - i.fulfilledQty);
  const short = products
    .filter((p) => p.trackInventory && (need.get(p.id) ?? 0) > p.stockQty - p.reservedQty)
    .map((p) => ({ productId: p.id, name: p.name, available: Math.max(0, p.stockQty - p.reservedQty), requested: need.get(p.id) ?? 0 }));
  if (short.length) {
    throw new HttpError(409, `Not enough stock to close the bill: ${short.map((s) => `${s.name} (${s.available} in stock, ${s.requested} on the bill)`).join('; ')}. Fix the stock or remove the item.`, {
      insufficientStock: short,
    });
  }

  await prisma.salesOrder.update({
    where: { id: bill.id },
    data: { status: 'CONFIRMED', sellerId: bill.sellerId ?? actor.id, sellerName: bill.sellerName ?? actor.name },
  });
  await prisma.salesOrderStatusHistory.create({
    data: { companyId, orderId: bill.id, fromStatus: 'PENDING', toStatus: 'CONFIRMED', notes: 'Table bill closed', updatedById: actor.id, updatedByName: actor.name },
  });
  await deductOrderStockIdempotent(companyId, bill.id, actor.id, actor.name);
  const invoice = await issueInvoiceFromSalesOrder(companyId, bill.id, actor.id, actor.name);
  await prisma.salesOrderItem.updateMany({ where: { orderId: bill.id, servedAt: null }, data: { servedAt: new Date() } });

  let receiptDocumentId: string | null = null;
  if (due > 0) {
    const paid = await recordOrderPayment({
      companyId,
      orderId: bill.id,
      amount: due,
      tendered: params.tendered ?? undefined,
      method: params.method,
      reference: params.reference ?? null,
      notes: 'Table bill',
      idempotencyKey: paymentKey,
      actor,
    });
    receiptDocumentId = paid.receiptDocumentId;
  }
  const order = await prisma.salesOrder.findUniqueOrThrow({ where: { id: bill.id }, include: { items: true, payments: true } });
  const change = params.tendered != null ? Math.max(0, r2(params.tendered - due)) : 0;
  return { order, receiptDocumentId, invoiceDocumentId: invoice.id, change, duplicate: false };
}

/** The tables board: every table with a short summary of its open bill. */
export async function tablesBoard(companyId: string, visitorHost?: string) {
  const [company, tables] = await Promise.all([
    prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { id: true, slug: true } }),
    prisma.diningTable.findMany({ where: { companyId }, orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { label: 'asc' }] }),
  ]);
  const bills = await prisma.salesOrder.findMany({
    where: { companyId, status: 'PENDING', tableId: { in: tables.map((t) => t.id) } },
    include: billInclude,
  });
  const billBy = new Map(bills.map((b) => [b.tableId!, b]));
  const slug = company.slug || company.id;
  return tables.map((t) => {
    const b = billView(billBy.get(t.id) ?? null);
    return {
      id: t.id,
      label: t.label,
      zone: t.zone,
      seats: t.seats,
      isActive: t.isActive,
      sortOrder: t.sortOrder,
      menuUrl: tableMenuUrl(slug, t.token, visitorHost),
      bill: b
        ? { orderId: b.orderId, orderNumber: b.orderNumber, total: b.total, currency: b.currency, itemCount: b.itemCount, unservedCount: b.unservedCount, openedAt: b.openedAt, lastOrderAt: b.lastOrderAt, rounds: b.rounds.length }
        : null,
    };
  });
}
