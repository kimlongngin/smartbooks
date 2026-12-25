import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { Prisma } from '@dataflow/database';
import { hasCompanyRole, type CompanyRole } from '@dataflow/shared';
import { prisma, ah, parse, HttpError, audit, notFound } from '../lib/core';
import { isAdmin } from '../middleware/auth';
import { resolveActiveCompany } from '../middleware/company';
import { assertUserModuleAccess, assertStockAccess } from '../lib/entitlements';
import { lookupProductByScan } from '../lib/scanPosService';
import { scanProductPhoto } from '../lib/productPhotoScan';
import { listWarehouses } from '../lib/warehouseService';
import { toPhnomPenhDateStr } from '../lib/attendanceEngine';
import { productCard, productCardSelect, type ProductCardRow } from './mobile';

/**
 * Phone/tablet stock work (mounted at /mobile/stock-ops behind the sales_commerce module guard) and manager HR
 * (mounted at /mobile/hr behind the payroll_hr guard). Writes go through the existing web endpoints
 * (/commerce/inventory/*, /attendance/*, /payroll/employees), so the same rules, ledgers and audits apply;
 * these routes add what the phone needs on top: scan + photo lookups shaped as app product cards, and one-call
 * screens.
 */

type Company = NonNullable<Awaited<ReturnType<typeof resolveActiveCompany>>>;

async function moduleLevel(req: Request, company: Company, code: 'sales_commerce' | 'payroll_hr', level: 'WRITE' | 'APPROVE') {
  try {
    await assertUserModuleAccess(req, company, code, level);
    return true;
  } catch {
    return false;
  }
}

/** Products & stock permission (separate from selling): WRITE = stock keeper, APPROVE = stock manager. */
async function stockLevel(req: Request, company: Company, level: 'WRITE' | 'APPROVE') {
  try {
    await assertStockAccess(req, company, level);
    return true;
  } catch {
    return false;
  }
}

async function cardsById(companyId: string, ids: string[]) {
  if (!ids.length) return new Map<string, ReturnType<typeof productCard> & { productStatus: string }>();
  const rows = await prisma.product.findMany({
    where: { companyId, id: { in: ids }, status: { not: 'ARCHIVED' } },
    select: { ...productCardSelect, status: true },
  });
  return new Map(rows.map((r) => [r.id, { ...productCard(r as unknown as ProductCardRow), productStatus: r.status }]));
}

// ═════════════════════════════════════ STOCK ═════════════════════════════════════

export const mobileStockRouter = Router();

/** A scanned or typed code → one product card (with the variant it names), ready for the cart, a receipt or a count. */
mobileStockRouter.post(
  '/scan',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const body = parse(
      z.object({
        code: z.string().trim().min(1).max(300),
        format: z.string().trim().max(40).optional().nullable(),
        context: z.enum(['POS', 'RECEIVE', 'COUNT', 'CATALOG']).default('CATALOG'),
      }),
      req.body,
    );
    const r = await lookupProductByScan({ companyId: company.id, userId: req.user!.id, code: body.code, format: body.format ?? null, context: body.context });
    if (r.status === 'FOUND') {
      const card = (await cardsById(company.id, [r.product.id])).get(r.product.id);
      if (!card) return res.json({ status: 'NOT_FOUND', normalizedCode: r.normalizedCode, detectedFormat: r.detectedFormat, suggestedSku: null });
      return res.json({
        status: 'FOUND',
        normalizedCode: r.normalizedCode,
        detectedFormat: r.detectedFormat,
        product: card,
        variantSku: r.product.variantSku,
        variantLabel: r.product.variantLabel,
      });
    }
    if (r.status === 'AMBIGUOUS') {
      const ids = [...new Set(r.matches.map((m) => m.id))];
      const cards = await cardsById(company.id, ids);
      return res.json({ status: 'AMBIGUOUS', message: r.message, normalizedCode: r.normalizedCode, candidates: ids.map((id) => cards.get(id)).filter(Boolean) });
    }
    if (r.status === 'PAYMENT_QR') return res.json({ status: 'PAYMENT_QR', message: r.message });
    res.json({ status: 'NOT_FOUND', normalizedCode: r.normalizedCode, detectedFormat: r.detectedFormat, suggestedSku: r.suggestedSku });
  }),
);

const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });

/**
 * AI scan of a product photo. purpose FIND: read it and match the catalog. LABEL: only read it (to fill a new
 * product, or a receipt line's expiry and batch).
 */
mobileStockRouter.post(
  '/photo',
  (req, res, next) =>
    photoUpload.single('file')(req, res, (err?: unknown) => {
      if (err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'The photo is too large (maximum 8 MB).'));
      next(err);
    }),
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    if (!req.file) throw new HttpError(400, 'Take or choose a photo of the product or its label.');
    const purpose = req.body?.purpose === 'LABEL' ? 'LABEL' : 'FIND';
    const barcode = typeof req.body?.barcode === 'string' && req.body.barcode.trim() ? req.body.barcode.trim().slice(0, 120) : null;
    const result = await scanProductPhoto(company.id, req.file.buffer, req.file.mimetype, { match: purpose === 'FIND', barcode });
    const cards = await cardsById(company.id, result.matches.map((m) => m.productId));
    await audit(req, 'commerce.product_photo_scan', 'company', company.id, {
      companyId: company.id,
      purpose,
      engine: result.engine,
      matches: result.matches.length,
    });
    res.json({
      ...result,
      matches: result.matches.map((m) => ({ ...m, product: cards.get(m.productId) })).filter((m) => m.product),
    });
  }),
);

/** The stock work screen: warehouses, what this person may do, recent receipts/removals, counts, and expiry dates to watch. */
mobileStockRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const companyId = company.id;
    const soon = new Date(Date.now() + 60 * 86400_000);
    const recentPast = new Date(Date.now() - 30 * 86400_000);
    const [warehouses, receipts, sessions, removals, expiring, canWrite, canApprove] = await Promise.all([
      listWarehouses(companyId, { includeInactive: false }).catch(() => []),
      prisma.goodsReceipt.findMany({
        where: { companyId },
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: { lines: { select: { productName: true, quantity: true } } },
      }),
      prisma.stockCountSession.findMany({ where: { companyId }, orderBy: { createdAt: 'desc' }, take: 10, include: { _count: { select: { lines: true } } } }),
      prisma.inventoryMovement.findMany({
        where: { companyId, movementType: { in: ['DAMAGED', 'SUPPLIER_RETURN', 'ADJUSTMENT', 'RETURN'] } },
        orderBy: { createdAt: 'desc' },
        take: 12,
        include: { product: { select: { name: true, sku: true, unit: true } } },
      }),
      prisma.goodsReceiptLine.findMany({
        where: { receipt: { companyId }, expiryDate: { not: null, lte: soon, gte: recentPast } },
        orderBy: { expiryDate: 'asc' },
        take: 15,
        include: { receipt: { select: { receiptNumber: true, warehouse: true } } },
      }),
      stockLevel(req, company, 'WRITE'),
      stockLevel(req, company, 'APPROVE'),
    ]);
    res.json({
      canWrite,
      canApprove,
      warehouses: warehouses.map((w) => ({ id: w.id, code: w.code, name: w.name, type: w.type })),
      receipts: receipts.map((r) => ({
        id: r.id,
        receiptNumber: r.receiptNumber,
        supplierName: r.supplierName,
        warehouse: r.warehouse,
        createdAt: r.createdAt,
        createdByName: r.createdByName,
        lineCount: r.lines.length,
        units: r.lines.reduce((s, l) => s + l.quantity, 0),
        firstItems: r.lines.slice(0, 3).map((l) => l.productName),
      })),
      counts: sessions.map((c) => ({
        id: c.id,
        sessionNumber: c.sessionNumber,
        warehouse: c.warehouse,
        status: c.status,
        createdAt: c.createdAt,
        createdByName: c.createdByName,
        lines: c._count.lines,
      })),
      removals: removals.map((m) => ({
        id: m.id,
        movementType: m.movementType,
        quantityDelta: m.quantityDelta,
        warehouse: m.warehouse,
        reason: m.reason,
        createdAt: m.createdAt,
        createdByName: m.createdByName,
        productName: m.product?.name ?? '',
        unit: m.product?.unit ?? 'pcs',
      })),
      expiring: expiring.map((l) => ({
        id: l.id,
        productId: l.productId,
        productName: l.productName,
        quantity: l.quantity,
        batchNumber: l.batchNumber,
        expiryDate: l.expiryDate,
        receiptNumber: l.receipt.receiptNumber,
        warehouse: l.receipt.warehouse,
        expired: (l.expiryDate?.getTime() ?? 0) < Date.now(),
      })),
    });
  }),
);

/** One count session with its lines (the scan-to-count screen). */
mobileStockRouter.get(
  '/counts/:id',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const session = await prisma.stockCountSession.findFirst({
      where: { id: String(req.params.id), companyId: company.id },
      include: { lines: { orderBy: { updatedAt: 'desc' } } },
    });
    if (!session) throw notFound('Stock count');
    res.json({ session, canApprove: await stockLevel(req, company, 'APPROVE') });
  }),
);

// ═════════════════════════════════════ HR ═════════════════════════════════════

export const mobileHrRouter = Router();

async function hrContext(req: Request) {
  const company = (await resolveActiveCompany(req, { required: true }))!;
  const role = (company.role ?? 'VIEWER') as CompanyRole;
  const isManager = isAdmin(req) || hasCompanyRole(role, 'ADMIN');
  const canWrite = await moduleLevel(req, company, 'payroll_hr', 'WRITE');
  // Owners/admins, and HR officers (Payroll & HR WRITE), who run attendance and payroll.
  if (!isManager && !canWrite) throw new HttpError(403, 'Only owners, admins and HR officers can open the HR team screens.');
  return { company, canManage: isManager || canWrite, canWrite };
}

const dayRange = (dateStr: string) => {
  const start = new Date(`${dateStr}T00:00:00Z`);
  return { start, end: new Date(start.getTime() + 86400_000 - 1) };
};

const fullName = (e: { firstName: string; lastName: string }) => `${e.firstName} ${e.lastName}`.trim();

/** Staff directory with today's attendance and leave. Salary only for people who may manage payroll. */
mobileHrRouter.get(
  '/employees',
  ah(async (req, res) => {
    const { company, canManage, canWrite } = await hrContext(req);
    const q = parse(
      z.object({ q: z.string().trim().max(80).optional(), status: z.enum(['CURRENT', 'FORMER', 'ALL']).default('CURRENT') }),
      req.query,
    );
    const today = toPhnomPenhDateStr(new Date());
    const { start, end } = dayRange(today);
    const where: Prisma.EmployeeWhereInput = { companyId: company.id };
    if (q.status === 'CURRENT') where.status = { not: 'TERMINATED' };
    if (q.status === 'FORMER') where.status = 'TERMINATED';
    if (q.q) {
      where.OR = [
        { firstName: { contains: q.q, mode: 'insensitive' } },
        { lastName: { contains: q.q, mode: 'insensitive' } },
        { fullNameKm: { contains: q.q, mode: 'insensitive' } },
        { employeeCode: { contains: q.q, mode: 'insensitive' } },
        { phone: { contains: q.q } },
        { department: { contains: q.q, mode: 'insensitive' } },
        { position: { contains: q.q, mode: 'insensitive' } },
      ];
    }
    const [employees, summaries, leaves] = await Promise.all([
      prisma.employee.findMany({ where, orderBy: [{ department: 'asc' }, { employeeCode: 'asc' }], take: 500 }),
      prisma.attendanceDailySummary.findMany({ where: { companyId: company.id, workDate: start } }),
      prisma.leaveRequest.findMany({ where: { companyId: company.id, status: 'APPROVED', startDate: { lte: end }, endDate: { gte: start } } }),
    ]);
    const todayBy = new Map(summaries.map((s) => [s.employeeId, s]));
    const leaveBy = new Map(leaves.map((l) => [l.employeeId, l]));
    const departments = new Map<string, number>();
    for (const e of employees) departments.set(e.department, (departments.get(e.department) ?? 0) + 1);

    res.json({
      today,
      canManage,
      canWrite,
      departments: [...departments.entries()].map(([name, count]) => ({ name, count })),
      employees: employees.map((e) => {
        const t = todayBy.get(e.id);
        const l = leaveBy.get(e.id);
        return {
          id: e.id,
          employeeCode: e.employeeCode,
          name: fullName(e),
          firstName: e.firstName,
          lastName: e.lastName,
          fullNameKm: e.fullNameKm,
          phone: e.phone,
          email: e.email,
          department: e.department,
          position: e.position,
          employmentType: e.employmentType,
          status: e.status,
          hireDate: e.hireDate,
          linkedToApp: Boolean(e.userId),
          today: t ? { status: t.status, lateMinutes: t.lateMinutes, firstCheckIn: t.firstCheckIn, lastCheckOut: t.lastCheckOut } : null,
          onLeaveToday: l ? l.leaveType : null,
          ...(canManage ? { baseSalary: Number(e.baseSalary), currency: e.currency, payBasis: e.payBasis } : {}),
        };
      }),
    });
  }),
);

/** One employee: profile, leave balances, the last 31 days of attendance, recent leave and overtime. */
mobileHrRouter.get(
  '/employees/:id',
  ah(async (req, res) => {
    const { company, canManage } = await hrContext(req);
    const e = await prisma.employee.findFirst({ where: { id: String(req.params.id), companyId: company.id } });
    if (!e) throw notFound('Employee');
    const since = new Date(Date.now() - 31 * 86400_000);
    const [days, leaves, overtime, manager, user] = await Promise.all([
      prisma.attendanceDailySummary.findMany({ where: { companyId: company.id, employeeId: e.id, workDate: { gte: since } }, orderBy: { workDate: 'desc' } }),
      prisma.leaveRequest.findMany({ where: { companyId: company.id, employeeId: e.id }, orderBy: { startDate: 'desc' }, take: 10 }),
      prisma.overtimeRequest.findMany({ where: { companyId: company.id, employeeId: e.id }, orderBy: { workDate: 'desc' }, take: 10 }),
      e.managerId ? prisma.employee.findFirst({ where: { id: e.managerId, companyId: company.id }, select: { firstName: true, lastName: true } }) : null,
      e.userId ? prisma.user.findUnique({ where: { id: e.userId }, select: { email: true } }) : null,
    ]);
    const count = (st: string[]) => days.filter((d) => st.includes(d.status)).length;
    res.json({
      canManage,
      employee: {
        id: e.id,
        employeeCode: e.employeeCode,
        name: fullName(e),
        firstName: e.firstName,
        lastName: e.lastName,
        fullNameKm: e.fullNameKm,
        phone: e.phone,
        email: e.email,
        department: e.department,
        position: e.position,
        employmentType: e.employmentType,
        status: e.status,
        hireDate: e.hireDate,
        managerName: manager ? fullName(manager) : null,
        appLogin: user?.email ?? null,
        annualLeaveBalance: e.annualLeaveBalance,
        sickLeaveBalance: e.sickLeaveBalance,
        ...(canManage
          ? {
              baseSalary: Number(e.baseSalary),
              currency: e.currency,
              payBasis: e.payBasis,
              paymentMethod: e.paymentMethod,
              bankName: e.bankName,
              bankAccountLast4: e.bankAccountLast4,
            }
          : {}),
      },
      month: {
        present: count(['PRESENT', 'HOLIDAY_WORK']),
        late: days.filter((d) => d.lateMinutes > 0).length,
        absent: count(['ABSENT']),
        leave: count(['ON_LEAVE']),
        missingPunch: count(['MISSING_CHECKIN', 'MISSING_CHECKOUT']),
        lateMinutes: days.reduce((s, d) => s + d.lateMinutes, 0),
        hours: Math.round(days.reduce((s, d) => s + d.actualHours, 0) * 10) / 10,
      },
      days: days.map((d) => ({
        workDate: d.workDate.toISOString().slice(0, 10),
        status: d.status,
        lateMinutes: d.lateMinutes,
        firstCheckIn: d.firstCheckIn,
        lastCheckOut: d.lastCheckOut,
        actualHours: d.actualHours,
        overtimeHours: d.approvedOvertimeHrs,
      })),
      leaves: leaves.map((l) => ({
        id: l.id,
        leaveType: l.leaveType,
        startDate: l.startDate,
        endDate: l.endDate,
        days: l.days,
        status: l.status,
        reason: l.reason,
      })),
      overtime: overtime.map((o) => ({
        id: o.id,
        workDate: o.workDate,
        requestedHours: o.requestedHours,
        approvedHours: o.approvedHours,
        status: o.status,
        reason: o.reason,
      })),
    });
  }),
);

/** Contact details and names (job, pay and status changes keep their own history on the web HR screens). */
mobileHrRouter.patch(
  '/employees/:id',
  ah(async (req, res) => {
    const { company, canWrite } = await hrContext(req);
    if (!canWrite) throw new HttpError(403, 'You can view staff but not change them.');
    const body = parse(
      z.object({
        firstName: z.string().trim().min(1).max(80).optional(),
        lastName: z.string().trim().min(1).max(80).optional(),
        fullNameKm: z.string().trim().max(160).optional().nullable(),
        phone: z.string().trim().max(60).optional().nullable(),
        email: z.string().trim().email().optional().nullable().or(z.literal('')),
      }),
      req.body,
    );
    const e = await prisma.employee.findFirst({ where: { id: String(req.params.id), companyId: company.id } });
    if (!e) throw notFound('Employee');
    const updated = await prisma.employee.update({
      where: { id: e.id },
      data: {
        ...(body.firstName ? { firstName: body.firstName } : {}),
        ...(body.lastName ? { lastName: body.lastName } : {}),
        ...(body.fullNameKm !== undefined ? { fullNameKm: body.fullNameKm || null } : {}),
        ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
        ...(body.email !== undefined ? { email: body.email || null } : {}),
      },
    });
    await prisma.payrollAuditEvent.create({
      data: {
        companyId: company.id,
        action: 'EMPLOYEE_CONTACT_UPDATED',
        entityType: 'employee',
        entityId: e.id,
        actorId: req.user!.id,
        actorName: req.user!.name,
        details: { fields: Object.keys(body), source: 'mobile' },
      },
    });
    res.json({ employee: { id: updated.id, name: fullName(updated) } });
  }),
);

/** Roll call for one day: every current employee with their status that day, plus corrections and overtime waiting. */
mobileHrRouter.get(
  '/attendance/day',
  ah(async (req, res) => {
    const { company, canManage } = await hrContext(req);
    const q = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), req.query);
    const date = q.date ?? toPhnomPenhDateStr(new Date());
    const { start, end } = dayRange(date);
    const [employees, summaries, leaves, shift, exceptions, overtime] = await Promise.all([
      prisma.employee.findMany({
        where: { companyId: company.id, status: { in: ['ACTIVE', 'ON_LEAVE'] } },
        orderBy: [{ department: 'asc' }, { employeeCode: 'asc' }],
        select: { id: true, employeeCode: true, firstName: true, lastName: true, fullNameKm: true, department: true, position: true, phone: true },
      }),
      prisma.attendanceDailySummary.findMany({ where: { companyId: company.id, workDate: start } }),
      prisma.leaveRequest.findMany({ where: { companyId: company.id, status: 'APPROVED', startDate: { lte: end }, endDate: { gte: start } } }),
      prisma.workShift.findFirst({ where: { companyId: company.id, isActive: true }, orderBy: { createdAt: 'asc' } }),
      prisma.attendanceException.findMany({
        where: { companyId: company.id, status: 'PENDING' },
        orderBy: { createdAt: 'desc' },
        take: 30,
        include: { employee: { select: { firstName: true, lastName: true, employeeCode: true } } },
      }),
      prisma.overtimeRequest.findMany({
        where: { companyId: company.id, status: { in: ['PENDING', 'SUPERVISOR_APPROVED'] } },
        orderBy: { createdAt: 'desc' },
        take: 30,
        include: { employee: { select: { firstName: true, lastName: true, employeeCode: true } } },
      }),
    ]);
    const byEmp = new Map(summaries.map((s) => [s.employeeId, s]));
    const leaveBy = new Map(leaves.map((l) => [l.employeeId, l]));
    const rows = employees.map((e) => {
      const s = byEmp.get(e.id);
      const l = leaveBy.get(e.id);
      return {
        id: e.id,
        employeeCode: e.employeeCode,
        name: fullName(e),
        fullNameKm: e.fullNameKm,
        department: e.department,
        position: e.position,
        phone: e.phone,
        status: s?.status ?? null,
        lateMinutes: s?.lateMinutes ?? 0,
        firstCheckIn: s?.firstCheckIn ?? null,
        lastCheckOut: s?.lastCheckOut ?? null,
        leaveType: l?.leaveType ?? null,
      };
    });
    const counts = {
      total: rows.length,
      present: rows.filter((r) => r.status === 'PRESENT' || r.status === 'HOLIDAY_WORK').length,
      late: rows.filter((r) => r.status === 'LATE' || r.lateMinutes > 0).length,
      absent: rows.filter((r) => r.status === 'ABSENT').length,
      leave: rows.filter((r) => r.status === 'ON_LEAVE' || (!r.status && r.leaveType)).length,
      missingPunch: rows.filter((r) => r.status === 'MISSING_CHECKIN' || r.status === 'MISSING_CHECKOUT').length,
      unmarked: rows.filter((r) => !r.status && !r.leaveType).length,
    };
    res.json({
      date,
      canManage,
      shift: shift ? { name: shift.name, startTime: shift.startTime, endTime: shift.endTime, graceLateMinutes: shift.graceLateMinutes } : null,
      counts,
      employees: rows,
      exceptions: exceptions.map((x) => ({
        id: x.id,
        employeeName: fullName(x.employee),
        employeeCode: x.employee.employeeCode,
        workDate: x.workDate.toISOString().slice(0, 10),
        exceptionType: x.exceptionType,
        requestedCheckIn: x.requestedCheckIn,
        requestedCheckOut: x.requestedCheckOut,
        reason: x.reason,
        submittedByName: x.submittedByName,
        mine: x.submittedById === req.user!.id,
      })),
      overtime: overtime.map((o) => ({
        id: o.id,
        employeeName: fullName(o.employee),
        employeeCode: o.employee.employeeCode,
        workDate: o.workDate.toISOString().slice(0, 10),
        requestedHours: o.requestedHours,
        status: o.status,
        reason: o.reason,
      })),
    });
  }),
);
