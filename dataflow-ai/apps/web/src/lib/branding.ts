import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

export interface Branding {
  companyName: string;
  productName: string;
}

const FALLBACK: Branding = { companyName: 'AutoBooks', productName: 'AutoBooks' };

/** Company / product names (admin-editable setting "company.name"). Public endpoint, cached. */
export function useBranding(): Branding {
  const q = useQuery({ queryKey: ['branding'], queryFn: () => api<Branding>('/branding'), staleTime: 5 * 60_000 });
  const b = q.data ?? FALLBACK;
  useEffect(() => {
    document.title = b.companyName === b.productName ? b.companyName : `${b.companyName} · ${b.productName}`;
  }, [b.companyName, b.productName]);
  return b;
}
