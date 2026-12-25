import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { useActiveCompany } from '@/stores';
import { Chip, PageTitle, btnSecondary, inputCls, money, shortDate } from './shared';

type Box = 'unbilled' | 'unpaid' | 'overdue' | 'paid';
interface Row {
  kind: 'QUOTE' | 'ORDER';
  id: string;
  number: string;
  customerId: string | null;
  customerName: string;
  phone?: string | null;
  date: string;
  dueDate: string | null;
  amount: number;
  balance: number;
  status: string;
  daysOverdue: number;
  isFinanceCharge?: boolean;
}
interface Paid {
  kind: 'PAYMENT';
  id: string;
  number: string;
  orderId: string;
  customerName: string;
  date: string;
  amount: number;
  method: string;
}
interface Tracker {
  boxes: Record<Box, { count: number; amount: number }>;
  unbilled: Row[];
  unpaid: Row[];
  overdue: Row[];
  paid: Paid[];
}

/** QuickBooks-style Income Tracker: Unbilled → Unpaid → Overdue → Paid, with the next step on each row. */
export default function IncomeTrackerPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const [box, setBox] = useState<Box>('overdue');
  const [q, setQ] = useState('');
  const tq = useQuery({
    queryKey: ['customer-tools', 'income-tracker', company?.id],
    queryFn: () => api<Tracker>('/commerce/customer-tools/income-tracker'),
    enabled: Boolean(company?.id),
    refetchInterval: 60_000,
  });
  const d = tq.data;

  const BOXES: { key: Box; en: string; km: string; hint: string; hintKm: string; icon: string; bar: string; ring: string; text: string }[] = [
    { key: 'unbilled', en: 'Not invoiced yet', km: 'មិនទាន់ចេញវិក្កយបត្រ', hint: 'Accepted quotes & pending orders', hintKm: 'សម្រង់បានយល់ព្រម & ការបញ្ជាទិញរង់ចាំ', icon: 'pending', bar: 'bg-violet-500', ring: 'ring-violet-200 border-violet-300', text: 'text-violet-700' },
    { key: 'unpaid', en: 'Unpaid — not due', km: 'មិនទាន់បង់ — មិនទាន់ដល់ថ្ងៃ', hint: 'Invoices still within their terms', hintKm: 'វិក្កយបត្រនៅក្នុងរយៈពេលកំណត់', icon: 'schedule', bar: 'bg-blue-500', ring: 'ring-blue-200 border-blue-300', text: 'text-blue-700' },
    { key: 'overdue', en: 'Overdue', km: 'ហួសកំណត់', hint: 'Past the due date — follow up', hintKm: 'ហួសថ្ងៃកំណត់ — ត្រូវតាមដាន', icon: 'warning', bar: 'bg-rose-500', ring: 'ring-rose-200 border-rose-300', text: 'text-rose-700' },
    { key: 'paid', en: 'Paid — last 30 days', km: 'បានបង់ — ៣០ ថ្ងៃចុងក្រោយ', hint: 'Money received', hintKm: 'ប្រាក់បានទទួល', icon: 'check_circle', bar: 'bg-emerald-500', ring: 'ring-emerald-200 border-emerald-300', text: 'text-emerald-700' },
  ];

  const total = d ? Math.max(1, d.boxes.unbilled.amount + d.boxes.unpaid.amount + d.boxes.overdue.amount + d.boxes.paid.amount) : 1;
  const s = q.trim().toLowerCase();
  const rows = useMemo(() => {
    if (!d) return [];
    const list = box === 'paid' ? d.paid : d[box];
    return (list as (Row | Paid)[]).filter((r) => !s || r.customerName.toLowerCase().includes(s) || r.number.toLowerCase().includes(s));
  }, [d, box, s]);

  return (
    <UserShell breadcrumb={t('Income Tracker', 'តាមដានចំណូល')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <PageTitle
          icon="query_stats"
          gradient="from-emerald-500 to-teal-600"
          title={t('Income Tracker', 'តាមដានចំណូល')}
          subtitle={t('Everything customers will pay you, from accepted quote to money in the bank. Click a box to see the list.', 'អ្វីៗដែលអតិថិជននឹងបង់ ចាប់ពីសម្រង់តម្លៃ រហូតដល់ប្រាក់ចូលធនាគារ។ ចុចប្រអប់ដើម្បីមើលបញ្ជី។')}
          actions={
            <>
              <Link to="/app/customers/statements" className={btnSecondary}>
                <Icon name="description" className="text-[18px]" /> {t('Statements', 'របាយការណ៍គណនី')}
              </Link>
              <Link to="/app/accounting/ar" className={btnSecondary}>
                <Icon name="account_balance_wallet" className="text-[18px]" /> {t('Receive payment', 'ទទួលការបង់ប្រាក់')}
              </Link>
            </>
          }
        />

        {tq.isError ? (
          <ErrorState error={tq.error} onRetry={() => tq.refetch()} />
        ) : !d ? (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32 rounded-2xl" />)}</div>
        ) : (
          <>
            {/* Money flow bar */}
            <div className="flex h-3 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={t('Share of each stage', 'ចំណែកនីមួយៗ')}>
              {BOXES.map((b) => (d.boxes[b.key].amount > 0 ? <div key={b.key} className={cx('h-full border-r-2 border-white last:border-0', b.bar)} style={{ width: `${(d.boxes[b.key].amount / total) * 100}%` }} title={`${km ? b.km : b.en}: ${money(d.boxes[b.key].amount)}`} /> : null))}
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {BOXES.map((b) => (
                <button
                  key={b.key}
                  type="button"
                  onClick={() => setBox(b.key)}
                  aria-pressed={box === b.key}
                  className={cx('relative flex flex-col gap-1 overflow-hidden rounded-2xl border bg-white p-4 text-left transition hover:shadow-md', box === b.key ? `ring-2 ${b.ring}` : 'border-slate-200')}
                >
                  <span className={cx('absolute inset-x-0 top-0 h-1', b.bar)} />
                  <span className={cx('flex items-center gap-1.5 text-[12px] font-bold', b.text)}>
                    <Icon name={b.icon} className="text-[17px]" /> {km ? b.km : b.en}
                  </span>
                  <span className="font-metric-display text-[26px] font-bold leading-tight text-slate-900">{money(d.boxes[b.key].amount)}</span>
                  <span className="text-[12px] text-slate-500">
                    {d.boxes[b.key].count} {b.key === 'paid' ? t('payments', 'ការបង់ប្រាក់') : t('items', 'ធាតុ')} · {km ? b.hintKm : b.hint}
                  </span>
                </button>
              ))}
            </div>

            <section className="rounded-2xl border border-slate-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                <h2 className="text-[15px] font-bold text-slate-900">{km ? BOXES.find((b) => b.key === box)!.km : BOXES.find((b) => b.key === box)!.en}</h2>
                <div className="relative w-64">
                  <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[17px] text-slate-400" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Customer or number…', 'អតិថិជន ឬលេខ…')} className={cx(inputCls, 'h-9 pl-9')} />
                </div>
              </div>
              {rows.length === 0 ? (
                <EmptyState icon={box === 'overdue' ? 'celebration' : 'inbox'} title={box === 'overdue' ? t('Nothing overdue', 'គ្មានអ្វីហួសកំណត់') : t('Nothing here', 'គ្មានទិន្នន័យ')} />
              ) : (
                <div className="max-h-[620px] overflow-auto">
                  <table className="w-full text-[13px]">
                    <thead className="sticky top-0 bg-white">
                      <tr className="border-b border-slate-200 text-left text-[11px] uppercase tracking-wide text-slate-500">
                        <th className="px-4 py-2">{t('Customer', 'អតិថិជន')}</th>
                        <th className="px-3 py-2">{t('Number', 'លេខ')}</th>
                        <th className="px-3 py-2">{t('Date', 'កាលបរិច្ឆេទ')}</th>
                        {box !== 'paid' && <th className="px-3 py-2">{t('Due', 'ថ្ងៃកំណត់')}</th>}
                        <th className="px-3 py-2 text-right">{box === 'paid' ? t('Received', 'បានទទួល') : t('Amount', 'ចំនួន')}</th>
                        {box !== 'paid' && box !== 'unbilled' && <th className="px-3 py-2 text-right">{t('Still owed', 'នៅជំពាក់')}</th>}
                        <th className="px-4 py-2 text-right">{t('Next step', 'ជំហានបន្ទាប់')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) =>
                        r.kind === 'PAYMENT' ? (
                          <tr key={r.id} className="border-b border-slate-100 hover:bg-slate-50/70">
                            <td className="px-4 py-2.5 font-semibold text-slate-900">{r.customerName}</td>
                            <td className="px-3 py-2.5 font-code-mono text-slate-600">{r.number}</td>
                            <td className="px-3 py-2.5 text-slate-500">{shortDate(r.date, km)}</td>
                            <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-emerald-700">{money(r.amount)}</td>
                            <td className="px-4 py-2.5 text-right"><Chip tone="green" icon="payments">{r.method.replace(/_/g, ' ').toLowerCase()}</Chip></td>
                          </tr>
                        ) : (
                          <tr key={`${r.kind}-${r.id}`} className="border-b border-slate-100 hover:bg-slate-50/70">
                            <td className="px-4 py-2.5">
                              <div className="font-semibold text-slate-900">{r.customerName}</div>
                              {r.phone && <div className="text-[11px] text-slate-400">{r.phone}</div>}
                            </td>
                            <td className="px-3 py-2.5">
                              <span className="font-code-mono text-slate-700">{r.number}</span>
                              <div className="mt-0.5 flex gap-1">
                                {r.kind === 'QUOTE' ? <Chip tone="violet">{t('Quote', 'សម្រង់')}</Chip> : r.status === 'PENDING' ? <Chip tone="slate">{t('Pending order', 'រង់ចាំ')}</Chip> : null}
                                {r.isFinanceCharge && <Chip tone="amber">{t('Finance charge', 'ការប្រាក់')}</Chip>}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-slate-500">{shortDate(r.date, km)}</td>
                            {box !== 'paid' && (
                              <td className="px-3 py-2.5">
                                {r.dueDate ? <span className="text-slate-600">{shortDate(r.dueDate, km)}</span> : <span className="text-slate-400">{r.kind === 'QUOTE' || r.status === 'PENDING' ? '—' : t('On receipt', 'ពេលទទួល')}</span>}
                                {r.daysOverdue > 0 && (
                                  <div className="mt-0.5">
                                    <Chip tone={r.daysOverdue > 60 ? 'red' : 'amber'} icon="warning">
                                      {r.daysOverdue} {t('days late', 'ថ្ងៃយឺត')}
                                    </Chip>
                                  </div>
                                )}
                              </td>
                            )}
                            <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{money(r.amount)}</td>
                            {box !== 'unbilled' && <td className={cx('px-3 py-2.5 text-right font-semibold tabular-nums', r.daysOverdue > 0 ? 'text-rose-600' : 'text-slate-900')}>{money(r.balance)}</td>}
                            <td className="px-4 py-2.5 text-right">
                              <div className="flex justify-end gap-1.5">
                                {r.kind === 'QUOTE' ? (
                                  <Link to="/app/commerce?tab=quotations" className="inline-flex h-8 items-center gap-1 rounded-lg bg-violet-600 px-2.5 text-[12px] font-semibold text-white hover:bg-violet-700">
                                    <Icon name="shopping_cart_checkout" className="text-[15px]" /> {t('Make the sale', 'លក់')}
                                  </Link>
                                ) : r.status === 'PENDING' ? (
                                  <Link to="/app/sales/fulfillment" className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-800 px-2.5 text-[12px] font-semibold text-white hover:bg-slate-900">
                                    <Icon name="local_shipping" className="text-[15px]" /> {t('Confirm & ship', 'បញ្ជាក់ & ដឹក')}
                                  </Link>
                                ) : (
                                  <Link to="/app/accounting/ar" className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-[12px] font-semibold text-white hover:bg-emerald-700">
                                    <Icon name="payments" className="text-[15px]" /> {t('Collect', 'ប្រមូល')}
                                  </Link>
                                )}
                                {r.customerId && r.kind === 'ORDER' && r.status !== 'PENDING' && (
                                  <Link to={`/app/customers/statements?customer=${r.customerId}`} title={t('Statement', 'របាយការណ៍គណនី')} className="inline-flex h-8 items-center rounded-lg border border-slate-200 px-2 text-slate-600 hover:bg-slate-50">
                                    <Icon name="description" className="text-[16px]" />
                                  </Link>
                                )}
                              </div>
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </UserShell>
  );
}
