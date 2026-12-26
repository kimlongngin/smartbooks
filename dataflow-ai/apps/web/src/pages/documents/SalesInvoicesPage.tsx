import { VatChoice } from '@/components/commerce/VatChoice';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { ApiError, api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { DocumentPreviewPaper, DocumentStylePicker, useDocumentReportStyle, type DocLayout } from './DocumentPreviewPaper';
import { DocumentTemplatesGallery } from './DocumentTemplatesGallery';
import { DiscountInput, LimitHint, ReasonSelect, calcTotals, useDiscountPolicy, type Discount } from '@/components/commerce/discounts';
import { ProductScanner, type ScannedProductMatch } from '@/components/commerce/ProductScanner';
import { QuickAddProductModal } from '@/components/commerce/QuickAddProductModal';
import { DocumentShareModal } from '@/components/documents/DocumentShareModal';
import { MoneyAccountSelect } from '@/components/commerce/MoneyAccountSelect';
import { cachedFetch, enqueueSale, isNetworkError, loadCache, offlineNumber, saveCache, reportNetwork, syncQueue, useOfflineQueue, useOnline, type OfflineSale } from '@/components/pos/posOffline';
import { CustomerDisplayPortal, useCustomerDisplay, type CustomerDisplayState } from '@/components/pos/CustomerDisplay';

interface CatalogProduct {
  id: string;
  sku: string;
  /** On hand in the warehouse chosen for this sale (when one is chosen). */
  warehouseQty?: number;
  shortCode?: string | null;
  name: string;
  nameKm: string | null;
  unit?: string | null;
  imageUrl: string | null;
  sellingPrice: number;
  discountAmount: number;
  stockQty: number;
  lowStockThreshold: number;
  trackInventory: boolean;
  category: { id: string; name: string } | null;
}

/** Short code match: "0007", "7" and "07" all find short code 0007; letters compare case-insensitively. */
function matchesShortCode(p: { shortCode?: string | null }, typed: string): boolean {
  const code = p.shortCode?.trim().toLowerCase();
  if (!code || !typed) return false;
  if (code === typed) return true;
  return /^\d+$/.test(typed) && /^\d+$/.test(code) && Number(code) === Number(typed);
}

interface HeldCart {
  id: string;
  savedAt: string;
  customerName: string;
  customerPhone: string;
  customerId: string;
  channel: 'POS' | 'FACEBOOK' | 'INSTAGRAM' | 'MANUAL';
  cart: CartLine[];
  orderDisc: Discount | null;
  taxRatePct: string;
}

interface CatalogCustomer {
  id: string;
  name: string;
  phone: string | null;
  customerType: string;
}

interface CartLine {
  key: string;
  productId?: string;
  sku?: string;
  /** Variant SKU/barcode when the line is a variant; the server prices it from the catalog. */
  variantSku?: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
  maxStock?: number;
  discount?: Discount | null;
}

interface SalesDoc {
  id: string;
  documentNumber: string;
  docType: string;
  title: string;
  status: string;
  paymentStatus: string;
  paperSize: string;
  orientation: string;
  currency: string;
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  paidAmount: number;
  paymentMethod: string | null;
  counterpartyName: string | null;
  snapshotData: Record<string, unknown>;
  snapshotLayout: DocLayout;
  createdAt: string;
}

type MainTab = 'pos' | 'all' | 'invoices' | 'receipts' | 'unpaid' | 'paid' | 'templates';

const INVOICE_TABS: readonly MainTab[] = ['pos', 'all', 'invoices', 'receipts', 'unpaid', 'paid', 'templates'];

type PayMethod = 'KHQR' | 'CASH' | 'BANK_TRANSFER' | 'CARD';
interface PayLine {
  id: string;
  method: PayMethod;
  amount: string;
  reference: string;
}
/** Riel per US dollar used on the sale screen (same rate as the rest of the POS). */
const KHR_RATE = 4100;
const r2 = (n: number) => Math.round(n * 100) / 100;

const safeRandomId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export default function SalesInvoicesPage() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const [searchParams, setSearchParams] = useSearchParams();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';

  const rawTab = searchParams.get('tab') as MainTab | null;
  const tab: MainTab = rawTab && INVOICE_TABS.includes(rawTab) ? rawTab : 'pos';
  const setTab = (next: MainTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'pos') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };
  const [isFullscreen, setIsFullscreen] = useState(false);

  // POS / Quick Sale Builder state
  const [prodSearch, setProdSearch] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [saleDueDate, setSaleDueDate] = useState('');
  const [allowOverLimit, setAllowOverLimit] = useState(false);
  const [channel, setChannel] = useState<'POS' | 'FACEBOOK' | 'INSTAGRAM' | 'MANUAL'>('POS');
  // Discounts: per line and on the whole sale (% or $), with a reason and show/hide on the invoice
  const [orderDisc, setOrderDisc] = useState<Discount | null>(null);
  const [discReason, setDiscReason] = useState('');
  const [showDisc, setShowDisc] = useState<boolean | null>(null);
  const [lineDiscOpen, setLineDiscOpen] = useState<string | null>(null);
  const discountPolicyQ = useDiscountPolicy(activeCompany?.id);
  const [taxRatePct, setTaxRatePct] = useState('10');
  const [paymentMethod, setPaymentMethod] = useState<PayMethod>('KHQR');
  // Split payment: one line per method (e.g. $5 cash + the rest by KHQR).
  const [payLines, setPayLines] = useState<PayLine[]>([]);
  const [paidNow, setPaidNow] = useState('');
  const [payMode, setPayMode] = useState<'FULL' | 'UNPAID' | 'CUSTOM'>('FULL');
  const [customItemName, setCustomItemName] = useState('');
  const [customItemPrice, setCustomItemPrice] = useState('');
  const [showCustomItem, setShowCustomItem] = useState(false);
  const [showScannerBar, setShowScannerBar] = useState(false);
  const [showCustomerInputs, setShowCustomerInputs] = useState(false);
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [cashTendered, setCashTendered] = useState('');
  const [qrSession, setQrSession] = useState<{
    orderId: string;
    orderNumber: string;
    invoiceDocumentId: string | null;
    payToken: string;
    amount: number;
    amountKhr: number;
    qrImage: string | null;
    merchantName: string | null;
    status: 'WAITING' | 'PAID';
    checking: boolean;
  } | null>(null);
  const printedRef = useRef<string | null>(null);

  const triggerAutoPrintInvoice = (pdfUrl: string) => {
    try {
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.src = pdfUrl;
      iframe.onload = () => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch {
          window.open(pdfUrl, '_blank', 'noopener,noreferrer');
        }
        setTimeout(() => iframe.remove(), 60_000);
      };
      document.body.appendChild(iframe);
    } catch {
      window.open(pdfUrl, '_blank', 'noopener,noreferrer');
    }
  };
  const [heldOrders, setHeldOrders] = useState<HeldCart[]>(() => {
    try {
      const raw = window.localStorage.getItem('nexora-pos-held-carts');
      return raw ? (JSON.parse(raw) as HeldCart[]) : [];
    } catch {
      return [];
    }
  });
  const [showHeldModal, setShowHeldModal] = useState(false);

  const persistHeld = (next: HeldCart[]) => {
    setHeldOrders(next);
    try {
      window.localStorage.setItem('nexora-pos-held-carts', JSON.stringify(next));
    } catch {
      /* ignore storage quota */
    }
  };

  const holdCurrentCart = () => {
    if (cart.length === 0) {
      toast.info(km ? 'មិនមានទំនិញក្នុងកន្ត្រកទេ' : 'Cart is empty');
      return;
    }
    const entry: HeldCart = {
      id: `hold-${Date.now()}`,
      savedAt: new Date().toISOString(),
      customerName: customerName || 'Walk-in Customer',
      customerPhone,
      customerId: selectedCustomerId,
      channel,
      cart,
      orderDisc,
      taxRatePct,
    };
    persistHeld([entry, ...heldOrders].slice(0, 15));
    setCart([]);
    setOrderDisc(null);
    setDiscReason('');
    setCustomerName('Walk-in Customer');
    setCustomerPhone('');
    setSelectedCustomerId('');
    checkoutKeyRef.current = `pos-${safeRandomId()}`;
    toast.success(km ? 'បានផ្អាកការលក់បណ្តោះអាសន្ន (Hold)' : 'Order placed on hold');
  };

  const resumeHeldCart = (held: HeldCart) => {
    setCart(held.cart);
    setCustomerName(held.customerName);
    setCustomerPhone(held.customerPhone);
    setSelectedCustomerId(held.customerId);
    setChannel(held.channel);
    setOrderDisc(held.orderDisc);
    setTaxRatePct(held.taxRatePct);
    checkoutKeyRef.current = `pos-${safeRandomId()}`;
    persistHeld(heldOrders.filter((h) => h.id !== held.id));
    setShowHeldModal(false);
    toast.success(km ? 'បានបើកការលក់ដែលផ្អាកឡើងវិញ' : 'Held order resumed');
  };

  const resetCart = () => {
    setCart([]);
    setOrderDisc(null);
    setDiscReason('');
    setPaidNow('');
    setCashTendered('');
    setPayMode('FULL');
    checkoutKeyRef.current = `pos-${safeRandomId()}`;
  };
  // One idempotency key per cart: a retry or double click of "Complete sale" returns the first sale, never a second one.
  const checkoutKeyRef = useRef(`pos-${safeRandomId()}`);
  const [quickAddState, setQuickAddState] = useState<{ open: boolean; barcode: string; format?: string; suggestedSku?: string }>({
    open: false,
    barcode: '',
  });

  // History Search & Modals
  const [search, setSearch] = useState('');
  const [previewDoc, setPreviewDoc] = useState<SalesDoc | null>(null);
  const [shareDoc, setShareDoc] = useState<SalesDoc | null>(null);
  const [docStyle, setDocStyle] = useDocumentReportStyle();
  const [payDoc, setPayDoc] = useState<SalesDoc | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Bakong KHQR');
  const [payAccount, setPayAccount] = useState('');
  const payKeyRef = useRef(`docpay-${safeRandomId()}`);
  const [payRef, setPayRef] = useState('');
  const [voidDoc, setVoidDoc] = useState<SalesDoc | null>(null);
  const [voidReason, setVoidReason] = useState('');

  // Sync Escape key / browser fullscreen exit
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        // Keep user in control; only exit if they exited native fullscreen
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    if (next) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['doc-studio'] });
    void qc.invalidateQueries({ queryKey: ['commerce'] });
  };

  // Which warehouse (shop / store) the goods leave from — remembered per company on this device.
  const whKey = `pos.warehouse.${activeCompany?.id ?? ''}`;
  const [saleWarehouseId, setSaleWarehouseIdRaw] = useState<string>(() => {
    try {
      return localStorage.getItem(`pos.warehouse.${activeCompany?.id ?? ''}`) ?? '';
    } catch {
      return '';
    }
  });
  const setSaleWarehouseId = (id: string) => {
    setSaleWarehouseIdRaw(id);
    try {
      localStorage.setItem(whKey, id);
    } catch {
      /* private mode */
    }
  };
  type PosWarehouse = { id: string; name: string; type: string; isActive: boolean; branch?: { name: string } | null };
  const cid = activeCompany?.id;
  // The sale screen keeps a copy of its lists on this device, so selling goes on when the internet drops.
  const warehousesQ = useQuery({
    queryKey: ['stock', 'warehouses', cid, 'pos'],
    queryFn: () => cachedFetch(cid, 'warehouses', () => api<{ items: PosWarehouse[] }>('/commerce/warehouses')),
    placeholderData: () => loadCache<{ items: PosWarehouse[] }>(cid, 'warehouses')?.data,
    enabled: Boolean(cid),
    staleTime: 5 * 60_000,
    retry: false,
    networkMode: 'always',
  });
  const saleWarehouses = (warehousesQ.data?.items ?? []).filter((w) => w.isActive && w.type !== 'TRANSIT' && w.type !== 'DAMAGED');
  // A remembered warehouse that was removed or deactivated falls back to the product defaults.
  const activeWarehouseId = saleWarehouses.some((w) => w.id === saleWarehouseId) ? saleWarehouseId : '';
  const activeWarehouse = saleWarehouses.find((w) => w.id === activeWarehouseId) ?? null;

  const productsQ = useQuery({
    queryKey: ['commerce', 'products', cid, 'pos-picker', activeWarehouseId],
    queryFn: () => cachedFetch(cid, `products.${activeWarehouseId || 'all'}`, () => api<{ items: CatalogProduct[] }>('/commerce/products', { query: { warehouseId: activeWarehouseId || undefined } })),
    placeholderData: () => loadCache<{ items: CatalogProduct[] }>(cid, `products.${activeWarehouseId || 'all'}`)?.data,
    networkMode: 'always',
  });

  const categoriesQ = useQuery({
    queryKey: ['commerce', 'categories', cid, 'pos-picker'],
    queryFn: () => cachedFetch(cid, 'categories', () => api<{ items: { id: string; name: string; _count: { products: number } }[] }>('/commerce/categories')),
    placeholderData: () => loadCache<{ items: { id: string; name: string; _count: { products: number } }[] }>(cid, 'categories')?.data,
    networkMode: 'always',
  });

  const customersQ = useQuery({
    queryKey: ['commerce', 'customers', cid, 'pos-picker'],
    queryFn: () => cachedFetch(cid, 'customers', () => api<{ items: CatalogCustomer[] }>('/commerce/customers')),
    placeholderData: () => loadCache<{ items: CatalogCustomer[] }>(cid, 'customers')?.data,
    networkMode: 'always',
  });

  const docsQ = useQuery({
    queryKey: ['doc-studio', 'documents', activeCompany?.id, 'sales-page'],
    queryFn: () => api<{ items: SalesDoc[] }>('/documents/documents'),
  });

  // With a warehouse chosen, what can be sold is what that warehouse holds.
  const products = useMemo(
    () =>
      (productsQ.data?.items ?? []).map((p) =>
        activeWarehouseId && p.warehouseQty !== undefined ? { ...p, stockQty: Math.min(p.stockQty, p.warehouseQty) } : p,
      ),
    [productsQ.data, activeWarehouseId],
  );
  const categories = categoriesQ.data?.items ?? [];
  const customers = customersQ.data?.items ?? [];

  const filteredProducts = useMemo(() => {
    const q = prodSearch.trim().toLowerCase();
    const list = products.filter((p) => {
      if (catFilter && p.category?.id !== catFilter) return false;
      if (!q) return true;
      if (matchesShortCode(p, q)) return true;
      return `${p.name} ${p.nameKm ?? ''} ${p.sku} ${p.shortCode ?? ''} ${p.category?.name ?? ''}`.toLowerCase().includes(q);
    });
    // A typed short code (7 or 0007) puts that product first.
    return q ? [...list.filter((p) => matchesShortCode(p, q)), ...list.filter((p) => !matchesShortCode(p, q))] : list;
  }, [products, prodSearch, catFilter]);

  const salesDocs = useMemo(
    () => (docsQ.data?.items ?? []).filter((d) => d.docType === 'INVOICE' || d.docType === 'POS_RECEIPT'),
    [docsQ.data],
  );

  const metrics = useMemo(() => {
    const active = salesDocs.filter((d) => d.status !== 'VOIDED');
    const invoices = active.filter((d) => d.docType === 'INVOICE');
    const receipts = active.filter((d) => d.docType === 'POS_RECEIPT');
    const billed = invoices.reduce((s, d) => s + d.totalAmount, 0);
    const collected =
      invoices.reduce((s, d) => s + d.paidAmount, 0) +
      receipts.filter((r) => !r.title.startsWith('Payment Receipt for')).reduce((s, d) => s + d.paidAmount, 0);
    const outstanding = invoices.reduce((s, d) => s + Math.max(0, d.totalAmount - d.paidAmount), 0);
    return { totalCount: invoices.length, receiptsCount: receipts.length, billed, collected, outstanding };
  }, [salesDocs]);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return salesDocs.filter((d) => {
      if (tab === 'invoices' && d.docType !== 'INVOICE') return false;
      if (tab === 'receipts' && d.docType !== 'POS_RECEIPT') return false;
      if (tab === 'unpaid' && (d.paymentStatus === 'PAID' || d.status === 'VOIDED')) return false;
      if (tab === 'paid' && d.paymentStatus !== 'PAID') return false;
      if (q) {
        const hay = `${d.documentNumber} ${d.counterpartyName ?? ''} ${d.title} ${d.paymentMethod ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [salesDocs, tab, search]);

  // Cart Calculations
  const cartSummary = useMemo(() => {
    const t = calcTotals(cart, orderDisc, Number(taxRatePct) || 0);
    const subtotal = t.gross;
    const discount = t.totalDiscount;
    const tax = t.tax;
    const total = t.total;
    const pays = payMode === 'UNPAID' ? [] : payLines.map((l) => ({ ...l, amt: Math.max(0, Number(l.amount) || 0) })).filter((l) => l.amt > 0);
    const tendered = r2(pays.reduce((n, l) => n + l.amt, 0));
    const hasCash = pays.some((l) => l.method === 'CASH');
    const paid = Math.min(total, tendered);
    // Only cash gives change; a card or transfer for more than the total is a typing mistake.
    const change = hasCash ? Math.max(0, r2(tendered - total)) : 0;
    const balance = Math.max(0, r2(total - tendered));
    const nonCash = r2(pays.filter((l) => l.method !== 'CASH').reduce((n, l) => n + l.amt, 0));
    return { subtotal, discount, discountPct: t.pct, lines: t.rows, tax, total, pays, tendered, paid, change, balance, nonCashOver: nonCash > total + 0.004, totalKhr: Math.round(total * KHR_RATE) };
  }, [cart, orderDisc, taxRatePct, payMode, payLines]);
  const discountInfo = discountPolicyQ.data;
  const myDiscountLimit = discountInfo?.myLimitPct ?? 0;
  const discountBlocked =
    cartSummary.discount > 0 &&
    (!discountInfo || cartSummary.discountPct > myDiscountLimit + 0.001 || (discountInfo.policy.requireReason && !discReason));

  const addScannedProductToCart = (p: ScannedProductMatch) => {
    // Variants share the parent's stock, so the limit applies to all lines of the product together.
    const inCartForProduct = cart.filter((l) => l.productId === p.id).reduce((n, l) => n + l.quantity, 0);
    if (p.trackInventory && !p.allowNegativeStock && inCartForProduct + 1 > p.availableQty) {
      toast.error(km ? `ស្តុកអាចលក់បាននៅសល់តែ ${p.availableQty} ប៉ុណ្ណោះ (${p.name})` : `Only ${p.availableQty} available in stock for ${p.name}`);
      return;
    }
    if (p.variantSku) {
      const key = `${p.id}:${p.variantSku}`;
      const unitPrice = Math.max(0, Number((p.sellingPrice - p.discountAmount).toFixed(2)));
      setCart((prev) =>
        prev.some((l) => l.key === key)
          ? prev.map((l) => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l))
          : [
              ...prev,
              {
                key,
                productId: p.id,
                sku: p.sku,
                variantSku: p.variantSku,
                name: km && p.nameKm ? p.nameKm : p.name,
                quantity: 1,
                unitPrice,
                maxStock: p.trackInventory && !p.allowNegativeStock ? p.availableQty : undefined,
              },
            ],
      );
      return;
    }
    addProductToCart({
      id: p.id,
      sku: p.sku,
      name: p.name,
      nameKm: p.nameKm,
      imageUrl: p.imageUrl,
      sellingPrice: p.sellingPrice,
      discountAmount: p.discountAmount,
      stockQty: p.availableQty,
      lowStockThreshold: 5,
      trackInventory: p.trackInventory,
      category: p.categoryId ? { id: p.categoryId, name: p.categoryName ?? '' } : null,
    });
  };

  const addProductToCart = (prod: CatalogProduct) => {
    const unitPrice = Math.max(0, Number((prod.sellingPrice - prod.discountAmount).toFixed(2)));
    setCart((prev) => {
      const existing = prev.find((l) => l.productId === prod.id);
      if (existing) {
        return prev.map((l) => (l.productId === prod.id ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          key: prod.id,
          productId: prod.id,
          sku: prod.sku,
          name: km && prod.nameKm ? prod.nameKm : prod.name,
          quantity: 1,
          unitPrice,
          maxStock: prod.trackInventory ? prod.stockQty : undefined,
        },
      ];
    });
  };

  const addCustomLine = () => {
    if (!customItemName.trim()) return;
    setCart((prev) => [
      ...prev,
      {
        key: `custom-${Date.now()}`,
        name: customItemName.trim(),
        quantity: 1,
        unitPrice: Math.max(0, Number(customItemPrice) || 0),
      },
    ]);
    setCustomItemName('');
    setCustomItemPrice('');
    setShowCustomItem(false);
  };

  const updateCartQty = (key: string, delta: number) => {
    const line = cart.find((l) => l.key === key);
    if (line && delta > 0 && line.productId && line.maxStock !== undefined) {
      const productTotal = cart.filter((l) => l.productId === line.productId).reduce((n, l) => n + l.quantity, 0);
      if (productTotal + delta > line.maxStock) {
        toast.error(km ? `ស្តុកអាចលក់បាននៅសល់តែ ${line.maxStock} ប៉ុណ្ណោះ` : `Only ${line.maxStock} available in stock`);
        return;
      }
    }
    setCart((prev) =>
      prev
        .map((l) => (l.key === key ? { ...l, quantity: l.quantity + delta } : l))
        .filter((l) => l.quantity > 0),
    );
  };

  const creditQ = useQuery({
    queryKey: ['customer-credit', activeCompany?.id, selectedCustomerId],
    queryFn: () =>
      api<{
        name: string;
        creditLimit: number | null;
        termsDays: number;
        owed: number;
        overdue: number;
        overdueCount: number;
        available: number | null;
        canAllowOverLimit: boolean;
      }>(`/commerce/customer-tools/customers/${selectedCustomerId}/credit`),
    enabled: !!activeCompany && !!selectedCustomerId,
    staleTime: 30_000,
  });
  const credit = selectedCustomerId ? creditQ.data : undefined;
  const tx = (en: string, kh: string) => (km ? kh : en);
  useEffect(() => {
    setSaleDueDate('');
    setAllowOverLimit(false);
  }, [selectedCustomerId]);
  const creditErrorHandler = (e: unknown) => {
    if (e instanceof ApiError && (e.details as { code?: string } | undefined)?.code === 'CREDIT_LIMIT') {
      toast.error(e.message);
      return;
    }
    toast.error(errorMessage(e));
  };

  const handleCustomerPick = (id: string) => {
    setSelectedCustomerId(id);
    const found = customers.find((c) => c.id === id);
    if (found) {
      setCustomerName(found.name);
      setCustomerPhone(found.phone ?? '');
    }
  };

  // ── online / offline, the waiting-sales queue and the customer screen ──
  const online = useOnline();
  // Plan: the customer screen and split payments are on Starter and up; offline selling too (and on Free during the launch offer).
  const planQ = useQuery({
    queryKey: ['subscriptions', 'entitlements', activeCompany?.id],
    queryFn: () => api<{ quotas?: { posAdvanced?: boolean; offlinePos?: boolean } }>('/subscriptions/entitlements'),
    enabled: Boolean(activeCompany?.id),
    staleTime: 60_000,
    retry: false,
  });
  const posAdvanced = planQ.data?.quotas?.posAdvanced !== false;
  const offlinePos = (planQ.data?.quotas?.offlinePos ?? planQ.data?.quotas?.posAdvanced) !== false;
  const posUpgradeMsg = tx(
    'The customer screen and split payments are on the Starter plan and up. Upgrade in Billing & Plan.',
    'អេក្រង់អតិថិជន និងការបង់ច្រើនវិធី មានក្នុងគម្រោង ចាប់ផ្តើម ឡើងទៅ។ សូមដំឡើងគម្រោង។',
  );
  const offlineUpgradeMsg = tx(
    'Selling with no internet is on the Starter plan and up. Upgrade in Billing & Plan.',
    'ការលក់ពេលគ្មានអ៊ីនធឺណិត មានក្នុងគម្រោង ចាប់ផ្តើម ឡើងទៅ។ សូមដំឡើងគម្រោង។',
  );
  const offlineQ = useOfflineQueue(cid);
  const [showOfflineModal, setShowOfflineModal] = useState(false);
  const [offlineDone, setOfflineDone] = useState<OfflineSale | null>(null);
  const display = useCustomerDisplay();
  const [cdFrozen, setCdFrozen] = useState<CustomerDisplayState | null>(null);
  const [cdThanks, setCdThanks] = useState<{ orderNumber?: string; change: number } | null>(null);
  const thanksTimer = useRef<number | null>(null);
  const showThanks = (t: { orderNumber?: string; change: number }) => {
    setCdThanks(t);
    if (thanksTimer.current) window.clearTimeout(thanksTimer.current);
    thanksTimer.current = window.setTimeout(() => {
      setCdThanks(null);
      setCdFrozen(null);
    }, 8000);
  };

  // Send waiting sales as soon as the internet is back, and every 30 s while some are waiting.
  useEffect(() => {
    if (!cid || !online || offlineQ.waiting === 0) return;
    let stop = false;
    const run = async () => {
      const r = await syncQueue(cid);
      if (stop) return;
      if (r.sent) {
        toast.success(km ? `បានផ្ញើការលក់ក្រៅបណ្តាញ ${r.sent} ទៅប្រព័ន្ធ` : `${r.sent} offline sale(s) sent to AutoBooks`);
        invalidate();
      }
      if (r.failed) toast.error(km ? `ការលក់ក្រៅបណ្តាញ ${r.failed} មិនអាចផ្ញើបាន — សូមពិនិត្យ` : `${r.failed} offline sale(s) were refused — please check them`);
    };
    void run();
    const t = window.setInterval(() => void run(), 30_000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [cid, online, offlineQ.waiting]); // eslint-disable-line react-hooks/exhaustive-deps

  const qrLine =
    cartSummary.pays.find((l) => l.method === 'KHQR') ??
    (cartSummary.pays.length === 1 && cartSummary.pays[0].method === 'BANK_TRANSFER' ? cartSummary.pays[0] : undefined);
  const isOfflineQrMode = online && channel === 'POS' && payMode === 'FULL' && !!qrLine;

  const checkoutBody = (pays: { method: PayMethod; tendered: number; reference: string | null }[]) => ({
    idempotencyKey: checkoutKeyRef.current,
    channel,
    customerId: selectedCustomerId || null,
    customerName: customerName.trim() || 'Walk-in Customer',
    customerPhone: customerPhone.trim() || null,
    discountType: orderDisc?.type,
    discountValue: orderDisc?.value ?? 0,
    discountReason: cartSummary.discount > 0 ? discReason || null : null,
    showDiscount: showDisc ?? discountInfo?.policy.showDiscountByDefault ?? true,
    taxRatePct: Number(taxRatePct) || 0,
    dueDate: saleDueDate || null,
    creditOverride: allowOverLimit || undefined,
    warehouseId: activeWarehouseId || null,
    // Catalog lines carry product + quantity only — the server sets the price. Custom lines carry name + price.
    items: cart.map((l) =>
      l.productId
        ? { productId: l.productId, variantSku: l.variantSku ?? null, quantity: l.quantity, ...(l.discount ? { discountType: l.discount.type, discountValue: l.discount.value } : {}) }
        : { productName: l.name, unitPrice: l.unitPrice, quantity: l.quantity, ...(l.discount ? { discountType: l.discount.type, discountValue: l.discount.value } : {}) },
    ),
    payments: pays.length ? pays : null,
  });
  const paysForServer = (except?: PayLine) =>
    cartSummary.pays.filter((l) => l !== except && l.id !== except?.id).map((l) => ({ method: l.method, tendered: l.amt, reference: l.reference.trim() || null }));

  /** What the customer screen shows right now (the cart, the total, the QR, or thank you). */
  const displayFromCart = (mode: CustomerDisplayState['mode']): CustomerDisplayState => ({
    mode,
    company: activeCompany?.name ?? 'AutoBooks',
    items: cart.map((l, i) => ({
      name: l.name,
      qty: l.quantity,
      price: l.unitPrice,
      total: cartSummary.lines[i]?.net ?? l.quantity * l.unitPrice,
      note: l.discount ? `−${l.discount.value}${l.discount.type === 'PERCENT' ? '%' : '$'}` : undefined,
    })),
    subtotal: cartSummary.subtotal,
    discount: cartSummary.discount,
    tax: cartSummary.tax,
    taxPct: Number(taxRatePct) || 0,
    total: cartSummary.total,
    totalKhr: cartSummary.totalKhr,
    // The KHQR part is not paid until the customer scans it: show it as still to pay.
    paid: payModalOpen ? r2(cartSummary.paid - (isOfflineQrMode && qrLine ? qrLine.amt : 0)) : 0,
    change: payModalOpen ? cartSummary.change : 0,
    remaining: payModalOpen ? r2(cartSummary.balance + (isOfflineQrMode && qrLine ? qrLine.amt : 0)) : cartSummary.total,
    offline: !online,
  });

  /** Keep a sale rung up with no internet on this device; it is sent by itself when the internet is back. */
  const queueOffline = (body: ReturnType<typeof checkoutBody>): OfflineSale => {
    const now = new Date();
    const sale: OfflineSale = {
      id: body.idempotencyKey,
      companyId: cid!,
      createdAt: now.toISOString(),
      body: { ...body, offlineSoldAt: now.toISOString() },
      display: {
        number: offlineNumber(now),
        customerName: body.customerName,
        total: cartSummary.total,
        totalKhr: cartSummary.totalKhr,
        items: cart.map((l, i) => ({ name: l.name, qty: l.quantity, price: l.unitPrice, total: cartSummary.lines[i]?.net ?? l.quantity * l.unitPrice })),
        payments: cartSummary.pays.map((l) => ({ method: l.method, amount: l.amt })),
        change: cartSummary.change,
      },
      status: 'WAITING',
    };
    enqueueSale(sale);
    // Show the stock going down at once (the server does the real cut when the sale is sent).
    const sold = new Map<string, number>();
    for (const l of cart) if (l.productId) sold.set(l.productId, (sold.get(l.productId) ?? 0) + l.quantity);
    if (sold.size) {
      const cut = (d?: { items: CatalogProduct[] }) => (d ? { ...d, items: d.items.map((p) => (sold.has(p.id) && p.trackInventory ? { ...p, stockQty: Math.max(0, p.stockQty - sold.get(p.id)!) } : p)) } : d);
      const cacheName = `products.${activeWarehouseId || 'all'}`;
      qc.setQueryData<{ items: CatalogProduct[] }>(['commerce', 'products', cid, 'pos-picker', activeWarehouseId], (d) => cut(d ?? loadCache<{ items: CatalogProduct[] }>(cid, cacheName)?.data));
      const saved = loadCache<{ items: CatalogProduct[] }>(cid, cacheName)?.data;
      if (saved) saveCache(cid, cacheName, cut(saved));
    }
    return sale;
  };

  const clearAfterSale = () => {
    setCart([]);
    checkoutKeyRef.current = `pos-${safeRandomId()}`; // next cart, next sale
    setOrderDisc(null);
    setDiscReason('');
    setShowDisc(null);
    setPaidNow('');
    setPayLines([]);
    setSelectedCustomerId('');
    setCustomerName('');
    setCustomerPhone('');
    setCashTendered('');
  };

  const startQrCheckoutMut = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (cart.length === 0) throw new Error('Please select at least one product');
      // Other payments (e.g. cash part of a split) are recorded first; the KHQR is for what is left.
      const res = await api<{
        order: { id: string; orderNumber: string; grandTotal: number; paidAmount: number };
        invoiceDocumentId: string | null;
        payToken: string | null;
      }>('/commerce/pos/checkout', { method: 'POST', body: checkoutBody(paysForServer(qrLine)) });
      if (!res.payToken) throw new Error('Could not generate KHQR payment session');
      const payInfo = await fetch(`/api/v1/public/pay/${encodeURIComponent(res.payToken)}`).then((r) => r.json()) as {
        khqr?: { qrImage?: string | null; merchantName?: string | null } | null;
        order?: { orderNumber?: string; balance?: number };
      };
      const amount = r2(payInfo.order?.balance ?? res.order.grandTotal - (res.order.paidAmount ?? 0));
      return {
        orderId: res.order.id,
        orderNumber: res.order.orderNumber,
        invoiceDocumentId: res.invoiceDocumentId,
        payToken: res.payToken,
        amount,
        amountKhr: Math.round(amount * KHR_RATE),
        qrImage: payInfo.khqr?.qrImage ?? null,
        merchantName: payInfo.khqr?.merchantName ?? null,
      };
    },
    onSuccess: (s) => {
      printedRef.current = null;
      setCdFrozen({ ...displayFromCart('qr'), qrImage: s.qrImage, qrAmount: s.amount, qrAmountKhr: s.amountKhr, orderNumber: s.orderNumber });
      setQrSession({ ...s, status: 'WAITING', checking: false });
      // Reserve next idempotency key and clear cart since order is created
      clearAfterSale();
      invalidate();
    },
    onError: (e) => {
      if (isNetworkError(e)) {
        reportNetwork(false);
        toast.error(km ? 'គ្មានអ៊ីនធឺណិត — KHQR ត្រូវការអ៊ីនធឺណិត។ សូមប្រើសាច់ប្រាក់ ឬកាត។' : 'No internet — KHQR needs the internet. Take cash or card instead.');
        return;
      }
      creditErrorHandler(e);
    },
  });

  const handleQrPaidSuccess = (session: NonNullable<typeof qrSession>) => {
    setQrSession((cur) => (cur && cur.payToken === session.payToken ? { ...cur, status: 'PAID', checking: false } : cur));
    if (printedRef.current !== session.payToken) {
      printedRef.current = session.payToken;
      showThanks({ orderNumber: session.orderNumber, change: 0 });
      toast.success(km ? `បង់ប្រាក់ជោគជ័យ (${session.orderNumber}) — កំពុងបោះពុម្ពវិក្កយបត្រ!` : `Payment verified (${session.orderNumber}) — Auto-printing invoice!`);
      invalidate();
      triggerAutoPrintInvoice(`/api/v1/public/pay/${encodeURIComponent(session.payToken)}/invoice.pdf`);
    }
  };

  const checkQrNow = async (silent = false) => {
    if (!qrSession || qrSession.status === 'PAID') return;
    if (!silent) setQrSession((s) => (s ? { ...s, checking: true } : s));
    try {
      const r = await fetch(`/api/v1/public/pay/${encodeURIComponent(qrSession.payToken)}/check-status`, { method: 'POST' });
      const data = (await r.json().catch(() => ({}))) as { paid?: boolean };
      if (data.paid) {
        handleQrPaidSuccess(qrSession);
        return;
      }
      if (!silent) toast.info(km ? 'មិនទាន់ឃើញការបង់ប្រាក់ពីធនាគារនៅឡើយទេ' : 'Not yet received by bank — waiting for scan…');
    } catch {
      /* ignore transient poll error */
    } finally {
      if (!silent) setQrSession((s) => (s ? { ...s, checking: false } : s));
    }
  };

  useEffect(() => {
    if (!qrSession || qrSession.status !== 'WAITING') return;
    const id = setInterval(() => {
      void checkQrNow(true);
    }, 3500);
    return () => clearInterval(id);
  }, [qrSession?.payToken, qrSession?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const markQrPaidManuallyMut = useMutation({
    mutationFn: async () => {
      if (!qrSession) throw new Error('No active QR session');
      if (qrSession.invoiceDocumentId) {
        await api(`/documents/documents/${qrSession.invoiceDocumentId}/record-payment`, {
          method: 'POST',
          body: { amount: qrSession.amount, paymentMethod: qrLine?.method ?? 'KHQR', paymentReference: `POS-${qrLine?.method ?? 'KHQR'}`, generateReceipt: true },
        });
      }
      return qrSession;
    },
    onSuccess: (s) => handleQrPaidSuccess(s),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const completeSaleMut = useMutation({
    networkMode: 'always',
    mutationFn: async (): Promise<{ offline: OfflineSale } | { offline?: undefined; orderNumber: string; preview: SalesDoc | null }> => {
      if (cart.length === 0) throw new Error('Please select at least one product');
      const body = checkoutBody(paysForServer());
      if (!online && !offlinePos) throw new Error(offlineUpgradeMsg);
      if (!online) return { offline: queueOffline(body) };
      let res: { order: { id: string; orderNumber: string }; invoiceDocumentId: string | null; receiptDocumentId: string | null; changeDue: number; replayed: boolean };
      try {
        res = await api('/commerce/pos/checkout', { method: 'POST', body });
        reportNetwork(true);
      } catch (e) {
        // The internet dropped while sending: keep the sale (same key, so it is never made twice).
        if (isNetworkError(e)) {
          reportNetwork(false);
          if (!offlinePos) throw new Error(tx('No internet. Try again when you are back online.', 'គ្មានអ៊ីនធឺណិត។ សូមព្យាយាមម្ដងទៀតពេលមានអ៊ីនធឺណិត។'));
          return { offline: queueOffline(body) };
        }
        throw e;
      }
      // One payment: show its receipt. Split payment: show the invoice, which lists every payment.
      const targetDocId = res.receiptDocumentId && payMode === 'FULL' && cartSummary.pays.length === 1 ? res.receiptDocumentId : res.invoiceDocumentId;
      let preview: SalesDoc | null = null;
      if (targetDocId) {
        const docRes = await api<{ document: SalesDoc }>(`/documents/documents/${targetDocId}`).catch(() => null);
        preview = docRes?.document ?? null;
      }
      return { orderNumber: res.order.orderNumber, preview };
    },
    onSuccess: (res) => {
      const change = cartSummary.change;
      setCdFrozen(displayFromCart('thanks'));
      if (res.offline) {
        toast.success(km ? `បានរក្សាទុកការលក់ក្រៅបណ្តាញ ${res.offline.display.number} — នឹងផ្ញើពេលមានអ៊ីនធឺណិត` : `Saved offline as ${res.offline.display.number} — it will be sent when the internet is back`);
        setOfflineDone(res.offline);
        showThanks({ orderNumber: res.offline.display.number, change });
      } else {
        toast.success(
          cartSummary.paid > 0
            ? km
              ? `បានបញ្ចប់ការលក់ ${res.orderNumber} និងចេញវិក្កយបត្រ + បង្កាន់ដៃ!`
              : `Sale ${res.orderNumber} completed — Invoice & POS Receipt issued!`
            : km
              ? `បានចេញវិក្កយបត្រលក់ ${res.orderNumber}!`
              : `Sales Order ${res.orderNumber} confirmed & A4 Invoice issued!`,
        );
        showThanks({ orderNumber: res.orderNumber, change });
        if (res.preview) setPreviewDoc(res.preview);
        invalidate();
      }
      setPayModalOpen(false);
      clearAfterSale();
    },
    onError: creditErrorHandler,
  });

  const cdState: CustomerDisplayState =
    cdThanks && cdFrozen
      ? { ...cdFrozen, mode: 'thanks', change: cdThanks.change, orderNumber: cdThanks.orderNumber }
      : qrSession && qrSession.status === 'WAITING' && cdFrozen
        ? { ...cdFrozen, mode: 'qr', offline: !online }
        : cart.length
          ? displayFromCart(payModalOpen ? 'pay' : 'cart')
          : displayFromCart('idle');

  /** A small 80 mm receipt for a sale made offline (the official invoice is issued when it is sent). */
  const printOfflineReceipt = (sale: OfflineSale) => {
    const d = sale.display;
    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    const method = (m: string) => ({ CASH: 'Cash / សាច់ប្រាក់', KHQR: 'KHQR', BANK_TRANSFER: 'Bank / ធនាគារ', CARD: 'Card / កាត' })[m] ?? m;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(d.number)}</title><style>
      @page{size:80mm auto;margin:4mm}body{font-family:'Kantumruy Pro',Arial,sans-serif;font-size:12px;width:72mm;margin:0 auto;color:#000}
      h1{font-size:15px;text-align:center;margin:0 0 2px}.c{text-align:center}.r{text-align:right}table{width:100%;border-collapse:collapse}
      td{padding:2px 0;vertical-align:top}.t td{border-top:1px dashed #000;padding-top:4px;font-weight:bold}.note{margin-top:8px;border:1px dashed #000;padding:4px;font-size:11px;text-align:center}
      </style></head><body>
      <h1>${esc(activeCompany?.name ?? 'AutoBooks')}</h1>
      <div class="c">${esc(d.number)} · ${new Date(sale.createdAt).toLocaleString('en-GB')}</div>
      <div class="c">${esc(d.customerName)}</div><br>
      <table>${d.items.map((i) => `<tr><td>${esc(i.name)}<br>${i.qty} × $${i.price.toFixed(2)}</td><td class="r">$${i.total.toFixed(2)}</td></tr>`).join('')}
      <tr class="t"><td>Total / សរុប</td><td class="r">$${d.total.toFixed(2)}<br>${d.totalKhr.toLocaleString('en-US')} ៛</td></tr>
      ${d.payments.map((p) => `<tr><td>${method(p.method)}</td><td class="r">$${p.amount.toFixed(2)}</td></tr>`).join('')}
      ${d.change > 0.004 ? `<tr><td>Change / ប្រាក់អាប់</td><td class="r">$${d.change.toFixed(2)}</td></tr>` : ''}</table>
      <div class="note">Offline receipt — the official invoice is issued when the shop is back online.<br>បង្កាន់ដៃក្រៅបណ្តាញ — វិក្កយបត្រផ្លូវការនឹងចេញពេលមានអ៊ីនធឺណិត។</div>
      <p class="c">Thank you! / អរគុណ!</p></body></html>`;
    const iframe = document.createElement('iframe');
    Object.assign(iframe.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument!;
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => iframe.remove(), 60_000);
    }, 300);
  };

  /** Put a refused offline sale back in the cart, to fix it (e.g. less stock) and sell again. */
  const loadOfflineIntoCart = (sale: OfflineSale) => {
    const items = (sale.body.items as Array<{ productId?: string | null; variantSku?: string | null; productName?: string; unitPrice?: number; quantity: number }>) ?? [];
    setCart(
      items.map((it, i) => ({
        key: it.productId ? `${it.productId}${it.variantSku ? `:${it.variantSku}` : ''}` : `custom-${i}-${Date.now()}`,
        productId: it.productId ?? undefined,
        variantSku: it.variantSku ?? null,
        name: sale.display.items[i]?.name ?? it.productName ?? 'Item',
        quantity: it.quantity,
        unitPrice: sale.display.items[i]?.price ?? it.unitPrice ?? 0,
        maxStock: products.find((p) => p.id === it.productId)?.stockQty,
      })),
    );
    setCustomerName(sale.display.customerName === 'Walk-in Customer' ? '' : sale.display.customerName);
    checkoutKeyRef.current = `pos-${safeRandomId()}`;
    offlineQ.discard(sale.id);
    setShowOfflineModal(false);
  };

  /** Open the pay window with one payment line for the whole total. */
  const openPay = () => {
    const method: PayMethod = !online && paymentMethod === 'KHQR' ? 'CASH' : paymentMethod;
    setPayMode('FULL');
    setPayLines([{ id: safeRandomId(), method, amount: cartSummary.total.toFixed(2), reference: '' }]);
    setPayModalOpen(true);
  };
  const setLine = (id: string, patch: Partial<PayLine>) => setPayLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const addSplitLine = () => {
    if (!posAdvanced) {
      toast.info(posUpgradeMsg);
      return;
    }
    const used = new Set(payLines.map((l) => l.method));
    const next = (['CASH', 'KHQR', 'BANK_TRANSFER', 'CARD'] as PayMethod[]).find((m) => !used.has(m) && (online || m !== 'KHQR')) ?? 'CARD';
    setPayLines((ls) => [...ls, { id: safeRandomId(), method: next, amount: cartSummary.balance > 0 ? cartSummary.balance.toFixed(2) : '', reference: '' }]);
  };
  // A KHQR line in a full payment always covers what the other lines leave.
  useEffect(() => {
    if (payMode !== 'FULL' || !online || channel !== 'POS') return;
    setPayLines((ls) => {
      const q = ls.find((l) => l.method === 'KHQR');
      if (!q) return ls;
      const others = r2(ls.filter((l) => l.id !== q.id).reduce((n, l) => n + (Number(l.amount) || 0), 0));
      const need = Math.max(0, r2(cartSummary.total - others)).toFixed(2);
      return q.amount === need ? ls : ls.map((l) => (l.id === q.id ? { ...l, amount: need } : l));
    });
  }, [payLines, payMode, online, channel, cartSummary.total]);
  const payReady =
    cart.length > 0 &&
    !discountBlocked &&
    !cartSummary.nonCashOver &&
    (payMode === 'UNPAID' ||
      (payMode === 'FULL' && (cartSummary.balance <= 0.004 || isOfflineQrMode)) ||
      (payMode === 'CUSTOM' && cartSummary.tendered > 0 && !cartSummary.pays.some((l) => l.method === 'KHQR' && online && channel === 'POS')));

  const recordPayMut = useMutation({
    mutationFn: () =>
      api<{ document: SalesDoc; generatedReceiptId: string | null }>(`/documents/documents/${payDoc!.id}/record-payment`, {
        method: 'POST',
        body: {
          amount: Number(payAmount),
          paymentMethod: payMethod,
          paymentReference: payRef.trim() || null,
          generateReceipt: true,
          ledgerAccountCode: payAccount || null,
          idempotencyKey: payKeyRef.current,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានកត់ត្រាការបង់ប្រាក់ និងចេញបង្កាន់ដៃ!' : 'Payment recorded & receipt auto-issued!');
      payKeyRef.current = `docpay-${safeRandomId()}`; // next payment, new key
      // The payment lands on the sale order too: refresh what customers owe everywhere.
      void qc.invalidateQueries({ queryKey: ['commerce'] });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
      void qc.invalidateQueries({ queryKey: ['customer-credit'] });
      setPayDoc(null);
      setPayAmount('');
      setPayRef('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const voidMut = useMutation({
    mutationFn: () => api(`/documents/documents/${voidDoc!.id}/void`, { method: 'POST', body: { reason: voidReason.trim() } }),
    onSuccess: () => {
      toast.info('Invoice voided (record preserved)');
      setVoidDoc(null);
      setVoidReason('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const bodyContent = (
    <div className={cx('mx-auto flex w-full flex-col gap-5', isFullscreen ? 'max-w-none p-4 sm:p-6' : 'max-w-[1440px] px-space-lg py-space-lg', km && 'font-khmer')}>
      {tab === 'pos' && !isFullscreen ? null : !isFullscreen ? (
        <AdminHero
          icon="receipt_long"
          title={km ? 'វិក្កយបត្រលក់ និង POS លក់រហ័ស' : 'Sales Invoices & Quick POS'}
          badge={<span className="rounded-full bg-emerald-400/25 px-3 py-0.5 font-code-mono text-xs font-bold text-emerald-100">POS · A4 VAT · 80mm · 58mm</span>}
          actions={
            <>
              <button type="button" onClick={toggleFullscreen} className="inline-flex h-10 items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 text-sm font-semibold text-blue-700 hover:bg-blue-100">
                <Icon name="fullscreen" className="text-[18px]" /> {km ? 'ពេញអេក្រង់' : 'Full Screen'}
              </button>
              <button type="button" onClick={() => setTab('pos')} className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
                <Icon name="point_of_sale" className="text-[18px]" /> {km ? 'លក់រហ័ស (POS)' : 'Quick Sale POS'}
              </button>
            </>
          }
          stats={[
            { icon: 'receipt_long', label: km ? 'វិក្កយបត្រ' : 'Invoices', value: fmtInt(metrics.totalCount), color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'attach_money', label: km ? 'សរុបបានចេញ' : 'Total Billed', value: `$${metrics.billed.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: 'bg-indigo-400/20 text-indigo-200' },
            { icon: 'verified', label: km ? 'ប្រមូលបាន' : 'Collected', value: `$${metrics.collected.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'pending_actions', label: km ? 'នៅជំពាក់' : 'Outstanding', value: `$${metrics.outstanding.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: 'bg-amber-500/20 text-amber-300' },
          ]}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#141b2d] px-5 py-3 text-white shadow-md">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
              <Icon name="point_of_sale" className="text-[20px]" />
            </span>
            <div>
              <div className="text-sm font-black">{km ? 'ផ្ទាំងលក់រហ័ស និងវិក្កយបត្រ (ពេញអេក្រង់)' : 'AutoBooks POS & Sales Invoice Terminal'}</div>
              <div className="font-code-mono text-[10px] text-white/70">{activeCompany?.name} · Live Stock &amp; Auto-Invoice</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-full bg-white/10 p-1">
              <button type="button" onClick={() => (setLang('en'), window.localStorage.setItem('nexora-lang', 'en'))} className={cx('rounded-full px-2.5 py-0.5 text-xs font-bold', lang === 'en' ? 'bg-white text-[#141b2d]' : 'text-white/75')}>EN</button>
              <button type="button" onClick={() => (setLang('km'), window.localStorage.setItem('nexora-lang', 'km'))} className={cx('rounded-full px-2.5 py-0.5 text-xs font-bold', lang === 'km' ? 'bg-white text-[#141b2d]' : 'text-white/75')} style={{ fontFamily: "'Kantumruy Pro', sans-serif" }}>ខ្មែរ</button>
            </div>
            <button type="button" onClick={toggleFullscreen} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/15 px-3.5 text-xs font-bold text-white hover:bg-white/25">
              <Icon name="fullscreen_exit" className="text-[17px]" /> {km ? 'ចាកចេញពីពេញអេក្រង់' : 'Exit Full Screen'}
            </button>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-surface-container-lowest p-2.5 shadow-sm ring-1 ring-outline-variant/15">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['pos', 'point_of_sale', km ? 'លក់រហ័ស & ជ្រើសផលិតផល' : 'Quick Sale / POS'],
              ['all', 'receipt_long', km ? 'វិក្កយបត្រទាំងអស់' : 'All Documents'],
              ['invoices', 'description', km ? 'វិក្កយបត្រលក់' : 'Sales Invoices'],
              ['receipts', 'receipt', km ? 'បង្កាន់ដៃ POS' : 'POS Receipts'],
              ['unpaid', 'pending_actions', km ? 'នៅជំពាក់' : 'Unpaid / Partial'],
              ['paid', 'verified', km ? 'បង់រួច' : 'Paid'],
              ['templates', 'layers', km ? 'គំរូឯកសារ' : 'Templates'],
            ] as [MainTab, string, string][]
          ).map(([k, icon, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={cx(
                'inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition-colors',
                tab === k ? 'bg-primary text-white shadow-xs' : 'bg-surface-container-low/70 text-on-surface-variant hover:bg-surface-container',
              )}
            >
              <Icon name={icon} className="text-[16px]" />
              {lbl}
            </button>
          ))}
        </div>

        {tab !== 'pos' && tab !== 'templates' && (
          <div className="relative">
            <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-outline" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={km ? 'ស្វែងរកលេខវិក្កយបត្រ ឬអតិថិជន…' : 'Search invoice # or customer…'}
              className="h-9 w-56 rounded-full bg-surface-container-low pl-8 pr-3 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
        )}
      </div>

      {/* TAB 1: QUICK SALE / POS SPLIT-SCREEN WORKBENCH */}
      {/* ═══════════════════════ TAB 1: REDESIGNED INTERACTIVE POS ═══════════════════════ */}
      {tab === 'pos' && (
        <div className="space-y-2.5">
          {/* Optional camera / barcode scanner, custom item and quick-add product (unchanged behaviour) */}
          {showScannerBar && (
            <ProductScanner
              context="POS"
              autoFocusInput={true}
              onFound={(prod) => addScannedProductToCart(prod)}
              onNotFound={({ code, format, suggestedSku }) => setQuickAddState({ open: true, barcode: code, format, suggestedSku })}
            />
          )}
          <QuickAddProductModal
            open={quickAddState.open}
            onClose={() => setQuickAddState({ open: false, barcode: '' })}
            initialBarcode={quickAddState.barcode}
            initialFormat={quickAddState.format}
            suggestedSku={quickAddState.suggestedSku}
            onCreated={(prod) => addScannedProductToCart(prod)}
          />
          {showCustomItem && (
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-indigo-200 bg-indigo-50/60 p-2.5 text-xs">
              <input
                value={customItemName}
                onChange={(e) => setCustomItemName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addCustomLine()}
                placeholder={tx('Item or service name…', 'ឈ្មោះទំនិញ ឬសេវាកម្ម…')}
                className="h-9 min-w-[180px] flex-1 rounded-xl border border-slate-200 bg-white px-3"
              />
              <input type="number" step="any" value={customItemPrice} onChange={(e) => setCustomItemPrice(e.target.value)} placeholder={tx('Price ($)', 'តម្លៃ ($)')} className="h-9 w-28 rounded-xl border border-slate-200 bg-white px-3 font-code-mono" />
              <button type="button" onClick={addCustomLine} className="h-9 rounded-xl bg-blue-600 px-4 font-bold text-white hover:bg-blue-700">
                {tx('Add to cart', 'បន្ថែមចូលកន្ត្រក')}
              </button>
            </div>
          )}

          {/* ── POS WORKSPACE: cart on the left, products on the right ── */}
          <div className={cx('grid grid-cols-1 gap-3 lg:grid-cols-[minmax(380px,5fr)_7fr]', isFullscreen ? 'lg:h-[calc(100vh-120px)]' : 'lg:h-[calc(100vh-180px)]', 'lg:min-h-[600px]')}>
            {/* LEFT: customer, warehouse, cart lines, discount, totals, Hold / Cancel / Pay */}
            <section className="flex min-h-[520px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:min-h-0">
              <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 p-2.5">
                <div className="relative flex min-w-[150px] flex-1 items-center">
                  <Icon name="person" className="pointer-events-none absolute left-2.5 text-[17px] text-slate-400" />
                  <select
                    value={selectedCustomerId}
                    onChange={(e) => handleCustomerPick(e.target.value)}
                    aria-label={tx('Customer', 'អតិថិជន')}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2 text-xs font-bold text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none"
                  >
                    <option value="">{tx('Walk-in customer', 'អតិថិជនទូទៅ')}</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} {c.phone ? `(${c.phone})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCustomerInputs((s) => !s)}
                  title={tx('Customer name / phone', 'ឈ្មោះ / លេខទូរស័ព្ទអតិថិជន')}
                  className={cx('flex h-9 w-9 items-center justify-center rounded-lg', showCustomerInputs ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700 hover:bg-blue-100')}
                >
                  <Icon name="person_add" className="text-[18px]" />
                </button>
                {saleWarehouses.length > 1 && (
                  <div className="relative flex min-w-[140px] flex-1 items-center" title={tx('Warehouse the goods leave from', 'ឃ្លាំងដែលទំនិញចេញ')}>
                    <Icon name="warehouse" className="pointer-events-none absolute left-2.5 text-[17px] text-amber-600" />
                    <select
                      value={activeWarehouseId}
                      aria-label={tx('Warehouse', 'ឃ្លាំង')}
                      onChange={(e) => {
                        setSaleWarehouseId(e.target.value);
                        if (cart.length) toast.info(tx('Warehouse changed — stock is now checked in the new warehouse', 'បានប្តូរឃ្លាំង — ស្តុកនឹងពិនិត្យពីឃ្លាំងថ្មី'));
                      }}
                      className={cx(
                        'h-9 w-full rounded-lg border pl-8 pr-2 text-xs font-bold focus:border-blue-500 focus:outline-none',
                        activeWarehouseId ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-200 bg-slate-50 text-slate-700',
                      )}
                    >
                      <option value="">{tx('Default warehouse', 'ឃ្លាំងលំនាំដើម')}</option>
                      {saleWarehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                          {w.branch?.name ? ` · ${w.branch.name}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {showCustomerInputs && (
                <div className="grid grid-cols-2 gap-1.5 border-b border-blue-100 bg-blue-50/50 p-2 text-xs">
                  <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder={tx('Customer name…', 'ឈ្មោះអតិថិជន…')} className="h-8 rounded-lg border border-slate-200 bg-white px-2.5" />
                  <input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder={tx('Phone / Telegram…', 'លេខទូរស័ព្ទ / Telegram…')} className="h-8 rounded-lg border border-slate-200 bg-white px-2.5" />
                </div>
              )}

              {credit && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[11px]">
                  <span className="font-bold text-slate-700">{credit.termsDays === 0 ? tx('Due on receipt', 'បង់ពេលទទួល') : `${tx('Terms', 'លក្ខខណ្ឌ')}: Net ${credit.termsDays}`}</span>
                  <span className="text-slate-600">
                    {tx('Owes', 'ជំពាក់')} <b className="text-slate-900">${credit.owed.toFixed(2)}</b>
                  </span>
                  {credit.creditLimit !== null && (
                    <span className={cx('text-slate-600', credit.available !== null && credit.available < cartSummary.total && 'font-bold text-red-700')}>
                      {tx('Limit', 'កម្រិតជំពាក់')} ${credit.creditLimit.toFixed(2)} · {tx('left', 'នៅសល់')} ${Math.max(0, credit.available ?? 0).toFixed(2)}
                    </span>
                  )}
                  {credit.overdueCount > 0 && (
                    <span className="rounded-full bg-red-50 px-2 py-0.5 font-bold text-red-700">
                      {credit.overdueCount} {tx('overdue', 'ហួសកំណត់')} · ${credit.overdue.toFixed(2)}
                    </span>
                  )}
                  <label className="flex items-center gap-1 text-slate-600">
                    {tx('Due', 'ផុតកំណត់')}
                    <input type="date" value={saleDueDate} onChange={(e) => setSaleDueDate(e.target.value)} title={tx('Leave empty to use the customer terms', 'ទុកទទេ ដើម្បីប្រើលក្ខខណ្ឌអតិថិជន')} className="h-6 rounded border border-slate-200 bg-white px-1 text-[11px]" />
                  </label>
                  {credit.canAllowOverLimit && credit.creditLimit !== null && (
                    <label className="flex items-center gap-1 font-semibold text-slate-700">
                      <input type="checkbox" checked={allowOverLimit} onChange={(e) => setAllowOverLimit(e.target.checked)} />
                      {tx('Allow over limit', 'អនុញ្ញាតលើសកម្រិត')}
                    </label>
                  )}
                  <Link to={`/app/customers/statements?customer=${selectedCustomerId}`} className="ml-auto font-bold text-blue-700 hover:underline">
                    {tx('Statement', 'របាយការណ៍')} →
                  </Link>
                </div>
              )}

              {/* Order channel */}
              <div className="grid grid-cols-4 gap-1 px-2.5 pt-2 text-[11px] font-bold">
                {(
                  [
                    { k: 'POS', label: tx('Walk-in', 'ទិញផ្ទាល់') },
                    { k: 'FACEBOOK', label: 'Facebook' },
                    { k: 'INSTAGRAM', label: 'Instagram' },
                    { k: 'MANUAL', label: tx('Delivery', 'ដឹកជញ្ជូន') },
                  ] as const
                ).map((ch) => (
                  <button key={ch.k} type="button" onClick={() => setChannel(ch.k)} className={cx('h-7 rounded-md', channel === ch.k ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                    {ch.label}
                  </button>
                ))}
              </div>

              {/* Cart lines */}
              <div className="mt-1.5 grid grid-cols-[1fr_104px_62px_70px_26px] gap-1 border-b border-slate-100 px-3 pb-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                <span>{tx('Product', 'ផលិតផល')}</span>
                <span className="text-center">{tx('Qty', 'ចំនួន')}</span>
                <span className="text-right">{tx('Price', 'តម្លៃ')}</span>
                <span className="text-right">{tx('Amount', 'សរុប')}</span>
                <span />
              </div>
              <div className="min-h-[160px] flex-1 overflow-y-auto px-1.5 py-1 text-xs">
                {cart.length === 0 ? (
                  <div className="flex h-full min-h-[150px] flex-col items-center justify-center text-center text-slate-400">
                    <Icon name="shopping_cart" className="text-[34px] opacity-50" />
                    <p className="mt-1.5 text-xs font-semibold text-slate-500">{tx('Tap a product or scan a barcode', 'ចុចលើផលិតផល ឬស្កេន Barcode')}</p>
                  </div>
                ) : (
                  cart.map((l, idx) => {
                    const lineNet = cartSummary.lines[idx]?.net ?? l.quantity * l.unitPrice;
                    return (
                      <div key={l.key} className="border-b border-slate-100 last:border-0">
                        <div className="grid grid-cols-[1fr_104px_62px_70px_26px] items-center gap-1 rounded-lg px-1.5 py-1.5 hover:bg-slate-50">
                          <div className="min-w-0">
                            <div className="truncate text-[12.5px] font-semibold text-slate-900" title={l.name}>
                              {l.name}
                            </div>
                            <button
                              type="button"
                              onClick={() => setLineDiscOpen(lineDiscOpen === l.key ? null : l.key)}
                              className={cx('mt-0.5 inline-flex items-center gap-0.5 rounded px-1.5 py-px text-[10px] font-bold', l.discount ? 'bg-rose-100 text-rose-700' : 'bg-sky-50 text-sky-700 hover:bg-sky-100')}
                            >
                              {l.discount ? `−${l.discount.value}${l.discount.type === 'PERCENT' ? '%' : '$'}` : tx('Discount', 'បញ្ចុះតម្លៃ')}
                              <Icon name="edit" className="text-[11px]" />
                            </button>
                          </div>
                          <div className="flex items-center justify-center gap-0.5">
                            <button type="button" aria-label={tx('Less', 'ដក')} onClick={() => updateCartQty(l.key, -1)} className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-100 font-black text-slate-700 hover:bg-slate-200">
                              −
                            </button>
                            <input
                              inputMode="numeric"
                              aria-label={tx('Quantity', 'ចំនួន')}
                              value={l.quantity}
                              onChange={(e) => {
                                const n = Math.floor(Number(e.target.value.replace(/\D/g, '')) || 0);
                                if (n > 0) updateCartQty(l.key, n - l.quantity);
                              }}
                              className="h-7 w-10 rounded-md border border-slate-200 text-center font-code-mono text-xs font-bold text-slate-900 focus:border-blue-500 focus:outline-none"
                            />
                            <button type="button" aria-label={tx('More', 'បន្ថែម')} onClick={() => updateCartQty(l.key, 1)} className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-100 font-black text-slate-700 hover:bg-slate-200">
                              +
                            </button>
                          </div>
                          <div className="text-right font-code-mono text-[11px] text-slate-500">${l.unitPrice.toFixed(2)}</div>
                          <div className="text-right font-code-mono text-[12px] font-bold text-slate-900">${lineNet.toFixed(2)}</div>
                          <button type="button" onClick={() => setCart((prev) => prev.filter((x) => x.key !== l.key))} className="flex h-6 w-6 items-center justify-center rounded text-rose-400 hover:bg-rose-50 hover:text-rose-600" title={tx('Remove', 'លុប')}>
                            <Icon name="delete" className="text-[16px]" />
                          </button>
                        </div>
                        {lineDiscOpen === l.key && (
                          <div className="mx-1.5 mb-1.5 flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5">
                            <span className="text-[10px] font-bold uppercase text-slate-500">{tx('Item discount', 'បញ្ចុះលើទំនិញនេះ')}</span>
                            <div className="w-40">
                              <DiscountInput compact label={`Discount for ${l.name}`} value={l.discount ?? null} onChange={(d) => setCart((prev) => prev.map((x) => (x.key === l.key ? { ...x, discount: d } : x)))} />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {/* Discount, VAT, totals, buttons */}
              <div className="space-y-2 border-t border-slate-200 p-2.5 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500">{tx('Discount', 'បញ្ចុះតម្លៃ')}</label>
                    <div className="mt-0.5">
                      <DiscountInput compact label="Order discount" value={orderDisc} onChange={setOrderDisc} />
                    </div>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500">VAT (%)</label>
                    <div className="mt-0.5">
                      <VatChoice compact value={Number(taxRatePct) || 0} onChange={(n) => setTaxRatePct(String(n))} className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 font-code-mono text-xs font-semibold text-slate-900" />
                    </div>
                  </div>
                </div>
                {cartSummary.discount > 0 && (
                  <div className="space-y-1">
                    <ReasonSelect value={discReason} onChange={setDiscReason} reasons={discountInfo?.reasons ?? []} km={km} />
                    <LimitHint pct={cartSummary.discountPct} limit={myDiscountLimit} km={km} />
                  </div>
                )}
                <div className="flex items-end justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2">
                  <div className="space-y-0.5 text-[11px] text-slate-500">
                    <div>
                      {tx('Items', 'ចំនួនសរុប')}: <b className="font-code-mono text-slate-800">{cart.reduce((s, l) => s + l.quantity, 0)}</b>
                    </div>
                    <div>
                      {tx('Subtotal', 'សរុបរង')}: <b className="font-code-mono text-slate-800">${cartSummary.subtotal.toFixed(2)}</b>
                    </div>
                    {cartSummary.discount > 0 && (
                      <div className="text-rose-600">
                        {tx('Discount', 'បញ្ចុះ')}: <b className="font-code-mono">−${cartSummary.discount.toFixed(2)}</b>
                      </div>
                    )}
                    {cartSummary.tax > 0 && (
                      <div>
                        VAT {taxRatePct}%: <b className="font-code-mono text-slate-800">${cartSummary.tax.toFixed(2)}</b>
                      </div>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] font-bold uppercase text-slate-500">{tx('Total', 'សរុប')}</div>
                    <div className="font-code-mono text-[26px] font-black leading-none text-emerald-600">${cartSummary.total.toFixed(2)}</div>
                    <div className="font-code-mono text-[12px] font-bold text-slate-500">{cartSummary.totalKhr.toLocaleString()} ៛</div>
                  </div>
                </div>
                <div className="grid grid-cols-[1fr_1fr_1.4fr] gap-2">
                  <button type="button" disabled={cart.length === 0} onClick={holdCurrentCart} className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-pink-500 text-[13px] font-black text-white hover:bg-pink-600 disabled:opacity-40">
                    <Icon name="pan_tool" className="text-[17px]" />
                    {tx('Hold', 'ផ្អាក')}
                  </button>
                  <button
                    type="button"
                    disabled={cart.length === 0}
                    onClick={() => (cart.length < 3 || window.confirm(tx('Clear this cart?', 'សម្អាតកន្ត្រកនេះ?'))) && resetCart()}
                    className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-rose-600 text-[13px] font-black text-white hover:bg-rose-700 disabled:opacity-40"
                  >
                    <Icon name="close" className="text-[17px]" />
                    {tx('Cancel', 'បោះបង់')}
                  </button>
                  <button type="button" disabled={cart.length === 0 || discountBlocked} onClick={openPay} className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 text-[14px] font-black text-white shadow-sm hover:bg-emerald-700 disabled:opacity-40">
                    <Icon name="payments" className="text-[18px]" />
                    {tx('Pay', 'ទូទាត់')}
                  </button>
                </div>
                {/* Status bar: internet, offline sales, customer screen */}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] font-semibold">
                  <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5', online ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-100 text-amber-800')}>
                    <span className={cx('h-2 w-2 rounded-full', online ? 'bg-emerald-500' : 'animate-pulse bg-amber-500')} />
                    {online ? tx('Online', 'មានអ៊ីនធឺណិត') : tx('Offline — sales are saved on this device', 'គ្មានអ៊ីនធឺណិត — ការលក់រក្សាទុកលើឧបករណ៍នេះ')}
                  </span>
                  <button type="button" onClick={() => setShowOfflineModal(true)} className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5', offlineQ.failed ? 'bg-red-50 text-red-700' : offlineQ.waiting ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                    <Icon name={offlineQ.failed ? 'error' : offlineQ.waiting ? 'cloud_upload' : 'cloud_done'} className="text-[14px]" />
                    {tx('Offline sales', 'ការលក់ក្រៅបណ្តាញ')}
                    {offlineQ.waiting + offlineQ.failed > 0 && <b>({offlineQ.waiting + offlineQ.failed})</b>}
                  </button>
                  <button type="button" onClick={() => (display.isOpen ? display.close() : !posAdvanced ? toast.info(posUpgradeMsg) : !display.open() && toast.error(tx('Allow pop-ups for AutoBooks to open the customer screen', 'សូមអនុញ្ញាត pop-up ដើម្បីបើកអេក្រង់អតិថិជន')))} className={cx('ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5', display.isOpen ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                    <Icon name="connected_tv" className="text-[14px]" />
                    {display.isOpen ? tx('Customer screen on', 'អេក្រង់អតិថិជន បើក') : tx('Customer screen', 'អេក្រង់អតិថិជន')}
                  </button>
                </div>
              </div>
            </section>

            {/* RIGHT: search, tools, categories, product photos */}
            <section className="flex min-h-[520px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:min-h-0">
              <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 p-2.5">
                <div className="relative min-w-[200px] flex-1">
                  <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-slate-400" />
                  <input
                    value={prodSearch}
                    onChange={(e) => setProdSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && prodSearch.trim()) {
                        const typed = prodSearch.trim().toLowerCase();
                        const exact = products.find((p) => matchesShortCode(p, typed)) ?? products.find((p) => p.sku.toLowerCase() === typed || p.name.toLowerCase() === typed);
                        if (exact) {
                          addProductToCart(exact);
                          setProdSearch('');
                        } else if (filteredProducts.length === 1) {
                          addProductToCart(filteredProducts[0]);
                          setProdSearch('');
                        }
                      }
                    }}
                    placeholder={tx('Search or scan: name, code, barcode…', 'ស្វែងរក ឬស្កេន៖ ឈ្មោះ កូដ បាកូដ…')}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-8 text-xs font-medium text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                  />
                  {prodSearch && (
                    <button type="button" onClick={() => setProdSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700" aria-label={tx('Clear', 'សម្អាត')}>
                      <Icon name="close" className="text-[15px]" />
                    </button>
                  )}
                </div>
                {(
                  [
                    { icon: 'barcode_scanner', label: tx('Camera scan', 'ស្កេនកាមេរ៉ា'), on: showScannerBar, click: () => setShowScannerBar((v) => !v), cls: 'bg-slate-100 text-slate-700' },
                    { icon: 'connected_tv', label: tx('Customer screen', 'អេក្រង់អតិថិជន'), on: display.isOpen, click: () => (display.isOpen ? display.close() : !posAdvanced ? toast.info(posUpgradeMsg) : !display.open() && toast.error(tx('Allow pop-ups for AutoBooks to open the customer screen', 'សូមអនុញ្ញាត pop-up ដើម្បីបើកអេក្រង់អតិថិជន'))), cls: 'bg-sky-50 text-sky-700' },
                    { icon: 'pause_circle', label: tx('Held orders', 'ការលក់ដែលផ្អាក'), on: false, click: () => setShowHeldModal(true), cls: 'bg-pink-50 text-pink-700', badge: heldOrders.length },
                    { icon: 'add_circle', label: tx('Custom item', 'ទំនិញផ្សេង'), on: showCustomItem, click: () => setShowCustomItem((v) => !v), cls: 'bg-indigo-50 text-indigo-700' },
                    { icon: offlineQ.waiting ? 'cloud_upload' : 'cloud_done', label: tx('Offline sales', 'ការលក់ក្រៅបណ្តាញ'), on: false, click: () => setShowOfflineModal(true), cls: offlineQ.failed ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700', badge: offlineQ.waiting + offlineQ.failed },
                    { icon: isFullscreen ? 'fullscreen_exit' : 'fullscreen', label: isFullscreen ? tx('Exit full screen', 'ចាកចេញពីពេញអេក្រង់') : tx('Full screen', 'ពេញអេក្រង់'), on: false, click: toggleFullscreen, cls: 'bg-slate-100 text-slate-700' },
                  ] as Array<{ icon: string; label: string; on: boolean; click: () => void; cls: string; badge?: number }>
                ).map((b) => (
                  <button key={b.icon + b.label} type="button" onClick={b.click} title={b.label} aria-label={b.label} className={cx('relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors hover:brightness-95', b.on ? 'bg-blue-600 text-white' : b.cls)}>
                    <Icon name={b.icon} className="text-[19px]" />
                    {!!b.badge && <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[9px] font-black text-white">{b.badge}</span>}
                  </button>
                ))}
              </div>

              {/* Categories */}
              <div className="flex max-h-[76px] flex-wrap gap-1.5 overflow-y-auto border-b border-slate-100 px-2.5 py-2">
                <button type="button" onClick={() => setCatFilter('')} className={cx('h-7 rounded-full px-3 text-[11.5px] font-bold', !catFilter ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-blue-50 hover:text-blue-700')}>
                  {tx('All', 'ទាំងអស់')} <span className="opacity-70">({products.length})</span>
                </button>
                {categories.map((c) => (
                  <button key={c.id} type="button" onClick={() => setCatFilter(catFilter === c.id ? '' : c.id)} className={cx('h-7 rounded-full px-3 text-[11.5px] font-bold', catFilter === c.id ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-blue-50 hover:text-blue-700')}>
                    {c.name} <span className="opacity-70">({c._count.products})</span>
                  </button>
                ))}
              </div>

              {/* Product photos */}
              <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
                {productsQ.isPending && !productsQ.data ? (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5">
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
                      <Skeleton key={i} className="h-48 rounded-xl" />
                    ))}
                  </div>
                ) : filteredProducts.length === 0 ? (
                  <EmptyState
                    icon="inventory_2"
                    title={tx('No products found', 'មិនមានផលិតផលទេ')}
                    description={tx('Try another search or add a custom item.', 'សាកល្បងស្វែងរកឈ្មោះផ្សេង ឬបន្ថែមទំនិញផ្សេង។')}
                    action={
                      <Link to="/app/stock/products" className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-bold text-white">
                        <Icon name="add" className="text-[16px]" /> {tx('Add products', 'បន្ថែមផលិតផល')}
                      </Link>
                    }
                  />
                ) : (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5">
                    {filteredProducts.map((p) => {
                      const inCartQty = cart.filter((l) => l.productId === p.id).reduce((s, l) => s + l.quantity, 0);
                      const outOfStock = p.trackInventory && p.stockQty <= 0;
                      const lowStock = p.trackInventory && p.stockQty > 0 && p.stockQty <= (p.lowStockThreshold || 5);
                      const netPrice = Math.max(0, p.sellingPrice - p.discountAmount);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          disabled={outOfStock}
                          onClick={() => addProductToCart(p)}
                          title={km && p.nameKm ? p.nameKm : p.name}
                          className={cx(
                            'group flex flex-col overflow-hidden rounded-xl border bg-white text-left transition-all hover:border-blue-400 hover:shadow-md active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50',
                            inCartQty > 0 ? 'border-blue-500 ring-2 ring-blue-500/25' : 'border-slate-200',
                          )}
                        >
                          <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100">
                            {p.imageUrl ? (
                              <img src={p.imageUrl} alt="" loading="lazy" className="h-full w-full object-cover transition-transform group-hover:scale-105" />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-slate-300">
                                <Icon name="inventory_2" className="text-[40px]" />
                              </div>
                            )}
                            <span className="absolute left-1.5 top-1.5 rounded-md bg-blue-600 px-1.5 py-0.5 font-code-mono text-[11px] font-black text-white shadow">${netPrice.toFixed(2)}</span>
                            <span
                              className={cx(
                                'absolute right-1.5 top-1.5 rounded-md px-1.5 py-0.5 font-code-mono text-[10px] font-bold shadow',
                                outOfStock ? 'bg-rose-600 text-white' : lowStock ? 'bg-amber-400 text-amber-950' : 'bg-sky-500 text-white',
                              )}
                            >
                              {p.trackInventory ? (outOfStock ? tx('Sold out', 'អស់') : `${p.stockQty} ${p.unit || 'pcs'}`) : tx('Ready', 'មាន')}
                            </span>
                            {inCartQty > 0 && <span className="absolute bottom-1.5 left-1.5 rounded-md bg-emerald-600 px-1.5 py-0.5 font-code-mono text-[11px] font-black text-white shadow">×{inCartQty}</span>}
                          </div>
                          <div className="flex flex-1 flex-col gap-1 p-2">
                            <div className="line-clamp-2 text-[12.5px] font-bold leading-snug text-slate-900">{km && p.nameKm ? p.nameKm : p.name}</div>
                            <div className="mt-auto flex items-center justify-between gap-1">
                              <span className="flex min-w-0 items-center gap-1">
                                {p.shortCode && <span className="shrink-0 rounded bg-slate-900 px-1 font-code-mono text-[10px] font-bold text-white">{p.shortCode}</span>}
                                <span className="truncate font-code-mono text-[10px] text-slate-400">{p.sku}</span>
                              </span>
                              {p.category?.name && <span className="max-w-[45%] shrink-0 truncate rounded bg-sky-50 px-1.5 py-px text-[9.5px] font-bold text-sky-700">{p.category.name}</span>}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* ── PAY WINDOW: one or several payments ── */}
          <Modal
            open={payModalOpen}
            wide
            onClose={() => {
              setPayModalOpen(false);
              setQrSession(null);
            }}
            title={qrSession ? `${tx('Scan KHQR to pay', 'ស្កេន KHQR ដើម្បីបង់')} (${qrSession.orderNumber})` : tx('Payment', 'ការទូទាត់')}
            footer={
              qrSession ? (
                <div className="flex w-full flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPayModalOpen(false);
                      setQrSession(null);
                    }}
                    className="h-10 rounded-xl border border-slate-200 bg-white px-4 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    {qrSession.status === 'PAID' ? tx('Done · New sale', 'រួចរាល់ · លក់ថ្មី') : tx('Close', 'បិទ')}
                  </button>
                  {qrSession.status === 'PAID' ? (
                    <button type="button" onClick={() => triggerAutoPrintInvoice(`/api/v1/public/pay/${encodeURIComponent(qrSession.payToken)}/invoice.pdf`)} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-5 text-xs font-black text-white hover:bg-emerald-700">
                      <Icon name="print" className="text-[18px]" /> {tx('Print invoice again', 'បោះពុម្ពវិក្កយបត្រម្តងទៀត')}
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button type="button" disabled={qrSession.checking} onClick={() => void checkQrNow(false)} className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 text-xs font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-50">
                        <Icon name="sync" className={cx('text-[16px]', qrSession.checking && 'animate-spin')} />
                        {tx('Check bank now', 'ពិនិត្យធនាគារឥឡូវ')}
                      </button>
                      <button type="button" disabled={markQrPaidManuallyMut.isPending} onClick={() => markQrPaidManuallyMut.mutate()} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-50">
                        <Icon name="check_circle" className="text-[17px]" />
                        {tx('Mark paid & print', 'បានទទួលប្រាក់ · បោះពុម្ព')}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex w-full items-center justify-between gap-2">
                  <button type="button" onClick={() => setPayModalOpen(false)} className="h-10 rounded-xl border border-slate-200 bg-white px-4 text-xs font-bold text-slate-700 hover:bg-slate-50">
                    {tx('Back', 'ត្រឡប់')}
                  </button>
                  <button
                    type="button"
                    disabled={!payReady || completeSaleMut.isPending || startQrCheckoutMut.isPending}
                    onClick={() => {
                      if (cartSummary.pays[0]) setPaymentMethod(cartSummary.pays[0].method);
                      if (isOfflineQrMode) startQrCheckoutMut.mutate();
                      else completeSaleMut.mutate();
                    }}
                    className={cx('inline-flex h-11 items-center gap-2 rounded-xl px-6 text-sm font-black text-white shadow-sm disabled:opacity-45', !online ? 'bg-amber-600 hover:bg-amber-700' : isOfflineQrMode ? 'bg-blue-600 hover:bg-blue-700' : 'bg-emerald-600 hover:bg-emerald-700')}
                  >
                    <Icon name={completeSaleMut.isPending || startQrCheckoutMut.isPending ? 'sync' : !online ? 'cloud_off' : isOfflineQrMode ? 'qr_code_2' : 'receipt_long'} className={cx('text-[19px]', (completeSaleMut.isPending || startQrCheckoutMut.isPending) && 'animate-spin')} />
                    {completeSaleMut.isPending || startQrCheckoutMut.isPending
                      ? tx('Processing…', 'កំពុងដំណើរការ…')
                      : !online
                        ? `${tx('Save sale offline', 'រក្សាទុកការលក់ក្រៅបណ្តាញ')} ($${cartSummary.total.toFixed(2)})`
                        : isOfflineQrMode
                          ? `${tx('Show KHQR', 'បង្ហាញ KHQR')} ($${(qrLine?.amt ?? cartSummary.total).toFixed(2)})`
                          : `${tx('Confirm & print', 'បញ្ជាក់ និងបោះពុម្ព')} ($${cartSummary.total.toFixed(2)})`}
                  </button>
                </div>
              )
            }
          >
            {qrSession ? (
              <div className="flex flex-col items-center gap-4 py-2 text-center text-xs">
                <div className="flex w-full items-center justify-between rounded-2xl bg-slate-900 px-5 py-3.5 text-white">
                  <div className="text-left">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{qrSession.orderNumber}</div>
                    <div className="text-xs font-semibold text-slate-200">{qrSession.merchantName || 'Bakong KHQR'}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-metric-display text-2xl font-black text-emerald-400">${qrSession.amount.toFixed(2)}</div>
                    <div className="font-code-mono text-[11px] text-slate-400">{qrSession.amountKhr.toLocaleString()} ៛</div>
                  </div>
                </div>
                {qrSession.status === 'PAID' ? (
                  <div className="flex w-full flex-col items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-6">
                    <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-600 text-white shadow-md">
                      <Icon name="verified" className="text-[32px]" />
                    </div>
                    <div className="text-base font-black text-emerald-900">{tx('Payment received! Printing the invoice…', 'ការបង់ប្រាក់ជោគជ័យ! កំពុងបោះពុម្ពវិក្កយបត្រ…')}</div>
                  </div>
                ) : (
                  <>
                    {qrSession.qrImage ? (
                      <div className="rounded-2xl border-2 border-blue-100 bg-white p-4 shadow-sm">
                        <img src={qrSession.qrImage} alt="Bakong KHQR" className="h-56 w-56 object-contain" />
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-900">
                        <Icon name="qr_code_2" className="mx-auto mb-1 text-[36px]" />
                        <div className="font-bold">{tx('Bakong KHQR account not set up yet', 'មិនទាន់បានកំណត់គណនី Bakong KHQR')}</div>
                        <p className="mt-1 text-[11px]">{tx('Set your Bakong ID in Sales → Shop & Pay, or press "Mark paid & print" once the customer has paid.', 'សូមកំណត់ Bakong ID ក្នុង Shop & Pay ឬចុច «បានទទួលប្រាក់ · បោះពុម្ព» ក្រោយអតិថិជនផ្ទេរប្រាក់។')}</p>
                      </div>
                    )}
                    <div className="inline-flex items-center gap-2 rounded-full bg-blue-50 px-4 py-1.5 text-xs font-bold text-blue-700 ring-1 ring-blue-200">
                      <span className="h-2 w-2 animate-ping rounded-full bg-blue-600" />
                      {tx('Waiting for the customer to scan… checks by itself and prints when paid', 'កំពុងរង់ចាំអតិថិជនស្កេន… ពិនិត្យស្វ័យប្រវត្តិ និងបោះពុម្ពពេលបង់រួច')}
                    </div>
                    {display.isOpen && <div className="text-[11px] text-slate-500">{tx('The QR is also on the customer screen.', 'QR ក៏បង្ហាញលើអេក្រង់អតិថិជនដែរ។')}</div>}
                  </>
                )}
              </div>
            ) : (
              <div className="grid gap-4 text-xs md:grid-cols-[1fr_1.25fr]">
                {/* Left: what is owed */}
                <div className="space-y-3">
                  <div className="rounded-2xl bg-slate-900 p-4 text-white">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      {tx('Total to pay', 'សរុបត្រូវទូទាត់')} · {cart.reduce((s, l) => s + l.quantity, 0)} {tx('items', 'មុខ')}
                    </div>
                    <div className="mt-1 font-metric-display text-[34px] font-black leading-none text-emerald-400">${cartSummary.total.toFixed(2)}</div>
                    <div className="font-code-mono text-[13px] text-slate-300">{cartSummary.totalKhr.toLocaleString()} ៛</div>
                    <div className="mt-2 text-[11px] text-slate-400">{customerName || tx('Walk-in customer', 'អតិថិជនទូទៅ')}</div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['FULL', tx('Paid in full', 'បង់ពេញ'), 'bg-emerald-600'],
                        ['CUSTOM', tx('Part paid', 'បង់ខ្លះ'), 'bg-amber-500'],
                        ['UNPAID', tx('Invoice only', 'ជំពាក់'), 'bg-indigo-600'],
                      ] as const
                    ).map(([k, label, on]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setPayMode(k);
                          if (k !== 'UNPAID' && payLines.length === 0) setPayLines([{ id: safeRandomId(), method: online ? paymentMethod : 'CASH', amount: cartSummary.total.toFixed(2), reference: '' }]);
                        }}
                        className={cx('h-9 rounded-xl text-[11.5px] font-bold', payMode === k ? `${on} text-white` : 'bg-slate-100 text-slate-700 hover:bg-slate-200')}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {payMode !== 'UNPAID' && (
                    <div className="space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[12px]">
                      <div className="flex justify-between">
                        <span className="text-slate-500">{tx('Received', 'បានទទួល')}</span>
                        <b className="font-code-mono">${cartSummary.tendered.toFixed(2)}</b>
                      </div>
                      {cartSummary.balance > 0.004 ? (
                        <div className="flex justify-between text-amber-700">
                          <span>{payMode === 'FULL' && isOfflineQrMode ? tx('By KHQR', 'តាម KHQR') : tx('Still to pay', 'នៅខ្វះ')}</span>
                          <b className="font-code-mono">${cartSummary.balance.toFixed(2)}</b>
                        </div>
                      ) : (
                        <div className="flex justify-between text-emerald-700">
                          <span>{tx('Change', 'ប្រាក់អាប់')}</span>
                          <b className="font-code-mono">
                            ${cartSummary.change.toFixed(2)} · {Math.round(cartSummary.change * KHR_RATE).toLocaleString()} ៛
                          </b>
                        </div>
                      )}
                      {cartSummary.nonCashOver && <div className="font-semibold text-red-600">{tx('Card / bank / KHQR cannot be more than the total.', 'កាត / ធនាគារ / KHQR មិនអាចលើសសរុបទេ។')}</div>}
                    </div>
                  )}
                  {payMode === 'UNPAID' && <p className="rounded-xl bg-indigo-50 p-3 text-[12px] text-indigo-800">{tx('An invoice is issued; the customer pays later (shown in Unpaid).', 'ចេញវិក្កយបត្រ អតិថិជនបង់ពេលក្រោយ (បង្ហាញក្នុង «នៅជំពាក់»)។')}</p>}
                  {!online && (
                    <p className="rounded-xl bg-amber-50 p-3 text-[12px] text-amber-900">
                      <Icon name="cloud_off" className="mr-1 align-[-3px] text-[15px]" />
                      {tx('No internet: the sale is saved on this device and sent by itself when the internet is back. KHQR needs the internet.', 'គ្មានអ៊ីនធឺណិត៖ ការលក់រក្សាទុកលើឧបករណ៍នេះ ហើយផ្ញើដោយស្វ័យប្រវត្តិពេលមានអ៊ីនធឺណិតវិញ។ KHQR ត្រូវការអ៊ីនធឺណិត។')}
                    </p>
                  )}
                  {cartSummary.discount > 0 && (
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                      <input type="checkbox" checked={showDisc ?? discountInfo?.policy.showDiscountByDefault ?? true} onChange={(e) => setShowDisc(e.target.checked)} />
                      {tx('Show discount on printed invoice', 'បង្ហាញការបញ្ចុះតម្លៃលើវិក្កយបត្រ')}
                    </label>
                  )}
                </div>

                {/* Right: payment lines */}
                {payMode !== 'UNPAID' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase text-slate-500">{tx('Payments', 'ការទូទាត់')}</span>
                      <button type="button" onClick={addSplitLine} disabled={payLines.length >= 4} title={posAdvanced ? undefined : posUpgradeMsg} className={cx('inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-bold disabled:opacity-40', posAdvanced ? 'bg-blue-50 text-blue-700 hover:bg-blue-100' : 'bg-slate-100 text-slate-400')}>
                        <Icon name={posAdvanced ? 'call_split' : 'lock'} className="text-[15px]" />
                        {tx('Split payment', 'បង់ច្រើនវិធី')}
                      </button>
                    </div>
                    {payLines.map((l, i) => {
                      const others = r2(payLines.filter((x) => x.id !== l.id).reduce((n, x) => n + (Number(x.amount) || 0), 0));
                      const need = Math.max(0, r2(cartSummary.total - others));
                      const isQrRest = l.method === 'KHQR' && online && channel === 'POS' && payMode === 'FULL';
                      return (
                        <div key={l.id} className="space-y-2 rounded-xl border border-slate-200 p-2.5">
                          <div className="flex items-center gap-1.5">
                            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-[10px] font-black text-white">{i + 1}</span>
                            <div className="grid flex-1 grid-cols-4 gap-1">
                              {(
                                [
                                  ['CASH', 'payments', tx('Cash', 'សាច់ប្រាក់')],
                                  ['KHQR', 'qr_code_2', 'KHQR'],
                                  ['BANK_TRANSFER', 'account_balance', tx('Bank', 'ធនាគារ')],
                                  ['CARD', 'credit_card', tx('Card', 'កាត')],
                                ] as const
                              ).map(([m, icon, label]) => (
                                <button
                                  key={m}
                                  type="button"
                                  disabled={(m === 'KHQR' && !online) || (m === 'KHQR' && payLines.some((x) => x.id !== l.id && x.method === 'KHQR'))}
                                  title={m === 'KHQR' && !online ? tx('KHQR needs the internet', 'KHQR ត្រូវការអ៊ីនធឺណិត') : undefined}
                                  onClick={() => setLine(l.id, { method: m, ...(m === 'KHQR' ? { amount: need.toFixed(2) } : {}) })}
                                  className={cx('flex h-11 flex-col items-center justify-center rounded-lg border text-[10.5px] font-bold disabled:opacity-35', l.method === m ? 'border-blue-600 bg-blue-50 text-blue-700 ring-1 ring-blue-300' : 'border-slate-200 text-slate-600 hover:bg-slate-50')}
                                >
                                  <Icon name={icon} className="text-[18px]" />
                                  {label}
                                </button>
                              ))}
                            </div>
                            {payLines.length > 1 && (
                              <button type="button" onClick={() => setPayLines((ls) => ls.filter((x) => x.id !== l.id))} className="flex h-8 w-8 items-center justify-center rounded-lg text-rose-500 hover:bg-rose-50" aria-label={tx('Remove payment', 'លុបការទូទាត់')}>
                                <Icon name="close" className="text-[17px]" />
                              </button>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <label className="relative">
                              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-bold text-slate-400">$</span>
                              <input
                                type="number"
                                step="any"
                                min="0"
                                aria-label={tx('Amount in dollars', 'ចំនួនដុល្លារ')}
                                value={isQrRest ? need.toFixed(2) : l.amount}
                                disabled={isQrRest}
                                onChange={(e) => setLine(l.id, { amount: e.target.value })}
                                className="h-10 w-32 rounded-lg border border-slate-200 bg-white pl-6 pr-2 font-code-mono text-[15px] font-black text-slate-900 focus:border-blue-500 focus:outline-none disabled:bg-slate-50"
                              />
                            </label>
                            {l.method === 'CASH' && (
                              <label className="relative">
                                <input
                                  type="number"
                                  step="100"
                                  min="0"
                                  aria-label={tx('Cash received in riel', 'ប្រាក់រៀលទទួល')}
                                  placeholder={tx('or riel', 'ឬរៀល')}
                                  onChange={(e) => setLine(l.id, { amount: e.target.value ? (Number(e.target.value) / KHR_RATE).toFixed(2) : '' })}
                                  className="h-10 w-32 rounded-lg border border-slate-200 bg-white pl-2 pr-6 font-code-mono text-[13px] font-bold text-slate-800 focus:border-blue-500 focus:outline-none"
                                />
                                <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-bold text-slate-400">៛</span>
                              </label>
                            )}
                            {(l.method === 'BANK_TRANSFER' || l.method === 'CARD') && (
                              <input value={l.reference} onChange={(e) => setLine(l.id, { reference: e.target.value })} placeholder={l.method === 'CARD' ? tx('Card last 4 / approval', 'លេខកាត ៤ ខ្ទង់ចុងក្រោយ') : tx('Transfer ref.', 'លេខយោងផ្ទេរ')} className="h-10 min-w-[120px] flex-1 rounded-lg border border-slate-200 px-2.5 text-[12px]" />
                            )}
                            {isQrRest && <span className="text-[11px] font-semibold text-blue-700">{tx('KHQR covers what is left', 'KHQR សម្រាប់ចំនួននៅសល់')}</span>}
                          </div>
                          {l.method === 'CASH' && (
                            <div className="flex flex-wrap gap-1">
                              {[
                                [tx('Exact', 'គ្រប់'), need],
                                ['$5', 5],
                                ['$10', 10],
                                ['$20', 20],
                                ['$50', 50],
                                ['$100', 100],
                                ['10,000៛', 10000 / KHR_RATE],
                                ['20,000៛', 20000 / KHR_RATE],
                                ['50,000៛', 50000 / KHR_RATE],
                              ].map(([label, amt]) => (
                                <button key={String(label)} type="button" onClick={() => setLine(l.id, { amount: Number(amt).toFixed(2) })} className="rounded-md border border-slate-200 bg-white px-2 py-1 font-code-mono text-[11px] font-bold text-slate-700 hover:bg-blue-50 hover:text-blue-700">
                                  {label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </Modal>

          {/* ── HELD ORDERS MODAL ── */}
          <Modal open={showHeldModal} onClose={() => setShowHeldModal(false)} title={km ? 'ការលក់ដែលផ្អាកទុក (Held Orders)' : 'Held Orders'}>
            {heldOrders.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {km ? 'មិនមានការលក់ដែលផ្អាកទុកទេ' : 'No held orders right now.'}
              </p>
            ) : (
              <div className="space-y-2.5 text-xs">
                {heldOrders.map((h) => {
                  const hTotal = h.cart.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
                  return (
                    <div key={h.id} className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
                      <div>
                        <div className="font-bold text-slate-900">{h.customerName}</div>
                        <div className="text-[11px] text-slate-500">
                          {h.cart.reduce((s, l) => s + l.quantity, 0)} items · ${hTotal.toFixed(2)} · {new Date(h.savedAt).toLocaleTimeString()}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => resumeHeldCart(h)}
                          className="h-8 rounded-lg bg-blue-600 px-3 font-bold text-white hover:bg-blue-700"
                        >
                          {km ? 'បន្តលក់' : 'Resume'}
                        </button>
                        <button
                          type="button"
                          onClick={() => persistHeld(heldOrders.filter((x) => x.id !== h.id))}
                          className="flex h-8 w-8 items-center justify-center rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-100"
                        >
                          <Icon name="delete" className="text-[16px]" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Modal>

          {/* ── OFFLINE SALES: waiting to be sent, sent, or refused ── */}
          <Modal
            open={showOfflineModal}
            wide
            onClose={() => setShowOfflineModal(false)}
            title={tx('Offline sales', 'ការលក់ក្រៅបណ្តាញ')}
            footer={
              <div className="flex w-full items-center justify-between gap-2">
                <span className={cx('inline-flex items-center gap-1.5 text-xs font-semibold', online ? 'text-emerald-700' : 'text-amber-700')}>
                  <span className={cx('h-2 w-2 rounded-full', online ? 'bg-emerald-500' : 'bg-amber-500')} />
                  {online ? tx('Online — waiting sales are sent automatically', 'មានអ៊ីនធឺណិត — ការលក់ដែលរង់ចាំនឹងផ្ញើដោយស្វ័យប្រវត្តិ') : tx('Offline — will send when the internet is back', 'គ្មានអ៊ីនធឺណិត — នឹងផ្ញើពេលមានអ៊ីនធឺណិតវិញ')}
                </span>
                <button
                  type="button"
                  disabled={!online || offlineQ.waiting === 0}
                  onClick={() =>
                    void syncQueue(cid!).then((r) => {
                      if (r.sent) invalidate();
                      toast.info(tx(`Sent ${r.sent}, refused ${r.failed}`, `បានផ្ញើ ${r.sent} បដិសេធ ${r.failed}`));
                    })
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-40"
                >
                  <Icon name="cloud_upload" className="text-[17px]" /> {tx('Send now', 'ផ្ញើឥឡូវ')}
                </button>
              </div>
            }
          >
            {offlineQ.list.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                <Icon name="cloud_done" className="mb-1 text-[34px] text-slate-300" />
                <div>{tx('No offline sales. If the internet drops, keep selling — sales wait here and are sent by themselves.', 'មិនមានការលក់ក្រៅបណ្តាញ។ ពេលដាច់អ៊ីនធឺណិត បន្តលក់បាន — ការលក់រង់ចាំនៅទីនេះ ហើយផ្ញើដោយខ្លួនឯង។')}</div>
              </div>
            ) : (
              <div className="max-h-[60vh] space-y-2 overflow-y-auto text-xs">
                {[...offlineQ.list].reverse().map((s) => (
                  <div key={s.id} className={cx('rounded-xl border p-3', s.status === 'FAILED' ? 'border-red-200 bg-red-50/50' : s.status === 'SENT' ? 'border-emerald-200 bg-emerald-50/40' : 'border-amber-200 bg-amber-50/40')}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-slate-900">
                          {s.display.number} · {s.display.customerName}
                          {s.orderNumber && <span className="ml-1.5 font-code-mono text-emerald-700">→ {s.orderNumber}</span>}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {new Date(s.createdAt).toLocaleString()} · {s.display.items.reduce((n, i) => n + i.qty, 0)} {tx('items', 'មុខ')} · ${s.display.total.toFixed(2)} ·{' '}
                          {s.display.payments.length ? s.display.payments.map((p) => `${p.method === 'BANK_TRANSFER' ? 'Bank' : p.method} $${p.amount.toFixed(2)}`).join(' + ') : tx('unpaid', 'មិនទាន់បង់')}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className={cx('rounded-full px-2 py-0.5 text-[10.5px] font-black', s.status === 'FAILED' ? 'bg-red-600 text-white' : s.status === 'SENT' ? 'bg-emerald-600 text-white' : 'bg-amber-500 text-white')}>
                          {s.status === 'FAILED' ? tx('Refused', 'បដិសេធ') : s.status === 'SENT' ? tx('Sent', 'បានផ្ញើ') : s.status === 'SENDING' ? tx('Sending…', 'កំពុងផ្ញើ…') : tx('Waiting', 'រង់ចាំ')}
                        </span>
                        <button type="button" onClick={() => printOfflineReceipt(s)} className="rounded-lg p-1.5 text-slate-500 hover:bg-white" title={tx('Print receipt', 'បោះពុម្ពបង្កាន់ដៃ')}>
                          <Icon name="print" className="text-[17px]" />
                        </button>
                        {s.status === 'FAILED' && (
                          <>
                            <button type="button" onClick={() => offlineQ.retry(s.id)} className="h-7 rounded-lg bg-blue-600 px-2.5 text-[11px] font-bold text-white hover:bg-blue-700">
                              {tx('Try again', 'ព្យាយាមម្តងទៀត')}
                            </button>
                            <button type="button" onClick={() => loadOfflineIntoCart(s)} className="h-7 rounded-lg bg-white px-2.5 text-[11px] font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">
                              {tx('Put back in cart', 'ដាក់ចូលកន្ត្រកវិញ')}
                            </button>
                          </>
                        )}
                        {s.status !== 'SENDING' && (
                          <button
                            type="button"
                            onClick={() => (s.status === 'SENT' || window.confirm(tx('Delete this sale? It will not be sent.', 'លុបការលក់នេះ? វានឹងមិនត្រូវបានផ្ញើទេ។'))) && offlineQ.discard(s.id)}
                            className="rounded-lg p-1.5 text-rose-500 hover:bg-white"
                            title={tx('Remove', 'លុប')}
                          >
                            <Icon name="delete" className="text-[17px]" />
                          </button>
                        )}
                      </div>
                    </div>
                    {s.error && <div className="mt-1.5 rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-red-700">{s.error}</div>}
                  </div>
                ))}
              </div>
            )}
          </Modal>

          {/* ── SAVED OFFLINE ── */}
          <Modal
            open={!!offlineDone}
            onClose={() => setOfflineDone(null)}
            title={tx('Sale saved on this device', 'ការលក់បានរក្សាទុកលើឧបករណ៍នេះ')}
            footer={
              <div className="flex w-full justify-between gap-2">
                <button type="button" onClick={() => setOfflineDone(null)} className="h-10 rounded-xl border border-slate-200 bg-white px-4 text-xs font-bold text-slate-700 hover:bg-slate-50">
                  {tx('New sale', 'លក់ថ្មី')}
                </button>
                <button type="button" onClick={() => offlineDone && printOfflineReceipt(offlineDone)} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-5 text-xs font-black text-white hover:bg-emerald-700">
                  <Icon name="print" className="text-[18px]" /> {tx('Print receipt', 'បោះពុម្ពបង្កាន់ដៃ')}
                </button>
              </div>
            }
          >
            {offlineDone && (
              <div className="space-y-3 text-center text-xs">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                  <Icon name="cloud_off" className="text-[30px]" />
                </div>
                <div className="text-base font-black text-slate-900">{offlineDone.display.number}</div>
                <div className="font-code-mono text-[22px] font-black text-emerald-600">${offlineDone.display.total.toFixed(2)}</div>
                {offlineDone.display.change > 0.004 && (
                  <div className="font-bold text-slate-700">
                    {tx('Change', 'ប្រាក់អាប់')}: ${offlineDone.display.change.toFixed(2)} · {Math.round(offlineDone.display.change * KHR_RATE).toLocaleString()} ៛
                  </div>
                )}
                <p className="text-slate-500">{tx('It is sent to AutoBooks by itself when the internet is back; the official invoice and stock update happen then.', 'វានឹងផ្ញើទៅ AutoBooks ដោយខ្លួនឯងពេលមានអ៊ីនធឺណិតវិញ ហើយវិក្កយបត្រផ្លូវការ និងស្តុកនឹងធ្វើបច្ចុប្បន្នភាពពេលនោះ។')}</p>
              </div>
            )}
          </Modal>
        </div>
      )}

      {/* The customer screen stays live on every tab of this page. */}
      <CustomerDisplayPortal root={display.root} win={display.win} state={cdState} />

      {/* TAB: DOCUMENT TEMPLATES */}
      {tab === 'templates' && (
        <DocumentTemplatesGallery
          docTypes={['INVOICE', 'SALES_INVOICE', 'POS_RECEIPT']}
          km={km}
          groupTitle={km ? 'គំរូវិក្កយបត្រលក់ និង POS' : 'Sales Invoice & POS Receipt Templates'}
          groupDescription={km ? 'គំរូវិក្កយបត្រលក់ (A4) និងបង្កាន់ដៃ POS (80mm / 58mm) ពី Document Studio' : 'A4 Tax Invoices and 80mm/58mm Thermal POS Receipts synced with Document Studio.'}
          onUseTemplate={() => setTab('pos')}
        />
      )}

      {/* TAB: INVOICES & RECEIPTS HISTORY TABLE */}
      {tab !== 'pos' && tab !== 'templates' && (
        <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          {docsQ.isPending ? (
            <div className="p-5"><Skeleton className="h-44 rounded-2xl" /></div>
          ) : filteredDocs.length === 0 ? (
            <EmptyState
              icon="receipt_long"
              title={km ? 'មិនទាន់មានវិក្កយបត្រលក់ទេ' : 'No sales invoices or receipts yet'}
              description={km ? 'ប្រើផ្ទាំងលក់រហ័ស (POS) ដើម្បីជ្រើសផលិតផល និងចេញវិក្កយបត្រ។' : 'Use Quick Sale / POS to select products and issue your first invoice or receipt.'}
              action={
                <button type="button" onClick={() => setTab('pos')} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white">
                  <Icon name="point_of_sale" className="text-[16px]" /> {km ? 'បើកផ្ទាំងលក់រហ័ស' : 'Open Quick Sale POS'}
                </button>
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Invoice / Receipt #</th>
                    <th className="px-3 py-3">Customer</th>
                    <th className="px-3 py-3">Format</th>
                    <th className="px-3 py-3">Total / Paid</th>
                    <th className="px-3 py-3">Payment</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {filteredDocs.map((d) => (
                    <tr key={d.id} className="hover:bg-surface-container-low/40">
                      <td className="px-4 py-3">
                        <div className="font-code-mono font-bold text-primary">{d.documentNumber}</div>
                        <div className="text-[10px] text-outline">{fmtDateTime(d.createdAt)}</div>
                      </td>
                      <td className="px-3 py-3 font-semibold text-on-surface">{d.counterpartyName || 'Walk-in Customer'}</td>
                      <td className="px-3 py-3">
                        <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', d.docType === 'POS_RECEIPT' ? 'bg-emerald-100 text-emerald-700' : 'bg-indigo-100 text-indigo-700')}>
                          {d.docType === 'POS_RECEIPT' ? 'POS Receipt' : 'Sales Invoice'} · {d.paperSize}
                        </span>
                      </td>
                      <td className="px-3 py-3 font-code-mono">
                        <div className="font-bold text-on-surface">${d.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
                        <div className="text-[10px] text-emerald-700">Paid: ${d.paidAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
                      </td>
                      <td className="px-3 py-3">
                        <StatusPill status={d.paymentStatus === 'PAID' ? 'READY' : d.paymentStatus === 'PARTIAL' ? 'QUEUED' : 'FAILED'} label={d.paymentStatus} />
                      </td>
                      <td className="px-3 py-3">
                        <StatusPill status={d.status === 'ISSUED' ? 'READY' : d.status === 'VOIDED' ? 'FAILED' : 'QUEUED'} label={d.status} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button type="button" onClick={() => setPreviewDoc(d)} className="rounded-full bg-surface-container-low px-2.5 py-1 font-bold hover:bg-surface-container">Print</button>
                          <button type="button" onClick={() => downloadUrl(`/documents/documents/${d.id}/pdf`)} className="rounded-full bg-primary-fixed px-2.5 py-1 font-bold text-primary">PDF</button>
                          {['ISSUED', 'APPROVED', 'DELIVERED'].includes(d.status) && (
                            <button
                              type="button"
                              onClick={() => setShareDoc(d)}
                              className="rounded-full bg-indigo-50 px-2.5 py-1 font-bold text-indigo-700 hover:bg-indigo-100"
                              title="Generate secure customer link"
                            >
                              Share
                            </button>
                          )}
                          {d.status !== 'VOIDED' && d.paymentStatus !== 'PAID' && (
                            <button
                              type="button"
                              onClick={() => (setPayDoc(d), setPayAmount(String(Math.max(0, Number((d.totalAmount - d.paidAmount).toFixed(2))))))}
                              className="rounded-full bg-emerald-100 px-2.5 py-1 font-bold text-emerald-800 hover:bg-emerald-200"
                            >
                              Collect Pay
                            </button>
                          )}
                          {d.status !== 'VOIDED' && (
                            <button type="button" onClick={() => setVoidDoc(d)} className="rounded-full p-1 text-error hover:bg-rose-50" title="Void">
                              <Icon name="block" className="text-[16px]" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Print / Preview Modal */}
      <DocumentShareModal
        open={Boolean(shareDoc)}
        onClose={() => setShareDoc(null)}
        targetLabel={shareDoc?.documentNumber ?? ''}
        targetType={shareDoc && shareDoc.docType === 'QUOTATION' ? 'QUOTATION' : 'INVOICE'}
        documentId={shareDoc?.id ?? null}
      />
      <Modal open={Boolean(previewDoc)} onClose={() => setPreviewDoc(null)} title={previewDoc ? `${previewDoc.documentNumber} — ${previewDoc.paperSize}` : ''} wide>
        {previewDoc && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-container-low px-4 py-2.5 text-xs print:hidden">
              <DocumentStylePicker value={docStyle} onChange={setDocStyle} />
              <div className="flex gap-2">
                <button type="button" onClick={() => downloadUrl(`/documents/documents/${previewDoc.id}/pdf`, { style: docStyle })} className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-4 font-bold text-white">
                  <Icon name="picture_as_pdf" className="text-[15px]" /> Download PDF
                </button>
                {['ISSUED', 'APPROVED', 'DELIVERED'].includes(previewDoc.status) && (
                  <button type="button" onClick={() => setShareDoc(previewDoc)} className="inline-flex h-8 items-center gap-1 rounded-full bg-indigo-600 px-4 font-bold text-white hover:bg-indigo-700">
                    <Icon name="share" className="text-[15px]" /> Share Link
                  </button>
                )}
                <button type="button" onClick={() => window.print()} className="inline-flex h-8 items-center gap-1 rounded-full bg-white px-4 font-bold text-on-surface shadow-xs">
                  <Icon name="print" className="text-[15px]" /> Print
                </button>
              </div>
            </div>
            <div className="flex justify-center overflow-auto rounded-2xl bg-slate-200/70 p-4">
              <DocumentPreviewPaper
                layout={previewDoc.snapshotLayout}
                data={previewDoc.snapshotData}
                paperSize={previewDoc.paperSize}
                orientation={previewDoc.orientation}
                reportStyle={docStyle}
                totals={{
                  subtotal: previewDoc.subtotal,
                  discountAmount: previewDoc.discountAmount,
                  taxAmount: previewDoc.taxAmount,
                  totalAmount: previewDoc.totalAmount,
                  paidAmount: previewDoc.paidAmount,
                  currency: previewDoc.currency,
                  paymentStatus: previewDoc.paymentStatus,
                }}
                status={previewDoc.status}
              />
            </div>
          </div>
        )}
      </Modal>

      {/* Collect Payment Modal */}
      <Modal open={Boolean(payDoc)} onClose={() => setPayDoc(null)} title="Collect Invoice Payment">
        {payDoc && (
          <div className="space-y-3 text-xs">
            <p className="text-outline">
              Balance due for <strong>{payDoc.documentNumber}</strong>: <strong>${Math.max(0, payDoc.totalAmount - payDoc.paidAmount).toFixed(2)}</strong>
            </p>
            <div>
              <label className="font-bold">Amount Collected ($)</label>
              <input type="number" step="any" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </div>
            <div>
              <label className="font-bold">Payment Method</label>
              <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                <option value="Bakong KHQR">Bakong KHQR</option>
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Card">Card</option>
              </select>
            </div>
            <div>
              <label className="font-bold">{km ? 'ប្រាក់ចូលគណនី' : 'Money went into'}</label>
              <MoneyAccountSelect
                method={payMethod === 'Cash' ? 'CASH' : payMethod === 'Card' ? 'CARD' : payMethod === 'Bakong KHQR' ? 'KHQR' : 'BANK_TRANSFER'}
                value={payAccount}
                onChange={setPayAccount}
                className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
              />
            </div>
            <div>
              <label className="font-bold">Transaction Reference</label>
              <input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="Optional bank/KHQR ref" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayDoc(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button type="button" disabled={recordPayMut.isPending} onClick={() => recordPayMut.mutate()} className="h-9 rounded-full bg-emerald-600 px-5 font-bold text-white">
                Verify Payment &amp; Issue Receipt
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Void Modal */}
      <Modal open={Boolean(voidDoc)} onClose={() => setVoidDoc(null)} title="Void Sales Invoice">
        {voidDoc && (
          <div className="space-y-3 text-xs">
            <p className="text-outline">Voiding <strong>{voidDoc.documentNumber}</strong> marks it VOIDED while preserving the audit snapshot.</p>
            <input value={voidReason} onChange={(e) => setVoidReason(e.target.value)} placeholder="Reason for voiding…" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setVoidDoc(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button type="button" disabled={!voidReason.trim() || voidMut.isPending} onClick={() => voidMut.mutate()} className="h-9 rounded-full bg-error px-5 font-bold text-white">Confirm Void</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );

  if (isFullscreen) {
    return <div className="fixed inset-0 z-50 overflow-y-auto bg-[#f5f7fc]">{bodyContent}</div>;
  }

  return <UserShell breadcrumb={km ? 'វិក្កយបត្រលក់ និង POS' : 'Sales Invoices & POS'}>{bodyContent}</UserShell>;
}
