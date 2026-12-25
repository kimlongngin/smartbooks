import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

const COLORS = ['#4f46e5', '#10b981', '#f59e0b', '#ec4899', '#0ea5e9', '#8b5cf6'];

interface AnalyticsResp {
  form: { id: string; name: string; nameKm: string | null; status: string };
  mapping: { id: string; title: string; lastSyncedAt: string | null; syncedRowCount: number; dimensions: { key: string; label: string }[] } | null;
  rowCount: number;
  kpis: { key: string; label: string; format: string; value: number }[];
  charts: { id: string; type: 'BAR' | 'LINE' | 'DONUT'; title: string; data: { name: string; value: number }[] }[];
  filterValues: Record<string, string[]>;
  recentRows: { id: string; recordDate: string; dimensions: Record<string, string>; measures: Record<string, number> }[];
}

function fmtKpi(value: number, format: string) {
  if (format === 'currency_usd') return `$${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  if (format === 'currency_khr') return `${Math.round(value).toLocaleString()} ៛`;
  if (format === 'integer') return fmtInt(value);
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export default function SmartFormAnalyticsPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [dimKey, setDimKey] = useState('');
  const [dimVal, setDimVal] = useState('');

  const q = useQuery({
    queryKey: ['forms', 'analytics', id, activeCompany?.id, dateFrom, dateTo, dimKey, dimVal],
    queryFn: () =>
      api<AnalyticsResp>(`/forms/${id}/analytics`, {
        query: {
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          dimensionKey: dimKey || undefined,
          dimensionValue: dimVal || undefined,
        },
      }),
    enabled: Boolean(id),
  });

  const syncMut = useMutation({
    mutationFn: () => api<{ synced: number }>(`/forms/${id}/analytics/sync`, { method: 'POST' }),
    onSuccess: (res) => {
      toast.success(`ETL synced ${res.synced} approved record(s) idempotently`);
      void qc.invalidateQueries({ queryKey: ['forms', 'analytics', id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const d = q.data;
  const dims = d?.mapping?.dimensions ?? [];

  return (
    <UserShell breadcrumb={`Analytics · ${d?.form.name ?? 'Smart Form'}`}>
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-space-lg py-space-xl">
        {q.isLoading ? (
          <Skeleton className="h-96 rounded-3xl" />
        ) : q.isError || !d ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Link to="/app/forms" className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/20 hover:bg-primary hover:text-white">
                  <Icon name="arrow_back" className="text-[18px]" />
                </Link>
                <div>
                  <h1 className="text-xl font-bold text-on-surface">{d.mapping?.title ?? `${d.form.name} Analytics`}</h1>
                  <p className="text-xs text-outline">
                    Live PostgreSQL ETL data · {fmtInt(d.rowCount)} synced record(s)
                    {d.mapping?.lastSyncedAt ? ` · Last sync ${new Date(d.mapping.lastSyncedAt).toLocaleString()}` : ''}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={syncMut.isPending}
                  onClick={() => syncMut.mutate()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface-container px-4 text-xs font-bold text-on-surface hover:bg-surface-container-high"
                >
                  <Icon name="sync" className="text-[16px]" /> {syncMut.isPending ? 'Syncing…' : 'Sync ETL'}
                </button>
                <Link to={`/app/forms/${id}/submissions`} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface-container px-4 text-xs font-bold text-on-surface hover:bg-surface-container-high">
                  <Icon name="table_chart" className="text-[16px]" /> Records
                </Link>
                <Link to={`/app/forms/${id}/submit`} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white hover:bg-primary-container">
                  <Icon name="add" className="text-[16px]" /> Add Record
                </Link>
              </div>
            </div>

            {/* Live Date & Dimension Filters */}
            <div className="flex flex-wrap items-center gap-2.5 rounded-2xl bg-surface-container-lowest p-3.5 shadow-sm ring-1 ring-outline-variant/15">
              <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="h-9 rounded-full bg-surface-container-low px-3 text-xs" />
              <span className="text-xs text-outline">to</span>
              <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="h-9 rounded-full bg-surface-container-low px-3 text-xs" />
              {dims.length > 0 && (
                <>
                  <select value={dimKey} onChange={(e) => (setDimKey(e.target.value), setDimVal(''))} className="h-9 rounded-full bg-surface-container-low px-3 text-xs font-semibold">
                    <option value="">Filter Dimension…</option>
                    {dims.map((dm) => (
                      <option key={dm.key} value={dm.key}>{dm.label}</option>
                    ))}
                  </select>
                  {dimKey && (
                    <select value={dimVal} onChange={(e) => setDimVal(e.target.value)} className="h-9 rounded-full bg-surface-container-low px-3 text-xs font-semibold">
                      <option value="">All Values</option>
                      {(d.filterValues[dimKey] ?? []).map((v) => (
                        <option key={v} value={v}>{v}</option>
                      ))}
                    </select>
                  )}
                </>
              )}
            </div>

            {d.rowCount === 0 ? (
              <div className="rounded-3xl border border-dashed border-outline-variant/40 bg-surface-container-lowest py-14 text-center text-xs text-outline">
                No approved analytical records yet. Submit and approve a form entry to automatically populate KPIs and charts.
              </div>
            ) : (
              <>
                {/* KPI Cards */}
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  {d.kpis.map((k, idx) => (
                    <div key={k.key} className="rounded-2xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
                      <div className="text-xs font-semibold text-outline">{k.label}</div>
                      <div className="mt-1.5 font-metric-display text-2xl font-black" style={{ color: COLORS[idx % COLORS.length] }}>
                        {fmtKpi(k.value, k.format)}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Auto-Generated Charts */}
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {d.charts.map((c) => (
                    <div key={c.id} className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                      <h3 className="mb-3 text-sm font-bold text-on-surface">{c.title}</h3>
                      <div className="h-64 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          {c.type === 'LINE' ? (
                            <LineChart data={c.data}>
                              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                              <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                              <YAxis tick={{ fontSize: 11 }} />
                              <Tooltip />
                              <Line type="monotone" dataKey="value" stroke="#4f46e5" strokeWidth={2.5} dot={{ r: 3 }} />
                            </LineChart>
                          ) : c.type === 'DONUT' ? (
                            <PieChart>
                              <Pie data={c.data} dataKey="value" nameKey="name" innerRadius={50} outerRadius={85} paddingAngle={3}>
                                {c.data.map((_, i) => (
                                  <Cell key={i} fill={COLORS[i % COLORS.length]} />
                                ))}
                              </Pie>
                              <Tooltip />
                            </PieChart>
                          ) : (
                            <BarChart data={c.data}>
                              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                              <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                              <YAxis tick={{ fontSize: 11 }} />
                              <Tooltip />
                              <Bar dataKey="value" fill="#4f46e5" radius={[6, 6, 0, 0]} />
                            </BarChart>
                          )}
                        </ResponsiveContainer>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </UserShell>
  );
}
