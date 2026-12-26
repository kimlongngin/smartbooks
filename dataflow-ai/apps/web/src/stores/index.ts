import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { CompanyRole } from '@dataflow/shared';
import { api, setActiveCompanyId, setCsrfToken } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';

export type Role = 'USER' | 'ADMIN';
export interface User {
  id: string;
  email: string;
  name: string;
  title: string | null;
  role: Role;
}

export interface CompanySummary {
  id: string;
  name: string;
  displayName: string | null;
  slug: string;
  logoUrl: string | null;
  industry: string | null;
  country: string | null;
  baseCurrency: string;
  timezone: string;
  status: string;
  myRole: CompanyRole | null;
  lastActivityAt?: string;
  counts?: { members: number; datasets: number; dashboards: number; uploadedFiles: number; etlJobs: number };
}

interface CompanyState {
  companies: CompanySummary[];
  activeCompanyId: string | null;
  loaded: boolean;
  loadCompanies: (preferredId?: string | null) => Promise<void>;
  switchCompany: (companyId: string, persistPref?: boolean) => Promise<void>;
  clear: () => void;
}

export const useCompany = create<CompanyState>((set, get) => ({
  companies: [],
  activeCompanyId: null,
  loaded: false,
  loadCompanies: async (preferredId) => {
    try {
      const r = await api<{ items: CompanySummary[]; lastCompanyId: string | null }>('/companies');
      const items = r.items ?? [];
      const current = get().activeCompanyId;
      const desired =
        (preferredId && items.some((c) => c.id === preferredId) ? preferredId : null) ??
        (current && items.some((c) => c.id === current) ? current : null) ??
        (r.lastCompanyId && items.some((c) => c.id === r.lastCompanyId) ? r.lastCompanyId : null) ??
        items[0]?.id ??
        null;
      setActiveCompanyId(desired);
      set({ companies: items, activeCompanyId: desired, loaded: true });
    } catch {
      set({ loaded: true });
    }
  },
  switchCompany: async (companyId, persistPref = true) => {
    const prev = get().activeCompanyId;
    setActiveCompanyId(companyId);
    set({ activeCompanyId: companyId });
    if (persistPref) {
      await api('/me/preferences', { method: 'PATCH', body: { lastCompanyId: companyId } }).catch(() => undefined);
    }
    if (prev !== companyId) {
      // Reset tenant-scoped queries so stale data from the prior company is cleared AND mounted views refetch immediately
      await queryClient.resetQueries({
        predicate: (q) => !['health', 'branding', 'companies'].includes(String(q.queryKey[0])),
      });
    }
  },
  clear: () => {
    setActiveCompanyId(null);
    set({ companies: [], activeCompanyId: null, loaded: false });
  },
}));

export function useActiveCompany() {
  const companies = useCompany((s) => s.companies);
  const activeCompanyId = useCompany((s) => s.activeCompanyId);
  return companies.find((c) => c.id === activeCompanyId) ?? null;
}

interface AuthState {
  user: User | null;
  status: 'unknown' | 'authenticated' | 'anonymous';
  bootstrap: () => Promise<void>;
  login: (email: string, password: string) => Promise<User>;
  register: (name: string, email: string, password: string, opts?: { skipDefaultCompany?: boolean; privacyAccepted?: boolean }) => Promise<User>;
  logout: () => Promise<void>;
  clear: () => void;
}

export const useAuth = create<AuthState>((set) => ({
  user: null,
  status: 'unknown',
  bootstrap: async () => {
    try {
      const r = await api<{ user: User; csrfToken: string; lastCompanyId?: string | null }>('/auth/me');
      setCsrfToken(r.csrfToken);
      set({ user: r.user, status: 'authenticated' });
      await useCompany.getState().loadCompanies(r.lastCompanyId);
    } catch {
      useCompany.getState().clear();
      set({ user: null, status: 'anonymous' });
    }
  },
  login: async (email, password) => {
    const r = await api<{ user: User; csrfToken: string }>('/auth/login', { body: { email, password } });
    setCsrfToken(r.csrfToken);
    set({ user: r.user, status: 'authenticated' });
    await useCompany.getState().loadCompanies();
    return r.user;
  },
  register: async (name, email, password, opts) => {
    const r = await api<{ user: User; csrfToken: string; lastCompanyId?: string | null }>('/auth/register', {
      body: { name, email, password, ...(opts?.skipDefaultCompany ? { skipDefaultCompany: true } : {}), ...(opts?.privacyAccepted ? { privacyAccepted: true } : {}) },
    });
    setCsrfToken(r.csrfToken);
    set({ user: r.user, status: 'authenticated' });
    await useCompany.getState().loadCompanies(r.lastCompanyId);
    return r.user;
  },
  logout: async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      setCsrfToken(null);
      useCompany.getState().clear();
      queryClient.clear();
      set({ user: null, status: 'anonymous' });
    }
  },
  clear: () => {
    setCsrfToken(null);
    useCompany.getState().clear();
    queryClient.clear();
    set({ user: null, status: 'anonymous' });
  },
}));

interface UiState {
  sidebarCollapsed: boolean;
  mobileNavOpen: boolean;
  toggleSidebar: () => void;
  setMobileNav: (open: boolean) => void;
}
export const useUi = create<UiState>()(
  persist(
    (set) => ({
      sidebarCollapsed: false,
      mobileNavOpen: false,
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setMobileNav: (open) => set({ mobileNavOpen: open }),
    }),
    { name: 'dataflow-ui', partialize: (s) => ({ sidebarCollapsed: s.sidebarCollapsed }) },
  ),
);

export interface Toast {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
}
interface ToastState {
  toasts: Toast[];
  push: (kind: Toast['kind'], message: string) => void;
  dismiss: (id: number) => void;
}
let tid = 0;
export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (kind, message) => {
    const id = ++tid;
    set((s) => ({ toasts: [...s.toasts, { id, kind, message }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 7000 : 4000);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
export const toast = {
  success: (m: string) => useToasts.getState().push('success', m),
  error: (m: string) => useToasts.getState().push('error', m),
  info: (m: string) => useToasts.getState().push('info', m),
};
