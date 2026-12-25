import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { toast, useActiveCompany } from '@/stores';
import type { SmartFormDTO } from './smartFormsTypes';

const FORM_ROLES = ['FORM_OWNER', 'FORM_DESIGNER', 'DATA_ENTRY', 'REVIEWER', 'DASHBOARD_VIEWER', 'WORKSPACE_ADMIN'] as const;

export default function SmartFormSettingsPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();

  const q = useQuery({
    queryKey: ['forms', 'detail', id, activeCompany?.id],
    queryFn: () => api<{ form: SmartFormDTO }>(`/forms/${id}`),
    enabled: Boolean(id),
  });

  const [approvalRequired, setApprovalRequired] = useState(false);
  const [allowPublicSubmit, setAllowPublicSubmit] = useState(false);
  const [steps, setSteps] = useState<{ stepOrder: number; name: string; approverRole: string }[]>([]);
  const [perms, setPerms] = useState<
    { role: string; canCreate: boolean; canEdit: boolean; canSubmit: boolean; canApprove: boolean; canExport: boolean; canView: boolean }[]
  >([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (q.data?.form && !loaded) {
      setApprovalRequired(Boolean(q.data.form.settings?.approvalRequired));
      setAllowPublicSubmit(Boolean(q.data.form.settings?.allowPublicSubmit));
      setSteps(q.data.form.approvalSteps?.length ? q.data.form.approvalSteps : [{ stepOrder: 1, name: 'Supervisor Approval', approverRole: 'REVIEWER' }]);
      setPerms(
        q.data.form.permissions?.length
          ? q.data.form.permissions
          : [
              { role: 'FORM_OWNER', canCreate: true, canEdit: true, canSubmit: true, canApprove: true, canExport: true, canView: true },
              { role: 'FORM_DESIGNER', canCreate: true, canEdit: true, canSubmit: true, canApprove: false, canExport: true, canView: true },
              { role: 'DATA_ENTRY', canCreate: false, canEdit: false, canSubmit: true, canApprove: false, canExport: false, canView: true },
              { role: 'REVIEWER', canCreate: false, canEdit: false, canSubmit: false, canApprove: true, canExport: true, canView: true },
              { role: 'DASHBOARD_VIEWER', canCreate: false, canEdit: false, canSubmit: false, canApprove: false, canExport: false, canView: true },
            ],
      );
      setLoaded(true);
    }
  }, [q.data?.form, loaded]);

  const saveMut = useMutation({
    mutationFn: () =>
      api(`/forms/${id}`, {
        method: 'PATCH',
        body: {
          settings: { ...(q.data?.form.settings ?? {}), approvalRequired, allowPublicSubmit },
          approvalSteps: approvalRequired ? steps.map((s, i) => ({ ...s, stepOrder: i + 1 })) : [],
          permissions: perms,
        },
      }),
    onSuccess: () => {
      toast.success('Form workflow & role permissions saved');
      void qc.invalidateQueries({ queryKey: ['forms'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const form = q.data?.form;

  return (
    <UserShell breadcrumb={`Settings · ${form?.name ?? 'Smart Form'}`}>
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-space-lg py-space-xl">
        {q.isLoading ? (
          <Skeleton className="h-80 rounded-3xl" />
        ) : q.isError || !form ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Link to={`/app/forms/${form.id}/builder`} className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/20 hover:bg-primary hover:text-white">
                  <Icon name="arrow_back" className="text-[18px]" />
                </Link>
                <div>
                  <h1 className="text-xl font-bold text-on-surface">Form Settings &amp; RBAC</h1>
                  <p className="text-xs text-outline">{form.name} · {form.versions?.length ?? 0} published version(s)</p>
                </div>
              </div>
              <button type="button" disabled={saveMut.isPending} onClick={() => saveMut.mutate()} className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white hover:bg-primary-container">
                <Icon name="save" className="text-[16px]" /> Save Settings
              </button>
            </div>

            {/* Workflow Controls */}
            <div className="space-y-4 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <h2 className="text-sm font-bold text-on-surface">Approval Workflow &amp; Access</h2>
              <label className="flex items-center gap-2.5 text-xs font-semibold">
                <input type="checkbox" checked={approvalRequired} onChange={(e) => setApprovalRequired(e.target.checked)} className="h-4 w-4" />
                Require Reviewer Approval before syncing submissions into ETL &amp; Dashboards
              </label>
              <label className="flex items-center gap-2.5 text-xs font-semibold">
                <input type="checkbox" checked={allowPublicSubmit} onChange={(e) => setAllowPublicSubmit(e.target.checked)} className="h-4 w-4" />
                Enable Public Form Access (subject to subscription plan)
              </label>

              {approvalRequired && (
                <div className="space-y-2 rounded-2xl bg-surface-container-low p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold">Approval Steps</span>
                    <button
                      type="button"
                      onClick={() => setSteps((s) => [...s, { stepOrder: s.length + 1, name: `Step ${s.length + 1}`, approverRole: 'WORKSPACE_ADMIN' }])}
                      className="rounded-full bg-primary/10 px-3 py-1 text-[11px] font-bold text-primary"
                    >
                      + Add Step
                    </button>
                  </div>
                  {steps.map((st, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <span className="font-code-mono text-xs font-bold text-outline">#{idx + 1}</span>
                      <input
                        value={st.name}
                        onChange={(e) => setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
                        className="h-9 flex-1 rounded-xl bg-surface-container-lowest px-3 text-xs"
                      />
                      <select
                        value={st.approverRole}
                        onChange={(e) => setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, approverRole: e.target.value } : x)))}
                        className="h-9 rounded-xl bg-surface-container-lowest px-3 text-xs font-semibold"
                      >
                        {FORM_ROLES.map((r) => (
                          <option key={r} value={r}>{r}</option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Role Permissions Matrix */}
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <h2 className="mb-3 text-sm font-bold text-on-surface">Role-Based Permissions Matrix</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-outline-variant/15 uppercase text-outline">
                    <tr>
                      <th className="py-2 pr-3">Role</th>
                      <th className="px-2 py-2 text-center">Create</th>
                      <th className="px-2 py-2 text-center">Edit</th>
                      <th className="px-2 py-2 text-center">Submit</th>
                      <th className="px-2 py-2 text-center">Approve</th>
                      <th className="px-2 py-2 text-center">Export</th>
                      <th className="px-2 py-2 text-center">View</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/10">
                    {perms.map((p, idx) => (
                      <tr key={p.role}>
                        <td className="py-2.5 pr-3 font-code-mono font-bold text-on-surface">{p.role}</td>
                        {(['canCreate', 'canEdit', 'canSubmit', 'canApprove', 'canExport', 'canView'] as const).map((cap) => (
                          <td key={cap} className="px-2 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={p[cap]}
                              onChange={(e) => setPerms((prev) => prev.map((x, i) => (i === idx ? { ...x, [cap]: e.target.checked } : x)))}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    </UserShell>
  );
}
