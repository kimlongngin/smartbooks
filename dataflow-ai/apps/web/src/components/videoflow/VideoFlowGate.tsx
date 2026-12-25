import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate } from 'react-router-dom';
import { PageLoader } from '@/components/ui';
import { api } from '@/lib/api';
import { useActiveCompany } from '@/stores';

/** AI Video Flow is in no plan. Old links and bookmarks go to Sales unless this company has it turned on. */
export function VideoFlowGate({ children }: { children: ReactNode }) {
  const company = useActiveCompany();
  const entQ = useQuery({
    queryKey: ['subscriptions', 'entitlements', company?.id],
    queryFn: () => api<{ quotas?: { aiVideoFlow?: boolean } }>('/subscriptions/entitlements'),
    enabled: Boolean(company?.id),
    staleTime: 60_000,
    retry: false,
  });
  if (entQ.data?.quotas?.aiVideoFlow) return <>{children}</>;
  if (entQ.isSuccess || entQ.isError) return <Navigate to="/app/commerce" replace />;
  return <PageLoader />;
}
