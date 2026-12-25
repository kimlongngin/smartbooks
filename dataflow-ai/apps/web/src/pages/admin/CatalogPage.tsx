import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { AdminShell } from '@/components/shells';
import { Icon, Button, UnavailableButton, ErrorState, EmptyState, Skeleton, Spinner, Pagination } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, fmtInt, fmtDateTime, relativeTime } from '@/lib/format';
import { toast } from '@/stores';
import LineageGraph from './CatalogPage/LineageGraph';
import { ASSET_TYPES, TIERS, typeMeta, traverse, type AssetsResponse, type LineageResponse, type AssetDetail, type CatalogAssetListItem } from './CatalogPage/types';

const PAGE_SIZE = 50;

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function CatalogPage() {
  const [params, setParams] = useSearchParams();
  const datasetId = params.get('datasetId') || undefined;
  const assetId = params.get('assetId') || undefined;

  // ── Asset browser state ──
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim());
  const [type, setType] = useState('');
  const [tier, setTier] = useState('all');
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [dq, type]);

  const assets = useQuery({
    queryKey: ['admin', 'catalog', 'assets', { q: dq, type, page }],
    queryFn: () => api<AssetsResponse>('/admin/catalog/assets', { query: { q: dq, type, page, pageSize: PAGE_SIZE } }),
    placeholderData: (p) => p,
  });
  const lineage = useQuery({
    queryKey: ['admin', 'catalog', 'lineage', { datasetId, assetId }],
    queryFn: () => api<LineageResponse>('/admin/catalog/lineage', { query: { datasetId, assetId } }),
  });
  const widgetHealth = useQuery({
    queryKey: ['admin', 'widget-patches'],
    queryFn: () => api<{ items: unknown[]; summary: { total: number; broken: number } }>('/admin/widget-patches'),
  });

  // ── Selection (inspector) ──
  const [selectedId, setSelectedId] = useState<string | null>(assetId ?? null);
  useEffect(() => {
    if (assetId) setSelectedId(assetId);
  }, [assetId]);
  const nodes = lineage.data?.nodes ?? [];
  const edges = lineage.data?.edges ?? [];
  useEffect(() => {
    if (!lineage.data) return;
    if (selectedId && (lineage.data.nodes.some((n) => n.id === selectedId) || selectedId === assetId)) return;
    const pick = lineage.data.nodes.find((n) => n.assetType === 'TABLE') ?? lineage.data.nodes[0];
    setSelectedId(pick?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineage.data]);

  const detail = useQuery({
    queryKey: ['admin', 'catalog', 'asset', selectedId],
    queryFn: () => api<{ asset: AssetDetail }>(`/admin/catalog/assets/${selectedId}`),
    enabled: !!selectedId,
  });

  const upstream = useMemo(() => (selectedId ? traverse(selectedId, edges, 'up') : new Set<string>()), [selectedId, edges]);
  const downstream = useMemo(() => (selectedId ? traverse(selectedId, edges, 'down') : new Set<string>()), [selectedId, edges]);
  const related = useMemo(() => new Set([...upstream, ...downstream]), [upstream, downstream]);
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const selectedNode = selectedId ? nodeById.get(selectedId) : undefined;

  const downstreamByType = useMemo(() => {
    const c: Record<string, number> = {};
    for (const id of downstream) {
      const t = nodeById.get(id)?.assetType;
      if (t) c[t] = (c[t] ?? 0) + 1;
    }
    return c;
  }, [downstream, nodeById]);

  // ── Derived header stats (all from recorded catalog metadata) ──
  const byType = useMemo(() => Object.fromEntries((assets.data?.byType ?? []).map((b) => [b.assetType, b._count])), [assets.data]);
  const totalAssets = Object.values(byType).reduce((a, b) => a + b, 0);
  const tiersInGraph = useMemo(() => [...new Set(nodes.map((n) => typeMeta(n.assetType).layer))].sort((a, b) => a - b), [nodes]);
  const tierChain = useMemo(() => {
    const seen: string[] = [];
    for (const t of ASSET_TYPES) if (nodes.some((n) => n.assetType === t)) seen.push(typeMeta(t).label);
    return seen;
  }, [nodes]);
  const lastSync = assets.data?.items[0]?.updatedAt;

  const scopeRoot = assetId ? nodeById.get(assetId) : undefined;
  const scopeLabel = assetId
    ? scopeRoot?.qualifiedName ?? 'Selected asset'
    : datasetId
      ? `Dataset ${assets.data?.items.find((i) => i.datasetId === datasetId)?.dataset?.name ?? datasetId.slice(0, 8)}`
      : 'Most recent upload (default scope)';

  const visibleItems = useMemo(() => {
    const t = TIERS.find((x) => x.key === tier)?.types;
    return (assets.data?.items ?? []).filter((i) => !t || t.includes(i.assetType));
  }, [assets.data, tier]);

  const focusAsset = (a: CatalogAssetListItem | { id: string }) => {
    setSelectedId(a.id);
    setParams({ assetId: a.id });
  };

  const exportDag = () => {
    if (!lineage.data) return;
    downloadJson(`lineage-${assetId ? `asset-${assetId.slice(0, 8)}` : datasetId ? `dataset-${datasetId.slice(0, 8)}` : 'default'}-${new Date().toISOString().slice(0, 10)}.json`, {
      exportedAt: new Date().toISOString(),
      scope: { datasetId: datasetId ?? null, assetId: assetId ?? null },
      note: 'Lineage recorded by AutoBooks pipeline runs and dashboard publishing. External systems are not included.',
      nodes: lineage.data.nodes,
      edges: lineage.data.edges,
    });
    toast.success(`Exported ${lineage.data.nodes.length} nodes and ${lineage.data.edges.length} edges`);
  };

  return (
    <AdminShell section="Data Catalog & Lineage">
      <div className="flex w-full flex-col bg-surface">
        {/* Top Command & Breadcrumb Context Bar */}
        <div className="flex flex-col gap-space-sm bg-surface-container-lowest px-space-xl py-space-md shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-space-md">
            <div className="flex items-center gap-space-xs font-body-sm text-body-sm">
              <span className="font-medium text-on-surface-variant">Admin Portal</span>
              <span className="font-code-mono text-code-mono text-outline-variant">/</span>
              <span className="font-medium text-on-surface-variant">Dataset Management</span>
              <span className="font-code-mono text-code-mono text-outline-variant">/</span>
              <h1 className="flex items-center gap-space-xs font-semibold text-on-surface">
                <Icon name="account_tree" className="text-[18px] text-primary" />
                Data Catalog &amp; Lineage Explorer
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-space-sm">
              <button
                type="button"
                onClick={exportDag}
                disabled={!lineage.data || !nodes.length}
                className="flex h-9 items-center gap-space-xs rounded-lg bg-surface-container-low px-space-md font-label-md text-label-md text-on-surface shadow-sm transition-colors hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Icon name="download" className="text-[16px] text-on-surface-variant" />
                Export Lineage DAG (JSON)
              </button>
              <UnavailableButton icon="image" reason="SVG export of the lineage canvas is not available in this release. Use the JSON export.">
                Export SVG
              </UnavailableButton>
              <UnavailableButton icon="auto_awesome" reason="No AI provider is configured. Lineage is recorded automatically by pipeline runs and dashboard publishing — there is no AI discovery.">
                Re-run AI Discovery
              </UnavailableButton>
              <UnavailableButton icon="add_circle" reason="Manual registration of data assets is not implemented. Assets are registered automatically when files are processed and dashboards are published.">
                Register Data Asset
              </UnavailableButton>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-space-sm pt-space-xs font-body-sm text-body-sm">
            <div className="flex flex-wrap items-center gap-space-md">
              <span className="flex items-center gap-space-xs rounded-full bg-secondary-fixed px-2 py-0.5 font-code-mono text-[11px] font-semibold text-on-secondary-fixed">
                <span className="h-1.5 w-1.5 rounded-full bg-secondary" />
                RECORDED METADATA
              </span>
              <span className="flex items-center gap-1 font-body-sm text-[12px] text-on-surface-variant">
                <Icon name="sync" className="text-[15px] text-outline" />
                Last catalog update: {lastSync ? relativeTime(lastSync) : '—'}
              </span>
              <span className="text-outline-variant">•</span>
              <div className="flex items-center gap-1.5 font-code-mono text-[11px] text-on-surface">
                <Icon name="database" className="text-[15px] text-primary" />
                <span>Scope: {scopeLabel}</span>
              </div>
            </div>
            {(assetId || datasetId) && (
              <button type="button" onClick={() => setParams({})} className="flex items-center gap-1 font-label-md text-label-md text-primary hover:underline">
                <Icon name="restart_alt" className="text-[16px]" />
                Reset to default scope
              </button>
            )}
          </div>
        </div>

        {/* Telemetry Metric Row */}
        <div className="grid grid-cols-1 gap-space-md px-space-xl py-space-md sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Cataloged Assets" icon="table_chart" iconCls="text-primary" loading={assets.isLoading}>
            <div className="font-metric-display text-metric-display text-on-surface">{fmtInt(totalAssets)}</div>
            <div className="font-body-sm text-body-sm text-on-surface-variant">Files, tables, views, dashboards &amp; widgets</div>
            <div className="flex flex-wrap items-center gap-1.5 pt-1 font-code-mono text-[11px] text-on-surface-variant">
              {ASSET_TYPES.filter((t) => byType[t]).map((t) => (
                <span key={t} className="rounded bg-surface-container px-1.5 py-0.5 font-semibold text-primary">
                  {byType[t]} {typeMeta(t).label}
                </span>
              ))}
            </div>
          </StatCard>
          <StatCard label="Lineage Depth" icon="hub" iconCls="text-secondary" loading={lineage.isLoading}>
            <div className="font-metric-display text-metric-display text-on-surface">
              {tiersInGraph.length} <span className="font-body-md text-body-md font-normal text-on-surface-variant">Tiers</span>
            </div>
            <div className="font-body-sm text-body-sm text-on-surface-variant">In the current lineage scope</div>
            <div className="flex items-center gap-1 truncate pt-1 font-code-mono text-[11px] text-on-surface-variant">
              {tierChain.length ? tierChain.map((t, i) => <span key={t} className={i === 0 ? 'font-medium text-secondary' : undefined}>{i ? `→ ${t}` : t}</span>) : '—'}
            </div>
          </StatCard>
          <StatCard label="Recorded Lineage Edges" icon="device_hub" iconCls="text-primary" loading={lineage.isLoading}>
            <div className="font-metric-display text-metric-display text-primary">{fmtInt(edges.length)}</div>
            <div className="flex items-center justify-between pt-1 font-body-sm text-body-sm text-on-surface-variant">
              <span>Across {fmtInt(nodes.length)} assets in scope</span>
              <span className="font-code-mono font-semibold text-primary">{fmtInt(nodes.reduce((a, n) => a + n._count.columns, 0))} cols</span>
            </div>
          </StatCard>
          <StatCard label="Widget Binding Health" icon={widgetHealth.data?.summary.broken ? 'report' : 'verified'} iconCls={widgetHealth.data?.summary.broken ? 'text-error' : 'text-secondary'} loading={widgetHealth.isLoading}>
            {widgetHealth.isError ? (
              <div className="font-body-sm text-body-sm text-error">Could not load widget status</div>
            ) : (
              <>
                <div className={cx('font-metric-display text-metric-display', widgetHealth.data?.summary.broken ? 'text-error' : 'text-secondary')}>
                  {fmtInt(widgetHealth.data?.summary.broken)} <span className="font-body-md text-body-md font-normal text-on-surface-variant">Broken</span>
                </div>
                <div className="flex items-center justify-between pt-1 font-code-mono text-[11px] text-on-surface-variant">
                  <span>{fmtInt(widgetHealth.data?.summary.total)} widget bindings checked</span>
                  <Link to="/admin/widget-patches" className="font-semibold text-primary hover:underline">
                    Inspect
                  </Link>
                </div>
              </>
            )}
          </StatCard>
        </div>

        {/* Filter & Asset Search Strip */}
        <div className="flex flex-wrap items-center justify-between gap-space-md px-space-xl py-space-sm">
          <div className="flex flex-wrap items-center gap-space-sm">
            <div className="relative flex items-center">
              <Icon name="search" className="absolute left-3 text-[18px] text-outline" />
              <label htmlFor="catalog-search-input" className="sr-only">
                Search assets
              </label>
              <input
                id="catalog-search-input"
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search assets by name or qualified name..."
                className="h-9 w-72 rounded-lg bg-surface-container-lowest pl-9 pr-4 font-body-sm text-body-sm text-on-surface shadow-sm placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-primary lg:w-96"
              />
            </div>
            <div className="flex items-center rounded-lg bg-surface-container p-0.5 shadow-sm" role="group" aria-label="Tier filter">
              {TIERS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={tier === t.key}
                  onClick={() => setTier(t.key)}
                  className={cx('rounded-md px-3 py-1 font-label-sm text-label-sm', tier === t.key ? 'bg-surface-container-lowest font-semibold text-on-surface shadow-sm' : 'text-on-surface-variant hover:text-on-surface')}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5 rounded-lg bg-surface-container-lowest px-3 py-1.5 font-body-sm text-body-sm text-on-surface shadow-sm">
              <Icon name="category" className="text-[16px] text-outline" />
              <label htmlFor="catalog-type-filter">Type:</label>
              <select id="catalog-type-filter" value={type} onChange={(e) => setType(e.target.value)} className="bg-transparent font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                <option value="">All types</option>
                {ASSET_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.replace(/_/g, ' ').toLowerCase()} ({byType[t] ?? 0})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex items-center gap-space-sm">
            <div className="flex items-center rounded-lg bg-surface-container p-0.5 shadow-sm">
              <button type="button" aria-pressed="true" className="flex items-center gap-1 rounded-md bg-surface-container-lowest px-3 py-1 font-label-sm text-label-sm font-semibold text-primary shadow-sm">
                <Icon name="grid_view" className="text-[14px]" />
                Asset Level
              </button>
              <UnavailableButton icon="table_rows" className="!bg-transparent !px-3 !py-1" reason="Column-level lineage is not recorded by the pipeline; only asset-level edges are available.">
                Column / Field
              </UnavailableButton>
            </div>
            <Link to="/admin/schema-migrations" className="flex h-9 items-center gap-1.5 rounded-lg bg-surface-container-lowest px-3 font-label-md text-label-md text-on-surface shadow-sm hover:bg-surface-container-low">
              <Icon name="target" className="text-[16px] text-error" />
              <span>Impact Simulation</span>
            </Link>
          </div>
        </div>

        {/* Asset browser + Interactive Lineage Canvas */}
        <div className="grid grid-cols-1 gap-space-md px-space-xl py-space-sm lg:grid-cols-[300px_minmax(0,1fr)]">
          <section aria-label="Asset browser" className="flex max-h-[360px] flex-col overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm lg:max-h-[560px]">
            <div className="flex items-center justify-between px-space-md py-space-sm">
              <h2 className="font-label-sm text-label-sm font-bold uppercase tracking-wider text-on-surface-variant">Asset Browser</h2>
              <span className="font-code-mono text-[11px] text-on-surface-variant">{assets.data ? `${fmtInt(assets.data.total)} found` : ''}</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-space-sm pb-space-sm">
              {assets.isLoading ? (
                <div className="space-y-2 p-1">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <Skeleton key={i} className="h-12" />
                  ))}
                </div>
              ) : assets.isError ? (
                <ErrorState error={assets.error} onRetry={() => assets.refetch()} />
              ) : !visibleItems.length ? (
                <EmptyState icon="search_off" title="No assets" description={dq || type || tier !== 'all' ? 'No cataloged assets match these filters.' : 'Process a file to populate the catalog.'} />
              ) : (
                <ul className="space-y-1">
                  {visibleItems.map((a) => {
                    const m = typeMeta(a.assetType);
                    const active = a.id === selectedId;
                    return (
                      <li key={a.id}>
                        <button
                          type="button"
                          onClick={() => focusAsset(a)}
                          aria-current={active ? 'true' : undefined}
                          className={cx('flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary', active ? 'bg-primary-fixed/40' : 'hover:bg-surface-container-low')}
                        >
                          <Icon name={m.icon} className={cx('mt-0.5 text-[16px]', m.iconCls)} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-body-sm text-body-sm font-semibold text-on-surface" title={a.displayName}>
                              {a.displayName}
                            </span>
                            <span className="flex items-center gap-1.5 font-code-mono text-[10px] text-on-surface-variant">
                              <span className={cx('rounded px-1 py-px font-semibold', m.badge)}>{m.label}</span>
                              <span>
                                ↑{a._count.incoming} ↓{a._count.outgoing}
                              </span>
                              {a.dataset?.name && <span className="truncate">• {a.dataset.name}</span>}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            {assets.data && assets.data.total > PAGE_SIZE && (
              <div className="px-space-md py-space-sm">
                <Pagination page={page} pageSize={PAGE_SIZE} total={assets.data.total} onPage={setPage} label="assets" />
              </div>
            )}
          </section>

          <div className="relative flex w-full flex-col overflow-hidden rounded-2xl bg-surface-container-low shadow-sm" style={{ minHeight: 560 }}>
            <div className="absolute left-4 top-4 z-20 flex flex-wrap items-center gap-2 pr-16">
              <div className="flex items-center gap-2 rounded-xl bg-surface-container-lowest/90 px-3 py-1.5 shadow-md backdrop-blur-md">
                <span className="h-2.5 w-2.5 rounded-full bg-secondary" />
                <span className="font-headline-sm text-[13px] font-semibold text-on-surface">Active Lineage View:</span>
                <span className="max-w-[280px] truncate font-code-mono text-code-mono font-medium text-primary" title={selectedNode?.qualifiedName}>
                  {selectedNode?.qualifiedName ?? '—'}
                </span>
              </div>
              {selectedNode && (
                <span className="rounded-lg bg-surface-container-lowest/80 px-2.5 py-1 font-label-sm text-[11px] text-on-surface-variant shadow-sm backdrop-blur-sm">
                  Upstream: {upstream.size} nodes • Downstream: {downstream.size} nodes
                </span>
              )}
            </div>
            <div className="h-[560px] w-full">
              {lineage.isLoading ? (
                <div className="flex h-full items-center justify-center">
                  <Spinner className="text-[32px]" />
                </div>
              ) : lineage.isError ? (
                <div className="flex h-full items-center justify-center p-space-xl">
                  <ErrorState error={lineage.error} onRetry={() => lineage.refetch()} />
                </div>
              ) : !nodes.length ? (
                <div className="flex h-full items-center justify-center">
                  <EmptyState icon="account_tree" title="No recorded lineage" description="No lineage edges have been recorded for this scope yet. Lineage is captured when a file is processed and when dashboards are published." />
                </div>
              ) : (
                <LineageGraph nodes={nodes} edges={edges} selectedId={selectedId} rootId={assetId ?? null} related={related} onSelect={setSelectedId} />
              )}
            </div>
          </div>
        </div>

        {/* Asset Detail & Inspector (Split Lower Panel) */}
        <div className="grid grid-cols-1 gap-space-lg px-space-xl py-space-md xl:grid-cols-3">
          <AssetInspector detail={detail} selectedId={selectedId} />
          <ImpactDrawer
            detail={detail.data?.asset}
            loading={detail.isLoading && !!selectedId}
            downstreamByType={downstreamByType}
            upstreamCount={upstream.size}
            downstreamCount={downstream.size}
            onSelect={setSelectedId}
            onFocus={(id) => focusAsset({ id })}
            isRoot={!!selectedId && selectedId === assetId}
          />
        </div>
      </div>
    </AdminShell>
  );
}

function StatCard({ label, icon, iconCls, loading, children }: { label: string; icon: string; iconCls: string; loading?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col justify-between rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex items-center justify-between">
        <span className="font-label-sm text-label-sm uppercase tracking-wider text-on-surface-variant">{label}</span>
        <Icon name={icon} className={cx('text-[20px]', iconCls)} />
      </div>
      <div className="my-space-xs">{loading ? <Skeleton className="h-16" /> : children}</div>
    </div>
  );
}

function AssetInspector({ detail, selectedId }: { detail: UseQueryResult<{ asset: AssetDetail }>; selectedId: string | null }) {
  const [tab, setTab] = useState<'schema' | 'metadata'>('schema');
  const a = detail.data?.asset;
  const m = a ? typeMeta(a.assetType) : null;
  const meta = (a?.metadata ?? {}) as Record<string, unknown>;
  const rules = Array.isArray(meta.rules) ? (meta.rules as Record<string, unknown>[]) : null;
  const scalars = Object.entries(meta).filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v));

  return (
    <section aria-label="Asset inspector" className="flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-2">
      {!selectedId ? (
        <EmptyState icon="ads_click" title="Select an asset" description="Click a node in the lineage graph or an asset in the browser to inspect it." />
      ) : detail.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-40" />
        </div>
      ) : detail.isError ? (
        <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
      ) : a && m ? (
        <>
          <div className="flex flex-wrap items-start justify-between gap-space-sm pb-space-sm">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-space-xs">
                <span className={cx('rounded px-2 py-0.5 font-code-mono text-[11px] font-bold', m.badge)}>{m.label}</span>
                <h2 className="break-all font-headline-md text-headline-md font-semibold text-on-surface">{a.qualifiedName}</h2>
              </div>
              <p className="mt-1 max-w-2xl font-body-md text-body-md text-on-surface-variant">
                {a.description ?? (
                  <>
                    {a.displayName}
                    {a.dataset ? ` — registered for dataset “${a.dataset.name}”.` : ' — shared warehouse object.'}
                  </>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-space-sm">
              <div className="flex items-center gap-1 rounded-lg bg-surface-container-low px-3 py-1.5 font-code-mono text-[12px] text-on-surface-variant">
                <Icon name="view_column" className="text-[16px] text-outline" />
                <span>
                  Columns: <strong>{a.columns.length}</strong>
                </span>
              </div>
              <div className="flex items-center gap-1 rounded-lg bg-surface-container-low px-3 py-1.5 font-code-mono text-[12px] text-on-surface-variant">
                <Icon name="schedule" className="text-[16px] text-secondary" />
                <span>
                  Updated: <strong>{fmtDateTime(a.updatedAt)}</strong>
                </span>
              </div>
            </div>
          </div>
          <AssetLinks a={a} />
          <div className="flex items-center justify-between" role="tablist" aria-label="Asset details">
            <div className="flex items-center gap-space-md">
              {(
                [
                  ['schema', `Schema (${a.columns.length})`],
                  ['metadata', `Recorded Metadata (${Object.keys(meta).length})`],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={tab === k}
                  onClick={() => setTab(k)}
                  className={cx('pb-2 font-label-md text-label-md', tab === k ? 'font-bold text-primary shadow-[inset_0_-2px_0_0_currentColor]' : 'text-on-surface-variant hover:text-on-surface')}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="flex items-center gap-1 font-code-mono text-[11px] font-semibold text-on-surface-variant">
              <Icon name="info" className="text-[14px]" />
              Source: pipeline &amp; publish records
            </span>
          </div>
          {tab === 'schema' ? (
            a.columns.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="bg-surface-container-low font-label-sm text-[11px] uppercase tracking-wider text-on-surface-variant">
                      <th className="rounded-l-lg px-3 py-2.5">#</th>
                      <th className="px-3 py-2.5">Column Name</th>
                      <th className="px-3 py-2.5">Data Type</th>
                      <th className="px-3 py-2.5">Constraint</th>
                      <th className="rounded-r-lg px-3 py-2.5">Description</th>
                    </tr>
                  </thead>
                  <tbody className="font-body-sm text-body-sm text-on-surface">
                    {a.columns.map((c) => (
                      <tr key={c.id} className="transition-colors hover:bg-surface-container-low/60">
                        <td className="px-3 py-3 font-code-mono text-[12px] text-on-surface-variant">{c.position}</td>
                        <td className="px-3 py-3 font-code-mono text-[13px] font-semibold text-on-surface">{c.name}</td>
                        <td className="px-3 py-3 font-code-mono text-[12px] uppercase text-on-surface-variant">{c.dataType}</td>
                        <td className="px-3 py-3">
                          {c.nullable ? (
                            <span className="rounded bg-surface-container px-2 py-0.5 font-code-mono text-[11px] text-on-surface-variant">NULLABLE</span>
                          ) : (
                            <span className="rounded bg-primary-fixed px-2 py-0.5 font-code-mono text-[11px] font-semibold text-on-primary-fixed">NOT NULL</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-on-surface-variant">{c.description ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState icon="view_column" title="No columns recorded" description={`Column metadata is not recorded for ${m.label.toLowerCase()} assets.`} />
            )
          ) : (
            <div className="flex flex-col gap-space-md">
              {scalars.length > 0 && (
                <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {scalars.map(([k, v]) => (
                    <div key={k} className="rounded-lg bg-surface-container-low px-3 py-2">
                      <dt className="font-label-sm text-[11px] uppercase tracking-wider text-on-surface-variant">{k}</dt>
                      <dd className="break-all font-code-mono text-[12px] text-on-surface">{typeof v === 'number' ? v.toLocaleString() : String(v)}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {rules && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <caption className="pb-2 text-left font-label-sm text-label-sm font-bold uppercase tracking-wider text-on-surface-variant">Transformation rules ({rules.length})</caption>
                    <thead>
                      <tr className="bg-surface-container-low font-label-sm text-[11px] uppercase tracking-wider text-on-surface-variant">
                        <th className="rounded-l-lg px-3 py-2">Rule Type</th>
                        <th className="px-3 py-2">Column</th>
                        <th className="rounded-r-lg px-3 py-2">Rule ID</th>
                      </tr>
                    </thead>
                    <tbody className="font-body-sm text-body-sm">
                      {rules.map((r, i) => (
                        <tr key={String(r.id ?? i)} className="hover:bg-surface-container-low/60">
                          <td className="px-3 py-2 font-code-mono text-[12px] font-semibold text-primary">{String(r.ruleType ?? '—')}</td>
                          <td className="px-3 py-2 font-code-mono text-[12px]">{String(r.columnName ?? '—')}</td>
                          <td className="px-3 py-2 font-code-mono text-[11px] text-on-surface-variant">{String(r.id ?? '—').slice(0, 8)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div>
                <div className="pb-1 font-label-sm text-label-sm font-bold uppercase tracking-wider text-on-surface-variant">Raw metadata JSON</div>
                <pre className="max-h-72 overflow-auto rounded-lg bg-inverse-surface p-space-md font-code-mono text-[12px] text-inverse-on-surface">{JSON.stringify(meta, null, 2)}</pre>
              </div>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}

function AssetLinks({ a }: { a: AssetDetail }) {
  const meta = (a.metadata ?? {}) as Record<string, unknown>;
  const links: { to: string; label: string; icon: string }[] = [];
  if (a.dataset) links.push({ to: `/app/analysis/${a.dataset.id}`, label: `Dataset: ${a.dataset.name}`, icon: 'dataset' });
  if (a.assetType === 'DASHBOARD' && typeof meta.dashboardId === 'string') links.push({ to: `/app/dashboards/${meta.dashboardId}`, label: 'Open dashboard', icon: 'insights' });
  if (a.assetType === 'WIDGET' && typeof meta.widgetId === 'string') links.push({ to: `/admin/widget-patches/${meta.widgetId}`, label: 'Inspect widget mapping', icon: 'healing' });
  if (a.assetType === 'MATERIALIZED_VIEW') links.push({ to: `/admin/materialized-views/${a.qualifiedName}`, label: 'Materialized view DDL', icon: 'view_timeline' });
  if (['TABLE', 'VIEW', 'MATERIALIZED_VIEW'].includes(a.assetType)) links.push({ to: '/admin/schema', label: 'Database schema', icon: 'database' });
  const jobId = [...a.incoming, ...a.outgoing].find((e) => e.jobId)?.jobId;
  if (jobId) links.push({ to: `/admin/pipelines/${jobId}`, label: 'Recording pipeline job', icon: 'conversion_path' });
  if (!links.length) return null;
  return (
    <div className="flex flex-wrap gap-space-sm">
      {links.map((l) => (
        <Link key={l.to} to={l.to} className="flex items-center gap-1 rounded-lg bg-surface-container-low px-3 py-1.5 font-label-md text-label-md text-primary hover:bg-surface-container">
          <Icon name={l.icon} className="text-[16px]" />
          {l.label}
          <Icon name="arrow_forward" className="text-[14px]" />
        </Link>
      ))}
    </div>
  );
}

function ImpactDrawer({
  detail,
  loading,
  downstreamByType,
  upstreamCount,
  downstreamCount,
  onSelect,
  onFocus,
  isRoot,
}: {
  detail?: AssetDetail;
  loading: boolean;
  downstreamByType: Record<string, number>;
  upstreamCount: number;
  downstreamCount: number;
  onSelect: (id: string) => void;
  onFocus: (id: string) => void;
  isRoot: boolean;
}) {
  const canSimulate = detail && ['TABLE', 'VIEW', 'MATERIALIZED_VIEW'].includes(detail.assetType);
  return (
    <section aria-label="Impact analysis" className="flex flex-col justify-between gap-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div>
        <div className="flex items-center justify-between pb-space-sm">
          <div className="flex items-center gap-space-xs">
            <Icon name="device_hub" className="text-[20px] text-primary" />
            <h2 className="font-headline-sm text-headline-sm font-semibold text-on-surface">Impact Analysis</h2>
          </div>
          <span className="rounded-full bg-secondary-fixed px-2 py-0.5 font-code-mono text-[11px] font-semibold text-on-secondary-fixed">{downstreamCount} DOWNSTREAM</span>
        </div>
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-20" />
            <Skeleton className="h-24" />
          </div>
        ) : !detail ? (
          <p className="font-body-sm text-body-sm text-on-surface-variant">Select an asset to see its recorded upstream sources and downstream dependents.</p>
        ) : (
          <>
            <div className="mb-space-md rounded-xl bg-surface-container-low p-3.5">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-label-sm text-label-sm font-bold uppercase tracking-wider text-on-surface">Simulate Schema Change</span>
                <Icon name="help" className="text-[16px] text-outline" label="Simulations use static DDL parsing and catalog dependencies; SQL is never executed." />
              </div>
              <p className="mb-3 font-body-sm text-body-sm text-on-surface-variant">
                {canSimulate ? (
                  <>
                    Analyze how altering <strong className="font-code-mono text-primary">{detail.qualifiedName}</strong> affects views, widgets and dashboards. Proposed SQL is analyzed, never executed.
                  </>
                ) : (
                  'Schema change simulation applies to warehouse tables and views. Select a TABLE, VIEW or MATERIALIZED VIEW asset.'
                )}
              </p>
              {canSimulate ? (
                <Link to="/admin/schema-migrations" className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 font-label-md text-label-md text-on-primary shadow-sm transition-colors hover:bg-primary-container">
                  <Icon name="play_arrow" className="text-[16px]" />
                  Open Impact Simulation
                </Link>
              ) : (
                <Button variant="secondary" className="w-full" disabled icon="play_arrow">
                  Open Impact Simulation
                </Button>
              )}
            </div>

            <div className="mb-space-md space-y-space-xs">
              <div className="flex items-center justify-between font-label-sm text-label-sm font-bold uppercase tracking-wider text-on-surface-variant">
                <span>Direct Upstream Sources</span>
                <span className="font-code-mono text-[11px] text-primary">{detail.incoming.length} direct • {upstreamCount} total</span>
              </div>
              {detail.incoming.length ? (
                detail.incoming.map((e) => (
                  <EdgeRow key={e.id} id={e.source.id} name={e.source.displayName} type={e.source.assetType} edgeType={e.edgeType} meta={e.metadata} onSelect={onSelect} />
                ))
              ) : (
                <p className="rounded-lg bg-surface-container p-2.5 font-body-sm text-body-sm text-on-surface-variant">No upstream sources recorded (root asset).</p>
              )}
            </div>

            <div className="space-y-space-xs">
              <div className="flex items-center justify-between font-label-sm text-label-sm font-bold uppercase tracking-wider text-on-surface-variant">
                <span>Downstream Dependents</span>
                <span className="font-code-mono text-[11px] text-secondary">{detail.outgoing.length} direct</span>
              </div>
              <div className="grid grid-cols-2 gap-2 font-body-sm text-body-sm">
                <CountTile label="Dashboards" value={downstreamByType.DASHBOARD ?? 0} sub="in scope" />
                <CountTile label="Widgets" value={downstreamByType.WIDGET ?? 0} sub="in scope" />
                <div className="col-span-2 flex items-center justify-between rounded-lg bg-surface-container p-2.5">
                  <div className="flex items-center gap-2">
                    <Icon name="layers" className="text-[16px] text-secondary" />
                    <span className="font-body-sm text-[12px] text-on-surface">Tables, Views &amp; Materialized Views</span>
                  </div>
                  <span className="font-code-mono text-[12px] font-bold text-on-surface">{(downstreamByType.TABLE ?? 0) + (downstreamByType.VIEW ?? 0) + (downstreamByType.MATERIALIZED_VIEW ?? 0)}</span>
                </div>
              </div>
              {detail.outgoing.map((e) => (
                <EdgeRow key={e.id} id={e.target.id} name={e.target.displayName} type={e.target.assetType} edgeType={e.edgeType} meta={e.metadata} onSelect={onSelect} />
              ))}
            </div>
          </>
        )}
      </div>
      <div className="flex items-center justify-between pt-space-sm font-body-sm text-body-sm">
        {detail && !isRoot ? (
          <button type="button" onClick={() => onFocus(detail.id)} className="flex items-center gap-1 font-label-md text-label-md text-primary hover:underline">
            <span>Re-center lineage on this asset</span>
            <Icon name="arrow_forward" className="text-[14px]" />
          </button>
        ) : (
          <span className="font-label-md text-label-md text-on-surface-variant">{isRoot ? 'Lineage centered on this asset' : ''}</span>
        )}
        <span className="font-code-mono text-[11px] text-on-surface-variant">Recorded lineage only</span>
      </div>
    </section>
  );
}

function CountTile({ label, value, sub }: { label: string; value: number; sub: string }) {
  return (
    <div className="flex flex-col justify-between rounded-lg bg-surface-container p-2.5">
      <span className="font-label-sm text-label-sm uppercase tracking-wider text-on-surface-variant">{label}</span>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="font-headline-sm text-headline-sm font-bold text-on-surface">{value}</span>
        <span className="text-[11px] text-on-surface-variant">{sub}</span>
      </div>
    </div>
  );
}

function EdgeRow({ id, name, type, edgeType, meta, onSelect }: { id: string; name: string; type: string; edgeType: string; meta: Record<string, unknown> | null; onSelect: (id: string) => void }) {
  const m = typeMeta(type);
  const rows = meta && typeof meta.rows === 'number' ? meta.rows : null;
  return (
    <button type="button" onClick={() => onSelect(id)} className="flex w-full items-center justify-between gap-2 rounded-lg bg-surface-container p-2.5 text-left font-body-sm text-body-sm hover:bg-surface-container-high focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
      <span className="flex min-w-0 items-center gap-2">
        <Icon name={m.icon} className={cx('text-[16px]', m.iconCls)} />
        <span className="truncate font-code-mono text-[12px] text-on-surface" title={name}>
          {name}
        </span>
      </span>
      <span className="shrink-0 text-right text-[11px] text-on-surface-variant">
        {edgeType.replace(/_/g, ' ').toLowerCase()}
        {rows !== null && <span className="block font-code-mono">{rows.toLocaleString()} rows</span>}
      </span>
    </button>
  );
}
