import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { CompanyAvatar } from '@/components/CompanySelector';
import { EmptyState, ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, fmtInt, relativeTime } from '@/lib/format';
import { toast, useCompany, type CompanySummary } from '@/stores';

export default function CompaniesPage() {
  const nav = useNavigate();
  const activeCompanyId = useCompany((s) => s.activeCompanyId);
  const switchCompany = useCompany((s) => s.switchCompany);
  const [search, setSearch] = useState('');

  const q = useQuery({
    queryKey: ['companies', 'list', search],
    queryFn: () => api<{ items: CompanySummary[]; lastCompanyId: string | null }>('/companies', { query: { q: search || undefined } }),
  });

  const items = q.data?.items ?? [];

  const openWorkspace = async (c: CompanySummary) => {
    await switchCompany(c.id);
    toast.info(`Active workspace: ${c.displayName || c.name}`);
    nav(`/app/companies/${c.id}/overview`);
  };

  return (
    <UserShell breadcrumb="Companies">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-space-lg py-space-xl">
        <AdminHero
          icon="business"
          title="Companies"
          badge={<span className="rounded-full bg-white/15 px-3 py-0.5 font-code-mono text-xs font-semibold">{fmtInt(items.length)}</span>}
          actions={
            <Link
              to="/app/companies/new"
              data-testid="create-company-btn"
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95"
            >
              <Icon name="add_business" className="text-[17px]" /> Create Company
            </Link>
          }
        />

        {/* Search bar */}
        <div className="flex flex-wrap items-center justify-between gap-space-md">
          <div className="relative w-full max-w-md">
            <Icon name="search" className="absolute left-space-md top-1/2 -translate-y-1/2 text-body-lg text-outline" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter companies by name or industry..."
              className="h-10 w-full rounded-lg bg-surface-container-lowest pl-10 pr-4 font-body-sm text-body-sm text-on-surface shadow-sm ring-1 ring-outline-variant/30 placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <span className="font-code-mono text-body-sm text-on-surface-variant">
            {fmtInt(items.length)} accessible {items.length === 1 ? 'company' : 'companies'}
          </span>
        </div>

        {/* Gallery */}
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.isLoading ? (
          <div className="grid grid-cols-1 gap-space-lg md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-60" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-xl bg-surface-container-lowest shadow-sm">
            <EmptyState
              icon="add_business"
              title={search ? 'No matching companies' : 'Create your first company workspace'}
              description={
                search
                  ? 'Try a different search term.'
                  : 'Set up a company profile to isolate your spreadsheets, PostgreSQL datasets, dashboards, and team permissions.'
              }
              action={
                !search && (
                  <Link
                    to="/app/companies/new"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-space-lg py-2 font-label-md text-label-md font-semibold text-on-primary hover:bg-primary-container"
                  >
                    <Icon name="add_business" className="text-[18px]" /> Create Company
                  </Link>
                )
              }
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-space-lg md:grid-cols-2 xl:grid-cols-3">
            {items.map((c) => {
              const isActive = c.id === activeCompanyId;
              return (
                <article
                  key={c.id}
                  data-testid={`company-card-${c.slug}`}
                  className={cx(
                    'flex flex-col justify-between overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm transition-all hover:shadow-md',
                    isActive && 'ring-2 ring-primary/60',
                  )}
                >
                  <div className="flex flex-col gap-space-md p-space-lg">
                    <div className="flex items-start justify-between gap-space-sm">
                      <div className="flex min-w-0 items-center gap-space-md">
                        <CompanyAvatar company={c} size="lg" />
                        <div className="min-w-0">
                          <h2 className="truncate font-headline-md text-headline-md font-semibold text-on-surface">
                            {c.displayName || c.name}
                          </h2>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-code-mono text-label-sm text-outline">
                            {c.industry && <span>{c.industry}</span>}
                            {c.industry && c.country && <span>·</span>}
                            {c.country && <span>{c.country}</span>}
                            {!c.industry && !c.country && <span>{c.baseCurrency} · {c.timezone}</span>}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        {isActive && (
                          <span className="rounded-full bg-primary-fixed px-2 py-0.5 font-label-sm text-[10px] font-semibold uppercase tracking-wide text-on-primary-fixed-variant">
                            Active
                          </span>
                        )}
                        {c.myRole && <StatusPill status={c.myRole === 'OWNER' ? 'READY' : 'PUBLISHED'} label={c.myRole} />}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-space-sm rounded-lg bg-surface-container-low p-space-sm text-center">
                      <div>
                        <div className="font-headline-sm text-headline-sm font-semibold text-on-surface">{fmtInt(c.counts?.members ?? 0)}</div>
                        <div className="font-label-sm text-label-sm text-outline">Members</div>
                      </div>
                      <div>
                        <div className="font-headline-sm text-headline-sm font-semibold text-on-surface">{fmtInt(c.counts?.datasets ?? 0)}</div>
                        <div className="font-label-sm text-label-sm text-outline">Datasets</div>
                      </div>
                      <div>
                        <div className="font-headline-sm text-headline-sm font-semibold text-on-surface">{fmtInt(c.counts?.dashboards ?? 0)}</div>
                        <div className="font-label-sm text-label-sm text-outline">Dashboards</div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between font-code-mono text-label-sm text-outline">
                      <span>{c.baseCurrency} · {c.timezone}</span>
                      <span>{c.lastActivityAt ? `Active ${relativeTime(c.lastActivityAt)}` : ''}</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-space-sm bg-surface-container-low/50 px-space-lg py-space-md">
                    <div className="flex items-center gap-space-sm">
                      <Link
                        to={`/app/companies/${c.id}/profile`}
                        className="rounded-lg px-2.5 py-1.5 font-label-md text-label-md text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
                      >
                        Profile
                      </Link>
                      <Link
                        to={`/app/companies/${c.id}/members`}
                        className="rounded-lg px-2.5 py-1.5 font-label-md text-label-md text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
                      >
                        Members
                      </Link>
                    </div>
                    <button
                      type="button"
                      onClick={() => void openWorkspace(c)}
                      className="inline-flex items-center gap-1 rounded-lg bg-primary px-space-md py-1.5 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container"
                    >
                      Open Workspace <Icon name="arrow_forward" className="text-[16px]" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </UserShell>
  );
}
