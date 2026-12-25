import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { CHECK_TIPS, MonthEndGuideModal, NextStepBanner } from './monthEndGuide';

// ───────────────────────── Types (mirror apps/api/src/lib/monthEndClose.ts) ─────────────────────────

type CheckStatus = 'PASS' | 'WARN' | 'FAIL';
type Step = 'SALES' | 'RECEIVABLES' | 'PURCHASES' | 'INVENTORY' | 'PAYROLL' | 'TUITION' | 'LEDGER' | 'TAX' | 'CLOSE';

interface CheckItem {
  id: string;
  label: string;
  detail?: string;
  amount?: number;
  link?: string;
  fixable?: boolean;
}
interface Check {
  code: string;
  step: Step;
  title: string;
  titleKm: string;
  status: CheckStatus;
  summary: string;
  summaryKm: string;
  blocking: boolean;
  fix: 'AUTO' | 'REVIEW' | null;
  fixLabel?: string;
  items: CheckItem[];
  dismissedCount?: number;
}
interface PnlSummary {
  totalRevenue: number;
  totalCogs: number;
  grossProfit: number;
  totalOperatingExpenses: number;
  profitBeforeTax: number;
  estimatedTaxOnProfit: number;
  profitAfterTax: number;
  grossMarginPct: number;
  netMarginPct: number;
}
interface MonthEndState {
  period: { id: string; periodKey: string; status: string; ended: boolean; isCurrent: boolean; closedAt: string | null; closedByName: string | null };
  health: { score: number; grade: 'A' | 'B' | 'C' | 'D'; gradeLabel: string; gradeLabelKm: string; blockers: number };
  checks: Check[];
  pnl: PnlSummary;
  previous: PnlSummary & { periodKey: string };
  tax: {
    grossSalesUsd: number;
    outputVatUsd: number;
    inputVatUsd: number;
    netVatPayableUsd: number;
    prepaymentToiUsd: number;
    tosPayableUsd: number;
    whtPayableUsd: number;
    estimatedTotalTaxUsd: number;
    estimatedTotalTaxKhr: number;
    nbcExchangeRate: number;
    dueDate: string;
    returnId: string | null;
    returnStatus: string | null;
    paymentStatus: string | null;
    returnTotalUsd: number | null;
    officialFilingRef: string | null;
    officialPaymentRef: string | null;
    officialPaidAt: string | null;
  };
}
interface RunResult {
  actions: { code: string; title: string; result: 'DONE' | 'PARTIAL' | 'FAILED' | 'NOTHING_TO_DO'; messages: string[] }[];
  locked: boolean;
  lockSkippedReason: string | null;
  scoreBefore: number;
  state: MonthEndState;
}

const STEPS: { key: Step; icon: string; en: string; km: string }[] = [
  { key: 'SALES', icon: 'point_of_sale', en: 'Sales & invoices', km: 'ការលក់ និងវិក្កយបត្រ' },
  { key: 'RECEIVABLES', icon: 'payments', en: 'Collections & bank', km: 'ការប្រមូលប្រាក់ និងធនាគារ' },
  { key: 'PURCHASES', icon: 'receipt_long', en: 'Purchases & expenses', km: 'ការទិញ និងចំណាយ' },
  { key: 'INVENTORY', icon: 'inventory_2', en: 'Inventory', km: 'ស្តុកទំនិញ' },
  { key: 'PAYROLL', icon: 'badge', en: 'Payroll', km: 'ប្រាក់បៀវត្សរ៍' },
  { key: 'TUITION', icon: 'school', en: 'Tuition', km: 'ថ្លៃសិក្សា' },
  { key: 'LEDGER', icon: 'balance', en: 'Books check', km: 'ពិនិត្យបញ្ជី' },
  { key: 'TAX', icon: 'account_balance', en: 'Tax (GDT)', km: 'ពន្ធ (អពដ)' },
  { key: 'CLOSE', icon: 'lock', en: 'Close & lock', km: 'បិទ និងចាក់សោ' },
];

const STATUS_STYLE: Record<CheckStatus, { icon: string; cls: string; ring: string }> = {
  PASS: { icon: 'check_circle', cls: 'text-emerald-600', ring: 'bg-emerald-50 ring-emerald-200' },
  WARN: { icon: 'error', cls: 'text-amber-600', ring: 'bg-amber-50 ring-amber-200' },
  FAIL: { icon: 'cancel', cls: 'text-rose-600', ring: 'bg-rose-50 ring-rose-200' },
};

const GRADE_STYLE: Record<string, string> = {
  A: 'from-emerald-500 to-teal-500',
  B: 'from-sky-500 to-blue-600',
  C: 'from-amber-500 to-orange-500',
  D: 'from-rose-500 to-red-600',
};

const usd = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function defaultPeriod() {
  // After the 10th, people are usually closing last month; before that the current month is still busy.
  const d = new Date();
  const back = d.getDate() <= 25 ? 1 : 0;
  const p = new Date(d.getFullYear(), d.getMonth() - back, 1);
  return `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, '0')}`;
}

function Delta({ now, before, km }: { now: number; before: number; km: boolean }) {
  if (!before && !now) return null;
  if (!before) return <span className="text-[11px] font-semibold text-slate-500">{km ? 'ថ្មី' : 'new'}</span>;
  const pct = Math.round(((now - before) / Math.abs(before)) * 100);
  const up = pct >= 0;
  return (
    <span className={cx('inline-flex items-center text-[11px] font-bold', up ? 'text-emerald-600' : 'text-rose-600')}>
      <Icon name={up ? 'arrow_upward' : 'arrow_downward'} className="text-[13px]" />
      {Math.abs(pct)}% {km ? 'ធៀបខែមុន' : 'vs last month'}
    </span>
  );
}

// ───────────────────────── Panel ─────────────────────────

export function MonthEndClosePanel({ km }: { km: boolean }) {
  const qc = useQueryClient();
  const company = useActiveCompany();
  const isAdmin = company?.myRole === 'OWNER' || company?.myRole === 'ADMIN';
  const [params, setParams] = useSearchParams();
  const urlPeriod = params.get('period');
  const [periodKey, setPeriodKeyState] = useState(() => (urlPeriod && /^\d{4}-\d{2}$/.test(urlPeriod) ? urlPeriod : defaultPeriod()));
  // Notifications link here with ?period=YYYY-MM — follow it even when the page is already open.
  useEffect(() => {
    if (urlPeriod && /^\d{4}-\d{2}$/.test(urlPeriod)) setPeriodKeyState(urlPeriod);
  }, [urlPeriod]);
  const setPeriodKey = (p: string) => {
    setPeriodKeyState(p);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('period', p);
      return next;
    }, { replace: true });
  };
  const [guideOpen, setGuideOpen] = useState(() => {
    try {
      return !localStorage.getItem('nexora.monthEndGuideSeen');
    } catch {
      return false;
    }
  });
  const closeGuide = () => {
    setGuideOpen(false);
    try {
      localStorage.setItem('nexora.monthEndGuideSeen', '1');
    } catch {
      /* private mode */
    }
  };
  const [runResult, setRunResult] = useState<RunResult | null>(null);
  const [confirm, setConfirm] = useState<{ check: Check; item?: CheckItem } | null>(null);
  const [dismiss, setDismiss] = useState<{ check: Check; item: CheckItem } | null>(null);
  const [dismissReason, setDismissReason] = useState('');
  const [payOpen, setPayOpen] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [openSteps, setOpenSteps] = useState<Record<string, boolean>>({});

  const stateQ = useQuery({
    queryKey: ['accounting', 'close', company?.id, periodKey],
    queryFn: () => api<MonthEndState>(`/accounting/close/${periodKey}`),
    enabled: !!company?.id,
  });
  const s = stateQ.data;

  const setState = (next: MonthEndState) => {
    qc.setQueryData(['accounting', 'close', company?.id, periodKey], next);
    void qc.invalidateQueries({ queryKey: ['accounting'], predicate: (q) => q.queryKey[1] !== 'close' });
  };

  const runM = useMutation({
    mutationFn: () => api<RunResult>(`/accounting/close/${periodKey}/run`, { method: 'POST', body: {} }),
    onSuccess: (r) => {
      setState(r.state);
      setRunResult(r);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const fixM = useMutation({
    mutationFn: (v: { code: string; itemId?: string }) => api<{ messages: string[]; state: MonthEndState }>(`/accounting/close/${periodKey}/fix`, { method: 'POST', body: v }),
    onSuccess: (r) => {
      setState(r.state);
      setConfirm(null);
      toast.success(r.messages.join(' · ') || (km ? 'បានកែ' : 'Fixed'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const dismissM = useMutation({
    mutationFn: (v: { code: string; itemId: string; reason: string }) => api<MonthEndState>(`/accounting/close/${periodKey}/dismiss`, { method: 'POST', body: v }),
    onSuccess: (r) => {
      setState(r);
      setDismiss(null);
      setDismissReason('');
      toast.info(km ? 'បានកត់ត្រាការពិនិត្យ' : 'Marked as reviewed');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const byStep = useMemo(() => {
    const m = new Map<Step, Check[]>();
    for (const c of s?.checks ?? []) m.set(c.step, [...(m.get(c.step) ?? []), c]);
    return m;
  }, [s]);

  const counts = useMemo(() => {
    const c = { PASS: 0, WARN: 0, FAIL: 0 };
    for (const x of s?.checks ?? []) c[x.status] += 1;
    return c;
  }, [s]);

  const closed = s?.period.status === 'CLOSED' || s?.period.status === 'LOCKED';

  const onFix = (check: Check, item?: CheckItem) => {
    if (check.code === 'TAX_PAYMENT') return setPayOpen(true);
    if (check.fix === 'REVIEW') return setConfirm({ check, item });
    fixM.mutate({ code: check.code, itemId: item?.id });
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-surface-container-lowest p-3 shadow-sm ring-1 ring-outline-variant/15">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs font-bold text-on-surface-variant" htmlFor="mec-period">
            {km ? 'ខែ' : 'Month'}
          </label>
          <input
            id="mec-period"
            type="month"
            value={periodKey}
            onChange={(e) => e.target.value && setPeriodKey(e.target.value)}
            className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold"
          />
          {s && (
            <span className={cx('rounded-full px-2.5 py-1 text-[11px] font-bold', closed ? 'bg-slate-800 text-white' : s.period.ended ? 'bg-amber-100 text-amber-800' : 'bg-sky-100 text-sky-800')}>
              {closed ? (km ? 'បានបិទ' : 'Closed') : s.period.ended ? (km ? 'រង់ចាំបិទ' : 'Ready to close') : km ? 'កំពុងដំណើរការ' : 'In progress'}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Icon name="menu_book" className="text-[18px]" /> {km ? 'មគ្គុទ្ទេសក៍ A→Z' : 'A→Z guide'}
          </button>
          <button
            type="button"
            disabled={!s}
            onClick={() => s && void printReportPack(s, company?.name ?? 'Company', km)}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Icon name="print" className="text-[18px]" /> {km ? 'បោះពុម្ពរបាយការណ៍ខែ' : 'Print month report pack'}
          </button>
          {isAdmin && (
            <button
              type="button"
              disabled={!s || closed || runM.isPending}
              onClick={() => runM.mutate()}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 text-sm font-bold text-white shadow-md hover:from-blue-700 hover:to-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Icon name={runM.isPending ? 'progress_activity' : 'bolt'} className={cx('text-[18px]', runM.isPending && 'animate-spin')} />
              {runM.isPending ? (km ? 'កំពុងដំណើរការ…' : 'Working…') : km ? 'បិទខែ (ចុចម្តង)' : 'Close the month'}
            </button>
          )}
        </div>
      </div>

      {s && <NextStepBanner s={s} km={km} isAdmin={isAdmin} onGuide={() => setGuideOpen(true)} />}

      {stateQ.isLoading && <Skeleton className="h-64 w-full rounded-3xl" />}
      {stateQ.isError && <div className="rounded-2xl bg-rose-50 p-4 text-sm text-rose-800">{errorMessage(stateQ.error)}</div>}

      {s && (
        <>
          {/* Health + numbers */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[320px_1fr]">
            <div className={cx('relative overflow-hidden rounded-3xl bg-gradient-to-br p-5 text-white shadow-md', GRADE_STYLE[s.health.grade])}>
              <div className="text-[11px] font-bold uppercase tracking-wider text-white/80">{km ? 'ពិន្ទុសុខភាពបញ្ជី' : 'Books health score'}</div>
              <div className="mt-2 flex items-end gap-3">
                <div className="text-6xl font-black leading-none">{s.health.score}</div>
                <div className="pb-1 text-lg font-bold text-white/90">/ 100</div>
                <div className="ml-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-white/20 text-3xl font-black">{s.health.grade}</div>
              </div>
              <p className="mt-3 text-sm font-semibold leading-snug">{km ? s.health.gradeLabelKm : s.health.gradeLabel}</p>
              <div className="mt-4 flex gap-3 text-xs font-bold">
                <span className="rounded-full bg-white/20 px-2.5 py-1">✓ {counts.PASS}</span>
                <span className="rounded-full bg-white/20 px-2.5 py-1">! {counts.WARN}</span>
                <span className="rounded-full bg-white/20 px-2.5 py-1">✕ {counts.FAIL}</span>
              </div>
              {s.health.blockers > 0 && (
                <p className="mt-3 rounded-xl bg-black/15 px-3 py-2 text-xs font-semibold">
                  {km ? `មានបញ្ហាធំ ${s.health.blockers} ដែលរារាំងការបិទខែ` : `${s.health.blockers} blocking issue(s) — the month can't be locked until they're fixed.`}
                </p>
              )}
            </div>

            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-black">{km ? `លទ្ធផលខែ ${periodKey}` : `Your month in numbers — ${periodKey}`}</h3>
                <Link to="/app/accounting/reports" className="text-xs font-bold text-primary hover:underline">
                  {km ? 'មើលរបាយការណ៍ពេញ' : 'Full statements'} →
                </Link>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                {(
                  [
                    ['Revenue', 'ចំណូល', s.pnl.totalRevenue, s.previous.totalRevenue, null],
                    ['Gross profit', 'ប្រាក់ចំណេញដុល', s.pnl.grossProfit, s.previous.grossProfit, `${s.pnl.grossMarginPct}%`],
                    ['Profit after tax', 'ប្រាក់ចំណេញក្រោយពន្ធ', s.pnl.profitAfterTax, s.previous.profitAfterTax, `${s.pnl.netMarginPct}%`],
                    ['Tax to pay GDT', 'ពន្ធត្រូវបង់', s.tax.estimatedTotalTaxUsd, null, `${km ? 'មុន' : 'by'} ${s.tax.dueDate.slice(0, 10)}`],
                  ] as [string, string, number, number | null, string | null][]
                ).map(([en, kmL, v, prev, sub]) => (
                  <div key={en} className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-100">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{km ? kmL : en}</div>
                    <div className={cx('mt-1 text-xl font-black', v < 0 ? 'text-rose-600' : 'text-slate-900')}>{usd(v)}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                      {sub && <span>{sub}</span>}
                      {prev !== null && <Delta now={v} before={prev} km={km} />}
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-4 grid grid-cols-1 gap-2 text-xs md:grid-cols-2">
                <div className="rounded-2xl border border-slate-100 p-3">
                  <div className="mb-1.5 font-bold text-slate-700">{km ? 'ចំណេញខាត' : 'Profit & loss'}</div>
                  {(
                    [
                      [km ? 'ចំណូល' : 'Revenue', s.pnl.totalRevenue],
                      [km ? 'ថ្លៃដើមទំនិញលក់' : 'Cost of goods sold', -s.pnl.totalCogs],
                      [km ? 'ចំណាយប្រតិបត្តិការ' : 'Operating expenses', -s.pnl.totalOperatingExpenses],
                      [km ? 'ប្រាក់ចំណេញមុនពន្ធ' : 'Profit before tax', s.pnl.profitBeforeTax],
                      [km ? 'ពន្ធលើប្រាក់ចំណេញប៉ាន់ស្មាន (20%)' : 'Est. Tax on Profit (20%)', -s.pnl.estimatedTaxOnProfit],
                    ] as [string, number][]
                  ).map(([l, v]) => (
                    <div key={l} className="flex justify-between py-0.5">
                      <span className="text-slate-600">{l}</span>
                      <span className="font-code-mono">{usd(v)}</span>
                    </div>
                  ))}
                  <div className="mt-1 flex justify-between border-t pt-1 font-black">
                    <span>{km ? 'ប្រាក់ចំណេញក្រោយពន្ធ' : 'Profit after tax'}</span>
                    <span className="font-code-mono">{usd(s.pnl.profitAfterTax)}</span>
                  </div>
                </div>
                <div className="rounded-2xl border border-slate-100 p-3">
                  <div className="mb-1.5 font-bold text-slate-700">{km ? 'ពន្ធប្រចាំខែ (ពីបញ្ជី)' : 'Monthly tax (from the books)'}</div>
                  {(
                    [
                      [km ? 'អាករលើតម្លៃបន្ថែមធាតុចេញ (លក់)' : 'Output VAT (sales)', s.tax.outputVatUsd],
                      [km ? 'អាករលើតម្លៃបន្ថែមធាតុចូល (ទិញ)' : 'Input VAT (purchases)', -s.tax.inputVatUsd],
                      [km ? 'ប្រាក់រំដោះពន្ធលើប្រាក់ចំណេញ (1%)' : 'Prepayment of Tax on Profit (1%)', s.tax.prepaymentToiUsd],
                      [km ? 'ពន្ធលើប្រាក់បៀវត្សរ៍' : 'Tax on Salary', s.tax.tosPayableUsd],
                    ] as [string, number][]
                  ).map(([l, v]) => (
                    <div key={l} className="flex justify-between py-0.5">
                      <span className="text-slate-600">{l}</span>
                      <span className="font-code-mono">{usd(v)}</span>
                    </div>
                  ))}
                  <div className="mt-1 flex justify-between border-t pt-1 font-black">
                    <span>{km ? 'សរុបត្រូវបង់' : 'Total to pay'}</span>
                    <span className="font-code-mono">
                      {usd(s.tax.estimatedTotalTaxUsd)} · ៛{s.tax.estimatedTotalTaxKhr.toLocaleString()}
                    </span>
                  </div>
                  {s.tax.paymentStatus === 'PAID' && (
                    <div className="mt-2 rounded-lg bg-emerald-50 px-2 py-1 font-semibold text-emerald-800">
                      {km ? 'បានបង់' : 'Paid'} {s.tax.officialPaidAt?.slice(0, 10)} · {s.tax.officialPaymentRef}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* A → Z collapsible step boxes */}
          <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm">
            {(() => {
              const visibleSteps = STEPS.filter((st) => byStep.has(st.key));
              const isStepOpen = (key: string, worst: CheckStatus) => openSteps[key] ?? worst !== 'PASS';
              const anyClosed = visibleSteps.some((st) => {
                const checks = byStep.get(st.key)!;
                const worst: CheckStatus = checks.some((c) => c.status === 'FAIL') ? 'FAIL' : checks.some((c) => c.status === 'WARN') ? 'WARN' : 'PASS';
                return !isStepOpen(st.key, worst);
              });
              const toggleAllSteps = () => {
                const next: Record<string, boolean> = {};
                for (const st of visibleSteps) next[st.key] = anyClosed;
                setOpenSteps(next);
              };
              return (
                <>
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">{km ? 'ជំហាន A → Z' : 'From sale to tax payment — step by step'}</h3>
                    <button
                      type="button"
                      onClick={toggleAllSteps}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Icon name={anyClosed ? 'unfold_more' : 'unfold_less'} className="text-[16px]" />
                      {anyClosed ? (km ? 'បើកទាំងអស់' : 'Expand all') : km ? 'បិទទាំងអស់' : 'Collapse all'}
                    </button>
                  </div>
                  <ol className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
                    {visibleSteps.map((st, idx) => {
                      const checks = byStep.get(st.key)!;
                      const passCount = checks.filter((c) => c.status === 'PASS').length;
                      const worst: CheckStatus = checks.some((c) => c.status === 'FAIL') ? 'FAIL' : checks.some((c) => c.status === 'WARN') ? 'WARN' : 'PASS';
                      const stepOpen = isStepOpen(st.key, worst);
                      return (
                        <li
                          key={st.key}
                          className={cx(
                            'overflow-hidden rounded-2xl border bg-white transition-all',
                            worst === 'FAIL'
                              ? 'border-rose-200/90'
                              : worst === 'WARN'
                                ? 'border-amber-200/90'
                                : 'border-slate-200/80 hover:border-slate-300',
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => setOpenSteps((prev) => ({ ...prev, [st.key]: !stepOpen }))}
                            aria-expanded={stepOpen}
                            className={cx(
                              'flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50/80',
                              stepOpen && 'border-b border-slate-100 bg-slate-50/50',
                            )}
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <span className={cx('flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-black ring-1', STATUS_STYLE[worst].ring, STATUS_STYLE[worst].cls)}>
                                {idx + 1}
                              </span>
                              <Icon name={st.icon} className="shrink-0 text-[18px] text-slate-500" />
                              <span className="truncate text-[13.5px] font-bold text-slate-900">{km ? st.km : st.en}</span>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <span
                                className={cx(
                                  'rounded-full px-2 py-0.5 font-code-mono text-[10.5px] font-bold',
                                  worst === 'PASS'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : worst === 'WARN'
                                      ? 'bg-amber-50 text-amber-800'
                                      : 'bg-rose-50 text-rose-700',
                                )}
                              >
                                {passCount}/{checks.length} {worst === 'PASS' ? '✓' : worst}
                              </span>
                              <Icon
                                name="expand_more"
                                className={cx('text-[18px] text-slate-400 transition-transform duration-150', stepOpen && 'rotate-180 text-slate-700')}
                              />
                            </div>
                          </button>
                          {stepOpen && (
                            <ul className="divide-y divide-slate-100">
                              {checks.map((c) => {
                                const showFix = isAdmin && !closed && c.status !== 'PASS' && c.fix && (c.fix === 'AUTO' || c.code === 'TAX_PAYMENT' || c.code === 'INVENTORY_GL_GAP');
                                const expanded = open[c.code] ?? c.status === 'FAIL';
                                return (
                                  <li key={c.code} className="px-4 py-3">
                                    <div className="flex items-start gap-2.5">
                                      <Icon name={STATUS_STYLE[c.status].icon} className={cx('mt-0.5 shrink-0 text-[19px]', STATUS_STYLE[c.status].cls)} />
                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <span className="text-[12.5px] font-semibold text-slate-900">{km ? c.titleKm : c.title}</span>
                                          {c.blocking && c.status === 'FAIL' && (
                                            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-700">{km ? 'រារាំង' : 'Blocking'}</span>
                                          )}
                                          {c.dismissedCount ? (
                                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                                              {c.dismissedCount} {km ? 'បានទទួលយក' : 'accepted'}
                                            </span>
                                          ) : null}
                                        </div>
                                        <p className="mt-0.5 text-[11.5px] text-slate-500">{km ? c.summaryKm : c.summary}</p>
                                        {c.status !== 'PASS' && CHECK_TIPS[c.code] && (
                                          <p className="mt-1 flex items-start gap-1 rounded-lg bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
                                            <Icon name="lightbulb" className="mt-px text-[13px]" />
                                            <span>{km ? CHECK_TIPS[c.code].km : CHECK_TIPS[c.code].en}</span>
                                          </p>
                                        )}
                                        {c.items.length > 0 && (
                                          <button type="button" onClick={() => setOpen((o) => ({ ...o, [c.code]: !expanded }))} className="mt-1 text-[11px] font-bold text-primary">
                                            {expanded ? (km ? 'លាក់' : 'Hide') : km ? `មើល ${c.items.length}` : `Show ${c.items.length}`}
                                          </button>
                                        )}
                                        {expanded && c.items.length > 0 && (
                                          <ul className="mt-2 space-y-1.5">
                                            {c.items.map((it) => (
                                              <li key={it.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                                                <div className="min-w-0 flex-1">
                                                  <div className="font-semibold text-slate-800">{it.link ? <Link to={it.link} className="hover:underline">{it.label}</Link> : it.label}</div>
                                                  {it.detail && <div className="text-slate-500">{it.detail}</div>}
                                                </div>
                                                {it.amount !== undefined && <span className={cx('font-code-mono font-bold', it.amount < 0 ? 'text-rose-600' : 'text-slate-800')}>{usd(it.amount)}</span>}
                                                {isAdmin && !closed && c.code === 'PAYROLL_NOT_POSTED' && it.fixable && (
                                                  <button type="button" onClick={() => onFix(c, it)} className="h-7 rounded-lg bg-blue-600 px-2.5 text-[11px] font-bold text-white hover:bg-blue-700">
                                                    {km ? 'កត់ត្រាឡើងវិញ' : 'Re-post'}
                                                  </button>
                                                )}
                                                {isAdmin && !closed && c.status !== 'PASS' && ['PAYROLL_NOT_POSTED', 'SALES_BELOW_COST', 'INVENTORY_GL_GAP', 'AR_OVERDUE', 'ODD_BALANCES', 'INVENTORY_MISSING_COST'].includes(c.code) && (
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      setDismiss({ check: c, item: it });
                                                      setDismissReason('');
                                                    }}
                                                    className="h-7 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-100"
                                                  >
                                                    {km ? 'ទទួលយក' : 'Accept as is'}
                                                  </button>
                                                )}
                                              </li>
                                            ))}
                                          </ul>
                                        )}
                                      </div>
                                      {showFix && (
                                        <button
                                          type="button"
                                          disabled={fixM.isPending}
                                          onClick={() => onFix(c, c.code === 'INVENTORY_GL_GAP' ? c.items[0] : undefined)}
                                          className={cx(
                                            'h-8 shrink-0 rounded-lg px-3 text-[12px] font-bold disabled:opacity-50',
                                            c.fix === 'AUTO' ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-amber-500 text-white hover:bg-amber-700',
                                          )}
                                        >
                                          {c.fixLabel ?? (km ? 'កែ' : 'Fix')}
                                        </button>
                                      )}
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </>
              );
            })()}
          </div>
        </>
      )}

      {/* Run result */}
      <Modal open={!!runResult} onClose={() => setRunResult(null)} title={km ? 'លទ្ធផលបិទខែ' : `Month-end run — ${periodKey}`} wide>
        {runResult && (
          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-3 rounded-2xl bg-slate-50 p-3">
              <span className="text-xs font-bold text-slate-500">{km ? 'ពិន្ទុ' : 'Health score'}</span>
              <span className="text-lg font-black text-slate-400">{runResult.scoreBefore}</span>
              <Icon name="arrow_forward" className="text-slate-400" />
              <span className="text-2xl font-black text-slate-900">{runResult.state.health.score}</span>
              <span className="ml-auto text-xs font-semibold text-slate-600">
                {runResult.locked ? (km ? 'ខែត្រូវបានចាក់សោ ✓' : 'Month locked ✓') : `${km ? 'មិនទាន់ចាក់សោ' : 'Not locked'}: ${runResult.lockSkippedReason ?? ''}`}
              </span>
            </div>
            <ul className="space-y-2">
              {runResult.actions.map((a) => (
                <li key={a.code} className="rounded-xl border border-slate-100 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <Icon
                      name={a.result === 'DONE' ? 'check_circle' : a.result === 'NOTHING_TO_DO' ? 'remove_done' : 'error'}
                      className={cx('text-[18px]', a.result === 'DONE' ? 'text-emerald-600' : a.result === 'NOTHING_TO_DO' ? 'text-slate-400' : 'text-rose-600')}
                    />
                    <span className="font-semibold">{a.title}</span>
                    <span className="ml-auto text-[11px] font-bold text-slate-500">{a.result === 'NOTHING_TO_DO' ? (km ? 'រួចរាល់ហើយ' : 'already fine') : a.result.toLowerCase()}</span>
                  </div>
                  {a.messages.length > 0 && <ul className="mt-1 list-disc pl-8 text-xs text-slate-600">{a.messages.map((m, i) => <li key={i}>{m}</li>)}</ul>}
                </li>
              ))}
            </ul>
            {runResult.state.checks.some((c) => c.status !== 'PASS' && c.fix === 'REVIEW' && c.code !== 'TAX_PAYMENT') && (
              <p className="rounded-xl bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                {km
                  ? 'ធាតុខ្លះត្រូវការការពិនិត្យរបស់អ្នក (ប៉ះពាល់ប្រាក់ដែលបានកត់ត្រារួច)។ សូមមើលប៊ូតុងពណ៌លឿងខាងក្រោម។'
                  : 'Some items need your review because they change money already in the books — look for the amber buttons below.'}
              </p>
            )}
            {runResult.state.tax.paymentStatus !== 'PAID' && runResult.state.tax.estimatedTotalTaxUsd > 0 && (
              <p className="rounded-xl bg-blue-50 p-3 text-xs font-semibold text-blue-900">
                {km
                  ? `ជំហានចុងក្រោយ៖ ដាក់លិខិតប្រកាស និងបង់ពន្ធ ${usd(runResult.state.tax.estimatedTotalTaxUsd)} នៅ tax.gov.kh មុន ${runResult.state.tax.dueDate.slice(0, 10)} រួចចុច “កត់ត្រាការបង់ពន្ធ”។`
                  : `Last step: file and pay ${usd(runResult.state.tax.estimatedTotalTaxUsd)} on tax.gov.kh by ${runResult.state.tax.dueDate.slice(0, 10)}, then press “Record tax payment”.`}
              </p>
            )}
          </div>
        )}
      </Modal>

      {/* Review-fix confirmation */}
      <Modal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={km ? 'បញ្ជាក់ការកែ' : 'Confirm correction'}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setConfirm(null)} className="h-9 rounded-xl border border-slate-200 px-4 text-sm font-semibold">
              {km ? 'បោះបង់' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={fixM.isPending}
              onClick={() => confirm && fixM.mutate({ code: confirm.check.code, itemId: confirm.item?.id })}
              className="h-9 rounded-xl bg-amber-600 px-4 text-sm font-bold text-white disabled:opacity-50"
            >
              {km ? 'កត់ត្រាការកែ' : 'Post correction'}
            </button>
          </div>
        }
      >
        {confirm && (
          <div className="space-y-2 text-sm">
            <p className="font-semibold">{km ? confirm.check.titleKm : confirm.check.title}</p>
            {confirm.item && (
              <div className="rounded-xl bg-slate-50 p-3 text-xs">
                <div className="font-semibold">{confirm.item.label}</div>
                {confirm.item.detail && <div className="text-slate-600">{confirm.item.detail}</div>}
              </div>
            )}
            <p className="text-xs text-slate-600">
              {km
                ? 'នេះនឹងបង្កើតបញ្ជីទិនានុប្បវត្តិថ្មី (មិនកែប្រែបញ្ជីចាស់)។ អ្នកអាចដកវាវិញពីទំព័រទិនានុប្បវត្តិ។'
                : 'This posts a new journal entry — nothing already posted is edited. You can reverse it later from Journal Entries.'}
            </p>
          </div>
        )}
      </Modal>

      {/* Dismiss */}
      <Modal
        open={!!dismiss}
        onClose={() => setDismiss(null)}
        title={km ? 'ទទួលយកដូចដែលមាន' : 'Accept as is'}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDismiss(null)} className="h-9 rounded-xl border border-slate-200 px-4 text-sm font-semibold">
              {km ? 'បោះបង់' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={dismissReason.trim().length < 3 || dismissM.isPending}
              onClick={() => dismiss && dismissM.mutate({ code: dismiss.check.code, itemId: dismiss.item.id, reason: dismissReason.trim() })}
              className="h-9 rounded-xl bg-slate-800 px-4 text-sm font-bold text-white disabled:opacity-50"
            >
              {km ? 'រក្សាទុក' : 'Save'}
            </button>
          </div>
        }
      >
        {dismiss && (
          <div className="space-y-2 text-sm">
            <p className="text-xs text-slate-600">
              {km ? 'ពន្យល់ហេតុអ្វីបានជាធាតុនេះត្រឹមត្រូវ។ វានឹងត្រូវកត់ត្រាក្នុងកំណត់ហេតុសវនកម្ម។' : 'Explain why this is fine. It is kept in the audit log and the check stops counting it.'}
            </p>
            <div className="rounded-xl bg-slate-50 p-3 text-xs font-semibold">{dismiss.item.label}</div>
            <textarea
              value={dismissReason}
              onChange={(e) => setDismissReason(e.target.value)}
              rows={3}
              placeholder={km ? 'ឧ. ការបញ្ជាប្រាក់ខែស្ទួន មិនបានបង់ពិតប្រាកដ' : 'e.g. Duplicate payroll run — never actually paid'}
              className="w-full rounded-xl border border-slate-200 p-3 text-sm"
            />
          </div>
        )}
      </Modal>

      <MonthEndGuideModal open={guideOpen} onClose={closeGuide} km={km} />

      {s && <PayTaxModal open={payOpen} onClose={() => setPayOpen(false)} periodKey={periodKey} state={s} km={km} onDone={setState} />}
    </div>
  );
}

// ───────────────────────── Tax payment ─────────────────────────

function PayTaxModal({ open, onClose, periodKey, state, km, onDone }: { open: boolean; onClose: () => void; periodKey: string; state: MonthEndState; km: boolean; onDone: (s: MonthEndState) => void }) {
  const filed = state.tax.returnStatus === 'FILED_CONFIRMED' || state.tax.returnStatus === 'PAID_CONFIRMED';
  const [paidAt, setPaidAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState<'BANK' | 'CASH'>('BANK');
  const [paymentRef, setPaymentRef] = useState('');
  const [filingRef, setFilingRef] = useState('');
  const payM = useMutation({
    mutationFn: () =>
      api<{ entryNumber: string | null; amountUsd: number; state: MonthEndState }>(`/accounting/close/${periodKey}/pay-tax`, {
        method: 'POST',
        body: { paidAt, method, paymentRef: paymentRef.trim(), officialFilingRef: filed ? null : filingRef.trim() },
      }),
    onSuccess: (r) => {
      onDone(r.state);
      onClose();
      toast.success(`${km ? 'បានកត់ត្រាការបង់ពន្ធ' : 'Tax payment recorded'} ${usd(r.amountUsd)}${r.entryNumber ? ` (${r.entryNumber})` : ''}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const t = state.tax;
  const valid = paymentRef.trim().length >= 3 && (filed || filingRef.trim().length >= 3);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={km ? `កត់ត្រាការបង់ពន្ធ ${periodKey}` : `Record tax payment — ${periodKey}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-9 rounded-xl border border-slate-200 px-4 text-sm font-semibold">
            {km ? 'បោះបង់' : 'Cancel'}
          </button>
          <button type="button" disabled={!valid || payM.isPending} onClick={() => payM.mutate()} className="h-9 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white disabled:opacity-50">
            {km ? 'កត់ត្រា' : 'Record payment'}
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <div className="rounded-xl bg-blue-50 p-3 text-xs text-blue-900">
          {km
            ? 'សូមដាក់លិខិតប្រកាស និងបង់ពន្ធនៅលើ tax.gov.kh ឬធនាគារជាមុនសិន។ បន្ទាប់មកបញ្ចូលលេខយោងនៅទីនេះ ដើម្បីកត់ត្រាក្នុងបញ្ជី។'
            : 'File and pay on tax.gov.kh (or at your bank) first, then enter the references here — AutoBooks books the payment and marks the return paid.'}
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl border border-slate-100 p-3 text-xs">
          <span className="text-slate-500">VAT (net)</span>
          <span className="text-right font-code-mono">{usd(t.netVatPayableUsd)}</span>
          <span className="text-slate-500">{km ? 'ពន្ធលើប្រាក់ចំណេញបង់មុន 1%' : 'Prepayment of ToP 1%'}</span>
          <span className="text-right font-code-mono">{usd(t.prepaymentToiUsd)}</span>
          <span className="text-slate-500">{km ? 'ពន្ធលើប្រាក់បៀវត្សរ៍' : 'Tax on Salary'}</span>
          <span className="text-right font-code-mono">{usd(t.tosPayableUsd)}</span>
          <span className="font-bold">{km ? 'សរុប' : 'Total'}</span>
          <span className="text-right font-code-mono font-bold">
            {usd(t.returnTotalUsd ?? t.estimatedTotalTaxUsd)} · ៛{t.estimatedTotalTaxKhr.toLocaleString()}
          </span>
        </div>
        {!filed && (
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'លេខយោងការដាក់លិខិតប្រកាស GDT' : 'GDT e-Filing reference'}</span>
            <input value={filingRef} onChange={(e) => setFilingRef(e.target.value)} className="h-10 w-full rounded-xl border border-slate-200 px-3" placeholder="e.g. EF-2026-12-000123" />
          </label>
        )}
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ថ្ងៃបង់' : 'Paid on'}</span>
            <input type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} className="h-10 w-full rounded-xl border border-slate-200 px-3" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'បង់ពី' : 'Paid from'}</span>
            <select value={method} onChange={(e) => setMethod(e.target.value as 'BANK' | 'CASH')} className="h-10 w-full rounded-xl border border-slate-200 px-3">
              <option value="BANK">{km ? 'ធនាគារ' : 'Bank'}</option>
              <option value="CASH">{km ? 'សាច់ប្រាក់' : 'Cash'}</option>
            </select>
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'លេខយោងការបង់ប្រាក់' : 'Payment reference (bank / receipt no.)'}</span>
          <input value={paymentRef} onChange={(e) => setPaymentRef(e.target.value)} className="h-10 w-full rounded-xl border border-slate-200 px-3" placeholder="e.g. ABA-TRX-883201" />
        </label>
      </div>
    </Modal>
  );
}

// ───────────────────────── Printable month report pack ─────────────────────────

interface PnlLines {
  revenues: { code: string; name: string; balance: number }[];
  cogs: { code: string; name: string; balance: number }[];
  operatingExpenses: { code: string; name: string; balance: number }[];
}

const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

async function printReportPack(s: MonthEndState, companyName: string, km: boolean) {
  const w = window.open('', '_blank', 'width=1000,height=800');
  if (!w) {
    toast.error(km ? 'សូមអនុញ្ញាត pop-up' : 'Allow pop-ups to print');
    return;
  }
  w.document.write('<p style="font-family:sans-serif">Preparing…</p>');
  let lines: PnlLines | null = null;
  try {
    lines = await api<PnlLines>('/accounting/reports/pnl', { query: { period: s.period.periodKey } });
  } catch {
    lines = null;
  }
  const row = (l: string, v: number, cls = '') => `<tr class="${cls}"><td>${esc(l)}</td><td class="num">${esc(usd(v))}</td></tr>`;
  const cmp = (l: string, a: number, b: number, cls = '') => `<tr class="${cls}"><td>${esc(l)}</td><td class="num">${esc(usd(a))}</td><td class="num muted">${esc(usd(b))}</td></tr>`;
  const statusIcon = { PASS: '✓', WARN: '!', FAIL: '✕' } as const;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Month report ${esc(s.period.periodKey)}</title>
<style>
@page { size: A4; margin: 14mm; } body { font-family: Inter, 'Kantumruy Pro', system-ui, sans-serif; color:#0f172a; font-size:11px; margin:0; }
header { display:flex; justify-content:space-between; align-items:flex-end; border-bottom:2px solid #0f172a; padding-bottom:8px; margin-bottom:14px; }
h1 { font-size:18px; margin:0; } h2 { font-size:13px; margin:18px 0 6px; border-bottom:1px solid #cbd5e1; padding-bottom:3px; }
.muted { color:#64748b; } table { width:100%; border-collapse:collapse; } td, th { padding:4px 6px; border-bottom:1px solid #eef2f7; text-align:left; }
th { font-size:10px; text-transform:uppercase; color:#475569; } .num { text-align:right; white-space:nowrap; } .sub td { font-weight:700; border-top:1px solid #0f172a; }
.big td { font-weight:800; font-size:12px; background:#f1f5f9; } .score { display:flex; gap:16px; align-items:center; border:1px solid #cbd5e1; border-radius:10px; padding:10px 14px; }
.score b { font-size:28px; } .ok { color:#059669; } .warn { color:#d97706; } .fail { color:#e11d48; } .page { page-break-before: always; }
</style></head><body>
<header><div><div style="font-weight:700;font-size:13px">${esc(companyName)}</div><h1>Month-end report — ${esc(s.period.periodKey)}</h1>
<div class="muted">Status: ${esc(s.period.status)}${s.period.closedAt ? ` · closed ${esc(s.period.closedAt.slice(0, 10))} by ${esc(s.period.closedByName ?? '')}` : ''}</div></div>
<div class="muted">Printed ${esc(new Date().toLocaleString())}</div></header>

<div class="score"><div><div class="muted">Books health score</div><b>${s.health.score}/100</b> · grade ${esc(s.health.grade)}</div><div>${esc(s.health.gradeLabel)}</div></div>

<h2>Profit &amp; Loss — ${esc(s.period.periodKey)} vs ${esc(s.previous.periodKey)}</h2>
<table><thead><tr><th></th><th class="num">${esc(s.period.periodKey)}</th><th class="num">${esc(s.previous.periodKey)}</th></tr></thead><tbody>
${cmp('Revenue', s.pnl.totalRevenue, s.previous.totalRevenue)}
${cmp('Cost of goods sold', -s.pnl.totalCogs, -s.previous.totalCogs)}
${cmp(`Gross profit (${s.pnl.grossMarginPct}%)`, s.pnl.grossProfit, s.previous.grossProfit, 'sub')}
${cmp('Operating expenses', -s.pnl.totalOperatingExpenses, -s.previous.totalOperatingExpenses)}
${cmp('Profit before tax', s.pnl.profitBeforeTax, s.previous.profitBeforeTax, 'sub')}
${cmp('Estimated Tax on Profit (20%)', -s.pnl.estimatedTaxOnProfit, -s.previous.estimatedTaxOnProfit)}
${cmp('Profit after tax', s.pnl.profitAfterTax, s.previous.profitAfterTax, 'big')}
</tbody></table>
${
  lines
    ? `<h2>P&amp;L detail by account</h2><table><tbody>
${lines.revenues.map((r) => row(`${r.code} ${r.name}`, r.balance)).join('')}
${lines.cogs.map((r) => row(`${r.code} ${r.name}`, -r.balance)).join('')}
${lines.operatingExpenses.map((r) => row(`${r.code} ${r.name}`, -r.balance)).join('')}
</tbody></table>`
    : ''
}

<h2>Monthly tax (GDT) — due ${esc(s.tax.dueDate.slice(0, 10))}</h2>
<table><tbody>
${row('Turnover (excl. VAT)', s.tax.grossSalesUsd)}
${row('Output VAT', s.tax.outputVatUsd)}
${row('Input VAT', -s.tax.inputVatUsd)}
${row('Net VAT payable', s.tax.netVatPayableUsd, 'sub')}
${row('Prepayment of Tax on Profit (1%)', s.tax.prepaymentToiUsd)}
${row('Tax on Salary', s.tax.tosPayableUsd)}
<tr class="big"><td>Total tax</td><td class="num">${esc(usd(s.tax.estimatedTotalTaxUsd))} · KHR ${esc(s.tax.estimatedTotalTaxKhr.toLocaleString())} (rate ${esc(s.tax.nbcExchangeRate)})</td></tr>
<tr><td>Return / payment</td><td class="num">${esc(s.tax.returnStatus ?? 'not prepared')} · ${esc(s.tax.paymentStatus ?? 'unpaid')}${s.tax.officialPaymentRef ? ` · ref ${esc(s.tax.officialPaymentRef)}` : ''}</td></tr>
</tbody></table>

<h2>Close checklist</h2>
<table><thead><tr><th style="width:24px"></th><th>Check</th><th>Result</th></tr></thead><tbody>
${s.checks
  .map(
    (c) =>
      `<tr><td class="${c.status === 'PASS' ? 'ok' : c.status === 'WARN' ? 'warn' : 'fail'}"><b>${statusIcon[c.status]}</b></td><td>${esc(c.title)}</td><td>${esc(c.summary)}${c.items.length ? `<div class="muted">${c.items
        .slice(0, 6)
        .map((i) => esc(`${i.label}${i.amount !== undefined ? ` (${usd(i.amount)})` : ''}`))
        .join('<br>')}</div>` : ''}</td></tr>`,
  )
  .join('')}
</tbody></table>
<p class="muted" style="margin-top:16px">Tax figures are prepared from the general ledger by AutoBooks as an estimate. The official return is the one filed on tax.gov.kh.</p>
<script>window.onload=function(){window.focus();window.print();}</script>
</body></html>`;
  w.document.open();
  w.document.write(html);
  w.document.close();
}
