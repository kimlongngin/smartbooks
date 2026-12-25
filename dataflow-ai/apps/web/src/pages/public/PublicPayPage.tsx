import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Icon, PageLoader } from '@/components/ui';
import { Btn } from '@/pages/education/Btn';

import { api, errorMessage } from '@/lib/api';

interface PayData {
  merchant: {
    name: string;
    nameKm?: string | null;
    phone: string | null;
    email?: string | null;
    contactName?: string | null;
    logoUrl?: string | null;
    paymentNote?: string | null;
    socials?: {
      telegramGroupUrl?: string | null;
      telegramContactUrl?: string | null;
      facebookPageUrl?: string | null;
      facebookGroupUrl?: string | null;
      messengerUrl?: string | null;
      whatsappUrl?: string | null;
      tiktokUrl?: string | null;
      websiteUrl?: string | null;
    };
  };
  order: {
    orderNumber: string;
    status: string;
    paymentStatus: string;
    currency: string;
    customerName: string;
    items: { name: string; quantity: number; unitPrice: number; lineTotal: number }[];
    subtotal: number;
    discountAmount: number;
    discountLabel?: string;
    taxAmount: number;
    grandTotal: number;
    paidAmount: number;
    balance: number;
    paymentClaimedAt: string | null;
    proofsReceived?: number;
    /** Course installments: what to pay now (the QR asks for this) */
    amountNow?: number;
    /** Web chat order: pay before this time, or the order is cancelled and the items released */
    holdUntil?: string | null;
  };
  /** Delivery tracking for non-counter orders */
  delivery?: {
    status: string;
    fulfillmentStatus?: string | null;
    method: string | null;
    courierName: string | null;
    trackingNumber: string | null;
    driverName: string | null;
    driverPhone: string | null;
    sentAt: string | null;
    expectedAt: string | null;
    deliveredAt: string | null;
    deliveryIssue: string | null;
  } | null;
  /** Web chat order: back to the chat (the customer's browser reopens their own chat) */
  chatUrl?: string | null;
  installments?: { label: string; amount: number; dueDate: string | null; status: 'PAID' | 'PARTIAL' | 'UNPAID'; overdue: boolean }[] | null;
  notice?: string | null;
  /** A simulated order from the AI Sales Agent's test chat */
  test?: boolean;
  /** Course registrations: the student's invoice and receipts */
  documents?: { invoice: boolean; receipts: { id: string; amount: number; method: string; date: string }[] };
  payment:
    | { mode: 'DYNAMIC_KHQR'; qrDataUrl: string | null; khqrPayload: string; khqrMd5?: string; expiresAt: string; accountName: string; bank: string; autoVerifyEnabled?: boolean }
    | { mode: 'STATIC_QR'; staticQrUrl: string; accountName: string; bank: string }
    | { mode: 'NONE' };
  extraMethods?: {
    id: string;
    methodType: string;
    providerName: string;
    accountDisplayName: string;
    accountOwnerName: string | null;
    maskedAccountRef: string | null;
    currency: string;
    notes: string | null;
  }[];
}

const money = (n: number, currency: string) =>
  currency === 'KHR' ? `${Math.round(n).toLocaleString('en-US')} ៛` : `$${n.toFixed(2)}`;

/**
 * Public checkout page sent in chat: summary + KHQR to the merchant's own account + proof of payment.
 * kind 'order' = sales order (/pay/:token); 'course' = short-course registration with installments (/course-pay/:token).
 */
export default function PublicPayPage({ kind = 'order' }: { kind?: 'order' | 'course' }) {
  const { token = '' } = useParams<{ token: string }>();
  const base = kind === 'course' ? '/public/education/pay' : '/public/pay';
  const [payerName, setPayerName] = useState('');
  const [reference, setReference] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [addMore, setAddMore] = useState(false);
  const [checkingNow, setCheckingNow] = useState(false);
  const [copiedTracking, setCopiedTracking] = useState(false);

  const q = useQuery({
    queryKey: ['public-pay', kind, token],
    queryFn: () => api<PayData>(`${base}/${token}`),
    retry: false,
    refetchInterval: (query) => {
      const d = query.state.data;
      if (!d || d.test) return false;
      const isPaid = d.order.balance <= 0 || d.order.paymentStatus === 'PAID' || d.order.status === 'CANCELLED';
      return isPaid ? false : 8_000;
    },
  });

  // Real-time Bakong KHQR auto-verification polling (every 4s while unpaid)
  const isUnpaidOrderKhqr =
    kind === 'order' &&
    Boolean(q.data) &&
    q.data!.order.balance > 0 &&
    q.data!.order.paymentStatus !== 'PAID' &&
    q.data!.order.status !== 'CANCELLED' &&
    q.data!.payment.mode === 'DYNAMIC_KHQR';

  useEffect(() => {
    if (!isUnpaidOrderKhqr || !token) return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const res = await api<{ paid: boolean }>(`/public/pay/${token}/check-status`, { method: 'POST', body: {} });
        if (res.paid && active) {
          void q.refetch();
        }
      } catch {
        /* continue polling */
      }
    }, 4_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isUnpaidOrderKhqr, token, q]);

  const handleManualCheck = async () => {
    setCheckingNow(true);
    try {
      await api(`/public/pay/${token}/check-status`, { method: 'POST', body: {} }).catch(() => null);
      await q.refetch();
    } finally {
      setCheckingNow(false);
    }
  };
  const claim = useMutation({
    mutationFn: () => {
      // Proof of payment (photo or PDF of the transfer) travels with the claim
      const form = new FormData();
      if (payerName.trim()) form.append('payerName', payerName.trim());
      if (reference.trim()) form.append('reference', reference.trim());
      if (proof) form.append('proof', proof);
      return api(`${base}/${token}/claim`, { method: 'POST', form });
    },
    onSuccess: () => {
      setProof(null);
      setAddMore(false);
      void q.refetch();
    },
  });

  if (q.isLoading) return <PageLoader label="Loading your order…" />;
  if (q.isError || !q.data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f5f7fc] p-6 text-center">
        <div className="max-w-md rounded-3xl bg-white p-8 shadow-md">
          <Icon name="link_off" className="text-[40px] text-outline" />
          <h1 className="mt-3 text-lg font-bold">Payment link not found</h1>
          <p className="mt-1 text-xs text-outline">Please ask the shop to send you a new link.</p>
        </div>
      </div>
    );
  }

  const { merchant, order, delivery, payment, installments, notice, documents } = q.data;
  const docBase = `/api/v1${base}/${token}`;
  const cur = order.currency;
  const amountNow = order.amountNow ?? order.balance;
  const paid = order.balance <= 0 || order.paymentStatus === 'PAID';
  const cancelled = order.status === 'CANCELLED';

  return (
    <div className="min-h-screen bg-[#f5f7fc] px-4 py-8">
      <div className="mx-auto max-w-md space-y-4">
        <div className="rounded-3xl bg-white p-6 shadow-lg ring-1 ring-outline-variant/15">
          <div className="flex items-start justify-between gap-3 border-b border-outline-variant/15 pb-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-primary">
                {merchant.logoUrl && <img src={merchant.logoUrl} alt="" className="h-8 w-8 rounded-lg object-contain ring-1 ring-outline-variant/20" />}
                <div>
                  <div>{merchant.name}</div>
                  {merchant.nameKm && <div className="font-khmer text-[11px] font-semibold normal-case text-on-surface-variant">{merchant.nameKm}</div>}
                </div>
              </div>
              <h1 className="mt-1 text-lg font-black text-on-surface">{kind === 'course' ? `Registration ${order.orderNumber}` : `Order ${order.orderNumber}`}</h1>
              <div className="text-xs text-outline">For {order.customerName}</div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-[10px] font-semibold uppercase text-outline">{q.data.test ? 'Total' : notice ? 'Fee' : paid ? 'Total' : installments ? 'Pay now' : 'To pay'}</div>
              <div className="font-metric-display text-2xl font-black text-primary">{money(notice || paid ? order.grandTotal : amountNow, cur)}</div>
              {!paid && installments && amountNow < order.balance && <div className="text-[10px] text-outline">of {money(order.balance, cur)} left</div>}
            </div>
          </div>

          <table className="mt-3 w-full text-xs">
            <tbody className="divide-y divide-outline-variant/10">
              {order.items.map((it, i) => (
                <tr key={i}>
                  <td className="whitespace-pre-line py-2 pr-2 text-on-surface">
                    {it.name} <span className="text-outline">× {it.quantity}</span>
                  </td>
                  <td className="py-2 text-right font-code-mono">{money(it.lineTotal, cur)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="text-on-surface-variant">
              {order.discountAmount > 0 && (
                <tr>
                  <td className="pt-2">{order.discountLabel || 'Discount'}</td>
                  <td className="pt-2 text-right font-code-mono">−{money(order.discountAmount, cur)}</td>
                </tr>
              )}
              {order.taxAmount > 0 && (
                <tr>
                  <td className="pt-1">Tax</td>
                  <td className="pt-1 text-right font-code-mono">{money(order.taxAmount, cur)}</td>
                </tr>
              )}
              {order.paidAmount > 0 && !paid && (
                <tr>
                  <td className="pt-1">Already paid</td>
                  <td className="pt-1 text-right font-code-mono">−{money(order.paidAmount, cur)}</td>
                </tr>
              )}
              <tr className="font-bold text-on-surface">
                <td className="pt-2">Total</td>
                <td className="pt-2 text-right font-code-mono">{money(order.grandTotal, cur)}</td>
              </tr>
            </tfoot>
          </table>
          {installments && (
            <div className="mt-4 rounded-2xl bg-surface-container-low/60 p-3">
              <div className="mb-1.5 text-[11px] font-bold uppercase text-outline">Payment plan / ការបង់រំលស់</div>
              {installments.map((i, idx) => (
                <div key={idx} className="flex items-center justify-between py-1 text-xs">
                  <span>
                    {i.label}
                    <span className="ml-1 text-[10px] text-outline">{i.dueDate ? `due ${new Date(i.dueDate).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : 'at registration'}</span>
                  </span>
                  <span className="flex items-center gap-1.5 font-code-mono">
                    {money(i.amount, cur)}
                    <span className={i.status === 'PAID' ? 'rounded-full bg-emerald-100 px-1.5 text-[10px] font-bold text-emerald-800' : i.overdue ? 'rounded-full bg-error-container px-1.5 text-[10px] font-bold text-error' : 'rounded-full bg-surface-container px-1.5 text-[10px] font-bold text-outline'}>
                      {i.status === 'PAID' ? 'Paid' : i.overdue ? 'Overdue' : i.status === 'PARTIAL' ? 'Part paid' : 'To pay'}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {(q.data.chatUrl || (order.holdUntil && !paid && !cancelled)) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-3xl bg-white p-4 text-xs shadow-md ring-1 ring-outline-variant/15">
            {order.holdUntil && !paid && !cancelled ? (
              <span className="flex items-center gap-1.5 font-semibold text-amber-800">
                <Icon name="schedule" className="text-[18px]" />
                Pay before {new Date(order.holdUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · សូមបង់មុនម៉ោង {new Date(order.holdUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            ) : (
              <span />
            )}
            {q.data.chatUrl && (
              <a href={q.data.chatUrl} className="flex items-center gap-1 font-bold text-primary hover:underline">
                <Icon name="forum" className="text-[18px]" /> Back to chat / ត្រឡប់ទៅឆាត
              </a>
            )}
          </div>
        )}

        {delivery && !cancelled && (
          <div className="rounded-3xl bg-white p-5 text-xs shadow-md ring-1 ring-outline-variant/15 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wide text-outline">
                <Icon name="local_shipping" className="text-[18px] text-primary" />
                <span>Delivery Status / ស្ថានភាពដឹកជញ្ជូន</span>
              </div>
              <span
                className={
                  delivery.status === 'RECEIVED' || delivery.status === 'COMPLETED'
                    ? 'rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800'
                    : delivery.status === 'SENT'
                      ? 'rounded-full bg-blue-100 px-2.5 py-0.5 text-[11px] font-bold text-blue-800'
                      : delivery.status === 'NOT_RECEIVED'
                        ? 'rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-bold text-rose-800'
                        : 'rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-800'
                }
              >
                {delivery.status === 'RECEIVED' || delivery.status === 'COMPLETED'
                  ? 'Delivered · បានដឹកដល់'
                  : delivery.status === 'SENT'
                    ? 'On the way · កំពុងដឹកជញ្ជូន'
                    : delivery.status === 'NOT_RECEIVED'
                      ? 'Delivery issue · មិនទាន់ទទួល'
                      : delivery.status === 'CONFIRMED'
                        ? 'Preparing · កំពុងរៀបចំ'
                        : 'Order received · បានទទួល'}
              </span>
            </div>

            {/* 3-step visual progress bar */}
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { label: 'Preparing', done: true },
                { label: 'On the way', done: ['SENT', 'RECEIVED', 'COMPLETED'].includes(delivery.status) },
                { label: 'Delivered', done: ['RECEIVED', 'COMPLETED'].includes(delivery.status) },
              ].map((step) => (
                <div key={step.label} className="space-y-1">
                  <div className={`h-1.5 rounded-full ${step.done ? 'bg-primary' : 'bg-slate-200'}`} />
                  <div className={`text-[10px] font-semibold ${step.done ? 'text-on-surface' : 'text-outline'}`}>
                    {step.label}
                  </div>
                </div>
              ))}
            </div>

            {delivery.trackingNumber && (
              <div className="flex items-center justify-between gap-2 rounded-2xl bg-slate-50 px-3.5 py-2.5 ring-1 ring-slate-200/80">
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold uppercase text-outline">Tracking # / លេខតាមដាន</div>
                  <div className="truncate font-code-mono text-sm font-extrabold text-on-surface">
                    {delivery.trackingNumber}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(delivery.trackingNumber!);
                    }
                    setCopiedTracking(true);
                    setTimeout(() => setCopiedTracking(false), 1800);
                  }}
                  className="shrink-0 rounded-xl bg-white px-3 py-1.5 text-[11px] font-bold text-primary shadow-sm ring-1 ring-slate-200 hover:bg-blue-50"
                >
                  {copiedTracking ? 'Copied!' : 'Copy'}
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 text-[11.5px]">
              {(delivery.courierName || delivery.method) && (
                <div className="rounded-xl bg-surface-container-low/70 px-3 py-2">
                  <div className="text-[10px] text-outline">Courier / Method</div>
                  <div className="font-semibold text-on-surface">
                    {delivery.courierName || delivery.method}
                  </div>
                </div>
              )}
              {(delivery.driverName || delivery.driverPhone) && (
                <div className="rounded-xl bg-surface-container-low/70 px-3 py-2">
                  <div className="text-[10px] text-outline">Driver / អ្នកដឹក</div>
                  <div className="font-semibold text-on-surface">
                    {delivery.driverName || 'Assigned'}
                    {delivery.driverPhone ? ` · ${delivery.driverPhone}` : ''}
                  </div>
                </div>
              )}
              {delivery.expectedAt && !delivery.deliveredAt && (
                <div className="rounded-xl bg-surface-container-low/70 px-3 py-2">
                  <div className="text-[10px] text-outline">Expected / ថ្ងៃមកដល់</div>
                  <div className="font-semibold text-on-surface">
                    {new Date(delivery.expectedAt).toLocaleDateString()}
                  </div>
                </div>
              )}
              {delivery.deliveredAt && (
                <div className="rounded-xl bg-emerald-50 px-3 py-2 text-emerald-900">
                  <div className="text-[10px] text-emerald-700">Delivered at</div>
                  <div className="font-semibold">
                    {new Date(delivery.deliveredAt).toLocaleString()}
                  </div>
                </div>
              )}
            </div>

            {delivery.deliveryIssue && (
              <div className="rounded-xl bg-rose-50 px-3 py-2 text-[11.5px] font-medium text-rose-800">
                Note: {delivery.deliveryIssue}
              </div>
            )}
          </div>
        )}

        {documents && (documents.invoice || documents.receipts.length > 0) && (
          <div className="space-y-1.5 rounded-3xl bg-white p-4 text-xs shadow-md ring-1 ring-outline-variant/15">
            <div className="text-[11px] font-bold uppercase text-outline">Your documents / ឯកសាររបស់អ្នក</div>
            {documents.invoice && (
              <a href={`${docBase}/invoice.pdf`} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between rounded-xl bg-surface-container-low px-3 py-2 font-semibold hover:bg-primary-fixed/50">
                <span className="flex items-center gap-2"><Icon name="receipt_long" className="text-[18px] text-primary" /> Invoice / វិក្កយបត្រ {order.orderNumber}</span>
                <Icon name="download" className="text-[16px] text-outline" />
              </a>
            )}
            {documents.receipts.map((r) => (
              <a key={r.id} href={`${docBase}/receipts/${r.id}.pdf`} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between rounded-xl bg-emerald-50 px-3 py-2 font-semibold text-emerald-900 hover:bg-emerald-100">
                <span className="flex items-center gap-2"><Icon name="task_alt" className="text-[18px]" /> Receipt / បង្កាន់ដៃ · {money(r.amount, cur)} · {new Date(r.date).toLocaleDateString()}</span>
                <Icon name="download" className="text-[16px]" />
              </a>
            ))}
          </div>
        )}

        {notice ? (
          <div className="rounded-3xl bg-sky-50 p-6 text-center text-sky-950 shadow-md ring-1 ring-sky-200">
            <Icon name={q.data.test ? 'science' : 'hourglass_top'} className="text-[36px] text-sky-600" />
            {q.data.test && <h2 className="mt-1 text-base font-black">Test payment link</h2>}
            <p className="mt-2 text-sm font-semibold">{notice}</p>
          </div>
        ) : cancelled ? (
          <div className="rounded-3xl bg-white p-6 text-center shadow-md">
            <Icon name="cancel" className="text-[36px] text-error" />
            <h2 className="mt-2 text-base font-bold">{kind === 'course' ? 'This registration was cancelled' : 'This order was cancelled'}</h2>
            <p className="mt-1 text-xs text-outline">Contact {merchant.name}{merchant.phone ? ` on ${merchant.phone}` : ''} if this is a mistake.</p>
          </div>
        ) : paid ? (
          <div className="rounded-3xl bg-emerald-50 p-6 text-center text-emerald-950 shadow-md ring-1 ring-emerald-200">
            <Icon name="check_circle" className="text-[44px] text-emerald-600" />
            <h2 className="mt-2 text-lg font-black">Payment Confirmed — Thank You!</h2>
            <p className="mt-1 text-xs text-emerald-800">{merchant.name} has received your payment for {order.orderNumber}.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex h-10 items-center gap-1.5 rounded-full bg-emerald-600 px-5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700"
              >
                <Icon name="print" className="text-[16px]" /> Print Receipt / Invoice
              </button>
              <a
                href={`${docBase}/invoice.pdf`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-10 items-center gap-1.5 rounded-full border border-emerald-300 bg-white px-5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
              >
                <Icon name="picture_as_pdf" className="text-[16px]" /> Download Invoice PDF
              </a>
            </div>
          </div>
        ) : (
          <div className="rounded-3xl bg-white p-6 text-center shadow-md ring-1 ring-outline-variant/15">
            {payment.mode === 'DYNAMIC_KHQR' && (
              <>
                <h2 className="text-sm font-bold">Scan with Bakong, ABA, ACLEDA, or any KHQR Bank App</h2>
                <p className="mt-0.5 text-[11px] text-outline">The exact amount {money(amountNow, cur)} is filled in automatically.</p>
                <div className="mt-2 flex flex-wrap justify-center gap-1.5 text-[10px] font-bold">
                  <span className="rounded-full bg-red-50 px-2.5 py-0.5 text-red-700">Bakong KHQR</span>
                  <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-sky-700">ABA Mobile</span>
                  <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-blue-700">ACLEDA / Wing</span>
                  {q.data.extraMethods?.some((m) => m.methodType === 'CARD_PROVIDER') && (
                    <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-indigo-700">Visa / Mastercard</span>
                  )}
                </div>
                {payment.qrDataUrl && <img src={payment.qrDataUrl} alt="KHQR payment code" className="mx-auto mt-4 h-64 w-64 rounded-2xl bg-white p-2 ring-1 ring-outline-variant/20" />}
                <div className="mt-2 text-xs font-semibold">
                  {payment.accountName} · {payment.bank}
                </div>
                <div className="mt-3 inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-semibold text-emerald-800">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
                  Waiting for payment… Screen updates automatically after you pay
                </div>
                {kind === 'order' && (
                  <div className="mt-2">
                    <button
                      type="button"
                      disabled={checkingNow}
                      onClick={() => void handleManualCheck()}
                      className="text-[11px] font-bold text-primary hover:underline disabled:opacity-50"
                    >
                      {checkingNow ? 'Checking payment status…' : 'Already scanned? Check payment status now'}
                    </button>
                  </div>
                )}
              </>
            )}
            {q.data.extraMethods && q.data.extraMethods.length > 0 && (
              <div className="mt-4 space-y-2 border-t border-outline-variant/15 pt-4 text-left">
                <div className="text-[10px] font-bold uppercase tracking-wider text-outline">Other Authorized Payment Methods (ABA / Bank / Visa Card)</div>
                {q.data.extraMethods.map((m) => (
                  <div key={m.id} className="rounded-xl bg-surface-container-low px-3 py-2 text-xs">
                    <div className="flex items-center justify-between font-bold text-on-surface">
                      <span>{m.providerName}</span>
                      <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                        {m.methodType === 'CARD_PROVIDER' ? 'Card / Online' : 'Bank Transfer'}
                      </span>
                    </div>
                    <div className="text-[11px] text-on-surface-variant">
                      {m.accountDisplayName}
                      {m.maskedAccountRef ? ` · ${m.maskedAccountRef}` : ''}
                    </div>
                    {m.notes && <div className="mt-0.5 text-[11px] text-outline">{m.notes}</div>}
                  </div>
                ))}
              </div>
            )}
            {payment.mode === 'STATIC_QR' && (
              <>
                <h2 className="text-sm font-bold">Scan and pay {money(amountNow, cur)}</h2>
                <p className="mt-0.5 text-[11px] text-outline">Please enter the amount yourself, and add {order.orderNumber} as the note.</p>
                <img src={payment.staticQrUrl} alt="Shop payment QR code" className="mx-auto mt-4 h-64 w-64 rounded-2xl object-contain ring-1 ring-outline-variant/20" />
                <div className="mt-2 text-xs font-semibold">
                  {payment.accountName} · {payment.bank}
                </div>
                {merchant.paymentNote && <p className="mt-2 rounded-xl bg-surface-container-low px-3 py-2 text-xs text-on-surface-variant">{merchant.paymentNote}</p>}
              </>
            )}
            {payment.mode === 'NONE' && (
              <>
                <Icon name="chat" className="text-[32px] text-primary" />
                <h2 className="mt-1 text-sm font-bold">Ask {merchant.name} how to pay</h2>
                <p className="mt-0.5 text-[11px] text-outline">QR payments aren't set up yet{merchant.phone ? ` — call ${merchant.phone}` : ''}.</p>
              </>
            )}

            <div className="mt-5 border-t border-outline-variant/15 pt-4 text-left">
              {order.paymentClaimedAt && !addMore ? (
                <div className="space-y-2">
                  <div className="flex items-start gap-2 rounded-2xl bg-amber-50 p-3 text-xs text-amber-900">
                    <Icon name="hourglass_top" className="text-[18px]" />
                    <span>
                      Thanks! {merchant.name} has been told you paid and will confirm shortly.
                      {order.proofsReceived ? ` We received ${order.proofsReceived} proof file${order.proofsReceived > 1 ? 's' : ''}.` : ''}
                    </span>
                  </div>
                  {(order.proofsReceived ?? 0) < 5 && (
                    <Btn size="sm" icon="upload_file" className="w-full" onClick={() => setAddMore(true)}>
                      {order.proofsReceived ? 'Upload another proof' : 'Upload proof of payment'}
                    </Btn>
                  )}
                </div>
              ) : (
                <form
                  className="space-y-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    claim.mutate();
                  }}
                >
                  <div className="text-xs font-bold">{order.paymentClaimedAt ? 'Add proof of payment' : 'Already paid?'}</div>
                  <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-outline-variant/60 bg-surface-container-low/40 px-3 py-3 text-xs hover:border-primary">
                    <Icon name={proof ? 'task' : 'upload_file'} className="text-[24px] text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{proof ? proof.name : 'Attach your payment screenshot or receipt'}</span>
                      <span className="block text-[10px] text-outline">{proof ? `${(proof.size / 1024).toFixed(0)} KB · tap to change` : 'Photo or PDF, up to 5 MB — helps the shop confirm faster'}</span>
                    </span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,application/pdf"
                      className="sr-only"
                      aria-label="Proof of payment"
                      onChange={(e) => setProof(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  {proof && proof.size > 5 * 1024 * 1024 && <p className="text-[11px] text-error">This file is larger than 5 MB.</p>}
                  <input value={payerName} onChange={(e) => setPayerName(e.target.value)} placeholder="Your name (optional)" maxLength={120} className="h-10 w-full rounded-xl border border-outline-variant/40 px-3 text-sm" />
                  <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Bank transaction ID (optional)" maxLength={120} className="h-10 w-full rounded-xl border border-outline-variant/40 px-3 text-sm" />
                  {claim.isError && <p className="text-[11px] text-error">{errorMessage(claim.error)}</p>}
                  <Btn
                    type="submit"
                    tone="primary"
                    size="md"
                    icon={order.paymentClaimedAt ? 'upload' : 'task_alt'}
                    className="h-10 w-full text-sm"
                    disabled={(order.paymentClaimedAt !== null && !proof) || (proof !== null && proof.size > 5 * 1024 * 1024)}
                    loading={claim.isPending}
                  >
                    {claim.isPending ? 'Sending…' : order.paymentClaimedAt ? 'Send proof' : "I've paid"}
                  </Btn>
                </form>
              )}
            </div>
          </div>
        )}
        {(() => {
          const s = merchant.socials;
          const links = [
            { url: s?.telegramGroupUrl, label: 'Join Telegram Group', icon: 'groups', cls: 'bg-sky-50 text-sky-700 hover:bg-sky-100' },
            { url: s?.telegramContactUrl, label: 'Chat on Telegram', icon: 'send', cls: 'bg-sky-50 text-sky-700 hover:bg-sky-100' },
            { url: s?.facebookGroupUrl, label: 'Join Facebook Group', icon: 'diversity_3', cls: 'bg-blue-50 text-blue-700 hover:bg-blue-100' },
            { url: s?.facebookPageUrl, label: 'Facebook Page', icon: 'public', cls: 'bg-blue-50 text-blue-700 hover:bg-blue-100' },
            { url: s?.messengerUrl, label: 'Messenger', icon: 'chat', cls: 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100' },
            { url: s?.whatsappUrl, label: 'WhatsApp', icon: 'call', cls: 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' },
            { url: s?.tiktokUrl, label: 'TikTok', icon: 'play_circle', cls: 'bg-slate-100 text-slate-800 hover:bg-slate-200' },
            { url: s?.websiteUrl, label: 'Website', icon: 'language', cls: 'bg-violet-50 text-violet-700 hover:bg-violet-100' },
          ].filter((l) => Boolean(l.url));
          if (!merchant.phone && !merchant.contactName && !merchant.email && links.length === 0) return null;
          return (
            <div className="rounded-3xl bg-white p-5 shadow-md ring-1 ring-outline-variant/15 space-y-3">
              <div className="text-[11px] font-bold uppercase tracking-wider text-outline">Contact Sales &amp; Join Group</div>
              {(merchant.contactName || merchant.phone || merchant.email) && (
                <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-on-surface">
                  {merchant.contactName && (
                    <span className="inline-flex items-center gap-1">
                      <Icon name="support_agent" className="text-[16px] text-primary" /> {merchant.contactName}
                    </span>
                  )}
                  {merchant.phone && (
                    <a href={`tel:${merchant.phone}`} className="inline-flex items-center gap-1 text-primary hover:underline">
                      <Icon name="call" className="text-[15px]" /> {merchant.phone}
                    </a>
                  )}
                  {merchant.email && (
                    <a href={`mailto:${merchant.email}`} className="inline-flex items-center gap-1 text-on-surface-variant hover:underline">
                      <Icon name="mail" className="text-[15px]" /> {merchant.email}
                    </a>
                  )}
                </div>
              )}
              {links.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {links.map((l) => (
                    <a
                      key={l.label}
                      href={l.url!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition ${l.cls}`}
                    >
                      <Icon name={l.icon} className="text-[15px]" /> {l.label}
                    </a>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
        <p className="text-center text-[10px] text-outline">Secure checkout by AutoBooks</p>
      </div>
    </div>
  );
}
