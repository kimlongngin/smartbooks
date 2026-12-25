import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { SmartPurchaseWizardModal } from './SmartPurchaseWizardModal';
import { AccountSelect, BillReceivedTab, BillTrackerTab, EnterBillTab, PayBillsTab, PayablesReportsTab, ReceiveItemsTab, VendorCenterTab, useBillAccounts } from './VendorFlowTabs';
import { GoodsReceiptsTab, PurchaseOrdersTab, PurchaseRequestsTab, PurchaseReturnsTab, VendorBillsTab, VendorPaymentsTab, VendorQuotationsTab } from './VendorOperationsTabs';

type TabKey =
  | 'center'
  | 'tracker'
  | 'enter-bill'
  | 'pay-bills'
  | 'receive-bill'
  | 'receive'
  | 'bill-received'
  | 'ap-reports'
  | 'overview'
  | 'vendors'
  | 'requests'
  | 'quotations'
  | 'orders'
  | 'receipts'
  | 'bills'
  | 'payments'
  | 'returns'
  | 'reports'
  | 'ai-insights'
  | 'settings';

/** QuickBooks order: Vendor Center · Bill Tracker | Enter Bills · Pay Bills | POs · Receive and bill · Receive · Bill for received | reports */
const TABS: { key: TabKey; en: string; km: string; icon: string; group: number; nav?: string }[] = [
  { key: 'center', en: 'Vendor Center', km: 'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់', icon: 'storefront', group: 1 },
  { key: 'tracker', en: 'Bill Tracker', km: 'តាមដានវិក្កយបត្រ', icon: 'dashboard', group: 1 },
  { key: 'enter-bill', en: 'Enter Bills', km: 'បញ្ចូលវិក្កយបត្រ', icon: 'receipt_long', group: 2 },
  { key: 'pay-bills', en: 'Pay Bills', km: 'បង់វិក្កយបត្រ', icon: 'payments', group: 2 },
  { key: 'orders', en: 'Purchase Orders', km: 'ប័ណ្ណបញ្ជាទិញ', icon: 'shopping_bag', group: 3 },
  { key: 'receive-bill', en: 'Receive Items & Bill', km: 'ទទួល & វិក្កយបត្រ', icon: 'add_shopping_cart', group: 3 },
  { key: 'receive', en: 'Receive Items', km: 'ទទួលទំនិញ', icon: 'move_to_inbox', group: 3 },
  { key: 'bill-received', en: 'Bill for Received Items', km: 'វិក្កយបត្រទំនិញទទួល', icon: 'fact_check', group: 3 },
  { key: 'returns', en: 'Returns & Credits', km: 'ប្រគល់ & ឥណទាន', icon: 'assignment_return', group: 4 },
  { key: 'ap-reports', en: 'A/P Reports', km: 'របាយការណ៍ត្រូវបង់', icon: 'bar_chart', group: 4 },
  { key: 'overview', en: 'Overview', km: 'ទិដ្ឋភាពទូទៅ', icon: 'space_dashboard', group: 5 },
  { key: 'vendors', en: 'Vendor list', km: 'បញ្ជីអ្នកផ្គត់ផ្គង់', icon: 'list', group: 5 },
  { key: 'requests', en: 'Purchase Requests', km: 'សំណើទិញ', icon: 'assignment', group: 5 },
  { key: 'quotations', en: 'Quotations', km: 'សម្រង់តម្លៃ', icon: 'compare_arrows', group: 5 },
  { key: 'receipts', en: 'Receipt history', km: 'ប្រវត្តិទទួល', icon: 'inventory', group: 5 },
  { key: 'bills', en: 'All bills', km: 'វិក្កយបត្រទាំងអស់', icon: 'description', group: 5 },
  { key: 'payments', en: 'Payment history', km: 'ប្រវត្តិបង់ប្រាក់', icon: 'history', group: 5 },
  { key: 'reports', en: 'Spend', km: 'ចំណាយ', icon: 'insights', group: 5 },
  { key: 'ai-insights', en: 'AI Insights', km: 'AI វិភាគ', icon: 'auto_awesome', group: 5 },
  { key: 'settings', en: 'Settings', km: 'ការកំណត់', icon: 'tune', group: 5 },
];

const money = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const inputCls = 'h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-[13px] text-slate-900 focus:border-blue-500 focus:outline-none';

export default function VendorManagementPage() {
  const { tab: tabParam } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();

  const activeTab: TabKey = TABS.some((x) => x.key === tabParam) ? (tabParam as TabKey) : 'tracker';
  const billAccountsQ = useBillAccounts();
  const [wizardOpen, setWizardOpen] = useState(false);

  useEffect(() => {
    if (searchParams.get('wizard')) {
      setWizardOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('wizard');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);
  const [vendorSearch, setVendorSearch] = useState('');
  const [newVendorOpen, setNewVendorOpen] = useState(false);
  const emptyVendor = { companyName: '', contactPerson: '', phone: '', email: '', address: '', taxId: '', paymentTermsDays: '30', bankName: '', bankAccountNumber: '', creditLimit: '0', defaultExpenseAccountCode: '' };
  const [vForm, setVForm] = useState(emptyVendor);

  const overviewQ = useQuery({
    queryKey: ['procurement', 'overview', company?.id],
    queryFn: () =>
      api<{
        kpis: {
          vendorsCount: number;
          openPrs: number;
          openPos: number;
          monthSpend: number;
          totalPurchases: number;
          outstandingAp: number;
          overdueCount: number;
          overdueAmount: number;
          dueSoonAmount: number;
          matchHolds: number;
          matchAccuracyPct: number;
          defectRatePct: number;
          vendorCreditsTotal: number;
        };
        spendByVendor: { name: string; total: number; owed: number }[];
        spendByCategory: { category: string; total: number }[];
      }>('/procurement/overview'),
    enabled: Boolean(company?.id),
  });

  const vendorsQ = useQuery({
    queryKey: ['procurement', 'vendors', vendorSearch, company?.id],
    queryFn: () =>
      api<{
        items: {
          id: string;
          vendorCode: string;
          companyName: string;
          contactPerson: string | null;
          phone: string | null;
          taxId: string | null;
          paymentTermsDays: number;
          bankName: string | null;
          status: string;
          metrics: { totalPurchases: number; outstanding: number; overdue: number; onTimeRatePct: number; defectRatePct: number };
        }[];
      }>('/procurement/vendors', { query: { q: vendorSearch.trim() || undefined } }),
    enabled: Boolean(company?.id) && activeTab === 'vendors',
  });

  const aiQ = useQuery({
    queryKey: ['procurement', 'ai-insights', company?.id],
    queryFn: () =>
      api<{
        reorderSuggestions: { productId: string; sku: string; name: string; stockQty: number; unit: string; suggestedQty: number; estCost: number }[];
        paymentSchedule: { billId: string; billNumber: string; supplierName: string; balance: number; dueDate: string | null; daysUntilDue: number; priority: string }[];
        matchHoldCount: number;
        concentration: { vendorName: string; pct: number; warning: boolean } | null;
      }>('/procurement/ai-insights'),
    enabled: Boolean(company?.id) && (activeTab === 'ai-insights' || activeTab === 'reports'),
  });

  const settingsQ = useQuery({
    queryKey: ['procurement', 'settings', company?.id],
    queryFn: () =>
      api<{
        settings: {
          requireApprovalAboveUsd: number;
          blockSelfApproval: boolean;
          qtyTolerancePct: number;
          priceTolerancePct: number;
          enableGrniPosting: boolean;
          requireBankChangeApproval: boolean;
          defaultPaymentTermsDays: number;
          rfqPriceWeight: number;
          rfqLeadTimeWeight: number;
          rfqTermsWeight: number;
          rfqHistoryWeight: number;
        };
        rules: { id: string; name: string; purchaseType: string | null; minAmountUsd: number; approverRole: string; level: number }[];
      }>('/procurement/settings'),
    enabled: Boolean(company?.id) && activeTab === 'settings',
  });

  const createVendorMut = useMutation({
    mutationFn: () =>
      api('/procurement/vendors', {
        method: 'POST',
        body: {
          companyName: vForm.companyName.trim(),
          contactPerson: vForm.contactPerson.trim() || null,
          phone: vForm.phone.trim() || null,
          email: vForm.email.trim() || null,
          taxId: vForm.taxId.trim() || null,
          address: vForm.address.trim() || null,
          defaultExpenseAccountCode: vForm.defaultExpenseAccountCode || null,
          paymentTermsDays: vForm.paymentTermsDays === '' ? 30 : Number(vForm.paymentTermsDays),
          bankName: vForm.bankName.trim() || null,
          bankAccountNumber: vForm.bankAccountNumber.trim() || null,
          creditLimit: Number(vForm.creditLimit) || 0,
        },
      }),
    onSuccess: () => {
      toast.success(t('Vendor created', 'បានបង្កើតអ្នកផ្គត់ផ្គង់'));
      setNewVendorOpen(false);
      setVForm(emptyVendor);
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const saveSettingsMut = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api('/procurement/settings', { method: 'PUT', body: patch }),
    onSuccess: () => {
      toast.success(t('Procurement settings saved', 'បានរក្សាទុកការកំណត់ការទិញ'));
      void qc.invalidateQueries({ queryKey: ['procurement', 'settings'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const kpis = overviewQ.data?.kpis;
  // Same query (and cache) as the menu badges
  const navQ = useQuery({
    queryKey: ['me', 'nav-counts', company?.id],
    queryFn: () => api<{ counts: Record<string, number> }>('/me/nav-counts'),
    enabled: Boolean(company?.id),
    refetchInterval: 15_000,
  });

  return (
    <UserShell breadcrumb={t('Smart Procurement & Vendors', 'ការទិញឆ្លាតវៃ & អ្នកផ្គត់ផ្គង់')}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-4 py-5 lg:px-6" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-2xs">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 text-white shadow-sm">
              <Icon name="local_shipping" className="text-[24px]" />
            </span>
            <div>
              <h1 className="text-[19px] font-bold tracking-tight text-slate-900">{t('Smart Procurement & Accounts Payable', 'ការទិញឆ្លាតវៃ & គណនីត្រូវបង់')}</h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setNewVendorOpen(true)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Icon name="person_add" className="text-[18px]" /> {t('Add Vendor', 'បន្ថែមអ្នកផ្គត់ផ្គង់')}
            </button>
            <button
              type="button"
              onClick={() => setWizardOpen(true)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 text-sm font-bold text-white shadow-sm hover:from-blue-700 hover:to-indigo-700"
            >
              <Icon name="add_shopping_cart" className="text-[18px]" /> {t('New Purchase', 'ការទិញថ្មី')}
            </button>
          </div>
        </div>

        {/* Tabs in QuickBooks order, groups split by a thin line */}
        <div className="scroll-thin flex items-center gap-1.5 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1.5">
          {TABS.map((tab, i) => {
            const sep = i > 0 && TABS[i - 1]!.group !== tab.group;
            const active = activeTab === tab.key;
            const work = navQ.data?.counts?.[`/app/vendors/${tab.key}`] ?? 0;
            const badge = work > 0 ? work :
              tab.key === 'requests' && kpis?.openPrs
                ? kpis.openPrs
                : tab.key === 'bills' && kpis?.matchHolds
                  ? kpis.matchHolds
                  : tab.key === 'orders' && kpis?.openPos
                    ? kpis.openPos
                    : 0;
            return (
              <span key={tab.key} className="flex shrink-0 items-center gap-1.5">
              {sep && <span className="mx-0.5 h-6 w-px bg-slate-200" />}
              <button
                type="button"
                onClick={() => navigate(`/app/vendors/${tab.key}`)}
                className={cx(
                  'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[13px] font-semibold transition',
                  active ? 'bg-amber-500 text-white shadow-sm' : tab.group === 5 ? 'text-slate-400 hover:bg-slate-100 hover:text-slate-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                )}
              >
                <Icon name={tab.icon} className="text-[17px]" />
                {km ? tab.km : tab.en}
                {badge > 0 && (
                  <span className={cx('rounded-full px-1.5 py-0.5 font-code-mono text-[10px] font-bold leading-none', active ? 'bg-white/25 text-white' : 'bg-red-600 text-white')}>
                    {badge}
                  </span>
                )}
              </button>
              </span>
            );
          })}
        </div>

        {/* Tab Content */}
        {activeTab === 'overview' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[
                { label: t('Monthly Spend', 'ចំណាយខែនេះ'), value: money(kpis?.monthSpend ?? 0), sub: `${t('Total:', 'សរុប៖')} ${money(kpis?.totalPurchases ?? 0)}`, icon: 'shopping_bag', tone: 'text-blue-600 bg-blue-50' },
                { label: t('Outstanding A/P', 'ប្រាក់ត្រូវបង់ (A/P)'), value: money(kpis?.outstandingAp ?? 0), sub: `${kpis?.overdueCount ?? 0} ${t('overdue', 'ហួសកំណត់')} (${money(kpis?.overdueAmount ?? 0)})`, icon: 'account_balance_wallet', tone: 'text-amber-600 bg-amber-50' },
                { label: t('3-Way Match Accuracy', 'ភាពត្រឹមត្រូវ 3-Way Match'), value: `${kpis?.matchAccuracyPct ?? 100}%`, sub: `${kpis?.matchHolds ?? 0} ${t('holds for review', 'កំពុងផ្អាកពិនិត្យ')}`, icon: 'verified', tone: 'text-emerald-600 bg-emerald-50' },
                { label: t('Active Vendors & POs', 'អ្នកផ្គត់ផ្គង់ & PO'), value: `${kpis?.vendorsCount ?? 0} / ${kpis?.openPos ?? 0}`, sub: `${kpis?.openPrs ?? 0} ${t('pending requests', 'សំណើរង់ចាំ')}`, icon: 'storefront', tone: 'text-indigo-600 bg-indigo-50' },
              ].map((c) => (
                <div key={c.label} className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-500">{c.label}</span>
                    <span className={cx('flex h-8 w-8 items-center justify-center rounded-xl', c.tone)}>
                      <Icon name={c.icon} className="text-[18px]" />
                    </span>
                  </div>
                  <div className="mt-2 font-metric-display text-[22px] font-bold text-slate-900">{c.value}</div>
                  <div className="mt-0.5 text-[11.5px] text-slate-500">{c.sub}</div>
                </div>
              ))}
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <h2 className="mb-3 text-sm font-bold text-slate-900">{t('Top Spending by Vendor', 'ចំណាយច្រើនជាងគេតាមអ្នកផ្គត់ផ្គង់')}</h2>
                {(overviewQ.data?.spendByVendor ?? []).length === 0 ? (
                  <EmptyState icon="storefront" title={t('No vendor spend recorded yet', 'មិនទាន់មានចំណាយតាមអ្នកផ្គត់ផ្គង់ទេ')} />
                ) : (
                  <div className="divide-y divide-slate-100 text-[13px]">
                    {overviewQ.data!.spendByVendor.map((v) => (
                      <div key={v.name} className="flex items-center justify-between py-2">
                        <span className="font-semibold text-slate-800">{v.name}</span>
                        <span className="tabular-nums">
                          <b className="text-slate-900">{money(v.total)}</b>
                          {v.owed > 0.009 && <span className="ml-2 text-xs text-amber-700">({t('owed', 'ជំពាក់')} {money(v.owed)})</span>}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <h2 className="mb-3 text-sm font-bold text-slate-900">{t('Spending by Category', 'ចំណាយតាមប្រភេទ')}</h2>
                {(overviewQ.data?.spendByCategory ?? []).length === 0 ? (
                  <EmptyState icon="pie_chart" title={t('No category spend yet', 'មិនទាន់មានទិន្នន័យទេ')} />
                ) : (
                  <div className="space-y-2.5">
                    {overviewQ.data!.spendByCategory.map((c) => {
                      const pct = Math.round((c.total / Math.max(1, kpis?.totalPurchases ?? 1)) * 100);
                      return (
                        <div key={c.category} className="space-y-1 text-xs">
                          <div className="flex justify-between font-semibold text-slate-700">
                            <span>{c.category}</span>
                            <span className="font-code-mono">{money(c.total)} ({pct}%)</span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                            <div className="h-full rounded-full bg-blue-600" style={{ width: `${Math.min(100, pct)}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'vendors' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <input className={cx(inputCls, 'max-w-sm')} value={vendorSearch} onChange={(e) => setVendorSearch(e.target.value)} placeholder={t('Search vendor name, code or phone…', 'ស្វែងរកឈ្មោះ កូដ ឬទូរស័ព្ទ…')} />
              <button type="button" className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-xs font-bold text-white hover:bg-blue-700" onClick={() => setNewVendorOpen(true)}>
                <Icon name="add" className="text-[16px]" /> {t('New Vendor', 'អ្នកផ្គត់ផ្គង់ថ្មី')}
              </button>
            </div>
            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
              {vendorsQ.isLoading ? (
                <Skeleton className="m-4 h-40" />
              ) : (vendorsQ.data?.items ?? []).length === 0 ? (
                <EmptyState icon="storefront" title={t('No vendors yet', 'មិនទាន់មានអ្នកផ្គត់ផ្គង់ទេ')} />
              ) : (
                <table className="w-full text-[13px]">
                  <thead className="border-b border-slate-100 bg-slate-50 text-left text-[11px] font-bold uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">{t('Vendor', 'អ្នកផ្គត់ផ្គង់')}</th>
                      <th className="px-3 py-2.5">{t('Contact / TIN', 'ទំនាក់ទំនង / TIN')}</th>
                      <th className="px-3 py-2.5">{t('Terms / Bank', 'លក្ខខណ្ឌ / ធនាគារ')}</th>
                      <th className="px-3 py-2.5 text-right">{t('On-Time / Defect', 'ទាន់ពេល / ខូច')}</th>
                      <th className="px-4 py-2.5 text-right">{t('Total / Owed', 'សរុប / ជំពាក់')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {vendorsQ.data!.items.map((v) => (
                      <tr key={v.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{v.companyName}</div>
                          <div className="font-code-mono text-[11px] text-slate-400">{v.vendorCode}</div>
                        </td>
                        <td className="px-3 py-2.5 text-slate-600">
                          <div>{v.contactPerson || '—'}{v.phone ? ` · ${v.phone}` : ''}</div>
                          {v.taxId && <div className="font-code-mono text-[11px] text-slate-400">TIN: {v.taxId}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600">
                          <div>Net {v.paymentTermsDays}</div>
                          {v.bankName && <div className="text-[11px] text-slate-400">{v.bankName}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-right font-code-mono text-xs">
                          <span className="text-emerald-700">{v.metrics.onTimeRatePct}%</span> / <span className={v.metrics.defectRatePct > 2 ? 'text-rose-600' : 'text-slate-500'}>{v.metrics.defectRatePct}%</span>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums">
                          <div className="font-semibold text-slate-900">{money(v.metrics.totalPurchases)}</div>
                          {v.metrics.outstanding > 0.009 && <div className="text-[11px] font-bold text-amber-700">{t('Owed', 'ជំពាក់')} {money(v.metrics.outstanding)}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {activeTab === 'center' && <VendorCenterTab />}
        {activeTab === 'tracker' && <BillTrackerTab />}
        {activeTab === 'enter-bill' && <EnterBillTab />}
        {activeTab === 'pay-bills' && <PayBillsTab />}
        {activeTab === 'receive-bill' && <EnterBillTab key="receive-bill" fromPo />}
        {activeTab === 'receive' && <ReceiveItemsTab />}
        {activeTab === 'bill-received' && <BillReceivedTab />}
        {activeTab === 'ap-reports' && <PayablesReportsTab />}
        {activeTab === 'requests' && <PurchaseRequestsTab />}
        {activeTab === 'quotations' && <VendorQuotationsTab />}
        {activeTab === 'orders' && <PurchaseOrdersTab />}
        {activeTab === 'receipts' && <GoodsReceiptsTab />}
        {activeTab === 'bills' && <VendorBillsTab />}
        {activeTab === 'payments' && <VendorPaymentsTab />}
        {activeTab === 'returns' && <PurchaseReturnsTab />}

        {(activeTab === 'reports' || activeTab === 'ai-insights') && (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="mb-3 flex items-center gap-2">
                <Icon name="auto_awesome" className="text-[20px] text-indigo-600" />
                <h2 className="text-sm font-bold text-slate-900">{t('AI Stock Replenishment Recommendations', 'AI ណែនាំការបំពេញស្តុក')}</h2>
              </div>
              {aiQ.isLoading ? (
                <Skeleton className="h-36" />
              ) : (aiQ.data?.reorderSuggestions ?? []).length === 0 ? (
                <EmptyState icon="check_circle" title={t('All inventory levels look healthy', 'កម្រិតស្តុកទាំងអស់មានសុវត្ថិភាព')} />
              ) : (
                <div className="divide-y divide-slate-100 text-[13px]">
                  {aiQ.data!.reorderSuggestions.map((r) => (
                    <div key={r.productId} className="flex items-center justify-between gap-2 py-2">
                      <div>
                        <div className="font-semibold text-slate-900">{r.name}</div>
                        <div className="text-[11px] text-slate-500">{r.sku} · {t('In stock:', 'នៅសល់៖')} <b className="text-rose-600">{r.stockQty}</b> {r.unit}</div>
                      </div>
                      <div className="text-right">
                        <div className="text-xs font-bold text-blue-700">{t('Order', 'គួរទិញ')} +{r.suggestedQty} {r.unit}</div>
                        <div className="font-code-mono text-[11px] text-slate-400">Est. {money(r.estCost)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">{t('Cash-Flow Payment Priority Schedule', 'កាលវិភាគអាទិភាពបង់ប្រាក់')}</h2>
                {aiQ.data?.concentration?.warning && (
                  <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800 ring-1 ring-amber-200">
                    {t('Concentration:', 'ប្រមូលផ្តុំ៖')} {aiQ.data.concentration.vendorName} ({aiQ.data.concentration.pct}%)
                  </span>
                )}
              </div>
              {(aiQ.data?.paymentSchedule ?? []).length === 0 ? (
                <EmptyState icon="payments" title={t('No upcoming unpaid vendor bills', 'គ្មានវិក្កយបត្រត្រូវបង់នាពេលខាងមុខទេ')} />
              ) : (
                <div className="divide-y divide-slate-100 text-[13px]">
                  {aiQ.data!.paymentSchedule.map((p) => (
                    <div key={p.billId} className="flex items-center justify-between py-2">
                      <div>
                        <div className="font-semibold text-slate-900">{p.supplierName} · <span className="font-code-mono text-xs text-slate-500">{p.billNumber}</span></div>
                        <div className="text-[11px] text-slate-400">Due {p.dueDate ?? '—'} ({p.daysUntilDue < 0 ? `${Math.abs(p.daysUntilDue)}d overdue` : `in ${p.daysUntilDue}d`})</div>
                      </div>
                      <div className="text-right">
                        <div className="font-code-mono font-bold text-slate-900">{money(p.balance)}</div>
                        <span className={cx('text-[10px] font-bold', p.priority === 'OVERDUE' ? 'text-rose-600' : p.priority === 'DUE_SOON' ? 'text-amber-700' : 'text-slate-400')}>
                          {p.priority}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'settings' && settingsQ.data && (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-sm">
              <h2 className="font-bold text-slate-900">{t('Procurement Controls & 3-Way Match Tolerances', 'ការគ្រប់គ្រងការទិញ & លក្ខខណ្ឌ 3-Way Match')}</h2>
              <label className="flex items-center justify-between gap-3">
                <span className="text-slate-700">{t('Require approval above ($ USD)', 'តម្រូវការអនុម័តលើសពី ($ USD)')}</span>
                <input
                  type="number"
                  className={cx(inputCls, 'w-28 text-right')}
                  defaultValue={settingsQ.data.settings.requireApprovalAboveUsd}
                  onBlur={(e) => saveSettingsMut.mutate({ requireApprovalAboveUsd: Number(e.target.value) || 0 })}
                />
              </label>
              <label className="flex items-center justify-between gap-3">
                <span className="text-slate-700">{t('3-Way Match Quantity Tolerance (%)', 'គម្លាតចំនួនដែលអនុញ្ញាត (%)')}</span>
                <input
                  type="number"
                  step="0.5"
                  className={cx(inputCls, 'w-28 text-right')}
                  defaultValue={settingsQ.data.settings.qtyTolerancePct}
                  onBlur={(e) => saveSettingsMut.mutate({ qtyTolerancePct: Number(e.target.value) || 0 })}
                />
              </label>
              <label className="flex items-center justify-between gap-3">
                <span className="text-slate-700">{t('3-Way Match Price Tolerance (%)', 'គម្លាតតម្លៃដែលអនុញ្ញាត (%)')}</span>
                <input
                  type="number"
                  step="0.5"
                  className={cx(inputCls, 'w-28 text-right')}
                  defaultValue={settingsQ.data.settings.priceTolerancePct}
                  onBlur={(e) => saveSettingsMut.mutate({ priceTolerancePct: Number(e.target.value) || 0 })}
                />
              </label>
              {(
                [
                  ['blockSelfApproval', t('Block self-approval (Segregation of duties)', 'ហាមឃាត់ការអនុម័តដោយខ្លួនឯង')],
                  ['enableGrniPosting', t('Post GRNI accrual on goods receipt (Dr Inventory / Cr 2150)', 'កត់ត្រា GRNI ពេលទទួលទំនិញមុនវិក្កយបត្រ')],
                  ['requireBankChangeApproval', t('Require manager approval for vendor bank changes', 'តម្រូវការអនុម័តពេលប្តូរគណនីធនាគារអ្នកផ្គត់ផ្គង់')],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center gap-2.5 text-slate-700">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-blue-600"
                    checked={Boolean(settingsQ.data.settings[key])}
                    onChange={(e) => saveSettingsMut.mutate({ [key]: e.target.checked })}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      <SmartPurchaseWizardModal open={wizardOpen} onClose={() => setWizardOpen(false)} />

      <Modal open={newVendorOpen} onClose={() => setNewVendorOpen(false)} title={t('New Vendor Profile', 'បង្កើតអ្នកផ្គត់ផ្គង់ថ្មី')}>
        <div className="space-y-3 text-sm">
          <input className={inputCls} value={vForm.companyName} onChange={(e) => setVForm((f) => ({ ...f, companyName: e.target.value }))} placeholder={t('Vendor / Company Name *', 'ឈ្មោះក្រុមហ៊ុនអ្នកផ្គត់ផ្គង់ *')} />
          <div className="grid grid-cols-2 gap-2">
            <input className={inputCls} value={vForm.contactPerson} onChange={(e) => setVForm((f) => ({ ...f, contactPerson: e.target.value }))} placeholder={t('Contact person', 'អ្នកទំនាក់ទំនង')} />
            <input className={inputCls} value={vForm.phone} onChange={(e) => setVForm((f) => ({ ...f, phone: e.target.value }))} placeholder={t('Phone', 'លេខទូរស័ព្ទ')} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input className={inputCls} value={vForm.email} onChange={(e) => setVForm((f) => ({ ...f, email: e.target.value }))} placeholder="Email" />
            <input className={inputCls} value={vForm.taxId} onChange={(e) => setVForm((f) => ({ ...f, taxId: e.target.value }))} placeholder={t('Tax ID (TIN)', 'លេខអត្តសញ្ញាណកម្មពន្ធ (TIN)')} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input className={inputCls} value={vForm.bankName} onChange={(e) => setVForm((f) => ({ ...f, bankName: e.target.value }))} placeholder={t('Bank Name (e.g. ABA)', 'ឈ្មោះធនាគារ (ឧ. ABA)')} />
            <input className={inputCls} value={vForm.bankAccountNumber} onChange={(e) => setVForm((f) => ({ ...f, bankAccountNumber: e.target.value }))} placeholder={t('Bank Account #', 'លេខគណនីធនាគារ')} />
          </div>
          <input className={inputCls} value={vForm.address} onChange={(e) => setVForm((f) => ({ ...f, address: e.target.value }))} placeholder={t('Address', 'អាសយដ្ឋាន')} />
          <label className="block">
            <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">{t('Default expense account (for bills)', 'គណនីចំណាយលំនាំដើម (សម្រាប់វិក្កយបត្រ)')}</span>
            <AccountSelect accounts={billAccountsQ.data ?? []} value={vForm.defaultExpenseAccountCode} placeholder={t('— general expenses —', '— ចំណាយទូទៅ —')} onChange={(code) => setVForm((f) => ({ ...f, defaultExpenseAccountCode: code }))} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <input className={inputCls} inputMode="numeric" value={vForm.paymentTermsDays} onChange={(e) => setVForm((f) => ({ ...f, paymentTermsDays: e.target.value.replace(/\D/g, '') }))} placeholder="Terms (days)" />
            <input className={inputCls} inputMode="decimal" value={vForm.creditLimit} onChange={(e) => setVForm((f) => ({ ...f, creditLimit: e.target.value.replace(/[^0-9.]/g, '') }))} placeholder="Credit limit $" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="h-9 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600" onClick={() => setNewVendorOpen(false)}>{t('Cancel', 'បោះបង់')}</button>
            <button type="button" className="h-9 rounded-xl bg-blue-600 px-4 text-xs font-bold text-white disabled:opacity-50" disabled={!vForm.companyName.trim() || createVendorMut.isPending} onClick={() => createVendorMut.mutate()}>
              {t('Save Vendor', 'រក្សាទុកអ្នកផ្គត់ផ្គង់')}
            </button>
          </div>
        </div>
      </Modal>
    </UserShell>
  );
}
