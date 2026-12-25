import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EMPTY_PRODUCT_ACCOUNTS, ProductAccountFields, type ProductAccounts } from '@/components/commerce/ProductAccountFields';
import { FacebookImageUploader } from '@/components/FacebookImageUploader';
import { ProductScanner, type ScannedProductMatch } from '@/components/commerce/ProductScanner';
import { LabelOcrModal, type OcrExtractedFields } from '@/components/commerce/LabelOcrModal';
import { Icon, Modal } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';

/** The product fields the form edits (from GET /commerce/products). */
export interface EditableProduct {
  id: string;
  sku: string;
  shortCode?: string | null;
  barcode?: string | null;
  unit?: string | null;
  name: string;
  nameKm: string | null;
  description: string | null;
  imageUrl: string | null;
  galleryUrls?: string[] | null;
  purchaseCost: number | null;
  sellingPrice: number;
  stockQty: number;
  category: { id: string; name: string } | null;
  supplierName?: string | null;
  salesAccountId?: string | null;
  inventoryAccountId?: string | null;
  cogsAccountId?: string | null;
}

/**
 * Add / edit a product: barcode scan, label OCR, prices, opening stock, category, supplier,
 * Chart of Accounts links and pictures. Used by Stock Management (and Edit in Sales).
 */
export function ProductFormModal({
  open,
  product,
  onClose,
  onSaved,
  onOpenExisting,
}: {
  open: boolean;
  /** null = new product */
  product: EditableProduct | null;
  onClose: () => void;
  onSaved?: () => void;
  /** The scanned code already belongs to a product: show it in the list. */
  onOpenExisting?: (sku: string) => void;
}) {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang } = useI18n();
  const km = lang === 'km';
  const prodModal = open;
  const setProdModal = (v: boolean) => {
    if (!v) onClose();
  };

  const [editingProdId, setEditingProdId] = useState<string | null>(null);
  const [sku, setSku] = useState('');
  const [shortCode, setShortCode] = useState('');
  const [pBarcode, setPBarcode] = useState('');
  const [pUnit, setPUnit] = useState('pcs');
  const [pName, setPName] = useState('');
  const [pNameKm, setPNameKm] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pImage, setPImage] = useState('');
  const [pGallery, setPGallery] = useState<string[]>([]);
  const [addingSubImage, setAddingSubImage] = useState(false);
  const [showProdScanner, setShowProdScanner] = useState(false);
  const [matchedExistingProd, setMatchedExistingProd] = useState<ScannedProductMatch | null>(null);
  const [ocrModal, setOcrModal] = useState<{ open: boolean; mode: 'camera' | 'upload' }>({ open: false, mode: 'upload' });
  const [ocrLockNotice, setOcrLockNotice] = useState(false);
  const [pCost, setPCost] = useState('');
  const [pPrice, setPPrice] = useState('');
  const [pStock, setPStock] = useState('0');
  const [pCatId, setPCatId] = useState('');
  const [pSupplier, setPSupplier] = useState('');
  const [pAccts, setPAccts] = useState<ProductAccounts>(EMPTY_PRODUCT_ACCOUNTS);

  // Fill the form each time it opens (empty for a new product)
  useEffect(() => {
    if (!open) return;
    const p = product;
    setEditingProdId(p?.id ?? null);
    setSku(p?.sku ?? '');
    setShortCode(p?.shortCode ?? '');
    setPBarcode(p?.barcode ?? '');
    setPUnit(p?.unit ?? 'pcs');
    setPName(p?.name ?? '');
    setPNameKm(p?.nameKm ?? '');
    setPDesc(p?.description ?? '');
    setPImage(p?.imageUrl ?? '');
    setPGallery(p && Array.isArray(p.galleryUrls) ? p.galleryUrls.filter((u): u is string => typeof u === 'string' && Boolean(u)) : []);
    setAddingSubImage(false);
    setPCost(p && p.purchaseCost !== null ? String(p.purchaseCost) : '');
    setPPrice(p ? String(p.sellingPrice) : '');
    setPStock(p ? String(p.stockQty) : '0');
    setPCatId(p?.category?.id ?? '');
    setPSupplier(p?.supplierName ?? '');
    setPAccts(p ? { salesAccountId: p.salesAccountId ?? '', inventoryAccountId: p.inventoryAccountId ?? '', cogsAccountId: p.cogsAccountId ?? '' } : EMPTY_PRODUCT_ACCOUNTS);
    setShowProdScanner(false);
    setMatchedExistingProd(null);
    setOcrLockNotice(false);
  }, [open, product]);

  const entQ = useQuery({
    queryKey: ['subscriptions', 'entitlements', activeCompany?.id],
    queryFn: () =>
      api<{
        modules: Record<string, { enabled: boolean; canRead: boolean; canWrite: boolean; reason: string | null }>;
      }>('/subscriptions/entitlements'),
    enabled: Boolean(activeCompany?.id) && open,
    staleTime: 60_000,
    retry: false,
  });
  const aiEnt = entQ.data?.modules?.ai_services;
  const ocrEntitled = !aiEnt || aiEnt.enabled || aiEnt.canRead;
  const ocrLockReason = aiEnt?.reason || (km ? 'មុខងារ OCR ត្រូវការគម្រោងដែលមាន AI Services។ សូមដំឡើងគម្រោងនៅក្នុង Billing។' : 'Product label OCR requires the AI Services module in your subscription plan. Upgrade in Billing to unlock.');

  const categoriesQ = useQuery({
    queryKey: ['commerce', 'categories', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; name: string; nameKm: string | null; _count: { products: number } }[] }>('/commerce/categories'),
    enabled: open,
  });

  const createProdMut = useMutation({
    mutationFn: () => {
      if (editingProdId) {
        return api(`/commerce/products/${editingProdId}`, {
          method: 'PATCH',
          body: {
            sku: sku.trim() || undefined,
            shortCode: shortCode.trim() || undefined,
            barcode: pBarcode.trim() || null,
            unit: pUnit.trim() || 'pcs',
            name: pName.trim(),
            nameKm: pNameKm.trim() || null,
            description: pDesc.trim() || null,
            imageUrl: pImage.trim() || null,
            galleryUrls: pGallery,
            categoryId: pCatId || null,
            purchaseCost: pCost !== '' ? Number(pCost) : null,
            sellingPrice: Number(pPrice) || 0,
            supplierName: pSupplier.trim() || null,
            salesAccountId: pAccts.salesAccountId || null,
            inventoryAccountId: pAccts.inventoryAccountId || null,
            cogsAccountId: pAccts.cogsAccountId || null,
          },
        });
      }
      return api('/commerce/products', {
        method: 'POST',
        body: {
          sku: sku.trim() || undefined,
          shortCode: shortCode.trim() || undefined,
          barcode: pBarcode.trim() || null,
          unit: pUnit.trim() || 'pcs',
          name: pName.trim(),
          nameKm: pNameKm.trim() || null,
          description: pDesc.trim() || null,
          imageUrl: pImage.trim() || null,
          galleryUrls: pGallery,
          categoryId: pCatId || null,
          purchaseCost: pCost !== '' ? Number(pCost) : null,
          sellingPrice: Number(pPrice) || 0,
          stockQty: Number(pStock) || 0,
          supplierName: pSupplier.trim() || null,
          salesAccountId: pAccts.salesAccountId || null,
          inventoryAccountId: pAccts.inventoryAccountId || null,
          cogsAccountId: pAccts.cogsAccountId || null,
        },
      });
    },
    onSuccess: () => {
      toast.success(editingProdId ? (km ? 'បានកែប្រែផលិតផល!' : 'Product updated') : (km ? 'បានបន្ថែមផលិតផល!' : 'Product added to catalog'));
      setProdModal(false);
      setEditingProdId(null);
      setSku('');
      setPBarcode('');
      setPUnit('pcs');
      setPName('');
      setPNameKm('');
      setPDesc('');
      setPImage('');
      setPCost('');
      setPPrice('');
      setShowProdScanner(false);
      setMatchedExistingProd(null);
      setOcrLockNotice(false);
      qc.invalidateQueries({ queryKey: ['commerce'] });
      qc.invalidateQueries({ queryKey: ['stock'] });
      onSaved?.();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <>
      <Modal
        open={prodModal}
        onClose={() => {
          setProdModal(false);
          setEditingProdId(null);
          setShowProdScanner(false);
          setMatchedExistingProd(null);
          setOcrLockNotice(false);
        }}
        title={
          editingProdId
            ? km
              ? 'កែប្រែផលិតផល'
              : 'Edit Product'
            : km
              ? 'បន្ថែមផលិតផលទៅក្នុងកាតាឡុក'
              : 'Add Product to Catalog'
        }
        wide
      >
        <div className="space-y-4 text-xs">
          {/* Quick Product Entry: Barcode/QR Scan + OCR Label Scan + OCR Upload */}
          <div className="rounded-2xl border border-blue-200 bg-blue-50/50 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Icon name="bolt" className="text-[18px] text-blue-600" />
                <span className="text-sm font-bold text-slate-900">
                  {km ? 'បញ្ចូលផលិតផលរហ័ស (Scan & OCR)' : 'Quick Product Entry'}
                </span>
              </div>
              <span className="text-[11px] font-medium text-slate-500">
                {km ? 'ស្កេន Barcode/QR ឬអានស្លាកផលិតផលខ្មែរ/អង់គ្លេស' : 'Scan Barcode/QR or extract Khmer/English label text'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => {
                  setShowProdScanner((v) => !v);
                  setOcrLockNotice(false);
                }}
                className={cx(
                  'inline-flex h-10 items-center justify-center gap-2 rounded-xl px-3.5 text-xs font-semibold transition-colors',
                  showProdScanner ? 'bg-slate-900 text-white' : 'bg-blue-600 text-white hover:bg-blue-700',
                )}
              >
                <Icon name="qr_code_scanner" className="text-[18px]" />
                {showProdScanner ? (km ? 'លាក់ម៉ាស៊ីនស្កេន' : 'Hide Scanner') : (km ? 'ស្កេន Barcode / QR' : 'Scan Barcode / QR')}
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!ocrEntitled) {
                    setOcrLockNotice(true);
                    return;
                  }
                  setShowProdScanner(false);
                  setOcrModal({ open: true, mode: 'camera' });
                }}
                className={cx(
                  'inline-flex h-10 items-center justify-center gap-2 rounded-xl px-3.5 text-xs font-semibold transition-colors',
                  ocrEntitled ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100',
                )}
              >
                <Icon name={ocrEntitled ? 'document_scanner' : 'lock'} className="text-[18px]" />
                {km ? 'ស្កេនស្លាកផលិតផល (OCR)' : 'Scan Product Label (OCR)'}
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!ocrEntitled) {
                    setOcrLockNotice(true);
                    return;
                  }
                  setShowProdScanner(false);
                  setOcrModal({ open: true, mode: 'upload' });
                }}
                className={cx(
                  'inline-flex h-10 items-center justify-center gap-2 rounded-xl px-3.5 text-xs font-semibold transition-colors',
                  ocrEntitled ? 'border border-blue-200 bg-white text-blue-700 hover:bg-blue-50' : 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100',
                )}
              >
                <Icon name={ocrEntitled ? 'upload_file' : 'lock'} className="text-[18px]" />
                {km ? 'ផ្ទុកឡើងរូបស្លាក (OCR)' : 'Upload Product Label Image'}
              </button>
            </div>

            {ocrLockNotice && !ocrEntitled && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <span className="flex items-center gap-2 font-medium">
                  <Icon name="lock" className="text-[16px] text-amber-700" />
                  {ocrLockReason}
                </span>
                <Link to="/app/billing" className="font-bold text-blue-700 underline">
                  {km ? 'មើលគម្រោង' : 'View Plans'}
                </Link>
              </div>
            )}

            {showProdScanner && (
              <ProductScanner
                context="CATALOG"
                compact
                autoFocusInput
                onFound={(prod) => {
                  setMatchedExistingProd(prod);
                }}
                onNotFound={({ code, suggestedSku }) => {
                  setMatchedExistingProd(null);
                  setPBarcode(code);
                  if (!sku.trim() && suggestedSku) setSku(suggestedSku);
                  toast.success(km ? `បានបំពេញ Barcode "${code}" រួចរាល់` : `Barcode "${code}" added to form — complete details below`);
                }}
              />
            )}

            {matchedExistingProd && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs">
                <div className="min-w-0">
                  <div className="font-bold text-emerald-900">
                    {km ? 'ផលិតផលនេះមានរួចហើយ៖' : 'Existing product found:'} {matchedExistingProd.name}
                  </div>
                  <div className="font-code-mono text-[11px] text-emerald-800">
                    {matchedExistingProd.sku}
                    {matchedExistingProd.barcode ? ` · ${matchedExistingProd.barcode}` : ''} · ${matchedExistingProd.sellingPrice.toFixed(2)} · {matchedExistingProd.stockQty} in stock
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onOpenExisting?.(matchedExistingProd.sku);
                      setProdModal(false);
                      setMatchedExistingProd(null);
                      setShowProdScanner(false);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 font-semibold text-white hover:bg-emerald-700"
                  >
                    <Icon name="open_in_new" className="text-[15px]" /> {km ? 'បើកក្នុងកាតាឡុក' : 'Open in Catalog'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setMatchedExistingProd(null)}
                    className="inline-flex h-8 items-center rounded-lg border border-emerald-300 bg-white px-2.5 font-semibold text-emerald-800 hover:bg-emerald-100"
                  >
                    {km ? 'បិទ' : 'Dismiss'}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div>
              <label className="font-bold" title={km ? 'លេខខ្លីសម្រាប់អ្នកលក់វាយរក' : 'Easy number sellers type to find the product'}>
                {km ? 'លេខកូដខ្លី' : 'Short code'}
              </label>
              <input
                value={shortCode}
                onChange={(e) => setShortCode(e.target.value.replace(/[^0-9A-Za-z-]/g, '').slice(0, 12))}
                placeholder={km ? 'ស្វ័យប្រវត្តិ' : 'Auto'}
                className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-code-mono text-sm font-bold focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>
            <div><label className="font-bold">SKU</label><input value={sku} onChange={(e) => setSku(e.target.value)} placeholder={product ? "" : (km ? 'ស្វ័យប្រវត្តិ = លេខកូដខ្លី' : 'Auto = short code')} className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-code-mono text-sm focus:border-blue-500 focus:bg-white focus:outline-none" /></div>
            <div><label className="font-bold">Barcode (EAN / UPC / Code 128)</label><input value={pBarcode} onChange={(e) => setPBarcode(e.target.value)} placeholder="8850123456789" className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-code-mono text-sm focus:border-blue-500 focus:bg-white focus:outline-none" /></div>
            <div>
              <label className="font-bold">{km ? 'ឯកតា (Unit)' : 'Unit'}</label>
              <select value={pUnit} onChange={(e) => setPUnit(e.target.value)} className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm focus:border-blue-500 focus:bg-white focus:outline-none">
                {[
                  { code: 'pcs', label: 'pcs — ដុំ / គ្រាប់' },
                  { code: 'box', label: 'box — ប្រអប់' },
                  { code: 'carton', label: 'carton — កេស' },
                  { code: 'pack', label: 'pack — កញ្ចប់' },
                  { code: 'bottle', label: 'bottle — ដប' },
                  { code: 'kg', label: 'kg — គីឡូក្រាម' },
                  { code: 'g', label: 'g — ក្រាម' },
                  { code: 'L', label: 'L — លីត្រ' },
                  { code: 'mL', label: 'mL — មីលីលីត្រ' },
                  { code: 'set', label: 'set — ឈុត' },
                  { code: 'pair', label: 'pair — គូ' },
                  { code: 'hour', label: 'hour — ម៉ោង' },
                  { code: 'service', label: 'service — សេវាកម្ម' },
                ].map((u) => (
                  <option key={u.code} value={u.code}>{u.label}</option>
                ))}
              </select>
            </div>
            <div><label className="font-bold">Product Name (EN) *</label><input value={pName} onChange={(e) => setPName(e.target.value)} placeholder="Arabica Coffee 500g" className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm focus:border-blue-500 focus:bg-white focus:outline-none" /></div>
            <div><label className="font-bold">Name (Khmer)</label><input value={pNameKm} onChange={(e) => setPNameKm(e.target.value)} placeholder="កាហ្វេអារ៉ាប៊ីកា" className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm focus:border-blue-500 focus:bg-white focus:outline-none" /></div>
            <div><label className="font-bold">Selling Price ($) *</label><input type="number" step="any" value={pPrice} onChange={(e) => setPPrice(e.target.value)} className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-code-mono text-sm focus:border-blue-500 focus:bg-white focus:outline-none" /></div>
            <div><label className="font-bold">Purchase Cost ($)</label><input type="number" step="any" value={pCost} onChange={(e) => setPCost(e.target.value)} placeholder="Optional" className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-code-mono text-sm focus:border-blue-500 focus:bg-white focus:outline-none" /></div>
            <div>
              <label className="font-bold">{editingProdId ? (km ? 'ស្តុកបច្ចុប្បន្ន (កែក្នុងស្តុកទំនិញ)' : 'Current Stock (use Inventory)') : 'Opening Stock Qty'}</label>
              <input type="number" disabled={Boolean(editingProdId)} value={pStock} onChange={(e) => setPStock(e.target.value)} className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-code-mono text-sm disabled:opacity-60 focus:border-blue-500 focus:bg-white focus:outline-none" />
            </div>
            <div>
              <label className="font-bold">Category</label>
              <select value={pCatId} onChange={(e) => setPCatId(e.target.value)} className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm focus:border-blue-500 focus:bg-white focus:outline-none">
                <option value="">Uncategorized</option>
                {(categoriesQ.data?.items ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="sm:col-span-3">
              <label className="font-bold">{km ? 'អ្នកផ្គត់ផ្គង់' : 'Supplier / vendor'}</label>
              <input value={pSupplier} onChange={(e) => setPSupplier(e.target.value)} placeholder={km ? 'ស្រេចចិត្ត' : 'Optional, e.g. THE COCA-COLA COMPANY'} className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm focus:border-blue-500 focus:bg-white focus:outline-none" />
            </div>
          </div>
          <ProductAccountFields value={pAccts} onChange={setPAccts} />
          <FacebookImageUploader
            value={pImage}
            onChange={setPImage}
            defaultLayout="fb_square"
            km={km}
            label={km ? 'រូបភាពមេ (Main Image)' : 'Main Product Image'}
          />

          {/* Sub-Images Gallery (up to 8 extra angles shown on shared product link) */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Icon name="photo_library" className="text-[17px] text-blue-600" />
                <span className="text-xs font-bold text-slate-900">
                  {km ? `រូបភាពបន្ថែម (${pGallery.length}/8)` : `Additional Sub-Images (${pGallery.length}/8)`}
                </span>
              </div>
              {pGallery.length < 8 && (
                <button
                  type="button"
                  onClick={() => setAddingSubImage((v) => !v)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  <Icon name={addingSubImage ? 'close' : 'add_a_photo'} className="text-[15px]" />
                  {addingSubImage ? (km ? 'បិទ' : 'Close') : (km ? '+ បន្ថែមរូបភាព' : '+ Add Sub-Image')}
                </button>
              )}
            </div>

            {addingSubImage && (
              <div className="rounded-xl border border-blue-200 bg-white p-3">
                <FacebookImageUploader
                  value=""
                  onChange={(url) => {
                    if (url) {
                      setPGallery((prev) => (prev.includes(url) || prev.length >= 8 ? prev : [...prev, url]));
                      setAddingSubImage(false);
                    }
                  }}
                  defaultLayout="fb_square"
                  km={km}
                  label={km ? 'ថត ឬផ្ទុកឡើងរូបភាពបន្ថែម' : 'Take Photo or Upload Sub-Image'}
                />
              </div>
            )}

            {pGallery.length > 0 ? (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {pGallery.map((url, idx) => (
                  <div key={`${url}-${idx}`} className="group relative aspect-square overflow-hidden rounded-xl border border-slate-200 bg-white">
                    <img src={url} alt={`Sub ${idx + 1}`} className="h-full w-full object-cover" />
                    <div className="absolute inset-x-1 bottom-1 flex items-center justify-between gap-1">
                      <button
                        type="button"
                        title={km ? 'ដាក់ជារូបភាពមេ' : 'Set as Main Image'}
                        onClick={() => {
                          const prevMain = pImage;
                          setPImage(url);
                          setPGallery((prev) => {
                            const next = prev.filter((_, i) => i !== idx);
                            return prevMain ? [prevMain, ...next] : next;
                          });
                        }}
                        className="flex h-6 items-center gap-0.5 rounded-md bg-slate-900/80 px-1.5 text-[10px] font-semibold text-white hover:bg-blue-600"
                      >
                        <Icon name="star" className="text-[12px]" /> Main
                      </button>
                      <button
                        type="button"
                        title={km ? 'លុប' : 'Remove'}
                        onClick={() => setPGallery((prev) => prev.filter((_, i) => i !== idx))}
                        className="flex h-6 w-6 items-center justify-center rounded-md bg-red-600/90 text-white hover:bg-red-700"
                      >
                        <Icon name="close" className="text-[13px]" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              !addingSubImage && (
                <p className="text-[11px] text-slate-500">
                  {km
                    ? 'បន្ថែមរូបភាពច្រើនជ្រុង (ខាងមុខ ខាងក្រោយ កញ្ចប់) ដើម្បីឱ្យអតិថិជនមើលបានច្បាស់ពេលចែករំលែកតំណ។'
                    : 'Add extra angles (back label, packaging, details) so buyers can swipe through photos on the shared order link.'}
                </p>
              )
            )}
          </div>
          <textarea rows={2} value={pDesc} onChange={(e) => setPDesc(e.target.value)} placeholder="Product description…" className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm focus:border-blue-500 focus:bg-white focus:outline-none" />
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => (setProdModal(false), setEditingProdId(null))} className="h-10 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">{km ? 'បោះបង់' : 'Cancel'}</button>
            <button type="button" disabled={!pName.trim() || !pPrice || createProdMut.isPending} onClick={() => createProdMut.mutate()} className="h-10 rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
              {editingProdId ? (km ? 'រក្សាទុកការកែប្រែ' : 'Save Changes') : (km ? 'រក្សាទុកផលិតផល' : 'Save Product')}
            </button>
          </div>
        </div>
      </Modal>

      <LabelOcrModal
        open={ocrModal.open}
        initialMode={ocrModal.mode}
        onClose={() => setOcrModal((prev) => ({ ...prev, open: false }))}
        onApply={(fields: OcrExtractedFields) => {
          if (fields.nameEn) setPName(fields.nameEn);
          if (fields.nameKm) setPNameKm(fields.nameKm);
          if (fields.barcode) setPBarcode(fields.barcode);
          if (fields.unit) setPUnit(fields.unit);
          if (fields.description) {
            setPDesc((prev) => (prev.trim() ? `${prev.trim()}\n${fields.description}` : fields.description!));
          }
          toast.success(km ? 'បានបំពេញទិន្នន័យពី OCR — សូមពិនិត្យ និងបញ្ចូលតម្លៃលក់!' : 'OCR fields applied — please review and enter selling price!');
        }}
      />
    </>
  );
}
