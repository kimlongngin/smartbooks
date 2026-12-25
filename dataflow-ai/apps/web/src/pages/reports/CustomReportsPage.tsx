/* Custom Reports: build a summary (rows × columns) or a transaction detail (pick the columns and filters). */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Button, ErrorState, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { useActiveCompany } from '@/stores';
import { DateControls, ReportHeading, ReportTable, inputCls, runLink, type ReportParams, type ReportResult } from './reportKit';
import { ReportsPageFrame as Page } from './SavedReportsPages';

interface Options {
  rowsBy: string[];
  columnsBy: string[];
  fields: Array<{ key: string; label: string; labelKm: string }>;
  accountTypes: string[];
  sourceTypes: Array<{ key: string; label: string }>;
  accounts: Array<{ id: string; label: string; type: string }>;
}
const ROW_LABEL: Record<string, [string, string]> = {
  account: ['Account', 'គណនី'],
  accountType: ['Account type', 'ប្រភេទគណនី'],
  name: ['Name (customer/vendor on the line)', 'ឈ្មោះ'],
  type: ['Transaction type', 'ប្រភេទប្រតិបត្តិការ'],
  month: ['Month', 'ខែ'],
  customer: ['Customer (sales)', 'អតិថិជន (ការលក់)'],
  item: ['Item (sales)', 'ទំនិញ (ការលក់)'],
  rep: ['Sales rep (sales)', 'អ្នកលក់ (ការលក់)'],
  channel: ['Channel (sales)', 'ឆានែល (ការលក់)'],
};
const COL_LABEL: Record<string, [string, string]> = { total: ['Total only', 'សរុបតែប៉ុណ្ណោះ'], month: ['Month', 'ខែ'], quarter: ['Quarter', 'ត្រីមាស'], year: ['Year', 'ឆ្នាំ'] };

function Chips({ all, value, onChange, label }: { all: Array<{ key: string; label: string }>; value: string[]; onChange: (v: string[]) => void; label: (k: string) => string }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((a) => {
        const on = value.includes(a.key);
        return (
          <button key={a.key} type="button" onClick={() => onChange(on ? value.filter((x) => x !== a.key) : [...value, a.key])} className={cx('rounded-full border px-2.5 py-1 text-[12px] font-semibold', on ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50')}>
            {label(a.key) || a.label}
          </button>
        );
      })}
    </div>
  );
}

export default function CustomReportsPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const navigate = useNavigate();
  const opts = useQuery({ queryKey: ['reports', 'custom', 'options', company?.id], queryFn: () => api<Options>('/reports/custom/options'), enabled: !!company?.id });
  const [mode, setMode] = useState<'summary' | 'detail'>('summary');
  const [params, setParams] = useState<ReportParams>({ range: 'thisYearToDate' });
  const [rowsBy, setRowsBy] = useState('account');
  const [columnsBy, setColumnsBy] = useState('month');
  const [fields, setFields] = useState<string[]>(['date', 'type', 'num', 'name', 'memo', 'account', 'amount']);
  const [accountTypes, setAccountTypes] = useState<string[]>([]);
  const [sourceTypes, setSourceTypes] = useState<string[]>([]);
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [nameContains, setNameContains] = useState('');
  const [title, setTitle] = useState('');
  const [result, setResult] = useState<ReportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  // Two kinds can share a label (e.g. both vendor payment types read "Bill Pmt"): one chip each label, keys joined by "|".
  const srcChips = Object.values(
    (opts.data?.sourceTypes ?? []).reduce<Record<string, { key: string; label: string }>>((m, x) => {
      m[x.label] = m[x.label] ? { key: `${m[x.label].key}|${x.key}`, label: x.label } : { ...x };
      return m;
    }, {}),
  );
  const srcKeys = sourceTypes.flatMap((k) => k.split('|'));
  const salesRows = ['customer', 'item', 'rep', 'channel'].includes(rowsBy);
  const key = mode === 'summary' ? 'custom-summary' : 'custom-detail';
  const options = mode === 'summary' ? { rowsBy, columnsBy, ...(salesRows ? {} : { accountTypes, sourceTypes: srcKeys, accountIds, nameContains }), ...(title ? { title } : {}) } : { fields, accountTypes, sourceTypes: srcKeys, accountIds, nameContains, ...(title ? { title } : {}) };
  const full: ReportParams = { ...params, options };
  const preview = async () => {
    setBusy(true);
    setErr(null);
    try {
      setResult(await api<ReportResult>('/reports/run', { body: { key, params: full } }));
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="Custom Reports" titleKm="របាយការណ៍ផ្ទាល់ខ្លួន" icon="tune" sub={t('Build your own summary or transaction detail report, then open it to memorize, schedule or export.', 'បង្កើតរបាយការណ៍ផ្ទាល់ខ្លួន រួចបើកដើម្បីចងចាំ កំណត់ពេល ឬនាំចេញ។')}>
      {opts.isError ? (
        <ErrorState error={opts.error} onRetry={() => opts.refetch()} />
      ) : !opts.data ? (
        <Skeleton className="h-72 rounded-2xl" />
      ) : (
        <div className="flex flex-col gap-4">
          <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 text-[13px]">
            <div className="flex flex-wrap items-center gap-2">
              {(['summary', 'detail'] as const).map((m) => (
                <button key={m} type="button" onClick={() => { setMode(m); setResult(null); }} className={cx('rounded-xl border px-4 py-2 text-left', mode === m ? 'border-blue-400 bg-blue-50' : 'border-slate-200 hover:bg-slate-50')}>
                  <div className="text-[14px] font-bold text-slate-900">{m === 'summary' ? t('Summary', 'សង្ខេប') : t('Transaction Detail', 'ប្រតិបត្តិការលម្អិត')}</div>
                  <div className="text-[12px] text-slate-500">{m === 'summary' ? t('Totals: rows by … columns by …', 'សរុប៖ ជួរដេកតាម … ជួរឈរតាម …') : t('A list of transactions with your columns', 'បញ្ជីប្រតិបត្តិការ ជាមួយជួរឈររបស់អ្នក')}</div>
                </button>
              ))}
              <div className="ml-auto">
                <DateControls mode="range" params={params} onChange={setParams} />
              </div>
            </div>

            {mode === 'summary' ? (
              <div className="grid gap-4 md:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="font-semibold text-slate-600">{t('Display rows by', 'បង្ហាញជួរដេកតាម')}</span>
                  <select className={inputCls} value={rowsBy} onChange={(e) => setRowsBy(e.target.value)}>
                    {opts.data.rowsBy.map((r) => (
                      <option key={r} value={r}>
                        {t(ROW_LABEL[r]?.[0] ?? r, ROW_LABEL[r]?.[1] ?? r)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-semibold text-slate-600">{t('Display columns by', 'បង្ហាញជួរឈរតាម')}</span>
                  <select className={inputCls} value={columnsBy} onChange={(e) => setColumnsBy(e.target.value)}>
                    {opts.data.columnsBy.map((r) => (
                      <option key={r} value={r}>
                        {t(COL_LABEL[r]?.[0] ?? r, COL_LABEL[r]?.[1] ?? r)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <span className="font-semibold text-slate-600">{t('Columns', 'ជួរឈរ')}</span>
                <Chips all={opts.data.fields.map((f) => ({ key: f.key, label: km ? f.labelKm : f.label }))} value={fields} onChange={setFields} label={(k) => { const f = opts.data!.fields.find((x) => x.key === k); return f ? (km ? f.labelKm : f.label) : k; }} />
              </div>
            )}

            {!(mode === 'summary' && salesRows) && (
              <div className="grid gap-4 md:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <span className="font-semibold text-slate-600">{t('Filter: account types', 'តម្រង៖ ប្រភេទគណនី')}</span>
                  <Chips all={opts.data.accountTypes.map((k) => ({ key: k, label: k }))} value={accountTypes} onChange={setAccountTypes} label={(k) => k} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="font-semibold text-slate-600">{t('Filter: transaction types', 'តម្រង៖ ប្រភេទប្រតិបត្តិការ')}</span>
                  <Chips all={srcChips} value={sourceTypes} onChange={setSourceTypes} label={(k) => srcChips.find((s) => s.key === k)?.label ?? k} />
                </div>
                <label className="flex flex-col gap-1">
                  <span className="font-semibold text-slate-600">{t('Filter: accounts', 'តម្រង៖ គណនី')}</span>
                  <select multiple className="h-32 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[13px] text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" value={accountIds} onChange={(e) => setAccountIds([...e.target.selectedOptions].map((o) => o.value))}>
                    {opts.data.accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-col gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="font-semibold text-slate-600">{t('Filter: name or memo contains', 'តម្រង៖ ឈ្មោះ ឬកំណត់សម្គាល់មាន')}</span>
                    <input className={inputCls} value={nameContains} onChange={(e) => setNameContains(e.target.value)} />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-semibold text-slate-600">{t('Report title', 'ចំណងជើង')}</span>
                    <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
                  </label>
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button icon="visibility" loading={busy} onClick={preview}>
                {t('Preview', 'មើលមុន')}
              </Button>
              <Button variant="secondary" icon="open_in_new" onClick={() => navigate(runLink(key, full))}>
                {t('Open to memorize / export', 'បើក ដើម្បីចងចាំ / នាំចេញ')}
              </Button>
            </div>
          </section>
          {!!err && <ErrorState error={err} />}
          {result && (
            <div className="flex flex-col gap-3">
              <ReportHeading result={result} />
              <ReportTable result={result} />
            </div>
          )}
        </div>
      )}
    </Page>
  );
}
