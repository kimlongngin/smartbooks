import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { CompanyAvatar } from '@/components/CompanySelector';
import { EmptyState, ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, fmtBytes, fmtInt, relativeTime } from '@/lib/format';
import { toast, useCompany } from '@/stores';

interface CompanyOverviewData {
  company: {
    id: string;
    name: string;
    displayName: string | null;
    logoUrl: string | null;
    description: string | null;
    industry: string | null;
    country: string | null;
    baseCurrency: string;
    timezone: string;
    status: string;
  };
  myRole: string | null;
  kpis: {
    members: number;
    datasets: number;
    readyDatasets: number;
    dashboards: number;
    uploadedFiles: number;
    storageBytes: number;
    activeJobs: number;
    completedJobs: number;
  };
  recentDatasets: {
    id: string;
    name: string;
    status: string;
    rowCount: number;
    updatedAt: string;
    file: { originalName: string; extension: string };
    dashboards: { id: string; title: string }[];
  }[];
  recentJobs: {
    id: string;
    status: string;
    progress: number;
    rowsLoaded: number;
    createdAt: string;
    dataset: { id: string; name: string };
    owner: { name: string };
  }[];
  recentDashboards: {
    id: string;
    title: string;
    status: string;
    updatedAt: string;
    dataset: { name: string } | null;
    _count: { widgets: number };
  }[];
  recentActivity: {
    id: number;
    action: string;
    entityType: string;
    createdAt: string;
    actor: { name: string; email: string } | null;
  }[];
}

export function CompanySubNav({ companyId, active }: { companyId: string; active: 'overview' | 'profile' | 'members' | 'settings' }) {
  const tabs = [
    { key: 'overview', label: 'Overview', icon: 'space_dashboard', to: `/app/companies/${companyId}/overview` },
    { key: 'profile', label: 'Profile', icon: 'badge', to: `/app/companies/${companyId}/profile` },
    { key: 'members', label: 'Members', icon: 'group', to: `/app/companies/${companyId}/members` },
    { key: 'settings', label: 'Settings', icon: 'settings', to: `/app/companies/${companyId}/settings` },
  ] as const;
  return (
    <nav className="flex flex-wrap gap-1 border-b border-outline-variant/25 pb-space-sm" aria-label="Company sections">
      {tabs.map((t) => (
        <Link
          key={t.key}
          to={t.to}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-lg px-space-md py-2 font-body-sm text-body-sm font-semibold transition-colors',
            active === t.key ? 'bg-primary text-on-primary shadow-sm' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface',
          )}
        >
          <Icon name={t.icon} className="text-[18px]" />
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

export default function CompanyOverviewPage() {
  const { companyId = '' } = useParams();
  const activeCompanyId = useCompany((s) => s.activeCompanyId);
  const switchCompany = useCompany((s) => s.switchCompany);

  const q = useQuery({
    queryKey: ['company', companyId, 'overview'],
    queryFn: () => api<CompanyOverviewData>(`/companies/${companyId}/overview`),
    enabled: Boolean(companyId),
  });

  const d = q.data;
  const isCurrent = activeCompanyId === companyId;

  return (
    <UserShell breadcrumb={d ? d.company.displayName || d.company.name : 'Company Overview'}>
      <div className="flex flex-col gap-space-xl p-space-lg lg:p-space-xl">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.isLoading || !d ? (
          <div className="space-y-space-lg">
            <Skeleton className="h-32" />
            <div className="grid grid-cols-1 gap-space-lg md:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-28" />
              ))}
            </div>
          </div>
        ) : (
          <>
            {/* Header */}
            <section className="flex flex-col justify-between gap-space-lg rounded-xl bg-surface-container-low p-space-xl lg:flex-row lg:items-center">
              <div className="flex items-center gap-space-lg">
                <CompanyAvatar company={d.company} size="lg" />
                <div>
                  <div className="flex flex-wrap items-center gap-space-sm">
                    <h1 className="font-headline-xl text-headline-xl tracking-tight text-on-surface">
                      {d.company.displayName || d.company.name}
                    </h1>
                    {d.myRole && <StatusPill status="READY" label={d.myRole} />}
                    <StatusPill status={d.company.status === 'ACTIVE' ? 'SUCCEEDED' : 'FAILED'} label={d.company.status} />
                  </div>
                  <p className="mt-1 font-body-sm text-body-sm text-on-surface-variant">
                    {[d.company.industry, d.company.country, d.company.baseCurrency, d.company.timezone].filter(Boolean).join(' · ')}
                  </p>
                  {d.company.description && <p className="mt-1 max-w-2xl font-body-sm text-body-sm text-outline">{d.company.description}</p>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-space-sm">
                {!isCurrent && (
                  <button
                    type="button"
                    onClick={async () => {
                      await switchCompany(d.company.id);
                      toast.success(`Switched active workspace to ${d.company.displayName || d.company.name}`);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-surface-container-lowest px-space-md py-2 font-label-md text-label-md font-semibold text-primary ring-1 ring-primary/30 hover:bg-primary-fixed/40"
                  >
                    <Icon name="swap_horiz" className="text-[18px]" /> Set as Active Workspace
                  </button>
                )}
                <Link
                  to="/app/upload"
                  onClick={() => {
                    if (!isCurrent) void switchCompany(d.company.id);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-space-lg py-2 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container"
                >
                  <Icon name="cloud_upload" className="text-[18px]" /> Upload Data
                </Link>
              </div>
            </section>

            <CompanySubNav companyId={companyId} active="overview" />

            {/* KPIs */}
            <section className="grid grid-cols-1 gap-space-lg sm:grid-cols-2 xl:grid-cols-4">
              {[
                { label: 'Datasets', value: fmtInt(d.kpis.datasets), sub: `${fmtInt(d.kpis.readyDatasets)} synced to Postgres`, icon: 'database' },
                { label: 'Published Dashboards', value: fmtInt(d.kpis.dashboards), sub: 'Auto-generated & curated', icon: 'analytics' },
                { label: 'ETL Pipelines', value: fmtInt(d.kpis.completedJobs), sub: d.kpis.activeJobs ? `${d.kpis.activeJobs} currently running` : 'All idle', icon: 'sync_saved_locally' },
                { label: 'Team & Storage', value: `${fmtInt(d.kpis.members)} members`, sub: `${fmtInt(d.kpis.uploadedFiles)} files · ${fmtBytes(d.kpis.storageBytes)}`, icon: 'group' },
              ].map((k) => (
                <div key={k.label} className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-label-md text-label-md uppercase tracking-wider text-outline">{k.label}</span>
                    <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary-fixed/60 text-primary">
                      <Icon name={k.icon} className="text-body-lg" />
                    </span>
                  </div>
                  <div className="mt-space-sm font-headline-lg text-headline-lg font-bold text-on-surface">{k.value}</div>
                  <div className="mt-1 font-code-mono text-label-sm text-outline">{k.sub}</div>
                </div>
              ))}
            </section>

            {/* Datasets + Dashboards */}
            <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-2">
              <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                <div className="mb-space-md flex items-center justify-between">
                  <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">Recent Datasets</h2>
                  <Link to="/app/datasets" className="font-label-md text-label-md font-semibold text-primary hover:underline">
                    View all
                  </Link>
                </div>
                {d.recentDatasets.length === 0 ? (
                  <EmptyState icon="database" title="No datasets yet" description="Upload an Excel or CSV file in this company workspace." />
                ) : (
                  <div className="divide-y divide-outline-variant/20">
                    {d.recentDatasets.map((ds) => (
                      <div key={ds.id} className="flex items-center justify-between gap-space-sm py-space-sm">
                        <div className="min-w-0">
                          <Link to={`/app/analysis/${ds.id}`} className="block truncate font-body-sm text-body-sm font-semibold text-on-surface hover:text-primary">
                            {ds.name}
                          </Link>
                          <span className="font-code-mono text-label-sm text-outline">
                            {fmtInt(ds.rowCount)} rows · {ds.file.originalName}
                          </span>
                        </div>
                        <StatusPill status={ds.status} />
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                <div className="mb-space-md flex items-center justify-between">
                  <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">Company Dashboards</h2>
                  <Link to="/app/dashboards" className="font-label-md text-label-md font-semibold text-primary hover:underline">
                    View all
                  </Link>
                </div>
                {d.recentDashboards.length === 0 ? (
                  <EmptyState icon="analytics" title="No dashboards yet" description="Dashboards are generated automatically when an ETL job commits." />
                ) : (
                  <div className="divide-y divide-outline-variant/20">
                    {d.recentDashboards.map((db) => (
                      <div key={db.id} className="flex items-center justify-between gap-space-sm py-space-sm">
                        <div className="min-w-0">
                          <Link to={`/app/dashboards/${db.id}`} className="block truncate font-body-sm text-body-sm font-semibold text-on-surface hover:text-primary">
                            {db.title}
                          </Link>
                          <span className="font-code-mono text-label-sm text-outline">
                            {db._count.widgets} widgets · {db.dataset?.name ?? 'Custom'}
                          </span>
                        </div>
                        <StatusPill status={db.status} />
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            {/* Recent ETL Jobs + Audit Activity */}
            <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-2">
              <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                <h2 className="mb-space-md font-headline-md text-headline-md font-semibold text-on-surface">Recent ETL Runs</h2>
                {d.recentJobs.length === 0 ? (
                  <p className="py-space-md text-body-sm text-outline">No ETL jobs executed in this company yet.</p>
                ) : (
                  <div className="divide-y divide-outline-variant/20">
                    {d.recentJobs.map((j) => (
                      <Link key={j.id} to={`/app/etl/${j.id}`} className="flex items-center justify-between gap-space-sm py-space-sm hover:bg-surface-container-low/60">
                        <div className="min-w-0">
                          <div className="truncate font-body-sm text-body-sm font-semibold text-on-surface">{j.dataset.name}</div>
                          <div className="font-code-mono text-label-sm text-outline">
                            {j.owner.name} · {fmtInt(j.rowsLoaded)} rows loaded · {relativeTime(j.createdAt)}
                          </div>
                        </div>
                        <StatusPill status={j.status} />
                      </Link>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                <h2 className="mb-space-md font-headline-md text-headline-md font-semibold text-on-surface">Recent Workspace Activity</h2>
                {d.recentActivity.length === 0 ? (
                  <p className="py-space-md text-body-sm text-outline">No activity recorded yet.</p>
                ) : (
                  <div className="divide-y divide-outline-variant/20">
                    {d.recentActivity.map((a) => (
                      <div key={a.id} className="flex items-center justify-between gap-space-sm py-space-sm">
                        <div className="min-w-0">
                          <div className="font-code-mono text-label-md font-semibold text-on-surface">{a.action}</div>
                          <div className="text-label-sm text-outline">{a.actor?.name ?? 'System'}</div>
                        </div>
                        <span className="shrink-0 font-code-mono text-label-sm text-outline">{relativeTime(a.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </div>
    </UserShell>
  );
}
