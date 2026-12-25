import { prisma } from './core';
import { toPhnomPenhDateStr } from './attendanceEngine';
import type { AssistantBlock } from './assistantBlocks';

/**
 * Extra knowledge for the web dashboard's "Ask AI" panel: the HR view (team attendance, leave, overtime,
 * payroll, claims) and the money a business owes (supplier bills, expense claims, payroll cost).
 * Like the mobile assistant, everything is read from the database for the person's role; the model only
 * writes the short text above the tables.
 */

export type WebPersona = 'OWNER' | 'HR' | 'ACCOUNTANT' | 'SALES' | 'EMPLOYEE';

const usd = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const isKhmer = (t: string) => /[ក-៿]/.test(t);
const workDay = () => new Date(`${toPhnomPenhDateStr(new Date())}T00:00:00.000Z`);
const workMonth = () => new Date(`${toPhnomPenhDateStr(new Date()).slice(0, 7)}-01T00:00:00.000Z`);
const ppTime = (d: Date | null) => (d ? new Date(d.getTime() + 7 * 3600_000).toISOString().slice(11, 16) : '—');
const name = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ''}`.trim();
const day = (d: Date) => d.toISOString().slice(0, 10);

export const WEB_TOPICS = {
  attendance: /\b(late|absent|absence|attendance|check.?ins?|check.?outs?|present|who.{0,20}(in|here|came)|missing)\b|វត្តមាន|យឺត|អវត្តមាន|ចូលធ្វើការ/i,
  leave: /\b(leaves?|days? off|vacation|holiday|sick)\b|ច្បាប់/i,
  overtime: /\b(overtime|ot)\b|ថែមម៉ោង|ម៉ោងបន្ថែម/i,
  payroll: /\b(payroll|salary|salaries|wages?|nssf|net pay|payslips?|pay run)\b|ប្រាក់ខែ|បៀវត្ស/i,
  headcount: /\b(headcount|employees?|staff|team|departments?|hired?|new staff|workers?)\b|បុគ្គលិក|នាយកដ្ឋាន|ក្រុមការងារ/i,
  claims: /\b(claims?|reimburs\w*)\b|សំណង|ទាមទារ/i,
  bills: /\b(bills?|suppliers?|payables?|vendors?|we owe|ap)\b|អ្នកផ្គត់ផ្គង់|ត្រូវបង់/i,
  procurement: /\b(purchase orders?|pos?|purchase requests?|prs?|goods receipts?|grn|3-?way|three.?way|procurement|vendor center|bill tracker)\b|បញ្ជាទិញ|សំណើទិញ|ទទួលទំនិញ|តាមដានវិក្កយបត្រ/i,
  money: /\b(sales?|revenue|orders?|unpaid|owe|receivables?|payments?|income|profit)\b|ការលក់|ចំណូល|ជំពាក់|ប្រាក់ចំណេញ/i,
};

/** Mobile app screens named in shared answers, and where the same thing lives on the web. */
const WEB_ROUTE: Record<string, string> = {
  '/orders': '/app/commerce',
  '/deliveries': '/app/commerce',
  '/customers': '/app/crm',
  '/quotations': '/app/commerce',
  '/products': '/app/stock',
  '/stock': '/app/stock',
  '/warehouses': '/app/stock',
  '/tax': '/app/tax',
  '/procurement': '/app/vendors/vendors',
  '/expenses': '/app/accounting/expenses',
  '/inbox': '/app/sales-inbox',
  '/finance/receivables': '/app/accounting/ar',
  '/finance/payments': '/app/accounting/bank',
  '/reports': '/app/accounting/reports',
  '/approvals': '/app/payroll/leave',
  '/me/leave': '/app/ess/leave',
  '/me/attendance': '/app/ess/attendance',
  '/me/payslips': '/app/ess/payslips',
};

/** Point the link blocks of a shared answer at web pages (dropping any the web has no page for). */
export function toWebLinks(blocks: AssistantBlock[]): AssistantBlock[] {
  return blocks
    .map((b) => {
      if (b.type !== 'links') return b;
      const items = b.items.map((i) => ({ ...i, route: WEB_ROUTE[i.route] ?? (i.route.startsWith('/app/') ? i.route : '') })).filter((i) => i.route);
      return items.length ? { ...b, items } : null;
    })
    .filter((b): b is AssistantBlock => b !== null);
}

// ───────────────────────── Facts (always sent to the model) ─────────────────────────

export async function hrFacts(companyId: string) {
  const today = workDay();
  const [staff, todayRows, leaves, onLeaveToday, overtime, claims, run] = await Promise.all([
    prisma.employee.count({ where: { companyId, status: { in: ['ACTIVE', 'ON_LEAVE'] } } }),
    prisma.attendanceDailySummary.findMany({ where: { companyId, workDate: today }, select: { status: true, lateMinutes: true, firstCheckIn: true } }).catch(() => []),
    prisma.leaveRequest.count({ where: { companyId, status: 'PENDING' } }),
    prisma.leaveRequest.count({ where: { companyId, status: 'APPROVED', startDate: { lte: today }, endDate: { gte: today } } }),
    prisma.overtimeRequest.count({ where: { companyId, status: { in: ['PENDING', 'SUPERVISOR_APPROVED'] } } }),
    prisma.expenseClaim.aggregate({ where: { companyId, status: 'PENDING' }, _count: true, _sum: { amountUsd: true } }),
    prisma.payrollRun.findFirst({ where: { companyId }, orderBy: { periodKey: 'desc' }, select: { periodKey: true, status: true, totalNetUsd: true, totalGrossUsd: true } }),
  ]);
  const checkedIn = todayRows.filter((r) => r.firstCheckIn).length;
  const late = todayRows.filter((r) => r.lateMinutes > 0).length;
  return [
    `Team: ${staff} employees; today ${checkedIn} checked in, ${late} late, ${onLeaveToday} on approved leave (Phnom Penh time).`,
    `Waiting for approval: ${leaves} leave requests, ${overtime} overtime requests, ${claims._count} expense claims (${usd(Number(claims._sum.amountUsd ?? 0))}).`,
    run
      ? `Latest payroll run: ${run.periodKey}, status ${run.status}, gross ${usd(Number(run.totalGrossUsd))}, net ${usd(Number(run.totalNetUsd))}.`
      : 'No payroll run has been made yet.',
  ];
}

export async function payablesFacts(companyId: string) {
  const now = new Date();
  const bills = await prisma.supplierBill.findMany({
    where: { companyId, status: { in: ['APPROVED', 'PARTIAL', 'DRAFT'] } },
    select: { status: true, totalAmount: true, paidAmount: true, dueDate: true },
    take: 1000,
  });
  const open = bills.map((b) => ({ ...b, owed: Number(b.totalAmount) - Number(b.paidAmount) })).filter((b) => b.owed > 0.009 && b.status !== 'DRAFT');
  const overdue = open.filter((b) => b.dueDate && b.dueDate < now);
  const drafts = bills.filter((b) => b.status === 'DRAFT').length;
  return [
    `Supplier bills: ${open.length} approved and unpaid, owing ${usd(open.reduce((s, b) => s + b.owed, 0))}` +
      (overdue.length ? `; ${overdue.length} overdue (${usd(overdue.reduce((s, b) => s + b.owed, 0))}).` : '.') +
      (drafts ? ` ${drafts} bills are still drafts waiting for approval.` : ''),
  ];
}

// ───────────────────────── Tables for HR and money questions ─────────────────────────

export interface WebExtras {
  blocks: AssistantBlock[];
  facts: string[];
  followUps: string[];
  answered: boolean;
}

export async function webExtras(params: { persona: WebPersona; companyId: string; question: string; canHr: boolean; canFinance: boolean }): Promise<WebExtras> {
  const { persona, companyId, question, canHr, canFinance } = params;
  const km = isKhmer(question);
  const L = (en: string, kh: string) => (km ? kh : en);
  const blocks: AssistantBlock[] = [];
  const facts: string[] = [];
  const followUps: string[] = [];
  const links: { label: string; route: string; icon: string }[] = [];
  let answered = false;
  const hrView = canHr && (persona === 'OWNER' || persona === 'HR');
  const moneyView = canFinance && (persona === 'OWNER' || persona === 'ACCOUNTANT');
  const today = workDay();

  if (hrView && WEB_TOPICS.attendance.test(question) && !WEB_TOPICS.payroll.test(question)) {
    answered = true;
    const [rows, staff, leaveToday] = await Promise.all([
      prisma.attendanceDailySummary
        .findMany({
          where: { companyId, workDate: today },
          select: { employeeId: true, status: true, lateMinutes: true, firstCheckIn: true, lastCheckOut: true, employee: { select: { firstName: true, lastName: true, department: true } } },
        })
        .catch(() => []),
      prisma.employee.findMany({ where: { companyId, status: 'ACTIVE' }, select: { id: true, firstName: true, lastName: true, department: true } }),
      prisma.leaveRequest.findMany({ where: { companyId, status: 'APPROVED', startDate: { lte: today }, endDate: { gte: today } }, select: { employeeId: true } }),
    ]);
    const late = rows.filter((r) => r.lateMinutes > 0).sort((a, b) => b.lateMinutes - a.lateMinutes);
    const inIds = new Set(rows.filter((r) => r.firstCheckIn).map((r) => r.employeeId));
    const leaveIds = new Set(leaveToday.map((l) => l.employeeId));
    const notIn = staff.filter((e) => !inIds.has(e.id) && !leaveIds.has(e.id));
    if (late.length) {
      blocks.push({
        type: 'table',
        title: L('Late today', 'មកយឺតថ្ងៃនេះ'),
        columns: [L('Employee', 'បុគ្គលិក'), L('Department', 'នាយកដ្ឋាន'), L('In', 'ចូល'), L('Late', 'យឺត')],
        align: ['left', 'left', 'center', 'right'],
        rows: late.slice(0, 15).map((r) => [name(r.employee), r.employee.department, ppTime(r.firstCheckIn), `${r.lateMinutes}m`]),
        footer: L(`${late.length} late out of ${inIds.size} checked in`, `យឺត ${late.length} នាក់ ក្នុងចំណោម ${inIds.size} នាក់ដែលបានចូល`),
      });
    }
    if (notIn.length) {
      blocks.push({
        type: 'table',
        title: L('Not checked in yet (not on leave)', 'មិនទាន់ចូល (មិនមែនច្បាប់)'),
        columns: [L('Employee', 'បុគ្គលិក'), L('Department', 'នាយកដ្ឋាន')],
        align: ['left', 'left'],
        rows: notIn.slice(0, 15).map((e) => [name(e), e.department]),
        footer: notIn.length > 15 ? L(`and ${notIn.length - 15} more`, `និង ${notIn.length - 15} នាក់ទៀត`) : undefined,
      });
    }
    facts.push(
      `Today: ${inIds.size} of ${staff.length} active employees checked in, ${late.length} late, ${leaveIds.size} on leave, ${notIn.length} not checked in yet` +
        (late.length ? `; most late: ${late.slice(0, 3).map((r) => `${name(r.employee)} ${r.lateMinutes} min`).join(', ')}.` : '.'),
      'Tables of who is late and who has not checked in are shown under the answer.',
    );
    links.push({ label: L('Attendance', 'វត្តមាន'), route: '/app/attendance', icon: 'schedule' });
    followUps.push(L('Who is late most this month?', 'អ្នកណាយឺតច្រើនជាងគេខែនេះ?'), L('Leave requests waiting for approval', 'សំណើច្បាប់កំពុងរង់ចាំ'));

    if (/\b(month|most|often)\b|ខែ|ច្រើន/i.test(question)) {
      const monthRows = await prisma.attendanceDailySummary
        .groupBy({ by: ['employeeId'], where: { companyId, workDate: { gte: workMonth() }, lateMinutes: { gt: 0 } }, _count: true, _sum: { lateMinutes: true }, orderBy: { _sum: { lateMinutes: 'desc' } }, take: 10 })
        .catch(() => []);
      if (monthRows.length) {
        const emps = await prisma.employee.findMany({ where: { id: { in: monthRows.map((r) => r.employeeId) } }, select: { id: true, firstName: true, lastName: true } });
        const byId = new Map(emps.map((e) => [e.id, name(e)]));
        blocks.push({
          type: 'table',
          title: L('Most late this month', 'យឺតច្រើនជាងគេខែនេះ'),
          columns: [L('Employee', 'បុគ្គលិក'), L('Times', 'ដង'), L('Minutes', 'នាទី')],
          align: ['left', 'right', 'right'],
          rows: monthRows.map((r) => [byId.get(r.employeeId) ?? '—', String(r._count), String(r._sum.lateMinutes ?? 0)]),
        });
        facts.push(`Most late this month: ${monthRows.slice(0, 3).map((r) => `${byId.get(r.employeeId)} ${r._count} times, ${r._sum.lateMinutes} min`).join('; ')}.`);
      }
    }
  }

  if (hrView && WEB_TOPICS.leave.test(question)) {
    answered = true;
    const [pending, onLeave] = await Promise.all([
      prisma.leaveRequest.findMany({
        where: { companyId, status: 'PENDING' },
        orderBy: { startDate: 'asc' },
        take: 15,
        select: { leaveType: true, startDate: true, endDate: true, days: true, employee: { select: { firstName: true, lastName: true } } },
      }),
      prisma.leaveRequest.findMany({
        where: { companyId, status: 'APPROVED', endDate: { gte: today }, startDate: { lte: new Date(today.getTime() + 14 * 86400_000) } },
        orderBy: { startDate: 'asc' },
        take: 15,
        select: { leaveType: true, startDate: true, endDate: true, days: true, employee: { select: { firstName: true, lastName: true } } },
      }),
    ]);
    const row = (r: (typeof pending)[number]) => [name(r.employee), r.leaveType, day(r.startDate), day(r.endDate), String(r.days)];
    const cols = [L('Employee', 'បុគ្គលិក'), L('Type', 'ប្រភេទ'), L('From', 'ពី'), L('To', 'ដល់'), L('Days', 'ថ្ងៃ')];
    const align: ('left' | 'right')[] = ['left', 'left', 'left', 'left', 'right'];
    if (pending.length) blocks.push({ type: 'table', title: L('Leave waiting for approval', 'ច្បាប់កំពុងរង់ចាំអនុម័ត'), columns: cols, align, rows: pending.map(row) });
    if (onLeave.length) blocks.push({ type: 'table', title: L('On leave now and in the next 2 weeks', 'ឈប់សម្រាកឥឡូវ និង ២ សប្តាហ៍ខាងមុខ'), columns: cols, align, rows: onLeave.map(row) });
    facts.push(`${pending.length} leave requests wait for approval; ${onLeave.length} approved leaves are now or in the next 2 weeks. Tables are shown under the answer.`);
    links.push({ label: L('Leave management', 'គ្រប់គ្រងច្បាប់'), route: '/app/payroll/leave', icon: 'event_busy' });
  }

  if (hrView && WEB_TOPICS.overtime.test(question)) {
    answered = true;
    const ot = await prisma.overtimeRequest.findMany({
      where: { companyId, status: { in: ['PENDING', 'SUPERVISOR_APPROVED'] } },
      orderBy: { createdAt: 'asc' },
      take: 15,
      select: { requestedHours: true, status: true, createdAt: true, employee: { select: { firstName: true, lastName: true } } },
    });
    if (ot.length) {
      blocks.push({
        type: 'table',
        title: L('Overtime waiting for approval', 'ថែមម៉ោងកំពុងរង់ចាំ'),
        columns: [L('Employee', 'បុគ្គលិក'), L('Hours', 'ម៉ោង'), L('Status', 'ស្ថានភាព'), L('Asked', 'ស្នើ')],
        align: ['left', 'right', 'left', 'left'],
        rows: ot.map((o) => [name(o.employee), String(o.requestedHours), o.status, day(o.createdAt)]),
      });
    }
    facts.push(`${ot.length} overtime requests wait for approval (${ot.reduce((s, o) => s + o.requestedHours, 0)} hours).`);
    links.push({ label: L('Attendance & OT', 'វត្តមាន និងថែមម៉ោង'), route: '/app/attendance', icon: 'more_time' });
  }

  if ((hrView || moneyView) && WEB_TOPICS.payroll.test(question)) {
    answered = true;
    const runs = await prisma.payrollRun.findMany({
      where: { companyId },
      orderBy: { periodKey: 'desc' },
      take: 6,
      select: { periodKey: true, status: true, paymentStatus: true, totalGrossUsd: true, totalTaxUsd: true, totalEmployerNssfUsd: true, totalNetUsd: true },
    });
    if (runs.length) {
      blocks.push({
        type: 'table',
        title: L('Payroll by month', 'ប្រាក់ខែតាមខែ'),
        columns: [L('Month', 'ខែ'), L('Status', 'ស្ថានភាព'), L('Gross', 'សរុប'), L('Tax', 'ពន្ធ'), L('Net', 'សុទ្ធ')],
        align: ['left', 'left', 'right', 'right', 'right'],
        rows: runs.map((r) => [r.periodKey, `${r.status}${r.paymentStatus !== 'UNPAID' ? ` · ${r.paymentStatus}` : ''}`, usd(Number(r.totalGrossUsd)), usd(Number(r.totalTaxUsd)), usd(Number(r.totalNetUsd))]),
      });
      facts.push(
        `Payroll by month (newest first): ${runs.map((r) => `${r.periodKey} ${r.status} gross ${usd(Number(r.totalGrossUsd))} net ${usd(Number(r.totalNetUsd))} employer NSSF ${usd(Number(r.totalEmployerNssfUsd))}`).join('; ')}.`,
      );
    } else {
      facts.push('No payroll run has been made yet.');
    }
    links.push({ label: L('Payroll processing', 'ដំណើរការប្រាក់ខែ'), route: '/app/payroll/runs', icon: 'payments' });
  }

  if ((hrView || moneyView) && WEB_TOPICS.claims.test(question)) {
    answered = true;
    const claims = await prisma.expenseClaim.findMany({
      where: { companyId, status: { in: ['PENDING', 'APPROVED'] } },
      orderBy: { createdAt: 'asc' },
      take: 15,
      select: { category: true, amountUsd: true, status: true, createdAt: true, employee: { select: { firstName: true, lastName: true } } },
    });
    if (claims.length) {
      blocks.push({
        type: 'table',
        title: L('Staff claims not paid yet', 'សំណងបុគ្គលិកមិនទាន់បង់'),
        columns: [L('Employee', 'បុគ្គលិក'), L('Category', 'ប្រភេទ'), L('Amount', 'ទឹកប្រាក់'), L('Status', 'ស្ថានភាព')],
        align: ['left', 'left', 'right', 'left'],
        rows: claims.map((c) => [name(c.employee), c.category, usd(Number(c.amountUsd)), c.status]),
        footer: L(`Total ${usd(claims.reduce((s, c) => s + Number(c.amountUsd), 0))}`, `សរុប ${usd(claims.reduce((s, c) => s + Number(c.amountUsd), 0))}`),
      });
    }
    facts.push(`${claims.length} staff expense claims are not paid yet (pending or approved), ${usd(claims.reduce((s, c) => s + Number(c.amountUsd), 0))} in total.`);
    links.push({ label: L('Expenses', 'ចំណាយ'), route: '/app/accounting/expenses', icon: 'receipt' });
  }

  if (moneyView && WEB_TOPICS.bills.test(question) && !/\b(tax(es)?|vat|wht|gdt)\b|ពន្ធ|អាករ/i.test(question)) {
    answered = true;
    const bills = await prisma.supplierBill.findMany({
      where: { companyId, status: { in: ['APPROVED', 'PARTIAL'] } },
      orderBy: [{ dueDate: 'asc' }],
      take: 200,
      select: { supplierName: true, category: true, totalAmount: true, paidAmount: true, dueDate: true },
    });
    const open = bills.map((b) => ({ ...b, owed: Number(b.totalAmount) - Number(b.paidAmount) })).filter((b) => b.owed > 0.009);
    const total = open.reduce((s, b) => s + b.owed, 0);
    const now = Date.now();
    if (open.length) {
      blocks.push({
        type: 'table',
        title: L('Supplier bills to pay (due soonest first)', 'វិក្កយបត្រអ្នកផ្គត់ផ្គង់ត្រូវបង់'),
        columns: [L('Supplier', 'អ្នកផ្គត់ផ្គង់'), L('Category', 'ប្រភេទ'), L('Due', 'ផុតកំណត់'), L('Owed', 'ត្រូវបង់')],
        align: ['left', 'left', 'left', 'right'],
        rows: open.slice(0, 12).map((b) => [b.supplierName, b.category, b.dueDate ? `${day(b.dueDate)}${b.dueDate.getTime() < now ? ' ⚠' : ''}` : '—', usd(b.owed)]),
        footer: L(`${open.length} bills, ${usd(total)} in total (⚠ overdue)`, `សរុប ${open.length} វិក្កយបត្រ ${usd(total)} (⚠ ហួសកាលកំណត់)`),
      });
    }
    facts.push(`Supplier bills to pay: ${open.length}, ${usd(total)} in total; a table is shown under the answer.`);
    links.push({ label: L('Accounts payable', 'គណនីត្រូវបង់'), route: '/app/accounting/ap', icon: 'request_quote' });
  }

  if (hrView && WEB_TOPICS.headcount.test(question) && !answered) {
    answered = true;
    const [byDept, recent] = await Promise.all([
      prisma.employee.groupBy({ by: ['department'], where: { companyId, status: { in: ['ACTIVE', 'ON_LEAVE'] } }, _count: true, orderBy: { _count: { department: 'desc' } } }),
      prisma.employee.findMany({ where: { companyId, status: { not: 'TERMINATED' } }, orderBy: { hireDate: 'desc' }, take: 5, select: { firstName: true, lastName: true, position: true, hireDate: true } }),
    ]);
    const total = byDept.reduce((s, d) => s + d._count, 0);
    if (byDept.length) {
      blocks.push({
        type: 'table',
        title: L('Employees by department', 'បុគ្គលិកតាមនាយកដ្ឋាន'),
        columns: [L('Department', 'នាយកដ្ឋាន'), L('People', 'ចំនួន')],
        align: ['left', 'right'],
        rows: byDept.map((d) => [d.department, String(d._count)]),
        footer: L(`${total} in total`, `សរុប ${total} នាក់`),
      });
    }
    if (recent.length) {
      blocks.push({
        type: 'table',
        title: L('Newest staff', 'បុគ្គលិកថ្មីៗ'),
        columns: [L('Employee', 'បុគ្គលិក'), L('Position', 'តួនាទី'), L('Started', 'ចាប់ផ្តើម')],
        align: ['left', 'left', 'left'],
        rows: recent.map((e) => [name(e), e.position, day(e.hireDate)]),
      });
    }
    facts.push(`Employees by department: ${byDept.map((d) => `${d.department} ${d._count}`).join(', ')} (${total} in total).`);
    links.push({ label: L('Employee directory', 'បញ្ជីបុគ្គលិក'), route: '/app/payroll/employees', icon: 'badge' });
  }

  // ── Smart Procurement (POs, Purchase Requests, Goods Receipts, Vendors) ──
  if (canFinance && (persona === 'OWNER' || persona === 'ACCOUNTANT') && WEB_TOPICS.procurement.test(question)) {
    answered = true;
    const [pos, prs, vendors] = await Promise.all([
      prisma.purchaseOrder.findMany({ where: { companyId }, orderBy: { createdAt: 'desc' }, take: 8, select: { poNumber: true, vendorName: true, status: true, totalAmount: true } }).catch(() => []),
      prisma.purchaseRequest.findMany({ where: { companyId, status: 'PENDING' }, orderBy: { createdAt: 'desc' }, take: 8, select: { requestNumber: true, requesterName: true, purchaseType: true, estimatedTotal: true } }).catch(() => []),
      prisma.vendor.findMany({ where: { companyId, status: 'ACTIVE' }, orderBy: { companyName: 'asc' }, take: 10, select: { vendorCode: true, companyName: true, paymentTermsDays: true } }).catch(() => []),
    ]);
    if (pos.length) {
      blocks.push({
        type: 'table',
        title: L('Purchase Orders (PO)', 'ប័ណ្ណបញ្ជាទិញ (PO)'),
        columns: [L('PO #', 'លេខ PO'), L('Vendor', 'អ្នកផ្គត់ផ្គង់'), L('Status', 'ស្ថានភាព'), L('Total', 'សរុប')],
        align: ['left', 'left', 'center', 'right'],
        rows: pos.map((p) => [p.poNumber, p.vendorName, p.status, usd(Number(p.totalAmount))]),
      });
    }
    if (prs.length) {
      blocks.push({
        type: 'table',
        title: L('Pending Purchase Requests', 'សំណើទិញកំពុងរង់ចាំអនុម័ត'),
        columns: [L('PR #', 'លេខ PR'), L('Requester', 'អ្នកស្នើ'), L('Type', 'ប្រភេទ'), L('Est. Total', 'ប៉ាន់ស្មាន')],
        align: ['left', 'left', 'left', 'right'],
        rows: prs.map((r) => [r.requestNumber, r.requesterName, r.purchaseType, usd(Number(r.estimatedTotal))]),
      });
    }
    if (!pos.length && !prs.length && vendors.length) {
      blocks.push({
        type: 'table',
        title: L('Active Vendors', 'អ្នកផ្គត់ផ្គង់សកម្ម'),
        columns: [L('Code', 'កូដ'), L('Vendor', 'អ្នកផ្គត់ផ្គង់'), L('Terms', 'លក្ខខណ្ឌ')],
        align: ['left', 'left', 'right'],
        rows: vendors.map((v) => [v.vendorCode, v.companyName, `Net ${v.paymentTermsDays}`]),
      });
    }
    facts.push(`Procurement: ${vendors.length} active vendors, ${pos.length} recent POs, ${prs.length} pending PRs.`);
    links.push({ label: L('Vendor Center', 'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់'), route: '/app/vendors/vendors', icon: 'storefront' });
    links.push({ label: L('Purchase Orders', 'ប័ណ្ណបញ្ជាទិញ'), route: '/app/vendors/orders', icon: 'shopping_bag' });
    links.push({ label: L('Bill Tracker', 'តាមដានវិក្កយបត្រ'), route: '/app/vendors/overview', icon: 'receipt_long' });
    followUps.push(L('Which vendor bills are unpaid or overdue?', 'វិក្កយបត្រអ្នកផ្គត់ផ្គង់ណាខ្លះមិនទាន់បង់?'));
  }

  if (links.length) blocks.push({ type: 'links', items: links.slice(0, 4) });
  return { blocks, facts, followUps: [...new Set(followUps)].slice(0, 3), answered };
}

export const WEB_SUGGESTIONS: Record<WebPersona, { en: string[]; km: string[] }> = {
  OWNER: {
    en: [
      'Sales summary: today vs this month vs last month',
      'Compare sales & products sold by warehouse',
      'Show tax payable report (VAT, 1% PToI, Salary Tax)',
      'What is our profit & gross margin this month?',
      'Who bought the most (Top customers)?',
      'Who owes us the most (A/R aging)?',
      'Show active deliveries, late orders & COD',
      'Stock on hand & stock value by warehouse',
      'Which vendor bills are unpaid or overdue?',
      'Show Purchase Orders, pending PRs & Vendor Center summary',
      'Who is late or absent today?',
    ],
    km: [
      'សង្ខេបការលក់៖ ថ្ងៃនេះ ខែនេះ និងខែមុន',
      'ប្រៀបធៀបការលក់ និងផលិតផលតាមឃ្លាំង',
      'សូមមើលរបាយការណ៍ពន្ធដែលត្រូវបង់',
      'ប្រាក់ចំណេញ និងអត្រាចំណេញខែនេះប៉ុន្មាន?',
      'អ្នកណាគេទិញច្រើនជាងគេ?',
      'អ្នកណាជំពាក់យើងច្រើនជាងគេ?',
      'មើលការដឹកជញ្ជូនកំពុងដំណើរការ និង COD',
      'ស្តុកនៅសល់ និងតម្លៃស្តុកតាមឃ្លាំង',
      'វិក្កយបត្រអ្នកផ្គត់ផ្គង់ណាខ្លះមិនទាន់បង់?',
      'បង្ហាញប័ណ្ណបញ្ជាទិញ (PO) សំណើទិញ និងអ្នកផ្គត់ផ្គង់',
      'ថ្ងៃនេះមានអ្នកណាគេមកយឺត ឬអវត្តមាន?',
    ],
  },
  HR: {
    en: ['Who is late today?', 'Leave requests waiting for approval', 'Overtime waiting for approval', 'Employees by department', 'Payroll by month'],
    km: ['អ្នកណាមកយឺតថ្ងៃនេះ?', 'សំណើច្បាប់កំពុងរង់ចាំ', 'ថែមម៉ោងកំពុងរង់ចាំ', 'បុគ្គលិកតាមនាយកដ្ឋាន', 'ប្រាក់ខែតាមខែ'],
  },
  ACCOUNTANT: {
    en: [
      'Show tax payable report (VAT, 1% PToI, Salary Tax)',
      'What is our profit & gross margin this month?',
      'Who owes us the most?',
      'Payments received this month by method',
      'Supplier bills to pay',
      'Payroll cost by month',
    ],
    km: [
      'សូមមើលរបាយការណ៍ពន្ធដែលត្រូវបង់',
      'ប្រាក់ចំណេញ និងអត្រាចំណេញខែនេះប៉ុន្មាន?',
      'អ្នកណាជំពាក់យើងច្រើនជាងគេ?',
      'ប្រាក់ទទួលបានខែនេះតាមវិធីបង់',
      'វិក្កយបត្រអ្នកផ្គត់ផ្គង់ត្រូវបង់',
      'ថ្លៃប្រាក់ខែតាមខែ',
    ],
  },
  SALES: {
    en: [
      'How are my sales this month?',
      'Compare sales by warehouse',
      'Which of my customers still owe?',
      'Show active deliveries & tracking',
      'What sells best this month?',
      'What is running low on stock?',
    ],
    km: [
      'ការលក់របស់ខ្ញុំខែនេះ?',
      'ប្រៀបធៀបការលក់តាមឃ្លាំង',
      'អតិថិជនណាខ្លះនៅជំពាក់?',
      'មើលការដឹកជញ្ជូន និងលេខតាមដាន',
      'អ្វីលក់ដាច់ជាងគេខែនេះ?',
      'ទំនិញអ្វីជិតអស់?',
    ],
  },
  EMPLOYEE: {
    en: ['How many leave days do I have?', 'Was I late this month?', 'Show my recent pay'],
    km: ['ខ្ញុំនៅសល់ច្បាប់ប៉ុន្មានថ្ងៃ?', 'ខែនេះខ្ញុំយឺតទេ?', 'បង្ហាញប្រាក់ខែថ្មីៗរបស់ខ្ញុំ'],
  },
};
