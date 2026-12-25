import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import { toast } from '@/stores';
import { useI18n } from '@/lib/i18n';
import { Modal } from '@/components/ui';
import { MoneyAccountSelect } from './MoneyAccountSelect';

export interface CollectTarget {
  id: string;
  orderNumber: string;
  customerName: string;
  grandTotal: number;
  deposit: number;
  balance: number;
}

type Method = 'CASH' | 'BANK_TRANSFER' | 'KHQR' | 'CARD';

/** Collect what a customer still owes on an invoiced order: Dr Cash / Bank (the chosen account), Cr Accounts Receivable. */
export function CollectPaymentModal({ target, onClose, onDone }: { target: CollectTarget | null; onClose: () => void; onDone: () => void }) {
  const { lang } = useI18n();
  const km = lang === 'km';
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<Method>('BANK_TRANSFER');
  const [account, setAccount] = useState('');
  const [reference, setReference] = useState('');

  useEffect(() => {
    if (!target) return;
    setAmount(target.balance.toFixed(2));
    setReference('');
  }, [target]);

  const value = Math.round((Number(amount) || 0) * 100) / 100;
  const mut = useMutation({
    mutationFn: () =>
      api(`/commerce/orders/${target!.id}/payments`, {
        method: 'POST',
        body: { amount: value, method, ledgerAccountCode: account || null, reference: reference.trim() || null },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានកត់ត្រាការទូទាត់' : `Payment of $${value.toFixed(2)} recorded for ${target!.orderNumber}`);
      onDone();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!target) return null;
  const rest = Math.max(0, Math.round((target.balance - value) * 100) / 100);
  return (
    <Modal open onClose={onClose} title={`${km ? 'ទទួលការបង់ប្រាក់' : 'Collect payment'} — ${target.orderNumber}`}>
      <div className="space-y-3 text-xs">
        <div className="rounded-2xl bg-surface-container-low/70 p-3">
          <div className="flex justify-between font-semibold">
            <span>{target.customerName}</span>
            <span className="font-code-mono">${target.grandTotal.toFixed(2)}</span>
          </div>
          {target.deposit > 0 && (
            <div className="mt-1 flex justify-between text-emerald-700">
              <span>{km ? 'ប្រាក់កក់' : 'Deposit paid'}</span>
              <span className="font-code-mono">${target.deposit.toFixed(2)}</span>
            </div>
          )}
          <div className="mt-1 flex justify-between font-bold text-rose-700">
            <span>{km ? 'នៅជំពាក់' : 'Still owed'}</span>
            <span className="font-code-mono">${target.balance.toFixed(2)}</span>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="font-bold">{km ? 'ចំនួនទឹកប្រាក់' : 'Amount'}</span>
            <input type="number" step="any" min={0} max={target.balance} value={amount} onChange={(e) => setAmount(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
          </label>
          <label className="space-y-1">
            <span className="font-bold">{km ? 'វិធីបង់' : 'Method'}</span>
            <select value={method} onChange={(e) => setMethod(e.target.value as Method)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
              <option value="BANK_TRANSFER">{km ? 'ផ្ទេរតាមធនាគារ' : 'Bank transfer'}</option>
              <option value="KHQR">Bakong KHQR</option>
              <option value="CASH">{km ? 'សាច់ប្រាក់' : 'Cash'}</option>
              <option value="CARD">{km ? 'កាត' : 'Card'}</option>
            </select>
          </label>
          <label className="col-span-2 space-y-1">
            <span className="font-bold">{km ? 'ចូលគណនី' : 'Into account'}</span>
            <MoneyAccountSelect method={method} value={account} onChange={setAccount} />
          </label>
          <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder={km ? 'លេខយោង' : 'Reference (optional)'} className="col-span-2 h-9 rounded-xl bg-surface-container-low px-3" />
        </div>
        <p className="text-[11px] text-outline">
          {km ? 'Dr សាច់ប្រាក់/ធនាគារ · Cr គណនីត្រូវទទួល' : 'Dr Cash / Bank · Cr Accounts Receivable'}
          {rest > 0 && value > 0 && <> · {km ? 'នៅសល់' : 'still owed after this'} ${rest.toFixed(2)}</>}
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-9 rounded-full bg-surface-container px-4 font-bold">
            {km ? 'បោះបង់' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={mut.isPending || value <= 0 || value > target.balance + 0.01}
            onClick={() => mut.mutate()}
            className="h-9 rounded-full bg-emerald-600 px-5 font-bold text-white disabled:opacity-45"
          >
            {km ? 'កត់ត្រាការបង់' : `Record $${value.toFixed(2)}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
