import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import { toast } from '@/stores';
import { useI18n } from '@/lib/i18n';
import { cx } from '@/lib/format';
import { Icon, Modal } from '@/components/ui';
import { MoneyAccountSelect, useMoneyAccounts } from './MoneyAccountSelect';

export interface InvoiceOrder {
  id: string;
  orderNumber: string;
  customerName: string;
  currency: string;
  grandTotal: number;
  paidAmount: number;
  taxAmount: number;
  stockDeducted?: boolean;
}

type Method = 'CASH' | 'BANK_TRANSFER' | 'KHQR' | 'CARD';

/**
 * Sale order -> sale invoice. The seller chooses:
 *  - Paid now (cash / bank: which account) or Owed (Accounts Receivable)
 *  - Cut stock now (books Cost of goods sold at each product's cost price) or leave it for delivery
 * and sees the journal it makes: Dr Cash/Bank or AR · Cr VAT Output 10% · Cr Sales · Dr COGS · Cr Inventory.
 */
export function MakeInvoiceModal({ order, onClose, onDone }: { order: InvoiceOrder | null; onClose: () => void; onDone: () => void }) {
  const { lang } = useI18n();
  const km = lang === 'km';
  const money = useMoneyAccounts();
  const [settle, setSettle] = useState<'AR' | 'PAID'>('AR');
  const [method, setMethod] = useState<Method>('BANK_TRANSFER');
  const [account, setAccount] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const cutStock = true;

  useEffect(() => {
    if (!order) return;
    setSettle('AR');
    setAmount((order.grandTotal - order.paidAmount).toFixed(2));
    setReference('');
  }, [order]);

  const owed = order ? Math.max(0, Math.round((order.grandTotal - order.paidAmount) * 100) / 100) : 0;
  const paidNow = settle === 'PAID' ? Math.min(owed, Math.max(0, Number(amount) || 0)) : 0;

  const mut = useMutation({
    mutationFn: () =>
      api<{ invoiceDocumentId: string; receiptDocumentId: string | null }>(`/commerce/orders/${order!.id}/confirm`, {
        method: 'POST',
        body: {
          cutStock: order!.stockDeducted ? undefined : cutStock,
          payNow: settle === 'PAID' && paidNow > 0 ? { method, ledgerAccountCode: account || null, amount: paidNow, reference: reference.trim() || null } : null,
        },
      }),
    onSuccess: () => {
      toast.success(
        km
          ? 'បានចេញវិក្កយបត្រ និងកត់ត្រាក្នុងបញ្ជី'
          : settle === 'PAID'
            ? 'Invoice issued, payment recorded and posted to the books'
            : 'Invoice issued and posted to Accounts Receivable',
      );
      onDone();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!order) return null;
  const cur = order.currency === 'KHR' ? '៛' : '$';
  const f = (n: number) => `${cur}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const tax = order.taxAmount;
  const net = Math.round((order.grandTotal - tax) * 100) / 100;
  const acctName = money.data?.accounts.find((a) => a.code === account);
  const rows: { side: 'Dr' | 'Cr'; label: string; amount: string }[] = [
    ...(paidNow > 0 ? [{ side: 'Dr' as const, label: acctName ? `${acctName.code} ${acctName.name}` : km ? 'សាច់ប្រាក់ / ធនាគារ' : 'Cash / Bank', amount: f(paidNow) }] : []),
    ...(owed - paidNow > 0.004 ? [{ side: 'Dr' as const, label: km ? 'គណនីត្រូវទទួល (AR)' : 'Accounts Receivable (owed)', amount: f(owed - paidNow) }] : []),
    ...(tax > 0 ? [{ side: 'Cr' as const, label: km ? 'អាករលើតម្លៃបន្ថែមចេញ ១០%' : 'VAT Output 10%', amount: f(tax) }] : []),
    { side: 'Cr', label: km ? 'ចំណូលលក់ (គណនីលក់របស់ផលិតផលនីមួយៗ)' : "Sales revenue (each product's sales account)", amount: f(net) },
    { side: 'Dr', label: km ? 'ថ្លៃដើមទំនិញលក់ (COGS)' : "Cost of goods sold (each product's COGS account)", amount: km ? 'តាមថ្លៃដើម' : 'at cost' },
    { side: 'Cr', label: km ? 'ស្តុកទំនិញ' : "Inventory (each product's stock account)", amount: km ? 'តាមថ្លៃដើម' : 'at cost' },
  ];

  return (
    <Modal open={Boolean(order)} onClose={onClose} title={`${km ? 'ចេញវិក្កយបត្រលក់' : 'Make sale invoice'} — ${order.orderNumber}`} wide>
      <div className="space-y-4 text-xs">
        <p className="text-outline">
          {order.customerName} · {km ? 'សរុប' : 'Total'} <strong className="text-on-surface">{f(order.grandTotal)}</strong>
          {order.paidAmount > 0 && (
            <>
              {' '}
              · {km ? 'បានបង់' : 'already paid'} {f(order.paidAmount)}
            </>
          )}
        </p>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(
            [
              ['AR', 'schedule', km ? 'ជំពាក់ (គណនីត្រូវទទួល)' : 'Owed — Accounts Receivable', km ? 'អតិថិជនបង់ពេលក្រោយ' : 'Customer pays later'],
              ['PAID', 'payments', km ? 'បង់ឥឡូវ' : 'Paid now', km ? 'ជ្រើសរើសសាច់ប្រាក់ ឬធនាគារ' : 'Choose cash or which bank'],
            ] as const
          ).map(([k, icon, title, hint]) => (
            <button
              key={k}
              type="button"
              onClick={() => setSettle(k)}
              className={cx(
                'flex items-start gap-2.5 rounded-2xl px-3.5 py-3 text-left ring-1 transition-colors',
                settle === k ? 'bg-primary/10 ring-2 ring-primary' : 'bg-surface-container-low/60 ring-outline-variant/20 hover:bg-surface-container-low',
              )}
            >
              <Icon name={icon} className={cx('text-[20px]', settle === k ? 'text-primary' : 'text-outline')} />
              <span>
                <span className="block font-bold text-on-surface">{title}</span>
                <span className="block text-[11px] text-outline">{hint}</span>
              </span>
            </button>
          ))}
        </div>

        {settle === 'PAID' && (
          <div className="grid grid-cols-1 gap-2 rounded-2xl bg-surface-container-low/60 p-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="font-bold">{km ? 'វិធីបង់' : 'Method'}</span>
              <select value={method} onChange={(e) => setMethod(e.target.value as Method)} className="h-9 w-full rounded-xl bg-white px-3">
                <option value="BANK_TRANSFER">{km ? 'ផ្ទេរតាមធនាគារ' : 'Bank transfer'}</option>
                <option value="KHQR">Bakong KHQR</option>
                <option value="CASH">{km ? 'សាច់ប្រាក់' : 'Cash'}</option>
                <option value="CARD">{km ? 'កាត' : 'Card'}</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-bold">{km ? 'ចូលគណនី' : 'Into account'}</span>
              <MoneyAccountSelect method={method} value={account} onChange={setAccount} className="h-9 w-full rounded-xl bg-white px-3" />
            </label>
            <label className="space-y-1">
              <span className="font-bold">{km ? 'ចំនួនទឹកប្រាក់' : 'Amount'}</span>
              <input type="number" step="any" min={0} max={owed} value={amount} onChange={(e) => setAmount(e.target.value)} className="h-9 w-full rounded-xl bg-white px-3 font-code-mono" />
              {paidNow > 0 && paidNow < owed - 0.004 && (
                <span className="block text-[11px] text-amber-700">
                  {km ? 'នៅសល់' : 'The rest'} {f(owed - paidNow)} {km ? 'ជាគណនីត្រូវទទួល' : 'stays owed (Accounts Receivable)'}
                </span>
              )}
            </label>
            <label className="space-y-1">
              <span className="font-bold">{km ? 'លេខយោង' : 'Reference'}</span>
              <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder={km ? 'លេខប្រតិបត្តិការ' : 'Transaction no.'} className="h-9 w-full rounded-xl bg-white px-3" />
            </label>
          </div>
        )}

        {order.stockDeducted ? (
          <p className="flex items-center gap-1.5 rounded-2xl bg-emerald-50 px-3 py-2 font-semibold text-emerald-800 ring-1 ring-emerald-200">
            <Icon name="inventory_2" className="text-[16px]" /> {km ? 'ស្តុកបានកាត់រួចហើយ' : 'Stock already taken out for this order'}
          </p>
        ) : (
          <p className="flex items-center gap-1.5 rounded-2xl bg-blue-50 px-3 py-2 text-[12.5px] font-semibold text-blue-800 ring-1 ring-blue-200">
            <Icon name="inventory_2" className="text-[16px]" /> {km ? 'ស្តុកនឹងត្រូវកាត់ដោយស្វ័យប្រវត្តិពេលបញ្ជាក់' : 'Stock will be deducted automatically on confirm'}
          </p>
        )}

        <div className="overflow-hidden rounded-2xl ring-1 ring-outline-variant/20">
          <div className="bg-surface-container-low/70 px-3 py-2 font-bold text-on-surface-variant">{km ? 'ការកត់ត្រាក្នុងបញ្ជី' : 'What goes into the books'}</div>
          <table className="w-full">
            <tbody className="divide-y divide-outline-variant/10">
              {rows.map((r, i) => (
                <tr key={i}>
                  <td className={cx('w-10 px-3 py-1.5 font-code-mono font-bold', r.side === 'Dr' ? 'text-indigo-700' : 'text-emerald-700')}>{r.side}</td>
                  <td className={cx('py-1.5', r.side === 'Cr' && 'pl-4')}>{r.label}</td>
                  <td className="px-3 py-1.5 text-right font-code-mono">{r.amount}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-outline-variant/10 px-3 py-1.5 text-[11px] text-outline">
            {km
              ? 'គណនីលក់ ស្តុក និងថ្លៃដើម យកតាមការកំណត់ពេលបង្កើតផលិតផល។'
              : 'Sales, inventory and cost accounts come from each product (set when the product is created).'}
          </p>
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-9 rounded-full bg-surface-container px-4 font-bold">
            {km ? 'បោះបង់' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={mut.isPending || (settle === 'PAID' && paidNow <= 0)}
            onClick={() => mut.mutate()}
            className="h-9 rounded-full bg-indigo-600 px-5 font-bold text-white disabled:opacity-45"
          >
            {mut.isPending ? (km ? 'កំពុងចេញ…' : 'Working…') : km ? 'ចេញវិក្កយបត្រ' : 'Issue invoice'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
