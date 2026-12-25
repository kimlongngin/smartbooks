/* Set up Budgets & Forecasts: an amount per income/expense account per month; copy last year's actuals ± %. */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { inputCls, runLink } from './reportKit';
import { ReportsPageFrame as Page } from './SavedReportsPages';

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_KM = ['មករា', 'កុម្ភៈ', 'មីនា', 'មេសា', 'ឧសភា', 'មិថុនា', 'កក្កដា', 'សីហា', 'កញ្ញា', 'តុលា', 'វិច្ឆិកា', 'ធ្នូ'];
/** "2026-03" → "Mar 26". */
const monthLabelOf = (m: string, km: boolean) => {
  const [y, mm] = m.split('-').map(Number);
  return `${(km ? MONTHS_KM : MONTHS_EN)[(mm || 1) - 1]} ${String(y).slice(2)}`;
};

/** The budget's fiscal year as dates, from its first month to the end of its last. */
const fyRange = (months?: string[]) => {
  if (!months?.length) return { range: 'thisYear' as const };
  const [y, m] = months[months.length - 1].split('-').map(Number);
  return { range: 'custom' as const, from: `${months[0]}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) };
};

interface Budget {
  id: string;
  name: string;
  fiscalYear: number;
  kind: 'BUDGET' | 'FORECAST';
  notes: string | null;
  _count?: { lines: number };
}
interface Detail {
  budget: Budget & { lines: Array<{ accountId: string; amounts: number[] }> };
  months: string[];
  accounts: Array<{ id: string; code: string; name: string; nameKm: string | null; accountType: string; subType: string }>;
}

export default function BudgetsPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const list = useQuery({ queryKey: ['reports', 'budgets', company?.id], queryFn: () => api<{ items: Budget[]; fiscalStartMonth: number }>('/reports/budgets'), enabled: !!company?.id });
  const selected = sp.get('id') ?? list.data?.items[0]?.id ?? '';
  const detail = useQuery({ queryKey: ['reports', 'budget', company?.id, selected], queryFn: () => api<Detail>(`/reports/budgets/${selected}`), enabled: !!selected });
  const [grid, setGrid] = useState<Record<string, number[]>>({});
  const [dirty, setDirty] = useState(false);
  const [creating, setCreating] = useState(false);
  const [fill, setFill] = useState<{ accountId: string; value: string; growth: string } | null>(null);

  useEffect(() => {
    if (!detail.data) return;
    const g: Record<string, number[]> = {};
    for (const l of detail.data.budget.lines) g[l.accountId] = Array.from({ length: 12 }, (_, i) => Number(l.amounts[i]) || 0);
    setGrid(g);
    setDirty(false);
  }, [detail.data]);

  const save = useMutation({
    mutationFn: () => api(`/reports/budgets/${selected}/lines`, { method: 'PUT', body: { lines: Object.entries(grid).map(([accountId, amounts]) => ({ accountId, amounts })) } }),
    onSuccess: () => {
      setDirty(false);
      qc.invalidateQueries({ queryKey: ['reports', 'budgets'] });
      toast.success(t('Budget saved', 'បានរក្សាថវិកា'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: () => api(`/reports/budgets/${selected}`, { method: 'DELETE' }),
    onSuccess: () => {
      setSp({});
      qc.invalidateQueries({ queryKey: ['reports', 'budgets'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const set = (accountId: string, i: number, v: number) => {
    setGrid((g) => ({ ...g, [accountId]: (g[accountId] ?? Array(12).fill(0)).map((x, j) => (j === i ? v : x)) }));
    setDirty(true);
  };
  const groups = useMemo(() => {
    const a = detail.data?.accounts ?? [];
    return [
      { en: 'Income', km: 'ចំណូល', list: a.filter((x) => x.accountType === 'REVENUE') },
      { en: 'Cost of Goods Sold', km: 'ថ្លៃដើមទំនិញលក់', list: a.filter((x) => x.accountType === 'EXPENSE' && x.subType === 'COGS') },
      { en: 'Expenses', km: 'ចំណាយ', list: a.filter((x) => x.accountType === 'EXPENSE' && x.subType !== 'COGS') },
    ];
  }, [detail.data]);
  const rowTotal = (id: string) => (grid[id] ?? []).reduce((s, x) => s + x, 0);
  const groupTotal = (ids: string[], i?: number) => ids.reduce((s, id) => s + (i === undefined ? rowTotal(id) : grid[id]?.[i] ?? 0), 0);
  const fmt = (n: number) => (n ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '');
  const cur = detail.data?.budget;

  return (
    <Page
      title="Set Up Budgets & Forecasts"
      titleKm="រៀបចំថវិកា និងការព្យាករ"
      icon="savings"
      sub={t('Enter an amount for each account and month, or start from last year’s actual numbers.', 'បញ្ចូលចំនួនសម្រាប់គណនី និងខែនីមួយៗ ឬចាប់ផ្តើមពីលេខជាក់ស្តែងឆ្នាំមុន។')}
      actions={
        <>
          {cur && (
            <>
              <Link to={runLink(cur.kind === 'FORECAST' ? 'forecast-overview' : 'budget-vs-actual', cur.kind === 'FORECAST' ? { budgetId: cur.id, range: 'today' } : { budgetId: cur.id, ...fyRange(detail.data?.months) })}>
                <Button size="sm" variant="secondary" icon="analytics">
                  {cur.kind === 'FORECAST' ? t('Forecast overview', 'ទិដ្ឋភាពការព្យាករ') : t('Budget vs. Actual', 'ថវិកាធៀបជាក់ស្តែង')}
                </Button>
              </Link>
              <Button size="sm" icon="save" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
                {t('Save', 'រក្សាទុក')}
              </Button>
            </>
          )}
          <Button size="sm" variant={cur ? 'ghost' : 'primary'} icon="add" onClick={() => setCreating(true)}>
            {t('Create new budget', 'បង្កើតថវិកាថ្មី')}
          </Button>
        </>
      }
    >
      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : list.isLoading ? (
        <Skeleton className="h-72 rounded-2xl" />
      ) : !list.data?.items.length ? (
        <EmptyState icon="savings" title={t('No budgets yet', 'មិនទាន់មានថវិកា')} description={t('Create a budget for a fiscal year. You can copy last year’s actual income and expenses and add a growth %.', 'បង្កើតថវិកាសម្រាប់ឆ្នាំសារពើពន្ធ។ អាចចម្លងពីឆ្នាំមុន ហើយបន្ថែម %។')} action={<Button icon="add" onClick={() => setCreating(true)}>{t('Create new budget', 'បង្កើតថវិកាថ្មី')}</Button>} />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select className={inputCls} value={selected} onChange={(e) => { if (dirty && !window.confirm(t('Discard unsaved changes?', 'បោះបង់ការកែប្រែ?'))) return; setSp({ id: e.target.value }); }}>
              {list.data.items.map((b) => (
                <option key={b.id} value={b.id}>
                  FY{b.fiscalYear} · {b.kind === 'FORECAST' ? t('Forecast', 'ព្យាករ') : t('Budget', 'ថវិកា')} · {b.name}
                </option>
              ))}
            </select>
            {cur && (
              <button type="button" className="text-[12px] font-semibold text-red-600 hover:underline" onClick={() => window.confirm(t(`Delete “${cur.name}” FY${cur.fiscalYear}?`, `លុប “${cur.name}”?`)) && del.mutate()}>
                {t('Delete budget', 'លុបថវិកា')}
              </button>
            )}
            {dirty && <span className="text-[12px] font-semibold text-amber-600">{t('Unsaved changes', 'មានការកែប្រែមិនទាន់រក្សា')}</span>}
          </div>
          {detail.isLoading || !detail.data ? (
            <Skeleton className="h-96 rounded-xl" />
          ) : (
            <div className="overflow-auto rounded-xl border border-slate-200 bg-white" style={{ maxHeight: 'calc(100vh - 280px)' }}>
              <table className="w-full border-collapse text-[12.5px]">
                <thead className="sticky top-0 z-[2] bg-slate-50">
                  <tr className="border-b border-slate-200">
                    <th className="sticky left-0 z-[3] min-w-[220px] bg-slate-50 px-3 py-2 text-left text-[11px] font-bold uppercase text-slate-500">{t('Account', 'គណនី')}</th>
                    {detail.data.months.map((m) => (
                      <th key={m} className="min-w-[88px] px-1.5 py-2 text-right text-[11px] font-bold uppercase text-slate-500">
                        {monthLabelOf(m, km)}
                      </th>
                    ))}
                    <th className="min-w-[96px] px-3 py-2 text-right text-[11px] font-bold uppercase text-slate-500">{t('Total', 'សរុប')}</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) =>
                    g.list.length ? (
                      <GroupRows key={g.en} title={t(g.en, g.km)} ids={g.list.map((a) => a.id)} months={detail.data!.months} groupTotal={groupTotal} fmt={fmt}>
                        {g.list.map((a) => (
                          <tr key={a.id} className="border-b border-slate-100 hover:bg-slate-50/60">
                            <td className="sticky left-0 z-[1] bg-white px-3 py-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate">
                                  {a.code} · {km && a.nameKm ? a.nameKm : a.name}
                                </span>
                                <button type="button" className="shrink-0 rounded p-0.5 text-slate-300 hover:text-blue-600" title={t('Fill row', 'បំពេញជួរ')} onClick={() => setFill({ accountId: a.id, value: String(grid[a.id]?.[0] ?? ''), growth: '0' })}>
                                  <Icon name="format_color_fill" className="text-[15px]" />
                                </button>
                              </div>
                            </td>
                            {detail.data!.months.map((m, i) => (
                              <td key={m} className="px-1 py-0.5">
                                <input
                                  inputMode="decimal"
                                  className="h-7 w-full rounded border border-transparent bg-transparent px-1.5 text-right tabular-nums outline-none hover:border-slate-200 focus:border-blue-400 focus:bg-white"
                                  value={grid[a.id]?.[i] ? String(grid[a.id][i]) : ''}
                                  onChange={(e) => set(a.id, i, Number(e.target.value.replace(/[^\d.-]/g, '')) || 0)}
                                />
                              </td>
                            ))}
                            <td className="px-3 py-1 text-right font-semibold tabular-nums text-slate-800">{fmt(rowTotal(a.id))}</td>
                          </tr>
                        ))}
                      </GroupRows>
                    ) : null,
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {creating && <CreateBudget onClose={() => setCreating(false)} items={list.data?.items ?? []} onCreated={(id) => setSp({ id })} />}
      <Modal
        open={!!fill}
        onClose={() => setFill(null)}
        title={t('Fill the row', 'បំពេញជួរ')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setFill(null)}>
              {t('Cancel', 'បោះបង់')}
            </Button>
            <Button
              onClick={() => {
                if (!fill) return;
                const start = Number(fill.value) || 0;
                const g = Number(fill.growth) || 0;
                setGrid((x) => ({ ...x, [fill.accountId]: Array.from({ length: 12 }, (_, i) => Math.round(start * Math.pow(1 + g / 100, i) * 100) / 100) }));
                setDirty(true);
                setFill(null);
              }}
            >
              {t('Fill', 'បំពេញ')}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3 text-[13px]">
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('First month amount', 'ចំនួនខែដំបូង')}</span>
            <input className={inputCls} inputMode="decimal" value={fill?.value ?? ''} onChange={(e) => setFill((f) => (f ? { ...f, value: e.target.value } : f))} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('Increase each month by %', 'កើនឡើងរៀងរាល់ខែ %')}</span>
            <input className={inputCls} inputMode="decimal" value={fill?.growth ?? ''} onChange={(e) => setFill((f) => (f ? { ...f, growth: e.target.value } : f))} />
          </label>
        </div>
      </Modal>
    </Page>
  );
}

function GroupRows({ title, ids, months, groupTotal, fmt, children }: { title: string; ids: string[]; months: string[]; groupTotal: (ids: string[], i?: number) => number; fmt: (n: number) => string; children: React.ReactNode }) {
  return (
    <>
      <tr className="border-b border-slate-200 bg-slate-50/70">
        <td colSpan={months.length + 2} className="sticky left-0 px-3 py-1.5 text-[12px] font-bold uppercase tracking-wide text-slate-600">
          {title}
        </td>
      </tr>
      {children}
      <tr className="border-b border-slate-200">
        <td className="sticky left-0 z-[1] bg-white px-3 py-1.5 font-bold text-slate-800">Total {title}</td>
        {months.map((m, i) => (
          <td key={m} className="px-2.5 py-1.5 text-right font-bold tabular-nums text-slate-800">
            {fmt(groupTotal(ids, i))}
          </td>
        ))}
        <td className="px-3 py-1.5 text-right font-bold tabular-nums text-slate-900">{fmt(groupTotal(ids))}</td>
      </tr>
    </>
  );
}

function CreateBudget({ onClose, items, onCreated }: { onClose: () => void; items: Budget[]; onCreated: (id: string) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const y = new Date().getFullYear();
  const [f, setF] = useState({ name: 'Main', fiscalYear: y + (new Date().getMonth() >= 9 ? 1 : 0), kind: 'BUDGET' as 'BUDGET' | 'FORECAST', start: 'actuals' as 'blank' | 'actuals' | 'budget', sourceYear: y - (new Date().getMonth() >= 9 ? 0 : 1), sourceBudgetId: '', adjustPct: 0 });
  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/reports/budgets', { body: { ...f, sourceBudgetId: f.start === 'budget' ? f.sourceBudgetId || undefined : undefined } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['reports', 'budgets'] });
      onCreated(r.id);
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t('Create New Budget', 'បង្កើតថវិកាថ្មី')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </Button>
          <Button loading={create.isPending} disabled={!f.name.trim() || (f.start === 'budget' && !f.sourceBudgetId)} onClick={() => create.mutate()}>
            {t('Create', 'បង្កើត')}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3 text-[13px]">
        <label className="flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('Type', 'ប្រភេទ')}</span>
          <select className={inputCls} value={f.kind} onChange={(e) => setF((x) => ({ ...x, kind: e.target.value as 'BUDGET' | 'FORECAST' }))}>
            <option value="BUDGET">{t('Budget (Profit & Loss)', 'ថវិកា (ចំណេញខាត)')}</option>
            <option value="FORECAST">{t('Forecast', 'ការព្យាករ')}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('Fiscal year', 'ឆ្នាំសារពើពន្ធ')}</span>
          <input type="number" className={inputCls} value={f.fiscalYear} onChange={(e) => setF((x) => ({ ...x, fiscalYear: Number(e.target.value) || y }))} />
        </label>
        <label className="col-span-2 flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('Name', 'ឈ្មោះ')}</span>
          <input className={inputCls} value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} maxLength={80} />
        </label>
        <div className="col-span-2 flex flex-col gap-1.5">
          <span className="font-semibold text-slate-600">{t('Start from', 'ចាប់ផ្តើមពី')}</span>
          {[
            { k: 'actuals', en: 'Actual numbers of a past year', km: 'លេខជាក់ស្តែងនៃឆ្នាំមុន' },
            { k: 'budget', en: 'Another budget or forecast', km: 'ថវិកា ឬការព្យាករផ្សេង' },
            { k: 'blank', en: 'Blank (type the numbers)', km: 'ទទេ (វាយលេខ)' },
          ].map((o) => (
            <label key={o.k} className="flex items-center gap-2">
              <input type="radio" checked={f.start === o.k} onChange={() => setF((x) => ({ ...x, start: o.k as typeof f.start }))} />
              {t(o.en, o.km)}
            </label>
          ))}
        </div>
        {f.start === 'actuals' && (
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('Actuals of fiscal year', 'លេខជាក់ស្តែងឆ្នាំ')}</span>
            <input type="number" className={inputCls} value={f.sourceYear} onChange={(e) => setF((x) => ({ ...x, sourceYear: Number(e.target.value) || y - 1 }))} />
          </label>
        )}
        {f.start === 'budget' && (
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('Copy from', 'ចម្លងពី')}</span>
            <select className={inputCls} value={f.sourceBudgetId} onChange={(e) => setF((x) => ({ ...x, sourceBudgetId: e.target.value }))}>
              <option value="">—</option>
              {items.map((b) => (
                <option key={b.id} value={b.id}>
                  FY{b.fiscalYear} · {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {f.start !== 'blank' && (
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('Adjust all amounts by %', 'កែតម្រូវចំនួនទាំងអស់ %')}</span>
            <input type="number" className={inputCls} value={f.adjustPct} onChange={(e) => setF((x) => ({ ...x, adjustPct: Number(e.target.value) || 0 }))} />
          </label>
        )}
      </div>
    </Modal>
  );
}

