import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage, uploadFile } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { toast, useActiveCompany, useCompany } from '@/stores';

type SetupSection =
  | 'onboarding'
  | 'overview'
  | 'profile'
  | 'branding'
  | 'branches'
  | 'payments'
  | 'policies'
  | 'accounting'
  | 'documents'
  | 'team'
  | 'integrations';

interface CompanyBranchRow {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  isHeadOffice: boolean;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  province: string | null;
  country: string | null;
  isActive: boolean;
}

interface CompanyPaymentMethodRow {
  id: string;
  branchId: string | null;
  branch: { id: string; code: string; name: string } | null;
  methodType: string;
  providerName: string;
  accountDisplayName: string;
  accountOwnerName: string | null;
  maskedAccountRef: string | null;
  bakongAccountId: string | null;
  currency: string;
  isPrimary: boolean;
  isDefaultForInvoices: boolean;
  isActive: boolean;
  sortOrder: number;
  staticQrUrl: string | null;
  verificationCapability: string;
  notes: string | null;
}

interface CompanyPolicyRow {
  id: string;
  policyType: string;
  title: string;
  titleKm: string | null;
  contentEn: string;
  contentKm: string | null;
  version: number;
  effectiveFrom: string;
  isActive: boolean;
  updatedByName: string | null;
}

interface AuditRow {
  id: string;
  section: string;
  action: string;
  actorName: string | null;
  createdAt: string;
}

const WIZARD_STEPS = [
  { num: 1, key: 'company_info', label: 'Company Information', labelKm: 'ព័ត៌មានក្រុមហ៊ុន', section: 'profile' as SetupSection, icon: 'business' },
  { num: 2, key: 'branding', label: 'Company Branding', labelKm: 'ស្លាកសញ្ញា និងពណ៌', section: 'branding' as SetupSection, icon: 'palette' },
  { num: 3, key: 'branches', label: 'Addresses & Branches', labelKm: 'សាខា និងអាសយដ្ឋាន', section: 'branches' as SetupSection, icon: 'store' },
  { num: 4, key: 'payment_methods', label: 'Payment Methods & QR', labelKm: 'គណនីទូទាត់ និង QR', section: 'payments' as SetupSection, icon: 'qr_code_2' },
  { num: 5, key: 'policies', label: 'Business Policies', labelKm: 'គោលការណ៍អាជីវកម្ម', section: 'policies' as SetupSection, icon: 'gavel' },
  { num: 6, key: 'accounting_tax', label: 'Accounting & Tax', labelKm: 'គណនេយ្យ និងពន្ធ', section: 'accounting' as SetupSection, icon: 'account_balance' },
  { num: 7, key: 'review_complete', label: 'Review & Complete', labelKm: 'ត្រួតពិនិត្យ និងបញ្ចប់', section: 'onboarding' as SetupSection, icon: 'verified' },
];

const VALID_SECTIONS: SetupSection[] = [
  'onboarding',
  'overview',
  'profile',
  'branding',
  'branches',
  'payments',
  'policies',
  'accounting',
  'documents',
  'team',
  'integrations',
];

export default function CompanySetupHubPage() {
  const { section: rawSection } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const loadCompanies = useCompany((s) => s.loadCompanies);
  const { lang, setLang } = useI18n();
  const km = lang === 'km';

  const section: SetupSection = VALID_SECTIONS.includes(rawSection as SetupSection) ? (rawSection as SetupSection) : 'onboarding';

  // Profile form state
  const [profName, setProfName] = useState('');
  const [profDisplay, setProfDisplay] = useState('');
  const [profKm, setProfKm] = useState('');
  const [profIndustry, setProfIndustry] = useState('');
  const [profReg, setProfReg] = useState('');
  const [profTin, setProfTin] = useState('');
  const [profEmail, setProfEmail] = useState('');
  const [profPhone, setProfPhone] = useState('');
  const [profWeb, setProfWeb] = useState('');
  const [profAddr, setProfAddr] = useState('');
  const [profCity, setProfCity] = useState('');
  const [profDesc, setProfDesc] = useState('');

  // Branding state
  const [brandPrimary, setBrandPrimary] = useState('#4f46e5');
  const [brandSecondary, setBrandSecondary] = useState('#0f172a');
  const [brandAccent, setBrandAccent] = useState('#10b981');
  const [brandNote, setBrandNote] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadTarget, setUploadTarget] = useState<{ kind: 'branding'; assetType: 'logo' | 'altLogo' | 'signature' | 'stamp' } | { kind: 'qr'; paymentMethodId: string } | null>(null);

  // Branch Modal
  const [branchModal, setBranchModal] = useState(false);
  const [brCode, setBrCode] = useState('');
  const [brName, setBrName] = useState('');
  const [brKm, setBrKm] = useState('');
  const [brPhone, setBrPhone] = useState('');
  const [brAddr, setBrAddr] = useState('');
  const [brCity, setBrCity] = useState('Phnom Penh');
  const [brHq, setBrHq] = useState(false);

  // Payment Method Modal
  const [pmModal, setPmModal] = useState(false);
  const [pmType, setPmType] = useState<'BAKONG_KHQR' | 'BANK_TRANSFER' | 'CASH' | 'CARD_PROVIDER' | 'OTHER'>('BAKONG_KHQR');
  const [pmProvider, setPmProvider] = useState('ABA Bank');
  const [pmDisplay, setPmDisplay] = useState('');
  const [pmOwner, setPmOwner] = useState('');
  const [pmRef, setPmRef] = useState('');
  const [pmBakongId, setPmBakongId] = useState('');
  const [pmCurrency, setPmCurrency] = useState<'USD' | 'KHR'>('USD');
  const [pmBranchId, setPmBranchId] = useState('');
  const [pmDefaultInv, setPmDefaultInv] = useState(true);

  // Policy Modal
  const [polModal, setPolModal] = useState(false);
  const [polType, setPolType] = useState<'SALES_TERMS' | 'PAYMENT_TERMS' | 'RETURN_REFUND' | 'DELIVERY' | 'CANCELLATION' | 'INVOICE_NOTES' | 'INVENTORY' | 'OTHER'>('INVOICE_NOTES');
  const [polTitle, setPolTitle] = useState('');
  const [polTitleKm, setPolTitleKm] = useState('');
  const [polEn, setPolEn] = useState('');
  const [polKm, setPolKm] = useState('');

  // Doc settings state
  const [docPaper, setDocPaper] = useState('A4');
  const [docLang, setDocLang] = useState('bilingual');
  const [docRate, setDocRate] = useState('4100');
  const [docTax, setDocTax] = useState('10');
  const [docInvPrefix, setDocInvPrefix] = useState('INV');
  const [docRecPrefix, setDocRecPrefix] = useState('RCP');
  const [docFooterEn, setDocFooterEn] = useState('');
  const [docFooterKm, setDocFooterKm] = useState('');

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['company-settings'] });
    void loadCompanies();
  };

  const overviewQ = useQuery({
    queryKey: ['company-settings', 'overview', activeCompany?.id],
    queryFn: () =>
      api<{
        company: {
          id: string;
          name: string;
          displayName: string | null;
          logoUrl: string | null;
          description: string | null;
          industry: string | null;
          registrationNumber: string | null;
          taxIdentifier: string | null;
          email: string | null;
          phone: string | null;
          website: string | null;
          address: string | null;
          city: string | null;
          baseCurrency: string;
          status: string;
        };
        branding: {
          nameKm: string | null;
          altLogoUrl: string | null;
          signatureUrl: string | null;
          stampUrl: string | null;
          primaryColor: string;
          secondaryColor: string;
          accentColor: string;
          invoiceHeaderNote: string | null;
        } | null;
        branches: CompanyBranchRow[];
        paymentMethods: CompanyPaymentMethodRow[];
        policies: CompanyPolicyRow[];
        docSettings: {
          defaultPaperSize: string;
          defaultLanguage: string;
          exchangeRateKhr: number;
          defaultTaxRatePct: number;
          invoicePrefix: string;
          receiptPrefix: string;
          footerNoteEn: string | null;
          footerNoteKm: string | null;
        } | null;
        acctSettings: { functionalCurrency: string; fiscalYearStart: string; accountingFramework?: string } | null;
        onboarding: { currentStep: number; completedSteps: string[]; completionPct: number; isCompleted: boolean; completedAt: string | null };
        canManage: boolean;
        auditTrail: AuditRow[];
      }>('/company-settings/overview'),
  });

  useEffect(() => {
    const d = overviewQ.data;
    if (!d) return;
    setProfName(d.company.name ?? '');
    setProfDisplay(d.company.displayName ?? '');
    setProfKm(d.branding?.nameKm ?? '');
    setProfIndustry(d.company.industry ?? '');
    setProfReg(d.company.registrationNumber ?? '');
    setProfTin(d.company.taxIdentifier ?? '');
    setProfEmail(d.company.email ?? '');
    setProfPhone(d.company.phone ?? '');
    setProfWeb(d.company.website ?? '');
    setProfAddr(d.company.address ?? '');
    setProfCity(d.company.city ?? '');
    setProfDesc(d.company.description ?? '');
    if (d.branding) {
      setBrandPrimary(d.branding.primaryColor || '#4f46e5');
      setBrandSecondary(d.branding.secondaryColor || '#0f172a');
      setBrandAccent(d.branding.accentColor || '#10b981');
      setBrandNote(d.branding.invoiceHeaderNote ?? '');
    }
    if (d.docSettings) {
      setDocPaper(d.docSettings.defaultPaperSize || 'A4');
      setDocLang(d.docSettings.defaultLanguage || 'bilingual');
      setDocRate(String(d.docSettings.exchangeRateKhr ?? 4100));
      setDocTax(String(d.docSettings.defaultTaxRatePct ?? 10));
      setDocInvPrefix(d.docSettings.invoicePrefix || 'INV');
      setDocRecPrefix(d.docSettings.receiptPrefix || 'RCP');
      setDocFooterEn(d.docSettings.footerNoteEn ?? '');
      setDocFooterKm(d.docSettings.footerNoteKm ?? '');
    }
  }, [overviewQ.data]);

  const saveProfileMut = useMutation({
    mutationFn: () =>
      api('/company-settings/profile', {
        method: 'PATCH',
        body: {
          name: profName.trim(),
          displayName: profDisplay.trim() || null,
          nameKm: profKm.trim() || null,
          industry: profIndustry.trim() || null,
          registrationNumber: profReg.trim() || null,
          taxIdentifier: profTin.trim() || null,
          email: profEmail.trim() || null,
          phone: profPhone.trim() || null,
          website: profWeb.trim() || null,
          address: profAddr.trim() || null,
          city: profCity.trim() || null,
          description: profDesc.trim() || null,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានរក្សាទុកព័ត៌មានក្រុមហ៊ុន' : 'Company profile saved');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const saveBrandingMut = useMutation({
    mutationFn: () =>
      api('/company-settings/branding', {
        method: 'PATCH',
        body: {
          primaryColor: brandPrimary,
          secondaryColor: brandSecondary,
          accentColor: brandAccent,
          invoiceHeaderNote: brandNote.trim() || null,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានរក្សាទុកស្លាកសញ្ញា និងពណ៌' : 'Branding colors & notes saved');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createBranchMut = useMutation({
    mutationFn: () =>
      api('/company-settings/branches', {
        method: 'POST',
        body: {
          code: brCode.trim().toUpperCase(),
          name: brName.trim(),
          nameKm: brKm.trim() || null,
          phone: brPhone.trim() || null,
          address: brAddr.trim() || null,
          city: brCity.trim() || null,
          isHeadOffice: brHq,
        },
      }),
    onSuccess: () => {
      toast.success('Branch added');
      setBranchModal(false);
      setBrCode('');
      setBrName('');
      setBrKm('');
      setBrPhone('');
      setBrAddr('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createPmMut = useMutation({
    mutationFn: () =>
      api('/company-settings/payment-methods', {
        method: 'POST',
        body: {
          methodType: pmType,
          providerName: pmProvider.trim(),
          accountDisplayName: pmDisplay.trim(),
          accountOwnerName: pmOwner.trim() || null,
          accountRef: pmRef.trim() || null,
          bakongAccountId: pmType === 'BAKONG_KHQR' ? pmBakongId.trim() || null : null,
          currency: pmCurrency,
          branchId: pmBranchId || null,
          isDefaultForInvoices: pmDefaultInv,
        },
      }),
    onSuccess: () => {
      toast.success('Payment method saved');
      setPmModal(false);
      setPmDisplay('');
      setPmOwner('');
      setPmRef('');
      setPmBakongId('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const updatePmMut = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      api(`/company-settings/payment-methods/${id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success('Payment method updated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createPolicyMut = useMutation({
    mutationFn: () =>
      api('/company-settings/policies', {
        method: 'POST',
        body: {
          policyType: polType,
          title: polTitle.trim(),
          titleKm: polTitleKm.trim() || null,
          contentEn: polEn.trim(),
          contentKm: polKm.trim() || null,
        },
      }),
    onSuccess: () => {
      toast.success('Business policy published (versioned)');
      setPolModal(false);
      setPolTitle('');
      setPolTitleKm('');
      setPolEn('');
      setPolKm('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const saveDocSettingsMut = useMutation({
    mutationFn: () =>
      api('/company-settings/document-settings', {
        method: 'PATCH',
        body: {
          defaultPaperSize: docPaper,
          defaultLanguage: docLang,
          exchangeRateKhr: Number(docRate) || 4100,
          defaultTaxRatePct: Number(docTax) || 0,
          invoicePrefix: docInvPrefix.trim() || 'INV',
          receiptPrefix: docRecPrefix.trim() || 'RCP',
          footerNoteEn: docFooterEn.trim() || null,
          footerNoteKm: docFooterKm.trim() || null,
        },
      }),
    onSuccess: () => {
      toast.success('Document & printing settings saved');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const completeOnboardingMut = useMutation({
    mutationFn: () => api('/company-settings/onboarding', { method: 'PATCH', body: { currentStep: 7, markCompleted: true } }),
    onSuccess: () => {
      toast.success(km ? 'បានបញ្ចប់ការរៀបចំក្រុមហ៊ុនដោយជោគជ័យ!' : 'Company setup marked complete!');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !uploadTarget) return;
    try {
      if (uploadTarget.kind === 'branding') {
        const form = new FormData();
        form.append('file', file);
        form.append('assetType', uploadTarget.assetType);
        await api('/company-settings/branding/upload', { method: 'POST', form });
        toast.success(`Uploaded ${uploadTarget.assetType} successfully`);
      } else {
        await uploadFile(`/company-settings/payment-methods/${uploadTarget.paymentMethodId}/qr-upload`, file);
        toast.success('Static QR code uploaded');
      }
      invalidate();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const triggerUpload = (target: typeof uploadTarget) => {
    setUploadTarget(target);
    fileInputRef.current?.click();
  };

  const d = overviewQ.data;
  const completedSteps = new Set(d?.onboarding.completedSteps ?? []);

  const navItems: { id: SetupSection; label: string; icon: string }[] = [
    { id: 'onboarding', label: km ? 'វឌ្ឍនភាពរៀបចំ' : 'Setup Progress', icon: 'checklist' },
    { id: 'overview', label: km ? 'ទិដ្ឋភាពទូទៅ' : 'Company Overview', icon: 'grid_view' },
    { id: 'profile', label: km ? 'ព័ត៌មានក្រុមហ៊ុន' : 'Company Profile', icon: 'business' },
    { id: 'branding', label: km ? 'ស្លាកសញ្ញា & ពណ៌' : 'Branding', icon: 'palette' },
    { id: 'branches', label: km ? 'សាខា & អាសយដ្ឋាន' : 'Addresses & Branches', icon: 'store' },
    { id: 'payments', label: km ? 'គណនីទូទាត់ & QR' : 'Payment Methods', icon: 'qr_code_2' },
    { id: 'policies', label: km ? 'គោលការណ៍អាជីវកម្ម' : 'Business Policies', icon: 'gavel' },
    { id: 'accounting', label: km ? 'គណនេយ្យ & ពន្ធ' : 'Accounting & Tax', icon: 'account_balance' },
    { id: 'documents', label: km ? 'ឯកសារ & បោះពុម្ព' : 'Documents & Printing', icon: 'print' },
    { id: 'team', label: km ? 'ក្រុមការងារ & សិទ្ធិ' : 'Team & Permissions', icon: 'groups' },
    { id: 'integrations', label: km ? 'ការភ្ជាប់ប្រព័ន្ធ' : 'Integrations', icon: 'hub' },
  ];

  return (
    <UserShell breadcrumb={km ? 'ការរៀបចំ និងការកំណត់ក្រុមហ៊ុន' : 'Company Setup & Business Settings'}>
      <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleFileChange} />
      <div className="space-y-6">
        <AdminHero
          icon="domain"
          title={km ? 'ការរៀបចំ និងការកំណត់ក្រុមហ៊ុន' : 'Company Setup & Centralized Settings'}
          badge={
            <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-white/90">
              {d?.onboarding.completionPct ?? 0}% {km ? 'រួចរាល់' : 'Configured'}
            </span>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/app/settings"
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 text-sm font-semibold text-blue-700 hover:bg-blue-100"
              >
                <Icon name="person" className="text-[18px]" />
                {km ? 'គណនីផ្ទាល់ខ្លួន' : 'My Account'}
              </Link>
              {d?.canManage && !d?.onboarding.isCompleted && (
                <button
                  type="button"
                  onClick={() => completeOnboardingMut.mutate()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-indigo-900 shadow-sm hover:bg-indigo-50"
                >
                  <Icon name="verified" className="text-[16px]" />
                  {km ? 'បញ្ចប់ការរៀបចំ' : 'Mark Setup Complete'}
                </button>
              )}
            </div>
          }
          stats={
            d
              ? [
                  { icon: 'store', label: 'Branches', value: String(d.branches.filter((b) => b.isActive).length) },
                  { icon: 'qr_code_2', label: 'Payment Accounts', value: String(d.paymentMethods.filter((p) => p.isActive).length) },
                  { icon: 'gavel', label: 'Active Policies', value: String(d.policies.length) },
                  { icon: 'checklist', label: 'Setup Progress', value: `${d.onboarding.completionPct}%` },
                ]
              : undefined
          }
        />

        {/* Centralized Navigation Tabs */}
        <div className="flex flex-wrap gap-1.5 rounded-2xl bg-white p-1.5 shadow-sm ring-1 ring-slate-200/70">
          {navItems.map((it) => (
            <button
              key={it.id}
              type="button"
              onClick={() => navigate(it.id === 'onboarding' ? '/app/company-setup' : `/app/company-setup/${it.id}`)}
              className={cx(
                'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition',
                section === it.id ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100',
              )}
            >
              <Icon name={it.icon} className="text-[15px]" />
              {it.label}
            </button>
          ))}
        </div>

        {overviewQ.isLoading || !d ? (
          <Skeleton className="h-64 w-full rounded-3xl" />
        ) : (
          <>
            {/* ────────── 7-STEP ONBOARDING WIZARD & PROGRESS ────────── */}
            {section === 'onboarding' && (
              <div className="space-y-6 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      {km ? 'ជំហានរៀបចំក្រុមហ៊ុនទាំង ៧' : '7-Step Guided Company Onboarding'}
                    </h2>
                  </div>
                  <div className="w-48">
                    <div className="flex justify-between text-[11px] font-bold text-indigo-700">
                      <span>Progress</span>
                      <span>{d.onboarding.completionPct}%</span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-indigo-600 transition-all" style={{ width: `${d.onboarding.completionPct}%` }} />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {WIZARD_STEPS.map((st) => {
                    const done = completedSteps.has(st.key);
                    return (
                      <button
                        key={st.key}
                        type="button"
                        onClick={() => navigate(st.section === 'onboarding' ? '/app/company-setup' : `/app/company-setup/${st.section}`)}
                        className={cx(
                          'flex flex-col justify-between rounded-2xl border p-4 text-left transition hover:border-indigo-400',
                          done ? 'border-emerald-200 bg-emerald-50/40' : 'border-slate-200 bg-white',
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <span className={cx('flex h-8 w-8 items-center justify-center rounded-xl text-xs font-bold', done ? 'bg-emerald-600 text-white' : 'bg-indigo-100 text-indigo-700')}>
                            {done ? <Icon name="check" className="text-[18px]" /> : st.num}
                          </span>
                          <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', done ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                            {done ? 'Completed' : 'Pending'}
                          </span>
                        </div>
                        <div className="mt-3">
                          <div className="text-sm font-bold text-slate-900">{km ? st.labelKm : st.label}</div>
                          <div className="mt-0.5 text-[11px] text-indigo-600 font-semibold">Configure →</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ────────── COMPANY OVERVIEW & AUDIT ────────── */}
            {section === 'overview' && (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 lg:col-span-2">
                  <div className="flex items-center gap-4">
                    {d.company.logoUrl ? (
                      <img src={d.company.logoUrl} alt="Logo" className="h-16 w-16 rounded-2xl object-contain ring-1 ring-slate-200 p-1" />
                    ) : (
                      <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-700">
                        <Icon name="business" className="text-[32px]" />
                      </div>
                    )}
                    <div>
                      <h2 className="text-lg font-bold text-slate-900">{d.company.displayName || d.company.name}</h2>
                      {d.branding?.nameKm && <div className="text-sm text-slate-600">{d.branding.nameKm}</div>}
                      <div className="mt-1 flex flex-wrap gap-2 text-xs text-slate-500">
                        <span>TIN: <b>{d.company.taxIdentifier || 'Not set'}</b></span>
                        <span>• Reg: <b>{d.company.registrationNumber || 'Not set'}</b></span>
                        <span>• Currency: <b>{d.company.baseCurrency}</b></span>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                    <div className="rounded-2xl bg-slate-50 p-3">
                      <div className="text-slate-400">Head Office</div>
                      <div className="mt-0.5 font-semibold text-slate-800">{d.company.address || d.company.city || 'Not set'}</div>
                    </div>
                    <div className="rounded-2xl bg-slate-50 p-3">
                      <div className="text-slate-400">Contact</div>
                      <div className="mt-0.5 font-semibold text-slate-800">{d.company.phone || d.company.email || 'Not set'}</div>
                    </div>
                    <div className="rounded-2xl bg-slate-50 p-3">
                      <div className="text-slate-400">Invoice Payment Default</div>
                      <div className="mt-0.5 font-semibold text-emerald-700">
                        {d.paymentMethods.find((p) => p.isDefaultForInvoices)?.accountDisplayName || 'None set'}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <h3 className="mb-3 text-sm font-bold text-slate-900">Recent Settings Audit</h3>
                  <div className="space-y-2 text-xs">
                    {d.auditTrail.slice(0, 8).map((a) => (
                      <div key={a.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                        <div>
                          <div className="font-semibold text-slate-800">{a.action}</div>
                          <div className="text-[10px] text-slate-500">{a.section} • {a.actorName ?? 'System'}</div>
                        </div>
                        <span className="font-mono text-[10px] text-slate-400">{fmtDateTime(a.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* ────────── COMPANY PROFILE (EN & KM) ────────── */}
            {section === 'profile' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  saveProfileMut.mutate();
                }}
                className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 text-xs"
              >
                <h2 className="text-base font-bold text-slate-900">Company Profile (Legal, Khmer &amp; Tax Details)</h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <label className="block">
                    <span className="font-semibold text-slate-700">Legal Company Name *</span>
                    <input required value={profName} onChange={(e) => setProfName(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Trading / Display Name</span>
                    <input value={profDisplay} onChange={(e) => setProfDisplay(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Khmer Name (ឈ្មោះក្រុមហ៊ុនជាភាសាខ្មែរ)</span>
                    <input value={profKm} onChange={(e) => setProfKm(e.target.value)} placeholder="ក្រុមហ៊ុន ណិចសូរ៉ា" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Business Category / Industry</span>
                    <input value={profIndustry} onChange={(e) => setProfIndustry(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">MOC Registration Reference</span>
                    <input value={profReg} onChange={(e) => setProfReg(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">GDT Tax ID (TIN)</span>
                    <input value={profTin} onChange={(e) => setProfTin(e.target.value)} placeholder="K001-901234567" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Phone</span>
                    <input value={profPhone} onChange={(e) => setProfPhone(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Email</span>
                    <input type="email" value={profEmail} onChange={(e) => setProfEmail(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Website</span>
                    <input value={profWeb} onChange={(e) => setProfWeb(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <label className="block sm:col-span-2">
                    <span className="font-semibold text-slate-700">Head Office Address</span>
                    <input value={profAddr} onChange={(e) => setProfAddr(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">City / Province</span>
                    <input value={profCity} onChange={(e) => setProfCity(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                </div>
                <label className="block">
                  <span className="font-semibold text-slate-700">Company Description</span>
                  <textarea rows={2} value={profDesc} onChange={(e) => setProfDesc(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                </label>
                {d.canManage && (
                  <div className="flex justify-end">
                    <button type="submit" disabled={saveProfileMut.isPending} className="rounded-xl bg-indigo-600 px-5 py-2 font-semibold text-white hover:bg-indigo-700">
                      Save Company Profile
                    </button>
                  </div>
                )}
              </form>
            )}

            {/* ────────── BRANDING (LOGO, ALT LOGO, SIGNATURE, STAMP, COLORS) ────────── */}
            {section === 'branding' && (
              <div className="space-y-6 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 text-xs">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Branding Assets &amp; Document Identity</h2>
                  <p className="text-slate-500">Automatically reused across Invoices, Receipts, Payslips, PDF Reports, Smart Forms, and Dashboards (PNG/JPG/WebP up to 3 MB).</p>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {(
                    [
                      { key: 'logo', label: 'Primary Logo', url: d.company.logoUrl },
                      { key: 'altLogo', label: 'Alternate Logo', url: d.branding?.altLogoUrl },
                      { key: 'signature', label: 'Authorized Signature', url: d.branding?.signatureUrl },
                      { key: 'stamp', label: 'Company Stamp / Seal', url: d.branding?.stampUrl },
                    ] as const
                  ).map((asset) => (
                    <div key={asset.key} className="flex flex-col items-center justify-between rounded-2xl border border-slate-200 p-4 text-center">
                      <div className="font-bold text-slate-800">{asset.label}</div>
                      <div className="my-3 flex h-24 w-full items-center justify-center rounded-xl bg-slate-50 p-2">
                        {asset.url ? (
                          <img src={asset.url} alt={asset.label} className="max-h-20 max-w-full object-contain" />
                        ) : (
                          <Icon name="image" className="text-[32px] text-slate-300" />
                        )}
                      </div>
                      {d.canManage && (
                        <button
                          type="button"
                          onClick={() => triggerUpload({ kind: 'branding', assetType: asset.key })}
                          className="w-full rounded-xl bg-slate-100 py-1.5 font-semibold text-slate-700 hover:bg-indigo-600 hover:text-white"
                        >
                          Upload {asset.label}
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveBrandingMut.mutate();
                  }}
                  className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-4"
                >
                  <label className="block">
                    <span className="font-semibold text-slate-700">Primary Brand Color</span>
                    <div className="mt-1 flex items-center gap-2">
                      <input type="color" value={brandPrimary} onChange={(e) => setBrandPrimary(e.target.value)} className="h-9 w-12 rounded-lg border" />
                      <input value={brandPrimary} onChange={(e) => setBrandPrimary(e.target.value)} className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                    </div>
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Secondary Color</span>
                    <div className="mt-1 flex items-center gap-2">
                      <input type="color" value={brandSecondary} onChange={(e) => setBrandSecondary(e.target.value)} className="h-9 w-12 rounded-lg border" />
                      <input value={brandSecondary} onChange={(e) => setBrandSecondary(e.target.value)} className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                    </div>
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Accent Color</span>
                    <div className="mt-1 flex items-center gap-2">
                      <input type="color" value={brandAccent} onChange={(e) => setBrandAccent(e.target.value)} className="h-9 w-12 rounded-lg border" />
                      <input value={brandAccent} onChange={(e) => setBrandAccent(e.target.value)} className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                    </div>
                  </label>
                  <div className="flex items-end">
                    {d.canManage && (
                      <button type="submit" disabled={saveBrandingMut.isPending} className="w-full rounded-xl bg-indigo-600 py-2.5 font-semibold text-white hover:bg-indigo-700">
                        Save Brand Colors
                      </button>
                    )}
                  </div>
                </form>
              </div>
            )}

            {/* ────────── BRANCHES ────────── */}
            {section === 'branches' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">Addresses &amp; Branch Locations</h2>
                  </div>
                  {d.canManage && (
                    <button type="button" onClick={() => setBranchModal(true)} className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                      + Add Branch
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {d.branches.map((b) => (
                    <div key={b.id} className="rounded-2xl border border-slate-200 p-4 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-indigo-700">{b.code}</span>
                        <div className="flex gap-1.5">
                          {b.isHeadOffice && <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700">HEAD OFFICE</span>}
                          <StatusPill status={b.isActive ? 'ACTIVE' : 'INACTIVE'} />
                        </div>
                      </div>
                      <div className="mt-2 text-sm font-bold text-slate-900">{b.name}</div>
                      {b.nameKm && <div className="text-slate-500">{b.nameKm}</div>}
                      <div className="mt-2 text-slate-600">{b.address || b.city || 'No address set'}</div>
                      {b.phone && <div className="mt-1 font-mono text-slate-500">{b.phone}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ────────── MULTIPLE PAYMENT METHODS & STATIC QR CODES ────────── */}
            {section === 'payments' && (
              <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">SME Customer Payment Accounts &amp; Static QR Codes</h2>
                  </div>
                  {d.canManage && (
                    <button type="button" onClick={() => setPmModal(true)} className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                      + Add Payment Account
                    </button>
                  )}
                </div>

                {d.paymentMethods.length === 0 ? (
                  <EmptyState icon="qr_code_2" title="No customer payment methods configured" description="Add your company's Bakong KHQR, ABA/ACLEDA Bank Transfer, or Cash account to appear on invoices and receipts." />
                ) : (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                    {d.paymentMethods.map((pm) => (
                      <div key={pm.id} className={cx('flex flex-col justify-between rounded-2xl border p-4 text-xs', pm.isActive ? 'border-slate-200 bg-white' : 'border-slate-100 bg-slate-50 opacity-70')}>
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="rounded-lg bg-indigo-50 px-2 py-0.5 font-mono text-[10px] font-bold text-indigo-700">{pm.methodType}</span>
                            <div className="flex gap-1">
                              {pm.isDefaultForInvoices && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">INVOICE DEFAULT</span>}
                              <StatusPill status={pm.isActive ? 'ACTIVE' : 'INACTIVE'} />
                            </div>
                          </div>
                          <div className="mt-2 text-sm font-bold text-slate-900">{pm.accountDisplayName}</div>
                          <div className="text-slate-600">
                            {pm.providerName} • {pm.currency} {pm.maskedAccountRef ? `• ${pm.maskedAccountRef}` : ''}
                          </div>
                          {pm.bakongAccountId && <div className="mt-0.5 font-mono text-[11px] text-indigo-700">Bakong ID: {pm.bakongAccountId} · exact-amount KHQR on pay links</div>}
                          {pm.accountOwnerName && <div className="mt-0.5 text-[11px] text-slate-500">Owner: {pm.accountOwnerName}</div>}
                          <div className="mt-1 text-[11px] text-slate-500">
                            Branch: <b>{pm.branch ? `${pm.branch.code} (${pm.branch.name})` : 'All Branches'}</b>
                          </div>
                          {pm.staticQrUrl && (
                            <div className="mt-3 flex justify-center rounded-xl bg-slate-50 p-2">
                              <img src={pm.staticQrUrl} alt="Payment QR" className="h-28 w-28 object-contain" />
                            </div>
                          )}
                        </div>
                        {d.canManage && (
                          <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-100 pt-3">
                            <button
                              type="button"
                              onClick={() => triggerUpload({ kind: 'qr', paymentMethodId: pm.id })}
                              className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-indigo-600 hover:text-white"
                            >
                              {pm.staticQrUrl ? 'Replace QR' : 'Upload QR'}
                            </button>
                            {!pm.isDefaultForInvoices && pm.isActive && (
                              <button
                                type="button"
                                onClick={() => updatePmMut.mutate({ id: pm.id, body: { isDefaultForInvoices: true } })}
                                className="rounded-lg bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                              >
                                Set Default
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => updatePmMut.mutate({ id: pm.id, body: { isActive: !pm.isActive } })}
                              className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-200"
                            >
                              {pm.isActive ? 'Disable' : 'Enable'}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ────────── BUSINESS POLICIES (VERSIONED EN & KM) ────────── */}
            {section === 'policies' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">Versioned Business Policies (English &amp; Khmer)</h2>
                  </div>
                  {d.canManage && (
                    <button type="button" onClick={() => setPolModal(true)} className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                      + Publish Policy
                    </button>
                  )}
                </div>
                {d.policies.length === 0 ? (
                  <EmptyState icon="gavel" title="No business policies published yet" description="Publish Sales Terms, Payment Terms, Return/Refund Policy, or Invoice Notes in English and Khmer." />
                ) : (
                  <div className="space-y-3">
                    {d.policies.map((p) => (
                      <div key={p.id} className="rounded-2xl border border-slate-200 p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="rounded-lg bg-indigo-50 px-2 py-0.5 font-mono text-[10px] font-bold text-indigo-700">{p.policyType}</span>
                            <span className="text-sm font-bold text-slate-900">{p.title}</span>
                            {p.titleKm && <span className="text-slate-500">({p.titleKm})</span>}
                          </div>
                          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-mono text-[10px] font-bold text-emerald-700">
                            v{p.version} • Effective {p.effectiveFrom.slice(0, 10)}
                          </span>
                        </div>
                        <p className="mt-2 whitespace-pre-line text-slate-700">{p.contentEn}</p>
                        {p.contentKm && <p className="mt-1.5 whitespace-pre-line text-slate-600">{p.contentKm}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ────────── ACCOUNTING & TAX (REUSES EXISTING SMART ACCOUNTING) ────────── */}
            {section === 'accounting' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 text-xs space-y-4">
                <h2 className="text-base font-bold text-slate-900">Accounting &amp; Tax Preferences (Shared with Smart Accounting)</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="rounded-2xl bg-slate-50 p-4">
                    <div className="text-slate-400">Functional Currency</div>
                    <div className="mt-1 text-base font-bold text-slate-900">{d.acctSettings?.functionalCurrency ?? d.company.baseCurrency}</div>
                  </div>
                  <div className="rounded-2xl bg-slate-50 p-4">
                    <div className="text-slate-400">Fiscal Year Start</div>
                    <div className="mt-1 text-base font-bold text-slate-900">{d.acctSettings?.fiscalYearStart ?? '01-01'}</div>
                  </div>
                  <div className="rounded-2xl bg-slate-50 p-4">
                    <div className="text-slate-400">Tax ID (GDT TIN)</div>
                    <div className="mt-1 text-base font-bold text-slate-900">{d.company.taxIdentifier || 'Not set'}</div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link to="/app/accounting/settings" className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">
                    Open Smart Accounting Settings →
                  </Link>
                  <Link to="/app/tax" className="rounded-xl border border-slate-200 px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50">
                    Open Cambodia Tax Center (GDT) →
                  </Link>
                </div>
              </div>
            )}

            {/* ────────── DOCUMENTS & PRINTING (REUSES DOCUMENT STUDIO SETTINGS) ────────── */}
            {section === 'documents' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  saveDocSettingsMut.mutate();
                }}
                className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 text-xs"
              >
                <h2 className="text-base font-bold text-slate-900">Documents &amp; Printing Defaults (Document Studio)</h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <label className="block">
                    <span className="font-semibold text-slate-700">Default Paper Size</span>
                    <select value={docPaper} onChange={(e) => setDocPaper(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                      <option value="A4">A4 (Invoices &amp; Reports)</option>
                      <option value="A5">A5 (Receipts)</option>
                      <option value="THERMAL_80MM">Thermal 80mm (POS)</option>
                      <option value="THERMAL_58MM">Thermal 58mm (POS)</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Default Document Language</span>
                    <select value={docLang} onChange={(e) => setDocLang(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                      <option value="bilingual">Bilingual (Khmer + English)</option>
                      <option value="en">English Only</option>
                      <option value="km">Khmer Only</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">KHR Exchange Rate (per 1 USD)</span>
                    <input type="number" value={docRate} onChange={(e) => setDocRate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Default VAT / Tax (%)</span>
                    <input type="number" step="0.5" value={docTax} onChange={(e) => setDocTax(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Invoice Prefix</span>
                    <input value={docInvPrefix} onChange={(e) => setDocInvPrefix(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Receipt Prefix</span>
                    <input value={docRecPrefix} onChange={(e) => setDocRecPrefix(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                  </label>
                  <label className="block sm:col-span-3">
                    <span className="font-semibold text-slate-700">Default Footer Note (English)</span>
                    <input value={docFooterEn} onChange={(e) => setDocFooterEn(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <label className="block sm:col-span-3">
                    <span className="font-semibold text-slate-700">Default Footer Note (Khmer)</span>
                    <input value={docFooterKm} onChange={(e) => setDocFooterKm(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                </div>
                {d.canManage && (
                  <div className="flex justify-end">
                    <button type="submit" disabled={saveDocSettingsMut.isPending} className="rounded-xl bg-indigo-600 px-5 py-2 font-semibold text-white hover:bg-indigo-700">
                      Save Document Defaults
                    </button>
                  </div>
                )}
              </form>
            )}

            {/* ────────── TEAM & PERMISSIONS / INTEGRATIONS SHORTCUTS ────────── */}
            {section === 'team' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 text-xs space-y-3">
                <h2 className="text-base font-bold text-slate-900">Team &amp; Permissions (Workspace RBAC)</h2>
                <Link to={`/app/companies/${d.company.id}/members`} className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">
                  Open Team &amp; Role Management →
                </Link>
              </div>
            )}

            {section === 'integrations' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 text-xs space-y-3">
                <h2 className="text-base font-bold text-slate-900">Integrations &amp; Automation</h2>
                <p className="text-slate-600">Manage event-driven automation rules, Sales → Payroll commissions, Smart Forms sync, and Social Commerce pages.</p>
                <div className="flex flex-wrap gap-2">
                  <Link to="/app/automation" className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">
                    Open Automation &amp; Auto Reports →
                  </Link>
                  <Link to="/app/social" className="rounded-xl border border-slate-200 px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50">
                    Open Social Commerce Pages →
                  </Link>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Add Branch Modal */}
      <Modal open={branchModal} onClose={() => setBranchModal(false)} title="Add Branch Location">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            createBranchMut.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Branch Code *</span>
              <input required value={brCode} onChange={(e) => setBrCode(e.target.value)} placeholder="SR-01" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Branch Name *</span>
              <input required value={brName} onChange={(e) => setBrName(e.target.value)} placeholder="Siem Reap Branch" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <label className="block">
            <span className="font-semibold text-slate-700">Khmer Name</span>
            <input value={brKm} onChange={(e) => setBrKm(e.target.value)} placeholder="សាខាសៀមរាប" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Phone</span>
              <input value={brPhone} onChange={(e) => setBrPhone(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">City / Province</span>
              <input value={brCity} onChange={(e) => setBrCity(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <label className="block">
            <span className="font-semibold text-slate-700">Street Address</span>
            <input value={brAddr} onChange={(e) => setBrAddr(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={brHq} onChange={(e) => setBrHq(e.target.checked)} />
            <span className="font-semibold text-slate-700">Set as Head Office</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setBranchModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
            <button type="submit" disabled={createBranchMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">Save Branch</button>
          </div>
        </form>
      </Modal>

      {/* Add Payment Method Modal */}
      <Modal open={pmModal} onClose={() => setPmModal(false)} title="Add Customer Payment Account">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            createPmMut.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Method Type</span>
              <select value={pmType} onChange={(e) => setPmType(e.target.value as typeof pmType)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="BAKONG_KHQR">Bakong / KHQR</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="CASH">Cash</option>
                <option value="CARD_PROVIDER">Card Provider</option>
                <option value="OTHER">Other</option>
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Currency</span>
              <select value={pmCurrency} onChange={(e) => setPmCurrency(e.target.value as 'USD' | 'KHR')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="USD">USD ($)</option>
                <option value="KHR">KHR (៛)</option>
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Provider Name *</span>
              <input required value={pmProvider} onChange={(e) => setPmProvider(e.target.value)} placeholder="ABA Bank / ACLEDA / Bakong" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Display Label *</span>
              <input required value={pmDisplay} onChange={(e) => setPmDisplay(e.target.value)} placeholder="ABA USD Main QR" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Account Owner Name</span>
              <input value={pmOwner} onChange={(e) => setPmOwner(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Account Ref (auto-masked)</span>
              <input value={pmRef} onChange={(e) => setPmRef(e.target.value)} placeholder="Last 4 or account #" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
          </div>
          {pmType === 'BAKONG_KHQR' && (
            <label className="block">
              <span className="font-semibold text-slate-700">Bakong ID (optional)</span>
              <input value={pmBakongId} onChange={(e) => setPmBakongId(e.target.value)} placeholder="myshop@aclb" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
              <span className="mt-1 block text-[11px] text-slate-500">Your public receiving ID. With it, order pay links show a KHQR with the exact amount already filled in.</span>
            </label>
          )}
          <label className="block">
            <span className="font-semibold text-slate-700">Branch Association (Optional)</span>
            <select value={pmBranchId} onChange={(e) => setPmBranchId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
              <option value="">All Branches (Company-wide)</option>
              {(d?.branches ?? []).map((b) => (
                <option key={b.id} value={b.id}>{b.code} — {b.name}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={pmDefaultInv} onChange={(e) => setPmDefaultInv(e.target.checked)} />
            <span className="font-semibold text-slate-700">Default payment account for Invoices &amp; Receipts</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPmModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
            <button type="submit" disabled={createPmMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">Save Payment Account</button>
          </div>
        </form>
      </Modal>

      {/* Publish Business Policy Modal */}
      <Modal open={polModal} onClose={() => setPolModal(false)} title="Publish Business Policy (Versioned)">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            createPolicyMut.mutate();
          }}
        >
          <label className="block">
            <span className="font-semibold text-slate-700">Policy Type</span>
            <select value={polType} onChange={(e) => setPolType(e.target.value as typeof polType)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
              <option value="INVOICE_NOTES">Invoice Terms &amp; Notes</option>
              <option value="PAYMENT_TERMS">Customer Payment Terms</option>
              <option value="SALES_TERMS">Sales Terms</option>
              <option value="RETURN_REFUND">Return &amp; Refund Policy</option>
              <option value="DELIVERY">Delivery Policy</option>
              <option value="CANCELLATION">Cancellation Policy</option>
              <option value="INVENTORY">Inventory Policy</option>
              <option value="OTHER">Other Policy</option>
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Title (English) *</span>
              <input required value={polTitle} onChange={(e) => setPolTitle(e.target.value)} placeholder="Standard Payment Terms" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Title (Khmer)</span>
              <input value={polTitleKm} onChange={(e) => setPolTitleKm(e.target.value)} placeholder="លក្ខខណ្ឌទូទាត់ប្រាក់" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <label className="block">
            <span className="font-semibold text-slate-700">Policy Content (English) *</span>
            <textarea required rows={3} value={polEn} onChange={(e) => setPolEn(e.target.value)} placeholder="Payment due within 7 days via KHQR or Bank Transfer..." className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <label className="block">
            <span className="font-semibold text-slate-700">Policy Content (Khmer)</span>
            <textarea rows={3} value={polKm} onChange={(e) => setPolKm(e.target.value)} placeholder="សូមទូទាត់ប្រាក់ក្នុងរយៈពេល ៧ ថ្ងៃ..." className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPolModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
            <button type="submit" disabled={createPolicyMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">Publish Version</button>
          </div>
        </form>
      </Modal>
    </UserShell>
  );
}
