import { hasCompanyRole, type CompanyRole } from '@dataflow/shared';
import { prisma } from './core';
import { resolveWorkspaceEntitlements, type FeatureModuleCode } from './entitlements';

/**
 * The mobile app shows each person the workspace that fits their job. A person can hold several:
 * an owner who is also on payroll, a seller who also keeps the books.
 *
 * - OWNER: company Owner/Admin (or platform admin). Sees the whole business.
 * - SALES: may read Sales & Commerce (inbox, orders, POS).
 * - ACCOUNTANT: may read Accounting & Finance.
 * - EMPLOYEE: has an employee profile linked to this login (self-service: attendance, leave, payslips).
 *
 * Module access comes from the same entitlement + member-permission rules the API routes enforce, so
 * every screen the app shows is one the server will actually serve.
 */
export const MOBILE_PERSONAS = ['OWNER', 'SALES', 'ACCOUNTANT', 'EMPLOYEE'] as const;
export type MobilePersona = (typeof MOBILE_PERSONAS)[number];

export interface MobileAccess {
  isManager: boolean;
  essOnly: boolean;
  personas: MobilePersona[];
  primaryPersona: MobilePersona | null;
  /** Feature modules (canApprove = manager level), plus 'stock' (Products & stock inside Sales, separate from selling; canApprove = stock manager). */
  modules: Record<string, { canRead: boolean; canWrite: boolean; enabled: boolean; canApprove?: boolean }>;
  employeeId: string | null;
  entitlements: Awaited<ReturnType<typeof resolveWorkspaceEntitlements>> | null;
}

export async function linkedEmployee(companyId: string, userId: string) {
  const link = await prisma.employeeUserLink.findFirst({ where: { companyId, userId } });
  if (link && link.status !== 'ACTIVE' && link.status !== 'INVITED') return null;
  let employee = link
    ? await prisma.employee.findFirst({ where: { id: link.employeeId, companyId } })
    : await prisma.employee.findFirst({ where: { companyId, userId } });
  if (!employee && !link) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (user?.email) {
      employee = await prisma.employee.findFirst({
        where: { companyId, email: { equals: user.email, mode: 'insensitive' }, status: { not: 'TERMINATED' } },
      });
    }
  }
  if (!employee || employee.status === 'TERMINATED') return null;
  return employee;
}

export async function resolveMobileAccess(params: {
  companyId: string;
  userId: string;
  role: CompanyRole;
  platformAdmin: boolean;
}): Promise<MobileAccess> {
  const { companyId, userId, role, platformAdmin } = params;
  const [ent, employee] = await Promise.all([
    resolveWorkspaceEntitlements(companyId, userId, platformAdmin).catch(() => null),
    linkedEmployee(companyId, userId).catch(() => null),
  ]);
  const isManager = platformAdmin || hasCompanyRole(role, 'ADMIN');
  const essOnly = !platformAdmin && ent?.seatClass === 'EMPLOYEE_SELF_SERVICE';

  const modules: MobileAccess['modules'] = {};
  for (const [code, m] of Object.entries(ent?.modules ?? {})) {
    modules[code] = {
      canRead: Boolean(m.canRead),
      canWrite: Boolean(m.canWrite),
      canApprove: Boolean(m.canWrite) && m.userPermission === 'APPROVE',
      enabled: Boolean(m.enabled),
    };
  }
  const canRead = (code: FeatureModuleCode) => Boolean(modules[code]?.canRead);
  const sales = ent?.modules?.sales_commerce;
  const stock = ent?.stockPermission ?? 'NONE';
  const rank = { NONE: 0, READ: 1, WRITE: 2, APPROVE: 3 } as const;
  modules.stock = {
    canRead: Boolean(sales?.readAllowed) && rank[stock] >= 1,
    canWrite: Boolean(sales?.enabled) && rank[stock] >= 2,
    canApprove: Boolean(sales?.enabled) && rank[stock] >= 3,
    enabled: Boolean(sales?.enabled),
  };

  const personas: MobilePersona[] = [];
  if (isManager && !essOnly) personas.push('OWNER');
  if (!essOnly && canRead('sales_commerce')) personas.push('SALES');
  if (!essOnly && canRead('accounting_finance')) personas.push('ACCOUNTANT');
  if (employee) personas.push('EMPLOYEE');

  // Default workspace: the owner's view for owners; otherwise the job the person was given access for.
  const primaryPersona: MobilePersona | null = personas.includes('OWNER')
    ? 'OWNER'
    : personas.includes('ACCOUNTANT') && !personas.includes('SALES')
      ? 'ACCOUNTANT'
      : (personas[0] ?? null);

  return { isManager, essOnly, personas, primaryPersona, modules, employeeId: employee?.id ?? null, entitlements: ent };
}

/** The persona a request asks to act as, if this person really has it; otherwise their default. */
export function pickPersona(access: MobileAccess, asked: unknown): MobilePersona | null {
  const want = typeof asked === 'string' ? (asked.toUpperCase() as MobilePersona) : null;
  if (want && access.personas.includes(want)) return want;
  return access.primaryPersona;
}
