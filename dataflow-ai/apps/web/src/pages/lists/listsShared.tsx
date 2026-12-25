import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useActiveCompany } from '@/stores';

/** Small shared pieces for the list sections. */
export const money = (n: number, currency = 'USD') =>
  currency === 'KHR' ? `៛${Math.round(n).toLocaleString('en-US')}` : `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const inputCls = 'h-9 w-full rounded-lg border border-slate-300 px-2.5 text-sm';
export const btnPrimary = 'inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-4 py-2 text-sm font-bold text-white hover:bg-slate-900 disabled:opacity-50';
export const btnSecondary = 'inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-sm font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-50';
export interface CoaRow {
  code: string;
  name: string;
  nameKm: string | null;
  accountType: string;
  subType: string;
  isActive: boolean;
}
export function useAccounts() {
  const company = useActiveCompany();
  return useQuery({
    queryKey: ['accounting', 'accounts-list', company?.id],
    queryFn: () => api<{ items: CoaRow[] }>('/accounting/accounts').then((r) => r.items.filter((a) => a.isActive)),
    enabled: Boolean(company?.id),
    staleTime: 60_000,
  });
}
