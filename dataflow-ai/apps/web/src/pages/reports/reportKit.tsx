/* Shared pieces for the Reports menu pages: types, API calls, date ranges, record picker and the report table. */
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Icon } from '@/components/ui';
import { api, authHeaders, buildUrl, ApiError } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { useActiveCompany } from '@/stores';

/* ───────────────────────── Types ───────────────────────── */

export type ColType = 'text' | 'money' | 'number' | 'date' | 'percent';
export type LinkKind = 'account' | 'customer' | 'vendor' | 'item' | 'employee' | 'entry' | 'order' | 'bill' | 'po';
export interface ReportColumn {
  key: string;
  label: string;
  labelKm?: string;
  type: ColType;
}
export interface ReportRow {
  cells: Record<string, string | number | null>;
  level?: number;
  kind?: 'header' | 'data' | 'subtotal' | 'total';
  link?: { kind: LinkKind; id: string };
}
export interface ReportResult {
  key: string;
  title: string;
  titleKm: string;
  subtitle: string;
  companyName: string;
  generatedAt: string;
  basis: string;
  params: ReportParams;
  columns: ReportColumn[];
  rows: ReportRow[];
  notes?: string[];
}
export type RangeKey =
  | 'all'
  | 'today'
  | 'yesterday'
  | 'thisWeek'
  | 'lastWeek'
  | 'thisMonth'
  | 'thisMonthToDate'
  | 'lastMonth'
  | 'thisQuarter'
  | 'lastQuarter'
  | 'thisYear'
  | 'thisYearToDate'
  | 'lastYear'
  | 'last30'
  | 'last90'
  | 'custom';
export interface ReportParams {
  range?: RangeKey;
  from?: string;
  to?: string;
  customerId?: string;
  vendorId?: string;
  productId?: string;
  accountId?: string;
  employeeId?: string;
  warehouseId?: string;
  budgetId?: string;
  options?: Record<string, unknown>;
}
export type FilterKind = 'customer' | 'vendor' | 'item' | 'account' | 'employee' | 'warehouse' | 'budget';
export interface ReportMeta {
  key: string;
  category: string;
  title: string;
  titleKm: string;
  description: string;
  descriptionKm: string;
  dateMode: 'range' | 'asOf' | 'none';
  defaultRange?: RangeKey;
  filters?: FilterKind[];
  module: string;
  allowed?: boolean;
}
export interface Catalog {
  categories: Array<{ key: string; title: string; titleKm: string; hint: string; hintKm: string; icon: string; module: string; allowed: boolean; reports: ReportMeta[] }>;
  custom: ReportMeta[];
  industryGroups: Array<{ key: string; title: string; titleKm: string; reports: string[] }>;
  contributed: Array<{ key: string; title: string; titleKm: string; description: string; descriptionKm: string; reportKey: string; params: ReportParams; author: string }>;
  access: Record<string, boolean>;
}
export type Spec = { key: string; params: ReportParams; title?: string } | { special: 'quick'; kind: 'account' | 'customer' | 'vendor' | 'item' | 'employee'; id: string; params: ReportParams } | { special: 'history' | 'journal'; kind: LinkKind; id: string };

/* ───────────────────────── Data ───────────────────────── */

export function useCatalog() {
  const company = useActiveCompany();
  return useQuery({ queryKey: ['reports', 'catalog', company?.id], queryFn: () => api<Catalog>('/reports/catalog'), enabled: !!company?.id, staleTime: 5 * 60_000 });
}
export function findReport(cat: Catalog | undefined, key: string): ReportMeta | undefined {
  if (!cat) return undefined;
  for (const c of cat.categories) for (const r of c.reports) if (r.key === key) return r;
  return cat.custom.find((r) => r.key === key);
}

/** POSTs and saves the file the server returns. */
export async function apiDownload(path: string, body: unknown, fallbackName: string) {
  const res = await fetch(buildUrl(path), { method: 'POST', credentials: 'same-origin', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, msg);
  }
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') ?? '';
  const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Link to the report viewer with saved settings. */
export const runLink = (key: string, params: ReportParams = {}, extra?: Record<string, string>) => {
  const q = new URLSearchParams({ ...(Object.keys(params).length ? { p: JSON.stringify(params) } : {}), ...(extra ?? {}) }).toString();
  return `/app/reports/run/${key}${q ? `?${q}` : ''}`;
};

/* ───────────────────────── Date ranges ───────────────────────── */

export const RANGES: Array<{ key: RangeKey; en: string; km: string }> = [
  { key: 'today', en: 'Today', km: 'ថ្ងៃនេះ' },
  { key: 'yesterday', en: 'Yesterday', km: 'ម្សិលមិញ' },
  { key: 'thisWeek', en: 'This week', km: 'សប្តាហ៍នេះ' },
  { key: 'lastWeek', en: 'Last week', km: 'សប្តាហ៍មុន' },
  { key: 'thisMonthToDate', en: 'This month to date', km: 'ខែនេះ ដល់ថ្ងៃនេះ' },
  { key: 'thisMonth', en: 'This month', km: 'ខែនេះ' },
  { key: 'lastMonth', en: 'Last month', km: 'ខែមុន' },
  { key: 'thisQuarter', en: 'This quarter', km: 'ត្រីមាសនេះ' },
  { key: 'lastQuarter', en: 'Last quarter', km: 'ត្រីមាសមុន' },
  { key: 'thisYearToDate', en: 'This year to date', km: 'ឆ្នាំនេះ ដល់ថ្ងៃនេះ' },
  { key: 'thisYear', en: 'This year', km: 'ឆ្នាំនេះ' },
  { key: 'lastYear', en: 'Last year', km: 'ឆ្នាំមុន' },
  { key: 'last30', en: 'Last 30 days', km: '៣០ ថ្ងៃចុងក្រោយ' },
  { key: 'last90', en: 'Last 90 days', km: '៩០ ថ្ងៃចុងក្រោយ' },
  { key: 'all', en: 'All dates', km: 'គ្រប់កាលបរិច្ឆេទ' },
  { key: 'custom', en: 'Custom', km: 'កំណត់ខ្លួនឯង' },
];
export const rangeLabel = (k: RangeKey | undefined, km: boolean) => {
  const r = RANGES.find((x) => x.key === k);
  return r ? (km ? r.km : r.en) : '';
};

export const inputCls = 'h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-[13px] text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100';

/** Dates for one report: a range (from–to) or one "as of" date. */
export function DateControls({ mode, params, onChange }: { mode: 'range' | 'asOf' | 'none'; params: ReportParams; onChange: (p: ReportParams) => void }) {
  const { km, t } = useI18n();
  if (mode === 'none') return null;
  if (mode === 'asOf') {
    const custom = params.range === 'custom';
    return (
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-[12px] font-semibold text-slate-500">{t('As of', 'គិតត្រឹម')}</label>
        <select className={inputCls} value={custom ? 'custom' : params.range ?? 'today'} onChange={(e) => onChange({ ...params, range: e.target.value as RangeKey, from: undefined, to: e.target.value === 'custom' ? params.to : undefined })}>
          {[
            { key: 'today', en: 'Today', km: 'ថ្ងៃនេះ' },
            { key: 'lastMonth', en: 'End of last month', km: 'ចុងខែមុន' },
            { key: 'lastQuarter', en: 'End of last quarter', km: 'ចុងត្រីមាសមុន' },
            { key: 'lastYear', en: 'End of last year', km: 'ចុងឆ្នាំមុន' },
            { key: 'custom', en: 'Pick a date', km: 'ជ្រើសថ្ងៃ' },
          ].map((r) => (
            <option key={r.key} value={r.key}>
              {km ? r.km : r.en}
            </option>
          ))}
        </select>
        {custom && <input type="date" className={inputCls} value={params.to ?? ''} onChange={(e) => onChange({ ...params, range: 'custom', to: e.target.value })} />}
      </div>
    );
  }
  const custom = params.range === 'custom';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="text-[12px] font-semibold text-slate-500">{t('Dates', 'កាលបរិច្ឆេទ')}</label>
      <select className={inputCls} value={params.range ?? 'thisMonthToDate'} onChange={(e) => onChange({ ...params, range: e.target.value as RangeKey, ...(e.target.value === 'custom' ? {} : { from: undefined, to: undefined }) })}>
        {RANGES.map((r) => (
          <option key={r.key} value={r.key}>
            {km ? r.km : r.en}
          </option>
        ))}
      </select>
      {custom && (
        <>
          <input type="date" className={inputCls} value={params.from ?? ''} onChange={(e) => onChange({ ...params, range: 'custom', from: e.target.value })} />
          <span className="text-slate-400">→</span>
          <input type="date" className={inputCls} value={params.to ?? ''} onChange={(e) => onChange({ ...params, range: 'custom', to: e.target.value })} />
        </>
      )}
    </div>
  );
}

/* ───────────────────────── Record picker ───────────────────────── */

export const KIND_LABEL: Record<string, [string, string]> = {
  account: ['Account', 'គណនី'],
  customer: ['Customer', 'អតិថិជន'],
  vendor: ['Vendor', 'អ្នកផ្គត់ផ្គង់'],
  item: ['Item', 'ទំនិញ'],
  employee: ['Employee', 'បុគ្គលិក'],
  order: ['Sale / invoice', 'ការលក់ / វិក្កយបត្រ'],
  bill: ['Bill', 'វិក្កយបត្រទិញ'],
  entry: ['Journal entry', 'ការកត់ត្រា'],
  po: ['Purchase order', 'ការបញ្ជាទិញ'],
};

/** Search-as-you-type picker over /reports/lookup. */
export function RecordPicker({ kind, value, label, onChange, placeholder }: { kind: string; value?: string; label?: string; onChange: (id: string | undefined, label?: string) => void; placeholder?: string }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const company = useActiveCompany();
  const res = useQuery({
    queryKey: ['reports', 'lookup', company?.id, kind, q],
    queryFn: () => api<{ items: Array<{ id: string; label: string; hint: string }> }>('/reports/lookup', { query: { kind, q } }),
    enabled: open && !!company?.id,
    staleTime: 30_000,
  });
  return (
    <div className="relative">
      {value ? (
        <span className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-[13px] font-semibold text-blue-800">
          {label ?? t('Selected', 'បានជ្រើស')}
          <button type="button" className="rounded p-0.5 hover:bg-blue-100" onClick={() => onChange(undefined)} aria-label={t('Clear', 'សម្អាត')}>
            <Icon name="close" className="text-[15px]" />
          </button>
        </span>
      ) : (
        <input
          className={cx(inputCls, 'w-56')}
          placeholder={placeholder ?? `${t('All', 'ទាំងអស់')} — ${t('search', 'ស្វែងរក')}…`}
          value={q}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 180)}
          onChange={(e) => setQ(e.target.value)}
        />
      )}
      {open && !value && (
        <div className="absolute left-0 top-10 z-30 max-h-72 w-80 overflow-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
          {res.isLoading && <div className="px-3 py-2 text-[12px] text-slate-400">{t('Searching…', 'កំពុងស្វែងរក…')}</div>}
          {res.data?.items.length === 0 && <div className="px-3 py-2 text-[12px] text-slate-400">{t('Nothing found', 'រកមិនឃើញ')}</div>}
          {res.data?.items.map((it) => (
            <button
              key={it.id}
              type="button"
              className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-[13px] hover:bg-slate-50"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(it.id, it.label);
                setQ('');
                setOpen(false);
              }}
            >
              <span className="truncate font-semibold text-slate-800">{it.label}</span>
              <span className="shrink-0 text-[11px] text-slate-400">{it.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Table ───────────────────────── */

const fmt = (v: string | number | null | undefined, c: ReportColumn) => {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') {
    if (c.type === 'money') return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (c.type === 'percent') return `${v.toFixed(1)}%`;
    return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return v;
};
const isNum = (c: ReportColumn) => c.type === 'money' || c.type === 'number' || c.type === 'percent';

/** Where a drill-down goes: records open QuickReport, transactions open Transaction History. */
export function drillPath(link: { kind: LinkKind; id: string }, params?: ReportParams) {
  if (['account', 'customer', 'vendor', 'item', 'employee'].includes(link.kind)) {
    const p = params?.range ? { range: params.range, from: params.from, to: params.to } : {};
    return `/app/reports/quick?kind=${link.kind}&id=${link.id}${Object.keys(p).length ? `&p=${encodeURIComponent(JSON.stringify(p))}` : ''}`;
  }
  return `/app/reports/transaction-history?kind=${link.kind}&id=${link.id}`;
}

export function ReportTable({
  result,
  comments,
  onRowComment,
  collapsed,
  maxHeight = 'calc(100vh - 290px)',
}: {
  result: ReportResult;
  comments?: Array<{ id: string; row: number; text: string; by?: string }>;
  onRowComment?: (row: number) => void;
  collapsed?: boolean;
  maxHeight?: string;
}) {
  const { km, t } = useI18n();
  const navigate = useNavigate();
  const [sel, setSel] = useState<number | null>(null);
  const byRow = useMemo(() => {
    const m = new Map<number, number[]>();
    (comments ?? []).forEach((c, i) => m.set(c.row, [...(m.get(c.row) ?? []), i + 1]));
    return m;
  }, [comments]);
  const rows = collapsed ? result.rows.map((r, i) => ({ r, i })).filter(({ r }) => r.kind !== 'data' || (r.level ?? 0) === 0) : result.rows.map((r, i) => ({ r, i }));

  // Ctrl+Q on a selected row: QuickReport for that record (like QuickBooks).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey && e.key.toLowerCase() === 'q') || sel === null) return;
      const link = result.rows[sel]?.link;
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      navigate(drillPath(link, result.params));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [sel, result, navigate]);

  return (
    <div className="overflow-auto rounded-xl border border-slate-200 bg-white" style={{ maxHeight }}>
      <table className="w-full border-collapse text-[13px]">
        <thead className="sticky top-0 z-[1] bg-slate-50">
          <tr className="border-b border-slate-200">
            {onRowComment && <th className="w-8" />}
            {result.columns.map((c) => (
              <th key={c.key} className={cx('whitespace-nowrap px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-slate-500', isNum(c) ? 'text-right' : 'text-left')}>
                {km && c.labelKm ? c.labelKm : c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ r, i }) => {
            const strong = r.kind === 'header' || r.kind === 'subtotal' || r.kind === 'total';
            const notes = byRow.get(i);
            const firstEmptyRun = r.kind !== 'data' ? result.columns.slice(1).findIndex((c) => r.cells[c.key] !== null && r.cells[c.key] !== undefined && r.cells[c.key] !== '') : -1;
            const span = r.kind === 'header' && firstEmptyRun === -1 ? result.columns.length : 1;
            return (
              <tr
                key={i}
                onClick={() => setSel(i)}
                onDoubleClick={() => r.link && navigate(drillPath(r.link, result.params))}
                className={cx(
                  'border-b border-slate-100 last:border-0',
                  r.kind === 'total' && 'bg-slate-50',
                  r.kind === 'header' && (r.level ?? 0) === 0 && 'bg-slate-50/60',
                  sel === i ? 'bg-blue-50' : r.link && 'cursor-pointer hover:bg-blue-50/40',
                )}
                title={r.link ? t('Double-click (or Ctrl+Q) to zoom in', 'ចុចពីរដង (ឬ Ctrl+Q) ដើម្បីមើលលម្អិត') : undefined}
              >
                {onRowComment && (
                  <td className="px-1 text-center align-middle">
                    {notes ? (
                      <button type="button" onClick={() => onRowComment(i)} className="rounded-full bg-amber-100 px-1.5 text-[10px] font-bold text-amber-800">
                        {notes.join(',')}
                      </button>
                    ) : (
                      <button type="button" onClick={() => onRowComment(i)} className="rounded p-0.5 text-slate-300 hover:text-amber-600" aria-label={t('Add a comment', 'បន្ថែមមតិ')}>
                        <Icon name="add_comment" className="text-[15px]" />
                      </button>
                    )}
                  </td>
                )}
                {result.columns.slice(0, span === 1 ? undefined : 1).map((c, ci) => {
                  const v = r.cells[c.key];
                  const neg = typeof v === 'number' && v < 0 && c.type === 'money';
                  return (
                    <td
                      key={c.key}
                      colSpan={ci === 0 ? span : 1}
                      className={cx(
                        'px-3 py-1.5 align-top',
                        isNum(c) ? 'whitespace-nowrap text-right tabular-nums' : ci === 0 ? 'whitespace-nowrap' : 'max-w-[320px] truncate',
                        strong && 'font-bold text-slate-900',
                        !strong && 'text-slate-700',
                        neg && 'text-red-600',
                        (r.kind === 'subtotal' || r.kind === 'total') && isNum(c) && v !== null && v !== undefined && v !== '' && 'border-t border-slate-400',
                        r.kind === 'total' && isNum(c) && v !== null && v !== undefined && v !== '' && 'border-b-[3px] border-double border-b-slate-500',
                      )}
                      style={ci === 0 && r.level ? { paddingLeft: 12 + r.level * 18 } : undefined}
                      title={typeof v === 'string' && v.length > 40 ? v : undefined}
                    >
                      {r.link && ci === 0 && r.kind !== 'data' ? (
                        <button type="button" className="font-bold text-blue-700 hover:underline" onClick={() => navigate(drillPath(r.link!, result.params))}>
                          {fmt(v, c)}
                        </button>
                      ) : (
                        fmt(v, c)
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {!result.rows.length && (
            <tr>
              <td colSpan={result.columns.length + 1} className="px-3 py-10 text-center text-[13px] text-slate-400">
                {t('No transactions for these dates and filters.', 'មិនមានប្រតិបត្តិការ សម្រាប់កាលបរិច្ឆេទ និងតម្រងនេះទេ។')}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {!!result.notes?.length && (
        <div className="border-t border-slate-100 px-3 py-2 text-[12px] text-slate-500">
          {result.notes.map((n, i) => (
            <Fragment key={i}>
              <div>{n}</div>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

/** The report heading block: company, title, dates, basis (as on a printed QuickBooks report). */
export function ReportHeading({ result }: { result: ReportResult }) {
  const { km } = useI18n();
  return (
    <div className="text-center">
      <div className="text-[15px] font-bold text-slate-900">{result.companyName}</div>
      <div className="text-[18px] font-bold text-slate-900">{km ? result.titleKm : result.title}</div>
      <div className="text-[12px] text-slate-500">{[result.subtitle, result.basis].filter(Boolean).join(' · ')}</div>
    </div>
  );
}
