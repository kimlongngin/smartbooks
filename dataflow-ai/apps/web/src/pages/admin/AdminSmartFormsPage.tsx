import { useQuery } from '@tanstack/react-query';
import { AdminShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { ErrorState, Icon, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtInt } from '@/lib/format';

interface AdminFormsGovernance {
  governance: {
    totalForms: number;
    publishedForms: number;
    totalSubmissions: number;
    pendingApprovals: number;
    rejectedSubmissions: number;
    totalDashboards: number;
    activeWorkspaces: number;
    privacyNotice: string;
  };
  workspaces: {
    id: string;
    name: string;
    slug: string;
    _count: { smartForms: number; smartFormSubmissions: number };
  }[];
}

export default function AdminSmartFormsPage() {
  const q = useQuery({
    queryKey: ['admin', 'forms', 'overview'],
    queryFn: () => api<AdminFormsGovernance>('/admin/forms/overview'),
  });

  const g = q.data?.governance;

  return (
    <AdminShell section="Smart Forms Governance">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-space-lg py-space-xl">
        {q.isLoading ? (
          <Skeleton className="h-48 rounded-3xl" />
        ) : q.isError || !q.data || !g ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <AdminHero
              icon="dynamic_form"
              title="Smart Forms Governance"
              badge={<span className="rounded-full bg-emerald-500/20 px-3 py-0.5 text-xs font-bold text-emerald-200">{fmtInt(g.activeWorkspaces)} active workspaces</span>}
              stats={[
                { icon: 'description', label: 'Total Forms', value: fmtInt(g.totalForms), color: 'bg-sky-500/20 text-sky-300' },
                { icon: 'publish', label: 'Published', value: fmtInt(g.publishedForms), color: 'bg-emerald-500/20 text-emerald-300' },
                { icon: 'inbox', label: 'Submissions', value: fmtInt(g.totalSubmissions), color: 'bg-indigo-400/20 text-indigo-200' },
                { icon: 'bar_chart', label: 'Auto-Dashboards', value: fmtInt(g.totalDashboards), color: 'bg-amber-500/20 text-amber-300' },
              ]}
            />

            <div className="flex items-center gap-2.5 rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs font-semibold text-indigo-950">
              <Icon name="shield" className="text-[18px] text-indigo-600" />
              <span>{g.privacyNotice}</span>
            </div>

            <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/50 text-xs uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Workspace</th>
                    <th className="px-4 py-3">Slug</th>
                    <th className="px-4 py-3 text-right">Forms</th>
                    <th className="px-4 py-3 text-right">Submissions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {q.data.workspaces.map((w) => (
                    <tr key={w.id}>
                      <td className="px-4 py-3 font-bold text-on-surface">{w.name}</td>
                      <td className="px-4 py-3 font-code-mono text-xs text-outline">{w.slug}</td>
                      <td className="px-4 py-3 text-right font-code-mono font-bold">{fmtInt(w._count.smartForms)}</td>
                      <td className="px-4 py-3 text-right font-code-mono font-bold text-primary">{fmtInt(w._count.smartFormSubmissions)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </AdminShell>
  );
}
