/** Custom Reports: build your own summary (rows × columns) or transaction detail (pick the columns). */
import { prisma } from '../core';
import { accountsOf } from './ledger';
import { c, data, groupBy, monthLabel, monthKey, n, r2, rangeText, sourceLabel, total, ymd, type ReportBody, type ReportColumn, type ReportCtx, type ReportRow } from './core';

export const SUMMARY_ROWS = ['account', 'accountType', 'name', 'type', 'month', 'customer', 'item', 'rep', 'channel'] as const;
export const SUMMARY_COLS = ['total', 'month', 'quarter', 'year'] as const;
export const DETAIL_FIELDS = ['date', 'type', 'num', 'name', 'memo', 'account', 'accountType', 'debit', 'credit', 'amount', 'reference', 'enteredBy', 'status'] as const;

const FIELD_LABEL: Record<string, [string, string]> = {
  date: ['Date', 'កាលបរិច្ឆេទ'],
  type: ['Type', 'ប្រភេទ'],
  num: ['Num', 'លេខ'],
  name: ['Name', 'ឈ្មោះ'],
  memo: ['Memo', 'កំណត់សម្គាល់'],
  account: ['Account', 'គណនី'],
  accountType: ['Account type', 'ប្រភេទគណនី'],
  debit: ['Debit', 'ឥណពន្ធ'],
  credit: ['Credit', 'ឥណទាន'],
  amount: ['Amount', 'ចំនួនទឹកប្រាក់'],
  reference: ['Reference', 'យោង'],
  enteredBy: ['Entered by', 'បញ្ចូលដោយ'],
  status: ['Status', 'ស្ថានភាព'],
};
const MONEY = new Set(['debit', 'credit', 'amount']);

type Opt = Record<string, unknown>;
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function bucketKey(d: Date, by: string) {
  if (by === 'month') return monthKey(d);
  if (by === 'quarter') return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
  if (by === 'year') return String(d.getUTCFullYear());
  return 'total';
}
const bucketLabel = (k: string, by: string) => (by === 'month' ? monthLabel(k) : k === 'total' ? 'TOTAL' : k);

async function glRows(ctx: ReportCtx, o: Opt) {
  const accountTypes = list(o.accountTypes);
  const sourceTypes = list(o.sourceTypes);
  const accountIds = list(o.accountIds);
  const nameContains = str(o.nameContains).trim();
  return prisma.journalEntryLine.findMany({
    where: {
      companyId: ctx.companyId,
      ...(accountIds.length ? { accountId: { in: accountIds } } : ctx.params.accountId ? { accountId: ctx.params.accountId } : {}),
      ...(accountTypes.length ? { account: { accountType: { in: accountTypes } } } : {}),
      ...(nameContains ? { OR: [{ partnerName: { contains: nameContains, mode: 'insensitive' as const } }, { description: { contains: nameContains, mode: 'insensitive' as const } }] } : {}),
      journalEntry: {
        status: { in: ['POSTED', 'REVERSED'] },
        entryDate: { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to },
        ...(sourceTypes.length ? { sourceType: { in: sourceTypes } } : {}),
      },
    },
    orderBy: [{ journalEntry: { entryDate: 'asc' } }, { journalEntry: { entryNumber: 'asc' } }, { lineNo: 'asc' }],
    take: 20000,
    select: {
      debit: true,
      credit: true,
      partnerName: true,
      description: true,
      account: { select: { id: true, code: true, name: true, accountType: true, normalBalance: true } },
      journalEntry: { select: { id: true, entryNumber: true, entryDate: true, description: true, sourceType: true, reference: true, status: true, postedByName: true, createdByName: true } },
    },
  });
}

/** Transaction detail: one row per ledger line, with the columns the user picked. */
export async function customDetail(ctx: ReportCtx): Promise<ReportBody> {
  const o = ctx.params.options ?? {};
  const fields = list(o.fields).filter((f) => (DETAIL_FIELDS as readonly string[]).includes(f));
  const cols = fields.length ? fields : ['date', 'type', 'num', 'name', 'memo', 'account', 'amount'];
  const lines = await glRows(ctx, o);
  const rows: ReportRow[] = [];
  const totals: Record<string, number> = { debit: 0, credit: 0, amount: 0 };
  for (const l of lines) {
    const debit = n(l.debit);
    const credit = n(l.credit);
    const amount = r2(l.account.normalBalance === 'DEBIT' ? debit - credit : credit - debit);
    totals.debit = r2(totals.debit + debit);
    totals.credit = r2(totals.credit + credit);
    totals.amount = r2(totals.amount + amount);
    const all: Record<string, string | number | null> = {
      date: ymd(l.journalEntry.entryDate),
      type: sourceLabel(l.journalEntry.sourceType),
      num: l.journalEntry.entryNumber,
      name: l.partnerName ?? '',
      memo: l.description ?? l.journalEntry.description,
      account: `${l.account.code} · ${l.account.name}`,
      accountType: l.account.accountType,
      debit: debit || null,
      credit: credit || null,
      amount,
      reference: l.journalEntry.reference ?? '',
      enteredBy: l.journalEntry.postedByName ?? l.journalEntry.createdByName ?? '',
      status: l.journalEntry.status,
    };
    rows.push(data(Object.fromEntries(cols.map((k) => [k, all[k]])), 0, { kind: 'entry', id: l.journalEntry.id }));
  }
  const first = cols.find((k) => !MONEY.has(k)) ?? cols[0];
  rows.push(total({ [first]: `TOTAL (${lines.length} lines)`, ...Object.fromEntries(cols.filter((k) => MONEY.has(k)).map((k) => [k, totals[k]])) }));
  const columns: ReportColumn[] = cols.map((k) => c(k, FIELD_LABEL[k][0], FIELD_LABEL[k][1], MONEY.has(k) ? 'money' : k === 'date' ? 'date' : 'text'));
  return { subtitle: rangeText(ctx), columns, rows, ...(lines.length >= 20000 ? { notes: ['Showing the first 20,000 lines; narrow the dates or filters.'] } : {}) };
}

/** Summary: rows grouped by one field, values in total / month / quarter / year columns. */
export async function customSummary(ctx: ReportCtx): Promise<ReportBody> {
  const o = ctx.params.options ?? {};
  const rowsBy = (SUMMARY_ROWS as readonly string[]).includes(str(o.rowsBy)) ? str(o.rowsBy) : 'account';
  const colsBy = (SUMMARY_COLS as readonly string[]).includes(str(o.columnsBy)) ? str(o.columnsBy) : 'total';
  type Item = { key: string; label: string; date: Date; amount: number; link?: { kind: 'account' | 'customer' | 'item'; id: string } };
  let items: Item[] = [];

  if (['customer', 'item', 'rep', 'channel'].includes(rowsBy)) {
    // Sales-based summary.
    const lines = await prisma.salesOrderItem.findMany({
      where: { order: { companyId: ctx.companyId, status: { notIn: ['PENDING', 'CANCELLED', 'REFUNDED'] }, orderDate: { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to } } },
      take: 50000,
      select: { productId: true, productName: true, lineTotal: true, order: { select: { orderDate: true, customerId: true, customerName: true, sellerName: true, channel: true } } },
    });
    items = lines.map((l) => {
      const o2 = l.order;
      if (rowsBy === 'customer') return { key: o2.customerId ?? o2.customerName, label: o2.customerName || 'Walk-in', date: o2.orderDate, amount: l.lineTotal, ...(o2.customerId ? { link: { kind: 'customer' as const, id: o2.customerId } } : {}) };
      if (rowsBy === 'item') return { key: l.productId ?? l.productName, label: l.productName, date: o2.orderDate, amount: l.lineTotal, ...(l.productId ? { link: { kind: 'item' as const, id: l.productId } } : {}) };
      if (rowsBy === 'rep') return { key: o2.sellerName ?? '-', label: o2.sellerName || 'No sales rep', date: o2.orderDate, amount: l.lineTotal };
      return { key: o2.channel, label: o2.channel, date: o2.orderDate, amount: l.lineTotal };
    });
  } else {
    const lines = await glRows(ctx, o);
    items = lines.map((l) => {
      const amount = r2(l.account.normalBalance === 'DEBIT' ? n(l.debit) - n(l.credit) : n(l.credit) - n(l.debit));
      const date = l.journalEntry.entryDate;
      if (rowsBy === 'accountType') return { key: l.account.accountType, label: l.account.accountType, date, amount };
      if (rowsBy === 'name') return { key: l.partnerName ?? '-', label: l.partnerName || '(no name)', date, amount };
      if (rowsBy === 'type') return { key: l.journalEntry.sourceType, label: sourceLabel(l.journalEntry.sourceType), date, amount };
      if (rowsBy === 'month') return { key: monthKey(date), label: monthLabel(monthKey(date)), date, amount };
      return { key: l.account.id, label: `${l.account.code} · ${l.account.name}`, date, amount, link: { kind: 'account' as const, id: l.account.id } };
    });
  }

  const buckets = [...new Set(items.map((i) => bucketKey(i.date, colsBy)))].sort();
  if (colsBy === 'total' && !buckets.length) buckets.push('total');
  const groups = groupBy(items, (i) => i.key);
  const rows: ReportRow[] = [];
  const grand: Record<string, number> = Object.fromEntries([...buckets, 'total'].map((b) => [b, 0]));
  const sorted = [...groups.values()].sort((a, b) => (rowsBy === 'month' ? a[0].key.localeCompare(b[0].key) : a[0].label.localeCompare(b[0].label)));
  for (const g of sorted) {
    const cells: Record<string, string | number | null> = { name: g[0].label };
    let t = 0;
    for (const b of buckets) {
      const v = r2(g.filter((i) => bucketKey(i.date, colsBy) === b).reduce((s, i) => s + i.amount, 0));
      cells[b] = v;
      grand[b] = r2(grand[b] + v);
      t = r2(t + v);
    }
    if (colsBy !== 'total') {
      cells.total = t;
      grand.total = r2(grand.total + t);
    }
    rows.push(data(cells, 0, g[0].link));
  }
  rows.push(total({ name: 'TOTAL', ...grand }));
  const columns: ReportColumn[] = [c('name', rowsBy[0].toUpperCase() + rowsBy.slice(1), 'ជួរ'), ...buckets.map((b) => c(b, bucketLabel(b, colsBy), bucketLabel(b, colsBy), 'money')), ...(colsBy !== 'total' ? [c('total', 'TOTAL', 'សរុប', 'money')] : [])];
  return { subtitle: rangeText(ctx), columns, rows };
}

export async function customBuilderOptions(companyId: string) {
  const accounts = await accountsOf(companyId);
  return {
    rowsBy: SUMMARY_ROWS,
    columnsBy: SUMMARY_COLS,
    fields: DETAIL_FIELDS.map((k) => ({ key: k, label: FIELD_LABEL[k][0], labelKm: FIELD_LABEL[k][1] })),
    accountTypes: ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'],
    sourceTypes: ['SALES_ORDER', 'COMMERCE_PAYMENT', 'CUSTOMER_REFUND', 'CREDIT_NOTE', 'SUPPLIER_BILL', 'VENDOR_PAYMENT', 'SUPPLIER_PAYMENT', 'GOODS_RECEIPT', 'PAYROLL_ACCRUAL', 'PAYROLL_PAYMENT', 'TAX_PAYMENT', 'MANUAL', 'REVERSAL', 'COGS_ISSUE', 'BANK_DEPOSIT', 'BANK_TRANSFER'].map((k) => ({ key: k, label: sourceLabel(k) })),
    accounts: accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}`, type: a.accountType })),
  };
}
