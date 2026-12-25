import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useActiveCompany } from '@/stores';
import { useI18n } from '@/lib/i18n';

export interface MoneyAccount {
  code: string;
  name: string;
  nameKm: string | null;
  nameZh: string | null;
  subType: 'CASH' | 'BANK' | string;
}

export function useMoneyAccounts() {
  const activeCompany = useActiveCompany();
  return useQuery({
    queryKey: ['commerce', 'money-accounts', activeCompany?.id],
    queryFn: () => api<{ accounts: MoneyAccount[]; defaults: { CASH: string; BANK: string } }>('/commerce/money-accounts'),
    staleTime: 60_000,
  });
}

/**
 * Which Cash / Bank account (from the Chart of Accounts) the money goes into or comes out of, e.g. "10120 ACLEDA".
 * Cash payments list cash accounts; other methods list bank accounts first. Picks the general default when empty.
 */
export function MoneyAccountSelect({
  method,
  value,
  onChange,
  className,
}: {
  method: string;
  value: string;
  onChange: (code: string) => void;
  className?: string;
}) {
  const { lang } = useI18n();
  const km = lang === 'km';
  const q = useMoneyAccounts();
  const all = q.data?.accounts ?? [];
  const isCash = method === 'CASH';
  const choices = isCash ? all.filter((a) => a.subType === 'CASH') : [...all.filter((a) => a.subType === 'BANK'), ...all.filter((a) => a.subType === 'CASH')];
  const fallback = q.data ? (isCash ? q.data.defaults.CASH : q.data.defaults.BANK) : '';

  // Keep the choice valid for the method (e.g. switching to Cash drops a bank account).
  useEffect(() => {
    if (!q.data) return;
    if (!choices.some((c) => c.code === value)) {
      const next = choices.find((c) => c.code === fallback)?.code ?? choices[0]?.code ?? '';
      if (next !== value) onChange(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, method]);

  if (!q.data) return <div className={className}>…</div>;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={className ?? 'h-9 w-full rounded-xl bg-surface-container-low px-3'}>
      {choices.length === 0 && <option value="">{km ? 'គណនីទូទៅ' : isCash ? 'General cash account' : 'General bank account'}</option>}
      {choices.map((a) => (
        <option key={a.code} value={a.code}>
          {a.code} — {km && a.nameKm ? a.nameKm : a.name}
          {a.nameZh ? ` · ${a.nameZh}` : ''}
        </option>
      ))}
    </select>
  );
}
