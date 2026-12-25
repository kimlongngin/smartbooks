import type pg from 'pg';
import type { DashboardFilters } from '@dataflow/shared';

// ───────────────────────── Field catalogs (identifier whitelists) ─────────────────────────

/** Sales metrics: fixed SQL fragments over sales.v_sale_detail. Never built from user input. */
export const SALES_METRICS: Record<string, { sql: string; label: string; format: 'currency' | 'number' | 'percent' | 'integer' }> = {
  total_sales: { sql: 'SUM(total_sales)', label: 'Total Sales', format: 'currency' },
  operating_profit: { sql: 'SUM(operating_profit)', label: 'Operating Profit', format: 'currency' },
  operating_margin: { sql: 'SUM(operating_profit) / NULLIF(SUM(total_sales), 0)', label: 'Operating Margin', format: 'percent' },
  units_sold: { sql: 'SUM(units_sold)', label: 'Units Sold', format: 'integer' },
  record_count: { sql: 'COUNT(*)', label: 'Records', format: 'integer' },
  avg_price_per_unit: { sql: 'SUM(total_sales) / NULLIF(SUM(units_sold), 0)', label: 'Avg Price / Unit', format: 'currency' },
};
export const SALES_DIMENSIONS: Record<string, { sql: string; label: string; mv?: string }> = {
  month: { sql: `to_char(date_trunc('month', invoice_date), 'YYYY-MM')`, label: 'Month', mv: `to_char(sales_month, 'YYYY-MM')` },
  year: { sql: `to_char(invoice_date, 'YYYY')`, label: 'Year', mv: `to_char(sales_month, 'YYYY')` },
  region: { sql: 'region', label: 'Region', mv: 'region' },
  state: { sql: 'state', label: 'State', mv: 'state' },
  city: { sql: 'city', label: 'City' },
  retailer: { sql: 'retailer', label: 'Retailer', mv: 'retailer' },
  beverage_brand: { sql: 'beverage_brand', label: 'Beverage Brand', mv: 'beverage_brand' },
};
export const SALES_FILTER_FIELDS = ['region', 'state', 'city', 'retailer', 'beverage_brand'] as const;
export const SALES_RECORD_COLUMNS: Record<string, string> = {
  invoice_date: 'invoice_date',
  retailer: 'retailer',
  source_retailer_id: 'source_retailer_id',
  region: 'region',
  state: 'state',
  city: 'city',
  beverage_brand: 'beverage_brand',
  price_per_unit: 'price_per_unit',
  units_sold: 'units_sold',
  total_sales: 'total_sales',
  operating_profit: 'operating_profit',
  operating_margin: 'operating_margin',
};

export interface GenericColumn {
  name: string; // output key in ds.dataset_rows.data
  label: string;
  type: string; // integer|decimal|date|string|boolean|empty
  semanticRole: string;
}

export interface WidgetQuerySpec {
  kind: 'kpi' | 'series' | 'quality' | 'records';
  metrics: string[]; // sales: metric keys ; generic: "count" | "sum:<col>" | "avg:<col>"
  dimension?: string; // sales: dimension key ; generic: "<col>" | "month:<col>"
  limit?: number;
  sort?: 'metric_desc' | 'dimension_asc';
}

export interface BindingInput {
  sourceKind: 'sales_3nf' | 'generic';
  query: WidgetQuerySpec;
}

export interface QueryContext {
  datasetId: string;
  companyId?: string | null;
  filters: DashboardFilters;
  /** generic datasets: available columns and primary date column */
  columns?: GenericColumn[];
  dateColumn?: string | null;
}

export class BindingError extends Error {
  constructor(public refs: string[], message: string) {
    super(message);
  }
}

// ───────────────────────── Validation ─────────────────────────

/** Returns a list of broken field references for a binding (used by the Widget Patch Inspector). */
export function findBrokenReferences(binding: BindingInput, columns?: GenericColumn[]): string[] {
  const broken: string[] = [];
  const q = binding.query;
  if (binding.sourceKind === 'sales_3nf') {
    for (const m of q.metrics) if (!SALES_METRICS[m]) broken.push(`metric:${m}`);
    if (q.dimension && !SALES_DIMENSIONS[q.dimension]) broken.push(`dimension:${q.dimension}`);
  } else {
    const names = new Set((columns ?? []).map((c) => c.name));
    for (const m of q.metrics) {
      if (m === 'count') continue;
      const [agg, col] = m.split(':');
      if (!['sum', 'avg', 'min', 'max'].includes(agg) || !col || !names.has(col)) broken.push(`metric:${m}`);
    }
    if (q.dimension) {
      const col = q.dimension.startsWith('month:') ? q.dimension.slice(6) : q.dimension;
      if (!names.has(col)) broken.push(`dimension:${q.dimension}`);
    }
  }
  return broken;
}

// ───────────────────────── SQL builders ─────────────────────────

class Params {
  values: unknown[] = [];
  add(v: unknown) {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

function salesWhere(ctx: QueryContext, p: Params, opts: { useMv?: boolean; dateFrom?: string; dateTo?: string } = {}) {
  const dateCol = opts.useMv ? 'sales_month' : 'invoice_date';
  const parts = [`dataset_id = ${p.add(ctx.datasetId)}::uuid`];
  if (ctx.companyId) parts.push(`company_id = ${p.add(ctx.companyId)}::uuid`);
  const from = opts.dateFrom ?? ctx.filters.dateFrom;
  const to = opts.dateTo ?? ctx.filters.dateTo;
  if (from) parts.push(`${dateCol} >= ${p.add(from)}::date`);
  if (to) parts.push(`${dateCol} <= ${p.add(to)}::date`);
  for (const [field, values] of Object.entries(ctx.filters.categories ?? {})) {
    if (!values?.length) continue;
    if (!(SALES_FILTER_FIELDS as readonly string[]).includes(field)) throw new BindingError([`filter:${field}`], `Unknown filter field ${field}`);
    parts.push(`${field} = ANY(${p.add(values)}::text[])`);
  }
  return parts.join(' AND ');
}

function isMonthStart(d?: string) {
  return !d || d.endsWith('-01');
}
function isMonthEnd(d?: string) {
  if (!d) return true;
  const dt = new Date(`${d}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.getUTCDate() === 1;
}

/**
 * The monthly materialized view can answer a query exactly when no city filter is used and the
 * date range is aligned to whole months (it is aggregated by month/retailer/brand/state).
 */
export function canUseMonthlyMv(ctx: QueryContext, metrics: string[], dimension?: string) {
  if (ctx.filters.categories?.city?.length) return false;
  if (!isMonthStart(ctx.filters.dateFrom) || !isMonthEnd(ctx.filters.dateTo)) return false;
  if (dimension && !SALES_DIMENSIONS[dimension]?.mv) return false;
  return metrics.every((m) => ['total_sales', 'operating_profit', 'operating_margin', 'units_sold', 'record_count', 'avg_price_per_unit'].includes(m));
}

function mvMetricSql(m: string) {
  switch (m) {
    case 'record_count':
      return 'SUM(record_count)';
    default:
      return SALES_METRICS[m].sql; // SUM(total_sales) etc. — same column names in v_monthly_sales
  }
}

function genericColumn(ctx: QueryContext, name: string): GenericColumn {
  const c = ctx.columns?.find((x) => x.name === name);
  if (!c) throw new BindingError([name], `Unknown column ${name}`);
  return c;
}

function genericWhere(ctx: QueryContext, p: Params, opts: { dateFrom?: string; dateTo?: string } = {}) {
  const parts = [`dataset_id = ${p.add(ctx.datasetId)}::uuid`];
  if (ctx.companyId) parts.push(`company_id = ${p.add(ctx.companyId)}::uuid`);
  const from = opts.dateFrom ?? ctx.filters.dateFrom;
  const to = opts.dateTo ?? ctx.filters.dateTo;
  if (ctx.dateColumn && (from || to)) {
    const k = p.add(genericColumn(ctx, ctx.dateColumn).name);
    if (from) parts.push(`ds.try_date(data->>${k}) >= ${p.add(from)}::date`);
    if (to) parts.push(`ds.try_date(data->>${k}) <= ${p.add(to)}::date`);
  }
  for (const [field, values] of Object.entries(ctx.filters.categories ?? {})) {
    if (!values?.length) continue;
    const k = p.add(genericColumn(ctx, field).name);
    parts.push(`(data->>${k}) = ANY(${p.add(values)}::text[])`);
  }
  return parts.join(' AND ');
}

function genericMetricSql(ctx: QueryContext, p: Params, metric: string) {
  if (metric === 'count') return 'COUNT(*)';
  const [agg, col] = metric.split(':');
  if (!['sum', 'avg', 'min', 'max'].includes(agg)) throw new BindingError([metric], `Unsupported aggregation ${agg}`);
  const k = p.add(genericColumn(ctx, col).name);
  return `${agg.toUpperCase()}(ds.try_numeric(data->>${k}))`;
}

function genericDimensionSql(ctx: QueryContext, p: Params, dim: string) {
  if (dim.startsWith('month:')) {
    const k = p.add(genericColumn(ctx, dim.slice(6)).name);
    return `to_char(date_trunc('month', ds.try_date(data->>${k})), 'YYYY-MM')`;
  }
  const k = p.add(genericColumn(ctx, dim).name);
  return `COALESCE(data->>${k}, '(blank)')`;
}

// ───────────────────────── Executors ─────────────────────────

export interface KpiResult {
  kind: 'kpi';
  values: Record<string, number | null>;
  previous: Record<string, number | null> | null;
  deltaPct: Record<string, number | null> | null;
  period: { from: string | null; to: string | null };
  previousPeriod: { from: string; to: string } | null;
  source: string;
}
export interface SeriesResult {
  kind: 'series';
  dimension: string;
  metrics: string[];
  rows: Record<string, string | number | null>[];
  source: string;
}

function shiftPeriod(from: string, to: string) {
  const f = new Date(`${from}T00:00:00Z`);
  const t = new Date(`${to}T00:00:00Z`);
  const days = Math.round((t.getTime() - f.getTime()) / 86400000) + 1;
  const pt = new Date(f.getTime() - 86400000);
  const pf = new Date(pt.getTime() - (days - 1) * 86400000);
  return { from: pf.toISOString().slice(0, 10), to: pt.toISOString().slice(0, 10) };
}

async function dateBounds(pool: pg.Pool, binding: BindingInput, ctx: QueryContext): Promise<{ min: string | null; max: string | null }> {
  const p = new Params();
  if (binding.sourceKind === 'sales_3nf') {
    const where = salesWhere({ ...ctx, filters: { categories: ctx.filters.categories } }, p);
    const r = await pool.query(`SELECT min(invoice_date) AS min, max(invoice_date) AS max FROM sales.v_sale_detail WHERE ${where}`, p.values);
    return r.rows[0];
  }
  if (!ctx.dateColumn) return { min: null, max: null };
  const where = genericWhere({ ...ctx, filters: { categories: ctx.filters.categories } }, p);
  const k = p.add(ctx.dateColumn);
  const r = await pool.query(
    `SELECT to_char(min(ds.try_date(data->>${k})),'YYYY-MM-DD') AS min, to_char(max(ds.try_date(data->>${k})),'YYYY-MM-DD') AS max FROM ds.dataset_rows WHERE ${where}`,
    p.values,
  );
  return r.rows[0];
}

async function kpiValues(pool: pg.Pool, binding: BindingInput, ctx: QueryContext, range?: { from: string; to: string }) {
  const p = new Params();
  const metrics = binding.query.metrics;
  let sql: string;
  let source: string;
  if (binding.sourceKind === 'sales_3nf') {
    for (const m of metrics) if (!SALES_METRICS[m]) throw new BindingError([`metric:${m}`], `Unknown metric ${m}`);
    const rctx = range ? { ...ctx, filters: { ...ctx.filters, dateFrom: range.from, dateTo: range.to } } : ctx;
    const useMv = canUseMonthlyMv(rctx, metrics);
    const where = salesWhere(rctx, p, { useMv });
    source = useMv ? 'sales.v_monthly_sales (materialized)' : 'sales.v_sale_detail';
    sql = `SELECT ${metrics.map((m, i) => `${useMv ? mvMetricSql(m) : SALES_METRICS[m].sql} AS m${i}`).join(', ')} FROM ${useMv ? 'sales.v_monthly_sales' : 'sales.v_sale_detail'} WHERE ${where}`;
  } else {
    const where = genericWhere(ctx, p, range ? { dateFrom: range.from, dateTo: range.to } : {});
    source = 'ds.dataset_rows';
    sql = `SELECT ${metrics.map((m, i) => `${genericMetricSql(ctx, p, m)} AS m${i}`).join(', ')} FROM ds.dataset_rows WHERE ${where}`;
  }
  const r = await pool.query(sql, p.values);
  const values: Record<string, number | null> = {};
  metrics.forEach((m, i) => (values[m] = r.rows[0]?.[`m${i}`] === null || r.rows[0]?.[`m${i}`] === undefined ? null : Number(r.rows[0][`m${i}`])));
  return { values, source };
}

export async function executeKpi(pool: pg.Pool, binding: BindingInput, ctx: QueryContext): Promise<KpiResult> {
  const { values, source } = await kpiValues(pool, binding, ctx);
  // Comparison with the immediately preceding period of equal length (only when computable)
  const bounds = await dateBounds(pool, binding, ctx);
  const from = ctx.filters.dateFrom ?? bounds.min;
  const to = ctx.filters.dateTo ?? bounds.max;
  let previous: Record<string, number | null> | null = null;
  let deltaPct: Record<string, number | null> | null = null;
  let previousPeriod: { from: string; to: string } | null = null;
  if (from && to && bounds.min && from > bounds.min) {
    previousPeriod = shiftPeriod(from, to);
    const prev = await kpiValues(pool, binding, ctx, previousPeriod);
    previous = prev.values;
    deltaPct = {};
    for (const m of binding.query.metrics) {
      const a = values[m];
      const b = previous[m];
      deltaPct[m] = a === null || b === null || b === 0 ? null : (a - b) / Math.abs(b);
    }
  }
  return { kind: 'kpi', values, previous, deltaPct, period: { from: from ?? null, to: to ?? null }, previousPeriod, source };
}

export async function executeSeries(pool: pg.Pool, binding: BindingInput, ctx: QueryContext): Promise<SeriesResult> {
  const q = binding.query;
  if (!q.dimension) throw new BindingError(['dimension'], 'Series widget requires a dimension');
  const p = new Params();
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 500);
  let sql: string;
  let source: string;
  if (binding.sourceKind === 'sales_3nf') {
    const dim = SALES_DIMENSIONS[q.dimension];
    if (!dim) throw new BindingError([`dimension:${q.dimension}`], `Unknown dimension ${q.dimension}`);
    for (const m of q.metrics) if (!SALES_METRICS[m]) throw new BindingError([`metric:${m}`], `Unknown metric ${m}`);
    const useMv = canUseMonthlyMv(ctx, q.metrics, q.dimension);
    const where = salesWhere(ctx, p, { useMv });
    const dimSql = useMv ? dim.mv! : dim.sql;
    const order = q.sort === 'metric_desc' ? 'm0 DESC NULLS LAST' : 'd ASC';
    source = useMv ? 'sales.v_monthly_sales (materialized)' : 'sales.v_sale_detail';
    sql = `SELECT ${dimSql} AS d, ${q.metrics.map((m, i) => `${useMv ? mvMetricSql(m) : SALES_METRICS[m].sql} AS m${i}`).join(', ')}
           FROM ${useMv ? 'sales.v_monthly_sales' : 'sales.v_sale_detail'} WHERE ${where} GROUP BY 1 ORDER BY ${order} LIMIT ${limit}`;
  } else {
    const where = genericWhere(ctx, p);
    const dimSql = genericDimensionSql(ctx, p, q.dimension);
    const metricSql = q.metrics.map((m, i) => `${genericMetricSql(ctx, p, m)} AS m${i}`).join(', ');
    const order = q.sort === 'metric_desc' ? 'm0 DESC NULLS LAST' : 'd ASC NULLS LAST';
    source = 'ds.dataset_rows';
    sql = `SELECT ${dimSql} AS d, ${metricSql} FROM ds.dataset_rows WHERE ${where} GROUP BY 1 ORDER BY ${order} LIMIT ${limit}`;
  }
  const r = await pool.query(sql, p.values);
  const rows = r.rows
    .filter((row) => row.d !== null)
    .map((row) => {
      const o: Record<string, string | number | null> = { [q.dimension!]: row.d };
      q.metrics.forEach((m, i) => (o[m] = row[`m${i}`] === null ? null : Number(row[`m${i}`])));
      return o;
    });
  return { kind: 'series', dimension: q.dimension, metrics: q.metrics, rows, source };
}

export interface RecordsPage {
  columns: string[];
  rows: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
}

export async function executeRecords(
  pool: pg.Pool,
  sourceKind: 'sales_3nf' | 'generic',
  ctx: QueryContext,
  /** knownTotal: total from an earlier page of the same query; skips the COUNT(*) (used by exports). */
  opts: { page: number; pageSize: number; sort?: string; dir?: 'asc' | 'desc'; maxPageSize?: number; knownTotal?: number },
): Promise<RecordsPage> {
  const countOr = (sql: string, values: unknown[]) =>
    opts.knownTotal !== undefined ? Promise.resolve({ rows: [{ n: opts.knownTotal }] }) : pool.query(sql, values);
  const pageSize = Math.min(Math.max(opts.pageSize, 1), opts.maxPageSize ?? 200);
  const page = Math.max(1, opts.page);
  const offset = (page - 1) * pageSize;
  const dir = opts.dir === 'desc' ? 'DESC' : 'ASC';
  const p = new Params();
  if (sourceKind === 'sales_3nf') {
    const where = salesWhere(ctx, p);
    const sortCol = opts.sort && SALES_RECORD_COLUMNS[opts.sort] ? SALES_RECORD_COLUMNS[opts.sort] : 'invoice_date';
    const cols = Object.keys(SALES_RECORD_COLUMNS);
    const [data, count] = await Promise.all([
      pool.query(
        `SELECT sale_id, ${cols.join(', ')} FROM sales.v_sale_detail WHERE ${where} ORDER BY ${sortCol} ${dir}, sale_id ASC LIMIT ${pageSize} OFFSET ${offset}`,
        p.values,
      ),
      countOr(`SELECT COUNT(*)::int AS n FROM sales.v_sale_detail WHERE ${where}`, p.values),
    ]);
    return { columns: ['sale_id', ...cols], rows: data.rows, total: count.rows[0].n, page, pageSize };
  }
  const where = genericWhere(ctx, p);
  let order = 'source_row_number ASC';
  if (opts.sort && ctx.columns?.some((c) => c.name === opts.sort)) {
    const c = genericColumn(ctx, opts.sort);
    const k = p.add(c.name);
    order =
      c.type === 'integer' || c.type === 'decimal'
        ? `ds.try_numeric(data->>${k}) ${dir} NULLS LAST, source_row_number`
        : `(data->>${k}) ${dir} NULLS LAST, source_row_number`;
  }
  const countParams = p.values.slice(0, p.values.length - (order.startsWith('source') ? 0 : 1));
  const [data, count] = await Promise.all([
    pool.query(`SELECT source_row_number, data FROM ds.dataset_rows WHERE ${where} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${offset}`, p.values),
    countOr(`SELECT COUNT(*)::int AS n FROM ds.dataset_rows WHERE ${where}`, countParams),
  ]);
  const columns = ['source_row_number', ...(ctx.columns ?? []).map((c) => c.name)];
  return {
    columns,
    rows: data.rows.map((r) => ({ source_row_number: r.source_row_number, ...r.data })),
    total: count.rows[0].n,
    page,
    pageSize,
  };
}

/** Distinct values for filter dropdowns (top 500). */
export async function filterOptions(pool: pg.Pool, sourceKind: 'sales_3nf' | 'generic', ctx: QueryContext, fields: string[]) {
  const out: Record<string, string[]> = {};
  const bounds = await dateBounds(pool, { sourceKind, query: { kind: 'kpi', metrics: [] } }, { ...ctx, filters: {} });
  for (const f of fields) {
    const p = new Params();
    if (sourceKind === 'sales_3nf') {
      if (!(SALES_FILTER_FIELDS as readonly string[]).includes(f)) continue;
      const whereParts = [`dataset_id = ${p.add(ctx.datasetId)}::uuid`];
      if (ctx.companyId) whereParts.push(`company_id = ${p.add(ctx.companyId)}::uuid`);
      const r = await pool.query(`SELECT DISTINCT ${f} AS v FROM sales.v_sale_detail WHERE ${whereParts.join(' AND ')} ORDER BY 1 LIMIT 500`, p.values);
      out[f] = r.rows.map((x) => x.v);
    } else {
      const c = ctx.columns?.find((x) => x.name === f);
      if (!c) continue;
      const colParam = p.add(c.name);
      const whereParts = [`dataset_id = ${p.add(ctx.datasetId)}::uuid`, `data->>${colParam} IS NOT NULL`];
      if (ctx.companyId) whereParts.push(`company_id = ${p.add(ctx.companyId)}::uuid`);
      const r = await pool.query(
        `SELECT DISTINCT data->>${colParam} AS v FROM ds.dataset_rows WHERE ${whereParts.join(' AND ')} ORDER BY 1 LIMIT 500`,
        p.values,
      );
      out[f] = r.rows.map((x) => x.v);
    }
  }
  return { options: out, dateBounds: bounds };
}
