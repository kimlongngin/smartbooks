import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, ErrorState, Icon, Modal, Pagination, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtInt, relativeTime } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

interface BiFolder {
  id: string;
  name: string;
  color: string;
  _count: { dashboards: number };
}

interface BiDashboard {
  id: string;
  title: string;
  description: string | null;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  category: string;
  visibility: 'PRIVATE' | 'WORKSPACE' | 'TEAM' | 'SPECIFIC';
  sourceType: string;
  viewCount: number;
  updatedAt: string;
  lastViewedAt: string | null;
  deletedAt: string | null;
  owner: { id: string; name: string; email: string } | null;
  folder: { id: string; name: string; color: string } | null;
  dataset: { id: string; name: string; status: string } | null;
  refreshStatus: 'UP_TO_DATE' | 'FAILED' | 'REFRESHING' | 'MISSING_SOURCE' | 'SMART_FORM_LIVE' | 'UNKNOWN';
  lastRefreshedAt: string | null;
  refreshError: string | null;
  tags: { id: string; name: string; color: string }[];
  isFavorite: boolean;
  _count: { widgets: number; permissions: number; versions: number };
}

interface BiListResp {
  items: BiDashboard[];
  total: number;
  page: number;
  pageSize: number;
  folders: BiFolder[];
  tags: { id: string; name: string }[];
  datasets: { id: string; name: string }[];
  owners: { id: string; name: string }[];
  viewPreference: { displayMode: 'GRID' | 'LIST' | 'TABLE'; sortBy: string; groupBy: string; defaultCollection: string };
  collectionCounts: { favorites: number; drafts: number; published: number; archived: number; trash: number };
}

const CATEGORIES = ['General', 'Sales', 'Finance', 'Inventory', 'Retail', 'CRM', 'HR & Payroll', 'Procurement', 'Operations'];

interface CategoryTheme {
  label: string;
  icon: string;
  primary: string;
  secondary: string;
  accent: string;
  canvasBg: string;
  badgeText: string;
  variant: 'area-donut' | 'bars-donut' | 'dual-bars';
}

const CATEGORY_THEMES: Record<string, CategoryTheme> = {
  Sales: {
    label: 'Sales',
    icon: 'trending_up',
    primary: '#4f46e5',
    secondary: '#818cf8',
    accent: '#06b6d4',
    canvasBg: '#eef2ff',
    badgeText: 'text-indigo-700',
    variant: 'area-donut',
  },
  Finance: {
    label: 'Finance',
    icon: 'account_balance',
    primary: '#059669',
    secondary: '#34d399',
    accent: '#0ea5e9',
    canvasBg: '#ecfdf5',
    badgeText: 'text-emerald-700',
    variant: 'dual-bars',
  },
  Inventory: {
    label: 'Inventory',
    icon: 'inventory_2',
    primary: '#d97706',
    secondary: '#fbbf24',
    accent: '#f97316',
    canvasBg: '#fffbeb',
    badgeText: 'text-amber-700',
    variant: 'bars-donut',
  },
  Retail: {
    label: 'Retail',
    icon: 'storefront',
    primary: '#e11d48',
    secondary: '#fb7185',
    accent: '#f59e0b',
    canvasBg: '#fff1f2',
    badgeText: 'text-rose-700',
    variant: 'bars-donut',
  },
  CRM: {
    label: 'CRM',
    icon: 'groups',
    primary: '#7c3aed',
    secondary: '#a78bfa',
    accent: '#ec4899',
    canvasBg: '#f5f3ff',
    badgeText: 'text-violet-700',
    variant: 'area-donut',
  },
  'HR & Payroll': {
    label: 'HR & Payroll',
    icon: 'badge',
    primary: '#0891b2',
    secondary: '#22d3ee',
    accent: '#6366f1',
    canvasBg: '#ecfeff',
    badgeText: 'text-cyan-700',
    variant: 'dual-bars',
  },
  Procurement: {
    label: 'Procurement',
    icon: 'local_shipping',
    primary: '#ea580c',
    secondary: '#fb923c',
    accent: '#eab308',
    canvasBg: '#fff7ed',
    badgeText: 'text-orange-700',
    variant: 'bars-donut',
  },
  Operations: {
    label: 'Operations',
    icon: 'precision_manufacturing',
    primary: '#0d9488',
    secondary: '#2dd4bf',
    accent: '#3b82f6',
    canvasBg: '#f0fdfa',
    badgeText: 'text-teal-700',
    variant: 'area-donut',
  },
  General: {
    label: 'Analytics',
    icon: 'insights',
    primary: '#4f46e5',
    secondary: '#818cf8',
    accent: '#10b981',
    canvasBg: '#f1f5f9',
    badgeText: 'text-slate-700',
    variant: 'area-donut',
  },
};

function inferCategoryTheme(d: BiDashboard): CategoryTheme {
  if (d.category && d.category !== 'General' && CATEGORY_THEMES[d.category]) {
    return CATEGORY_THEMES[d.category];
  }
  const haystack = `${d.title} ${d.dataset?.name ?? ''}`.toLowerCase();
  if (/profit|loss|p&l|asset|turnover|yoy|year-over-year|finance|margin|tax|cash|budget|expense/.test(haystack)) {
    return CATEGORY_THEMES.Finance;
  }
  if (/inventory|stock|warehouse|sku|supply/.test(haystack)) {
    return CATEGORY_THEMES.Inventory;
  }
  if (/beverage|retail|store|shop|pos|product/.test(haystack)) {
    return CATEGORY_THEMES.Retail;
  }
  if (/sale|revenue|order|executive|invoice|commerce/.test(haystack)) {
    return CATEGORY_THEMES.Sales;
  }
  if (/hr|payroll|employee|staff|attendance/.test(haystack)) {
    return CATEGORY_THEMES['HR & Payroll'];
  }
  if (/crm|customer|lead|funnel|client/.test(haystack)) {
    return CATEGORY_THEMES.CRM;
  }
  if (/procurement|vendor|purchase/.test(haystack)) {
    return CATEGORY_THEMES.Procurement;
  }
  if (/operation|logistics|production|fleet/.test(haystack)) {
    return CATEGORY_THEMES.Operations;
  }
  return CATEGORY_THEMES.General;
}

function DashboardThumbnail({ d, theme }: { d: BiDashboard; theme: CategoryTheme }) {
  const seed = d.id.split('').reduce((acc, ch, i) => acc + ch.charCodeAt(0) * (i + 1), 0);
  const gradId = `bi-grad-${d.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}`;
  const pts = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const x = 6 + i * 24;
    const y = 12 + ((seed * (i + 2) + i * 17) % 34);
    return { x, y };
  });
  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
  const areaPath = `${linePath} L ${pts[pts.length - 1].x} 54 L ${pts[0].x} 54 Z`;
  const bars = [0, 1, 2, 3, 4, 5, 6].map((i) => 16 + ((seed * (i + 3) + i * 13) % 34));
  const donutPct = 42 + (seed % 36);
  const donutPct2 = 16 + (seed % 18);

  return (
    <div
      className="relative h-36 w-full overflow-hidden rounded-t-3xl border-b border-outline-variant/10 p-3 pt-10"
      style={{
        backgroundColor: theme.canvasBg,
        backgroundImage: 'radial-gradient(rgba(15,23,42,0.06) 1px, transparent 1px)',
        backgroundSize: '12px 12px',
      }}
    >
      {/* Miniature BI Dashboard Canvas */}
      <div className="flex h-full flex-col gap-2">
        {/* Mini KPI Strip (3 cards) */}
        <div className="grid grid-cols-3 gap-1.5">
          {[0, 1, 2].map((k) => (
            <div key={k} className="rounded-lg bg-white/90 px-2 py-1.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ring-1 ring-black/[0.04]">
              <div className="flex items-center justify-between">
                <span className="h-1 w-7 rounded-full bg-slate-200" />
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: k === 0 ? theme.primary : k === 1 ? theme.accent : theme.secondary }}
                />
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-1">
                <span className="h-2 rounded-full bg-slate-800/80" style={{ width: `${46 + ((seed + k * 19) % 28)}%` }} />
                <span className="h-1.5 w-4 rounded-full bg-emerald-400/70" />
              </div>
            </div>
          ))}
        </div>

        {/* Mini Charts Row */}
        <div className="grid min-h-0 flex-1 grid-cols-12 gap-1.5">
          {/* Main Chart Card */}
          <div className="col-span-8 flex items-center justify-center rounded-lg bg-white/90 p-1.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ring-1 ring-black/[0.04]">
            {theme.variant === 'bars-donut' ? (
              <svg viewBox="0 0 156 56" className="h-full w-full" aria-hidden="true">
                {[14, 28, 42].map((gy) => (
                  <line key={gy} x1="4" y1={gy} x2="152" y2={gy} stroke="#e2e8f0" strokeWidth="0.7" strokeDasharray="2 2" />
                ))}
                {bars.map((bh, i) => (
                  <rect
                    key={i}
                    x={8 + i * 21}
                    y={52 - bh}
                    width="12"
                    height={bh}
                    rx="3"
                    fill={i === bars.length - 1 ? theme.primary : theme.secondary}
                    fillOpacity={i === bars.length - 1 ? 0.95 : 0.45 + (i % 3) * 0.14}
                  />
                ))}
              </svg>
            ) : (
              <svg viewBox="0 0 156 56" className="h-full w-full" aria-hidden="true">
                <defs>
                  <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={theme.primary} stopOpacity="0.32" />
                    <stop offset="100%" stopColor={theme.primary} stopOpacity="0.02" />
                  </linearGradient>
                </defs>
                {[14, 28, 42].map((gy) => (
                  <line key={gy} x1="4" y1={gy} x2="152" y2={gy} stroke="#e2e8f0" strokeWidth="0.7" strokeDasharray="2 2" />
                ))}
                <path d={areaPath} fill={`url(#${gradId})`} />
                <path d={linePath} fill="none" stroke={theme.primary} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                {pts.map((p, i) => (
                  <circle key={i} cx={p.x} cy={p.y} r={i === pts.length - 1 ? '2.8' : '1.6'} fill={i === pts.length - 1 ? theme.primary : '#ffffff'} stroke={theme.primary} strokeWidth="1.2" />
                ))}
              </svg>
            )}
          </div>

          {/* Secondary Chart Card */}
          <div className="col-span-4 flex items-center justify-center rounded-lg bg-white/90 p-1.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ring-1 ring-black/[0.04]">
            {theme.variant === 'dual-bars' ? (
              <div className="flex w-full flex-col gap-1.5 px-0.5">
                {[78, 56, 40].map((w, i) => (
                  <div key={i} className="space-y-0.5">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(95, w + ((seed + i * 7) % 15))}%`,
                          backgroundColor: i === 0 ? theme.primary : i === 1 ? theme.accent : theme.secondary,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <svg viewBox="0 0 42 42" className="h-11 w-11" aria-hidden="true">
                <circle cx="21" cy="21" r="14" fill="none" stroke="#e2e8f0" strokeWidth="5" />
                <circle
                  cx="21"
                  cy="21"
                  r="14"
                  fill="none"
                  stroke={theme.primary}
                  strokeWidth="5"
                  strokeDasharray={`${donutPct} ${100 - donutPct}`}
                  strokeDashoffset="25"
                  strokeLinecap="round"
                />
                <circle
                  cx="21"
                  cy="21"
                  r="14"
                  fill="none"
                  stroke={theme.accent}
                  strokeWidth="5"
                  strokeDasharray={`${donutPct2} ${100 - donutPct2}`}
                  strokeDashoffset={25 - donutPct}
                  strokeLinecap="round"
                />
              </svg>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function isBoilerplateDescription(desc: string | null | undefined): boolean {
  if (!desc) return true;
  return /^(Auto-generated|Generated from SME template)/i.test(desc.trim());
}

function RefreshBadge({ status, error }: { status: BiDashboard['refreshStatus']; error: string | null }) {
  if (status === 'UP_TO_DATE' || status === 'SMART_FORM_LIVE') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> {status === 'SMART_FORM_LIVE' ? 'Smart Form Live' : 'Up to date'}
      </span>
    );
  }
  if (status === 'FAILED') {
    return (
      <span title={error ?? 'Last ETL refresh failed'} className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800">
        <Icon name="warning" className="text-[12px]" /> Refresh Failed
      </span>
    );
  }
  if (status === 'MISSING_SOURCE') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
        <Icon name="link_off" className="text-[12px]" /> No Source
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-800">
      {status === 'REFRESHING' ? 'Refreshing…' : 'Check Source'}
    </span>
  );
}

export function DashboardWorkspace({ mode }: { mode: 'admin' | 'user' }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();

  const [collection, setCollection] = useState('all');
  const [folderId, setFolderId] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [datasetFilter, setDatasetFilter] = useState('');
  const [ownerFilter, setOwnerFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortBy, setSortBy] = useState('updated_desc');
  const [groupBy, setGroupBy] = useState<'none' | 'folder' | 'category' | 'dataset' | 'owner' | 'status'>('none');
  const [displayMode, setDisplayMode] = useState<'GRID' | 'LIST' | 'TABLE'>('GRID');
  const [page, setPage] = useState(1);
  const [prefLoaded, setPrefLoaded] = useState(false);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [dragDashId, setDragDashId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const activeSecondaryFilters = [datasetFilter, ownerFilter, statusFilter, groupBy !== 'none' ? groupBy : ''].filter(Boolean).length;

  // Modals
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [editDash, setEditDash] = useState<BiDashboard | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editCat, setEditCat] = useState('General');
  const [editFolder, setEditFolder] = useState('');
  const [editVis, setEditVis] = useState<BiDashboard['visibility']>('WORKSPACE');
  const [editTags, setEditTags] = useState('');

  const [versionsDash, setVersionsDash] = useState<BiDashboard | null>(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);

  const scope = mode === 'admin' ? 'all' : undefined;

  const q = useQuery({
    queryKey: ['bi-workspace', activeCompany?.id, { mode, collection, folderId, search, categoryFilter, datasetFilter, ownerFilter, statusFilter, sortBy, page }],
    queryFn: () =>
      api<BiListResp>('/bi-workspace/dashboards', {
        query: {
          scope,
          collection,
          folderId: folderId || undefined,
          q: search || undefined,
          category: categoryFilter || undefined,
          datasetId: datasetFilter || undefined,
          ownerId: ownerFilter || undefined,
          status: statusFilter || undefined,
          sortBy,
          page,
          pageSize: 18,
        },
      }),
    placeholderData: (prev) => prev,
  });

  useEffect(() => {
    if (q.data?.viewPreference && !prefLoaded) {
      setDisplayMode(q.data.viewPreference.displayMode);
      setSortBy(q.data.viewPreference.sortBy || 'updated_desc');
      setGroupBy((q.data.viewPreference.groupBy as any) || 'none');
      setPrefLoaded(true);
    }
  }, [q.data?.viewPreference, prefLoaded]);

  const versionsQ = useQuery({
    queryKey: ['bi-workspace', 'versions', versionsDash?.id],
    queryFn: () => api<{ items: { id: string; version: number; title: string; status: string; changelog: string | null; createdAt: string }[] }>(`/bi-workspace/dashboards/${versionsDash!.id}/versions`),
    enabled: Boolean(versionsDash),
  });

  const aiMut = useMutation({
    mutationFn: () =>
      api<{
        unfiledCount: number;
        categorySuggestions: { dashboardId: string; title: string; currentCategory: string; suggestedCategory: string }[];
        potentialDuplicates: { count: number; dashboards: { id: string; title: string }[] }[];
      }>('/bi-workspace/ai-suggestions', { method: 'POST', body: { scope } }),
  });

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['bi-workspace'] });

  const savePref = (patch: { displayMode?: 'GRID' | 'LIST' | 'TABLE'; sortBy?: string; groupBy?: string }) => {
    if (patch.displayMode) setDisplayMode(patch.displayMode);
    if (patch.sortBy) setSortBy(patch.sortBy);
    if (patch.groupBy) setGroupBy(patch.groupBy as any);
    void api('/bi-workspace/preferences', { method: 'PUT', body: patch }).catch(() => {});
  };

  const createFolderMut = useMutation({
    mutationFn: () => api('/bi-workspace/folders', { method: 'POST', body: { name: newFolderName.trim() } }),
    onSuccess: () => {
      toast.success('Folder created');
      setNewFolderName('');
      setFolderModalOpen(false);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const deleteFolderMut = useMutation({
    mutationFn: (id: string) => api(`/bi-workspace/folders/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.info('Empty folder deleted');
      setFolderId('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const favMut = useMutation({
    mutationFn: (id: string) => api(`/bi-workspace/dashboards/${id}/favorite`, { method: 'POST' }),
    onSuccess: () => invalidate(),
  });

  const metaMut = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api(`/bi-workspace/dashboards/${id}/meta`, { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success('Dashboard updated');
      setEditDash(null);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const dupMut = useMutation({
    mutationFn: (id: string) => api(`/bi-workspace/dashboards/${id}/duplicate`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Dashboard duplicated as Draft');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const lifecycleMut = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'PUBLISH' | 'UNPUBLISH' | 'ARCHIVE' | 'SOFT_DELETE' | 'RESTORE' }) =>
      api(`/bi-workspace/dashboards/${id}/lifecycle`, { method: 'POST', body: { action } }),
    onSuccess: (_r, v) => {
      toast.success(`Action ${v.action.replace('_', ' ')} completed`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const saveVersionMut = useMutation({
    mutationFn: (id: string) => api(`/bi-workspace/dashboards/${id}/versions`, { method: 'POST', body: {} }),
    onSuccess: () => {
      toast.success('Version snapshot saved');
      void qc.invalidateQueries({ queryKey: ['bi-workspace', 'versions'] });
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const restoreVersionMut = useMutation({
    mutationFn: ({ dashId, verId }: { dashId: string; verId: string }) =>
      api(`/bi-workspace/dashboards/${dashId}/versions/${verId}/restore`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Version restored to Draft (review before publishing)');
      setVersionsDash(null);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const bulkMut = useMutation({
    mutationFn: (payload: { action: string; folderId?: string | null; category?: string; tag?: string }) =>
      api<{ affected: number }>('/bi-workspace/dashboards/bulk', {
        method: 'POST',
        body: { ...payload, dashboardIds: selectedIds },
      }),
    onSuccess: (res, vars) => {
      toast.success(`${vars.action.replace('_', ' ')}: ${res.affected} dashboard(s) updated`);
      setSelectedIds([]);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openEditModal = (d: BiDashboard) => {
    setEditDash(d);
    setEditTitle(d.title);
    setEditDesc(d.description ?? '');
    setEditCat(d.category);
    setEditFolder(d.folder?.id ?? '');
    setEditVis(d.visibility);
    setEditTags(d.tags.map((t) => t.name).join(', '));
    setOpenMenuId(null);
  };

  const toggleSelect = (id: string) => setSelectedIds((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const items = q.data?.items ?? [];
  const folders = q.data?.folders ?? [];
  const counts = q.data?.collectionCounts;

  const grouped = useMemo(() => {
    if (groupBy === 'none') return [{ label: '', rows: items }];
    const map = new Map<string, BiDashboard[]>();
    for (const d of items) {
      const key =
        groupBy === 'folder'
          ? d.folder?.name ?? 'Unfiled'
          : groupBy === 'category'
            ? d.category
            : groupBy === 'dataset'
              ? d.dataset?.name ?? 'No Dataset'
              : groupBy === 'owner'
                ? d.owner?.name ?? 'Unknown'
                : d.status;
      map.set(key, [...(map.get(key) ?? []), d]);
    }
    return [...map.entries()].map(([label, rows]) => ({ label, rows }));
  }, [items, groupBy]);

  const viewPath = (id: string) => `/app/dashboards/${id}`;
  const editPath = (id: string) => `/admin/dashboard-builder/${id}`;

  const renderActionMenu = (d: BiDashboard) => (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-label="Dashboard actions"
        onClick={() => setOpenMenuId(openMenuId === d.id ? null : d.id)}
        className="flex h-8 w-8 items-center justify-center rounded-full text-outline hover:bg-surface-container hover:text-on-surface"
      >
        <Icon name="more_vert" className="text-[18px]" />
      </button>
      {openMenuId === d.id && (
        <div className="absolute right-0 top-9 z-40 w-48 rounded-2xl bg-surface-container-lowest p-1.5 text-xs shadow-xl ring-1 ring-outline-variant/25">
          <Link to={viewPath(d.id)} className="flex items-center gap-2 rounded-xl px-3 py-2 font-semibold hover:bg-surface-container-low">
            <Icon name="visibility" className="text-[15px]" /> View Dashboard
          </Link>
          <Link to={editPath(d.id)} className="flex items-center gap-2 rounded-xl px-3 py-2 font-semibold hover:bg-surface-container-low">
            <Icon name="edit" className="text-[15px]" /> Edit Layout
          </Link>
          <button type="button" onClick={() => openEditModal(d)} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold hover:bg-surface-container-low">
            <Icon name="drive_file_rename_outline" className="text-[15px]" /> Rename / Move / Share
          </button>
          <button type="button" onClick={() => (setVersionsDash(d), setOpenMenuId(null))} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold hover:bg-surface-container-low">
            <Icon name="history" className="text-[15px]" /> Versions ({d._count.versions})
          </button>
          <button type="button" onClick={() => (dupMut.mutate(d.id), setOpenMenuId(null))} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold hover:bg-surface-container-low">
            <Icon name="content_copy" className="text-[15px]" /> Duplicate
          </button>
          <button
            type="button"
            onClick={() => (lifecycleMut.mutate({ id: d.id, action: d.status === 'PUBLISHED' ? 'UNPUBLISH' : 'PUBLISH' }), setOpenMenuId(null))}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold text-emerald-700 hover:bg-emerald-50"
          >
            <Icon name={d.status === 'PUBLISHED' ? 'unpublished' : 'publish'} className="text-[15px]" /> {d.status === 'PUBLISHED' ? 'Unpublish' : 'Publish'}
          </button>
          {d.deletedAt ? (
            <button type="button" onClick={() => (lifecycleMut.mutate({ id: d.id, action: 'RESTORE' }), setOpenMenuId(null))} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold text-primary hover:bg-primary-fixed/40">
              <Icon name="restore" className="text-[15px]" /> Restore
            </button>
          ) : (
            <>
              <button type="button" onClick={() => (lifecycleMut.mutate({ id: d.id, action: 'ARCHIVE' }), setOpenMenuId(null))} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold text-amber-700 hover:bg-amber-50">
                <Icon name="archive" className="text-[15px]" /> Archive
              </button>
              <button type="button" onClick={() => (lifecycleMut.mutate({ id: d.id, action: 'SOFT_DELETE' }), setOpenMenuId(null))} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold text-error hover:bg-rose-50">
                <Icon name="delete" className="text-[15px]" /> Move to Trash
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );

  const liveOpsQ = useQuery({
    queryKey: ['bi-workspace', 'live-operations', activeCompany?.id],
    queryFn: () =>
      api<{
        commerce: { kpis: { orderedRevenue: number; totalOrders: number; collectedCash: number; lowStockCount: number }; outputVatUsd: number };
        shortCourses: { kpis: { totalEnrollments: number; totalBilledUsd: number; totalCollectedUsd: number; collectionRatePct: number } };
        taxExecutive: {
          combinedRevenueUsd: number;
          smeTax: { activePeriodKey: string; readinessScore: number; liveBreakdown: { estimatedTotalTaxUsd: number; outputVatUsd: number; prepaymentToiUsd: number } };
        };
      }>('/bi-workspace/live-operations'),
  });

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-space-lg py-space-lg">
      <AdminHero
        icon="dashboard_customize"
        title={mode === 'admin' ? 'BI Dashboard Management' : 'My BI Workspace'}
        badge={q.data ? <span className="rounded-full bg-white/15 px-3 py-0.5 font-code-mono text-xs font-bold">{fmtInt(q.data.total)} dashboards</span> : undefined}
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                setAiModalOpen(true);
                aiMut.mutate();
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-4 text-xs font-bold text-white hover:bg-white/25"
            >
              <Icon name="auto_awesome" className="text-[16px]" /> AI Organize
            </button>
            <Link
              to={mode === 'admin' ? '/admin/templates' : '/app/templates'}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95"
            >
              <Icon name="add" className="text-[17px]" /> New Dashboard
            </Link>
          </>
        }
        stats={[
          { icon: 'publish', label: 'Published', value: fmtInt(counts?.published ?? 0), color: 'bg-emerald-500/20 text-emerald-300' },
          { icon: 'edit_note', label: 'Drafts', value: fmtInt(counts?.drafts ?? 0), color: 'bg-sky-500/20 text-sky-300' },
          { icon: 'star', label: 'Favorites', value: fmtInt(counts?.favorites ?? 0), color: 'bg-amber-500/20 text-amber-300' },
          { icon: 'folder', label: 'Folders', value: fmtInt(folders.length), color: 'bg-indigo-400/20 text-indigo-200' },
        ]}
      />

      {/* Live Operational BI Dashboards (Sales & Commerce, Short Courses, Cambodia GDT Tax) */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <h2 className="text-xs font-extrabold uppercase tracking-wider text-on-surface-variant">
              Live Operational &amp; GDT Tax Dashboards
            </h2>
          </div>
          <Link to="/app/tax" className="text-xs font-bold text-primary hover:underline">
            Open Cambodia Tax &amp; GDT →
          </Link>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Link
            to="/app/dashboards/live/commerce"
            className="group flex flex-col justify-between gap-3 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 transition-all hover:-translate-y-0.5 hover:shadow-md hover:ring-primary/35"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-rose-100 text-rose-700">
                  <Icon name="storefront" className="text-[22px]" />
                </span>
                <div>
                  <div className="text-sm font-bold text-on-surface group-hover:text-primary">Sale Dashboard</div>
                </div>
              </div>
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-code-mono text-[10px] font-bold text-emerald-800">LIVE</span>
            </div>
            <div className="grid grid-cols-3 gap-2 rounded-2xl bg-surface-container-low/70 p-2.5 text-center font-code-mono">
              <div>
                <div className="text-[9px] uppercase text-outline">Revenue</div>
                <div className="text-xs font-black text-indigo-700">${(liveOpsQ.data?.commerce.kpis.orderedRevenue ?? 0).toLocaleString()}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-outline">Orders</div>
                <div className="text-xs font-black text-on-surface">{fmtInt(liveOpsQ.data?.commerce.kpis.totalOrders ?? 0)}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-outline">VAT 10%</div>
                <div className="text-xs font-black text-amber-700">${(liveOpsQ.data?.commerce.outputVatUsd ?? 0).toLocaleString()}</div>
              </div>
            </div>
          </Link>

          <Link
            to="/app/dashboards/live/short-courses"
            className="group flex flex-col justify-between gap-3 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 transition-all hover:-translate-y-0.5 hover:shadow-md hover:ring-primary/35"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-teal-100 text-teal-700">
                  <Icon name="school" className="text-[22px]" />
                </span>
                <div>
                  <div className="text-sm font-bold text-on-surface group-hover:text-primary">Short Courses BI</div>
                </div>
              </div>
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-code-mono text-[10px] font-bold text-emerald-800">LIVE</span>
            </div>
            <div className="grid grid-cols-3 gap-2 rounded-2xl bg-surface-container-low/70 p-2.5 text-center font-code-mono">
              <div>
                <div className="text-[9px] uppercase text-outline">Enrolled</div>
                <div className="text-xs font-black text-teal-700">{fmtInt(liveOpsQ.data?.shortCourses.kpis.totalEnrollments ?? 0)}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-outline">Billed</div>
                <div className="text-xs font-black text-on-surface">${(liveOpsQ.data?.shortCourses.kpis.totalBilledUsd ?? 0).toLocaleString()}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-outline">Collected</div>
                <div className="text-xs font-black text-emerald-700">{liveOpsQ.data?.shortCourses.kpis.collectionRatePct ?? 0}%</div>
              </div>
            </div>
          </Link>

          <Link
            to="/app/dashboards/live/tax-executive"
            className="group flex flex-col justify-between gap-3 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 transition-all hover:-translate-y-0.5 hover:shadow-md hover:ring-primary/35"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-amber-100 text-amber-800">
                  <Icon name="account_balance" className="text-[22px]" />
                </span>
                <div>
                  <div className="text-sm font-bold text-on-surface group-hover:text-primary">Executive &amp; Tax BI</div>
                </div>
              </div>
              <span className="rounded-full bg-amber-100 px-2 py-0.5 font-code-mono text-[10px] font-bold text-amber-900">GDT LINK</span>
            </div>
            <div className="grid grid-cols-3 gap-2 rounded-2xl bg-surface-container-low/70 p-2.5 text-center font-code-mono">
              <div>
                <div className="text-[9px] uppercase text-outline">Combined</div>
                <div className="text-xs font-black text-indigo-700">${(liveOpsQ.data?.taxExecutive.combinedRevenueUsd ?? 0).toLocaleString()}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-outline">Est. Tax</div>
                <div className="text-xs font-black text-amber-700">${(liveOpsQ.data?.taxExecutive.smeTax.liveBreakdown.estimatedTotalTaxUsd ?? 0).toLocaleString()}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-outline">Readiness</div>
                <div className="text-xs font-black text-emerald-700">{liveOpsQ.data?.taxExecutive.smeTax.readinessScore ?? 0}%</div>
              </div>
            </div>
          </Link>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left Navigation: Smart Collections + Drag-Target Folders */}
        <aside className="space-y-4 lg:col-span-3 xl:col-span-2">
          <div className="rounded-3xl bg-surface-container-lowest p-3 shadow-sm ring-1 ring-outline-variant/15">
            <div className="px-2.5 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-outline">Collections</div>
            {[
              { k: 'all', icon: 'apps', label: 'All Dashboards', tint: 'text-indigo-600' },
              { k: 'mine', icon: 'person', label: 'My Dashboards', tint: 'text-sky-600' },
              { k: 'favorites', icon: 'star', label: 'Favorites', count: counts?.favorites, tint: 'text-amber-500' },
              { k: 'recent_viewed', icon: 'history', label: 'Recently Viewed', tint: 'text-violet-600' },
              { k: 'published', icon: 'publish', label: 'Published', count: counts?.published, tint: 'text-emerald-600' },
              { k: 'drafts', icon: 'edit_note', label: 'Drafts', count: counts?.drafts, tint: 'text-blue-600' },
              { k: 'smart_forms', icon: 'dynamic_form', label: 'Smart Forms', tint: 'text-fuchsia-600' },
              { k: 'excel_csv', icon: 'table_view', label: 'Excel / CSV', tint: 'text-teal-600' },
              { k: 'archived', icon: 'archive', label: 'Archived', count: counts?.archived, tint: 'text-slate-500' },
              { k: 'trash', icon: 'delete_outline', label: 'Trash', count: counts?.trash, tint: 'text-rose-500' },
            ].map((c) => (
              <button
                key={c.k}
                type="button"
                onClick={() => (setCollection(c.k), setFolderId(''), setPage(1))}
                className={cx(
                  'flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-semibold transition-colors',
                  collection === c.k && !folderId ? 'bg-primary-fixed text-primary font-bold' : 'text-on-surface-variant hover:bg-surface-container-low',
                )}
              >
                <span className="flex items-center gap-2 truncate">
                  <Icon name={c.icon} className={cx('text-[16px]', collection === c.k && !folderId ? 'text-primary' : c.tint)} />
                  <span className="truncate">{c.label}</span>
                </span>
                {c.count !== undefined && c.count > 0 && <span className="font-code-mono text-[10px] opacity-75">{c.count}</span>}
              </button>
            ))}
          </div>

          <div className="rounded-3xl bg-surface-container-lowest p-3 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center justify-between px-2.5 pb-1.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-outline">Folders</span>
              <button type="button" onClick={() => setFolderModalOpen(true)} title="New folder" className="rounded-full p-1 text-primary hover:bg-primary-fixed">
                <Icon name="create_new_folder" className="text-[16px]" />
              </button>
            </div>
            {folders.length === 0 ? (
              <p className="px-2.5 py-2 text-[11px] text-outline">Drag dashboards here after creating a folder.</p>
            ) : (
              <div className="space-y-0.5">
                {folders.map((fl) => (
                  <div
                    key={fl.id}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragDashId) {
                        metaMut.mutate({ id: dragDashId, body: { folderId: fl.id } });
                        setDragDashId(null);
                      }
                    }}
                    className={cx(
                      'group flex items-center justify-between rounded-xl px-2.5 py-2 text-xs font-semibold transition-colors',
                      folderId === fl.id ? 'bg-primary-fixed text-primary font-bold' : 'text-on-surface-variant hover:bg-surface-container-low',
                    )}
                  >
                    <button type="button" onClick={() => (setFolderId(fl.id), setCollection('all'), setPage(1))} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                      <span style={{ color: fl.color }}><Icon name="folder" className="text-[16px]" /></span>
                      <span className="truncate">{fl.name}</span>
                    </button>
                    <span className="flex items-center gap-1">
                      <span className="font-code-mono text-[10px] opacity-70">{fl._count.dashboards}</span>
                      {fl._count.dashboards === 0 && (
                        <button type="button" title="Delete empty folder" onClick={() => deleteFolderMut.mutate(fl.id)} className="hidden text-error group-hover:inline">
                          <Icon name="close" className="text-[14px]" />
                        </button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* Main Workspace Canvas */}
        <div className="space-y-4 lg:col-span-9 xl:col-span-10">
          {/* Clean Management Toolbar */}
          <div className="rounded-3xl bg-surface-container-lowest p-3 shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Icon name="search" className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[17px] text-outline" />
                <input
                  value={search}
                  onChange={(e) => (setSearch(e.target.value), setPage(1))}
                  placeholder="Search dashboards, datasets, tags…"
                  className="h-9 w-full rounded-full bg-surface-container-low pl-9 pr-3 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>
              <select value={categoryFilter} onChange={(e) => (setCategoryFilter(e.target.value), setPage(1))} className="h-9 rounded-full bg-surface-container-low px-3.5 text-xs font-semibold">
                <option value="">All Categories</option>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <select value={sortBy} onChange={(e) => savePref({ sortBy: e.target.value })} className="h-9 rounded-full bg-surface-container-low px-3.5 text-xs font-semibold">
                <option value="updated_desc">Recently Modified</option>
                <option value="created_desc">Recently Created</option>
                <option value="viewed_desc">Recently Viewed</option>
                <option value="most_viewed">Most Viewed</option>
                <option value="name_asc">Name A–Z</option>
                <option value="name_desc">Name Z–A</option>
                <option value="custom">Custom Order</option>
              </select>
              <button
                type="button"
                onClick={() => setFiltersOpen((v) => !v)}
                className={cx(
                  'inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition-colors',
                  filtersOpen || activeSecondaryFilters > 0
                    ? 'bg-primary-fixed text-primary'
                    : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container',
                )}
              >
                <Icon name="tune" className="text-[16px]" />
                Filters
                {activeSecondaryFilters > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-code-mono text-[10px] text-white">
                    {activeSecondaryFilters}
                  </span>
                )}
              </button>
              <div className="inline-flex rounded-full bg-surface-container-low p-0.5">
                {([
                  { m: 'GRID', icon: 'grid_view' },
                  { m: 'LIST', icon: 'view_list' },
                  { m: 'TABLE', icon: 'table_rows' },
                ] as const).map((v) => (
                  <button
                    key={v.m}
                    type="button"
                    title={`${v.m} View`}
                    onClick={() => savePref({ displayMode: v.m })}
                    className={cx('flex h-8 w-8 items-center justify-center rounded-full transition-colors', displayMode === v.m ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:text-on-surface')}
                  >
                    <Icon name={v.icon} className="text-[17px]" />
                  </button>
                ))}
              </div>
            </div>

            {filtersOpen && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-outline-variant/15 pt-2.5">
                <select value={datasetFilter} onChange={(e) => (setDatasetFilter(e.target.value), setPage(1))} className="h-8 max-w-[180px] rounded-full bg-surface-container-low px-3 text-xs font-semibold">
                  <option value="">All Datasets</option>
                  {(q.data?.datasets ?? []).map((ds) => <option key={ds.id} value={ds.id}>{ds.name}</option>)}
                </select>
                <select value={ownerFilter} onChange={(e) => (setOwnerFilter(e.target.value), setPage(1))} className="h-8 max-w-[150px] rounded-full bg-surface-container-low px-3 text-xs font-semibold">
                  <option value="">All Owners</option>
                  {(q.data?.owners ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select>
                <select value={statusFilter} onChange={(e) => (setStatusFilter(e.target.value), setPage(1))} className="h-8 rounded-full bg-surface-container-low px-3 text-xs font-semibold">
                  <option value="">All Status</option>
                  <option value="PUBLISHED">Published</option>
                  <option value="DRAFT">Draft</option>
                  <option value="ARCHIVED">Archived</option>
                </select>
                <select value={groupBy} onChange={(e) => savePref({ groupBy: e.target.value })} className="h-8 rounded-full bg-surface-container-low px-3 text-xs font-semibold">
                  <option value="none">No Grouping</option>
                  <option value="folder">Group: Folder</option>
                  <option value="category">Group: Category</option>
                  <option value="dataset">Group: Dataset</option>
                  <option value="owner">Group: Owner</option>
                  <option value="status">Group: Status</option>
                </select>
                {activeSecondaryFilters > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setDatasetFilter('');
                      setOwnerFilter('');
                      setStatusFilter('');
                      savePref({ groupBy: 'none' });
                      setPage(1);
                    }}
                    className="ml-auto inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-bold text-error hover:bg-rose-50"
                  >
                    <Icon name="close" className="text-[14px]" /> Reset
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Bulk Action Bar */}
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#141b2d] px-4 py-2.5 text-xs text-white shadow-md">
              <span className="font-bold">{selectedIds.length} dashboard(s) selected</span>
              <div className="flex flex-wrap items-center gap-2">
                {folders.length > 0 && (
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value) bulkMut.mutate({ action: 'MOVE_FOLDER', folderId: e.target.value === 'unfiled' ? null : e.target.value });
                      e.target.value = '';
                    }}
                    className="h-8 rounded-full bg-white/15 px-3 text-xs font-semibold text-white"
                  >
                    <option value="" className="text-black">Move to folder…</option>
                    <option value="unfiled" className="text-black">Unfiled</option>
                    {folders.map((f) => <option key={f.id} value={f.id} className="text-black">{f.name}</option>)}
                  </select>
                )}
                <select
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value) bulkMut.mutate({ action: 'SET_CATEGORY', category: e.target.value });
                    e.target.value = '';
                  }}
                  className="h-8 rounded-full bg-white/15 px-3 text-xs font-semibold text-white"
                >
                  <option value="" className="text-black">Set category…</option>
                  {CATEGORIES.map((c) => <option key={c} value={c} className="text-black">{c}</option>)}
                </select>
                <button type="button" onClick={() => bulkMut.mutate({ action: 'ARCHIVE' })} className="h-8 rounded-full bg-amber-500/25 px-3 font-bold text-amber-200 hover:bg-amber-500/40">
                  Archive
                </button>
                <button type="button" onClick={() => bulkMut.mutate({ action: collection === 'trash' ? 'RESTORE' : 'SOFT_DELETE' })} className="h-8 rounded-full bg-rose-500/30 px-3 font-bold text-rose-200 hover:bg-rose-500/50">
                  {collection === 'trash' ? 'Restore' : 'Delete'}
                </button>
                <button type="button" onClick={() => setSelectedIds([])} className="h-8 rounded-full bg-white/10 px-3 font-semibold">
                  Clear
                </button>
              </div>
            </div>
          )}

          {/* Content Area */}
          {q.isLoading && !q.data ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {[1, 2, 3, 4, 5, 6].map((i) => <Skeleton key={i} className="h-44 rounded-3xl" />)}
            </div>
          ) : q.isError ? (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState icon="dashboard" title="No dashboards match your filters" />
          ) : (
            <div className="space-y-6">
              {grouped.map((g) => (
                <div key={g.label || 'all'} className="space-y-3">
                  {g.label && (
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-outline">
                      <span>{g.label}</span>
                      <span className="rounded-full bg-surface-container px-2 py-0.5 font-code-mono text-[10px]">{g.rows.length}</span>
                    </div>
                  )}

                  {displayMode === 'GRID' ? (
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                      {g.rows.map((d) => {
                        const theme = inferCategoryTheme(d);
                        const isLive = d.status === 'PUBLISHED' && (d.refreshStatus === 'UP_TO_DATE' || d.refreshStatus === 'SMART_FORM_LIVE');
                        return (
                          <div
                            key={d.id}
                            draggable
                            onDragStart={() => setDragDashId(d.id)}
                            className={cx(
                              'group relative flex flex-col justify-between overflow-visible rounded-3xl bg-surface-container-lowest shadow-sm ring-1 transition-all hover:-translate-y-0.5 hover:shadow-md',
                              selectedIds.includes(d.id) ? 'ring-2 ring-primary' : 'ring-outline-variant/15 hover:ring-primary/35',
                            )}
                          >
                            {/* Top Floating Controls over Thumbnail */}
                            <div className="pointer-events-none absolute inset-x-3 top-2.5 z-10 flex items-center justify-between gap-2">
                              <div className="pointer-events-auto flex items-center gap-1.5 rounded-full bg-white/90 px-2 py-1 shadow-xs backdrop-blur-sm ring-1 ring-black/[0.06]">
                                <input type="checkbox" checked={selectedIds.includes(d.id)} onChange={() => toggleSelect(d.id)} className="h-3.5 w-3.5 rounded" />
                                <button type="button" onClick={() => favMut.mutate(d.id)} title="Toggle favorite" className={cx('flex items-center transition-colors', d.isFavorite ? 'text-amber-500' : 'text-outline/50 hover:text-amber-500')}>
                                  <Icon name={d.isFavorite ? 'star' : 'star_border'} className="text-[16px]" />
                                </button>
                              </div>
                              <div className="pointer-events-auto flex items-center gap-1">
                                <span className={cx('inline-flex items-center gap-1 rounded-full bg-white/90 px-2.5 py-1 text-[10px] font-bold shadow-xs backdrop-blur-sm ring-1 ring-black/[0.06]', theme.badgeText)}>
                                  <Icon name={theme.icon} className="text-[13px]" />
                                  {theme.label}
                                </span>
                                <div className="rounded-full bg-white/90 shadow-xs backdrop-blur-sm ring-1 ring-black/[0.06]">
                                  {renderActionMenu(d)}
                                </div>
                              </div>
                            </div>

                            {/* Full-bleed Mini BI Dashboard Thumbnail */}
                            <Link to={viewPath(d.id)} className="block">
                              <DashboardThumbnail d={d} theme={theme} />
                            </Link>

                            {/* Card Body */}
                            <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                              <div>
                                <Link to={viewPath(d.id)} title={d.title} className="line-clamp-2 text-sm font-bold leading-snug text-on-surface transition-colors group-hover:text-primary">
                                  {d.title}
                                </Link>
                                {!isBoilerplateDescription(d.description) && (
                                  <p className="mt-1 line-clamp-1 text-xs text-outline">{d.description}</p>
                                )}

                                {(d.folder || d.tags.length > 0 || !isLive) && (
                                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                    {d.status !== 'PUBLISHED' && (
                                      <StatusPill status={d.status === 'DRAFT' ? 'QUEUED' : 'FAILED'} label={d.status} />
                                    )}
                                    {d.refreshStatus !== 'UP_TO_DATE' && d.refreshStatus !== 'SMART_FORM_LIVE' && (
                                      <RefreshBadge status={d.refreshStatus} error={d.refreshError} />
                                    )}
                                    {d.folder && (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5 text-[10px] font-semibold text-on-surface-variant">
                                        <span style={{ color: d.folder.color }}><Icon name="folder" className="text-[12px]" /></span> {d.folder.name}
                                      </span>
                                    )}
                                    {d.tags.slice(0, 2).map((t) => (
                                      <span key={t.id} className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">#{t.name}</span>
                                    ))}
                                  </div>
                                )}
                              </div>

                              <div className="flex items-center justify-between gap-2 border-t border-outline-variant/15 pt-2.5 text-[11px] text-outline">
                                <span className="flex min-w-0 items-center gap-1.5 truncate font-code-mono">
                                  <Icon name={d.sourceType === 'SMART_FORM' ? 'dynamic_form' : 'table_chart'} className="shrink-0 text-[13px] text-primary/70" />
                                  <span className="truncate">{d.dataset?.name ?? 'No dataset'}</span>
                                </span>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  {isLive && <span className="h-2 w-2 rounded-full bg-emerald-500" title="Published & Up to date" />}
                                  <span>{relativeTime(d.updatedAt)}</span>
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : displayMode === 'LIST' ? (
                    <div className="space-y-2">
                      {g.rows.map((d) => (
                        <div
                          key={d.id}
                          draggable
                          onDragStart={() => setDragDashId(d.id)}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-container-lowest px-4 py-3 shadow-sm ring-1 ring-outline-variant/15 hover:ring-primary/40"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <input type="checkbox" checked={selectedIds.includes(d.id)} onChange={() => toggleSelect(d.id)} />
                            <button type="button" onClick={() => favMut.mutate(d.id)} className={d.isFavorite ? 'text-amber-500' : 'text-outline/50'}>
                              <Icon name={d.isFavorite ? 'star' : 'star_border'} className="text-[18px]" />
                            </button>
                            <div className="min-w-0">
                              <Link to={viewPath(d.id)} className="block truncate text-sm font-bold text-on-surface hover:text-primary">{d.title}</Link>
                              <div className="text-[11px] text-outline">
                                {d.category} · {d.dataset?.name ?? 'No source'} · {d.owner?.name ?? '—'} · {relativeTime(d.updatedAt)}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <RefreshBadge status={d.refreshStatus} error={d.refreshError} />
                            <StatusPill status={d.status === 'PUBLISHED' ? 'READY' : d.status === 'DRAFT' ? 'QUEUED' : 'FAILED'} label={d.status} />
                            {renderActionMenu(d)}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                            <tr>
                              <th className="w-10 px-4 py-3" />
                              <th className="px-3 py-3">Dashboard</th>
                              <th className="px-3 py-3">Source &amp; Refresh</th>
                              <th className="px-3 py-3">Category / Folder</th>
                              <th className="px-3 py-3">Owner</th>
                              <th className="px-3 py-3">Status</th>
                              <th className="px-3 py-3">Updated</th>
                              <th className="px-4 py-3 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-outline-variant/10">
                            {g.rows.map((d) => (
                              <tr key={d.id} className="hover:bg-surface-container-low/40">
                                <td className="px-4 py-3">
                                  <input type="checkbox" checked={selectedIds.includes(d.id)} onChange={() => toggleSelect(d.id)} />
                                </td>
                                <td className="px-3 py-3">
                                  <Link to={viewPath(d.id)} className="font-bold text-on-surface hover:text-primary">{d.title}</Link>
                                  <div className="font-code-mono text-[10px] text-outline">{d._count.widgets} widgets · {d.visibility}</div>
                                </td>
                                <td className="px-3 py-3">
                                  <div className="font-code-mono text-on-surface">{d.dataset?.name ?? '—'}</div>
                                  <div className="mt-0.5"><RefreshBadge status={d.refreshStatus} error={d.refreshError} /></div>
                                </td>
                                <td className="px-3 py-3">
                                  <div className="font-semibold">{d.category}</div>
                                  <div className="text-[10px] text-outline">{d.folder?.name ?? 'Unfiled'}</div>
                                </td>
                                <td className="px-3 py-3">{d.owner?.name ?? '—'}</td>
                                <td className="px-3 py-3">
                                  <StatusPill status={d.status === 'PUBLISHED' ? 'READY' : d.status === 'DRAFT' ? 'QUEUED' : 'FAILED'} label={d.status} />
                                </td>
                                <td className="px-3 py-3 font-code-mono text-outline">{relativeTime(d.updatedAt)}</td>
                                <td className="px-4 py-3 text-right">{renderActionMenu(d)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {q.data && (
                <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={setPage} label="dashboards" />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Create Folder Modal */}
      <Modal open={folderModalOpen} onClose={() => setFolderModalOpen(false)} title="Create Dashboard Folder">
        <div className="space-y-4 text-xs">
          <div>
            <label className="font-bold">Folder Name</label>
            <input value={newFolderName} onChange={(e) => setNewFolderName(e.target.value)} placeholder="e.g. Executive Finance" className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3.5 text-sm" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setFolderModalOpen(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={!newFolderName.trim() || createFolderMut.isPending} onClick={() => createFolderMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">Create</button>
          </div>
        </div>
      </Modal>

      {/* Edit Metadata / Folder / Visibility / Tags Modal */}
      <Modal open={Boolean(editDash)} onClose={() => setEditDash(null)} title="Organize & Share Dashboard">
        {editDash && (
          <div className="space-y-3 text-xs">
            <div>
              <label className="font-bold">Title</label>
              <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div>
              <label className="font-bold">Description</label>
              <textarea rows={2} value={editDesc} onChange={(e) => setEditDesc(e.target.value)} className="mt-1 w-full rounded-xl bg-surface-container-low p-2.5" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-bold">Category</label>
                <select value={editCat} onChange={(e) => setEditCat(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                  {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="font-bold">Folder</label>
                <select value={editFolder} onChange={(e) => setEditFolder(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                  <option value="">Unfiled</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-bold">Visibility</label>
                <select value={editVis} onChange={(e) => setEditVis(e.target.value as any)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                  <option value="WORKSPACE">Workspace-Shared</option>
                  <option value="PRIVATE">Private (Owner Only)</option>
                  <option value="TEAM">Team-Shared</option>
                  <option value="SPECIFIC">Specific Users Only</option>
                </select>
              </div>
              <div>
                <label className="font-bold">Tags (comma separated)</label>
                <input value={editTags} onChange={(e) => setEditTags(e.target.value)} placeholder="kpi, monthly, sales" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditDash(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button
                type="button"
                disabled={metaMut.isPending}
                onClick={() =>
                  metaMut.mutate({
                    id: editDash.id,
                    body: {
                      title: editTitle,
                      description: editDesc || null,
                      category: editCat,
                      folderId: editFolder || null,
                      visibility: editVis,
                      tags: editTags.split(',').map((s) => s.trim()).filter(Boolean),
                    },
                  })
                }
                className="h-9 rounded-full bg-primary px-5 font-bold text-white"
              >
                Save Changes
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Version History Modal */}
      <Modal open={Boolean(versionsDash)} onClose={() => setVersionsDash(null)} title={`Version History · ${versionsDash?.title ?? ''}`}>
        {versionsDash && (
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-outline">Restoring a version saves into Draft without silently modifying a published dashboard.</span>
              <button type="button" disabled={saveVersionMut.isPending} onClick={() => saveVersionMut.mutate(versionsDash.id)} className="shrink-0 rounded-full bg-primary px-4 py-1.5 font-bold text-white">
                + Save Snapshot
              </button>
            </div>
            {versionsQ.isLoading ? (
              <Skeleton className="h-24 rounded-2xl" />
            ) : (versionsQ.data?.items ?? []).length === 0 ? (
              <div className="rounded-2xl bg-surface-container-low py-8 text-center text-outline">No saved snapshots yet. Click "+ Save Snapshot" or Publish to record a version.</div>
            ) : (
              <ul className="space-y-2">
                {(versionsQ.data?.items ?? []).map((v) => (
                  <li key={v.id} className="flex items-center justify-between rounded-2xl bg-surface-container-low px-4 py-3">
                    <div>
                      <div className="font-bold text-on-surface">v{v.version} · {v.title}</div>
                      <div className="text-[11px] text-outline">{v.changelog ?? v.status} · {new Date(v.createdAt).toLocaleString()}</div>
                    </div>
                    <button
                      type="button"
                      disabled={restoreVersionMut.isPending}
                      onClick={() => restoreVersionMut.mutate({ dashId: versionsDash.id, verId: v.id })}
                      className="rounded-full bg-white px-3 py-1 font-bold text-primary shadow-sm ring-1 ring-outline-variant/20 hover:bg-primary hover:text-white"
                    >
                      Restore to Draft
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Modal>

      {/* AI Organization Assistant Modal */}
      <Modal open={aiModalOpen} onClose={() => setAiModalOpen(false)} title="AI Dashboard Organization Recommendations">
        {aiMut.isPending ? (
          <Skeleton className="h-32 rounded-2xl" />
        ) : aiMut.data ? (
          <div className="space-y-4 text-xs">
            <div className="rounded-2xl bg-indigo-50 px-4 py-3 text-indigo-950">
              <strong>User Confirmation Required:</strong> Review recommendations below. Nothing is moved, renamed, or deleted automatically. ({aiMut.data.unfiledCount} unfiled dashboards)
            </div>
            {aiMut.data.categorySuggestions.length > 0 && (
              <div>
                <div className="mb-2 font-bold text-on-surface">Suggested Categories ({aiMut.data.categorySuggestions.length})</div>
                <div className="space-y-1.5">
                  {aiMut.data.categorySuggestions.map((s) => (
                    <div key={s.dashboardId} className="flex items-center justify-between rounded-xl bg-surface-container-low px-3 py-2">
                      <span className="truncate font-semibold">{s.title} → <strong className="text-primary">{s.suggestedCategory}</strong></span>
                      <button
                        type="button"
                        onClick={() => metaMut.mutate({ id: s.dashboardId, body: { category: s.suggestedCategory } })}
                        className="shrink-0 rounded-full bg-primary px-3 py-1 text-[11px] font-bold text-white"
                      >
                        Apply
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {aiMut.data.potentialDuplicates.length > 0 && (
              <div>
                <div className="mb-2 font-bold text-on-surface">Potential Duplicate Clusters (Same Dataset)</div>
                <div className="space-y-2">
                  {aiMut.data.potentialDuplicates.map((g, i) => (
                    <div key={i} className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <div className="font-bold text-amber-900">{g.count} dashboards share the same dataset:</div>
                      <ul className="mt-1 list-disc pl-4 text-amber-950">
                        {g.dashboards.map((d) => (
                          <li key={d.id}>
                            <button type="button" onClick={() => (setAiModalOpen(false), nav(viewPath(d.id)))} className="underline hover:text-primary">{d.title}</button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
