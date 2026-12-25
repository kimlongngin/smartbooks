import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';

type MovementType = 'RECEIPT' | 'RETURN' | 'SUPPLIER_RETURN' | 'DAMAGED' | 'ADJUSTMENT' | 'TRANSFER';
type SubTab = 'levels' | 'reorder' | 'stocktake' | 'ledger';

interface WarehouseSummary {
  name: string;
  totalUnits: number;
  skuCount: number;
  valuation: number;
}

interface InventoryProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category: string;
  warehouse: string;
  warehouseBalances: { warehouse: string; qty: number }[];
  trackInventory: boolean;
  onHand: number;
  reserved: number;
  available: number;
  lowStockThreshold: number;
  reorderLevel: number;
  unitCost: number | null;
  sellingPrice: number;
  stockValue: number;
  lowStock: boolean;
  stockStatus: 'OUT_OF_STOCK' | 'LOW_STOCK' | 'HEALTHY' | 'UNTRACKED';
  sold30d: number;
  avgDailySales: number;
  daysOfCover: number | null;
  suggestedReorderQty: number;
  allowNegativeStock: boolean;
}

interface InventoryDashboardResponse {
  kpis: {
    totalProducts: number;
    totalOnHand: number;
    totalReserved: number;
    totalAvailable: number;
    lowStockCount: number;
    outOfStockCount: number;
    totalStockValuation: number;
    glInventoryBalance: number;
    valuationVariance: number;
    isReconciled: boolean;
    productsMissingCost: number;
  };
  warehouses: WarehouseSummary[];
  products: InventoryProductRow[];
  lowStockItems: InventoryProductRow[];
  fastMovingProducts: { sku: string; name: string; unitsIssued: number }[];
  movementTrends: { date: string; inQty: number; outQty: number }[];
}

interface MovementRow {
  id: string;
  movementType: string;
  quantityDelta: number;
  balanceAfter: number;
  unitCost: number | null;
  totalCost: number | null;
  warehouse: string;
  targetWarehouse: string | null;
  reason: string | null;
  notes: string | null;
  referenceType: string | null;
  referenceId: string | null;
  createdByName: string | null;
  createdAt: string;
  product: { id: string; sku: string; name: string; stockQty: number; reservedQty: number };
}

const MOVEMENT_META: Record<string, { label: string; icon: string; cls: string }> = {
  OPENING: { label: 'Opening', icon: 'flag', cls: 'bg-slate-100 text-slate-700' },
  RECEIPT: { label: 'Purchase Receipt', icon: 'add_box', cls: 'bg-emerald-50 text-emerald-700' },
  SALE_ISSUE: { label: 'Sale Issue', icon: 'shopping_bag', cls: 'bg-indigo-50 text-indigo-700' },
  RETURN: { label: 'Customer Return', icon: 'assignment_return', cls: 'bg-sky-50 text-sky-700' },
  SUPPLIER_RETURN: { label: 'Supplier Return', icon: 'local_shipping', cls: 'bg-amber-50 text-amber-800' },
  DAMAGED: { label: 'Damaged / Loss', icon: 'broken_image', cls: 'bg-rose-50 text-rose-700' },
  ADJUSTMENT: { label: 'Adjustment', icon: 'tune', cls: 'bg-violet-50 text-violet-700' },
  TRANSFER: { label: 'Transfer', icon: 'swap_horiz', cls: 'bg-teal-50 text-teal-700' },
};

const STATUS_BADGE: Record<InventoryProductRow['stockStatus'], { label: string; cls: string }> = {
  OUT_OF_STOCK: { label: 'Out of Stock', cls: 'bg-rose-100 text-rose-700 ring-1 ring-rose-200' },
  LOW_STOCK: { label: 'Low Stock', cls: 'bg-amber-100 text-amber-800 ring-1 ring-amber-200' },
  HEALTHY: { label: 'Healthy', cls: 'bg-emerald-100 text-emerald-700 ring-1 ring-emerald-200' },
  UNTRACKED: { label: 'Untracked', cls: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200' },
};

const btnPrimary =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:opacity-95 active:scale-[0.98] disabled:opacity-50';
const btnSecondary =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-white px-3.5 text-xs font-bold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 active:scale-[0.98] disabled:opacity-50';
const fieldCls =
  'h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/15';

export function StockManagementPanel() {
  const { t } = useI18n();
  const activeCompany = useActiveCompany();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const [subTab, setSubTab] = useState<SubTab>('levels');
  const [selectedWarehouse, setSelectedWarehouse] = useState<string>('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OUT_OF_STOCK' | 'LOW_STOCK' | 'HEALTHY'>('ALL');

  // Movement Ledger filters
  const [ledgerType, setLedgerType] = useState('');
  const [ledgerSearch, setLedgerSearch] = useState('');

  // Movement Modal state
  const [moveOpen, setMoveOpen] = useState(false);
  const [mvProductId, setMvProductId] = useState('');
  const [mvType, setMvType] = useState<MovementType>('RECEIPT');
  const [mvQty, setMvQty] = useState('10');
  const [mvUnitCost, setMvUnitCost] = useState('');
  const [mvWarehouse, setMvWarehouse] = useState('Main Warehouse');
  const [mvTargetWh, setMvTargetWh] = useState('');
  const [mvReason, setMvReason] = useState('');

  // Stock Policy Modal state
  const [policyProduct, setPolicyProduct] = useState<InventoryProductRow | null>(null);
  const [polReorder, setPolReorder] = useState('5');
  const [polLow, setPolLow] = useState('5');
  const [polWh, setPolWh] = useState('Main Warehouse');
  const [polCost, setPolCost] = useState('');
  const [polNeg, setPolNeg] = useState(false);

  // Stocktake state
  const [stWarehouse, setStWarehouse] = useState('Main Warehouse');
  const [stNotes, setStNotes] = useState('');
  const [stCounts, setStCounts] = useState<Record<string, string>>({});

  const dashQ = useQuery({
    queryKey: ['commerce', 'inventory-dashboard', activeCompany?.id],
    queryFn: () => api<InventoryDashboardResponse>('/commerce/inventory/dashboard'),
  });

  const movementsQ = useQuery({
    queryKey: ['commerce', 'inventory', activeCompany?.id, ledgerType, selectedWarehouse, ledgerSearch],
    queryFn: () =>
      api<{ items: MovementRow[] }>('/commerce/inventory/movements', {
        query: {
          movementType: ledgerType || undefined,
          warehouse: selectedWarehouse || undefined,
          q: ledgerSearch.trim() || undefined,
          limit: 200,
        },
      }),
    enabled: subTab === 'ledger',
  });

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['commerce', 'inventory-dashboard'] });
    void qc.invalidateQueries({ queryKey: ['commerce', 'inventory'] });
    void qc.invalidateQueries({ queryKey: ['commerce', 'products'] });
    void qc.invalidateQueries({ queryKey: ['commerce', 'analytics'] });
  };

  const moveMut = useMutation({
    mutationFn: () =>
      api('/commerce/inventory/movements', {
        method: 'POST',
        body: {
          productId: mvProductId,
          movementType: mvType,
          quantityDelta: Number(mvQty),
          unitCost: mvUnitCost !== '' ? Number(mvUnitCost) : null,
          warehouse: mvWarehouse.trim() || 'Main Warehouse',
          targetWarehouse: mvType === 'TRANSFER' ? mvTargetWh.trim() || null : null,
          reason: mvReason.trim() || undefined,
          notes: mvReason.trim() || undefined,
        },
      }),
    onSuccess: () => {
      toast.success('Stock balance, WAC unit cost & GL valuation updated');
      setMoveOpen(false);
      setMvReason('');
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const policyMut = useMutation({
    mutationFn: () =>
      api(`/commerce/inventory/products/${policyProduct!.id}/settings`, {
        method: 'PATCH',
        body: {
          reorderLevel: Math.max(0, Number(polReorder) || 0),
          lowStockThreshold: Math.max(0, Number(polLow) || 0),
          defaultWarehouse: polWh.trim() || 'Main Warehouse',
          purchaseCost: polCost !== '' ? Number(polCost) : null,
          allowNegativeStock: polNeg,
        },
      }),
    onSuccess: () => {
      toast.success('Stock policy updated');
      setPolicyProduct(null);
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const stocktakeMut = useMutation({
    mutationFn: (items: { productId: string; countedQty: number }[]) =>
      api<{ batchRef: string; adjustedCount: number }>('/commerce/inventory/stocktake', {
        method: 'POST',
        body: { warehouse: stWarehouse.trim() || 'Main Warehouse', notes: stNotes.trim() || undefined, items },
      }),
    onSuccess: (r) => {
      toast.success(r.adjustedCount > 0 ? `Stocktake ${r.batchRef} posted (${r.adjustedCount} SKU(s) adjusted)` : 'No variances found — stock matches physical count!');
      setStCounts({});
      setStNotes('');
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openMovementModal = (opts: { product?: InventoryProductRow; type?: MovementType; qty?: number; reason?: string }) => {
    const p = opts.product;
    setMvProductId(p?.id ?? dashQ.data?.products[0]?.id ?? '');
    setMvType(opts.type ?? 'RECEIPT');
    setMvQty(String(opts.qty ?? (opts.type === 'RECEIPT' && p?.suggestedReorderQty ? p.suggestedReorderQty : 10)));
    setMvUnitCost(p?.unitCost !== null && p?.unitCost !== undefined ? String(p.unitCost) : '');
    setMvWarehouse(p?.warehouse || selectedWarehouse || 'Main Warehouse');
    setMvTargetWh('');
    setMvReason(opts.reason ?? '');
    setMoveOpen(true);
  };

  const openPolicyModal = (p: InventoryProductRow) => {
    setPolicyProduct(p);
    setPolReorder(String(p.reorderLevel));
    setPolLow(String(p.lowStockThreshold));
    setPolWh(p.warehouse || 'Main Warehouse');
    setPolCost(p.unitCost !== null && p.unitCost !== undefined ? String(p.unitCost) : '');
    setPolNeg(p.allowNegativeStock);
  };

  const products = dashQ.data?.products ?? [];
  const warehouses = dashQ.data?.warehouses ?? [];

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedWarehouse && !p.warehouseBalances.some((w) => w.warehouse === selectedWarehouse && w.qty !== 0) && p.warehouse !== selectedWarehouse) {
        return false;
      }
      if (statusFilter !== 'ALL' && p.stockStatus !== statusFilter) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.sku.toLowerCase().includes(q) && !(p.barcode ?? '').toLowerCase().includes(q) && !p.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [products, selectedWarehouse, statusFilter, search]);

  const stocktakePreview = useMemo(() => {
    const tracked = products.filter((p) => p.trackInventory);
    let changedCount = 0;
    let netUnitDelta = 0;
    let netValueImpact = 0;
    const payload: { productId: string; countedQty: number }[] = [];
    for (const p of tracked) {
      const raw = stCounts[p.id];
      if (raw === undefined || raw === '') continue;
      const counted = Math.max(0, Math.floor(Number(raw)));
      if (!Number.isFinite(counted)) continue;
      const delta = counted - p.onHand;
      if (delta !== 0) {
        changedCount += 1;
        netUnitDelta += delta;
        netValueImpact += delta * (p.unitCost ?? 0);
        payload.push({ productId: p.id, countedQty: counted });
      }
    }
    return { tracked, changedCount, netUnitDelta, netValueImpact: Math.round(netValueImpact * 100) / 100, payload };
  }, [products, stCounts]);

  const exportLedgerCsv = () => {
    const rows = movementsQ.data?.items ?? [];
    if (!rows.length) return toast.info('No movements to export');
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['Date', 'SKU', 'Product', 'Type', 'Warehouse', 'Target Warehouse', 'Delta', 'Balance After', 'Unit Cost', 'Total Cost', 'Reason', 'Recorded By'];
    const lines = [
      header.join(','),
      ...rows.map((m) =>
        [
          m.createdAt,
          m.product.sku,
          m.product.name,
          m.movementType,
          m.warehouse,
          m.targetWarehouse ?? '',
          m.quantityDelta,
          m.balanceAfter,
          m.unitCost ?? '',
          m.totalCost ?? '',
          m.reason ?? m.notes ?? '',
          m.createdByName ?? '',
        ]
          .map(esc)
          .join(','),
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stock-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast.success(`Exported ${rows.length} stock movements`);
  };

  if (dashQ.isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-24 rounded-3xl" />
          ))}
        </div>
        <Skeleton className="h-80 rounded-3xl" />
      </div>
    );
  }

  const kpis = dashQ.data?.kpis;
  const lowItems = dashQ.data?.lowStockItems ?? [];
  const selectedMoveProduct = products.find((p) => p.id === mvProductId);

  return (
    <div className="space-y-5">
      {/* KPI Strip & GL Reconciliation */}
      {kpis && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="inventory_2" className="text-[14px] text-indigo-500" /> On Hand / Avail.
            </div>
            <div className="mt-1 font-metric-display text-xl font-black text-indigo-700">
              {fmtInt(kpis.totalOnHand)} <span className="text-xs font-semibold text-outline">/ {fmtInt(kpis.totalAvailable)}</span>
            </div>
            <div className="text-[10px] text-outline">Reserved (open orders): {fmtInt(kpis.totalReserved)}</div>
          </div>
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="payments" className="text-[14px] text-emerald-600" /> Stock Valuation (WAC)
            </div>
            <div className="mt-1 font-metric-display text-xl font-black text-emerald-700">${kpis.totalStockValuation.toLocaleString()}</div>
            <div className="text-[10px] text-outline">{kpis.totalProducts} active SKUs</div>
          </div>
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="account_balance" className="text-[14px] text-sky-600" /> GL Account 1300
            </div>
            <div className="mt-1 font-metric-display text-xl font-black text-sky-700">${kpis.glInventoryBalance.toLocaleString()}</div>
            <div className="text-[10px] text-outline">Smart Accounting GL</div>
          </div>
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="verified" className="text-[14px] text-emerald-600" /> GL Reconciliation
            </div>
            <div className={cx('mt-1 text-sm font-black', kpis.isReconciled ? 'text-emerald-700' : 'text-amber-700')}>
              {kpis.isReconciled ? '✓ RECONCILED' : `Var: $${kpis.valuationVariance}`}
            </div>
            <Link to="/app/accounting/reports" className="inline-flex items-center gap-0.5 text-[10px] font-bold text-primary hover:underline">
              Balance Sheet <Icon name="arrow_forward" className="text-[12px]" />
            </Link>
          </div>
          <button
            type="button"
            onClick={() => setSubTab('reorder')}
            className="rounded-3xl bg-surface-container-lowest p-4 text-left shadow-sm ring-1 ring-outline-variant/15 transition hover:ring-amber-300"
          >
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="warning" className="text-[14px] text-amber-600" /> Low / Out of Stock
            </div>
            <div className={cx('mt-1 font-metric-display text-xl font-black', kpis.lowStockCount > 0 ? 'text-rose-700' : 'text-emerald-700')}>
              {fmtInt(kpis.lowStockCount)}
              {kpis.outOfStockCount > 0 && <span className="ml-1 text-xs font-bold text-rose-500">({kpis.outOfStockCount} out)</span>}
            </div>
            <div className="text-[10px] text-outline">Missing cost: {kpis.productsMissingCost}</div>
          </button>
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="trending_up" className="text-[14px] text-violet-600" /> Top Fast Mover
            </div>
            <div className="mt-1 truncate text-xs font-black text-on-surface">{dashQ.data?.fastMovingProducts[0]?.name ?? '—'}</div>
            <div className="text-[10px] text-outline">
              {dashQ.data?.fastMovingProducts[0] ? `${dashQ.data.fastMovingProducts[0].unitsIssued} units issued` : 'No sales issues yet'}
            </div>
          </div>
        </div>
      )}

      {/* Warehouse Breakdown Strip */}
      {warehouses.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectedWarehouse('')}
            className={cx(
              'inline-flex items-center gap-2 rounded-2xl px-3.5 py-2 text-xs font-bold transition ring-1',
              selectedWarehouse === '' ? 'bg-indigo-600 text-white ring-indigo-600 shadow-sm' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50',
            )}
          >
            <Icon name="warehouse" className="text-[16px]" />
            All Warehouses
            <span className={cx('rounded-full px-1.5 py-0.5 font-code-mono text-[10px]', selectedWarehouse === '' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600')}>
              {fmtInt(kpis?.totalOnHand ?? 0)}
            </span>
          </button>
          {warehouses.map((wh) => {
            const active = selectedWarehouse === wh.name;
            return (
              <button
                key={wh.name}
                type="button"
                onClick={() => setSelectedWarehouse(active ? '' : wh.name)}
                className={cx(
                  'inline-flex items-center gap-2 rounded-2xl px-3.5 py-2 text-xs font-semibold transition ring-1',
                  active ? 'bg-indigo-600 text-white ring-indigo-600 shadow-sm' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50',
                )}
              >
                <Icon name="location_on" className="text-[15px]" />
                <span>{wh.name}</span>
                <span className={cx('font-code-mono text-[10px]', active ? 'text-indigo-100' : 'text-slate-400')}>
                  {fmtInt(wh.totalUnits)} u · ${wh.valuation.toLocaleString()}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Sub-navigation & Primary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-full bg-white p-1.5 shadow-sm ring-1 ring-slate-200/70">
          {(
            [
              ['levels', t('Stock Levels', 'កម្រិតស្តុក'), 'inventory_2', products.length],
              ['reorder', t('Reorder Queue', 'ស្តុកត្រូវបញ្ជាទិញ'), 'shopping_cart_checkout', lowItems.length],
              ['stocktake', t('Physical Stocktake', 'រាប់ស្តុកជាក់ស្តែង'), 'fact_check', undefined],
              ['ledger', t('Movement Ledger', 'ប្រវត្តិចលនាស្តុក'), 'receipt_long', undefined],
            ] as const
          ).map(([k, label, icon, count]) => (
            <button
              key={k}
              type="button"
              onClick={() => setSubTab(k)}
              className={cx(
                'inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition',
                subTab === k ? 'bg-primary text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100',
              )}
            >
              <Icon name={icon} className="text-[15px]" />
              {label}
              {count !== undefined && count > 0 && (
                <span
                  className={cx(
                    'rounded-full px-1.5 py-0.5 text-[10px] leading-none',
                    subTab === k ? 'bg-white/20 text-white' : k === 'reorder' ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-600',
                  )}
                >
                  {count}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => openMovementModal({ type: 'RECEIPT' })} className={btnPrimary}>
            <Icon name="add_box" className="text-[16px]" /> {t('Receive Stock', 'ទទួលស្តុកចូល')}
          </button>
          <button type="button" onClick={() => navigate('/app/stock/transfers?new=1')} className={btnSecondary}>
            <Icon name="swap_horiz" className="text-[16px]" /> {t('Transfer', 'ផ្ទេរឃ្លាំង')}
          </button>
          <button type="button" onClick={() => openMovementModal({ type: 'ADJUSTMENT' })} className={btnSecondary}>
            <Icon name="tune" className="text-[16px]" /> {t('Adjust / Damage', 'កែតម្រូវ / ខូចខាត')}
          </button>
        </div>
      </div>

      {/* SUB-TAB 1: STOCK LEVELS BY SKU */}
      {subTab === 'levels' && (
        <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-variant/15 p-4">
            <div className="relative min-w-[220px] flex-1 max-w-md">
              <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[17px] text-outline" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search SKU, barcode, product name or category…"
                className="h-9 w-full rounded-full border border-slate-200 bg-slate-50/70 pl-9 pr-4 text-xs focus:border-primary/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary/15"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['ALL', 'All', 'apps'],
                  ['OUT_OF_STOCK', 'Out of Stock', 'error'],
                  ['LOW_STOCK', 'Low Stock', 'warning'],
                  ['HEALTHY', 'Healthy', 'check_circle'],
                ] as const
              ).map(([k, label, icon]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setStatusFilter(k)}
                  className={cx(
                    'inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-bold ring-1 transition',
                    statusFilter === k ? 'bg-slate-900 text-white ring-slate-900' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50',
                  )}
                >
                  <Icon name={icon} className="text-[14px]" /> {label}
                </button>
              ))}
            </div>
          </div>

          {filteredProducts.length === 0 ? (
            <div className="p-8">
              <EmptyState icon="inventory_2" title="No matching stock items" description="Try clearing your search or warehouse filter, or add a product first." />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Product &amp; SKU</th>
                    <th className="px-3 py-3">Warehouses</th>
                    <th className="px-3 py-3 text-right">On Hand</th>
                    <th className="px-3 py-3 text-right">Reserved</th>
                    <th className="px-3 py-3 text-right">Available</th>
                    <th className="px-3 py-3 text-right">Avg Cost</th>
                    <th className="px-3 py-3 text-right">Valuation</th>
                    <th className="px-3 py-3 text-right">Cover</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {filteredProducts.map((p) => {
                    const st = STATUS_BADGE[p.stockStatus];
                    return (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-bold text-on-surface">{p.name}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-outline">
                            <span className="font-code-mono font-semibold">{p.sku}</span>
                            {p.barcode && <span className="font-code-mono">· {p.barcode}</span>}
                            <span>· {p.category}</span>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1">
                            {p.warehouseBalances.map((wb) => (
                              <span key={wb.warehouse} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                                {wb.warehouse}: <b className="font-code-mono">{wb.qty}</b>
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-code-mono font-bold text-on-surface">{p.trackInventory ? fmtInt(p.onHand) : '∞'}</td>
                        <td className="px-3 py-3 text-right font-code-mono text-amber-700">{p.reserved > 0 ? fmtInt(p.reserved) : '0'}</td>
                        <td className={cx('px-3 py-3 text-right font-code-mono font-black', p.available <= 0 && p.trackInventory ? 'text-rose-700' : 'text-indigo-700')}>
                          {p.trackInventory ? fmtInt(p.available) : '∞'}
                        </td>
                        <td className="px-3 py-3 text-right font-code-mono text-outline">
                          {p.unitCost !== null ? `$${p.unitCost.toFixed(2)}` : <span className="text-amber-600">Missing</span>}
                        </td>
                        <td className="px-3 py-3 text-right font-code-mono font-semibold text-emerald-700">${p.stockValue.toLocaleString()}</td>
                        <td className="px-3 py-3 text-right font-code-mono text-[11px] text-outline" title={p.avgDailySales > 0 ? `${p.avgDailySales}/day (30d avg)` : 'No sales in last 30d'}>
                          {p.daysOfCover !== null ? `${p.daysOfCover}d` : '—'}
                        </td>
                        <td className="px-3 py-3">
                          <span className={cx('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold', st.cls)}>{st.label}</span>
                          {p.trackInventory && <div className="mt-0.5 text-[10px] text-outline">Reorder ≤ {p.reorderLevel}</div>}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openMovementModal({ product: p, type: 'RECEIPT' })}
                              title="Receive / Restock"
                              className="inline-flex h-7 items-center gap-1 rounded-full bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-700 transition hover:bg-emerald-100"
                            >
                              <Icon name="add_box" className="text-[14px]" /> Restock
                            </button>
                            <button
                              type="button"
                              onClick={() => navigate(`/app/stock/transfers?new=1&product=${p.id}`)}
                              title="Transfer between warehouses"
                              className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-slate-600 transition hover:bg-teal-50 hover:text-teal-700"
                            >
                              <Icon name="swap_horiz" className="text-[15px]" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openPolicyModal(p)}
                              title="Edit reorder level & stock policy"
                              className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-slate-600 transition hover:bg-indigo-50 hover:text-indigo-700"
                            >
                              <Icon name="settings" className="text-[15px]" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: LOW STOCK & REORDER QUEUE */}
      {subTab === 'reorder' && (
        <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/15 p-4">
            <div>
              <h3 className="text-sm font-bold text-on-surface">Smart Reorder Queue</h3>
              <p className="text-xs text-outline">Suggested quantities target 14 days of sales cover or 2× reorder level.</p>
            </div>
          </div>
          {lowItems.length === 0 ? (
            <div className="p-8">
              <EmptyState icon="check_circle" title="All stock levels are healthy" description="No tracked products are below their reorder threshold right now." />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Product</th>
                    <th className="px-3 py-3 text-right">Available</th>
                    <th className="px-3 py-3 text-right">Reorder At</th>
                    <th className="px-3 py-3 text-right">30d Velocity</th>
                    <th className="px-3 py-3 text-right">Days of Cover</th>
                    <th className="px-3 py-3 text-right">Suggested Qty</th>
                    <th className="px-3 py-3 text-right">Est. Cost</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {lowItems.map((p) => {
                    const estCost = p.unitCost !== null ? Math.round(p.suggestedReorderQty * p.unitCost * 100) / 100 : null;
                    return (
                      <tr key={p.id} className="hover:bg-amber-50/30">
                        <td className="px-4 py-3">
                          <div className="font-bold text-on-surface">{p.name}</div>
                          <div className="font-code-mono text-[10px] text-outline">
                            {p.sku} · {p.warehouse}
                          </div>
                        </td>
                        <td className={cx('px-3 py-3 text-right font-code-mono font-black', p.available <= 0 ? 'text-rose-700' : 'text-amber-700')}>
                          {fmtInt(p.available)}
                        </td>
                        <td className="px-3 py-3 text-right font-code-mono text-outline">{fmtInt(p.reorderLevel)}</td>
                        <td className="px-3 py-3 text-right font-code-mono text-outline">{p.avgDailySales}/day ({p.sold30d} in 30d)</td>
                        <td className="px-3 py-3 text-right font-code-mono font-bold text-rose-700">{p.daysOfCover !== null ? `${p.daysOfCover}d` : '—'}</td>
                        <td className="px-3 py-3 text-right font-code-mono font-black text-indigo-700">+{fmtInt(p.suggestedReorderQty)}</td>
                        <td className="px-3 py-3 text-right font-code-mono text-outline">{estCost !== null ? `$${estCost.toLocaleString()}` : '—'}</td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => openMovementModal({ product: p, type: 'RECEIPT', qty: p.suggestedReorderQty, reason: 'Low-stock reorder receipt' })}
                            className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-600 px-3 text-[11px] font-bold text-white shadow-sm transition hover:bg-emerald-700"
                          >
                            <Icon name="add_box" className="text-[14px]" /> Receive +{p.suggestedReorderQty}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: PHYSICAL STOCKTAKE / CYCLE COUNT */}
      {subTab === 'stocktake' && (
        <div className="space-y-4">
          <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-on-surface">
                  <Icon name="fact_check" className="text-[18px] text-primary" /> Physical Stocktake (Cycle Count)
                </h3>
                <p className="mt-0.5 text-xs text-outline">
                  Enter the actual physical units counted on the shelf. Variances are posted atomically as audited ADJUSTMENT entries with GL valuation.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={stWarehouse}
                  onChange={(e) => setStWarehouse(e.target.value)}
                  placeholder="Warehouse"
                  className="h-9 w-44 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold"
                />
                <input
                  value={stNotes}
                  onChange={(e) => setStNotes(e.target.value)}
                  placeholder="Audit note (e.g. Monthly shelf count)"
                  className="h-9 w-60 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs"
                />
                <button
                  type="button"
                  disabled={stocktakePreview.changedCount === 0 || stocktakeMut.isPending}
                  onClick={() => stocktakeMut.mutate(stocktakePreview.payload)}
                  className={btnPrimary}
                >
                  <Icon name="check_circle" className="text-[16px]" /> Post {stocktakePreview.changedCount} Variance(s)
                </button>
              </div>
            </div>

            {stocktakePreview.changedCount > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-4 rounded-2xl bg-indigo-50/70 px-4 py-2.5 text-xs ring-1 ring-indigo-200/70">
                <span className="font-bold text-indigo-900">
                  {stocktakePreview.changedCount} SKU(s) with variance
                </span>
                <span className={cx('font-code-mono font-bold', stocktakePreview.netUnitDelta >= 0 ? 'text-emerald-700' : 'text-rose-700')}>
                  Net units: {stocktakePreview.netUnitDelta >= 0 ? `+${stocktakePreview.netUnitDelta}` : stocktakePreview.netUnitDelta}
                </span>
                <span className={cx('font-code-mono font-bold', stocktakePreview.netValueImpact >= 0 ? 'text-emerald-700' : 'text-rose-700')}>
                  GL valuation impact: {stocktakePreview.netValueImpact >= 0 ? `+$${stocktakePreview.netValueImpact.toFixed(2)}` : `-$${Math.abs(stocktakePreview.netValueImpact).toFixed(2)}`}
                </span>
              </div>
            )}
          </div>

          <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Product</th>
                    <th className="px-3 py-3 text-right">System On-Hand</th>
                    <th className="px-3 py-3 text-right">Physical Counted</th>
                    <th className="px-3 py-3 text-right">Variance</th>
                    <th className="px-4 py-3 text-right">Value Impact</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {stocktakePreview.tracked.map((p) => {
                    const raw = stCounts[p.id] ?? '';
                    const hasVal = raw !== '';
                    const counted = hasVal ? Math.max(0, Math.floor(Number(raw))) : p.onHand;
                    const delta = hasVal && Number.isFinite(counted) ? counted - p.onHand : 0;
                    const valImpact = Math.round(delta * (p.unitCost ?? 0) * 100) / 100;
                    return (
                      <tr key={p.id} className={cx(delta !== 0 && 'bg-amber-50/40')}>
                        <td className="px-4 py-2.5">
                          <div className="font-bold text-on-surface">{p.name}</div>
                          <div className="font-code-mono text-[10px] text-outline">{p.sku} · Avg cost: {p.unitCost !== null ? `$${p.unitCost.toFixed(2)}` : '—'}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-code-mono font-bold text-slate-700">{fmtInt(p.onHand)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <input
                            type="number"
                            min={0}
                            value={raw}
                            placeholder={String(p.onHand)}
                            onChange={(e) => setStCounts((cur) => ({ ...cur, [p.id]: e.target.value }))}
                            className="h-8 w-24 rounded-lg border border-slate-200 bg-white px-2.5 text-right font-code-mono text-xs font-bold focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15"
                          />
                        </td>
                        <td className={cx('px-3 py-2.5 text-right font-code-mono font-black', delta > 0 ? 'text-emerald-700' : delta < 0 ? 'text-rose-700' : 'text-slate-400')}>
                          {delta === 0 ? '0' : delta > 0 ? `+${delta}` : delta}
                        </td>
                        <td className={cx('px-4 py-2.5 text-right font-code-mono font-semibold', valImpact > 0 ? 'text-emerald-700' : valImpact < 0 ? 'text-rose-700' : 'text-slate-400')}>
                          {valImpact === 0 ? '—' : valImpact > 0 ? `+$${valImpact.toFixed(2)}` : `-$${Math.abs(valImpact).toFixed(2)}`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 4: MOVEMENT LEDGER & AUDIT TRAIL */}
      {subTab === 'ledger' && (
        <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/15 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-outline" />
                <input
                  value={ledgerSearch}
                  onChange={(e) => setLedgerSearch(e.target.value)}
                  placeholder="Search SKU, product or reason…"
                  className="h-9 w-56 rounded-full border border-slate-200 bg-slate-50 pl-9 pr-3 text-xs focus:border-primary/50 focus:bg-white focus:outline-none"
                />
              </div>
              <select
                value={ledgerType}
                onChange={(e) => setLedgerType(e.target.value)}
                className="h-9 rounded-full border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
              >
                <option value="">All movement types</option>
                {Object.entries(MOVEMENT_META).map(([k, m]) => (
                  <option key={k} value={k}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" onClick={exportLedgerCsv} className={btnSecondary}>
              <Icon name="download" className="text-[16px]" /> Export CSV
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                <tr>
                  <th className="px-4 py-3">Product &amp; Warehouse</th>
                  <th className="px-3 py-3">Type</th>
                  <th className="px-3 py-3 text-right">Change</th>
                  <th className="px-3 py-3 text-right">Balance</th>
                  <th className="px-3 py-3 text-right">Value</th>
                  <th className="px-3 py-3">By</th>
                  <th className="px-4 py-3">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/10">
                {(movementsQ.data?.items ?? []).map((mv) => {
                  const meta = MOVEMENT_META[mv.movementType] ?? { label: mv.movementType, icon: 'sync_alt', cls: 'bg-slate-100 text-slate-700' };
                  return (
                    <tr key={mv.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-bold text-on-surface">
                          {mv.product.name} <span className="font-code-mono text-[10px] text-outline">({mv.product.sku})</span>
                        </div>
                        <div className="text-[10px] text-outline">
                          {mv.movementType === 'TRANSFER' && mv.targetWarehouse ? `${mv.warehouse} → ${mv.targetWarehouse}` : mv.warehouse}
                          {mv.reason ? ` · ${mv.reason}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold', meta.cls)}>
                          <Icon name={meta.icon} className="text-[12px]" /> {meta.label}
                        </span>
                      </td>
                      <td className={cx('px-3 py-3 text-right font-code-mono font-bold', mv.movementType === 'TRANSFER' ? 'text-teal-700' : mv.quantityDelta > 0 ? 'text-emerald-700' : 'text-rose-700')}>
                        {mv.movementType === 'TRANSFER' ? `⇄ ${Math.abs(mv.quantityDelta)}` : mv.quantityDelta > 0 ? `+${mv.quantityDelta}` : mv.quantityDelta}
                      </td>
                      <td className="px-3 py-3 text-right font-code-mono">{fmtInt(mv.balanceAfter)}</td>
                      <td className="px-3 py-3 text-right font-code-mono text-outline">{mv.totalCost ? `$${mv.totalCost.toFixed(2)}` : '—'}</td>
                      <td className="px-3 py-3 text-[11px] text-outline">{mv.createdByName || 'System'}</td>
                      <td className="px-4 py-3 font-code-mono text-outline">{fmtDateTime(mv.createdAt)}</td>
                    </tr>
                  );
                })}
                {!movementsQ.isLoading && (movementsQ.data?.items ?? []).length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-outline">
                      No stock movements match the current filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL: RECORD ATOMIC STOCK MOVEMENT */}
      <Modal open={moveOpen} onClose={() => setMoveOpen(false)} title="Record Stock Movement">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            if (mvProductId) moveMut.mutate();
          }}
        >
          <label className="block">
            <span className="mb-1 block font-semibold text-slate-600">Product</span>
            <select required value={mvProductId} onChange={(e) => setMvProductId(e.target.value)} className={fieldCls}>
              <option value="">Select product…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku} — {p.name} ({p.onHand} on-hand{p.reserved ? `, ${p.reserved} reserved` : ''})
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block font-semibold text-slate-600">Movement Type</span>
            <select value={mvType} onChange={(e) => setMvType(e.target.value as MovementType)} className={fieldCls}>
              <option value="RECEIPT">Purchase Receipt (+) — recalculates WAC unit cost</option>
              <option value="RETURN">Customer Return (+)</option>
              <option value="SUPPLIER_RETURN">Supplier Return (−)</option>
              <option value="DAMAGED">Damaged / Shrinkage (−)</option>
              <option value="ADJUSTMENT">Stock Adjustment (+ or −)</option>
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">Quantity {mvType === 'ADJUSTMENT' ? '(use − for reduction)' : ''}</span>
              <input required type="number" value={mvQty} onChange={(e) => setMvQty(e.target.value)} className={cx(fieldCls, 'font-code-mono')} />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">Unit Cost ($)</span>
              <input
                type="number"
                step="any"
                min={0}
                value={mvUnitCost}
                onChange={(e) => setMvUnitCost(e.target.value)}
                placeholder={selectedMoveProduct?.unitCost !== null && selectedMoveProduct?.unitCost !== undefined ? String(selectedMoveProduct.unitCost) : '0.00'}
                className={cx(fieldCls, 'font-code-mono')}
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">{mvType === 'TRANSFER' ? 'Source Warehouse' : 'Warehouse'}</span>
              <input value={mvWarehouse} onChange={(e) => setMvWarehouse(e.target.value)} className={fieldCls} placeholder="Main Warehouse" />
            </label>
            {mvType === 'TRANSFER' && (
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">Target Warehouse</span>
                <input required value={mvTargetWh} onChange={(e) => setMvTargetWh(e.target.value)} className={fieldCls} placeholder="Branch Warehouse" />
              </label>
            )}
          </div>
          <label className="block">
            <span className="mb-1 block font-semibold text-slate-600">Reason / Supplier Invoice Ref</span>
            <input
              value={mvReason}
              onChange={(e) => setMvReason(e.target.value)}
              placeholder="Required for adjustments, damage, returns & transfers"
              className={fieldCls}
            />
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setMoveOpen(false)} className={btnSecondary}>
              <Icon name="close" className="text-[15px]" /> Cancel
            </button>
            <button type="submit" disabled={!mvProductId || moveMut.isPending} className={btnPrimary}>
              <Icon name="check" className="text-[15px]" /> Apply Movement
            </button>
          </div>
        </form>
      </Modal>

      {/* MODAL: STOCK POLICY SETTINGS */}
      <Modal open={Boolean(policyProduct)} onClose={() => setPolicyProduct(null)} title={policyProduct ? `Stock Policy — ${policyProduct.name}` : 'Stock Policy'}>
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            policyMut.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">Reorder Level</span>
              <input type="number" min={0} value={polReorder} onChange={(e) => setPolReorder(e.target.value)} className={cx(fieldCls, 'font-code-mono')} />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">Low-Stock Alert Threshold</span>
              <input type="number" min={0} value={polLow} onChange={(e) => setPolLow(e.target.value)} className={cx(fieldCls, 'font-code-mono')} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">Default Warehouse</span>
              <input value={polWh} onChange={(e) => setPolWh(e.target.value)} className={fieldCls} />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">Unit Cost / WAC ($)</span>
              <input type="number" step="any" min={0} value={polCost} onChange={(e) => setPolCost(e.target.value)} className={cx(fieldCls, 'font-code-mono')} />
            </label>
          </div>
          <label className="flex items-center gap-2 pt-1 font-semibold text-slate-700">
            <input type="checkbox" checked={polNeg} onChange={(e) => setPolNeg(e.target.checked)} className="rounded" />
            Allow negative stock (backorders permitted when on-hand hits 0)
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setPolicyProduct(null)} className={btnSecondary}>
              <Icon name="close" className="text-[15px]" /> Cancel
            </button>
            <button type="submit" disabled={policyMut.isPending} className={btnPrimary}>
              <Icon name="save" className="text-[15px]" /> Save Policy
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
