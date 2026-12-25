import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Modal } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import type { ScannedProductMatch } from './ProductScanner';

export function QuickAddProductModal({
  open,
  onClose,
  initialBarcode,
  initialFormat,
  suggestedSku,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  initialBarcode: string;
  initialFormat?: string;
  suggestedSku?: string;
  onCreated?: (product: ScannedProductMatch) => void;
}) {
  const { km } = useI18n();
  const activeCompany = useActiveCompany();
  const qc = useQueryClient();

  const [barcode, setBarcode] = useState(initialBarcode);
  const [sku, setSku] = useState(suggestedSku ?? '');
  const [name, setName] = useState('');
  const [nameKm, setNameKm] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [sellingPrice, setSellingPrice] = useState('');
  const [purchaseCost, setPurchaseCost] = useState('');
  const [unit, setUnit] = useState('pcs');
  const [taxClass, setTaxClass] = useState<'STANDARD_10' | 'EXEMPT' | 'ZERO_RATED'>('STANDARD_10');
  const [supplierName, setSupplierName] = useState('');
  const [initialStock, setInitialStock] = useState('0');

  useEffect(() => {
    if (open) {
      setBarcode(initialBarcode);
      setSku(suggestedSku ?? '');
      setName('');
      setNameKm('');
      setSellingPrice('');
      setPurchaseCost('');
      setInitialStock('0');
    }
  }, [open, initialBarcode, suggestedSku]);

  const categoriesQ = useQuery({
    queryKey: ['commerce', 'categories', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; name: string }[] }>('/commerce/categories'),
    enabled: open,
  });

  const createMut = useMutation({
    mutationFn: () =>
      api<{ product: ScannedProductMatch }>('/commerce/products/quick-register', {
        method: 'POST',
        body: {
          barcode: barcode.trim() || null,
          barcodeFormat: initialFormat || null,
          sku: sku.trim() || null,
          name: name.trim(),
          nameKm: nameKm.trim() || null,
          categoryId: categoryId || null,
          sellingPrice: Number(sellingPrice || 0),
          purchaseCost: purchaseCost ? Number(purchaseCost) : null,
          unit: unit.trim() || 'pcs',
          taxClass,
          supplierName: supplierName.trim() || null,
          initialStock: Math.max(0, parseInt(initialStock || '0', 10) || 0),
        },
      }),
    onSuccess: (res) => {
      toast.success(km ? `បានបង្កើតផលិតផល "${res.product.name}"` : `Registered "${res.product.name}"`);
      void qc.invalidateQueries({ queryKey: ['commerce'] });
      void qc.invalidateQueries({ queryKey: ['me', 'nav-counts'] });
      onCreated?.({
        ...res.product,
        availableQty: Math.max(0, (res.product.stockQty ?? 0) - (res.product.reservedQty ?? 0)),
      });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const fieldCls = 'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={km ? 'ចុះឈ្មោះផលិតផលរហ័ស (Quick Add)' : 'Quick Add Product'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {km ? 'បោះបង់' : 'Cancel'}
          </Button>
          <Button
            variant="primary"
            icon="check"
            loading={createMut.isPending}
            disabled={!name.trim() || sellingPrice === ''}
            onClick={() => createMut.mutate()}
          >
            {km ? 'រក្សាទុក & ប្រើភ្លាម' : 'Save & Use Product'}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'Barcode (បានស្កេន)' : 'Scanned Barcode'}</span>
          <input value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="EAN / UPC / Code 128" className={fieldCls} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-600">SKU ({km ? 'បង្កើតស្វ័យប្រវត្តិបើទទេ' : 'auto if blank'})</span>
          <input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="SKU-..." className={fieldCls} />
        </label>
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ឈ្មោះផលិតផល *' : 'Product Name *'}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={km ? 'ឧ. កាហ្វេអារ៉ាប៊ីកា 250g' : 'e.g. Arabica Coffee 250g'} className={fieldCls} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'តម្លៃលក់ ($) *' : 'Selling Price ($) *'}</span>
          <input type="number" step="0.01" min="0" value={sellingPrice} onChange={(e) => setSellingPrice(e.target.value)} placeholder="0.00" className={fieldCls} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'តម្លៃដើម ($)' : 'Cost Price ($)'}</span>
          <input type="number" step="0.01" min="0" value={purchaseCost} onChange={(e) => setPurchaseCost(e.target.value)} placeholder="0.00" className={fieldCls} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ប្រភេទ' : 'Category'}</span>
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={fieldCls}>
            <option value="">{km ? '— គ្មានប្រភេទ —' : '— Uncategorized —'}</option>
            {(categoriesQ.data?.items ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ឯកតា' : 'Unit'}</span>
          <select value={unit} onChange={(e) => setUnit(e.target.value)} className={fieldCls}>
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
              <option key={u.code} value={u.code}>
                {u.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ពន្ធ (VAT)' : 'Tax Class'}</span>
          <select value={taxClass} onChange={(e) => setTaxClass(e.target.value as typeof taxClass)} className={fieldCls}>
            <option value="STANDARD_10">VAT 10% (Standard)</option>
            <option value="EXEMPT">Tax Exempt</option>
            <option value="ZERO_RATED">Zero Rated (0%)</option>
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ស្តុកដំបូង' : 'Opening Stock'}</span>
          <input type="number" min="0" value={initialStock} onChange={(e) => setInitialStock(e.target.value)} className={fieldCls} />
          <span className="mt-1 block text-[11px] text-slate-500">
            {km ? 'ទុក 0 ហើយប្រើ "ស្កេនទទួលស្តុក"។ ស្តុកដំបូងទាមទារសិទ្ធិអនុម័តស្តុក។' : 'Leave 0 and use Scan to Receive. Opening stock needs inventory approval rights.'}
          </span>
        </label>
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'អ្នកផ្គត់ផ្គង់ (ស្រេចចិត្ត)' : 'Supplier (optional)'}</span>
          <input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} placeholder={km ? 'ឈ្មោះអ្នកផ្គត់ផ្គង់' : 'Supplier name'} className={fieldCls} />
        </label>
      </div>
    </Modal>
  );
}
