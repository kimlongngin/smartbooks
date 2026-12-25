/** Ledger-backed reports: Company & Financial, Accountant & Taxes. Every figure is read from posted journal lines. */
import { prisma } from '../core';
import { ensureWorkspaceAccountingSetup } from '../accountingEngine';
import {
  C,
  c,
  data,
  header,
  monthLabel,
  monthsBetween,
  n,
  pct,
  r2,
  rangeText,
  asOfText,
  shiftYear,
  sourceLabel,
  subtotal,
  total,
  ymd,
  type ReportBody,
  type ReportColumn,
  type ReportCtx,
  type ReportDef,
  type ReportRow,
} from './core';

export interface Account {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  accountType: string;
  subType: string;
  normalBalance: string;
  taxTag: string | null;
  isActive: boolean;
}

export async function accountsOf(companyId: string): Promise<Account[]> {
  await ensureWorkspaceAccountingSetup(companyId);
  return prisma.chartOfAccount.findMany({
    where: { companyId },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true, nameKm: true, accountType: true, subType: true, normalBalance: true, taxTag: true, isActive: true },
  });
}

type Act = { debit: number; credit: number };
/** Debit/credit totals per account for posted entries in [from, to]. */
export async function activity(companyId: string, from?: Date, to?: Date): Promise<Map<string, Act>> {
  const rows = await prisma.journalEntryLine.groupBy({
    by: ['accountId'],
    where: {
      companyId,
      journalEntry: { status: { in: ['POSTED', 'REVERSED'] }, ...(from || to ? { entryDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}) },
    },
    _sum: { debit: true, credit: true },
  });
  return new Map(rows.map((r) => [r.accountId, { debit: n(r._sum.debit), credit: n(r._sum.credit) }]));
}

/** Debit/credit per account per month (YYYY-MM). */
export async function monthlyActivity(companyId: string, from: Date, to: Date): Promise<Map<string, Map<string, Act>>> {
  const rows = await prisma.$queryRawUnsafe<Array<{ account_id: string; m: string; d: unknown; c: unknown }>>(
    `SELECT l.account_id::text AS account_id, to_char(e.entry_date, 'YYYY-MM') AS m, SUM(l.debit) AS d, SUM(l.credit) AS c
       FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
      WHERE l.company_id = $1::uuid AND e.status IN ('POSTED','REVERSED') AND e.entry_date >= $2 AND e.entry_date <= $3
      GROUP BY 1, 2`,
    companyId,
    from,
    to,
  );
  const out = new Map<string, Map<string, Act>>();
  for (const r of rows) {
    const m = out.get(r.account_id) ?? new Map<string, Act>();
    m.set(r.m, { debit: n(r.d), credit: n(r.c) });
    out.set(r.account_id, m);
  }
  return out;
}

export const signed = (a: Pick<Account, 'normalBalance'>, x: Act | undefined) => (x ? r2(a.normalBalance === 'DEBIT' ? x.debit - x.credit : x.credit - x.debit) : 0);
const acctName = (a: Account) => `${a.code} · ${a.name}`;
const isIncome = (a: Account) => a.accountType === 'REVENUE';
const isCogs = (a: Account) => a.accountType === 'EXPENSE' && a.subType === 'COGS';
const isExpense = (a: Account) => a.accountType === 'EXPENSE' && a.subType !== 'COGS';
const CASH_SUBTYPES = new Set(['CASH', 'BANK', 'UNDEPOSITED_FUNDS']);

/** Builds P&L rows for any number of value columns (each a map accountId → signed amount). */
export function pnlRows(accounts: Account[], cols: string[], valueOf: (a: Account, col: string) => number, extra?: (vals: Record<string, number>) => Record<string, number>) {
  const rows: ReportRow[] = [];
  const blank = () => Object.fromEntries(cols.map((k) => [k, 0])) as Record<string, number>;
  const section = (title: string, list: Account[]) => {
    const tot = blank();
    const items = list
      .map((a) => {
        const vals = Object.fromEntries(cols.map((k) => [k, valueOf(a, k)])) as Record<string, number>;
        return { a, vals };
      })
      .filter((x) => cols.some((k) => x.vals[k] !== 0));
    if (items.length) rows.push(header(title));
    for (const { a, vals } of items) {
      for (const k of cols) tot[k] = r2(tot[k] + vals[k]);
      rows.push(data({ name: acctName(a), ...vals, ...(extra ? extra(vals) : {}) }, 1, { kind: 'account', id: a.id }));
    }
    if (items.length) rows.push(subtotal({ name: `Total ${title}`, ...tot, ...(extra ? extra(tot) : {}) }));
    return tot;
  };
  const inc = section('Income', accounts.filter(isIncome));
  const cogs = section('Cost of Goods Sold', accounts.filter(isCogs));
  const gp = Object.fromEntries(cols.map((k) => [k, r2(inc[k] - cogs[k])])) as Record<string, number>;
  rows.push(subtotal({ name: 'Gross Profit', ...gp, ...(extra ? extra(gp) : {}) }));
  const exp = section('Expenses', accounts.filter(isExpense));
  const net = Object.fromEntries(cols.map((k) => [k, r2(gp[k] - exp[k])])) as Record<string, number>;
  rows.push(total({ name: 'Net Income', ...net, ...(extra ? extra(net) : {}) }));
  return { rows, net, income: inc };
}

async function pnlStandard(ctx: ReportCtx): Promise<ReportBody> {
  const [accounts, act] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, ctx.from, ctx.to)]);
  const { rows, income } = pnlRows(accounts, ['amount'], (a) => signed(a, act.get(a.id)));
  // % of income column
  for (const r of rows) if (typeof r.cells.amount === 'number') r.cells.pct = pct(r.cells.amount, income.amount);
  return { subtitle: rangeText(ctx), columns: [C.name('Account', 'គណនី'), C.amount(), C.pct('pct', '% of Income', '% នៃចំណូល')], rows };
}

async function pnlByMonth(ctx: ReportCtx): Promise<ReportBody> {
  const from = ctx.from ?? new Date(Date.UTC(ctx.to.getUTCFullYear(), 0, 1));
  const months = monthsBetween(from, ctx.to, 24);
  const [accounts, mon] = await Promise.all([accountsOf(ctx.companyId), monthlyActivity(ctx.companyId, from, ctx.to)]);
  const cols = [...months, 'total'];
  const { rows } = pnlRows(accounts, cols, (a, k) => {
    const m = mon.get(a.id);
    if (k === 'total') return r2(months.reduce((s, mk) => s + signed(a, m?.get(mk)), 0));
    return signed(a, m?.get(k));
  });
  return {
    subtitle: `${ymd(from)} → ${ctx.toYmd}`,
    columns: [C.name('Account', 'គណនី'), ...months.map((m) => c(m, monthLabel(m), monthLabel(m), 'money')), c('total', 'TOTAL', 'សរុប', 'money')],
    rows,
  };
}

async function pnlPrevYear(ctx: ReportCtx): Promise<ReportBody> {
  const pFrom = ctx.from ? shiftYear(ctx.from, -1) : undefined;
  const pTo = shiftYear(ctx.to, -1);
  const [accounts, cur, prev] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, ctx.from, ctx.to), activity(ctx.companyId, pFrom, pTo)]);
  const { rows } = pnlRows(
    accounts,
    ['cur', 'prev'],
    (a, k) => signed(a, (k === 'cur' ? cur : prev).get(a.id)),
    (v) => ({ change: r2(v.cur - v.prev), changePct: v.prev ? pct(v.cur - v.prev, Math.abs(v.prev)) : 0 }),
  );
  return {
    subtitle: `${rangeText(ctx)} vs ${pFrom ? ymd(pFrom) : '…'} → ${ymd(pTo)}`,
    columns: [
      C.name('Account', 'គណនី'),
      c('cur', 'This period', 'រយៈពេលនេះ', 'money'),
      c('prev', 'Previous year', 'ឆ្នាំមុន', 'money'),
      c('change', '$ Change', 'ប្រែប្រួល $', 'money'),
      c('changePct', '% Change', 'ប្រែប្រួល %', 'percent'),
    ],
    rows,
  };
}

async function glLines(ctx: ReportCtx, accountIds?: string[]) {
  return prisma.journalEntryLine.findMany({
    where: {
      companyId: ctx.companyId,
      ...(accountIds ? { accountId: { in: accountIds } } : {}),
      journalEntry: { status: { in: ['POSTED', 'REVERSED'] }, entryDate: { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to } },
    },
    orderBy: [{ journalEntry: { entryDate: 'asc' } }, { journalEntry: { entryNumber: 'asc' } }, { lineNo: 'asc' }],
    take: 20000,
    select: {
      accountId: true,
      description: true,
      debit: true,
      credit: true,
      partnerName: true,
      journalEntry: { select: { id: true, entryNumber: true, entryDate: true, description: true, sourceType: true, reference: true } },
    },
  });
}

async function pnlDetail(ctx: ReportCtx): Promise<ReportBody> {
  const accounts = (await accountsOf(ctx.companyId)).filter((a) => a.accountType === 'REVENUE' || a.accountType === 'EXPENSE');
  const lines = await glLines(ctx, accounts.map((a) => a.id));
  const byAcc = new Map<string, typeof lines>();
  for (const l of lines) byAcc.set(l.accountId, [...(byAcc.get(l.accountId) ?? []), l]);
  const rows: ReportRow[] = [];
  let net = 0;
  for (const group of [
    { t: 'Income', list: accounts.filter(isIncome) },
    { t: 'Cost of Goods Sold', list: accounts.filter(isCogs) },
    { t: 'Expenses', list: accounts.filter(isExpense) },
  ]) {
    const withLines = group.list.filter((a) => byAcc.get(a.id)?.length);
    if (!withLines.length) continue;
    rows.push(header(group.t));
    let gTot = 0;
    for (const a of withLines) {
      rows.push({ ...header(acctName(a), 1), link: { kind: 'account', id: a.id } });
      let bal = 0;
      for (const l of byAcc.get(a.id)!) {
        const amt = signed(a, { debit: n(l.debit), credit: n(l.credit) });
        bal = r2(bal + amt);
        rows.push(
          data(
            { type: sourceLabel(l.journalEntry.sourceType), date: ymd(l.journalEntry.entryDate), num: l.journalEntry.entryNumber, name: l.partnerName ?? '', memo: l.description ?? l.journalEntry.description, amount: amt, balance: bal },
            2,
            { kind: 'entry', id: l.journalEntry.id },
          ),
        );
      }
      rows.push(subtotal({ name: `Total ${acctName(a)}`, amount: bal, balance: bal }, 1));
      gTot = r2(gTot + bal);
    }
    rows.push(subtotal({ name: `Total ${group.t}`, amount: gTot }));
    net = r2(net + (group.t === 'Income' ? gTot : -gTot));
  }
  rows.push(total({ name: 'Net Income', amount: net }));
  return { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.name(), C.memo(), C.amount(), C.balance()], rows };
}

function bsRows(accounts: Account[], cols: string[], valueOf: (a: Account, k: string) => number, netIncome: Record<string, number>, extra?: (v: Record<string, number>) => Record<string, number>) {
  const rows: ReportRow[] = [];
  const blank = () => Object.fromEntries(cols.map((k) => [k, 0])) as Record<string, number>;
  const ex = (v: Record<string, number>) => (extra ? extra(v) : {});
  const groups: Array<{ title: string; type: string; subs: Array<{ t: string; test: (a: Account) => boolean }> }> = [
    {
      title: 'ASSETS',
      type: 'ASSET',
      subs: [
        { t: 'Bank & Cash', test: (a) => CASH_SUBTYPES.has(a.subType) },
        { t: 'Accounts Receivable', test: (a) => a.subType === 'AR' },
        { t: 'Other Current Assets', test: (a) => ['INVENTORY', 'VAT_RECEIVABLE', 'GENERAL'].includes(a.subType) },
        { t: 'Fixed Assets', test: (a) => a.subType === 'FIXED_ASSET' || a.subType === 'ACCUM_DEPRECIATION' },
        { t: 'Other Assets', test: (a) => !['CASH', 'BANK', 'UNDEPOSITED_FUNDS', 'AR', 'INVENTORY', 'VAT_RECEIVABLE', 'GENERAL', 'FIXED_ASSET', 'ACCUM_DEPRECIATION'].includes(a.subType) },
      ],
    },
    {
      title: 'LIABILITIES',
      type: 'LIABILITY',
      subs: [
        { t: 'Accounts Payable', test: (a) => a.subType === 'AP' },
        { t: 'Credit Cards', test: (a) => a.subType === 'CREDIT_CARD' },
        { t: 'Other Current Liabilities', test: (a) => ['TAX_PAYABLE', 'VAT_PAYABLE', 'NSSF_PAYABLE', 'DEFERRED_REVENUE', 'GENERAL'].includes(a.subType) },
        { t: 'Long Term Liabilities', test: (a) => a.subType === 'LOAN' },
        { t: 'Other Liabilities', test: (a) => !['AP', 'CREDIT_CARD', 'TAX_PAYABLE', 'VAT_PAYABLE', 'NSSF_PAYABLE', 'DEFERRED_REVENUE', 'GENERAL', 'LOAN'].includes(a.subType) },
      ],
    },
  ];
  const totals: Record<string, Record<string, number>> = {};
  for (const g of groups) {
    rows.push(header(g.title));
    const gt = blank();
    for (const s of g.subs) {
      const list = accounts
        .filter((a) => a.accountType === g.type && s.test(a))
        .map((a) => ({ a, v: Object.fromEntries(cols.map((k) => [k, valueOf(a, k)])) as Record<string, number> }))
        .filter((x) => cols.some((k) => x.v[k] !== 0));
      if (!list.length) continue;
      rows.push(header(s.t, 1));
      const st = blank();
      for (const { a, v } of list) {
        for (const k of cols) st[k] = r2(st[k] + v[k]);
        rows.push(data({ name: acctName(a), ...v, ...ex(v) }, 2, { kind: 'account', id: a.id }));
      }
      rows.push(subtotal({ name: `Total ${s.t}`, ...st, ...ex(st) }, 1));
      for (const k of cols) gt[k] = r2(gt[k] + st[k]);
    }
    rows.push(subtotal({ name: `TOTAL ${g.title}`, ...gt, ...ex(gt) }));
    totals[g.type] = gt;
  }
  rows.push(header('EQUITY'));
  const eq = blank();
  for (const a of accounts.filter((x) => x.accountType === 'EQUITY')) {
    const v = Object.fromEntries(cols.map((k) => [k, valueOf(a, k)])) as Record<string, number>;
    if (!cols.some((k) => v[k] !== 0)) continue;
    for (const k of cols) eq[k] = r2(eq[k] + v[k]);
    rows.push(data({ name: acctName(a), ...v, ...ex(v) }, 1, { kind: 'account', id: a.id }));
  }
  rows.push(data({ name: 'Net Income (all periods to date)', ...netIncome, ...ex(netIncome) }, 1));
  for (const k of cols) eq[k] = r2(eq[k] + netIncome[k]);
  rows.push(subtotal({ name: 'TOTAL EQUITY', ...eq, ...ex(eq) }));
  const le = Object.fromEntries(cols.map((k) => [k, r2((totals.LIABILITY?.[k] ?? 0) + eq[k])])) as Record<string, number>;
  rows.push(total({ name: 'TOTAL LIABILITIES & EQUITY', ...le, ...ex(le) }));
  return rows;
}

const netIncomeOf = (accounts: Account[], act: Map<string, Act>) =>
  r2(accounts.reduce((s, a) => (a.accountType === 'REVENUE' ? s + signed(a, act.get(a.id)) : a.accountType === 'EXPENSE' ? s - signed(a, act.get(a.id)) : s), 0));

async function balanceSheet(ctx: ReportCtx): Promise<ReportBody> {
  const [accounts, act] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, undefined, ctx.to)]);
  const rows = bsRows(accounts, ['amount'], (a) => signed(a, act.get(a.id)), { amount: netIncomeOf(accounts, act) });
  return { subtitle: asOfText(ctx), columns: [C.name('Account', 'គណនី'), C.amount('amount', 'Balance', 'សមតុល្យ')], rows };
}

async function balanceSheetPrevYear(ctx: ReportCtx): Promise<ReportBody> {
  const prevTo = shiftYear(ctx.to, -1);
  const [accounts, cur, prev] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, undefined, ctx.to), activity(ctx.companyId, undefined, prevTo)]);
  const rows = bsRows(
    accounts,
    ['cur', 'prev'],
    (a, k) => signed(a, (k === 'cur' ? cur : prev).get(a.id)),
    { cur: netIncomeOf(accounts, cur), prev: netIncomeOf(accounts, prev) },
    (v) => ({ change: r2(v.cur - v.prev), changePct: v.prev ? pct(v.cur - v.prev, Math.abs(v.prev)) : 0 }),
  );
  return {
    subtitle: `As of ${ctx.toYmd} vs ${ymd(prevTo)}`,
    columns: [C.name('Account', 'គណនី'), c('cur', ctx.toYmd, ctx.toYmd, 'money'), c('prev', ymd(prevTo), ymd(prevTo), 'money'), c('change', '$ Change', 'ប្រែប្រួល $', 'money'), c('changePct', '% Change', 'ប្រែប្រួល %', 'percent')],
    rows,
  };
}

async function cashFlows(ctx: ReportCtx): Promise<ReportBody> {
  const [accounts, act, before] = await Promise.all([
    accountsOf(ctx.companyId),
    activity(ctx.companyId, ctx.from, ctx.to),
    ctx.from ? activity(ctx.companyId, undefined, new Date(ctx.from.getTime() - 1)) : Promise.resolve(new Map<string, Act>()),
  ]);
  const effect = (a: Account) => {
    const x = act.get(a.id);
    return x ? r2(x.credit - x.debit) : 0;
  };
  const rows: ReportRow[] = [header('OPERATING ACTIVITIES')];
  const netIncome = netIncomeOf(accounts, act);
  rows.push(data({ name: 'Net Income', amount: netIncome }, 1));
  rows.push(header('Adjustments to reconcile Net Income to net cash provided by operations:', 1));
  const bucket = (test: (a: Account) => boolean) =>
    accounts.filter((a) => (a.accountType === 'ASSET' || a.accountType === 'LIABILITY' || a.accountType === 'EQUITY') && !CASH_SUBTYPES.has(a.subType) && test(a)).filter((a) => effect(a) !== 0);
  const add = (list: Account[], level: number) => {
    let t = 0;
    for (const a of list) {
      const e = effect(a);
      t = r2(t + e);
      rows.push(data({ name: acctName(a), amount: e }, level, { kind: 'account', id: a.id }));
    }
    return t;
  };
  const opAdj = add(
    bucket((a) => (a.accountType === 'ASSET' && a.subType !== 'FIXED_ASSET') || (a.accountType === 'LIABILITY' && a.subType !== 'LOAN')),
    2,
  );
  const op = r2(netIncome + opAdj);
  rows.push(subtotal({ name: 'Net cash provided by Operating Activities', amount: op }));
  rows.push(header('INVESTING ACTIVITIES'));
  const inv = add(bucket((a) => a.accountType === 'ASSET' && a.subType === 'FIXED_ASSET'), 1);
  rows.push(subtotal({ name: 'Net cash provided by Investing Activities', amount: inv }));
  rows.push(header('FINANCING ACTIVITIES'));
  const fin = add(bucket((a) => a.accountType === 'EQUITY' || a.subType === 'LOAN'), 1);
  rows.push(subtotal({ name: 'Net cash provided by Financing Activities', amount: fin }));
  const netChange = r2(op + inv + fin);
  rows.push(total({ name: 'Net cash increase for period', amount: netChange }));
  const cashAccts = accounts.filter((a) => CASH_SUBTYPES.has(a.subType));
  const begin = r2(cashAccts.reduce((s, a) => s + signed(a, before.get(a.id)), 0));
  rows.push(data({ name: 'Cash at beginning of period', amount: begin }, 0));
  rows.push(total({ name: 'Cash at end of period', amount: r2(begin + netChange) }));
  return { subtitle: rangeText(ctx), columns: [C.name('', ''), C.amount()], rows, notes: ['Cash includes cash on hand, bank accounts and Undeposited Funds.'] };
}

async function trialBalance(ctx: ReportCtx): Promise<ReportBody> {
  const [accounts, act] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, undefined, ctx.to)]);
  const rows: ReportRow[] = [];
  let td = 0;
  let tc = 0;
  for (const a of accounts) {
    const x = act.get(a.id);
    if (!x || (x.debit === 0 && x.credit === 0)) continue;
    const net = r2(x.debit - x.credit);
    const dr = net > 0 ? net : 0;
    const cr = net < 0 ? -net : 0;
    td = r2(td + dr);
    tc = r2(tc + cr);
    rows.push(data({ name: acctName(a), type: a.accountType, debit: dr, credit: cr }, 0, { kind: 'account', id: a.id }));
  }
  rows.push(total({ name: 'TOTAL', debit: td, credit: tc }));
  return {
    subtitle: asOfText(ctx),
    columns: [C.name('Account', 'គណនី'), c('type', 'Type', 'ប្រភេទ'), c('debit', 'Debit', 'ឥណពន្ធ', 'money'), c('credit', 'Credit', 'ឥណទាន', 'money')],
    rows,
    notes: Math.abs(td - tc) < 0.01 ? ['Debits equal credits.'] : [`Out of balance by ${r2(td - tc)}.`],
  };
}

async function generalLedger(ctx: ReportCtx): Promise<ReportBody> {
  let accounts = await accountsOf(ctx.companyId);
  if (ctx.params.accountId) accounts = accounts.filter((a) => a.id === ctx.params.accountId);
  const [opening, lines] = await Promise.all([
    ctx.from ? activity(ctx.companyId, undefined, new Date(ctx.from.getTime() - 1)) : Promise.resolve(new Map<string, Act>()),
    glLines(ctx, accounts.map((a) => a.id)),
  ]);
  const byAcc = new Map<string, typeof lines>();
  for (const l of lines) byAcc.set(l.accountId, [...(byAcc.get(l.accountId) ?? []), l]);
  const rows: ReportRow[] = [];
  for (const a of accounts) {
    const ls = byAcc.get(a.id) ?? [];
    const open = signed(a, opening.get(a.id));
    if (!ls.length && open === 0) continue;
    rows.push({ ...header(acctName(a)), link: { kind: 'account', id: a.id } });
    rows.push(data({ name: 'Beginning balance', balance: open }, 1));
    let bal = open;
    let td = 0;
    let tc = 0;
    for (const l of ls) {
      const d = n(l.debit);
      const cr = n(l.credit);
      td = r2(td + d);
      tc = r2(tc + cr);
      bal = r2(bal + signed(a, { debit: d, credit: cr }));
      rows.push(
        data(
          { type: sourceLabel(l.journalEntry.sourceType), date: ymd(l.journalEntry.entryDate), num: l.journalEntry.entryNumber, name: l.partnerName ?? '', memo: l.description ?? l.journalEntry.description, debit: d || null, credit: cr || null, balance: bal },
          1,
          { kind: 'entry', id: l.journalEntry.id },
        ),
      );
    }
    rows.push(subtotal({ name: `Total ${acctName(a)}`, debit: td, credit: tc, balance: bal }));
  }
  return {
    subtitle: rangeText(ctx),
    columns: [C.type(), C.date(), C.num(), C.name(), C.memo(), c('debit', 'Debit', 'ឥណពន្ធ', 'money'), c('credit', 'Credit', 'ឥណទាន', 'money'), C.balance()],
    rows,
  };
}

async function journal(ctx: ReportCtx): Promise<ReportBody> {
  const entries = await prisma.journalEntry.findMany({
    where: { companyId: ctx.companyId, status: { in: ['POSTED', 'REVERSED'] }, entryDate: { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to } },
    orderBy: [{ entryDate: 'asc' }, { entryNumber: 'asc' }],
    take: 3000,
    include: { lines: { orderBy: { lineNo: 'asc' }, include: { account: { select: { code: true, name: true } } } } },
  });
  const rows: ReportRow[] = [];
  let td = 0;
  let tc = 0;
  for (const e of entries) {
    rows.push({ cells: { type: sourceLabel(e.sourceType), date: ymd(e.entryDate), num: e.entryNumber, name: e.description }, level: 0, kind: 'header', link: { kind: 'entry', id: e.id } });
    for (const l of e.lines) {
      const d = n(l.debit);
      const cr = n(l.credit);
      td = r2(td + d);
      tc = r2(tc + cr);
      rows.push(data({ name: l.partnerName ?? '', memo: l.description ?? '', account: `${l.account.code} · ${l.account.name}`, debit: d || null, credit: cr || null }, 1));
    }
  }
  rows.push(total({ name: 'TOTAL', debit: td, credit: tc }));
  return {
    subtitle: rangeText(ctx),
    columns: [C.type(), C.date(), C.num(), C.name(), C.memo(), c('account', 'Account', 'គណនី'), c('debit', 'Debit', 'ឥណពន្ធ', 'money'), c('credit', 'Credit', 'ឥណទាន', 'money')],
    rows,
  };
}

async function auditTrail(ctx: ReportCtx): Promise<ReportBody> {
  const events = await prisma.accountingAuditEvent.findMany({
    where: { companyId: ctx.companyId, createdAt: { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to } },
    orderBy: { createdAt: 'desc' },
    take: 2000,
  });
  const rows = events.map((e) => {
    const det = e.details && typeof e.details === 'object' ? JSON.stringify(e.details).slice(0, 160) : '';
    return data({ date: e.createdAt.toISOString().replace('T', ' ').slice(0, 16), user: e.actorName ?? '', action: e.action, entity: e.entityType, ref: e.entityId.slice(0, 8), details: det }, 0);
  });
  return {
    subtitle: rangeText(ctx),
    columns: [c('date', 'Entered/Last modified', 'ពេលបញ្ចូល'), c('user', 'User', 'អ្នកប្រើ'), c('action', 'Action', 'សកម្មភាព'), c('entity', 'Record', 'កំណត់ត្រា'), c('ref', 'Ref', 'យោង'), c('details', 'Details', 'ព័ត៌មានលម្អិត')],
    rows,
  };
}

async function txnListByDate(ctx: ReportCtx): Promise<ReportBody> {
  const entries = await prisma.journalEntry.findMany({
    where: { companyId: ctx.companyId, status: { in: ['POSTED', 'REVERSED'] }, entryDate: { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to } },
    orderBy: [{ entryDate: 'asc' }, { entryNumber: 'asc' }],
    take: 5000,
    select: { id: true, entryNumber: true, entryDate: true, description: true, sourceType: true, reference: true, status: true, totalDebit: true, createdByName: true, postedByName: true },
  });
  const rows = entries.map((e) =>
    data({ type: sourceLabel(e.sourceType), date: ymd(e.entryDate), num: e.entryNumber, memo: e.description, ref: e.reference ?? '', status: e.status, by: e.postedByName ?? e.createdByName ?? '', amount: n(e.totalDebit) }, 0, { kind: 'entry', id: e.id }),
  );
  return {
    subtitle: rangeText(ctx),
    columns: [C.type(), C.date(), C.num(), C.memo(), c('ref', 'Ref', 'យោង'), c('status', 'Status', 'ស្ថានភាព'), c('by', 'Entered by', 'បញ្ចូលដោយ'), C.amount()],
    rows,
  };
}

async function vatSummary(ctx: ReportCtx): Promise<ReportBody> {
  const [accounts, act] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, ctx.from, ctx.to)]);
  const outAcc = accounts.filter((a) => a.subType === 'VAT_PAYABLE' || a.taxTag === 'OUTPUT_VAT');
  const inAcc = accounts.filter((a) => a.subType === 'VAT_RECEIVABLE' || a.taxTag === 'INPUT_VAT');
  const salesAcc = accounts.filter((a) => a.accountType === 'REVENUE');
  const rows: ReportRow[] = [];
  const taxable = r2(salesAcc.reduce((s, a) => s + signed(a, act.get(a.id)), 0));
  rows.push(header('Output VAT (on sales)'));
  rows.push(data({ name: 'Sales (net of VAT)', amount: taxable }, 1));
  let out = 0;
  for (const a of outAcc) {
    const x = act.get(a.id);
    const v = x ? r2(x.credit) : 0;
    out = r2(out + v);
    rows.push(data({ name: acctName(a), amount: v }, 1, { kind: 'account', id: a.id }));
  }
  rows.push(subtotal({ name: 'Total output VAT', amount: out }));
  rows.push(header('Input VAT (on purchases)'));
  let inp = 0;
  for (const a of inAcc) {
    const x = act.get(a.id);
    const v = x ? r2(x.debit) : 0;
    inp = r2(inp + v);
    rows.push(data({ name: acctName(a), amount: v }, 1, { kind: 'account', id: a.id }));
  }
  rows.push(subtotal({ name: 'Total input VAT', amount: inp }));
  rows.push(total({ name: out - inp >= 0 ? 'VAT payable to GDT' : 'VAT credit to carry forward', amount: r2(Math.abs(out - inp)) }));
  return { subtitle: rangeText(ctx), columns: [C.name('', ''), C.amount()], rows, notes: ['Output VAT = credits to VAT payable; input VAT = debits to VAT receivable, within the period.'] };
}

async function voidedTxns(ctx: ReportCtx): Promise<ReportBody> {
  const range = { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to };
  const [entries, bills, orders] = await Promise.all([
    prisma.journalEntry.findMany({
      where: { companyId: ctx.companyId, OR: [{ status: 'REVERSED' }, { sourceType: 'REVERSAL' }], entryDate: range },
      orderBy: { entryDate: 'desc' },
      take: 1000,
      select: { id: true, entryNumber: true, entryDate: true, description: true, sourceType: true, status: true, totalDebit: true, postedByName: true },
    }),
    prisma.supplierBill.findMany({ where: { companyId: ctx.companyId, status: 'VOIDED', updatedAt: range }, take: 500, select: { id: true, billNumber: true, billDate: true, supplierName: true, totalAmount: true, updatedAt: true } }),
    prisma.salesOrder.findMany({ where: { companyId: ctx.companyId, status: { in: ['CANCELLED', 'REFUNDED'] }, updatedAt: range }, take: 1000, select: { id: true, orderNumber: true, orderDate: true, customerName: true, grandTotal: true, status: true, cancelReason: true } }),
  ]);
  const rows: ReportRow[] = [];
  if (entries.length) {
    rows.push(header('Journal entries reversed'));
    for (const e of entries) rows.push(data({ type: e.status === 'REVERSED' ? 'Reversed' : 'Reversal', date: ymd(e.entryDate), num: e.entryNumber, name: e.description, by: e.postedByName ?? '', amount: n(e.totalDebit) }, 1, { kind: 'entry', id: e.id }));
  }
  if (orders.length) {
    rows.push(header('Sales cancelled / refunded'));
    for (const o of orders) rows.push(data({ type: o.status === 'REFUNDED' ? 'Refunded' : 'Cancelled', date: ymd(o.orderDate), num: o.orderNumber, name: o.customerName, by: o.cancelReason ?? '', amount: o.grandTotal }, 1, { kind: 'order', id: o.id }));
  }
  if (bills.length) {
    rows.push(header('Bills voided'));
    for (const b of bills) rows.push(data({ type: 'Voided bill', date: ymd(b.billDate), num: b.billNumber, name: b.supplierName, by: '', amount: n(b.totalAmount) }, 1, { kind: 'bill', id: b.id }));
  }
  return { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.name(), c('by', 'Reason / by', 'មូលហេតុ'), C.amount()], rows };
}

async function incomeByCustomer(ctx: ReportCtx): Promise<ReportBody> {
  const orders = await prisma.salesOrder.groupBy({
    by: ['customerName'],
    where: { companyId: ctx.companyId, status: { notIn: ['PENDING', 'CANCELLED', 'REFUNDED'] }, orderDate: { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to } },
    _sum: { grandTotal: true, taxAmount: true },
    _count: { _all: true },
  });
  const list = orders.map((o) => ({ name: o.customerName || 'Walk-in', count: o._count._all, amount: r2(n(o._sum.grandTotal) - n(o._sum.taxAmount)) })).sort((a, b) => b.amount - a.amount);
  const tot = r2(list.reduce((s, x) => s + x.amount, 0));
  const rows = list.map((x) => data({ name: x.name, count: x.count, amount: x.amount, pct: pct(x.amount, tot) }, 0));
  rows.push(total({ name: 'TOTAL', count: list.reduce((s, x) => s + x.count, 0), amount: tot, pct: 100 }));
  return { subtitle: rangeText(ctx), columns: [C.name('Customer', 'អតិថិជន'), c('count', 'Sales', 'ការលក់', 'number'), C.amount('amount', 'Income (net of VAT)', 'ចំណូល'), C.pct('pct', '% of Income', '%')], rows };
}

async function expensesByVendor(ctx: ReportCtx): Promise<ReportBody> {
  const bills = await prisma.supplierBill.groupBy({
    by: ['supplierName'],
    where: { companyId: ctx.companyId, status: { notIn: ['VOIDED', 'DRAFT'] }, billDate: { ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to } },
    _sum: { subtotal: true },
    _count: { _all: true },
  });
  const list = bills.map((b) => ({ name: b.supplierName, count: b._count._all, amount: n(b._sum.subtotal) })).sort((a, b) => b.amount - a.amount);
  const tot = r2(list.reduce((s, x) => s + x.amount, 0));
  const rows = list.map((x) => data({ name: x.name, count: x.count, amount: r2(x.amount), pct: pct(x.amount, tot) }, 0));
  rows.push(total({ name: 'TOTAL', count: list.reduce((s, x) => s + x.count, 0), amount: tot, pct: 100 }));
  return { subtitle: rangeText(ctx), columns: [C.name('Vendor', 'អ្នកផ្គត់ផ្គង់'), c('count', 'Bills', 'វិក្កយបត្រ', 'number'), C.amount('amount', 'Expense (excl. VAT)', 'ចំណាយ'), C.pct('pct', '% of Total', '%')], rows };
}

async function accountListing(ctx: ReportCtx): Promise<ReportBody> {
  const [accounts, act] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, undefined, ctx.to)]);
  const rows = accounts.map((a) =>
    data({ code: a.code, name: a.name, nameKm: a.nameKm ?? '', type: a.accountType, subType: a.subType, tax: a.taxTag ?? '', active: a.isActive ? 'Active' : 'Inactive', balance: signed(a, act.get(a.id)) }, 0, { kind: 'account', id: a.id }),
  );
  const cols: ReportColumn[] = [c('code', 'Code', 'កូដ'), C.name('Account', 'គណនី'), c('nameKm', 'Khmer name', 'ឈ្មោះខ្មែរ'), C.type(), c('subType', 'Detail type', 'ប្រភេទលម្អិត'), c('tax', 'Tax line', 'ពន្ធ'), c('active', 'Status', 'ស្ថានភាព'), C.balance()];
  return { subtitle: asOfText(ctx), columns: cols, rows };
}

export const LEDGER_REPORTS: ReportDef[] = [
  { key: 'pnl-standard', category: 'company', title: 'Profit & Loss Standard', titleKm: 'ចំណេញ និងខាត', description: 'Income, cost of sales and expenses with net income for the period.', descriptionKm: 'ចំណូល ថ្លៃដើម និងចំណាយ ជាមួយប្រាក់ចំណេញសុទ្ធ', dateMode: 'range', run: pnlStandard },
  { key: 'pnl-detail', category: 'company', title: 'Profit & Loss Detail', titleKm: 'ចំណេញ និងខាត លម្អិត', description: 'Every income and expense transaction, grouped by account.', descriptionKm: 'ប្រតិបត្តិការចំណូល និងចំណាយទាំងអស់ តាមគណនី', dateMode: 'range', run: pnlDetail },
  { key: 'pnl-by-month', category: 'company', title: 'Profit & Loss by Month', titleKm: 'ចំណេញ និងខាត តាមខែ', description: 'Income and expenses side by side for each month.', descriptionKm: 'ចំណូល និងចំណាយ សម្រាប់ខែនីមួយៗ', dateMode: 'range', defaultRange: 'thisYearToDate', run: pnlByMonth },
  { key: 'pnl-prev-year', category: 'company', title: 'Profit & Loss Prev Year Comparison', titleKm: 'ចំណេញ និងខាត ធៀបឆ្នាំមុន', description: 'This period against the same period last year, with $ and % change.', descriptionKm: 'រយៈពេលនេះ ធៀបនឹងឆ្នាំមុន', dateMode: 'range', run: pnlPrevYear },
  { key: 'balance-sheet', category: 'company', title: 'Balance Sheet Standard', titleKm: 'តារាងតុល្យការ', description: 'What you own and owe, and equity, on a date.', descriptionKm: 'ទ្រព្យសកម្ម បំណុល និងមូលធន នៅថ្ងៃមួយ', dateMode: 'asOf', run: balanceSheet },
  { key: 'balance-sheet-prev-year', category: 'company', title: 'Balance Sheet Prev Year Comparison', titleKm: 'តារាងតុល្យការ ធៀបឆ្នាំមុន', description: 'Balances on a date against the same date last year.', descriptionKm: 'សមតុល្យ ធៀបនឹងថ្ងៃដដែលឆ្នាំមុន', dateMode: 'asOf', run: balanceSheetPrevYear },
  { key: 'cash-flows', category: 'company', title: 'Statement of Cash Flows', titleKm: 'របាយការណ៍លំហូរសាច់ប្រាក់', description: 'Where cash came from and went: operating, investing, financing.', descriptionKm: 'សាច់ប្រាក់ចូល និងចេញ តាមសកម្មភាព', dateMode: 'range', run: cashFlows },
  { key: 'income-by-customer', category: 'company', title: 'Income by Customer Summary', titleKm: 'ចំណូលតាមអតិថិជន', description: 'Income (net of VAT) earned from each customer.', descriptionKm: 'ចំណូលពីអតិថិជននីមួយៗ', dateMode: 'range', run: incomeByCustomer },
  { key: 'expenses-by-vendor', category: 'company', title: 'Expenses by Vendor Summary', titleKm: 'ចំណាយតាមអ្នកផ្គត់ផ្គង់', description: 'Bills (excluding VAT) from each vendor.', descriptionKm: 'ចំណាយពីអ្នកផ្គត់ផ្គង់នីមួយៗ', dateMode: 'range', run: expensesByVendor },

  { key: 'trial-balance', category: 'accountant', title: 'Trial Balance', titleKm: 'តារាងតុល្យភាពសាកល្បង', description: 'Debit and credit balance of every account on a date.', descriptionKm: 'សមតុល្យឥណពន្ធ និងឥណទាន គ្រប់គណនី', dateMode: 'asOf', run: trialBalance },
  { key: 'general-ledger', category: 'accountant', title: 'General Ledger', titleKm: 'សៀវភៅធំ', description: 'Beginning balance, every transaction and ending balance per account.', descriptionKm: 'សមតុល្យដើម ប្រតិបត្តិការ និងសមតុល្យចុង តាមគណនី', dateMode: 'range', filters: ['account'], run: generalLedger },
  { key: 'journal', category: 'accountant', title: 'Journal', titleKm: 'ទិនានុប្បវត្តិ', description: 'Each transaction with its debit and credit lines.', descriptionKm: 'ប្រតិបត្តិការនីមួយៗ ជាមួយឥណពន្ធ និងឥណទាន', dateMode: 'range', run: journal },
  { key: 'audit-trail', category: 'accountant', title: 'Audit Trail', titleKm: 'ដានសវនកម្ម', description: 'Who created, changed, posted or reversed accounting records.', descriptionKm: 'អ្នកណាបង្កើត កែ ឬលុបកំណត់ត្រាគណនេយ្យ', dateMode: 'range', defaultRange: 'last30', run: auditTrail },
  { key: 'txn-list-by-date', category: 'accountant', title: 'Transaction List by Date', titleKm: 'បញ្ជីប្រតិបត្តិការតាមកាលបរិច្ឆេទ', description: 'All posted transactions in date order.', descriptionKm: 'ប្រតិបត្តិការទាំងអស់ តាមលំដាប់ថ្ងៃ', dateMode: 'range', run: txnListByDate },
  { key: 'vat-summary', category: 'accountant', title: 'VAT Summary', titleKm: 'សង្ខេបអាករលើតម្លៃបន្ថែម', description: 'Output VAT on sales less input VAT on purchases, for the GDT return.', descriptionKm: 'អាករលើការលក់ ដកអាករលើការទិញ សម្រាប់ប្រកាសពន្ធ', dateMode: 'range', defaultRange: 'lastMonth', run: vatSummary },
  { key: 'voided-transactions', category: 'accountant', title: 'Voided/Reversed Transactions', titleKm: 'ប្រតិបត្តិការដែលបានលុបចោល', description: 'Reversed journal entries, cancelled sales and voided bills.', descriptionKm: 'ប្រតិបត្តិការត្រឡប់ ការលក់បោះបង់ និងវិក្កយបត្រលុប', dateMode: 'range', defaultRange: 'last90', run: voidedTxns },

  { key: 'account-listing', category: 'lists', title: 'Account Listing', titleKm: 'បញ្ជីគណនី', description: 'Your chart of accounts with types, tax lines and balances.', descriptionKm: 'តារាងគណនី ជាមួយប្រភេទ និងសមតុល្យ', dateMode: 'asOf', run: accountListing },
];
