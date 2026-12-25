import { EmptyState } from '@/components/ui';
import { cx, fmtInt, fmtPercent } from '@/lib/format';
import type { DashboardWidget, QualityData } from './types';
import { SourceTag, WidgetFrame } from './WidgetFrame';

function Bar({ value, tone }: { value: number; tone: 'primary' | 'secondary' }) {
  const pct = Math.max(0, Math.min(1, value));
  const color = pct < 0.9 ? 'bg-warning' : tone === 'primary' ? 'bg-primary' : 'bg-secondary';
  return (
    <div className="flex items-center gap-space-sm">
      <div className="h-2 w-full min-w-[80px] overflow-hidden rounded-full bg-surface-container-high" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}>
        <div className={cx('h-full rounded-full', color)} style={{ width: `${pct * 100}%` }} />
      </div>
      <span className="w-14 shrink-0 text-right font-code-mono text-label-sm text-on-surface">{fmtPercent(pct, 1)}</span>
    </div>
  );
}

/** Per-column completeness / validity from deterministic profiling metadata. */
export function QualityWidget({ widget, data }: { widget: DashboardWidget; data: QualityData }) {
  const m = data.metrics;
  return (
    <WidgetFrame
      title={widget.title}
      subtitle={widget.config?.subtitle ?? 'Completeness & validity from automated profiling'}
      actions={
        m?.score !== undefined && (
          <span className="rounded-full bg-secondary-fixed/40 px-2 py-0.5 font-code-mono text-label-sm font-semibold text-on-secondary-fixed">Quality score {Math.round(m.score)}/100</span>
        )
      }
      footer={
        <>
          {m && (
            <span className="font-code-mono text-label-sm">
              Completeness {fmtPercent(m.completeness ?? null)} • Validity {fmtPercent(m.validity ?? null)} • Uniqueness {fmtPercent(m.uniqueness ?? null)} • Consistency {fmtPercent(m.consistency ?? null)}
            </span>
          )}
          <SourceTag source={data.source} />
        </>
      }
    >
      {data.rows.length === 0 ? (
        <EmptyState icon="rule" title="No profiling metadata" />
      ) : (
        <div className="w-full overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="bg-surface-container-low/70 font-label-sm text-label-sm uppercase tracking-wider text-outline">
                <th scope="col" className="px-space-md py-2 font-semibold">Column</th>
                <th scope="col" className="px-space-md py-2 font-semibold">Type</th>
                <th scope="col" className="px-space-md py-2 font-semibold">Completeness</th>
                <th scope="col" className="px-space-md py-2 font-semibold">Validity</th>
                <th scope="col" className="px-space-md py-2 text-right font-semibold">Nulls</th>
                <th scope="col" className="px-space-md py-2 text-right font-semibold">Invalid</th>
                <th scope="col" className="px-space-md py-2 text-right font-semibold">Distinct</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-container font-body-sm text-body-sm text-on-surface">
              {data.rows.map((r) => (
                <tr key={r.column} className="hover:bg-surface-container-low/50">
                  <td className="whitespace-nowrap px-space-md py-2 font-semibold">{r.column}</td>
                  <td className="px-space-md py-2">
                    <span className="rounded bg-surface-container px-1.5 py-0.5 font-code-mono text-label-sm text-on-surface-variant">{r.type}</span>
                  </td>
                  <td className="px-space-md py-2">
                    <Bar value={r.completeness} tone="primary" />
                  </td>
                  <td className="px-space-md py-2">
                    <Bar value={r.validity} tone="secondary" />
                  </td>
                  <td className="px-space-md py-2 text-right font-code-mono">{fmtInt(r.nullCount)}</td>
                  <td className={cx('px-space-md py-2 text-right font-code-mono', r.invalidCount > 0 && 'font-semibold text-error')}>{fmtInt(r.invalidCount)}</td>
                  <td className="px-space-md py-2 text-right font-code-mono">{fmtInt(r.distinctCount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </WidgetFrame>
  );
}
