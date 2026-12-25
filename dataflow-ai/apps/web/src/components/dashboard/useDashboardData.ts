import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { DashboardFilters, DashboardResponse, FilterOptionsResponse, QueryResponse, RecordsResponse } from './types';
import type { LabelContext } from './labels';

/** Removes empty category arrays / empty dates so the request & cache key are canonical. */
export function cleanFilters(f: DashboardFilters): DashboardFilters {
  const out: DashboardFilters = {};
  if (f.dateFrom) out.dateFrom = f.dateFrom;
  if (f.dateTo) out.dateTo = f.dateTo;
  const cats = Object.fromEntries(Object.entries(f.categories ?? {}).filter(([, v]) => v && v.length > 0).map(([k, v]) => [k, [...v].sort()]));
  if (Object.keys(cats).length) out.categories = cats;
  return out;
}

export function useDashboard(id: string | undefined) {
  return useQuery({
    queryKey: ['dashboard', id],
    queryFn: () => api<DashboardResponse>(`/dashboards/${id}`),
    enabled: !!id,
    staleTime: 60_000,
  });
}

/** Runs all widget queries for the current filters; also measures round-trip latency (shown in the header). */
export function useDashboardQuery(id: string | undefined, filters: DashboardFilters, enabled = true) {
  const f = cleanFilters(filters);
  return useQuery({
    queryKey: ['dashboard', id, 'query', f],
    queryFn: async () => {
      const t0 = performance.now();
      const r = await api<QueryResponse>(`/dashboards/${id}/query`, { method: 'POST', body: { filters: f } });
      return { ...r, latencyMs: Math.round(performance.now() - t0) };
    },
    enabled: !!id && enabled,
    placeholderData: keepPreviousData,
  });
}

export function useFilterOptions(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['dashboard', id, 'filter-options'],
    queryFn: () => api<FilterOptionsResponse>(`/dashboards/${id}/filter-options`),
    enabled: !!id && enabled,
    staleTime: 5 * 60_000,
  });
}

export interface RecordsParams {
  page: number;
  pageSize: number;
  sort?: string;
  dir?: 'asc' | 'desc';
}

export function useRecords(id: string | undefined, filters: DashboardFilters, params: RecordsParams, enabled = true, publicToken?: string) {
  const f = cleanFilters(filters);
  const url = publicToken ? `/public/dashboards/${publicToken}/records` : `/dashboards/${id}/records`;
  return useQuery({
    queryKey: ['dashboard', publicToken ?? id, 'records', f, params],
    queryFn: () => api<RecordsResponse>(url, { method: 'POST', body: { filters: f, ...params } }),
    enabled: Boolean(publicToken || id) && enabled,
    placeholderData: keepPreviousData,
  });
}

export function labelContextOf(d: DashboardResponse['dashboard'] | undefined): LabelContext {
  return {
    sourceKind: d?.dataset?.storageKind ?? (d?.widgets.find((w) => w.binding)?.binding?.sourceKind ?? 'generic'),
    columns: d?.layout?.columns ?? [],
  };
}

/** Responsive breakpoint hook (used by the grid to switch between 12-col placement and stacked layout). */
export function useMediaQuery(query: string) {
  const [match, setMatch] = useState(() => (typeof window !== 'undefined' ? window.matchMedia(query).matches : true));
  useEffect(() => {
    const m = window.matchMedia(query);
    const h = () => setMatch(m.matches);
    h();
    m.addEventListener('change', h);
    return () => m.removeEventListener('change', h);
  }, [query]);
  return match;
}

export function useStableFilters(filters: DashboardFilters) {
  const key = JSON.stringify(cleanFilters(filters));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => cleanFilters(filters), [key]);
}
