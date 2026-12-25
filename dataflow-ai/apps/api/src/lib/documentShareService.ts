import { createHash, randomBytes } from 'node:crypto';
import type { Request } from 'express';
import { prisma, HttpError, notFound, audit } from './core';
import { resolvePaymentQr, publicWebUrl, type PaymentQr } from './payLinks';
import { renderDocumentPdfBuffer } from './documentStudioEngine';
import { emitNotification } from './notificationsEngine';
import { assertModuleEntitlement } from './entitlements';
import { pendingOrderForOnlineAcceptance } from './quotationService';

export type ShareTargetType = 'QUOTATION' | 'INVOICE';

const SHAREABLE_DOC_STATUSES = new Set(['ISSUED', 'APPROVED', 'DELIVERED']);
const INVOICE_DOC_TYPES = new Set(['INVOICE', 'TAX_INVOICE', 'PROFORMA_INVOICE', 'RECEIPT']);
const QUOTATION_DOC_TYPES = new Set(['QUOTATION', 'PROPOSAL']);

export function hashSecret(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function hashIp(ip: string | undefined | null): string | null {
  if (!ip) return null;
  return createHash('sha256').update(`nexora-ip:${ip}`).digest('hex').slice(0, 24);
}

export function generateShareToken(): {
  rawToken: string;
  tokenHash: string;
  tokenPrefix: string;
} {
  const rawToken = `doc_${randomBytes(32).toString('base64url')}`;
  return {
    rawToken,
    tokenHash: hashSecret(rawToken),
    tokenPrefix: rawToken.slice(0, 12),
  };
}

export function computeDocumentIntegrityHash(payload: {
  number: string;
  status: string;
  totalAmount: number;
  taxAmount: number;
  discountAmount: number;
  currency: string;
  items: unknown;
  dueDate?: string | null;
  validUntil?: string | null;
}): string {
  const canonical = {
    number: payload.number,
    totalAmount: Number(payload.totalAmount || 0),
    taxAmount: Number(payload.taxAmount || 0),
    discountAmount: Number(payload.discountAmount || 0),
    currency: payload.currency,
    items: payload.items ?? [],
    dueDate: payload.dueDate ?? null,
    validUntil: payload.validUntil ?? null,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 32);
}

export function buildPublicShareUrl(targetType: ShareTargetType, rawToken: string): string {
  const segment = targetType === 'QUOTATION' ? 'quote' : 'invoice';
  return `${publicWebUrl()}/share/${segment}/${rawToken}`;
}

/** Write a distinct, non-accounting CRM timeline event when a customerId or opportunityId is linked. */
export async function recordShareCrmActivity(params: {
  companyId: string;
  customerId?: string | null;
  opportunityId?: string | null;
  eventKind:
    | 'DOCUMENT_LINK_CREATED'
    | 'DOCUMENT_LINK_REVOKED'
    | 'DOCUMENT_VIEWED'
    | 'QUOTATION_ACCEPTED'
    | 'QUOTATION_REJECTED'
    | 'QUOTATION_CHANGE_REQUESTED'
    | 'INVOICE_PAYMENT_VERIFIED';
  body: string;
  meta?: Record<string, unknown>;
  actorId?: string | null;
  actorName?: string | null;
}) {
  if (!params.customerId && !params.opportunityId) return;
  const crmType =
    params.eventKind === 'QUOTATION_ACCEPTED' || params.eventKind === 'QUOTATION_REJECTED' || params.eventKind === 'QUOTATION_CHANGE_REQUESTED'
      ? 'QUOTATION'
      : params.eventKind === 'INVOICE_PAYMENT_VERIFIED'
        ? 'ORDER'
        : 'SYSTEM';
  await prisma.crmActivity
    .create({
      data: {
        companyId: params.companyId,
        type: crmType,
        customerId: params.customerId ?? null,
        opportunityId: params.opportunityId ?? null,
        body: params.body,
        meta: { eventKind: params.eventKind, ...(params.meta ?? {}) } as object,
        actorId: params.actorId ?? null,
        actorName: params.actorName ?? 'Customer (Public Link)',
      },
    })
    .catch(() => {
      /* never fail share operations on optional CRM timeline logging */
    });
}

/** Resolve company-specific customer payment instructions (NEVER uses AutoBooks platform subscription accounts). */
export async function resolveCompanyPaymentInstructions(
  companyId: string,
  refNumber: string,
  currency: string,
  outstandingAmount: number,
  companyName: string,
) {
  const [branding, methods] = await Promise.all([
    prisma.salesStoreBranding.findUnique({ where: { companyId } }),
    prisma.companyPaymentMethod.findMany({
      where: { companyId, isActive: true },
      orderBy: [{ isDefaultForInvoices: 'desc' }, { isPrimary: 'desc' }, { sortOrder: 'asc' }],
    }),
  ]);

  let qr: PaymentQr = { mode: 'NONE' };
  if (outstandingAmount > 0) {
    qr = await resolvePaymentQr({ companyId, orderNumber: refNumber, currency }, outstandingAmount, companyName, 24 * 60 * 60 * 1000);
    if (qr.mode === 'NONE' && branding?.qrImageUrl) {
      qr = {
        mode: 'STATIC_QR',
        staticQrUrl: branding.qrImageUrl,
        staticQrPath: null,
        accountName: branding.accountName || companyName,
        bank: branding.bankName || 'KHQR / Bank Transfer',
      };
    }
  }

  const bankAccounts = methods
    .filter((m) => m.methodType === 'BANK_TRANSFER' || m.methodType === 'BAKONG_KHQR')
    .map((m) => ({
      id: m.id,
      methodType: m.methodType,
      providerName: m.providerName,
      accountDisplayName: m.accountDisplayName,
      accountOwnerName: m.accountOwnerName,
      maskedAccountRef: m.maskedAccountRef,
      currency: m.currency,
      staticQrUrl: m.staticQrUrl,
      notes: m.notes,
    }));

  return {
    qr:
      qr.mode === 'DYNAMIC_KHQR'
        ? {
            mode: qr.mode,
            khqrPayload: qr.khqrPayload,
            expiresAt: qr.expiresAt.toISOString(),
            accountName: qr.accountName,
            bank: qr.bank,
          }
        : qr.mode === 'STATIC_QR'
          ? {
              mode: qr.mode,
              staticQrUrl: qr.staticQrUrl,
              accountName: qr.accountName,
              bank: qr.bank,
            }
          : { mode: 'NONE' as const },
    bankAccounts,
    paymentNote: branding?.paymentNote ?? null,
    bankName: branding?.bankName ?? null,
    accountName: branding?.accountName ?? null,
  };
}

/** Resolve company branding + sales contact info for public document pages. */
export async function resolvePublicCompanyProfile(companyId: string) {
  const [company, branding, storeBranding] = await Promise.all([
    prisma.company.findUnique({
      where: { id: companyId },
      select: {
        id: true,
        name: true,
        displayName: true,
        logoUrl: true,
        taxIdentifier: true,
        phone: true,
        email: true,
        website: true,
        address: true,
        city: true,
        province: true,
        country: true,
      },
    }),
    prisma.companyBranding.findUnique({ where: { companyId } }),
    prisma.salesStoreBranding.findUnique({ where: { companyId } }),
  ]);
  if (!company) throw notFound('Company');
  const fullAddress = [company.address, company.city, company.province, company.country].filter((v): v is string => Boolean(v && v.trim())).join(', ') || null;
  return {
    name: storeBranding?.brandName || company.displayName || company.name,
    nameKm: storeBranding?.brandNameKm || branding?.nameKm || null,
    logoUrl: storeBranding?.logoUrl || company.logoUrl || branding?.altLogoUrl || null,
    primaryColor: branding?.primaryColor || '#2563eb',
    taxIdentifier: company.taxIdentifier || null,
    phone: storeBranding?.contactPhone || company.phone || null,
    email: storeBranding?.contactEmail || company.email || null,
    website: storeBranding?.websiteUrl || company.website || null,
    address: fullAddress,
    contactName: storeBranding?.contactName || null,
    socials: {
      telegramContactUrl: storeBranding?.telegramContactUrl || null,
      facebookPageUrl: storeBranding?.facebookPageUrl || null,
      messengerUrl: storeBranding?.messengerUrl || null,
      whatsappUrl: storeBranding?.whatsappUrl || null,
    },
  };
}

/** Normalize line items from GeneratedDocument.snapshotData or CrmQuotation.items. */
function extractSnapshotItems(snapshotData: Record<string, unknown>): {
  name: string;
  description?: string | null;
  qty: number;
  unitPrice: number;
  discount?: number;
  lineTotal: number;
}[] {
  const raw = snapshotData.items ?? snapshotData.lineItems ?? snapshotData.lines;
  if (!Array.isArray(raw)) return [];
  return raw.map((it: Record<string, unknown>) => {
    const qty = Number(it.qty ?? it.quantity ?? 1) || 1;
    const unitPrice = Number(it.unitPrice ?? it.price ?? it.rate ?? 0) || 0;
    const discount = Number(it.discount ?? it.discountAmount ?? 0) || 0;
    const lineTotal = Number(it.lineTotal ?? it.total ?? it.amount ?? Math.max(0, qty * unitPrice - discount)) || 0;
    return {
      name: String(it.name ?? it.description ?? it.item ?? it.productName ?? 'Item'),
      description: it.sku ? `SKU: ${String(it.sku)}` : typeof it.note === 'string' ? it.note : null,
      qty,
      unitPrice,
      discount,
      lineTotal,
    };
  });
}

/** Resolve target entity (GeneratedDocument or CrmQuotation) and validate it is shareable. */
export async function createDocumentShareLink(params: {
  req: Request;
  companyId: string;
  documentId?: string | null;
  quotationId?: string | null;
  expiresInDays?: number | null;
  allowPdfDownload?: boolean;
  allowCustomerActions?: boolean;
  revokeExisting?: boolean;
  actor: { id: string; name: string };
}) {
  if (!params.documentId && !params.quotationId) {
    throw new HttpError(400, 'Provide either documentId or quotationId');
  }

  let targetType: ShareTargetType;
  let documentId: string | null = null;
  let quotationId: string | null = null;
  let salesOrderId: string | null = null;
  let customerId: string | null = null;
  let opportunityId: string | null = null;
  let documentVersion = 1;
  let documentHash = '';
  let docNumber = '';
  let fallbackOtpRecipient: string | null = null;

  if (params.quotationId) {
    // Quotations are made in CRM or in Sales & Commerce (Quotations tab): either plan may share them.
    await assertModuleEntitlement(params.companyId, 'crm', 'WRITE').catch(() => assertModuleEntitlement(params.companyId, 'sales_commerce', 'WRITE'));
    const q = await prisma.crmQuotation.findFirst({
      where: { id: params.quotationId, companyId: params.companyId },
      include: { opportunity: { select: { id: true, customerId: true } } },
    });
    if (!q) throw notFound('Quotation');
    if (q.status === 'DRAFT') {
      throw new HttpError(409, 'Only sent or issued quotations can be shared with customers. Mark the quotation as Sent or issue its document first.');
    }
    if (q.status === 'EXPIRED') {
      throw new HttpError(409, 'Expired quotations cannot be shared. Create a revised quotation first.');
    }
    targetType = 'QUOTATION';
    quotationId = q.id;
    documentId = q.documentId ?? null;
    customerId = q.customerId ?? q.opportunity?.customerId ?? null;
    opportunityId = q.opportunityId;
    docNumber = q.quoteNumber;

    if (documentId) {
      const linkedDoc = await prisma.generatedDocument.findFirst({
        where: { id: documentId, companyId: params.companyId },
      });
      if (linkedDoc && ['VOIDED', 'SUPERSEDED'].includes(linkedDoc.status)) {
        throw new HttpError(409, 'This quotation document has been voided or superseded and cannot be shared.');
      }
      documentVersion = linkedDoc?.templateVersion ?? 1;
    }

    documentHash = computeDocumentIntegrityHash({
      number: q.quoteNumber,
      status: q.status,
      totalAmount: q.grandTotal,
      taxAmount: q.taxAmount,
      discountAmount: 0,
      currency: q.currency,
      items: q.items,
      validUntil: q.validUntil?.toISOString() ?? null,
    });

    if (customerId) {
      const cust = await prisma.customer.findFirst({
        where: { id: customerId, companyId: params.companyId },
        select: { email: true, phone: true },
      });
      fallbackOtpRecipient = cust?.email || cust?.phone || null;
    }
  } else {
    const doc = await prisma.generatedDocument.findFirst({
      where: { id: params.documentId!, companyId: params.companyId },
    });
    if (!doc) throw notFound('Document');
    if (!SHAREABLE_DOC_STATUSES.has(doc.status)) {
      throw new HttpError(409, `Only issued or approved documents can be shared (current status: ${doc.status}). Please issue this document first.`);
    }

    if (QUOTATION_DOC_TYPES.has(doc.docType)) {
      targetType = 'QUOTATION';
    } else if (INVOICE_DOC_TYPES.has(doc.docType)) {
      targetType = 'INVOICE';
    } else {
      throw new HttpError(400, `Document type ${doc.docType} is not supported for customer quotation/invoice sharing.`);
    }

    documentId = doc.id;
    documentVersion = doc.templateVersion;
    docNumber = doc.documentNumber;

    // Link CRM quotation if this document was issued from one
    const linkedQuote = await prisma.crmQuotation.findFirst({
      where: { companyId: params.companyId, documentId: doc.id },
      select: { id: true, customerId: true, opportunityId: true },
    });
    if (linkedQuote) {
      quotationId = linkedQuote.id;
      customerId = linkedQuote.customerId;
      opportunityId = linkedQuote.opportunityId;
    }

    // Link SalesOrder if this invoice belongs to one (for live verified payment status!)
    const linkedOrder = await prisma.salesOrder.findFirst({
      where: { companyId: params.companyId, invoiceDocumentId: doc.id },
      select: { id: true, customerId: true, customerPhone: true },
    });
    if (linkedOrder) {
      salesOrderId = linkedOrder.id;
      customerId = customerId ?? linkedOrder.customerId;
      fallbackOtpRecipient = fallbackOtpRecipient ?? linkedOrder.customerPhone;
    }

    const snap = (doc.snapshotData && typeof doc.snapshotData === 'object' ? doc.snapshotData : {}) as Record<string, unknown>;
    if (!fallbackOtpRecipient) {
      const cEmail = typeof snap.customerEmail === 'string' ? snap.customerEmail : null;
      const cPhone = typeof snap.customerPhone === 'string' ? snap.customerPhone : null;
      fallbackOtpRecipient = cEmail || cPhone || null;
    }

    documentHash = computeDocumentIntegrityHash({
      number: doc.documentNumber,
      status: doc.status,
      totalAmount: doc.totalAmount,
      taxAmount: doc.taxAmount,
      discountAmount: doc.discountAmount,
      currency: doc.currency,
      items: extractSnapshotItems(snap),
      dueDate: doc.dueDate?.toISOString() ?? null,
    });
  }

  // Optionally revoke previous active links (e.g. on Regenerate)
  if (params.revokeExisting) {
    await prisma.documentShareLink.updateMany({
      where: {
        companyId: params.companyId,
        status: 'ACTIVE',
        ...(documentId ? { documentId } : {}),
        ...(quotationId && !documentId ? { quotationId } : {}),
      },
      data: {
        status: 'REVOKED',
        revokedAt: new Date(),
        revokedById: params.actor.id,
        revokedByName: params.actor.name,
        revokeReason: 'Regenerated link',
      },
    });
  }

  const { rawToken, tokenHash, tokenPrefix } = generateShareToken();
  const expiresAt =
    params.expiresInDays && params.expiresInDays > 0
      ? new Date(Date.now() + params.expiresInDays * 24 * 60 * 60 * 1000)
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // default 30 days

  const link = await prisma.documentShareLink.create({
    data: {
      companyId: params.companyId,
      targetType,
      documentId,
      quotationId,
      salesOrderId,
      customerId,
      opportunityId,
      documentVersion,
      documentHash,
      tokenHash,
      tokenPrefix,
      status: 'ACTIVE',
      allowPdfDownload: params.allowPdfDownload ?? true,
      allowCustomerActions: targetType === 'QUOTATION' ? (params.allowCustomerActions ?? true) : false,
      requireOtp: false,
      otpRecipient: null,
      expiresAt,
      createdById: params.actor.id,
      createdByName: params.actor.name,
    },
  });

  await recordShareCrmActivity({
    companyId: params.companyId,
    customerId,
    opportunityId,
    eventKind: 'DOCUMENT_LINK_CREATED',
    body: `Shared ${targetType === 'QUOTATION' ? 'quotation' : 'invoice'} ${docNumber} via secure customer link (${tokenPrefix}…).`,
    meta: {
      shareLinkId: link.id,
      documentId,
      quotationId,
      targetType,
      expiresAt: expiresAt.toISOString(),
    },
    actorId: params.actor.id,
    actorName: params.actor.name,
  });

  await audit(params.req, 'document_share.create', 'document_share_link', link.id, {
    companyId: params.companyId,
    targetType,
    documentId,
    quotationId,
    tokenPrefix,
    allowPdfDownload: link.allowPdfDownload,
    requireOtp: link.requireOtp,
    expiresAt: expiresAt.toISOString(),
  });

  return {
    link: sanitizeLinkForStaff(link),
    shareUrl: buildPublicShareUrl(targetType, rawToken),
    token: rawToken, // returned ONLY once at creation
  };
}

export function sanitizeLinkForStaff<
  T extends {
    tokenHash?: string;
    otpCodeHash?: string | null;
  },
>(link: T) {
  const { tokenHash: _th, otpCodeHash: _oh, ...safe } = link;
  return safe;
}

/** Validate a public token and return the active DocumentShareLink (or throw a secure HTTP error). */
export async function resolveAndValidateShareToken(rawToken: string) {
  if (!rawToken || rawToken.length < 20 || rawToken.length > 120) {
    throw new HttpError(404, 'This document link is invalid or no longer available.');
  }
  const tokenHash = hashSecret(rawToken);
  const link = await prisma.documentShareLink.findUnique({
    where: { tokenHash },
    include: {
      document: true,
      actions: { orderBy: { createdAt: 'desc' }, take: 25 },
    },
  });

  if (!link) {
    throw new HttpError(404, 'This document link is invalid or no longer available.');
  }
  if (link.status === 'REVOKED' || link.revokedAt) {
    throw new HttpError(410, 'This document link has been revoked by the sender.');
  }
  if (link.status === 'EXPIRED' || (link.expiresAt && link.expiresAt.getTime() < Date.now())) {
    if (link.status !== 'EXPIRED') {
      await prisma.documentShareLink.update({ where: { id: link.id }, data: { status: 'EXPIRED' } }).catch(() => {});
    }
    throw new HttpError(410, 'This document link has expired. Please request a new link from the sender.');
  }

  // Check if underlying GeneratedDocument was voided or superseded
  if (link.document && ['VOIDED', 'SUPERSEDED'].includes(link.document.status)) {
    throw new HttpError(410, 'This document has been voided or replaced by a newer version.');
  }

  return link;
}

/** Build the complete, sanitized customer-facing payload for a validated share link. */
export async function buildPublicDocumentPayload(
  link: Awaited<ReturnType<typeof resolveAndValidateShareToken>>,
  req: Request,
  opts?: { recordView?: boolean },
) {
  const company = await resolvePublicCompanyProfile(link.companyId);

  const [quotation, salesOrder, customer] = await Promise.all([
    link.quotationId
      ? prisma.crmQuotation.findFirst({
          where: { id: link.quotationId, companyId: link.companyId },
        })
      : null,
    link.salesOrderId
      ? prisma.salesOrder.findFirst({
          where: { id: link.salesOrderId, companyId: link.companyId },
          include: {
            payments: {
              where: { status: { in: ['RECORDED', 'VERIFIED'] } },
              orderBy: { createdAt: 'desc' },
            },
          },
        })
      : null,
    link.customerId
      ? prisma.customer.findFirst({
          where: { id: link.customerId, companyId: link.companyId },
          select: { name: true, phone: true, email: true, address: true },
        })
      : null,
  ]);

  const doc = link.document;
  const snap = (doc?.snapshotData && typeof doc.snapshotData === 'object' ? doc.snapshotData : {}) as Record<string, unknown>;

  let docNumber = doc?.documentNumber || quotation?.quoteNumber || 'DOC';
  let title = doc?.title || (link.targetType === 'QUOTATION' ? `Quotation ${docNumber}` : `Invoice ${docNumber}`);
  let status = quotation?.status || doc?.status || 'ISSUED';
  let currency = doc?.currency || quotation?.currency || salesOrder?.currency || 'USD';
  let subtotal = doc?.subtotal ?? quotation?.subtotal ?? 0;
  let discountAmount = doc?.discountAmount ?? 0;
  let taxAmount = doc?.taxAmount ?? quotation?.taxAmount ?? 0;
  let totalAmount = doc?.totalAmount ?? quotation?.grandTotal ?? 0;
  let issuedAt =
    doc?.issuedAt?.toISOString() ?? quotation?.sentAt?.toISOString() ?? doc?.createdAt?.toISOString() ?? quotation?.createdAt?.toISOString() ?? null;
  let dueDate = doc?.dueDate?.toISOString() ?? null;
  let validUntil = quotation?.validUntil?.toISOString() ?? (typeof snap.validUntil === 'string' ? snap.validUntil : null);
  let termsAndConditions =
    (typeof snap.terms === 'string' && snap.terms) ||
    (typeof snap.termsAndConditions === 'string' && snap.termsAndConditions) ||
    (typeof snap.notes === 'string' && snap.notes) ||
    quotation?.notes ||
    null;

  const items = doc
    ? extractSnapshotItems(snap)
    : Array.isArray(quotation?.items)
      ? (quotation!.items as Record<string, unknown>[]).map((it) => {
          const qty = Number(it.qty ?? it.quantity ?? 1) || 1;
          const unitPrice = Number(it.unitPrice ?? it.price ?? 0) || 0;
          return {
            name: String(it.name ?? it.description ?? 'Item'),
            description: typeof it.sku === 'string' ? `SKU: ${it.sku}` : null,
            qty,
            unitPrice,
            discount: Number(it.discount ?? 0) || 0,
            lineTotal: Number(it.lineTotal ?? qty * unitPrice) || 0,
          };
        })
      : [];

  // Detect if the underlying document version/totals changed after sharing
  // A quotation link is fingerprinted from the quotation itself when made (createDocumentShareLink): compare like
  // with like, not with the PDF copy (its items are stored differently and it has a due date), which always differed.
  const currentHash =
    quotation && link.targetType === 'QUOTATION'
      ? computeDocumentIntegrityHash({
          number: quotation.quoteNumber,
          status: quotation.status,
          totalAmount: quotation.grandTotal,
          taxAmount: quotation.taxAmount,
          discountAmount: 0,
          currency: quotation.currency,
          items: quotation.items,
          validUntil: quotation.validUntil?.toISOString() ?? null,
        })
      : computeDocumentIntegrityHash({
          number: docNumber,
          status: doc ? doc.status : (quotation?.status ?? 'ISSUED'),
          totalAmount,
          taxAmount,
          discountAmount,
          currency,
          items: doc ? items : (quotation?.items ?? items),
          dueDate,
          validUntil,
        });
  const versionChanged = Boolean(link.documentHash && currentHash !== link.documentHash);

  // Verified payment calculation (strictly from server-reconciled records, never customer self-claim)
  let verifiedPaidAmount = doc?.paidAmount ?? 0;
  if (salesOrder) {
    verifiedPaidAmount = Math.max(verifiedPaidAmount, salesOrder.paidAmount ?? 0);
  }
  verifiedPaidAmount = Math.min(totalAmount, Math.max(0, Number(verifiedPaidAmount.toFixed(2))));
  const outstandingBalance = Math.max(0, Number((totalAmount - verifiedPaidAmount).toFixed(2)));
  const paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID' = totalAmount > 0 && outstandingBalance <= 0.005 ? 'PAID' : verifiedPaidAmount > 0 ? 'PARTIAL' : 'UNPAID';

  const paymentInstructions =
    link.targetType === 'INVOICE' ? await resolveCompanyPaymentInstructions(link.companyId, docNumber, currency, outstandingBalance, company.name) : null;

  const verifiedPayments = salesOrder
    ? salesOrder.payments.map((p) => ({
        id: p.id,
        amount: p.amount,
        currency: p.currency,
        method: p.method,
        reference: p.reference,
        paidAt: p.createdAt.toISOString(),
      }))
    : [];

  // Latest customer quotation response (if any)
  const customerDecision = link.actions.find((a) => ['ACCEPTED', 'REJECTED'].includes(a.actionType)) ?? null;
  const changeRequests = link.actions
    .filter((a) => a.actionType === 'CHANGE_REQUESTED')
    .map((a) => ({
      id: a.id,
      actorName: a.actorName,
      comment: a.comment,
      createdAt: a.createdAt.toISOString(),
    }));

  // Record view (debounced: at most 1 VIEWED action + CRM activity per 15 minutes per link so page reloads don't spam)
  if (opts?.recordView) {
    const fifteenMinAgo = new Date(Date.now() - 15 * 60 * 1000);
    const shouldLogDetailed = !link.lastViewedAt || link.lastViewedAt < fifteenMinAgo;
    await prisma.documentShareLink
      .update({
        where: { id: link.id },
        data: { viewCount: { increment: 1 }, lastViewedAt: new Date() },
      })
      .catch(() => {});

    if (shouldLogDetailed) {
      await prisma.documentShareAction
        .create({
          data: {
            companyId: link.companyId,
            shareLinkId: link.id,
            actionType: 'VIEWED',
            documentVersion: link.documentVersion,
            evidenceMeta: {
              ipHash: hashIp(req.ip),
              userAgent: (req.get('user-agent') || '').slice(0, 200),
            },
          },
        })
        .catch(() => {});
      await recordShareCrmActivity({
        companyId: link.companyId,
        customerId: link.customerId,
        opportunityId: link.opportunityId,
        eventKind: 'DOCUMENT_VIEWED',
        body: `Customer viewed ${link.targetType === 'QUOTATION' ? 'quotation' : 'invoice'} ${docNumber}.`,
        meta: {
          shareLinkId: link.id,
          documentId: link.documentId,
          quotationId: link.quotationId,
          viewCount: link.viewCount + 1,
        },
      });
    }
  }

  return {
    targetType: link.targetType as ShareTargetType,
    allowPdfDownload: link.allowPdfDownload,
    allowCustomerActions: link.allowCustomerActions,
    expiresAt: link.expiresAt?.toISOString() ?? null,
    documentVersion: link.documentVersion,
    versionChanged,
    company,
    customer: {
      name: doc?.counterpartyName || customer?.name || (typeof snap.customerName === 'string' ? snap.customerName : null),
      phone: customer?.phone || (typeof snap.customerPhone === 'string' ? snap.customerPhone : null),
      email: customer?.email || (typeof snap.customerEmail === 'string' ? snap.customerEmail : null),
      address: customer?.address || (typeof snap.customerAddress === 'string' ? snap.customerAddress : null),
    },
    document: {
      number: docNumber,
      title,
      docType: doc?.docType || link.targetType,
      status,
      currency,
      subtotal,
      discountAmount,
      taxAmount,
      totalAmount,
      issuedAt,
      dueDate,
      validUntil,
      termsAndConditions,
      items,
      verifiedPaidAmount,
      outstandingBalance,
      paymentStatus,
      verifiedPayments,
      paymentInstructions,
    },
    customerDecision: customerDecision
      ? {
          actionType: customerDecision.actionType,
          actorName: customerDecision.actorName,
          comment: customerDecision.comment,
          documentVersion: customerDecision.documentVersion,
          createdAt: customerDecision.createdAt.toISOString(),
        }
      : null,
    changeRequests,
  };
}

/** Handle customer quotation actions: ACCEPT, REJECT, or REQUEST_CHANGES. Never auto-accepted on view. */
export async function respondToSharedQuotation(
  rawToken: string,
  req: Request,
  body: {
    action: 'ACCEPT' | 'REJECT' | 'REQUEST_CHANGES';
    signerName: string;
    signerEmail?: string | null;
    signerPhone?: string | null;
    comment?: string | null;
    idempotencyKey?: string | null;
  },
) {
  const link = await resolveAndValidateShareToken(rawToken);
  if (link.targetType !== 'QUOTATION') {
    throw new HttpError(400, 'Customer approval actions are only available for quotations.');
  }
  if (!link.allowCustomerActions) {
    throw new HttpError(403, 'Customer actions are disabled for this quotation link.');
  }

  // Check if underlying quotation/document was modified after link creation
  const payload = await buildPublicDocumentPayload(link, req, {
    recordView: false,
  });
  if ('versionChanged' in payload && payload.versionChanged) {
    throw new HttpError(409, 'This quotation was modified after the link was shared. Please ask the sender for an updated link.');
  }

  // Check validity period on ACCEPT
  const docSummary = 'document' in payload && payload.document ? payload.document : null;
  if (body.action === 'ACCEPT' && docSummary?.validUntil) {
    const validTs = new Date(docSummary.validUntil).getTime();
    if (!Number.isNaN(validTs) && validTs < Date.now() - 86_400_000) {
      throw new HttpError(409, 'This quotation validity period has expired. Please request a revised quotation.');
    }
  }

  // Idempotency check
  if (body.idempotencyKey) {
    const existingByKey = await prisma.documentShareAction.findFirst({
      where: { shareLinkId: link.id, idempotencyKey: body.idempotencyKey },
    });
    if (existingByKey) {
      return { action: existingByKey, duplicate: true };
    }
  }

  // Duplicate acceptance/rejection guard
  const existingDecision = await prisma.documentShareAction.findFirst({
    where: {
      shareLinkId: link.id,
      actionType: { in: ['ACCEPTED', 'REJECTED'] },
    },
    orderBy: { createdAt: 'desc' },
  });

  const actionType = body.action === 'ACCEPT' ? 'ACCEPTED' : body.action === 'REJECT' ? 'REJECTED' : 'CHANGE_REQUESTED';

  if (existingDecision) {
    if (existingDecision.actionType === actionType) {
      return { action: existingDecision, duplicate: true };
    }
    if (actionType === 'ACCEPTED' || actionType === 'REJECTED') {
      throw new HttpError(409, `This quotation has already been ${existingDecision.actionType.toLowerCase()}.`);
    }
  }

  const docNumber = docSummary?.number ?? link.tokenPrefix;
  const recorded = await prisma.documentShareAction.create({
    data: {
      companyId: link.companyId,
      shareLinkId: link.id,
      actionType,
      documentVersion: link.documentVersion,
      actorName: body.signerName.trim(),
      actorEmail: body.signerEmail?.trim() || null,
      actorPhone: body.signerPhone?.trim() || null,
      comment: body.comment?.trim() || null,
      idempotencyKey: body.idempotencyKey?.trim() || null,
      evidenceMeta: {
        ipHash: hashIp(req.ip),
        userAgent: (req.get('user-agent') || '').slice(0, 200),
        documentHash: link.documentHash,
        otpVerified: Boolean(link.otpVerifiedAt),
        recordedAt: new Date().toISOString(),
      },
    },
  });

  // Update CrmQuotation status if linked (never modifies accounting or auto-posts invoices)
  if (link.quotationId && (actionType === 'ACCEPTED' || actionType === 'REJECTED')) {
    await prisma.crmQuotation
      .updateMany({
        where: {
          id: link.quotationId,
          companyId: link.companyId,
          status: { in: ['SENT', 'DRAFT'] },
        },
        data: {
          status: actionType,
          decidedAt: new Date(),
          ...(actionType === 'REJECTED' && body.comment ? { rejectReason: body.comment.trim().slice(0, 400) } : {}),
        },
      })
      .catch(() => {});
  }
  // Accepted online → a pending sales order straight away (staff confirm it: stock and invoice only then).
  let pendingOrderNumber: string | null = null;
  if (link.quotationId && actionType === 'ACCEPTED') {
    const order = await pendingOrderForOnlineAcceptance(link.companyId, link.quotationId, body.signerName.trim());
    pendingOrderNumber = order?.orderNumber ?? null;
  }

  const crmEventKind = actionType === 'ACCEPTED' ? 'QUOTATION_ACCEPTED' : actionType === 'REJECTED' ? 'QUOTATION_REJECTED' : 'QUOTATION_CHANGE_REQUESTED';

  const summaryMsg =
    actionType === 'ACCEPTED'
      ? `Customer ${body.signerName.trim()} accepted quotation ${docNumber} via public link.`
      : actionType === 'REJECTED'
        ? `Customer ${body.signerName.trim()} declined quotation ${docNumber}${body.comment ? `: "${body.comment.trim()}"` : ''}.`
        : `Customer ${body.signerName.trim()} requested changes on quotation ${docNumber}${body.comment ? `: "${body.comment.trim()}"` : ''}.`;

  await recordShareCrmActivity({
    companyId: link.companyId,
    customerId: link.customerId,
    opportunityId: link.opportunityId,
    eventKind: crmEventKind,
    body: summaryMsg,
    meta: {
      shareLinkId: link.id,
      actionId: recorded.id,
      quotationId: link.quotationId,
      documentId: link.documentId,
      documentVersion: link.documentVersion,
      signerName: body.signerName.trim(),
    },
    actorName: body.signerName.trim(),
  });

  await emitNotification({
    companyId: link.companyId,
    category: 'SALE',
    title:
      actionType === 'ACCEPTED'
        ? `Quotation ${docNumber} Accepted`
        : actionType === 'REJECTED'
          ? `Quotation ${docNumber} Declined`
          : `Change Request on ${docNumber}`,
    body: summaryMsg,
    link: link.quotationId ? '/app/commerce?tab=quotations' : '/app/documents/studio',
    entityType: 'document_share_action',
    entityId: recorded.id,
  }).catch(() => {});

  return { action: recorded, duplicate: false, pendingOrderNumber };
}

/** Render authorized PDF buffer for a validated public share link using Document Studio's PDF engine. */
export async function renderAuthorizedSharedPdf(rawToken: string, req: Request): Promise<{ buffer: Buffer; filename: string }> {
  const link = await resolveAndValidateShareToken(rawToken);
  if (!link.allowPdfDownload) {
    throw new HttpError(403, 'PDF downloads are disabled for this shared link.');
  }

  const company = await resolvePublicCompanyProfile(link.companyId);
  let doc = link.document;

  const defaultBlocksFor = (isQuotation: boolean, notes?: string | null) => ({
    marginMm: 14,
    fontFamily: 'Kantumruy Pro, Inter, sans-serif',
    accentColor: company.primaryColor || '#2563eb',
    showPageNumbers: true,
    blocks: [
      {
        id: 'h1',
        type: 'HEADER',
        title: isQuotation ? 'QUOTATION / សម្រង់តម្លៃ' : 'INVOICE / វិក្កយបត្រ',
        content: '{{company.name}} · {{company.phone}} · {{company.address}}',
      },
      {
        id: 'kv1',
        type: 'KEY_VALUE_GRID',
        title: isQuotation ? 'Quotation & Customer Details' : 'Invoice & Customer Details',
        fields: [
          {
            label: isQuotation ? 'Quotation No / លេខសម្រង់តម្លៃ' : 'Invoice No / លេខវិក្កយបត្រ',
            value: '{{invoice.number}}',
          },
          { label: 'Date / កាលបរិច្ឆេទ', value: '{{invoice.date}}' },
          { label: 'Customer / អតិថិជន', value: '{{customer.name}}' },
          { label: 'Phone / ទូរស័ព្ទ', value: '{{customer.phone}}' },
          { label: 'Address / អាសយដ្ឋាន', value: '{{customer.address}}' },
          {
            label: isQuotation ? 'Valid Until / សុពលភាពដល់' : 'Due Date / ថ្ងៃផុតកំណត់',
            value: '{{invoice.due_date}}',
          },
        ],
      },
      {
        id: 'tbl1',
        type: 'ITEMS_TABLE',
        title: 'Items / មុខទំនិញ',
        columns: [
          { key: 'name', label: 'Description / ការពិពណ៌នា', align: 'left' },
          { key: 'quantity', label: 'Qty / ចំនួន', align: 'right' },
          { key: 'unit_price', label: 'Unit Price / តម្លៃឯកតា', align: 'right' },
          { key: 'total', label: 'Total / សរុប', align: 'right' },
        ],
      },
      { id: 'tot1', type: 'TOTALS_BOX', showKhrEquivalent: true },
      ...(notes
        ? [
            {
              id: 'note1',
              type: 'TEXT_BLOCK',
              title: 'Terms & Notes / លក្ខខណ្ឌ',
              content: notes,
            },
          ]
        : []),
      {
        id: 'sig1',
        type: 'SIGNATURE_ROW',
        signatures: isQuotation ? ['Prepared By / អ្នករៀបចំ', 'Accepted By / អ្នកយល់ព្រម'] : ['Prepared By / អ្នករៀបចំ', 'Customer / អតិថិជន'],
      },
    ],
  });

  // If sharing a CrmQuotation without a materialized GeneratedDocument, check if one was issued since sharing or build a full template-backed doc
  if (!doc && link.quotationId) {
    const q = await prisma.crmQuotation.findFirst({
      where: { id: link.quotationId, companyId: link.companyId },
    });
    if (!q) throw notFound('Quotation');
    if (q.documentId) {
      doc = await prisma.generatedDocument.findFirst({
        where: { id: q.documentId, companyId: link.companyId },
      });
    }
    if (!doc) {
      const [cust, quoteTpl, setting] = await Promise.all([
        link.customerId
          ? prisma.customer.findFirst({
              where: { id: link.customerId, companyId: link.companyId },
            })
          : null,
        prisma.documentTemplate.findFirst({
          where: {
            companyId: link.companyId,
            docType: 'QUOTATION',
            status: 'PUBLISHED',
          },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.documentStudioSetting.findUnique({
          where: { companyId: link.companyId },
        }),
      ]);
      const fmtMoney = (n: number) =>
        `${q.currency === 'KHR' ? 'KHR ' : '$'}${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const rawItems = Array.isArray(q.items) ? (q.items as Record<string, unknown>[]) : [];
      const items = rawItems.map((i) => {
        const qty = Number(i.quantity ?? i.qty ?? 1) || 1;
        const unitPrice = Number(i.unitPrice ?? i.price ?? 0) || 0;
        const lineTotal = Number(i.lineTotal ?? i.total ?? qty * unitPrice) || 0;
        return {
          name: String(i.name ?? i.description ?? 'Item'),
          quantity: qty,
          unit_price: fmtMoney(unitPrice),
          total: fmtMoney(lineTotal),
        };
      });
      const tplLayout =
        quoteTpl?.layout &&
        typeof quoteTpl.layout === 'object' &&
        Array.isArray((quoteTpl.layout as { blocks?: unknown[] }).blocks) &&
        (quoteTpl.layout as { blocks: unknown[] }).blocks.length > 0
          ? quoteTpl.layout
          : defaultBlocksFor(true, q.notes);

      doc = {
        id: q.id,
        companyId: q.companyId,
        templateId: quoteTpl?.id ?? null,
        templateVersion: quoteTpl?.currentVersion ?? 1,
        documentNumber: q.quoteNumber,
        docType: 'QUOTATION',
        title: `Quotation ${q.quoteNumber}`,
        status: q.status,
        paymentStatus: 'NOT_APPLICABLE',
        paperSize: quoteTpl?.paperSize ?? 'A4',
        orientation: quoteTpl?.orientation ?? 'PORTRAIT',
        language: quoteTpl?.language ?? 'bilingual',
        currency: q.currency,
        subtotal: q.subtotal,
        discountAmount: 0,
        taxAmount: q.taxAmount,
        totalAmount: q.grandTotal,
        paidAmount: 0,
        paymentMethod: null,
        paymentReference: null,
        counterpartyName: cust?.name ?? null,
        sourceType: 'CRM_QUOTATION',
        sourceId: q.id,
        idempotencyKey: null,
        snapshotData: {
          company: {
            name: company.name,
            tin: company.taxIdentifier || 'Not Set',
            phone: company.phone || '',
            address: company.address || '',
            currency: q.currency,
            exchangeRateKhr: setting?.exchangeRateKhr ?? 4100,
          },
          customer: {
            name: cust?.name ?? '',
            phone: cust?.phone ?? '',
            email: cust?.email ?? '',
            address: cust?.address ?? '',
          },
          invoice: {
            number: q.quoteNumber,
            date: (q.sentAt ?? q.createdAt).toISOString().slice(0, 10),
            due_date: q.validUntil ? q.validUntil.toISOString().slice(0, 10) : '',
            total: fmtMoney(q.grandTotal),
            currency: q.currency,
            discount_label: '',
            hide_discount: true,
          },
          items,
          notes: q.notes,
        },
        snapshotLayout: tplLayout,
        snapshotBranding: {
          companyName: company.name,
          companyNameKm: company.nameKm,
          logoUrl: company.logoUrl,
          phone: company.phone,
          email: company.email,
          address: company.address,
          primaryColor: company.primaryColor,
        },
        createdById: q.createdById,
        createdByName: q.createdByName,
        issuedAt: q.sentAt ?? q.createdAt,
        voidedAt: null,
        voidReason: null,
        dueDate: q.validUntil,
        createdAt: q.createdAt,
        updatedAt: q.updatedAt,
      };
    }
  }

  if (!doc) throw notFound('Document');

  // Guard against empty snapshotLayout & enrich with latest company branding/contact/logo so PDF always includes full company info
  const existingLayout = doc.snapshotLayout as { blocks?: unknown[] } | null;
  const existingSnapData = (doc.snapshotData && typeof doc.snapshotData === 'object' ? doc.snapshotData : {}) as Record<string, unknown>;
  const existingCompanySnap = (existingSnapData.company && typeof existingSnapData.company === 'object' ? existingSnapData.company : {}) as Record<
    string,
    unknown
  >;
  doc = {
    ...doc,
    snapshotLayout:
      !existingLayout || !Array.isArray(existingLayout.blocks) || existingLayout.blocks.length === 0
        ? defaultBlocksFor(link.targetType === 'QUOTATION')
        : doc.snapshotLayout,
    snapshotData: {
      ...existingSnapData,
      company: {
        ...existingCompanySnap,
        name: existingCompanySnap.name || company.name,
        nameKm: existingCompanySnap.nameKm || company.nameKm,
        tin: existingCompanySnap.tin || company.taxIdentifier || '',
        phone: existingCompanySnap.phone || company.phone || '',
        email: existingCompanySnap.email || company.email || '',
        website: existingCompanySnap.website || company.website || '',
        address: existingCompanySnap.address || company.address || '',
        contactName: existingCompanySnap.contactName || company.contactName || '',
        logoUrl: existingCompanySnap.logoUrl || company.logoUrl || null,
      },
    },
    snapshotBranding: {
      ...(doc.snapshotBranding && typeof doc.snapshotBranding === 'object' ? (doc.snapshotBranding as Record<string, unknown>) : {}),
      companyName: company.name,
      companyNameKm: company.nameKm,
      logoUrl: company.logoUrl,
      phone: company.phone,
      email: company.email,
      website: company.website,
      address: company.address,
      contactName: company.contactName,
      primaryColor: company.primaryColor,
    },
  };

  // Resolve company-specific payment QR for unpaid/partial invoices
  let payQr: { qrText?: string; imagePath?: string; title: string; lines: string[] } | undefined;
  if (link.targetType === 'INVOICE') {
    const outstanding = Math.max(0, Number((doc.totalAmount - doc.paidAmount).toFixed(2)));
    if (outstanding > 0) {
      const resolved = await resolvePaymentQr(
        {
          companyId: link.companyId,
          orderNumber: doc.documentNumber,
          currency: doc.currency,
        },
        outstanding,
        company.name,
        24 * 60 * 60 * 1000,
      );
      if (resolved.mode === 'DYNAMIC_KHQR') {
        payQr = {
          qrText: resolved.khqrPayload,
          title: `Scan to Pay (${resolved.bank})`,
          lines: [resolved.accountName, `Amount Due: ${doc.currency} ${outstanding.toFixed(2)}`],
        };
      } else if (resolved.mode === 'STATIC_QR' && resolved.staticQrPath) {
        payQr = {
          imagePath: resolved.staticQrPath,
          title: `Scan to Pay (${resolved.bank})`,
          lines: [resolved.accountName, `Amount Due: ${doc.currency} ${outstanding.toFixed(2)}`],
        };
      }
    }
  }

  const buffer = await renderDocumentPdfBuffer(doc, 'modern', { payQr });

  await prisma.documentShareLink
    .update({
      where: { id: link.id },
      data: { downloadCount: { increment: 1 }, lastDownloadedAt: new Date() },
    })
    .catch(() => {});

  await prisma.documentShareAction
    .create({
      data: {
        companyId: link.companyId,
        shareLinkId: link.id,
        actionType: 'PDF_DOWNLOADED',
        documentVersion: link.documentVersion,
        evidenceMeta: {
          ipHash: hashIp(req.ip),
          userAgent: (req.get('user-agent') || '').slice(0, 200),
        },
      },
    })
    .catch(() => {});

  if (link.documentId) {
    await prisma.documentPrintJob
      .create({
        data: {
          companyId: link.companyId,
          documentId: link.documentId,
          requestedBy: 'Customer (Public Link)',
          mode: 'PDF_EXPORT',
          paperSize: doc.paperSize,
          copies: 1,
          status: 'COMPLETED',
        },
      })
      .catch(() => {});
  }

  const safeFilename = `${doc.documentNumber.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf`;
  return { buffer, filename: safeFilename };
}
