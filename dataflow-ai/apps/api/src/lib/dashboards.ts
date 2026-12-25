import type { Request } from 'express';
import { dashboardFiltersSchema, type DashboardFilters } from '@dataflow/shared';
import {
  executeKpi,
  executeSeries,
  BindingError,
  type BindingInput,
  type GenericColumn,
  type QueryContext,
  type WidgetQuerySpec,
} from '@dataflow/dashboard-engine';
import { prisma, readerPool, HttpError } from './core';

export type DashboardWithAll = NonNullable<Awaited<ReturnType<typeof loadDashboardFull>>>;

export async function loadDashboardFull(id: string) {
  return prisma.dashboard.findUnique({
    where: { id },
    include: {
      widgets: { orderBy: { orderIndex: 'asc' }, include: { binding: true } },
      filters: { orderBy: { orderIndex: 'asc' } },
      dataset: { select: { id: true, name: true, classification: true, storageKind: true, rowCount: true, qualityScore: true, currentVersionId: true, status: true, profileSummary: true, file: { select: { id: true, originalName: true } } } },
      template: { select: { id: true, key: true, name: true } },
      templateVersion: { select: { id: true, version: true } },
      owner: { select: { id: true, name: true } },
      company: { select: { id: true, name: true, displayName: true, baseCurrency: true, logoUrl: true } },
    },
  });
}

export function dashboardColumns(d: { layout: unknown }): GenericColumn[] {
  return ((d.layout as { columns?: GenericColumn[] })?.columns ?? []) as GenericColumn[];
}

export function parseFilters(raw: unknown, allowedFields: string[]): DashboardFilters {
  const f = dashboardFiltersSchema.parse(raw ?? {});
  for (const k of Object.keys(f.categories ?? {})) if (!allowedFields.includes(k)) throw new HttpError(400, `Filter field "${k}" is not configured for this dashboard`);
  return f;
}

export function filtersFromQuery(req: Request, allowed: string[]): DashboardFilters {
  const raw = typeof req.query.filters === 'string' ? req.query.filters : '';
  if (!raw) return {};
  let obj: unknown;
  try {
    obj = JSON.parse(raw.length > 0 && raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid filters parameter');
  }
  return parseFilters(obj, allowed);
}

export function contextFor(d: DashboardWithAll, filters: DashboardFilters): QueryContext {
  return {
    datasetId: d.datasetId!,
    companyId: d.companyId ?? undefined,
    filters,
    columns: dashboardColumns(d),
    dateColumn: (d.layout as { dateColumn?: string | null })?.dateColumn ?? null,
  };
}

export async function runWidget(
  widget: { type: string; binding: { sourceKind: string; query: unknown } | null },
  d: DashboardWithAll,
  ctx: QueryContext,
): Promise<unknown> {
  if (!widget.binding) return { kind: 'unbound' };
  const binding: BindingInput = { sourceKind: widget.binding.sourceKind as BindingInput['sourceKind'], query: widget.binding.query as WidgetQuerySpec };
  switch (binding.query.kind) {
    case 'kpi':
      return executeKpi(readerPool, binding, ctx);
    case 'series':
      return executeSeries(readerPool, binding, ctx);
    case 'quality': {
      const cols = await prisma.datasetColumn.findMany({ where: { datasetId: d.datasetId! }, orderBy: { position: 'asc' } });
      const rowCount = d.dataset?.rowCount ?? 0;
      return {
        kind: 'quality',
        source: 'app.dataset_columns (profiling metadata)',
        metrics: (d.dataset?.profileSummary as { metrics?: unknown })?.metrics ?? null,
        rows: cols.map((c) => {
          const nonNull = rowCount - c.nullCount;
          return {
            column: c.sourceName,
            type: c.inferredType,
            completeness: rowCount ? nonNull / rowCount : 1,
            validity: nonNull ? (nonNull - c.invalidCount) / nonNull : 1,
            nullCount: c.nullCount,
            invalidCount: c.invalidCount,
            distinctCount: c.distinctCount,
          };
        }),
      };
    }
    default:
      return { kind: binding.query.kind };
  }
}

export async function runAllWidgets(d: DashboardWithAll, filters: DashboardFilters, onlyKeys?: string[]) {
  const ctx = contextFor(d, filters);
  const out: Record<string, { data?: unknown; error?: string; brokenRefs?: string[] }> = {};
  await Promise.all(
    d.widgets
      .filter((w) => !onlyKeys || onlyKeys.includes(w.key))
      .map(async (w) => {
        try {
          out[w.key] = { data: await runWidget(w, d, ctx) };
        } catch (e) {
          if (e instanceof BindingError) out[w.key] = { error: e.message, brokenRefs: e.refs };
          else out[w.key] = { error: 'Query failed' };
        }
      }),
  );
  return out;
}
