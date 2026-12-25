import { VatChoice } from '@/components/commerce/VatChoice';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { MoneyAccountSelect } from './MoneyAccountSelect';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useI18n } from '@/lib/i18n';
import { api, authHeaders, errorMessage } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { toast } from '@/stores';
import { EmptyState, Icon, Modal, Skeleton } from '@/components/ui';
import { OrderDetailDrawer } from '@/components/commerce/OrderDetailDrawer';

/**
 * Quotations tab (Sales & Commerce): every quotation by step, Draft → Sent → Waiting for sale → Sold → Closed.
 * A customer accepting on the share link makes a pending order; "Make the sale" confirms it (stock + invoice) and
 * takes a deposit or full payment. The same quotations show on the customer's CRM opportunity.
 */

type Step = 'DRAFT' | 'SENT' | 'WAITING' | 'SOLD' | 'CLOSED';
type QLine = { productId?: string | null; name: string; quantity: number; unitPrice: number; lineTotal?: number };
type Person = { name: string | null; comment: string | null; at: string } | null;
export type QView = {
  id: string;
  quoteNumber: string;
  status: string;
  step: Step;
  currency: string;
  items: QLine[];
  subtotal: number;
  taxRatePct: number;
  taxAmount: number;
  grandTotal: number;
  validUntil: string | null;
  isExpired: boolean;
  notes: string | null;
  sentAt: string | null;
  decidedAt: string | null;
  rejectReason: string | null;
  createdAt: string;
  createdByName: string | null;
  customer: { id: string; name: string; phone: string | null; email: string | null } | null;
  opportunity: { id: string; title: string; owner: string | null; stage: string };
  hasShareLink: boolean;
  online: { viewedAt: string | null; accepted: Person; rejected: Person; changeRequest: Person };
  order: { id: string; orderNumber: string; status: string; paymentStatus: string; paidAmount: number; grandTotal: number; balance: number; invoiceDocumentId: string | null } | null;
  canEdit: boolean;
  canSell: boolean;
};
type ListRes = { items: QView[]; counts: Record<Step, number>; totals: { waiting: number; sent: number } };

const STEP_META: Record<Step, { en: string; km: string; cls: string; icon: string }> = {
  DRAFT: { en: 'Draft', km: 'សេចក្តីព្រាង', cls: 'bg-slate-100 text-slate-700', icon: 'edit_note' },
  SENT: { en: 'Sent', km: 'បានផ្ញើ', cls: 'bg-blue-50 text-blue-700', icon: 'send' },
  WAITING: { en: 'Waiting for sale', km: 'រង់ចាំលក់', cls: 'bg-amber-100 text-amber-800', icon: 'hourglass_top' },
  SOLD: { en: 'Sold', km: 'បានលក់', cls: 'bg-emerald-50 text-emerald-700', icon: 'task_alt' },
  CLOSED: { en: 'Closed', km: 'បានបិទ', cls: 'bg-slate-100 text-slate-500', icon: 'block' },
};

const STEP_HINT: Record<Step, { en: string; km: string }> = {
  DRAFT: { en: 'Make & send it', km: 'បង្កើត & ផ្ញើ' },
  SENT: { en: 'Customer is deciding', km: 'អតិថិជនកំពុងសម្រេច' },
  WAITING: { en: 'Accepted: make the sale', km: 'យល់ព្រម៖ ធ្វើការលក់' },
  SOLD: { en: 'Collect what is owed', km: 'ប្រមូលប្រាក់ជំពាក់' },
  CLOSED: { en: 'Said no / replaced', km: 'បដិសេធ / ជំនួស' },
};

const money = (n: number, cur = 'USD') =>
  cur === 'KHR' ? `${Math.round(n).toLocaleString()} ៛` : `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`);

const btn = 'inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-[14px] font-semibold transition-colors disabled:opacity-50';
const btnBig = 'inline-flex h-11 items-center gap-2 rounded-xl px-4 text-[15px] font-semibold shadow-sm transition-colors disabled:opacity-50';
const btnPrimary = cx(btn, 'bg-blue-600 text-white hover:bg-blue-700');
const btnGo = cx(btn, 'bg-emerald-600 text-white hover:bg-emerald-700');
const btnGhost = cx(btn, 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50');
const field = 'h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-[13px] outline-none focus:border-blue-500';

async function openPdf(path: string) {
  const win = window.open('', '_blank');
  const res = await fetch(`/api/v1${path}`, { credentials: 'same-origin', headers: authHeaders() });
  if (!res.ok) {
    win?.close();
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Could not open the PDF (${res.status})`);
  }
  const url = URL.createObjectURL(await res.blob());
  if (win) win.location.href = url;
  else window.location.href = url;
}

export default function QuotationsPanel() {
  const { lang } = useI18n();
  const km = lang === 'km';
  const t = (en: string, kh: string) => (km ? kh : en);
  const qc = useQueryClient();
  const [step, setStep] = useState<Step | 'ALL'>('ALL');
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState<{ quote: QView | null } | null>(null);
  const [selling, setSelling] = useState<QView | null>(null);
  const [searchParams] = useSearchParams();
  const [detailId, setDetailId] = useState<string | null>(() => searchParams.get('quote'));
  const [orderId, setOrderId] = useState<string | null>(null);
  const [shared, setShared] = useState<{ url: string; quote: QView } | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<QView | null>(null);

  const listQ = useQuery({
    queryKey: ['commerce', 'quotations', step, search],
    queryFn: () => api<ListRes>('/commerce/quotations', { query: { ...(step !== 'ALL' ? { step } : {}), ...(search.trim() ? { q: search.trim() } : {}) } }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['commerce', 'quotations'] });
  const onErr = (e: unknown) => toast.error(errorMessage(e));

  const share = useMutation({
    mutationFn: (q: QView) => api<{ shareUrl: string; quotation: QView }>(`/commerce/quotations/${q.id}/share-link`, { method: 'POST', body: {} }),
    onSuccess: (r) => (setShared({ url: r.shareUrl, quote: r.quotation }), refresh()),
    onError: onErr,
  });
  const send = useMutation({
    mutationFn: (q: QView) => api(`/commerce/quotations/${q.id}/send`, { method: 'POST', body: {} }),
    onSuccess: () => (toast.success(t('Marked as sent', 'បានសម្គាល់ថាបានផ្ញើ')), refresh()),
    onError: onErr,
  });
  const revise = useMutation({
    mutationFn: (q: QView) => api<{ quotation: QView }>(`/commerce/quotations/${q.id}/revise`, { method: 'POST', body: {} }),
    onSuccess: (r) => (toast.success(t(`New version ${r.quotation.quoteNumber} ready to edit`, `កំណែថ្មី ${r.quotation.quoteNumber}`)), refresh(), setEditor({ quote: r.quotation })),
    onError: onErr,
  });
  const reject = useMutation({
    mutationFn: (v: { q: QView; reason: string | null }) => api(`/commerce/quotations/${v.q.id}/reject`, { method: 'POST', body: { reason: v.reason } }),
    onSuccess: () => (toast.success(t('Marked as rejected', 'បានសម្គាល់ថាបដិសេធ')), setRejecting(null), refresh()),
    onError: onErr,
  });
  const pdf = useMutation({ mutationFn: (q: QView) => openPdf(`/commerce/quotations/${q.id}/pdf`), onError: onErr });

  const counts = listQ.data?.counts;
  const items = listQ.data?.items ?? [];

  const hint = (q: QView): { text: string; tone: 'muted' | 'warn' | 'good' | 'bad' } => {
    if (q.step === 'DRAFT') return { text: t('Not sent yet: share the link with the customer.', 'មិនទាន់ផ្ញើ៖ ចែករំលែកតំណទៅអតិថិជន។'), tone: 'muted' };
    if (q.step === 'SENT') {
      if (q.isExpired) return { text: t('Validity date passed: revise with current prices.', 'ផុតសុពលភាព៖ កែតម្លៃថ្មី។'), tone: 'bad' };
      if (q.online.changeRequest) return { text: `${t('Customer asked for changes', 'អតិថិជនស្នើកែ')}: “${q.online.changeRequest.comment ?? ''}”`, tone: 'warn' };
      if (q.online.viewedAt) return { text: `${t('Customer opened it', 'អតិថិជនបានបើកមើល')} ${fmtDateTime(q.online.viewedAt)}`, tone: 'muted' };
      return { text: t('Waiting for the customer to answer.', 'រង់ចាំអតិថិជនឆ្លើយ។'), tone: 'muted' };
    }
    if (q.step === 'WAITING') {
      const who = q.online.accepted?.name ? `${t('Accepted online by', 'យល់ព្រមតាមអនឡាញដោយ')} ${q.online.accepted.name}` : t('Customer accepted', 'អតិថិជនបានយល់ព្រម');
      return { text: `${who}. ${q.order ? `${t('Confirm order', 'បញ្ជាក់ការបញ្ជាទិញ')} ${q.order.orderNumber}` : t('Make the sale', 'ធ្វើការលក់')}.`, tone: 'warn' };
    }
    if (q.step === 'SOLD' && q.order) {
      return q.order.balance > 0.009
        ? { text: `${q.order.orderNumber} · ${t('paid', 'បានបង់')} ${money(q.order.paidAmount, q.currency)} · ${t('owes', 'នៅជំពាក់')} ${money(q.order.balance, q.currency)}`, tone: 'warn' }
        : { text: `${q.order.orderNumber} · ${t('paid in full', 'បង់គ្រប់')}`, tone: 'good' };
    }
    if (q.order?.status === 'CANCELLED') return { text: `${t('Order cancelled', 'បានលុបចោលការបញ្ជាទិញ')} ${q.order.orderNumber}`, tone: 'bad' };
    if (q.status === 'REJECTED') return { text: `${t('Rejected', 'បានបដិសេធ')}${q.rejectReason ? `: ${q.rejectReason}` : ''}`, tone: 'bad' };
    return { text: t('Replaced or expired', 'ត្រូវបានជំនួស ឬផុតកំណត់'), tone: 'muted' };
  };

  return (
    <div className="space-y-4">
      {/* Steps */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {(['ALL', 'DRAFT', 'SENT', 'WAITING', 'SOLD', 'CLOSED'] as const).map((s, idx) => {
          const meta = s === 'ALL' ? { en: 'All', km: 'ទាំងអស់', icon: 'request_quote', cls: '' } : STEP_META[s];
          const sub = s === 'ALL' ? { en: 'Every quotation', km: 'សម្រង់តម្លៃទាំងអស់' } : STEP_HINT[s];
          const n = s === 'ALL' ? (counts ? Object.values(counts).reduce((a, b) => a + b, 0) : null) : (counts?.[s] ?? null);
          const alert = s === 'WAITING' && (counts?.WAITING ?? 0) > 0;
          return (
            <button
              key={s}
              type="button"
              onClick={() => setStep(s)}
              className={cx(
                'relative flex flex-col gap-1 rounded-xl border p-3 text-left transition-colors',
                step === s ? 'border-blue-600 bg-blue-50 ring-1 ring-blue-600' : alert ? 'border-amber-300 bg-amber-50 hover:bg-amber-100' : 'border-slate-200 bg-white hover:bg-slate-50',
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-[14px] font-semibold text-slate-800">
                  {s !== 'ALL' && s !== 'CLOSED' ? (
                    <span className={cx('flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-bold', step === s ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600')}>{idx}</span>
                  ) : (
                    <Icon name={meta.icon} className="text-[18px]" />
                  )}
                  {km ? meta.km : meta.en}
                </span>
                <span className={cx('font-code-mono text-[17px] font-bold', alert ? 'text-amber-700' : 'text-slate-900')}>{n ?? '·'}</span>
              </span>
              <span className="text-[12px] text-slate-500">{km ? sub.km : sub.en}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3">
        <div className="relative min-w-[220px] flex-1">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-slate-400" />
          <input
            aria-label={t('Search quotations', 'ស្វែងរក')}
            className={cx(field, 'pl-9')}
            placeholder={t('Search by number, customer or phone', 'ស្វែងរកតាមលេខ អតិថិជន ឬទូរស័ព្ទ')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {listQ.data && (listQ.data.totals.waiting > 0 || listQ.data.totals.sent > 0) && (
          <div className="flex gap-3 text-[12.5px] text-slate-600">
            {listQ.data.totals.waiting > 0 && (
              <span>
                {t('Waiting for sale', 'រង់ចាំលក់')}: <b className="text-amber-700">{money(listQ.data.totals.waiting)}</b>
              </span>
            )}
            {listQ.data.totals.sent > 0 && (
              <span>
                {t('Out with customers', 'នៅអតិថិជន')}: <b>{money(listQ.data.totals.sent)}</b>
              </span>
            )}
          </div>
        )}
        <button type="button" className={btnPrimary} onClick={() => setEditor({ quote: null })}>
          <Icon name="add" className="text-[18px]" /> {t('New quotation', 'សម្រង់តម្លៃថ្មី')}
        </button>
      </div>

      {listQ.isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      ) : listQ.isError ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-[13px] text-red-700">{errorMessage(listQ.error)}</div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white">
          <EmptyState
            icon="request_quote"
            title={step === 'ALL' ? t('No quotations yet', 'មិនទាន់មានសម្រង់តម្លៃ') : t('Nothing at this step', 'គ្មាននៅជំហាននេះ')}
            description={t(
              'Make a quotation, share its link: the customer can accept it online and it comes back here as "Waiting for sale".',
              'បង្កើតសម្រង់តម្លៃ ហើយចែករំលែកតំណ៖ អតិថិជនអាចយល់ព្រមតាមអនឡាញ ហើយវានឹងមកទីនេះជា "រង់ចាំលក់"។',
            )}
            action={
              <button type="button" className={btnPrimary} onClick={() => setEditor({ quote: null })}>
                <Icon name="add" className="text-[18px]" /> {t('New quotation', 'សម្រង់តម្លៃថ្មី')}
              </button>
            }
          />
        </div>
      ) : (
        <ul className="space-y-2">
          {items.map((q) => {
            const meta = STEP_META[q.step];
            const h = hint(q);
            return (
              <li key={q.id} className={cx('rounded-2xl border bg-white p-4', q.step === 'WAITING' ? 'border-amber-300' : 'border-slate-200')}>
                <div className="flex flex-wrap items-start gap-3">
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setDetailId(q.id)}>
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="font-code-mono text-[14px] text-slate-900">{q.quoteNumber}</b>
                      <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-semibold', meta.cls)}>
                        <Icon name={meta.icon} className="text-[14px]" />
                        {km ? meta.km : meta.en}
                      </span>
                      <span className="truncate text-[14px] font-semibold text-slate-800">{q.customer?.name ?? t('No customer', 'គ្មានអតិថិជន')}</span>
                      {q.customer?.phone && <span className="text-[12.5px] text-slate-500">{q.customer.phone}</span>}
                    </div>
                    <div className="mt-1 truncate text-[12.5px] text-slate-500">
                      {q.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                      {q.validUntil && q.step !== 'SOLD' ? ` · ${t('valid until', 'សុពលភាពដល់')} ${fmtDate(q.validUntil)}` : ''}
                    </div>
                    <div
                      className={cx(
                        'mt-1.5 text-[12.5px] font-medium',
                        h.tone === 'warn' ? 'text-amber-700' : h.tone === 'good' ? 'text-emerald-700' : h.tone === 'bad' ? 'text-red-600' : 'text-slate-500',
                      )}
                    >
                      {h.text}
                    </div>
                  </button>
                  <div className="text-right">
                    <div className="font-code-mono text-[17px] font-bold text-slate-900">{money(q.grandTotal, q.currency)}</div>
                    <div className="text-[11.5px] text-slate-500">{fmtDate(q.createdAt)}</div>
                  </div>
                </div>
                {(() => {
                  const open = (q.step === 'DRAFT' || q.step === 'SENT') && !q.isExpired;
                  const next: { key: string; icon: string; label: string; run: () => void; go: boolean; busy?: boolean } | null =
                    q.step === 'DRAFT'
                      ? { key: 'share', icon: 'send', label: t('Send to customer', 'ផ្ញើទៅអតិថិជន'), run: () => share.mutate(q), go: false, busy: share.isPending }
                      : q.step === 'SENT' && q.isExpired
                        ? { key: 'revise', icon: 'content_copy', label: t('Revise with new prices', 'កែតម្លៃថ្មី'), run: () => revise.mutate(q), go: false, busy: revise.isPending }
                        : q.step === 'SENT'
                          ? { key: 'accept', icon: 'handshake', label: t('Customer accepted → Make the sale', 'អតិថិជនយល់ព្រម → ធ្វើការលក់'), run: () => setSelling(q), go: true }
                          : q.step === 'WAITING'
                            ? { key: 'sell', icon: 'point_of_sale', label: t('Make the sale', 'ធ្វើការលក់'), run: () => setSelling(q), go: true }
                            : q.step === 'SOLD' && q.order && q.order.balance > 0.009
                              ? { key: 'collect', icon: 'payments', label: `${t('Collect payment', 'ទទួលការបង់ប្រាក់')} ${money(q.order.balance, q.currency)}`, run: () => setSelling(q), go: true }
                              : null;
                  const more: { key: string; icon: string; label: string; run: () => void; danger?: boolean }[] = [];
                  if (q.canEdit) more.push({ key: 'edit', icon: 'edit', label: t('Edit', 'កែ'), run: () => setEditor({ quote: q }) });
                  if (open && next?.key !== 'share') more.push({ key: 'share', icon: 'share', label: q.hasShareLink ? t('Share the link again', 'ចែករំលែកតំណម្តងទៀត') : t('Share link', 'ចែករំលែកតំណ'), run: () => share.mutate(q) });
                  if (open && next?.key !== 'accept') more.push({ key: 'accept', icon: 'handshake', label: t('Customer accepted → make the sale', 'អតិថិជនយល់ព្រម → លក់'), run: () => setSelling(q) });
                  if (q.step === 'DRAFT') more.push({ key: 'sent', icon: 'mark_email_read', label: t('Mark as sent (sent another way)', 'សម្គាល់ថាបានផ្ញើ (តាមវិធីផ្សេង)'), run: () => send.mutate(q) });
                  more.push({ key: 'pdf', icon: 'picture_as_pdf', label: t('Open PDF', 'បើក PDF'), run: () => pdf.mutate(q) });
                  if ((q.step === 'SENT' || q.step === 'CLOSED' || (q.step === 'WAITING' && !q.order)) && next?.key !== 'revise')
                    more.push({ key: 'revise', icon: 'content_copy', label: t('Revise (make a new version)', 'កែកំណែថ្មី'), run: () => revise.mutate(q) });
                  if (q.step === 'SENT' || (q.step === 'WAITING' && !q.order)) more.push({ key: 'reject', icon: 'thumb_down', label: t('Customer said no', 'អតិថិជនបដិសេធ'), run: () => setRejecting(q), danger: true });
                  return (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {next && (
                        <button type="button" disabled={next.busy} className={cx(btnBig, next.go ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-blue-600 text-white hover:bg-blue-700')} onClick={next.run}>
                          <Icon name={next.icon} className="text-[19px]" /> {next.label}
                        </button>
                      )}
                      {q.order && (
                        <button type="button" className={btnGhost} onClick={() => setOrderId(q.order!.id)}>
                          <Icon name="receipt_long" className="text-[17px]" /> {q.order.orderNumber}
                        </button>
                      )}
                      <div className="relative">
                        <button type="button" className={btnGhost} aria-haspopup="menu" aria-expanded={menuFor === q.id} onClick={() => setMenuFor(menuFor === q.id ? null : q.id)}>
                          <Icon name="more_horiz" className="text-[18px]" /> {t('More', 'ច្រើនទៀត')}
                        </button>
                        {menuFor === q.id && (
                          <>
                            <div className="fixed inset-0 z-30" onClick={() => setMenuFor(null)} />
                            <div role="menu" className="absolute left-0 top-full z-40 mt-1.5 w-72 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
                              {more.map((m) => (
                                <button
                                  key={m.key}
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setMenuFor(null);
                                    m.run();
                                  }}
                                  className={cx('flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[14px] font-medium', m.danger ? 'text-red-600 hover:bg-red-50' : 'text-slate-700 hover:bg-slate-50')}
                                >
                                  <Icon name={m.icon} className="text-[19px]" /> {m.label}
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </li>
            );
          })}
        </ul>
      )}

      {editor && <QuotationEditor quote={editor.quote} onClose={() => setEditor(null)} onSaved={(q, andShare) => (setEditor(null), refresh(), andShare && share.mutate(q))} />}
      {selling && <SellModal quote={selling} onClose={() => setSelling(null)} onDone={(oid) => (setSelling(null), refresh(), qc.invalidateQueries({ queryKey: ['commerce'] }), setOrderId(oid))} />}
      {detailId && (
        <QuotationDetail
          id={detailId}
          onClose={() => setDetailId(null)}
          onOpenOrder={(oid) => (setDetailId(null), setOrderId(oid))}
        />
      )}
      {shared && <ShareModal url={shared.url} quote={shared.quote} onClose={() => setShared(null)} />}
      {rejecting && <RejectModal quote={rejecting} busy={reject.isPending} onClose={() => setRejecting(null)} onConfirm={(reason) => reject.mutate({ q: rejecting, reason })} />}
      <OrderDetailDrawer orderId={orderId} onClose={() => setOrderId(null)} />
    </div>
  );
}

// ───────────────────────── New / edit ─────────────────────────

type CustomerLite = { id: string; name: string; phone: string | null };
type ProductLite = { id: string; name: string; nameKm?: string | null; sku: string; sellingPrice: number; discountAmount: number; currency: string; stockQty: number; trackInventory: boolean; unit?: string | null };

function QuotationEditor({ quote, onClose, onSaved }: { quote: QView | null; onClose: () => void; onSaved: (q: QView, andShare: boolean) => void }) {
  const { lang } = useI18n();
  const km = lang === 'km';
  const t = (en: string, kh: string) => (km ? kh : en);
  const isNew = !quote;
  const [customerId, setCustomerId] = useState(quote?.customer?.id ?? '');
  const [custSearch, setCustSearch] = useState('');
  const [newCust, setNewCust] = useState<{ name: string; phone: string } | null>(null);
  const [lines, setLines] = useState<QLine[]>(quote?.items.map((i) => ({ productId: i.productId ?? null, name: i.name, quantity: i.quantity, unitPrice: i.unitPrice })) ?? []);
  const [prodSearch, setProdSearch] = useState('');
  const [pickOpen, setPickOpen] = useState(false);
  const [tax, setTax] = useState(quote?.taxRatePct ?? 10);
  const [validUntil, setValidUntil] = useState((quote?.validUntil ?? new Date(Date.now() + 14 * 86400_000).toISOString()).slice(0, 10));
  const [notes, setNotes] = useState(quote?.notes ?? '');
  const [title, setTitle] = useState('');

  const customersQ = useQuery({ queryKey: ['commerce', 'customers'], queryFn: () => api<{ items: CustomerLite[] }>('/commerce/customers'), enabled: isNew });
  const productsQ = useQuery({
    queryKey: ['commerce', 'products', 'quote-pick', prodSearch],
    queryFn: () => api<{ items: ProductLite[] }>('/commerce/products', { query: prodSearch.trim() ? { q: prodSearch.trim() } : {} }),
  });
  const customers = (customersQ.data?.items ?? []).filter((c) => !custSearch.trim() || `${c.name} ${c.phone ?? ''}`.toLowerCase().includes(custSearch.trim().toLowerCase()));
  const chosen = customersQ.data?.items.find((c) => c.id === customerId) ?? (quote?.customer ? { id: quote.customer.id, name: quote.customer.name, phone: quote.customer.phone } : null);

  const subtotal = lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  const total = subtotal + (subtotal * tax) / 100;

  const save = useMutation({
    mutationFn: async (andShare: boolean) => {
      const items = lines.filter((l) => l.name.trim() && l.quantity > 0).map((l) => ({ ...l, name: l.name.trim() }));
      if (!items.length) throw new Error(t('Add at least one item.', 'សូមបន្ថែមទំនិញយ៉ាងហោចណាស់មួយ។'));
      if (isNew) {
        let cid = customerId;
        if (newCust) {
          if (!newCust.name.trim()) throw new Error(t('Type the customer name.', 'សូមវាយឈ្មោះអតិថិជន។'));
          const c = await api<{ customer?: { id: string }; id?: string }>('/commerce/customers', { method: 'POST', body: { name: newCust.name.trim(), phone: newCust.phone.trim() || null } });
          cid = c.customer?.id ?? c.id ?? '';
        }
        if (!cid) throw new Error(t('Choose a customer.', 'សូមជ្រើសរើសអតិថិជន។'));
        const r = await api<{ quotation: QView }>('/commerce/quotations', {
          method: 'POST',
          body: { customerId: cid, title: title.trim() || null, items, taxRatePct: tax, validUntil, notes: notes.trim() || null },
        });
        return { q: r.quotation, andShare };
      }
      const r = await api<{ quotation: QView }>(`/commerce/quotations/${quote!.id}`, { method: 'PATCH', body: { items, taxRatePct: tax, validUntil, notes: notes.trim() || null } });
      return { q: r.quotation, andShare };
    },
    onSuccess: ({ q, andShare }) => {
      toast.success(isNew ? t(`Quotation ${q.quoteNumber} saved`, `បានរក្សាទុក ${q.quoteNumber}`) : t('Quotation updated', 'បានកែសម្រង់តម្លៃ'));
      onSaved(q, andShare);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const setLine = (i: number, patch: Partial<QLine>) => setLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={isNew ? t('New quotation', 'សម្រង់តម្លៃថ្មី') : `${t('Edit', 'កែ')} ${quote!.quoteNumber}`}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="text-[13px] text-slate-600">
            {t('Total', 'សរុប')}: <b className="font-code-mono text-[16px] text-slate-900">{money(total, quote?.currency)}</b>
            {tax > 0 && <span className="ml-1 text-slate-400">({t('incl. VAT', 'រួម VAT')} {tax}%)</span>}
          </div>
          <div className="flex gap-2">
            <button type="button" className={btnGhost} onClick={onClose}>
              {t('Cancel', 'បោះបង់')}
            </button>
            <button type="button" className={btnGhost} disabled={save.isPending} onClick={() => save.mutate(false)}>
              {t('Save', 'រក្សាទុក')}
            </button>
            <button type="button" className={btnPrimary} disabled={save.isPending} onClick={() => save.mutate(true)}>
              <Icon name="share" className="text-[16px]" /> {t('Save & share link', 'រក្សាទុក & ចែករំលែក')}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4 text-[13px]">
        {quote?.status === 'SENT' && (
          <div className="rounded-lg bg-amber-50 p-3 text-amber-800">
            {t(
              'This quotation was already sent. After saving, share a new link: the old link will ask the customer for an updated one.',
              'សម្រង់តម្លៃនេះបានផ្ញើរួច។ បន្ទាប់ពីរក្សាទុក សូមចែករំលែកតំណថ្មី។',
            )}
          </div>
        )}
        {/* Customer */}
        <section>
          <div className="mb-1.5 font-semibold text-slate-800">{t('Customer', 'អតិថិជន')}</div>
          {!isNew ? (
            <div className="rounded-lg bg-slate-50 px-3 py-2">{chosen?.name ?? '—'}</div>
          ) : newCust ? (
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <input aria-label="Customer name" className={field} placeholder={t('Customer name', 'ឈ្មោះអតិថិជន')} value={newCust.name} onChange={(e) => setNewCust({ ...newCust, name: e.target.value })} />
              <input aria-label="Phone" className={field} placeholder={t('Phone', 'ទូរស័ព្ទ')} value={newCust.phone} onChange={(e) => setNewCust({ ...newCust, phone: e.target.value })} />
              <button type="button" className={btnGhost} onClick={() => setNewCust(null)}>
                {t('Pick existing', 'ជ្រើសរើសដែលមាន')}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex gap-2">
                <input aria-label="Find customer" className={field} placeholder={t('Find a customer by name or phone', 'ស្វែងរកអតិថិជន')} value={custSearch} onChange={(e) => setCustSearch(e.target.value)} />
                <button type="button" className={btnGhost} onClick={() => setNewCust({ name: custSearch, phone: '' })}>
                  <Icon name="person_add" className="text-[16px]" /> {t('New', 'ថ្មី')}
                </button>
              </div>
              {chosen && (
                <div className="flex items-center justify-between rounded-lg bg-blue-50 px-3 py-2 text-blue-800">
                  <span>
                    <b>{chosen.name}</b> {chosen.phone ?? ''}
                  </span>
                  <button type="button" className="text-[12px] underline" onClick={() => setCustomerId('')}>
                    {t('Change', 'ប្តូរ')}
                  </button>
                </div>
              )}
              {!chosen && (
                <div className="max-h-40 overflow-auto rounded-lg ring-1 ring-slate-200">
                  {customersQ.isLoading ? (
                    <div className="p-3 text-slate-500">{t('Loading…', 'កំពុងផ្ទុក…')}</div>
                  ) : customers.length === 0 ? (
                    <div className="p-3 text-slate-500">{t('No customer found. Tap New to add one.', 'រកមិនឃើញ។ ចុច ថ្មី ដើម្បីបន្ថែម។')}</div>
                  ) : (
                    customers.slice(0, 50).map((c) => (
                      <button key={c.id} type="button" className="flex w-full justify-between px-3 py-2 text-left hover:bg-slate-50" onClick={() => setCustomerId(c.id)}>
                        <span className="font-medium">{c.name}</span>
                        <span className="text-slate-500">{c.phone ?? ''}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
          {isNew && (
            <input aria-label="Title" className={cx(field, 'mt-2')} placeholder={t('What is it for? (optional, e.g. "Office fit-out")', 'សម្រាប់អ្វី? (ស្រេចចិត្ត)')} value={title} onChange={(e) => setTitle(e.target.value)} />
          )}
        </section>

        {/* Items */}
        <section>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-semibold text-slate-800">{t('Items', 'ទំនិញ')}</span>
            <button type="button" className="text-[12.5px] font-semibold text-blue-700" onClick={() => setLines((ls) => [...ls, { productId: null, name: '', quantity: 1, unitPrice: 0 }])}>
              + {t('Custom line', 'បន្ទាត់ផ្ទាល់ខ្លួន')}
            </button>
          </div>
          <div className="relative">
            <Icon name="add_shopping_cart" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-slate-400" />
            <input
              aria-label="Find product"
              className={cx(field, 'pl-9')}
              placeholder={t('Click to pick a product, or type a name, SKU or barcode', 'ចុចដើម្បីជ្រើសផលិតផល ឬវាយឈ្មោះ SKU បាកូដ')}
              value={prodSearch}
              onFocus={() => setPickOpen(true)}
              onBlur={() => window.setTimeout(() => setPickOpen(false), 150)}
              onChange={(e) => (setProdSearch(e.target.value), setPickOpen(true))}
            />
          </div>
          {(pickOpen || prodSearch.trim()) && (
            <div className="mt-1 max-h-40 overflow-auto rounded-lg ring-1 ring-slate-200">
              {(productsQ.data?.items ?? []).slice(0, 20).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-slate-50"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const price = Math.max(0, p.sellingPrice - (p.discountAmount || 0));
                    setLines((ls) => {
                      const at = ls.findIndex((l) => l.productId === p.id);
                      if (at >= 0) return ls.map((l, i) => (i === at ? { ...l, quantity: l.quantity + 1 } : l));
                      return [...ls, { productId: p.id, name: p.name, quantity: 1, unitPrice: price }];
                    });
                    setProdSearch('');
                    setPickOpen(false);
                  }}
                >
                  <span className="min-w-0">
                    <span className="font-medium">{km && p.nameKm ? p.nameKm : p.name}</span> <span className="text-slate-400">{p.sku}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    {p.trackInventory && (
                      <span className={cx('rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold', p.stockQty > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                        {p.stockQty > 0 ? `${p.stockQty} ${t('in stock', 'ក្នុងស្តុក')}` : t('out of stock', 'អស់ស្តុក')}
                      </span>
                    )}
                    <span className="font-code-mono">{money(Math.max(0, p.sellingPrice - (p.discountAmount || 0)), p.currency)}</span>
                  </span>
                </button>
              ))}
              {productsQ.data && productsQ.data.items.length === 0 && <div className="p-3 text-slate-500">{t('No product found.', 'រកមិនឃើញផលិតផល។')}</div>}
            </div>
          )}
          {lines.length > 0 && (
            <table className="mt-2 w-full">
              <thead>
                <tr className="text-left text-[11.5px] uppercase text-slate-500">
                  <th className="py-1 font-semibold">{t('Item', 'ទំនិញ')}</th>
                  <th className="w-20 py-1 font-semibold">{t('Qty', 'ចំនួន')}</th>
                  <th className="w-28 py-1 font-semibold">{t('Price', 'តម្លៃ')}</th>
                  <th className="w-24 py-1 text-right font-semibold">{t('Total', 'សរុប')}</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={i} className="border-t border-slate-100">
                    <td className="py-1.5 pr-2">
                      <input aria-label="Item name" className={field} value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} placeholder={t('Description', 'ការពិពណ៌នា')} />
                    </td>
                    <td className="py-1.5 pr-2">
                      <input aria-label="Quantity" type="number" min={1} className={field} value={l.quantity} onChange={(e) => setLine(i, { quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} />
                    </td>
                    <td className="py-1.5 pr-2">
                      <input aria-label="Unit price" type="number" min={0} step="0.01" className={field} value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: Math.max(0, Number(e.target.value) || 0) })} />
                    </td>
                    <td className="py-1.5 text-right font-code-mono">{money(l.quantity * l.unitPrice, quote?.currency)}</td>
                    <td className="py-1.5 text-right">
                      <button type="button" aria-label="Remove line" className="text-slate-400 hover:text-red-600" onClick={() => setLines((ls) => ls.filter((_, idx) => idx !== i))}>
                        <Icon name="close" className="text-[18px]" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="font-semibold text-slate-800">VAT %</span>
            <VatChoice value={tax} onChange={setTax} className={field} />
          </label>
          <label className="space-y-1">
            <span className="font-semibold text-slate-800">{t('Valid until', 'សុពលភាពដល់')}</span>
            <input type="date" className={field} value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
            <span className="flex gap-1">
              {[7, 14, 30].map((d) => (
                <button key={d} type="button" className="rounded-md bg-slate-100 px-2 py-0.5 text-[12px] font-semibold text-slate-600 hover:bg-slate-200" onClick={() => setValidUntil(new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10))}>
                  {d} {t('days', 'ថ្ងៃ')}
                </button>
              ))}
            </span>
          </label>
          <div className="space-y-1">
            <span className="font-semibold text-slate-800">{t('Subtotal', 'សរុបរង')}</span>
            <div className="flex h-10 items-center font-code-mono">{money(subtotal, quote?.currency)}</div>
          </div>
        </section>
        <label className="block space-y-1">
          <span className="font-semibold text-slate-800">{t('Note for the customer (terms, delivery, payment)', 'កំណត់សម្គាល់ (លក្ខខណ្ឌ ការដឹកជញ្ជូន ការបង់ប្រាក់)')}</span>
          <textarea className={cx(field, 'h-20 py-2')} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

// ───────────────────────── Make the sale / collect payment ─────────────────────────

function SellModal({ quote, onClose, onDone }: { quote: QView; onClose: () => void; onDone: (orderId: string) => void }) {
  const { lang } = useI18n();
  const km = lang === 'km';
  const t = (en: string, kh: string) => (km ? kh : en);
  const collecting = quote.step === 'SOLD';
  const pending = !quote.order || quote.order.status === 'PENDING';
  const total = quote.order?.grandTotal ?? quote.grandTotal;
  const owed = quote.order ? quote.order.balance : quote.grandTotal;
  const [confirm, setConfirm] = useState(true);
  const [invoice, setInvoice] = useState(true);
  const [mode, setMode] = useState<'NONE' | 'PERCENT' | 'AMOUNT' | 'FULL'>(collecting ? 'FULL' : 'PERCENT');
  const [pct, setPct] = useState(30);
  const [amount, setAmount] = useState(0);
  const [method, setMethod] = useState<'CASH' | 'KHQR' | 'BANK_TRANSFER' | 'CARD'>('CASH');
  const [reference, setReference] = useState('');
  const [account, setAccount] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const key = useMemo(newKey, []);

  const warehousesQ = useQuery({
    queryKey: ['commerce', 'warehouses', 'quote-sell'],
    queryFn: () => api<{ items: { id: string; code: string; name: string; isDefault: boolean }[] }>('/commerce/warehouses'),
    enabled: !collecting && pending,
  });
  const warehouses = warehousesQ.data?.items ?? [];

  // Before cutting stock: is there enough, and is the cost price known (needed for cost of goods sold)?
  const checkQ = useQuery({
    queryKey: ['commerce', 'products', 'sell-check'],
    queryFn: () => api<{ items: { id: string; stockQty: number; trackInventory: boolean; purchaseCost: number | null; unit?: string | null }[] }>('/commerce/products'),
    enabled: !collecting && pending,
  });
  const stockProblems = useMemo(() => {
    const byId = new Map((checkQ.data?.items ?? []).map((p) => [p.id, p]));
    return quote.items
      .map((i) => {
        const p = i.productId ? byId.get(i.productId) : undefined;
        if (!p || !p.trackInventory) return null;
        const short = p.stockQty < i.quantity;
        return short ? { name: i.name, need: i.quantity, have: p.stockQty, unit: p.unit ?? '', short, noCost: false } : null;
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [checkQ.data, quote.items]);
  const cannotCut = stockProblems.length > 0;
  const cutStock = !cannotCut;

  const payNow = mode === 'NONE' ? 0 : mode === 'FULL' ? owed : mode === 'PERCENT' ? Math.min(owed, Math.round(total * pct) / 100) : Math.min(owed, amount);

  const sell = useMutation({
    mutationFn: () =>
      api<{ order: { id: string; orderNumber: string; status: string; paymentStatus: string }; created: boolean; confirmed: boolean; payment: { amount: number } | null }>(
        `/commerce/quotations/${quote.id}/sell`,
        {
          method: 'POST',
          body: {
            confirm: collecting ? true : confirm,
            generateInvoice: invoice,
            cutStock: !collecting && pending && confirm ? cutStock : undefined,
            warehouseId: !collecting && pending && confirm && cutStock && warehouseId ? warehouseId : null,
            deposit:
              mode === 'NONE'
                ? null
                : { type: mode, value: mode === 'PERCENT' ? pct : mode === 'AMOUNT' ? amount : 0, method, reference: reference.trim() || null, ledgerAccountCode: account || null },
            idempotencyKey: key,
          },
        },
      ),
    onSuccess: (r) => {
      const paid = r.payment ? ` · ${t('received', 'បានទទួល')} ${money(r.payment.amount, quote.currency)}` : '';
      toast.success(`${r.order.orderNumber} ${r.order.status === 'CONFIRMED' ? t('confirmed', 'បានបញ្ជាក់') : t('saved as pending', 'រក្សាទុកជាកំពុងរង់ចាំ')}${paid}`);
      onDone(r.order.id);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={collecting ? `${t('Collect payment', 'ទទួលការបង់ប្រាក់')} · ${quote.order?.orderNumber}` : `${t('Make the sale', 'ធ្វើការលក់')} · ${quote.quoteNumber}`}
      footer={
        <div className="flex w-full justify-end gap-2">
          <button type="button" className={btnGhost} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button
            type="button"
            className={btnGo}
            disabled={sell.isPending || (mode === 'AMOUNT' && amount <= 0) || (collecting && payNow <= 0)}
            onClick={() => sell.mutate()}
          >
            <Icon name="task_alt" className="text-[16px]" />
            {collecting
              ? `${t('Record', 'កត់ត្រា')} ${money(payNow, quote.currency)}`
              : payNow > 0
                ? `${confirm ? t('Confirm sale', 'បញ្ជាក់ការលក់') : t('Save order', 'រក្សាទុក')} + ${money(payNow, quote.currency)}`
                : confirm
                  ? t('Confirm sale', 'បញ្ជាក់ការលក់')
                  : t('Save as pending order', 'រក្សាទុកជាការបញ្ជាទិញរង់ចាំ')}
          </button>
        </div>
      }
    >
      <div className="space-y-4 text-[13px]">
        <div className="rounded-xl bg-slate-50 p-3">
          <div className="flex justify-between">
            <span>{quote.customer?.name}</span>
            <b className="font-code-mono">{money(total, quote.currency)}</b>
          </div>
          {quote.order && quote.order.paidAmount > 0 && (
            <div className="mt-1 flex justify-between text-slate-600">
              <span>{t('Already paid', 'បានបង់រួច')}</span>
              <span className="font-code-mono">{money(quote.order.paidAmount, quote.currency)}</span>
            </div>
          )}
          {quote.order && (
            <div className="mt-1 flex justify-between font-semibold text-amber-700">
              <span>{t('Still owed', 'នៅជំពាក់')}</span>
              <span className="font-code-mono">{money(owed, quote.currency)}</span>
            </div>
          )}
          {quote.online.accepted && (
            <div className="mt-2 text-emerald-700">
              <Icon name="verified" className="mr-1 align-middle text-[16px]" />
              {t('Accepted online by', 'យល់ព្រមតាមអនឡាញដោយ')} {quote.online.accepted.name} · {fmtDateTime(quote.online.accepted.at)}
            </div>
          )}
        </div>

        {!collecting && pending && (
          <div className="space-y-2">
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
              <span>
                <b>{t('Confirm the order now', 'បញ្ជាក់ការបញ្ជាទិញឥឡូវ')}</b>
                <span className="block text-slate-500">{t('Makes the sale order. Leave off to keep it pending (e.g. waiting for the deposit).', 'បង្កើតការបញ្ជាលក់។ ទុកមិនធីក ដើម្បីរង់ចាំ (ឧ. រង់ចាំប្រាក់កក់)។')}</span>
              </span>
            </label>
            <label className={cx('flex items-start gap-2', !confirm && 'opacity-50')}>
              <input type="checkbox" className="mt-0.5" disabled={!confirm} checked={invoice && confirm} onChange={(e) => setInvoice(e.target.checked)} />
              <span>
                <b>{t('Issue the invoice', 'ចេញវិក្កយបត្រ')}</b>
                <span className="block text-slate-500">
                  {t('Unpaid part is owed (Accounts Receivable).', 'ផ្នែកមិនទាន់បង់ ជាគណនីត្រូវទទួល។')}
                </span>
              </span>
            </label>
            {confirm && !cannotCut && (
              <div className="flex items-center gap-2 rounded-xl bg-blue-50 px-3 py-2 text-[12.5px] font-semibold text-blue-800">
                <Icon name="inventory_2" className="text-[16px]" />
                {t('Stock will be deducted automatically when confirmed.', 'ស្តុកនឹងត្រូវកាត់ដោយស្វ័យប្រវត្តិពេលបញ្ជាក់ការលក់។')}
              </div>
            )}
            {confirm && cutStock && !cannotCut && warehouses.length > 0 && (
              <div className="pl-6">
                <label className="mb-1 block text-[12px] font-semibold text-slate-600">
                  {t('Sell from warehouse', 'លក់ចេញពីឃ្លាំង')}
                </label>
                <select
                  value={warehouseId}
                  onChange={(e) => setWarehouseId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-[13px] text-slate-800 focus:border-blue-500 focus:outline-none"
                >
                  <option value="">{t('Default warehouse (automatic)', 'ឃ្លាំងលំនាំដើម (ស្វ័យប្រវត្តិ)')}</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.code}){w.isDefault ? ` · ${t('Default', 'លំនាំដើម')}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {confirm && cannotCut && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
                <div className="flex items-center gap-1.5 font-semibold">
                  <Icon name="info" className="text-[17px]" /> {t('Stock will be cut later', 'នឹងកាត់ស្តុកពេលក្រោយ')}
                </div>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {stockProblems.map((p) => (
                    <li key={p.name}>
                      <b>{p.name}</b>
                      {p.short && ` · ${t('need', 'ត្រូវការ')} ${p.need}, ${t('in stock', 'ក្នុងស្តុក')} ${p.have} ${p.unit}`}
                      {p.noCost && ` · ${t('cost price missing', 'ខ្វះថ្លៃដើម')}`}
                    </li>
                  ))}
                </ul>
                <div className="mt-1.5 text-[12.5px]">
                  {t('The sale and invoice still go ahead. Receive the goods (or add the cost price) in Stock Management, then cut the stock from the order.', 'ការលក់ និងវិក្កយបត្រនៅតែដំណើរការ។ ទទួលទំនិញ (ឬបញ្ចូលថ្លៃដើម) ក្នុងការគ្រប់គ្រងស្តុក រួចកាត់ស្តុកពីការបញ្ជាទិញ។')}{' '}
                  <Link to="/app/stock/products" className="font-semibold underline">
                    {t('Open Stock → Products', 'បើក ស្តុក → ផលិតផល')}
                  </Link>
                </div>
              </div>
            )}
          </div>
        )}

        <div>
          <div className="mb-1.5 font-semibold text-slate-800">{t('Payment now', 'ការបង់ប្រាក់ឥឡូវ')}</div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {(
              [
                ...(collecting ? [] : [['NONE', t('Nothing yet', 'មិនទាន់')]]),
                ['PERCENT', t('Deposit %', 'ប្រាក់កក់ %')],
                ['AMOUNT', t('Deposit $', 'ប្រាក់កក់ $')],
                ['FULL', t('Full amount', 'ពេញចំនួន')],
              ] as [typeof mode, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setMode(k)}
                className={cx('h-10 rounded-lg text-[13px] font-semibold ring-1', mode === k ? 'bg-blue-600 text-white ring-blue-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50')}
              >
                {label}
              </button>
            ))}
          </div>
          {mode === 'PERCENT' && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {[20, 30, 50].map((p) => (
                <button key={p} type="button" className={cx(btnGhost, pct === p && 'ring-2 ring-blue-500')} onClick={() => setPct(p)}>
                  {p}%
                </button>
              ))}
              <input aria-label="Deposit percent" type="number" min={1} max={100} className={cx(field, 'w-24')} value={pct} onChange={(e) => setPct(Math.min(100, Math.max(1, Number(e.target.value) || 1)))} />
            </div>
          )}
          {mode === 'AMOUNT' && (
            <input aria-label="Deposit amount" type="number" min={0} step="0.01" className={cx(field, 'mt-2 w-40')} value={amount || ''} onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))} />
          )}
          {mode !== 'NONE' && (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <select aria-label="Payment method" className={field} value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
                <option value="CASH">{t('Cash', 'សាច់ប្រាក់')}</option>
                <option value="KHQR">KHQR</option>
                <option value="BANK_TRANSFER">{t('Bank transfer', 'ផ្ទេរប្រាក់')}</option>
                <option value="CARD">{t('Card', 'កាត')}</option>
              </select>
              <MoneyAccountSelect method={method} value={account} onChange={setAccount} className={field} />
              <input aria-label="Reference" className={field} placeholder={t('Reference (optional)', 'លេខយោង (ស្រេចចិត្ត)')} value={reference} onChange={(e) => setReference(e.target.value)} />
            </div>
          )}
          {payNow > 0 && (
            <div className="mt-2 text-slate-600">
              {t('Receive now', 'ទទួលឥឡូវ')}: <b className="font-code-mono text-slate-900">{money(payNow, quote.currency)}</b>
              {payNow < owed - 0.009 && (
                <span>
                  {' '}
                  · {t('balance later', 'នៅសល់ពេលក្រោយ')} {money(owed - payNow, quote.currency)}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ───────────────────────── Detail ─────────────────────────

function QuotationDetail({ id, onClose, onOpenOrder }: { id: string; onClose: () => void; onOpenOrder: (orderId: string) => void }) {
  const { lang } = useI18n();
  const km = lang === 'km';
  const t = (en: string, kh: string) => (km ? kh : en);
  const q = useQuery({
    queryKey: ['commerce', 'quotations', 'detail', id],
    queryFn: () =>
      api<{
        quotation: QView;
        payments: { id: string; amount: number; method: string; reference: string | null; createdAt: string }[];
        activities: { id: string; type: string; body: string; actorName: string | null; occurredAt: string }[];
      }>(`/commerce/quotations/${id}`),
  });
  const d = q.data?.quotation;
  return (
    <Modal open wide onClose={onClose} title={d ? `${d.quoteNumber} · ${d.customer?.name ?? ''}` : t('Quotation', 'សម្រង់តម្លៃ')}>
      {!d ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="grid gap-4 text-[13px] lg:grid-cols-[1.3fr_1fr]">
          <div className="space-y-3">
            <table className="w-full">
              <tbody>
                {d.items.map((i, idx) => (
                  <tr key={idx} className="border-b border-slate-100">
                    <td className="py-1.5">{i.name}</td>
                    <td className="py-1.5 text-right text-slate-500">
                      {i.quantity} × {money(i.unitPrice, d.currency)}
                    </td>
                    <td className="py-1.5 text-right font-code-mono">{money(i.lineTotal ?? i.quantity * i.unitPrice, d.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="space-y-1 text-right">
              <div className="text-slate-500">
                {t('Subtotal', 'សរុបរង')} <span className="font-code-mono">{money(d.subtotal, d.currency)}</span>
              </div>
              {d.taxAmount > 0 && (
                <div className="text-slate-500">
                  VAT {d.taxRatePct}% <span className="font-code-mono">{money(d.taxAmount, d.currency)}</span>
                </div>
              )}
              <div className="text-[16px] font-bold">
                {t('Total', 'សរុប')} <span className="font-code-mono">{money(d.grandTotal, d.currency)}</span>
              </div>
            </div>
            {d.notes && <div className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-slate-700">{d.notes}</div>}
            {d.order && (
              <button type="button" className="w-full rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50" onClick={() => onOpenOrder(d.order!.id)}>
                <div className="flex justify-between">
                  <b>{d.order.orderNumber}</b>
                  <span>{d.order.status.toLowerCase()} · {d.order.paymentStatus.toLowerCase()}</span>
                </div>
                <div className="mt-1 text-slate-600">
                  {t('Paid', 'បានបង់')} {money(d.order.paidAmount, d.currency)} · {t('owes', 'នៅជំពាក់')} {money(d.order.balance, d.currency)}
                </div>
              </button>
            )}
            {(q.data?.payments.length ?? 0) > 0 && (
              <div>
                <div className="mb-1 font-semibold">{t('Payments', 'ការបង់ប្រាក់')}</div>
                {q.data!.payments.map((p) => (
                  <div key={p.id} className="flex justify-between border-b border-slate-100 py-1">
                    <span>
                      {fmtDateTime(p.createdAt)} · {p.method}
                      {p.reference ? ` · ${p.reference}` : ''}
                    </span>
                    <span className="font-code-mono">{money(p.amount, d.currency)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <div className="mb-1 font-semibold">{t('History', 'ប្រវត្តិ')}</div>
            <ul className="space-y-2">
              {(q.data?.activities ?? []).map((a) => (
                <li key={a.id} className="rounded-lg bg-slate-50 p-2">
                  <div>{a.body}</div>
                  <div className="text-[11.5px] text-slate-500">
                    {fmtDateTime(a.occurredAt)}
                    {a.actorName ? ` · ${a.actorName}` : ''}
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-3 text-[12px] text-slate-500">
              {t('Made by', 'បង្កើតដោយ')} {d.createdByName ?? '—'} · CRM: {d.opportunity.title} ({d.opportunity.stage})
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

function ShareModal({ url, quote, onClose }: { url: string; quote: QView; onClose: () => void }) {
  const { lang } = useI18n();
  const km = lang === 'km';
  const t = (en: string, kh: string) => (km ? kh : en);
  const text = `${t('Quotation', 'សម្រង់តម្លៃ')} ${quote.quoteNumber} (${money(quote.grandTotal, quote.currency)}): ${url}`;
  return (
    <Modal open onClose={onClose} title={`${t('Share', 'ចែករំលែក')} ${quote.quoteNumber}`}>
      <div className="space-y-3 text-[13px]">
        <p className="text-slate-600">
          {t(
            'Send this link to the customer. They can read it, download the PDF and tap Accept: the sale then shows here under "Waiting for sale".',
            'ផ្ញើតំណនេះទៅអតិថិជន។ ពួកគេអាចមើល ទាញយក PDF ហើយចុចយល់ព្រម៖ ការលក់នឹងបង្ហាញនៅ "រង់ចាំលក់"។',
          )}
        </p>
        <input aria-label="Share link" readOnly className={field} value={url} onFocus={(e) => e.target.select()} />
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} onClick={() => navigator.clipboard.writeText(text).then(() => toast.success(t('Copied', 'បានចម្លង')))}>
            <Icon name="content_copy" className="text-[16px]" /> {t('Copy message', 'ចម្លងសារ')}
          </button>
          <a className={btnGhost} href={`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(`${t('Quotation', 'សម្រង់តម្លៃ')} ${quote.quoteNumber}`)}`} target="_blank" rel="noreferrer">
            <Icon name="send" className="text-[16px]" /> Telegram
          </a>
          <a className={btnGhost} href={url} target="_blank" rel="noreferrer">
            <Icon name="open_in_new" className="text-[16px]" /> {t('Open', 'បើក')}
          </a>
        </div>
      </div>
    </Modal>
  );
}

function RejectModal({ quote, busy, onClose, onConfirm }: { quote: QView; busy: boolean; onClose: () => void; onConfirm: (reason: string | null) => void }) {
  const { lang } = useI18n();
  const km = lang === 'km';
  const t = (en: string, kh: string) => (km ? kh : en);
  const [reason, setReason] = useState('');
  const quick = [
    t('Price too high', 'តម្លៃខ្ពស់ពេក'),
    t('Bought elsewhere', 'ទិញពីកន្លែងផ្សេង'),
    t('No longer needed', 'លែងត្រូវការ'),
    t('No answer from customer', 'អតិថិជនមិនឆ្លើយ'),
  ];
  return (
    <Modal
      open
      onClose={onClose}
      title={`${t('Customer said no', 'អតិថិជនបដិសេធ')} · ${quote.quoteNumber}`}
      footer={
        <div className="flex w-full justify-end gap-2">
          <button type="button" className={btnGhost} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button type="button" disabled={busy} className={cx(btn, 'bg-red-600 text-white hover:bg-red-700')} onClick={() => onConfirm(reason.trim() || null)}>
            <Icon name="thumb_down" className="text-[17px]" /> {t('Mark as rejected', 'សម្គាល់ថាបដិសេធ')}
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-[14px]">
        <p className="text-slate-600">{t('Why did the customer say no? This helps you see which offers lose. (optional)', 'ហេតុអ្វីអតិថិជនបដិសេធ? (ស្រេចចិត្ត)')}</p>
        <div className="flex flex-wrap gap-1.5">
          {quick.map((r) => (
            <button key={r} type="button" className={cx(btnGhost, reason === r && 'ring-2 ring-red-400')} onClick={() => setReason(r)}>
              {r}
            </button>
          ))}
        </div>
        <textarea className={cx(field, 'h-20 py-2')} placeholder={t('Or write the reason…', 'ឬសរសេរហេតុផល…')} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}
