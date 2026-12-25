import { Router } from 'express';
import { z } from 'zod';
import type { Prisma as P } from '@dataflow/database';
import { prisma, ah, parse, HttpError, notFound } from '../lib/core';
import { requireAuth } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';

export const hrOrgRouter = Router();
hrOrgRouter.use(requireAuth);

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const dec = (v: unknown) => r2(Number(v ?? 0));

/** Idempotently seeds starter HR Master Data (Work Schedule, Leave Policies, Cost Center, Departments, Positions). */
export async function ensureWorkspaceHrOrgSetup(companyId: string) {
  const [schedCount, leaveCount, ccCount] = await Promise.all([
    prisma.hrWorkSchedule.count({ where: { companyId } }),
    prisma.hrLeavePolicy.count({ where: { companyId } }),
    prisma.hrCostCenter.count({ where: { companyId } }),
  ]);

  if (schedCount === 0) {
    await prisma.hrWorkSchedule.create({
      data: {
        companyId,
        code: 'STD-26D',
        name: 'Cambodia Standard (Mon–Sat, 26 days/mo, 8h/day)',
        workingDaysPerMonth: 26,
        workingHoursPerDay: 8,
        overtimeNormalRate: 1.5,
        overtimeHolidayRate: 2.0,
      },
    }).catch(() => {});
  }

  if (leaveCount === 0) {
    await prisma.hrLeavePolicy.createMany({
      data: [
        { companyId, code: 'AL-18', name: 'Annual Leave (18 Days — Cambodia Labour Law)', leaveType: 'ANNUAL', annualEntitlementDays: 18, carryOverMaxDays: 5, isPaid: true, requiresApproval: true },
        { companyId, code: 'SL-07', name: 'Paid Sick Leave (7 Days)', leaveType: 'SICK', annualEntitlementDays: 7, carryOverMaxDays: 0, isPaid: true, requiresApproval: true },
        { companyId, code: 'UL-00', name: 'Unpaid Leave (Deducted if Approved)', leaveType: 'UNPAID', annualEntitlementDays: 30, carryOverMaxDays: 0, isPaid: false, requiresApproval: true },
      ],
      skipDuplicates: true,
    });
  }

  if (ccCount === 0) {
    await prisma.hrCostCenter.createMany({
      data: [
        { companyId, code: 'CC-OPS', name: 'Operations Cost Center', nameKm: 'មជ្ឈមណ្ឌលចំណាយប្រតិបត្តិការ', glAccountCode: '6100' },
        { companyId, code: 'CC-SAL', name: 'Sales & Commercial', nameKm: 'ផ្នែកលក់ និងពាណិជ្ជកម្ម', glAccountCode: '6100' },
        { companyId, code: 'CC-ADM', name: 'Finance & Administration', nameKm: 'ហិរញ្ញវត្ថុ និងរដ្ឋបាល', glAccountCode: '6100' },
      ],
      skipDuplicates: true,
    });
  }

  const deptCount = await prisma.hrDepartment.count({ where: { companyId } });
  if (deptCount === 0) {
    await prisma.hrDepartment.createMany({
      data: [
        { companyId, code: 'OPS', name: 'Operations', nameKm: 'ប្រតិបត្តិការ' },
        { companyId, code: 'SAL', name: 'Sales & Commerce', nameKm: 'ផ្នែកលក់' },
        { companyId, code: 'FIN', name: 'Finance & Accounting', nameKm: 'គណនេយ្យ និងហិរញ្ញវត្ថុ' },
        { companyId, code: 'HR', name: 'Human Resources', nameKm: 'ធនធានមនុស្ស' },
      ],
      skipDuplicates: true,
    });
  }

  const posCount = await prisma.hrPosition.count({ where: { companyId } });
  if (posCount === 0) {
    await prisma.hrPosition.createMany({
      data: [
        { companyId, code: 'STAFF', title: 'Staff', titleKm: 'បុគ្គលិក' },
        { companyId, code: 'SALES_EXEC', title: 'Sales Executive', titleKm: 'មន្ត្រីផ្នែកលក់' },
        { companyId, code: 'ACCT', title: 'Accountant', titleKm: 'គណនេយ្យករ' },
        { companyId, code: 'MGR', title: 'Department Manager', titleKm: 'ប្រធានផ្នែក' },
      ],
      skipDuplicates: true,
    });
  }
}

/** Centralized HR Organization Overview, Master Data, Org Chart & Reports */
hrOrgRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await ensureWorkspaceHrOrgSetup(company!.id);

    const [departments, positions, salaryGrades, workSchedules, leavePolicies, costCenters, branches, employees, recentAssignments, factRows] = await Promise.all([
      prisma.hrDepartment.findMany({
        where: { companyId: company!.id },
        orderBy: [{ isActive: 'desc' }, { code: 'asc' }],
        include: { costCenter: { select: { id: true, code: true, name: true } }, _count: { select: { employees: true } } },
      }),
      prisma.hrPosition.findMany({
        where: { companyId: company!.id },
        orderBy: [{ isActive: 'desc' }, { code: 'asc' }],
        include: { salaryGrade: { select: { id: true, code: true, name: true, minSalaryUsd: true, maxSalaryUsd: true } }, _count: { select: { employees: true } } },
      }),
      prisma.hrSalaryGrade.findMany({ where: { companyId: company!.id }, orderBy: [{ isActive: 'desc' }, { minSalaryUsd: 'asc' }] }),
      prisma.hrWorkSchedule.findMany({ where: { companyId: company!.id }, orderBy: { code: 'asc' } }),
      prisma.hrLeavePolicy.findMany({ where: { companyId: company!.id }, orderBy: { code: 'asc' } }),
      prisma.hrCostCenter.findMany({ where: { companyId: company!.id }, orderBy: { code: 'asc' } }),
      prisma.companyBranch.findMany({ where: { companyId: company!.id, isActive: true }, orderBy: [{ isHeadOffice: 'desc' }, { code: 'asc' }] }),
      prisma.employee.findMany({
        where: { companyId: company!.id, status: { in: ['ACTIVE', 'ON_LEAVE'] } },
        select: {
          id: true,
          employeeCode: true,
          firstName: true,
          lastName: true,
          department: true,
          position: true,
          departmentId: true,
          positionId: true,
          branchId: true,
          managerId: true,
          salaryGradeId: true,
          costCenterId: true,
          employmentType: true,
          payBasis: true,
          hireDate: true,
          baseSalary: true,
        },
        orderBy: { employeeCode: 'asc' },
      }),
      prisma.hrEmployeeAssignment.findMany({
        where: { companyId: company!.id },
        orderBy: { effectiveDate: 'desc' },
        take: 30,
        include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true } } },
      }),
      prisma.analyticsFactPayroll.findMany({
        where: { companyId: company!.id, runStatus: { not: 'REVERSED' } },
      }),
    ]);

    const empById = new Map(employees.map((e) => [e.id, e]));
    const deptById = new Map(departments.map((d) => [d.id, d]));
    const posById = new Map(positions.map((p) => [p.id, p]));
    const branchById = new Map(branches.map((b) => [b.id, b]));
    const gradeById = new Map(salaryGrades.map((g) => [g.id, g]));

    // Rollup reports
    const byDepartment = new Map<string, { department: string; headcount: number; monthlyBaseUsd: number; historicalPayrollUsd: number }>();
    for (const e of employees) {
      const cur = byDepartment.get(e.department) ?? { department: e.department, headcount: 0, monthlyBaseUsd: 0, historicalPayrollUsd: 0 };
      cur.headcount += 1;
      cur.monthlyBaseUsd = r2(cur.monthlyBaseUsd + dec(e.baseSalary));
      byDepartment.set(e.department, cur);
    }
    for (const f of factRows) {
      const cur = byDepartment.get(f.department) ?? { department: f.department, headcount: 0, monthlyBaseUsd: 0, historicalPayrollUsd: 0 };
      cur.historicalPayrollUsd = r2(cur.historicalPayrollUsd + dec(f.totalEmployerCostUsd));
      byDepartment.set(f.department, cur);
    }

    const byPosition = new Map<string, { position: string; headcount: number; monthlyBaseUsd: number }>();
    const byBranch = new Map<string, { branch: string; headcount: number; monthlyBaseUsd: number }>();
    const bySalaryGrade = new Map<string, { code: string; name: string; minSalaryUsd: number; maxSalaryUsd: number; headcount: number; totalSalaryUsd: number }>();
    const hiresByMonth = new Map<string, number>();

    for (const e of employees) {
      const pCur = byPosition.get(e.position) ?? { position: e.position, headcount: 0, monthlyBaseUsd: 0 };
      pCur.headcount += 1;
      pCur.monthlyBaseUsd = r2(pCur.monthlyBaseUsd + dec(e.baseSalary));
      byPosition.set(e.position, pCur);

      const bName = e.branchId ? (branchById.get(e.branchId)?.name ?? 'Head Office') : 'Head Office';
      const bCur = byBranch.get(bName) ?? { branch: bName, headcount: 0, monthlyBaseUsd: 0 };
      bCur.headcount += 1;
      bCur.monthlyBaseUsd = r2(bCur.monthlyBaseUsd + dec(e.baseSalary));
      byBranch.set(bName, bCur);

      const g = e.salaryGradeId ? gradeById.get(e.salaryGradeId) : null;
      const gKey = g ? g.code : 'UNASSIGNED';
      const gCur = bySalaryGrade.get(gKey) ?? {
        code: g ? g.code : 'UNASSIGNED',
        name: g ? g.name : 'Unassigned Band',
        minSalaryUsd: g ? dec(g.minSalaryUsd) : 0,
        maxSalaryUsd: g ? dec(g.maxSalaryUsd) : 0,
        headcount: 0,
        totalSalaryUsd: 0,
      };
      gCur.headcount += 1;
      gCur.totalSalaryUsd = r2(gCur.totalSalaryUsd + dec(e.baseSalary));
      bySalaryGrade.set(gKey, gCur);

      const ym = new Date(e.hireDate).toISOString().slice(0, 7);
      hiresByMonth.set(ym, (hiresByMonth.get(ym) ?? 0) + 1);
    }

    let runningHeadcount = 0;
    const headcountTrends = [...hiresByMonth.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, newHires]) => {
        runningHeadcount += newHires;
        return { month, newHires, cumulativeHeadcount: runningHeadcount };
      });

    const employmentCategories = (['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN'] as const).map((code) => {
      const matched = employees.filter((e) => e.employmentType === code);
      const labels: Record<string, { name: string; nameKm: string; nssfEligible: boolean; tosEligible: boolean }> = {
        FULL_TIME: { name: 'Full-Time Permanent', nameKm: 'បុគ្គលិកពេញម៉ោង', nssfEligible: true, tosEligible: true },
        PART_TIME: { name: 'Part-Time Staff', nameKm: 'បុគ្គលិកក្រៅម៉ោង', nssfEligible: true, tosEligible: true },
        CONTRACT: { name: 'Fixed-Term Contract', nameKm: 'បុគ្គលិកកិច្ចសន្យា', nssfEligible: true, tosEligible: true },
        INTERN: { name: 'Intern / Trainee', nameKm: 'និស្សិតហាត់ការ', nssfEligible: false, tosEligible: false },
      };
      return {
        code,
        ...labels[code],
        activeCount: matched.length,
        monthlyPayrollUsd: r2(matched.reduce((s, e) => s + dec(e.baseSalary), 0)),
      };
    });

    const reportingLines = employees
      .filter((e) => e.managerId && empById.has(e.managerId))
      .map((e) => {
        const mgr = empById.get(e.managerId!)!;
        return {
          employeeId: e.id,
          employeeCode: e.employeeCode,
          employeeName: `${e.firstName} ${e.lastName}`,
          department: e.department,
          position: e.position,
          managerId: mgr.id,
          managerCode: mgr.employeeCode,
          managerName: `${mgr.firstName} ${mgr.lastName}`,
          managerPosition: mgr.position,
        };
      });

    res.json({
      canManage: company!.role === 'OWNER' || company!.role === 'ADMIN',
      departments: departments.map((d) => {
        const mgr = d.managerEmployeeId ? empById.get(d.managerEmployeeId) : null;
        const parent = d.parentDepartmentId ? deptById.get(d.parentDepartmentId) : null;
        return {
          ...d,
          activeEmployeeCount: d._count.employees,
          parentDepartmentName: parent ? `${parent.code} — ${parent.name}` : null,
          managerName: mgr ? `${mgr.employeeCode} — ${mgr.firstName} ${mgr.lastName}` : null,
        };
      }),
      positions: positions.map((p) => {
        const rep = p.reportsToPositionId ? posById.get(p.reportsToPositionId) : null;
        return {
          ...p,
          activeEmployeeCount: p._count.employees,
          allowedDepartmentIds: Array.isArray(p.allowedDepartmentIds) ? (p.allowedDepartmentIds as string[]) : [],
          reportsToPositionTitle: rep ? `${rep.code} — ${rep.title}` : null,
          salaryGrade: p.salaryGrade ? { ...p.salaryGrade, minSalaryUsd: dec(p.salaryGrade.minSalaryUsd), maxSalaryUsd: dec(p.salaryGrade.maxSalaryUsd) } : null,
        };
      }),
      salaryGrades: salaryGrades.map((g) => ({
        ...g,
        minSalaryUsd: dec(g.minSalaryUsd),
        midSalaryUsd: dec(g.midSalaryUsd),
        maxSalaryUsd: dec(g.maxSalaryUsd),
      })),
      workSchedules,
      leavePolicies,
      costCenters,
      branches,
      employmentCategories,
      reportingLines,
      managers: employees.map((e) => ({ id: e.id, employeeCode: e.employeeCode, name: `${e.firstName} ${e.lastName}`, department: e.department, position: e.position })),
      recentAssignments: recentAssignments.map((a) => ({ ...a, baseSalaryUsd: dec(a.baseSalaryUsd) })),
      reports: {
        byDepartment: [...byDepartment.values()].sort((a, b) => b.headcount - a.headcount),
        byPosition: [...byPosition.values()].sort((a, b) => b.headcount - a.headcount),
        byBranch: [...byBranch.values()].sort((a, b) => b.headcount - a.headcount),
        bySalaryGrade: [...bySalaryGrade.values()].map((g) => ({
          ...g,
          avgSalaryUsd: g.headcount > 0 ? r2(g.totalSalaryUsd / g.headcount) : 0,
        })),
        headcountTrends,
        totalTransfersAndPromotions: recentAssignments.filter((a) => a.changeType === 'TRANSFER' || a.changeType === 'PROMOTION').length,
      },
    });
  }),
);

// ───────────────────────── Departments CRUD ─────────────────────────

const deptSchema = z.object({
  code: z.string().trim().min(1).max(24).transform((v) => v.toUpperCase()),
  name: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().max(160).optional().nullable(),
  description: z.string().trim().max(400).optional().nullable(),
  parentDepartmentId: z.string().uuid().optional().nullable(),
  managerEmployeeId: z.string().uuid().optional().nullable(),
  costCenterId: z.string().uuid().optional().nullable(),
  isActive: z.boolean().default(true),
});

hrOrgRouter.post(
  '/departments',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(deptSchema, req.body);

    const dup = await prisma.hrDepartment.findUnique({ where: { companyId_code: { companyId: company!.id, code: body.code } } });
    if (dup) throw new HttpError(409, `Department code "${body.code}" already exists in this company`);

    const department = await prisma.hrDepartment.create({
      data: { companyId: company!.id, ...body, parentDepartmentId: body.parentDepartmentId ?? null, managerEmployeeId: body.managerEmployeeId ?? null, costCenterId: body.costCenterId ?? null },
    });
    res.status(201).json({ department });
  }),
);

hrOrgRouter.patch(
  '/departments/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.hrDepartment.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Department');
    const body = parse(deptSchema.partial(), req.body);

    if (body.code && body.code !== existing.code) {
      const dup = await prisma.hrDepartment.findUnique({ where: { companyId_code: { companyId: company!.id, code: body.code } } });
      if (dup) throw new HttpError(409, `Department code "${body.code}" already exists`);
    }

    const department = await prisma.hrDepartment.update({ where: { id: existing.id }, data: body });
    res.json({ department });
  }),
);

hrOrgRouter.delete(
  '/departments/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.hrDepartment.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Department');

    const activeEmps = await prisma.employee.count({
      where: { companyId: company!.id, departmentId: existing.id, status: { in: ['ACTIVE', 'ON_LEAVE'] } },
    });
    if (activeEmps > 0) {
      throw new HttpError(409, `Cannot delete department "${existing.name}" because ${activeEmps} active employee(s) are assigned to it. Reassign employees or archive it instead.`);
    }

    const archived = await prisma.hrDepartment.update({ where: { id: existing.id }, data: { isActive: false } });
    res.json({ department: archived, archived: true });
  }),
);

/** Safely reassign all active employees from a department to a target department, then archive the source department. */
hrOrgRouter.post(
  '/departments/:id/reassign-and-archive',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const source = await prisma.hrDepartment.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!source) throw notFound('Department');
    const body = parse(z.object({ targetDepartmentId: z.string().uuid(), notes: z.string().trim().max(300).optional() }), req.body);
    if (body.targetDepartmentId === source.id) throw new HttpError(400, 'Target department must be different from the archived department');
    const target = await prisma.hrDepartment.findFirst({ where: { id: body.targetDepartmentId, companyId: company!.id, isActive: true } });
    if (!target) throw notFound('Active target department');

    const affected = await prisma.employee.findMany({
      where: { companyId: company!.id, departmentId: source.id, status: { in: ['ACTIVE', 'ON_LEAVE'] } },
    });
    const now = new Date();

    await prisma.$transaction(async (tx) => {
      for (const emp of affected) {
        await tx.hrEmployeeAssignment.updateMany({
          where: { companyId: company!.id, employeeId: emp.id, endDate: null },
          data: { endDate: now },
        });
        await tx.hrEmployeeAssignment.create({
          data: {
            companyId: company!.id,
            employeeId: emp.id,
            changeType: 'REORG',
            departmentId: target.id,
            departmentName: target.name,
            positionId: emp.positionId,
            positionTitle: emp.position,
            branchId: emp.branchId,
            managerId: emp.managerId,
            salaryGradeId: emp.salaryGradeId,
            costCenterId: target.costCenterId ?? emp.costCenterId,
            baseSalaryUsd: emp.baseSalary,
            effectiveDate: now,
            notes: body.notes ?? `Reassigned from archived department ${source.code} to ${target.code}`,
            createdByName: req.user!.name,
          },
        });
        await tx.employee.update({
          where: { id: emp.id },
          data: { departmentId: target.id, department: target.name, costCenterId: target.costCenterId ?? emp.costCenterId },
        });
      }
      await tx.hrDepartment.update({ where: { id: source.id }, data: { isActive: false } });
    });

    res.json({ archivedDepartmentId: source.id, targetDepartmentId: target.id, reassignedCount: affected.length });
  }),
);

// ───────────────────────── Positions CRUD ─────────────────────────

const positionSchema = z.object({
  code: z.string().trim().min(1).max(24).transform((v) => v.toUpperCase()),
  title: z.string().trim().min(1).max(120),
  titleKm: z.string().trim().max(160).optional().nullable(),
  description: z.string().trim().max(400).optional().nullable(),
  salaryGradeId: z.string().uuid().optional().nullable(),
  allowedDepartmentIds: z.array(z.string().uuid()).default([]),
  reportsToPositionId: z.string().uuid().optional().nullable(),
  isActive: z.boolean().default(true),
});

hrOrgRouter.post(
  '/positions',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(positionSchema, req.body);

    const dup = await prisma.hrPosition.findUnique({ where: { companyId_code: { companyId: company!.id, code: body.code } } });
    if (dup) throw new HttpError(409, `Position code "${body.code}" already exists in this company`);

    const position = await prisma.hrPosition.create({
      data: {
        companyId: company!.id,
        code: body.code,
        title: body.title,
        titleKm: body.titleKm ?? null,
        description: body.description ?? null,
        salaryGradeId: body.salaryGradeId ?? null,
        allowedDepartmentIds: body.allowedDepartmentIds as unknown as P.InputJsonValue,
        reportsToPositionId: body.reportsToPositionId ?? null,
        isActive: body.isActive,
      },
    });
    res.status(201).json({ position });
  }),
);

hrOrgRouter.patch(
  '/positions/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.hrPosition.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Position');
    const body = parse(positionSchema.partial(), req.body);

    const position = await prisma.hrPosition.update({
      where: { id: existing.id },
      data: {
        ...body,
        ...(body.allowedDepartmentIds ? { allowedDepartmentIds: body.allowedDepartmentIds as unknown as P.InputJsonValue } : {}),
      },
    });
    res.json({ position });
  }),
);

// ───────────────────────── Salary Grades, Work Schedules, Leave Policies, Cost Centers ─────────────────────────

hrOrgRouter.post(
  '/salary-grades',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        code: z.string().trim().min(1).max(24).transform((v) => v.toUpperCase()),
        name: z.string().trim().min(1).max(120),
        minSalaryUsd: z.number().min(0),
        midSalaryUsd: z.number().min(0).optional(),
        maxSalaryUsd: z.number().min(0),
        effectiveFrom: z.string().optional(),
      }),
      req.body,
    );
    const dup = await prisma.hrSalaryGrade.findUnique({ where: { companyId_code: { companyId: company!.id, code: body.code } } });
    if (dup) throw new HttpError(409, `Salary grade code "${body.code}" already exists`);

    const grade = await prisma.hrSalaryGrade.create({
      data: {
        companyId: company!.id,
        code: body.code,
        name: body.name,
        minSalaryUsd: body.minSalaryUsd,
        midSalaryUsd: body.midSalaryUsd ?? r2((body.minSalaryUsd + body.maxSalaryUsd) / 2),
        maxSalaryUsd: body.maxSalaryUsd,
        effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : new Date(),
      },
    });
    res.status(201).json({
      salaryGrade: { ...grade, minSalaryUsd: dec(grade.minSalaryUsd), midSalaryUsd: dec(grade.midSalaryUsd), maxSalaryUsd: dec(grade.maxSalaryUsd) },
    });
  }),
);

hrOrgRouter.post(
  '/work-schedules',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        code: z.string().trim().min(1).max(24).transform((v) => v.toUpperCase()),
        name: z.string().trim().min(1).max(120),
        workingDaysPerMonth: z.number().int().min(1).max(31).default(26),
        workingHoursPerDay: z.number().min(1).max(16).default(8),
        overtimeNormalRate: z.number().min(1).max(3).default(1.5),
        overtimeHolidayRate: z.number().min(1).max(4).default(2.0),
      }),
      req.body,
    );
    const schedule = await prisma.hrWorkSchedule.create({ data: { companyId: company!.id, ...body } });
    res.status(201).json({ workSchedule: schedule });
  }),
);

hrOrgRouter.post(
  '/leave-policies',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        code: z.string().trim().min(1).max(24).transform((v) => v.toUpperCase()),
        name: z.string().trim().min(1).max(120),
        leaveType: z.enum(['ANNUAL', 'SICK', 'SPECIAL', 'MATERNITY', 'UNPAID']).default('ANNUAL'),
        annualEntitlementDays: z.number().min(0).max(180).default(18),
        carryOverMaxDays: z.number().min(0).max(60).default(5),
        isPaid: z.boolean().default(true),
      }),
      req.body,
    );
    const policy = await prisma.hrLeavePolicy.create({ data: { companyId: company!.id, ...body } });
    res.status(201).json({ leavePolicy: policy });
  }),
);

hrOrgRouter.post(
  '/cost-centers',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        code: z.string().trim().min(1).max(24).transform((v) => v.toUpperCase()),
        name: z.string().trim().min(1).max(120),
        nameKm: z.string().trim().max(160).optional().nullable(),
        glAccountCode: z.string().trim().max(20).default('6100'),
      }),
      req.body,
    );
    const costCenter = await prisma.hrCostCenter.create({ data: { companyId: company!.id, ...body, nameKm: body.nameKm ?? null } });
    res.status(201).json({ costCenter });
  }),
);

// ───────────────────────── Employee Transfer / Promotion / Assignment (Preserves History) ─────────────────────────

hrOrgRouter.post(
  '/employees/:employeeId/assign',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');

    const emp = await prisma.employee.findFirst({ where: { id: req.params.employeeId, companyId: company!.id } });
    if (!emp) throw notFound('Employee');

    const body = parse(
      z.object({
        changeType: z.enum(['TRANSFER', 'PROMOTION', 'SALARY_CHANGE', 'REORG']).default('TRANSFER'),
        departmentId: z.string().uuid().optional().nullable(),
        positionId: z.string().uuid().optional().nullable(),
        branchId: z.string().uuid().optional().nullable(),
        managerId: z.string().uuid().optional().nullable(),
        salaryGradeId: z.string().uuid().optional().nullable(),
        costCenterId: z.string().uuid().optional().nullable(),
        baseSalaryUsd: z.number().min(0).optional(),
        effectiveDate: z.string().optional(),
        notes: z.string().trim().max(400).optional().nullable(),
      }),
      req.body,
    );

    const dept = body.departmentId
      ? await prisma.hrDepartment.findFirst({ where: { id: body.departmentId, companyId: company!.id, isActive: true } })
      : null;
    if (body.departmentId && !dept) throw notFound('Active department');

    const pos = body.positionId
      ? await prisma.hrPosition.findFirst({ where: { id: body.positionId, companyId: company!.id, isActive: true } })
      : null;
    if (body.positionId && !pos) throw notFound('Active position');

    // Enforce allowedDepartmentIds if position restricts departments
    if (pos && Array.isArray(pos.allowedDepartmentIds) && (pos.allowedDepartmentIds as string[]).length > 0) {
      const targetDeptId = dept?.id ?? emp.departmentId;
      if (!targetDeptId || !(pos.allowedDepartmentIds as string[]).includes(targetDeptId)) {
        throw new HttpError(422, `Position "${pos.title}" is not allowed in the selected department`);
      }
    }

    const branch = body.branchId
      ? await prisma.companyBranch.findFirst({ where: { id: body.branchId, companyId: company!.id } })
      : null;
    if (body.branchId && !branch) throw notFound('Branch');

    const effDate = body.effectiveDate ? new Date(body.effectiveDate) : new Date();
    const nextDeptName = dept?.name ?? emp.department;
    const nextPosTitle = pos?.title ?? emp.position;
    const nextBase = body.baseSalaryUsd !== undefined ? body.baseSalaryUsd : dec(emp.baseSalary);

    const result = await prisma.$transaction(async (tx) => {
      // Close previous open assignment record without deleting history
      await tx.hrEmployeeAssignment.updateMany({
        where: { companyId: company!.id, employeeId: emp.id, endDate: null },
        data: { endDate: effDate },
      });

      const assignment = await tx.hrEmployeeAssignment.create({
        data: {
          companyId: company!.id,
          employeeId: emp.id,
          changeType: body.changeType,
          departmentId: dept?.id ?? emp.departmentId,
          departmentName: nextDeptName,
          positionId: pos?.id ?? emp.positionId,
          positionTitle: nextPosTitle,
          branchId: branch?.id ?? emp.branchId,
          branchName: branch?.name ?? null,
          managerId: body.managerId !== undefined ? body.managerId : emp.managerId,
          salaryGradeId: body.salaryGradeId !== undefined ? body.salaryGradeId : emp.salaryGradeId,
          costCenterId: body.costCenterId !== undefined ? body.costCenterId : (dept?.costCenterId ?? emp.costCenterId),
          baseSalaryUsd: nextBase,
          effectiveDate: effDate,
          notes: body.notes ?? null,
          createdByName: req.user!.name,
        },
      });

      const updatedEmp = await tx.employee.update({
        where: { id: emp.id },
        data: {
          department: nextDeptName,
          position: nextPosTitle,
          departmentId: dept?.id ?? emp.departmentId,
          positionId: pos?.id ?? emp.positionId,
          branchId: branch?.id ?? emp.branchId,
          managerId: body.managerId !== undefined ? body.managerId : emp.managerId,
          salaryGradeId: body.salaryGradeId !== undefined ? body.salaryGradeId : emp.salaryGradeId,
          costCenterId: body.costCenterId !== undefined ? body.costCenterId : (dept?.costCenterId ?? emp.costCenterId),
          baseSalary: nextBase,
        },
      });

      await tx.payrollAuditEvent.create({
        data: {
          companyId: company!.id,
          action: `EMPLOYEE_${body.changeType}`,
          entityType: 'employee',
          entityId: emp.id,
          actorId: req.user!.id,
          actorName: req.user!.name,
          details: { fromDept: emp.department, toDept: nextDeptName, fromPos: emp.position, toPos: nextPosTitle, baseSalaryUsd: nextBase } as P.InputJsonValue,
        },
      });

      return { assignment, employee: updatedEmp };
    });

    res.status(201).json({
      assignment: { ...result.assignment, baseSalaryUsd: dec(result.assignment.baseSalaryUsd) },
      employee: { id: result.employee.id, department: result.employee.department, position: result.employee.position, baseSalary: dec(result.employee.baseSalary) },
    });
  }),
);

/** Full effective-dated assignment history for an employee */
hrOrgRouter.get(
  '/employees/:employeeId/assignments',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const emp = await prisma.employee.findFirst({ where: { id: req.params.employeeId, companyId: company!.id }, select: { id: true } });
    if (!emp) throw notFound('Employee');
    const items = await prisma.hrEmployeeAssignment.findMany({
      where: { companyId: company!.id, employeeId: emp.id },
      orderBy: { effectiveDate: 'desc' },
    });
    res.json({ items: items.map((a) => ({ ...a, baseSalaryUsd: dec(a.baseSalaryUsd) })) });
  }),
);

/** Safe Migration Backfill: links any legacy free-text employee department/position strings to HrDepartment & HrPosition */
hrOrgRouter.post(
  '/migrate-legacy',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const emps = await prisma.employee.findMany({ where: { companyId: company!.id } });
    let linkedDepts = 0;
    let linkedPositions = 0;

    for (const e of emps) {
      let dId = e.departmentId;
      let pId = e.positionId;

      if (!dId && e.department.trim()) {
        const code = e.department.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 18) || 'DEPT';
        const d = await prisma.hrDepartment.upsert({
          where: { companyId_code: { companyId: company!.id, code } },
          create: { companyId: company!.id, code, name: e.department.trim(), isActive: true },
          update: {},
        });
        dId = d.id;
        linkedDepts += 1;
      }

      if (!pId && e.position.trim()) {
        const code = e.position.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 18) || 'POS';
        const p = await prisma.hrPosition.upsert({
          where: { companyId_code: { companyId: company!.id, code } },
          create: { companyId: company!.id, code, title: e.position.trim(), isActive: true },
          update: {},
        });
        pId = p.id;
        linkedPositions += 1;
      }

      if (dId !== e.departmentId || pId !== e.positionId) {
        await prisma.employee.update({ where: { id: e.id }, data: { departmentId: dId, positionId: pId } });
      }
    }

    res.json({ totalScanned: emps.length, linkedDepts, linkedPositions });
  }),
);
