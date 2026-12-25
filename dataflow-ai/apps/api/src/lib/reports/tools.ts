/** Statement Writer (formatted financial statements in Excel), Combine Reports (several companies), Company Snapshot. */
import ExcelJS from 'exceljs';
import { prisma, HttpError } from '../core';
import { runReport } from './catalog';
import { accountsOf, monthlyActivity, signed } from './ledger';
import { c, monthLabel, monthsBetween, n, r2, todayKh, ymd, type ReportColumn, type ReportParams, type ReportResult, type ReportRow } from './core';
import { addReportSheet, type Lang } from './export';

// ── Statement Writer ────────────────────────────────────────────────────────

export interface StatementWriterInput {
  asOf: string;
  from: string;
  statements: Array<'balance-sheet' | 'pnl' | 'cash-flows' | 'trial-balance'>;
  compare: boolean;
  preparedBy?: string;
  notes?: string;
  lang: Lang;
}

/** Writes a statement sheet with SUM formulas for section totals, so the accountant can adjust numbers in Excel. */
function statementSheet(wb: ExcelJS.Workbook, r: ReportResult, lang: Lang, sheet: string) {
  const ws = wb.addWorksheet(sheet, { views: [{ showGridLines: false }] });
  const money = r.columns.filter((x) => x.type === 'money');
  const cols: ReportColumn[] = [r.columns[0], ...money];
  ws.getColumn(1).width = 52;
  money.forEach((_, i) => (ws.getColumn(i + 2).width = 18));
  const span = cols.length;
  const put = (row: number, text: string, size: number, bold = true) => {
    ws.mergeCells(row, 1, row, span);
    const cell = ws.getCell(row, 1);
    cell.value = text;
    cell.font = { bold, size, name: 'Calibri' };
    cell.alignment = { horizontal: 'center' };
  };
  put(1, r.companyName, 14);
  put(2, lang === 'km' ? r.titleKm : r.title, 13);
  put(3, r.subtitle, 10, false);
  const hr = ws.getRow(5);
  cols.forEach((x, i) => {
    if (i === 0) return;
    const cell = hr.getCell(i + 1);
    cell.value = lang === 'km' ? x.labelKm ?? x.label : x.label;
    cell.font = { bold: true };
    cell.alignment = { horizontal: 'right' };
    cell.border = { bottom: { style: 'thin' } };
  });
  let rn = 6;
  const headerStack: Array<{ name: string; level: number; start: number }> = [];
  const dataRowsByLevel: Array<{ row: number; level: number }> = [];
  const named = new Map<string, number>();
  const L = (i: number) => String.fromCharCode(65 + i);
  for (const row of r.rows) {
    const x = ws.getRow(rn);
    const name = String(row.cells[r.columns[0].key] ?? row.cells.name ?? '');
    const lvl = row.level ?? 0;
    x.getCell(1).value = name;
    x.getCell(1).alignment = { indent: lvl * 2 };
    if (row.kind === 'header') {
      x.font = { bold: true };
      while (headerStack.length && headerStack[headerStack.length - 1].level >= lvl) headerStack.pop();
      headerStack.push({ name, level: lvl, start: rn + 1 });
    }
    let formulaDone = false;
    if (row.kind === 'subtotal' || row.kind === 'total') {
      x.font = { bold: true };
      const h = [...headerStack].reverse().find((s) => s.level === lvl && new RegExp(`^total ${s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i').test(name));
      const ref = (key: string) => named.get(key.toLowerCase());
      const combo: Record<string, [string, string, '+' | '-']> = {
        'gross profit': ['total income', 'total cost of goods sold', '-'],
        'net income': ['gross profit', 'total expenses', '-'],
        'total liabilities & equity': ['total liabilities', 'total equity', '+'],
      };
      money.forEach((m, i) => {
        const col = L(i + 1);
        const cell = x.getCell(i + 2);
        const v = row.cells[m.key];
        if (h) {
          const parts = dataRowsByLevel.filter((d) => d.row >= h.start && d.level > lvl).map((d) => `${col}${d.row}`);
          if (parts.length && parts.length <= 1200) {
            cell.value = { formula: parts.join('+'), result: typeof v === 'number' ? v : 0 };
            formulaDone = true;
          }
        } else if (combo[name.toLowerCase()]) {
          const [a, b, op] = combo[name.toLowerCase()];
          const ra = ref(a);
          const rb = ref(b);
          if (ra) {
            cell.value = { formula: rb ? `${col}${ra}${op}${col}${rb}` : `${col}${ra}`, result: typeof v === 'number' ? v : 0 };
            formulaDone = true;
          }
        }
        if (!formulaDone && typeof v === 'number') cell.value = v;
        cell.numFmt = '#,##0.00;(#,##0.00);"-"';
        cell.border = row.kind === 'total' ? { top: { style: 'thin' }, bottom: { style: 'double' } } : { top: { style: 'thin' } };
      });
      named.set(name.toLowerCase(), rn);
    } else {
      money.forEach((m, i) => {
        const v = row.cells[m.key];
        if (typeof v === 'number') {
          const cell = x.getCell(i + 2);
          cell.value = v;
          cell.numFmt = '#,##0.00;(#,##0.00);"-"';
        }
      });
      if (row.kind === 'data') dataRowsByLevel.push({ row: rn, level: lvl });
    }
    rn++;
  }
  ws.pageSetup = { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
  ws.headerFooter = { oddFooter: `&L${r.companyName}&R&P / &N` };
}

export async function statementWriter(companyId: string, input: StatementWriterInput): Promise<Buffer> {
  const co = await prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true, taxIdentifier: true, baseCurrency: true } });
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AutoBooks Statement Writer';
  const cover = wb.addWorksheet(input.lang === 'km' ? 'គម្រប' : 'Cover', { views: [{ showGridLines: false }] });
  cover.getColumn(1).width = 4;
  cover.getColumn(2).width = 70;
  const line = (r: number, text: string, size: number, bold = false, color = 'FF0F172A') => {
    const cell = cover.getCell(r, 2);
    cell.value = text;
    cell.font = { size, bold, color: { argb: color } };
  };
  line(4, co?.displayName || co?.name || '', 22, true);
  line(6, input.lang === 'km' ? 'របាយការណ៍ហិរញ្ញវត្ថុ' : 'Financial Statements', 16, true, 'FF1E3A8A');
  line(7, `For the period ${input.from} to ${input.asOf}`, 12);
  if (co?.taxIdentifier) line(9, `VAT TIN: ${co.taxIdentifier}`, 11);
  line(10, `Currency: ${co?.baseCurrency ?? 'USD'} · Accrual basis`, 11);
  if (input.preparedBy) line(12, `Prepared by: ${input.preparedBy}`, 11);
  line(13, `Prepared on: ${todayKh()}`, 11);
  line(15, 'Contents', 12, true);
  const names: Record<string, string> = { 'balance-sheet': 'Balance Sheet', pnl: 'Profit & Loss', 'cash-flows': 'Statement of Cash Flows', 'trial-balance': 'Trial Balance' };
  input.statements.forEach((s, i) => line(16 + i, `${i + 1}. ${names[s]}`, 11));
  if (input.notes?.trim()) line(16 + input.statements.length, `${input.statements.length + 1}. Notes to the financial statements`, 11);

  const period: ReportParams = { range: 'custom', from: input.from, to: input.asOf };
  for (const s of input.statements) {
    if (s === 'balance-sheet') statementSheet(wb, await runReport(companyId, input.compare ? 'balance-sheet-prev-year' : 'balance-sheet', { range: 'custom', to: input.asOf }), input.lang, 'Balance Sheet');
    if (s === 'pnl') statementSheet(wb, await runReport(companyId, input.compare ? 'pnl-prev-year' : 'pnl-standard', period), input.lang, 'Profit & Loss');
    if (s === 'cash-flows') statementSheet(wb, await runReport(companyId, 'cash-flows', period), input.lang, 'Cash Flows');
    if (s === 'trial-balance') statementSheet(wb, await runReport(companyId, 'trial-balance', { range: 'custom', to: input.asOf }), input.lang, 'Trial Balance');
  }
  if (input.notes?.trim()) {
    const ws = wb.addWorksheet('Notes', { views: [{ showGridLines: false }] });
    ws.getColumn(1).width = 110;
    ws.getCell(1, 1).value = 'Notes to the financial statements';
    ws.getCell(1, 1).font = { bold: true, size: 13 };
    input.notes
      .split(/\n/)
      .slice(0, 400)
      .forEach((p, i) => {
        const cell = ws.getCell(i + 3, 1);
        cell.value = p;
        cell.alignment = { wrapText: true, vertical: 'top' };
      });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ── Combine Reports from multiple companies ────────────────────────────────

export const COMBINABLE = ['pnl-standard', 'balance-sheet', 'trial-balance', 'cash-flows', 'income-by-customer', 'expenses-by-vendor', 'ar-aging-summary', 'ap-aging-summary', 'sales-by-item-summary', 'sales-by-customer-summary', 'inventory-valuation-summary', 'payroll-summary', 'vat-summary'];

export async function combineReports(companyIds: string[], reportKey: string, params: ReportParams): Promise<ReportResult> {
  if (!COMBINABLE.includes(reportKey)) throw new HttpError(400, 'This report cannot be combined');
  const companies = await prisma.company.findMany({ where: { id: { in: companyIds } }, select: { id: true, name: true, displayName: true } });
  const ordered = companyIds.map((id) => companies.find((x) => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x);
  const results = await Promise.all(ordered.map((co) => runReport(co.id, reportKey, params)));
  const base = results[0];
  const labelKey = base.columns[0].key;
  const money = base.columns.filter((x) => (x.type === 'money' || x.type === 'number') && x.key !== 'count');
  const short = (co: (typeof ordered)[number]) => (co.displayName || co.name).slice(0, 24);

  // Ordered merge of row labels across companies.
  const merged: Array<{ label: string; kind: ReportRow['kind']; level?: number }> = [];
  const pos = new Map<string, number>();
  const keyOf = (r: ReportRow) => `${r.kind}|${r.level ?? 0}|${String(r.cells[labelKey] ?? r.cells.name ?? r.cells.type ?? '')}`;
  for (const res of results) {
    let prev = -1;
    for (const row of res.rows) {
      const k = keyOf(row);
      if (pos.has(k)) {
        prev = pos.get(k)!;
        continue;
      }
      const at = prev + 1;
      merged.splice(at, 0, { label: k, kind: row.kind, level: row.level });
      for (const [kk, v] of pos) if (v >= at) pos.set(kk, v + 1);
      pos.set(k, at);
      prev = at;
    }
  }
  const values = results.map((res) => new Map(res.rows.map((r) => [keyOf(r), r])));
  const columns: ReportColumn[] = [base.columns[0]];
  for (const m of money) {
    ordered.forEach((co, i) => columns.push(c(`${m.key}__${i}`, money.length > 1 ? `${short(co)} · ${m.label}` : short(co), money.length > 1 ? `${short(co)} · ${m.labelKm ?? m.label}` : short(co), m.type)));
    columns.push(c(`${m.key}__total`, money.length > 1 ? `TOTAL ${m.label}` : 'TOTAL', 'សរុប', m.type));
  }
  const rows: ReportRow[] = merged.map((mrow) => {
    const cells: Record<string, string | number | null> = { [labelKey]: mrow.label.split('|').slice(2).join('|') };
    for (const m of money) {
      let t = 0;
      let any = false;
      values.forEach((vm, i) => {
        const v = vm.get(mrow.label)?.cells[m.key];
        if (typeof v === 'number') {
          cells[`${m.key}__${i}`] = v;
          t = r2(t + v);
          any = true;
        }
      });
      if (any) cells[`${m.key}__total`] = t;
    }
    return { cells, kind: mrow.kind, level: mrow.level };
  });
  return {
    ...base,
    key: `combined:${reportKey}`,
    title: `${base.title} — Combined`,
    titleKm: `${base.titleKm} — រួមបញ្ចូល`,
    companyName: ordered.map(short).join(' + '),
    subtitle: `${base.subtitle} · ${ordered.length} companies`,
    columns,
    rows,
    notes: ['Rows are matched by name; balances are added without currency conversion or eliminations.'],
  };
}

export async function combineXlsx(companyIds: string[], reportKeys: string[], params: ReportParams, lang: Lang) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AutoBooks Combine Reports';
  const used = new Set<string>();
  for (const k of reportKeys) addReportSheet(wb, await combineReports(companyIds, k, params), lang, used);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ── Company Snapshot ────────────────────────────────────────────────────────

export async function companySnapshot(companyId: string) {
  const today = todayKh();
  const y = Number(today.slice(0, 4));
  const to = new Date(`${today}T23:59:59.999Z`);
  const from12 = new Date(Date.UTC(y, Number(today.slice(5, 7)) - 12, 1));
  const ytdFrom = new Date(Date.UTC(y, 0, 1));
  const lastYtdFrom = new Date(Date.UTC(y - 1, 0, 1));
  const lastYtdTo = new Date(Date.UTC(y - 1, Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)), 23, 59, 59));
  const [accounts, mon, lastMon] = await Promise.all([accountsOf(companyId), monthlyActivity(companyId, from12, to), monthlyActivity(companyId, lastYtdFrom, lastYtdTo)]);
  const months = monthsBetween(from12, to, 13).slice(-12);
  const trend = months.map((m) => {
    let income = 0;
    let expense = 0;
    for (const a of accounts) {
      const x = mon.get(a.id)?.get(m);
      if (!x) continue;
      if (a.accountType === 'REVENUE') income += signed(a, x);
      if (a.accountType === 'EXPENSE') expense += signed(a, x);
    }
    return { month: m, label: monthLabel(m), income: r2(income), expense: r2(expense), net: r2(income - expense) };
  });
  const sumYtd = (m: Map<string, Map<string, { debit: number; credit: number }>>, fromKey: string) => {
    let inc = 0;
    let exp = 0;
    for (const a of accounts) {
      const am = m.get(a.id);
      if (!am) continue;
      for (const [k, x] of am) {
        if (k < fromKey) continue;
        if (a.accountType === 'REVENUE') inc += signed(a, x);
        if (a.accountType === 'EXPENSE') exp += signed(a, x);
      }
    }
    return { income: r2(inc), expense: r2(exp), net: r2(inc - exp) };
  };
  const ytd = sumYtd(mon, `${y}-01`);
  const lastYtd = sumYtd(lastMon, `${y - 1}-01`);

  const balRows = await prisma.journalEntryLine.groupBy({ by: ['accountId'], where: { companyId, journalEntry: { status: { in: ['POSTED', 'REVERSED'] }, entryDate: { lte: to } } }, _sum: { debit: true, credit: true } });
  const bal = new Map(balRows.map((r) => [r.accountId, { debit: n(r._sum.debit), credit: n(r._sum.credit) }]));
  const balances = accounts
    .filter((a) => ['CASH', 'BANK', 'UNDEPOSITED_FUNDS', 'AR', 'AP', 'CREDIT_CARD', 'LOAN', 'INVENTORY'].includes(a.subType))
    .map((a) => ({ id: a.id, code: a.code, name: a.name, nameKm: a.nameKm, subType: a.subType, balance: signed(a, bal.get(a.id)) }))
    .filter((a) => a.balance !== 0);

  const saleWhere = { companyId, status: { notIn: ['PENDING', 'CANCELLED', 'REFUNDED'] }, orderDate: { gte: ytdFrom, lte: to } };
  const [topCust, topItems, topVendors, overdue, billsDue] = await Promise.all([
    prisma.salesOrder.groupBy({ by: ['customerName'], where: saleWhere, _sum: { grandTotal: true, taxAmount: true }, orderBy: { _sum: { grandTotal: 'desc' } }, take: 6 }),
    prisma.salesOrderItem.groupBy({ by: ['productName'], where: { order: saleWhere }, _sum: { lineTotal: true, quantity: true }, orderBy: { _sum: { lineTotal: 'desc' } }, take: 6 }),
    prisma.supplierBill.groupBy({ by: ['supplierName'], where: { companyId, status: { notIn: ['VOIDED', 'DRAFT'] }, billDate: { gte: ytdFrom, lte: to } }, _sum: { subtotal: true }, orderBy: { _sum: { subtotal: 'desc' } }, take: 6 }),
    prisma.salesOrder.findMany({ where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, dueDate: { lt: new Date(`${today}T00:00:00.000Z`) } }, select: { grandTotal: true, paidAmount: true } }),
    prisma.supplierBill.findMany({ where: { companyId, status: { in: ['APPROVED', 'PARTIAL'] }, dueDate: { lte: new Date(Date.now() + 7 * 86400_000) } }, select: { totalAmount: true, paidAmount: true } }),
  ]);
  const od = overdue.filter((o) => o.grandTotal - o.paidAmount > 0.004);
  return {
    asOf: today,
    trend,
    ytd,
    lastYtd,
    balances,
    topCustomers: topCust.map((x) => ({ name: x.customerName || 'Walk-in', amount: r2(n(x._sum.grandTotal) - n(x._sum.taxAmount)) })),
    topItems: topItems.map((x) => ({ name: x.productName, amount: r2(n(x._sum.lineTotal)), qty: n(x._sum.quantity) })),
    topVendors: topVendors.map((x) => ({ name: x.supplierName, amount: r2(n(x._sum.subtotal)) })),
    reminders: {
      overdueInvoices: od.length,
      overdueAmount: r2(od.reduce((s, o) => s + o.grandTotal - o.paidAmount, 0)),
      billsDueSoon: billsDue.length,
      billsDueAmount: r2(billsDue.reduce((s, b) => s + n(b.totalAmount) - n(b.paidAmount), 0)),
    },
    generatedAt: ymd(new Date()),
  };
}
