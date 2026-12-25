import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminShell } from '@/components/shells';
import { Icon, Button, UnavailableButton, StatusPill, ErrorState, EmptyState, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtInt, fmtDateTime, relativeTime } from '@/lib/format';
import { toast } from '@/stores';
import { ChangeChips, QueryDiff, QueryTree, SamplePreview, SqlBlock, clientBrokenRefs, normalizeQuery, querySig, type Fields, type SqlPreview, type WidgetQuery } from './WidgetPatchPage/parts';

interface ListItem {
  id: string;
  key: string;
  title: string;
  type: string;
  dashboardId: string;
  dashboard: string;
  dataset?: string | null;
  status: 'VALID' | 'BROKEN';
  brokenRefs: string[];
}
interface HistoryItem {
  id: string;
  title: string;
  status: string;
  payload: { before?: WidgetQuery; after?: WidgetQuery } | null;
  reviewNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
}
interface Detail {
  widget: {
    id: string;
    key: string;
    type: string;
    title: string;
    layout: { x: number; y: number; w: number; h: number } | null;
    binding: { sourceObject: string | null; status: string; validationError: string | null; lastValidatedAt: string | null } | null;
  };
  dashboard: { id: string; title: string };
  binding: { sourceKind: 'sales_3nf' | 'generic'; query: WidgetQuery };
  brokenRefs: string[];
  sqlPreview: SqlPreview;
  fields: Fields;
  history: HistoryItem[];
}
interface ValidateResult {
  valid: boolean;
  brokenRefs: string[];
  error: string | null;
  sqlPreview: SqlPreview;
  sample: unknown;
  environment: string;
}

const TYPE_ICON: Record<string, string> = { KPI: 'pin', BAR: 'bar_chart', HBAR: 'align_horizontal_left', AREA: 'area_chart', LINE: 'show_chart', DONUT: 'donut_large', PIE: 'pie_chart', TABLE: 'table_rows', QUALITY: 'fact_check' };
const AI_REASON = 'No AI provider is configured. Remap widgets manually with the mapping editor; every patch is validated against the field catalog before it can be applied.';

function downloadJson(filename: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function WidgetPatchPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const list = useQuery({ queryKey: ['admin', 'widget-patches'], queryFn: () => api<{ items: ListItem[]; summary: { total: number; broken: number } }>('/admin/widget-patches') });
  const detail = useQuery({ queryKey: ['admin', 'widget-patches', id], queryFn: () => api<Detail>(`/admin/widget-patches/${id}`), enabled: !!id });

  // Auto-select the first broken widget when landing on the list route
  useEffect(() => {
    if (!id && list.data) {
      const firstBroken = list.data.items.find((i) => i.status === 'BROKEN');
      if (firstBroken) navigate(`/admin/widget-patches/${firstBroken.id}`, { replace: true });
    }
  }, [id, list.data, navigate]);

  // ── list filters ──
  const [filter, setFilter] = useState<'all' | 'broken' | 'valid'>('all');
  const [search, setSearch] = useState('');
  const items = list.data?.items ?? [];
  const brokenItems = items.filter((i) => i.status === 'BROKEN');
  const shown = items.filter((i) => (filter === 'all' || (filter === 'broken' ? i.status === 'BROKEN' : i.status === 'VALID')) && (!search.trim() || `${i.title} ${i.key} ${i.dashboard} ${i.dataset ?? ''}`.toLowerCase().includes(search.trim().toLowerCase())));
  const dashboardsTotal = new Set(items.map((i) => i.dashboardId)).size;
  const dashboardsBroken = new Set(brokenItems.map((i) => i.dashboardId)).size;

  // ── proposed mapping state ──
  const d = detail.data;
  const current = useMemo(() => (d ? normalizeQuery(d.binding.query) : null), [d]);
  const [proposed, setProposed] = useState<WidgetQuery | null>(null);
  const currentSig = current ? querySig(current) : '';
  useEffect(() => {
    setProposed(current ? normalizeQuery(current) : null);
    setValidation(null);
    setConfirm(false);
    setNote('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, currentSig]);

  const [validation, setValidation] = useState<{ sig: string; result: ValidateResult } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'side' | 'unified' | 'tree'>('side');

  const proposedSig = proposed ? querySig(proposed) : '';
  const changed = !!proposed && proposedSig !== currentSig;
  const freshValidation = validation && validation.sig === proposedSig ? validation.result : null;
  const proposedBroken = freshValidation ? freshValidation.brokenRefs : proposed ? clientBrokenRefs(proposed, d?.fields) : [];

  const validate = useMutation({
    mutationFn: (q: WidgetQuery) => api<ValidateResult>(`/admin/widget-patches/${id}/validate`, { method: 'POST', body: { query: normalizeQuery(q) } }),
    onSuccess: (r, q) => {
      setValidation({ sig: querySig(q), result: r });
      if (r.valid) toast.success('Validation passed on the restricted read-only role');
      else toast.error(r.brokenRefs.length ? `Still broken: ${r.brokenRefs.join(', ')}` : r.error ?? 'Validation failed');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const apply = useMutation({
    mutationFn: () => api<{ ok: boolean; note: string }>(`/admin/widget-patches/${id}/apply`, { method: 'POST', body: { query: normalizeQuery(proposed!), note: note.trim(), confirm: true } }),
    onSuccess: (r) => {
      toast.success(r.note);
      qc.invalidateQueries({ queryKey: ['admin', 'widget-patches'] });
      qc.invalidateQueries({ queryKey: ['admin', 'catalog'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const canApply = !!freshValidation?.valid && changed && confirm && note.trim().length >= 3 && !apply.isPending;
  const applyBlocker = !changed
    ? 'Change the mapping first — the proposed query is identical to the current binding.'
    : !freshValidation
      ? 'Validate the exact proposed mapping before applying.'
      : !freshValidation.valid
        ? 'The last validation failed — fix the mapping and validate again.'
        : !confirm
          ? 'Tick the confirmation checkbox.'
          : note.trim().length < 3
            ? 'Add a review note (at least 3 characters).'
            : null;

  const setQ = (patch: Partial<WidgetQuery>) => setProposed((p) => (p ? { ...p, ...patch } : p));
  const validationLabel = !id ? 'No widget selected' : validate.isPending ? 'Validating…' : freshValidation ? (freshValidation.valid ? 'Passed' : 'Failed') : 'Not validated';

  const proposedStatus = freshValidation ? (
    <span className={cx('rounded px-space-xs py-0.5 font-label-sm text-label-sm font-bold', freshValidation.valid ? 'bg-secondary-container text-on-secondary-container' : 'bg-error-container text-on-error-container')}>{freshValidation.valid ? 'VALIDATED' : 'VALIDATION FAILED'}</span>
  ) : (
    <span className="rounded bg-surface-container-highest/20 px-space-xs py-0.5 font-label-sm text-label-sm font-bold text-outline-variant">NOT VALIDATED</span>
  );

  return (
    <AdminShell section="Widget Mapping Inspector">
      <div className="flex w-full flex-col">
        {/* Top Breadcrumb & Status Ribbon */}
        <section className="w-full bg-surface-container-low px-space-xl py-space-md shadow-sm">
          <div className="mx-auto flex max-w-[1720px] flex-col justify-between gap-space-md xl:flex-row xl:items-center">
            <div className="flex min-w-0 flex-col gap-space-xs">
              <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-space-xs font-body-sm text-body-sm text-on-surface-variant">
                <Link to="/admin/overview" className="transition-colors hover:text-primary">
                  Admin Portal
                </Link>
                <span className="font-code-mono text-code-mono text-outline-variant">/</span>
                <Link to="/admin/widget-patches" className="transition-colors hover:text-primary">
                  Widget Mapping Inspector
                </Link>
                {d && (
                  <>
                    <span className="font-code-mono text-code-mono text-outline-variant">/</span>
                    <Link to={`/admin/dashboard-builder/${d.dashboard.id}`} className="truncate font-semibold text-on-surface hover:text-primary">
                      {d.dashboard.title}
                    </Link>
                    <span className="rounded bg-surface-container px-space-xs py-0.5 font-code-mono text-code-mono font-medium text-on-surface">{d.widget.key}</span>
                  </>
                )}
              </nav>
              <div className="flex flex-wrap items-center gap-space-sm pt-space-xs">
                <h1 className="font-headline-lg text-headline-lg tracking-tight text-on-surface">Widget Mapping &amp; Query Patch Inspector</h1>
                {list.data &&
                  (list.data.summary.broken ? (
                    <span className="flex items-center gap-1 rounded-full bg-error-container px-space-sm py-0.5 font-label-sm text-label-sm font-semibold text-on-error-container">
                      <Icon name="error" className="text-[14px]" />
                      {list.data.summary.broken} WIDGET{list.data.summary.broken === 1 ? '' : 'S'} BROKEN
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 rounded-full bg-secondary-fixed px-space-sm py-0.5 font-label-sm text-label-sm font-semibold text-on-secondary-fixed">
                      <Icon name="check_circle" className="text-[14px]" />
                      ALL {list.data.summary.total} BINDINGS VALID
                    </span>
                  ))}
                {d?.widget.binding?.sourceObject && <span className="rounded-full bg-surface-container-highest px-space-sm py-0.5 font-code-mono text-code-mono text-on-surface-variant">Source: {d.widget.binding.sourceObject}</span>}
                <span className="flex items-center gap-1 rounded-full bg-surface-container px-space-sm py-0.5 font-label-sm text-label-sm font-semibold text-on-surface-variant">
                  <Icon name="rule" className="text-[14px]" />
                  Rule-based validation (field catalog)
                </span>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-space-sm">
              <Link to="/admin/catalog" className="flex h-9 items-center gap-space-xs rounded-lg bg-surface-container-lowest px-space-md font-body-sm text-body-sm font-medium text-on-surface shadow-sm transition-colors hover:bg-surface-container">
                <Icon name="account_tree" className="text-[18px]" />
                <span>Back to Lineage</span>
              </Link>
              <Link to="/admin/schema-migrations" className="flex h-9 items-center gap-space-xs rounded-lg bg-surface-container-lowest px-space-md font-body-sm text-body-sm font-medium text-on-surface shadow-sm transition-colors hover:bg-surface-container">
                <Icon name="visibility" className="text-[18px]" />
                <span>Schema Impact Simulation</span>
              </Link>
              <button
                type="button"
                disabled={!d || !proposed}
                onClick={() => d && proposed && downloadJson(`widget-${d.widget.key}-query-diff.json`, { widgetId: d.widget.id, dashboardId: d.dashboard.id, sourceKind: d.binding.sourceKind, current, proposed: normalizeQuery(proposed), exportedAt: new Date().toISOString() })}
                className="flex h-9 items-center gap-space-xs rounded-lg bg-surface-container-highest px-space-md font-body-sm text-body-sm font-semibold text-primary shadow-sm transition-colors hover:bg-primary-fixed disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Icon name="data_object" className="text-[18px]" />
                <span>Export Query Diff</span>
              </button>
              <UnavailableButton icon="bolt" reason={AI_REASON}>
                Apply AI Patch
              </UnavailableButton>
            </div>
          </div>
        </section>

        <div className="mx-auto w-full max-w-[1720px] space-y-space-xl px-space-xl py-space-xl">
          {/* KPI Bento Grid */}
          <section className="grid grid-cols-1 gap-space-md md:grid-cols-2 lg:grid-cols-5" aria-label="Widget binding summary">
            <Kpi label="Total Widgets" icon={<Icon name="widgets" className="text-[20px] text-outline" />} loading={list.isLoading}>
              <div className="my-space-sm flex items-baseline gap-space-xs">
                <span className="font-metric-display text-metric-display text-on-surface">{fmtInt(list.data?.summary.total)}</span>
                <span className="font-body-sm text-body-sm font-medium text-on-surface-variant">bindings</span>
              </div>
              <div className="flex items-center gap-space-xs font-label-sm text-label-sm text-on-surface-variant">
                <span className="h-2 w-2 rounded-full bg-secondary" />
                <span>
                  {fmtInt((list.data?.summary.total ?? 0) - (list.data?.summary.broken ?? 0))} valid across {dashboardsTotal} dashboard{dashboardsTotal === 1 ? '' : 's'}
                </span>
              </div>
            </Kpi>
            <Kpi label="Broken Widgets" labelCls={list.data?.summary.broken ? 'text-error font-semibold' : undefined} icon={list.data?.summary.broken ? <span className="rounded bg-error-container px-1.5 py-0.5 font-code-mono text-[10px] font-bold text-on-error-container">BROKEN</span> : <Icon name="verified" className="text-[20px] text-secondary" />} loading={list.isLoading}>
              <div className="my-space-sm flex items-baseline gap-space-xs">
                <span className={cx('font-metric-display text-metric-display', list.data?.summary.broken ? 'text-error' : 'text-secondary')}>{fmtInt(list.data?.summary.broken)}</span>
                <span className="font-body-sm text-body-sm font-medium text-on-surface-variant">unknown references</span>
              </div>
              <div className="truncate font-body-sm text-body-sm text-on-surface-variant">
                {brokenItems[0] ? (
                  <>
                    First: <code className="font-code-mono text-code-mono text-error">{brokenItems[0].brokenRefs.join(', ')}</code>
                  </>
                ) : (
                  'All metric/dimension references resolve'
                )}
              </div>
            </Kpi>
            <Kpi label="Dashboards Affected" icon={<Icon name="warning" className="text-[20px] text-tertiary-container" />} loading={list.isLoading}>
              <div className="my-space-sm flex items-baseline gap-space-xs">
                <span className="font-metric-display text-metric-display text-tertiary">{dashboardsBroken}</span>
                <span className="font-body-sm text-body-sm font-medium text-on-surface-variant">of {dashboardsTotal}</span>
              </div>
              <div className="font-body-sm text-body-sm text-on-surface-variant">With at least one broken binding</div>
            </Kpi>
            <Kpi label="Selected Binding" icon={<Icon name="link" className="text-[20px] text-outline" />} loading={!!id && detail.isLoading}>
              <div className="my-space-sm flex items-baseline gap-space-xs">
                <span className="truncate font-headline-md text-headline-md font-semibold text-on-surface">{d ? d.binding.query.kind : '—'}</span>
                <span className="font-body-sm text-body-sm text-on-surface-variant">{d?.binding.sourceKind ?? ''}</span>
              </div>
              <div className="truncate font-body-sm text-body-sm text-on-surface-variant">{d ? `Last validated ${relativeTime(d.widget.binding?.lastValidatedAt)}` : 'Select a widget below'}</div>
            </Kpi>
            <div className="flex flex-col justify-between rounded-xl bg-surface-container-high p-space-lg shadow-sm">
              <div className="flex items-center justify-between">
                <span className="font-label-md text-label-md font-semibold uppercase tracking-wider text-primary">Patch Validation</span>
                <span className={cx('h-2 w-2 rounded-full', freshValidation?.valid ? 'bg-secondary' : freshValidation ? 'bg-error' : 'bg-outline', validate.isPending && 'animate-pulse')} />
              </div>
              <div className="my-space-sm flex items-baseline gap-space-xs">
                <span className={cx('font-metric-display text-metric-display', freshValidation?.valid ? 'text-secondary' : freshValidation ? 'text-error' : 'text-primary')}>{validationLabel}</span>
              </div>
              <div className="flex items-center gap-space-xs font-body-sm text-body-sm text-on-surface-variant">
                <Icon name="shield" className="text-[16px]" />
                <span className="truncate">{freshValidation?.environment ?? 'Runs on the restricted read-only role'}</span>
              </div>
            </div>
          </section>

          {/* Widget remediation matrix */}
          <section className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm" aria-label="Widget bindings">
            <div className="flex flex-col justify-between gap-space-md bg-surface-container-low px-space-xl py-space-md md:flex-row md:items-center">
              <div>
                <div className="flex items-center gap-space-xs">
                  <h2 className="font-headline-md text-headline-md tracking-tight text-on-surface">Widget Bindings</h2>
                  <span className="rounded bg-surface-container px-space-xs py-0.5 font-code-mono text-code-mono font-medium text-on-surface-variant">{shown.length} shown</span>
                </div>
                <p className="mt-0.5 font-body-sm text-body-sm text-on-surface-variant">Select a widget to inspect its query structure, generated SQL and field mapping.</p>
              </div>
              <div className="flex flex-wrap items-center gap-space-sm">
                <div className="flex items-center rounded-lg bg-surface-container p-0.5 text-on-surface" role="group" aria-label="Status filter">
                  {(
                    [
                      ['all', `All (${items.length})`],
                      ['broken', `Broken (${brokenItems.length})`],
                      ['valid', `Valid (${items.length - brokenItems.length})`],
                    ] as const
                  ).map(([k, l]) => (
                    <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} className={cx('rounded px-space-sm py-1 font-label-sm text-label-sm', filter === k ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface')}>
                      {l}
                    </button>
                  ))}
                </div>
                <div className="relative flex items-center">
                  <Icon name="filter_list" className="absolute left-2 text-[16px] text-outline" />
                  <label htmlFor="widget-filter" className="sr-only">
                    Filter widgets
                  </label>
                  <input id="widget-filter" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter by title, key, dashboard…" className="h-8 w-60 rounded-lg bg-surface-container-high pl-8 pr-2 font-label-sm text-label-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-primary" />
                </div>
              </div>
            </div>
            <div className="max-h-[520px] space-y-space-md overflow-y-auto p-space-lg">
              {list.isLoading ? (
                Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20" />)
              ) : list.isError ? (
                <ErrorState error={list.error} onRetry={() => list.refetch()} />
              ) : !shown.length ? (
                <EmptyState icon="widgets" title={items.length ? 'No widgets match' : 'No widgets yet'} description={items.length ? 'Adjust the status filter or search.' : 'Publish a dashboard to see its widget bindings here.'} />
              ) : (
                shown.map((w) => {
                  const active = w.id === id;
                  const broken = w.status === 'BROKEN';
                  return (
                    <div key={w.id} className={cx('rounded-xl p-space-lg shadow-sm transition-all', active ? 'bg-surface-container-low ring-2 ring-primary' : 'bg-surface-container-lowest hover:bg-surface-container-low')}>
                      <div className="flex flex-col justify-between gap-space-md lg:flex-row lg:items-center">
                        <div className="flex min-w-0 items-start gap-space-md">
                          <div className={cx('flex h-12 w-12 shrink-0 items-center justify-center rounded-lg', broken ? 'bg-error-container text-on-error-container' : 'bg-surface-container text-primary')}>
                            <Icon name={TYPE_ICON[w.type] ?? 'widgets'} className="text-[26px]" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-space-xs">
                              <span className="font-headline-sm text-headline-sm font-semibold text-on-surface">{w.title}</span>
                              <span className="rounded bg-surface-container-high px-space-xs py-0.5 font-code-mono text-code-mono font-medium text-on-surface-variant">{w.key}</span>
                              <StatusPill status={w.status} />
                              <span className="rounded bg-surface-container px-space-xs py-0.5 font-label-sm text-label-sm text-on-surface-variant">{w.type}</span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-space-md font-body-sm text-body-sm text-on-surface-variant">
                              <span>
                                Dashboard:{' '}
                                <Link to={`/admin/dashboard-builder/${w.dashboardId}`} className="font-semibold text-on-surface hover:text-primary">
                                  {w.dashboard}
                                </Link>
                              </span>
                              {w.dataset && <span>Dataset: {w.dataset}</span>}
                              {broken && <span className="font-code-mono text-code-mono text-error">Unknown: {w.brokenRefs.join(', ')}</span>}
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-space-xs">
                          {broken && (
                            <UnavailableButton icon="sync_saved_locally" reason={AI_REASON}>
                              Auto-Fix Widget
                            </UnavailableButton>
                          )}
                          <Link
                            to={`/admin/widget-patches/${w.id}`}
                            aria-current={active ? 'page' : undefined}
                            className={cx('flex h-8 items-center gap-1 rounded-lg px-space-sm font-label-sm text-label-sm transition-colors', active ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface hover:bg-surface-container-high')}
                          >
                            <Icon name="difference" className="text-[16px]" />
                            <span>{active ? 'Inspecting' : 'Inspect'}</span>
                          </Link>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {!id ? (
            <section className="rounded-xl bg-surface-container-lowest shadow-sm">
              <EmptyState icon="ads_click" title="Select a widget to inspect" description={list.data && !list.data.summary.broken ? 'All widget bindings currently resolve. You can still inspect and remap any widget.' : 'Choose a widget above to open the query structure inspector and mapping editor.'} />
            </section>
          ) : detail.isLoading ? (
            <Skeleton className="h-96" />
          ) : detail.isError ? (
            <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
          ) : d && current && proposed ? (
            <>
              {/* Query structure & diff inspector */}
              <section className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm" aria-label="Query structure and diff inspector">
                <div className="flex flex-col justify-between gap-space-sm bg-surface-container-low px-space-xl py-space-md md:flex-row md:items-center">
                  <div className="flex items-center gap-space-sm">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-container text-on-primary">
                      <Icon name="schema" className="text-[18px]" />
                    </div>
                    <div>
                      <h2 className="font-headline-md text-headline-md tracking-tight text-on-surface">Query Structure &amp; Mapping Diff Inspector</h2>
                      <p className="font-body-sm text-body-sm text-on-surface-variant">
                        Active Focus: <strong className="text-on-surface">{d.widget.title}</strong> <span className="font-code-mono">({d.widget.key})</span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-space-xs">
                    <span className="font-label-sm text-label-sm text-on-surface-variant">View Mode:</span>
                    <div className="flex items-center rounded-lg bg-surface-container p-0.5 text-on-surface" role="group" aria-label="Diff view mode">
                      {(
                        [
                          ['side', 'Side-by-Side'],
                          ['unified', 'Unified'],
                          ['tree', 'Structure Tree'],
                        ] as const
                      ).map(([k, l]) => (
                        <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)} className={cx('rounded px-space-sm py-1 font-label-sm text-label-sm', mode === k ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface')}>
                          {l}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                {mode === 'tree' ? (
                  <div className="grid grid-cols-1 gap-space-md bg-surface-container p-space-lg lg:grid-cols-2">
                    <QueryTree title="Current binding structure" query={current} broken={d.brokenRefs} fields={d.fields} sourceKind={d.binding.sourceKind} />
                    <QueryTree title="Proposed binding structure" query={proposed} broken={proposedBroken} fields={d.fields} sourceKind={d.binding.sourceKind} />
                  </div>
                ) : (
                  <QueryDiff current={current} proposed={proposed} currentBroken={d.brokenRefs} proposedBroken={proposedBroken} mode={mode} proposedStatus={proposedStatus} />
                )}
                <div className="flex flex-col justify-between gap-space-md bg-surface-container-low p-space-lg xl:flex-row xl:items-center">
                  <div className="flex min-w-0 items-center gap-space-md">
                    <span className="shrink-0 font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">Mapping Changes:</span>
                    <div className="flex flex-wrap items-center gap-space-xs font-code-mono text-body-sm text-code-mono">
                      <ChangeChips current={current} proposed={proposed} />
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-space-sm">
                    {freshValidation ? (
                      <div className={cx('flex items-center gap-1.5 rounded-lg px-space-md py-1 font-label-sm text-label-sm font-semibold', freshValidation.valid ? 'bg-secondary/10 text-secondary' : 'bg-error/10 text-error')}>
                        <Icon name={freshValidation.valid ? 'check_circle' : 'cancel'} className="text-[16px]" />
                        <span>{freshValidation.valid ? 'Validation passed on read-only role' : 'Validation failed'}</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 rounded-lg bg-surface-container px-space-md py-1 font-label-sm text-label-sm font-semibold text-on-surface-variant">
                        <Icon name="pending" className="text-[16px]" />
                        <span>Proposed mapping not validated</span>
                      </div>
                    )}
                  </div>
                </div>
              </section>

              {/* Proposed mapping editor */}
              <section className="space-y-space-md" aria-label="Proposed mapping editor">
                <div className="flex flex-wrap items-center justify-between gap-space-sm">
                  <div>
                    <h2 className="font-headline-md text-headline-md tracking-tight text-on-surface">Proposed Mapping Editor</h2>
                    <p className="font-body-sm text-body-sm text-on-surface-variant">Remap metrics and dimensions using the dashboard’s field catalog. Only the widget’s binding metadata changes.</p>
                  </div>
                  <button type="button" onClick={() => setProposed(normalizeQuery(current))} disabled={!changed} className="flex items-center gap-1 font-label-md text-label-md text-primary hover:underline disabled:cursor-not-allowed disabled:text-outline disabled:no-underline">
                    <Icon name="undo" className="text-[16px]" />
                    Reset to current
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-space-md md:grid-cols-3">
                  <EditorCard badge="METRICS" badgeCls="bg-primary-fixed text-on-primary-fixed" title={`Metrics (${proposed.metrics.length}/4)`}>
                    <div className="space-y-space-sm">
                      {proposed.metrics.map((m, i) => {
                        const known = d.fields.metrics.some((f) => f.key === m);
                        return (
                          <div key={i} className="flex items-center gap-space-xs">
                            <label htmlFor={`metric-${i}`} className="sr-only">
                              Metric {i + 1}
                            </label>
                            <select
                              id={`metric-${i}`}
                              value={m}
                              onChange={(e) => setQ({ metrics: proposed.metrics.map((x, j) => (j === i ? e.target.value : x)) })}
                              className={cx('h-9 min-w-0 flex-1 rounded-lg bg-surface-container-low px-2 font-body-sm text-body-sm focus:outline-none focus:ring-2 focus:ring-primary', !known && 'text-error ring-1 ring-error')}
                            >
                              {!known && <option value={m}>⚠ {m} (unknown)</option>}
                              {d.fields.metrics.map((f) => (
                                <option key={f.key} value={f.key}>
                                  {f.label} ({f.key})
                                </option>
                              ))}
                            </select>
                            <button type="button" aria-label={`Remove metric ${m}`} onClick={() => setQ({ metrics: proposed.metrics.filter((_, j) => j !== i) })} className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container hover:text-error">
                              <Icon name="close" className="text-[18px]" />
                            </button>
                          </div>
                        );
                      })}
                      <Button
                        variant="secondary"
                        size="sm"
                        icon="add"
                        disabled={proposed.metrics.length >= 4 || !d.fields.metrics.length}
                        onClick={() => setQ({ metrics: [...proposed.metrics, d.fields.metrics.find((f) => !proposed.metrics.includes(f.key))?.key ?? d.fields.metrics[0].key] })}
                      >
                        Add metric
                      </Button>
                    </div>
                  </EditorCard>
                  <EditorCard badge={proposed.kind.toUpperCase()} badgeCls="bg-surface-container text-on-surface-variant" title="Dimension & Ordering">
                    <div className="space-y-space-sm font-body-sm text-body-sm">
                      <div>
                        <label htmlFor="dimension" className="mb-1 block font-label-sm text-label-sm text-on-surface-variant">
                          Dimension
                        </label>
                        <select
                          id="dimension"
                          value={proposed.dimension ?? ''}
                          onChange={(e) => setQ({ dimension: e.target.value || undefined })}
                          className={cx('h-9 w-full rounded-lg bg-surface-container-low px-2 focus:outline-none focus:ring-2 focus:ring-primary', proposed.dimension && !d.fields.dimensions.some((f) => f.key === proposed.dimension) && 'text-error ring-1 ring-error')}
                        >
                          <option value="">(none)</option>
                          {proposed.dimension && !d.fields.dimensions.some((f) => f.key === proposed.dimension) && <option value={proposed.dimension}>⚠ {proposed.dimension} (unknown)</option>}
                          {d.fields.dimensions.map((f) => (
                            <option key={f.key} value={f.key}>
                              {f.label} ({f.key})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid grid-cols-2 gap-space-sm">
                        <div>
                          <label htmlFor="sort" className="mb-1 block font-label-sm text-label-sm text-on-surface-variant">
                            Sort
                          </label>
                          <select id="sort" value={proposed.sort ?? ''} onChange={(e) => setQ({ sort: (e.target.value || undefined) as WidgetQuery['sort'] })} className="h-9 w-full rounded-lg bg-surface-container-low px-2 focus:outline-none focus:ring-2 focus:ring-primary">
                            <option value="">Default</option>
                            <option value="metric_desc">Metric ↓</option>
                            <option value="dimension_asc">Dimension ↑</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor="limit" className="mb-1 block font-label-sm text-label-sm text-on-surface-variant">
                            Limit (1–500)
                          </label>
                          <input
                            id="limit"
                            type="number"
                            min={1}
                            max={500}
                            value={proposed.limit ?? ''}
                            onChange={(e) => {
                              const v = e.target.value === '' ? undefined : Math.max(1, Math.min(500, Math.round(Number(e.target.value))));
                              setQ({ limit: v });
                            }}
                            className="h-9 w-full rounded-lg bg-surface-container-low px-2 font-code-mono focus:outline-none focus:ring-2 focus:ring-primary"
                          />
                        </div>
                      </div>
                      <p className="font-label-sm text-label-sm text-on-surface-variant">Query kind is fixed by the widget type ({d.widget.type}).</p>
                    </div>
                  </EditorCard>
                  <EditorCard badge="SQL PREVIEW" badgeCls="bg-surface-container text-on-surface-variant" title={freshValidation ? 'Generated SQL (proposed)' : changed ? 'Generated SQL (current)' : 'Generated SQL'}>
                    <div className="max-h-72 overflow-y-auto">
                      <SqlBlock preview={freshValidation ? freshValidation.sqlPreview : d.sqlPreview} emptyText="No SQL preview available." />
                    </div>
                    {changed && !freshValidation && <p className="mt-space-sm font-label-sm text-label-sm text-on-surface-variant">Showing the SQL of the current binding. Validate to generate SQL for the proposed mapping.</p>}
                  </EditorCard>
                </div>
              </section>

              {/* Validation result */}
              {freshValidation && (
                <section className={cx('rounded-xl p-space-lg shadow-sm', freshValidation.valid ? 'bg-surface-container-lowest' : 'bg-error-container/30')} aria-label="Validation result" aria-live="polite">
                  <div className="mb-space-md flex flex-wrap items-center justify-between gap-space-sm">
                    <div className="flex items-center gap-space-sm">
                      <Icon name={freshValidation.valid ? 'verified' : 'report'} className={cx('text-[22px]', freshValidation.valid ? 'text-secondary' : 'text-error')} />
                      <h2 className="font-headline-sm text-headline-sm font-semibold text-on-surface">Validation {freshValidation.valid ? 'passed' : 'failed'}</h2>
                    </div>
                    <span className="flex items-center gap-1 font-code-mono text-[12px] text-on-surface-variant">
                      <Icon name="shield" className="text-[16px]" />
                      {freshValidation.environment}
                    </span>
                  </div>
                  {freshValidation.brokenRefs.length > 0 && (
                    <p className="mb-space-sm font-body-sm text-body-sm text-error">
                      Unknown references: <code className="font-code-mono">{freshValidation.brokenRefs.join(', ')}</code>
                    </p>
                  )}
                  {freshValidation.error && <p className="mb-space-sm font-code-mono text-[12px] text-error">Execution error: {freshValidation.error}</p>}
                  {freshValidation.sample != null ? (
                    <div>
                      <div className="mb-1 font-label-sm text-label-sm font-bold uppercase tracking-wider text-on-surface-variant">Sample result</div>
                      <SamplePreview sample={freshValidation.sample} fields={d.fields} />
                    </div>
                  ) : (
                    !freshValidation.valid && <p className="font-body-sm text-body-sm text-on-surface-variant">The query was not executed because references are unresolved or execution failed.</p>
                  )}
                </section>
              )}

              {/* Execution action dock */}
              <section className="flex flex-col gap-space-md rounded-xl bg-surface-container-high p-space-lg shadow-lg" aria-label="Approve and apply patch">
                <div className="flex flex-col items-start justify-between gap-space-md md:flex-row md:items-center">
                  <div className="flex items-center gap-space-md">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-container text-on-primary">
                      <Icon name="rocket_launch" className="text-[22px]" />
                    </div>
                    <div>
                      <div className="font-headline-sm text-headline-sm font-semibold text-on-surface">Ready to patch “{d.widget.title}”?</div>
                      <div className="font-body-sm text-body-sm text-on-surface-variant">Only the widget’s binding metadata changes after validation and explicit confirmation. No database SQL is rewritten or executed.</div>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-space-sm">
                    <Button variant="secondary" icon="play_circle" loading={validate.isPending} onClick={() => validate.mutate(proposed)} disabled={!proposed.metrics.length && proposed.kind !== 'records' && proposed.kind !== 'quality'}>
                      Validate on Read-only Role
                    </Button>
                    <Button
                      variant="secondary"
                      icon="download"
                      onClick={() => downloadJson(`widget-${d.widget.key}-patch.json`, { widgetId: d.widget.id, dashboardId: d.dashboard.id, before: current, after: normalizeQuery(proposed), validation: freshValidation ? { valid: freshValidation.valid, brokenRefs: freshValidation.brokenRefs, environment: freshValidation.environment } : null, note: note.trim() || null })}
                    >
                      Download Patch JSON
                    </Button>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-space-md lg:grid-cols-[1fr_auto] lg:items-end">
                  <div className="space-y-space-sm">
                    <label htmlFor="patch-note" className="block font-label-sm text-label-sm font-semibold text-on-surface">
                      Review note <span className="font-normal text-on-surface-variant">(required, min. 3 characters — stored in patch history and audit log)</span>
                    </label>
                    <textarea id="patch-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="e.g. Remap revenue → total_sales after column rename" className="w-full rounded-lg bg-surface-container-lowest px-space-sm py-2 font-body-sm text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary" />
                    <label className="flex items-start gap-space-sm font-body-sm text-body-sm text-on-surface">
                      <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5 h-4 w-4 rounded accent-primary" />
                      <span>I reviewed the query diff and validation result and confirm this widget’s binding should be replaced with the proposed mapping.</span>
                    </label>
                  </div>
                  <div className="flex flex-col items-stretch gap-1 lg:items-end">
                    <Button icon="bolt" loading={apply.isPending} disabled={!canApply} onClick={() => apply.mutate()} className="h-10">
                      Approve &amp; Apply Patch
                    </Button>
                    {applyBlocker && <span className="max-w-xs font-label-sm text-label-sm text-on-surface-variant lg:text-right">{applyBlocker}</span>}
                  </div>
                </div>
              </section>

              {/* Patch history */}
              <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm" aria-label="Patch history">
                <div className="mb-space-md flex items-center justify-between">
                  <h2 className="font-headline-md text-headline-md tracking-tight text-on-surface">Patch History</h2>
                  <span className="font-code-mono text-[12px] text-on-surface-variant">{d.history.length} applied</span>
                </div>
                {d.history.length ? (
                  <ol className="space-y-space-sm">
                    {d.history.map((h) => (
                      <li key={h.id} className="rounded-lg bg-surface-container-low p-space-md">
                        <div className="flex flex-wrap items-center justify-between gap-space-sm">
                          <div className="flex items-center gap-space-sm">
                            <StatusPill status={h.status} />
                            <span className="font-body-sm text-body-sm font-semibold text-on-surface">{h.title}</span>
                          </div>
                          <span className="font-code-mono text-[12px] text-on-surface-variant" title={fmtDateTime(h.createdAt)}>
                            {fmtDateTime(h.createdAt)}
                          </span>
                        </div>
                        {h.reviewNote && <p className="mt-1 font-body-sm text-body-sm text-on-surface-variant">“{h.reviewNote}”</p>}
                        {h.payload && (
                          <div className="mt-space-sm grid grid-cols-1 gap-space-sm md:grid-cols-2">
                            <pre className="overflow-x-auto rounded bg-error-container/40 p-2 font-code-mono text-[11px] text-on-surface">
                              <span className="font-bold text-error">before </span>
                              {JSON.stringify(h.payload.before)}
                            </pre>
                            <pre className="overflow-x-auto rounded bg-secondary-fixed/50 p-2 font-code-mono text-[11px] text-on-surface">
                              <span className="font-bold text-secondary">after </span>
                              {JSON.stringify(h.payload.after)}
                            </pre>
                          </div>
                        )}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <EmptyState icon="history" title="No patches applied" description="Applied mapping patches for this widget will be listed here with their before/after query and review note." />
                )}
              </section>
            </>
          ) : null}
        </div>
      </div>
    </AdminShell>
  );
}

function Kpi({ label, labelCls, icon, loading, children }: { label: string; labelCls?: string; icon: ReactNode; loading?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col justify-between rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="flex items-center justify-between">
        <span className={cx('font-label-md text-label-md uppercase tracking-wider text-on-surface-variant', labelCls)}>{label}</span>
        {icon}
      </div>
      {loading ? <Skeleton className="mt-space-sm h-16" /> : children}
    </div>
  );
}

function EditorCard({ badge, badgeCls, title, children }: { badge: string; badgeCls: string; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="mb-space-sm flex items-center justify-between">
        <span className={cx('rounded px-space-xs py-0.5 font-label-sm text-label-sm font-bold tracking-wider', badgeCls)}>{badge}</span>
      </div>
      <h3 className="mb-space-sm font-headline-sm text-headline-sm font-semibold text-on-surface">{title}</h3>
      {children}
    </div>
  );
}
