import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Pagination, Skeleton, StatusPill } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { toast, useActiveCompany } from '@/stores';
import type { SmartFormDTO } from './smartFormsTypes';

interface SubmissionRow {
  id: string;
  status: string;
  submitterName: string | null;
  values: Record<string, unknown>;
  computedValues: Record<string, unknown>;
  etlSyncedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
  version: { version: number };
}

export default function SmartFormSubmissionsPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const [status, setStatus] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  const formQ = useQuery({
    queryKey: ['forms', 'detail', id, activeCompany?.id],
    queryFn: () => api<{ form: SmartFormDTO }>(`/forms/${id}`),
    enabled: Boolean(id),
  });

  const subsQ = useQuery({
    queryKey: ['forms', 'submissions', id, activeCompany?.id, status, dateFrom, dateTo, page],
    queryFn: () =>
      api<{ items: SubmissionRow[]; total: number; page: number; pageSize: number }>(`/forms/${id}/submissions`, {
        query: { status: status || undefined, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined, page, pageSize: 15 },
      }),
    enabled: Boolean(id),
  });

  const reviewMut = useMutation({
    mutationFn: ({ subId, action, comment }: { subId: string; action: 'APPROVE' | 'REJECT'; comment?: string }) =>
      api(`/forms/${id}/submissions/${subId}/review`, { method: 'POST', body: { action, comment } }),
    onSuccess: (_res, vars) => {
      toast.success(vars.action === 'APPROVE' ? 'Approved & synced to Analytics!' : 'Submission rejected');
      void qc.invalidateQueries({ queryKey: ['forms'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const form = formQ.data?.form;
  const cols = (form?.draftSchema ?? []).filter((f) => f.fieldType !== 'CONDITIONAL_SECTION').slice(0, 5);

  return (
    <UserShell breadcrumb={`Submissions · ${form?.name ?? 'Smart Form'}`}>
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-space-lg py-space-xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link to="/app/forms" className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/20 hover:bg-primary hover:text-white">
              <Icon name="arrow_back" className="text-[18px]" />
            </Link>
            <div>
              <h1 className="text-lg font-bold text-on-surface">{form?.name ?? 'Form Submissions'}</h1>
              <p className="text-xs text-outline">{subsQ.data?.total ?? 0} total record(s)</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => downloadUrl(`/api/v1/forms/${id}/submissions/export`)}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface-container px-4 text-xs font-bold text-on-surface hover:bg-surface-container-high"
            >
              <Icon name="download" className="text-[16px]" /> Export CSV
            </button>
            <Link to={`/app/forms/${id}/analytics`} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-indigo-100 px-4 text-xs font-bold text-indigo-800 hover:bg-indigo-200">
              <Icon name="bar_chart" className="text-[16px]" /> View Dashboard
            </Link>
            <Link to={`/app/forms/${id}/submit`} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white hover:bg-primary-container">
              <Icon name="add" className="text-[16px]" /> New Record
            </Link>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2.5 rounded-2xl bg-surface-container-lowest p-3.5 shadow-sm ring-1 ring-outline-variant/15">
          <select value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} className="h-9 rounded-full bg-surface-container-low px-3.5 text-xs font-semibold">
            <option value="">All Statuses</option>
            {['DRAFT', 'SUBMITTED', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'ARCHIVED'].map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <input type="date" value={dateFrom} onChange={(e) => (setDateFrom(e.target.value), setPage(1))} className="h-9 rounded-full bg-surface-container-low px-3 text-xs" />
          <span className="text-xs text-outline">to</span>
          <input type="date" value={dateTo} onChange={(e) => (setDateTo(e.target.value), setPage(1))} className="h-9 rounded-full bg-surface-container-low px-3 text-xs" />
        </div>

        {subsQ.isLoading ? (
          <Skeleton className="h-72 rounded-3xl" />
        ) : subsQ.isError || !subsQ.data ? (
          <ErrorState error={subsQ.error} onRetry={() => subsQ.refetch()} />
        ) : (
          <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
            {subsQ.data.items.length === 0 ? (
              <div className="py-12 text-center text-xs text-outline">No submissions match your filters yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                    <tr>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-3 py-3">Submitter</th>
                      {cols.map((c) => (
                        <th key={c.fieldKey} className="px-3 py-3">{c.label}</th>
                      ))}
                      <th className="px-3 py-3">ETL</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/10">
                    {subsQ.data.items.map((s) => {
                      const merged = { ...s.values, ...s.computedValues };
                      return (
                        <tr key={s.id} className="hover:bg-surface-container-low/40">
                          <td className="px-4 py-3">
                            <StatusPill status={s.status === 'APPROVED' || s.status === 'SUBMITTED' ? 'READY' : s.status === 'REJECTED' ? 'FAILED' : 'QUEUED'} label={s.status} />
                          </td>
                          <td className="px-3 py-3">
                            <div className="font-semibold text-on-surface">{s.submitterName ?? 'Staff'}</div>
                            <div className="font-code-mono text-[10px] text-outline">v{s.version.version} · {new Date(s.createdAt).toLocaleDateString()}</div>
                          </td>
                          {cols.map((c) => (
                            <td key={c.fieldKey} className="px-3 py-3 font-code-mono text-on-surface">
                              {merged[c.fieldKey] !== null && merged[c.fieldKey] !== undefined ? String(merged[c.fieldKey]) : '—'}
                            </td>
                          ))}
                          <td className="px-3 py-3">
                            {s.etlSyncedAt ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                                <Icon name="check_circle" className="text-[12px]" /> Synced
                              </span>
                            ) : (
                              <span className="text-[10px] text-outline">Pending</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {s.status === 'PENDING_APPROVAL' && (
                              <div className="inline-flex gap-1.5">
                                <button
                                  type="button"
                                  disabled={reviewMut.isPending}
                                  onClick={() => reviewMut.mutate({ subId: s.id, action: 'APPROVE' })}
                                  className="inline-flex h-7 items-center gap-1 rounded-full bg-emerald-600 px-3 text-[11px] font-bold text-white hover:bg-emerald-700"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={reviewMut.isPending}
                                  onClick={() => reviewMut.mutate({ subId: s.id, action: 'REJECT', comment: 'Rejected in review' })}
                                  className="inline-flex h-7 items-center gap-1 rounded-full bg-rose-100 px-3 text-[11px] font-bold text-rose-700 hover:bg-rose-200"
                                >
                                  Reject
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="border-t border-outline-variant/15 px-4 py-3">
              <Pagination page={subsQ.data.page} pageSize={subsQ.data.pageSize} total={subsQ.data.total} onPage={setPage} label="submissions" />
            </div>
          </div>
        )}
      </div>
    </UserShell>
  );
}
