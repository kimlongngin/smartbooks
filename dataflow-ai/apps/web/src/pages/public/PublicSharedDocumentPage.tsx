import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { Icon, PageLoader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface PublicDocPayload {
  targetType: 'QUOTATION' | 'INVOICE';
  allowPdfDownload?: boolean;
  allowCustomerActions?: boolean;
  expiresAt?: string | null;
  documentVersion?: number;
  versionChanged?: boolean;
  company: {
    name: string;
    nameKm?: string | null;
    logoUrl?: string | null;
    primaryColor?: string;
    taxIdentifier?: string | null;
    phone?: string | null;
    email?: string | null;
    website?: string | null;
    address?: string | null;
    contactName?: string | null;
    socials?: {
      telegramContactUrl?: string | null;
      facebookPageUrl?: string | null;
      messengerUrl?: string | null;
      whatsappUrl?: string | null;
    };
  };
  customer?: {
    name?: string | null;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
  };
  document?: {
    number: string;
    title: string;
    docType: string;
    status: string;
    currency: string;
    subtotal: number;
    discountAmount: number;
    taxAmount: number;
    totalAmount: number;
    issuedAt: string | null;
    dueDate: string | null;
    validUntil: string | null;
    termsAndConditions: string | null;
    items: {
      name: string;
      description?: string | null;
      qty: number;
      unitPrice: number;
      discount?: number;
      lineTotal: number;
    }[];
    verifiedPaidAmount: number;
    outstandingBalance: number;
    paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID';
    verifiedPayments: {
      id: string;
      amount: number;
      currency: string;
      method: string;
      reference: string | null;
      paidAt: string;
    }[];
    paymentInstructions: {
      qr:
        | { mode: 'DYNAMIC_KHQR'; khqrPayload: string; expiresAt: string; accountName: string; bank: string }
        | { mode: 'STATIC_QR'; staticQrUrl: string; accountName: string; bank: string }
        | { mode: 'NONE' };
      bankAccounts: {
        id: string;
        methodType: string;
        providerName: string;
        accountDisplayName: string;
        accountOwnerName: string | null;
        maskedAccountRef: string | null;
        currency: string;
        staticQrUrl: string | null;
        notes: string | null;
      }[];
      paymentNote: string | null;
      bankName: string | null;
      accountName: string | null;
    } | null;
  };
  customerDecision?: {
    actionType: string;
    actorName: string | null;
    comment: string | null;
    documentVersion: number;
    createdAt: string;
  } | null;
  changeRequests?: {
    id: string;
    actorName: string | null;
    comment: string | null;
    createdAt: string;
  }[];
}

function fmtMoney(amount: number, currency = 'USD') {
  const sym = currency === 'KHR' ? '៛' : '$';
  if (currency === 'KHR') return `${Math.round(amount).toLocaleString()} ${sym}`;
  return `${sym}${Number(amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export default function PublicSharedDocumentPage() {
  const { token } = useParams<{ token: string }>();
  const qc = useQueryClient();

  const [khqrDataUrl, setKhqrDataUrl] = useState<string | null>(null);

  // Customer quotation action state
  const [activeAction, setActiveAction] = useState<'ACCEPT' | 'REJECT' | 'REQUEST_CHANGES' | null>(null);
  const [signerName, setSignerName] = useState('');
  const [signerEmail, setSignerEmail] = useState('');
  const [signerPhone, setSignerPhone] = useState('');
  const [comment, setComment] = useState('');
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Prevent token leakage via Referer header & search-engine indexing
  useEffect(() => {
    const refMeta = document.createElement('meta');
    refMeta.name = 'referrer';
    refMeta.content = 'no-referrer';
    const robMeta = document.createElement('meta');
    robMeta.name = 'robots';
    robMeta.content = 'noindex, nofollow, noarchive';
    document.head.appendChild(refMeta);
    document.head.appendChild(robMeta);
    return () => {
      refMeta.remove();
      robMeta.remove();
    };
  }, []);

  const q = useQuery({
    queryKey: ['public-shared-document', token],
    queryFn: () => api<PublicDocPayload>(`/public/documents/${encodeURIComponent(token || '')}`),
    enabled: Boolean(token),
    retry: false,
  });

  // Render dynamic KHQR payload into a crisp QR image client-side
  const qrPayload =
    q.data?.document?.paymentInstructions?.qr?.mode === 'DYNAMIC_KHQR'
      ? q.data.document.paymentInstructions.qr.khqrPayload
      : null;

  useEffect(() => {
    let active = true;
    if (!qrPayload) {
      setKhqrDataUrl(null);
      return;
    }
    QRCode.toDataURL(qrPayload, { width: 260, margin: 1 })
      .then((url) => {
        if (active) setKhqrDataUrl(url);
      })
      .catch(() => {
        if (active) setKhqrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [qrPayload]);

  const respondMut = useMutation({
    mutationFn: (action: 'ACCEPT' | 'REJECT' | 'REQUEST_CHANGES') =>
      api<{ duplicate: boolean; pendingOrderNumber?: string | null }>(`/public/documents/${encodeURIComponent(token || '')}/respond`, {
        method: 'POST',
        body: {
          action,
          signerName: signerName.trim(),
          signerEmail: signerEmail.trim() || null,
          signerPhone: signerPhone.trim() || null,
          comment: comment.trim() || null,
          idempotencyKey: `${action}-${token?.slice(0, 10)}-${signerName.trim().toLowerCase()}`,
        },
      }),
    onSuccess: (res, action) => {
      setActionSuccess(
        action === 'ACCEPT'
          ? res.pendingOrderNumber
            ? `Thank you! Your order ${res.pendingOrderNumber} is booked. We will contact you to confirm delivery and payment.`
            : 'Thank you! Your acceptance has been recorded.'
          : action === 'REJECT'
            ? 'Your response has been recorded.'
            : 'Your change request has been sent to the sales team.',
      );
      setActiveAction(null);
      setComment('');
      qc.invalidateQueries({ queryKey: ['public-shared-document', token] });
    },
  });

  if (q.isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f5f7fc]">
        <PageLoader label="Loading document…" />
      </div>
    );
  }

  if (q.isError || !q.data) {
    const errMsg = q.isError ? errorMessage(q.error) : 'This document link is invalid or no longer available.';
    const isRevokedOrExpired = /revoked|expired|voided|replaced/i.test(errMsg);
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f5f7fc] p-6">
        <div className="max-w-md rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-50 text-rose-600">
            <Icon name={isRevokedOrExpired ? 'link_off' : 'lock'} className="text-[30px]" />
          </div>
          <h1 className="mt-4 text-lg font-black text-slate-900">
            {isRevokedOrExpired ? 'Link Unavailable' : 'Invalid Document Link'}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600">{errMsg}</p>
          <p className="mt-4 text-[11px] text-slate-400">
            Please contact the company that sent this link to request a new secure link.
          </p>
        </div>
      </div>
    );
  }

  const data = q.data;
  const { company } = data;
  const initials = (company.name || 'CO')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

  const doc = data.document!;
  const isQuote = data.targetType === 'QUOTATION';
  const payStatusCls =
    doc.paymentStatus === 'PAID'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : doc.paymentStatus === 'PARTIAL'
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-rose-50 text-rose-700 border-rose-200';

  const quoteStatusCls =
    data.customerDecision?.actionType === 'ACCEPTED' || doc.status === 'ACCEPTED'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : data.customerDecision?.actionType === 'REJECTED' || doc.status === 'REJECTED'
        ? 'bg-rose-50 text-rose-700 border-rose-200'
        : 'bg-blue-50 text-blue-700 border-blue-200';

  return (
    <div className="min-h-screen bg-[#f5f7fc] px-3 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-3xl space-y-4">
        {/* Top Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <Icon name="verified_user" className="text-[17px] text-emerald-600" />
            <span>
              Secure {isQuote ? 'Quotation' : 'Invoice'} from <strong className="text-slate-900">{company.name}</strong>
            </span>
          </div>
          <div className="flex items-center gap-2">
            {data.allowPdfDownload && (
              <a
                href={`/api/v1/public/documents/${encodeURIComponent(token || '')}/pdf`}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-xs font-bold text-white shadow-sm hover:bg-blue-700"
              >
                <Icon name="picture_as_pdf" className="text-[16px]" />
                Download PDF
              </a>
            )}
          </div>
        </div>

        {/* Version Changed Notice */}
        {data.versionChanged && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <Icon name="warning" className="mt-0.5 shrink-0 text-[18px] text-amber-600" />
            <div>
              <strong>Document Updated:</strong> This {isQuote ? 'quotation' : 'invoice'} was modified after this link was created. Please contact <strong>{company.name}</strong> for an updated link before confirming.
            </div>
          </div>
        )}

        {/* Main Document Paper Card */}
        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          {/* Header */}
          <div className="flex flex-col justify-between gap-4 border-b border-slate-100 p-6 sm:flex-row sm:items-start">
            <div className="flex items-start gap-3.5">
              {company.logoUrl ? (
                <img src={company.logoUrl} alt={company.name} className="h-14 w-14 shrink-0 rounded-2xl border border-slate-200 bg-white object-contain p-1.5" />
              ) : (
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-blue-600 text-base font-black text-white">
                  {initials}
                </div>
              )}
              <div>
                <div className="text-base font-black text-slate-900">{company.name}</div>
                {company.nameKm && <div className="font-khmer text-xs font-semibold text-slate-600">{company.nameKm}</div>}
                {company.address && <div className="mt-1 text-xs text-slate-500">{company.address}</div>}
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                  {company.phone && (
                    <a href={`tel:${company.phone}`} className="font-medium text-blue-600 hover:underline">
                      {company.phone}
                    </a>
                  )}
                  {company.email && <span>{company.email}</span>}
                  {company.taxIdentifier && <span>TIN: {company.taxIdentifier}</span>}
                </div>
              </div>
            </div>

            <div className="sm:text-right">
              <div className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-700 border-slate-200 bg-slate-50">
                {isQuote ? 'Quotation' : 'Invoice'}
              </div>
              <div className="mt-1.5 font-code-mono text-lg font-black text-slate-900">{doc.number}</div>
              <div className="mt-1.5">
                {isQuote ? (
                  <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${quoteStatusCls}`}>
                    {data.customerDecision?.actionType || doc.status}
                  </span>
                ) : (
                  <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${payStatusCls}`}>
                    {doc.paymentStatus === 'PAID'
                      ? 'Paid in Full'
                      : doc.paymentStatus === 'PARTIAL'
                        ? 'Partially Paid'
                        : 'Unpaid'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Bill To + Dates */}
          <div className="grid grid-cols-1 gap-4 border-b border-slate-100 bg-slate-50/60 px-6 py-4 text-xs sm:grid-cols-2">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {isQuote ? 'Prepared For' : 'Bill To'}
              </div>
              <div className="mt-1 text-sm font-bold text-slate-900">{data.customer?.name || 'Valued Customer'}</div>
              {data.customer?.phone && <div className="text-slate-600">{data.customer.phone}</div>}
              {data.customer?.email && <div className="text-slate-600">{data.customer.email}</div>}
              {data.customer?.address && <div className="text-slate-500">{data.customer.address}</div>}
            </div>

            <div className="space-y-1 sm:text-right">
              <div className="flex justify-between gap-4 sm:justify-end">
                <span className="text-slate-500">Issued Date:</span>
                <span className="font-semibold text-slate-900">{fmtDate(doc.issuedAt)}</span>
              </div>
              {isQuote ? (
                <div className="flex justify-between gap-4 sm:justify-end">
                  <span className="text-slate-500">Valid Until:</span>
                  <span className="font-semibold text-slate-900">{fmtDate(doc.validUntil)}</span>
                </div>
              ) : (
                <div className="flex justify-between gap-4 sm:justify-end">
                  <span className="text-slate-500">Due Date:</span>
                  <span className="font-semibold text-slate-900">{fmtDate(doc.dueDate)}</span>
                </div>
              )}
              <div className="flex justify-between gap-4 sm:justify-end">
                <span className="text-slate-500">Currency:</span>
                <span className="font-code-mono font-semibold text-slate-900">{doc.currency}</span>
              </div>
            </div>
          </div>

          {/* Line Items */}
          <div className="overflow-x-auto px-6 py-4">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-3">Item / Description</th>
                  <th className="py-2 px-2 text-right">Qty</th>
                  <th className="py-2 px-2 text-right">Unit Price</th>
                  <th className="py-2 pl-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {doc.items.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-slate-400">
                      See total summary below.
                    </td>
                  </tr>
                ) : (
                  doc.items.map((it, i) => (
                    <tr key={`${it.name}-${i}`}>
                      <td className="py-3 pr-3">
                        <div className="font-semibold text-slate-900">{it.name}</div>
                        {it.description && <div className="text-[11px] text-slate-500">{it.description}</div>}
                      </td>
                      <td className="py-3 px-2 text-right font-code-mono text-slate-700">{it.qty}</td>
                      <td className="py-3 px-2 text-right font-code-mono text-slate-700">
                        {fmtMoney(it.unitPrice, doc.currency)}
                      </td>
                      <td className="py-3 pl-2 text-right font-code-mono font-semibold text-slate-900">
                        {fmtMoney(it.lineTotal, doc.currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Totals Summary */}
          <div className="border-t border-slate-100 bg-slate-50/60 px-6 py-4">
            <div className="ml-auto max-w-xs space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal</span>
                <span className="font-code-mono">{fmtMoney(doc.subtotal, doc.currency)}</span>
              </div>
              {doc.discountAmount > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>Discount</span>
                  <span className="font-code-mono">-{fmtMoney(doc.discountAmount, doc.currency)}</span>
                </div>
              )}
              {doc.taxAmount > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Tax</span>
                  <span className="font-code-mono">{fmtMoney(doc.taxAmount, doc.currency)}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-black text-slate-900">
                <span>Total Amount</span>
                <span className="font-code-mono text-blue-700">{fmtMoney(doc.totalAmount, doc.currency)}</span>
              </div>

              {!isQuote && (
                <>
                  <div className="flex justify-between pt-1 text-emerald-700">
                    <span>Verified Amount Paid</span>
                    <span className="font-code-mono font-bold">{fmtMoney(doc.verifiedPaidAmount, doc.currency)}</span>
                  </div>
                  <div className="flex justify-between rounded-xl bg-white px-3 py-2 text-sm font-black text-slate-900 ring-1 ring-slate-200">
                    <span>Outstanding Balance</span>
                    <span className="font-code-mono text-rose-600">{fmtMoney(doc.outstandingBalance, doc.currency)}</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Terms & Conditions */}
          {doc.termsAndConditions && (
            <div className="border-t border-slate-100 px-6 py-4 text-xs">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Terms & Notes</div>
              <p className="mt-1 whitespace-pre-line leading-relaxed text-slate-600">{doc.termsAndConditions}</p>
            </div>
          )}
        </div>

        {/* QUOTATION: Customer Approval / Change Request Section */}
        {isQuote && (
          <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            {actionSuccess && (
              <div className="mb-4 flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-900">
                <Icon name="check_circle" className="text-[18px] text-emerald-600" />
                {actionSuccess}
              </div>
            )}

            {data.customerDecision ? (
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
                    data.customerDecision.actionType === 'ACCEPTED'
                      ? 'bg-emerald-50 text-emerald-600'
                      : 'bg-rose-50 text-rose-600'
                  }`}
                >
                  <Icon
                    name={data.customerDecision.actionType === 'ACCEPTED' ? 'task_alt' : 'cancel'}
                    className="text-[22px]"
                  />
                </div>
                <div className="text-xs">
                  <div className="text-sm font-black text-slate-900">
                    Quotation {data.customerDecision.actionType === 'ACCEPTED' ? 'Accepted' : 'Declined'}
                  </div>
                  <p className="mt-0.5 text-slate-600">
                    Recorded by <strong>{data.customerDecision.actorName || 'Customer'}</strong> on{' '}
                    {new Date(data.customerDecision.createdAt).toLocaleString()} (v{data.customerDecision.documentVersion}).
                  </p>
                  {data.customerDecision.comment && (
                    <p className="mt-1.5 rounded-xl bg-slate-50 px-3 py-2 text-slate-700">
                      “{data.customerDecision.comment}”
                    </p>
                  )}
                </div>
              </div>
            ) : data.allowCustomerActions && !data.versionChanged ? (
              <div className="space-y-4">
                <div>
                  <h2 className="text-sm font-black text-slate-900">Respond to Quotation</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Review the items and terms above. Viewing this page does not accept the quotation until you confirm below.
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveAction('ACCEPT')}
                    className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold transition-colors ${
                      activeAction === 'ACCEPT'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                    }`}
                  >
                    <Icon name="check_circle" className="text-[17px]" />
                    Accept Quotation
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveAction('REQUEST_CHANGES')}
                    className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold transition-colors ${
                      activeAction === 'REQUEST_CHANGES'
                        ? 'bg-amber-600 text-white'
                        : 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                    }`}
                  >
                    <Icon name="edit_note" className="text-[17px]" />
                    Request Changes
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveAction('REJECT')}
                    className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold transition-colors ${
                      activeAction === 'REJECT'
                        ? 'bg-rose-600 text-white'
                        : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                    }`}
                  >
                    <Icon name="cancel" className="text-[17px]" />
                    Decline
                  </button>
                </div>

                {activeAction && (
                  <form
                    className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-xs"
                    onSubmit={(e) => {
                      e.preventDefault();
                      respondMut.mutate(activeAction);
                    }}
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="font-bold text-slate-800">Your Full Name *</label>
                        <input
                          required
                          value={signerName}
                          onChange={(e) => setSignerName(e.target.value)}
                          placeholder="Full name"
                          className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-slate-900"
                        />
                      </div>
                      <div>
                        <label className="font-bold text-slate-800">Phone / Email (optional)</label>
                        <input
                          value={signerPhone}
                          onChange={(e) => setSignerPhone(e.target.value)}
                          placeholder="+855 12 345 678"
                          className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-slate-900"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="font-bold text-slate-800">
                        {activeAction === 'REQUEST_CHANGES'
                          ? 'Requested Changes *'
                          : activeAction === 'REJECT'
                            ? 'Reason for Declining (optional)'
                            : 'Confirmation Note (optional)'}
                      </label>
                      <textarea
                        rows={3}
                        required={activeAction === 'REQUEST_CHANGES'}
                        value={comment}
                        onChange={(e) => setComment(e.target.value)}
                        placeholder={
                          activeAction === 'REQUEST_CHANGES'
                            ? 'Describe the quantities, items, or delivery dates you would like adjusted…'
                            : 'Optional note…'
                        }
                        className="mt-1 w-full rounded-xl border border-slate-200 bg-white p-3 text-slate-900"
                      />
                    </div>
                    {respondMut.isError && <p className="text-rose-600">{errorMessage(respondMut.error)}</p>}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setActiveAction(null)}
                        className="h-9 rounded-xl border border-slate-200 bg-white px-3.5 font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={respondMut.isPending}
                        className="h-9 rounded-xl bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        {respondMut.isPending ? 'Submitting…' : 'Confirm & Submit'}
                      </button>
                    </div>
                  </form>
                )}

                {data.changeRequests && data.changeRequests.length > 0 && (
                  <div className="border-t border-slate-100 pt-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Previous Change Requests
                    </div>
                    <div className="mt-2 space-y-2">
                      {data.changeRequests.map((cr) => (
                        <div key={cr.id} className="rounded-xl bg-amber-50/70 px-3 py-2 text-xs text-amber-950">
                          <span className="font-bold">{cr.actorName || 'Customer'}:</span> {cr.comment}{' '}
                          <span className="text-[10px] text-amber-700">({new Date(cr.createdAt).toLocaleString()})</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}

        {/* INVOICE: Company-Specific Payment Instructions & Verified Payment History */}
        {!isQuote && (
          <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-sm font-black text-slate-900">
              {doc.paymentStatus === 'PAID' ? 'Payment Verified' : 'Authorized Payment Instructions'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {doc.paymentStatus === 'PAID'
                ? 'This invoice has been paid in full and verified by the merchant.'
                : `Pay directly to ${company.name} using the authorized payment details below. Payment status updates once verified by ${company.name}.`}
            </p>

            {doc.paymentStatus !== 'PAID' && doc.paymentInstructions && (
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {doc.paymentInstructions.qr.mode !== 'NONE' && (
                  <div className="flex flex-col items-center rounded-2xl border border-slate-200 bg-slate-50 p-4 text-center">
                    <div className="text-xs font-bold text-slate-900">{doc.paymentInstructions.qr.bank}</div>
                    <div className="text-[11px] text-slate-500">{doc.paymentInstructions.qr.accountName}</div>
                    {doc.paymentInstructions.qr.mode === 'DYNAMIC_KHQR' && khqrDataUrl ? (
                      <img src={khqrDataUrl} alt="Company KHQR" className="mt-3 h-48 w-48 rounded-xl border border-slate-200 bg-white p-2" />
                    ) : doc.paymentInstructions.qr.mode === 'STATIC_QR' ? (
                      <img
                        src={doc.paymentInstructions.qr.staticQrUrl}
                        alt="Company Payment QR"
                        className="mt-3 h-48 w-48 rounded-xl border border-slate-200 bg-white object-contain p-2"
                      />
                    ) : null}
                    <div className="mt-2 font-code-mono text-xs font-bold text-blue-700">
                      Amount Due: {fmtMoney(doc.outstandingBalance, doc.currency)}
                    </div>
                  </div>
                )}

                {doc.paymentInstructions.bankAccounts.length > 0 && (
                  <div className="space-y-2.5">
                    {doc.paymentInstructions.bankAccounts.map((acc) => (
                      <div key={acc.id} className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
                        <div className="font-bold text-slate-900">{acc.providerName}</div>
                        <div className="text-slate-700">{acc.accountDisplayName}</div>
                        {acc.accountOwnerName && <div className="text-[11px] text-slate-500">Account Name: {acc.accountOwnerName}</div>}
                        {acc.maskedAccountRef && (
                          <div className="mt-1 font-code-mono text-[11px] font-semibold text-slate-800">{acc.maskedAccountRef}</div>
                        )}
                        {acc.notes && <div className="mt-1 text-[11px] text-slate-500">{acc.notes}</div>}
                      </div>
                    ))}
                    {doc.paymentInstructions.paymentNote && (
                      <p className="text-[11px] text-slate-500">{doc.paymentInstructions.paymentNote}</p>
                    )}
                  </div>
                )}
              </div>
            )}

            {doc.verifiedPayments.length > 0 && (
              <div className="mt-5 border-t border-slate-100 pt-4">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Verified Payments Received
                </div>
                <div className="mt-2 space-y-2">
                  {doc.verifiedPayments.map((vp) => (
                    <div key={vp.id} className="flex items-center justify-between rounded-xl bg-emerald-50/60 px-3 py-2 text-xs">
                      <div>
                        <span className="font-bold text-emerald-900">{vp.method}</span>
                        {vp.reference && <span className="ml-2 font-code-mono text-[11px] text-emerald-700">Ref: {vp.reference}</span>}
                        <div className="text-[10px] text-emerald-700">{new Date(vp.paidAt).toLocaleString()}</div>
                      </div>
                      <span className="font-code-mono font-black text-emerald-800">{fmtMoney(vp.amount, vp.currency)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
