import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtBytes, fmtDateTime, fmtInt, relativeTime } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { AddonsGrid, PlanCards, PlanCompareTable, PlanRules, type LaunchInfo, type PlanAddon, type PublicPlan } from '@/components/billing/PlanCards';

type Plan = PublicPlan;

/** Higher = more features; matches the server's plan order. */
const PLAN_RANK: Record<string, number> = { free: 0, starter: 1, ab_starter: 1, sme_growth: 2, ab_business: 2, free_trial: 2, ab_pro: 3, enterprise: 4 };
const BUYABLE = ['ab_starter', 'ab_business', 'ab_pro'];

interface PlanUsage {
  products: number;
  warehouses: number;
  branches: number;
  payroll_employees: number;
  social_accounts: number;
  sales_month: number;
  ai_month: number;
  members: number;
}

interface FeatureCatalogModule {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  description: string | null;
  category: string;
  monthlyPriceCents: number;
  annualPriceCents: number;
  isCore: boolean;
  isTrialEligible: boolean;
  dependsOnCodes: string[];
  includedInPlans: string[];
}

interface ModularQuote {
  planCode: string;
  planName: string;
  billingCycle: 'MONTHLY' | 'ANNUAL';
  basePlanPriceCents: number;
  includedModules: string[];
  addonModules: { code: string; name: string; priceCents: number; autoAddedDependency: boolean }[];
  effectiveModules: string[];
  addonsPriceCents: number;
  extraSeats: number;
  extraSeatsPriceCents: number;
  subtotalCents: number;
  discountCents: number;
  appliedPromo: { code: string; name: string; discountType: string; discountValue: number; discountCents: number } | null;
  promoError: string | null;
  totalPriceCents: number;
  annualSavingsCents: number;
}

interface BillingData {
  subscription: {
    id: string;
    status: string;
    billingCycle: 'MONTHLY' | 'ANNUAL';
    readOnly: boolean;
    trialStartsAt?: string | null;
    trialEndsAt: string | null;
    trialDaysRemaining: number;
    currentPeriodStart?: string;
    currentPeriodEnd: string;
    gracePeriodEndsAt: string | null;
    retentionDays: number;
    cancelAtPeriodEnd: boolean;
    suspendReason: string | null;
    plan: Plan;
  };
  entitlements: Record<string, number | boolean | string[]> & { maxMembers: number; maxUploadsPerMonth: number; maxEtlRunsPerMonth: number; maxAiRequestsPerMonth: number; maxStorageMb: number; maxDashboards: number };
  quotas?: Record<string, unknown>;
  planUsage?: PlanUsage;
  modules?: Record<string, { code: string; name: string; nameKm?: string | null; enabled: boolean; readOnly: boolean; source: string; reason: string | null }>;
  enabledModules?: string[];
  extraSeats?: number;
  pendingChange?: { planCode?: string; effectiveAt?: string; effectiveModules?: string[] } | null;
  usage: {
    periodKey: string;
    uploadsUsed: number;
    aiRequestsUsed: number;
    etlRunsUsed: number;
    storageBytes: number;
    dashboardsUsed: number;
    membersUsed: number;
  };
  invoices: {
    id: string;
    invoiceNumber: string;
    amountCents: number;
    currency: string;
    status: string;
    billingCycle: string;
    planCode: string | null;
    selectedModules?: string[] | null;
    extraSeats?: number;
    attemptCount: number;
    lastError: string | null;
    paidAt: string | null;
    createdAt: string;
  }[];
  notifications: { id: string; type: string; message: string; readAt: string | null; createdAt: string }[];
  history?: { id: string; action: string; details: Record<string, unknown> | null; createdAt: string; actor: { name: string; email: string } | null }[];
}

function UsageBar({ icon, label, used, limit, unit, color, km }: { icon: string; label: string; used: number; limit: number; unit?: string; color: string; km?: boolean }) {
  const unlimited = limit < 0;
  if (limit === 0 && used === 0) {
    return (
      <div className="flex flex-col gap-2 rounded-2xl bg-surface-container-lowest p-4 opacity-70 shadow-sm ring-1 ring-outline-variant/15">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-2 text-xs font-bold text-on-surface">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-300 text-white">
              <Icon name={icon} className="text-[16px]" />
            </span>
            {label}
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-outline">
            <Icon name="lock" className="text-[13px]" /> {km ? 'មិនមានក្នុងគម្រោង' : 'Not in your plan'}
          </span>
        </div>
        <div className="h-2 w-full rounded-full bg-surface-container-low" />
      </div>
    );
  }
  const pct = unlimited ? 12 : Math.min(100, limit > 0 ? Math.round((used / limit) * 100) : 100);
  const nearLimit = !unlimited && pct >= 85;

  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-2 text-xs font-bold text-on-surface">
          <span className={cx('flex h-7 w-7 items-center justify-center rounded-lg text-white', color)}>
            <Icon name={icon} className="text-[16px]" />
          </span>
          {label}
        </span>
        <span className={cx('font-code-mono text-xs font-bold', nearLimit ? 'text-error' : 'text-on-surface')}>
          {unit ? `${used} ${unit}` : fmtInt(used)} / {unlimited ? '∞' : unit ? `${limit} ${unit}` : fmtInt(limit)}
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-surface-container-low">
        <div className={cx('h-full rounded-full transition-all', nearLimit ? 'bg-error' : color)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function statusLabel(status: string, km: boolean) {
  const m: Record<string, [string, string]> = {
    ACTIVE: ['Active', 'សកម្ម'],
    TRIALING: ['Trial', 'សាកល្បង'],
    PAST_DUE: ['Payment due', 'ដល់ពេលបង់'],
    EXPIRED: ['Expired', 'ផុតកំណត់'],
    CANCELED: ['Canceled', 'បានបោះបង់'],
    SUSPENDED: ['Suspended', 'ផ្អាក'],
  };
  const v = m[status];
  return v ? (km ? v[1] : v[0]) : status;
}

export default function BillingPage() {
  const navigate = useNavigate();
  const activeCompany = useActiveCompany();
  const qc = useQueryClient();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const [tab, setTab] = useState<'plans' | 'compare' | 'usage' | 'history'>('plans');
  const [cycle, setCycle] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [builderPlan, setBuilderPlan] = useState<string>('ab_business');
  const [showBuilder, setShowBuilder] = useState(false);
  const [selectedModules, setSelectedModules] = useState<string[]>([]);
  const [extraSeats, setExtraSeats] = useState(0);
  const [promoInput, setPromoInput] = useState('');
  const [appliedPromoCode, setAppliedPromoCode] = useState('');

  const billingQ = useQuery({
    queryKey: ['subscriptions', 'current', activeCompany?.id],
    queryFn: () => api<BillingData>('/subscriptions/current'),
  });
  const plansQ = useQuery({
    queryKey: ['public', 'plans'],
    queryFn: () => api<{ items: Plan[]; trialDays: number; addons: PlanAddon[]; khrPerUsd?: number; launch?: LaunchInfo }>('/public/plans'),
  });
  const catalogQ = useQuery({
    queryKey: ['subscriptions', 'catalog', activeCompany?.id],
    queryFn: () => api<{ modules: FeatureCatalogModule[]; seatPricing: { extraSeatMonthlyCents: number; extraSeatAnnualCents: number } }>('/subscriptions/catalog'),
  });
  const quoteQ = useQuery({
    queryKey: ['subscriptions', 'quote', builderPlan, cycle, selectedModules, extraSeats, appliedPromoCode],
    queryFn: () =>
      api<{ quote: ModularQuote }>('/subscriptions/quote', {
        method: 'POST',
        body: {
          planCode: builderPlan,
          billingCycle: cycle,
          selectedModules,
          extraSeats,
          promoCode: appliedPromoCode || undefined,
        },
      }),
    enabled: Boolean(activeCompany?.id),
  });

  const checkoutMut = useMutation({
    mutationFn: () =>
      api<{ invoice: { id: string; invoiceNumber: string } }>('/subscriptions/checkout', {
        method: 'POST',
        body: {
          planCode: builderPlan,
          billingCycle: cycle,
          selectedModules,
          extraSeats,
          promoCode: appliedPromoCode || undefined,
        },
      }),
    onSuccess: (res) => {
      toast.success(km ? `វិក្កយបត្រ ${res.invoice.invoiceNumber} ត្រូវបានបង្កើត — សូមបញ្ជាក់ការទូទាត់ខាងក្រោម` : `Invoice ${res.invoice.invoiceNumber} created — authorize verified payment to activate`);
      setTab('history');
      void qc.invalidateQueries({ queryKey: ['subscriptions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const retryInvMut = useMutation({
    mutationFn: ({ invoiceId, simulateFail }: { invoiceId: string; simulateFail?: boolean }) =>
      api(`/subscriptions/invoices/${invoiceId}/retry`, { method: 'POST', body: { simulateFail } }),
    onSuccess: (_res, vars) => {
      toast.success(vars.simulateFail ? 'Simulated payment decline recorded (PAST_DUE)' : 'Payment verified — modular subscription activated!');
      void qc.invalidateQueries({ queryKey: ['subscriptions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const changeReqMut = useMutation({
    mutationFn: (target?: string) =>
      api('/subscriptions/change-request', {
        method: 'POST',
        body: target ? { planCode: target, billingCycle: cycle, selectedModules: [], extraSeats: 0 } : { planCode: builderPlan, billingCycle: cycle, selectedModules, extraSeats },
      }),
    onSuccess: () => {
      toast.success(km ? 'ការផ្លាស់ប្តូរកញ្ចប់ត្រូវបានកំណត់ពេលសម្រាប់ការបន្តជុំបន្ទាប់' : 'Subscription change scheduled for next renewal — existing data and seats preserved');
      void qc.invalidateQueries({ queryKey: ['subscriptions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const cancelMut = useMutation({
    mutationFn: () => api('/subscriptions/cancel', { method: 'POST', body: { immediate: false } }),
    onSuccess: () => {
      toast.info(km ? 'កញ្ចប់សេវានឹងត្រូវបញ្ចប់នៅចុងបញ្ចប់នៃរយៈពេលបច្ចុប្បន្ន' : 'Subscription will cancel at the end of the current paid period');
      void qc.invalidateQueries({ queryKey: ['subscriptions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toggleBuilderModule = (code: string) =>
    setSelectedModules((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));

  const goToKhqrCheckout = (planCode: string, mods: string[], seats: number, promo?: string) => {
    const qs = new URLSearchParams({ plan: planCode, cycle });
    if (mods.length > 0) qs.set('modules', mods.join(','));
    if (seats > 0) qs.set('seats', String(seats));
    if (promo) qs.set('promo', promo);
    navigate(`/app/checkout?${qs.toString()}`);
  };

  const d = billingQ.data;
  const sub = d?.subscription;
  const ent = d?.entitlements;
  const u = d?.usage;
  const plans = plansQ.data?.items ?? [];
  const khrRate = plansQ.data?.khrPerUsd ?? 4100;
  const catalogMods = catalogQ.data?.modules ?? [];
  const effectiveSeatLimit = ent ? (ent.maxMembers < 0 ? -1 : ent.maxMembers + (d?.extraSeats ?? 0)) : 0;
  const planName = (code?: string | null) => {
    const p = plans.find((x) => x.code === code) ?? (sub?.plan.code === code ? sub?.plan : undefined);
    if (!p) return code === 'free' ? (km ? 'ឥតគិតថ្លៃ' : 'Free') : code ?? '';
    return km && p.nameKm ? p.nameKm : p.name;
  };
  const builderPlans = [...BUYABLE, ...(sub && !BUYABLE.includes(sub.plan.code) && sub.plan.code !== 'free' && !sub.plan.isCustomPrice && sub.status !== 'TRIALING' ? [sub.plan.code] : [])];
  const currentRank = sub ? (sub.status === 'TRIALING' ? -1 : PLAN_RANK[sub.plan.code] ?? 0) : 0;
  const paidActive = Boolean(sub && sub.status === 'ACTIVE' && sub.plan.code !== 'free');
  const planAction = (p: Plan, isCurrent: boolean) => {
    const btn = 'inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full text-xs font-bold shadow-sm';
    if (p.isCustomPrice) {
      return (
        <a href="/autobooks#contact" className={cx(btn, 'bg-surface-container text-on-surface hover:bg-surface-container-high')}>
          <Icon name="call" className="text-[16px]" /> {km ? 'ទាក់ទងយើង' : 'Contact us'}
        </a>
      );
    }
    if (p.code === 'free') {
      if (isCurrent) return <span className={cx(btn, 'bg-surface-container-low text-outline shadow-none')}>{km ? 'កំពុងប្រើ' : 'Current plan'}</span>;
      if (!paidActive) return <span className={cx(btn, 'bg-surface-container-low text-outline shadow-none')}>{km ? 'ប្តូរដោយស្វ័យប្រវត្តិ' : 'Used when a plan ends'}</span>;
      return (
        <button
          type="button"
          disabled={changeReqMut.isPending || d?.pendingChange?.planCode === 'free'}
          onClick={() => changeReqMut.mutate('free')}
          className={cx(btn, 'bg-surface-container text-on-surface hover:bg-surface-container-high disabled:opacity-60')}
        >
          {d?.pendingChange?.planCode === 'free' ? (km ? 'បានកំណត់ពេល' : 'Scheduled') : km ? 'ប្តូរទៅឥតគិតថ្លៃនៅចុងរយៈពេល' : 'Move to Free at period end'}
        </button>
      );
    }
    const rank = PLAN_RANK[p.code] ?? 0;
    if (paidActive && !isCurrent && rank < currentRank) {
      return (
        <button
          type="button"
          disabled={changeReqMut.isPending}
          onClick={() => changeReqMut.mutate(p.code)}
          className={cx(btn, 'bg-surface-container text-on-surface hover:bg-surface-container-high')}
        >
          {km ? 'ប្តូរនៅចុងរយៈពេល' : 'Switch at period end'}
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={() => goToKhqrCheckout(p.code, [], 0)}
        className={cx(btn, p.recommended || isCurrent ? 'bg-primary text-on-primary hover:bg-primary/90' : 'bg-surface-container text-on-surface hover:bg-surface-container-high')}
      >
        <Icon name="qr_code_2" className="text-[16px]" />
        {isCurrent ? (km ? 'បន្តតាម KHQR' : 'Renew with KHQR') : km ? 'ដំឡើងតាម KHQR' : 'Upgrade with KHQR'}
      </button>
    );
  };

  return (
    <UserShell breadcrumb={km ? 'ការជាវ និងគម្រោងសេវា' : 'Billing & Modular Plans'}>
      <div className={cx('mx-auto flex w-full max-w-6xl flex-col gap-6 px-space-lg py-space-xl', km && 'font-khmer')}>
        {billingQ.isLoading ? (
          <Skeleton className="h-48 rounded-3xl" />
        ) : billingQ.isError || !d || !sub || !ent || !u ? (
          <ErrorState error={billingQ.error} onRetry={() => billingQ.refetch()} title="Could not load subscription" />
        ) : (
          <>
            <AdminHero
              icon="credit_card"
              title={km && sub.plan.nameKm ? sub.plan.nameKm : sub.plan.name}
              badge={
                <span
                  className={cx(
                    'rounded-full px-3 py-0.5 text-xs font-bold uppercase',
                    sub.status === 'ACTIVE'
                      ? 'bg-emerald-500/25 text-emerald-200'
                      : sub.status === 'TRIALING'
                        ? 'bg-sky-500/25 text-sky-200'
                        : 'bg-rose-500/25 text-rose-200',
                  )}
                >
                  {statusLabel(sub.status, km)}
                  {sub.status === 'TRIALING' ? (km ? ` · នៅសល់ ${sub.trialDaysRemaining} ថ្ងៃ` : ` · ${sub.trialDaysRemaining}d left`) : ''}
                </span>
              }
              actions={
                <>
                  <div className="inline-flex rounded-full bg-white/10 p-1">
                    {(['MONTHLY', 'ANNUAL'] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setCycle(c)}
                        className={cx('rounded-full px-3.5 py-1 text-xs font-semibold transition-colors', cycle === c ? 'bg-white text-[#141b2d]' : 'text-white/75')}
                      >
                        {c === 'MONTHLY' ? (km ? 'ប្រចាំខែ' : 'Monthly') : km ? 'ប្រចាំឆ្នាំ (បង់ ១០ ខែ)' : 'Yearly (pay 10 months)'}
                      </button>
                    ))}
                  </div>
                  {sub.status === 'ACTIVE' && !sub.cancelAtPeriodEnd && sub.plan.code !== 'free' && (
                    <button
                      type="button"
                      onClick={() => cancelMut.mutate()}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-4 text-xs font-semibold text-white hover:bg-rose-500/30"
                    >
                      <Icon name="cancel" className="text-[16px]" /> {km ? 'បោះបង់' : 'Cancel'}
                    </button>
                  )}
                </>
              }
              stats={[
                { icon: 'extension', label: km ? 'ម៉ូឌុលសកម្ម' : 'Active Modules', value: `${d.enabledModules?.length ?? 0}/${catalogMods.length || 11}`, color: 'bg-indigo-400/20 text-indigo-200' },
                { icon: 'group', label: km ? 'សមាជិកក្រុម' : 'Team Seats', value: `${u.membersUsed}/${effectiveSeatLimit < 0 ? '∞' : effectiveSeatLimit}`, color: 'bg-sky-500/20 text-sky-300' },
                {
                  icon: 'calendar_today',
                  label: sub.status === 'TRIALING' ? (km ? 'ផុតកំណត់សាកល្បង' : 'Trial ends') : sub.plan.code === 'free' ? (km ? 'គម្រោង' : 'Plan') : km ? 'បន្តសុពលភាព' : 'Renews on',
                  value:
                    sub.plan.code === 'free' && sub.status === 'ACTIVE'
                      ? km ? 'ឥតគិតថ្លៃ' : 'Free'
                      : new Date(sub.status === 'TRIALING' && sub.trialEndsAt ? sub.trialEndsAt : sub.currentPeriodEnd).toLocaleDateString(),
                  color: 'bg-amber-500/20 text-amber-300',
                },
                {
                  icon: 'point_of_sale',
                  label: km ? 'ការលក់ខែនេះ' : 'Sales this month',
                  value: `${d.planUsage?.sales_month ?? 0}/${Number(ent.maxSalesPerMonth ?? -1) < 0 ? '∞' : ent.maxSalesPerMonth}`,
                  color: 'bg-emerald-500/20 text-emerald-300',
                },
              ]}
            />

            {/* Read-Only / Trial Expiration Alert */}
            {sub.readOnly && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-error/30 bg-error-container/70 px-5 py-3.5 text-on-error-container">
                <div className="flex items-center gap-3 text-sm font-semibold">
                  <Icon name="lock" className="text-[22px] text-error" />
                  <span>
                    {km
                      ? `ស្ថានភាពអានប៉ុណ្ណោះ (${sub.status})។ ទិន្នន័យប្រវត្តិសាស្ត្រ និងការនាំចេញនៅតែអាចប្រើបាន។ សូមជ្រើសរើសកញ្ចប់ខាងក្រោមដើម្បីបន្តប្រតិបត្តិការ។`
                      : `Read-only mode (${sub.status}). Historical records, dashboards & exports remain preserved${sub.gracePeriodEndsAt ? ` through ${new Date(sub.gracePeriodEndsAt).toLocaleDateString()}` : ''}. Upgrade below to resume new operations.`}
                  </span>
                </div>
              </div>
            )}

            {sub.status === 'PAST_DUE' && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-amber-900">
                <div className="flex items-center gap-3 text-sm font-semibold">
                  <Icon name="schedule" className="text-[22px] text-amber-600" />
                  <span>
                    {km
                      ? `ដល់ពេលបង់ប្រាក់សម្រាប់គម្រោង ${sub.plan.nameKm ?? sub.plan.name}។ អ្វីៗនៅប្រើបានធម្មតា${sub.gracePeriodEndsAt ? ` រហូតដល់ ${new Date(sub.gracePeriodEndsAt).toLocaleDateString()}` : ''}។ បន្ទាប់មក ក្រុមហ៊ុននឹងប្តូរទៅគម្រោងឥតគិតថ្លៃ។`
                      : `Payment for your ${sub.plan.name} plan is due. Everything keeps working${sub.gracePeriodEndsAt ? ` until ${new Date(sub.gracePeriodEndsAt).toLocaleDateString()}` : ''}; after that the company moves to Free.`}
                  </span>
                </div>
                {sub.plan.code !== 'free' && !sub.plan.isCustomPrice && (
                  <button
                    type="button"
                    onClick={() => goToKhqrCheckout(sub.plan.code, [], 0)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full bg-amber-600 px-4 text-xs font-bold text-white hover:bg-amber-700"
                  >
                    <Icon name="qr_code_2" className="text-[16px]" /> {km ? 'បង់ឥឡូវ' : 'Pay now'}
                  </button>
                )}
              </div>
            )}

            {/* Scheduled Renewal Change Notice */}
            {d.pendingChange?.planCode && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-indigo-50 px-4 py-3 text-xs font-semibold text-indigo-900 ring-1 ring-indigo-200">
                <span className="inline-flex items-center gap-2">
                  <Icon name="event_repeat" className="text-[18px] text-indigo-600" />
                  {km ? 'ប្តូរទៅ ' : 'Changing to '}
                  <strong>{planName(d.pendingChange.planCode)}</strong>
                  {km ? ' នៅថ្ងៃ ' : ' on '}
                  {d.pendingChange.effectiveAt ? new Date(d.pendingChange.effectiveAt).toLocaleDateString() : km ? 'ការបន្តបន្ទាប់' : 'next renewal'}
                  {km ? '។ គម្រោងបច្ចុប្បន្ននៅប្រើបានរហូតដល់ពេលនោះ។' : '. Your current plan keeps working until then.'}
                </span>
              </div>
            )}

            {/* Notifications */}
            {d.notifications.filter((n) => !n.readAt).length > 0 && (
              <div className="space-y-2">
                {d.notifications
                  .filter((n) => !n.readAt)
                  .slice(0, 2)
                  .map((n) => (
                    <div key={n.id} className="flex items-center justify-between gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900 ring-1 ring-amber-200">
                      <span className="inline-flex items-center gap-2">
                        <Icon name="notifications_active" className="text-[18px] text-amber-600" />
                        {n.message}
                      </span>
                      <span className="font-code-mono text-[11px] text-amber-700">{relativeTime(n.createdAt)}</span>
                    </div>
                  ))}
              </div>
            )}

            {/* Section Navigation Pills */}
            <div className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-surface-container-lowest p-1.5 shadow-sm ring-1 ring-outline-variant/15">
              {(
                [
                  ['plans', 'workspace_premium', km ? 'គម្រោង' : 'Plans'],
                  ['compare', 'compare', km ? 'ប្រៀបធៀបគម្រោង' : 'Compare plans'],
                  ['usage', 'speed', km ? 'គម្រោង និងការប្រើប្រាស់' : 'Plan and usage'],
                  ['history', 'receipt_long', km ? 'វិក្កយបត្រ និងប្រវត្តិ' : 'Invoices & History'],
                ] as const
              ).map(([id, icon, lbl]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition',
                    tab === id ? 'bg-primary text-white shadow-sm' : 'text-on-surface-variant hover:bg-surface-container-low',
                  )}
                >
                  <Icon name={icon} className="text-[16px]" />
                  {lbl}
                </button>
              ))}
            </div>

            {/* ═══════════════ TAB 1: REDESIGNED PLANS & MODULAR BUILDER ═══════════════ */}
            {tab === 'plans' && (
              <div className="space-y-6">
                <section>
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Icon name="workspace_premium" className="text-[20px] text-primary" />
                      <h2 className="text-lg font-bold text-on-surface">{km ? 'គម្រោង AutoBooks' : 'AutoBooks plans'}</h2>
                    </div>
                    <span className="text-xs text-outline">{km ? `តម្លៃជាដុល្លារ និងរៀល (១ ដុល្លារ = ${khrRate.toLocaleString('en-US')} ៛) · ប្រចាំឆ្នាំ = បង់ ១០ ខែ` : `Prices in US dollars and riel ($1 = ${khrRate.toLocaleString('en-US')} ៛) · yearly = pay 10 months`}</span>
                  </div>
                  <div className="pt-3">
                    <PlanCards
                      plans={plans}
                      cycle={cycle}
                      km={km}
                      khrPerUsd={khrRate}
                      launch={sub.status === 'TRIALING' || sub.plan.code === 'free' || sub.plan.code === 'free_trial' ? plansQ.data?.launch : null}
                      currentCode={sub.status === 'TRIALING' ? null : sub.plan.code}
                      renderAction={planAction}
                    />
                  </div>
                  {sub.plan.code !== 'free' && !plans.some((p) => p.code === sub.plan.code) && sub.status !== 'TRIALING' && (
                    <p className="mt-3 rounded-2xl bg-surface-container-low px-4 py-2.5 text-xs text-on-surface-variant">
                      {km
                        ? `អ្នកនៅលើគម្រោងចាស់ "${sub.plan.nameKm ?? sub.plan.name}"។ វានៅដដែល (តម្លៃ និងដែនកំណត់ដូចមុន) រហូតដល់អ្នកជ្រើសគម្រោងថ្មី។`
                        : `You are on the old plan "${sub.plan.name}". It stays as it is (same price and limits) until you choose a new plan.`}
                      {!sub.plan.isCustomPrice && (
                        <button type="button" onClick={() => goToKhqrCheckout(sub.plan.code, [], 0)} className="ml-2 font-bold text-primary hover:underline">
                          {km ? 'បន្តគម្រោងចាស់' : 'Renew old plan'}
                        </button>
                      )}
                    </p>
                  )}
                </section>

                <section>
                  <div className="mb-3 flex items-center gap-2">
                    <Icon name="add_shopping_cart" className="text-[20px] text-primary" />
                    <h2 className="text-base font-bold text-on-surface">{km ? 'បន្ថែម' : 'Add-ons'}</h2>
                    <span className="text-xs text-outline">{km ? 'អ្នកប្រើបន្ថែមអាចបន្ថែមពេលបង់ · ផ្សេងទៀតសូមទាក់ទងយើង' : 'Extra users can be added at checkout · ask us for the others'}</span>
                  </div>
                  <AddonsGrid addons={plansQ.data?.addons ?? []} km={km} khrPerUsd={khrRate} />
                </section>

                <section>
                  <PlanRules km={km} trialDays={plansQ.data?.trialDays ?? 14} />
                </section>

                <button
                  type="button"
                  onClick={() => setShowBuilder((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:underline"
                >
                  <Icon name={showBuilder ? 'expand_less' : 'tune'} className="text-[16px]" />
                  {km ? 'បន្ថែមម៉ូឌុល ឬអ្នកប្រើទៅគម្រោង' : 'Add a module or extra users to a plan'}
                </button>

                {/* Modular Plan Configurator & Feature Marketplace */}
                {catalogQ.data && showBuilder && (
                  <section className="rounded-3xl bg-surface-container-lowest p-6 shadow-sm ring-1 ring-primary/20">
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <Icon name="tune" className="text-[20px] text-primary" />
                          <h2 className="text-lg font-bold text-on-surface">{km ? 'បន្ថែមម៉ូឌុល និងអ្នកប្រើ' : 'Add modules and users'}</h2>
                        </div>
                        <p className="text-xs text-outline">
                          {km
                            ? 'ជ្រើសគម្រោង រួចបន្ថែមម៉ូឌុលដែលមិនទាន់មាន អ្នកប្រើបន្ថែម ឬកូដបញ្ចុះតម្លៃ។'
                            : 'Choose a plan, then add a module it does not include, extra users or a promo code.'}
                        </p>
                      </div>
                      <div className="inline-flex rounded-full bg-surface-container-low p-1">
                        {builderPlans.map((pc) => (
                          <button
                            key={pc}
                            type="button"
                            onClick={() => setBuilderPlan(pc)}
                            className={cx('rounded-full px-3.5 py-1 text-xs font-bold transition', builderPlan === pc ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant')}
                          >
                            {planName(pc)}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                      <div className="lg:col-span-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {catalogMods.map((mod) => {
                          const included = mod.includedInPlans.includes(builderPlan);
                          const checked = included || selectedModules.includes(mod.code);
                          const priceCents = cycle === 'ANNUAL' ? mod.annualPriceCents : mod.monthlyPriceCents;
                          return (
                            <button
                              key={mod.code}
                              type="button"
                              disabled={included}
                              onClick={() => toggleBuilderModule(mod.code)}
                              className={cx(
                                'flex items-start justify-between gap-2 rounded-2xl border p-3.5 text-left text-xs transition',
                                checked ? 'border-primary bg-primary/[0.04]' : 'border-outline-variant/25 hover:bg-surface-container-low/50',
                                included && 'opacity-85 cursor-default',
                              )}
                            >
                              <div className="min-w-0">
                                <div className="font-bold text-on-surface">{km && mod.nameKm ? mod.nameKm : mod.name}</div>
                                {mod.description && <div className="mt-0.5 line-clamp-2 text-[10px] text-outline">{mod.description}</div>}
                                {mod.dependsOnCodes.length > 0 && (
                                  <div className="mt-1 font-code-mono text-[10px] text-indigo-700">Requires: {mod.dependsOnCodes.join(', ')}</div>
                                )}
                              </div>
                              <span
                                className={cx(
                                  'shrink-0 rounded-full px-2.5 py-0.5 font-code-mono text-[10px] font-bold',
                                  included ? 'bg-emerald-100 text-emerald-800' : checked ? 'bg-primary text-white' : 'bg-surface-container-low text-on-surface-variant',
                                )}
                              >
                                {included ? (km ? 'រួមបញ្ចូល' : 'Included') : `+$${(priceCents / 100).toFixed(0)}/${cycle === 'ANNUAL' ? 'yr' : 'mo'}`}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Authoritative Server Quote Summary */}
                      <div className="flex flex-col justify-between gap-4 rounded-2xl bg-surface-container-low/70 p-4 text-xs ring-1 ring-outline-variant/15">
                        <div className="space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-on-surface">{km ? 'បន្ថែមចំនួនសមាជិក' : 'Extra Team Seats'}</span>
                            <div className="inline-flex items-center gap-2">
                              <button type="button" onClick={() => setExtraSeats((s) => Math.max(0, s - 1))} className="h-7 w-7 rounded-full bg-white font-bold ring-1 ring-outline-variant/30">−</button>
                              <span className="w-6 text-center font-code-mono font-bold">{extraSeats}</span>
                              <button type="button" onClick={() => setExtraSeats((s) => Math.min(200, s + 1))} className="h-7 w-7 rounded-full bg-white font-bold ring-1 ring-outline-variant/30">+</button>
                            </div>
                          </div>

                          {/* Promo Code Input */}
                          <div className="flex gap-1.5">
                            <input
                              value={promoInput}
                              onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                              placeholder={km ? 'កូដបញ្ចុះតម្លៃ (Promo)...' : 'Promo code (optional)'}
                              className="h-8 flex-1 rounded-xl bg-white px-2.5 font-code-mono text-[11px] ring-1 ring-outline-variant/30 focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                            <button
                              type="button"
                              onClick={() => setAppliedPromoCode(promoInput.trim().toUpperCase())}
                              className="h-8 rounded-xl bg-on-surface px-3 text-[11px] font-bold text-white hover:opacity-90"
                            >
                              Apply
                            </button>
                          </div>
                          {quoteQ.data?.quote.promoError && <div className="text-[11px] font-semibold text-error">{quoteQ.data.quote.promoError}</div>}

                          {quoteQ.data?.quote && (
                            <div className="space-y-1.5 border-t border-outline-variant/15 pt-3">
                              <div className="flex justify-between">
                                <span className="text-outline">{quoteQ.data.quote.planName} ({cycle})</span>
                                <span className="font-code-mono font-bold">${(quoteQ.data.quote.basePlanPriceCents / 100).toFixed(2)}</span>
                              </div>
                              {quoteQ.data.quote.addonModules.map((a) => (
                                <div key={a.code} className="flex justify-between text-[11px]">
                                  <span className="text-outline">+ {a.name}{a.autoAddedDependency ? ' (dep)' : ''}</span>
                                  <span className="font-code-mono font-semibold">${(a.priceCents / 100).toFixed(2)}</span>
                                </div>
                              ))}
                              {quoteQ.data.quote.extraSeats > 0 && (
                                <div className="flex justify-between text-[11px]">
                                  <span className="text-outline">+ {quoteQ.data.quote.extraSeats} extra seat(s)</span>
                                  <span className="font-code-mono font-semibold">${(quoteQ.data.quote.extraSeatsPriceCents / 100).toFixed(2)}</span>
                                </div>
                              )}
                              {quoteQ.data.quote.appliedPromo && (
                                <div className="flex justify-between text-[11px] font-bold text-emerald-700">
                                  <span>Promo ({quoteQ.data.quote.appliedPromo.code})</span>
                                  <span className="font-code-mono">−${(quoteQ.data.quote.discountCents / 100).toFixed(2)}</span>
                                </div>
                              )}
                              <div className="flex items-baseline justify-between border-t border-outline-variant/20 pt-2.5">
                                <span className="font-bold text-on-surface">Total ({cycle === 'ANNUAL' ? 'Annual' : 'Monthly'})</span>
                                <span className="font-code-mono text-lg font-black text-primary">
                                  ${(quoteQ.data.quote.totalPriceCents / 100).toFixed(2)}
                                </span>
                              </div>
                              {quoteQ.data.quote.annualSavingsCents > 0 && (
                                <div className="text-right font-semibold text-emerald-700">
                                  Save ${(quoteQ.data.quote.annualSavingsCents / 100).toFixed(2)} / year
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="space-y-2">
                          <button
                            type="button"
                            onClick={() => goToKhqrCheckout(builderPlan, selectedModules, extraSeats, quoteQ.data?.quote.appliedPromo?.code)}
                            className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-primary text-xs font-bold text-white shadow-sm hover:bg-primary/90"
                          >
                            <Icon name="qr_code_2" className="text-[16px]" />
                            {km ? 'បង់តាម KHQR' : 'Pay with KHQR'}
                          </button>
                          <button
                            type="button"
                            disabled={checkoutMut.isPending}
                            onClick={() => checkoutMut.mutate()}
                            className="inline-flex h-8 w-full items-center justify-center gap-1 rounded-full bg-white text-[11px] font-bold text-on-surface ring-1 ring-outline-variant/30 hover:bg-surface-container"
                          >
                            <Icon name="receipt_long" className="text-[14px]" />
                            {km ? 'បង្កើតវិក្កយបត្រ' : 'Create invoice'}
                          </button>
                          {sub.status === 'ACTIVE' && (
                            <button
                              type="button"
                              disabled={changeReqMut.isPending}
                              onClick={() => changeReqMut.mutate(undefined)}
                              className="inline-flex h-8 w-full items-center justify-center rounded-full text-[11px] font-bold text-primary hover:bg-primary/10"
                            >
                              {km ? 'ប្តូរនៅចុងរយៈពេល' : 'Change at period end'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </section>
                )}
              </div>
            )}

            {/* ═══════════════ TAB 2: PLAN COMPARISON MATRIX ═══════════════ */}
            {tab === 'compare' && (
              <div className="space-y-4">
                <PlanCompareTable plans={plans} km={km} cycle={cycle} khrPerUsd={khrRate} />
                <PlanRules km={km} trialDays={plansQ.data?.trialDays ?? 14} />
              </div>
            )}

            {/* ═══════════════ TAB 3: USAGE OVERVIEW & MODULE ACCESS ═══════════════ */}
            {tab === 'usage' && (
              <div className="space-y-6">
                <section>
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Icon name="speed" className="text-[20px] text-primary" />
                      <h2 className="text-lg font-bold text-on-surface">{km ? `គម្រោង និងការប្រើប្រាស់ (${u.periodKey})` : `Plan and usage (${u.periodKey})`}</h2>
                    </div>
                    <span className="font-code-mono text-xs text-outline">{fmtBytes(u.storageBytes)} stored</span>
                  </div>
 {d.planUsage && (
                    <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <UsageBar icon="group" label={km ? 'អ្នកប្រើ' : 'Users'} used={d.planUsage.members} limit={effectiveSeatLimit} km={km} color="bg-amber-500" />
                      <UsageBar icon="store" label={km ? 'សាខា' : 'Branches'} used={d.planUsage.branches} limit={Number(ent.maxBranches ?? -1)} km={km} color="bg-sky-500" />
                      <UsageBar icon="warehouse" label={km ? 'ឃ្លាំង' : 'Warehouses'} used={d.planUsage.warehouses} limit={Number(ent.maxWarehouses ?? -1)} km={km} color="bg-indigo-500" />
                      <UsageBar icon="inventory_2" label={km ? 'ទំនិញ' : 'Products'} used={d.planUsage.products} limit={Number(ent.maxProducts ?? -1)} km={km} color="bg-teal-500" />
                      <UsageBar icon="point_of_sale" label={km ? 'ការលក់ខែនេះ' : 'Sales this month'} used={d.planUsage.sales_month} limit={Number(ent.maxSalesPerMonth ?? -1)} km={km} color="bg-emerald-500" />
                      <UsageBar icon="badge" label={km ? 'បុគ្គលិកបើកប្រាក់ខែ' : 'Staff on payroll'} used={d.planUsage.payroll_employees} limit={Number(ent.maxPayrollEmployees ?? -1)} km={km} color="bg-rose-500" />
                      <UsageBar icon="auto_awesome" label={km ? 'ការឆ្លើយតប AI ខែនេះ' : 'AI replies this month'} used={d.planUsage.ai_month} limit={ent.maxAiRequestsPerMonth} km={km} color="bg-pink-500" />
                      <UsageBar icon="share" label={km ? 'បណ្ដាញសង្គម' : 'Social channels'} used={d.planUsage.social_accounts} limit={Number(ent.maxSocialAccounts ?? -1)} km={km} color="bg-violet-500" />
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <UsageBar icon="upload_file" label="Uploads" used={u.uploadsUsed} limit={ent.maxUploadsPerMonth} color="bg-indigo-500" />
                    <UsageBar icon="schema" label="ETL Runs" used={u.etlRunsUsed} limit={ent.maxEtlRunsPerMonth} color="bg-teal-500" />
                    <UsageBar icon="storage" label="Storage" used={Math.ceil(u.storageBytes / (1024 * 1024))} limit={ent.maxStorageMb} unit="MB" color="bg-emerald-500" />
                    <UsageBar icon="analytics" label="Dashboards" used={u.dashboardsUsed} limit={ent.maxDashboards} color="bg-violet-500" />
                  </div>
                </section>

                {d.modules && (
                  <section className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                    <div className="mb-3 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Icon name="extension" className="text-[20px] text-primary" />
                        <h2 className="text-lg font-bold text-on-surface">{km ? 'សិទ្ធិប្រើប្រាស់ម៉ូឌុលបច្ចុប្បន្ន' : 'Active Module Entitlements'}</h2>
                      </div>
                      <span className="font-code-mono text-xs text-outline">
                        {Object.values(d.modules).filter((m) => m.enabled).length} / {Object.values(d.modules).length} active
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      {Object.values(d.modules).map((m) => (
                        <div key={m.code} className="flex items-center justify-between rounded-2xl bg-surface-container-low/60 px-3.5 py-2.5 text-xs">
                          <span className="font-semibold text-on-surface">{km && m.nameKm ? m.nameKm : m.name}</span>
                          <span
                            className={cx(
                              'rounded-full px-2.5 py-0.5 font-code-mono text-[10px] font-bold',
                              m.enabled ? 'bg-emerald-100 text-emerald-800' : m.readOnly ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-600',
                            )}
                          >
                            {m.enabled ? m.source : m.readOnly ? 'READ-ONLY' : 'LOCKED'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            {/* ═══════════════ TAB 4: INVOICES & SUBSCRIPTION HISTORY ═══════════════ */}
            {tab === 'history' && (
              <div className="space-y-6">
                <section className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                  <div className="mb-3 flex items-center gap-2">
                    <Icon name="receipt_long" className="text-[20px] text-primary" />
                    <h2 className="text-lg font-bold text-on-surface">{km ? 'វិក្កយបត្រការជាវ' : 'Billing Invoices'}</h2>
                  </div>
                  {d.invoices.length === 0 ? (
                    <div className="py-6 text-center text-xs text-outline">No invoices yet</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="border-b border-outline-variant/15 text-xs uppercase text-outline">
                          <tr>
                            <th className="px-3 py-2">Invoice</th>
                            <th className="px-3 py-2">Plan &amp; Modules</th>
                            <th className="px-3 py-2">Amount</th>
                            <th className="px-3 py-2">Status</th>
                            <th className="px-3 py-2 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-outline-variant/10">
                          {d.invoices.map((inv) => (
                            <tr key={inv.id}>
                              <td className="px-3 py-3 font-code-mono text-xs font-bold text-on-surface">{inv.invoiceNumber}</td>
                              <td className="px-3 py-3 text-xs">
                                <div className="font-semibold">{inv.planCode ?? '—'} · {inv.billingCycle}</div>
                                {Array.isArray(inv.selectedModules) && inv.selectedModules.length > 0 && (
                                  <div className="font-code-mono text-[10px] text-outline">{inv.selectedModules.length} modules{inv.extraSeats ? ` · +${inv.extraSeats} seats` : ''}</div>
                                )}
                              </td>
                              <td className="px-3 py-3 font-code-mono text-xs font-bold">${(inv.amountCents / 100).toFixed(2)}</td>
                              <td className="px-3 py-3">
                                <StatusPill status={inv.status === 'PAID' ? 'READY' : inv.status === 'FAILED' ? 'FAILED' : 'QUEUED'} label={inv.status} />
                              </td>
                              <td className="px-3 py-3 text-right">
                                {inv.status !== 'PAID' && (
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={retryInvMut.isPending}
                                      onClick={() => retryInvMut.mutate({ invoiceId: inv.id, simulateFail: false })}
                                      className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700"
                                    >
                                      <Icon name="verified" className="text-[15px]" /> Authorize Pay
                                    </button>
                                    <button
                                      type="button"
                                      disabled={retryInvMut.isPending}
                                      onClick={() => retryInvMut.mutate({ invoiceId: inv.id, simulateFail: true })}
                                      className="inline-flex h-8 items-center gap-1 rounded-full bg-rose-100 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-200"
                                    >
                                      Test Fail
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                  <div className="mb-3 flex items-center gap-2">
                    <Icon name="history" className="text-[20px] text-primary" />
                    <h2 className="text-lg font-bold text-on-surface">{km ? 'ប្រវត្តិផ្លាស់ប្តូរការជាវ' : 'Subscription History'}</h2>
                  </div>
                  {(d.history ?? []).length === 0 ? (
                    <div className="py-6 text-center text-xs text-outline">No subscription lifecycle events recorded yet.</div>
                  ) : (
                    <div className="divide-y divide-outline-variant/10 text-xs">
                      {d.history!.map((h) => (
                        <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                          <div>
                            <span className="font-code-mono font-bold text-primary">{h.action}</span>
                            {h.actor && <span className="ml-2 text-outline">by {h.actor.name}</span>}
                          </div>
                          <span className="font-code-mono text-[11px] text-outline">{fmtDateTime(h.createdAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}
          </>
        )}
      </div>
    </UserShell>
  );
}
