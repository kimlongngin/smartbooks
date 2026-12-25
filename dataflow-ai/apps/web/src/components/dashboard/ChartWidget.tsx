import { useMemo, type ReactNode } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { EmptyState, Icon } from '@/components/ui';
import { cx, fmtPercent } from '@/lib/format';
import { PALETTE, dimensionLabel, drillField, fmtAxis, fmtDimValue, fmtValue, isMonthDimension, metricFormat, metricLabel, type LabelContext } from './labels';
import type { DashboardWidget, MetricFormat, SeriesData } from './types';
import { SourceTag, WidgetFrame } from './WidgetFrame';

export interface DrillProps {
  /** Called with (field, value) when a bar/slice is clicked and the field is a configured filter. */
  onDrill?: (field: string, value: string) => void;
  /** Category fields that can be drilled into (configured MULTI_SELECT filters). */
  drillFields?: string[];
  /** Currently selected values per field (highlighted). */
  selected?: Record<string, string[]>;
}

interface ChartProps extends DrillProps {
  widget: DashboardWidget;
  data: SeriesData;
  ctx: LabelContext;
  height?: number;
}

const AXIS_TICK = { fill: '#777587', fontSize: 10, fontFamily: 'JetBrains Mono, ui-monospace, monospace' };

function Legend({ items }: { items: { label: string; color: string; line?: boolean }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-space-md font-body-sm text-body-sm">
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1.5">
          <span className={cx(i.line ? 'h-1 w-3 rounded' : 'h-3 w-3 rounded-sm')} style={{ backgroundColor: i.color }} />
          <span className="font-medium text-on-surface">{i.label}</span>
        </span>
      ))}
    </div>
  );
}

function ChartTooltip({ active, payload, label, dimension, formats, labels }: { active?: boolean; payload?: { dataKey?: string | number; value?: number; color?: string }[]; label?: string; dimension: string; formats: Record<string, MetricFormat>; labels: Record<string, string> }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg bg-inverse-surface px-space-sm py-1.5 text-label-sm text-inverse-on-surface shadow-tier2">
      <div className="mb-0.5 font-semibold">{fmtDimValue(dimension, label)}</div>
      {payload.map((p) => (
        <div key={String(p.dataKey)} className="flex items-center gap-1.5 font-code-mono">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: p.color }} />
          {labels[String(p.dataKey)]}: {fmtValue(p.value ?? null, formats[String(p.dataKey)])}
        </div>
      ))}
    </div>
  );
}

function useSeriesMeta(data: SeriesData, ctx: LabelContext) {
  return useMemo(() => {
    const formats: Record<string, MetricFormat> = {};
    const labels: Record<string, string> = {};
    for (const m of data.metrics) {
      formats[m] = metricFormat(ctx, m);
      labels[m] = metricLabel(ctx, m);
    }
    const primaryFormat = formats[data.metrics[0]] ?? 'number';
    const secondary = data.metrics.filter((m) => formats[m] !== primaryFormat);
    return { formats, labels, primaryFormat, secondary, secondaryFormat: secondary[0] ? formats[secondary[0]] : null };
  }, [data, ctx]);
}

function truncate(s: string, n = 14) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function NoRows() {
  return <EmptyState icon="filter_alt_off" title="No data for the current filters" description="Adjust or reset the filters to see results." />;
}

/** AREA / LINE: time or ordered series; dual axis when metrics have different formats. */
function TrendChart({ widget, data, ctx, height = 288 }: ChartProps) {
  const { formats, labels, primaryFormat, secondary, secondaryFormat } = useSeriesMeta(data, ctx);
  const dim = data.dimension;
  const Chart = widget.type === 'LINE' ? LineChart : AreaChart;
  const m0 = data.metrics[0];
  const vals = data.rows.map((r) => Number(r[m0] ?? 0));
  const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  const peakIdx = vals.length ? vals.indexOf(Math.max(...vals)) : -1;
  return (
    <WidgetFrame
      title={widget.title}
      subtitle={widget.config?.subtitle}
      actions={<Legend items={data.metrics.map((m, i) => ({ label: labels[m], color: PALETTE[i % PALETTE.length], line: widget.type === 'LINE' || secondary.includes(m) }))} />}
      footer={
        data.rows.length > 0 && (
          <>
            <span className="flex items-center gap-1">
              <Icon name="trending_up" className="text-body-md text-secondary" />
              Avg {labels[m0]} per {isMonthDimension(dim) ? 'month' : dimensionLabel(ctx, dim).toLowerCase()}: <strong className="font-semibold text-on-surface">{fmtValue(avg, formats[m0])}</strong>
              {peakIdx >= 0 && (
                <span className="ml-space-sm">
                  • Peak <strong className="font-semibold text-on-surface">{fmtDimValue(dim, data.rows[peakIdx][dim])}</strong>
                </span>
              )}
            </span>
            <SourceTag source={data.source} />
          </>
        )
      }
    >
      {data.rows.length === 0 ? (
        <NoRows />
      ) : (
        <div style={{ height }} className="w-full" role="img" aria-label={`${widget.title} chart`}>
          <ResponsiveContainer width="100%" height="100%">
            <Chart data={data.rows} margin={{ top: 8, right: secondary.length ? 8 : 16, bottom: 0, left: 0 }}>
              <defs>
                {data.metrics.map((m, i) => (
                  <linearGradient key={m} id={`grad-${widget.key}-${i}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={PALETTE[i % PALETTE.length]} stopOpacity={0.25} />
                    <stop offset="100%" stopColor={PALETTE[i % PALETTE.length]} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke="#dde9ff" strokeDasharray="4 4" vertical={false} />
              <XAxis dataKey={dim} tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: '#e6eeff' }} tickFormatter={(v) => truncate(fmtDimValue(dim, v), 10)} minTickGap={16} />
              <YAxis yAxisId="l" tick={AXIS_TICK} tickLine={false} axisLine={false} width={56} tickFormatter={(v: number) => fmtAxis(v, primaryFormat)} />
              {secondaryFormat && <YAxis yAxisId="r" orientation="right" tick={{ ...AXIS_TICK, fill: '#006a61' }} tickLine={false} axisLine={false} width={44} tickFormatter={(v: number) => fmtAxis(v, secondaryFormat)} />}
              <Tooltip content={<ChartTooltip dimension={dim} formats={formats} labels={labels} />} />
              {data.metrics.map((m, i) => {
                const color = PALETTE[i % PALETTE.length];
                const axis = secondary.includes(m) ? 'r' : 'l';
                return widget.type === 'LINE' ? (
                  <Line key={m} yAxisId={axis} type="monotone" dataKey={m} stroke={color} strokeWidth={2.5} dot={{ r: 3, strokeWidth: 2, fill: '#86f2e4' }} activeDot={{ r: 5 }} />
                ) : (
                  <Area key={m} yAxisId={axis} type="monotone" dataKey={m} stroke={color} strokeWidth={2.5} fill={`url(#grad-${widget.key}-${i})`} activeDot={{ r: 5 }} />
                );
              })}
            </Chart>
          </ResponsiveContainer>
        </div>
      )}
    </WidgetFrame>
  );
}

/** BAR: grouped vertical columns per category. */
function GroupedBarChart({ widget, data, ctx, onDrill, drillFields, selected, height = 256 }: ChartProps) {
  const { formats, labels, primaryFormat, secondary, secondaryFormat } = useSeriesMeta(data, ctx);
  const dim = data.dimension;
  const field = drillField(dim);
  const canDrill = !!field && !!onDrill && !!drillFields?.includes(field);
  const sel = field ? selected?.[field] ?? [] : [];
  const m0 = data.metrics[0];
  const top = data.rows[0];
  return (
    <WidgetFrame
      title={widget.title}
      subtitle={widget.config?.subtitle}
      actions={<Legend items={data.metrics.map((m, i) => ({ label: labels[m], color: PALETTE[i % PALETTE.length] }))} />}
      footer={
        data.rows.length > 0 && (
          <>
            <span>
              Top {dimensionLabel(ctx, dim)}:{' '}
              <strong className="font-semibold text-secondary">
                {fmtDimValue(dim, top?.[dim])} ({fmtValue(top?.[m0] as number, formats[m0])})
              </strong>
              {canDrill && <span className="ml-space-sm text-outline">• Click a bar to filter</span>}
            </span>
            <SourceTag source={data.source} />
          </>
        )
      }
    >
      {data.rows.length === 0 ? (
        <NoRows />
      ) : (
        <div style={{ height }} className="w-full" role="img" aria-label={`${widget.title} chart`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data.rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={4}>
              <CartesianGrid stroke="#dde9ff" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey={dim} tick={{ ...AXIS_TICK, fill: '#0d1c2f', fontSize: 11 }} tickLine={false} axisLine={{ stroke: '#e6eeff' }} interval={0} tickFormatter={(v) => truncate(fmtDimValue(dim, v), data.rows.length > 6 ? 9 : 14)} />
              <YAxis yAxisId="l" tick={AXIS_TICK} tickLine={false} axisLine={false} width={56} tickFormatter={(v: number) => fmtAxis(v, primaryFormat)} />
              {secondaryFormat && <YAxis yAxisId="r" orientation="right" tick={{ ...AXIS_TICK, fill: '#006a61' }} tickLine={false} axisLine={false} width={44} tickFormatter={(v: number) => fmtAxis(v, secondaryFormat)} />}
              <Tooltip cursor={{ fill: '#eff4ff' }} content={<ChartTooltip dimension={dim} formats={formats} labels={labels} />} />
              {data.metrics.map((m, i) => (
                <Bar
                  key={m}
                  yAxisId={secondary.includes(m) ? 'r' : 'l'}
                  dataKey={m}
                  fill={PALETTE[i % PALETTE.length]}
                  radius={[3, 3, 0, 0]}
                  maxBarSize={34}
                  cursor={canDrill ? 'pointer' : undefined}
                  onClick={(entry: unknown) => {
                    const p = (entry as { payload?: Record<string, unknown> }).payload;
                    if (canDrill && p) onDrill!(field!, String(p[dim]));
                  }}
                >
                  {data.rows.map((r) => (
                    <Cell key={String(r[dim])} fillOpacity={sel.length && !sel.includes(String(r[dim])) ? 0.35 : 1} />
                  ))}
                </Bar>
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </WidgetFrame>
  );
}

const HBAR_CLASSES = ['bg-primary', 'bg-primary/85', 'bg-primary/70', 'bg-primary/55', 'bg-secondary', 'bg-tertiary-container'];

/** HBAR: ranked horizontal bars (Stitch "Retailer Performance Benchmark"); 2nd metric shown as a secondary label. */
function HorizontalBarChart({ widget, data, ctx, onDrill, drillFields, selected }: ChartProps) {
  const { formats, labels } = useSeriesMeta(data, ctx);
  const dim = data.dimension;
  const field = drillField(dim);
  const canDrill = !!field && !!onDrill && !!drillFields?.includes(field);
  const sel = field ? selected?.[field] ?? [] : [];
  const [m0, m1] = data.metrics;
  const max = Math.max(0, ...data.rows.map((r) => Number(r[m0] ?? 0)));
  const total = data.rows.reduce((a, r) => a + Number(r[m0] ?? 0), 0);
  return (
    <WidgetFrame
      title={widget.title}
      subtitle={widget.config?.subtitle}
      actions={<span className="font-code-mono text-label-sm text-outline">Ranked by {labels[m0]}</span>}
      footer={
        data.rows.length > 0 && (
          <>
            <span>
              Leader share: <strong className="text-on-surface">{total ? fmtPercent(Number(data.rows[0][m0] ?? 0) / total) : '—'}</strong> of shown {labels[m0].toLowerCase()}
              {canDrill && <span className="ml-space-sm">• Click a row to filter</span>}
            </span>
            <SourceTag source={data.source} />
          </>
        )
      }
    >
      {data.rows.length === 0 ? (
        <NoRows />
      ) : (
        <ol className="mt-2 flex flex-col gap-4">
          {data.rows.map((r, i) => {
            const v = Number(r[m0] ?? 0);
            const name = fmtDimValue(dim, r[dim]);
            const isSel = sel.includes(String(r[dim]));
            const body: ReactNode = (
              <>
                <div className="flex justify-between gap-space-sm font-body-sm text-body-sm">
                  <span className="flex min-w-0 items-center gap-2 font-semibold text-on-surface">
                    <span className="w-5 shrink-0 font-code-mono text-outline">{String(i + 1).padStart(2, '0')}</span>
                    <span className="truncate">{name}</span>
                  </span>
                  <span className="shrink-0 font-code-mono font-semibold text-on-surface">
                    {fmtValue(v, formats[m0])}{' '}
                    {m1 && (
                      <span className="text-label-sm font-normal text-outline">
                        ({fmtValue(r[m1] as number, formats[m1])} {labels[m1].toLowerCase()})
                      </span>
                    )}
                  </span>
                </div>
                <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-container">
                  <div className={cx('h-full rounded-full', HBAR_CLASSES[i % HBAR_CLASSES.length], sel.length > 0 && !isSel && 'opacity-40')} style={{ width: `${max ? Math.max(1, (v / max) * 100) : 0}%` }} />
                </div>
              </>
            );
            return (
              <li key={String(r[dim])}>
                {canDrill ? (
                  <button type="button" onClick={() => onDrill!(field!, String(r[dim]))} className="flex w-full flex-col gap-1 rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary" aria-label={`Filter by ${name}`} aria-pressed={isSel}>
                    {body}
                  </button>
                ) : (
                  <div className="flex flex-col gap-1">{body}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </WidgetFrame>
  );
}

/** DONUT: share of total with center label + legend (Stitch "Revenue by Brand"). */
function DonutChart({ widget, data, ctx, onDrill, drillFields, selected }: ChartProps) {
  const { formats, labels } = useSeriesMeta(data, ctx);
  const dim = data.dimension;
  const m0 = data.metrics[0];
  const field = drillField(dim);
  const canDrill = !!field && !!onDrill && !!drillFields?.includes(field);
  const sel = field ? selected?.[field] ?? [] : [];
  const total = data.rows.reduce((a, r) => a + Math.max(0, Number(r[m0] ?? 0)), 0);
  const top = [...data.rows].sort((a, b) => Number(b[m0] ?? 0) - Number(a[m0] ?? 0))[0];
  return (
    <WidgetFrame title={widget.title} subtitle={widget.config?.subtitle ?? `${labels[m0]} by ${dimensionLabel(ctx, dim)}`} footer={data.rows.length > 0 && <SourceTag source={data.source} />}>
      {data.rows.length === 0 || total === 0 ? (
        <NoRows />
      ) : (
        <>
          <div className="relative mx-auto my-4 flex h-48 w-48 items-center justify-center" role="img" aria-label={`${widget.title} donut chart`}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={data.rows}
                  dataKey={m0}
                  nameKey={dim}
                  innerRadius="66%"
                  outerRadius="96%"
                  startAngle={90}
                  endAngle={-270}
                  stroke="none"
                  isAnimationActive={false}
                  cursor={canDrill ? 'pointer' : undefined}
                  onClick={(entry: unknown) => {
                    const p = (entry as { payload?: Record<string, unknown> }).payload;
                    if (canDrill && p) onDrill!(field!, String(p[dim]));
                  }}
                >
                  {data.rows.map((r, i) => (
                    <Cell key={String(r[dim])} fill={PALETTE[i % PALETTE.length]} fillOpacity={sel.length && !sel.includes(String(r[dim])) ? 0.35 : 1} />
                  ))}
                </Pie>
                <Tooltip content={<ChartTooltip dimension={dim} formats={formats} labels={labels} />} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Top {dimensionLabel(ctx, dim)}</span>
              <span className="font-headline-md text-headline-md text-on-surface">{fmtPercent(Number(top?.[m0] ?? 0) / total, 0)}</span>
              <span className="max-w-[110px] truncate font-body-sm text-body-sm font-semibold text-primary">{fmtDimValue(dim, top?.[dim])}</span>
            </div>
          </div>
          <ul className="flex flex-col gap-2 pt-2 font-body-sm text-body-sm">
            {data.rows.map((r, i) => {
              const v = Number(r[m0] ?? 0);
              const name = fmtDimValue(dim, r[dim]);
              const inner = (
                <>
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: PALETTE[i % PALETTE.length] }} />
                    <span className="max-w-[160px] truncate font-medium text-on-surface">{name}</span>
                  </span>
                  <span className="font-code-mono font-semibold text-on-surface">
                    {fmtValue(v, formats[m0])} ({fmtPercent(v / total, 0)})
                  </span>
                </>
              );
              return (
                <li key={String(r[dim])}>
                  {canDrill ? (
                    <button type="button" onClick={() => onDrill!(field!, String(r[dim]))} aria-pressed={sel.includes(String(r[dim]))} aria-label={`Filter by ${name}`} className={cx('flex w-full items-center justify-between gap-space-sm rounded px-1 text-left hover:bg-surface-container-low focus:outline-none focus-visible:ring-2 focus-visible:ring-primary', sel.length > 0 && !sel.includes(String(r[dim])) && 'opacity-50')}>
                      {inner}
                    </button>
                  ) : (
                    <div className="flex items-center justify-between gap-space-sm px-1">{inner}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </WidgetFrame>
  );
}

/** Generic chart renderer chosen by widget.type. */
export function ChartWidget(props: ChartProps) {
  switch (props.widget.type) {
    case 'AREA':
    case 'LINE':
      return <TrendChart {...props} />;
    case 'BAR':
      return <GroupedBarChart {...props} />;
    case 'HBAR':
      return <HorizontalBarChart {...props} />;
    case 'DONUT':
      return <DonutChart {...props} />;
    default:
      return null;
  }
}
