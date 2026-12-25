import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { toast, useCompany } from '@/stores';
import { useI18n } from '@/lib/i18n';
import { TaxModeCard } from '../user/TaxModeCard';
import { CompanySubNav } from './CompanyOverviewPage';

export default function CompanySettingsPage() {
  const { km } = useI18n();
  const { companyId = '' } = useParams();
  const nav = useNavigate();
  const loadCompanies = useCompany((s) => s.loadCompanies);
  const [confirmName, setConfirmName] = useState('');

  const q = useQuery({
    queryKey: ['company', companyId, 'profile'],
    queryFn: () =>
      api<{
        company: { id: string; name: string; displayName: string | null; status: string; baseCurrency: string; timezone: string };
        myRole: string | null;
        canEdit: boolean;
        canDelete: boolean;
      }>(`/companies/${companyId}`),
    enabled: Boolean(companyId),
  });

  const archive = useMutation({
    mutationFn: () => api(`/companies/${companyId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.success('Company workspace archived');
      await loadCompanies();
      nav('/app/companies');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const c = q.data?.company;

  return (
    <UserShell breadcrumb="Company Settings">
      <div className="mx-auto flex max-w-4xl flex-col gap-space-xl p-space-lg lg:p-space-xl">
        <div>
          <h1 className="font-headline-xl text-headline-xl tracking-tight text-on-surface">Company Settings</h1>
          <p className="font-body-md text-body-md text-on-surface-variant">
            Workspace status, data isolation policy, and company archival controls.
          </p>
        </div>

        <CompanySubNav companyId={companyId} active="settings" />

        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.isLoading || !c ? (
          <Skeleton className="h-64" />
        ) : (
          <>
            <section className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">Workspace Isolation &amp; Data Retention</h2>
                  <p className="mt-1 font-body-sm text-body-sm text-on-surface-variant">
                    All uploaded spreadsheets, PostgreSQL business records, ETL jobs, dashboards, and audit logs created under{' '}
                    <strong>{c.displayName || c.name}</strong> are strictly isolated by company UUID (<code className="font-code-mono">{c.id}</code>).
                  </p>
                </div>
                <StatusPill status={c.status === 'ACTIVE' ? 'SUCCEEDED' : 'FAILED'} label={c.status} />
              </div>
              <div className="mt-space-md grid grid-cols-1 gap-space-md rounded-lg bg-surface-container-low p-space-md sm:grid-cols-2">
                <div>
                  <div className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Base Currency</div>
                  <div className="mt-0.5 font-code-mono text-body-md font-semibold text-on-surface">{c.baseCurrency}</div>
                </div>
                <div>
                  <div className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Time Zone</div>
                  <div className="mt-0.5 font-code-mono text-body-md font-semibold text-on-surface">{c.timezone}</div>
                </div>
              </div>
            </section>

            <TaxModeCard km={km} />

            {/* Danger Zone */}
            <section className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm ring-1 ring-error/30">
              <div className="flex items-center gap-space-sm text-error">
                <Icon name="warning" className="text-[22px]" />
                <h2 className="font-headline-md text-headline-md font-semibold">Archive Company Workspace</h2>
              </div>
              <p className="mt-space-sm font-body-sm text-body-sm text-on-surface-variant">
                Archiving deactivates this company workspace and hides it from member selectors. In accordance with audit and data-retention policy, historical datasets and audit logs are preserved in PostgreSQL (soft-archive) and can only be restored by a platform administrator. Active ETL jobs must finish before archiving.
              </p>

              {q.data?.canDelete ? (
                <div className="mt-space-lg flex flex-col gap-space-sm sm:flex-row sm:items-end">
                  <div className="flex-1">
                    <label className="font-label-sm text-label-sm text-on-surface-variant" htmlFor="confirm-archive">
                      Type <strong className="font-code-mono text-on-surface">{c.name}</strong> to confirm archiving
                    </label>
                    <input
                      id="confirm-archive"
                      value={confirmName}
                      onChange={(e) => setConfirmName(e.target.value)}
                      placeholder={c.name}
                      className="mt-1 h-10 w-full rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-error"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={confirmName.trim() !== c.name || archive.isPending}
                    onClick={() => archive.mutate()}
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-error px-space-lg font-label-md text-label-md font-semibold text-on-error shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Icon name="archive" className="text-[18px]" />
                    {archive.isPending ? 'Archiving…' : 'Archive Company'}
                  </button>
                </div>
              ) : (
                <p className="mt-space-md font-code-mono text-label-sm text-outline">
                  Only the company Owner (or a platform Administrator) can archive this workspace.
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </UserShell>
  );
}
