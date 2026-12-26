import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { ErrorState, Icon, Modal, Pagination, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { toast } from '@/stores';
import { SubscriptionDetailDrawer, type WorkspaceDetailResp } from './AdminSubscriptionsDetailDrawer';
import { AdminBakongPaymentsTab } from './AdminBakongPaymentsTab';

interface AdminPlan {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  description: string | null;
  monthlyPriceCents: number;
  annualPriceCents: number;
  isCustomPrice: boolean;
  trialDays: number;
  isActive: boolean;
  isPublic: boolean;
  sortOrder: number;
  entitlements: {
    maxWorkspaces?: number;
    maxMembers?: number;
    maxUploadsPerMonth?: number;
    maxFileSizeMb?: number;
    maxStorageMb?: number;
    maxDashboards?: number;
    maxAiRequestsPerMonth?: number;
    maxEtlRunsPerMonth?: number;
    maxPayrollRunsPerMonth?: number;
    maxSocialPostsPerMonth?: number;
    maxDocumentsPerMonth?: number;
    scheduledRefreshes?: boolean;
    apiConnections?: boolean;
    customDashboardEditing?: boolean;
    advancedRbac?: boolean;
    exportFormats?: string[];
  };
}

interface AdminSubRow {
  id: string;
  companyId: string;
  companyName: string;
  companySlug: string;
  owner: { id: string; name: string; email: string };
  planCode: string;
  planName: string;
  status: string;
  billingCycle: 'MONTHLY' | 'ANNUAL';
  monthlyAmountCents: number;
  trialEndsAt: string | null;
  currentPeriodEnd: string;
  effectiveEnd: string;
  suspendReason: string | null;
  canExtendTrial: boolean;
  usage: { uploads: number; aiRequests: number; etlRuns: number; storageBytes: number };
}

interface AdminOverviewResp {
  metrics: {
    mrrCents: number;
    arrCents: number;
    collectedRevenue30dCents: number;
    totalWorkspaces: number;
    activePaid: number;
    trialing: number;
    trialsExpiring7d: number;
    expired: number;
    canceled: number;
    pastDue: number;
    suspended: number;
    trialConversionRate: number;
  };
  plans: AdminPlan[];
  subscribers: AdminSubRow[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

type ConfirmAction =
  | { kind: 'extend'; companyId: string; companyName: string }
  | { kind: 'changePlan'; companyId: string; companyName: string; currentPlanCode: string; currentCycle: 'MONTHLY' | 'ANNUAL' }
  | { kind: 'suspend'; companyId: string; companyName: string }
  | { kind: 'reactivate'; companyId: string; companyName: string };

const DEFAULT_PLAN_FORM = {
  id: '' as string,
  code: '',
  name: '',
  nameKm: '',
  monthlyPrice: '19',
  annualPrice: '190',
  trialDays: '0',
  isActive: true,
  preserveExistingSubscribers: true,
  maxWorkspaces: '5',
  maxMembers: '10',
  maxUploadsPerMonth: '100',
  maxEtlRunsPerMonth: '150',
  maxPayrollRunsPerMonth: '10',
  maxSocialPostsPerMonth: '300',
  maxAiRequestsPerMonth: '50',
  maxDashboards: '30',
  maxStorageMb: '1024',
  scheduledRefreshes: true,
  apiConnections: false,
  customDashboardEditing: true,
  advancedRbac: false,
};

/** Riel per US dollar for plan prices shown in riel and for KHQR plan payments in riel. */
type LaunchOfferResponse = {
  state: { active: boolean; endedAt: string | null };
  progress: {
    weeklySellingShops: number;
    targetWeeklySellingShops: number;
    retention90dPct: number | null;
    retentionCohort: number;
    targetRetention90dPct: number;
    starterSlotsUsed: number;
    starterSlots: number;
  };
  rules: { freeProducts: number; trialDays: number; starterFirstYearCents: number; starterSlots: number; setupFreeShops: number };
};

/** Launch offer (business plan "Launch phase"): on until both targets are met, then the admin moves new shops to the standard plans. */
function LaunchOfferCard({ km }: { km: boolean }) {
  const qc = useQueryClient();
  const launchQ = useQuery({ queryKey: ['admin', 'subscriptions', 'launch-offer'], queryFn: () => api<LaunchOfferResponse>('/admin/subscriptions/launch-offer') });
  const saveMut = useMutation({
    mutationFn: (active: boolean) => api<LaunchOfferResponse>('/admin/subscriptions/launch-offer', { method: 'PUT', body: { active } }),
    onSuccess: (r) => {
      toast.success(
        r.state.active
          ? km ? 'ការផ្តល់ជូនពេលបើកដំណើរការ បានបើក' : 'Launch offer is on'
          : km ? 'ការផ្តល់ជូនបានបញ្ចប់។ ហាងថ្មីប្រើគម្រោងស្តង់ដារ' : 'Launch offer ended. New shops get the standard plans',
      );
      void qc.invalidateQueries({ queryKey: ['admin', 'subscriptions', 'launch-offer'] });
      void qc.invalidateQueries({ queryKey: ['public', 'plans'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = launchQ.data;
  const active = d?.state.active ?? true;
  const p = d?.progress;
  const weeklyMet = Boolean(p && p.weeklySellingShops >= p.targetWeeklySellingShops);
  const retentionMet = Boolean(p && p.retention90dPct !== null && p.retention90dPct >= p.targetRetention90dPct);
  const toggle = () => {
    const ask = active
      ? km
        ? 'បញ្ចប់ការផ្តល់ជូនពេលបើកដំណើរការ? ហាងថ្មីនឹងទទួលគម្រោងស្តង់ដារ (សាកល្បង ១៤ ថ្ងៃ, ឥតគិតថ្លៃ ១០០ ទំនិញ / ៣០០ ការលក់)។ ហាងដែលចូលរួចហើយ រក្សាលក្ខខណ្ឌដដែល។'
        : 'End the launch offer? New shops get the standard plans (14-day trial, Free with 100 products and 300 sales a month). Shops that joined already keep their launch terms.'
      : km
        ? 'បើកការផ្តល់ជូនពេលបើកដំណើរការម្ដងទៀត?'
        : 'Turn the launch offer back on?';
    if (window.confirm(ask)) saveMut.mutate(!active);
  };
  const Target = ({ met, label, value }: { met: boolean; label: string; value: string }) => (
    <div className={cx('rounded-2xl px-3 py-2 ring-1', met ? 'bg-emerald-50 ring-emerald-200' : 'bg-surface-container-low ring-outline-variant/20')}>
      <div className="flex items-center gap-1 text-[11px] font-semibold text-outline">
        <Icon name={met ? 'check_circle' : 'radio_button_unchecked'} className={cx('text-[15px]', met ? 'text-emerald-600' : 'text-outline')} />
        {label}
      </div>
      <div className="mt-0.5 font-code-mono text-sm font-bold text-on-surface">{value}</div>
    </div>
  );
  return (
    <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 md:col-span-2 xl:col-span-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className={cx('flex h-10 w-10 items-center justify-center rounded-xl', active ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500')}>
            <Icon name="rocket_launch" className="text-[20px]" />
          </span>
          <div>
            <div className="flex items-center gap-2 text-sm font-bold text-on-surface">
              {km ? 'ការផ្តល់ជូនពេលបើកដំណើរការ' : 'Launch offer'}
              <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600')}>
                {active ? (km ? 'កំពុងបើក' : 'On') : km ? 'បានបញ្ចប់' : 'Ended'}
              </span>
            </div>
            <div className="text-xs text-outline">
              {km
                ? `ឥតគិតថ្លៃ: លក់មិនកំណត់ ទំនិញ ${(d?.rules.freeProducts ?? 1000).toLocaleString('en-US')} លក់ពេលគ្មានអ៊ីនធឺណិត · សាកល្បង ${d?.rules.trialDays ?? 30} ថ្ងៃ · ចាប់ផ្តើម $${(d?.rules.starterFirstYearCents ?? 9000) / 100} ឆ្នាំដំបូង (${d?.rules.starterSlots ?? 100} ហាងដំបូង) · ការរៀបចំឥតគិតថ្លៃ ${d?.rules.setupFreeShops ?? 20} ហាងដំបូង`
                : `Free: unlimited sales, ${(d?.rules.freeProducts ?? 1000).toLocaleString('en-US')} products, offline selling · ${d?.rules.trialDays ?? 30}-day trial · Starter $${(d?.rules.starterFirstYearCents ?? 9000) / 100} first year (first ${d?.rules.starterSlots ?? 100} shops) · free setup for the first ${d?.rules.setupFreeShops ?? 20} shops`}
            </div>
            {!active && d?.state.endedAt && (
              <div className="text-[11px] text-outline">
                {km ? 'បានបញ្ចប់' : 'Ended'} {new Date(d.state.endedAt).toLocaleDateString()}
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          disabled={saveMut.isPending || launchQ.isLoading}
          onClick={toggle}
          className={cx(
            'inline-flex h-9 items-center rounded-full px-4 text-xs font-bold disabled:opacity-40',
            active ? 'bg-surface-container-low text-on-surface ring-1 ring-outline-variant/30 hover:bg-surface-container' : 'bg-primary text-white hover:bg-primary/90',
          )}
        >
          {active ? (km ? 'បញ្ចប់ ហើយប្រើគម្រោងស្តង់ដារ' : 'End and use standard plans') : km ? 'បើកម្ដងទៀត' : 'Turn on again'}
        </button>
      </div>
      {p && (
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Target
            met={weeklyMet}
            label={km ? 'ហាងលក់ក្នុង ៧ ថ្ងៃចុងក្រោយ' : 'Shops selling in the last 7 days'}
            value={`${p.weeklySellingShops} / ${p.targetWeeklySellingShops}`}
          />
          <Target
            met={retentionMet}
            label={km ? 'ហាងនៅលក់ក្រោយ ៩០ ថ្ងៃ' : 'Shops still selling after 90 days'}
            value={p.retention90dPct === null ? (km ? 'មិនទាន់មានទិន្នន័យ' : 'No data yet') : `${p.retention90dPct}% / ${p.targetRetention90dPct}% (${p.retentionCohort} ${km ? 'ហាង' : 'shops'})`}
          />
          <Target
            met={p.starterSlotsUsed >= p.starterSlots}
            label={km ? 'ចាប់ផ្តើម $90 បានប្រើ' : 'Starter $90 places used'}
            value={`${p.starterSlotsUsed} / ${p.starterSlots}`}
          />
        </div>
      )}
      {active && weeklyMet && retentionMet && (
        <div className="mt-2 rounded-2xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900 ring-1 ring-emerald-200">
          {km ? 'គោលដៅទាំងពីរបានសម្រេច។ អ្នកអាចប្តូរហាងថ្មីទៅគម្រោងស្តង់ដារ។' : 'Both targets are met. You can move new shops to the standard plans.'}
        </div>
      )}
    </div>
  );
}

function KhrRateCard({ km }: { km: boolean }) {
  const qc = useQueryClient();
  const rateQ = useQuery({ queryKey: ['admin', 'subscriptions', 'khr-rate'], queryFn: () => api<{ khrPerUsd: number }>('/admin/subscriptions/khr-rate') });
  const [draft, setDraft] = useState('');
  const saveMut = useMutation({
    mutationFn: (khrPerUsd: number) => api<{ khrPerUsd: number }>('/admin/subscriptions/khr-rate', { method: 'PUT', body: { khrPerUsd } }),
    onSuccess: (r) => {
      toast.success(km ? `អត្រាប្តូរប្រាក់ ១ ដុល្លារ = ${r.khrPerUsd.toLocaleString('en-US')} ៛` : `Rate saved: $1 = ${r.khrPerUsd.toLocaleString('en-US')} ៛`);
      setDraft('');
      void qc.invalidateQueries({ queryKey: ['admin', 'subscriptions', 'khr-rate'] });
      void qc.invalidateQueries({ queryKey: ['public', 'plans'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const current = rateQ.data?.khrPerUsd ?? 4100;
  const value = draft === '' ? String(current) : draft;
  const n = Math.round(Number(value));
  const valid = Number.isFinite(n) && n >= 1000 && n <= 10000;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 md:col-span-2 xl:col-span-4">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
          <Icon name="currency_exchange" className="text-[20px]" />
        </span>
        <div>
          <div className="text-sm font-bold text-on-surface">{km ? 'តម្លៃជាដុល្លារ និងរៀល' : 'US dollar and riel prices'}</div>
          <div className="text-xs text-outline">
            {km
              ? 'តម្លៃគម្រោងកំណត់ជាដុល្លារ។ អត្រានេះបង្ហាញតម្លៃជារៀល ហើយប្រើពេលអតិថិជនបង់ KHQR ជារៀល។'
              : 'Plans are priced in US dollars. This rate shows the riel price and is used when a customer pays by KHQR in riel.'}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="font-code-mono text-sm font-bold text-on-surface">$1 =</span>
        <input
          value={value}
          onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ''))}
          inputMode="numeric"
          aria-label={km ? 'រៀលក្នុងមួយដុល្លារ' : 'Riel per US dollar'}
          className="h-9 w-24 rounded-xl bg-surface-container-low px-3 text-right font-code-mono text-sm font-bold ring-1 ring-outline-variant/30 focus:outline-none focus:ring-2 focus:ring-primary/40"
        />
        <span className="font-code-mono text-sm font-bold text-on-surface">៛</span>
        <button
          type="button"
          disabled={!valid || n === current || saveMut.isPending}
          onClick={() => saveMut.mutate(n)}
          className="inline-flex h-9 items-center rounded-full bg-primary px-4 text-xs font-bold text-white hover:bg-primary/90 disabled:opacity-40"
        >
          {km ? 'រក្សាទុក' : 'Save'}
        </button>
      </div>
    </div>
  );
}

export default function AdminSubscriptionsPage() {
  const qc = useQueryClient();
  const { lang, setLang } = useI18n();
  const [tab, setTab] = useState<'subscribers' | 'plans' | 'catalog' | 'payments'>('subscribers');
  const [search, setSearch] = useState('');
  const [planFilter, setPlanFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortBy, setSortBy] = useState<'createdAt' | 'renewal' | 'amount' | 'status'>('createdAt');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [page, setPage] = useState(1);

  const [detailCompanyId, setDetailCompanyId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [extendDays, setExtendDays] = useState('14');
  const [suspendReason, setSuspendReason] = useState('Policy / billing review');
  const [targetPlanCode, setTargetPlanCode] = useState('ab_business');
  const [targetCycle, setTargetCycle] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');

  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [planForm, setPlanForm] = useState(DEFAULT_PLAN_FORM);

  const km = lang === 'km';
  const toggleLang = (next: 'en' | 'km') => {
    setLang(next);
    window.localStorage.setItem('nexora-lang', next);
  };

  const q = useQuery({
    queryKey: ['admin', 'subscriptions', { search, planFilter, statusFilter, sortBy, sortDir, page }],
    queryFn: () =>
      api<AdminOverviewResp>('/admin/subscriptions/overview', {
        query: { q: search || undefined, planCode: planFilter || undefined, status: statusFilter || undefined, sortBy, sortDir, page, pageSize: 12 },
      }),
    placeholderData: (prev) => prev,
  });

  const catalogQ = useQuery({
    queryKey: ['admin', 'subscriptions', 'catalog'],
    queryFn: () =>
      api<{
        items: { id: string; code: string; name: string; category: string; monthlyPriceCents: number; annualPriceCents: number; isTrialEligible: boolean; isActive: boolean; dependsOnCodes: string[]; includedInPlans: string[] }[];
      }>('/admin/subscriptions/catalog'),
    enabled: tab === 'catalog',
  });

  const promosQ = useQuery({
    queryKey: ['admin', 'subscriptions', 'promotions'],
    queryFn: () =>
      api<{
        items: { id: string; code: string; name: string; discountType: string; discountValue: number; redemptionsCount: number; maxRedemptions: number | null; validUntil: string | null; isActive: boolean }[];
      }>('/admin/subscriptions/promotions'),
    enabled: tab === 'catalog',
  });

  const [promoCodeNew, setPromoCodeNew] = useState('');
  const [promoNameNew, setPromoNameNew] = useState('');
  const [promoValNew, setPromoValNew] = useState('15');

  const createPromoMut = useMutation({
    mutationFn: () =>
      api('/admin/subscriptions/promotions', {
        method: 'POST',
        body: { code: promoCodeNew.trim(), name: promoNameNew.trim(), discountType: 'PERCENT', discountValue: Number(promoValNew) || 10 },
      }),
    onSuccess: () => {
      toast.success('Promotion code created');
      setPromoCodeNew('');
      setPromoNameNew('');
      void qc.invalidateQueries({ queryKey: ['admin', 'subscriptions', 'promotions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const togglePromoMut = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      api(`/admin/subscriptions/promotions/${id}`, { method: 'PATCH', body: { isActive } }),
    onSuccess: () => {
      toast.success('Promotion updated');
      void qc.invalidateQueries({ queryKey: ['admin', 'subscriptions', 'promotions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const updateCatalogMut = useMutation({
    mutationFn: ({ code, body }: { code: string; body: { monthlyPriceCents?: number; annualPriceCents?: number; isActive?: boolean; isTrialEligible?: boolean } }) =>
      api(`/admin/subscriptions/catalog/${code}`, { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success('Feature module catalog updated (audited)');
      void qc.invalidateQueries({ queryKey: ['admin', 'subscriptions', 'catalog'] });
      void qc.invalidateQueries({ queryKey: ['subscriptions', 'catalog'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['admin', 'subscriptions'] });
    void qc.invalidateQueries({ queryKey: ['public', 'plans'] });
  };

  const extendMut = useMutation({
    mutationFn: ({ companyId, days }: { companyId: string; days: number }) =>
      api(`/admin/subscriptions/${companyId}/extend-trial`, { method: 'POST', body: { days } }),
    onSuccess: () => {
      toast.success(km ? 'បានបន្ថែមថ្ងៃសាកល្បង' : 'Trial extended');
      setConfirmAction(null);
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const changePlanMut = useMutation({
    mutationFn: ({ companyId, planCode, billingCycle }: { companyId: string; planCode: string; billingCycle: 'MONTHLY' | 'ANNUAL' }) =>
      api(`/admin/subscriptions/${companyId}/entitlements`, { method: 'PATCH', body: { planCode, billingCycle } }),
    onSuccess: () => {
      toast.success(km ? 'បានផ្លាស់ប្តូរកញ្ចប់សេវា' : 'Subscription plan updated');
      setConfirmAction(null);
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const suspendMut = useMutation({
    mutationFn: ({ companyId, reason }: { companyId: string; reason: string }) =>
      api(`/admin/subscriptions/${companyId}/suspend`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      toast.success(km ? 'បានផ្អាកគណនី' : 'Subscription suspended');
      setConfirmAction(null);
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const reactivateMut = useMutation({
    mutationFn: (companyId: string) => api(`/admin/subscriptions/${companyId}/reactivate`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(km ? 'បានដំណើរការឡើងវិញ' : 'Subscription reactivated');
      setConfirmAction(null);
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const savePlanMut = useMutation({
    mutationFn: () => {
      const payload = {
        code: planForm.code.trim().toLowerCase(),
        name: planForm.name.trim(),
        nameKm: planForm.nameKm.trim() || null,
        monthlyPriceCents: Math.round(Number(planForm.monthlyPrice || 0) * 100),
        annualPriceCents: Math.round(Number(planForm.annualPrice || 0) * 100),
        trialDays: Number(planForm.trialDays || 0),
        isActive: planForm.isActive,
        preserveExistingSubscribers: planForm.preserveExistingSubscribers,
        entitlements: {
          maxWorkspaces: Number(planForm.maxWorkspaces),
          maxMembers: Number(planForm.maxMembers),
          maxUploadsPerMonth: Number(planForm.maxUploadsPerMonth),
          maxEtlRunsPerMonth: Number(planForm.maxEtlRunsPerMonth),
          // Blank = inherit the old shared limit (ETL runs / documents) on the server
          maxPayrollRunsPerMonth: planForm.maxPayrollRunsPerMonth === '' ? undefined : Number(planForm.maxPayrollRunsPerMonth),
          maxSocialPostsPerMonth: planForm.maxSocialPostsPerMonth === '' ? undefined : Number(planForm.maxSocialPostsPerMonth),
          maxAiRequestsPerMonth: Number(planForm.maxAiRequestsPerMonth),
          maxDashboards: Number(planForm.maxDashboards),
          maxStorageMb: Number(planForm.maxStorageMb),
          maxFileSizeMb: 50,
          scheduledRefreshes: planForm.scheduledRefreshes,
          apiConnections: planForm.apiConnections,
          customDashboardEditing: planForm.customDashboardEditing,
          advancedRbac: planForm.advancedRbac,
          exportFormats: planForm.apiConnections ? ['csv', 'xlsx', 'pdf'] : ['csv', 'xlsx'],
        },
      };
      if (planForm.id) {
        return api<{ grandfatheredCount?: number }>(`/admin/subscriptions/plans/${planForm.id}`, { method: 'PATCH', body: payload });
      }
      return api('/admin/subscriptions/plans', { method: 'POST', body: payload });
    },
    onSuccess: (res: any) => {
      const gf = res?.grandfatheredCount ?? 0;
      toast.success(gf > 0 ? `Plan saved (${gf} existing paid subscriber(s) grandfathered)` : km ? 'បានរក្សាទុកកញ្ចប់' : 'Plan saved');
      setPlanModalOpen(false);
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openEditPlan = (p: AdminPlan) => {
    const e = p.entitlements;
    setPlanForm({
      id: p.id,
      code: p.code,
      name: p.name,
      nameKm: p.nameKm ?? '',
      monthlyPrice: String(p.monthlyPriceCents / 100),
      annualPrice: String(p.annualPriceCents / 100),
      trialDays: String(p.trialDays),
      isActive: p.isActive,
      preserveExistingSubscribers: true,
      maxWorkspaces: String(e.maxWorkspaces ?? 5),
      maxMembers: String(e.maxMembers ?? 10),
      maxUploadsPerMonth: String(e.maxUploadsPerMonth ?? 50),
      maxEtlRunsPerMonth: String(e.maxEtlRunsPerMonth ?? 60),
      maxPayrollRunsPerMonth: String(e.maxPayrollRunsPerMonth ?? e.maxEtlRunsPerMonth ?? 60),
      maxSocialPostsPerMonth: String(e.maxSocialPostsPerMonth ?? e.maxDocumentsPerMonth ?? 500),
      maxAiRequestsPerMonth: String(e.maxAiRequestsPerMonth ?? 20),
      maxDashboards: String(e.maxDashboards ?? 20),
      maxStorageMb: String(e.maxStorageMb ?? 500),
      scheduledRefreshes: Boolean(e.scheduledRefreshes),
      apiConnections: Boolean(e.apiConnections),
      customDashboardEditing: Boolean(e.customDashboardEditing),
      advancedRbac: Boolean(e.advancedRbac),
    });
    setPlanModalOpen(true);
  };

  const openCreatePlan = () => {
    setPlanForm(DEFAULT_PLAN_FORM);
    setPlanModalOpen(true);
  };

  const openFromDrawer = (kind: ConfirmAction['kind'], detail: WorkspaceDetailResp) => {
    const name = detail.company.displayName || detail.company.name;
    if (kind === 'changePlan') {
      setTargetPlanCode(detail.subscription.plan.code === 'free_trial' ? 'ab_business' : detail.subscription.plan.code);
      setTargetCycle(detail.subscription.billingCycle);
      setConfirmAction({ kind: 'changePlan', companyId: detail.company.id, companyName: name, currentPlanCode: detail.subscription.plan.code, currentCycle: detail.subscription.billingCycle });
    } else {
      setConfirmAction({ kind, companyId: detail.company.id, companyName: name } as ConfirmAction);
    }
  };

  const d = q.data;
  const m = d?.metrics;

  return (
    <AdminShell section={km ? 'ការជាវ និង MRR' : 'Subscriptions & MRR'}>
      <div className={cx('mx-auto flex w-full max-w-6xl flex-col gap-6 px-space-lg py-space-xl', km && 'font-khmer')}>
        {q.isLoading && !d ? (
          <Skeleton className="h-48 rounded-3xl" />
        ) : q.isError || !d || !m ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <AdminHero
              icon="payments"
              title={km ? 'ការគ្រប់គ្រងការជាវ និង MRR' : 'Subscriptions & MRR'}
              badge={
                <span className="rounded-full bg-emerald-500/20 px-3 py-0.5 font-code-mono text-xs font-bold text-emerald-200">
                  {m.trialConversionRate}% {km ? 'បំប្លែង' : 'conv'}
                </span>
              }
              actions={
                <>
                  <div className="inline-flex rounded-full bg-white/10 p-1">
                    {(['subscribers', 'plans', 'catalog', 'payments'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setTab(t)}
                        className={cx('rounded-full px-4 py-1 text-xs font-bold', tab === t ? 'bg-white text-[#141b2d]' : 'text-white/75')}
                      >
                        {t === 'subscribers'
                          ? km
                            ? 'អ្នកជាវ'
                            : 'Subscribers'
                          : t === 'plans'
                            ? km
                              ? 'កញ្ចប់សេវា'
                              : 'Plans'
                            : t === 'catalog'
                              ? km
                                ? 'ម៉ូឌុល'
                                : 'Feature Modules'
                              : km
                                ? 'ការទូទាត់ KHQR'
                                : 'Payments'}
                      </button>
                    ))}
                  </div>
                  <div className="inline-flex rounded-full bg-white/10 p-1">
                    <button type="button" onClick={() => toggleLang('en')} className={cx('rounded-full px-2.5 py-1 text-xs font-semibold', lang === 'en' ? 'bg-white text-[#141b2d]' : 'text-white/75')}>
                      EN
                    </button>
                    <button type="button" onClick={() => toggleLang('km')} className={cx('rounded-full px-2.5 py-1 text-xs font-semibold', lang === 'km' ? 'bg-white text-[#141b2d]' : 'text-white/75')} style={{ fontFamily: "'Kantumruy Pro', sans-serif" }}>
                      ខ្មែរ
                    </button>
                  </div>
                  {tab === 'plans' && (
                    <button type="button" onClick={openCreatePlan} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white hover:bg-primary-container">
                      <Icon name="add" className="text-[17px]" /> {km ? 'បង្កើតកញ្ចប់' : 'New Plan'}
                    </button>
                  )}
                </>
              }
              stats={[
                { icon: 'attach_money', label: 'MRR', value: `$${(m.mrrCents / 100).toFixed(0)}`, color: 'bg-emerald-500/20 text-emerald-300' },
                { icon: 'trending_up', label: 'ARR', value: `$${(m.arrCents / 100).toFixed(0)}`, color: 'bg-indigo-400/20 text-indigo-200' },
                { icon: 'verified', label: km ? 'បង់ប្រាក់' : 'Paid', value: fmtInt(m.activePaid), color: 'bg-sky-500/20 text-sky-300' },
                { icon: 'hourglass_top', label: km ? 'សាកល្បង' : 'Trials', value: fmtInt(m.trialing), color: 'bg-amber-500/20 text-amber-300' },
              ]}
            />

            {/* Complete 9-KPI Financial & Lifecycle Strip */}
            <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {[
                { icon: 'alarm', label: km ? 'ផុតកំណត់ ≤៧ថ្ងៃ' : 'Expiring ≤7d', value: fmtInt(m.trialsExpiring7d), bg: 'bg-amber-100 text-amber-700', filter: 'TRIALING' },
                { icon: 'event_busy', label: km ? 'ផុតកំណត់' : 'Expired', value: fmtInt(m.expired), bg: 'bg-rose-100 text-rose-700', filter: 'EXPIRED' },
                { icon: 'cancel', label: km ? 'បានបោះបង់' : 'Canceled', value: fmtInt(m.canceled), bg: 'bg-slate-200 text-slate-700', filter: 'CANCELED' },
                { icon: 'block', label: km ? 'បានផ្អាក' : 'Suspended', value: fmtInt(m.suspended), bg: 'bg-red-100 text-red-700', filter: 'SUSPENDED' },
                { icon: 'payments', label: km ? 'ប្រមូលបាន 30d' : 'Paid (30d)', value: `$${(m.collectedRevenue30dCents / 100).toFixed(0)}`, bg: 'bg-emerald-100 text-emerald-700', filter: '' },
              ].map((card) => (
                <button
                  key={card.label}
                  type="button"
                  onClick={() => {
                    if (card.filter) {
                      setTab('subscribers');
                      setStatusFilter(statusFilter === card.filter ? '' : card.filter);
                      setPage(1);
                    }
                  }}
                  className={cx(
                    'flex items-center gap-3 rounded-2xl bg-surface-container-lowest p-3.5 text-left shadow-sm ring-1 ring-outline-variant/15 transition-all hover:shadow-md',
                    card.filter && statusFilter === card.filter && 'ring-2 ring-primary',
                  )}
                >
                  <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', card.bg)}>
                    <Icon name={card.icon} className="text-[20px]" />
                  </span>
                  <div className="min-w-0">
                    <div className="font-metric-display text-lg font-bold leading-none text-on-surface">{card.value}</div>
                    <div className="mt-1 truncate text-[11px] font-semibold text-outline">{card.label}</div>
                  </div>
                </button>
              ))}
            </section>

            {tab === 'subscribers' ? (
              <section className="space-y-4">
                {/* Filter & Sort Toolbar */}
                <div className="flex flex-wrap items-center gap-2.5 rounded-2xl bg-surface-container-lowest p-3.5 shadow-sm ring-1 ring-outline-variant/15">
                  <div className="relative min-w-[200px] flex-1">
                    <Icon name="search" className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[18px] text-outline" />
                    <input
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setPage(1);
                      }}
                      placeholder={km ? 'ស្វែងរកក្រុមហ៊ុន ឬម្ចាស់…' : 'Search workspace or owner…'}
                      className="h-9 w-full rounded-full bg-surface-container-low pl-10 pr-4 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                  </div>
                  <select value={planFilter} onChange={(e) => (setPlanFilter(e.target.value), setPage(1))} className="h-9 rounded-full bg-surface-container-low px-3.5 text-xs font-semibold">
                    <option value="">{km ? 'កញ្ចប់ទាំងអស់' : 'All Plans'}</option>
                    {d.plans.map((p) => (
                      <option key={p.code} value={p.code}>{p.name}</option>
                    ))}
                  </select>
                  <select value={statusFilter} onChange={(e) => (setStatusFilter(e.target.value), setPage(1))} className="h-9 rounded-full bg-surface-container-low px-3.5 text-xs font-semibold">
                    <option value="">{km ? 'ស្ថានភាពទាំងអស់' : 'All Status'}</option>
                    {['TRIALING', 'ACTIVE', 'PAST_DUE', 'EXPIRED', 'CANCELED', 'SUSPENDED'].map((st) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                  <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)} className="h-9 rounded-full bg-surface-container-low px-3.5 text-xs font-semibold">
                    <option value="createdAt">{km ? 'តម្រៀប៖ ថ្មីបំផុត' : 'Sort: Newest'}</option>
                    <option value="renewal">{km ? 'តម្រៀប៖ ថ្ងៃផុតកំណត់' : 'Sort: Renewal'}</option>
                    <option value="amount">{km ? 'តម្រៀប៖ តម្លៃប្រចាំខែ' : 'Sort: Monthly $'}</option>
                    <option value="status">{km ? 'តម្រៀប៖ ស្ថានភាព' : 'Sort: Status'}</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setSortDir((v) => (v === 'desc' ? 'asc' : 'desc'))}
                    title="Toggle sort order"
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-primary hover:text-white"
                  >
                    <Icon name={sortDir === 'desc' ? 'south' : 'north'} className="text-[16px]" />
                  </button>
                </div>

                {/* Subscribers Table */}
                <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-outline-variant/15 bg-surface-container-low/50 text-xs uppercase text-outline">
                        <tr>
                          <th className="px-4 py-3">{km ? 'ក្រុមហ៊ុន' : 'Workspace'}</th>
                          <th className="px-3 py-3">{km ? 'ម្ចាស់' : 'Owner'}</th>
                          <th className="px-3 py-3">{km ? 'កញ្ចប់' : 'Plan'}</th>
                          <th className="px-3 py-3">{km ? 'ស្ថានភាព' : 'Status'}</th>
                          <th className="px-3 py-3">{km ? 'ថ្ងៃផុត/បន្ត' : 'Ends / Renews'}</th>
                          <th className="px-3 py-3 text-right">$/mo</th>
                          <th className="px-3 py-3">{km ? 'ប្រើប្រាស់' : 'Usage'}</th>
                          <th className="px-4 py-3 text-right">{km ? 'សកម្មភាព' : 'Actions'}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-outline-variant/10">
                        {d.subscribers.map((s) => (
                          <tr key={s.id} className="cursor-pointer transition-colors hover:bg-surface-container-low/60" onClick={() => setDetailCompanyId(s.companyId)}>
                            <td className="px-4 py-3">
                              <div className="font-bold text-on-surface">{s.companyName}</div>
                              <div className="font-code-mono text-[11px] text-outline">{s.companySlug}</div>
                            </td>
                            <td className="px-3 py-3">
                              <div className="text-xs font-semibold text-on-surface">{s.owner.name}</div>
                              <div className="font-code-mono text-[11px] text-outline">{s.owner.email}</div>
                            </td>
                            <td className="px-3 py-3 text-xs font-semibold">{s.planName}</td>
                            <td className="px-3 py-3">
                              <StatusPill status={s.status === 'ACTIVE' ? 'READY' : s.status === 'TRIALING' ? 'QUEUED' : 'FAILED'} label={s.status} />
                            </td>
                            <td className="px-3 py-3 font-code-mono text-xs text-on-surface-variant">
                              {new Date(s.effectiveEnd).toLocaleDateString()}
                            </td>
                            <td className="px-3 py-3 text-right font-code-mono text-xs font-bold text-on-surface">
                              ${(s.monthlyAmountCents / 100).toFixed(0)}
                            </td>
                            <td className="px-3 py-3 font-code-mono text-xs text-on-surface-variant">
                              {s.usage.uploads}/{s.usage.aiRequests}/{s.usage.etlRuns}
                            </td>
                            <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  title="Inspect"
                                  onClick={() => setDetailCompanyId(s.companyId)}
                                  className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-primary hover:text-white"
                                >
                                  <Icon name="visibility" className="text-[16px]" />
                                </button>
                                {s.canExtendTrial && (
                                  <button
                                    type="button"
                                    title="Extend trial"
                                    onClick={() => {
                                      setExtendDays('14');
                                      setConfirmAction({ kind: 'extend', companyId: s.companyId, companyName: s.companyName });
                                    }}
                                    className="inline-flex h-8 items-center gap-0.5 rounded-full bg-sky-100 px-2.5 text-xs font-semibold text-sky-700 hover:bg-sky-200"
                                  >
                                    <Icon name="more_time" className="text-[15px]" /> +d
                                  </button>
                                )}
                                <button
                                  type="button"
                                  title="Change plan"
                                  onClick={() => {
                                    setTargetPlanCode(s.planCode === 'free_trial' ? 'ab_business' : s.planCode);
                                    setTargetCycle(s.billingCycle);
                                    setConfirmAction({ kind: 'changePlan', companyId: s.companyId, companyName: s.companyName, currentPlanCode: s.planCode, currentCycle: s.billingCycle });
                                  }}
                                  className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100 text-indigo-700 hover:bg-indigo-200"
                                >
                                  <Icon name="swap_horiz" className="text-[16px]" />
                                </button>
                                {s.status === 'SUSPENDED' || s.status === 'CANCELED' || s.status === 'EXPIRED' ? (
                                  <button
                                    type="button"
                                    title="Reactivate"
                                    onClick={() => setConfirmAction({ kind: 'reactivate', companyId: s.companyId, companyName: s.companyName })}
                                    className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 hover:bg-emerald-200"
                                  >
                                    <Icon name="check_circle" className="text-[16px]" />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    title="Suspend"
                                    onClick={() => {
                                      setSuspendReason('Policy / billing review');
                                      setConfirmAction({ kind: 'suspend', companyId: s.companyId, companyName: s.companyName });
                                    }}
                                    className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-100 text-rose-700 hover:bg-rose-200"
                                  >
                                    <Icon name="block" className="text-[16px]" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="border-t border-outline-variant/15 px-4 py-3">
                    <Pagination page={d.pagination.page} pageSize={d.pagination.pageSize} total={d.pagination.total} onPage={setPage} label="workspaces" />
                  </div>
                </div>
              </section>
            ) : tab === 'catalog' ? (
              <section className="overflow-hidden rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-bold text-on-surface">Modular Feature Catalog &amp; Pricing</h2>
                    <p className="text-xs text-outline">Configure individual module monthly/annual prices, trial eligibility, and availability (all changes audited).</p>
                  </div>
                </div>
                {catalogQ.isLoading ? (
                  <Skeleton className="h-40 rounded-2xl" />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-outline-variant/15 uppercase text-outline">
                        <tr>
                          <th className="py-2">Module</th>
                          <th className="py-2">Included Plans</th>
                          <th className="py-2">Dependencies</th>
                          <th className="py-2 text-right">Monthly ($)</th>
                          <th className="py-2 text-right">Annual ($)</th>
                          <th className="py-2 text-center">Trial</th>
                          <th className="py-2 text-center">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-outline-variant/10">
                        {(catalogQ.data?.items ?? []).map((mod) => (
                          <tr key={mod.code} className="hover:bg-surface-container-low/40">
                            <td className="py-2.5">
                              <div className="font-bold text-on-surface">{mod.name}</div>
                              <div className="font-code-mono text-[10px] text-primary">{mod.code}</div>
                            </td>
                            <td className="py-2.5 font-code-mono text-[10px] text-outline">{mod.includedInPlans.join(', ') || 'Add-on only'}</td>
                            <td className="py-2.5 font-code-mono text-[10px] text-outline">{mod.dependsOnCodes.join(', ') || '—'}</td>
                            <td className="py-2.5 text-right font-code-mono font-bold">
                              <button
                                type="button"
                                onClick={() => {
                                  const v = window.prompt(`Monthly price (USD) for ${mod.name}:`, String(mod.monthlyPriceCents / 100));
                                  if (v !== null && !Number.isNaN(Number(v))) {
                                    updateCatalogMut.mutate({ code: mod.code, body: { monthlyPriceCents: Math.round(Number(v) * 100) } });
                                  }
                                }}
                                className="rounded bg-surface-container-low px-2 py-0.5 hover:bg-primary/10 hover:text-primary"
                              >
                                ${(mod.monthlyPriceCents / 100).toFixed(2)}
                              </button>
                            </td>
                            <td className="py-2.5 text-right font-code-mono font-bold">
                              <button
                                type="button"
                                onClick={() => {
                                  const v = window.prompt(`Annual price (USD) for ${mod.name}:`, String(mod.annualPriceCents / 100));
                                  if (v !== null && !Number.isNaN(Number(v))) {
                                    updateCatalogMut.mutate({ code: mod.code, body: { annualPriceCents: Math.round(Number(v) * 100) } });
                                  }
                                }}
                                className="rounded bg-surface-container-low px-2 py-0.5 hover:bg-primary/10 hover:text-primary"
                              >
                                ${(mod.annualPriceCents / 100).toFixed(2)}
                              </button>
                            </td>
                            <td className="py-2.5 text-center">
                              <button
                                type="button"
                                onClick={() => updateCatalogMut.mutate({ code: mod.code, body: { isTrialEligible: !mod.isTrialEligible } })}
                                className={cx('rounded-full px-2.5 py-0.5 text-[10px] font-bold', mod.isTrialEligible ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-500')}
                              >
                                {mod.isTrialEligible ? 'YES' : 'NO'}
                              </button>
                            </td>
                            <td className="py-2.5 text-center">
                              <button
                                type="button"
                                onClick={() => updateCatalogMut.mutate({ code: mod.code, body: { isActive: !mod.isActive } })}
                                className={cx('rounded-full px-2.5 py-0.5 text-[10px] font-bold', mod.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-700')}
                              >
                                {mod.isActive ? 'ACTIVE' : 'DISABLED'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Promotions & Discount Codes */}
                <div className="mt-6 border-t border-outline-variant/20 pt-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-on-surface">Promotions &amp; Discount Codes</h3>
                      <p className="text-xs text-outline">Create percentage discount codes validated authoritatively on the server during checkout.</p>
                    </div>
                    <form
                      className="flex flex-wrap items-center gap-2 text-xs"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (promoCodeNew.trim() && promoNameNew.trim()) createPromoMut.mutate();
                      }}
                    >
                      <input
                        value={promoCodeNew}
                        onChange={(e) => setPromoCodeNew(e.target.value.toUpperCase())}
                        placeholder="CODE (e.g. LAUNCH20)"
                        className="h-8 rounded-xl border border-outline-variant/30 px-2.5 font-code-mono"
                      />
                      <input
                        value={promoNameNew}
                        onChange={(e) => setPromoNameNew(e.target.value)}
                        placeholder="Promo label"
                        className="h-8 rounded-xl border border-outline-variant/30 px-2.5"
                      />
                      <input
                        type="number"
                        min="1"
                        max="100"
                        value={promoValNew}
                        onChange={(e) => setPromoValNew(e.target.value)}
                        className="h-8 w-16 rounded-xl border border-outline-variant/30 px-2 font-code-mono"
                      />
                      <button type="submit" disabled={createPromoMut.isPending} className="h-8 rounded-xl bg-primary px-3 font-bold text-white">
                        + Add % Promo
                      </button>
                    </form>
                  </div>
                  {(promosQ.data?.items ?? []).length > 0 && (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
                      {promosQ.data!.items.map((pr) => (
                        <div key={pr.id} className="flex items-center justify-between rounded-2xl bg-surface-container-low/60 px-3.5 py-2.5">
                          <div>
                            <div className="font-code-mono font-bold text-primary">{pr.code} · {pr.discountType === 'PERCENT' ? `${pr.discountValue}% OFF` : `$${(pr.discountValue / 100).toFixed(2)} OFF`}</div>
                            <div className="text-[11px] text-outline">{pr.name} · {pr.redemptionsCount} used</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => togglePromoMut.mutate({ id: pr.id, isActive: !pr.isActive })}
                            className={cx('rounded-full px-2.5 py-0.5 text-[10px] font-bold', pr.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-700')}
                          >
                            {pr.isActive ? 'ACTIVE' : 'OFF'}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            ) : tab === 'payments' ? (
              <AdminBakongPaymentsTab km={km} />
            ) : (
              /* Plans Management Tab */
              <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
                <LaunchOfferCard km={km} />
                <KhrRateCard km={km} />
                {d.plans.map((p) => (
                  <div
                    key={p.id}
                    className={cx(
                      'flex flex-col justify-between gap-4 rounded-2xl border border-dashed bg-surface-container-lowest p-5 shadow-sm',
                      p.isActive ? 'border-outline-variant/40' : 'border-error/40 opacity-75',
                    )}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-base font-bold text-on-surface">{km && p.nameKm ? p.nameKm : p.name}</span>
                        <StatusPill status={p.isActive ? 'READY' : 'FAILED'} label={p.isActive ? 'Active' : 'Archived'} />
                      </div>
                      <div className="mt-2 flex items-baseline gap-2">
                        <span className="text-2xl font-bold text-primary">
                          {p.isCustomPrice ? 'Custom' : `$${(p.monthlyPriceCents / 100).toFixed(0)}/mo`}
                        </span>
                        {!p.isCustomPrice && p.annualPriceCents > 0 && (
                          <span className="font-code-mono text-xs text-outline">${(p.annualPriceCents / 100).toFixed(0)}/yr</span>
                        )}
                      </div>
                      <div className="mt-3 space-y-1 font-code-mono text-xs text-on-surface-variant">
                        <div>Uploads: {String(p.entitlements.maxUploadsPerMonth ?? '—')}</div>
                        <div>AI replies: {String(p.entitlements.maxAiRequestsPerMonth ?? '—')}</div>
                        <div>ETL Runs: {String(p.entitlements.maxEtlRunsPerMonth ?? '—')}</div>
                        <div>API: {p.entitlements.apiConnections ? '✓' : '✗'} · Studio: {p.entitlements.customDashboardEditing ? '✓' : '✗'}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => openEditPlan(p)}
                      className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-primary text-xs font-semibold text-on-primary hover:bg-primary-container"
                    >
                      <Icon name="edit" className="text-[15px]" /> {km ? 'កែប្រែកញ្ចប់' : 'Configure'}
                    </button>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </div>

      {/* Slide-Over Detail Drawer */}
      <SubscriptionDetailDrawer
        companyId={detailCompanyId}
        lang={lang}
        onClose={() => setDetailCompanyId(null)}
        onExtendTrial={(det) => openFromDrawer('extend', det)}
        onChangePlan={(det) => openFromDrawer('changePlan', det)}
        onSuspend={(det) => openFromDrawer('suspend', det)}
        onReactivate={(det) => openFromDrawer('reactivate', det)}
      />

      {/* Action Confirmation Modal */}
      <Modal
        open={Boolean(confirmAction)}
        onClose={() => setConfirmAction(null)}
        title={
          confirmAction?.kind === 'extend'
            ? `Extend Trial · ${confirmAction.companyName}`
            : confirmAction?.kind === 'changePlan'
              ? `Change Plan · ${confirmAction.companyName}`
              : confirmAction?.kind === 'suspend'
                ? `Suspend · ${confirmAction.companyName}`
                : `Reactivate · ${confirmAction?.companyName ?? ''}`
        }
      >
        {confirmAction && (
          <div className="space-y-4">
            {confirmAction.kind === 'extend' && (
              <div>
                <label className="text-xs font-semibold">Extension Days (1–90)</label>
                <input type="number" min={1} max={90} value={extendDays} onChange={(e) => setExtendDays(e.target.value)} className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3 text-sm" />
              </div>
            )}
            {confirmAction.kind === 'changePlan' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold">Target Plan</label>
                  <select value={targetPlanCode} onChange={(e) => setTargetPlanCode(e.target.value)} className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3 text-sm">
                    {(d?.plans ?? []).map((p) => (
                      <option key={p.code} value={p.code}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold">Billing Cycle</label>
                  <select value={targetCycle} onChange={(e) => setTargetCycle(e.target.value as 'MONTHLY' | 'ANNUAL')} className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3 text-sm">
                    <option value="MONTHLY">Monthly</option>
                    <option value="ANNUAL">Annual</option>
                  </select>
                </div>
              </div>
            )}
            {confirmAction.kind === 'suspend' && (
              <div>
                <label className="text-xs font-semibold">Suspension Reason</label>
                <input value={suspendReason} onChange={(e) => setSuspendReason(e.target.value)} className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3 text-sm" />
              </div>
            )}
            {confirmAction.kind === 'reactivate' && (
              <p className="text-sm text-on-surface-variant">Reactivate this workspace subscription and restore write access?</p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setConfirmAction(null)} className="rounded-full bg-surface-container px-4 py-2 text-xs font-semibold">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirmAction.kind === 'extend') extendMut.mutate({ companyId: confirmAction.companyId, days: Number(extendDays) || 14 });
                  else if (confirmAction.kind === 'changePlan') changePlanMut.mutate({ companyId: confirmAction.companyId, planCode: targetPlanCode, billingCycle: targetCycle });
                  else if (confirmAction.kind === 'suspend') suspendMut.mutate({ companyId: confirmAction.companyId, reason: suspendReason });
                  else reactivateMut.mutate(confirmAction.companyId);
                }}
                className={cx('rounded-full px-5 py-2 text-xs font-bold text-white', confirmAction.kind === 'suspend' ? 'bg-rose-600' : 'bg-primary')}
              >
                Confirm
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Create / Edit Plan Modal with Feature Toggles & Preview */}
      <Modal open={planModalOpen} onClose={() => setPlanModalOpen(false)} title={planForm.id ? `Edit Plan · ${planForm.name}` : 'Create Subscription Plan'} wide>
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-8">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold">Code (slug)</label>
                <input disabled={Boolean(planForm.id)} value={planForm.code} onChange={(e) => setPlanForm({ ...planForm, code: e.target.value })} placeholder="pro_plus" className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm disabled:opacity-60" />
              </div>
              <div>
                <label className="text-xs font-semibold">Name (EN)</label>
                <input value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm" />
              </div>
              <div>
                <label className="text-xs font-semibold">Monthly Price ($)</label>
                <input type="number" value={planForm.monthlyPrice} onChange={(e) => setPlanForm({ ...planForm, monthlyPrice: e.target.value })} className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm" />
              </div>
              <div>
                <label className="text-xs font-semibold">Annual Price ($)</label>
                <input type="number" value={planForm.annualPrice} onChange={(e) => setPlanForm({ ...planForm, annualPrice: e.target.value })} className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm" />
              </div>
              <div>
                <label className="text-xs font-semibold">Uploads / mo (-1=∞)</label>
                <input type="number" value={planForm.maxUploadsPerMonth} onChange={(e) => setPlanForm({ ...planForm, maxUploadsPerMonth: e.target.value })} className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm" />
              </div>
              <div>
                <label className="text-xs font-semibold">AI replies / mo (-1=∞)</label>
                <input type="number" value={planForm.maxAiRequestsPerMonth} onChange={(e) => setPlanForm({ ...planForm, maxAiRequestsPerMonth: e.target.value })} className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm" />
              </div>
              <div>
                <label className="text-xs font-semibold">ETL Runs / mo (-1=∞)</label>
                <input type="number" value={planForm.maxEtlRunsPerMonth} onChange={(e) => setPlanForm({ ...planForm, maxEtlRunsPerMonth: e.target.value })} className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm" />
              </div>
              <div>
                <label className="text-xs font-semibold">Payroll Runs / mo (-1=∞)</label>
                <input type="number" value={planForm.maxPayrollRunsPerMonth} onChange={(e) => setPlanForm({ ...planForm, maxPayrollRunsPerMonth: e.target.value })} className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm" />
              </div>
              <div>
                <label className="text-xs font-semibold">Social Posts / mo (-1=∞)</label>
                <input type="number" value={planForm.maxSocialPostsPerMonth} onChange={(e) => setPlanForm({ ...planForm, maxSocialPostsPerMonth: e.target.value })} className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm" />
              </div>
              <div>
                <label className="text-xs font-semibold">Storage MB (-1=∞)</label>
                <input type="number" value={planForm.maxStorageMb} onChange={(e) => setPlanForm({ ...planForm, maxStorageMb: e.target.value })} className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-3 text-sm" />
              </div>
            </div>

            <div className="flex flex-wrap gap-3 pt-1 text-xs font-semibold">
              {[
                ['isActive', 'Active (visible)'],
                ['apiConnections', 'REST API'],
                ['customDashboardEditing', 'Custom Studio'],
                ['scheduledRefreshes', 'Scheduled Refresh'],
                ['advancedRbac', 'Advanced RBAC'],
              ].map(([k, lbl]) => (
                <label key={k} className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-surface-container-low px-3 py-1.5">
                  <input
                    type="checkbox"
                    checked={Boolean((planForm as any)[k])}
                    onChange={(e) => setPlanForm({ ...planForm, [k]: e.target.checked })}
                  />
                  {lbl}
                </label>
              ))}
            </div>

            {planForm.id && (
              <label className="flex items-center gap-2 rounded-xl bg-amber-50 p-3 text-xs font-semibold text-amber-900 ring-1 ring-amber-200">
                <input
                  type="checkbox"
                  checked={planForm.preserveExistingSubscribers}
                  onChange={(e) => setPlanForm({ ...planForm, preserveExistingSubscribers: e.target.checked })}
                />
                Preserve existing active paid subscribers’ contractual entitlements (grandfathering)
              </label>
            )}
          </div>

          {/* Live Preview */}
          <div className="flex flex-col justify-between rounded-2xl bg-surface-container-low p-4 lg:col-span-4">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-primary">Preview</div>
              <div className="mt-1 text-lg font-bold text-on-surface">{planForm.name || 'Plan Name'}</div>
              <div className="mt-1 text-2xl font-bold text-primary">${planForm.monthlyPrice || '0'}/mo</div>
              <div className="mt-3 space-y-1 font-code-mono text-xs text-on-surface-variant">
                <div>Uploads: {planForm.maxUploadsPerMonth}</div>
                <div>AI: {planForm.maxAiRequestsPerMonth}</div>
                <div>ETL: {planForm.maxEtlRunsPerMonth}</div>
                <div>Status: {planForm.isActive ? 'Active' : 'Archived'}</div>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setPlanModalOpen(false)} className="rounded-full bg-surface-container px-4 py-2 text-xs font-semibold">
                Cancel
              </button>
              <button type="button" disabled={savePlanMut.isPending} onClick={() => savePlanMut.mutate()} className="rounded-full bg-primary px-5 py-2 text-xs font-bold text-on-primary">
                Save
              </button>
            </div>
          </div>
        </div>
      </Modal>
    </AdminShell>
  );
}
