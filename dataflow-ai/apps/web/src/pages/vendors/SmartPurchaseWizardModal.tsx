import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon, Modal } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { useTaxMode } from '@/components/commerce/VatChoice';

interface LineDraft {
  key: number;
  productId: string | null;
  sku: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
}

const inputCls =
  'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-[13.5px] text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15';

const money = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function SmartPurchaseWizardModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const taxMode = useTaxMode();

  const [purchaseType, setPurchaseType] = useState<'INVENTORY' | 'EXPENSE' | 'SERVICE' | 'FIXED_ASSET'>('INVENTORY');
  const [vendorId, setVendorId] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [paymentMode, setPaymentMode] = useState<'IMMEDIATE' | 'CREDIT' | 'PARTIAL' | 'ADVANCE'>('CREDIT');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'BANK_TRANSFER' | 'KHQR' | 'CHECK'>('BANK_TRANSFER');
  const [paidNowAmount, setPaidNowAmount] = useState('');
  const [receiveNow, setReceiveNow] = useState(true);
  const [vendorInvoiceRef, setVendorInvoiceRef] = useState('');
  const [vat, setVat] = useState<number>(0);
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([{ key: 1, productId: null, sku: null, description: '', quantity: '1', unitPrice: '' }]);

  const vendorsQ = useQuery({
    queryKey: ['procurement', 'vendors', company?.id],
    queryFn: () => api<{ items: { id: string; vendorCode: string; companyName: string; paymentTermsDays: number }[] }>('/procurement/vendors'),
    enabled: open && Boolean(company?.id),
  });
  const productsQ = useQuery({
    queryKey: ['commerce', 'products', 'wizard', company?.id],
    queryFn: () => api<{ items: { id: string; sku: string; name: string; nameKm: string | null; purchaseCost: number | null; sellingPrice: number }[] }>('/commerce/products'),
    enabled: open && Boolean(company?.id),
  });
  const warehousesQ = useQuery({
    queryKey: ['commerce', 'warehouses', 'wizard', company?.id],
    queryFn: () => api<{ items: { id: string; code: string; name: string; isDefault?: boolean }[] }>('/commerce/warehouses'),
    enabled: open && Boolean(company?.id),
  });

  const vendors = vendorsQ.data?.items ?? [];
  const products = productsQ.data?.items ?? [];
  const warehouses = warehousesQ.data?.items ?? [];
  const vatRate = taxMode.data?.mode === 'NO_VAT' ? 0 : vat;

  const subtotal = useMemo(() => lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0), 0), [lines]);
  const taxAmount = Math.round(subtotal * vatRate) / 100;
  const total = Math.round((subtotal + taxAmount) * 100) / 100;

  // Live accounting preview for transparency (simple business summary + GL lines)
  const glPreview = useMemo(() => {
    if (purchaseType === 'INVENTORY' && !receiveNow) {
      return [
        { side: 'Note', label: t('Purchase Order only (Non-posting — no GL entry until goods arrive)', 'ប័ណ្ណបញ្ជាទិញប៉ុណ្ណោះ (មិនទាន់ចូលគណនេយ្យរហូតដល់ទទួលទំនិញ)'), amt: money(total) },
      ];
    }
    const drLabel =
      purchaseType === 'INVENTORY'
        ? t('Inventory (1200)', 'ស្តុកទំនិញ (1200)')
        : purchaseType === 'FIXED_ASSET'
          ? t('Fixed Assets (1500)', 'ទ្រព្យសកម្មរយៈពេលវែង (1500)')
          : t('Operating Expense (5100)', 'ចំណាយប្រតិបត្តិការ (5100)');
    const crLabel =
      paymentMode === 'IMMEDIATE'
        ? paymentMethod === 'CASH'
          ? t('Cash on Hand (1000)', 'សាច់ប្រាក់ (1000)')
          : t('Bank Account (1010)', 'គណនីធនាគារ (1010)')
        : t('Accounts Payable (2000)', 'គណនីត្រូវបង់ A/P (2000)');
    return [
      { side: 'Dr', label: drLabel, amt: money(taxMode.data?.mode === 'NO_VAT' ? total : subtotal) },
      ...(taxMode.data?.mode !== 'NO_VAT' && taxAmount > 0 ? [{ side: 'Dr', label: t('Input VAT Receivable (1300)', 'អាករ VAT ទិញ (1300)'), amt: money(taxAmount) }] : []),
      { side: 'Cr', label: crLabel, amt: money(total) },
    ];
  }, [purchaseType, receiveNow, paymentMode, paymentMethod, subtotal, taxAmount, total, taxMode.data?.mode, t]);

  const setLine = (key: number, patch: Partial<LineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const submit = useMutation({
    mutationFn: () =>
      api<{ flow: string; po?: { poNumber: string } | null; bill?: { billNumber: string } | null; payment?: { paymentNumber: string } | null }>('/procurement/smart-purchase', {
        method: 'POST',
        body: {
          purchaseType,
          vendorId: vendorId || null,
          vendorName: vendorName.trim(),
          warehouseId: warehouseId || null,
          paymentMode,
          paymentMethod,
          paidNowAmount: Number(paidNowAmount) || 0,
          receiveNow,
          vendorInvoiceRef: vendorInvoiceRef.trim() || null,
          taxRatePct: vatRate,
          dueDate: dueDate || null,
          notes: notes.trim() || null,
          items: lines.map((l) => ({
            productId: l.productId,
            sku: l.sku,
            description: l.description.trim(),
            quantity: Number(l.quantity) || 1,
            unitPrice: Number(l.unitPrice) || 0,
          })),
        },
      }),
    onSuccess: (r) => {
      const refs = [r.po?.poNumber, r.bill?.billNumber, r.payment?.paymentNumber].filter(Boolean).join(' · ');
      toast.success(t(`Purchase recorded (${refs || r.flow})`, `បានកត់ត្រាការទិញ (${refs || r.flow})`));
      void qc.invalidateQueries({ queryKey: ['procurement'] });
      void qc.invalidateQueries({ queryKey: ['commerce'] });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const valid = Boolean(vendorName.trim() && lines.every((l) => l.description.trim() && Number(l.quantity) >= 1 && l.unitPrice !== '' && Number(l.unitPrice) >= 0));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('New Smart Purchase', 'ការទិញថ្មី (Smart Purchase)')}
      wide
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <div className="text-left">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{t('Total Amount', 'ទឹកប្រាក់សរុប')}</div>
            <div className="font-metric-display text-[20px] font-bold text-slate-900">{money(total)}</div>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="h-10 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-600 hover:bg-slate-50">
              {t('Cancel', 'បោះបង់')}
            </button>
            <button
              type="button"
              disabled={!valid || submit.isPending}
              onClick={() => submit.mutate()}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-5 text-sm font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
            >
              <Icon name={submit.isPending ? 'progress_activity' : 'check_circle'} className={cx('text-[18px]', submit.isPending && 'animate-spin')} />
              {t('Confirm Purchase', 'បញ្ជាក់ការទិញ')}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4 text-[13px]">
        {/* 1. Purchase type */}
        <div>
          <div className="mb-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">1. {t('What are you buying?', 'តើអ្នកកំពុងទិញអ្វី?')}</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                ['INVENTORY', 'inventory_2', t('Inventory', 'ស្តុកទំនិញ'), t('Stock for resale', 'ទំនិញសម្រាប់លក់')],
                ['EXPENSE', 'receipt_long', t('Expense', 'ចំណាយ'), t('Rent, utilities, supplies', 'ជួល ភ្លើង សម្ភារៈ')],
                ['SERVICE', 'handyman', t('Service', 'សេវាកម្ម'), t('Repairs, consulting', 'ជួសជុល ប្រឹក្សា')],
                ['FIXED_ASSET', 'devices', t('Fixed Asset', 'ទ្រព្យសកម្ម'), t('Equipment, vehicles', 'ឧបករណ៍ យានយន្ត')],
              ] as const
            ).map(([k, icon, label, hint]) => (
              <button
                key={k}
                type="button"
                onClick={() => setPurchaseType(k)}
                className={cx(
                  'flex flex-col items-start gap-0.5 rounded-2xl border p-2.5 text-left transition',
                  purchaseType === k ? 'border-blue-600 bg-blue-50/70 ring-2 ring-blue-600/15' : 'border-slate-200 bg-white hover:bg-slate-50',
                )}
              >
                <Icon name={icon} className={cx('text-[20px]', purchaseType === k ? 'text-blue-600' : 'text-slate-400')} />
                <span className="font-bold text-slate-900">{label}</span>
                <span className="text-[11px] text-slate-500">{hint}</span>
              </button>
            ))}
          </div>
        </div>

        {/* 2. Vendor + Warehouse + Invoice Ref */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">2. {t('Vendor / Supplier', 'អ្នកផ្គត់ផ្គង់')}</label>
            <select
              className={inputCls}
              value={vendorId}
              onChange={(e) => {
                const v = vendors.find((x) => x.id === e.target.value);
                setVendorId(e.target.value);
                if (v) setVendorName(v.companyName);
              }}
            >
              <option value="">{t('— Pick saved vendor or type below —', '— ជ្រើសអ្នកផ្គត់ផ្គង់ ឬវាយខាងក្រោម —')}</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.companyName} ({v.vendorCode})
                </option>
              ))}
            </select>
            <input
              className={cx(inputCls, 'mt-1.5 h-9')}
              value={vendorName}
              onChange={(e) => setVendorName(e.target.value)}
              placeholder={t('Vendor / Supplier name *', 'ឈ្មោះអ្នកផ្គត់ផ្គង់ *')}
            />
          </div>
          {purchaseType === 'INVENTORY' && (
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">{t('Warehouse / Branch', 'ឃ្លាំង / សាខា')}</label>
              <select className={inputCls} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                <option value="">{t('Main / Default warehouse', 'ឃ្លាំងលំនាំដើម')}</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.code})
                  </option>
                ))}
              </select>
              <label className="mt-2 flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={receiveNow} onChange={(e) => setReceiveNow(e.target.checked)} />
                {t('Goods arrived with bill (Receive now)', 'ទំនិញមកដល់ជាមួយវិក្កយបត្រ (ទទួលឥឡូវ)')}
              </label>
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">{t('Vendor Invoice # & Due Date', 'លេខវិក្កយបត្រ & ថ្ងៃកំណត់')}</label>
            <input className={inputCls} value={vendorInvoiceRef} onChange={(e) => setVendorInvoiceRef(e.target.value)} placeholder={t('e.g. INV-9921 (optional)', 'ឧ. INV-9921 (ស្រេចចិត្ត)')} />
            <input type="date" className={cx(inputCls, 'mt-1.5 h-9')} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </div>
        </div>

        {/* 3. Line Items */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">3. {t('Items / Services', 'ទំនិញ / សេវាកម្ម')}</span>
            <button
              type="button"
              onClick={() => setLines((ls) => [...ls, { key: Date.now(), productId: null, sku: null, description: '', quantity: '1', unitPrice: '' }])}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-bold text-blue-700 hover:bg-blue-100"
            >
              <Icon name="add" className="text-[15px]" /> {t('Add line', 'បន្ថែមជួរ')}
            </button>
          </div>
          <div className="space-y-2">
            {lines.map((l) => (
              <div key={l.key} className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50/50 p-2.5 sm:grid-cols-[1.4fr_1.4fr_76px_100px_32px]">
                <select
                  className={cx(inputCls, 'h-9')}
                  value={l.productId ?? ''}
                  onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    setLine(
                      l.key,
                      p
                        ? { productId: p.id, sku: p.sku, description: km && p.nameKm ? p.nameKm : p.name, unitPrice: String(p.purchaseCost ?? p.sellingPrice ?? 0) }
                        : { productId: null, sku: null },
                    );
                  }}
                >
                  <option value="">{t('Custom item / expense', 'បញ្ចូលដោយផ្ទាល់')}</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.sku} · {km && p.nameKm ? p.nameKm : p.name}
                    </option>
                  ))}
                </select>
                <input className={cx(inputCls, 'h-9')} value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} placeholder={t('Description *', 'បរិយាយ *')} />
                <input className={cx(inputCls, 'h-9 text-right')} inputMode="numeric" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value.replace(/\D/g, '') })} placeholder="Qty" />
                <input className={cx(inputCls, 'h-9 text-right')} inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(l.key, { unitPrice: e.target.value.replace(/[^0-9.]/g, '') })} placeholder="Cost $" />
                {lines.length > 1 ? (
                  <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="flex h-9 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                    <Icon name="close" className="text-[17px]" />
                  </button>
                ) : (
                  <span />
                )}
              </div>
            ))}
          </div>
        </div>

        {/* 4. Payment & Tax */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">4. {t('Payment mode', 'របៀបទូទាត់')}</label>
            <select className={inputCls} value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as typeof paymentMode)}>
              <option value="CREDIT">{t('Credit (Pay later — A/P)', 'ជំពាក់ (បង់ពេលក្រោយ — A/P)')}</option>
              <option value="IMMEDIATE">{t('Immediate (Paid now)', 'បង់ភ្លាមឥឡូវនេះ')}</option>
              <option value="PARTIAL">{t('Partial payment now', 'បង់មួយផ្នែកឥឡូវ')}</option>
              <option value="ADVANCE">{t('Advance / Deposit', 'បង់ប្រាក់កក់មុន')}</option>
            </select>
          </div>
          {paymentMode !== 'CREDIT' && (
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">{t('Method & Amount Paid', 'វិធីបង់ & ទឹកប្រាក់')}</label>
              <div className="flex gap-1.5">
                <select className={cx(inputCls, 'w-1/2')} value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}>
                  <option value="BANK_TRANSFER">{t('Bank', 'ធនាគារ')}</option>
                  <option value="CASH">{t('Cash', 'សាច់ប្រាក់')}</option>
                  <option value="KHQR">KHQR</option>
                  <option value="CHECK">{t('Check', 'មូលប្បទានប័ត្រ')}</option>
                </select>
                {(paymentMode === 'PARTIAL' || paymentMode === 'ADVANCE') && (
                  <input className={cx(inputCls, 'w-1/2 text-right')} inputMode="decimal" value={paidNowAmount} onChange={(e) => setPaidNowAmount(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="$ Paid" />
                )}
              </div>
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">{t('Input VAT', 'អាករ VAT ទិញ')}</label>
            {taxMode.data?.mode === 'NO_VAT' ? (
              <div className="flex h-10 items-center rounded-xl bg-slate-100 px-3 text-xs font-semibold text-slate-500">{t('No VAT (Company setting)', 'គ្មានអតប (តាមក្រុមហ៊ុន)')}</div>
            ) : (
              <select className={inputCls} value={String(vatRate)} onChange={(e) => setVat(Number(e.target.value))}>
                <option value="0">{t('No VAT (0%)', 'គ្មានអតប (0%)')}</option>
                <option value={String(taxMode.data?.defaultVatRate ?? 10)}>{t(`VAT ${taxMode.data?.defaultVatRate ?? 10}%`, `អតប ${taxMode.data?.defaultVatRate ?? 10}%`)}</option>
              </select>
            )}
          </div>
        </div>

        <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('Notes or delivery instructions (optional)', 'កំណត់ចំណាំ (ស្រេចចិត្ត)')} />

        {/* 5. Transaction & GL Preview */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
          <div className="mb-1.5 flex items-center justify-between text-xs font-bold text-slate-700">
            <span className="inline-flex items-center gap-1.5">
              <Icon name="account_balance" className="text-[16px] text-blue-600" />
              {t('Accounting Preview (Automatic Double-Entry)', 'មើលជាមុនការកត់ត្រាគណនេយ្យ (ស្វ័យប្រវត្តិ)')}
            </span>
            <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10.5px] text-blue-800">
              {purchaseType === 'INVENTORY' ? (receiveNow ? 'PO → GRN → Bill' : 'PO Only (Non-posting)') : 'Direct Bill / Expense'}
            </span>
          </div>
          <div className="divide-y divide-slate-200/70 text-xs">
            {glPreview.map((row, idx) => (
              <div key={idx} className="flex items-center justify-between py-1">
                <span className="flex items-center gap-2">
                  <span className={cx('w-9 font-code-mono font-bold', row.side === 'Dr' ? 'text-indigo-700' : row.side === 'Cr' ? 'text-emerald-700' : 'text-slate-500')}>{row.side}</span>
                  <span className="text-slate-700">{row.label}</span>
                </span>
                <span className="font-code-mono font-semibold text-slate-900">{row.amt}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
