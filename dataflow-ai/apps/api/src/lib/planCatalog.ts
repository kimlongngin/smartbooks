import { Prisma } from '@prisma/client';
import { prisma } from './core';

/**
 * AutoBooks subscription plans (Free / Starter / Business / Pro / Enterprise).
 * The older plans (starter, sme_growth) stay for the companies already on them, hidden from new buyers.
 */
export const FREE_PLAN_CODE = 'free';
export const TRIAL_PLAN_CODE = 'free_trial';
export const PURCHASABLE_PLAN_CODES = ['ab_starter', 'ab_business', 'ab_pro'] as const;
export const LEGACY_PLAN_CODES = ['starter', 'sme_growth'] as const;

/** Higher = more features. Used to tell an upgrade (now) from a downgrade (at period end). */
export const PLAN_RANK: Record<string, number> = {
  free: 0,
  starter: 1,
  ab_starter: 1,
  sme_growth: 2,
  ab_business: 2,
  free_trial: 2,
  ab_pro: 3,
  enterprise: 4,
};

/** The cheapest public plan that has a feature, for "upgrade to …" messages. */
export const FEATURE_MIN_PLAN: Record<string, { en: string; km: string }> = {
  posAdvanced: { en: 'Starter', km: 'ចាប់ផ្តើម' },
  offlinePos: { en: 'Starter', km: 'ចាប់ផ្តើម' },
  tableOrdering: { en: 'Starter', km: 'ចាប់ផ្តើម' },
  socialPublishingEnabled: { en: 'Starter', km: 'ចាប់ផ្តើម' },
  stockTransfers: { en: 'Business', km: 'អាជីវកម្ម' },
  aiSalesAgent: { en: 'Business', km: 'អាជីវកម្ម' },
  scheduledReports: { en: 'Business', km: 'អាជីវកម្ម' },
  aiAgentAuto: { en: 'Pro', km: 'អាជីវកម្មខ្ពស់' },
  voiceInbox: { en: 'Pro', km: 'អាជីវកម្មខ្ពស់' },
  customReports: { en: 'Pro', km: 'អាជីវកម្មខ្ពស់' },
  apiConnections: { en: 'Pro', km: 'អាជីវកម្មខ្ពស់' },
  advancedRbac: { en: 'Pro', km: 'អាជីវកម្មខ្ពស់' },
};

const ALL_EXPORTS = ['csv', 'xlsx', 'pdf'];

const FREE_LIMITS = {
  maxWorkspaces: 1,
  maxMembers: 1,
  maxEmployeeSeats: 0,
  maxBranches: 1,
  maxWarehouses: 1,
  maxProducts: 100,
  maxSalesPerMonth: 300,
  maxPayrollEmployees: 0,
  maxAiRequestsPerMonth: 50,
  maxUploadsPerMonth: 10,
  maxFileSizeMb: 10,
  maxStorageMb: 500,
  maxDashboards: 3,
  maxEtlRunsPerMonth: 10,
  maxPayrollRunsPerMonth: 0,
  scheduledRefreshes: false,
  apiConnections: false,
  exportFormats: ALL_EXPORTS,
  customDashboardEditing: true,
  advancedRbac: false,
  maxForms: 0,
  maxFormSubmissionsPerMonth: 0,
  maxFormDesigners: 0,
  maxFormAttachmentStorageMb: 0,
  formApprovalWorkflows: false,
  aiFormGeneration: false,
  formDashboardAutomation: false,
  publicFormAccess: false,
  maxDocumentTemplates: 5,
  maxDocumentsPerMonth: 100,
  documentAutomation: false,
  socialPublishingEnabled: false,
  maxSocialAccounts: 0,
  maxSocialPostsPerMonth: 0,
  posAdvanced: false,
  offlinePos: false,
  tableOrdering: false,
  stockTransfers: false,
  aiSalesAgent: false,
  aiAgentAuto: false,
  voiceInbox: false,
  scheduledReports: false,
  customReports: false,
  poweredByBranding: true,
};

const STARTER_LIMITS = {
  ...FREE_LIMITS,
  maxWorkspaces: 1,
  maxMembers: 3,
  maxWarehouses: 2,
  maxProducts: -1,
  maxSalesPerMonth: -1,
  maxAiRequestsPerMonth: 300,
  maxUploadsPerMonth: 25,
  maxFileSizeMb: 25,
  maxStorageMb: 2000,
  maxDashboards: 5,
  maxEtlRunsPerMonth: 30,
  maxDocumentTemplates: 10,
  maxDocumentsPerMonth: 500,
  documentAutomation: true,
  socialPublishingEnabled: true,
  maxSocialAccounts: 1,
  maxSocialPostsPerMonth: 100,
  posAdvanced: true,
  offlinePos: true,
  tableOrdering: true,
  poweredByBranding: false,
};

const BUSINESS_LIMITS = {
  ...STARTER_LIMITS,
  maxWorkspaces: 2,
  maxMembers: 10,
  maxEmployeeSeats: 25,
  maxBranches: 3,
  maxWarehouses: 5,
  maxPayrollEmployees: 25,
  maxAiRequestsPerMonth: 2000,
  maxUploadsPerMonth: 100,
  maxFileSizeMb: 50,
  maxStorageMb: 10000,
  maxDashboards: 20,
  maxEtlRunsPerMonth: 100,
  maxPayrollRunsPerMonth: 30,
  scheduledRefreshes: true,
  maxForms: 20,
  maxFormSubmissionsPerMonth: 1000,
  maxFormDesigners: 5,
  maxFormAttachmentStorageMb: 1000,
  formApprovalWorkflows: true,
  aiFormGeneration: true,
  formDashboardAutomation: true,
  publicFormAccess: true,
  maxDocumentTemplates: 50,
  maxDocumentsPerMonth: 2000,
  maxSocialAccounts: -1,
  maxSocialPostsPerMonth: 1000,
  stockTransfers: true,
  aiSalesAgent: true,
  scheduledReports: true,
};

const PRO_LIMITS = {
  ...BUSINESS_LIMITS,
  maxWorkspaces: 5,
  maxMembers: 25,
  maxEmployeeSeats: 100,
  maxBranches: 10,
  maxWarehouses: 20,
  maxPayrollEmployees: 100,
  maxAiRequestsPerMonth: 8000,
  maxUploadsPerMonth: 500,
  maxFileSizeMb: 100,
  maxStorageMb: 50000,
  maxDashboards: -1,
  maxEtlRunsPerMonth: 500,
  maxPayrollRunsPerMonth: 100,
  apiConnections: true,
  advancedRbac: true,
  maxForms: -1,
  maxFormSubmissionsPerMonth: -1,
  maxFormDesigners: -1,
  maxFormAttachmentStorageMb: 10000,
  maxDocumentTemplates: -1,
  maxDocumentsPerMonth: -1,
  maxSocialPostsPerMonth: -1,
  aiAgentAuto: true,
  voiceInbox: true,
  customReports: true,
};

const ENTERPRISE_LIMITS = Object.fromEntries(
  Object.entries(PRO_LIMITS).map(([k, v]) => [k, typeof v === 'number' ? -1 : k === 'poweredByBranding' ? false : v]),
);

export const PLAN_LIMITS: Record<string, Record<string, unknown>> = {
  free: FREE_LIMITS,
  ab_starter: STARTER_LIMITS,
  ab_business: BUSINESS_LIMITS,
  ab_pro: PRO_LIMITS,
  enterprise: ENTERPRISE_LIMITS,
  free_trial: BUSINESS_LIMITS,
};

const NEW_PLANS = [
  {
    code: 'free',
    name: 'Free',
    nameKm: 'ឥតគិតថ្លៃ',
    description: 'For a small shop starting out: 1 user, 100 products and 300 sales a month. Always free.',
    descriptionKm: 'សម្រាប់ហាងតូចដែលទើបចាប់ផ្តើម៖ អ្នកប្រើ ១ នាក់ ទំនិញ ១០០ និងការលក់ ៣០០ ដងក្នុងមួយខែ។ ឥតគិតថ្លៃជានិច្ច។',
    monthly: 0,
    annual: 0,
    sortOrder: 1,
  },
  {
    code: 'ab_starter',
    name: 'Starter',
    nameKm: 'ចាប់ផ្តើម',
    description: 'One shop with a small team: unlimited products and sales, offline POS, table ordering, 1 social channel.',
    descriptionKm: 'ហាងមួយជាមួយក្រុមតូច៖ ទំនិញ និងការលក់មិនកំណត់ POS ពេលគ្មានអ៊ីនធឺណិត ការកុម្ម៉ង់តាមតុ និងបណ្ដាញសង្គម ១។',
    monthly: 1500,
    annual: 15000,
    sortOrder: 2,
  },
  {
    code: 'ab_business',
    name: 'Business',
    nameKm: 'អាជីវកម្ម',
    description: 'A growing business: accounting, GDT tax, payroll for 25 staff, 3 branches, stock transfers and the AI sales agent.',
    descriptionKm: 'អាជីវកម្មកំពុងរីកចម្រើន៖ គណនេយ្យ ពន្ធ GDT បើកប្រាក់ខែបុគ្គលិក ២៥ នាក់ សាខា ៣ ផ្ទេរស្តុក និង AI លក់។',
    monthly: 3500,
    annual: 35000,
    sortOrder: 3,
  },
  {
    code: 'ab_pro',
    name: 'Pro',
    nameKm: 'អាជីវកម្មខ្ពស់',
    description: 'Several branches: 25 users, 10 branches, AI that answers customers on its own, voice inbox, API and custom reports.',
    descriptionKm: 'សាខាច្រើន៖ អ្នកប្រើ ២៥ នាក់ សាខា ១០ AI ឆ្លើយអតិថិជនដោយខ្លួនឯង សារសំឡេង API និងរបាយការណ៍ផ្ទាល់ខ្លួន។',
    monthly: 7500,
    annual: 75000,
    sortOrder: 4,
  },
] as const;

/** Which plans include each module (old plan codes are kept for the companies still on them). */
const MODULE_PLANS: Record<string, string[]> = {
  bi_analytics: ['free', 'ab_starter', 'ab_business', 'ab_pro'],
  sales_commerce: ['free', 'ab_starter', 'ab_business', 'ab_pro'],
  document_studio: ['free', 'ab_starter', 'ab_business', 'ab_pro'],
  social_commerce: ['ab_starter', 'ab_business', 'ab_pro'],
  crm: ['ab_business', 'ab_pro'],
  accounting_finance: ['ab_business', 'ab_pro'],
  payroll_hr: ['ab_business', 'ab_pro'],
  education: ['ab_business', 'ab_pro'],
  smart_forms: ['ab_business', 'ab_pro'],
  ai_services: ['ab_business', 'ab_pro'],
  meetings: ['ab_business', 'ab_pro'],
  advanced_etl: ['ab_business', 'ab_pro'],
  api_integration: ['ab_pro'],
};

export function newPlanModules(code: string): string[] {
  return MODULE_PLANS[code] ?? [];
}

let synced = false;

/**
 * One-time move to the AutoBooks plans, run on start. It only runs while the Business plan is missing, so
 * later price or limit edits made by a platform admin in Admin → Subscriptions are never overwritten.
 */
export async function syncAutoBooksPlanCatalog() {
  if (synced) return;
  const has = await prisma.subscriptionPlan.findUnique({ where: { code: 'ab_business' }, select: { id: true } });
  if (has) {
    synced = true;
    return;
  }

  for (const p of NEW_PLANS) {
    await prisma.subscriptionPlan.upsert({
      where: { code: p.code },
      create: {
        code: p.code,
        name: p.name,
        nameKm: p.nameKm,
        description: p.description,
        descriptionKm: p.descriptionKm,
        monthlyPriceCents: p.monthly,
        annualPriceCents: p.annual,
        isCustomPrice: false,
        trialDays: 0,
        isActive: true,
        isPublic: true,
        sortOrder: p.sortOrder,
        entitlements: PLAN_LIMITS[p.code] as Prisma.InputJsonValue,
      },
      update: {},
    });
  }

  // Enterprise: custom price, from $199 a month, everything unlimited.
  const ent = await prisma.subscriptionPlan.findUnique({ where: { code: 'enterprise' } });
  const entData = {
    name: 'Enterprise',
    nameKm: 'សហគ្រាសធំ',
    description: 'Large or many-branch businesses: unlimited users and branches, own setup and support. Price by agreement, from $199 a month.',
    descriptionKm: 'អាជីវកម្មធំ ឬសាខាច្រើន៖ អ្នកប្រើ និងសាខាមិនកំណត់ ការរៀបចំ និងជំនួយផ្ទាល់។ តម្លៃតាមកិច្ចព្រមព្រៀង ចាប់ពី $199 ក្នុងមួយខែ។',
    monthlyPriceCents: 19900,
    annualPriceCents: 199000,
    isCustomPrice: true,
    isPublic: true,
    sortOrder: 5,
  };
  if (ent) {
    await prisma.subscriptionPlan.update({
      where: { id: ent.id },
      data: { ...entData, entitlements: { ...(ent.entitlements as object), ...ENTERPRISE_LIMITS } as Prisma.InputJsonValue },
    });
  } else {
    await prisma.subscriptionPlan.create({ data: { code: 'enterprise', ...entData, entitlements: ENTERPRISE_LIMITS as Prisma.InputJsonValue } });
  }

  // Trial: 14 days with Business features.
  const trial = await prisma.subscriptionPlan.findUnique({ where: { code: TRIAL_PLAN_CODE } });
  const trialData = {
    name: 'Free Trial',
    nameKm: 'សាកល្បងឥតគិតថ្លៃ',
    description: '14 days with every Business feature. No card needed.',
    descriptionKm: '១៤ ថ្ងៃ ជាមួយមុខងារអាជីវកម្មទាំងអស់។ មិនត្រូវការកាត។',
    trialDays: 14,
    isPublic: false,
    sortOrder: 0,
    entitlements: BUSINESS_LIMITS as Prisma.InputJsonValue,
  };
  if (trial) await prisma.subscriptionPlan.update({ where: { id: trial.id }, data: trialData });
  else await prisma.subscriptionPlan.create({ data: { code: TRIAL_PLAN_CODE, monthlyPriceCents: 0, annualPriceCents: 0, ...trialData } });

  // Old plans: kept for the companies already on them (same price and limits), hidden from new buyers.
  for (const code of LEGACY_PLAN_CODES) {
    const old = await prisma.subscriptionPlan.findUnique({ where: { code } });
    if (!old || old.name.includes('(old plan)')) continue;
    await prisma.subscriptionPlan.update({
      where: { id: old.id },
      data: {
        name: `${old.name} (old plan)`,
        nameKm: old.nameKm ? `${old.nameKm} (គម្រោងចាស់)` : null,
        isPublic: false,
        sortOrder: 10 + old.sortOrder,
        // These limits did not exist before, so the old plans keep working as they did.
        entitlements: { maxProducts: -1, ...(old.entitlements as object) } as Prisma.InputJsonValue,
      },
    });
  }

  // Modules: add the new plan codes; the API link is not part of the trial (it is a Pro feature).
  const modules = await prisma.subscriptionFeatureModule.findMany();
  for (const m of modules) {
    const current = Array.isArray(m.includedInPlans) ? (m.includedInPlans as string[]) : [];
    const next = Array.from(new Set([...current, ...(MODULE_PLANS[m.code] ?? []), 'enterprise']));
    const trialEligible = m.code === 'api_integration' ? false : m.isTrialEligible;
    const withoutTrial = m.code === 'api_integration' ? next.filter((c) => c !== TRIAL_PLAN_CODE) : next;
    await prisma.subscriptionFeatureModule.update({
      where: { id: m.id },
      data: { includedInPlans: withoutTrial as unknown as Prisma.InputJsonValue, isTrialEligible: trialEligible },
    });
  }

  synced = true;
}
