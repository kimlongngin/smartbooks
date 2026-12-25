import { Router } from 'express';
import { assertPlanCount } from '../lib/planLimits';
import { z } from 'zod';
import type { Prisma as P } from '@dataflow/database';
import { prisma, ah, parse, HttpError, notFound } from '../lib/core';
import { withQuota } from '../lib/subscriptions';
import { requireAuth } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { encryptToken } from '../lib/commerceEngine';
import { nextDocumentNumber, type DocumentReportStyle } from '../lib/documentStudioEngine';
import {
  ensureWorkspacePayrollSetup,
  generateDraftPayrollRun,
  postPayrollAccrualToLedger,
  postPayrollPaymentToLedger,
  renderPayslipPdf,
  reversePayrollRun,
} from '../lib/payrollEngine';
import { emitIntegrationEvent } from '../lib/integrationEngine';

export const payrollRouter = Router();
payrollRouter.use(requireAuth);

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const dec = (v: unknown) => r2(Number(v ?? 0));

// ───────────────────────── Payroll Overview & Analytics ─────────────────────────

payrollRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await ensureWorkspacePayrollSetup(company!.id);

    const [employees, runs, pendingLeaves, ruleVersion] = await Promise.all([
      prisma.employee.findMany({ where: { companyId: company!.id } }),
      prisma.payrollRun.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' }, take: 12 }),
      prisma.leaveRequest.count({ where: { companyId: company!.id, status: 'PENDING' } }),
      prisma.statutoryRuleVersion.findFirst({ where: { companyId: company!.id, isActive: true }, orderBy: { effectiveFrom: 'desc' } }),
    ]);

    const activeEmps = employees.filter((e) => e.status === 'ACTIVE' || e.status === 'ON_LEAVE');
    const approvedRuns = runs.filter((r) => ['APPROVED', 'PAID', 'LOCKED'].includes(r.status));
    const latestApproved = approvedRuns[0] ?? null;

    // Department salary breakdown
    const deptMap = new Map<string, { department: string; headcount: number; monthlyBaseUsd: number }>();
    for (const e of activeEmps) {
      const cur = deptMap.get(e.department) ?? { department: e.department, headcount: 0, monthlyBaseUsd: 0 };
      cur.headcount += 1;
      cur.monthlyBaseUsd = r2(cur.monthlyBaseUsd + dec(e.baseSalary));
      deptMap.set(e.department, cur);
    }

    const unpaidRuns = runs.filter((r) => r.status === 'APPROVED');
    const outstandingPayrollUsd = r2(unpaidRuns.reduce((s, r) => s + dec(r.totalNetUsd), 0));

    res.json({
      kpis: {
        activeHeadcount: activeEmps.length,
        totalEmployees: employees.length,
        pendingLeaves,
        latestPayrollGrossUsd: latestApproved ? dec(latestApproved.totalGrossUsd) : 0,
        latestPayrollNetUsd: latestApproved ? dec(latestApproved.totalNetUsd) : 0,
        latestTaxOnSalaryUsd: latestApproved ? dec(latestApproved.totalTaxUsd) : 0,
        latestEmployerNssfUsd: latestApproved ? dec(latestApproved.totalEmployerNssfUsd) : 0,
        outstandingPayrollUsd,
        ruleProfessionallyApproved: ruleVersion?.professionallyApproved ?? false,
      },
      byDepartment: [...deptMap.values()].sort((a, b) => b.monthlyBaseUsd - a.monthlyBaseUsd),
      recentRuns: runs.map((r) => ({
        ...r,
        totalGrossUsd: dec(r.totalGrossUsd),
        totalTaxUsd: dec(r.totalTaxUsd),
        totalEmployeeNssfUsd: dec(r.totalEmployeeNssfUsd),
        totalEmployerNssfUsd: dec(r.totalEmployerNssfUsd),
        totalNetUsd: dec(r.totalNetUsd),
      })),
    });
  }),
);

// ───────────────────────── Employee Directory (Encrypted Sensitive Fields) ─────────────────────────

payrollRouter.get(
  '/employees',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await ensureWorkspacePayrollSetup(company!.id);
    const items = await prisma.employee.findMany({
      where: { companyId: company!.id },
      orderBy: { employeeCode: 'asc' },
    });
    // Never return raw encrypted blobs in list views; expose only masked last-4 digits
    res.json({
      items: items.map((e) => ({
        id: e.id,
        employeeCode: e.employeeCode,
        firstName: e.firstName,
        lastName: e.lastName,
        fullNameKm: e.fullNameKm,
        email: e.email,
        phone: e.phone,
        department: e.department,
        position: e.position,
        departmentId: e.departmentId,
        positionId: e.positionId,
        branchId: e.branchId,
        managerId: e.managerId,
        salaryGradeId: e.salaryGradeId,
        workScheduleId: e.workScheduleId,
        costCenterId: e.costCenterId,
        employmentType: e.employmentType,
        payBasis: e.payBasis,
        baseSalary: dec(e.baseSalary),
        currency: e.currency,
        hireDate: e.hireDate,
        status: e.status,
        taxResidency: e.taxResidency,
        dependentsCount: e.dependentsCount,
        hasSpouseRelief: e.hasSpouseRelief,
        paymentMethod: e.paymentMethod,
        bankName: e.bankName,
        bankAccountLast4: e.bankAccountLast4,
        hasNationalId: Boolean(e.nationalIdEncrypted),
        hasNssfNumber: Boolean(e.nssfNumberEncrypted),
        annualLeaveBalance: e.annualLeaveBalance,
        sickLeaveBalance: e.sickLeaveBalance,
      })),
    });
  }),
);

const employeeSchema = z.object({
  employeeCode: z.string().trim().min(2).max(40).optional(),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  fullNameKm: z.string().trim().max(160).optional().nullable(),
  email: z.string().trim().email().optional().nullable().or(z.literal('')),
  phone: z.string().trim().max(60).optional().nullable(),
  department: z.string().trim().min(1).max(80).default('Operations'),
  position: z.string().trim().min(1).max(80).default('Staff'),
  departmentId: z.string().uuid().optional().nullable(),
  positionId: z.string().uuid().optional().nullable(),
  branchId: z.string().uuid().optional().nullable(),
  managerId: z.string().uuid().optional().nullable(),
  salaryGradeId: z.string().uuid().optional().nullable(),
  workScheduleId: z.string().uuid().optional().nullable(),
  costCenterId: z.string().uuid().optional().nullable(),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN']).default('FULL_TIME'),
  payBasis: z.enum(['MONTHLY', 'DAILY', 'HOURLY']).default('MONTHLY'),
  baseSalary: z.number().min(0),
  currency: z.enum(['USD', 'KHR']).default('USD'),
  hireDate: z.string().optional(),
  taxResidency: z.enum(['RESIDENT', 'NON_RESIDENT']).default('RESIDENT'),
  dependentsCount: z.number().int().min(0).max(20).default(0),
  hasSpouseRelief: z.boolean().default(false),
  paymentMethod: z.enum(['BANK_TRANSFER', 'CASH', 'KHQR']).default('BANK_TRANSFER'),
  bankName: z.string().trim().max(80).optional().nullable(),
  bankAccountNumber: z.string().trim().max(60).optional().nullable(),
  nationalId: z.string().trim().max(60).optional().nullable(),
  nssfNumber: z.string().trim().max(60).optional().nullable(),
});

payrollRouter.post(
  '/employees',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await ensureWorkspacePayrollSetup(company!.id);
    const body = parse(employeeSchema, req.body);

    const code = body.employeeCode || (await nextDocumentNumber(company!.id, 'EMPLOYEE', 'EMP'));
    const bankClean = body.bankAccountNumber?.trim() || null;

    // Resolve master data labels if departmentId / positionId / branchId are supplied
    const [deptRec, posRec, branchRec] = await Promise.all([
      body.departmentId ? prisma.hrDepartment.findFirst({ where: { id: body.departmentId, companyId: company!.id } }) : null,
      body.positionId ? prisma.hrPosition.findFirst({ where: { id: body.positionId, companyId: company!.id } }) : null,
      body.branchId ? prisma.companyBranch.findFirst({ where: { id: body.branchId, companyId: company!.id } }) : null,
    ]);
    if (body.departmentId && !deptRec) throw notFound('Department');
    if (body.positionId && !posRec) throw notFound('Position');
    if (body.branchId && !branchRec) throw notFound('Branch');

    const resolvedDept = deptRec?.name ?? body.department;
    const resolvedPos = posRec?.title ?? body.position;
    const resolvedHireDate = body.hireDate ? new Date(body.hireDate) : new Date();
    await assertPlanCount(company!.id, 'payroll_employees');

    const emp = await prisma.employee.create({
      data: {
        companyId: company!.id,
        employeeCode: code,
        firstName: body.firstName,
        lastName: body.lastName,
        fullNameKm: body.fullNameKm ?? null,
        email: body.email || null,
        phone: body.phone ?? null,
        department: resolvedDept,
        position: resolvedPos,
        departmentId: deptRec?.id ?? null,
        positionId: posRec?.id ?? null,
        branchId: branchRec?.id ?? null,
        managerId: body.managerId ?? null,
        salaryGradeId: body.salaryGradeId ?? posRec?.salaryGradeId ?? null,
        workScheduleId: body.workScheduleId ?? null,
        costCenterId: body.costCenterId ?? deptRec?.costCenterId ?? null,
        employmentType: body.employmentType,
        payBasis: body.payBasis,
        baseSalary: body.baseSalary,
        currency: body.currency,
        hireDate: resolvedHireDate,
        taxResidency: body.taxResidency,
        dependentsCount: body.dependentsCount,
        hasSpouseRelief: body.hasSpouseRelief,
        paymentMethod: body.paymentMethod,
        bankName: body.bankName ?? null,
        bankAccountEncrypted: bankClean ? encryptToken(bankClean) : null,
        bankAccountLast4: bankClean ? bankClean.slice(-4) : null,
        nationalIdEncrypted: body.nationalId?.trim() ? encryptToken(body.nationalId.trim()) : null,
        nssfNumberEncrypted: body.nssfNumber?.trim() ? encryptToken(body.nssfNumber.trim()) : null,
      },
    });

    await prisma.hrEmployeeAssignment.create({
      data: {
        companyId: company!.id,
        employeeId: emp.id,
        changeType: 'HIRE',
        departmentId: emp.departmentId,
        departmentName: resolvedDept,
        positionId: emp.positionId,
        positionTitle: resolvedPos,
        branchId: emp.branchId,
        branchName: branchRec?.name ?? null,
        managerId: emp.managerId,
        salaryGradeId: emp.salaryGradeId,
        costCenterId: emp.costCenterId,
        baseSalaryUsd: body.baseSalary,
        effectiveDate: resolvedHireDate,
        createdByName: req.user!.name,
      },
    });

    await prisma.payrollAuditEvent.create({
      data: {
        companyId: company!.id,
        action: 'EMPLOYEE_CREATED',
        entityType: 'employee',
        entityId: emp.id,
        actorId: req.user!.id,
        actorName: req.user!.name,
        details: { employeeCode: emp.employeeCode, department: emp.department } as P.InputJsonValue,
      },
    });

    res.status(201).json({
      employee: {
        id: emp.id,
        employeeCode: emp.employeeCode,
        firstName: emp.firstName,
        lastName: emp.lastName,
        baseSalary: dec(emp.baseSalary),
        bankAccountLast4: emp.bankAccountLast4,
      },
    });
  }),
);

// ───────────────────────── Attendance & Leave ─────────────────────────

payrollRouter.get(
  '/attendance',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const items = await prisma.attendanceRecord.findMany({
      where: { companyId: company!.id },
      orderBy: { workDate: 'desc' },
      take: 150,
      include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true } } },
    });
    res.json({ items });
  }),
);

payrollRouter.post(
  '/attendance',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        employeeId: z.string().uuid(),
        workDate: z.string(),
        checkIn: z.string().max(20).optional().nullable(),
        checkOut: z.string().max(20).optional().nullable(),
        status: z.enum(['PRESENT', 'LATE', 'ABSENT', 'PAID_LEAVE', 'UNPAID_LEAVE', 'HOLIDAY']).default('PRESENT'),
        lateMinutes: z.number().int().min(0).default(0),
        overtimeHours: z.number().min(0).max(16).default(0),
        overtimeMultiplier: z.number().min(1).max(3).default(1.5),
        notes: z.string().trim().max(300).optional().nullable(),
      }),
      req.body,
    );
    const emp = await prisma.employee.findFirst({ where: { id: body.employeeId, companyId: company!.id } });
    if (!emp) throw notFound('Employee');

    const workDate = new Date(`${body.workDate.slice(0, 10)}T00:00:00Z`);
    const record = await prisma.attendanceRecord.upsert({
      where: { companyId_employeeId_workDate: { companyId: company!.id, employeeId: emp.id, workDate } },
      create: {
        companyId: company!.id,
        employeeId: emp.id,
        workDate,
        checkIn: body.checkIn ?? null,
        checkOut: body.checkOut ?? null,
        status: body.status,
        lateMinutes: body.lateMinutes,
        overtimeHours: body.overtimeHours,
        overtimeMultiplier: body.overtimeMultiplier,
        notes: body.notes ?? null,
      },
      update: {
        checkIn: body.checkIn ?? null,
        checkOut: body.checkOut ?? null,
        status: body.status,
        lateMinutes: body.lateMinutes,
        overtimeHours: body.overtimeHours,
        overtimeMultiplier: body.overtimeMultiplier,
        notes: body.notes ?? null,
      },
    });
    res.status(201).json({ record });
  }),
);

payrollRouter.get(
  '/leave',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const items = await prisma.leaveRequest.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, annualLeaveBalance: true } } },
    });
    res.json({ items });
  }),
);

payrollRouter.post(
  '/leave',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        employeeId: z.string().uuid(),
        leaveType: z.enum(['ANNUAL', 'SICK', 'SPECIAL', 'MATERNITY', 'UNPAID']).default('ANNUAL'),
        startDate: z.string(),
        endDate: z.string(),
        days: z.number().positive().max(180),
        reason: z.string().trim().max(400).optional().nullable(),
      }),
      req.body,
    );
    const emp = await prisma.employee.findFirst({ where: { id: body.employeeId, companyId: company!.id } });
    if (!emp) throw notFound('Employee');

    const leave = await prisma.leaveRequest.create({
      data: {
        companyId: company!.id,
        employeeId: emp.id,
        leaveType: body.leaveType,
        startDate: new Date(body.startDate),
        endDate: new Date(body.endDate),
        days: body.days,
        reason: body.reason ?? null,
      },
    });
    res.status(201).json({ leave });
  }),
);

payrollRouter.post(
  '/leave/:id/decide',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.leaveRequest.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Leave request');
    const body = parse(z.object({ status: z.enum(['APPROVED', 'REJECTED']) }), req.body);

    const leave = await prisma.leaveRequest.update({
      where: { id: existing.id },
      data: { status: body.status, approvedById: req.user!.id, approvedByName: req.user!.name, approvedAt: new Date() },
    });

    if (body.status === 'APPROVED' && (existing.leaveType === 'ANNUAL' || existing.leaveType === 'SICK')) {
      const field = existing.leaveType === 'ANNUAL' ? 'annualLeaveBalance' : 'sickLeaveBalance';
      await prisma.employee.update({
        where: { id: existing.employeeId },
        data: { [field]: { decrement: existing.days } },
      });
    }

    res.json({ leave });
  }),
);

// ───────────────────────── Salary Components & Statutory Rules ─────────────────────────

payrollRouter.get(
  '/components',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await ensureWorkspacePayrollSetup(company!.id);
    const [components, rules] = await Promise.all([
      prisma.salaryComponent.findMany({ where: { companyId: company!.id }, orderBy: { code: 'asc' } }),
      prisma.statutoryRuleVersion.findMany({ where: { companyId: company!.id }, orderBy: { effectiveFrom: 'desc' } }),
    ]);
    res.json({
      components: components.map((c) => ({ ...c, defaultAmount: dec(c.defaultAmount) })),
      rules,
    });
  }),
);

payrollRouter.post(
  '/rules/:id/approve',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.statutoryRuleVersion.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Statutory rule version');
    const rule = await prisma.statutoryRuleVersion.update({
      where: { id: existing.id },
      data: { professionallyApproved: true, approvedByName: req.user!.name, approvedAt: new Date() },
    });
    res.json({ rule });
  }),
);

// ───────────────────────── Payroll Runs, Approvals, Payments & Payslips ─────────────────────────

payrollRouter.get(
  '/runs',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await ensureWorkspacePayrollSetup(company!.id);
    const items = await prisma.payrollRun.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      include: {
        items: {
          include: {
            employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, fullNameKm: true, department: true, position: true, paymentMethod: true, bankName: true, bankAccountLast4: true } },
          },
        },
      },
    });
    const [adminApproverCount, memberCount] = await Promise.all([
      prisma.companyMember.count({ where: { companyId: company!.id, role: { in: ['OWNER', 'ADMIN'] } } }),
      prisma.companyMember.count({ where: { companyId: company!.id } }),
    ]);

    res.json({
      currentUserId: req.user!.id,
      isAdmin: company!.role === 'OWNER' || company!.role === 'ADMIN',
      enforceApprovalSod: adminApproverCount > 1,
      enforceReviewSod: memberCount > 1,
      items: items.map((r) => ({
        ...r,
        totalGrossUsd: dec(r.totalGrossUsd),
        totalTaxUsd: dec(r.totalTaxUsd),
        totalEmployeeNssfUsd: dec(r.totalEmployeeNssfUsd),
        totalEmployerNssfUsd: dec(r.totalEmployerNssfUsd),
        totalDeductionsUsd: dec(r.totalDeductionsUsd),
        totalNetUsd: dec(r.totalNetUsd),
        paidTotalUsd: dec(r.paidTotalUsd),
        items: r.items.map((it) => ({
          ...it,
          baseSalaryUsd: dec(it.baseSalaryUsd),
          proratedBaseUsd: dec(it.proratedBaseUsd),
          allowancesUsd: dec(it.allowancesUsd),
          overtimeUsd: dec(it.overtimeUsd),
          bonusUsd: dec(it.bonusUsd),
          commissionUsd: dec(it.commissionUsd),
          grossSalaryUsd: dec(it.grossSalaryUsd),
          unpaidLeaveDeductionUsd: dec(it.unpaidLeaveDeductionUsd),
          taxOnSalaryUsd: dec(it.taxOnSalaryUsd),
          taxOnSalaryKhr: dec(it.taxOnSalaryKhr),
          employeeNssfUsd: dec(it.employeeNssfUsd),
          employerNssfUsd: dec(it.employerNssfUsd),
          netSalaryUsd: dec(it.netSalaryUsd),
          paidAmountUsd: dec(it.paidAmountUsd),
        })),
      })),
    });
  }),
);

payrollRouter.post(
  '/runs',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        periodKey: z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM'),
        payDate: z.string().optional(),
        exchangeRateKhr: z.number().int().min(1000).max(10000).optional(),
        overrides: z
          .record(
            z.object({
              allowancesUsd: z.number().min(0).optional(),
              bonusUsd: z.number().min(0).optional(),
              commissionUsd: z.number().min(0).optional(),
              reimbursementsUsd: z.number().min(0).optional(),
              otherDeductionsUsd: z.number().min(0).optional(),
            }),
          )
          .optional(),
      }),
      req.body,
    );
    // A new run counts against the plan's monthly payroll-run limit (recalculating an existing run does not)
    const run = await withQuota(company!.id, 'payroll_runs', () =>
      generateDraftPayrollRun({
        companyId: company!.id,
        periodKey: body.periodKey,
        payDate: body.payDate ? new Date(body.payDate) : undefined,
        exchangeRateKhr: body.exchangeRateKhr,
        overrides: body.overrides,
        actorId: req.user!.id,
        actorName: req.user!.name,
      }),
    );
    res.status(201).json({ run });
  }),
);

payrollRouter.post(
  '/runs/:id/recalculate',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.payrollRun.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Payroll run');
    const run = await generateDraftPayrollRun({
      companyId: company!.id,
      periodKey: existing.periodKey,
      payDate: existing.payDate,
      exchangeRateKhr: existing.exchangeRateKhr,
      existingRunId: existing.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
    });
    res.json({ run });
  }),
);

/** Stage 1.5 Approval: HR Reviews Draft Payroll */
payrollRouter.post(
  '/runs/:id/hr-review',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.payrollRun.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Payroll run');
    if (existing.status !== 'DRAFT') throw new HttpError(409, `Run must be DRAFT for HR review (current: ${existing.status})`);

    const run = await prisma.payrollRun.update({
      where: { id: existing.id },
      data: { status: 'HR_REVIEWED' },
    });
    await prisma.payrollAuditEvent.create({
      data: { companyId: company!.id, action: 'PAYROLL_HR_REVIEWED', entityType: 'payroll_run', entityId: run.id, actorId: req.user!.id, actorName: req.user!.name },
    });
    res.json({ run });
  }),
);

/** Stage 2 Approval: Finance Reviews Payroll */
payrollRouter.post(
  '/runs/:id/review',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.payrollRun.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Payroll run');
    if (!['DRAFT', 'HR_REVIEWED'].includes(existing.status)) {
      throw new HttpError(409, `Run must be DRAFT or HR_REVIEWED to finance-review (current: ${existing.status})`);
    }

    // Segregation of Duties: when multiple team members exist, preparer cannot self-review
    const totalMembers = await prisma.companyMember.count({ where: { companyId: company!.id } });
    if (totalMembers > 1 && existing.preparedById && existing.preparedById === req.user!.id) {
      throw new HttpError(403, 'Segregation of duties: another team member must review the payroll run you prepared.');
    }

    const run = await prisma.payrollRun.update({
      where: { id: existing.id },
      data: { status: 'FINANCE_REVIEWED', reviewedById: req.user!.id, reviewedByName: req.user!.name, reviewedAt: new Date() },
    });
    await prisma.payrollAuditEvent.create({
      data: { companyId: company!.id, action: 'PAYROLL_REVIEWED', entityType: 'payroll_run', entityId: run.id, actorId: req.user!.id, actorName: req.user!.name },
    });
    res.json({ run });
  }),
);

/** Stage 3 Approval: Manager Approves & Locks Payroll -> Posts Balanced Accrual Journal to GL (with safe FAILED state & retry) */
payrollRouter.post(
  '/runs/:id/approve',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.payrollRun.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Payroll run');
    if (!['DRAFT', 'HR_REVIEWED', 'FINANCE_REVIEWED'].includes(existing.status)) {
      throw new HttpError(409, `Run cannot be approved in status "${existing.status}"`);
    }

    // Segregation of Duties: when multiple Admins/Owners exist, preparer cannot self-approve
    const adminApprovers = await prisma.companyMember.count({
      where: { companyId: company!.id, role: { in: ['OWNER', 'ADMIN'] } },
    });
    if (adminApprovers > 1 && existing.preparedById && existing.preparedById === req.user!.id) {
      throw new HttpError(403, 'Segregation of duties: you prepared this payroll run, so another Admin/Owner must approve and post it.');
    }

    const body = parse(
      z.object({ comment: z.string().trim().max(400).optional() }),
      req.body ?? {},
    );

    // 1. Lock and preserve the approved payroll snapshot first
    const approvedRun = await prisma.payrollRun.update({
      where: { id: existing.id },
      data: {
        status: 'APPROVED',
        approvedById: req.user!.id,
        approvedByName: req.user!.name,
        approvedAt: new Date(),
        lockedAt: new Date(),
        approvalComment: body.comment ?? null,
      },
    });

    // 2. Attempt balanced, idempotent GL accrual posting; if GL rejects (e.g. CLOSED period), preserve APPROVED payroll & mark postingStatus=FAILED for safe retry
    try {
      const je = await postPayrollAccrualToLedger(company!.id, existing.id, req.user!.id, req.user!.name);
      const postedRun = await prisma.payrollRun.update({
        where: { id: existing.id },
        data: {
          postingStatus: 'POSTED',
          postingError: null,
          accrualJournalEntryId: je?.id ?? null,
          accrualJournalNumber: je?.entryNumber ?? null,
        },
      });
      await prisma.payrollAuditEvent.create({
        data: {
          companyId: company!.id,
          action: 'PAYROLL_APPROVED',
          entityType: 'payroll_run',
          entityId: postedRun.id,
          actorId: req.user!.id,
          actorName: req.user!.name,
          details: { accrualJournalEntryId: je?.id ?? null, accrualJournalNumber: je?.entryNumber ?? null, comment: body.comment ?? null } as P.InputJsonValue,
        },
      });
      await emitIntegrationEvent({
        companyId: company!.id,
        eventType: 'PAYROLL_POSTED',
        idempotencyKey: `evt:payroll-posted:${postedRun.id}`,
        sourceModule: 'PAYROLL',
        sourceEntityType: 'payroll_run',
        sourceEntityId: postedRun.id,
        targetModule: 'ANALYTICS',
        payload: { runNumber: postedRun.runNumber, periodKey: postedRun.periodKey, accrualJournalEntryId: je?.id ?? null, accrualJournalNumber: je?.entryNumber ?? null },
      });
      res.json({ run: postedRun, accrualJournalEntryId: je?.id ?? null, accrualJournalNumber: je?.entryNumber ?? null, postingStatus: 'POSTED' });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const failedRun = await prisma.payrollRun.update({
        where: { id: existing.id },
        data: { postingStatus: 'FAILED', postingError: errMsg },
      });
      await prisma.payrollAuditEvent.create({
        data: {
          companyId: company!.id,
          action: 'PAYROLL_GL_POST_FAILED',
          entityType: 'payroll_run',
          entityId: approvedRun.id,
          actorId: req.user!.id,
          actorName: req.user!.name,
          details: { error: errMsg } as P.InputJsonValue,
        },
      });
      res.status(200).json({ run: failedRun, accrualJournalEntryId: null, postingStatus: 'FAILED', postingError: errMsg });
    }
  }),
);

/** Safe Idempotent Retry for Failed GL Accrual Posting on an Already-Approved Payroll Run */
payrollRouter.post(
  '/runs/:id/retry-post',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.payrollRun.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Payroll run');
    if (!['APPROVED', 'PAID'].includes(existing.status)) {
      throw new HttpError(409, `Run must be APPROVED before retrying GL posting (current: ${existing.status})`);
    }
    if (existing.postingStatus === 'POSTED' && existing.accrualJournalEntryId) {
      return res.json({ run: existing, accrualJournalEntryId: existing.accrualJournalEntryId, accrualJournalNumber: existing.accrualJournalNumber, postingStatus: 'POSTED', deduplicated: true });
    }

    const je = await postPayrollAccrualToLedger(company!.id, existing.id, req.user!.id, req.user!.name);
    const updated = await prisma.payrollRun.update({
      where: { id: existing.id },
      data: {
        postingStatus: 'POSTED',
        postingError: null,
        accrualJournalEntryId: je?.id ?? null,
        accrualJournalNumber: je?.entryNumber ?? null,
      },
    });
    await emitIntegrationEvent({
      companyId: company!.id,
      eventType: 'PAYROLL_POSTED',
      idempotencyKey: `evt:payroll-posted:${updated.id}`,
      sourceModule: 'PAYROLL',
      sourceEntityType: 'payroll_run',
      sourceEntityId: updated.id,
      targetModule: 'ANALYTICS',
      payload: { runNumber: updated.runNumber, periodKey: updated.periodKey, accrualJournalEntryId: je?.id ?? null, accrualJournalNumber: je?.entryNumber ?? null },
    });
    res.json({ run: updated, accrualJournalEntryId: je?.id ?? null, accrualJournalNumber: je?.entryNumber ?? null, postingStatus: 'POSTED' });
  }),
);

/** Reverse an APPROVED (unpaid) payroll run and its GL accrual journal for controlled corrections. */
payrollRouter.post(
  '/runs/:id/reverse',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(z.object({ reason: z.string().trim().min(2).max(300).default('Payroll correction') }), req.body ?? {});
    const result = await reversePayrollRun(company!.id, req.params.id, body.reason, req.user!.id, req.user!.name);
    res.json(result);
  }),
);

/** Stage 4 Payment Confirmation: Supports full or partial verified salary payment & posts GL settlement (prevents duplicate/overpayment) */
payrollRouter.post(
  '/runs/:id/pay',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.payrollRun.findFirst({ where: { id: req.params.id, companyId: company!.id }, include: { items: true } });
    if (!existing) throw notFound('Payroll run');
    if (existing.status === 'PAID' || existing.paymentStatus === 'PAID') {
      throw new HttpError(409, 'Payroll run has already been paid (duplicate payment prevented).');
    }
    if (existing.status !== 'APPROVED') {
      throw new HttpError(409, `Payroll run must be APPROVED before payment confirmation (current: ${existing.status}).`);
    }
    if (existing.postingStatus !== 'POSTED') {
      throw new HttpError(409, 'Payroll accrual must be POSTED to General Ledger before releasing salary payment. Retry GL posting first.');
    }

    const body = parse(
      z.object({
        method: z.enum(['BANK_TRANSFER', 'CASH', 'KHQR']).default('BANK_TRANSFER'),
        paymentRef: z.string().trim().min(2).max(120),
        amountUsd: z.number().positive().optional(),
      }),
      req.body,
    );

    const totalNet = dec(existing.totalNetUsd);
    const alreadyPaid = dec(existing.paidTotalUsd);
    const remaining = r2(Math.max(0, totalNet - alreadyPaid));
    const payAmt = body.amountUsd !== undefined ? r2(body.amountUsd) : remaining;
    if (payAmt > remaining + 0.01) {
      throw new HttpError(409, `Payment amount ($${payAmt}) exceeds remaining unpaid salary payable ($${remaining}).`);
    }

    const isFull = r2(alreadyPaid + payAmt) >= r2(totalNet - 0.01);
    const newPaidTotal = r2(alreadyPaid + payAmt);

    const je = await postPayrollPaymentToLedger(company!.id, existing.id, body.method, body.paymentRef, req.user!.id, req.user!.name, body.amountUsd !== undefined ? payAmt : undefined);
    const now = new Date();

    await prisma.$transaction([
      ...(isFull
        ? existing.items.map((it) =>
            prisma.payrollRunItem.update({
              where: { id: it.id },
              data: { paymentStatus: 'PAID', paidAmountUsd: it.netSalaryUsd, paidAt: now, paymentRef: body.paymentRef },
            }),
          )
        : []),
      prisma.payrollRun.update({
        where: { id: existing.id },
        data: {
          status: isFull ? 'PAID' : 'APPROVED',
          paymentStatus: isFull ? 'PAID' : 'PARTIAL',
          paidTotalUsd: newPaidTotal,
          paymentJournalEntryId: je?.id ?? existing.paymentJournalEntryId,
          paymentJournalNumber: je?.entryNumber ?? existing.paymentJournalNumber,
        },
      }),
      prisma.payrollAuditEvent.create({
        data: {
          companyId: company!.id,
          action: isFull ? 'PAYROLL_PAID' : 'PAYROLL_PARTIAL_PAID',
          entityType: 'payroll_run',
          entityId: existing.id,
          actorId: req.user!.id,
          actorName: req.user!.name,
          details: { method: body.method, paymentRef: body.paymentRef, amountUsd: payAmt, paymentJournalEntryId: je?.id ?? null, paymentJournalNumber: je?.entryNumber ?? null } as P.InputJsonValue,
        },
      }),
    ]);

    await emitIntegrationEvent({
      companyId: company!.id,
      eventType: 'PAYROLL_PAYMENT_VERIFIED',
      idempotencyKey: `evt:payroll-paid:${existing.id}:${body.paymentRef}`,
      sourceModule: 'PAYROLL',
      sourceEntityType: 'payroll_run',
      sourceEntityId: existing.id,
      targetModule: 'ANALYTICS',
      payload: { runNumber: existing.runNumber, periodKey: existing.periodKey, method: body.method, paymentRef: body.paymentRef, amountUsd: payAmt, paymentStatus: isFull ? 'PAID' : 'PARTIAL' },
    });

    res.json({
      status: isFull ? 'PAID' : 'APPROVED',
      paymentStatus: isFull ? 'PAID' : 'PARTIAL',
      paidTotalUsd: newPaidTotal,
      remainingUsd: r2(Math.max(0, totalNet - newPaidTotal)),
      paymentJournalEntryId: je?.id ?? null,
      paymentJournalNumber: je?.entryNumber ?? null,
    });
  }),
);

payrollRouter.get(
  '/runs/:id/payslip/:itemId/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const rawStyle = typeof req.query.style === 'string' ? req.query.style : 'modern';
    const style = (['modern', 'classic', 'corporate', 'minimal'].includes(rawStyle) ? rawStyle : 'modern') as DocumentReportStyle;
    const pdfBuf = await renderPayslipPdf(company!.id, req.params.id, req.params.itemId, style);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Payslip-${req.params.itemId.slice(0, 8)}.pdf"`);
    res.send(pdfBuf);
  }),
);
