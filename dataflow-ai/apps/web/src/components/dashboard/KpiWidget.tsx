import { Icon } from '@/components/ui';
import { cx, fmtDate } from '@/lib/format';
import { fmtValue, metricFormat, metricLabel, type LabelContext } from './labels';
import type { DashboardWidget, KpiData } from './types';
import { WidgetError } from './WidgetFrame';

const ICON_BY_FORMAT: Record<string, string> = { currency: 'payments', percent: 'percent', integer: 'tag', number: 'functions' };
const ICON_COLORS = ['text-primary', 'text-secondary', 'text-tertiary', 'text-surface-tint', 'text-primary', 'text-secondary'];

/** KPI card — Stitch executive dashboard KPI row. Value, real delta vs previous period (hidden when unavailable). */
export function KpiWidget({ widget, data, ctx, index = 0 }: { widget: DashboardWidget; data: KpiData; ctx: LabelContext; index?: number }) {
  const metric = widget.binding?.query.metrics[0] ?? widget.config?.metric ?? Object.keys(data.values)[0];
  if (!metric) return <WidgetError title={widget.title} error="KPI binding has no metric" />;
  const format = metricFormat(ctx, metric, widget.config?.format);
  const value = data.values[metric];
  const prev = data.previous?.[metric] ?? null;
  const delta = data.deltaPct?.[metric] ?? null;
  const icon = widget.config?.icon ?? ICON_BY_FORMAT[format] ?? 'monitoring';
  // Percent metrics: show the change in percentage points (Stitch "+2.1pp"); others: relative change.
  const isPct = format === 'percent';
  const change = isPct && value !== null && prev !== null ? (value - prev) * 100 : delta !== null ? delta * 100 : null;
  const up = change !== null && change >= 0;
  const prevTip = data.previousPeriod
    ? `Previous period ${fmtDate(data.previousPeriod.from)} – ${fmtDate(data.previousPeriod.to)}: ${fmtValue(prev, format)}`
    : 'No comparable previous period in the data';
  return (
    <article className="flex h-full flex-col justify-between rounded-xl bg-surface-container-lowest p-space-md shadow-sm transition-shadow hover:shadow-md">
      <div className="flex items-center justify-between gap-space-sm">
        <h3 className="truncate font-label-md text-label-md uppercase tracking-wider text-outline" title={metricLabel(ctx, metric)}>
          {widget.title}
        </h3>
        <Icon name={icon} className={cx('text-body-lg', ICON_COLORS[index % ICON_COLORS.length])} />
      </div>
      <div className="mt-space-sm">
        <div className="truncate font-metric-display text-metric-display text-on-surface" title={String(value ?? '')}>
          {fmtValue(value, format)}
        </div>
        <div className="mt-1 flex items-center justify-between gap-space-sm">
          {change !== null ? (
            <span
              className={cx(
                'inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-label-sm font-semibold',
                up ? 'bg-secondary-fixed/40 text-on-secondary-fixed' : 'bg-error-container text-on-error-container',
              )}
              title={prevTip}
            >
              <Icon name={up ? 'arrow_drop_up' : 'arrow_drop_down'} className="text-label-sm" />
              {`${up ? '+' : ''}${change.toFixed(1)}${isPct ? 'pp' : '%'}`}
            </span>
          ) : (
            <span className="font-body-sm text-body-sm text-outline" title={prevTip}>
              No prior-period data
            </span>
          )}
          {change !== null && (
            <span className="font-body-sm text-body-sm text-outline" title={prevTip}>
              vs prev. period
            </span>
          )}
        </div>
      </div>
      {isPct && value !== null ? (
        <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-surface-container-high" role="presentation">
          <div className="h-full rounded-full bg-secondary" style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
        </div>
      ) : (
        <div className="mt-3 flex items-center justify-between font-code-mono text-label-sm text-outline">
          <span>{data.period.from ? `${fmtDate(data.period.from)} – ${fmtDate(data.period.to)}` : 'All records'}</span>
        </div>
      )}
    </article>
  );
}
