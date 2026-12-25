import { prisma, HttpError, logger } from './core';
import { applyInventoryMovement, deductOrderStockIdempotent, orderWarehouseName, restoreOrderStockIdempotent } from './commerceEngine';
import { assertEnoughStockForOrder } from './salesOrderService';

// ───────────────────────── Domain Constants ─────────────────────────

export const ORDER_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'SENT',
  'RECEIVED',
  'NOT_RECEIVED',
  'COMPLETED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const CONFIRMATION_SOURCES = ['PHONE', 'MESSENGER', 'TELEGRAM', 'COURIER', 'OTHER'] as const;

export const DELIVERY_METHODS = ['DRIVER', 'COURIER', 'TAXI', 'PICKUP'] as const;
export type DeliveryMethod = (typeof DELIVERY_METHODS)[number];
/** Who takes the order and how to follow it, given when it is marked Sent. */
export interface DeliveryInput {
  method?: DeliveryMethod | null;
  courierName?: string | null;
  trackingNumber?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  /** YYYY-MM-DD the customer should get it (Phnom Penh day). */
  expectedDate?: string | null;
}
/** End of a Phnom Penh day, so "expected 18 Dec" is late only from 19 Dec. */
export function endOfLocalDay(ymd: string): Date {
  return new Date(new Date(`${ymd}T23:59:59.999+07:00`).getTime());
}
export function deliveryData(d: DeliveryInput | null | undefined) {
  if (!d) return {};
  const clean = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || null);
  return {
    ...(d.method !== undefined ? { deliveryMethod: d.method ?? null } : {}),
    ...(d.courierName !== undefined ? { courierName: clean(d.courierName) } : {}),
    ...(d.trackingNumber !== undefined ? { trackingNumber: clean(d.trackingNumber) } : {}),
    ...(d.driverName !== undefined ? { driverName: clean(d.driverName) } : {}),
    ...(d.driverPhone !== undefined ? { driverPhone: clean(d.driverPhone) } : {}),
    ...(d.expectedDate !== undefined ? { expectedAt: d.expectedDate ? endOfLocalDay(d.expectedDate) : null } : {}),
  };
}
export type ConfirmationSource = (typeof CONFIRMATION_SOURCES)[number];

export const CONFIRMATION_ORIGINS = ['SELLER_RECORDED', 'CUSTOMER_EVIDENCE', 'COURIER_EVIDENCE'] as const;
export type ConfirmationOrigin = (typeof CONFIRMATION_ORIGINS)[number];

export const CUSTOMER_FEEDBACKS = [
  'SATISFIED',
  'UNSATISFIED',
  'COMPLAINT',
  'EXCHANGE_REQUESTED',
  'RETURN_REQUESTED',
  'NO_FEEDBACK',
] as const;
export type CustomerFeedback = (typeof CUSTOMER_FEEDBACKS)[number];

export const RETURN_CONDITIONS = ['UNOPENED', 'GOOD', 'DAMAGED', 'DEFECTIVE', 'MISSING_PARTS'] as const;
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number];

export const RETURN_RESOLUTIONS = ['RESTOCK_ONLY', 'REFUND', 'EXCHANGE', 'STORE_CREDIT', 'DISCARD'] as const;
export type ReturnResolution = (typeof RETURN_RESOLUTIONS)[number];

export const RETURN_STATUSES = ['REQUESTED', 'APPROVED', 'RECEIVED_INSPECTED', 'RESOLVED', 'REJECTED'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

const RESTOCKABLE_CONDITIONS = new Set<string>(['UNOPENED', 'GOOD']);
const UNRESOLVED_FEEDBACKS = new Set<string>(['COMPLAINT', 'UNSATISFIED', 'RETURN_REQUESTED', 'EXCHANGE_REQUESTED']);
const OPEN_RETURN_STATUSES = ['REQUESTED', 'APPROVED', 'RECEIVED_INSPECTED'];

/** Strict allowed seller-managed order status transitions. */
export const ALLOWED_TRANSITIONS: Record<string, OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['SENT', 'CANCELLED'],
  SENT: ['RECEIVED', 'NOT_RECEIVED', 'CANCELLED'],
  NOT_RECEIVED: ['SENT', 'RECEIVED', 'CANCELLED'],
  RECEIVED: ['COMPLETED'],
  COMPLETED: [],
  FULFILLED: [],
  CANCELLED: [],
  REFUNDED: [],
};

export function allowedNextStatuses(currentStatus: string): OrderStatus[] {
  return ALLOWED_TRANSITIONS[currentStatus] ?? [];
}

// ───────────────────────── 1 & 2. Order Status + Manual Receipt Confirmation ─────────────────────────

export async function updateOrderStatus(params: {
  companyId: string;
  orderId: string;
  toStatus: OrderStatus;
  confirmationSource?: ConfirmationSource | null;
  confirmationOrigin?: ConfirmationOrigin | null;
  notes?: string | null;
  idempotencyKey?: string | null;
  /** Courier / driver / tracking number / expected day — used when marking Sent. */
  delivery?: DeliveryInput | null;
  actor: { id: string; name: string };
}) {
  const { companyId, orderId, toStatus, actor } = params;

  if (params.idempotencyKey) {
    const dup = await prisma.salesOrderStatusHistory.findUnique({
      where: { companyId_idempotencyKey: { companyId, idempotencyKey: params.idempotencyKey } },
    });
    if (dup) {
      const existing = await prisma.salesOrder.findFirst({
        where: { id: orderId, companyId },
        include: { items: true, payments: true, statusHistory: { orderBy: { createdAt: 'desc' } }, returns: { include: { items: true }, orderBy: { createdAt: 'desc' } } },
      });
      if (existing) return { order: existing, duplicate: true };
    }
  }

  const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId } });
  if (!order) throw new HttpError(404, 'Sales order not found');

  if (order.status === toStatus) {
    throw new HttpError(422, `Order is already in status ${toStatus}`);
  }

  const allowed = allowedNextStatuses(order.status);
  if (!allowed.includes(toStatus)) {
    throw new HttpError(
      422,
      `Invalid status transition from ${order.status} to ${toStatus}. Allowed: ${allowed.length ? allowed.join(', ') : 'none'}`,
    );
  }

  if (toStatus === 'RECEIVED' && !params.confirmationSource) {
    throw new HttpError(422, 'Confirmation source (Phone, Messenger, Telegram, Courier, or Other) is required when marking an order Received.');
  }

  // Stock side-effects happen idempotently on Confirm (deduct) or Cancel (restore if previously deducted).
  // A sale confirmed with "Cut stock now" off takes its stock out when it is shipped / received / completed.
  if (['CONFIRMED', 'SENT', 'RECEIVED', 'COMPLETED'].includes(toStatus) && !order.stockDeducted) {
    if (toStatus !== 'CONFIRMED') {
      const items = await prisma.salesOrderItem.findMany({ where: { orderId: order.id }, select: { productId: true, quantity: true } });
      await assertEnoughStockForOrder(companyId, items, order);
    }
    await deductOrderStockIdempotent(companyId, order.id, actor.id, actor.name);
  } else if (toStatus === 'CANCELLED') {
    // Gives back issued stock, or the hold of an unpaid web chat order.
    await restoreOrderStockIdempotent(companyId, order.id, actor.id, actor.name);
  }

  const now = new Date();
  const origin: ConfirmationOrigin | null =
    toStatus === 'RECEIVED' ? (params.confirmationOrigin ?? 'SELLER_RECORDED') : null;
  const cleanNotes = params.notes?.trim() || null;

  const fulfillmentStatus =
    toStatus === 'SENT'
      ? 'SHIPPED'
      : toStatus === 'RECEIVED' || toStatus === 'COMPLETED'
        ? 'DELIVERED'
        : toStatus === 'CANCELLED'
          ? 'UNFULFILLED'
          : order.fulfillmentStatus;

  const updated = await prisma.$transaction(async (tx) => {
    const ord = await tx.salesOrder.update({
      where: { id: order.id },
      data: {
        status: toStatus,
        fulfillmentStatus,
        ...(toStatus === 'CANCELLED' && cleanNotes ? { cancelReason: cleanNotes } : {}),
        // Delivery tracking: each Sent is one delivery try; Not received keeps the reason; Received closes it.
        ...(toStatus === 'SENT' ? { ...deliveryData(params.delivery), sentAt: now, deliveryAttempts: { increment: 1 }, deliveryIssue: null, deliveredAt: null } : {}),
        ...(toStatus === 'NOT_RECEIVED' ? { deliveryIssue: cleanNotes ?? 'Customer did not receive it' } : {}),
        ...(toStatus === 'RECEIVED' ? { deliveredAt: now, deliveryIssue: null } : {}),
        ...(toStatus === 'RECEIVED'
          ? {
              receivedConfirmedAt: now,
              receivedConfirmedById: actor.id,
              receivedConfirmedByName: actor.name,
              receivedConfirmationSource: params.confirmationSource!,
              receivedConfirmationOrigin: origin,
              receivedConfirmationNotes: cleanNotes,
            }
          : {}),
      },
      include: {
        items: true,
        payments: true,
        statusHistory: { orderBy: { createdAt: 'desc' } },
        returns: { include: { items: true }, orderBy: { createdAt: 'desc' } },
      },
    });

    await tx.salesOrderStatusHistory.create({
      data: {
        companyId,
        orderId: order.id,
        fromStatus: order.status,
        toStatus,
        source: toStatus === 'RECEIVED' ? (params.confirmationSource ?? null) : null,
        origin,
        notes: cleanNotes,
        idempotencyKey: params.idempotencyKey ?? null,
        updatedById: actor.id,
        updatedByName: actor.name,
      },
    });

    return tx.salesOrder.findUniqueOrThrow({
      where: { id: ord.id },
      include: {
        items: true,
        payments: true,
        statusHistory: { orderBy: { createdAt: 'desc' } },
        returns: { include: { items: true }, orderBy: { createdAt: 'desc' } },
      },
    });
  });

  return { order: updated, duplicate: false };
}

// ───────────────────────── 3. Customer Feedback ─────────────────────────

export async function recordOrderFeedback(params: {
  companyId: string;
  orderId: string;
  feedback: CustomerFeedback;
  notes?: string | null;
  actor: { id: string; name: string };
}) {
  const order = await prisma.salesOrder.findFirst({ where: { id: params.orderId, companyId: params.companyId } });
  if (!order) throw new HttpError(404, 'Sales order not found');

  return prisma.salesOrder.update({
    where: { id: order.id },
    data: {
      customerFeedback: params.feedback,
      customerFeedbackNotes: params.notes?.trim() || null,
      customerFeedbackAt: new Date(),
      customerFeedbackByName: params.actor.name,
    },
    include: {
      items: true,
      payments: true,
      statusHistory: { orderBy: { createdAt: 'desc' } },
      returns: { include: { items: true }, orderBy: { createdAt: 'desc' } },
    },
  });
}

// ───────────────────────── 4. Partial & Full Return Management ─────────────────────────

export async function createOrderReturn(params: {
  companyId: string;
  orderId: string;
  reason: string;
  condition: ReturnCondition;
  resolution: ReturnResolution;
  notes?: string | null;
  idempotencyKey?: string | null;
  items: { orderItemId: string; quantity: number; condition?: ReturnCondition; restockable?: boolean }[];
  actor: { id: string; name: string };
}) {
  const { companyId, orderId, actor } = params;

  if (params.idempotencyKey) {
    const dup = await prisma.salesOrderReturn.findUnique({
      where: { companyId_idempotencyKey: { companyId, idempotencyKey: params.idempotencyKey } },
      include: { items: true },
    });
    if (dup) return { orderReturn: dup, duplicate: true };
  }

  const order = await prisma.salesOrder.findFirst({
    where: { id: orderId, companyId },
    include: {
      items: true,
      returns: { where: { status: { not: 'REJECTED' } }, include: { items: true } },
    },
  });
  if (!order) throw new HttpError(404, 'Sales order not found');
  if (order.status === 'CANCELLED') {
    throw new HttpError(409, 'Cannot create a return for a cancelled order');
  }

  // Sum already returned quantities per orderItemId across non-rejected returns
  const alreadyReturned = new Map<string, number>();
  for (const r of order.returns) {
    for (const ri of r.items) {
      alreadyReturned.set(ri.orderItemId, (alreadyReturned.get(ri.orderItemId) ?? 0) + ri.quantity);
    }
  }

  const itemMap = new Map(order.items.map((it) => [it.id, it]));
  const returnLines: {
    orderItemId: string;
    productId: string | null;
    sku: string | null;
    productName: string;
    quantity: number;
    unitPrice: number;
    unitCost: number | null;
    condition: ReturnCondition;
    restockable: boolean;
  }[] = [];

  for (const reqLine of params.items) {
    const orig = itemMap.get(reqLine.orderItemId);
    if (!orig) throw new HttpError(404, `Order item ${reqLine.orderItemId} not found on this order`);
    const prevQty = alreadyReturned.get(orig.id) ?? 0;
    const maxAllowed = orig.quantity - prevQty;
    if (reqLine.quantity <= 0 || reqLine.quantity > maxAllowed) {
      throw new HttpError(422, `Invalid return quantity for ${orig.productName} (max returnable: ${maxAllowed})`);
    }
    const lineCond = reqLine.condition ?? params.condition;
    const restockable = reqLine.restockable ?? RESTOCKABLE_CONDITIONS.has(lineCond);
    returnLines.push({
      orderItemId: orig.id,
      productId: orig.productId,
      sku: orig.sku,
      productName: orig.productName,
      quantity: reqLine.quantity,
      unitPrice: orig.unitPrice,
      unitCost: orig.unitCost,
      condition: lineCond,
      restockable: restockable && RESTOCKABLE_CONDITIONS.has(lineCond),
    });
    alreadyReturned.set(orig.id, prevQty + reqLine.quantity);
  }

  const totalOrderedQty = order.items.reduce((s, it) => s + it.quantity, 0);
  const totalReturnedAfter = [...alreadyReturned.values()].reduce((s, q) => s + q, 0);
  const returnType: 'FULL' | 'PARTIAL' = totalReturnedAfter >= totalOrderedQty ? 'FULL' : 'PARTIAL';
  const returnNumber = `RET-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

  // Notice: Creating a return does NOT restore stock and does NOT refund money!
  const orderReturn = await prisma.salesOrderReturn.create({
    data: {
      companyId,
      orderId: order.id,
      returnNumber,
      returnType,
      status: 'REQUESTED',
      reason: params.reason.trim(),
      condition: params.condition,
      resolution: params.resolution,
      staffId: actor.id,
      staffName: actor.name,
      notes: params.notes?.trim() || null,
      idempotencyKey: params.idempotencyKey ?? null,
      items: { create: returnLines },
    },
    include: { items: true },
  });

  return { orderReturn, duplicate: false };
}

/**
 * Marks returned items as physically received and inspected.
 * Restores stock ONLY for items confirmed in UNOPENED or GOOD condition (restockable = true).
 * Damaged/defective items are never added back into sellable inventory.
 */
export async function inspectOrderReturn(params: {
  companyId: string;
  orderId: string;
  returnId: string;
  notes?: string | null;
  resolveIfNoRefund?: boolean;
  itemInspections?: { returnItemId: string; condition: ReturnCondition; restockable?: boolean }[];
  actor: { id: string; name: string };
}) {
  const { companyId, orderId, returnId, actor } = params;

  const ret = await prisma.salesOrderReturn.findFirst({
    where: { id: returnId, orderId, companyId },
    include: { items: true, order: { select: { id: true, orderNumber: true, warehouseId: true } } },
  });
  if (!ret) throw new HttpError(404, 'Order return not found');
  if (ret.status === 'REJECTED') throw new HttpError(409, 'Cannot inspect a rejected return');
  if (ret.stockRestored && (ret.status === 'RECEIVED_INSPECTED' || ret.status === 'RESOLVED')) {
    return { orderReturn: ret, restoredUnits: 0 };
  }

  const overrideMap = new Map((params.itemInspections ?? []).map((x) => [x.returnItemId, x]));
  let totalRestoredUnits = 0;
  const returnTo = await orderWarehouseName(companyId, ret.order.warehouseId);

  for (const item of ret.items) {
    const ov = overrideMap.get(item.id);
    const finalCond = ov?.condition ?? item.condition;
    const isRestockable = (ov?.restockable ?? item.restockable) && RESTOCKABLE_CONDITIONS.has(finalCond);
    let restoredQty = item.restoredQty;

    if (isRestockable && item.productId && restoredQty === 0) {
      await applyInventoryMovement(companyId, {
        productId: item.productId,
        movementType: 'RETURN',
        quantityDelta: Math.abs(item.quantity),
        unitCost: item.unitCost,
        ...(returnTo ? { warehouse: returnTo } : {}),
        referenceType: 'SALES_RETURN',
        referenceId: ret.id,
        idempotencyKey: `return-inspect:${ret.id}:${item.id}`,
        reason: `Return ${ret.returnNumber} inspected (${finalCond})`,
        notes: `Restored from ${ret.order.orderNumber} (${ret.returnNumber}) after inspection`,
        actorId: actor.id,
        actorName: actor.name,
      });
      restoredQty = item.quantity;
      totalRestoredUnits += item.quantity;
    }

    await prisma.salesOrderReturnItem.update({
      where: { id: item.id },
      data: { condition: finalCond, restockable: isRestockable, restoredQty },
    });
  }

  const now = new Date();
  const autoResolve = Boolean(params.resolveIfNoRefund) && (ret.resolution === 'RESTOCK_ONLY' || ret.resolution === 'DISCARD');

  const updated = await prisma.salesOrderReturn.update({
    where: { id: ret.id },
    data: {
      status: autoResolve ? 'RESOLVED' : 'RECEIVED_INSPECTED',
      stockRestored: totalRestoredUnits > 0,
      stockRestoredAt: totalRestoredUnits > 0 ? now : null,
      inspectedAt: now,
      inspectedByName: actor.name,
      notes: params.notes?.trim() ? `${ret.notes ? `${ret.notes}\n` : ''}[Inspection] ${params.notes.trim()}` : ret.notes,
    },
    include: { items: true },
  });

  return { orderReturn: updated, restoredUnits: totalRestoredUnits };
}

/**
 * Explicitly processes a monetary refund for a return.
 * Never triggered automatically by status changes. Records a negative CommercePayment
 * and updates order paidAmount & paymentStatus atomically.
 */
export async function refundOrderReturn(params: {
  companyId: string;
  orderId: string;
  returnId: string;
  amount: number;
  method: 'CASH' | 'BANK_TRANSFER' | 'KHQR' | 'CARD';
  reference?: string | null;
  /** The Cash / Bank account the money goes back out of (e.g. 10130 ABA). */
  ledgerAccountCode?: string | null;
  notes?: string | null;
  actor: { id: string; name: string };
}) {
  const { companyId, orderId, returnId, actor } = params;
  const amount = Math.round(params.amount * 100) / 100;
  if (amount <= 0) throw new HttpError(422, 'Refund amount must be greater than 0');
  const { moneyAccountFor } = await import('./moneyAccounts');
  const ledgerAccountCode = await moneyAccountFor(companyId, params.method, params.ledgerAccountCode);

  const ret = await prisma.salesOrderReturn.findFirst({
    where: { id: returnId, orderId, companyId },
    include: { order: true, items: true },
  });
  if (!ret) throw new HttpError(404, 'Order return not found');
  if (ret.status === 'REJECTED') throw new HttpError(409, 'Cannot refund a rejected return');
  if (ret.refundPaymentId) {
    return { orderReturn: ret, duplicate: true };
  }
  // Only money really received can go back: a credit note lowered what was owed, it was never paid in.
  const credited = await prisma.commercePayment.aggregate({ where: { companyId, orderId: ret.order.id, status: 'CREDIT_NOTE' }, _sum: { amount: true } });
  const cashPaid = Math.round((ret.order.paidAmount - (credited._sum.amount ?? 0)) * 100) / 100;
  if (amount > cashPaid + 0.01) {
    throw new HttpError(
      422,
      `Refund amount ($${amount.toFixed(2)}) exceeds what was paid ($${cashPaid.toFixed(2)}) on ${ret.order.orderNumber}.`,
    );
  }

  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const payment = await tx.commercePayment.create({
      data: {
        companyId,
        orderId: ret.order.id,
        amount: -amount,
        currency: ret.order.currency,
        method: params.method,
        reference: params.reference?.trim() || ret.returnNumber,
        ledgerAccountCode,
        status: 'REFUNDED',
        recordedById: actor.id,
        recordedByName: actor.name,
        notes: params.notes?.trim() || `Refund for return ${ret.returnNumber} (${ret.order.orderNumber})`,
      },
    });

    const nextPaid = Math.max(0, Math.round((ret.order.paidAmount - amount) * 100) / 100);
    const nextPaymentStatus = nextPaid <= 0.01 ? 'REFUNDED' : nextPaid + 0.01 >= ret.order.grandTotal ? 'PAID' : 'PARTIAL';

    await tx.salesOrder.update({
      where: { id: ret.order.id },
      data: {
        paidAmount: nextPaid,
        paymentStatus: nextPaymentStatus,
      },
    });

    const updatedReturn = await tx.salesOrderReturn.update({
      where: { id: ret.id },
      data: {
        status: 'RESOLVED',
        refundAmount: amount,
        refundedAt: now,
        refundPaymentId: payment.id,
      },
      include: { items: true },
    });

    return { orderReturn: updatedReturn, payment };
  });

  // Into the books: the refund comes out of revenue, VAT and cash. A ledger problem (such as a closed month) must not
  // undo a refund already given, so it is logged for the month-end check instead.
  const { postCustomerRefundToLedger } = await import('./accountingEngine');
  await postCustomerRefundToLedger(
    companyId,
    ret.order,
    { id: result.payment.id, amount, method: params.method, reference: result.payment.reference, ledgerAccountCode },
    actor.id,
    actor.name,
  ).catch((err) => logger.warn({ err, paymentId: result.payment.id }, 'refund not posted to the ledger'));

  return { orderReturn: result.orderReturn, payment: result.payment, duplicate: false };
}

/**
 * A return on a sale that is still owed (Accounts Receivable): no money goes back, what the customer owes goes down
 * by `amount` (at most the unpaid balance). Kept as a CREDIT_NOTE row with the payments (not counted as money
 * received) and posted as Dr Sales + Dr Output VAT, Cr Accounts Receivable.
 */
export async function creditOrderReturn(params: {
  companyId: string;
  orderId: string;
  returnId: string;
  amount: number;
  notes?: string | null;
  actor: { id: string; name: string };
}) {
  const { companyId, orderId, returnId, actor } = params;
  const amount = Math.round(params.amount * 100) / 100;
  if (amount <= 0) throw new HttpError(422, 'Amount must be greater than 0');
  const ret = await prisma.salesOrderReturn.findFirst({ where: { id: returnId, orderId, companyId }, include: { order: true } });
  if (!ret) throw new HttpError(404, 'Order return not found');
  if (ret.status === 'REJECTED') throw new HttpError(409, 'This return was rejected.');
  if (ret.refundPaymentId) return { orderReturn: ret, duplicate: true };
  const owed = Math.round((ret.order.grandTotal - ret.order.paidAmount) * 100) / 100;
  if (owed <= 0) throw new HttpError(422, `${ret.order.orderNumber} is already paid: give a refund instead.`);
  if (amount > owed + 0.01) throw new HttpError(422, `That is more than the customer still owes (${owed.toFixed(2)}). Refund the rest instead.`);

  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const note = await tx.commercePayment.create({
      data: {
        companyId,
        orderId: ret.order.id,
        amount,
        currency: ret.order.currency,
        method: 'CREDIT_NOTE',
        reference: ret.returnNumber,
        status: 'CREDIT_NOTE',
        recordedById: actor.id,
        recordedByName: actor.name,
        notes: params.notes?.trim() || `Credit note for return ${ret.returnNumber} (${ret.order.orderNumber})`,
      },
    });
    const nextPaid = Math.round((ret.order.paidAmount + amount) * 100) / 100;
    await tx.salesOrder.update({
      where: { id: ret.order.id },
      data: { paidAmount: nextPaid, paymentStatus: nextPaid + 0.01 >= ret.order.grandTotal ? 'PAID' : 'PARTIAL' },
    });
    const orderReturn = await tx.salesOrderReturn.update({
      where: { id: ret.id },
      data: { status: 'RESOLVED', refundAmount: amount, refundedAt: now, refundPaymentId: note.id },
      include: { items: true },
    });
    return { orderReturn, note };
  });

  const { postCreditNoteToLedger } = await import('./accountingEngine');
  await postCreditNoteToLedger(companyId, ret.order, { id: result.note.id, amount, reference: ret.returnNumber }, actor.id, actor.name).catch(async (error) => {
    const { reportPostingFailure } = await import('./postingGaps');
    await reportPostingFailure({ companyId, kind: 'PAYMENT', entityId: result.note.id, label: `${ret.order.orderNumber} credit note ${amount}`, error });
  });
  return { orderReturn: result.orderReturn, payment: result.note, duplicate: false };
}

export async function rejectOrderReturn(params: {
  companyId: string;
  orderId: string;
  returnId: string;
  notes?: string | null;
  actor: { id: string; name: string };
}) {
  const ret = await prisma.salesOrderReturn.findFirst({ where: { id: params.returnId, orderId: params.orderId, companyId: params.companyId } });
  if (!ret) throw new HttpError(404, 'Order return not found');
  if (ret.status === 'RESOLVED' || ret.refundPaymentId) {
    throw new HttpError(409, 'Cannot reject a return that has already been refunded or resolved');
  }
  return prisma.salesOrderReturn.update({
    where: { id: ret.id },
    data: {
      status: 'REJECTED',
      notes: params.notes?.trim() ? `${ret.notes ? `${ret.notes}\n` : ''}[Rejected by ${params.actor.name}] ${params.notes.trim()}` : ret.notes,
    },
    include: { items: true },
  });
}

// ───────────────────────── 5. Manual & Automatic Archiving ─────────────────────────

export async function archiveOrder(params: {
  companyId: string;
  orderId: string;
  notes?: string | null;
  actor: { id: string; name: string };
}) {
  const order = await prisma.salesOrder.findFirst({ where: { id: params.orderId, companyId: params.companyId } });
  if (!order) throw new HttpError(404, 'Sales order not found');
  if (!['COMPLETED', 'FULFILLED', 'CANCELLED'].includes(order.status)) {
    throw new HttpError(422, `Only Completed or Canceled orders can be archived (current status: ${order.status}).`);
  }
  if (order.archivedAt) return order;

  return prisma.salesOrder.update({
    where: { id: order.id },
    data: {
      archivedAt: new Date(),
      archivedById: params.actor.id,
      archivedByName: params.actor.name,
      archiveMode: 'MANUAL',
      archiveNotes: params.notes?.trim() || null,
    },
    include: {
      items: true,
      payments: true,
      statusHistory: { orderBy: { createdAt: 'desc' } },
      returns: { include: { items: true }, orderBy: { createdAt: 'desc' } },
    },
  });
}

export async function unarchiveOrder(companyId: string, orderId: string) {
  const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId } });
  if (!order) throw new HttpError(404, 'Sales order not found');
  return prisma.salesOrder.update({
    where: { id: order.id },
    data: {
      archivedAt: null,
      archivedById: null,
      archivedByName: null,
      archiveMode: null,
      archiveNotes: null,
    },
    include: {
      items: true,
      payments: true,
      statusHistory: { orderBy: { createdAt: 'desc' } },
      returns: { include: { items: true }, orderBy: { createdAt: 'desc' } },
    },
  });
}

/**
 * Automatically archives eligible orders when ALL criteria hold:
 * 1. Product receipt is confirmed (receivedConfirmedAt is set)
 * 2. Payment obligations are settled (PAID)
 * 3. No unresolved complaint or negative feedback exists
 * 4. No open return or pending refund exists
 * 5. Configured waiting period has passed
 */
export async function runAutoArchive(params: {
  companyId: string;
  waitDaysOverride?: number;
  actor?: { id: string; name: string };
}) {
  const company = await prisma.company.findUnique({
    where: { id: params.companyId },
    select: { id: true, orderAutoArchiveEnabled: true, orderAutoArchiveWaitDays: true },
  });
  if (!company) throw new HttpError(404, 'Company not found');

  const waitDays = params.waitDaysOverride ?? company.orderAutoArchiveWaitDays;
  const cutoff = new Date(Date.now() - Math.max(0, waitDays) * 86_400_000);

  const candidates = await prisma.salesOrder.findMany({
    where: {
      companyId: params.companyId,
      archivedAt: null,
      receivedConfirmedAt: { not: null, lte: cutoff },
      status: { in: ['RECEIVED', 'COMPLETED', 'FULFILLED'] },
      paymentStatus: 'PAID',
    },
    include: {
      returns: { where: { status: { in: OPEN_RETURN_STATUSES } }, select: { id: true } },
    },
  });

  const archivedIds: string[] = [];
  const now = new Date();
  const actorName = params.actor?.name ?? 'System Auto-Archive';

  for (const ord of candidates) {
    if (ord.returns.length > 0) continue;
    if (ord.customerFeedback && UNRESOLVED_FEEDBACKS.has(ord.customerFeedback)) continue;
    if (ord.paidAmount + 0.01 < ord.grandTotal) continue;

    await prisma.$transaction(async (tx) => {
      const promoteToCompleted = ord.status === 'RECEIVED';
      await tx.salesOrder.update({
        where: { id: ord.id },
        data: {
          ...(promoteToCompleted ? { status: 'COMPLETED' } : {}),
          archivedAt: now,
          archivedById: params.actor?.id ?? null,
          archivedByName: actorName,
          archiveMode: 'AUTO',
          archiveNotes: `Auto-archived after ${waitDays}d waiting period`,
        },
      });
      if (promoteToCompleted) {
        await tx.salesOrderStatusHistory.create({
          data: {
            companyId: params.companyId,
            orderId: ord.id,
            fromStatus: ord.status,
            toStatus: 'COMPLETED',
            origin: 'AUTO_ARCHIVE',
            notes: `Auto-completed & archived after ${waitDays}d waiting period`,
            updatedById: params.actor?.id ?? null,
            updatedByName: actorName,
          },
        });
      }
    });
    archivedIds.push(ord.id);
  }

  return { archivedCount: archivedIds.length, archivedIds, waitDays };
}
