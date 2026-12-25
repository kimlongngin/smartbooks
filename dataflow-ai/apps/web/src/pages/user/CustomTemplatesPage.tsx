import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { FullSampleDashboard, MiniSampleDashboard, sampleForTemplate } from './templateSamplePreviews';
import { EmptyState, ErrorState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

interface GenericHints {
  maxKpis?: number;
  maxCategoryCharts?: number;
  includeTrend?: boolean;
  includeQuality?: boolean;
  includeTable?: boolean;
  titleSuffix?: string;
  preferredMeasures?: string[];
  preferredDimensions?: string[];
  chartTypes?: ('BAR' | 'HBAR' | 'DONUT')[];
  currencyMeasures?: boolean;
}
interface TemplateItem {
  id: string;
  key: string;
  name: string;
  description: string | null;
  category: string;
  isCustom?: boolean;
  versions: { id: string; version: number; definition: { domain: string; generic?: GenericHints } }[];
  _count: { dashboards: number };
}

interface FormState {
  editingId: string | null;
  name: string;
  category: string;
  description: string;
  maxKpis: number;
  maxCategoryCharts: number;
  includeTrend: boolean;
  includeQuality: boolean;
  includeTable: boolean;
  currencyMeasures: boolean;
  chartTypes: ('BAR' | 'HBAR' | 'DONUT')[];
  preferredMeasuresText: string;
  preferredDimensionsText: string;
}

const DEFAULT_FORM: FormState = {
  editingId: null,
  name: '',
  category: 'Custom',
  description: '',
  maxKpis: 3,
  maxCategoryCharts: 3,
  includeTrend: true,
  includeQuality: false,
  includeTable: true,
  currencyMeasures: true,
  chartTypes: ['BAR', 'DONUT', 'HBAR'],
  preferredMeasuresText: 'revenue, profit, amount, quantity',
  preferredDimensionsText: 'category, branch, region',
};

const CATEGORIES = ['Custom', 'Sales', 'Finance', 'Inventory', 'Retail', 'CRM', 'HR & Payroll', 'Procurement', 'Operations'];

export default function CustomTemplatesPage() {
  const activeCompany = useActiveCompany();
  const nav = useNavigate();
  const qc = useQueryClient();

  const [filterCat, setFilterCat] = useState('All');
  const [builderOpen, setBuilderOpen] = useState(false);
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [applyTpl, setApplyTpl] = useState<TemplateItem | null>(null);
  const [previewTpl, setPreviewTpl] = useState<TemplateItem | null>(null);
  const [selectedDsId, setSelectedDsId] = useState('');
  const [dashTitle, setDashTitle] = useState('');

  const tplsQ = useQuery({
    queryKey: ['dashboards', 'templates', activeCompany?.id],
    queryFn: () => api<{ items: TemplateItem[] }>('/dashboards/templates'),
  });
  const readyDsQ = useQuery({
    queryKey: ['datasets', 'ready-for-custom-tpl', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; name: string; rowCount: number }[] }>('/datasets', { query: { status: 'READY', pageSize: 50 } }),
    enabled: Boolean(applyTpl),
  });

  const saveTpl = useMutation({
    mutationFn: () => {
      const payload = {
        name: form.name.trim(),
        category: form.category,
        description: form.description.trim() || undefined,
        titleSuffix: form.name.trim(),
        maxKpis: form.maxKpis,
        maxCategoryCharts: form.maxCategoryCharts,
        includeTrend: form.includeTrend,
        includeQuality: form.includeQuality,
        includeTable: form.includeTable,
        currencyMeasures: form.currencyMeasures,
        chartTypes: form.chartTypes.length ? form.chartTypes : (['BAR'] as ('BAR' | 'HBAR' | 'DONUT')[]),
        preferredMeasures: form.preferredMeasuresText.split(',').map((s) => s.trim()).filter(Boolean),
        preferredDimensions: form.preferredDimensionsText.split(',').map((s) => s.trim()).filter(Boolean),
      };
      if (form.editingId) {
        return api(`/dashboards/templates/${form.editingId}`, { method: 'PATCH', body: payload });
      }
      return api('/dashboards/templates', { method: 'POST', body: payload });
    },
    onSuccess: async () => {
      toast.success(form.editingId ? 'Custom template updated' : 'Custom template created');
      setBuilderOpen(false);
      await qc.invalidateQueries({ queryKey: ['dashboards', 'templates'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const delTpl = useMutation({
    mutationFn: (id: string) => api(`/dashboards/templates/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.info('Custom template deleted');
      await qc.invalidateQueries({ queryKey: ['dashboards', 'templates'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const applyMut = useMutation({
    mutationFn: () =>
      api<{ dashboard: { id: string } }>('/dashboards/from-template', {
        method: 'POST',
        body: { datasetId: selectedDsId, templateId: applyTpl!.id, title: dashTitle.trim() || undefined },
      }),
    onSuccess: (res) => {
      toast.success('Dashboard created from template');
      setApplyTpl(null);
      nav(`/app/dashboards/${res.dashboard.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openNew = () => {
    setForm(DEFAULT_FORM);
    setBuilderOpen(true);
  };

  const openFromTemplate = (t: TemplateItem, isEdit: boolean) => {
    const g = t.versions[0]?.definition?.generic;
    setForm({
      editingId: isEdit ? t.id : null,
      name: isEdit ? t.name : `${t.name} (Custom)`,
      category: t.category || 'Custom',
      description: t.description ?? '',
      maxKpis: g?.maxKpis ?? 3,
      maxCategoryCharts: g?.maxCategoryCharts ?? 3,
      includeTrend: g?.includeTrend ?? true,
      includeQuality: g?.includeQuality ?? false,
      includeTable: g?.includeTable ?? true,
      currencyMeasures: g?.currencyMeasures ?? true,
      chartTypes: g?.chartTypes?.length ? [...g.chartTypes] : ['BAR', 'DONUT', 'HBAR'],
      preferredMeasuresText: (g?.preferredMeasures ?? []).join(', '),
      preferredDimensionsText: (g?.preferredDimensions ?? []).join(', '),
    });
    setBuilderOpen(true);
  };

  const toggleChartType = (ct: 'BAR' | 'HBAR' | 'DONUT') => {
    setForm((f) => {
      const exists = f.chartTypes.includes(ct);
      if (exists && f.chartTypes.length === 1) return f;
      return { ...f, chartTypes: exists ? f.chartTypes.filter((x) => x !== ct) : [...f.chartTypes, ct] };
    });
  };

  const items = tplsQ.data?.items ?? [];
  const customTemplates = items.filter((t) => t.isCustom);
  const builtinTemplates = items.filter((t) => !t.isCustom);
  const cats = ['All', ...new Set(items.map((t) => t.category))];
  const filteredBuiltin = filterCat === 'All' ? builtinTemplates : builtinTemplates.filter((t) => t.category === filterCat);

  return (
    <UserShell breadcrumb="Templates">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-space-lg py-space-xl">
        <AdminHero
          icon="dashboard_customize"
          title="Report Templates"
          badge={<span className="rounded-full bg-white/15 px-3 py-0.5 font-code-mono text-xs font-semibold">{items.length}</span>}
          actions={
            <button
              type="button"
              data-testid="create-custom-template-btn"
              onClick={openNew}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95"
            >
              <Icon name="add" className="text-[18px]" /> New Template
            </button>
          }
          stats={[
            { icon: 'auto_awesome', label: 'Custom', value: customTemplates.length, color: 'bg-amber-500/20 text-amber-300' },
            { icon: 'grid_view', label: 'Built-in', value: builtinTemplates.length, color: 'bg-sky-500/20 text-sky-300' },
          ]}
        />

        {tplsQ.isError ? (
          <ErrorState error={tplsQ.error} onRetry={() => tplsQ.refetch()} />
        ) : tplsQ.isLoading ? (
          <Skeleton className="h-64" />
        ) : (
          <>
            {/* My Company Custom Templates */}
            <section className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Icon name="auto_awesome" className="text-[20px] text-amber-500" />
                  <h2 className="text-lg font-bold text-on-surface">My Templates</h2>
                  <span className="rounded-full bg-surface-container-lowest px-2.5 py-0.5 font-code-mono text-xs font-bold text-primary shadow-sm">{customTemplates.length}</span>
                </div>
              </div>
              {customTemplates.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-primary/30 bg-surface-container-lowest px-5 py-4">
                  <div className="flex items-center gap-3 text-sm font-semibold text-on-surface-variant">
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-100 text-amber-600">
                      <Icon name="dashboard_customize" className="text-[20px]" />
                    </span>
                    <span>No custom templates yet</span>
                  </div>
                  <button
                    type="button"
                    onClick={openNew}
                    className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-on-primary hover:bg-primary-container"
                  >
                    <Icon name="add" className="text-[16px]" /> Create
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {customTemplates.map((t) => (
                    <TemplateCard
                      key={t.id}
                      t={t}
                      onPreview={() => setPreviewTpl(t)}
                      onApply={() => {
                        setApplyTpl(t);
                        setDashTitle('');
                      }}
                      onEdit={() => openFromTemplate(t, true)}
                      onDelete={() => {
                        if (window.confirm(`Delete "${t.name}"?`)) delTpl.mutate(t.id);
                      }}
                    />
                  ))}
                </div>
              )}
            </section>

            {/* Built-in SME Templates */}
            <section className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Icon name="grid_view" className="text-[20px] text-primary" />
                  <h2 className="text-lg font-bold text-on-surface">SME Blueprints</h2>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {cats.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setFilterCat(c)}
                      className={cx(
                        'rounded-full px-3.5 py-1 text-xs font-semibold transition-colors',
                        filterCat === c ? 'bg-primary text-on-primary shadow-sm' : 'bg-surface-container-lowest text-on-surface-variant ring-1 ring-outline-variant/20 hover:text-on-surface',
                      )}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {filteredBuiltin.map((t) => (
                  <TemplateCard
                    key={t.id}
                    t={t}
                    onPreview={() => setPreviewTpl(t)}
                    onApply={() => {
                      setApplyTpl(t);
                      setDashTitle('');
                    }}
                    onCustomize={() => openFromTemplate(t, false)}
                  />
                ))}
              </div>
            </section>
          </>
        )}
      </div>

      {/* Visual Custom Template Builder Modal */}
      <Modal open={builderOpen} onClose={() => setBuilderOpen(false)} title={form.editingId ? 'Edit Custom Template' : 'Create Custom Report Template'} wide>
        <div className="grid grid-cols-1 gap-space-lg lg:grid-cols-12">
          {/* Form Controls */}
          <div className="flex flex-col gap-space-md lg:col-span-7">
            <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2">
              <div>
                <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="ct-name">
                  Template Name *
                </label>
                <input
                  id="ct-name"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Monthly Branch Sales Report"
                  className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-space-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
                />
              </div>
              <div>
                <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="ct-cat">
                  Category
                </label>
                <select
                  id="ct-cat"
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-space-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="ct-desc">
                Description
              </label>
              <input
                id="ct-desc"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="What business questions does this report answer?"
                className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-space-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
              />
            </div>

            <div className="grid grid-cols-2 gap-space-sm rounded-xl bg-surface-container-low p-space-md">
              <div>
                <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="ct-kpis">
                  KPI Metric Cards ({form.maxKpis})
                </label>
                <input
                  id="ct-kpis"
                  type="range"
                  min={1}
                  max={6}
                  value={form.maxKpis}
                  onChange={(e) => setForm({ ...form, maxKpis: Number(e.target.value) })}
                  className="mt-1 w-full accent-primary"
                />
              </div>
              <div>
                <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="ct-charts">
                  Category Charts ({form.maxCategoryCharts})
                </label>
                <input
                  id="ct-charts"
                  type="range"
                  min={1}
                  max={6}
                  value={form.maxCategoryCharts}
                  onChange={(e) => setForm({ ...form, maxCategoryCharts: Number(e.target.value) })}
                  className="mt-1 w-full accent-primary"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {[
                ['includeTrend', 'Monthly Trend Chart'],
                ['includeTable', 'Detailed Records Table'],
                ['includeQuality', 'Data Quality Panel'],
                ['currencyMeasures', 'Currency Formatting ($)'],
              ].map(([k, label]) => (
                <label key={k} className="flex cursor-pointer items-center gap-2 rounded-lg bg-surface-container-low px-3 py-2 text-body-sm text-on-surface">
                  <input
                    type="checkbox"
                    checked={Boolean(form[k as keyof FormState])}
                    onChange={(e) => setForm({ ...form, [k]: e.target.checked })}
                  />
                  {label}
                </label>
              ))}
            </div>

            <div>
              <div className="font-label-sm text-label-sm font-semibold text-on-surface">Chart Styles</div>
              <div className="mt-1 flex flex-wrap gap-2">
                {(['BAR', 'DONUT', 'HBAR'] as const).map((ct) => {
                  const on = form.chartTypes.includes(ct);
                  return (
                    <button
                      key={ct}
                      type="button"
                      onClick={() => toggleChartType(ct)}
                      className={cx(
                        'rounded-lg px-3 py-1.5 font-code-mono text-label-sm font-semibold',
                        on ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface-variant',
                      )}
                    >
                      {ct === 'BAR' ? 'Bar Chart' : ct === 'DONUT' ? 'Donut Share' : 'Horizontal Ranking'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2">
              <div>
                <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="ct-meas">
                  Priority Metric Keywords
                </label>
                <input
                  id="ct-meas"
                  value={form.preferredMeasuresText}
                  onChange={(e) => setForm({ ...form, preferredMeasuresText: e.target.value })}
                  placeholder="revenue, profit, qty"
                  className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-space-sm font-code-mono text-label-sm text-on-surface ring-1 ring-outline-variant/40"
                />
              </div>
              <div>
                <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="ct-dims">
                  Priority Category Keywords
                </label>
                <input
                  id="ct-dims"
                  value={form.preferredDimensionsText}
                  onChange={(e) => setForm({ ...form, preferredDimensionsText: e.target.value })}
                  placeholder="branch, product, region"
                  className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-space-sm font-code-mono text-label-sm text-on-surface ring-1 ring-outline-variant/40"
                />
              </div>
            </div>
          </div>

          {/* Live Visual Wireframe Preview */}
          <div className="flex flex-col gap-space-sm rounded-xl bg-surface-container-low p-space-md lg:col-span-5">
            <div className="flex items-center justify-between">
              <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-primary">Live Layout Preview</span>
              <span className="font-code-mono text-[11px] text-outline">12-column grid</span>
            </div>
            <div className="flex flex-col gap-2 rounded-lg bg-surface-container-lowest p-3 shadow-sm">
              {/* KPI row */}
              <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(4, form.maxKpis + 1)}, minmax(0, 1fr))` }}>
                {Array.from({ length: Math.min(4, form.maxKpis + 1) }).map((_, i) => (
                  <div key={i} className="rounded bg-primary-fixed/70 px-2 py-2 text-center font-code-mono text-[10px] font-semibold text-on-primary-fixed-variant">
                    {i === 0 ? 'Records' : `KPI ${i}`}
                  </div>
                ))}
              </div>
              {/* Trend */}
              {form.includeTrend && (
                <div className="rounded bg-secondary-fixed/60 px-2 py-4 text-center font-code-mono text-[10px] font-semibold text-on-secondary-fixed">
                  AREA · Monthly Trend Chart
                </div>
              )}
              {/* Category charts */}
              <div className="grid grid-cols-2 gap-1.5">
                {Array.from({ length: form.maxCategoryCharts }).map((_, i) => {
                  const ct = form.chartTypes[i % Math.max(1, form.chartTypes.length)] ?? 'BAR';
                  return (
                    <div key={i} className="rounded bg-tertiary-fixed/70 px-2 py-4 text-center font-code-mono text-[10px] font-semibold text-on-tertiary-fixed-variant">
                      {ct} · Category {i + 1}
                    </div>
                  );
                })}
              </div>
              {form.includeQuality && (
                <div className="rounded bg-surface-container px-2 py-2 text-center font-code-mono text-[10px] text-on-surface-variant">
                  QUALITY · Column Completeness &amp; Validity
                </div>
              )}
              {form.includeTable && (
                <div className="rounded bg-surface-container-high px-2 py-3 text-center font-code-mono text-[10px] text-on-surface-variant">
                  TABLE · Detailed Records
                </div>
              )}
            </div>
            <div className="mt-auto flex justify-end gap-space-sm pt-2">
              <button type="button" onClick={() => setBuilderOpen(false)} className="rounded-lg bg-surface-container px-space-md py-2 font-label-md text-label-md font-semibold text-on-surface">
                Cancel
              </button>
              <button
                type="button"
                disabled={form.name.trim().length < 2 || saveTpl.isPending}
                onClick={() => saveTpl.mutate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-space-lg py-2 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container disabled:opacity-50"
              >
                <Icon name="save" className="text-[18px]" />
                {saveTpl.isPending ? 'Saving…' : form.editingId ? 'Save Changes' : 'Save Custom Template'}
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* Apply Template to Dataset Modal */}
      <Modal open={Boolean(applyTpl)} onClose={() => setApplyTpl(null)} title={`Apply "${applyTpl?.name ?? ''}"`}>
        <div className="flex flex-col gap-space-md">
          <div>
            <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="apply-ds">
              Select Synced Dataset
            </label>
            <select
              id="apply-ds"
              value={selectedDsId}
              onChange={(e) => setSelectedDsId(e.target.value)}
              className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-space-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
            >
              <option value="">Choose a dataset…</option>
              {(readyDsQ.data?.items ?? []).map((ds) => (
                <option key={ds.id} value={ds.id}>
                  {ds.name} ({ds.rowCount.toLocaleString()} rows)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="apply-title">
              Dashboard Title (optional)
            </label>
            <input
              id="apply-title"
              value={dashTitle}
              onChange={(e) => setDashTitle(e.target.value)}
              placeholder="Defaults to Dataset — Template Name"
              className="mt-1 h-9 w-full rounded-lg bg-surface-container-low px-space-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
            />
          </div>
          <div className="flex justify-end gap-space-sm">
            <button type="button" onClick={() => setApplyTpl(null)} className="rounded-lg bg-surface-container px-space-md py-2 font-label-md text-label-md font-semibold text-on-surface">
              Cancel
            </button>
            <button
              type="button"
              disabled={!selectedDsId || applyMut.isPending}
              onClick={() => applyMut.mutate()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-space-lg py-2 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container disabled:opacity-50"
            >
              <Icon name="auto_awesome" className="text-[18px]" />
              {applyMut.isPending ? 'Creating…' : 'Create Dashboard'}
            </button>
          </div>
        </div>
      </Modal>
      {/* Quick Visual Template Preview Modal */}
      <Modal open={Boolean(previewTpl)} onClose={() => setPreviewTpl(null)} title={previewTpl?.name ?? 'Template Preview'} wide>
        {previewTpl && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-primary-fixed px-3 py-0.5 text-xs font-semibold text-on-primary-fixed-variant">{previewTpl.category}</span>
                <span className="font-code-mono text-xs text-outline">v{previewTpl.versions[0]?.version ?? 1}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const tpl = previewTpl;
                    setPreviewTpl(null);
                    openFromTemplate(tpl, Boolean(tpl.isCustom));
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-surface-container px-3.5 py-1.5 text-xs font-semibold text-on-surface hover:bg-surface-container-high"
                >
                  <Icon name={previewTpl.isCustom ? 'edit' : 'content_copy'} className="text-[15px]" />
                  {previewTpl.isCustom ? 'Edit' : 'Customize'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const tpl = previewTpl;
                    setPreviewTpl(null);
                    setApplyTpl(tpl);
                    setDashTitle('');
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-primary shadow-sm hover:bg-primary-container"
                >
                  Use Template <Icon name="arrow_forward" className="text-[15px]" />
                </button>
              </div>
            </div>
            <FullSampleDashboard category={previewTpl.category} />
          </div>
        )}
      </Modal>
    </UserShell>
  );
}

function TemplateCard({
  t,
  onPreview,
  onApply,
  onEdit,
  onCustomize,
  onDelete,
}: {
  t: TemplateItem;
  onPreview: () => void;
  onApply: () => void;
  onEdit?: () => void;
  onCustomize?: () => void;
  onDelete?: () => void;
}) {
  const g = t.versions[0]?.definition?.generic;
  const vis = sampleForTemplate(t.category);

  return (
    <article className="group flex flex-col justify-between gap-3 rounded-2xl border border-dashed border-outline-variant/40 bg-surface-container-lowest p-4 shadow-sm transition-all hover:border-primary hover:shadow-md">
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
              <span className="font-code-mono">v{t.versions[0]?.version ?? 1}</span>
            </div>
          </div>
        </div>
        {t.isCustom && <StatusPill status="READY" label="Custom" />}
      </div>

      {/* Clickable Live Sample-Data Mini Dashboard Preview */}
      <button type="button" onClick={onPreview} title="Click to preview full sample report" className="w-full text-left transition-transform group-hover:scale-[1.01]">
        <MiniSampleDashboard category={t.category} />
      </button>

      {/* Bottom Icon Bar */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-1.5 font-code-mono text-[11px] text-on-surface-variant">
          <span title="KPIs" className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5">
            <Icon name="speed" className="text-[13px] text-indigo-500" /> {g?.maxKpis ?? 3}
          </span>
          <span title="Charts" className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5">
            <Icon name="bar_chart" className="text-[13px] text-emerald-500" /> {g?.maxCategoryCharts ?? 2}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onPreview}
            title="Preview"
            aria-label={`Preview ${t.name}`}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-primary"
          >
            <Icon name="visibility" className="text-[17px]" />
          </button>
          {onEdit && (
            <button
              type="button"
              onClick={onEdit}
              title="Edit"
              aria-label={`Edit ${t.name}`}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-primary"
            >
              <Icon name="edit" className="text-[17px]" />
            </button>
          )}
          {onCustomize && (
            <button
              type="button"
              onClick={onCustomize}
              title="Customize copy"
              aria-label={`Customize ${t.name}`}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-primary"
            >
              <Icon name="content_copy" className="text-[16px]" />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              title="Delete"
              aria-label={`Delete ${t.name}`}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container-low text-error hover:bg-error-container/60"
            >
              <Icon name="delete" className="text-[17px]" />
            </button>
          )}
          <button
            type="button"
            onClick={onApply}
            className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-3.5 text-xs font-semibold text-on-primary shadow-sm hover:bg-primary-container"
          >
            Use <Icon name="arrow_forward" className="text-[14px]" />
          </button>
        </div>
      </div>
    </article>
  );
}
