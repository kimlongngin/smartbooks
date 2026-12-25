import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

interface InboxItem {
  id: string;
  formId: string;
  status: string;
  submitterName: string | null;
  values: Record<string, unknown>;
  computedValues: Record<string, unknown>;
  submittedAt: string | null;
  form: { id: string; name: string; nameKm: string | null; category: string };
}

export default function SmartFormApprovalInboxPage() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const [filter, setFilter] = useState<'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'ALL'>('PENDING_APPROVAL');
  const [commentById, setCommentById] = useState<Record<string, string>>({});

  const q = useQuery({
    queryKey: ['forms', 'approvals', activeCompany?.id, filter],
    queryFn: () => api<{ items: InboxItem[] }>('/forms/approvals/inbox', { query: { status: filter } }),
  });

  const reviewMut = useMutation({
    mutationFn: ({ formId, subId, action, comment }: { formId: string; subId: string; action: 'APPROVE' | 'REJECT'; comment?: string }) =>
      api(`/forms/${formId}/submissions/${subId}/review`, { method: 'POST', body: { action, comment } }),
    onSuccess: (_r, v) => {
      toast.success(v.action === 'APPROVE' ? 'Approved & synced to ETL Analytics!' : 'Submission rejected');
      void qc.invalidateQueries({ queryKey: ['forms'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <UserShell breadcrumb="Approval Inbox">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-space-lg py-space-xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link to="/app/forms" className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/20 hover:bg-primary hover:text-white">
              <Icon name="arrow_back" className="text-[18px]" />
            </Link>
            <div>
              <h1 className="text-xl font-bold text-on-surface">Approval Inbox</h1>
              <p className="text-xs text-outline">Review pending form submissions before they enter ETL &amp; live dashboards</p>
            </div>
          </div>
          <div className="flex gap-1.5">
            {(['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'ALL'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setFilter(st)}
                className={cx('h-8 rounded-full px-3.5 text-xs font-bold', filter === st ? 'bg-primary text-white' : 'bg-surface-container-lowest text-on-surface-variant ring-1 ring-outline-variant/20')}
              >
                {st.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        {q.isLoading ? (
          <Skeleton className="h-64 rounded-3xl" />
        ) : q.isError || !q.data ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.data.items.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-outline-variant/40 bg-surface-container-lowest py-14 text-center text-xs text-outline">
            No items in this approval queue.
          </div>
        ) : (
          <div className="space-y-3">
            {q.data.items.map((item) => {
              const merged = { ...item.values, ...item.computedValues };
              return (
                <div key={item.id} className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="rounded-full bg-primary-fixed px-2.5 py-0.5 text-[10px] font-bold text-primary">{item.form.category}</span>
                      <span className="ml-2 text-sm font-bold text-on-surface">{item.form.name}</span>
                      <span className="ml-2 text-xs text-outline">by {item.submitterName ?? 'Staff'}</span>
                    </div>
                    <StatusPill status={item.status === 'APPROVED' ? 'READY' : item.status === 'REJECTED' ? 'FAILED' : 'QUEUED'} label={item.status} />
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 rounded-2xl bg-surface-container-low p-3 text-xs sm:grid-cols-4">
                    {Object.entries(merged)
                      .slice(0, 8)
                      .map(([k, v]) => (
                        <div key={k}>
                          <div className="text-[10px] uppercase text-outline">{k}</div>
                          <div className="truncate font-code-mono font-bold text-on-surface">{v === null || v === undefined ? '—' : String(v)}</div>
                        </div>
                      ))}
                  </div>
                  {item.status === 'PENDING_APPROVAL' && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <input
                        value={commentById[item.id] ?? ''}
                        onChange={(e) => setCommentById((p) => ({ ...p, [item.id]: e.target.value }))}
                        placeholder="Optional review note…"
                        className="h-9 flex-1 rounded-full bg-surface-container-low px-4 text-xs"
                      />
                      <button
                        type="button"
                        disabled={reviewMut.isPending}
                        onClick={() => reviewMut.mutate({ formId: item.formId, subId: item.id, action: 'APPROVE', comment: commentById[item.id] })}
                        className="inline-flex h-9 items-center gap-1 rounded-full bg-emerald-600 px-4 text-xs font-bold text-white hover:bg-emerald-700"
                      >
                        <Icon name="check" className="text-[16px]" /> Approve &amp; Sync ETL
                      </button>
                      <button
                        type="button"
                        disabled={reviewMut.isPending}
                        onClick={() => reviewMut.mutate({ formId: item.formId, subId: item.id, action: 'REJECT', comment: commentById[item.id] || 'Rejected' })}
                        className="inline-flex h-9 items-center gap-1 rounded-full bg-rose-100 px-4 text-xs font-bold text-rose-700 hover:bg-rose-200"
                      >
                        <Icon name="close" className="text-[16px]" /> Reject
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </UserShell>
  );
}
