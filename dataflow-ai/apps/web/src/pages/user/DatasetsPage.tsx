import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExportDropdown } from '@/components/ExportDropdown';
import { DatabaseSqlModal } from '@/components/DatabaseSqlModal';
import { DatasetDataEntryModal } from '@/components/DatasetDataEntryModal';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, ErrorState, Icon, Pagination, Skeleton, StatusPill } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtBytes, fmtDateTime, fmtInt, relativeTime } from '@/lib/format';
import { toast, useAuth } from '@/stores';

interface DatasetItem {
  id: string;
  name: string;
  sheetName: string;
  status: 'DRAFT' | 'PROFILED' | 'PROCESSING' | 'READY' | 'FAILED';
  classification: string;
  rowCount: number;
  columnCount: number;
  qualityScore: number | null;
  updatedAt: string;
  createdAt: string;
  file: { id: string; originalName: string; extension: string; sizeBytes: number } | null;
  owner: { id: string; name: string } | null;
  dashboards: { id: string; title: string; status: string }[];
  etlJobs: { id: string; status: string; progress: number; finishedAt: string | null; rowsLoaded: number | null; rowsRejected: number | null }[];
}

interface ListResponse {
  items: DatasetItem[];
  total: number;
  page: number;
  pageSize: number;
}

const PAGE_SIZE = 50;
const STATUSES = ['READY', 'PROCESSING', 'PROFILED', 'DRAFT', 'FAILED'] as const;
const DS_LABEL: Record<string, string> = {
  DRAFT: 'Draft',
  PROFILED: 'Profiled',
  PROCESSING: 'Processing',
  READY: 'Synced',
  FAILED: 'Failed',
};

interface DomainStyle {
  key: string;
  label: string;
  icon: string;
  bg: string;
  text: string;
  bar: string;
}

const DOMAIN_STYLES: Record<string, DomainStyle> = {
  Sales: { key: 'Sales', label: 'Sales', icon: 'trending_up', bg: 'bg-indigo-100', text: 'text-indigo-700', bar: '#4f46e5' },
  Finance: { key: 'Finance', label: 'Finance', icon: 'account_balance', bg: 'bg-emerald-100', text: 'text-emerald-700', bar: '#059669' },
  Inventory: { key: 'Inventory', label: 'Inventory', icon: 'inventory_2', bg: 'bg-amber-100', text: 'text-amber-700', bar: '#d97706' },
  Retail: { key: 'Retail', label: 'Retail', icon: 'storefront', bg: 'bg-rose-100', text: 'text-rose-700', bar: '#e11d48' },
  HR: { key: 'HR', label: 'HR & Payroll', icon: 'badge', bg: 'bg-cyan-100', text: 'text-cyan-700', bar: '#0891b2' },
  General: { key: 'General', label: 'General Data', icon: 'table_chart', bg: 'bg-slate-100', text: 'text-slate-700', bar: '#64748b' },
};

function inferDomain(d: DatasetItem): DomainStyle {
  const hay = `${d.name} ${d.classification} ${d.file?.originalName ?? ''}`.toLowerCase();
  if (/profit|loss|p&l|asset|turnover|yoy|year-over-year|finance|margin|tax|cash|budget|expense/.test(hay)) return DOMAIN_STYLES.Finance;
  if (/inventory|stock|warehouse|sku|supply/.test(hay)) return DOMAIN_STYLES.Inventory;
  if (/beverage|retail|store|shop|pos/.test(hay)) return DOMAIN_STYLES.Retail;
  if (/sale|revenue|order|invoice|commerce/.test(hay)) return DOMAIN_STYLES.Sales;
  if (/hr|payroll|employee|staff|attendance/.test(hay)) return DOMAIN_STYLES.HR;
  return DOMAIN_STYLES.General;
}

function qualityTone(s: number | null) {
  if (s === null) return { text: 'text-outline', bar: 'bg-slate-300' };
  if (s >= 90) return { text: 'text-emerald-700', bar: 'bg-emerald-500' };
  if (s >= 70) return { text: 'text-amber-700', bar: 'bg-amber-500' };
  return { text: 'text-rose-700', bar: 'bg-rose-500' };
}

function ActionLink({ to, title, icon, primary }: { to: string; title: string; icon: string; primary?: boolean }) {
  return (
    <Link
      to={to}
      title={title}
      aria-label={title}
      className={cx(
        'flex h-8 w-8 items-center justify-center rounded-full transition-colors hover:bg-surface-container',
        primary ? 'bg-primary-fixed/60 text-primary hover:bg-primary-fixed' : 'text-on-surface-variant',
      )}
    >
      <Icon name={icon} className="text-[17px]" />
    </Link>
  );
}

type CollectionKey = 'all' | 'ready' | 'with_dashboard' | 'xlsx' | 'csv' | 'attention';
type GroupByKey = 'none' | 'domain' | 'file' | 'classification' | 'status' | 'owner';
type SortKey = 'updated_desc' | 'rows_desc' | 'quality_desc' | 'name_asc' | 'name_desc';
type DisplayMode = 'GRID' | 'LIST' | 'TABLE';

export default function DatasetsPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [sp, setSp] = useSearchParams();
  const serverQ = sp.get('q') ?? '';
  const serverStatus = sp.get('status') ?? '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);

  const [search, setSearch] = useState(serverQ);
  const [collection, setCollection] = useState<CollectionKey>('all');
  const [domainFilter, setDomainFilter] = useState('');
  const [fileTypeFilter, setFileTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState(serverStatus);
  const [groupBy, setGroupBy] = useState<GroupByKey>(() => (window.localStorage.getItem('nexora-ds-group') as GroupByKey) || 'domain');
  const [sortBy, setSortBy] = useState<SortKey>(() => (window.localStorage.getItem('nexora-ds-sort') as SortKey) || 'updated_desc');
  const [displayMode, setDisplayMode] = useState<DisplayMode>(() => (window.localStorage.getItem('nexora-ds-view') as DisplayMode) || 'GRID');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sqlDataset, setSqlDataset] = useState<{ id: string; name: string } | null>(null);
  const [entryDataset, setEntryDataset] = useState<{ id: string; name: string } | null>(null);

  const setPageParam = (p: number) =>
    setSp((cur) => {
      const n = new URLSearchParams(cur);
      if (p > 1) n.set('page', String(p));
      else n.delete('page');
      return n;
    });

  const updatePref = (patch: { groupBy?: GroupByKey; sortBy?: SortKey; displayMode?: DisplayMode }) => {
    if (patch.groupBy) {
      setGroupBy(patch.groupBy);
      window.localStorage.setItem('nexora-ds-group', patch.groupBy);
    }
    if (patch.sortBy) {
      setSortBy(patch.sortBy);
      window.localStorage.setItem('nexora-ds-sort', patch.sortBy);
    }
    if (patch.displayMode) {
      setDisplayMode(patch.displayMode);
      window.localStorage.setItem('nexora-ds-view', patch.displayMode);
    }
  };

  const list = useQuery({
    queryKey: ['datasets', { page }],
    queryFn: () => api<ListResponse>('/datasets', { query: { page, pageSize: PAGE_SIZE } }),
    refetchInterval: (query) =>
      query.state.data?.items.some((d) => d.status === 'PROCESSING' || ['QUEUED', 'RUNNING'].includes(d.etlJobs[0]?.status ?? '')) ? 4000 : false,
  });

  const retry = useMutation({
    mutationFn: (jobId: string) => api<{ job: { id: string } }>(`/etl/jobs/${jobId}/retry`, { method: 'POST' }),
    onSuccess: (r) => {
      toast.success('ETL job re-queued');
      void qc.invalidateQueries({ queryKey: ['datasets'] });
      return r;
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const allItems = list.data?.items ?? [];

  // Summary metrics & domain counts
  const stats = useMemo(() => {
    const ready = allItems.filter((d) => d.status === 'READY').length;
    const totalRows = allItems.reduce((sum, d) => sum + (d.rowCount || 0), 0);
    const scored = allItems.filter((d) => d.qualityScore !== null);
    const avgQuality = scored.length > 0 ? Math.round(scored.reduce((s, d) => s + (d.qualityScore ?? 0), 0) / scored.length) : 0;
    const withDash = allItems.filter((d) => d.dashboards.length > 0).length;
    const attention = allItems.filter((d) => d.status !== 'READY').length;
    const xlsx = allItems.filter((d) => d.file?.extension?.toLowerCase() !== 'csv').length;
    const csv = allItems.filter((d) => d.file?.extension?.toLowerCase() === 'csv').length;

    const domainCounts = new Map<string, number>();
    for (const d of allItems) {
      const dom = inferDomain(d).key;
      domainCounts.set(dom, (domainCounts.get(dom) ?? 0) + 1);
    }
    return { ready, totalRows, avgQuality, withDash, attention, xlsx, csv, domainCounts };
  }, [allItems]);

  // Filter + Sort
  const filtered = useMemo(() => {
    const qLower = search.trim().toLowerCase();
    const out = allItems.filter((d) => {
      if (collection === 'ready' && d.status !== 'READY') return false;
      if (collection === 'with_dashboard' && d.dashboards.length === 0) return false;
      if (collection === 'xlsx' && d.file?.extension?.toLowerCase() === 'csv') return false;
      if (collection === 'csv' && d.file?.extension?.toLowerCase() !== 'csv') return false;
      if (collection === 'attention' && d.status === 'READY') return false;

      if (domainFilter && inferDomain(d).key !== domainFilter) return false;
      if (statusFilter && d.status !== statusFilter) return false;
      if (fileTypeFilter) {
        const ext = (d.file?.extension ?? '').toLowerCase();
        if (fileTypeFilter === 'csv' && ext !== 'csv') return false;
        if (fileTypeFilter === 'xlsx' && ext === 'csv') return false;
      }

      if (qLower) {
        const hay = `${d.name} ${d.sheetName} ${d.classification} ${d.file?.originalName ?? ''} ${d.owner?.name ?? ''} ${inferDomain(d).label}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      if (sortBy === 'rows_desc') return (b.rowCount || 0) - (a.rowCount || 0);
      if (sortBy === 'quality_desc') return (b.qualityScore ?? -1) - (a.qualityScore ?? -1);
      if (sortBy === 'name_asc') return a.name.localeCompare(b.name);
      if (sortBy === 'name_desc') return b.name.localeCompare(a.name);
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    return out;
  }, [allItems, search, collection, domainFilter, statusFilter, fileTypeFilter, sortBy]);

  // Grouping
  const grouped = useMemo(() => {
    if (groupBy === 'none') return [{ label: '', icon: '', rows: filtered }];
    const map = new Map<string, { icon: string; rows: DatasetItem[] }>();
    for (const d of filtered) {
      let key = 'Other';
      let icon = 'folder';
      if (groupBy === 'domain') {
        const dom = inferDomain(d);
        key = dom.label;
        icon = dom.icon;
      } else if (groupBy === 'file') {
        key = d.file?.originalName ?? 'Direct / Unlinked';
        icon = d.file?.extension === 'csv' ? 'csv' : 'description';
      } else if (groupBy === 'classification') {
        key = d.classification || 'generic';
        icon = 'category';
      } else if (groupBy === 'status') {
        key = DS_LABEL[d.status] ?? d.status;
        icon = d.status === 'READY' ? 'check_circle' : d.status === 'FAILED' ? 'error' : 'pending';
      } else if (groupBy === 'owner') {
        key = d.owner?.name ?? 'Workspace';
        icon = 'person';
      }
      const cur = map.get(key) ?? { icon, rows: [] };
      cur.rows.push(d);
      map.set(key, cur);
    }
    return [...map.entries()].map(([label, v]) => ({ label, icon: v.icon, rows: v.rows }));
  }, [filtered, groupBy]);

  const activeSecondaryFilters = [statusFilter, fileTypeFilter].filter(Boolean).length;

  const renderDatasetActions = (d: DatasetItem) => {
    const job = d.etlJobs[0];
    const dash = d.dashboards.find((x) => x.status === 'PUBLISHED') ?? d.dashboards[0];
    const canRetry = job && ['FAILED', 'CANCELLED', 'SUCCEEDED'].includes(job.status);

    return (
      <div className="inline-flex flex-wrap items-center gap-0.5">
        <button
          type="button"
          title="Add Data / Import Excel Template"
          aria-label="Add Data / Import Excel Template"
          onClick={() => setEntryDataset({ id: d.id, name: d.name })}
          className="flex h-8 w-8 items-center justify-center rounded-full text-primary transition-colors hover:bg-primary-fixed/60"
        >
          <Icon name="add_circle" className="text-[17px]" />
        </button>
        <button
          type="button"
          title="3NF Database Tables & SQL"
          aria-label="3NF Database Tables & SQL"
          onClick={() => setSqlDataset({ id: d.id, name: d.name })}
          className="flex h-8 w-8 items-center justify-center rounded-full text-emerald-700 transition-colors hover:bg-emerald-50"
        >
          <Icon name="code" className="text-[17px]" />
        </button>
        {dash && <ActionLink to={`/app/dashboards/${dash.id}`} title={`Open dashboard: ${dash.title}`} icon="analytics" primary />}
        <ActionLink to={`/app/analysis/${d.id}`} title="Schema & Data Preview" icon="schema" />
        <ExportDropdown
          compact
          label={`Export: ${d.name}`}
          disabled={d.status !== 'READY'}
          disabledReason="Export is available once synced to PostgreSQL"
          items={[
            { label: 'CSV (curated rows)', description: 'As loaded in PostgreSQL', icon: 'csv', onSelect: () => downloadUrl(`/datasets/${d.id}/export`, { format: 'csv' }) },
            { label: 'Excel workbook', description: 'Data + About sheet', icon: 'table_view', iconCls: 'text-secondary', onSelect: () => downloadUrl(`/datasets/${d.id}/export`, { format: 'xlsx' }) },
            ...(dash
              ? [
                  { label: 'Dashboard PDF report', description: dash.title, icon: 'picture_as_pdf', iconCls: 'text-error', onSelect: () => downloadUrl(`/dashboards/${dash.id}/export`, { format: 'pdf' }) },
                  { label: 'Dashboard Excel (KPIs & charts)', description: dash.title, icon: 'monitoring', iconCls: 'text-primary', onSelect: () => downloadUrl(`/dashboards/${dash.id}/export`, { format: 'xlsx' }) },
                ]
              : []),
          ]}
        />
        {job && <ActionLink to={`/app/etl/${job.id}`} title="View ETL Job" icon="account_tree" />}
        {canRetry && (
          <button
            type="button"
            title={job.status === 'SUCCEEDED' ? 'Re-run ETL' : 'Retry ETL'}
            disabled={retry.isPending && retry.variables === job.id}
            onClick={() => retry.mutate(job.id)}
            className="flex h-8 w-8 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-container disabled:opacity-40"
          >
            <Icon name="refresh" className={cx('text-[17px]', retry.isPending && retry.variables === job.id && 'animate-spin')} />
          </button>
        )}
      </div>
    );
  };

  return (
    <UserShell breadcrumb="Datasets">
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-space-lg py-space-lg">
        <AdminHero
          icon="database"
          title="My Datasets"
          badge={list.data ? <span className="rounded-full bg-white/15 px-3 py-0.5 font-code-mono text-xs font-bold">{fmtInt(list.data.total)} datasets</span> : undefined}
          actions={
            <>
              <Link to="/app/upload" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95">
                <Icon name="cloud_upload" className="text-[17px]" /> Upload Data
              </Link>
              <Link to="/app/merge" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white hover:bg-primary-container">
                <Icon name="merge" className="text-[17px]" /> Merge Excel
              </Link>
              <button type="button" onClick={() => list.refetch()} className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25" title="Refresh">
                <Icon name="sync" className={cx('text-[18px]', list.isFetching && 'animate-spin')} />
              </button>
            </>
          }
          stats={[
            { icon: 'check_circle', label: 'Synced', value: fmtInt(stats.ready), color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'table_rows', label: 'Total Rows', value: fmtInt(stats.totalRows), color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'verified', label: 'Avg Quality', value: stats.avgQuality ? `${stats.avgQuality}/100` : '—', color: 'bg-indigo-400/20 text-indigo-200' },
            { icon: 'dashboard', label: 'With BI', value: fmtInt(stats.withDash), color: 'bg-amber-500/20 text-amber-300' },
          ]}
        />

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Navigation: Smart Collections + Auto-Detected Domains */}
          <aside className="space-y-4 lg:col-span-3 xl:col-span-2">
            <div className="rounded-3xl bg-surface-container-lowest p-3 shadow-sm ring-1 ring-outline-variant/15">
              <div className="px-2.5 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-outline">Collections</div>
              {(
                [
                  { k: 'all', icon: 'apps', label: 'All Datasets', count: allItems.length, tint: 'text-indigo-600' },
                  { k: 'ready', icon: 'check_circle', label: 'Synced to Postgres', count: stats.ready, tint: 'text-emerald-600' },
                  { k: 'with_dashboard', icon: 'analytics', label: 'Has Dashboard', count: stats.withDash, tint: 'text-violet-600' },
                  { k: 'xlsx', icon: 'description', label: 'Excel (.xlsx)', count: stats.xlsx, tint: 'text-teal-600' },
                  { k: 'csv', icon: 'csv', label: 'CSV Files', count: stats.csv, tint: 'text-sky-600' },
                  { k: 'attention', icon: 'warning', label: 'Needs Attention', count: stats.attention, tint: 'text-amber-600' },
                ] as const
              ).map((c) => (
                <button
                  key={c.k}
                  type="button"
                  onClick={() => (setCollection(c.k), setDomainFilter(''))}
                  className={cx(
                    'flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-semibold transition-colors',
                    collection === c.k && !domainFilter ? 'bg-primary-fixed font-bold text-primary' : 'text-on-surface-variant hover:bg-surface-container-low',
                  )}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Icon name={c.icon} className={cx('text-[16px]', collection === c.k && !domainFilter ? 'text-primary' : c.tint)} />
                    <span className="truncate">{c.label}</span>
                  </span>
                  {c.count > 0 && <span className="font-code-mono text-[10px] opacity-75">{c.count}</span>}
                </button>
              ))}
            </div>

            <div className="rounded-3xl bg-surface-container-lowest p-3 shadow-sm ring-1 ring-outline-variant/15">
              <div className="px-2.5 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-outline">Data Domains</div>
              <div className="space-y-0.5">
                {Object.values(DOMAIN_STYLES).map((dom) => {
                  const cnt = stats.domainCounts.get(dom.key) ?? 0;
                  if (cnt === 0) return null;
                  const active = domainFilter === dom.key;
                  return (
                    <button
                      key={dom.key}
                      type="button"
                      onClick={() => (setDomainFilter(active ? '' : dom.key), setCollection('all'))}
                      className={cx(
                        'flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-semibold transition-colors',
                        active ? 'bg-primary-fixed font-bold text-primary' : 'text-on-surface-variant hover:bg-surface-container-low',
                      )}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span className={cx('flex h-5 w-5 items-center justify-center rounded-md', dom.bg, dom.text)}>
                          <Icon name={dom.icon} className="text-[13px]" />
                        </span>
                        <span className="truncate">{dom.label}</span>
                      </span>
                      <span className="font-code-mono text-[10px] opacity-75">{cnt}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>

          {/* Main Dataset Workspace */}
          <div className="space-y-4 lg:col-span-9 xl:col-span-10">
            {/* Management Toolbar */}
            <div className="rounded-3xl bg-surface-container-lowest p-3 shadow-sm ring-1 ring-outline-variant/15">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[200px] flex-1">
                  <Icon name="search" className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[17px] text-outline" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search dataset, file, classification, owner…"
                    className="h-9 w-full rounded-full bg-surface-container-low pl-9 pr-8 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                  {search && (
                    <button type="button" onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-outline hover:text-on-surface">
                      <Icon name="close" className="text-[15px]" />
                    </button>
                  )}
                </div>

                <select
                  value={groupBy}
                  onChange={(e) => updatePref({ groupBy: e.target.value as GroupByKey })}
                  className="h-9 rounded-full bg-surface-container-low px-3.5 text-xs font-semibold"
                >
                  <option value="domain">Group: Domain</option>
                  <option value="file">Group: Source File</option>
                  <option value="classification">Group: Classification</option>
                  <option value="status">Group: Status</option>
                  <option value="owner">Group: Owner</option>
                  <option value="none">No Grouping</option>
                </select>

                <select
                  value={sortBy}
                  onChange={(e) => updatePref({ sortBy: e.target.value as SortKey })}
                  className="h-9 rounded-full bg-surface-container-low px-3.5 text-xs font-semibold"
                >
                  <option value="updated_desc">Recently Updated</option>
                  <option value="rows_desc">Most Rows</option>
                  <option value="quality_desc">Highest Quality</option>
                  <option value="name_asc">Name A–Z</option>
                  <option value="name_desc">Name Z–A</option>
                </select>

                <button
                  type="button"
                  onClick={() => setFiltersOpen((v) => !v)}
                  className={cx(
                    'inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition-colors',
                    filtersOpen || activeSecondaryFilters > 0 ? 'bg-primary-fixed text-primary' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container',
                  )}
                >
                  <Icon name="tune" className="text-[16px]" />
                  Filters
                  {activeSecondaryFilters > 0 && (
                    <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-code-mono text-[10px] text-white">
                      {activeSecondaryFilters}
                    </span>
                  )}
                </button>

                <div className="inline-flex rounded-full bg-surface-container-low p-0.5">
                  {(
                    [
                      { m: 'GRID', icon: 'grid_view' },
                      { m: 'LIST', icon: 'view_list' },
                      { m: 'TABLE', icon: 'table_rows' },
                    ] as const
                  ).map((v) => (
                    <button
                      key={v.m}
                      type="button"
                      title={`${v.m} View`}
                      onClick={() => updatePref({ displayMode: v.m })}
                      className={cx('flex h-8 w-8 items-center justify-center rounded-full transition-colors', displayMode === v.m ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:text-on-surface')}
                    >
                      <Icon name={v.icon} className="text-[17px]" />
                    </button>
                  ))}
                </div>
              </div>

              {filtersOpen && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-outline-variant/15 pt-2.5">
                  <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="h-8 rounded-full bg-surface-container-low px-3 text-xs font-semibold">
                    <option value="">All Status</option>
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {DS_LABEL[s]}
                      </option>
                    ))}
                  </select>
                  <select value={fileTypeFilter} onChange={(e) => setFileTypeFilter(e.target.value)} className="h-8 rounded-full bg-surface-container-low px-3 text-xs font-semibold">
                    <option value="">All File Types</option>
                    <option value="xlsx">Excel (.xlsx)</option>
                    <option value="csv">CSV (.csv)</option>
                  </select>
                  {activeSecondaryFilters > 0 && (
                    <button
                      type="button"
                      onClick={() => (setStatusFilter(''), setFileTypeFilter(''))}
                      className="ml-auto inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-bold text-error hover:bg-rose-50"
                    >
                      <Icon name="close" className="text-[14px]" /> Reset
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Content Area */}
            {list.isError ? (
              <ErrorState error={list.error} onRetry={() => list.refetch()} title="Could not load datasets" />
            ) : list.isPending ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {[1, 2, 3, 4, 5, 6].map((i) => (
                  <Skeleton key={i} className="h-48 rounded-3xl" />
                ))}
              </div>
            ) : filtered.length === 0 ? (
              <EmptyState
                icon="database"
                title={search || statusFilter || domainFilter || collection !== 'all' ? 'No datasets match your filters' : 'No datasets yet'}
                description={
                  search || statusFilter || domainFilter || collection !== 'all'
                    ? 'Try adjusting your search, domain, or filters.'
                    : 'Upload an Excel or CSV file to create your first dataset.'
                }
                action={
                  <Link to="/app/upload" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white hover:bg-primary-container">
                    <Icon name="cloud_upload" className="text-[17px]" /> Upload Data
                  </Link>
                }
              />
            ) : (
              <div className="space-y-6">
                {grouped.map((g) => (
                  <div key={g.label || 'all'} className="space-y-3">
                    {g.label && (
                      <div className="flex items-center gap-2 px-1">
                        <Icon name={g.icon} className="text-[16px] text-primary" />
                        <span className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">{g.label}</span>
                        <span className="rounded-full bg-surface-container px-2 py-0.5 font-code-mono text-[10px] font-bold text-outline">{g.rows.length}</span>
                      </div>
                    )}

                    {displayMode === 'GRID' ? (
                      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                        {g.rows.map((d) => {
                          const dom = inferDomain(d);
                          const qt = qualityTone(d.qualityScore);
                          const isCsv = d.file?.extension?.toLowerCase() === 'csv';
                          const dash = d.dashboards.find((x) => x.status === 'PUBLISHED') ?? d.dashboards[0];
                          return (
                            <div
                              key={d.id}
                              className="group flex flex-col justify-between gap-3.5 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 transition-all hover:-translate-y-0.5 hover:shadow-md hover:ring-primary/35"
                            >
                              <div className="space-y-3">
                                {/* Header: Domain Icon + File Type + Status */}
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex items-center gap-2.5">
                                    <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl', dom.bg, dom.text)}>
                                      <Icon name={dom.icon} className="text-[20px]" />
                                    </span>
                                    <div>
                                      <div className="flex items-center gap-1.5">
                                        <span className="text-[11px] font-bold text-on-surface-variant">{dom.label}</span>
                                        <span className="rounded-md bg-surface-container-low px-1.5 py-0.5 font-code-mono text-[10px] font-bold uppercase text-outline">
                                          {isCsv ? 'CSV' : 'XLSX'}
                                        </span>
                                      </div>
                                      <div className="font-code-mono text-[10px] text-outline">
                                        {fmtBytes(d.file?.sizeBytes)} · {relativeTime(d.updatedAt)}
                                      </div>
                                    </div>
                                  </div>
                                  {d.status === 'READY' ? (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-700">
                                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Synced
                                    </span>
                                  ) : (
                                    <StatusPill status={d.status} label={DS_LABEL[d.status]} />
                                  )}
                                </div>

                                {/* Title & File */}
                                <div>
                                  <Link to={`/app/analysis/${d.id}`} title={d.name} className="line-clamp-1 text-sm font-bold text-on-surface transition-colors group-hover:text-primary">
                                    {d.name}
                                  </Link>
                                  <div className="mt-0.5 truncate font-code-mono text-[11px] text-outline" title={d.file?.originalName}>
                                    {d.file?.originalName ?? '—'}
                                    {user?.id !== d.owner?.id && d.owner ? ` · ${d.owner.name}` : ''}
                                  </div>
                                </div>

                                {/* Visual Dimensions & Quality Meter */}
                                <div className="grid grid-cols-3 gap-2 rounded-2xl bg-surface-container-low/70 p-2.5">
                                  <div>
                                    <div className="font-code-mono text-xs font-bold text-on-surface">{fmtInt(d.rowCount)}</div>
                                    <div className="text-[10px] text-outline">Rows</div>
                                  </div>
                                  <div>
                                    <div className="font-code-mono text-xs font-bold text-on-surface">{fmtInt(d.columnCount)}</div>
                                    <div className="text-[10px] text-outline">Columns</div>
                                  </div>
                                  <div>
                                    <div className={cx('font-code-mono text-xs font-bold', qt.text)}>
                                      {d.qualityScore === null ? '—' : `${Math.round(d.qualityScore)}%`}
                                    </div>
                                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                                      <div className={cx('h-full rounded-full', qt.bar)} style={{ width: `${Math.max(0, Math.min(100, d.qualityScore ?? 0))}%` }} />
                                    </div>
                                  </div>
                                </div>
                              </div>

                              {/* Footer Actions */}
                              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant/15 pt-2.5">
                                <div className="flex items-center gap-1.5">
                                  {dash ? (
                                    <Link
                                      to={`/app/dashboards/${dash.id}`}
                                      className="inline-flex h-8 items-center gap-1 rounded-full bg-primary-fixed/80 px-3 text-[11px] font-bold text-primary hover:bg-primary-fixed"
                                    >
                                      <Icon name="analytics" className="text-[14px]" /> View BI
                                    </Link>
                                  ) : (
                                    <Link
                                      to={`/app/analysis/${d.id}`}
                                      className="inline-flex h-8 items-center gap-1 rounded-full bg-surface-container-low px-3 text-[11px] font-bold text-on-surface-variant hover:bg-surface-container"
                                    >
                                      <Icon name="schema" className="text-[14px]" /> Analyze
                                    </Link>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setEntryDataset({ id: d.id, name: d.name })}
                                    className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                                  >
                                    <Icon name="add" className="text-[14px]" /> Add Data
                                  </button>
                                </div>
                                {renderDatasetActions(d)}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : displayMode === 'LIST' ? (
                      <div className="space-y-2">
                        {g.rows.map((d) => {
                          const dom = inferDomain(d);
                          const qt = qualityTone(d.qualityScore);
                          return (
                            <div
                              key={d.id}
                              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-container-lowest px-4 py-3 shadow-sm ring-1 ring-outline-variant/15 transition-colors hover:ring-primary/35"
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-3">
                                <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', dom.bg, dom.text)}>
                                  <Icon name={dom.icon} className="text-[18px]" />
                                </span>
                                <div className="min-w-0">
                                  <Link to={`/app/analysis/${d.id}`} className="block truncate text-sm font-bold text-on-surface hover:text-primary">
                                    {d.name}
                                  </Link>
                                  <div className="truncate font-code-mono text-[11px] text-outline">
                                    {d.file?.originalName ?? '—'} · {fmtInt(d.rowCount)} rows × {fmtInt(d.columnCount)} cols · {relativeTime(d.updatedAt)}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-3">
                                <span className={cx('font-code-mono text-xs font-bold', qt.text)}>
                                  {d.qualityScore === null ? '—' : `${Math.round(d.qualityScore)}/100`}
                                </span>
                                <StatusPill status={d.status} label={DS_LABEL[d.status]} />
                                {renderDatasetActions(d)}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                              <tr>
                                <th className="px-4 py-3">Dataset</th>
                                <th className="px-3 py-3">Domain</th>
                                <th className="px-3 py-3">Dimensions</th>
                                <th className="px-3 py-3">Quality</th>
                                <th className="px-3 py-3">Status</th>
                                <th className="px-3 py-3">Updated</th>
                                <th className="px-4 py-3 text-right">Actions</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-outline-variant/10">
                              {g.rows.map((d) => {
                                const dom = inferDomain(d);
                                const qt = qualityTone(d.qualityScore);
                                return (
                                  <tr key={d.id} className="hover:bg-surface-container-low/40">
                                    <td className="max-w-[280px] px-4 py-3">
                                      <Link to={`/app/analysis/${d.id}`} className="block truncate font-bold text-on-surface hover:text-primary">
                                        {d.name}
                                      </Link>
                                      <div className="truncate font-code-mono text-[10px] text-outline">
                                        {d.file?.originalName ?? '—'} · {fmtBytes(d.file?.sizeBytes)}
                                      </div>
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-3">
                                      <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold', dom.bg, dom.text)}>
                                        <Icon name={dom.icon} className="text-[12px]" /> {dom.label}
                                      </span>
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-3 font-code-mono">
                                      {fmtInt(d.rowCount)} × {fmtInt(d.columnCount)}
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-3">
                                      <span className={cx('font-code-mono font-bold', qt.text)}>
                                        {d.qualityScore === null ? '—' : `${Math.round(d.qualityScore)}/100`}
                                      </span>
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-3">
                                      <StatusPill status={d.status} label={DS_LABEL[d.status]} />
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-3 font-code-mono text-outline" title={fmtDateTime(d.updatedAt)}>
                                      {relativeTime(d.updatedAt)}
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-3 text-right">{renderDatasetActions(d)}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                ))}

                {list.data && list.data.total > PAGE_SIZE && (
                  <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPageParam} label="datasets" />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      <DatabaseSqlModal
        datasetId={sqlDataset?.id}
        datasetName={sqlDataset?.name}
        open={Boolean(sqlDataset)}
        onClose={() => setSqlDataset(null)}
      />
      <DatasetDataEntryModal
        datasetId={entryDataset?.id}
        datasetName={entryDataset?.name}
        open={Boolean(entryDataset)}
        onClose={() => setEntryDataset(null)}
      />
    </UserShell>
  );
}
