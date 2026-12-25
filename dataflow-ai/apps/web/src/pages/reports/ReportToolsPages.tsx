/* Report tools: Company Snapshot, Learn about Advanced Reporting, Process Multiple Reports, Statement Writer, Combine Reports, Contributed Reports. */
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Button, EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { DateControls, RANGES, ReportHeading, ReportTable, apiDownload, findReport, inputCls, rangeLabel, runLink, useCatalog, type RangeKey, type ReportParams, type ReportResult } from './reportKit';
import { ReportsPageFrame as Page } from './SavedReportsPages';

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const moneyShort = (n: number) => (Math.abs(n) >= 10_000 ? `$${(n / 1000).toFixed(1)}k` : `$${Math.round(n).toLocaleString()}`);
const todayStr = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

/* ───────────────────────── Company Snapshot ───────────────────────── */

interface Snapshot {
  asOf: string;
  trend: Array<{ month: string; label: string; income: number; expense: number; net: number }>;
  ytd: { income: number; expense: number; net: number };
  lastYtd: { income: number; expense: number; net: number };
  balances: Array<{ id: string; code: string; name: string; nameKm: string | null; subType: string; balance: number }>;
  topCustomers: Array<{ name: string; amount: number }>;
  topItems: Array<{ name: string; amount: number; qty: number }>;
  topVendors: Array<{ name: string; amount: number }>;
  reminders: { overdueInvoices: number; overdueAmount: number; billsDueSoon: number; billsDueAmount: number };
}

function Panel({ title, icon, children, action }: { title: string; icon: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="flex flex-col rounded-2xl border border-slate-200 bg-white">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
        <h2 className="flex items-center gap-2 text-[14px] font-bold text-slate-900">
          <Icon name={icon} className="text-[18px] text-emerald-600" /> {title}
        </h2>
        {action}
      </div>
      <div className="flex-1 p-4">{children}</div>
    </section>
  );
}

function TopList({ rows, empty }: { rows: Array<{ name: string; amount: number }>; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.amount));
  if (!rows.length) return <div className="py-6 text-center text-[13px] text-slate-400">{empty}</div>;
  return (
    <div className="flex flex-col gap-2.5">
      {rows.map((r) => (
        <div key={r.name}>
          <div className="flex justify-between gap-2 text-[13px]">
            <span className="truncate font-semibold text-slate-800">{r.name}</span>
            <span className="tabular-nums text-slate-900">{money(r.amount)}</span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-[#257de0]" style={{ width: `${Math.max(2, (r.amount / max) * 100)}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function CompanySnapshotPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const q = useQuery({ queryKey: ['reports', 'snapshot', company?.id], queryFn: () => api<Snapshot>('/reports/snapshot'), enabled: !!company?.id });
  const d = q.data;
  const change = (a: number, b: number) => (b ? Math.round(((a - b) / Math.abs(b)) * 100) : null);
  const SUB: Record<string, [string, string]> = { CASH: ['Cash', 'សាច់ប្រាក់'], BANK: ['Bank', 'ធនាគារ'], UNDEPOSITED_FUNDS: ['Undeposited', 'មិនទាន់ដាក់'], AR: ['Customers owe', 'អតិថិជនជំពាក់'], AP: ['We owe', 'យើងជំពាក់'], CREDIT_CARD: ['Credit card', 'កាតឥណទាន'], LOAN: ['Loan', 'កម្ចី'], INVENTORY: ['Stock', 'ស្តុក'] };
  return (
    <Page title="Company Snapshot" titleKm="ទិដ្ឋភាពរួមក្រុមហ៊ុន" icon="space_dashboard" sub={d ? `${t('As of', 'គិតត្រឹម')} ${d.asOf}` : undefined} actions={<Button size="sm" variant="ghost" icon="refresh" onClick={() => q.refetch()}>{t('Refresh', 'ធ្វើឱ្យថ្មី')}</Button>}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !d ? (
        <Skeleton className="h-[520px] rounded-2xl" />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { en: 'Income this year', km: 'ចំណូលឆ្នាំនេះ', v: d.ytd.income, p: d.lastYtd.income, icon: 'trending_up' },
              { en: 'Expenses this year', km: 'ចំណាយឆ្នាំនេះ', v: d.ytd.expense, p: d.lastYtd.expense, icon: 'trending_down' },
              { en: 'Net income this year', km: 'ប្រាក់ចំណេញឆ្នាំនេះ', v: d.ytd.net, p: d.lastYtd.net, icon: 'savings' },
              { en: 'Overdue from customers', km: 'អតិថិជនហួសកំណត់', v: d.reminders.overdueAmount, p: null, icon: 'warning', sub: `${d.reminders.overdueInvoices} ${t('invoices', 'វិក្កយបត្រ')}` },
            ].map((k) => {
              const ch = k.p != null ? change(k.v, k.p) : null;
              return (
                <div key={k.en} className="flex flex-col gap-1.5 rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center gap-2 text-[12px] font-semibold text-slate-500">
                    <Icon name={k.icon} className="text-[17px]" />
                    {t(k.en, k.km)}
                  </div>
                  <div className="text-[24px] font-bold tabular-nums text-slate-900">{money(k.v)}</div>
                  <div className="text-[12px] text-slate-500">
                    {k.sub ?? (k.p != null ? `${t('Same time last year', 'ពេលដដែលឆ្នាំមុន')}: ${money(k.p)}${ch != null ? ` (${ch >= 0 ? '+' : ''}${ch}%)` : ''}` : '')}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
            <Panel title={t('Income and expense trend', 'និន្នាការចំណូល និងចំណាយ')} icon="insights" action={<Link to={runLink('pnl-by-month', { range: 'thisYearToDate' })} className="text-[12px] font-semibold text-blue-700 hover:underline">{t('P&L by month', 'ចំណេញខាតតាមខែ')} →</Link>}>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={d.trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="#eef2f7" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} />
                    <YAxis tickFormatter={moneyShort} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} width={56} />
                    <Tooltip formatter={(v: number) => money(v)} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="income" name={t('Income', 'ចំណូល')} fill="#257de0" radius={[4, 4, 0, 0]} maxBarSize={26} />
                    <Bar dataKey="expense" name={t('Expense', 'ចំណាយ')} fill="#f59e0b" radius={[4, 4, 0, 0]} maxBarSize={26} />
                    <Line dataKey="net" name={t('Net', 'សុទ្ធ')} stroke="#059669" strokeWidth={2} dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </Panel>
            <Panel title={t('Account balances', 'សមតុល្យគណនី')} icon="account_balance_wallet" action={<Link to={runLink('balance-sheet')} className="text-[12px] font-semibold text-blue-700 hover:underline">{t('Balance sheet', 'តារាងតុល្យការ')} →</Link>}>
              {!d.balances.length ? (
                <div className="py-6 text-center text-[13px] text-slate-400">{t('No balances yet.', 'មិនទាន់មានសមតុល្យ។')}</div>
              ) : (
                <div className="flex flex-col divide-y divide-slate-100">
                  {d.balances.map((b) => (
                    <Link key={b.id} to={`/app/reports/quick?kind=account&id=${b.id}`} className="flex items-center justify-between gap-2 py-2 text-[13px] hover:text-blue-700">
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-slate-800">{km && b.nameKm ? b.nameKm : b.name}</span>
                        <span className="text-[11px] text-slate-400">{t(SUB[b.subType]?.[0] ?? b.subType, SUB[b.subType]?.[1] ?? b.subType)}</span>
                      </span>
                      <span className={cx('tabular-nums font-semibold', b.balance < 0 ? 'text-red-600' : 'text-slate-900')}>{money(b.balance)}</span>
                    </Link>
                  ))}
                </div>
              )}
            </Panel>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Panel title={t('Best customers this year', 'អតិថិជនល្អបំផុតឆ្នាំនេះ')} icon="groups">
              <TopList rows={d.topCustomers} empty={t('No sales yet.', 'មិនទាន់មានការលក់។')} />
            </Panel>
            <Panel title={t('Best-selling items', 'ទំនិញលក់ដាច់')} icon="inventory_2">
              <TopList rows={d.topItems} empty={t('No sales yet.', 'មិនទាន់មានការលក់។')} />
            </Panel>
            <Panel title={t('Biggest vendors', 'អ្នកផ្គត់ផ្គង់ធំបំផុត')} icon="local_shipping">
              <TopList rows={d.topVendors} empty={t('No bills yet.', 'មិនទាន់មានវិក្កយបត្រ។')} />
            </Panel>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to={runLink('collections')} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 hover:border-blue-300">
              <Icon name="call" className="text-[15px] text-red-500" /> {d.reminders.overdueInvoices} {t('overdue invoices to collect', 'វិក្កយបត្រហួសកំណត់ត្រូវប្រមូល')}
            </Link>
            <Link to={runLink('unpaid-bills')} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 hover:border-blue-300">
              <Icon name="event" className="text-[15px] text-amber-500" /> {d.reminders.billsDueSoon} {t('bills due within 7 days', 'វិក្កយបត្រដល់កំណត់ក្នុង ៧ ថ្ងៃ')} ({money(d.reminders.billsDueAmount)})
            </Link>
          </div>
        </div>
      )}
    </Page>
  );
}

/* ───────────────────────── Learn about Advanced Reporting ───────────────────────── */

export function LearnReportingPage() {
  const { t } = useI18n();
  const steps: Array<{ icon: string; en: string; km: string; den: string; dkm: string; to: string }> = [
    { icon: 'dashboard', en: 'Start in the Report Center', km: 'ចាប់ផ្តើមក្នុងមជ្ឈមណ្ឌលរបាយការណ៍', den: '13 categories, about 75 standard reports. Search by name, or pick a category on the left.', dkm: 'ប្រភេទ ១៣ របាយការណ៍ប្រហែល ៧៥។ ស្វែងរកតាមឈ្មោះ ឬជ្រើសប្រភេទ។', to: '/app/reports/center' },
    { icon: 'zoom_in', en: 'Zoom in (QuickZoom)', km: 'ពង្រីកមើល (QuickZoom)', den: 'Double-click any line to see the transactions behind it. Select a line and press Ctrl+Q for its QuickReport.', dkm: 'ចុចពីរដងលើបន្ទាត់ ដើម្បីមើលប្រតិបត្តិការ។ ជ្រើស ហើយចុច Ctrl+Q។', to: '/app/reports/quick' },
    { icon: 'tune', en: 'Build your own', km: 'បង្កើតរបាយការណ៍ផ្ទាល់ខ្លួន', den: 'Custom Summary: choose rows (account, customer, item, month…) and columns (total, month, quarter, year). Custom Detail: choose the columns and filters.', dkm: 'ជ្រើសជួរដេក និងជួរឈរ ឬជ្រើសជួរឈរ និងតម្រង។', to: '/app/reports/custom' },
    { icon: 'bookmark', en: 'Memorize your settings', km: 'ចងចាំការកំណត់', den: 'Dates are saved as a period such as “Last month”, so a memorized report is always current. Put “Contributed” as the group to share it as a template.', dkm: 'កាលបរិច្ឆេទរក្សាជារយៈពេល។ ដាក់ក្រុម “Contributed” ដើម្បីចែករំលែក។', to: '/app/reports/memorized' },
    { icon: 'schedule_send', en: 'Get reports by email', km: 'ទទួលរបាយការណ៍តាមអ៊ីមែល', den: 'Add your mail account once, then schedule any reports daily, weekly or monthly as PDF or Excel.', dkm: 'បញ្ចូលគណនីអ៊ីមែលម្តង រួចកំណត់ពេលផ្ញើ។', to: '/app/reports/scheduled' },
    { icon: 'description', en: 'Financial statements in Excel', km: 'របាយការណ៍ហិរញ្ញវត្ថុក្នុង Excel', den: 'Statement Writer builds a cover page, balance sheet, P&L and cash flows with live SUM formulas and your notes.', dkm: 'បង្កើតគម្រប តារាងតុល្យការ ចំណេញខាត និងលំហូរសាច់ប្រាក់ ជាមួយរូបមន្ត។', to: '/app/reports/statement-writer' },
    { icon: 'merge', en: 'Several companies together', km: 'ក្រុមហ៊ុនច្រើនរួមគ្នា', den: 'Combine Reports puts the same report for each company side by side with a total column.', dkm: 'ដាក់របាយការណ៍ក្រុមហ៊ុននីមួយៗ ក្បែរគ្នា ជាមួយជួរសរុប។', to: '/app/reports/combine' },
    { icon: 'savings', en: 'Budgets and forecasts', km: 'ថវិកា និងការព្យាករ', den: 'Enter an amount per account per month (or copy last year’s actuals ± %), then run Budget vs. Actual.', dkm: 'បញ្ចូលចំនួនតាមគណនី តាមខែ ឬចម្លងពីឆ្នាំមុន រួចមើល ថវិកាធៀបជាក់ស្តែង។', to: '/app/reports/budgets' },
  ];
  return (
    <Page title="Learn about Advanced Reporting" titleKm="ស្វែងយល់ពីរបាយការណ៍កម្រិតខ្ពស់" icon="school" sub={t('How to get more from AutoBooks reports.', 'របៀបប្រើរបាយការណ៍ AutoBooks ឱ្យបានច្រើន។')}>
      <div className="grid gap-3 md:grid-cols-2">
        {steps.map((s, i) => (
          <Link key={s.to + i} to={s.to} className="flex gap-3 rounded-2xl border border-slate-200 bg-white p-4 hover:border-blue-300">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <Icon name={s.icon} className="text-[22px]" />
            </span>
            <span>
              <span className="block text-[14px] font-bold text-slate-900">
                {i + 1}. {t(s.en, s.km)}
              </span>
              <span className="mt-0.5 block text-[13px] leading-snug text-slate-600">{t(s.den, s.dkm)}</span>
            </span>
          </Link>
        ))}
      </div>
      <div className="rounded-2xl border border-slate-200 bg-white p-4 text-[13px] text-slate-600">
        <h3 className="mb-1 text-[14px] font-bold text-slate-900">{t('Where the numbers come from', 'តួលេខមកពីណា')}</h3>
        {t(
          'Financial, banking and accountant reports read your posted journal lines (accrual basis). Sales, purchase, stock and payroll reports read the sales, bills, stock movements and pay runs themselves, so they also show items that are not posted yet (for example pending orders). Cancelled sales and voided bills are left out.',
          'របាយការណ៍ហិរញ្ញវត្ថុ ធនាគារ និងគណនេយ្យ អានពីការកត់ត្រាក្នុងបញ្ជី។ របាយការណ៍លក់ ទិញ ស្តុក និងប្រាក់ខែ អានពីប្រតិបត្តិការផ្ទាល់។ ការលក់បោះបង់ និងវិក្កយបត្រលុប មិនរាប់បញ្ចូលទេ។',
        )}
      </div>
    </Page>
  );
}

/* ───────────────────────── Process Multiple Reports ───────────────────────── */

export function ProcessMultiplePage() {
  const { km, t, lang } = useI18n();
  const company = useActiveCompany();
  const cat = useCatalog();
  const mem = useQuery({ queryKey: ['reports', 'memorized', company?.id], queryFn: () => api<{ items: Array<{ id: string; name: string; groupName: string | null; reportKey: string; params: ReportParams }> }>('/reports/memorized'), enabled: !!company?.id });
  const [picked, setPicked] = useState<Array<{ id: string; key: string; params: ReportParams; title?: string; label: string }>>([]);
  const [range, setRange] = useState<RangeKey | ''>('');
  const [busy, setBusy] = useState<string | null>(null);
  const toggle = (it: { id: string; key: string; params: ReportParams; title?: string; label: string }) => setPicked((l) => (l.some((x) => x.id === it.id) ? l.filter((x) => x.id !== it.id) : [...l, it]));
  const run = async (format: 'pdf' | 'xlsx') => {
    setBusy(format);
    try {
      await apiDownload('/reports/batch', { items: picked.map((p) => ({ key: p.key, params: range ? { ...p.params, range, from: undefined, to: undefined } : p.params, ...(p.title ? { title: p.title } : {}) })), format, lang }, `reports.${format}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const groups = useMemo(() => {
    const m = new Map<string, NonNullable<typeof mem.data>['items']>();
    for (const x of mem.data?.items ?? []) m.set(x.groupName ?? '', [...(m.get(x.groupName ?? '') ?? []), x]);
    return [...m.entries()];
  }, [mem.data]);
  return (
    <Page
      title="Process Multiple Reports"
      titleKm="ដំណើរការរបាយការណ៍ច្រើន"
      icon="library_add_check"
      sub={t('Tick the reports, then get them together as one PDF (to print) or one Excel workbook (a sheet each).', 'គូសរបាយការណ៍ រួចទាញយកជា PDF មួយ ឬ Excel មួយ។')}
      actions={
        <>
          <select className={inputCls} value={range} onChange={(e) => setRange(e.target.value as RangeKey | '')}>
            <option value="">{t('Each report’s own dates', 'កាលបរិច្ឆេទរបស់របាយការណ៍នីមួយៗ')}</option>
            {RANGES.filter((r) => r.key !== 'custom').map((r) => (
              <option key={r.key} value={r.key}>
                {t('All', 'ទាំងអស់')}: {km ? r.km : r.en}
              </option>
            ))}
          </select>
          <Button size="sm" icon="picture_as_pdf" disabled={!picked.length} loading={busy === 'pdf'} onClick={() => run('pdf')}>
            {t('Print (PDF)', 'បោះពុម្ព (PDF)')} ({picked.length})
          </Button>
          <Button size="sm" variant="secondary" icon="table_view" disabled={!picked.length} loading={busy === 'xlsx'} onClick={() => run('xlsx')}>
            Excel
          </Button>
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-3">
          <h3 className="mb-2 px-1 text-[13px] font-bold uppercase tracking-wide text-slate-500">{t('Memorized reports', 'របាយការណ៍ដែលបានចងចាំ')}</h3>
          {!mem.data?.items.length && <p className="px-1 text-[13px] text-slate-400">{t('None yet — memorize reports to process them as a group.', 'មិនទាន់មាន។')}</p>}
          {groups.map(([g, list]) => (
            <div key={g} className="mb-2">
              <button type="button" className="mb-1 px-1 text-[12px] font-bold text-amber-700 hover:underline" onClick={() => list.forEach((m) => !picked.some((p) => p.id === m.id) && toggle({ id: m.id, key: m.reportKey, params: m.params, title: m.name, label: m.name }))}>
                <Icon name="folder" className="mr-1 align-[-3px] text-[15px]" />
                {g || t('No group', 'គ្មានក្រុម')} — {t('select all', 'ជ្រើសទាំងអស់')}
              </button>
              {list.map((m) => (
                <label key={m.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-slate-50">
                  <input type="checkbox" checked={picked.some((p) => p.id === m.id)} onChange={() => toggle({ id: m.id, key: m.reportKey, params: m.params, title: m.name, label: m.name })} />
                  <span className="truncate font-semibold text-slate-800">{m.name}</span>
                  <span className="ml-auto shrink-0 text-[11px] text-slate-400">{rangeLabel(m.params.range, km)}</span>
                </label>
              ))}
            </div>
          ))}
        </section>
        <section className="max-h-[70vh] overflow-auto rounded-2xl border border-slate-200 bg-white p-3">
          <h3 className="mb-2 px-1 text-[13px] font-bold uppercase tracking-wide text-slate-500">{t('Standard reports', 'របាយការណ៍ស្តង់ដារ')}</h3>
          {(cat.data?.categories ?? []).map((c) => (
            <div key={c.key} className="mb-2">
              <div className="px-1 text-[12px] font-bold text-emerald-700">{km ? c.titleKm : c.title}</div>
              {c.reports
                .filter((r) => r.allowed !== false)
                .map((r) => (
                  <label key={r.key} className="flex items-center gap-2 rounded-lg px-2 py-1 text-[13px] hover:bg-slate-50">
                    <input type="checkbox" checked={picked.some((p) => p.id === `r:${r.key}`)} onChange={() => toggle({ id: `r:${r.key}`, key: r.key, params: r.defaultRange ? { range: r.defaultRange } : {}, label: km ? r.titleKm : r.title })} />
                    <span className="truncate text-slate-800">{km ? r.titleKm : r.title}</span>
                  </label>
                ))}
            </div>
          ))}
        </section>
      </div>
    </Page>
  );
}

/* ───────────────────────── Statement Writer ───────────────────────── */

export function StatementWriterPage() {
  const { t, lang } = useI18n();
  const y = new Date().getFullYear();
  const [from, setFrom] = useState(`${y}-01-01`);
  const [asOf, setAsOf] = useState(todayStr());
  const [st, setSt] = useState<string[]>(['balance-sheet', 'pnl', 'cash-flows']);
  const [compare, setCompare] = useState(true);
  const [preparedBy, setPreparedBy] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const all = [
    { k: 'balance-sheet', en: 'Balance Sheet', km: 'តារាងតុល្យការ' },
    { k: 'pnl', en: 'Profit & Loss (Income Statement)', km: 'របាយការណ៍លទ្ធផល' },
    { k: 'cash-flows', en: 'Statement of Cash Flows', km: 'លំហូរសាច់ប្រាក់' },
    { k: 'trial-balance', en: 'Trial Balance', km: 'តុល្យភាពសាកល្បង' },
  ];
  const go = async () => {
    setBusy(true);
    try {
      await apiDownload('/reports/statement-writer', { from, asOf, statements: all.map((a) => a.k).filter((k) => st.includes(k)), compare, preparedBy: preparedBy || undefined, notes: notes || undefined, lang }, 'financial-statements.xlsx');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page title="Statement Writer" titleKm="អ្នកសរសេររបាយការណ៍ហិរញ្ញវត្ថុ" icon="description" sub={t('Formatted financial statements in Excel, with live SUM formulas you can adjust, a cover page and notes.', 'របាយការណ៍ហិរញ្ញវត្ថុក្នុង Excel ជាមួយរូបមន្ត គម្រប និងកំណត់សម្គាល់។')}>
      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 text-[13px]">
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold text-slate-600">{t('Period from', 'ពី')}</span>
              <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold text-slate-600">{t('To / as of', 'ដល់ / គិតត្រឹម')}</span>
              <input type="date" className={inputCls} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold text-slate-600">{t('Prepared by', 'រៀបចំដោយ')}</span>
              <input className={inputCls} value={preparedBy} onChange={(e) => setPreparedBy(e.target.value)} maxLength={120} />
            </label>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-semibold text-slate-600">{t('Statements', 'របាយការណ៍')}</span>
            {all.map((a) => (
              <label key={a.k} className="flex items-center gap-2">
                <input type="checkbox" checked={st.includes(a.k)} onChange={(e) => setSt((l) => (e.target.checked ? [...l, a.k] : l.filter((x) => x !== a.k)))} />
                {t(a.en, a.km)}
              </label>
            ))}
            <label className="mt-1 flex items-center gap-2">
              <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
              {t('Show previous-year comparison columns', 'បង្ហាញជួរធៀបឆ្នាំមុន')}
            </label>
          </div>
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('Notes to the financial statements (optional)', 'កំណត់សម្គាល់ (ស្រេចចិត្ត)')}</span>
            <textarea className={cx(inputCls, 'h-40 py-2')} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('1. Basis of preparation…\n2. Inventory is valued at average cost…', '១. មូលដ្ឋាននៃការរៀបចំ…')} />
          </label>
          <div>
            <Button icon="download" loading={busy} disabled={!st.length} onClick={go}>
              {t('Create Excel statements', 'បង្កើតឯកសារ Excel')}
            </Button>
          </div>
        </section>
        <aside className="rounded-2xl border border-slate-200 bg-white p-4 text-[13px] text-slate-600">
          <h3 className="mb-2 text-[14px] font-bold text-slate-900">{t('What you get', 'អ្វីដែលអ្នកទទួលបាន')}</h3>
          <ul className="flex list-disc flex-col gap-1.5 pl-4">
            <li>{t('A cover sheet with company, period, VAT TIN and contents.', 'សន្លឹកគម្រប ជាមួយក្រុមហ៊ុន រយៈពេល និងលេខពន្ធ។')}</li>
            <li>{t('One sheet per statement, grouped like an accountant’s pack.', 'សន្លឹកមួយ សម្រាប់របាយការណ៍នីមួយៗ។')}</li>
            <li>{t('Section totals are Excel formulas — change a number and totals follow.', 'សរុបជារូបមន្ត Excel — កែលេខ សរុបប្រែតាម។')}</li>
            <li>{t('Your notes on a separate sheet. Print-ready (A4, fit to width).', 'កំណត់សម្គាល់នៅសន្លឹកដាច់ដោយឡែក។ រួចរាល់បោះពុម្ព A4។')}</li>
          </ul>
        </aside>
      </div>
    </Page>
  );
}

/* ───────────────────────── Combine Reports ───────────────────────── */

export function CombineReportsPage() {
  const { km, t, lang } = useI18n();
  const company = useActiveCompany();
  const q = useQuery({ queryKey: ['reports', 'combine', 'companies', company?.id], queryFn: () => api<{ items: Array<{ id: string; name: string; displayName: string | null; baseCurrency: string; current: boolean }>; reports: Array<{ key: string; title: string; titleKm: string }> }>('/reports/combine/companies'), enabled: !!company?.id });
  const [ids, setIds] = useState<string[]>([]);
  const [keys, setKeys] = useState<string[]>(['pnl-standard', 'balance-sheet']);
  const [params, setParams] = useState<ReportParams>({ range: 'thisYearToDate' });
  const [preview, setPreview] = useState<string>('pnl-standard');
  const [busy, setBusy] = useState(false);
  const chosen = ids.length ? ids : (q.data?.items ?? []).filter((c) => c.current).map((c) => c.id);
  const run = useMutation({ mutationFn: () => api<ReportResult>('/reports/combine', { body: { companyIds: chosen, reportKey: preview, params } }), onError: (e) => toast.error(errorMessage(e)) });
  const exportX = async () => {
    setBusy(true);
    try {
      await apiDownload('/reports/combine/export', { companyIds: chosen, reportKeys: keys, params, lang }, 'combined-reports.xlsx');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const currencies = new Set((q.data?.items ?? []).filter((c) => chosen.includes(c.id)).map((c) => c.baseCurrency));
  return (
    <Page title="Combine Reports" titleKm="បញ្ចូលរបាយការណ៍ក្រុមហ៊ុនច្រើន" icon="merge" sub={t('The same report for several of your companies, side by side with a total, in Excel.', 'របាយការណ៍ដូចគ្នា សម្រាប់ក្រុមហ៊ុនច្រើន ក្បែរគ្នា ជាមួយសរុប ក្នុង Excel។')}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : (q.data?.items.length ?? 0) < 2 ? (
        <EmptyState icon="domain" title={t('You need at least two companies', 'ត្រូវការក្រុមហ៊ុនយ៉ាងហោចពីរ')} description={t('Combine Reports works across the companies you belong to with Accounting access.', 'ដំណើរការលើក្រុមហ៊ុនដែលអ្នកមានសិទ្ធិគណនេយ្យ។')} />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <section className="rounded-2xl border border-slate-200 bg-white p-3">
              <h3 className="mb-2 px-1 text-[13px] font-bold uppercase tracking-wide text-slate-500">1 · {t('Companies', 'ក្រុមហ៊ុន')}</h3>
              <div className="max-h-64 overflow-auto">
                {q.data!.items.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-slate-50">
                    <input type="checkbox" checked={chosen.includes(c.id)} onChange={(e) => setIds(e.target.checked ? [...chosen, c.id] : chosen.filter((x) => x !== c.id))} />
                    <span className="truncate font-semibold text-slate-800">{c.displayName || c.name}</span>
                    <span className="ml-auto text-[11px] text-slate-400">{c.current ? t('current', 'បច្ចុប្បន្ន') : c.baseCurrency}</span>
                  </label>
                ))}
              </div>
              {currencies.size > 1 && <p className="mt-2 px-1 text-[12px] text-amber-700">{t('These companies use different currencies; amounts are added as they are.', 'ក្រុមហ៊ុនទាំងនេះប្រើរូបិយប័ណ្ណខុសគ្នា។')}</p>}
            </section>
            <section className="rounded-2xl border border-slate-200 bg-white p-3">
              <h3 className="mb-2 px-1 text-[13px] font-bold uppercase tracking-wide text-slate-500">2 · {t('Reports', 'របាយការណ៍')}</h3>
              <div className="max-h-64 overflow-auto">
                {q.data!.reports.map((r) => (
                  <label key={r.key} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-slate-50">
                    <input type="checkbox" checked={keys.includes(r.key)} onChange={(e) => setKeys((l) => (e.target.checked ? [...l, r.key] : l.filter((x) => x !== r.key)))} />
                    <span className="truncate text-slate-800">{km ? r.titleKm : r.title}</span>
                  </label>
                ))}
              </div>
            </section>
            <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3">
              <h3 className="px-1 text-[13px] font-bold uppercase tracking-wide text-slate-500">3 · {t('Dates & combine', 'កាលបរិច្ឆេទ និងបញ្ចូល')}</h3>
              <DateControls mode="range" params={params} onChange={setParams} />
              <p className="text-[12px] text-slate-500">{t('Balance reports use the end date.', 'របាយការណ៍សមតុល្យប្រើថ្ងៃចុង។')}</p>
              <Button icon="table_view" loading={busy} disabled={chosen.length < 2 || !keys.length} onClick={exportX}>
                {t('Combine in Excel', 'បញ្ចូលក្នុង Excel')}
              </Button>
              <div className="flex items-center gap-2">
                <select className={cx(inputCls, 'flex-1')} value={preview} onChange={(e) => setPreview(e.target.value)}>
                  {q.data!.reports.map((r) => (
                    <option key={r.key} value={r.key}>
                      {km ? r.titleKm : r.title}
                    </option>
                  ))}
                </select>
                <Button variant="secondary" size="sm" icon="visibility" loading={run.isPending} disabled={chosen.length < 2} onClick={() => run.mutate()}>
                  {t('Preview', 'មើលមុន')}
                </Button>
              </div>
            </section>
          </div>
          {run.data && (
            <div className="flex flex-col gap-3">
              <ReportHeading result={run.data} />
              <ReportTable result={run.data} />
            </div>
          )}
        </div>
      )}
    </Page>
  );
}

/* ───────────────────────── Contributed Reports ───────────────────────── */

export function ContributedReportsPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const navigate = useNavigate();
  const cat = useCatalog();
  const mem = useQuery({ queryKey: ['reports', 'memorized', company?.id], queryFn: () => api<{ items: Array<{ id: string; name: string; groupName: string | null; reportKey: string; params: ReportParams; createdByName: string | null }> }>('/reports/memorized'), enabled: !!company?.id });
  const shared = (mem.data?.items ?? []).filter((m) => (m.groupName ?? '').toLowerCase() === 'contributed');
  const [q, setQ] = useState('');
  const list = (cat.data?.contributed ?? []).filter((c) => !q || `${c.title} ${c.titleKm} ${c.description}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Page
      title="Contributed Reports"
      titleKm="របាយការណ៍ដែលបានចែករំលែក"
      icon="volunteer_activism"
      sub={t('Ready-made report templates from AutoBooks and from people in your company.', 'គំរូរបាយការណ៍ពី AutoBooks និងពីសហការីរបស់អ្នក។')}
      actions={<input className={cx(inputCls, 'w-64')} placeholder={t('Search templates…', 'ស្វែងរកគំរូ…')} value={q} onChange={(e) => setQ(e.target.value)} />}
    >
      {cat.isLoading ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : (
        <>
          <h3 className="text-[13px] font-bold uppercase tracking-wide text-slate-500">{t('From AutoBooks', 'ពី AutoBooks')}</h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {list.map((c) => {
              const base = findReport(cat.data, c.reportKey);
              return (
                <button key={c.key} type="button" onClick={() => navigate(runLink(c.reportKey, c.params))} className="flex flex-col items-start gap-1 rounded-xl border border-slate-200 bg-white p-3.5 text-left hover:border-blue-300">
                  <span className="text-[14px] font-bold text-slate-900">{km ? c.titleKm : c.title}</span>
                  <span className="text-[12px] text-slate-500">{km ? c.descriptionKm : c.description}</span>
                  <span className="mt-1 text-[11px] text-slate-400">
                    {t('Based on', 'ផ្អែកលើ')} {base ? (km ? base.titleKm : base.title) : c.reportKey} · {c.author}
                  </span>
                </button>
              );
            })}
          </div>
          <h3 className="mt-2 text-[13px] font-bold uppercase tracking-wide text-slate-500">{t('Shared in your company', 'ចែករំលែកក្នុងក្រុមហ៊ុន')}</h3>
          {!shared.length ? (
            <p className="text-[13px] text-slate-500">{t('To share a report here, memorize it in the group “Contributed”.', 'ដើម្បីចែករំលែក សូមចងចាំក្នុងក្រុម “Contributed”។')}</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {shared.map((m) => (
                <button key={m.id} type="button" onClick={() => navigate(runLink(m.reportKey, m.params, { m: m.id }))} className="flex flex-col items-start gap-1 rounded-xl border border-slate-200 bg-white p-3.5 text-left hover:border-blue-300">
                  <span className="text-[14px] font-bold text-slate-900">{m.name}</span>
                  <span className="text-[11px] text-slate-400">{m.createdByName}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </Page>
  );
}
