import { fmtCompact, fmtCurrency, fmtMonth, formatMetric } from '@/lib/format';
import type { GenericColumn, MetricFormat } from './types';

/** Mirrors SALES_METRICS / SALES_DIMENSIONS in packages/dashboard-engine/src/query.ts (labels + formats only). */
export const SALES_METRIC_META: Record<string, { label: string; format: MetricFormat }> = {
  total_sales: { label: 'Total Sales', format: 'currency' },
  operating_profit: { label: 'Operating Profit', format: 'currency' },
  operating_margin: { label: 'Operating Margin', format: 'percent' },
  units_sold: { label: 'Units Sold', format: 'integer' },
  record_count: { label: 'Records', format: 'integer' },
  avg_price_per_unit: { label: 'Avg Price / Unit', format: 'currency' },
};
export const SALES_DIMENSION_LABELS: Record<string, string> = {
  month: 'Month',
  year: 'Year',
  region: 'Region',
  state: 'State',
  city: 'City',
  retailer: 'Retailer',
  beverage_brand: 'Beverage Brand',
};
export const SALES_COLUMN_META: Record<string, { label: string; format?: MetricFormat | 'date' }> = {
  sale_id: { label: 'Sale ID' },
  invoice_date: { label: 'Invoice Date', format: 'date' },
  retailer: { label: 'Retailer' },
  source_retailer_id: { label: 'Retailer ID' },
  region: { label: 'Region' },
  state: { label: 'State' },
  city: { label: 'City' },
  beverage_brand: { label: 'Beverage Brand' },
  price_per_unit: { label: 'Unit Price', format: 'currency' },
  units_sold: { label: 'Units Sold', format: 'integer' },
  total_sales: { label: 'Total Sales', format: 'currency' },
  operating_profit: { label: 'Op. Profit', format: 'currency' },
  operating_margin: { label: 'Margin', format: 'percent' },
};

export const humanize = (s: string) => s.replace(/[_:]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());

export interface LabelContext {
  sourceKind: 'sales_3nf' | 'generic';
  columns: GenericColumn[];
}

function columnLabel(ctx: LabelContext, name: string) {
  return ctx.columns.find((c) => c.name === name)?.label ?? humanize(name);
}

/** "sum:stock_on_hand" -> "Sum of Stock On Hand"; "total_sales" -> "Total Sales". */
export function metricLabel(ctx: LabelContext, metric: string) {
  if (ctx.sourceKind === 'sales_3nf') return SALES_METRIC_META[metric]?.label ?? humanize(metric);
  if (metric === 'count') return 'Records';
  const [agg, col] = metric.split(':');
  const aggLabel: Record<string, string> = { sum: 'Sum of', avg: 'Average', min: 'Min', max: 'Max' };
  return col ? `${aggLabel[agg] ?? humanize(agg)} ${columnLabel(ctx, col)}` : humanize(metric);
}

export function metricFormat(ctx: LabelContext, metric: string, override?: MetricFormat): MetricFormat {
  if (override) return override;
  if (ctx.sourceKind === 'sales_3nf') return SALES_METRIC_META[metric]?.format ?? 'number';
  if (metric === 'count') return 'integer';
  const col = ctx.columns.find((c) => c.name === metric.split(':')[1]);
  return col?.type === 'integer' && !metric.startsWith('avg:') ? 'integer' : 'number';
}

export function dimensionLabel(ctx: LabelContext, dimension: string) {
  if (ctx.sourceKind === 'sales_3nf') return SALES_DIMENSION_LABELS[dimension] ?? humanize(dimension);
  if (dimension.startsWith('month:')) return `Month of ${columnLabel(ctx, dimension.slice(6))}`;
  return columnLabel(ctx, dimension);
}

export const isMonthDimension = (d: string) => d === 'month' || d.startsWith('month:');

/** Category field a dimension can drill into (the dimension itself, unless it is a time bucket). */
export function drillField(dimension: string) {
  return isMonthDimension(dimension) || dimension === 'year' ? null : dimension;
}

export function fmtDimValue(dimension: string, v: unknown) {
  if (v === null || v === undefined) return '—';
  return isMonthDimension(dimension) ? fmtMonth(String(v)) : String(v);
}

export function fmtValue(v: number | null | undefined, format: MetricFormat) {
  return formatMetric(v, format);
}

/** Short axis tick formatting. */
export function fmtAxis(v: number, format: MetricFormat) {
  if (format === 'percent') return `${Math.round(v * 100)}%`;
  if (format === 'currency') return Math.abs(v) >= 1000 ? `$${fmtCompact(v)}` : fmtCurrency(v);
  return fmtCompact(v);
}

export function columnMeta(ctx: LabelContext, name: string): { label: string; format?: MetricFormat | 'date'; numeric: boolean } {
  if (ctx.sourceKind === 'sales_3nf') {
    const m = SALES_COLUMN_META[name] ?? { label: humanize(name) };
    return { ...m, numeric: !!m.format && m.format !== 'date' };
  }
  if (name === 'source_row_number') return { label: 'Row #', format: 'integer', numeric: true };
  const c = ctx.columns.find((x) => x.name === name);
  if (!c) return { label: humanize(name), numeric: false };
  if (c.type === 'integer') return { label: c.label, format: c.semanticRole === 'identifier' ? undefined : 'integer', numeric: c.semanticRole !== 'identifier' };
  if (c.type === 'decimal') return { label: c.label, format: 'number', numeric: true };
  if (c.type === 'date') return { label: c.label, format: 'date', numeric: false };
  return { label: c.label, numeric: false };
}

/** Chart palette (Stitch tokens: primary, secondary, primary-container, secondary-container, tertiary-container, …). */
export const PALETTE = ['#3525cd', '#006a61', '#4f46e5', '#86f2e4', '#586073', '#c3c0ff', '#41485a', '#00a396', '#7c74f0', '#bfc6dc'];
