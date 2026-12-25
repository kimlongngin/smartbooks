import { config } from '../config';
import { thinkingOff, withoutThinking } from './ollamaText';
import { prisma } from './core';
import type { MobilePersona } from './mobileAccess';
import { toPhnomPenhDateStr } from './attendanceEngine';

/**
 * The mobile assistant answers questions about the person's own work from facts the server gathers for their
 * role, never more: an owner sees the business, a seller their own sales and chats, an accountant the money,
 * an employee their own attendance, leave, tasks and pay. The model only phrases the answer; when it is not
 * reachable the person still gets the facts.
 */

const usd = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const OPEN_CHAT = ['NEW', 'REPLIED', 'WAITING'];

function dayStart(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
/** Attendance rows are keyed by the Phnom Penh calendar day, stored as UTC midnight. */
function workDay() {
  return new Date(`${toPhnomPenhDateStr(new Date())}T00:00:00.000Z`);
}
const workMonth = () => new Date(`${toPhnomPenhDateStr(new Date()).slice(0, 7)}-01T00:00:00.000Z`);
/** HH:MM in Phnom Penh time (UTC+7). */
const ppTime = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(11, 16);
function monthStart(d = new Date(), offset = 0) {
  return new Date(d.getFullYear(), d.getMonth() + offset, 1);
}

type OrderRow = { grandTotal: number; paidAmount: number; currency: string; orderDate: Date; status: string };
const usdOnly = <T extends OrderRow>(rows: T[]) => rows.filter((o) => o.currency !== 'KHR');
const sum = (rows: OrderRow[], f: (o: OrderRow) => number) => rows.reduce((s, o) => s + f(o), 0);
const unpaid = (o: OrderRow) => Math.max(0, o.grandTotal - o.paidAmount);

async function salesFacts(companyId: string, sellerId?: string) {
  const now = new Date();
  const where = { companyId, status: { not: 'CANCELLED' }, ...(sellerId ? { sellerId } : {}) };
  const [month, prevMonth, open] = await Promise.all([
    prisma.salesOrder.findMany({ where: { ...where, orderDate: { gte: monthStart(now) } }, select: { grandTotal: true, paidAmount: true, currency: true, orderDate: true, status: true } }),
    prisma.salesOrder.findMany({ where: { ...where, orderDate: { gte: monthStart(now, -1), lt: monthStart(now) } }, select: { grandTotal: true, paidAmount: true, currency: true, orderDate: true, status: true } }),
    prisma.salesOrder.findMany({
      where: { ...where, archivedAt: null },
      select: { orderNumber: true, customerName: true, grandTotal: true, paidAmount: true, currency: true, orderDate: true, status: true },
      orderBy: { orderDate: 'asc' },
      take: 400,
    }),
  ]);
  const m = usdOnly(month);
  const today = m.filter((o) => o.orderDate >= dayStart(now));
  const owing = usdOnly(open).filter((o) => unpaid(o) > 0.009);
  const old = owing.filter((o) => o.orderDate.getTime() < now.getTime() - 30 * 86400_000);
  const facts = [
    `Today: ${today.length} orders, sales ${usd(sum(today, (o) => o.grandTotal))}.`,
    `This month: ${m.length} orders, sales ${usd(sum(m, (o) => o.grandTotal))}, collected ${usd(sum(m, (o) => o.paidAmount))}.`,
    `Last month: ${usdOnly(prevMonth).length} orders, sales ${usd(sum(usdOnly(prevMonth), (o) => o.grandTotal))}.`,
    `Unpaid: ${owing.length} orders owe ${usd(sum(owing, unpaid))}` + (old.length ? `; ${old.length} of them older than 30 days (${usd(sum(old, unpaid))}).` : '.'),
  ];
  const biggest = [...owing].sort((a, b) => unpaid(b) - unpaid(a)).slice(0, 3);
  if (biggest.length) facts.push(`Largest unpaid: ${biggest.map((o) => `${o.orderNumber} ${o.customerName} ${usd(unpaid(o))}`).join('; ')}.`);
  return facts;
}

async function stockFacts(companyId: string) {
  const low = await prisma.product.findMany({
    where: { companyId, status: 'PUBLISHED', trackInventory: true, stockQty: { lte: 5 } },
    select: { name: true, stockQty: true },
    orderBy: { stockQty: 'asc' },
    take: 5,
  });
  return low.length ? [`Low stock (5 or fewer): ${low.map((p) => `${p.name} (${p.stockQty})`).join(', ')}.`] : ['No product is low on stock.'];
}

async function topProducts(companyId: string, sellerId?: string) {
  const rows = await prisma.salesOrderItem.groupBy({
    by: ['productName'],
    where: { order: { companyId, status: { not: 'CANCELLED' }, orderDate: { gte: monthStart() }, ...(sellerId ? { sellerId } : {}) } },
    _sum: { quantity: true, lineTotal: true },
    orderBy: { _sum: { quantity: 'desc' } },
    take: 3,
  });
  return rows.length ? [`Best sellers this month: ${rows.map((r) => `${r.productName} ×${r._sum.quantity ?? 0}`).join(', ')}.`] : [];
}

async function inboxFacts(companyId: string, userId?: string) {
  const [mine, unassigned, allOpen, drafts] = await Promise.all([
    userId ? prisma.salesConversation.count({ where: { companyId, assignedUserId: userId, status: { in: OPEN_CHAT } } }) : Promise.resolve(0),
    prisma.salesConversation.count({ where: { companyId, assignedUserId: null, status: { in: OPEN_CHAT } } }),
    prisma.salesConversation.count({ where: { companyId, status: { in: OPEN_CHAT } } }),
    prisma.aiSalesTurn.count({ where: { companyId, status: 'DRAFT' } }),
  ]);
  return [
    userId
      ? `Customer chats: ${mine} open and assigned to you, ${unassigned} waiting for someone to take them.`
      : `Customer chats: ${allOpen} open, ${unassigned} not assigned to anyone.`,
    `AI reply drafts waiting for approval: ${drafts}.`,
  ];
}

async function ownerFacts(companyId: string) {
  const today = workDay();
  const [leaves, overtime, checkedIn, staff, warehouses, customers, openQuotes, readyDeliv, sentDeliv] = await Promise.all([
    prisma.leaveRequest.count({ where: { companyId, status: 'PENDING' } }),
    prisma.overtimeRequest.count({ where: { companyId, status: { in: ['PENDING', 'SUPERVISOR_APPROVED'] } } }),
    prisma.attendanceDailySummary.count({ where: { companyId, workDate: today, firstCheckIn: { not: null } } }).catch(() => 0),
    prisma.employee.count({ where: { companyId, status: 'ACTIVE' } }),
    prisma.warehouse.findMany({ where: { companyId, isActive: true }, select: { name: true, code: true }, orderBy: { name: 'asc' }, take: 8 }).catch(() => []),
    prisma.customer.count({ where: { companyId, status: { not: 'MERGED' } } }).catch(() => 0),
    prisma.crmQuotation.count({ where: { companyId, status: { in: ['DRAFT', 'SENT'] } } }).catch(() => 0),
    prisma.salesOrder.count({ where: { companyId, status: 'CONFIRMED', archivedAt: null, channel: { notIn: ['POS', 'QR_TABLE'] } } }).catch(() => 0),
    prisma.salesOrder.count({ where: { companyId, status: 'SENT', archivedAt: null } }).catch(() => 0),
  ]);
  return [
    ...(await salesFacts(companyId)),
    ...(await topProducts(companyId)),
    ...(await stockFacts(companyId)),
    ...(await inboxFacts(companyId)),
    warehouses.length ? `Active warehouses (${warehouses.length}): ${warehouses.map((w) => `${w.name} (${w.code})`).join(', ')}.` : 'Single default warehouse.',
    `Customers: ${customers} total; ${openQuotes} open quotations; deliveries: ${readyDeliv} ready to send, ${sentDeliv} on the way.`,
    `Team: ${staff} active employees, ${checkedIn} checked in today; ${leaves} leave and ${overtime} overtime requests waiting for approval.`,
  ];
}

async function accountantFacts(companyId: string) {
  const since = monthStart();
  const payments = await prisma.commercePayment.groupBy({
    by: ['method'],
    where: { companyId, createdAt: { gte: since }, status: { notIn: ['REFUNDED', 'CREDIT_NOTE'] }, currency: { not: 'KHR' } },
    _sum: { amount: true },
    _count: true,
  });
  const byMethod = payments.map((p) => `${p.method} ${usd(p._sum.amount ?? 0)} (${p._count})`).join(', ');
  return [...(await salesFacts(companyId)), byMethod ? `Payments received this month by method: ${byMethod}.` : 'No payments recorded this month yet.'];
}

async function employeeFacts(companyId: string, userId: string, employeeId: string) {
  const since = workMonth();
  const [emp, todayRow, month, pendingLeave, tasks, slip] = await Promise.all([
    prisma.employee.findUnique({ where: { id: employeeId }, select: { firstName: true, lastName: true, position: true, annualLeaveBalance: true, sickLeaveBalance: true } }),
    prisma.attendanceDailySummary.findFirst({ where: { companyId, employeeId, workDate: workDay() } }).catch(() => null),
    prisma.attendanceDailySummary.findMany({ where: { companyId, employeeId, workDate: { gte: since } }, select: { status: true, lateMinutes: true } }).catch(() => []),
    prisma.leaveRequest.count({ where: { companyId, employeeId, status: 'PENDING' } }),
    prisma.crmTask.findMany({ where: { companyId, ownerUserId: userId, status: 'OPEN' }, select: { title: true, dueAt: true }, orderBy: { dueAt: 'asc' }, take: 3 }),
    prisma.payrollRunItem.findFirst({
      where: { companyId, employeeId, payrollRun: { status: { in: ['APPROVED', 'PAID', 'LOCKED'] } } },
      orderBy: { payrollRun: { periodKey: 'desc' } },
      select: { netSalaryUsd: true, payrollRun: { select: { periodKey: true } } },
    }),
  ]);
  const present = month.filter((d) => ['PRESENT', 'LATE', 'HOLIDAY_WORK', 'MISSING_CHECKOUT'].includes(d.status)).length;
  const late = month.filter((d) => d.lateMinutes > 0);
  const facts = [
    `Employee: ${emp ? `${emp.firstName} ${emp.lastName}`.trim() : 'you'}${emp?.position ? `, ${emp.position}` : ''}.`,
    todayRow?.firstCheckIn
      ? `Today: checked in at ${ppTime(todayRow.firstCheckIn)}${todayRow.lastCheckOut ? `, checked out at ${ppTime(todayRow.lastCheckOut)}` : ', not checked out yet'} (Phnom Penh time).`
      : 'Today: not checked in yet.',
    `This month: ${present} days worked, late ${late.length} times (${late.reduce((s, d) => s + d.lateMinutes, 0)} minutes in total).`,
    `Leave balance: annual ${emp?.annualLeaveBalance ?? 0} days, sick ${emp?.sickLeaveBalance ?? 0} days; ${pendingLeave} leave requests waiting for approval.`,
    tasks.length ? `Open tasks: ${tasks.map((t) => t.title + (t.dueAt ? ` (due ${t.dueAt.toISOString().slice(0, 10)})` : '')).join('; ')}.` : 'No open tasks assigned to you.',
  ];
  if (slip) facts.push(`Latest payslip: ${slip.payrollRun.periodKey}, net pay ${usd(Number(slip.netSalaryUsd))}.`);
  return facts;
}

export async function assistantFacts(params: { persona: MobilePersona; companyId: string; userId: string; employeeId: string | null }) {
  const { persona, companyId, userId, employeeId } = params;
  switch (persona) {
    case 'OWNER':
      return ownerFacts(companyId);
    case 'SALES':
      return [...(await salesFacts(companyId, userId)), ...(await topProducts(companyId, userId)), ...(await stockFacts(companyId)), ...(await inboxFacts(companyId, userId))];
    case 'ACCOUNTANT':
      return accountantFacts(companyId);
    case 'EMPLOYEE':
      return employeeId ? employeeFacts(companyId, userId, employeeId) : ['No employee profile is linked to this login.'];
  }
}

const ROLE_LABEL: Record<MobilePersona | 'HR', string> = {
  OWNER: 'the business owner (sees the whole company)',
  HR: 'the HR officer (sees the team: attendance, leave, overtime, staff claims and payroll; not sales or money owed by customers)',
  SALES: 'a sales staff member (sees only their own sales and customer chats)',
  ACCOUNTANT: 'the accountant (sees receivables, payments and sales totals)',
  EMPLOYEE: 'an employee (sees only their own attendance, leave, tasks and pay)',
};

const isKhmer = (text: string) => /[ក-៿]/.test(text);
const isChinese = (text: string) => /[\u4E00-\u9FFF]/.test(text);

export interface AssistantTurn {
  role: 'user' | 'assistant';
  content: string;
}

export async function answerAssistant(params: {
  persona: MobilePersona | 'HR';
  /** Where the question was asked: the phone app (default) or the web dashboard. */
  surface?: 'mobile' | 'web';
  companyName: string;
  userName: string;
  question: string;
  history: AssistantTurn[];
  facts: string[];
  /** Tables or product cards are shown under the answer: the text should only sum them up. */
  hasBlocks?: boolean;
}): Promise<{ reply: string; source: 'ai' | 'summary' }> {
  const km = isKhmer(params.question);
  const zh = !km && isChinese(params.question);
  const system = [
    `You are ${params.surface === 'web' ? 'Suosdey' : 'AutoBooks'}, the business assistant inside the ${params.companyName} ${params.surface === 'web' ? 'web dashboard' : 'mobile app'}.`,
    `You are helping ${params.userName}, who is ${ROLE_LABEL[params.persona]}.`,
    `Today is ${new Date().toISOString().slice(0, 10)}. Amounts are in US dollars.`,
    params.surface === 'web'
      ? 'Answer directly and helpfully from the FACTS below. Never invent numbers, names or dates. Only direct the user to a menu page if the specific data truly is not in the FACTS.'
      : 'Answer directly and helpfully from the FACTS below. Never invent numbers, names or dates. Only direct the user to a screen if the specific data truly is not in the FACTS.',
    'Be concise, clear, and actionable (at most 8 short lines). Use **bold** for key numbers and "- " bullets.',
    ...(params.hasBlocks
      ? ['Interactive tables or product cards with the full breakdown appear right below your message: give a crisp 1–3 line executive summary highlighting the key takeaways without repeating every row.']
      : []),
    km
      ? 'Reply in clear, natural Cambodian Khmer (use normal business terms like អតិថិជន, ពន្ធ, ការលក់, ឃ្លាំង, ស្តុក; never invent strange words). Use the exact numbers and names from FACTS.'
      : zh
        ? 'Reply in clear, natural Simplified Chinese (简体中文) using standard business accounting terms (客户, 供应商, 销售, 库存, 发票, 应付/应收). Use the exact numbers and names from FACTS.'
        : 'Reply in the same language as the question.',
    '',
    'FACTS:',
    ...params.facts.map((f) => `- ${f}`),
  ].join('\n');

  const messages = [
    { role: 'system', content: system },
    ...params.history.slice(-6).map((t) => ({ role: t.role, content: t.content.slice(0, 1000) })),
    { role: 'user', content: params.question },
  ];

  try {
    const res = await fetch(`${config.aiAgent.ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(Math.min(config.aiAgent.timeoutMs, 60_000)),
      body: JSON.stringify({
        model: config.aiAgent.model,
        messages,
        stream: false,
        ...thinkingOff(config.aiAgent.model),
        keep_alive: '30m',
        options: { temperature: 0.2, num_ctx: Math.max(config.aiAgent.contextTokens, 8192), num_predict: 650, repeat_penalty: 1.1 },
      }),
    });
    if (!res.ok) throw new Error(`model ${res.status}`);
    const data = (await res.json()) as { message?: { content?: string } };
    const reply = withoutThinking(data.message?.content ?? '');
    if (!reply) throw new Error('empty answer');
    return { reply, source: 'ai' };
  } catch {
    const head = km ? 'AI មិនអាចប្រើបានទេឥឡូវនេះ។ នេះជាសង្ខេបរបស់អ្នក៖' : 'The AI model is offline right now. Here is your summary:';
    return { reply: [head, ...params.facts.map((f) => `• ${f}`)].join('\n'), source: 'summary' };
  }
}
