import { priceLines } from './pricing';
import { assertFeatureAllowed } from './subscriptions';
import { z } from 'zod';
import type { CompanyRole } from '@dataflow/shared';
import { Prisma } from '@dataflow/database';
import { prisma, HttpError } from './core';
import { DISCOUNT_REASONS, DISCOUNT_TYPES } from './salesDiscountEngine';
import { issueReceiptForPayment } from './commerceEngine';
import { createSalesOrder } from './salesOrderService';
import { emitNotification } from './notificationsEngine';
import { ensurePaymentLinkToken } from './payLinks';
import { finalizePaidHeldOrder } from './webChat';
import { findVariant, postMovementOnce, variantSellingPrice } from './scanPosService';
import { moneyAccountFor } from './moneyAccounts';

export const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'KHQR', 'CARD'] as const;

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/**
 * Record a verified payment on a sales order and issue the Document Studio receipt.
 * Shared by POST /commerce/orders/:id/payments and POS checkout. `paidAmount` is incremented atomically, and an
 * `idempotencyKey` (unique per company) makes the same payment impossible to record twice.
 */
export async function recordOrderPayment(params: {
  companyId: string;
  orderId: string;
  amount: number;
  tendered?: number;
  method: (typeof PAYMENT_METHODS)[number];
  reference?: string | null;
  receivingAccount?: string | null;
  /** The Cash / Bank account in the chart of accounts the money went into (e.g. 10120 ACLEDA). */
  ledgerAccountCode?: string | null;
  notes?: string | null;
  idempotencyKey?: string | null;
  actor: { id: string; name: string };
}) {
  const { companyId, actor } = params;
  const ledgerAccountCode = await moneyAccountFor(companyId, params.method, params.ledgerAccountCode);
  if (params.idempotencyKey) {
    const dup = await prisma.commercePayment.findFirst({ where: { companyId, idempotencyKey: params.idempotencyKey } });
    if (dup) {
      const order = await prisma.salesOrder.findFirstOrThrow({ where: { id: dup.orderId, companyId }, include: { items: true, payments: true } });
      return { payment: dup, order, receiptDocumentId: dup.receiptDocumentId, duplicate: true };
    }
  }
  const existing = await prisma.salesOrder.findFirst({ where: { id: params.orderId, companyId }, select: { id: true, status: true } });
  if (!existing) throw new HttpError(404, 'Sales order not found');
  if (existing.status === 'CANCELLED') throw new HttpError(409, 'Cannot record payment on a cancelled order');

  let payment;
  try {
    payment = await prisma.commercePayment.create({
      data: {
        companyId,
        orderId: existing.id,
        amount: params.amount,
        currency: (await prisma.salesOrder.findUniqueOrThrow({ where: { id: existing.id }, select: { currency: true } })).currency,
        method: params.method,
        reference: params.reference ?? null,
        receivingAccount: params.receivingAccount ?? null,
        ledgerAccountCode,
        status: 'VERIFIED',
        recordedById: actor.id,
        recordedByName: actor.name,
        notes: params.notes ?? null,
        idempotencyKey: params.idempotencyKey ?? null,
      },
    });
  } catch (e) {
    if (params.idempotencyKey && isUniqueViolation(e)) return recordOrderPayment(params);
    throw e;
  }

  const bumped = await prisma.salesOrder.update({ where: { id: existing.id }, data: { paidAmount: { increment: params.amount } } });
  const newPaid = Number(bumped.paidAmount.toFixed(2));
  const paymentStatus = newPaid + 0.01 >= bumped.grandTotal ? 'PAID' : 'PARTIAL';
  const order = await prisma.salesOrder.update({
    where: { id: existing.id },
    data: { paidAmount: newPaid, paymentStatus },
    include: { items: true, payments: true },
  });

  if (order.invoiceDocumentId) {
    await prisma.generatedDocument.update({ where: { id: order.invoiceDocumentId }, data: { paidAmount: newPaid, paymentStatus } }).catch(() => {});
  }
  // A pay-first web chat order paid in full (e.g. staff recorded a transfer): confirm it and issue the held stock.
  if (paymentStatus === 'PAID' && order.stockHeld) await finalizePaidHeldOrder(companyId, order.id);
  void emitNotification({
    companyId,
    category: 'PAYMENT',
    title: `Payment received: $${params.amount.toFixed(2)}`,
    titleKm: `ទទួលបានការទូទាត់៖ $${params.amount.toFixed(2)}`,
    body: `${order.orderNumber} · ${order.customerName} (${params.method})`,
    bodyKm: `${order.orderNumber} · ${order.customerName} (${params.method})`,
    link: '/app/commerce?tab=payments',
    entityType: 'commerce_payment',
    entityId: payment.id,
  });

  // The receipt shows what the customer handed over (cash tendered) and the change; the ledger records `amount`.
  const receipt = await issueReceiptForPayment(
    companyId,
    order,
    { id: payment.id, amount: Math.max(params.amount, params.tendered ?? params.amount), method: payment.method, reference: payment.reference, ledgerAccountCode },
    actor.id,
    actor.name,
  );
  return { payment, order, receiptDocumentId: receipt?.id ?? null, duplicate: false };
}

export const posCheckoutSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
  // Counter sale by default; the Quick Sale screen also books phone/social orders through the same priced path.
  channel: z.enum(['POS', 'FACEBOOK', 'INSTAGRAM', 'MANUAL']).default('POS'),
  customerId: z.string().uuid().optional().nullable(),
  customerName: z.string().trim().max(160).optional().nullable(),
  customerPhone: z.string().trim().max(60).optional().nullable(),
  discountType: z.enum(DISCOUNT_TYPES).optional(),
  discountValue: z.number().min(0).optional(),
  discountReason: z.enum(DISCOUNT_REASONS).optional().nullable(),
  discountNote: z.string().trim().max(300).optional().nullable(),
  showDiscount: z.boolean().optional(),
  taxRatePct: z.number().min(0).max(50).default(10),
  notes: z.string().trim().max(500).optional().nullable(),
  /** Owed (unpaid) invoices: due date YYYY-MM-DD; empty = the customer's payment terms */
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  creditOverride: z.boolean().optional(),
  /** Warehouse the goods leave from (the seller's shop / store). */
  warehouseId: z.string().uuid().optional().nullable(),
  items: z
    .array(
      z.object({
        productId: z.string().uuid().optional().nullable(),
        variantSku: z.string().trim().max(120).optional().nullable(),
        // Only for non-catalog (custom) lines; catalog lines are always priced by the server.
        productName: z.string().trim().max(160).optional().nullable(),
        unitPrice: z.number().min(0).optional().nullable(),
        quantity: z.number().int().min(1).max(100000),
        discountType: z.enum(DISCOUNT_TYPES).optional(),
        discountValue: z.number().min(0).optional(),
      }),
    )
    .min(1)
    .max(300),
  payment: z
    .object({
      method: z.enum(PAYMENT_METHODS).default('CASH'),
      tendered: z.number().positive(),
      reference: z.string().trim().max(120).optional().nullable(),
    })
    .optional()
    .nullable(),
  /** Split payment: several methods for one sale (e.g. $5 cash + the rest by KHQR). Used instead of `payment`. */
  payments: z
    .array(
      z.object({
        method: z.enum(PAYMENT_METHODS).default('CASH'),
        tendered: z.number().positive(),
        reference: z.string().trim().max(120).optional().nullable(),
      }),
    )
    .max(6)
    .optional()
    .nullable(),
  /** Set by the POS when the sale was rung up with no internet and sent later (shown on the order). */
  offlineSoldAt: z.string().datetime().optional().nullable(),
});
export type PosCheckoutInput = z.infer<typeof posCheckoutSchema>;

async function checkoutResult(
  order: Prisma.SalesOrderGetPayload<{ include: { items: true; payments: true } }>,
  replayed: boolean,
  tendered?: number | null,
) {
  const receipt = order.payments.find((p) => p.receiptDocumentId) ?? null;
  const payToken = await ensurePaymentLinkToken(order.id).catch(() => null);
  return {
    order,
    replayed,
    invoiceDocumentId: order.invoiceDocumentId,
    receiptDocumentId: receipt?.receiptDocumentId ?? null,
    payToken,
    changeDue: tendered ? Math.max(0, Number((tendered - order.grandTotal).toFixed(2))) : 0,
  };
}

/**
 * Scan-to-sale checkout. The browser sends products and quantities; the server prices every catalog line from the
 * catalog (variant price, standing product discount), checks available stock per product, and hands the order to the
 * shared createSalesOrder — so discount limits, stock issue, invoice and ledger posting are the existing rules.
 * The idempotency key (unique per company on sales_orders) makes a retried or double-clicked checkout return the
 * first sale instead of selling twice. If stock runs out between the check and the issue, the order is cancelled
 * with a reason (never deleted) and any stock already issued is returned.
 */
export async function posCheckout(params: {
  companyId: string;
  companyRole: CompanyRole | null;
  isPlatformAdmin: boolean;
  actor: { id: string; name: string };
  input: PosCheckoutInput;
}) {
  const { companyId, actor, input } = params;
  const key = input.idempotencyKey;
  // One list of payments: the split list, or the single payment. Cash goes last, so only cash gives change.
  const pays = (input.payments?.length ? input.payments : input.payment ? [input.payment] : [])
    .map((p, i) => ({ ...p, i }))
    .sort((a, b) => Number(a.method === 'CASH') - Number(b.method === 'CASH') || a.i - b.i);
  const tenderedTotal = pays.length ? Number(pays.reduce((s, p) => s + p.tendered, 0).toFixed(2)) : undefined;
  if (input.offlineSoldAt && !input.notes) input.notes = `Sold offline at ${input.offlineSoldAt}, sent when back online`;
  if (pays.length > 1 && !input.offlineSoldAt) await assertFeatureAllowed(companyId, 'posAdvanced');

  const ensurePayment = async (orderId: string) => {
    for (const p of pays) {
      // The first payment keeps the original key, so a sale sent before split payments existed is not paid twice.
      const paymentKey = p.i === 0 ? `pos:${key}` : `pos:${key}:${p.i}`;
      const order = await prisma.salesOrder.findUniqueOrThrow({ where: { id: orderId } });
      const due = Number((order.grandTotal - order.paidAmount).toFixed(2));
      const already = await prisma.commercePayment.findFirst({ where: { companyId, idempotencyKey: paymentKey }, select: { id: true } });
      if (already) continue;
      if (due <= 0 || order.status === 'CANCELLED') return;
      await recordOrderPayment({
        companyId,
        orderId,
        amount: Math.min(due, p.tendered),
        tendered: p.tendered,
        method: p.method,
        reference: p.reference || `POS-${order.orderNumber}`,
        idempotencyKey: paymentKey,
        actor,
      });
    }
  };
  const load = (id: string) => prisma.salesOrder.findUniqueOrThrow({ where: { id }, include: { items: true, payments: true } });

  const prior = await prisma.salesOrder.findFirst({ where: { companyId, idempotencyKey: key }, select: { id: true } });
  if (prior) {
    await ensurePayment(prior.id);
    return checkoutResult(await load(prior.id), true, tenderedTotal);
  }

  // Price and stock-check every catalog line on the server.
  const productIds = [...new Set(input.items.map((i) => i.productId).filter((x): x is string => Boolean(x)))];
  const products = productIds.length ? await prisma.product.findMany({ where: { companyId, id: { in: productIds } } }) : [];
  const byId = new Map(products.map((p) => [p.id, p]));
  const currencies = new Set(products.map((p) => p.currency));
  if (currencies.size > 1) throw new HttpError(422, 'All products in one sale must use the same currency');
  const currency = (products[0]?.currency ?? 'USD') as 'USD' | 'KHR';

  const requested = new Map<string, number>();
  const items = input.items.map((it) => {
    if (!it.productId) {
      const name = it.productName?.trim();
      if (!name || it.unitPrice == null) throw new HttpError(422, 'A custom line needs a name and a price');
      return { productId: null, sku: null, productName: name, variantLabel: null, quantity: it.quantity, unitPrice: it.unitPrice, discountType: it.discountType, discountValue: it.discountValue };
    }
    const p = byId.get(it.productId);
    if (!p) throw new HttpError(404, 'Product not found in this company');
    if (p.status === 'ARCHIVED') throw new HttpError(409, `"${p.name}" is archived and cannot be sold`);
    const variant = it.variantSku ? findVariant(p.variants, it.variantSku) : null;
    if (it.variantSku && !variant) throw new HttpError(404, `Variant "${it.variantSku}" not found on "${p.name}"`);
    if (p.trackInventory && !p.allowNegativeStock) requested.set(p.id, (requested.get(p.id) ?? 0) + it.quantity);
    const unitPrice = Math.max(0, Number((variantSellingPrice(p, variant) - p.discountAmount).toFixed(2)));
    return {
      productId: p.id,
      sku: variant?.sku || p.sku,
      productName: p.name,
      variantLabel: variant?.label ?? null,
      quantity: it.quantity,
      unitPrice,
      discountType: it.discountType,
      discountValue: it.discountValue,
    };
  });

  const short = [...requested.entries()]
    .map(([id, qty]) => {
      const p = byId.get(id)!;
      return { productId: id, sku: p.sku, name: p.name, requested: qty, available: Math.max(0, p.stockQty - p.reservedQty) };
    })
    .filter((s) => s.requested > s.available);
  if (short.length) {
    throw new HttpError(409, `Not enough stock: ${short.map((s) => `${s.name} (${s.available} available, ${s.requested} in cart)`).join('; ')}`, { insufficientStock: short });
  }

  // Price levels & promotions (customer type, dates, quantity): the best price applies to catalog lines
  const priced = await priceLines(
    companyId,
    { customerId: input.customerId ?? null },
    items.map((it) => ({ productId: it.productId ?? null, quantity: it.quantity, basePrice: it.unitPrice })),
  );
  const pricedItems = items.map((it, i) => (it.productId ? { ...it, unitPrice: priced[i].price } : it));

  let order;
  try {
    order = await createSalesOrder({
      planCountExempt: Boolean(input.offlineSoldAt),
      companyId,
      companyRole: params.companyRole,
      isPlatformAdmin: params.isPlatformAdmin,
      actor,
      idempotencyKey: key,
      payNow: tenderedTotal ?? 0,
      input: {
        customerId: input.customerId ?? null,
        customerName: input.customerName?.trim() || 'Walk-in Customer',
        customerPhone: input.customerPhone ?? null,
        channel: input.channel,
        currency,
        discountAmount: 0,
        discountType: input.discountType,
        discountValue: input.discountValue,
        discountReason: input.discountReason ?? null,
        discountNote: input.discountNote ?? null,
        showDiscount: input.showDiscount,
        taxRatePct: input.taxRatePct,
        confirmImmediately: true,
        generateInvoice: true,
        notes: input.notes ?? null,
        dueDate: input.dueDate ?? null,
        creditOverride: input.creditOverride,
        warehouseId: input.warehouseId ?? null,
        items: pricedItems,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      // A concurrent request with the same key created the sale first.
      const winner = await prisma.salesOrder.findFirst({ where: { companyId, idempotencyKey: key }, select: { id: true } });
      if (winner) {
        await ensurePayment(winner.id);
        return checkoutResult(await load(winner.id), true, tenderedTotal);
      }
    }
    // Stock ran out between the check and the issue: void what was created, never leave a half-issued sale.
    const half = await prisma.salesOrder.findFirst({ where: { companyId, idempotencyKey: key }, include: { items: true } });
    if (half && !half.stockDeducted) {
      for (const item of half.items) {
        if (!item.productId || item.fulfilledQty <= 0) continue;
        await postMovementOnce(companyId, {
          productId: item.productId,
          movementType: 'RETURN',
          quantityDelta: item.fulfilledQty,
          unitCost: item.unitCost,
          referenceType: 'SALES_ORDER',
          referenceId: half.id,
          idempotencyKey: `pos-void:${half.id}:${item.id}`,
          reason: 'POS checkout voided: stock unavailable at confirmation',
          actorId: actor.id,
          actorName: actor.name,
        });
        await prisma.salesOrderItem.update({ where: { id: item.id }, data: { fulfilledQty: 0 } });
      }
      await prisma.salesOrder.update({
        where: { id: half.id },
        // The key is released so the cashier can retry the same cart once stock is fixed.
        data: { status: 'CANCELLED', cancelReason: `POS checkout failed: ${(e as Error).message}`.slice(0, 300), idempotencyKey: null },
      });
    }
    throw e;
  }

  await ensurePayment(order.id);
  return checkoutResult(await load(order.id), false, tenderedTotal);
}
