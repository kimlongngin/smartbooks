import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useActiveCompany } from '@/stores';
import type { OrderAttention } from '@/lib/orderAlertSound';

type NavCounts = { counts: Record<string, number>; alerts: Record<string, boolean>; orders?: OrderAttention | null };

/** The red order badges (same request and cache as the left menu's counts). */
export function useOrderAttention() {
  const company = useActiveCompany();
  const q = useQuery({
    enabled: Boolean(company?.id),
    queryKey: ['me', 'nav-counts', company?.id],
    queryFn: () => api<NavCounts>('/me/nav-counts'),
    refetchInterval: 15_000,
    retry: false,
  });
  return q.data?.orders ?? null;
}

/** While a list is open, what came in is no longer "new" for this person (ALL = orders from online + AI chat). */
export function useMarkOrdersSeen(area: 'ALL' | 'ONLINE' | 'AI', active: boolean, newCount: number) {
  const qc = useQueryClient();
  const company = useActiveCompany();
  useEffect(() => {
    if (!active || !company?.id || newCount <= 0) return;
    // Give the person a moment to see what is new before the badge goes.
    const timer = window.setTimeout(() => {
      void api('/commerce/order-alerts/seen', { method: 'POST', body: { area } })
        .then(() => qc.invalidateQueries({ queryKey: ['me', 'nav-counts'] }))
        .catch(() => {});
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [active, area, company?.id, newCount, qc]);
}
