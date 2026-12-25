import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

interface BakongConfigInfo {
  mode: 'sandbox' | 'live';
  recipientAccountId: string;
  recipientName: string;
  merchantCity: string;
  tokenConfigured: boolean;
  liveVerificationReady: boolean;
  eligibilityNote: string;
}

interface PaymentIntentDTO {
  id: string;
  paymentReference: string;
  recipientAccountId: string;
  recipientName: string;
  amountCents: number;
  currency: 'USD' | 'KHR';
  khqrPayload: string;
  khqrMd5: string;
  status: 'PENDING' | 'PAID' | 'EXPIRED' | 'FAILED' | 'CANCELED';
  expiresAt: string;
  verifiedAt: string | null;
  pollCount: number;
  maxPolls: number;
  failureReason: string | null;
  createdAt: string;
  invoice: {
    id: string;
    invoiceNumber: string;
    amountCents: number;
    currency: string;
    status: string;
    billingCycle: 'MONTHLY' | 'ANNUAL';
    planCode: string | null;
    paidAt: string | null;
  };
  transaction: {
    id: string;
    externalTxHash: string;
    fromAccountId: string | null;
    toAccountId: string;
    verifiedAt: string;
  } | null;
}

interface IntentResponse {
  intent: PaymentIntentDTO;
  qrDataUrl: string | null;
  bakong: BakongConfigInfo;
  idempotentReplay?: boolean;
}

function fmtAmount(amountCents: number, currency: 'USD' | 'KHR') {
  if (currency === 'KHR') {
    return `${Math.round(amountCents / 100).toLocaleString()} ៛`;
  }
  return `$${(amountCents / 100).toFixed(2)}`;
}

function fmtCountdown(ms: number) {
  if (ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function BakongCheckoutPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();

  const planCode = (params.get('plan') || 'ab_business').trim();
  const billingCycle = (params.get('cycle') === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY') as 'MONTHLY' | 'ANNUAL';
  const selectedModulesParam = params.get('modules') ?? '';
  const selectedModules = useMemo(
    () => selectedModulesParam.split(',').map((s) => s.trim()).filter(Boolean),
    [selectedModulesParam],
  );
  const extraSeats = Math.max(0, Number(params.get('seats') ?? 0) || 0);
  const promoCode = (params.get('promo') ?? '').trim().toUpperCase() || undefined;
  const urlIntentId = params.get('intent');

  const [currency, setCurrency] = useState<'USD' | 'KHR'>('USD');
  const { lang, setLang } = useI18n();
  const [intentData, setIntentData] = useState<IntentResponse | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const autoCreatedRef = useRef<string | null>(null);

  const km = lang === 'km';
  const toggleLang = (next: 'en' | 'km') => {
    setLang(next);
    window.localStorage.setItem('nexora-lang', next);
  };

  const plansQ = useQuery({
    queryKey: ['public', 'plans'],
    queryFn: () => api<{ items: { code: string; name: string; nameKm: string | null }[] }>('/public/plans'),
  });
  const currentQ = useQuery({
    queryKey: ['subscriptions', 'entitlements', activeCompany?.id],
    queryFn: () => api<{ subscription: { planCode: string; planName: string; planNameKm?: string | null } }>('/subscriptions/entitlements'),
    enabled: Boolean(activeCompany?.id),
  });
  const planLabel = useMemo(() => {
    const p = plansQ.data?.items.find((x) => x.code === planCode);
    const cur = currentQ.data?.subscription;
    const name = p ? (km && p.nameKm ? p.nameKm : p.name) : cur?.planCode === planCode ? (km && cur.planNameKm ? cur.planNameKm : cur.planName) : planCode;
    return km ? `គម្រោង ${name}` : `${name} plan`;
  }, [planCode, km, plansQ.data, currentQ.data]);

  // Load existing intent if ?intent=<id> is in URL
  const existingIntentQ = useQuery({
    queryKey: ['bakong', 'intent', urlIntentId, activeCompany?.id],
    queryFn: () => api<IntentResponse>(`/payments/bakong/intents/${urlIntentId}`),
    enabled: Boolean(urlIntentId),
  });

  useEffect(() => {
    if (existingIntentQ.data) {
      setIntentData(existingIntentQ.data);
    }
  }, [existingIntentQ.data]);

  const createIntentMut = useMutation({
    mutationFn: (opts: { planCode: string; billingCycle: 'MONTHLY' | 'ANNUAL'; currency: 'USD' | 'KHR'; selectedModules?: string[]; extraSeats?: number; promoCode?: string }) =>
      api<IntentResponse>('/payments/bakong/intents', {
        method: 'POST',
        body: opts,
      }),
    onSuccess: (res) => {
      setIntentData(res);
      const nextP: Record<string, string> = { plan: planCode, cycle: billingCycle, intent: res.intent.id };
      if (selectedModules.length > 0) nextP.modules = selectedModules.join(',');
      if (extraSeats > 0) nextP.seats = String(extraSeats);
      if (promoCode) nextP.promo = promoCode;
      setParams(nextP, { replace: true });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  // Auto-create KHQR intent on initial load if no ?intent= param is present
  useEffect(() => {
    if (urlIntentId || !activeCompany?.id) return;
    const key = `${activeCompany.id}:${planCode}:${billingCycle}:${currency}:${selectedModulesParam}:${extraSeats}:${promoCode ?? ''}`;
    if (autoCreatedRef.current === key) return;
    autoCreatedRef.current = key;
    createIntentMut.mutate({ planCode, billingCycle, currency, selectedModules, extraSeats, promoCode });
  }, [urlIntentId, activeCompany?.id, planCode, billingCycle, currency, selectedModulesParam, extraSeats, promoCode]);

  const verifyMut = useMutation({
    mutationFn: (intentId: string) =>
      api<{ status: PaymentIntentDTO['status']; intent: PaymentIntentDTO; error?: string }>(
        `/payments/bakong/intents/${intentId}/verify`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      setIntentData((prev) => (prev ? { ...prev, intent: res.intent } : prev));
      if (res.status === 'PAID') {
        toast.success(km ? 'ការទូទាត់ត្រូវបានផ្ទៀងផ្ទាត់ — កញ្ចប់សេវាត្រូវបានបើកដំណើរការ!' : 'Payment verified — subscription activated!');
        void qc.invalidateQueries({ queryKey: ['subscriptions'] });
      } else if (res.status === 'FAILED') {
        toast.error(res.error ?? (km ? 'ការផ្ទៀងផ្ទាត់ការទូទាត់បរាជ័យ' : 'Payment verification failed'));
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const sandboxSettleMut = useMutation({
    mutationFn: ({ intentId, outcome }: { intentId: string; outcome: 'paid' | 'wrong_amount' | 'wrong_recipient' }) =>
      api<{ status: PaymentIntentDTO['status']; intent: PaymentIntentDTO; error?: string }>(
        `/payments/bakong/intents/${intentId}/sandbox-settle`,
        { method: 'POST', body: { outcome } },
      ),
    onSuccess: (res) => {
      setIntentData((prev) => (prev ? { ...prev, intent: res.intent } : prev));
      if (res.status === 'PAID') {
        toast.success(km ? 'ការទូទាត់សាកល្បងជោគជ័យ!' : 'Sandbox payment verified & subscription activated!');
        void qc.invalidateQueries({ queryKey: ['subscriptions'] });
      } else {
        toast.error(res.error ?? `Verification result: ${res.status}`);
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const intent = intentData?.intent ?? null;
  const bakong = intentData?.bakong ?? null;
  const qrDataUrl = intentData?.qrDataUrl ?? null;

  // Live 1-second countdown timer
  useEffect(() => {
    if (!intent || intent.status !== 'PENDING') return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [intent?.id, intent?.status]);

  const remainingMs = intent ? Math.max(0, new Date(intent.expiresAt).getTime() - nowMs) : 0;

  // Bounded automatic polling every 5 seconds while PENDING and not expired
  useEffect(() => {
    if (!intent || intent.status !== 'PENDING') return;
    if (remainingMs <= 0 || intent.pollCount >= intent.maxPolls) return;
    const id = window.setInterval(() => {
      if (!verifyMut.isPending) {
        verifyMut.mutate(intent.id);
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [intent?.id, intent?.status, intent?.pollCount, intent?.maxPolls, remainingMs]);

  // Trigger one final server check right when countdown hits 0 so DB transitions cleanly to EXPIRED
  useEffect(() => {
    if (intent && intent.status === 'PENDING' && remainingMs === 0 && !verifyMut.isPending) {
      verifyMut.mutate(intent.id);
    }
  }, [remainingMs, intent?.id, intent?.status]);

  const handleRegenerate = (nextCurrency: 'USD' | 'KHR' = currency) => {
    setCurrency(nextCurrency);
    autoCreatedRef.current = `${activeCompany?.id}:${planCode}:${billingCycle}:${nextCurrency}:${Date.now()}`;
    createIntentMut.mutate({ planCode, billingCycle, currency: nextCurrency, selectedModules, extraSeats, promoCode });
  };

  const copyPayload = () => {
    if (!intent) return;
    void navigator.clipboard.writeText(intent.khqrPayload);
    toast.info(km ? 'បានចម្លងកូដ KHQR' : 'KHQR payload copied');
  };

  return (
    <UserShell breadcrumb={km ? 'ការទូទាត់ Bakong KHQR' : 'Bakong KHQR Checkout'}>
      <div className={cx('mx-auto flex w-full max-w-4xl flex-col gap-6 px-space-lg py-space-xl', km && 'font-khmer')}>
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              to="/app/billing"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-lowest text-on-surface shadow-sm ring-1 ring-outline-variant/20 hover:bg-primary hover:text-white"
            >
              <Icon name="arrow_back" className="text-[18px]" />
            </Link>
            <div>
              <h1 className="text-xl font-bold text-on-surface">{km ? 'បង់ប្រាក់តាម Bakong KHQR' : 'Bakong KHQR Checkout'}</h1>
              <p className="text-xs text-outline">
                {planLabel} · {billingCycle === 'ANNUAL' ? (km ? 'ប្រចាំឆ្នាំ' : 'Annual') : km ? 'ប្រចាំខែ' : 'Monthly'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* Currency Switcher */}
            {(!intent || intent.status !== 'PAID') && (
              <div className="inline-flex rounded-full bg-surface-container-lowest p-1 shadow-sm ring-1 ring-outline-variant/20">
                {(['USD', 'KHR'] as const).map((cur) => (
                  <button
                    key={cur}
                    type="button"
                    disabled={createIntentMut.isPending}
                    onClick={() => handleRegenerate(cur)}
                    className={cx(
                      'rounded-full px-3 py-1 text-xs font-bold transition-colors',
                      currency === cur ? 'bg-[#E1232E] text-white' : 'text-on-surface-variant hover:text-on-surface',
                    )}
                  >
                    {cur}
                  </button>
                ))}
              </div>
            )}
            {/* Language Switcher */}
            <div className="inline-flex rounded-full bg-surface-container-lowest p-1 shadow-sm ring-1 ring-outline-variant/20">
              <button type="button" onClick={() => toggleLang('en')} className={cx('rounded-full px-2.5 py-1 text-xs font-bold', lang === 'en' ? 'bg-primary text-white' : 'text-on-surface-variant')}>
                EN
              </button>
              <button
                type="button"
                onClick={() => toggleLang('km')}
                className={cx('rounded-full px-2.5 py-1 text-xs font-bold', lang === 'km' ? 'bg-primary text-white' : 'text-on-surface-variant')}
                style={{ fontFamily: "'Kantumruy Pro', sans-serif" }}
              >
                ខ្មែរ
              </button>
            </div>
          </div>
        </div>

        {/* Sandbox / Live Eligibility Notice */}
        {bakong && bakong.mode === 'sandbox' && (
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
            <div className="flex items-start gap-2.5">
              <Icon name="science" className="mt-0.5 text-[18px] text-amber-600" />
              <div>
                <div className="font-bold">
                  {km ? 'របៀបសាកល្បង (Bakong Sandbox Mode)' : 'Bakong Sandbox Mode Active'}
                </div>
                <p className="mt-0.5 text-amber-900/90">{bakong.eligibilityNote}</p>
              </div>
            </div>
          </div>
        )}

        {createIntentMut.isPending && !intent ? (
          <Skeleton className="h-96 rounded-3xl" />
        ) : createIntentMut.isError && !intent ? (
          <ErrorState error={createIntentMut.error} onRetry={() => handleRegenerate(currency)} title="Could not generate KHQR" />
        ) : intent ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left Column: KHQR Card or Paid Receipt */}
            <div className="lg:col-span-6">
              {intent.status === 'PAID' ? (
                <div className="flex flex-col items-center gap-4 rounded-3xl bg-surface-container-lowest p-7 text-center shadow-md ring-1 ring-emerald-500/30">
                  <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                    <Icon name="verified" className="text-[36px]" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-on-surface">{km ? 'ការទូទាត់ជោគជ័យ!' : 'Payment Verified!'}</h2>
                    <p className="mt-1 text-xs text-outline">
                      {km ? 'កញ្ចប់សេវាកម្មរបស់អ្នកត្រូវបានបើកដំណើរការភ្លាមៗ។' : 'Your workspace subscription is now active.'}
                    </p>
                  </div>
                  <div className="w-full space-y-2 rounded-2xl bg-surface-container-low p-4 text-left text-xs">
                    <div className="flex justify-between">
                      <span className="text-outline">{km ? 'វិក្កយបត្រ' : 'Invoice'}</span>
                      <span className="font-code-mono font-bold text-on-surface">{intent.invoice.invoiceNumber}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-outline">{km ? 'លេខយោង' : 'Reference'}</span>
                      <span className="font-code-mono font-bold text-on-surface">{intent.paymentReference}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-outline">{km ? 'ទឹកប្រាក់' : 'Amount Paid'}</span>
                      <span className="font-code-mono font-bold text-emerald-700">{fmtAmount(intent.amountCents, intent.currency)}</span>
                    </div>
                    {intent.transaction && (
                      <div className="flex justify-between">
                        <span className="text-outline">Bakong Tx</span>
                        <span className="font-code-mono font-bold text-on-surface">{intent.transaction.externalTxHash}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-outline">{km ? 'ផ្ទៀងផ្ទាត់នៅ' : 'Verified At'}</span>
                      <span className="font-code-mono text-on-surface">
                        {intent.verifiedAt ? new Date(intent.verifiedAt).toLocaleString() : '—'}
                      </span>
                    </div>
                  </div>
                  <div className="flex w-full gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => navigate('/app/overview')}
                      className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-primary text-xs font-bold text-white hover:bg-primary-container"
                    >
                      <Icon name="dashboard" className="text-[16px]" />
                      {km ? 'ត្រឡប់ទៅផ្ទាំងគ្រប់គ្រង' : 'Return to Dashboard'}
                    </button>
                    <Link
                      to="/app/billing"
                      className="inline-flex h-10 items-center justify-center rounded-full bg-surface-container px-4 text-xs font-bold text-on-surface hover:bg-surface-container-high"
                    >
                      {km ? 'វិក្កយបត្រ' : 'Billing'}
                    </Link>
                  </div>
                </div>
              ) : (
                /* Official-Style KHQR Card */
                <div className="overflow-hidden rounded-3xl bg-white shadow-lg ring-1 ring-outline-variant/20">
                  <div className="flex items-center justify-between bg-[#E1232E] px-6 py-4 text-white">
                    <div className="flex items-center gap-2">
                      <span className="rounded-md bg-white px-2 py-0.5 text-xs font-black tracking-wider text-[#E1232E]">KHQR</span>
                      <span className="text-sm font-bold">{km ? 'បាគង · ធនាគារជាតិនៃកម្ពុជា' : 'Bakong · NBC'}</span>
                    </div>
                    <span className="font-code-mono text-xs font-semibold text-white/90">
                      {intent.status === 'PENDING' ? fmtCountdown(remainingMs) : intent.status}
                    </span>
                  </div>

                  <div className="border-b border-dashed border-slate-200 px-6 py-4">
                    <div className="text-xs font-semibold text-slate-500">{intent.recipientName}</div>
                    <div className="mt-0.5 flex items-baseline justify-between">
                      <span className="font-metric-display text-3xl font-black text-slate-900">
                        {fmtAmount(intent.amountCents, intent.currency)}
                      </span>
                      <span className="font-code-mono text-xs font-semibold text-slate-500">{intent.recipientAccountId}</span>
                    </div>
                  </div>

                  <div className="relative flex flex-col items-center justify-center p-6">
                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt="Bakong KHQR Code"
                        className={cx('h-64 w-64 rounded-xl border border-slate-100 p-2', intent.status !== 'PENDING' && 'opacity-25 blur-[2px]')}
                      />
                    ) : (
                      <div className="flex h-64 w-64 items-center justify-center rounded-xl bg-slate-100 text-xs text-slate-500">
                        KHQR Payload Ready
                      </div>
                    )}

                    {(intent.status === 'EXPIRED' || intent.status === 'FAILED') && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/80 p-6 text-center backdrop-blur-[1px]">
                        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-rose-600">
                          <Icon name={intent.status === 'EXPIRED' ? 'timer_off' : 'error'} className="text-[26px]" />
                        </span>
                        <div className="text-sm font-bold text-slate-900">
                          {intent.status === 'EXPIRED'
                            ? km
                              ? 'កូដ KHQR ផុតកំណត់ហើយ'
                              : 'KHQR Code Expired'
                            : km
                              ? 'ការផ្ទៀងផ្ទាត់បរាជ័យ'
                              : 'Verification Failed'}
                        </div>
                        {intent.failureReason && <p className="max-w-xs text-xs text-rose-700">{intent.failureReason}</p>}
                        <button
                          type="button"
                          disabled={createIntentMut.isPending}
                          onClick={() => handleRegenerate(currency)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#E1232E] px-5 text-xs font-bold text-white hover:bg-red-700"
                        >
                          <Icon name="refresh" className="text-[16px]" />
                          {km ? 'បង្កើត KHQR ថ្មី' : 'Generate New KHQR'}
                        </button>
                      </div>
                    )}

                    <div className="mt-3 flex items-center gap-2 text-[11px] text-slate-500">
                      <Icon name="qr_code_scanner" className="text-[16px] text-[#E1232E]" />
                      <span>{km ? 'ស្កេនជាមួយកម្មវិធី Bakong ឬធនាគារណាមួយ' : 'Scan with Bakong App or any KHQR banking app'}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Right Column: Order Summary, Polling Status & Actions */}
            <div className="flex flex-col gap-4 lg:col-span-6">
              <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-on-surface">{km ? 'ព័ត៌មានការបញ្ជាទិញ' : 'Payment Summary'}</h2>
                  <StatusPill
                    status={intent.status === 'PAID' ? 'READY' : intent.status === 'PENDING' ? 'QUEUED' : 'FAILED'}
                    label={intent.status}
                  />
                </div>
                <dl className="mt-4 space-y-2.5 text-xs">
                  <div className="flex justify-between">
                    <dt className="text-outline">{km ? 'កញ្ចប់សេវា' : 'Selected Plan'}</dt>
                    <dd className="font-bold text-on-surface">{planLabel}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-outline">{km ? 'វដ្តបង់ប្រាក់' : 'Billing Cycle'}</dt>
                    <dd className="font-semibold text-on-surface">{billingCycle}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-outline">{km ? 'អ្នកទទួល' : 'Recipient ID'}</dt>
                    <dd className="font-code-mono font-bold text-on-surface">{intent.recipientAccountId}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-outline">{km ? 'វិក្កយបត្រ' : 'Invoice #'}</dt>
                    <dd className="font-code-mono text-on-surface">{intent.invoice.invoiceNumber}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-outline">{km ? 'លេខយោង' : 'Payment Ref'}</dt>
                    <dd className="font-code-mono text-on-surface">{intent.paymentReference}</dd>
                  </div>
                  <div className="flex justify-between border-t border-outline-variant/15 pt-2.5 text-sm">
                    <dt className="font-bold text-on-surface">{km ? 'សរុបត្រូវបង់' : 'Amount Due'}</dt>
                    <dd className="font-code-mono font-black text-primary">{fmtAmount(intent.amountCents, intent.currency)}</dd>
                  </div>
                </dl>

                {intent.status === 'PENDING' && (
                  <div className="mt-4 space-y-2.5 border-t border-outline-variant/15 pt-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 text-on-surface-variant">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
                        {km ? 'កំពុងរង់ចាំការផ្ទៀងផ្ទាត់ស្វ័យប្រវត្តិ…' : 'Auto-checking payment every 5s…'}
                      </span>
                      <span className="font-code-mono text-[11px] text-outline">
                        {intent.pollCount}/{intent.maxPolls}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={verifyMut.isPending}
                        onClick={() => verifyMut.mutate(intent.id)}
                        className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white hover:bg-primary-container"
                      >
                        <Icon name="verified_user" className="text-[16px]" />
                        {verifyMut.isPending ? (km ? 'កំពុងពិនិត្យ…' : 'Checking…') : km ? 'ពិនិត្យការទូទាត់ឥឡូវ' : 'Verify Payment Now'}
                      </button>
                      <button
                        type="button"
                        onClick={copyPayload}
                        className="inline-flex h-9 items-center gap-1 rounded-full bg-surface-container px-3.5 text-xs font-semibold text-on-surface hover:bg-surface-container-high"
                      >
                        <Icon name="content_copy" className="text-[15px]" /> KHQR
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Sandbox Verification Controls (ONLY rendered in sandbox mode) */}
              {bakong?.mode === 'sandbox' && intent.status === 'PENDING' && (
                <div className="rounded-3xl border border-dashed border-amber-400/70 bg-amber-50/70 p-4">
                  <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
                    <Icon name="bug_report" className="text-[17px]" />
                    {km ? 'ការសាកល្បងផ្ទៀងផ្ទាត់ (Sandbox Only)' : 'Sandbox Verification Simulator'}
                  </div>
                  <p className="mt-1 text-[11px] text-amber-900/80">
                    {km
                      ? 'ប៊ូតុងនេះដំណើរការតែក្នុងរបៀប Sandbox ប៉ុណ្ណោះ ហើយនឹងត្រូវបិទដោយស្វ័យប្រវត្តិពេលដំណើរការ Live។'
                      : 'Triggers server-side Bakong verification checks (exact amount, recipient & atomic activation). Disabled in live mode.'}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={sandboxSettleMut.isPending}
                      onClick={() => sandboxSettleMut.mutate({ intentId: intent.id, outcome: 'paid' })}
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-600 px-3.5 text-xs font-bold text-white hover:bg-emerald-700"
                    >
                      <Icon name="check_circle" className="text-[15px]" />
                      {km ? 'សាកល្បងបង់ជោគជ័យ' : 'Simulate Verified Paid'}
                    </button>
                    <button
                      type="button"
                      disabled={sandboxSettleMut.isPending}
                      onClick={() => sandboxSettleMut.mutate({ intentId: intent.id, outcome: 'wrong_amount' })}
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-rose-100 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-200"
                    >
                      Test Amount Mismatch
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </UserShell>
  );
}
