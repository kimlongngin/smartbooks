/** Inventory, Employees & Payroll, Banking, Lists, Budgets & Forecasts. */
import { prisma } from '../core';
import { ensureBankingSetup } from '../bankingService';
import { accountsOf, activity, monthlyActivity, pnlRows, signed } from './ledger';
import { openPoLines } from './trade';
import {
  C,
  asOfText,
  c,
  data,
  groupBy,
  header,
  inRange,
  monthLabel,
  monthsBetween,
  n,
  pct,
  r2,
  rangeText,
  subtotal,
  total,
  ymd,
  type ReportBody,
  type ReportCtx,
  type ReportDef,
  type ReportRow,
} from './core';

// ── inventory ───────────────────────────────────────────────────────────────

async function stockItems(ctx: ReportCtx) {
  return prisma.product.findMany({
    where: { companyId: ctx.companyId, trackInventory: true, status: { not: 'ARCHIVED' }, ...(ctx.params.productId ? { id: ctx.params.productId } : {}) },
    orderBy: { name: 'asc' },
    select: { id: true, sku: true, shortCode: true, name: true, unit: true, stockQty: true, reservedQty: true, reorderLevel: true, purchaseCost: true, sellingPrice: true, category: { select: { name: true } } },
  });
}

async function valuationSummary(ctx: ReportCtx): Promise<ReportBody> {
  const items = await stockItems(ctx);
  const list = items.map((p) => ({ p, value: r2(p.stockQty * (p.purchaseCost ?? 0)), retail: r2(p.stockQty * p.sellingPrice) }));
  const tv = r2(list.reduce((s, x) => s + x.value, 0));
  const tr = r2(list.reduce((s, x) => s + x.retail, 0));
  const rows: ReportRow[] = list.map(({ p, value, retail }) =>
    data({ name: p.name, sku: p.sku, onHand: p.stockQty, cost: p.purchaseCost ?? 0, value, pct: pct(value, tv), price: p.sellingPrice, retail, retailPct: pct(retail, tr) }, 0, { kind: 'item', id: p.id }),
  );
  rows.push(total({ name: 'TOTAL', onHand: items.reduce((s, p) => s + p.stockQty, 0), value: tv, pct: 100, retail: tr, retailPct: 100 }));
  return {
    subtitle: 'Stock on hand now',
    columns: [C.name('Item', 'ទំនិញ'), c('sku', 'SKU', 'SKU'), C.qty('onHand', 'On Hand', 'មានក្នុងស្តុក'), C.amount('cost', 'Avg Cost', 'ថ្លៃមធ្យម'), C.amount('value', 'Asset Value', 'តម្លៃទ្រព្យ'), C.pct('pct', '% of Tot Asset', '%'), C.amount('price', 'Sales Price', 'តម្លៃលក់'), C.amount('retail', 'Retail Value', 'តម្លៃលក់សរុប'), C.pct('retailPct', '% of Tot Retail', '%')],
    rows,
    notes: ['Values use each item’s current average cost; quantities are today’s stock.'],
  };
}

async function valuationDetail(ctx: ReportCtx): Promise<ReportBody> {
  const moves = await prisma.inventoryMovement.findMany({
    where: { companyId: ctx.companyId, createdAt: inRange(ctx), ...(ctx.params.productId ? { productId: ctx.params.productId } : {}) },
    orderBy: [{ productId: 'asc' }, { createdAt: 'asc' }],
    take: 20000,
    select: { productId: true, movementType: true, quantityDelta: true, balanceAfter: true, unitCost: true, totalCost: true, warehouse: true, targetWarehouse: true, referenceType: true, reason: true, createdAt: true, journalEntryId: true, product: { select: { name: true, sku: true, purchaseCost: true } } },
  });
  const by = groupBy(moves, (m) => m.productId);
  const rows: ReportRow[] = [];
  let grand = 0;
  for (const [pid, list] of by) {
    rows.push({ ...header(`${list[0].product.name} (${list[0].product.sku})`), link: { kind: 'item', id: pid } });
    let qty = 0;
    let val = 0;
    for (const m of list) {
      const cost = m.unitCost ?? list[0].product.purchaseCost ?? 0;
      // A transfer moves stock between sites: the quantity is what moved, the company total does not change.
      const moved = m.movementType === 'TRANSFER';
      const delta = moved ? 0 : m.quantityDelta;
      // totalCost is stored as a positive size; the sign follows the quantity (stock out lowers the value).
      const amt = moved ? 0 : r2(Math.sign(delta) * Math.abs(m.totalCost ?? delta * cost));
      qty += delta;
      val = r2(val + amt);
      const memo = moved ? `moved ${m.quantityDelta}: ${m.warehouse} → ${m.targetWarehouse ?? '?'}${m.reason ? ` · ${m.reason}` : ''}` : m.reason ?? m.referenceType ?? '';
      rows.push(data({ type: m.movementType.replace(/_/g, ' ').toLowerCase(), date: ymd(m.createdAt), name: m.warehouse, memo, qty: moved ? null : delta, cost, onHand: m.balanceAfter, amount: amt }, 1, m.journalEntryId ? { kind: 'entry', id: m.journalEntryId } : undefined));
    }
    rows.push(subtotal({ name: `Total ${list[0].product.name}`, qty, amount: val }));
    grand = r2(grand + val);
  }
  rows.push(total({ name: 'TOTAL', amount: grand }));
  return { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.name('Site', 'ឃ្លាំង'), C.memo(), C.qty(), C.amount('cost', 'Cost', 'ថ្លៃ'), C.qty('onHand', 'On Hand', 'នៅសល់'), C.amount('amount', 'Value change', 'ប្រែប្រួលតម្លៃ')], rows };
}

async function stockStatusByItem(ctx: ReportCtx): Promise<ReportBody> {
  const [items, po] = await Promise.all([stockItems(ctx), openPoLines(ctx.companyId, ctx.params.productId)]);
  const onPo = new Map<string, { qty: number; next: Date | null }>();
  for (const l of po) {
    if (!l.productId || l.orderedQty <= l.receivedQty) continue;
    const cur = onPo.get(l.productId) ?? { qty: 0, next: null };
    cur.qty += l.orderedQty - l.receivedQty;
    if (l.po.expectedDate && (!cur.next || l.po.expectedDate < cur.next)) cur.next = l.po.expectedDate;
    onPo.set(l.productId, cur);
  }
  const rows = items.map((p) => {
    const avail = p.stockQty - p.reservedQty;
    const o = onPo.get(p.id);
    return data({ name: p.name, sku: p.sku, category: p.category?.name ?? '', reorder: p.reorderLevel, onHand: p.stockQty, reserved: p.reservedQty, avail, order: avail <= p.reorderLevel ? 'Order' : '', onPo: o?.qty ?? 0, next: ymd(o?.next) }, 0, { kind: 'item', id: p.id });
  });
  return {
    subtitle: 'Stock now',
    columns: [C.name('Item', 'ទំនិញ'), c('sku', 'SKU', 'SKU'), c('category', 'Category', 'ប្រភេទ'), C.qty('reorder', 'Reorder Pt', 'កម្រិតបញ្ជាថ្មី'), C.qty('onHand', 'On Hand', 'មាន'), C.qty('reserved', 'On Sales Order', 'កក់ទុក'), C.qty('avail', 'Available', 'អាចលក់'), c('order', 'Order', 'ត្រូវបញ្ជា'), C.qty('onPo', 'On PO', 'កំពុងបញ្ជាទិញ'), C.date('next', 'Next Deliv', 'ថ្ងៃដឹកបន្ទាប់')],
    rows,
  };
}

async function stockStatusBySite(ctx: ReportCtx): Promise<ReportBody> {
  const bal = await prisma.stockBalance.findMany({
    where: { companyId: ctx.companyId, ...(ctx.params.warehouseId ? { warehouseId: ctx.params.warehouseId } : {}), ...(ctx.params.productId ? { productId: ctx.params.productId } : {}) },
    select: { onHand: true, minQty: true, maxQty: true, warehouse: { select: { name: true, type: true } }, product: { select: { id: true, name: true, sku: true, purchaseCost: true } } },
  });
  const by = groupBy(
    bal.filter((b) => b.warehouse.type !== 'TRANSIT' || b.onHand !== 0).sort((a, b) => a.warehouse.name.localeCompare(b.warehouse.name) || a.product.name.localeCompare(b.product.name)),
    (b) => b.warehouse.name,
  );
  const rows: ReportRow[] = [];
  let gv = 0;
  for (const [site, list] of by) {
    rows.push(header(site));
    let v = 0;
    for (const b of list) {
      const value = r2(b.onHand * (b.product.purchaseCost ?? 0));
      v = r2(v + value);
      rows.push(data({ name: b.product.name, sku: b.product.sku, onHand: b.onHand, min: b.minQty ?? null, max: b.maxQty ?? null, low: b.minQty != null && b.onHand <= b.minQty ? 'Low' : '', value }, 1, { kind: 'item', id: b.product.id }));
    }
    rows.push(subtotal({ name: `Total ${site}`, onHand: list.reduce((s, b) => s + b.onHand, 0), value: v }));
    gv = r2(gv + v);
  }
  rows.push(total({ name: 'TOTAL', value: gv }));
  return { subtitle: 'Stock now, per warehouse', columns: [C.name('Item', 'ទំនិញ'), c('sku', 'SKU', 'SKU'), C.qty('onHand', 'On Hand', 'មាន'), C.qty('min', 'Min', 'អប្បបរមា'), C.qty('max', 'Max', 'អតិបរមា'), c('low', 'Status', 'ស្ថានភាព'), C.amount('value', 'Value', 'តម្លៃ')], rows };
}

async function physicalWorksheet(ctx: ReportCtx): Promise<ReportBody> {
  const items = await stockItems(ctx);
  const rows = items.map((p) => data({ name: p.name, sku: p.sku, code: p.shortCode ?? '', unit: p.unit, onHand: p.stockQty, count: '', diff: '' }, 0, { kind: 'item', id: p.id }));
  return { subtitle: `Count sheet printed ${ctx.toYmd}`, columns: [C.name('Item', 'ទំនិញ'), c('sku', 'SKU', 'SKU'), c('code', 'Code', 'កូដ'), c('unit', 'Unit', 'ឯកតា'), C.qty('onHand', 'Quantity On Hand', 'ក្នុងប្រព័ន្ធ'), c('count', 'Physical Count', 'រាប់ជាក់ស្តែង'), c('diff', 'Difference', 'ខុសគ្នា')], rows, notes: ['Print, count each shelf and write the counted quantity. Enter differences in Stock → Count.'] };
}

async function itemPriceList(ctx: ReportCtx): Promise<ReportBody> {
  const items = await prisma.product.findMany({
    where: { companyId: ctx.companyId, status: { not: 'ARCHIVED' } },
    orderBy: { name: 'asc' },
    select: { id: true, sku: true, shortCode: true, name: true, nameKm: true, unit: true, sellingPrice: true, purchaseCost: true, discountAmount: true, category: { select: { name: true } } },
  });
  const rows = items.map((p) => data({ name: p.name, nameKm: p.nameKm ?? '', sku: p.sku, code: p.shortCode ?? '', category: p.category?.name ?? '', unit: p.unit, price: p.sellingPrice, cost: p.purchaseCost ?? null, margin: p.sellingPrice ? pct(p.sellingPrice - (p.purchaseCost ?? 0), p.sellingPrice) : 0 }, 0, { kind: 'item', id: p.id }));
  return { subtitle: 'Current prices', columns: [C.name('Item', 'ទំនិញ'), c('nameKm', 'Khmer name', 'ឈ្មោះខ្មែរ'), c('sku', 'SKU', 'SKU'), c('code', 'Code', 'កូដ'), c('category', 'Category', 'ប្រភេទ'), c('unit', 'Unit', 'ឯកតា'), C.amount('price', 'Price', 'តម្លៃលក់'), C.amount('cost', 'Cost', 'ថ្លៃដើម'), C.pct('margin', 'Margin %', 'ចំណេញ %')], rows };
}

// ── payroll ─────────────────────────────────────────────────────────────────

const PAYROLL_COUNTED = ['APPROVED', 'PAID', 'FINANCE_REVIEWED', 'HR_REVIEWED', 'LOCKED', 'POSTED'];
async function payrollItems(ctx: ReportCtx) {
  return prisma.payrollRunItem.findMany({
    where: { companyId: ctx.companyId, payrollRun: { status: { in: PAYROLL_COUNTED }, payDate: inRange(ctx) }, ...(ctx.params.employeeId ? { employeeId: ctx.params.employeeId } : {}) },
    include: { employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true } }, payrollRun: { select: { runNumber: true, periodKey: true, payDate: true, status: true } } },
    orderBy: { payrollRun: { payDate: 'asc' } },
    take: 20000,
  });
}
const empName = (e: { firstName: string; lastName: string; employeeCode: string }) => `${e.firstName} ${e.lastName}`.trim() + ` (${e.employeeCode})`;

async function payrollSummary(ctx: ReportCtx): Promise<ReportBody> {
  const items = await payrollItems(ctx);
  const by = groupBy(items, (i) => i.employeeId);
  const keys = ['gross', 'tax', 'eeNssf', 'net', 'erNssf', 'cost'] as const;
  const tot = Object.fromEntries(keys.map((k) => [k, 0])) as Record<(typeof keys)[number], number>;
  const rows: ReportRow[] = [];
  for (const list of by.values()) {
    const v = {
      gross: r2(list.reduce((s, i) => s + n(i.grossSalaryUsd), 0)),
      tax: r2(list.reduce((s, i) => s + n(i.taxOnSalaryUsd), 0)),
      eeNssf: r2(list.reduce((s, i) => s + n(i.employeeNssfUsd), 0)),
      net: r2(list.reduce((s, i) => s + n(i.netSalaryUsd), 0)),
      erNssf: r2(list.reduce((s, i) => s + n(i.employerNssfUsd), 0)),
      cost: 0,
    };
    v.cost = r2(v.gross + v.erNssf);
    for (const k of keys) tot[k] = r2(tot[k] + v[k]);
    rows.push(data({ name: empName(list[0].employee), dept: list[0].employee.department, runs: list.length, ...v }, 0, { kind: 'employee', id: list[0].employeeId }));
  }
  rows.sort((a, b) => String(a.cells.name).localeCompare(String(b.cells.name)));
  rows.push(total({ name: 'TOTAL', runs: items.length, ...tot }));
  return {
    subtitle: rangeText(ctx),
    columns: [C.name('Employee', 'បុគ្គលិក'), c('dept', 'Department', 'នាយកដ្ឋាន'), c('runs', 'Pay runs', 'ដង', 'number'), C.amount('gross', 'Gross Pay', 'ប្រាក់ខែដុល'), C.amount('tax', 'Tax on Salary', 'ពន្ធលើប្រាក់បៀវត្ស'), C.amount('eeNssf', 'Employee NSSF', 'ប.ស.ស បុគ្គលិក'), C.amount('net', 'Net Pay', 'ប្រាក់ខែសុទ្ធ'), C.amount('erNssf', 'Employer NSSF', 'ប.ស.ស និយោជក'), C.amount('cost', 'Total Cost', 'ចំណាយសរុប')],
    rows,
  };
}
async function employeeEarnings(ctx: ReportCtx): Promise<ReportBody> {
  const items = await payrollItems(ctx);
  const by = groupBy(items, (i) => i.employeeId);
  const keys = ['base', 'allow', 'ot', 'bonus', 'comm', 'reimb', 'gross'] as const;
  const tot = Object.fromEntries(keys.map((k) => [k, 0])) as Record<(typeof keys)[number], number>;
  const rows: ReportRow[] = [];
  for (const list of by.values()) {
    const v = {
      base: r2(list.reduce((s, i) => s + n(i.proratedBaseUsd || i.baseSalaryUsd), 0)),
      allow: r2(list.reduce((s, i) => s + n(i.allowancesUsd), 0)),
      ot: r2(list.reduce((s, i) => s + n(i.overtimeUsd), 0)),
      bonus: r2(list.reduce((s, i) => s + n(i.bonusUsd), 0)),
      comm: r2(list.reduce((s, i) => s + n(i.commissionUsd), 0)),
      reimb: r2(list.reduce((s, i) => s + n(i.reimbursementsUsd), 0)),
      gross: r2(list.reduce((s, i) => s + n(i.grossSalaryUsd), 0)),
    };
    for (const k of keys) tot[k] = r2(tot[k] + v[k]);
    rows.push(data({ name: empName(list[0].employee), ...v }, 0, { kind: 'employee', id: list[0].employeeId }));
  }
  rows.push(total({ name: 'TOTAL', ...tot }));
  return {
    subtitle: rangeText(ctx),
    columns: [C.name('Employee', 'បុគ្គលិក'), C.amount('base', 'Salary', 'ប្រាក់ខែ'), C.amount('allow', 'Allowances', 'ប្រាក់ឧបត្ថម្ភ'), C.amount('ot', 'Overtime', 'ថែមម៉ោង'), C.amount('bonus', 'Bonus', 'ប្រាក់រង្វាន់'), C.amount('comm', 'Commission', 'កម្រៃជើងសារ'), C.amount('reimb', 'Reimbursed', 'សងវិញ'), C.amount('gross', 'Gross Pay', 'ដុល')],
    rows,
  };
}
async function payrollLiabilities(ctx: ReportCtx): Promise<ReportBody> {
  const [accounts, act, period] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, undefined, ctx.to), payrollItems({ ...ctx, from: new Date(Date.UTC(ctx.to.getUTCFullYear(), ctx.to.getUTCMonth(), 1)) })]);
  const liab = accounts.filter((a) => a.accountType === 'LIABILITY' && (a.subType === 'NSSF_PAYABLE' || a.taxTag === 'NSSF' || a.taxTag === 'PAYROLL_TOS' || /salary|payroll|wage|nssf/i.test(a.name)));
  const rows: ReportRow[] = [header('Ledger balances')];
  let t = 0;
  for (const a of liab) {
    const b = signed(a, act.get(a.id));
    t = r2(t + b);
    rows.push(data({ name: `${a.code} · ${a.name}`, amount: b }, 1, { kind: 'account', id: a.id }));
  }
  rows.push(subtotal({ name: 'Total payroll liabilities', amount: t }));
  rows.push(header('Accrued this month'));
  rows.push(data({ name: 'Tax on Salary withheld', amount: r2(period.reduce((s, i) => s + n(i.taxOnSalaryUsd), 0)) }, 1));
  rows.push(data({ name: 'NSSF — employee share', amount: r2(period.reduce((s, i) => s + n(i.employeeNssfUsd), 0)) }, 1));
  rows.push(data({ name: 'NSSF — employer share', amount: r2(period.reduce((s, i) => s + n(i.employerNssfUsd), 0)) }, 1));
  rows.push(data({ name: 'Net pay not yet paid', amount: r2(period.filter((i) => i.paymentStatus !== 'PAID').reduce((s, i) => s + n(i.netSalaryUsd) - n(i.paidAmountUsd), 0)) }, 1));
  return { subtitle: asOfText(ctx), columns: [C.name('Payroll Item', 'មុខការ'), C.amount('amount', 'Balance', 'សមតុល្យ')], rows };
}
async function payrollByPayee(ctx: ReportCtx): Promise<ReportBody> {
  const items = await payrollItems(ctx);
  const by = groupBy(items, (i) => i.employeeId);
  const rows: ReportRow[] = [];
  for (const list of by.values()) {
    rows.push({ ...header(empName(list[0].employee)), link: { kind: 'employee', id: list[0].employeeId } });
    for (const i of list) rows.push(data({ date: ymd(i.payrollRun.payDate), num: i.payrollRun.runNumber, period: i.payrollRun.periodKey, gross: n(i.grossSalaryUsd), deduct: r2(n(i.taxOnSalaryUsd) + n(i.employeeNssfUsd) + n(i.otherDeductionsUsd) + n(i.unpaidLeaveDeductionUsd)), net: n(i.netSalaryUsd), status: i.paymentStatus }, 1));
    rows.push(subtotal({ name: 'Total', gross: r2(list.reduce((s, i) => s + n(i.grossSalaryUsd), 0)), net: r2(list.reduce((s, i) => s + n(i.netSalaryUsd), 0)) }));
  }
  rows.push(total({ name: 'TOTAL', gross: r2(items.reduce((s, i) => s + n(i.grossSalaryUsd), 0)), net: r2(items.reduce((s, i) => s + n(i.netSalaryUsd), 0)) }));
  return { subtitle: rangeText(ctx), columns: [C.name('Employee', 'បុគ្គលិក'), C.date(), C.num(), c('period', 'Period', 'ខែ'), C.amount('gross', 'Gross', 'ដុល'), C.amount('deduct', 'Deductions', 'កាត់'), C.amount('net', 'Net Pay', 'សុទ្ធ'), c('status', 'Paid', 'បានបង់')], rows };
}
async function employeeContactList(ctx: ReportCtx): Promise<ReportBody> {
  const emps = await prisma.employee.findMany({ where: { companyId: ctx.companyId }, orderBy: [{ status: 'asc' }, { firstName: 'asc' }], select: { id: true, employeeCode: true, firstName: true, lastName: true, fullNameKm: true, position: true, department: true, phone: true, email: true, hireDate: true, status: true } });
  const rows = emps.map((e) => data({ code: e.employeeCode, name: `${e.firstName} ${e.lastName}`.trim(), nameKm: e.fullNameKm ?? '', position: e.position, dept: e.department, phone: e.phone ?? '', email: e.email ?? '', hired: ymd(e.hireDate), status: e.status }, 0, { kind: 'employee', id: e.id }));
  return { subtitle: `${emps.length} employees`, columns: [c('code', 'ID', 'លេខ'), C.name('Employee', 'បុគ្គលិក'), c('nameKm', 'Khmer name', 'ឈ្មោះខ្មែរ'), c('position', 'Position', 'តួនាទី'), c('dept', 'Department', 'នាយកដ្ឋាន'), c('phone', 'Phone', 'ទូរស័ព្ទ'), c('email', 'Email', 'អ៊ីមែល'), C.date('hired', 'Hired', 'ចូលធ្វើការ'), c('status', 'Status', 'ស្ថានភាព')], rows };
}

// ── banking ─────────────────────────────────────────────────────────────────

type Raw = Record<string, unknown>;
const s = (v: unknown) => (v == null ? '' : String(v));
const d = (v: unknown) => (v instanceof Date ? ymd(v) : s(v).slice(0, 10));

async function bankNames(companyId: string) {
  const rows = await prisma.$queryRawUnsafe<Raw[]>(`SELECT id::text AS id, name FROM bank_accounts WHERE company_id = $1::uuid`, companyId);
  return new Map(rows.map((r) => [s(r.id), s(r.name)]));
}
async function depositDetail(ctx: ReportCtx): Promise<ReportBody> {
  await ensureBankingSetup(ctx.companyId);
  const [names, deps] = await Promise.all([
    bankNames(ctx.companyId),
    prisma.$queryRawUnsafe<Raw[]>(
      `SELECT d.id::text AS id, d.deposit_number, d.bank_account_id::text AS bank, d.deposit_date, d.memo, d.gross_amount, d.provider_fee, d.net_amount, d.status, d.journal_entry_id::text AS je,
              l.received_from, l.payment_method, l.reference, l.amount AS line_amount
         FROM banking_deposits d LEFT JOIN banking_deposit_lines l ON l.deposit_id = d.id
        WHERE d.company_id = $1::uuid AND d.deposit_date >= $2 AND d.deposit_date <= $3
        ORDER BY d.deposit_date, d.deposit_number`,
      ctx.companyId,
      ctx.from ?? new Date(0),
      ctx.to,
    ),
  ]);
  const by = groupBy(deps, (r) => s(r.id));
  const rows: ReportRow[] = [];
  let t = 0;
  for (const list of by.values()) {
    const h = list[0];
    rows.push({ cells: { type: 'Deposit', date: d(h.deposit_date), num: s(h.deposit_number), name: names.get(s(h.bank)) ?? '', memo: s(h.memo), amount: n(h.net_amount) }, level: 0, kind: 'header', ...(h.je ? { link: { kind: 'entry' as const, id: s(h.je) } } : {}) });
    for (const l of list) if (l.received_from != null || l.line_amount != null) rows.push(data({ name: s(l.received_from), type: s(l.payment_method), num: s(l.reference), amount: n(l.line_amount) }, 1));
    if (n(h.provider_fee)) rows.push(data({ name: 'Provider fee', amount: -n(h.provider_fee) }, 1));
    t = r2(t + n(h.net_amount));
  }
  rows.push(total({ name: 'TOTAL', amount: t }));
  return { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.name('Account / Received from', 'គណនី / ទទួលពី'), C.memo(), C.amount()], rows };
}
async function checkDetail(ctx: ReportCtx): Promise<ReportBody> {
  await ensureBankingSetup(ctx.companyId);
  const [names, list] = await Promise.all([
    bankNames(ctx.companyId),
    prisma.$queryRawUnsafe<Raw[]>(
      `SELECT voucher_number, payment_kind, bank_account_id::text AS bank, payment_date, payee_name, debit_account_code, check_number, memo, amount, status, journal_entry_id::text AS je
         FROM banking_checks_payments WHERE company_id = $1::uuid AND payment_date >= $2 AND payment_date <= $3 ORDER BY payment_date, voucher_number`,
      ctx.companyId,
      ctx.from ?? new Date(0),
      ctx.to,
    ),
  ]);
  const rows: ReportRow[] = list.map((r) =>
    data({ type: s(r.payment_kind).replace(/_/g, ' ').toLowerCase(), date: d(r.payment_date), num: s(r.check_number) || s(r.voucher_number), name: s(r.payee_name), account: names.get(s(r.bank)) ?? '', split: s(r.debit_account_code), memo: s(r.memo), status: s(r.status), amount: n(r.amount) }, 0, r.je ? { kind: 'entry', id: s(r.je) } : undefined),
  );
  rows.push(total({ type: 'TOTAL', amount: r2(list.filter((r) => s(r.status) !== 'VOIDED').reduce((a, r) => a + n(r.amount), 0)) }));
  return { subtitle: rangeText(ctx), columns: [C.type(), C.date(), C.num(), C.name('Payee', 'អ្នកទទួល'), c('account', 'Paid from', 'បង់ពី'), c('split', 'Expense acct', 'គណនីចំណាយ'), C.memo(), c('status', 'Status', 'ស្ថានភាព'), C.amount()], rows };
}
async function missingChecks(ctx: ReportCtx): Promise<ReportBody> {
  await ensureBankingSetup(ctx.companyId);
  const [names, list] = await Promise.all([
    bankNames(ctx.companyId),
    prisma.$queryRawUnsafe<Raw[]>(
      `SELECT bank_account_id::text AS bank, check_number, payment_date, payee_name, amount, status FROM banking_checks_payments
        WHERE company_id = $1::uuid AND check_number ~ '^[0-9]+$' ORDER BY bank_account_id, check_number::bigint`,
      ctx.companyId,
    ),
  ]);
  const rows: ReportRow[] = [];
  for (const [bank, l] of groupBy(list, (r) => s(r.bank))) {
    rows.push(header(names.get(bank) ?? 'Bank account'));
    let prev: number | null = null;
    for (const r of l) {
      const num = Number(s(r.check_number));
      if (prev != null && num === prev) rows.push(data({ note: '*** Duplicate check number ***', num: s(r.check_number) }, 1));
      else if (prev != null && num > prev + 1) rows.push(data({ note: `*** Missing numbers ${prev + 1}${num - 1 > prev + 1 ? `–${num - 1}` : ''} ***`, num: '' }, 1));
      rows.push(data({ note: '', num: s(r.check_number), date: d(r.payment_date), name: s(r.payee_name), status: s(r.status), amount: n(r.amount) }, 1));
      prev = num;
    }
  }
  if (!rows.length) rows.push(data({ note: 'No numbered checks written yet.' }, 0));
  return { subtitle: 'All numbered checks', columns: [c('note', '', ''), C.num(), C.date(), C.name('Payee', 'អ្នកទទួល'), c('status', 'Status', 'ស្ថានភាព'), C.amount()], rows };
}
async function reconciliationReport(ctx: ReportCtx): Promise<ReportBody> {
  await ensureBankingSetup(ctx.companyId);
  const [names, list] = await Promise.all([
    bankNames(ctx.companyId),
    prisma.$queryRawUnsafe<Raw[]>(
      `SELECT bank_account_id::text AS bank, statement_date, beginning_balance, cleared_deposits, cleared_payments, service_charge, interest_earned, statement_ending_balance, difference, cleared_count, status, reconciled_by_name
         FROM banking_reconciliations WHERE company_id = $1::uuid AND statement_date >= $2 AND statement_date <= $3 ORDER BY statement_date DESC`,
      ctx.companyId,
      ctx.from ?? new Date(0),
      ctx.to,
    ),
  ]);
  const rows = list.map((r) =>
    data({ name: names.get(s(r.bank)) ?? '', date: d(r.statement_date), begin: n(r.beginning_balance), dep: n(r.cleared_deposits), pay: n(r.cleared_payments), fees: r2(n(r.interest_earned) - n(r.service_charge)), end: n(r.statement_ending_balance), diff: n(r.difference), count: n(r.cleared_count), status: s(r.status), by: s(r.reconciled_by_name) }, 0),
  );
  return {
    subtitle: rangeText(ctx),
    columns: [C.name('Account', 'គណនី'), C.date('date', 'Statement Date', 'ថ្ងៃរបាយការណ៍'), C.amount('begin', 'Beginning', 'ដើមគ្រា'), C.amount('dep', 'Cleared Deposits', 'ប្រាក់ចូល'), C.amount('pay', 'Cleared Payments', 'ប្រាក់ចេញ'), C.amount('fees', 'Interest − Charges', 'ការប្រាក់−សេវា'), C.amount('end', 'Ending', 'ចុងគ្រា'), C.amount('diff', 'Difference', 'ខុសគ្នា'), c('count', 'Items', 'ចំនួន', 'number'), c('status', 'Status', 'ស្ថានភាព'), c('by', 'By', 'ដោយ')],
    rows,
  };
}
async function bankRegister(ctx: ReportCtx): Promise<ReportBody> {
  const accounts = (await accountsOf(ctx.companyId)).filter((a) => ['CASH', 'BANK', 'UNDEPOSITED_FUNDS', 'CREDIT_CARD'].includes(a.subType) && (!ctx.params.accountId || a.id === ctx.params.accountId));
  const [opening, lines] = await Promise.all([
    ctx.from ? activity(ctx.companyId, undefined, new Date(ctx.from.getTime() - 1)) : Promise.resolve(new Map<string, { debit: number; credit: number }>()),
    prisma.journalEntryLine.findMany({
      where: { companyId: ctx.companyId, accountId: { in: accounts.map((a) => a.id) }, journalEntry: { status: { in: ['POSTED', 'REVERSED'] }, entryDate: inRange(ctx) } },
      orderBy: [{ journalEntry: { entryDate: 'asc' } }, { journalEntry: { entryNumber: 'asc' } }],
      take: 20000,
      select: { accountId: true, debit: true, credit: true, partnerName: true, description: true, journalEntry: { select: { id: true, entryNumber: true, entryDate: true, description: true, sourceType: true } } },
    }),
  ]);
  const by = groupBy(lines, (l) => l.accountId);
  const rows: ReportRow[] = [];
  for (const a of accounts) {
    const ls = by.get(a.id) ?? [];
    let bal = signed(a, opening.get(a.id));
    if (!ls.length && !bal) continue;
    rows.push({ ...header(`${a.code} · ${a.name}`), link: { kind: 'account', id: a.id } });
    rows.push(data({ name: 'Beginning balance', balance: bal }, 1));
    for (const l of ls) {
      const dr = n(l.debit);
      const cr = n(l.credit);
      bal = r2(bal + signed(a, { debit: dr, credit: cr }));
      rows.push(data({ date: ymd(l.journalEntry.entryDate), num: l.journalEntry.entryNumber, name: l.partnerName ?? '', memo: l.description ?? l.journalEntry.description, payment: a.normalBalance === 'DEBIT' ? cr || null : dr || null, deposit: a.normalBalance === 'DEBIT' ? dr || null : cr || null, balance: bal }, 1, { kind: 'entry', id: l.journalEntry.id }));
    }
    rows.push(subtotal({ name: `Ending balance ${a.name}`, balance: bal }));
  }
  return { subtitle: rangeText(ctx), columns: [C.date(), C.num(), C.name('Payee / Name', 'ឈ្មោះ'), C.memo(), C.amount('payment', 'Payment', 'ចេញ'), C.amount('deposit', 'Deposit', 'ចូល'), C.balance()], rows };
}
async function transfers(ctx: ReportCtx): Promise<ReportBody> {
  await ensureBankingSetup(ctx.companyId);
  const [names, list] = await Promise.all([
    bankNames(ctx.companyId),
    prisma.$queryRawUnsafe<Raw[]>(
      `SELECT transfer_number, from_account_id::text AS f, to_account_id::text AS t, transfer_date, amount, transfer_fee, memo, status, journal_entry_id::text AS je
         FROM banking_transfers WHERE company_id = $1::uuid AND transfer_date >= $2 AND transfer_date <= $3 ORDER BY transfer_date`,
      ctx.companyId,
      ctx.from ?? new Date(0),
      ctx.to,
    ),
  ]);
  const rows = list.map((r) => data({ date: d(r.transfer_date), num: s(r.transfer_number), from: names.get(s(r.f)) ?? '', to: names.get(s(r.t)) ?? '', memo: s(r.memo), status: s(r.status), fee: n(r.transfer_fee), amount: n(r.amount) }, 0, r.je ? { kind: 'entry', id: s(r.je) } : undefined));
  rows.push(total({ date: 'TOTAL', amount: r2(list.reduce((a, r) => a + n(r.amount), 0)), fee: r2(list.reduce((a, r) => a + n(r.transfer_fee), 0)) }));
  return { subtitle: rangeText(ctx), columns: [C.date(), C.num(), c('from', 'From', 'ពី'), c('to', 'To', 'ទៅ'), C.memo(), c('status', 'Status', 'ស្ថានភាព'), C.amount('fee', 'Fee', 'សេវា'), C.amount()], rows };
}

// ── lists ───────────────────────────────────────────────────────────────────

async function customerContacts(ctx: ReportCtx): Promise<ReportBody> {
  const list = await prisma.customer.findMany({ where: { companyId: ctx.companyId, status: { not: 'MERGED' } }, orderBy: { name: 'asc' }, take: 10000, select: { id: true, name: true, nameKm: true, phone: true, email: true, address: true, customerType: true, creditTermsDays: true, creditLimit: true, status: true } });
  const rows = list.map((x) => data({ name: x.name, nameKm: x.nameKm ?? '', phone: x.phone ?? '', email: x.email ?? '', address: x.address ?? '', type: x.customerType, terms: x.creditTermsDays != null ? `Net ${x.creditTermsDays}` : '', limit: x.creditLimit ?? null, status: x.status }, 0, { kind: 'customer', id: x.id }));
  return { subtitle: `${list.length} customers`, columns: [C.name('Customer', 'អតិថិជន'), c('nameKm', 'Khmer name', 'ឈ្មោះខ្មែរ'), c('phone', 'Phone', 'ទូរស័ព្ទ'), c('email', 'Email', 'អ៊ីមែល'), c('address', 'Bill to', 'អាសយដ្ឋាន'), C.type(), c('terms', 'Terms', 'លក្ខខណ្ឌ'), C.amount('limit', 'Credit Limit', 'កម្រិតឥណទាន'), c('status', 'Status', 'ស្ថានភាព')], rows };
}
async function vendorContacts(ctx: ReportCtx): Promise<ReportBody> {
  const list = await prisma.vendor.findMany({ where: { companyId: ctx.companyId }, orderBy: { companyName: 'asc' }, take: 10000, select: { id: true, vendorCode: true, companyName: true, contactPerson: true, phone: true, email: true, address: true, taxId: true, paymentTermsDays: true, status: true } });
  const rows = list.map((x) => data({ code: x.vendorCode, name: x.companyName, contact: x.contactPerson ?? '', phone: x.phone ?? '', email: x.email ?? '', address: x.address ?? '', tax: x.taxId ?? '', terms: `Net ${x.paymentTermsDays}`, status: x.status }, 0, { kind: 'vendor', id: x.id }));
  return { subtitle: `${list.length} vendors`, columns: [c('code', 'Code', 'កូដ'), C.name('Vendor', 'អ្នកផ្គត់ផ្គង់'), c('contact', 'Contact', 'អ្នកទំនាក់ទំនង'), c('phone', 'Phone', 'ទូរស័ព្ទ'), c('email', 'Email', 'អ៊ីមែល'), c('address', 'Address', 'អាសយដ្ឋាន'), c('tax', 'VAT TIN', 'លេខពន្ធ'), c('terms', 'Terms', 'លក្ខខណ្ឌ'), c('status', 'Status', 'ស្ថានភាព')], rows };
}
async function otherNames(ctx: ReportCtx): Promise<ReportBody> {
  await ensureBankingSetup(ctx.companyId);
  const list = await prisma.$queryRawUnsafe<Raw[]>(`SELECT name, category, phone, email, address, is_active FROM banking_other_names WHERE company_id = $1::uuid ORDER BY name`, ctx.companyId);
  const rows = list.map((r) => data({ name: s(r.name), type: s(r.category), phone: s(r.phone), email: s(r.email), address: s(r.address), status: r.is_active ? 'Active' : 'Inactive' }, 0));
  return { subtitle: `${list.length} names`, columns: [C.name(), C.type(), c('phone', 'Phone', 'ទូរស័ព្ទ'), c('email', 'Email', 'អ៊ីមែល'), c('address', 'Address', 'អាសយដ្ឋាន'), c('status', 'Status', 'ស្ថានភាព')], rows };
}
async function fixedAssetListing(ctx: ReportCtx): Promise<ReportBody> {
  const list = await prisma.fixedAsset.findMany({ where: { companyId: ctx.companyId }, orderBy: { assetNumber: 'asc' } });
  const rows = list.map((a) => data({ num: a.assetNumber, name: a.name, type: a.category, date: ymd(a.purchaseDate), cost: n(a.cost), accum: n(a.accumulatedDepreciation), book: r2(n(a.cost) - n(a.accumulatedDepreciation)), life: a.usefulLifeMonths, status: a.status }, 0));
  rows.push(total({ name: 'TOTAL', cost: r2(list.reduce((s2, a) => s2 + n(a.cost), 0)), accum: r2(list.reduce((s2, a) => s2 + n(a.accumulatedDepreciation), 0)), book: r2(list.reduce((s2, a) => s2 + n(a.cost) - n(a.accumulatedDepreciation), 0)) }));
  return { subtitle: `${list.length} assets`, columns: [C.num('num', 'Asset #', 'លេខ'), C.name('Asset', 'ទ្រព្យ'), C.type(), C.date('date', 'Purchased', 'ថ្ងៃទិញ'), C.amount('cost', 'Cost', 'ថ្លៃដើម'), C.amount('accum', 'Accum. Depreciation', 'រំលោះបង្គរ'), C.amount('book', 'Book Value', 'តម្លៃសល់'), c('life', 'Life (months)', 'អាយុ (ខែ)', 'number'), c('status', 'Status', 'ស្ថានភាព')], rows };
}

// ── budgets & forecasts ─────────────────────────────────────────────────────

/** Fiscal start month (0-11) from the company's "MM-DD" setting. */
export async function fiscalStartMonth(companyId: string) {
  const co = await prisma.company.findUnique({ where: { id: companyId }, select: { fiscalYearStart: true } });
  const m = Number((co?.fiscalYearStart ?? '01-01').slice(0, 2));
  return m >= 1 && m <= 12 ? m - 1 : 0;
}
/** Calendar month (YYYY-MM) of month index i (0-11) of fiscal year fy. */
export const fiscalMonthKey = (fy: number, start: number, i: number) => {
  const m = start + i;
  return `${fy + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`;
};

async function pickBudget(ctx: ReportCtx, kind: 'BUDGET' | 'FORECAST') {
  if (ctx.params.budgetId) {
    const b = await prisma.budget.findFirst({ where: { id: ctx.params.budgetId, companyId: ctx.companyId }, include: { lines: true } });
    if (b) return b;
  }
  const start = await fiscalStartMonth(ctx.companyId);
  const y = ctx.to.getUTCFullYear();
  const fy = ctx.to.getUTCMonth() >= start ? y : y - 1;
  return (
    (await prisma.budget.findFirst({ where: { companyId: ctx.companyId, kind, fiscalYear: fy }, orderBy: { updatedAt: 'desc' }, include: { lines: true } })) ??
    (await prisma.budget.findFirst({ where: { companyId: ctx.companyId, kind }, orderBy: [{ fiscalYear: 'desc' }, { updatedAt: 'desc' }], include: { lines: true } }))
  );
}
const NO_BUDGET = (kind: string): ReportBody => ({ columns: [C.name('', '')], rows: [data({ name: `No ${kind.toLowerCase()} yet. Open Reports → Budgets & Forecasts → Set up budgets to create one.` }, 0)] });

/** Budget amount per account per calendar month. */
async function budgetMap(b: NonNullable<Awaited<ReturnType<typeof pickBudget>>>, companyId: string) {
  const start = await fiscalStartMonth(companyId);
  const m = new Map<string, Map<string, number>>();
  for (const l of b.lines) {
    const arr = Array.isArray(l.amounts) ? (l.amounts as unknown[]) : [];
    const mm = new Map<string, number>();
    for (let i = 0; i < 12; i++) mm.set(fiscalMonthKey(b.fiscalYear, start, i), n(arr[i]));
    m.set(l.accountId, mm);
  }
  return { m, months: Array.from({ length: 12 }, (_, i) => fiscalMonthKey(b.fiscalYear, start, i)) };
}

async function overview(ctx: ReportCtx, kind: 'BUDGET' | 'FORECAST'): Promise<ReportBody> {
  const b = await pickBudget(ctx, kind);
  if (!b) return NO_BUDGET(kind);
  const [accounts, { m, months }] = await Promise.all([accountsOf(ctx.companyId), budgetMap(b, ctx.companyId)]);
  const cols = [...months, 'total'];
  const { rows } = pnlRows(accounts, cols, (a, k) => {
    const mm = m.get(a.id);
    if (!mm) return 0;
    return k === 'total' ? r2([...mm.values()].reduce((x, y) => x + y, 0)) : mm.get(k) ?? 0;
  });
  return { subtitle: `${b.name} · FY${b.fiscalYear}`, columns: [C.name('Account', 'គណនី'), ...months.map((k) => c(k, monthLabel(k), monthLabel(k), 'money')), c('total', 'TOTAL', 'សរុប', 'money')], rows };
}

async function budgetVsActual(ctx: ReportCtx): Promise<ReportBody> {
  const b = await pickBudget(ctx, 'BUDGET');
  if (!b) return NO_BUDGET('BUDGET');
  const { m, months } = await budgetMap(b, ctx.companyId);
  const from = ctx.from ?? new Date(`${months[0]}-01T00:00:00.000Z`);
  const inRangeMonths = new Set(monthsBetween(from, ctx.to, 36));
  const [accounts, act] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, from, ctx.to)]);
  const { rows } = pnlRows(
    accounts,
    ['actual', 'budget'],
    (a, k) => {
      if (k === 'actual') return signed(a, act.get(a.id));
      const mm = m.get(a.id);
      return mm ? r2([...mm.entries()].filter(([mk]) => inRangeMonths.has(mk)).reduce((x, [, v]) => x + v, 0)) : 0;
    },
    (v) => ({ over: r2(v.actual - v.budget), pct: pct(v.actual, v.budget) }),
  );
  return {
    subtitle: `${b.name} · ${ymd(from)} → ${ctx.toYmd}`,
    columns: [C.name('Account', 'គណនី'), C.amount('actual', 'Actual', 'ជាក់ស្តែង'), C.amount('budget', 'Budget', 'ថវិកា'), C.amount('over', '$ Over Budget', 'លើសថវិកា'), C.pct('pct', '% of Budget', '% នៃថវិកា')],
    rows,
  };
}

async function budgetPerformance(ctx: ReportCtx): Promise<ReportBody> {
  const b = await pickBudget(ctx, 'BUDGET');
  if (!b) return NO_BUDGET('BUDGET');
  const { m, months } = await budgetMap(b, ctx.companyId);
  const thisMonth = ctx.toYmd.slice(0, 7);
  const mStart = new Date(`${thisMonth}-01T00:00:00.000Z`);
  const yStart = new Date(`${months[0]}-01T00:00:00.000Z`);
  const ytdMonths = new Set(months.filter((k) => k <= thisMonth));
  const [accounts, mAct, yAct] = await Promise.all([accountsOf(ctx.companyId), activity(ctx.companyId, mStart, ctx.to), activity(ctx.companyId, yStart, ctx.to)]);
  const { rows } = pnlRows(accounts, ['mAct', 'mBud', 'yAct', 'yBud', 'annual'], (a, k) => {
    const mm = m.get(a.id);
    if (k === 'mAct') return signed(a, mAct.get(a.id));
    if (k === 'yAct') return signed(a, yAct.get(a.id));
    if (!mm) return 0;
    if (k === 'mBud') return mm.get(thisMonth) ?? 0;
    if (k === 'yBud') return r2([...mm.entries()].filter(([mk]) => ytdMonths.has(mk)).reduce((x, [, v]) => x + v, 0));
    return r2([...mm.values()].reduce((x, y) => x + y, 0));
  });
  return {
    subtitle: `${b.name} · ${monthLabel(thisMonth)}`,
    columns: [C.name('Account', 'គណនី'), C.amount('mAct', monthLabel(thisMonth), 'ខែនេះ'), C.amount('mBud', 'Budget', 'ថវិកា'), C.amount('yAct', 'Year to date', 'ពីដើមឆ្នាំ'), C.amount('yBud', 'YTD Budget', 'ថវិកាពីដើមឆ្នាំ'), C.amount('annual', 'Annual Budget', 'ថវិកាប្រចាំឆ្នាំ')],
    rows,
  };
}

/** 12 months of actual amounts per P&L account, to seed a budget from last year. */
export async function actualsForFiscalYear(companyId: string, fy: number) {
  const start = await fiscalStartMonth(companyId);
  const months = Array.from({ length: 12 }, (_, i) => fiscalMonthKey(fy, start, i));
  const from = new Date(`${months[0]}-01T00:00:00.000Z`);
  const last = months[11];
  const to = new Date(Date.UTC(Number(last.slice(0, 4)), Number(last.slice(5, 7)), 0, 23, 59, 59, 999));
  const [accounts, mon] = await Promise.all([accountsOf(companyId), monthlyActivity(companyId, from, to)]);
  const out: Record<string, number[]> = {};
  for (const a of accounts) {
    if (a.accountType !== 'REVENUE' && a.accountType !== 'EXPENSE') continue;
    const mm = mon.get(a.id);
    if (!mm) continue;
    out[a.id] = months.map((k) => signed(a, mm.get(k)));
  }
  return out;
}

export const OPS_REPORTS: ReportDef[] = [
  { key: 'inventory-valuation-summary', category: 'inventory', title: 'Inventory Valuation Summary', titleKm: 'តម្លៃស្តុក (សង្ខេប)', description: 'Quantity, cost and value of stock for each item.', descriptionKm: 'បរិមាណ ថ្លៃដើម និងតម្លៃស្តុក តាមទំនិញ', dateMode: 'none', filters: ['item'], run: valuationSummary },
  { key: 'inventory-valuation-detail', category: 'inventory', title: 'Inventory Valuation Detail', titleKm: 'តម្លៃស្តុក (លម្អិត)', description: 'Every stock movement and its value change.', descriptionKm: 'ចលនាស្តុកនីមួយៗ និងតម្លៃ', dateMode: 'range', filters: ['item'], run: valuationDetail },
  { key: 'stock-status-by-item', category: 'inventory', title: 'Inventory Stock Status by Item', titleKm: 'ស្ថានភាពស្តុកតាមទំនិញ', description: 'On hand, reserved, available, reorder point and on order.', descriptionKm: 'មាន កក់ អាចលក់ និងកំពុងបញ្ជាទិញ', dateMode: 'none', filters: ['item'], run: stockStatusByItem },
  { key: 'stock-status-by-site', category: 'inventory', title: 'Inventory Stock Status by Site', titleKm: 'ស្ថានភាពស្តុកតាមឃ្លាំង', description: 'Stock in each warehouse with min/max levels.', descriptionKm: 'ស្តុកក្នុងឃ្លាំងនីមួយៗ', dateMode: 'none', filters: ['warehouse', 'item'], run: stockStatusBySite },
  { key: 'physical-inventory-worksheet', category: 'inventory', title: 'Physical Inventory Worksheet', titleKm: 'សន្លឹករាប់ស្តុក', description: 'A count sheet to print and fill in.', descriptionKm: 'សន្លឹកសម្រាប់បោះពុម្ព និងរាប់ស្តុក', dateMode: 'none', run: physicalWorksheet },

  { key: 'payroll-summary', category: 'payroll', title: 'Payroll Summary', titleKm: 'សង្ខេបប្រាក់បៀវត្ស', description: 'Gross, tax, NSSF and net pay for each employee.', descriptionKm: 'ប្រាក់ដុល ពន្ធ ប.ស.ស និងប្រាក់សុទ្ធ', dateMode: 'range', defaultRange: 'thisYearToDate', filters: ['employee'], run: payrollSummary },
  { key: 'employee-earnings-summary', category: 'payroll', title: 'Employee Earnings Summary', titleKm: 'សង្ខេបប្រាក់ចំណូលបុគ្គលិក', description: 'Salary, allowances, overtime, bonus and commission.', descriptionKm: 'ប្រាក់ខែ ឧបត្ថម្ភ ថែមម៉ោង និងរង្វាន់', dateMode: 'range', defaultRange: 'thisYearToDate', filters: ['employee'], run: employeeEarnings },
  { key: 'payroll-liability-balances', category: 'payroll', title: 'Payroll Liability Balances', titleKm: 'បំណុលប្រាក់បៀវត្ស', description: 'Tax on salary, NSSF and wages still owed.', descriptionKm: 'ពន្ធលើប្រាក់បៀវត្ស ប.ស.ស និងប្រាក់ខែនៅជំពាក់', dateMode: 'asOf', run: payrollLiabilities },
  { key: 'payroll-transactions-by-payee', category: 'payroll', title: 'Payroll Transactions by Payee', titleKm: 'ប្រតិបត្តិការប្រាក់ខែ តាមបុគ្គលិក', description: 'Each pay run per employee with deductions and status.', descriptionKm: 'ការបើកប្រាក់ខែនីមួយៗ តាមបុគ្គលិក', dateMode: 'range', defaultRange: 'thisYearToDate', filters: ['employee'], run: payrollByPayee },
  { key: 'employee-contact-list', category: 'payroll', title: 'Employee Contact List', titleKm: 'បញ្ជីទំនាក់ទំនងបុគ្គលិក', description: 'Phone, email, position and status of every employee.', descriptionKm: 'ទូរស័ព្ទ អ៊ីមែល និងតួនាទីបុគ្គលិក', dateMode: 'none', run: employeeContactList },

  { key: 'deposit-detail', category: 'banking', title: 'Deposit Detail', titleKm: 'ការដាក់ប្រាក់ លម្អិត', description: 'Each bank deposit and the payments in it.', descriptionKm: 'ការដាក់ប្រាក់ និងការបង់ដែលរួមបញ្ចូល', dateMode: 'range', run: depositDetail },
  { key: 'check-detail', category: 'banking', title: 'Check Detail', titleKm: 'មូលប្បទានបត្រ និងការបង់ផ្ទាល់', description: 'Checks, card charges and direct payments written.', descriptionKm: 'មូលប្បទានបត្រ និងការបង់ផ្ទាល់', dateMode: 'range', run: checkDetail },
  { key: 'missing-checks', category: 'banking', title: 'Missing Checks', titleKm: 'មូលប្បទានបត្របាត់លេខ', description: 'Gaps and duplicates in check numbers.', descriptionKm: 'លេខមូលប្បទានបត្រដែលខ្វះ ឬស្ទួន', dateMode: 'none', run: missingChecks },
  { key: 'reconciliation-report', category: 'banking', title: 'Reconciliation Discrepancy / Summary', titleKm: 'របាយការណ៍ផ្ទៀងផ្ទាត់ធនាគារ', description: 'Each bank reconciliation with cleared totals and difference.', descriptionKm: 'ការផ្ទៀងផ្ទាត់ធនាគារនីមួយៗ', dateMode: 'range', defaultRange: 'thisYear', run: reconciliationReport },
  { key: 'bank-register', category: 'banking', title: 'Bank & Cash Register', titleKm: 'បញ្ជីធនាគារ និងសាច់ប្រាក់', description: 'Payments and deposits for each bank and cash account.', descriptionKm: 'ប្រាក់ចូល និងចេញ តាមគណនីធនាគារ', dateMode: 'range', filters: ['account'], run: bankRegister },
  { key: 'transfers', category: 'banking', title: 'Transfer Funds Detail', titleKm: 'ការផ្ទេរប្រាក់', description: 'Money moved between your accounts.', descriptionKm: 'ប្រាក់ផ្ទេររវាងគណនី', dateMode: 'range', run: transfers },

  { key: 'item-price-list', category: 'lists', title: 'Item Price List', titleKm: 'បញ្ជីតម្លៃទំនិញ', description: 'Every item with price, cost and margin.', descriptionKm: 'ទំនិញ តម្លៃ ថ្លៃដើម និងចំណេញ', dateMode: 'none', run: itemPriceList },
  { key: 'customer-contact-list', category: 'lists', title: 'Customer Contact List', titleKm: 'បញ្ជីទំនាក់ទំនងអតិថិជន', description: 'Phone, email, address and terms of every customer.', descriptionKm: 'ទូរស័ព្ទ អ៊ីមែល អាសយដ្ឋានអតិថិជន', dateMode: 'none', run: customerContacts },
  { key: 'vendor-contact-list', category: 'lists', title: 'Vendor Contact List', titleKm: 'បញ្ជីទំនាក់ទំនងអ្នកផ្គត់ផ្គង់', description: 'Contact, phone, tax ID and terms of every vendor.', descriptionKm: 'ទំនាក់ទំនង និងលេខពន្ធអ្នកផ្គត់ផ្គង់', dateMode: 'none', run: vendorContacts },
  { key: 'other-names-list', category: 'lists', title: 'Other Names Phone List', titleKm: 'បញ្ជីឈ្មោះផ្សេងៗ', description: 'Owners, partners and others you pay or receive from.', descriptionKm: 'ម្ចាស់ ដៃគូ និងអ្នកផ្សេងទៀត', dateMode: 'none', run: otherNames },
  { key: 'fixed-asset-listing', category: 'lists', title: 'Fixed Asset Listing', titleKm: 'បញ្ជីទ្រព្យសកម្មរយៈពេលវែង', description: 'Assets with cost, depreciation and book value.', descriptionKm: 'ទ្រព្យ ថ្លៃដើម រំលោះ និងតម្លៃសល់', dateMode: 'none', run: fixedAssetListing },

  { key: 'budget-overview', category: 'budgets', title: 'Budget Overview', titleKm: 'ទិដ្ឋភាពថវិកា', description: 'Your budget month by month for each account.', descriptionKm: 'ថវិកាប្រចាំខែ តាមគណនី', dateMode: 'asOf', filters: ['budget'], run: (ctx) => overview(ctx, 'BUDGET') },
  { key: 'budget-vs-actual', category: 'budgets', title: 'Budget vs. Actual', titleKm: 'ថវិកា ធៀបជាក់ស្តែង', description: 'Actual income and expenses against budget, with $ over and %.', descriptionKm: 'ចំណូល ចំណាយជាក់ស្តែង ធៀបនឹងថវិកា', dateMode: 'range', defaultRange: 'thisYearToDate', filters: ['budget'], run: budgetVsActual },
  { key: 'pnl-budget-performance', category: 'budgets', title: 'Profit & Loss Budget Performance', titleKm: 'លទ្ធផលធៀបថវិកា', description: 'This month and year to date against budget, plus the annual budget.', descriptionKm: 'ខែនេះ និងពីដើមឆ្នាំ ធៀបនឹងថវិកា', dateMode: 'asOf', filters: ['budget'], run: budgetPerformance },
  { key: 'forecast-overview', category: 'budgets', title: 'Forecast Overview', titleKm: 'ទិដ្ឋភាពការព្យាករ', description: 'Your forecast month by month for each account.', descriptionKm: 'ការព្យាករប្រចាំខែ តាមគណនី', dateMode: 'asOf', filters: ['budget'], run: (ctx) => overview(ctx, 'FORECAST') },
];
