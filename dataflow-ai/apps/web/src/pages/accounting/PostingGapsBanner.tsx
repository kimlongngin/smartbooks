import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { Icon } from '@/components/ui';

interface Gaps {
  sales: { orderId: string; orderNumber: string; customerName: string; date: string; total: number; currency: string }[];
  payments: { paymentId: string; orderNumber: string; method: string; date: string; amount: number; currency: string }[];
  closedPeriods: string[];
  lastError: string | null;
}

const money = (n: number, c: string) => (c === 'KHR' ? `${Math.round(n).toLocaleString()}៛` : `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** Sales and payments that were invoiced/received but never reached the books, with a one-click fix. */
export function PostingGapsBanner() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['accounting', 'posting-gaps', company?.id],
    queryFn: () => api<Gaps>('/accounting/posting-gaps'),
    enabled: Boolean(company?.id),
    staleTime: 30_000,
  });
  const post = useMutation({
    mutationFn: () => api<{ sales: number; payments: number; failed: string[]; remaining: Gaps }>('/accounting/posting-gaps/post', { method: 'POST' }),
    onSuccess: (r) => {
      qc.setQueryData(['accounting', 'posting-gaps', company?.id], r.remaining);
      void qc.invalidateQueries({ queryKey: ['accounting'] });
      if (r.failed.length) toast.error(t(`Recorded ${r.sales} sales and ${r.payments} payments; ${r.failed.length} still failed: ${r.failed[0]}`, `បានកត់ត្រា ${r.sales} ការលក់ និង ${r.payments} ការបង់; ${r.failed.length} នៅមិនទាន់បាន៖ ${r.failed[0]}`));
      else toast.success(t(`Recorded ${r.sales} sales and ${r.payments} payments in the books.`, `បានកត់ត្រា ${r.sales} ការលក់ និង ${r.payments} ការបង់ ក្នុងបញ្ជី។`));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const g = q.data;
  if (!g || (!g.sales.length && !g.payments.length)) return null;
  const blocked = g.closedPeriods.length > 0;

  return (
    <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 gap-3">
          <Icon name="warning" className="mt-0.5 text-[22px] text-amber-600" />
          <div className="min-w-0">
            <div className="font-bold">
              {t(
                `${g.sales.length} sales and ${g.payments.length} payments are not in the books`,
                `${g.sales.length} ការលក់ និង ${g.payments.length} ការបង់ប្រាក់ មិនទាន់កត់ត្រាក្នុងបញ្ជីគណនេយ្យ`,
              )}
            </div>
            <div className="mt-0.5 text-sm">
              {blocked
                ? t(
                    `The accounting period ${g.closedPeriods.join(', ')} is closed, so they could not be recorded. Reopen it in Period Closing, then press "Record them now".`,
                    `រយៈពេលគណនេយ្យ ${g.closedPeriods.join(', ')} ត្រូវបានបិទ។ សូមបើកវាឡើងវិញ រួចចុច «កត់ត្រាឥឡូវនេះ»។`,
                  )
                : t('They were invoiced or paid but never reached the ledger, so reports leave them out.', 'ពួកវាបានចេញវិក្កយបត្រ ឬបង់រួច ប៉ុន្តែមិនទាន់ចូលបញ្ជីធំ ដូច្នេះរបាយការណ៍មិនរាប់បញ្ចូល។')}
              {g.lastError && !blocked && <span className="block text-xs text-amber-700">{t('Last error:', 'កំហុសចុងក្រោយ៖')} {g.lastError}</span>}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => setOpen((o) => !o)} className="h-9 rounded-xl border border-amber-300 bg-white px-3 text-sm font-semibold text-amber-800 hover:bg-amber-100">
            {open ? t('Hide list', 'លាក់បញ្ជី') : t('Show list', 'បង្ហាញបញ្ជី')}
          </button>
          {blocked && (
            <Link to="/app/accounting/periods" className="inline-flex h-9 items-center rounded-xl border border-amber-300 bg-white px-3 text-sm font-semibold text-amber-800 hover:bg-amber-100">
              {t('Period Closing', 'បិទរយៈពេល')}
            </Link>
          )}
          <button
            type="button"
            disabled={post.isPending}
            onClick={() => post.mutate()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-600 px-3 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-50"
          >
            <Icon name={post.isPending ? 'progress_activity' : 'playlist_add_check'} className={post.isPending ? 'animate-spin text-[18px]' : 'text-[18px]'} />
            {t('Record them now', 'កត់ត្រាឥឡូវនេះ')}
          </button>
        </div>
      </div>
      {open && (
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {g.sales.length > 0 && (
            <div className="overflow-hidden rounded-xl bg-white ring-1 ring-amber-200">
              <div className="border-b border-amber-100 px-3 py-1.5 text-xs font-bold">{t('Sales', 'ការលក់')}</div>
              <table className="w-full text-xs">
                <tbody>
                  {g.sales.slice(0, 30).map((s) => (
                    <tr key={s.orderId} className="border-t border-amber-50">
                      <td className="px-3 py-1">{s.date}</td>
                      <td className="px-3 py-1 font-semibold">{s.orderNumber}</td>
                      <td className="truncate px-3 py-1">{s.customerName}</td>
                      <td className="px-3 py-1 text-right tabular-nums">{money(s.total, s.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {g.payments.length > 0 && (
            <div className="overflow-hidden rounded-xl bg-white ring-1 ring-amber-200">
              <div className="border-b border-amber-100 px-3 py-1.5 text-xs font-bold">{t('Payments', 'ការបង់ប្រាក់')}</div>
              <table className="w-full text-xs">
                <tbody>
                  {g.payments.slice(0, 30).map((p) => (
                    <tr key={p.paymentId} className="border-t border-amber-50">
                      <td className="px-3 py-1">{p.date}</td>
                      <td className="px-3 py-1 font-semibold">{p.orderNumber}</td>
                      <td className="px-3 py-1">{p.method}</td>
                      <td className="px-3 py-1 text-right tabular-nums">{money(p.amount, p.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(g.sales.length > 30 || g.payments.length > 30) && <div className="text-xs md:col-span-2">{km ? 'បង្ហាញតែ ៣០ ដំបូង' : 'Showing the first 30 of each.'}</div>}
        </div>
      )}
    </div>
  );
}
