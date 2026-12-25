import type { CSSProperties, ReactNode } from 'react';
import { errorMessage } from '@/lib/api';
import { ChartWidget, type DrillProps } from './ChartWidget';
import { KpiWidget } from './KpiWidget';
import type { LabelContext } from './labels';
import { QualityWidget } from './QualityWidget';
import { RecordsTable } from './RecordsTable';
import type { DashboardFilters, DashboardWidget, KpiData, QualityData, SeriesData, WidgetResult } from './types';
import { useMediaQuery } from './useDashboardData';
import { WidgetError, WidgetSkeleton } from './WidgetFrame';

export interface DashboardGridProps extends DrillProps {
  dashboardId: string;
  publicToken?: string;
  widgets: DashboardWidget[];
  results: Record<string, WidgetResult> | undefined;
  loading: boolean;
  queryError?: unknown;
  filters: DashboardFilters;
  ctx: LabelContext;
  onExportCsv?: () => void;
  /** Optional per-widget wrapper (e.g. the admin builder can add selection chrome). */
  wrap?: (w: DashboardWidget, node: ReactNode) => ReactNode;
}

export const sortWidgets = (ws: DashboardWidget[]) => [...ws].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);

/** Renders one widget from its metadata + query result (generic: works for any template/dataset). */
export function WidgetRenderer({ widget, result, loading, queryError, ...rest }: { widget: DashboardWidget; result?: WidgetResult; loading: boolean; queryError?: unknown; kpiIndex?: number } & Omit<DashboardGridProps, 'widgets' | 'results' | 'loading' | 'queryError' | 'wrap'>) {
  const { dashboardId, publicToken, filters, ctx, onExportCsv, onDrill, drillFields, selected, kpiIndex } = rest;
  if (widget.type === 'TABLE') return <RecordsTable widget={widget} dashboardId={dashboardId} publicToken={publicToken} filters={filters} ctx={ctx} onExportCsv={onExportCsv} />;
  const skeletonKind = widget.type === 'KPI' ? 'kpi' : 'chart';
  if (!result) {
    if (loading) return <WidgetSkeleton kind={skeletonKind} />;
    if (queryError) return <WidgetError title={widget.title} error={errorMessage(queryError)} />;
    return <WidgetError title={widget.title} error="No result returned for this widget." />;
  }
  if (result.error) return <WidgetError title={widget.title} error={result.error} brokenRefs={result.brokenRefs} />;
  const data = result.data;
  if (!data || data.kind === 'unbound') return <WidgetError title={widget.title} error="This widget has no data binding." />;
  switch (widget.type) {
    case 'KPI':
      return data.kind === 'kpi' ? <KpiWidget widget={widget} data={data as KpiData} ctx={ctx} index={kpiIndex} /> : <WidgetError title={widget.title} error={`Expected KPI data, got "${data.kind}".`} />;
    case 'AREA':
    case 'LINE':
    case 'BAR':
    case 'HBAR':
    case 'DONUT':
      return data.kind === 'series' ? (
        <ChartWidget widget={widget} data={data as SeriesData} ctx={ctx} onDrill={onDrill} drillFields={drillFields} selected={selected} />
      ) : (
        <WidgetError title={widget.title} error={`Expected series data, got "${data.kind}".`} />
      );
    case 'QUALITY':
      return data.kind === 'quality' ? <QualityWidget widget={widget} data={data as QualityData} /> : <WidgetError title={widget.title} error={`Expected quality data, got "${data.kind}".`} />;
    default:
      return <WidgetError title={widget.title} error={`Unsupported widget type "${widget.type}".`} />;
  }
}

/**
 * Lays widgets out on the 12-column grid from layout {x,y,w,h}. On large screens the placement is exact
 * (rows auto-grow to content); below lg widgets stack in reading order on a 1–2 column grid.
 */
export function DashboardGrid({ widgets, results, loading, queryError, wrap, ...rest }: DashboardGridProps) {
  const lg = useMediaQuery('(min-width: 1024px)');
  const md = useMediaQuery('(min-width: 768px)');
  const ordered = sortWidgets(widgets);
  const cols = lg ? 12 : md ? 2 : 1;
  let kpi = 0;
  return (
    <div className="grid gap-space-lg" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: lg ? 'minmax(48px, auto)' : 'auto' }}>
      {ordered.map((w) => {
        const { x, y, w: width, h } = w.layout;
        const style: CSSProperties = lg
          ? { gridColumn: `${Math.min(Math.max(0, x), 11) + 1} / span ${Math.min(Math.max(1, width), 12 - Math.min(Math.max(0, x), 11))}`, gridRow: `${Math.max(0, y) + 1} / span ${Math.max(1, h)}` }
          : { gridColumn: md && width >= 7 ? 'span 2' : 'span 1' };
        const node = <WidgetRenderer widget={w} result={results?.[w.key]} loading={loading} queryError={queryError} kpiIndex={w.type === 'KPI' ? kpi++ : undefined} {...rest} />;
        return (
          <div key={w.key} style={style} className="min-w-0" data-widget={w.key}>
            {wrap ? wrap(w, node) : node}
          </div>
        );
      })}
    </div>
  );
}
