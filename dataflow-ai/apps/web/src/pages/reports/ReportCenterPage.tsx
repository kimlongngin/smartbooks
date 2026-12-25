/* Report Center: browse every report by category, search, and open one. */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Skeleton } from '@/components/ui';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { inputCls, runLink, useCatalog, type ReportMeta } from './reportKit';

/** Older AutoBooks report pages that belong to a category (dashboards with charts, close, etc.). */
const RELATED: Record<string, Array<{ to: string; en: string; km: string; icon: string }>> = {
  company: [
    { to: '/app/accounting/reports', en: 'Financial statements page', km: 'ទំព័ររបាយការណ៍ហិរញ្ញវត្ថុ', icon: 'monitoring' },
    { to: '/app/overview', en: 'Business overview', km: 'ទិដ្ឋភាពអាជីវកម្ម', icon: 'space_dashboard' },
    { to: '/app/dashboards', en: 'Dashboards', km: 'ផ្ទាំងវិភាគ', icon: 'analytics' },
  ],
  customers: [{ to: '/app/accounting/ar', en: 'Customers owe (A/R) page', km: 'ទំព័រអតិថិជនជំពាក់', icon: 'call_received' }],
  sales: [{ to: '/app/reports/sales', en: 'Sales report with charts', km: 'របាយការណ៍លក់ជាមួយក្រាហ្វ', icon: 'monitoring' }],
  vendors: [{ to: '/app/accounting/ap', en: 'We owe (A/P) page', km: 'ទំព័រយើងជំពាក់', icon: 'call_made' }],
  inventory: [{ to: '/app/stock/reports', en: 'Stock reports page', km: 'ទំព័ររបាយការណ៍ស្តុក', icon: 'summarize' }],
  payroll: [{ to: '/app/payroll/analytics', en: 'Payroll analytics', km: 'វិភាគប្រាក់ខែ', icon: 'badge' }],
  accountant: [
    { to: '/app/accounting/close', en: 'Month-end close', km: 'បិទបញ្ជីប្រចាំខែ', icon: 'bolt' },
    { to: '/app/accounting/journals', en: 'Journal entries', km: 'ទិនានុប្បវត្តិ', icon: 'edit_note' },
  ],
  budgets: [{ to: '/app/reports/budgets', en: 'Set up budgets & forecasts', km: 'រៀបចំថវិកា និងការព្យាករ', icon: 'edit_calendar' }],
};

export default function ReportCenterPage() {
  const { km, t } = useI18n();
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const catQ = useCatalog();
  const [q, setQ] = useState('');
  const active = sp.get('cat') ?? 'company';
  const cats = catQ.data?.categories ?? [];
  const cur = cats.find((c) => c.key === active) ?? cats[0];
  const all = useMemo(() => cats.flatMap((c) => c.reports), [cats]);
  const byKey = useMemo(() => new Map(all.map((r) => [r.key, r])), [all]);
  const found = q.trim() ? all.filter((r) => `${r.title} ${r.titleKm} ${r.description}`.toLowerCase().includes(q.trim().toLowerCase())) : null;

  const card = (r: ReportMeta) => (
    <button
      key={r.key}
      type="button"
      disabled={r.allowed === false}
      onClick={() => navigate(runLink(r.key, r.defaultRange ? { range: r.defaultRange } : {}))}
      className="group flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-left transition hover:border-blue-300 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
      title={r.allowed === false ? t('Your role cannot open this report', 'តួនាទីរបស់អ្នកមិនអាចបើករបាយការណ៍នេះ') : (km ? r.descriptionKm : r.description)}
    >
      <span className="min-w-0 flex-1 truncate text-[14px] font-bold text-slate-900 group-hover:text-blue-700">{km ? r.titleKm : r.title}</span>
      <Icon name={r.allowed === false ? 'lock' : 'chevron_right'} className="shrink-0 text-[18px] text-slate-300 group-hover:text-blue-500" />
    </button>
  );

  return (
    <UserShell breadcrumb={t('Report Center', 'មជ្ឈមណ្ឌលរបាយការណ៍')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-bold text-slate-900">{t('Report Center', 'មជ្ឈមណ្ឌលរបាយការណ៍')}</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/app/reports/memorized" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-semibold text-slate-700 hover:bg-slate-50">
              <Icon name="bookmark" className="text-[17px] text-violet-500" />
              {t('Memorized', 'បានចងចាំ')}
            </Link>
            <Link to="/app/reports/custom" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-semibold text-slate-700 hover:bg-slate-50">
              <Icon name="tune" className="text-[17px] text-blue-500" />
              {t('Custom report', 'របាយការណ៍ផ្ទាល់ខ្លួន')}
            </Link>
            <div className="relative">
              <Icon name="search" className="pointer-events-none absolute left-2.5 top-2 text-[18px] text-slate-400" />
              <input className={cx(inputCls, 'w-64 pl-8')} placeholder={t('Search reports…', 'ស្វែងរករបាយការណ៍…')} value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          </div>
        </div>

        {catQ.isError ? (
          <ErrorState error={catQ.error} onRetry={() => catQ.refetch()} />
        ) : catQ.isLoading ? (
          <Skeleton className="h-[480px] w-full rounded-xl" />
        ) : found ? (
          <div className="flex flex-col gap-2">
            <div className="text-[13px] font-semibold text-slate-500">
              {found.length} {t('reports found', 'របាយការណ៍')}
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{found.map(card)}</div>
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
            <nav className="flex flex-col gap-0.5 rounded-xl border border-slate-200 bg-white p-2 lg:sticky lg:top-4 lg:self-start">
              {cats.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setSp({ cat: c.key })}
                  className={cx(
                    'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-semibold transition-colors',
                    cur?.key === c.key ? 'bg-emerald-50 text-emerald-800' : 'text-slate-700 hover:bg-slate-50',
                    !c.allowed && 'opacity-50',
                  )}
                >
                  <Icon name={c.icon} className={cx('text-[18px]', cur?.key === c.key ? 'text-emerald-600' : 'text-slate-400')} />
                  <span className="min-w-0 flex-1 truncate">{km ? c.titleKm : c.title}</span>
                  <span className="text-[11px] font-medium text-slate-400">{c.key === 'industry' ? '' : c.reports.length}</span>
                </button>
              ))}
            </nav>

            {cur && (
              <section className="flex min-w-0 flex-col gap-3">
                <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                    <Icon name={cur.icon} className="text-[22px]" />
                  </span>
                  <div>
                    <h2 className="text-[17px] font-bold text-slate-900">{km ? cur.titleKm : cur.title}</h2>
                  </div>
                </div>

                {cur.key === 'industry' ? (
                  <>
                    <div className="grid gap-3 sm:grid-cols-2">{cur.reports.map(card)}</div>
                    {catQ.data!.industryGroups.map((g) => (
                      <div key={g.key} className="flex flex-col gap-2">
                        <h3 className="mt-2 text-[13px] font-bold uppercase tracking-wide text-slate-500">{km ? g.titleKm : g.title}</h3>
                        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{g.reports.map((k) => byKey.get(k)).filter((r): r is ReportMeta => !!r).map(card)}</div>
                      </div>
                    ))}
                  </>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{cur.reports.map(card)}</div>
                )}

                {!!RELATED[cur.key]?.length && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-[12px] font-semibold text-slate-400">{t('Also in AutoBooks:', 'ក៏មានក្នុង AutoBooks៖')}</span>
                    {RELATED[cur.key].map((l) => (
                      <Link key={l.to} to={l.to} className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-semibold text-slate-600 hover:border-blue-300 hover:text-blue-700">
                        <Icon name={l.icon} className="text-[15px]" />
                        {t(l.en, l.km)}
                      </Link>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </UserShell>
  );
}
