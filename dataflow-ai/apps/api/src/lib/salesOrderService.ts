import { z } from 'zod';
import { assertPlanCount } from './planLimits';
import { getUsableWarehouse } from './warehouseService';
import type { CompanyRole } from '@dataflow/shared';
import { prisma, HttpError } from './core';
import { nextDocumentNumber } from './documentStudioEngine';
import { DISCOUNT_REASONS, DISCOUNT_TYPES, computeOrderTotals, discountLimitPct } from './salesDiscountEngine';
import { deductOrderStockIdempotent, issueInvoiceFromSalesOrder } from './commerceEngine';
import { resolveSaleVatRate } from './taxMode';
import { prepareSaleAccount } from './customerBilling';

/**
 * Shared sales-order creation used by POST /commerce/orders and by CRM quotation acceptance, so both apply the same
 * totals, discount limits, stock deduction, invoice issuing and ledger posting. Nothing here is CRM-specific.
 */
/**
 * Before an order is confirmed (stock taken out), make sure there is enough of every tracked product.
 * `heldByOrder`: an existing order whose own stock hold counts as available to it.
 * Throws 409 "Not enough stock: …" (same wording as the POS) before anything is written.
 */
export async function assertEnoughStockForOrder(
  companyId: string,
  items: { productId?: string | null; quantity: number; fulfilledQty?: number }[],
  heldByOrder?: { stockHeld: boolean; warehouseId?: string | null } | null,
) {
  const need = new Map<string, number>();
  for (const it of items) {
    if (!it.productId) continue;
    const qty = Math.max(0, it.quantity - (it.fulfilledQty ?? 0));
    if (qty > 0) need.set(it.productId, (need.get(it.productId) ?? 0) + qty);
  }
  if (!need.size) return;
  const prods = await prisma.product.findMany({
    where: { companyId, id: { in: [...need.keys()] } },
    select: { id: true, name: true, sku: true, stockQty: true, reservedQty: true, trackInventory: true, allowNegativeStock: true },
  });
  // A sale from a chosen warehouse can only use what that warehouse holds.
  const whId = heldByOrder?.warehouseId ?? null;
  const wh = whId ? await prisma.warehouse.findFirst({ where: { id: whId, companyId }, select: { name: true } }) : null;
  const inWh = wh
    ? new Map(
        (await prisma.stockBalance.findMany({ where: { companyId, warehouseId: whId!, productId: { in: [...need.keys()] } }, select: { productId: true, onHand: true } })).map((b) => [
          b.productId,
          b.onHand,
        ]),
      )
    : null;
  const short = prods
    .filter((p) => p.trackInventory && !p.allowNegativeStock)
    .map((p) => {
      const requested = need.get(p.id) ?? 0;
      const ownHold = heldByOrder?.stockHeld ? requested : 0;
      const companyWide = Math.max(0, p.stockQty - p.reservedQty + ownHold);
      const available = inWh ? Math.min(companyWide, Math.max(0, inWh.get(p.id) ?? 0)) : companyWide;
      return { productId: p.id, sku: p.sku, name: p.name, requested, available };
    })
    .filter((s) => s.requested > s.available);
  if (short.length) {
    throw new HttpError(
      409,
      `Not enough stock${wh ? ` in ${wh.name}` : ''}: ${short.map((s) => `${s.name} (${s.available} available, ${s.requested} needed)`).join('; ')}. ${wh ? 'Pick another warehouse, transfer stock in, ' : 'Receive the stock first, '}or save the order as pending.`,
      { insufficientStock: short },
    );
  }
}

/**
 * Cutting stock on a sale books its cost (Dr Cost of goods sold, Cr Inventory), so every stocked product must have
 * a cost price: the order line's cost, else the product's.
 */
export async function assertCostsKnown(companyId: string, items: { productId?: string | null; unitCost?: number | null }[]) {
  const ids = [...new Set(items.filter((i) => i.productId && !(i.unitCost && i.unitCost > 0)).map((i) => i.productId!))];
  if (!ids.length) return;
  const missing = await prisma.product.findMany({
    where: { companyId, id: { in: ids }, trackInventory: true, OR: [{ purchaseCost: null }, { purchaseCost: { lte: 0 } }] },
    select: { name: true, sku: true },
  });
  if (missing.length) {
    throw new HttpError(
      409,
      `Cost price is missing for ${missing.map((m) => m.name).join(', ')}. Add it on the product (it is needed for Cost of goods sold), or untick "Cut stock now".`,
      { missingCost: missing },
    );
  }
}

export const salesOrderInputSchema = z.object({
  customerId: z.string().uuid().optional().nullable(),
  customerName: z.string().trim().min(1).max(160),
  customerPhone: z.string().trim().max(60).optional().nullable(),
  customerAddress: z.string().trim().max(300).optional().nullable(),
  channel: z.enum(['POS', 'FACEBOOK', 'INSTAGRAM', 'PUBLIC_LINK', 'MANUAL', 'SMART_FORM', 'CRM', 'WEB_CHAT']).default('POS'),
  currency: z.enum(['USD', 'KHR']).default('USD'),
  discountAmount: z.number().min(0).default(0), // legacy: whole-order discount as an amount
  discountType: z.enum(DISCOUNT_TYPES).optional(),
  discountValue: z.number().min(0).optional(),
  discountReason: z.enum(DISCOUNT_REASONS).optional().nullable(),
  discountNote: z.string().trim().max(300).optional().nullable(),
  showDiscount: z.boolean().optional(),
  taxRatePct: z.number().min(0).max(50).default(10),
  confirmImmediately: z.boolean().default(true),
  generateInvoice: z.boolean().default(true),
  /** With confirmImmediately: take the items out of stock now (default). False leaves them for delivery (Fulfil). */
  cutStock: z.boolean().optional(),
  /** Warehouse the stock comes from. Empty = each product's default warehouse. */
  warehouseId: z.string().uuid().optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  /** Owed sales: when it must be paid (YYYY-MM-DD). Empty = the customer's payment terms. */
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  /** Owner/admin: sell even though the customer goes over their credit limit */
  creditOverride: z.boolean().optional(),
  items: z
    .array(
      z.object({
        productId: z.string().uuid().optional().nullable(),
        productName: z.string().trim().min(1).max(160),
        sku: z.string().trim().max(60).optional().nullable(),
        variantLabel: z.string().trim().max(80).optional().nullable(),
        quantity: z.number().int().min(1),
        unitPrice: z.number().min(0),
        discountType: z.enum(DISCOUNT_TYPES).optional(),
        discountValue: z.number().min(0).optional(),
      }),
    )
    .min(1),
});
export type SalesOrderInput = z.infer<typeof salesOrderInputSchema>;

export async function createSalesOrder(params: {
  companyId: string;
  companyRole: CompanyRole | null;
  isPlatformAdmin: boolean;
  actor: { id: string; name: string };
  input: SalesOrderInput;
  /** Unique per company; a second create with the same key fails with P2002 before any stock moves. */
  idempotencyKey?: string | null;
  /** Paid at the counter right after this (POS): only the rest counts against the credit limit. */
  payNow?: number;
  extra?: { batchRef?: string | null; isFinanceCharge?: boolean };
  /** A sale made offline earlier and sent now: always saved, so no sale is lost. */
  planCountExempt?: boolean;
}) {
  const { companyId, actor, input: body } = params;
  if (!params.planCountExempt && !params.extra?.isFinanceCharge) await assertPlanCount(companyId, 'sales_month');

  // A customer link must belong to the same company (never trust a client-supplied id).
  if (body.customerId) {
    const c = await prisma.customer.findFirst({ where: { id: body.customerId, companyId }, select: { id: true } });
    if (!c) throw new HttpError(400, 'Customer not found in this company');
  }

  // A confirmed order takes stock out now: check first, so a shortage never leaves a half-made order behind.
  // A company that is not VAT-registered never charges VAT
  body.taxRatePct = await resolveSaleVatRate(companyId, body.taxRatePct);
  const cutStock = body.cutStock !== false;
  if (body.warehouseId) await getUsableWarehouse(companyId, body.warehouseId, 'Sales warehouse');
  if (body.confirmImmediately && cutStock) await assertEnoughStockForOrder(companyId, body.items, { stockHeld: false, warehouseId: body.warehouseId ?? null });

  const productIds = body.items.map((i) => i.productId).filter(Boolean) as string[];
  const dbProds = productIds.length ? await prisma.product.findMany({ where: { companyId, id: { in: productIds } } }) : [];
  const prodMap = new Map(dbProds.map((p) => [p.id, p]));

  // Discounts: each line (% or $), then the whole order (% or $), then VAT on what is left
  const orderDiscount = body.discountType
    ? { type: body.discountType, value: body.discountValue ?? 0 }
    : body.discountAmount > 0
      ? { type: 'AMOUNT' as const, value: body.discountAmount }
      : null;
  const totals = computeOrderTotals(
    body.items.map((it) => ({ quantity: it.quantity, unitPrice: it.unitPrice, discount: it.discountType ? { type: it.discountType, value: it.discountValue ?? 0 } : null })),
    orderDiscount,
    body.taxRatePct,
    body.items.map((it) => it.productName),
  );
  const { limitPct, policy } = await discountLimitPct({ companyId, userId: actor.id, companyRole: params.companyRole, isPlatformAdmin: params.isPlatformAdmin });
  if (totals.totalDiscount > 0) {
    if (policy.requireReason && !body.discountReason) throw new HttpError(400, 'Choose a reason for the discount.');
    if (totals.discountPct > limitPct + 0.001) {
      throw new HttpError(
        403,
        `This discount is ${totals.discountPct}% but you can give up to ${limitPct}%. Create the order, then use "Give discount" to send it for approval.`,
      );
    }
  }

  const computedItems = body.items.map((it, idx) => {
    const p = it.productId ? prodMap.get(it.productId) : null;
    const line = totals.items[idx];
    return {
      productId: p?.id ?? null,
      sku: it.sku ?? p?.sku ?? null,
      productName: it.productName || p?.name || 'Item',
      variantLabel: it.variantLabel ?? null,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      unitCost: p?.purchaseCost ?? null,
      discountType: line.discountType,
      discountValue: line.discountValue,
      discountAmount: line.discountAmount,
      lineTotal: line.lineTotal,
    };
  });

  const { subtotal, taxAmount, grandTotal } = totals;
  // Credit limit and due date (payment terms) before anything is written
  const account = await prepareSaleAccount({
    companyId,
    customerId: body.customerId,
    orderTotal: grandTotal,
    currency: body.currency,
    payNow: params.payNow,
    confirmed: body.confirmImmediately,
    dueDate: body.dueDate,
    creditOverride: body.creditOverride,
    companyRole: params.companyRole,
    isPlatformAdmin: params.isPlatformAdmin,
  });
  const orderNumber = await nextDocumentNumber(companyId, 'ORDER', 'ORD');

  const order = await prisma.salesOrder.create({
    data: {
      companyId,
      orderNumber,
      customerId: body.customerId ?? null,
      customerName: body.customerName,
      customerPhone: body.customerPhone ?? null,
      customerAddress: body.customerAddress ?? null,
      sellerId: actor.id,
      sellerName: actor.name,
      channel: body.channel,
      status: body.confirmImmediately ? 'CONFIRMED' : 'PENDING',
      currency: body.currency,
      subtotal,
      discountAmount: totals.orderDiscountAmount,
      discountType: orderDiscount && orderDiscount.value ? orderDiscount.type : null,
      discountValue: orderDiscount?.value ?? 0,
      discountReason: totals.totalDiscount > 0 ? (body.discountReason ?? null) : null,
      discountNote: totals.totalDiscount > 0 ? (body.discountNote ?? null) : null,
      showDiscount: body.showDiscount ?? policy.showDiscountByDefault,
      taxRatePct: body.taxRatePct,
      taxAmount,
      grandTotal,
      notes: body.notes ?? null,
      dueDate: account.dueDate,
      warehouseId: body.warehouseId ?? null,
      batchRef: params.extra?.batchRef ?? null,
      isFinanceCharge: params.extra?.isFinanceCharge ?? false,
      idempotencyKey: params.idempotencyKey ?? null,
      items: { create: computedItems },
    },
  });

  if (body.confirmImmediately && cutStock) {
    await deductOrderStockIdempotent(companyId, order.id, actor.id, actor.name);
  }
  if (body.confirmImmediately && body.generateInvoice) {
    await issueInvoiceFromSalesOrder(companyId, order.id, actor.id, actor.name);
  }

  return (await prisma.salesOrder.findUnique({ where: { id: order.id }, include: { items: true, payments: true } }))!;
}
