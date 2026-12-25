/* For a selected record: QuickReport (Ctrl+Q), Transaction History, Transaction Journal. */
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ErrorState, Icon, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { useActiveCompany } from '@/stores';
import { DateControls, KIND_LABEL, RecordPicker, ReportHeading, ReportTable, type LinkKind, type ReportParams, type ReportResult, type Spec } from './reportKit';
import { ExportMenu } from './RunReportPage';
import { ReportsPageFrame as Page } from './SavedReportsPages';

const QUICK_KINDS = ['account', 'customer', 'vendor', 'item', 'employee'] as const;
const TXN_KINDS = ['order', 'bill', 'po', 'entry'] as const;

export function RecordReportPage({ mode }: { mode: 'quick' | 'history' | 'journal' }) {
  const { km, t } = useI18n();
  const [sp, setSp] = useSearchParams();
  const company = useActiveCompany();
  const kinds: readonly string[] = mode === 'quick' ? QUICK_KINDS : TXN_KINDS;
  const kind = (kinds.includes(sp.get('kind') ?? '') ? sp.get('kind') : kinds[0]) as string;
  const id = sp.get('id') ?? '';
  const params: ReportParams = useMemo(() => {
    try {
      return JSON.parse(sp.get('p') ?? '{}');
    } catch {
      return {};
    }
  }, [sp]);
  const setQ = (patch: Record<string, string | undefined>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
  };
  const spec: Spec | null = id ? (mode === 'quick' ? { special: 'quick', kind: kind as (typeof QUICK_KINDS)[number], id, params } : { special: mode, kind: kind as LinkKind, id }) : null;
  const q = useQuery({ queryKey: ['reports', 'record', company?.id, spec], queryFn: () => api<ReportResult>('/reports/run', { body: spec }), enabled: !!company?.id && !!spec, placeholderData: (p) => p });

  const meta = {
    quick: { title: 'QuickReport', titleKm: 'របាយការណ៍រហ័ស', icon: 'bolt', sub: t('Every transaction for one account, name or item. Shortcut: Ctrl+Q.', 'ប្រតិបត្តិការទាំងអស់ សម្រាប់គណនី ឈ្មោះ ឬទំនិញមួយ។ ផ្លូវកាត់៖ Ctrl+Q។') },
    history: { title: 'Transaction History', titleKm: 'ប្រវត្តិប្រតិបត្តិការ', icon: 'history', sub: t('The records linked to one transaction — for example an invoice and its payments.', 'កំណត់ត្រាដែលភ្ជាប់នឹងប្រតិបត្តិការមួយ — ឧ. វិក្កយបត្រ និងការបង់ប្រាក់។') },
    journal: { title: 'Transaction Journal', titleKm: 'ទិនានុប្បវត្តិប្រតិបត្តិការ', icon: 'receipt_long', sub: t('The debit and credit entries behind one transaction.', 'ឥណពន្ធ និងឥណទាន នៅពីក្រោយប្រតិបត្តិការមួយ។') },
  }[mode];

  return (
    <Page title={meta.title} titleKm={meta.titleKm} icon={meta.icon} sub={meta.sub} actions={spec && q.data ? <ExportMenu spec={spec} title={q.data.title} /> : undefined}>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
        <div className="flex flex-wrap gap-1">
          {kinds.map((k) => (
            <button key={k} type="button" onClick={() => setQ({ kind: k, id: undefined })} className={cx('rounded-full px-3 py-1 text-[12px] font-semibold', kind === k ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
              {t(KIND_LABEL[k][0], KIND_LABEL[k][1])}
            </button>
          ))}
        </div>
        <RecordPicker key={kind} kind={kind} value={id || undefined} label={q.data?.title.split(' — ').slice(1).join(' — ') || undefined} onChange={(v) => setQ({ id: v })} placeholder={`${t('Find', 'ស្វែងរក')} ${t(KIND_LABEL[kind][0], KIND_LABEL[kind][1]).toLowerCase()}…`} />
        {mode === 'quick' && <DateControls mode="range" params={{ range: 'thisYearToDate', ...params }} onChange={(p) => setQ({ p: JSON.stringify(p) })} />}
        {mode !== 'quick' && id && (
          <span className="ml-auto flex gap-2 text-[12px] font-semibold">
            <Link className={cx('rounded-lg px-2.5 py-1', mode === 'history' ? 'bg-slate-100 text-slate-500' : 'text-blue-700 hover:bg-blue-50')} to={`/app/reports/transaction-history?kind=${kind}&id=${id}`}>
              <Icon name="history" className="mr-1 align-[-3px] text-[15px]" />
              {t('History', 'ប្រវត្តិ')}
            </Link>
            <Link className={cx('rounded-lg px-2.5 py-1', mode === 'journal' ? 'bg-slate-100 text-slate-500' : 'text-blue-700 hover:bg-blue-50')} to={`/app/reports/transaction-journal?kind=${kind}&id=${id}`}>
              <Icon name="receipt_long" className="mr-1 align-[-3px] text-[15px]" />
              {t('Journal', 'ទិនានុប្បវត្តិ')}
            </Link>
          </span>
        )}
      </div>
      {!id ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-12 text-center text-[13px] text-slate-500">
          <Icon name={meta.icon} className="mb-2 text-[32px] text-slate-300" />
          <div>{t('Pick a record above. In any report you can also select a line and press Ctrl+Q, or double-click it.', 'ជ្រើសកំណត់ត្រាខាងលើ។ ក្នុងរបាយការណ៍ ជ្រើសបន្ទាត់ ហើយចុច Ctrl+Q ឬចុចពីរដង។')}</div>
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : (
        <div className={cx('flex flex-col gap-3', q.isFetching && 'opacity-60')} style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
          <ReportHeading result={q.data} />
          <ReportTable result={q.data} />
        </div>
      )}
    </Page>
  );
}

export const QuickReportPage = () => <RecordReportPage mode="quick" />;
export const TransactionHistoryPage = () => <RecordReportPage mode="history" />;
export const TransactionJournalPage = () => <RecordReportPage mode="journal" />;
