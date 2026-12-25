import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { prisma, ah, parse, HttpError, notFound, audit } from '../lib/core';
import { requireAuth } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { assertModuleEntitlement } from '../lib/entitlements';
import {
  buildPublicDocumentPayload,
  createDocumentShareLink,
  recordShareCrmActivity,
  renderAuthorizedSharedPdf,
  resolveAndValidateShareToken,
  respondToSharedQuotation,
  sanitizeLinkForStaff,
} from '../lib/documentShareService';

// ───────────────────────── In-memory sliding-window rate limiter for public links ─────────────────────────
const rateBuckets = new Map<string, number[]>();

function publicRateLimit(bucketName: string, maxRequests: number, windowMs = 60_000) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${bucketName}:${req.ip || 'unknown'}`;
    const now = Date.now();
    const arr = (rateBuckets.get(key) ?? []).filter((ts) => now - ts < windowMs);
    if (arr.length >= maxRequests) {
      res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
      return next(new HttpError(429, 'Too many requests. Please wait a moment and try again.'));
    }
    arr.push(now);
    rateBuckets.set(key, arr);
    // Periodic cleanup to avoid unbounded map growth
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets.entries()) {
        if (v.every((ts) => now - ts >= windowMs)) rateBuckets.delete(k);
      }
    }
    next();
  };
}

/** Verify the company holds at least one entitlement that owns quotations or invoices. */
async function assertCanAccessDocumentShares(companyId: string, level: 'READ' | 'WRITE') {
  for (const mod of ['document_studio', 'sales_commerce', 'crm'] as const) {
    try {
      await assertModuleEntitlement(companyId, mod, level);
      return;
    } catch {
      /* try next entitled module */
    }
  }
  throw new HttpError(403, 'Your current subscription plan does not include document sharing.');
}

// ───────────────────────── Authenticated Staff Router (/api/v1/document-shares) ─────────────────────────

export const documentSharesRouter = Router();
documentSharesRouter.use(requireAuth);

/** List sharing history for a specific document, quotation, or CRM customer (strictly isolated by companyId). */
documentSharesRouter.get(
  '/',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await assertCanAccessDocumentShares(company!.id, 'READ');

    const documentId = typeof req.query.documentId === 'string' && req.query.documentId.trim() ? req.query.documentId.trim() : undefined;
    const quotationId = typeof req.query.quotationId === 'string' && req.query.quotationId.trim() ? req.query.quotationId.trim() : undefined;
    const customerId = typeof req.query.customerId === 'string' && req.query.customerId.trim() ? req.query.customerId.trim() : undefined;

    const links = await prisma.documentShareLink.findMany({
      where: {
        companyId: company!.id,
        ...(documentId ? { documentId } : {}),
        ...(quotationId ? { quotationId } : {}),
        ...(customerId ? { customerId } : {}),
      },
      include: {
        document: { select: { id: true, documentNumber: true, docType: true, status: true, totalAmount: true, currency: true } },
        actions: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json({
      links: links.map((l) => sanitizeLinkForStaff(l)),
    });
  }),
);

/** Create a new secure customer share link for an issued invoice or sent/issued quotation. */
documentSharesRouter.post(
  '/',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await assertCanAccessDocumentShares(company!.id, 'WRITE');

    const body = parse(
      z.object({
        documentId: z.string().uuid().optional().nullable(),
        quotationId: z.string().uuid().optional().nullable(),
        expiresInDays: z.number().int().min(1).max(365).optional().nullable(),
        allowPdfDownload: z.boolean().optional(),
        allowCustomerActions: z.boolean().optional(),
        revokeExisting: z.boolean().optional(),
      }),
      req.body ?? {},
    );

    const created = await createDocumentShareLink({
      req,
      companyId: company!.id,
      documentId: body.documentId,
      quotationId: body.quotationId,
      expiresInDays: body.expiresInDays,
      allowPdfDownload: body.allowPdfDownload,
      allowCustomerActions: body.allowCustomerActions,
      revokeExisting: body.revokeExisting,
      actor: { id: req.user!.id, name: req.user!.name },
    });

    res.status(201).json(created);
  }),
);

/** Update settings (PDF download toggle, customer actions, expiration) on an active share link. */
documentSharesRouter.patch(
  '/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await assertCanAccessDocumentShares(company!.id, 'WRITE');

    const existing = await prisma.documentShareLink.findFirst({
      where: { id: req.params.id, companyId: company!.id },
    });
    if (!existing) throw notFound('Share link');
    if (existing.status !== 'ACTIVE') {
      throw new HttpError(409, 'Only active share links can be updated.');
    }

    const body = parse(
      z.object({
        allowPdfDownload: z.boolean().optional(),
        allowCustomerActions: z.boolean().optional(),
        expiresInDays: z.number().int().min(1).max(365).optional(),
      }),
      req.body ?? {},
    );

    const updated = await prisma.documentShareLink.update({
      where: { id: existing.id },
      data: {
        ...(body.allowPdfDownload !== undefined ? { allowPdfDownload: body.allowPdfDownload } : {}),
        ...(body.allowCustomerActions !== undefined && existing.targetType === 'QUOTATION'
          ? { allowCustomerActions: body.allowCustomerActions }
          : {}),
        ...(body.expiresInDays !== undefined
          ? { expiresAt: new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000) }
          : {}),
      },
    });

    await audit(req, 'document_share.update', 'document_share_link', updated.id, {
      companyId: company!.id,
      allowPdfDownload: updated.allowPdfDownload,
      allowCustomerActions: updated.allowCustomerActions,
      expiresAt: updated.expiresAt?.toISOString() ?? null,
    });

    res.json({ link: sanitizeLinkForStaff(updated) });
  }),
);

/** Revoke an active share link immediately. */
documentSharesRouter.post(
  '/:id/revoke',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await assertCanAccessDocumentShares(company!.id, 'WRITE');

    const existing = await prisma.documentShareLink.findFirst({
      where: { id: req.params.id, companyId: company!.id },
    });
    if (!existing) throw notFound('Share link');

    const body = parse(z.object({ reason: z.string().trim().max(240).optional().nullable() }), req.body ?? {});

    const updated = await prisma.documentShareLink.update({
      where: { id: existing.id },
      data: {
        status: 'REVOKED',
        revokedAt: new Date(),
        revokedById: req.user!.id,
        revokedByName: req.user!.name,
        revokeReason: body.reason || 'Revoked by staff',
      },
    });

    await recordShareCrmActivity({
      companyId: company!.id,
      customerId: existing.customerId,
      opportunityId: existing.opportunityId,
      eventKind: 'DOCUMENT_LINK_REVOKED',
      body: `Revoked shared ${existing.targetType.toLowerCase()} link (${existing.tokenPrefix}…).`,
      meta: { shareLinkId: existing.id, reason: updated.revokeReason },
      actorId: req.user!.id,
      actorName: req.user!.name,
    });

    await audit(req, 'document_share.revoke', 'document_share_link', updated.id, {
      companyId: company!.id,
      tokenPrefix: existing.tokenPrefix,
      reason: updated.revokeReason,
    });

    res.json({ link: sanitizeLinkForStaff(updated) });
  }),
);

/** Regenerate a share link (revokes old token and issues a brand-new random token with same permissions). */
documentSharesRouter.post(
  '/:id/regenerate',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await assertCanAccessDocumentShares(company!.id, 'WRITE');

    const existing = await prisma.documentShareLink.findFirst({
      where: { id: req.params.id, companyId: company!.id },
    });
    if (!existing) throw notFound('Share link');

    const body = parse(
      z.object({
        expiresInDays: z.number().int().min(1).max(365).optional(),
        allowPdfDownload: z.boolean().optional(),
        allowCustomerActions: z.boolean().optional(),
      }),
      req.body ?? {},
    );

    const created = await createDocumentShareLink({
      req,
      companyId: company!.id,
      documentId: existing.documentId,
      quotationId: existing.quotationId,
      expiresInDays: body.expiresInDays ?? 30,
      allowPdfDownload: body.allowPdfDownload ?? existing.allowPdfDownload,
      allowCustomerActions: body.allowCustomerActions ?? existing.allowCustomerActions,
      revokeExisting: true,
      actor: { id: req.user!.id, name: req.user!.name },
    });

    res.status(201).json(created);
  }),
);

// ───────────────────────── Public Unauthenticated Customer Router (/api/v1/public/documents) ─────────────────────────

export const publicDocumentSharesRouter = Router();

// Enforce strict security headers on every public document endpoint (prevents referrer leaks & indexing)
publicDocumentSharesRouter.use((_req, res, next) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  next();
});

/** Customer view of shared quotation or invoice (never auto-accepts or auto-pays). */
publicDocumentSharesRouter.get(
  '/:token',
  publicRateLimit('doc-share-view', 60),
  ah(async (req, res) => {
    const link = await resolveAndValidateShareToken(req.params.token);
    const payload = await buildPublicDocumentPayload(link, req, { recordView: true });
    res.json(payload);
  }),
);

/** Authorized PDF download protected by the exact same token, expiration, revocation, and download-enabled checks. */
publicDocumentSharesRouter.get(
  '/:token/pdf',
  publicRateLimit('doc-share-pdf', 20),
  ah(async (req, res) => {
    const { buffer, filename } = await renderAuthorizedSharedPdf(req.params.token, req);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);

/** Customer quotation response: ACCEPT, REJECT, or REQUEST_CHANGES. */
publicDocumentSharesRouter.post(
  '/:token/respond',
  publicRateLimit('doc-share-respond', 15),
  ah(async (req, res) => {
    const body = parse(
      z.object({
        action: z.enum(['ACCEPT', 'REJECT', 'REQUEST_CHANGES']),
        signerName: z.string().trim().min(2).max(140),
        signerEmail: z.string().trim().email().max(160).optional().nullable().or(z.literal('')),
        signerPhone: z.string().trim().max(60).optional().nullable(),
        comment: z.string().trim().max(1000).optional().nullable(),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
      }),
      req.body ?? {},
    );

    const result = await respondToSharedQuotation(req.params.token, req, {
      action: body.action,
      signerName: body.signerName,
      signerEmail: body.signerEmail || null,
      signerPhone: body.signerPhone || null,
      comment: body.comment || null,
      idempotencyKey: body.idempotencyKey || null,
    });

    res.status(result.duplicate ? 200 : 201).json(result);
  }),
);
