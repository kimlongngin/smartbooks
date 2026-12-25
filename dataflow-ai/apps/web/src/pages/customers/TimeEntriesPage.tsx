import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany, useAuth } from '@/stores';
import { useTaxMode } from '@/components/commerce/VatChoice';
import { Chip, Label, PageTitle, Panel, btnPrimary, inputCls, money, useCustomerList } from './shared';

interface TimeRow {
  id: string;
  customerId: string;
  customerName: string;
  workerName: string;
  serviceName: string;
  workDate: string;
  hours: number;
  hourlyRate: number;
  amount: number;
  billable: boolean;
  status: 'UNBILLED' | 'INVOICED' | 'NON_BILLABLE';
  invoiceOrderNumber: string | null;
  notes: string | null;
}

const todayYmd = () => new Date().toISOString().slice(0, 10);

/** Enter Time: log billable hours (non-posting — no GL entry until pulled into an invoice). */
export default function TimeEntriesPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const user = useAuth((s) => s.user);
  const qc = useQueryClient();
  const taxMode = useTaxMode();

  const [customerId, setCustomerId] = useState('');
  const [workerName, setWorkerName] = useState(user?.name ?? '');
  const [serviceName, setServiceName] = useState('');
  const [workDate, setWorkDate] = useState(todayYmd());
  const [hours, setHours] = useState('1');
  const [hourlyRate, setHourlyRate] = useState('25');
  const [billable, setBillable] = useState(true);
  const [notes, setNotes] = useState('');

  const [filterStatus, setFilterStatus] = useState<'ALL' | 'UNBILLED' | 'INVOICED'>('UNBILLED');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Billing Rate Level List: a worker on a rate level gets that rate filled in (it can still be changed).
  const rateQ = useQuery({
    queryKey: ['lists', 'billing-rate-for', company?.id, workerName.trim().toLowerCase()],
    queryFn: () => api<{ rate: { name: string; hourlyRate: number } | null }>('/lists/billing-rates/for', { query: { worker: workerName.trim() } }),
    enabled: Boolean(company?.id && workerName.trim()),
    staleTime: 60_000,
  });
  const levelRate = rateQ.data?.rate ?? null;
  useEffect(() => {
    if (levelRate) setHourlyRate(String(levelRate.hourlyRate));
  }, [levelRate?.name, levelRate?.hourlyRate]); // eslint-disable-line react-hooks/exhaustive-deps

  const customersQ = useCustomerList('');
  const entriesQ = useQuery({
    queryKey: ['customer-tools', 'time-entries', company?.id],
    queryFn: () => api<{ entries: TimeRow[] }>('/commerce/customer-tools/time-entries'),
    enabled: Boolean(company?.id),
  });

  const customers = customersQ.data?.items ?? [];
  const entries = entriesQ.data?.entries ?? [];
  const visible = useMemo(
    () => (filterStatus === 'ALL' ? entries : entries.filter((e) => e.status === filterStatus)),
    [entries, filterStatus],
  );

  const selectedEntries = entries.filter((e) => selected.has(e.id) && e.status === 'UNBILLED' && e.billable);
  const selectedCustomerIds = [...new Set(selectedEntries.map((e) => e.customerId))];
  const selectedTotal = selectedEntries.reduce((s, e) => s + e.amount, 0);
  const unbilledTotal = entries.filter((e) => e.status === 'UNBILLED' && e.billable).reduce((s, e) => s + e.amount, 0);
  const unbilledHours = entries.filter((e) => e.status === 'UNBILLED' && e.billable).reduce((s, e) => s + e.hours, 0);

  const addEntry = useMutation({
    mutationFn: () =>
      api('/commerce/customer-tools/time-entries', {
        method: 'POST',
        body: {
          customerId,
          workerName: workerName.trim() || user?.name || 'Staff',
          serviceName: serviceName.trim(),
          workDate,
          hours: Number(hours),
          hourlyRate: Number(hourlyRate) || 0,
          billable,
          notes: notes.trim() || null,
        },
      }),
    onSuccess: () => {
      toast.success(t('Time entry saved (non-posting until invoiced)', 'បានរក្សាទុកម៉ោងការងារ (មិនទាន់ចូលគណនេយ្យរហូតដល់ចេញវិក្កយបត្រ)'));
      setServiceName('');
      setHours('1');
      setNotes('');
      void qc.invalidateQueries({ queryKey: ['customer-tools', 'time-entries'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const removeEntry = useMutation({
    mutationFn: (id: string) => api(`/commerce/customer-tools/time-entries/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['customer-tools', 'time-entries'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const billSelected = useMutation({
    mutationFn: () =>
      api<{ orderNumber: string; total: number; count: number }>('/commerce/customer-tools/time-entries/invoice', {
        method: 'POST',
        body: {
          entryIds: selectedEntries.map((e) => e.id),
          taxRatePct: taxMode.data?.mode === 'NO_VAT' ? 0 : (taxMode.data?.defaultVatRate ?? 0),
        },
      }),
    onSuccess: (r) => {
      toast.success(t(`Created invoice ${r.orderNumber} (${money(r.total)}) from ${r.count} time entries`, `បានបង្កើតវិក្កយបត្រ ${r.orderNumber} (${money(r.total)})`));
      setSelected(new Set());
      void qc.invalidateQueries({ queryKey: ['customer-tools'] });
      void qc.invalidateQueries({ queryKey: ['commerce'] });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const valid = Boolean(customerId && serviceName.trim() && Number(hours) > 0);
  const canInvoice = selectedEntries.length > 0 && selectedCustomerIds.length === 1;

  return (
    <UserShell breadcrumb={t('Enter Time', 'កត់ត្រាម៉ោងការងារ')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <PageTitle
          icon="schedule"
          gradient="from-violet-500 to-indigo-600"
          title={t('Enter Time (Billable Hours)', 'កត់ត្រាម៉ោងការងារ (អាចចេញវិក្កយបត្រ)')}
          subtitle={t(
            'Record billable hours for customers. Non-posting (no GL entry) until you pull selected hours into an invoice.',
            'កត់ត្រាម៉ោងការងារសម្រាប់អតិថិជន។ មិនមានកំណត់ត្រាគណនេយ្យទេ រហូតដល់អ្នកទាញវាបង្កើតជាវិក្កយបត្រ។',
          )}
          actions={
            <div className="flex items-center gap-2">
              <Chip tone="amber" icon="hourglass_top">
                {t(`Unbilled: ${unbilledHours.toFixed(1)}h · ${money(unbilledTotal)}`, `មិនទាន់ចេញវិក្កយបត្រ៖ ${unbilledHours.toFixed(1)}h · ${money(unbilledTotal)}`)}
              </Chip>
              <Link to="/app/customers/income-tracker" className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-[13px] font-semibold text-slate-700 hover:bg-slate-50">
                <Icon name="query_stats" className="text-[18px]" /> {t('Income Tracker', 'តាមដានចំណូល')}
              </Link>
            </div>
          }
        />

        <div className="grid gap-4 xl:grid-cols-[400px_1fr]">
          <Panel title={t('Log time activity', 'កត់ត្រាសកម្មភាពម៉ោង')} icon="more_time">
            <div className="flex flex-col gap-3">
              <div>
                <Label>{t('Customer', 'អតិថិជន')}</Label>
                <select className={inputCls} value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                  <option value="">{t('Choose a customer…', 'ជ្រើសអតិថិជន…')}</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label>{t('Staff / Worker', 'បុគ្គលិក')}</Label>
                  <input className={inputCls} value={workerName} onChange={(e) => setWorkerName(e.target.value)} />
                </div>
                <div>
                  <Label>{t('Date', 'ថ្ងៃ')}</Label>
                  <input type="date" className={inputCls} value={workDate} onChange={(e) => setWorkDate(e.target.value)} />
                </div>
              </div>
              <div>
                <Label>{t('Service / Work performed', 'សេវាកម្ម / ការងារ')}</Label>
                <input
                  className={inputCls}
                  value={serviceName}
                  onChange={(e) => setServiceName(e.target.value)}
                  placeholder={t('e.g. Consulting, Onsite repair, Design', 'ឧ. ប្រឹក្សាយោបល់ ជួសជុល រចនា')}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label>{t('Hours', 'ម៉ោង')}</Label>
                  <input className={inputCls} inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value.replace(/[^0-9.]/g, ''))} />
                </div>
                <div>
                  <Label>{t('Hourly rate ($)', 'តម្លៃក្នុង ១ ម៉ោង ($)')}</Label>
                  <input className={inputCls} inputMode="decimal" value={hourlyRate} onChange={(e) => setHourlyRate(e.target.value.replace(/[^0-9.]/g, ''))} />
                  {levelRate && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      {t(`Rate level: ${levelRate.name}`, `កម្រិតអត្រា៖ ${levelRate.name}`)}
                    </p>
                  )}
                </div>
              </div>
              <label className="flex items-center gap-2 text-[13px] text-slate-700">
                <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={billable} onChange={(e) => setBillable(e.target.checked)} />
                {t('Billable to customer', 'អាចចេញវិក្កយបត្រជូនអតិថិជន')}
              </label>
              <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('Notes (optional)', 'កំណត់ចំណាំ (ស្រេចចិត្ត)')} />

              <button type="button" className={cx(btnPrimary, 'w-full justify-center')} disabled={!valid || addEntry.isPending} onClick={() => addEntry.mutate()}>
                <Icon name="add_circle" className="text-[18px]" />
                {t(`Save Time (${money((Number(hours) || 0) * (Number(hourlyRate) || 0))})`, `រក្សាទុកម៉ោង (${money((Number(hours) || 0) * (Number(hourlyRate) || 0))})`)}
              </button>
            </div>
          </Panel>

          <Panel
            title={t('Time entries', 'បញ្ជីម៉ោងការងារ')}
            icon="list_alt"
            bodyClass="p-0"
            right={
              <div className="flex flex-wrap items-center gap-2">
                {(['UNBILLED', 'INVOICED', 'ALL'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFilterStatus(tab)}
                    className={cx(
                      'rounded-lg px-2.5 py-1 text-[12px] font-semibold transition-colors',
                      filterStatus === tab ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                    )}
                  >
                    {tab === 'UNBILLED' ? t('Unbilled', 'មិនទាន់ចេញ') : tab === 'INVOICED' ? t('Invoiced', 'បានចេញវិក្កយបត្រ') : t('All', 'ទាំងអស់')}
                  </button>
                ))}
                {selectedEntries.length > 0 && (
                  <button
                    type="button"
                    disabled={!canInvoice || billSelected.isPending}
                    onClick={() => billSelected.mutate()}
                    title={!canInvoice ? t('Select entries from one customer at a time', 'ជ្រើសម៉ោងសម្រាប់អតិថិជនតែម្នាក់ក្នុងមួយដង') : undefined}
                    className={cx(btnPrimary, 'h-8 px-3 text-[12px]')}
                  >
                    <Icon name="receipt_long" className="text-[16px]" />
                    {t(`Create Invoice (${money(selectedTotal)})`, `បង្កើតវិក្កយបត្រ (${money(selectedTotal)})`)}
                  </button>
                )}
              </div>
            }
          >
            {selectedCustomerIds.length > 1 && (
              <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-[12px] font-medium text-amber-800">
                {t('Select time entries for a single customer to combine them into one invoice.', 'សូមជ្រើសម៉ោងការងាររបស់អតិថិជនតែម្នាក់ ដើម្បីបង្កើតវិក្កយបត្រ។')}
              </div>
            )}
            {entriesQ.isLoading ? (
              <Skeleton className="m-4 h-48" />
            ) : visible.length === 0 ? (
              <EmptyState icon="schedule" title={t('No time entries here', 'មិនមានម៉ោងការងារនៅទីនេះទេ')} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/70 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="w-9 px-3 py-2.5" />
                      <th className="px-3 py-2.5">{t('Date', 'ថ្ងៃ')}</th>
                      <th className="px-3 py-2.5">{t('Customer / Service', 'អតិថិជន / សេវា')}</th>
                      <th className="px-3 py-2.5 text-right">{t('Hours', 'ម៉ោង')}</th>
                      <th className="px-3 py-2.5 text-right">{t('Amount', 'ទឹកប្រាក់')}</th>
                      <th className="px-3 py-2.5 text-right">{t('Status', 'ស្ថានភាព')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((e) => {
                      const pickable = e.status === 'UNBILLED' && e.billable;
                      return (
                        <tr key={e.id} className="border-t border-slate-100 hover:bg-slate-50/70">
                          <td className="px-3 py-2.5">
                            {pickable && (
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-blue-600"
                                checked={selected.has(e.id)}
                                onChange={(ev) =>
                                  setSelected((prev) => {
                                    const next = new Set(prev);
                                    if (ev.target.checked) next.add(e.id);
                                    else next.delete(e.id);
                                    return next;
                                  })
                                }
                              />
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-500">{e.workDate}</td>
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-slate-900">{e.customerName}</div>
                            <div className="text-[12px] text-slate-500">
                              {e.serviceName} · {e.workerName}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">
                            {e.hours}h × {money(e.hourlyRate)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900">{money(e.amount)}</td>
                          <td className="px-3 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {e.status === 'INVOICED' ? (
                                <Chip tone="green">{e.invoiceOrderNumber ?? t('Invoiced', 'បានចេញ')}</Chip>
                              ) : e.status === 'NON_BILLABLE' ? (
                                <Chip tone="slate">{t('Non-billable', 'មិនគិតថ្លៃ')}</Chip>
                              ) : (
                                <Chip tone="amber">{t('Unbilled', 'មិនទាន់ចេញ')}</Chip>
                              )}
                              {e.status !== 'INVOICED' && (
                                <button
                                  type="button"
                                  onClick={() => removeEntry.mutate(e.id)}
                                  className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                  title={t('Delete', 'លុប')}
                                >
                                  <Icon name="delete_outline" className="text-[16px]" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      </div>
    </UserShell>
  );
}
