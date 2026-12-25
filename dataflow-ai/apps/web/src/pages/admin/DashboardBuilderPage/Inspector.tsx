import { useId, useState, type ReactNode } from 'react';
import { cx } from '@/lib/format';
import { Icon, NotAvailableNote, UnavailableButton } from '@/components/ui';
import {
  type ApiDashboard,
  type BuilderFields,
  type DraftFilter,
  type DraftWidget,
  type FilterType,
  type MetricFormat,
  type SortMode,
  type WidgetType,
  TYPE_META,
  kindFor,
  metricFormat,
  newUid,
  queryForType,
} from './types';

const labelCls = 'mb-1 block font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant';
const inputCls =
  'w-full rounded-lg bg-surface-container-low px-2 py-1.5 font-body-sm text-body-sm text-on-surface shadow-sm focus:outline-none focus:ring-2 focus:ring-primary disabled:opacity-60';

function Field({ label, children, hint }: { label: string; children: (id: string) => ReactNode; hint?: ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={labelCls}>
        {label}
      </label>
      {children(id)}
      {hint && <p className="mt-1 font-label-sm text-[11px] text-on-surface-variant">{hint}</p>}
    </div>
  );
}

export function WidgetInspector({
  widget,
  fields,
  dashboard,
  onChange,
  onRemove,
  onRefresh,
}: {
  widget: DraftWidget;
  fields: BuilderFields;
  dashboard: ApiDashboard;
  onChange: (patch: Partial<DraftWidget>) => void;
  onRemove: () => void;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<'binding' | 'appearance' | 'permissions'>('binding');
  const q = widget.query;
  const kind = q.kind;
  const setQuery = (patch: Partial<DraftWidget['query']>) => onChange({ query: { ...q, ...patch } });

  const changeType = (type: WidgetType) => {
    const query = queryForType(type, q, fields);
    const config = { ...widget.config };
    if (type === 'KPI') {
      config.metric = query.metrics[0];
      config.format = (config.format as string | undefined) ?? metricFormat(fields, query.metrics[0]);
    }
    if (type === 'TABLE' && !Array.isArray(config.columns)) config.columns = (dashboard.layout?.columns ?? []).map((c) => c.name);
    const size = type === 'KPI' ? { h: Math.min(widget.layout.h, 3) } : {};
    onChange({ type, query, config, layout: { ...widget.layout, ...size } });
  };

  const toggleMetric = (key: string) => {
    const has = q.metrics.includes(key);
    if (has && q.metrics.length === 1) return;
    if (!has && q.metrics.length >= 4) return;
    setQuery({ metrics: has ? q.metrics.filter((m) => m !== key) : [...q.metrics, key] });
  };

  const tabs: { id: typeof tab; label: string }[] = [
    { id: 'binding', label: 'Data Binding' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'permissions', label: 'Permissions' },
  ];

  return (
    <>
      <div className="bg-surface-container-lowest p-space-md">
        <div className="flex items-center justify-between">
          <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-outline">Widget Inspector</span>
          <span className="rounded bg-primary-fixed px-2 py-0.5 font-code-mono text-[10px] font-semibold text-on-primary-fixed">Active Selection</span>
        </div>
        <div className="mt-1 flex items-center gap-2">
          <Icon name={TYPE_META[widget.type].icon} className="text-[18px] text-primary" />
          <span className="truncate font-headline-sm text-[15px] font-semibold text-on-surface">{widget.title || 'Untitled widget'}</span>
        </div>
        <span className="font-code-mono text-[11px] text-on-surface-variant">ID: {widget.key}</span>
      </div>
      <div className="flex bg-surface-container-low p-1" role="tablist" aria-label="Inspector sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cx(
              'flex-1 truncate rounded px-1 py-1.5 text-center font-label-sm text-label-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              tab === t.id ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'font-medium text-on-surface-variant hover:text-on-surface',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 space-y-space-md overflow-y-auto p-space-md">
        {tab === 'binding' && (
          <div className="space-y-space-sm">
            <div>
              <span className={labelCls}>Target Dataset</span>
              <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-container-low p-2 font-body-sm text-body-sm text-on-surface shadow-sm">
                <div className="flex items-center gap-1.5 truncate">
                  <Icon name="database" className="text-[16px] text-secondary" />
                  <span className="truncate font-code-mono text-[12px]">{fields.sourceKind === 'sales_3nf' ? 'sales.v_sale_detail' : 'ds.dataset_rows'}</span>
                </div>
                <span className="shrink-0 font-code-mono text-[10px] text-outline" title="A dashboard is bound to a single dataset; widgets cannot switch datasets.">
                  locked
                </span>
              </div>
            </div>
            <Field label="Widget Type" hint={`Query kind: ${kindFor(widget.type)}`}>
              {(id) => (
                <select id={id} className={inputCls} value={widget.type} onChange={(e) => changeType(e.target.value as WidgetType)}>
                  {(Object.keys(TYPE_META) as WidgetType[]).map((t) => (
                    <option key={t} value={t}>
                      {TYPE_META[t].label} ({t})
                    </option>
                  ))}
                </select>
              )}
            </Field>

            {kind === 'series' && (
              <Field label="Dimension / Category (Slices)" hint="Grouping field for the x-axis or slices">
                {(id) => (
                  <select id={id} className={inputCls} value={q.dimension ?? ''} onChange={(e) => setQuery({ dimension: e.target.value || undefined })}>
                    <option value="">Select a dimension…</option>
                    {fields.dimensions.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.label} ({d.key})
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}

            {kind === 'kpi' && (
              <Field label="Metric / Value">
                {(id) => (
                  <select
                    id={id}
                    className={inputCls}
                    value={q.metrics[0] ?? ''}
                    onChange={(e) => {
                      const m = e.target.value;
                      onChange({ query: { ...q, metrics: m ? [m] : [] }, config: { ...widget.config, metric: m, format: metricFormat(fields, m) } });
                    }}
                  >
                    <option value="">Select a metric…</option>
                    {fields.metrics.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}

            {kind === 'series' && (
              <fieldset>
                <legend className={labelCls}>Metrics / Values ({q.metrics.length}/4)</legend>
                <div className="max-h-56 space-y-0.5 overflow-y-auto rounded-lg bg-surface-container-low p-1.5 shadow-sm">
                  {fields.metrics.map((m) => {
                    const checked = q.metrics.includes(m.key);
                    const disabled = (!checked && q.metrics.length >= 4) || (checked && q.metrics.length === 1);
                    return (
                      <label key={m.key} className={cx('flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 font-body-sm text-body-sm hover:bg-surface-container', disabled && !checked && 'opacity-50')}>
                        <span className="flex items-center gap-1.5">
                          <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggleMetric(m.key)} className="accent-primary" />
                          <span className="text-on-surface">{m.label}</span>
                        </span>
                        <span className="font-code-mono text-[10px] text-secondary">{m.format}</span>
                      </label>
                    );
                  })}
                </div>
                {widget.type === 'DONUT' && q.metrics.length > 1 && <p className="mt-1 font-label-sm text-[11px] text-on-surface-variant">Donut charts render the first metric only.</p>}
              </fieldset>
            )}

            {kind === 'series' && (
              <div className="grid grid-cols-2 gap-space-sm">
                <Field label="Category Limit">
                  {(id) => (
                    <input
                      id={id}
                      type="number"
                      min={1}
                      max={500}
                      placeholder="No limit"
                      className={inputCls}
                      value={q.limit ?? ''}
                      onChange={(e) => {
                        const n = parseInt(e.target.value, 10);
                        setQuery({ limit: Number.isFinite(n) ? Math.min(500, Math.max(1, n)) : undefined });
                      }}
                    />
                  )}
                </Field>
                <Field label="Sort">
                  {(id) => (
                    <select id={id} className={inputCls} value={q.sort ?? ''} onChange={(e) => setQuery({ sort: (e.target.value || undefined) as SortMode | undefined })}>
                      <option value="">Default</option>
                      <option value="metric_desc">Metric ↓</option>
                      <option value="dimension_asc">Dimension ↑</option>
                    </select>
                  )}
                </Field>
              </div>
            )}

            {kind === 'records' && (
              <fieldset>
                <legend className={labelCls}>Visible Columns</legend>
                <div className="max-h-56 space-y-0.5 overflow-y-auto rounded-lg bg-surface-container-low p-1.5 shadow-sm">
                  {(dashboard.layout?.columns ?? []).map((c) => {
                    const cols = (widget.config.columns as string[] | undefined) ?? [];
                    const checked = cols.includes(c.name);
                    return (
                      <label key={c.name} className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 font-body-sm text-body-sm hover:bg-surface-container">
                        <input
                          type="checkbox"
                          className="accent-primary"
                          checked={checked}
                          onChange={() => onChange({ config: { ...widget.config, columns: checked ? cols.filter((x) => x !== c.name) : [...cols, c.name] } })}
                        />
                        <span className="text-on-surface">{c.label}</span>
                        <span className="ml-auto font-code-mono text-[10px] text-outline">{c.type}</span>
                      </label>
                    );
                  })}
                </div>
                <p className="mt-1 font-label-sm text-[11px] text-on-surface-variant">Table widgets page through dataset records; no metric binding is needed.</p>
              </fieldset>
            )}
            {kind === 'quality' && <p className="rounded-lg bg-surface-container-low p-2 font-body-sm text-body-sm text-on-surface-variant">Quality widgets read profiling metadata (completeness, validity, distinct counts) for every dataset column. No field mapping required.</p>}

            <div>
              <span className={labelCls}>Interactive Linkage</span>
              <div className="space-y-1">
                {dashboard.filters.length === 0 && <p className="font-body-sm text-body-sm text-on-surface-variant">No saved dashboard filters.</p>}
                {dashboard.filters.map((f) => (
                  <div key={f.id} className="flex items-center justify-between rounded bg-surface-container-low px-2 py-1.5 font-body-sm text-body-sm text-on-surface shadow-sm">
                    <div className="flex items-center gap-1.5">
                      <Icon name="check_circle" className="text-[15px] text-secondary" />
                      <span className="text-[12px]">
                        {f.label} [{f.filterType === 'DATE_RANGE' ? 'date range' : 'multi-select'}]
                      </span>
                    </div>
                    <span className="font-code-mono text-[10px] text-outline">Linked</span>
                  </div>
                ))}
              </div>
              <p className="mt-1 font-label-sm text-[11px] text-on-surface-variant">All saved dashboard filters apply to every widget.</p>
            </div>
          </div>
        )}

        {tab === 'appearance' && (
          <div className="space-y-space-sm">
            <Field label="Title">
              {(id) => <input id={id} className={inputCls} value={widget.title} maxLength={120} onChange={(e) => onChange({ title: e.target.value })} aria-invalid={!widget.title.trim()} />}
            </Field>
            {!widget.title.trim() && <p className="font-label-sm text-[11px] text-error">A title is required.</p>}
            {widget.type !== 'KPI' && (
              <Field label="Subtitle">
                {(id) => (
                  <input id={id} className={inputCls} value={(widget.config.subtitle as string | undefined) ?? ''} maxLength={200} onChange={(e) => onChange({ config: { ...widget.config, subtitle: e.target.value || undefined } })} />
                )}
              </Field>
            )}
            {widget.type === 'KPI' && (
              <Field label="Value Format">
                {(id) => (
                  <select id={id} className={inputCls} value={(widget.config.format as string | undefined) ?? metricFormat(fields, q.metrics[0])} onChange={(e) => onChange({ config: { ...widget.config, format: e.target.value as MetricFormat } })}>
                    <option value="currency">Currency ($ USD)</option>
                    <option value="percent">Percent</option>
                    <option value="integer">Integer</option>
                    <option value="number">Number (2 decimals)</option>
                  </select>
                )}
              </Field>
            )}
            <fieldset>
              <legend className={labelCls}>Grid Placement (12 columns)</legend>
              <div className="grid grid-cols-4 gap-1.5">
                {(['x', 'y', 'w', 'h'] as const).map((k) => (
                  <label key={k} className="flex flex-col gap-0.5 font-code-mono text-[10px] text-on-surface-variant">
                    {k === 'x' ? 'col' : k === 'y' ? 'row' : k === 'w' ? 'width' : 'height'}
                    <input
                      type="number"
                      className={inputCls}
                      min={k === 'w' || k === 'h' ? 1 : 0}
                      max={k === 'x' ? 11 : k === 'w' ? 12 : k === 'h' ? 20 : 500}
                      value={widget.layout[k]}
                      onChange={(e) => {
                        const n = parseInt(e.target.value, 10);
                        if (!Number.isFinite(n)) return;
                        const l = { ...widget.layout, [k]: n };
                        l.w = Math.min(12, Math.max(1, l.w));
                        l.h = Math.min(20, Math.max(1, l.h));
                        l.x = Math.min(12 - l.w, Math.max(0, l.x));
                        l.y = Math.min(500, Math.max(0, l.y));
                        onChange({ layout: l });
                      }}
                    />
                  </label>
                ))}
              </div>
              <p className="mt-1 font-label-sm text-[11px] text-on-surface-variant">Keyboard alternative to dragging/resizing on the canvas.</p>
            </fieldset>
            <div className="flex flex-wrap items-center gap-2">
              <UnavailableButton icon="palette" reason="Widgets use the DataFlow design-system palette; per-widget color themes are not supported.">
                Color Harmonization
              </UnavailableButton>
            </div>
          </div>
        )}

        {tab === 'permissions' && (
          <div className="space-y-space-sm">
            <NotAvailableNote>Widget-level role permissions are not supported. Access is granted per dashboard (owner + shared users); everyone who can open the dashboard sees all its widgets.</NotAvailableNote>
            <div className="flex flex-wrap gap-1.5">
              <span className="flex items-center gap-1 rounded bg-secondary-fixed px-2 py-1 font-label-sm text-label-sm font-semibold text-on-secondary-fixed">
                <Icon name="check" className="text-[13px]" /> Owner: {dashboard.owner?.name ?? '—'}
              </span>
              <span className="flex items-center gap-1 rounded bg-secondary-fixed px-2 py-1 font-label-sm text-label-sm font-semibold text-on-secondary-fixed">
                <Icon name="check" className="text-[13px]" /> Administrators
              </span>
            </div>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-2 bg-surface-container-low p-space-md">
        <button
          type="button"
          onClick={onRefresh}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary-container px-3 py-2 font-label-md text-label-md font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        >
          <Icon name="sync" className="text-[16px]" />
          Re-run Live Preview
        </button>
        <button type="button" onClick={onRemove} className="w-full rounded py-1 text-center font-label-sm text-label-sm text-error hover:underline focus-visible:ring-2 focus-visible:ring-error">
          Remove Widget from Canvas
        </button>
      </div>
    </>
  );
}

/** Inspector content when no widget is selected: dashboard meta + filters configuration. */
export function DashboardSettings({
  title,
  description,
  filters,
  fields,
  dashboard,
  onTitle,
  onDescription,
  onFilters,
}: {
  title: string;
  description: string;
  filters: DraftFilter[];
  fields: BuilderFields;
  dashboard: ApiDashboard;
  onTitle: (v: string) => void;
  onDescription: (v: string) => void;
  onFilters: (f: DraftFilter[]) => void;
}) {
  const dateFields = dateFieldOptions(dashboard, fields);
  const usedMulti = new Set(filters.filter((f) => f.filterType === 'MULTI_SELECT').map((f) => f.field));
  const labelFor = (field: string) => fields.dimensions.find((d) => d.key === field)?.label ?? dashboard.layout?.columns?.find((c) => c.name === field)?.label ?? field;
  const update = (uid: string, patch: Partial<DraftFilter>) => onFilters(filters.map((f) => (f.uid === uid ? { ...f, ...patch } : f)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= filters.length) return;
    const next = [...filters];
    [next[i], next[j]] = [next[j], next[i]];
    onFilters(next);
  };
  const add = (filterType: FilterType) => {
    const field = filterType === 'DATE_RANGE' ? dateFields[0]?.key : fields.filterFields.find((f) => !usedMulti.has(f));
    if (!field) return;
    onFilters([...filters, { uid: newUid(), field, label: filterType === 'DATE_RANGE' ? dateFields[0].label : labelFor(field), filterType }]);
  };
  return (
    <>
      <div className="bg-surface-container-lowest p-space-md">
        <div className="flex items-center justify-between">
          <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-outline">Dashboard Settings</span>
          <span className="rounded bg-surface-container px-2 py-0.5 font-code-mono text-[10px] font-semibold text-on-surface-variant">No widget selected</span>
        </div>
        <p className="mt-1 font-body-sm text-body-sm text-on-surface-variant">Select a widget on the canvas to edit its data binding, or configure the dashboard below.</p>
      </div>
      <div className="min-h-0 flex-1 space-y-space-md overflow-y-auto p-space-md">
        <Field label="Dashboard Title">
          {(id) => <input id={id} className={inputCls} value={title} maxLength={200} onChange={(e) => onTitle(e.target.value)} aria-invalid={!title.trim()} />}
        </Field>
        <Field label="Description">
          {(id) => <textarea id={id} rows={3} className={inputCls} value={description} maxLength={1000} onChange={(e) => onDescription(e.target.value)} />}
        </Field>
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className={cx(labelCls, 'mb-0')}>Dashboard Filters ({filters.length}/10)</span>
          </div>
          <div className="space-y-1.5">
            {filters.length === 0 && <p className="rounded-lg bg-surface-container-low p-2 font-body-sm text-body-sm text-on-surface-variant">No filters configured. End users will see unfiltered data.</p>}
            {filters.map((f, i) => {
              const options = f.filterType === 'DATE_RANGE' ? dateFields : fields.filterFields.map((k) => ({ key: k, label: labelFor(k) }));
              const invalid = f.filterType === 'MULTI_SELECT' && !fields.filterFields.includes(f.field);
              return (
                <div key={f.uid} className={cx('space-y-1.5 rounded-lg bg-surface-container-low p-2 shadow-sm', invalid && 'ring-1 ring-error')}>
                  <div className="flex items-center justify-between gap-1">
                    <span className="flex items-center gap-1 font-label-sm text-label-sm font-semibold text-on-surface">
                      <Icon name={f.filterType === 'DATE_RANGE' ? 'date_range' : 'filter_list'} className="text-[15px] text-primary" />
                      {f.filterType === 'DATE_RANGE' ? 'Date range' : 'Multi-select'}
                    </span>
                    <span className="flex items-center">
                      <IconBtn icon="arrow_upward" label={`Move ${f.label} up`} onClick={() => move(i, -1)} disabled={i === 0} />
                      <IconBtn icon="arrow_downward" label={`Move ${f.label} down`} onClick={() => move(i, 1)} disabled={i === filters.length - 1} />
                      <IconBtn icon="delete" label={`Remove filter ${f.label}`} onClick={() => onFilters(filters.filter((x) => x.uid !== f.uid))} danger />
                    </span>
                  </div>
                  <label className="block font-label-sm text-[11px] text-on-surface-variant">
                    Field
                    <select className={inputCls} value={f.field} onChange={(e) => update(f.uid, { field: e.target.value, label: f.label === labelFor(f.field) ? labelFor(e.target.value) : f.label })}>
                      {!options.some((o) => o.key === f.field) && <option value={f.field}>{f.field} (not available)</option>}
                      {options.map((o) => (
                        <option key={o.key} value={o.key} disabled={f.filterType === 'MULTI_SELECT' && o.key !== f.field && usedMulti.has(o.key)}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block font-label-sm text-[11px] text-on-surface-variant">
                    Label
                    <input className={inputCls} value={f.label} maxLength={80} onChange={(e) => update(f.uid, { label: e.target.value })} />
                  </label>
                  {invalid && <p className="font-label-sm text-[11px] text-error">This field is not filterable for this dataset.</p>}
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => add('DATE_RANGE')}
              disabled={!dateFields.length || filters.length >= 10 || filters.some((f) => f.filterType === 'DATE_RANGE')}
              title={!dateFields.length ? 'This dataset has no date column' : filters.some((f) => f.filterType === 'DATE_RANGE') ? 'A date range filter already exists' : undefined}
              className="flex items-center gap-1 rounded-lg bg-surface-container-lowest px-2.5 py-1.5 font-label-sm text-label-sm font-semibold text-primary shadow-sm ring-1 ring-inset ring-outline-variant/40 hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Icon name="date_range" className="text-[15px]" /> Add date range
            </button>
            <button
              type="button"
              onClick={() => add('MULTI_SELECT')}
              disabled={filters.length >= 10 || fields.filterFields.every((f) => usedMulti.has(f))}
              title={fields.filterFields.length === 0 ? 'This dataset has no filterable dimension columns' : undefined}
              className="flex items-center gap-1 rounded-lg bg-surface-container-lowest px-2.5 py-1.5 font-label-sm text-label-sm font-semibold text-primary shadow-sm ring-1 ring-inset ring-outline-variant/40 hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Icon name="filter_list" className="text-[15px]" /> Add multi-select
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

function IconBtn({ icon, label, onClick, disabled, danger }: { icon: string; label: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={cx('rounded p-0.5 text-on-surface-variant hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-30', danger ? 'hover:text-error' : 'hover:text-primary')}
    >
      <Icon name={icon} className="text-[15px]" />
    </button>
  );
}

export function dateFieldOptions(dashboard: ApiDashboard, fields: BuilderFields) {
  if (fields.sourceKind === 'sales_3nf') return [{ key: 'invoice_date', label: 'Invoice Date' }];
  const cols = dashboard.layout?.columns ?? [];
  const primary = dashboard.layout?.dateColumn;
  // The query engine applies date ranges to the dataset's primary date column.
  return cols.filter((c) => c.type === 'date' && (!primary || c.name === primary)).map((c) => ({ key: c.name, label: c.label }));
}
