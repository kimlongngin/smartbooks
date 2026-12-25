import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminShell, UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { DatabaseSqlModal } from '@/components/DatabaseSqlModal';
import { DatasetDataEntryModal } from '@/components/DatasetDataEntryModal';
import { Button, EmptyState, ErrorState, Icon, Modal, Pagination, Skeleton, StatusPill, UnavailableButton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtBytes, fmtDateTime, fmtInt, fmtPercent, relativeTime } from '@/lib/format';
import { toast } from '@/stores';

interface Job {
  id: string;
  status: string;
  progress: number;
  currentStage: string | null;
  rowsLoaded: number;
  rowsRejected: number;
  createdAt: string;
  finishedAt: string | null;
}
interface DatasetLite {
  id: string;
  name: string;
  sheetName: string;
  status: string;
  rowCount: number;
  columnCount: number;
  qualityScore: number | null;
  classification: string | null;
  dashboards: { id: string; title: string; status: string }[];
  etlJobs: Job[];
}
interface FileRow {
  id: string;
  originalName: string;
  extension: string;
  sizeBytes: number;
  status: string;
  sheets: { name: string; dataRowCount: number; columnCount: number; headerRow: number }[];
  errorMessage: string | null;
  createdAt: string;
  sha256: string;
  owner: { id: string; name: string; email: string };
  datasets: DatasetLite[];
}
interface Rejected {
  id: number;
  rowNumber: number;
  stage: string;
  reason: string;
  rawData: Record<string, unknown>;
}

type Tab = 'all' | 'ready' | 'ingesting' | 'quarantine';

function classify(f: FileRow): Tab[] {
  const ds = f.datasets[0];
  const job = ds?.etlJobs[0];
  const tags: Tab[] = ['all'];
  if (ds?.status === 'READY') tags.push('ready');
  if (job && ['QUEUED', 'RUNNING'].includes(job.status)) tags.push('ingesting');
  if (f.status === 'FAILED' || job?.status === 'FAILED' || (job?.rowsRejected ?? 0) > 0) tags.push('quarantine');
  return tags;
}

function fileStatus(f: FileRow) {
  if (f.status === 'FAILED') return { s: 'FAILED', l: 'Parse failed' };
  const ds = f.datasets[0];
  const job = ds?.etlJobs[0];
  if (!ds) return { s: 'PARSED', l: 'Staged · no dataset' };
  if (job && ['QUEUED', 'RUNNING'].includes(job.status)) return { s: 'RUNNING', l: `Processing ${job.progress}%` };
  if (job?.status === 'FAILED') return { s: 'FAILED', l: 'ETL failed' };
  if (ds.status === 'READY') return { s: 'READY', l: job?.rowsRejected ? `Loaded · ${job.rowsRejected} quarantined` : 'Ingested' };
  return { s: ds.status, l: ds.status === 'PROFILED' ? 'Profiled · awaiting ETL' : ds.status };
}

export default function UploadHistoryPage({ scope }: { scope: 'user' | 'admin' }) {
  const Shell = scope === 'admin' ? AdminShell : UserShell;
  const nav = useNavigate();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState<Tab>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inspectTab, setInspectTab] = useState<'preview' | 'schema' | 'quarantine'>('preview');
  const [qPage, setQPage] = useState(1);
  const [toDelete, setToDelete] = useState<FileRow | null>(null);
  const [groupBy, setGroupBy] = useState<'none' | 'storage' | 'owner' | 'status'>('none');
  const [viewMode, setViewMode] = useState<'TABLE' | 'GRID'>('TABLE');
  const [sqlDataset, setSqlDataset] = useState<{ id: string; name: string } | null>(null);
  const [entryDataset, setEntryDataset] = useState<{ id: string; name: string } | null>(null);
  const jobLink = (id: string) => (scope === 'admin' ? `/admin/pipelines/${id}` : `/app/etl/${id}`);

  const files = useQuery({
    queryKey: ['uploads', scope, { q, status, page }],
    queryFn: () => api<{ items: FileRow[]; total: number; page: number; pageSize: number }>('/uploads', { query: { q, status, page, pageSize: 20, scope: scope === 'admin' ? 'all' : undefined } }),
    placeholderData: (p) => p,
    refetchInterval: (qq) => (qq.state.data?.items.some((f) => classify(f).includes('ingesting')) ? 3000 : 30000),
  });
  const running = useQuery({
    queryKey: ['etl', 'jobs', 'running-count', scope],
    queryFn: () => api<{ total: number }>('/etl/jobs', { query: { status: 'RUNNING', pageSize: 1, scope: scope === 'admin' ? 'all' : undefined } }),
    refetchInterval: 10000,
  });
  const totals = useQuery({
    queryKey: ['history-totals', scope],
    queryFn: async () => {
      if (scope === 'admin') {
        const o = await api<{ rowsLoadedTotal: number; rowsRejectedTotal: number; jobs24h: Record<string, number> }>('/admin/overview');
        return { loaded: o.rowsLoadedTotal, rejected: o.rowsRejectedTotal };
      }
      const o = await api<{ kpis: { rowsLoaded: number; rowsRejected: number; bytesUploaded: number } }>('/me/overview');
      return { loaded: o.kpis.rowsLoaded, rejected: o.kpis.rowsRejected };
    },
  });

  const items = files.data?.items ?? [];
  const visible = items.filter((f) => classify(f).includes(tab));

  const groupedVisible = useMemo(() => {
    if (groupBy === 'none') return [{ label: '', rows: visible }];
    const map = new Map<string, FileRow[]>();
    for (const f of visible) {
      const ds = f.datasets[0];
      const key =
        groupBy === 'storage'
          ? ds?.classification === 'beverage_sales'
            ? 'sales.sale (3NF)'
            : ds
              ? 'ds.dataset_rows (Generic)'
              : 'Pending Dataset Definition'
          : groupBy === 'owner'
            ? f.owner.name
            : fileStatus(f).l;
      map.set(key, [...(map.get(key) ?? []), f]);
    }
    return [...map.entries()].map(([label, rows]) => ({ label, rows }));
  }, [visible, groupBy]);

  const selected = items.find((f) => f.id === selectedId) ?? null;
  const selDs = selected?.datasets[0];
  const selJob = selDs?.etlJobs[0];
  const previewSheet = selDs?.sheetName ?? selected?.sheets.find((s) => s.dataRowCount > 0)?.name;

  const preview = useQuery({
    queryKey: ['sheet-preview', selected?.id, previewSheet, 'history'],
    queryFn: () =>
      api<{ headers: string[]; totalRows: number; rows: { rowNumber: number; values: unknown[] }[]; columns: { name: string; inferredType: string; semanticRole: string; nullCount: number; canonicalField: string | null }[] }>(
        `/uploads/${selected!.id}/sheets/${encodeURIComponent(previewSheet!)}/preview`,
        { query: { limit: 8 } },
      ),
    enabled: Boolean(selected && previewSheet && selected.status !== 'FAILED' && inspectTab !== 'quarantine'),
  });
  const quarantine = useQuery({
    queryKey: ['quarantine', selDs?.id, qPage],
    queryFn: () => api<{ items: Rejected[]; total: number; page: number; pageSize: number; jobId: string | null }>(`/datasets/${selDs!.id}/quarantine`, { query: { page: qPage, pageSize: 10 } }),
    enabled: Boolean(selDs),
  });

  const reprocess = useMutation({
    mutationFn: async () => {
      if (selJob && !['QUEUED', 'RUNNING'].includes(selJob.status)) return api<{ job: { id: string } }>(`/etl/jobs/${selJob.id}/retry`, { method: 'POST' });
      return api<{ job: { id: string } }>(`/datasets/${selDs!.id}/etl`, { method: 'POST', body: {} });
    },
    onSuccess: (r) => {
      toast.success('Reprocessing queued');
      void qc.invalidateQueries({ queryKey: ['uploads'] });
      nav(jobLink(r.job.id));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: (id: string) => api(`/uploads/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Upload deleted');
      setToDelete(null);
      setSelectedId(null);
      void qc.invalidateQueries({ queryKey: ['uploads'] });
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      setToDelete(null);
    },
  });

  const exportManifest = () => {
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const rows = items.map((f) => {
      const ds = f.datasets[0];
      const j = ds?.etlJobs[0];
      return [f.id, f.originalName, f.extension, f.sizeBytes, f.sha256, f.owner.email, f.createdAt, f.status, ds?.name, ds?.rowCount, ds?.status, j?.status, j?.rowsLoaded, j?.rowsRejected].map(esc).join(',');
    });
    const csv = ['file_id,file_name,format,size_bytes,sha256,owner,uploaded_at,file_status,dataset,rows,dataset_status,job_status,rows_loaded,rows_quarantined', ...rows].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `upload-manifest-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const t = totals.data;
  const successRate = t && t.loaded + t.rejected > 0 ? t.loaded / (t.loaded + t.rejected) : null;
  const counts = { all: items.length, ready: 0, ingesting: 0, quarantine: 0 } as Record<Tab, number>;
  for (const f of items) for (const c of classify(f)) if (c !== 'all') counts[c]++;

  return (
    <Shell {...(scope === 'admin' ? { section: 'Dataset Management' } : { breadcrumb: 'Processing History' })}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 p-space-lg">
        <AdminHero
          icon="database"
          title={scope === 'admin' ? 'Admin Dataset Management' : 'Upload History & Staging'}
          badge={files.data ? <span className="rounded-full bg-white/15 px-3 py-0.5 font-code-mono text-xs font-bold">{fmtInt(files.data.total)} files</span> : undefined}
          actions={
            <>
              <button
                type="button"
                onClick={exportManifest}
                disabled={!items.length}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-4 text-xs font-bold text-white hover:bg-white/25 disabled:opacity-40"
              >
                <Icon name="download" className="text-[16px]" /> Export Manifest
              </button>
              <Link
                to="/app/upload"
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95"
              >
                <Icon name="cloud_upload" className="text-[17px]" /> Upload New Dataset
              </Link>
            </>
          }
          stats={[
            { icon: 'cloud_done', label: 'Staged Files', value: fmtInt(files.data?.total ?? 0), color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'verified', label: 'Success Rate', value: successRate === null ? '—' : fmtPercent(successRate), color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'dns', label: 'Active ETL', value: fmtInt(running.data?.total ?? 0), color: 'bg-indigo-400/20 text-indigo-200' },
            { icon: 'flag', label: 'Quarantined', value: fmtInt(t?.rejected ?? 0), color: 'bg-rose-500/20 text-rose-300' },
          ]}
        />

        <section className="flex flex-col gap-3 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative min-w-[220px] flex-1">
              <span className="sr-only">Search staged files</span>
              <Icon name="search" className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[17px] text-outline" />
              <input value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} placeholder="Search staged files or datasets…" className="h-9 w-full rounded-full border-none bg-surface-container-low pl-9 pr-4 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </label>
            <select aria-label="Group by" value={groupBy} onChange={(e) => setGroupBy(e.target.value as typeof groupBy)} className="h-9 rounded-full border-none bg-surface-container-low px-3.5 text-xs font-semibold">
              <option value="none">No Grouping</option>
              <option value="storage">Group: Target Storage</option>
              <option value="owner">Group: Owner</option>
              <option value="status">Group: Ingest Status</option>
            </select>
            <select aria-label="File status" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} className="h-9 rounded-full border-none bg-surface-container-low px-3.5 text-xs font-semibold">
              <option value="">All Status</option>
              <option value="PARSED">Parsed</option>
              <option value="FAILED">Failed</option>
            </select>
            <div className="inline-flex rounded-full bg-surface-container-low p-0.5">
              {(
                [
                  { m: 'TABLE', icon: 'table_rows' },
                  { m: 'GRID', icon: 'grid_view' },
                ] as const
              ).map((v) => (
                <button
                  key={v.m}
                  type="button"
                  title={`${v.m} View`}
                  onClick={() => setViewMode(v.m)}
                  className={cx('flex h-8 w-8 items-center justify-center rounded-full transition-colors', viewMode === v.m ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:text-on-surface')}
                >
                  <Icon name={v.icon} className="text-[17px]" />
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5" role="tablist">
              {(
                [
                  ['all', 'All Files'],
                  ['ready', 'Staged & Ready'],
                  ['ingesting', 'Currently Ingesting'],
                  ['quarantine', 'Quarantine & Warnings'],
                ] as [Tab, string][]
              ).map(([k, l]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cx('rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors', tab === k ? 'bg-primary text-white' : k === 'quarantine' ? 'bg-rose-50 text-error hover:bg-rose-100' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container')}>
                  {k === 'quarantine' && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-error align-middle" />}
                  {l} ({counts[k]})
                </button>
              ))}
            </div>
            <span className="font-code-mono text-[11px] text-outline">Click any row to inspect · Use + Add Data or &lt;&gt; SQL per dataset</span>
          </div>
        </section>

        <section className="space-y-4">
          {files.isError ? (
            <div className="rounded-3xl bg-surface-container-lowest p-space-lg shadow-sm">
              <ErrorState error={files.error} onRetry={() => files.refetch()} />
            </div>
          ) : files.isLoading ? (
            <div className="space-y-2 rounded-3xl bg-surface-container-lowest p-space-lg shadow-sm">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 rounded-2xl" />)}</div>
          ) : !visible.length ? (
            <div className="rounded-3xl bg-surface-container-lowest p-space-lg shadow-sm">
              <EmptyState icon="inventory_2" title="No files here" description={items.length ? 'No files in this tab on the current page.' : 'Uploaded files will appear here.'} />
            </div>
          ) : (
            groupedVisible.map((grp) => (
              <div key={grp.label || 'all'} className="space-y-2.5">
                {grp.label && (
                  <div className="flex items-center gap-2 px-1">
                    <span className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">{grp.label}</span>
                    <span className="rounded-full bg-surface-container px-2 py-0.5 font-code-mono text-[10px] font-bold text-outline">{grp.rows.length}</span>
                  </div>
                )}

                {viewMode === 'GRID' ? (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                    {grp.rows.map((f) => {
                      const ds = f.datasets[0];
                      const st = fileStatus(f);
                      return (
                        <div
                          key={f.id}
                          onClick={() => (setSelectedId(f.id), setQPage(1))}
                          className={cx(
                            'group flex cursor-pointer flex-col justify-between gap-3 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 transition-all hover:-translate-y-0.5 hover:shadow-md',
                            selectedId === f.id ? 'ring-2 ring-primary' : 'ring-outline-variant/15 hover:ring-primary/35',
                          )}
                        >
                          <div className="space-y-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2.5">
                                <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl', f.extension === 'csv' ? 'bg-indigo-100 text-indigo-700' : 'bg-emerald-100 text-emerald-700')}>
                                  <Icon name={f.extension === 'csv' ? 'csv' : 'table_view'} className="text-[20px]" />
                                </span>
                                <div className="min-w-0">
                                  <div className="font-code-mono text-[10px] text-outline">
                                    #{f.id.slice(0, 8)} · {f.extension.toUpperCase()} · {fmtBytes(f.sizeBytes)}
                                  </div>
                                  <div className="text-xs font-semibold text-on-surface-variant">{f.owner.name}</div>
                                </div>
                              </div>
                              <StatusPill status={st.s} label={st.l} />
                            </div>
                            <div className="line-clamp-1 text-sm font-bold text-on-surface group-hover:text-primary" title={f.originalName}>
                              {ds?.name ?? f.originalName}
                            </div>
                            <div className="flex items-center justify-between rounded-2xl bg-surface-container-low/70 px-3 py-2 font-code-mono text-[11px]">
                              <span className="text-on-surface">{ds ? `${fmtInt(ds.rowCount)} rows × ${ds.columnCount} cols` : `${f.sheets.length} sheet(s)`}</span>
                              <span className="text-outline">{ds?.classification === 'beverage_sales' ? 'sales.sale (3NF)' : ds ? 'ds.dataset_rows' : 'Staged'}</span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-1 border-t border-outline-variant/15 pt-2.5" onClick={(e) => e.stopPropagation()}>
                            {ds ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEntryDataset({ id: ds.id, name: ds.name })}
                                  className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-50 px-3 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                                >
                                  <Icon name="add" className="text-[14px]" /> Add Data
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSqlDataset({ id: ds.id, name: ds.name })}
                                  className="inline-flex h-8 items-center gap-1 rounded-full bg-indigo-50 px-2.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100"
                                >
                                  <Icon name="code" className="text-[14px]" /> SQL
                                </button>
                              </div>
                            ) : (
                              <Link to="/app/upload" className="inline-flex h-8 items-center gap-1 rounded-full bg-primary-fixed px-3 text-[11px] font-bold text-primary">
                                <Icon name="table_view" className="text-[14px]" /> Define Dataset
                              </Link>
                            )}
                            <div className="flex items-center gap-0.5">
                              {ds && (
                                <Link to={`/app/analysis/${ds.id}`} title="Analyze" className="flex h-8 w-8 items-center justify-center rounded-full text-on-surface-variant hover:bg-surface-container">
                                  <Icon name="query_stats" className="text-[17px]" />
                                </Link>
                              )}
                              <button type="button" title="Delete upload" onClick={() => setToDelete(f)} className="flex h-8 w-8 items-center justify-center rounded-full text-error hover:bg-rose-50">
                                <Icon name="delete" className="text-[17px]" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left">
                        <thead className="bg-surface-container-high/40 font-label-sm text-label-sm uppercase tracking-wider text-on-surface-variant">
                          <tr>
                            <th scope="col" className="px-space-lg py-space-md">File Details</th>
                            <th scope="col" className="px-space-md py-space-md">Size / Rows</th>
                            <th scope="col" className="px-space-md py-space-md">Uploaded By</th>
                            <th scope="col" className="px-space-md py-space-md">Target Storage</th>
                            <th scope="col" className="px-space-md py-space-md">Ingest Status</th>
                            <th scope="col" className="px-space-lg py-space-md text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-outline-variant/10 font-body-sm text-body-sm">
                          {grp.rows.map((f) => {
                            const ds = f.datasets[0];
                            const st = fileStatus(f);
                            return (
                              <tr key={f.id} className={cx('cursor-pointer transition-colors hover:bg-surface-container-low', selectedId === f.id && 'bg-primary-fixed/30')} onClick={() => (setSelectedId(f.id), setQPage(1))}>
                                <td className="px-space-lg py-space-md">
                                  <div className="flex items-center gap-space-md">
                                    <span className={cx('flex h-9 w-9 items-center justify-center rounded-xl', f.extension === 'csv' ? 'bg-primary-fixed text-primary' : 'bg-secondary-fixed/60 text-secondary')}>
                                      <Icon name={f.extension === 'csv' ? 'description' : 'table_view'} />
                                    </span>
                                    <div>
                                      <button type="button" className="text-left font-semibold text-on-surface hover:text-primary" onClick={(e) => (e.stopPropagation(), setSelectedId(f.id))}>
                                        {f.originalName}
                                      </button>
                                      <div className="font-code-mono text-label-sm text-outline">
                                        <span className="text-primary">#{f.id.slice(0, 8)}</span> • {f.extension.toUpperCase()} • {f.sheets.length} sheet{f.sheets.length === 1 ? '' : 's'}
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td className="px-space-md py-space-md font-code-mono text-label-sm">
                                  <div>{fmtBytes(f.sizeBytes)}</div>
                                  <div className="text-on-surface-variant">{ds ? `${fmtInt(ds.rowCount)} rows • ${ds.columnCount} cols` : `${fmtInt(f.sheets.reduce((a, s) => a + s.dataRowCount, 0))} rows`}</div>
                                </td>
                                <td className="px-space-md py-space-md">
                                  <div className="font-semibold text-on-surface">{f.owner.name}</div>
                                  <div className="font-code-mono text-label-sm text-on-surface-variant">{fmtDateTime(f.createdAt)}</div>
                                </td>
                                <td className="px-space-md py-space-md font-code-mono text-label-sm">
                                  {ds?.classification === 'beverage_sales' ? (
                                    <>
                                      <div className="text-on-surface">sales.sale (3NF)</div>
                                      <div className="text-on-surface-variant">via sales.stage_sales</div>
                                    </>
                                  ) : ds ? (
                                    <>
                                      <div className="text-on-surface">ds.dataset_rows</div>
                                      <div className="text-on-surface-variant">generic storage</div>
                                    </>
                                  ) : (
                                    <span className="italic text-outline">Pending dataset definition</span>
                                  )}
                                </td>
                                <td className="px-space-md py-space-md">
                                  <StatusPill status={st.s} label={st.l} />
                                </td>
                                <td className="px-space-lg py-space-md text-right" onClick={(e) => e.stopPropagation()}>
                                  <div className="inline-flex items-center gap-1">
                                    {ds && (
                                      <>
                                        <button
                                          type="button"
                                          title="Add Data / Import Excel Template"
                                          onClick={() => setEntryDataset({ id: ds.id, name: ds.name })}
                                          className="inline-flex h-7 items-center gap-1 rounded-full bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                                        >
                                          <Icon name="add" className="text-[14px]" /> Add Data
                                        </button>
                                        <button
                                          type="button"
                                          title="3NF Database Tables & SQL"
                                          onClick={() => setSqlDataset({ id: ds.id, name: ds.name })}
                                          className="rounded-full p-1.5 text-indigo-700 hover:bg-indigo-50"
                                        >
                                          <Icon name="code" className="text-[18px]" />
                                        </button>
                                        <Link to={`/app/analysis/${ds.id}`} title="Open analysis" aria-label="Open analysis" className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container">
                                          <Icon name="query_stats" className="text-[18px]" />
                                        </Link>
                                      </>
                                    )}
                                    {ds?.etlJobs[0] && (
                                      <Link to={jobLink(ds.etlJobs[0].id)} title="Open ETL job" aria-label="Open ETL job" className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container">
                                        <Icon name="account_tree" className="text-[18px]" />
                                      </Link>
                                    )}
                                    {!ds && f.status !== 'FAILED' && (
                                      <Link to="/app/upload" title="Upload again to select a sheet" aria-label="Select sheet" className="rounded-full p-1.5 text-primary hover:bg-surface-container">
                                        <Icon name="table_view" className="text-[18px]" />
                                      </Link>
                                    )}
                                    <button type="button" title="Delete upload" aria-label="Delete upload" onClick={() => setToDelete(f)} className="rounded-full p-1.5 text-error hover:bg-error-container/40">
                                      <Icon name="delete" className="text-[18px]" />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
          {files.data && (
            <div className="rounded-2xl bg-surface-container-lowest px-space-lg py-space-md shadow-sm ring-1 ring-outline-variant/15">
              <Pagination page={page} pageSize={files.data.pageSize} total={files.data.total} onPage={setPage} label="files" />
            </div>
          )}
        </section>

        {selected && (
          <section className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm" aria-label="Staged file inspector">
            <div className="flex flex-col gap-space-md bg-surface-container-low px-space-lg py-space-lg lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-start gap-space-md">
                <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary text-on-primary">
                  <Icon name="database" className="text-[26px]" />
                </span>
                <div>
                  <h2 className="font-headline-md text-headline-md text-on-surface">Staged Telemetry: {selected.originalName}</h2>
                  <div className="mt-1 flex flex-wrap items-center gap-space-sm font-code-mono text-label-sm text-on-surface-variant">
                    {(selJob?.rowsRejected ?? 0) > 0 && <span className="rounded-full bg-error-container px-space-sm py-0.5 font-semibold text-on-error-container">{selJob!.rowsRejected} Quarantined Rows</span>}
                    {selected.errorMessage && <span className="text-error">{selected.errorMessage}</span>}
                    <span className="text-secondary">
                      <Icon name="verified" className="align-middle text-[14px]" /> SHA-256: {selected.sha256.slice(0, 12)}…{selected.sha256.slice(-4)} (verified at upload)
                    </span>
                    {selJob && <span>Last job {relativeTime(selJob.finishedAt ?? selJob.createdAt)}</span>}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-space-sm">
                {selDs && (
                  <>
                    <Button variant="secondary" icon="add_circle" onClick={() => setEntryDataset({ id: selDs.id, name: selDs.name })}>
                      Add / Import Data
                    </Button>
                    <Button variant="secondary" icon="code" onClick={() => setSqlDataset({ id: selDs.id, name: selDs.name })}>
                      3NF Tables &amp; SQL
                    </Button>
                    <Button variant="secondary" icon="query_stats" onClick={() => nav(`/app/analysis/${selDs.id}`)}>
                      Re-analyze &amp; Review Rules
                    </Button>
                  </>
                )}
                {selJob && (
                  <Button icon="play_circle" onClick={() => nav(jobLink(selJob.id))}>
                    Open ETL Monitor
                  </Button>
                )}
              </div>
            </div>
            <div className="flex gap-space-lg border-b border-surface-container px-space-lg" role="tablist">
              {(
                [
                  ['preview', 'table_view', `Sample Preview${preview.data ? ` (${preview.data.rows.length} of ${fmtInt(preview.data.totalRows)})` : ''}`],
                  ['schema', 'schema', `Schema Mapping${preview.data ? ` (${preview.data.columns.length} cols)` : ''}`],
                  ['quarantine', 'rule', `Quarantine Log${quarantine.data ? ` (${quarantine.data.total} rows)` : ''}`],
                ] as const
              ).map(([k, icon, l]) => (
                <button key={k} type="button" role="tab" aria-selected={inspectTab === k} onClick={() => setInspectTab(k)} className={cx('-mb-px flex items-center gap-1 border-b-2 py-space-md font-body-sm text-body-sm', inspectTab === k ? 'border-primary font-semibold text-primary' : 'border-transparent text-on-surface-variant', k === 'quarantine' && 'text-error')}>
                  <Icon name={icon} className="text-[18px]" /> {l}
                </button>
              ))}
              {scope === 'admin' && selDs && (
                <Link to={`/admin/catalog?datasetId=${selDs.id}`} className="flex items-center gap-1 py-space-md font-body-sm text-body-sm text-on-surface-variant hover:text-primary">
                  <Icon name="lan" className="text-[18px]" /> ETL Lineage Graph
                </Link>
              )}
            </div>
            <div className="p-space-lg">
              {inspectTab !== 'quarantine' && (selected.status === 'FAILED' ? (
                <p className="text-body-sm text-error">{selected.errorMessage ?? 'This file could not be parsed.'}</p>
              ) : preview.isLoading ? (
                <Skeleton className="h-40" />
              ) : preview.isError ? (
                <ErrorState error={preview.error} onRetry={() => preview.refetch()} />
              ) : preview.data && inspectTab === 'preview' ? (
                <div className="overflow-x-auto rounded-lg">
                  <table className="w-full min-w-max text-left font-body-sm text-body-sm">
                    <thead className="bg-surface-container-high/40 font-label-sm text-label-sm uppercase text-on-surface-variant">
                      <tr>
                        <th className="px-space-md py-space-sm">Row</th>
                        {preview.data.headers.map((h) => (
                          <th key={h} className="px-space-md py-space-sm">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.data.rows.map((r) => (
                        <tr key={r.rowNumber} className="hover:bg-surface-container-low">
                          <td className="px-space-md py-space-sm font-code-mono text-label-sm text-primary">{r.rowNumber}</td>
                          {r.values.map((v, i) => (
                            <td key={i} className={cx('whitespace-nowrap px-space-md py-space-sm', typeof v === 'number' && 'text-right font-code-mono')}>
                              {v === null || v === '' ? <span className="text-outline-variant">∅</span> : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 4 }) : String(v)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : preview.data ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-body-sm text-body-sm">
                    <thead className="font-label-sm text-label-sm uppercase text-on-surface-variant">
                      <tr>
                        <th className="py-space-sm">Source column</th>
                        <th>Inferred type</th>
                        <th>Role</th>
                        <th>Canonical field</th>
                        <th>Nulls (sample)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.data.columns.map((c) => (
                        <tr key={c.name} className="border-t border-surface-container">
                          <td className="py-space-sm font-semibold">{c.name}</td>
                          <td className="font-code-mono">{c.inferredType}</td>
                          <td>{c.semanticRole}</td>
                          <td className="font-code-mono text-primary">{c.canonicalField ?? '—'}</td>
                          <td className="font-code-mono">{c.nullCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null)}
              {inspectTab === 'quarantine' &&
                (!selDs ? (
                  <EmptyState icon="rule" title="No dataset yet" description="Quarantine is produced by ETL runs." />
                ) : quarantine.isLoading ? (
                  <Skeleton className="h-32" />
                ) : quarantine.isError ? (
                  <ErrorState error={quarantine.error} onRetry={() => quarantine.refetch()} />
                ) : !quarantine.data?.items.length ? (
                  <EmptyState icon="verified" title="No quarantined rows" description={quarantine.data?.jobId ? 'The latest finished job rejected no rows.' : 'No finished ETL job yet.'} />
                ) : (
                  <div className="space-y-space-md">
                    <div className="flex items-start gap-space-sm rounded-lg bg-error-container/40 p-space-md font-body-sm text-body-sm text-on-error-container">
                      <Icon name="report" className="text-[18px]" />
                      {quarantine.data.total} row(s) were blocked by validation in job #{quarantine.data.jobId?.slice(0, 8)}. They were not loaded; values were never auto-corrected.
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left font-body-sm text-body-sm">
                        <thead className="bg-surface-container-high/40 font-label-sm text-label-sm uppercase text-on-surface-variant">
                          <tr>
                            <th className="px-space-md py-space-sm">Sheet row</th>
                            <th className="px-space-md">Stage</th>
                            <th className="px-space-md">Reason</th>
                            <th className="px-space-md">Raw data</th>
                          </tr>
                        </thead>
                        <tbody>
                          {quarantine.data.items.map((r) => (
                            <tr key={r.id} className="bg-error-container/10">
                              <td className="px-space-md py-space-sm font-code-mono text-error">#{r.rowNumber}</td>
                              <td className="px-space-md">
                                <span className="rounded bg-surface-container px-1.5 py-0.5 font-code-mono text-label-sm">{r.stage}</span>
                              </td>
                              <td className="px-space-md text-on-surface">{r.reason}</td>
                              <td className="max-w-md truncate px-space-md font-code-mono text-label-sm text-on-surface-variant" title={JSON.stringify(r.rawData)}>
                                {JSON.stringify(r.rawData)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <Pagination page={qPage} pageSize={quarantine.data.pageSize} total={quarantine.data.total} onPage={setQPage} label="rows" />
                  </div>
                ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-space-md bg-surface-container-low/60 px-space-lg py-space-md">
              <span className="font-code-mono text-label-sm text-on-surface-variant">
                <Icon name="memory" className="align-middle text-[16px]" /> Engine: Node.js ETL worker (BullMQ) · {selDs ? `${selDs.classification === 'beverage_sales' ? 'sales 3NF' : 'generic'} target` : 'no target yet'}
              </span>
              <div className="flex gap-space-sm">
                <UnavailableButton reason="Cold-storage archival is not implemented.">Archive to Cold Storage</UnavailableButton>
                <Button icon="send" disabled={!selDs || (selJob && ['QUEUED', 'RUNNING'].includes(selJob.status))} loading={reprocess.isPending} onClick={() => reprocess.mutate()}>
                  {selJob ? 'Reprocess Dataset' : 'Run ETL'}
                </Button>
              </div>
            </div>
          </section>
        )}
      </div>
      <Modal
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        title="Delete upload?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setToDelete(null)}>
              Cancel
            </Button>
            <Button variant="destructive" loading={del.isPending} onClick={() => toDelete && del.mutate(toDelete.id)}>
              Delete
            </Button>
          </>
        }
      >
        <p className="font-body-md text-body-md text-on-surface-variant">
          Delete <b>{toDelete?.originalName}</b> from server storage? Files with loaded datasets or active jobs cannot be deleted.
        </p>
      </Modal>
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
    </Shell>
  );
}
