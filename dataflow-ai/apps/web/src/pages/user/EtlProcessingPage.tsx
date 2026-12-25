import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ETL_STAGES, STAGE_LABELS, STAGE_WEIGHTS, type EtlStage } from '@dataflow/shared';
import { UserShell } from '@/components/shells';
import { Button, ErrorState, Icon, Modal, PageLoader, StatusPill, UnavailableButton } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cx, durationBetween, fmtBytes, fmtDateTime, fmtDuration, fmtInt, relativeTime } from '@/lib/format';
import { toast } from '@/stores';
import { ACTIVE, LogConsole, QuarantinePanel, useJobLogs, type EtlHistoryItem, type EtlJob, type EtlStep } from './EtlProcessingPage/parts';

const SHORT: Record<string, string> = { UPLOAD: 'UPLOAD', EXTRACT: 'PARSE', PROFILE: 'PROFILE', TRANSFORM: 'TRANSFORM', LOAD: 'LOAD', DASHBOARD: 'BI REPORT' };

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function fmtClock(ms: number | null) {
  if (ms === null) return '—';
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function stageDetail(step: EtlStep, job: EtlJob): { primary: string; secondary: string; icon: string } {
  const m = step.metrics ?? {};
  const pending = step.status === 'PENDING';
  switch (step.stage) {
    case 'UPLOAD':
      return { primary: step.message ?? (pending ? 'Awaiting worker' : 'Verifying file'), secondary: `${fmtBytes((m.bytes as number) ?? job.dataset.file.sizeBytes)} ${job.dataset.file.extension.toUpperCase()}`, icon: 'folder_zip' };
    case 'EXTRACT':
      return {
        primary: step.rowsOut !== null ? `${fmtInt(step.rowsOut)} rows extracted` : step.status === 'RUNNING' ? `${fmtInt(job.rowsProcessed)} / ${fmtInt(job.rowsTotal)} rows` : `${fmtInt(job.dataset.rowCount)} rows expected`,
        secondary: m.stagingTable ? `staging: ${String(m.stagingTable)}` : `${job.dataset.columnCount} attributes`,
        icon: 'data_object',
      };
    case 'PROFILE':
      return {
        primary: m.score !== undefined ? `${Math.round(Number(m.score))}/100 quality score` : pending ? 'Re-profile staged rows' : 'Profiling…',
        secondary: m.findings !== undefined ? `${String(m.findings)} findings` : 'Deterministic checks',
        icon: 'build_circle',
      };
    case 'TRANSFORM':
      return {
        primary: step.rowsIn !== null && step.rowsOut !== null ? `${fmtInt(step.rowsIn)} → ${fmtInt(step.rowsOut)} rows` : step.status === 'RUNNING' ? `${fmtInt(job.rowsProcessed)} / ${fmtInt(job.rowsTotal)} rows` : 'Apply accepted rules',
        secondary: m.rejected !== undefined ? `${fmtInt(Number(m.rejected))} quarantined · ${fmtInt(Number(m.flagged ?? 0))} flagged` : (step.message ?? 'Rule engine'),
        icon: 'auto_fix_high',
      };
    case 'LOAD':
      return {
        primary: step.rowsOut !== null ? `${fmtInt(step.rowsOut)} rows committed` : step.status === 'RUNNING' ? `${fmtInt(job.rowsLoaded)} rows loading` : 'Single transaction',
        secondary: `Target: ${job.dataset.storageKind === 'sales_3nf' ? 'sales 3NF model' : 'generic storage'}`,
        icon: 'dns',
      };
    case 'DASHBOARD':
      return {
        primary: step.rowsOut !== null ? `${fmtInt(step.rowsOut)} widgets generated` : pending ? 'Generate from template' : 'Generating…',
        secondary: m.template ? `template: ${String(m.template)}` : 'Auto-dashboard',
        icon: 'insights',
      };
    default:
      return { primary: step.message ?? '', secondary: '', icon: 'radio_button_unchecked' };
  }
}

function StageCard({ step, index, job, now }: { step: EtlStep; index: number; job: EtlJob; now: number }) {
  const s = step.status;
  const d = stageDetail(step, job);
  const dur = step.startedAt ? (step.finishedAt ? durationBetween(step.startedAt, step.finishedAt) : now - new Date(step.startedAt).getTime()) : null;
  const tone =
    s === 'SUCCEEDED'
      ? { code: 'text-secondary', badge: 'bg-secondary-fixed/40 text-secondary', icon: 'check', bar: 'bg-secondary', wrap: 'bg-surface' }
      : s === 'RUNNING'
        ? { code: 'text-primary font-bold', badge: 'bg-primary text-on-primary animate-spin', icon: 'sync', bar: 'bg-primary', wrap: 'bg-surface-container-high/60 shadow-md' }
        : s === 'FAILED'
          ? { code: 'text-error font-bold', badge: 'bg-error text-on-error', icon: 'close', bar: 'bg-error', wrap: 'bg-error-container/40 ring-1 ring-error/40' }
          : s === 'CANCELLED' || s === 'SKIPPED'
            ? { code: 'text-outline', badge: 'bg-surface-container text-outline', icon: s === 'SKIPPED' ? 'skip_next' : 'block', bar: 'bg-surface-container-high', wrap: 'bg-surface opacity-75' }
            : { code: 'text-outline font-medium', badge: 'bg-surface-container text-outline', icon: 'hourglass_empty', bar: 'bg-surface-container-high', wrap: 'bg-surface opacity-75' };
  return (
    <li className={cx('relative flex flex-col overflow-hidden rounded-lg p-space-md transition-all', tone.wrap)} aria-current={s === 'RUNNING' ? 'step' : undefined}>
      <div className="mb-space-sm flex items-center justify-between">
        <span className={cx('font-code-mono text-label-sm font-semibold', tone.code)}>
          {String(index + 1).padStart(2, '0')} / {SHORT[step.stage] ?? step.stage}
        </span>
        <span className={cx('flex h-5 w-5 items-center justify-center rounded-full', tone.badge)} title={s}>
          <Icon name={tone.icon} className="text-label-sm font-bold" />
        </span>
      </div>
      <span className={cx('font-headline-sm text-body-md font-semibold', s === 'RUNNING' ? 'text-primary' : s === 'FAILED' ? 'text-error' : 'text-on-surface')}>{STAGE_LABELS[step.stage as EtlStage] ?? step.stage}</span>
      <span className="mt-1 font-body-sm text-body-sm text-on-surface-variant">{d.primary}</span>
      {s === 'FAILED' && step.message && <span className="mt-1 font-body-sm text-label-sm text-error">{step.message}</span>}
      <div className={cx('mt-space-md flex items-center justify-between gap-1 font-code-mono text-label-sm', s === 'RUNNING' ? 'font-semibold text-primary' : s === 'SUCCEEDED' ? 'text-secondary' : 'text-outline')}>
        <span className="flex min-w-0 items-center gap-1">
          <Icon name={d.icon} className="text-label-sm" />
          <span className="truncate">{d.secondary}</span>
        </span>
        <span className="shrink-0" title="Stage duration">
          {dur !== null ? fmtDuration(dur) : `w ${STAGE_WEIGHTS[step.stage as EtlStage] ?? 0}%`}
        </span>
      </div>
      <div className={cx('absolute bottom-0 left-0 right-0 h-1', tone.bar)} />
    </li>
  );
}

export default function EtlProcessingPage() {
  const { jobId = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [cancelOpen, setCancelOpen] = useState(false);

  const q = useQuery({
    queryKey: ['etl', 'job', jobId],
    queryFn: () => api<{ job: EtlJob; history: EtlHistoryItem[] }>(`/etl/jobs/${jobId}`),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const st = query.state.data?.job.status;
      return !st || ACTIVE.includes(st) ? 1000 : false;
    },
  });
  const job = q.data?.job;
  const active = job ? ACTIVE.includes(job.status) : false;
  const logs = useJobLogs(jobId, active, job?.status);
  const now = useNow(active);

  useEffect(() => {
    if (job && !active) qc.invalidateQueries({ queryKey: ['dataset', job.datasetId] });
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const retry = useMutation({
    mutationFn: () => api<{ job: { id: string } }>(`/etl/jobs/${jobId}/retry`, { body: {} }),
    onSuccess: (r) => {
      toast.success('New ETL attempt queued');
      qc.invalidateQueries({ queryKey: ['etl'] });
      nav(`/app/etl/${r.job.id}`);
    },
    onError: (e) => {
      const other = e instanceof ApiError && e.status === 409 ? (e.details as { jobId?: string } | undefined)?.jobId : undefined;
      if (other) {
        toast.info('Another job is already active for this dataset — opening it');
        nav(`/app/etl/${other}`);
      } else toast.error(errorMessage(e));
    },
  });
  const cancel = useMutation({
    mutationFn: () => api<{ status: string }>(`/etl/jobs/${jobId}/cancel`, { body: {} }),
    onSuccess: (r) => {
      toast.info(r.status === 'CANCELLED' ? 'Job cancelled' : 'Cancellation requested — the worker stops before the load commit');
      setCancelOpen(false);
      q.refetch();
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      setCancelOpen(false);
      q.refetch();
    },
  });

  if (q.isLoading)
    return (
      <UserShell breadcrumb="ETL Execution">
        <PageLoader label="Loading ETL job…" />
      </UserShell>
    );
  if (q.isError || !job)
    return (
      <UserShell breadcrumb="ETL Execution">
        <div className="p-space-xl">
          <ErrorState error={q.error ?? new Error('Job not found')} onRetry={() => q.refetch()} title="Could not load the ETL job" />
          <div className="mt-space-md flex justify-center">
            <Link to="/app/history" className="font-body-sm text-body-sm font-semibold text-primary hover:underline">
              Go to Processing History
            </Link>
          </div>
        </div>
      </UserShell>
    );

  const history = q.data?.history ?? [];
  const steps = [...job.steps].sort((a, b) => a.position - b.position);
  const orderedSteps = ETL_STAGES.map((st) => steps.find((s) => s.stage === st)).filter((s): s is EtlStep => Boolean(s));
  const extra = steps.filter((s) => !(ETL_STAGES as readonly string[]).includes(s.stage));
  const allSteps = [...orderedSteps, ...extra];
  const doneSteps = allSteps.filter((s) => s.status === 'SUCCEEDED');
  const runningStep = allSteps.find((s) => s.status === 'RUNNING');
  const failedStep = allSteps.find((s) => s.status === 'FAILED');
  const queuedSteps = allSteps.filter((s) => s.status === 'PENDING');
  const doneWeight = Math.min(job.progress, doneSteps.reduce((acc, s) => acc + (STAGE_WEIGHTS[s.stage as EtlStage] ?? 0), 0));
  const activeWeight = Math.max(0, job.progress - doneWeight);
  const loadCommitted = steps.find((s) => s.stage === 'LOAD')?.status === 'SUCCEEDED';
  const canCancel = (job.status === 'QUEUED' || (job.status === 'RUNNING' && !loadCommitted)) && !job.cancelRequested;
  const elapsed = job.startedAt ? (job.finishedAt ? durationBetween(job.startedAt, job.finishedAt) : now - new Date(job.startedAt).getTime()) : job.status === 'QUEUED' ? now - new Date(job.createdAt).getTime() : null;
  const throughput = elapsed && elapsed > 0 && job.rowsProcessed ? Math.round(job.rowsProcessed / (elapsed / 1000)) : null;
  const dashboardReady = job.status === 'SUCCEEDED' && Boolean(job.dashboardId);
  const isSales = job.dataset.storageKind === 'sales_3nf';
  const statusTone =
    job.status === 'SUCCEEDED'
      ? 'bg-secondary-fixed/30 text-on-secondary-fixed-variant'
      : job.status === 'FAILED'
        ? 'bg-error-container text-on-error-container'
        : job.status === 'CANCELLED'
          ? 'bg-tertiary-fixed text-on-tertiary-fixed-variant'
          : 'bg-primary-fixed/50 text-on-primary-fixed-variant';
  const dot = job.status === 'SUCCEEDED' ? 'bg-secondary' : job.status === 'FAILED' ? 'bg-error' : job.status === 'CANCELLED' ? 'bg-tertiary' : 'bg-primary';

  return (
    <UserShell breadcrumb="ETL Execution">
      <div className="flex w-full flex-col">
        <div className="flex flex-col gap-margin p-margin">
          {/* Breadcrumb & top bar */}
          <div className="flex flex-col gap-space-xs">
            <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-space-xs font-label-sm text-label-sm uppercase tracking-wider text-on-surface-variant">
              <Link to="/app/upload" className="transition-colors hover:text-primary">
                Upload Data
              </Link>
              <Icon name="chevron_right" className="text-label-sm text-outline" />
              <Link to={`/app/analysis/${job.datasetId}`} className="truncate font-semibold text-on-surface hover:text-primary">
                {job.dataset.file.originalName}
              </Link>
              <Icon name="chevron_right" className="text-label-sm text-outline" />
              <span className="font-semibold text-primary" aria-current="page">
                ETL Execution Pipeline
              </span>
            </nav>
            <div className="mt-space-xs flex flex-col justify-between gap-space-md lg:flex-row lg:items-center">
              <div className="flex flex-col gap-space-xs">
                <div className="flex flex-wrap items-center gap-space-md">
                  <h1 className="font-headline-lg text-headline-lg tracking-tight text-on-surface">Automated Ingestion &amp; ETL Execution</h1>
                  <div className={cx('flex items-center gap-1.5 rounded-full px-space-md py-1', statusTone)}>
                    <span className="relative flex h-2 w-2">
                      {active && <span className={cx('absolute inline-flex h-full w-full animate-ping rounded-full opacity-75', dot)} />}
                      <span className={cx('relative inline-flex h-2 w-2 rounded-full', dot)} />
                    </span>
                    <span className="font-code-mono text-code-mono font-semibold">
                      Job #{job.id.slice(0, 8)} • {job.status.charAt(0) + job.status.slice(1).toLowerCase()}
                      {job.cancelRequested && active ? ' (cancel requested)' : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 rounded-full bg-surface-container px-space-md py-1 font-code-mono text-code-mono text-on-surface-variant">
                    <Icon name="timer" className="text-label-sm text-primary" />
                    <span>
                      {job.status === 'QUEUED' ? 'Queued' : 'Elapsed'}: {fmtClock(elapsed)}
                    </span>
                  </div>
                  <span className="rounded-full bg-surface-container px-space-md py-1 font-code-mono text-code-mono text-on-surface-variant">Attempt {job.attempt}</span>
                </div>
                <p className="max-w-4xl font-body-md text-body-md text-on-surface-variant">
                  The worker extracts <span className="font-semibold text-on-surface">{job.dataset.name}</span>, applies your accepted rules, loads the result into PostgreSQL in a single transaction, then generates your BI dashboard.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-space-sm">
                <Link
                  to={`/app/analysis/${job.datasetId}`}
                  className="flex items-center gap-1.5 rounded-lg bg-surface-container-low px-space-md py-2 font-body-sm text-body-sm font-semibold text-on-surface shadow-sm transition-all hover:bg-surface-container"
                >
                  <Icon name="tune" className="text-body-md text-outline" /> Rules &amp; Profile
                </Link>
                <a href="#job-history" className="flex items-center gap-1.5 rounded-lg bg-surface-container-low px-space-md py-2 font-body-sm text-body-sm font-semibold text-on-surface shadow-sm transition-all hover:bg-surface-container">
                  <Icon name="history" className="text-body-md text-outline" /> Run History ({history.length})
                </a>
              </div>
            </div>
          </div>

          {/* Error banner */}
          {job.status === 'FAILED' && (
            <div role="alert" className="flex flex-col justify-between gap-space-md rounded-xl bg-error-container/60 p-space-lg sm:flex-row sm:items-center">
              <div className="flex items-start gap-space-sm text-on-error-container">
                <Icon name="error" className="text-headline-sm text-error" />
                <div>
                  <p className="font-headline-sm text-headline-sm">Pipeline failed{failedStep ? ` at ${STAGE_LABELS[failedStep.stage as EtlStage] ?? failedStep.stage}` : ''}</p>
                  <p className="mt-0.5 break-words font-code-mono text-code-mono">{job.errorMessage ?? 'No error message was recorded.'}</p>
                  {!loadCommitted && <p className="mt-1 font-body-sm text-body-sm">No data was committed — the load transaction was rolled back or never started.</p>}
                </div>
              </div>
              <Button variant="primary" icon="replay" loading={retry.isPending} onClick={() => retry.mutate()}>
                Retry
              </Button>
            </div>
          )}
          {job.status === 'CANCELLED' && (
            <div role="status" className="flex flex-col justify-between gap-space-md rounded-xl bg-tertiary-fixed/60 p-space-lg text-on-tertiary-fixed-variant sm:flex-row sm:items-center">
              <span className="flex items-center gap-space-sm font-body-md text-body-md">
                <Icon name="block" /> This job was cancelled before data was committed.
              </span>
              <Button variant="secondary" icon="replay" loading={retry.isPending} onClick={() => retry.mutate()}>
                Run again
              </Button>
            </div>
          )}

          {/* Pipeline stage tracker */}
          <section className="flex flex-col gap-space-lg rounded-xl bg-surface-container-lowest p-space-xl shadow-sm" aria-labelledby="pipeline-title">
            <div className="flex flex-wrap items-center justify-between gap-space-md">
              <div className="flex items-center gap-space-sm">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Icon name="account_tree" className="text-body-lg" />
                </div>
                <div>
                  <h2 id="pipeline-title" className="font-headline-sm text-headline-sm text-on-surface">
                    {job.pipeline?.name ?? 'ETL Pipeline'}
                  </h2>
                  <span className="block font-body-sm text-body-sm text-on-surface-variant">{allSteps.length}-stage pipeline · progress weighted by stage and real row counters</span>
                </div>
              </div>
              <div className="flex items-baseline gap-space-xs text-right">
                <span className={cx('font-metric-display text-metric-display', job.status === 'FAILED' ? 'text-error' : job.status === 'SUCCEEDED' ? 'text-secondary' : 'text-primary')}>{job.progress}%</span>
                <span className="font-label-sm text-label-sm text-on-surface-variant">Overall Progress</span>
              </div>
            </div>
            <ol className="relative grid grid-cols-1 gap-space-md md:grid-cols-2 lg:grid-cols-6" aria-label="Pipeline stages">
              {allSteps.map((s, i) => (
                <StageCard key={s.id} step={s} index={i} job={job} now={now} />
              ))}
            </ol>
            <div className="flex flex-col gap-space-xs pt-space-xs">
              <div
                className="flex h-3 w-full overflow-hidden rounded-full bg-surface-container-high"
                role="progressbar"
                aria-valuenow={job.progress}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Overall ETL progress"
              >
                <div className="h-full bg-secondary transition-all duration-500" style={{ width: `${doneWeight}%` }} />
                <div className={cx('h-full transition-all duration-500', job.status === 'FAILED' ? 'bg-error' : 'bg-primary', active && 'animate-pulse')} style={{ width: `${activeWeight}%` }} />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-space-sm font-label-sm text-label-sm text-on-surface-variant">
                <div className="flex flex-wrap items-center gap-space-md">
                  <span className="flex items-center gap-1 font-semibold text-secondary">
                    <span className="h-2 w-2 rounded-full bg-secondary" /> {doneSteps.length} Stage{doneSteps.length === 1 ? '' : 's'} Done
                  </span>
                  {runningStep && (
                    <span className="flex items-center gap-1 font-semibold text-primary">
                      <span className="h-2 w-2 animate-ping rounded-full bg-primary" /> Active: {STAGE_LABELS[runningStep.stage as EtlStage] ?? runningStep.stage}
                    </span>
                  )}
                  {failedStep && (
                    <span className="flex items-center gap-1 font-semibold text-error">
                      <span className="h-2 w-2 rounded-full bg-error" /> Failed: {STAGE_LABELS[failedStep.stage as EtlStage] ?? failedStep.stage}
                    </span>
                  )}
                  <span className="flex items-center gap-1 text-outline">
                    <span className="h-2 w-2 rounded-full bg-surface-container-highest" /> {queuedSteps.length} Queued
                  </span>
                </div>
                <span className="font-code-mono">
                  {fmtInt(job.rowsProcessed)} of {fmtInt(job.rowsTotal || job.dataset.rowCount)} records processed
                </span>
              </div>
            </div>
          </section>

          {/* Log + side stats */}
          <div className="grid grid-cols-1 gap-space-lg lg:grid-cols-12">
            <LogConsole logs={logs.data ?? []} loading={logs.isLoading} isError={logs.isError} error={logs.error} onRetry={() => logs.refetch()} baseTime={job.createdAt} status={job.status} />

            <div className="flex flex-col gap-space-md lg:col-span-5">
              <section className="flex flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-sm" aria-labelledby="telemetry-title">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-space-sm">
                    <Icon name="speed" className="text-body-lg text-primary" />
                    <h2 id="telemetry-title" className="font-headline-sm text-headline-sm text-on-surface">
                      Execution Stats
                    </h2>
                  </div>
                  <StatusPill status={job.status} />
                </div>
                <div className="grid grid-cols-2 gap-space-sm">
                  <div className="flex flex-col rounded-lg bg-surface p-space-md">
                    <span className="font-label-sm text-label-sm uppercase text-on-surface-variant">Avg Throughput</span>
                    <span className="mt-1 font-headline-md text-headline-md font-bold text-on-surface">
                      {throughput !== null ? fmtInt(throughput) : '—'} <span className="font-body-sm text-body-sm font-normal text-outline">rows/s</span>
                    </span>
                    <span className="mt-1 font-label-sm text-label-sm text-on-surface-variant">processed rows ÷ elapsed time</span>
                  </div>
                  <div className="flex flex-col rounded-lg bg-surface p-space-md">
                    <span className="font-label-sm text-label-sm uppercase text-on-surface-variant">Rows Loaded</span>
                    <span className="mt-1 font-headline-md text-headline-md font-bold text-on-surface">{fmtInt(job.rowsLoaded)}</span>
                    <span className="mt-1 flex items-center gap-1 font-label-sm text-label-sm text-secondary">
                      <Icon name={loadCommitted ? 'check_circle' : 'hourglass_empty'} className="text-label-sm" /> {loadCommitted ? 'Committed' : 'Not committed yet'}
                    </span>
                  </div>
                  <div className="flex flex-col rounded-lg bg-surface p-space-md">
                    <span className="font-label-sm text-label-sm uppercase text-on-surface-variant">Target Storage</span>
                    <span className="mt-1 font-headline-sm text-body-md font-semibold text-on-surface">PostgreSQL</span>
                    <span className="mt-1 flex items-center gap-1 font-label-sm text-label-sm text-secondary">
                      <Icon name="database" className="text-label-sm" /> {isSales ? 'sales 3NF model' : 'generic storage'}
                    </span>
                  </div>
                  <div className="flex flex-col rounded-lg bg-surface p-space-md">
                    <span className="font-label-sm text-label-sm uppercase text-on-surface-variant">Rows Quarantined</span>
                    <span className={cx('mt-1 font-headline-md text-headline-md font-bold', job.rowsRejected ? 'text-error' : 'text-on-surface')}>{fmtInt(job.rowsRejected)}</span>
                    <a href="#quarantine-title" className="mt-1 flex items-center gap-1 font-label-sm text-label-sm text-primary hover:underline">
                      <Icon name="visibility" className="text-label-sm" /> Inspect rows
                    </a>
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-x-space-md gap-y-1 font-body-sm text-label-sm text-on-surface-variant">
                  <dt>Queued</dt>
                  <dd className="text-right font-code-mono">{fmtDateTime(job.createdAt)}</dd>
                  <dt>Started</dt>
                  <dd className="text-right font-code-mono">{job.startedAt ? fmtDateTime(job.startedAt) : '—'}</dd>
                  <dt>Finished</dt>
                  <dd className="text-right font-code-mono">{job.finishedAt ? fmtDateTime(job.finishedAt) : '—'}</dd>
                  {job.workerId && (
                    <>
                      <dt>Worker</dt>
                      <dd className="truncate text-right font-code-mono" title={job.workerId}>
                        {job.workerId}
                      </dd>
                    </>
                  )}
                </dl>
              </section>

              <section className="flex flex-col gap-space-sm rounded-xl bg-surface-container-lowest p-space-lg shadow-sm" aria-labelledby="transform-summary">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-space-sm">
                    <Icon name="auto_fix_high" className="text-body-lg text-secondary" />
                    <h2 id="transform-summary" className="font-headline-sm text-headline-sm text-on-surface">
                      Transformation Summary
                    </h2>
                  </div>
                  {job.version && <span className="font-code-mono text-label-sm text-on-surface-variant">dataset v{job.version.version}</span>}
                </div>
                <div className="flex flex-col gap-space-xs font-body-sm text-body-sm">
                  <div className="flex items-center justify-between rounded bg-surface p-2">
                    <span className="font-medium text-on-surface">Row Balance</span>
                    <span className="font-code-mono font-semibold text-on-surface">
                      {fmtInt(job.rowsTotal || job.dataset.rowCount)} → <span className="font-bold text-primary">{fmtInt(job.rowsLoaded)}</span> ({job.rowsRejected ? `−${fmtInt(job.rowsRejected)} quarantined` : 'none quarantined'})
                    </span>
                  </div>
                  <div className="flex items-center justify-between rounded bg-surface p-2">
                    <span className="font-medium text-on-surface">Rules Applied</span>
                    <span className="font-code-mono font-semibold text-on-surface-variant">
                      {job.version?.appliedRules ? job.version.appliedRules.length : (steps.find((s) => s.stage === 'TRANSFORM')?.message ?? '—')}
                    </span>
                  </div>
                  <div className="flex items-center justify-between rounded bg-surface p-2">
                    <span className="font-medium text-on-surface">Version Status</span>
                    {job.version ? <StatusPill status={job.version.status} /> : <span className="font-code-mono text-on-surface-variant">not created yet</span>}
                  </div>
                </div>
              </section>

              <section className="flex flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-sm" aria-labelledby="downstream-title">
                <div className="flex items-center gap-space-sm">
                  <Icon name="rocket_launch" className="text-body-lg text-primary" />
                  <h2 id="downstream-title" className="font-headline-sm text-headline-sm text-on-surface">
                    Downstream Automation
                  </h2>
                </div>
                <p className="font-body-sm text-body-sm text-on-surface-variant">
                  After the load commits, a dashboard is generated from the {isSales ? 'executive sales' : 'generic dataset'} template and linked to this job.
                  {dashboardReady ? ' Your dashboard is ready.' : ''}
                </p>
                <div className="flex items-start gap-space-sm rounded-lg bg-surface-container-low p-space-md" title="Pausing before the load is not supported in this release">
                  <input className="mt-1 cursor-not-allowed rounded accent-primary" id="pause-check" type="checkbox" disabled aria-describedby="pause-check-reason" />
                  <label className="select-none font-body-sm text-body-sm text-outline" htmlFor="pause-check">
                    <span className="block font-semibold">Inspection Checkpoint</span>
                    <span id="pause-check-reason" className="text-label-sm">
                      Not available: the worker cannot pause before loading. Review rows with the before/after preview on the analysis page instead.
                    </span>
                  </label>
                </div>
              </section>
            </div>
          </div>

          <QuarantinePanel jobId={job.id} rowsRejected={job.rowsRejected} active={active} />

          {/* Job history */}
          <section id="job-history" className="flex flex-col overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm" aria-labelledby="history-title">
            <div className="flex items-center gap-space-sm p-space-lg">
              <Icon name="history" className="text-body-lg text-primary" />
              <h2 id="history-title" className="font-headline-sm text-headline-sm text-on-surface">
                Run History for this Dataset
              </h2>
            </div>
            <div className="w-full overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="bg-surface-container-low font-label-sm text-label-sm uppercase tracking-wider text-outline">
                    <th scope="col" className="px-space-lg py-space-md">Job</th>
                    <th scope="col" className="px-space-lg py-space-md">Attempt</th>
                    <th scope="col" className="px-space-lg py-space-md">Status</th>
                    <th scope="col" className="px-space-lg py-space-md">Started</th>
                    <th scope="col" className="px-space-lg py-space-md text-right">Duration</th>
                    <th scope="col" className="px-space-lg py-space-md text-right">Loaded</th>
                    <th scope="col" className="px-space-lg py-space-md text-right">Quarantined</th>
                  </tr>
                </thead>
                <tbody className="font-body-sm text-body-sm text-on-surface">
                  {history.map((h) => (
                    <tr key={h.id} className={cx('hover:bg-surface-container-low/60', h.id === job.id && 'bg-primary-fixed/20')}>
                      <td className="px-space-lg py-3 font-code-mono text-code-mono">
                        {h.id === job.id ? (
                          <span className="font-bold text-on-surface">#{h.id.slice(0, 8)} (this run)</span>
                        ) : (
                          <Link to={`/app/etl/${h.id}`} className="font-semibold text-primary hover:underline">
                            #{h.id.slice(0, 8)}
                          </Link>
                        )}
                      </td>
                      <td className="px-space-lg py-3 font-code-mono">{h.attempt}</td>
                      <td className="px-space-lg py-3">
                        <StatusPill status={h.status} />
                      </td>
                      <td className="px-space-lg py-3 text-on-surface-variant" title={fmtDateTime(h.createdAt)}>
                        {relativeTime(h.createdAt)}
                      </td>
                      <td className="px-space-lg py-3 text-right font-code-mono">{h.finishedAt ? fmtDuration(durationBetween(h.createdAt, h.finishedAt)) : '—'}</td>
                      <td className="px-space-lg py-3 text-right font-code-mono">{fmtInt(h.rowsLoaded)}</td>
                      <td className={cx('px-space-lg py-3 text-right font-code-mono', h.rowsRejected ? 'text-error' : 'text-outline')}>{fmtInt(h.rowsRejected)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Sticky control bar */}
          <div className="sticky bottom-4 z-30 flex flex-col items-center justify-between gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-xl sm:flex-row">
            <div className="flex w-full flex-wrap items-center gap-space-md sm:w-auto">
              {active ? (
                <button
                  type="button"
                  disabled={!canCancel || cancel.isPending}
                  onClick={() => setCancelOpen(true)}
                  title={
                    job.cancelRequested ? 'Cancellation already requested' : loadCommitted ? 'Data has already been committed to PostgreSQL; cancellation is no longer possible' : 'Stop the job before the load commit'
                  }
                  className="flex items-center gap-1.5 rounded-lg bg-surface px-space-md py-2.5 font-body-sm text-body-sm font-semibold text-error transition-all hover:bg-error-container disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-surface"
                >
                  <Icon name="stop_circle" className="text-body-md" /> {job.cancelRequested ? 'Cancel Requested' : 'Cancel Pipeline'}
                </button>
              ) : (
                <Button variant="secondary" icon="replay" loading={retry.isPending} onClick={() => retry.mutate()} title={job.status === 'SUCCEEDED' ? 'Re-run the pipeline with the current rules (creates a new dataset version)' : 'Start a new attempt'}>
                  {job.status === 'SUCCEEDED' ? 'Re-process' : 'Retry'}
                </Button>
              )}
              <UnavailableButton icon="pause" reason="Pausing a running ETL job is not supported; jobs run to completion or can be cancelled before the load commit." className="bg-surface py-2.5">
                Pause Execution
              </UnavailableButton>
              <Link to={`/app/analysis/${job.datasetId}`} className="flex items-center gap-1.5 rounded-lg bg-surface px-space-md py-2.5 font-body-sm text-body-sm font-semibold text-on-surface transition-all hover:bg-surface-container">
                <Icon name="visibility" className="text-body-md text-outline" /> View Transformation Rules
              </Link>
              {active && loadCommitted && <span className="font-body-sm text-label-sm text-on-surface-variant">Data is committed — cancellation is no longer possible.</span>}
            </div>
            <div className="flex w-full items-center justify-end gap-space-md sm:w-auto">
              <div className="hidden flex-col text-right font-label-sm text-label-sm text-on-surface-variant md:flex">
                <span className="font-semibold text-on-surface">{dashboardReady ? 'Dashboard generated' : job.status === 'FAILED' ? 'No dashboard (job failed)' : job.status === 'CANCELLED' ? 'No dashboard (cancelled)' : 'Dashboard pending'}</span>
                <span>{dashboardReady ? 'Open the executive view' : active ? `Available after the ${STAGE_LABELS.DASHBOARD} stage` : '—'}</span>
              </div>
              {dashboardReady ? (
                <Link to={`/app/dashboards/${job.dashboardId}`} className="flex items-center gap-space-sm rounded-lg bg-primary px-space-xl py-3 font-body-sm text-body-sm font-semibold text-on-primary shadow-sm transition-all hover:bg-primary-container">
                  <span className="relative flex h-2 w-2">
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-secondary-fixed" />
                  </span>
                  <span>Open Generated Dashboard</span>
                  <Icon name="arrow_forward" className="text-body-md" />
                </Link>
              ) : (
                <button type="button" disabled className="flex cursor-not-allowed items-center gap-space-sm rounded-lg bg-primary-container/40 px-space-xl py-3 font-body-sm text-body-sm font-semibold text-on-primary opacity-80 shadow-sm">
                  {active && (
                    <span className="relative flex h-2 w-2">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-secondary-fixed opacity-75" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-secondary-fixed" />
                    </span>
                  )}
                  <span>Open Generated Dashboard{active ? ` (${job.progress}%)` : ''}</span>
                  <Icon name="arrow_forward" className="text-body-md" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <Modal
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Cancel this ETL job?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCancelOpen(false)}>
              Keep running
            </Button>
            <Button variant="destructive" icon="stop_circle" loading={cancel.isPending} onClick={() => cancel.mutate()}>
              Cancel pipeline
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-space-sm font-body-sm text-body-sm text-on-surface-variant">
          <p>{job.status === 'QUEUED' ? 'The job has not started yet and will be removed from the queue.' : 'The worker will stop at the next checkpoint before the PostgreSQL load commit. Nothing will be written to the warehouse.'}</p>
          <p>Once the load stage has committed, cancellation is no longer possible.</p>
        </div>
      </Modal>
    </UserShell>
  );
}
