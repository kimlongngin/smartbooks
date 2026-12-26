import { Prisma } from '@prisma/client';
import { getSetting, prisma } from './core';

/**
 * Launch phase (business plan, "Launch phase: active shops first").
 * While it is on, these rules replace the standard plan rules:
 * - Free: unlimited sales, 1,000 products, offline selling
 * - Business trial: 30 days
 * - Starter: $90 for the first year, paid upfront, first 100 shops
 * - Quick setup: free for the first 20 shops (done by hand), then $49
 * When the admin ends it, new shops get the standard plans; shops that joined during the launch keep Free on launch terms.
 */
export const LAUNCH_KEY = 'billing.launch_offer';
export const LAUNCH = {
  freeProducts: 1000,
  trialDays: 30,
  starterFirstYearCents: 9000,
  starterSlots: 100,
  setupFreeShops: 20,
  targetWeeklySellingShops: 100,
  targetRetention90dPct: 40,
} as const;

export type LaunchState = { active: boolean; endedAt: string | null };

export async function getLaunchState(): Promise<LaunchState> {
  const v = await getSetting<Partial<LaunchState> | null>(LAUNCH_KEY, null).catch(() => null);
  if (!v || typeof v !== 'object') return { active: true, endedAt: null };
  return { active: v.active !== false, endedAt: typeof v.endedAt === 'string' ? v.endedAt : null };
}

export async function isLaunchActive(): Promise<boolean> {
  return (await getLaunchState()).active;
}

/** Trial length for a new company: 30 days in the launch phase, otherwise the plan's own. */
export async function trialDaysFor(planTrialDays: number): Promise<number> {
  if (await isLaunchActive()) return LAUNCH.trialDays;
  return planTrialDays > 0 ? planTrialDays : 14;
}

/** Free-plan overrides for launch shops: stored on the subscription so they stay after the launch ends. */
export function launchFreeOverrides() {
  return { maxProducts: LAUNCH.freeProducts, maxSalesPerMonth: -1, offlinePos: true, launchTerms: true };
}

/** A company keeps launch Free terms when it was created before the launch ended (or the launch is still on). */
export async function companyHasLaunchTerms(companyId: string): Promise<boolean> {
  const state = await getLaunchState();
  if (state.active) return true;
  if (!state.endedAt) return false;
  const c = await prisma.company.findUnique({ where: { id: companyId }, select: { createdAt: true } });
  return Boolean(c && c.createdAt.getTime() < new Date(state.endedAt).getTime());
}

/** Value for workspaceSubscription.customEntitlements when a company lands on Free. */
export async function freeCustomEntitlements(companyId: string): Promise<Prisma.InputJsonValue | typeof Prisma.DbNull> {
  return (await companyHasLaunchTerms(companyId)) ? launchFreeOverrides() : Prisma.DbNull;
}

const LAUNCH_INVOICE_FILTER: Prisma.BillingInvoiceWhereInput = { status: 'PAID', priceBreakdown: { path: ['launchOffer'], equals: true } };

export async function starterLaunchSlotsUsed(): Promise<number> {
  return prisma.billingInvoice.count({ where: LAUNCH_INVOICE_FILTER });
}

/**
 * The launch Starter price applies to a yearly Starter purchase while the launch is on, for a company that has never
 * paid for a plan, while fewer than 100 shops have used it. Returns null when it does not apply.
 */
export async function starterLaunchPriceCents(params: { companyId?: string | null; planCode: string; billingCycle: string }): Promise<number | null> {
  if (params.planCode !== 'ab_starter' || params.billingCycle !== 'ANNUAL' || !params.companyId) return null;
  if (!(await isLaunchActive())) return null;
  const [paidBefore, used] = await Promise.all([
    prisma.billingInvoice.count({ where: { companyId: params.companyId, status: 'PAID', planCode: { not: null } } }),
    starterLaunchSlotsUsed(),
  ]);
  if (paidBefore > 0 || used >= LAUNCH.starterSlots) return null;
  return LAUNCH.starterFirstYearCents;
}

/** Public summary for the pricing and billing pages. */
export async function getPublicLaunchInfo() {
  const state = await getLaunchState();
  if (!state.active) return { active: false as const };
  const used = await starterLaunchSlotsUsed();
  return {
    active: true as const,
    freeProducts: LAUNCH.freeProducts,
    trialDays: LAUNCH.trialDays,
    starterFirstYearCents: LAUNCH.starterFirstYearCents,
    starterSlots: LAUNCH.starterSlots,
    starterSlotsLeft: Math.max(0, LAUNCH.starterSlots - used),
    setupFreeShops: LAUNCH.setupFreeShops,
  };
}

/** The two targets that say when to move new shops to the standard plans. */
export async function getLaunchProgress() {
  const now = Date.now();
  const day = 86400_000;
  const weekly = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(DISTINCT company_id)::bigint AS n FROM app.sales_orders
    WHERE created_at >= ${new Date(now - 7 * day)} AND status <> 'CANCELLED'`;
  const cohort = await prisma.$queryRaw<{ total: bigint; still: bigint }[]>`
    SELECT COUNT(*)::bigint AS total,
           COUNT(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM app.sales_orders o
             WHERE o.company_id = c.id AND o.created_at >= ${new Date(now - 30 * day)} AND o.status <> 'CANCELLED'
           ))::bigint AS still
    FROM app.companies c
    WHERE c.created_at < ${new Date(now - 90 * day)} AND c.created_at >= ${new Date(now - 180 * day)}`;
  const total = Number(cohort[0]?.total ?? 0);
  const still = Number(cohort[0]?.still ?? 0);
  return {
    weeklySellingShops: Number(weekly[0]?.n ?? 0),
    targetWeeklySellingShops: LAUNCH.targetWeeklySellingShops,
    retention90dPct: total > 0 ? Math.round((still / total) * 100) : null,
    retentionCohort: total,
    targetRetention90dPct: LAUNCH.targetRetention90dPct,
    starterSlotsUsed: await starterLaunchSlotsUsed(),
    starterSlots: LAUNCH.starterSlots,
  };
}

let synced = false;
/**
 * One time: Free companies get launch terms and running trials get 30 days (from their start), while the launch is on.
 */
export async function syncLaunchOffer(): Promise<void> {
  if (synced) return;
  synced = true;
  // Offline selling became its own plan feature: Free has it only on launch terms.
  const freePlan = await prisma.subscriptionPlan.findUnique({ where: { code: 'free' }, select: { id: true, entitlements: true } });
  const ent = (freePlan?.entitlements && typeof freePlan.entitlements === 'object' ? freePlan.entitlements : {}) as Record<string, unknown>;
  if (freePlan && !('offlinePos' in ent)) {
    await prisma.subscriptionPlan.update({ where: { id: freePlan.id }, data: { entitlements: { ...ent, offlinePos: false } as Prisma.InputJsonValue } });
  }
  const marker = 'billing.launch_offer_synced_v1';
  if (await prisma.systemSetting.findUnique({ where: { key: marker }, select: { key: true } })) return;
  if (!(await isLaunchActive())) return;
  const free = await prisma.subscriptionPlan.findUnique({ where: { code: 'free' }, select: { id: true } });
  if (free) {
    await prisma.workspaceSubscription.updateMany({
      where: { planId: free.id, customEntitlements: { equals: Prisma.DbNull } },
      data: { customEntitlements: launchFreeOverrides() },
    });
  }
  const trials = await prisma.workspaceSubscription.findMany({
    where: { status: 'TRIALING', trialStartsAt: { not: null }, trialEndsAt: { not: null } },
    select: { id: true, companyId: true, trialStartsAt: true, trialEndsAt: true },
  });
  let extended = 0;
  for (const t of trials) {
    const longer = new Date(t.trialStartsAt!.getTime() + LAUNCH.trialDays * 86400_000);
    if (longer.getTime() > t.trialEndsAt!.getTime()) {
      await prisma.$transaction([
        prisma.workspaceSubscription.update({ where: { id: t.id }, data: { trialEndsAt: longer, currentPeriodEnd: longer } }),
        prisma.workspaceModuleEntitlement.updateMany({
          where: { companyId: t.companyId, source: 'TRIAL', status: 'ACTIVE' },
          data: { expiresAt: longer },
        }),
      ]);
      extended += 1;
    }
  }
  await prisma.systemSetting.create({ data: { key: marker, value: { at: new Date().toISOString(), trialsExtended: extended }, description: 'Launch offer applied to existing Free shops and trials' } });
}
