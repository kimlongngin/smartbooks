import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores';
import {
  STOCK_STATUS_META,
  WAREHOUSE_TYPE_LABEL,
  btnPrimary,
  btnSecondary,
  cardCls,
  Field,
  fieldCls,
  money,
  useCompanyRole,
  type MatrixRow,
  type ProductLite,
  type StockMatrix,
  type StockStatus,
  type Warehouse,
} from './stockShared';

export function useProducts() {
  const { company } = useCompanyRole();
  return useQuery({
    queryKey: ['stock', 'products', company?.id],
    queryFn: () => api<{ items: ProductLite[] }>('/commerce/products'),
    enabled: Boolean(company?.id),
    select: (d) => d.items.filter((p) => p.trackInventory && p.status !== 'ARCHIVED').sort((a, b) => a.name.localeCompare(b.name)),
    staleTime: 30_000,
  });
}

export function OverviewSection({ warehousesQ }: { warehousesQ: UseQueryResult<{ items: Warehouse[] }> }) {
  const { t, km } = useI18n();
  const { company, isManager, canWrite } = useCompanyRole();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [warehouseId, setWarehouseId] = useState('');
  const [status, setStatus] = useState<StockStatus | ''>('');
  const [q, setQ] = useState('');
  const [levels, setLevels] = useState<{ row: MatrixRow; warehouse: StockMatrix['warehouses'][number] } | null>(null);
  const action = params.get('action');
  const moveType = action === 'receive' ? 'RECEIPT' : action === 'adjust' ? 'ADJUSTMENT' : null;

  const matrixQ = useQuery({
    queryKey: ['stock', 'matrix', company?.id, status, q],
    queryFn: () => api<StockMatrix>('/commerce/inventory/stock-matrix', { query: { status: status || undefined, q: q || undefined } }),
    enabled: Boolean(company?.id),
  });

  const whs = warehousesQ.data?.items ?? [];
  const columns = useMemo(() => (matrixQ.data?.warehouses ?? []).filter((w) => !warehouseId || w.id === warehouseId), [matrixQ.data, warehouseId]);
  const rows = useMemo(
    () => (matrixQ.data?.rows ?? []).filter((r) => !warehouseId || r.cells.some((c) => c.warehouseId === warehouseId)),
    [matrixQ.data, warehouseId],
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Warehouse cards */}
      {warehousesQ.isError ? (
        <ErrorState error={warehousesQ.error} onRetry={() => warehousesQ.refetch()} />
      ) : !warehousesQ.data ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32 rounded-2xl" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {whs.map((w) => {
            const active = warehouseId === w.id;
            return (
              <button
                key={w.id}
                type="button"
                onClick={() => setWarehouseId(active ? '' : w.id)}
                aria-pressed={active}
                className={cx(cardCls, 'p-4 text-left transition hover:border-blue-300', active && 'border-blue-500 ring-2 ring-blue-100')}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[15px] font-bold text-slate-900">{w.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {w.code} · {km ? WAREHOUSE_TYPE_LABEL[w.type].km : WAREHOUSE_TYPE_LABEL[w.type].en}
                      {w.branch ? ` · ${w.branch.name}` : ''}
                    </div>
                  </div>
                  <Icon name={w.type === 'MAIN' ? 'warehouse' : w.type === 'DAMAGED' ? 'broken_image' : 'store'} className="text-[22px] text-slate-400" />
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div>
                    <div className="text-lg font-bold text-slate-900">{fmtInt(w.stats.totalUnits)}</div>
                    <div className="text-[10px] uppercase text-slate-500">{t('Units', 'ឯកតា')}</div>
                  </div>
                  <div>
                    <div className="text-lg font-bold text-slate-900">{money(w.stats.valuation)}</div>
                    <div className="text-[10px] uppercase text-slate-500">{t('Value', 'តម្លៃ')}</div>
                  </div>
                  <div>
                    <div className={cx('text-lg font-bold', w.stats.lowStockCount + w.stats.outOfStockCount ? 'text-amber-600' : 'text-emerald-600')}>
                      {w.stats.lowStockCount + w.stats.outOfStockCount}
                    </div>
                    <div className="text-[10px] uppercase text-slate-500">{t('Low/out', 'ទាប/អស់')}</div>
                  </div>
                </div>
                {w.stats.incomingUnits > 0 && (
                  <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700">
                    <Icon name="local_shipping" className="text-[14px]" /> {fmtInt(w.stats.incomingUnits)} {t('incoming', 'កំពុងមក')}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Stock matrix */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">{t('Stock by warehouse', 'ស្តុកតាមឃ្លាំង')}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canWrite && (
              <>
                <button type="button" className={btnSecondary} onClick={() => setParams({ action: 'receive' })}>
                  <Icon name="add_box" className="text-[16px]" /> {t('Receive', 'ទទួល')}
                </button>
                <button type="button" className={btnSecondary} onClick={() => setParams({ action: 'adjust' })}>
                  <Icon name="tune" className="text-[16px]" /> {t('Adjust / Damage', 'កែតម្រូវ / ខូចខាត')}
                </button>
                <button type="button" className={btnPrimary} onClick={() => navigate('/app/stock/transfers?new=1')}>
                  <Icon name="local_shipping" className="text-[16px]" /> {t('Transfer', 'ផ្ទេរ')}
                </button>
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3 border-b border-slate-100 p-4">
          <div className="w-52">
            <Field label={t('Warehouse', 'ឃ្លាំង')}>
              <select className={fieldCls} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                <option value="">{t('All warehouses', 'ឃ្លាំងទាំងអស់')}</option>
                {whs.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="w-44">
            <Field label={t('Status', 'ស្ថានភាព')}>
              <select className={fieldCls} value={status} onChange={(e) => setStatus(e.target.value as StockStatus | '')}>
                <option value="">{t('Any status', 'គ្រប់ស្ថានភាព')}</option>
                {(Object.keys(STOCK_STATUS_META) as StockStatus[]).map((s) => (
                  <option key={s} value={s}>
                    {km ? STOCK_STATUS_META[s].km : STOCK_STATUS_META[s].en}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="min-w-[220px] flex-1">
            <Field label={t('Search', 'ស្វែងរក')}>
              <input className={fieldCls} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Product name, SKU or barcode', 'ឈ្មោះ SKU ឬបាកូដ')} />
            </Field>
          </div>
        </div>

        {matrixQ.isError ? (
          <div className="p-4">
            <ErrorState error={matrixQ.error} onRetry={() => matrixQ.refetch()} />
          </div>
        ) : !matrixQ.data ? (
          <div className="space-y-2 p-4">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-9" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <EmptyState icon="inventory_2" title={t('No stock matches these filters', 'គ្មានស្តុកត្រូវនឹងតម្រង')} description={t('Receive stock or add a product with opening stock to start.', 'ទទួលស្តុក ឬបន្ថែមផលិតផលដើម្បីចាប់ផ្តើម។')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2.5">{t('Product', 'ផលិតផល')}</th>
                  <th className="px-3 py-2.5 text-right">{t('Company total', 'សរុបក្រុមហ៊ុន')}</th>
                  {columns.map((w) => (
                    <th key={w.id} className="px-3 py-2.5 text-right">
                      {w.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.productId} className="border-t border-slate-100">
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-slate-900">{r.name}</div>
                      <div className="font-mono text-[11px] text-slate-500">{r.sku}</div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-700">
                      {fmtInt(r.companyOnHand)} <span className="text-[11px] font-normal text-slate-400">{r.unit}</span>
                    </td>
                    {columns.map((w) => {
                      const c = r.cells.find((x) => x.warehouseId === w.id);
                      if (!c) return <td key={w.id} className="px-3 py-2.5 text-right text-slate-300">—</td>;
                      const meta = STOCK_STATUS_META[c.status];
                      const content = (
                        <>
                          <span className={cx('rounded-md px-1.5 py-0.5 font-mono font-bold', meta.cls)} title={km ? meta.km : meta.en}>
                            {fmtInt(c.onHand)}
                          </span>
                          {c.incoming > 0 && <span className="ml-1 text-[11px] font-semibold text-violet-600" title={t('Incoming', 'កំពុងមក')}>+{c.incoming}</span>}
                          <div className="mt-0.5 text-[10px] text-slate-400">
                            {c.minQty !== null || c.maxQty !== null ? `${t('min', 'អប្ប')} ${c.minQty ?? '—'} · ${t('max', 'អតិ')} ${c.maxQty ?? '—'}` : ''}
                          </div>
                        </>
                      );
                      return (
                        <td key={w.id} className="px-3 py-2 text-right">
                          {isManager ? (
                            <button
                              type="button"
                              className="rounded-lg px-1 py-0.5 hover:bg-slate-100"
                              onClick={() => setLevels({ row: r, warehouse: w })}
                              aria-label={`${t('Set levels for', 'កំណត់កម្រិតសម្រាប់')} ${r.name} · ${w.name}`}
                            >
                              {content}
                            </button>
                          ) : (
                            content
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {matrixQ.data?.truncated && <p className="p-3 text-[12px] text-amber-700">{t('Showing the first 1,000 products — narrow the search to see more.', 'បង្ហាញ 1,000 ដំបូង — សូមស្វែងរកឱ្យចង្អៀតជាងនេះ។')}</p>}
          </div>
        )}
      </section>

      {moveType && <MovementModal type={moveType} warehouses={whs} defaultWarehouseId={warehouseId} onClose={() => setParams({})} />}
      {levels && <LevelsModal target={levels} onClose={() => setLevels(null)} />}
    </div>
  );
}

// ───────────────────────── Receive / Adjust ─────────────────────────

function MovementModal({ type, warehouses, defaultWarehouseId, onClose }: { type: 'RECEIPT' | 'ADJUSTMENT'; warehouses: Warehouse[]; defaultWarehouseId: string; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const productsQ = useProducts();
  const [kind, setKind] = useState<'RECEIPT' | 'RETURN' | 'ADJUSTMENT' | 'DAMAGED' | 'SUPPLIER_RETURN'>(type);
  const [productId, setProductId] = useState('');
  const [warehouseId, setWarehouseId] = useState(defaultWarehouseId || warehouses.find((w) => w.type === 'MAIN')?.id || warehouses[0]?.id || '');
  const [qty, setQty] = useState('');
  const [direction, setDirection] = useState<'in' | 'out'>('out');
  const [unitCost, setUnitCost] = useState('');
  const [reason, setReason] = useState('');
  const product = productsQ.data?.find((p) => p.id === productId);
  const warehouse = warehouses.find((w) => w.id === warehouseId);
  useEffect(() => {
    if (!productId && productsQ.data?.[0]) setProductId(productsQ.data[0].id);
  }, [productsQ.data, productId]);
  useEffect(() => {
    if (!warehouseId && warehouses.length) setWarehouseId(warehouses.find((w) => w.type === 'MAIN')?.id ?? warehouses[0].id);
  }, [warehouses, warehouseId]);

  const isInbound = kind === 'RECEIPT' || kind === 'RETURN';
  const reasonRequired = kind === 'ADJUSTMENT' || kind === 'DAMAGED' || kind === 'SUPPLIER_RETURN';
  const n = Math.trunc(Number(qty));

  const save = useMutation({
    mutationFn: () =>
      api('/commerce/inventory/movements', {
        method: 'POST',
        body: {
          productId,
          movementType: kind,
          quantityDelta: kind === 'ADJUSTMENT' && direction === 'out' ? -n : n,
          unitCost: unitCost === '' ? undefined : Number(unitCost),
          warehouse: warehouse?.name,
          reason: reason.trim() || undefined,
          idempotencyKey: `stock-ui:${kind}:${productId}:${Date.now()}`,
        },
      }),
    onSuccess: () => {
      toast.success(t('Stock updated', 'បានធ្វើបច្ចុប្បន្នភាពស្តុក'));
      qc.invalidateQueries({ queryKey: ['stock'] });
      qc.invalidateQueries({ queryKey: ['commerce'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const valid = productId && warehouse && n > 0 && (!reasonRequired || reason.trim().length >= 3);
  return (
    <Modal
      open
      onClose={onClose}
      title={type === 'RECEIPT' ? t('Receive stock', 'ទទួលស្តុកចូល') : t('Adjust / write off stock', 'កែតម្រូវ / កាត់ស្តុក')}
      footer={
        <>
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button type="button" className={btnPrimary} disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            <Icon name="check" className="text-[16px]" /> {save.isPending ? t('Saving…', 'កំពុងរក្សាទុក…') : t('Post movement', 'កត់ត្រា')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={t('What happened', 'ប្រភេទ')}>
          <select className={fieldCls} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {type === 'RECEIPT' ? (
              <>
                <option value="RECEIPT">{t('Purchase receipt (+), updates average cost', 'ទិញចូល (+) កែតម្លៃមធ្យម')}</option>
                <option value="RETURN">{t('Customer return (+)', 'អតិថិជនប្រគល់វិញ (+)')}</option>
              </>
            ) : (
              <>
                <option value="ADJUSTMENT">{t('Stock adjustment (+ or −)', 'កែតម្រូវស្តុក (+ ឬ −)')}</option>
                <option value="DAMAGED">{t('Damaged / shrinkage (−)', 'ខូចខាត / បាត់ (−)')}</option>
                <option value="SUPPLIER_RETURN">{t('Return to supplier (−)', 'ប្រគល់អ្នកផ្គត់ផ្គង់ (−)')}</option>
              </>
            )}
          </select>
        </Field>
        <Field label={t('Product', 'ផលិតផល')}>
          <select className={fieldCls} value={productId} onChange={(e) => setProductId(e.target.value)} disabled={!productsQ.data}>
            {(productsQ.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.sku} — {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('Warehouse', 'ឃ្លាំង')}>
          <select className={fieldCls} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Quantity', 'ចំនួន')}>
            <input className={fieldCls} type="number" min={1} step={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </Field>
          {kind === 'ADJUSTMENT' ? (
            <Field label={t('Direction', 'ទិស')}>
              <select className={fieldCls} value={direction} onChange={(e) => setDirection(e.target.value as 'in' | 'out')}>
                <option value="out">{t('Remove (−)', 'ដក (−)')}</option>
                <option value="in">{t('Add (+)', 'បន្ថែម (+)')}</option>
              </select>
            </Field>
          ) : isInbound ? (
            <Field label={t('Unit cost', 'តម្លៃឯកតា')}>
              <input className={fieldCls} type="number" min={0} step="any" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} placeholder={product?.purchaseCost != null ? String(product.purchaseCost) : '0.00'} />
            </Field>
          ) : (
            <div />
          )}
        </div>
        <Field
          label={reasonRequired ? t('Reason (required)', 'មូលហេតុ (ចាំបាច់)') : t('Reason / reference', 'មូលហេតុ / ឯកសារយោង')}
          hint={reasonRequired ? t('At least 3 characters. Outflows cannot exceed what this warehouse holds.', 'យ៉ាងតិច 3 តួ។ មិនអាចដកលើសស្តុកក្នុងឃ្លាំងនេះ។') : undefined}
        >
          <input className={fieldCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </Field>
      </div>
    </Modal>
  );
}

// ───────────────────────── Min / max levels ─────────────────────────

function LevelsModal({ target, onClose }: { target: { row: MatrixRow; warehouse: StockMatrix['warehouses'][number] }; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const cell = target.row.cells.find((c) => c.warehouseId === target.warehouse.id);
  const [min, setMin] = useState(cell?.minQty?.toString() ?? '');
  const [max, setMax] = useState(cell?.maxQty?.toString() ?? '');
  const save = useMutation({
    mutationFn: () =>
      api('/commerce/inventory/stock-levels', {
        method: 'PUT',
        body: { productId: target.row.productId, warehouseId: target.warehouse.id, minQty: min === '' ? null : Number(min), maxQty: max === '' ? null : Number(max) },
      }),
    onSuccess: () => {
      toast.success(t('Levels saved', 'បានរក្សាទុកកម្រិត'));
      qc.invalidateQueries({ queryKey: ['stock'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`${target.row.name} · ${target.warehouse.name}`}
      footer={
        <>
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button type="button" className={btnPrimary} disabled={save.isPending} onClick={() => save.mutate()}>
            {t('Save levels', 'រក្សាទុក')}
          </button>
        </>
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        {t('On hand here', 'ក្នុងឃ្លាំងនេះ')}: <b>{fmtInt(cell?.onHand ?? 0)}</b>.{' '}
        {t('Leave min empty to use the product’s low-stock alert level.', 'ទុកទទេដើម្បីប្រើកម្រិតព្រមានរបស់ផលិតផល។')}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('Minimum (low-stock alert)', 'អប្បបរមា (ព្រមាន)')}>
          <input className={fieldCls} type="number" min={0} value={min} onChange={(e) => setMin(e.target.value)} />
        </Field>
        <Field label={t('Maximum (overstock above)', 'អតិបរមា')}>
          <input className={fieldCls} type="number" min={0} value={max} onChange={(e) => setMax(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
