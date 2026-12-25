import { Fragment, useEffect, useState } from 'react';
import { MakeInvoiceModal, type InvoiceOrder } from '@/components/commerce/MakeInvoiceModal';
import { MoneyAccountSelect } from '@/components/commerce/MoneyAccountSelect';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { FacebookImageUploader } from '@/components/FacebookImageUploader';
import { DocumentTemplatesGallery } from '@/pages/documents/DocumentTemplatesGallery';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { PaymentProofsModal } from '@/components/commerce/paymentProofs';
import { useMarkOrdersSeen, useOrderAttention } from '@/lib/orderAlerts';
import { DiscountRequestsPanel, DiscountRulesModal, GiveDiscountModal, useDiscountPolicy, type DiscountableOrder } from '@/components/commerce/discounts';
import { FEEDBACK_META, ORDER_STATUS_META, OrderDetailDrawer } from '@/components/commerce/OrderDetailDrawer';
import { SalesBrandingPanel } from '@/components/commerce/SalesBrandingPanel';
import { ScanInventoryWorkbench } from '@/components/commerce/ScanInventoryWorkbench';
import TableQrLabelsPanel from '@/components/commerce/TableQrLabelsPanel';
import QuotationsPanel from '@/components/commerce/QuotationsPanel';
import { ProductFormModal } from '@/components/commerce/ProductFormModal';
import { CustomerTypeOptions } from '@/components/lists/profileLists';

type TabKey = 'overview' | 'products' | 'categories' | 'customers' | 'quotations' | 'orders' | 'payments' | 'branding' | 'scan' | 'table_qr' | 'social' | 'templates';

interface ProductItem {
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
  currency: string;
  discountAmount: number;
  stockQty: number;
  lowStockThreshold: number;
  trackInventory: boolean;
  status: string;
  category: { id: string; name: string } | null;
  supplierName?: string | null;
  salesAccountId?: string | null;
  inventoryAccountId?: string | null;
  cogsAccountId?: string | null;
}

interface OrderItem {
  id: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string | null;
  sellerName: string | null;
  channel: string;
  status: string;
  paymentStatus: string;
  currency: string;
  grandTotal: number;
  paidAmount: number;
  subtotal: number;
  discountAmount: number;
  discountType: string | null;
  discountValue: number;
  discountReason: string | null;
  discountNote: string | null;
  showDiscount: boolean;
  discountRequestStatus: string | null;
  discountApprovedByName: string | null;
  taxAmount: number;
  taxRatePct: number | null;
  invoiceDocumentId: string | null;
  paymentClaimedAt: string | null;
  paymentClaimNote: string | null;
  stockDeducted: boolean;
  customerFeedback?: string | null;
  archivedAt?: string | null;
  archiveMode?: string | null;
  receivedConfirmedAt?: string | null;
  receivedConfirmationSource?: string | null;
  allowedNextStatuses?: string[];
  returns?: { id: string; status: string }[];
  orderDate: string;
  items: { id: string; productName: string; quantity: number; unitPrice: number; discountType: string | null; discountValue: number; discountAmount: number; lineTotal: number }[];
  payments: { id: string; amount: number; method: string; receiptDocumentId: string | null }[];
}

const COMMERCE_TABS: readonly TabKey[] = ['overview', 'products', 'categories', 'customers', 'quotations', 'orders', 'payments', 'branding', 'scan', 'table_qr', 'social', 'templates'];

export default function SalesCommercePage() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const [searchParams, setSearchParams] = useSearchParams();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const rawTab = searchParams.get('tab') as TabKey | null;
  const tab: TabKey = rawTab && COMMERCE_TABS.includes(rawTab) ? rawTab : 'overview';
  // Inventory moved to Stock Management: send old ?tab=inventory links there
  const navigateTo = useNavigate();
  useEffect(() => {
    if ((rawTab as string | null) === 'inventory') navigateTo('/app/stock/inventory', { replace: true });
  }, [rawTab, navigateTo]);
  const setTab = (next: TabKey) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'overview') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };
  const [search, setSearch] = useState('');
  // Products tab: grid (picture cards) or list (compact rows); remembered on this device
  const [prodView, setProdViewState] = useState<'grid' | 'list'>(() => (localStorage.getItem('commerce.productView') === 'grid' ? 'grid' : 'list'));
  const setProdView = (v: 'grid' | 'list') => {
    setProdViewState(v);
    localStorage.setItem('commerce.productView', v);
  };
  // Discounts: "Give discount" on an order, approval requests, and the owner's rules
  const [discountOrder, setDiscountOrder] = useState<DiscountableOrder | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [proofOrder, setProofOrder] = useState<OrderItem | null>(null);
  const [detailOrderId, setDetailOrderId] = useState<string | null>(null);
  const [orderStatusFilter, setOrderStatusFilter] = useState('');
  const [orderArchivedFilter, setOrderArchivedFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [orderSearch, setOrderSearch] = useState('');
  const [orderSort, setOrderSort] = useState<'newest' | 'oldest' | 'amount_desc' | 'amount_asc'>('newest');
  const [orderDateRange, setOrderDateRange] = useState<'all' | 'today' | '7d' | 'month'>('all');
  const [orderPayFilter, setOrderPayFilter] = useState<'ALL' | 'PAID' | 'PARTIAL' | 'UNPAID'>('ALL');
  const [orderChannelFilter, setOrderChannelFilter] = useState<string>('ALL');
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const discountPolicyQ = useDiscountPolicy(activeCompany?.id);

  // Modals
  // Add / edit product (shared with Stock Management)
  const [prodModal, setProdModal] = useState(false);
  const [prodEdit, setProdEdit] = useState<ProductItem | null>(null);
  const openEditProductModal = (p: ProductItem) => {
    setProdEdit(p);
    setProdModal(true);
  };

  // Category edit state
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editCatName, setEditCatName] = useState('');
  const [editCatNameKm, setEditCatNameKm] = useState('');

  const [qrModal, setQrModal] = useState<{ name: string; url: string; dataUrl: string } | null>(null);

  const [catName, setCatName] = useState('');
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custType, setCustType] = useState<string>('RETAIL');

  // New Order Modal
  const [orderModal, setOrderModal] = useState(false);
  const [ordCustName, setOrdCustName] = useState('');
  const [ordCustPhone, setOrdCustPhone] = useState('');
  const [ordChannel, setOrdChannel] = useState<'POS' | 'FACEBOOK' | 'INSTAGRAM' | 'MANUAL'>('POS');
  const [ordProdId, setOrdProdId] = useState('');
  const [ordQty, setOrdQty] = useState('1');

  // Payment Modal
  const [payOrder, setPayOrder] = useState<OrderItem | null>(null);
  const [payAmt, setPayAmt] = useState('');
  const [payMethod, setPayMethod] = useState<'CASH' | 'BANK_TRANSFER' | 'KHQR' | 'CARD'>('KHQR');
  const [payRef, setPayRef] = useState('');
  const [payAccount, setPayAccount] = useState('');
  // Sale order -> sale invoice dialog (paid now / owed, cut stock)
  const [invoiceOrder, setInvoiceOrder] = useState<InvoiceOrder | null>(null);

  // Social Connection & Post state
  const [fbPageId, setFbPageId] = useState('');
  const [fbPageName, setFbPageName] = useState('');
  const [fbToken, setFbToken] = useState('');
  const [postAccountId, setPostAccountId] = useState('');
  const [postCaption, setPostCaption] = useState('');
  const [postLink, setPostLink] = useState('');
  const [postImage, setPostImage] = useState('');

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['commerce'] });

  const analyticsQ = useQuery({
    queryKey: ['commerce', 'analytics', activeCompany?.id],
    queryFn: () =>
      api<{
        kpis: {
          totalProducts: number;
          lowStockCount: number;
          totalOrders: number;
          orderedRevenue: number;
          invoicedRevenue: number;
          collectedCash: number;
          outstandingBalance: number;
          refundedTotal: number;
          knownGrossProfit: number | null;
          costCoveragePct: number;
          socialPostsPublished: number;
        };
        orderLifecycle?: {
          pending: number;
          confirmed: number;
          sent: number;
          received: number;
          notReceived: number;
          completed: number;
          cancelled: number;
          archived: number;
        };
        returns?: {
          totalReturns: number;
          returnedUnits: number;
          openReturns: number;
          totalRefunded: number;
        };
        feedback?: {
          satisfied: number;
          unsatisfied: number;
          complaint: number;
          exchangeRequested: number;
          returnRequested: number;
          noFeedback: number;
          satisfactionRatePct: number | null;
        };
        byChannel: { channel: string; orders: number; revenue: number }[];
        bestSellers: { name: string; sku: string; units: number; revenue: number; profit: number | null }[];
        bySeller: { seller: string; orders: number; revenue: number }[];
        lowStockProducts: { id: string; sku: string; name: string; stockQty: number; lowStockThreshold: number }[];
      }>('/commerce/analytics'),
  });

  const productsQ = useQuery({
    queryKey: ['commerce', 'products', activeCompany?.id, search],
    queryFn: () => api<{ items: ProductItem[] }>('/commerce/products', { query: { q: search || undefined } }),
  });

  const categoriesQ = useQuery({
    queryKey: ['commerce', 'categories', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; name: string; nameKm: string | null; _count: { products: number } }[] }>('/commerce/categories'),
  });

  const customersQ = useQuery({
    queryKey: ['commerce', 'customers', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; name: string; phone: string | null; customerType: string; ordersCount: number; totalSpent: number; outstanding: number }[] }>('/commerce/customers'),
    enabled: tab === 'customers' || orderModal,
  });

  const ordersQ = useQuery({
    queryKey: ['commerce', 'orders', activeCompany?.id, orderStatusFilter, orderArchivedFilter, orderSearch, orderSort],
    queryFn: () =>
      api<{ items: OrderItem[]; counts?: { active: number; archived: number; all: number } }>('/commerce/orders', {
        query: {
          status: orderStatusFilter || undefined,
          archived: orderArchivedFilter,
          q: orderSearch.trim() || undefined,
          sort: orderSort,
        },
      }),
    enabled: tab === 'orders' || tab === 'overview',
  });

  const runAutoArchiveMut = useMutation({
    mutationFn: () => api<{ archivedCount: number; waitDays: number }>('/commerce/orders/auto-archive/run', { method: 'POST', body: {} }),
    onSuccess: (r) => {
      toast.success(
        r.archivedCount > 0
          ? km
            ? `បានរក្សាទុកក្នុងប័ណ្ណសារដោយស្វ័យប្រវត្តិ ${r.archivedCount} ការបញ្ជាទិញ`
            : `Auto-archived ${r.archivedCount} eligible order(s)`
          : km
            ? 'គ្មានការបញ្ជាទិញដែលត្រូវលក្ខខណ្ឌប័ណ្ណសារស្វ័យប្រវត្តិទេ'
            : 'No orders currently eligible for auto-archive',
      );
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const quickArchiveMut = useMutation({
    mutationFn: ({ id, unarchive }: { id: string; unarchive: boolean }) =>
      api(`/commerce/orders/${id}/${unarchive ? 'unarchive' : 'archive'}`, { method: 'POST', body: {} }),
    onSuccess: (_, vars) => {
      toast.success(
        vars.unarchive
          ? km
            ? 'បានយកការបញ្ជាទិញចេញពីប័ណ្ណសារ'
            : 'Order restored from archive'
          : km
            ? 'បានរក្សាទុកការបញ្ជាទិញក្នុងប័ណ្ណសារ'
            : 'Order archived',
      );
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  // Red badges: new orders (online + AI chat) since this person last opened Orders, table bills waiting for food.
  const attention = useOrderAttention();
  useMarkOrdersSeen('ALL', tab === 'orders', attention?.orders ?? 0);
  // Badge on the Quotations tab: customers who accepted and are waiting for the sale to be made.
  const quotesQ = useQuery({
    queryKey: ['commerce', 'quotations', 'badge'],
    queryFn: () => api<{ counts: Record<'DRAFT' | 'SENT' | 'WAITING' | 'SOLD' | 'CLOSED', number> }>('/commerce/quotations', { query: { step: 'WAITING' } }),
    staleTime: 60_000,
  });
  const paymentsQ = useQuery({
    queryKey: ['commerce', 'payments', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; amount: number; method: string; reference: string | null; status: string; receiptDocumentId: string | null; recordedByName: string | null; createdAt: string; order: { orderNumber: string; customerName: string } }[] }>('/commerce/payments'),
    enabled: tab === 'payments',
  });

  const socialQ = useQuery({
    queryKey: ['commerce', 'social', activeCompany?.id],
    queryFn: () => api<{ metaConfigured: boolean; oauthUrl: string | null; items: { id: string; platform: string; pageId: string; pageName: string; status: string }[] }>('/commerce/social/accounts'),
    enabled: tab === 'social',
  });

  const postsQ = useQuery({
    queryKey: ['commerce', 'posts', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; caption: string; status: string; externalPostUrl: string | null; errorLog: string | null; createdAt: string; socialAccount: { pageName: string } }[] }>('/commerce/social/posts'),
    enabled: tab === 'social',
  });

  const updateCatMut = useMutation({
    mutationFn: ({ id, name, nameKm }: { id: string; name: string; nameKm: string | null }) =>
      api(`/commerce/categories/${id}`, { method: 'PATCH', body: { name, nameKm } }),
    onSuccess: () => {
      toast.success(km ? 'បានកែប្រែប្រភេទ!' : 'Category updated');
      setEditingCatId(null);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const deleteCatMut = useMutation({
    mutationFn: (id: string) => api(`/commerce/categories/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(km ? 'បានលុបប្រភេទ!' : 'Category deleted');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createCatMut = useMutation({
    mutationFn: () => api('/commerce/categories', { method: 'POST', body: { name: catName.trim() } }),
    onSuccess: () => {
      toast.success('Category created');
      setCatName('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createCustMut = useMutation({
    mutationFn: () => api('/commerce/customers', { method: 'POST', body: { name: custName.trim(), phone: custPhone.trim() || null, customerType: custType } }),
    onSuccess: () => {
      toast.success('Customer saved');
      setCustName('');
      setCustPhone('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createOrderMut = useMutation({
    mutationFn: () => {
      const prod = (productsQ.data?.items ?? []).find((p) => p.id === ordProdId);
      if (!prod) throw new Error('Select a product');
      return api('/commerce/orders', {
        method: 'POST',
        body: {
          customerName: ordCustName.trim() || 'Walk-in Customer',
          customerPhone: ordCustPhone.trim() || null,
          channel: ordChannel,
          confirmImmediately: true,
          generateInvoice: true,
          items: [{ productId: prod.id, productName: prod.name, sku: prod.sku, quantity: Number(ordQty) || 1, unitPrice: prod.sellingPrice }],
        },
      });
    },
    onSuccess: () => {
      toast.success('Order confirmed, stock deducted & A4 Invoice generated!');
      setOrderModal(false);
      setOrdCustName('');
      setOrdCustPhone('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const payLinkMut = useMutation({
    mutationFn: (id: string) => api<{ path: string }>(`/sales/orders/${id}/payment-link`, { method: 'POST' }),
    onSuccess: async (res) => {
      const url = `${window.location.origin}${res.path}`;
      try {
        await navigator.clipboard.writeText(url);
        toast.success('Payment link copied — paste it into the chat with your customer');
      } catch {
        toast.info(url);
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const recordPayMut = useMutation({
    mutationFn: () =>
      api(`/commerce/orders/${payOrder!.id}/payments`, {
        method: 'POST',
        body: { amount: Number(payAmt), method: payMethod, reference: payRef.trim() || null, ledgerAccountCode: payAccount || null },
      }),
    onSuccess: () => {
      toast.success('Payment verified & POS receipt issued in Document Studio!');
      setPayOrder(null);
      setPayAmt('');
      setPayRef('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const connectSocialMut = useMutation({
    mutationFn: () =>
      api('/commerce/social/accounts/connect-oauth', {
        method: 'POST',
        body: { platform: 'FACEBOOK_PAGE', pageId: fbPageId.trim(), pageName: fbPageName.trim(), pageAccessToken: fbToken.trim() },
      }),
    onSuccess: () => {
      toast.success('Facebook Page connected (token encrypted)');
      setFbPageId('');
      setFbPageName('');
      setFbToken('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createPostMut = useMutation({
    mutationFn: (publishNow: boolean) =>
      api('/commerce/social/posts', {
        method: 'POST',
        body: {
          socialAccountId: postAccountId,
          caption: postCaption.trim(),
          productLink: postLink.trim() || null,
          imageUrls: postImage.trim() ? [postImage.trim()] : [],
          publishNow,
        },
      }),
    onSuccess: (_res, publishNow) => {
      toast.success(publishNow ? 'Post submitted to Meta Graph API' : 'Social post draft saved');
      setPostCaption('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openQr = async (prod: ProductItem) => {
    try {
      const r = await api<{ url: string; dataUrl: string }>(`/commerce/products/${prod.id}/qr`);
      setQrModal({ name: prod.name, url: r.url, dataUrl: r.dataUrl });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const promoteProduct = (prod: ProductItem) => {
    const url = `${window.location.origin}/p/${prod.id}`;
    setPostCaption(`🔥 ${prod.name}${prod.nameKm ? ` (${prod.nameKm})` : ''}\n💵 Price: $${prod.sellingPrice.toFixed(2)}\n${prod.description ? `\n${prod.description}\n` : ''}\n🛒 Order now: ${url}`);
    setPostLink(url);
    setPostImage(prod.imageUrl || '');
    setTab('social');
  };

  const k = analyticsQ.data?.kpis;
  const products = productsQ.data?.items ?? [];

  return (
    <UserShell breadcrumb={km ? 'ការលក់ និងពាណិជ្ជកម្ម' : 'Sales & Commerce'}>
      <div className={cx('mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-4 py-4 lg:px-5', km && 'font-khmer')}>
        <AdminHero
          icon="storefront"
          title={km ? 'ការលក់ និងពាណិជ្ជកម្ម' : 'Sales & Commerce'}
          actions={
            <>
              <Link to="/app/stock/products?new=1" title={km ? 'ការបន្ថែមផលិតផលនៅក្នុងការគ្រប់គ្រងស្តុក' : 'Products are added in Stock Management'} className="inline-flex h-10 items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 text-sm font-semibold text-emerald-800 transition-colors hover:bg-emerald-100">
                <Icon name="warehouse" className="text-[18px]" /> {km ? 'បន្ថែមផលិតផល (ស្តុក)' : 'Add Product (Stock)'}
              </Link>
              <button type="button" onClick={() => (setOrdProdId(products[0]?.id ?? ''), setOrderModal(true))} className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-700">
                <Icon name="add_shopping_cart" className="text-[18px]" /> {km ? 'បង្កើតការបញ្ជាទិញ' : 'New Order'}
              </button>
            </>
          }
          stats={[
            { icon: 'shopping_bag', label: km ? 'ចំណូលបញ្ជាទិញ' : 'Ordered', value: `$${(k?.orderedRevenue ?? 0).toLocaleString()}` },
            { icon: 'payments', label: km ? 'ប្រាក់ប្រមូលបាន' : 'Collected', value: `$${(k?.collectedCash ?? 0).toLocaleString()}` },
            { icon: 'inventory_2', label: km ? 'ផលិតផល' : 'Products', value: fmtInt(k?.totalProducts ?? 0) },
            { icon: 'warning', label: km ? 'ស្តុកទាប' : 'Low Stock', value: fmtInt(k?.lowStockCount ?? 0) },
          ]}
        />

        {/* Flat Pill Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { k: 'overview', icon: 'insights', label: km ? 'វិភាគ' : 'Overview', count: null as number | null, alert: false },
                { k: 'products', icon: 'inventory_2', label: km ? 'ផលិតផល' : 'Products', count: k?.totalProducts ?? null, alert: false },
                { k: 'categories', icon: 'category', label: km ? 'ប្រភេទ' : 'Categories', count: categoriesQ.data?.items.length ?? null, alert: false },
                { k: 'customers', icon: 'groups', label: km ? 'អតិថិជន' : 'Customers', count: customersQ.data?.items.length ?? null, alert: false },
                {
                  k: 'quotations',
                  icon: 'request_quote',
                  label: km ? 'សម្រង់តម្លៃ' : 'Quotations',
                  count: (attention ? attention.quotes : quotesQ.data?.counts.WAITING) || null,
                  alert: Boolean(attention ? attention.quotes : quotesQ.data?.counts.WAITING),
                },
                attention?.orders
                  ? { k: 'orders' as const, icon: 'shopping_cart', label: km ? 'ការបញ្ជាទិញ' : 'Orders', count: attention.orders, alert: true }
                  : { k: 'orders' as const, icon: 'shopping_cart', label: km ? 'ការបញ្ជាទិញ' : 'Orders', count: ordersQ.data?.counts?.all ?? k?.totalOrders ?? null, alert: false },
                { k: 'payments', icon: 'payments', label: km ? 'ការទូទាត់' : 'Payments', count: paymentsQ.data?.items.length ?? null, alert: false },
                { k: 'branding', icon: 'qr_code_2', label: km ? 'ហាង & QR' : 'Shop & Pay', count: null as number | null, alert: false },
                { k: 'scan', icon: 'barcode_scanner', label: km ? 'ស្កេន & ស្លាក' : 'Scan & Labels', count: null as number | null, alert: false },
                { k: 'table_qr', icon: 'table_restaurant', label: km ? 'QR តុ' : 'Table QR', count: attention?.table || null, alert: Boolean(attention?.table) },
                { k: 'social', icon: 'share', label: km ? 'សង្គម' : 'Social', count: k?.socialPostsPublished ?? null, alert: false },
                { k: 'templates', icon: 'layers', label: km ? 'គំរូ' : 'Templates', count: null as number | null, alert: false },
              ] as const
            ).map((t) => (
              <button
                key={t.k}
                type="button"
                onClick={() => setTab(t.k)}
                className={cx(
                  'inline-flex h-10 items-center gap-2 rounded-xl px-4 text-[13px] font-semibold transition-colors',
                  tab === t.k ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-700 hover:bg-blue-50 hover:text-blue-700',
                )}
              >
                <Icon name={t.icon} className="text-[18px]" />
                {t.label}
                {t.count !== null && t.count > 0 && (
                  <span
                    className={cx(
                      'rounded-md px-1.5 py-0.5 font-code-mono text-[11px] font-bold leading-none',
                      t.alert && (t.k === 'orders' || t.k === 'table_qr' || t.k === 'quotations')
                        ? 'bg-red-600 text-white ring-2 ring-red-200'
                        : tab === t.k
                          ? 'bg-white/20 text-white'
                          : t.alert
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-200/80 text-slate-700',
                    )}
                  >
                    {fmtInt(t.count)}
                  </span>
                )}
              </button>
            ))}
          </div>
          {tab === 'products' && (
            <div className="flex items-center gap-2">
              <div className="relative">
                <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-[17px] text-slate-400" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={km ? 'ស្វែងរក SKU / ឈ្មោះ…' : 'Search SKU / name…'} className="h-10 w-52 rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm focus:border-blue-400 focus:bg-white focus:outline-none" />
              </div>
              <div className="flex h-10 items-center rounded-xl border border-slate-200 bg-slate-50 p-1" role="group" aria-label={km ? 'របៀបបង្ហាញ' : 'Display'}>
                {(
                  [
                    ['grid', 'grid_view', km ? 'ក្រឡា' : 'Grid'],
                    ['list', 'view_list', km ? 'បញ្ជី' : 'List'],
                  ] as const
                ).map(([v, icon, label]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={prodView === v}
                    title={label}
                    onClick={() => setProdView(v)}
                    className={cx(
                      'inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold transition',
                      prodView === v ? 'bg-white text-blue-700 shadow-sm ring-1 ring-slate-200' : 'text-slate-500 hover:text-slate-800',
                    )}
                  >
                    <Icon name={icon} className="text-[18px]" />
                    <span className="hidden sm:inline">{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* TAB: OVERVIEW & ANALYTICS */}
        {tab === 'overview' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-5">
              {[
                { label: 'Ordered', val: `$${(k?.orderedRevenue ?? 0).toLocaleString()}`, sub: `${k?.totalOrders ?? 0} orders`, color: 'text-slate-900' },
                { label: 'Invoiced', val: `$${(k?.invoicedRevenue ?? 0).toLocaleString()}`, sub: 'Issued', color: 'text-slate-900' },
                { label: 'Collected', val: `$${(k?.collectedCash ?? 0).toLocaleString()}`, sub: 'Verified', color: 'text-emerald-700' },
                { label: 'Outstanding', val: `$${(k?.outstandingBalance ?? 0).toLocaleString()}`, sub: `Refunded: $${(k?.refundedTotal ?? 0).toLocaleString()}`, color: 'text-amber-700' },
                {
                  label: 'Gross Profit',
                  val: k?.knownGrossProfit !== null && k?.knownGrossProfit !== undefined ? `$${k.knownGrossProfit.toLocaleString()}` : 'N/A',
                  sub: `${k?.costCoveragePct ?? 0}% costed`,
                  color: 'text-blue-700',
                },
              ].map((c) => (
                <div key={c.label} className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{c.label}</div>
                  <div className={cx('mt-1 font-metric-display text-xl font-bold', c.color)}>{c.val}</div>
                  <div className="mt-0.5 text-[11px] text-slate-400">{c.sub}</div>
                </div>
              ))}
            </div>

            {/* Order Lifecycle, Returns & Satisfaction KPIs */}
            {analyticsQ.data?.orderLifecycle && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-9">
                {[
                  { label: km ? 'រង់ចាំ' : 'Pending', value: fmtInt(analyticsQ.data.orderLifecycle.pending), cls: 'text-slate-700' },
                  { label: km ? 'បានផ្ញើ' : 'Sent', value: fmtInt(analyticsQ.data.orderLifecycle.sent), cls: 'text-indigo-700' },
                  { label: km ? 'បានទទួល' : 'Received', value: fmtInt(analyticsQ.data.orderLifecycle.received), cls: 'text-teal-700' },
                  { label: km ? 'មិនទទួលបាន' : 'Not Received', value: fmtInt(analyticsQ.data.orderLifecycle.notReceived), cls: 'text-amber-700' },
                  { label: km ? 'បានបញ្ចប់' : 'Completed', value: fmtInt(analyticsQ.data.orderLifecycle.completed), cls: 'text-emerald-700' },
                  { label: km ? 'ទំនិញប្រគល់វិញ' : 'Returned Qty', value: fmtInt(analyticsQ.data.returns?.returnedUnits ?? 0), cls: 'text-rose-700' },
                  { label: km ? 'សងប្រាក់សរុប' : 'Refunds', value: `$${(analyticsQ.data.returns?.totalRefunded ?? 0).toLocaleString()}`, cls: 'text-rose-700' },
                  {
                    label: km ? 'ការពេញចិត្ត' : 'Satisfaction',
                    value: analyticsQ.data.feedback?.satisfactionRatePct !== null && analyticsQ.data.feedback?.satisfactionRatePct !== undefined ? `${analyticsQ.data.feedback.satisfactionRatePct}%` : '—',
                    cls: 'text-emerald-700',
                  },
                  { label: km ? 'ប័ណ្ណសារ' : 'Archived', value: fmtInt(analyticsQ.data.orderLifecycle.archived), cls: 'text-slate-600' },
                ].map((c) => (
                  <div key={c.label} className="rounded-2xl bg-surface-container-lowest p-3.5 shadow-sm ring-1 ring-outline-variant/15">
                    <div className="truncate text-[10px] font-bold uppercase text-outline">{c.label}</div>
                    <div className={cx('mt-1 font-metric-display text-lg font-black', c.cls)}>{c.value}</div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <h3 className="mb-3 text-sm font-bold">Orders by Channel</h3>
                {(analyticsQ.data?.byChannel ?? []).length === 0 ? (
                  <p className="text-xs text-outline">No orders recorded yet.</p>
                ) : (
                  <div className="space-y-2 text-xs">
                    {analyticsQ.data!.byChannel.map((c) => (
                      <div key={c.channel} className="flex items-center justify-between rounded-xl bg-surface-container-low/70 px-3 py-2">
                        <span className="font-bold">{c.channel}</span>
                        <span className="font-code-mono">{c.orders} orders · <strong>${c.revenue.toLocaleString()}</strong></span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <h3 className="mb-3 text-sm font-bold">Best-Selling Products</h3>
                {(analyticsQ.data?.bestSellers ?? []).length === 0 ? (
                  <p className="text-xs text-outline">No product sales yet.</p>
                ) : (
                  <div className="space-y-2 text-xs">
                    {analyticsQ.data!.bestSellers.slice(0, 5).map((b) => (
                      <div key={b.name} className="flex items-center justify-between rounded-xl bg-surface-container-low/70 px-3 py-2">
                        <span className="truncate font-bold">{b.name}</span>
                        <span className="shrink-0 font-code-mono">{b.units} qty · <strong>${b.revenue.toLocaleString()}</strong></span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <h3 className="mb-3 text-sm font-bold text-amber-800">Low-Stock Alerts</h3>
                {(analyticsQ.data?.lowStockProducts ?? []).length === 0 ? (
                  <p className="text-xs text-emerald-700">All tracked products are above low-stock thresholds.</p>
                ) : (
                  <div className="space-y-2 text-xs">
                    {analyticsQ.data!.lowStockProducts.map((p) => (
                      <div key={p.id} className="flex items-center justify-between rounded-xl bg-amber-50 px-3 py-2 text-amber-950">
                        <span className="truncate font-bold">{p.name}</span>
                        <span className="font-code-mono font-bold text-rose-700">{p.stockQty} left</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB: PRODUCTS CATALOG */}
        {tab === 'products' && (
          productsQ.isPending ? (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">{[1, 2, 3, 4, 5, 6].map((i) => <Skeleton key={i} className="h-[92px] rounded-2xl" />)}</div>
          ) : products.length === 0 ? (
            <EmptyState
              icon="inventory_2"
              title="No products in your catalog yet"
              description="Add your first product to generate a public order link, QR code, and Facebook promotion post."
              action={<Link to="/app/stock/products?new=1" className="inline-flex h-9 items-center rounded-full bg-primary px-5 text-xs font-bold text-white">{km ? '+ បន្ថែមផលិតផលក្នុងស្តុក' : '+ Add product in Stock Management'}</Link>}
            />
          ) : prodView === 'grid' ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
              {products.map((p) => {
                const low = p.trackInventory && p.stockQty <= p.lowStockThreshold;
                const iconBtn = 'flex h-8 flex-1 items-center justify-center rounded-lg transition';
                return (
                  <div key={p.id} className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white transition hover:border-blue-200 hover:shadow-md">
                    <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100">
                      {p.imageUrl ? (
                        <img src={p.imageUrl} alt={p.name} className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]" loading="lazy" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-slate-300">
                          <Icon name="inventory_2" className="text-[40px]" />
                        </div>
                      )}
                      <span className={cx('absolute left-2 top-2 rounded-md px-1.5 py-0.5 font-code-mono text-[10px] font-bold shadow-sm', low ? 'bg-amber-100 text-amber-900' : 'bg-white/90 text-emerald-700')}>
                        {p.trackInventory ? `${p.stockQty} ${p.unit || (km ? 'ក្នុងស្តុក' : 'in stock')}` : km ? 'មិនកំណត់' : 'Unlimited'}
                      </span>
                      {Array.isArray(p.galleryUrls) && p.galleryUrls.length > 0 && (
                        <span className="absolute bottom-2 right-2 inline-flex items-center gap-0.5 rounded bg-slate-900/75 px-1.5 py-0.5 font-code-mono text-[10px] font-bold text-white">
                          <Icon name="photo_library" className="text-[11px]" /> +{p.galleryUrls.length}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-1 flex-col gap-1 p-2.5">
                      <div className="line-clamp-2 min-h-[2.5em] text-[13px] font-bold leading-tight text-slate-900" title={km && p.nameKm ? p.nameKm : p.name}>
                        {km && p.nameKm ? p.nameKm : p.name}
                      </div>
                      <div className="flex items-baseline justify-between gap-1">
                        <span className="font-metric-display text-[15px] font-black text-blue-700">${p.sellingPrice.toFixed(2)}</span>
                        <span className="flex min-w-0 items-center gap-1 text-[10px]">
                          {p.shortCode && <span className="shrink-0 rounded bg-slate-900 px-1 py-px font-code-mono font-bold text-white">{p.shortCode}</span>}
                          {p.sku !== p.shortCode && <span className="truncate font-code-mono text-slate-400">{p.sku}</span>}
                        </span>
                      </div>
                      <div className={cx('text-[10px] font-code-mono', p.purchaseCost !== null ? 'text-slate-400' : 'font-semibold text-rose-600')}>
                        {p.purchaseCost !== null ? `${km ? 'ថ្លៃដើម' : 'Cost'} $${p.purchaseCost.toFixed(2)}` : km ? 'គ្មានថ្លៃដើម' : 'No cost'}
                      </div>
                    </div>
                    <div className="flex gap-1 border-t border-slate-100 p-1.5">
                      <button type="button" onClick={() => openEditProductModal(p)} title={km ? 'កែប្រែ' : 'Edit'} className={cx(iconBtn, 'bg-blue-600 text-white hover:bg-blue-700')}>
                        <Icon name="edit" className="text-[16px]" />
                      </button>
                      <button type="button" onClick={() => openQr(p)} title="QR" className={cx(iconBtn, 'bg-slate-50 text-slate-700 hover:bg-slate-100')}>
                        <Icon name="qr_code_2" className="text-[16px]" />
                      </button>
                      <button type="button" onClick={() => promoteProduct(p)} title={km ? 'ផ្សព្វផ្សាយ' : 'Promote'} className={cx(iconBtn, 'bg-blue-50 text-blue-700 hover:bg-blue-100')}>
                        <Icon name="share" className="text-[16px]" />
                      </button>
                      <Link to={`/p/${p.id}`} target="_blank" title={km ? 'ទំព័រលក់' : 'Order page'} className={cx(iconBtn, 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100')}>
                        <Icon name="open_in_new" className="text-[16px]" />
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {products.map((p) => {
                const low = p.trackInventory && p.stockQty <= p.lowStockThreshold;
                const actBtn = 'inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-semibold';
                return (
                  <div key={p.id} className="flex gap-3 rounded-2xl border border-slate-200 bg-white p-2.5 transition hover:border-blue-200 hover:shadow-sm">
                    {/* Small picture */}
                    <div className="relative h-[72px] w-[72px] shrink-0 overflow-hidden rounded-xl bg-slate-100 ring-1 ring-slate-200/70">
                      {p.imageUrl ? (
                        <img src={p.imageUrl} alt={p.name} className="h-full w-full object-cover" loading="lazy" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-slate-300">
                          <Icon name="inventory_2" className="text-[28px]" />
                        </div>
                      )}
                      {Array.isArray(p.galleryUrls) && p.galleryUrls.length > 0 && (
                        <span className="absolute bottom-1 right-1 rounded bg-slate-900/75 px-1 font-code-mono text-[9px] font-bold text-white">+{p.galleryUrls.length}</span>
                      )}
                    </div>

                    <div className="flex min-w-0 flex-1 flex-col justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="truncate text-[14px] font-bold text-slate-900" title={km && p.nameKm ? p.nameKm : p.name}>
                            {km && p.nameKm ? p.nameKm : p.name}
                          </div>
                          <span className="shrink-0 font-metric-display text-[15px] font-black text-blue-700">${p.sellingPrice.toFixed(2)}</span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px]">
                          {p.shortCode && <span className="rounded bg-slate-900 px-1.5 py-0.5 font-code-mono font-bold text-white">{p.shortCode}</span>}
                          {p.sku !== p.shortCode && <span className="rounded bg-slate-100 px-1.5 py-0.5 font-code-mono font-bold text-slate-600">{p.sku}</span>}
                          <span className={cx('rounded px-1.5 py-0.5 font-code-mono font-bold', low ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-800')}>
                            {p.trackInventory ? `${p.stockQty} ${p.unit || (km ? 'ក្នុងស្តុក' : 'in stock')}` : km ? 'មិនកំណត់' : 'Unlimited'}
                          </span>
                          {p.category && <span className="truncate text-blue-600">{p.category.name}</span>}
                          <span className={cx('font-code-mono', p.purchaseCost !== null ? 'text-slate-400' : 'font-semibold text-rose-600')}>
                            {p.purchaseCost !== null ? `${km ? 'ថ្លៃដើម' : 'Cost'} $${p.purchaseCost.toFixed(2)}` : km ? 'គ្មានថ្លៃដើម' : 'No cost'}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <button type="button" onClick={() => openEditProductModal(p)} className={cx(actBtn, 'bg-blue-600 text-white hover:bg-blue-700')}>
                          <Icon name="edit" className="text-[14px]" /> {km ? 'កែប្រែ' : 'Edit'}
                        </button>
                        <button type="button" onClick={() => openQr(p)} title="QR" className={cx(actBtn, 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100')}>
                          <Icon name="qr_code_2" className="text-[14px]" /> QR
                        </button>
                        <button type="button" onClick={() => promoteProduct(p)} className={cx(actBtn, 'bg-blue-50 text-blue-700 hover:bg-blue-100')}>
                          <Icon name="share" className="text-[13px]" /> {km ? 'ផ្សព្វផ្សាយ' : 'Promote'}
                        </button>
                        <Link to={`/p/${p.id}`} target="_blank" className={cx(actBtn, 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100')}>
                          <Icon name="open_in_new" className="text-[13px]" /> {km ? 'ទំព័រលក់' : 'Order page'}
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {/* TAB: CATEGORIES */}
        {tab === 'categories' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-4">
              <h3 className="mb-3 text-sm font-bold">Add Category</h3>
              <div className="flex gap-2">
                <input value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="e.g. Beverages, Cosmetics" className="h-9 flex-1 rounded-xl bg-surface-container-low px-3 text-xs" />
                <button type="button" disabled={!catName.trim() || createCatMut.isPending} onClick={() => createCatMut.mutate()} className="h-9 rounded-full bg-primary px-4 text-xs font-bold text-white">Add</button>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-8">
              <h3 className="mb-3 text-sm font-bold text-slate-900">{km ? 'ប្រភេទផលិតផល' : 'Product Categories'}</h3>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {(categoriesQ.data?.items ?? []).map((c) => {
                  const isEditing = editingCatId === c.id;
                  return (
                    <div key={c.id} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs">
                      {isEditing ? (
                        <div className="space-y-2">
                          <input
                            value={editCatName}
                            onChange={(e) => setEditCatName(e.target.value)}
                            placeholder="Category name (EN)"
                            className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-medium focus:border-blue-500 focus:outline-none"
                          />
                          <input
                            value={editCatNameKm}
                            onChange={(e) => setEditCatNameKm(e.target.value)}
                            placeholder="ឈ្មោះប្រភេទ (ខ្មែរ — optional)"
                            className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm focus:border-blue-500 focus:outline-none"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingCatId(null)}
                              className="h-8 rounded-lg border border-slate-200 bg-white px-3 font-semibold text-slate-600 hover:bg-slate-100"
                            >
                              {km ? 'បោះបង់' : 'Cancel'}
                            </button>
                            <button
                              type="button"
                              disabled={!editCatName.trim() || updateCatMut.isPending}
                              onClick={() => updateCatMut.mutate({ id: c.id, name: editCatName.trim(), nameKm: editCatNameKm.trim() || null })}
                              className="h-8 rounded-lg bg-blue-600 px-3 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                            >
                              {km ? 'រក្សាទុក' : 'Save'}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-bold text-slate-900">{km && c.nameKm ? c.nameKm : c.name}</div>
                            {c.nameKm && <div className="truncate text-[11px] text-slate-500">{km ? c.name : c.nameKm}</div>}
                            <div className="mt-0.5 font-code-mono text-[11px] text-slate-500">
                              {c._count.products} {km ? 'ផលិតផល' : 'products'}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              title={km ? 'កែប្រែប្រភេទ' : 'Edit category'}
                              onClick={() => {
                                setEditingCatId(c.id);
                                setEditCatName(c.name);
                                setEditCatNameKm(c.nameKm ?? '');
                              }}
                              className="flex h-8 w-8 items-center justify-center rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
                            >
                              <Icon name="edit" className="text-[16px]" />
                            </button>
                            <button
                              type="button"
                              title={km ? 'លុបប្រភេទ' : 'Delete category'}
                              disabled={deleteCatMut.isPending}
                              onClick={() => {
                                if (c._count.products === 0 || window.confirm(km ? `លុបប្រភេទ "${c.name}"?` : `Archive category "${c.name}"?`)) {
                                  deleteCatMut.mutate(c.id);
                                }
                              }}
                              className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 bg-red-50 text-red-600 hover:bg-red-100"
                            >
                              <Icon name="delete" className="text-[16px]" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* TAB: CUSTOMERS */}
        {tab === 'customers' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-4">
              <h3 className="mb-3 text-sm font-bold">Add Customer</h3>
              <div className="space-y-2.5 text-xs">
                <input value={custName} onChange={(e) => setCustName(e.target.value)} placeholder="Customer name *" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
                <input value={custPhone} onChange={(e) => setCustPhone(e.target.value)} placeholder="Phone / Telegram" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
                <select value={custType} onChange={(e) => setCustType(e.target.value as typeof custType)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
                  <CustomerTypeOptions />
                </select>
                <button type="button" disabled={!custName.trim() || createCustMut.isPending} onClick={() => createCustMut.mutate()} className="h-9 w-full rounded-full bg-primary font-bold text-white">Save Customer</button>
              </div>
            </div>
            <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15 lg:col-span-8">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-3 py-3">Type</th>
                    <th className="px-3 py-3">Orders</th>
                    <th className="px-3 py-3">Total Spent</th>
                    <th className="px-4 py-3">Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {(customersQ.data?.items ?? []).map((c) => (
                    <tr key={c.id}>
                      <td className="px-4 py-3"><div className="font-bold">{c.name}</div><div className="text-[10px] text-outline">{c.phone || '—'}</div></td>
                      <td className="px-3 py-3 font-code-mono text-[10px]">{c.customerType}</td>
                      <td className="px-3 py-3 font-code-mono">{c.ordersCount}</td>
                      <td className="px-3 py-3 font-code-mono font-bold">${c.totalSpent.toFixed(2)}</td>
                      <td className="px-4 py-3 font-code-mono text-amber-700">${c.outstanding.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB: SALES & ORDERS */}
        {tab === 'orders' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-container-lowest px-4 py-2.5 text-xs shadow-sm ring-1 ring-outline-variant/15">
            <span className="text-on-surface-variant">
              <Icon name="sell" className="mr-1 align-middle text-[16px] text-primary" />
              {discountPolicyQ.data
                ? discountPolicyQ.data.myLimitPct >= 100
                  ? 'You can give any discount and approve requests.'
                  : `You can give up to ${discountPolicyQ.data.myLimitPct}% discount; above that it goes for approval.`
                : 'Discounts'}
            </span>
            {discountPolicyQ.data?.myLimitBasis === 'ADMIN' && (
              <button type="button" onClick={() => setRulesOpen(true)} className="inline-flex items-center gap-1 rounded-full bg-primary-fixed px-3 py-1 font-bold text-primary">
                <Icon name="tune" className="text-[14px]" /> Discount rules
              </button>
            )}
          </div>
        )}
        {tab === 'orders' && <DiscountRequestsPanel reasons={discountPolicyQ.data?.reasons ?? []} />}
        {tab === 'orders' && (() => {
          const now = new Date();
          const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
          const startOf7d = startOfToday - 6 * 86_400_000;
          const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

          const visibleOrders = (ordersQ.data?.items ?? []).filter((o) => {
            if (orderPayFilter !== 'ALL' && o.paymentStatus !== orderPayFilter) return false;
            if (orderChannelFilter !== 'ALL' && o.channel !== orderChannelFilter) return false;
            if (orderDateRange !== 'all') {
              const ts = new Date(o.orderDate).getTime();
              if (orderDateRange === 'today' && ts < startOfToday) return false;
              if (orderDateRange === '7d' && ts < startOf7d) return false;
              if (orderDateRange === 'month' && ts < startOfMonth) return false;
            }
            return true;
          });

          const rptTotalSales = visibleOrders.reduce((s, o) => s + o.grandTotal, 0);
          const rptTotalPaid = visibleOrders.reduce((s, o) => s + o.paidAmount, 0);
          const rptTotalBalance = visibleOrders.reduce((s, o) => s + Math.max(0, o.grandTotal - o.paidAmount), 0);
          const rptTotalDiscount = visibleOrders.reduce(
            (s, o) => s + o.discountAmount + o.items.reduce((is, it) => is + (it.discountAmount || 0), 0),
            0,
          );
          const rptPaidCount = visibleOrders.filter((o) => o.paymentStatus === 'PAID').length;
          const rptCollectionPct = rptTotalSales > 0 ? Math.round((rptTotalPaid / rptTotalSales) * 100) : 100;

          const exportOrdersCsv = () => {
            const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
            const header = [
              'Order #',
              'Date',
              'Customer',
              'Channel',
              'Seller',
              'Items',
              'Total ($)',
              'Paid ($)',
              'Balance ($)',
              'Discount ($)',
              'Order Status',
              'Payment Status',
            ];
            const rows = visibleOrders.map((o) => {
              const disc = o.discountAmount + o.items.reduce((sum, it) => sum + (it.discountAmount || 0), 0);
              const itemSummary = o.items.map((it) => `${it.productName} x${it.quantity}`).join('; ');
              return [
                o.orderNumber,
                new Date(o.orderDate).toLocaleString(),
                o.customerName,
                o.channel,
                o.sellerName || '',
                itemSummary,
                o.grandTotal.toFixed(2),
                o.paidAmount.toFixed(2),
                Math.max(0, o.grandTotal - o.paidAmount).toFixed(2),
                disc.toFixed(2),
                o.status,
                o.paymentStatus,
              ].map(esc);
            });
            const csv = [header.map(esc).join(','), ...rows.map((r) => r.join(','))].join('\n');
            const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `sales-orders-report-${new Date().toISOString().slice(0, 10)}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            toast.success(km ? 'បានទាញយករបាយការណ៍ CSV រួចរាល់!' : 'Orders report exported to CSV');
          };

          const printOrdersReport = () => {
            const escHtml = (v: unknown) =>
              String(v ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
            const fmtUsd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            const companyTitle = activeCompany?.displayName || activeCompany?.name || 'AutoBooks';
            const rangeLbl =
              orderDateRange === 'today'
                ? km ? 'ថ្ងៃនេះ' : 'Today'
                : orderDateRange === '7d'
                  ? km ? '៧ ថ្ងៃចុងក្រោយ' : 'Last 7 Days'
                  : orderDateRange === 'month'
                    ? km ? 'ខែនេះ' : 'This Month'
                    : km ? 'គ្រប់ពេល' : 'All Time';
            const payLbl =
              orderPayFilter === 'PAID'
                ? km ? 'បានបង់' : 'Paid'
                : orderPayFilter === 'PARTIAL'
                  ? km ? 'បង់ខ្លះ' : 'Partial'
                  : orderPayFilter === 'UNPAID'
                    ? km ? 'មិនទាន់បង់' : 'Unpaid'
                    : km ? 'ទាំងអស់' : 'All';
            const chLbl = orderChannelFilter === 'ALL' ? (km ? 'ទាំងអស់' : 'All') : orderChannelFilter;
            const printedAt = new Date().toLocaleString(km ? 'km-KH' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' });

            const bodyRows = visibleOrders
              .map((o, idx) => {
                const bal = Math.max(0, o.grandTotal - o.paidAmount);
                const itemSummary = o.items.map((it) => `${escHtml(it.productName)} ×${it.quantity}`).join(', ');
                const dt = new Date(o.orderDate).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
                const payClass =
                  o.paymentStatus === 'PAID' ? 'badge-paid' : o.paymentStatus === 'PARTIAL' ? 'badge-partial' : 'badge-unpaid';
                return `
                  <tr>
                    <td class="num center">${idx + 1}</td>
                    <td>
                      <div class="ord-no">${escHtml(o.orderNumber)}</div>
                      <div class="sub">${escHtml(dt)}</div>
                    </td>
                    <td>
                      <div class="bold">${escHtml(o.customerName)}</div>
                      <div class="sub">${escHtml(o.channel)}${o.sellerName ? ` · ${escHtml(o.sellerName)}` : ''}</div>
                    </td>
                    <td class="items">${itemSummary || '—'}</td>
                    <td class="num bold">${fmtUsd(o.grandTotal)}</td>
                    <td class="num paid">${fmtUsd(o.paidAmount)}</td>
                    <td class="num ${bal > 0.009 ? 'due' : 'muted'}">${fmtUsd(bal)}</td>
                    <td class="center"><span class="badge badge-status">${escHtml(o.status)}</span></td>
                    <td class="center"><span class="badge ${payClass}">${escHtml(o.paymentStatus)}</span></td>
                  </tr>`;
              })
              .join('');

            const html = `<!DOCTYPE html>
<html lang="${km ? 'km' : 'en'}">
<head>
  <meta charset="utf-8" />
  <title>${escHtml(companyTitle)} — ${km ? 'របាយការណ៍ការបញ្ជាទិញ' : 'Sales Orders Report'}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&family=Noto+Sans+Khmer:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <style>
    @page { size: A4 landscape; margin: 0; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 13mm 14mm;
      font-family: 'Noto Sans Khmer', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
      color: #0f172a;
      background: #ffffff;
      font-size: 11.5px;
      line-height: 1.45;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2.5px solid #1e3a8a;
      padding-bottom: 12px;
      margin-bottom: 14px;
    }
    .brand-name { font-size: 19px; font-weight: 800; color: #0f172a; letter-spacing: -0.3px; }
    .report-title { font-size: 14px; font-weight: 700; color: #1d4ed8; margin-top: 2px; }
    .meta { text-align: right; font-size: 10.5px; color: #475569; line-height: 1.6; }
    .meta strong { color: #0f172a; }
    .kpis {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      margin-bottom: 14px;
    }
    .kpi {
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 10px 12px;
      background: #f8fafc;
    }
    .kpi-label { font-size: 10px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.3px; }
    .kpi-val { font-size: 17px; font-weight: 800; margin-top: 3px; color: #0f172a; }
    .kpi-sub { font-size: 10px; color: #64748b; margin-top: 2px; }
    .kpi.green { background: #ecfdf5; border-color: #a7f3d0; }
    .kpi.green .kpi-val { color: #047857; }
    .kpi.red { background: #fff1f2; border-color: #fecdd3; }
    .kpi.red .kpi-val { color: #be123c; }
    table { width: 100%; border-collapse: collapse; margin-top: 4px; }
    thead { display: table-header-group; }
    tfoot { display: table-footer-group; }
    th {
      background: #1e293b;
      color: #ffffff;
      font-weight: 700;
      font-size: 10.5px;
      text-align: left;
      padding: 8px 8px;
      border: 1px solid #1e293b;
    }
    th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
    th.center, td.center { text-align: center; }
    td {
      padding: 7px 8px;
      border-bottom: 1px solid #e2e8f0;
      vertical-align: top;
    }
    tbody tr:nth-child(even) { background: #f8fafc; }
    tbody tr { page-break-inside: avoid; }
    .ord-no { font-weight: 700; color: #1d4ed8; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 11px; }
    .bold { font-weight: 700; color: #0f172a; }
    .sub { font-size: 10px; color: #64748b; margin-top: 1px; }
    .items { max-width: 240px; color: #334155; }
    .paid { color: #047857; font-weight: 700; }
    .due { color: #be123c; font-weight: 700; }
    .muted { color: #94a3b8; }
    .badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.2px;
    }
    .badge-status { background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; }
    .badge-paid { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; }
    .badge-partial { background: #fffbeb; color: #b45309; border: 1px solid #fde68a; }
    .badge-unpaid { background: #fff1f2; color: #be123c; border: 1px solid #fecdd3; }
    tfoot td {
      background: #f1f5f9;
      border-top: 2px solid #1e293b;
      border-bottom: 2px solid #1e293b;
      font-weight: 800;
      font-size: 12px;
      padding: 9px 8px;
    }
    .signatures {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 28px;
      margin-top: 32px;
      page-break-inside: avoid;
    }
    .sig-box { text-align: center; }
    .sig-title { font-weight: 700; font-size: 11px; color: #334155; margin-bottom: 38px; }
    .sig-line { border-top: 1px solid #94a3b8; padding-top: 5px; font-size: 10px; color: #64748b; }
    .footer-note {
      margin-top: 18px;
      padding-top: 8px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      font-size: 9.5px;
      color: #64748b;
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand-name">${escHtml(companyTitle)}</div>
      <div class="report-title">${km ? 'របាយការណ៍ការបញ្ជាទិញលក់ (Sales Orders Report)' : 'Sales Orders Report'}</div>
    </div>
    <div class="meta">
      <div><strong>${km ? 'រយៈពេល៖' : 'Period:'}</strong> ${escHtml(rangeLbl)} &nbsp;|&nbsp; <strong>${km ? 'ការទូទាត់៖' : 'Payment:'}</strong> ${escHtml(payLbl)} &nbsp;|&nbsp; <strong>${km ? 'បណ្តាញ៖' : 'Channel:'}</strong> ${escHtml(chLbl)}</div>
      <div><strong>${km ? 'កាលបរិច្ឆេទបោះពុម្ព៖' : 'Printed:'}</strong> ${escHtml(printedAt)}</div>
    </div>
  </div>

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">${km ? 'ចំនួនការបញ្ជាទិញ' : 'Total Orders'}</div>
      <div class="kpi-val">${visibleOrders.length}</div>
      <div class="kpi-sub">${rptPaidCount} ${km ? 'បានបង់ពេញ' : 'paid'} · ${visibleOrders.length - rptPaidCount} ${km ? 'មិនទាន់ពេញ' : 'open'}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${km ? 'ការលក់សរុប' : 'Total Sales'}</div>
      <div class="kpi-val">${fmtUsd(rptTotalSales)}</div>
      <div class="kpi-sub">${rptTotalDiscount > 0 ? `${km ? 'បញ្ចុះតម្លៃ' : 'Discount'}: ${fmtUsd(rptTotalDiscount)}` : km ? 'គ្មានការបញ្ចុះតម្លៃ' : 'No discounts'}</div>
    </div>
    <div class="kpi green">
      <div class="kpi-label">${km ? 'ប្រាក់ប្រមូលបាន' : 'Collected Paid'}</div>
      <div class="kpi-val">${fmtUsd(rptTotalPaid)}</div>
      <div class="kpi-sub">${rptCollectionPct}% ${km ? 'អត្រាប្រមូលប្រាក់' : 'collection rate'}</div>
    </div>
    <div class="kpi red">
      <div class="kpi-label">${km ? 'នៅជំពាក់សរុប' : 'Balance Due'}</div>
      <div class="kpi-val">${fmtUsd(rptTotalBalance)}</div>
      <div class="kpi-sub">${km ? 'រង់ចាំការទូទាត់' : 'Awaiting payment'}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th class="center" style="width:32px">#</th>
        <th style="width:130px">${km ? 'លេខបញ្ជាទិញ & ថ្ងៃ' : 'Order # & Date'}</th>
        <th style="width:165px">${km ? 'អតិថិជន & បណ្តាញ' : 'Customer & Channel'}</th>
        <th>${km ? 'ទំនិញ' : 'Items'}</th>
        <th class="num" style="width:90px">${km ? 'សរុប' : 'Total'}</th>
        <th class="num" style="width:90px">${km ? 'បានបង់' : 'Paid'}</th>
        <th class="num" style="width:90px">${km ? 'នៅជំពាក់' : 'Balance'}</th>
        <th class="center" style="width:88px">${km ? 'ស្ថានភាព' : 'Status'}</th>
        <th class="center" style="width:84px">${km ? 'ការទូទាត់' : 'Payment'}</th>
      </tr>
    </thead>
    <tbody>${bodyRows}</tbody>
    <tfoot>
      <tr>
        <td colspan="4">${km ? `សរុបរួម (${visibleOrders.length} ការបញ្ជាទិញ)` : `Grand Total (${visibleOrders.length} orders)`}</td>
        <td class="num">${fmtUsd(rptTotalSales)}</td>
        <td class="num paid">${fmtUsd(rptTotalPaid)}</td>
        <td class="num due">${fmtUsd(rptTotalBalance)}</td>
        <td colspan="2"></td>
      </tr>
    </tfoot>
  </table>

  <div class="signatures">
    <div class="sig-box">
      <div class="sig-title">${km ? 'រៀបចំដោយ (Prepared by)' : 'Prepared by'}</div>
      <div class="sig-line">${km ? 'ឈ្មោះ & កាលបរិច្ឆេទ' : 'Name & Date'}</div>
    </div>
    <div class="sig-box">
      <div class="sig-title">${km ? 'ត្រួតពិនិត្យដោយ (Checked by)' : 'Checked by'}</div>
      <div class="sig-line">${km ? 'ឈ្មោះ & កាលបរិច្ឆេទ' : 'Name & Date'}</div>
    </div>
    <div class="sig-box">
      <div class="sig-title">${km ? 'អនុម័តដោយ (Approved by)' : 'Approved by'}</div>
      <div class="sig-line">${km ? 'ឈ្មោះ & កាលបរិច្ឆេទ' : 'Name & Date'}</div>
    </div>
  </div>

  <div class="footer-note">
    <span>${escHtml(companyTitle)} · AutoBooks ERP</span>
    <span>${km ? 'របាយការណ៍ផ្លូវការបង្កើតដោយស្វ័យប្រវត្តិ' : 'System-generated official report'} · ${escHtml(printedAt)}</span>
  </div>
</body>
</html>`;

            const iframe = document.createElement('iframe');
            iframe.style.position = 'fixed';
            iframe.style.right = '0';
            iframe.style.bottom = '0';
            iframe.style.width = '0';
            iframe.style.height = '0';
            iframe.style.border = '0';
            document.body.appendChild(iframe);
            const doc = iframe.contentWindow?.document;
            if (!doc) {
              iframe.remove();
              window.print();
              return;
            }
            doc.open();
            doc.write(html);
            doc.close();
            setTimeout(() => {
              iframe.contentWindow?.focus();
              iframe.contentWindow?.print();
              setTimeout(() => iframe.remove(), 1500);
            }, 350);
          };

          return (
          <div className="space-y-4">
            {/* Live Filtered KPI Summary Cards */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  <span>{km ? 'ចំនួនការបញ្ជាទិញ' : 'Orders Shown'}</span>
                  <Icon name="receipt_long" className="text-[18px] text-blue-600" />
                </div>
                <div className="mt-1.5 font-code-mono text-2xl font-black text-slate-900">{visibleOrders.length}</div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {rptPaidCount} {km ? 'បានបង់ពេញ' : 'paid'} · {visibleOrders.length - rptPaidCount} {km ? 'មិនទាន់ពេញ' : 'unpaid/partial'}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  <span>{km ? 'ការលក់សរុប' : 'Total Sales'}</span>
                  <Icon name="trending_up" className="text-[18px] text-indigo-600" />
                </div>
                <div className="mt-1.5 font-code-mono text-2xl font-black text-slate-900">${rptTotalSales.toFixed(2)}</div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {rptTotalDiscount > 0 ? `${km ? 'បញ្ចុះតម្លៃ' : 'Discounts'}: −$${rptTotalDiscount.toFixed(2)}` : km ? 'គ្មានការបញ្ចុះតម្លៃ' : 'No discounts applied'}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  <span>{km ? 'ប្រាក់ប្រមូលបាន' : 'Collected'}</span>
                  <Icon name="check_circle" className="text-[18px] text-emerald-600" />
                </div>
                <div className="mt-1.5 font-code-mono text-2xl font-black text-emerald-600">${rptTotalPaid.toFixed(2)}</div>
                <div className="mt-0.5 text-[11px] text-emerald-700">{rptCollectionPct}% {km ? 'អត្រាប្រមូលប្រាក់' : 'collection rate'}</div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  <span>{km ? 'នៅជំពាក់' : 'Balance Due'}</span>
                  <Icon name="account_balance_wallet" className={cx('text-[18px]', rptTotalBalance > 0 ? 'text-rose-600' : 'text-emerald-600')} />
                </div>
                <div className={cx('mt-1.5 font-code-mono text-2xl font-black', rptTotalBalance > 0 ? 'text-rose-600' : 'text-slate-900')}>
                  ${rptTotalBalance.toFixed(2)}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {rptTotalBalance > 0 ? (km ? 'រង់ចាំការទូទាត់' : 'Pending collection') : km ? 'បានទូទាត់គ្រប់ចំនួន' : 'All settled'}
                </div>
              </div>
            </div>

            {/* Easy One-Click Report Filter, Search & Export Toolbar */}
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
              {/* Row 1: Quick Date Presets + Payment Pills + Export/Print */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {/* Date Range Quick Pills */}
                  <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-semibold">
                    {(
                      [
                        ['all', km ? 'គ្រប់ពេល' : 'All Time'],
                        ['today', km ? 'ថ្ងៃនេះ' : 'Today'],
                        ['7d', km ? '៧ ថ្ងៃ' : '7 Days'],
                        ['month', km ? 'ខែនេះ' : 'This Month'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setOrderDateRange(k)}
                        className={cx(
                          'h-7 rounded-lg px-2.5 transition-colors',
                          orderDateRange === k ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-white hover:text-slate-900',
                        )}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  {/* Payment Status Quick Pills */}
                  <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-semibold">
                    {(
                      [
                        ['ALL', km ? 'ការទូទាត់ទាំងអស់' : 'All Payments'],
                        ['PAID', km ? 'បានបង់' : 'Paid'],
                        ['PARTIAL', km ? 'បង់ខ្លះ' : 'Partial'],
                        ['UNPAID', km ? 'មិនទាន់បង់' : 'Unpaid'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setOrderPayFilter(k)}
                        className={cx(
                          'h-7 rounded-lg px-2.5 transition-colors',
                          orderPayFilter === k
                            ? k === 'PAID'
                              ? 'bg-emerald-600 text-white'
                              : k === 'UNPAID'
                                ? 'bg-rose-600 text-white'
                                : k === 'PARTIAL'
                                  ? 'bg-amber-500 text-white'
                                  : 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:bg-white hover:text-slate-900',
                        )}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Export CSV & Print Report */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={visibleOrders.length === 0}
                    onClick={exportOrdersCsv}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-xs font-bold text-white shadow-2xs hover:bg-emerald-700 disabled:opacity-45"
                  >
                    <Icon name="download" className="text-[16px]" /> {km ? 'ទាញយក Excel / CSV' : 'Export CSV'}
                  </button>
                  <button
                    type="button"
                    disabled={visibleOrders.length === 0}
                    onClick={printOrdersReport}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-45"
                  >
                    <Icon name="print" className="text-[16px]" /> {km ? 'បោះពុម្ពរបាយការណ៍' : 'Print Report'}
                  </button>
                </div>
              </div>

              {/* Row 2: Search, Channel, Status, Active/Archived, Sort & Auto-Archive */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-slate-400" />
                    <input
                      value={orderSearch}
                      onChange={(e) => setOrderSearch(e.target.value)}
                      placeholder={km ? 'ស្វែងរកលេខបញ្ជាទិញ អតិថិជន…' : 'Search order #, customer, phone…'}
                      className="h-9 w-56 rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-xs focus:border-blue-500 focus:bg-white focus:outline-none"
                    />
                  </div>
                  <select
                    value={orderChannelFilter}
                    onChange={(e) => setOrderChannelFilter(e.target.value)}
                    className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
                  >
                    <option value="ALL">{km ? 'បណ្តាញលក់ទាំងអស់' : 'All Channels'}</option>
                    <option value="POS">POS</option>
                    <option value="PUBLIC_LINK">Public Link</option>
                    <option value="FACEBOOK">Facebook</option>
                    <option value="INSTAGRAM">Instagram</option>
                    <option value="MANUAL">Manual</option>
                  </select>
                  <select
                    value={orderStatusFilter}
                    onChange={(e) => setOrderStatusFilter(e.target.value)}
                    className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
                  >
                    <option value="">{km ? 'ស្ថានភាពទាំងអស់' : 'All statuses'}</option>
                    {['PENDING', 'CONFIRMED', 'SENT', 'RECEIVED', 'NOT_RECEIVED', 'COMPLETED', 'CANCELLED'].map((s) => (
                      <option key={s} value={s}>
                        {km ? ORDER_STATUS_META[s]?.km : ORDER_STATUS_META[s]?.en}
                      </option>
                    ))}
                  </select>
                  <div className="inline-flex h-9 items-center gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 text-xs font-semibold">
                    {(
                      [
                        ['active', km ? 'សកម្ម' : 'Active', ordersQ.data?.counts?.active ?? null],
                        ['archived', km ? 'ប័ណ្ណសារ' : 'Archived', ordersQ.data?.counts?.archived ?? null],
                        ['all', km ? 'ទាំងអស់' : 'All', ordersQ.data?.counts?.all ?? null],
                      ] as const
                    ).map(([k, lbl, cnt]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setOrderArchivedFilter(k)}
                        className={cx(
                          'inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 transition-colors',
                          orderArchivedFilter === k ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-white hover:text-slate-900',
                        )}
                      >
                        <span>{lbl}</span>
                        {cnt !== null && (
                          <span
                            className={cx(
                              'rounded px-1.5 py-0.5 font-code-mono text-[10px] font-bold leading-none',
                              orderArchivedFilter === k
                                ? 'bg-white/20 text-white'
                                : k === 'archived' && cnt > 0
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-200 text-slate-700',
                            )}
                          >
                            {cnt}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                  <select
                    value={orderSort}
                    onChange={(e) => setOrderSort(e.target.value as typeof orderSort)}
                    className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
                  >
                    <option value="newest">{km ? 'ថ្មីបំផុត' : 'Newest first'}</option>
                    <option value="oldest">{km ? 'ចាស់បំផុត' : 'Oldest first'}</option>
                    <option value="amount_desc">{km ? 'តម្លៃខ្ពស់ → ទាប' : 'Amount high → low'}</option>
                    <option value="amount_asc">{km ? 'តម្លៃទាប → ខ្ពស់' : 'Amount low → high'}</option>
                  </select>
                </div>
                <button
                  type="button"
                  disabled={runAutoArchiveMut.isPending}
                  onClick={() => runAutoArchiveMut.mutate()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
                >
                  <Icon name="auto_delete" className="text-[16px]" /> {km ? 'ប័ណ្ណសារស្វ័យប្រវត្តិ' : 'Run Auto-Archive'}
                </button>
              </div>
            </div>

            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
              {visibleOrders.length === 0 ? (
                <EmptyState
                  icon="shopping_cart"
                  title={km ? 'មិនមានការបញ្ជាទិញទេ' : 'No matching sales orders'}
                  description={
                    orderArchivedFilter === 'active' && (ordersQ.data?.counts?.archived ?? 0) > 0
                      ? km
                        ? `មានការបញ្ជាទិញ ${ordersQ.data?.counts?.archived} នៅក្នុងប័ណ្ណសារ។`
                        : `You have ${ordersQ.data?.counts?.archived} order(s) in Archived.`
                      : km
                        ? 'សាកល្បងប្តូរតម្រង ឬបង្កើតការបញ្ជាទិញថ្មី។'
                        : 'Try adjusting your filters or create a new order.'
                  }
                  action={
                    orderArchivedFilter === 'active' && (ordersQ.data?.counts?.archived ?? 0) > 0 ? (
                      <button
                        type="button"
                        onClick={() => setOrderArchivedFilter('archived')}
                        className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700"
                      >
                        <Icon name="archive" className="text-[18px]" />
                        {km ? `មើលប័ណ្ណសារ (${ordersQ.data?.counts?.archived})` : `View Archived (${ordersQ.data?.counts?.archived})`}
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 uppercase text-slate-500">
                      <tr>
                        <th className="w-8 px-3 py-3" />
                        <th className="px-3 py-3">{km ? 'លេខបញ្ជាទិញ' : 'Order #'}</th>
                        <th className="px-3 py-3">{km ? 'អតិថិជន & បណ្តាញ' : 'Customer & Channel'}</th>
                        <th className="px-3 py-3">{km ? 'ទំនិញ' : 'Items'}</th>
                        <th className="px-3 py-3 text-right">{km ? 'សរុប / បានបង់' : 'Total / Paid'}</th>
                        <th className="px-3 py-3">{km ? 'ស្ថានភាព' : 'Status'}</th>
                        <th className="px-3 py-3">{km ? 'ការទូទាត់' : 'Payment'}</th>
                        <th className="px-4 py-3 text-right">{km ? 'សកម្មភាព' : 'Actions'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleOrders.map((o) => {
                        const stM = ORDER_STATUS_META[o.status] ?? ORDER_STATUS_META.PENDING;
                        const fbM = o.customerFeedback ? FEEDBACK_META[o.customerFeedback] : null;
                        const isExpanded = expandedOrderId === o.id;
                        const balance = Math.max(0, Number((o.grandTotal - o.paidAmount).toFixed(2)));
                        const itemCount = o.items.reduce((s, it) => s + it.quantity, 0);
                        return (
                          <Fragment key={o.id}>
                          <tr
                            onClick={() => setExpandedOrderId(isExpanded ? null : o.id)}
                            className={cx('cursor-pointer transition-colors hover:bg-blue-50/30', isExpanded && 'bg-blue-50/40')}
                          >
                            <td className="px-3 py-3 text-slate-400">
                              <Icon name={isExpanded ? 'expand_less' : 'expand_more'} className="text-[18px]" />
                            </td>
                            <td className="px-3 py-3">
                              <div className="flex items-center gap-1.5">
                                <span className="font-code-mono font-bold text-blue-700">{o.orderNumber}</span>
                                {o.archivedAt && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full bg-slate-200 px-1.5 py-0.5 text-[9px] font-bold text-slate-700">
                                    <Icon name="archive" className="text-[11px]" /> {km ? 'ប័ណ្ណសារ' : 'Archived'}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-slate-500">{fmtDateTime(o.orderDate)}</div>
                            </td>
                            <td className="px-3 py-3">
                              <div className="font-bold text-slate-900">{o.customerName}</div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-code-mono font-bold text-slate-700">{o.channel}</span>
                                {o.sellerName && <span>{o.sellerName}</span>}
                              </div>
                            </td>
                            <td className="px-3 py-3">
                              <div className="font-semibold text-slate-800">
                                {itemCount} {km ? 'ឯកតា' : itemCount === 1 ? 'item' : 'items'}
                              </div>
                              <div className="max-w-[180px] truncate text-[10px] text-slate-500">
                                {o.items.map((it) => `${it.productName} ×${it.quantity}`).join(', ') || '—'}
                              </div>
                            </td>
                            <td className="px-3 py-3 text-right font-code-mono">
                              <div className="font-bold text-slate-900">${o.grandTotal.toFixed(2)}</div>
                              <div className="text-[10px] text-emerald-700">Paid: ${o.paidAmount.toFixed(2)}</div>
                              {balance > 0 && <div className="text-[10px] font-bold text-rose-600">Due: ${balance.toFixed(2)}</div>}
                              {(() => {
                                const disc = o.discountAmount + o.items.reduce((sum, it) => sum + (it.discountAmount || 0), 0);
                                return disc > 0 ? (
                                  <div className="text-[10px] text-rose-700" title={o.discountApprovedByName ? `Approved by ${o.discountApprovedByName}` : undefined}>
                                    Disc −${disc.toFixed(2)}
                                  </div>
                                ) : null;
                              })()}
                            </td>
                            <td className="px-3 py-3">
                              <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10px] font-bold ring-1', stM.cls)}>
                                <Icon name={stM.icon} className="text-[13px]" /> {km ? stM.km : stM.en}
                              </span>
                              {fbM && (
                                <div className="mt-1">
                                  <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[9px] font-bold', fbM.cls)}>
                                    <Icon name={fbM.icon} className="text-[11px]" /> {km ? fbM.km : fbM.en}
                                  </span>
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                              <StatusPill status={o.paymentStatus === 'PAID' ? 'READY' : o.paymentStatus === 'PARTIAL' ? 'QUEUED' : 'FAILED'} label={o.paymentStatus} />
                              {o.paymentClaimedAt && o.paymentStatus !== 'PAID' && (
                                <button
                                  type="button"
                                  onClick={() => setProofOrder(o)}
                                  className="mt-1 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 hover:bg-amber-200"
                                >
                                  <Icon name="notifications_active" className="text-[12px]" /> View proof
                                </button>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                              <div className="inline-flex flex-wrap items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => setDetailOrderId(o.id)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 font-bold text-white transition hover:bg-blue-700"
                                >
                                  <Icon name="tune" className="text-[13px]" /> {km ? 'គ្រប់គ្រង' : 'Manage'}
                                </button>
                                {o.invoiceDocumentId && (
                                  <button type="button" onClick={() => downloadUrl(`/documents/documents/${o.invoiceDocumentId}/pdf`)} className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 font-bold text-slate-700 hover:bg-slate-200">
                                    <Icon name="picture_as_pdf" className="text-[13px]" /> PDF
                                  </button>
                                )}
                                {o.status === 'PENDING' && (
                                  <button type="button" onClick={() => setInvoiceOrder(o)} className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 font-bold text-white">
                                    <Icon name="receipt_long" className="text-[13px]" /> Invoice
                                  </button>
                                )}
                                {o.status !== 'CANCELLED' && o.paymentStatus !== 'PAID' && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={payLinkMut.isPending}
                                      onClick={() => payLinkMut.mutate(o.id)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-sky-100 px-2 py-1 font-bold text-sky-800"
                                    >
                                      <Icon name="link" className="text-[13px]" /> Pay link
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => (setPayOrder(o), setPayAmt(String(balance)))}
                                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-100 px-2.5 py-1 font-bold text-emerald-800"
                                    >
                                      <Icon name="payments" className="text-[13px]" /> Pay
                                    </button>
                                  </>
                                )}
                                {o.archivedAt ? (
                                  <button
                                    type="button"
                                    disabled={quickArchiveMut.isPending}
                                    onClick={() => quickArchiveMut.mutate({ id: o.id, unarchive: true })}
                                    className="inline-flex items-center gap-1 rounded-lg bg-slate-200 px-2 py-1 font-bold text-slate-700"
                                  >
                                    <Icon name="unarchive" className="text-[13px]" />
                                  </button>
                                ) : ['COMPLETED', 'FULFILLED', 'CANCELLED'].includes(o.status) ? (
                                  <button
                                    type="button"
                                    disabled={quickArchiveMut.isPending}
                                    onClick={() => quickArchiveMut.mutate({ id: o.id, unarchive: false })}
                                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 font-bold text-slate-600"
                                    title="Archive"
                                  >
                                    <Icon name="archive" className="text-[13px]" />
                                  </button>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="bg-slate-50/80">
                              <td colSpan={8} className="px-6 py-3">
                                <div className="rounded-xl border border-slate-200 bg-white p-3">
                                  <div className="mb-2 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                    <span>{km ? 'បញ្ជីទំនិញក្នុងការបញ្ជាទិញ' : 'Order Items Breakdown'} — {o.orderNumber}</span>
                                    {o.status !== 'CANCELLED' && o.paymentStatus !== 'PAID' && (
                                      <button
                                        type="button"
                                        onClick={() => setDiscountOrder(o)}
                                        className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700 hover:bg-rose-100"
                                      >
                                        <Icon name="sell" className="text-[12px]" /> Apply Discount
                                      </button>
                                    )}
                                  </div>
                                  <div className="divide-y divide-slate-100 text-xs">
                                    {o.items.map((it) => (
                                      <div key={it.id} className="flex items-center justify-between py-1.5">
                                        <div>
                                          <span className="font-bold text-slate-900">{it.productName}</span>
                                          <span className="ml-2 font-code-mono text-[11px] text-slate-500">
                                            {it.quantity} × ${it.unitPrice.toFixed(2)}
                                          </span>
                                          {(it.discountAmount || 0) > 0 && (
                                            <span className="ml-2 text-[10px] font-semibold text-rose-600">
                                              (−${it.discountAmount.toFixed(2)})
                                            </span>
                                          )}
                                        </div>
                                        <span className="font-code-mono font-bold text-slate-900">${it.lineTotal.toFixed(2)}</span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                    <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-code-mono text-xs font-black text-slate-900">
                      <tr>
                        <td colSpan={4} className="px-4 py-3 text-right uppercase text-slate-500">
                          {km ? `សរុប (${visibleOrders.length} ការបញ្ជាទិញ)` : `Report Totals (${visibleOrders.length} orders)`}
                        </td>
                        <td className="px-3 py-3 text-right">
                          <div>${rptTotalSales.toFixed(2)}</div>
                          <div className="text-[10px] font-bold text-emerald-700">Paid: ${rptTotalPaid.toFixed(2)}</div>
                          {rptTotalBalance > 0 && <div className="text-[10px] font-bold text-rose-600">Due: ${rptTotalBalance.toFixed(2)}</div>}
                        </td>
                        <td colSpan={3} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
            <OrderDetailDrawer orderId={detailOrderId} onClose={() => setDetailOrderId(null)} />
          </div>
          );
        })()}

        {/* TAB: PAYMENTS */}
        {tab === 'payments' && (
          <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
            {(paymentsQ.data?.items ?? []).length === 0 ? (
              <EmptyState icon="payments" title="No customer payments recorded yet" />
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Order / Customer</th>
                    <th className="px-3 py-3">Method &amp; Ref</th>
                    <th className="px-3 py-3">Amount</th>
                    <th className="px-3 py-3">Recorded By</th>
                    <th className="px-4 py-3 text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {(paymentsQ.data?.items ?? []).map((p) => (
                    <tr key={p.id}>
                      <td className="px-4 py-3"><div className="font-code-mono font-bold text-primary">{p.order.orderNumber}</div><div className="text-[10px] text-outline">{p.order.customerName}</div></td>
                      <td className="px-3 py-3 font-code-mono">{p.method} · {p.reference || '—'}</td>
                      <td className="px-3 py-3 font-code-mono font-bold text-emerald-700">${p.amount.toFixed(2)}</td>
                      <td className="px-3 py-3">{p.recordedByName || '—'}</td>
                      <td className="px-4 py-3 text-right">
                        {p.receiptDocumentId && (
                          <button type="button" onClick={() => downloadUrl(`/documents/documents/${p.receiptDocumentId}/pdf`)} className="rounded-full bg-emerald-100 px-3 py-1 font-bold text-emerald-800">Receipt PDF</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* TAB: ONLINE SHOP & PAYMENT BRANDING */}
        {tab === 'branding' && <SalesBrandingPanel />}

        {/* TAB: INVENTORY DASHBOARD & MOVEMENTS */}

        {/* TAB: SCAN-TO-RECEIVE, SCAN-TO-COUNT, LABELS & EXCEL IMPORT */}
        {tab === 'scan' && <ScanInventoryWorkbench />}

        {/* TAB: TABLE QR LABELS (SCAN-TO-ORDER) */}
        {tab === 'quotations' && <QuotationsPanel />}

        {tab === 'table_qr' && <TableQrLabelsPanel />}

        {/* TAB: SOCIAL CONNECTIONS & PUBLISHING */}
        {tab === 'social' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-bold">Meta Facebook Page OAuth</h3>
                  <span className={cx('rounded-full px-2.5 py-0.5 text-[10px] font-bold', socialQ.data?.metaConfigured ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800')}>
                    {socialQ.data?.metaConfigured ? 'OAuth Ready' : 'Set META_APP_ID'}
                  </span>
                </div>
                {socialQ.data?.oauthUrl && (
                  <a href={socialQ.data.oauthUrl} className="mb-3 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-[#1877F2] text-xs font-bold text-white hover:opacity-95">
                    <Icon name="public" className="text-[16px]" /> Connect with Meta OAuth
                  </a>
                )}
                <div className="space-y-2 text-xs">
                  <p className="text-[11px] text-outline">Connect an OAuth-authorized Facebook Page (token encrypted with AES-256-GCM; passwords are never requested).</p>
                  <input value={fbPageName} onChange={(e) => setFbPageName(e.target.value)} placeholder="Facebook Page Name" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
                  <input value={fbPageId} onChange={(e) => setFbPageId(e.target.value)} placeholder="Page ID" className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
                  <input type="password" value={fbToken} onChange={(e) => setFbToken(e.target.value)} placeholder="OAuth Page Access Token" className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
                  <button type="button" disabled={!fbPageId || !fbPageName || !fbToken || connectSocialMut.isPending} onClick={() => connectSocialMut.mutate()} className="h-9 w-full rounded-full bg-primary font-bold text-white">
                    Save Authorized Page
                  </button>
                </div>
                {(socialQ.data?.items ?? []).length > 0 && (
                  <div className="mt-3 space-y-1.5 border-t border-outline-variant/15 pt-3 text-xs">
                    {socialQ.data!.items.map((acc) => (
                      <div key={acc.id} className="flex items-center justify-between rounded-xl bg-emerald-50 px-3 py-2 text-emerald-900">
                        <span className="font-bold">{acc.pageName}</span>
                        <span className="font-code-mono text-[10px]">CONNECTED</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-4 lg:col-span-7">
              <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <h3 className="mb-3 text-sm font-bold">Publish Product to Facebook Page</h3>
                <div className="space-y-3 text-xs">
                  <select value={postAccountId} onChange={(e) => setPostAccountId(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
                    <option value="">Select connected Facebook Page…</option>
                    {(socialQ.data?.items ?? []).map((a) => <option key={a.id} value={a.id}>{a.pageName} ({a.platform})</option>)}
                  </select>
                  <textarea rows={4} value={postCaption} onChange={(e) => setPostCaption(e.target.value)} placeholder="Write promotion caption with price and order link…" className="w-full rounded-xl bg-surface-container-low p-3" />
                  <FacebookImageUploader
                    value={postImage}
                    onChange={setPostImage}
                    defaultLayout="fb_square"
                    km={km}
                    label={km ? 'រូបភាពបង្ហោះ Facebook (ទំហំស្តង់ដារ)' : 'Facebook Post Image (Fixed Layout Size)'}
                  />
                  <input value={postLink} onChange={(e) => setPostLink(e.target.value)} placeholder="Public product order URL (/p/...)" className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
                  <div className="flex justify-end gap-2">
                    <button type="button" disabled={!postAccountId || !postCaption.trim() || createPostMut.isPending} onClick={() => createPostMut.mutate(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Save Draft</button>
                    <button type="button" disabled={!postAccountId || !postCaption.trim() || createPostMut.isPending} onClick={() => createPostMut.mutate(true)} className="h-9 rounded-full bg-[#1877F2] px-5 font-bold text-white">Publish to Page</button>
                  </div>
                </div>
              </div>

              {(postsQ.data?.items ?? []).length > 0 && (
                <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
                  <h4 className="mb-2 text-xs font-bold uppercase text-outline">Publishing History</h4>
                  <div className="space-y-2 text-xs">
                    {postsQ.data!.items.map((p) => (
                      <div key={p.id} className="rounded-2xl bg-surface-container-low/70 p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-bold">{p.socialAccount.pageName}</span>
                          <StatusPill status={p.status === 'PUBLISHED' ? 'READY' : p.status === 'FAILED' ? 'FAILED' : 'QUEUED'} label={p.status} />
                        </div>
                        <p className="mt-1 line-clamp-2 text-on-surface-variant">{p.caption}</p>
                        {p.errorLog && <div className="mt-1 font-code-mono text-[10px] text-error">{p.errorLog}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB: DOCUMENT TEMPLATES (SALES, POS & QUOTATION GROUP) */}
        {tab === 'templates' && (
          <DocumentTemplatesGallery
            docTypes={['INVOICE', 'SALES_INVOICE', 'POS_RECEIPT', 'QUOTATION']}
            km={km}
            groupTitle={km ? 'គំរូឯកសារលក់ វិក្កយបត្រ និងសម្រង់តម្លៃ' : 'Sales, Receipt & Quotation Templates'}
            groupDescription={km ? 'គំរូវិក្កយបត្រលក់ (A4), វិក្កយបត្រ POS និងគំរូសម្រង់តម្លៃដែលអាចកែសម្រួលដោយខ្លួនឯងបាន' : 'Sales Invoices (A4), Thermal POS Receipts, and customizable Quotation templates synced with Document Studio.'}
            onUseTemplate={() => {
              setOrdProdId(products[0]?.id ?? '');
              setOrderModal(true);
            }}
          />
        )}
      </div>

      {/* Add / Edit Product (shared with Stock Management) */}
      <ProductFormModal
        open={prodModal}
        product={prodEdit}
        onClose={() => {
          setProdModal(false);
          setProdEdit(null);
        }}
        onOpenExisting={(code) => {
          setSearch(code);
          setTab('products');
        }}
      />

      <GiveDiscountModal order={discountOrder} onClose={() => setDiscountOrder(null)} />
      <PaymentProofsModal
        order={proofOrder}
        onClose={() => setProofOrder(null)}
        onRecordPayment={() => {
          const o = proofOrder!;
          setProofOrder(null);
          setPayOrder(o);
          setPayAmt(String(Math.max(0, Number((o.grandTotal - o.paidAmount).toFixed(2)))));
        }}
      />
      <DiscountRulesModal open={rulesOpen} onClose={() => setRulesOpen(false)} info={discountPolicyQ.data} />

      {/* New Order Modal */}
      <Modal open={orderModal} onClose={() => setOrderModal(false)} title="Create Sales Order & Auto-Invoice">
        <div className="space-y-3 text-xs">
          <input value={ordCustName} onChange={(e) => setOrdCustName(e.target.value)} placeholder="Customer name *" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <input value={ordCustPhone} onChange={(e) => setOrdCustPhone(e.target.value)} placeholder="Customer phone" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <select value={ordChannel} onChange={(e) => setOrdChannel(e.target.value as typeof ordChannel)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
            <option value="POS">Physical Shop / POS</option>
            <option value="FACEBOOK">Facebook</option>
            <option value="INSTAGRAM">Instagram</option>
            <option value="MANUAL">Manual Entry</option>
          </select>
          <select value={ordProdId} onChange={(e) => setOrdProdId(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
            <option value="">Select product…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name} — ${p.sellingPrice.toFixed(2)} ({p.stockQty} left)</option>)}
          </select>
          <input type="number" min={1} value={ordQty} onChange={(e) => setOrdQty(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" placeholder="Quantity" />
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setOrderModal(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={!ordProdId || createOrderMut.isPending} onClick={() => createOrderMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">Confirm &amp; Issue Invoice</button>
          </div>
        </div>
      </Modal>

      {/* QR Code Modal */}
      <Modal open={Boolean(qrModal)} onClose={() => setQrModal(null)} title={qrModal ? `Public Order QR — ${qrModal.name}` : ''}>
        {qrModal && (
          <div className="flex flex-col items-center gap-3 text-center text-xs">
            <img src={qrModal.dataUrl} alt="Product QR" className="h-56 w-56 rounded-2xl border border-outline-variant/20 p-2" />
            <div className="w-full break-all rounded-xl bg-surface-container-low p-2.5 font-code-mono text-[11px] text-primary">{qrModal.url}</div>
            <button type="button" onClick={() => (void navigator.clipboard.writeText(qrModal.url), toast.success('Order link copied!'))} className="h-9 rounded-full bg-primary px-5 font-bold text-white">
              Copy Public Order Link
            </button>
          </div>
        )}
      </Modal>

      <MakeInvoiceModal order={invoiceOrder} onClose={() => setInvoiceOrder(null)} onDone={invalidate} />

      {/* Record Payment Modal */}
      <Modal open={Boolean(payOrder)} onClose={() => setPayOrder(null)} title="Record Customer Payment">
        {payOrder && (
          <div className="space-y-3 text-xs">
            <p className="text-outline">Balance for <strong>{payOrder.orderNumber}</strong>: <strong>${(payOrder.grandTotal - payOrder.paidAmount).toFixed(2)}</strong></p>
            <input type="number" step="any" value={payAmt} onChange={(e) => setPayAmt(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as typeof payMethod)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
              <option value="KHQR">Bakong KHQR</option>
              <option value="CASH">Cash</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="CARD">Card</option>
            </select>
            <label className="block space-y-1">
              <span className="font-bold">Into account</span>
              <MoneyAccountSelect method={payMethod} value={payAccount} onChange={setPayAccount} />
            </label>
            <input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="Payment reference" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayOrder(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button type="button" disabled={recordPayMut.isPending} onClick={() => recordPayMut.mutate()} className="h-9 rounded-full bg-emerald-600 px-5 font-bold text-white">Verify &amp; Issue Receipt</button>
            </div>
          </div>
        )}
      </Modal>
    </UserShell>
  );
}
