import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { ah, audit, HttpError, prisma } from '../lib/core';
import { requireAuth, isAdmin } from '../middleware/auth';
import { requireCompany, assertCompanyRole } from '../middleware/company';
import { FREE_PLAN_CODE, PLAN_RANK } from '../lib/planCatalog';
import { getPlanUsageCounts } from '../lib/planLimits';
import { getLaunchProgress, getLaunchState, getPublicLaunchInfo, LAUNCH, LAUNCH_KEY, launchFreeOverrides } from '../lib/launchOffer';
import {
  assertPurchasablePlan,
  createPlanCheckout,
  getSubscriptionKhrRate,
  SUBSCRIPTION_KHR_RATE_KEY,
  currentPeriodKey,
  getActiveSubscription,
  getSubscriptionDashboard,
  GRACE_PERIOD_DAYS,
  processVerifiedWebhook,
  resolveEntitlements,
} from '../lib/subscriptions';
import {
  calculateModularQuote,
  ensureFeatureCatalogSeeded,
  getFeatureCatalog,
  getNow,
  resolveWorkspaceEntitlements,
  syncPlanModulesForAdminPlanChange,
} from '../lib/entitlements';
import { getPaymentProvider } from '../lib/paymentProvider';

// ───────────────────────────── 1. Public Plans API (no auth) ─────────────────────────────

/** Add-ons shown on the pricing page (bought through support for now; extra users can be added at checkout). */
const PLAN_ADDONS = [
  { code: 'extra_user', name: 'Extra user', nameKm: 'អ្នកប្រើបន្ថែម', monthlyPriceCents: 300, unit: 'user', unitKm: 'នាក់' },
  { code: 'self_service_seat', name: 'Staff self-service seat', nameKm: 'កៅអីបុគ្គលិកប្រើខ្លួនឯង', monthlyPriceCents: 100, unit: 'staff', unitKm: 'នាក់' },
  { code: 'extra_branch', name: 'Extra branch', nameKm: 'សាខាបន្ថែម', monthlyPriceCents: 1000, unit: 'branch', unitKm: 'សាខា' },
  { code: 'payroll_10', name: 'Payroll +10 staff', nameKm: 'ប្រាក់ខែ +១០ នាក់', monthlyPriceCents: 500, unit: '10 staff', unitKm: '១០ នាក់' },
  { code: 'ai_1000', name: '+1,000 AI replies', nameKm: '+១,០០០ ការឆ្លើយតប AI', monthlyPriceCents: 500, unit: 'month', unitKm: 'ខែ' },
  { code: 'social_channel', name: 'Extra social channel', nameKm: 'បណ្ដាញសង្គមបន្ថែម', monthlyPriceCents: 500, unit: 'channel', unitKm: 'បណ្ដាញ' },
  { code: 'setup', name: 'Setup help (one time)', nameKm: 'ជំនួយរៀបចំ (ម្ដង)', oneTimeFromCents: 4900, tiersCents: [4900, 14900, 29900] },
];

export const publicPlansRouter = Router();

publicPlansRouter.get(
  '/',
  ah(async (_req, res) => {
    await ensureFeatureCatalogSeeded();
    const [plans, modules] = await Promise.all([
      prisma.subscriptionPlan.findMany({
        where: { isActive: true, isPublic: true },
        orderBy: { sortOrder: 'asc' },
      }),
      prisma.subscriptionFeatureModule.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
    ]);

    const audienceMap: Record<string, { targetCustomer: string; targetCustomerKm: string; recommended?: boolean }> = {
      free: {
        targetCustomer: 'A small shop starting out, one person selling',
        targetCustomerKm: 'ហាងតូចទើបចាប់ផ្តើម មនុស្សម្នាក់លក់',
      },
      ab_starter: {
        targetCustomer: 'One shop, café or stall with a small team',
        targetCustomerKm: 'ហាង ហាងកាហ្វេ ឬតូបមួយ ជាមួយក្រុមតូច',
      },
      ab_business: {
        targetCustomer: 'A growing business that needs accounting, tax, payroll and more than one branch',
        targetCustomerKm: 'អាជីវកម្មកំពុងរីកចម្រើន ដែលត្រូវការគណនេយ្យ ពន្ធ ប្រាក់ខែ និងសាខាច្រើនជាងមួយ',
        recommended: true,
      },
      ab_pro: {
        targetCustomer: 'Several branches, a bigger team and AI that answers customers',
        targetCustomerKm: 'សាខាច្រើន ក្រុមធំ និង AI ឆ្លើយអតិថិជន',
      },
      enterprise: {
        targetCustomer: 'Groups and chains that need unlimited use, own setup and support',
        targetCustomerKm: 'ក្រុមហ៊ុន និងខ្សែសង្វាក់ធំ ដែលត្រូវការការប្រើមិនកំណត់ ការរៀបចំ និងជំនួយផ្ទាល់',
      },
    };

    const launch = await getPublicLaunchInfo();
    const enriched = plans.map((p) => ({
      ...p,
      // Launch phase: Free shows its launch limits (1,000 products, unlimited sales, offline selling).
      entitlements:
        launch.active && p.code === FREE_PLAN_CODE && p.entitlements && typeof p.entitlements === 'object'
          ? { ...(p.entitlements as Record<string, unknown>), ...launchFreeOverrides() }
          : p.entitlements,
      targetCustomer: audienceMap[p.code]?.targetCustomer ?? p.description ?? '',
      targetCustomerKm: audienceMap[p.code]?.targetCustomerKm ?? p.descriptionKm ?? '',
      recommended: Boolean(audienceMap[p.code]?.recommended),
      includedModules: modules
        .filter((m) => Array.isArray(m.includedInPlans) && (m.includedInPlans as string[]).includes(p.code))
        .map((m) => ({ code: m.code, name: m.name, nameKm: m.nameKm })),
    }));

    const trial = await prisma.subscriptionPlan.findUnique({ where: { code: 'free_trial' }, select: { trialDays: true } });
    const trialDays = launch.active ? launch.trialDays : trial?.trialDays || 14;
    const addons = PLAN_ADDONS.map((a) =>
      a.code === 'setup' && launch.active
        ? { ...a, note: `Free for the first ${LAUNCH.setupFreeShops} shops, then $49`, noteKm: `ឥតគិតថ្លៃសម្រាប់ហាង ${LAUNCH.setupFreeShops} ដំបូង បន្ទាប់មក $49` }
        : a,
    );
    res.json({ items: enriched, trialDays, addons, khrPerUsd: await getSubscriptionKhrRate(), launch });
  }),
);

// ───────────────────────────── 2. Verified Payment Webhooks ─────────────────────────────

export const billingWebhookRouter = Router();

billingWebhookRouter.post(
  '/:provider',
  ah(async (req, res) => {
    const provider = String(req.params.provider || 'sandbox_hmac');
    const rawBody = (req as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    const sig = req.get('x-payment-signature') ?? req.get('stripe-signature');
    const result = await processVerifiedWebhook(provider, rawBody, sig);
    res.json(result);
  }),
);

// ───────────────────────────── 3. Workspace Billing & Usage Routes ─────────────────────────────

export const subscriptionsRouter = Router();
subscriptionsRouter.use(requireAuth, requireCompany('VIEWER'));
// Billing (plan, usage, invoices, catalog, quotes, notices) is for Owners and Admins. Everyone may read their own
// module entitlements, which the app uses to draw the menu.
subscriptionsRouter.use((req, _res, next) => {
  if (req.method === 'GET' && req.path === '/entitlements') return next();
  try {
    assertCompanyRole(req, req.company!, 'ADMIN');
    next();
  } catch (e) {
    next(e);
  }
});

subscriptionsRouter.get(
  '/current',
  ah(async (req, res) => {
    const [data, entitlementSummary, history] = await Promise.all([
      getSubscriptionDashboard(req.company!.id),
      resolveWorkspaceEntitlements(req.company!.id, req.user!.id, isAdmin(req)),
      prisma.auditLog.findMany({
        where: {
          companyId: req.company!.id,
          action: { startsWith: 'subscription.' },
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: { id: true, action: true, entityType: true, details: true, createdAt: true, actor: { select: { name: true, email: true } } },
      }),
    ]);
    res.json({
      ...data,
      modules: entitlementSummary.modules,
      enabledModules: entitlementSummary.enabledModules,
      extraSeats: entitlementSummary.subscription.extraSeats,
      pendingChange: entitlementSummary.subscription.pendingChange,
      userRole: entitlementSummary.userRole,
      userPermissions: entitlementSummary.userPermissions,
      quotas: entitlementSummary.quotas,
      planUsage: { ...(await getPlanUsageCounts(req.company!.id)), ai_month: entitlementSummary.usage.aiRequestsUsed, members: entitlementSummary.usage.membersUsed },
      history,
    });
  }),
);

subscriptionsRouter.get(
  '/entitlements',
  ah(async (req, res) => {
    const data = await resolveWorkspaceEntitlements(req.company!.id, req.user!.id, isAdmin(req));
    res.json(data);
  }),
);

subscriptionsRouter.get(
  '/usage',
  ah(async (req, res) => {
    const data = await resolveWorkspaceEntitlements(req.company!.id, req.user!.id, isAdmin(req));
    const planUsage = await getPlanUsageCounts(req.company!.id);
    res.json({ subscription: data.subscription, quotas: data.quotas, usage: data.usage, planUsage });
  }),
);

subscriptionsRouter.get(
  '/catalog',
  ah(async (_req, res) => {
    const catalog = await getFeatureCatalog();
    res.json(catalog);
  }),
);

const quoteSchema = z.object({
  planCode: z.string().trim().min(2).max(40),
  billingCycle: z.enum(['MONTHLY', 'ANNUAL']).default('MONTHLY'),
  selectedModules: z.array(z.string().trim().min(2).max(60)).max(30).default([]),
  extraSeats: z.number().int().min(0).max(500).default(0),
  promoCode: z.string().trim().max(40).optional().nullable(),
});

subscriptionsRouter.post(
  '/quote',
  ah(async (req, res) => {
    const body = quoteSchema.parse(req.body);
    const quote = await calculateModularQuote({ ...body, companyId: req.company?.id ?? null });
    res.json({ quote });
  }),
);

const checkoutSchema = z.object({
  planCode: z.string().trim().min(2).max(40),
  billingCycle: z.enum(['MONTHLY', 'ANNUAL']).default('MONTHLY'),
  selectedModules: z.array(z.string().trim().min(2).max(60)).max(30).default([]),
  extraSeats: z.number().int().min(0).max(500).default(0),
  promoCode: z.string().trim().max(40).optional().nullable(),
  idempotencyKey: z.string().min(4).max(120).optional(),
  provider: z.string().max(40).optional(),
});

subscriptionsRouter.post(
  '/checkout',
  requireCompany('ADMIN'),
  ah(async (req, res) => {
    const body = checkoutSchema.parse(req.body);
    await assertPurchasablePlan(req.company!.id, body.planCode);
    const result = await createPlanCheckout({
      companyId: req.company!.id,
      actorId: req.user!.id,
      planCode: body.planCode,
      billingCycle: body.billingCycle,
      selectedModules: body.selectedModules,
      extraSeats: body.extraSeats,
      promoCode: body.promoCode,
      idempotencyKey: body.idempotencyKey ?? req.get('idempotency-key') ?? undefined,
      providerName: body.provider,
    });
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  }),
);

/** Schedule plan/module downgrade or add-on removal at renewal without deleting excess seats or historical data. */
subscriptionsRouter.post(
  '/change-request',
  requireCompany('ADMIN'),
  ah(async (req, res) => {
    const body = quoteSchema.parse(req.body);
    const sub = await getActiveSubscription(req.company!.id);
    if ((PLAN_RANK[body.planCode] ?? 0) > (PLAN_RANK[sub.plan.code] ?? 0)) {
      throw new HttpError(400, 'An upgrade starts at once: pay for the new plan with KHQR instead of scheduling it.');
    }
    if (body.planCode !== FREE_PLAN_CODE) await assertPurchasablePlan(req.company!.id, body.planCode);
    const quote = await calculateModularQuote(body);

    const updated = await prisma.workspaceSubscription.update({
      where: { id: sub.id },
      data: {
        pendingChange: {
          ...quote,
          requestedAt: getNow().toISOString(),
          requestedById: req.user!.id,
          effectiveAt: sub.currentPeriodEnd.toISOString(),
          policy: 'EFFECTIVE_AT_RENEWAL_NO_DATA_LOSS',
        },
      },
      include: { plan: true },
    });

    // Mark modules being removed at renewal as SCHEDULED_REMOVAL (remain active through paid period)
    await prisma.workspaceModuleEntitlement.updateMany({
      where: {
        companyId: req.company!.id,
        status: 'ACTIVE',
        moduleCode: { notIn: quote.effectiveModules },
      },
      data: { status: 'SCHEDULED_REMOVAL' },
    });

    await audit(req, 'subscription.change_requested', 'workspace_subscription', sub.id, {
      companyId: req.company!.id,
      targetPlanCode: quote.planCode,
      targetModules: quote.effectiveModules,
      extraSeats: quote.extraSeats,
      effectiveAt: sub.currentPeriodEnd,
    });

    res.json({ subscription: updated, scheduledChange: quote, effectiveAt: sub.currentPeriodEnd });
  }),
);

/**
 * Sandbox-only server-side payment authorization helper (simulates the payment gateway firing a signed webhook).
 * Paid plans are STILL only activated through the HMAC-verified webhook processor, never from raw frontend flags.
 */
subscriptionsRouter.post(
  '/invoices/:invoiceId/retry',
  requireCompany('ADMIN'),
  ah(async (req, res) => {
    const inv = await prisma.billingInvoice.findFirst({
      where: { id: req.params.invoiceId, companyId: req.company!.id },
    });
    if (!inv) throw new HttpError(404, 'Invoice not found');
    if (inv.status === 'PAID') return res.json({ status: 'already_paid', invoice: inv });

    const simulateFail = Boolean((req.body as { simulateFail?: boolean } | undefined)?.simulateFail);
    const provider = getPaymentProvider(inv.paymentProvider ?? undefined);
    const payload = JSON.stringify({
      eventId: `evt_${inv.id}_try_${inv.attemptCount + 1}_${simulateFail ? 'fail' : 'ok'}`,
      eventType: simulateFail ? 'payment.failed' : 'payment.succeeded',
      invoiceId: inv.id,
      externalPaymentId: inv.externalPaymentId,
      errorMessage: simulateFail ? 'Card declined by issuer' : undefined,
    });
    const sig = provider.signWebhookPayload(payload);
    const outcome = await processVerifiedWebhook(provider.name, payload, sig);
    const refreshed = await getSubscriptionDashboard(req.company!.id);
    res.json({ outcome, ...refreshed });
  }),
);

subscriptionsRouter.post(
  '/cancel',
  requireCompany('ADMIN'),
  ah(async (req, res) => {
    const immediate = Boolean((req.body as { immediate?: boolean } | undefined)?.immediate);
    const sub = await getActiveSubscription(req.company!.id);
    const now = new Date();

    const updated = await prisma.workspaceSubscription.update({
      where: { id: sub.id },
      data: immediate
        ? {
            status: 'CANCELED',
            cancelAtPeriodEnd: false,
            canceledAt: now,
            gracePeriodEndsAt: new Date(now.getTime() + GRACE_PERIOD_DAYS * 86400_000),
          }
        : {
            cancelAtPeriodEnd: true,
            canceledAt: now,
          },
      include: { plan: true },
    });

    await audit(req, immediate ? 'subscription.canceled_immediately' : 'subscription.cancel_scheduled', 'workspace_subscription', sub.id, { immediate, companyId: req.company!.id });

    res.json({ subscription: updated });
  }),
);

subscriptionsRouter.post(
  '/notifications/:id/read',
  ah(async (req, res) => {
    await prisma.subscriptionNotification.updateMany({
      where: { id: req.params.id, companyId: req.company!.id },
      data: { readAt: new Date() },
    });
    res.json({ ok: true });
  }),
);

// ───────────────────────────── 4. Platform Admin Subscription Management ─────────────────────────────

export const adminSubscriptionsRouter = Router();

/** Riel rate for plan prices and KHQR plan payments in riel. */
adminSubscriptionsRouter.get(
  '/khr-rate',
  ah(async (_req, res) => {
    res.json({ khrPerUsd: await getSubscriptionKhrRate() });
  }),
);

adminSubscriptionsRouter.put(
  '/khr-rate',
  ah(async (req, res) => {
    const { khrPerUsd } = z.object({ khrPerUsd: z.number().int().min(1000).max(10000) }).parse(req.body);
    const before = await getSubscriptionKhrRate();
    await prisma.systemSetting.upsert({
      where: { key: SUBSCRIPTION_KHR_RATE_KEY },
      update: { value: khrPerUsd, updatedById: req.user!.id },
      create: { key: SUBSCRIPTION_KHR_RATE_KEY, value: khrPerUsd, description: 'Riel per US dollar for plan prices and KHQR payments in riel', updatedById: req.user!.id },
    });
    await audit(req, 'subscription.khr_rate_update', 'system_setting', SUBSCRIPTION_KHR_RATE_KEY, { before, after: khrPerUsd });
    res.json({ khrPerUsd });
  }),
);

adminSubscriptionsRouter.get(
  '/launch-offer',
  ah(async (_req, res) => {
    res.json({ state: await getLaunchState(), progress: await getLaunchProgress(), rules: LAUNCH });
  }),
);

/** Turn the launch offer on or off. Ending it moves new shops to the standard plans; launch shops keep Free on launch terms. */
adminSubscriptionsRouter.put(
  '/launch-offer',
  ah(async (req, res) => {
    const { active } = z.object({ active: z.boolean() }).parse(req.body);
    const before = await getLaunchState();
    const next = active ? { active: true, endedAt: before.endedAt } : { active: false, endedAt: before.active ? new Date().toISOString() : before.endedAt };
    await prisma.systemSetting.upsert({
      where: { key: LAUNCH_KEY },
      update: { value: next, updatedById: req.user!.id },
      create: { key: LAUNCH_KEY, value: next, description: 'Launch offer for new shops (Free extras, 30-day trial, $90 Starter first year)', updatedById: req.user!.id },
    });
    await audit(req, 'subscription.launch_offer_update', 'system_setting', LAUNCH_KEY, { before, after: next });
    res.json({ state: next, progress: await getLaunchProgress(), rules: LAUNCH });
  }),
);

adminSubscriptionsRouter.get(
  '/catalog',
  ah(async (_req, res) => {
    await ensureFeatureCatalogSeeded();
    const modules = await prisma.subscriptionFeatureModule.findMany({ orderBy: { sortOrder: 'asc' } });
    res.json({
      items: modules.map((m) => ({
        ...m,
        dependsOnCodes: Array.isArray(m.dependsOnCodes) ? (m.dependsOnCodes as string[]) : [],
        includedInPlans: Array.isArray(m.includedInPlans) ? (m.includedInPlans as string[]) : [],
      })),
    });
  }),
);

adminSubscriptionsRouter.patch(
  '/catalog/:code',
  ah(async (req, res) => {
    await ensureFeatureCatalogSeeded();
    const existing = await prisma.subscriptionFeatureModule.findUnique({ where: { code: req.params.code } });
    if (!existing) throw new HttpError(404, 'Feature module not found');
    const body = z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        nameKm: z.string().trim().max(160).optional().nullable(),
        description: z.string().trim().max(400).optional().nullable(),
        monthlyPriceCents: z.number().int().min(0).max(500000).optional(),
        annualPriceCents: z.number().int().min(0).max(5000000).optional(),
        isTrialEligible: z.boolean().optional(),
        isActive: z.boolean().optional(),
        dependsOnCodes: z.array(z.string().trim().min(2).max(60)).optional(),
        includedInPlans: z.array(z.string().trim().min(2).max(60)).optional(),
      })
      .parse(req.body);

    const updated = await prisma.subscriptionFeatureModule.update({
      where: { code: existing.code },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.nameKm !== undefined ? { nameKm: body.nameKm } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.monthlyPriceCents !== undefined ? { monthlyPriceCents: body.monthlyPriceCents } : {}),
        ...(body.annualPriceCents !== undefined ? { annualPriceCents: body.annualPriceCents } : {}),
        ...(body.isTrialEligible !== undefined ? { isTrialEligible: body.isTrialEligible } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        ...(body.dependsOnCodes !== undefined ? { dependsOnCodes: body.dependsOnCodes } : {}),
        ...(body.includedInPlans !== undefined ? { includedInPlans: body.includedInPlans } : {}),
        effectiveFrom: getNow(),
      },
    });

    await audit(req, 'admin.feature_module_updated', 'subscription_feature_module', updated.id, {
      code: updated.code,
      before: { monthlyPriceCents: existing.monthlyPriceCents, annualPriceCents: existing.annualPriceCents, isActive: existing.isActive },
      after: body,
    });

    res.json({ module: updated });
  }),
);

adminSubscriptionsRouter.get(
  '/promotions',
  ah(async (_req, res) => {
    const items = await prisma.subscriptionPromotion.findMany({ orderBy: { createdAt: 'desc' } });
    res.json({ items });
  }),
);

adminSubscriptionsRouter.post(
  '/promotions',
  ah(async (req, res) => {
    const body = z
      .object({
        code: z.string().trim().min(3).max(40).transform((v) => v.toUpperCase()),
        name: z.string().trim().min(2).max(120),
        description: z.string().trim().max(300).optional().nullable(),
        discountType: z.enum(['PERCENT', 'FIXED_CENTS']).default('PERCENT'),
        discountValue: z.number().int().min(1).max(100000),
        applicablePlans: z.array(z.string().trim().min(2).max(40)).default([]),
        maxRedemptions: z.number().int().min(1).optional().nullable(),
        validUntil: z.string().optional().nullable(),
        isActive: z.boolean().default(true),
      })
      .parse(req.body);

    const dup = await prisma.subscriptionPromotion.findUnique({ where: { code: body.code } });
    if (dup) throw new HttpError(409, `Promotion code "${body.code}" already exists`);

    const promo = await prisma.subscriptionPromotion.create({
      data: {
        code: body.code,
        name: body.name,
        description: body.description ?? null,
        discountType: body.discountType,
        discountValue: body.discountValue,
        applicablePlans: body.applicablePlans,
        maxRedemptions: body.maxRedemptions ?? null,
        validUntil: body.validUntil ? new Date(body.validUntil) : null,
        isActive: body.isActive,
      },
    });
    await audit(req, 'admin.promotion_created', 'subscription_promotion', promo.id, { code: promo.code, discountType: promo.discountType, discountValue: promo.discountValue });
    res.status(201).json({ promotion: promo });
  }),
);

adminSubscriptionsRouter.patch(
  '/promotions/:id',
  ah(async (req, res) => {
    const existing = await prisma.subscriptionPromotion.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new HttpError(404, 'Promotion not found');
    const body = z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        discountValue: z.number().int().min(1).max(100000).optional(),
        maxRedemptions: z.number().int().min(1).optional().nullable(),
        validUntil: z.string().optional().nullable(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);
    const updated = await prisma.subscriptionPromotion.update({
      where: { id: existing.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.discountValue !== undefined ? { discountValue: body.discountValue } : {}),
        ...(body.maxRedemptions !== undefined ? { maxRedemptions: body.maxRedemptions } : {}),
        ...(body.validUntil !== undefined ? { validUntil: body.validUntil ? new Date(body.validUntil) : null } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
    });
    await audit(req, 'admin.promotion_updated', 'subscription_promotion', updated.id, { code: updated.code, after: body });
    res.json({ promotion: updated });
  }),
);

adminSubscriptionsRouter.get(
  '/overview',
  ah(async (req, res) => {
    const periodKey = currentPeriodKey();
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const planFilter = String(req.query.planCode ?? '').trim();
    const statusFilter = String(req.query.status ?? '').trim();
    const sortBy = String(req.query.sortBy ?? 'createdAt');
    const sortDir = String(req.query.sortDir ?? 'desc') === 'asc' ? 1 : -1;
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize ?? 15) || 15));

    const now = Date.now();
    const sevenDaysMs = 7 * 86400_000;
    const thirtyDaysAgo = new Date(now - 30 * 86400_000);

    const [plans, subs, counters, invoices, paid30d] = await Promise.all([
      prisma.subscriptionPlan.findMany({ orderBy: { sortOrder: 'asc' } }),
      prisma.workspaceSubscription.findMany({
        include: {
          plan: true,
          company: {
            select: {
              id: true,
              name: true,
              displayName: true,
              slug: true,
              status: true,
              createdAt: true,
              createdBy: { select: { id: true, name: true, email: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.usageCounter.findMany({ where: { periodKey } }),
      prisma.billingInvoice.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.billingInvoice.aggregate({
        where: { status: 'PAID', paidAt: { gte: thirtyDaysAgo } },
        _sum: { amountCents: true },
      }),
    ]);

    const counterByCompany = new Map(counters.map((c) => [c.companyId, c]));
    let mrrCents = 0;
    let activePaid = 0;
    let trialing = 0;
    let trialsExpiring7d = 0;
    let expired = 0;
    let canceled = 0;
    let pastDue = 0;
    let suspended = 0;
    let convertedFromTrial = 0;

    for (const s of subs) {
      if (s.status === 'ACTIVE') {
        activePaid++;
        if (s.trialUsed) convertedFromTrial++;
        const monthlyEq = s.billingCycle === 'ANNUAL' ? Math.round(s.plan.annualPriceCents / 12) : s.plan.monthlyPriceCents;
        mrrCents += monthlyEq;
      } else if (s.status === 'TRIALING') {
        trialing++;
        if (s.trialEndsAt) {
          const msLeft = s.trialEndsAt.getTime() - now;
          if (msLeft > 0 && msLeft <= sevenDaysMs) trialsExpiring7d++;
        }
      } else if (s.status === 'EXPIRED') expired++;
      else if (s.status === 'CANCELED') canceled++;
      else if (s.status === 'PAST_DUE') pastDue++;
      else if (s.status === 'SUSPENDED') suspended++;
    }

    const totalTrialed = subs.filter((s) => s.trialUsed).length;
    const trialConversionRate = totalTrialed > 0 ? Number(((convertedFromTrial / totalTrialed) * 100).toFixed(1)) : 0;

    let mapped = subs.map((s) => {
      const u = counterByCompany.get(s.companyId);
      const ent = resolveEntitlements(s.plan, s.customEntitlements);
      const monthlyAmountCents =
        s.status === 'ACTIVE'
          ? s.billingCycle === 'ANNUAL'
            ? Math.round(s.plan.annualPriceCents / 12)
            : s.plan.monthlyPriceCents
          : 0;
      const effectiveEnd = s.status === 'TRIALING' && s.trialEndsAt ? s.trialEndsAt : s.currentPeriodEnd;
      const canExtendTrial = s.status === 'TRIALING' || (s.status === 'EXPIRED' && s.plan.code === 'free_trial');

      return {
        id: s.id,
        companyId: s.companyId,
        companyName: s.company.displayName || s.company.name,
        companySlug: s.company.slug,
        owner: s.company.createdBy,
        planCode: s.plan.code,
        planName: s.plan.name,
        status: s.status,
        billingCycle: s.billingCycle,
        monthlyAmountCents,
        trialStartsAt: s.trialStartsAt,
        trialEndsAt: s.trialEndsAt,
        currentPeriodEnd: s.currentPeriodEnd,
        effectiveEnd,
        gracePeriodEndsAt: s.gracePeriodEndsAt,
        cancelAtPeriodEnd: s.cancelAtPeriodEnd,
        suspendReason: s.suspendReason,
        canExtendTrial,
        createdAt: s.createdAt,
        usage: {
          uploads: u?.uploadsCount ?? 0,
          aiRequests: u?.aiRequestsCount ?? 0,
          etlRuns: u?.etlRunsCount ?? 0,
          storageBytes: Number(u?.storageBytes ?? 0),
        },
        entitlements: ent,
      };
    });

    if (q) {
      mapped = mapped.filter(
        (x) =>
          x.companyName.toLowerCase().includes(q) ||
          x.companySlug.toLowerCase().includes(q) ||
          x.owner.name.toLowerCase().includes(q) ||
          x.owner.email.toLowerCase().includes(q),
      );
    }
    if (planFilter) mapped = mapped.filter((x) => x.planCode === planFilter);
    if (statusFilter) mapped = mapped.filter((x) => x.status === statusFilter);

    mapped.sort((a, b) => {
      if (sortBy === 'amount') return (a.monthlyAmountCents - b.monthlyAmountCents) * sortDir;
      if (sortBy === 'renewal') return (new Date(a.effectiveEnd).getTime() - new Date(b.effectiveEnd).getTime()) * sortDir;
      if (sortBy === 'status') return a.status.localeCompare(b.status) * sortDir;
      return (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) * sortDir;
    });

    const total = mapped.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const subscribers = mapped.slice((safePage - 1) * pageSize, safePage * pageSize);

    res.json({
      metrics: {
        mrrCents,
        arrCents: mrrCents * 12,
        collectedRevenue30dCents: Number(paid30d._sum.amountCents ?? 0),
        totalWorkspaces: subs.length,
        activePaid,
        trialing,
        trialsExpiring7d,
        expired,
        canceled,
        pastDue,
        suspended,
        trialConversionRate,
      },
      plans,
      subscribers,
      pagination: { page: safePage, pageSize, total, totalPages },
      recentInvoices: invoices,
    });
  }),
);

adminSubscriptionsRouter.get(
  '/:companyId/detail',
  ah(async (req, res) => {
    const companyId = req.params.companyId;
    const company = await prisma.company.findUnique({
      where: { id: companyId },
      include: { createdBy: { select: { id: true, name: true, email: true } } },
    });
    if (!company) throw new HttpError(404, 'Workspace not found');

    const [dashboard, auditLogs] = await Promise.all([
      getSubscriptionDashboard(companyId),
      prisma.auditLog.findMany({
        where: {
          companyId,
          OR: [{ action: { startsWith: 'subscription.' } }, { action: { startsWith: 'admin.' } }],
        },
        include: { actor: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
    ]);

    const sub = dashboard.subscription;
    const canExtendTrial = sub.status === 'TRIALING' || (sub.status === 'EXPIRED' && sub.plan.code === 'free_trial');

    res.json({
      company: {
        id: company.id,
        name: company.name,
        displayName: company.displayName,
        slug: company.slug,
        industry: company.industry,
        country: company.country,
        baseCurrency: company.baseCurrency,
        createdAt: company.createdAt,
        owner: company.createdBy,
      },
      canExtendTrial,
      ...dashboard,
      auditLogs,
    });
  }),
);

const planUpsertSchema = z.object({
  code: z.string().min(2).max(40).regex(/^[a-z0-9_]+$/),
  name: z.string().min(2).max(80),
  nameKm: z.string().max(120).optional().nullable(),
  description: z.string().max(300).optional().nullable(),
  descriptionKm: z.string().max(300).optional().nullable(),
  monthlyPriceCents: z.number().int().min(0),
  annualPriceCents: z.number().int().min(0),
  isCustomPrice: z.boolean().default(false),
  trialDays: z.number().int().min(0).max(90).default(0),
  isActive: z.boolean().default(true),
  isPublic: z.boolean().default(true),
  sortOrder: z.number().int().default(10),
  entitlements: z.record(z.unknown()),
  preserveExistingSubscribers: z.boolean().optional(),
});

adminSubscriptionsRouter.post(
  '/plans',
  ah(async (req, res) => {
    const { preserveExistingSubscribers: _ignore, ...body } = planUpsertSchema.parse(req.body);
    const plan = await prisma.subscriptionPlan.create({
      data: { ...body, entitlements: body.entitlements as object },
    });
    await audit(req, 'admin.plan_created', 'subscription_plan', plan.id, { code: plan.code });
    res.status(201).json({ plan });
  }),
);

adminSubscriptionsRouter.patch(
  '/plans/:id',
  ah(async (req, res) => {
    const { preserveExistingSubscribers = true, ...body } = planUpsertSchema.partial().parse(req.body);
    const existing = await prisma.subscriptionPlan.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new HttpError(404, 'Plan not found');

    // Grandfather existing ACTIVE paid subscribers so contractual entitlements are not altered unexpectedly
    let grandfatheredCount = 0;
    if (preserveExistingSubscribers && body.entitlements) {
      const affected = await prisma.workspaceSubscription.findMany({
        where: { planId: existing.id, status: 'ACTIVE', customEntitlements: { equals: null as unknown as undefined } },
        select: { id: true },
      });
      if (affected.length > 0) {
        await prisma.workspaceSubscription.updateMany({
          where: { id: { in: affected.map((a) => a.id) } },
          data: { customEntitlements: existing.entitlements as object },
        });
        grandfatheredCount = affected.length;
      }
    }

    const plan = await prisma.subscriptionPlan.update({
      where: { id: req.params.id },
      data: {
        ...body,
        // Merge so limits the editor doesn't show (documents, forms, products…) are kept instead of silently reset to defaults
        ...(body.entitlements
          ? { entitlements: { ...((existing.entitlements as Record<string, unknown> | null) ?? {}), ...(body.entitlements as Record<string, unknown>) } as object }
          : {}),
      },
    });
    await audit(req, 'admin.plan_updated', 'subscription_plan', plan.id, { ...(body as Record<string, unknown>), grandfatheredCount });
    res.json({ plan, grandfatheredCount });
  }),
);

adminSubscriptionsRouter.post(
  '/:companyId/extend-trial',
  ah(async (req, res) => {
    const { days, reason } = z.object({ days: z.number().int().min(1).max(90), reason: z.string().max(200).optional() }).parse(req.body);
    const sub = await getActiveSubscription(req.params.companyId);

    // Eligibility guard: prevent trial extensions for active paid, canceled, or suspended subscriptions
    if (sub.status === 'ACTIVE') {
      throw new HttpError(400, 'Cannot extend trial for an active paid subscription.');
    }
    if (sub.status === 'CANCELED') {
      throw new HttpError(400, 'Cannot extend trial for a canceled subscription. Reactivate or change plan instead.');
    }
    if (sub.status === 'SUSPENDED') {
      throw new HttpError(400, 'Cannot extend trial for a suspended subscription. Unsuspend first.');
    }

    const base = sub.trialEndsAt && sub.trialEndsAt.getTime() > Date.now() ? sub.trialEndsAt : new Date();
    const newEnd = new Date(base.getTime() + days * 86400_000);
    const updated = await prisma.workspaceSubscription.update({
      where: { id: sub.id },
      data: {
        status: 'TRIALING',
        trialEndsAt: newEnd,
        currentPeriodEnd: newEnd,
        gracePeriodEndsAt: null,
        trialReminder7dSentAt: null,
        trialReminder2dSentAt: null,
      },
      include: { plan: true },
    });
    await audit(req, 'admin.trial_extended', 'workspace_subscription', sub.id, { days, reason, newEnd, companyId: req.params.companyId });
    res.json({ subscription: updated });
  }),
);

adminSubscriptionsRouter.post(
  '/:companyId/suspend',
  ah(async (req, res) => {
    const { reason } = z.object({ reason: z.string().min(2).max(200).default('Policy violation') }).parse(req.body ?? {});
    const sub = await getActiveSubscription(req.params.companyId);
    const updated = await prisma.workspaceSubscription.update({
      where: { id: sub.id },
      data: { status: 'SUSPENDED', suspendedAt: new Date(), suspendReason: reason },
      include: { plan: true },
    });
    await audit(req, 'admin.subscription_suspended', 'workspace_subscription', sub.id, { reason, companyId: req.params.companyId });
    res.json({ subscription: updated });
  }),
);

adminSubscriptionsRouter.post(
  '/:companyId/unsuspend',
  ah(async (req, res) => {
    const sub = await getActiveSubscription(req.params.companyId);
    const nextStatus = sub.plan.code === 'free_trial' ? 'TRIALING' : 'ACTIVE';
    const updated = await prisma.workspaceSubscription.update({
      where: { id: sub.id },
      data: { status: nextStatus, suspendedAt: null, suspendReason: null },
      include: { plan: true },
    });
    await audit(req, 'admin.subscription_unsuspended', 'workspace_subscription', sub.id, { companyId: req.params.companyId });
    res.json({ subscription: updated });
  }),
);

adminSubscriptionsRouter.post(
  '/:companyId/reactivate',
  ah(async (req, res) => {
    const sub = await getActiveSubscription(req.params.companyId);
    if (sub.status === 'ACTIVE' || sub.status === 'TRIALING') {
      throw new HttpError(400, `Subscription is already ${sub.status.toLowerCase()}.`);
    }
    const now = new Date();
    const isTrialPlan = sub.plan.code === 'free_trial';
    const nextStatus = isTrialPlan ? 'TRIALING' : 'ACTIVE';
    const periodDays = isTrialPlan ? 14 : sub.billingCycle === 'ANNUAL' ? 365 : 30;
    const newEnd = new Date(now.getTime() + periodDays * 86400_000);

    const updated = await prisma.workspaceSubscription.update({
      where: { id: sub.id },
      data: {
        status: nextStatus,
        suspendedAt: null,
        suspendReason: null,
        canceledAt: null,
        cancelAtPeriodEnd: false,
        gracePeriodEndsAt: null,
        currentPeriodStart: now,
        currentPeriodEnd: newEnd,
        ...(isTrialPlan ? { trialEndsAt: newEnd } : {}),
      },
      include: { plan: true },
    });
    await audit(req, 'admin.subscription_reactivated', 'workspace_subscription', sub.id, { previousStatus: sub.status, nextStatus, companyId: req.params.companyId });
    res.json({ subscription: updated });
  }),
);

adminSubscriptionsRouter.patch(
  '/:companyId/entitlements',
  ah(async (req, res) => {
    const { planCode, billingCycle, customEntitlements } = z
      .object({
        planCode: z.string().optional(),
        billingCycle: z.enum(['MONTHLY', 'ANNUAL']).optional(),
        customEntitlements: z.record(z.unknown()).nullable().optional(),
      })
      .parse(req.body);

    const sub = await getActiveSubscription(req.params.companyId);
    let planId = sub.planId;
    let status = sub.status;
    const nextCycle = billingCycle ?? sub.billingCycle;
    let currentPeriodEnd = sub.currentPeriodEnd;

    if (planCode) {
      const p = await prisma.subscriptionPlan.findUnique({ where: { code: planCode } });
      if (!p) throw new HttpError(404, 'Plan not found');
      planId = p.id;
      if (p.code !== 'free_trial') {
        status = 'ACTIVE';
        currentPeriodEnd = new Date(Date.now() + (nextCycle === 'ANNUAL' ? 365 : 30) * 86400_000);
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.workspaceSubscription.update({
        where: { id: sub.id },
        data: {
          planId,
          status,
          billingCycle: nextCycle,
          currentPeriodEnd,
          gracePeriodEndsAt: null,
          cancelAtPeriodEnd: false,
          ...(customEntitlements !== undefined ? { customEntitlements: customEntitlements as object } : {}),
        },
        include: { plan: true },
      });
      // Keep module entitlements in step with the new plan; otherwise modules expired under the old plan stay locked.
      if (planCode && next.status === 'ACTIVE') {
        await syncPlanModulesForAdminPlanChange(tx, {
          companyId: req.params.companyId,
          subscriptionId: sub.id,
          planCode: next.plan.code,
          billingCycle: nextCycle,
          periodEnd: currentPeriodEnd ?? new Date(Date.now() + 30 * 86400_000),
          now: getNow(),
        });
      }
      return next;
    });
    await audit(req, 'admin.entitlements_updated', 'workspace_subscription', sub.id, { planCode, billingCycle: nextCycle, customEntitlements, companyId: req.params.companyId });
    res.json({ subscription: updated });
  }),
);

/**
 * Grant or revoke ONE feature module for ONE workspace (sales deals, pilots, goodwill, or an explicit lock).
 * GRANT  -> ADMIN_GRANT row, free, optionally time-limited; survives renewals and plan changes.
 * REVOKE -> marks the module EXPIRED, which also locks a module the plan would normally include.
 */
adminSubscriptionsRouter.post(
  '/:companyId/modules/:moduleCode',
  ah(async (req, res) => {
    const { action, expiresAt, reason } = z
      .object({
        action: z.enum(['GRANT', 'REVOKE']),
        expiresAt: z.coerce.date().optional().nullable(),
        reason: z.string().trim().max(300).optional(),
      })
      .parse(req.body);
    const { companyId, moduleCode } = req.params;

    await ensureFeatureCatalogSeeded();
    const mod = await prisma.subscriptionFeatureModule.findUnique({ where: { code: moduleCode } });
    if (!mod) throw new HttpError(404, `Unknown feature module "${moduleCode}"`);
    const now = getNow();
    if (action === 'GRANT' && expiresAt && expiresAt.getTime() <= now.getTime()) {
      throw new HttpError(400, 'expiresAt must be in the future');
    }
    const sub = await getActiveSubscription(companyId);

    const entitlement =
      action === 'GRANT'
        ? await prisma.workspaceModuleEntitlement.upsert({
            where: { companyId_moduleCode: { companyId, moduleCode } },
            create: {
              id: randomUUID(),
              companyId,
              subscriptionId: sub.id,
              moduleCode,
              source: 'ADMIN_GRANT',
              status: 'ACTIVE',
              priceCents: 0,
              billingCycle: sub.billingCycle,
              activatedAt: now,
              expiresAt: expiresAt ?? null,
            },
            update: { subscriptionId: sub.id, source: 'ADMIN_GRANT', status: 'ACTIVE', priceCents: 0, activatedAt: now, expiresAt: expiresAt ?? null },
          })
        : await prisma.workspaceModuleEntitlement.upsert({
            where: { companyId_moduleCode: { companyId, moduleCode } },
            create: {
              id: randomUUID(),
              companyId,
              subscriptionId: sub.id,
              moduleCode,
              source: 'ADMIN_GRANT',
              status: 'EXPIRED',
              priceCents: 0,
              billingCycle: sub.billingCycle,
              activatedAt: now,
              expiresAt: now,
            },
            update: { status: 'EXPIRED', expiresAt: now },
          });

    await audit(req, action === 'GRANT' ? 'admin.module_granted' : 'admin.module_revoked', 'workspace_module_entitlement', entitlement.id, {
      companyId,
      moduleCode,
      expiresAt: expiresAt ?? null,
      reason,
    });
    const resolved = await resolveWorkspaceEntitlements(companyId);
    res.json({ entitlement, module: resolved.modules[moduleCode as keyof typeof resolved.modules] ?? null });
  }),
);
