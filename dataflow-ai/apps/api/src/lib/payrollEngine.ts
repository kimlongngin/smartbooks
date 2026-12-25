import type { Prisma as P } from '@dataflow/database';
import { prisma, HttpError } from './core';
import { nextDocumentNumber, renderDocumentPdfBuffer, type DocumentReportStyle } from './documentStudioEngine';
import { ensureWorkspaceAccountingSetup, postJournalEntry, reverseJournalEntry } from './accountingEngine';
import { emitIntegrationEvent } from './integrationEngine';

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const dec = (v: unknown) => r2(Number(v ?? 0));

export interface CambodiaStatutoryRules {
  residentBracketsKhr: { upToKhr: number | null; rate: number }[];
  dependentReliefKhr: number;
  nonResidentRate: number;
  nssfWageFloorKhr: number;
  nssfWageCeilingKhr: number;
  employerRiskRate: number;
  employerHealthRate: number;
  employerPensionRate: number;
  employeePensionRate: number;
  standardWorkingDaysPerMonth: number;
  standardWorkingHoursPerDay: number;
}

export const DEFAULT_CAMBODIA_STATUTORY_RULES: CambodiaStatutoryRules = {
  // General Department of Taxation (GDT) monthly progressive Tax on Salary brackets (KHR)
  residentBracketsKhr: [
    { upToKhr: 1_500_000, rate: 0 },
    { upToKhr: 2_000_000, rate: 0.05 },
    { upToKhr: 8_500_000, rate: 0.1 },
    { upToKhr: 12_500_000, rate: 0.15 },
    { upToKhr: null, rate: 0.2 },
  ],
  dependentReliefKhr: 150_000,
  nonResidentRate: 0.2,
  // NSSF contributory wage floor & ceiling (KHR)
  nssfWageFloorKhr: 400_000,
  nssfWageCeilingKhr: 1_200_000,
  employerRiskRate: 0.008, // 0.8% Occupational Risk
  employerHealthRate: 0.026, // 2.6% Health Care
  employerPensionRate: 0.02, // 2.0% Pension (Employer)
  employeePensionRate: 0.02, // 2.0% Pension (Employee)
  standardWorkingDaysPerMonth: 26,
  standardWorkingHoursPerDay: 8,
};

const DEFAULT_SALARY_COMPONENTS = [
  { code: 'BASE', name: 'Base Salary', nameKm: 'ប្រាក់បៀវត្សរ៍គោល', componentType: 'EARNING', taxTreatment: 'TAXABLE', nssfContributory: true, defaultAmount: 0 },
  { code: 'ALLOW_TRANS', name: 'Transport & Meal Allowance', nameKm: 'ប្រាក់ឧបត្ថម្ភការធ្វើដំណើរ និងអាហារ', componentType: 'EARNING', taxTreatment: 'TAXABLE', nssfContributory: true, defaultAmount: 0 },
  { code: 'OT', name: 'Overtime Pay', nameKm: 'ប្រាក់ថែមម៉ោង', componentType: 'EARNING', taxTreatment: 'TAXABLE', nssfContributory: false, defaultAmount: 0 },
  { code: 'BONUS', name: 'Performance Bonus', nameKm: 'ប្រាក់រង្វាន់ការងារ', componentType: 'EARNING', taxTreatment: 'TAXABLE', nssfContributory: false, defaultAmount: 0 },
  { code: 'COMM', name: 'Sales Commission', nameKm: 'ប្រាក់កម្រៃជើងសារលក់', componentType: 'EARNING', taxTreatment: 'TAXABLE', nssfContributory: false, defaultAmount: 0 },
  { code: 'REIMB', name: 'Expense Reimbursement', nameKm: 'ការទូទាត់សងចំណាយ', componentType: 'EARNING', taxTreatment: 'REIMBURSEMENT', nssfContributory: false, defaultAmount: 0 },
  { code: 'ADV_DED', name: 'Salary Advance Deduction', nameKm: 'កាត់ប្រាក់ខ្ចីជាមុន', componentType: 'DEDUCTION', taxTreatment: 'NON_TAXABLE', nssfContributory: false, defaultAmount: 0 },
];

/** Idempotently initializes Payroll components, versioned Cambodia statutory rules, and payroll GL accounts. */
export async function ensureWorkspacePayrollSetup(companyId: string) {
  await ensureWorkspaceAccountingSetup(companyId);

  // Ensure dedicated payroll GL accounts exist in Chart of Accounts
  const extraAccounts = [
    { code: '2410', name: 'Tax on Salary Payable (GDT)', nameKm: 'ពន្ធលើប្រាក់បៀវត្សរ៍ត្រូវបង់', accountType: 'LIABILITY', subType: 'TAX_PAYABLE', normalBalance: 'CREDIT', taxTag: 'PAYROLL_TOS' },
    { code: '2420', name: 'NSSF Contributions Payable', nameKm: 'វិភាគទាន ប.ស.ស. ត្រូវបង់', accountType: 'LIABILITY', subType: 'NSSF_PAYABLE', normalBalance: 'CREDIT', taxTag: 'NSSF' },
    { code: '6110', name: 'Employer NSSF Expense', nameKm: 'ចំណាយវិភាគទាន ប.ស.ស. និយោជក', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT', taxTag: 'NSSF' },
  ];
  await prisma.chartOfAccount.createMany({
    data: extraAccounts.map((a) => ({ companyId, ...a, isSystem: true })),
    skipDuplicates: true,
  });

  const compCount = await prisma.salaryComponent.count({ where: { companyId } });
  if (compCount === 0) {
    await prisma.salaryComponent.createMany({
      data: DEFAULT_SALARY_COMPONENTS.map((c) => ({ companyId, ...c })),
      skipDuplicates: true,
    });
  }

  const ruleCount = await prisma.statutoryRuleVersion.count({ where: { companyId } });
  if (ruleCount === 0) {
    await prisma.statutoryRuleVersion.create({
      data: {
        companyId,
        ruleCode: 'KH_TOS_NSSF_2026_V1',
        name: 'Cambodia GDT Tax on Salary & NSSF (2026 Reference)',
        legalSource: 'Cambodia Law on Taxation (GDT), NSSF Sub-Decrees (Risk 0.8%, Health 2.6%, Pension 2%+2%), MLVT Labour Law',
        effectiveFrom: new Date('2026-01-01T00:00:00Z'),
        exchangeRateKhr: 4100,
        rulesJson: DEFAULT_CAMBODIA_STATUTORY_RULES as unknown as P.InputJsonValue,
        professionallyApproved: false,
        isActive: true,
      },
    });
  }
}

/** Deterministic progressive Cambodia Tax on Salary (ToS) calculation in KHR. */
export function calculateCambodiaToS(params: {
  taxableGrossKhr: number;
  taxResidency: 'RESIDENT' | 'NON_RESIDENT' | string;
  dependentsCount: number;
  hasSpouseRelief: boolean;
  rules: CambodiaStatutoryRules;
}) {
  const grossKhr = Math.max(0, Math.round(params.taxableGrossKhr));
  if (params.taxResidency === 'NON_RESIDENT') {
    const taxKhr = Math.round(grossKhr * params.rules.nonResidentRate);
    return { dependentReliefKhr: 0, netTaxableKhr: grossKhr, taxOnSalaryKhr: taxKhr };
  }

  const reliefUnits = Math.max(0, params.dependentsCount) + (params.hasSpouseRelief ? 1 : 0);
  const dependentReliefKhr = reliefUnits * params.rules.dependentReliefKhr;
  const netTaxableKhr = Math.max(0, grossKhr - dependentReliefKhr);

  let remaining = netTaxableKhr;
  let prevCap = 0;
  let taxKhr = 0;

  for (const bracket of params.rules.residentBracketsKhr) {
    if (remaining <= 0) break;
    const bandWidth = bracket.upToKhr === null ? remaining : Math.max(0, bracket.upToKhr - prevCap);
    const taxableInBand = Math.min(remaining, bandWidth);
    taxKhr += taxableInBand * bracket.rate;
    remaining -= taxableInBand;
    if (bracket.upToKhr !== null) prevCap = bracket.upToKhr;
  }

  return {
    dependentReliefKhr,
    netTaxableKhr,
    taxOnSalaryKhr: Math.round(taxKhr),
  };
}

/** Deterministic Cambodia NSSF calculation with contributory wage floor & ceiling (KHR). */
export function calculateCambodiaNssf(params: { contributoryWageKhr: number; rules: CambodiaStatutoryRules }) {
  if (params.contributoryWageKhr <= 0) {
    return { cappedWageKhr: 0, employeeNssfKhr: 0, employerNssfKhr: 0 };
  }
  const cappedWageKhr = Math.min(
    params.rules.nssfWageCeilingKhr,
    Math.max(params.rules.nssfWageFloorKhr, Math.round(params.contributoryWageKhr)),
  );
  const employeeNssfKhr = Math.round(cappedWageKhr * params.rules.employeePensionRate);
  const employerRate = params.rules.employerRiskRate + params.rules.employerHealthRate + params.rules.employerPensionRate;
  const employerNssfKhr = Math.round(cappedWageKhr * employerRate);
  return { cappedWageKhr, employeeNssfKhr, employerNssfKhr };
}

/** Creates or recalculates a DRAFT payroll run for a given YYYY-MM period. */
export async function generateDraftPayrollRun(params: {
  companyId: string;
  periodKey: string;
  payDate?: Date;
  exchangeRateKhr?: number;
  existingRunId?: string;
  overrides?: Record<string, { allowancesUsd?: number; bonusUsd?: number; commissionUsd?: number; reimbursementsUsd?: number; otherDeductionsUsd?: number }>;
  actorId?: string | null;
  actorName?: string | null;
}) {
  await ensureWorkspacePayrollSetup(params.companyId);

  if (params.existingRunId) {
    const existing = await prisma.payrollRun.findFirst({ where: { id: params.existingRunId, companyId: params.companyId } });
    if (!existing) throw new HttpError(404, 'Payroll run not found');
    if (existing.status !== 'DRAFT') {
      throw new HttpError(409, `Cannot recalculate payroll run in status "${existing.status}". Only DRAFT runs can be recalculated.`);
    }
  }

  const [y, m] = params.periodKey.split('-').map(Number);
  const periodStart = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0));
  const periodEnd = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
  const daysInMonth = periodEnd.getUTCDate();

  const [ruleVer, employees, attendance, approvedUnpaidLeaves, approvedCommissions, approvedAdjustments, approvedOts] = await Promise.all([
    prisma.statutoryRuleVersion.findFirst({ where: { companyId: params.companyId, isActive: true }, orderBy: { effectiveFrom: 'desc' } }),
    prisma.employee.findMany({
      where: {
        companyId: params.companyId,
        status: { in: ['ACTIVE', 'ON_LEAVE'] },
        hireDate: { lte: periodEnd },
      },
      orderBy: { employeeCode: 'asc' },
    }),
    prisma.attendanceRecord.findMany({
      where: { companyId: params.companyId, workDate: { gte: periodStart, lte: periodEnd } },
    }),
    prisma.leaveRequest.findMany({
      where: {
        companyId: params.companyId,
        leaveType: 'UNPAID',
        status: 'APPROVED',
        startDate: { lte: periodEnd },
        endDate: { gte: periodStart },
      },
    }),
    prisma.salesCommissionEntry.findMany({
      where: {
        companyId: params.companyId,
        periodKey: params.periodKey,
        OR: [{ status: 'APPROVED' }, ...(params.existingRunId ? [{ payrollRunId: params.existingRunId }] : [])],
      },
    }),
    prisma.payrollAdjustment.findMany({
      where: {
        companyId: params.companyId,
        periodKey: params.periodKey,
        OR: [{ status: 'APPROVED' }, ...(params.existingRunId ? [{ payrollRunId: params.existingRunId }] : [])],
      },
    }),
    prisma.overtimeRequest.findMany({
      where: {
        companyId: params.companyId,
        workDate: { gte: periodStart, lte: periodEnd },
        status: { in: ['SUPERVISOR_APPROVED', 'HR_VERIFIED'] },
        OR: [{ payrollRunId: null }, ...(params.existingRunId ? [{ payrollRunId: params.existingRunId }] : [])],
      },
    }),
  ]);

  if (employees.length === 0) {
    throw new HttpError(422, 'No active employees found for this payroll period. Add employees first.');
  }

  const rules = (ruleVer?.rulesJson as unknown as CambodiaStatutoryRules) ?? DEFAULT_CAMBODIA_STATUTORY_RULES;
  const rateKhr = params.exchangeRateKhr ?? ruleVer?.exchangeRateKhr ?? 4100;

  const computedItems = employees.map((emp) => {
    const baseUsd = dec(emp.baseSalary);
    const ov = params.overrides?.[emp.id] ?? {};

    // Part-month pro-rating if hired during this month
    let activeDays = daysInMonth;
    if (emp.hireDate > periodStart && emp.hireDate <= periodEnd) {
      activeDays = Math.max(1, daysInMonth - emp.hireDate.getUTCDate() + 1);
    }
    const proratedBaseUsd = activeDays < daysInMonth ? r2((baseUsd * activeDays) / daysInMonth) : baseUsd;

    // Attendance OT calculation (legacy AttendanceRecord + approved/verified OvertimeRequests)
    const empAtt = attendance.filter((a) => a.employeeId === emp.id);
    const empOts = approvedOts.filter((o) => o.employeeId === emp.id);
    const hourlyRate = baseUsd / (rules.standardWorkingDaysPerMonth * rules.standardWorkingHoursPerDay);
    const legacyOtUsd = empAtt.reduce((s, a) => s + a.overtimeHours * hourlyRate * a.overtimeMultiplier, 0);
    const approvedOtUsd = empOts.reduce((s, o) => s + (o.approvedHours || o.requestedHours) * hourlyRate * o.multiplier, 0);
    const overtimeUsd = r2(legacyOtUsd + approvedOtUsd);

    // Only approved UNPAID_LEAVE triggers salary deduction (never unvalidated absences)
    const unpaidDays = approvedUnpaidLeaves
      .filter((lv) => lv.employeeId === emp.id)
      .reduce((s, lv) => s + lv.days, 0);
    const dailyRate = baseUsd / rules.standardWorkingDaysPerMonth;
    const unpaidLeaveDeductionUsd = r2(unpaidDays * dailyRate);

    const empComms = approvedCommissions.filter((c) => c.employeeId === emp.id);
    const syncedCommUsd = r2(empComms.reduce((s, c) => s + dec(c.commissionUsd), 0));

    const empAdjs = approvedAdjustments.filter((a) => a.employeeId === emp.id);
    const syncedReimbUsd = r2(empAdjs.filter((a) => a.adjustmentType === 'REIMBURSEMENT').reduce((s, a) => s + dec(a.amountUsd), 0));
    const syncedBonusUsd = r2(empAdjs.filter((a) => a.adjustmentType === 'BONUS' || a.adjustmentType === 'CORRECTION').reduce((s, a) => s + dec(a.amountUsd), 0));
    const syncedAdvDedUsd = r2(empAdjs.filter((a) => a.adjustmentType === 'ADVANCE_DEDUCTION').reduce((s, a) => s + dec(a.amountUsd), 0));

    const allowancesUsd = r2(ov.allowancesUsd ?? 0);
    const bonusUsd = r2((ov.bonusUsd ?? 0) + syncedBonusUsd);
    const commissionUsd = r2((ov.commissionUsd ?? 0) + syncedCommUsd);
    const reimbursementsUsd = r2((ov.reimbursementsUsd ?? 0) + syncedReimbUsd);
    const otherDeductionsUsd = r2((ov.otherDeductionsUsd ?? 0) + syncedAdvDedUsd);

    const taxableEarningsUsd = r2(Math.max(0, proratedBaseUsd + allowancesUsd + overtimeUsd + bonusUsd + commissionUsd - unpaidLeaveDeductionUsd));
    const grossSalaryUsd = r2(taxableEarningsUsd + reimbursementsUsd);

    // Cambodia ToS (in KHR)
    const tos = calculateCambodiaToS({
      taxableGrossKhr: taxableEarningsUsd * rateKhr,
      taxResidency: emp.taxResidency,
      dependentsCount: emp.dependentsCount,
      hasSpouseRelief: emp.hasSpouseRelief,
      rules,
    });
    const taxOnSalaryUsd = r2(tos.taxOnSalaryKhr / rateKhr);

    // Cambodia NSSF (in KHR)
    const nssf = calculateCambodiaNssf({
      contributoryWageKhr: (proratedBaseUsd + allowancesUsd) * rateKhr,
      rules,
    });
    const employeeNssfUsd = r2(nssf.employeeNssfKhr / rateKhr);
    const employerNssfUsd = r2(nssf.employerNssfKhr / rateKhr);

    const netSalaryUsd = r2(Math.max(0, grossSalaryUsd - taxOnSalaryUsd - employeeNssfUsd - otherDeductionsUsd));

    return {
      companyId: params.companyId,
      employeeId: emp.id,
      baseSalaryUsd: baseUsd,
      proratedBaseUsd,
      allowancesUsd,
      overtimeUsd,
      bonusUsd,
      commissionUsd,
      reimbursementsUsd,
      grossSalaryUsd,
      unpaidLeaveDeductionUsd,
      otherDeductionsUsd,
      taxableIncomeKhr: tos.netTaxableKhr,
      dependentReliefKhr: tos.dependentReliefKhr,
      taxOnSalaryKhr: tos.taxOnSalaryKhr,
      taxOnSalaryUsd,
      employeeNssfKhr: nssf.employeeNssfKhr,
      employeeNssfUsd,
      employerNssfKhr: nssf.employerNssfKhr,
      employerNssfUsd,
      netSalaryUsd,
      snapshotJson: {
        employeeCode: emp.employeeCode,
        employeeName: `${emp.firstName} ${emp.lastName}`,
        employeeNameKm: emp.fullNameKm,
        department: emp.department,
        position: emp.position,
        taxResidency: emp.taxResidency,
        paymentMethod: emp.paymentMethod,
        bankName: emp.bankName,
        bankAccountLast4: emp.bankAccountLast4,
        ruleCode: ruleVer?.ruleCode ?? 'KH_TOS_NSSF_2026_V1',
        exchangeRateKhr: rateKhr,
      } as P.InputJsonValue,
    };
  });

  const totals = {
    employeeCount: computedItems.length,
    totalGrossUsd: r2(computedItems.reduce((s, i) => s + i.grossSalaryUsd, 0)),
    totalTaxUsd: r2(computedItems.reduce((s, i) => s + i.taxOnSalaryUsd, 0)),
    totalEmployeeNssfUsd: r2(computedItems.reduce((s, i) => s + i.employeeNssfUsd, 0)),
    totalEmployerNssfUsd: r2(computedItems.reduce((s, i) => s + i.employerNssfUsd, 0)),
    totalDeductionsUsd: r2(computedItems.reduce((s, i) => s + i.otherDeductionsUsd + i.unpaidLeaveDeductionUsd, 0)),
    totalNetUsd: r2(computedItems.reduce((s, i) => s + i.netSalaryUsd, 0)),
  };

  const runNumber = params.existingRunId ? undefined : await nextDocumentNumber(params.companyId, 'PAYROLL_RUN', 'PR');

  return prisma.$transaction(async (tx) => {
    let run;
    if (params.existingRunId) {
      await tx.payrollRunItem.deleteMany({ where: { payrollRunId: params.existingRunId } });
      run = await tx.payrollRun.update({
        where: { id: params.existingRunId },
        data: {
          exchangeRateKhr: rateKhr,
          ruleVersionId: ruleVer?.id ?? null,
          ...totals,
          items: { create: computedItems },
        },
        include: { items: { include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, fullNameKm: true, department: true, position: true, bankName: true, bankAccountLast4: true } } } } },
      });
    } else {
      run = await tx.payrollRun.create({
        data: {
          companyId: params.companyId,
          runNumber: runNumber!,
          periodKey: params.periodKey,
          payDate: params.payDate ?? periodEnd,
          ruleVersionId: ruleVer?.id ?? null,
          exchangeRateKhr: rateKhr,
          status: 'DRAFT',
          preparedById: params.actorId ?? null,
          preparedByName: params.actorName ?? 'HR',
          ...totals,
          items: { create: computedItems },
        },
        include: { items: { include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, fullNameKm: true, department: true, position: true, bankName: true, bankAccountLast4: true } } } } },
      });
    }

    // Link included commissions & approved adjustments to this run so they are never double-counted
    if (approvedCommissions.length > 0) {
      await tx.salesCommissionEntry.updateMany({
        where: { id: { in: approvedCommissions.map((c) => c.id) } },
        data: { status: 'INCLUDED_IN_PAYROLL', payrollRunId: run.id },
      });
    }
    if (approvedAdjustments.length > 0) {
      await tx.payrollAdjustment.updateMany({
        where: { id: { in: approvedAdjustments.map((a) => a.id) } },
        data: { status: 'APPLIED', payrollRunId: run.id },
      });
    }
    if (approvedOts.length > 0) {
      await tx.overtimeRequest.updateMany({
        where: { id: { in: approvedOts.map((o) => o.id) } },
        data: { payrollRunId: run.id },
      });
    }

    await tx.payrollAuditEvent.create({
      data: {
        companyId: params.companyId,
        action: params.existingRunId ? 'PAYROLL_RECALCULATED' : 'PAYROLL_PREPARED',
        entityType: 'payroll_run',
        entityId: run.id,
        actorId: params.actorId ?? null,
        actorName: params.actorName ?? 'HR',
        details: { runNumber: run.runNumber, periodKey: run.periodKey, employeeCount: totals.employeeCount, totalNetUsd: totals.totalNetUsd } as P.InputJsonValue,
      },
    });

    return run;
  });
}

/** Posts balanced, idempotent Payroll Accrual Double-Entry Journal to AutoBooks Smart Accounting upon Manager Approval. */
export async function postPayrollAccrualToLedger(
  companyId: string,
  runId: string,
  actorId?: string | null,
  actorName?: string | null,
  opts?: { idempotencyKey?: string; description?: string },
) {
  await ensureWorkspacePayrollSetup(companyId);
  const run = await prisma.payrollRun.findFirst({ where: { id: runId, companyId } });
  if (!run) throw new HttpError(404, 'Payroll run not found');

  const gross = dec(run.totalGrossUsd);
  const empNssf = dec(run.totalEmployeeNssfUsd);
  const erNssf = dec(run.totalEmployerNssfUsd);
  const tax = dec(run.totalTaxUsd);
  const net = dec(run.totalNetUsd);
  const totalNssfPayable = r2(empNssf + erNssf);
  // Balance any rounding/other deductions into Payroll Payable (2400) so Dr === Cr strictly
  const totalDebits = r2(gross + erNssf);
  const payrollPayable = r2(totalDebits - tax - totalNssfPayable);

  if (totalDebits <= 0) return null;

  const lines: { accountCode: string; debit: number; credit: number; description: string }[] = [
    { accountCode: '6100', debit: gross, credit: 0, description: `Gross Salaries & Wages — ${run.periodKey} (${run.runNumber})` },
  ];
  if (erNssf > 0) {
    lines.push({ accountCode: '6110', debit: erNssf, credit: 0, description: `Employer NSSF Expense — ${run.periodKey} (${run.runNumber})` });
  }
  if (tax > 0) {
    lines.push({ accountCode: '2410', debit: 0, credit: tax, description: `Tax on Salary Payable (GDT) — ${run.periodKey}` });
  }
  if (empNssf > 0) {
    lines.push({ accountCode: '2420', debit: 0, credit: empNssf, description: `Employee NSSF Payable (2%) — ${run.periodKey}` });
  }
  if (erNssf > 0) {
    lines.push({ accountCode: '2420', debit: 0, credit: erNssf, description: `Employer NSSF Payable (5.4%) — ${run.periodKey}` });
  }
  if (payrollPayable > 0) {
    lines.push({ accountCode: '2400', debit: 0, credit: payrollPayable, description: `Net Salaries Payable (${net.toFixed(2)} net) — ${run.periodKey}` });
  }

  return postJournalEntry({
    companyId,
    journalCode: 'GJ',
    entryDate: run.payDate,
    description: opts?.description ?? `Payroll Accrual ${run.runNumber} (${run.periodKey})`,
    reference: run.runNumber,
    sourceType: 'PAYROLL_ACCRUAL',
    sourceId: run.id,
    idempotencyKey: opts?.idempotencyKey ?? `acct:payroll-accrual:${run.id}`,
    currency: 'USD',
    exchangeRate: run.exchangeRateKhr,
    actorId,
    actorName,
    lines,
  });
}

/** Reverses an APPROVED (unpaid) payroll run: reverses its GL accrual journal, marks run REVERSED, and releases linked inputs. */
export async function reversePayrollRun(companyId: string, runId: string, reason: string, actorId?: string | null, actorName?: string | null) {
  const run = await prisma.payrollRun.findFirst({ where: { id: runId, companyId } });
  if (!run) throw new HttpError(404, 'Payroll run not found');
  if (run.status === 'PAID') {
    throw new HttpError(409, 'Paid payroll runs cannot be directly reversed. Create an adjustment entry in the next period.');
  }
  if (run.status !== 'APPROVED') {
    throw new HttpError(409, `Only APPROVED payroll runs can be reversed (current: ${run.status}).`);
  }

  let reversalJournalId: string | null = null;
  if (run.accrualJournalEntryId) {
    const rev = await reverseJournalEntry(companyId, run.accrualJournalEntryId, reason || `Reverse ${run.runNumber}`, actorId, actorName);
    reversalJournalId = rev.id;
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.salesCommissionEntry.updateMany({
      where: { companyId, payrollRunId: run.id },
      data: { status: 'APPROVED', payrollRunId: null },
    });
    await tx.payrollAdjustment.updateMany({
      where: { companyId, payrollRunId: run.id },
      data: { status: 'APPROVED', payrollRunId: null },
    });
    const r = await tx.payrollRun.update({
      where: { id: run.id },
      data: { status: 'REVERSED' },
    });
    await tx.payrollAuditEvent.create({
      data: {
        companyId,
        action: 'PAYROLL_REVERSED',
        entityType: 'payroll_run',
        entityId: run.id,
        actorId: actorId ?? null,
        actorName: actorName ?? 'Admin',
        details: { reason, reversalJournalId } as P.InputJsonValue,
      },
    });
    return r;
  });

  await emitIntegrationEvent({
    companyId,
    eventType: 'PAYROLL_REVERSED',
    idempotencyKey: `evt:payroll-reversed:${run.id}`,
    sourceModule: 'PAYROLL',
    sourceEntityType: 'payroll_run',
    sourceEntityId: run.id,
    targetModule: 'ACCOUNTING',
    payload: { runNumber: run.runNumber, periodKey: run.periodKey, reversalJournalId, reason },
  });

  return { run: updated, reversalJournalId };
}

/** Posts balanced, idempotent Payroll Payment Settlement Journal (Dr 2400 Salaries Payable, Cr Bank/Cash). Supports full or partial payments. */
export async function postPayrollPaymentToLedger(
  companyId: string,
  runId: string,
  method: 'BANK_TRANSFER' | 'CASH' | 'KHQR',
  paymentRef: string,
  actorId?: string | null,
  actorName?: string | null,
  amountUsd?: number,
) {
  await ensureWorkspacePayrollSetup(companyId);
  const run = await prisma.payrollRun.findFirst({ where: { id: runId, companyId } });
  if (!run) throw new HttpError(404, 'Payroll run not found');
  const payAmount = amountUsd !== undefined ? r2(amountUsd) : dec(run.totalNetUsd);
  if (payAmount <= 0) return null;

  const isCash = method === 'CASH';
  const idempKey = amountUsd !== undefined ? `acct:payroll-payment:${run.id}:${paymentRef}` : `acct:payroll-payment:${run.id}`;
  return postJournalEntry({
    companyId,
    journalCode: isCash ? 'CSH' : 'BNK',
    entryDate: new Date(),
    description: `Salary Payment Release (${method}) — ${run.runNumber} (${run.periodKey})`,
    reference: paymentRef || run.runNumber,
    sourceType: 'PAYROLL_PAYMENT',
    sourceId: run.id,
    idempotencyKey: idempKey,
    currency: 'USD',
    exchangeRate: run.exchangeRateKhr,
    actorId,
    actorName,
    lines: [
      { accountCode: '2400', debit: payAmount, credit: 0, description: `Clear Salaries Payable — ${run.runNumber} (${paymentRef})` },
      { accountCode: isCash ? '1010' : '1020', debit: 0, credit: payAmount, description: `Salary Disbursement (${method}) — ${paymentRef}` },
    ],
  });
}

/** Generates a bilingual Khmer + English A4 Payslip PDF via Document Studio's PDF engine. */
export async function renderPayslipPdf(companyId: string, runId: string, itemId: string, style: DocumentReportStyle = 'modern') {
  const [comp, item] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true, taxIdentifier: true } }),
    prisma.payrollRunItem.findFirst({
      where: { id: itemId, payrollRunId: runId, companyId },
      include: { payrollRun: true, employee: true },
    }),
  ]);
  if (!item) throw new HttpError(404, 'Payslip not found');

  const empName = `${item.employee.firstName} ${item.employee.lastName}${item.employee.fullNameKm ? ` (${item.employee.fullNameKm})` : ''}`;
  const lines = [
    {
      // Joining or leaving mid-month pays only the days employed: say so, or the line looks wrong next to the monthly salary.
      name:
        dec(item.proratedBaseUsd) > 0 && Math.abs(dec(item.baseSalaryUsd) - dec(item.proratedBaseUsd)) >= 0.01
          ? `Base Salary, days worked (monthly $${dec(item.baseSalaryUsd).toFixed(2)}) / ប្រាក់បៀវត្សរ៍គោល តាមថ្ងៃធ្វើការ`
          : 'Base Salary / ប្រាក់បៀវត្សរ៍គោល',
      quantity: 'Earning',
      total: dec(item.proratedBaseUsd),
    },
    ...(dec(item.allowancesUsd) > 0 ? [{ name: 'Allowances / ប្រាក់ឧបត្ថម្ភ', quantity: 'Earning', total: dec(item.allowancesUsd) }] : []),
    ...(dec(item.overtimeUsd) > 0 ? [{ name: 'Overtime Pay / ប្រាក់ថែមម៉ោង', quantity: 'Earning', total: dec(item.overtimeUsd) }] : []),
    ...(dec(item.bonusUsd) > 0 ? [{ name: 'Bonus / ប្រាក់រង្វាន់', quantity: 'Earning', total: dec(item.bonusUsd) }] : []),
    ...(dec(item.commissionUsd) > 0 ? [{ name: 'Sales Commission / កម្រៃជើងសារ', quantity: 'Earning', total: dec(item.commissionUsd) }] : []),
    ...(dec(item.reimbursementsUsd) > 0 ? [{ name: 'Reimbursements / ប្រាក់សងវិញ', quantity: 'Earning', total: dec(item.reimbursementsUsd) }] : []),
    ...(dec(item.unpaidLeaveDeductionUsd) > 0 ? [{ name: 'Unpaid Leave Deduction / កាត់ឈប់ឥតប្រាក់ខែ', quantity: 'Deduction', total: -dec(item.unpaidLeaveDeductionUsd) }] : []),
    { name: `Tax on Salary (ToS · ${Math.round(dec(item.taxOnSalaryKhr)).toLocaleString()} KHR) / ពន្ធលើប្រាក់បៀវត្សរ៍`, quantity: 'Tax', total: -dec(item.taxOnSalaryUsd) || 0 },
    { name: `Employee NSSF Pension (2% · ${Math.round(dec(item.employeeNssfKhr)).toLocaleString()} KHR) / វិភាគទាន ប.ស.ស.`, quantity: 'NSSF', total: -dec(item.employeeNssfUsd) || 0 },
    ...(dec(item.otherDeductionsUsd) > 0 ? [{ name: 'Other Deductions / ការកាត់ផ្សេងៗ', quantity: 'Deduction', total: -dec(item.otherDeductionsUsd) }] : []),
  ];

  return renderDocumentPdfBuffer(
    {
      documentNumber: `PS-${item.payrollRun.periodKey.replace('-', '')}-${item.employee.employeeCode}`,
      docType: 'PAYSLIP',
      title: 'MONTHLY PAYSLIP / លិខិតបើកប្រាក់បៀវត្សរ៍',
      status: item.payrollRun.status,
      paymentStatus: item.paymentStatus,
      paperSize: 'A4',
      orientation: 'PORTRAIT',
      currency: 'USD',
      subtotal: dec(item.grossSalaryUsd),
      discountAmount: r2(dec(item.taxOnSalaryUsd) + dec(item.employeeNssfUsd) + dec(item.otherDeductionsUsd)),
      taxAmount: 0,
      totalAmount: dec(item.netSalaryUsd),
      paidAmount: dec(item.paidAmountUsd),
      paymentMethod: item.employee.paymentMethod,
      snapshotData: {
        company: { name: comp?.displayName || comp?.name || 'Workspace', tin: comp?.taxIdentifier || 'Not Set', exchangeRateKhr: item.payrollRun.exchangeRateKhr },
        employee: {
          name: empName,
          code: item.employee.employeeCode,
          department: item.employee.department,
          position: item.employee.position,
          bank: item.employee.bankName
            ? `${item.employee.bankName}${item.employee.bankAccountLast4 ? ` (****${item.employee.bankAccountLast4})` : ''}`
            : item.employee.paymentMethod,
        },
        invoice: { number: item.payrollRun.runNumber, date: item.payrollRun.payDate.toISOString().slice(0, 10), discount_label: 'Deductions / ការកាត់កង' },
        items: lines,
      },
      snapshotLayout: {
        marginMm: 14,
        accentColor: '#0F766E',
        showPageNumbers: true,
        blocks: [
          { id: 'h1', type: 'HEADER', title: 'MONTHLY PAYSLIP / លិខិតបើកប្រាក់បៀវត្សរ៍', content: `${comp?.displayName || comp?.name || 'Workspace'} · Period: ${item.payrollRun.periodKey} · Rate: ${item.payrollRun.exchangeRateKhr} KHR/USD` },
          {
            id: 'kv',
            type: 'KEY_VALUE_GRID',
            title: 'Employee Details / ព័ត៌មានបុគ្គលិក',
            fields: [
              { label: 'Employee / បុគ្គលិក', value: '{{employee.name}}' },
              { label: 'Employee ID / លេខកូដ', value: '{{employee.code}}' },
              { label: 'Department / ផ្នែក', value: '{{employee.department}}' },
              { label: 'Position / តួនាទី', value: '{{employee.position}}' },
              { label: 'Payroll Run / លេខបញ្ជី', value: '{{invoice.number}}' },
              { label: 'Payment Method / វិធីបង់', value: '{{employee.bank}}' },
            ],
          },
          {
            id: 'tbl',
            type: 'ITEMS_TABLE',
            title: 'Earnings & Statutory Deductions / ប្រាក់ចំណូល និងការកាត់កង',
            columns: [
              { key: 'name', label: 'Component / ធាតុផ្សំ', align: 'left' },
              { key: 'quantity', label: 'Type', align: 'right' },
              { key: 'total', label: 'Amount ($)', align: 'right' },
            ],
          },
          { id: 'tot', type: 'TOTALS_BOX' },
          { id: 'sig', type: 'SIGNATURE_ROW', signatures: ['HR / Payroll Manager', 'Employee Signature / ហត្ថលេខាបុគ្គលិក'] },
          { id: 'ft', type: 'FOOTER', content: 'Confidential Employee Payslip · Generated by AutoBooks Smart Payroll & HR', align: 'center' },
        ],
      },
    },
    style,
  );
}
