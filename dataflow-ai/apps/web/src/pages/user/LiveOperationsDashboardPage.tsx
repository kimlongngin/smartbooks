import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { Icon, PageLoader, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

export interface LiveOperationsPayload {
  commerce: {
    kpis: {
      totalProducts: number;
      lowStockCount: number;
      totalOrders: number;
      orderedRevenue: number;
      invoicedRevenue: number;
      collectedCash: number;
      outstandingBalance: number;
      refundedTotal: number;
      knownGrossProfit: number | null;
      costCoveragePct: number;
      socialPostsPublished: number;
    };
    outputVatUsd: number;
    byChannel: { channel: string; orders: number; revenue: number }[];
    bestSellers: { name: string; sku: string; units: number; revenue: number; profit: number | null }[];
    bySeller: { seller: string; orders: number; revenue: number }[];
    lowStockProducts: { id: string; sku: string; name: string; stockQty: number; lowStockThreshold: number }[];
    trend: { date: string; revenue: number; collected: number; orders: number }[];
    recentOrders: { id: string; orderNumber: string; orderDate: string; grandTotal: number; paidAmount: number; channel: string; status: string; paymentStatus: string; customerName: string }[];
  };
  shortCourses: {
    kpis: {
      totalEnrollments: number;
      totalReceipts: number;
      totalBilledUsd: number;
      totalCollectedUsd: number;
      outstandingUsd: number;
      collectionRatePct: number;
      avgFeeUsd: number;
    };
    byCourse: { course: string; enrollments: number; billed: number; collected: number }[];
    byPaymentStatus: { status: string; count: number; amount: number }[];
    trend: { date: string; enrollments: number; collected: number }[];
    recentEnrollments: { id: string; documentNumber: string; docType: string; studentName: string; course: string; totalAmount: number; paidAmount: number; paymentStatus: string; createdAt: string }[];
  };
  taxExecutive: {
    combinedRevenueUsd: number;
    combinedCollectedUsd: number;
    commerceSharePct: number;
    shortCoursesSharePct: number;
    smeTax: {
      activePeriodKey: string;
      currentPeriodKey: string;
      monthlyDueDate: string;
      daysUntilMonthlyDue: number;
      readinessScore: number;
      activePeriodStatus: string;
      taxpayerTier: { code: string; label: string; labelKm: string; turnoverRange: string; patentTaxKhr: number };
      operationalSources?: {
        commerceSalesUsd: number;
        commerceVatUsd: number;
        commerceOrdersCount: number;
        shortCourseTuitionUsd: number;
        shortCourseCollectedUsd: number;
        shortCourseEnrollmentsCount: number;
        smartFormSalesUsd: number;
      };
      liveBreakdown: {
        nbcExchangeRate: number;
        grossSalesUsd: number;
        taxablePurchasesUsd: number;
        outputVatUsd: number;
        inputVatUsd: number;
        netVatPayableUsd: number;
        prepaymentToiUsd: number;
        estimatedTotalTaxUsd: number;
        estimatedTotalTaxKhr: number;
      };
    };
  };
}

type LiveModule = 'commerce' | 'short-courses' | 'tax-executive';

const PIE_COLORS = ['#4F46E5', '#10B981', '#F59E0B', '#EC4899', '#0EA5E9', '#8B5CF6'];

export default function LiveOperationsDashboardPage() {
  const { module: rawMod } = useParams<{ module: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const [isFullscreen, setIsFullscreen] = useState(false);
  const km = lang === 'km';

  const mod: LiveModule = rawMod === 'short-courses' || rawMod === 'tax-executive' ? rawMod : 'commerce';

  const q = useQuery({
    queryKey: ['bi-workspace', 'live-operations', activeCompany?.id],
    queryFn: () => api<LiveOperationsPayload>('/bi-workspace/live-operations'),
  });

  const syncTaxMut = useMutation({
    mutationFn: () =>
      api('/tax/returns', {
        method: 'POST',
        body: {
          returnType: 'MONTHLY_TAX',
          periodKey: q.data?.taxExecutive.smeTax.currentPeriodKey ?? new Date().toISOString().slice(0, 7),
          autoPullSources: true,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានភ្ជាប់ទិន្នន័យលក់ និងវគ្គសិក្សាទៅលិខិតប្រកាសពន្ធ GDT!' : 'Sales & Short Courses synced into Monthly GDT Tax Return!');
      void qc.invalidateQueries({ queryKey: ['tax'] });
      void qc.invalidateQueries({ queryKey: ['bi-workspace', 'live-operations'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toggleFullscreen = () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    if (next) document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  };

  if (q.isPending || !q.data) {
    return (
      <UserShell breadcrumb="Live BI Dashboards">
        <div className="p-10"><PageLoader label="Loading live PostgreSQL BI analytics…" /></div>
      </UserShell>
    );
  }

  const d = q.data;
  const c = d.commerce;
  const sc = d.shortCourses;
  const tx = d.taxExecutive;
  const taxBreak = tx.smeTax.liveBreakdown;

  const content = (
    <div className={cx('mx-auto flex w-full flex-col gap-5', isFullscreen ? 'max-w-none p-5' : 'max-w-[1440px] px-space-lg py-space-lg', km && 'font-khmer')}>
      <AdminHero
        icon={mod === 'commerce' ? 'storefront' : mod === 'short-courses' ? 'school' : 'account_balance'}
        title={
          mod === 'commerce'
            ? km
              ? 'ផ្ទាំងវិភាគការលក់'
              : 'Sale Dashboard'
            : mod === 'short-courses'
              ? km
                ? 'ផ្ទាំងវិភាគវគ្គសិក្សាខ្លី'
                : 'Short Courses Dashboard'
              : km
                ? 'ផ្ទាំងវិភាគចំណូល និងពន្ធ'
                : 'Executive & Tax Dashboard'
        }
        actions={
          <>
            <button type="button" onClick={toggleFullscreen} className="inline-flex h-10 items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 text-sm font-semibold text-blue-700 hover:bg-blue-100">
              <Icon name={isFullscreen ? 'fullscreen_exit' : 'fullscreen'} className="text-[18px]" /> {isFullscreen ? 'Exit' : 'Full Screen'}
            </button>
            <button type="button" disabled={syncTaxMut.isPending} onClick={() => syncTaxMut.mutate()} className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700">
              <Icon name="sync" className="text-[18px]" /> {syncTaxMut.isPending ? 'Syncing…' : km ? 'ភ្ជាប់ទៅពន្ធ GDT' : 'Sync to GDT Tax'}
            </button>
            <Link to="/app/dashboards" className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
              <Icon name="arrow_back" className="text-[18px]" /> Dashboards
            </Link>
          </>
        }
        stats={[
          { icon: 'attach_money', label: km ? 'ចំណូលសរុប' : 'Combined Rev.', value: `$${tx.combinedRevenueUsd.toLocaleString()}`, color: 'bg-sky-500/20 text-sky-300' },
          { icon: 'payments', label: km ? 'ប្រមូលបានសរុប' : 'Collected', value: `$${tx.combinedCollectedUsd.toLocaleString()}`, color: 'bg-emerald-500/20 text-emerald-300' },
          { icon: 'account_balance', label: km ? 'ពន្ធប៉ាន់ស្មាន' : 'Est. Tax Due', value: `$${taxBreak.estimatedTotalTaxUsd.toLocaleString()}`, color: 'bg-amber-500/20 text-amber-300' },
          { icon: 'verified', label: km ? 'ត្រៀមពន្ធ GDT' : 'Tax Readiness', value: `${tx.smeTax.readinessScore}%`, color: 'bg-indigo-400/20 text-indigo-200' },
        ]}
      />

      {/* Module Switcher Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-3xl bg-surface-container-lowest p-2.5 shadow-sm ring-1 ring-outline-variant/15">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['commerce', 'storefront', km ? 'ផ្ទាំងវិភាគការលក់' : 'Sale Dashboard'],
              ['short-courses', 'school', km ? 'វគ្គសិក្សាខ្លី' : 'Short Courses'],
              ['tax-executive', 'account_balance', km ? 'ចំណូល និងពន្ធ' : 'Executive & Tax'],
            ] as [LiveModule, string, string][]
          ).map(([k, icon, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => navigate(`/app/dashboards/live/${k}`)}
              className={cx('inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-bold transition-colors', mod === k ? 'bg-primary text-white shadow-xs' : 'bg-surface-container-low/70 text-on-surface-variant hover:bg-surface-container')}
            >
              <Icon name={icon} className="text-[16px]" /> {lbl}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Link to="/app/sales-invoices" className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-50 px-3 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100">
            <Icon name="point_of_sale" className="text-[15px]" /> POS &amp; Invoices
          </Link>
          <Link to="/app/tuition" className="inline-flex h-8 items-center gap-1 rounded-full bg-teal-50 px-3 text-[11px] font-bold text-teal-700 hover:bg-teal-100">
            <Icon name="school" className="text-[15px]" /> Short Courses
          </Link>
          <Link to="/app/tax" className="inline-flex h-8 items-center gap-1 rounded-full bg-amber-50 px-3 text-[11px] font-bold text-amber-800 hover:bg-amber-100">
            <Icon name="account_balance" className="text-[15px]" /> Tax &amp; GDT
          </Link>
        </div>
      </div>

      {/* ═══════════════ VIEW 1: SALES & COMMERCE BI ═══════════════ */}
      {mod === 'commerce' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            {[
              { lbl: 'Ordered Revenue', val: `$${c.kpis.orderedRevenue.toLocaleString()}`, sub: `${c.kpis.totalOrders} orders`, color: 'text-indigo-700' },
              { lbl: 'Collected Cash', val: `$${c.kpis.collectedCash.toLocaleString()}`, sub: `Outstanding: $${c.kpis.outstandingBalance.toLocaleString()}`, color: 'text-emerald-700' },
              { lbl: 'Output VAT (10%)', val: `$${c.outputVatUsd.toLocaleString()}`, sub: 'Auto-linked to GDT Tax', color: 'text-amber-700' },
              { lbl: 'Known Gross Profit', val: c.kpis.knownGrossProfit !== null ? `$${c.kpis.knownGrossProfit.toLocaleString()}` : 'N/A', sub: `Cost on ${c.kpis.costCoveragePct}% items`, color: 'text-violet-700' },
              { lbl: 'Inventory Alerts', val: fmtInt(c.kpis.lowStockCount), sub: `${c.kpis.totalProducts} catalog products`, color: c.kpis.lowStockCount > 0 ? 'text-rose-700' : 'text-emerald-700' },
            ].map((k) => (
              <div key={k.lbl} className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
                <div className="text-[11px] font-bold uppercase text-outline">{k.lbl}</div>
                <div className={cx('mt-1 font-metric-display text-2xl font-black', k.color)}>{k.val}</div>
                <div className="mt-0.5 text-[11px] text-outline">{k.sub}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-8">
              <h3 className="mb-3 text-sm font-bold">Daily Sales Revenue vs Collected Cash</h3>
              {c.trend.length === 0 ? (
                <p className="py-12 text-center text-xs text-outline">No sales orders recorded yet. Create a sale in Sales &amp; Commerce or Quick POS.</p>
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={c.trend}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Area type="monotone" dataKey="revenue" name="Ordered ($)" stroke="#4F46E5" fill="#4F46E5" fillOpacity={0.18} strokeWidth={2.2} />
                      <Area type="monotone" dataKey="collected" name="Collected ($)" stroke="#10B981" fill="#10B981" fillOpacity={0.22} strokeWidth={2.2} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-4">
              <h3 className="mb-3 text-sm font-bold">Revenue by Sales Channel</h3>
              {c.byChannel.length === 0 ? (
                <p className="py-12 text-center text-xs text-outline">No channel data yet.</p>
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={c.byChannel} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis type="number" tick={{ fontSize: 11 }} />
                      <YAxis type="category" dataKey="channel" width={85} tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="revenue" name="Revenue ($)" fill="#4F46E5" radius={[0, 8, 8, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <h3 className="mb-3 text-sm font-bold">Top-Selling Products</h3>
              <div className="space-y-2 text-xs">
                {c.bestSellers.slice(0, 6).map((b) => (
                  <div key={b.sku} className="flex items-center justify-between rounded-2xl bg-surface-container-low/70 px-3.5 py-2.5">
                    <div>
                      <div className="font-bold text-on-surface">{b.name}</div>
                      <div className="font-code-mono text-[10px] text-outline">{b.sku} · {b.units} units sold</div>
                    </div>
                    <div className="text-right font-code-mono">
                      <div className="font-bold text-primary">${b.revenue.toLocaleString()}</div>
                      {b.profit !== null && <div className="text-[10px] text-emerald-700">Profit: ${b.profit.toLocaleString()}</div>}
                    </div>
                  </div>
                ))}
                {c.bestSellers.length === 0 && <p className="text-xs text-outline">No product sales yet.</p>}
              </div>
            </div>

            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <h3 className="mb-3 text-sm font-bold">Recent Sales Orders</h3>
              <div className="space-y-2 text-xs">
                {c.recentOrders.map((o) => (
                  <div key={o.id} className="flex items-center justify-between rounded-2xl bg-surface-container-low/70 px-3.5 py-2.5">
                    <div>
                      <div className="font-code-mono font-bold text-primary">{o.orderNumber} · {o.customerName}</div>
                      <div className="text-[10px] text-outline">{o.channel} · {fmtDateTime(o.orderDate)}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-code-mono font-bold">${o.grandTotal.toFixed(2)}</span>
                      <StatusPill status={o.paymentStatus === 'PAID' ? 'READY' : o.paymentStatus === 'PARTIAL' ? 'QUEUED' : 'FAILED'} label={o.paymentStatus} />
                    </div>
                  </div>
                ))}
                {c.recentOrders.length === 0 && <p className="text-xs text-outline">No recent orders.</p>}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════ VIEW 2: SHORT COURSES & ENROLLMENT BI ═══════════════ */}
      {mod === 'short-courses' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            {[
              { lbl: 'Total Enrollments', val: fmtInt(sc.kpis.totalEnrollments), sub: `${sc.kpis.totalReceipts} fee receipts`, color: 'text-teal-700' },
              { lbl: 'Total Billed Fees', val: `$${sc.kpis.totalBilledUsd.toLocaleString()}`, sub: `Avg: $${sc.kpis.avgFeeUsd}/trainee`, color: 'text-indigo-700' },
              { lbl: 'Tuition Collected', val: `$${sc.kpis.totalCollectedUsd.toLocaleString()}`, sub: `${sc.kpis.collectionRatePct}% collection rate`, color: 'text-emerald-700' },
              { lbl: 'Balance Due', val: `$${sc.kpis.outstandingUsd.toLocaleString()}`, sub: 'Unpaid / partial tuition', color: 'text-amber-700' },
              { lbl: 'GDT Tax Status', val: 'Linked', sub: 'Included in 1% PToI & Turnover', color: 'text-sky-700' },
            ].map((k) => (
              <div key={k.lbl} className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
                <div className="text-[11px] font-bold uppercase text-outline">{k.lbl}</div>
                <div className={cx('mt-1 font-metric-display text-2xl font-black', k.color)}>{k.val}</div>
                <div className="mt-0.5 text-[11px] text-outline">{k.sub}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-7">
              <h3 className="mb-3 text-sm font-bold">Tuition Revenue by Short Course</h3>
              {sc.byCourse.length === 0 ? (
                <p className="py-12 text-center text-xs text-outline">No short course enrollments yet. Enroll trainees in the Short Courses menu.</p>
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={sc.byCourse}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="course" tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="billed" name="Billed ($)" fill="#0D9488" radius={[8, 8, 0, 0]} />
                      <Bar dataKey="collected" name="Collected ($)" fill="#10B981" radius={[8, 8, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-5">
              <h3 className="mb-3 text-sm font-bold">Payment Status Distribution</h3>
              {sc.byPaymentStatus.length === 0 ? (
                <p className="py-12 text-center text-xs text-outline">No payment data yet.</p>
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={sc.byPaymentStatus} dataKey="amount" nameKey="status" cx="50%" cy="50%" innerRadius={50} outerRadius={85} paddingAngle={4}>
                        {sc.byPaymentStatus.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                      </Pie>
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
            <h3 className="mb-3 text-sm font-bold">Recent Short Course Enrollments &amp; Fee Receipts</h3>
            <div className="space-y-2 text-xs">
              {sc.recentEnrollments.map((e) => (
                <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-container-low/70 px-3.5 py-2.5">
                  <div>
                    <div className="font-bold text-on-surface">{e.studentName} <span className="font-code-mono text-[10px] text-primary">({e.documentNumber})</span></div>
                    <div className="text-[10px] text-outline">{e.course} · {fmtDateTime(e.createdAt)}</div>
                  </div>
                  <div className="flex items-center gap-2 font-code-mono">
                    <span className="font-bold">${e.totalAmount.toFixed(2)}</span>
                    <span className="text-[10px] text-emerald-700">Paid: ${e.paidAmount.toFixed(2)}</span>
                    <StatusPill status={e.paymentStatus === 'PAID' ? 'READY' : e.paymentStatus === 'PARTIAL' ? 'QUEUED' : 'FAILED'} label={e.paymentStatus} />
                  </div>
                </div>
              ))}
              {sc.recentEnrollments.length === 0 && <p className="text-xs text-outline">No enrollments recorded yet.</p>}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════ VIEW 3: EXECUTIVE REVENUE & CAMBODIA GDT TAX BI ═══════════════ */}
      {mod === 'tax-executive' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <div className="text-[11px] font-bold uppercase text-outline">Combined Gross Revenue</div>
              <div className="mt-1 font-metric-display text-2xl font-black text-indigo-700">${tx.combinedRevenueUsd.toLocaleString()}</div>
              <div className="mt-1 text-[11px] text-outline">Commerce {tx.commerceSharePct}% · Courses {tx.shortCoursesSharePct}%</div>
            </div>
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <div className="text-[11px] font-bold uppercase text-outline">Est. Output VAT (10%)</div>
              <div className="mt-1 font-metric-display text-2xl font-black text-sky-700">${taxBreak.outputVatUsd.toLocaleString()}</div>
              <div className="mt-1 text-[11px] text-outline">Input VAT Credit: ${taxBreak.inputVatUsd.toLocaleString()}</div>
            </div>
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <div className="text-[11px] font-bold uppercase text-outline">1% Prepayment of TOI</div>
              <div className="mt-1 font-metric-display text-2xl font-black text-emerald-700">${taxBreak.prepaymentToiUsd.toLocaleString()}</div>
              <div className="mt-1 text-[11px] text-outline">Tier: {tx.smeTax.taxpayerTier.label}</div>
            </div>
            <div className="rounded-3xl bg-[#141b2d] p-5 text-white shadow-sm">
              <div className="text-[11px] font-bold uppercase text-white/70">Est. Total Monthly Tax</div>
              <div className="mt-1 font-metric-display text-2xl font-black text-amber-300">${taxBreak.estimatedTotalTaxUsd.toLocaleString()}</div>
              <div className="mt-1 font-code-mono text-[11px] text-white/80">{taxBreak.estimatedTotalTaxKhr.toLocaleString()} KHR · Due {new Date(tx.smeTax.monthlyDueDate).toLocaleDateString()}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-6">
              <h3 className="mb-3 text-sm font-bold">Revenue Contribution by Business Module</h3>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={[
                        { name: 'Sales & Commerce', value: Math.max(0.01, c.kpis.orderedRevenue) },
                        { name: 'Short Courses & Tuition', value: Math.max(0.01, sc.kpis.totalBilledUsd) },
                      ]}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={55}
                      outerRadius={90}
                      paddingAngle={4}
                    >
                      <Cell fill="#4F46E5" />
                      <Cell fill="#0D9488" />
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-6">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-bold">Cambodia GDT Monthly Tax Breakdown ($)</h3>
                <Link to="/app/tax" className="text-xs font-bold text-primary hover:underline">Open Tax &amp; GDT →</Link>
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={[
                      { name: 'Output VAT', amount: taxBreak.outputVatUsd },
                      { name: 'Input VAT', amount: taxBreak.inputVatUsd },
                      { name: 'Net VAT', amount: taxBreak.netVatPayableUsd },
                      { name: '1% PToI', amount: taxBreak.prepaymentToiUsd },
                      { name: 'Total Tax', amount: taxBreak.estimatedTotalTaxUsd },
                    ]}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="amount" name="USD ($)" fill="#F59E0B" radius={[8, 8, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  if (isFullscreen) {
    return <div className="fixed inset-0 z-50 overflow-y-auto bg-[#f5f7fc]">{content}</div>;
  }

  return <UserShell breadcrumb={km ? 'ផ្ទាំងវិភាគផ្ទាល់ (Live BI)' : 'Live Operational BI Dashboard'}>{content}</UserShell>;
}
