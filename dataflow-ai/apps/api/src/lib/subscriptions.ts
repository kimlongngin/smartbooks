import { randomUUID } from 'node:crypto';
import { Prisma, type BillingCycle, type SubscriptionPlan, type SubscriptionStatus, type WorkspaceSubscription } from '@prisma/client';
import { getSetting, prisma, HttpError } from './core';
import { getPaymentProvider } from './paymentProvider';
import {
  calculateModularQuote,
  computeBusinessIdentityHash,
  ensureFeatureCatalogSeeded,
  getNow,
  syncEntitlementsOnVerifiedPayment,
  syncPlanModulesForAdminPlanChange,
} from './entitlements';
import { FEATURE_MIN_PLAN, FREE_PLAN_CODE, newPlanModules } from './planCatalog';
import { freeCustomEntitlements, trialDaysFor } from './launchOffer';

async function writeAudit(data: { actorId?: string; companyId?: string; action: string; entityType: string; entityId?: string; details?: Record<string, unknown> }) {
  await prisma.auditLog.create({
    data: {
      actorId: data.actorId ?? null,
      companyId: data.companyId ?? null,
      action: data.action,
      entityType: data.entityType,
      entityId: data.entityId ?? null,
      details: (data.details ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  });
}

export interface PlanEntitlements {
  maxWorkspaces: number; // -1 = unlimited
  maxMembers: number;
  maxEmployeeSeats: number; // Independent Employee Self-Service (ESS) seats (-1 = unlimited)
  maxUploadsPerMonth: number;
  maxFileSizeMb: number;
  maxStorageMb: number;
  maxDashboards: number;
  maxAiRequestsPerMonth: number;
  maxEtlRunsPerMonth: number;
  /** Own limit so payroll can be priced independently of ETL. Falls back to maxEtlRunsPerMonth when a plan doesn't set it. */
  maxPayrollRunsPerMonth: number;
  scheduledRefreshes: boolean;
  apiConnections: boolean;
  exportFormats: string[];
  customDashboardEditing: boolean;
  advancedRbac: boolean;
  // Smart Forms configurable plan limits
  maxForms: number;
  maxFormSubmissionsPerMonth: number;
  maxFormDesigners: number;
  maxFormAttachmentStorageMb: number;
  formApprovalWorkflows: boolean;
  aiFormGeneration: boolean;
  formDashboardAutomation: boolean;
  publicFormAccess: boolean;
  // Document Studio configurable plan limits
  maxDocumentTemplates: number;
  maxDocumentsPerMonth: number;
  documentAutomation: boolean;
  // Sales & Social Commerce entitlements
  maxProducts: number;
  socialPublishingEnabled: boolean;
  maxSocialAccounts: number;
  /** Own limit so social publishing can be priced independently of documents. Falls back to maxDocumentsPerMonth when a plan doesn't set it. */
  maxSocialPostsPerMonth: number;
  // AutoBooks plan limits (-1 = unlimited)
  maxBranches: number;
  maxWarehouses: number;
  /** Sales orders created in one calendar month. */
  maxSalesPerMonth: number;
  /** Active employees on payroll. */
  maxPayrollEmployees: number;
  /** POS extras: the customer screen and split payments. */
  posAdvanced: boolean;
  /** Selling at the till with no internet (queued, then synced). */
  offlinePos: boolean;
  tableOrdering: boolean;
  stockTransfers: boolean;
  /** AI sales agent drafts replies in the inbox (Suggest mode). */
  aiSalesAgent: boolean;
  /** AI sales agent may answer customers on its own (otherwise it only suggests replies). */
  aiAgentAuto: boolean;
  voiceInbox: boolean;
  scheduledReports: boolean;
  customReports: boolean;
  /** AI Video Flow (paid Gemini images and videos). In no plan: turned on for one company with custom entitlements. */
  aiVideoFlow: boolean;
  /** Receipts carry "Powered by AutoBooks". */
  poweredByBranding: boolean;
}

export const DEFAULT_ENTITLEMENTS: PlanEntitlements = {
  maxWorkspaces: 2,
  maxMembers: 5,
  maxEmployeeSeats: 25,
  maxUploadsPerMonth: 25,
  maxFileSizeMb: 25,
  maxStorageMb: 250,
  maxDashboards: 10,
  maxAiRequestsPerMonth: 20,
  maxEtlRunsPerMonth: 30,
  maxPayrollRunsPerMonth: 30,
  scheduledRefreshes: true,
  apiConnections: true,
  exportFormats: ['csv', 'xlsx', 'pdf'],
  customDashboardEditing: true,
  advancedRbac: true,
  maxForms: 10,
  maxFormSubmissionsPerMonth: 500,
  maxFormDesigners: 5,
  maxFormAttachmentStorageMb: 200,
  formApprovalWorkflows: true,
  aiFormGeneration: true,
  formDashboardAutomation: true,
  publicFormAccess: true,
  maxDocumentTemplates: 25,
  maxDocumentsPerMonth: 500,
  documentAutomation: true,
  maxProducts: -1,
  socialPublishingEnabled: true,
  maxSocialAccounts: 5,
  maxSocialPostsPerMonth: 500,
  maxBranches: -1,
  maxWarehouses: -1,
  maxSalesPerMonth: -1,
  maxPayrollEmployees: -1,
  posAdvanced: true,
  offlinePos: true,
  tableOrdering: true,
  stockTransfers: true,
  aiSalesAgent: true,
  aiAgentAuto: true,
  voiceInbox: true,
  scheduledReports: true,
  customReports: true,
  aiVideoFlow: false,
  poweredByBranding: false,
};

/** Riel per US dollar for plan prices and KHQR plan payments in riel (Admin → Subscriptions; default 4,100). */
export const SUBSCRIPTION_KHR_RATE_KEY = 'billing.khr_per_usd';
export async function getSubscriptionKhrRate(): Promise<number> {
  const v = Number(await getSetting<number>(SUBSCRIPTION_KHR_RATE_KEY, 4100).catch(() => 4100));
  return Number.isFinite(v) && v >= 1000 && v <= 10000 ? Math.round(v) : 4100;
}

export const GRACE_PERIOD_DAYS = Number(process.env.SUBSCRIPTION_GRACE_DAYS ?? 14);
export const RETENTION_DAYS = Number(process.env.SUBSCRIPTION_RETENTION_DAYS ?? 60);

export function currentPeriodKey(now = getNow()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function resolveEntitlements(plan: Pick<SubscriptionPlan, 'entitlements'>, custom?: Prisma.JsonValue | null): PlanEntitlements {
  const base = (plan.entitlements && typeof plan.entitlements === 'object' ? plan.entitlements : {}) as Partial<PlanEntitlements>;
  const overrides = (custom && typeof custom === 'object' ? custom : {}) as Partial<PlanEntitlements>;
  const merged: PlanEntitlements = {
    ...DEFAULT_ENTITLEMENTS,
    ...base,
    ...overrides,
    exportFormats: Array.isArray(overrides.exportFormats)
      ? overrides.exportFormats
      : Array.isArray(base.exportFormats)
        ? base.exportFormats
        : DEFAULT_ENTITLEMENTS.exportFormats,
  };
  // Backward compatible: plans created before these limits existed keep their previous (shared) behaviour.
  merged.maxPayrollRunsPerMonth = overrides.maxPayrollRunsPerMonth ?? base.maxPayrollRunsPerMonth ?? merged.maxEtlRunsPerMonth;
  merged.maxSocialPostsPerMonth = overrides.maxSocialPostsPerMonth ?? base.maxSocialPostsPerMonth ?? merged.maxDocumentsPerMonth;
  return merged;
}

export type SubWithPlan = WorkspaceSubscription & { plan: SubscriptionPlan };

// A new workspace's first page load asks for its subscription from several requests at once; they share one start.
const trialStarts = new Map<string, Promise<SubWithPlan>>();

/** Start a single 14-day Free Trial for a newly created workspace. Prevents repeat trials on the same workspace or legal business identity. */
export function startWorkspaceTrial(companyId: string): Promise<SubWithPlan> {
  const running = trialStarts.get(companyId);
  if (running) return running;
  const start = createWorkspaceTrial(companyId)
    .catch(async (err) => {
      // Another API process created it first: use that one.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const existing = await prisma.workspaceSubscription.findUnique({ where: { companyId }, include: { plan: true } });
        if (existing) return existing;
      }
      throw err;
    })
    .finally(() => trialStarts.delete(companyId));
  trialStarts.set(companyId, start);
  return start;
}

async function createWorkspaceTrial(companyId: string): Promise<SubWithPlan> {
  await ensureFeatureCatalogSeeded();
  const existing = await prisma.workspaceSubscription.findUnique({ where: { companyId }, include: { plan: true } });
  if (existing) return existing;

  const [trialPlan, company] = await Promise.all([
    prisma.subscriptionPlan.findUnique({ where: { code: 'free_trial' } }).then(
      (p) => p ?? prisma.subscriptionPlan.findFirst({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
    ),
    prisma.company.findUnique({
      where: { id: companyId },
      select: { taxIdentifier: true, registrationNumber: true, createdById: true, createdBy: { select: { role: { select: { name: true } } } } },
    }),
  ]);

  if (!trialPlan) {
    throw new HttpError(500, 'No subscription plans configured in database');
  }

  const now = getNow();
  const bizHash = computeBusinessIdentityHash(company?.taxIdentifier, company?.registrationNumber);
  const priorTrialForBusiness = bizHash
    ? await prisma.workspaceSubscription.findFirst({ where: { businessIdentityHash: bizHash, trialUsed: true }, select: { id: true } })
    : null;

  const trialDays = await trialDaysFor(trialPlan.trialDays);

  // One free trial per account: every company the same person creates shares their first trial's days.
  // (Platform admins setting up workspaces for customers are exempt.)
  const creatorIsPlatformAdmin = company?.createdBy?.role?.name === 'ADMIN';
  const firstAccountTrial =
    company?.createdById && !creatorIsPlatformAdmin
      ? await prisma.workspaceSubscription.findFirst({
          where: { trialUsed: true, trialStartsAt: { not: null }, companyId: { not: companyId }, company: { createdById: company.createdById } },
          orderBy: { trialStartsAt: 'asc' },
          select: { trialStartsAt: true },
        })
      : null;
  const accountTrialEndsAt = firstAccountTrial?.trialStartsAt ? new Date(firstAccountTrial.trialStartsAt.getTime() + trialDays * 86400_000) : null;
  const accountTrialUsedUp = Boolean(accountTrialEndsAt && accountTrialEndsAt.getTime() <= now.getTime());

  const notEligible = Boolean(priorTrialForBusiness) || accountTrialUsedUp;
  if (notEligible) {
    const freePlan = await prisma.subscriptionPlan.findUnique({ where: { code: FREE_PLAN_CODE } });
    if (freePlan) {
      const freeSub = await prisma.workspaceSubscription.create({
        data: {
          companyId,
          planId: freePlan.id,
          status: 'ACTIVE',
          billingCycle: 'MONTHLY',
          trialUsed: true,
          currentPeriodStart: now,
          currentPeriodEnd: FREE_PERIOD_END,
          businessIdentityHash: bizHash,
          customEntitlements: await freeCustomEntitlements(companyId),
        },
        include: { plan: true },
      });
      await prisma.workspaceModuleEntitlement.createMany({
        data: newPlanModules(FREE_PLAN_CODE).map((code) => ({
          companyId,
          subscriptionId: freeSub.id,
          moduleCode: code,
          source: 'PLAN' as const,
          status: 'ACTIVE' as const,
          priceCents: 0,
          billingCycle: 'MONTHLY' as const,
          activatedAt: now,
          expiresAt: FREE_PERIOD_END,
        })),
        skipDuplicates: true,
      });
      await prisma.subscriptionNotification.create({
        data: {
          companyId,
          type: 'TRIAL_NOT_ELIGIBLE',
          message: priorTrialForBusiness
            ? 'This registered business already used its free trial, so this company starts on the Free plan. Upgrade any time in Billing & Plan.'
            : 'Your account already used its free trial, so this company starts on the Free plan. Upgrade any time in Billing & Plan.',
        },
      });
      return freeSub;
    }
  }
  const trialEndsAt = notEligible ? now : accountTrialEndsAt ?? new Date(now.getTime() + trialDays * 86400_000);
  const initialStatus: SubscriptionStatus = notEligible ? 'EXPIRED' : 'TRIALING';

  const sub = await prisma.workspaceSubscription.create({
    data: {
      companyId,
      planId: trialPlan.id,
      status: initialStatus,
      billingCycle: 'MONTHLY',
      trialStartsAt: now,
      trialEndsAt,
      trialUsed: true,
      currentPeriodStart: now,
      currentPeriodEnd: trialEndsAt,
      // Nothing to preserve in a brand-new workspace that never had a trial: no read-only grace period.
      gracePeriodEndsAt: notEligible ? now : null,
      businessIdentityHash: bizHash,
    },
    include: { plan: true },
  });

  if (initialStatus === 'TRIALING') {
    const trialModules = await prisma.subscriptionFeatureModule.findMany({ where: { isActive: true, isTrialEligible: true } });
    if (trialModules.length > 0) {
      await prisma.workspaceModuleEntitlement.createMany({
        data: trialModules.map((m) => ({
          companyId,
          subscriptionId: sub.id,
          moduleCode: m.code,
          source: 'TRIAL',
          status: 'ACTIVE',
          priceCents: 0,
          billingCycle: 'MONTHLY',
          activatedAt: now,
          expiresAt: trialEndsAt,
        })),
        skipDuplicates: true,
      });
    }
  } else {
    await prisma.subscriptionNotification.create({
      data: {
        companyId,
        type: 'TRIAL_NOT_ELIGIBLE',
        message: priorTrialForBusiness
          ? 'A free trial was already used for this registered business identity. Choose a plan in Billing & Plan.'
          : 'Your account already used its free trial. Choose a plan in Billing & Plan.',
      },
    });
  }

  return sub;
}

/**
 * The paid period a verified payment buys. Paying early for the same plan adds the time on after the current
 * period (nothing is lost); a new plan (upgrade) starts now.
 */
export async function paidPeriodFor(subscriptionId: string, targetPlanId: string | null, cycle: BillingCycle, now: Date) {
  const cur = await prisma.workspaceSubscription.findUnique({ where: { id: subscriptionId }, select: { planId: true, status: true, currentPeriodEnd: true } });
  const days = cycle === 'ANNUAL' ? 365 : 30;
  const samePlan = Boolean(cur && (!targetPlanId || cur.planId === targetPlanId));
  const renewing = samePlan && cur!.status === 'ACTIVE' && cur!.currentPeriodEnd.getTime() > now.getTime();
  const start = renewing ? cur!.currentPeriodEnd : now;
  return { start, end: new Date(start.getTime() + days * 86400_000), planChanged: !samePlan };
}

/**
 * Plans a company may pay for: the public paid plans, or the plan it is already on (renewing an old plan).
 * Free needs no payment (choose it as a change at period end); Enterprise is agreed with sales.
 */
export async function assertPurchasablePlan(companyId: string, planCode: string): Promise<void> {
  const plan = await prisma.subscriptionPlan.findUnique({ where: { code: planCode } });
  if (!plan || !plan.isActive) throw new HttpError(404, `Plan "${planCode}" was not found.`);
  if (plan.code === FREE_PLAN_CODE || plan.code === 'free_trial') throw new HttpError(400, 'The Free plan needs no payment.');
  if (plan.isCustomPrice) throw new HttpError(400, 'Enterprise is set up with our sales team. Please contact us.');
  if (!plan.isPublic) {
    const sub = await prisma.workspaceSubscription.findUnique({ where: { companyId }, select: { planId: true } });
    if (sub?.planId !== plan.id) throw new HttpError(400, 'This plan is no longer sold. Please choose one of the current plans.');
  }
}

/** Days of normal use after a missed or failed renewal before the company moves to Free. */
export const PAST_DUE_DAYS = Number(process.env.SUBSCRIPTION_PAST_DUE_DAYS ?? 7);
const FREE_PERIOD_END = new Date(Date.UTC(2099, 11, 31));

/**
 * Moves a company to the Free plan. It keeps selling; data from paid modules stays readable and exportable for
 * RETENTION_DAYS. Safe when several requests arrive at once: only the first one changes anything.
 */
export async function moveToFreePlan(sub: SubWithPlan, notice: { type: string; message: string } | null): Promise<SubWithPlan> {
  await ensureFeatureCatalogSeeded();
  const free = await prisma.subscriptionPlan.findUnique({ where: { code: FREE_PLAN_CODE } });
  if (!free) return sub;
  const now = getNow();
  const freeModules = newPlanModules(FREE_PLAN_CODE);
  const freeCustom = await freeCustomEntitlements(sub.companyId);
  const moved = await prisma.$transaction(async (tx) => {
    const n = await tx.workspaceSubscription.updateMany({
      where: { id: sub.id, status: sub.status, planId: sub.planId },
      data: {
        planId: free.id,
        status: 'ACTIVE',
        billingCycle: 'MONTHLY',
        currentPeriodStart: now,
        currentPeriodEnd: FREE_PERIOD_END,
        gracePeriodEndsAt: null,
        cancelAtPeriodEnd: false,
        customEntitlements: freeCustom,
        extraSeats: 0,
        pendingChange: Prisma.DbNull,
      },
    });
    if (n.count === 0) return false;
    await tx.workspaceModuleEntitlement.updateMany({
      where: { companyId: sub.companyId, source: { not: 'ADMIN_GRANT' }, moduleCode: { notIn: freeModules }, status: { in: ['ACTIVE', 'SCHEDULED_REMOVAL'] } },
      data: { status: 'EXPIRED', expiresAt: now },
    });
    await syncPlanModulesForAdminPlanChange(tx, {
      companyId: sub.companyId,
      subscriptionId: sub.id,
      planCode: FREE_PLAN_CODE,
      billingCycle: 'MONTHLY',
      periodEnd: FREE_PERIOD_END,
      now,
    });
    if (notice) await tx.subscriptionNotification.create({ data: { companyId: sub.companyId, type: notice.type, message: notice.message } });
    return true;
  });
  const fresh = await prisma.workspaceSubscription.findUnique({ where: { id: sub.id }, include: { plan: true } });
  if (moved) {
    await writeAudit({
      companyId: sub.companyId,
      action: 'subscription.moved_to_free',
      entityType: 'workspace_subscription',
      entityId: sub.id,
      details: { fromPlan: sub.plan.code, fromStatus: sub.status, reason: notice?.type ?? null },
    }).catch(() => undefined);
  }
  return fresh ?? sub;
}

const FREE_NOTE = `You are on the Free plan now and can keep selling. Records from paid features stay read-only and can be exported for ${RETENTION_DAYS} days. Upgrade any time in Billing & Plan.`;

async function remindOnce(companyId: string, type: string, since: Date, message: string) {
  const sent = await prisma.subscriptionNotification.findFirst({ where: { companyId, type, createdAt: { gte: since } }, select: { id: true } });
  if (!sent) await prisma.subscriptionNotification.create({ data: { companyId, type, message } });
}

/**
 * Loads the workspace subscription and applies request-time lifecycle changes:
 * - Trial reminders at 7, 3 and 1 days left; when the trial ends the company moves to Free
 * - Renewal reminders at 7, 3 and 1 days before a paid period ends
 * - A paid period that ends unpaid (or a failed payment) gives PAST_DUE with PAST_DUE_DAYS of normal use, then Free
 * - Cancel at period end (or a scheduled change to Free) moves to Free when the period ends
 * - Old EXPIRED / CANCELED companies move to Free on their next visit
 */
export async function getActiveSubscription(companyId: string): Promise<SubWithPlan> {
  let sub = await prisma.workspaceSubscription.findUnique({ where: { companyId }, include: { plan: true } });
  if (!sub) {
    sub = await startWorkspaceTrial(companyId);
  }

  const now = getNow();
  const trialDays =
    sub.trialStartsAt && sub.trialEndsAt
      ? Math.max(1, Math.round((sub.trialEndsAt.getTime() - sub.trialStartsAt.getTime()) / 86400_000))
      : sub.plan.trialDays > 0
        ? sub.plan.trialDays
        : 14;

  if (sub.status === 'TRIALING' && sub.trialEndsAt) {
    const msLeft = sub.trialEndsAt.getTime() - now.getTime();
    const daysLeft = Math.ceil(msLeft / 86400_000);

    if (msLeft <= 0) {
      await prisma.workspaceModuleEntitlement.updateMany({
        where: { companyId, source: 'TRIAL', status: 'ACTIVE' },
        data: { status: 'EXPIRED', expiresAt: sub.trialEndsAt },
      });
      sub = await moveToFreePlan(sub, { type: 'TRIAL_EXPIRED', message: `Your ${trialDays}-day free trial has ended. ${FREE_NOTE}` });
    } else if (daysLeft <= 1 && !sub.trialReminder1dSentAt) {
      sub = await prisma.workspaceSubscription.update({
        where: { id: sub.id },
        data: { trialReminder1dSentAt: now },
        include: { plan: true },
      });
      await prisma.subscriptionNotification.create({
        data: {
          companyId,
          type: 'TRIAL_1D',
          message: `Last day of your ${trialDays}-day free trial. Choose a plan today to keep Business features; otherwise you move to Free tomorrow.`,
        },
      });
    } else if (daysLeft <= 3 && !sub.trialReminder3dSentAt) {
      sub = await prisma.workspaceSubscription.update({
        where: { id: sub.id },
        data: { trialReminder3dSentAt: now, trialReminder2dSentAt: sub.trialReminder2dSentAt ?? now },
        include: { plan: true },
      });
      await prisma.subscriptionNotification.create({
        data: {
          companyId,
          type: 'TRIAL_3D',
          message: `${daysLeft} days left in your free trial. Choose a plan in Billing & Plan to keep accounting, payroll and the AI agent.`,
        },
      });
    } else if (daysLeft <= 7 && !sub.trialReminder7dSentAt) {
      sub = await prisma.workspaceSubscription.update({
        where: { id: sub.id },
        data: { trialReminder7dSentAt: now },
        include: { plan: true },
      });
      await prisma.subscriptionNotification.create({
        data: {
          companyId,
          type: 'TRIAL_7D',
          message: `${daysLeft} days left in your free trial. See the plans in Billing & Plan.`,
        },
      });
    }
  } else if (sub.status === 'ACTIVE' && sub.plan.code !== FREE_PLAN_CODE) {
    const msLeft = sub.currentPeriodEnd.getTime() - now.getTime();
    const pending = sub.pendingChange as { planCode?: string } | null;
    if (msLeft <= 0) {
      if (sub.cancelAtPeriodEnd || pending?.planCode === FREE_PLAN_CODE) {
        sub = await moveToFreePlan(sub, { type: 'SUBSCRIPTION_CANCELED', message: `Your ${sub.plan.name} plan ended as planned. ${FREE_NOTE}` });
      } else {
        const graceEnds = new Date(Math.max(sub.currentPeriodEnd.getTime(), now.getTime() - PAST_DUE_DAYS * 86400_000) + PAST_DUE_DAYS * 86400_000);
        if (graceEnds.getTime() <= now.getTime()) {
          sub = await moveToFreePlan(sub, { type: 'RENEWAL_EXPIRED', message: `Your ${sub.plan.name} plan was not renewed. ${FREE_NOTE}` });
        } else {
          sub = await prisma.workspaceSubscription.update({
            where: { id: sub.id },
            data: { status: 'PAST_DUE', gracePeriodEndsAt: graceEnds },
            include: { plan: true },
          });
          await prisma.subscriptionNotification.create({
            data: {
              companyId,
              type: 'RENEWAL_DUE',
              message: `Your ${sub.plan.name} plan is due for payment. Everything keeps working for ${PAST_DUE_DAYS} days; pay with KHQR in Billing & Plan to keep it. After that the company moves to Free.`,
            },
          });
        }
      }
    } else if (!sub.cancelAtPeriodEnd && !sub.plan.isCustomPrice) {
      const daysLeft = Math.ceil(msLeft / 86400_000);
      const step = daysLeft <= 1 ? 1 : daysLeft <= 3 ? 3 : daysLeft <= 7 ? 7 : 0;
      if (step) {
        await remindOnce(
          companyId,
          `RENEWAL_${step}D`,
          sub.currentPeriodStart,
          step === 1
            ? `Your ${sub.plan.name} plan renews tomorrow. Pay with KHQR in Billing & Plan to keep it running.`
            : `Your ${sub.plan.name} plan renews in ${daysLeft} days. Pay with KHQR in Billing & Plan.`,
        );
      }
    }
  } else if (sub.status === 'PAST_DUE') {
    if (!sub.gracePeriodEndsAt) {
      sub = await prisma.workspaceSubscription.update({
        where: { id: sub.id },
        data: { gracePeriodEndsAt: new Date(now.getTime() + PAST_DUE_DAYS * 86400_000) },
        include: { plan: true },
      });
    } else if (sub.gracePeriodEndsAt.getTime() <= now.getTime()) {
      sub = await moveToFreePlan(sub, { type: 'RENEWAL_EXPIRED', message: `Payment for your ${sub.plan.name} plan was not received. ${FREE_NOTE}` });
    }
  } else if (sub.status === 'EXPIRED' || sub.status === 'CANCELED') {
    sub = await moveToFreePlan(sub, { type: 'MOVED_TO_FREE', message: FREE_NOTE });
  }

  return sub;
}

export function isReadOnlyStatus(status: SubscriptionStatus): boolean {
  return status === 'EXPIRED' || status === 'CANCELED' || status === 'SUSPENDED';
}

/** Verify workspace is allowed to perform write operations (uploads, ETL, AI, editing). */
export async function assertWriteAllowed(companyId: string): Promise<{ sub: SubWithPlan; entitlements: PlanEntitlements }> {
  const sub = await getActiveSubscription(companyId);
  if (sub.status === 'SUSPENDED') {
    throw new HttpError(403, `Workspace subscription is suspended${sub.suspendReason ? `: ${sub.suspendReason}` : ''}. Contact support.`);
  }
  if (sub.status === 'EXPIRED' || sub.status === 'CANCELED') {
    throw new HttpError(402, `Subscription is ${sub.status.toLowerCase()}. Existing dashboards are read-only and exports remain available. Upgrade your plan to continue.`);
  }
  return { sub, entitlements: resolveEntitlements(sub.plan, sub.customEntitlements) };
}

export type BooleanFeature = {
  [K in keyof PlanEntitlements]: PlanEntitlements[K] extends boolean ? K : never;
}[keyof PlanEntitlements];

const FEATURE_LABEL: Partial<Record<BooleanFeature, { en: string; km: string; plural?: boolean }>> = {
  posAdvanced: { en: 'The customer screen and split payments', km: 'អេក្រង់អតិថិជន និងការបង់ច្រើនវិធី', plural: true },
  offlinePos: { en: 'Selling with no internet', km: 'ការលក់ពេលគ្មានអ៊ីនធឺណិត' },
  tableOrdering: { en: 'Table ordering', km: 'ការកុម្ម៉ង់តាមតុ' },
  stockTransfers: { en: 'Stock transfers between warehouses', km: 'ការផ្ទេរស្តុករវាងឃ្លាំង', plural: true },
  aiSalesAgent: { en: 'The AI sales agent', km: 'ភ្នាក់ងារលក់ AI' },
  aiAgentAuto: { en: 'AI answering customers on its own (Auto mode)', km: 'AI ឆ្លើយអតិថិជនដោយខ្លួនឯង (ស្វ័យប្រវត្តិ)' },
  voiceInbox: { en: 'Voice messages in the inbox', km: 'សារសំឡេងក្នុងប្រអប់សារ', plural: true },
  scheduledReports: { en: 'Scheduled report emails', km: 'ការផ្ញើរបាយការណ៍តាមកាលវិភាគ', plural: true },
  customReports: { en: 'Custom reports', km: 'របាយការណ៍ផ្ទាល់ខ្លួន', plural: true },
  apiConnections: { en: 'API and webhooks', km: 'API និង webhook', plural: true },
  advancedRbac: { en: 'Advanced permissions', km: 'សិទ្ធិកម្រិតខ្ពស់', plural: true },
  socialPublishingEnabled: { en: 'Social channels', km: 'បណ្ដាញសង្គម', plural: true },
};

/** A 402 that the web app shows with an "Upgrade" button. */
export function upgradeRequired(en: string, km: string, extra: Record<string, unknown> = {}): HttpError {
  return new HttpError(402, `${en} ${km}`, { upgrade: true, messageEn: en, messageKm: km, ...extra });
}

/** Throws an upgrade error when the plan does not include a feature. Works for every plan status except suspended / read-only. */
export async function assertFeatureAllowed(companyId: string, feature: BooleanFeature): Promise<PlanEntitlements> {
  const { entitlements } = await assertWriteAllowed(companyId);
  if (!entitlements[feature]) {
    const label = FEATURE_LABEL[feature] ?? { en: `This feature (${feature})`, km: 'មុខងារនេះ' };
    const plan = FEATURE_MIN_PLAN[feature] ?? { en: 'a higher', km: 'ខ្ពស់ជាង' };
    throw upgradeRequired(
      `${label.en} ${label.plural ? 'are' : 'is'} on the ${plan.en} plan and up. Upgrade in Billing & Plan.`,
      `${label.km} មានក្នុងគម្រោង ${plan.km} ឡើងទៅ។ សូមដំឡើងគម្រោងនៅ វិក្កយបត្រ និងគម្រោង។`,
      { feature, requiredPlan: plan.en },
    );
  }
  return entitlements;
}

/** Plan limits for a company without the write check (for reading limits in a handler that already checked). */
export async function getPlanEntitlements(companyId: string): Promise<{ sub: SubWithPlan; entitlements: PlanEntitlements }> {
  const sub = await getActiveSubscription(companyId);
  return { sub, entitlements: resolveEntitlements(sub.plan, sub.customEntitlements) };
}

/** Verify export format entitlement (always allowed even during EXPIRED grace period so users can export their data). */
export async function assertExportFormatAllowed(companyId: string, format: string): Promise<void> {
  const sub = await getActiveSubscription(companyId);
  if (sub.status === 'SUSPENDED') {
    throw new HttpError(403, 'Workspace is suspended.');
  }
  // During EXPIRED/CANCELED grace period, allow CSV export unconditionally so users can take their data
  if (format === 'csv' && (sub.status === 'EXPIRED' || sub.status === 'CANCELED')) return;
  const entitlements = resolveEntitlements(sub.plan, sub.customEntitlements);
  if (!entitlements.exportFormats.includes(format.toLowerCase())) {
    throw new HttpError(403, `Export format "${format}" is not included in your current plan. Upgrade in Billing & Plan.`);
  }
}

export type QuotaMetric = 'uploads' | 'ai' | 'etl' | 'form_submissions' | 'documents' | 'payroll_runs' | 'social_posts';

const COLUMN_MAP: Record<QuotaMetric, { col: string; entKey: keyof PlanEntitlements; label: string }> = {
  uploads: { col: 'uploads_count', entKey: 'maxUploadsPerMonth', label: 'monthly uploads' },
  ai: { col: 'ai_requests_count', entKey: 'maxAiRequestsPerMonth', label: 'AI replies' },
  etl: { col: 'etl_runs_count', entKey: 'maxEtlRunsPerMonth', label: 'monthly ETL runs' },
  form_submissions: { col: 'form_submissions_count', entKey: 'maxFormSubmissionsPerMonth', label: 'monthly form submissions' },
  documents: { col: 'documents_count', entKey: 'maxDocumentsPerMonth', label: 'monthly generated documents' },
  payroll_runs: { col: 'payroll_runs_count', entKey: 'maxPayrollRunsPerMonth', label: 'monthly payroll runs' },
  social_posts: { col: 'social_posts_count', entKey: 'maxSocialPostsPerMonth', label: 'monthly social posts' },
};

/**
 * Concurrency-safe atomic quota reservation using a single conditional SQL UPDATE.
 * Prevents simultaneous requests/jobs from exceeding monthly limits.
 */
export async function reserveQuota(companyId: string, metric: QuotaMetric, amount = 1): Promise<{ used: number; limit: number }> {
  const { entitlements } = await assertWriteAllowed(companyId);
  const spec = COLUMN_MAP[metric];
  const limit = Number(entitlements[spec.entKey] ?? -1);
  const periodKey = currentPeriodKey();

  // Ensure counter row exists (idempotent upsert)
  await prisma.$executeRawUnsafe(
    `INSERT INTO app.usage_counters (id, company_id, period_key, uploads_count, ai_requests_count, etl_runs_count, storage_bytes, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, 0, 0, 0, 0, NOW())
     ON CONFLICT (company_id, period_key) DO NOTHING`,
    randomUUID(),
    companyId,
    periodKey,
  );

  // Atomic conditional increment: succeeds ONLY if unlimited (-1) OR (current + amount <= limit)
  const rows = await prisma.$queryRawUnsafe<{ used: number }[]>(
    `UPDATE app.usage_counters
     SET ${spec.col} = ${spec.col} + $1, updated_at = NOW()
     WHERE company_id = $2::uuid
       AND period_key = $3
       AND ($4 < 0 OR ${spec.col} + $1 <= $4)
     RETURNING ${spec.col} AS used`,
    amount,
    companyId,
    periodKey,
    limit,
  );

  if (rows.length === 0) {
    throw upgradeRequired(
      `You have used this month's ${spec.label.replace(/^monthly /, '')} (limit ${limit}). Upgrade your plan in Billing & Plan to continue.`,
      `បានប្រើអស់ចំនួនកំណត់ប្រចាំខែ (${limit})។ សូមដំឡើងគម្រោងនៅ វិក្កយបត្រ និងគម្រោង។`,
      { limitKind: metric, limit },
    );
  }
  return { used: Number(rows[0].used), limit };
}

/** Release a previously reserved quota unit if an operation fails before executing. */
export async function releaseQuota(companyId: string, metric: QuotaMetric, amount = 1): Promise<void> {
  const spec = COLUMN_MAP[metric];
  const periodKey = currentPeriodKey();
  await prisma.$executeRawUnsafe(
    `UPDATE app.usage_counters
     SET ${spec.col} = GREATEST(0, ${spec.col} - $1), updated_at = NOW()
     WHERE company_id = $2::uuid AND period_key = $3`,
    amount,
    companyId,
    periodKey,
  );
}

/** Verify file size and workspace storage limits before accepting an upload. */
/** Built-in blueprint dashboards (Payroll / Business BI) come with their modules and do not use the plan's dashboard limit. */
export const BLUEPRINT_DASHBOARD_SOURCES = ['PAYROLL_BI', 'BUSINESS_BI'];
export const countedDashboardsWhere = (companyId: string) => ({
  companyId,
  deletedAt: null,
  sourceType: { notIn: BLUEPRINT_DASHBOARD_SOURCES },
});

/** Reserves one unit of a monthly quota, runs `fn`, and gives the unit back if `fn` fails. */
export async function withQuota<T>(companyId: string, metric: QuotaMetric, fn: () => Promise<T>): Promise<T> {
  await reserveQuota(companyId, metric, 1);
  try {
    return await fn();
  } catch (err) {
    await releaseQuota(companyId, metric, 1).catch(() => undefined);
    throw err;
  }
}

export async function assertFileAndStorageLimits(companyId: string, fileSizeBytes: number): Promise<void> {
  const { entitlements } = await assertWriteAllowed(companyId);
  if (entitlements.maxFileSizeMb > 0 && fileSizeBytes > entitlements.maxFileSizeMb * 1024 * 1024) {
    throw new HttpError(413, `File exceeds your plan limit of ${entitlements.maxFileSizeMb} MB.`);
  }
  if (entitlements.maxStorageMb > 0) {
    const agg = await prisma.uploadedFile.aggregate({ where: { companyId }, _sum: { sizeBytes: true } });
    const currentBytes = Number(agg._sum.sizeBytes ?? 0);
    const maxBytes = entitlements.maxStorageMb * 1024 * 1024;
    if (currentBytes + fileSizeBytes > maxBytes) {
      throw new HttpError(402, `Workspace storage limit (${entitlements.maxStorageMb} MB) exceeded. Upgrade your plan.`);
    }
  }
}

/** Verify dashboard count, business seat quota, or independent employee self-service seat quota. */
export async function assertCountLimit(companyId: string, kind: 'dashboards' | 'members' | 'employee_seats'): Promise<void> {
  const { sub, entitlements } = await assertWriteAllowed(companyId);
  if (kind === 'dashboards') {
    if (entitlements.maxDashboards < 0) return;
    const count = await prisma.dashboard.count({ where: countedDashboardsWhere(companyId) });
    if (count >= entitlements.maxDashboards) {
      throw new HttpError(402, `Dashboard limit (${entitlements.maxDashboards}) reached for your plan.`);
    }
  } else if (kind === 'employee_seats') {
    const limit = entitlements.maxEmployeeSeats ?? 25;
    if (limit < 0) return;
    const count = await prisma.employeeUserLink.count({ where: { companyId, status: { in: ['ACTIVE', 'INVITED'] } } });
    if (count >= limit) {
      throw new HttpError(402, `Employee self-service seat limit (${limit}) reached for your plan. Upgrade in Billing & Plan.`);
    }
  } else {
    if (entitlements.maxMembers < 0) return;
    const effectiveLimit = entitlements.maxMembers + (sub.extraSeats ?? 0);
    const count = await prisma.companyMember.count({ where: { companyId, status: 'ACTIVE', seatClass: 'BUSINESS' } });
    if (count >= effectiveLimit) {
      throw new HttpError(402, `Team seat limit (${effectiveLimit}) reached for your plan. Add extra seats or upgrade in Billing & Plan.`);
    }
  }
}

/** Full subscription + usage + invoices + notifications payload for UI. */
export async function getSubscriptionDashboard(companyId: string) {
  const sub = await getActiveSubscription(companyId);
  const entitlements = resolveEntitlements(sub.plan, sub.customEntitlements);
  const periodKey = currentPeriodKey();

  const [counter, storageAgg, dashboardsCount, membersCount, invoices, notifications] = await Promise.all([
    prisma.usageCounter.findUnique({ where: { companyId_periodKey: { companyId, periodKey } } }),
    prisma.uploadedFile.aggregate({ where: { companyId }, _sum: { sizeBytes: true } }),
    prisma.dashboard.count({ where: { companyId } }),
    prisma.companyMember.count({ where: { companyId, status: 'ACTIVE' } }),
    prisma.billingInvoice.findMany({ where: { companyId }, orderBy: { createdAt: 'desc' }, take: 15 }),
    prisma.subscriptionNotification.findMany({ where: { companyId }, orderBy: { createdAt: 'desc' }, take: 10 }),
  ]);

  const now = getNow().getTime();
  const trialDaysRemaining =
    sub.status === 'TRIALING' && sub.trialEndsAt ? Math.max(0, Math.ceil((sub.trialEndsAt.getTime() - now) / 86400_000)) : 0;

  return {
    subscription: {
      id: sub.id,
      companyId: sub.companyId,
      status: sub.status,
      billingCycle: sub.billingCycle,
      readOnly: isReadOnlyStatus(sub.status),
      trialStartsAt: sub.trialStartsAt,
      trialEndsAt: sub.trialEndsAt,
      trialDaysRemaining,
      trialUsed: sub.trialUsed,
      currentPeriodStart: sub.currentPeriodStart,
      currentPeriodEnd: sub.currentPeriodEnd,
      gracePeriodEndsAt: sub.gracePeriodEndsAt,
      retentionDays: RETENTION_DAYS,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      canceledAt: sub.canceledAt,
      suspendReason: sub.suspendReason,
      plan: sub.plan,
    },
    entitlements,
    usage: {
      periodKey,
      uploadsUsed: counter?.uploadsCount ?? 0,
      aiRequestsUsed: counter?.aiRequestsCount ?? 0,
      etlRunsUsed: counter?.etlRunsCount ?? 0,
      storageBytes: Number(storageAgg._sum.sizeBytes ?? 0),
      dashboardsUsed: dashboardsCount,
      membersUsed: membersCount,
    },
    invoices,
    notifications,
  };
}

/**
 * Initiates an idempotent plan change / checkout.
 * Creates an OPEN invoice + checkout session; does NOT activate paid plans until payment is confirmed via verified webhook.
 */
export async function createPlanCheckout(params: {
  companyId: string;
  actorId: string;
  planCode: string;
  billingCycle: BillingCycle;
  selectedModules?: string[];
  extraSeats?: number;
  promoCode?: string | null;
  idempotencyKey?: string;
  providerName?: string;
}) {
  const sub = await getActiveSubscription(params.companyId);
  const quote = await calculateModularQuote({
    planCode: params.planCode,
    companyId: params.companyId,
    billingCycle: params.billingCycle,
    selectedModules: params.selectedModules,
    extraSeats: params.extraSeats,
    promoCode: params.promoCode,
  });
  if (params.promoCode && quote.promoError) {
    throw new HttpError(400, quote.promoError);
  }

  const idem = params.idempotencyKey?.trim() || `chk_${params.companyId}_${quote.planCode}_${params.billingCycle}_${Date.now()}`;
  const existingInv = await prisma.billingInvoice.findUnique({ where: { idempotencyKey: idem } });
  if (existingInv) {
    return { invoice: existingInv, quote, checkoutUrl: `/app/billing?invoice=${existingInv.id}`, idempotentReplay: true };
  }

  const now = getNow();
  const amountCents = quote.totalPriceCents;
  const invoiceNumber = `INV-${now.getUTCFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`;

  const invoice = await prisma.billingInvoice.create({
    data: {
      companyId: params.companyId,
      subscriptionId: sub.id,
      invoiceNumber,
      amountCents,
      currency: 'USD',
      status: 'OPEN',
      billingCycle: params.billingCycle,
      planCode: quote.planCode,
      selectedModules: quote.effectiveModules as unknown as Prisma.InputJsonValue,
      extraSeats: quote.extraSeats,
      priceBreakdown: quote as unknown as Prisma.InputJsonValue,
      idempotencyKey: idem,
      dueAt: new Date(now.getTime() + 7 * 86400_000),
    },
  });

  const provider = getPaymentProvider(params.providerName);
  const session = await provider.createCheckout({
    companyId: params.companyId,
    invoiceId: invoice.id,
    planCode: quote.planCode,
    billingCycle: params.billingCycle,
    amountCents,
    currency: 'USD',
    idempotencyKey: idem,
  });

  const updated = await prisma.billingInvoice.update({
    where: { id: invoice.id },
    data: { paymentProvider: session.provider, externalPaymentId: session.externalPaymentId },
  });

  await writeAudit({
    actorId: params.actorId,
    companyId: params.companyId,
    action: 'subscription.checkout_created',
    entityType: 'billing_invoice',
    entityId: invoice.id,
    details: { planCode: quote.planCode, billingCycle: params.billingCycle, amountCents, selectedModules: quote.effectiveModules, extraSeats: quote.extraSeats },
  });

  return { invoice: updated, quote, checkoutUrl: session.checkoutUrl, idempotentReplay: false };
}

/**
 * Processes a verified payment webhook idempotently.
 * Paid plans are ONLY activated here after cryptographic signature verification!
 */
export async function processVerifiedWebhook(providerName: string, rawBody: string, signatureHeader: string | undefined) {
  const provider = getPaymentProvider(providerName);
  const verified = provider.verifyWebhook(rawBody, signatureHeader);

  if (!verified.valid) {
    if (verified.eventId) {
      await prisma.billingWebhookEvent.upsert({
        where: { eventId: verified.eventId },
        update: {},
        create: {
          provider: provider.name,
          eventId: verified.eventId,
          eventType: verified.eventType || 'unknown',
          payload: verified.raw as Prisma.InputJsonValue,
          signatureValid: false,
          error: 'Invalid HMAC signature',
        },
      });
    }
    throw new HttpError(401, 'Invalid webhook signature');
  }

  if (!verified.eventId) {
    throw new HttpError(400, 'Missing eventId in webhook payload');
  }

  // Idempotent deduplication by eventId
  const already = await prisma.billingWebhookEvent.findUnique({ where: { eventId: verified.eventId } });
  if (already?.processedAt) {
    return { status: 'duplicate_ignored', eventId: verified.eventId };
  }

  const eventRow =
    already ??
    (await prisma.billingWebhookEvent.create({
      data: {
        provider: provider.name,
        eventId: verified.eventId,
        eventType: verified.eventType,
        payload: verified.raw as Prisma.InputJsonValue,
        signatureValid: true,
      },
    }));

  const invoice = verified.invoiceId
    ? await prisma.billingInvoice.findUnique({ where: { id: verified.invoiceId } })
    : verified.externalPaymentId
      ? await prisma.billingInvoice.findFirst({ where: { externalPaymentId: verified.externalPaymentId } })
      : null;

  if (!invoice) {
    await prisma.billingWebhookEvent.update({ where: { id: eventRow.id }, data: { processedAt: new Date(), error: 'Invoice not found' } });
    throw new HttpError(404, 'Invoice not found for webhook');
  }

  const now = getNow();
  if (verified.eventType === 'payment.succeeded' || verified.eventType === 'invoice.paid') {
    const targetPlan = invoice.planCode ? await prisma.subscriptionPlan.findUnique({ where: { code: invoice.planCode } }) : null;
    const period = await paidPeriodFor(invoice.subscriptionId, targetPlan?.id ?? null, invoice.billingCycle, now);
    const periodEnd = period.end;
    const selectedModules = Array.isArray(invoice.selectedModules) ? (invoice.selectedModules as string[]) : null;

    await prisma.$transaction(async (tx) => {
      await tx.billingInvoice.update({
        where: { id: invoice.id },
        data: { status: 'PAID', paidAt: now, attemptCount: { increment: 1 }, lastError: null },
      });
      await tx.workspaceSubscription.update({
        where: { id: invoice.subscriptionId },
        data: {
          ...(targetPlan ? { planId: targetPlan.id } : {}),
          ...(period.planChanged ? { customEntitlements: Prisma.DbNull } : {}),
          status: 'ACTIVE',
          billingCycle: invoice.billingCycle,
          currentPeriodStart: period.start,
          currentPeriodEnd: periodEnd,
          gracePeriodEndsAt: null,
          cancelAtPeriodEnd: false,
          canceledAt: null,
          extraSeats: invoice.extraSeats ?? 0,
          pendingChange: Prisma.DbNull,
          paymentProvider: provider.name,
        },
      });
      await syncEntitlementsOnVerifiedPayment(tx, {
        companyId: invoice.companyId,
        subscriptionId: invoice.subscriptionId,
        planCode: invoice.planCode ?? targetPlan?.code ?? 'starter',
        billingCycle: invoice.billingCycle,
        selectedModules,
        extraSeats: invoice.extraSeats ?? 0,
        periodEnd,
        now,
      });
      const promoCodeApplied = (invoice.priceBreakdown as { appliedPromo?: { code?: string } } | null)?.appliedPromo?.code;
      if (promoCodeApplied) {
        await tx.subscriptionPromotion.updateMany({
          where: { code: promoCodeApplied },
          data: { redemptionsCount: { increment: 1 } },
        });
      }
      await tx.billingWebhookEvent.update({ where: { id: eventRow.id }, data: { processedAt: now } });
    });

    await writeAudit({
      companyId: invoice.companyId,
      action: 'subscription.activated',
      entityType: 'workspace_subscription',
      entityId: invoice.subscriptionId,
      details: { invoiceId: invoice.id, planCode: invoice.planCode, billingCycle: invoice.billingCycle, eventId: verified.eventId },
    });

    return { status: 'activated', invoiceId: invoice.id, eventId: verified.eventId };
  }

  if (verified.eventType === 'payment.failed') {
    await prisma.$transaction([
      prisma.billingInvoice.update({
        where: { id: invoice.id },
        data: { status: 'FAILED', attemptCount: { increment: 1 }, lastError: verified.errorMessage ?? 'Payment declined' },
      }),
      prisma.workspaceSubscription.update({
        where: { id: invoice.subscriptionId },
        data: { status: 'PAST_DUE' },
      }),
      prisma.subscriptionNotification.create({
        data: {
          companyId: invoice.companyId,
          type: 'PAYMENT_FAILED',
          message: `Payment failed for invoice ${invoice.invoiceNumber}: ${verified.errorMessage ?? 'Please retry payment.'}`,
        },
      }),
      prisma.billingWebhookEvent.update({ where: { id: eventRow.id }, data: { processedAt: now } }),
    ]);

    return { status: 'past_due', invoiceId: invoice.id, eventId: verified.eventId };
  }

  await prisma.billingWebhookEvent.update({ where: { id: eventRow.id }, data: { processedAt: now } });
  return { status: 'ignored_event_type', eventId: verified.eventId };
}
