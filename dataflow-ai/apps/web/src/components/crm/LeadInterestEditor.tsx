import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '@/components/ui';
import { api } from '@/lib/api';

export interface UomItem {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  category: string;
  isActive: boolean;
}

export interface ProductUomConversionDto {
  id: string;
  productId: string;
  uomCode: string;
  baseQty: number;
  overridePrice: number | null;
}

export interface ProductWithUoms {
  id: string;
  sku: string;
  name: string;
  nameKm: string | null;
  unit: string;
  sellingPrice: number;
  discountAmount: number;
  currency: string;
  stockQty: number;
  uomConversions: ProductUomConversionDto[];
}

export interface LeadInterestRowDraft {
  key: string;
  productId: string | null;
  customDescription: string;
  quantity: number;
  uomCode: string;
  conversionFactor: number;
  estimatedUnitPrice: number;
  currency: 'USD' | 'KHR';
  notes: string;
}

export function createEmptyInterestRow(currency: 'USD' | 'KHR' = 'USD'): LeadInterestRowDraft {
  return {
    key: `row_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    productId: null,
    customDescription: '',
    quantity: 1,
    uomCode: 'pcs',
    conversionFactor: 1,
    estimatedUnitPrice: 0,
    currency,
    notes: '',
  };
}

export function LeadInterestEditor({
  rows,
  onChange,
  currency = 'USD',
}: {
  rows: LeadInterestRowDraft[];
  onChange: (next: LeadInterestRowDraft[]) => void;
  currency?: 'USD' | 'KHR';
}) {
  const [searchMap, setSearchMap] = useState<Record<string, string>>({});

  const uomsQ = useQuery({
    queryKey: ['crm', 'uoms'],
    queryFn: () => api<{ items: UomItem[] }>('/crm/uoms'),
    staleTime: 60_000,
  });

  const productsQ = useQuery({
    queryKey: ['crm', 'product-uoms'],
    queryFn: () => api<{ items: ProductWithUoms[] }>('/crm/product-uoms'),
    staleTime: 30_000,
  });

  const uoms = uomsQ.data?.items ?? [];
  const products = productsQ.data?.items ?? [];
  const productById = new Map(products.map((p) => [p.id, p]));

  const updateRow = (idx: number, patch: Partial<LeadInterestRowDraft>) => {
    const next = [...rows];
    next[idx] = { ...next[idx], ...patch };
    onChange(next);
  };

  const handleSelectProduct = (idx: number, productId: string | null) => {
    if (!productId) {
      updateRow(idx, { productId: null, conversionFactor: 1 });
      return;
    }
    const p = productById.get(productId);
    if (!p) return;
    const netPrice = Math.max(0, Number((p.sellingPrice - (p.discountAmount || 0)).toFixed(2)));
    updateRow(idx, {
      productId: p.id,
      uomCode: p.unit || 'pcs',
      conversionFactor: 1,
      estimatedUnitPrice: netPrice,
      currency: p.currency === 'KHR' ? 'KHR' : 'USD',
    });
  };

  const handleSelectUom = (idx: number, uomCode: string) => {
    const row = rows[idx];
    const p = row.productId ? productById.get(row.productId) : null;
    if (!p) {
      updateRow(idx, { uomCode, conversionFactor: 1 });
      return;
    }
    const basePrice = Math.max(0, p.sellingPrice - (p.discountAmount || 0));
    const conv = p.uomConversions.find((c) => c.uomCode.toLowerCase() === uomCode.toLowerCase());
    if (conv) {
      const factor = conv.baseQty > 0 ? conv.baseQty : 1;
      const price = conv.overridePrice !== null && conv.overridePrice !== undefined ? conv.overridePrice : Number((basePrice * factor).toFixed(2));
      updateRow(idx, { uomCode, conversionFactor: factor, estimatedUnitPrice: price });
    } else {
      updateRow(idx, { uomCode, conversionFactor: 1, estimatedUnitPrice: basePrice });
    }
  };

  const totalEstimate = rows.reduce((sum, r) => sum + (Number(r.quantity) || 0) * (Number(r.estimatedUnitPrice) || 0), 0);

  return (
    <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-bold text-slate-900">Interested Products & Services</div>
          <div className="text-[11px] text-slate-500">Add one or more catalog products or custom items with units of measure.</div>
        </div>
        <button
          type="button"
          onClick={() => onChange([...rows, createEmptyInterestRow(currency)])}
          className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 text-[11px] font-bold text-white hover:bg-blue-700"
        >
          <Icon name="add" className="text-[15px]" /> Add Product / Item
        </button>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white py-4 text-center text-xs text-slate-500">
          No structured product rows yet. Click <strong>Add Product / Item</strong> above.
        </div>
      ) : (
        <div className="space-y-2.5">
          {rows.map((row, idx) => {
            const selectedProd = row.productId ? productById.get(row.productId) : null;
            const filterText = (searchMap[row.key] || '').trim().toLowerCase();
            const filteredProds = filterText
              ? products.filter(
                  (p) =>
                    p.name.toLowerCase().includes(filterText) ||
                    (p.nameKm && p.nameKm.toLowerCase().includes(filterText)) ||
                    p.sku.toLowerCase().includes(filterText),
                )
              : products;

            // Ensure selected product's base unit & conversions appear prominently in UOM dropdown
            const convCodes = new Map((selectedProd?.uomConversions ?? []).map((c) => [c.uomCode.toLowerCase(), c]));
            const lineTotal = (Number(row.quantity) || 0) * (Number(row.estimatedUnitPrice) || 0);

            return (
              <div key={row.key} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-500">Item #{idx + 1}</span>
                  <div className="flex items-center gap-2">
                    <span className="font-code-mono text-xs font-bold text-blue-700">
                      {row.currency === 'KHR' ? `៛${Math.round(lineTotal).toLocaleString()}` : `$${lineTotal.toFixed(2)}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                      className="rounded p-1 text-rose-600 hover:bg-rose-50"
                      title="Remove item"
                    >
                      <Icon name="delete" className="text-[15px]" />
                    </button>
                  </div>
                </div>

                {/* Searchable Product Selector */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500">Catalog Product / Service</label>
                    <input
                      value={searchMap[row.key] ?? ''}
                      onChange={(e) => setSearchMap((prev) => ({ ...prev, [row.key]: e.target.value }))}
                      placeholder="Filter products by name or SKU…"
                      className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] focus:border-blue-500 focus:bg-white focus:outline-none"
                    />
                    <select
                      value={row.productId ?? ''}
                      onChange={(e) => handleSelectProduct(idx, e.target.value || null)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-900"
                    >
                      <option value="">— Custom Item / Service —</option>
                      {filteredProds.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.sku}) · ${p.sellingPrice.toFixed(2)}/{p.unit}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500">
                      {row.productId ? 'Optional Custom Description' : 'Custom Item Description *'}
                    </label>
                    <input
                      value={row.customDescription}
                      onChange={(e) => updateRow(idx, { customDescription: e.target.value })}
                      placeholder={row.productId ? 'e.g. Blue packaging, special grade…' : 'e.g. Custom catering service…'}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                    />
                    <input
                      value={row.notes}
                      onChange={(e) => updateRow(idx, { notes: e.target.value })}
                      placeholder="Line note (optional)…"
                      className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] text-slate-700"
                    />
                  </div>
                </div>

                {/* Quantity, Dynamic UOM, Unit Price */}
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500">Quantity</label>
                    <input
                      type="number"
                      min={0.01}
                      step="any"
                      value={row.quantity}
                      onChange={(e) => updateRow(idx, { quantity: Math.max(0.01, Number(e.target.value) || 0) })}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-code-mono text-xs font-bold text-slate-900"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500">Unit (UOM)</label>
                    <select
                      value={row.uomCode}
                      onChange={(e) => handleSelectUom(idx, e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-900"
                    >
                      {uoms.map((u) => {
                        const conv = convCodes.get(u.code.toLowerCase());
                        const isBase = selectedProd && selectedProd.unit.toLowerCase() === u.code.toLowerCase();
                        return (
                          <option key={u.code} value={u.code}>
                            {u.code} ({u.name}{u.nameKm ? ` · ${u.nameKm}` : ''})
                            {isBase ? ' ★ base' : conv ? ` = ${conv.baseQty} ${selectedProd?.unit}` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500">Est. Unit Price ({row.currency})</label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={row.estimatedUnitPrice}
                      onChange={(e) => updateRow(idx, { estimatedUnitPrice: Math.max(0, Number(e.target.value) || 0) })}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-code-mono text-xs font-bold text-slate-900"
                    />
                  </div>
                </div>

                {selectedProd && row.conversionFactor > 1 && (
                  <div className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                    <Icon name="sync_alt" className="text-[13px]" />
                    Packaging conversion: 1 {row.uomCode} = {row.conversionFactor} {selectedProd.unit} (total base qty:{' '}
                    {(row.quantity * row.conversionFactor).toLocaleString()} {selectedProd.unit})
                  </div>
                )}
              </div>
            );
          })}

          <div className="flex items-center justify-between rounded-xl bg-blue-50 px-3 py-2 text-xs font-bold text-blue-900">
            <span>Calculated Estimated Value ({rows.length} {rows.length === 1 ? 'item' : 'items'}):</span>
            <span className="font-code-mono text-sm">
              {currency === 'KHR' ? `៛${Math.round(totalEstimate).toLocaleString()}` : `$${totalEstimate.toFixed(2)}`}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
