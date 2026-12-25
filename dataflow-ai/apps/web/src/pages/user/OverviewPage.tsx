import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Area, AreaChart, Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtBytes, fmtInt, relativeTime } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany, useAuth } from '@/stores';

interface Overview {
  company?: { id: string; name: string; displayName: string | null; baseCurrency: string; timezone: string; role: string | null } | null;
  kpis: {
    uploadedFiles: number;
    bytesUploaded: number;
    completedJobs: number;
    failedJobs: number;
    activeJobs: number;
    avgRuntimeSeconds: number | null;
    publishedDashboards: number;
    sharedWithMe: number;
    readyDatasets: number;
    rowsLoaded: number;
    rowsRejected: number;
    loadSuccessRate: number | null;
    lastSync: { at: string; jobId: string; dataset: string } | null;
  };
  recentDashboards: {
    id: string;
    title: string;
    status: string;
    lastViewedAt: string | null;
    updatedAt: string;
    source: string | null;
    kpiCount: number;
    chartCount: number;
    preview: null | { title: string; type: string; dimension: string; metrics: string[]; rows: Record<string, string | number | null>[] };
  }[];
}

interface UploadRow {
  id: string;
  originalName: string;
  extension: string;
  sizeBytes: number;
  status: string;
  sheets: { name: string }[];
  createdAt: string;
  owner: { name: string };
  datasets: {
    id: string;
    status: string;
    rowCount: number;
    columnCount: number;
    dashboards: { id: string }[];
    etlJobs: { id: string; status: string; currentStage: string | null; progress: number }[];
  }[];
}

interface CommerceAnalyticsMini {
  kpis: {
    totalProducts: number;
    lowStockCount: number;
    totalOrders: number;
    orderedRevenue: number;
    collectedCash: number;
    outstandingBalance: number;
  };
}

interface InventoryDashMini {
  kpis: {
    totalOnHand: number;
    totalAvailable: number;
    totalReserved: number;
    lowStockCount: number;
    outOfStockCount?: number;
    totalStockValuation: number;
  };
}

interface SalesInboxMini {
  counts: {
    mine: number;
    unassigned: number;
    open: number;
    won: number;
  };
}

function rowStatus(u: UploadRow, t: (en: string, km: string) => string): { status: string; label: string } {
  if (u.status === 'FAILED') return { status: 'FAILED', label: t('Failed', 'បរាជ័យ') };
  const ds = u.datasets[0];
  if (!ds) return { status: 'PARSED', label: t('Uploaded', 'បានផ្ទុកឡើង') };
  const job = ds.etlJobs[0];
  if (job && (job.status === 'RUNNING' || job.status === 'QUEUED')) return { status: 'RUNNING', label: `${job.progress}%` };
  if (ds.status === 'READY') return { status: 'READY', label: t('Synced', 'បានធ្វើសមកាលកម្ម') };
  if (job?.status === 'FAILED' || ds.status === 'FAILED') return { status: 'FAILED', label: t('Failed', 'បរាជ័យ') };
  if (ds.status === 'PROFILED') return { status: 'PROFILED', label: t('Profiled', 'បានវិភាគ') };
  return { status: ds.status, label: ds.status };
}

const PALETTE = ['#4f46e5', '#006a61', '#6bd8cb', '#3525cd', '#c3c0ff', '#86f2e4'];

function MiniChart({ p }: { p: NonNullable<Overview['recentDashboards'][number]['preview']> }) {
  const m = p.metrics[0];
  const data = p.rows.map((r) => ({ d: String(r[p.dimension]), v: Number(r[m] ?? 0) }));
  if (!data.length) return <div className="flex h-20 items-center justify-center font-code-mono text-xs text-outline">—</div>;
  if (p.type === 'DONUT')
    return (
      <ResponsiveContainer width="100%" height={84}>
        <PieChart>
          <Pie data={data} dataKey="v" nameKey="d" innerRadius={22} outerRadius={36} stroke="none">
            {data.map((_, i) => (
              <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
    );
  if (p.type === 'BAR' || p.type === 'HBAR')
    return (
      <ResponsiveContainer width="100%" height={84}>
        <BarChart data={data.slice(0, 8)}>
          <Bar dataKey="v" radius={[3, 3, 0, 0]}>
            {data.slice(0, 8).map((_, i) => (
              <Cell key={i} fill={i % 2 ? '#006a61' : '#6bd8cb'} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    );
  return (
    <ResponsiveContainer width="100%" height={84}>
      <AreaChart data={data}>
        <defs>
          <linearGradient id="miniGrad" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#4f46e5" stopOpacity={0.25} />
            <stop offset="100%" stopColor="#4f46e5" stopOpacity={0} />
          </linearGradient>
        </defs>
        <Area type="monotone" dataKey="v" stroke="#4f46e5" strokeWidth={2.5} fill="url(#miniGrad)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export default function OverviewPage() {
  const { t } = useI18n();
  const user = useAuth((s) => s.user);
  const activeCompany = useActiveCompany();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState('');

  const overview = useQuery({
    queryKey: ['me', 'overview', activeCompany?.id],
    queryFn: () => api<Overview>('/me/overview'),
    refetchInterval: 20_000,
  });

  const uploads = useQuery({
    queryKey: ['uploads', 'recent', activeCompany?.id],
    queryFn: () => api<{ items: UploadRow[]; total: number }>('/uploads', { query: { pageSize: 20 } }),
    refetchInterval: (q) =>
      q.state.data?.items.some((u) => u.datasets[0]?.etlJobs[0] && ['RUNNING', 'QUEUED'].includes(u.datasets[0].etlJobs[0].status)) ? 3000 : 25_000,
  });

  // Live SME pulse queries (fail silently if module is not enabled for this workspace)
  const commerceQ = useQuery({
    queryKey: ['overview', 'commerce-analytics', activeCompany?.id],
    queryFn: () => api<CommerceAnalyticsMini>('/commerce/analytics'),
    enabled: Boolean(activeCompany?.id),
    retry: false,
    staleTime: 30_000,
  });
  const invQ = useQuery({
    queryKey: ['overview', 'inventory-dash', activeCompany?.id],
    queryFn: () => api<InventoryDashMini>('/commerce/inventory/dashboard'),
    enabled: Boolean(activeCompany?.id),
    retry: false,
    staleTime: 30_000,
  });
  const inboxQ = useQuery({
    queryKey: ['overview', 'sales-inbox', activeCompany?.id],
    queryFn: () => api<SalesInboxMini>('/sales/inbox', { query: { view: 'all', status: 'open' } }),
    enabled: Boolean(activeCompany?.id),
    retry: false,
    staleTime: 25_000,
  });

  const retry = useMutation({
    mutationFn: (jobId: string) => api<{ job: { id: string } }>(`/etl/jobs/${jobId}/retry`, { method: 'POST' }),
    onSuccess: (r) => {
      toast.success(t('ETL re-run queued', 'បានដាក់ដំណើរការ ETL ឡើងវិញ'));
      nav(`/app/etl/${r.job.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['me', 'overview'] });
    void qc.invalidateQueries({ queryKey: ['uploads'] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
  };

  const k = overview.data?.kpis;
  const ck = commerceQ.data?.kpis;
  const ik = invQ.data?.kpis;
  const ic = inboxQ.data?.counts;
  const allRows = uploads.data?.items ?? [];
  const rows = allRows.filter((u) => !statusFilter || rowStatus(u, t).status === statusFilter).slice(0, 5);
  const firstName = user?.name.split(' ')[0] ?? t('Workspace', 'កន្លែងធ្វើការ');
  const companyLabel = activeCompany?.displayName || activeCompany?.name || t('Workspace', 'កន្លែងធ្វើការ');
  const managesWorkspace = user?.role === 'ADMIN' || activeCompany?.myRole === 'OWNER' || activeCompany?.myRole === 'ADMIN';

  const statusFilters = [
    { key: '', label: t('All', 'ទាំងអស់') },
    { key: 'READY', label: t('Synced', 'បានធ្វើសមកាលកម្ម') },
    { key: 'RUNNING', label: t('Running', 'កំពុងដំណើរការ') },
    { key: 'PROFILED', label: t('Profiled', 'បានវិភាគ') },
    { key: 'FAILED', label: t('Failed', 'បរាជ័យ') },
  ];

  // Actionable "Needs Your Attention" items
  const attentionItems: { id: string; icon: string; tone: string; title: string; subtitle: string; to: string; cta: string }[] = [];
  if (ic && ic.unassigned > 0) {
    attentionItems.push({
      id: 'inbox-unassigned',
      icon: 'mark_chat_unread',
      tone: 'bg-indigo-100 text-indigo-700',
      title: t(`${ic.unassigned} unassigned customer chat(s)`, `សារអតិថិជនមិនទាន់ចាត់ចែង ${ic.unassigned}`),
      subtitle: t('Reply or assign to a seller before the lead goes cold.', 'ឆ្លើយតប ឬចាត់ចែងឱ្យអ្នកលក់ដើម្បីកុំឱ្យបាត់បង់អតិថិជន។'),
      to: '/app/sales-inbox',
      cta: t('Open Inbox', 'បើកប្រអប់សារ'),
    });
  }
  if (ik && ik.lowStockCount > 0) {
    attentionItems.push({
      id: 'low-stock',
      icon: 'warning',
      tone: 'bg-amber-100 text-amber-800',
      title: t(
        `${ik.lowStockCount} product(s) below reorder level`,
        `ផលិតផល ${ik.lowStockCount} មានស្តុកទាបជាងកម្រិត`,
      ),
      subtitle: ik.outOfStockCount
        ? t(`${ik.outOfStockCount} out of stock right now — review reorder queue.`, `${ik.outOfStockCount} អស់ពីស្តុក — ពិនិត្យបញ្ជីត្រូវបញ្ជាទិញ។`)
        : t('Review suggested reorder quantities in Stock Management.', 'ពិនិត្យបរិមាណដែលណែនាំឱ្យបញ្ជាទិញបន្ថែម។'),
      to: '/app/stock/inventory',
      cta: t('Manage Stock', 'គ្រប់គ្រងស្តុក'),
    });
  }
  if (ck && ck.outstandingBalance > 0) {
    attentionItems.push({
      id: 'unpaid-balance',
      icon: 'receipt_long',
      tone: 'bg-rose-100 text-rose-700',
      title: t(
        `$${ck.outstandingBalance.toLocaleString()} in unpaid customer invoices`,
        `វិក្កយបត្រអតិថិជនមិនទាន់ទូទាត់ $${ck.outstandingBalance.toLocaleString()}`,
      ),
      subtitle: t('Collect payments or send KHQR payment links.', 'ប្រមូលប្រាក់ ឬផ្ញើតំណភ្ជាប់ទូទាត់ KHQR ។'),
      to: '/app/sales-invoices?tab=unpaid',
      cta: t('View Unpaid', 'មើលមិនទាន់បង់'),
    });
  }
  if (k && k.failedJobs > 0) {
    attentionItems.push({
      id: 'failed-etl',
      icon: 'error',
      tone: 'bg-rose-100 text-rose-700',
      title: t(`${k.failedJobs} failed data sync job(s)`, `ការធ្វើសមកាលកម្មទិន្នន័យបរាជ័យ ${k.failedJobs}`),
      subtitle: t('Inspect upload history and retry the failed ETL run.', 'ពិនិត្យប្រវត្តិផ្ទុកឡើង ហើយព្យាយាមដំណើរការឡើងវិញ។'),
      to: '/app/history',
      cta: t('View History', 'មើលប្រវត្តិ'),
    });
  }

  const quickLinks = [
    { to: '/app/sales-invoices', label: t('POS & Invoices', 'លក់ / វិក្កយបត្រ'), icon: 'point_of_sale', tone: 'text-blue-600 bg-blue-50' },
    { to: '/app/sales-inbox', label: t('Sales Inbox', 'ប្រអប់សារលក់'), icon: 'forum', badge: ic?.open ? fmtInt(ic.open) : undefined, tone: 'text-indigo-600 bg-indigo-50' },
    { to: '/app/stock/inventory', label: t('Inventory', 'ស្តុកទំនិញ'), icon: 'warehouse', badge: ik?.lowStockCount ? fmtInt(ik.lowStockCount) : undefined, tone: 'text-amber-600 bg-amber-50' },
    { to: '/app/banking', label: t('Banking & Cash', 'ធនាគារ & សាច់ប្រាក់'), icon: 'account_balance_wallet', tone: 'text-violet-600 bg-violet-50' },
    { to: '/app/accounting', label: t('Accounting', 'គណនេយ្យ'), icon: 'account_balance', tone: 'text-emerald-600 bg-emerald-50' },
    { to: '/app/documents', label: t('Documents', 'ឯកសារ'), icon: 'description', tone: 'text-slate-600 bg-slate-100' },
  ];

  const isFetchingAny = overview.isFetching || uploads.isFetching || commerceQ.isFetching || invQ.isFetching || inboxQ.isFetching;
  const fmtUsd = (n: number | undefined | null) =>
    `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <UserShell breadcrumb={t('Overview', 'ទិដ្ឋភាពទូទៅ')}>
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5 px-4 py-5 lg:px-6">
        {/* ── 1. Calm Executive Greeting Header ── */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              {t(`Welcome back, ${firstName}`, `សូមស្វាគមន៍, ${firstName}`)}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/app/sales-invoices"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-[13px] font-semibold text-white shadow-sm transition hover:bg-blue-700"
            >
              <Icon name="add" className="text-[18px]" /> {t('New Sale', 'លក់ថ្មី')}
            </Link>
            <Link
              to="/app/sales-inbox"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-[13px] font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              <Icon name="forum" className="text-[17px] text-slate-500" /> {t('Inbox', 'ប្រអប់សារ')}
            </Link>
            <button
              type="button"
              onClick={refresh}
              title={t('Refresh', 'ផ្ទុកឡើងវិញ')}
              aria-label="Refresh"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-50 hover:text-slate-800"
            >
              <Icon name="sync" className={cx('text-[18px]', isFetchingAny && 'animate-spin')} />
            </button>
          </div>
        </div>

        {/* ── 2. Unified 4-KPI Strip (Zero Duplication) ── */}
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          <Link
            to="/app/commerce"
            className="group rounded-2xl border border-slate-200/90 bg-white p-4 transition-all hover:border-slate-300 hover:shadow-sm"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">{t('Sales & Revenue', 'ការលក់ និងចំណូល')}</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                <Icon name="payments" className="text-[18px]" />
              </span>
            </div>
            <div className="mt-2.5 font-metric-display text-2xl font-bold tracking-tight text-slate-900">
              {ck ? fmtUsd(ck.orderedRevenue) : '—'}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-slate-500">
              <span>{t('Paid', 'បានបង់')}: <b className="text-emerald-700">{fmtUsd(ck?.collectedCash)}</b></span>
              <span>· {fmtInt(ck?.totalOrders ?? 0)} {t('orders', 'ការបញ្ជាទិញ')}</span>
              {ck && ck.outstandingBalance > 0 && (
                <span className="font-semibold text-rose-600">· {fmtUsd(ck.outstandingBalance)} {t('due', 'ជំពាក់')}</span>
              )}
            </div>
          </Link>

          <Link
            to="/app/stock/inventory"
            className="group rounded-2xl border border-slate-200/90 bg-white p-4 transition-all hover:border-slate-300 hover:shadow-sm"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">{t('Inventory Value', 'តម្លៃស្តុកទំនិញ')}</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                <Icon name="warehouse" className="text-[18px]" />
              </span>
            </div>
            <div className="mt-2.5 font-metric-display text-2xl font-bold tracking-tight text-slate-900">
              {ik ? fmtUsd(ik.totalStockValuation) : '—'}
            </div>
            <div className="mt-1.5 flex items-center gap-2.5 text-[11.5px] text-slate-500">
              <span>{fmtInt(ik?.totalOnHand ?? 0)} {t('units on hand', 'ឯកតាក្នុងស្តុក')}</span>
              {(ik?.lowStockCount ?? 0) > 0 && (
                <span className="font-semibold text-amber-600">· {fmtInt(ik?.lowStockCount ?? 0)} {t('low stock', 'ស្តុកទាប')}</span>
              )}
            </div>
          </Link>

          <Link
            to="/app/sales-inbox"
            className="group rounded-2xl border border-slate-200/90 bg-white p-4 transition-all hover:border-slate-300 hover:shadow-sm"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">{t('Sales Inbox', 'ប្រអប់សារលក់')}</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <Icon name="forum" className="text-[18px]" />
              </span>
            </div>
            <div className="mt-2.5 font-metric-display text-2xl font-bold tracking-tight text-slate-900">
              {fmtInt(ic?.open ?? 0)} <span className="text-sm font-medium text-slate-400">{t('open', 'បើក')}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-2.5 text-[11.5px] text-slate-500">
              <span>{fmtInt(ic?.mine ?? 0)} {t('mine', 'របស់ខ្ញុំ')}</span>
              {(ic?.unassigned ?? 0) > 0 && (
                <span className="font-semibold text-rose-600">· {fmtInt(ic?.unassigned ?? 0)} {t('unassigned', 'មិនទាន់ចាត់ចែង')}</span>
              )}
              <span className="text-emerald-600">· {fmtInt(ic?.won ?? 0)} {t('won', 'ជោគជ័យ')}</span>
            </div>
          </Link>

          <Link
            to="/app/datasets"
            className="group rounded-2xl border border-slate-200/90 bg-white p-4 transition-all hover:border-slate-300 hover:shadow-sm"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">{t('Dashboards & Data', 'ផ្ទាំងវិភាគ & ទិន្នន័យ')}</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                <Icon name="analytics" className="text-[18px]" />
              </span>
            </div>
            <div className="mt-2.5 font-metric-display text-2xl font-bold tracking-tight text-slate-900">
              {k ? fmtInt(k.publishedDashboards) : '0'} <span className="text-sm font-medium text-slate-400">{t('dashboards', 'ផ្ទាំង')}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-2 text-[11.5px] text-slate-500">
              <span>{fmtInt(k?.readyDatasets ?? 0)} {t('datasets', 'សំណុំទិន្នន័យ')}</span>
              <span>· {fmtInt(k?.uploadedFiles ?? 0)} {t('files', 'ឯកសារ')}</span>
            </div>
          </Link>
        </div>

        {/* ── 3. Quick Access + Attention Needed ── */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <section className="rounded-2xl border border-slate-200/90 bg-white p-4 lg:col-span-7">
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
              {t('Quick Access', 'ចូលប្រើរហ័ស')}
            </h2>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {quickLinks.map((ql) => (
                <Link
                  key={ql.to}
                  to={ql.to}
                  className="group flex items-center gap-2.5 rounded-xl border border-slate-100 bg-slate-50/60 p-3 transition-all hover:border-slate-200 hover:bg-white hover:shadow-sm"
                >
                  <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg', ql.tone)}>
                    <Icon name={ql.icon} className="text-[19px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold text-slate-800 group-hover:text-slate-950">{ql.label}</div>
                    {ql.badge && (
                      <div className="font-code-mono text-[11px] font-semibold text-slate-500">{ql.badge} {t('active', 'សកម្ម')}</div>
                    )}
                  </div>
                </Link>
              ))}
            </div>
          </section>

          {/* Right: Action Center */}
          <section className="flex flex-col rounded-2xl border border-slate-200/90 bg-white p-4 lg:col-span-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Icon name="notifications_active" className="text-[17px] text-amber-500" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">{t('Attention', 'ការជូនដំណឹង')}</h2>
              </div>
              <span className={cx('rounded-full px-2 py-0.5 font-code-mono text-[11px] font-bold', attentionItems.length > 0 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700')}>
                {attentionItems.length}
              </span>
            </div>

            {attentionItems.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-xl bg-slate-50/70 p-5 text-center">
                <Icon name="check_circle" className="text-[24px] text-emerald-600" />
                <div className="text-xs font-semibold text-slate-700">{t('All clear', 'អ្វីៗដំណើរការល្អ')}</div>
              </div>
            ) : (
              <ul className="flex-1 space-y-2">
                {attentionItems.map((it) => (
                  <li key={it.id} className="flex items-center justify-between gap-2.5 rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Icon name={it.icon} className="shrink-0 text-[18px] text-amber-600" />
                      <div className="truncate text-[13px] font-medium text-slate-800">{it.title}</div>
                    </div>
                    <Link
                      to={it.to}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-rose-50 px-3 text-xs font-semibold text-rose-700 ring-1 ring-rose-200/80 transition hover:bg-rose-100"
                    >
                      {it.cta} <Icon name="arrow_forward" className="text-[14px]" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* ── 4. Recent Dashboards ── */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Icon name="insights" className="text-[18px] text-slate-500" />
              <h2 className="text-sm font-semibold text-slate-900">{t('Recent Dashboards', 'ផ្ទាំងគ្រប់គ្រងថ្មីៗ')}</h2>
            </div>
            <Link
              to="/app/dashboards"
              className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 transition hover:text-blue-700"
            >
              {t('View All', 'មើលទាំងអស់')} <Icon name="arrow_forward" className="text-[15px]" />
            </Link>
          </div>
          {overview.isError ? (
            <ErrorState error={overview.error} onRetry={refresh} />
          ) : overview.isLoading ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-40 rounded-2xl" />
              ))}
            </div>
          ) : !overview.data?.recentDashboards.length ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-5 py-4">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
                  <Icon name="analytics" className="text-[20px]" />
                </span>
                <div>
                  <div className="text-sm font-semibold text-slate-800">{t('No custom dashboards yet', 'មិនទាន់មានផ្ទាំងគ្រប់គ្រងផ្ទាល់ខ្លួនទេ')}</div>
                </div>
              </div>
              <Link to="/app/dashboards/live/commerce" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50">
                <Icon name="analytics" className="text-[16px] text-blue-600" /> {t('Open Sale Dashboard', 'បើកផ្ទាំងវិភាគការលក់')}
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {overview.data.recentDashboards.slice(0, 3).map((d) => (
                <Link
                  key={d.id}
                  to={`/app/dashboards/${d.id}`}
                  className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-blue-300"
                >
                  <div className="mb-2 flex items-start justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-slate-900 group-hover:text-blue-600">{d.title}</span>
                    <StatusPill status={d.status} />
                  </div>
                  <div className="my-1.5 rounded-lg bg-slate-50 px-2 py-1">
                    {d.preview ? <MiniChart p={d.preview} /> : <div className="flex h-20 items-center justify-center text-xs text-slate-400">—</div>}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between font-code-mono text-[11px] text-slate-400">
                    <span>
                      {d.kpiCount} KPIs · {d.chartCount} {t('charts', 'គំនូសតាង')}
                    </span>
                    <span>{relativeTime(d.lastViewedAt ?? d.updatedAt)}</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>

      </div>
    </UserShell>
  );
}
