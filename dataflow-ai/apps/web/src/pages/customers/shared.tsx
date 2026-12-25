import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useActiveCompany } from '@/stores';

/** Shared pieces for the Customers & billing pages (statements, Income Tracker, pricing, batch invoices…). */

export const money = (n: number | null | undefined, digits = 2) =>
  n === null || n === undefined ? '—' : `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const shortDate = (iso: string | null | undefined, km = false) =>
  iso ? new Date(iso).toLocaleDateString(km ? 'km-KH' : 'en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

export const btn = 'inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-4 text-[13px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50';
export const btnPrimary = `${btn} bg-blue-600 text-white shadow-sm hover:bg-blue-700`;
export const btnSecondary = `${btn} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50`;
export const btnGhost = `${btn} text-slate-600 hover:bg-slate-100`;
export const inputCls = 'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-[13px] text-slate-800 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100';

export function PageTitle({ icon, title, actions, gradient = 'from-blue-600 to-indigo-600' }: { icon: string; title: string; subtitle?: ReactNode; actions?: ReactNode; gradient?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h1 className="flex items-center gap-2.5 text-[24px] font-bold tracking-tight text-slate-900">
          <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-sm', gradient)}>
            <Icon name={icon} className="text-[22px]" />
          </span>
          {title}
        </h1>
      </div>
      {actions && <div className="flex flex-wrap gap-2 print:hidden">{actions}</div>}
    </div>
  );
}

export function Panel({ title, icon, right, children, className, bodyClass = 'p-4' }: { title?: ReactNode; icon?: string; right?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={cx('rounded-2xl border border-slate-200 bg-white', className)}>
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
            {icon && <Icon name={icon} className="text-[19px] text-blue-600" />} {title}
          </h2>
          {right}
        </div>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export function Label({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-1 flex items-baseline justify-between gap-2">
      <span className="text-[12px] font-semibold text-slate-600">{children}</span>
      {hint && <span className="text-[11px] text-slate-400">{hint}</span>}
    </div>
  );
}

export function Chip({ tone, icon, children }: { tone: 'green' | 'amber' | 'red' | 'blue' | 'slate' | 'violet'; icon?: string; children: ReactNode }) {
  const cls = { green: 'bg-emerald-50 text-emerald-700', amber: 'bg-amber-50 text-amber-800', red: 'bg-rose-50 text-rose-700', blue: 'bg-blue-50 text-blue-700', slate: 'bg-slate-100 text-slate-600', violet: 'bg-violet-50 text-violet-700' }[tone];
  return (
    <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-bold', cls)}>
      {icon && <Icon name={icon} className="text-[13px]" />}
      {children}
    </span>
  );
}

export interface CustomerLite {
  id: string;
  name: string;
  nameKm?: string | null;
  phone?: string | null;
  customerType: string;
  outstandingBalance?: number | null;
  creditLimit?: number | null;
  creditTermsDays?: number | null;
  tags?: string[];
}

export function useCustomerList(q = '') {
  const company = useActiveCompany();
  return useQuery({
    queryKey: ['crm', 'customers', 'picker', company?.id, q],
    queryFn: () => api<{ items: CustomerLite[] }>('/crm/customers', { query: { q: q || undefined, take: 500 } }),
    enabled: Boolean(company?.id),
    staleTime: 30_000,
  });
}

/** Type-ahead customer picker. */
export function CustomerPicker({ value, onChange, placeholder = 'Search customer…' }: { value: CustomerLite | null; onChange: (c: CustomerLite | null) => void; placeholder?: string }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const list = useCustomerList(q.trim());
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  if (value)
    return (
      <div className="flex h-10 items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/60 px-3">
        <span className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-slate-900">
          <Icon name="person" className="text-[18px] text-blue-600" />
          <span className="truncate">{value.name}</span>
          {value.phone && <span className="truncate text-[12px] font-normal text-slate-500">{value.phone}</span>}
        </span>
        <button type="button" onClick={() => onChange(null)} className="text-slate-400 hover:text-slate-700" aria-label="Change customer">
          <Icon name="close" className="text-[18px]" />
        </button>
      </div>
    );
  return (
    <div className="relative" ref={ref}>
      <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-slate-400" />
      <input value={q} onChange={(e) => (setQ(e.target.value), setOpen(true))} onFocus={() => setOpen(true)} placeholder={placeholder} className={cx(inputCls, 'pl-9')} />
      {open && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
          {list.isLoading ? (
            <div className="px-3 py-3 text-[13px] text-slate-400">Loading…</div>
          ) : (list.data?.items ?? []).length === 0 ? (
            <div className="px-3 py-3 text-[13px] text-slate-400">No customers found</div>
          ) : (
            (list.data?.items ?? []).slice(0, 40).map((c) => (
              <button key={c.id} type="button" onClick={() => (onChange(c), setOpen(false), setQ(''))} className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left hover:bg-slate-50">
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-semibold text-slate-900">{c.name}</span>
                  <span className="block truncate text-[11px] text-slate-400">{[c.phone, c.customerType.toLowerCase()].filter(Boolean).join(' · ')}</span>
                </span>
                {(c.outstandingBalance ?? 0) > 0 && <span className="shrink-0 text-[12px] font-semibold text-rose-600">{money(c.outstandingBalance)}</span>}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export const TYPE_LABEL: Record<string, { en: string; km: string }> = {
  RETAIL: { en: 'Retail', km: 'លក់រាយ' },
  WHOLESALE: { en: 'Wholesale', km: 'លក់ដុំ' },
  CORPORATE: { en: 'Corporate', km: 'ក្រុមហ៊ុន' },
};

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 text-[12px] font-semibold text-slate-500 hover:text-blue-700">
      <Icon name="arrow_back" className="text-[16px]" /> {children}
    </Link>
  );
}
