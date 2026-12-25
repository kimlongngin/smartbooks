import { Router } from 'express';
import { z } from 'zod';
import { prisma, ah, parse, HttpError, audit, notFound } from '../lib/core';
import { isAdmin } from '../middleware/auth';
import { assertCompanyRole, resolveActiveCompany } from '../middleware/company';
import { logActivity } from '../lib/crmEngine';
import { renderDocumentPdfBuffer } from '../lib/documentStudioEngine';
import { createDocumentShareLink } from '../lib/documentShareService';
import { PAYMENT_METHODS } from '../lib/posCheckoutService';
import {
  QUOTE_STEPS,
  createQuotation,
  issueQuotationDocument,
  loadQuotationViews,
  makeSaleFromQuotation,
  openOpportunityForQuote,
  reviseQuotation,
  stepCounts,
  updateQuotation,
} from '../lib/quotationService';

/**
 * Quotations tab of Sales & Commerce (web and phone). Mounted under /commerce behind the sales_commerce module guard
 * (READ for GET, WRITE otherwise). Quotations are the same records Smart CRM shows on its opportunities.
 */
export const quotationsRouter = Router();

const line = z.object({
  productId: z.string().uuid().optional().nullable(),
  name: z.string().trim().min(1).max(160),
  quantity: z.number().int().min(1).max(100000),
  unitPrice: z.number().min(0).max(1e9),
});
const optStr = (max: number) => z.string().trim().max(max).optional().nullable();
const isoDate = z.coerce.date().optional().nullable();

async function companyOf(req: Parameters<typeof resolveActiveCompany>[0]) {
  return (await resolveActiveCompany(req, { required: true }))!;
}
const actorOf = (req: { user?: { id: string; name: string } }) => ({
  id: req.user!.id,
  name: req.user!.name,
});

async function viewOf(companyId: string, id: string) {
  const [v] = await loadQuotationViews(companyId, { id }, 1);
  if (!v) throw notFound('Quotation');
  return v;
}

quotationsRouter.get(
  '/quotations',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const q = parse(
      z.object({
        step: z.enum(QUOTE_STEPS).optional(),
        q: z.string().trim().max(120).optional(),
        customerId: z.string().uuid().optional(),
      }),
      req.query,
    );
    const search = q.q?.trim();
    const customerIds = search
      ? (
          await prisma.customer.findMany({
            where: {
              companyId: company.id,
              OR: [{ name: { contains: search, mode: 'insensitive' } }, { phone: { contains: search } }],
            },
            select: { id: true },
            take: 200,
          })
        ).map((c) => c.id)
      : [];
    const where = {
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(search
        ? {
            OR: [
              {
                quoteNumber: { contains: search, mode: 'insensitive' as const },
              },
              ...(customerIds.length ? [{ customerId: { in: customerIds } }] : []),
            ],
          }
        : {}),
    };
    const [views, counts] = await Promise.all([loadQuotationViews(company.id, where, 500), stepCounts(company.id)]);
    const items = q.step ? views.filter((v) => v.step === q.step) : views;
    const waitingValue = views.filter((v) => v.step === 'WAITING').reduce((s, v) => s + v.grandTotal, 0);
    const sentValue = views.filter((v) => v.step === 'SENT').reduce((s, v) => s + v.grandTotal, 0);
    res.json({
      items,
      counts,
      totals: {
        waiting: Math.round(waitingValue * 100) / 100,
        sent: Math.round(sentValue * 100) / 100,
      },
    });
  }),
);

quotationsRouter.get(
  '/quotations/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const quotation = await viewOf(company.id, req.params.id);
    const [payments, activities] = await Promise.all([
      quotation.order
        ? prisma.commercePayment.findMany({
            where: { companyId: company.id, orderId: quotation.order.id },
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              amount: true,
              method: true,
              reference: true,
              status: true,
              createdAt: true,
              receiptDocumentId: true,
            },
          })
        : [],
      prisma.crmActivity.findMany({
        where: {
          companyId: company.id,
          opportunityId: quotation.opportunity.id,
          type: { in: ['QUOTATION', 'ORDER', 'SYSTEM'] },
        },
        orderBy: { occurredAt: 'desc' },
        take: 30,
        select: {
          id: true,
          type: true,
          body: true,
          actorName: true,
          occurredAt: true,
        },
      }),
    ]);
    res.json({ quotation, payments, activities });
  }),
);

/** New quotation straight for a customer (an opportunity is opened for it unless one is given). */
quotationsRouter.post(
  '/quotations',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(
      z.object({
        customerId: z.string().uuid(),
        opportunityId: z.string().uuid().optional().nullable(),
        title: optStr(200),
        currency: z.enum(['USD', 'KHR']).default('USD'),
        items: z.array(line).min(1).max(100),
        taxRatePct: z.number().min(0).max(50).default(10),
        validUntil: isoDate,
        notes: optStr(1000),
        markSent: z.boolean().default(false),
      }),
      req.body,
    );
    const actor = actorOf(req);
    let opportunityId: string;
    let currency: string = body.currency;
    if (body.opportunityId) {
      const opp = await prisma.crmOpportunity.findFirst({
        where: { id: body.opportunityId, companyId: company.id },
        include: { stage: true },
      });
      if (!opp) throw notFound('Opportunity');
      if (opp.stage.kind !== 'OPEN') throw new HttpError(409, 'Quotations can only be made for open opportunities.');
      if (opp.customerId !== body.customerId) throw new HttpError(400, 'That opportunity belongs to another customer.');
      opportunityId = opp.id;
      currency = opp.currency;
    } else {
      opportunityId = (
        await openOpportunityForQuote({
          companyId: company.id,
          customerId: body.customerId,
          title: body.title,
          currency: body.currency,
          actor,
        })
      ).id;
    }
    const q = await createQuotation({
      companyId: company.id,
      opportunityId,
      customerId: body.customerId,
      currency,
      items: body.items,
      taxRatePct: body.taxRatePct,
      validUntil: body.validUntil ?? null,
      notes: body.notes ?? null,
      actor,
    });
    if (body.markSent)
      await prisma.crmQuotation.update({
        where: { id: q.id },
        data: { status: 'SENT', sentAt: new Date() },
      });
    await audit(req, 'quotation.create', 'crm_quotation', q.id, {
      companyId: company.id,
      quoteNumber: q.quoteNumber,
    });
    res.status(201).json({ quotation: await viewOf(company.id, q.id) });
  }),
);

quotationsRouter.patch(
  '/quotations/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(
      z.object({
        items: z.array(line).min(1).max(100).optional(),
        taxRatePct: z.number().min(0).max(50).optional(),
        validUntil: isoDate,
        notes: optStr(1000),
      }),
      req.body,
    );
    await updateQuotation({
      companyId: company.id,
      quotationId: req.params.id,
      ...body,
      actor: actorOf(req),
    });
    res.json({ quotation: await viewOf(company.id, req.params.id) });
  }),
);

quotationsRouter.post(
  '/quotations/:id/send',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const q = await prisma.crmQuotation.findFirst({
      where: { id: req.params.id, companyId: company.id },
    });
    if (!q) throw notFound('Quotation');
    if (q.status === 'DRAFT') {
      await prisma.crmQuotation.update({
        where: { id: q.id },
        data: { status: 'SENT', sentAt: new Date() },
      });
      await logActivity({
        companyId: company.id,
        type: 'QUOTATION',
        opportunityId: q.opportunityId,
        customerId: q.customerId,
        body: `Quotation ${q.quoteNumber} sent.`,
        actor: actorOf(req),
      });
    } else if (q.status !== 'SENT') {
      throw new HttpError(409, `This quotation is ${q.status.toLowerCase()}.`);
    }
    res.json({ quotation: await viewOf(company.id, q.id) });
  }),
);

quotationsRouter.post(
  '/quotations/:id/reject',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(z.object({ reason: optStr(400) }), req.body ?? {});
    const q = await prisma.crmQuotation.findFirst({
      where: { id: req.params.id, companyId: company.id },
    });
    if (!q) throw notFound('Quotation');
    if (q.orderId) throw new HttpError(409, 'This quotation was sold. Cancel the sales order instead.');
    if (!['DRAFT', 'SENT', 'ACCEPTED'].includes(q.status)) throw new HttpError(409, `This quotation is ${q.status.toLowerCase()}.`);
    await prisma.crmQuotation.update({
      where: { id: q.id },
      data: {
        status: 'REJECTED',
        decidedAt: new Date(),
        rejectReason: body.reason ?? null,
      },
    });
    await logActivity({
      companyId: company.id,
      type: 'QUOTATION',
      opportunityId: q.opportunityId,
      customerId: q.customerId,
      body: `Quotation ${q.quoteNumber} rejected${body.reason ? `: ${body.reason}` : ''}.`,
      actor: actorOf(req),
    });
    res.json({ quotation: await viewOf(company.id, q.id) });
  }),
);

/** The customer wants changes: a new draft copy to edit; the old one is closed. */
quotationsRouter.post(
  '/quotations/:id/revise',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const q = await reviseQuotation({
      companyId: company.id,
      quotationId: req.params.id,
      actor: actorOf(req),
    });
    res.status(201).json({ quotation: await viewOf(company.id, q.id) });
  }),
);

/**
 * Make the sale: create the order (or confirm the pending one the customer's online acceptance made), optionally
 * issue the invoice, and take a deposit or full payment. Repeating it with the same idempotencyKey changes nothing.
 */
quotationsRouter.post(
  '/quotations/:id/sell',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(
      z.object({
        confirm: z.boolean().default(true),
        generateInvoice: z.boolean().default(true),
        cutStock: z.boolean().optional(),
        warehouseId: z.string().uuid().optional().nullable(),
        deposit: z
          .object({
            type: z.enum(['PERCENT', 'AMOUNT', 'FULL']).default('AMOUNT'),
            value: z.number().min(0).default(0),
            method: z.enum(PAYMENT_METHODS).default('CASH'),
            reference: optStr(120),
            ledgerAccountCode: z.string().trim().max(20).optional().nullable(),
          })
          .optional()
          .nullable(),
        idempotencyKey: z.string().trim().min(8).max(120),
      }),
      req.body,
    );
    const q = await prisma.crmQuotation.findFirst({
      where: { id: req.params.id, companyId: company.id },
      select: { id: true, grandTotal: true, orderId: true },
    });
    if (!q) throw notFound('Quotation');
    // The amount is worked out against what is still owed on the order (or the quotation total before one exists).
    let deposit = null;
    const wantsPayment = !!body.deposit && (body.deposit.type !== 'AMOUNT' || body.deposit.value > 0);
    if (wantsPayment) {
      const order = q.orderId
        ? await prisma.salesOrder.findFirst({
            where: { id: q.orderId, companyId: company.id },
            select: { grandTotal: true, paidAmount: true },
          })
        : null;
      const total = order?.grandTotal ?? q.grandTotal;
      const owed = Math.max(0, Math.round((total - (order?.paidAmount ?? 0)) * 100) / 100);
      const d = body.deposit!;
      if (d.type === 'PERCENT' && (d.value <= 0 || d.value > 100)) throw new HttpError(400, 'Deposit % must be between 1 and 100.');
      const amount = d.type === 'FULL' ? owed : d.type === 'PERCENT' ? Math.round(total * d.value) / 100 : d.value;
      // A repeat of a payment already taken (same key) is answered with that payment, even once fully paid.
      const prior = await prisma.commercePayment.findFirst({
        where: { companyId: company.id, idempotencyKey: `quote-pay:${body.idempotencyKey}` },
        select: { amount: true },
      });
      if (prior) deposit = { amount: prior.amount, method: d.method, reference: d.reference ?? null, ledgerAccountCode: d.ledgerAccountCode ?? null };
      else if (owed <= 0) throw new HttpError(400, 'This order is already paid in full.');
      else if (amount > 0) deposit = { amount: Math.min(amount, owed), method: d.method, reference: d.reference ?? null, ledgerAccountCode: d.ledgerAccountCode ?? null };
    }
    const r = await makeSaleFromQuotation({
      companyId: company.id,
      companyRole: company.role,
      isPlatformAdmin: isAdmin(req),
      quotationId: q.id,
      actor: actorOf(req),
      confirm: body.confirm,
      generateInvoice: body.generateInvoice,
      cutStock: body.cutStock,
      warehouseId: body.warehouseId ?? null,
      deposit,
      idempotencyKey: body.idempotencyKey,
      source: 'STAFF',
    });
    if (r.created || r.confirmed || r.payment) {
      await audit(req, 'quotation.sell', 'crm_quotation', q.id, {
        companyId: company.id,
        orderId: r.order.id,
        orderNumber: r.order.orderNumber,
        deposit: r.payment?.amount ?? 0,
      });
    }
    res.status(r.created ? 201 : 200).json({
      quotation: await viewOf(company.id, q.id),
      order: {
        id: r.order.id,
        orderNumber: r.order.orderNumber,
        status: r.order.status,
        paymentStatus: r.order.paymentStatus,
        paidAmount: r.order.paidAmount,
        grandTotal: r.order.grandTotal,
        invoiceDocumentId: r.order.invoiceDocumentId,
      },
      created: r.created,
      confirmed: r.confirmed,
      payment: r.payment,
      receiptDocumentId: r.receiptDocumentId,
    });
  }),
);

/** The quotation PDF (made from the company's Quotation template the first time). */
quotationsRouter.get(
  '/quotations/:id/pdf',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const { document } = await issueQuotationDocument({
      companyId: company.id,
      quotationId: req.params.id,
      actor: actorOf(req),
    });
    const pdf = await renderDocumentPdfBuffer(document, 'modern');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${document.documentNumber}.pdf"`);
    res.send(pdf);
  }),
);

/** A link the customer opens to see, accept, reject or ask for changes (a draft is marked as sent first). */
quotationsRouter.post(
  '/quotations/:id/share-link',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(
      z.object({
        expiresInDays: z.number().int().min(1).max(365).optional().nullable(),
        renew: z.boolean().default(false),
      }),
      req.body ?? {},
    );
    const q = await prisma.crmQuotation.findFirst({
      where: { id: req.params.id, companyId: company.id },
    });
    if (!q) throw notFound('Quotation');
    if (q.status === 'DRAFT') {
      await prisma.crmQuotation.update({
        where: { id: q.id },
        data: { status: 'SENT', sentAt: new Date() },
      });
      await logActivity({
        companyId: company.id,
        type: 'QUOTATION',
        opportunityId: q.opportunityId,
        customerId: q.customerId,
        body: `Quotation ${q.quoteNumber} sent (share link).`,
        actor: actorOf(req),
      });
    }
    // The customer page shows the PDF: make sure it exists with the current prices.
    await issueQuotationDocument({
      companyId: company.id,
      quotationId: q.id,
      actor: actorOf(req),
    });
    const created = await createDocumentShareLink({
      req,
      companyId: company.id,
      quotationId: q.id,
      expiresInDays: body.expiresInDays ?? (q.validUntil ? Math.max(1, Math.ceil((q.validUntil.getTime() - Date.now()) / 86_400_000) + 7) : 30),
      allowPdfDownload: true,
      allowCustomerActions: true,
      revokeExisting: body.renew,
      actor: actorOf(req),
    });
    res.status(201).json({
      shareUrl: created.shareUrl,
      expiresAt: created.link.expiresAt,
      quotation: await viewOf(company.id, q.id),
    });
  }),
);
