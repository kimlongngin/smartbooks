import type { Prisma as P } from '@dataflow/database';
import type { CompanyRole } from '@dataflow/shared';
import { prisma, HttpError, notFound } from './core';
import { computeOrderTotals } from './salesDiscountEngine';
import { assertCostsKnown, assertEnoughStockForOrder, createSalesOrder } from './salesOrderService';
import { deductOrderStockIdempotent, issueInvoiceFromSalesOrder } from './commerceEngine';
import { ensureWorkspaceDocumentPresets, nextDocumentNumber } from './documentStudioEngine';
import { listStages, logActivity } from './crmEngine';
import { markWon } from './salesInboxEngine';
import { recordOrderPayment, type PAYMENT_METHODS } from './posCheckoutService';
import { emitNotification } from './notificationsEngine';
import { resolveSaleVatRate } from './taxMode';

/**
 * Quotation → sale, shared by Sales & Commerce (Quotations tab, phone), Smart CRM and the customer's share link.
 * A quotation is a CrmQuotation hanging off a CRM opportunity; selling it makes one sales order through the normal
 * order service (stock, invoice and ledger rules unchanged). `order_id` is unique and the order carries the
 * idempotency key `quote:<id>`, so a quotation can never become two orders.
 */

type Actor = { id: string; name: string };
export type QuoteLine = {
  productId?: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal?: number;
};

/** Steps shown in the Quotations tab. */
export const QUOTE_STEPS = ['DRAFT', 'SENT', 'WAITING', 'SOLD', 'CLOSED'] as const;
export type QuoteStep = (typeof QUOTE_STEPS)[number];

const DAY = 86_400_000;

export function priceQuote(items: QuoteLine[], taxRatePct: number) {
  const totals = computeOrderTotals(
    items.map((i) => ({
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      discount: null,
    })),
    null,
    taxRatePct,
    items.map((i) => i.name),
  );
  return {
    items: items.map((i, idx) => ({
      productId: i.productId ?? null,
      name: i.name,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      lineTotal: totals.items[idx].lineTotal,
    })),
    subtotal: totals.subtotal,
    taxAmount: totals.taxAmount,
    grandTotal: totals.grandTotal,
  };
}

async function assertProducts(companyId: string, items: QuoteLine[]) {
  const ids = [...new Set(items.map((i) => i.productId).filter(Boolean) as string[])];
  if (!ids.length) return;
  const n = await prisma.product.count({
    where: { companyId, id: { in: ids } },
  });
  if (n !== ids.length) throw new HttpError(400, 'One of the products was not found.');
}

/** A new open opportunity for a quotation made straight for a customer (Sales tab), at the "Quotation" stage. */
export async function openOpportunityForQuote(params: { companyId: string; customerId: string; title?: string | null; currency: string; actor: Actor }) {
  const customer = await prisma.customer.findFirst({
    where: { id: params.customerId, companyId: params.companyId },
  });
  if (!customer) throw new HttpError(400, 'Customer not found');
  if (customer.status === 'MERGED') throw new HttpError(409, 'This customer was merged; choose the surviving profile.');
  const stages = await listStages(params.companyId);
  const stage = stages.find((s) => s.kind === 'OPEN' && s.requirement === 'QUOTATION') ?? stages.find((s) => s.kind === 'OPEN');
  if (!stage) throw new HttpError(400, 'No open pipeline stage. Add one in CRM settings.');
  const opp = await prisma.crmOpportunity.create({
    data: {
      companyId: params.companyId,
      title: params.title?.trim() || `Quotation for ${customer.name}`,
      customerId: customer.id,
      stageId: stage.id,
      probabilityPct: stage.probabilityPct,
      currency: params.currency,
      source: customer.leadSource ?? 'MANUAL',
      ownerUserId: params.actor.id,
      ownerUserName: params.actor.name,
      createdById: params.actor.id,
      createdByName: params.actor.name,
    },
    include: { stage: true },
  });
  await logActivity({
    companyId: params.companyId,
    type: 'STAGE_CHANGE',
    opportunityId: opp.id,
    customerId: customer.id,
    body: `Opportunity created at stage "${stage.name}" for a quotation.`,
    actor: params.actor,
  });
  return opp;
}

export async function createQuotation(params: {
  companyId: string;
  opportunityId: string;
  customerId: string;
  currency: string;
  items: QuoteLine[];
  taxRatePct: number;
  validUntil?: Date | null;
  notes?: string | null;
  actor: Actor;
  /** Set when this replaces an earlier quotation the customer wanted changed. */
  revisedFrom?: { id: string; quoteNumber: string } | null;
}) {
  await assertProducts(params.companyId, params.items);
  params.taxRatePct = await resolveSaleVatRate(params.companyId, params.taxRatePct);
  const priced = priceQuote(params.items, params.taxRatePct);
  const quoteNumber = await nextDocumentNumber(params.companyId, 'QUOTATION', 'QT');
  const quotation = await prisma.crmQuotation.create({
    data: {
      companyId: params.companyId,
      quoteNumber,
      opportunityId: params.opportunityId,
      customerId: params.customerId,
      currency: params.currency,
      items: priced.items,
      subtotal: priced.subtotal,
      taxRatePct: params.taxRatePct,
      taxAmount: priced.taxAmount,
      grandTotal: priced.grandTotal,
      validUntil: params.validUntil ?? new Date(Date.now() + 14 * DAY),
      notes: params.notes ?? null,
      createdById: params.actor.id,
      createdByName: params.actor.name,
    },
  });
  // Keep the opportunity value in step with the latest offer (still pipeline value, not revenue).
  await prisma.crmOpportunity.update({
    where: { id: params.opportunityId },
    data: { value: priced.grandTotal, products: priced.items },
  });
  await logActivity({
    companyId: params.companyId,
    type: 'QUOTATION',
    opportunityId: params.opportunityId,
    customerId: params.customerId,
    body: params.revisedFrom ? `Quotation ${quoteNumber} drafted (revises ${params.revisedFrom.quoteNumber}).` : `Quotation ${quoteNumber} drafted.`,
    meta: {
      quotationId: quotation.id,
      ...(params.revisedFrom ? { revisedFromId: params.revisedFrom.id } : {}),
    },
    actor: params.actor,
  });
  return quotation;
}

/** Change the lines, VAT, validity or note of a quotation the customer has not decided on yet. */
export async function updateQuotation(params: {
  companyId: string;
  quotationId: string;
  items?: QuoteLine[];
  taxRatePct?: number;
  validUntil?: Date | null;
  notes?: string | null;
  actor: Actor;
}) {
  const q = await prisma.crmQuotation.findFirst({
    where: { id: params.quotationId, companyId: params.companyId },
  });
  if (!q) throw notFound('Quotation');
  if (!['DRAFT', 'SENT'].includes(q.status) || q.orderId) {
    throw new HttpError(409, `This quotation is ${q.status.toLowerCase()} and can no longer be changed. Use "Revise" to make a new version.`);
  }
  const items = params.items ?? (q.items as QuoteLine[]);
  const taxRatePct = await resolveSaleVatRate(params.companyId, params.taxRatePct ?? q.taxRatePct);
  if (params.items) await assertProducts(params.companyId, params.items);
  const priced = priceQuote(items, taxRatePct);
  const updated = await prisma.crmQuotation.update({
    where: { id: q.id },
    data: {
      items: priced.items,
      taxRatePct,
      subtotal: priced.subtotal,
      taxAmount: priced.taxAmount,
      grandTotal: priced.grandTotal,
      ...(params.validUntil !== undefined ? { validUntil: params.validUntil } : {}),
      ...(params.notes !== undefined ? { notes: params.notes } : {}),
    },
  });
  await prisma.crmOpportunity.update({
    where: { id: q.opportunityId },
    data: { value: priced.grandTotal, products: priced.items },
  });
  // A PDF made earlier would show the old prices: refresh it if there is one.
  if (q.documentId)
    await issueQuotationDocument({
      companyId: params.companyId,
      quotationId: q.id,
      actor: params.actor,
      regenerate: true,
    }).catch(() => {});
  await logActivity({
    companyId: params.companyId,
    type: 'QUOTATION',
    opportunityId: q.opportunityId,
    customerId: q.customerId,
    body: `Quotation ${q.quoteNumber} edited (total ${priced.grandTotal.toFixed(2)} ${q.currency}).`,
    meta: { quotationId: q.id },
    actor: params.actor,
  });
  return updated;
}

/** A new draft copy (same customer and opportunity); the old one is closed unless it was already sold. */
export async function reviseQuotation(params: { companyId: string; quotationId: string; actor: Actor }) {
  const q = await prisma.crmQuotation.findFirst({
    where: { id: params.quotationId, companyId: params.companyId },
    include: { opportunity: { include: { stage: true } } },
  });
  if (!q) throw notFound('Quotation');
  if (q.orderId) throw new HttpError(409, 'This quotation was sold. Make a new quotation instead.');
  if (q.status === 'ACCEPTING') throw new HttpError(409, 'This quotation is being sold right now.');
  if (!q.customerId) throw new HttpError(400, 'Link a customer first.');
  // A won or lost opportunity is reopened at the quotation stage so the new offer is followed up.
  if (q.opportunity.stage.kind !== 'OPEN') {
    const stages = await listStages(params.companyId);
    const stage = stages.find((s) => s.kind === 'OPEN' && s.requirement === 'QUOTATION') ?? stages.find((s) => s.kind === 'OPEN');
    if (stage)
      await prisma.crmOpportunity.update({
        where: { id: q.opportunityId },
        data: {
          stageId: stage.id,
          probabilityPct: stage.probabilityPct,
          wonAt: null,
          lostAt: null,
          lossReason: null,
        },
      });
  }
  if (['DRAFT', 'SENT'].includes(q.status)) {
    await prisma.crmQuotation.update({
      where: { id: q.id },
      data: { status: 'EXPIRED', decidedAt: new Date() },
    });
  }
  return createQuotation({
    companyId: params.companyId,
    opportunityId: q.opportunityId,
    customerId: q.customerId,
    currency: q.currency,
    items: q.items as QuoteLine[],
    taxRatePct: q.taxRatePct,
    validUntil: new Date(Date.now() + 14 * DAY),
    notes: q.notes,
    actor: params.actor,
    revisedFrom: { id: q.id, quoteNumber: q.quoteNumber },
  });
}

type OrderLite = {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  paidAmount: number;
  grandTotal: number;
  currency: string;
  invoiceDocumentId: string | null;
  createdAt: Date;
};

export function quoteStep(q: { status: string; validUntil: Date | null }, order: OrderLite | null): QuoteStep {
  if (order) {
    if (order.status === 'CANCELLED') return 'CLOSED';
    return order.status === 'PENDING' ? 'WAITING' : 'SOLD';
  }
  if (q.status === 'ACCEPTED' || q.status === 'ACCEPTING') return 'WAITING';
  if (q.status === 'DRAFT') return 'DRAFT';
  if (q.status === 'SENT') return 'SENT';
  return 'CLOSED';
}

/** Quotations with their customer, order and what the customer did on the share link, for lists and detail. */
export async function loadQuotationViews(companyId: string, where: P.CrmQuotationWhereInput, take = 300) {
  const quotes = await prisma.crmQuotation.findMany({
    where: { companyId, ...where },
    orderBy: [{ createdAt: 'desc' }],
    take,
    include: {
      opportunity: {
        select: {
          id: true,
          title: true,
          ownerUserName: true,
          stage: { select: { name: true, kind: true } },
        },
      },
    },
  });
  const ids = quotes.map((q) => q.id);
  const customerIds = [...new Set(quotes.map((q) => q.customerId).filter(Boolean) as string[])];
  const orderIds = quotes.map((q) => q.orderId).filter(Boolean) as string[];
  const [customers, orders, actions, links] = await Promise.all([
    customerIds.length
      ? prisma.customer.findMany({
          where: { companyId, id: { in: customerIds } },
          select: { id: true, name: true, phone: true, email: true },
        })
      : [],
    orderIds.length
      ? prisma.salesOrder.findMany({
          where: { companyId, id: { in: orderIds } },
          select: {
            id: true,
            orderNumber: true,
            status: true,
            paymentStatus: true,
            paidAmount: true,
            grandTotal: true,
            currency: true,
            invoiceDocumentId: true,
            createdAt: true,
          },
        })
      : [],
    ids.length
      ? prisma.documentShareAction.findMany({
          where: {
            companyId,
            actionType: {
              in: ['VIEWED', 'ACCEPTED', 'REJECTED', 'CHANGE_REQUESTED'],
            },
            shareLink: { quotationId: { in: ids } },
          },
          orderBy: { createdAt: 'desc' },
          select: {
            actionType: true,
            actorName: true,
            comment: true,
            createdAt: true,
            shareLink: { select: { quotationId: true } },
          },
          take: 2000,
        })
      : [],
    ids.length
      ? prisma.documentShareLink.findMany({
          where: { companyId, quotationId: { in: ids }, status: 'ACTIVE' },
          select: { quotationId: true },
        })
      : [],
  ]);
  const cmap = new Map(customers.map((c) => [c.id, c]));
  const omap = new Map(orders.map((o) => [o.id, o]));
  const linked = new Set(links.map((l) => l.quotationId));
  const now = Date.now();
  return quotes.map((q) => {
    const order = q.orderId ? (omap.get(q.orderId) ?? null) : null;
    const mine = actions.filter((a) => a.shareLink.quotationId === q.id);
    const pick = (t: string) => {
      const a = mine.find((x) => x.actionType === t);
      return a ? { name: a.actorName, comment: a.comment, at: a.createdAt } : null;
    };
    const step = quoteStep(q, order);
    const paid = order ? Math.round(order.paidAmount * 100) / 100 : 0;
    return {
      id: q.id,
      quoteNumber: q.quoteNumber,
      status: q.status,
      step,
      currency: q.currency,
      items: q.items as QuoteLine[],
      subtotal: q.subtotal,
      taxRatePct: q.taxRatePct,
      taxAmount: q.taxAmount,
      grandTotal: q.grandTotal,
      validUntil: q.validUntil,
      /** Past its validity date while still waiting on the customer. */
      isExpired: ['DRAFT', 'SENT'].includes(q.status) && !!q.validUntil && q.validUntil.getTime() < now - DAY,
      notes: q.notes,
      sentAt: q.sentAt,
      decidedAt: q.decidedAt,
      rejectReason: q.rejectReason,
      createdAt: q.createdAt,
      createdByName: q.createdByName,
      documentId: q.documentId,
      customer: q.customerId
        ? (cmap.get(q.customerId) ?? {
            id: q.customerId,
            name: 'Customer',
            phone: null,
            email: null,
          })
        : null,
      opportunity: {
        id: q.opportunity.id,
        title: q.opportunity.title,
        owner: q.opportunity.ownerUserName,
        stage: q.opportunity.stage.name,
      },
      hasShareLink: linked.has(q.id),
      online: {
        viewedAt: pick('VIEWED')?.at ?? null,
        accepted: pick('ACCEPTED'),
        rejected: pick('REJECTED'),
        changeRequest: pick('CHANGE_REQUESTED'),
      },
      order: order
        ? {
            id: order.id,
            orderNumber: order.orderNumber,
            status: order.status,
            paymentStatus: order.paymentStatus,
            paidAmount: paid,
            grandTotal: order.grandTotal,
            balance: Math.max(0, Math.round((order.grandTotal - paid) * 100) / 100),
            invoiceDocumentId: order.invoiceDocumentId,
            createdAt: order.createdAt,
          }
        : null,
      /** What the person should do next, in words. */
      canEdit: ['DRAFT', 'SENT'].includes(q.status) && !q.orderId,
      canSell: step === 'DRAFT' || step === 'SENT' || step === 'WAITING',
    };
  });
}

export type QuotationView = Awaited<ReturnType<typeof loadQuotationViews>>[number];

export async function stepCounts(companyId: string) {
  const views = await loadQuotationViews(companyId, { createdAt: { gte: new Date(Date.now() - 365 * DAY) } }, 2000);
  const counts: Record<QuoteStep, number> = {
    DRAFT: 0,
    SENT: 0,
    WAITING: 0,
    SOLD: 0,
    CLOSED: 0,
  };
  for (const v of views) counts[v.step]++;
  return counts;
}

export type DepositInput = {
  amount: number;
  method: (typeof PAYMENT_METHODS)[number];
  reference?: string | null;
  /** The Cash / Bank account the money went into (e.g. 10120 ACLEDA). */
  ledgerAccountCode?: string | null;
};

/**
 * Turns a quotation into its sales order, or finishes it:
 *  - no order yet → make it (PENDING when `confirm` is false, e.g. the customer accepted online; else CONFIRMED,
 *    which deducts stock and, with `generateInvoice`, issues the invoice);
 *  - a PENDING order already made from it and `confirm` → confirm that order;
 *  - then take the deposit (or full payment), if given.
 * Works on DRAFT/SENT quotations and on ones the customer accepted on the link (ACCEPTED, no order yet).
 */
export async function makeSaleFromQuotation(params: {
  companyId: string;
  companyRole: CompanyRole | null;
  isPlatformAdmin: boolean;
  quotationId: string;
  actor: Actor;
  confirm: boolean;
  generateInvoice: boolean;
  /** Take the items out of stock when the sale is confirmed (default); false leaves them for delivery. */
  cutStock?: boolean;
  /** Warehouse the stock comes from. Empty = each product's default warehouse. */
  warehouseId?: string | null;
  deposit?: DepositInput | null;
  idempotencyKey?: string | null;
  source: 'STAFF' | 'CUSTOMER_LINK';
}) {
  const { companyId, actor } = params;
  const q = await prisma.crmQuotation.findFirst({
    where: { id: params.quotationId, companyId },
    include: { opportunity: true },
  });
  if (!q) throw notFound('Quotation');

  let created = false;
  let confirmedNow = false;
  let orderId = q.orderId;

  if (orderId) {
    const existing = await prisma.salesOrder.findFirst({
      where: { id: orderId, companyId },
      select: { status: true },
    });
    if (!existing) throw new HttpError(409, 'The sales order made from this quotation is missing.');
    if (existing.status === 'CANCELLED')
      throw new HttpError(409, 'The sales order made from this quotation was cancelled. Use "Revise" to make a new quotation and sell again.');
  } else {
    if (q.status === 'ACCEPTING') throw new HttpError(409, 'This quotation is being sold right now. Refresh in a moment.');
    if (!['DRAFT', 'SENT', 'ACCEPTED'].includes(q.status))
      throw new HttpError(409, `This quotation is ${q.status.toLowerCase()}. Use "Revise" to make a new one.`);
    // ACCEPTED (no order) = the customer accepted on the link, which already checked the validity date.
    if (q.status !== 'ACCEPTED' && q.validUntil && q.validUntil.getTime() < Date.now() - DAY) {
      throw new HttpError(409, 'This quotation has expired. Use "Revise" to make a new one with current prices.');
    }
    if (!q.customerId) throw new HttpError(400, 'Link a customer before selling.');
    const customer = await prisma.customer.findFirst({
      where: { id: q.customerId, companyId },
    });
    if (!customer) throw new HttpError(400, 'Customer not found');

    const claimed = await prisma.crmQuotation.updateMany({
      where: { id: q.id, companyId, status: q.status, orderId: null },
      data: { status: 'ACCEPTING' },
    });
    if (claimed.count !== 1) {
      const again = await prisma.crmQuotation.findUniqueOrThrow({
        where: { id: q.id },
      });
      if (!again.orderId) throw new HttpError(409, 'This quotation is being sold right now. Refresh in a moment.');
      orderId = again.orderId;
    } else {
      const lead = q.opportunity.leadId
        ? await prisma.crmLead.findFirst({
            where: { id: q.opportunity.leadId, companyId },
          })
        : null;
      const src = q.opportunity.source ?? lead?.source ?? 'MANUAL';
      const channel = src === 'FACEBOOK' || src === 'MESSENGER' ? 'FACEBOOK' : src === 'SMART_FORM' ? 'SMART_FORM' : 'CRM';
      let order;
      try {
        order = await createSalesOrder({
          companyId,
          companyRole: params.companyRole,
          isPlatformAdmin: params.isPlatformAdmin,
          actor,
          idempotencyKey: `quote:${q.id}`,
          input: {
            customerId: customer.id,
            customerName: customer.name,
            customerPhone: customer.phone,
            customerAddress: customer.address,
            channel,
            currency: q.currency === 'KHR' ? 'KHR' : 'USD',
            discountAmount: 0,
            taxRatePct: q.taxRatePct,
            confirmImmediately: params.confirm,
            generateInvoice: params.confirm && params.generateInvoice,
            cutStock: params.cutStock,
            warehouseId: params.warehouseId ?? null,
            notes: `From quotation ${q.quoteNumber}${params.source === 'CUSTOMER_LINK' ? ' (customer accepted online)' : ''}`,
            items: (q.items as QuoteLine[]).map((i) => ({
              productId: i.productId ?? null,
              productName: i.name,
              quantity: i.quantity,
              unitPrice: i.unitPrice,
            })),
          },
        });
      } catch (e) {
        const prior = await prisma.salesOrder.findFirst({
          where: { companyId, idempotencyKey: `quote:${q.id}` },
          include: { items: true, payments: true },
        });
        const duplicate = (e as { code?: string })?.code === 'P2002';
        if (!prior) {
          await prisma.crmQuotation.update({
            where: { id: q.id },
            data: { status: q.status },
          });
          throw e;
        }
        if (!duplicate) {
          // The order was saved but a later step (stock, invoice) failed: keep the order linked, and say what went wrong
          // instead of carrying on as if the sale were complete.
          await prisma.crmQuotation.update({
            where: { id: q.id },
            data: { status: 'ACCEPTED', orderId: prior.id, decidedAt: q.decidedAt ?? new Date() },
          });
          const msg = e instanceof Error ? e.message : String(e);
          throw new HttpError(409, `Order ${prior.orderNumber} was saved, but it is not finished: ${msg} Open the order to finish it.`);
        }
        // An earlier try already made this quotation's order: link it instead.
        order = prior;
      }
      created = true;
      confirmedNow = order.status === 'CONFIRMED' && params.confirm;
      orderId = order.id;

      const stages = await listStages(companyId);
      const won = stages.find((s) => s.kind === 'WON');
      const now = new Date();
      await prisma.$transaction([
        prisma.crmQuotation.update({
          where: { id: q.id },
          data: {
            status: 'ACCEPTED',
            orderId: order.id,
            decidedAt: q.decidedAt ?? now,
          },
        }),
        prisma.crmQuotation.updateMany({
          where: {
            companyId,
            opportunityId: q.opportunityId,
            id: { not: q.id },
            status: { in: ['DRAFT', 'SENT'] },
          },
          data: { status: 'EXPIRED', decidedAt: now },
        }),
        prisma.crmOpportunity.update({
          where: { id: q.opportunityId },
          data: {
            orderId: order.id,
            ...(won
              ? {
                  stageId: won.id,
                  probabilityPct: won.probabilityPct,
                  wonAt: now,
                  lostAt: null,
                  lossReason: null,
                }
              : {}),
          },
        }),
      ]);
      await logActivity({
        companyId,
        type: 'ORDER',
        opportunityId: q.opportunityId,
        customerId: customer.id,
        leadId: lead?.id ?? null,
        body:
          params.source === 'CUSTOMER_LINK'
            ? `Customer accepted quotation ${q.quoteNumber} online → pending sales order ${order.orderNumber} (confirm it to deduct stock and invoice).`
            : `Quotation ${q.quoteNumber} accepted → sales order ${order.orderNumber}${params.confirm ? '' : ' (pending)'}.`,
        meta: { orderId: order.id, quotationId: q.id },
        actor: params.source === 'CUSTOMER_LINK' ? null : actor,
      });
      if (lead?.conversationId) await markWon(lead.conversationId, order.id).catch(() => {});
    }
  }

  // Confirm a pending order made earlier (e.g. by the customer's online acceptance).
  let current = await prisma.salesOrder.findFirstOrThrow({
    where: { id: orderId!, companyId },
  });
  if (params.confirm && current.status === 'PENDING') {
    // Stock comes out on confirm: check it first, so a shortage leaves the order pending (not half-confirmed).
    const cutStock = params.cutStock !== false;
    const lines = await prisma.salesOrderItem.findMany({ where: { orderId: current.id }, select: { productId: true, quantity: true, fulfilledQty: true, unitCost: true } });
    if (cutStock) await assertEnoughStockForOrder(companyId, lines, current);
    await prisma.salesOrder.update({
      where: { id: current.id },
      data: {
        status: 'CONFIRMED',
        sellerId: current.sellerId ?? actor.id,
        sellerName: current.sellerName ?? actor.name,
      },
    });
    if (cutStock) await deductOrderStockIdempotent(companyId, current.id, actor.id, actor.name);
    if (params.generateInvoice) await issueInvoiceFromSalesOrder(companyId, current.id, actor.id, actor.name);
    confirmedNow = true;
    await logActivity({
      companyId,
      type: 'ORDER',
      opportunityId: q.opportunityId,
      customerId: q.customerId,
      body: `Sales order ${current.orderNumber} confirmed from quotation ${q.quoteNumber}.`,
      meta: { orderId: current.id, quotationId: q.id },
      actor,
    });
    current = await prisma.salesOrder.findFirstOrThrow({
      where: { id: current.id, companyId },
    });
  }

  let receiptDocumentId: string | null = null;
  let payment: { id: string; amount: number } | null = null;
  if (params.deposit && params.deposit.amount > 0) {
    const repeat = params.idempotencyKey
      ? await prisma.commercePayment.findFirst({ where: { companyId, idempotencyKey: `quote-pay:${params.idempotencyKey}` }, select: { id: true } })
      : null;
    const owed = Math.round((current.grandTotal - current.paidAmount) * 100) / 100;
    if (!repeat && params.deposit.amount > owed + 0.01) {
      throw new HttpError(400, owed <= 0 ? 'This order is already paid in full.' : `That is more than what is owed (${owed.toFixed(2)} ${current.currency}).`);
    }
    const isFull = params.deposit.amount + 0.01 >= owed;
    const res = await recordOrderPayment({
      companyId,
      orderId: current.id,
      amount: Math.round(params.deposit.amount * 100) / 100,
      method: params.deposit.method,
      reference: params.deposit.reference ?? null,
      ledgerAccountCode: params.deposit.ledgerAccountCode ?? null,
      notes: `${isFull ? 'Payment' : 'Deposit'} for quotation ${q.quoteNumber}`,
      idempotencyKey: params.idempotencyKey ? `quote-pay:${params.idempotencyKey}` : null,
      actor,
    });
    receiptDocumentId = res.receiptDocumentId;
    payment = { id: res.payment.id, amount: res.payment.amount };
  }

  const order = await prisma.salesOrder.findFirstOrThrow({
    where: { id: current.id, companyId },
    include: { items: true, payments: true },
  });
  const quotation = await prisma.crmQuotation.findUniqueOrThrow({
    where: { id: q.id },
  });
  return {
    order,
    quotation,
    created,
    confirmed: confirmedNow,
    payment,
    receiptDocumentId,
  };
}

/** Called after the customer taps Accept on the share link: make the pending order now, never failing their answer. */
export async function pendingOrderForOnlineAcceptance(companyId: string, quotationId: string, signerName: string) {
  const q = await prisma.crmQuotation.findFirst({
    where: { id: quotationId, companyId },
    select: {
      id: true,
      quoteNumber: true,
      createdById: true,
      createdByName: true,
      opportunityId: true,
      customerId: true,
      grandTotal: true,
      currency: true,
    },
  });
  if (!q) return null;
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { createdById: true },
  });
  const actorId = q.createdById ?? company?.createdById;
  if (!actorId) return null;
  try {
    const r = await makeSaleFromQuotation({
      companyId,
      companyRole: null,
      isPlatformAdmin: false,
      quotationId,
      actor: { id: actorId, name: q.createdByName ?? 'Quotation' },
      confirm: false,
      generateInvoice: false,
      source: 'CUSTOMER_LINK',
    });
    void emitNotification({
      companyId,
      category: 'SALE',
      title: `${q.quoteNumber} accepted: confirm order ${r.order.orderNumber}`,
      titleKm: `${q.quoteNumber} បានយល់ព្រម៖ បញ្ជាក់ការបញ្ជាទិញ ${r.order.orderNumber}`,
      body: `${signerName} accepted online (${q.grandTotal.toFixed(2)} ${q.currency}). Open Quotations → Waiting for sale.`,
      bodyKm: `${signerName} បានយល់ព្រមតាមអនឡាញ (${q.grandTotal.toFixed(2)} ${q.currency})។`,
      link: '/app/commerce?tab=quotations',
      entityType: 'sales_order',
      entityId: r.order.id,
    }).catch(() => {});
    return r.order;
  } catch (e) {
    await logActivity({
      companyId,
      type: 'SYSTEM',
      opportunityId: q.opportunityId,
      customerId: q.customerId,
      body: `Customer accepted ${q.quoteNumber} online, but the pending order could not be made: ${e instanceof Error ? e.message : String(e)}. Use "Make the sale" in Quotations.`,
      meta: { quotationId },
    }).catch(() => {});
    return null;
  }
}

/** The quotation as a Document Studio document (PDF, share link); made once, refreshed on `regenerate` or a new template. */
export async function issueQuotationDocument(params: {
  companyId: string;
  quotationId: string;
  actor: Actor;
  templateId?: string | null;
  regenerate?: boolean;
}) {
  const { companyId, actor } = params;
  const q = await prisma.crmQuotation.findFirst({
    where: { id: params.quotationId, companyId },
  });
  if (!q) throw notFound('Quotation');
  if (q.documentId && !params.templateId && !params.regenerate) {
    const existing = await prisma.generatedDocument.findFirst({
      where: { id: q.documentId, companyId },
    });
    if (existing) return { document: existing, created: false };
  }
  await ensureWorkspaceDocumentPresets(companyId, actor.id);
  const [explicitTpl, defaultQuoteTpl, fallbackInvTpl, comp, salesBranding, customer, setting] = await Promise.all([
    params.templateId
      ? prisma.documentTemplate.findFirst({
          where: { id: params.templateId, companyId },
        })
      : null,
    prisma.documentTemplate.findFirst({
      where: { companyId, docType: 'QUOTATION', status: 'PUBLISHED' },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.documentTemplate.findFirst({
      where: { companyId, docType: 'INVOICE', status: 'PUBLISHED' },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.company.findUnique({
      where: { id: companyId },
      select: {
        name: true,
        displayName: true,
        taxIdentifier: true,
        phone: true,
        address: true,
      },
    }),
    prisma.salesStoreBranding.findUnique({ where: { companyId } }),
    q.customerId ? prisma.customer.findFirst({ where: { id: q.customerId, companyId } }) : null,
    prisma.documentStudioSetting.findUnique({ where: { companyId } }),
  ]);
  const tpl = explicitTpl ?? defaultQuoteTpl ?? fallbackInvTpl;
  if (!tpl) throw new HttpError(404, 'No published Quotation template found in Document Studio.');

  const money = (n: number) => `${q.currency === 'KHR' ? 'KHR ' : '$'}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const items = (q.items as QuoteLine[]).map((i) => ({
    name: i.name,
    quantity: i.quantity,
    unit_price: money(i.unitPrice),
    total: money(i.lineTotal ?? i.quantity * i.unitPrice),
  }));

  const layout = JSON.parse(JSON.stringify(tpl.layout ?? {})) as {
    blocks?: {
      type: string;
      title?: string;
      fields?: { label: string; value: string }[];
      qrValue?: string;
      signatures?: string[];
    }[];
  };
  // Only rewrite header/grid when falling back to an INVOICE template; native QUOTATION templates keep their design.
  if (tpl.docType !== 'QUOTATION') {
    layout.blocks = (layout.blocks ?? [])
      .filter((b) => b.type !== 'QR_CODE')
      .map((b) => {
        if (b.type === 'HEADER') return { ...b, title: 'QUOTATION / សម្រង់តម្លៃ' };
        if (b.type === 'KEY_VALUE_GRID') {
          return {
            ...b,
            title: 'Quotation & Customer Details',
            fields: [
              {
                label: 'Quotation No / លេខសម្រង់តម្លៃ',
                value: '{{invoice.number}}',
              },
              { label: 'Date / កាលបរិច្ឆេទ', value: '{{invoice.date}}' },
              { label: 'Customer / អតិថិជន', value: '{{customer.name}}' },
              { label: 'Phone / ទូរស័ព្ទ', value: '{{customer.phone}}' },
              { label: 'Address / អាសយដ្ឋាន', value: '{{customer.address}}' },
              {
                label: 'Valid until / សុពលភាពដល់',
                value: '{{invoice.due_date}}',
              },
            ],
          };
        }
        if (b.type === 'SIGNATURE_ROW')
          return {
            ...b,
            signatures: ['Prepared By / អ្នករៀបចំ', 'Accepted By / អ្នកយល់ព្រម'],
          };
        return b;
      });
  }

  const snapshotData = {
    company: {
      name: salesBranding?.brandName || comp?.displayName || comp?.name || 'Workspace',
      tin: comp?.taxIdentifier || 'Not Set',
      phone: salesBranding?.contactPhone || comp?.phone || '',
      address: comp?.address || '',
      currency: q.currency,
      exchangeRateKhr: setting?.exchangeRateKhr ?? 4100,
    },
    customer: {
      name: customer?.name ?? '',
      phone: customer?.phone ?? '',
      address: customer?.address ?? '',
    },
    invoice: {
      number: q.quoteNumber,
      date: q.createdAt.toISOString().slice(0, 10),
      due_date: q.validUntil ? q.validUntil.toISOString().slice(0, 10) : '',
      total: money(q.grandTotal),
      currency: q.currency,
      discount_label: '',
      hide_discount: true,
    },
    items,
  } as P.InputJsonValue;

  const doc = await prisma.generatedDocument.upsert({
    where: {
      companyId_idempotencyKey: {
        companyId,
        idempotencyKey: `crm-quote:${q.id}`,
      },
    },
    update: {
      templateId: tpl.id,
      templateVersion: tpl.currentVersion,
      paperSize: tpl.paperSize,
      orientation: tpl.orientation,
      language: tpl.language,
      // Edited quotations: the totals and dates follow the quotation.
      subtotal: q.subtotal,
      taxAmount: q.taxAmount,
      totalAmount: q.grandTotal,
      dueDate: q.validUntil,
      counterpartyName: customer?.name ?? null,
      snapshotData,
      snapshotLayout: layout as P.InputJsonValue,
      snapshotBranding: tpl.branding as P.InputJsonValue,
    },
    create: {
      companyId,
      templateId: tpl.id,
      templateVersion: tpl.currentVersion,
      documentNumber: q.quoteNumber,
      docType: 'QUOTATION',
      title: `Quotation ${q.quoteNumber}`,
      status: 'ISSUED',
      paymentStatus: 'NOT_APPLICABLE',
      paperSize: tpl.paperSize,
      orientation: tpl.orientation,
      language: tpl.language,
      currency: q.currency,
      subtotal: q.subtotal,
      taxAmount: q.taxAmount,
      totalAmount: q.grandTotal,
      counterpartyName: customer?.name ?? null,
      sourceType: 'CRM_QUOTATION',
      sourceId: q.id,
      idempotencyKey: `crm-quote:${q.id}`,
      dueDate: q.validUntil,
      snapshotData,
      snapshotLayout: layout as P.InputJsonValue,
      snapshotBranding: tpl.branding as P.InputJsonValue,
      createdById: actor.id,
      createdByName: actor.name,
      issuedAt: new Date(),
    },
  });
  if (q.documentId !== doc.id)
    await prisma.crmQuotation.update({
      where: { id: q.id },
      data: { documentId: doc.id },
    });
  return { document: doc, created: !q.documentId };
}
