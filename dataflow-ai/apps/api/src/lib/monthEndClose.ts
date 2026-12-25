/**
 * Month-End Autopilot — "close the month" from sale to tax payment in one click.
 *
 * evaluateMonthEnd()  → runs every check for a period and scores the books (health score + grade).
 * runMonthEndAutopilot() → applies SAFE fixes automatically (post missing invoices / payments, recognise
 *                          earned tuition, draft the GDT monthly return from the ledger), re-checks and locks
 *                          the period when nothing blocking is left.
 * applyMonthEndFix()   → REVIEW fixes that change money already in the books (payroll re-post, inventory
 *                          adjustment) — only on explicit request.
 * recordTaxPayment()   → books the GDT payment (VAT / prepayment of ToP / ToS) and marks the return paid.
 *
 * Rules: posted journals are never edited — every correction is a new, idempotent, reversible entry.
 */
import type { Prisma as P } from '@dataflow/database';
import { assertPeriodHasEnded } from './postingGaps';
import { codesFor, getAccountMap } from './accountMap';
import { prisma, HttpError } from './core';
import {
  computeProfitAndLoss,
  computeTrialBalance,
  ensurePeriod,
  ensureWorkspaceAccountingSetup,
  postCommercePaymentToLedger,
  postJournalEntry,
  postSalesOrderInvoiceToLedger,
} from './accountingEngine';
import { issueInvoiceFromSalesOrder } from './commerceEngine';
import { calculateCambodiaTaxEstimate, computeDueDate, KH_TAX_RULES, type TaxValidationIssue } from './gdtTaxEngine';
import { getTaxMode } from './taxMode';
import { postPayrollAccrualToLedger } from './payrollEngine';
import { notifyFixApplied, notifyRunResult, notifyTaxPaid } from './monthEndNotifications';

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const money = (n: number) => `$${r2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const DAY = 86_400_000;

export type CheckStatus = 'PASS' | 'WARN' | 'FAIL';
export type CloseStep = 'SALES' | 'RECEIVABLES' | 'PURCHASES' | 'INVENTORY' | 'PAYROLL' | 'TUITION' | 'LEDGER' | 'TAX' | 'CLOSE';
export type FixKind = 'AUTO' | 'REVIEW';

export interface CloseCheckItem {
  id: string;
  label: string;
  detail?: string;
  amount?: number;
  link?: string;
  fixable?: boolean;
}

export interface CloseCheck {
  code: string;
  step: CloseStep;
  title: string;
  titleKm: string;
  status: CheckStatus;
  summary: string;
  summaryKm: string;
  /** Blocking checks must pass before the period can be locked. */
  blocking: boolean;
  fix: FixKind | null;
  fixLabel?: string;
  items: CloseCheckItem[];
  dismissedCount?: number;
}

export interface PeriodBounds {
  periodKey: string;
  start: Date;
  end: Date;
  /** The month has fully ended (closing is allowed). */
  ended: boolean;
  isCurrent: boolean;
}

export function periodBounds(periodKey: string, now = new Date()): PeriodBounds {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodKey)) throw new HttpError(400, 'Period must be YYYY-MM');
  const [y, m] = periodKey.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
  return { periodKey, start, end, ended: now.getTime() > end.getTime(), isCurrent: now >= start && now <= end };
}

export function previousPeriodKey(periodKey: string) {
  const [y, m] = periodKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// ───────────────────────── Ledger helpers ─────────────────────────

/** Net movement per account code inside [from, to], excluding some source types (e.g. the tax payment itself). */
async function ledgerMovements(companyId: string, from: Date | null, to: Date, excludeSourceTypes: string[] = []) {
  const rows = await prisma.journalEntryLine.groupBy({
    by: ['accountId'],
    where: {
      companyId,
      journalEntry: {
        status: { in: ['POSTED', 'REVERSED'] },
        entryDate: { ...(from ? { gte: from } : {}), lte: to },
        ...(excludeSourceTypes.length ? { sourceType: { notIn: excludeSourceTypes } } : {}),
      },
    },
    _sum: { debit: true, credit: true },
  });
  const accounts = await prisma.chartOfAccount.findMany({ where: { companyId }, select: { id: true, code: true, accountType: true } });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out = new Map<string, { debit: number; credit: number; type: string }>();
  for (const r of rows) {
    const a = byId.get(r.accountId);
    if (!a) continue;
    out.set(a.code, { debit: r2(num(r._sum.debit)), credit: r2(num(r._sum.credit)), type: a.accountType });
  }
  return out;
}

/** Tax figures for a month computed from the General Ledger (the same numbers the P&L shows). */
export async function computeTaxFromLedger(companyId: string, periodKey: string) {
  const b = periodBounds(periodKey);
  const mv = await ledgerMovements(companyId, b.start, b.end, ['TAX_PAYMENT']);
  const amap = await getAccountMap(companyId);
  // The built-in account (older entries) plus the company's own account for it (newer entries)
  const net = (code: string, side: 'debit' | 'credit') =>
    r2(
      [...new Set(codesFor(amap, code))].reduce((s, c) => {
        const x = mv.get(c);
        return x ? s + (side === 'debit' ? x.debit - x.credit : x.credit - x.debit) : s;
      }, 0),
    );
  let revenueUsd = 0;
  for (const [, x] of mv) if (x.type === 'REVENUE') revenueUsd += x.credit - x.debit;
  revenueUsd = r2(Math.max(0, revenueUsd));
  const noVat = (await getTaxMode(companyId)) === 'NO_VAT';
  const outputVatUsd = noVat ? 0 : Math.max(0, net('2200', 'credit'));
  const inputVatUsd = noVat ? 0 : Math.max(0, net('1400', 'debit'));
  const payrollExpenseUsd = Math.max(0, net('6100', 'debit'));
  const tosPayableUsd = Math.max(0, net('2410', 'credit'));

  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { taxIdentifier: true } });
  const calc = calculateCambodiaTaxEstimate({
    returnType: 'MONTHLY_TAX',
    grossSalesUsd: revenueUsd,
    taxablePurchasesUsd: r2(inputVatUsd / 0.1),
    payrollExpenseUsd,
    whtBaseUsd: 0,
    companyTin: company?.taxIdentifier,
  });
  // VAT and Tax on Salary come straight from the ledger (actual invoices & payroll), not from a 10% estimate.
  const netVatPayableUsd = r2(Math.max(0, outputVatUsd - inputVatUsd));
  const estimatedTotalTaxUsd = r2(netVatPayableUsd + calc.prepaymentToiUsd + calc.whtPayableUsd + tosPayableUsd);
  const validationIssues: TaxValidationIssue[] = calc.validationIssues.filter((i) => i.code !== 'VAT_CREDIT_CARRYFORWARD');
  if (inputVatUsd > outputVatUsd) {
    validationIssues.push({
      severity: 'WARNING',
      code: 'VAT_CREDIT_CARRYFORWARD',
      field: 'inputVatUsd',
      message: `Input VAT (${money(inputVatUsd)}) exceeds Output VAT (${money(outputVatUsd)}). The excess credit carries forward.`,
    });
  }
  const rule = KH_TAX_RULES[calc.ruleVersionCode] ?? KH_TAX_RULES.KH_TAX_2026_V1;
  return {
    periodKey,
    ruleVersionCode: calc.ruleVersionCode,
    nbcExchangeRate: calc.nbcExchangeRate,
    grossSalesUsd: revenueUsd,
    taxablePurchasesUsd: r2(inputVatUsd / 0.1),
    payrollExpenseUsd,
    whtBaseUsd: 0,
    outputVatUsd,
    inputVatUsd,
    netVatPayableUsd,
    prepaymentToiUsd: calc.prepaymentToiUsd,
    whtPayableUsd: calc.whtPayableUsd,
    tosPayableUsd,
    estimatedTotalTaxUsd,
    estimatedTotalTaxKhr: BigInt(Math.round(estimatedTotalTaxUsd * calc.nbcExchangeRate)),
    validationIssues,
    dueDate: computeDueDate('MONTHLY_TAX', periodKey, rule),
  };
}

async function ensureTaxAccounts(companyId: string) {
  await ensureWorkspaceAccountingSetup(companyId);
  const wanted = [
    { code: '1510', name: 'Prepaid Tax on Profit (1%)', nameKm: 'ពន្ធលើប្រាក់ចំណេញបង់មុន', accountType: 'ASSET', subType: 'GENERAL', normalBalance: 'DEBIT', taxTag: 'PREPAYMENT_TOI' },
    { code: '2410', name: 'Tax on Salary Payable', nameKm: 'ពន្ធលើប្រាក់បៀវត្សរ៍ត្រូវបង់', accountType: 'LIABILITY', subType: 'TAX_PAYABLE', normalBalance: 'CREDIT', taxTag: 'TOS' },
    { code: '2430', name: 'Withholding Tax Payable', nameKm: 'ពន្ធកាត់ទុកត្រូវបង់', accountType: 'LIABILITY', subType: 'TAX_PAYABLE', normalBalance: 'CREDIT', taxTag: 'WHT' },
  ];
  for (const a of wanted) {
    await prisma.chartOfAccount.upsert({
      where: { companyId_code: { companyId, code: a.code } },
      create: { companyId, ...a, isSystem: true },
      update: {},
    });
  }
}

// ───────────────────────── Dismissals (accepted exceptions) ─────────────────────────

async function dismissedKeys(companyId: string, periodKey: string) {
  const events = await prisma.accountingAuditEvent.findMany({
    where: { companyId, action: 'CLOSE_ITEM_DISMISSED', entityType: 'month_end_check', entityId: { startsWith: `${periodKey}:` } },
    select: { entityId: true },
  });
  return new Set(events.map((e) => e.entityId));
}

function applyDismissals(check: CloseCheck, periodKey: string, dismissed: Set<string>) {
  if (!check.items.length || check.status === 'PASS') return check;
  const keep = check.items.filter((i) => !dismissed.has(`${periodKey}:${check.code}:${i.id}`));
  const removed = check.items.length - keep.length;
  if (!removed) return check;
  if (keep.length === 0) {
    return {
      ...check,
      items: [],
      status: 'PASS' as const,
      summary: `${removed} item(s) reviewed and accepted.`,
      summaryKm: `បានពិនិត្យ និងទទួលយក ${removed} ធាតុ។`,
      dismissedCount: removed,
    };
  }
  return { ...check, items: keep, dismissedCount: removed };
}

// ───────────────────────── Checks ─────────────────────────

const ACTIVE_ORDER_STATUSES = ['CONFIRMED', 'FULFILLED'];

async function postedSourceIds(companyId: string, sourceType: string, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = await prisma.journalEntry.findMany({
    where: { companyId, sourceType, sourceId: { in: ids }, status: 'POSTED' },
    select: { sourceId: true },
  });
  return new Set(rows.map((r) => r.sourceId!));
}

async function checkSalesPosted(companyId: string, b: PeriodBounds): Promise<CloseCheck> {
  const setting = await prisma.accountingSetting.findUnique({ where: { companyId } });
  const orders = await prisma.salesOrder.findMany({
    where: { companyId, status: { in: ACTIVE_ORDER_STATUSES }, orderDate: { gte: b.start, lte: b.end }, grandTotal: { gt: 0 } },
    select: { id: true, orderNumber: true, customerName: true, grandTotal: true, invoiceDocumentId: true, orderDate: true },
    orderBy: { orderDate: 'asc' },
  });
  const posted = await postedSourceIds(companyId, 'SALES_ORDER', orders.map((o) => o.id));
  const anyEntry = new Set(
    (
      await prisma.journalEntry.findMany({
        where: { companyId, sourceType: 'SALES_ORDER', sourceId: { in: orders.map((o) => o.id) } },
        select: { sourceId: true },
      })
    ).map((r) => r.sourceId!),
  );
  const missing = orders.filter((o) => !posted.has(o.id));
  const base = {
    code: 'SALES_NOT_POSTED',
    step: 'SALES' as const,
    title: 'Every confirmed sale is invoiced and in the books',
    titleKm: 'ការលក់ដែលបានបញ្ជាក់ទាំងអស់ ត្រូវចេញវិក្កយបត្រ និងកត់ត្រា',
    blocking: true,
  };
  if (!missing.length) {
    return { ...base, status: 'PASS', summary: `${orders.length} confirmed order(s), all posted.`, summaryKm: `ការបញ្ជាទិញ ${orders.length} ទាំងអស់បានកត់ត្រា។`, fix: null, items: [] };
  }
  const total = r2(missing.reduce((s, o) => s + o.grandTotal, 0));
  const autoOff = setting && !setting.autoPostSales;
  return {
    ...base,
    status: 'FAIL',
    summary: autoOff
      ? `${missing.length} order(s) (${money(total)}) are not in the books, and sales auto-posting is turned off in Accounting Settings.`
      : `${missing.length} confirmed order(s) worth ${money(total)} are missing from revenue, VAT and receivables.`,
    summaryKm: `ការបញ្ជាទិញ ${missing.length} (${money(total)}) មិនទាន់កត់ត្រាក្នុងចំណូល អាករ និងគណនីត្រូវទទួល។`,
    fix: autoOff ? null : 'AUTO',
    fixLabel: 'Issue invoices & post',
    items: missing.map((o) => ({
      id: o.id,
      label: `${o.orderNumber} — ${o.customerName}`,
      detail: anyEntry.has(o.id)
        ? 'Its journal was reversed while the order is still active — review the order (cancel it, or re-post manually).'
        : o.invoiceDocumentId
          ? 'Invoice exists, journal missing'
          : 'No invoice yet',
      amount: o.grandTotal,
      link: `/app/commerce?tab=orders&order=${o.id}`,
      fixable: !anyEntry.has(o.id) && !autoOff,
    })),
  };
}

async function checkMargins(companyId: string, b: PeriodBounds): Promise<CloseCheck> {
  const orders = await prisma.salesOrder.findMany({
    where: { companyId, status: { in: ACTIVE_ORDER_STATUSES }, orderDate: { gte: b.start, lte: b.end } },
    select: { subtotal: true, discountAmount: true, items: { select: { productId: true, sku: true, productName: true, quantity: true, unitCost: true, lineTotal: true } } },
  });
  const byProduct = new Map<string, { label: string; qty: number; revenue: number; cost: number }>();
  for (const o of orders) {
    // Spread the order-level discount over its lines so margins are what the customer really paid.
    const factor = o.subtotal > 0 ? Math.max(0, 1 - o.discountAmount / o.subtotal) : 1;
    for (const it of o.items) {
      if (it.unitCost === null || it.unitCost === undefined) continue;
      const key = it.productId ?? it.sku ?? it.productName;
      const cur = byProduct.get(key) ?? { label: `${it.sku ? `${it.sku} — ` : ''}${it.productName}`, qty: 0, revenue: 0, cost: 0 };
      cur.qty += it.quantity;
      cur.revenue += it.lineTotal * factor;
      cur.cost += it.quantity * it.unitCost;
      byProduct.set(key, cur);
    }
  }
  const losers = [...byProduct.entries()].filter(([, v]) => v.revenue < v.cost - 0.009);
  const loss = r2(losers.reduce((s, [, v]) => s + (v.cost - v.revenue), 0));
  return {
    code: 'SALES_BELOW_COST',
    step: 'SALES',
    title: 'Products are sold above their cost',
    titleKm: 'ផលិតផលត្រូវលក់លើសថ្លៃដើម',
    blocking: false,
    fix: null,
    status: losers.length ? 'WARN' : 'PASS',
    summary: losers.length
      ? `${losers.length} product(s) sold below cost this month — ${money(loss)} lost. Check selling prices, discounts or the purchase cost.`
      : byProduct.size
        ? `All ${byProduct.size} product(s) sold at a profit.`
        : 'No costed sales this month.',
    summaryKm: losers.length ? `ផលិតផល ${losers.length} លក់ក្រោមថ្លៃដើម — ខាត ${money(loss)}។` : 'លក់មានប្រាក់ចំណេញ។',
    items: losers.map(([id, v]) => ({
      id,
      label: v.label,
      detail: `${v.qty} sold · avg price ${money(v.revenue / v.qty)} vs cost ${money(v.cost / v.qty)}`,
      amount: r2(v.revenue - v.cost),
      link: '/app/commerce?tab=products',
    })),
  };
}

async function checkPaymentsPosted(companyId: string, b: PeriodBounds): Promise<CloseCheck> {
  const payments = await prisma.commercePayment.findMany({
    where: { companyId, status: { notIn: ['REFUNDED', 'CREDIT_NOTE'] }, amount: { gt: 0 }, createdAt: { gte: b.start, lte: b.end }, order: { status: { in: ACTIVE_ORDER_STATUSES } } },
    select: { id: true, amount: true, method: true, createdAt: true, order: { select: { id: true, orderNumber: true, customerName: true } } },
  });
  const posted = new Set(
    (
      await prisma.journalEntry.findMany({
        where: { companyId, sourceType: 'COMMERCE_PAYMENT', sourceId: { in: payments.map((p) => p.id) } },
        select: { sourceId: true },
      })
    ).map((r) => r.sourceId!),
  );
  const missing = payments.filter((p) => !posted.has(p.id));
  const base = {
    code: 'PAYMENTS_NOT_POSTED',
    step: 'SALES' as const,
    title: 'Customer payments are recorded in Cash & Bank',
    titleKm: 'ការទូទាត់របស់អតិថិជនត្រូវកត់ត្រាក្នុងសាច់ប្រាក់ និងធនាគារ',
    blocking: true,
  };
  if (!missing.length) {
    return { ...base, status: 'PASS', summary: `${payments.length} payment(s) received, all posted.`, summaryKm: `ការទូទាត់ ${payments.length} ទាំងអស់បានកត់ត្រា។`, fix: null, items: [] };
  }
  const total = r2(missing.reduce((s, p) => s + p.amount, 0));
  return {
    ...base,
    status: 'FAIL',
    summary: `${missing.length} payment(s) worth ${money(total)} were received but never posted to Cash/Bank.`,
    summaryKm: `ការទូទាត់ ${missing.length} (${money(total)}) មិនទាន់កត់ត្រាក្នុងសាច់ប្រាក់/ធនាគារ។`,
    fix: 'AUTO',
    fixLabel: 'Post payments',
    items: missing.map((p) => ({ id: p.id, label: `${p.order.orderNumber} — ${p.order.customerName} (${p.method})`, amount: p.amount, fixable: true })),
  };
}

async function checkReceivables(companyId: string): Promise<CloseCheck> {
  const cutoff = new Date(Date.now() - 30 * DAY);
  const orders = await prisma.salesOrder.findMany({
    where: { companyId, status: { in: ACTIVE_ORDER_STATUSES }, paymentStatus: { in: ['UNPAID', 'PARTIAL'] }, orderDate: { lt: cutoff } },
    select: { id: true, orderNumber: true, customerName: true, grandTotal: true, paidAmount: true, orderDate: true },
    orderBy: { orderDate: 'asc' },
    take: 50,
  });
  const base = {
    code: 'AR_OVERDUE',
    step: 'RECEIVABLES' as const,
    title: 'No customer invoices overdue more than 30 days',
    titleKm: 'គ្មានវិក្កយបត្រអតិថិជនហួសកាលកំណត់លើស ៣០ ថ្ងៃ',
    blocking: false,
    fix: null,
  };
  if (!orders.length) return { ...base, status: 'PASS', summary: 'Nothing overdue.', summaryKm: 'គ្មានការហួសកាលកំណត់។', items: [] };
  const total = r2(orders.reduce((s, o) => s + (o.grandTotal - o.paidAmount), 0));
  return {
    ...base,
    status: 'WARN',
    summary: `${orders.length} invoice(s) — ${money(total)} — unpaid for more than 30 days. Follow up to collect cash.`,
    summaryKm: `វិក្កយបត្រ ${orders.length} (${money(total)}) មិនទាន់បង់លើស ៣០ ថ្ងៃ។`,
    items: orders.map((o) => ({
      id: o.id,
      label: `${o.orderNumber} — ${o.customerName}`,
      detail: `${Math.floor((Date.now() - o.orderDate.getTime()) / DAY)} days`,
      amount: r2(o.grandTotal - o.paidAmount),
      link: `/app/commerce?tab=orders&order=${o.id}`,
    })),
  };
}

async function checkBills(companyId: string, b: PeriodBounds): Promise<CloseCheck[]> {
  const [drafts, overdue] = await Promise.all([
    prisma.supplierBill.findMany({
      where: { companyId, status: 'DRAFT', billDate: { gte: b.start, lte: b.end } },
      select: { id: true, billNumber: true, supplierName: true, totalAmount: true },
    }),
    prisma.supplierBill.findMany({
      where: { companyId, status: { in: ['APPROVED', 'PARTIAL'] }, dueDate: { lt: new Date() } },
      select: { id: true, billNumber: true, supplierName: true, totalAmount: true, paidAmount: true, dueDate: true },
      take: 50,
    }),
  ]);
  return [
    {
      code: 'BILLS_DRAFT',
      step: 'PURCHASES',
      title: 'All expenses & supplier bills for the month are approved',
      titleKm: 'ការចំណាយ និងវិក្កយបត្រអ្នកផ្គត់ផ្គង់ទាំងអស់ត្រូវបានអនុម័ត',
      blocking: false,
      fix: null,
      status: drafts.length ? 'WARN' : 'PASS',
      summary: drafts.length
        ? `${drafts.length} draft bill(s) are not in the P&L yet. Approve them so expenses and input VAT are counted.`
        : 'No draft bills waiting.',
      summaryKm: drafts.length ? `វិក្កយបត្រព្រាង ${drafts.length} មិនទាន់នៅក្នុងរបាយការណ៍ចំណេញខាត។` : 'គ្មានវិក្កយបត្រព្រាង។',
      items: drafts.map((x) => ({ id: x.id, label: `${x.billNumber} — ${x.supplierName}`, amount: num(x.totalAmount), link: '/app/accounting/ap' })),
    },
    {
      code: 'BILLS_OVERDUE',
      step: 'PURCHASES',
      title: 'Supplier bills are paid on time',
      titleKm: 'វិក្កយបត្រអ្នកផ្គត់ផ្គង់ត្រូវបង់ទាន់ពេល',
      blocking: false,
      fix: null,
      status: overdue.length ? 'WARN' : 'PASS',
      summary: overdue.length ? `${overdue.length} supplier bill(s) are past due.` : 'Nothing overdue.',
      summaryKm: overdue.length ? `វិក្កយបត្រ ${overdue.length} ហួសកាលកំណត់។` : 'គ្មានការហួសកាលកំណត់។',
      items: overdue.map((x) => ({
        id: x.id,
        label: `${x.billNumber} — ${x.supplierName}`,
        detail: x.dueDate ? `due ${x.dueDate.toISOString().slice(0, 10)}` : undefined,
        amount: r2(num(x.totalAmount) - num(x.paidAmount)),
        link: '/app/accounting/ap',
      })),
    },
  ];
}

async function checkBank(companyId: string, b: PeriodBounds): Promise<CloseCheck> {
  const tx = await prisma.bankTransaction.findMany({
    where: { companyId, status: 'UNMATCHED', txDate: { gte: b.start, lte: b.end } },
    select: { id: true, description: true, amount: true, txDate: true },
    take: 50,
  });
  return {
    code: 'BANK_UNMATCHED',
    step: 'RECEIVABLES',
    title: 'Bank statement lines are matched',
    titleKm: 'ប្រតិបត្តិការធនាគារត្រូវបានផ្គូផ្គង',
    blocking: false,
    fix: null,
    status: tx.length ? 'WARN' : 'PASS',
    summary: tx.length ? `${tx.length} bank line(s) are not matched to any entry.` : 'All bank lines matched (or none imported).',
    summaryKm: tx.length ? `ប្រតិបត្តិការធនាគារ ${tx.length} មិនទាន់ផ្គូផ្គង។` : 'បានផ្គូផ្គងទាំងអស់។',
    items: tx.map((t) => ({ id: t.id, label: t.description ?? 'Bank line', detail: t.txDate.toISOString().slice(0, 10), amount: num(t.amount), link: '/app/accounting/bank' })),
  };
}

export async function inventoryPosition(companyId: string) {
  const [mv, products, issues] = await Promise.all([
    ledgerMovements(companyId, null, new Date()),
    prisma.product.findMany({
      where: { companyId, trackInventory: true },
      select: { id: true, sku: true, name: true, stockQty: true, purchaseCost: true },
    }),
    prisma.inventoryMovement.findMany({
      where: { companyId, movementType: 'SALE_ISSUE', referenceType: 'SALES_ORDER' },
      select: { referenceId: true, quantityDelta: true, unitCost: true },
    }),
  ]);
  // Every inventory account (built-in 1300 and any product-specific stock account)
  const invCodes = new Set(
    (await prisma.chartOfAccount.findMany({ where: { companyId, subType: 'INVENTORY' }, select: { code: true } })).map((a) => a.code),
  );
  const glBalance = r2([...mv.entries()].filter(([code]) => invCodes.has(code)).reduce((s, [, g]) => s + g.debit - g.credit, 0));
  const valuation = r2(products.reduce((s, p) => s + Math.max(0, p.stockQty) * num(p.purchaseCost), 0));
  const missingCost = products.filter((p) => p.stockQty > 0 && !num(p.purchaseCost));

  // Stock already issued to orders whose cost (COGS) is not booked yet — it resolves itself when those orders are invoiced.
  const orderIds = [...new Set(issues.map((i) => i.referenceId).filter((x): x is string => !!x))];
  const activeOrders = new Set(
    (await prisma.salesOrder.findMany({ where: { companyId, id: { in: orderIds }, status: { in: ACTIVE_ORDER_STATUSES } }, select: { id: true } })).map((o) => o.id),
  );
  const cogsPosted = await postedSourceIds(companyId, 'COGS_ISSUE', [...activeOrders]);
  let pendingCogs = 0;
  const pendingOrders = new Set<string>();
  for (const i of issues) {
    if (!i.referenceId || !activeOrders.has(i.referenceId) || cogsPosted.has(i.referenceId)) continue;
    pendingCogs += Math.abs(i.quantityDelta) * num(i.unitCost);
    pendingOrders.add(i.referenceId);
  }
  pendingCogs = r2(pendingCogs);

  // The opposite timing case: an order invoiced before it ships books its full cost (COGS) at invoicing,
  // while the goods stay in stock until fulfilment. That cost is "invoiced, not shipped yet".
  const cogsEntries = await prisma.journalEntry.findMany({
    where: { companyId, sourceType: 'COGS_ISSUE', status: 'POSTED', sourceId: { in: [...activeOrders] } },
    select: { sourceId: true, totalDebit: true },
  });
  const issuedByOrder = new Map<string, number>();
  for (const i of issues) {
    if (i.referenceId) issuedByOrder.set(i.referenceId, (issuedByOrder.get(i.referenceId) ?? 0) + Math.abs(i.quantityDelta) * num(i.unitCost));
  }
  let invoicedNotShipped = 0;
  let unshippedOrderCount = 0;
  for (const e of cogsEntries) {
    const diff = num(e.totalDebit) - (issuedByOrder.get(e.sourceId!) ?? 0);
    if (diff > 0.009) {
      invoicedNotShipped += diff;
      unshippedOrderCount += 1;
    }
  }
  invoicedNotShipped = r2(invoicedNotShipped);
  const gap = r2(glBalance - pendingCogs + invoicedNotShipped - valuation);
  return { glBalance, valuation, pendingCogs, pendingOrderCount: pendingOrders.size, invoicedNotShipped, unshippedOrderCount, gap, missingCost };
}

async function checkInventory(companyId: string, b: PeriodBounds): Promise<CloseCheck[]> {
  const pos = await inventoryPosition(companyId);
  const blocking = b.isCurrent;
  const base = {
    code: 'INVENTORY_GL_GAP',
    step: 'INVENTORY' as const,
    title: 'Stock value in the books matches the stock on hand',
    titleKm: 'តម្លៃស្តុកក្នុងបញ្ជី ត្រូវគ្នានឹងស្តុកជាក់ស្តែង',
    blocking,
  };
  const facts =
    `Books ${money(pos.glBalance)} · stock on hand ${money(pos.valuation)}` +
    (pos.pendingCogs ? ` · ${money(pos.pendingCogs)} shipped on orders not invoiced yet` : '') +
    (pos.invoicedNotShipped ? ` · ${money(pos.invoicedNotShipped)} invoiced but not shipped yet` : '') +
    '.';
  let main: CloseCheck;
  if (Math.abs(pos.gap) < 0.01) {
    const timing = pos.pendingCogs || pos.invoicedNotShipped;
    const when = [
      pos.pendingCogs ? `${pos.pendingOrderCount} shipped order(s) are invoiced` : '',
      pos.invoicedNotShipped ? `${pos.unshippedOrderCount} invoiced order(s) are shipped` : '',
    ]
      .filter(Boolean)
      .join(' and ');
    main = timing
      ? {
          ...base,
          status: 'WARN',
          summary: `${facts} Only a timing difference — it clears when ${when}.`,
          summaryKm: `ភាពខុសគ្នាតាមពេលវេលាប៉ុណ្ណោះ — នឹងត្រូវគ្នានៅពេលចេញវិក្កយបត្រ ឬដឹកជញ្ជូនការបញ្ជាទិញរួច។`,
          fix: null,
          items: [],
        }
      : { ...base, status: 'PASS', summary: facts, summaryKm: `បញ្ជី ${money(pos.glBalance)} = ស្តុក ${money(pos.valuation)}។`, fix: null, items: [] };
  } else {
    main = {
      ...base,
      status: blocking ? 'FAIL' : 'WARN',
      summary: `${facts} Unexplained difference ${money(pos.gap)}${b.isCurrent ? '' : ' (checked against today\'s stock)'}.`,
      summaryKm: `ភាពខុសគ្នាមិនអាចពន្យល់បាន ${money(pos.gap)} រវាងបញ្ជី និងស្តុក។`,
      fix: 'REVIEW',
      fixLabel: pos.gap > 0 ? `Write down ${money(pos.gap)}` : `Write up ${money(-pos.gap)}`,
      items: [{ id: `gap:${pos.gap.toFixed(2)}`, label: 'Inventory valuation adjustment', amount: pos.gap, detail: 'Posts Dr/Cr 5100 COGS vs 1300 Inventory, dated today', fixable: true }],
    };
  }
  const cost: CloseCheck = {
    code: 'INVENTORY_MISSING_COST',
    step: 'INVENTORY',
    title: 'Every product in stock has a purchase cost',
    titleKm: 'ផលិតផលក្នុងស្តុកទាំងអស់មានថ្លៃដើម',
    blocking: false,
    fix: null,
    status: pos.missingCost.length ? 'WARN' : 'PASS',
    summary: pos.missingCost.length
      ? `${pos.missingCost.length} product(s) have stock but no cost — gross profit is overstated when they sell.`
      : 'All stocked products have a cost.',
    summaryKm: pos.missingCost.length ? `ផលិតផល ${pos.missingCost.length} មិនមានថ្លៃដើម។` : 'ផលិតផលទាំងអស់មានថ្លៃដើម។',
    items: pos.missingCost.map((p) => ({ id: p.id, label: `${p.sku} — ${p.name}`, detail: `${p.stockQty} in stock`, link: '/app/commerce?tab=products' })),
  };
  return [main, cost];
}

async function payrollStatus(companyId: string, periodKey: string) {
  const runs = await prisma.payrollRun.findMany({
    where: { companyId, periodKey, status: { in: ['APPROVED', 'POSTED', 'PAID', 'LOCKED'] } },
    select: {
      id: true,
      runNumber: true,
      periodKey: true,
      status: true,
      paymentStatus: true,
      payDate: true,
      totalGrossUsd: true,
      totalNetUsd: true,
      paidTotalUsd: true,
      totalEmployerNssfUsd: true,
    },
    orderBy: { runNumber: 'asc' },
  });
  const entries = await prisma.journalEntry.findMany({
    where: { companyId, sourceId: { in: runs.map((r) => r.id) }, sourceType: { in: ['PAYROLL_ACCRUAL', 'PAYROLL_PAYMENT'] }, status: 'POSTED' },
    select: { sourceId: true, sourceType: true, totalDebit: true },
  });
  return runs.map((r) => {
    const mine = entries.filter((e) => e.sourceId === r.id);
    const accrued = mine.some((e) => e.sourceType === 'PAYROLL_ACCRUAL');
    const paidInBooks = r2(mine.filter((e) => e.sourceType === 'PAYROLL_PAYMENT').reduce((s, e) => s + num(e.totalDebit), 0));
    const isPaid = r.status === 'PAID' || r.paymentStatus === 'PAID' || r.paymentStatus === 'PARTIAL';
    const paidExpected = isPaid ? r2(num(r.paidTotalUsd) || num(r.totalNetUsd)) : 0;
    const paymentGap = r2(Math.max(0, paidExpected - paidInBooks));
    return { run: r, accrued, paidInBooks, paidExpected, paymentGap };
  });
}

async function checkPayroll(companyId: string, b: PeriodBounds): Promise<CloseCheck> {
  const rows = await payrollStatus(companyId, b.periodKey);
  const problems = rows.filter((x) => !x.accrued || x.paymentGap > 0.009);
  const base = {
    code: 'PAYROLL_NOT_POSTED',
    step: 'PAYROLL' as const,
    title: 'Salaries paid are recorded as expenses',
    titleKm: 'ប្រាក់ខែដែលបានបង់ ត្រូវកត់ត្រាជាចំណាយ',
    blocking: true,
  };
  if (!rows.length) return { ...base, status: 'PASS', summary: 'No approved payroll this month.', summaryKm: 'គ្មានបញ្ជីប្រាក់ខែដែលបានអនុម័តក្នុងខែនេះ។', fix: null, items: [] };
  if (!problems.length) return { ...base, status: 'PASS', summary: `${rows.length} payroll run(s), expense and payment both in the books.`, summaryKm: `បញ្ជីប្រាក់ខែ ${rows.length} បានកត់ត្រាត្រឹមត្រូវ។`, fix: null, items: [] };
  return {
    ...base,
    status: 'FAIL',
    summary: `${problems.length} payroll run(s) don't match the books — salary expense is missing from the P&L or a payment is unrecorded.`,
    summaryKm: `បញ្ជីប្រាក់ខែ ${problems.length} មិនត្រូវគ្នានឹងបញ្ជីគណនេយ្យ — ចំណាយប្រាក់ខែបាត់ពីរបាយការណ៍ចំណេញខាត។`,
    fix: 'REVIEW',
    fixLabel: 'Re-post to the books',
    items: problems.map((x) => {
      const parts = [];
      if (!x.accrued) parts.push(`salary expense ${money(num(x.run.totalGrossUsd) + num(x.run.totalEmployerNssfUsd))} not booked (accrual was reversed)`);
      if (x.paymentGap > 0.009) parts.push(`payment ${money(x.paymentGap)} marked paid but not in Cash/Bank`);
      return {
        id: x.run.id,
        label: `${x.run.runNumber} (${x.run.status})`,
        detail: parts.join('; '),
        amount: r2(num(x.run.totalGrossUsd)),
        link: '/app/payroll',
        fixable: true,
      };
    }),
  };
}

async function tuitionToRecognize(companyId: string, b: PeriodBounds) {
  const through = new Date(Math.min(b.end.getTime(), Date.now()));
  const deferred = await prisma.journalEntryLine.findMany({
    where: {
      companyId,
      credit: { gt: 0 },
      account: { code: '2300' },
      journalEntry: { status: 'POSTED', sourceType: 'TUITION_DOC', entryDate: { lte: b.end } },
    },
    select: { credit: true, journalEntry: { select: { sourceId: true } } },
  });
  const byDoc = new Map<string, number>();
  for (const l of deferred) {
    const id = l.journalEntry.sourceId;
    if (id) byDoc.set(id, r2((byDoc.get(id) ?? 0) + num(l.credit)));
  }
  if (!byDoc.size) return [];
  const docIds = [...byDoc.keys()];
  const [enrollments, recognized, docs] = await Promise.all([
    prisma.courseEnrollment.findMany({
      where: { companyId, registrationDocumentId: { in: docIds } },
      select: { registrationDocumentId: true, class: { select: { name: true, startDate: true, endDate: true, status: true } } },
    }),
    prisma.journalEntry.findMany({
      where: { companyId, sourceType: 'TUITION_RECOGNITION', sourceId: { in: docIds }, status: 'POSTED' },
      select: { sourceId: true, totalDebit: true },
    }),
    prisma.generatedDocument.findMany({ where: { id: { in: docIds } }, select: { id: true, title: true } }),
  ]);
  const cls = new Map(enrollments.map((e) => [e.registrationDocumentId!, e.class]));
  const title = new Map(docs.map((d) => [d.id, d.title]));
  const done = new Map<string, number>();
  for (const r of recognized) done.set(r.sourceId!, r2((done.get(r.sourceId!) ?? 0) + num(r.totalDebit)));

  const out: { docId: string; label: string; deferred: number; earned: number; already: number; toPost: number; note: string }[] = [];
  for (const [docId, amount] of byDoc) {
    const c = cls.get(docId);
    let fraction = 0;
    let note = '';
    if (c?.startDate && c?.endDate && c.endDate >= c.startDate) {
      const total = Math.floor((c.endDate.getTime() - c.startDate.getTime()) / DAY) + 1;
      const elapsed = Math.min(total, Math.max(0, Math.floor((through.getTime() - c.startDate.getTime()) / DAY) + 1));
      fraction = elapsed / total;
      note = `${c.name ?? 'Class'}: ${elapsed}/${total} days taught by ${through.toISOString().slice(0, 10)}`;
    } else if (c && ['FINISHED', 'CLOSED'].includes(c.status)) {
      fraction = 1;
      note = `${c.name ?? 'Class'} finished`;
    } else {
      note = c ? `${c.name ?? 'Class'} has no start/end dates` : 'Not linked to a class';
    }
    const earned = r2(amount * fraction);
    const already = done.get(docId) ?? 0;
    out.push({ docId, label: title.get(docId) ?? docId, deferred: amount, earned, already, toPost: r2(earned - already), note });
  }
  return out;
}

async function checkTuition(companyId: string, b: PeriodBounds): Promise<CloseCheck> {
  const rows = await tuitionToRecognize(companyId, b);
  const due = rows.filter((r) => r.toPost > 0.009);
  const base = {
    code: 'TUITION_TO_RECOGNIZE',
    step: 'TUITION' as const,
    title: 'Tuition is recognised as income as classes are taught',
    titleKm: 'ថ្លៃសិក្សាត្រូវទទួលស្គាល់ជាចំណូលតាមការបង្រៀន',
    blocking: true,
  };
  const deferredTotal = r2(rows.reduce((s, r) => s + r.deferred - r.already, 0));
  if (!due.length) {
    return {
      ...base,
      status: 'PASS',
      summary: rows.length ? `${money(deferredTotal)} still deferred for classes not taught yet — correct.` : 'No deferred tuition.',
      summaryKm: rows.length ? `${money(deferredTotal)} នៅតែពន្យារសម្រាប់ថ្នាក់មិនទាន់បង្រៀន — ត្រឹមត្រូវ។` : 'គ្មានថ្លៃសិក្សាពន្យារ។',
      fix: null,
      items: [],
    };
  }
  const total = r2(due.reduce((s, r) => s + r.toPost, 0));
  return {
    ...base,
    status: 'FAIL',
    summary: `${money(total)} of tuition has been earned this month but is still sitting in Deferred Revenue.`,
    summaryKm: `ថ្លៃសិក្សា ${money(total)} បានរកបានក្នុងខែនេះ ប៉ុន្តែនៅក្នុងចំណូលពន្យារ។`,
    fix: 'AUTO',
    fixLabel: 'Recognise earned tuition',
    items: due.map((r) => ({ id: r.docId, label: r.label, detail: r.note, amount: r.toPost, fixable: true })),
  };
}

async function checkLedger(companyId: string, b: PeriodBounds): Promise<CloseCheck[]> {
  const tb = await computeTrialBalance(companyId, { to: b.end });
  // Inventory (1300) has its own, more precise check above.
  const odd = tb.rows.filter((r) => ['ASSET', 'LIABILITY', 'EQUITY'].includes(r.accountType) && r.subType !== 'INVENTORY' && r.balance < -0.009);
  return [
    {
      code: 'TRIAL_BALANCE',
      step: 'LEDGER',
      title: 'Debits equal credits (trial balance)',
      titleKm: 'ឥណពន្ធស្មើឥណទាន (តារាងតុល្យភាព)',
      blocking: true,
      fix: null,
      status: tb.isBalanced ? 'PASS' : 'FAIL',
      summary: tb.isBalanced ? `Balanced at ${money(tb.totalDebits)}.` : `Out of balance by ${money(tb.totalDebits - tb.totalCredits)} — contact support.`,
      summaryKm: tb.isBalanced ? 'តុល្យភាពត្រឹមត្រូវ។' : 'មិនស្មើគ្នា។',
      items: [],
    },
    {
      code: 'ODD_BALANCES',
      step: 'LEDGER',
      title: 'No account has an impossible (negative) balance',
      titleKm: 'គ្មានគណនីណាមានសមតុល្យអវិជ្ជមានមិនប្រក្រតី',
      blocking: false,
      fix: null,
      status: odd.length ? 'WARN' : 'PASS',
      summary: odd.length
        ? `${odd.length} account(s) have a negative balance, usually a sign that one side of a transaction is missing.`
        : 'All balances look normal.',
      summaryKm: odd.length ? `គណនី ${odd.length} មានសមតុល្យអវិជ្ជមាន។` : 'សមតុល្យធម្មតា។',
      items: odd.map((r) => ({ id: r.code, label: `${r.code} ${r.name}`, amount: r.balance, link: `/app/accounting/ledger` })),
    },
  ];
}

async function checkTax(companyId: string, b: PeriodBounds) {
  const [company, ret, ledgerTax] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { taxIdentifier: true } }),
    prisma.taxReturn.findUnique({ where: { companyId_returnType_periodKey: { companyId, returnType: 'MONTHLY_TAX', periodKey: b.periodKey } } }),
    computeTaxFromLedger(companyId, b.periodKey),
  ]);
  const checks: CloseCheck[] = [];
  checks.push({
    code: 'TAX_PROFILE',
    step: 'TAX',
    title: 'Company tax ID (TIN) is set',
    titleKm: 'លេខអត្តសញ្ញាណកម្មសារពើពន្ធ (TIN) ត្រូវបានកំណត់',
    blocking: false,
    fix: null,
    status: company?.taxIdentifier?.trim() ? 'PASS' : 'WARN',
    summary: company?.taxIdentifier?.trim() ? `TIN ${company.taxIdentifier}` : 'Add your GDT TIN in Company Profile — the return cannot be filed without it.',
    summaryKm: company?.taxIdentifier?.trim() ? `TIN ${company.taxIdentifier}` : 'សូមបញ្ចូល TIN ក្នុងប្រវត្តិក្រុមហ៊ុន។',
    items: [],
  });

  const filed = ret && (ret.status === 'FILED_CONFIRMED' || ret.status === 'PAID_CONFIRMED');
  const stale = ret && !filed && Math.abs(ret.estimatedTotalTaxUsd - ledgerTax.estimatedTotalTaxUsd) > 0.009;
  const fromLedger = ret && (ret.sourceSummary as Record<string, unknown> | null)?.source === 'GENERAL_LEDGER';
  const returnCheck: CloseCheck = {
    code: 'TAX_RETURN',
    step: 'TAX',
    title: 'Monthly tax return is prepared from the books',
    titleKm: 'លិខិតប្រកាសពន្ធប្រចាំខែ ត្រូវរៀបចំពីបញ្ជីគណនេយ្យ',
    blocking: false,
    fix: filed ? null : 'AUTO',
    fixLabel: ret ? 'Refresh from the books' : 'Prepare return',
    status: filed ? 'PASS' : !ret ? (b.ended ? 'FAIL' : 'WARN') : stale || !fromLedger ? 'FAIL' : 'PASS',
    summary: filed
      ? `Filed with GDT (${ret!.officialFilingRef ?? 'confirmed'}).`
      : !ret
        ? `Not prepared yet. Estimated tax ${money(ledgerTax.estimatedTotalTaxUsd)}.`
        : stale || !fromLedger
          ? `Out of date: return says ${money(ret.estimatedTotalTaxUsd)}, the books say ${money(ledgerTax.estimatedTotalTaxUsd)}.`
          : `Ready: ${money(ret.estimatedTotalTaxUsd)} (${ret.status.replace(/_/g, ' ').toLowerCase()}).`,
    summaryKm: filed ? 'បានដាក់ជូនអគ្គនាយកដ្ឋានពន្ធដារ។' : !ret ? `មិនទាន់រៀបចំ។ ពន្ធប៉ាន់ស្មាន ${money(ledgerTax.estimatedTotalTaxUsd)}។` : stale ? 'ហួសសម័យ — ត្រូវធ្វើបច្ចុប្បន្នភាព។' : `រួចរាល់៖ ${money(ret.estimatedTotalTaxUsd)}។`,
    items: [],
  };
  checks.push(returnCheck);

  const paid = ret?.paymentStatus === 'PAID';
  const amount = ret ? ret.estimatedTotalTaxUsd : ledgerTax.estimatedTotalTaxUsd;
  const overdue = Date.now() > ledgerTax.dueDate.getTime();
  checks.push({
    code: 'TAX_PAYMENT',
    step: 'TAX',
    title: 'Tax is paid to GDT and recorded',
    titleKm: 'ពន្ធត្រូវបានបង់ទៅអគ្គនាយកដ្ឋានពន្ធដារ និងកត់ត្រា',
    blocking: false,
    fix: paid || !ret || amount <= 0 ? null : 'REVIEW',
    fixLabel: 'Record tax payment',
    status: paid || (ret && amount <= 0) ? 'PASS' : overdue ? 'FAIL' : 'WARN',
    summary: paid
      ? `Paid ${ret!.officialPaidAt ? ret!.officialPaidAt.toISOString().slice(0, 10) : ''} (ref ${ret!.officialPaymentRef ?? '—'}).`
      : ret && amount <= 0
        ? 'Nil return — nothing to pay (still file it on time).'
        : `${money(amount)} due by ${ledgerTax.dueDate.toISOString().slice(0, 10)}${overdue ? ' — OVERDUE' : ''}.`,
    summaryKm: paid ? 'បានបង់។' : `${money(amount)} ត្រូវបង់មុន ${ledgerTax.dueDate.toISOString().slice(0, 10)}${overdue ? ' — ហួសកាលកំណត់' : ''}។`,
    items: [],
  });
  return { checks, ret, ledgerTax };
}

// ───────────────────────── Evaluate ─────────────────────────

const STEP_ORDER: CloseStep[] = ['SALES', 'RECEIVABLES', 'PURCHASES', 'INVENTORY', 'PAYROLL', 'TUITION', 'LEDGER', 'TAX', 'CLOSE'];

export function scoreChecks(checks: CloseCheck[]) {
  let total = 0;
  let got = 0;
  for (const c of checks) {
    const w = c.blocking ? 3 : 1;
    total += w;
    got += c.status === 'PASS' ? w : c.status === 'WARN' ? w / 2 : 0;
  }
  const score = total ? Math.round((got / total) * 100) : 100;
  const blockers = checks.filter((c) => c.blocking && c.status === 'FAIL').length;
  const grade = blockers ? (score >= 60 ? 'C' : 'D') : score >= 90 ? 'A' : score >= 75 ? 'B' : 'C';
  const label: Record<string, { en: string; km: string }> = {
    A: { en: 'Excellent — books are complete and ready to file', km: 'ល្អណាស់ — បញ្ជីពេញលេញ និងរួចរាល់សម្រាប់ដាក់ពន្ធ' },
    B: { en: 'Good — a few small items to review', km: 'ល្អ — មានធាតុតូចៗមួយចំនួនត្រូវពិនិត្យ' },
    C: { en: 'Needs attention — some numbers are not reliable yet', km: 'ត្រូវយកចិត្តទុកដាក់ — តួលេខខ្លះមិនទាន់គួរឱ្យទុកចិត្ត' },
    D: { en: 'Not reliable — important transactions are missing', km: 'មិនគួរឱ្យទុកចិត្ត — ប្រតិបត្តិការសំខាន់ៗបាត់' },
  };
  return { score, grade, gradeLabel: label[grade].en, gradeLabelKm: label[grade].km, blockers };
}

export async function evaluateMonthEnd(companyId: string, periodKey: string) {
  await ensureWorkspaceAccountingSetup(companyId);
  const b = periodBounds(periodKey);
  const period = await ensurePeriod(companyId, periodKey);
  const [sales, margins, payments, ar, bills, bank, inventory, payroll, tuition, ledger, tax, dismissed] = await Promise.all([
    checkSalesPosted(companyId, b),
    checkMargins(companyId, b),
    checkPaymentsPosted(companyId, b),
    checkReceivables(companyId),
    checkBills(companyId, b),
    checkBank(companyId, b),
    checkInventory(companyId, b),
    checkPayroll(companyId, b),
    checkTuition(companyId, b),
    checkLedger(companyId, b),
    checkTax(companyId, b),
    dismissedKeys(companyId, periodKey),
  ]);

  const closed = period.status === 'CLOSED' || period.status === 'LOCKED';
  const closeCheck: CloseCheck = {
    code: 'PERIOD_LOCKED',
    step: 'CLOSE',
    title: 'Month is closed and locked',
    titleKm: 'ខែត្រូវបានបិទ និងចាក់សោ',
    blocking: false,
    fix: null,
    status: closed ? 'PASS' : 'WARN',
    summary: closed
      ? `Closed by ${period.closedByName ?? 'admin'} on ${period.closedAt?.toISOString().slice(0, 10) ?? ''}.`
      : b.ended
        ? 'Ready to lock once nothing blocking is left.'
        : 'Month still running — it can be locked after the last day.',
    summaryKm: closed ? 'បានបិទ។' : b.ended ? 'អាចចាក់សោបាន នៅពេលគ្មានបញ្ហាធំ។' : 'ខែកំពុងដំណើរការ។',
    items: [],
  };

  const checks = [sales, payments, margins, ar, bank, ...bills, ...inventory, payroll, tuition, ...ledger, ...tax.checks, closeCheck]
    .map((c) => applyDismissals(c, periodKey, dismissed))
    .sort((x, y) => STEP_ORDER.indexOf(x.step) - STEP_ORDER.indexOf(y.step));

  const [pnl, prevPnl] = await Promise.all([
    computeProfitAndLoss(companyId, { from: b.start, to: b.end }),
    (() => {
      const pb = periodBounds(previousPeriodKey(periodKey));
      return computeProfitAndLoss(companyId, { from: pb.start, to: pb.end });
    })(),
  ]);

  const pick = (p: typeof pnl) => ({
    totalRevenue: p.totalRevenue,
    totalCogs: p.totalCogs,
    grossProfit: p.grossProfit,
    totalOperatingExpenses: p.totalOperatingExpenses,
    profitBeforeTax: p.profitBeforeTax,
    estimatedTaxOnProfit: p.estimatedTaxOnProfit,
    profitAfterTax: p.profitAfterTax,
    grossMarginPct: p.grossMarginPct,
    netMarginPct: p.netMarginPct,
  });

  return {
    period: { id: period.id, periodKey, status: period.status, start: b.start, end: b.end, ended: b.ended, isCurrent: b.isCurrent, closedAt: period.closedAt, closedByName: period.closedByName },
    health: scoreChecks(checks),
    checks,
    pnl: pick(pnl),
    previous: { periodKey: previousPeriodKey(periodKey), ...pick(prevPnl) },
    tax: {
      ...tax.ledgerTax,
      estimatedTotalTaxKhr: Number(tax.ledgerTax.estimatedTotalTaxKhr),
      returnId: tax.ret?.id ?? null,
      returnStatus: tax.ret?.status ?? null,
      paymentStatus: tax.ret?.paymentStatus ?? null,
      returnTotalUsd: tax.ret?.estimatedTotalTaxUsd ?? null,
      officialFilingRef: tax.ret?.officialFilingRef ?? null,
      officialPaymentRef: tax.ret?.officialPaymentRef ?? null,
      officialPaidAt: tax.ret?.officialPaidAt ?? null,
    },
  };
}

// ───────────────────────── Fixes ─────────────────────────

export interface Actor {
  id: string;
  name: string;
}

interface FixResult {
  code: string;
  fixed: number;
  failed: number;
  messages: string[];
}

async function fixSales(companyId: string, check: CloseCheck, actor: Actor, onlyId?: string): Promise<FixResult> {
  const res: FixResult = { code: check.code, fixed: 0, failed: 0, messages: [] };
  for (const it of check.items.filter((i) => i.fixable && (!onlyId || i.id === onlyId))) {
    try {
      const order = await prisma.salesOrder.findFirst({ where: { id: it.id, companyId }, select: { invoiceDocumentId: true, orderNumber: true } });
      if (!order) continue;
      if (!order.invoiceDocumentId) await issueInvoiceFromSalesOrder(companyId, it.id, actor.id, actor.name);
      // issueInvoice swallows ledger errors — post (idempotently) so a failure surfaces here.
      const je = await postSalesOrderInvoiceToLedger(companyId, it.id, actor.id, actor.name);
      if (!je) throw new Error('posting is turned off or the order total is zero');
      res.fixed += 1;
      res.messages.push(`${order.orderNumber}: invoiced and posted (${je.entryNumber})`);
    } catch (e) {
      res.failed += 1;
      res.messages.push(`${it.label}: ${(e as Error).message}`);
    }
  }
  return res;
}

async function fixPayments(companyId: string, check: CloseCheck, actor: Actor): Promise<FixResult> {
  const res: FixResult = { code: check.code, fixed: 0, failed: 0, messages: [] };
  for (const it of check.items.filter((i) => i.fixable)) {
    try {
      const p = await prisma.commercePayment.findFirst({
        where: { id: it.id, companyId },
        include: { order: { select: { id: true, orderNumber: true, customerName: true, currency: true } } },
      });
      if (!p) continue;
      const je = await postCommercePaymentToLedger(
        companyId,
        p.order,
        { id: p.id, amount: p.amount, method: p.method, reference: p.reference, paidAt: p.createdAt, ledgerAccountCode: p.ledgerAccountCode },
        actor.id,
        actor.name,
      );
      if (!je) throw new Error('payment auto-posting is turned off in Accounting Settings');
      res.fixed += 1;
      res.messages.push(`${p.order.orderNumber}: payment posted (${je.entryNumber})`);
    } catch (e) {
      res.failed += 1;
      res.messages.push(`${it.label}: ${(e as Error).message}`);
    }
  }
  return res;
}

async function fixTuition(companyId: string, b: PeriodBounds, actor: Actor): Promise<FixResult> {
  const res: FixResult = { code: 'TUITION_TO_RECOGNIZE', fixed: 0, failed: 0, messages: [] };
  const rows = (await tuitionToRecognize(companyId, b)).filter((r) => r.toPost > 0.009);
  const entryDate = new Date(Math.min(b.end.getTime(), Date.now()));
  for (const r of rows) {
    try {
      const je = await postJournalEntry({
        companyId,
        journalCode: 'GJ',
        entryDate,
        description: `Tuition earned ${b.periodKey} — ${r.label}`,
        reference: r.label.slice(0, 60),
        sourceType: 'TUITION_RECOGNITION',
        sourceId: r.docId,
        idempotencyKey: `acct:tuition-rec:${r.docId}:${r.earned.toFixed(2)}`,
        actorId: actor.id,
        actorName: actor.name,
        lines: [
          { accountCode: '2300', debit: r.toPost, credit: 0, description: `Release deferred tuition (${r.note})` },
          { accountCode: '4200', debit: 0, credit: r.toPost, description: `Tuition revenue earned — ${b.periodKey}` },
        ],
      });
      res.fixed += 1;
      res.messages.push(`${money(r.toPost)} recognised (${je.entryNumber})`);
    } catch (e) {
      res.failed += 1;
      res.messages.push(`${r.label}: ${(e as Error).message}`);
    }
  }
  return res;
}

export async function prepareTaxReturnFromLedger(companyId: string, periodKey: string, actor: Actor) {
  const t = await computeTaxFromLedger(companyId, periodKey);
  const existing = await prisma.taxReturn.findUnique({
    where: { companyId_returnType_periodKey: { companyId, returnType: 'MONTHLY_TAX', periodKey } },
  });
  if (existing && (existing.status === 'FILED_CONFIRMED' || existing.status === 'PAID_CONFIRMED')) {
    throw new HttpError(409, `The ${periodKey} return is already filed with GDT and locked.`);
  }
  const status = t.validationIssues.some((i) => i.severity === 'ERROR') ? 'DRAFT' : 'VALIDATED';
  const data = {
    ruleVersionCode: t.ruleVersionCode,
    dueDate: t.dueDate,
    status: status as 'DRAFT' | 'VALIDATED',
    sourceSummary: {
      source: 'GENERAL_LEDGER',
      preparedBy: 'MONTH_END_AUTOPILOT',
      preparedAt: new Date().toISOString(),
      revenueUsd: t.grossSalesUsd,
      outputVatUsd: t.outputVatUsd,
      inputVatUsd: t.inputVatUsd,
      tosFromPayrollUsd: t.tosPayableUsd,
    } as P.InputJsonValue,
    nbcExchangeRate: t.nbcExchangeRate,
    grossSalesUsd: t.grossSalesUsd,
    taxablePurchasesUsd: t.taxablePurchasesUsd,
    payrollExpenseUsd: t.payrollExpenseUsd,
    whtBaseUsd: 0,
    outputVatUsd: t.outputVatUsd,
    inputVatUsd: t.inputVatUsd,
    netVatPayableUsd: t.netVatPayableUsd,
    prepaymentToiUsd: t.prepaymentToiUsd,
    whtPayableUsd: t.whtPayableUsd,
    tosPayableUsd: t.tosPayableUsd,
    estimatedTotalTaxUsd: t.estimatedTotalTaxUsd,
    estimatedTotalTaxKhr: t.estimatedTotalTaxKhr,
    validationIssues: t.validationIssues as unknown as P.InputJsonValue,
  };
  const ret = await prisma.taxReturn.upsert({
    where: { companyId_returnType_periodKey: { companyId, returnType: 'MONTHLY_TAX', periodKey } },
    create: { companyId, createdById: actor.id, returnType: 'MONTHLY_TAX', periodKey, ...data },
    update: data,
  });
  return { ret, created: !existing };
}

async function closePeriod(companyId: string, periodKey: string, actor: Actor, health: ReturnType<typeof scoreChecks>) {
  assertPeriodHasEnded(periodKey);
  const period = await ensurePeriod(companyId, periodKey);
  const updated = await prisma.accountingPeriod.update({
    where: { id: period.id },
    data: { status: 'CLOSED', closedById: actor.id, closedByName: actor.name, closedAt: new Date() },
  });
  await prisma.accountingAuditEvent.create({
    data: {
      companyId,
      action: 'PERIOD_CLOSED',
      entityType: 'accounting_period',
      entityId: period.id,
      actorId: actor.id,
      actorName: actor.name,
      details: { periodKey, via: 'MONTH_END_AUTOPILOT', healthScore: health.score, grade: health.grade } as P.InputJsonValue,
    },
  });
  return updated;
}

/** One click: apply every SAFE fix in order, re-check, and lock the month if nothing blocking is left. */
export async function runMonthEndAutopilot(companyId: string, periodKey: string, actor: Actor, opts: { lock?: boolean } = {}) {
  const b = periodBounds(periodKey);
  const before = await evaluateMonthEnd(companyId, periodKey);
  if (before.period.status === 'CLOSED' || before.period.status === 'LOCKED') {
    throw new HttpError(409, `${periodKey} is already closed. Reopen it in Period Closing to make changes.`);
  }
  const find = (code: string) => before.checks.find((c) => c.code === code)!;
  const actions: { code: string; title: string; result: 'DONE' | 'PARTIAL' | 'FAILED' | 'NOTHING_TO_DO'; messages: string[] }[] = [];
  const record = (check: CloseCheck, r: FixResult | null) => {
    if (!r || (r.fixed === 0 && r.failed === 0)) {
      actions.push({ code: check.code, title: check.title, result: 'NOTHING_TO_DO', messages: [] });
      return;
    }
    actions.push({ code: check.code, title: check.title, result: r.failed === 0 ? 'DONE' : r.fixed ? 'PARTIAL' : 'FAILED', messages: r.messages });
  };

  // 1. Sales → invoices & revenue, 2. Collections → cash, 3. Tuition earned. (Order matters: the tax return uses the result.)
  const sales = find('SALES_NOT_POSTED');
  record(sales, sales.status !== 'PASS' && sales.fix === 'AUTO' ? await fixSales(companyId, sales, actor) : null);
  const pays = find('PAYMENTS_NOT_POSTED');
  record(pays, pays.status !== 'PASS' && pays.fix === 'AUTO' ? await fixPayments(companyId, pays, actor) : null);
  const tuition = find('TUITION_TO_RECOGNIZE');
  record(tuition, tuition.status !== 'PASS' ? await fixTuition(companyId, b, actor) : null);

  // 4. Tax return from the (now complete) ledger.
  const taxCheck = find('TAX_RETURN');
  if (taxCheck.fix === 'AUTO') {
    try {
      const { ret, created } = await prepareTaxReturnFromLedger(companyId, periodKey, actor);
      actions.push({
        code: 'TAX_RETURN',
        title: taxCheck.title,
        result: 'DONE',
        messages: [`${created ? 'Prepared' : 'Refreshed'} the ${periodKey} monthly return: ${money(ret.estimatedTotalTaxUsd)} (${ret.status.toLowerCase()}).`],
      });
    } catch (e) {
      actions.push({ code: 'TAX_RETURN', title: taxCheck.title, result: 'FAILED', messages: [(e as Error).message] });
    }
  } else {
    actions.push({ code: 'TAX_RETURN', title: taxCheck.title, result: 'NOTHING_TO_DO', messages: [] });
  }

  // 5. Re-check, then lock if allowed.
  let after = await evaluateMonthEnd(companyId, periodKey);
  let locked = false;
  const wantLock = opts.lock !== false;
  if (wantLock && b.ended && after.health.blockers === 0) {
    await closePeriod(companyId, periodKey, actor, after.health);
    locked = true;
    after = await evaluateMonthEnd(companyId, periodKey);
  }
  const needsReview = after.checks.filter((c) => c.status !== 'PASS' && c.fix === 'REVIEW').map((c) => c.code);
  await prisma.accountingAuditEvent.create({
    data: {
      companyId,
      action: 'MONTH_END_AUTOPILOT_RUN',
      entityType: 'accounting_period',
      entityId: after.period.id,
      actorId: actor.id,
      actorName: actor.name,
      details: { periodKey, scoreBefore: before.health.score, scoreAfter: after.health.score, locked, actions, needsReview } as unknown as P.InputJsonValue,
    },
  });
  await notifyRunResult(companyId, periodKey, {
    actions,
    locked,
    scoreBefore: before.health.score,
    scoreAfter: after.health.score,
    grade: after.health.grade,
    blockers: after.health.blockers,
    checks: after.checks,
    tax: { estimatedTotalTaxUsd: after.tax.estimatedTotalTaxUsd, dueDate: after.tax.dueDate },
    ended: b.ended,
  }).catch(() => {});
  return {
    actions,
    locked,
    lockSkippedReason: locked ? null : !wantLock ? 'Lock not requested' : !b.ended ? 'The month has not ended yet' : after.health.blockers ? `${after.health.blockers} blocking item(s) need review` : null,
    scoreBefore: before.health.score,
    state: after,
  };
}

/** REVIEW fixes — they change money already in the books, so they only run on explicit request. */
export async function applyMonthEndFix(companyId: string, periodKey: string, code: string, itemId: string | undefined, actor: Actor) {
  const b = periodBounds(periodKey);
  const period = await ensurePeriod(companyId, periodKey);
  if (period.status === 'CLOSED' || period.status === 'LOCKED') throw new HttpError(409, `${periodKey} is closed. Reopen it first.`);
  const state = await evaluateMonthEnd(companyId, periodKey);
  const check = state.checks.find((c) => c.code === code);
  if (!check) throw new HttpError(404, `Unknown check ${code}`);
  if (check.status === 'PASS') return { messages: ['Nothing to fix.'], state };

  const messages: string[] = [];
  if (code === 'SALES_NOT_POSTED') {
    messages.push(...(await fixSales(companyId, check, actor, itemId)).messages);
  } else if (code === 'PAYMENTS_NOT_POSTED') {
    messages.push(...(await fixPayments(companyId, check, actor)).messages);
  } else if (code === 'TUITION_TO_RECOGNIZE') {
    messages.push(...(await fixTuition(companyId, b, actor)).messages);
  } else if (code === 'TAX_RETURN') {
    const { ret } = await prepareTaxReturnFromLedger(companyId, periodKey, actor);
    messages.push(`Return ${ret.periodKey}: ${money(ret.estimatedTotalTaxUsd)}`);
  } else if (code === 'PAYROLL_NOT_POSTED') {
    if (!itemId) throw new HttpError(400, 'Choose which payroll run to re-post');
    messages.push(...(await repostPayrollRun(companyId, periodKey, itemId, actor)));
  } else if (code === 'INVENTORY_GL_GAP') {
    const pos = await inventoryPosition(companyId);
    if (Math.abs(pos.gap) < 0.01) return { messages: ['Already matching.'], state };
    if (itemId && itemId !== `gap:${pos.gap.toFixed(2)}`) throw new HttpError(409, 'Stock changed since this was shown — refresh and try again.');
    const amt = r2(Math.abs(pos.gap));
    const writeDown = pos.gap > 0;
    const je = await postJournalEntry({
      companyId,
      journalCode: 'INV',
      entryDate: new Date(),
      description: `Inventory valuation adjustment — books ${money(pos.glBalance - pos.pendingCogs)} vs stock ${money(pos.valuation)}`,
      reference: `MEC-${periodKey}`,
      sourceType: 'INVENTORY_ADJUSTMENT',
      sourceId: period.id,
      idempotencyKey: `acct:inv-adjust:${period.id}:${pos.gap.toFixed(2)}:${pos.valuation.toFixed(2)}`,
      actorId: actor.id,
      actorName: actor.name,
      lines: writeDown
        ? [
            { accountCode: '5100', debit: amt, credit: 0, description: 'Inventory write-down (stock count lower than books)' },
            { accountCode: '1300', debit: 0, credit: amt, description: 'Inventory valuation adjustment' },
          ]
        : [
            { accountCode: '1300', debit: amt, credit: 0, description: 'Inventory valuation adjustment' },
            { accountCode: '5100', debit: 0, credit: amt, description: 'Inventory write-up (stock count higher than books)' },
          ],
    });
    messages.push(`Posted ${je.entryNumber}: ${writeDown ? 'write-down' : 'write-up'} ${money(amt)}`);
  } else {
    throw new HttpError(422, 'This check has no automatic fix — follow the link to resolve it.');
  }
  await prisma.accountingAuditEvent.create({
    data: {
      companyId,
      action: 'MONTH_END_FIX_APPLIED',
      entityType: 'month_end_check',
      entityId: `${periodKey}:${code}:${itemId ?? '*'}`,
      actorId: actor.id,
      actorName: actor.name,
      details: { periodKey, code, itemId: itemId ?? null, messages } as P.InputJsonValue,
    },
  });
  await notifyFixApplied(companyId, periodKey, code, messages).catch(() => {});
  return { messages, state: await evaluateMonthEnd(companyId, periodKey) };
}

async function repostPayrollRun(companyId: string, periodKey: string, runId: string, actor: Actor) {
  const rows = await payrollStatus(companyId, periodKey);
  const row = rows.find((r) => r.run.id === runId);
  if (!row) throw new HttpError(404, 'Payroll run not found for this month');
  const messages: string[] = [];
  if (!row.accrued) {
    const n = await prisma.journalEntry.count({ where: { companyId, sourceType: 'PAYROLL_ACCRUAL', sourceId: runId } });
    const je = await postPayrollAccrualToLedger(companyId, runId, actor.id, actor.name, {
      idempotencyKey: `acct:payroll-accrual:${runId}:repost:${n}`,
      description: `Payroll Accrual ${row.run.runNumber} (${row.run.periodKey}) — re-posted at month-end`,
    });
    if (je) {
      await prisma.payrollRun.update({
        where: { id: runId },
        data: { accrualJournalEntryId: je.id, accrualJournalNumber: je.entryNumber, postingStatus: 'POSTED', postingError: null },
      });
      messages.push(`${row.run.runNumber}: salary expense re-posted (${je.entryNumber})`);
    }
  }
  if (row.paymentGap > 0.009) {
    const n = await prisma.journalEntry.count({ where: { companyId, sourceType: 'PAYROLL_PAYMENT', sourceId: runId } });
    const je = await postJournalEntry({
      companyId,
      journalCode: 'BNK',
      entryDate: row.run.payDate,
      description: `Salary Payment ${row.run.runNumber} (${row.run.periodKey}) — re-posted at month-end`,
      reference: row.run.runNumber,
      sourceType: 'PAYROLL_PAYMENT',
      sourceId: runId,
      idempotencyKey: `acct:payroll-payment:${runId}:repost:${n}`,
      actorId: actor.id,
      actorName: actor.name,
      lines: [
        { accountCode: '2400', debit: row.paymentGap, credit: 0, description: `Clear Salaries Payable — ${row.run.runNumber}` },
        { accountCode: '1020', debit: 0, credit: row.paymentGap, description: `Salary disbursement — ${row.run.runNumber}` },
      ],
    });
    await prisma.payrollRun.update({ where: { id: runId }, data: { paymentJournalEntryId: je.id, paymentJournalNumber: je.entryNumber } });
    messages.push(`${row.run.runNumber}: salary payment ${money(row.paymentGap)} re-posted (${je.entryNumber})`);
  }
  return messages.length ? messages : [`${row.run.runNumber}: already in the books.`];
}

export async function dismissMonthEndItem(companyId: string, periodKey: string, code: string, itemId: string, reason: string, actor: Actor) {
  periodBounds(periodKey);
  await prisma.accountingAuditEvent.create({
    data: {
      companyId,
      action: 'CLOSE_ITEM_DISMISSED',
      entityType: 'month_end_check',
      entityId: `${periodKey}:${code}:${itemId}`,
      actorId: actor.id,
      actorName: actor.name,
      details: { periodKey, code, itemId, reason } as P.InputJsonValue,
    },
  });
  return evaluateMonthEnd(companyId, periodKey);
}

// ───────────────────────── Tax payment ─────────────────────────

export async function recordTaxPayment(
  companyId: string,
  periodKey: string,
  actor: Actor,
  body: { paidAt: Date; method: 'BANK' | 'CASH'; paymentRef: string; officialFilingRef?: string | null; amountKhr?: number | null },
) {
  periodBounds(periodKey);
  const ret = await prisma.taxReturn.findUnique({
    where: { companyId_returnType_periodKey: { companyId, returnType: 'MONTHLY_TAX', periodKey } },
  });
  if (!ret) throw new HttpError(404, `Prepare the ${periodKey} tax return first.`);
  if (ret.paymentStatus === 'PAID') throw new HttpError(409, 'This return is already marked as paid.');
  const isFiled = ret.status === 'FILED_CONFIRMED' || ret.status === 'PAID_CONFIRMED';
  if (!isFiled && !body.officialFilingRef?.trim()) {
    throw new HttpError(422, 'Enter the GDT e-Filing reference — file the return on tax.gov.kh before recording the payment.');
  }
  if (!isFiled) {
    const fresh = await computeTaxFromLedger(companyId, periodKey);
    if (Math.abs(fresh.estimatedTotalTaxUsd - ret.estimatedTotalTaxUsd) > 0.009) {
      throw new HttpError(409, `The books changed since the return was prepared (${money(ret.estimatedTotalTaxUsd)} → ${money(fresh.estimatedTotalTaxUsd)}). Refresh the return first.`);
    }
  }
  if (body.paidAt.getTime() < periodBounds(periodKey).start.getTime()) throw new HttpError(422, 'Payment date cannot be before the tax month.');
  await ensureTaxAccounts(companyId);

  const vatOffset = r2(Math.min(ret.inputVatUsd, ret.outputVatUsd));
  const lines: { accountCode: string; debit: number; credit: number; description: string; taxCode?: string }[] = [];
  if (ret.outputVatUsd > 0) lines.push({ accountCode: '2200', debit: r2(ret.outputVatUsd), credit: 0, description: `Settle output VAT ${periodKey}`, taxCode: 'OUTPUT_VAT' });
  if (vatOffset > 0) lines.push({ accountCode: '1400', debit: 0, credit: vatOffset, description: `Offset input VAT ${periodKey}`, taxCode: 'INPUT_VAT' });
  if (ret.prepaymentToiUsd > 0) lines.push({ accountCode: '1510', debit: r2(ret.prepaymentToiUsd), credit: 0, description: `Prepayment of Tax on Profit (1%) ${periodKey}` });
  if (ret.tosPayableUsd > 0) lines.push({ accountCode: '2410', debit: r2(ret.tosPayableUsd), credit: 0, description: `Tax on Salary ${periodKey}` });
  if (ret.whtPayableUsd > 0) lines.push({ accountCode: '2430', debit: r2(ret.whtPayableUsd), credit: 0, description: `Withholding tax ${periodKey}` });
  const cashOut = r2(lines.reduce((s, l) => s + l.debit - l.credit, 0));

  let entryNumber: string | null = null;
  if (cashOut > 0) {
    lines.push({ accountCode: body.method === 'CASH' ? '1010' : '1020', debit: 0, credit: cashOut, description: `Tax payment to GDT — ${body.paymentRef}` });
    const je = await postJournalEntry({
      companyId,
      journalCode: body.method === 'CASH' ? 'CSH' : 'BNK',
      entryDate: body.paidAt,
      description: `GDT monthly tax payment ${periodKey} — ref ${body.paymentRef}`,
      reference: body.paymentRef,
      sourceType: 'TAX_PAYMENT',
      sourceId: ret.id,
      idempotencyKey: `acct:tax-payment:${ret.id}`,
      exchangeRate: ret.nbcExchangeRate,
      actorId: actor.id,
      actorName: actor.name,
      lines,
    });
    entryNumber = je.entryNumber;
  }

  const updated = await prisma.taxReturn.update({
    where: { id: ret.id },
    data: {
      status: 'PAID_CONFIRMED',
      paymentStatus: 'PAID',
      officialFilingRef: ret.officialFilingRef ?? body.officialFilingRef?.trim() ?? null,
      officialFiledAt: ret.officialFiledAt ?? body.paidAt,
      officialFiledById: ret.officialFiledById ?? actor.id,
      officialPaymentRef: body.paymentRef,
      officialPaidAmountKhr: BigInt(body.amountKhr ?? Number(ret.estimatedTotalTaxKhr)),
      officialPaidAt: body.paidAt,
      filingNotes: [ret.filingNotes, entryNumber ? `Payment posted to the ledger as ${entryNumber}.` : 'Nil payment.'].filter(Boolean).join('\n'),
    },
  });
  await prisma.accountingAuditEvent.create({
    data: {
      companyId,
      action: 'TAX_PAYMENT_RECORDED',
      entityType: 'tax_return',
      entityId: ret.id,
      actorId: actor.id,
      actorName: actor.name,
      details: { periodKey, amountUsd: cashOut, entryNumber, paymentRef: body.paymentRef } as P.InputJsonValue,
    },
  });
  await notifyTaxPaid(companyId, periodKey, cashOut, body.paymentRef, entryNumber).catch(() => {});
  return { taxReturn: { ...updated, estimatedTotalTaxKhr: Number(updated.estimatedTotalTaxKhr), officialPaidAmountKhr: Number(updated.officialPaidAmountKhr ?? 0) }, entryNumber, amountUsd: cashOut };
}
