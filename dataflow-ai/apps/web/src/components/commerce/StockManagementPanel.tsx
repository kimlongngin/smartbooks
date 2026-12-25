import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';

type MovementType = 'RECEIPT' | 'RETURN' | 'SUPPLIER_RETURN' | 'DAMAGED' | 'ADJUSTMENT' | 'TRANSFER';
type SubTab = 'levels' | 'reorder' | 'stocktake' | 'ledger';
type StatusFilter = 'ALL' | 'OUT_OF_STOCK' | 'LOW_STOCK' | 'HEALTHY' | 'UNTRACKED' | 'NO_COST';
type SortKey = 'name' | 'qty_asc' | 'qty_desc' | 'value_desc' | 'cover_asc' | 'sold_desc';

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
  nameKm: string | null;
  shortCode: string | null;
  unit: string;
  supplierName: string | null;
  categoryId: string | null;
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

interface PoGroup {
  key: string;
  vendorName: string;
  lines: { productId: string; sku: string; name: string; unit: string; qty: string; unitCost: string }[];
}

const MOVEMENT_META: Record<string, { en: string; km: string; icon: string; cls: string }> = {
  OPENING: { en: 'Opening', km: 'ស្តុកដើម', icon: 'flag', cls: 'bg-slate-100 text-slate-700' },
  RECEIPT: { en: 'Received', km: 'ទទួលចូល', icon: 'add_box', cls: 'bg-emerald-50 text-emerald-700' },
  SALE_ISSUE: { en: 'Sold', km: 'លក់ចេញ', icon: 'shopping_bag', cls: 'bg-indigo-50 text-indigo-700' },
  RETURN: { en: 'Customer return', km: 'អតិថិជនប្រគល់វិញ', icon: 'assignment_return', cls: 'bg-sky-50 text-sky-700' },
  SUPPLIER_RETURN: { en: 'Returned to supplier', km: 'ប្រគល់ទៅអ្នកផ្គត់ផ្គង់', icon: 'local_shipping', cls: 'bg-amber-50 text-amber-800' },
  DAMAGED: { en: 'Damaged / lost', km: 'ខូច / បាត់', icon: 'broken_image', cls: 'bg-rose-50 text-rose-700' },
  ADJUSTMENT: { en: 'Adjustment', km: 'កែតម្រូវ', icon: 'tune', cls: 'bg-violet-50 text-violet-700' },
  TRANSFER: { en: 'Transfer', km: 'ផ្ទេរ', icon: 'swap_horiz', cls: 'bg-teal-50 text-teal-700' },
};

const STATUS_BADGE: Record<InventoryProductRow['stockStatus'], { en: string; km: string; cls: string }> = {
  OUT_OF_STOCK: { en: 'Out of stock', km: 'អស់ស្តុក', cls: 'bg-rose-100 text-rose-700 ring-1 ring-rose-200' },
  LOW_STOCK: { en: 'Low stock', km: 'ស្តុកទាប', cls: 'bg-amber-100 text-amber-800 ring-1 ring-amber-200' },
  HEALTHY: { en: 'Healthy', km: 'ល្អ', cls: 'bg-emerald-100 text-emerald-700 ring-1 ring-emerald-200' },
  UNTRACKED: { en: 'Not tracked', km: 'មិនតាមដាន', cls: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200' },
};

const btnPrimary =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:opacity-95 active:scale-[0.98] disabled:opacity-50';
const btnSecondary =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-white px-3.5 text-xs font-bold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 active:scale-[0.98] disabled:opacity-50';
const fieldCls =
  'h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/15';
const selectCls = 'h-10 rounded-xl border border-slate-200 bg-white px-3 text-[13px] font-semibold text-slate-700 focus:border-primary/60 focus:outline-none';

const NO_SUPPLIER = '__none__';

function downloadCsv(name: string, header: string[], rows: unknown[][]) {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const blob = new Blob(['\uFEFF' + [header.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function StockManagementPanel() {
  const { t, km } = useI18n();
  const activeCompany = useActiveCompany();
  const qc = useQueryClient();
  const navigate = useNavigate();

  // Filters live in the address bar, so a refresh or a shared link keeps them.
  const [params, setParams] = useSearchParams();
  const setParam = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };
  const subTab = (['levels', 'reorder', 'stocktake', 'ledger'].includes(params.get('view') ?? '') ? params.get('view') : 'levels') as SubTab;
  const setSubTab = (v: SubTab) => setParam({ view: v === 'levels' ? '' : v });
  const selectedWarehouse = params.get('wh') ?? '';
  const setSelectedWarehouse = (v: string) => setParam({ wh: v });
  const search = params.get('q') ?? '';
  const catFilter = params.get('cat') ?? '';
  const supFilter = params.get('sup') ?? '';
  const statusFilter = (params.get('st') as StatusFilter) || 'ALL';
  const sortKey = (params.get('sort') as SortKey) || 'name';

  // Movement history filters
  const [ledgerType, setLedgerType] = useState('');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [ledgerFrom, setLedgerFrom] = useState('');
  const [ledgerTo, setLedgerTo] = useState('');

  // Movement modal
  const [moveOpen, setMoveOpen] = useState(false);
  const [mvProductId, setMvProductId] = useState('');
  const [mvType, setMvType] = useState<MovementType>('RECEIPT');
  const [mvQty, setMvQty] = useState('10');
  const [mvUnitCost, setMvUnitCost] = useState('');
  const [mvWarehouse, setMvWarehouse] = useState('Main Warehouse');
  const [mvReason, setMvReason] = useState('');

  // Stock rules modal
  const [policyProduct, setPolicyProduct] = useState<InventoryProductRow | null>(null);
  const [polReorder, setPolReorder] = useState('5');
  const [polLow, setPolLow] = useState('5');
  const [polWh, setPolWh] = useState('Main Warehouse');
  const [polCost, setPolCost] = useState('');
  const [polNeg, setPolNeg] = useState(false);

  // Stock count
  const [stWarehouse, setStWarehouse] = useState('');
  const [stNotes, setStNotes] = useState('');
  const [stCounts, setStCounts] = useState<Record<string, string>>({});
  const [stSearch, setStSearch] = useState('');
  const [stCat, setStCat] = useState('');
  const [stOnlyDiff, setStOnlyDiff] = useState(false);

  // Reorder → purchase orders
  const [reorderPick, setReorderPick] = useState<Record<string, boolean>>({});
  const [poGroups, setPoGroups] = useState<PoGroup[] | null>(null);

  const dashQ = useQuery({
    queryKey: ['commerce', 'inventory-dashboard', activeCompany?.id],
    queryFn: () => api<InventoryDashboardResponse>('/commerce/inventory/dashboard'),
  });

  const whListQ = useQuery({
    queryKey: ['stock', 'warehouses', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; name: string; type: string; isActive: boolean }[] }>('/commerce/warehouses'),
  });

  const vendorsQ = useQuery({
    queryKey: ['procurement', 'vendors', activeCompany?.id, 'stock-reorder'],
    queryFn: () => api<{ items: { id: string; companyName: string }[] }>('/procurement/vendors'),
    enabled: Boolean(poGroups),
  });

  const movementsQ = useQuery({
    queryKey: ['commerce', 'inventory', activeCompany?.id, ledgerType, selectedWarehouse, ledgerSearch, ledgerFrom, ledgerTo],
    queryFn: () =>
      api<{ items: MovementRow[] }>('/commerce/inventory/movements', {
        query: {
          movementType: ledgerType || undefined,
          warehouse: selectedWarehouse || undefined,
          q: ledgerSearch.trim() || undefined,
          from: ledgerFrom || undefined,
          to: ledgerTo || undefined,
          limit: 500,
        },
      }),
    enabled: subTab === 'ledger',
  });

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['commerce', 'inventory-dashboard'] });
    void qc.invalidateQueries({ queryKey: ['commerce', 'inventory'] });
    void qc.invalidateQueries({ queryKey: ['commerce', 'products'] });
    void qc.invalidateQueries({ queryKey: ['commerce', 'analytics'] });
    void qc.invalidateQueries({ queryKey: ['stock'] });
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
          targetWarehouse: null,
          reason: mvReason.trim() || undefined,
          notes: mvReason.trim() || undefined,
        },
      }),
    onSuccess: () => {
      toast.success(t('Stock, average cost and the books are updated', 'ស្តុក ថ្លៃដើមមធ្យម និងបញ្ជីគណនេយ្យ បានធ្វើបច្ចុប្បន្នភាព'));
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
      toast.success(t('Stock rules saved', 'បានរក្សាទុកច្បាប់ស្តុក'));
      setPolicyProduct(null);
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const stocktakeMut = useMutation({
    mutationFn: (items: { productId: string; countedQty: number }[]) =>
      api<{ batchRef: string; adjustedCount: number }>('/commerce/inventory/stocktake', {
        method: 'POST',
        body: { warehouse: countWarehouse, notes: stNotes.trim() || undefined, items },
      }),
    onSuccess: (r) => {
      toast.success(
        r.adjustedCount > 0
          ? t(`Count ${r.batchRef} posted — ${r.adjustedCount} product(s) corrected`, `បានកត់ត្រាការរាប់ ${r.batchRef} — កែ ${r.adjustedCount} ផលិតផល`)
          : t('No differences — stock matches the count', 'គ្មានខុសគ្នា — ស្តុកត្រូវនឹងការរាប់'),
      );
      setStCounts({});
      setStNotes('');
      invalidateAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const poMut = useMutation({
    mutationFn: async (groups: PoGroup[]) => {
      const vendors = vendorsQ.data?.items ?? [];
      const made: string[] = [];
      for (const g of groups) {
        const lines = g.lines.filter((l) => Number(l.qty) >= 1);
        if (!lines.length) continue;
        const v = vendors.find((x) => x.companyName.trim().toLowerCase() === g.vendorName.trim().toLowerCase());
        const r = await api<{ purchaseOrder: { poNumber: string } }>('/procurement/purchase-orders', {
          method: 'POST',
          body: {
            vendorId: v?.id ?? null,
            vendorName: g.vendorName.trim(),
            purchaseType: 'INVENTORY',
            notes: 'Made from the stock reorder list',
            items: lines.map((l) => ({ productId: l.productId, sku: l.sku, description: l.name, unit: l.unit || undefined, orderedQty: Math.floor(Number(l.qty)), unitPrice: Math.max(0, Number(l.unitCost) || 0) })),
          },
        });
        made.push(r.purchaseOrder.poNumber);
      }
      return made;
    },
    onSuccess: (made) => {
      toast.success(t(`Purchase order(s) made: ${made.join(', ')}`, `បានបង្កើតបញ្ជាទិញ៖ ${made.join(', ')}`));
      setPoGroups(null);
      setReorderPick({});
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const products = useMemo(() => dashQ.data?.products ?? [], [dashQ.data]);
  const warehouses = dashQ.data?.warehouses ?? [];
  // Warehouse names: the ones set up in Warehouses & Policies, plus any older names still holding stock.
  const warehouseNames = useMemo(() => {
    const set = new Set<string>();
    for (const w of whListQ.data?.items ?? []) if (w.isActive && w.type !== 'TRANSIT') set.add(w.name);
    for (const w of warehouses) set.add(w.name);
    if (!set.size) set.add('Main Warehouse');
    return [...set];
  }, [whListQ.data, warehouses]);
  const countWarehouse = stWarehouse || warehouseNames[0] || 'Main Warehouse';

  const categories = useMemo(() => [...new Set(products.map((p) => p.category))].sort((a, b) => a.localeCompare(b)), [products]);
  const suppliers = useMemo(() => [...new Set(products.map((p) => p.supplierName?.trim()).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b)), [products]);
  const pname = (p: { name: string; nameKm?: string | null }) => (km && p.nameKm ? p.nameKm : p.name);
  const whQty = (p: InventoryProductRow, wh: string) => p.warehouseBalances.find((w) => w.warehouse === wh)?.qty ?? 0;

  const matchesText = (p: InventoryProductRow, raw: string) => {
    const q = raw.trim().toLowerCase();
    if (!q) return true;
    return [p.name, p.nameKm, p.sku, p.barcode, p.shortCode, p.category, p.supplierName].some((v) => (v ?? '').toLowerCase().includes(q));
  };

  // Everything except the status filter, so each status chip can show its own count.
  const baseFiltered = useMemo(
    () =>
      products.filter((p) => {
        if (selectedWarehouse && !p.warehouseBalances.some((w) => w.warehouse === selectedWarehouse && w.qty !== 0) && p.warehouse !== selectedWarehouse) return false;
        if (catFilter && p.category !== catFilter) return false;
        if (supFilter === NO_SUPPLIER ? !!p.supplierName?.trim() : supFilter && p.supplierName?.trim() !== supFilter) return false;
        return matchesText(p, search);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [products, selectedWarehouse, catFilter, supFilter, search],
  );
  const statusOf = (p: InventoryProductRow, s: StatusFilter) => (s === 'ALL' ? true : s === 'NO_COST' ? p.trackInventory && (p.unitCost === null || p.unitCost <= 0) : p.stockStatus === s);
  const statusCounts = useMemo(() => {
    const c: Record<StatusFilter, number> = { ALL: 0, OUT_OF_STOCK: 0, LOW_STOCK: 0, HEALTHY: 0, UNTRACKED: 0, NO_COST: 0 };
    for (const p of baseFiltered) for (const k of Object.keys(c) as StatusFilter[]) if (statusOf(p, k)) c[k] += 1;
    return c;
  }, [baseFiltered]);

  const filteredProducts = useMemo(() => {
    const qty = (p: InventoryProductRow) => (selectedWarehouse ? whQty(p, selectedWarehouse) : p.onHand);
    const list = baseFiltered.filter((p) => statusOf(p, statusFilter));
    const by: Record<SortKey, (a: InventoryProductRow, b: InventoryProductRow) => number> = {
      name: (a, b) => a.name.localeCompare(b.name),
      qty_asc: (a, b) => qty(a) - qty(b),
      qty_desc: (a, b) => qty(b) - qty(a),
      value_desc: (a, b) => b.stockValue - a.stockValue,
      cover_asc: (a, b) => (a.daysOfCover ?? 1e9) - (b.daysOfCover ?? 1e9),
      sold_desc: (a, b) => b.sold30d - a.sold30d,
    };
    return [...list].sort(by[sortKey] ?? by.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseFiltered, statusFilter, sortKey, selectedWarehouse]);

  const anyFilter = Boolean(search || catFilter || supFilter || selectedWarehouse || statusFilter !== 'ALL' || sortKey !== 'name');
  const clearFilters = () => setParam({ q: '', cat: '', sup: '', wh: '', st: '', sort: '' });

  // Stock count compares with what THIS warehouse holds (the server posts the difference to that warehouse).
  const stocktakeRows = useMemo(() => {
    const tracked = products.filter((p) => p.trackInventory);
    return tracked.map((p) => {
      const system = whQty(p, countWarehouse);
      const raw = stCounts[p.id] ?? '';
      const counted = raw === '' ? null : Math.max(0, Math.floor(Number(raw)));
      const delta = counted === null || !Number.isFinite(counted) ? 0 : counted - system;
      return { p, system, raw, counted, delta, value: Math.round(delta * (p.unitCost ?? 0) * 100) / 100 };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, stCounts, countWarehouse]);
  const stocktakePreview = useMemo(() => {
    const changed = stocktakeRows.filter((r) => r.delta !== 0);
    return {
      changedCount: changed.length,
      countedCount: stocktakeRows.filter((r) => r.counted !== null).length,
      netUnitDelta: changed.reduce((s, r) => s + r.delta, 0),
      netValueImpact: Math.round(changed.reduce((s, r) => s + r.value, 0) * 100) / 100,
      payload: changed.map((r) => ({ productId: r.p.id, countedQty: r.counted! })),
    };
  }, [stocktakeRows]);
  const stocktakeShown = stocktakeRows.filter((r) => (!stCat || r.p.category === stCat) && matchesText(r.p, stSearch) && (!stOnlyDiff || r.delta !== 0));

  const openMovementModal = (opts: { product?: InventoryProductRow; type?: MovementType; qty?: number; reason?: string }) => {
    const p = opts.product;
    setMvProductId(p?.id ?? '');
    setMvType(opts.type ?? 'RECEIPT');
    setMvQty(String(opts.qty ?? (opts.type === 'RECEIPT' && p?.suggestedReorderQty ? p.suggestedReorderQty : opts.type === 'ADJUSTMENT' ? -1 : opts.type === 'DAMAGED' || opts.type === 'SUPPLIER_RETURN' ? 1 : 10)));
    setMvUnitCost(p?.unitCost !== null && p?.unitCost !== undefined ? String(p.unitCost) : '');
    setMvWarehouse(selectedWarehouse || p?.warehouse || warehouseNames[0] || 'Main Warehouse');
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

  const openPoModal = (items: InventoryProductRow[]) => {
    const map = new Map<string, PoGroup>();
    for (const p of items) {
      const key = p.supplierName?.trim() || NO_SUPPLIER;
      const g = map.get(key) ?? { key, vendorName: key === NO_SUPPLIER ? '' : key, lines: [] };
      g.lines.push({ productId: p.id, sku: p.sku, name: p.name, unit: p.unit, qty: String(Math.max(1, p.suggestedReorderQty)), unitCost: p.unitCost !== null ? String(p.unitCost) : '' });
      map.set(key, g);
    }
    setPoGroups([...map.values()]);
  };

  const exportLevelsCsv = () => {
    if (!filteredProducts.length) return toast.info(t('Nothing to export', 'គ្មានអ្វីត្រូវនាំចេញ'));
    downloadCsv(
      `stock-levels-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Code', 'SKU', 'Barcode', 'Product', 'Category', 'Supplier', ...(selectedWarehouse ? [`In ${selectedWarehouse}`] : []), 'On hand', 'Reserved', 'Available', 'Unit', 'Avg cost', 'Value', 'Sold 30 days', 'Days of cover', 'Status'],
      filteredProducts.map((p) => [
        p.shortCode ?? '',
        p.sku,
        p.barcode ?? '',
        p.name,
        p.category,
        p.supplierName ?? '',
        ...(selectedWarehouse ? [whQty(p, selectedWarehouse)] : []),
        p.onHand,
        p.reserved,
        p.available,
        p.unit,
        p.unitCost ?? '',
        p.stockValue,
        p.sold30d,
        p.daysOfCover ?? '',
        STATUS_BADGE[p.stockStatus].en,
      ]),
    );
    toast.success(t(`Exported ${filteredProducts.length} products`, `បាននាំចេញ ${filteredProducts.length} ផលិតផល`));
  };

  const exportLedgerCsv = () => {
    const rows = movementsQ.data?.items ?? [];
    if (!rows.length) return toast.info(t('No movements to export', 'គ្មានចលនាត្រូវនាំចេញ'));
    downloadCsv(
      `stock-movements-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Date', 'SKU', 'Product', 'Type', 'Warehouse', 'To warehouse', 'Change', 'Balance after', 'Unit cost', 'Total cost', 'Reason', 'By'],
      rows.map((m) => [m.createdAt, m.product.sku, m.product.name, MOVEMENT_META[m.movementType]?.en ?? m.movementType, m.warehouse, m.targetWarehouse ?? '', m.quantityDelta, m.balanceAfter, m.unitCost ?? '', m.totalCost ?? '', m.reason ?? m.notes ?? '', m.createdByName ?? '']),
    );
    toast.success(t(`Exported ${rows.length} stock movements`, `បាននាំចេញ ${rows.length} ចលនាស្តុក`));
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
  const pickedLow = lowItems.filter((p) => reorderPick[p.id]);
  const moveNeedsReason = mvType === 'ADJUSTMENT' || mvType === 'DAMAGED' || mvType === 'SUPPLIER_RETURN';

  return (
    <div className="space-y-5">
      {/* KPI strip */}
      {kpis && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="inventory_2" className="text-[14px] text-indigo-500" /> {t('On hand / free', 'ក្នុងស្តុក / អាចលក់')}
            </div>
            <div className="mt-1 font-metric-display text-xl font-black text-indigo-700">
              {fmtInt(kpis.totalOnHand)} <span className="text-xs font-semibold text-outline">/ {fmtInt(kpis.totalAvailable)}</span>
            </div>
            <div className="text-[10px] text-outline">
              {t('Held for open orders', 'កក់សម្រាប់ការបញ្ជាទិញ')}: {fmtInt(kpis.totalReserved)}
            </div>
          </div>
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="payments" className="text-[14px] text-emerald-600" /> {t('Stock value (avg cost)', 'តម្លៃស្តុក (ថ្លៃដើមមធ្យម)')}
            </div>
            <div className="mt-1 font-metric-display text-xl font-black text-emerald-700">${kpis.totalStockValuation.toLocaleString()}</div>
            <div className="text-[10px] text-outline">
              {kpis.totalProducts} {t('active products', 'ផលិតផលសកម្ម')}
            </div>
          </div>
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="account_balance" className="text-[14px] text-sky-600" /> {t('Books: account 1300', 'បញ្ជី៖ គណនី 1300')}
            </div>
            <div className="mt-1 font-metric-display text-xl font-black text-sky-700">${kpis.glInventoryBalance.toLocaleString()}</div>
            <div className="text-[10px] text-outline">{t('Inventory in the ledger', 'ស្តុកក្នុងសៀវភៅធំ')}</div>
          </div>
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="verified" className="text-[14px] text-emerald-600" /> {t('Stock = books?', 'ស្តុក = បញ្ជី?')}
            </div>
            <div className={cx('mt-1 text-sm font-black', kpis.isReconciled ? 'text-emerald-700' : 'text-amber-700')}>
              {kpis.isReconciled ? t('✓ Matches', '✓ ត្រូវគ្នា') : `${t('Difference', 'ខុសគ្នា')}: $${kpis.valuationVariance}`}
            </div>
            <Link to="/app/accounting/reports" className="inline-flex items-center gap-0.5 text-[10px] font-bold text-primary hover:underline">
              {t('Balance sheet', 'តារាងតុល្យការ')} <Icon name="arrow_forward" className="text-[12px]" />
            </Link>
          </div>
          <button type="button" onClick={() => setSubTab('reorder')} className="rounded-3xl bg-surface-container-lowest p-4 text-left shadow-sm ring-1 ring-outline-variant/15 transition hover:ring-amber-300">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="warning" className="text-[14px] text-amber-600" /> {t('Low / out of stock', 'ស្តុកទាប / អស់')}
            </div>
            <div className={cx('mt-1 font-metric-display text-xl font-black', kpis.lowStockCount > 0 ? 'text-rose-700' : 'text-emerald-700')}>
              {fmtInt(kpis.lowStockCount)}
              {kpis.outOfStockCount > 0 && (
                <span className="ml-1 text-xs font-bold text-rose-500">
                  ({kpis.outOfStockCount} {t('out', 'អស់')})
                </span>
              )}
            </div>
            <div className="text-[10px] text-outline">
              {t('Cost price missing', 'ខ្វះថ្លៃដើម')}: {kpis.productsMissingCost}
            </div>
          </button>
          <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-outline">
              <Icon name="trending_up" className="text-[14px] text-violet-600" /> {t('Best seller', 'លក់ដាច់ជាងគេ')}
            </div>
            <div className="mt-1 truncate text-xs font-black text-on-surface">{dashQ.data?.fastMovingProducts[0]?.name ?? '—'}</div>
            <div className="text-[10px] text-outline">
              {dashQ.data?.fastMovingProducts[0] ? `${dashQ.data.fastMovingProducts[0].unitsIssued} ${t('sold', 'បានលក់')}` : t('No sales yet', 'មិនទាន់មានការលក់')}
            </div>
          </div>
        </div>
      )}

      {/* Warehouse strip */}
      {warehouses.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectedWarehouse('')}
            className={cx(
              'inline-flex items-center gap-2 rounded-2xl px-3.5 py-2 text-xs font-bold ring-1 transition',
              selectedWarehouse === '' ? 'bg-indigo-600 text-white shadow-sm ring-indigo-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50',
            )}
          >
            <Icon name="warehouse" className="text-[16px]" />
            {t('All warehouses', 'ឃ្លាំងទាំងអស់')}
            <span className={cx('rounded-full px-1.5 py-0.5 font-code-mono text-[10px]', selectedWarehouse === '' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600')}>{fmtInt(kpis?.totalOnHand ?? 0)}</span>
          </button>
          {warehouses.map((wh) => {
            const active = selectedWarehouse === wh.name;
            return (
              <button
                key={wh.name}
                type="button"
                onClick={() => setSelectedWarehouse(active ? '' : wh.name)}
                className={cx('inline-flex items-center gap-2 rounded-2xl px-3.5 py-2 text-xs font-semibold ring-1 transition', active ? 'bg-indigo-600 text-white shadow-sm ring-indigo-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50')}
              >
                <Icon name="location_on" className="text-[15px]" />
                <span>{wh.name}</span>
                <span className={cx('font-code-mono text-[10px]', active ? 'text-indigo-100' : 'text-slate-400')}>
                  {fmtInt(wh.totalUnits)} · ${wh.valuation.toLocaleString()}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Sub-tabs and main actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-full bg-white p-1.5 shadow-sm ring-1 ring-slate-200/70">
          {(
            [
              ['levels', t('Stock levels', 'កម្រិតស្តុក'), 'inventory_2', products.length],
              ['reorder', t('Need to reorder', 'ត្រូវបញ្ជាទិញ'), 'shopping_cart_checkout', lowItems.length],
              ['stocktake', t('Count stock', 'រាប់ស្តុក'), 'fact_check', undefined],
              ['ledger', t('Movement history', 'ប្រវត្តិចលនាស្តុក'), 'receipt_long', undefined],
            ] as const
          ).map(([k, label, icon, count]) => (
            <button
              key={k}
              type="button"
              onClick={() => setSubTab(k)}
              className={cx('inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition', subTab === k ? 'bg-primary text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100')}
            >
              <Icon name={icon} className="text-[15px]" />
              {label}
              {count !== undefined && count > 0 && (
                <span className={cx('rounded-full px-1.5 py-0.5 text-[10px] leading-none', subTab === k ? 'bg-white/20 text-white' : k === 'reorder' ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-600')}>{count}</span>
              )}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => openMovementModal({ type: 'RECEIPT' })} className={btnPrimary}>
            <Icon name="add_box" className="text-[16px]" /> {t('Receive stock', 'ទទួលស្តុកចូល')}
          </button>
          <button type="button" onClick={() => navigate('/app/stock/transfers?new=1')} className={btnSecondary}>
            <Icon name="swap_horiz" className="text-[16px]" /> {t('Transfer', 'ផ្ទេរឃ្លាំង')}
          </button>
          <button type="button" onClick={() => openMovementModal({ type: 'DAMAGED' })} className={btnSecondary}>
            <Icon name="tune" className="text-[16px]" /> {t('Adjust / damage', 'កែតម្រូវ / ខូចខាត')}
          </button>
        </div>
      </div>

      {/* TAB 1: STOCK LEVELS */}
      {subTab === 'levels' && (
        <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          <div className="space-y-3 border-b border-outline-variant/15 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[240px] flex-[2]">
                <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-outline" />
                <input
                  value={search}
                  onChange={(e) => setParam({ q: e.target.value })}
                  placeholder={t('Search name, code, SKU, barcode, category or supplier…', 'ស្វែងរកឈ្មោះ លេខកូដ SKU បាកូដ ប្រភេទ ឬអ្នកផ្គត់ផ្គង់…')}
                  aria-label={t('Search stock', 'ស្វែងរកស្តុក')}
                  className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50/70 pl-10 pr-9 text-[13px] focus:border-primary/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary/15"
                />
                {search && (
                  <button type="button" onClick={() => setParam({ q: '' })} className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200" aria-label={t('Clear search', 'លុបការស្វែងរក')}>
                    <Icon name="close" className="text-[15px]" />
                  </button>
                )}
              </div>
              <select value={selectedWarehouse} onChange={(e) => setSelectedWarehouse(e.target.value)} className={selectCls} aria-label={t('Warehouse', 'ឃ្លាំង')}>
                <option value="">{t('All warehouses', 'ឃ្លាំងទាំងអស់')}</option>
                {warehouseNames.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
              <select value={catFilter} onChange={(e) => setParam({ cat: e.target.value })} className={selectCls} aria-label={t('Category', 'ប្រភេទ')}>
                <option value="">{t('All categories', 'ប្រភេទទាំងអស់')}</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c === 'Uncategorized' ? t('No category', 'គ្មានប្រភេទ') : c}
                  </option>
                ))}
              </select>
              <select value={supFilter} onChange={(e) => setParam({ sup: e.target.value })} className={selectCls} aria-label={t('Supplier', 'អ្នកផ្គត់ផ្គង់')}>
                <option value="">{t('All suppliers', 'អ្នកផ្គត់ផ្គង់ទាំងអស់')}</option>
                {suppliers.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
                <option value={NO_SUPPLIER}>{t('No supplier set', 'មិនទាន់កំណត់អ្នកផ្គត់ផ្គង់')}</option>
              </select>
              <select value={sortKey} onChange={(e) => setParam({ sort: e.target.value === 'name' ? '' : e.target.value })} className={selectCls} aria-label={t('Sort', 'តម្រៀប')}>
                <option value="name">{t('Sort: name A–Z', 'តម្រៀប៖ ឈ្មោះ')}</option>
                <option value="qty_asc">{t('Sort: least stock first', 'តម្រៀប៖ ស្តុកតិចមុន')}</option>
                <option value="qty_desc">{t('Sort: most stock first', 'តម្រៀប៖ ស្តុកច្រើនមុន')}</option>
                <option value="value_desc">{t('Sort: highest value', 'តម្រៀប៖ តម្លៃខ្ពស់មុន')}</option>
                <option value="cover_asc">{t('Sort: runs out soonest', 'តម្រៀប៖ ជិតអស់មុន')}</option>
                <option value="sold_desc">{t('Sort: best sellers (30 days)', 'តម្រៀប៖ លក់ដាច់ (៣០ថ្ងៃ)')}</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['ALL', t('All', 'ទាំងអស់'), 'apps', 'bg-slate-900 ring-slate-900'],
                    ['OUT_OF_STOCK', t('Out of stock', 'អស់ស្តុក'), 'error', 'bg-rose-600 ring-rose-600'],
                    ['LOW_STOCK', t('Low stock', 'ស្តុកទាប'), 'warning', 'bg-amber-500 ring-amber-500'],
                    ['HEALTHY', t('Healthy', 'ល្អ'), 'check_circle', 'bg-emerald-600 ring-emerald-600'],
                    ['NO_COST', t('Cost price missing', 'ខ្វះថ្លៃដើម'), 'money_off', 'bg-violet-600 ring-violet-600'],
                    ['UNTRACKED', t('Not tracked', 'មិនតាមដាន'), 'all_inclusive', 'bg-slate-500 ring-slate-500'],
                  ] as const
                ).map(([k, label, icon, on]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setParam({ st: k === 'ALL' ? '' : k })}
                    className={cx('inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11.5px] font-bold ring-1 transition', statusFilter === k ? `${on} text-white` : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')}
                  >
                    <Icon name={icon} className="text-[14px]" /> {label}
                    <span className={cx('rounded-full px-1.5 font-code-mono text-[10px]', statusFilter === k ? 'bg-white/25' : 'bg-slate-100')}>{statusCounts[k]}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 text-[12px] text-slate-500">
                <span>
                  {t('Showing', 'បង្ហាញ')} <b className="text-slate-800">{filteredProducts.length}</b> {t('of', 'ក្នុងចំណោម')} {products.length}
                </span>
                {anyFilter && (
                  <button type="button" onClick={clearFilters} className="inline-flex h-8 items-center gap-1 rounded-full bg-slate-100 px-3 text-[11.5px] font-bold text-slate-700 hover:bg-slate-200">
                    <Icon name="filter_alt_off" className="text-[14px]" /> {t('Clear filters', 'លុបតម្រង')}
                  </button>
                )}
                <button type="button" onClick={exportLevelsCsv} className={btnSecondary}>
                  <Icon name="download" className="text-[16px]" /> {t('Export', 'នាំចេញ')}
                </button>
              </div>
            </div>
          </div>

          {filteredProducts.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon="inventory_2"
                title={t('Nothing matches these filters', 'គ្មានទំនិញត្រូវនឹងតម្រងនេះ')}
                description={t('Change or clear the filters, or add a product first.', 'ប្តូរ ឬលុបតម្រង ឬបន្ថែមផលិតផលជាមុនសិន។')}
                action={
                  anyFilter ? (
                    <button type="button" onClick={clearFilters} className={btnPrimary}>
                      <Icon name="filter_alt_off" className="text-[16px]" /> {t('Clear filters', 'លុបតម្រង')}
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="max-h-[70vh] overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-outline-variant/15 bg-slate-50 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">{t('Product', 'ផលិតផល')}</th>
                    <th className="px-3 py-3">{t('Warehouses', 'ឃ្លាំង')}</th>
                    <th className="px-3 py-3 text-right">{selectedWarehouse ? t('Here', 'នៅទីនេះ') : t('On hand', 'ក្នុងស្តុក')}</th>
                    <th className="px-3 py-3 text-right">{t('Held', 'កក់')}</th>
                    <th className="px-3 py-3 text-right">{t('Free to sell', 'អាចលក់')}</th>
                    <th className="px-3 py-3 text-right">{t('Avg cost', 'ថ្លៃដើមមធ្យម')}</th>
                    <th className="px-3 py-3 text-right">{t('Value', 'តម្លៃ')}</th>
                    <th className="px-3 py-3 text-right">{t('Lasts', 'គ្រប់')}</th>
                    <th className="px-3 py-3">{t('Status', 'ស្ថានភាព')}</th>
                    <th className="px-4 py-3 text-right">{t('Actions', 'សកម្មភាព')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {filteredProducts.map((p) => {
                    const st = STATUS_BADGE[p.stockStatus];
                    const here = selectedWarehouse ? whQty(p, selectedWarehouse) : p.onHand;
                    return (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-bold text-on-surface">{pname(p)}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-outline">
                            {p.shortCode && <span className="rounded bg-slate-900 px-1 font-code-mono font-bold text-white">{p.shortCode}</span>}
                            <span className="font-code-mono font-semibold">{p.sku}</span>
                            {p.barcode && <span className="font-code-mono">· {p.barcode}</span>}
                            <button type="button" onClick={() => setParam({ cat: p.category })} className="hover:text-primary hover:underline">
                              · {p.category === 'Uncategorized' ? t('No category', 'គ្មានប្រភេទ') : p.category}
                            </button>
                            {p.supplierName && (
                              <button type="button" onClick={() => setParam({ sup: p.supplierName!.trim() })} className="hover:text-primary hover:underline">
                                · {p.supplierName}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1">
                            {p.warehouseBalances.map((wb) => (
                              <span key={wb.warehouse} className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold', wb.warehouse === selectedWarehouse ? 'bg-indigo-100 text-indigo-800' : 'bg-slate-100 text-slate-700')}>
                                {wb.warehouse}: <b className="font-code-mono">{wb.qty}</b>
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-code-mono font-bold text-on-surface">
                          {p.trackInventory ? fmtInt(here) : '∞'} <span className="font-sans text-[10px] font-normal text-outline">{p.unit}</span>
                        </td>
                        <td className="px-3 py-3 text-right font-code-mono text-amber-700">{p.reserved > 0 ? fmtInt(p.reserved) : '0'}</td>
                        <td className={cx('px-3 py-3 text-right font-code-mono font-black', p.available <= 0 && p.trackInventory ? 'text-rose-700' : 'text-indigo-700')}>{p.trackInventory ? fmtInt(p.available) : '∞'}</td>
                        <td className="px-3 py-3 text-right font-code-mono text-outline">{p.unitCost !== null ? `$${p.unitCost.toFixed(2)}` : <span className="text-amber-600">{t('Missing', 'ខ្វះ')}</span>}</td>
                        <td className="px-3 py-3 text-right font-code-mono font-semibold text-emerald-700">${p.stockValue.toLocaleString()}</td>
                        <td className="px-3 py-3 text-right font-code-mono text-[11px] text-outline" title={p.avgDailySales > 0 ? t(`${p.avgDailySales} a day (30-day average)`, `${p.avgDailySales} ក្នុងមួយថ្ងៃ (មធ្យម ៣០ថ្ងៃ)`) : t('No sales in the last 30 days', 'គ្មានការលក់ ៣០ថ្ងៃចុងក្រោយ')}>
                          {p.daysOfCover !== null ? `${p.daysOfCover} ${t('days', 'ថ្ងៃ')}` : '—'}
                        </td>
                        <td className="px-3 py-3">
                          <span className={cx('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold', st.cls)}>{km ? st.km : st.en}</span>
                          {p.trackInventory && (
                            <div className="mt-0.5 text-[10px] text-outline">
                              {t('Reorder at', 'បញ្ជាទិញពេល')} ≤ {p.reorderLevel}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openMovementModal({ product: p, type: 'RECEIPT' })}
                              title={t('Receive stock', 'ទទួលស្តុកចូល')}
                              className="inline-flex h-7 items-center gap-1 rounded-full bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-700 transition hover:bg-emerald-100"
                            >
                              <Icon name="add_box" className="text-[14px]" /> {t('Receive', 'ទទួល')}
                            </button>
                            <button
                              type="button"
                              onClick={() => openMovementModal({ product: p, type: 'DAMAGED', qty: 1 })}
                              title={t('Adjust / damage', 'កែតម្រូវ / ខូចខាត')}
                              aria-label={t('Adjust / damage', 'កែតម្រូវ / ខូចខាត')}
                              className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-slate-600 transition hover:bg-rose-50 hover:text-rose-700"
                            >
                              <Icon name="tune" className="text-[15px]" />
                            </button>
                            <button
                              type="button"
                              onClick={() => navigate(`/app/stock/transfers?new=1&product=${p.id}`)}
                              title={t('Move to another warehouse', 'ផ្ទេរទៅឃ្លាំងផ្សេង')}
                              aria-label={t('Move to another warehouse', 'ផ្ទេរទៅឃ្លាំងផ្សេង')}
                              className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-slate-600 transition hover:bg-teal-50 hover:text-teal-700"
                            >
                              <Icon name="swap_horiz" className="text-[15px]" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setLedgerSearch(p.sku);
                                setSubTab('ledger');
                              }}
                              title={t('Movement history', 'ប្រវត្តិចលនាស្តុក')}
                              aria-label={t('Movement history', 'ប្រវត្តិចលនាស្តុក')}
                              className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-slate-600 transition hover:bg-sky-50 hover:text-sky-700"
                            >
                              <Icon name="history" className="text-[15px]" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openPolicyModal(p)}
                              title={t('Reorder level and stock rules', 'កម្រិតបញ្ជាទិញ និងច្បាប់ស្តុក')}
                              aria-label={t('Reorder level and stock rules', 'កម្រិតបញ្ជាទិញ និងច្បាប់ស្តុក')}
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

      {/* TAB 2: NEED TO REORDER */}
      {subTab === 'reorder' && (
        <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/15 p-4">
            <div>
              <h3 className="text-sm font-bold text-on-surface">{t('Products to reorder', 'ផលិតផលត្រូវបញ្ជាទិញ')}</h3>
              <p className="text-xs text-outline">{t('The suggested quantity covers about 14 days of sales, or twice the reorder level.', 'ចំនួនណែនាំគ្រប់លក់ប្រហែល ១៤ថ្ងៃ ឬពីរដងនៃកម្រិតបញ្ជាទិញ។')}</p>
            </div>
            {lowItems.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => setReorderPick(pickedLow.length === lowItems.length ? {} : Object.fromEntries(lowItems.map((p) => [p.id, true])))} className={btnSecondary}>
                  <Icon name={pickedLow.length === lowItems.length ? 'deselect' : 'select_all'} className="text-[16px]" />
                  {pickedLow.length === lowItems.length ? t('Clear selection', 'ដកការជ្រើស') : t('Select all', 'ជ្រើសទាំងអស់')}
                </button>
                <button type="button" disabled={!pickedLow.length} onClick={() => openPoModal(pickedLow)} className={btnPrimary}>
                  <Icon name="shopping_cart" className="text-[16px]" /> {t('Make purchase order', 'បង្កើតបញ្ជាទិញ')} {pickedLow.length ? `(${pickedLow.length})` : ''}
                </button>
              </div>
            )}
          </div>
          {lowItems.length === 0 ? (
            <div className="p-8">
              <EmptyState icon="check_circle" title={t('Stock levels are healthy', 'កម្រិតស្តុកល្អ')} description={t('No tracked product is at or below its reorder level.', 'គ្មានផលិតផលណាទាបជាងកម្រិតបញ្ជាទិញទេ។')} />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="w-10 px-4 py-3" />
                    <th className="px-2 py-3">{t('Product', 'ផលិតផល')}</th>
                    <th className="px-3 py-3">{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}</th>
                    <th className="px-3 py-3 text-right">{t('Free to sell', 'អាចលក់')}</th>
                    <th className="px-3 py-3 text-right">{t('Reorder at', 'បញ្ជាទិញពេល')}</th>
                    <th className="px-3 py-3 text-right">{t('Sold (30 days)', 'លក់ (៣០ថ្ងៃ)')}</th>
                    <th className="px-3 py-3 text-right">{t('Lasts', 'គ្រប់')}</th>
                    <th className="px-3 py-3 text-right">{t('Suggested', 'ណែនាំ')}</th>
                    <th className="px-3 py-3 text-right">{t('Est. cost', 'ថ្លៃប៉ាន់')}</th>
                    <th className="px-4 py-3 text-right">{t('Action', 'សកម្មភាព')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {lowItems.map((p) => {
                    const estCost = p.unitCost !== null ? Math.round(p.suggestedReorderQty * p.unitCost * 100) / 100 : null;
                    return (
                      <tr key={p.id} className={cx('hover:bg-amber-50/30', reorderPick[p.id] && 'bg-blue-50/50')}>
                        <td className="px-4 py-3">
                          <input type="checkbox" checked={!!reorderPick[p.id]} onChange={(e) => setReorderPick((cur) => ({ ...cur, [p.id]: e.target.checked }))} aria-label={t(`Select ${p.name}`, `ជ្រើស ${p.name}`)} className="h-4 w-4 rounded" />
                        </td>
                        <td className="px-2 py-3">
                          <div className="font-bold text-on-surface">{pname(p)}</div>
                          <div className="font-code-mono text-[10px] text-outline">
                            {p.sku} · {p.warehouse}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-[11px] text-slate-600">{p.supplierName || <span className="text-amber-600">{t('Not set', 'មិនទាន់កំណត់')}</span>}</td>
                        <td className={cx('px-3 py-3 text-right font-code-mono font-black', p.available <= 0 ? 'text-rose-700' : 'text-amber-700')}>{fmtInt(p.available)}</td>
                        <td className="px-3 py-3 text-right font-code-mono text-outline">{fmtInt(p.reorderLevel)}</td>
                        <td className="px-3 py-3 text-right font-code-mono text-outline">
                          {p.sold30d} <span className="text-[10px]">({p.avgDailySales}/{t('day', 'ថ្ងៃ')})</span>
                        </td>
                        <td className="px-3 py-3 text-right font-code-mono font-bold text-rose-700">{p.daysOfCover !== null ? `${p.daysOfCover} ${t('days', 'ថ្ងៃ')}` : '—'}</td>
                        <td className="px-3 py-3 text-right font-code-mono font-black text-indigo-700">+{fmtInt(p.suggestedReorderQty)}</td>
                        <td className="px-3 py-3 text-right font-code-mono text-outline">{estCost !== null ? `$${estCost.toLocaleString()}` : '—'}</td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button type="button" onClick={() => openPoModal([p])} className="inline-flex h-8 items-center gap-1 rounded-full bg-blue-600 px-3 text-[11px] font-bold text-white shadow-sm hover:bg-blue-700">
                              <Icon name="shopping_cart" className="text-[14px]" /> {t('Order', 'បញ្ជាទិញ')}
                            </button>
                            <button
                              type="button"
                              onClick={() => openMovementModal({ product: p, type: 'RECEIPT', qty: p.suggestedReorderQty, reason: 'Low-stock reorder receipt' })}
                              className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-600 px-3 text-[11px] font-bold text-white shadow-sm hover:bg-emerald-700"
                            >
                              <Icon name="add_box" className="text-[14px]" /> {t('Receive', 'ទទួល')} +{p.suggestedReorderQty}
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

      {/* TAB 3: COUNT STOCK */}
      {subTab === 'stocktake' && (
        <div className="space-y-4">
          <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-on-surface">
                  <Icon name="fact_check" className="text-[18px] text-primary" /> {t('Count stock on the shelf', 'រាប់ស្តុកលើធ្នើ')}
                </h3>
                <p className="mt-0.5 text-xs text-outline">
                  {t('Pick the warehouse, type what you counted, then post. Only the differences are saved, as adjustments in the books.', 'ជ្រើសឃ្លាំង វាយចំនួនដែលបានរាប់ រួចកត់ត្រា។ មានតែភាពខុសគ្នាប៉ុណ្ណោះត្រូវរក្សាទុក ជាការកែតម្រូវក្នុងបញ្ជី។')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={countWarehouse}
                  onChange={(e) => {
                    setStWarehouse(e.target.value);
                    setStCounts({});
                  }}
                  className={selectCls}
                  aria-label={t('Warehouse to count', 'ឃ្លាំងត្រូវរាប់')}
                >
                  {warehouseNames.map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
                <input value={stNotes} onChange={(e) => setStNotes(e.target.value)} placeholder={t('Note (e.g. month-end count)', 'កំណត់ចំណាំ (ឧ. រាប់ចុងខែ)')} className="h-10 w-56 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs" />
                <button type="button" disabled={stocktakePreview.changedCount === 0 || stocktakeMut.isPending} onClick={() => stocktakeMut.mutate(stocktakePreview.payload)} className={btnPrimary}>
                  <Icon name="check_circle" className="text-[16px]" /> {t(`Post ${stocktakePreview.changedCount} difference(s)`, `កត់ត្រា ${stocktakePreview.changedCount} ភាពខុសគ្នា`)}
                </button>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[17px] text-outline" />
                <input value={stSearch} onChange={(e) => setStSearch(e.target.value)} placeholder={t('Find a product to count…', 'ស្វែងរកផលិតផលត្រូវរាប់…')} className="h-9 w-full rounded-full border border-slate-200 bg-slate-50 pl-9 pr-3 text-xs focus:bg-white focus:outline-none" />
              </div>
              <select value={stCat} onChange={(e) => setStCat(e.target.value)} className="h-9 rounded-full border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700">
                <option value="">{t('All categories', 'ប្រភេទទាំងអស់')}</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c === 'Uncategorized' ? t('No category', 'គ្មានប្រភេទ') : c}
                  </option>
                ))}
              </select>
              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <input type="checkbox" checked={stOnlyDiff} onChange={(e) => setStOnlyDiff(e.target.checked)} className="rounded" /> {t('Only show differences', 'បង្ហាញតែភាពខុសគ្នា')}
              </label>
              <span className="text-[11px] text-outline">
                {t('Counted', 'បានរាប់')} {stocktakePreview.countedCount} / {stocktakeRows.length}
              </span>
              {stocktakePreview.countedCount > 0 && (
                <button type="button" onClick={() => setStCounts({})} className="text-[11px] font-bold text-rose-600 hover:underline">
                  {t('Clear counts', 'លុបចំនួនដែលបានវាយ')}
                </button>
              )}
            </div>

            {stocktakePreview.changedCount > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-4 rounded-2xl bg-indigo-50/70 px-4 py-2.5 text-xs ring-1 ring-indigo-200/70">
                <span className="font-bold text-indigo-900">{t(`${stocktakePreview.changedCount} product(s) differ`, `${stocktakePreview.changedCount} ផលិតផលខុសគ្នា`)}</span>
                <span className={cx('font-code-mono font-bold', stocktakePreview.netUnitDelta >= 0 ? 'text-emerald-700' : 'text-rose-700')}>
                  {t('Units', 'ចំនួន')}: {stocktakePreview.netUnitDelta >= 0 ? `+${stocktakePreview.netUnitDelta}` : stocktakePreview.netUnitDelta}
                </span>
                <span className={cx('font-code-mono font-bold', stocktakePreview.netValueImpact >= 0 ? 'text-emerald-700' : 'text-rose-700')}>
                  {t('Value', 'តម្លៃ')}: {stocktakePreview.netValueImpact >= 0 ? `+$${stocktakePreview.netValueImpact.toFixed(2)}` : `-$${Math.abs(stocktakePreview.netValueImpact).toFixed(2)}`}
                </span>
              </div>
            )}
          </div>

          <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
            <div className="max-h-[65vh] overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-outline-variant/15 bg-slate-50 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">{t('Product', 'ផលិតផល')}</th>
                    <th className="px-3 py-3 text-right">{t('System says', 'ក្នុងប្រព័ន្ធ')}</th>
                    <th className="px-3 py-3 text-right">{t('You counted', 'អ្នករាប់បាន')}</th>
                    <th className="px-3 py-3 text-right">{t('Difference', 'ខុសគ្នា')}</th>
                    <th className="px-4 py-3 text-right">{t('Value', 'តម្លៃ')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {stocktakeShown.length === 0 && (
                    <tr>
                      <td colSpan={5} className="p-8 text-center text-outline">
                        {t('Nothing matches.', 'រកមិនឃើញ។')}
                      </td>
                    </tr>
                  )}
                  {stocktakeShown.map(({ p, system, raw, delta, value }) => (
                    <tr key={p.id} className={cx(delta !== 0 && 'bg-amber-50/40')}>
                      <td className="px-4 py-2.5">
                        <div className="font-bold text-on-surface">{pname(p)}</div>
                        <div className="font-code-mono text-[10px] text-outline">
                          {p.shortCode ? `${p.shortCode} · ` : ''}
                          {p.sku} · {t('Avg cost', 'ថ្លៃដើមមធ្យម')}: {p.unitCost !== null ? `$${p.unitCost.toFixed(2)}` : '—'}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-code-mono font-bold text-slate-700">
                        {fmtInt(system)} <span className="font-sans text-[10px] font-normal text-outline">{p.unit}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <input
                          type="number"
                          min={0}
                          inputMode="numeric"
                          value={raw}
                          placeholder={String(system)}
                          aria-label={t(`Counted ${p.name}`, `បានរាប់ ${p.name}`)}
                          onChange={(e) => setStCounts((cur) => ({ ...cur, [p.id]: e.target.value }))}
                          className="h-9 w-24 rounded-lg border border-slate-200 bg-white px-2.5 text-right font-code-mono text-sm font-bold focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15"
                        />
                      </td>
                      <td className={cx('px-3 py-2.5 text-right font-code-mono font-black', delta > 0 ? 'text-emerald-700' : delta < 0 ? 'text-rose-700' : 'text-slate-400')}>{delta === 0 ? '0' : delta > 0 ? `+${delta}` : delta}</td>
                      <td className={cx('px-4 py-2.5 text-right font-code-mono font-semibold', value > 0 ? 'text-emerald-700' : value < 0 ? 'text-rose-700' : 'text-slate-400')}>
                        {value === 0 ? '—' : value > 0 ? `+$${value.toFixed(2)}` : `-$${Math.abs(value).toFixed(2)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: MOVEMENT HISTORY */}
      {subTab === 'ledger' && (
        <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/15 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-outline" />
                <input value={ledgerSearch} onChange={(e) => setLedgerSearch(e.target.value)} placeholder={t('Search SKU, product or reason…', 'ស្វែងរក SKU ផលិតផល ឬមូលហេតុ…')} className="h-9 w-56 rounded-full border border-slate-200 bg-slate-50 pl-9 pr-3 text-xs focus:border-primary/50 focus:bg-white focus:outline-none" />
              </div>
              <select value={ledgerType} onChange={(e) => setLedgerType(e.target.value)} className="h-9 rounded-full border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700" aria-label={t('Movement type', 'ប្រភេទចលនា')}>
                <option value="">{t('All types', 'គ្រប់ប្រភេទ')}</option>
                {Object.entries(MOVEMENT_META).map(([k, m]) => (
                  <option key={k} value={k}>
                    {km ? m.km : m.en}
                  </option>
                ))}
              </select>
              <select value={selectedWarehouse} onChange={(e) => setSelectedWarehouse(e.target.value)} className="h-9 rounded-full border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700" aria-label={t('Warehouse', 'ឃ្លាំង')}>
                <option value="">{t('All warehouses', 'ឃ្លាំងទាំងអស់')}</option>
                {warehouseNames.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
              <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500">
                {t('From', 'ពី')}
                <input type="date" value={ledgerFrom} onChange={(e) => setLedgerFrom(e.target.value)} className="h-9 rounded-full border border-slate-200 bg-white px-2.5 text-xs" />
              </label>
              <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500">
                {t('To', 'ដល់')}
                <input type="date" value={ledgerTo} onChange={(e) => setLedgerTo(e.target.value)} className="h-9 rounded-full border border-slate-200 bg-white px-2.5 text-xs" />
              </label>
              {(ledgerSearch || ledgerType || ledgerFrom || ledgerTo || selectedWarehouse) && (
                <button
                  type="button"
                  onClick={() => {
                    setLedgerSearch('');
                    setLedgerType('');
                    setLedgerFrom('');
                    setLedgerTo('');
                    setSelectedWarehouse('');
                  }}
                  className="inline-flex h-9 items-center gap-1 rounded-full bg-slate-100 px-3 text-[11px] font-bold text-slate-700 hover:bg-slate-200"
                >
                  <Icon name="filter_alt_off" className="text-[14px]" /> {t('Clear', 'លុប')}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-outline">
                {(movementsQ.data?.items ?? []).length} {t('movements', 'ចលនា')}
              </span>
              <button type="button" onClick={exportLedgerCsv} className={btnSecondary}>
                <Icon name="download" className="text-[16px]" /> {t('Export', 'នាំចេញ')}
              </button>
            </div>
          </div>
          <div className="max-h-[70vh] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-outline-variant/15 bg-slate-50 uppercase text-outline">
                <tr>
                  <th className="px-4 py-3">{t('Product & warehouse', 'ផលិតផល និងឃ្លាំង')}</th>
                  <th className="px-3 py-3">{t('Type', 'ប្រភេទ')}</th>
                  <th className="px-3 py-3 text-right">{t('Change', 'ប្រែប្រួល')}</th>
                  <th className="px-3 py-3 text-right">{t('Balance', 'សមតុល្យ')}</th>
                  <th className="px-3 py-3 text-right">{t('Value', 'តម្លៃ')}</th>
                  <th className="px-3 py-3">{t('By', 'ដោយ')}</th>
                  <th className="px-4 py-3">{t('Date', 'កាលបរិច្ឆេទ')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/10">
                {movementsQ.isLoading && (
                  <tr>
                    <td colSpan={7} className="p-6">
                      <Skeleton className="h-24 rounded-2xl" />
                    </td>
                  </tr>
                )}
                {(movementsQ.data?.items ?? []).map((mv) => {
                  const meta = MOVEMENT_META[mv.movementType] ?? { en: mv.movementType, km: mv.movementType, icon: 'sync_alt', cls: 'bg-slate-100 text-slate-700' };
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
                          <Icon name={meta.icon} className="text-[12px]" /> {km ? meta.km : meta.en}
                        </span>
                      </td>
                      <td className={cx('px-3 py-3 text-right font-code-mono font-bold', mv.movementType === 'TRANSFER' ? 'text-teal-700' : mv.quantityDelta > 0 ? 'text-emerald-700' : 'text-rose-700')}>
                        {mv.movementType === 'TRANSFER' ? `⇄ ${Math.abs(mv.quantityDelta)}` : mv.quantityDelta > 0 ? `+${mv.quantityDelta}` : mv.quantityDelta}
                      </td>
                      <td className="px-3 py-3 text-right font-code-mono">{fmtInt(mv.balanceAfter)}</td>
                      <td className="px-3 py-3 text-right font-code-mono text-outline">{mv.totalCost ? `$${mv.totalCost.toFixed(2)}` : '—'}</td>
                      <td className="px-3 py-3 text-[11px] text-outline">{mv.createdByName || t('System', 'ប្រព័ន្ធ')}</td>
                      <td className="px-4 py-3 font-code-mono text-outline">{fmtDateTime(mv.createdAt)}</td>
                    </tr>
                  );
                })}
                {!movementsQ.isLoading && (movementsQ.data?.items ?? []).length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-outline">
                      {t('No stock movements match these filters.', 'គ្មានចលនាស្តុកត្រូវនឹងតម្រងនេះ។')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL: RECORD A STOCK MOVEMENT */}
      <Modal open={moveOpen} onClose={() => setMoveOpen(false)} title={mvType === 'RECEIPT' ? t('Receive stock', 'ទទួលស្តុកចូល') : t('Adjust stock', 'កែតម្រូវស្តុក')}>
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            if (mvProductId) moveMut.mutate();
          }}
        >
          <label className="block">
            <span className="mb-1 block font-semibold text-slate-600">{t('Product', 'ផលិតផល')}</span>
            <select required value={mvProductId} onChange={(e) => setMvProductId(e.target.value)} className={fieldCls}>
              <option value="">{t('Choose a product…', 'ជ្រើសផលិតផល…')}</option>
              {products
                .filter((p) => p.trackInventory)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.shortCode ? `${p.shortCode} · ` : ''}
                    {p.name} — {p.sku} ({p.onHand} {p.unit}
                    {p.reserved ? `, ${p.reserved} ${t('held', 'កក់')}` : ''})
                  </option>
                ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
            {(
              [
                ['RECEIPT', t('Received', 'ទទួលចូល'), 'add_box'],
                ['RETURN', t('Customer return', 'អតិថិជនប្រគល់'), 'assignment_return'],
                ['SUPPLIER_RETURN', t('Back to supplier', 'ប្រគល់អ្នកផ្គត់ផ្គង់'), 'local_shipping'],
                ['DAMAGED', t('Damaged / lost', 'ខូច / បាត់'), 'broken_image'],
                ['ADJUSTMENT', t('Correct (+/−)', 'កែ (+/−)'), 'tune'],
              ] as const
            ).map(([k, label, icon]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setMvType(k);
                  if (k === 'ADJUSTMENT' && Number(mvQty) > 0) setMvQty(String(-Math.abs(Number(mvQty))));
                  if (k !== 'ADJUSTMENT' && Number(mvQty) < 0) setMvQty(String(Math.abs(Number(mvQty))));
                }}
                className={cx('flex h-14 flex-col items-center justify-center gap-0.5 rounded-xl border text-[10.5px] font-bold', mvType === k ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/30' : 'border-slate-200 text-slate-600 hover:bg-slate-50')}
              >
                <Icon name={icon} className="text-[18px]" />
                {label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">
                {t('Quantity', 'ចំនួន')} {mvType === 'ADJUSTMENT' ? t('(− to take away)', '(− ដើម្បីដក)') : ''}
              </span>
              <input required type="number" value={mvQty} onChange={(e) => setMvQty(e.target.value)} className={cx(fieldCls, 'font-code-mono')} />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">{t('Unit cost ($)', 'ថ្លៃដើមមួយឯកតា ($)')}</span>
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
          <label className="block">
            <span className="mb-1 block font-semibold text-slate-600">{t('Warehouse', 'ឃ្លាំង')}</span>
            <select value={mvWarehouse} onChange={(e) => setMvWarehouse(e.target.value)} className={fieldCls}>
              {[...new Set([...warehouseNames, mvWarehouse])].map((w) => (
                <option key={w} value={w}>
                  {w}
                  {selectedMoveProduct ? ` (${whQty(selectedMoveProduct, w)} ${selectedMoveProduct.unit})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block font-semibold text-slate-600">
              {mvType === 'RECEIPT' ? t('Supplier invoice no. / note', 'លេខវិក្កយបត្រអ្នកផ្គត់ផ្គង់ / កំណត់ចំណាំ') : moveNeedsReason ? t('Reason (needed)', 'មូលហេតុ (ត្រូវការ)') : t('Note', 'កំណត់ចំណាំ')}
            </span>
            <input
              value={mvReason}
              required={moveNeedsReason}
              onChange={(e) => setMvReason(e.target.value)}
              placeholder={mvType === 'RECEIPT' ? t('e.g. INV-2041 from ABC Trading', 'ឧ. INV-2041 ពី ABC Trading') : t('e.g. broken in delivery', 'ឧ. បែកពេលដឹក')}
              className={fieldCls}
            />
          </label>
          {mvType === 'RECEIPT' && (
            <p className="rounded-xl bg-sky-50 p-2.5 text-[11px] text-sky-900">
              <Icon name="info" className="mr-1 align-[-3px] text-[14px]" />
              {t('Buying from a supplier you will pay later? Use Vendors → Purchase orders → Receive, so the bill is matched too.', 'ទិញពីអ្នកផ្គត់ផ្គង់ ហើយបង់ពេលក្រោយ? ប្រើ Vendors → បញ្ជាទិញ → ទទួល ដើម្បីផ្គូផ្គងវិក្កយបត្រផង។')}{' '}
              <Link to="/app/vendors/orders" className="font-bold underline">
                {t('Open purchase orders', 'បើកបញ្ជាទិញ')}
              </Link>
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setMoveOpen(false)} className={btnSecondary}>
              <Icon name="close" className="text-[15px]" /> {t('Cancel', 'បោះបង់')}
            </button>
            <button type="submit" disabled={!mvProductId || moveMut.isPending || (moveNeedsReason && !mvReason.trim()) || !Number(mvQty)} className={btnPrimary}>
              <Icon name="check" className="text-[15px]" /> {t('Save', 'រក្សាទុក')}
            </button>
          </div>
        </form>
      </Modal>

      {/* MODAL: STOCK RULES */}
      <Modal open={Boolean(policyProduct)} onClose={() => setPolicyProduct(null)} title={policyProduct ? `${t('Stock rules', 'ច្បាប់ស្តុក')} — ${pname(policyProduct)}` : t('Stock rules', 'ច្បាប់ស្តុក')}>
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            policyMut.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">{t('Reorder when stock is at', 'បញ្ជាទិញពេលស្តុកនៅ')}</span>
              <input type="number" min={0} value={polReorder} onChange={(e) => setPolReorder(e.target.value)} className={cx(fieldCls, 'font-code-mono')} />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">{t('Warn me at (low stock)', 'ជូនដំណឹងពេល (ស្តុកទាប)')}</span>
              <input type="number" min={0} value={polLow} onChange={(e) => setPolLow(e.target.value)} className={cx(fieldCls, 'font-code-mono')} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">{t('Default warehouse', 'ឃ្លាំងលំនាំដើម')}</span>
              <select value={polWh} onChange={(e) => setPolWh(e.target.value)} className={fieldCls}>
                {[...new Set([...warehouseNames, polWh])].map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">{t('Cost price ($)', 'ថ្លៃដើម ($)')}</span>
              <input type="number" step="any" min={0} value={polCost} onChange={(e) => setPolCost(e.target.value)} className={cx(fieldCls, 'font-code-mono')} />
            </label>
          </div>
          <label className="flex items-center gap-2 pt-1 font-semibold text-slate-700">
            <input type="checkbox" checked={polNeg} onChange={(e) => setPolNeg(e.target.checked)} className="rounded" />
            {t('Allow selling below zero (back-orders)', 'អនុញ្ញាតលក់ពេលស្តុកអស់ (បញ្ជាទុកមុន)')}
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setPolicyProduct(null)} className={btnSecondary}>
              <Icon name="close" className="text-[15px]" /> {t('Cancel', 'បោះបង់')}
            </button>
            <button type="submit" disabled={policyMut.isPending} className={btnPrimary}>
              <Icon name="save" className="text-[15px]" /> {t('Save', 'រក្សាទុក')}
            </button>
          </div>
        </form>
      </Modal>

      {/* MODAL: PURCHASE ORDERS FROM THE REORDER LIST */}
      <Modal open={Boolean(poGroups)} onClose={() => setPoGroups(null)} title={t('Make purchase orders', 'បង្កើតបញ្ជាទិញ')}>
        {poGroups && (
          <div className="space-y-3 text-xs">
            <p className="text-slate-500">{t('One purchase order per supplier. Check the quantities and prices, then make them. You receive the goods later from Vendors → Purchase orders.', 'មួយបញ្ជាទិញសម្រាប់អ្នកផ្គត់ផ្គង់ម្នាក់។ ពិនិត្យចំនួន និងតម្លៃ រួចបង្កើត។ ទទួលទំនិញពេលក្រោយក្នុង Vendors → បញ្ជាទិញ។')}</p>
            <datalist id="stock-po-vendors">
              {(vendorsQ.data?.items ?? []).map((v) => (
                <option key={v.id} value={v.companyName} />
              ))}
            </datalist>
            {poGroups.map((g, gi) => (
              <div key={g.key} className="space-y-2 rounded-2xl border border-slate-200 p-3">
                <label className="block">
                  <span className="mb-1 block font-semibold text-slate-600">{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}</span>
                  <input
                    list="stock-po-vendors"
                    value={g.vendorName}
                    onChange={(e) => setPoGroups((cur) => cur!.map((x, i) => (i === gi ? { ...x, vendorName: e.target.value } : x)))}
                    placeholder={t('Type or choose a supplier', 'វាយ ឬជ្រើសអ្នកផ្គត់ផ្គង់')}
                    className={cx(fieldCls, !g.vendorName.trim() && 'border-amber-400 bg-amber-50')}
                  />
                </label>
                <table className="w-full">
                  <thead className="text-[10px] uppercase text-outline">
                    <tr>
                      <th className="py-1 text-left">{t('Product', 'ផលិតផល')}</th>
                      <th className="w-24 py-1 text-right">{t('Qty', 'ចំនួន')}</th>
                      <th className="w-28 py-1 text-right">{t('Unit price $', 'តម្លៃឯកតា $')}</th>
                      <th className="w-8" />
                    </tr>
                  </thead>
                  <tbody>
                    {g.lines.map((l, li) => {
                      const set = (patch: Partial<PoGroup['lines'][number]>) => setPoGroups((cur) => cur!.map((x, i) => (i === gi ? { ...x, lines: x.lines.map((y, j) => (j === li ? { ...y, ...patch } : y)) } : x)));
                      return (
                        <tr key={l.productId}>
                          <td className="py-1 pr-2">
                            <div className="font-semibold text-slate-800">{l.name}</div>
                            <div className="font-code-mono text-[10px] text-outline">{l.sku}</div>
                          </td>
                          <td className="py-1">
                            <input type="number" min={1} value={l.qty} onChange={(e) => set({ qty: e.target.value })} className={cx(fieldCls, 'text-right font-code-mono')} />
                          </td>
                          <td className="py-1 pl-1.5">
                            <input type="number" min={0} step="any" value={l.unitCost} onChange={(e) => set({ unitCost: e.target.value })} className={cx(fieldCls, 'text-right font-code-mono')} />
                          </td>
                          <td className="py-1 text-right">
                            <button
                              type="button"
                              onClick={() => setPoGroups((cur) => cur!.map((x, i) => (i === gi ? { ...x, lines: x.lines.filter((_, j) => j !== li) } : x)).filter((x) => x.lines.length))}
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-rose-500 hover:bg-rose-50"
                              aria-label={t('Remove', 'លុប')}
                            >
                              <Icon name="close" className="text-[16px]" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="text-right font-code-mono text-[12px] font-bold text-slate-800">
                  {t('Total', 'សរុប')}: ${g.lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unitCost) || 0), 0).toFixed(2)}
                </div>
              </div>
            ))}
            <div className="flex items-center justify-between gap-2 pt-1">
              <Link to="/app/vendors/orders" className="text-[11px] font-bold text-primary hover:underline">
                {t('See all purchase orders', 'មើលបញ្ជាទិញទាំងអស់')} →
              </Link>
              <div className="flex gap-2">
                <button type="button" onClick={() => setPoGroups(null)} className={btnSecondary}>
                  {t('Cancel', 'បោះបង់')}
                </button>
                <button type="button" disabled={poMut.isPending || !poGroups.length || poGroups.some((g) => !g.vendorName.trim())} onClick={() => poMut.mutate(poGroups)} className={btnPrimary}>
                  <Icon name="shopping_cart" className="text-[16px]" /> {t(`Make ${poGroups.length} purchase order(s)`, `បង្កើត ${poGroups.length} បញ្ជាទិញ`)}
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
