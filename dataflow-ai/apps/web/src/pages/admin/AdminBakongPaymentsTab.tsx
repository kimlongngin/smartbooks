import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { toast } from '@/stores';

interface AdminBakongOverview {
  bakong: {
    mode: 'sandbox' | 'live';
    recipientAccountId: string;
    recipientName: string;
    tokenConfigured: boolean;
    liveVerificationReady: boolean;
    eligibilityNote: string;
  };
  summary: { pending: number; paid: number; failed: number; expired: number };
  intents: {
    id: string;
    paymentReference: string;
    recipientAccountId: string;
    amountCents: number;
    currency: 'USD' | 'KHR';
    status: string;
    failureReason: string | null;
    expiresAt: string;
    verifiedAt: string | null;
    createdAt: string;
    company: { id: string; name: string; displayName: string | null; slug: string };
    invoice: { id: string; invoiceNumber: string; planCode: string | null; billingCycle: string; status: string };
    transaction: { id: string; externalTxHash: string; fromAccountId: string | null; verifiedAt: string } | null;
  }[];
}

export function AdminBakongPaymentsTab({ km }: { km: boolean }) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState('');

  const q = useQuery({
    queryKey: ['admin', 'bakong-payments', statusFilter],
    queryFn: () =>
      api<AdminBakongOverview>('/admin/payments/bakong/overview', {
        query: { status: statusFilter || undefined },
      }),
  });

  const reconcileMut = useMutation({
    mutationFn: (intentId: string) =>
      api<{ status: string; error?: string }>(`/admin/payments/bakong/intents/${intentId}/reconcile`, { method: 'POST' }),
    onSuccess: (res) => {
      toast.info(`Reconciliation result: ${res.status}${res.error ? ` (${res.error})` : ''}`);
      void qc.invalidateQueries({ queryKey: ['admin', 'bakong-payments'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'subscriptions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading && !q.data) return <Skeleton className="h-64 rounded-3xl" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  const { bakong, summary, intents } = q.data;

  return (
    <section className="space-y-4">
      {/* Bakong Account & Mode Status Banner */}
      <div
        className={cx(
          'flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs',
          bakong.mode === 'live'
            ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
            : 'border-amber-300 bg-amber-50 text-amber-950',
        )}
      >
        <div className="flex items-start gap-2.5">
          <Icon name="qr_code_2" className="mt-0.5 text-[20px] text-[#E1232E]" />
          <div>
            <div className="flex flex-wrap items-center gap-2 font-bold">
              <span>Bakong KHQR · {bakong.recipientAccountId}</span>
              <span className="rounded-full bg-black/10 px-2 py-0.5 font-code-mono text-[10px] uppercase">
                {bakong.mode}
              </span>
            </div>
            <p className="mt-0.5 opacity-90">{bakong.eligibilityNote}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => q.refetch()}
          className="inline-flex h-8 items-center gap-1 rounded-full bg-white px-3 text-xs font-bold text-slate-800 shadow-sm hover:bg-slate-100"
        >
          <Icon name="refresh" className="text-[15px]" /> {km ? 'ផ្ទុកឡើងវិញ' : 'Refresh'}
        </button>
      </div>

      {/* Status Filter Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {[
          { key: '', label: km ? 'ទាំងអស់' : 'All', count: summary.pending + summary.paid + summary.failed + summary.expired },
          { key: 'PENDING', label: km ? 'កំពុងរង់ចាំ' : 'Pending', count: summary.pending },
          { key: 'PAID', label: km ? 'បានបង់' : 'Paid', count: summary.paid },
          { key: 'FAILED', label: km ? 'បរាជ័យ' : 'Failed', count: summary.failed },
          { key: 'EXPIRED', label: km ? 'ផុតកំណត់' : 'Expired', count: summary.expired },
        ].map((pill) => (
          <button
            key={pill.key || 'all'}
            type="button"
            onClick={() => setStatusFilter(pill.key)}
            className={cx(
              'inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition-colors',
              statusFilter === pill.key
                ? 'bg-primary text-white'
                : 'bg-surface-container-lowest text-on-surface-variant ring-1 ring-outline-variant/20 hover:bg-surface-container',
            )}
          >
            <span>{pill.label}</span>
            <span className="font-code-mono text-[11px] opacity-80">{fmtInt(pill.count)}</span>
          </button>
        ))}
      </div>

      {/* Reconciliation Table */}
      <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
        {intents.length === 0 ? (
          <div className="py-10 text-center text-xs text-outline">
            {km ? 'មិនទាន់មានប្រតិបត្តិការ Bakong KHQR ទេ' : 'No Bakong KHQR payment intents yet'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-outline-variant/15 bg-surface-container-low/50 text-xs uppercase text-outline">
                <tr>
                  <th className="px-4 py-3">{km ? 'ក្រុមហ៊ុន' : 'Workspace'}</th>
                  <th className="px-3 py-3">{km ? 'វិក្កយបត្រ / យោង' : 'Invoice / Ref'}</th>
                  <th className="px-3 py-3">{km ? 'ទឹកប្រាក់' : 'Amount'}</th>
                  <th className="px-3 py-3">{km ? 'ស្ថានភាព' : 'Status'}</th>
                  <th className="px-3 py-3">Bakong Tx</th>
                  <th className="px-3 py-3">{km ? 'ពេលវេលា' : 'Created'}</th>
                  <th className="px-4 py-3 text-right">{km ? 'ផ្ទៀងផ្ទាត់' : 'Reconcile'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/10">
                {intents.map((it) => (
                  <tr key={it.id} className="hover:bg-surface-container-low/40">
                    <td className="px-4 py-3">
                      <div className="font-bold text-on-surface">{it.company.displayName || it.company.name}</div>
                      <div className="font-code-mono text-[11px] text-outline">
                        {it.invoice.planCode ?? '—'} · {it.invoice.billingCycle}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="font-code-mono text-xs font-bold text-on-surface">{it.invoice.invoiceNumber}</div>
                      <div className="font-code-mono text-[11px] text-outline">{it.paymentReference}</div>
                    </td>
                    <td className="px-3 py-3 font-code-mono text-xs font-bold text-on-surface">
                      {it.currency === 'KHR' ? `${Math.round(it.amountCents / 100).toLocaleString()} ៛` : `$${(it.amountCents / 100).toFixed(2)}`}
                    </td>
                    <td className="px-3 py-3">
                      <StatusPill
                        status={it.status === 'PAID' ? 'READY' : it.status === 'PENDING' ? 'QUEUED' : 'FAILED'}
                        label={it.status}
                      />
                      {it.failureReason && <div className="mt-1 max-w-[200px] truncate text-[10px] text-error" title={it.failureReason}>{it.failureReason}</div>}
                    </td>
                    <td className="px-3 py-3 font-code-mono text-[11px] text-on-surface-variant">
                      {it.transaction?.externalTxHash ?? '—'}
                    </td>
                    <td className="px-3 py-3 font-code-mono text-[11px] text-outline">
                      {new Date(it.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {it.status === 'PENDING' && (
                        <button
                          type="button"
                          disabled={reconcileMut.isPending}
                          onClick={() => reconcileMut.mutate(it.id)}
                          className="inline-flex h-8 items-center gap-1 rounded-full bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary hover:text-white"
                        >
                          <Icon name="sync" className="text-[15px]" />
                          {km ? 'ផ្ទៀងផ្ទាត់ឡើងវិញ' : 'Re-verify'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
