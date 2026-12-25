import type { Prisma as P } from '@dataflow/database';
import { prisma, HttpError } from './core';

export const ONBOARDING_STEPS = [
  'company_info',
  'branding',
  'branches',
  'payment_methods',
  'policies',
  'accounting_tax',
  'review_complete',
] as const;

export type OnboardingStepKey = (typeof ONBOARDING_STEPS)[number];

/** Masks an account identifier so only the last 4 visible characters remain. Rejects raw 13-19 digit card numbers. */
export function sanitizeAndMaskAccountRef(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw.trim();
  const digitsOnly = cleaned.replace(/[\s-]/g, '');
  if (/^\d{13,19}$/.test(digitsOnly)) {
    throw new HttpError(400, 'Full card numbers are not permitted. Store only a masked reference or last 4 digits.');
  }
  if (cleaned.startsWith('••••') || cleaned.startsWith('****') || cleaned.length <= 4) {
    return cleaned;
  }
  return `••••${cleaned.slice(-4)}`;
}

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === 'P2002';

/**
 * Prisma `upsert` is not atomic: two concurrent first-time callers can both attempt the INSERT.
 * If we lose that race, the row now exists — re-read it instead of failing the request.
 */
async function upsertOrReread<T>(upsert: () => Promise<T>, reread: () => Promise<T | null>): Promise<T> {
  try {
    return await upsert();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const existing = await reread();
    if (!existing) throw err;
    return existing;
  }
}

/** Ensures default Head Office branch, branding row, and onboarding progress exist idempotently (safe under concurrency). */
export async function ensureCompanySetupRecords(companyId: string) {
  const company = await prisma.company.findUnique({ where: { id: companyId } });
  if (!company) throw new HttpError(404, 'Company not found');

  const [branding, onboarding, branchCount] = await Promise.all([
    upsertOrReread(
      () => prisma.companyBranding.upsert({ where: { companyId }, create: { companyId }, update: {} }),
      () => prisma.companyBranding.findUnique({ where: { companyId } }),
    ),
    upsertOrReread(
      () =>
        prisma.companyOnboardingProgress.upsert({
          where: { companyId },
          create: { companyId, currentStep: 1, completedSteps: ['company_info'], completionPct: 14 },
          update: {},
        }),
      () => prisma.companyOnboardingProgress.findUnique({ where: { companyId } }),
    ),
    prisma.companyBranch.count({ where: { companyId } }),
  ]);

  if (branchCount === 0) {
    // A concurrent request may create the HQ branch between our count and create; (companyId, code) is unique.
    await prisma.companyBranch.create({
      data: {
        companyId,
        code: 'HQ',
        name: 'Head Office',
        nameKm: 'ការិយាល័យកណ្តាល',
        isHeadOffice: true,
        phone: company.phone ?? null,
        email: company.email ?? null,
        address: company.address ?? null,
        city: company.city ?? 'Phnom Penh',
        province: company.province ?? null,
        country: company.country ?? 'Cambodia',
        isActive: true,
      },
    }).catch((err: unknown) => {
      if (!isUniqueViolation(err)) throw err;
    });
  }

  return { company, branding, onboarding };
}

/** Recalculates onboarding completion percentage based on actual configured company data + manually completed steps. */
export async function syncOnboardingProgress(companyId: string, extraCompletedStep?: OnboardingStepKey, currentStep?: number, markCompleted?: boolean) {
  const [company, branding, branches, payments, policies, acct, progress] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId } }),
    prisma.companyBranding.findUnique({ where: { companyId } }),
    prisma.companyBranch.count({ where: { companyId, isActive: true } }),
    prisma.companyPaymentMethod.count({ where: { companyId, isActive: true } }),
    prisma.companyPolicy.count({ where: { companyId, isActive: true } }),
    prisma.accountingSetting.findUnique({ where: { companyId } }),
    prisma.companyOnboardingProgress.findUnique({ where: { companyId } }),
  ]);

  const completed = new Set<string>(Array.isArray(progress?.completedSteps) ? (progress!.completedSteps as string[]) : []);
  if (company?.name) completed.add('company_info');
  if (company?.logoUrl || branding?.nameKm || branding?.signatureUrl || branding?.stampUrl) completed.add('branding');
  if (branches > 0) completed.add('branches');
  if (payments > 0) completed.add('payment_methods');
  if (policies > 0) completed.add('policies');
  if (acct || company?.taxIdentifier) completed.add('accounting_tax');
  if (extraCompletedStep) completed.add(extraCompletedStep);
  if (markCompleted) completed.add('review_complete');

  const validList = ONBOARDING_STEPS.filter((s) => completed.has(s));
  const completionPct = Math.round((validList.length / ONBOARDING_STEPS.length) * 100);
  const isCompleted = Boolean(markCompleted || validList.includes('review_complete'));

  return prisma.companyOnboardingProgress.upsert({
    where: { companyId },
    create: {
      companyId,
      currentStep: currentStep ?? Math.min(7, validList.length + 1),
      completedSteps: validList as unknown as P.InputJsonValue,
      completionPct,
      isCompleted,
      completedAt: isCompleted ? new Date() : null,
    },
    update: {
      ...(currentStep !== undefined ? { currentStep } : {}),
      completedSteps: validList as unknown as P.InputJsonValue,
      completionPct,
      isCompleted,
      ...(isCompleted && !progress?.completedAt ? { completedAt: new Date() } : {}),
    },
  });
}

/**
 * Single centralized company context consumed by Document Studio, Payroll Payslips,
 * Sales & Commerce, Smart Forms, and Financial Reports.
 */
export async function getCentralizedCompanyContext(companyId: string, branchId?: string | null) {
  await ensureCompanySetupRecords(companyId);

  const [company, branding, branches, paymentMethods, policies, docSettings, acctSettings, onboarding] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId } }),
    prisma.companyBranding.findUnique({ where: { companyId } }),
    prisma.companyBranch.findMany({ where: { companyId }, orderBy: [{ isHeadOffice: 'desc' }, { code: 'asc' }] }),
    prisma.companyPaymentMethod.findMany({
      where: { companyId },
      orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: { branch: { select: { id: true, code: true, name: true } } },
    }),
    prisma.companyPolicy.findMany({ where: { companyId, isActive: true }, orderBy: [{ policyType: 'asc' }, { version: 'desc' }] }),
    prisma.documentStudioSetting.findUnique({ where: { companyId } }),
    prisma.accountingSetting.findUnique({ where: { companyId } }),
    syncOnboardingProgress(companyId),
  ]);

  const activeBranches = branches.filter((b) => b.isActive);
  const selectedBranch =
    (branchId ? activeBranches.find((b) => b.id === branchId) : null) ??
    activeBranches.find((b) => b.isHeadOffice) ??
    activeBranches[0] ??
    null;

  const activePayments = paymentMethods.filter((p) => p.isActive);
  // Prefer branch-specific default payment method, else company-wide invoice default, else primary
  const defaultPaymentMethod =
    (selectedBranch ? activePayments.find((p) => p.branchId === selectedBranch.id && (p.isDefaultForInvoices || p.isPrimary)) : null) ??
    (selectedBranch ? activePayments.find((p) => p.branchId === selectedBranch.id) : null) ??
    activePayments.find((p) => p.isDefaultForInvoices) ??
    activePayments.find((p) => p.isPrimary) ??
    activePayments[0] ??
    null;

  const invoicePolicy = policies.find((p) => p.policyType === 'INVOICE_NOTES') ?? policies.find((p) => p.policyType === 'PAYMENT_TERMS') ?? null;

  return {
    company,
    branding,
    branches,
    selectedBranch,
    paymentMethods,
    defaultPaymentMethod,
    policies,
    invoicePolicy,
    docSettings,
    acctSettings,
    onboarding,
  };
}

export async function logCompanySettingsAudit(params: {
  companyId: string;
  section: string;
  action: string;
  entityId?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  beforeJson?: unknown;
  afterJson?: unknown;
}) {
  await prisma.companySettingsAudit.create({
    data: {
      companyId: params.companyId,
      section: params.section,
      action: params.action,
      entityId: params.entityId ?? null,
      actorId: params.actorId ?? null,
      actorName: params.actorName ?? null,
      beforeJson: (params.beforeJson ?? undefined) as P.InputJsonValue | undefined,
      afterJson: (params.afterJson ?? undefined) as P.InputJsonValue | undefined,
    },
  });
}
