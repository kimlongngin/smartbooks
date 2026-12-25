import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import GridLayout, { WidthProvider, type Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { AdminShell } from '@/components/shells';
import { Button, ErrorState, Icon, Modal, PageLoader, StatusPill, UnavailableButton } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cx, fmtInt, relativeTime } from '@/lib/format';
import { toast } from '@/stores';
import { DashboardPicker } from './DashboardBuilderPage/DashboardPicker';
import { DashboardSettings, WidgetInspector, dateFieldOptions } from './DashboardBuilderPage/Inspector';
import { WidgetPreview, type PreviewScope } from './DashboardBuilderPage/WidgetPreview';
import {
  type ApiDashboard,
  type BuilderResponse,
  type DraftFilter,
  type DraftWidget,
  type FilterType,
  type WidgetType,
  DEFAULT_SIZE,
  TYPE_META,
  fromApi,
  kindFor,
  metricFormat,
  newUid,
  queryForType,
  toPayload,
  uniqueKey,
} from './DashboardBuilderPage/types';

const ReactGrid = WidthProvider(GridLayout);
const ROW_HEIGHT = 56;

export default function DashboardBuilderPage() {
  const { id } = useParams<{ id: string }>();
  return <AdminShell section="Dashboard Management">{id ? <Builder key={id} id={id} /> : <DashboardPicker />}</AdminShell>;
}

// ───────────────────────── Palette definition ─────────────────────────

type PaletteEntry =
  | { kind: 'widget'; type: WidgetType; label: string; hint: string; icon: string; tile: string }
  | { kind: 'filter'; filterType: FilterType; label: string; hint: string; icon: string; tile: string }
  | { kind: 'unavailable'; label: string; hint: string; icon: string; tile: string; reason: string };

const wEntry = (type: WidgetType): PaletteEntry => ({ kind: 'widget', type, ...TYPE_META[type] });
const PALETTE: { title: string; icon: string; items: PaletteEntry[] }[] = [
  {
    title: 'KPI & Metric Cards',
    icon: 'speed',
    items: [
      wEntry('KPI'),
      { kind: 'unavailable', label: 'Sparkline KPI', hint: 'Value + micro trend curve', icon: 'show_chart', tile: 'bg-secondary-fixed text-on-secondary-fixed', reason: 'Sparkline KPIs are not a supported widget type. Use a Metric Stat Card next to a Line Trend.' },
      { kind: 'unavailable', label: 'Target Gauge', hint: 'Radial target progress', icon: 'donut_large', tile: 'bg-tertiary-fixed text-on-tertiary-fixed', reason: 'Targets are not stored for datasets, so target gauges cannot be computed.' },
    ],
  },
  {
    title: 'Charts & Visuals',
    icon: 'bar_chart',
    items: [
      wEntry('LINE'),
      wEntry('AREA'),
      wEntry('BAR'),
      wEntry('HBAR'),
      wEntry('DONUT'),
      wEntry('TABLE'),
      wEntry('QUALITY'),
      { kind: 'unavailable', label: 'Combo Dual-Axis', hint: 'Bars + Line trend layer', icon: 'stacked_bar_chart', tile: 'bg-surface-container-high text-primary', reason: 'Dual-axis combo charts are not supported. Bar and line charts accept up to 4 metrics on one axis.' },
      { kind: 'unavailable', label: 'Geo Heatmap', hint: 'Territory clusters & pins', icon: 'map', tile: 'bg-surface-container-high text-secondary', reason: 'No geocoding data is available; use a bar chart by region/state instead.' },
    ],
  },
  {
    title: 'Interactive Controls',
    icon: 'filter_alt',
    items: [
      { kind: 'filter', filterType: 'DATE_RANGE', label: 'Date Range Picker', hint: 'Global timeline scope', icon: 'date_range', tile: 'bg-surface-container-high text-primary-container' },
      { kind: 'filter', filterType: 'MULTI_SELECT', label: 'Multi-select Filter', hint: 'Category value filter', icon: 'filter_list', tile: 'bg-surface-container-high text-secondary' },
      { kind: 'unavailable', label: 'AI Insights Feed', hint: 'Automated natural language', icon: 'psychology', tile: 'bg-primary-fixed-dim text-primary', reason: 'No AI provider is configured. Insights are not generated.' },
    ],
  },
];

// ───────────────────────── Builder ─────────────────────────

type Device = 'desktop' | 'tablet' | 'mobile';
const DEVICE_WIDTH: Record<Device, string> = { desktop: '100%', tablet: '820px', mobile: '420px' };

function Builder({ id }: { id: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'dashboard-builder', id], queryFn: () => api<BuilderResponse>(`/admin/dashboards/${id}`), refetchOnWindowFocus: false });

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [widgets, setWidgets] = useState<DraftWidget[]>([]);
  const [filters, setFilters] = useState<DraftFilter[]>([]);
  const [baseline, setBaseline] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[] | null>(null);
  const [guides, setGuides] = useState(false);
  const [device, setDevice] = useState<Device>('desktop');
  const [scope, setScope] = useState<PreviewScope>({});
  const [refreshToken, setRefreshToken] = useState(0);
  const [publishOpen, setPublishOpen] = useState(false);
  const [search, setSearch] = useState('');
  const dragType = useRef<WidgetType | null>(null);
  const [dropSize, setDropSize] = useState({ w: 6, h: 4 });

  const load = useCallback((d: ApiDashboard, keepSelectedKey?: string | null) => {
    const draft = fromApi(d);
    setTitle(d.title);
    setDescription(d.description ?? '');
    setWidgets(draft.widgets);
    setFilters(draft.filters);
    setBaseline(JSON.stringify(toPayload(d.title, d.description ?? '', draft.widgets, draft.filters)));
    setSelected(keepSelectedKey ? (draft.widgets.find((w) => w.key === keepSelectedKey)?.uid ?? null) : null);
  }, []);

  useEffect(() => {
    if (q.data && baseline === null) load(q.data.dashboard);
  }, [q.data, baseline, load]);

  const payload = useMemo(() => toPayload(title, description, widgets, filters), [title, description, widgets, filters]);
  const dirty = baseline !== null && JSON.stringify(payload) !== baseline;

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const dashboard = q.data?.dashboard;
  const fields = q.data?.fields ?? null;
  const columnLabels = useMemo(() => Object.fromEntries((dashboard?.layout?.columns ?? []).map((c) => [c.name, c.label])), [dashboard]);
  const selectedWidget = widgets.find((w) => w.uid === selected) ?? null;

  // ── validation (client pre-check mirrors the API rules; the API remains authoritative) ──
  const clientErrors = useMemo(() => {
    const out: string[] = [];
    if (!title.trim()) out.push('Dashboard title is required');
    const keys = new Set<string>();
    for (const w of widgets) {
      if (keys.has(w.key)) out.push(`Duplicate widget key ${w.key}`);
      keys.add(w.key);
      if (!w.title.trim()) out.push(`Widget ${w.key}: a title is required`);
      if (w.query.kind === 'series' && !w.query.dimension) out.push(`Widget ${w.key}: a dimension is required`);
      if ((w.query.kind === 'kpi' || w.query.kind === 'series') && !w.query.metrics.length) out.push(`Widget ${w.key}: at least one metric is required`);
    }
    for (const f of filters) if (!f.label.trim()) out.push(`Filter ${f.field}: a label is required`);
    if (widgets.length > 40) out.push('A dashboard can contain at most 40 widgets');
    return out;
  }, [title, widgets, filters]);

  const save = useMutation({
    mutationFn: () => api<{ dashboard: ApiDashboard }>(`/admin/dashboards/${id}`, { method: 'PUT', body: payload }),
    onSuccess: (r) => {
      setErrors(null);
      const selKey = selectedWidget?.key ?? null;
      qc.setQueryData<BuilderResponse>(['admin', 'dashboard-builder', id], (old) => (old ? { ...old, dashboard: r.dashboard } : old));
      qc.invalidateQueries({ queryKey: ['admin', 'dashboards'] });
      load(r.dashboard, selKey);
      toast.success('Draft saved. The dashboard stays in DRAFT status until published.');
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 400) {
        const list = Array.isArray(e.details) ? (e.details as string[]) : e.issues?.length ? e.issues.map((i) => `${i.path}: ${i.message}`) : [e.message];
        setErrors(list);
        toast.error(`${e.message} — see the validation panel`);
      } else toast.error(errorMessage(e));
    },
  });

  const publish = useMutation({
    mutationFn: () => api<{ dashboard: { status: string; publishedAt: string | null } }>(`/admin/dashboards/${id}/publish`, { method: 'POST' }),
    onSuccess: (r) => {
      qc.setQueryData<BuilderResponse>(['admin', 'dashboard-builder', id], (old) => (old ? { ...old, dashboard: { ...old.dashboard, status: r.dashboard.status, publishedAt: r.dashboard.publishedAt } } : old));
      qc.invalidateQueries({ queryKey: ['admin', 'dashboards'] });
      qc.invalidateQueries({ queryKey: ['dashboards'] });
      toast.success('Dashboard published to users');
      setPublishOpen(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const doSave = () => {
    if (clientErrors.length) {
      setErrors(clientErrors);
      toast.error('Fix the validation issues before saving');
      return Promise.reject(new Error('invalid'));
    }
    return save.mutateAsync();
  };

  // ── widget operations ──
  const patchWidget = (uid: string, patch: Partial<DraftWidget>) => setWidgets((ws) => ws.map((w) => (w.uid === uid ? { ...w, ...patch } : w)));
  const bottom = () => widgets.reduce((m, w) => Math.max(m, w.layout.y + w.layout.h), 0);

  const addWidget = (type: WidgetType, at?: { x: number; y: number }) => {
    if (!fields || !dashboard) return;
    if (widgets.length >= 40) {
      toast.error('A dashboard can contain at most 40 widgets');
      return;
    }
    const query = queryForType(type, null, fields);
    const size = DEFAULT_SIZE[type];
    const config: Record<string, unknown> = {};
    if (type === 'KPI') {
      config.metric = query.metrics[0];
      config.format = metricFormat(fields, query.metrics[0]);
    }
    if (type === 'TABLE') config.columns = (dashboard.layout?.columns ?? []).map((c) => c.name);
    const metricLabel = fields.metrics.find((m) => m.key === query.metrics[0])?.label;
    const dimLabel = fields.dimensions.find((d) => d.key === query.dimension)?.label;
    const titleText =
      type === 'KPI' ? (metricLabel ?? 'New KPI') : type === 'TABLE' ? 'Records' : type === 'QUALITY' ? 'Data Quality by Column' : metricLabel && dimLabel ? `${metricLabel} by ${dimLabel}` : TYPE_META[type].label;
    const w: DraftWidget = {
      uid: newUid(),
      key: uniqueKey(`${type.toLowerCase()}_${(query.metrics[0] ?? type).replace(/[^a-z0-9]+/gi, '_')}`, widgets.map((x) => x.key)),
      type,
      title: titleText,
      config,
      layout: { x: Math.max(0, Math.min(at?.x ?? 0, 12 - size.w)), y: at?.y ?? bottom(), w: size.w, h: size.h },
      query,
    };
    setWidgets((ws) => [...ws, w]);
    setSelected(w.uid);
    toast.info(`${TYPE_META[type].label} added — configure it in the inspector`);
  };

  const duplicateWidget = (src: DraftWidget) => {
    const w: DraftWidget = {
      ...src,
      uid: newUid(),
      key: uniqueKey(`${src.key}_copy`, widgets.map((x) => x.key)),
      title: `${src.title} (copy)`.slice(0, 120),
      config: { ...src.config },
      query: { ...src.query, metrics: [...src.query.metrics] },
      layout: { ...src.layout, y: bottom() },
    };
    setWidgets((ws) => [...ws, w]);
    setSelected(w.uid);
  };

  const removeWidget = (uid: string) => {
    const w = widgets.find((x) => x.uid === uid);
    setWidgets((ws) => ws.filter((x) => x.uid !== uid));
    if (selected === uid) setSelected(null);
    if (w) toast.info(`Removed “${w.title}” (save the draft to persist)`);
  };

  const addFilter = (filterType: FilterType) => {
    if (!fields || !dashboard) return;
    setSelected(null);
    if (filters.length >= 10) {
      toast.error('At most 10 filters are allowed');
      return;
    }
    if (filterType === 'DATE_RANGE') {
      const opt = dateFieldOptions(dashboard, fields)[0];
      if (!opt) return void toast.error('This dataset has no date column for a date range filter');
      if (filters.some((f) => f.filterType === 'DATE_RANGE')) return void toast.info('A date range filter is already configured');
      setFilters((fs) => [{ uid: newUid(), field: opt.key, label: opt.label, filterType }, ...fs]);
    } else {
      const used = new Set(filters.filter((f) => f.filterType === 'MULTI_SELECT').map((f) => f.field));
      const field = fields.filterFields.find((f) => !used.has(f));
      if (!field) return void toast.error('All filterable fields already have a filter');
      const label = fields.dimensions.find((d) => d.key === field)?.label ?? columnLabels[field] ?? field;
      setFilters((fs) => [...fs, { uid: newUid(), field, label, filterType }]);
    }
    toast.info('Filter added — edit it in Dashboard Settings');
  };

  const commitLayout = (layout: Layout[]) => {
    const byId = new Map(layout.filter((l) => l.i !== '__dropping__').map((l) => [l.i, l]));
    setWidgets((ws) =>
      ws.map((w) => {
        const l = byId.get(w.uid);
        if (!l || (l.x === w.layout.x && l.y === w.layout.y && l.w === w.layout.w && l.h === w.layout.h)) return w;
        return { ...w, layout: { x: l.x, y: l.y, w: l.w, h: l.h } };
      }),
    );
  };

  const onPaletteDragStart = (e: DragEvent, type: WidgetType) => {
    dragType.current = type;
    setDropSize(DEFAULT_SIZE[type]);
    e.dataTransfer.setData('text/plain', type);
    e.dataTransfer.effectAllowed = 'copy';
  };

  // ── render ──
  if (q.isLoading || (q.data && baseline === null)) return <PageLoader label="Loading dashboard builder…" />;
  if (q.isError)
    return (
      <div className="p-space-xl">
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </div>
    );
  if (!dashboard) return null;
  if (!fields)
    return (
      <div className="p-space-xl">
        <ErrorState title="Builder unavailable" error={new Error('This dashboard is not bound to a dataset, so widgets cannot be mapped or previewed.')} />
      </div>
    );

  const layout: Layout[] = widgets.map((w) => ({ i: w.uid, ...w.layout, minW: w.type === 'KPI' ? 2 : 3, minH: 2, maxW: 12, maxH: 20 }));
  const searchLc = search.trim().toLowerCase();
  const paletteGroups = PALETTE.map((g) => ({ ...g, items: g.items.filter((i) => !searchLc || `${i.label} ${i.hint}`.toLowerCase().includes(searchLc)) })).filter((g) => g.items.length);
  const usableUnits = PALETTE.flatMap((g) => g.items).filter((i) => i.kind !== 'unavailable').length;
  const dateFilter = filters.find((f) => f.filterType === 'DATE_RANGE');

  return (
    <div className="flex w-full flex-col">
      {/* Sub-Header Studio Control Rail */}
      <div className="flex w-full flex-wrap items-center justify-between gap-space-md bg-surface-container-lowest px-space-xl py-space-sm shadow-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-space-md">
          <div className="flex min-w-0 items-center gap-space-xs font-label-md text-label-md">
            <span className="font-medium text-on-surface-variant">Dashboard Management</span>
            <span className="font-code-mono text-code-mono text-outline-variant">/</span>
            <span className="flex min-w-0 items-center gap-1 font-semibold text-primary">
              <Icon name="dashboard_customize" className="text-[16px]" />
              <span className="truncate">Edit Dashboard: “{title || dashboard.title}”</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-space-xs">
            <StatusPill status={dashboard.status} />
            {dirty && (
              <span className="flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-label-sm text-label-sm font-semibold text-amber-800 shadow-sm" role="status">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-warning" />
                Unsaved changes
              </span>
            )}
            <span className="font-body-sm text-body-sm text-outline-variant">•</span>
            <div className="flex items-center gap-1 rounded bg-surface-container px-2 py-0.5 font-code-mono text-[11px] leading-tight text-on-surface-variant shadow-sm">
              <Icon name="database" className="text-[14px] text-secondary" />
              <span>{dashboard.dataset?.name ?? '—'}</span>
              <span className="text-outline-variant">({fields.sourceKind === 'sales_3nf' ? 'sales 3NF' : 'generic rows'})</span>
            </div>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-space-sm">
          <div className="flex items-center rounded-lg bg-surface-container-low p-0.5 shadow-sm">
            <span className="flex items-center gap-1 rounded bg-surface-container-lowest px-2.5 py-1 font-label-sm text-label-sm font-semibold text-primary shadow-sm" title="Widgets always snap to the 12-column grid">
              <Icon name="grid_4x4" className="text-[15px]" />
              12-Col Snap
            </span>
            <button
              type="button"
              aria-pressed={guides}
              onClick={() => setGuides((g) => !g)}
              className={cx('flex items-center gap-1 rounded px-2 py-1 font-label-sm text-label-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary', guides ? 'bg-primary-container text-on-primary' : 'text-on-surface-variant hover:text-on-surface')}
            >
              <Icon name="straighten" className="text-[15px]" />
              Guides
            </button>
          </div>
          <div className="flex items-center rounded-lg bg-surface-container-low p-0.5 shadow-sm" role="group" aria-label="Canvas width">
            {(
              [
                ['desktop', 'desktop_windows', 'Desktop view (full width)'],
                ['tablet', 'tablet_mac', 'Tablet view (820px)'],
                ['mobile', 'smartphone', 'Mobile view (420px)'],
              ] as const
            ).map(([d, icon, label]) => (
              <button
                key={d}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={device === d}
                onClick={() => setDevice(d)}
                className={cx('flex h-7 w-7 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary', device === d ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface')}
              >
                <Icon name={icon} className="text-[16px]" />
              </button>
            ))}
          </div>
          <UnavailableButton icon="shield_person" reason="Role simulation is not available. Use Preview to open the saved dashboard as end users see it.">
            Simulate: Viewer
          </UnavailableButton>
          <div className="h-5 w-px bg-surface-container-highest" />
          <button
            type="button"
            onClick={() => doSave().catch(() => undefined)}
            disabled={save.isPending || !dirty}
            title={!dirty ? 'No unsaved changes' : undefined}
            className="flex items-center gap-1.5 rounded-lg bg-surface-container-lowest px-3 py-1.5 font-label-md text-label-md font-semibold text-on-surface shadow-sm transition-colors hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon name={save.isPending ? 'progress_activity' : 'save'} className={cx('text-[16px] text-on-surface-variant', save.isPending && 'animate-spin')} />
            Save Draft
          </button>
          <button
            type="button"
            onClick={() => {
              if (dirty) toast.info('Preview shows the last saved version — save the draft to include your changes.');
              window.open(`/app/dashboards/${id}`, '_blank', 'noopener');
            }}
            className="flex items-center gap-1.5 rounded-lg bg-surface-container-lowest px-3 py-1.5 font-label-md text-label-md font-semibold text-on-surface shadow-sm transition-colors hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Icon name="visibility" className="text-[16px] text-secondary" />
            Preview
            <span className="sr-only">(opens in a new tab)</span>
          </button>
          <button
            type="button"
            onClick={() => (dirty ? setPublishOpen(true) : publish.mutate())}
            disabled={publish.isPending}
            className="flex items-center gap-1.5 rounded-lg bg-primary-container px-3.5 py-1.5 font-label-md text-label-md font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
          >
            <Icon name={publish.isPending ? 'progress_activity' : 'rocket_launch'} className={cx('text-[16px]', publish.isPending && 'animate-spin')} />
            {dashboard.status === 'PUBLISHED' && !dirty ? 'Re-publish' : 'Publish to Users'}
          </button>
          <UnavailableButton icon="more_vert" reason="Export and clone options are not available for dashboards in this release." className="px-2">
            <span className="sr-only">More options</span>
          </UnavailableButton>
        </div>
      </div>

      {/* Main 3-Pane Studio Workbench */}
      <div className="flex w-full flex-1 flex-col bg-surface xl:flex-row">
        {/* LEFT: Widget library */}
        <aside className="z-10 flex w-full shrink-0 flex-col justify-between bg-surface-container-lowest shadow-sm xl:sticky xl:top-16 xl:h-[calc(100vh-4rem)] xl:w-[270px]" aria-label="Widget library">
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="bg-surface-container-lowest p-space-md">
              <div className="relative flex items-center">
                <Icon name="search" className="absolute left-2.5 text-[16px] text-outline" />
                <input
                  aria-label="Search components"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="h-8 w-full rounded-lg bg-surface-container-low pl-8 pr-3 font-body-sm text-body-sm text-on-surface shadow-sm placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
                  placeholder="Search components..."
                  type="text"
                />
              </div>
              <div className="mt-2 flex items-center justify-between pt-1 font-label-sm text-label-sm text-on-surface-variant">
                <span className="text-[10px] font-semibold uppercase tracking-wider">Studio Palette</span>
                <span className="rounded bg-surface-container px-1.5 font-code-mono text-[10px]">{usableUnits} Units</span>
              </div>
            </div>
            <div className="min-h-0 flex-1 space-y-space-md overflow-y-auto p-space-md">
              {paletteGroups.length === 0 && <p className="font-body-sm text-body-sm text-on-surface-variant">No components match “{search}”.</p>}
              {paletteGroups.map((g) => (
                <div key={g.title}>
                  <div className="mb-2 flex items-center gap-1.5 font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">
                    <Icon name={g.icon} className="text-[15px] text-primary" />
                    <span>{g.title}</span>
                  </div>
                  <ul className="space-y-1.5">
                    {g.items.map((it) => (
                      <li key={it.label}>
                        <PaletteItem
                          entry={it}
                          onAdd={() => (it.kind === 'widget' ? addWidget(it.type) : it.kind === 'filter' ? addFilter(it.filterType) : undefined)}
                          onDragStart={it.kind === 'widget' ? (e) => onPaletteDragStart(e, it.type) : undefined}
                          onDragEnd={() => {
                            dragType.current = null;
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              <p className="font-label-sm text-[11px] text-on-surface-variant">Click a component (or press Enter) to add it, or drag it onto the canvas grid.</p>
            </div>
          </div>
          <div className="bg-surface-container-low p-space-md">
            <div className="flex flex-col gap-1.5 rounded-lg bg-surface-container-lowest p-2.5 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-outline">Active Schema</span>
                <span className={cx('rounded px-1.5 font-code-mono text-[10px] font-semibold', dashboard.dataset?.status === 'READY' ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container text-on-surface-variant')}>
                  {dashboard.dataset?.status ?? '—'}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <Icon name="storage" className="text-[16px] text-primary" />
                <span className="truncate font-body-sm text-body-sm font-semibold text-on-surface">{fields.sourceKind === 'sales_3nf' ? 'sales.v_sale_detail' : 'ds.dataset_rows'}</span>
              </div>
              <span className="font-label-sm text-label-sm leading-tight text-on-surface-variant">
                {fields.dimensions.length} dimensions, {fields.metrics.length} measures · {fmtInt(dashboard.dataset?.rowCount)} rows
              </span>
            </div>
          </div>
        </aside>

        {/* CENTER: canvas */}
        <div className="flex min-w-0 flex-1 flex-col bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-container-high/60 px-space-xl py-space-xs font-body-sm text-body-sm text-on-surface-variant">
            <div className="flex flex-wrap items-center gap-space-sm">
              <Icon name="layers" className="text-[16px] text-primary" />
              <span className="font-label-sm text-label-sm">
                Layout: <strong className="font-code-mono text-on-surface">12-column grid · {widgets.length} widgets</strong>
              </span>
              <span className="text-outline-variant">•</span>
              {dirty ? (
                <span className="font-label-sm text-label-sm font-medium text-amber-800">Unsaved changes</span>
              ) : (
                <span className="font-label-sm text-label-sm font-medium text-secondary">Saved {relativeTime(dashboard.updatedAt)}</span>
              )}
            </div>
            <span className="font-code-mono text-label-sm text-outline">Canvas: {device === 'desktop' ? 'fluid' : DEVICE_WIDTH[device]}</span>
          </div>

          <div className="flex flex-1 flex-col gap-space-lg p-space-xl">
            {/* Filter deck */}
            <div className="group relative w-full rounded-xl bg-surface-container-lowest p-space-md shadow-sm transition-all hover:ring-1 hover:ring-outline-variant">
              <div className="flex flex-wrap items-center justify-between gap-space-md">
                <div className="flex flex-wrap items-center gap-space-sm">
                  <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-outline">Dashboard Scope:</span>
                  {filters.length === 0 && <span className="font-body-sm text-body-sm text-on-surface-variant">No filters configured</span>}
                  {filters.map((f) => (
                    <button
                      key={f.uid}
                      type="button"
                      onClick={() => setSelected(null)}
                      title="Edit filters in Dashboard Settings"
                      className="flex items-center gap-1.5 rounded-lg bg-surface-container-low px-3 py-1.5 font-body-sm text-body-sm text-on-surface shadow-sm hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Icon name={f.filterType === 'DATE_RANGE' ? 'calendar_month' : 'category'} className={cx('text-[16px]', f.filterType === 'DATE_RANGE' ? 'text-primary' : 'text-secondary')} />
                      <span className="font-medium">{f.label || f.field}</span>
                      <span className="font-code-mono text-[10px] text-outline">{f.filterType === 'DATE_RANGE' ? 'range' : 'multi'}</span>
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {dateFilter && (
                    <fieldset className="flex flex-wrap items-center gap-1 font-label-sm text-label-sm text-on-surface-variant">
                      <legend className="sr-only">Preview date scope</legend>
                      <span>Preview scope</span>
                      <input type="date" aria-label="Preview from date" value={scope.dateFrom ?? ''} onChange={(e) => setScope((s) => ({ ...s, dateFrom: e.target.value || undefined }))} className="rounded bg-surface-container-low px-1.5 py-1 font-code-mono text-[11px] focus:outline-none focus:ring-2 focus:ring-primary" />
                      <span>–</span>
                      <input type="date" aria-label="Preview to date" value={scope.dateTo ?? ''} onChange={(e) => setScope((s) => ({ ...s, dateTo: e.target.value || undefined }))} className="rounded bg-surface-container-low px-1.5 py-1 font-code-mono text-[11px] focus:outline-none focus:ring-2 focus:ring-primary" />
                    </fieldset>
                  )}
                  <button type="button" onClick={() => setScope({})} disabled={!scope.dateFrom && !scope.dateTo} className="rounded bg-surface-container px-2.5 py-1 font-label-sm text-label-sm text-on-surface-variant transition-colors hover:text-on-surface disabled:opacity-50">
                    Reset Filters
                  </button>
                  <button type="button" onClick={() => setSelected(null)} className="flex items-center gap-1 rounded bg-surface-container px-2.5 py-1 font-label-sm text-label-sm text-primary hover:bg-surface-container-high">
                    <Icon name="tune" className="text-[14px]" /> Configure
                  </button>
                </div>
              </div>
            </div>

            {errors && errors.length > 0 && (
              <div role="alert" className="rounded-xl bg-error-container/60 p-space-md text-on-error-container shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-headline-sm text-headline-sm">
                    <Icon name="error" className="text-[18px] text-error" />
                    Dashboard definition is invalid ({errors.length} issue{errors.length === 1 ? '' : 's'})
                  </div>
                  <button type="button" aria-label="Dismiss validation errors" onClick={() => setErrors(null)} className="rounded p-0.5 hover:bg-error-container">
                    <Icon name="close" className="text-[16px]" />
                  </button>
                </div>
                <ul className="mt-1 list-disc space-y-0.5 pl-6 font-body-sm text-body-sm">
                  {errors.map((e, i) => {
                    const key = /Widget (\S+?):/.exec(e)?.[1];
                    const target = key ? widgets.find((w) => w.key === key) : undefined;
                    return (
                      <li key={i}>
                        {target ? (
                          <button type="button" className="text-left underline decoration-dotted hover:text-error" onClick={() => setSelected(target.uid)}>
                            {e}
                          </button>
                        ) : (
                          e
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <div className="mx-auto w-full transition-[max-width]" style={{ maxWidth: DEVICE_WIDTH[device] }}>
              <div
                className="relative rounded-xl"
                style={
                  guides
                    ? {
                        backgroundImage:
                          'repeating-linear-gradient(to right, rgba(79,70,229,0.08) 0, rgba(79,70,229,0.08) calc((100% - 176px) / 12), transparent calc((100% - 176px) / 12), transparent calc((100% - 176px) / 12 + 16px))',
                      }
                    : undefined
                }
              >
                {widgets.length === 0 && (
                  <div className="pointer-events-none absolute inset-x-0 top-0 flex h-40 items-center justify-center rounded-xl font-body-sm text-body-sm text-on-surface-variant">Empty canvas — add or drop a widget from the library.</div>
                )}
                <ReactGrid
                  className="min-h-[10rem]"
                  layout={layout}
                  cols={12}
                  rowHeight={ROW_HEIGHT}
                  margin={[16, 16]}
                  containerPadding={[0, 0]}
                  draggableHandle=".widget-drag-handle"
                  draggableCancel=".widget-no-drag"
                  onDragStop={commitLayout}
                  onResizeStop={commitLayout}
                  isDroppable
                  droppingItem={{ i: '__dropping__', w: dropSize.w, h: dropSize.h }}
                  onDrop={(lay: Layout[], item: Layout | undefined) => {
                    const t = dragType.current;
                    dragType.current = null;
                    if (!t || !item) return;
                    commitLayout(lay);
                    addWidget(t, { x: item.x, y: item.y });
                  }}
                  resizeHandles={['se', 'e', 's']}
                >
                  {widgets.map((w) => (
                    <div key={w.uid}>
                      <CanvasCard widget={w} selected={selected === w.uid} onSelect={() => setSelected(w.uid)} onDuplicate={() => duplicateWidget(w)} onRemove={() => removeWidget(w.uid)}>
                        <WidgetPreview dashboardId={id} widget={w} fields={fields} scope={scope} columnLabels={columnLabels} refreshToken={refreshToken} />
                      </CanvasCard>
                    </div>
                  ))}
                </ReactGrid>
              </div>
            </div>

            {/* Drop zone placeholder */}
            <div
              onDragOver={(e) => {
                if (dragType.current) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                const t = dragType.current;
                dragType.current = null;
                if (t) addWidget(t);
              }}
              className="group flex min-h-[180px] flex-col items-center justify-center rounded-xl bg-surface-container-low/70 p-space-xl text-center transition-all hover:bg-surface-container-low"
            >
              <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-surface-container text-primary shadow-sm transition-all group-hover:scale-110 group-hover:bg-primary-fixed">
                <Icon name="add_circle" className="text-[26px]" />
              </div>
              <h2 className="mb-1 font-headline-sm text-headline-sm font-semibold text-on-surface">Drop chart, metric or data grid here</h2>
              <p className="mb-3 max-w-sm font-body-sm text-body-sm text-on-surface-variant">Drag any component from the left library onto the grid, or add one quickly below. New widgets are appended to the bottom of the layout.</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {(['KPI', 'BAR', 'LINE', 'TABLE'] as WidgetType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => addWidget(t)}
                    className="flex items-center gap-1 rounded-lg bg-surface-container-lowest px-3 py-1.5 font-label-md text-label-md font-semibold text-primary shadow-sm transition-colors hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <Icon name={TYPE_META[t].icon} className="text-[15px]" />
                    Add {TYPE_META[t].label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT: inspector */}
        <aside className="z-10 flex w-full shrink-0 flex-col justify-between bg-surface-container-lowest shadow-sm xl:sticky xl:top-16 xl:h-[calc(100vh-4rem)] xl:w-[320px]" aria-label="Inspector">
          {selectedWidget ? (
            <WidgetInspector
              key={selectedWidget.uid}
              widget={selectedWidget}
              fields={fields}
              dashboard={dashboard}
              onChange={(p) => patchWidget(selectedWidget.uid, p)}
              onRemove={() => removeWidget(selectedWidget.uid)}
              onRefresh={() => setRefreshToken((t) => t + 1)}
            />
          ) : (
            <DashboardSettings title={title} description={description} filters={filters} fields={fields} dashboard={dashboard} onTitle={setTitle} onDescription={setDescription} onFilters={setFilters} />
          )}
        </aside>
      </div>

      <Modal
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        title="Publish with unsaved changes?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPublishOpen(false)}>
              Cancel
            </Button>
            <Button variant="secondary" loading={publish.isPending && !save.isPending} onClick={() => publish.mutate()}>
              Publish last saved version
            </Button>
            <Button
              icon="rocket_launch"
              loading={save.isPending || publish.isPending}
              onClick={() =>
                doSave()
                  .then(() => publish.mutate())
                  .catch(() => setPublishOpen(false))
              }
            >
              Save &amp; publish
            </Button>
          </>
        }
      >
        <p className="font-body-md text-body-md text-on-surface-variant">
          You have unsaved changes in the builder. Publishing makes the <strong>last saved</strong> version visible to users. Save the draft first to include your current edits.
        </p>
      </Modal>
    </div>
  );
}

function PaletteItem({ entry, onAdd, onDragStart, onDragEnd }: { entry: PaletteEntry; onAdd: () => void; onDragStart?: (e: DragEvent) => void; onDragEnd: () => void }) {
  const unavailable = entry.kind === 'unavailable';
  return (
    <button
      type="button"
      onClick={unavailable ? undefined : onAdd}
      disabled={unavailable}
      title={unavailable ? entry.reason : entry.kind === 'widget' ? `Add ${entry.label} (${entry.type})` : `Add ${entry.label}`}
      draggable={!!onDragStart}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={cx(
        'group flex w-full items-center justify-between rounded-lg bg-surface-container-low p-2 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        unavailable ? 'cursor-not-allowed opacity-50' : 'cursor-grab hover:bg-surface-container hover:shadow-sm active:cursor-grabbing',
      )}
    >
      <span className="flex items-center gap-2">
        <Icon name="drag_indicator" className="text-[16px] text-outline transition-colors group-hover:text-primary" />
        <span className={cx('flex h-6 w-6 items-center justify-center rounded', entry.tile)}>
          <Icon name={entry.icon} className="text-[15px]" />
        </span>
        <span className="flex flex-col">
          <span className="font-body-sm text-body-sm font-medium leading-tight text-on-surface">{entry.label}</span>
          <span className="font-label-sm text-[10px] leading-tight text-on-surface-variant">{unavailable ? `Not available — ${entry.reason}` : entry.hint}</span>
        </span>
      </span>
      <Icon name={unavailable ? 'block' : 'add_circle'} className="text-[15px] text-outline-variant opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
    </button>
  );
}

function CanvasCard({ widget, selected, onSelect, onDuplicate, onRemove, children }: { widget: DraftWidget; selected: boolean; onSelect: () => void; onDuplicate: () => void; onRemove: () => void; children: ReactNode }) {
  const subtitle = widget.config.subtitle as string | undefined;
  const isKpi = widget.type === 'KPI';
  return (
    <div
      role="group"
      aria-label={`${TYPE_META[widget.type].label}: ${widget.title}${selected ? ' (selected)' : ''}. Press Enter to edit, Delete to remove.`}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
        if (e.key === 'Delete') {
          e.preventDefault();
          onRemove();
        }
      }}
      className={cx(
        'group relative flex h-full flex-col rounded-xl bg-surface-container-lowest shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        isKpi ? 'p-space-md' : 'p-space-lg',
        selected ? 'ring-2 ring-primary-container' : 'hover:ring-1 hover:ring-outline-variant',
      )}
    >
      <div
        className={cx(
          'absolute -top-3 right-3 z-20 flex items-center gap-1 rounded bg-inverse-surface px-2 py-0.5 font-label-sm text-[11px] text-inverse-on-surface shadow-md transition-all',
          selected ? 'opacity-100' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
        )}
      >
        <span className="widget-drag-handle flex cursor-grab items-center active:cursor-grabbing" title="Drag to move" aria-hidden>
          <Icon name="drag_indicator" className="text-[13px] text-tertiary-fixed" />
        </span>
        <span>
          {widget.type} ({widget.layout.w} cols)
        </span>
        <button
          type="button"
          className="widget-no-drag ml-1 hover:text-primary-fixed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inverse-on-surface"
          title="Duplicate widget"
          aria-label={`Duplicate ${widget.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onDuplicate();
          }}
        >
          <Icon name="content_copy" className="text-[13px]" />
        </button>
        <button
          type="button"
          className="widget-no-drag hover:text-error focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inverse-on-surface"
          title="Delete widget"
          aria-label={`Delete ${widget.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <Icon name="delete" className="text-[13px]" />
        </button>
      </div>
      <div className={cx('widget-drag-handle flex cursor-grab items-start justify-between gap-2 active:cursor-grabbing', isKpi ? 'mb-1' : 'mb-3')}>
        <div className="min-w-0">
          {isKpi ? (
            <span className="block truncate font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">{widget.title || 'Untitled KPI'}</span>
          ) : (
            <>
              <h3 className="truncate font-headline-sm text-headline-sm leading-tight text-on-surface">{widget.title || 'Untitled widget'}</h3>
              {subtitle && <p className="truncate font-body-sm text-body-sm text-on-surface-variant">{subtitle}</p>}
            </>
          )}
        </div>
        {!isKpi && <span className="shrink-0 rounded bg-surface-container px-2 py-0.5 font-label-sm text-label-sm font-semibold text-on-surface">{kindFor(widget.type)}</span>}
      </div>
      <div className="widget-no-drag flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
