import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { ErrorState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { TaxModeCard } from './TaxModeCard';

interface GdtService {
  id: string;
  category: string;
  title: string;
  titleKm: string;
  description: string;
  descriptionKm: string;
  url: string;
  domain: string;
  isOfficialGovernmentSite: true;
  icon: string;
}

interface TaxReturnDTO {
  id: string;
  returnType: 'MONTHLY_TAX' | 'ANNUAL_TOI' | 'VAT_RETURN' | 'WHT_RETURN' | 'TOS_PAYROLL';
  periodKey: string;
  dueDate: string;
  ruleVersionCode: string;
  status: string;
  paymentStatus: 'UNPAID' | 'PARTIAL' | 'PAID';
  nbcExchangeRate: number;
  grossSalesUsd: number;
  taxablePurchasesUsd: number;
  payrollExpenseUsd: number;
  whtBaseUsd: number;
  outputVatUsd: number;
  inputVatUsd: number;
  netVatPayableUsd: number;
  prepaymentToiUsd: number;
  whtPayableUsd: number;
  tosPayableUsd: number;
  estimatedTotalTaxUsd: number;
  estimatedTotalTaxKhr: number;
  validationIssues: { severity: 'ERROR' | 'WARNING'; code: string; field: string; message: string }[];
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
  gdtPortalOpenedAt: string | null;
  officialFilingRef: string | null;
  officialFiledAt: string | null;
  officialPaymentRef: string | null;
  officialPaidAmountKhr: number | null;
  officialPaidAt: string | null;
  filingNotes: string | null;
  attachments: { id: string; category: string; originalName: string; sizeBytes: number; createdAt: string }[];
}

interface TaxOverviewResp {
  company: { id: string; name: string; displayName: string | null; taxIdentifier: string | null; baseCurrency: string };
  apiStatus: {
    mode: string;
    officialThirdPartyFilingApiAvailable: boolean;
    officialWebsite: string;
    officialEServiceDirectory: string;
    summary: string;
    summaryKm: string;
  };
  services: GdtService[];
  metrics: {
    totalReturns: number;
    draftEstimatedTaxUsd: number;
    awaitingApproval: number;
    validationErrors: number;
    officiallyFiledCount: number;
    officiallyPaidCount: number;
    totalOfficialPaidKhr: number;
    overdueCount: number;
  };
  upcomingDeadlines: { id: string; returnType: string; periodKey: string; dueDate: string; overdue: boolean; status: string }[];
  smeSnapshot: {
    activePeriodKey: string;
    currentPeriodKey: string;
    monthlyDueDate: string;
    daysUntilMonthlyDue: number;
    annualDueDate: string;
    daysUntilAnnualDue: number;
    readinessScore: number;
    checklist: { key: string; done: boolean; title: string; titleKm: string; detail: string }[];
    taxpayerTier: { code: string; label: string; labelKm: string; turnoverRange: string; patentTaxKhr: number; filingChannel: string };
    ytdRevenueUsd: number;
    ytdRevenueKhr: number;
    totalFiledReturns: number;
    activePeriodStatus: string;
    activeReturnId: string | null;
    taxMode?: 'VAT' | 'NO_VAT' | 'BOTH';
    vatableSalesUsd?: number;
    noVatSalesUsd?: number;
    operationalSources?: {
      smartFormSalesUsd: number;
      commerceSalesUsd: number;
      commerceVatUsd: number;
      commerceCollectedUsd: number;
      commerceOrdersCount: number;
      shortCourseTuitionUsd: number;
      shortCourseCollectedUsd: number;
      shortCourseEnrollmentsCount: number;
    };
    liveBreakdown: {
      nbcExchangeRate: number;
      grossSalesUsd: number;
      taxablePurchasesUsd: number;
      outputVatUsd: number;
      inputVatUsd: number;
      netVatPayableUsd: number;
      prepaymentToiUsd: number;
      whtPayableUsd: number;
      tosPayableUsd: number;
      estimatedTotalTaxUsd: number;
      estimatedTotalTaxKhr: number;
    };
    smeObligations: {
      code: string;
      name: string;
      nameKm: string;
      rate: string;
      frequency: string;
      estimatedUsd: number;
      whatSmeShouldKnow: string;
      whatSmeShouldKnowKm: string;
      applies?: boolean;
    }[];
  };
  returns: TaxReturnDTO[];
}

export default function TaxCompliancePage() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const [tab, setTab] = useState<'overview' | 'returns' | 'directory' | 'deadlines'>('overview');
  const [prepareOpen, setPrepareOpen] = useState(false);
  const [activeReturn, setActiveReturn] = useState<TaxReturnDTO | null>(null);
  const [leavingTarget, setLeavingTarget] = useState<{ service: GdtService; returnId?: string } | null>(null);

  // Prepare return form state
  const [returnType, setReturnType] = useState<TaxReturnDTO['returnType']>('MONTHLY_TAX');
  const [periodKey, setPeriodKey] = useState(() => new Date().toISOString().slice(0, 7));
  const [nbcRate, setNbcRate] = useState('4100');
  const [autoPull, setAutoPull] = useState(true);
  const [manualSales, setManualSales] = useState('');
  const [manualPurchases, setManualPurchases] = useState('');
  const [manualPayroll, setManualPayroll] = useState('');
  const [whtBase, setWhtBase] = useState('0');

  // Official filing confirmation state
  const [officialRef, setOfficialRef] = useState('');
  const [paymentStatus, setPaymentStatus] = useState<'UNPAID' | 'PARTIAL' | 'PAID'>('PAID');
  const [paymentRef, setPaymentRef] = useState('');
  const [paidKhr, setPaidKhr] = useState('');
  const [filingNotes, setFilingNotes] = useState('');

  const km = lang === 'km';
  const toggleLang = (next: 'en' | 'km') => {
    setLang(next);
    window.localStorage.setItem('nexora-lang', next);
  };

  const q = useQuery({
    queryKey: ['tax', 'overview', activeCompany?.id],
    queryFn: () => api<TaxOverviewResp>('/tax/overview'),
  });

  const sourcesPreviewQ = useQuery({
    queryKey: ['tax', 'sources', activeCompany?.id, periodKey],
    queryFn: () =>
      api<{ smartFormRowsCount: number; datasetsCount: number; grossSalesUsd: number; taxablePurchasesUsd: number; payrollExpenseUsd: number }>('/tax/sources/preview', {
        query: { periodKey },
      }),
    enabled: prepareOpen,
  });

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['tax'] });

  const prepareMut = useMutation({
    mutationFn: () =>
      api<{ taxReturn: TaxReturnDTO }>('/tax/returns', {
        method: 'POST',
        body: {
          returnType,
          periodKey,
          nbcExchangeRate: Number(nbcRate) || 4100,
          autoPullSources: autoPull,
          ...(manualSales !== '' ? { grossSalesUsd: Number(manualSales) } : {}),
          ...(manualPurchases !== '' ? { taxablePurchasesUsd: Number(manualPurchases) } : {}),
          ...(manualPayroll !== '' ? { payrollExpenseUsd: Number(manualPayroll) } : {}),
          whtBaseUsd: Number(whtBase) || 0,
        },
      }),
    onSuccess: (res) => {
      toast.success(km ? 'បានរៀបចំសេចក្តីព្រាងរបាយការណ៍ពន្ធ' : 'Draft tax return calculated & saved');
      setPrepareOpen(false);
      setActiveReturn(res.taxReturn);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const submitReviewMut = useMutation({
    mutationFn: (id: string) => api<{ taxReturn: TaxReturnDTO }>(`/tax/returns/${id}/submit-review`, { method: 'POST' }),
    onSuccess: (res) => {
      toast.success('Submitted for Accountant Review');
      setActiveReturn(res.taxReturn);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const approveMut = useMutation({
    mutationFn: (id: string) => api<{ taxReturn: TaxReturnDTO }>(`/tax/returns/${id}/approve`, { method: 'POST', body: {} }),
    onSuccess: (res) => {
      toast.success('Approved for Official GDT e-Filing');
      setActiveReturn(res.taxReturn);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openGdtMut = useMutation({
    mutationFn: ({ returnId, serviceId }: { returnId: string; serviceId: string }) =>
      api<{ taxReturn: TaxReturnDTO; officialService: GdtService }>(`/tax/returns/${returnId}/open-gdt`, {
        method: 'POST',
        body: { serviceId },
      }),
    onSuccess: (res) => {
      setActiveReturn(res.taxReturn);
      invalidate();
      window.open(res.officialService.url, '_blank', 'noopener,noreferrer');
      setLeavingTarget(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const confirmFilingMut = useMutation({
    mutationFn: (id: string) =>
      api<{ taxReturn: TaxReturnDTO }>(`/tax/returns/${id}/confirm-filing`, {
        method: 'POST',
        body: {
          officialFilingRef: officialRef.trim(),
          paymentStatus,
          officialPaymentRef: paymentRef.trim() || null,
          officialPaidAmountKhr: paidKhr !== '' ? Number(paidKhr) : null,
          filingNotes: filingNotes.trim() || null,
        },
      }),
    onSuccess: (res) => {
      toast.success('Official GDT filing confirmation recorded!');
      setActiveReturn(res.taxReturn);
      setOfficialRef('');
      setPaymentRef('');
      setPaidKhr('');
      setFilingNotes('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const uploadEvidenceMut = useMutation({
    mutationFn: async ({ returnId, file, category }: { returnId: string; file: File; category: string }) => {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('category', category);
      return api(`/tax/returns/${returnId}/attachments`, { method: 'POST', body: fd });
    },
    onSuccess: async (_res, vars) => {
      toast.success('Official GDT receipt / evidence uploaded');
      const refreshed = await api<{ taxReturn: TaxReturnDTO }>(`/tax/returns/${vars.returnId}`);
      setActiveReturn(refreshed.taxReturn);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const d = q.data;
  const m = d?.metrics;

  return (
    <UserShell breadcrumb={km ? 'ពន្ធដារ និងអនុលោមភាព (GDT)' : 'Tax & GDT Compliance'}>
      <div className={cx('mx-auto flex w-full max-w-6xl flex-col gap-6 px-space-lg py-space-xl', km && 'font-khmer')}>
        {q.isLoading ? (
          <Skeleton className="h-48 rounded-3xl" />
        ) : q.isError || !d || !m ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <AdminHero
              icon="account_balance"
              title={km ? 'មជ្ឈមណ្ឌលពន្ធដារកម្ពុជា (GDT)' : 'Cambodia Tax & GDT Center'}
              badge={
                <span className="rounded-full bg-emerald-500/25 px-3 py-0.5 font-code-mono text-xs font-bold text-emerald-200">
                  tax.gov.kh · KH_TAX_2026_V1
                </span>
              }
              actions={
                <>
                  <div className="inline-flex rounded-full bg-white/10 p-1">
                    {(['overview', 'returns', 'directory', 'deadlines'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setTab(t)}
                        className={cx('rounded-full px-3 py-1 text-xs font-bold', tab === t ? 'bg-white text-[#141b2d]' : 'text-white/75')}
                      >
                        {t === 'overview'
                          ? km
                            ? 'ស្ថានភាព SME'
                            : 'SME Status'
                          : t === 'returns'
                            ? km
                              ? 'លិខិតប្រកាស'
                              : 'Returns'
                            : t === 'directory'
                              ? km
                                ? 'សេវា GDT'
                                : 'GDT Services'
                              : km
                                ? 'កាលបរិច្ឆេទ'
                                : 'Deadlines'}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPrepareOpen(true)}
                    className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700"
                  >
                    <Icon name="add" className="text-[18px]" /> {km ? 'រៀបចំរបាយការណ៍ពន្ធ' : 'Prepare Return'}
                  </button>
                </>
              }
              stats={[
                { icon: 'calculate', label: km ? 'ប៉ាន់ស្មានព្រាង ($)' : 'Est. Draft ($)', value: `$${m.draftEstimatedTaxUsd.toLocaleString()}`, color: 'bg-sky-500/20 text-sky-300' },
                { icon: 'pending_actions', label: km ? 'រង់ចាំអនុម័ត' : 'Review Queue', value: fmtInt(m.awaitingApproval), color: 'bg-amber-500/20 text-amber-300' },
                { icon: 'verified', label: km ? 'បានដាក់ផ្លូវការ' : 'Filed (GDT)', value: fmtInt(m.officiallyFiledCount), color: 'bg-emerald-500/20 text-emerald-300' },
                { icon: 'warning', label: km ? 'បញ្ហាផ្ទៀងផ្ទាត់' : 'Issues', value: fmtInt(m.validationErrors), color: 'bg-rose-500/20 text-rose-300' },
              ]}
            />

            {/* Compact Status Bar: TIN + GDT Official Safe-Link Pill */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl bg-surface-container-lowest px-4 py-2.5 text-xs shadow-sm ring-1 ring-outline-variant/15">
              <div className="flex flex-wrap items-center gap-2">
                <span className={cx('inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-bold', d.company.taxIdentifier ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900')}>
                  <Icon name={d.company.taxIdentifier ? 'badge' : 'warning'} className="text-[15px]" />
                  {d.company.taxIdentifier ? `TIN: ${d.company.taxIdentifier}` : km ? 'មិនទាន់មានលេខ TIN' : 'GDT TIN Missing'}
                </span>
                {!d.company.taxIdentifier && (
                  <Link to={`/app/companies/${d.company.id}/profile`} className="rounded-full bg-amber-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-amber-700">
                    Set TIN
                  </Link>
                )}
              </div>
              <div className="flex items-center gap-2 text-indigo-800" title={km ? d.apiStatus.summaryKm : d.apiStatus.summary}>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-3 py-1 font-semibold">
                  <Icon name="shield" className="text-[15px] text-indigo-600" />
                  {km ? 'សេវា GDT ផ្លូវការ · មិនរក្សាទុកពាក្យសម្ងាត់' : 'Official tax.gov.kh Handoff · No Passwords Stored'}
                </span>
              </div>
            </div>

            {tab === 'overview' && d.smeSnapshot && (
              <section className="space-y-5">
                <TaxModeCard km={km} vatSalesUsd={d.smeSnapshot.vatableSalesUsd} noVatSalesUsd={d.smeSnapshot.noVatSalesUsd} />
                {/* Connected Live Operational Sources (Sales & Commerce + Short Courses) */}
                {d.smeSnapshot.operationalSources && (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    <div className="flex flex-col justify-between gap-2 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-rose-700">
                          <Icon name="storefront" className="text-[16px]" /> {km ? 'ការលក់ និងពាណិជ្ជកម្មសង្គម' : 'Sales & Commerce Feed'}
                        </span>
                        <Link to="/app/dashboards/live/commerce" className="text-[11px] font-bold text-primary hover:underline">BI Dashboard →</Link>
                      </div>
                      <div className="flex items-baseline justify-between font-code-mono">
                        <span className="text-xl font-black text-on-surface">${d.smeSnapshot.operationalSources.commerceSalesUsd.toLocaleString()}</span>
                        <span className="text-[11px] text-amber-700">VAT: ${d.smeSnapshot.operationalSources.commerceVatUsd.toLocaleString()}</span>
                      </div>
                      <div className="text-[11px] text-outline">
                        {d.smeSnapshot.operationalSources.commerceOrdersCount} confirmed order(s) auto-included in GDT sales &amp; VAT base
                      </div>
                    </div>

                    <div className="flex flex-col justify-between gap-2 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-teal-700">
                          <Icon name="school" className="text-[16px]" /> {km ? 'វគ្គសិក្សាខ្លី និងថ្លៃសិក្សា' : 'Short Courses & Tuition Feed'}
                        </span>
                        <Link to="/app/dashboards/live/short-courses" className="text-[11px] font-bold text-primary hover:underline">BI Dashboard →</Link>
                      </div>
                      <div className="flex items-baseline justify-between font-code-mono">
                        <span className="text-xl font-black text-on-surface">${d.smeSnapshot.operationalSources.shortCourseTuitionUsd.toLocaleString()}</span>
                        <span className="text-[11px] text-emerald-700">Paid: ${d.smeSnapshot.operationalSources.shortCourseCollectedUsd.toLocaleString()}</span>
                      </div>
                      <div className="text-[11px] text-outline">
                        {d.smeSnapshot.operationalSources.shortCourseEnrollmentsCount} enrollment(s) auto-included in turnover &amp; 1% PToI
                      </div>
                    </div>

                    <div className="flex flex-col justify-between gap-2 rounded-3xl bg-indigo-50/70 p-4 shadow-sm ring-1 ring-indigo-200/60">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-800">
                          <Icon name="analytics" className="text-[16px]" /> {km ? 'ផ្ទាំងវិភាគពន្ធរួម' : 'Unified Tax BI View'}
                        </span>
                        <Link to="/app/dashboards/live/tax-executive" className="text-[11px] font-bold text-indigo-700 hover:underline">Open BI →</Link>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPrepareOpen(true)}
                        className="mt-1 inline-flex h-8 items-center justify-center gap-1 rounded-full bg-indigo-600 px-3 text-[11px] font-bold text-white hover:bg-indigo-700"
                      >
                        <Icon name="sync" className="text-[14px]" /> {km ? 'រៀបចំលិខិតប្រកាសពន្ធប្រចាំខែ' : 'Prepare Monthly Return (Auto-Pull)'}
                      </button>
                    </div>
                  </div>
                )}

                {/* 1. SME Current Status Strip: Period Countdown, Taxpayer Tier, Readiness Score */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  {/* Monthly Filing Countdown */}
                  <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold uppercase text-outline">{km ? 'កាលបរិច្ឆេទប្រកាសប្រចាំខែ' : 'Current Monthly Filing'}</span>
                      <StatusPill
                        status={d.smeSnapshot.activePeriodStatus === 'FILED_CONFIRMED' || d.smeSnapshot.activePeriodStatus === 'PAID_CONFIRMED' ? 'READY' : d.smeSnapshot.daysUntilMonthlyDue < 0 ? 'FAILED' : 'QUEUED'}
                        label={d.smeSnapshot.activePeriodStatus.replace(/_/g, ' ')}
                      />
                    </div>
                    <div className="mt-2 font-metric-display text-2xl font-black text-on-surface">
                      {d.smeSnapshot.activePeriodKey}
                    </div>
                    <div className="mt-1 text-xs text-outline">
                      {km ? 'ផុតកំណត់ថ្ងៃទី ២៥៖' : 'GDT e-Filing Due:'}{' '}
                      <strong className={cx('font-code-mono', d.smeSnapshot.daysUntilMonthlyDue < 0 ? 'text-error' : 'text-primary')}>
                        {new Date(d.smeSnapshot.monthlyDueDate).toLocaleDateString()} ({d.smeSnapshot.daysUntilMonthlyDue >= 0 ? `${d.smeSnapshot.daysUntilMonthlyDue}d left` : `${Math.abs(d.smeSnapshot.daysUntilMonthlyDue)}d overdue`})
                      </strong>
                    </div>
                    <div className="mt-3 flex items-center justify-between rounded-xl bg-surface-container-low px-3 py-2 text-xs">
                      <span className="text-outline">{km ? 'ប៉ាន់ស្មានពន្ធខែនេះ' : 'Est. Tax Due'}</span>
                      <span className="font-code-mono font-black text-primary">
                        ${d.smeSnapshot.liveBreakdown.estimatedTotalTaxUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })} ({d.smeSnapshot.liveBreakdown.estimatedTotalTaxKhr.toLocaleString()} ៛)
                      </span>
                    </div>
                  </div>

                  {/* Cambodia Taxpayer Tier (Prakas 009) */}
                  <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold uppercase text-outline">{km ? 'ចំណាត់ថ្នាក់អ្នកជាប់ពន្ធ (ប្រកាស ០០៩)' : 'Cambodia Taxpayer Tier'}</span>
                      <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 font-code-mono text-[10px] font-bold text-indigo-800">{d.smeSnapshot.taxpayerTier.code}</span>
                    </div>
                    <div className="mt-2 text-xl font-black text-on-surface">
                      {km ? d.smeSnapshot.taxpayerTier.labelKm : d.smeSnapshot.taxpayerTier.label}
                    </div>
                    <div className="mt-1 text-xs text-outline">{d.smeSnapshot.taxpayerTier.turnoverRange}</div>
                    <div className="mt-3 space-y-1 rounded-xl bg-surface-container-low px-3 py-2 text-xs">
                      <div className="flex justify-between">
                        <span className="text-outline">{km ? 'ពន្ធប៉ាតង់ប្រចាំឆ្នាំ' : 'Annual Patent Tax'}</span>
                        <span className="font-code-mono font-bold text-on-surface">{d.smeSnapshot.taxpayerTier.patentTaxKhr.toLocaleString()} ៛</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-outline">{km ? 'ផុតកំណត់ប្រចាំឆ្នាំ' : 'Annual ToI / Patent'}</span>
                        <span className="font-code-mono font-semibold text-on-surface">Mar 31 ({d.smeSnapshot.daysUntilAnnualDue}d)</span>
                      </div>
                    </div>
                  </div>

                  {/* SME Readiness Score */}
                  <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold uppercase text-outline">{km ? 'ភាពរួចរាល់អនុលោមភាព' : 'Compliance Readiness'}</span>
                      <span className="font-code-mono text-lg font-black text-emerald-600">{d.smeSnapshot.readinessScore}%</span>
                    </div>
                    <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-surface-container-low">
                      <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${d.smeSnapshot.readinessScore}%` }} />
                    </div>
                    <button
                      type="button"
                      disabled={prepareMut.isPending}
                      onClick={() => {
                        setReturnType('MONTHLY_TAX');
                        setPeriodKey(d.smeSnapshot.activePeriodKey);
                        setAutoPull(true);
                        setPrepareOpen(true);
                      }}
                      className="mt-3 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-primary text-xs font-bold text-white hover:bg-primary-container"
                    >
                      <Icon name="auto_awesome" className="text-[16px]" />
                      {km ? `រៀបចំពន្ធខែ ${d.smeSnapshot.activePeriodKey} ដោយស្វ័យប្រវត្តិ` : `Auto-Prepare ${d.smeSnapshot.activePeriodKey} Tax`}
                    </button>
                  </div>
                </div>

                {/* 2. What Every Cambodia SME Should Know — Live Tax Obligations */}
                <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-on-surface">
                        {km ? 'ពន្ធសំខាន់ៗទាំង ៥ ដែល SME កម្ពុជាត្រូវដឹង (គណនាស្វ័យប្រវត្តិ)' : '5 Essential Cambodia SME Taxes (Live Numbers & Rules)'}
                      </h2>
                      <p className="text-xs text-outline">
                        {km
                          ? `ផ្អែកលើអត្រា NBC ${d.smeSnapshot.liveBreakdown.nbcExchangeRate.toLocaleString()} ៛/$ · ការលក់បច្ចុប្បន្ន $${d.smeSnapshot.liveBreakdown.grossSalesUsd.toLocaleString()}`
                          : `Based on NBC rate ${d.smeSnapshot.liveBreakdown.nbcExchangeRate.toLocaleString()} KHR/USD · Current detected sales $${d.smeSnapshot.liveBreakdown.grossSalesUsd.toLocaleString()}`}
                      </p>
                    </div>
                    <button type="button" onClick={() => setTab('directory')} className="inline-flex h-8 items-center gap-1 rounded-full bg-indigo-100 px-3.5 text-xs font-bold text-indigo-800 hover:bg-indigo-200">
                      <Icon name="open_in_new" className="text-[14px]" /> {km ? 'គេហទំព័រ GDT ផ្លូវការ' : 'Official GDT Portal'}
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-5">
                    {d.smeSnapshot.smeObligations.map((ob, idx) => {
                      const accents = [
                        { icon: 'receipt_long', bg: 'bg-indigo-100', text: 'text-indigo-700' },
                        { icon: 'trending_up', bg: 'bg-emerald-100', text: 'text-emerald-700' },
                        { icon: 'swap_horiz', bg: 'bg-amber-100', text: 'text-amber-700' },
                        { icon: 'groups', bg: 'bg-sky-100', text: 'text-sky-700' },
                        { icon: 'workspace_premium', bg: 'bg-violet-100', text: 'text-violet-700' },
                      ];
                      const ac = accents[idx % accents.length];
                      const tip = km ? ob.whatSmeShouldKnowKm : ob.whatSmeShouldKnow;
                      return (
                        <div key={ob.code} title={tip} className={cx('flex flex-col justify-between gap-2.5 rounded-2xl bg-surface-container-low/60 p-4 ring-1 ring-outline-variant/15 transition-all hover:bg-surface-container-lowest hover:shadow-sm', ob.applies === false && 'opacity-50')}>
                          <div>
                            <div className="flex items-center justify-between gap-1">
                              <span className={cx('flex h-8 w-8 items-center justify-center rounded-xl', ac.bg, ac.text)}>
                                <Icon name={ac.icon} className="text-[17px]" />
                              </span>
                              <span className="rounded-full bg-white px-2 py-0.5 font-code-mono text-[10px] font-bold text-outline ring-1 ring-outline-variant/15">{ob.rate}</span>
                            </div>
                            <div className="mt-2.5 flex items-center gap-1.5">
                              <span className="font-code-mono text-[10px] font-black text-primary">{ob.code}</span>
                              <span className="text-[10px] font-semibold text-emerald-700">· {ob.frequency}</span>
                            </div>
                            <div className="mt-0.5 line-clamp-1 text-xs font-bold text-on-surface">{km ? ob.nameKm : ob.name}</div>
                            <div className="mt-1.5 font-metric-display text-xl font-black text-on-surface">
                              {ob.applies === false ? (km ? 'មិនពាក់ព័ន្ធ' : 'Not applicable') : `$${ob.estimatedUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 3. Step-by-Step SME Compliance Checklist */}
                <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                  <h2 className="mb-3 text-base font-bold text-on-surface">{km ? 'ជំហានត្រួតពិនិត្យអនុលោមភាពពន្ធប្រចាំខែ' : 'Step-by-Step Monthly Tax Checklist'}</h2>
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-5">
                    {d.smeSnapshot.checklist.map((item, idx) => (
                      <div
                        key={item.key}
                        className={cx(
                          'flex flex-col justify-between gap-2 rounded-2xl p-3.5 text-xs ring-1',
                          item.done ? 'bg-emerald-50/70 ring-emerald-200' : 'bg-surface-container-low/50 ring-outline-variant/20',
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <span className={cx('flex h-6 w-6 items-center justify-center rounded-full font-code-mono text-[11px] font-black', item.done ? 'bg-emerald-600 text-white' : 'bg-primary-fixed text-primary')}>
                            {idx + 1}
                          </span>
                          <Icon name={item.done ? 'check_circle' : 'radio_button_unchecked'} className={cx('text-[18px]', item.done ? 'text-emerald-600' : 'text-outline/60')} />
                        </div>
                        <div className="font-bold text-on-surface">{km ? item.titleKm : item.title}</div>
                        <div className="line-clamp-2 text-[11px] text-outline" title={item.detail}>{item.detail}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}

            {tab === 'returns' && (
              <section className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
                {d.returns.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-3 py-14 text-center">
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-fixed text-primary">
                      <Icon name="receipt_long" className="text-[26px]" />
                    </span>
                    <div className="text-sm font-bold text-on-surface">{km ? 'មិនទាន់មានរបាយការណ៍ពន្ធទេ' : 'No tax returns prepared yet'}</div>
                    <p className="max-w-md text-xs text-outline">
                      Prepare a monthly or annual Cambodia tax return from your Smart Forms &amp; Excel/CSV datasets, review with your accountant, and file on official tax.gov.kh.
                    </p>
                    <button type="button" onClick={() => setPrepareOpen(true)} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white">
                      <Icon name="add" className="text-[16px]" /> Prepare First Tax Return
                    </button>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                        <tr>
                          <th className="px-4 py-3">Period / Type</th>
                          <th className="px-3 py-3">Due Date</th>
                          <th className="px-3 py-3">AutoBooks Estimate (Draft)</th>
                          <th className="px-3 py-3">Status</th>
                          <th className="px-3 py-3">Official GDT Confirmation</th>
                          <th className="px-3 py-3">Payment</th>
                          <th className="px-4 py-3 text-right">Workflow</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-outline-variant/10">
                        {d.returns.map((r) => {
                          const errCount = (r.validationIssues ?? []).filter((i) => i.severity === 'ERROR').length;
                          return (
                            <tr key={r.id} className="cursor-pointer hover:bg-surface-container-low/40" onClick={() => setActiveReturn(r)}>
                              <td className="px-4 py-3">
                                <div className="font-bold text-on-surface">{r.periodKey} · {r.returnType.replace('_', ' ')}</div>
                                <div className="font-code-mono text-[10px] text-outline">{r.ruleVersionCode}</div>
                              </td>
                              <td className="px-3 py-3 font-code-mono text-on-surface-variant">{new Date(r.dueDate).toLocaleDateString()}</td>
                              <td className="px-3 py-3">
                                <div className="font-code-mono font-bold text-primary">${r.estimatedTotalTaxUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
                                <div className="font-code-mono text-[10px] text-outline">{Number(r.estimatedTotalTaxKhr).toLocaleString()} ៛ (Est.)</div>
                              </td>
                              <td className="px-3 py-3">
                                <StatusPill status={r.status === 'FILED_CONFIRMED' || r.status === 'PAID_CONFIRMED' ? 'READY' : errCount > 0 ? 'FAILED' : 'QUEUED'} label={r.status} />
                                {errCount > 0 && <div className="mt-0.5 text-[10px] font-bold text-error">{errCount} validation error(s)</div>}
                              </td>
                              <td className="px-3 py-3">
                                {r.officialFilingRef ? (
                                  <div>
                                    <div className="font-code-mono font-bold text-emerald-700">{r.officialFilingRef}</div>
                                    <div className="text-[10px] text-outline">{r.attachments.length} receipt(s)</div>
                                  </div>
                                ) : (
                                  <span className="text-outline">Not yet confirmed</span>
                                )}
                              </td>
                              <td className="px-3 py-3">
                                <StatusPill status={r.paymentStatus === 'PAID' ? 'READY' : 'QUEUED'} label={r.paymentStatus} />
                              </td>
                              <td className="px-4 py-3 text-right">
                                <button type="button" onClick={() => setActiveReturn(r)} className="inline-flex h-8 items-center gap-1 rounded-full bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary hover:text-white">
                                  Open <Icon name="arrow_forward" className="text-[14px]" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {tab === 'directory' && (
              <section className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {d.services.map((svc) => (
                  <div key={svc.id} className="flex flex-col justify-between gap-4 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-100 text-primary">
                          <Icon name={svc.icon} className="text-[22px]" />
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
                          <Icon name="verified_user" className="text-[13px]" /> Official GDT Website
                        </span>
                      </div>
                      <h3 className="mt-3 text-sm font-bold text-on-surface">{km ? svc.titleKm : svc.title}</h3>
                      <div className="mt-1.5 font-code-mono text-[11px] font-semibold text-primary">{svc.domain}</div>
                    </div>
                    <a
                      href={svc.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-[#141b2d] text-xs font-bold text-white transition hover:bg-primary"
                    >
                      {km ? 'បើកគេហទំព័រ GDT ផ្លូវការ' : 'Open Official GDT Portal'}
                      <Icon name="open_in_new" className="text-[15px]" />
                    </a>
                  </div>
                ))}
              </section>
            )}

            {tab === 'deadlines' && (
              <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                  <h2 className="text-sm font-bold text-on-surface">Upcoming Filing Deadlines</h2>
                  {d.upcomingDeadlines.length === 0 ? (
                    <p className="mt-4 text-xs text-outline">All prepared tax returns are filed.</p>
                  ) : (
                    <ul className="mt-3 space-y-2 text-xs">
                      {d.upcomingDeadlines.map((dl) => (
                        <li key={dl.id} className="flex items-center justify-between rounded-2xl bg-surface-container-low px-4 py-3">
                          <div>
                            <div className="font-bold text-on-surface">{dl.periodKey} · {dl.returnType.replace('_', ' ')}</div>
                            <div className="font-code-mono text-[11px] text-outline">Due: {new Date(dl.dueDate).toLocaleDateString()}</div>
                          </div>
                          <StatusPill status={dl.overdue ? 'FAILED' : 'QUEUED'} label={dl.overdue ? 'OVERDUE' : dl.status} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                  <h2 className="text-sm font-bold text-on-surface">Cambodia Tax Rules (KH_TAX_2026_V1)</h2>
                  <ul className="mt-3 space-y-2 text-xs text-on-surface-variant">
                    <li className="flex justify-between rounded-xl bg-surface-container-low px-3.5 py-2"><span>Standard VAT Rate</span><span className="font-code-mono font-bold text-on-surface">10%</span></li>
                    <li className="flex justify-between rounded-xl bg-surface-container-low px-3.5 py-2"><span>Prepayment of ToI (Monthly)</span><span className="font-code-mono font-bold text-on-surface">1% of turnover</span></li>
                    <li className="flex justify-between rounded-xl bg-surface-container-low px-3.5 py-2"><span>Annual Tax on Income (Standard)</span><span className="font-code-mono font-bold text-on-surface">20% (1% Min Tax)</span></li>
                    <li className="flex justify-between rounded-xl bg-surface-container-low px-3.5 py-2"><span>Monthly e-Filing Deadline</span><span className="font-code-mono font-bold text-on-surface">25th of next month</span></li>
                    <li className="flex justify-between rounded-xl bg-surface-container-low px-3.5 py-2"><span>Annual ToI Deadline</span><span className="font-code-mono font-bold text-on-surface">March 31</span></li>
                  </ul>
                </div>
              </section>
            )}
          </>
        )}
      </div>

      {/* Prepare Return Modal */}
      <Modal open={prepareOpen} onClose={() => setPrepareOpen(false)} title="Prepare Cambodia Tax Return (Draft Estimate)">
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="font-bold">Return Type</label>
              <select value={returnType} onChange={(e) => setReturnType(e.target.value as any)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-semibold">
                <option value="MONTHLY_TAX">Monthly Tax Declaration</option>
                <option value="ANNUAL_TOI">Annual Tax on Income (ToI)</option>
                <option value="VAT_RETURN">VAT Return Only</option>
                <option value="WHT_RETURN">Withholding Tax (WHT)</option>
                <option value="TOS_PAYROLL">Tax on Salary (Payroll)</option>
              </select>
            </div>
            <div>
              <label className="font-bold">Period (YYYY-MM or YYYY)</label>
              <input value={periodKey} onChange={(e) => setPeriodKey(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </div>
          </div>

          <label className="flex items-center gap-2 font-semibold">
            <input type="checkbox" checked={autoPull} onChange={(e) => setAutoPull(e.target.checked)} />
            Auto-pull approved Smart Forms &amp; workspace records for {periodKey}
          </label>

          {sourcesPreviewQ.data && autoPull && (
            <div className="rounded-2xl bg-indigo-50 p-3 text-indigo-950">
              <div className="font-bold">Detected Workspace Sources ({sourcesPreviewQ.data.smartFormRowsCount} Smart Form rows · {sourcesPreviewQ.data.datasetsCount} datasets)</div>
              <div className="mt-1 flex flex-wrap gap-3 font-code-mono text-[11px]">
                <span>Sales: ${sourcesPreviewQ.data.grossSalesUsd}</span>
                <span>Purchases: ${sourcesPreviewQ.data.taxablePurchasesUsd}</span>
                <span>Payroll: ${sourcesPreviewQ.data.payrollExpenseUsd}</span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="font-bold">Gross Sales (USD, optional override)</label>
              <input type="number" step="0.01" value={manualSales} onChange={(e) => setManualSales(e.target.value)} placeholder="Auto" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div>
              <label className="font-bold">Taxable Purchases (USD)</label>
              <input type="number" step="0.01" value={manualPurchases} onChange={(e) => setManualPurchases(e.target.value)} placeholder="Auto" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div>
              <label className="font-bold">Payroll Base (USD)</label>
              <input type="number" step="0.01" value={manualPayroll} onChange={(e) => setManualPayroll(e.target.value)} placeholder="Auto" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div>
              <label className="font-bold">NBC Exchange Rate (KHR/USD)</label>
              <input type="number" value={nbcRate} onChange={(e) => setNbcRate(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </div>
            <div>
              <label className="font-bold">WHT Taxable Base (USD)</label>
              <input type="number" step="0.01" value={whtBase} onChange={(e) => setWhtBase(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPrepareOpen(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={prepareMut.isPending} onClick={() => prepareMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">
              {prepareMut.isPending ? 'Calculating…' : 'Calculate & Save Draft'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Tax Return 7-Step GDT Filing Workflow Modal */}
      <Modal open={Boolean(activeReturn)} onClose={() => setActiveReturn(null)} title={activeReturn ? `${activeReturn.periodKey} · ${activeReturn.returnType.replace('_', ' ')}` : ''}>
        {activeReturn && (
          <div className="max-h-[75vh] space-y-4 overflow-y-auto pr-1 text-xs">
            {/* Section A: AutoBooks-Calculated Estimates */}
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4">
              <div className="flex items-center justify-between">
                <span className="font-bold text-indigo-950">1. AutoBooks-Calculated Draft Estimate (Not Official GDT Filing)</span>
                <button type="button" onClick={() => downloadUrl(`/api/v1/tax/returns/${activeReturn.id}/keying-sheet`)} className="inline-flex h-7 items-center gap-1 rounded-full bg-white px-3 text-[11px] font-bold text-primary shadow-sm">
                  <Icon name="download" className="text-[14px]" /> GDT Keying CSV
                </button>
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-2 font-code-mono sm:grid-cols-3">
                <div>Output VAT: <strong>${activeReturn.outputVatUsd.toFixed(2)}</strong></div>
                <div>Input VAT: <strong>${activeReturn.inputVatUsd.toFixed(2)}</strong></div>
                <div>Net VAT: <strong>${activeReturn.netVatPayableUsd.toFixed(2)}</strong></div>
                <div>PToI / ToI: <strong>${activeReturn.prepaymentToiUsd.toFixed(2)}</strong></div>
                <div>WHT: <strong>${activeReturn.whtPayableUsd.toFixed(2)}</strong></div>
                <div>ToS: <strong>${activeReturn.tosPayableUsd.toFixed(2)}</strong></div>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between border-t border-indigo-200 pt-2">
                <span className="font-bold">Estimated Total Tax</span>
                <span className="font-code-mono text-sm font-black text-primary">
                  ${activeReturn.estimatedTotalTaxUsd.toFixed(2)} · {Number(activeReturn.estimatedTotalTaxKhr).toLocaleString()} ៛
                </span>
              </div>
            </div>

            {/* Validation Issues */}
            {activeReturn.validationIssues.length > 0 && (
              <div className="space-y-1.5">
                {activeReturn.validationIssues.map((iss, i) => (
                  <div key={i} className={cx('rounded-xl px-3 py-2 font-semibold', iss.severity === 'ERROR' ? 'bg-rose-50 text-rose-800' : 'bg-amber-50 text-amber-900')}>
                    [{iss.severity}] {iss.message}
                  </div>
                ))}
              </div>
            )}

            {/* Section B: Accountant Review & Open Official GDT */}
            <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-surface-container-low p-3.5">
              {activeReturn.status === 'VALIDATED' && (
                <button type="button" onClick={() => submitReviewMut.mutate(activeReturn.id)} className="h-8 rounded-full bg-indigo-600 px-4 font-bold text-white">
                  Request Accountant Review
                </button>
              )}
              {(activeReturn.status === 'PENDING_REVIEW' || activeReturn.status === 'VALIDATED') && (
                <button type="button" onClick={() => approveMut.mutate(activeReturn.id)} className="h-8 rounded-full bg-emerald-600 px-4 font-bold text-white">
                  Approve for Filing
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const svc = d?.services.find((s) => s.id === (activeReturn.returnType === 'ANNUAL_TOI' ? 'annual-toi-efiling' : 'monthly-efiling')) ?? d?.services[0];
                  if (svc) setLeavingTarget({ service: svc, returnId: activeReturn.id });
                }}
                className="inline-flex h-8 items-center gap-1 rounded-full bg-[#141b2d] px-4 font-bold text-white hover:bg-primary"
              >
                Open Official GDT Portal <Icon name="open_in_new" className="text-[14px]" />
              </button>
              {activeReturn.gdtPortalOpenedAt && (
                <span className="text-[10px] text-outline">Portal opened: {new Date(activeReturn.gdtPortalOpenedAt).toLocaleString()}</span>
              )}
            </div>

            {/* Section C: Officially Confirmed GDT Filing Record */}
            <div className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4">
              <div className="font-bold text-emerald-950">2. Official GDT Filing Confirmation &amp; Receipts</div>
              {activeReturn.officialFilingRef ? (
                <div className="space-y-1 font-code-mono text-emerald-900">
                  <div>Official Ref: <strong>{activeReturn.officialFilingRef}</strong></div>
                  <div>Filed At: {activeReturn.officialFiledAt ? new Date(activeReturn.officialFiledAt).toLocaleString() : '—'}</div>
                  <div>Payment: <strong>{activeReturn.paymentStatus}</strong> {activeReturn.officialPaymentRef ? `(${activeReturn.officialPaymentRef})` : ''}</div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input value={officialRef} onChange={(e) => setOfficialRef(e.target.value)} placeholder="Official GDT Filing Ref # *" className="h-9 rounded-xl bg-white px-3 font-code-mono ring-1 ring-outline-variant/20" />
                  <select value={paymentStatus} onChange={(e) => setPaymentStatus(e.target.value as any)} className="h-9 rounded-xl bg-white px-3 font-semibold ring-1 ring-outline-variant/20">
                    <option value="UNPAID">Filed · Unpaid</option>
                    <option value="PARTIAL">Filed · Partial Payment</option>
                    <option value="PAID">Filed &amp; Paid (GDT e-Payment)</option>
                  </select>
                  <input value={paymentRef} onChange={(e) => setPaymentRef(e.target.value)} placeholder="Official e-Payment Ref (optional)" className="h-9 rounded-xl bg-white px-3 font-code-mono ring-1 ring-outline-variant/20" />
                  <input type="number" value={paidKhr} onChange={(e) => setPaidKhr(e.target.value)} placeholder="Official Paid Amount (KHR)" className="h-9 rounded-xl bg-white px-3 font-code-mono ring-1 ring-outline-variant/20" />
                  <div className="sm:col-span-2 flex justify-end">
                    <button
                      type="button"
                      disabled={confirmFilingMut.isPending || officialRef.trim().length < 3}
                      onClick={() => confirmFilingMut.mutate(activeReturn.id)}
                      className="h-9 rounded-full bg-emerald-600 px-5 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      Record Official Filing Confirmation
                    </button>
                  </div>
                </div>
              )}

              {/* Evidence Upload */}
              <div className="border-t border-emerald-200/70 pt-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold">Official Receipts &amp; Attachments ({activeReturn.attachments.length})</span>
                  <label className="cursor-pointer rounded-full bg-white px-3 py-1 font-bold text-primary shadow-sm ring-1 ring-outline-variant/20 hover:bg-primary hover:text-white">
                    + Attach Receipt
                    <input
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) uploadEvidenceMut.mutate({ returnId: activeReturn.id, file: f, category: 'FILING_RECEIPT' });
                      }}
                    />
                  </label>
                </div>
                {activeReturn.attachments.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {activeReturn.attachments.map((att) => (
                      <li key={att.id} className="flex items-center justify-between rounded-lg bg-white px-3 py-1.5 font-code-mono text-[11px]">
                        <span>{att.originalName}</span>
                        <span className="text-outline">{att.category}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Leaving AutoBooks -> Official GDT Website Interstitial */}
      <Modal open={Boolean(leavingTarget)} onClose={() => setLeavingTarget(null)} title="Leaving AutoBooks — Official GDT Website">
        {leavingTarget && (
          <div className="space-y-4 text-xs">
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-950">
              <div className="flex items-center gap-2 font-bold">
                <Icon name="verified_user" className="text-[18px] text-emerald-600" />
                Official General Department of Taxation Website
              </div>
              <p className="mt-1">
                You are leaving AutoBooks to open <strong>{leavingTarget.service.title}</strong> at{' '}
                <code className="rounded bg-white px-1.5 py-0.5 font-code-mono">{leavingTarget.service.url}</code> in a new browser tab.
              </p>
              <p className="mt-1.5 opacity-90">
                AutoBooks never asks for your GDT username or password. Opening this link does <strong>not</strong> mark your return as filed — return to AutoBooks afterwards to record your official confirmation reference and attach your receipt.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setLeavingTarget(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button
                type="button"
                onClick={() => {
                  if (leavingTarget.returnId) {
                    openGdtMut.mutate({ returnId: leavingTarget.returnId, serviceId: leavingTarget.service.id });
                  } else {
                    window.open(leavingTarget.service.url, '_blank', 'noopener,noreferrer');
                    setLeavingTarget(null);
                  }
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#141b2d] px-5 font-bold text-white hover:bg-primary"
              >
                Continue to tax.gov.kh <Icon name="open_in_new" className="text-[15px]" />
              </button>
            </div>
          </div>
        )}
      </Modal>
    </UserShell>
  );
}
