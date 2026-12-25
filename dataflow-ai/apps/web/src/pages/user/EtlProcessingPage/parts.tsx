import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { EmptyState, ErrorState, Icon, Pagination, Skeleton } from '@/components/ui';

export interface EtlStep {
  id: string;
  stage: string;
  position: number;
  status: string;
  rowsIn: number | null;
  rowsOut: number | null;
  message: string | null;
  metrics: Record<string, unknown>;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface EtlJob {
  id: string;
  datasetId: string;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  currentStage: string | null;
  progress: number;
  attempt: number;
  retryOfId: string | null;
  cancelRequested: boolean;
  rowsTotal: number;
  rowsProcessed: number;
  rowsLoaded: number;
  rowsRejected: number;
  errorMessage: string | null;
  dashboardId: string | null;
  workerId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  steps: EtlStep[];
  dataset: {
    id: string;
    name: string;
    sheetName: string;
    classification: string | null;
    storageKind: string | null;
    rowCount: number;
    columnCount: number;
    qualityScore: number | null;
    status: string;
    file: { id: string; originalName: string; sizeBytes: number; extension: string };
  };
  version: { id: string; version: number; status: string; sourceRowCount: number; loadedRowCount: number; rejectedRowCount: number; appliedRules?: unknown[] } | null;
  pipeline: { key: string; name: string; stages: { key: string; label: string; weight: number; position: number }[] } | null;
}

export interface EtlHistoryItem {
  id: string;
  status: string;
  attempt: number;
  createdAt: string;
  finishedAt: string | null;
  rowsLoaded: number;
  rowsRejected: number;
}

export interface EtlLog {
  id: number | string;
  stage: string | null;
  level: 'debug' | 'info' | 'warn' | 'error' | string;
  message: string;
  context: unknown;
  createdAt: string;
}

export const ACTIVE = ['QUEUED', 'RUNNING'];

const LEVEL_CLS: Record<string, string> = {
  info: 'text-inverse-on-surface',
  debug: 'text-outline-variant',
  warn: 'text-amber-300',
  error: 'text-red-300 font-semibold',
};

function stamp(createdAt: string, base: string) {
  const s = Math.max(0, Math.floor((new Date(createdAt).getTime() - new Date(base).getTime()) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Incremental log stream: each poll asks only for ids after the last one we already have. */
export function useJobLogs(jobId: string, active: boolean, status: string | undefined) {
  const qc = useQueryClient();
  const key = ['etl', 'job', jobId, 'logs'];
  const q = useQuery({
    queryKey: key,
    queryFn: async () => {
      const prev = qc.getQueryData<EtlLog[]>(key) ?? [];
      const after = prev.length ? Number(prev[prev.length - 1].id) : undefined;
      const r = await api<{ items: EtlLog[] }>(`/etl/jobs/${jobId}/logs`, { query: { after } });
      if (!r.items.length) return prev;
      const seen = new Set(prev.map((l) => String(l.id)));
      return [...prev, ...r.items.filter((l) => !seen.has(String(l.id)))];
    },
    enabled: Boolean(jobId),
    refetchInterval: active ? 1000 : false,
    staleTime: Infinity,
  });
  // one final fetch when the job leaves the active state, so the closing lines are not missed
  const prevStatus = useRef(status);
  useEffect(() => {
    if (prevStatus.current && status && prevStatus.current !== status) q.refetch();
    prevStatus.current = status;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  return q;
}

export function LogConsole({ logs, isError, error, onRetry, baseTime, status, loading }: { logs: EtlLog[]; isError: boolean; error: unknown; onRetry: () => void; baseTime: string; status: string; loading: boolean }) {
  const [autoScroll, setAutoScroll] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  const active = ACTIVE.includes(status);
  useEffect(() => {
    if (autoScroll && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [logs.length, autoScroll]);
  const warnCount = logs.filter((l) => l.level === 'warn').length;
  const errCount = logs.filter((l) => l.level === 'error').length;

  const downloadRaw = () => {
    const text = logs.map((l) => `${l.createdAt}\t${l.level.toUpperCase()}\t${l.stage ?? '-'}\t${l.message}${l.context ? `\t${JSON.stringify(l.context)}` : ''}`).join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `etl-job-log.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="flex flex-col overflow-hidden rounded-xl bg-inverse-surface shadow-md lg:col-span-7" aria-labelledby="log-title">
      <div className="flex flex-wrap items-center justify-between gap-space-sm border-b border-surface-variant/10 bg-inverse-surface px-space-lg py-space-md">
        <div className="flex items-center gap-space-sm">
          <div className="flex gap-1.5" aria-hidden>
            <span className="h-3 w-3 rounded-full bg-error" />
            <span className="h-3 w-3 rounded-full bg-secondary-fixed" />
            <span className="h-3 w-3 rounded-full bg-secondary" />
          </div>
          <div className="mx-1 h-4 w-px bg-surface-variant/20" />
          <h2 id="log-title" className="font-code-mono text-label-sm font-semibold tracking-wide text-inverse-on-surface">
            Pipeline Execution Log
          </h2>
          <span className={cx('rounded-full bg-surface-variant/20 px-2 py-0.5 font-code-mono text-label-sm', active ? 'text-secondary-fixed' : 'text-outline-variant')}>{active ? 'Live' : 'Finished'}</span>
        </div>
        <div className="flex items-center gap-space-sm text-outline-variant">
          <label className="flex cursor-pointer select-none items-center gap-1.5 font-label-sm text-label-sm hover:text-inverse-on-surface">
            <input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} className="h-3.5 w-3.5 rounded accent-primary" />
            <span>Auto-scroll</span>
          </label>
          <button type="button" onClick={downloadRaw} disabled={!logs.length} className="flex items-center gap-1 rounded p-1 text-label-sm transition-colors hover:bg-surface-variant/15 hover:text-inverse-on-surface disabled:opacity-40">
            <Icon name="download" className="text-body-md" />
            <span>Raw</span>
          </button>
        </div>
      </div>
      <div ref={ref} className="flex h-[380px] flex-col gap-space-sm overflow-y-auto p-space-lg font-code-mono text-code-mono text-inverse-on-surface/90" role="log" aria-live="polite" aria-label="ETL log output">
        {isError && (
          <div className="rounded bg-error/20 p-space-sm text-red-200">
            Could not load logs.{' '}
            <button type="button" className="underline" onClick={onRetry}>
              Retry
            </button>
            <span className="sr-only">{String(error)}</span>
          </div>
        )}
        {loading && !logs.length && <span className="text-outline-variant">Loading log stream…</span>}
        {!loading && !logs.length && !isError && <span className="text-outline-variant">No log lines yet.</span>}
        {logs.map((l) => (
          <div key={String(l.id)} className={cx('flex items-start gap-space-md', l.level === 'error' && 'rounded bg-error/15 p-2')}>
            <span className="shrink-0 select-none text-outline-variant">[{stamp(l.createdAt, baseTime)}]</span>
            <div className="flex min-w-0 flex-col">
              <span className={cx(LEVEL_CLS[l.level] ?? 'text-inverse-on-surface')}>
                {l.stage && <span className="mr-1.5 rounded bg-secondary-container/20 px-1.5 py-0.5 font-bold text-secondary-fixed">{l.stage}</span>}
                {l.level !== 'info' && <span className="mr-1 uppercase">{l.level}:</span>}
                {l.message}
              </span>
              {l.context !== null && l.context !== undefined && <span className="break-all text-label-sm text-outline-variant">{JSON.stringify(l.context).slice(0, 300)}</span>}
            </div>
          </div>
        ))}
        {active && (
          <div className="flex items-center gap-space-md italic text-outline-variant">
            <span className="h-2 w-2 animate-ping rounded-full bg-secondary-fixed" />
            <span>Polling worker log every second…</span>
          </div>
        )}
      </div>
      <div className="flex items-center justify-between bg-surface-variant/10 px-space-lg py-space-sm font-code-mono text-label-sm text-outline-variant">
        <div className="flex items-center gap-space-md">
          <span>{fmtInt(logs.length)} lines</span>
          <span className={warnCount ? 'text-amber-300' : ''}>{warnCount} warnings</span>
          <span className={errCount ? 'text-red-300' : ''}>{errCount} errors</span>
        </div>
        <span className={status === 'FAILED' ? 'text-red-300' : status === 'SUCCEEDED' ? 'text-secondary-fixed' : 'text-primary-fixed'}>Status: {status}</span>
      </div>
    </section>
  );
}

interface RejectedItem {
  id: number | string;
  rowNumber: number;
  stage: string;
  reason: string;
  rawData: Record<string, unknown>;
}

export function QuarantinePanel({ jobId, rowsRejected, active }: { jobId: string; rowsRejected: number; active: boolean }) {
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const q = useQuery({
    queryKey: ['etl', 'job', jobId, 'rejected', page, rowsRejected],
    queryFn: () => api<{ items: RejectedItem[]; total: number; page: number; pageSize: number; byStage: { stage: string; _count: number }[] }>(`/etl/jobs/${jobId}/rejected`, { query: { page, pageSize } }),
    refetchInterval: active ? 3000 : false,
    placeholderData: (p) => p,
  });
  const total = q.data?.total ?? rowsRejected;
  return (
    <section className="flex flex-col overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm" aria-labelledby="quarantine-title">
      <div className="flex flex-col justify-between gap-space-sm p-space-lg sm:flex-row sm:items-center">
        <div className="flex items-center gap-space-sm">
          <Icon name="block" className="text-body-lg text-error" />
          <div>
            <h2 id="quarantine-title" className="font-headline-sm text-headline-sm text-on-surface">
              Quarantined Rows
            </h2>
            <p className="font-body-sm text-body-sm text-on-surface-variant">Rows rejected by validation or transformation rules are kept here with their raw values; they are not loaded.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-space-xs">
          <span className={cx('rounded-full px-2.5 py-0.5 font-code-mono text-label-sm font-semibold', total ? 'bg-error-container text-on-error-container' : 'bg-secondary-fixed/40 text-on-secondary-fixed-variant')}>{fmtInt(total)} rejected</span>
          {q.data?.byStage.map((b) => (
            <span key={b.stage} className="rounded-full bg-surface-container px-2 py-0.5 font-code-mono text-label-sm text-on-surface-variant">
              {b.stage}: {fmtInt(b._count)}
            </span>
          ))}
        </div>
      </div>
      {q.isError ? (
        <div className="p-space-lg">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      ) : q.isLoading ? (
        <div className="p-space-lg">
          <Skeleton className="h-24" />
        </div>
      ) : !q.data?.items.length ? (
        <EmptyState icon="verified" title="No quarantined rows" description={active ? 'Rejections will appear here as the transform stage runs.' : 'Every processed row passed the accepted rules.'} />
      ) : (
        <>
          <div className="w-full overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="bg-surface-container-low font-label-sm text-label-sm uppercase tracking-wider text-outline">
                  <th scope="col" className="px-space-lg py-space-md">Row #</th>
                  <th scope="col" className="px-space-lg py-space-md">Stage</th>
                  <th scope="col" className="px-space-lg py-space-md">Reason</th>
                  <th scope="col" className="px-space-lg py-space-md">Raw Data Preview</th>
                </tr>
              </thead>
              <tbody className="font-body-sm text-body-sm text-on-surface">
                {q.data.items.map((r) => (
                  <tr key={String(r.id)} className="align-top hover:bg-surface-container-low/60">
                    <td className="px-space-lg py-3 font-code-mono text-code-mono font-bold">{r.rowNumber}</td>
                    <td className="px-space-lg py-3">
                      <span className="rounded bg-surface-container px-2 py-0.5 font-code-mono text-label-sm text-on-surface-variant">{r.stage}</span>
                    </td>
                    <td className="px-space-lg py-3 text-error">{r.reason}</td>
                    <td className="max-w-[520px] px-space-lg py-3">
                      <span className="block truncate font-code-mono text-label-sm text-on-surface-variant" title={JSON.stringify(r.rawData)}>
                        {Object.entries(r.rawData ?? {})
                          .map(([k, v]) => `${k}=${v === null ? 'null' : v === '' ? '""' : String(v)}`)
                          .join(' · ')}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-space-lg py-space-md">
            <Pagination page={page} pageSize={pageSize} total={q.data.total} onPage={setPage} label="rejected rows" />
          </div>
        </>
      )}
    </section>
  );
}
