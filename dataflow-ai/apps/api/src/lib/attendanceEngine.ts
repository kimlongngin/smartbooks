import type { Prisma as P } from '@dataflow/database';
import { prisma, HttpError } from './core';
import { renderDocumentPdfBuffer, type DocumentReportStyle } from './documentStudioEngine';

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const PHNOM_PENH_OFFSET_MS = 7 * 60 * 60 * 1000; // Asia/Phnom_Penh is UTC+7 year-round (no DST)

/** Formats a UTC Date into YYYY-MM-DD in Asia/Phnom_Penh (+07:00). */
export function toPhnomPenhDateStr(d: Date): string {
  const local = new Date(d.getTime() + PHNOM_PENH_OFFSET_MS);
  return local.toISOString().slice(0, 10);
}

/** Parses YYYY-MM-DD + HH:mm (Asia/Phnom_Penh local time) into a UTC Date. */
export function phnomPenhLocalToUtc(dateStr: string, hhmm: string, addDays = 0): Date {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const utcMs = Date.UTC(y, m - 1, d + addDays, hh, mm, 0, 0) - PHNOM_PENH_OFFSET_MS;
  return new Date(utcMs);
}

/** Idempotently seeds default Standard Day Shift and Night/Overnight Shift for a workspace. */
export async function ensureWorkspaceAttendanceSetup(companyId: string) {
  const shiftCount = await prisma.workShift.count({ where: { companyId } });
  if (shiftCount === 0) {
    await prisma.workShift.createMany({
      data: [
        {
          companyId,
          code: 'DAY-STD',
          name: 'Standard Day Shift (08:00–17:00)',
          nameKm: 'វេនថ្ងៃធម្មតា (08:00–17:00)',
          shiftType: 'STANDARD',
          startTime: '08:00',
          endTime: '17:00',
          isOvernight: false,
          breakMinutes: 60,
          graceLateMinutes: 15,
        },
        {
          companyId,
          code: 'NIGHT-STD',
          name: 'Overnight Shift (22:00–06:00)',
          nameKm: 'វេនយប់ (22:00–06:00)',
          shiftType: 'OVERNIGHT',
          startTime: '22:00',
          endTime: '06:00',
          isOvernight: true,
          breakMinutes: 30,
          graceLateMinutes: 15,
        },
      ],
      skipDuplicates: true,
    });
  }
}

/** Resolves the effective WorkShift for an employee on a given YYYY-MM-DD workDate. */
export async function resolveEmployeeShift(companyId: string, employeeId: string, workDate: Date) {
  const assignment = await prisma.employeeShiftAssignment.findFirst({
    where: {
      companyId,
      employeeId,
      isActive: true,
      effectiveFrom: { lte: workDate },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: workDate } }],
    },
    orderBy: { effectiveFrom: 'desc' },
    include: { shift: true },
  });
  if (assignment?.shift) return assignment.shift;

  return prisma.workShift.findFirst({
    where: { companyId, isActive: true },
    orderBy: { createdAt: 'asc' },
  });
}

/**
 * Deterministic Attendance Calculation Engine:
 * Recomputes AttendanceDailySummary for (companyId, employeeId, workDateStr) from immutable AttendanceEvents,
 * active WorkShift (including overnight shifts & break deduction), PublicHoliday, Approved LeaveRequest,
 * and Approved/Verified OvertimeRequests.
 */
export async function recalculateDailySummary(companyId: string, employeeId: string, workDateStr: string) {
  const workDate = new Date(`${workDateStr.slice(0, 10)}T00:00:00Z`);
  const [shift, events, holiday, approvedLeave, approvedOts, existingSummary] = await Promise.all([
    resolveEmployeeShift(companyId, employeeId, workDate),
    prisma.attendanceEvent.findMany({
      where: { companyId, employeeId, workDate },
      orderBy: { serverTimestamp: 'asc' },
    }),
    prisma.publicHoliday.findUnique({ where: { companyId_holidayDate: { companyId, holidayDate: workDate } } }),
    prisma.leaveRequest.findFirst({
      where: {
        companyId,
        employeeId,
        status: 'APPROVED',
        startDate: { lte: workDate },
        endDate: { gte: workDate },
      },
    }),
    prisma.overtimeRequest.findMany({
      where: {
        companyId,
        employeeId,
        workDate,
        status: { in: ['SUPERVISOR_APPROVED', 'HR_VERIFIED'] },
      },
    }),
    prisma.attendanceDailySummary.findUnique({
      where: { companyId_employeeId_workDate: { companyId, employeeId, workDate } },
    }),
  ]);

  // Do not silently mutate summaries already locked into an APPROVED/PAID payroll run
  if (existingSummary?.payrollRunId) {
    const run = await prisma.payrollRun.findUnique({ where: { id: existingSummary.payrollRunId }, select: { status: true } });
    if (run && ['APPROVED', 'PAID', 'LOCKED'].includes(run.status)) {
      return existingSummary;
    }
  }

  const checkIns = events.filter((e) => e.eventType === 'CHECK_IN');
  const checkOuts = events.filter((e) => e.eventType === 'CHECK_OUT');
  // An HR correction (MANUAL_HR: an edit or an approved correction request) wins over the punches; the newest one counts.
  const newestHr = (list: typeof events) =>
    list.filter((e) => e.source === 'MANUAL_HR').sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]?.serverTimestamp ?? null;
  const firstCheckIn = newestHr(checkIns) ?? checkIns[0]?.serverTimestamp ?? null;
  const lastCheckOut = newestHr(checkOuts) ?? (checkOuts.length > 0 ? checkOuts[checkOuts.length - 1].serverTimestamp : null);

  const shiftStartStr = shift?.startTime ?? '08:00';
  const shiftEndStr = shift?.endTime ?? '17:00';
  const isOvernight = Boolean(shift?.isOvernight || shiftEndStr < shiftStartStr);
  const breakMins = shift?.breakMinutes ?? 60;
  const graceMins = shift?.graceLateMinutes ?? 15;

  const schedStartUtc = phnomPenhLocalToUtc(workDateStr, shiftStartStr, 0);
  const schedEndUtc = phnomPenhLocalToUtc(workDateStr, shiftEndStr, isOvernight ? 1 : 0);
  const scheduledRawMins = Math.max(60, Math.round((schedEndUtc.getTime() - schedStartUtc.getTime()) / 60000));
  const scheduledHours = r2(Math.max(0, (scheduledRawMins - breakMins) / 60));

  let actualHours = 0;
  let breakDeductedMinutes = 0;
  let payableHours = 0;
  let lateMinutes = 0;
  let earlyDepartureMinutes = 0;
  let overtimeCandidateHrs = 0;
  let status = 'ABSENT';
  const isHolidayWork = Boolean(holiday && (firstCheckIn || lastCheckOut));

  if (approvedLeave && !firstCheckIn && !lastCheckOut) {
    status = 'ON_LEAVE';
    payableHours = approvedLeave.leaveType === 'UNPAID' ? 0 : scheduledHours;
  } else if (firstCheckIn && !lastCheckOut) {
    status = 'MISSING_CHECKOUT';
    const rawLate = Math.round((firstCheckIn.getTime() - schedStartUtc.getTime()) / 60000);
    if (rawLate > graceMins) lateMinutes = rawLate;
  } else if (!firstCheckIn && lastCheckOut) {
    status = 'MISSING_CHECKIN';
  } else if (firstCheckIn && lastCheckOut) {
    const rawWorkedMins = Math.max(0, Math.round((lastCheckOut.getTime() - firstCheckIn.getTime()) / 60000));
    // Deduct configured break only when worked span exceeds 4 hours (240 mins)
    breakDeductedMinutes = rawWorkedMins > 240 ? Math.min(breakMins, rawWorkedMins) : 0;
    const netWorkedMins = Math.max(0, rawWorkedMins - breakDeductedMinutes);
    actualHours = r2(netWorkedMins / 60);
    payableHours = r2(Math.min(actualHours, scheduledHours));

    const rawLate = Math.round((firstCheckIn.getTime() - schedStartUtc.getTime()) / 60000);
    if (rawLate > graceMins) lateMinutes = rawLate;

    const rawEarly = Math.round((schedEndUtc.getTime() - lastCheckOut.getTime()) / 60000);
    if (rawEarly > 0) earlyDepartureMinutes = rawEarly;

    if (actualHours > scheduledHours) {
      overtimeCandidateHrs = r2(actualHours - scheduledHours);
    }

    if (holiday) {
      status = 'HOLIDAY_WORK';
      overtimeCandidateHrs = actualHours;
    } else if (lateMinutes > 0) {
      status = 'LATE';
    } else {
      status = 'PRESENT';
    }
  } else if (holiday) {
    status = 'REST_DAY';
    payableHours = holiday.isPaid ? scheduledHours : 0;
  }

  const approvedOvertimeHrs = r2(approvedOts.reduce((s, o) => s + (o.approvedHours || o.requestedHours), 0));

  return prisma.attendanceDailySummary.upsert({
    where: { companyId_employeeId_workDate: { companyId, employeeId, workDate } },
    create: {
      companyId,
      employeeId,
      shiftId: shift?.id ?? null,
      workDate,
      firstCheckIn,
      lastCheckOut,
      scheduledHours,
      actualHours,
      breakDeductedMinutes,
      payableHours,
      lateMinutes,
      earlyDepartureMinutes,
      overtimeCandidateHrs,
      approvedOvertimeHrs,
      isHolidayWork,
      status,
      approvalStatus: status === 'PRESENT' || status === 'ON_LEAVE' ? 'APPROVED' : 'PENDING',
    },
    update: {
      shiftId: shift?.id ?? null,
      firstCheckIn,
      lastCheckOut,
      scheduledHours,
      actualHours,
      breakDeductedMinutes,
      payableHours,
      lateMinutes,
      earlyDepartureMinutes,
      overtimeCandidateHrs,
      approvedOvertimeHrs,
      isHolidayWork,
      status,
    },
  });
}

/**
 * Records an immutable server-timestamped attendance punch with idempotency deduplication.
 * Never trusts browser timestamps for WEB_SELF_SERVICE; allows explicit timestamp only for HR/CSV/corrections.
 */
export async function recordAttendanceEvent(params: {
  companyId: string;
  employeeId: string;
  eventType: 'CHECK_IN' | 'CHECK_OUT' | 'BREAK_START' | 'BREAK_END';
  source: 'WEB_SELF_SERVICE' | 'MANUAL_HR' | 'CSV_IMPORT' | 'QR_ADAPTER' | 'BIOMETRIC_ADAPTER';
  workDateStr?: string;
  explicitTimestamp?: Date;
  idempotencyKey?: string;
  branchId?: string | null;
  deviceRef?: string | null;
  notes?: string | null;
  recordedById?: string | null;
  recordedByName?: string | null;
}) {
  await ensureWorkspaceAttendanceSetup(params.companyId);

  const emp = await prisma.employee.findFirst({ where: { id: params.employeeId, companyId: params.companyId } });
  if (!emp) throw new HttpError(404, 'Employee not found');

  // Enforce server-authoritative timestamp for self-service check-ins
  const serverTimestamp = params.source === 'WEB_SELF_SERVICE' ? new Date() : (params.explicitTimestamp ?? new Date());
  const workDateStr = params.workDateStr ? params.workDateStr.slice(0, 10) : toPhnomPenhDateStr(serverTimestamp);
  const workDate = new Date(`${workDateStr}T00:00:00Z`);

  const idempKey =
    params.idempotencyKey?.trim() ||
    `punch:${emp.id}:${workDateStr}:${params.eventType}:${Math.floor(serverTimestamp.getTime() / 60000)}`;

  const existing = await prisma.attendanceEvent.findUnique({
    where: { companyId_idempotencyKey: { companyId: params.companyId, idempotencyKey: idempKey } },
  });
  if (existing) {
    const summary = await recalculateDailySummary(params.companyId, emp.id, workDateStr);
    return { duplicate: true, event: existing, summary };
  }

  const shift = await resolveEmployeeShift(params.companyId, emp.id, workDate);

  const event = await prisma.attendanceEvent.create({
    data: {
      companyId: params.companyId,
      employeeId: emp.id,
      branchId: params.branchId ?? emp.branchId ?? null,
      shiftId: shift?.id ?? null,
      workDate,
      eventType: params.eventType,
      serverTimestamp,
      source: params.source,
      deviceRef: params.deviceRef ?? null,
      idempotencyKey: idempKey,
      recordedById: params.recordedById ?? null,
      recordedByName: params.recordedByName ?? null,
      notes: params.notes ?? null,
    },
  });

  const summary = await recalculateDailySummary(params.companyId, emp.id, workDateStr);
  return { duplicate: false, event, summary };
}

/** Document Studio A4 PDF export for Monthly / Daily Attendance Register */
export async function renderAttendanceRegisterPdf(companyId: string, monthKey?: string, style: DocumentReportStyle = 'modern') {
  const company = await prisma.company.findUnique({ where: { id: companyId } });
  const period = monthKey || new Date().toISOString().slice(0, 7);
  const [y, m] = period.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));

  const rows = await prisma.attendanceDailySummary.findMany({
    where: { companyId, workDate: { gte: start, lte: end } },
    orderBy: [{ workDate: 'desc' }, { employee: { employeeCode: 'asc' } }],
    include: { employee: { select: { employeeCode: true, firstName: true, lastName: true, department: true } } },
    take: 200,
  });

  const fmtTime = (d: Date | null) =>
    d ? d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Phnom_Penh', hour: '2-digit', minute: '2-digit' }) : '—';

  const totalPayable = r2(rows.reduce((s, r) => s + r.payableHours, 0));
  const todayStr = new Date().toISOString().slice(0, 10);

  return renderDocumentPdfBuffer(
    {
      documentNumber: `ATT-${period}`,
      docType: 'DASHBOARD_REPORT',
      title: `ATTENDANCE REGISTER / របាយការណ៍វត្តមាន (${period})`,
      status: 'ISSUED',
      paymentStatus: 'VERIFIED',
      paperSize: 'A4',
      orientation: 'PORTRAIT',
      currency: 'USD',
      subtotal: totalPayable,
      discountAmount: 0,
      taxAmount: 0,
      totalAmount: totalPayable,
      paidAmount: totalPayable,
      paymentMethod: null,
      snapshotLayout: {
        accentColor: '#4F46E5',
        marginMm: 14,
        blocks: [
          { id: 'h1', type: 'HEADER', title: 'ATTENDANCE REGISTER / របាយការណ៍វត្តមានបុគ្គលិក', content: '{{company.name}} · Period: {{report.period}} · Generated: {{invoice.date}}' },
          { id: 'd1', type: 'DIVIDER' },
          { id: 't1', type: 'ITEMS_TABLE', title: 'DAILY ATTENDANCE SUMMARY / សង្ខេបវត្តមានប្រចាំថ្ងៃ' },
          { id: 'tot1', type: 'TOTALS', title: 'TOTAL PAYABLE HOURS' },
          { id: 'f1', type: 'FOOTER', content: 'Server-validated attendance register (Asia/Phnom_Penh) · Generated by AutoBooks Smart Payroll & HR.' },
        ],
      },
      snapshotData: {
        company: { name: company?.displayName || company?.name || 'AutoBooks SME' },
        report: { title: `ATTENDANCE REGISTER (${period})`, period },
        invoice: { number: `ATT-${period}`, date: todayStr },
        items:
          rows.length > 0
            ? rows.map((r) => ({
                name: `${r.workDate.toISOString().slice(0, 10)} | ${r.employee.employeeCode} ${r.employee.firstName} ${r.employee.lastName} (${r.employee.department}) | ${fmtTime(r.firstCheckIn)}–${fmtTime(r.lastCheckOut)} | ${r.status}${r.lateMinutes > 0 ? ` (${r.lateMinutes}m late)` : ''}`,
                quantity: 1,
                unit_price: r.payableHours,
                total: r.payableHours,
              }))
            : [{ name: `No attendance records found for ${period}`, quantity: 0, unit_price: 0, total: 0 }],
      },
    },
    style,
  );
}
