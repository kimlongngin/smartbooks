import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';

/**
 * The page a customer opens by scanning the QR on their table with the phone camera: see the menu, order, order more
 * rounds, and follow the table's bill (what was ordered and what has been served). Payment happens at the end with
 * staff. Without a valid table code (?t=…) the menu is shown read-only.
 */

interface StoreInfo {
  id: string;
  slug: string;
  name: string;
  nameKm?: string | null;
  logoUrl?: string | null;
  phone?: string | null;
  address?: string | null;
  currency: string;
}

interface MenuCategory {
  id: string;
  name: string;
}

interface MenuProduct {
  id: string;
  sku: string;
  name: string;
  nameKm?: string | null;
  description?: string | null;
  unit: string;
  imageUrl?: string | null;
  sellingPrice: number;
  discountAmount: number;
  effectivePrice: number;
  currency: string;
  inStock: boolean;
  stockQty: number | null;
  categoryId: string | null;
  categoryName: string | null;
}

interface BillLine {
  id: string;
  productId: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  served: boolean;
}

interface Bill {
  orderNumber: string;
  currency: string;
  total: number;
  itemCount: number;
  unservedCount: number;
  rounds: { round: number; at: string; items: BillLine[] }[];
}

interface Problem {
  code: string;
  message: string;
  messageKm: string;
}

const money = (n: number, currency: string) =>
  currency === 'KHR' ? `${Math.round(n).toLocaleString('en-US')} ៛` : `$${n.toFixed(2)}`;

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function PublicTableOrderPage() {
  const { companySlug } = useParams<{ companySlug: string }>();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('t') || '';

  const [km, setKm] = useState(() => typeof navigator !== 'undefined' && navigator.language?.startsWith('km'));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [store, setStore] = useState<StoreInfo | null>(null);
  const [table, setTable] = useState<{ label: string; zone?: string | null } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [products, setProducts] = useState<MenuProduct[]>([]);
  const [bill, setBill] = useState<Bill | null>(null);

  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [sentRound, setSentRound] = useState<{ round: number; items: number } | null>(null);

  const base = `/api/v1/public/commerce/table/${encodeURIComponent(companySlug || '')}`;
  const tq = token ? `?t=${encodeURIComponent(token)}` : '';

  const loadMenu = useCallback(async () => {
    const res = await fetch(`${base}${tq}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Menu not available');
    setStore(data.company);
    setTable(data.table ?? null);
    setProblem(data.problem ?? null);
    setBill(data.bill ?? null);
    setCategories(data.categories || []);
    setProducts(data.products || []);
  }, [base, tq]);

  useEffect(() => {
    if (!companySlug) return;
    let active = true;
    loadMenu()
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Unable to load menu'))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [companySlug, loadMenu]);

  // Keep the bill fresh while the customer waits (staff mark items served, or the bill gets paid).
  useEffect(() => {
    if (!table || !token) return;
    const id = window.setInterval(async () => {
      if (document.hidden) return;
      const res = await fetch(`${base}/bill${tq}`).catch(() => null);
      if (res?.ok) {
        const data = await res.json().catch(() => null);
        if (data) setBill(data.bill ?? null);
      }
    }, 15000);
    return () => window.clearInterval(id);
  }, [base, tq, table, token]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategory !== 'ALL' && p.categoryId !== selectedCategory) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || (p.nameKm || '').toLowerCase().includes(q) || p.sku.toLowerCase().includes(q);
    });
  }, [products, selectedCategory, search]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const cartEntries = useMemo(
    () =>
      Object.entries(cart)
        .filter(([, qty]) => qty > 0)
        .map(([id, qty]) => ({ product: productById.get(id), qty }))
        .filter((x): x is { product: MenuProduct; qty: number } => Boolean(x.product)),
    [cart, productById],
  );

  const currency = store?.currency || 'USD';
  const totalItems = cartEntries.reduce((s, e) => s + e.qty, 0);
  const totalAmount = Number(cartEntries.reduce((s, e) => s + e.product.effectivePrice * e.qty, 0).toFixed(2));
  const canOrder = Boolean(table);

  const adjustQty = (productId: string, delta: number) => {
    setCart((prev) => {
      const p = productById.get(productId);
      const max = p?.stockQty ?? 50;
      const next = Math.min(Math.max(0, (prev[productId] || 0) + delta), Math.min(50, max));
      const copy = { ...prev };
      if (next === 0) delete copy[productId];
      else copy[productId] = next;
      return copy;
    });
  };

  const placeOrder = async () => {
    if (!cartEntries.length || !token) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch(`${base}/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tableToken: token,
          customerName: customerName.trim() || null,
          customerPhone: customerPhone.trim() || null,
          notes: notes.trim() || null,
          items: cartEntries.map((e) => ({ productId: e.product.id, quantity: e.qty })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSubmitError(km && data.messageKm ? data.messageKm : data.error || 'Could not send the order. Please try again.');
        // Stock or menu changed: show the latest menu.
        if (res.status === 409) loadMenu().catch(() => {});
        return;
      }
      setBill(data.bill ?? null);
      setSentRound({ round: data.round, items: data.itemsCount });
      setCart({});
      setNotes('');
      setCheckoutOpen(false);
      loadMenu().catch(() => {});
    } catch {
      setSubmitError(km ? 'មិនអាចភ្ជាប់បាន។ សូមព្យាយាមម្តងទៀត។' : 'No connection. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
      </div>
    );
  }

  if (error || !store) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-sm rounded-2xl border border-red-200 bg-white p-6 text-center shadow-sm">
          <p className="text-base font-bold text-red-600">{error || 'Store not found'}</p>
        </div>
      </div>
    );
  }

  const tableName = table ? `${km ? 'តុ' : 'Table'} ${table.label}` : null;

  return (
    <div className="min-h-screen bg-slate-50 pb-28">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            {store.logoUrl ? (
              <img src={store.logoUrl} alt="" className="h-10 w-10 shrink-0 rounded-xl object-cover" />
            ) : (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 font-bold text-white">
                {store.name[0]?.toUpperCase() || 'N'}
              </div>
            )}
            <div className="min-w-0">
              <h1 className="truncate text-base font-extrabold text-slate-900">{km && store.nameKm ? store.nameKm : store.name}</h1>
              {tableName && (
                <div className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-2.5 py-0.5 text-xs font-bold text-white">
                  <span>{tableName}</span>
                  {table?.zone && <span className="text-slate-300">· {table.zone}</span>}
                </div>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {bill && (
              <button
                type="button"
                onClick={() => setBillOpen(true)}
                className="rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white"
              >
                {km ? 'វិក្កយបត្រ' : 'My bill'} · {money(bill.total, bill.currency)}
              </button>
            )}
            <button
              type="button"
              onClick={() => setKm((v) => !v)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700"
            >
              {km ? 'EN' : 'ខ្មែរ'}
            </button>
          </div>
        </div>

        <div className="mx-auto max-w-2xl px-4 pb-3">
          {problem && (
            <div className="mb-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
              {km ? problem.messageKm : problem.message}
            </div>
          )}
          {sentRound && (
            <div className="mb-2.5 flex items-start justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <span>
                <strong>{km ? 'បានផ្ញើទៅផ្ទះបាយ!' : 'Sent to the kitchen!'}</strong>{' '}
                {km
                  ? `${sentRound.items} មុខ (លើកទី ${sentRound.round})។ អ្នកអាចកម្ម៉ង់បន្ថែម ហើយបង់ប្រាក់ពេលចុងក្រោយ។`
                  : `${sentRound.items} item(s), round ${sentRound.round}. Order more anytime — you pay at the end.`}
              </span>
              <button type="button" onClick={() => setSentRound(null)} className="font-bold" aria-label="Close">
                ×
              </button>
            </div>
          )}
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={km ? 'ស្វែងរកមុខម្ហូប...' : 'Search the menu...'}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-blue-500 focus:bg-white focus:outline-none"
          />
          {categories.length > 0 && (
            <div className="mt-2.5 flex gap-2 overflow-x-auto pb-1">
              {[{ id: 'ALL', name: km ? 'ទាំងអស់' : 'All' }, ...categories].map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedCategory(c.id)}
                  className={`shrink-0 rounded-full px-3.5 py-1 text-xs font-semibold ${
                    selectedCategory === c.id ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-2xl p-4">
        {filteredProducts.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            {km ? 'រកមិនឃើញមុខម្ហូបទេ។' : 'Nothing found.'}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {filteredProducts.map((p) => {
              const qty = cart[p.id] || 0;
              return (
                <div key={p.id} className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <div className="relative aspect-square w-full bg-slate-100">
                    {p.imageUrl ? (
                      <img src={p.imageUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-slate-300">
                        <span className="material-symbols-outlined text-4xl">restaurant</span>
                      </div>
                    )}
                    {!p.inStock && (
                      <span className="absolute left-2 top-2 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white">{km ? 'អស់ហើយ' : 'Sold out'}</span>
                    )}
                    {p.inStock && p.discountAmount > 0 && (
                      <span className="absolute left-2 top-2 rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white">SALE</span>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col p-3">
                    <div className="line-clamp-2 text-sm font-bold text-slate-900">{km && p.nameKm ? p.nameKm : p.name}</div>
                    {p.description && <div className="mt-0.5 line-clamp-2 text-[11px] text-slate-500">{p.description}</div>}
                    <div className="mt-1 flex items-baseline gap-1.5">
                      <span className="text-base font-extrabold text-blue-600">{money(p.effectivePrice, p.currency)}</span>
                      {p.discountAmount > 0 && <span className="text-xs text-slate-400 line-through">{money(p.sellingPrice, p.currency)}</span>}
                    </div>
                    {canOrder && (
                      <div className="mt-auto pt-2.5">
                        {qty === 0 ? (
                          <button
                            type="button"
                            disabled={!p.inStock}
                            onClick={() => adjustQty(p.id, 1)}
                            className="w-full rounded-xl bg-blue-600 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400"
                          >
                            {km ? '+ បន្ថែម' : '+ Add'}
                          </button>
                        ) : (
                          <div className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50 px-1 py-1">
                            <button type="button" onClick={() => adjustQty(p.id, -1)} className="flex h-7 w-7 items-center justify-center rounded-lg bg-white font-bold text-blue-700 shadow-sm">
                              −
                            </button>
                            <span className="text-sm font-extrabold text-blue-900">{qty}</span>
                            <button type="button" onClick={() => adjustQty(p.id, 1)} className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 font-bold text-white shadow-sm">
                              +
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {store.phone && (
          <p className="mt-6 text-center text-xs text-slate-400">
            {km ? 'ត្រូវការជំនួយ? ហៅ' : 'Need help? Call'} {store.phone}
          </p>
        )}
      </main>

      {canOrder && totalItems > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white p-3 shadow-xl">
          <div className="mx-auto max-w-2xl">
            <button
              type="button"
              onClick={() => setCheckoutOpen(true)}
              className="flex w-full items-center justify-between rounded-2xl bg-slate-900 px-5 py-3.5 text-white shadow-md hover:bg-slate-800"
            >
              <span className="rounded-lg bg-blue-600 px-2.5 py-0.5 text-xs font-extrabold">
                {totalItems} {km ? 'មុខ' : 'items'}
              </span>
              <span className="text-sm font-bold">{km ? 'ពិនិត្យ និងកម្ម៉ង់' : 'Review & order'}</span>
              <span className="text-base font-extrabold">{money(totalAmount, currency)}</span>
            </button>
          </div>
        </div>
      )}

      {checkoutOpen && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 sm:items-center" onClick={() => setCheckoutOpen(false)}>
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-slate-900">{km ? `កម្ម៉ង់ · ${tableName}` : `Your order · ${tableName}`}</h2>
              <button type="button" onClick={() => setCheckoutOpen(false)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Close">
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div className="mt-4 divide-y divide-slate-100">
              {cartEntries.map(({ product, qty }) => (
                <div key={product.id} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                  <div className="min-w-0">
                    <div className="truncate font-bold text-slate-900">{km && product.nameKm ? product.nameKm : product.name}</div>
                    <div className="text-xs text-slate-500">
                      {money(product.effectivePrice, product.currency)} × {qty}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-bold text-slate-900">{money(product.effectivePrice * qty, product.currency)}</span>
                    <button type="button" onClick={() => adjustQty(product.id, -1)} className="rounded-lg border border-slate-200 px-2 py-0.5 text-xs font-bold">
                      −
                    </button>
                    <button type="button" onClick={() => adjustQty(product.id, 1)} className="rounded-lg border border-slate-200 px-2 py-0.5 text-xs font-bold">
                      +
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 space-y-2.5">
              {!bill && (
                <>
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder={km ? 'ឈ្មោះរបស់អ្នក (មិនចាំបាច់)' : 'Your name (optional)'}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="tel"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder={km ? 'លេខទូរស័ព្ទ (មិនចាំបាច់)' : 'Phone number (optional)'}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </>
              )}
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={500}
                placeholder={km ? 'កំណត់ចំណាំ (ឧ. ស្ករតិច មិនដាក់ទឹកកក)...' : 'Notes for the kitchen (e.g. less sugar, no ice)...'}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            {submitError && <div className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700">{submitError}</div>}

            <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3">
              <span className="text-sm font-semibold text-slate-600">{km ? 'លើកនេះ' : 'This round'}</span>
              <span className="text-xl font-extrabold text-blue-700">{money(totalAmount, currency)}</span>
            </div>
            <p className="mt-1 text-right text-[11px] text-slate-500">{km ? 'បង់ប្រាក់ជាមួយបុគ្គលិកពេលចុងក្រោយ' : 'You pay staff at the end'}</p>

            <button
              type="button"
              disabled={submitting || !cartEntries.length}
              onClick={placeOrder}
              className="mt-4 w-full rounded-2xl bg-blue-600 py-3.5 text-sm font-extrabold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? (km ? 'កំពុងផ្ញើ...' : 'Sending...') : km ? 'ផ្ញើទៅផ្ទះបាយ' : 'Send to kitchen'}
            </button>
          </div>
        </div>
      )}

      {billOpen && bill && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 sm:items-center" onClick={() => setBillOpen(false)}>
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900">{km ? `វិក្កយបត្រ · ${tableName}` : `Bill · ${tableName}`}</h2>
                <p className="font-mono text-xs text-slate-500">{bill.orderNumber}</p>
              </div>
              <button type="button" onClick={() => setBillOpen(false)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Close">
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            {bill.rounds.map((r) => (
              <div key={r.round} className="mt-4">
                <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  {km ? `លើកទី ${r.round}` : `Round ${r.round}`} · {clock(r.at)}
                </div>
                <div className="mt-1 divide-y divide-slate-100">
                  {r.items.map((i) => (
                    <div key={i.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                      <span className="min-w-0 truncate">
                        <strong>{i.quantity}×</strong> {i.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${i.served ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                          {i.served ? (km ? 'បានលើក' : 'Served') : km ? 'កំពុងរៀបចំ' : 'Preparing'}
                        </span>
                        <span className="font-semibold">{money(i.lineTotal, bill.currency)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3 text-base font-extrabold">
              <span>{km ? 'សរុប' : 'Total'}</span>
              <span className="text-emerald-700">{money(bill.total, bill.currency)}</span>
            </div>
            <p className="mt-2 text-center text-xs text-slate-500">
              {km ? 'ពេលរួចរាល់ សូមហៅបុគ្គលិកដើម្បីបង់ប្រាក់។' : 'When you are done, ask our staff to pay.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
