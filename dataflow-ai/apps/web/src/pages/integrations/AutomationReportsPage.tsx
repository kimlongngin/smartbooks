import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { DocumentStylePicker, useDocumentReportStyle } from '@/pages/documents/DocumentPreviewPaper';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

interface AutomationRuleRow {
  id: string;
  ruleKey: string;
  name: string;
  triggerEvent: string;
  sourceModule: string;
  targetModule: string;
  actionType: string;
  isEnabled: boolean;
  scheduleCron: string | null;
  lastExecutedAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
}

interface IntegrationEventRow {
  id: string;
  eventType: string;
  eventVersion: string;
  idempotencyKey: string;
  sourceModule: string;
  targetModule: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  processedAt: string | null;
  createdAt: string;
}

interface CommissionPolicyRow {
  id: string;
  name: string;
  calcType: string;
  ratePct: number;
  fixedAmountUsd: number;
  triggerBasis: string;
  requiresApproval: boolean;
  isActive: boolean;
}

interface CommissionEntryRow {
  id: string;
  periodKey: string;
  saleAmountUsd: number;
  commissionUsd: number;
  status: string;
  notes: string | null;
  policy: { name: string };
}

interface BlueprintRow {
  id: string;
  title: string;
  description: string | null;
  status: string;
  updatedAt: string;
}

const usd = (n: number) => `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const REPORT_CARDS = [
  { key: 'payroll-register', title: 'Payroll Register', titleKm: 'បញ្ជីប្រាក់បៀវត្សរ៍', desc: 'Employee-level Gross, ToS Tax, NSSF, and Net Pay snapshot.', icon: 'list_alt' },
  { key: 'department-summary', title: 'Department Salary Summary', titleKm: 'សង្ខេបប្រាក់ខែតាមផ្នែក', desc: 'Headcount, Gross, Employer NSSF, and Net Pay by department.', icon: 'corporate_fare' },
  { key: 'commission-statement', title: 'Sales Commission Statement', titleKm: 'របាយការណ៍កម្រៃជើងសារលក់', desc: 'Verified sales commissions, policies, and refund clawbacks.', icon: 'trending_up' },
  { key: 'bank-payment', title: 'Bank Payment Schedule', titleKm: 'តារាងផ្ទេរប្រាក់បៀវត្សរ៍', desc: 'Masked beneficiary accounts, payment methods, and net transfer amounts.', icon: 'account_balance' },
  { key: 'gl-reconciliation', title: 'Accounting GL Reconciliation', titleKm: 'ការផ្ទៀងផ្ទាត់គណនេយ្យ', desc: 'Payroll accrual Debits/Credits reconciled against Smart Accounting GL.', icon: 'balance' },
] as const;

export default function AutomationReportsPage() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const [tab, setTab] = useState<'financial-bi' | 'rules' | 'events' | 'dashboards' | 'reports' | 'commissions'>('financial-bi');
  const [docStyle, setDocStyle] = useDocumentReportStyle();
  const [reportPeriod, setReportPeriod] = useState('');

  // Policy Modal
  const [polModal, setPolModal] = useState(false);
  const [polName, setPolName] = useState('');
  const [polType, setPolType] = useState<'PERCENTAGE' | 'FIXED'>('PERCENTAGE');
  const [polRate, setPolRate] = useState('5');
  const [polFixed, setPolFixed] = useState('0');
  const [polBasis, setPolBasis] = useState<'VERIFIED_SALE' | 'INVOICED_SALE' | 'COLLECTED_PAYMENT'>('VERIFIED_SALE');

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['integrations'] });

  const overviewQ = useQuery({
    queryKey: ['integrations', 'overview', activeCompany?.id],
    queryFn: () =>
      api<{
        rules: AutomationRuleRow[];
        events: IntegrationEventRow[];
        policies: CommissionPolicyRow[];
        commissions: CommissionEntryRow[];
        blueprints: BlueprintRow[];
        analytics: {
          kpis: {
            headcount: number;
            factRows: number;
            grossPayrollUsd: number;
            netPayrollUsd: number;
            totalEmployerCostUsd: number;
            payrollLiabilitiesUsd: number;
            commissionsUsd: number;
            glReconciledPct: number;
          };
          lastRefresh: { status: string; rowsSynced: number; durationMs: number; refreshedAt: string } | null;
        };
      }>('/integrations/overview'),
  });

  const financialBiQ = useQuery({
    queryKey: ['integrations', 'financial-bi', activeCompany?.id],
    queryFn: () =>
      api<{
        refreshedAt: string;
        lastSuccessfulRefreshAt: string;
        outboxHealth: { totalRecent: number; completed: number; failed: number; deadLetter: number };
        executive: { orderedRevenueUsd: number; invoicedRevenueUsd: number; recognizedRevenueUsd: number; customerCollectionsUsd: number; unpaidReceivablesUsd: number; totalExpensesUsd: number; netIncomeUsd: number; cashAndBankUsd: number; totalLiabilitiesUsd: number };
        sales: { totalOrders: number; invoicedOrders: number; reversedOrders: number; orderedRevenueUsd: number; invoicedRevenueUsd: number; reversedSalesUsd: number; cogsUsd: number; grossProfitUsd: number; grossMarginPct: number };
        collections: { customerCollectionsUsd: number; reversedSalesUsd: number; unpaidArUsd: number; collectionRatePct: number };
        accountingCashFlow: { cashInflowsUsd: number; cashOutflowsUsd: number; netCashBalanceUsd: number; supplierBillsApprovedUsd: number; supplierPaymentsConfirmedUsd: number; unpaidApUsd: number; isTrialBalanceBalanced: boolean; isBalanceSheetBalanced: boolean };
        payroll: { postedRunsCount: number; totalPayrollExpenseUsd: number; netSalariesPaidUsd: number; netSalariesUnpaidUsd: number };
        education: { enrollmentDocsCount: number; tuitionBilledUsd: number; tuitionCollectedUsd: number; tuitionBalanceDueUsd: number };
        inventory: {
          inventoryValuationUsd: number;
          unitsDispatched: number;
          inventoryCogsPostedUsd: number;
          glCogsUsd: number;
          operations?: {
            stockReceived: { receipts: number; units: number };
            adjustments: { unitsAdded: number; unitsRemoved: number };
            lowStock: { count: number };
            stockAccuracy: { unitAccuracyPct: number | null };
          };
        };
        taxCompliance: { vatPayableUsd: number; taxOnSalaryPayableUsd: number; nssfPayableUsd: number; taxPaymentsConfirmedUsd: number };
        reconciliation: { isTrialBalanceBalanced: boolean; isBalanceSheetBalanced: boolean; glReconciled: boolean; payrollGlVarianceUsd: number };
        lineageMatrix: { sourceModule: string; events: string[]; glAccounts: string[]; targetDashboards: string[] }[];
      }>('/integrations/analytics/financial'),
    retry: false,
  });

  const provisionFinDashMut = useMutation({
    mutationFn: () => api<{ createdCount: number; totalBlueprints: number }>('/integrations/dashboards/provision-financial', { method: 'POST' }),
    onSuccess: (res) => {
      toast.success(res.createdCount > 0 ? `Provisioned ${res.createdCount} Business BI Dashboards` : 'All 8 Business BI Dashboards already active');
      invalidate();
      void qc.invalidateQueries({ queryKey: ['dashboards'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toggleRuleMut = useMutation({
    mutationFn: ({ id, isEnabled }: { id: string; isEnabled: boolean }) =>
      api(`/integrations/rules/${id}`, { method: 'PATCH', body: { isEnabled } }),
    onSuccess: () => {
      toast.success('Automation rule updated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const retryEventMut = useMutation({
    mutationFn: (id: string) => api(`/integrations/events/${id}/retry`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Event re-processed');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const provisionDashMut = useMutation({
    mutationFn: () => api<{ createdCount: number; totalBlueprints: number }>('/integrations/dashboards/provision', { method: 'POST' }),
    onSuccess: (res) => {
      toast.success(`Provisioned ${res.createdCount} new blueprints (${res.totalBlueprints} total in Dashboard Management)`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const refreshBiMut = useMutation({
    mutationFn: () => api<{ rowsSynced: number; durationMs: number }>('/integrations/analytics/refresh', { method: 'POST' }),
    onSuccess: (res) => {
      toast.success(`Analytics refreshed (${res.rowsSynced} fact rows in ${res.durationMs}ms)`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createPolMut = useMutation({
    mutationFn: () =>
      api('/integrations/commission-policies', {
        method: 'POST',
        body: {
          name: polName.trim(),
          calcType: polType,
          ratePct: Number(polRate) || 0,
          fixedAmountUsd: Number(polFixed) || 0,
          triggerBasis: polBasis,
        },
      }),
    onSuccess: () => {
      toast.success('Commission policy created');
      setPolModal(false);
      setPolName('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const data = overviewQ.data;
  const kpis = data?.analytics.kpis;

  return (
    <UserShell breadcrumb="Automation & Auto Reports">
      <div className="space-y-6">
        <AdminHero
          icon="hub"
          title="Automation, BI & Auto Reports"
          badge={<span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-white/90">Sales → Payroll → GL → BI</span>}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={refreshBiMut.isPending}
                onClick={() => refreshBiMut.mutate()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3.5 py-2 text-xs font-semibold text-white backdrop-blur transition hover:bg-white/25"
              >
                <Icon name="sync" className="text-[16px]" />
                Refresh Analytics ETL
              </button>
              <button
                type="button"
                disabled={provisionDashMut.isPending}
                onClick={() => provisionDashMut.mutate()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-indigo-900 shadow-sm transition hover:bg-indigo-50"
              >
                <Icon name="auto_awesome" className="text-[16px]" />
                Provision 8 BI Blueprints
              </button>
            </div>
          }
          stats={
            kpis
              ? [
                  { icon: 'bolt', label: 'Active Rules', value: fmtInt((data?.rules ?? []).filter((r) => r.isEnabled).length) },
                  { icon: 'payments', label: 'Employer Cost', value: usd(kpis.totalEmployerCostUsd) },
                  { icon: 'trending_up', label: 'Commissions', value: usd(kpis.commissionsUsd) },
                  { icon: 'verified', label: 'GL Reconciled', value: `${kpis.glReconciledPct}%` },
                ]
              : undefined
          }
        />

        {/* Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-white p-1.5 shadow-sm ring-1 ring-slate-200/70">
          {(
            [
              { id: 'financial-bi', label: 'Financial BI & GL Lineage', icon: 'insights' },
              { id: 'rules', label: 'Automation Rules', icon: 'bolt' },
              { id: 'events', label: 'Event Outbox & Audit', icon: 'history' },
              { id: 'dashboards', label: '8 BI Blueprints', icon: 'dashboard' },
              { id: 'reports', label: 'Auto Reports (PDF / Excel)', icon: 'description' },
              { id: 'commissions', label: 'Sales Commissions', icon: 'trending_up' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={cx(
                'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition',
                tab === t.id ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100',
              )}
            >
              <Icon name={t.icon} className="text-[15px]" />
              {t.label}
            </button>
          ))}
        </div>

        {overviewQ.isLoading ? (
          <Skeleton className="h-56 w-full rounded-3xl" />
        ) : (
          <>
            {/* ────────── UNIFIED FINANCIAL BI & GL LINEAGE ────────── */}
            {tab === 'financial-bi' && (
              <div className="space-y-6">
                {financialBiQ.isError ? (
                  <div className="rounded-3xl bg-amber-50 p-6 text-xs text-amber-900 ring-1 ring-amber-200">
                    Admin or Owner role is required to view sensitive GL-reconciled financial BI metrics and export financial reports.
                  </div>
                ) : financialBiQ.isLoading || !financialBiQ.data ? (
                  <Skeleton className="h-56 w-full rounded-3xl" />
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <h2 className="text-base font-bold text-slate-900">Unified Financial BI &amp; General Ledger Reconciliation</h2>
                          <span className={cx('rounded-full px-2.5 py-0.5 text-[11px] font-bold', financialBiQ.data.reconciliation.glReconciled ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700')}>
                            {financialBiQ.data.reconciliation.glReconciled ? 'GL Reconciled ✓' : 'Check Variance'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Last refresh: <span className="font-mono">{fmtDateTime(financialBiQ.data.lastSuccessfulRefreshAt)}</span> · Outbox: {financialBiQ.data.outboxHealth.completed} completed, {financialBiQ.data.outboxHealth.failed} failed, {financialBiQ.data.outboxHealth.deadLetter} dead-letter
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void financialBiQ.refetch()}
                          className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Refresh Now
                        </button>
                        <button
                          type="button"
                          disabled={provisionFinDashMut.isPending}
                          onClick={() => provisionFinDashMut.mutate()}
                          className="rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                        >
                          Provision 8 Business Dashboards
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadUrl('/integrations/reports/financial/financial-summary/pdf', { style: docStyle })}
                          className="rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          Monthly PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadUrl('/integrations/reports/financial/csv')}
                          className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Excel / CSV
                        </button>
                      </div>
                    </div>

                    {/* 8 Business Dashboard Domain Cards */}
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4 text-xs">
                      <div className="rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                        <div className="font-bold text-indigo-700">1. Executive Overview</div>
                        <div className="mt-2 space-y-1 text-slate-600">
                          <div>Recognized GL Rev: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.executive.recognizedRevenueUsd)}</strong></div>
                          <div>Net Income: <strong className="font-mono text-emerald-700">{usd(financialBiQ.data.executive.netIncomeUsd)}</strong></div>
                          <div>Cash &amp; Bank: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.executive.cashAndBankUsd)}</strong></div>
                        </div>
                      </div>
                      <div className="rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                        <div className="font-bold text-indigo-700">2. Sales &amp; Social Commerce</div>
                        <div className="mt-2 space-y-1 text-slate-600">
                          <div>Ordered / Invoiced: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.sales.orderedRevenueUsd)} / {usd(financialBiQ.data.sales.invoicedRevenueUsd)}</strong></div>
                          <div>COGS / Margin: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.sales.cogsUsd)} ({financialBiQ.data.sales.grossMarginPct}%)</strong></div>
                          <div>Reversed Sales: <strong className="font-mono text-rose-600">{usd(financialBiQ.data.sales.reversedSalesUsd)}</strong></div>
                        </div>
                      </div>
                      <div className="rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                        <div className="font-bold text-indigo-700">3. Payments &amp; Collections</div>
                        <div className="mt-2 space-y-1 text-slate-600">
                          <div>Verified Collections: <strong className="font-mono text-emerald-700">{usd(financialBiQ.data.collections.customerCollectionsUsd)}</strong></div>
                          <div>Unpaid AR: <strong className="font-mono text-amber-700">{usd(financialBiQ.data.collections.unpaidArUsd)}</strong></div>
                          <div>Collection Rate: <strong className="font-mono text-slate-900">{financialBiQ.data.collections.collectionRatePct}%</strong></div>
                        </div>
                      </div>
                      <div className="rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                        <div className="font-bold text-indigo-700">4. Accounting &amp; Cash Flow</div>
                        <div className="mt-2 space-y-1 text-slate-600">
                          <div>Inflows / Outflows: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.accountingCashFlow.cashInflowsUsd)} / {usd(financialBiQ.data.accountingCashFlow.cashOutflowsUsd)}</strong></div>
                          <div>Supplier Paid / AP: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.accountingCashFlow.supplierPaymentsConfirmedUsd)} / {usd(financialBiQ.data.accountingCashFlow.unpaidApUsd)}</strong></div>
                          <div>Trial Balance: <strong className="text-emerald-700">{financialBiQ.data.accountingCashFlow.isTrialBalanceBalanced ? 'BALANCED' : 'CHECK'}</strong></div>
                        </div>
                      </div>
                      <div className="rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                        <div className="font-bold text-indigo-700">5. Payroll &amp; HR</div>
                        <div className="mt-2 space-y-1 text-slate-600">
                          <div>Payroll Expense: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.payroll.totalPayrollExpenseUsd)}</strong></div>
                          <div>Net Salaries Paid: <strong className="font-mono text-emerald-700">{usd(financialBiQ.data.payroll.netSalariesPaidUsd)}</strong></div>
                          <div>Unpaid Payable: <strong className="font-mono text-amber-700">{usd(financialBiQ.data.payroll.netSalariesUnpaidUsd)}</strong></div>
                        </div>
                      </div>
                      <div className="rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                        <div className="font-bold text-indigo-700">6. Education &amp; Tuition</div>
                        <div className="mt-2 space-y-1 text-slate-600">
                          <div>Tuition Billed: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.education.tuitionBilledUsd)}</strong></div>
                          <div>Tuition Collected: <strong className="font-mono text-emerald-700">{usd(financialBiQ.data.education.tuitionCollectedUsd)}</strong></div>
                          <div>Balance Due: <strong className="font-mono text-amber-700">{usd(financialBiQ.data.education.tuitionBalanceDueUsd)}</strong></div>
                        </div>
                      </div>
                      <div className="rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                        <div className="font-bold text-indigo-700">7. Inventory &amp; Procurement</div>
                        <div className="mt-2 space-y-1 text-slate-600">
                          <div>Stock Valuation: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.inventory.inventoryValuationUsd)}</strong></div>
                          <div>Units Dispatched: <strong className="font-mono text-slate-900">{fmtInt(financialBiQ.data.inventory.unitsDispatched)}</strong></div>
                          <div>GL COGS Posted: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.inventory.glCogsUsd)}</strong></div>
                          {financialBiQ.data.inventory.operations && (
                            <>
                              <div>Stock Received: <strong className="font-mono text-slate-900">{fmtInt(financialBiQ.data.inventory.operations.stockReceived.units)} units ({fmtInt(financialBiQ.data.inventory.operations.stockReceived.receipts)} receipts)</strong></div>
                              <div>Adjustments: <strong className="font-mono text-slate-900">+{fmtInt(financialBiQ.data.inventory.operations.adjustments.unitsAdded)} / −{fmtInt(financialBiQ.data.inventory.operations.adjustments.unitsRemoved)}</strong></div>
                              <div>Low Stock Items: <strong className="font-mono text-amber-700">{fmtInt(financialBiQ.data.inventory.operations.lowStock.count)}</strong></div>
                              <div>Stock Accuracy: <strong className="font-mono text-slate-900">{financialBiQ.data.inventory.operations.stockAccuracy.unitAccuracyPct === null ? '—' : `${financialBiQ.data.inventory.operations.stockAccuracy.unitAccuracyPct.toFixed(1)}%`}</strong></div>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                        <div className="font-bold text-indigo-700">8. Tax &amp; Compliance</div>
                        <div className="mt-2 space-y-1 text-slate-600">
                          <div>Output VAT Payable: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.taxCompliance.vatPayableUsd)}</strong></div>
                          <div>ToS / NSSF Payable: <strong className="font-mono text-slate-900">{usd(financialBiQ.data.taxCompliance.taxOnSalaryPayableUsd)} / {usd(financialBiQ.data.taxCompliance.nssfPayableUsd)}</strong></div>
                          <div>Tax Paid Confirmed: <strong className="font-mono text-emerald-700">{usd(financialBiQ.data.taxCompliance.taxPaymentsConfirmedUsd)}</strong></div>
                        </div>
                      </div>
                    </div>

                    {/* Source-to-Dashboard Integration Matrix */}
                    <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                      <h3 className="mb-3 text-sm font-bold text-slate-900">Source-to-Dashboard Integration Lineage Matrix</h3>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                              <th className="py-2">Source Module</th>
                              <th className="py-2">Outbox Events</th>
                              <th className="py-2">General Ledger Accounts</th>
                              <th className="py-2">Target BI Dashboards</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {financialBiQ.data.lineageMatrix.map((row) => (
                              <tr key={row.sourceModule}>
                                <td className="py-2.5 font-bold text-slate-900">{row.sourceModule}</td>
                                <td className="py-2.5 font-mono text-[10px] text-indigo-700">{row.events.join(', ')}</td>
                                <td className="py-2.5 font-mono text-[10px] text-slate-600">{row.glAccounts.join(' · ')}</td>
                                <td className="py-2.5 text-slate-700">{row.targetDashboards.join(', ')}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* ────────── AUTOMATION RULES ────────── */}
            {tab === 'rules' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <h2 className="mb-4 text-base font-bold text-slate-900">Event-Driven Automation Rules</h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                        <th className="py-2">Rule Name</th>
                        <th className="py-2">Trigger Event</th>
                        <th className="py-2">Flow</th>
                        <th className="py-2">Last Executed</th>
                        <th className="py-2 text-center">Last Status</th>
                        <th className="py-2 text-right">Enabled</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(data?.rules ?? []).map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50">
                          <td className="py-3 font-semibold text-slate-900">{r.name}</td>
                          <td className="py-3 font-mono text-[11px] text-indigo-700">{r.triggerEvent}</td>
                          <td className="py-3 text-slate-600">
                            {r.sourceModule} → {r.targetModule}
                          </td>
                          <td className="py-3 text-slate-500">{r.lastExecutedAt ? fmtDateTime(r.lastExecutedAt) : 'Never'}</td>
                          <td className="py-3 text-center">
                            {r.lastStatus ? <StatusPill status={r.lastStatus} /> : <span className="text-slate-400">—</span>}
                          </td>
                          <td className="py-3 text-right">
                            <button
                              type="button"
                              onClick={() => toggleRuleMut.mutate({ id: r.id, isEnabled: !r.isEnabled })}
                              className={cx(
                                'rounded-full px-3 py-1 text-[11px] font-bold transition',
                                r.isEnabled ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'bg-slate-100 text-slate-500 hover:bg-slate-200',
                              )}
                            >
                              {r.isEnabled ? 'ACTIVE' : 'PAUSED'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* ────────── EVENT OUTBOX ────────── */}
            {tab === 'events' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <h2 className="mb-4 text-base font-bold text-slate-900">Transactional Outbox &amp; Processing History</h2>
                {(data?.events ?? []).length === 0 ? (
                  <EmptyState icon="history" title="No integration events yet" description="Events appear automatically when sales commissions, form reimbursements, or payroll runs are posted." />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                          <th className="py-2">Event Type</th>
                          <th className="py-2">Idempotency Key</th>
                          <th className="py-2">Source → Target</th>
                          <th className="py-2 text-center">Attempts</th>
                          <th className="py-2 text-center">Status</th>
                          <th className="py-2">Processed</th>
                          <th className="py-2 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data!.events.map((ev) => (
                          <tr key={ev.id} className="hover:bg-slate-50">
                            <td className="py-2.5 font-mono font-semibold text-indigo-700">{ev.eventType}</td>
                            <td className="py-2.5 font-mono text-[11px] text-slate-500">{ev.idempotencyKey}</td>
                            <td className="py-2.5 text-slate-600">
                              {ev.sourceModule} → {ev.targetModule}
                            </td>
                            <td className="py-2.5 text-center font-mono">
                              {ev.attempts}/{ev.maxAttempts}
                            </td>
                            <td className="py-2.5 text-center">
                              <StatusPill status={ev.status} />
                            </td>
                            <td className="py-2.5 text-slate-500">{ev.processedAt ? fmtDateTime(ev.processedAt) : fmtDateTime(ev.createdAt)}</td>
                            <td className="py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => retryEventMut.mutate(ev.id)}
                                className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-indigo-600 hover:text-white"
                              >
                                Retry
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* ────────── 8 BI BLUEPRINTS ────────── */}
            {tab === 'dashboards' && (
              <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">Reusable Payroll Dashboard Blueprints</h2>
                    <p className="text-xs text-slate-500">
                      Provisioned directly inside AutoBooks Dashboard Management without duplicates.
                      {data?.analytics.lastRefresh && ` Last ETL refresh: ${fmtDateTime(data.analytics.lastRefresh.refreshedAt)} (${data.analytics.lastRefresh.rowsSynced} rows).`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => provisionDashMut.mutate()}
                    className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    Provision / Sync 8 Blueprints
                  </button>
                </div>
                {(data?.blueprints ?? []).length === 0 ? (
                  <EmptyState icon="dashboard" title="Blueprints not provisioned yet" description="Click 'Provision / Sync 8 Blueprints' to initialize all 8 HR & Payroll dashboards." />
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {data!.blueprints.map((bp) => (
                      <Link
                        key={bp.id}
                        to={`/app/dashboards/${bp.id}`}
                        className="group rounded-2xl border border-slate-200 p-4 transition hover:border-indigo-400 hover:bg-indigo-50/40"
                      >
                        <div className="flex items-center justify-between">
                          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700">
                            <Icon name="analytics" className="text-[18px]" />
                          </span>
                          <StatusPill status={bp.status} />
                        </div>
                        <div className="mt-3 text-sm font-bold text-slate-900 group-hover:text-indigo-700">{bp.title}</div>
                        <p className="mt-1 line-clamp-2 text-[11px] text-slate-500">{bp.description}</p>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ────────── AUTO REPORTS (DOCUMENT STUDIO) ────────── */}
            {tab === 'reports' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/70">
                  <div className="flex items-center gap-3">
                    <label className="text-xs font-semibold text-slate-700">
                      Period Filter (Optional):
                      <input
                        value={reportPeriod}
                        onChange={(e) => setReportPeriod(e.target.value)}
                        placeholder="YYYY-MM (blank = latest)"
                        className="ml-2 rounded-xl border border-slate-200 px-3 py-1.5 font-mono text-xs"
                      />
                    </label>
                  </div>
                  <DocumentStylePicker value={docStyle} onChange={setDocStyle} />
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {REPORT_CARDS.map((rc) => (
                    <div key={rc.key} className="flex flex-col justify-between rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                      <div>
                        <div className="flex items-center gap-2.5">
                          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-700">
                            <Icon name={rc.icon} className="text-[20px]" />
                          </span>
                          <div>
                            <div className="text-sm font-bold text-slate-900">{rc.title}</div>
                            <div className="text-[11px] text-slate-500">{rc.titleKm}</div>
                          </div>
                        </div>
                        <p className="mt-3 text-xs text-slate-600">{rc.desc}</p>
                      </div>
                      <div className="mt-4 flex items-center gap-2 pt-3 border-t border-slate-100">
                        <button
                          type="button"
                          onClick={() => downloadUrl(`/integrations/reports/${rc.key}/pdf`, { style: docStyle, ...(reportPeriod ? { periodKey: reportPeriod } : {}) })}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                        >
                          <Icon name="picture_as_pdf" className="text-[15px]" /> A4 PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadUrl(`/integrations/reports/${rc.key}/csv`, { ...(reportPeriod ? { periodKey: reportPeriod } : {}) })}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Icon name="table_view" className="text-[15px]" /> Excel CSV
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ────────── COMMISSIONS ────────── */}
            {tab === 'commissions' && (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <div className="mb-4 flex items-center justify-between">
                    <h2 className="text-base font-bold text-slate-900">Sales Commission Policies</h2>
                    <button
                      type="button"
                      onClick={() => setPolModal(true)}
                      className="rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      + New Policy
                    </button>
                  </div>
                  <div className="space-y-2.5 text-xs">
                    {(data?.policies ?? []).map((p) => (
                      <div key={p.id} className="flex items-center justify-between rounded-2xl border border-slate-200 p-3.5">
                        <div>
                          <div className="font-bold text-slate-900">{p.name}</div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            Basis: {p.triggerBasis} • {p.calcType === 'FIXED' ? usd(p.fixedAmountUsd) : `${p.ratePct}%`}
                          </div>
                        </div>
                        <StatusPill status={p.isActive ? 'ACTIVE' : 'INACTIVE'} />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <h2 className="mb-4 text-base font-bold text-slate-900">Commission Entries (Synced to Payroll)</h2>
                  {(data?.commissions ?? []).length === 0 ? (
                    <EmptyState icon="trending_up" title="No commission entries yet" description="Verified sales assigned to an employee automatically generate deduplicated commission entries." />
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {data!.commissions.map((c) => (
                        <div key={c.id} className="flex items-center justify-between py-2.5">
                          <div>
                            <div className="font-semibold text-slate-900">{c.notes ?? c.policy.name}</div>
                            <div className="text-[11px] text-slate-500">
                              Period {c.periodKey} • Sale: {usd(c.saleAmountUsd)}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-mono font-bold text-emerald-700">{usd(c.commissionUsd)}</div>
                            <StatusPill status={c.status} />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <Modal open={polModal} onClose={() => setPolModal(false)} title="Create Sales Commission Policy">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            createPolMut.mutate();
          }}
        >
          <label className="block">
            <span className="font-semibold text-slate-700">Policy Name *</span>
            <input required value={polName} onChange={(e) => setPolName(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" placeholder="Enterprise 8% Commission" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Calculation Type</span>
              <select value={polType} onChange={(e) => setPolType(e.target.value as 'PERCENTAGE' | 'FIXED')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="PERCENTAGE">Percentage (%)</option>
                <option value="FIXED">Fixed Amount ($)</option>
              </select>
            </label>
            {polType === 'PERCENTAGE' ? (
              <label className="block">
                <span className="font-semibold text-slate-700">Rate (%)</span>
                <input type="number" step="0.1" value={polRate} onChange={(e) => setPolRate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
              </label>
            ) : (
              <label className="block">
                <span className="font-semibold text-slate-700">Fixed USD</span>
                <input type="number" step="0.01" value={polFixed} onChange={(e) => setPolFixed(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
              </label>
            )}
          </div>
          <label className="block">
            <span className="font-semibold text-slate-700">Eligibility Basis</span>
            <select value={polBasis} onChange={(e) => setPolBasis(e.target.value as 'VERIFIED_SALE' | 'INVOICED_SALE' | 'COLLECTED_PAYMENT')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
              <option value="VERIFIED_SALE">Verified / Confirmed Sale</option>
              <option value="INVOICED_SALE">Invoiced Sale</option>
              <option value="COLLECTED_PAYMENT">Collected Payment (PAID)</option>
            </select>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPolModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">
              Cancel
            </button>
            <button type="submit" disabled={createPolMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">
              Save Policy
            </button>
          </div>
        </form>
      </Modal>
    </UserShell>
  );
}
