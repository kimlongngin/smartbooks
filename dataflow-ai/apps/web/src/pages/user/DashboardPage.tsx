import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, ErrorState, Icon, PageLoader, StatusPill, UnavailableButton } from '@/components/ui';
import { DashboardGrid, labelContextOf, useDashboard, useDashboardQuery, useFilterOptions, useRecords, type DashboardFilters } from '@/components/dashboard';
import { fmtDateTime, fmtInt, relativeTime } from '@/lib/format';
import { toast, useAuth } from '@/stores';
import { DateRangeControl, FilterBar } from './DashboardPage/FilterBar';
import { ExportMenu, exportDashboard } from './DashboardPage/ExportMenu';
import { LineagePanel } from './DashboardPage/LineagePanel';
import { ShareDialog } from './DashboardPage/ShareDialog';
import { DatabaseSqlModal } from '@/components/DatabaseSqlModal';
import { filtersFromParams, paramsFromFilters } from './DashboardPage/filterParams';

/** Re-renders every 30 s so "relative time" labels stay fresh. */
function useTick(ms = 30_000) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export default function DashboardPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { user } = useAuth();
  const [sp, setSp] = useSearchParams();
  const [showLineage, setShowLineage] = useState(true);
  const [shareOpen, setShareOpen] = useState(false);
  const [sqlOpen, setSqlOpen] = useState(false);
  useTick();

  const dq = useDashboard(id);
  const d = dq.data?.dashboard;
  const hasDataset = !!d?.datasetId;
  const multiDefs = useMemo(() => (d?.filters ?? []).filter((f) => f.filterType === 'MULTI_SELECT'), [d?.filters]);
  const dateDef = d?.filters.find((f) => f.filterType === 'DATE_RANGE');
  const multiFields = useMemo(() => multiDefs.map((f) => f.field), [multiDefs]);
  const spKey = sp.toString();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const filters = useMemo(() => filtersFromParams(sp, multiFields, !!dateDef), [spKey, multiFields, dateDef]);
  const setFilters = useCallback((f: DashboardFilters) => setSp((cur) => paramsFromFilters(cur, f), { replace: true }), [setSp]);

  const ctx = useMemo(() => labelContextOf(d), [d]);
  const q = useDashboardQuery(id, filters, hasDataset);
  const fo = useFilterOptions(id, hasDataset);
  const matched = useRecords(id, filters, { page: 1, pageSize: 1 }, hasDataset);
  const unfiltered = useRecords(id, {}, { page: 1, pageSize: 1 }, hasDataset);

  const onDrill = useCallback(
    (field: string, value: string) => {
      if (!multiFields.includes(field)) return;
      const cur = filters.categories?.[field] ?? [];
      const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
      setFilters({ ...filters, categories: { ...(filters.categories ?? {}), [field]: next } });
      const label = multiDefs.find((f) => f.field === field)?.label ?? field;
      toast.info(cur.includes(value) ? `Removed filter ${label}: ${value}` : `Filtered by ${label}: ${value}`);
    },
    [filters, multiFields, multiDefs, setFilters],
  );

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['dashboard', id] });
  };

  if (dq.isPending)
    return (
      <UserShell breadcrumb="My Dashboards">
        <PageLoader label="Loading dashboard…" />
      </UserShell>
    );
  if (dq.isError || !d)
    return (
      <UserShell breadcrumb="My Dashboards">
        <div className="p-space-xl">
          <ErrorState error={dq.error} onRetry={() => dq.refetch()} title="Could not load dashboard" />
        </div>
      </UserShell>
    );

  const isAdmin = user?.role === 'ADMIN';
  const isOwner = user?.id === d.ownerId;
  const job = dq.data.latestJob;
  const latency = q.data?.latencyMs;
  const sub = d.dataset?.storageKind === 'sales_3nf' ? 'PostgreSQL 3NF sales schema' : 'PostgreSQL dataset rows';

  return (
    <UserShell breadcrumb="Analytics Workbench">
      <div className="flex w-full flex-col pb-16">
        {/* Top Command & Breadcrumb Bar */}
        <section className="flex w-full flex-col gap-space-sm bg-surface-container-lowest px-space-xl py-space-md shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-y-space-sm">
            <nav className="flex min-w-0 items-center gap-space-xs font-body-sm text-body-sm text-on-surface-variant" aria-label="Breadcrumb">
              <Link className="transition-colors hover:text-primary" to="/app/dashboards">
                My Dashboards
              </Link>
              {d.dataset && (
                <>
                  <Icon name="chevron_right" className="text-label-sm text-outline" />
                  <Link className="truncate transition-colors hover:text-primary" to={`/app/datasets?q=${encodeURIComponent(d.dataset.name)}`}>
                    {d.dataset.name}
                  </Link>
                </>
              )}
              <Icon name="chevron_right" className="text-label-sm text-outline" />
              <span className="truncate font-semibold text-on-surface" aria-current="page">
                {d.title}
              </span>
            </nav>
            <div className="flex items-center gap-space-sm">
              {hasDataset && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary-fixed/20 px-space-sm py-1 font-code-mono text-label-sm text-on-secondary-fixed" title={`Widgets are queried live from the ${sub}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${q.isError ? 'bg-error' : 'bg-secondary'}`} />
                  Live PostgreSQL query{latency !== undefined ? ` • ${latency}ms` : ''}
                </span>
              )}
              <button type="button" onClick={refresh} disabled={!hasDataset} className="flex items-center gap-1 rounded-lg bg-surface-container-low px-space-md py-1.5 text-body-sm font-semibold text-on-surface transition-colors hover:bg-surface-container disabled:opacity-50">
                <Icon name="sync" className={`text-body-sm ${q.isFetching ? 'animate-spin' : ''}`} />
                <span>Refresh Data</span>
                {q.data && <span className="ml-1 font-label-sm text-label-sm text-outline">{relativeTime(q.data.generatedAt)}</span>}
              </button>
            </div>
          </div>
          {/* Header Main Info and Action Strip */}
          <div className="mt-space-xs flex flex-col justify-between gap-space-md lg:flex-row lg:items-center">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-space-sm">
                <h1 className="font-headline-lg text-headline-lg text-on-surface">{d.title}</h1>
                {d.templateVersion && (
                  <span className="rounded-md bg-primary/10 px-2 py-0.5 font-label-sm text-label-sm uppercase tracking-wide text-primary" title={d.template?.name}>
                    {d.isAutoGenerated ? 'Automated' : 'Template'} V{d.templateVersion.version}
                  </span>
                )}
                {d.status !== 'PUBLISHED' && <StatusPill status={d.status} />}
              </div>
              <p className="mt-0.5 font-body-sm text-body-sm text-on-surface-variant">
                Source: <span className="font-code-mono text-code-mono font-medium text-on-surface">{d.dataset?.file?.originalName ?? '—'}</span>
                {job ? (
                  <>
                    {' '}
                    • Loaded to PostgreSQL <span title={fmtDateTime(job.finishedAt)}>{relativeTime(job.finishedAt)}</span> • {fmtInt(job.rowsLoaded)} verified rows
                    {job.rowsRejected ? ` (${fmtInt(job.rowsRejected)} quarantined)` : ''}
                  </>
                ) : (
                  ' • No successful ETL load yet'
                )}
              </p>
              {d.description && <p className="mt-0.5 max-w-3xl font-body-sm text-body-sm text-outline">{d.description}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-space-sm">
              {dateDef && hasDataset && <DateRangeControl label={dateDef.label} bounds={fo.data?.dateBounds} filters={filters} onChange={(from, to) => setFilters({ ...filters, dateFrom: from, dateTo: to })} />}
              <button
                type="button"
                onClick={() => setShowLineage((s) => !s)}
                aria-pressed={showLineage}
                className="flex items-center gap-1.5 rounded-lg bg-primary-container px-space-md py-2 font-body-sm text-body-sm font-semibold text-on-primary shadow-sm transition-all hover:bg-primary"
              >
                <Icon name="account_tree" className="text-body-md" />
                <span>Data Lineage</span>
              </button>
              {hasDataset && (
                <button
                  type="button"
                  onClick={() => setSqlOpen(true)}
                  className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-space-md py-2 font-body-sm text-body-sm font-semibold text-white shadow-sm transition-all hover:bg-slate-800"
                >
                  <Icon name="database" className="text-body-md text-emerald-400" />
                  <span>3NF Tables &amp; SQL</span>
                </button>
              )}
              {hasDataset && <ExportMenu id={d.id} filters={filters} />}
              {(isOwner || isAdmin) && (
                <button type="button" onClick={() => setShareOpen(true)} className="flex items-center gap-1.5 rounded-lg bg-surface-container-lowest px-space-md py-2 font-body-sm text-body-sm font-medium text-on-surface shadow-sm ring-1 ring-inset ring-outline-variant/30 transition-colors hover:bg-surface-container-low">
                  <Icon name="share" className="text-body-md" />
                  <span>Share</span>
                </button>
              )}
              {isAdmin ? (
                <Link to={`/admin/dashboard-builder/${d.id}`} className="flex items-center gap-1.5 rounded-lg bg-surface-container-high px-space-md py-2 font-body-sm text-body-sm font-medium text-on-surface transition-colors hover:bg-surface-container-highest">
                  <Icon name="dashboard_customize" className="text-body-md" />
                  <span>Edit Dashboard</span>
                </Link>
              ) : (
                <UnavailableButton icon="dashboard_customize" reason="Layout editing is done by administrators in the Dashboard Builder. Ask an admin to change widgets or bindings." className="py-2">
                  Edit Dashboard
                </UnavailableButton>
              )}
            </div>
          </div>
        </section>

        {showLineage && (
          <div className="w-full px-space-xl pt-space-lg">
            <LineagePanel data={dq.data} results={q.data?.widgets} isAdmin={isAdmin} isOwner={isOwner} onClose={() => setShowLineage(false)} />
          </div>
        )}

        {!hasDataset ? (
          <div className="px-space-xl pt-space-lg">
            <EmptyState icon="database_off" title="This dashboard has no dataset" description="Its dataset was removed or never attached, so there is nothing to query." action={<Link className="font-semibold text-primary hover:underline" to="/app/datasets">Go to My Datasets</Link>} />
          </div>
        ) : (
          <>
            {/* Global Filter Controls */}
            <section className="w-full px-space-xl pt-space-lg" aria-label="Dashboard filters">
              <FilterBar
                defs={multiDefs}
                dateDef={dateDef}
                options={fo.data?.options ?? {}}
                optionsLoading={fo.isPending}
                filters={filters}
                onChange={setFilters}
                matched={matched.data?.total ?? null}
                total={unfiltered.data?.total ?? null}
                updating={q.isFetching && !q.isPending}
              />
              {fo.isError && <p className="mt-space-xs font-body-sm text-body-sm text-error">Filter options could not be loaded: {String((fo.error as Error).message)}</p>}
            </section>
            {q.isError && (
              <div className="px-space-xl pt-space-lg">
                <ErrorState error={q.error} onRetry={() => q.refetch()} title="Dashboard queries failed" />
              </div>
            )}
            {/* Widgets on the 12-column grid */}
            <section className="w-full px-space-xl pt-space-lg" aria-label="Dashboard widgets">
              {d.widgets.length === 0 ? (
                <EmptyState icon="widgets" title="No widgets yet" description="This dashboard has no widgets. An administrator can add them in the Dashboard Builder." />
              ) : (
                <DashboardGrid
                  dashboardId={d.id}
                  widgets={d.widgets}
                  results={q.data?.widgets}
                  loading={q.isPending}
                  queryError={q.error}
                  filters={filters}
                  ctx={ctx}
                  onDrill={onDrill}
                  drillFields={multiFields}
                  selected={filters.categories}
                  onExportCsv={() => exportDashboard(d.id, 'csv', filters)}
                />
              )}
            </section>
          </>
        )}
      </div>
      {(isOwner || isAdmin) && <ShareDialog id={d.id} open={shareOpen} onClose={() => setShareOpen(false)} status={d.status} />}
      {hasDataset && <DatabaseSqlModal datasetId={d.datasetId} datasetName={d.dataset?.name ?? d.title} open={sqlOpen} onClose={() => setSqlOpen(false)} />}
    </UserShell>
  );
}
