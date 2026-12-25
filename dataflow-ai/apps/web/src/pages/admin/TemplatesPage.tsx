import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { FullSampleDashboard, MiniSampleDashboard, sampleForTemplate } from '@/pages/user/templateSamplePreviews';
import { Button, EmptyState, ErrorState, Icon, Modal, Skeleton, StatusPill, UnavailableButton } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt, relativeTime } from '@/lib/format';
import { toast } from '@/stores';

type Layout = { x: number; y: number; w: number; h: number };
interface Kpi {
  key: string;
  title: string;
  metric: string;
  format: 'currency' | 'number' | 'percent' | 'integer';
  icon?: string;
}
interface Chart {
  key: string;
  type: 'LINE' | 'AREA' | 'BAR' | 'HBAR' | 'DONUT';
  title: string;
  subtitle?: string;
  metrics: string[];
  dimension: string;
  limit?: number;
  sort?: 'metric_desc' | 'dimension_asc';
  layout: Layout;
}
interface Definition {
  domain: 'beverage_sales' | 'generic';
  requiredFields: string[];
  optionalFields: string[];
  kpis: Kpi[];
  charts: Chart[];
  table?: { key: string; title: string; columns: string[]; layout: Layout };
  filters: { field: string; label: string; type: 'DATE_RANGE' | 'MULTI_SELECT' }[];
  generic?: { maxKpis: number; maxCategoryCharts: number; includeTrend: boolean; includeQuality: boolean; includeTable: boolean };
}
interface Version {
  id: string;
  version: number;
  status: string;
  definition: Definition;
  changelog: string | null;
  createdAt: string;
  publishedAt: string | null;
}
interface Template {
  id: string;
  key: string;
  name: string;
  description: string | null;
  category: string;
  status: string;
  currentVersionId: string | null;
  versions: Version[];
  _count: { dashboards: number };
}
interface Resp {
  items: Template[];
  catalog: { metrics: Record<string, { label: string; format: string }>; dimensions: Record<string, string>; filterFields: string[] };
}

/** Canonical field → physical source in the 3NF reporting view (fixed by the sales model). */
const FIELD_SOURCES: Record<string, { type: string; column: string; role: string }> = {
  invoice_date: { type: 'DATE', column: 'sales.sale.invoice_date', role: 'Time dimension' },
  retailer: { type: 'TEXT', column: 'sales.retailer.retailer_name (FK join)', role: 'Dimension' },
  retailer_id: { type: 'BIGINT', column: 'sales.sale.source_retailer_id', role: 'Source identifier (not unique)' },
  region: { type: 'TEXT', column: 'sales.region.region_name (via state)', role: 'Dimension' },
  state: { type: 'TEXT', column: 'sales.state.state_name (via city)', role: 'Dimension' },
  city: { type: 'TEXT', column: 'sales.city.city_name (FK join)', role: 'Dimension' },
  beverage_brand: { type: 'TEXT', column: 'sales.beverage_brand.brand_name (FK join)', role: 'Dimension' },
  price_per_unit: { type: 'NUMERIC(18,4)', column: 'sales.sale.price_per_unit', role: 'Measure' },
  units_sold: { type: 'INTEGER', column: 'sales.sale.units_sold', role: 'Additive measure' },
  total_sales: { type: 'NUMERIC(20,4)', column: 'sales.sale.total_sales', role: 'Additive measure' },
  operating_profit: { type: 'NUMERIC(20,4)', column: 'sales.sale.operating_profit', role: 'Additive measure' },
  operating_margin: { type: 'derived', column: 'operating_profit / total_sales (v_sale_detail)', role: 'Derived measure' },
};

const current = (t: Template) => t.versions.find((v) => v.id === t.currentVersionId) ?? t.versions[0];
const inputCls = 'h-8 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-space-sm font-body-sm text-body-sm focus:border-primary-container focus:outline-none';

/** Mini schematic of the 12-column layout drawn from the real definition. */
function Blueprint({ def, big }: { def: Definition; big?: boolean }) {
  const boxes: { l: Layout; label: string; kind: string }[] = [];
  def.kpis.forEach((k, i) => boxes.push({ l: { x: (i * 3) % 12, y: Math.floor((i * 3) / 12) * 2, w: 3, h: 2 }, label: k.title, kind: 'KPI' }));
  def.charts.forEach((c) => boxes.push({ l: c.layout, label: c.title, kind: c.type }));
  if (def.table) boxes.push({ l: def.table.layout, label: def.table.title, kind: 'TABLE' });
  if (!boxes.length) {
    return (
      <div className={cx('flex items-center justify-center rounded-lg bg-surface-container-low font-code-mono text-label-sm text-outline', big ? 'h-56' : 'h-28')}>
        Generated from dataset columns
      </div>
    );
  }
  const rows = Math.max(...boxes.map((b) => b.l.y + b.l.h));
  const color: Record<string, string> = { KPI: 'bg-primary-fixed', AREA: 'bg-secondary-fixed/70', LINE: 'bg-secondary-fixed/70', BAR: 'bg-primary-fixed-dim/60', HBAR: 'bg-tertiary-fixed', DONUT: 'bg-secondary-container/60', TABLE: 'bg-surface-container-high' };
  return (
    <div className={cx('relative w-full overflow-hidden rounded-lg bg-surface-container-low', big ? 'h-56' : 'h-28')} aria-label="Layout schematic">
      {boxes.map((b, i) => (
        <div
          key={i}
          title={`${b.kind}: ${b.label}`}
          className={cx('absolute overflow-hidden rounded border border-surface-container-lowest p-0.5 font-code-mono text-[8px] leading-tight text-on-surface-variant', color[b.kind] ?? 'bg-surface-container')}
          style={{ left: `${(b.l.x / 12) * 100}%`, width: `${(b.l.w / 12) * 100}%`, top: `${(b.l.y / rows) * 100}%`, height: `${(b.l.h / rows) * 100}%` }}
        >
          {big && <span>{b.kind}</span>}
        </div>
      ))}
    </div>
  );
}

export default function TemplatesPage() {
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ['admin', 'templates'], queryFn: () => api<Resp>('/admin/templates') });
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewTpl, setPreviewTpl] = useState<Template | null>(null);
  const [draft, setDraft] = useState<Definition | null>(null);
  const openEditor = (id: string) => {
    setSelectedId(id);
    requestAnimationFrame(() => {
      setTimeout(() => document.getElementById('template-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
    });
  };
  const [changelog, setChangelog] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [create, setCreate] = useState({ key: '', name: '', category: 'Custom', description: '', json: '' });

  const items = data.data?.items ?? [];
  const catalog = data.data?.catalog;
  const selected = items.find((t) => t.id === selectedId) ?? null;
  const flagship = items.find((t) => t.status === 'PUBLISHED' && current(t)?.definition.domain === 'beverage_sales') ?? items[0];

  useEffect(() => {
    if (selected) {
      const cur = current(selected);
      if (cur?.definition) {
        setDraft(JSON.parse(JSON.stringify(cur.definition)));
      }
      setErrors([]);
      setChangelog('');
    }
  }, [selected?.id, selected?.currentVersionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const invalidate = () => qc.invalidateQueries({ queryKey: ['admin', 'templates'] });
  const onErr = (e: unknown) => {
    if (e instanceof ApiError && Array.isArray(e.details)) setErrors(e.details as string[]);
    toast.error(errorMessage(e));
  };
  const saveVersion = useMutation({
    mutationFn: () => api<{ version: Version }>(`/admin/templates/${selected!.id}/versions`, { body: { definition: draft, changelog: changelog || undefined } }),
    onSuccess: (r) => {
      toast.success(`Draft version v${r.version.version} saved`);
      setErrors([]);
      void invalidate();
    },
    onError: onErr,
  });
  const publish = useMutation({
    mutationFn: (v: Version) => api(`/admin/templates/${selected!.id}/versions/${v.id}/publish`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Version published — new ETL runs will use it');
      void invalidate();
    },
    onError: onErr,
  });
  const setStatus = useMutation({
    mutationFn: (status: string) => api(`/admin/templates/${selected!.id}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => (toast.success('Template status updated'), void invalidate()),
    onError: onErr,
  });
  const createTpl = useMutation({
    mutationFn: () => {
      let definition: unknown;
      try {
        definition = JSON.parse(create.json);
      } catch {
        throw new Error('Definition is not valid JSON');
      }
      return api<{ template: Template }>('/admin/templates', { body: { key: create.key, name: create.name, category: create.category, description: create.description || undefined, definition } });
    },
    onSuccess: (r) => {
      toast.success('Template created as draft');
      setCreateOpen(false);
      void invalidate().then(() => setSelectedId(r.template.id));
    },
    onError: onErr,
  });

  const openCreate = (from?: Template) => {
    setCreate({
      key: from ? `${from.key}_copy` : '',
      name: from ? `${from.name} (copy)` : '',
      category: from?.category ?? 'Custom',
      description: from?.description ?? '',
      json: JSON.stringify(from ? current(from).definition : { domain: 'generic', requiredFields: [], optionalFields: [], kpis: [], charts: [], filters: [], generic: { maxKpis: 3, maxCategoryCharts: 2, includeTrend: true, includeQuality: true, includeTable: true } }, null, 2),
    });
    setErrors([]);
    setCreateOpen(true);
  };

  const categories = useMemo(() => ['all', ...new Set(items.map((t) => t.category))], [items]);
  const visible = items.filter((t) => (category === 'all' || t.category === category) && (!search || `${t.name} ${t.description} ${t.key}`.toLowerCase().includes(search.toLowerCase())));
  const totalUsage = items.reduce((a, t) => a + t._count.dashboards, 0);
  const matrixTpl = selected ?? flagship;
  const metricKeys = Object.keys(catalog?.metrics ?? {});
  const dimKeys = Object.keys(catalog?.dimensions ?? {});

  const upd = (fn: (d: Definition) => void) =>
    setDraft((d) => {
      if (!d) return d;
      const c = JSON.parse(JSON.stringify(d)) as Definition;
      fn(c);
      return c;
    });

  return (
    <AdminShell section="Templates">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-space-lg lg:p-space-xl">
        <AdminHero
          icon="space_dashboard"
          title="Templates"
          badge={<span className="rounded-full bg-white/15 px-3 py-0.5 font-code-mono text-xs font-semibold">{items.length}</span>}
          actions={
            <>
              <button
                type="button"
                onClick={() => openCreate()}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95"
              >
                <Icon name="add" className="text-[17px]" /> New Blueprint
              </button>
              <button
                type="button"
                onClick={() => openCreate()}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-4 text-xs font-semibold text-white hover:bg-white/25"
              >
                <Icon name="upload" className="text-[17px]" /> Import JSON
              </button>
              <button
                type="button"
                onClick={() => document.getElementById('mapping-matrix')?.scrollIntoView({ behavior: 'smooth' })}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-4 text-xs font-semibold text-white hover:bg-white/25"
              >
                <Icon name="rule" className="text-[17px]" /> Inspector
              </button>
            </>
          }
          stats={[
            { icon: 'grid_view', label: 'Templates', value: fmtInt(items.length), color: 'bg-amber-500/20 text-amber-300' },
            { icon: 'dashboard', label: 'Used', value: fmtInt(totalUsage), color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'history', label: 'Versions', value: fmtInt(items.reduce((a, t) => a + t.versions.length, 0)), color: 'bg-indigo-400/20 text-indigo-200' },
            { icon: 'functions', label: 'Metrics', value: fmtInt(metricKeys.length), color: 'bg-emerald-500/20 text-emerald-300' },
          ]}
        />

        {data.isError && <ErrorState error={data.error} onRetry={() => data.refetch()} />}
        {data.isLoading && <Skeleton className="h-72 rounded-2xl" />}

        {/* Filters */}
        <section className="flex flex-wrap items-center gap-2 rounded-2xl bg-surface-container-lowest p-3.5 shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {categories.map((c) => (
              <button key={c} type="button" role="tab" aria-selected={category === c} onClick={() => setCategory(c)} className={cx('rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all', category === c ? 'bg-primary text-on-primary shadow-sm' : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface')}>
                {c === 'all' ? `All (${items.length})` : `${c} (${items.filter((t) => t.category === c).length})`}
              </button>
            ))}
          </div>
          <label className="relative ml-auto min-w-[200px]">
            <span className="sr-only">Filter templates</span>
            <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-outline" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search…" className="h-9 w-full rounded-full bg-surface-container-low pl-9 pr-4 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30" />
          </label>
        </section>

        {/* Gallery — Krumath-style live sample-data visual cards */}
        {!data.isLoading && !visible.length ? (
          <EmptyState icon="grid_off" title="No templates" />
        ) : (
          <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
            {visible.map((t) => {
              const v = current(t);
              const vis = sampleForTemplate(t.category);
              const kpiCount = v?.definition.kpis.length || v?.definition.generic?.maxKpis || 3;
              const chartCount = v?.definition.charts.length || v?.definition.generic?.maxCategoryCharts || 2;
              return (
                <article
                  key={t.id}
                  className={cx(
                    'group flex flex-col justify-between gap-3 rounded-2xl border border-dashed border-outline-variant/40 bg-surface-container-lowest p-4 shadow-sm transition-all hover:border-primary hover:shadow-md',
                    selectedId === t.id && 'border-solid border-primary ring-2 ring-primary/25',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl shadow-sm', vis.badgeBg)}>
                        <Icon name={vis.icon} className="text-[19px]" />
                      </span>
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-bold text-on-surface">{t.name}</h3>
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-outline">
                          <span>{t.category}</span>
                          <span>·</span>
                          <span className="font-code-mono">v{v?.version}</span>
                        </div>
                      </div>
                    </div>
                    <StatusPill status={t.status} />
                  </div>

                  <button type="button" onClick={() => setPreviewTpl(t)} title="Click to preview full sample report" className="w-full text-left transition-transform group-hover:scale-[1.01]">
                    <MiniSampleDashboard category={t.category} />
                  </button>

                  <div className="flex items-center justify-between pt-0.5">
                    <div className="flex items-center gap-1.5 font-code-mono text-[11px] text-on-surface-variant">
                      <span title="KPIs" className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5"><Icon name="speed" className="text-[13px] text-indigo-500" />{kpiCount}</span>
                      <span title="Charts" className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5"><Icon name="bar_chart" className="text-[13px] text-emerald-500" />{chartCount}</span>
                      <span title="Dashboards" className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5"><Icon name="dashboard" className="text-[13px] text-amber-500" />{t._count.dashboards}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Preview ${t.name}`}
                        title="Preview"
                        onClick={() => setPreviewTpl(t)}
                        className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-primary"
                      >
                        <Icon name="visibility" className="text-[17px]" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Duplicate ${t.name}`}
                        title="Duplicate"
                        onClick={() => openCreate(t)}
                        className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-primary"
                      >
                        <Icon name="content_copy" className="text-[16px]" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Edit ${t.name}`}
                        onClick={() => openEditor(t.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-3.5 text-xs font-semibold text-on-primary shadow-sm hover:bg-primary-container"
                      >
                        <Icon name="edit" className="text-[15px]" /> Edit
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        )}

        {/* Editor */}
        {selected && draft && (
          <section id="template-editor" className="scroll-mt-20 rounded-xl bg-surface-container-lowest p-space-lg shadow-sm ring-2 ring-primary/30" aria-label="Template editor">
            <div className="flex flex-col gap-space-md lg:flex-row lg:items-start lg:justify-between">
              <div>
                <div className="flex items-center gap-space-sm">
                  <h2 className="font-headline-md text-headline-md text-on-surface">{selected.name}</h2>
                  <StatusPill status={selected.status} />
                </div>
                <p className="font-code-mono text-label-sm text-on-surface-variant">
                  key {selected.key} · editing from v{current(selected).version} · domain {draft.domain}
                </p>
              </div>
              <div className="flex flex-wrap gap-space-sm">
                {selected.status === 'DEPRECATED' ? (
                  <Button variant="secondary" icon="restart_alt" onClick={() => setStatus.mutate('PUBLISHED')}>
                    Reactivate
                  </Button>
                ) : (
                  <Button variant="destructive" icon="block" onClick={() => setStatus.mutate('DEPRECATED')}>
                    Deprecate
                  </Button>
                )}
                <button type="button" aria-label="Close editor" onClick={() => setSelectedId(null)} className="rounded-lg p-2 hover:bg-surface-container">
                  <Icon name="close" />
                </button>
              </div>
            </div>
            {errors.length > 0 && (
              <ul role="alert" className="mt-space-md list-inside list-disc rounded-lg bg-error-container px-space-md py-space-sm font-body-sm text-body-sm text-on-error-container">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
            <div className="mt-space-lg grid grid-cols-1 gap-space-lg xl:grid-cols-[1fr_320px]">
              <div className="space-y-space-lg">
                {draft.domain === 'beverage_sales' ? (
                  <>
                    <Block title="Required fields (column mapping requirements)">
                      <input
                        aria-label="Required fields"
                        className={inputCls}
                        value={draft.requiredFields.join(', ')}
                        onChange={(e) => upd((d) => (d.requiredFields = e.target.value.split(',').map((s) => s.trim()).filter(Boolean)))}
                      />
                      <p className="mt-1 font-body-sm text-body-sm text-outline">Canonical fields: {Object.keys(FIELD_SOURCES).join(', ')}</p>
                    </Block>
                    <Block title={`KPI definitions (${draft.kpis.length})`} action={<Button size="sm" variant="ghost" icon="add" onClick={() => upd((d) => d.kpis.push({ key: `kpi_${d.kpis.length + 1}`, title: 'New KPI', metric: metricKeys[0], format: 'number' }))}>Add KPI</Button>}>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left font-body-sm text-body-sm">
                          <thead className="font-label-sm text-label-sm uppercase text-outline">
                            <tr>
                              <th className="py-1">Key</th>
                              <th>Title</th>
                              <th>Metric</th>
                              <th>Format</th>
                              <th />
                            </tr>
                          </thead>
                          <tbody>
                            {draft.kpis.map((k, i) => (
                              <tr key={i}>
                                <td className="py-1 pr-1"><input aria-label="KPI key" className={inputCls} value={k.key} onChange={(e) => upd((d) => (d.kpis[i].key = e.target.value))} /></td>
                                <td className="pr-1"><input aria-label="KPI title" className={inputCls} value={k.title} onChange={(e) => upd((d) => (d.kpis[i].title = e.target.value))} /></td>
                                <td className="pr-1">
                                  <select aria-label="KPI metric" className={inputCls} value={k.metric} onChange={(e) => upd((d) => (d.kpis[i].metric = e.target.value))}>
                                    {metricKeys.map((m) => <option key={m} value={m}>{catalog?.metrics[m].label}</option>)}
                                  </select>
                                </td>
                                <td className="pr-1">
                                  <select aria-label="KPI format" className={inputCls} value={k.format} onChange={(e) => upd((d) => (d.kpis[i].format = e.target.value as Kpi['format']))}>
                                    {['currency', 'number', 'percent', 'integer'].map((f) => <option key={f}>{f}</option>)}
                                  </select>
                                </td>
                                <td><button type="button" aria-label="Remove KPI" onClick={() => upd((d) => d.kpis.splice(i, 1))} className="text-error"><Icon name="delete" className="text-[18px]" /></button></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </Block>
                    <Block title={`Chart configurations (${draft.charts.length})`} action={<Button size="sm" variant="ghost" icon="add" onClick={() => upd((d) => d.charts.push({ key: `chart_${d.charts.length + 1}`, type: 'BAR', title: 'New chart', metrics: [metricKeys[0]], dimension: dimKeys[0], sort: 'metric_desc', layout: { x: 0, y: 20, w: 6, h: 4 } }))}>Add chart</Button>}>
                      <div className="space-y-space-sm">
                        {draft.charts.map((c, i) => (
                          <div key={i} className="grid grid-cols-2 gap-space-xs rounded-lg bg-surface-container-low p-space-sm md:grid-cols-6">
                            <input aria-label="Chart key" className={inputCls} value={c.key} onChange={(e) => upd((d) => (d.charts[i].key = e.target.value))} />
                            <input aria-label="Chart title" className={cx(inputCls, 'md:col-span-2')} value={c.title} onChange={(e) => upd((d) => (d.charts[i].title = e.target.value))} />
                            <select aria-label="Chart type" className={inputCls} value={c.type} onChange={(e) => upd((d) => (d.charts[i].type = e.target.value as Chart['type']))}>
                              {['AREA', 'LINE', 'BAR', 'HBAR', 'DONUT'].map((t) => <option key={t}>{t}</option>)}
                            </select>
                            <select aria-label="Dimension" className={inputCls} value={c.dimension} onChange={(e) => upd((d) => (d.charts[i].dimension = e.target.value))}>
                              {dimKeys.map((k) => <option key={k} value={k}>{catalog?.dimensions[k]}</option>)}
                            </select>
                            <button type="button" aria-label="Remove chart" onClick={() => upd((d) => d.charts.splice(i, 1))} className="justify-self-end text-error"><Icon name="delete" className="text-[18px]" /></button>
                            <div className="col-span-2 flex flex-wrap gap-1 md:col-span-6" role="group" aria-label="Metrics">
                              {metricKeys.map((m) => (
                                <label key={m} className={cx('flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-code-mono text-label-sm', c.metrics.includes(m) ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface-variant')}>
                                  <input type="checkbox" className="sr-only" checked={c.metrics.includes(m)} onChange={(e) => upd((d) => (d.charts[i].metrics = e.target.checked ? [...c.metrics, m] : c.metrics.filter((x) => x !== m)))} />
                                  {m}
                                </label>
                              ))}
                            </div>
                            {(['x', 'y', 'w', 'h'] as const).map((k) => (
                              <label key={k} className="flex items-center gap-1 font-code-mono text-label-sm text-outline">
                                {k}
                                <input type="number" aria-label={`Layout ${k}`} className={inputCls} value={c.layout[k]} onChange={(e) => upd((d) => (d.charts[i].layout[k] = Number(e.target.value)))} />
                              </label>
                            ))}
                            <label className="flex items-center gap-1 font-code-mono text-label-sm text-outline">
                              limit
                              <input type="number" aria-label="Limit" className={inputCls} value={c.limit ?? ''} onChange={(e) => upd((d) => (d.charts[i].limit = e.target.value ? Number(e.target.value) : undefined))} />
                            </label>
                            <select aria-label="Sort" className={inputCls} value={c.sort ?? 'metric_desc'} onChange={(e) => upd((d) => (d.charts[i].sort = e.target.value as Chart['sort']))}>
                              <option value="metric_desc">metric desc</option>
                              <option value="dimension_asc">dimension asc</option>
                            </select>
                          </div>
                        ))}
                      </div>
                    </Block>
                    <Block title={`Filters (${draft.filters.length})`}>
                      <div className="flex flex-wrap gap-space-xs">
                        {[{ field: 'invoice_date', type: 'DATE_RANGE' as const, label: 'Invoice Date' }, ...(catalog?.filterFields ?? []).map((f) => ({ field: f, type: 'MULTI_SELECT' as const, label: catalog?.dimensions[f] ?? f }))].map((f) => {
                          const on = draft.filters.some((x) => x.field === f.field);
                          return (
                            <label key={f.field} className={cx('flex cursor-pointer items-center gap-1 rounded-lg px-space-sm py-1 font-body-sm text-body-sm', on ? 'bg-secondary-fixed text-on-secondary-fixed' : 'bg-surface-container text-on-surface-variant')}>
                              <input type="checkbox" checked={on} onChange={(e) => upd((d) => (d.filters = e.target.checked ? [...d.filters, f] : d.filters.filter((x) => x.field !== f.field)))} />
                              {f.label}
                            </label>
                          );
                        })}
                      </div>
                    </Block>
                  </>
                ) : (
                  <Block title="Generation heuristics (generic & SME templates)">
                    <div className="grid grid-cols-2 gap-space-md md:grid-cols-3">
                      {(['maxKpis', 'maxCategoryCharts'] as const).map((k) => (
                        <label key={k} className="font-body-sm text-body-sm">
                          {k === 'maxKpis' ? 'Max numeric KPI cards' : 'Max category charts'}
                          <input
                            type="number"
                            min={0}
                            max={8}
                            className={inputCls}
                            value={draft.generic?.[k] ?? (k === 'maxKpis' ? 3 : 2)}
                            onChange={(e) =>
                              upd(
                                (d) =>
                                  (d.generic = {
                                    maxKpis: 3,
                                    maxCategoryCharts: 2,
                                    includeTrend: true,
                                    includeQuality: true,
                                    includeTable: true,
                                    ...(d.generic ?? {}),
                                    [k]: Number(e.target.value),
                                  }),
                              )
                            }
                          />
                        </label>
                      ))}
                      {(['includeTrend', 'includeQuality', 'includeTable'] as const).map((k) => (
                        <label key={k} className="flex items-center gap-space-sm font-body-sm text-body-sm">
                          <input
                            type="checkbox"
                            checked={Boolean(draft.generic?.[k])}
                            onChange={(e) =>
                              upd(
                                (d) =>
                                  (d.generic = {
                                    maxKpis: 3,
                                    maxCategoryCharts: 2,
                                    includeTrend: true,
                                    includeQuality: true,
                                    includeTable: true,
                                    ...(d.generic ?? {}),
                                    [k]: e.target.checked,
                                  }),
                              )
                            }
                          />
                          {k === 'includeTrend' ? 'Monthly trend when a date column exists' : k === 'includeQuality' ? 'Data-quality widget' : 'Records table'}
                        </label>
                      ))}
                    </div>
                  </Block>
                )}
                <div className="flex flex-wrap items-end gap-space-sm">
                  <label className="min-w-[260px] flex-1 font-body-sm text-body-sm">
                    Changelog
                    <input className={inputCls} value={changelog} onChange={(e) => setChangelog(e.target.value)} placeholder="Describe this change" maxLength={500} />
                  </label>
                  <Button variant="secondary" onClick={() => (setDraft(JSON.parse(JSON.stringify(current(selected).definition))), setErrors([]))}>
                    Discard changes
                  </Button>
                  <Button icon="save" loading={saveVersion.isPending} onClick={() => saveVersion.mutate()}>
                    Save as new version
                  </Button>
                </div>
              </div>
              <aside>
                <div className="mb-space-sm font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Version history</div>
                <ol className="space-y-space-sm">
                  {selected.versions.map((v) => (
                    <li key={v.id} className={cx('rounded-lg p-space-sm', v.id === selected.currentVersionId ? 'bg-secondary-fixed/40' : 'bg-surface-container-low')}>
                      <div className="flex items-center justify-between">
                        <span className="font-code-mono text-body-sm font-semibold">v{v.version}</span>
                        <StatusPill status={v.status} />
                      </div>
                      <p className="font-body-sm text-body-sm text-on-surface-variant">{v.changelog ?? '—'}</p>
                      <p className="font-code-mono text-label-sm text-outline" title={fmtDateTime(v.createdAt)}>
                        created {relativeTime(v.createdAt)}
                        {v.publishedAt ? ` · published ${relativeTime(v.publishedAt)}` : ''}
                      </p>
                      {v.status !== 'PUBLISHED' && (
                        <Button size="sm" variant="teal" className="mt-1" loading={publish.isPending} onClick={() => publish.mutate(v)}>
                          Publish v{v.version}
                        </Button>
                      )}
                    </li>
                  ))}
                </ol>
                <p className="mt-space-sm font-body-sm text-body-sm text-outline">Publishing affects new ETL runs. Existing dashboards keep their widgets; edit them in the Dashboard Builder.</p>
              </aside>
            </div>
          </section>
        )}

        {/* Mapping matrix */}
        {matrixTpl && (
          <section id="mapping-matrix" className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
            <div className="mb-space-md flex flex-col gap-space-sm md:flex-row md:items-center md:justify-between">
              <div className="flex items-start gap-space-sm">
                <Icon name="rule" className="text-primary" />
                <div>
                  <h2 className="font-headline-sm text-headline-sm text-on-surface">Auto-Mapping Matrix &amp; Schema Inspector</h2>
                  <p className="font-body-sm text-body-sm text-on-surface-variant">
                    How <b>{matrixTpl.name}</b> resolves its fields to PostgreSQL. Mapping from spreadsheet headers uses deterministic synonym + type matching during profiling.
                  </p>
                </div>
              </div>
              <UnavailableButton icon="auto_fix_high" reason="There is no AI auto-mapping; mappings are deterministic and validated when the definition is saved.">
                AI Re-mapping
              </UnavailableButton>
            </div>
            {current(matrixTpl).definition.domain !== 'beverage_sales' ? (
              <p className="font-body-sm text-body-sm text-on-surface-variant">This template has no fixed field requirements: KPIs, category charts and the trend are chosen from the dataset’s profiled numeric, categorical and date columns.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left font-body-sm text-body-sm">
                  <thead className="bg-surface-container-high/40 font-label-sm text-label-sm uppercase text-on-surface-variant">
                    <tr>
                      <th className="px-space-md py-space-sm">Blueprint field</th>
                      <th className="px-space-md">Expected type</th>
                      <th className="px-space-md">Resolved PostgreSQL source</th>
                      <th className="px-space-md">Requirement</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...current(matrixTpl).definition.requiredFields.map((f) => [f, true] as const), ...current(matrixTpl).definition.optionalFields.map((f) => [f, false] as const)].map(([f, req]) => {
                      const s = FIELD_SOURCES[f];
                      return (
                        <tr key={f} className="border-t border-surface-container">
                          <td className="px-space-md py-space-sm">
                            <span className={cx('mr-1 inline-block h-1.5 w-1.5 rounded-full', s ? 'bg-secondary' : 'bg-error')} />
                            <span className="font-code-mono">{f}</span> <span className="text-label-sm text-outline">({s?.role ?? 'unknown'})</span>
                          </td>
                          <td className="px-space-md font-code-mono">{s?.type ?? '—'}</td>
                          <td className="px-space-md font-code-mono text-primary">{s?.column ?? 'not part of the sales model'}</td>
                          <td className="px-space-md">{req ? <StatusPill status="VALID" label="Required" /> : <StatusPill status="PENDING" label="Optional" />}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="mt-space-md flex flex-wrap items-center justify-between gap-space-sm">
              <span className="font-body-sm text-body-sm text-on-surface-variant">
                <Icon name="check_circle" className="align-middle text-[16px] text-secondary" /> Metric/dimension SQL comes from a fixed whitelist — templates cannot inject SQL.
              </span>
              <Link to="/admin/dashboard-builder" className="flex items-center gap-1 rounded-lg bg-surface-container px-space-md py-2 font-body-sm text-body-sm font-semibold text-on-surface hover:bg-surface-container-high">
                <Icon name="dashboard_customize" className="text-[18px]" /> Open in Dashboard Builder
              </Link>
            </div>
          </section>
        )}
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create blueprint"
        wide
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button loading={createTpl.isPending} disabled={!create.key || !create.name} onClick={() => createTpl.mutate()}>
              Create draft template
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-space-sm md:grid-cols-2">
          <label className="font-body-sm text-body-sm">
            Key (a-z, 0-9, _)
            <input className={inputCls} value={create.key} onChange={(e) => setCreate({ ...create, key: e.target.value })} />
          </label>
          <label className="font-body-sm text-body-sm">
            Name
            <input className={inputCls} value={create.name} onChange={(e) => setCreate({ ...create, name: e.target.value })} />
          </label>
          <label className="font-body-sm text-body-sm">
            Category
            <input className={inputCls} value={create.category} onChange={(e) => setCreate({ ...create, category: e.target.value })} />
          </label>
          <label className="font-body-sm text-body-sm">
            Description
            <input className={inputCls} value={create.description} onChange={(e) => setCreate({ ...create, description: e.target.value })} />
          </label>
          <label className="font-body-sm text-body-sm md:col-span-2">
            Definition (JSON — paste to import)
            <textarea className="mt-1 h-64 w-full rounded-lg border border-outline-variant p-space-sm font-code-mono text-code-mono" value={create.json} onChange={(e) => setCreate({ ...create, json: e.target.value })} />
          </label>
          {errors.length > 0 && (
            <ul role="alert" className="list-inside list-disc rounded-lg bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container md:col-span-2">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
        </div>
      </Modal>

      <Modal open={Boolean(previewTpl)} onClose={() => setPreviewTpl(null)} title={previewTpl?.name ?? 'Template Preview'} wide>
        {previewTpl && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-primary-fixed px-3 py-0.5 text-xs font-semibold text-on-primary-fixed-variant">{previewTpl.category}</span>
                <span className="font-code-mono text-xs text-outline">v{current(previewTpl)?.version ?? 1}</span>
                <StatusPill status={previewTpl.status} />
              </div>
              <button
                type="button"
                onClick={() => {
                  const id = previewTpl.id;
                  setPreviewTpl(null);
                  openEditor(id);
                }}
                className="inline-flex items-center gap-1 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-primary shadow-sm hover:bg-primary-container"
              >
                <Icon name="edit" className="text-[15px]" /> Edit Blueprint
              </button>
            </div>
            <FullSampleDashboard category={previewTpl.category} />
          </div>
        )}
      </Modal>
    </AdminShell>
  );
}

function Stat({ label, value, sub, icon }: { label: string; value: string; sub: string; icon: string }) {
  return (
    <div className="flex items-start justify-between rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div>
        <div className="font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">{label}</div>
        <div className="font-metric-display text-metric-display text-on-surface">{value}</div>
        <div className="font-body-sm text-body-sm text-secondary">{sub}</div>
      </div>
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-secondary-fixed/50 text-secondary">
        <Icon name={icon} className="text-[20px]" />
      </span>
    </div>
  );
}

function Block({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div>
      <div className="mb-space-xs flex items-center justify-between">
        <h3 className="font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">{title}</h3>
        {action}
      </div>
      {children}
    </div>
  );
}
