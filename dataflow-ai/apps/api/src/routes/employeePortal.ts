import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma as P } from '@dataflow/database';
import { prisma, ah, parse, HttpError, notFound, forbidden } from '../lib/core';
import { createSession, requireAuth, sha256, isAdmin } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { assertCountLimit } from '../lib/subscriptions';
import { assertModuleEntitlement, assertPublicModuleActive } from '../lib/entitlements';
import { ensureWorkspaceAttendanceSetup, phnomPenhLocalToUtc, recordAttendanceEvent, recalculateDailySummary, toPhnomPenhDateStr } from '../lib/attendanceEngine';
import { renderPayslipPdf } from '../lib/payrollEngine';
import type { DocumentReportStyle } from '../lib/documentStudioEngine';
import { publicWebUrl } from '../lib/payLinks';
import { checkReceiptUrl } from '../lib/receipts';
import { postJournalEntry } from '../lib/accountingEngine';
import { assertOnWorkNetwork, networkKey, readNetworks, requestIp, workNetworkStatus, type AttendanceNetwork } from '../lib/attendanceNetwork';

export const employeePortalRouter = Router();
export const employeePublicRouter = Router();

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const dec = (v: unknown) => r2(Number(v ?? 0));

// ───────────────────────── Action-Level Permission Registry ─────────────────────────

export const ESS_ACTION_PERMISSIONS = [
  'attendance.check_in',
  'attendance.check_out',
  'attendance.view_own',
  'attendance.view_team',
  'attendance.request_correction',
  'overtime.request',
  'overtime.approve_team',
  'leave.request',
  'leave.approve_team',
  'payroll.view_own_payslip',
  'payroll.view_team_summary',
  'sales.view_assigned',
  'dashboards.view_assigned',
  'expense.claim',
  'expense.approve_team',
] as const;

export type EssActionPermission = (typeof ESS_ACTION_PERMISSIONS)[number];

interface ActionPermissionConfig {
  actions?: EssActionPermission[];
  scope?: 'OWN' | 'TEAM' | 'DEPARTMENT' | 'BRANCH' | 'COMPANY';
}

const DEFAULT_EMPLOYEE_ACTIONS: EssActionPermission[] = [
  'attendance.check_in',
  'attendance.check_out',
  'attendance.view_own',
  'attendance.request_correction',
  'overtime.request',
  'leave.request',
  'payroll.view_own_payslip',
  'dashboards.view_assigned',
  'expense.claim',
];

const DEFAULT_SUPERVISOR_ACTIONS: EssActionPermission[] = [
  ...DEFAULT_EMPLOYEE_ACTIONS,
  'attendance.view_team',
  'overtime.approve_team',
  'leave.approve_team',
  'expense.approve_team',
];

async function writeEssAudit(params: {
  companyId: string;
  employeeId?: string | null;
  userId?: string | null;
  action: string;
  source?: string;
  details?: Record<string, unknown>;
}) {
  await prisma.employeeAccessAuditEvent.create({
    data: {
      companyId: params.companyId,
      employeeId: params.employeeId ?? null,
      userId: params.userId ?? null,
      action: params.action,
      source: params.source ?? 'ESS_PORTAL',
      details: (params.details ?? {}) as P.InputJsonValue,
    },
  });
}

/** Resolves the authenticated user's linked Employee record, effective action permissions, and supervisor team scope. */
async function resolveEmployeeContext(req: Request, opts: { requireLinkedEmployee?: boolean } = {}) {
  const company = await resolveActiveCompany(req, { required: true });
  const userId = req.user!.id;

  const [member, link] = await Promise.all([
    prisma.companyMember.findUnique({ where: { companyId_userId: { companyId: company!.id, userId } } }),
    prisma.employeeUserLink.findFirst({ where: { companyId: company!.id, userId } }),
  ]);

  if (link && link.status === 'SUSPENDED') {
    throw forbidden('Your employee self-service account is currently suspended. Contact HR.');
  }
  if (link && link.status === 'OFFBOARDED') {
    throw forbidden('Your employee account has been offboarded.');
  }

  const employee = link
    ? await prisma.employee.findFirst({ where: { id: link.employeeId, companyId: company!.id } })
    : await prisma.employee.findFirst({ where: { companyId: company!.id, userId } });

  if (opts.requireLinkedEmployee && !employee) {
    throw new HttpError(404, 'No active employee profile is linked to your account in this company.');
  }
  if (employee && employee.status === 'TERMINATED') {
    throw forbidden('Terminated employees cannot perform active self-service operations.');
  }

  const directReports = employee
    ? await prisma.employee.findMany({
        where: { companyId: company!.id, managerId: employee.id, status: { in: ['ACTIVE', 'ON_LEAVE'] } },
        select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true, position: true, status: true },
        orderBy: { employeeCode: 'asc' },
      })
    : [];

  const isCompanyAdmin = isAdmin(req) || company!.role === 'OWNER' || company!.role === 'ADMIN';
  const isSupervisor = directReports.length > 0;
  const customCfg = (member?.actionPermissions && typeof member.actionPermissions === 'object'
    ? member.actionPermissions
    : null) as ActionPermissionConfig | null;

  let actions: Set<EssActionPermission>;
  if (isCompanyAdmin) {
    actions = new Set(ESS_ACTION_PERMISSIONS);
  } else if (Array.isArray(customCfg?.actions) && customCfg!.actions.length > 0) {
    actions = new Set(customCfg!.actions.filter((a): a is EssActionPermission => (ESS_ACTION_PERMISSIONS as readonly string[]).includes(a)));
  } else if (isSupervisor) {
    actions = new Set(DEFAULT_SUPERVISOR_ACTIONS);
  } else {
    actions = new Set(DEFAULT_EMPLOYEE_ACTIONS);
  }

  const scope = isCompanyAdmin ? 'COMPANY' : customCfg?.scope ?? (isSupervisor ? 'TEAM' : 'OWN');

  return {
    company: company!,
    member,
    link,
    employee,
    directReports,
    isCompanyAdmin,
    isSupervisor,
    actions,
    scope,
  };
}

function assertEssAction(ctx: Awaited<ReturnType<typeof resolveEmployeeContext>>, action: EssActionPermission) {
  if (!ctx.actions.has(action)) {
    throw forbidden(`Missing required action permission: "${action}"`);
  }
}

// ───────────────────────── QR Token Sign & Verify Helpers (Rotating Time-Limited, Anti-Replay) ─────────────────────────

function signQrToken(session: { id: string; companyId: string; branchId: string | null; secretKey: string; rotationSeconds: number }, slot: number) {
  const payload = `${session.id}.${session.companyId}.${session.branchId ?? 'HQ'}.${slot}`;
  const sig = createHmac('sha256', session.secretKey).update(payload).digest('base64url').slice(0, 24);
  return `${payload}.${sig}`;
}

function verifyQrTokenSignature(
  session: { id: string; companyId: string; branchId: string | null; secretKey: string; rotationSeconds: number },
  token: string,
): { valid: boolean; slot: number; reason?: string } {
  const parts = token.trim().split('.');
  if (parts.length !== 5) return { valid: false, slot: 0, reason: 'Malformed QR attendance token' };
  const [sid, cid, _bid, slotStr, sig] = parts;
  if (sid !== session.id) return { valid: false, slot: 0, reason: 'QR session mismatch' };
  if (cid !== session.companyId) return { valid: false, slot: 0, reason: 'Cross-company QR code rejected' };
  const slot = Number(slotStr);
  if (!Number.isInteger(slot) || slot <= 0) return { valid: false, slot: 0, reason: 'Invalid QR time window' };

  const currentSlot = Math.floor(Date.now() / (session.rotationSeconds * 1000));
  // Allow current slot or immediately previous slot (grace window for rotation boundary)
  if (Math.abs(currentSlot - slot) > 1) {
    return { valid: false, slot, reason: 'QR code has expired — please scan the freshly rotated code' };
  }

  const expected = signQrToken(session, slot).split('.')[4];
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { valid: false, slot, reason: 'Invalid QR signature' };
  }
  return { valid: true, slot };
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** When the company asks for QR attendance, the plain check-in/out button is refused (managers can still fix records). */
export async function assertPlainCheckInAllowed(companyId: string) {
  const c = await prisma.company.findUnique({ where: { id: companyId }, select: { attendanceQrOnly: true } });
  if (c?.attendanceQrOnly) {
    throw new HttpError(409, 'Please scan the attendance QR code at the door to check in or out.', {
      code: 'QR_REQUIRED',
      messageKm: 'សូមស្កេន QR វត្តមាននៅមាត់ទ្វារ ដើម្បីចុះវត្តមាន។',
    });
  }
}

/** The station's QR right now, and how many seconds until it changes. */
async function stationToken(session: { id: string; companyId: string; branchId: string | null; secretKey: string; rotationSeconds: number; label: string }) {
  const periodMs = session.rotationSeconds * 1000;
  const slot = Math.floor(Date.now() / periodMs);
  const qrToken = signQrToken(session, slot);
  let qrDataUrl: string | null = null;
  try {
    const mod = await import('qrcode');
    qrDataUrl = await mod.default.toDataURL(qrToken, { errorCorrectionLevel: 'M', margin: 2, width: 420 });
  } catch {
    qrDataUrl = null;
  }
  const changesInSeconds = Math.max(1, Math.ceil(((slot + 1) * periodMs - Date.now()) / 1000));
  return { sessionId: session.id, label: session.label, qrToken, qrDataUrl, slot, rotationSeconds: session.rotationSeconds, changesInSeconds };
}

/** Public: a door tablet shows the station's rotating QR from its display link, without anyone signing in on it. */
employeePublicRouter.get(
  '/station/:displayKey',
  ah(async (req, res) => {
    const key = String(req.params.displayKey || '').trim();
    if (key.length < 16) throw notFound('Attendance station');
    const session = await prisma.attendanceQrSession.findFirst({ where: { displayKey: key } });
    if (!session || !session.isActive || (session.expiresAt && session.expiresAt.getTime() < Date.now())) {
      throw new HttpError(404, 'This attendance station is switched off. Ask the owner for a new link.');
    }
    const company = await prisma.company.findUnique({ where: { id: session.companyId }, select: { name: true, displayName: true } });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...(await stationToken(session)), companyName: company?.displayName || company?.name || '' });
  }),
);

// ───────────────────────── Public Endpoint 1: Email-Based Employee Account Activation ─────────────────────────

employeePublicRouter.post(
  '/activate',
  ah(async (req, res) => {
    const body = parse(
      z.object({
        token: z.string().trim().min(16).max(200),
        password: z.string().min(8, 'Password must be at least 8 characters').max(128),
        name: z.string().trim().min(1).max(120).optional(),
      }),
      req.body,
    );

    const tokenHash = sha256(body.token);
    const link = await prisma.employeeUserLink.findUnique({ where: { activationTokenHash: tokenHash } });
    if (!link) throw new HttpError(404, 'Invalid or already used activation link');
    if (link.status !== 'INVITED') throw new HttpError(409, 'This employee account is already activated or inactive');
    if (link.activationExpiresAt && link.activationExpiresAt.getTime() < Date.now()) {
      throw new HttpError(410, 'Activation link has expired. Ask HR to send a new invitation.');
    }
    await assertPublicModuleActive(link.companyId, 'payroll_hr', 'Employee Portal activation');

    const emp = await prisma.employee.findFirst({ where: { id: link.employeeId, companyId: link.companyId } });
    if (!emp) throw notFound('Employee');
    const email = emp.email?.trim().toLowerCase();
    if (!email) throw new HttpError(400, 'Employee record has no email address configured');

    let user = await prisma.user.findUnique({ where: { email } });
    const passwordHash = await argon2.hash(body.password, { type: argon2.argon2id });

    if (!user) {
      const userRole = await prisma.role.findUniqueOrThrow({ where: { name: 'USER' } });
      user = await prisma.user.create({
        data: {
          email,
          name: body.name || `${emp.firstName} ${emp.lastName}`,
          title: emp.position,
          roleId: userRole.id,
          passwordHash,
        },
      });
    } else {
      await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.employeeUserLink.update({
        where: { id: link.id },
        data: { userId: user!.id, status: 'ACTIVE', activatedAt: now, activationTokenHash: null },
      });
      await tx.employee.update({ where: { id: emp.id }, data: { userId: user!.id } });
      await tx.companyMember.upsert({
        where: { companyId_userId: { companyId: link.companyId, userId: user!.id } },
        create: {
          companyId: link.companyId,
          userId: user!.id,
          role: 'VIEWER',
          seatClass: 'EMPLOYEE_SELF_SERVICE',
          status: 'ACTIVE',
          modulePermissions: {
            modules: { payroll_hr: 'NONE', accounting_finance: 'NONE', sales_commerce: 'NONE', bi_analytics: 'READ' },
          },
        },
        update: { status: 'ACTIVE' },
      });
      await tx.userPreference.upsert({
        where: { userId: user!.id },
        create: { userId: user!.id, lastCompanyId: link.companyId },
        update: { lastCompanyId: link.companyId },
      });
    });

    await writeEssAudit({ companyId: link.companyId, employeeId: emp.id, userId: user.id, action: 'ACCOUNT_ACTIVATED', source: 'EMAIL_ACTIVATION' });
    const session = await createSession(req, res, user.id);
    res.status(200).json({
      activated: true,
      user: { id: user.id, email: user.email, name: user.name },
      companyId: link.companyId,
      csrfToken: session.csrfToken,
    });
  }),
);

// ───────────────────────── Public Endpoint 2: Vendor-Independent Fingerprint / Biometric Device Ingest ─────────────────────────

/**
 * Authenticated, vendor-independent biometric attendance ingest endpoint (ZKTeco, Hikvision, Suprema, Local Connector).
 * Never collects or stores raw fingerprint images or templates — biometric matching happens on the terminal.
 */
employeePublicRouter.post(
  '/devices/ingest',
  ah(async (req, res) => {
    const deviceCode = (req.get('x-device-code') ?? String((req.body as { deviceCode?: string })?.deviceCode ?? '')).trim().toUpperCase();
    const deviceSecret = (req.get('x-device-secret') ?? '').trim();
    const companyIdHdr = (req.get('x-company-id') ?? String((req.body as { companyId?: string })?.companyId ?? '')).trim();
    if (!deviceCode || !deviceSecret || !companyIdHdr) {
      throw new HttpError(401, 'Device authentication headers (X-Company-Id, X-Device-Code, X-Device-Secret) are required');
    }

    const device = await prisma.attendanceDevice.findUnique({
      where: { companyId_deviceCode: { companyId: companyIdHdr, deviceCode } },
      include: { mappings: { where: { isActive: true } } },
    });
    if (!device) throw new HttpError(401, 'Unknown attendance device');
    if (device.status !== 'ACTIVE') throw new HttpError(403, `Attendance device "${device.deviceCode}" is currently ${device.status}`);

    const sentHash = sha256(deviceSecret);
    const a = Buffer.from(sentHash);
    const b = Buffer.from(device.apiSecretHash);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new HttpError(401, 'Invalid device authentication secret');
    }

    // Enforce company subscription entitlement (prevent device sync from bypassing expired/suspended plans)
    await assertModuleEntitlement(device.companyId, 'payroll_hr', 'WRITE');
    await ensureWorkspaceAttendanceSetup(device.companyId);

    const body = parse(
      z.object({
        events: z
          .array(
            z.object({
              vendorEmployeeRef: z.string().trim().min(1).max(80),
              timestamp: z.string().datetime(),
              punchType: z.enum(['CHECK_IN', 'CHECK_OUT']).default('CHECK_IN'),
              externalEventId: z.string().trim().min(1).max(120),
            }),
          )
          .min(1)
          .max(500),
      }),
      req.body,
    );

    const mapByRef = new Map(device.mappings.map((m) => [m.vendorEmployeeRef, m.employeeId]));
    let imported = 0;
    let duplicates = 0;
    const unmappedRefs: string[] = [];

    for (const ev of body.events) {
      const employeeId = mapByRef.get(ev.vendorEmployeeRef);
      if (!employeeId) {
        unmappedRefs.push(ev.vendorEmployeeRef);
        continue;
      }

      const idempotencyKey = `bio:${device.id}:${ev.externalEventId}`;
      const result = await recordAttendanceEvent({
        companyId: device.companyId,
        employeeId,
        branchId: device.branchId,
        eventType: ev.punchType,
        explicitTimestamp: new Date(ev.timestamp),
        source: 'BIOMETRIC_ADAPTER',
        deviceRef: `${device.vendor}:${device.deviceCode}`,
        idempotencyKey,
        recordedByName: `${device.name} (${device.vendor})`,
      });
      if (result.duplicate) {
        duplicates += 1;
      } else {
        imported += 1;
      }
    }

    await prisma.attendanceDevice.update({ where: { id: device.id }, data: { lastSyncAt: new Date() } });
    await writeEssAudit({
      companyId: device.companyId,
      action: 'DEVICE_PUNCH_IMPORTED',
      source: 'BIOMETRIC_ADAPTER',
      details: { deviceCode: device.deviceCode, vendor: device.vendor, imported, duplicates, unmappedCount: unmappedRefs.length },
    });

    res.status(200).json({ ok: true, deviceCode: device.deviceCode, imported, duplicates, unmappedRefs });
  }),
);

// ───────────────────────── Authenticated Employee Self-Service & Admin Routes ─────────────────────────

employeePortalRouter.use(requireAuth);

/** Personal ESS Dashboard, Personalized Menu Registry, Permissions, Today's Punch & Notifications */
employeePortalRouter.get(
  '/me',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: false });
    const { company, employee, directReports, isSupervisor, isCompanyAdmin, actions, scope, member } = ctx;

    const todayStr = toPhnomPenhDateStr(new Date());
    const todayStart = new Date(`${todayStr}T00:00:00.000Z`);
    const monthStart = new Date(`${todayStr.slice(0, 7)}-01T00:00:00.000Z`);

    const [todaySummary, monthSummaries, activeShift, pendingOt, pendingLeave, recentPayslips, recentAudit, teamPendingOt, teamPendingLeave] =
      employee
        ? await Promise.all([
            prisma.attendanceDailySummary.findUnique({
              where: { companyId_employeeId_workDate: { companyId: company.id, employeeId: employee.id, workDate: todayStart } },
              include: { shift: { select: { code: true, name: true, startTime: true, endTime: true } } },
            }),
            prisma.attendanceDailySummary.findMany({
              where: { companyId: company.id, employeeId: employee.id, workDate: { gte: monthStart } },
              orderBy: { workDate: 'desc' },
              take: 31,
            }),
            prisma.employeeShiftAssignment.findFirst({
              where: { companyId: company.id, employeeId: employee.id, effectiveFrom: { lte: new Date() } },
              orderBy: { effectiveFrom: 'desc' },
              include: { shift: true },
            }),
            prisma.overtimeRequest.count({ where: { companyId: company.id, employeeId: employee.id, status: 'PENDING' } }),
            prisma.leaveRequest.count({ where: { companyId: company.id, employeeId: employee.id, status: 'PENDING' } }),
            prisma.payrollRunItem.findMany({
              where: {
                companyId: company.id,
                employeeId: employee.id,
                payrollRun: { status: { in: ['APPROVED', 'PAID', 'LOCKED'] } },
              },
              orderBy: [{ payrollRun: { periodKey: 'desc' } }, { payrollRun: { createdAt: 'desc' } }],
              take: 6,
              include: { payrollRun: { select: { id: true, runNumber: true, periodKey: true, status: true, paymentStatus: true, payDate: true } } },
            }),
            prisma.employeeAccessAuditEvent.findMany({
              where: { companyId: company.id, employeeId: employee.id },
              orderBy: { createdAt: 'desc' },
              take: 15,
            }),
            directReports.length > 0
              ? prisma.overtimeRequest.count({ where: { companyId: company.id, employeeId: { in: directReports.map((r) => r.id) }, status: 'PENDING' } })
              : Promise.resolve(0),
            directReports.length > 0
              ? prisma.leaveRequest.count({ where: { companyId: company.id, employeeId: { in: directReports.map((r) => r.id) }, status: 'PENDING' } })
              : Promise.resolve(0),
          ])
        : [null, [], null, 0, 0, [], [], 0, 0];

    const menuRegistry = [
      { key: 'dashboard', label: 'My Dashboard', labelKm: 'ផ្ទាំងព័ត៌មានខ្ញុំ', icon: 'space_dashboard', visible: true },
      { key: 'checkin', label: 'Check-in / Check-out & QR', labelKm: 'កត់ត្រាវត្តមាន & QR', icon: 'qr_code_scanner', visible: actions.has('attendance.check_in') || actions.has('attendance.check_out') },
      { key: 'attendance', label: 'My Attendance', labelKm: 'ប្រវត្តិវត្តមានខ្ញុំ', icon: 'schedule', visible: actions.has('attendance.view_own') },
      { key: 'schedule', label: 'My Schedule', labelKm: 'កាលវិភាគការងារ', icon: 'calendar_month', visible: actions.has('attendance.view_own') },
      { key: 'overtime', label: 'Overtime Requests', labelKm: 'សំណើថែមម៉ោង (OT)', icon: 'more_time', visible: actions.has('overtime.request') },
      { key: 'leave', label: 'Leave Requests', labelKm: 'សំណើច្បាប់ឈប់សម្រាក', icon: 'event_busy', visible: actions.has('leave.request') },
      { key: 'payslips', label: 'My Payslips', labelKm: 'បង្កាន់ដៃប្រាក់ខែខ្ញុំ', icon: 'description', visible: actions.has('payroll.view_own_payslip') },
      { key: 'team', label: 'Team Approvals', labelKm: 'អនុម័តក្រុមការងារ', icon: 'supervisor_account', visible: (isSupervisor || isCompanyAdmin) && (actions.has('attendance.view_team') || actions.has('overtime.approve_team') || actions.has('leave.approve_team')) },
      { key: 'notifications', label: 'My Notifications', labelKm: 'ការជូនដំណឹង', icon: 'notifications', visible: true },
      { key: 'profile', label: 'My Profile', labelKm: 'ប្រវត្តិរូបខ្ញុំ', icon: 'person', visible: true },
    ].filter((m) => m.visible);

    const qrPolicy = await prisma.company.findUnique({ where: { id: company.id }, select: { attendanceQrOnly: true } });
    const net = await workNetworkStatus(req, company.id);
    res.json({
      linked: Boolean(employee),
      /** Check in/out only by scanning the station QR; the plain button is refused. */
      attendanceQrOnly: Boolean(qrPolicy?.attendanceQrOnly),
      /** Check in/out only from the office WiFi, and whether this device is on it now. */
      attendanceWifiOnly: net.wifiOnly,
      onWorkNetwork: net.onWorkNetwork,
      workNetworkLabel: net.networkLabel,
      company: { id: company.id, name: company.displayName || company.name, role: company.role, seatClass: member?.seatClass ?? 'BUSINESS' },
      isCompanyAdmin,
      isSupervisor,
      directReportCount: directReports.length,
      scope,
      actions: [...actions],
      menus: menuRegistry,
      employee: employee
        ? {
            id: employee.id,
            employeeCode: employee.employeeCode,
            firstName: employee.firstName,
            lastName: employee.lastName,
            fullNameKm: employee.fullNameKm,
            email: employee.email,
            phone: employee.phone,
            department: employee.department,
            position: employee.position,
            branchId: employee.branchId,
            employmentType: employee.employmentType,
            hireDate: employee.hireDate,
            status: employee.status,
            bankName: employee.bankName,
            bankAccountLast4: employee.bankAccountLast4,
            annualLeaveBalance: employee.annualLeaveBalance,
            sickLeaveBalance: employee.sickLeaveBalance,
          }
        : null,
      todaySummary,
      activeShift: activeShift?.shift ?? null,
      monthStats: {
        daysWorked: monthSummaries.filter((s) => ['PRESENT', 'LATE', 'HOLIDAY_WORK'].includes(s.status)).length,
        lateCount: monthSummaries.filter((s) => s.lateMinutes > 0).length,
        approvedOtHours: r2(monthSummaries.reduce((s, x) => s + x.approvedOvertimeHrs, 0)),
        pendingOt,
        pendingLeave,
        teamPendingApprovals: teamPendingOt + teamPendingLeave,
      },
      recentPayslips: recentPayslips.map((it) => ({
        id: it.id,
        runId: it.payrollRun.id,
        runNumber: it.payrollRun.runNumber,
        periodKey: it.payrollRun.periodKey,
        status: it.payrollRun.status,
        paymentStatus: it.payrollRun.paymentStatus,
        payDate: it.payrollRun.payDate,
        grossSalaryUsd: dec(it.grossSalaryUsd),
        netSalaryUsd: dec(it.netSalaryUsd),
        taxOnSalaryUsd: dec(it.taxOnSalaryUsd),
        employeeNssfUsd: dec(it.employeeNssfUsd),
      })),
      notifications: recentAudit,
    });
  }),
);

// ───────────────────────── Self-Service Web Check-In / Check-Out & Attendance History ─────────────────────────

employeePortalRouter.post(
  '/check-in',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    assertEssAction(ctx, 'attendance.check_in');
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');
    await assertPlainCheckInAllowed(ctx.company.id);
    await assertOnWorkNetwork(req, ctx.company.id);
    await ensureWorkspaceAttendanceSetup(ctx.company.id);

    const body = parse(z.object({ notes: z.string().trim().max(240).optional(), deviceRef: z.string().trim().max(120).optional() }), req.body ?? {});
    const today = toPhnomPenhDateStr(new Date());
    const result = await recordAttendanceEvent({
      companyId: ctx.company.id,
      employeeId: ctx.employee!.id,
      branchId: ctx.employee!.branchId,
      eventType: 'CHECK_IN',
      source: 'WEB_SELF_SERVICE',
      deviceRef: body.deviceRef ?? 'WEB_PORTAL',
      idempotencyKey: `ess:checkin:${ctx.employee!.id}:${today}`,
      recordedById: req.user!.id,
      recordedByName: req.user!.name,
      notes: body.notes ?? null,
    });
    if (result.duplicate) {
      throw new HttpError(409, 'You have already checked in today.');
    }
    res.status(201).json(result);
  }),
);

employeePortalRouter.post(
  '/check-out',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    assertEssAction(ctx, 'attendance.check_out');
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');
    await assertPlainCheckInAllowed(ctx.company.id);
    await assertOnWorkNetwork(req, ctx.company.id);
    await ensureWorkspaceAttendanceSetup(ctx.company.id);

    const body = parse(z.object({ notes: z.string().trim().max(240).optional(), deviceRef: z.string().trim().max(120).optional() }), req.body ?? {});
    const today = toPhnomPenhDateStr(new Date());
    const todayStart = new Date(`${today}T00:00:00.000Z`);
    const existingSummary = await prisma.attendanceDailySummary.findUnique({
      where: { companyId_employeeId_workDate: { companyId: ctx.company.id, employeeId: ctx.employee!.id, workDate: todayStart } },
    });
    if (!existingSummary?.firstCheckIn) {
      throw new HttpError(409, 'Please check in before checking out.');
    }

    const result = await recordAttendanceEvent({
      companyId: ctx.company.id,
      employeeId: ctx.employee!.id,
      branchId: ctx.employee!.branchId,
      eventType: 'CHECK_OUT',
      source: 'WEB_SELF_SERVICE',
      deviceRef: body.deviceRef ?? 'WEB_PORTAL',
      idempotencyKey: `ess:checkout:${ctx.employee!.id}:${today}`,
      recordedById: req.user!.id,
      recordedByName: req.user!.name,
      notes: body.notes ?? null,
    });
    if (result.duplicate) {
      throw new HttpError(409, 'You have already checked out today.');
    }
    res.status(201).json(result);
  }),
);

employeePortalRouter.get(
  '/attendance',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    assertEssAction(ctx, 'attendance.view_own');
    const [summaries, events, shifts, corrections] = await Promise.all([
      prisma.attendanceDailySummary.findMany({
        where: { companyId: ctx.company.id, employeeId: ctx.employee!.id },
        orderBy: { workDate: 'desc' },
        take: 60,
        include: { shift: { select: { code: true, name: true, startTime: true, endTime: true } } },
      }),
      prisma.attendanceEvent.findMany({
        where: { companyId: ctx.company.id, employeeId: ctx.employee!.id },
        orderBy: { serverTimestamp: 'desc' },
        take: 60,
      }),
      prisma.employeeShiftAssignment.findMany({
        where: { companyId: ctx.company.id, employeeId: ctx.employee!.id },
        orderBy: { effectiveFrom: 'desc' },
        include: { shift: true },
        take: 10,
      }),
      prisma.attendanceException.findMany({
        where: { companyId: ctx.company.id, employeeId: ctx.employee!.id },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
    ]);
    res.json({ summaries, events, shifts, corrections });
  }),
);

employeePortalRouter.post(
  '/corrections',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    assertEssAction(ctx, 'attendance.request_correction');
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');
    const body = parse(
      z.object({
        workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        exceptionType: z.enum(['MISSING_CHECKIN', 'MISSING_CHECKOUT', 'LATE_EXPLANATION', 'EARLY_DEPARTURE', 'MANUAL_CORRECTION']).default('MISSING_CHECKOUT'),
        requestedTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
        reason: z.string().trim().min(4).max(300),
      }),
      req.body,
    );
    const parsedTime = body.requestedTime ? phnomPenhLocalToUtc(body.workDate, body.requestedTime) : null;
    const exc = await prisma.attendanceException.create({
      data: {
        companyId: ctx.company.id,
        employeeId: ctx.employee!.id,
        workDate: new Date(`${body.workDate}T00:00:00.000Z`),
        exceptionType: body.exceptionType,
        requestedCheckIn: body.exceptionType === 'MISSING_CHECKIN' ? parsedTime : null,
        requestedCheckOut: body.exceptionType !== 'MISSING_CHECKIN' ? parsedTime : null,
        reason: body.reason,
        submittedById: req.user!.id,
        submittedByName: req.user!.name,
        status: 'PENDING',
      },
    });
    res.status(201).json({ correction: exc });
  }),
);

// ───────────────────────── Rotating QR Attendance Scanning (Authenticated Employee) ─────────────────────────

employeePortalRouter.post(
  '/qr/scan',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');
    await assertOnWorkNetwork(req, ctx.company.id);
    await ensureWorkspaceAttendanceSetup(ctx.company.id);

    const body = parse(
      z.object({
        qrToken: z.string().trim().min(10).max(300),
        eventType: z.enum(['CHECK_IN', 'CHECK_OUT']).optional(),
      }),
      req.body,
    );

    const sessionId = body.qrToken.split('.')[0];
    // Any other QR (a website, a product, a table) is not an attendance code; never send it to the database as an id.
    if (!UUID_SHAPE.test(sessionId) || body.qrToken.split('.').length !== 5) {
      throw new HttpError(400, 'This is not an attendance QR code. Scan the QR on the attendance screen at the door.', {
        code: 'NOT_ATTENDANCE_QR',
        messageKm: 'នេះមិនមែនជា QR វត្តមានទេ។ សូមស្កេន QR នៅលើអេក្រង់វត្តមាន។',
      });
    }
    const session = await prisma.attendanceQrSession.findFirst({ where: { id: sessionId } });
    if (!session || !session.isActive) {
      throw new HttpError(400, 'QR attendance station is inactive or not found.');
    }
    if (session.expiresAt && session.expiresAt.getTime() < Date.now()) {
      throw new HttpError(400, 'QR attendance session has expired.');
    }

    const check = verifyQrTokenSignature(session, body.qrToken);
    if (!check.valid || session.companyId !== ctx.company.id) {
      await writeEssAudit({
        companyId: ctx.company.id,
        employeeId: ctx.employee!.id,
        userId: req.user!.id,
        action: 'QR_SCAN_REJECTED',
        source: 'QR_ADAPTER',
        details: { reason: check.reason ?? 'Cross-company QR code' },
      });
      throw new HttpError(session.companyId !== ctx.company.id ? 403 : 400, check.reason ?? 'Invalid QR token');
    }

    // Determine CHECK_IN vs CHECK_OUT state automatically if omitted
    const today = toPhnomPenhDateStr(new Date());
    const todayStart = new Date(`${today}T00:00:00.000Z`);
    const summary = await prisma.attendanceDailySummary.findUnique({
      where: { companyId_employeeId_workDate: { companyId: ctx.company.id, employeeId: ctx.employee!.id, workDate: todayStart } },
    });
    // Once checked in, every later scan is a check-out: scanning again after leaving moves the check-out time later
    // (first in and last out count), instead of failing as a second check-in.
    const eventType: 'CHECK_IN' | 'CHECK_OUT' = body.eventType ?? (summary?.firstCheckIn ? 'CHECK_OUT' : 'CHECK_IN');
    assertEssAction(ctx, eventType === 'CHECK_IN' ? 'attendance.check_in' : 'attendance.check_out');
    const hhmm = (d: Date) => d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Phnom_Penh', hour: '2-digit', minute: '2-digit' });
    if (eventType === 'CHECK_IN' && summary?.firstCheckIn) {
      throw new HttpError(409, `You already checked in today at ${hhmm(summary.firstCheckIn)}.`, {
        code: 'ALREADY_CHECKED_IN',
        messageKm: `អ្នកបានចុះវត្តមានចូលរួចហើយនៅម៉ោង ${hhmm(summary.firstCheckIn)}។`,
      });
    }
    if (eventType === 'CHECK_OUT') {
      if (!summary?.firstCheckIn) {
        throw new HttpError(409, 'Check in first: you have not checked in today.', { code: 'NOT_CHECKED_IN', messageKm: 'សូមចុះវត្តមានចូលជាមុនសិន។' });
      }
      // A second scan straight after the first (camera read twice, or tapped again) must not check the person out.
      const last = summary.lastCheckOut && summary.lastCheckOut > summary.firstCheckIn ? summary.lastCheckOut : summary.firstCheckIn;
      if (Date.now() - last.getTime() < 2 * 60 * 1000) {
        throw new HttpError(409, `Already recorded at ${hhmm(last)}. Scan again after 2 minutes to check out.`, {
          code: 'SCAN_TOO_SOON',
          messageKm: `បានកត់ត្រារួចនៅម៉ោង ${hhmm(last)}។ សូមស្កេនម្តងទៀតក្រោយ ២ នាទីដើម្បីចុះវត្តមានចេញ។`,
        });
      }
    }

    // Replay protection: one check-in per day; a check-out once per QR code (a newer code is needed to move it later).
    const idempotencyKey =
      eventType === 'CHECK_IN'
        ? `qr:${session.id}:${today}:${ctx.employee!.id}:CHECK_IN`
        : `qr:${session.id}:${today}:${ctx.employee!.id}:CHECK_OUT:${check.slot}`;
    const result = await recordAttendanceEvent({
      companyId: ctx.company.id,
      employeeId: ctx.employee!.id,
      branchId: session.branchId ?? ctx.employee!.branchId,
      eventType,
      source: 'QR_ADAPTER',
      deviceRef: `QR:${session.label}`,
      idempotencyKey,
      recordedById: req.user!.id,
      recordedByName: req.user!.name,
      notes: `Verified rotating QR scan (slot ${check.slot})`,
    });

    if (result.duplicate) {
      await writeEssAudit({
        companyId: ctx.company.id,
        employeeId: ctx.employee!.id,
        userId: req.user!.id,
        action: 'QR_SCAN_REPLAY_BLOCKED',
        source: 'QR_ADAPTER',
        details: { sessionId: session.id, eventType, slot: check.slot },
      });
      throw new HttpError(409, eventType === 'CHECK_IN' ? 'You already checked in today.' : 'This code was already used. Wait for the next code on the screen and scan again.', {
        code: 'QR_ALREADY_USED',
        messageKm: eventType === 'CHECK_IN' ? 'អ្នកបានចុះវត្តមានចូលរួចហើយថ្ងៃនេះ។' : 'កូដនេះបានប្រើរួចហើយ។ សូមរង់ចាំកូដថ្មីលើអេក្រង់ ហើយស្កេនម្តងទៀត។',
      });
    }

    await writeEssAudit({
      companyId: ctx.company.id,
      employeeId: ctx.employee!.id,
      userId: req.user!.id,
      action: `QR_SCAN_${eventType}`,
      source: 'QR_ADAPTER',
      details: { sessionId: session.id, label: session.label, slot: check.slot },
    });

    // updatedCheckOut: this scan moved an earlier check-out later (the person left after scanning out once).
    res.status(201).json({ ok: true, eventType, updatedCheckOut: eventType === 'CHECK_OUT' && Boolean(summary?.lastCheckOut), ...result });
  }),
);

// ───────────────────────── Self-Service Overtime, Leave & Profile ─────────────────────────

employeePortalRouter.get(
  '/requests',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    const [overtimeRequests, leaveRequests] = await Promise.all([
      prisma.overtimeRequest.findMany({ where: { companyId: ctx.company.id, employeeId: ctx.employee!.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.leaveRequest.findMany({ where: { companyId: ctx.company.id, employeeId: ctx.employee!.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
    ]);
    res.json({
      overtimeRequests,
      leaveRequests,
      leaveBalances: {
        annualLeaveBalance: ctx.employee!.annualLeaveBalance,
        sickLeaveBalance: ctx.employee!.sickLeaveBalance,
      },
    });
  }),
);

employeePortalRouter.post(
  '/overtime',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    assertEssAction(ctx, 'overtime.request');
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');

    const body = parse(
      z.object({
        workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        requestedHours: z.number().min(0.5).max(16),
        classification: z.enum(['NORMAL_OT', 'NIGHT_OT', 'REST_DAY_OT', 'HOLIDAY_OT']).default('NORMAL_OT'),
        reason: z.string().trim().min(3).max(300),
      }),
      req.body,
    );
    const mult = body.classification === 'NORMAL_OT' ? 1.5 : 2.0;
    const ot = await prisma.overtimeRequest.create({
      data: {
        companyId: ctx.company.id,
        employeeId: ctx.employee!.id,
        workDate: new Date(`${body.workDate}T00:00:00.000Z`),
        requestedHours: body.requestedHours,
        classification: body.classification,
        multiplier: mult,
        reason: body.reason,
        submittedById: req.user!.id,
        status: 'PENDING',
      },
    });
    res.status(201).json({ overtimeRequest: ot });
  }),
);

employeePortalRouter.post(
  '/leave',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    assertEssAction(ctx, 'leave.request');
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');

    const body = parse(
      z.object({
        leaveType: z.enum(['ANNUAL', 'SICK', 'SPECIAL', 'MATERNITY', 'UNPAID']).default('ANNUAL'),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        days: z.number().min(0.5).max(90),
        reason: z.string().trim().min(2).max(300),
      }),
      req.body,
    );
    if (body.leaveType === 'ANNUAL' && body.days > ctx.employee!.annualLeaveBalance) {
      throw new HttpError(422, `Insufficient annual leave balance (${ctx.employee!.annualLeaveBalance} days remaining).`);
    }
    const lv = await prisma.leaveRequest.create({
      data: {
        companyId: ctx.company.id,
        employeeId: ctx.employee!.id,
        leaveType: body.leaveType,
        startDate: new Date(`${body.startDate}T00:00:00.000Z`),
        endDate: new Date(`${body.endDate}T00:00:00.000Z`),
        days: body.days,
        reason: body.reason,
        status: 'PENDING',
      },
    });
    res.status(201).json({ leaveRequest: lv });
  }),
);

employeePortalRouter.patch(
  '/profile',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    const body = parse(
      z.object({
        phone: z.string().trim().max(40).optional().nullable(),
        fullNameKm: z.string().trim().max(120).optional().nullable(),
      }),
      req.body,
    );
    const updated = await prisma.employee.update({
      where: { id: ctx.employee!.id },
      data: {
        ...(body.phone !== undefined ? { phone: body.phone } : {}),
        ...(body.fullNameKm !== undefined ? { fullNameKm: body.fullNameKm } : {}),
      },
      select: { id: true, employeeCode: true, firstName: true, lastName: true, fullNameKm: true, phone: true, email: true, department: true, position: true },
    });
    res.json({ employee: updated });
  }),
);

// ───────────────────────── Own Approved Payslips & Server-Protected PDF Download ─────────────────────────

employeePortalRouter.get(
  '/payslips',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    assertEssAction(ctx, 'payroll.view_own_payslip');
    const items = await prisma.payrollRunItem.findMany({
      where: {
        companyId: ctx.company.id,
        employeeId: ctx.employee!.id,
        payrollRun: { status: { in: ['APPROVED', 'PAID', 'LOCKED'] } },
      },
      orderBy: [{ payrollRun: { periodKey: 'desc' } }, { payrollRun: { createdAt: 'desc' } }],
      include: { payrollRun: { select: { id: true, runNumber: true, periodKey: true, status: true, paymentStatus: true, payDate: true, exchangeRateKhr: true } } },
    });
    const hire = ctx.employee!.hireDate;
    res.json({
      items: items.map((it) => ({
        id: it.id,
        runId: it.payrollRun.id,
        runNumber: it.payrollRun.runNumber,
        periodKey: it.payrollRun.periodKey,
        status: it.payrollRun.status,
        paymentStatus: it.payrollRun.paymentStatus,
        payDate: it.payrollRun.payDate,
        baseSalaryUsd: dec(it.baseSalaryUsd),
        /** Base pay for the days actually employed in the period (less than base when joining or leaving mid-month). */
        proratedBaseUsd: dec(it.proratedBaseUsd),
        joinedInPeriod: hire && hire.toISOString().slice(0, 7) === it.payrollRun.periodKey ? hire.toISOString().slice(0, 10) : null,
        allowancesUsd: dec(it.allowancesUsd),
        overtimeUsd: dec(it.overtimeUsd),
        bonusUsd: dec(it.bonusUsd),
        commissionUsd: dec(it.commissionUsd),
        reimbursementsUsd: dec(it.reimbursementsUsd),
        grossSalaryUsd: dec(it.grossSalaryUsd),
        unpaidLeaveDeductionUsd: dec(it.unpaidLeaveDeductionUsd),
        otherDeductionsUsd: dec(it.otherDeductionsUsd),
        taxOnSalaryUsd: dec(it.taxOnSalaryUsd),
        employeeNssfUsd: dec(it.employeeNssfUsd),
        netSalaryUsd: dec(it.netSalaryUsd),
        exchangeRateKhr: it.payrollRun.exchangeRateKhr,
        /** This person's own pay-out (the run may be paid in parts). */
        itemPaymentStatus: it.paymentStatus,
        paidAmountUsd: dec(it.paidAmountUsd),
        paidAt: it.paidAt,
      })),
      /** More than one run in the same month (e.g. a correction run): each one is its own payslip. */
      periodsWithSeveralRuns: [...new Set(items.map((x) => x.payrollRun.periodKey).filter((k, i, a) => a.indexOf(k) !== i))],
    });
  }),
);

employeePortalRouter.get(
  '/payslips/:runItemId/pdf',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    assertEssAction(ctx, 'payroll.view_own_payslip');

    const item = await prisma.payrollRunItem.findFirst({
      where: { id: req.params.runItemId, companyId: ctx.company.id },
      include: { payrollRun: { select: { id: true, status: true, periodKey: true } } },
    });
    if (!item || item.employeeId !== ctx.employee!.id || !['APPROVED', 'PAID', 'LOCKED'].includes(item.payrollRun.status)) {
      await writeEssAudit({
        companyId: ctx.company.id,
        employeeId: ctx.employee!.id,
        userId: req.user!.id,
        action: 'PAYSLIP_ACCESS_DENIED',
        details: { attemptedRunItemId: req.params.runItemId },
      });
      throw forbidden('You are only authorized to download your own approved payslips.');
    }

    const rawStyle = typeof req.query.style === 'string' ? req.query.style : 'modern';
    const style = (['modern', 'classic', 'corporate', 'minimal'].includes(rawStyle) ? rawStyle : 'modern') as DocumentReportStyle;
    const pdf = await renderPayslipPdf(ctx.company.id, item.payrollRun.id, item.id, style);

    await writeEssAudit({
      companyId: ctx.company.id,
      employeeId: ctx.employee!.id,
      userId: req.user!.id,
      action: 'PAYSLIP_DOWNLOADED',
      details: { runItemId: item.id, periodKey: item.payrollRun.periodKey },
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="payslip-${ctx.employee!.employeeCode}-${item.payrollRun.periodKey}.pdf"`);
    res.send(pdf);
  }),
);

// ───────────────────────── Supervisor Team-Only View & Approvals ─────────────────────────

employeePortalRouter.get(
  '/team',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: false });
    if (!ctx.isCompanyAdmin) {
      assertEssAction(ctx, 'attendance.view_team');
    }
    const teamIds = ctx.isCompanyAdmin
      ? (await prisma.employee.findMany({ where: { companyId: ctx.company.id, status: { in: ['ACTIVE', 'ON_LEAVE'] } }, select: { id: true } })).map((e) => e.id)
      : ctx.directReports.map((r) => r.id);

    const [members, overtimeRequests, leaveRequests, corrections, recentAttendance] =
      teamIds.length > 0
        ? await Promise.all([
            prisma.employee.findMany({
              where: { companyId: ctx.company.id, id: { in: teamIds } },
              select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true, position: true, status: true },
              orderBy: { employeeCode: 'asc' },
            }),
            prisma.overtimeRequest.findMany({
              where: { companyId: ctx.company.id, employeeId: { in: teamIds } },
              orderBy: { createdAt: 'desc' },
              take: 50,
              include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true } } },
            }),
            prisma.leaveRequest.findMany({
              where: { companyId: ctx.company.id, employeeId: { in: teamIds } },
              orderBy: { createdAt: 'desc' },
              take: 50,
              include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true } } },
            }),
            prisma.attendanceException.findMany({
              where: { companyId: ctx.company.id, employeeId: { in: teamIds } },
              orderBy: { createdAt: 'desc' },
              take: 50,
              include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true } } },
            }),
            prisma.attendanceDailySummary.findMany({
              where: { companyId: ctx.company.id, employeeId: { in: teamIds } },
              orderBy: { workDate: 'desc' },
              take: 60,
              include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true } } },
            }),
          ])
        : [[], [], [], [], []];

    res.json({ scope: ctx.scope, members, overtimeRequests, leaveRequests, corrections, recentAttendance });
  }),
);

employeePortalRouter.post(
  '/team/overtime/:id/decide',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: false });
    if (!ctx.isCompanyAdmin) assertEssAction(ctx, 'overtime.approve_team');
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');

    const ot = await prisma.overtimeRequest.findFirst({ where: { id: req.params.id, companyId: ctx.company.id } });
    if (!ot) throw notFound('Overtime request');

    // Enforce team-only scope for supervisors
    if (!ctx.isCompanyAdmin) {
      const allowedIds = new Set(ctx.directReports.map((r) => r.id));
      if (!allowedIds.has(ot.employeeId)) {
        throw forbidden('Supervisors can only approve overtime requests for their own assigned direct reports.');
      }
    }

    const body = parse(z.object({ decision: z.enum(['APPROVE', 'REJECT']), approvedHours: z.number().min(0).max(16).optional() }), req.body);
    const approvedHours = body.decision === 'APPROVE' ? (body.approvedHours ?? ot.requestedHours) : 0;
    if (ot.status === 'HR_VERIFIED' || ot.status === 'REJECTED') {
      throw new HttpError(409, `This overtime request was already ${ot.status === 'REJECTED' ? 'rejected' : 'approved'}.`);
    }
    const claimed = await prisma.overtimeRequest.updateMany({
      where: { id: ot.id, companyId: ctx.company.id, status: { in: ['PENDING', 'SUPERVISOR_APPROVED'] } },
      data: {
        status: body.decision === 'APPROVE' ? 'HR_VERIFIED' : 'REJECTED',
        approvedHours,
        approvedById: req.user!.id,
        approvedByName: req.user!.name,
        ...(body.decision === 'APPROVE' ? { verifiedById: req.user!.id, verifiedByName: req.user!.name } : {}),
      },
    });
    if (claimed.count === 0) throw new HttpError(409, 'This overtime request was already decided.');
    const updated = await prisma.overtimeRequest.findUniqueOrThrow({ where: { id: ot.id } });

    if (body.decision === 'APPROVE') {
      await recalculateDailySummary(ctx.company.id, ot.employeeId, ot.workDate.toISOString().slice(0, 10)).catch(() => {});
    }
    res.json({ overtimeRequest: updated });
  }),
);

employeePortalRouter.post(
  '/team/leave/:id/decide',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: false });
    if (!ctx.isCompanyAdmin) assertEssAction(ctx, 'leave.approve_team');
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');

    const lv = await prisma.leaveRequest.findFirst({ where: { id: req.params.id, companyId: ctx.company.id } });
    if (!lv) throw notFound('Leave request');

    if (!ctx.isCompanyAdmin) {
      const allowedIds = new Set(ctx.directReports.map((r) => r.id));
      if (!allowedIds.has(lv.employeeId)) {
        throw forbidden('Supervisors can only approve leave requests for their own assigned direct reports.');
      }
    }

    const body = parse(z.object({ decision: z.enum(['APPROVE', 'REJECT']) }), req.body);
    // Decide only while still PENDING, in one step: a double tap or two managers at once must not
    // deduct the annual leave balance twice.
    const updated = await prisma.$transaction(async (tx) => {
      const claimed = await tx.leaveRequest.updateMany({
        where: { id: lv.id, companyId: ctx.company.id, status: 'PENDING' },
        data: {
          status: body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
          approvedById: req.user!.id,
          approvedByName: req.user!.name,
          approvedAt: new Date(),
        },
      });
      if (claimed.count === 0) throw new HttpError(409, `This leave request was already ${lv.status.toLowerCase()}.`);
      // Same rule as the web HR page: approving annual or sick leave takes the days off that balance.
      if (body.decision === 'APPROVE' && (lv.leaveType === 'ANNUAL' || lv.leaveType === 'SICK')) {
        await tx.employee.update({
          where: { id: lv.employeeId },
          data: lv.leaveType === 'ANNUAL' ? { annualLeaveBalance: { decrement: lv.days } } : { sickLeaveBalance: { decrement: lv.days } },
        });
      }
      return tx.leaveRequest.findUniqueOrThrow({ where: { id: lv.id } });
    });
    res.json({ leaveRequest: updated });
  }),
);

// ───────────────────────── Expense claims, leave balance & team leave calendar ─────────────────────────

const CLAIM_CATEGORIES = ['TRAVEL', 'FUEL', 'MEALS', 'SUPPLIES', 'PHONE', 'OTHER'] as const;
const claimEmployeeSelect = { id: true, employeeCode: true, firstName: true, lastName: true, fullNameKm: true, department: true } as const;

type ClaimRow = P.ExpenseClaimGetPayload<{ include: { employee: { select: typeof claimEmployeeSelect } } }>;

/** "Paid with salary" once the payroll run that holds the reimbursement is applied. */
async function claimsJson(companyId: string, rows: ClaimRow[]) {
  const adjIds = rows.map((c) => c.payrollAdjustmentId).filter((x): x is string => !!x);
  const adjs = adjIds.length
    ? await prisma.payrollAdjustment.findMany({ where: { companyId, id: { in: adjIds } }, select: { id: true, status: true, payrollRunId: true } })
    : [];
  const byId = new Map(adjs.map((a) => [a.id, a]));
  return rows.map((c) => {
    const adj = c.payrollAdjustmentId ? byId.get(c.payrollAdjustmentId) : undefined;
    return {
      ...c,
      amountUsd: Number(c.amountUsd),
      employeeName: c.employee ? `${c.employee.firstName} ${c.employee.lastName}`.trim() : null,
      inPayroll: adj ? adj.status === 'APPLIED' : false,
    };
  });
}

/** Reimbursements go into this month's payroll unless this month's payroll is already past draft. */
async function reimbursementPeriod(companyId: string) {
  const today = toPhnomPenhDateStr(new Date());
  const thisMonth = today.slice(0, 7);
  const run = await prisma.payrollRun.findFirst({
    where: { companyId, periodKey: thisMonth, status: { notIn: ['DRAFT', 'REVERSED', 'VOIDED', 'CANCELLED'] } },
    select: { id: true },
  });
  if (!run) return thisMonth;
  const [y, m] = thisMonth.split('-').map(Number);
  const next = new Date(Date.UTC(y, m, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;
}

employeePortalRouter.get(
  '/expense-claims',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    const rows = await prisma.expenseClaim.findMany({
      where: { companyId: ctx.company.id, employeeId: ctx.employee!.id },
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: { employee: { select: claimEmployeeSelect } },
    });
    const items = await claimsJson(ctx.company.id, rows);
    const sum = (st: string[]) => Math.round(items.filter((c) => st.includes(c.status)).reduce((s, c) => s + c.amountUsd, 0) * 100) / 100;
    res.json({
      canClaim: ctx.actions.has('expense.claim'),
      categories: CLAIM_CATEGORIES,
      totals: { waiting: sum(['PENDING']), approved: sum(['APPROVED']), paid: sum(['PAID']) },
      items,
    });
  }),
);

employeePortalRouter.post(
  '/expense-claims',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    assertEssAction(ctx, 'expense.claim');
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');
    const body = parse(
      z.object({
        expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        category: z.enum(CLAIM_CATEGORIES).default('OTHER'),
        merchant: z.string().trim().max(160).optional().nullable(),
        description: z.string().trim().min(2, 'Say what it was for').max(500),
        amountUsd: z.number().positive().max(100_000),
        receiptUrl: z.string().max(300).optional().nullable(),
      }),
      req.body,
    );
    const receiptUrl = await checkReceiptUrl(ctx.company.id, body.receiptUrl);
    const claim = await prisma.expenseClaim.create({
      data: {
        companyId: ctx.company.id,
        employeeId: ctx.employee!.id,
        expenseDate: new Date(`${body.expenseDate}T00:00:00.000Z`),
        category: body.category,
        merchant: body.merchant ?? null,
        description: body.description,
        amountUsd: Math.round(body.amountUsd * 100) / 100,
        receiptUrl,
      },
    });
    await writeEssAudit({ companyId: ctx.company.id, employeeId: ctx.employee!.id, userId: req.user!.id, action: 'EXPENSE_CLAIM_SUBMITTED', details: { claimId: claim.id, amountUsd: body.amountUsd } });
    res.status(201).json({ claim: { ...claim, amountUsd: Number(claim.amountUsd) } });
  }),
);

employeePortalRouter.delete(
  '/expense-claims/:id',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    const gone = await prisma.expenseClaim.deleteMany({ where: { id: req.params.id, companyId: ctx.company.id, employeeId: ctx.employee!.id, status: 'PENDING' } });
    if (gone.count === 0) throw new HttpError(409, 'Only your own claim that is still waiting can be withdrawn.');
    res.json({ ok: true });
  }),
);

employeePortalRouter.get(
  '/team/expense-claims',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: false });
    if (!ctx.isCompanyAdmin) assertEssAction(ctx, 'expense.approve_team');
    const status = typeof req.query.status === 'string' && ['PENDING', 'APPROVED', 'REJECTED', 'PAID'].includes(req.query.status) ? req.query.status : undefined;
    const where: P.ExpenseClaimWhereInput = { companyId: ctx.company.id, ...(status ? { status } : {}) };
    if (!ctx.isCompanyAdmin) where.employeeId = { in: ctx.directReports.map((r) => r.id) };
    const [rows, waiting] = await Promise.all([
      prisma.expenseClaim.findMany({ where, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 100, include: { employee: { select: claimEmployeeSelect } } }),
      prisma.expenseClaim.aggregate({ where: { ...where, status: 'PENDING' }, _count: true, _sum: { amountUsd: true } }),
    ]);
    res.json({
      items: await claimsJson(ctx.company.id, rows),
      waiting: { count: waiting._count, amountUsd: Number(waiting._sum.amountUsd ?? 0) },
      nextPayrollPeriod: await reimbursementPeriod(ctx.company.id),
    });
  }),
);

employeePortalRouter.post(
  '/team/expense-claims/:id/decide',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: false });
    if (!ctx.isCompanyAdmin) assertEssAction(ctx, 'expense.approve_team');
    await assertModuleEntitlement(ctx.company.id, 'payroll_hr', 'WRITE');
    const body = parse(
      z.object({
        decision: z.enum(['APPROVE', 'REJECT']),
        payVia: z.enum(['PAYROLL', 'CASH']).default('PAYROLL'),
        reason: z.string().trim().max(300).optional().nullable(),
      }),
      req.body,
    );
    const claim = await prisma.expenseClaim.findFirst({ where: { id: req.params.id, companyId: ctx.company.id } });
    if (!claim) throw notFound('Expense claim');
    if (!ctx.isCompanyAdmin && !ctx.directReports.some((r) => r.id === claim.employeeId)) {
      throw forbidden('You can only decide claims of your own team.');
    }
    if (ctx.employee && claim.employeeId === ctx.employee.id) throw forbidden('Someone else must approve your own claim.');
    if (body.decision === 'REJECT' && !body.reason) throw new HttpError(422, 'Give a short reason so the employee knows why.');

    const now = new Date();
    const actor = { id: req.user!.id, name: req.user!.name };
    // Decide only while still waiting, in one step: two taps or two managers must not pay twice.
    const claimed = await prisma.expenseClaim.updateMany({
      where: { id: claim.id, companyId: ctx.company.id, status: 'PENDING' },
      data:
        body.decision === 'REJECT'
          ? { status: 'REJECTED', decidedById: actor.id, decidedByName: actor.name, decidedAt: now, rejectReason: body.reason ?? null }
          : body.payVia === 'CASH'
            ? { status: 'PAID', payVia: 'CASH', paidAt: now, decidedById: actor.id, decidedByName: actor.name, decidedAt: now }
            : { status: 'APPROVED', payVia: 'PAYROLL', decidedById: actor.id, decidedByName: actor.name, decidedAt: now },
    });
    if (claimed.count === 0) throw new HttpError(409, 'This claim was already decided.');

    let booked = false;
    let periodKey: string | null = null;
    if (body.decision === 'APPROVE' && body.payVia === 'PAYROLL') {
      periodKey = await reimbursementPeriod(ctx.company.id);
      const adj = await prisma.payrollAdjustment.create({
        data: {
          companyId: ctx.company.id,
          employeeId: claim.employeeId,
          periodKey,
          adjustmentType: 'REIMBURSEMENT',
          amountUsd: claim.amountUsd,
          isTaxable: false,
          sourceModule: 'MANUAL',
          sourceId: claim.id,
          status: 'APPROVED',
          idempotencyKey: `expense-claim:${claim.id}`,
          approvedByName: actor.name,
          notes: `Expense claim: ${claim.description ?? claim.category}`,
        },
      });
      await prisma.expenseClaim.update({ where: { id: claim.id }, data: { periodKey, payrollAdjustmentId: adj.id } });
      booked = true;
    } else if (body.decision === 'APPROVE') {
      // Paid from the cash box: book it when the company keeps its books here.
      const accounts = await prisma.chartOfAccount.count({ where: { companyId: ctx.company.id, code: { in: ['6400', '1010'] } } });
      if (accounts === 2) {
        const emp = await prisma.employee.findUnique({ where: { id: claim.employeeId }, select: { firstName: true, lastName: true } });
        const who = `${emp?.firstName ?? ''} ${emp?.lastName ?? ''}`.trim();
        const amount = Number(claim.amountUsd);
        try {
          await postJournalEntry({
            companyId: ctx.company.id,
            journalCode: 'CSH',
            entryDate: now,
            description: `Expense claim paid in cash — ${who}`,
            reference: `CLAIM-${claim.id.slice(0, 8)}`,
            sourceType: 'EXPENSE_CLAIM',
            sourceId: claim.id,
            idempotencyKey: `acct:claim:${claim.id}`,
            actorId: actor.id,
            actorName: actor.name,
            lines: [
              { accountCode: '6400', debit: amount, credit: 0, description: `${claim.category} — ${claim.description ?? ''}`.slice(0, 200), partnerType: 'EMPLOYEE', partnerName: who },
              { accountCode: '1010', debit: 0, credit: amount, description: `Cash paid to ${who}`, partnerType: 'EMPLOYEE', partnerName: who },
            ],
          });
          booked = true;
        } catch {
          booked = false;
        }
      }
    }
    await writeEssAudit({
      companyId: ctx.company.id,
      employeeId: claim.employeeId,
      userId: actor.id,
      action: body.decision === 'APPROVE' ? 'EXPENSE_CLAIM_APPROVED' : 'EXPENSE_CLAIM_REJECTED',
      details: { claimId: claim.id, payVia: body.payVia, periodKey, booked },
    });
    const fresh = await prisma.expenseClaim.findUniqueOrThrow({ where: { id: claim.id }, include: { employee: { select: claimEmployeeSelect } } });
    res.json({ claim: (await claimsJson(ctx.company.id, [fresh]))[0], booked, periodKey });
  }),
);

/** Days left and used this year, per leave type. Annual comes from the employee balance (approvals deduct it). */
employeePortalRouter.get(
  '/leave-balance',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: true });
    const year = toPhnomPenhDateStr(new Date()).slice(0, 4);
    const [used, policies] = await Promise.all([
      prisma.leaveRequest.groupBy({
        by: ['leaveType', 'status'],
        where: { companyId: ctx.company.id, employeeId: ctx.employee!.id, startDate: { gte: new Date(`${year}-01-01T00:00:00.000Z`), lt: new Date(`${Number(year) + 1}-01-01T00:00:00.000Z`) } },
        _sum: { days: true },
      }),
      prisma.hrLeavePolicy.findMany({ where: { companyId: ctx.company.id, isActive: true }, select: { leaveType: true, annualEntitlementDays: true } }),
    ]);
    const daysOf = (type: string, status: string) => used.find((u) => u.leaveType === type && u.status === status)?._sum.days ?? 0;
    const entitlement = (type: string, fallback: number) => policies.find((p) => p.leaveType === type)?.annualEntitlementDays ?? fallback;
    res.json({
      year,
      types: [
        { type: 'ANNUAL', left: ctx.employee!.annualLeaveBalance, entitlement: entitlement('ANNUAL', 18), used: daysOf('ANNUAL', 'APPROVED'), pending: daysOf('ANNUAL', 'PENDING') },
        { type: 'SICK', left: ctx.employee!.sickLeaveBalance, entitlement: entitlement('SICK', 7), used: daysOf('SICK', 'APPROVED'), pending: daysOf('SICK', 'PENDING') },
        ...(['SPECIAL', 'MATERNITY', 'UNPAID'] as const)
          .map((t) => ({ type: t, left: null as number | null, entitlement: null as number | null, used: daysOf(t, 'APPROVED'), pending: daysOf(t, 'PENDING') }))
          .filter((x) => x.used > 0 || x.pending > 0),
      ],
    });
  }),
);

/** Who is off (approved) or asking to be off (waiting) in a month, for the manager's team. */
employeePortalRouter.get(
  '/team/leave-calendar',
  ah(async (req, res) => {
    const ctx = await resolveEmployeeContext(req, { requireLinkedEmployee: false });
    if (!ctx.isCompanyAdmin) assertEssAction(ctx, 'attendance.view_team');
    const month = typeof req.query.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month) ? req.query.month : toPhnomPenhDateStr(new Date()).slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const from = new Date(Date.UTC(y, m - 1, 1));
    const to = new Date(Date.UTC(y, m, 1));
    const where: P.LeaveRequestWhereInput = {
      companyId: ctx.company.id,
      status: { in: ['APPROVED', 'PENDING'] },
      startDate: { lt: to },
      endDate: { gte: from },
    };
    if (!ctx.isCompanyAdmin) where.employeeId = { in: ctx.directReports.map((r) => r.id) };
    const rows = await prisma.leaveRequest.findMany({
      where,
      orderBy: { startDate: 'asc' },
      take: 300,
      include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true } } },
    });
    const todayStr = toPhnomPenhDateStr(new Date());
    const today = new Date(`${todayStr}T00:00:00.000Z`);
    res.json({
      month,
      today: todayStr,
      offToday: rows.filter((r) => r.status === 'APPROVED' && r.startDate <= today && r.endDate >= today).length,
      items: rows.map((r) => ({
        id: r.id,
        employeeId: r.employeeId,
        employeeName: `${r.employee.firstName} ${r.employee.lastName}`.trim(),
        department: r.employee.department,
        leaveType: r.leaveType,
        status: r.status,
        startDate: r.startDate.toISOString().slice(0, 10),
        endDate: r.endDate.toISOString().slice(0, 10),
        days: r.days,
        reason: r.reason,
      })),
    });
  }),
);

// ───────────────────────── Admin Endpoints: Employee Account Linking, Offboarding, QR Stations & Biometric Devices ─────────────────────────

employeePortalRouter.get(
  '/admin/overview',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const [links, qrSessions, devices, recentAudits] = await Promise.all([
      prisma.employeeUserLink.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' } }),
      prisma.attendanceQrSession.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' } }),
      prisma.attendanceDevice.findMany({
        where: { companyId: company!.id },
        orderBy: { createdAt: 'desc' },
        include: { mappings: true },
      }),
      prisma.employeeAccessAuditEvent.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' }, take: 30 }),
    ]);
    res.json({
      links,
      qrSessions: qrSessions.map(({ secretKey: _s, displayKey, ...rest }) => ({ ...rest, hasDisplayLink: Boolean(displayKey) })),
      devices: devices.map(({ apiSecretHash: _h, ...rest }) => rest),
      recentAudits,
    });
  }),
);

/** Link an existing AutoBooks user or issue an email activation link for an Employee (no plaintext admin-set passwords in HR records). */
employeePortalRouter.post(
  '/admin/employees/:employeeId/link',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    await assertCountLimit(company!.id, 'employee_seats');

    const emp = await prisma.employee.findFirst({ where: { id: req.params.employeeId, companyId: company!.id } });
    if (!emp) throw notFound('Employee');

    const existingLink = await prisma.employeeUserLink.findUnique({
      where: { companyId_employeeId: { companyId: company!.id, employeeId: emp.id } },
    });
    if (existingLink && existingLink.status === 'ACTIVE') {
      throw new HttpError(409, 'This employee already has an active AutoBooks user account linked in this company.');
    }

    const body = parse(
      z.object({
        mode: z.enum(['INVITE_ACTIVATION', 'LINK_EXISTING']).default('INVITE_ACTIVATION'),
        email: z.string().trim().email().transform((v) => v.toLowerCase()).optional(),
        role: z.enum(['MEMBER', 'VIEWER']).default('VIEWER'),
        actions: z.array(z.enum(ESS_ACTION_PERMISSIONS)).optional(),
      }),
      req.body ?? {},
    );

    const targetEmail = body.email ?? emp.email?.trim().toLowerCase();
    if (!targetEmail) throw new HttpError(400, 'An employee email address is required to link or invite an account.');

    if (targetEmail !== emp.email) {
      await prisma.employee.update({ where: { id: emp.id }, data: { email: targetEmail } });
    }

    if (body.mode === 'LINK_EXISTING') {
      const user = await prisma.user.findUnique({ where: { email: targetEmail } });
      if (!user) throw new HttpError(404, `No existing AutoBooks user found with email ${targetEmail}. Use INVITE_ACTIVATION instead.`);

      const userAlreadyLinked = await prisma.employeeUserLink.findFirst({
        where: { companyId: company!.id, userId: user.id, status: 'ACTIVE', employeeId: { not: emp.id } },
      });
      if (userAlreadyLinked) {
        throw new HttpError(409, 'This AutoBooks user is already linked to another employee in this company.');
      }

      const now = new Date();
      const link = await prisma.$transaction(async (tx) => {
        const l = await tx.employeeUserLink.upsert({
          where: { companyId_employeeId: { companyId: company!.id, employeeId: emp.id } },
          create: { companyId: company!.id, employeeId: emp.id, userId: user.id, status: 'ACTIVE', seatClass: 'EMPLOYEE_SELF_SERVICE', activatedAt: now, linkedById: req.user!.id },
          update: { userId: user.id, status: 'ACTIVE', activatedAt: now, linkedById: req.user!.id, offboardedAt: null },
        });
        await tx.employee.update({ where: { id: emp.id }, data: { userId: user.id } });
        await tx.companyMember.upsert({
          where: { companyId_userId: { companyId: company!.id, userId: user.id } },
          create: {
            companyId: company!.id,
            userId: user.id,
            role: body.role,
            seatClass: 'EMPLOYEE_SELF_SERVICE',
            status: 'ACTIVE',
            modulePermissions: { modules: { payroll_hr: 'NONE', accounting_finance: 'NONE', sales_commerce: 'NONE', bi_analytics: 'READ' } },
            ...(body.actions ? { actionPermissions: { actions: body.actions, scope: 'OWN' } } : {}),
          },
          update: { status: 'ACTIVE', ...(body.actions ? { actionPermissions: { actions: body.actions, scope: 'OWN' } } : {}) },
        });
        return l;
      });

      await writeEssAudit({ companyId: company!.id, employeeId: emp.id, userId: user.id, action: 'LINK_CREATED', source: 'ADMIN_LINK' });
      return res.status(201).json({ link, activated: true });
    }

    // INVITE_ACTIVATION: generate secure 72h activation token (employee chooses own private password!)
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = sha256(rawToken);
    const expiresAt = new Date(Date.now() + 72 * 3600_000);

    const link = await prisma.employeeUserLink.upsert({
      where: { companyId_employeeId: { companyId: company!.id, employeeId: emp.id } },
      create: {
        companyId: company!.id,
        employeeId: emp.id,
        status: 'INVITED',
        seatClass: 'EMPLOYEE_SELF_SERVICE',
        activationTokenHash: tokenHash,
        activationExpiresAt: expiresAt,
        linkedById: req.user!.id,
      },
      update: {
        status: 'INVITED',
        activationTokenHash: tokenHash,
        activationExpiresAt: expiresAt,
        linkedById: req.user!.id,
      },
    });

    await writeEssAudit({ companyId: company!.id, employeeId: emp.id, userId: req.user!.id, action: 'ACTIVATION_INVITE_CREATED', source: 'ADMIN_LINK', details: { email: targetEmail } });
    res.status(201).json({ link, activationToken: rawToken, activationPath: `/activate-employee/${rawToken}` });
  }),
);

/** Suspend or Reactivate an Employee Self-Service Link */
employeePortalRouter.post(
  '/admin/employees/:employeeId/suspend',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const link = await prisma.employeeUserLink.findUnique({
      where: { companyId_employeeId: { companyId: company!.id, employeeId: req.params.employeeId } },
    });
    if (!link) throw notFound('Employee account link');
    const suspend = (req.body as { suspend?: boolean })?.suspend !== false;
    const nextStatus = suspend ? 'SUSPENDED' : 'ACTIVE';

    await prisma.$transaction(async (tx) => {
      await tx.employeeUserLink.update({ where: { id: link.id }, data: { status: nextStatus } });
      if (link.userId) {
        await tx.companyMember.updateMany({
          where: { companyId: company!.id, userId: link.userId },
          data: { status: suspend ? 'SUSPENDED' : 'ACTIVE' },
        });
      }
    });
    await writeEssAudit({ companyId: company!.id, employeeId: link.employeeId, userId: link.userId, action: suspend ? 'ACCOUNT_SUSPENDED' : 'ACCOUNT_REACTIVATED', source: 'ADMIN' });
    res.json({ ok: true, status: nextStatus });
  }),
);

/** Employee Resignation / Offboarding: revokes company access & biometric mappings while preserving multi-company memberships & historical records. */
employeePortalRouter.post(
  '/admin/employees/:employeeId/offboard',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const emp = await prisma.employee.findFirst({ where: { id: req.params.employeeId, companyId: company!.id } });
    if (!emp) throw notFound('Employee');

    const now = new Date();
    const link = await prisma.employeeUserLink.findUnique({
      where: { companyId_employeeId: { companyId: company!.id, employeeId: emp.id } },
    });

    await prisma.$transaction(async (tx) => {
      await tx.employee.update({ where: { id: emp.id }, data: { status: 'TERMINATED', terminationDate: now } });
      await tx.attendanceDeviceEmployeeMapping.updateMany({ where: { companyId: company!.id, employeeId: emp.id }, data: { isActive: false } });
      if (link) {
        await tx.employeeUserLink.update({ where: { id: link.id }, data: { status: 'OFFBOARDED', offboardedAt: now } });
        if (link.userId) {
          await tx.companyMember.updateMany({ where: { companyId: company!.id, userId: link.userId }, data: { status: 'REMOVED' } });
          await tx.userPreference.updateMany({ where: { userId: link.userId, lastCompanyId: company!.id }, data: { lastCompanyId: null } });
        }
      }
    });

    await writeEssAudit({ companyId: company!.id, employeeId: emp.id, userId: link?.userId ?? null, action: 'OFFBOARDED', source: 'ADMIN' });
    res.json({ ok: true, employeeId: emp.id, status: 'TERMINATED', offboardedAt: now });
  }),
);

/** Update Fine-Grained Action Permissions & Scope for any Member */
employeePortalRouter.patch(
  '/admin/members/:memberId/actions',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const member = await prisma.companyMember.findFirst({ where: { id: req.params.memberId, companyId: company!.id } });
    if (!member) throw notFound('Company member');
    const body = parse(
      z.object({
        actions: z.array(z.enum(ESS_ACTION_PERMISSIONS)),
        scope: z.enum(['OWN', 'TEAM', 'DEPARTMENT', 'BRANCH', 'COMPANY']).default('OWN'),
      }),
      req.body,
    );
    const updated = await prisma.companyMember.update({
      where: { id: member.id },
      data: { actionPermissions: body as unknown as P.InputJsonValue },
    });
    res.json({ member: updated });
  }),
);

/** Create a Rotating QR Attendance Station (Branch-Scoped) */
employeePortalRouter.post(
  '/admin/qr-sessions',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    await assertModuleEntitlement(company!.id, 'payroll_hr', 'WRITE');
    const body = parse(
      z.object({
        label: z.string().trim().min(2).max(120),
        branchId: z.string().uuid().optional().nullable(),
        rotationSeconds: z.number().int().min(15).max(300).default(60),
      }),
      req.body,
    );
    const secretKey = randomBytes(32).toString('base64url');
    const session = await prisma.attendanceQrSession.create({
      data: {
        companyId: company!.id,
        branchId: body.branchId ?? null,
        label: body.label,
        secretKey,
        rotationSeconds: body.rotationSeconds,
        isActive: true,
        createdById: req.user!.id,
      },
    });
    const slot = Math.floor(Date.now() / (session.rotationSeconds * 1000));
    const qrToken = signQrToken(session, slot);
    const { secretKey: _s, displayKey: _d, ...safeSession } = session;
    res.status(201).json({ session: safeSession, qrToken, slot, rotatesInSeconds: session.rotationSeconds });
  }),
);

/** Attendance stations and the QR-only setting (for the owner's phone and the web). */
employeePortalRouter.get(
  '/admin/qr-sessions',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const [sessions, c] = await Promise.all([
      prisma.attendanceQrSession.findMany({ where: { companyId: company!.id }, orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }] }),
      prisma.company.findUniqueOrThrow({ where: { id: company!.id }, select: { attendanceQrOnly: true } }),
    ]);
    const net = await workNetworkStatus(req, company!.id);
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const scans = await prisma.attendanceEvent.groupBy({
      by: ['deviceRef'],
      where: { companyId: company!.id, source: 'QR_ADAPTER', serverTimestamp: { gte: since } },
      _count: { _all: true },
    });
    const scansBy = new Map(scans.map((x) => [x.deviceRef, x._count._all]));
    res.json({
      qrOnly: c.attendanceQrOnly,
      wifiOnly: net.wifiOnly,
      networks: net.networks,
      /** The network this owner is on right now, so they can save it as the office WiFi. */
      currentNetwork: { ip: net.ip, key: net.key, saved: net.onWorkNetwork },
      stations: sessions.map((x) => ({
        id: x.id,
        label: x.label,
        branchId: x.branchId,
        isActive: x.isActive,
        rotationSeconds: x.rotationSeconds,
        hasDisplayLink: Boolean(x.displayKey),
        scansToday: scansBy.get(`QR:${x.label}`) ?? 0,
        createdAt: x.createdAt,
      })),
    });
  }),
);

employeePortalRouter.put(
  '/admin/attendance-settings',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(z.object({ qrOnly: z.boolean().optional(), wifiOnly: z.boolean().optional() }), req.body);
    if (body.qrOnly) {
      const active = await prisma.attendanceQrSession.count({ where: { companyId: company!.id, isActive: true } });
      if (!active) throw new HttpError(409, 'Create an attendance station first, so staff have a QR to scan.');
    }
    if (body.wifiOnly) {
      const c = await prisma.company.findUniqueOrThrow({ where: { id: company!.id }, select: { attendanceNetworks: true } });
      if (!readNetworks(c.attendanceNetworks).length) throw new HttpError(409, 'Save the office WiFi first: connect to it and tap "Use this WiFi".');
    }
    const updated = await prisma.company.update({
      where: { id: company!.id },
      data: {
        ...(body.qrOnly !== undefined ? { attendanceQrOnly: body.qrOnly } : {}),
        ...(body.wifiOnly !== undefined ? { attendanceWifiOnly: body.wifiOnly } : {}),
      },
      select: { attendanceQrOnly: true, attendanceWifiOnly: true },
    });
    if (body.qrOnly !== undefined) {
      await writeEssAudit({ companyId: company!.id, userId: req.user!.id, action: body.qrOnly ? 'ATTENDANCE_QR_ONLY_ON' : 'ATTENDANCE_QR_ONLY_OFF', source: 'ADMIN', details: {} });
    }
    if (body.wifiOnly !== undefined) {
      await writeEssAudit({ companyId: company!.id, userId: req.user!.id, action: body.wifiOnly ? 'ATTENDANCE_WIFI_ONLY_ON' : 'ATTENDANCE_WIFI_ONLY_OFF', source: 'ADMIN', details: {} });
    }
    res.json({ qrOnly: updated.attendanceQrOnly, wifiOnly: updated.attendanceWifiOnly });
  }),
);

/** Save the network this owner is on now as an office WiFi. */
employeePortalRouter.post(
  '/admin/attendance-networks',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(z.object({ label: z.string().trim().max(60).optional() }), req.body ?? {});
    const ip = requestIp(req);
    if (!ip) throw new HttpError(400, 'Could not read your network address. Try again.');
    const key = networkKey(ip);
    const c = await prisma.company.findUniqueOrThrow({ where: { id: company!.id }, select: { attendanceNetworks: true } });
    const networks = readNetworks(c.attendanceNetworks);
    if (networks.some((n) => n.key === key)) throw new HttpError(409, 'This WiFi is already saved.');
    if (networks.length >= 20) throw new HttpError(409, 'You can save up to 20 office networks. Remove an old one first.');
    const added: AttendanceNetwork = { key, ip, label: body.label || `Office WiFi ${networks.length + 1}`, addedAt: new Date().toISOString() };
    const next = [...networks, added];
    await prisma.company.update({ where: { id: company!.id }, data: { attendanceNetworks: next as unknown as P.InputJsonValue } });
    await writeEssAudit({ companyId: company!.id, userId: req.user!.id, action: 'ATTENDANCE_NETWORK_ADDED', source: 'ADMIN', details: { key, label: added.label } });
    res.status(201).json({ networks: next });
  }),
);

employeePortalRouter.delete(
  '/admin/attendance-networks',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const key = parse(z.object({ key: z.string().trim().min(1).max(80) }), req.query).key;
    const c = await prisma.company.findUniqueOrThrow({ where: { id: company!.id }, select: { attendanceNetworks: true, attendanceWifiOnly: true } });
    const next = readNetworks(c.attendanceNetworks).filter((n) => n.key !== key);
    // Removing the last network also turns the WiFi rule off, so nobody is locked out.
    await prisma.company.update({
      where: { id: company!.id },
      data: { attendanceNetworks: next as unknown as P.InputJsonValue, ...(next.length ? {} : { attendanceWifiOnly: false }) },
    });
    await writeEssAudit({ companyId: company!.id, userId: req.user!.id, action: 'ATTENDANCE_NETWORK_REMOVED', source: 'ADMIN', details: { key } });
    res.json({ networks: next, wifiOnly: next.length ? c.attendanceWifiOnly : false });
  }),
);

employeePortalRouter.patch(
  '/admin/qr-sessions/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(z.object({ label: z.string().trim().min(2).max(120).optional(), isActive: z.boolean().optional() }), req.body);
    const session = await prisma.attendanceQrSession.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!session) throw notFound('Attendance station');
    const updated = await prisma.attendanceQrSession.update({
      where: { id: session.id },
      data: {
        ...(body.label ? { label: body.label } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        // Switching a station off also ends its display link.
        ...(body.isActive === false ? { displayKey: null } : {}),
      },
    });
    if (body.isActive === false) {
      const left = await prisma.attendanceQrSession.count({ where: { companyId: company!.id, isActive: true } });
      if (!left) await prisma.company.update({ where: { id: company!.id }, data: { attendanceQrOnly: false } });
    }
    const { secretKey: _s, displayKey: _d, ...safe } = updated;
    res.json({ station: safe });
  }),
);

/**
 * A link that shows this station's rotating QR on a tablet or PC at the door, without signing in there.
 * Making a new link ends the old one. Only share it with the device at the door: anyone with the link sees the code.
 */
employeePortalRouter.post(
  '/admin/qr-sessions/:id/display-link',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const session = await prisma.attendanceQrSession.findFirst({ where: { id: req.params.id, companyId: company!.id, isActive: true } });
    if (!session) throw notFound('Active attendance station');
    const displayKey = randomBytes(18).toString('base64url');
    await prisma.attendanceQrSession.update({ where: { id: session.id }, data: { displayKey } });
    await writeEssAudit({ companyId: company!.id, userId: req.user!.id, action: 'QR_STATION_DISPLAY_LINK', source: 'ADMIN', details: { sessionId: session.id, label: session.label } });
    res.status(201).json({ url: `${publicWebUrl(req.hostname)}/attendance-station/${displayKey}` });
  }),
);

/** Fetch the current rotating QR token & QR code image for an active station */
employeePortalRouter.get(
  '/admin/qr-sessions/:id/token',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const session = await prisma.attendanceQrSession.findFirst({ where: { id: req.params.id, companyId: company!.id, isActive: true } });
    if (!session) throw notFound('Active QR session');
    res.setHeader('Cache-Control', 'no-store');
    res.json(await stationToken(session));
  }),
);

/** Register a Vendor-Independent Fingerprint / Biometric Device Adapter (No raw biometric data stored in AutoBooks!) */
employeePortalRouter.post(
  '/admin/devices',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    await assertModuleEntitlement(company!.id, 'payroll_hr', 'WRITE');

    const body = parse(
      z.object({
        deviceCode: z.string().trim().min(2).max(40).transform((v) => v.toUpperCase()),
        name: z.string().trim().min(2).max(120),
        branchId: z.string().uuid().optional().nullable(),
        vendor: z.enum(['ZKTECO', 'HIKVISION', 'SUPREMA', 'GENERIC_WEBHOOK']).default('GENERIC_WEBHOOK'),
        model: z.string().trim().max(80).optional().nullable(),
        connectionMode: z.enum(['CLOUD_WEBHOOK', 'LOCAL_CONNECTOR', 'VENDOR_API']).default('CLOUD_WEBHOOK'),
        privacyNoticeAccepted: z.boolean().refine((v) => v === true, 'Employee biometric privacy & consent notice acknowledgment is required'),
      }),
      req.body,
    );

    const dup = await prisma.attendanceDevice.findUnique({ where: { companyId_deviceCode: { companyId: company!.id, deviceCode: body.deviceCode } } });
    if (dup) throw new HttpError(409, `Device code "${body.deviceCode}" already exists in this company`);

    const rawSecret = `nxdev_${randomBytes(24).toString('base64url')}`;
    const device = await prisma.attendanceDevice.create({
      data: {
        companyId: company!.id,
        branchId: body.branchId ?? null,
        deviceCode: body.deviceCode,
        name: body.name,
        vendor: body.vendor,
        model: body.model ?? null,
        connectionMode: body.connectionMode,
        apiSecretHash: sha256(rawSecret),
        privacyNoticeAccepted: true,
        status: 'ACTIVE',
      },
    });
    const { apiSecretHash: _h, ...safeDevice } = device;
    res.status(201).json({
      device: safeDevice,
      deviceSecret: rawSecret,
      ingestUrl: '/api/v1/public/ess/devices/ingest',
      privacyPolicy: 'Biometric matching occurs exclusively on the vendor terminal. AutoBooks stores zero fingerprint images or templates.',
    });
  }),
);

/** Map a Vendor Device Employee Reference (e.g. ZKTeco PIN) to a AutoBooks Employee ID */
employeePortalRouter.post(
  '/admin/devices/:deviceId/mappings',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const device = await prisma.attendanceDevice.findFirst({ where: { id: req.params.deviceId, companyId: company!.id } });
    if (!device) throw notFound('Attendance device');
    const body = parse(
      z.object({
        employeeId: z.string().uuid(),
        vendorEmployeeRef: z.string().trim().min(1).max(80),
        consentRecorded: z.boolean().default(true),
      }),
      req.body,
    );
    const emp = await prisma.employee.findFirst({ where: { id: body.employeeId, companyId: company!.id } });
    if (!emp) throw notFound('Employee');

    const mapping = await prisma.attendanceDeviceEmployeeMapping.upsert({
      where: { deviceId_employeeId: { deviceId: device.id, employeeId: emp.id } },
      create: {
        companyId: company!.id,
        deviceId: device.id,
        employeeId: emp.id,
        vendorEmployeeRef: body.vendorEmployeeRef,
        consentRecordedAt: body.consentRecorded ? new Date() : null,
        isActive: true,
      },
      update: { vendorEmployeeRef: body.vendorEmployeeRef, isActive: true, consentRecordedAt: body.consentRecorded ? new Date() : null },
    });
    res.status(201).json({ mapping });
  }),
);
