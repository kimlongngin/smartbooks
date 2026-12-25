import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { Chip, CustomerPicker, Label, PageTitle, Panel, btnPrimary, btnSecondary, inputCls, money, shortDate, ymd, type CustomerLite } from './shared';

interface Statement {
  company: { name: string; phone: string | null; address: string | null; tin: string | null; logoUrl: string | null };
  customer: { id: string; name: string; nameKm: string | null; phone: string | null; email: string | null; address: string | null; creditLimit: number | null; creditTermsDays: number | null; customerType: string };
  period: { from: string; to: string };
  openingBalance: number;
  lines: { date: string; type: 'INVOICE' | 'FINANCE_CHARGE' | 'PAYMENT' | 'CREDIT_NOTE' | 'REFUND'; ref: string; detail: string; charge: number; credit: number; balance: number; dueDate?: string | null }[];
  totals: { charges: number; credits: number };
  closingBalance: number;
  aging: { current: number; d1_30: number; d31_60: number; d61_90: number; d90: number };
  openInvoices: { orderNumber: string; orderDate: string; dueDate: string | null; total: number; balance: number; daysOverdue: number }[];
  generatedAt: string;
}
interface Owing {
  customerId: string;
  name: string;
  balance: number;
  overdue: number;
  invoices: number;
}

const TYPE: Record<Statement['lines'][number]['type'], { en: string; km: string; tone: 'blue' | 'amber' | 'green' | 'violet' | 'red' }> = {
  INVOICE: { en: 'Invoice', km: 'វិក្កយបត្រ', tone: 'blue' },
  FINANCE_CHARGE: { en: 'Finance charge', km: 'ការប្រាក់', tone: 'amber' },
  PAYMENT: { en: 'Payment', km: 'ការបង់ប្រាក់', tone: 'green' },
  CREDIT_NOTE: { en: 'Credit note', km: 'កំណត់ត្រាឥណទាន', tone: 'violet' },
  REFUND: { en: 'Refund', km: 'សងប្រាក់វិញ', tone: 'red' },
};

/** Customer statements (QuickBooks "Create Statements"): opening balance, every invoice & payment, aging, print / PDF. */
export default function StatementsPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const [params, setParams] = useSearchParams();
  const today = new Date();
  const [from, setFrom] = useState(ymd(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(ymd(today));
  const [picked, setPicked] = useState<CustomerLite | null>(null);
  const customerId = params.get('customer') || picked?.id || '';

  const owingQ = useQuery({
    queryKey: ['customer-tools', 'statements', company?.id],
    queryFn: () => api<{ customers: Owing[] }>('/commerce/customer-tools/statements'),
    enabled: Boolean(company?.id),
  });
  const stQ = useQuery({
    queryKey: ['customer-tools', 'statement', company?.id, customerId, from, to],
    queryFn: () => api<Statement>(`/commerce/customer-tools/customers/${customerId}/statement`, { query: { from, to } }),
    enabled: Boolean(company?.id && customerId) && from <= to,
    placeholderData: (p) => p,
  });
  const st = stQ.data && stQ.data.customer.id === customerId ? stQ.data : null;

  const choose = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set('customer', id);
    else p.delete('customer');
    setParams(p, { replace: true });
  };
  useEffect(() => {
    if (picked) choose(picked.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);

  useEffect(() => {
    const after = () => document.documentElement.classList.remove('report-printing');
    window.addEventListener('afterprint', after);
    return () => window.removeEventListener('afterprint', after);
  }, []);
  const print = () => {
    document.documentElement.classList.add('report-printing');
    window.setTimeout(() => window.print(), 50);
  };
  const copyText = async () => {
    if (!st) return;
    const lines = [
      `${st.company.name} — ${t('Statement', 'របាយការណ៍គណនី')} ${st.period.from} → ${st.period.to}`,
      `${t('Customer', 'អតិថិជន')}: ${st.customer.name}`,
      `${t('Opening balance', 'សមតុល្យដើមគ្រា')}: ${money(st.openingBalance)}`,
      ...st.openInvoices.map((o) => `• ${o.orderNumber} ${shortDate(o.orderDate)} — ${money(o.balance)}${o.daysOverdue ? ` (${o.daysOverdue} ${t('days late', 'ថ្ងៃយឺត')})` : ''}`),
      `${t('Amount due', 'ចំនួនត្រូវបង់')}: ${money(st.closingBalance)}`,
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    toast.success(t('Copied — paste it in Telegram or Messenger', 'បានចម្លង — បិទភ្ជាប់ក្នុង Telegram ឬ Messenger'));
  };

  const presets: [string, () => void][] = [
    [t('This month', 'ខែនេះ'), () => (setFrom(ymd(new Date(today.getFullYear(), today.getMonth(), 1))), setTo(ymd(today)))],
    [t('Last month', 'ខែមុន'), () => (setFrom(ymd(new Date(today.getFullYear(), today.getMonth() - 1, 1))), setTo(ymd(new Date(today.getFullYear(), today.getMonth(), 0))))],
    [t('Last 90 days', '៩០ ថ្ងៃ'), () => (setFrom(ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 89))), setTo(ymd(today)))],
    [t('This year', 'ឆ្នាំនេះ'), () => (setFrom(ymd(new Date(today.getFullYear(), 0, 1))), setTo(ymd(today)))],
  ];
  const owing = owingQ.data?.customers ?? [];
  const selectedName = useMemo(() => owing.find((o) => o.customerId === customerId)?.name ?? picked?.name ?? st?.customer.name, [owing, customerId, picked, st]);

  return (
    <UserShell breadcrumb={t('Customer statements', 'របាយការណ៍គណនីអតិថិជន')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <PageTitle
          icon="description"
          gradient="from-sky-500 to-blue-600"
          title={t('Customer statements', 'របាយការណ៍គណនីអតិថិជន')}
          subtitle={t('A summary of a customer’s account for a period: invoices, payments, credit notes and what is still due. Print it or send it.', 'សង្ខេបគណនីអតិថិជន៖ វិក្កយបត្រ ការបង់ប្រាក់ កំណត់ត្រាឥណទាន និងចំនួននៅជំពាក់។')}
          actions={
            st && (
              <>
                <button type="button" onClick={copyText} className={btnSecondary}>
                  <Icon name="content_copy" className="text-[18px]" /> {t('Copy for Telegram', 'ចម្លងសម្រាប់ Telegram')}
                </button>
                <button type="button" onClick={print} className={btnPrimary}>
                  <Icon name="print" className="text-[18px]" /> {t('Print / PDF', 'បោះពុម្ព / PDF')}
                </button>
              </>
            )
          }
        />

        <div className="grid gap-4 xl:grid-cols-[320px_1fr] print:block">
          {/* Left: who owes */}
          <div className="flex flex-col gap-4 print:hidden">
            <Panel bodyClass="p-3">
              <Label>{t('Customer', 'អតិថិជន')}</Label>
              <CustomerPicker value={null} onChange={(c) => c && setPicked(c)} placeholder={t('Search any customer…', 'ស្វែងរកអតិថិជន…')} />
              <div className="mt-3">
                <Label>{t('Period', 'រយៈពេល')}</Label>
                <div className="mb-2 flex flex-wrap gap-1">
                  {presets.map(([l, f]) => (
                    <button key={l} type="button" onClick={f} className="h-8 rounded-lg bg-slate-100 px-2.5 text-[12px] font-semibold text-slate-600 hover:bg-slate-200">
                      {l}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={cx(inputCls, 'h-9')} />
                  <span className="text-slate-400">→</span>
                  <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={cx(inputCls, 'h-9')} />
                </div>
              </div>
            </Panel>
            <Panel title={t('Customers who owe', 'អតិថិជនដែលជំពាក់')} icon="group" bodyClass="max-h-[520px] overflow-y-auto p-1.5">
              {owingQ.isLoading ? (
                <Skeleton className="h-40" />
              ) : owing.length === 0 ? (
                <div className="py-8 text-center text-[13px] text-slate-400">{t('No one owes you money 🎉', 'គ្មាននរណាជំពាក់ 🎉')}</div>
              ) : (
                owing.map((o) => (
                  <button
                    key={o.customerId}
                    type="button"
                    onClick={() => (setPicked(null), choose(o.customerId))}
                    className={cx('flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left transition', o.customerId === customerId ? 'bg-blue-50 ring-1 ring-blue-200' : 'hover:bg-slate-50')}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-semibold text-slate-900">{o.name}</span>
                      <span className="block text-[11px] text-slate-400">
                        {o.invoices} {t('open invoices', 'វិក្កយបត្របើក')}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-[13px] font-bold tabular-nums text-slate-900">{money(o.balance)}</span>
                      {o.overdue > 0 && <span className="block text-[11px] font-semibold text-rose-600">{money(o.overdue)} {t('late', 'យឺត')}</span>}
                    </span>
                  </button>
                ))
              )}
            </Panel>
          </div>

          {/* Right: the statement (this part prints) */}
          <div>
            {!customerId ? (
              <Panel>
                <EmptyState icon="description" title={t('Choose a customer', 'ជ្រើសអតិថិជន')} description={t('Pick someone on the left, or search any customer.', 'ជ្រើសនៅខាងឆ្វេង ឬស្វែងរកអតិថិជន។')} />
              </Panel>
            ) : stQ.isError ? (
              <ErrorState error={stQ.error} onRetry={() => stQ.refetch()} />
            ) : !st ? (
              <Skeleton className="h-[520px] rounded-2xl" />
            ) : (
              <article className="rounded-2xl border border-slate-200 bg-white p-6 print:border-0 print:p-0">
                {/* Letterhead */}
                <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                  <div className="flex items-center gap-3">
                    {st.company.logoUrl && <img src={st.company.logoUrl} alt="" className="h-12 w-12 rounded-lg object-contain" />}
                    <div>
                      <div className="text-[18px] font-bold text-slate-900">{st.company.name}</div>
                      <div className="text-[12px] text-slate-500">{[st.company.address, st.company.phone, st.company.tin && `TIN ${st.company.tin}`].filter(Boolean).join(' · ')}</div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[20px] font-black uppercase tracking-wide text-blue-700">{t('Statement', 'របាយការណ៍គណនី')}</div>
                    <div className="text-[12px] text-slate-500">
                      {shortDate(st.period.from + 'T00:00:00', km)} – {shortDate(st.period.to + 'T00:00:00', km)}
                    </div>
                  </div>
                </header>

                <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_auto]">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{t('To', 'ជូន')}</div>
                    <div className="text-[16px] font-bold text-slate-900">{selectedName}</div>
                    {st.customer.nameKm && <div className="text-[13px] text-slate-600">{st.customer.nameKm}</div>}
                    <div className="text-[12px] text-slate-500">{[st.customer.phone, st.customer.email, st.customer.address].filter(Boolean).join(' · ')}</div>
                    <div className="mt-1 text-[12px] text-slate-500">
                      {t('Terms', 'លក្ខខណ្ឌ')}: {st.customer.creditTermsDays === null ? t('company default', 'លំនាំដើម') : st.customer.creditTermsDays === 0 ? t('due on receipt', 'បង់ពេលទទួល') : t(`net ${st.customer.creditTermsDays} days`, `${st.customer.creditTermsDays} ថ្ងៃ`)}
                      {st.customer.creditLimit !== null && ` · ${t('Credit limit', 'ដែនកំណត់ឥណទាន')} ${money(st.customer.creditLimit, 0)}`}
                    </div>
                  </div>
                  <div className="rounded-xl bg-blue-600 px-5 py-3 text-right text-white">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-blue-100">{t('Amount due', 'ចំនួនត្រូវបង់')}</div>
                    <div className="font-metric-display text-[28px] font-bold leading-tight">{money(st.closingBalance)}</div>
                    <div className="text-[11px] text-blue-100">{t('as of', 'គិតត្រឹម')} {shortDate(st.period.to + 'T00:00:00', km)}</div>
                  </div>
                </div>

                {/* Lines */}
                <table className="mt-5 w-full text-[13px]">
                  <thead>
                    <tr className="border-y border-slate-200 bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                      <th className="px-3 py-2">{t('Date', 'កាលបរិច្ឆេទ')}</th>
                      <th className="px-3 py-2">{t('Type', 'ប្រភេទ')}</th>
                      <th className="px-3 py-2">{t('Details', 'ព័ត៌មាន')}</th>
                      <th className="px-3 py-2 text-right">{t('Charges', 'ត្រូវបង់')}</th>
                      <th className="px-3 py-2 text-right">{t('Payments', 'បានបង់')}</th>
                      <th className="px-3 py-2 text-right">{t('Balance', 'សមតុល្យ')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-slate-100 bg-slate-50/50">
                      <td className="px-3 py-2 text-slate-500">{shortDate(st.period.from + 'T00:00:00', km)}</td>
                      <td className="px-3 py-2" colSpan={4}>
                        <span className="font-semibold text-slate-700">{t('Opening balance', 'សមតុល្យដើមគ្រា')}</span>
                      </td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">{money(st.openingBalance)}</td>
                    </tr>
                    {st.lines.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-3 py-6 text-center text-slate-400">
                          {t('No activity in this period', 'គ្មានសកម្មភាពក្នុងរយៈពេលនេះ')}
                        </td>
                      </tr>
                    ) : (
                      st.lines.map((l, i) => (
                        <tr key={i} className="border-b border-slate-100">
                          <td className="whitespace-nowrap px-3 py-2 text-slate-500">{shortDate(l.date, km)}</td>
                          <td className="px-3 py-2">
                            <Chip tone={TYPE[l.type].tone}>{km ? TYPE[l.type].km : TYPE[l.type].en}</Chip>
                          </td>
                          <td className="px-3 py-2 text-slate-700">
                            <span className="font-code-mono text-[12px] text-slate-500">{l.ref}</span> {l.type === 'INVOICE' || l.type === 'FINANCE_CHARGE' ? (l.dueDate ? `· ${t('due', 'កំណត់')} ${shortDate(l.dueDate, km)}` : '') : `· ${l.detail}`}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">{l.charge ? money(l.charge) : ''}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-emerald-700">{l.credit ? money(l.credit) : ''}</td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">{money(l.balance)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-300 font-bold">
                      <td className="px-3 py-2" colSpan={3}>
                        {t('Totals for the period', 'សរុបក្នុងរយៈពេល')}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(st.totals.charges)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-emerald-700">{money(st.totals.credits)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(st.closingBalance)}</td>
                    </tr>
                  </tfoot>
                </table>

                {/* Aging */}
                <div className="mt-5 grid grid-cols-5 overflow-hidden rounded-xl border border-slate-200 text-center">
                  {(
                    [
                      ['current', t('Not due yet', 'មិនទាន់ដល់')],
                      ['d1_30', t('1–30 days late', 'យឺត ១–៣០ ថ្ងៃ')],
                      ['d31_60', t('31–60 days', '៣១–៦០ ថ្ងៃ')],
                      ['d61_90', t('61–90 days', '៦១–៩០ ថ្ងៃ')],
                      ['d90', t('Over 90 days', 'លើស ៩០ ថ្ងៃ')],
                    ] as [keyof Statement['aging'], string][]
                  ).map(([k, label], i) => (
                    <div key={k} className={cx('px-2 py-2.5', i > 0 && 'border-l border-slate-200', k !== 'current' && st.aging[k] > 0 && 'bg-rose-50/60')}>
                      <div className="text-[11px] font-semibold text-slate-500">{label}</div>
                      <div className={cx('text-[14px] font-bold tabular-nums', k !== 'current' && st.aging[k] > 0 ? 'text-rose-700' : 'text-slate-900')}>{money(st.aging[k])}</div>
                    </div>
                  ))}
                </div>

                {st.openInvoices.length > 0 && (
                  <div className="mt-4">
                    <div className="mb-1.5 text-[12px] font-bold text-slate-700">{t('Open invoices', 'វិក្កយបត្រមិនទាន់បង់')}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {st.openInvoices.map((o) => (
                        <span key={o.orderNumber} className={cx('rounded-lg border px-2.5 py-1 text-[12px]', o.daysOverdue ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-slate-200 bg-slate-50 text-slate-700')}>
                          <b className="font-code-mono">{o.orderNumber}</b> · {money(o.balance)}
                          {o.daysOverdue > 0 && ` · ${o.daysOverdue} ${t('days late', 'ថ្ងៃយឺត')}`}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <p className="mt-5 border-t border-slate-100 pt-3 text-[11px] text-slate-400">
                  {t('Please pay the amount due. If you already paid, thank you — contact us if anything looks wrong.', 'សូមបង់ចំនួនដែលត្រូវបង់។ បើបានបង់រួច សូមអរគុណ — សូមទាក់ទងមកយើង ប្រសិនបើមានអ្វីមិនត្រឹមត្រូវ។')}
                </p>
              </article>
            )}
          </div>
        </div>
      </div>
    </UserShell>
  );
}
