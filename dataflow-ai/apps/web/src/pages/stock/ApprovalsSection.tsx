import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores';
import { btnDanger, btnPrimary, btnSecondary, cardCls, fieldCls, money, useCompanyRole, type TransferSummary } from './stockShared';

/** Transfers waiting for the signed-in user's decision (own requests are excluded unless a policy allows self-approval). */
export function ApprovalsSection() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { company } = useCompanyRole();
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const q = useQuery({
    queryKey: ['stock', 'approvals', company?.id],
    queryFn: () => api<{ items: TransferSummary[] }>('/commerce/stock-transfers/approvals'),
    enabled: Boolean(company?.id),
  });
  const decide = useMutation({
    mutationFn: ({ id, step, body }: { id: string; step: 'approve' | 'reject'; body: unknown }) => api(`/commerce/stock-transfers/${id}/${step}`, { method: 'POST', body }),
    onSuccess: (_r, v) => {
      toast.success(v.step === 'approve' ? t('Approved — ready to dispatch', 'បានអនុម័ត — រួចរាល់ដឹក') : t('Rejected', 'បានបដិសេធ'));
      setRejecting(null);
      setReason('');
      qc.invalidateQueries({ queryKey: ['stock'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <section className={cardCls}>
      <div className="border-b border-slate-100 p-4">
        <h2 className="text-base font-bold text-slate-900">{t('Waiting for your approval', 'រង់ចាំការអនុម័តរបស់អ្នក')}</h2>
        <p className="text-[12px] text-slate-500">{t('Transfers above a policy threshold. You cannot approve your own requests.', 'ការផ្ទេរលើសកម្រិតគោលការណ៍។ អ្នកមិនអាចអនុម័តសំណើខ្លួនឯងបានទេ។')}</p>
      </div>
      {q.isError ? (
        <div className="p-4">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      ) : !q.data ? (
        <div className="space-y-2 p-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : (q.data?.items.length ?? 0) === 0 ? (
        <EmptyState icon="task_alt" title={t('Nothing waiting for you', 'គ្មានអ្វីរង់ចាំអ្នកទេ')} description={t('New requests above the approval threshold will appear here and in your notifications.', 'សំណើថ្មីនឹងបង្ហាញនៅទីនេះ និងក្នុងការជូនដំណឹង។')} />
      ) : (
        <ul className="divide-y divide-slate-100">
          {q.data!.items.map((x) => (
            <li key={x.id} className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="min-w-0">
                <Link to={`/app/stock/transfers?id=${x.id}`} className="font-mono font-semibold text-blue-700 hover:underline">
                  {x.transferNumber}
                </Link>
                <div className="mt-0.5 text-sm">
                  <b>{x.fromWarehouse.name}</b> → <b>{x.toWarehouse.name}</b> · {fmtInt(x.totalQty)} {t('units', 'ឯកតា')} · <b>{money(x.totalValue)}</b>
                </div>
                <div className="text-[12px] text-slate-500">
                  {t('Requested by', 'ស្នើដោយ')} {x.requestedByName} · {fmtDateTime(x.submittedAt ?? x.createdAt)}
                  {x.reason && ` · ${x.reason}`}
                </div>
              </div>
              {rejecting === x.id ? (
                <div className="flex flex-wrap items-center gap-2">
                  <input className={`${fieldCls} w-64`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('Reason (at least 3 characters)', 'មូលហេតុ (យ៉ាងតិច 3 តួ)')} aria-label={t('Rejection reason', 'មូលហេតុបដិសេធ')} autoFocus />
                  <button type="button" className={btnSecondary} onClick={() => setRejecting(null)}>
                    {t('Back', 'ត្រឡប់')}
                  </button>
                  <button type="button" className={btnDanger} disabled={reason.trim().length < 3 || decide.isPending} onClick={() => decide.mutate({ id: x.id, step: 'reject', body: { reason: reason.trim() } })}>
                    {t('Confirm reject', 'បញ្ជាក់បដិសេធ')}
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Link to={`/app/stock/transfers?id=${x.id}`} className={btnSecondary}>
                    <Icon name="visibility" className="text-[16px]" /> {t('Details', 'លម្អិត')}
                  </Link>
                  <button type="button" className={btnDanger} onClick={() => { setRejecting(x.id); setReason(''); }}>
                    <Icon name="block" className="text-[16px]" /> {t('Reject', 'បដិសេធ')}
                  </button>
                  <button type="button" className={btnPrimary} disabled={decide.isPending} onClick={() => decide.mutate({ id: x.id, step: 'approve', body: {} })}>
                    <Icon name="task_alt" className="text-[16px]" /> {t('Approve', 'អនុម័ត')}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
