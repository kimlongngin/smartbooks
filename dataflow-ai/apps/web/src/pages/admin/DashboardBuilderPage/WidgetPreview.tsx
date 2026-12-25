import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cx, fmtCompact, fmtDate, fmtDelta, fmtInt, fmtMonth, fmtPercent, formatMetric } from '@/lib/format';
import { Icon, Spinner } from '@/components/ui';
import { type BuilderFields, type DraftWidget, TYPE_META, metricFormat, normalizeQuery } from './types';

export const CHART_COLORS = ['#3525cd', '#006a61', '#4f46e5', '#6bd8cb', '#41485a', '#c3c0ff', '#005049', '#777587'];

export interface PreviewScope {
  dateFrom?: string;
  dateTo?: string;
}

interface KpiData {
  kind: 'kpi';
  values: Record<string, number | null>;
  previous: Record<string, number | null> | null;
  deltaPct: Record<string, number | null> | null;
  period: { from: string | null; to: string | null };
  previousPeriod: { from: string; to: string } | null;
  source: string;
}
interface SeriesData {
  kind: 'series';
  dimension: string;
  metrics: string[];
  rows: Record<string, string | number | null>[];
  source: string;
}
interface QualityData {
  kind: 'quality';
  source: string;
  metrics: { score?: number } | null;
  rows: { column: string; type: string; completeness: number; validity: number; nullCount: number; invalidCount: number; distinctCount: number }[];
}
interface RecordsPage {
  columns: string[];
  rows: Record<string, unknown>[];
  total: number;
}
type PreviewData = KpiData | SeriesData | QualityData | { kind: 'records' } | { kind: 'unbound' };

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function scopeFilters(scope: PreviewScope) {
  const f: Record<string, string> = {};
  if (scope.dateFrom) f.dateFrom = scope.dateFrom;
  if (scope.dateTo) f.dateTo = scope.dateTo;
  return f;
}

const isTimeDim = (d?: string) => !!d && (d === 'month' || d.startsWith('month:'));

/** Body of a canvas card: runs the (unsaved) widget definition via POST /admin/dashboards/:id/preview-widget. */
export function WidgetPreview({ dashboardId, widget, fields, scope, columnLabels, refreshToken }: { dashboardId: string; widget: DraftWidget; fields: BuilderFields | null; scope: PreviewScope; columnLabels: Record<string, string>; refreshToken: number }) {
  const spec = useMemo(
    () => JSON.stringify({ key: widget.key, type: widget.type, title: widget.title || 'Untitled', config: widget.config, layout: widget.layout, query: normalizeQuery(widget.query) }),
    // layout changes do not affect data; exclude to avoid refetching while dragging
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [widget.key, widget.type, widget.title, widget.config, widget.query],
  );
  const debounced = useDebounced(spec, 450);
  const filters = scopeFilters(scope);
  const isTable = widget.type === 'TABLE';
  const incomplete =
    (widget.query.kind === 'series' && (!widget.query.dimension || !widget.query.metrics.length)) || (widget.query.kind === 'kpi' && !widget.query.metrics.length);

  const preview = useQuery({
    queryKey: ['admin', 'builder-preview', dashboardId, debounced, filters, refreshToken],
    queryFn: () => {
      const w = JSON.parse(debounced);
      w.layout = { x: 0, y: 0, w: Math.max(1, w.layout.w), h: Math.max(1, w.layout.h) };
      return api<{ data: PreviewData }>(`/admin/dashboards/${dashboardId}/preview-widget`, { body: { widget: w, filters } });
    },
    enabled: !isTable && !incomplete,
    retry: false,
    staleTime: 60_000,
  });
  const records = useQuery({
    queryKey: ['admin', 'builder-records', dashboardId, filters, refreshToken],
    queryFn: () => api<RecordsPage>(`/dashboards/${dashboardId}/records`, { body: { filters, page: 1, pageSize: 6 } }),
    enabled: isTable,
    retry: false,
    staleTime: 60_000,
  });

  if (incomplete)
    return (
      <PreviewMessage icon="tune" tone="muted">
        {widget.query.kind === 'series' && !widget.query.dimension ? 'Select a dimension in the inspector to preview this chart.' : 'Select at least one metric in the inspector.'}
      </PreviewMessage>
    );

  if (isTable) {
    if (records.isLoading) return <PreviewLoading />;
    if (records.isError) return <PreviewError error={records.error} onRetry={() => records.refetch()} />;
    return <RecordsPreview page={records.data!} columns={(widget.config.columns as string[] | undefined) ?? records.data!.columns} labels={columnLabels} />;
  }
  if (preview.isLoading || (preview.isFetching && !preview.data)) return <PreviewLoading />;
  if (preview.isError) return <PreviewError error={preview.error} onRetry={() => preview.refetch()} />;
  const data = preview.data!.data;
  return (
    <div className={cx('relative flex min-h-0 flex-1 flex-col', preview.isFetching && 'opacity-60')}>
      {data.kind === 'kpi' && <KpiPreview data={data} widget={widget} fields={fields} />}
      {data.kind === 'series' && <SeriesPreview data={data} widget={widget} fields={fields} columnLabels={columnLabels} />}
      {data.kind === 'quality' && <QualityPreview data={data} />}
      {(data.kind === 'records' || data.kind === 'unbound') && <PreviewMessage icon="info">No preview available for this widget.</PreviewMessage>}
    </div>
  );
}

function PreviewLoading() {
  return (
    <div className="flex flex-1 items-center justify-center gap-2 text-on-surface-variant" role="status">
      <Spinner className="text-[20px]" />
      <span className="font-label-sm text-label-sm">Running live query…</span>
    </div>
  );
}

function PreviewMessage({ icon, children, tone }: { icon: string; children: React.ReactNode; tone?: 'muted' | 'error' }) {
  return (
    <div className={cx('flex flex-1 flex-col items-center justify-center gap-1 rounded-lg p-space-sm text-center font-body-sm text-body-sm', tone === 'error' ? 'bg-error-container/40 text-on-error-container' : 'bg-surface-container-low text-on-surface-variant')}>
      <Icon name={icon} className="text-[20px]" />
      <span>{children}</span>
    </div>
  );
}

function PreviewError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const refs = error instanceof ApiError && Array.isArray(error.details) ? (error.details as string[]) : [];
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-1 rounded-lg bg-error-container/40 p-space-sm text-center font-body-sm text-body-sm text-on-error-container">
      <Icon name="link_off" className="text-[20px]" />
      <span className="font-semibold">{error instanceof ApiError ? error.message : errorMessage(error)}</span>
      {refs.length > 0 && <span className="font-code-mono text-[11px]">{refs.join(', ')}</span>}
      <button type="button" onClick={onRetry} className="mt-1 rounded px-2 py-0.5 font-label-sm text-label-sm text-primary hover:bg-surface-container focus-visible:ring-2 focus-visible:ring-primary">
        Retry
      </button>
    </div>
  );
}

function KpiPreview({ data, widget, fields }: { data: KpiData; widget: DraftWidget; fields: BuilderFields | null }) {
  const m = widget.query.metrics[0];
  const fmt = (widget.config.format as string | undefined) ?? metricFormat(fields, m);
  const value = data.values[m];
  const delta = data.deltaPct?.[m] ?? null;
  return (
    <div className="flex flex-1 flex-col justify-between">
      <div className="flex items-start justify-between gap-2">
        <span className="font-metric-display text-metric-display leading-none tracking-tight text-on-surface">{formatMetric(value, fmt)}</span>
        {delta !== null && (
          <span className={cx('flex items-center gap-0.5 rounded px-1.5 py-0.5 font-code-mono text-[10px] font-semibold', delta >= 0 ? 'bg-secondary-fixed text-on-secondary-fixed' : 'bg-error-container text-on-error-container')}>
            <Icon name={delta >= 0 ? 'trending_up' : 'trending_down'} className="text-[12px]" />
            {fmtDelta(delta)}
          </span>
        )}
      </div>
      <div className="mt-1 font-body-sm text-body-sm text-on-surface-variant">
        {data.period.from ? `${fmtDate(data.period.from)} – ${fmtDate(data.period.to)}` : 'All time'}
        {data.previous && data.previous[m] !== null && data.previous[m] !== undefined && <> · prev {formatMetric(data.previous[m], fmt)}</>}
      </div>
    </div>
  );
}

function SeriesPreview({ data, widget, fields, columnLabels }: { data: SeriesData; widget: DraftWidget; fields: BuilderFields | null; columnLabels: Record<string, string> }) {
  const dim = data.dimension;
  const metricLabel = (k: string) => fields?.metrics.find((m) => m.key === k)?.label ?? k;
  const time = isTimeDim(dim);
  const rows = data.rows.map((r) => ({ ...r, __label: r[dim] === null || r[dim] === undefined ? '(blank)' : time ? fmtMonth(String(r[dim])) : String(r[dim]) }));
  if (!rows.length) return <PreviewMessage icon="query_stats">The query returned no rows.</PreviewMessage>;
  const tick = { fontSize: 10, fill: '#777587', fontFamily: 'JetBrains Mono' };
  const fmtTick = (v: number) => (metricFormat(fields, data.metrics[0]) === 'percent' ? fmtPercent(v, 0) : fmtCompact(v));
  const tooltipFmt = (v: number, name: string) => {
    const key = data.metrics.find((m) => metricLabel(m) === name) ?? name;
    return [formatMetric(v, metricFormat(fields, key)), name];
  };
  const common = { data: rows, margin: { top: 4, right: 8, bottom: 0, left: 0 } };
  const legend = data.metrics.length > 1 ? <Legend iconSize={8} wrapperStyle={{ fontSize: 11 }} /> : null;
  void columnLabels;
  return (
    <div className="min-h-0 flex-1" aria-label={`${widget.title} chart preview`} role="img">
      <ResponsiveContainer width="100%" height="100%">
        {widget.type === 'DONUT' ? (
          <PieChart>
            <Pie data={rows} dataKey={data.metrics[0]} nameKey="__label" innerRadius="55%" outerRadius="85%" paddingAngle={1} isAnimationActive={false}>
              {rows.map((_, i) => (
                <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
              ))}
            </Pie>
            <Tooltip formatter={(v: number) => formatMetric(v, metricFormat(fields, data.metrics[0]))} />
            <Legend iconSize={8} layout="vertical" align="right" verticalAlign="middle" wrapperStyle={{ fontSize: 11 }} />
          </PieChart>
        ) : widget.type === 'LINE' ? (
          <LineChart {...common}>
            <CartesianGrid stroke="#E6EEFF" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="__label" tick={tick} tickLine={false} axisLine={false} minTickGap={12} />
            <YAxis tick={tick} tickLine={false} axisLine={false} width={44} tickFormatter={fmtTick} />
            <Tooltip formatter={tooltipFmt} />
            {legend}
            {data.metrics.map((m, i) => (
              <Line key={m} dataKey={m} name={metricLabel(m)} stroke={CHART_COLORS[i % CHART_COLORS.length]} strokeWidth={2} dot={false} isAnimationActive={false} />
            ))}
          </LineChart>
        ) : widget.type === 'AREA' ? (
          <AreaChart {...common}>
            <CartesianGrid stroke="#E6EEFF" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="__label" tick={tick} tickLine={false} axisLine={false} minTickGap={12} />
            <YAxis tick={tick} tickLine={false} axisLine={false} width={44} tickFormatter={fmtTick} />
            <Tooltip formatter={tooltipFmt} />
            {legend}
            {data.metrics.map((m, i) => (
              <Area key={m} dataKey={m} name={metricLabel(m)} stroke={CHART_COLORS[i % CHART_COLORS.length]} fill={CHART_COLORS[i % CHART_COLORS.length]} fillOpacity={0.12} strokeWidth={2} isAnimationActive={false} />
            ))}
          </AreaChart>
        ) : widget.type === 'HBAR' ? (
          <BarChart {...common} layout="vertical">
            <CartesianGrid stroke="#E6EEFF" strokeDasharray="3 3" horizontal={false} />
            <XAxis type="number" tick={tick} tickLine={false} axisLine={false} tickFormatter={fmtTick} />
            <YAxis type="category" dataKey="__label" tick={{ ...tick, fontFamily: 'Inter' }} tickLine={false} axisLine={false} width={96} interval={0} />
            <Tooltip formatter={tooltipFmt} />
            {legend}
            {data.metrics.map((m, i) => (
              <Bar key={m} dataKey={m} name={metricLabel(m)} fill={CHART_COLORS[i % CHART_COLORS.length]} radius={[0, 3, 3, 0]} isAnimationActive={false} />
            ))}
          </BarChart>
        ) : (
          <BarChart {...common}>
            <CartesianGrid stroke="#E6EEFF" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="__label" tick={tick} tickLine={false} axisLine={false} minTickGap={4} />
            <YAxis tick={tick} tickLine={false} axisLine={false} width={44} tickFormatter={fmtTick} />
            <Tooltip formatter={tooltipFmt} />
            {legend}
            {data.metrics.map((m, i) => (
              <Bar key={m} dataKey={m} name={metricLabel(m)} fill={CHART_COLORS[i % CHART_COLORS.length]} radius={[3, 3, 0, 0]} isAnimationActive={false} />
            ))}
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

function QualityPreview({ data }: { data: QualityData }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {typeof data.metrics?.score === 'number' && (
        <div className="mb-1 font-label-sm text-label-sm text-on-surface-variant">
          Dataset quality score <strong className="font-code-mono text-secondary">{data.metrics.score}</strong>
        </div>
      )}
      <table className="w-full text-left font-body-sm text-body-sm">
        <thead>
          <tr className="font-label-sm text-label-sm uppercase text-outline">
            <th className="py-1 pr-2 font-semibold">Column</th>
            <th className="py-1 pr-2 font-semibold">Completeness</th>
            <th className="py-1 pr-2 font-semibold">Validity</th>
            <th className="py-1 text-right font-semibold">Distinct</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.column} className="hover:bg-surface-container-low">
              <td className="truncate py-1 pr-2 font-medium text-on-surface">{r.column}</td>
              <td className="py-1 pr-2">
                <Bar100 v={r.completeness} />
              </td>
              <td className="py-1 pr-2">
                <Bar100 v={r.validity} />
              </td>
              <td className="py-1 text-right font-code-mono">{fmtInt(r.distinctCount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Bar100({ v }: { v: number }) {
  return (
    <div className="flex items-center gap-1.5">
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-container">
        <div className={cx('h-full rounded-full', v >= 0.98 ? 'bg-secondary' : v >= 0.9 ? 'bg-primary-container' : 'bg-error')} style={{ width: `${Math.round(v * 100)}%` }} />
      </div>
      <span className="font-code-mono text-[10px] text-on-surface-variant">{fmtPercent(v, 1)}</span>
    </div>
  );
}

function RecordsPreview({ page, columns: wanted, labels }: { page: RecordsPage; columns: string[]; labels: Record<string, string> }) {
  const available = wanted.filter((c) => page.columns.includes(c));
  const columns = available.length ? available : page.columns;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full whitespace-nowrap text-left font-body-sm text-body-sm">
          <thead>
            <tr className="font-label-sm text-label-sm uppercase text-outline">
              {columns.map((c) => (
                <th key={c} className="py-1 pr-3 font-semibold">
                  {labels[c] ?? c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {page.rows.map((r, i) => (
              <tr key={i} className="hover:bg-surface-container-low">
                {columns.map((c) => (
                  <td key={c} className="py-1 pr-3 font-code-mono text-[11px] text-on-surface">
                    {r[c] === null || r[c] === undefined ? '—' : String(r[c])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="pt-1 font-code-mono text-[11px] text-on-surface-variant">
        Showing {page.rows.length} of {fmtInt(page.total)} rows (saved filters/date scope applied)
      </div>
    </div>
  );
}

export function typeIcon(t: DraftWidget['type']) {
  return TYPE_META[t].icon;
}
