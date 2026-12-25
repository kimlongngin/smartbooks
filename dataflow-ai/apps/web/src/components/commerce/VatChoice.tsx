import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useActiveCompany } from '@/stores';
import { useI18n } from '@/lib/i18n';

/** VAT: every sale charges VAT · NO_VAT: not VAT-registered · BOTH: choose on each sale */
export type TaxMode = 'VAT' | 'NO_VAT' | 'BOTH';

export function useTaxMode() {
  const activeCompany = useActiveCompany();
  return useQuery({
    queryKey: ['commerce', 'tax-mode', activeCompany?.id],
    queryFn: () => api<{ mode: TaxMode; defaultVatRate: number }>('/commerce/tax-mode'),
    staleTime: 60_000,
  });
}

/**
 * The VAT % of a sale, following the company's GDT tax setting:
 *  - not VAT-registered → fixed at "No VAT"
 *  - charges VAT        → VAT % box
 *  - both               → "With VAT" / "No VAT" switch (+ % when with VAT)
 */
export function VatChoice({
  value,
  onChange,
  className,
  compact,
}: {
  value: number;
  onChange: (rate: number) => void;
  /** Class for the % number box. */
  className?: string;
  compact?: boolean;
}) {
  const { lang } = useI18n();
  const km = lang === 'km';
  const q = useTaxMode();
  const mode = q.data?.mode ?? 'VAT';
  const defaultRate = q.data?.defaultVatRate ?? 10;

  // A company without VAT never charges it.
  useEffect(() => {
    if (q.data?.mode === 'NO_VAT' && value !== 0) onChange(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data?.mode]);

  const box = (
    <input
      type="number"
      min={0}
      max={50}
      value={value}
      onChange={(e) => onChange(Math.min(50, Math.max(0, Number(e.target.value) || 0)))}
      className={className ?? 'h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono'}
    />
  );

  if (mode === 'NO_VAT') {
    return (
      <div
        className={`flex items-center gap-1 rounded-xl bg-slate-100 px-3 text-slate-600 ${compact ? 'h-8 text-[11px]' : 'h-9 text-xs'}`}
        title={km ? 'ក្រុមហ៊ុនមិនបានចុះបញ្ជីអតប (កំណត់នៅទំព័រពន្ធ)' : 'Company is not VAT-registered (change it on the Tax page)'}
      >
        <span className="material-symbols-outlined text-[15px]">block</span>
        {km ? 'គ្មានអតប' : 'No VAT'}
      </div>
    );
  }
  if (mode === 'VAT') return box;

  const withVat = value > 0;
  const chip = (on: boolean) =>
    `flex-1 rounded-lg px-2 font-semibold transition ${compact ? 'h-7 text-[11px]' : 'h-8 text-xs'} ${
      on ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
    }`;
  return (
    <div className="space-y-1">
      <div className="flex gap-1 rounded-xl bg-slate-100 p-0.5">
        <button type="button" className={chip(withVat)} onClick={() => !withVat && onChange(defaultRate)}>
          {km ? 'មានអតប' : 'With VAT'}
        </button>
        <button type="button" className={chip(!withVat)} onClick={() => withVat && onChange(0)}>
          {km ? 'គ្មានអតប' : 'No VAT'}
        </button>
      </div>
      {withVat && !compact && box}
    </div>
  );
}
