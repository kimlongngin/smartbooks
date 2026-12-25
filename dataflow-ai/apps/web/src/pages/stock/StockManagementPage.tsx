import { useMemo } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { Icon } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { money, useCompanyRole, type TransferSummary, type Warehouse } from './stockShared';
import { OverviewSection } from './OverviewSection';
import { TransfersSection } from './TransfersSection';
import { ApprovalsSection } from './ApprovalsSection';
import { ReportsSection } from './ReportsSection';
import { SettingsSection } from './SettingsSection';
import { ProductsSection } from './ProductsSection';
import { StockManagementPanel } from '@/components/commerce/StockManagementPanel';

type Section = 'overview' | 'products' | 'inventory' | 'transfers' | 'approvals' | 'reports' | 'settings';

const SECTIONS: { key: Section; path: string; icon: string; en: string; km: string }[] = [
  { key: 'overview', path: '/app/stock', icon: 'inventory_2', en: 'Stock Overview', km: 'ទិដ្ឋភាពស្តុក' },
  { key: 'products', path: '/app/stock/products', icon: 'category', en: 'Products', km: 'ផលិតផល' },
  { key: 'inventory', path: '/app/stock/inventory', icon: 'fact_check', en: 'Inventory & Counts', km: 'ស្តុក និងរាប់ស្តុក' },
  { key: 'transfers', path: '/app/stock/transfers', icon: 'local_shipping', en: 'Transfers', km: 'ផ្ទេរស្តុក' },
  { key: 'approvals', path: '/app/stock/approvals', icon: 'approval', en: 'Approvals', km: 'ការអនុម័ត' },
  { key: 'reports', path: '/app/stock/reports', icon: 'summarize', en: 'Reports & Export', km: 'របាយការណ៍ និងនាំចេញ' },
  { key: 'settings', path: '/app/stock/settings', icon: 'warehouse', en: 'Warehouses & Policies', km: 'ឃ្លាំង និងគោលការណ៍' },
];

/** Stock Management: per-warehouse stock, inter-warehouse transfers with approval, reports / print / export. */
export default function StockManagementPage() {
  const loc = useLocation();
  const navigate = useNavigate();
  const { t, km } = useI18n();
  const { company } = useCompanyRole();
  const section: Section = useMemo(() => {
    const seg = loc.pathname.split('/')[3] as Section | undefined;
    return SECTIONS.some((s) => s.key === seg) ? seg! : 'overview';
  }, [loc.pathname]);

  const whQ = useQuery({
    queryKey: ['stock', 'warehouses', company?.id],
    queryFn: () => api<{ items: Warehouse[] }>('/commerce/warehouses'),
    enabled: Boolean(company?.id),
  });
  const apprQ = useQuery({
    queryKey: ['stock', 'approvals', company?.id],
    queryFn: () => api<{ items: TransferSummary[] }>('/commerce/stock-transfers/approvals'),
    enabled: Boolean(company?.id),
    refetchInterval: 60_000,
  });
  const whs = whQ.data?.items ?? [];
  const pending = apprQ.data?.items.length ?? 0;
  const totals = whs.reduce(
    (a, w) => ({ units: a.units + w.stats.totalUnits, value: a.value + w.stats.valuation, low: a.low + w.stats.lowStockCount, out: a.out + w.stats.outOfStockCount, incoming: a.incoming + w.stats.incomingUnits }),
    { units: 0, value: 0, low: 0, out: 0, incoming: 0 },
  );

  return (
    <UserShell breadcrumb={t('Stock Management', 'គ្រប់គ្រងស្តុក')}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-4 py-4 lg:px-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <AdminHero
          icon="warehouse"
          title={t('Stock Management', 'គ្រប់គ្រងស្តុក')}
          actions={
            <>
              <button type="button" onClick={() => navigate('/app/stock/products?new=1')} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-[13px] font-semibold text-white hover:bg-emerald-700">
                <Icon name="add" className="text-[18px]" /> {t('Add Product', 'បន្ថែមផលិតផល')}
              </button>
              <button type="button" onClick={() => navigate('/app/stock/transfers?new=1')} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-[13px] font-semibold text-white hover:bg-blue-700">
                <Icon name="local_shipping" className="text-[18px]" /> {t('New Transfer', 'ផ្ទេរស្តុកថ្មី')}
              </button>
              <button type="button" onClick={() => navigate('/app/stock?action=receive')} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-[13px] font-semibold text-white hover:bg-emerald-700">
                <Icon name="add_box" className="text-[18px]" /> {t('Receive Stock', 'ទទួលស្តុកចូល')}
              </button>
              <button type="button" onClick={() => navigate('/app/stock/reports')} className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-50">
                <Icon name="print" className="text-[18px]" /> {t('Reports', 'របាយការណ៍')}
              </button>
            </>
          }
          stats={
            whQ.data
              ? [
                  { icon: 'inventory_2', label: t('Units on hand', 'ចំនួនក្នុងស្តុក'), value: fmtInt(totals.units) },
                  { icon: 'payments', label: t('Stock value', 'តម្លៃស្តុក'), value: money(totals.value) },
                  { icon: 'warning', label: t('Low / out', 'ទាប / អស់'), value: `${fmtInt(totals.low)} / ${fmtInt(totals.out)}`, color: totals.low + totals.out ? 'text-amber-600' : undefined },
                  { icon: 'approval', label: t('Awaiting you', 'រង់ចាំអ្នក'), value: fmtInt(pending), color: pending ? 'text-rose-600' : undefined },
                ]
              : undefined
          }
        />

        {/* Phones only: on bigger screens the header tab row already shows these */}
        <nav className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-200 bg-white p-2 md:hidden" aria-label={t('Stock sections', 'ផ្នែកស្តុក')}>
          {SECTIONS.map((s) => (
            <Link
              key={s.key}
              to={s.path}
              aria-current={section === s.key ? 'page' : undefined}
              className={cx(
                'inline-flex h-10 items-center gap-2 rounded-xl px-4 text-[13px] font-semibold transition-colors',
                section === s.key ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-700 hover:bg-blue-50 hover:text-blue-700',
              )}
            >
              <Icon name={s.icon} className="text-[18px]" /> {km ? s.km : s.en}
              {s.key === 'approvals' && pending > 0 && (
                <span className={cx('rounded-full px-1.5 text-[11px] font-bold', section === s.key ? 'bg-white/25 text-white' : 'bg-rose-100 text-rose-700')}>{pending}</span>
              )}
            </Link>
          ))}
        </nav>

        {section === 'products' ? (
          <ProductsSection />
        ) : section === 'inventory' ? (
          <StockManagementPanel />
        ) : section === 'transfers' ? (
          <TransfersSection warehouses={whs} />
        ) : section === 'approvals' ? (
          <ApprovalsSection />
        ) : section === 'reports' ? (
          <ReportsSection warehouses={whs} />
        ) : section === 'settings' ? (
          <SettingsSection />
        ) : (
          <OverviewSection warehousesQ={whQ} />
        )}
      </div>
    </UserShell>
  );
}
