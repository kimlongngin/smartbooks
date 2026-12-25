import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { EmptyState, Icon, Skeleton } from '@/components/ui';
import { ProductFormModal, type EditableProduct } from '@/components/commerce/ProductFormModal';
import { api } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { money, useCompanyRole } from './stockShared';

interface ProductRow extends EditableProduct {
  lowStockThreshold: number;
  trackInventory: boolean;
  status: string;
}

type Filter = 'ALL' | 'NO_COST' | 'LOW' | 'OUT';

/** Stock Management → Products: add products and keep names, prices, cost prices, units and accounts up to date. */
export function ProductsSection() {
  const { t, km } = useI18n();
  const { company } = useCompanyRole();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('ALL');
  const [cat, setCat] = useState('');
  const [sup, setSup] = useState('');
  const [sort, setSort] = useState<'name' | 'stock_asc' | 'stock_desc' | 'price_desc' | 'new'>('name');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ProductRow | null>(null);

  const productsQ = useQuery({
    queryKey: ['commerce', 'products', company?.id, search],
    queryFn: () => api<{ items: ProductRow[] }>('/commerce/products', { query: { q: search || undefined } }),
    enabled: Boolean(company?.id),
  });
  const items = productsQ.data?.items ?? [];

  // ?new=1 opens an empty form; ?edit=<id> opens that product (links from Sales and the header menus)
  useEffect(() => {
    const editId = params.get('edit');
    if (params.get('new') === '1') {
      setEditing(null);
      setFormOpen(true);
    } else if (editId && items.length) {
      const p = items.find((i) => i.id === editId);
      if (p) {
        setEditing(p);
        setFormOpen(true);
      }
    } else return;
    const next = new URLSearchParams(params);
    next.delete('new');
    next.delete('edit');
    setParams(next, { replace: true });
  }, [params, items, setParams]);

  const categories = useMemo(() => [...new Set(items.map((p) => p.category?.name).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b)), [items]);
  const suppliers = useMemo(() => [...new Set(items.map((p) => p.supplierName?.trim()).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b)), [items]);
  // Category and supplier narrow the list first; the chips then count inside that.
  const narrowed = useMemo(
    () => items.filter((p) => (!cat || (cat === '__none__' ? !p.category : p.category?.name === cat)) && (!sup || (sup === '__none__' ? !p.supplierName?.trim() : p.supplierName?.trim() === sup))),
    [items, cat, sup],
  );
  const counts = useMemo(
    () => ({
      ALL: narrowed.length,
      NO_COST: narrowed.filter((p) => p.purchaseCost === null || p.purchaseCost <= 0).length,
      LOW: narrowed.filter((p) => p.trackInventory && p.stockQty > 0 && p.stockQty <= p.lowStockThreshold).length,
      OUT: narrowed.filter((p) => p.trackInventory && p.stockQty <= 0).length,
    }),
    [narrowed],
  );
  const sorters: Record<typeof sort, (a: ProductRow, b: ProductRow) => number> = {
    name: (a, b) => a.name.localeCompare(b.name),
    stock_asc: (a, b) => a.stockQty - b.stockQty,
    stock_desc: (a, b) => b.stockQty - a.stockQty,
    price_desc: (a, b) => b.sellingPrice - a.sellingPrice,
    new: () => 0,
  };
  const shown = [...narrowed].sort(sorters[sort]).filter((p) =>
    filter === 'NO_COST'
      ? p.purchaseCost === null || p.purchaseCost <= 0
      : filter === 'LOW'
        ? p.trackInventory && p.stockQty > 0 && p.stockQty <= p.lowStockThreshold
        : filter === 'OUT'
          ? p.trackInventory && p.stockQty <= 0
          : true,
  );

  const openNew = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const chips: { k: Filter; en: string; km: string; tone: string }[] = [
    { k: 'ALL', en: 'All products', km: 'ផលិតផលទាំងអស់', tone: '' },
    { k: 'NO_COST', en: 'Cost price missing', km: 'ខ្វះថ្លៃដើម', tone: 'text-rose-700' },
    { k: 'LOW', en: 'Low stock', km: 'ស្តុកទាប', tone: 'text-amber-700' },
    { k: 'OUT', en: 'Out of stock', km: 'អស់ស្តុក', tone: 'text-slate-700' },
  ];

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3">
        <div className="relative min-w-[220px] flex-1">
          <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('Search name, SKU or barcode…', 'ស្វែងរកឈ្មោះ SKU ឬបាកូដ…')}
            className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-3 text-[15px] focus:border-blue-400 focus:bg-white focus:outline-none"
          />
        </div>
        <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label={t('Category', 'ប្រភេទ')} className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-[14px] font-semibold text-slate-700">
          <option value="">{t('All categories', 'ប្រភេទទាំងអស់')}</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
          <option value="__none__">{t('No category', 'គ្មានប្រភេទ')}</option>
        </select>
        <select value={sup} onChange={(e) => setSup(e.target.value)} aria-label={t('Supplier', 'អ្នកផ្គត់ផ្គង់')} className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-[14px] font-semibold text-slate-700">
          <option value="">{t('All suppliers', 'អ្នកផ្គត់ផ្គង់ទាំងអស់')}</option>
          {suppliers.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
          <option value="__none__">{t('No supplier set', 'មិនទាន់កំណត់អ្នកផ្គត់ផ្គង់')}</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label={t('Sort', 'តម្រៀប')} className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-[14px] font-semibold text-slate-700">
          <option value="name">{t('Name A–Z', 'ឈ្មោះ')}</option>
          <option value="new">{t('Newest first', 'ថ្មីមុន')}</option>
          <option value="stock_asc">{t('Least stock first', 'ស្តុកតិចមុន')}</option>
          <option value="stock_desc">{t('Most stock first', 'ស្តុកច្រើនមុន')}</option>
          <option value="price_desc">{t('Highest price', 'តម្លៃខ្ពស់មុន')}</option>
        </select>
        {(cat || sup || filter !== 'ALL' || search || sort !== 'name') && (
          <button
            type="button"
            onClick={() => {
              setCat('');
              setSup('');
              setFilter('ALL');
              setSearch('');
              setSort('name');
            }}
            className="inline-flex h-11 items-center gap-1 rounded-xl bg-slate-100 px-3 text-[13px] font-semibold text-slate-700 hover:bg-slate-200"
          >
            <Icon name="filter_alt_off" className="text-[17px]" /> {t('Clear', 'លុប')}
          </button>
        )}
        <div className="flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <button
              key={c.k}
              type="button"
              onClick={() => setFilter(c.k)}
              className={cx(
                'inline-flex h-11 items-center gap-1.5 rounded-xl px-3.5 text-[14px] font-semibold transition-colors',
                filter === c.k ? 'bg-blue-600 text-white' : cx('bg-slate-50 hover:bg-slate-100', c.tone || 'text-slate-700'),
              )}
            >
              {km ? c.km : c.en}
              <span className={cx('rounded-md px-1.5 font-code-mono text-[12px]', filter === c.k ? 'bg-white/25' : 'bg-white')}>{counts[c.k]}</span>
            </button>
          ))}
        </div>
        <button type="button" onClick={openNew} className="inline-flex h-11 items-center gap-2 rounded-xl bg-emerald-600 px-5 text-[15px] font-semibold text-white hover:bg-emerald-700">
          <Icon name="add" className="text-[20px]" /> {t('Add product', 'បន្ថែមផលិតផល')}
        </button>
      </div>

      {productsQ.isPending ? (
        <Skeleton className="h-72 rounded-2xl" />
      ) : items.length === 0 && !search ? (
        <EmptyState
          icon="inventory_2"
          title={t('No products yet', 'មិនទាន់មានផលិតផល')}
          description={t('Add your first product with its selling price and cost price. Stock, sales and the books all use it.', 'បន្ថែមផលិតផលដំបូងជាមួយតម្លៃលក់ និងថ្លៃដើម។ ស្តុក ការលក់ និងបញ្ជីគណនេយ្យប្រើវា។')}
          action={
            <button type="button" onClick={openNew} className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700">
              <Icon name="add" className="text-[18px]" /> {t('Add product', 'បន្ថែមផលិតផល')}
            </button>
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full min-w-[960px] text-left text-[14px]">
            <thead className="bg-slate-50 text-[12px] font-bold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">{t('Product', 'ផលិតផល')}</th>
                <th className="px-4 py-3">{t('Code / SKU / barcode', 'លេខកូដ / SKU / បាកូដ')}</th>
                <th className="px-4 py-3">{t('Category', 'ប្រភេទ')}</th>
                <th className="px-4 py-3 text-right">{t('Selling price', 'តម្លៃលក់')}</th>
                <th className="px-4 py-3 text-right">{t('Cost price', 'ថ្លៃដើម')}</th>
                <th className="px-4 py-3 text-right">{t('In stock', 'ក្នុងស្តុក')}</th>
                <th className="px-4 py-3">{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                    {t('Nothing matches.', 'រកមិនឃើញ។')}
                  </td>
                </tr>
              )}
              {shown.map((p) => {
                const noCost = p.purchaseCost === null || p.purchaseCost <= 0;
                const out = p.trackInventory && p.stockQty <= 0;
                const low = p.trackInventory && !out && p.stockQty <= p.lowStockThreshold;
                return (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        {p.imageUrl ? (
                          <img src={p.imageUrl} alt="" className="h-11 w-11 shrink-0 rounded-xl object-cover ring-1 ring-slate-200" />
                        ) : (
                          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-400">
                            <Icon name="inventory_2" className="text-[20px]" />
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-900">{km && p.nameKm ? p.nameKm : p.name}</div>
                          {p.nameKm && <div className="truncate text-[12.5px] text-slate-500">{km ? p.name : p.nameKm}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-code-mono text-[13px] text-slate-600">
                      {p.shortCode && <span className="mr-1.5 rounded bg-slate-900 px-1.5 py-0.5 text-[12px] font-bold text-white">{p.shortCode}</span>}
                      {p.sku !== p.shortCode && p.sku}
                      {p.barcode && <div className="text-[12px] text-slate-400">{p.barcode}</div>}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{p.category?.name ?? '—'}</td>
                    <td className="px-4 py-2.5 text-right font-code-mono font-semibold text-slate-900">{money(p.sellingPrice)}</td>
                    <td className="px-4 py-2.5 text-right font-code-mono">
                      {noCost ? (
                        <span className="rounded-md bg-rose-50 px-2 py-0.5 text-[12px] font-semibold text-rose-700" title={t('Needed for cost of goods sold and "Cut stock now"', 'ត្រូវការសម្រាប់ថ្លៃដើមលក់ និង «កាត់ស្តុកឥឡូវ»')}>
                          {t('Missing', 'ខ្វះ')}
                        </span>
                      ) : (
                        money(p.purchaseCost)
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {p.trackInventory ? (
                        <span className={cx('rounded-md px-2 py-0.5 font-code-mono text-[13px] font-semibold', out ? 'bg-slate-200 text-slate-700' : low ? 'bg-amber-100 text-amber-800' : 'bg-emerald-50 text-emerald-800')}>
                          {fmtInt(p.stockQty)} {p.unit || ''}
                        </span>
                      ) : (
                        <span className="text-[12.5px] text-slate-500">{t('Not tracked', 'មិនតាមដាន')}</span>
                      )}
                    </td>
                    <td className="max-w-[180px] truncate px-4 py-2.5 text-slate-600">{p.supplierName || '—'}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(p);
                          setFormOpen(true);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-[13.5px] font-semibold text-white hover:bg-blue-700"
                      >
                        <Icon name="edit" className="text-[16px]" /> {t('Edit', 'កែប្រែ')}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ProductFormModal
        open={formOpen}
        product={editing}
        onClose={() => {
          setFormOpen(false);
          setEditing(null);
        }}
        onOpenExisting={(code) => {
          setFilter('ALL');
          setSearch(code);
        }}
      />
    </section>
  );
}
