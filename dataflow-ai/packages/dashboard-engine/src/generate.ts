import type { TemplateDefinition } from './templates';
import type { GenericColumn, WidgetQuerySpec } from './query';

export interface GeneratedWidget {
  key: string;
  type: 'KPI' | 'LINE' | 'AREA' | 'BAR' | 'HBAR' | 'DONUT' | 'TABLE' | 'QUALITY';
  title: string;
  config: Record<string, unknown>;
  layout: { x: number; y: number; w: number; h: number };
  binding: { sourceKind: 'sales_3nf' | 'generic'; sourceObject: string; query: WidgetQuerySpec; fieldMap: Record<string, string> };
}

export interface GeneratedDashboard {
  title: string;
  description: string;
  widgets: GeneratedWidget[];
  filters: { field: string; label: string; filterType: 'DATE_RANGE' | 'MULTI_SELECT'; config: Record<string, unknown> }[];
  layout: Record<string, unknown>;
}

export interface DatasetForGeneration {
  name: string;
  classification: 'beverage_sales' | 'generic';
  /** canonical field -> source column name (for lineage/field mapping display) */
  canonicalMap: Record<string, string>;
  columns: GenericColumn[];
  rowCount: number;
}

export class TemplateMismatchError extends Error {
  constructor(public missing: string[]) {
    super(`Dataset is missing required template fields: ${missing.join(', ')}`);
  }
}

export function generateDashboard(ds: DatasetForGeneration, tpl: TemplateDefinition): GeneratedDashboard {
  return tpl.domain === 'beverage_sales' ? generateSales(ds, tpl) : generateGeneric(ds, tpl);
}

function generateSales(ds: DatasetForGeneration, tpl: TemplateDefinition): GeneratedDashboard {
  if (ds.classification !== 'beverage_sales') throw new TemplateMismatchError(tpl.requiredFields);
  const missing = tpl.requiredFields.filter((f) => !ds.canonicalMap[f]);
  if (missing.length) throw new TemplateMismatchError(missing);
  const fieldMap = ds.canonicalMap;
  const widgets: GeneratedWidget[] = [];
  tpl.kpis.forEach((k, i) =>
    widgets.push({
      key: k.key,
      type: 'KPI',
      title: k.title,
      config: { format: k.format, icon: k.icon, metric: k.metric },
      layout: { x: i * 3, y: 0, w: 3, h: 2 },
      binding: { sourceKind: 'sales_3nf', sourceObject: 'sales.v_sale_detail', query: { kind: 'kpi', metrics: [k.metric] }, fieldMap },
    }),
  );
  for (const c of tpl.charts) {
    widgets.push({
      key: c.key,
      type: c.type,
      title: c.title,
      config: { subtitle: c.subtitle },
      layout: c.layout,
      binding: {
        sourceKind: 'sales_3nf',
        sourceObject: c.dimension === 'city' ? 'sales.v_sale_detail' : 'sales.v_sale_detail | sales.v_monthly_sales',
        query: { kind: 'series', metrics: c.metrics, dimension: c.dimension, limit: c.limit, sort: c.sort },
        fieldMap,
      },
    });
  }
  if (tpl.table) {
    widgets.push({
      key: tpl.table.key,
      type: 'TABLE',
      title: tpl.table.title,
      config: { columns: tpl.table.columns },
      layout: tpl.table.layout,
      binding: { sourceKind: 'sales_3nf', sourceObject: 'sales.v_sale_detail', query: { kind: 'records', metrics: [] }, fieldMap },
    });
  }
  return {
    title: `${ds.name} — Executive Sales & Profit`,
    description: `Auto-generated from template "executive_sales" over ${ds.rowCount.toLocaleString('en-US')} source rows.`,
    widgets,
    filters: tpl.filters.map((f) => ({ field: f.field, label: f.label, filterType: f.type, config: {} })),
    layout: { columns: 12 },
  };
}

function rankColumns(cols: GenericColumn[], preferred?: string[]): GenericColumn[] {
  if (!preferred || preferred.length === 0) return cols;
  const score = (c: GenericColumn) => {
    const hay = `${c.name} ${c.label}`.toLowerCase();
    for (let i = 0; i < preferred.length; i++) {
      if (hay.includes(preferred[i].toLowerCase())) return preferred.length - i;
    }
    return 0;
  };
  return [...cols].sort((a, b) => score(b) - score(a));
}

function generateGeneric(ds: DatasetForGeneration, tpl: TemplateDefinition): GeneratedDashboard {
  const g = tpl.generic ?? { maxKpis: 3, maxCategoryCharts: 2, includeTrend: true, includeQuality: true, includeTable: true };
  const rawMeasures = ds.columns.filter((c) => (c.type === 'integer' || c.type === 'decimal') && c.semanticRole === 'measure');
  const rawDims = ds.columns.filter((c) => c.semanticRole === 'dimension');
  const measures = rankColumns(rawMeasures, g.preferredMeasures);
  const dims = rankColumns(rawDims, g.preferredDimensions);
  const dateCol = ds.columns.find((c) => c.type === 'date') ?? null;
  const widgets: GeneratedWidget[] = [];
  const base = { sourceKind: 'generic' as const, sourceObject: 'ds.dataset_rows', fieldMap: {} };

  const kpis: { key: string; title: string; metric: string; format: string }[] = [{ key: 'kpi_rows', title: 'Total Records', metric: 'count', format: 'integer' }];
  for (const m of measures.slice(0, g.maxKpis)) {
    const looksCurrency = Boolean(g.currencyMeasures) && /(sales|revenue|income|expense|cost|profit|price|amount|spend|salary|pay|value|budget|balance|tax|net|gross|total)/i.test(`${m.name} ${m.label}`);
    kpis.push({
      key: `kpi_sum_${m.name}`,
      title: `Total ${m.label}`,
      metric: `sum:${m.name}`,
      format: looksCurrency ? 'currency' : m.type === 'integer' ? 'integer' : 'number',
    });
  }
  const kw = Math.max(3, Math.floor(12 / kpis.length));
  kpis.forEach((k, i) =>
    widgets.push({
      key: k.key,
      type: 'KPI',
      title: k.title,
      config: { format: k.format, metric: k.metric },
      layout: { x: (i * kw) % 12, y: 0, w: kw, h: 2 },
      binding: { ...base, query: { kind: 'kpi', metrics: [k.metric] } },
    }),
  );
  let y = 2;
  if (g.includeTrend && dateCol) {
    const trendMetrics = measures.slice(0, 2).map((m) => `sum:${m.name}`);
    const metricsToUse = trendMetrics.length ? trendMetrics : ['count'];
    widgets.push({
      key: 'chart_trend',
      type: 'AREA',
      title: measures[0] ? `Monthly ${measures[0].label}${measures[1] ? ` vs ${measures[1].label}` : ''}` : 'Records per Month',
      config: { subtitle: `By ${dateCol.label}` },
      layout: { x: 0, y, w: 12, h: 4 },
      binding: { ...base, query: { kind: 'series', metrics: metricsToUse, dimension: `month:${dateCol.name}`, sort: 'dimension_asc', limit: 240 } },
    });
    y += 4;
  }
  const chartTypes = g.chartTypes ?? ['BAR', 'BAR'];
  const selectedDims = dims.slice(0, g.maxCategoryCharts);
  selectedDims.forEach((d, i) => {
    const metric = measures[0] ? `sum:${measures[0].name}` : 'count';
    const cType = chartTypes[i % chartTypes.length] ?? 'BAR';
    const isLastOdd = selectedDims.length % 2 === 1 && i === selectedDims.length - 1;
    widgets.push({
      key: `chart_cat_${d.name}`,
      type: cType,
      title: measures[0] ? `${measures[0].label} by ${d.label}` : `Records by ${d.label}`,
      config: { subtitle: cType === 'DONUT' ? 'Share by category' : 'Top 10 categories' },
      layout: { x: isLastOdd ? 0 : (i % 2) * 6, y: y + Math.floor(i / 2) * 4, w: isLastOdd ? 12 : 6, h: 4 },
      binding: { ...base, query: { kind: 'series', metrics: [metric], dimension: d.name, sort: 'metric_desc', limit: 10 } },
    });
  });
  if (selectedDims.length) y += Math.ceil(selectedDims.length / 2) * 4;
  if (g.includeQuality) {
    widgets.push({
      key: 'quality',
      type: 'QUALITY',
      title: 'Data Quality by Column',
      config: { subtitle: 'Completeness & validity from profiling' },
      layout: { x: 0, y, w: 12, h: 4 },
      binding: { ...base, query: { kind: 'quality', metrics: [] } },
    });
    y += 4;
  }
  if (g.includeTable) {
    widgets.push({
      key: 'table_records',
      type: 'TABLE',
      title: 'Detailed Records',
      config: { columns: ds.columns.map((c) => c.name) },
      layout: { x: 0, y, w: 12, h: 6 },
      binding: { ...base, query: { kind: 'records', metrics: [] } },
    });
  }
  const filters: GeneratedDashboard['filters'] = [];
  if (dateCol) filters.push({ field: dateCol.name, label: dateCol.label, filterType: 'DATE_RANGE', config: {} });
  dims.slice(0, 3).forEach((d) => filters.push({ field: d.name, label: d.label, filterType: 'MULTI_SELECT', config: {} }));
  const suffix = g.titleSuffix ?? 'Dataset Overview';
  return {
    title: `${ds.name} — ${suffix}`,
    description: `Generated from SME template "${suffix}" over ${ds.rowCount.toLocaleString('en-US')} source rows.`,
    widgets,
    filters,
    layout: { columns: 12, dateColumn: dateCol?.name ?? null },
  };
}
