import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { AdminShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { Button, EmptyState, ErrorState, Icon, Pagination, Skeleton, Spinner, StatusPill, UnavailableButton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, durationBetween, fmtDateTime, fmtDuration, fmtInt, fmtPercent, relativeTime } from '@/lib/format';
import { toast } from '@/stores';
import { downloadText, shortId, toCsv, type HealthInfo } from './AdminOverviewPage/types';
import { PipelineDag, type NodeState, type StageNodeData } from './PipelineMonitorPage/PipelineDag';
import { ACTIVE, STAGES, stageLabel, type JobDetail, type JobListItem, type JobStep, type LogItem, type PipelineStats, type RejectedRow } from './PipelineMonitorPage/types';

const KILL_REASON = 'Disabled: requires a dedicated security and authorization design';
const PAGE_SIZE = 10;

const storageLabel = (k: string | null | undefined) => (k === 'sales_3nf' ? 'sales schema · 3NF tables' : k === 'generic' ? 'generic row store (JSONB)' : k ?? '—');

export default function PipelineMonitorPage() {
  const { jobId } = useParams();
  const [sp, setSp] = useSearchParams();
  const loc = useLocation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const status = sp.get('status') ?? '';
  const qParam = sp.get('q') ?? '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const [stageSel, setStageSel] = useState<string | null>(null);
  const [tab, setTab] = useState<'inspector' | 'rules' | 'quarantine'>('inspector');

  const setParam = (patch: Record<string, string | null>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
    setSp(n, { replace: true });
  };
  const openJob = (id: string | null) => nav(`/admin/pipelines${id ? `/${id}` : ''}${loc.search}`);

  const health = useQuery({ queryKey: ['admin', 'health'], queryFn: () => api<HealthInfo>('/admin/health'), refetchInterval: 15000 });
  const pipeline = useQuery({ queryKey: ['admin', 'pipeline'], queryFn: () => api<PipelineStats>('/admin/pipeline'), refetchInterval: 15000 });
  const jobs = useQuery({
    queryKey: ['etl', 'jobs', 'all', status, qParam, page],
    queryFn: () => api<{ items: JobListItem[]; total: number; page: number; pageSize: number }>('/etl/jobs', { query: { scope: 'all', status, q: qParam, page, pageSize: PAGE_SIZE } }),
    refetchInterval: (q) => (q.state.data?.items.some((j) => ACTIVE.includes(j.status)) ? 3000 : 15000),
    placeholderData: (p) => p,
  });
  const job = useQuery({
    queryKey: ['etl', 'job', jobId],
    queryFn: () => api<JobDetail>(`/etl/jobs/${jobId}`),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data && ACTIVE.includes(q.state.data.job.status) ? 1500 : false),
  });
  const j = jobId ? job.data?.job : undefined;
  const running = !!j && ACTIVE.includes(j.status);

  // Reset the selected stage when switching jobs; preselect the failed step.
  const lastJob = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!j || lastJob.current === j.id) return;
    lastJob.current = j.id;
    const failed = j.steps.find((s) => s.status === 'FAILED');
    setStageSel(failed?.stage ?? null);
    if (failed) setTab('inspector');
  }, [j]);
  useEffect(() => {
    if (!jobId) {
      lastJob.current = undefined;
      setStageSel(null);
    }
  }, [jobId]);

  const retry = useMutation({
    mutationFn: (id: string) => api<{ job: { id: string } }>(`/etl/jobs/${id}/retry`, { method: 'POST' }),
    onSuccess: (r) => {
      toast.success(`Re-run queued as job ${shortId(r.job.id)}`);
      void qc.invalidateQueries({ queryKey: ['etl'] });
      void qc.invalidateQueries({ queryKey: ['admin'] });
      openJob(r.job.id);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api<{ status: string }>(`/etl/jobs/${id}/cancel`, { method: 'POST' }),
    onSuccess: (r) => {
      toast.success(r.status === 'CANCELLED' ? 'Job cancelled' : 'Cancellation requested; the worker stops before the load commit');
      void qc.invalidateQueries({ queryKey: ['etl'] });
      void qc.invalidateQueries({ queryKey: ['admin'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  // ── DAG node model ──
  const nodes: StageNodeData[] = useMemo(() => {
    if (j) {
      return STAGES.map((s, i) => {
        const st = j.steps.find((x) => x.stage === s.key);
        const state = (st?.status === 'SUCCEEDED' || st?.status === 'FAILED' || st?.status === 'RUNNING' || st?.status === 'SKIPPED' || st?.status === 'CANCELLED' ? st.status : 'PENDING') as NodeState;
        const dur = st?.startedAt ? durationBetween(st.startedAt, st.finishedAt) : null;
        const badge = state === 'SUCCEEDED' ? `Done ${fmtDuration(dur)}` : state === 'RUNNING' ? `Running ${fmtDuration(dur)}` : state === 'FAILED' ? `Failed (attempt ${j.attempt})` : state === 'PENDING' && j.status === 'FAILED' ? 'Blocked' : state;
        const rows = st?.rowsOut ?? st?.rowsIn;
        const line1 = rows !== null && rows !== undefined ? `${fmtInt(st?.rowsIn ?? null)} → ${fmtInt(st?.rowsOut ?? null)} rows` : s.key === 'UPLOAD' && st?.metrics && typeof st.metrics === 'object' && 'bytes' in st.metrics ? `${fmtInt(Number((st.metrics as { bytes: number }).bytes))} bytes` : s.detail;
        const line2 = st?.status === 'FAILED' ? j.errorMessage ?? st.message ?? 'Failed' : st?.message ?? s.detail;
        return { index: i, stageKey: s.key, label: s.label, icon: s.icon, state, badge, line1, line2, selected: stageSel === s.key };
      });
    }
    return STAGES.map((s, i) => {
      const agg = pipeline.data?.stages.find((x) => x.stage === s.key);
      const c = agg?.counts ?? {};
      const okN = c.SUCCEEDED ?? 0;
      const failN = c.FAILED ?? 0;
      const runN = c.RUNNING ?? 0;
      const total = Object.values(c).reduce((a, b) => a + b, 0);
      const state: NodeState = runN > 0 ? 'RUNNING' : failN > 0 ? 'AGG_WARN' : okN > 0 ? 'AGG_OK' : 'AGG_IDLE';
      return {
        index: i,
        stageKey: s.key,
        label: s.label,
        icon: s.icon,
        state,
        badge: total ? `✓ ${fmtInt(okN)} · ✗ ${fmtInt(failN)}${runN ? ` · ▶ ${runN}` : ''}` : 'No runs (30d)',
        line1: agg?.avgMs !== null && agg?.avgMs !== undefined ? `avg ${fmtDuration(agg.avgMs)}` : 'avg —',
        line2: agg?.rowsOut ? `${fmtInt(agg.rowsOut)} rows out (30d)` : s.detail,
        selected: stageSel === s.key,
      };
    });
  }, [j, pipeline.data, stageSel]);

  const dagSubtitle = j ? `Job #${shortId(j.id)}` : '30d aggregate';

  const pickStage = (s: string) => {
    setStageSel((cur) => (cur === s ? null : s));
    setTab('inspector');
  };

  return (
    <AdminShell section="ETL Pipeline Monitor">
      <div className="flex w-full flex-col">
        <Ribbon
          j={j}
          jobId={jobId}
          jobLoading={!!jobId && job.isLoading}
          recent={jobs.data?.items ?? []}
          pipelineName={pipeline.data?.definition?.name}
          onPick={openJob}
          onRetry={() => j && retry.mutate(j.id)}
          onCancel={() => j && cancel.mutate(j.id)}
          retrying={retry.isPending}
          cancelling={cancel.isPending}
        />
        {jobId && job.isError ? (
          <div className="px-space-xl py-space-md">
            <ErrorState error={job.error} onRetry={() => job.refetch()} title="Could not load this job" />
            <div className="mt-space-sm text-center">
              <Button variant="secondary" icon="arrow_back" onClick={() => openJob(null)}>
                Back to aggregate view
              </Button>
            </div>
          </div>
        ) : (
          <>
            <MetricRibbon j={j} jobLoading={!!jobId && job.isLoading} pipeline={pipeline.data} health={health.data} />
            <section className="px-space-xl pb-space-md">
              {pipeline.isError && !j ? (
                <ErrorState error={pipeline.error} onRetry={() => pipeline.refetch()} title="Could not load pipeline statistics" />
              ) : (pipeline.isLoading && !j) || (!!jobId && job.isLoading) ? (
                <Skeleton className="h-[300px] w-full" />
              ) : (
                <PipelineDag nodes={nodes} onSelect={pickStage} subtitle={dagSubtitle} latency={health.data?.db.latencyMs ?? undefined} />
              )}
            </section>
            <section className="grid grid-cols-1 gap-space-lg px-space-xl pb-space-md lg:grid-cols-12">
              <div className="flex flex-col gap-space-md lg:col-span-7">
                <Terminal j={j} running={running} stage={stageSel} onClearStage={() => setStageSel(null)} onInspectQuarantine={() => setTab('quarantine')} />
              </div>
              <div className="flex flex-col gap-space-md lg:col-span-5">
                <Inspector j={j} pipeline={pipeline.data} stage={stageSel} setStage={setStageSel} tab={tab} setTab={setTab} running={running} />
              </div>
            </section>
          </>
        )}
        <History
          q={jobs}
          status={status}
          qParam={qParam}
          page={page}
          selectedId={jobId}
          setParam={setParam}
          onOpen={openJob}
          onRetry={(id) => retry.mutate(id)}
          onCancel={(id) => cancel.mutate(id)}
          busy={retry.isPending || cancel.isPending}
        />
      </div>
    </AdminShell>
  );
}

// ───────────────────────── Ribbon ─────────────────────────

function Ribbon({
  j,
  jobId,
  jobLoading,
  recent,
  pipelineName,
  onPick,
  onRetry,
  onCancel,
  retrying,
  cancelling,
}: {
  j: JobDetail['job'] | undefined;
  jobId?: string;
  jobLoading: boolean;
  recent: JobListItem[];
  pipelineName?: string;
  onPick: (id: string | null) => void;
  onRetry: () => void;
  onCancel: () => void;
  retrying: boolean;
  cancelling: boolean;
}) {
  const [dumping, setDumping] = useState(false);
  const dumpLogs = async () => {
    setDumping(true);
    try {
      if (j) {
        const r = await api<{ items: LogItem[] }>(`/etl/jobs/${j.id}/logs`);
        downloadText(`etl-${j.id}.log`, r.items.map(logLine).join('\n') || '# no log lines');
      } else {
        const r = await api<{ items: LogItem[] }>('/admin/logs', { query: { source: 'etl', pageSize: 200 } });
        downloadText(`etl-recent-${new Date().toISOString().slice(0, 10)}.log`, [...r.items].reverse().map(logLine).join('\n') || '# no log lines');
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setDumping(false);
    }
  };
  const options = recent;
  const failedStep = j?.steps.find((s) => s.status === 'FAILED');
  return (
    <div className="px-space-xl pt-space-lg">
      <AdminHero
        icon="schema"
        title={jobId ? `Job #${shortId(jobId)}` : 'ETL Pipelines'}
        badge={
          jobLoading ? (
            <Skeleton className="h-6 w-28" />
          ) : j ? (
            <span
              className={cx(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold uppercase',
                j.status === 'FAILED' ? 'bg-rose-500/25 text-rose-200' : j.status === 'SUCCEEDED' ? 'bg-emerald-500/25 text-emerald-200' : 'bg-white/15 text-white',
              )}
            >
              <span className={cx('h-2 w-2 rounded-full', j.status === 'FAILED' ? 'bg-rose-400' : j.status === 'SUCCEEDED' ? 'bg-emerald-400' : 'animate-pulse bg-sky-300')} />
              {j.status === 'FAILED' ? stageLabel(failedStep?.stage ?? j.currentStage) : j.status}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-white/90">
              <span className="h-2 w-2 rounded-full bg-emerald-400" /> 30d
            </span>
          )
        }
        actions={
          <>
            <div className="relative inline-flex items-center">
              <label htmlFor="run-picker" className="sr-only">
                Select pipeline run
              </label>
              <select
                id="run-picker"
                value={jobId ?? ''}
                onChange={(e) => onPick(e.target.value || null)}
                className="h-9 max-w-[300px] cursor-pointer appearance-none rounded-full bg-white/15 pl-4 pr-8 text-xs font-semibold text-white ring-1 ring-white/20 focus:outline-none [&>option]:text-slate-900"
              >
                <option value="">{pipelineName ?? 'All runs'} (30d)</option>
                {jobId && !options.some((o) => o.id === jobId) && <option value={jobId}>#{shortId(jobId)}</option>}
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    #{shortId(o.id)} · {o.dataset?.name ?? 'dataset'} ({o.status.toLowerCase()})
                  </option>
                ))}
              </select>
              <Icon name="expand_more" className="pointer-events-none absolute right-2.5 text-[18px] text-white/80" />
            </div>

            <button
              type="button"
              disabled={!j || ACTIVE.includes(j.status) || retrying}
              onClick={onRetry}
              title={!j ? 'Select a job run first' : 'Re-run DAG'}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95 disabled:opacity-40"
            >
              {retrying ? <Spinner className="text-[15px]" /> : <Icon name="restart_alt" className="text-[17px]" />}
              Re-run
            </button>

            {j && ACTIVE.includes(j.status) && (
              <button
                type="button"
                disabled={cancelling || j.cancelRequested}
                onClick={onCancel}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-rose-500 px-4 text-xs font-bold text-white hover:bg-rose-600 disabled:opacity-50"
              >
                {cancelling ? <Spinner className="text-[15px] text-white" /> : <Icon name="cancel" className="text-[17px]" />}
                Cancel
              </button>
            )}

            <button
              type="button"
              onClick={dumpLogs}
              disabled={dumping}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-4 text-xs font-semibold text-white hover:bg-white/25 disabled:opacity-50"
            >
              {dumping ? <Spinner className="text-[15px] text-white" /> : <Icon name="download" className="text-[17px]" />}
              Logs
            </button>
          </>
        }
      />
    </div>
  );
}

function logLine(l: LogItem) {
  return `[${l.createdAt}] ${l.level.toUpperCase().padEnd(5)} [${l.stage ?? '-'}]${l.job?.id ? ` job=${l.job.id}` : ''} ${l.message}${l.context ? ` ${JSON.stringify(l.context)}` : ''}`;
}

// ───────────────────────── Metric ribbon ─────────────────────────

function Tile({ label, icon, iconBg = 'bg-primary-fixed text-primary', children }: { label: string; icon: string; iconBg?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
      <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', iconBg)}>
        <Icon name={icon} className="text-[20px]" />
      </span>
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-outline">{label}</div>
        <div className="mt-0.5 truncate">{children}</div>
      </div>
    </div>
  );
}

function MetricRibbon({ j, jobLoading, pipeline, health }: { j: JobDetail['job'] | undefined; jobLoading: boolean; pipeline?: PipelineStats; health?: HealthInfo }) {
  if (jobLoading || (!j && !pipeline)) {
    return (
      <section className="grid grid-cols-2 gap-3 px-space-xl py-space-md sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-20 rounded-2xl" />
        ))}
      </section>
    );
  }
  const pgVersion = health?.db.version ?? 'PostgreSQL';
  if (j) {
    const dur = durationBetween(j.startedAt, j.finishedAt);
    const total = j.rowsTotal ?? j.version?.sourceRowCount ?? null;
    const loaded = j.rowsLoaded ?? null;
    const worker = health?.workers.find((w) => w.workerId === j.workerId);
    return (
      <section className="grid grid-cols-2 gap-3 px-space-xl py-space-md sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="Duration" icon="timer" iconBg="bg-sky-100 text-sky-600">
          <div className="font-metric-display text-lg font-bold text-on-surface">{j.startedAt ? fmtDuration(dur) : '—'}</div>
        </Tile>
        <Tile label="Source" icon="table_rows" iconBg="bg-indigo-100 text-indigo-600">
          <div className="font-code-mono text-lg font-bold text-on-surface">{fmtInt(total)}</div>
        </Tile>
        <Tile label="Loaded" icon="verified" iconBg="bg-emerald-100 text-emerald-600">
          <div className="font-code-mono text-lg font-bold text-secondary">{fmtInt(loaded)}</div>
        </Tile>
        <Tile label="Quarantined" icon="gpp_maybe" iconBg="bg-rose-100 text-rose-600">
          <div className={cx('font-code-mono text-lg font-bold', (j.rowsRejected ?? 0) > 0 ? 'text-error' : 'text-on-surface')}>{fmtInt(j.rowsRejected ?? 0)}</div>
        </Tile>
        <Tile label="Worker" icon="dns" iconBg="bg-amber-100 text-amber-700">
          <div className="truncate font-code-mono text-sm font-bold text-on-surface">{worker?.host ?? '—'}</div>
        </Tile>
        <Tile label="Target" icon="database" iconBg="bg-violet-100 text-violet-600">
          <div className="truncate text-sm font-bold text-on-surface" title={pgVersion}>{pgVersion}</div>
        </Tile>
      </section>
    );
  }
  const p = pipeline!;
  const avgTotal = p.stages.reduce((a, s) => a + (s.avgMs ?? 0), 0);
  const upload = p.stages.find((s) => s.stage === 'UPLOAD');
  const runs = Object.values(upload?.counts ?? {}).reduce((a, b) => a + b, 0);
  const loadRows = p.stages.find((s) => s.stage === 'LOAD')?.rowsOut ?? 0;
  const rejected = p.rejectedByStage.reduce((a, r) => a + r._count, 0);
  return (
    <section className="grid grid-cols-2 gap-3 px-space-xl py-space-md sm:grid-cols-3 lg:grid-cols-6">
      <Tile label="Avg Time" icon="timer" iconBg="bg-sky-100 text-sky-600">
        <div className="font-metric-display text-lg font-bold text-on-surface">{avgTotal ? fmtDuration(avgTotal) : '—'}</div>
      </Tile>
      <Tile label="Runs" icon="table_rows" iconBg="bg-indigo-100 text-indigo-600">
        <div className="font-code-mono text-lg font-bold text-on-surface">{fmtInt(runs)}</div>
      </Tile>
      <Tile label="Loaded" icon="verified" iconBg="bg-emerald-100 text-emerald-600">
        <div className="font-code-mono text-lg font-bold text-secondary">{fmtInt(loadRows)}</div>
      </Tile>
      <Tile label="Quarantined" icon="gpp_maybe" iconBg="bg-rose-100 text-rose-600">
        <div className={cx('font-code-mono text-lg font-bold', rejected ? 'text-error' : 'text-on-surface')}>{fmtInt(rejected)}</div>
      </Tile>
      <Tile label="Queue" icon="dns" iconBg="bg-amber-100 text-amber-700">
        <div className="font-code-mono text-sm font-bold text-on-surface">{fmtInt(p.queue?.waiting ?? 0)} / {fmtInt(p.queue?.active ?? 0)}</div>
      </Tile>
      <Tile label="Target" icon="database" iconBg="bg-violet-100 text-violet-600">
        <div className="truncate text-sm font-bold text-on-surface">{pgVersion}</div>
      </Tile>
    </section>
  );
}

// ───────────────────────── Terminal ─────────────────────────

const LEVEL_CLS: Record<string, string> = {
  error: 'text-error-container bg-error/20 rounded border-l-2 border-error px-2 py-1 font-semibold',
  warn: 'text-secondary-fixed-dim',
  info: 'text-tertiary-fixed-dim',
  debug: 'text-outline-variant',
};

function Terminal({ j, running, stage, onClearStage, onInspectQuarantine }: { j: JobDetail['job'] | undefined; running: boolean; stage: string | null; onClearStage: () => void; onInspectQuarantine: () => void }) {
  const [autoScroll, setAutoScroll] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const box = useRef<HTMLDivElement>(null);
  const jobLogs = useQuery({
    queryKey: ['etl', 'job', j?.id, 'logs', stage ?? 'all'],
    queryFn: () => api<{ items: LogItem[] }>(`/etl/jobs/${j!.id}/logs`, { query: { stage: stage ?? undefined } }),
    enabled: !!j,
    refetchInterval: running ? 1500 : false,
  });
  const recent = useQuery({
    queryKey: ['admin', 'logs', 'etl', 'recent'],
    queryFn: () => api<{ items: LogItem[] }>('/admin/logs', { query: { source: 'etl', pageSize: 150 } }),
    enabled: !j,
    refetchInterval: 10000,
  });
  const q = j ? jobLogs : recent;
  const items = useMemo(() => {
    if (j) return jobLogs.data?.items ?? [];
    const r = [...(recent.data?.items ?? [])].reverse();
    return stage ? r.filter((l) => l.stage === stage) : r;
  }, [j, jobLogs.data, recent.data, stage]);
  const errors = items.filter((l) => l.level === 'error').length;
  const warns = items.filter((l) => l.level === 'warn').length;
  useEffect(() => {
    if (autoScroll && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [items, autoScroll]);
  const quarantined = j?.rowsRejected ?? 0;
  return (
    <div className="flex h-[520px] flex-col overflow-hidden rounded-xl bg-inverse-surface text-inverse-on-surface shadow-md">
      <div className="flex items-center justify-between gap-space-sm bg-on-background/40 px-space-md py-space-sm">
        <div className="flex min-w-0 items-center gap-space-sm">
          <div className="flex items-center gap-1.5" aria-hidden>
            <span className="h-2.5 w-2.5 rounded-full bg-error" />
            <span className="h-2.5 w-2.5 rounded-full bg-secondary-fixed" />
            <span className="h-2.5 w-2.5 rounded-full bg-secondary" />
          </div>
          <span className="truncate font-code-mono text-label-sm font-semibold text-tertiary-fixed">
            {j ? `app.etl_job_logs · job ${shortId(j.id)}` : 'app.etl_job_logs · latest across all jobs'}
            {stage ? ` · stage=${stage}` : ''}
          </span>
          {stage && (
            <button type="button" onClick={onClearStage} className="rounded bg-on-background/60 px-1.5 font-code-mono text-[10px] text-secondary-fixed hover:underline">
              clear filter
            </button>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-space-xs">
          <button type="button" aria-pressed={autoScroll} onClick={() => setAutoScroll((v) => !v)} className={cx('rounded px-2 py-0.5 font-code-mono text-[11px]', autoScroll ? 'bg-on-background/60 text-secondary-fixed' : 'text-tertiary-fixed-dim hover:text-surface-bright')}>
            AUTO-SCROLL {autoScroll ? 'ON' : 'OFF'}
          </button>
          <div className="h-3 w-px bg-tertiary-container" />
          <span className={cx('rounded px-1.5 py-0.5 font-code-mono text-[10px] font-semibold', errors ? 'bg-error text-on-error' : 'bg-tertiary-container text-tertiary-fixed')}>{errors} ERROR</span>
          <span className="rounded bg-tertiary-container px-1.5 py-0.5 font-code-mono text-[10px] text-tertiary-fixed">{warns} WARN</span>
          {running && <span className="h-2 w-2 animate-ping rounded-full bg-secondary-fixed" title="Live" />}
        </div>
      </div>
      <div ref={box} className="flex-1 space-y-1.5 overflow-y-auto bg-inverse-surface p-space-md font-code-mono text-code-mono text-surface-bright selection:bg-primary selection:text-on-primary" aria-live={running ? 'polite' : 'off'}>
        {q.isLoading ? (
          <div className="text-tertiary-fixed-dim">Loading log stream…</div>
        ) : q.isError ? (
          <div className="text-error-container">
            Failed to load logs: {errorMessage(q.error)}{' '}
            <button type="button" className="underline" onClick={() => q.refetch()}>
              retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="text-tertiary-fixed-dim">{stage ? `No log lines for stage ${stage}.` : 'No log lines yet.'}</div>
        ) : (
          items.map((l) => {
            const key = String(l.id);
            const open = expanded.has(key);
            const t = new Date(l.createdAt);
            return (
              <div key={key} className={cx('break-words', LEVEL_CLS[l.level] ?? LEVEL_CLS.info)}>
                <span>
                  [{t.toLocaleTimeString('en-GB', { hour12: false })}.{String(t.getMilliseconds()).padStart(3, '0')}] {l.level.toUpperCase().padEnd(5)} [{l.stage ?? 'job'}]
                  {!j && l.job && (
                    <>
                      {' '}
                      <Link to={`/admin/pipelines/${l.job.id}`} className="text-secondary-fixed hover:underline">
                        #{shortId(l.job.id)}
                      </Link>
                    </>
                  )}{' '}
                  {l.message}
                </span>
                {l.context != null && (
                  <button
                    type="button"
                    className="ml-2 text-[10px] text-outline-variant underline hover:text-surface-bright"
                    aria-expanded={open}
                    onClick={() =>
                      setExpanded((s) => {
                        const n = new Set(s);
                        if (open) n.delete(key);
                        else n.add(key);
                        return n;
                      })
                    }
                  >
                    {open ? 'hide context' : 'context'}
                  </button>
                )}
                {open && <pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded bg-on-background/40 p-2 font-normal text-tertiary-fixed-dim">{JSON.stringify(l.context, null, 2)}</pre>}
              </div>
            );
          })
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-space-sm border-t border-tertiary-container bg-inverse-surface px-space-md py-space-sm">
        <div className="flex items-center gap-space-xs">
          <Icon name="build_circle" className="text-[16px] text-error" />
          <span className="font-label-sm text-label-sm text-surface-bright">Incident Remediation:</span>
        </div>
        <div className="flex flex-wrap items-center gap-space-xs">
          <UnavailableButton reason={KILL_REASON} className="px-2.5 py-1 font-code-mono text-[11px]">
            KILL BLOCKING PID
          </UnavailableButton>
          <UnavailableButton reason="Per-run lock-timeout overrides are not supported; the worker uses a fixed transactional load." className="px-2.5 py-1 font-code-mono text-[11px]">
            RETRY WITH 60s LOCK_TIMEOUT
          </UnavailableButton>
          <button type="button" disabled={!j} onClick={onInspectQuarantine} className="rounded bg-tertiary px-2.5 py-1 font-code-mono text-[11px] text-on-tertiary transition-colors hover:bg-tertiary-container disabled:opacity-50" title={j ? 'Open quarantined rows' : 'Select a job run first'}>
            INSPECT QUARANTINE ({fmtInt(quarantined)})
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Inspector ─────────────────────────

function Inspector({
  j,
  pipeline,
  stage,
  setStage,
  tab,
  setTab,
  running,
}: {
  j: JobDetail['job'] | undefined;
  pipeline?: PipelineStats;
  stage: string | null;
  setStage: (s: string | null) => void;
  tab: 'inspector' | 'rules' | 'quarantine';
  setTab: (t: 'inspector' | 'rules' | 'quarantine') => void;
  running: boolean;
}) {
  const [qPage, setQPage] = useState(1);
  const [onlyStage, setOnlyStage] = useState(false);
  useEffect(() => setQPage(1), [j?.id]);
  const rejected = useQuery({
    queryKey: ['etl', 'job', j?.id, 'rejected', qPage],
    queryFn: () => api<{ items: RejectedRow[]; total: number; page: number; pageSize: number; byStage: { stage: string; _count: number }[] }>(`/etl/jobs/${j!.id}/rejected`, { query: { page: qPage, pageSize: 20 } }),
    enabled: !!j,
    refetchInterval: running ? 3000 : false,
    placeholderData: (p) => p,
  });
  const rules = j?.version?.appliedRules ?? [];
  const qTotal = j ? rejected.data?.total ?? j.rowsRejected ?? 0 : pipeline?.rejectedByStage.reduce((a, r) => a + r._count, 0) ?? 0;
  const tabBtn = (t: typeof tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === t}
      onClick={() => setTab(t)}
      className={cx('rounded-lg px-2.5 py-1 font-label-md text-label-md', tab === t ? 'bg-primary-container font-semibold text-on-primary' : 'text-tertiary hover:bg-surface-container')}
    >
      {label}
    </button>
  );
  return (
    <div className="flex h-[520px] flex-col rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-space-sm border-b border-surface-container pb-space-sm">
        <div className="flex items-center gap-space-sm" role="tablist" aria-label="Inspector">
          {tabBtn('inspector', 'Stage Inspector')}
          {tabBtn('rules', `Rules Applied (${rules.length})`)}
          {tabBtn('quarantine', `Quarantine (${fmtInt(qTotal)})`)}
        </div>
        <label className="flex items-center gap-1 font-label-sm text-label-sm text-on-surface-variant">
          <span className="sr-only">Stage</span>
          <select value={stage ?? ''} onChange={(e) => setStage(e.target.value || null)} className="rounded bg-surface-container px-1.5 py-1 font-code-mono text-label-sm focus:outline-none focus:ring-2 focus:ring-primary/30">
            <option value="">All stages</option>
            {STAGES.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex-1 overflow-y-auto pr-1 pt-space-sm">
        {tab === 'inspector' && <StagePanel j={j} pipeline={pipeline} stage={stage} byStage={j ? rejected.data?.byStage : pipeline?.rejectedByStage} />}
        {tab === 'rules' &&
          (!j ? (
            <EmptyState icon="rule" title="Select a job run" description="Applied transformation rules are recorded per dataset version. Pick a run from the history below." />
          ) : rules.length === 0 ? (
            <EmptyState icon="rule" title="No rules recorded" description="This run's dataset version has no applied transformation rules (or the run has not reached the transform stage)." />
          ) : (
            <ul className="space-y-space-sm">
              {rules.map((r, i) => (
                <li key={r.id ?? i} className="flex items-start justify-between gap-space-sm rounded-lg bg-surface-container-low p-space-sm transition-colors hover:bg-surface-container">
                  <div className="flex min-w-0 flex-col">
                    <div className="flex items-center gap-space-xs">
                      <span className="rounded bg-surface-container px-1.5 font-code-mono text-[10px] font-bold text-tertiary">R-{String(i + 1).padStart(2, '0')}</span>
                      <span className="truncate font-headline-sm text-[13px] font-semibold text-on-surface">{r.ruleType.replace(/_/g, ' ')}</span>
                      <span className="font-label-sm text-[10px] font-semibold text-secondary">Transform</span>
                    </div>
                    <p className="mt-0.5 font-body-sm text-body-sm text-on-surface-variant">
                      Column <code className="font-code-mono">{r.columnName ?? '(dataset)'}</code>
                    </p>
                    {r.params && Object.keys(r.params).length > 0 && <span className="mt-1 break-all font-code-mono text-label-sm text-outline">{JSON.stringify(r.params)}</span>}
                  </div>
                  <Icon name="check_box" className="mt-1 text-[18px] text-primary-container" label="Applied" />
                </li>
              ))}
            </ul>
          ))}
        {tab === 'quarantine' &&
          (!j ? (
            <div className="space-y-space-sm">
              <p className="font-body-sm text-body-sm text-on-surface-variant">Quarantined rows across all jobs, by stage. Select a run to inspect individual rows.</p>
              {(pipeline?.rejectedByStage ?? []).length === 0 ? (
                <EmptyState icon="verified" title="No quarantined rows" />
              ) : (
                pipeline!.rejectedByStage.map((r) => (
                  <div key={r.stage} className="flex items-center justify-between rounded-lg bg-surface-container-low p-space-sm">
                    <span className="font-body-sm text-body-sm font-semibold text-on-surface">{stageLabel(r.stage)}</span>
                    <span className="font-code-mono text-body-sm text-error">{fmtInt(r._count)} rows</span>
                  </div>
                ))
              )}
            </div>
          ) : rejected.isLoading ? (
            <Skeleton className="h-40" />
          ) : rejected.isError ? (
            <ErrorState error={rejected.error} onRetry={() => rejected.refetch()} />
          ) : !rejected.data || rejected.data.total === 0 ? (
            <EmptyState icon="verified" title="No quarantined rows" description="Every source row of this run passed validation." />
          ) : (
            <div className="space-y-space-sm">
              {stage && (
                <label className="flex items-center gap-1.5 font-body-sm text-body-sm text-on-surface-variant">
                  <input type="checkbox" checked={onlyStage} onChange={(e) => setOnlyStage(e.target.checked)} className="h-4 w-4 accent-primary-container" />
                  Only rows rejected at {stageLabel(stage)} (on this page)
                </label>
              )}
              <div className="overflow-x-auto rounded-lg">
                <table className="w-full text-left font-body-sm text-body-sm">
                  <thead className="bg-surface-container-low font-label-sm text-label-sm uppercase text-on-surface-variant">
                    <tr>
                      <th scope="col" className="px-2 py-2 font-semibold">Row</th>
                      <th scope="col" className="px-2 py-2 font-semibold">Stage</th>
                      <th scope="col" className="px-2 py-2 font-semibold">Reason</th>
                      <th scope="col" className="px-2 py-2 font-semibold">Raw data</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-container">
                    {rejected.data.items
                      .filter((r) => !onlyStage || !stage || r.stage === stage)
                      .map((r) => (
                        <tr key={r.id} className="align-top hover:bg-surface-container-low">
                          <td className="px-2 py-2 font-code-mono">{fmtInt(r.rowNumber)}</td>
                          <td className="px-2 py-2">
                            <span className="rounded bg-error-container px-1.5 py-0.5 font-code-mono text-[10px] font-semibold text-on-error-container">{r.stage}</span>
                          </td>
                          <td className="px-2 py-2 text-error">{r.reason}</td>
                          <td className="max-w-[220px] px-2 py-2">
                            <details>
                              <summary className="cursor-pointer font-code-mono text-label-sm text-primary">view</summary>
                              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-surface-container-low p-1.5 font-code-mono text-[10px]">{JSON.stringify(r.rawData, null, 2)}</pre>
                            </details>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={rejected.data.page} pageSize={rejected.data.pageSize} total={rejected.data.total} onPage={setQPage} label="rows" />
            </div>
          ))}
      </div>
      {tab !== 'quarantine' && qTotal > 0 && (
        <div className="mt-space-sm flex items-center justify-between rounded-lg bg-error-container p-space-sm text-on-error-container">
          <div className="flex items-center gap-space-sm">
            <Icon name="assignment_late" className="text-[18px] text-error" />
            <div>
              <div className="font-label-sm text-label-sm font-bold">{fmtInt(qTotal)} Quarantined Row{qTotal === 1 ? '' : 's'}</div>
              <div className="font-body-sm text-[11px] leading-none opacity-80">Stored in app.rejected_records</div>
            </div>
          </div>
          <button type="button" onClick={() => setTab('quarantine')} className="rounded bg-error px-2 py-1 font-label-sm text-label-sm font-semibold text-on-error transition-opacity hover:opacity-90">
            Review Rows
          </button>
        </div>
      )}
    </div>
  );
}

function KV({ k, v, mono = true }: { k: string; v: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-space-sm rounded bg-surface-container-low px-space-sm py-1.5">
      <span className="font-body-sm text-body-sm text-on-surface-variant">{k}</span>
      <span className={cx('text-right text-body-sm font-semibold text-on-surface', mono && 'font-code-mono')}>{v}</span>
    </div>
  );
}

function StagePanel({ j, pipeline, stage, byStage }: { j: JobDetail['job'] | undefined; pipeline?: PipelineStats; stage: string | null; byStage?: { stage: string; _count: number }[] }) {
  if (!stage) {
    return <EmptyState icon="touch_app" title="Select a stage" description="Click a node in the DAG (or use the stage selector) to inspect its status, row counts, duration, metrics and logs." />;
  }
  const meta = STAGES.find((s) => s.key === stage);
  const rej = byStage?.find((b) => b.stage === stage)?._count ?? 0;
  if (j) {
    const st: JobStep | undefined = j.steps.find((s) => s.stage === stage);
    if (!st) return <EmptyState icon="hourglass_empty" title={`${meta?.label ?? stage} not started`} description="This stage has no step record for the selected run yet." />;
    const dur = st.startedAt ? durationBetween(st.startedAt, st.finishedAt) : null;
    return (
      <div className="space-y-space-sm">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-space-sm">
            <Icon name={meta?.icon ?? 'circle'} className="text-[20px] text-primary" />
            <h3 className="font-headline-sm text-headline-sm text-on-surface">{meta?.label ?? stage}</h3>
          </div>
          <StatusPill status={st.status} />
        </div>
        <KV k="Rows in" v={fmtInt(st.rowsIn ?? null)} />
        <KV k="Rows out" v={fmtInt(st.rowsOut ?? null)} />
        <KV k="Duration" v={st.startedAt ? fmtDuration(dur) : '—'} />
        <KV k="Started" v={fmtDateTime(st.startedAt)} />
        <KV k="Finished" v={fmtDateTime(st.finishedAt)} />
        <KV k="Quarantined at this stage" v={<span className={rej ? 'text-error' : ''}>{fmtInt(rej)}</span>} />
        {(st.message || (st.status === 'FAILED' && j.errorMessage)) && (
          <div className={cx('rounded-lg p-space-sm font-body-sm text-body-sm', st.status === 'FAILED' ? 'bg-error-container text-on-error-container' : 'bg-surface-container-low text-on-surface')}>
            <div className="font-label-sm text-label-sm font-semibold uppercase">Message</div>
            <div className="mt-0.5 break-words font-code-mono">{st.message ?? j.errorMessage}</div>
            {st.status === 'FAILED' && j.errorMessage && st.message && st.message !== j.errorMessage && <div className="mt-1 break-words font-code-mono">{j.errorMessage}</div>}
          </div>
        )}
        <div>
          <div className="mb-1 font-label-sm text-label-sm font-semibold uppercase text-outline">Metrics</div>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-inverse-surface p-space-sm font-code-mono text-[11px] text-tertiary-fixed-dim">{st.metrics ? JSON.stringify(st.metrics, null, 2) : 'null'}</pre>
        </div>
        <p className="font-body-sm text-body-sm text-on-surface-variant">The log console on the left is filtered to this stage.</p>
      </div>
    );
  }
  const agg = pipeline?.stages.find((s) => s.stage === stage);
  return (
    <div className="space-y-space-sm">
      <div className="flex items-center gap-space-sm">
        <Icon name={meta?.icon ?? 'circle'} className="text-[20px] text-primary" />
        <h3 className="font-headline-sm text-headline-sm text-on-surface">{agg?.label ?? meta?.label ?? stage}</h3>
      </div>
      <p className="font-body-sm text-body-sm text-on-surface-variant">Aggregate over step executions of jobs created in the last 30 days.</p>
      {Object.keys(agg?.counts ?? {}).length === 0 ? (
        <KV k="Executions" v="0" />
      ) : (
        Object.entries(agg!.counts).map(([s, n]) => <KV key={s} k={s.charAt(0) + s.slice(1).toLowerCase()} v={fmtInt(n)} />)
      )}
      <KV k="Avg duration (succeeded)" v={fmtDuration(agg?.avgMs ?? null)} />
      <KV k="Rows out (succeeded)" v={fmtInt(agg?.rowsOut ?? 0)} />
      <KV k="Quarantined (all time)" v={<span className={rej ? 'text-error' : ''}>{fmtInt(rej)}</span>} />
      <p className="font-body-sm text-body-sm text-on-surface-variant">The log console shows recent lines for this stage across all jobs.</p>
    </div>
  );
}

// ───────────────────────── History ─────────────────────────

function History({
  q,
  status,
  qParam,
  page,
  selectedId,
  setParam,
  onOpen,
  onRetry,
  onCancel,
  busy,
}: {
  q: UseQueryResult<{ items: JobListItem[]; total: number; page: number; pageSize: number }>;
  status: string;
  qParam: string;
  page: number;
  selectedId?: string;
  setParam: (p: Record<string, string | null>) => void;
  onOpen: (id: string) => void;
  onRetry: (id: string) => void;
  onCancel: (id: string) => void;
  busy: boolean;
}) {
  const [search, setSearch] = useState(qParam);
  useEffect(() => setSearch(qParam), [qParam]);
  useEffect(() => {
    if (search === qParam) return;
    const t = setTimeout(() => setParam({ q: search || null, page: null }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  const items = q.data?.items ?? [];
  const exportCsv = () => {
    const rows = [
      ['job_id', 'status', 'dataset', 'file', 'owner', 'attempt', 'created_at', 'started_at', 'finished_at', 'duration_ms', 'rows_total', 'rows_loaded', 'rows_rejected', 'error'],
      ...items.map((j) => [j.id, j.status, j.dataset?.name, j.dataset?.file?.originalName, j.owner?.email, j.attempt, j.createdAt, j.startedAt, j.finishedAt, durationBetween(j.startedAt, j.finishedAt), j.rowsTotal, j.rowsLoaded, j.rowsRejected, j.errorMessage]),
    ];
    downloadText(`etl-runs-page${page}.csv`, toCsv(rows), 'text/csv');
  };
  return (
    <section className="px-space-xl pb-space-xl">
      <div className="flex w-full flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
        <div className="flex flex-col justify-between gap-space-sm lg:flex-row lg:items-center">
          <div className="flex items-center gap-space-sm">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-surface-container text-primary">
              <Icon name="history" className="text-[18px]" />
            </div>
            <div>
              <h3 className="font-headline-sm text-headline-sm text-on-surface">Execution History &amp; Audit Trail</h3>
              <p className="font-body-sm text-body-sm text-on-surface-variant">All ETL runs from every user · select a run to load it into the DAG</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-space-xs">
            <div className="relative flex items-center">
              <Icon name="search" className="absolute left-2.5 text-[16px] text-outline" />
              <label htmlFor="run-search" className="sr-only">
                Search runs by dataset name
              </label>
              <input id="run-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search dataset…" className="h-8 w-52 rounded-lg bg-surface-container-low pl-8 pr-3 font-body-sm text-body-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </div>
            <label htmlFor="run-status" className="sr-only">
              Filter runs by status
            </label>
            <select id="run-status" value={status} onChange={(e) => setParam({ status: e.target.value || null, page: null })} className="h-8 rounded-lg bg-surface-container px-3 font-label-md text-label-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30">
              <option value="">All statuses</option>
              {['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'].map((s) => (
                <option key={s} value={s}>
                  {s.charAt(0) + s.slice(1).toLowerCase()}
                </option>
              ))}
            </select>
            <button type="button" onClick={exportCsv} disabled={items.length === 0} className="h-8 rounded-lg bg-surface-container px-3 font-label-md text-label-md text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-50">
              Export Audit (CSV)
            </button>
            <button type="button" onClick={() => q.refetch()} className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high" aria-label="Refresh runs" title="Refresh runs">
              <Icon name="refresh" className={cx('text-[18px]', q.isFetching && 'animate-spin')} />
            </button>
          </div>
        </div>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} title="Could not load runs" />
        ) : q.isLoading ? (
          <Skeleton className="h-48" />
        ) : items.length === 0 ? (
          <EmptyState icon="history" title="No runs found" description={status || qParam ? 'No runs match the current filters.' : 'No ETL jobs have been executed yet.'} />
        ) : (
          <>
            <div className="w-full overflow-x-auto">
              <table className="w-full border-collapse text-left font-body-sm text-body-sm">
                <thead>
                  <tr className="border-b border-surface-container bg-surface-container-low font-label-sm text-label-sm uppercase text-on-surface-variant">
                    <th scope="col" className="px-4 py-2.5 font-semibold">Run ID</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Trigger</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Dataset</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Started At</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Duration</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Input Records</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Pass Rate</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Status</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-container">
                  {items.map((j) => {
                    const sel = j.id === selectedId;
                    const failed = j.status === 'FAILED';
                    const failStep = j.steps.find((s) => s.status === 'FAILED');
                    return (
                      <tr key={j.id} className={cx('cursor-pointer transition-colors', sel ? 'bg-primary-fixed/50' : failed ? 'bg-error-container/20 hover:bg-error-container/30' : 'hover:bg-surface-container-low')} onClick={() => onOpen(j.id)} aria-selected={sel}>
                        <td className={cx('px-4 py-3 font-code-mono font-semibold', failed ? 'text-error' : 'text-on-surface')}>
                          <button type="button" className="hover:underline" onClick={(e) => (e.stopPropagation(), onOpen(j.id))} title={j.id}>
                            #{shortId(j.id)}
                          </button>
                        </td>
                        <td className="px-4 py-3">
                          <span className="inline-flex items-center gap-1 font-label-sm text-label-sm text-tertiary">
                            <Icon name={j.retryOfId ? 'replay' : 'upload_file'} className="text-[14px]" />
                            <span>{j.retryOfId ? `Re-run (attempt ${j.attempt})` : 'Upload'}</span>
                          </span>
                          <div className="font-label-sm text-[11px] text-outline">{j.owner?.name ?? '—'}</div>
                        </td>
                        <td className="max-w-[220px] px-4 py-3">
                          <div className="truncate text-on-surface" title={j.dataset?.name}>
                            {j.dataset?.name ?? '—'}
                          </div>
                          <div className="truncate font-code-mono text-[11px] text-outline">{j.dataset?.file?.originalName}</div>
                        </td>
                        <td className="px-4 py-3 font-code-mono text-on-surface">{fmtDateTime(j.startedAt ?? j.createdAt)}</td>
                        <td className={cx('px-4 py-3 font-code-mono', failed && 'font-medium text-error')}>{j.startedAt ? fmtDuration(durationBetween(j.startedAt, j.finishedAt)) : '—'}</td>
                        <td className="px-4 py-3 font-code-mono">{fmtInt(j.rowsTotal)}</td>
                        <td className={cx('px-4 py-3 font-code-mono', failed ? 'text-error' : 'font-semibold text-secondary')}>{j.rowsTotal && j.rowsLoaded !== null ? fmtPercent(j.rowsLoaded / j.rowsTotal, 2) : failed ? '0% (aborted)' : '—'}</td>
                        <td className="px-4 py-3">
                          <StatusPill status={j.status} label={failed && failStep ? `Failed (${stageLabel(failStep.stage)})` : undefined} />
                        </td>
                        <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            <button type="button" onClick={() => onOpen(j.id)} className="rounded bg-surface-container-high px-2 py-1 font-label-sm text-label-sm font-semibold text-on-surface transition-colors hover:bg-surface-container-highest">
                              Inspect
                            </button>
                            {ACTIVE.includes(j.status) ? (
                              <button type="button" disabled={busy || j.cancelRequested} onClick={() => onCancel(j.id)} className="rounded bg-error-container px-2 py-1 font-label-sm text-label-sm font-semibold text-on-error-container transition-colors hover:bg-error hover:text-on-error disabled:opacity-50">
                                {j.cancelRequested ? 'Cancelling' : 'Cancel'}
                              </button>
                            ) : j.status === 'FAILED' || j.status === 'CANCELLED' ? (
                              <button type="button" disabled={busy} onClick={() => onRetry(j.id)} className="rounded bg-primary px-2 py-1 font-label-sm text-label-sm font-semibold text-on-primary transition-colors hover:bg-primary-container disabled:opacity-50">
                                Retry
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={q.data?.pageSize ?? PAGE_SIZE} total={q.data?.total ?? 0} onPage={(p) => setParam({ page: p > 1 ? String(p) : null })} label="runs" />
          </>
        )}
      </div>
    </section>
  );
}
