import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast } from '@/stores';
import { useTaxMode, type TaxMode } from '@/components/commerce/VatChoice';

const OPTIONS: { mode: TaxMode; icon: string; title: string; titleKm: string; body: string; bodyKm: string }[] = [
  {
    mode: 'VAT',
    icon: 'verified',
    title: 'Connect with Tax (VAT)',
    titleKm: 'ភ្ជាប់ជាមួយពន្ធ (អតប ១០%)',
    body: 'Every sale charges VAT (10%). VAT on supplier bills is claimed back (input VAT). Monthly VAT return to GDT.',
    bodyKm: 'ការលក់ទាំងអស់គិតអតប ១០%។ អតបលើវិក្កយបត្រទិញអាចកាត់កងបាន។ ប្រកាសអតបប្រចាំខែទៅ អពដ។',
  },
  {
    mode: 'NO_VAT',
    icon: 'block',
    title: 'No Tax (Not VAT-registered)',
    titleKm: 'មិនភ្ជាប់ពន្ធ (គ្មានអតប)',
    body: 'Sales & POS never charge VAT. VAT on supplier bills is booked as cost. Clean commercial invoices & receipts.',
    bodyKm: 'ការលក់ និង POS មិនគិតអតបទេ។ អតបលើវិក្កយបត្រទិញរាប់ជាថ្លៃដើម។ ចេញវិក្កយបត្រពាណិជ្ជកម្មធម្មតា។',
  },
  {
    mode: 'BOTH',
    icon: 'call_split',
    title: 'Both — Choose on each sale',
    titleKm: 'ទាំងពីរ — ជ្រើសលើការលក់នីមួយៗ',
    body: 'Each POS sale, quotation, or invoice picks "With VAT" (Tax Invoice) or "No VAT" (Commercial). Only VAT sales report to GDT.',
    bodyKm: 'ការលក់ POS សម្រង់តម្លៃ ឬវិក្កយបត្រនីមួយៗអាចជ្រើស «មានអតប» ឬ «គ្មានអតប»។ រាប់តែការលក់មានអតបក្នុងប្រកាសពន្ធ។',
  },
];

/** GDT setting: does this company charge VAT, not at all, or per sale. */
export function TaxModeCard({ km, vatSalesUsd, noVatSalesUsd }: { km: boolean; vatSalesUsd?: number; noVatSalesUsd?: number }) {
  const qc = useQueryClient();
  const q = useTaxMode();
  const current = q.data?.mode;
  const save = useMutation({
    mutationFn: (taxMode: TaxMode) => api('/accounting/settings', { method: 'PUT', body: { taxMode } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['commerce', 'tax-mode'] });
      qc.invalidateQueries({ queryKey: ['tax'] });
      toast.success(km ? 'បានរក្សាទុកការកំណត់ពន្ធ' : 'Tax setting saved');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const money = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-on-surface">{km ? 'តើក្រុមហ៊ុនគិតអតប (VAT) ដែរឬទេ?' : 'Does your company charge VAT?'}</h2>
        </div>
        {current === 'BOTH' && vatSalesUsd !== undefined && (
          <div className="flex gap-2 text-[11px]">
            <span className="rounded-full bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-800">
              {km ? 'លក់មានអតប' : 'VAT sales'} <span className="font-code-mono">{money(vatSalesUsd)}</span>
            </span>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 font-semibold text-slate-700">
              {km ? 'លក់គ្មានអតប' : 'No-VAT sales'} <span className="font-code-mono">{money(noVatSalesUsd ?? 0)}</span>
            </span>
          </div>
        )}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-3">
        {OPTIONS.map((o) => {
          const on = current === o.mode;
          return (
            <button
              key={o.mode}
              type="button"
              title={km ? o.bodyKm : o.body}
              disabled={!q.data || save.isPending}
              onClick={() => !on && save.mutate(o.mode)}
              className={cx(
                'flex items-center justify-between gap-2 rounded-2xl px-4 py-3 text-left ring-1 transition',
                on ? 'bg-primary-fixed/60 ring-2 ring-primary' : 'bg-surface-container-low/50 ring-outline-variant/20 hover:bg-surface-container-low',
              )}
            >
              <span className="inline-flex items-center gap-2 text-sm font-bold text-on-surface">
                <Icon name={o.icon} className="text-[18px] text-primary" /> {km ? o.titleKm : o.title}
              </span>
              <Icon name={on ? 'radio_button_checked' : 'radio_button_unchecked'} className={cx('shrink-0 text-[18px]', on ? 'text-primary' : 'text-outline')} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
