import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon, Modal } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast } from '@/stores';

/** Sales discounts: per-line and whole-order discount (% or $), reason, show/hide on invoice, limits & approvals. */

export type DiscountType = 'PERCENT' | 'AMOUNT';
export interface Discount {
  type: DiscountType;
  value: number;
}

export interface DiscountPolicyInfo {
  policy: { sellerMaxPct: number; leadMaxPct: number; requireReason: boolean; showDiscountByDefault: boolean; updatedByName: string | null };
  myLimitPct: number;
  myLimitBasis: 'ADMIN' | 'FULL_CONTROL' | 'MANAGER' | 'LEAD' | 'SELLER';
  reasons: { code: string; en: string; km: string }[];
}

export function useDiscountPolicy(companyId?: string) {
  return useQuery({
    queryKey: ['commerce', 'discount-policy', companyId],
    queryFn: () => api<DiscountPolicyInfo>('/commerce/discount-policy'),
    staleTime: 60_000,
  });
}

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
export const money = (n: number) => `$${r2(n).toFixed(2)}`;

/** Same maths as the server (lib/salesDiscountEngine): line discounts, then whole-order discount, then VAT. */
export function discountOf(base: number, d: Discount | null | undefined) {
  if (!d || !d.value || d.value < 0) return 0;
  return d.type === 'PERCENT' ? r2((base * Math.min(100, d.value)) / 100) : r2(Math.min(base, d.value));
}

export function calcTotals(lines: { quantity: number; unitPrice: number; discount?: Discount | null }[], order: Discount | null, taxRatePct: number) {
  const rows = lines.map((l) => {
    const gross = r2(l.quantity * l.unitPrice);
    const disc = discountOf(gross, l.discount);
    return { gross, disc, net: r2(gross - disc) };
  });
  const gross = r2(rows.reduce((s, r) => s + r.gross, 0));
  const subtotal = r2(rows.reduce((s, r) => s + r.net, 0));
  const orderDisc = discountOf(subtotal, order);
  const taxable = Math.max(0, r2(subtotal - orderDisc));
  const tax = r2((taxable * taxRatePct) / 100);
  const total = r2(taxable + tax);
  const totalDiscount = r2(gross - taxable);
  const pct = gross > 0 ? r2((totalDiscount / gross) * 100) : 0;
  return { rows, gross, subtotal, orderDisc, tax, total, totalDiscount, pct };
}

/** A number box with a %/$ switch. */
export function DiscountInput({ value, onChange, compact, label }: { value: Discount | null; onChange: (d: Discount | null) => void; compact?: boolean; label?: string }) {
  const type = value?.type ?? 'PERCENT';
  return (
    <div className={cx('flex items-center rounded-xl bg-surface-container-low ring-1 ring-outline-variant/30', compact ? 'h-8' : 'h-9')}>
      <input
        type="number"
        min={0}
        step="any"
        aria-label={label ?? 'Discount'}
        value={value?.value ? String(value.value) : ''}
        placeholder="0"
        onChange={(e) => {
          const v = Number(e.target.value);
          onChange(e.target.value === '' || !Number.isFinite(v) || v <= 0 ? null : { type, value: v });
        }}
        className={cx('min-w-0 flex-1 bg-transparent px-2.5 font-code-mono outline-none', compact ? 'w-14 text-xs' : 'w-20')}
      />
      <div className="mr-1 flex shrink-0 rounded-lg bg-white p-0.5 text-[10px] font-bold">
        {(['PERCENT', 'AMOUNT'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => onChange(value ? { ...value, type: t } : { type: t, value: 0 })}
            className={cx('rounded-md px-1.5 py-0.5', type === t ? 'bg-primary text-white' : 'text-on-surface-variant')}
          >
            {t === 'PERCENT' ? '%' : '$'}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ReasonSelect({ value, onChange, reasons, km }: { value: string; onChange: (v: string) => void; reasons: DiscountPolicyInfo['reasons']; km?: boolean }) {
  return (
    <select aria-label="Discount reason" value={value} onChange={(e) => onChange(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-2.5 text-xs ring-1 ring-outline-variant/30">
      <option value="">{km ? 'មូលហេតុបញ្ចុះតម្លៃ…' : 'Reason for discount…'}</option>
      {reasons.map((r) => (
        <option key={r.code} value={r.code}>
          {km ? r.km : r.en}
        </option>
      ))}
    </select>
  );
}

/** One line under the totals: how much this person may give alone. */
export function LimitHint({ pct, limit, km }: { pct: number; limit: number; km?: boolean }) {
  if (pct <= 0) return null;
  const over = pct > limit + 0.001;
  return (
    <div className={cx('flex items-start gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px]', over ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-900')}>
      <Icon name={over ? 'gpp_maybe' : 'verified'} className="text-[15px]" />
      <span>
        {km ? `បញ្ចុះតម្លៃ ${pct}%` : `Discount ${pct}%`} ·{' '}
        {over
          ? km
            ? `លើសសិទ្ធិរបស់អ្នក (${limit}%) — ត្រូវការការអនុម័ត`
            : `above your ${limit}% limit — needs approval from a team lead or manager`
          : km
            ? `ក្នុងសិទ្ធិរបស់អ្នក (${limit}%)`
            : `within your ${limit}% limit`}
      </span>
    </div>
  );
}

export interface DiscountableOrder {
  id: string;
  orderNumber: string;
  customerName: string;
  grandTotal: number;
  paidAmount: number;
  showDiscount?: boolean;
  discountType?: string | null;
  discountValue?: number;
  discountReason?: string | null;
  discountNote?: string | null;
  taxAmount?: number;
  taxRatePct?: number | null;
  subtotal?: number;
  discountAmount?: number;
  items: { id: string; productName: string; quantity: number; unitPrice: number; discountType?: string | null; discountValue?: number; lineTotal: number }[];
}

/** "Give discount" on an unpaid order. Within the limit it applies now; above it, it's sent for approval. */
export function GiveDiscountModal({ order, onClose }: { order: DiscountableOrder | null; onClose: () => void }) {
  const qc = useQueryClient();
  const policyQ = useDiscountPolicy();
  const info = policyQ.data;
  const toDisc = (t?: string | null, v?: number) => (t && v ? { type: t as DiscountType, value: v } : null);
  const [lineDisc, setLineDisc] = useState<Record<string, Discount | null>>({});
  const [orderDisc, setOrderDisc] = useState<Discount | null>(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [show, setShow] = useState(true);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  if (order && loadedFor !== order.id) {
    setLoadedFor(order.id);
    setLineDisc(Object.fromEntries(order.items.map((i) => [i.id, toDisc(i.discountType, i.discountValue)])));
    setOrderDisc(toDisc(order.discountType, order.discountValue));
    setReason(order.discountReason ?? '');
    setNote(order.discountNote ?? '');
    setShow(order.showDiscount ?? true);
  }

  const taxRate = useMemo(() => {
    if (!order) return 0;
    if (order.taxRatePct !== null && order.taxRatePct !== undefined) return order.taxRatePct;
    const taxable = (order.subtotal ?? 0) - (order.discountAmount ?? 0);
    return taxable > 0 ? r2(((order.taxAmount ?? 0) / taxable) * 100) : 0;
  }, [order]);
  const t = useMemo(
    () => (order ? calcTotals(order.items.map((i) => ({ quantity: i.quantity, unitPrice: i.unitPrice, discount: lineDisc[i.id] })), orderDisc, taxRate) : null),
    [order, lineDisc, orderDisc, taxRate],
  );
  const limit = info?.myLimitPct ?? 0;
  const needsReason = Boolean(info?.policy.requireReason && t && t.totalDiscount > 0 && !reason);
  const belowPaid = Boolean(order && t && t.total + 0.001 < order.paidAmount);

  const save = useMutation({
    mutationFn: () =>
      api<{ pending: boolean; discountPct: number }>(`/commerce/orders/${order!.id}/discount`, {
        method: 'POST',
        body: {
          lines: order!.items.map((i) => ({ itemId: i.id, discount: lineDisc[i.id] ?? null })),
          order: orderDisc,
          reason: reason || null,
          note: note.trim() || null,
          showDiscount: show,
        },
      }),
    onSuccess: (r) => {
      if (r.pending) toast.info(`Sent for approval: ${r.discountPct}% is above your ${limit}% limit.`);
      else toast.success('Discount applied — the invoice and pay link now show the new total.');
      void qc.invalidateQueries({ queryKey: ['commerce'] });
      void qc.invalidateQueries({ queryKey: ['sales'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Modal open={Boolean(order)} onClose={onClose} title={order ? `Give discount — ${order.orderNumber} · ${order.customerName}` : 'Give discount'} wide>
      {order && t && (
        <div className="space-y-3 text-xs">
          <table className="w-full">
            <thead className="text-[10px] uppercase text-outline">
              <tr>
                <th className="py-1 text-left">Item</th>
                <th className="py-1 text-right">Qty × price</th>
                <th className="w-44 py-1 text-right">Discount</th>
                <th className="py-1 text-right">Line total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/10">
              {order.items.map((i, idx) => (
                <tr key={i.id}>
                  <td className="py-1.5 pr-2 font-semibold">{i.productName}</td>
                  <td className="py-1.5 text-right font-code-mono text-outline">
                    {i.quantity} × {money(i.unitPrice)}
                  </td>
                  <td className="py-1.5 pl-3">
                    <DiscountInput compact label={`Discount for ${i.productName}`} value={lineDisc[i.id] ?? null} onChange={(d) => setLineDisc((p) => ({ ...p, [i.id]: d }))} />
                  </td>
                  <td className="py-1.5 text-right font-code-mono font-bold">
                    {t.rows[idx].disc > 0 && <span className="mr-1 text-outline line-through">{money(t.rows[idx].gross)}</span>}
                    {money(t.rows[idx].net)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <div className="mb-1 text-[10px] font-bold uppercase text-outline">Discount on the whole order</div>
              <DiscountInput label="Whole-order discount" value={orderDisc} onChange={setOrderDisc} />
            </div>
            <div>
              <div className="mb-1 text-[10px] font-bold uppercase text-outline">Reason{info?.policy.requireReason ? ' *' : ''}</div>
              <ReasonSelect value={reason} onChange={setReason} reasons={info?.reasons ?? []} />
            </div>
          </div>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Note (optional) — e.g. buying 20 more next week" className="h-9 w-full rounded-xl bg-surface-container-low px-3 ring-1 ring-outline-variant/30" />
          <label className="flex items-center gap-2 font-semibold">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
            Show the discount on the invoice <span className="font-normal text-outline">(off: the customer only sees net prices)</span>
          </label>

          <div className="space-y-1 rounded-2xl bg-surface-container-low/60 p-3 font-code-mono">
            <div className="flex justify-between"><span>Before discount</span><span>{money(t.gross)}</span></div>
            {t.totalDiscount > 0 && <div className="flex justify-between text-rose-700"><span>Discount</span><span>−{money(t.totalDiscount)}</span></div>}
            {t.tax > 0 && <div className="flex justify-between"><span>VAT {taxRate}%</span><span>{money(t.tax)}</span></div>}
            <div className="flex justify-between text-sm font-bold"><span>New total</span><span>{money(t.total)}</span></div>
            <div className="flex justify-between text-outline"><span>Was</span><span>{money(order.grandTotal)}</span></div>
          </div>
          <LimitHint pct={t.pct} limit={limit} />
          {belowPaid && <p className="text-[11px] font-semibold text-error">The customer already paid {money(order.paidAmount)}; the new total can't be lower.</p>}

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button
              type="button"
              disabled={save.isPending || needsReason || belowPaid || !info}
              onClick={() => save.mutate()}
              className="h-9 rounded-full bg-primary px-5 font-bold text-white disabled:opacity-50"
              title={needsReason ? 'Choose a reason first' : undefined}
            >
              {t.pct > limit + 0.001 ? 'Send for approval' : 'Apply discount'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

interface DiscountRequestRow {
  id: string;
  orderNumber: string;
  customerName: string;
  grandTotal: number;
  sellerName: string | null;
  canDecide: boolean;
  request: { discountPct: number; requestedByName: string; reason: string | null; note: string | null; newTotal: number; oldTotal: number; requestedAt: string };
}

/** Discount requests waiting for approval (shown to everyone; only people with a high enough limit can decide). */
export function DiscountRequestsPanel({ reasons }: { reasons: DiscountPolicyInfo['reasons'] }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['commerce', 'discount-requests'], queryFn: () => api<{ items: DiscountRequestRow[]; myLimitPct: number }>('/commerce/discount-requests'), refetchInterval: 30_000 });
  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'APPROVE' | 'REJECT' }) => api(`/commerce/orders/${id}/discount/decide`, { method: 'POST', body: { decision } }),
    onSuccess: (_r, v) => {
      toast.success(v.decision === 'APPROVE' ? 'Discount approved — invoice and pay link updated.' : 'Discount request rejected.');
      void qc.invalidateQueries({ queryKey: ['commerce'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const items = q.data?.items ?? [];
  if (items.length === 0) return null;
  const reasonText = (code: string | null) => reasons.find((r) => r.code === code)?.en ?? code ?? '—';
  return (
    <div className="rounded-3xl bg-amber-50/70 p-4 ring-1 ring-amber-200">
      <div className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-900">
        <Icon name="approval" className="text-[18px]" /> Discounts waiting for approval ({items.length})
      </div>
      <div className="space-y-2">
        {items.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-white px-3 py-2 text-xs shadow-2xs">
            <div className="min-w-0">
              <div className="font-bold">
                <span className="font-code-mono text-primary">{r.orderNumber}</span> · {r.customerName} ·{' '}
                <span className="text-amber-800">{r.request.discountPct}% off</span>
              </div>
              <div className="text-[11px] text-outline">
                {money(r.request.oldTotal)} → <b className="text-on-surface">{money(r.request.newTotal)}</b> · asked by {r.request.requestedByName} · {reasonText(r.request.reason)}
                {r.request.note ? ` — “${r.request.note}”` : ''}
              </div>
            </div>
            {r.canDecide ? (
              <div className="flex shrink-0 gap-1.5">
                <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: 'REJECT' })} className="h-8 rounded-full bg-surface-container px-3 font-bold">Reject</button>
                <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: 'APPROVE' })} className="h-8 rounded-full bg-emerald-600 px-3 font-bold text-white">Approve</button>
              </div>
            ) : (
              <span className="shrink-0 rounded-full bg-surface-container-low px-2.5 py-1 text-[10px] font-semibold text-outline">Waiting for a manager</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Owner/Admin: who may give how much without approval. */
export function DiscountRulesModal({ open, onClose, info }: { open: boolean; onClose: () => void; info: DiscountPolicyInfo | undefined }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<{ sellerMaxPct: string; leadMaxPct: string; requireReason: boolean; showDiscountByDefault: boolean } | null>(null);
  if (open && info && !form) {
    setForm({ sellerMaxPct: String(info.policy.sellerMaxPct), leadMaxPct: String(info.policy.leadMaxPct), requireReason: info.policy.requireReason, showDiscountByDefault: info.policy.showDiscountByDefault });
  }
  const close = () => (setForm(null), onClose());
  const save = useMutation({
    mutationFn: () =>
      api('/commerce/discount-policy', {
        method: 'PUT',
        body: { sellerMaxPct: Number(form!.sellerMaxPct) || 0, leadMaxPct: Number(form!.leadMaxPct) || 0, requireReason: form!.requireReason, showDiscountByDefault: form!.showDiscountByDefault },
      }),
    onSuccess: () => {
      toast.success('Discount rules saved');
      void qc.invalidateQueries({ queryKey: ['commerce', 'discount-policy'] });
      close();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open={open} onClose={close} title="Discount rules">
      {form && (
        <div className="space-y-3 text-xs">
          <p className="text-on-surface-variant">How much discount each person can give without asking. Above their limit, the discount waits for someone with a higher limit to approve.</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="font-bold">Sellers — up to (%)</span>
              <input type="number" min={0} max={100} value={form.sellerMaxPct} onChange={(e) => setForm({ ...form, sellerMaxPct: e.target.value })} className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </label>
            <label className="space-y-1">
              <span className="font-bold">Team leads — up to (%)</span>
              <input type="number" min={0} max={100} value={form.leadMaxPct} onChange={(e) => setForm({ ...form, leadMaxPct: e.target.value })} className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </label>
          </div>
          <p className="rounded-xl bg-surface-container-low/60 px-3 py-2 text-[11px] text-outline">
            No limit: Owners, Admins, Sales-team Managers, and members given Sales “Full Control”. Team roles are set in Sales Inbox → Sales teams.
          </p>
          <label className="flex items-center gap-2 font-semibold">
            <input type="checkbox" checked={form.requireReason} onChange={(e) => setForm({ ...form, requireReason: e.target.checked })} /> A reason is required for every discount
          </label>
          <label className="flex items-center gap-2 font-semibold">
            <input type="checkbox" checked={form.showDiscountByDefault} onChange={(e) => setForm({ ...form, showDiscountByDefault: e.target.checked })} /> Show discounts on invoices by default
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={close} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={save.isPending} onClick={() => save.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">Save rules</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
