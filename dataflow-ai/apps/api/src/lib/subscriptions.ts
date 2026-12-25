import { randomUUID } from 'node:crypto';
import { Prisma, type BillingCycle, type SubscriptionPlan, type SubscriptionStatus, type WorkspaceSubscription } from '@prisma/client';
import { prisma, HttpError } from './core';
import { getPaymentProvider } from './paymentProvider';
import {
  calculateModularQuote,
  computeBusinessIdentityHash,
  ensureFeatureCatalogSeeded,
  getNow,
  syncEntitlementsOnVerifiedPayment,
} from './entitlements';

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
  maxProducts: 500,
  socialPublishingEnabled: true,
  maxSocialAccounts: 5,
  maxSocialPostsPerMonth: 500,
};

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

/** Start a single 30-day Free Trial for a newly created workspace. Prevents repeat trials on the same workspace or legal business identity. */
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

  const trialDays = trialPlan.trialDays > 0 ? trialPlan.trialDays : 30;

  // One free trial per account: every company the same person creates shares their first trial's 30 days.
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
          ? 'A 30-day free trial was already used for this registered business identity. Select a modular subscription plan to activate.'
          : 'Your account already used its 30-day free trial. Choose a plan in Billing & Plan to activate this company.',
      },
    });
  }

  return sub;
}

/**
 * Loads the workspace subscription and enforces request-time lifecycle transitions:
 * - Trial reminders at 7 days, 3 days, and 1 day remaining (idempotent)
 * - Automatic expiration when trialEndsAt <= now (preserves historical data in read-only grace period)
 * - Automatic expiration of unpaid paid periods when currentPeriodEnd <= now
 * - Period-end cancellation transition when cancelAtPeriodEnd && currentPeriodEnd <= now
 */
export async function getActiveSubscription(companyId: string): Promise<SubWithPlan> {
  let sub = await prisma.workspaceSubscription.findUnique({ where: { companyId }, include: { plan: true } });
  if (!sub) {
    sub = await startWorkspaceTrial(companyId);
  }

  const now = getNow();

  if (sub.status === 'TRIALING' && sub.trialEndsAt) {
    const msLeft = sub.trialEndsAt.getTime() - now.getTime();
    const daysLeft = Math.ceil(msLeft / 86400_000);

    if (msLeft <= 0) {
      const graceEnds = new Date(sub.trialEndsAt.getTime() + GRACE_PERIOD_DAYS * 86400_000);
      sub = await prisma.workspaceSubscription.update({
        where: { id: sub.id },
        data: { status: 'EXPIRED', gracePeriodEndsAt: graceEnds },
        include: { plan: true },
      });
      await prisma.workspaceModuleEntitlement.updateMany({
        where: { companyId, source: 'TRIAL' },
        data: { status: 'EXPIRED' },
      });
      await prisma.subscriptionNotification.create({
        data: {
          companyId,
          type: 'TRIAL_EXPIRED',
          message: `Your 30-day Free Trial has expired. Historical business records remain read-only & exportable for ${GRACE_PERIOD_DAYS} days. Upgrade to resume operations.`,
        },
      });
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
          message: 'Final day of your 30-day Free Trial! Complete your modular plan checkout today to keep all modules active.',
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
          message: `Only ${daysLeft} days left in your 30-day Free Trial. Select the modules you need to avoid interruption.`,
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
          message: `${daysLeft} days remaining in your 30-day Free Trial. Build your modular subscription plan before expiration.`,
        },
      });
    }
  } else if (sub.status === 'ACTIVE' && sub.currentPeriodEnd.getTime() <= now.getTime()) {
    const nextStatus: SubscriptionStatus = sub.cancelAtPeriodEnd ? 'CANCELED' : 'EXPIRED';
    sub = await prisma.workspaceSubscription.update({
      where: { id: sub.id },
      data: {
        status: nextStatus,
        gracePeriodEndsAt: new Date(now.getTime() + GRACE_PERIOD_DAYS * 86400_000),
      },
      include: { plan: true },
    });
    await prisma.workspaceModuleEntitlement.updateMany({
      where: { companyId, status: { in: ['ACTIVE', 'SCHEDULED_REMOVAL'] } },
      data: { status: 'EXPIRED' },
    });
    await prisma.subscriptionNotification.create({
      data: {
        companyId,
        type: nextStatus === 'CANCELED' ? 'SUBSCRIPTION_CANCELED' : 'RENEWAL_EXPIRED',
        message:
          nextStatus === 'CANCELED'
            ? 'Your subscription ended as scheduled. Historical data and exports remain accessible.'
            : 'Your paid subscription period has expired awaiting renewal payment. Renew via KHQR to reactivate your modules.',
      },
    });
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
  if (sub.status === 'PAST_DUE') {
    throw new HttpError(402, 'Subscription payment is past due. Please retry your open invoice to resume operations.');
  }
  return { sub, entitlements: resolveEntitlements(sub.plan, sub.customEntitlements) };
}

/** Verify boolean feature entitlement. */
export async function assertFeatureAllowed(
  companyId: string,
  feature:
    | 'scheduledRefreshes'
    | 'apiConnections'
    | 'customDashboardEditing'
    | 'advancedRbac'
    | 'formApprovalWorkflows'
    | 'aiFormGeneration'
    | 'formDashboardAutomation'
    | 'publicFormAccess',
): Promise<PlanEntitlements> {
  const { entitlements } = await assertWriteAllowed(companyId);
  if (!entitlements[feature]) {
    throw new HttpError(403, `Feature "${feature}" is not included in your current plan. Upgrade to SME Growth or Enterprise.`);
  }
  return entitlements;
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
    throw new HttpError(403, `Export format "${format}" requires SME Growth or Enterprise.`);
  }
}

export type QuotaMetric = 'uploads' | 'ai' | 'etl' | 'form_submissions' | 'documents' | 'payroll_runs' | 'social_posts';

const COLUMN_MAP: Record<QuotaMetric, { col: string; entKey: keyof PlanEntitlements; label: string }> = {
  uploads: { col: 'uploads_count', entKey: 'maxUploadsPerMonth', label: 'monthly uploads' },
  ai: { col: 'ai_requests_count', entKey: 'maxAiRequestsPerMonth', label: 'monthly AI requests' },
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
    throw new HttpError(402, `Quota exceeded for ${spec.label} (limit: ${limit}). Upgrade your subscription plan to continue.`);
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
    const periodDays = invoice.billingCycle === 'ANNUAL' ? 365 : 30;
    const periodEnd = new Date(now.getTime() + periodDays * 86400_000);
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
          status: 'ACTIVE',
          billingCycle: invoice.billingCycle,
          currentPeriodStart: now,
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
