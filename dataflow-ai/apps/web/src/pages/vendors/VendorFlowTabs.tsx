import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { MoneyAccountSelect } from '@/components/commerce/MoneyAccountSelect';
import { useTaxMode } from '@/components/commerce/VatChoice';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';

/**
 * QuickBooks-style vendor screens: Vendor Center, Bill Tracker, Enter Bills (+ Write Checks), Receive Items and
 * Enter Bill, Receive Items, Enter Bill for Received Items, Pay Bills and the A/P reports.
 */

const money = (n: number) => `$${(Math.round((n || 0) * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const r2 = (n: number) => Math.round(n * 100) / 100;
const inputCls = 'h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-[13px] text-slate-900 focus:border-amber-500 focus:outline-none';
const labelCls = 'mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500';
const btnPrimary = 'inline-flex h-10 items-center gap-1.5 rounded-xl bg-amber-500 px-4 text-sm font-bold text-white shadow-sm hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-50';
const btnGhost = 'inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-[13px] font-semibold text-slate-700 hover:bg-slate-50';
const panel = 'rounded-2xl border border-slate-200 bg-white shadow-2xs';

const todayYmd = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (ymd: string, days: number) => {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const dateOnly = (d: string | null | undefined) => (d ? String(d).slice(0, 10) : '—');
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

/* ───────────────────────── shared data ───────────────────────── */

interface VendorLite {
  id: string;
  vendorCode: string;
  companyName: string;
  phone: string | null;
  paymentTermsDays: number;
  status: string;
  defaultExpenseAccountCode?: string | null;
  taxId?: string | null;
}
function useVendors() {
  const company = useActiveCompany();
  return useQuery({
    queryKey: ['procurement', 'vendors', '', company?.id],
    queryFn: () => api<{ items: VendorLite[] }>('/procurement/vendors'),
    enabled: Boolean(company?.id),
    staleTime: 30_000,
  });
}

interface AccountLite {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  accountType: string;
  subType: string;
  parentId?: string | null;
  isActive?: boolean;
}
/** Accounts a bill line can post to: expenses and non-money assets, without heading accounts. */
export function useBillAccounts() {
  const company = useActiveCompany();
  return useQuery({
    queryKey: ['accounting', 'accounts', company?.id],
    queryFn: () => api<{ items: AccountLite[] }>('/accounting/accounts'),
    enabled: Boolean(company?.id),
    staleTime: 60_000,
    select: (d) => {
      const parents = new Set(d.items.map((a) => a.parentId).filter(Boolean));
      return d.items.filter(
        (a) => a.isActive !== false && !parents.has(a.id) && (a.accountType === 'EXPENSE' || (a.accountType === 'ASSET' && !['CASH', 'BANK', 'AR'].includes(a.subType))),
      );
    },
  });
}

function useWarehouses() {
  const company = useActiveCompany();
  return useQuery({
    queryKey: ['stock', 'warehouses', company?.id, 'vendor'],
    queryFn: () => api<{ items: { id: string; name: string; type: string; isActive: boolean }[] }>('/commerce/warehouses'),
    enabled: Boolean(company?.id),
    staleTime: 60_000,
    select: (d) => d.items.filter((w) => w.isActive && w.type !== 'TRANSIT' && w.type !== 'DAMAGED'),
  });
}

interface PoLine {
  id: string;
  productId: string | null;
  sku: string | null;
  description: string;
  orderedQty: number;
  receivedQty: number;
  billedQty: number;
  unitPrice: number;
}
interface PoRow {
  id: string;
  poNumber: string;
  vendorId: string | null;
  vendorName: string;
  warehouseId: string | null;
  status: string;
  taxRatePct?: number;
  expectedDate: string | null;
  totalAmount: number;
  lines: PoLine[];
}
function useOpenPos(vendorId?: string) {
  const company = useActiveCompany();
  return useQuery({
    queryKey: ['procurement', 'purchase-orders', 'open', vendorId ?? '', company?.id],
    queryFn: () => api<{ items: PoRow[] }>('/procurement/purchase-orders', { query: vendorId ? { vendorId } : {} }),
    enabled: Boolean(company?.id),
    select: (d) => d.items.filter((p) => ['APPROVED', 'SENT', 'PARTIAL_RECEIVED'].includes(p.status)),
  });
}

interface ProductLite {
  id: string;
  name: string;
  sku: string;
  shortCode?: string | null;
  purchaseCost: number | null;
  trackInventory?: boolean;
}
function ProductPicker({ onPick }: { onPick: (p: ProductLite) => void }) {
  const { t } = useI18n();
  const company = useActiveCompany();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const res = useQuery({
    queryKey: ['commerce', 'products', 'vendor-pick', q.trim(), company?.id],
    queryFn: () => api<{ items: ProductLite[] }>('/commerce/products', { query: { q: q.trim() } }),
    enabled: Boolean(company?.id) && open && q.trim().length > 0,
  });
  return (
    <div className="relative">
      <div className="relative">
        <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[17px] text-slate-400" />
        <input
          className={cx(inputCls, 'pl-8')}
          placeholder={t('Add item: name, code, SKU or barcode…', 'បន្ថែមទំនិញ៖ ឈ្មោះ កូដ SKU ឬបាកូដ…')}
          value={q}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {open && q.trim() && (
        <div className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-slate-200 bg-white shadow-lg">
          {(res.data?.items ?? []).slice(0, 20).map((p) => (
            <button
              key={p.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onPick(p);
                setQ('');
              }}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] hover:bg-amber-50"
            >
              <span className="min-w-0 truncate">
                {p.shortCode && <span className="mr-1.5 rounded bg-slate-800 px-1 font-code-mono text-[10px] font-bold text-white">{p.shortCode}</span>}
                {p.name} <span className="text-slate-400">· {p.sku}</span>
              </span>
              <span className="shrink-0 font-code-mono text-[12px] text-slate-500">{p.purchaseCost != null ? money(p.purchaseCost) : '—'}</span>
            </button>
          ))}
          {res.isFetching && <div className="px-3 py-2 text-[12px] text-slate-400">{t('Searching…', 'កំពុងស្វែងរក…')}</div>}
          {!res.isFetching && (res.data?.items ?? []).length === 0 && <div className="px-3 py-2 text-[12px] text-slate-400">{t('No product found', 'រកមិនឃើញ')}</div>}
        </div>
      )}
    </div>
  );
}

export function AccountSelect({ value, onChange, accounts, placeholder }: { value: string; onChange: (code: string) => void; accounts: AccountLite[]; placeholder?: string }) {
  const { km } = useI18n();
  const expense = accounts.filter((a) => a.accountType === 'EXPENSE');
  const assets = accounts.filter((a) => a.accountType === 'ASSET');
  return (
    <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder ?? '—'}</option>
      {expense.length > 0 && (
        <optgroup label={km ? 'ចំណាយ' : 'Expenses'}>
          {expense.map((a) => (
            <option key={a.id} value={a.code}>
              {a.code} · {km && a.nameKm ? a.nameKm : a.name}
            </option>
          ))}
        </optgroup>
      )}
      {assets.length > 0 && (
        <optgroup label={km ? 'ទ្រព្យសកម្ម' : 'Assets'}>
          {assets.map((a) => (
            <option key={a.id} value={a.code}>
              {a.code} · {km && a.nameKm ? a.nameKm : a.name}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

const PAY_METHODS = [
  { v: 'BANK_TRANSFER', en: 'Bank transfer', km: 'ផ្ទេរតាមធនាគារ' },
  { v: 'KHQR', en: 'KHQR', km: 'KHQR' },
  { v: 'CASH', en: 'Cash', km: 'សាច់ប្រាក់' },
  { v: 'CHECK', en: 'Cheque', km: 'មូលប្បទានបត្រ' },
] as const;

function invalidateVendorWork(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: ['procurement'] });
  void qc.invalidateQueries({ queryKey: ['accounting'] });
  void qc.invalidateQueries({ queryKey: ['me', 'nav-counts'] });
  void qc.invalidateQueries({ queryKey: ['commerce', 'products'] });
  void qc.invalidateQueries({ queryKey: ['stock'] });
}

function StepHint({ steps }: { steps: { en: string; km: string }[] }) {
  const { km } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-slate-500">
      {steps.map((s, i) => (
        <span key={i} className="inline-flex items-center gap-1.5">
          {i > 0 && <Icon name="chevron_right" className="text-[16px] text-slate-300" />}
          <span className={cx('rounded-full px-2 py-0.5 font-semibold', i === steps.length - 1 ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600')}>{km ? s.km : s.en}</span>
        </span>
      ))}
    </div>
  );
}

/* ───────────────────────── Bill Tracker ───────────────────────── */

interface TrackerData {
  summary: Record<'purchaseOrders' | 'receivedNotBilled' | 'unpaid' | 'dueThisWeek' | 'overdue' | 'paid30', { count: number; amount: number }> & { toApprove: { count: number } };
  purchaseOrders: { id: string; poNumber: string; vendorName: string; status: string; orderDate: string; expectedDate: string | null; totalAmount: number; openValue: number; late: boolean }[];
  receivedNotBilled: UnbilledReceipt[];
  unpaid: TrackerBill[];
  overdue: TrackerBill[];
  drafts: { id: string; billNumber: string; supplierName: string; totalAmount: number; billDate: string; createdByName: string | null }[];
  paid: { id: string; billNumber: string; supplierName: string; totalAmount: number; paidAt: string }[];
}
interface TrackerBill {
  id: string;
  billNumber: string;
  vendorInvoiceRef: string | null;
  supplierName: string;
  billDate: string;
  dueDate: string | null;
  status: string;
  totalAmount: number;
  open: number;
  daysOverdue: number;
  dueInDays: number;
}

type TrackerView = 'orders' | 'received' | 'unpaid' | 'overdue' | 'drafts' | 'paid';

export function BillTrackerTab() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const navigate = useNavigate();
  const [view, setView] = useState<TrackerView>('overdue');
  const q = useQuery({
    queryKey: ['procurement', 'bill-tracker', company?.id],
    queryFn: () => api<TrackerData>('/procurement/bill-tracker'),
    enabled: Boolean(company?.id),
    refetchInterval: 60_000,
  });
  if (q.isLoading) return <Skeleton className="h-72 w-full" />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data!;
  const s = d.summary;
  const tiles: { key: TrackerView; en: string; km: string; count: number; amount?: number; icon: string; tone: string }[] = [
    { key: 'orders', en: 'Purchase orders', km: 'ប័ណ្ណបញ្ជាទិញ', count: s.purchaseOrders.count, amount: s.purchaseOrders.amount, icon: 'shopping_bag', tone: 'bg-indigo-50 text-indigo-700' },
    { key: 'received', en: 'Received, not billed', km: 'ទទួលហើយ មិនទាន់មានវិក្កយបត្រ', count: s.receivedNotBilled.count, amount: s.receivedNotBilled.amount, icon: 'move_to_inbox', tone: 'bg-sky-50 text-sky-700' },
    { key: 'unpaid', en: 'Open bills', km: 'វិក្កយបត្រមិនទាន់បង់', count: s.unpaid.count, amount: s.unpaid.amount, icon: 'receipt_long', tone: 'bg-amber-50 text-amber-700' },
    { key: 'overdue', en: 'Overdue', km: 'ហួសកំណត់', count: s.overdue.count, amount: s.overdue.amount, icon: 'warning', tone: 'bg-rose-50 text-rose-700' },
    { key: 'drafts', en: 'Waiting approval', km: 'រង់ចាំអនុម័ត', count: d.drafts.length, icon: 'pending_actions', tone: 'bg-violet-50 text-violet-700' },
    { key: 'paid', en: 'Paid (30 days)', km: 'បានបង់ (៣០ថ្ងៃ)', count: s.paid30.count, amount: s.paid30.amount, icon: 'task_alt', tone: 'bg-emerald-50 text-emerald-700' },
  ];

  return (
    <div className="space-y-4">
      <div className={cx(panel, 'flex flex-wrap items-center justify-between gap-3 px-5 py-4')}>
        <div>
          <h2 className="text-[16px] font-bold text-slate-900">{t('Bill Tracker', 'តាមដានវិក្កយបត្រទិញ')}</h2>
          <StepHint
            steps={[
              { en: 'Purchase order', km: 'បញ្ជាទិញ' },
              { en: 'Received', km: 'ទទួលទំនិញ' },
              { en: 'Bill', km: 'វិក្កយបត្រ' },
              { en: 'Paid', km: 'បានបង់' },
            ]}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/app/vendors/enter-bill" className={btnGhost}>
            <Icon name="receipt_long" className="text-[17px]" /> {t('Enter bill', 'បញ្ចូលវិក្កយបត្រ')}
          </Link>
          <Link to="/app/vendors/pay-bills" className={btnPrimary}>
            <Icon name="payments" className="text-[18px]" /> {t('Pay bills', 'បង់វិក្កយបត្រ')}
            {s.dueThisWeek.count + s.overdue.count > 0 && <span className="rounded-full bg-white/25 px-1.5 text-[11px]">{s.dueThisWeek.count + s.overdue.count}</span>}
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {tiles.map((x) => (
          <button
            key={x.key}
            type="button"
            onClick={() => setView(x.key)}
            className={cx(panel, 'p-3.5 text-left transition hover:border-amber-300', view === x.key && 'ring-2 ring-amber-400')}
          >
            <div className="flex items-center justify-between">
              <span className={cx('flex h-8 w-8 items-center justify-center rounded-lg', x.tone)}>
                <Icon name={x.icon} className="text-[18px]" />
              </span>
              <span className="font-code-mono text-[18px] font-bold text-slate-900">{x.count}</span>
            </div>
            <div className="mt-2 text-[12px] font-semibold text-slate-600">{km ? x.km : x.en}</div>
            {x.amount != null && <div className="font-code-mono text-[13px] font-bold text-slate-900">{money(x.amount)}</div>}
          </button>
        ))}
      </div>

      <div className={cx(panel, 'overflow-hidden')}>
        {view === 'orders' &&
          (d.purchaseOrders.length === 0 ? (
            <EmptyState icon="shopping_bag" title={t('No open purchase orders', 'គ្មានប័ណ្ណបញ្ជាទិញបើក')} action={<Link to="/app/vendors/orders" className={btnGhost}>{t('Create purchase order', 'បង្កើត PO')}</Link>} />
          ) : (
            <Table
              head={[t('PO', 'PO'), t('Vendor', 'អ្នកផ្គត់ផ្គង់'), t('Status', 'ស្ថានភាព'), t('Expected', 'រំពឹងទទួល'), t('Still to receive', 'នៅសល់ត្រូវទទួល'), '']}
              rows={d.purchaseOrders.map((p) => [
                <span className="font-code-mono font-semibold">{p.poNumber}</span>,
                p.vendorName,
                <StatusPill status={p.status} />,
                <span className={cx(p.late && 'font-bold text-rose-600')}>{dateOnly(p.expectedDate)}</span>,
                <span className="font-code-mono">{money(p.openValue)}</span>,
                p.status === 'PENDING_APPROVAL' ? (
                  <Link to="/app/vendors/orders" className="text-[12px] font-bold text-violet-700 hover:underline">{t('Approve', 'អនុម័ត')}</Link>
                ) : (
                  <span className="flex justify-end gap-2">
                    <button type="button" className="text-[12px] font-bold text-sky-700 hover:underline" onClick={() => navigate(`/app/vendors/receive?po=${p.id}`)}>{t('Receive', 'ទទួល')}</button>
                    <button type="button" className="text-[12px] font-bold text-amber-700 hover:underline" onClick={() => navigate(`/app/vendors/receive-bill?po=${p.id}`)}>{t('Receive + bill', 'ទទួល + វិក្កយបត្រ')}</button>
                  </span>
                ),
              ])}
            />
          ))}
        {view === 'received' &&
          (d.receivedNotBilled.length === 0 ? (
            <EmptyState icon="move_to_inbox" title={t('Every received item has its bill', 'ទំនិញទទួលទាំងអស់មានវិក្កយបត្ររួច')} />
          ) : (
            <Table
              head={[t('Receipt', 'ប័ណ្ណទទួល'), t('Vendor', 'អ្នកផ្គត់ផ្គង់'), 'PO', t('Received', 'ថ្ងៃទទួល'), t('Value', 'តម្លៃ'), '']}
              rows={d.receivedNotBilled.map((r) => [
                <span className="font-code-mono font-semibold">{r.receiptNumber}</span>,
                r.supplierName ?? '—',
                r.purchaseOrderRef ?? '—',
                dateOnly(r.receivedAt),
                <span className="font-code-mono">{money(r.value)}</span>,
                <button type="button" className="text-[12px] font-bold text-amber-700 hover:underline" onClick={() => navigate(`/app/vendors/bill-received?receipt=${r.id}`)}>{t('Enter bill', 'បញ្ចូលវិក្កយបត្រ')}</button>,
              ])}
            />
          ))}
        {(view === 'unpaid' || view === 'overdue') &&
          ((view === 'unpaid' ? d.unpaid : d.overdue).length === 0 ? (
            <EmptyState icon="task_alt" title={view === 'overdue' ? t('Nothing overdue', 'គ្មានហួសកំណត់') : t('No open bills', 'គ្មានវិក្កយបត្រមិនទាន់បង់')} />
          ) : (
            <Table
              head={[t('Bill', 'វិក្កយបត្រ'), t('Vendor', 'អ្នកផ្គត់ផ្គង់'), t('Vendor ref', 'លេខវិក្កយបត្រ'), t('Due', 'ថ្ងៃកំណត់'), t('Open', 'នៅជំពាក់'), '']}
              rows={(view === 'unpaid' ? d.unpaid : d.overdue).map((b) => [
                <span className="font-code-mono font-semibold">{b.billNumber}</span>,
                b.supplierName,
                b.vendorInvoiceRef ?? '—',
                <span className={cx(b.daysOverdue > 0 ? 'font-bold text-rose-600' : b.dueInDays <= 7 ? 'font-semibold text-amber-700' : '')}>
                  {dateOnly(b.dueDate)}
                  {b.daysOverdue > 0 ? ` · ${b.daysOverdue}${t('d late', 'ថ្ងៃ ហួស')}` : b.dueInDays <= 7 ? ` · ${t('in', 'ក្នុង')} ${b.dueInDays}${t('d', 'ថ្ងៃ')}` : ''}
                </span>,
                <span className="font-code-mono font-semibold">{money(b.open)}</span>,
                <button type="button" className="text-[12px] font-bold text-amber-700 hover:underline" onClick={() => navigate(`/app/vendors/pay-bills?bill=${b.id}`)}>{t('Pay', 'បង់')}</button>,
              ])}
            />
          ))}
        {view === 'drafts' &&
          (d.drafts.length === 0 ? (
            <EmptyState icon="pending_actions" title={t('No bill is waiting for approval', 'គ្មានវិក្កយបត្ររង់ចាំអនុម័ត')} />
          ) : (
            <Table
              head={[t('Bill', 'វិក្កយបត្រ'), t('Vendor', 'អ្នកផ្គត់ផ្គង់'), t('Date', 'កាលបរិច្ឆេទ'), t('By', 'ដោយ'), t('Amount', 'ចំនួន'), '']}
              rows={d.drafts.map((b) => [
                <span className="font-code-mono font-semibold">{b.billNumber}</span>,
                b.supplierName,
                dateOnly(b.billDate),
                b.createdByName ?? '—',
                <span className="font-code-mono">{money(b.totalAmount)}</span>,
                <Link to="/app/accounting/ap" className="text-[12px] font-bold text-violet-700 hover:underline">{t('Review', 'ពិនិត្យ')}</Link>,
              ])}
            />
          ))}
        {view === 'paid' &&
          (d.paid.length === 0 ? (
            <EmptyState icon="task_alt" title={t('No bill paid in the last 30 days', 'គ្មានវិក្កយបត្របានបង់ក្នុង ៣០ថ្ងៃ')} />
          ) : (
            <Table
              head={[t('Bill', 'វិក្កយបត្រ'), t('Vendor', 'អ្នកផ្គត់ផ្គង់'), t('Paid on', 'ថ្ងៃបង់'), t('Amount', 'ចំនួន')]}
              rows={d.paid.map((b) => [<span className="font-code-mono font-semibold">{b.billNumber}</span>, b.supplierName, dateOnly(b.paidAt), <span className="font-code-mono">{money(b.totalAmount)}</span>])}
            />
          ))}
      </div>
    </div>
  );
}

function Table({ head, rows, foot }: { head: React.ReactNode[]; rows: React.ReactNode[][]; foot?: React.ReactNode[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
          <tr>
            {head.map((h, i) => (
              <th key={i} className={cx('px-3 py-2 font-bold', i === head.length - 1 && head.length > 2 ? 'text-right' : 'text-left')}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r, i) => (
            <tr key={i} className="hover:bg-slate-50/60">
              {r.map((c, j) => (
                <td key={j} className={cx('px-3 py-2 align-middle text-slate-700', j === r.length - 1 && r.length > 2 && 'text-right')}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {foot && (
          <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold text-slate-900">
            <tr>
              {foot.map((c, j) => (
                <td key={j} className={cx('px-3 py-2', j === foot.length - 1 && foot.length > 2 && 'text-right')}>
                  {c}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const tone: Record<string, string> = {
    PENDING_APPROVAL: 'bg-violet-50 text-violet-700',
    APPROVED: 'bg-blue-50 text-blue-700',
    SENT: 'bg-indigo-50 text-indigo-700',
    PARTIAL_RECEIVED: 'bg-sky-50 text-sky-700',
    RECEIVED: 'bg-emerald-50 text-emerald-700',
    PARTIAL: 'bg-amber-50 text-amber-700',
    PAID: 'bg-emerald-50 text-emerald-700',
    DRAFT: 'bg-slate-100 text-slate-600',
    NOT_BILLED: 'bg-sky-50 text-sky-700',
    BILLED: 'bg-emerald-50 text-emerald-700',
    COMPLETED: 'bg-emerald-50 text-emerald-700',
    VOIDED: 'bg-slate-100 text-slate-400 line-through',
  };
  return <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-bold', tone[status] ?? 'bg-slate-100 text-slate-600')}>{status.replace(/_/g, ' ').toLowerCase()}</span>;
}

/* ───────────────────────── Vendor Center ───────────────────────── */

interface CenterRow {
  id: string;
  vendorCode: string;
  companyName: string;
  phone: string | null;
  status: string;
  paymentTermsDays: number;
  balance: number;
  overdue: number;
  openBills: number;
  bills: number;
  lastBillDate: string | null;
  lastPaymentDate: string | null;
}
type Buckets = Record<'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90plus', number>;
const BUCKET_LABELS: { key: keyof Buckets; en: string; km: string }[] = [
  { key: 'current', en: 'Current', km: 'មិនទាន់ដល់' },
  { key: 'd1_30', en: '1–30', km: '១–៣០' },
  { key: 'd31_60', en: '31–60', km: '៣១–៦០' },
  { key: 'd61_90', en: '61–90', km: '៦១–៩០' },
  { key: 'd90plus', en: '> 90', km: '> ៩០' },
];

export function VendorCenterTab() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [txType, setTxType] = useState<string>('');
  const accountsQ = useBillAccounts();

  const listQ = useQuery({
    queryKey: ['procurement', 'vendor-center', search.trim(), company?.id],
    queryFn: () => api<{ vendors: CenterRow[]; unlinked: { name: string; balance: number; openBills: number }[]; totals: { balance: number; overdue: number } }>('/procurement/vendor-center', { query: { q: search.trim() || undefined } }),
    enabled: Boolean(company?.id),
  });
  const vendors = listQ.data?.vendors ?? [];
  useEffect(() => {
    if (!selected && vendors[0]) setSelected(vendors[0].id);
  }, [vendors, selected]);

  const detailQ = useQuery({
    queryKey: ['procurement', 'vendor-tx', selected, company?.id],
    queryFn: () =>
      api<{
        vendor: VendorLite & { contactPerson: string | null; email: string | null; address: string | null; bankName: string | null; bankAccountNumber: string | null; defaultCategory: string };
        balance: number;
        overdue: number;
        advances: number;
        buckets: Buckets;
        openBills: { id: string; billNumber: string; vendorInvoiceRef: string | null; dueDate: string | null; open: number; daysOverdue: number }[];
        transactions: { id: string; type: string; number: string; date: string; status: string; amount: number; open?: number; memo?: string | null }[];
      }>(`/procurement/vendors/${selected}/transactions`),
    enabled: Boolean(selected),
  });

  const saveVendor = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api(`/procurement/vendors/${selected}`, { method: 'PATCH', body: patch }),
    onSuccess: () => {
      toast.success(t('Vendor saved', 'បានរក្សាទុក'));
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const det = detailQ.data;
  const txs = (det?.transactions ?? []).filter((x) => !txType || x.type === txType);
  const TX_TYPES = [
    { v: '', en: 'All', km: 'ទាំងអស់' },
    { v: 'PO', en: 'Purchase orders', km: 'បញ្ជាទិញ' },
    { v: 'RECEIPT', en: 'Item receipts', km: 'ទទួលទំនិញ' },
    { v: 'BILL', en: 'Bills', km: 'វិក្កយបត្រ' },
    { v: 'PAYMENT', en: 'Payments', km: 'ការបង់' },
    { v: 'RETURN', en: 'Returns', km: 'ប្រគល់' },
  ];

  return (
    <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
      <div className={cx(panel, 'flex max-h-[78vh] flex-col overflow-hidden')}>
        <div className="space-y-2 border-b border-slate-100 p-3">
          <input className={inputCls} placeholder={t('Search vendor, code or phone…', 'ស្វែងរកអ្នកផ្គត់ផ្គង់…')} value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="flex justify-between text-[12px] text-slate-500">
            <span>{t('We owe', 'យើងជំពាក់')}: <b className="font-code-mono text-slate-900">{money(listQ.data?.totals.balance ?? 0)}</b></span>
            <span>{t('Overdue', 'ហួស')}: <b className="font-code-mono text-rose-600">{money(listQ.data?.totals.overdue ?? 0)}</b></span>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {listQ.isLoading && <Skeleton className="m-3 h-40" />}
          {vendors.map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => setSelected(v.id)}
              className={cx('flex w-full items-center justify-between gap-2 border-b border-slate-50 px-3 py-2.5 text-left hover:bg-amber-50/60', selected === v.id && 'bg-amber-50')}
            >
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-semibold text-slate-900">{v.companyName}</span>
                <span className="block text-[11px] text-slate-500">
                  {v.vendorCode} · {t('Net', 'Net')} {v.paymentTermsDays}
                  {v.status !== 'ACTIVE' && <span className="ml-1 font-bold text-rose-600">{v.status.toLowerCase()}</span>}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block font-code-mono text-[13px] font-bold text-slate-900">{money(v.balance)}</span>
                {v.overdue > 0 && <span className="block font-code-mono text-[11px] font-bold text-rose-600">{money(v.overdue)} {t('late', 'ហួស')}</span>}
              </span>
            </button>
          ))}
          {(listQ.data?.unlinked ?? []).length > 0 && (
            <div className="border-t border-slate-100 p-3 text-[11px] text-slate-500">
              <div className="mb-1 font-bold uppercase tracking-wide">{t('Bills typed with a name only', 'វិក្កយបត្រមានតែឈ្មោះ')}</div>
              {listQ.data!.unlinked.map((u) => (
                <div key={u.name} className="flex justify-between py-0.5">
                  <span className="truncate">{u.name}</span>
                  <span className="font-code-mono">{money(u.balance)}</span>
                </div>
              ))}
            </div>
          )}
          {!listQ.isLoading && vendors.length === 0 && <EmptyState icon="storefront" title={t('No vendors yet', 'មិនទាន់មានអ្នកផ្គត់ផ្គង់')} />}
        </div>
      </div>

      <div className="space-y-4">
        {!selected ? (
          <div className={panel}>
            <EmptyState icon="storefront" title={t('Choose a vendor', 'ជ្រើសរើសអ្នកផ្គត់ផ្គង់')} />
          </div>
        ) : detailQ.isLoading || !det ? (
          <Skeleton className="h-80 w-full" />
        ) : (
          <>
            <div className={cx(panel, 'p-5')}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-[18px] font-bold text-slate-900">{det.vendor.companyName}</h2>
                  <p className="text-[12px] text-slate-500">
                    {det.vendor.vendorCode}
                    {det.vendor.contactPerson ? ` · ${det.vendor.contactPerson}` : ''}
                    {det.vendor.phone ? ` · ${det.vendor.phone}` : ''}
                    {det.vendor.email ? ` · ${det.vendor.email}` : ''}
                    {det.vendor.taxId ? ` · VATTIN ${det.vendor.taxId}` : ''}
                  </p>
                  {det.vendor.address && <p className="text-[12px] text-slate-500">{det.vendor.address}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btnGhost} onClick={() => navigate(`/app/vendors/enter-bill?vendor=${det.vendor.id}`)}>
                    <Icon name="receipt_long" className="text-[17px]" /> {t('Enter bill', 'បញ្ចូលវិក្កយបត្រ')}
                  </button>
                  <button type="button" className={btnGhost} onClick={() => navigate(`/app/vendors/orders`)}>
                    <Icon name="shopping_bag" className="text-[17px]" /> {t('Purchase order', 'បញ្ជាទិញ')}
                  </button>
                  <button type="button" className={btnPrimary} disabled={det.balance <= 0} onClick={() => navigate(`/app/vendors/pay-bills?vendor=${det.vendor.id}`)}>
                    <Icon name="payments" className="text-[18px]" /> {t('Pay bills', 'បង់វិក្កយបត្រ')}
                  </button>
                </div>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-[11px] font-bold uppercase text-slate-500">{t('Open balance', 'សមតុល្យជំពាក់')}</div>
                  <div className="font-code-mono text-[20px] font-bold text-slate-900">{money(det.balance)}</div>
                  {det.advances > 0 && <div className="text-[11px] text-emerald-700">{t('after paid ahead', 'ក្រោយប្រាក់បង់មុន')} {money(det.advances)}</div>}
                </div>
                <div className="rounded-xl bg-rose-50 p-3">
                  <div className="text-[11px] font-bold uppercase text-rose-600">{t('Overdue', 'ហួសកំណត់')}</div>
                  <div className="font-code-mono text-[20px] font-bold text-rose-700">{money(det.overdue)}</div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="mb-1 text-[11px] font-bold uppercase text-slate-500">{t('Ageing (days past due)', 'អាយុបំណុល (ថ្ងៃហួស)')}</div>
                  <div className="grid grid-cols-5 gap-1 text-center">
                    {BUCKET_LABELS.map((b) => (
                      <div key={b.key}>
                        <div className="text-[10px] text-slate-500">{km ? b.km : b.en}</div>
                        <div className={cx('font-code-mono text-[11px] font-bold', b.key !== 'current' && det.buckets[b.key] > 0 ? 'text-rose-600' : 'text-slate-800')}>{Math.round(det.buckets[b.key])}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <label>
                  <span className={labelCls}>{t('Terms (days)', 'លក្ខខណ្ឌបង់ (ថ្ងៃ)')}</span>
                  <select className={inputCls} value={det.vendor.paymentTermsDays} onChange={(e) => saveVendor.mutate({ paymentTermsDays: Number(e.target.value) })}>
                    {[...new Set([0, 7, 15, 30, 45, 60, 90, det.vendor.paymentTermsDays])].sort((a, b) => a - b).map((d) => (
                      <option key={d} value={d}>
                        {d === 0 ? t('Due on receipt', 'បង់ភ្លាម') : `Net ${d}`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="sm:col-span-2">
                  <span className={labelCls}>{t('Default expense account', 'គណនីចំណាយលំនាំដើម')}</span>
                  <AccountSelect
                    accounts={accountsQ.data ?? []}
                    value={det.vendor.defaultExpenseAccountCode ?? ''}
                    placeholder={t('— general expenses —', '— ចំណាយទូទៅ —')}
                    onChange={(code) => saveVendor.mutate({ defaultExpenseAccountCode: code || null })}
                  />
                </label>
              </div>
            </div>

            <div className={cx(panel, 'overflow-hidden')}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                <h3 className="text-[14px] font-bold text-slate-900">{t('Transactions', 'ប្រតិបត្តិការ')}</h3>
                <div className="flex flex-wrap gap-1">
                  {TX_TYPES.map((x) => (
                    <button
                      key={x.v}
                      type="button"
                      onClick={() => setTxType(x.v)}
                      className={cx('rounded-lg px-2.5 py-1 text-[12px] font-semibold', txType === x.v ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}
                    >
                      {km ? x.km : x.en}
                    </button>
                  ))}
                </div>
              </div>
              {txs.length === 0 ? (
                <EmptyState icon="history" title={t('No transactions yet', 'មិនទាន់មានប្រតិបត្តិការ')} />
              ) : (
                <Table
                  head={[t('Type', 'ប្រភេទ'), t('Number', 'លេខ'), t('Date', 'កាលបរិច្ឆេទ'), t('Memo', 'កំណត់ចំណាំ'), t('Status', 'ស្ថានភាព'), t('Amount', 'ចំនួន')]}
                  rows={txs.map((x) => [
                    <span className="text-[11px] font-bold uppercase text-slate-500">{x.type === 'RECEIPT' ? t('Item receipt', 'ទទួលទំនិញ') : x.type}</span>,
                    <span className="font-code-mono font-semibold">{x.number}</span>,
                    dateOnly(x.date),
                    x.memo ?? '',
                    <StatusPill status={x.status} />,
                    <span className="font-code-mono">
                      {money(x.amount)}
                      {x.open != null && x.open > 0.009 && x.open < x.amount - 0.009 && <span className="block text-[11px] text-amber-700">{t('open', 'នៅសល់')} {money(x.open)}</span>}
                    </span>,
                  ])}
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── Enter Bills · Write Checks · Receive Items and Enter Bill ───────────────────────── */

interface ExpenseRow {
  key: string;
  accountCode: string;
  description: string;
  amount: string;
}
interface ItemRow {
  key: string;
  poLineId: string | null;
  productId: string;
  name: string;
  quantity: string;
  unitPrice: string;
  /** PO price, to show a price change */
  poPrice?: number;
  maxQty?: number;
}

export function EnterBillTab({ fromPo }: { fromPo?: boolean }) {
  const { km, t } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const vendorsQ = useVendors();
  const accountsQ = useBillAccounts();
  const warehousesQ = useWarehouses();
  const taxQ = useTaxMode();
  const noVat = taxQ.data?.mode === 'NO_VAT';

  const [vendorId, setVendorId] = useState(params.get('vendor') ?? '');
  const [poId, setPoId] = useState(params.get('po') ?? '');
  const [ref, setRef] = useState('');
  const [billDate, setBillDate] = useState(todayYmd());
  const [dueDate, setDueDate] = useState('');
  const [dueTouched, setDueTouched] = useState(false);
  const [vat, setVat] = useState('0');
  const [notes, setNotes] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [section, setSection] = useState<'expenses' | 'items'>(fromPo ? 'items' : 'expenses');
  const [expenses, setExpenses] = useState<ExpenseRow[]>([{ key: newKey(), accountCode: '', description: '', amount: '' }]);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [paidNow, setPaidNow] = useState(params.get('paid') === '1');
  const [method, setMethod] = useState<string>('BANK_TRANSFER');
  const [moneyCode, setMoneyCode] = useState('');
  const [payRef, setPayRef] = useState('');
  const keyRef = useRef(newKey());

  useEffect(() => setPaidNow(params.get('paid') === '1'), [params]);

  const vendor = (vendorsQ.data?.items ?? []).find((v) => v.id === vendorId);
  const posQ = useOpenPos(vendorId || undefined);
  const po = (posQ.data ?? []).find((p) => p.id === poId);

  // Due date follows the vendor's terms until changed by hand
  useEffect(() => {
    if (!dueTouched) setDueDate(addDays(billDate, vendor?.paymentTermsDays ?? 30));
  }, [billDate, vendor?.paymentTermsDays, dueTouched]);

  // Picking a PO fills its vendor, warehouse, VAT and the items still to come
  useEffect(() => {
    if (!po) return;
    if (po.vendorId && po.vendorId !== vendorId) setVendorId(po.vendorId);
    if (po.warehouseId) setWarehouseId(po.warehouseId);
    if (po.taxRatePct != null) setVat(String(po.taxRatePct));
    setSection('items');
    setItems(
      po.lines
        .filter((l) => l.productId && l.orderedQty > l.receivedQty)
        .map((l) => ({
          key: l.id,
          poLineId: l.id,
          productId: l.productId!,
          name: l.description,
          quantity: String(l.orderedQty - l.receivedQty),
          unitPrice: String(l.unitPrice),
          poPrice: l.unitPrice,
          maxQty: l.orderedQty - l.receivedQty,
        })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [po?.id]);

  useEffect(() => {
    if (!warehouseId && warehousesQ.data?.[0]) setWarehouseId((warehousesQ.data.find((w) => w.type === 'MAIN') ?? warehousesQ.data[0]).id);
  }, [warehousesQ.data, warehouseId]);

  const expenseTotal = r2(expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0));
  const itemTotal = r2(items.reduce((s, i) => s + (Number(i.quantity) || 0) * (Number(i.unitPrice) || 0), 0));
  const subtotal = r2(expenseTotal + itemTotal);
  const vatPct = noVat ? 0 : Number(vat) || 0;
  const tax = r2((subtotal * vatPct) / 100);
  const total = r2(subtotal + tax);
  const hasItems = items.some((i) => Number(i.quantity) > 0);

  const save = useMutation({
    mutationFn: () =>
      api<{ bill: { billNumber: string; status: string }; payment: { paymentNumber: string } | null }>('/procurement/enter-bill', {
        method: 'POST',
        body: {
          vendorId: vendorId || null,
          vendorInvoiceRef: ref.trim() || null,
          billDate,
          dueDate: dueDate || null,
          taxRatePct: vatPct,
          notes: notes.trim() || null,
          purchaseOrderId: poId || null,
          warehouseId: hasItems ? warehouseId || null : null,
          expenses: expenses.filter((e) => Number(e.amount) > 0).map((e) => ({ accountCode: e.accountCode || null, description: e.description.trim() || t('Expense', 'ចំណាយ'), amount: Number(e.amount) })),
          items: items.filter((i) => Number(i.quantity) > 0).map((i) => ({ poLineId: i.poLineId, productId: i.productId, description: i.name, quantity: Math.round(Number(i.quantity)), unitPrice: Number(i.unitPrice) || 0 })),
          paidNow: paidNow ? { method, ledgerAccountCode: moneyCode || null, reference: payRef.trim() || null } : null,
          idempotencyKey: keyRef.current,
        },
      }),
    onSuccess: (out) => {
      toast.success(
        out.payment
          ? t(`Bill ${out.bill.billNumber} recorded and paid (${out.payment.paymentNumber})`, `បានកត់ ${out.bill.billNumber} និងបង់រួច (${out.payment.paymentNumber})`)
          : out.bill.status === 'DRAFT'
            ? t(`Bill ${out.bill.billNumber} saved: waiting for a manager to approve`, `បានរក្សាទុក ${out.bill.billNumber}៖ រង់ចាំអ្នកគ្រប់គ្រងអនុម័ត`)
            : t(`Bill ${out.bill.billNumber} recorded`, `បានកត់ ${out.bill.billNumber}`),
      );
      invalidateVendorWork(qc);
      keyRef.current = newKey();
      setRef('');
      setNotes('');
      setExpenses([{ key: newKey(), accountCode: '', description: '', amount: '' }]);
      setItems([]);
      setPoId('');
      setPayRef('');
      navigate('/app/vendors/tracker');
    },
    onError: (e) => {
      keyRef.current = newKey();
      toast.error(errorMessage(e));
    },
  });

  const title = fromPo ? t('Receive Items and Enter Bill', 'ទទួលទំនិញ និងបញ្ចូលវិក្កយបត្រ') : paidNow ? t('Write Checks — pay now', 'ចេញសែក — បង់ភ្លាម') : t('Enter Bills', 'បញ្ចូលវិក្កយបត្រ');
  const canSave = !!vendorId && subtotal > 0 && (!hasItems || !!warehouseId) && (!paidNow || !!moneyCode);

  return (
    <div className="space-y-4">
      <div className={cx(panel, 'p-5')}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-bold text-slate-900">{title}</h2>
            <StepHint
              steps={
                fromPo
                  ? [{ en: 'Purchase order', km: 'បញ្ជាទិញ' }, { en: 'Goods + bill arrive together', km: 'ទំនិញ + វិក្កយបត្រមកជាមួយគ្នា' }, { en: 'Pay bills', km: 'បង់វិក្កយបត្រ' }]
                  : paidNow
                    ? [{ en: 'Bought and paid now', km: 'ទិញ និងបង់ភ្លាម' }]
                    : [{ en: 'Bill', km: 'វិក្កយបត្រ' }, { en: 'Pay bills', km: 'បង់វិក្កយបត្រ' }]
              }
            />
          </div>
          {!fromPo && (
            <div className="flex rounded-xl bg-slate-100 p-1 text-[12px] font-bold">
              <button type="button" onClick={() => navigate('/app/vendors/enter-bill')} className={cx('rounded-lg px-3 py-1.5', !paidNow ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500')}>
                {t('Bill (pay later)', 'វិក្កយបត្រ (បង់ក្រោយ)')}
              </button>
              <button type="button" onClick={() => navigate('/app/vendors/enter-bill?paid=1')} className={cx('rounded-lg px-3 py-1.5', paidNow ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500')}>
                {t('Write check (paid now)', 'ចេញសែក (បង់ភ្លាម)')}
              </button>
            </div>
          )}
        </div>

        <div className="grid gap-3 md:grid-cols-4">
          <label className="md:col-span-2">
            <span className={labelCls}>{t('Vendor', 'អ្នកផ្គត់ផ្គង់')} *</span>
            <select
              className={inputCls}
              value={vendorId}
              onChange={(e) => {
                setVendorId(e.target.value);
                setPoId('');
                if (fromPo) setItems([]);
              }}
            >
              <option value="">{t('— choose vendor —', '— ជ្រើសរើស —')}</option>
              {(vendorsQ.data?.items ?? [])
                .filter((v) => v.status !== 'BLOCKED')
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.companyName} ({v.vendorCode})
                  </option>
                ))}
            </select>
            {vendor && (
              <span className="mt-1 block text-[11px] text-slate-500">
                {vendor.paymentTermsDays === 0 ? t('Due on receipt', 'បង់ភ្លាម') : `Net ${vendor.paymentTermsDays}`}
                {vendor.taxId ? ` · VATTIN ${vendor.taxId}` : ''}
              </span>
            )}
          </label>
          <label>
            <span className={labelCls}>{t('Vendor invoice no.', 'លេខវិក្កយបត្រអ្នកលក់')}</span>
            <input className={inputCls} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="INV-…" />
          </label>
          <label>
            <span className={labelCls}>{t('Bill date', 'ថ្ងៃវិក្កយបត្រ')}</span>
            <input type="date" className={inputCls} value={billDate} onChange={(e) => setBillDate(e.target.value)} />
          </label>
          {(fromPo || hasItems || section === 'items') && (
            <label className="md:col-span-2">
              <span className={labelCls}>{t('Purchase order', 'ប័ណ្ណបញ្ជាទិញ')} {fromPo ? '' : t('(optional)', '(ស្រេចចិត្ត)')}</span>
              <select className={inputCls} value={poId} onChange={(e) => setPoId(e.target.value)}>
                <option value="">{t('— no purchase order —', '— គ្មាន PO —')}</option>
                {(posQ.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.poNumber} · {p.vendorName} · {money(p.totalAmount)}
                  </option>
                ))}
              </select>
              {vendorId && (posQ.data ?? []).length === 0 && <span className="mt-1 block text-[11px] text-slate-400">{t('No open purchase order for this vendor.', 'គ្មាន PO បើកសម្រាប់អ្នកផ្គត់ផ្គង់នេះ')}</span>}
            </label>
          )}
          {!paidNow && (
            <label>
              <span className={labelCls}>{t('Due date', 'ថ្ងៃត្រូវបង់')}</span>
              <input
                type="date"
                className={inputCls}
                value={dueDate}
                onChange={(e) => {
                  setDueTouched(true);
                  setDueDate(e.target.value);
                }}
              />
            </label>
          )}
          {!noVat && (
            <label>
              <span className={labelCls}>{t('VAT %', 'អាករ %')}</span>
              <select className={inputCls} value={vat} onChange={(e) => setVat(e.target.value)}>
                <option value="0">{t('No VAT', 'គ្មាន VAT')}</option>
                <option value="10">10%</option>
                {!['0', '10'].includes(vat) && <option value={vat}>{vat}%</option>}
              </select>
            </label>
          )}
        </div>
      </div>

      <div className={cx(panel, 'overflow-hidden')}>
        <div className="flex border-b border-slate-100 text-[13px] font-bold">
          {(['expenses', 'items'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSection(s)}
              className={cx('flex items-center gap-1.5 px-4 py-2.5', section === s ? 'border-b-2 border-amber-500 text-amber-700' : 'text-slate-500 hover:text-slate-800')}
            >
              <Icon name={s === 'expenses' ? 'category' : 'inventory_2'} className="text-[17px]" />
              {s === 'expenses' ? t('Expenses', 'ចំណាយ') : t('Items (stock)', 'ទំនិញ (ស្តុក)')}
              <span className="font-code-mono text-[12px] text-slate-400">{money(s === 'expenses' ? expenseTotal : itemTotal)}</span>
            </button>
          ))}
        </div>

        {section === 'expenses' ? (
          <div className="space-y-2 p-4">
            {expenses.map((e, idx) => (
              <div key={e.key} className="grid gap-2 md:grid-cols-[1.3fr_1.5fr_140px_36px]">
                <AccountSelect
                  accounts={accountsQ.data ?? []}
                  value={e.accountCode}
                  placeholder={vendor?.defaultExpenseAccountCode ? `${t('Vendor default', 'លំនាំដើម')} · ${vendor.defaultExpenseAccountCode}` : t('— general expenses —', '— ចំណាយទូទៅ —')}
                  onChange={(code) => setExpenses((xs) => xs.map((x) => (x.key === e.key ? { ...x, accountCode: code } : x)))}
                />
                <input className={inputCls} placeholder={t('Memo (rent, electricity, transport…)', 'ចំណាំ (ជួល ភ្លើង ដឹកជញ្ជូន…)')} value={e.description} onChange={(ev) => setExpenses((xs) => xs.map((x) => (x.key === e.key ? { ...x, description: ev.target.value } : x)))} />
                <input className={cx(inputCls, 'text-right font-code-mono')} inputMode="decimal" placeholder="0.00" value={e.amount} onChange={(ev) => setExpenses((xs) => xs.map((x) => (x.key === e.key ? { ...x, amount: ev.target.value } : x)))} />
                <button type="button" className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600" disabled={expenses.length === 1 && idx === 0} onClick={() => setExpenses((xs) => xs.filter((x) => x.key !== e.key))}>
                  <Icon name="delete" className="text-[18px]" />
                </button>
              </div>
            ))}
            <button type="button" className="text-[12px] font-bold text-amber-700 hover:underline" onClick={() => setExpenses((xs) => [...xs, { key: newKey(), accountCode: '', description: '', amount: '' }])}>
              + {t('Add line', 'បន្ថែមជួរ')}
            </button>
          </div>
        ) : (
          <div className="space-y-3 p-4">
            <div className="grid gap-2 md:grid-cols-[1fr_260px]">
              <ProductPicker
                onPick={(p) =>
                  setItems((xs) => [...xs, { key: newKey(), poLineId: null, productId: p.id, name: p.name, quantity: '1', unitPrice: p.purchaseCost != null ? String(p.purchaseCost) : '' }])
                }
              />
              <select className={inputCls} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} title={t('Receive into', 'ទទួលចូល')}>
                {(warehousesQ.data ?? []).map((w) => (
                  <option key={w.id} value={w.id}>
                    {t('Into', 'ចូល')}: {w.name}
                  </option>
                ))}
              </select>
            </div>
            {items.length === 0 ? (
              <p className="py-6 text-center text-[12px] text-slate-400">
                {fromPo ? t('Choose a purchase order above, or add items.', 'ជ្រើស PO ខាងលើ ឬបន្ថែមទំនិញ') : t('Items you add come into stock with this bill.', 'ទំនិញដែលបន្ថែមនឹងចូលស្តុកជាមួយវិក្កយបត្រនេះ')}
              </p>
            ) : (
              <table className="w-full text-[13px]">
                <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-1 text-left">{t('Item', 'ទំនិញ')}</th>
                    <th className="w-24 py-1 text-right">{t('Qty', 'ចំនួន')}</th>
                    <th className="w-32 py-1 text-right">{t('Cost', 'ថ្លៃ')}</th>
                    <th className="w-28 py-1 text-right">{t('Amount', 'សរុប')}</th>
                    <th className="w-9" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((i) => {
                    const changed = i.poPrice != null && Number(i.unitPrice) !== i.poPrice;
                    return (
                      <tr key={i.key}>
                        <td className="py-1.5 pr-2">
                          {i.name}
                          {i.poLineId && <span className="ml-1.5 rounded bg-indigo-50 px-1 text-[10px] font-bold text-indigo-700">PO</span>}
                          {i.maxQty != null && <span className="block text-[11px] text-slate-400">{t('still to receive', 'នៅសល់')}: {i.maxQty}</span>}
                        </td>
                        <td className="py-1.5">
                          <input className={cx(inputCls, 'text-right font-code-mono')} inputMode="numeric" value={i.quantity} onChange={(e) => setItems((xs) => xs.map((x) => (x.key === i.key ? { ...x, quantity: e.target.value } : x)))} />
                        </td>
                        <td className="py-1.5 pl-2">
                          <input className={cx(inputCls, 'text-right font-code-mono', changed && 'border-amber-400 bg-amber-50')} inputMode="decimal" value={i.unitPrice} onChange={(e) => setItems((xs) => xs.map((x) => (x.key === i.key ? { ...x, unitPrice: e.target.value } : x)))} />
                          {changed && <span className="block text-right text-[10px] text-amber-700">PO {money(i.poPrice!)}</span>}
                        </td>
                        <td className="py-1.5 text-right font-code-mono">{money((Number(i.quantity) || 0) * (Number(i.unitPrice) || 0))}</td>
                        <td className="py-1.5 text-right">
                          <button type="button" className="text-slate-400 hover:text-rose-600" onClick={() => setItems((xs) => xs.filter((x) => x.key !== i.key))}>
                            <Icon name="close" className="text-[18px]" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      <div className={cx(panel, 'grid gap-4 p-5 md:grid-cols-[1fr_320px]')}>
        <div className="space-y-3">
          <label className="block">
            <span className={labelCls}>{t('Memo', 'កំណត់ចំណាំ')}</span>
            <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          {paidNow && (
            <div className="grid gap-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 md:grid-cols-3">
              <label>
                <span className={labelCls}>{t('Paid by', 'បង់តាម')}</span>
                <select className={inputCls} value={method} onChange={(e) => setMethod(e.target.value)}>
                  {PAY_METHODS.map((m) => (
                    <option key={m.v} value={m.v}>
                      {km ? m.km : m.en}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className={labelCls}>{t('Paid from account', 'បង់ពីគណនី')}</span>
                <MoneyAccountSelect method={method} value={moneyCode} onChange={setMoneyCode} className={inputCls} />
              </label>
              <label>
                <span className={labelCls}>{method === 'CHECK' ? t('Cheque no.', 'លេខសែក') : t('Reference', 'លេខយោង')}</span>
                <input className={inputCls} value={payRef} onChange={(e) => setPayRef(e.target.value)} />
              </label>
            </div>
          )}
          {hasItems && (
            <p className="text-[12px] text-slate-500">
              <Icon name="info" className="mr-1 align-middle text-[15px]" />
              {t('Items come into stock now, into', 'ទំនិញចូលស្តុកឥឡូវនេះ ទៅ')} <b>{(warehousesQ.data ?? []).find((w) => w.id === warehouseId)?.name ?? '—'}</b>
              {t(', at the cost on this bill.', ' តាមថ្លៃក្នុងវិក្កយបត្រនេះ។')}
            </p>
          )}
        </div>
        <div className="space-y-1.5 rounded-xl bg-slate-50 p-4 text-[13px]">
          <div className="flex justify-between">
            <span className="text-slate-500">{t('Subtotal', 'សរុបរង')}</span>
            <span className="font-code-mono">{money(subtotal)}</span>
          </div>
          {!noVat && (
            <div className="flex justify-between">
              <span className="text-slate-500">VAT {vatPct}%</span>
              <span className="font-code-mono">{money(tax)}</span>
            </div>
          )}
          <div className="flex justify-between border-t border-slate-200 pt-1.5 text-[15px] font-bold">
            <span>{t('Total', 'សរុប')}</span>
            <span className="font-code-mono">{money(total)}</span>
          </div>
          <button type="button" className={cx(btnPrimary, 'mt-2 w-full justify-center')} disabled={!canSave || save.isPending} onClick={() => save.mutate()}>
            <Icon name={paidNow ? 'payments' : 'save'} className="text-[18px]" />
            {save.isPending ? t('Saving…', 'កំពុងរក្សាទុក…') : paidNow ? t('Save & pay now', 'រក្សាទុក & បង់') : hasItems ? t('Receive & save bill', 'ទទួល & រក្សាទុក') : t('Save bill', 'រក្សាទុកវិក្កយបត្រ')}
          </button>
          {!vendorId && <p className="text-center text-[11px] text-slate-400">{t('Choose a vendor first', 'ជ្រើសអ្នកផ្គត់ផ្គង់ជាមុន')}</p>}
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Receive Items (item receipt, bill later) ───────────────────────── */

export function ReceiveItemsTab() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const posQ = useOpenPos();
  const warehousesQ = useWarehouses();
  const [poId, setPoId] = useState(params.get('po') ?? '');
  const [warehouseId, setWarehouseId] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<{ poLineId: string; productId: string; name: string; open: number; qty: string; cost: string; rejected: string }[]>([]);
  const keyRef = useRef(newKey());
  const po = (posQ.data ?? []).find((p) => p.id === poId);

  useEffect(() => {
    if (!po) {
      setRows([]);
      return;
    }
    if (po.warehouseId) setWarehouseId(po.warehouseId);
    setRows(
      po.lines
        .filter((l) => l.productId && l.orderedQty > l.receivedQty)
        .map((l) => ({ poLineId: l.id, productId: l.productId!, name: l.description, open: l.orderedQty - l.receivedQty, qty: String(l.orderedQty - l.receivedQty), cost: String(l.unitPrice), rejected: '0' })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [po?.id]);
  useEffect(() => {
    if (!warehouseId && warehousesQ.data?.[0]) setWarehouseId((warehousesQ.data.find((w) => w.type === 'MAIN') ?? warehousesQ.data[0]).id);
  }, [warehousesQ.data, warehouseId]);

  const value = r2(rows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.cost) || 0), 0));
  const receive = useMutation({
    mutationFn: () =>
      api<{ receipt: { id: string; receiptNumber: string } }>('/procurement/receipts', {
        method: 'POST',
        body: {
          purchaseOrderId: po!.id,
          vendorId: po!.vendorId,
          supplierName: po!.vendorName,
          warehouseId: warehouseId || null,
          notes: notes.trim() || null,
          idempotencyKey: keyRef.current,
          postGrni: true,
          lines: rows
            .filter((r) => Number(r.qty) > 0 || Number(r.rejected) > 0)
            .map((r) => ({ poLineId: r.poLineId, productId: r.productId, quantity: Math.round(Number(r.qty) || 0), rejectedQty: Math.round(Number(r.rejected) || 0), unitCost: Number(r.cost) || 0 })),
        },
      }),
    onSuccess: (out) => {
      toast.success(t(`Received ${out.receipt.receiptNumber}: stock is in, the bill can come later`, `បានទទួល ${out.receipt.receiptNumber}៖ ស្តុកចូលហើយ វិក្កយបត្រមកក្រោយ`));
      invalidateVendorWork(qc);
      keyRef.current = newKey();
      setPoId('');
      setNotes('');
      navigate(`/app/vendors/bill-received?receipt=${out.receipt.id}`);
    },
    onError: (e) => {
      keyRef.current = newKey();
      toast.error(errorMessage(e));
    },
  });

  return (
    <div className="space-y-4">
      <div className={cx(panel, 'p-5')}>
        <h2 className="text-[16px] font-bold text-slate-900">{t('Receive Items', 'ទទួលទំនិញ')}</h2>
        <StepHint steps={[{ en: 'Purchase order', km: 'បញ្ជាទិញ' }, { en: 'Receive items (no bill yet)', km: 'ទទួលទំនិញ (មិនទាន់មានវិក្កយបត្រ)' }, { en: 'Enter bill for received items', km: 'បញ្ចូលវិក្កយបត្រសម្រាប់ទំនិញទទួល' }]} />
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <label className="md:col-span-2">
            <span className={labelCls}>{t('Purchase order', 'ប័ណ្ណបញ្ជាទិញ')} *</span>
            <select className={inputCls} value={poId} onChange={(e) => setPoId(e.target.value)}>
              <option value="">{t('— choose an open purchase order —', '— ជ្រើស PO បើក —')}</option>
              {(posQ.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.poNumber} · {p.vendorName} · {p.status.replace(/_/g, ' ').toLowerCase()}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className={labelCls}>{t('Receive into', 'ទទួលចូលឃ្លាំង')}</span>
            <select className={inputCls} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {(warehousesQ.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {(posQ.data ?? []).length === 0 && !posQ.isLoading && (
          <p className="mt-3 text-[12px] text-slate-500">
            {t('No approved purchase order is waiting for goods.', 'គ្មាន PO ដែលរង់ចាំទំនិញ។')}{' '}
            <Link to="/app/vendors/orders" className="font-bold text-amber-700 hover:underline">{t('Create purchase order', 'បង្កើត PO')}</Link>
          </p>
        )}
      </div>

      {po && (
        <div className={cx(panel, 'overflow-hidden')}>
          <table className="w-full text-[13px]">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left">{t('Item', 'ទំនិញ')}</th>
                <th className="px-3 py-2 text-right">{t('Still to come', 'នៅសល់')}</th>
                <th className="w-28 px-3 py-2 text-right">{t('Received', 'ទទួល')}</th>
                <th className="w-28 px-3 py-2 text-right">{t('Rejected', 'បដិសេធ')}</th>
                <th className="w-32 px-3 py-2 text-right">{t('Cost', 'ថ្លៃ')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.poLineId}>
                  <td className="px-3 py-2">{r.name}</td>
                  <td className="px-3 py-2 text-right font-code-mono">{r.open}</td>
                  <td className="px-3 py-1.5">
                    <input className={cx(inputCls, 'text-right font-code-mono')} inputMode="numeric" value={r.qty} onChange={(e) => setRows((xs) => xs.map((x) => (x.poLineId === r.poLineId ? { ...x, qty: e.target.value } : x)))} />
                  </td>
                  <td className="px-3 py-1.5">
                    <input className={cx(inputCls, 'text-right font-code-mono')} inputMode="numeric" value={r.rejected} onChange={(e) => setRows((xs) => xs.map((x) => (x.poLineId === r.poLineId ? { ...x, rejected: e.target.value } : x)))} />
                  </td>
                  <td className="px-3 py-1.5">
                    <input className={cx(inputCls, 'text-right font-code-mono')} inputMode="decimal" value={r.cost} onChange={(e) => setRows((xs) => xs.map((x) => (x.poLineId === r.poLineId ? { ...x, cost: e.target.value } : x)))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 p-4">
            <input className={cx(inputCls, 'max-w-md')} placeholder={t('Note (delivery slip no., driver…)', 'ចំណាំ (លេខប័ណ្ណដឹក អ្នកដឹក…)')} value={notes} onChange={(e) => setNotes(e.target.value)} />
            <div className="flex items-center gap-3">
              <span className="text-[13px] text-slate-500">
                {t('Value', 'តម្លៃ')} <b className="font-code-mono text-slate-900">{money(value)}</b>
              </span>
              <button type="button" className={btnPrimary} disabled={receive.isPending || !rows.some((r) => Number(r.qty) > 0 || Number(r.rejected) > 0)} onClick={() => receive.mutate()}>
                <Icon name="move_to_inbox" className="text-[18px]" /> {receive.isPending ? t('Saving…', 'កំពុងរក្សាទុក…') : t('Receive items', 'ទទួលទំនិញ')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Enter Bill for Received Items ───────────────────────── */

interface UnbilledReceipt {
  id: string;
  receiptNumber: string;
  purchaseOrderId: string | null;
  purchaseOrderRef: string | null;
  vendorId: string | null;
  supplierName: string | null;
  warehouse: string;
  receivedAt: string;
  accrued: boolean;
  value: number;
  lines: { id: string; poLineId: string | null; productId: string; productName: string; sku: string; openQty: number; receivedQty: number; unitCost: number; value: number }[];
}

export function BillReceivedTab() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const company = useActiveCompany();
  const [params] = useSearchParams();
  const taxQ = useTaxMode();
  const noVat = taxQ.data?.mode === 'NO_VAT';
  const vendorsQ = useVendors();
  const [vendorFilter, setVendorFilter] = useState('');
  const [picked, setPicked] = useState<Record<string, { qty: string; price: string }>>({});
  const [ref, setRef] = useState('');
  const [billDate, setBillDate] = useState(todayYmd());
  const [vat, setVat] = useState('0');
  const keyRef = useRef(newKey());

  const q = useQuery({
    queryKey: ['procurement', 'unbilled-receipts', vendorFilter, company?.id],
    queryFn: () => api<{ items: UnbilledReceipt[] }>('/procurement/unbilled-receipts', { query: { vendorId: vendorFilter || undefined } }),
    enabled: Boolean(company?.id),
  });
  const receipts = q.data?.items ?? [];
  const allLines = useMemo(() => receipts.flatMap((r) => r.lines.map((l) => ({ ...l, receipt: r }))), [receipts]);

  // ?receipt=… picks that receipt's lines
  const preset = params.get('receipt');
  useEffect(() => {
    if (!preset || !receipts.length) return;
    const r = receipts.find((x) => x.id === preset);
    if (!r) return;
    setPicked(Object.fromEntries(r.lines.map((l) => [l.id, { qty: String(l.openQty), price: String(l.unitCost) }])));
  }, [preset, receipts]);

  const pickedLines = allLines.filter((l) => picked[l.id]);
  const vendorKey = (r: UnbilledReceipt) => r.vendorId ?? r.supplierName ?? '';
  const lockedVendor = pickedLines[0] ? vendorKey(pickedLines[0].receipt) : null;
  const vendor = (vendorsQ.data?.items ?? []).find((v) => v.id === pickedLines[0]?.receipt.vendorId);
  const dueDate = addDays(billDate, vendor?.paymentTermsDays ?? 30);

  const subtotal = r2(pickedLines.reduce((s, l) => s + (Number(picked[l.id]!.qty) || 0) * (Number(picked[l.id]!.price) || 0), 0));
  const atReceipt = r2(pickedLines.reduce((s, l) => s + (Number(picked[l.id]!.qty) || 0) * l.unitCost, 0));
  const vatPct = noVat ? 0 : Number(vat) || 0;
  const tax = r2((subtotal * vatPct) / 100);

  const toggle = (l: (typeof allLines)[number]) =>
    setPicked((p) => {
      const next = { ...p };
      if (next[l.id]) delete next[l.id];
      else next[l.id] = { qty: String(l.openQty), price: String(l.unitCost) };
      return next;
    });

  const save = useMutation({
    mutationFn: () =>
      api<{ bill: { billNumber: string } }>('/procurement/bills/for-received', {
        method: 'POST',
        body: {
          vendorInvoiceRef: ref.trim() || null,
          billDate,
          dueDate,
          taxRatePct: vatPct,
          lines: pickedLines.map((l) => ({ goodsReceiptLineId: l.id, quantity: Math.round(Number(picked[l.id]!.qty) || 0), unitPrice: Number(picked[l.id]!.price) || 0 })),
        },
      }),
    onSuccess: (out) => {
      toast.success(t(`Bill ${out.bill.billNumber} entered for the received items`, `បានបញ្ចូល ${out.bill.billNumber} សម្រាប់ទំនិញទទួល`));
      invalidateVendorWork(qc);
      keyRef.current = newKey();
      setPicked({});
      setRef('');
      navigate('/app/vendors/tracker');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="space-y-4">
      <div className={cx(panel, 'flex flex-wrap items-end justify-between gap-3 p-5')}>
        <div>
          <h2 className="text-[16px] font-bold text-slate-900">{t('Enter Bill for Received Items', 'បញ្ចូលវិក្កយបត្រសម្រាប់ទំនិញទទួល')}</h2>
          <StepHint steps={[{ en: 'Received items', km: 'ទំនិញបានទទួល' }, { en: 'Vendor bill arrives', km: 'វិក្កយបត្រមកដល់' }, { en: 'Pay bills', km: 'បង់វិក្កយបត្រ' }]} />
        </div>
        <label className="w-72">
          <span className={labelCls}>{t('Vendor', 'អ្នកផ្គត់ផ្គង់')}</span>
          <select className={inputCls} value={vendorFilter} onChange={(e) => setVendorFilter(e.target.value)}>
            <option value="">{t('All vendors', 'ទាំងអស់')}</option>
            {(vendorsQ.data?.items ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.companyName}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className={cx(panel, 'overflow-hidden')}>
        {q.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : receipts.length === 0 ? (
          <EmptyState icon="move_to_inbox" title={t('Nothing received is waiting for a bill', 'គ្មានទំនិញទទួលរង់ចាំវិក្កយបត្រ')} action={<Link to="/app/vendors/receive" className={btnGhost}>{t('Receive items', 'ទទួលទំនិញ')}</Link>} />
        ) : (
          <table className="w-full text-[13px]">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-9 px-3 py-2" />
                <th className="px-3 py-2 text-left">{t('Receipt · item', 'ប័ណ្ណទទួល · ទំនិញ')}</th>
                <th className="px-3 py-2 text-left">{t('Vendor', 'អ្នកផ្គត់ផ្គង់')}</th>
                <th className="px-3 py-2 text-right">{t('Not billed', 'មិនទាន់គិត')}</th>
                <th className="px-3 py-2 text-right">{t('Receipt cost', 'ថ្លៃពេលទទួល')}</th>
                <th className="w-24 px-3 py-2 text-right">{t('Bill qty', 'ចំនួន')}</th>
                <th className="w-32 px-3 py-2 text-right">{t('Bill price', 'តម្លៃវិក្កយបត្រ')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {allLines.map((l) => {
                const p = picked[l.id];
                const otherVendor = lockedVendor != null && vendorKey(l.receipt) !== lockedVendor;
                const diff = p ? (Number(p.price) || 0) - l.unitCost : 0;
                return (
                  <tr key={l.id} className={cx(otherVendor && 'opacity-40', p && 'bg-amber-50/50')}>
                    <td className="px-3 py-2">
                      <input type="checkbox" checked={!!p} disabled={otherVendor} onChange={() => toggle(l)} className="h-4 w-4 accent-amber-500" />
                    </td>
                    <td className="px-3 py-2">
                      <span className="font-code-mono text-[11px] text-slate-500">
                        {l.receipt.receiptNumber}
                        {l.receipt.purchaseOrderRef ? ` · ${l.receipt.purchaseOrderRef}` : ''} · {dateOnly(l.receipt.receivedAt)}
                      </span>
                      <span className="block font-semibold text-slate-900">{l.productName}</span>
                    </td>
                    <td className="px-3 py-2">{l.receipt.supplierName ?? '—'}</td>
                    <td className="px-3 py-2 text-right font-code-mono">{l.openQty}</td>
                    <td className="px-3 py-2 text-right font-code-mono">{money(l.unitCost)}</td>
                    <td className="px-3 py-1.5">
                      {p && <input className={cx(inputCls, 'text-right font-code-mono')} inputMode="numeric" value={p.qty} onChange={(e) => setPicked((x) => ({ ...x, [l.id]: { ...p, qty: e.target.value } }))} />}
                    </td>
                    <td className="px-3 py-1.5">
                      {p && (
                        <>
                          <input className={cx(inputCls, 'text-right font-code-mono', Math.abs(diff) > 0.004 && 'border-amber-400 bg-amber-50')} inputMode="decimal" value={p.price} onChange={(e) => setPicked((x) => ({ ...x, [l.id]: { ...p, price: e.target.value } }))} />
                          {Math.abs(diff) > 0.004 && <span className="block text-right text-[10px] font-bold text-amber-700">{diff > 0 ? '+' : ''}{money(diff)} {t('vs receipt', 'ធៀបពេលទទួល')}</span>}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {pickedLines.length > 0 && (
        <div className={cx(panel, 'grid gap-4 p-5 md:grid-cols-[1fr_320px]')}>
          <div className="grid gap-3 sm:grid-cols-3">
            <label>
              <span className={labelCls}>{t('Vendor invoice no.', 'លេខវិក្កយបត្រអ្នកលក់')}</span>
              <input className={inputCls} value={ref} onChange={(e) => setRef(e.target.value)} />
            </label>
            <label>
              <span className={labelCls}>{t('Bill date', 'ថ្ងៃវិក្កយបត្រ')}</span>
              <input type="date" className={inputCls} value={billDate} onChange={(e) => setBillDate(e.target.value)} />
              <span className="mt-1 block text-[11px] text-slate-500">{t('Due', 'ត្រូវបង់')} {dueDate}</span>
            </label>
            {!noVat && (
              <label>
                <span className={labelCls}>{t('VAT %', 'អាករ %')}</span>
                <select className={inputCls} value={vat} onChange={(e) => setVat(e.target.value)}>
                  <option value="0">{t('No VAT', 'គ្មាន VAT')}</option>
                  <option value="10">10%</option>
                </select>
              </label>
            )}
          </div>
          <div className="space-y-1.5 rounded-xl bg-slate-50 p-4 text-[13px]">
            <div className="flex justify-between">
              <span className="text-slate-500">{t('At receipt cost', 'តាមថ្លៃពេលទទួល')}</span>
              <span className="font-code-mono">{money(atReceipt)}</span>
            </div>
            {Math.abs(subtotal - atReceipt) > 0.004 && (
              <div className="flex justify-between text-amber-700">
                <span>{t('Price difference → stock value', 'ភាពខុសគ្នាតម្លៃ → តម្លៃស្តុក')}</span>
                <span className="font-code-mono">{money(subtotal - atReceipt)}</span>
              </div>
            )}
            {!noVat && (
              <div className="flex justify-between">
                <span className="text-slate-500">VAT {vatPct}%</span>
                <span className="font-code-mono">{money(tax)}</span>
              </div>
            )}
            <div className="flex justify-between border-t border-slate-200 pt-1.5 text-[15px] font-bold">
              <span>{t('Bill total', 'សរុប')}</span>
              <span className="font-code-mono">{money(subtotal + tax)}</span>
            </div>
            <button type="button" className={cx(btnPrimary, 'mt-2 w-full justify-center')} disabled={save.isPending || subtotal <= 0} onClick={() => save.mutate()}>
              <Icon name="receipt_long" className="text-[18px]" /> {save.isPending ? t('Saving…', 'កំពុងរក្សាទុក…') : t('Enter bill', 'បញ្ចូលវិក្កយបត្រ')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Pay Bills ───────────────────────── */

interface PayRow {
  id: string;
  billNumber: string;
  vendorInvoiceRef: string | null;
  vendorId: string | null;
  supplierName: string;
  billDate: string;
  dueDate: string | null;
  totalAmount: number;
  open: number;
  payable: number;
  onHold: boolean;
  daysOverdue: number;
}

export function PayBillsTab() {
  const { km, t } = useI18n();
  const qc = useQueryClient();
  const company = useActiveCompany();
  const [params] = useSearchParams();
  const vendorsQ = useVendors();
  const [vendorId, setVendorId] = useState(params.get('vendor') ?? '');
  const [dueBy, setDueBy] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [payDate, setPayDate] = useState(todayYmd());
  const [method, setMethod] = useState<string>('BANK_TRANSFER');
  const [moneyCode, setMoneyCode] = useState('');
  const [reference, setReference] = useState('');
  const keyRef = useRef(newKey());

  const q = useQuery({
    queryKey: ['procurement', 'bills-to-pay', vendorId, dueBy, company?.id],
    queryFn: () => api<{ items: PayRow[] }>('/procurement/bills-to-pay', { query: { vendorId: vendorId || undefined, dueBy: dueBy || undefined } }),
    enabled: Boolean(company?.id),
  });
  const rows = q.data?.items ?? [];

  const preset = params.get('bill');
  useEffect(() => {
    if (!preset || !rows.length) return;
    const b = rows.find((x) => x.id === preset);
    if (b) setPicked((p) => (p[b.id] ? p : { ...p, [b.id]: String(b.payable) }));
  }, [preset, rows]);

  const total = r2(Object.entries(picked).reduce((s, [, v]) => s + (Number(v) || 0), 0));
  const vendorsPicked = new Set(rows.filter((r) => picked[r.id]).map((r) => r.vendorId ?? r.supplierName)).size;
  const allPicked = rows.length > 0 && rows.every((r) => r.payable <= 0 || picked[r.id]);

  const pay = useMutation({
    mutationFn: () =>
      api<{ payments: { paymentNumber: string }[]; total: number }>('/procurement/pay-bills', {
        method: 'POST',
        body: {
          method,
          ledgerAccountCode: moneyCode || null,
          reference: reference.trim() || null,
          paymentDate: payDate,
          idempotencyKey: keyRef.current,
          bills: Object.entries(picked)
            .filter(([, v]) => Number(v) > 0)
            .map(([billId, v]) => ({ billId, amount: Number(v) })),
        },
      }),
    onSuccess: (out) => {
      toast.success(t(`Paid ${money(out.total)} · ${out.payments.map((p) => p.paymentNumber).join(', ')}`, `បានបង់ ${money(out.total)} · ${out.payments.map((p) => p.paymentNumber).join(', ')}`));
      invalidateVendorWork(qc);
      keyRef.current = newKey();
      setPicked({});
      setReference('');
    },
    onError: (e) => {
      keyRef.current = newKey();
      toast.error(errorMessage(e));
    },
  });

  return (
    <div className="space-y-4">
      <div className={cx(panel, 'flex flex-wrap items-end justify-between gap-3 p-5')}>
        <div>
          <h2 className="text-[16px] font-bold text-slate-900">{t('Pay Bills', 'បង់វិក្កយបត្រ')}</h2>
          <p className="text-[12px] text-slate-500">{t('Tick the bills to pay; one payment is made per vendor.', 'ជ្រើសវិក្កយបត្រដែលត្រូវបង់ មួយការបង់សម្រាប់អ្នកផ្គត់ផ្គង់ម្នាក់។')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="w-60">
            <span className={labelCls}>{t('Vendor', 'អ្នកផ្គត់ផ្គង់')}</span>
            <select className={inputCls} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
              <option value="">{t('All vendors', 'ទាំងអស់')}</option>
              {(vendorsQ.data?.items ?? []).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.companyName}
                </option>
              ))}
            </select>
          </label>
          <label className="w-44">
            <span className={labelCls}>{t('Due on or before', 'ត្រូវបង់មុន')}</span>
            <input type="date" className={inputCls} value={dueBy} onChange={(e) => setDueBy(e.target.value)} />
          </label>
        </div>
      </div>

      <div className={cx(panel, 'overflow-hidden')}>
        {q.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : rows.length === 0 ? (
          <EmptyState icon="task_alt" title={t('No bill to pay', 'គ្មានវិក្កយបត្រត្រូវបង់')} />
        ) : (
          <table className="w-full text-[13px]">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-9 px-3 py-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-amber-500"
                    checked={allPicked}
                    onChange={() => setPicked(allPicked ? {} : Object.fromEntries(rows.filter((r) => r.payable > 0).map((r) => [r.id, String(r.payable)])))}
                  />
                </th>
                <th className="px-3 py-2 text-left">{t('Due', 'ត្រូវបង់')}</th>
                <th className="px-3 py-2 text-left">{t('Vendor', 'អ្នកផ្គត់ផ្គង់')}</th>
                <th className="px-3 py-2 text-left">{t('Bill · ref', 'វិក្កយបត្រ · លេខ')}</th>
                <th className="px-3 py-2 text-right">{t('Open', 'នៅជំពាក់')}</th>
                <th className="w-36 px-3 py-2 text-right">{t('Amount to pay', 'ចំនួនបង់')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((b) => {
                const v = picked[b.id];
                return (
                  <tr key={b.id} className={cx(v != null && 'bg-amber-50/50')}>
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-amber-500"
                        disabled={b.payable <= 0}
                        checked={v != null}
                        onChange={() =>
                          setPicked((p) => {
                            const n = { ...p };
                            if (n[b.id] != null) delete n[b.id];
                            else n[b.id] = String(b.payable);
                            return n;
                          })
                        }
                      />
                    </td>
                    <td className={cx('px-3 py-2', b.daysOverdue > 0 && 'font-bold text-rose-600')}>
                      {dateOnly(b.dueDate)}
                      {b.daysOverdue > 0 && <span className="block text-[11px]">{b.daysOverdue} {t('days late', 'ថ្ងៃហួស')}</span>}
                    </td>
                    <td className="px-3 py-2">{b.supplierName}</td>
                    <td className="px-3 py-2">
                      <span className="font-code-mono font-semibold">{b.billNumber}</span>
                      {b.vendorInvoiceRef && <span className="text-slate-500"> · {b.vendorInvoiceRef}</span>}
                      {b.onHold && <span className="ml-1.5 rounded bg-rose-50 px-1 text-[10px] font-bold text-rose-700">{t('match hold', 'ផ្អាក')}</span>}
                    </td>
                    <td className="px-3 py-2 text-right font-code-mono">{money(b.open)}</td>
                    <td className="px-3 py-1.5">
                      {v != null && <input className={cx(inputCls, 'text-right font-code-mono')} inputMode="decimal" value={v} onChange={(e) => setPicked((p) => ({ ...p, [b.id]: e.target.value }))} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className={cx(panel, 'grid gap-4 p-5 md:grid-cols-[1fr_300px]')}>
        <div className="grid gap-3 sm:grid-cols-4">
          <label>
            <span className={labelCls}>{t('Payment date', 'ថ្ងៃបង់')}</span>
            <input type="date" className={inputCls} value={payDate} onChange={(e) => setPayDate(e.target.value)} />
          </label>
          <label>
            <span className={labelCls}>{t('Paid by', 'បង់តាម')}</span>
            <select className={inputCls} value={method} onChange={(e) => setMethod(e.target.value)}>
              {PAY_METHODS.map((m) => (
                <option key={m.v} value={m.v}>
                  {km ? m.km : m.en}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className={labelCls}>{t('Paid from account', 'បង់ពីគណនី')}</span>
            <MoneyAccountSelect method={method} value={moneyCode} onChange={setMoneyCode} className={inputCls} />
          </label>
          <label>
            <span className={labelCls}>{method === 'CHECK' ? t('Cheque no.', 'លេខសែក') : t('Reference', 'លេខយោង')}</span>
            <input className={inputCls} value={reference} onChange={(e) => setReference(e.target.value)} />
          </label>
        </div>
        <div className="rounded-xl bg-slate-50 p-4">
          <div className="flex justify-between text-[13px] text-slate-500">
            <span>
              {Object.keys(picked).length} {t('bills', 'វិក្កយបត្រ')} · {vendorsPicked} {t('vendors', 'អ្នកផ្គត់ផ្គង់')}
            </span>
          </div>
          <div className="flex justify-between text-[17px] font-bold">
            <span>{t('Total to pay', 'សរុបត្រូវបង់')}</span>
            <span className="font-code-mono">{money(total)}</span>
          </div>
          <button type="button" className={cx(btnPrimary, 'mt-3 w-full justify-center')} disabled={total <= 0 || !moneyCode || pay.isPending} onClick={() => pay.mutate()}>
            <Icon name="payments" className="text-[18px]" /> {pay.isPending ? t('Paying…', 'កំពុងបង់…') : t('Pay selected bills', 'បង់វិក្កយបត្រដែលបានជ្រើស')}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── A/P reports ───────────────────────── */

interface PayablesReport {
  asOf: string;
  vendors: {
    key: string;
    vendorId: string | null;
    vendorCode: string | null;
    vendorName: string;
    buckets: Buckets;
    open: number;
    overdue: number;
    advances: number;
    balance: number;
    bills: { id: string; billNumber: string; vendorInvoiceRef: string | null; billDate: string; dueDate: string | null; totalAmount: number; open: number; daysOverdue: number; bucket: keyof Buckets; onHold: boolean }[];
  }[];
  totals: { buckets: Buckets; open: number; overdue: number; advances: number; balance: number };
}
type ReportKey = 'aging' | 'aging-detail' | 'unpaid' | 'balance';

export function PayablesReportsTab() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const [report, setReport] = useState<ReportKey>('aging');
  const q = useQuery({
    queryKey: ['procurement', 'reports', 'payables', company?.id],
    queryFn: () => api<PayablesReport>('/procurement/reports/payables'),
    enabled: Boolean(company?.id),
  });
  const REPORTS: { key: ReportKey; en: string; km: string }[] = [
    { key: 'aging', en: 'A/P Aging Summary', km: 'សង្ខេបអាយុបំណុល' },
    { key: 'aging-detail', en: 'A/P Aging Detail', km: 'លម្អិតអាយុបំណុល' },
    { key: 'unpaid', en: 'Unpaid Bills Detail', km: 'វិក្កយបត្រមិនទាន់បង់' },
    { key: 'balance', en: 'Vendor Balance Summary', km: 'សមតុល្យអ្នកផ្គត់ផ្គង់' },
  ];
  const d = q.data;
  const bucketName = (k: keyof Buckets) => {
    const b = BUCKET_LABELS.find((x) => x.key === k)!;
    return km ? b.km : b.en;
  };

  return (
    <div className="space-y-4">
      <div className={cx(panel, 'flex flex-wrap items-center justify-between gap-3 p-3 print:hidden')}>
        <div className="flex flex-wrap gap-1">
          {REPORTS.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => setReport(r.key)}
              className={cx('rounded-xl px-3 py-1.5 text-[13px] font-semibold', report === r.key ? 'bg-amber-500 text-white' : 'text-slate-600 hover:bg-slate-100')}
            >
              {km ? r.km : r.en}
            </button>
          ))}
        </div>
        <button type="button" className={btnGhost} onClick={() => window.print()}>
          <Icon name="print" className="text-[17px]" /> {t('Print', 'បោះពុម្ព')}
        </button>
      </div>

      <div className={cx(panel, 'overflow-hidden')}>
        <div className="border-b border-slate-100 px-5 py-3">
          <h2 className="text-[16px] font-bold text-slate-900">{km ? REPORTS.find((r) => r.key === report)!.km : REPORTS.find((r) => r.key === report)!.en}</h2>
          <p className="text-[12px] text-slate-500">
            {t('As of', 'គិតត្រឹម')} {d?.asOf ?? '…'} · {t('days past the due date', 'ថ្ងៃហួសថ្ងៃកំណត់')}
          </p>
        </div>
        {q.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !d || d.vendors.length === 0 ? (
          <EmptyState icon="task_alt" title={t('Nothing owed to vendors', 'មិនជំពាក់អ្នកផ្គត់ផ្គង់')} />
        ) : report === 'aging' ? (
          <Table
            head={[t('Vendor', 'អ្នកផ្គត់ផ្គង់'), ...BUCKET_LABELS.map((b) => (km ? b.km : b.en)), t('Total', 'សរុប')]}
            rows={d.vendors
              .filter((v) => v.open > 0)
              .map((v) => [v.vendorName, ...BUCKET_LABELS.map((b) => <span className={cx('font-code-mono', b.key !== 'current' && v.buckets[b.key] > 0 && 'text-rose-600')}>{v.buckets[b.key] ? money(v.buckets[b.key]) : '—'}</span>), <span className="font-code-mono font-bold">{money(v.open)}</span>])}
            foot={[t('Total', 'សរុប'), ...BUCKET_LABELS.map((b) => <span className="font-code-mono">{money(d.totals.buckets[b.key])}</span>), <span className="font-code-mono">{money(d.totals.open)}</span>]}
          />
        ) : report === 'aging-detail' ? (
          <div className="divide-y divide-slate-100">
            {BUCKET_LABELS.map((b) => {
              const bills = d.vendors.flatMap((v) => v.bills.filter((x) => x.bucket === b.key).map((x) => ({ ...x, vendorName: v.vendorName })));
              if (!bills.length) return null;
              return (
                <div key={b.key}>
                  <div className="bg-slate-50 px-3 py-1.5 text-[12px] font-bold text-slate-700">{b.key === 'current' ? t('Current (not yet due)', 'មិនទាន់ដល់ថ្ងៃ') : `${bucketName(b.key)} ${t('days past due', 'ថ្ងៃហួស')}`}</div>
                  <Table
                    head={[t('Bill', 'វិក្កយបត្រ'), t('Vendor', 'អ្នកផ្គត់ផ្គង់'), t('Date', 'កាលបរិច្ឆេទ'), t('Due', 'ត្រូវបង់'), t('Days late', 'ថ្ងៃហួស'), t('Open', 'នៅជំពាក់')]}
                    rows={bills.map((x) => [<span className="font-code-mono">{x.billNumber}</span>, x.vendorName, dateOnly(x.billDate), dateOnly(x.dueDate), x.daysOverdue || '—', <span className="font-code-mono">{money(x.open)}</span>])}
                    foot={['', '', '', '', t('Subtotal', 'សរុបរង'), <span className="font-code-mono">{money(d.totals.buckets[b.key])}</span>]}
                  />
                </div>
              );
            })}
          </div>
        ) : report === 'unpaid' ? (
          <div className="divide-y divide-slate-100">
            {d.vendors
              .filter((v) => v.bills.length)
              .map((v) => (
                <div key={v.key}>
                  <div className="flex justify-between bg-slate-50 px-3 py-1.5 text-[12px] font-bold text-slate-700">
                    <span>{v.vendorName}</span>
                    <span className="font-code-mono">{money(v.open)}</span>
                  </div>
                  <Table
                    head={[t('Bill', 'វិក្កយបត្រ'), t('Vendor ref', 'លេខវិក្កយបត្រ'), t('Date', 'កាលបរិច្ឆេទ'), t('Due', 'ត្រូវបង់'), t('Amount', 'ចំនួន'), t('Open', 'នៅជំពាក់')]}
                    rows={v.bills.map((x) => [
                      <span className="font-code-mono">{x.billNumber}</span>,
                      x.vendorInvoiceRef ?? '—',
                      dateOnly(x.billDate),
                      <span className={cx(x.daysOverdue > 0 && 'font-bold text-rose-600')}>{dateOnly(x.dueDate)}</span>,
                      <span className="font-code-mono">{money(x.totalAmount)}</span>,
                      <span className="font-code-mono font-semibold">{money(x.open)}</span>,
                    ])}
                  />
                </div>
              ))}
          </div>
        ) : (
          <Table
            head={[t('Vendor', 'អ្នកផ្គត់ផ្គង់'), t('Open bills', 'វិក្កយបត្របើក'), t('Paid ahead', 'បានបង់មុន'), t('Overdue', 'ហួសកំណត់'), t('Balance', 'សមតុល្យ')]}
            rows={d.vendors.map((v) => [
              <span>
                {v.vendorName}
                {v.vendorCode && <span className="ml-1 text-[11px] text-slate-400">{v.vendorCode}</span>}
              </span>,
              <span className="font-code-mono">{money(v.open)}</span>,
              <span className="font-code-mono text-emerald-700">{v.advances ? `−${money(v.advances)}` : '—'}</span>,
              <span className={cx('font-code-mono', v.overdue > 0 && 'text-rose-600')}>{v.overdue ? money(v.overdue) : '—'}</span>,
              <span className="font-code-mono font-bold">{money(v.balance)}</span>,
            ])}
            foot={[t('Total', 'សរុប'), <span className="font-code-mono">{money(d.totals.open)}</span>, <span className="font-code-mono">{d.totals.advances ? `−${money(d.totals.advances)}` : '—'}</span>, <span className="font-code-mono">{money(d.totals.overdue)}</span>, <span className="font-code-mono">{money(d.totals.balance)}</span>]}
          />
        )}
      </div>
    </div>
  );
}
