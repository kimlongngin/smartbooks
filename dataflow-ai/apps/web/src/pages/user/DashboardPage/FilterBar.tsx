import { useState } from 'react';
import { Icon } from '@/components/ui';
import { cx, fmtDate, fmtInt } from '@/lib/format';
import type { DashboardFilterDef, DashboardFilters } from '@/components/dashboard';
import { Popover } from './Popover';
import { datePresets, presetMatching } from './filterParams';

const SELECT_CLS =
  'flex items-center gap-1 rounded-lg bg-surface-container py-1.5 pl-3 pr-2 font-body-sm text-body-sm font-medium text-on-surface hover:bg-surface-container-high focus:outline-none focus:ring-1 focus:ring-primary';

function MultiSelect({ def, options, value, onChange, loading }: { def: DashboardFilterDef; options: string[]; value: string[]; onChange: (v: string[]) => void; loading: boolean }) {
  const [q, setQ] = useState('');
  const shown = q ? options.filter((o) => o.toLowerCase().includes(q.toLowerCase())) : options;
  const summary = value.length === 0 ? `All ${def.label.toLowerCase().endsWith('s') ? def.label : `${def.label}s`}` : value.length === 1 ? value[0] : `${value.length} selected`;
  return (
    <Popover
      panelClassName="w-64"
      trigger={({ toggle, props, open }) => (
        <button type="button" onClick={toggle} {...props} className={cx(SELECT_CLS, value.length > 0 && 'ring-1 ring-primary/40')} aria-label={`${def.label} filter: ${summary}`}>
          <span className="max-w-[220px] truncate">
            {def.label}: {summary}
          </span>
          <Icon name={open ? 'expand_less' : 'expand_more'} className="text-body-sm text-outline" />
        </button>
      )}
    >
      {() => (
        <div className="flex flex-col gap-1">
          {options.length > 8 && (
            <label className="relative block px-1 pt-1">
              <span className="sr-only">Search {def.label}</span>
              <Icon name="search" className="absolute left-3 top-1/2 translate-y-[-30%] text-body-md text-outline" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${def.label.toLowerCase()}…`} className="h-8 w-full rounded-lg border-none bg-surface-container-low pl-8 pr-2 text-body-sm focus:outline-none focus:ring-1 focus:ring-primary" />
            </label>
          )}
          <div className="max-h-64 overflow-auto" role="group" aria-label={`${def.label} options`}>
            {loading && <p className="px-space-sm py-2 text-body-sm text-outline">Loading options…</p>}
            {!loading && shown.length === 0 && <p className="px-space-sm py-2 text-body-sm text-outline">No options</p>}
            {shown.map((o) => (
              <label key={o} className="flex cursor-pointer items-center gap-2 rounded-lg px-space-sm py-1.5 text-body-sm text-on-surface hover:bg-surface-container">
                <input type="checkbox" className="rounded text-primary focus:ring-primary" checked={value.includes(o)} onChange={(e) => onChange(e.target.checked ? [...value, o] : value.filter((x) => x !== o))} />
                <span className="truncate">{o}</span>
              </label>
            ))}
          </div>
          {value.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="m-1 rounded-lg px-space-sm py-1 text-left text-body-sm font-semibold text-primary hover:bg-surface-container">
              Clear {def.label}
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}

/** Header date selector (Stitch calendar button) with presets computed from the data's date bounds. */
export function DateRangeControl({ label, bounds, filters, onChange }: { label: string; bounds: { min: string | null; max: string | null } | undefined; filters: DashboardFilters; onChange: (from?: string, to?: string) => void }) {
  const presets = datePresets(bounds?.min ?? null, bounds?.max ?? null);
  const match = presetMatching(presets, filters.dateFrom, filters.dateTo);
  const text = match
    ? match.key === 'all' && bounds?.min
      ? `Full range (${fmtDate(bounds.min)} – ${fmtDate(bounds.max)})`
      : match.label
    : filters.dateFrom || filters.dateTo
      ? `${filters.dateFrom ? fmtDate(filters.dateFrom) : '…'} – ${filters.dateTo ? fmtDate(filters.dateTo) : '…'}`
      : 'All dates';
  const disabled = !bounds?.min;
  return (
    <Popover
      align="right"
      panelClassName="w-80 p-space-md"
      trigger={({ toggle, props }) => (
        <button type="button" onClick={toggle} {...props} disabled={disabled} title={disabled ? 'No valid dates in this dataset' : `${label} range`} className="flex items-center gap-space-sm rounded-lg bg-surface-container-lowest px-space-md py-2 text-body-sm text-on-surface shadow-sm ring-1 ring-inset ring-outline-variant/30 transition-colors hover:bg-surface-container-low disabled:opacity-50">
          <Icon name="calendar_month" className="text-body-md text-outline" />
          <span className="font-semibold">{text}</span>
          <Icon name="expand_more" className="text-body-sm text-outline" />
        </button>
      )}
    >
      {(close) => (
        <div className="flex flex-col gap-space-sm">
          <p className="font-label-md text-label-md uppercase tracking-wider text-outline">{label}</p>
          <div className="grid grid-cols-2 gap-1">
            {presets.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => {
                  onChange(p.from, p.to);
                  close();
                }}
                className={cx('rounded-lg px-space-sm py-1.5 text-left text-body-sm hover:bg-surface-container', match?.key === p.key ? 'bg-primary/10 font-semibold text-primary' : 'text-on-surface')}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-space-sm">
            <label className="flex flex-col gap-1 text-label-sm text-on-surface-variant">
              From
              <input type="date" min={bounds?.min ?? undefined} max={filters.dateTo ?? bounds?.max ?? undefined} value={filters.dateFrom ?? ''} onChange={(e) => onChange(e.target.value || undefined, filters.dateTo)} className="rounded-lg border-none bg-surface-container-low px-2 py-1.5 font-code-mono text-body-sm text-on-surface focus:ring-1 focus:ring-primary" />
            </label>
            <label className="flex flex-col gap-1 text-label-sm text-on-surface-variant">
              To
              <input type="date" min={filters.dateFrom ?? bounds?.min ?? undefined} max={bounds?.max ?? undefined} value={filters.dateTo ?? ''} onChange={(e) => onChange(filters.dateFrom, e.target.value || undefined)} className="rounded-lg border-none bg-surface-container-low px-2 py-1.5 font-code-mono text-body-sm text-on-surface focus:ring-1 focus:ring-primary" />
            </label>
          </div>
          <p className="font-code-mono text-label-sm text-outline">
            Data spans {fmtDate(bounds?.min)} – {fmtDate(bounds?.max)}
          </p>
        </div>
      )}
    </Popover>
  );
}

export function FilterBar({
  defs,
  dateDef,
  options,
  optionsLoading,
  filters,
  onChange,
  matched,
  total,
  updating,
}: {
  defs: DashboardFilterDef[];
  dateDef?: DashboardFilterDef;
  options: Record<string, string[]>;
  optionsLoading: boolean;
  filters: DashboardFilters;
  onChange: (f: DashboardFilters) => void;
  matched: number | null;
  total: number | null;
  updating: boolean;
}) {
  const cats = filters.categories ?? {};
  const setField = (field: string, v: string[]) => onChange({ ...filters, categories: { ...cats, [field]: v } });
  const hasAny = !!filters.dateFrom || !!filters.dateTo || Object.values(cats).some((v) => v.length);
  const chips: { key: string; label: string; onRemove: () => void }[] = [];
  if (dateDef && (filters.dateFrom || filters.dateTo))
    chips.push({ key: 'date', label: `${dateDef.label}: ${filters.dateFrom ? fmtDate(filters.dateFrom) : '…'} – ${filters.dateTo ? fmtDate(filters.dateTo) : '…'}`, onRemove: () => onChange({ ...filters, dateFrom: undefined, dateTo: undefined }) });
  for (const d of defs) for (const v of cats[d.field] ?? []) chips.push({ key: `${d.field}:${v}`, label: `${d.label}: ${v}`, onRemove: () => setField(d.field, (cats[d.field] ?? []).filter((x) => x !== v)) });

  return (
    <div className="flex flex-wrap items-center justify-between gap-space-md rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex flex-wrap items-center gap-space-sm">
        <span className="flex items-center gap-1 font-label-md text-label-md uppercase tracking-wider text-outline">
          <Icon name="filter_alt" className="text-body-sm" /> Filters:
        </span>
        {defs.length === 0 && <span className="font-body-sm text-body-sm text-outline">No category filters configured</span>}
        {defs.map((d) => (
          <MultiSelect key={d.field} def={d} options={options[d.field] ?? []} loading={optionsLoading} value={cats[d.field] ?? []} onChange={(v) => setField(d.field, v)} />
        ))}
        {chips.map((c) => (
          <span key={c.key} className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 font-body-sm text-body-sm text-primary">
            {c.label}
            <button type="button" onClick={c.onRemove} className="inline-flex rounded-full hover:opacity-75 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary" aria-label={`Remove filter ${c.label}`}>
              <Icon name="cancel" className="text-label-sm" />
            </button>
          </span>
        ))}
      </div>
      <div className="flex items-center gap-space-sm">
        {updating && <Icon name="progress_activity" className="animate-spin text-[16px] text-primary" label="Updating" />}
        <button type="button" disabled={!hasAny} onClick={() => onChange({})} className="flex items-center gap-1 font-body-sm text-body-sm text-outline transition-colors hover:text-error disabled:opacity-40 disabled:hover:text-outline">
          <Icon name="restart_alt" className="text-body-sm" /> Reset Filters
        </button>
        <span className="font-code-mono text-label-sm text-outline-variant">|</span>
        <span className="font-code-mono text-label-sm text-outline">{matched === null || total === null ? '— match' : `${fmtInt(matched)} of ${fmtInt(total)} match`}</span>
      </div>
    </div>
  );
}
