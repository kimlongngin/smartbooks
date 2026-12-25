import { Link } from 'react-router-dom';
import { Icon } from '@/components/ui';
import { fmtDateTime, fmtInt, relativeTime } from '@/lib/format';
import type { DashboardResponse, WidgetResult } from '@/components/dashboard';

/**
 * Data lineage / provenance panel. Occupies the slot of the Stitch "AI Insights" banner — no AI provider is
 * configured, so it shows verifiable provenance instead: source file → ETL load → PostgreSQL objects → widgets.
 */
export function LineagePanel({ data, results, isAdmin, isOwner, onClose }: { data: DashboardResponse; results?: Record<string, WidgetResult>; isAdmin: boolean; isOwner: boolean; onClose: () => void }) {
  const d = data.dashboard;
  const job = data.latestJob;
  const sources = new Map<string, string[]>();
  for (const w of d.widgets) {
    const src = (results?.[w.key]?.data as { source?: string } | undefined)?.source;
    if (src) sources.set(src, [...(sources.get(src) ?? []), w.title]);
  }
  const recordsSource = d.dataset?.storageKind === 'sales_3nf' ? 'sales.v_sale_detail' : 'ds.dataset_rows';
  if (d.widgets.some((w) => w.type === 'TABLE')) sources.set(`${recordsSource} (records)`, d.widgets.filter((w) => w.type === 'TABLE').map((w) => w.title));
  return (
    <div className="relative overflow-hidden rounded-xl bg-gradient-to-r from-primary/10 via-secondary-container/20 to-surface-container-high p-space-lg shadow-sm">
      <div className="flex items-start justify-between gap-space-md">
        <div className="flex items-start gap-space-md">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-primary text-on-primary shadow-sm">
            <Icon name="account_tree" className="text-headline-sm" />
          </div>
          <div className="flex flex-col">
            <div className="flex flex-wrap items-center gap-space-sm">
              <span className="font-headline-sm text-headline-sm text-on-surface">Data Lineage &amp; Provenance</span>
              {d.dataset?.qualityScore !== null && d.dataset?.qualityScore !== undefined && (
                <span className="rounded-full bg-secondary px-2 py-0.5 font-label-sm text-label-sm text-on-secondary">Quality score {Math.round(d.dataset.qualityScore)}/100</span>
              )}
            </div>
            <p className="mt-0.5 font-body-sm text-body-sm text-on-surface-variant">Every number on this page is queried live from PostgreSQL. Profiling and classification are deterministic and rule-based.</p>
          </div>
        </div>
        <div className="flex items-center gap-space-sm">
          {isAdmin && d.dataset && (
            <Link to={`/admin/catalog?datasetId=${d.dataset.id}`} className="font-label-md text-label-md text-primary hover:underline">
              Open in Data Catalog
            </Link>
          )}
          {(isOwner || isAdmin) && job && (
            <Link to={`/app/etl/${job.id}`} className="font-label-md text-label-md text-primary hover:underline">
              View ETL job
            </Link>
          )}
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-outline transition-colors hover:bg-surface-container-highest hover:text-on-surface" aria-label="Hide lineage panel">
            <Icon name="close" className="text-body-md" />
          </button>
        </div>
      </div>
      <div className="mt-space-md grid grid-cols-1 gap-space-md md:grid-cols-3">
        <div className="flex flex-col justify-between rounded-xl bg-surface-container-lowest/80 p-space-md shadow-sm backdrop-blur-md">
          <div className="mb-1 flex items-center gap-space-xs font-label-md text-label-md font-semibold text-primary">
            <Icon name="description" className="text-body-md" />
            <span>Source dataset</span>
          </div>
          <p className="font-body-sm text-body-sm text-on-surface">
            <strong className="font-semibold">{d.dataset?.name ?? '—'}</strong> from <span className="font-code-mono">{d.dataset?.file?.originalName ?? 'unknown file'}</span>
          </p>
          <div className="mt-2 flex items-center justify-between font-code-mono text-label-sm text-outline">
            <span>Classification: {d.dataset?.classification ?? '—'}</span>
            <span>{fmtInt(d.dataset?.rowCount)} source rows</span>
          </div>
        </div>
        <div className="flex flex-col justify-between rounded-xl bg-surface-container-lowest/80 p-space-md shadow-sm backdrop-blur-md">
          <div className="mb-1 flex items-center gap-space-xs font-label-md text-label-md font-semibold text-secondary">
            <Icon name="published_with_changes" className="text-body-md" />
            <span>Last successful ETL load</span>
          </div>
          {job ? (
            <p className="font-body-sm text-body-sm text-on-surface">
              Finished <strong className="font-semibold" title={fmtDateTime(job.finishedAt)}>{relativeTime(job.finishedAt)}</strong>:{' '}
              <span className="font-semibold text-secondary">{fmtInt(job.rowsLoaded)} rows loaded</span>, <span className={job.rowsRejected ? 'font-semibold text-error' : ''}>{fmtInt(job.rowsRejected)} quarantined</span>.
            </p>
          ) : (
            <p className="font-body-sm text-body-sm text-on-surface">No successful ETL run recorded for this dataset.</p>
          )}
          <div className="mt-2 text-right font-code-mono text-label-sm text-outline">{job ? fmtDateTime(job.finishedAt) : '—'}</div>
        </div>
        <div className="flex flex-col justify-between rounded-xl bg-surface-container-lowest/80 p-space-md shadow-sm backdrop-blur-md">
          <div className="mb-1 flex items-center gap-space-xs font-label-md text-label-md font-semibold text-on-tertiary-fixed-variant">
            <Icon name="dashboard_customize" className="text-body-md" />
            <span>Template &amp; query path</span>
          </div>
          <p className="font-body-sm text-body-sm text-on-surface">
            {d.template ? (
              <>
                <strong className="font-semibold">{d.template.name}</strong> v{d.templateVersion?.version ?? '?'}
              </>
            ) : (
              'Custom layout (no template)'
            )}
            {d.isAutoGenerated ? ' • auto-generated' : ''}
          </p>
          <ul className="mt-2 flex flex-col gap-0.5 font-code-mono text-label-sm text-outline">
            {[...sources.entries()].map(([src, ws]) => (
              <li key={src} className="truncate" title={`Used by: ${ws.join(', ')}`}>
                {src} <span className="text-outline-variant">· {ws.length} widget{ws.length === 1 ? '' : 's'}</span>
              </li>
            ))}
            {sources.size === 0 && <li>Waiting for query results…</li>}
          </ul>
        </div>
      </div>
    </div>
  );
}
