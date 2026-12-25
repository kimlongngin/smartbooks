import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, EmptyState, Icon } from '@/components/ui';
import { api, errorMessage, uploadFile } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { ProductScanner, type ScannedProductMatch } from './ProductScanner';
import { QuickAddProductModal } from './QuickAddProductModal';

type ToolTab = 'receive' | 'count' | 'labels' | 'import' | 'insights';

interface ReceiveDraftLine {
  productId: string;
  sku: string;
  barcode: string | null;
  name: string;
  quantity: number;
  unitCost: string;
  batchNumber: string;
  expiryDate: string;
}

interface CountSession {
  id: string;
  sessionNumber: string;
  warehouse: string;
  status: string;
  notes: string | null;
  createdByName: string | null;
  approvedByName: string | null;
  createdAt: string;
  lines: {
    id: string;
    productId: string;
    sku: string;
    barcode: string | null;
    productName: string;
    expectedQty: number;
    countedQty: number;
    variance: number;
    notes: string | null;
  }[];
}

interface ImportPreview {
  totalRows: number;
  createCount: number;
  updateCount: number;
  errorCount: number;
  rows: { rowIndex: number; action: 'CREATE' | 'UPDATE' | 'ERROR'; sku: string; barcode: string | null; name: string; sellingPrice: number; error?: string }[];
  errors?: { rowIndex: number; sku: string; barcode: string | null; name: string; error: string }[];
}

interface InventoryInsights {
  period: { from: string; to: string };
  stockReceived: { receipts: number; units: number; valueUsd: number };
  adjustments: { movements: number; unitsAdded: number; unitsRemoved: number; valueUsd: number };
  lowStock: { count: number; items: { id: string; sku: string; name: string; available: number; threshold: number }[] };
  stockAccuracy: { countedLines: number; exactLines: number; lineAccuracyPct: number | null; unitAccuracyPct: number | null; absVarianceUnits: number };
  inventoryValuationUsd: number;
  salesByProduct: { productId: string | null; name: string; quantity: number; revenueUsd: number }[];
  salesTrend: { day: string; quantity: number; revenueUsd: number }[];
  definitions: Record<string, string>;
}

const IMPORT_FIELDS: { key: string; label: string; labelKm: string; required?: boolean }[] = [
  { key: 'name', label: 'Product name', labelKm: 'ឈ្មោះផលិតផល', required: true },
  { key: 'sku', label: 'SKU', labelKm: 'SKU' },
  { key: 'barcode', label: 'Barcode', labelKm: 'Barcode' },
  { key: 'sellingPrice', label: 'Selling price', labelKm: 'តម្លៃលក់' },
  { key: 'purchaseCost', label: 'Cost price', labelKm: 'តម្លៃដើម' },
  { key: 'category', label: 'Category', labelKm: 'ប្រភេទ' },
  { key: 'unit', label: 'Unit', labelKm: 'ឯកតា' },
  { key: 'nameKm', label: 'Khmer name', labelKm: 'ឈ្មោះខ្មែរ' },
  { key: 'taxClass', label: 'Tax class', labelKm: 'ប្រភេទពន្ធ' },
  { key: 'supplierName', label: 'Supplier', labelKm: 'អ្នកផ្គត់ផ្គង់' },
];

/** Excel/CSV formula-injection safe CSV cell. */
const csvCell = (v: unknown) => {
  let t = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

interface CatalogMini {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  sellingPrice: number;
  currency: string;
  stockQty: number;
}

const safeRandomId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function ScanInventoryWorkbench() {
  const { km } = useI18n();
  const activeCompany = useActiveCompany();
  const qc = useQueryClient();
  const [tool, setTool] = useState<ToolTab>('receive');
  const [quickAdd, setQuickAdd] = useState<{ open: boolean; barcode: string; format?: string; suggestedSku?: string }>({ open: false, barcode: '' });

  // ── Scan-to-Receive state ──
  const [recWarehouse, setRecWarehouse] = useState('Main Warehouse');
  const [recSupplier, setRecSupplier] = useState('');
  const [recPoRef, setRecPoRef] = useState('');
  const [recNotes, setRecNotes] = useState('');
  const [recLines, setRecLines] = useState<ReceiveDraftLine[]>([]);
  // One idempotency key per receipt draft (renewed after a confirmed receipt), so retries never add stock twice.
  const receiptKeyRef = useRef(`gr-${safeRandomId()}`);

  // ── Scan-to-Count state ──
  const [countWarehouse, setCountWarehouse] = useState('Main Warehouse');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  // ── Labels state ──
  const [labelPaper, setLabelPaper] = useState<'A4_SHEET' | 'THERMAL_50X30'>('A4_SHEET');
  const [labelMode, setLabelMode] = useState<'BARCODE' | 'QR' | 'BOTH'>('BARCODE');
  const [labelShowPrice, setLabelShowPrice] = useState(true);
  const [labelCopies, setLabelCopies] = useState<Record<string, number>>({});
  const [printingLabels, setPrintingLabels] = useState(false);
  const [labelPdfUrl, setLabelPdfUrl] = useState<string | null>(null);

  // ── Import state ──
  const [importData, setImportData] = useState<{
    columns: string[];
    mapping: Record<string, string | undefined>;
    rawRows: Record<string, unknown>[];
    preview: ImportPreview;
  } | null>(null);
  const [parsingFile, setParsingFile] = useState(false);
  const [importResult, setImportResult] = useState<ImportPreview & { committed: { created: number; updated: number; errors: number } } | null>(null);
  // Only mapped columns are sent back, keeping large files inside the request size limit.
  const mappedRows = useMemo(() => {
    if (!importData) return [];
    const cols = [...new Set(Object.values(importData.mapping).filter((c): c is string => Boolean(c)))];
    return importData.rawRows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
  }, [importData]);
  const insightsQ = useQuery({
    queryKey: ['commerce', 'inventory-insights', activeCompany?.id],
    queryFn: () => api<InventoryInsights>('/commerce/inventory/insights'),
    enabled: tool === 'insights',
  });

  const productsQ = useQuery({
    queryKey: ['commerce', 'products', activeCompany?.id, 'labels'],
    queryFn: () => api<{ items: CatalogMini[] }>('/commerce/products'),
    enabled: tool === 'labels',
  });

  const receiptsQ = useQuery({
    queryKey: ['commerce', 'goods-receipts', activeCompany?.id],
    queryFn: () =>
      api<{ items: { id: string; receiptNumber: string; supplierName: string | null; warehouse: string; createdByName: string | null; createdAt: string; lines: { id: string; quantity: number }[] }[] }>(
        '/commerce/inventory/goods-receipts',
      ),
    enabled: tool === 'receive',
  });

  const sessionsQ = useQuery({
    queryKey: ['commerce', 'count-sessions', activeCompany?.id],
    queryFn: () => api<{ items: CountSession[] }>('/commerce/inventory/count-sessions'),
    enabled: tool === 'count',
  });

  const activeSession = (sessionsQ.data?.items ?? []).find((s) => s.id === activeSessionId) ?? (sessionsQ.data?.items ?? []).find((s) => s.status === 'IN_PROGRESS') ?? null;

  // ── Mutations ──
  const confirmReceiptMut = useMutation({
    mutationFn: () =>
      api('/commerce/inventory/goods-receipts', {
        method: 'POST',
        body: {
          warehouse: recWarehouse.trim() || 'Main Warehouse',
          supplierName: recSupplier.trim() || null,
          purchaseOrderRef: recPoRef.trim() || null,
          notes: recNotes.trim() || null,
          idempotencyKey: receiptKeyRef.current,
          lines: recLines.map((l) => ({
            productId: l.productId,
            quantity: l.quantity,
            unitCost: l.unitCost ? Number(l.unitCost) : null,
            batchNumber: l.batchNumber.trim() || null,
            expiryDate: l.expiryDate || null,
          })),
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានបញ្ជាក់ការទទួលស្តុកដោយជោគជ័យ!' : 'Goods receipt confirmed & stock updated!');
      receiptKeyRef.current = `gr-${safeRandomId()}`;
      setRecLines([]);
      setRecSupplier('');
      setRecPoRef('');
      setRecNotes('');
      void qc.invalidateQueries({ queryKey: ['commerce'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createSessionMut = useMutation({
    mutationFn: () => api<{ session: CountSession }>('/commerce/inventory/count-sessions', { method: 'POST', body: { warehouse: countWarehouse } }),
    onSuccess: (res) => {
      setActiveSessionId(res.session.id);
      toast.success(km ? `បានបង្កើតវគ្គរាប់ស្តុក ${res.session.sessionNumber}` : `Created count session ${res.session.sessionNumber}`);
      void qc.invalidateQueries({ queryKey: ['commerce', 'count-sessions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const scanCountLineMut = useMutation({
    mutationFn: (vars: { sessionId: string; productId: string; countedQty?: number; incrementBy?: number }) =>
      api(`/commerce/inventory/count-sessions/${vars.sessionId}/lines`, {
        method: 'POST',
        body: { productId: vars.productId, countedQty: vars.countedQty ?? 0, incrementBy: vars.incrementBy },
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['commerce', 'count-sessions'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const submitSessionMut = useMutation({
    mutationFn: (id: string) => api(`/commerce/inventory/count-sessions/${id}/submit`, { method: 'POST', body: {} }),
    onSuccess: () => {
      toast.success(km ? 'បានដាក់ស្នើសុំការត្រួតពិនិត្យ' : 'Stock count submitted for review');
      void qc.invalidateQueries({ queryKey: ['commerce', 'count-sessions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const approveSessionMut = useMutation({
    mutationFn: (id: string) => api<{ adjustedCount: number }>(`/commerce/inventory/count-sessions/${id}/approve`, { method: 'POST', body: {} }),
    onSuccess: (res) => {
      toast.success(km ? `បានអនុម័ត និងកែតម្រូវស្តុក (${res.adjustedCount} មុខ)` : `Approved! Posted ${res.adjustedCount} adjustment(s)`);
      void qc.invalidateQueries({ queryKey: ['commerce'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const commitImportMut = useMutation({
    mutationFn: () =>
      api<ImportPreview & { committed: { created: number; updated: number; errors: number } }>('/commerce/products/import/commit', {
        method: 'POST',
        body: { rows: mappedRows, mapping: importData!.mapping, commit: true },
      }),
    onSuccess: (res) => {
      setImportResult(res);
      const c = res.committed;
      toast.success(
        km
          ? `នាំចូលជោគជ័យ៖ បង្កើត ${c.created}, កែប្រែ ${c.updated}, កំហុស ${c.errors}`
          : `Import complete: ${c.created} created, ${c.updated} updated, ${c.errors} errors`,
      );
      setImportData(null);
      void qc.invalidateQueries({ queryKey: ['commerce'] });
      void qc.invalidateQueries({ queryKey: ['me', 'nav-counts'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const repreviewMut = useMutation({
    mutationFn: (mapping: Record<string, string | undefined>) =>
      api<ImportPreview>('/commerce/products/import/commit', {
        method: 'POST',
        body: {
          rows: importData!.rawRows.map((r) => {
            const cols = [...new Set(Object.values(mapping).filter((c): c is string => Boolean(c)))];
            return Object.fromEntries(cols.map((c) => [c, r[c]]));
          }),
          mapping,
          commit: false,
        },
      }),
    onSuccess: (preview, mapping) => setImportData((d) => (d ? { ...d, mapping, preview } : d)),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const downloadErrorReport = (errors: NonNullable<ImportPreview['errors']>) => {
    const lines = [['Row', 'SKU', 'Barcode', 'Name', 'Error'], ...errors.map((e) => [e.rowIndex, e.sku, e.barcode ?? '', e.name, e.error])];
    const blob = new Blob([`\ufeff${lines.map((l) => l.map(csvCell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `product-import-errors-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const addScannedToReceive = (p: ScannedProductMatch) => {
    setRecLines((prev) => {
      const existing = prev.find((l) => l.productId === p.id);
      if (existing) {
        return prev.map((l) => (l.productId === p.id ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          productId: p.id,
          sku: p.sku,
          barcode: p.barcode,
          name: p.name,
          quantity: 1,
          unitCost: p.purchaseCost != null ? String(p.purchaseCost) : '',
          batchNumber: '',
          expiryDate: '',
        },
      ];
    });
  };

  const handleUploadImportFile = async (file: File) => {
    setParsingFile(true);
    try {
      const data = await uploadFile<{ columns: string[]; suggestedMapping: Record<string, string | undefined>; rawRows: Record<string, unknown>[]; preview: ImportPreview }>(
        '/commerce/products/import/parse',
        file,
      );
      setImportResult(null);
      setImportData({
        columns: data.columns,
        mapping: data.suggestedMapping,
        rawRows: data.rawRows,
        preview: data.preview,
      });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setParsingFile(false);
    }
  };

  const handlePrintLabels = async () => {
    let items = Object.entries(labelCopies)
      .filter(([, copies]) => copies > 0)
      .map(([productId, copies]) => ({ productId, copies }));
    if (items.length === 0) {
      const prods = productsQ.data?.items ?? [];
      if (prods.length === 0) {
        toast.error(km ? 'មិនទាន់មានផលិតផលសម្រាប់បោះពុម្ពស្លាកទេ' : 'No products available to print labels');
        return;
      }
      const next: Record<string, number> = {};
      for (const p of prods) next[p.id] = 1;
      setLabelCopies(next);
      items = prods.map((p) => ({ productId: p.id, copies: 1 }));
    }
    setPrintingLabels(true);
    try {
      const csrfRaw = document.cookie.match(/(?:^|;\s*)df_csrf=([^;]+)/)?.[1] ?? '';
      const res = await fetch('/api/v1/commerce/products/labels/pdf', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': decodeURIComponent(csrfRaw),
          ...(activeCompany?.id ? { 'X-Company-Id': activeCompany.id } : {}),
        },
        body: JSON.stringify({ paper: labelPaper, mode: labelMode, showPrice: labelShowPrice, items }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed to generate label PDF');
      const blob = await res.blob();
      if (labelPdfUrl) URL.revokeObjectURL(labelPdfUrl);
      const url = URL.createObjectURL(blob);
      setLabelPdfUrl(url);
      // Do NOT pass 'noopener,noreferrer' for local blob: URLs — browsers strip origin and block blob rendering
      window.open(url, '_blank');
      toast.success(km ? 'បានបង្កើត PDF ស្លាករួចរាល់!' : 'Labels PDF generated!');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPrintingLabels(false);
    }
  };

  const fieldCls = 'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none';

  return (
    <div className="space-y-4">
      <QuickAddProductModal
        open={quickAdd.open}
        onClose={() => setQuickAdd({ open: false, barcode: '' })}
        initialBarcode={quickAdd.barcode}
        initialFormat={quickAdd.format}
        suggestedSku={quickAdd.suggestedSku}
        onCreated={(p) => {
          if (tool === 'receive') addScannedToReceive(p);
          if (tool === 'count' && activeSession) {
            scanCountLineMut.mutate({ sessionId: activeSession.id, productId: p.id, incrementBy: 1 });
          }
        }}
      />

      {/* Sub-tool Switcher */}
      <div className="flex flex-wrap gap-2 rounded-2xl border border-slate-200 bg-white p-2">
        {(
          [
            { k: 'receive', icon: 'move_to_inbox', label: km ? 'ស្កេនទទួលស្តុក (Receive)' : 'Scan to Receive' },
            { k: 'count', icon: 'fact_check', label: km ? 'ស្កេនរាប់ស្តុក (Count)' : 'Scan to Count' },
            { k: 'labels', icon: 'qr_code_2', label: km ? 'បោះពុម្ពស្លាក Barcode / QR' : 'Barcode & QR Labels' },
            { k: 'import', icon: 'upload_file', label: km ? 'នាំចូល Excel / CSV' : 'Import Excel / CSV' },
            { k: 'insights', icon: 'monitoring', label: km ? 'សូចនាករស្តុក' : 'Inventory Insights' },
          ] as const
        ).map((t) => (
          <button
            key={t.k}
            type="button"
            onClick={() => setTool(t.k)}
            className={cx(
              'inline-flex h-10 items-center gap-2 rounded-xl px-4 text-sm font-semibold transition-colors',
              tool === t.k ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-700 hover:bg-blue-50 hover:text-blue-700',
            )}
          >
            <Icon name={t.icon} className="text-[18px]" />
            {t.label}
          </button>
        ))}
      </div>

      {/* ── 1. SCAN TO RECEIVE ── */}
      {tool === 'receive' && (
        <div className="space-y-4">
          <ProductScanner
            context="RECEIVE"
            onFound={(p) => addScannedToReceive(p)}
            onNotFound={({ code, format, suggestedSku }) => setQuickAdd({ open: true, barcode: code, format, suggestedSku })}
          />

          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ឃ្លាំងទទួល' : 'Warehouse'}</span>
                <input value={recWarehouse} onChange={(e) => setRecWarehouse(e.target.value)} className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'អ្នកផ្គត់ផ្គង់' : 'Supplier'}</span>
                <input value={recSupplier} onChange={(e) => setRecSupplier(e.target.value)} placeholder="Supplier name" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'លេខ PO (ស្រេចចិត្ត)' : 'PO Reference'}</span>
                <input value={recPoRef} onChange={(e) => setRecPoRef(e.target.value)} placeholder="PO-2026-..." className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'កំណត់ចំណាំ' : 'Notes'}</span>
                <input value={recNotes} onChange={(e) => setRecNotes(e.target.value)} placeholder="Delivery note..." className={fieldCls} />
              </label>
            </div>

            {recLines.length === 0 ? (
              <EmptyState icon="barcode_scanner" title={km ? 'ស្កេនផលិតផលដើម្បីទទួលស្តុក' : 'Scan products to build a goods receipt'} />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2.5">{km ? 'ផលិតផល' : 'Product'}</th>
                        <th className="px-3 py-2.5 w-28">{km ? 'ចំនួនទទួល' : 'Qty'}</th>
                        <th className="px-3 py-2.5 w-32">{km ? 'តម្លៃដើម ($)' : 'Unit Cost'}</th>
                        <th className="px-3 py-2.5 w-32">{km ? 'លេខ Lot/Batch' : 'Batch / Lot'}</th>
                        <th className="px-3 py-2.5 w-36">{km ? 'ផុតកំណត់' : 'Expiry Date'}</th>
                        <th className="px-3 py-2.5 w-12" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {recLines.map((l) => (
                        <tr key={l.productId}>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-slate-900">{l.name}</div>
                            <div className="font-code-mono text-[11px] text-slate-500">{l.sku}{l.barcode ? ` · ${l.barcode}` : ''}</div>
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              min={1}
                              value={l.quantity}
                              onChange={(e) =>
                                setRecLines((prev) => prev.map((x) => (x.productId === l.productId ? { ...x, quantity: Math.max(1, parseInt(e.target.value || '1', 10) || 1) } : x)))
                              }
                              className="h-9 w-24 rounded-lg border border-slate-200 px-2 text-sm font-bold"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              step="0.01"
                              min={0}
                              value={l.unitCost}
                              onChange={(e) => setRecLines((prev) => prev.map((x) => (x.productId === l.productId ? { ...x, unitCost: e.target.value } : x)))}
                              placeholder="0.00"
                              className="h-9 w-28 rounded-lg border border-slate-200 px-2 text-sm"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              value={l.batchNumber}
                              onChange={(e) => setRecLines((prev) => prev.map((x) => (x.productId === l.productId ? { ...x, batchNumber: e.target.value } : x)))}
                              placeholder="LOT-..."
                              className="h-9 w-28 rounded-lg border border-slate-200 px-2 text-xs"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="date"
                              value={l.expiryDate}
                              onChange={(e) => setRecLines((prev) => prev.map((x) => (x.productId === l.productId ? { ...x, expiryDate: e.target.value } : x)))}
                              className="h-9 w-34 rounded-lg border border-slate-200 px-2 text-xs"
                            />
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button type="button" onClick={() => setRecLines((prev) => prev.filter((x) => x.productId !== l.productId))} className="text-red-500 hover:text-red-700">
                              <Icon name="delete" className="text-[18px]" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between border-t border-slate-100 pt-3">
                  <span className="text-sm font-semibold text-slate-700">
                    {recLines.length} SKU(s) · {recLines.reduce((s, l) => s + l.quantity, 0)} {km ? 'ឯកតា' : 'units'}
                  </span>
                  <Button variant="teal" icon="check_circle" loading={confirmReceiptMut.isPending} onClick={() => confirmReceiptMut.mutate()}>
                    {km ? 'បញ្ជាក់ការទទួលស្តុក' : 'Confirm Stock Receipt'}
                  </Button>
                </div>
              </>
            )}
          </div>

          {(receiptsQ.data?.items ?? []).length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <h3 className="mb-2 text-sm font-bold text-slate-900">{km ? 'ប្រវត្តិទទួលស្តុកថ្មីៗ' : 'Recent Goods Receipts'}</h3>
              <div className="divide-y divide-slate-100 text-xs">
                {(receiptsQ.data?.items ?? []).slice(0, 8).map((r) => (
                  <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div>
                      <span className="font-code-mono font-bold text-blue-700">{r.receiptNumber}</span>
                      <span className="ml-2 text-slate-600">{r.warehouse}{r.supplierName ? ` · ${r.supplierName}` : ''}</span>
                    </div>
                    <div className="flex items-center gap-3 text-slate-500">
                      <span className="font-semibold text-emerald-700">+{r.lines.reduce((s, l) => s + l.quantity, 0)} units</span>
                      <span>{fmtDateTime(r.createdAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── 2. SCAN TO COUNT (PHYSICAL STOCK COUNT SESSIONS) ── */}
      {tool === 'count' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-end gap-2.5">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ឃ្លាំងរាប់ស្តុក' : 'Warehouse'}</span>
                <input value={countWarehouse} onChange={(e) => setCountWarehouse(e.target.value)} className="h-10 w-52 rounded-xl border border-slate-200 px-3 text-sm" />
              </label>
              <Button variant="primary" icon="add" loading={createSessionMut.isPending} onClick={() => createSessionMut.mutate()}>
                {km ? 'ចាប់ផ្តើមវគ្គរាប់ស្តុកថ្មី' : 'New Count Session'}
              </Button>
            </div>
            {(sessionsQ.data?.items ?? []).length > 0 && (
              <select
                value={activeSession?.id ?? ''}
                onChange={(e) => setActiveSessionId(e.target.value)}
                className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-800"
              >
                {(sessionsQ.data?.items ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.sessionNumber} · {s.warehouse} ({s.status})
                  </option>
                ))}
              </select>
            )}
          </div>

          {activeSession ? (
            <>
              {activeSession.status === 'IN_PROGRESS' && (
                <ProductScanner
                  context="COUNT"
                  onFound={(p) => scanCountLineMut.mutate({ sessionId: activeSession.id, productId: p.id, incrementBy: 1 })}
                  onNotFound={({ code, format, suggestedSku }) => setQuickAdd({ open: true, barcode: code, format, suggestedSku })}
                />
              )}

              <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-code-mono text-sm font-bold text-slate-900">{activeSession.sessionNumber}</span>
                    <span className="ml-2 rounded-md bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">{activeSession.status}</span>
                    <span className="ml-2 text-xs text-slate-500">{activeSession.warehouse}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {activeSession.status === 'IN_PROGRESS' && (
                      <Button variant="secondary" icon="send" loading={submitSessionMut.isPending} onClick={() => submitSessionMut.mutate(activeSession.id)}>
                        {km ? 'ដាក់ស្នើត្រួតពិនិត្យ' : 'Submit for Review'}
                      </Button>
                    )}
                    {/* Approval needs a submitted count and inventory APPROVE permission (checked on the server) */}
                    {activeSession.status === 'SUBMITTED' && (
                      <Button variant="teal" icon="verified" loading={approveSessionMut.isPending} onClick={() => approveSessionMut.mutate(activeSession.id)}>
                        {km ? 'អនុម័ត & កែតម្រូវស្តុក' : 'Approve Adjustments'}
                      </Button>
                    )}
                  </div>
                </div>

                {activeSession.lines.length === 0 ? (
                  <EmptyState icon="fact_check" title={km ? 'ស្កេនទំនិញដើម្បីរាប់ចំនួនជាក់ស្តែង' : 'Scan products to record physical counts'} />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 uppercase text-slate-500">
                        <tr>
                          <th className="px-3 py-2.5">{km ? 'ផលិតផល' : 'Product'}</th>
                          <th className="px-3 py-2.5 text-right">{km ? 'ស្តុកប្រព័ន្ធ' : 'Expected'}</th>
                          <th className="px-3 py-2.5 text-right">{km ? 'រាប់ជាក់ស្តែង' : 'Counted'}</th>
                          <th className="px-3 py-2.5 text-right">{km ? 'គម្លាត' : 'Variance'}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {activeSession.lines.map((l) => (
                          <tr key={l.id}>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-slate-900">{l.productName}</div>
                              <div className="font-code-mono text-[11px] text-slate-500">{l.sku}</div>
                            </td>
                            <td className="px-3 py-2 text-right font-code-mono font-semibold text-slate-700">{l.expectedQty}</td>
                            <td className="px-3 py-2 text-right">
                              {activeSession.status === 'IN_PROGRESS' ? (
                                <input
                                  type="number"
                                  min={0}
                                  defaultValue={l.countedQty}
                                  onBlur={(e) => {
                                    const next = Math.max(0, parseInt(e.target.value || '0', 10) || 0);
                                    if (next !== l.countedQty) {
                                      scanCountLineMut.mutate({ sessionId: activeSession.id, productId: l.productId, countedQty: next });
                                    }
                                  }}
                                  className="h-8 w-20 rounded-lg border border-slate-200 px-2 text-right font-code-mono text-sm font-bold"
                                />
                              ) : (
                                <span className="font-code-mono font-bold text-slate-900">{l.countedQty}</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-code-mono font-bold">
                              <span className={cx(l.variance === 0 ? 'text-emerald-600' : l.variance > 0 ? 'text-blue-600' : 'text-red-600')}>
                                {l.variance > 0 ? `+${l.variance}` : l.variance}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="rounded-2xl border border-slate-200 bg-white p-6">
              <EmptyState icon="fact_check" title={km ? 'ចុច "ចាប់ផ្តើមវគ្គរាប់ស្តុកថ្មី" ដើម្បីចាប់ផ្តើម' : 'Click "New Count Session" to start physical counting'} />
            </div>
          )}
        </div>
      )}

      {/* ── 3. BARCODE & QR LABEL PRINTING ── */}
      {tool === 'labels' && (() => {
        const prods = productsQ.data?.items ?? [];
        const totalLabels = Object.values(labelCopies).reduce((s, n) => s + (n > 0 ? n : 0), 0);
        const allSelected = prods.length > 0 && prods.every((p) => (labelCopies[p.id] ?? 0) > 0);
        const toggleSelectAll = () => {
          if (allSelected) {
            setLabelCopies({});
          } else {
            const next: Record<string, number> = {};
            for (const p of prods) next[p.id] = Math.max(1, labelCopies[p.id] ?? 1);
            setLabelCopies(next);
          }
        };
        return (
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <select value={labelPaper} onChange={(e) => setLabelPaper(e.target.value as typeof labelPaper)} className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold">
                  <option value="A4_SHEET">A4 Sheet (24 labels / page)</option>
                  <option value="THERMAL_50X30">Thermal Label Printer (50×30mm)</option>
                </select>
                <select value={labelMode} onChange={(e) => setLabelMode(e.target.value as typeof labelMode)} className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold">
                  <option value="BARCODE">Barcode (EAN-13 / Code 128)</option>
                  <option value="QR">QR Code Label</option>
                  <option value="BOTH">Barcode + QR Combined</option>
                </select>
                <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                  <input type="checkbox" checked={labelShowPrice} onChange={(e) => setLabelShowPrice(e.target.checked)} />
                  {km ? 'បង្ហាញតម្លៃ' : 'Show price'}
                </label>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" onClick={toggleSelectAll}>
                  {allSelected ? (km ? 'ដកការជ្រើសរើស' : 'Clear All') : (km ? 'ជ្រើសទាំងអស់ (១)' : 'Select All (1×)')}
                </Button>
                <Button variant="primary" icon="print" loading={printingLabels} onClick={() => void handlePrintLabels()}>
                  {km ? 'បង្កើត PDF ស្លាក' : 'Generate Labels PDF'}
                  {totalLabels > 0 ? ` (${totalLabels})` : ''}
                </Button>
              </div>
            </div>

            {labelPdfUrl && (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-900">
                    <Icon name="check_circle" className="text-[18px] text-emerald-600" />
                    {km ? 'មើលស្លាក PDF មុនបោះពុម្ព' : 'Generated Labels PDF Preview'}
                  </div>
                  <div className="flex items-center gap-2">
                    <a
                      href={labelPdfUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      <Icon name="open_in_new" className="text-[15px]" />
                      {km ? 'បើកផ្ទាំងថ្មី & បោះពុម្ព' : 'Open & Print'}
                    </a>
                    <a
                      href={labelPdfUrl}
                      download={`nexora-labels-${Date.now()}.pdf`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Icon name="download" className="text-[15px]" />
                      {km ? 'ទាញយក PDF' : 'Download PDF'}
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        URL.revokeObjectURL(labelPdfUrl);
                        setLabelPdfUrl(null);
                      }}
                      className="rounded-lg p-1 text-slate-500 hover:bg-slate-200/60"
                    >
                      <Icon name="close" className="text-[16px]" />
                    </button>
                  </div>
                </div>
                <iframe src={labelPdfUrl} title="Labels PDF Preview" className="h-80 w-full rounded-xl border border-slate-200 bg-white" />
              </div>
            )}

            {totalLabels === 0 && (
              <div className="rounded-xl border border-blue-100 bg-blue-50/70 px-3.5 py-2 text-xs text-blue-800">
                {km
                  ? 'សូមធីកផលិតផល ឬបង្កើនចំនួនស្លាក (> 0) រួចចុច "បង្កើត PDF ស្លាក"។'
                  : 'Check one or more products (or click Select All / +) to set Copies > 0, then click Generate Labels PDF.'}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 uppercase text-slate-500">
                  <tr>
                    <th className="w-10 px-3 py-2.5">
                      <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} aria-label="Select all products" className="h-4 w-4 rounded border-slate-300" />
                    </th>
                    <th className="px-3 py-2.5">{km ? 'ផលិតផល' : 'Product'}</th>
                    <th className="px-3 py-2.5">SKU / Barcode</th>
                    <th className="px-3 py-2.5 text-right">{km ? 'តម្លៃ' : 'Price'}</th>
                    <th className="px-3 py-2.5 text-right w-40">{km ? 'ចំនួនស្លាក' : 'Copies'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {prods.map((p) => {
                    const copies = labelCopies[p.id] ?? 0;
                    return (
                      <tr key={p.id} className={copies > 0 ? 'bg-blue-50/30' : ''}>
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            checked={copies > 0}
                            onChange={(e) => setLabelCopies((prev) => ({ ...prev, [p.id]: e.target.checked ? Math.max(1, prev[p.id] ?? 1) : 0 }))}
                            className="h-4 w-4 rounded border-slate-300"
                          />
                        </td>
                        <td className="px-3 py-2 font-semibold text-slate-900">{p.name}</td>
                        <td className="px-3 py-2 font-code-mono text-slate-600">{p.sku}{p.barcode ? ` · ${p.barcode}` : ''}</td>
                        <td className="px-3 py-2 text-right font-code-mono font-bold text-blue-700">${p.sellingPrice.toFixed(2)}</td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setLabelCopies((prev) => ({ ...prev, [p.id]: Math.max(0, (prev[p.id] ?? 0) - 1) }))}
                              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white font-bold text-slate-700 hover:bg-slate-50"
                            >
                              −
                            </button>
                            <input
                              type="number"
                              min={0}
                              max={120}
                              value={copies}
                              onChange={(e) => setLabelCopies((prev) => ({ ...prev, [p.id]: Math.max(0, parseInt(e.target.value || '0', 10) || 0) }))}
                              className="h-8 w-16 rounded-lg border border-slate-200 px-2 text-center font-code-mono text-sm font-bold"
                            />
                            <button
                              type="button"
                              onClick={() => setLabelCopies((prev) => ({ ...prev, [p.id]: Math.min(120, (prev[p.id] ?? 0) + 1) }))}
                              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white font-bold text-slate-700 hover:bg-slate-50"
                            >
                              +
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* ── 4. EXCEL / CSV PRODUCT IMPORT ── */}
      {tool === 'import' && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">{km ? 'នាំចូលបញ្ជីផលិតផលពី Excel ឬ CSV' : 'Import Products from Excel / CSV'}</h3>
              <p className="text-xs text-slate-500">
                {km ? 'ផ្គូផ្គងតាម SKU/Barcode ដោយស្វ័យប្រវត្តិ — មិនផ្លាស់ប្តូរចំនួនស្តុកដោយស្វ័យប្រវត្តិទេ។' : 'Matches existing products by SKU/Barcode. Stock quantities are never overwritten during catalog import.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const headers: Record<string, string> = {};
                    if (activeCompany?.id) headers['X-Company-Id'] = activeCompany.id;
                    const res = await fetch('/api/v1/commerce/products/import/template?format=xlsx', { headers, credentials: 'include' });
                    if (!res.ok) throw new Error('Download failed');
                    const blob = await res.blob();
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'nexora-products-sample.xlsx';
                    a.click();
                    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
                  } catch (e) {
                    toast.error(errorMessage(e));
                  }
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
              >
                <Icon name="download" className="text-[17px]" />
                {km ? 'ទាញយកគំរូ Excel (.xlsx)' : 'Sample Excel (.xlsx)'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const headers: Record<string, string> = {};
                    if (activeCompany?.id) headers['X-Company-Id'] = activeCompany.id;
                    const res = await fetch('/api/v1/commerce/products/import/template?format=csv', { headers, credentials: 'include' });
                    if (!res.ok) throw new Error('Download failed');
                    const blob = await res.blob();
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'nexora-products-sample.csv';
                    a.click();
                    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
                  } catch (e) {
                    toast.error(errorMessage(e));
                  }
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                <Icon name="description" className="text-[17px]" />
                {km ? 'ទាញយកគំរូ CSV (.csv)' : 'Sample CSV (.csv)'}
              </button>
              <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
                <Icon name="upload_file" className="text-[18px]" />
                {parsingFile ? 'Parsing…' : km ? 'ជ្រើសរើសឯកសារ (.xlsx / .csv)' : 'Choose File (.xlsx / .csv)'}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadImportFile(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>

          {!importData && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-700">
                  {km ? 'គំរូជួរឈរដែលគាំទ្រ (ទាញយកឯកសារគំរូខាងលើ រួចបំពេញទិន្នន័យរបស់អ្នក)' : 'Expected columns (download a sample above and fill in your products)'}
                </span>
                <span className="text-[11px] text-slate-500">
                  {km ? 'ជួរឈរចាំបាច់៖ name, selling_price' : 'Required: name, selling_price · Max 1,000 rows per upload'}
                </span>
              </div>
              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                <table className="w-full text-left text-[11.5px]">
                  <thead className="bg-slate-100/80 font-code-mono text-[10.5px] text-slate-600">
                    <tr>
                      <th className="px-2.5 py-2">sku</th>
                      <th className="px-2.5 py-2">barcode</th>
                      <th className="px-2.5 py-2">name *</th>
                      <th className="px-2.5 py-2">name_km</th>
                      <th className="px-2.5 py-2">category</th>
                      <th className="px-2.5 py-2 text-right">selling_price *</th>
                      <th className="px-2.5 py-2 text-right">purchase_cost</th>
                      <th className="px-2.5 py-2">unit</th>
                      <th className="px-2.5 py-2">tax_class</th>
                      <th className="px-2.5 py-2">supplier_name</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    <tr>
                      <td className="px-2.5 py-1.5 font-code-mono">COF-001</td>
                      <td className="px-2.5 py-1.5 font-code-mono">8847100001012</td>
                      <td className="px-2.5 py-1.5 font-medium">Arabica Coffee 250g</td>
                      <td className="px-2.5 py-1.5">កាហ្វេអារ៉ាប៊ីកា ២៥០ក្រាម</td>
                      <td className="px-2.5 py-1.5">Beverages</td>
                      <td className="px-2.5 py-1.5 text-right font-code-mono">8.50</td>
                      <td className="px-2.5 py-1.5 text-right font-code-mono">5.00</td>
                      <td className="px-2.5 py-1.5">pack</td>
                      <td className="px-2.5 py-1.5 font-code-mono">STANDARD_10</td>
                      <td className="px-2.5 py-1.5">Phnom Penh Roasters</td>
                    </tr>
                    <tr>
                      <td className="px-2.5 py-1.5 font-code-mono">MLK-002</td>
                      <td className="px-2.5 py-1.5 font-code-mono">8847100001029</td>
                      <td className="px-2.5 py-1.5 font-medium">Fresh Milk 1L</td>
                      <td className="px-2.5 py-1.5">ទឹកដោះគោស្រស់ ១លីត្រ</td>
                      <td className="px-2.5 py-1.5">Dairy</td>
                      <td className="px-2.5 py-1.5 text-right font-code-mono">3.25</td>
                      <td className="px-2.5 py-1.5 text-right font-code-mono">2.10</td>
                      <td className="px-2.5 py-1.5">bottle</td>
                      <td className="px-2.5 py-1.5 font-code-mono">STANDARD_10</td>
                      <td className="px-2.5 py-1.5">Kirisu Farm</td>
                    </tr>
                    <tr>
                      <td className="px-2.5 py-1.5 font-code-mono">WTR-003</td>
                      <td className="px-2.5 py-1.5 font-code-mono">8847100001036</td>
                      <td className="px-2.5 py-1.5 font-medium">Mineral Water 500mL</td>
                      <td className="px-2.5 py-1.5">ទឹកសុទ្ធ ៥០០មល</td>
                      <td className="px-2.5 py-1.5">Drinks</td>
                      <td className="px-2.5 py-1.5 text-right font-code-mono">6.00</td>
                      <td className="px-2.5 py-1.5 text-right font-code-mono">4.20</td>
                      <td className="px-2.5 py-1.5">box</td>
                      <td className="px-2.5 py-1.5 font-code-mono">EXEMPT</td>
                      <td className="px-2.5 py-1.5">Vital Distribution</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {importResult && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-900">
              <span>
                {km
                  ? `បាននាំចូល៖ បង្កើត ${importResult.committed.created} · កែប្រែ ${importResult.committed.updated} · កំហុស ${importResult.committed.errors}`
                  : `Imported: ${importResult.committed.created} created · ${importResult.committed.updated} updated · ${importResult.committed.errors} errors`}
                <span className="ml-2 font-normal text-emerald-800">
                  {km ? 'អាចនាំចូលឯកសារដដែលម្តងទៀតដោយសុវត្ថិភាព — មិនបង្កើតស្ទួនទេ។' : 'Re-importing the same file is safe — it updates, never duplicates.'}
                </span>
              </span>
              {(importResult.errors?.length ?? 0) > 0 && (
                <Button variant="secondary" icon="download" onClick={() => downloadErrorReport(importResult.errors!)}>
                  {km ? 'ទាញយករបាយការណ៍កំហុស' : 'Download error report'}
                </Button>
              )}
            </div>
          )}

          {importData && (
            <div className="space-y-3">
              <div className="rounded-xl border border-slate-200 p-3">
                <div className="mb-2 text-xs font-bold text-slate-800">{km ? 'ផ្គូផ្គងជួរឈរ' : 'Column mapping'}</div>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                  {IMPORT_FIELDS.map((f) => (
                    <label key={f.key} className="text-[11px] font-semibold text-slate-600">
                      {km ? f.labelKm : f.label}
                      {f.required && <span className="text-red-600"> *</span>}
                      <select
                        value={importData.mapping[f.key] ?? ''}
                        disabled={repreviewMut.isPending}
                        onChange={(e) => repreviewMut.mutate({ ...importData.mapping, [f.key]: e.target.value || undefined })}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900"
                      >
                        <option value="">{km ? '— មិនប្រើ —' : '— not used —'}</option>
                        {importData.columns.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-slate-500">
                  {km
                    ? 'ជួរដែលគ្មាន SKU ឬ Barcode ត្រូវបានផ្គូផ្គងតាមឈ្មោះ ឬទទួលបាន SKU ថេរ ដូច្នេះការនាំចូលម្តងទៀតមិនបង្កើតស្ទួនទេ។ Barcode វែងក្នុង Excel សូមកំណត់ជួរឈរជា Text។'
                    : 'Rows without SKU or barcode match by exact name or get a stable SKU, so re-running an import never duplicates. Format long barcode columns as Text in Excel.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 text-xs font-semibold">
                <div className="flex flex-wrap gap-3">
                  <span className="text-slate-700">Total: {importData.preview.totalRows}</span>
                  <span className="text-emerald-700">Create: {importData.preview.createCount}</span>
                  <span className="text-blue-700">Update: {importData.preview.updateCount}</span>
                  <span className="text-red-600">Errors: {importData.preview.errorCount}</span>
                </div>
                <div className="flex gap-2">
                  {(importData.preview.errors?.length ?? 0) > 0 && (
                    <Button variant="secondary" icon="download" onClick={() => downloadErrorReport(importData.preview.errors!)}>
                      {km ? 'របាយការណ៍កំហុស' : 'Error report'}
                    </Button>
                  )}
                  <Button
                    variant="teal"
                    icon="check"
                    loading={commitImportMut.isPending}
                    disabled={!importData.mapping.name || importData.preview.createCount + importData.preview.updateCount === 0}
                    onClick={() => commitImportMut.mutate()}
                  >
                    {km ? 'បញ្ជាក់ការនាំចូល' : 'Commit Import'}
                  </Button>
                </div>
              </div>
              <div className="max-h-72 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 uppercase text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Row</th>
                      <th className="px-3 py-2">Action</th>
                      <th className="px-3 py-2">SKU</th>
                      <th className="px-3 py-2">Barcode</th>
                      <th className="px-3 py-2">Name</th>
                      <th className="px-3 py-2 text-right">Price</th>
                      <th className="px-3 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {importData.preview.rows.map((r) => (
                      <tr key={r.rowIndex}>
                        <td className="px-3 py-1.5 font-code-mono text-slate-500">{r.rowIndex}</td>
                        <td className="px-3 py-1.5">
                          <span className={cx('rounded px-1.5 py-0.5 text-[10px] font-bold', r.action === 'CREATE' ? 'bg-emerald-50 text-emerald-700' : r.action === 'UPDATE' ? 'bg-blue-50 text-blue-700' : 'bg-red-50 text-red-700')}>
                            {r.action}
                          </span>
                        </td>
                        <td className="px-3 py-1.5 font-code-mono">{r.sku}</td>
                        <td className="px-3 py-1.5 font-code-mono">{r.barcode ?? '—'}</td>
                        <td className="px-3 py-1.5 font-medium">{r.name}</td>
                        <td className="px-3 py-1.5 text-right font-code-mono">${r.sellingPrice.toFixed(2)}</td>
                        <td className={cx('px-3 py-1.5', r.error ? 'text-red-600' : 'text-emerald-700')}>{r.error ?? 'OK'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── 5. INVENTORY INSIGHTS (persisted transactions only) ── */}
      {tool === 'insights' && (
        <div className="space-y-4">
          {insightsQ.isLoading || !insightsQ.data ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">{insightsQ.isError ? errorMessage(insightsQ.error) : km ? 'កំពុងផ្ទុក…' : 'Loading…'}</div>
          ) : (
            (() => {
              const d = insightsQ.data;
              const usd = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
              const pct = (n: number | null) => (n === null ? '—' : `${n.toFixed(1)}%`);
              const tiles = [
                { label: km ? 'ស្តុកបានទទួល' : 'Stock received', value: `${d.stockReceived.units.toLocaleString()} ${km ? 'ឯកតា' : d.stockReceived.units === 1 ? 'unit' : 'units'}`, sub: `${d.stockReceived.receipts} ${km ? 'បង្កាន់ដៃ' : 'receipts'} · ${usd(d.stockReceived.valueUsd)}`, hint: d.definitions.stockReceived },
                { label: km ? 'ការកែតម្រូវស្តុក' : 'Inventory adjustments', value: `+${d.adjustments.unitsAdded} / −${d.adjustments.unitsRemoved}`, sub: `${d.adjustments.movements} ${km ? 'ចលនា' : 'movements'}`, hint: d.definitions.adjustments },
                { label: km ? 'ស្តុកជិតអស់' : 'Low stock', value: String(d.lowStock.count), sub: km ? 'ផលិតផល' : 'products at or below threshold', hint: d.definitions.lowStock },
                { label: km ? 'ភាពត្រឹមត្រូវស្តុក' : 'Stock accuracy', value: pct(d.stockAccuracy.unitAccuracyPct), sub: `${d.stockAccuracy.exactLines}/${d.stockAccuracy.countedLines} ${km ? 'ជួរត្រឹមត្រូវ' : 'lines exact'}`, hint: d.definitions.stockAccuracy },
                { label: km ? 'តម្លៃស្តុក' : 'Inventory valuation', value: usd(d.inventoryValuationUsd), sub: km ? 'ស្តុក × តម្លៃដើម' : 'stock × purchase cost', hint: d.definitions.inventoryValuation },
              ];
              const maxRev = Math.max(1, ...d.salesTrend.map((t) => t.revenueUsd));
              return (
                <>
                  <div className="text-xs text-slate-500">
                    {km ? 'រយៈពេល' : 'Period'}: {d.period.from.slice(0, 10)} → {d.period.to.slice(0, 10)} ·{' '}
                    {km ? 'គណនាពីប្រតិបត្តិការដែលបានរក្សាទុក (មិនមែនពីការស្កេនទេ)' : 'from saved stock movements, confirmed sales and approved counts — never from scan attempts'}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    {tiles.map((t) => (
                      <div key={t.label} title={t.hint} className="rounded-2xl border border-slate-200 bg-white p-4">
                        <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{t.label}</div>
                        <div className="mt-1 font-code-mono text-xl font-bold text-slate-900">{t.value}</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">{t.sub}</div>
                      </div>
                    ))}
                  </div>
                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="rounded-2xl border border-slate-200 bg-white p-4">
                      <div className="mb-2 text-sm font-bold text-slate-900">{km ? 'ការលក់តាមផលិតផល' : 'Sales by product'}</div>
                      {d.salesByProduct.length === 0 ? (
                        <EmptyState icon="bar_chart" title={km ? 'មិនទាន់មានការលក់ក្នុងរយៈពេលនេះ' : 'No confirmed sales in this period'} />
                      ) : (
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-slate-200 text-slate-500">
                            <tr>
                              <th className="py-1.5">{km ? 'ផលិតផល' : 'Product'}</th>
                              <th className="py-1.5 text-right">{km ? 'ចំនួន' : 'Qty'}</th>
                              <th className="py-1.5 text-right">{km ? 'ចំណូល' : 'Revenue'}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {d.salesByProduct.map((r) => (
                              <tr key={r.productId ?? r.name}>
                                <td className="py-1.5 font-medium text-slate-900">{r.name}</td>
                                <td className="py-1.5 text-right font-code-mono">{r.quantity}</td>
                                <td className="py-1.5 text-right font-code-mono">{usd(r.revenueUsd)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                      <p className="mt-2 text-[11px] text-slate-500">{d.definitions.salesByProduct}</p>
                    </div>
                    <div className="space-y-4">
                      <div className="rounded-2xl border border-slate-200 bg-white p-4">
                        <div className="mb-2 text-sm font-bold text-slate-900">{km ? 'និន្នាការលក់ (ប្រចាំថ្ងៃ)' : 'Product sales trend (daily)'}</div>
                        {d.salesTrend.length === 0 ? (
                          <div className="text-xs text-slate-500">—</div>
                        ) : (
                          <div className="flex h-28 items-end gap-1" role="img" aria-label={km ? 'ក្រាបចំណូលប្រចាំថ្ងៃ' : 'Daily revenue chart'}>
                            {d.salesTrend.map((t) => (
                              <div key={t.day} title={`${t.day}: ${usd(t.revenueUsd)} · ${t.quantity}`} className="flex-1 rounded-t bg-blue-500/80" style={{ height: `${Math.max(4, (t.revenueUsd / maxRev) * 100)}%` }} />
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="rounded-2xl border border-slate-200 bg-white p-4">
                        <div className="mb-2 text-sm font-bold text-slate-900">{km ? 'ស្តុកជិតអស់' : 'Low stock'}</div>
                        {d.lowStock.items.length === 0 ? (
                          <div className="text-xs text-slate-500">{km ? 'គ្មាន' : 'Nothing below threshold'}</div>
                        ) : (
                          <ul className="divide-y divide-slate-100 text-xs">
                            {d.lowStock.items.map((i) => (
                              <li key={i.id} className="flex justify-between py-1.5">
                                <span className="font-medium text-slate-900">
                                  {i.name} <span className="font-code-mono text-slate-500">{i.sku}</span>
                                </span>
                                <span className={cx('font-code-mono font-bold', i.available <= 0 ? 'text-red-600' : 'text-amber-600')}>
                                  {i.available} / {i.threshold}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              );
            })()
          )}
        </div>
      )}
    </div>
  );
}
