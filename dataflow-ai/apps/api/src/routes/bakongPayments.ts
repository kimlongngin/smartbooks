import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { ah, audit, HttpError, prisma } from '../lib/core';
import { requireAuth } from '../middleware/auth';
import { requireCompany } from '../middleware/company';
import { assertPurchasablePlan, getActiveSubscription, getSubscriptionKhrRate, paidPeriodFor } from '../lib/subscriptions';
import { calculateModularQuote, getNow, syncEntitlementsOnVerifiedPayment } from '../lib/entitlements';
import { generateDynamicKhqr, getBakongConfig, recordSandboxSettlement, verifyBakongTransactionByMd5 } from '../lib/bakongKhqr';

const INTENT_TTL_MS = 15 * 60 * 1000; // 15 minutes KHQR expiration

async function renderQrDataUrl(payload: string): Promise<string | null> {
  try {
    const mod = await import('qrcode');
    return await mod.default.toDataURL(payload, { errorCorrectionLevel: 'M', margin: 2, width: 280 });
  } catch {
    return null;
  }
}

/**
 * Verifies a Bakong KHQR PaymentIntent against the backend provider adapter and,
 * if valid (matching recipient, amount, currency, non-expired, non-duplicate),
 * atomically records PaymentTransaction, marks Invoice & Intent PAID, and activates/renews the WorkspaceSubscription.
 */
export async function verifyAndActivateBakongIntent(intentId: string, actorId?: string) {
  const intent = await prisma.paymentIntent.findUnique({
    where: { id: intentId },
    include: { invoice: true, transaction: true },
  });
  if (!intent) throw new HttpError(404, 'Payment intent not found');

  if (intent.status === 'PAID') {
    return { status: 'PAID' as const, intent, transaction: intent.transaction, alreadyProcessed: true };
  }
  if (intent.status === 'CANCELED' || intent.status === 'FAILED') {
    return { status: intent.status, intent, transaction: null, alreadyProcessed: true };
  }

  const now = getNow();
  if (intent.expiresAt.getTime() <= now.getTime()) {
    const expired = await prisma.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'EXPIRED', failureReason: 'KHQR code expired before payment was verified' },
      include: { invoice: true, transaction: true },
    });
    return { status: 'EXPIRED' as const, intent: expired, transaction: null, alreadyProcessed: false };
  }

  if (intent.pollCount >= intent.maxPolls) {
    throw new HttpError(429, 'Maximum verification polls reached for this KHQR. Please generate a new KHQR.');
  }

  await prisma.paymentIntent.update({
    where: { id: intent.id },
    data: { pollCount: { increment: 1 }, lastPolledAt: now },
  });

  const check = await verifyBakongTransactionByMd5(intent.khqrMd5);
  if (!check.paid) {
    return { status: 'PENDING' as const, intent: { ...intent, pollCount: intent.pollCount + 1 }, transaction: null, alreadyProcessed: false };
  }

  // Strict server-side reconciliation checks: recipient, amount, and currency MUST match!
  const recipientMatch = (check.toAccountId ?? '').toLowerCase() === intent.recipientAccountId.toLowerCase();
  const amountMatch = check.amountCents === intent.amountCents;
  const currencyMatch = (check.currency ?? '').toUpperCase() === intent.currency.toUpperCase();

  if (!recipientMatch || !amountMatch || !currencyMatch) {
    const reason = `Payment verification mismatch (recipient:${recipientMatch}, amount:${amountMatch}, currency:${currencyMatch})`;
    const failed = await prisma.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'FAILED', failureReason: reason },
      include: { invoice: true, transaction: true },
    });
    await prisma.auditLog.create({
      data: {
        actorId: actorId ?? null,
        companyId: intent.companyId,
        action: 'payment.bakong_mismatch',
        entityType: 'payment_intent',
        entityId: intent.id,
        details: { reason, expected: { to: intent.recipientAccountId, amountCents: intent.amountCents, currency: intent.currency }, received: check } as object,
      },
    });
    return { status: 'FAILED' as const, intent: failed, transaction: null, error: reason };
  }

  const externalTxHash = check.externalTxHash ?? `bk_${intent.khqrMd5}`;

  // Atomic activation: record unique PaymentTransaction, mark Invoice & Intent PAID, activate/renew WorkspaceSubscription
  const targetPlan = intent.invoice.planCode
    ? await prisma.subscriptionPlan.findUnique({ where: { code: intent.invoice.planCode } })
    : null;
  const period = await paidPeriodFor(intent.invoice.subscriptionId, targetPlan?.id ?? null, intent.invoice.billingCycle, now);
  const periodEnd = period.end;

  const txResult = await prisma.$transaction(async (tx) => {
    // Guard against duplicate transaction hash or double-paid invoice
    const existingTx = await tx.paymentTransaction.findFirst({
      where: { OR: [{ externalTxHash }, { invoiceId: intent.invoiceId }, { paymentIntentId: intent.id }] },
    });
    if (existingTx) {
      return { transaction: existingTx, duplicate: true };
    }

    const transaction = await tx.paymentTransaction.create({
      data: {
        paymentIntentId: intent.id,
        invoiceId: intent.invoiceId,
        companyId: intent.companyId,
        provider: 'bakong_khqr',
        externalTxHash,
        khqrMd5: intent.khqrMd5,
        fromAccountId: check.fromAccountId ?? null,
        toAccountId: check.toAccountId ?? intent.recipientAccountId,
        amountCents: intent.amountCents,
        currency: intent.currency,
        status: 'VERIFIED',
        rawResponse: check.rawResponse as object,
        verifiedAt: now,
      },
    });

    await tx.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'PAID', verifiedAt: now, failureReason: null },
    });

    await tx.billingInvoice.update({
      where: { id: intent.invoiceId },
      data: {
        status: 'PAID',
        paidAt: now,
        paymentProvider: 'bakong_khqr',
        externalPaymentId: externalTxHash,
        attemptCount: { increment: 1 },
        lastError: null,
      },
    });

    await tx.workspaceSubscription.update({
      where: { id: intent.invoice.subscriptionId },
      data: {
        ...(targetPlan ? { planId: targetPlan.id } : {}),
        ...(period.planChanged ? { customEntitlements: Prisma.DbNull } : {}),
        status: 'ACTIVE',
        billingCycle: intent.invoice.billingCycle,
        currentPeriodStart: period.start,
        currentPeriodEnd: periodEnd,
        gracePeriodEndsAt: null,
        cancelAtPeriodEnd: false,
        canceledAt: null,
        extraSeats: intent.invoice.extraSeats ?? 0,
        pendingChange: Prisma.DbNull,
        paymentProvider: 'bakong_khqr',
      },
    });

    await syncEntitlementsOnVerifiedPayment(tx, {
      companyId: intent.companyId,
      subscriptionId: intent.invoice.subscriptionId,
      planCode: intent.invoice.planCode ?? targetPlan?.code ?? 'ab_starter',
      billingCycle: intent.invoice.billingCycle,
      selectedModules: Array.isArray(intent.invoice.selectedModules) ? (intent.invoice.selectedModules as string[]) : null,
      extraSeats: intent.invoice.extraSeats ?? 0,
      periodEnd,
      now,
    });

    const promoCodeApplied = (intent.invoice.priceBreakdown as { appliedPromo?: { code?: string } } | null)?.appliedPromo?.code;
    if (promoCodeApplied) {
      await tx.subscriptionPromotion.updateMany({
        where: { code: promoCodeApplied },
        data: { redemptionsCount: { increment: 1 } },
      });
    }

    await tx.auditLog.create({
      data: {
        actorId: actorId ?? null,
        companyId: intent.companyId,
        action: 'payment.bakong_verified',
        entityType: 'payment_transaction',
        entityId: transaction.id,
        details: {
          invoiceId: intent.invoiceId,
          invoiceNumber: intent.invoice.invoiceNumber,
          externalTxHash,
          amountCents: intent.amountCents,
          currency: intent.currency,
          planCode: intent.invoice.planCode,
          billingCycle: intent.invoice.billingCycle,
        },
      },
    });

    return { transaction, duplicate: false };
  });

  const updatedIntent = await prisma.paymentIntent.findUnique({
    where: { id: intent.id },
    include: { invoice: true, transaction: true },
  });

  return { status: 'PAID' as const, intent: updatedIntent!, transaction: txResult.transaction, alreadyProcessed: txResult.duplicate };
}

// ───────────────────────────── 1. Workspace Bakong KHQR Routes ─────────────────────────────

export const bakongPaymentsRouter = Router();
bakongPaymentsRouter.use(requireAuth, requireCompany('VIEWER'));

bakongPaymentsRouter.get(
  '/status',
  ah(async (_req, res) => {
    res.json(getBakongConfig());
  }),
);

const createIntentSchema = z.object({
  planCode: z.string().trim().min(2).max(40),
  billingCycle: z.enum(['MONTHLY', 'ANNUAL']).default('MONTHLY'),
  currency: z.enum(['USD', 'KHR']).default('USD'),
  selectedModules: z.array(z.string().trim().min(2).max(60)).max(30).default([]),
  extraSeats: z.number().int().min(0).max(500).default(0),
  promoCode: z.string().trim().max(40).optional().nullable(),
  idempotencyKey: z.string().min(4).max(120).optional(),
});

bakongPaymentsRouter.post(
  '/intents',
  requireCompany('ADMIN'),
  ah(async (req, res) => {
    const body = createIntentSchema.parse(req.body);
    const companyId = req.company!.id;
    const cfg = getBakongConfig();
    const idem = body.idempotencyKey ?? req.get('idempotency-key') ?? `khqr_${companyId}_${body.planCode}_${body.billingCycle}_${Date.now()}`;

    const existing = await prisma.paymentIntent.findUnique({
      where: { idempotencyKey: idem },
      include: { invoice: true, transaction: true },
    });
    if (existing) {
      const qrDataUrl = await renderQrDataUrl(existing.khqrPayload);
      return res.status(200).json({ intent: existing, qrDataUrl, bakong: cfg, idempotentReplay: true });
    }

    await assertPurchasablePlan(companyId, body.planCode);
    const [sub, quote] = await Promise.all([
      getActiveSubscription(companyId),
      calculateModularQuote({
        planCode: body.planCode,
        companyId,
        billingCycle: body.billingCycle,
        selectedModules: body.selectedModules,
        extraSeats: body.extraSeats,
        promoCode: body.promoCode,
      }),
    ]);
    if (body.promoCode && quote.promoError) {
      throw new HttpError(400, quote.promoError);
    }

    const usdCents = quote.totalPriceCents;
    const amountCents = body.currency === 'KHR' ? usdCents * (await getSubscriptionKhrRate()) : usdCents;
    const now = getNow();
    const expiresAt = new Date(now.getTime() + INTENT_TTL_MS);
    const shortRef = randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
    const paymentReference = `NXR-${shortRef}`;
    const invoiceNumber = `INV-${now.getUTCFullYear()}-${shortRef.slice(0, 8)}`;

    const { khqrPayload, khqrMd5 } = generateDynamicKhqr({
      recipientAccountId: cfg.recipientAccountId,
      recipientName: cfg.recipientName,
      merchantCity: cfg.merchantCity,
      amountCents,
      currency: body.currency,
      paymentReference,
      createdAtMs: now.getTime(),
      expiresAtMs: expiresAt.getTime(),
    });

    const intent = await prisma.$transaction(async (tx) => {
      const invoice = await tx.billingInvoice.create({
        data: {
          companyId,
          subscriptionId: sub.id,
          invoiceNumber,
          amountCents,
          currency: body.currency,
          status: 'OPEN',
          billingCycle: body.billingCycle,
          planCode: quote.planCode,
          selectedModules: quote.effectiveModules as unknown as object,
          extraSeats: quote.extraSeats,
          priceBreakdown: quote as unknown as object,
          paymentProvider: 'bakong_khqr',
          idempotencyKey: `inv_${idem}`,
          dueAt: expiresAt,
        },
      });
      return tx.paymentIntent.create({
        data: {
          companyId,
          invoiceId: invoice.id,
          provider: 'bakong_khqr',
          paymentReference,
          recipientAccountId: cfg.recipientAccountId,
          recipientName: cfg.recipientName,
          amountCents,
          currency: body.currency,
          khqrPayload,
          khqrMd5,
          status: 'PENDING',
          expiresAt,
          idempotencyKey: idem,
        },
        include: { invoice: true, transaction: true },
      });
    });

    await audit(req, 'payment.bakong_intent_created', 'payment_intent', intent.id, {
      planCode: quote.planCode,
      selectedModules: quote.effectiveModules,
      extraSeats: quote.extraSeats,
      billingCycle: body.billingCycle,
      amountCents,
      currency: body.currency,
      paymentReference,
      companyId,
    });

    const qrDataUrl = await renderQrDataUrl(khqrPayload);
    res.status(201).json({ intent, qrDataUrl, bakong: cfg, idempotentReplay: false });
  }),
);

bakongPaymentsRouter.get(
  '/intents/:id',
  ah(async (req, res) => {
    const intent = await prisma.paymentIntent.findFirst({
      where: { id: req.params.id, companyId: req.company!.id },
      include: { invoice: true, transaction: true },
    });
    if (!intent) throw new HttpError(404, 'Payment intent not found');
    const qrDataUrl = await renderQrDataUrl(intent.khqrPayload);
    res.json({ intent, qrDataUrl, bakong: getBakongConfig() });
  }),
);

bakongPaymentsRouter.post(
  '/intents/:id/verify',
  ah(async (req, res) => {
    const own = await prisma.paymentIntent.findFirst({
      where: { id: req.params.id, companyId: req.company!.id },
      select: { id: true },
    });
    if (!own) throw new HttpError(404, 'Payment intent not found');
    const result = await verifyAndActivateBakongIntent(own.id, req.user!.id);
    res.json(result);
  }),
);

/**
 * Sandbox-only test settlement simulator (strictly blocked with 403 when BAKONG_MODE=live).
 * Populates the backend sandbox settlement store so /verify can test exact amount, recipient, and atomic activation.
 */
bakongPaymentsRouter.post(
  '/intents/:id/sandbox-settle',
  requireCompany('ADMIN'),
  ah(async (req, res) => {
    const cfg = getBakongConfig();
    if (cfg.mode === 'live') {
      throw new HttpError(403, 'Sandbox settlement is disabled in live Bakong mode');
    }
    const intent = await prisma.paymentIntent.findFirst({
      where: { id: req.params.id, companyId: req.company!.id },
    });
    if (!intent) throw new HttpError(404, 'Payment intent not found');

    const { outcome } = z.object({ outcome: z.enum(['paid', 'wrong_amount', 'wrong_recipient']).default('paid') }).parse(req.body ?? {});

    recordSandboxSettlement(intent.khqrMd5, {
      paid: true,
      externalTxHash: `BK_SBX_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`,
      fromAccountId: 'customer_test@bkrt',
      toAccountId: outcome === 'wrong_recipient' ? 'attacker@bkrt' : intent.recipientAccountId,
      amountCents: outcome === 'wrong_amount' ? Math.max(100, intent.amountCents - 100) : intent.amountCents,
      currency: intent.currency,
      rawResponse: { mode: 'sandbox', outcome, settledAt: new Date().toISOString() },
    });

    const verified = await verifyAndActivateBakongIntent(intent.id, req.user!.id);
    res.json(verified);
  }),
);

// ───────────────────────────── 2. Admin Payments & Reconciliation Routes ─────────────────────────────

export const adminBakongPaymentsRouter = Router();

adminBakongPaymentsRouter.get(
  '/overview',
  ah(async (req, res) => {
    const status = String(req.query.status ?? '').trim();
    const intents = await prisma.paymentIntent.findMany({
      where: status ? { status: status as any } : undefined,
      include: {
        company: { select: { id: true, name: true, displayName: true, slug: true } },
        invoice: { select: { id: true, invoiceNumber: true, planCode: true, billingCycle: true, status: true } },
        transaction: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    const allCounts = await prisma.paymentIntent.groupBy({ by: ['status'], _count: true });
    const countMap = Object.fromEntries(allCounts.map((c) => [c.status, c._count]));

    res.json({
      bakong: getBakongConfig(),
      summary: {
        pending: countMap.PENDING ?? 0,
        paid: countMap.PAID ?? 0,
        failed: countMap.FAILED ?? 0,
        expired: countMap.EXPIRED ?? 0,
      },
      intents,
    });
  }),
);

adminBakongPaymentsRouter.post(
  '/intents/:id/reconcile',
  ah(async (req, res) => {
    const result = await verifyAndActivateBakongIntent(req.params.id, req.user!.id);
    res.json(result);
  }),
);
