import { useMemo, useState } from 'react';
import { Icon, StatusPill } from '@/components/ui';
import { DocumentStylePicker, type DocumentReportStyle } from '@/pages/documents/DocumentPreviewPaper';
import { downloadUrl } from '@/lib/api';
import { cx } from '@/lib/format';

export interface ReportAccountRow {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  accountType: string;
  subType: string;
  normalBalance: string;
  totalDebit: number;
  totalCredit: number;
  balance: number;
}

export interface PnlData {
  revenues: ReportAccountRow[];
  cogs: ReportAccountRow[];
  operatingExpenses: ReportAccountRow[];
  totalRevenue: number;
  totalCogs: number;
  grossProfit: number;
  totalOperatingExpenses: number;
  netIncome: number;
  grossMarginPct: number;
  profitBeforeTax: number;
  taxOnProfitRate: number;
  estimatedTaxOnProfit: number;
  profitAfterTax: number;
  netMarginPct: number;
  range: string;
}

export interface BalanceSheetData {
  assets: ReportAccountRow[];
  liabilities: ReportAccountRow[];
  equity: ReportAccountRow[];
  currentPeriodNetIncome: number;
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  totalLiabilitiesAndEquity: number;
  isBalanced: boolean;
}

export interface TrialBalanceData {
  activeRows: ReportAccountRow[];
  totalDebits: number;
  totalCredits: number;
  isBalanced: boolean;
}

export interface CashFlowData {
  totalInflows: number;
  totalOutflows: number;
  netCashBalance: number;
}

type ReportTab = 'pnl' | 'balance-sheet' | 'trial-balance' | 'cash-flow';
type DocStyle = DocumentReportStyle;

const fmtUsd = (n: number, negativeParens = false) => {
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n < 0) return negativeParens ? `($${abs})` : `-$${abs}`;
  return `$${abs}`;
};

const pctOf = (part: number, total: number) => (total > 0 ? Math.round((Math.abs(part) / total) * 1000) / 10 : 0);

function downloadCsv(filename: string, rows: (string | number)[][]) {
  const csv = rows
    .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const STYLE_THEME: Record<
  DocStyle,
  {
    paper: string;
    headerBg: string;
    headerTitle: string;
    headerSub: string;
    sectionTitle: string;
    subtotalBg: string;
    bottomLine: string;
    font: string;
  }
> = {
  modern: {
    paper: 'border border-slate-200/90 bg-white shadow-sm',
    headerBg: 'border-b border-slate-200 bg-gradient-to-r from-slate-50 via-white to-indigo-50/40',
    headerTitle: 'text-slate-900',
    headerSub: 'text-slate-500',
    sectionTitle: 'text-indigo-700',
    subtotalBg: 'bg-indigo-50/70 text-indigo-950',
    bottomLine: 'bg-slate-900 text-white',
    font: '',
  },
  classic: {
    paper: 'border-2 border-stone-300 bg-[#fffdf9] shadow-sm',
    headerBg: 'border-b-2 border-stone-800 bg-stone-50',
    headerTitle: 'text-stone-900 tracking-wide',
    headerSub: 'text-stone-600',
    sectionTitle: 'text-stone-800',
    subtotalBg: 'bg-stone-100 text-stone-900 border-y border-stone-300',
    bottomLine: 'bg-stone-900 text-amber-50 border-t-4 border-double border-amber-300/60',
    font: 'font-serif',
  },
  corporate: {
    paper: 'border border-slate-300 bg-white shadow-md',
    headerBg: 'bg-[#0f1f3d] text-white',
    headerTitle: 'text-white',
    headerSub: 'text-blue-200',
    sectionTitle: 'text-[#0f1f3d]',
    subtotalBg: 'bg-[#eff4ff] text-[#0f1f3d]',
    bottomLine: 'bg-[#0f1f3d] text-white',
    font: '',
  },
  minimal: {
    paper: 'border border-slate-300 bg-white',
    headerBg: 'border-b-2 border-slate-900 bg-white',
    headerTitle: 'text-slate-950',
    headerSub: 'text-slate-500',
    sectionTitle: 'text-slate-900',
    subtotalBg: 'bg-slate-100 text-slate-950',
    bottomLine: 'bg-white text-slate-950 border-y-2 border-slate-950',
    font: '',
  },
};

export function FinancialReportsPanel({
  companyName,
  framework,
  exchangeRateKhr,
  km,
  reportTab,
  setReportTab,
  pnlPeriod,
  setPnlPeriod,
  docStyle,
  setDocStyle,
  pnl,
  bs,
  tb,
  cf,
  onDrillAccount,
  onOpenClose,
}: {
  companyName: string;
  framework: string;
  exchangeRateKhr: number;
  km: boolean;
  reportTab: ReportTab;
  setReportTab: (t: ReportTab) => void;
  pnlPeriod: string;
  setPnlPeriod: (p: string) => void;
  docStyle: DocStyle;
  setDocStyle: (s: DocStyle) => void;
  pnl?: PnlData;
  bs?: BalanceSheetData;
  tb?: TrialBalanceData;
  cf?: CashFlowData;
  onDrillAccount: (accountId: string) => void;
  onOpenClose: () => void;
}) {
  const [tbSearch, setTbSearch] = useState('');
  const [tbTypeFilter, setTbTypeFilter] = useState('ALL');
  const [showKhr, setShowKhr] = useState(false);

  const theme = STYLE_THEME[docStyle] ?? STYLE_THEME.modern;
  const nowMonth = new Date().toISOString().slice(0, 7);
  const lastMonth = useMemo(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return d.toISOString().slice(0, 7);
  }, []);

  const fmtMoney = (n: number, parens = false) => {
    const usd = fmtUsd(n, parens);
    if (!showKhr || !exchangeRateKhr) return usd;
    const khr = Math.round(Math.abs(n) * exchangeRateKhr).toLocaleString('en-US');
    return `${usd} (${n < 0 ? '-' : ''}${khr}៛)`;
  };

  const handleExportCsv = () => {
    if (reportTab === 'pnl' && pnl) {
      downloadCsv(`profit-loss-${pnlPeriod || 'all-time'}.csv`, [
        ['Section', 'Code', 'Account', 'Amount (USD)', '% of Revenue'],
        ...pnl.revenues.map((r) => ['Revenue', r.code, r.name, r.balance.toFixed(2), `${pctOf(r.balance, pnl.totalRevenue)}%`]),
        ['Subtotal', '', 'Total Revenue', pnl.totalRevenue.toFixed(2), '100%'],
        ...pnl.cogs.map((r) => ['COGS', r.code, r.name, (-r.balance).toFixed(2), `${pctOf(r.balance, pnl.totalRevenue)}%`]),
        ['Subtotal', '', 'Gross Profit', pnl.grossProfit.toFixed(2), `${pnl.grossMarginPct}%`],
        ...pnl.operatingExpenses.map((r) => ['Operating Expenses', r.code, r.name, (-r.balance).toFixed(2), `${pctOf(r.balance, pnl.totalRevenue)}%`]),
        ['Subtotal', '', 'Total Operating Expenses', (-pnl.totalOperatingExpenses).toFixed(2), `${pctOf(pnl.totalOperatingExpenses, pnl.totalRevenue)}%`],
        ['Subtotal', '', 'Profit Before Tax', pnl.profitBeforeTax.toFixed(2), `${pctOf(pnl.profitBeforeTax, pnl.totalRevenue)}%`],
        ['Tax', '', `Estimated Tax on Profit (${Math.round(pnl.taxOnProfitRate * 100)}%)`, (-pnl.estimatedTaxOnProfit).toFixed(2), `${pctOf(pnl.estimatedTaxOnProfit, pnl.totalRevenue)}%`],
        ['Net Income', '', 'Profit After Tax', pnl.profitAfterTax.toFixed(2), `${pnl.netMarginPct}%`],
      ]);
    } else if (reportTab === 'balance-sheet' && bs) {
      downloadCsv('balance-sheet.csv', [
        ['Section', 'Code', 'Account', 'Balance (USD)'],
        ...bs.assets.map((r) => ['Assets', r.code, r.name, r.balance.toFixed(2)]),
        ['Total', '', 'Total Assets', bs.totalAssets.toFixed(2)],
        ...bs.liabilities.map((r) => ['Liabilities', r.code, r.name, r.balance.toFixed(2)]),
        ...bs.equity.map((r) => ['Equity', r.code, r.name, r.balance.toFixed(2)]),
        ['Equity', '', 'Current Period Net Income', bs.currentPeriodNetIncome.toFixed(2)],
        ['Total', '', 'Total Liabilities & Equity', bs.totalLiabilitiesAndEquity.toFixed(2)],
      ]);
    } else if (reportTab === 'trial-balance' && tb) {
      downloadCsv('trial-balance.csv', [
        ['Code', 'Account', 'Type', 'Total Debit (USD)', 'Total Credit (USD)', 'Net Balance (USD)'],
        ...tb.activeRows.map((r) => [r.code, r.name, r.accountType, r.totalDebit.toFixed(2), r.totalCredit.toFixed(2), r.balance.toFixed(2)]),
        ['TOTAL', '', '', tb.totalDebits.toFixed(2), tb.totalCredits.toFixed(2), ''],
      ]);
    }
  };

  const filteredTbRows = useMemo(() => {
    if (!tb) return [];
    const q = tbSearch.trim().toLowerCase();
    return tb.activeRows.filter((r) => {
      if (tbTypeFilter !== 'ALL' && r.accountType !== tbTypeFilter) return false;
      if (!q) return true;
      return r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || (r.nameKm ?? '').toLowerCase().includes(q);
    });
  }, [tb, tbSearch, tbTypeFilter]);

  return (
    <div className="space-y-5">
      {/* ── Command Bar ── */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Statement Tabs */}
          <div className="inline-flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1">
            {(
              [
                ['pnl', km ? 'ចំណេញ & ខាត (P&L)' : 'Profit & Loss', 'trending_up'],
                ['balance-sheet', km ? 'តារាងតុល្យការ' : 'Balance Sheet', 'account_balance'],
                ['trial-balance', km ? 'តារាងសាកល្បង' : 'Trial Balance', 'fact_check'],
                ['cash-flow', km ? 'លំហូរសាច់ប្រាក់' : 'Cash Flow', 'payments'],
              ] as const
            ).map(([rk, lbl, icon]) => (
              <button
                key={rk}
                type="button"
                onClick={() => setReportTab(rk)}
                className={cx(
                  'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-bold transition',
                  reportTab === rk ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200/80' : 'text-slate-600 hover:text-slate-900',
                )}
              >
                <Icon name={icon} className="text-[15px]" />
                {lbl}
              </button>
            ))}
          </div>

          {/* Export & Print Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowKhr((v) => !v)}
              className={cx(
                'inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-bold transition',
                showKhr ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
              )}
              title="Toggle KHR equivalent alongside USD"
            >
              USD {showKhr ? '+ ៛' : ''}
            </button>
            {reportTab !== 'cash-flow' && (
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                <Icon name="table_view" className="text-[15px] text-emerald-600" /> CSV
              </button>
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              <Icon name="print" className="text-[15px]" /> {km ? 'បោះពុម្ព' : 'Print'}
            </button>
            {reportTab !== 'cash-flow' && (
              <button
                type="button"
                onClick={() =>
                  downloadUrl(`/accounting/reports/${reportTab}/pdf`, {
                    style: docStyle,
                    ...(reportTab === 'pnl' && pnlPeriod ? { period: pnlPeriod } : {}),
                  })
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 text-xs font-bold text-white shadow-sm hover:bg-indigo-700"
              >
                <Icon name="picture_as_pdf" className="text-[15px]" /> Export A4 PDF
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Period Presets + Live Document Style Switcher */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          {reportTab === 'pnl' ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">{km ? 'រយៈពេល៖' : 'Period:'}</span>
              {(
                [
                  ['', km ? 'គ្រប់ពេល' : 'All time'],
                  [nowMonth, km ? 'ខែនេះ' : 'This Month'],
                  [lastMonth, km ? 'ខែមុន' : 'Last Month'],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={lbl}
                  type="button"
                  onClick={() => setPnlPeriod(val)}
                  className={cx(
                    'h-7 rounded-full px-3 text-xs font-bold transition',
                    pnlPeriod === val ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80',
                  )}
                >
                  {lbl}
                </button>
              ))}
              <input
                type="month"
                aria-label={km ? 'ជ្រើសខែ' : 'Custom month'}
                value={pnlPeriod}
                onChange={(e) => setPnlPeriod(e.target.value)}
                className="h-7 rounded-full border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 focus:border-indigo-400 focus:outline-none"
              />
            </div>
          ) : (
            <div className="text-xs font-semibold text-slate-500">
              {km ? 'គិតត្រឹមថ្ងៃនេះ · គណនេយ្យទ្វេភាគីផ្ទៀងផ្ទាត់ស្វ័យប្រវត្តិ' : `As of ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })} · Live Double-Entry Ledger`}
            </div>
          )}
          <DocumentStylePicker value={docStyle} onChange={setDocStyle} />
        </div>
      </div>

      {/* ═══════════════════════ 1. PROFIT & LOSS (P&L) ═══════════════════════ */}
      {reportTab === 'pnl' && pnl && (
        <div className="space-y-4">
          {/* Executive KPI Strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{km ? 'ចំណូលសរុប' : 'Total Revenue'}</span>
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                  <Icon name="payments" className="text-[16px]" />
                </span>
              </div>
              <div className="mt-2 font-code-mono text-2xl font-black text-slate-900">{fmtUsd(pnl.totalRevenue)}</div>
              <div className="mt-1 text-[11px] font-semibold text-slate-500">
                {pnl.revenues.length} {km ? 'គណនីចំណូល' : 'revenue account(s)'}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{km ? 'ប្រាក់ចំណេញដុល' : 'Gross Profit'}</span>
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-extrabold text-emerald-700">
                  {pnl.grossMarginPct}%
                </span>
              </div>
              <div className="mt-2 font-code-mono text-2xl font-black text-slate-900">{fmtUsd(pnl.grossProfit)}</div>
              <div className="mt-1 text-[11px] font-semibold text-amber-700">
                COGS: {fmtUsd(pnl.totalCogs)} ({pctOf(pnl.totalCogs, pnl.totalRevenue)}%)
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{km ? 'ចំណាយប្រតិបត្តិការ' : 'Operating Expenses'}</span>
                <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-extrabold text-rose-700">
                  {pctOf(pnl.totalOperatingExpenses, pnl.totalRevenue)}%
                </span>
              </div>
              <div className="mt-2 font-code-mono text-2xl font-black text-slate-900">{fmtUsd(pnl.totalOperatingExpenses)}</div>
              <div className="mt-1 text-[11px] font-semibold text-slate-500">
                {pnl.operatingExpenses.length} {km ? 'គណនីចំណាយ' : 'expense account(s)'}
              </div>
            </div>

            <div
              className={cx(
                'rounded-2xl border p-4 shadow-sm',
                pnl.profitAfterTax >= 0 ? 'border-emerald-200 bg-gradient-to-br from-emerald-50/70 to-white' : 'border-rose-200 bg-gradient-to-br from-rose-50/70 to-white',
              )}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{km ? 'ចំណេញសុទ្ធក្រោយពន្ធ' : 'Net Profit After Tax'}</span>
                <span
                  className={cx(
                    'rounded-full px-2 py-0.5 text-[11px] font-extrabold',
                    pnl.profitAfterTax >= 0 ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white',
                  )}
                >
                  {pnl.netMarginPct}% {km ? 'សុទ្ធ' : 'net'}
                </span>
              </div>
              <div className={cx('mt-2 font-code-mono text-2xl font-black', pnl.profitAfterTax >= 0 ? 'text-emerald-800' : 'text-rose-700')}>
                {fmtUsd(pnl.profitAfterTax)}
              </div>
              <div className="mt-1 text-[11px] font-semibold text-slate-500">
                {km ? 'មុនពន្ធ' : 'Before tax'}: {fmtUsd(pnl.profitBeforeTax)}
              </div>
            </div>
          </div>

          {/* Visual Revenue Allocation Bar */}
          {pnl.totalRevenue > 0 && (
            <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-slate-800">
                  {km ? 'ការបែងចែកចំណូល (Revenue Breakdown)' : 'Where Every Dollar of Revenue Goes'}
                </span>
                <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" /> COGS ({pctOf(pnl.totalCogs, pnl.totalRevenue)}%)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-rose-400" /> OpEx ({pctOf(pnl.totalOperatingExpenses, pnl.totalRevenue)}%)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-slate-400" /> Est. Tax ({pctOf(pnl.estimatedTaxOnProfit, pnl.totalRevenue)}%)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Net Profit ({Math.max(0, pnl.netMarginPct)}%)
                  </span>
                </div>
              </div>
              <div className="flex h-3.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div className="bg-amber-400 transition-all" style={{ width: `${Math.min(100, pctOf(pnl.totalCogs, pnl.totalRevenue))}%` }} />
                <div className="bg-rose-400 transition-all" style={{ width: `${Math.min(100, pctOf(pnl.totalOperatingExpenses, pnl.totalRevenue))}%` }} />
                <div className="bg-slate-400 transition-all" style={{ width: `${Math.min(100, pctOf(pnl.estimatedTaxOnProfit, pnl.totalRevenue))}%` }} />
                {pnl.profitAfterTax > 0 && (
                  <div className="bg-emerald-500 transition-all" style={{ width: `${Math.min(100, pctOf(pnl.profitAfterTax, pnl.totalRevenue))}%` }} />
                )}
              </div>
            </div>
          )}

          {/* Executive Financial Statement Paper (Live Styled) */}
          <article className={cx('overflow-hidden rounded-2xl', theme.paper, theme.font)}>
            {/* Official Report Header */}
            <header className={cx('flex flex-wrap items-start justify-between gap-4 px-6 py-5', theme.headerBg)}>
              <div>
                <div className={cx('text-[11px] font-bold uppercase tracking-widest opacity-75', theme.headerSub)}>
                  {companyName} · {framework}
                </div>
                <h2 className={cx('mt-1 text-xl font-black', theme.headerTitle)}>
                  {km ? 'របាយការណ៍លទ្ធផលប្រតិបត្តិការ (Profit & Loss Statement)' : 'Profit & Loss Statement (Income Statement)'}
                </h2>
                <div className={cx('mt-1 flex flex-wrap items-center gap-3 text-xs font-medium', theme.headerSub)}>
                  <span>
                    {km ? 'រយៈពេល៖' : 'Period:'} <strong>{pnl.range === 'All time' ? (km ? 'គ្រប់ពេល' : 'All time') : pnl.range}</strong>
                  </span>
                  <span>·</span>
                  <span>{km ? 'រូបិយប័ណ្ណ៖ USD' : 'Currency: USD'}</span>
                  <span>·</span>
                  <span>{km ? 'បង្កើតនៅ៖' : 'Generated:'} {new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}</span>
                </div>
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <span className="rounded-full bg-emerald-100 px-3 py-1 font-code-mono text-xs font-extrabold text-emerald-800">
                  Gross Margin: {pnl.grossMarginPct}%
                </span>
              </div>
            </header>

            {/* Statement Table */}
            <div className="overflow-x-auto px-6 py-4">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b-2 border-slate-200 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                    <th className="w-24 py-2.5 text-left">{km ? 'លេខកូដ' : 'Code'}</th>
                    <th className="py-2.5 text-left">{km ? 'ឈ្មោះគណនី' : 'Account'}</th>
                    <th className="w-36 py-2.5 text-right">{km ? '% នៃចំណូល' : '% of Revenue'}</th>
                    <th className="w-44 py-2.5 text-right">{km ? 'ទឹកប្រាក់ (USD)' : 'Amount (USD)'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {/* REVENUE */}
                  <tr>
                    <td colSpan={4} className={cx('pb-1.5 pt-4 text-[11px] font-black uppercase tracking-wider', theme.sectionTitle)}>
                      {km ? '១. ចំណូល (Revenue)' : '1. Revenue'}
                    </td>
                  </tr>
                  {pnl.revenues.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-2 text-slate-400 italic">No revenue recorded in this period.</td>
                    </tr>
                  ) : (
                    pnl.revenues.map((r) => {
                      const share = pctOf(r.balance, pnl.totalRevenue);
                      return (
                        <tr key={r.code} onClick={() => onDrillAccount(r.id)} className="cursor-pointer transition hover:bg-slate-50">
                          <td className="py-2.5 font-code-mono font-bold text-slate-500">{r.code}</td>
                          <td className="py-2.5 font-semibold text-slate-800">
                            {r.name}
                            {r.nameKm && <span className="ml-2 text-[11px] font-normal text-slate-400">{r.nameKm}</span>}
                          </td>
                          <td className="py-2.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-100">
                                <div className="h-full rounded-full bg-indigo-500" style={{ width: `${Math.min(100, share)}%` }} />
                              </div>
                              <span className="w-10 font-code-mono text-[11px] text-slate-500">{share}%</span>
                            </div>
                          </td>
                          <td className="py-2.5 text-right font-code-mono font-bold text-slate-900">{fmtMoney(r.balance)}</td>
                        </tr>
                      );
                    })
                  )}
                  <tr className="border-t border-slate-300 bg-slate-50/70 font-extrabold text-slate-900">
                    <td className="py-2.5" />
                    <td className="py-2.5">{km ? 'ចំណូលសរុប (Total Revenue)' : 'Total Revenue'}</td>
                    <td className="py-2.5 text-right font-code-mono text-[11px] text-slate-500">100.0%</td>
                    <td className="py-2.5 text-right font-code-mono">{fmtMoney(pnl.totalRevenue)}</td>
                  </tr>

                  {/* COGS */}
                  <tr>
                    <td colSpan={4} className="pb-1.5 pt-5 text-[11px] font-black uppercase tracking-wider text-amber-700">
                      {km ? '២. ថ្លៃដើមទំនិញលក់ (Cost of Goods Sold)' : '2. Cost of Goods Sold (COGS)'}
                    </td>
                  </tr>
                  {pnl.cogs.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-2 text-slate-400 italic">No COGS recorded in this period.</td>
                    </tr>
                  ) : (
                    pnl.cogs.map((r) => {
                      const share = pctOf(r.balance, pnl.totalRevenue);
                      return (
                        <tr key={r.code} onClick={() => onDrillAccount(r.id)} className="cursor-pointer transition hover:bg-slate-50">
                          <td className="py-2.5 font-code-mono font-bold text-slate-500">{r.code}</td>
                          <td className="py-2.5 font-semibold text-slate-800">
                            {r.name}
                            {r.nameKm && <span className="ml-2 text-[11px] font-normal text-slate-400">{r.nameKm}</span>}
                          </td>
                          <td className="py-2.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-100">
                                <div className="h-full rounded-full bg-amber-400" style={{ width: `${Math.min(100, share)}%` }} />
                              </div>
                              <span className="w-10 font-code-mono text-[11px] text-slate-500">{share}%</span>
                            </div>
                          </td>
                          <td className="py-2.5 text-right font-code-mono text-slate-800">{fmtMoney(-r.balance, true)}</td>
                        </tr>
                      );
                    })
                  )}
                  <tr className={cx('font-black', theme.subtotalBg)}>
                    <td className="py-3 pl-2" />
                    <td className="py-3 text-[13px]">{km ? 'ប្រាក់ចំណេញដុល (Gross Profit)' : 'Gross Profit'}</td>
                    <td className="py-3 text-right font-code-mono text-xs">{pnl.grossMarginPct}%</td>
                    <td className="py-3 pr-2 text-right font-code-mono text-[13px]">{fmtMoney(pnl.grossProfit)}</td>
                  </tr>

                  {/* OPERATING EXPENSES */}
                  <tr>
                    <td colSpan={4} className="pb-1.5 pt-5 text-[11px] font-black uppercase tracking-wider text-rose-700">
                      {km ? '៣. ចំណាយប្រតិបត្តិការ (Operating Expenses)' : '3. Operating Expenses'}
                    </td>
                  </tr>
                  {pnl.operatingExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-2 text-slate-400 italic">No operating expenses recorded in this period.</td>
                    </tr>
                  ) : (
                    pnl.operatingExpenses.map((r) => {
                      const share = pctOf(r.balance, pnl.totalRevenue);
                      return (
                        <tr key={r.code} onClick={() => onDrillAccount(r.id)} className="cursor-pointer transition hover:bg-slate-50">
                          <td className="py-2.5 font-code-mono font-bold text-slate-500">{r.code}</td>
                          <td className="py-2.5 font-semibold text-slate-800">
                            {r.name}
                            {r.nameKm && <span className="ml-2 text-[11px] font-normal text-slate-400">{r.nameKm}</span>}
                          </td>
                          <td className="py-2.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-100">
                                <div className="h-full rounded-full bg-rose-400" style={{ width: `${Math.min(100, share)}%` }} />
                              </div>
                              <span className="w-10 font-code-mono text-[11px] text-slate-500">{share}%</span>
                            </div>
                          </td>
                          <td className="py-2.5 text-right font-code-mono text-slate-800">{fmtMoney(-r.balance, true)}</td>
                        </tr>
                      );
                    })
                  )}
                  <tr className="border-t border-slate-300 bg-slate-50/70 font-extrabold text-slate-900">
                    <td className="py-2.5" />
                    <td className="py-2.5">{km ? 'ចំណាយប្រតិបត្តិការសរុប (Total Operating Expenses)' : 'Total Operating Expenses'}</td>
                    <td className="py-2.5 text-right font-code-mono text-[11px] text-slate-500">{pctOf(pnl.totalOperatingExpenses, pnl.totalRevenue)}%</td>
                    <td className="py-2.5 text-right font-code-mono">{fmtMoney(-pnl.totalOperatingExpenses, true)}</td>
                  </tr>

                  {/* PROFIT BEFORE TAX & TAX */}
                  <tr className="bg-slate-100/90 font-black text-slate-900">
                    <td className="py-3 pl-2" />
                    <td className="py-3 text-[13px]">{km ? 'ប្រាក់ចំណេញមុនពន្ធ (Profit Before Tax)' : 'Profit Before Tax (EBIT)'}</td>
                    <td className="py-3 text-right font-code-mono text-xs text-slate-600">{pctOf(pnl.profitBeforeTax, pnl.totalRevenue)}%</td>
                    <td className="py-3 pr-2 text-right font-code-mono text-[13px]">{fmtMoney(pnl.profitBeforeTax)}</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 font-code-mono text-slate-400">TAX</td>
                    <td className="py-2.5 text-slate-700">
                      <span className="font-semibold">
                        {km ? `ពន្ធលើប្រាក់ចំណូលប៉ាន់ស្មាន (${Math.round(pnl.taxOnProfitRate * 100)}%)` : `Estimated Tax on Profit (${Math.round(pnl.taxOnProfitRate * 100)}%)`}
                      </span>
                      <span className="ml-2 text-[11px] text-slate-400">
                        — {km ? 'ទូទាត់ប្រចាំឆ្នាំ (ប្រាក់រំដោះពន្ធ ១% ប្រចាំខែត្រូវបានកាត់កង)' : 'settled annually; monthly 1% prepayments count towards it'}
                      </span>
                    </td>
                    <td className="py-2.5 text-right font-code-mono text-[11px] text-slate-500">{pctOf(pnl.estimatedTaxOnProfit, pnl.totalRevenue)}%</td>
                    <td className="py-2.5 text-right font-code-mono text-slate-800">{fmtMoney(-pnl.estimatedTaxOnProfit, true)}</td>
                  </tr>
                </tbody>
              </table>

              {/* Bottom Line: Profit After Tax */}
              <div className={cx('mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl px-5 py-4', theme.bottomLine)}>
                <div>
                  <div className="text-sm font-black tracking-wide">
                    {km ? 'ប្រាក់ចំណេញសុទ្ធក្រោយពន្ធ (PROFIT AFTER TAX)' : 'PROFIT AFTER TAX (NET INCOME)'}
                  </div>
                  <div className="mt-0.5 text-[11px] opacity-75">
                    {pnl.netMarginPct}% {km ? 'អត្រាចំណេញសុទ្ធ' : 'net profit margin'} · {pnl.range}
                  </div>
                </div>
                <div
                  className={cx(
                    'font-code-mono text-2xl font-black',
                    docStyle === 'minimal' ? (pnl.profitAfterTax < 0 ? 'text-rose-700' : 'text-emerald-700') : pnl.profitAfterTax < 0 ? 'text-rose-300' : 'text-emerald-300',
                  )}
                >
                  {fmtMoney(pnl.profitAfterTax)}
                </div>
              </div>

              {/* Footer Verification & Sign-off */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-[11px] text-slate-500">
                <button
                  type="button"
                  onClick={onOpenClose}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-3 py-1.5 font-bold text-indigo-700 hover:bg-indigo-100"
                >
                  <Icon name="bolt" className="text-[15px]" />
                  {km ? 'ពិនិត្យថាតួលេខទាំងនេះពេញលេញ → បិទខែ' : 'Verify all entries are complete → Month-End Close'}
                </button>
                <div className="flex items-center gap-6 text-[11px] text-slate-400">
                  <span>Prepared by: ____________________</span>
                  <span>Approved by: ____________________</span>
                </div>
              </div>
            </div>
          </article>
        </div>
      )}

      {/* ═══════════════════════ 2. BALANCE SHEET ═══════════════════════ */}
      {reportTab === 'balance-sheet' && bs && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-[11px] font-bold uppercase text-indigo-600">{km ? 'ទ្រព្យសកម្មសរុប' : 'Total Assets'}</div>
              <div className="mt-1.5 font-code-mono text-2xl font-black text-slate-900">{fmtUsd(bs.totalAssets)}</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-[11px] font-bold uppercase text-amber-600">{km ? 'បំណុលសរុប' : 'Total Liabilities'}</div>
              <div className="mt-1.5 font-code-mono text-2xl font-black text-slate-900">{fmtUsd(bs.totalLiabilities)}</div>
            </div>
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase text-emerald-700">{km ? 'មូលធន & ចំណេញ' : 'Total Equity + Net Income'}</span>
                <StatusPill status={bs.isBalanced ? 'READY' : 'FAILED'} label={bs.isBalanced ? 'BALANCED' : 'CHECK'} />
              </div>
              <div className="mt-1.5 font-code-mono text-2xl font-black text-emerald-900">{fmtUsd(bs.totalEquity + bs.currentPeriodNetIncome)}</div>
            </div>
          </div>

          <article className={cx('overflow-hidden rounded-2xl', theme.paper, theme.font)}>
            <header className={cx('flex flex-wrap items-center justify-between gap-3 px-6 py-5', theme.headerBg)}>
              <div>
                <div className={cx('text-[11px] font-bold uppercase tracking-widest opacity-75', theme.headerSub)}>
                  {companyName} · {framework}
                </div>
                <h2 className={cx('mt-1 text-xl font-black', theme.headerTitle)}>
                  {km ? 'តារាងតុល្យការ (Balance Sheet)' : 'Balance Sheet (Statement of Financial Position)'}
                </h2>
              </div>
              <StatusPill status={bs.isBalanced ? 'READY' : 'FAILED'} label={bs.isBalanced ? 'ASSETS = L + E BALANCED' : 'UNBALANCED'} />
            </header>

            <div className="grid grid-cols-1 gap-8 p-6 text-xs lg:grid-cols-2">
              {/* Left: Assets */}
              <div className="flex flex-col justify-between">
                <div>
                  <div className={cx('mb-2 border-b-2 border-slate-200 pb-1.5 text-[11px] font-black uppercase tracking-wider', theme.sectionTitle)}>
                    {km ? 'ទ្រព្យសកម្ម (Assets)' : 'Assets'}
                  </div>
                  <div className="divide-y divide-slate-100">
                    {bs.assets.map((r) => (
                      <div key={r.code} onClick={() => onDrillAccount(r.id)} className="flex cursor-pointer items-center justify-between py-2 hover:bg-slate-50">
                        <div>
                          <span className="mr-2 font-code-mono font-bold text-slate-400">{r.code}</span>
                          <span className="font-semibold text-slate-800">{r.name}</span>
                        </div>
                        <span className="font-code-mono font-bold text-slate-900">{fmtMoney(r.balance)}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className={cx('mt-4 flex items-center justify-between rounded-xl px-4 py-3 text-sm font-black', theme.subtotalBg)}>
                  <span>{km ? 'ទ្រព្យសកម្មសរុប (TOTAL ASSETS)' : 'TOTAL ASSETS'}</span>
                  <span className="font-code-mono">{fmtMoney(bs.totalAssets)}</span>
                </div>
              </div>

              {/* Right: Liabilities & Equity */}
              <div className="flex flex-col justify-between">
                <div className="space-y-5">
                  <div>
                    <div className="mb-2 border-b-2 border-slate-200 pb-1.5 text-[11px] font-black uppercase tracking-wider text-amber-700">
                      {km ? 'បំណុល (Liabilities)' : 'Liabilities'}
                    </div>
                    <div className="divide-y divide-slate-100">
                      {bs.liabilities.length === 0 ? (
                        <div className="py-2 text-slate-400 italic">No liabilities recorded.</div>
                      ) : (
                        bs.liabilities.map((r) => (
                          <div key={r.code} onClick={() => onDrillAccount(r.id)} className="flex cursor-pointer items-center justify-between py-2 hover:bg-slate-50">
                            <div>
                              <span className="mr-2 font-code-mono font-bold text-slate-400">{r.code}</span>
                              <span className="font-semibold text-slate-800">{r.name}</span>
                            </div>
                            <span className="font-code-mono font-bold text-slate-900">{fmtMoney(r.balance)}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="mb-2 border-b-2 border-slate-200 pb-1.5 text-[11px] font-black uppercase tracking-wider text-emerald-700">
                      {km ? 'មូលធន (Equity)' : 'Equity'}
                    </div>
                    <div className="divide-y divide-slate-100">
                      {bs.equity.map((r) => (
                        <div key={r.code} onClick={() => onDrillAccount(r.id)} className="flex cursor-pointer items-center justify-between py-2 hover:bg-slate-50">
                          <div>
                            <span className="mr-2 font-code-mono font-bold text-slate-400">{r.code}</span>
                            <span className="font-semibold text-slate-800">{r.name}</span>
                          </div>
                          <span className="font-code-mono font-bold text-slate-900">{fmtMoney(r.balance)}</span>
                        </div>
                      ))}
                      <div className="flex items-center justify-between py-2">
                        <span className="font-semibold text-emerald-800">{km ? 'ចំណេញសុទ្ធក្នុងគ្រាបច្ចុប្បន្ន' : 'Current Period Net Income'}</span>
                        <span className="font-code-mono font-bold text-emerald-800">{fmtMoney(bs.currentPeriodNetIncome)}</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className={cx('mt-4 flex items-center justify-between rounded-xl px-4 py-3 text-sm font-black', theme.bottomLine)}>
                  <span>{km ? 'បំណុល & មូលធនសរុប' : 'TOTAL LIABILITIES & EQUITY'}</span>
                  <span className="font-code-mono">{fmtMoney(bs.totalLiabilitiesAndEquity)}</span>
                </div>
              </div>
            </div>
          </article>
        </div>
      )}

      {/* ═══════════════════════ 3. TRIAL BALANCE ═══════════════════════ */}
      {reportTab === 'trial-balance' && tb && (
        <article className={cx('overflow-hidden rounded-2xl', theme.paper, theme.font)}>
          <header className={cx('flex flex-wrap items-center justify-between gap-3 px-6 py-4', theme.headerBg)}>
            <div>
              <div className={cx('text-[11px] font-bold uppercase tracking-widest opacity-75', theme.headerSub)}>{companyName}</div>
              <h2 className={cx('mt-0.5 text-lg font-black', theme.headerTitle)}>{km ? 'តារាងសាកល្បង (Trial Balance)' : 'Trial Balance'}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={tbSearch}
                onChange={(e) => setTbSearch(e.target.value)}
                placeholder={km ? 'ស្វែងរកគណនី…' : 'Filter account…'}
                className="h-8 w-44 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none"
              />
              <select
                value={tbTypeFilter}
                onChange={(e) => setTbTypeFilter(e.target.value)}
                className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700"
              >
                <option value="ALL">All Types</option>
                <option value="ASSET">Asset</option>
                <option value="LIABILITY">Liability</option>
                <option value="EQUITY">Equity</option>
                <option value="REVENUE">Revenue</option>
                <option value="EXPENSE">Expense</option>
              </select>
              <StatusPill status={tb.isBalanced ? 'READY' : 'FAILED'} label={tb.isBalanced ? 'DEBITS = CREDITS' : 'OUT OF BALANCE'} />
            </div>
          </header>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-5 py-3">Code</th>
                  <th className="px-3 py-3">Account</th>
                  <th className="px-3 py-3">Type</th>
                  <th className="px-3 py-3 text-right">Total Debit</th>
                  <th className="px-3 py-3 text-right">Total Credit</th>
                  <th className="px-5 py-3 text-right">Net Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTbRows.map((r) => (
                  <tr key={r.code} onClick={() => onDrillAccount(r.id)} className="cursor-pointer hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-code-mono font-bold text-indigo-700">{r.code}</td>
                    <td className="px-3 py-2.5 font-semibold text-slate-800">{r.name}</td>
                    <td className="px-3 py-2.5">
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">{r.accountType}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right font-code-mono text-slate-700">{fmtUsd(r.totalDebit)}</td>
                    <td className="px-3 py-2.5 text-right font-code-mono text-slate-700">{fmtUsd(r.totalCredit)}</td>
                    <td className="px-5 py-2.5 text-right font-code-mono font-bold text-slate-900">{fmtUsd(r.balance)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className={cx('font-black', theme.bottomLine)}>
                  <td colSpan={3} className="px-5 py-3.5 text-xs uppercase tracking-wide">
                    {km ? 'សរុប (TOTAL)' : 'TOTAL TRIAL BALANCE'} ({filteredTbRows.length} accounts)
                  </td>
                  <td className="px-3 py-3.5 text-right font-code-mono">{fmtUsd(tb.totalDebits)}</td>
                  <td className="px-3 py-3.5 text-right font-code-mono">{fmtUsd(tb.totalCredits)}</td>
                  <td className="px-5 py-3.5 text-right font-code-mono">{tb.isBalanced ? '✓ $0.00 diff' : fmtUsd(tb.totalDebits - tb.totalCredits)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </article>
      )}

      {/* ═══════════════════════ 4. CASH FLOW ═══════════════════════ */}
      {reportTab === 'cash-flow' && cf && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-emerald-700">{km ? 'លំហូរសាច់ប្រាក់ចូល' : 'Total Cash Inflows'}</span>
                <Icon name="arrow_downward" className="text-[18px] text-emerald-600" />
              </div>
              <div className="mt-2 font-code-mono text-3xl font-black text-emerald-900">{fmtUsd(cf.totalInflows)}</div>
            </div>

            <div className="rounded-2xl border border-rose-200 bg-gradient-to-br from-rose-50 to-white p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-rose-700">{km ? 'លំហូរសាច់ប្រាក់ចេញ' : 'Total Cash Outflows'}</span>
                <Icon name="arrow_upward" className="text-[18px] text-rose-600" />
              </div>
              <div className="mt-2 font-code-mono text-3xl font-black text-rose-900">{fmtUsd(cf.totalOutflows)}</div>
            </div>

            <div className="rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50 to-white p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-indigo-700">{km ? 'សមតុល្យសាច់ប្រាក់សុទ្ធ' : 'Net Cash Balance'}</span>
                <Icon name="account_balance_wallet" className="text-[18px] text-indigo-600" />
              </div>
              <div className="mt-2 font-code-mono text-3xl font-black text-indigo-900">{fmtUsd(cf.netCashBalance)}</div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-2 flex items-center justify-between text-xs font-bold text-slate-700">
              <span>{km ? 'សមាមាត្រសាច់ប្រាក់ចូល ធៀបនឹងចេញ' : 'Cash Inflow vs Outflow Ratio'}</span>
              <span className="font-code-mono">
                {cf.totalInflows + cf.totalOutflows > 0
                  ? `${Math.round((cf.totalInflows / (cf.totalInflows + cf.totalOutflows)) * 100)}% In / ${Math.round((cf.totalOutflows / (cf.totalInflows + cf.totalOutflows)) * 100)}% Out`
                  : 'No cash movement yet'}
              </span>
            </div>
            <div className="flex h-4 w-full overflow-hidden rounded-full bg-slate-100">
              {cf.totalInflows + cf.totalOutflows > 0 && (
                <>
                  <div className="bg-emerald-500" style={{ width: `${(cf.totalInflows / (cf.totalInflows + cf.totalOutflows)) * 100}%` }} />
                  <div className="bg-rose-400" style={{ width: `${(cf.totalOutflows / (cf.totalInflows + cf.totalOutflows)) * 100}%` }} />
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
