import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, PageLoader } from '@/components/ui';
import {
  cleanFilters,
  DashboardGrid,
  labelContextOf,
  useRecords,
  type DashboardFilters,
  type DashboardResponse,
  type FilterOptionsResponse,
  type QueryResponse,
} from '@/components/dashboard';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime, fmtInt, relativeTime } from '@/lib/format';
import { DateRangeControl, FilterBar } from '@/pages/user/DashboardPage/FilterBar';
import { filtersFromParams, paramsFromFilters } from '@/pages/user/DashboardPage/filterParams';

interface PublicDashboardResp extends DashboardResponse {
  share: {
    label: string | null;
    expiresAt: string | null;
    allowFilters: boolean;
    viewCount: number;
    createdAt: string;
  };
}

export default function PublicDashboardPage() {
  const { token } = useParams<{ token: string }>();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Browser blocked fullscreen
    }
  };

  const dq = useQuery({
    queryKey: ['public-dashboard', token],
    queryFn: () => api<PublicDashboardResp>(`/public/dashboards/${token}`),
    enabled: Boolean(token),
    retry: false,
  });

  const d = dq.data?.dashboard;
  const share = dq.data?.share;
  const hasDataset = Boolean(d?.datasetId);
  const allowFilters = Boolean(share?.allowFilters);

  const multiDefs = useMemo(() => (d?.filters ?? []).filter((f) => f.filterType === 'MULTI_SELECT'), [d?.filters]);
  const dateDef = d?.filters.find((f) => f.filterType === 'DATE_RANGE');
  const multiFields = useMemo(() => multiDefs.map((f) => f.field), [multiDefs]);
  const spKey = sp.toString();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const filters = useMemo(() => (allowFilters ? filtersFromParams(sp, multiFields, !!dateDef) : {}), [allowFilters, spKey, multiFields, dateDef]);
  const setFilters = useCallback((f: DashboardFilters) => setSp((cur) => paramsFromFilters(cur, f), { replace: true }), [setSp]);

  const cleaned = cleanFilters(filters);

  const q = useQuery({
    queryKey: ['public-dashboard', token, 'query', cleaned],
    queryFn: async () => {
      const t0 = performance.now();
      const r = await api<QueryResponse>(`/public/dashboards/${token}/query`, { method: 'POST', body: { filters: cleaned } });
      return { ...r, latencyMs: Math.round(performance.now() - t0) };
    },
    enabled: Boolean(token && hasDataset),
    placeholderData: keepPreviousData,
  });

  const fo = useQuery({
    queryKey: ['public-dashboard', token, 'filter-options'],
    queryFn: () => api<FilterOptionsResponse>(`/public/dashboards/${token}/filter-options`),
    enabled: Boolean(token && hasDataset && allowFilters),
    staleTime: 5 * 60_000,
  });

  const matched = useRecords(d?.id, filters, { page: 1, pageSize: 1 }, hasDataset, token);
  const unfiltered = useRecords(d?.id, {}, { page: 1, pageSize: 1 }, hasDataset, token);
  const ctx = useMemo(() => labelContextOf(d), [d]);

  const onDrill = useCallback(
    (field: string, value: string) => {
      if (!allowFilters || !multiFields.includes(field)) return;
      const cur = filters.categories?.[field] ?? [];
      const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
      setFilters({ ...filters, categories: { ...(filters.categories ?? {}), [field]: next } });
    },
    [allowFilters, filters, multiFields, setFilters],
  );

  if (dq.isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f5f7fc]">
        <PageLoader label="Loading shared dashboard…" />
      </div>
    );
  }

  if (dq.isError || !d || !share) {
    const msg = errorMessage(dq.error);
    const expired = /expired|revoked/i.test(msg);
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#f5f7fc] p-6 text-center">
        <div className="w-full max-w-md rounded-3xl bg-white p-8 shadow-lg ring-1 ring-outline-variant/15">
          <span className={`mx-auto flex h-14 w-14 items-center justify-center rounded-2xl ${expired ? 'bg-amber-100 text-amber-700' : 'bg-rose-100 text-rose-700'}`}>
            <Icon name={expired ? 'timer_off' : 'link_off'} className="text-[30px]" />
          </span>
          <h1 className="mt-4 text-lg font-bold text-on-surface">{expired ? 'Share Link Unavailable' : 'Dashboard Not Found'}</h1>
          <p className="mt-1.5 text-xs text-outline">{msg}</p>
          <Link to="/login" className="mt-5 inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white hover:bg-primary-container">
            <Icon name="login" className="text-[16px]" /> Sign in to AutoBooks
          </Link>
        </div>
      </div>
    );
  }

  const job = dq.data.latestJob;

  return (
    <div className="min-h-screen w-full bg-[#f5f7fc] pb-12">
      {/* Sleek Full-Screen Top Bar */}
      <header className="sticky top-0 z-30 border-b border-outline-variant/15 bg-white/95 px-6 py-3 shadow-xs backdrop-blur-md print:static print:shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm">
              <Icon name="hub" className="text-[20px]" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-base font-bold text-on-surface">{d.title}</h1>
                {share.label && (
                  <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[10px] font-bold text-indigo-700">{share.label}</span>
                )}
                {share.expiresAt && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 font-code-mono text-[10px] font-bold text-amber-800" title={fmtDateTime(share.expiresAt)}>
                    <Icon name="schedule" className="text-[12px]" />
                    Valid until {new Date(share.expiresAt).toLocaleString()}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-outline">
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Live Report
                </span>
                {job && <span>· {fmtInt(job.rowsLoaded)} rows · Updated {relativeTime(job.finishedAt)}</span>}
                {q.data?.latencyMs !== undefined && <span className="font-code-mono">· {q.data.latencyMs}ms</span>}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            {allowFilters && dateDef && hasDataset && (
              <DateRangeControl label={dateDef.label} bounds={fo.data?.dateBounds} filters={filters} onChange={(from, to) => setFilters({ ...filters, dateFrom: from, dateTo: to })} />
            )}
            <button
              type="button"
              onClick={() => void qc.invalidateQueries({ queryKey: ['public-dashboard', token] })}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface-container-low px-3.5 text-xs font-bold text-on-surface hover:bg-surface-container"
            >
              <Icon name="sync" className={`text-[16px] ${q.isFetching ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface-container-low px-3.5 text-xs font-bold text-on-surface hover:bg-surface-container"
            >
              <Icon name="print" className="text-[16px]" />
              Print / PDF
            </button>
            <button
              type="button"
              onClick={toggleFullscreen}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-slate-900 px-4 text-xs font-bold text-white shadow-xs hover:bg-slate-800"
            >
              <Icon name={isFullscreen ? 'fullscreen_exit' : 'fullscreen'} className="text-[17px]" />
              {isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
            </button>
          </div>
        </div>
      </header>

      {/* Edge-to-Edge Full-Screen Dashboard Canvas */}
      <main className="w-full px-6 pt-5">
        {!hasDataset ? (
          <EmptyState icon="database_off" title="No dataset attached" description="This shared dashboard does not have a dataset connected." />
        ) : (
          <div className="space-y-5">
            {allowFilters && (multiDefs.length > 0 || dateDef) && (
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
            )}

            {q.isError && <ErrorState error={q.error} onRetry={() => q.refetch()} title="Dashboard query failed" />}

            {d.widgets.length === 0 ? (
              <EmptyState icon="widgets" title="No widgets configured" />
            ) : (
              <DashboardGrid
                dashboardId={d.id}
                publicToken={token}
                widgets={d.widgets}
                results={q.data?.widgets}
                loading={q.isPending}
                queryError={q.error}
                filters={filters}
                ctx={ctx}
                onDrill={allowFilters ? onDrill : undefined}
                drillFields={allowFilters ? multiFields : []}
                selected={filters.categories}
              />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
