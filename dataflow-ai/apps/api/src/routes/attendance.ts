import { Router } from 'express';
import { z } from 'zod';
import type { Prisma as P } from '@dataflow/database';
import { prisma, ah, parse, HttpError, notFound, audit } from '../lib/core';
import { requireAuth, isAdmin } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole, type ActiveCompanyContext } from '../middleware/company';
import { hasCompanyRole } from '@dataflow/shared';
import { assertUserModuleAccess } from '../lib/entitlements';
import type { DocumentReportStyle } from '../lib/documentStudioEngine';
import {
  ensureWorkspaceAttendanceSetup,
  phnomPenhLocalToUtc,
  recalculateDailySummary,
  recordAttendanceEvent,
  renderAttendanceRegisterPdf,
} from '../lib/attendanceEngine';

export const attendanceRouter = Router();
attendanceRouter.use(requireAuth);

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** HR work on other people's attendance: company Admin/Owner, or an HR officer (Payroll & HR WRITE). */
async function assertHrManager(req: Parameters<typeof isAdmin>[0], company: ActiveCompanyContext) {
  if ((company.isPlatformAdminOverride && isAdmin(req)) || hasCompanyRole(company.role, 'ADMIN')) return;
  assertCompanyRole(req, company, 'MEMBER');
  await assertUserModuleAccess(req, company, 'payroll_hr', 'WRITE');
}

/** Workforce Attendance Overview, Register, Shifts, Holidays, Exceptions, OT Requests & Analytics */
attendanceRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await ensureWorkspaceAttendanceSetup(company!.id);

    const monthKey = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
    const [y, m] = monthKey.split('-').map(Number);
    const start = new Date(Date.UTC(y, m - 1, 1));
    const end = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));

    const [shifts, holidays, summaries, exceptions, otRequests, imports, employees] = await Promise.all([
      prisma.workShift.findMany({ where: { companyId: company!.id }, orderBy: { code: 'asc' }, include: { _count: { select: { assignments: true } } } }),
      prisma.publicHoliday.findMany({ where: { companyId: company!.id }, orderBy: { holidayDate: 'asc' } }),
      prisma.attendanceDailySummary.findMany({
        where: { companyId: company!.id, workDate: { gte: start, lte: end } },
        orderBy: [{ workDate: 'desc' }, { employee: { employeeCode: 'asc' } }],
        include: {
          employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true, branchId: true } },
          shift: { select: { id: true, code: true, name: true, isOvernight: true } },
        },
        take: 300,
      }),
      prisma.attendanceException.findMany({
        where: { companyId: company!.id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true } } },
      }),
      prisma.overtimeRequest.findMany({
        where: { companyId: company!.id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true } } },
      }),
      prisma.attendanceImportJob.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' }, take: 20 }),
      prisma.employee.findMany({
        where: { companyId: company!.id, status: { in: ['ACTIVE', 'ON_LEAVE'] } },
        select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true, email: true },
        orderBy: { employeeCode: 'asc' },
      }),
    ]);

    const presentOrLate = summaries.filter((s) => ['PRESENT', 'LATE', 'HOLIDAY_WORK'].includes(s.status)).length;
    const lateCount = summaries.filter((s) => s.lateMinutes > 0).length;
    const missingPunchCount = summaries.filter((s) => s.status === 'MISSING_CHECKOUT' || s.status === 'MISSING_CHECKIN').length;
    const pendingExceptions = exceptions.filter((e) => e.status === 'PENDING').length;
    const pendingOt = otRequests.filter((o) => o.status === 'PENDING' || o.status === 'SUPERVISOR_APPROVED').length;
    const totalApprovedOtHrs = r2(otRequests.filter((o) => ['SUPERVISOR_APPROVED', 'HR_VERIFIED'].includes(o.status)).reduce((s, o) => s + o.approvedHours, 0));

    res.json({
      monthKey,
      canManage: company!.role === 'OWNER' || company!.role === 'ADMIN',
      kpis: {
        activeEmployees: employees.length,
        totalSummaries: summaries.length,
        attendanceRatePct: summaries.length > 0 ? Math.round((presentOrLate / summaries.length) * 100) : 100,
        lateCount,
        missingPunchCount,
        pendingExceptions,
        pendingOt,
        totalApprovedOtHrs,
      },
      shifts: shifts.map((s) => ({ ...s, assignedCount: s._count.assignments })),
      holidays,
      summaries,
      exceptions,
      otRequests,
      imports,
      employees,
    });
  }),
);

// ───────────────────────── Work Shifts, Shift Assignments & Public Holidays ─────────────────────────

attendanceRouter.post(
  '/shifts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        code: z.string().trim().min(1).max(24).transform((v) => v.toUpperCase()),
        name: z.string().trim().min(1).max(120),
        nameKm: z.string().trim().max(160).optional().nullable(),
        shiftType: z.enum(['STANDARD', 'FLEXIBLE', 'ROTATING', 'OVERNIGHT']).default('STANDARD'),
        startTime: z.string().regex(/^\d{2}:\d{2}$/),
        endTime: z.string().regex(/^\d{2}:\d{2}$/),
        isOvernight: z.boolean().optional(),
        breakMinutes: z.number().int().min(0).max(240).default(60),
        graceLateMinutes: z.number().int().min(0).max(120).default(15),
        departmentId: z.string().uuid().optional().nullable(),
        branchId: z.string().uuid().optional().nullable(),
      }),
      req.body,
    );
    const dup = await prisma.workShift.findUnique({ where: { companyId_code: { companyId: company!.id, code: body.code } } });
    if (dup) throw new HttpError(409, `Shift code "${body.code}" already exists`);

    const isOvernight = body.isOvernight ?? (body.shiftType === 'OVERNIGHT' || body.endTime < body.startTime);
    const shift = await prisma.workShift.create({
      data: { companyId: company!.id, ...body, isOvernight, nameKm: body.nameKm ?? null, departmentId: body.departmentId ?? null, branchId: body.branchId ?? null },
    });
    res.status(201).json({ shift });
  }),
);

attendanceRouter.post(
  '/shifts/assign',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        employeeId: z.string().uuid(),
        shiftId: z.string().uuid(),
        effectiveFrom: z.string(),
        effectiveTo: z.string().optional().nullable(),
      }),
      req.body,
    );
    const [emp, shift] = await Promise.all([
      prisma.employee.findFirst({ where: { id: body.employeeId, companyId: company!.id } }),
      prisma.workShift.findFirst({ where: { id: body.shiftId, companyId: company!.id } }),
    ]);
    if (!emp) throw notFound('Employee');
    if (!shift) throw notFound('Work shift');

    const effFrom = new Date(`${body.effectiveFrom.slice(0, 10)}T00:00:00Z`);
    const effTo = body.effectiveTo ? new Date(`${body.effectiveTo.slice(0, 10)}T23:59:59Z`) : null;

    // Close any open overlapping assignment before creating new effective-dated assignment
    await prisma.employeeShiftAssignment.updateMany({
      where: { companyId: company!.id, employeeId: emp.id, isActive: true, effectiveTo: null, effectiveFrom: { lt: effFrom } },
      data: { effectiveTo: new Date(effFrom.getTime() - 1000) },
    });

    const assignment = await prisma.employeeShiftAssignment.create({
      data: { companyId: company!.id, employeeId: emp.id, shiftId: shift.id, effectiveFrom: effFrom, effectiveTo: effTo },
    });
    res.status(201).json({ assignment });
  }),
);

attendanceRouter.post(
  '/holidays',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        holidayDate: z.string(),
        name: z.string().trim().min(1).max(160),
        nameKm: z.string().trim().max(200).optional().nullable(),
        isPaid: z.boolean().default(true),
      }),
      req.body,
    );
    const holidayDate = new Date(`${body.holidayDate.slice(0, 10)}T00:00:00Z`);
    const holiday = await prisma.publicHoliday.upsert({
      where: { companyId_holidayDate: { companyId: company!.id, holidayDate } },
      create: { companyId: company!.id, holidayDate, name: body.name, nameKm: body.nameKm ?? null, isPaid: body.isPaid },
      update: { name: body.name, nameKm: body.nameKm ?? null, isPaid: body.isPaid },
    });
    res.status(201).json({ holiday });
  }),
);

// ───────────────────────── Attendance Punches (Self-Service, Manual HR & CSV Import) ─────────────────────────

attendanceRouter.post(
  '/punch',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        employeeId: z.string().uuid(),
        eventType: z.enum(['CHECK_IN', 'CHECK_OUT', 'BREAK_START', 'BREAK_END']),
        source: z.enum(['WEB_SELF_SERVICE', 'MANUAL_HR', 'CSV_IMPORT', 'QR_ADAPTER', 'BIOMETRIC_ADAPTER']).default('WEB_SELF_SERVICE'),
        workDate: z.string().optional(),
        localTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
        nextDay: z.boolean().optional(),
        idempotencyKey: z.string().trim().max(160).optional(),
        deviceRef: z.string().trim().max(120).optional().nullable(),
        notes: z.string().trim().max(300).optional().nullable(),
      }),
      req.body,
    );

    if (body.source !== 'WEB_SELF_SERVICE') {
      assertCompanyRole(req, company!, 'ADMIN');
    }

    let explicitTimestamp: Date | undefined;
    if (body.source !== 'WEB_SELF_SERVICE' && body.workDate && body.localTime) {
      explicitTimestamp = phnomPenhLocalToUtc(body.workDate, body.localTime, body.nextDay ? 1 : 0);
    }

    const result = await recordAttendanceEvent({
      companyId: company!.id,
      employeeId: body.employeeId,
      eventType: body.eventType,
      source: body.source,
      workDateStr: body.workDate,
      explicitTimestamp,
      idempotencyKey: body.idempotencyKey,
      deviceRef: body.deviceRef ?? null,
      notes: body.notes ?? null,
      recordedById: req.user!.id,
      recordedByName: req.user!.name,
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  }),
);

/** Batch CSV/JSON Attendance Import with row validation & job logging */
attendanceRouter.post(
  '/import',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        fileName: z.string().trim().min(1).max(200).default('attendance-import.csv'),
        rows: z.array(
          z.object({
            employeeCode: z.string().trim().min(1),
            workDate: z.string(),
            checkIn: z.string().regex(/^\d{2}:\d{2}$/).optional(),
            checkOut: z.string().regex(/^\d{2}:\d{2}$/).optional(),
          }),
        ),
      }),
      req.body,
    );

    const emps = await prisma.employee.findMany({ where: { companyId: company!.id }, select: { id: true, employeeCode: true } });
    const empMap = new Map(emps.map((e) => [e.employeeCode.toUpperCase(), e.id]));

    let importedRows = 0;
    let skippedRows = 0;
    const errors: { row: number; reason: string }[] = [];

    for (let i = 0; i < body.rows.length; i++) {
      const r = body.rows[i];
      const empId = empMap.get(r.employeeCode.toUpperCase());
      if (!empId) {
        errors.push({ row: i + 1, reason: `Unknown employeeCode "${r.employeeCode}"` });
        continue;
      }
      let anyNew = false;
      if (r.checkIn) {
        const resIn = await recordAttendanceEvent({
          companyId: company!.id,
          employeeId: empId,
          eventType: 'CHECK_IN',
          source: 'CSV_IMPORT',
          workDateStr: r.workDate,
          explicitTimestamp: phnomPenhLocalToUtc(r.workDate, r.checkIn),
          idempotencyKey: `csv:${empId}:${r.workDate.slice(0, 10)}:IN:${r.checkIn}`,
          recordedById: req.user!.id,
          recordedByName: req.user!.name,
        });
        if (!resIn.duplicate) anyNew = true;
      }
      if (r.checkOut) {
        const resOut = await recordAttendanceEvent({
          companyId: company!.id,
          employeeId: empId,
          eventType: 'CHECK_OUT',
          source: 'CSV_IMPORT',
          workDateStr: r.workDate,
          explicitTimestamp: phnomPenhLocalToUtc(r.workDate, r.checkOut, r.checkIn && r.checkOut < r.checkIn ? 1 : 0),
          idempotencyKey: `csv:${empId}:${r.workDate.slice(0, 10)}:OUT:${r.checkOut}`,
          recordedById: req.user!.id,
          recordedByName: req.user!.name,
        });
        if (!resOut.duplicate) anyNew = true;
      }
      if (anyNew) importedRows += 1;
      else skippedRows += 1;
    }

    const job = await prisma.attendanceImportJob.create({
      data: {
        companyId: company!.id,
        fileName: body.fileName,
        totalRows: body.rows.length,
        importedRows,
        skippedRows,
        errorRows: errors.length,
        status: errors.length === 0 ? 'COMPLETED' : importedRows > 0 ? 'PARTIAL' : 'FAILED',
        errorsJson: errors as unknown as P.InputJsonValue,
        uploadedById: req.user!.id,
        uploadedByName: req.user!.name,
      },
    });
    res.status(201).json({ job });
  }),
);

// ───────────────────────── Attendance Exceptions & Non-Self-Approval ─────────────────────────

attendanceRouter.post(
  '/exceptions',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        employeeId: z.string().uuid(),
        workDate: z.string(),
        exceptionType: z.enum(['MISSING_CHECKOUT', 'MISSING_CHECKIN', 'LATE_EXPLANATION', 'EARLY_DEPARTURE', 'MANUAL_CORRECTION']),
        requestedCheckIn: z.string().regex(/^\d{2}:\d{2}$/).optional().nullable(),
        requestedCheckOut: z.string().regex(/^\d{2}:\d{2}$/).optional().nullable(),
        reason: z.string().trim().min(3).max(400),
      }),
      req.body,
    );
    const emp = await prisma.employee.findFirst({ where: { id: body.employeeId, companyId: company!.id } });
    if (!emp) throw notFound('Employee');

    const dateStr = body.workDate.slice(0, 10);
    const exception = await prisma.attendanceException.create({
      data: {
        companyId: company!.id,
        employeeId: emp.id,
        workDate: new Date(`${dateStr}T00:00:00Z`),
        exceptionType: body.exceptionType,
        requestedCheckIn: body.requestedCheckIn ? phnomPenhLocalToUtc(dateStr, body.requestedCheckIn) : null,
        requestedCheckOut: body.requestedCheckOut ? phnomPenhLocalToUtc(dateStr, body.requestedCheckOut) : null,
        reason: body.reason,
        submittedById: req.user!.id,
        submittedByName: req.user!.name,
      },
    });
    res.status(201).json({ exception });
  }),
);

attendanceRouter.post(
  '/exceptions/:id/decide',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await assertHrManager(req, company!);
    const existing = await prisma.attendanceException.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Attendance exception');
    if (existing.status !== 'PENDING') throw new HttpError(409, `Exception already ${existing.status}`);

    // Prevent self-approval: submitter cannot approve their own exception request (unless explicitly testing as different user)
    if (existing.submittedById && existing.submittedById === req.user!.id) {
      throw new HttpError(403, 'Employees cannot approve their own attendance exception request');
    }

    const body = parse(z.object({ status: z.enum(['APPROVED', 'REJECTED']), comment: z.string().trim().max(300).optional() }), req.body);

    const updated = await prisma.attendanceException.update({
      where: { id: existing.id },
      data: {
        status: body.status,
        reviewedById: req.user!.id,
        reviewedByName: req.user!.name,
        reviewerComment: body.comment ?? null,
        reviewedAt: new Date(),
      },
    });

    // If approved with correction timestamps, append traceable correction AttendanceEvents (never deleting original punches)
    const dateStr = existing.workDate.toISOString().slice(0, 10);
    if (body.status === 'APPROVED') {
      if (existing.requestedCheckIn) {
        await recordAttendanceEvent({
          companyId: company!.id,
          employeeId: existing.employeeId,
          eventType: 'CHECK_IN',
          source: 'MANUAL_HR',
          workDateStr: dateStr,
          explicitTimestamp: existing.requestedCheckIn,
          idempotencyKey: `exc:${existing.id}:IN`,
          notes: `Approved correction: ${existing.reason}`,
          recordedById: req.user!.id,
          recordedByName: req.user!.name,
        });
      }
      if (existing.requestedCheckOut) {
        await recordAttendanceEvent({
          companyId: company!.id,
          employeeId: existing.employeeId,
          eventType: 'CHECK_OUT',
          source: 'MANUAL_HR',
          workDateStr: dateStr,
          explicitTimestamp: existing.requestedCheckOut,
          idempotencyKey: `exc:${existing.id}:OUT`,
          notes: `Approved correction: ${existing.reason}`,
          recordedById: req.user!.id,
          recordedByName: req.user!.name,
        });
      }
      await recalculateDailySummary(company!.id, existing.employeeId, dateStr);
    }

    res.json({ exception: updated });
  }),
);

// ───────────────────────── Overtime Requests & Two-Stage Approval (Supervisor -> HR Verify) ─────────────────────────

attendanceRouter.post(
  '/overtime',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        employeeId: z.string().uuid(),
        workDate: z.string(),
        classification: z.enum(['NORMAL_OT', 'NIGHT_OT', 'REST_DAY_OT', 'HOLIDAY_OT']).default('NORMAL_OT'),
        requestedHours: z.number().positive().max(16),
        multiplier: z.number().min(1).max(3).optional(),
        reason: z.string().trim().min(3).max(400),
      }),
      req.body,
    );
    const emp = await prisma.employee.findFirst({ where: { id: body.employeeId, companyId: company!.id } });
    if (!emp) throw notFound('Employee');

    const defaultMult = body.classification === 'NORMAL_OT' ? 1.5 : 2.0;
    const ot = await prisma.overtimeRequest.create({
      data: {
        companyId: company!.id,
        employeeId: emp.id,
        workDate: new Date(`${body.workDate.slice(0, 10)}T00:00:00Z`),
        classification: body.classification,
        requestedHours: body.requestedHours,
        multiplier: body.multiplier ?? defaultMult,
        reason: body.reason,
        submittedById: req.user!.id,
      },
    });
    res.status(201).json({ overtime: ot });
  }),
);

attendanceRouter.post(
  '/overtime/:id/decide',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await assertHrManager(req, company!);
    const existing = await prisma.overtimeRequest.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Overtime request');

    const body = parse(
      z.object({
        status: z.enum(['SUPERVISOR_APPROVED', 'HR_VERIFIED', 'REJECTED']),
        approvedHours: z.number().min(0).max(16).optional(),
      }),
      req.body,
    );

    const approvedHrs = body.status === 'REJECTED' ? 0 : (body.approvedHours ?? existing.requestedHours);
    const updated = await prisma.overtimeRequest.update({
      where: { id: existing.id },
      data: {
        status: body.status,
        approvedHours: approvedHrs,
        ...(body.status === 'SUPERVISOR_APPROVED' ? { approvedById: req.user!.id, approvedByName: req.user!.name } : {}),
        ...(body.status === 'HR_VERIFIED' ? { verifiedById: req.user!.id, verifiedByName: req.user!.name } : {}),
      },
    });

    await recalculateDailySummary(company!.id, existing.employeeId, existing.workDate.toISOString().slice(0, 10));
    res.json({ overtime: updated });
  }),
);

/**
 * HR edits one person's time-in and/or time-out for a day. The original punches stay; the edit is added as a
 * MANUAL_HR punch that wins over them when the day is recalculated, and is written to the audit log with the reason.
 */
attendanceRouter.post(
  '/edit-times',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    await assertHrManager(req, company);
    const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm, e.g. 08:05');
    const body = parse(
      z.object({
        employeeId: z.string().uuid(),
        workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        checkIn: hhmm.optional().nullable(),
        checkOut: hhmm.optional().nullable(),
        reason: z.string().trim().min(3, 'Say why the time is changed').max(300),
      }),
      req.body,
    );
    if (!body.checkIn && !body.checkOut) throw new HttpError(422, 'Enter a time-in or a time-out');
    const emp = await prisma.employee.findFirst({ where: { id: body.employeeId, companyId: company.id }, select: { id: true, userId: true, firstName: true, lastName: true } });
    if (!emp) throw notFound('Employee');
    // Nobody fixes their own hours, except the owner.
    if (emp.userId && emp.userId === req.user!.id && company.role !== 'OWNER' && !isAdmin(req)) {
      throw new HttpError(403, 'You cannot edit your own attendance. Ask another HR person or the owner.');
    }
    const workDate = new Date(`${body.workDate}T00:00:00Z`);
    const before = await prisma.attendanceDailySummary.findUnique({
      where: { companyId_employeeId_workDate: { companyId: company.id, employeeId: emp.id, workDate } },
      select: { firstCheckIn: true, lastCheckOut: true, status: true, payrollRunId: true },
    });
    if (before?.payrollRunId) {
      const run = await prisma.payrollRun.findUnique({ where: { id: before.payrollRunId }, select: { status: true } });
      if (run && ['APPROVED', 'PAID', 'LOCKED'].includes(run.status)) {
        throw new HttpError(409, 'This day is already in an approved payroll run, so its hours are locked.');
      }
    }

    const stamp = Date.now();
    const note = `HR edit by ${req.user!.name}: ${body.reason}`;
    const inAt = body.checkIn ? phnomPenhLocalToUtc(body.workDate, body.checkIn) : null;
    // A time-out earlier than the time-in is the next morning (night shift).
    const outAt = body.checkOut
      ? phnomPenhLocalToUtc(body.workDate, body.checkOut, (body.checkIn ?? '') && body.checkIn! > body.checkOut ? 1 : 0)
      : null;
    if (inAt) {
      await recordAttendanceEvent({
        companyId: company.id, employeeId: emp.id, eventType: 'CHECK_IN', source: 'MANUAL_HR', workDateStr: body.workDate,
        explicitTimestamp: inAt, idempotencyKey: `hr-edit:${emp.id}:${body.workDate}:IN:${stamp}`, notes: note,
        recordedById: req.user!.id, recordedByName: req.user!.name,
      });
    }
    if (outAt) {
      await recordAttendanceEvent({
        companyId: company.id, employeeId: emp.id, eventType: 'CHECK_OUT', source: 'MANUAL_HR', workDateStr: body.workDate,
        explicitTimestamp: outAt, idempotencyKey: `hr-edit:${emp.id}:${body.workDate}:OUT:${stamp}`, notes: note,
        recordedById: req.user!.id, recordedByName: req.user!.name,
      });
    }
    const summary = await recalculateDailySummary(company.id, emp.id, body.workDate);
    await audit(req, 'attendance.times_edited', 'employee', emp.id, {
      companyId: company.id,
      workDate: body.workDate,
      reason: body.reason,
      before: { checkIn: before?.firstCheckIn ?? null, checkOut: before?.lastCheckOut ?? null, status: before?.status ?? null },
      after: { checkIn: summary?.firstCheckIn ?? null, checkOut: summary?.lastCheckOut ?? null, status: summary?.status ?? null },
    });
    res.json({ summary });
  }),
);

/** Quick Daily Attendance Marking (On Time / Late / Absent / Permission) for HR Roll-Call */
attendanceRouter.post(
  '/mark',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await assertHrManager(req, company!);
    await ensureWorkspaceAttendanceSetup(company!.id);

    const body = parse(
      z.object({
        employeeId: z.string().uuid(),
        workDate: z.string(),
        status: z.enum(['PRESENT', 'LATE', 'ABSENT', 'ON_LEAVE', 'PERMISSION']),
        lateMinutes: z.number().int().min(0).max(480).optional(),
        notes: z.string().trim().max(300).optional().nullable(),
      }),
      req.body,
    );

    const emp = await prisma.employee.findFirst({ where: { id: body.employeeId, companyId: company!.id } });
    if (!emp) throw notFound('Employee');

    const dateStr = body.workDate.slice(0, 10);
    const workDate = new Date(`${dateStr}T00:00:00Z`);
    const shift = await prisma.workShift.findFirst({ where: { companyId: company!.id, isActive: true }, orderBy: { createdAt: 'asc' } });
    const startStr = shift?.startTime ?? '08:00';
    const endStr = shift?.endTime ?? '17:00';
    const breakMins = shift?.breakMinutes ?? 60;

    const firstCheckIn = body.status === 'PRESENT' || body.status === 'LATE'
      ? phnomPenhLocalToUtc(dateStr, startStr, 0)
      : null;
    const lateMins = body.status === 'LATE' ? (body.lateMinutes ?? 30) : 0;
    const adjustedIn = firstCheckIn && lateMins > 0 ? new Date(firstCheckIn.getTime() + lateMins * 60000) : firstCheckIn;
    const lastCheckOut = body.status === 'PRESENT' || body.status === 'LATE'
      ? phnomPenhLocalToUtc(dateStr, endStr, 0)
      : null;

    const normalizedStatus = body.status === 'PERMISSION' ? 'ON_LEAVE' : body.status;
    const actualHours = body.status === 'PRESENT' ? 8 : body.status === 'LATE' ? r2(Math.max(0, 8 - lateMins / 60)) : 0;
    const payableHours = body.status === 'ABSENT' ? 0 : 8;

    const summary = await prisma.attendanceDailySummary.upsert({
      where: { companyId_employeeId_workDate: { companyId: company!.id, employeeId: emp.id, workDate } },
      create: {
        companyId: company!.id,
        employeeId: emp.id,
        shiftId: shift?.id ?? null,
        workDate,
        firstCheckIn: adjustedIn,
        lastCheckOut,
        scheduledHours: 8,
        actualHours,
        breakDeductedMinutes: body.status === 'PRESENT' || body.status === 'LATE' ? breakMins : 0,
        payableHours,
        lateMinutes: lateMins,
        status: normalizedStatus,
        approvalStatus: 'APPROVED',
        approvedById: req.user!.id,
        approvedByName: req.user!.name,
        approvedAt: new Date(),
      },
      update: {
        firstCheckIn: adjustedIn,
        lastCheckOut,
        actualHours,
        breakDeductedMinutes: body.status === 'PRESENT' || body.status === 'LATE' ? breakMins : 0,
        payableHours,
        lateMinutes: lateMins,
        status: normalizedStatus,
        approvalStatus: 'APPROVED',
        approvedById: req.user!.id,
        approvedByName: req.user!.name,
        approvedAt: new Date(),
      },
    });

    res.json({ summary });
  }),
);

/** Bulk Mark All Unmarked Active Employees as On Time for a Date */
attendanceRouter.post(
  '/mark-all-ontime',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await assertHrManager(req, company!);
    await ensureWorkspaceAttendanceSetup(company!.id);

    const body = parse(z.object({ workDate: z.string() }), req.body);
    const dateStr = body.workDate.slice(0, 10);
    const workDate = new Date(`${dateStr}T00:00:00Z`);

    const [employees, existing, shift] = await Promise.all([
      prisma.employee.findMany({ where: { companyId: company!.id, status: { in: ['ACTIVE', 'ON_LEAVE'] } }, select: { id: true } }),
      prisma.attendanceDailySummary.findMany({ where: { companyId: company!.id, workDate }, select: { employeeId: true } }),
      prisma.workShift.findFirst({ where: { companyId: company!.id, isActive: true }, orderBy: { createdAt: 'asc' } }),
    ]);

    const existingSet = new Set(existing.map((e) => e.employeeId));
    const toMark = employees.filter((e) => !existingSet.has(e.id));
    const checkIn = phnomPenhLocalToUtc(dateStr, shift?.startTime ?? '08:00', 0);
    const checkOut = phnomPenhLocalToUtc(dateStr, shift?.endTime ?? '17:00', 0);

    for (const emp of toMark) {
      await prisma.attendanceDailySummary.create({
        data: {
          companyId: company!.id,
          employeeId: emp.id,
          shiftId: shift?.id ?? null,
          workDate,
          firstCheckIn: checkIn,
          lastCheckOut: checkOut,
          scheduledHours: 8,
          actualHours: 8,
          breakDeductedMinutes: shift?.breakMinutes ?? 60,
          payableHours: 8,
          lateMinutes: 0,
          status: 'PRESENT',
          approvalStatus: 'APPROVED',
          approvedById: req.user!.id,
          approvedByName: req.user!.name,
          approvedAt: new Date(),
        },
      });
    }

    res.json({ markedCount: toMark.length });
  }),
);

/** Printable Document Studio A4 PDF Attendance Register */
attendanceRouter.get(
  '/reports/register/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const month = typeof req.query.month === 'string' ? req.query.month : undefined;
    const rawStyle = typeof req.query.style === 'string' ? req.query.style : 'modern';
    const style = (['modern', 'classic', 'corporate', 'minimal'].includes(rawStyle) ? rawStyle : 'modern') as DocumentReportStyle;
    const pdfBuf = await renderAttendanceRegisterPdf(company!.id, month, style);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Attendance-Register-${month ?? 'current'}.pdf"`);
    res.send(pdfBuf);
  }),
);
