import { useNavigate, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { FontSizeSettingsCard } from '@/components/FontSizeControl';
import { SystemGuideCard } from '@/components/SystemGuideCard';
import { Button, Card, Icon, PageHeader, Skeleton, UnavailableButton } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtBytes, fmtInt } from '@/lib/format';
import { toast, useActiveCompany, useAuth } from '@/stores';

interface OverviewKpis {
  kpis: { uploadedFiles: number; bytesUploaded: number; completedJobs: number; failedJobs: number; publishedDashboards: number; sharedWithMe: number; readyDatasets: number };
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 py-space-md sm:grid-cols-3 sm:gap-space-md">
      <dt className="font-label-md text-label-md uppercase tracking-wider text-outline">{label}</dt>
      <dd className="font-body-md text-body-md text-on-surface sm:col-span-2">{children}</dd>
    </div>
  );
}

export default function SettingsPage() {
  const { user, logout } = useAuth();
  const activeCompany = useActiveCompany();
  const nav = useNavigate();
  const usage = useQuery({ queryKey: ['me', 'overview'], queryFn: () => api<OverviewKpis>('/me/overview') });
  const commerceKpis = useQuery({
    queryKey: ['settings', 'commerce-kpis', activeCompany?.id],
    queryFn: () => api<{ kpis?: { totalProducts?: number; totalOrders?: number; collectedCash?: number } }>('/commerce/analytics'),
    enabled: Boolean(activeCompany?.id),
    retry: false,
  });
  const signOut = async () => {
    await logout();
    toast.success('Signed out');
    nav('/login');
  };
  const initials = (user?.name ?? '?')
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const k = usage.data?.kpis;
  return (
    <UserShell breadcrumb="Settings">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-space-lg px-space-xl py-space-xl">
        <PageHeader title="Settings" description="Your account, display preferences, active role and session." />
        <FontSizeSettingsCard />
        {activeCompany && (
          <SystemGuideCard
            companyId={activeCompany.id}
            hasCompany={Boolean(activeCompany.id)}
            hasProducts={(commerceKpis.data?.kpis?.totalProducts ?? 0) > 0}
            hasOrders={(commerceKpis.data?.kpis?.totalOrders ?? 0) > 0}
            hasCollectedCash={(commerceKpis.data?.kpis?.collectedCash ?? 0) > 0}
            hasDashboards={(k?.publishedDashboards ?? 0) > 0 || (k?.readyDatasets ?? 0) > 0}
          />
        )}
        <div className="grid grid-cols-1 gap-space-lg lg:grid-cols-3">
          <Card className="p-space-xl lg:col-span-2">
            <div className="mb-space-md flex items-center justify-between gap-space-md">
              <h2 className="font-headline-sm text-headline-sm text-on-surface">Account</h2>
              <div className="flex flex-wrap gap-space-sm">
                <UnavailableButton icon="edit" reason="Profile editing is not available in this release. Ask an administrator to update your name or title.">
                  Edit profile
                </UnavailableButton>
                <UnavailableButton icon="key" reason="Self-service password change is not available in this release. Ask an administrator to reset your password.">
                  Change password
                </UnavailableButton>
              </div>
            </div>
            <div className="mb-space-md flex items-center gap-space-md">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-headline-sm font-semibold text-on-primary" aria-hidden="true">
                {initials}
              </div>
              <div className="flex flex-col">
                <span className="font-headline-sm text-headline-sm text-on-surface">{user?.name}</span>
                <span className="font-body-sm text-body-sm text-on-surface-variant">{user?.title ?? 'No title set'}</span>
              </div>
            </div>
            <dl className="divide-y divide-surface-container">
              <Row label="Name">{user?.name}</Row>
              <Row label="Email">
                <span className="font-code-mono text-code-mono">{user?.email}</span>
              </Row>
              <Row label="Title">{user?.title ?? <span className="text-outline">—</span>}</Row>
              <Row label="Active role">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-container px-space-sm py-1 text-on-surface">
                  <span className={`h-1.5 w-1.5 rounded-full ${user?.role === 'ADMIN' ? 'bg-secondary' : 'bg-primary'}`} />
                  <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wide">{user?.role === 'ADMIN' ? 'Administrator' : 'Business User'}</span>
                </span>
                <p className="mt-1 font-body-sm text-body-sm text-on-surface-variant">
                  {user?.role === 'ADMIN'
                    ? 'You can use the user portal and the admin console (pipelines, schema, users, dashboard builder).'
                    : 'You can upload files, validate and process datasets, and view dashboards you own or that were shared with you.'}
                </p>
              </Row>
            </dl>
            {user?.role === 'ADMIN' && (
              <Link to="/admin/overview" className="mt-space-md inline-flex items-center gap-1 font-label-md text-label-md font-semibold text-primary hover:underline">
                <Icon name="admin_panel_settings" className="text-body-md" /> Switch to Admin Portal
              </Link>
            )}
          </Card>
          <div className="flex flex-col gap-space-lg">
            <Card className="p-space-xl">
              <h2 className="mb-space-md font-headline-sm text-headline-sm text-on-surface">Your workspace</h2>
              {usage.isPending ? (
                <div className="flex flex-col gap-space-sm">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-2/3" />
                </div>
              ) : usage.isError ? (
                <p className="font-body-sm text-body-sm text-error">
                  Usage could not be loaded.{' '}
                  <button type="button" className="font-semibold underline" onClick={() => usage.refetch()}>
                    Retry
                  </button>
                </p>
              ) : (
                <ul className="flex flex-col gap-space-sm font-body-sm text-body-sm">
                  {[
                    ['Uploaded files', `${fmtInt(k?.uploadedFiles)} (${fmtBytes(k?.bytesUploaded)})`],
                    ['Ready datasets', fmtInt(k?.readyDatasets)],
                    ['Completed ETL jobs', fmtInt(k?.completedJobs)],
                    ['Failed ETL jobs', fmtInt(k?.failedJobs)],
                    ['Published dashboards', fmtInt(k?.publishedDashboards)],
                    ['Shared with me', fmtInt(k?.sharedWithMe)],
                  ].map(([l, v]) => (
                    <li key={l} className="flex items-center justify-between gap-space-sm">
                      <span className="text-on-surface-variant">{l}</span>
                      <span className="font-code-mono font-semibold text-on-surface">{v}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="p-space-xl">
              <h2 className="mb-space-xs font-headline-sm text-headline-sm text-on-surface">Session</h2>
              <p className="mb-space-md font-body-sm text-body-sm text-on-surface-variant">Signed in with a secure, HTTP-only session cookie. Signing out ends this session on this device.</p>
              <Button variant="destructive" icon="logout" onClick={signOut}>
                Sign out
              </Button>
            </Card>
          </div>
        </div>
      </div>
    </UserShell>
  );
}
