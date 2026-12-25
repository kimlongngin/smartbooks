/**
 * Shared shapes and helpers for the Reports menu (QuickBooks-style report center).
 * Every report returns one ReportResult so a single viewer, exporter, mailer and memorizer handle all of them.
 */

export type ColType = 'text' | 'money' | 'number' | 'date' | 'percent';
export type RowKind = 'header' | 'data' | 'subtotal' | 'total';
export type LinkKind = 'account' | 'customer' | 'vendor' | 'item' | 'employee' | 'entry' | 'order' | 'bill' | 'po';

export interface ReportColumn {
  key: string;
  label: string;
  labelKm?: string;
  type: ColType;
}

export interface ReportLink {
  kind: LinkKind;
  id: string;
}

export type Cell = string | number | null;

export interface ReportRow {
  cells: Record<string, Cell>;
  level?: number;
  kind?: RowKind;
  link?: ReportLink;
}

export interface ReportBody {
  columns: ReportColumn[];
  rows: ReportRow[];
  subtitle?: string;
  notes?: string[];
}

export interface ReportResult extends ReportBody {
  key: string;
  title: string;
  titleKm: string;
  subtitle: string;
  companyName: string;
  generatedAt: string;
  basis: string;
  params: ReportParams;
}

export type DateRangeKey =
  | 'all'
  | 'today'
  | 'yesterday'
  | 'thisWeek'
  | 'lastWeek'
  | 'thisMonth'
  | 'thisMonthToDate'
  | 'lastMonth'
  | 'thisQuarter'
  | 'lastQuarter'
  | 'thisYear'
  | 'thisYearToDate'
  | 'lastYear'
  | 'last30'
  | 'last90'
  | 'custom';

export interface ReportParams {
  range?: DateRangeKey;
  from?: string;
  to?: string;
  customerId?: string;
  vendorId?: string;
  productId?: string;
  accountId?: string;
  employeeId?: string;
  warehouseId?: string;
  budgetId?: string;
  /** Custom builder options and other report-specific switches. */
  options?: Record<string, unknown>;
}

export interface ReportCtx {
  companyId: string;
  params: ReportParams;
  /** Start of the range (undefined = from the beginning). */
  from?: Date;
  /** End of the range, also the "as of" date for balance reports. Always set. */
  to: Date;
  fromYmd: string | null;
  toYmd: string;
}

export type FilterKind = 'customer' | 'vendor' | 'item' | 'account' | 'employee' | 'warehouse' | 'budget';

export interface ReportDef {
  key: string;
  category: string;
  title: string;
  titleKm: string;
  description: string;
  descriptionKm: string;
  /** range = from/to, asOf = a single date (balance reports), none = no date. */
  dateMode: 'range' | 'asOf' | 'none';
  defaultRange?: DateRangeKey;
  filters?: FilterKind[];
  run: (ctx: ReportCtx) => Promise<ReportBody>;
}

// ── numbers & dates ─────────────────────────────────────────────────────────

export const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;
/** Number from Prisma Decimal / string / null. */
export const n = (v: unknown): number => {
  if (v == null) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const x = Number(typeof v === 'object' ? String(v) : v);
  return Number.isFinite(x) ? x : 0;
};
export const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '');
export const pct = (part: number, whole: number) => (whole ? r2((part / whole) * 100) : 0);
export const sum = <T>(list: T[], f: (x: T) => number) => r2(list.reduce((s, x) => s + f(x), 0));

/** Cambodia (UTC+7) calendar date of "now". */
export function todayKh(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}
const startOf = (s: string) => new Date(`${s}T00:00:00.000Z`);
const endOf = (s: string) => new Date(`${s}T23:59:59.999Z`);
const addDays = (s: string, days: number) => ymd(new Date(startOf(s).getTime() + days * 86400_000));
const ymdOf = (y: number, m: number, d: number) => ymd(new Date(Date.UTC(y, m, d)));

/** Resolves a relative range ("thisMonth") into dates now, so memorized and scheduled reports stay relative. */
export function resolveRange(range: DateRangeKey | undefined, from?: string, to?: string): { from: string | null; to: string } {
  const t = todayKh();
  const [y, m, d] = t.split('-').map(Number);
  const mi = m - 1;
  const q = Math.floor(mi / 3);
  const dow = new Date(Date.UTC(y, mi, d)).getUTCDay();
  const valid = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined);
  switch (range) {
    case 'all':
      return { from: null, to: valid(to) ?? t };
    case 'today':
      return { from: t, to: t };
    case 'yesterday': {
      const yd = addDays(t, -1);
      return { from: yd, to: yd };
    }
    case 'thisWeek':
      return { from: addDays(t, -dow), to: addDays(t, 6 - dow) };
    case 'lastWeek':
      return { from: addDays(t, -dow - 7), to: addDays(t, -dow - 1) };
    case 'thisMonth':
      return { from: ymdOf(y, mi, 1), to: ymdOf(y, mi + 1, 0) };
    case 'lastMonth':
      return { from: ymdOf(y, mi - 1, 1), to: ymdOf(y, mi, 0) };
    case 'thisQuarter':
      return { from: ymdOf(y, q * 3, 1), to: ymdOf(y, q * 3 + 3, 0) };
    case 'lastQuarter':
      return { from: ymdOf(y, q * 3 - 3, 1), to: ymdOf(y, q * 3, 0) };
    case 'thisYear':
      return { from: ymdOf(y, 0, 1), to: ymdOf(y, 11, 31) };
    case 'thisYearToDate':
      return { from: ymdOf(y, 0, 1), to: t };
    case 'lastYear':
      return { from: ymdOf(y - 1, 0, 1), to: ymdOf(y - 1, 11, 31) };
    case 'last30':
      return { from: addDays(t, -29), to: t };
    case 'last90':
      return { from: addDays(t, -89), to: t };
    case 'custom':
      return { from: valid(from) ?? null, to: valid(to) ?? t };
    case 'thisMonthToDate':
    default:
      if (!range && (valid(from) || valid(to))) return { from: valid(from) ?? null, to: valid(to) ?? t };
      return { from: ymdOf(y, mi, 1), to: t };
  }
}

export function buildCtx(companyId: string, def: Pick<ReportDef, 'dateMode' | 'defaultRange'>, params: ReportParams): ReportCtx {
  const range = params.range ?? (params.from || params.to ? 'custom' : def.defaultRange ?? (def.dateMode === 'asOf' ? 'today' : 'thisMonthToDate'));
  const rr = resolveRange(range, params.from, params.to);
  if (def.dateMode === 'asOf') {
    return { companyId, params, from: undefined, to: endOf(rr.to), fromYmd: null, toYmd: rr.to };
  }
  return { companyId, params, from: rr.from ? startOf(rr.from) : undefined, to: endOf(rr.to), fromYmd: rr.from, toYmd: rr.to };
}

/** Prisma date filter for the context range. */
export const inRange = (ctx: ReportCtx) => ({ ...(ctx.from ? { gte: ctx.from } : {}), lte: ctx.to });
export const shiftYear = (d: Date, years: number) => {
  const x = new Date(d);
  x.setUTCFullYear(x.getUTCFullYear() + years);
  return x;
};
export const monthKey = (d: Date) => d.toISOString().slice(0, 7);
export function monthsBetween(from: Date, to: Date, max = 24): string[] {
  const out: string[] = [];
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth();
  while (out.length < max) {
    const k = `${y}-${String(m + 1).padStart(2, '0')}`;
    out.push(k);
    if (y > to.getUTCFullYear() || (y === to.getUTCFullYear() && m >= to.getUTCMonth())) break;
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
  }
  return out;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_KM = ['មករា', 'កុម្ភៈ', 'មីនា', 'មេសា', 'ឧសភា', 'មិថុនា', 'កក្កដា', 'សីហា', 'កញ្ញា', 'តុលា', 'វិច្ឆិកា', 'ធ្នូ'];
export const monthLabel = (k: string) => `${MONTHS[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`;
export const monthLabelKm = (k: string) => `${MONTHS_KM[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`;

// ── column & row builders ───────────────────────────────────────────────────

export const c = (key: string, label: string, labelKm: string, type: ColType = 'text'): ReportColumn => ({ key, label, labelKm, type });

export const C = {
  name: (label = 'Name', km = 'ឈ្មោះ') => c('name', label, km),
  date: (key = 'date', label = 'Date', km = 'កាលបរិច្ឆេទ') => c(key, label, km, 'date'),
  num: (key = 'num', label = 'Num', km = 'លេខ') => c(key, label, km),
  memo: () => c('memo', 'Memo', 'កំណត់សម្គាល់'),
  amount: (key = 'amount', label = 'Amount', km = 'ចំនួនទឹកប្រាក់') => c(key, label, km, 'money'),
  qty: (key = 'qty', label = 'Qty', km = 'បរិមាណ') => c(key, label, km, 'number'),
  pct: (key = 'pct', label = '%', km = '%') => c(key, label, km, 'percent'),
  type: () => c('type', 'Type', 'ប្រភេទ'),
  balance: () => c('balance', 'Balance', 'សមតុល្យ', 'money'),
};

export const header = (name: string, level = 0, key = 'name'): ReportRow => ({ cells: { [key]: name }, level, kind: 'header' });
export const subtotal = (cells: Record<string, Cell>, level = 0): ReportRow => ({ cells, level, kind: 'subtotal' });
export const total = (cells: Record<string, Cell>): ReportRow => ({ cells, level: 0, kind: 'total' });
export const data = (cells: Record<string, Cell>, level = 1, link?: ReportLink): ReportRow => ({ cells, level, kind: 'data', ...(link ? { link } : {}) });

export const rangeText = (ctx: ReportCtx) => (ctx.fromYmd ? `${ctx.fromYmd} → ${ctx.toYmd}` : `All dates to ${ctx.toYmd}`);
export const asOfText = (ctx: ReportCtx) => `As of ${ctx.toYmd}`;

/** Aging bucket of an open item on the report date. */
export const AGING = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90'] as const;
export type AgingKey = (typeof AGING)[number];
export const AGING_COLS: ReportColumn[] = [
  c('current', 'Current', 'មិនទាន់ដល់កំណត់', 'money'),
  c('d1_30', '1 - 30', '១-៣០ ថ្ងៃ', 'money'),
  c('d31_60', '31 - 60', '៣១-៦០ ថ្ងៃ', 'money'),
  c('d61_90', '61 - 90', '៦១-៩០ ថ្ងៃ', 'money'),
  c('d90', '> 90', '> ៩០ ថ្ងៃ', 'money'),
];
export function agingOf(due: Date, asOf: Date): { key: AgingKey; days: number } {
  const days = Math.floor((asOf.getTime() - due.getTime()) / 86400_000);
  if (days <= 0) return { key: 'current', days: Math.max(days, 0) };
  if (days <= 30) return { key: 'd1_30', days };
  if (days <= 60) return { key: 'd31_60', days };
  if (days <= 90) return { key: 'd61_90', days };
  return { key: 'd90', days };
}

/** Groups a list by key keeping first-seen order. */
export function groupBy<T>(list: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) {
    const k = key(x);
    const cur = m.get(k);
    if (cur) cur.push(x);
    else m.set(k, [x]);
  }
  return m;
}

export const SOURCE_LABEL: Record<string, string> = {
  SALES_ORDER: 'Invoice',
  COMMERCE_PAYMENT: 'Payment',
  CUSTOMER_REFUND: 'Refund',
  CREDIT_NOTE: 'Credit Memo',
  SALES_DISCOUNT: 'Discount',
  COGS_ISSUE: 'Cost of sale',
  SUPPLIER_BILL: 'Bill',
  SUPPLIER_PAYMENT: 'Bill Pmt',
  VENDOR_PAYMENT: 'Bill Pmt',
  GOODS_RECEIPT: 'Item Receipt',
  PURCHASE_RETURN: 'Vendor Return',
  PAYROLL_ACCRUAL: 'Payroll',
  PAYROLL_PAYMENT: 'Paycheck',
  TAX_PAYMENT: 'Tax Payment',
  MANUAL: 'General Journal',
  REVERSAL: 'Reversal',
  INV_OPENING: 'Inventory Opening',
  INV_RECEIPT: 'Inventory Receipt',
  INV_RETURN: 'Inventory Return',
  INV_DAMAGED: 'Inventory Damaged',
  INV_ADJUSTMENT: 'Inventory Adjust',
  INVENTORY_ADJUSTMENT: 'Inventory Adjust',
  TUITION_DOC: 'Tuition Invoice',
  TUITION_PAYMENT: 'Tuition Payment',
  BANK_DEPOSIT: 'Deposit',
  BANK_TRANSFER: 'Transfer',
  UNDEPOSITED_RECEIPT: 'Receipt',
  MEMORIZED_TRANSACTION: 'Memorized',
  CRM_QUOTATION: 'Estimate',
};
export const sourceLabel = (s: string | null | undefined) => (s ? SOURCE_LABEL[s] ?? (s.startsWith('FIXED_ASSET') ? 'Fixed Asset' : s.startsWith('LOAN') ? 'Loan' : s.startsWith('BANK_') ? 'Banking' : s.replace(/_/g, ' ').toLowerCase()) : '');

/** Sales statuses that are not (yet) sales. */
export const NOT_SALE_STATUSES = ['PENDING', 'CANCELLED', 'REFUNDED'];

/**
 * Group headings and totals carry their label in `name`; when the first column is something else
 * (Type, Date…), move the label there so every viewer and file shows it at the left edge.
 */
export function normalizeBody<T extends ReportBody>(body: T): T {
  const first = body.columns[0]?.key;
  if (!first || first === 'name') return body;
  const hasNameCol = body.columns.some((col) => col.key === 'name');
  for (const r of body.rows) {
    if (r.kind === 'data' || r.kind === undefined) continue;
    const label = r.cells.name;
    if ((r.cells[first] == null || r.cells[first] === '') && typeof label === 'string' && label) {
      r.cells[first] = label;
      if (hasNameCol) delete r.cells.name;
    }
  }
  return body;
}
