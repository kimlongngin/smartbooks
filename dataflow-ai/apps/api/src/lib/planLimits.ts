import { prisma } from './core';
import { getPlanEntitlements, reserveQuota, upgradeRequired, type PlanEntitlements } from './subscriptions';

/** Things the AutoBooks plans count. */
export type PlanCountKind = 'products' | 'warehouses' | 'branches' | 'payroll_employees' | 'social_accounts' | 'sales_month';

const SPEC: Record<PlanCountKind, { key: keyof PlanEntitlements; en: string; one?: string; km: string }> = {
  products: { key: 'maxProducts', en: 'products', one: 'product', km: 'ទំនិញ' },
  warehouses: { key: 'maxWarehouses', en: 'warehouses', one: 'warehouse', km: 'ឃ្លាំង' },
  branches: { key: 'maxBranches', en: 'branches', one: 'branch', km: 'សាខា' },
  payroll_employees: { key: 'maxPayrollEmployees', en: 'staff on payroll', km: 'បុគ្គលិកក្នុងបញ្ជីប្រាក់ខែ' },
  social_accounts: { key: 'maxSocialAccounts', en: 'social channels', one: 'social channel', km: 'បណ្ដាញសង្គម' },
  sales_month: { key: 'maxSalesPerMonth', en: 'sales a month', one: 'sale a month', km: 'ការលក់ក្នុងខែនេះ' },
};

function monthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function countPlanUsage(companyId: string, kind: PlanCountKind): Promise<number> {
  switch (kind) {
    case 'products':
      return prisma.product.count({ where: { companyId, status: { not: 'ARCHIVED' } } });
    case 'warehouses':
      // Damaged-goods and in-transit locations are not real warehouses, so they are not counted.
      return prisma.warehouse.count({ where: { companyId, isActive: true, type: { in: ['MAIN', 'STORE'] } } });
    case 'branches':
      return prisma.companyBranch.count({ where: { companyId, isActive: true } });
    case 'payroll_employees':
      return prisma.employee.count({ where: { companyId, status: { not: 'TERMINATED' } } });
    case 'social_accounts':
      return prisma.socialAccount.count({ where: { companyId, status: 'CONNECTED' } });
    case 'sales_month':
      return prisma.salesOrder.count({ where: { companyId, createdAt: { gte: monthStart() }, status: { not: 'CANCELLED' } } });
  }
}

/**
 * Throws an upgrade error (402) when adding `adding` more would go over the plan limit.
 * Unlimited (-1) skips the count. Nothing already saved is ever removed when a company moves down a plan.
 */
export async function assertPlanCount(companyId: string, kind: PlanCountKind, adding = 1): Promise<void> {
  const { entitlements, sub } = await getPlanEntitlements(companyId);
  const spec = SPEC[kind];
  const limit = Number(entitlements[spec.key] ?? -1);
  if (limit < 0 || adding <= 0) return;
  const used = await countPlanUsage(companyId, kind);
  if (used + adding > limit) {
    const plan = sub.plan.name;
    throw upgradeRequired(
      limit === 0
        ? `Your ${plan} plan does not include ${spec.en}. Upgrade in Billing & Plan.`
        : `Your ${plan} plan allows ${limit} ${limit === 1 && spec.one ? spec.one : spec.en} (you have ${used}). Upgrade in Billing & Plan to add more.`,
      limit === 0
        ? `គម្រោង ${sub.plan.nameKm ?? plan} មិនមាន${spec.km}ទេ។ សូមដំឡើងគម្រោង។`
        : `គម្រោង ${sub.plan.nameKm ?? plan} អនុញ្ញាត${spec.km} ${limit} (មានរួច ${used})។ សូមដំឡើងគម្រោងដើម្បីបន្ថែម។`,
      { limitKind: kind, limit, used },
    );
  }
}

/** Every plan count at once, for the "Plan and usage" page. */
export async function getPlanUsageCounts(companyId: string): Promise<Record<PlanCountKind, number>> {
  const kinds = Object.keys(SPEC) as PlanCountKind[];
  const values = await Promise.all(kinds.map((k) => countPlanUsage(companyId, k)));
  return Object.fromEntries(kinds.map((k, i) => [k, values[i]])) as Record<PlanCountKind, number>;
}

/** Connecting a social channel: reconnecting one that is already counted is always allowed. */
export async function assertSocialAccountSlot(companyId: string, platform: string, pageId: string): Promise<void> {
  const existing = await prisma.socialAccount.findUnique({
    where: { companyId_platform_pageId: { companyId, platform, pageId } },
    select: { status: true },
  });
  if (existing?.status === 'CONNECTED') return;
  await assertPlanCount(companyId, 'social_accounts');
}

/** Uses one AI reply from the month's allowance. False when it is used up (or AI is not allowed right now). */
export async function useAiReply(companyId: string): Promise<boolean> {
  try {
    await reserveQuota(companyId, 'ai');
    return true;
  } catch {
    return false;
  }
}

export function aiLimitReply(km: boolean): string {
  return km
    ? 'ការឆ្លើយតប AI សម្រាប់ខែនេះបានអស់ហើយ។ សូមដំឡើងគម្រោង ឬទិញការឆ្លើយតប AI បន្ថែមនៅ វិក្កយបត្រ និងគម្រោង។'
    : "This month's AI replies are used up. Upgrade your plan or add more AI replies in Billing & Plan.";
}
