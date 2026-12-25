import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon, Modal, Skeleton } from '@/components/ui';
import { api, authHeaders, errorMessage } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores';
import { MoneyAccountSelect } from './MoneyAccountSelect';

export const ORDER_STATUS_META: Record<string, { en: string; km: string; cls: string; icon: string }> = {
  PENDING: { en: 'Pending', km: 'រង់ចាំ', cls: 'bg-slate-100 text-slate-700 ring-slate-200', icon: 'hourglass_empty' },
  CONFIRMED: { en: 'Confirmed', km: 'បានបញ្ជាក់', cls: 'bg-sky-50 text-sky-700 ring-sky-200', icon: 'check_circle' },
  SENT: { en: 'Sent / Handed Over', km: 'បានផ្ញើ / ប្រគល់', cls: 'bg-indigo-50 text-indigo-700 ring-indigo-200', icon: 'local_shipping' },
  RECEIVED: { en: 'Received by Customer', km: 'អតិថិជនបានទទួល', cls: 'bg-teal-50 text-teal-700 ring-teal-200', icon: 'inventory' },
  NOT_RECEIVED: { en: 'Not Received', km: 'មិនទាន់ទទួលបាន', cls: 'bg-amber-50 text-amber-800 ring-amber-200', icon: 'report_problem' },
  COMPLETED: { en: 'Completed', km: 'បានបញ្ចប់', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200', icon: 'task_alt' },
  FULFILLED: { en: 'Completed', km: 'បានបញ្ចប់', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200', icon: 'task_alt' },
  CANCELLED: { en: 'Canceled', km: 'បានបោះបង់', cls: 'bg-rose-50 text-rose-700 ring-rose-200', icon: 'cancel' },
};

export const FEEDBACK_META: Record<string, { en: string; km: string; cls: string; icon: string }> = {
  SATISFIED: { en: 'Satisfied', km: 'ពេញចិត្ត', cls: 'bg-emerald-50 text-emerald-700', icon: 'sentiment_satisfied' },
  UNSATISFIED: { en: 'Unsatisfied', km: 'មិនពេញចិត្ត', cls: 'bg-amber-50 text-amber-800', icon: 'sentiment_dissatisfied' },
  COMPLAINT: { en: 'Complaint', km: 'បណ្តឹងតវ៉ា', cls: 'bg-rose-50 text-rose-700', icon: 'report' },
  EXCHANGE_REQUESTED: { en: 'Exchange requested', km: 'ស្នើសុំប្តូរទំនិញ', cls: 'bg-violet-50 text-violet-700', icon: 'swap_horiz' },
  RETURN_REQUESTED: { en: 'Return requested', km: 'ស្នើសុំប្រគល់ទំនិញវិញ', cls: 'bg-orange-50 text-orange-700', icon: 'assignment_return' },
  NO_FEEDBACK: { en: 'No feedback', km: 'គ្មានមតិយោបល់', cls: 'bg-slate-100 text-slate-600', icon: 'remove' },
};

const SOURCE_OPTIONS = [
  { value: 'PHONE', en: 'Phone Call', km: 'ទូរស័ព្ទ' },
  { value: 'MESSENGER', en: 'Facebook Messenger', km: 'Messenger' },
  { value: 'TELEGRAM', en: 'Telegram', km: 'Telegram' },
  { value: 'COURIER', en: 'Courier / Delivery', km: 'អ្នកដឹកជញ្ជូន' },
  { value: 'OTHER', en: 'Other', km: 'ផ្សេងៗ' },
] as const;

const ORIGIN_OPTIONS = [
  { value: 'SELLER_RECORDED', en: 'Seller-recorded confirmation (no independent proof)', km: 'កត់ត្រាដោយអ្នកលក់ (គ្មានភស្តុតាងឯករាជ្យ)' },
  { value: 'CUSTOMER_EVIDENCE', en: 'Customer message / photo evidence', km: 'មានសារ ឬរូបភាពបញ្ជាក់ពីអតិថិជន' },
  { value: 'COURIER_EVIDENCE', en: 'Courier delivery proof / tracking', km: 'មានភស្តុតាងដឹកជញ្ជូនពីក្រុមហ៊ុនដឹក' },
] as const;

const CONDITION_OPTIONS = [
  { value: 'UNOPENED', en: 'Unopened (restockable)', km: 'មិនទាន់បើក (អាចបញ្ចូលស្តុកវិញ)' },
  { value: 'GOOD', en: 'Good condition (restockable)', km: 'ល្អ (អាចបញ្ចូលស្តុកវិញ)' },
  { value: 'DAMAGED', en: 'Damaged (do not restock)', km: 'ខូចខាត (មិនបញ្ចូលស្តុកវិញ)' },
  { value: 'DEFECTIVE', en: 'Defective (do not restock)', km: 'មានបញ្ហាបច្ចេកទេស (មិនបញ្ចូលស្តុកវិញ)' },
  { value: 'MISSING_PARTS', en: 'Missing parts (do not restock)', km: 'ខ្វះគ្រឿងបន្លាស់ (មិនបញ្ចូលស្តុកវិញ)' },
] as const;

const RESOLUTION_OPTIONS = [
  { value: 'REFUND', en: 'Refund money', km: 'សងប្រាក់វិញ' },
  { value: 'EXCHANGE', en: 'Exchange product', km: 'ប្តូរផលិតផលថ្មី' },
  { value: 'STORE_CREDIT', en: 'Store credit', km: 'ឥណទានហាង' },
  { value: 'RESTOCK_ONLY', en: 'Restock only', km: 'បញ្ចូលស្តុកវិញប៉ុណ្ណោះ' },
  { value: 'DISCARD', en: 'Discard / Write-off', km: 'បោះបង់ / កាត់ចេញ' },
] as const;

interface OrderDetail {
  id: string;
  orderNumber: string;
  warehouse?: { id: string; name: string } | null;
  courierName?: string | null;
  trackingNumber?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  sentAt?: string | null;
  expectedAt?: string | null;
  deliveredAt?: string | null;
  deliveryAttempts?: number;
  deliveryIssue?: string | null;
  customerName: string;
  customerPhone: string | null;
  channel: string;
  tableId?: string | null;
  sellerName: string | null;
  status: string;
  paymentStatus: string;
  currency: string;
  grandTotal: number;
  paidAmount: number;
  notes: string | null;
  orderDate: string;
  stockDeducted?: boolean;
  receivedConfirmedAt: string | null;
  receivedConfirmedByName: string | null;
  receivedConfirmationSource: string | null;
  receivedConfirmationOrigin: string | null;
  receivedConfirmationNotes: string | null;
  customerFeedback: string | null;
  customerFeedbackNotes: string | null;
  customerFeedbackAt: string | null;
  customerFeedbackByName: string | null;
  archivedAt: string | null;
  archivedByName: string | null;
  archiveMode: string | null;
  archiveNotes: string | null;
  allowedNextStatuses: string[];
  items: { id: string; productId: string | null; sku: string | null; productName: string; quantity: number; unitPrice: number; lineTotal: number }[];
  payments: { id: string; amount: number; method: string; status: string; reference: string | null; recordedByName: string | null; createdAt: string }[];
  statusHistory: { id: string; fromStatus: string; toStatus: string; source: string | null; origin: string | null; notes: string | null; updatedByName: string | null; createdAt: string }[];
  returns: {
    id: string;
    returnNumber: string;
    returnType: string;
    status: string;
    reason: string;
    condition: string;
    resolution: string;
    refundAmount: number;
    refundedAt: string | null;
    stockRestored: boolean;
    inspectedAt: string | null;
    inspectedByName: string | null;
    staffName: string | null;
    notes: string | null;
    createdAt: string;
    items: { id: string; orderItemId: string; productName: string; quantity: number; unitPrice: number; condition: string; restockable: boolean; restoredQty: number }[];
  }[];
}

const fieldCls =
  'h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/15';
const btnPrimary =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:opacity-95 disabled:opacity-50';
const btnSecondary =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-white px-3.5 text-xs font-bold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 disabled:opacity-50';

/** Parcel label for the order's package: from/to, phone, address, cash to collect, order QR. Opens the print-ready PDF. */
async function printParcelLabel(orderId: string, paper: 'LABEL_100X150' | 'A6' | 'A4_4UP') {
  const win = window.open('', '_blank');
  try {
    const res = await fetch('/api/v1/commerce/parcel-labels/pdf', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderIds: [orderId], paper }),
    });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || `Could not make the label (${res.status})`);
    const url = URL.createObjectURL(await res.blob());
    if (win) win.location.href = url;
    else window.location.href = url;
  } catch (e) {
    win?.close();
    toast.error(errorMessage(e));
  }
}

/** Kitchen ticket for the cook: table number, items and notes, no prices. Opens the receipt-printer PDF. */
async function printKitchenTicket(orderId: string, scope: 'UNSERVED' | 'ALL', paper: 'RECEIPT_80' | 'RECEIPT_58' | 'A6') {
  const win = window.open('', '_blank');
  try {
    const res = await fetch('/api/v1/commerce/kitchen-tickets/pdf', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, scope, paper }),
    });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || `Could not make the ticket (${res.status})`);
    const url = URL.createObjectURL(await res.blob());
    if (win) win.location.href = url;
    else window.location.href = url;
  } catch (e) {
    win?.close();
    toast.error(errorMessage(e));
  }
}

export function OrderDetailDrawer({ orderId, onClose }: { orderId: string | null; onClose: () => void }) {
  const { t, km } = useI18n();
  const qc = useQueryClient();

  const [nextStatus, setNextStatus] = useState('');
  const [confSource, setConfSource] = useState('MESSENGER');
  const [confOrigin, setConfOrigin] = useState('SELLER_RECORDED');
  const [statusNotes, setStatusNotes] = useState('');
  const [delCourier, setDelCourier] = useState('');
  const [delTracking, setDelTracking] = useState('');
  const [delExpected, setDelExpected] = useState(() => new Date(Date.now() + 7 * 3600_000 + 86_400_000).toISOString().slice(0, 10));

  const [fbValue, setFbValue] = useState('SATISFIED');
  const [fbNotes, setFbNotes] = useState('');

  const [returnOpen, setReturnOpen] = useState(false);
  const [retReason, setRetReason] = useState('');
  const [retCond, setRetCond] = useState('GOOD');
  const [retRes, setRetRes] = useState('REFUND');
  const [retNotes, setRetNotes] = useState('');
  const [retQtys, setRetQtys] = useState<Record<string, number>>({});

  // REFUND = money back (from which Cash / Bank account); CREDIT = sale still owed, lower what the customer owes.
  const [refundTarget, setRefundTarget] = useState<{ returnId: string; returnNumber: string; suggested: number; mode: 'REFUND' | 'CREDIT' } | null>(null);
  const [refundAccount, setRefundAccount] = useState('');
  const [refundAmt, setRefundAmt] = useState('');
  const [refundMethod, setRefundMethod] = useState<'CASH' | 'BANK_TRANSFER' | 'KHQR' | 'CARD'>('CASH');
  const [archiveNote, setArchiveNote] = useState('');

  const detailQ = useQuery({
    queryKey: ['commerce', 'order-detail', orderId],
    queryFn: () => api<{ order: OrderDetail }>(`/commerce/orders/${orderId}`),
    enabled: Boolean(orderId),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['commerce'] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
  };

  const statusMut = useMutation({
    mutationFn: () =>
      api(`/commerce/orders/${orderId}/status`, {
        method: 'POST',
        body: {
          status: nextStatus,
          confirmationSource: nextStatus === 'RECEIVED' ? confSource : undefined,
          confirmationOrigin: nextStatus === 'RECEIVED' ? confOrigin : undefined,
          notes: statusNotes.trim() || undefined,
          idempotencyKey: `ui-status:${orderId}:${nextStatus}:${Date.now()}`,
          delivery:
            nextStatus === 'SENT'
              ? { method: delCourier.trim() ? 'COURIER' : 'DRIVER', courierName: delCourier.trim() || null, trackingNumber: delTracking.trim() || null, expectedDate: delExpected || null }
              : undefined,
        },
      }),
    onSuccess: () => {
      toast.success(t('Order status updated', 'បានធ្វើបច្ចុប្បន្នភាពស្ថានភាពការបញ្ជាទិញ'));
      setNextStatus('');
      setStatusNotes('');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const cutStockMut = useMutation({
    mutationFn: () => api(`/commerce/orders/${orderId}/cut-stock`, { method: 'POST', body: {} }),
    onSuccess: () => {
      toast.success(t('Stock taken out for this order', 'បានកាត់ស្តុកសម្រាប់ការបញ្ជាទិញនេះ'));
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const fbMut = useMutation({
    mutationFn: () =>
      api(`/commerce/orders/${orderId}/feedback`, {
        method: 'POST',
        body: { feedback: fbValue, notes: fbNotes.trim() || undefined },
      }),
    onSuccess: () => {
      toast.success(t('Customer feedback saved', 'បានរក្សាទុកមតិយោបល់អតិថិជន'));
      setFbNotes('');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createRetMut = useMutation({
    mutationFn: () => {
      const items = Object.entries(retQtys)
        .filter(([, q]) => q > 0)
        .map(([orderItemId, quantity]) => ({ orderItemId, quantity, condition: retCond }));
      return api(`/commerce/orders/${orderId}/returns`, {
        method: 'POST',
        body: {
          reason: retReason.trim(),
          condition: retCond,
          resolution: retRes,
          notes: retNotes.trim() || undefined,
          items,
          idempotencyKey: `ui-ret:${orderId}:${Date.now()}`,
        },
      });
    },
    onSuccess: () => {
      toast.success(t('Return recorded (stock will only restore after inspection)', 'បានកត់ត្រាការប្រគល់ទំនិញវិញ (ស្តុកនឹងបញ្ចូលវិញក្រោយការត្រួតពិនិត្យ)'));
      setReturnOpen(false);
      setRetReason('');
      setRetNotes('');
      setRetQtys({});
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const inspectMut = useMutation({
    mutationFn: (returnId: string) =>
      api<{ restoredUnits: number }>(`/commerce/orders/${orderId}/returns/${returnId}/inspect`, {
        method: 'POST',
        body: { resolveIfNoRefund: true },
      }),
    onSuccess: (r) => {
      toast.success(
        r.restoredUnits > 0
          ? t(`Return inspected — ${r.restoredUnits} restockable unit(s) restored to inventory`, `បានត្រួតពិនិត្យ — បញ្ចូលស្តុកវិញ ${r.restoredUnits} ឯកតា`)
          : t('Return inspected (damaged/non-restockable items were not added back to sellable stock)', 'បានត្រួតពិនិត្យ (ទំនិញខូចខាតមិនត្រូវបានបញ្ចូលស្តុកលក់វិញទេ)'),
      );
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const refundMut = useMutation({
    mutationFn: () =>
      refundTarget!.mode === 'CREDIT'
        ? api(`/commerce/orders/${orderId}/returns/${refundTarget!.returnId}/credit`, { method: 'POST', body: { amount: Number(refundAmt) } })
        : api(`/commerce/orders/${orderId}/returns/${refundTarget!.returnId}/refund`, {
            method: 'POST',
            body: { amount: Number(refundAmt), method: refundMethod, ledgerAccountCode: refundAccount || null },
          }),
    onSuccess: () => {
      toast.success(
        refundTarget?.mode === 'CREDIT'
          ? t('Credit note recorded: the customer owes less', 'បានកត់ត្រាឥណទាន៖ អតិថិជនជំពាក់តិចជាងមុន')
          : t('Refund recorded & payment status updated', 'បានកត់ត្រាការសងប្រាក់វិញ'),
      );
      setRefundTarget(null);
      setRefundAmt('');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const archiveMut = useMutation({
    mutationFn: (unarchive: boolean) =>
      api(`/commerce/orders/${orderId}/${unarchive ? 'unarchive' : 'archive'}`, {
        method: 'POST',
        body: unarchive ? {} : { notes: archiveNote.trim() || undefined },
      }),
    onSuccess: (_r, unarchive) => {
      toast.success(unarchive ? t('Order unarchived', 'បានដកចេញពីប័ណ្ណសារ') : t('Order manually archived', 'បានរក្សាទុកក្នុងប័ណ្ណសារដោយដៃ'));
      setArchiveNote('');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const [drawerTab, setDrawerTab] = useState<'overview' | 'returns' | 'feedback' | 'history'>('overview');
  const order = detailQ.data?.order;
  const stMeta = order ? ORDER_STATUS_META[order.status] ?? ORDER_STATUS_META.PENDING : ORDER_STATUS_META.PENDING;
  const balanceDue = order ? Math.max(0, Math.round((order.grandTotal - order.paidAmount) * 100) / 100) : 0;

  return (
    <Modal open={Boolean(orderId)} onClose={onClose} title={order ? `${order.orderNumber} — ${order.customerName}` : t('Order Detail', 'ព័ត៌មានលម្អិតការបញ្ជាទិញ')} wide>
      {detailQ.isLoading || !order ? (
        <div className="space-y-3 py-4">
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-44 rounded-2xl" />
        </div>
      ) : (
        <div className="space-y-4 text-xs">
          {/* Unified Executive Header Card */}
          <div className="rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-50 via-white to-indigo-50/40 p-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={cx('inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ring-1', stMeta.cls)}>
                    <Icon name={stMeta.icon} className="text-[14px]" /> {km ? stMeta.km : stMeta.en}
                  </span>
                  <span
                    className={cx(
                      'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold',
                      order.paymentStatus === 'PAID'
                        ? 'bg-emerald-100 text-emerald-700'
                        : order.paymentStatus === 'REFUNDED'
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-amber-100 text-amber-800',
                    )}
                  >
                    {order.paymentStatus}
                  </span>
                  {order.archivedAt && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2.5 py-1 text-[10.5px] font-bold text-slate-700">
                      <Icon name="archive" className="text-[13px]" /> {t('Archived', 'ប័ណ្ណសារ')}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-slate-600">
                  {order.warehouse && (
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                      <Icon name="warehouse" className="text-[15px] text-amber-600" />
                      {order.warehouse.name}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1">
                    <Icon name="storefront" className="text-[15px] text-slate-400" />
                    {order.channel}
                  </span>
                  {order.sellerName && (
                    <span className="inline-flex items-center gap-1">
                      <Icon name="person" className="text-[15px] text-slate-400" />
                      {order.sellerName}
                    </span>
                  )}
                  {order.customerPhone && (
                    <span className="inline-flex items-center gap-1 font-code-mono">
                      <Icon name="call" className="text-[14px] text-slate-400" />
                      {order.customerPhone}
                    </span>
                  )}
                  <span className="text-slate-400">{fmtDateTime(order.orderDate)}</span>
                </div>

                {(order.courierName || order.driverName || order.trackingNumber || order.deliveredAt || order.deliveryIssue) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-white/80 px-3 py-1.5 text-[11.5px] text-slate-700 ring-1 ring-slate-200/70">
                    {(order.courierName || order.driverName) && (
                      <span className="inline-flex items-center gap-1 font-semibold">
                        <Icon name="local_shipping" className="text-[15px] text-indigo-500" />
                        {order.courierName || order.driverName}
                        {order.driverPhone ? ` · ${order.driverPhone}` : ''}
                      </span>
                    )}
                    {order.trackingNumber && (
                      <span>
                        {t('Tracking', 'លេខតាមដាន')}: <b className="font-code-mono">{order.trackingNumber}</b>
                      </span>
                    )}
                    {order.sentAt && <span>{t('Sent', 'ផ្ញើ')} {fmtDateTime(order.sentAt)}</span>}
                    {order.expectedAt && !order.deliveredAt && <span>{t('ETA', 'រំពឹងដល់')} {fmtDateTime(order.expectedAt).split(',')[0]}</span>}
                    {order.deliveredAt && <span className="font-semibold text-emerald-700">{t('Delivered', 'ដល់')} {fmtDateTime(order.deliveredAt)}</span>}
                    {(order.deliveryAttempts ?? 0) > 1 && <span className="font-semibold text-amber-700">{t(`Try ${order.deliveryAttempts}`, `លើកទី ${order.deliveryAttempts}`)}</span>}
                    {order.deliveryIssue && <span className="font-semibold text-red-700">{order.deliveryIssue}</span>}
                  </div>
                )}
              </div>

              {/* Financial KPI Block */}
              <div className="flex items-center gap-4 rounded-xl bg-white px-4 py-2.5 ring-1 ring-slate-200/80">
                <div className="text-right">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{t('Total', 'សរុប')}</div>
                  <div className="font-code-mono text-base font-extrabold text-slate-900">${order.grandTotal.toFixed(2)}</div>
                </div>
                <div className="h-8 w-px bg-slate-200" />
                <div className="text-right">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{t('Paid', 'បានបង់')}</div>
                  <div className="font-code-mono text-base font-extrabold text-emerald-600">${order.paidAmount.toFixed(2)}</div>
                </div>
                <div className="h-8 w-px bg-slate-200" />
                <div className="text-right">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{t('Balance Due', 'នៅជំពាក់')}</div>
                  <div className={cx('font-code-mono text-base font-extrabold', balanceDue > 0 ? 'text-rose-600' : 'text-slate-400')}>
                    ${balanceDue.toFixed(2)}
                  </div>
                </div>
              </div>
            </div>

            {/* Compact Print / Label Action Strip */}
            {order.status !== 'CANCELLED' && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-200/70 pt-3">
                {order.tableId || order.channel === 'QR_TABLE' ? (
                  <>
                    <span className="mr-1 inline-flex items-center gap-1 text-[11.5px] font-bold text-slate-600">
                      <Icon name="soup_kitchen" className="text-[16px] text-slate-500" />
                      {t('Kitchen:', 'ផ្ទះបាយ៖')}
                    </span>
                    <button type="button" onClick={() => void printKitchenTicket(order.id, 'UNSERVED', 'RECEIPT_80')} className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">
                      <Icon name="print" className="text-[14px]" /> {t('Unserved 80mm', 'មិនទាន់បម្រើ 80mm')}
                    </button>
                    <button type="button" onClick={() => void printKitchenTicket(order.id, 'ALL', 'RECEIPT_80')} className="inline-flex h-7 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">
                      {t('All 80mm', 'ទាំងអស់ 80mm')}
                    </button>
                    <button type="button" onClick={() => void printKitchenTicket(order.id, 'ALL', 'RECEIPT_58')} className="inline-flex h-7 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">
                      58mm
                    </button>
                    <button type="button" onClick={() => void printKitchenTicket(order.id, 'ALL', 'A6')} className="inline-flex h-7 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">
                      A6
                    </button>
                  </>
                ) : (
                  <>
                    <span className="mr-1 inline-flex items-center gap-1 text-[11.5px] font-bold text-slate-600">
                      <Icon name="local_shipping" className="text-[16px] text-slate-500" />
                      {t('Print Label:', 'បោះពុម្ពស្លាកកញ្ចប់៖')}
                    </span>
                    <button type="button" onClick={() => void printParcelLabel(order.id, 'LABEL_100X150')} className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">
                      <Icon name="print" className="text-[14px]" /> {t('100×150mm', 'ម៉ាស៊ីនស្លាក 100×150')}
                    </button>
                    <button type="button" onClick={() => void printParcelLabel(order.id, 'A6')} className="inline-flex h-7 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">
                      A6
                    </button>
                    <button type="button" onClick={() => void printParcelLabel(order.id, 'A4_4UP')} className="inline-flex h-7 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">
                      {t('A4 (4-up)', 'A4 (៤ ក្នុង ១ ទំព័រ)')}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Segmented Modal Tabs */}
          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1">
            {(
              [
                { key: 'overview', icon: 'receipt_long', label: t('Items & Status', 'ទំនិញ & ស្ថានភាព') },
                { key: 'returns', icon: 'assignment_return', label: t('Returns & Refunds', 'ប្រគល់វិញ & សងប្រាក់'), count: order.returns.length },
                { key: 'feedback', icon: 'rate_review', label: t('Feedback & Archive', 'មតិ & ប័ណ្ណសារ') },
                { key: 'history', icon: 'history', label: t('Timeline', 'ប្រវត្តិ'), count: order.statusHistory.length },
              ] as const
            ).map((tb) => {
              const active = drawerTab === tb.key;
              return (
                <button
                  key={tb.key}
                  type="button"
                  onClick={() => setDrawerTab(tb.key)}
                  className={cx(
                    'inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-[12px] font-bold transition-all',
                    active ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900',
                  )}
                >
                  <Icon name={tb.icon} className="text-[16px]" />
                  <span>{tb.label}</span>
                  {'count' in tb && tb.count > 0 && (
                    <span className={cx('rounded-full px-1.5 py-0.5 text-[10px] font-extrabold', active ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-200 text-slate-600')}>
                      {tb.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* ═══════════ TAB 1: ITEMS & STATUS ═══════════ */}
          {drawerTab === 'overview' && (
            <div className="space-y-4">
              {/* Sold with "Cut stock now" off */}
              {order.stockDeducted === false && !['PENDING', 'CANCELLED', 'REFUNDED'].includes(order.status) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3.5">
                  <div className="text-amber-900">
                    <div className="flex items-center gap-1.5 font-bold">
                      <Icon name="inventory_2" className="text-[17px]" /> {t('Stock not taken out yet', 'មិនទាន់កាត់ស្តុក')}
                    </div>
                    <div className="text-[12px]">{t('Cut stock now when the goods are ready (also happens automatically when marked Sent).', 'កាត់ស្តុកឥឡូវពេលមានទំនិញ (ឬកាត់ស្វ័យប្រវត្តិពេលសម្គាល់ថាបានផ្ញើ)។')}</div>
                  </div>
                  <button type="button" disabled={cutStockMut.isPending} onClick={() => cutStockMut.mutate()} className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 text-[12.5px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50">
                    <Icon name="content_cut" className="text-[16px]" /> {t('Cut stock now', 'កាត់ស្តុកឥឡូវ')}
                  </button>
                </div>
              )}

              {/* Order Items Table */}
              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-4 py-2.5">
                  <span className="flex items-center gap-1.5 font-bold text-slate-800">
                    <Icon name="shopping_bag" className="text-[16px] text-indigo-600" />
                    {t('Order Items', 'បញ្ជីទំនិញក្នុងការបញ្ជាទិញ')} ({order.items.length})
                  </span>
                  {order.notes && <span className="truncate text-[11px] text-slate-500">{order.notes}</span>}
                </div>
                <table className="w-full text-left text-[12.5px]">
                  <thead className="border-b border-slate-100 text-[10.5px] uppercase text-slate-400">
                    <tr>
                      <th className="px-4 py-2">{t('Item', 'ទំនិញ')}</th>
                      <th className="px-3 py-2 text-right">{t('Qty', 'ចំនួន')}</th>
                      <th className="px-3 py-2 text-right">{t('Unit Price', 'តម្លៃឯកតា')}</th>
                      <th className="px-4 py-2 text-right">{t('Total', 'សរុប')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {order.items.map((it) => (
                      <tr key={it.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-800">{it.productName}</div>
                          {it.sku && <div className="font-code-mono text-[10.5px] text-slate-400">{it.sku}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-right font-code-mono font-semibold text-slate-700">{it.quantity}</td>
                        <td className="px-3 py-2.5 text-right font-code-mono text-slate-600">${it.unitPrice.toFixed(2)}</td>
                        <td className="px-4 py-2.5 text-right font-code-mono font-bold text-slate-900">${it.lineTotal.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Update Order Status Card */}
              {order.allowedNextStatuses.length > 0 && (
                <div className="space-y-3 rounded-2xl border border-indigo-200/80 bg-indigo-50/40 p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 font-bold text-indigo-950">
                      <Icon name="published_with_changes" className="text-[17px] text-indigo-600" />
                      {t('Update Order Status', 'ធ្វើបច្ចុប្បន្នភាពស្ថានភាពការបញ្ជាទិញ')}
                    </div>
                  </div>
                  {/* Quick Status Chips */}
                  <div className="flex flex-wrap gap-1.5">
                    {order.allowedNextStatuses.map((s) => {
                      const m = ORDER_STATUS_META[s];
                      const picked = nextStatus === s;
                      return (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setNextStatus(s)}
                          className={cx(
                            'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px] font-bold transition-all',
                            picked
                              ? 'bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-300'
                              : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-indigo-50 hover:text-indigo-700',
                          )}
                        >
                          {m && <Icon name={m.icon} className="text-[15px]" />}
                          <span>{m ? (km ? m.km : m.en) : s}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      value={statusNotes}
                      onChange={(e) => setStatusNotes(e.target.value)}
                      placeholder={t('Seller notes (optional)…', 'កំណត់ចំណាំអ្នកលក់ (ស្រេចចិត្ត)…')}
                      className={cx(fieldCls, 'flex-1')}
                    />
                    <button type="button" disabled={!nextStatus || statusMut.isPending} onClick={() => statusMut.mutate()} className={cx(btnPrimary, 'shrink-0')}>
                      <Icon name="check" className="text-[15px]" /> {t('Save Status', 'រក្សាទុកស្ថានភាព')}
                    </button>
                  </div>

                  {nextStatus === 'SENT' && (
                    <div className="grid grid-cols-1 gap-2.5 rounded-xl bg-white p-3 ring-1 ring-indigo-200/70 sm:grid-cols-3">
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-semibold text-slate-600">{t('Courier / driver', 'អ្នកដឹក')}</span>
                        <input value={delCourier} onChange={(e) => setDelCourier(e.target.value)} placeholder={t('Our driver, J&T…', 'អ្នកដឹកផ្ទាល់, J&T…')} className={fieldCls} />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-semibold text-slate-600">{t('Tracking number', 'លេខតាមដាន')}</span>
                        <input value={delTracking} onChange={(e) => setDelTracking(e.target.value)} className={fieldCls} />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-semibold text-slate-600">{t('Should arrive by', 'គួរដល់ត្រឹម')}</span>
                        <input type="date" value={delExpected} onChange={(e) => setDelExpected(e.target.value)} className={fieldCls} />
                      </label>
                    </div>
                  )}

                  {nextStatus === 'RECEIVED' && (
                    <div className="grid grid-cols-1 gap-2.5 rounded-xl bg-white p-3 ring-1 ring-indigo-200/70 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-semibold text-slate-600">{t('Confirmation Source *', 'ប្រភពបញ្ជាក់ការទទួល *')}</span>
                        <select value={confSource} onChange={(e) => setConfSource(e.target.value)} className={fieldCls}>
                          {SOURCE_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {km ? o.km : o.en}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-semibold text-slate-600">{t('Evidence Type', 'ប្រភេទភស្តុតាង')}</span>
                        <select value={confOrigin} onChange={(e) => setConfOrigin(e.target.value)} className={fieldCls}>
                          {ORIGIN_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {km ? o.km : o.en}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ═══════════ TAB 2: RETURNS & REFUNDS ═══════════ */}
          {drawerTab === 'returns' && (
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-bold text-slate-900">
                <Icon name="assignment_return" className="text-[17px] text-rose-600" />
                {t('Returns & Refunds', 'ការប្រគល់ទំនិញវិញ និងការសងប្រាក់')} ({order.returns.length})
              </div>
              {order.status !== 'CANCELLED' && (
                <button
                  type="button"
                  onClick={() => {
                    const init: Record<string, number> = {};
                    order.items.forEach((it) => (init[it.id] = 0));
                    if (order.items[0]) init[order.items[0].id] = 1;
                    setRetQtys(init);
                    setReturnOpen((v) => !v);
                  }}
                  className={btnSecondary}
                >
                  <Icon name="add" className="text-[15px]" /> {t('New Return', 'បង្កើតការប្រគល់វិញ')}
                </button>
              )}
            </div>

            {returnOpen && (
              <div className="space-y-3 rounded-2xl bg-rose-50/40 p-3.5 ring-1 ring-rose-200/60">
                <div className="space-y-1.5">
                  {order.items.map((it) => (
                    <div key={it.id} className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 ring-1 ring-slate-200/60">
                      <span className="font-semibold text-slate-800">
                        {it.productName} <span className="font-code-mono text-[10px] text-slate-400">(max {it.quantity})</span>
                      </span>
                      <input
                        type="number"
                        min={0}
                        max={it.quantity}
                        value={retQtys[it.id] ?? 0}
                        onChange={(e) => setRetQtys((cur) => ({ ...cur, [it.id]: Math.max(0, Math.min(it.quantity, Number(e.target.value) || 0)) }))}
                        className="h-8 w-20 rounded-lg border border-slate-200 px-2 text-right font-code-mono font-bold"
                      />
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input value={retReason} onChange={(e) => setRetReason(e.target.value)} placeholder={t('Return reason *', 'មូលហេតុប្រគល់វិញ *')} className={fieldCls} />
                  <select value={retCond} onChange={(e) => setRetCond(e.target.value)} className={fieldCls}>
                    {CONDITION_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {km ? c.km : c.en}
                      </option>
                    ))}
                  </select>
                  <select value={retRes} onChange={(e) => setRetRes(e.target.value)} className={fieldCls}>
                    {RESOLUTION_OPTIONS.map((r) => (
                      <option key={r.value} value={r.value}>
                        {km ? r.km : r.en}
                      </option>
                    ))}
                  </select>
                </div>
                <input value={retNotes} onChange={(e) => setRetNotes(e.target.value)} placeholder={t('Notes (optional)', 'កំណត់ចំណាំ')} className={fieldCls} />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setReturnOpen(false)} className={btnSecondary}>
                    <Icon name="close" className="text-[14px]" /> {t('Cancel', 'បោះបង់')}
                  </button>
                  <button
                    type="button"
                    disabled={!retReason.trim() || createRetMut.isPending || !Object.values(retQtys).some((q) => q > 0)}
                    onClick={() => createRetMut.mutate()}
                    className={btnPrimary}
                  >
                    <Icon name="check" className="text-[14px]" /> {t('Record Return', 'កត់ត្រាការប្រគល់វិញ')}
                  </button>
                </div>
              </div>
            )}

            {order.returns.length > 0 && (
              <div className="space-y-2">
                {order.returns.map((r) => {
                  const estRefund = Math.min(
                    order.paidAmount,
                    Math.round(r.items.reduce((s, it) => s + it.quantity * it.unitPrice, 0) * 100) / 100,
                  );
                  return (
                    <div key={r.id} className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200/70">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-code-mono font-bold text-primary">{r.returnNumber}</span>
                          <span className="ml-1.5 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-700">{r.returnType}</span>
                          <span className="ml-1.5 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-indigo-700">{r.status}</span>
                          <span className="ml-1.5 text-[10px] text-slate-500">· {r.condition} · {r.resolution}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {(r.status === 'REQUESTED' || r.status === 'APPROVED') && (
                            <button type="button" disabled={inspectMut.isPending} onClick={() => inspectMut.mutate(r.id)} className="inline-flex h-7 items-center gap-1 rounded-full bg-teal-600 px-2.5 text-[10px] font-bold text-white hover:bg-teal-700">
                              <Icon name="fact_check" className="text-[13px]" /> {t('Receive & Inspect', 'ទទួល និងត្រួតពិនិត្យ')}
                            </button>
                          )}
                          {r.status !== 'REJECTED' && !r.refundedAt && order.grandTotal - order.paidAmount > 0.009 && (
                            <button
                              type="button"
                              title={t('The sale is still owed: lower what the customer owes (Dr Sales, Dr VAT, Cr Accounts Receivable)', 'លក់ជំពាក់៖ កាត់បន្ថយប្រាក់ដែលអតិថិជនជំពាក់')}
                              onClick={() => {
                                const owedNow = Math.round((order.grandTotal - order.paidAmount) * 100) / 100;
                                const v = Math.min(estRefund, owedNow);
                                setRefundTarget({ returnId: r.id, returnNumber: r.returnNumber, suggested: v, mode: 'CREDIT' });
                                setRefundAmt(String(v));
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-full bg-amber-600 px-2.5 text-[10px] font-bold text-white hover:bg-amber-700"
                            >
                              <Icon name="receipt_long" className="text-[13px]" /> {t('Lower what they owe', 'កាត់បន្ថយបំណុល')}
                            </button>
                          )}
                          {r.status !== 'REJECTED' && !r.refundedAt && order.paidAmount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setRefundTarget({ returnId: r.id, returnNumber: r.returnNumber, suggested: estRefund, mode: 'REFUND' });
                                setRefundAmt(String(estRefund));
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-full bg-rose-600 px-2.5 text-[10px] font-bold text-white hover:bg-rose-700"
                            >
                              <Icon name="payments" className="text-[13px]" /> {t('Process Refund', 'សងប្រាក់វិញ')}
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-600">
                        <b>{t('Reason:', 'មូលហេតុ៖')}</b> {r.reason} · {r.items.map((it) => `${it.productName} ×${it.quantity}`).join(', ')}
                      </div>
                      <div className="mt-1 text-[10px] text-slate-400">
                        {r.stockRestored ? t('✓ Good stock restored to inventory', '✓ បានបញ្ចូលស្តុកល្អវិញ') : t('Stock not restored', 'មិនទាន់បញ្ចូលស្តុកវិញ')}
                        {r.refundedAt ? ` · Refunded $${r.refundAmount.toFixed(2)}` : ''}
                        {r.staffName ? ` · ${r.staffName}` : ''}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {refundTarget && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200">
                <span className="font-bold text-amber-900">
                  {refundTarget.mode === 'CREDIT' ? t('Credit note for', 'ឥណទានសម្រាប់') : t('Explicit Refund for', 'សងប្រាក់វិញសម្រាប់')} {refundTarget.returnNumber}
                  <span className="block text-[10px] font-semibold text-amber-800/80">
                    {refundTarget.mode === 'CREDIT'
                      ? t('Dr Sales + Dr VAT Output · Cr Accounts Receivable', 'Dr ចំណូលលក់ + Dr អាករចេញ · Cr គណនីត្រូវទទួល')
                      : t('Dr Sales + Dr VAT Output · Cr Cash / Bank', 'Dr ចំណូលលក់ + Dr អាករចេញ · Cr សាច់ប្រាក់ / ធនាគារ')}
                    {' · '}
                    {t('Restored stock: Dr Inventory · Cr COGS (on Receive & Inspect)', 'ស្តុកត្រឡប់៖ Dr ស្តុក · Cr ថ្លៃដើម (ពេលទទួល និងត្រួតពិនិត្យ)')}
                  </span>
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <input type="number" step="0.01" min={0.01} value={refundAmt} onChange={(e) => setRefundAmt(e.target.value)} className="h-8 w-24 rounded-lg border border-amber-300 bg-white px-2 font-code-mono font-bold" />
                  {refundTarget.mode === 'REFUND' && (
                    <>
                      <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as typeof refundMethod)} className="h-8 rounded-lg border border-amber-300 bg-white px-2 text-xs font-bold">
                        <option value="CASH">Cash</option>
                        <option value="KHQR">KHQR</option>
                        <option value="BANK_TRANSFER">Bank</option>
                        <option value="CARD">Card</option>
                      </select>
                      <MoneyAccountSelect method={refundMethod} value={refundAccount} onChange={setRefundAccount} className="h-8 max-w-[220px] rounded-lg border border-amber-300 bg-white px-2 text-xs font-bold" />
                    </>
                  )}
                  <button type="button" disabled={refundMut.isPending} onClick={() => refundMut.mutate()} className="inline-flex h-8 items-center gap-1 rounded-full bg-rose-600 px-3 text-xs font-bold text-white">
                    <Icon name="check" className="text-[14px]" /> {refundTarget.mode === 'CREDIT' ? t('Record credit note', 'កត់ត្រាឥណទាន') : t('Confirm Refund', 'បញ្ជាក់សងប្រាក់')}
                  </button>
                  <button type="button" onClick={() => setRefundTarget(null)} className="h-8 rounded-full px-2 text-xs text-slate-500 hover:bg-white">
                    <Icon name="close" className="text-[15px]" />
                  </button>
                </div>
              </div>
            )}
          </div>
          )}

          {/* ═══════════ TAB 3: FEEDBACK & ARCHIVE ═══════════ */}
          {drawerTab === 'feedback' && (
            <div className="space-y-4">
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-slate-900">
                    <Icon name="rate_review" className="text-[17px] text-indigo-600" />
                    {t('Customer Feedback (Seller-Recorded)', 'មតិយោបល់អតិថិជន (កត់ត្រាដោយអ្នកលក់)')}
                  </div>
                  {order.customerFeedback && (
                    <span className={cx('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-bold', FEEDBACK_META[order.customerFeedback]?.cls)}>
                      <Icon name={FEEDBACK_META[order.customerFeedback]?.icon ?? 'info'} className="text-[13px]" />
                      {km ? FEEDBACK_META[order.customerFeedback]?.km : FEEDBACK_META[order.customerFeedback]?.en}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <select value={fbValue} onChange={(e) => setFbValue(e.target.value)} className={fieldCls}>
                    {Object.entries(FEEDBACK_META).map(([k, m]) => (
                      <option key={k} value={k}>
                        {km ? m.km : m.en}
                      </option>
                    ))}
                  </select>
                  <input
                    value={fbNotes}
                    onChange={(e) => setFbNotes(e.target.value)}
                    placeholder={t('Feedback details / complaint note…', 'ព័ត៌មានលម្អិតអំពីមតិយោបល់…')}
                    className={cx(fieldCls, 'sm:col-span-2')}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">
                    {order.customerFeedbackAt
                      ? `${order.customerFeedbackByName} · ${fmtDateTime(order.customerFeedbackAt)}`
                      : t('Receipt does not automatically imply satisfaction.', 'ការទទួលទំនិញមិនមែនមានន័យថាអតិថិជនពេញចិត្តដោយស្វ័យប្រវត្តិទេ។')}
                  </span>
                  <button type="button" disabled={fbMut.isPending} onClick={() => fbMut.mutate()} className={btnSecondary}>
                    <Icon name="save" className="text-[15px]" /> {t('Save Feedback', 'រក្សាទុកមតិ')}
                  </button>
                </div>
              </div>

              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                <div className="flex items-center gap-1.5 font-bold text-slate-900">
                  <Icon name="archive" className="text-[17px] text-slate-500" />
                  {t('Manual Archive', 'ប័ណ្ណសារដោយដៃ')}
                </div>
                {order.archivedAt ? (
                  <p className="text-[12px] text-slate-600">
                    {t('Archived', 'បានដាក់ប័ណ្ណសារ')} ({order.archiveMode}) · {order.archivedByName || 'System'}
                    {order.archiveNotes ? ` — ${order.archiveNotes}` : ''}
                  </p>
                ) : ['COMPLETED', 'FULFILLED', 'CANCELLED'].includes(order.status) ? (
                  <input
                    value={archiveNote}
                    onChange={(e) => setArchiveNote(e.target.value)}
                    placeholder={t('Archive note (optional)…', 'កំណត់ចំណាំប័ណ្ណសារ (ស្រេចចិត្ត)…')}
                    className={fieldCls}
                  />
                ) : (
                  <p className="text-[12px] text-amber-800">
                    {t('Set status to Completed or Canceled first to enable manual archive.', 'សូមប្តូរស្ថានភាពទៅ បានបញ្ចប់ ឬ បានបោះបង់ ជាមុនសិន ដើម្បីដាក់ចូលប័ណ្ណសារ។')}
                  </p>
                )}
                <div>
                  {order.archivedAt ? (
                    <button type="button" disabled={archiveMut.isPending} onClick={() => archiveMut.mutate(true)} className={btnSecondary}>
                      <Icon name="unarchive" className="text-[15px]" /> {t('Unarchive', 'ដកចេញពីប័ណ្ណសារ')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={archiveMut.isPending || !['COMPLETED', 'FULFILLED', 'CANCELLED'].includes(order.status)}
                      onClick={() => archiveMut.mutate(false)}
                      className={btnSecondary}
                    >
                      <Icon name="archive" className="text-[15px]" /> {t('Archive Order', 'រក្សាទុកក្នុងប័ណ្ណសារ')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ═══════════ TAB 4: TIMELINE & PAYMENTS ═══════════ */}
          {drawerTab === 'history' && (
            <div className="space-y-4">
              {order.payments.length > 0 && (
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="mb-2.5 flex items-center gap-1.5 font-bold text-slate-900">
                    <Icon name="payments" className="text-[17px] text-emerald-600" />
                    {t('Payment Records', 'ប្រវត្តិការទូទាត់')} ({order.payments.length})
                  </div>
                  <ul className="space-y-1.5">
                    {order.payments.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50/50 px-3 py-2 text-[12px]">
                        <span className="font-semibold text-slate-800">
                          ${p.amount.toFixed(2)} · <span className="text-emerald-700">{p.method}</span>
                          {p.reference ? ` (${p.reference})` : ''}
                        </span>
                        <span className="font-code-mono text-[10.5px] text-slate-500">
                          {p.recordedByName || 'System'} · {fmtDateTime(p.createdAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="mb-2.5 flex items-center gap-1.5 font-bold text-slate-900">
                  <Icon name="history" className="text-[17px] text-slate-500" />
                  {t('Order Status History', 'ប្រវត្តិស្ថានភាពការបញ្ជាទិញ')}
                </div>
                {order.statusHistory.length === 0 ? (
                  <p className="py-4 text-center text-[12px] text-slate-400">{t('No status transitions recorded yet.', 'មិនទាន់មានប្រវត្តិផ្លាស់ប្តូរស្ថានភាពទេ។')}</p>
                ) : (
                  <ul className="space-y-2">
                    {order.statusHistory.map((h) => (
                      <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-[11.5px]">
                        <span>
                          <b className="font-code-mono text-slate-600">{h.fromStatus}</b> → <b className="font-code-mono text-indigo-700">{h.toStatus}</b>
                          {h.source && <span className="ml-1.5 rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-bold text-teal-700">{h.source}</span>}
                          {h.origin && <span className="ml-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] text-slate-700">{h.origin}</span>}
                          {h.notes && <span className="ml-1.5 text-slate-500">· {h.notes}</span>}
                        </span>
                        <span className="font-code-mono text-[10.5px] text-slate-400">
                          {h.updatedByName || 'System'} · {fmtDateTime(h.createdAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
