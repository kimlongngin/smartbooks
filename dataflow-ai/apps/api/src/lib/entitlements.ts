import { createHash, randomUUID } from 'node:crypto';
import { SENSITIVE_MODULE_CODES } from '@dataflow/shared';
import type { NextFunction, Request, Response } from 'express';
import type { BillingCycle, Prisma } from '@prisma/client';
import { prisma, HttpError, forbidden } from './core';
import { isAdmin } from '../middleware/auth';
import { resolveActiveCompany, ESS_SEAT_MESSAGE, type ActiveCompanyContext } from '../middleware/company';

// ───────────────────────── Controllable Clock (Deterministic 30-Day Expiration Testing) ─────────────────────────

let clockOffsetMs = 0;

export function getNow(): Date {
  return new Date(Date.now() + clockOffsetMs);
}

/** Shifts server clock for automated subscription/trial expiration tests (reset with 0). */
export function setTestClockOffsetDays(days: number) {
  clockOffsetMs = Math.round(days * 86400_000);
}

export function resetTestClock() {
  clockOffsetMs = 0;
}

// ───────────────────────── Modular Feature Catalog Definitions ─────────────────────────

export const MODULE_CODES = [
  'sales_commerce',
  'social_commerce',
  'crm',
  'accounting_finance',
  'payroll_hr',
  'education',
  'smart_forms',
  'document_studio',
  'bi_analytics',
  'advanced_etl',
  'ai_services',
  'api_integration',
  'meetings',
] as const;

export type FeatureModuleCode = (typeof MODULE_CODES)[number];

export type ModulePermissionLevel = 'NONE' | 'READ' | 'WRITE' | 'APPROVE';

export interface MemberModulePermissions {
  modules?: Partial<Record<FeatureModuleCode, ModulePermissionLevel>>;
  /**
   * Products & stock inside Sales & Commerce: adding/editing products and prices, receiving, removing and counting
   * stock, transfers. READ = look only, WRITE = stock keeper, APPROVE = stock manager (opening stock, count approval).
   * Unset: Sales APPROVE gives APPROVE; anyone else who can see Sales only looks (sellers sell, they do not edit stock).
   */
  stock?: ModulePermissionLevel;
  canManageBilling?: boolean;
  canManageMembers?: boolean;
  canExportData?: boolean;
}

export const EXTRA_SEAT_MONTHLY_CENTS = 300; // $3/mo per extra team seat
export const EXTRA_SEAT_ANNUAL_CENTS = 3000; // $30/yr per extra team seat

const DEFAULT_FEATURE_CATALOG: {
  code: FeatureModuleCode;
  name: string;
  nameKm: string;
  description: string;
  category: string;
  monthlyPriceCents: number;
  annualPriceCents: number;
  isCore: boolean;
  isTrialEligible: boolean;
  dependsOnCodes: FeatureModuleCode[];
  includedInPlans: string[];
  sortOrder: number;
}[] = [
  {
    code: 'bi_analytics',
    name: 'Business Intelligence & Dashboards',
    nameKm: 'ផ្ទាំងវិភាគទិន្នន័យ (BI)',
    description: 'Executive dashboards, KPI tracking, dataset explorer, and live BI workspace.',
    category: 'CORE_BI',
    monthlyPriceCents: 800,
    annualPriceCents: 8000,
    isCore: true,
    isTrialEligible: true,
    dependsOnCodes: [],
    includedInPlans: ['free_trial', 'starter', 'sme_growth', 'enterprise'],
    sortOrder: 1,
  },
  {
    code: 'sales_commerce',
    name: 'Sales & Commerce',
    nameKm: 'ការលក់ និងពាណិជ្ជកម្ម',
    description: 'POS orders, sales invoices, product catalog, inventory stock movements, and KHQR checkout.',
    category: 'COMMERCE',
    monthlyPriceCents: 900,
    annualPriceCents: 9000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: [],
    includedInPlans: ['free_trial', 'starter', 'sme_growth', 'enterprise'],
    sortOrder: 2,
  },
  {
    code: 'social_commerce',
    name: 'Social Commerce',
    nameKm: 'ពាណិជ្ជកម្មបណ្ដាញសង្គម',
    description: 'Social media posting, campaign tracking, and social order conversion.',
    category: 'COMMERCE',
    monthlyPriceCents: 700,
    annualPriceCents: 7000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: ['sales_commerce'],
    includedInPlans: ['free_trial', 'sme_growth', 'enterprise'],
    sortOrder: 3,
  },
  {
    code: 'crm',
    name: 'Smart CRM',
    nameKm: 'ការគ្រប់គ្រងទំនាក់ទំនងអតិថិជន (CRM)',
    description: 'Customer 360°, leads, sales pipeline, quotations, follow-up tasks and collection reminders on top of Sales & Commerce.',
    category: 'COMMERCE',
    monthlyPriceCents: 800,
    annualPriceCents: 8000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: ['sales_commerce'],
    includedInPlans: ['free_trial', 'sme_growth', 'enterprise'],
    sortOrder: 12,
  },
  {
    code: 'accounting_finance',
    name: 'Accounting & Finance (CIFRS)',
    nameKm: 'គណនេយ្យ និងហិរញ្ញវត្ថុ',
    description: 'Double-entry GL, Chart of Accounts, AR/AP, bank reconciliation, P&L, Balance Sheet, and GDT Tax.',
    category: 'FINANCE',
    monthlyPriceCents: 1200,
    annualPriceCents: 12000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: [],
    includedInPlans: ['free_trial', 'sme_growth', 'enterprise'],
    sortOrder: 4,
  },
  {
    code: 'payroll_hr',
    name: 'Payroll & HR (Cambodia ToS & NSSF)',
    nameKm: 'ប្រាក់បៀវត្សរ៍ និងធនធានមនុស្ស',
    description: 'Employee directory, HR organization, attendance & OT, leave, Cambodia ToS/NSSF payroll, and payslips.',
    category: 'HR',
    monthlyPriceCents: 1200,
    annualPriceCents: 12000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: [],
    includedInPlans: ['free_trial', 'sme_growth', 'enterprise'],
    sortOrder: 5,
  },
  {
    code: 'education',
    name: 'Education & Short Courses',
    nameKm: 'វគ្គសិក្សាខ្លី និងថ្លៃសិក្សា',
    description: 'Short course catalog, trainee enrollments, tuition tracking, and A5 fee receipts.',
    category: 'VERTICAL',
    monthlyPriceCents: 800,
    annualPriceCents: 8000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: [],
    includedInPlans: ['free_trial', 'sme_growth', 'enterprise'],
    sortOrder: 6,
  },
  {
    code: 'smart_forms',
    name: 'Smart Forms & Workflows',
    nameKm: 'ទម្រង់ឆ្លាតវៃ',
    description: 'Custom business forms, approval workflows, public collection links, and payroll/BI sync.',
    category: 'AUTOMATION',
    monthlyPriceCents: 600,
    annualPriceCents: 6000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: [],
    includedInPlans: ['free_trial', 'sme_growth', 'enterprise'],
    sortOrder: 7,
  },
  {
    code: 'document_studio',
    name: 'Document Studio (PDF & Branding)',
    nameKm: 'ស្ទូឌីយោឯកសារ',
    description: 'Branded Khmer/English A4 & A5 invoices, receipts, payslips, and financial reports.',
    category: 'CORE_BI',
    monthlyPriceCents: 500,
    annualPriceCents: 5000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: [],
    includedInPlans: ['free_trial', 'starter', 'sme_growth', 'enterprise'],
    sortOrder: 8,
  },
  {
    code: 'advanced_etl',
    name: 'Advanced ETL & Workbook Merge',
    nameKm: 'ប្រព័ន្ធ ETL កម្រិតខ្ពស់',
    description: 'Automated profiling, validation rules, quarantine handling, workbook merges, and scheduled ETL.',
    category: 'DATA',
    monthlyPriceCents: 1000,
    annualPriceCents: 10000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: ['bi_analytics'],
    includedInPlans: ['free_trial', 'sme_growth', 'enterprise'],
    sortOrder: 9,
  },
  {
    code: 'ai_services',
    name: 'AI Schema & Insights Studio',
    nameKm: 'សេវាកម្ម AI',
    description: 'AI-assisted schema generation, narrative financial insights, and smart form generation.',
    category: 'DATA',
    monthlyPriceCents: 1000,
    annualPriceCents: 10000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: [],
    includedInPlans: ['free_trial', 'sme_growth', 'enterprise'],
    sortOrder: 10,
  },
  {
    code: 'api_integration',
    name: 'Public Data API & Webhooks',
    nameKm: 'ការភ្ជាប់ API',
    description: 'Programmatic API keys, external ERP webhooks, and automated outbound connectors.',
    category: 'ENTERPRISE',
    monthlyPriceCents: 1500,
    annualPriceCents: 15000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: ['bi_analytics'],
    includedInPlans: ['free_trial', 'enterprise'],
    sortOrder: 11,
  },
  {
    code: 'meetings',
    name: 'Meetings & Live Transcripts',
    nameKm: 'កិច្ចប្រជុំ និងកំណត់ត្រាផ្ទាល់',
    description: 'Meeting folders, live English/Khmer speech-to-text with translation, speaker tagging, and TXT/SRT transcripts. Speech models run on your own server; audio is never stored.',
    category: 'AUTOMATION',
    monthlyPriceCents: 600,
    annualPriceCents: 6000,
    isCore: false,
    isTrialEligible: true,
    dependsOnCodes: [],
    includedInPlans: ['free_trial', 'sme_growth', 'enterprise'],
    sortOrder: 13,
  },
];

let catalogSeeded = false;

/** Idempotently seeds the configurable feature modules into PostgreSQL (new codes are added on the next start). */
export async function ensureFeatureCatalogSeeded() {
  if (catalogSeeded) return;
  const count = await prisma.subscriptionFeatureModule.count();
  if (count < DEFAULT_FEATURE_CATALOG.length) {
    for (const m of DEFAULT_FEATURE_CATALOG) {
      await prisma.subscriptionFeatureModule.upsert({
        where: { code: m.code },
        create: {
          code: m.code,
          name: m.name,
          nameKm: m.nameKm,
          description: m.description,
          category: m.category,
          monthlyPriceCents: m.monthlyPriceCents,
          annualPriceCents: m.annualPriceCents,
          isCore: m.isCore,
          isTrialEligible: m.isTrialEligible,
          isActive: true,
          dependsOnCodes: m.dependsOnCodes as unknown as Prisma.InputJsonValue,
          includedInPlans: m.includedInPlans as unknown as Prisma.InputJsonValue,
          sortOrder: m.sortOrder,
        },
        update: {},
      });
    }
  }
  const { syncAutoBooksPlanCatalog } = await import('./planCatalog');
  await syncAutoBooksPlanCatalog();
  const { syncLaunchOffer } = await import('./launchOffer');
  await syncLaunchOffer().catch((e) => console.error('[launch-offer] sync failed', e));
  catalogSeeded = true;
}

export async function getFeatureCatalog() {
  await ensureFeatureCatalogSeeded();
  const [modules, plans] = await Promise.all([
    prisma.subscriptionFeatureModule.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
    prisma.subscriptionPlan.findMany({ where: { isActive: true, isPublic: true }, orderBy: { sortOrder: 'asc' } }),
  ]);
  return {
    modules: modules.map((m) => ({
      ...m,
      dependsOnCodes: Array.isArray(m.dependsOnCodes) ? (m.dependsOnCodes as string[]) : [],
      includedInPlans: Array.isArray(m.includedInPlans) ? (m.includedInPlans as string[]) : [],
    })),
    plans,
    seatPricing: {
      extraSeatMonthlyCents: EXTRA_SEAT_MONTHLY_CENTS,
      extraSeatAnnualCents: EXTRA_SEAT_ANNUAL_CENTS,
    },
    bundles: [
      {
        code: 'bundle_commerce_suite',
        name: 'Commerce & Finance Bundle',
        description: 'Sales, Social Commerce, Accounting & Document Studio',
        modules: ['sales_commerce', 'social_commerce', 'accounting_finance', 'document_studio'],
        discountPct: 10,
      },
      {
        code: 'bundle_hr_finance',
        name: 'Complete SME Operations Bundle',
        description: 'Sales, Accounting, Payroll & HR, Smart Forms, and BI Analytics',
        modules: ['sales_commerce', 'accounting_finance', 'payroll_hr', 'smart_forms', 'bi_analytics', 'document_studio'],
        discountPct: 15,
      },
    ],
  };
}

// ───────────────────────── Business Identity Trial Abuse Guard ─────────────────────────

/**
 * Computes a deterministic business identity hash when a company provides a Tax ID (VAT/TIN)
 * or Business Registration Number so the same legal entity cannot claim unlimited repeat trials,
 * while still allowing legitimate business owners to create separate companies with distinct entities.
 */
export function computeBusinessIdentityHash(taxIdentifier?: string | null, registrationNumber?: string | null): string | null {
  const normTax = (taxIdentifier ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const normReg = (registrationNumber ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normTax && !normReg) return null;
  return createHash('sha256').update(`biz:${normTax}|${normReg}`).digest('hex');
}

// ───────────────────────── Authoritative Server-Side Modular Price Calculator ─────────────────────────

export async function calculateModularQuote(params: {
  planCode: string;
  billingCycle: BillingCycle;
  selectedModules?: string[];
  extraSeats?: number;
  promoCode?: string | null;
  /** The buying company, for the launch Starter price (first year). */
  companyId?: string | null;
}) {
  await ensureFeatureCatalogSeeded();

  const plan = await prisma.subscriptionPlan.findUnique({ where: { code: params.planCode } });
  if (!plan || !plan.isActive) throw new HttpError(404, `Subscription plan "${params.planCode}" not found or inactive`);
  if (plan.code === 'free_trial') throw new HttpError(400, 'Cannot purchase the free trial plan');
  if (plan.isCustomPrice) throw new HttpError(400, 'Enterprise plans require custom sales onboarding');

  const catalog = await prisma.subscriptionFeatureModule.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } });
  const modByCode = new Map(catalog.map((m) => [m.code, m]));

  const includedModules = catalog
    .filter((m) => Array.isArray(m.includedInPlans) && (m.includedInPlans as string[]).includes(plan.code))
    .map((m) => m.code);
  const includedSet = new Set(includedModules);

  // Validate requested modules & auto-resolve required dependencies
  const requested = Array.from(new Set(params.selectedModules ?? []));
  const invalid = requested.filter((c) => !modByCode.has(c));
  if (invalid.length > 0) {
    throw new HttpError(400, `Unknown or inactive feature module(s): ${invalid.join(', ')}`);
  }

  const effectiveSet = new Set<string>([...includedModules, ...requested]);
  const autoAddedDependencies: string[] = [];

  // Transitive dependency resolution
  let changed = true;
  while (changed) {
    changed = false;
    for (const code of [...effectiveSet]) {
      const m = modByCode.get(code);
      const deps = Array.isArray(m?.dependsOnCodes) ? (m!.dependsOnCodes as string[]) : [];
      for (const dep of deps) {
        if (!effectiveSet.has(dep)) {
          effectiveSet.add(dep);
          autoAddedDependencies.push(dep);
          changed = true;
        }
      }
    }
  }

  const extraSeats = Math.max(0, Math.min(500, Math.floor(Number(params.extraSeats ?? 0) || 0)));
  const isAnnual = params.billingCycle === 'ANNUAL';

  const { starterLaunchPriceCents } = await import('./launchOffer');
  const launchPriceCents = await starterLaunchPriceCents({ companyId: params.companyId, planCode: plan.code, billingCycle: params.billingCycle });
  const basePlanPriceCents = launchPriceCents ?? (isAnnual ? plan.annualPriceCents : plan.monthlyPriceCents);
  const addonModules = [...effectiveSet]
    .filter((code) => !includedSet.has(code))
    .map((code) => {
      const m = modByCode.get(code)!;
      const priceCents = isAnnual ? m.annualPriceCents : m.monthlyPriceCents;
      return {
        code: m.code,
        name: m.name,
        priceCents,
        autoAddedDependency: autoAddedDependencies.includes(code),
      };
    });

  const addonsPriceCents = addonModules.reduce((s, a) => s + a.priceCents, 0);
  const extraSeatsPriceCents = extraSeats * (isAnnual ? EXTRA_SEAT_ANNUAL_CENTS : EXTRA_SEAT_MONTHLY_CENTS);
  const subtotalCents = basePlanPriceCents + addonsPriceCents + extraSeatsPriceCents;

  // Authoritative server-side promotion code validation & discount calculation
  let appliedPromo: { code: string; name: string; discountType: string; discountValue: number; discountCents: number } | null = null;
  let promoError: string | null = null;
  const normalizedPromo = (params.promoCode ?? '').trim().toUpperCase();
  if (normalizedPromo) {
    const now = getNow();
    const promo = await prisma.subscriptionPromotion.findUnique({ where: { code: normalizedPromo } });
    if (!promo || !promo.isActive) {
      promoError = `Promo code "${normalizedPromo}" is invalid or inactive.`;
    } else if (promo.validFrom.getTime() > now.getTime()) {
      promoError = `Promo code "${normalizedPromo}" is not active yet.`;
    } else if (promo.validUntil && promo.validUntil.getTime() < now.getTime()) {
      promoError = `Promo code "${normalizedPromo}" has expired.`;
    } else if (promo.maxRedemptions !== null && promo.redemptionsCount >= promo.maxRedemptions) {
      promoError = `Promo code "${normalizedPromo}" has reached its redemption limit.`;
    } else {
      const appPlans = Array.isArray(promo.applicablePlans) ? (promo.applicablePlans as string[]) : [];
      if (appPlans.length > 0 && !appPlans.includes(plan.code)) {
        promoError = `Promo code "${normalizedPromo}" does not apply to the ${plan.name} plan.`;
      } else {
        const discountCents =
          promo.discountType === 'FIXED_CENTS'
            ? Math.min(subtotalCents, Math.max(0, promo.discountValue))
            : Math.min(subtotalCents, Math.round((subtotalCents * Math.min(100, Math.max(0, promo.discountValue))) / 100));
        appliedPromo = {
          code: promo.code,
          name: promo.name,
          discountType: promo.discountType,
          discountValue: promo.discountValue,
          discountCents,
        };
      }
    }
  }

  const discountCents = appliedPromo?.discountCents ?? 0;
  const totalPriceCents = Math.max(0, subtotalCents - discountCents);

  const monthlyEquivalentCents =
    plan.monthlyPriceCents +
    addonModules.reduce((s, a) => s + (modByCode.get(a.code)?.monthlyPriceCents ?? 0), 0) +
    extraSeats * EXTRA_SEAT_MONTHLY_CENTS;
  const annualSavingsCents = isAnnual ? Math.max(0, monthlyEquivalentCents * 12 - subtotalCents) : 0;

  return {
    planCode: plan.code,
    planName: plan.name,
    billingCycle: params.billingCycle,
    currency: 'USD',
    basePlanPriceCents,
    launchOffer: launchPriceCents != null,
    includedModules,
    addonModules,
    autoAddedDependencies,
    effectiveModules: [...effectiveSet],
    addonsPriceCents,
    extraSeats,
    extraSeatsPriceCents,
    subtotalCents,
    discountCents,
    appliedPromo,
    promoError,
    totalPriceCents,
    annualSavingsCents,
  };
}

// ───────────────────────── Activation of Purchased Modules After Verified Payment ─────────────────────────

/**
 * Atomically syncs WorkspaceModuleEntitlement rows when a verified payment activates or renews a subscription.
 * Replaces TRIAL entitlements with the exact purchased PLAN + ADDON modules.
 */
export async function syncEntitlementsOnVerifiedPayment(
  tx: Prisma.TransactionClient,
  params: {
    companyId: string;
    subscriptionId: string;
    planCode: string;
    billingCycle: BillingCycle;
    selectedModules?: string[] | null;
    extraSeats?: number;
    periodEnd: Date;
    now: Date;
  },
) {
  const catalog = await tx.subscriptionFeatureModule.findMany({ where: { isActive: true } });
  const modByCode = new Map(catalog.map((m) => [m.code, m]));

  const included = catalog
    .filter((m) => Array.isArray(m.includedInPlans) && (m.includedInPlans as string[]).includes(params.planCode))
    .map((m) => m.code);
  const includedSet = new Set(included);

  const effectiveSet = new Set<string>([...included, ...(params.selectedModules ?? [])]);
  // Ensure dependencies are enabled too
  for (const code of [...effectiveSet]) {
    const m = modByCode.get(code);
    const deps = Array.isArray(m?.dependsOnCodes) ? (m!.dependsOnCodes as string[]) : [];
    for (const d of deps) effectiveSet.add(d);
  }

  // Mark any previously active modules not in the newly purchased set as EXPIRED (preserving records!).
  // Admin grants are deliberate one-off overrides, so a payment/renewal must not wipe them.
  await tx.workspaceModuleEntitlement.updateMany({
    where: {
      companyId: params.companyId,
      moduleCode: { notIn: [...effectiveSet] },
      source: { not: 'ADMIN_GRANT' },
    },
    data: { status: 'EXPIRED', expiresAt: params.now },
  });

  // Upsert every purchased/included module as ACTIVE
  for (const code of effectiveSet) {
    const m = modByCode.get(code);
    const isPlanIncluded = includedSet.has(code);
    const priceCents = isPlanIncluded
      ? 0
      : params.billingCycle === 'ANNUAL'
        ? (m?.annualPriceCents ?? 0)
        : (m?.monthlyPriceCents ?? 0);

    await tx.workspaceModuleEntitlement.upsert({
      where: { companyId_moduleCode: { companyId: params.companyId, moduleCode: code } },
      create: {
        id: randomUUID(),
        companyId: params.companyId,
        subscriptionId: params.subscriptionId,
        moduleCode: code,
        source: isPlanIncluded ? 'PLAN' : 'ADDON',
        status: 'ACTIVE',
        priceCents,
        billingCycle: params.billingCycle,
        activatedAt: params.now,
        expiresAt: params.periodEnd,
      },
      update: {
        subscriptionId: params.subscriptionId,
        source: isPlanIncluded ? 'PLAN' : 'ADDON',
        status: 'ACTIVE',
        priceCents,
        billingCycle: params.billingCycle,
        activatedAt: params.now,
        expiresAt: params.periodEnd,
      },
    });
  }
}

/**
 * Re-syncs plan-sourced module rows after a platform admin changes a workspace's plan directly
 * (no payment involved). Activates every module the new plan includes (plus dependencies) and
 * expires modules that were only held through the previous plan or trial. Paid add-ons and
 * admin grants are left untouched.
 */
export async function syncPlanModulesForAdminPlanChange(
  tx: Prisma.TransactionClient,
  params: { companyId: string; subscriptionId: string; planCode: string; billingCycle: BillingCycle; periodEnd: Date; now: Date },
) {
  const catalog = await tx.subscriptionFeatureModule.findMany({ where: { isActive: true } });
  const modByCode = new Map(catalog.map((m) => [m.code, m]));
  const included = new Set(
    catalog.filter((m) => Array.isArray(m.includedInPlans) && (m.includedInPlans as string[]).includes(params.planCode)).map((m) => m.code),
  );
  for (const code of [...included]) {
    const deps = modByCode.get(code)?.dependsOnCodes;
    for (const d of Array.isArray(deps) ? (deps as string[]) : []) included.add(d);
  }

  await tx.workspaceModuleEntitlement.updateMany({
    where: { companyId: params.companyId, source: { in: ['PLAN', 'TRIAL'] }, moduleCode: { notIn: [...included] } },
    data: { status: 'EXPIRED', expiresAt: params.now },
  });

  for (const code of included) {
    await tx.workspaceModuleEntitlement.upsert({
      where: { companyId_moduleCode: { companyId: params.companyId, moduleCode: code } },
      create: {
        id: randomUUID(),
        companyId: params.companyId,
        subscriptionId: params.subscriptionId,
        moduleCode: code,
        source: 'PLAN',
        status: 'ACTIVE',
        priceCents: 0,
        billingCycle: params.billingCycle,
        activatedAt: params.now,
        expiresAt: params.periodEnd,
      },
      update: {
        subscriptionId: params.subscriptionId,
        source: 'PLAN',
        status: 'ACTIVE',
        priceCents: 0,
        billingCycle: params.billingCycle,
        activatedAt: params.now,
        expiresAt: params.periodEnd,
      },
    });
  }
}

// ───────────────────────── Centralized Entitlement Resolution & RBAC Separation ─────────────────────────

const PERM_RANK: Record<ModulePermissionLevel, number> = {
  NONE: 0,
  READ: 1,
  WRITE: 2,
  APPROVE: 3,
};

/** Modules holding salaries / company finances: closed to MEMBER and VIEWER until an admin grants access. */
export const SENSITIVE_MODULES = new Set<string>(SENSITIVE_MODULE_CODES);

export type SeatClass = 'BUSINESS' | 'EMPLOYEE_SELF_SERVICE';

/**
 * Default level a role gets for a module when no per-member override is stored (nothing, for Members and Viewers).
 * Shared with the web Members page so what admins see matches what is enforced.
 */
export function defaultModulePermission(role: string | null | undefined, _moduleCode: FeatureModuleCode): ModulePermissionLevel {
  // Owners/Admins control everything. Members and Viewers only get the modules an admin assigns to them.
  if (role === 'OWNER' || role === 'ADMIN') return 'APPROVE';
  return 'NONE';
}

/**
 * Resolves a member's effective RBAC permission level for a module, cleanly separated from subscription entitlements.
 * Employee Self-Service seats never reach business modules: they work only through the /ess portal.
 */
export function resolveMemberModulePermission(
  role: string | null | undefined,
  customPerms: Prisma.JsonValue | null | undefined,
  moduleCode: FeatureModuleCode,
  isGlobalAdmin = false,
  seatClass: string | null | undefined = 'BUSINESS',
): ModulePermissionLevel {
  if (isGlobalAdmin) return 'APPROVE';
  if (seatClass === 'EMPLOYEE_SELF_SERVICE') return 'NONE';
  if (role === 'OWNER' || role === 'ADMIN') return 'APPROVE';

  const parsed = (customPerms && typeof customPerms === 'object' ? customPerms : null) as MemberModulePermissions | null;
  const override = parsed?.modules?.[moduleCode];
  if (override && override in PERM_RANK) return override;

  return defaultModulePermission(role, moduleCode);
}

/** Effective Products & stock level for a member (see MemberModulePermissions.stock). */
export function resolveMemberStockPermission(
  role: string | null | undefined,
  customPerms: Prisma.JsonValue | null | undefined,
  isGlobalAdmin = false,
  seatClass: string | null | undefined = 'BUSINESS',
): ModulePermissionLevel {
  if (isGlobalAdmin) return 'APPROVE';
  if (seatClass === 'EMPLOYEE_SELF_SERVICE') return 'NONE';
  if (role === 'OWNER' || role === 'ADMIN') return 'APPROVE';
  const parsed = (customPerms && typeof customPerms === 'object' ? customPerms : null) as MemberModulePermissions | null;
  const override = parsed?.stock;
  if (override && override in PERM_RANK) return role === 'VIEWER' && PERM_RANK[override] > PERM_RANK.READ ? 'READ' : override;
  const sales = resolveMemberModulePermission(role, customPerms, 'sales_commerce', false, seatClass);
  if (sales === 'APPROVE') return 'APPROVE';
  return PERM_RANK[sales] >= PERM_RANK.READ ? 'READ' : 'NONE';
}

export async function resolveWorkspaceEntitlements(companyId: string, userId?: string | null, isGlobalAdmin = false) {
  await ensureFeatureCatalogSeeded();
  const { getActiveSubscription, resolveEntitlements, isReadOnlyStatus, currentPeriodKey, RETENTION_DAYS } = await import('./subscriptions');

  const sub = await getActiveSubscription(companyId);
  const now = getNow();
  const baseQuotas = resolveEntitlements(sub.plan, sub.customEntitlements);
  // PAST_DUE keeps normal use for a few days (then the company moves to Free), so it is not read-only.
  const readOnly = isReadOnlyStatus(sub.status);
  const periodKey = currentPeriodKey(now);

  const [catalog, storedModules, memberRow, counter, storageAgg, dashboardsCount, activeMembersCount, employeeSeatsCount, pendingInvitesCount] = await Promise.all([
    prisma.subscriptionFeatureModule.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
    prisma.workspaceModuleEntitlement.findMany({ where: { companyId } }),
    userId
      ? prisma.companyMember.findUnique({ where: { companyId_userId: { companyId, userId } } })
      : Promise.resolve(null),
    prisma.usageCounter.findUnique({ where: { companyId_periodKey: { companyId, periodKey } } }),
    prisma.uploadedFile.aggregate({ where: { companyId }, _sum: { sizeBytes: true } }),
    prisma.dashboard.count({ where: { companyId, deletedAt: null, sourceType: { notIn: ['PAYROLL_BI', 'BUSINESS_BI'] } } }),
    prisma.companyMember.count({ where: { companyId, status: 'ACTIVE', seatClass: 'BUSINESS' } }),
    prisma.employeeUserLink.count({ where: { companyId, status: { in: ['ACTIVE', 'INVITED'] } } }),
    prisma.companyInvitation.count({ where: { companyId, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } } }),
  ]);

  const storedMap = new Map(storedModules.map((m) => [m.moduleCode, m]));
  const modules: Record<
    string,
    {
      code: string;
      name: string;
      nameKm: string | null;
      enabled: boolean;
      readOnly: boolean;
      /** Subscription allows viewing this module's data (before the member's own permission is applied). */
      readAllowed: boolean;
      source: 'TRIAL' | 'PLAN' | 'ADDON' | 'ADMIN_GRANT' | 'LOCKED';
      userPermission: ModulePermissionLevel;
      canRead: boolean;
      canWrite: boolean;
      reason: string | null;
    }
  > = {};

  for (const mod of catalog) {
    const code = mod.code as FeatureModuleCode;
    const stored = storedMap.get(code);
    const planIncludes = Array.isArray(mod.includedInPlans) && (mod.includedInPlans as string[]).includes(sub.plan.code);

    let entitled = false;
    let source: 'TRIAL' | 'PLAN' | 'ADDON' | 'ADMIN_GRANT' | 'LOCKED' = 'LOCKED';
    let reason: string | null = null;

    if (sub.status === 'SUSPENDED') {
      entitled = false;
      source = 'LOCKED';
      reason = sub.suspendReason || 'Workspace subscription is suspended.';
    } else if (sub.status === 'TRIALING') {
      if (mod.isTrialEligible) {
        entitled = true;
        source = 'TRIAL';
      } else {
        entitled = false;
        reason = 'Module is not included in the free trial.';
      }
    } else if (sub.status === 'PAST_DUE') {
      // Renewal is due: what the company had keeps working until it pays or moves to Free.
      if (stored && (stored.status === 'ACTIVE' || stored.status === 'SCHEDULED_REMOVAL')) {
        entitled = true;
        source = (stored.source as 'PLAN' | 'ADDON' | 'ADMIN_GRANT') || 'PLAN';
      } else if (planIncludes && (!stored || stored.status !== 'EXPIRED')) {
        entitled = true;
        source = 'PLAN';
      } else {
        reason = `Module "${mod.name}" is not included in your ${sub.plan.name} plan. Add it in Billing & Plan.`;
      }
    } else if (sub.status === 'ACTIVE') {
      if (stored && stored.status === 'ACTIVE' && (!stored.expiresAt || stored.expiresAt.getTime() > now.getTime())) {
        entitled = true;
        source = (stored.source as 'PLAN' | 'ADDON' | 'ADMIN_GRANT') || 'ADDON';
      } else if (stored && stored.status === 'SCHEDULED_REMOVAL' && (!stored.expiresAt || stored.expiresAt.getTime() > now.getTime())) {
        entitled = true;
        source = (stored.source as 'PLAN' | 'ADDON') || 'ADDON';
      } else if (planIncludes && (!stored || stored.status !== 'EXPIRED')) {
        entitled = true;
        source = 'PLAN';
      } else {
        entitled = false;
        source = 'LOCKED';
        reason = `Module "${mod.name}" is not included in your ${sub.plan.name} plan. Add it in Billing & Plan.`;
      }
    } else {
      // EXPIRED | CANCELED -> read-only historical preservation
      entitled = false;
      source = 'LOCKED';
      reason = `Subscription is ${sub.status.toLowerCase()}. Historical data remains read-only; upgrade to resume operations.`;
    }

    const userPermission = userId
      ? resolveMemberModulePermission(memberRow?.role, memberRow?.modulePermissions, code, isGlobalAdmin, memberRow?.seatClass)
      : 'APPROVE';

    // Read access (subscription side): what the company pays for, plus a read-only grace window over data from
    // modules it lost (trial ended, module removed, subscription expired) so it can look back and export.
    let readAllowed = false;
    if (sub.status === 'SUSPENDED') readAllowed = false;
    else if (entitled && !readOnly) readAllowed = true;
    else {
      const hadModule = Boolean(stored) || planIncludes;
      if (readOnly) readAllowed = hadModule && (!sub.gracePeriodEndsAt || sub.gracePeriodEndsAt.getTime() > now.getTime());
      else if (stored) {
        const lostAt = stored.expiresAt && stored.expiresAt.getTime() <= now.getTime() ? stored.expiresAt : stored.updatedAt;
        readAllowed = lostAt.getTime() + RETENTION_DAYS * 86400_000 > now.getTime();
      }
    }
    if (!readAllowed && !reason) reason = `Module "${mod.name}" is not included in your ${sub.plan.name} plan. Add it in Billing & Plan.`;
    if (!readAllowed && readOnly && sub.status !== 'SUSPENDED' && sub.status !== 'PAST_DUE') {
      reason = `Your subscription is ${sub.status.toLowerCase()} and the read-only period has ended. Choose a plan in Billing & Plan — your data is kept.`;
    }

    const canRead = readAllowed && PERM_RANK[userPermission] >= PERM_RANK.READ;
    const canWrite = !readOnly && entitled && PERM_RANK[userPermission] >= PERM_RANK.WRITE;

    modules[code] = {
      code,
      name: mod.name,
      nameKm: mod.nameKm,
      enabled: entitled && !readOnly,
      readOnly: readOnly && sub.status !== 'SUSPENDED',
      readAllowed,
      source,
      userPermission,
      canRead,
      canWrite,
      reason,
    };
  }

  const employeeLinked = userId
    ? (await prisma.employee.count({ where: { companyId, userId, status: { not: 'TERMINATED' } } })) > 0
    : false;

  const effectiveMaxMembers = baseQuotas.maxMembers < 0 ? -1 : baseQuotas.maxMembers + (sub.extraSeats ?? 0);
  const trialDaysRemaining =
    sub.status === 'TRIALING' && sub.trialEndsAt ? Math.max(0, Math.ceil((sub.trialEndsAt.getTime() - now.getTime()) / 86400_000)) : 0;

  return {
    subscription: {
      id: sub.id,
      companyId: sub.companyId,
      status: sub.status,
      planCode: sub.plan.code,
      planName: sub.plan.name,
      planNameKm: sub.plan.nameKm,
      billingCycle: sub.billingCycle,
      readOnly,
      trialStartsAt: sub.trialStartsAt,
      trialEndsAt: sub.trialEndsAt,
      trialDaysRemaining,
      trialUsed: sub.trialUsed,
      currentPeriodStart: sub.currentPeriodStart,
      currentPeriodEnd: sub.currentPeriodEnd,
      gracePeriodEndsAt: sub.gracePeriodEndsAt,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      extraSeats: sub.extraSeats ?? 0,
      pendingChange: sub.pendingChange,
    },
    modules,
    enabledModules: Object.values(modules).filter((m) => m.enabled).map((m) => m.code),
    quotas: {
      ...baseQuotas,
      maxMembers: effectiveMaxMembers,
    },
    usage: {
      periodKey,
      uploadsUsed: counter?.uploadsCount ?? 0,
      aiRequestsUsed: counter?.aiRequestsCount ?? 0,
      etlRunsUsed: counter?.etlRunsCount ?? 0,
      formSubmissionsUsed: counter?.formSubmissionsCount ?? 0,
      documentsUsed: counter?.documentsCount ?? 0,
      payrollRunsUsed: counter?.payrollRunsCount ?? 0,
      socialPostsUsed: counter?.socialPostsCount ?? 0,
      storageBytes: Number(storageAgg._sum.sizeBytes ?? 0),
      dashboardsUsed: dashboardsCount,
      membersUsed: activeMembersCount,
      employeeSeatsUsed: employeeSeatsCount,
      pendingInvitations: pendingInvitesCount,
      overSeatLimit: effectiveMaxMembers > 0 && activeMembersCount > effectiveMaxMembers,
    },
    userRole: memberRow?.role ?? (isGlobalAdmin ? 'ADMIN' : null),
    seatClass: (memberRow?.seatClass as 'BUSINESS' | 'EMPLOYEE_SELF_SERVICE') ?? 'BUSINESS',
    /** This user has an employee record here, so "My Employee Portal" applies to them. */
    employeeLinked,
    userPermissions: (memberRow?.modulePermissions as MemberModulePermissions | null) ?? null,
    /** Products & stock level (catalog, receiving, removing, counts), separate from selling. */
    stockPermission: resolveMemberStockPermission(memberRow?.role ?? (isGlobalAdmin ? 'ADMIN' : null), memberRow?.modulePermissions, isGlobalAdmin, memberRow?.seatClass),
    actionPermissions: (memberRow?.actionPermissions as Record<string, unknown> | null) ?? null,
  };
}

// ───────────────────────── Authoritative Backend & Worker Guards ─────────────────────────

/**
 * Shared guard for API handlers and background workers.
 * Checks subscription status, trial expiration at request time, and module entitlement.
 * Historical READ access remains permitted during EXPIRED/CANCELED grace periods.
 */
/**
 * For public pages (shared dashboards, storefront, pay links, employee activation): the feature must be live on the
 * company's subscription. Unpaid workspaces' public links answer like a missing link so nothing leaks.
 */
export async function assertPublicModuleActive(companyId: string, moduleCode: FeatureModuleCode, what = 'This link') {
  const resolved = await resolveWorkspaceEntitlements(companyId);
  if (!resolved.modules[moduleCode]?.enabled) throw new HttpError(404, `${what} is not available right now.`);
}

export async function assertModuleEntitlement(companyId: string, moduleCode: FeatureModuleCode, mode: 'READ' | 'WRITE' = 'WRITE') {
  const resolved = await resolveWorkspaceEntitlements(companyId);
  const sub = resolved.subscription;

  if (sub.status === 'SUSPENDED') {
    throw new HttpError(403, 'Workspace subscription is suspended. Contact support to reactivate.');
  }

  const mod = resolved.modules[moduleCode];
  if (mode === 'READ' && !mod?.readAllowed) {
    const expired = sub.status === 'EXPIRED' || sub.status === 'CANCELED';
    throw new HttpError(expired ? 402 : 403, mod?.reason ?? `Feature module "${moduleCode}" is not included in your plan. Add it in Billing & Plan.`);
  }
  if (mode === 'WRITE') {
    if (sub.status === 'EXPIRED' || sub.status === 'CANCELED') {
      throw new HttpError(
        402,
        `Your subscription is ${sub.status.toLowerCase()}. Historical data remains read-only and exportable. Upgrade your plan to resume ${mod?.name ?? moduleCode}.`,
      );
    }
    if (!mod || !mod.enabled) {
      throw new HttpError(403, mod?.reason ?? `Feature module "${moduleCode}" is not active on your current subscription. Upgrade in Billing & Plan.`);
    }
  }

  return resolved;
}

/**
 * Checks granular per-member RBAC module permission (separate from subscription entitlement).
 */
export async function assertUserModuleAccess(
  req: Request,
  ctx: ActiveCompanyContext,
  moduleCode: FeatureModuleCode,
  minLevel: ModulePermissionLevel = 'READ',
) {
  if (ctx.isPlatformAdminOverride && isAdmin(req)) return;

  const member = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId: ctx.id, userId: req.user!.id } },
    select: { role: true, status: true, modulePermissions: true, seatClass: true },
  });
  if (!member || member.status !== 'ACTIVE') {
    if (isAdmin(req)) return;
    throw forbidden('Active company membership is required');
  }
  if (member.seatClass === 'EMPLOYEE_SELF_SERVICE' && !isAdmin(req)) {
    throw forbidden(ESS_SEAT_MESSAGE);
  }
  const actual = resolveMemberModulePermission(member.role, member.modulePermissions, moduleCode, isAdmin(req), member.seatClass);
  if (PERM_RANK[actual] < PERM_RANK[minLevel]) {
    throw forbidden(`Your role (${member.role}) does not have ${minLevel} permission for module "${moduleCode}". Ask your company Admin to grant access.`);
  }
}

/** Member's Products & stock level in the active company (platform admins acting as admin get APPROVE). */
export async function memberStockLevel(req: Request, ctx: ActiveCompanyContext): Promise<ModulePermissionLevel> {
  if (ctx.isPlatformAdminOverride && isAdmin(req)) return 'APPROVE';
  const member = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId: ctx.id, userId: req.user!.id } },
    select: { role: true, status: true, modulePermissions: true, seatClass: true },
  });
  if (!member || member.status !== 'ACTIVE') return isAdmin(req) ? 'APPROVE' : 'NONE';
  return resolveMemberStockPermission(member.role, member.modulePermissions, isAdmin(req), member.seatClass);
}

/** Products & stock permission: WRITE = add/edit products, receive/remove/count stock; APPROVE = stock manager. */
export async function assertStockAccess(req: Request, ctx: ActiveCompanyContext, minLevel: ModulePermissionLevel = 'WRITE') {
  const actual = await memberStockLevel(req, ctx);
  if (PERM_RANK[actual] < PERM_RANK[minLevel]) {
    throw forbidden(
      minLevel === 'APPROVE'
        ? 'Only a stock manager can do this. Ask your company Admin to give you "Approve" on Products & stock.'
        : 'You can sell, but adding products or changing stock needs the Products & stock permission. Ask your company Admin.',
    );
  }
}

/**
 * Write routes under /commerce that change the catalog or stock. They are checked against the Products & stock
 * permission instead of the selling permission, so a seller cannot edit stock and a stock keeper need not sell.
 */
export const COMMERCE_STOCK_PATHS: RegExp[] = [
  /^\/categories(\/|$)/,
  /^\/products$/,
  /^\/products\/[^/]+$/, // edit/delete a product, quick-register, ocr-label
  /^\/products\/import\//,
  /^\/inventory\/(movements|stocktake|goods-receipts|count-sessions)(\/|$)/,
  /^\/inventory\/products\/[^/]+\/settings$/,
  /^\/stock-transfers(\/|$)/,
];

/**
 * Express middleware combining workspace resolution, subscription module entitlement, AND member RBAC permission!
 * Safe for GET (READ) on expired subscriptions so historical records & exports stay accessible,
 * while blocking POST/PUT/PATCH/DELETE (WRITE) on unpurchased or expired modules.
 */
export function requireModuleGuard(
  moduleCode: FeatureModuleCode,
  opts: { readOnlyPosts?: RegExp[]; stockPaths?: RegExp[]; sellOrStockPaths?: RegExp[] } = {},
) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const ctx = req.company ?? (await resolveActiveCompany(req, { required: true }));
      if (!ctx) return next(new HttpError(409, 'No active company workspace'));
      const isRead =
        req.method === 'GET' ||
        req.method === 'HEAD' ||
        req.method === 'OPTIONS' ||
        // POST endpoints that only read (e.g. dashboard queries carrying a filter body)
        (req.method === 'POST' && (opts.readOnlyPosts ?? []).some((re) => re.test(req.path)));
      const mode: 'READ' | 'WRITE' = isRead ? 'READ' : 'WRITE';

      // 1. Check Subscription Entitlement (separate from RBAC)
      await assertModuleEntitlement(ctx.id, moduleCode, mode);

      // 2. Check User Role & Granular Module Permission (catalog/stock changes use the Products & stock permission)
      if (!isRead && (opts.stockPaths ?? []).some((re) => re.test(req.path))) {
        await assertUserModuleAccess(req, ctx, moduleCode, 'READ');
        await assertStockAccess(req, ctx, 'WRITE');
      } else if (!isRead && (opts.sellOrStockPaths ?? []).some((re) => re.test(req.path))) {
        // Shared tools (e.g. picture upload): sellers and stock keepers both use them.
        await assertUserModuleAccess(req, ctx, moduleCode, 'WRITE').catch(async (err) => {
          await assertUserModuleAccess(req, ctx, moduleCode, 'READ');
          await assertStockAccess(req, ctx, 'WRITE').catch(() => {
            throw err;
          });
        });
      } else {
        await assertUserModuleAccess(req, ctx, moduleCode, isRead ? 'READ' : 'WRITE');
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
