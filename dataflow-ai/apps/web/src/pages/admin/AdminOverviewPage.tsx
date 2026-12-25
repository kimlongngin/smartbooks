import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AdminShell } from '@/components/shells';
import { ErrorState, Icon, Skeleton, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtBytes, fmtCompact, fmtDuration, fmtInt, fmtPercent, relativeTime } from '@/lib/format';
import { toast } from '@/stores';
import { type AuditEntry, type CompanyUsageRow, type FailedJob, type Overview, STAGE_LABELS, downloadText, shortId, sumValues, toCsv } from './AdminOverviewPage/types';

const OVERVIEW_KEY = ['admin', 'overview'];
type TelemetryTab = 'analytics' | 'companies' | 'failed' | 'workers';

export default function AdminOverviewPage() {
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [tab, setTab] = useState<TelemetryTab>('analytics');

  const q = useQuery({
    queryKey: OVERVIEW_KEY,
    queryFn: () => api<Overview>('/admin/overview'),
    refetchInterval: autoRefresh ? 10000 : false,
  });
  const d = q.data;

  const downloadAudit = () => {
    if (!d) return;
    const rows = [
      ['id', 'timestamp', 'actor', 'actor_email', 'action', 'entity_type', 'entity_id', 'ip', 'details'],
      ...d.recentAudit.map((a) => [a.id, a.createdAt, a.actor?.name ?? 'system', a.actor?.email ?? '', a.action, a.entityType, a.entityId ?? '', a.ip ?? '', a.details ? JSON.stringify(a.details) : '']),
    ];
    downloadText(`audit-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`, toCsv(rows), 'text/csv');
    toast.success(`Exported ${d.recentAudit.length} audit events`);
  };

  const failed24 = d?.jobs24h.FAILED ?? 0;

  return (
    <AdminShell section="Admin Overview">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-7 px-space-lg py-space-xl">
        {q.isLoading ? (
          <OverviewSkeleton />
        ) : q.isError || !d ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} title="Could not load admin overview" />
        ) : (
          <>
            {/* ── Krumath-style Dark Hero Banner ── */}
            <HeroBanner
              d={d}
              autoRefresh={autoRefresh}
              isFetching={q.isFetching}
              onToggleRefresh={() => setAutoRefresh((v) => !v)}
              onRefresh={() => q.refetch()}
              onDownloadAudit={downloadAudit}
            />

            {/* ── Compact Failed Alert Strip ── */}
            {failed24 > 0 && !bannerDismissed && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-error/25 bg-error-container/70 px-5 py-3.5 text-on-error-container">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-error text-on-error">
                    <Icon name="crisis_alert" className="text-[20px]" />
                  </span>
                  <div className="flex flex-wrap items-center gap-2 text-base font-semibold">
                    <span>{fmtInt(failed24)} Failed (24h)</span>
                    {d.rejectedRows24h > 0 && (
                      <span className="rounded-full bg-on-error-container/10 px-2.5 py-0.5 font-code-mono text-xs">{fmtInt(d.rejectedRows24h)} quarantined</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTab('failed')}
                    className="inline-flex items-center gap-1.5 rounded-full bg-error px-4 py-1.5 text-sm font-semibold text-on-error shadow-sm hover:opacity-90"
                  >
                    <Icon name="troubleshoot" className="text-[16px]" /> Triage
                  </button>
                  <button
                    type="button"
                    onClick={() => setBannerDismissed(true)}
                    aria-label="Dismiss alert"
                    className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-on-error-container/10"
                  >
                    <Icon name="close" className="text-[18px]" />
                  </button>
                </div>
              </div>
            )}

            {/* ── Krumath-style Featured Action Panel (Soft Card + 2 Dashed Inner Cards) ── */}
            <FeaturedOpsPanel d={d} failed24={failed24} onOpenTab={setTab} />

            {/* ── Krumath-style Icon Module Launcher (Zero Long Descriptions) ── */}
            <ModuleGrid d={d} />

            {/* ── Clean Icon-Tabbed Telemetry Panel ── */}
            <section className="rounded-3xl bg-surface-container-lowest p-6 shadow-sm ring-1 ring-outline-variant/20">
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-outline-variant/15 pb-4">
                <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Telemetry views">
                  {[
                    { key: 'analytics' as const, label: 'Analytics', icon: 'bar_chart' },
                    { key: 'companies' as const, label: 'Companies', icon: 'domain', count: d.companies?.total },
                    { key: 'failed' as const, label: 'Failed Jobs', icon: 'warning', count: d.failedJobs.length, danger: d.failedJobs.length > 0 },
                    { key: 'workers' as const, label: 'Workers & Audit', icon: 'memory', count: d.health.workers.length },
                  ].map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="tab"
                      aria-selected={tab === item.key}
                      onClick={() => setTab(item.key)}
                      className={cx(
                        'inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-all',
                        tab === item.key
                          ? 'bg-primary text-on-primary shadow-sm'
                          : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-on-surface',
                      )}
                    >
                      <Icon name={item.icon} className="text-[18px]" />
                      <span>{item.label}</span>
                      {item.count !== undefined && (
                        <span
                          className={cx(
                            'rounded-full px-2 py-0.5 font-code-mono text-xs',
                            tab === item.key
                              ? 'bg-white/20 text-white'
                              : item.danger
                                ? 'bg-error-container text-error'
                                : 'bg-surface-container-highest text-on-surface',
                          )}
                        >
                          {fmtInt(item.count)}
                        </span>
                      )}
                    </button>
                  ))}
                </div>

                <Link
                  to="/admin/settings?tab=logs&source=audit"
                  className="inline-flex items-center gap-1.5 rounded-full bg-surface-container-low px-3.5 py-1.5 text-xs font-semibold text-primary hover:bg-primary-fixed/40"
                >
                  <Icon name="receipt_long" className="text-[16px]" /> Full Logs
                </Link>
              </div>

              {tab === 'analytics' && (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                  <HourlyChart d={d} />
                  <RunOutcome d={d} />
                </div>
              )}

              {tab === 'companies' && d.companies && <CompaniesUsageSection companies={d.companies} />}
              {tab === 'failed' && <FailedJobsTable jobs={d.failedJobs} failed24={failed24} />}
              {tab === 'workers' && (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                  <WorkerPool d={d} />
                  <AuditStream audit={d.recentAudit} />
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </AdminShell>
  );
}

/* ── 1. Krumath-style Dark Navy Hero Card ── */
function HeroBanner({
  d,
  autoRefresh,
  isFetching,
  onToggleRefresh,
  onRefresh,
  onDownloadAudit,
}: {
  d: Overview;
  autoRefresh: boolean;
  isFetching: boolean;
  onToggleRefresh: () => void;
  onRefresh: () => void;
  onDownloadAudit: () => void;
}) {
  const healthy = d.health.db.ok && d.health.redis.ok;
  const datasetsTotal = sumValues(d.datasets);
  const quickStats = [
    { icon: 'group', label: 'Users', value: fmtInt(d.users.total), color: 'bg-sky-500/20 text-sky-300' },
    { icon: 'domain', label: 'Companies', value: fmtInt(d.companies?.total ?? 0), color: 'bg-indigo-400/20 text-indigo-200' },
    { icon: 'database', label: 'Datasets', value: fmtInt(datasetsTotal), color: 'bg-emerald-500/20 text-emerald-300' },
    { icon: 'memory', label: 'Workers', value: fmtInt(d.health.workers.length), color: 'bg-amber-500/20 text-amber-300' },
  ];

  return (
    <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#141b2d] via-[#1c2541] to-[#24325c] p-6 text-white shadow-tier2 sm:p-8">
      <div className="pointer-events-none absolute -right-16 -top-16 h-64 w-64 rounded-full bg-primary/25 blur-3xl" />
      <div className="relative grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
        <div className="flex flex-col gap-4 lg:col-span-7">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-1 text-xs font-semibold backdrop-blur">
              <span className={cx('h-2 w-2 rounded-full', healthy ? 'animate-pulse bg-emerald-400' : 'bg-rose-400')} />
              {healthy ? 'Healthy' : 'Degraded'}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-3 py-1 font-code-mono text-xs text-white/80">
              <Icon name="bolt" className="text-[14px] text-emerald-300" /> DB {d.health.db.latencyMs ?? '—'}ms
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-3 py-1 font-code-mono text-xs text-white/80">
              <Icon name="dns" className="text-[14px] text-sky-300" /> Redis {d.health.redis.latencyMs ?? '—'}ms
            </span>
          </div>

          <h1 className="text-2xl font-bold tracking-tight sm:text-4xl">Admin Control Center</h1>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <Link
              to="/app/companies"
              className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-[#141b2d] shadow-sm transition-transform hover:-translate-y-0.5"
            >
              <Icon name="domain" className="text-[18px]" />
              Companies
              <Icon name="play_arrow" className="text-[18px]" />
            </Link>
            <Link
              to="/admin/pipelines"
              className="inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-sm transition-transform hover:-translate-y-0.5 hover:bg-primary-container"
            >
              <Icon name="auto_awesome" className="text-[18px]" />
              Pipelines
            </Link>
            <button
              type="button"
              onClick={onDownloadAudit}
              title="Download Audit CSV"
              className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2.5 text-sm font-semibold text-white hover:bg-white/20"
            >
              <Icon name="file_download" className="text-[18px]" />
              CSV
            </button>
            <button
              type="button"
              onClick={onToggleRefresh}
              title={autoRefresh ? 'Auto-refresh: 10s' : 'Auto-refresh: Off'}
              aria-pressed={autoRefresh}
              className={cx(
                'inline-flex items-center gap-1.5 rounded-full px-3.5 py-2.5 font-code-mono text-xs font-semibold',
                autoRefresh ? 'bg-emerald-500/20 text-emerald-200' : 'bg-white/10 text-white/70',
              )}
            >
              <span className={cx('h-2 w-2 rounded-full', autoRefresh ? 'animate-pulse bg-emerald-400' : 'bg-white/40')} />
              {autoRefresh ? '10s' : 'Off'}
            </button>
            <button
              type="button"
              onClick={onRefresh}
              title="Refresh now"
              aria-label="Refresh now"
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
            >
              <Icon name="sync" className={cx('text-[19px]', isFetching && 'animate-spin')} />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:col-span-5">
          {quickStats.map((s) => (
            <div key={s.label} className="flex items-center gap-3 rounded-2xl bg-white/10 p-4 backdrop-blur-sm ring-1 ring-white/10">
              <span className={cx('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', s.color)}>
                <Icon name={s.icon} className="text-[22px]" />
              </span>
              <div className="min-w-0">
                <div className="font-metric-display text-2xl font-bold leading-none">{s.value}</div>
                <div className="mt-1 text-xs font-medium text-white/75">{s.label}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ── 2. Krumath-style Featured Operations Panel (2 Dashed Cards) ── */
function FeaturedOpsPanel({ d, failed24, onOpenTab }: { d: Overview; failed24: number; onOpenTab: (t: TelemetryTab) => void }) {
  const runs = sumValues(d.jobs24h);
  const ok = d.jobs24h.SUCCEEDED ?? 0;
  const companies = d.companies;

  return (
    <section className="rounded-3xl border border-primary/15 bg-gradient-to-br from-surface-container-lowest via-primary-fixed/10 to-secondary-fixed/10 p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-fixed text-primary">
            <Icon name="bolt" className="text-[20px]" />
          </span>
          <h2 className="text-lg font-bold text-on-surface">Quick Operations</h2>
          <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">Live</span>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-container-lowest px-3 py-1 font-code-mono text-xs font-semibold text-primary shadow-sm ring-1 ring-outline-variant/25">
          <Icon name="monitoring" className="text-[16px]" /> {fmtInt(runs)} runs · 24h
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Card 1: Companies */}
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-dashed border-primary/30 bg-surface-container-lowest p-5 transition-all hover:border-primary hover:shadow-md">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-100 text-indigo-600">
                <Icon name="domain" className="text-[24px]" />
              </span>
              <div>
                <div className="text-base font-bold text-on-surface">Companies &amp; Tenants</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-code-mono text-xs text-on-surface-variant">
                  <span className="inline-flex items-center gap-1">
                    <Icon name="check_circle" className="text-[14px] text-secondary" /> {fmtInt(companies?.active ?? 0)} active
                  </span>
                  <span>·</span>
                  <span>{fmtInt(companies?.activeMemberships ?? 0)} members</span>
                </div>
              </div>
            </div>
            <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 font-code-mono text-xs font-bold text-indigo-600">
              {fmtInt(companies?.total ?? 0)}
            </span>
          </div>

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={() => onOpenTab('companies')}
              className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-3 py-1.5 text-xs font-semibold text-on-surface-variant hover:bg-surface-container"
            >
              <Icon name="table_rows" className="text-[15px]" /> Usage
            </button>
            <Link
              to="/app/companies"
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-on-primary shadow-sm hover:bg-primary-container"
            >
              Open <Icon name="arrow_forward" className="text-[16px]" />
            </Link>
          </div>
        </div>

        {/* Card 2: Pipelines & Jobs */}
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-dashed border-rose-300/70 bg-surface-container-lowest p-5 transition-all hover:border-rose-400 hover:shadow-md">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className={cx('flex h-11 w-11 items-center justify-center rounded-xl', failed24 > 0 ? 'bg-rose-100 text-rose-600' : 'bg-emerald-100 text-emerald-600')}>
                <Icon name="schema" className="text-[24px]" />
              </span>
              <div>
                <div className="text-base font-bold text-on-surface">ETL Pipelines</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-code-mono text-xs text-on-surface-variant">
                  <span className="text-secondary">{fmtInt(ok)} OK</span>
                  <span>·</span>
                  <span className={failed24 > 0 ? 'font-bold text-error' : ''}>{fmtInt(failed24)} Failed</span>
                  <span>·</span>
                  <span>{fmtCompact(d.rowsLoadedTotal)} rows</span>
                </div>
              </div>
            </div>
            <span className={cx('rounded-full px-2.5 py-0.5 font-code-mono text-xs font-bold', failed24 > 0 ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700')}>
              {fmtInt(runs)}
            </span>
          </div>

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={() => onOpenTab('failed')}
              className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-3 py-1.5 text-xs font-semibold text-on-surface-variant hover:bg-surface-container"
            >
              <Icon name="warning" className="text-[15px]" /> Failed ({fmtInt(d.failedJobs.length)})
            </button>
            <Link
              to="/admin/pipelines"
              className={cx(
                'inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold text-white shadow-sm',
                failed24 > 0 ? 'bg-rose-600 hover:bg-rose-700' : 'bg-secondary hover:opacity-90',
              )}
            >
              Monitor <Icon name="arrow_forward" className="text-[16px]" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ── 3. Krumath-style Icon Function Grid (Clean Buttons & Icons, Zero Long Text) ── */
function ModuleGrid({ d }: { d: Overview }) {
  const datasetsTotal = sumValues(d.datasets);
  const ready = d.datasets.READY ?? 0;
  const dashTotal = sumValues(d.dashboards);
  const runs = sumValues(d.jobs24h);

  const modules = [
    { to: '/admin/users', label: 'Users', icon: 'group', badge: fmtInt(d.users.total), bg: 'bg-blue-500 text-white', pill: 'bg-blue-50 text-blue-700' },
    { to: '/admin/upload-staging', label: 'Datasets', icon: 'database', badge: `${fmtInt(ready)}/${fmtInt(datasetsTotal)}`, bg: 'bg-emerald-500 text-white', pill: 'bg-emerald-50 text-emerald-700' },
    { to: '/admin/dashboard-builder', label: 'Dashboards', icon: 'analytics', badge: fmtInt(dashTotal), bg: 'bg-violet-500 text-white', pill: 'bg-violet-50 text-violet-700' },
    { to: '/admin/templates', label: 'Templates', icon: 'space_dashboard', badge: fmtInt(d.templateUsage.length), bg: 'bg-amber-500 text-white', pill: 'bg-amber-50 text-amber-700' },
    { to: '/admin/pipelines', label: 'Pipelines', icon: 'schema', badge: `${fmtInt(runs)} (24h)`, bg: 'bg-teal-500 text-white', pill: 'bg-teal-50 text-teal-700' },
    { to: '/admin/schema', label: 'DB Schema', icon: 'table_view', badge: 'Postgres', bg: 'bg-indigo-500 text-white', pill: 'bg-indigo-50 text-indigo-700' },
    { to: '/admin/catalog', label: 'Catalog', icon: 'account_tree', badge: 'Lineage', bg: 'bg-cyan-500 text-white', pill: 'bg-cyan-50 text-cyan-700' },
    { to: '/admin/settings', label: 'Settings', icon: 'settings', badge: `${fmtInt(d.recentAudit.length)} logs`, bg: 'bg-rose-500 text-white', pill: 'bg-rose-50 text-rose-700' },
  ];

  return (
    <section>
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon name="apps" className="text-[22px] text-primary" />
          <h2 className="text-lg font-bold text-on-surface">Admin Modules</h2>
        </div>
        <Link
          to="/app/overview"
          className="inline-flex items-center gap-1.5 rounded-full bg-surface-container-lowest px-3.5 py-1.5 text-xs font-semibold text-on-surface shadow-sm ring-1 ring-outline-variant/25 hover:bg-surface-container-low"
        >
          <Icon name="swap_horiz" className="text-[16px] text-primary" /> User Portal
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {modules.map((m) => (
          <Link
            key={m.to}
            to={m.to}
            className="group flex flex-col justify-between gap-4 rounded-2xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/20 transition-all hover:-translate-y-0.5 hover:shadow-md hover:ring-primary/40"
          >
            <div className="flex items-start justify-between gap-2">
              <span className={cx('flex h-12 w-12 items-center justify-center rounded-2xl shadow-sm transition-transform group-hover:scale-105', m.bg)}>
                <Icon name={m.icon} className="text-[24px]" />
              </span>
              <span className={cx('rounded-full px-2.5 py-0.5 font-code-mono text-xs font-bold', m.pill)}>{m.badge}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-base font-bold text-on-surface">{m.label}</span>
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant transition-colors group-hover:bg-primary group-hover:text-on-primary">
                <Icon name="arrow_forward" className="text-[16px]" />
              </span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-6" role="status" aria-label="Loading overview">
      <Skeleton className="h-48 rounded-3xl" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Skeleton className="h-36 rounded-2xl" />
        <Skeleton className="h-36 rounded-2xl" />
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-28 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}

/* ── Telemetry Sub-Views (Clean & Compact) ── */
function utcHourKey(d: Date) {
  return `${d.toISOString().slice(0, 13)}:00`;
}

function HourlyChart({ d }: { d: Overview }) {
  const [metric, setMetric] = useState<'rows' | 'jobs'>('rows');
  const data = useMemo(() => {
    const by = new Map(d.hourly.map((h) => [h.hour, h]));
    const now = new Date();
    now.setUTCMinutes(0, 0, 0);
    return Array.from({ length: 24 }, (_, i) => {
      const t = new Date(now.getTime() - (23 - i) * 3600000);
      const key = utcHourKey(t);
      const h = by.get(key);
      return { key, label: `${key.slice(11, 13)}:00`, rows: h?.rows ?? 0, jobs: h?.jobs ?? 0, failed: h?.failed ?? 0, avg_s: h?.avg_s ?? null };
    });
  }, [d.hourly]);
  const empty = data.every((x) => x.jobs === 0);

  return (
    <div className="flex flex-col justify-between rounded-2xl bg-surface-container-low/60 p-5 lg:col-span-8">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Icon name="show_chart" className="text-[20px] text-primary" />
          <h3 className="text-base font-bold text-on-surface">Hourly ETL (24h)</h3>
        </div>
        <div className="inline-flex rounded-full bg-surface-container-lowest p-0.5 shadow-sm" role="group" aria-label="Bar metric">
          {(['rows', 'jobs'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={metric === m}
              onClick={() => setMetric(m)}
              className={cx('rounded-full px-3 py-1 text-xs font-semibold', metric === m ? 'bg-primary text-on-primary' : 'text-on-surface-variant')}
            >
              {m === 'rows' ? 'Rows' : 'Jobs'}
            </button>
          ))}
        </div>
      </div>
      <div className="relative h-64 w-full">
        {empty && (
          <div className="absolute inset-0 z-10 flex items-center justify-center">
            <span className="rounded-full bg-surface-container-lowest px-4 py-1.5 text-xs font-medium text-on-surface-variant shadow-sm">No runs in 24h</span>
          </div>
        )}
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 12, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="barGradient" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="#4f46e5" stopOpacity={0.95} />
                <stop offset="100%" stopColor="#4f46e5" stopOpacity={0.25} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#e5ecff" strokeDasharray="4 4" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#777587', fontFamily: 'JetBrains Mono' }} interval={3} axisLine={false} tickLine={false} />
            <YAxis yAxisId="l" tick={{ fontSize: 11, fill: '#777587' }} axisLine={false} tickLine={false} allowDecimals={false} tickFormatter={(v: number) => fmtCompact(v)} width={40} />
            <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 11, fill: '#006a61' }} axisLine={false} tickLine={false} width={36} tickFormatter={(v: number) => `${v}s`} />
            <Tooltip
              contentStyle={{ borderRadius: 10, border: 'none', boxShadow: '0 4px 16px rgba(0,0,0,0.08)', fontSize: 12 }}
              labelFormatter={(l: string) => `${l} UTC`}
              formatter={(v: number | string, name: string) => {
                if (name === 'avg_s') return [v === null ? '—' : fmtDuration(Number(v) * 1000), 'Avg'];
                return [fmtInt(Number(v)), name === 'rows' ? 'Rows' : 'Jobs'];
              }}
            />
            <Bar yAxisId="l" dataKey={metric} fill="url(#barGradient)" radius={[4, 4, 0, 0]} maxBarSize={20}>
              {data.map((x) => (
                <Cell key={x.key} fill={x.failed > 0 ? '#ba1a1a' : 'url(#barGradient)'} />
              ))}
            </Bar>
            <Line yAxisId="r" type="monotone" dataKey="avg_s" stroke="#006a61" strokeWidth={2.5} dot={false} connectNulls />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

const OUTCOME = [
  { key: 'SUCCEEDED', label: 'OK', color: '#006a61', cls: 'bg-secondary', text: 'text-secondary' },
  { key: 'RUNNING', label: 'Running', color: '#4f46e5', cls: 'bg-primary-container', text: 'text-primary' },
  { key: 'QUEUED', label: 'Queued', color: '#777587', cls: 'bg-outline', text: 'text-on-surface-variant' },
  { key: 'FAILED', label: 'Failed', color: '#ba1a1a', cls: 'bg-error', text: 'text-error' },
];

function RunOutcome({ d }: { d: Overview }) {
  const total = sumValues(d.jobs24h);
  const ok = d.jobs24h.SUCCEEDED ?? 0;
  const finished = ok + (d.jobs24h.FAILED ?? 0) + (d.jobs24h.CANCELLED ?? 0);
  const slices = OUTCOME.map((o) => ({ ...o, value: d.jobs24h[o.key] ?? 0 })).filter((o) => o.value > 0);

  return (
    <div className="flex flex-col justify-between rounded-2xl bg-surface-container-low/60 p-5 lg:col-span-4">
      <div>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-on-surface">Outcomes</h3>
          <span className="rounded-full bg-secondary-container px-2.5 py-0.5 font-code-mono text-xs font-bold text-on-secondary-container">
            {finished ? fmtPercent(ok / finished, 0) : '—'}
          </span>
        </div>
        <div className="relative my-3 flex h-36 items-center justify-center">
          <ResponsiveContainer width={140} height={140}>
            <PieChart>
              <Pie data={slices.length ? slices : [{ key: 'none', value: 1, color: '#e5ecff' }]} dataKey="value" nameKey="key" innerRadius={48} outerRadius={62} startAngle={90} endAngle={-270} stroke="none" isAnimationActive={false}>
                {(slices.length ? slices : [{ key: 'none', color: '#e5ecff' }]).map((s) => (
                  <Cell key={s.key} fill={s.color} />
                ))}
              </Pie>
            </PieChart>
          </ResponsiveContainer>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="font-metric-display text-2xl font-bold text-on-surface">{fmtInt(total)}</span>
            <span className="text-[11px] font-semibold uppercase text-outline">24h</span>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {OUTCOME.map((o) => (
            <div key={o.key} className="flex items-center justify-between rounded-xl bg-surface-container-lowest px-3 py-2 text-xs">
              <span className="flex items-center gap-1.5 font-semibold text-on-surface">
                <span className={cx('h-2 w-2 rounded-full', o.cls)} />
                {o.label}
              </span>
              <span className={cx('font-code-mono font-bold', o.text)}>{fmtInt(d.jobs24h[o.key] ?? 0)}</span>
            </div>
          ))}
        </div>
      </div>
      <Link
        to="/admin/pipelines"
        className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-surface-container-lowest py-2 text-xs font-semibold text-primary shadow-sm hover:bg-primary hover:text-on-primary"
      >
        Pipelines <Icon name="arrow_forward" className="text-[15px]" />
      </Link>
    </div>
  );
}

function CompaniesUsageSection({ companies }: { companies: NonNullable<Overview['companies']> }) {
  const qc = useQueryClient();
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED' }) =>
      api(`/admin/companies/${id}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => {
      toast.success('Updated');
      void qc.invalidateQueries({ queryKey: OVERVIEW_KEY });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-outline-variant/20 text-xs uppercase tracking-wider text-outline">
            <th className="px-3 py-2.5">Company</th>
            <th className="px-3 py-2.5">Status</th>
            <th className="px-3 py-2.5 text-right">Members</th>
            <th className="px-3 py-2.5 text-right">Datasets</th>
            <th className="px-3 py-2.5 text-right">Dashboards</th>
            <th className="px-3 py-2.5 text-right">Storage</th>
            <th className="px-3 py-2.5 text-right">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-outline-variant/15">
          {companies.usage.map((c: CompanyUsageRow) => (
            <tr key={c.id} className="hover:bg-surface-container-low/60">
              <td className="px-3 py-3 font-semibold text-on-surface">{c.name}</td>
              <td className="px-3 py-3">
                <span
                  className={cx(
                    'inline-flex rounded-full px-2.5 py-0.5 font-code-mono text-xs font-semibold',
                    c.status === 'ACTIVE' ? 'bg-secondary-fixed text-on-secondary-fixed' : 'bg-error-container text-on-error-container',
                  )}
                >
                  {c.status}
                </span>
              </td>
              <td className="px-3 py-3 text-right font-code-mono">{fmtInt(c.members)}</td>
              <td className="px-3 py-3 text-right font-code-mono">{fmtInt(c.datasets)}</td>
              <td className="px-3 py-3 text-right font-code-mono">{fmtInt(c.dashboards)}</td>
              <td className="px-3 py-3 text-right font-code-mono">{fmtBytes(c.storage_bytes)}</td>
              <td className="px-3 py-3 text-right">
                {c.status !== 'ACTIVE' ? (
                  <button
                    type="button"
                    onClick={() => setStatus.mutate({ id: c.id, status: 'ACTIVE' })}
                    className="inline-flex items-center gap-1 rounded-full bg-secondary-fixed/60 px-3 py-1 text-xs font-semibold text-on-secondary-fixed hover:bg-secondary-fixed"
                  >
                    <Icon name="check_circle" className="text-[15px]" /> Activate
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setStatus.mutate({ id: c.id, status: 'SUSPENDED' })}
                    className="inline-flex items-center gap-1 rounded-full bg-error-container/60 px-3 py-1 text-xs font-semibold text-error hover:bg-error-container"
                  >
                    <Icon name="block" className="text-[15px]" /> Suspend
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FailedJobsTable({ jobs, failed24 }: { jobs: FailedJob[]; failed24: number }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [filter, setFilter] = useState('');
  const [retrying, setRetrying] = useState<Set<string>>(new Set());
  const retry = useMutation({
    mutationFn: (id: string) => api<{ job: { id: string } }>(`/etl/jobs/${id}/retry`, { method: 'POST' }),
    onMutate: (id) => setRetrying((s) => new Set(s).add(id)),
    onSettled: (_d, _e, id) =>
      setRetrying((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      }),
    onSuccess: (r) => {
      toast.success(`Queued #${shortId(r.job.id)}`);
      void qc.invalidateQueries({ queryKey: OVERVIEW_KEY });
      void qc.invalidateQueries({ queryKey: ['etl'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const f = filter.trim().toLowerCase();
  const visible = f ? jobs.filter((j) => [j.id, j.owner?.name, j.dataset?.name, j.errorMessage].some((x) => x?.toLowerCase().includes(f))) : jobs;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-outline" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter jobs…"
            className="h-9 w-64 rounded-full bg-surface-container-low pl-9 pr-4 text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
        </div>
        <span className="font-code-mono text-xs text-outline">{fmtInt(failed24)} failed (24h)</span>
      </div>

      {visible.length === 0 ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl bg-surface-container-low py-10 text-sm font-medium text-on-surface-variant">
          <Icon name="task_alt" className="text-[20px] text-secondary" /> All clear — no failed jobs
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-outline-variant/20 text-xs uppercase tracking-wider text-outline">
                <th className="px-3 py-2">Job</th>
                <th className="px-3 py-2">Dataset</th>
                <th className="px-3 py-2">Stage</th>
                <th className="px-3 py-2">Error</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/15">
              {visible.map((j) => (
                <tr key={j.id} className="cursor-pointer hover:bg-surface-container-low" onClick={() => nav(`/admin/pipelines/${j.id}`)}>
                  <td className="px-3 py-3 font-code-mono font-bold text-error">#{shortId(j.id)}</td>
                  <td className="px-3 py-3 font-medium text-on-surface">{j.dataset?.name ?? '—'}</td>
                  <td className="px-3 py-3">
                    <span className="rounded-full bg-error-container px-2.5 py-0.5 font-code-mono text-xs font-semibold text-on-error-container">
                      {STAGE_LABELS[j.currentStage ?? ''] ?? j.currentStage ?? '—'}
                    </span>
                  </td>
                  <td className="max-w-xs truncate px-3 py-3 font-code-mono text-xs text-error" title={j.errorMessage ?? ''}>
                    {j.errorMessage ?? '—'}
                  </td>
                  <td className="px-3 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center gap-1.5">
                      <Link to={`/admin/pipelines/${j.id}`} className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container hover:bg-surface-container-high" title="Logs">
                        <Icon name="terminal" className="text-[16px]" />
                      </Link>
                      <button
                        type="button"
                        disabled={retrying.has(j.id)}
                        onClick={() => retry.mutate(j.id)}
                        className="inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-xs font-semibold text-on-primary hover:bg-primary-container disabled:opacity-50"
                      >
                        {retrying.has(j.id) ? <Spinner className="text-[14px] text-on-primary" /> : <Icon name="refresh" className="text-[15px]" />}
                        Retry
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function WorkerPool({ d }: { d: Overview }) {
  const { workers, queue } = d.health;
  return (
    <div className="space-y-3 rounded-2xl bg-surface-container-low/60 p-5 lg:col-span-5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon name="memory" className="text-[20px] text-primary" />
          <h3 className="text-base font-bold text-on-surface">Workers</h3>
        </div>
        <span className="rounded-full bg-secondary-fixed px-2.5 py-0.5 font-code-mono text-xs font-bold text-on-secondary-fixed">
          {workers.length} online
        </span>
      </div>

      {workers.length === 0 ? (
        <div className="rounded-xl bg-error-container p-3 text-xs font-semibold text-on-error-container">No active workers</div>
      ) : (
        <ul className="space-y-2">
          {workers.map((w) => (
            <li key={w.workerId} className="flex items-center justify-between rounded-xl bg-surface-container-lowest px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 animate-pulse rounded-full bg-secondary" />
                <span className="font-code-mono font-bold text-on-surface">{w.host}</span>
              </div>
              <div className="flex items-center gap-3 font-code-mono text-on-surface-variant">
                <span>{w.active}/{w.concurrency}</span>
                <span className="text-secondary">{fmtInt(w.processed)} ok</span>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="grid grid-cols-2 gap-2 pt-1">
        <div className="rounded-xl bg-surface-container-lowest p-3 text-center">
          <div className="font-metric-display text-xl font-bold text-on-surface">{fmtInt(queue?.waiting ?? 0)}</div>
          <div className="text-xs text-outline">Waiting</div>
        </div>
        <div className="rounded-xl bg-surface-container-lowest p-3 text-center">
          <div className="font-metric-display text-xl font-bold text-on-surface">{fmtInt(queue?.active ?? 0)}</div>
          <div className="text-xs text-outline">Active</div>
        </div>
      </div>
    </div>
  );
}

function AuditStream({ audit }: { audit: AuditEntry[] }) {
  const [paused, setPaused] = useState<AuditEntry[] | null>(null);
  const items = (paused ?? audit).slice(0, 8);

  return (
    <div className="space-y-3 rounded-2xl bg-surface-container-low/60 p-5 lg:col-span-7">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon name="history" className="text-[20px] text-primary" />
          <h3 className="text-base font-bold text-on-surface">Recent Audit</h3>
        </div>
        <button
          type="button"
          onClick={() => setPaused((p) => (p ? null : audit))}
          className="inline-flex items-center gap-1 rounded-full bg-surface-container-lowest px-3 py-1 text-xs font-semibold text-on-surface-variant shadow-sm hover:text-primary"
        >
          <Icon name={paused ? 'play_arrow' : 'pause'} className="text-[16px]" />
          {paused ? 'Resume' : 'Pause'}
        </button>
      </div>

      {items.length === 0 ? (
        <div className="py-8 text-center text-xs text-outline">No events yet</div>
      ) : (
        <ul className="space-y-2">
          {items.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 rounded-xl bg-surface-container-lowest px-3.5 py-2.5 text-xs">
              <div className="flex min-w-0 items-center gap-2.5">
                <Icon name="check_circle" className="shrink-0 text-[16px] text-secondary" />
                <span className="truncate font-code-mono font-semibold text-primary">{a.action}</span>
                <span className="hidden truncate text-on-surface-variant sm:inline">{a.actor?.name ?? 'System'}</span>
              </div>
              <span className="shrink-0 font-code-mono text-outline">{relativeTime(a.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
