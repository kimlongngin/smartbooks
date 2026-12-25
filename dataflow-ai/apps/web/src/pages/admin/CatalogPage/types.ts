/** Response shapes of /api/v1/admin/catalog/* (apps/api/src/routes/admin/catalog.ts). */

export type AssetType = 'FILE' | 'STAGING' | 'TRANSFORMATION' | 'TABLE' | 'VIEW' | 'MATERIALIZED_VIEW' | 'DASHBOARD' | 'WIDGET' | (string & {});

export interface CatalogAssetBase {
  id: string;
  assetType: AssetType;
  qualifiedName: string;
  displayName: string;
  datasetId: string | null;
  ownerId: string | null;
  description: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogAssetListItem extends CatalogAssetBase {
  _count: { columns: number; incoming: number; outgoing: number };
  dataset: { name: string } | null;
}

export interface AssetsResponse {
  items: CatalogAssetListItem[];
  total: number;
  page: number;
  pageSize: number;
  byType: { assetType: string; _count: number }[];
}

export interface LineageAsset extends CatalogAssetBase {
  _count: { columns: number };
}

export interface LineageEdgeDto {
  id: string;
  source: string;
  target: string;
  type: string;
  metadata: Record<string, unknown> | null;
}

export interface LineageResponse {
  nodes: LineageAsset[];
  edges: LineageEdgeDto[];
}

export interface CatalogColumn {
  id: string;
  name: string;
  dataType: string;
  nullable: boolean;
  position: number;
  description: string | null;
}

interface EdgeRef {
  id: string;
  sourceAssetId: string;
  targetAssetId: string;
  edgeType: string;
  jobId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface AssetDetail extends CatalogAssetBase {
  columns: CatalogColumn[];
  dataset: { id: string; name: string; ownerId: string } | null;
  incoming: (EdgeRef & { source: { id: string; displayName: string; assetType: AssetType } })[];
  outgoing: (EdgeRef & { target: { id: string; displayName: string; assetType: AssetType } })[];
}

/** Visual + layering metadata per asset type (left-to-right pipeline order). */
export const TYPE_META: Record<string, { label: string; icon: string; badge: string; iconCls: string; tier: string; layer: number; dot: string }> = {
  FILE: { label: 'FILE', icon: 'description', badge: 'bg-secondary-fixed text-on-secondary-fixed', iconCls: 'text-outline', tier: 'Raw Upload', layer: 0, dot: 'bg-outline' },
  STAGING: { label: 'STAGING', icon: 'inventory_2', badge: 'bg-surface-container text-on-surface-variant', iconCls: 'text-outline', tier: 'Staging', layer: 1, dot: 'bg-outline-variant' },
  TRANSFORMATION: { label: 'TRANSFORM', icon: 'precision_manufacturing', badge: 'bg-primary-fixed text-on-primary-fixed', iconCls: 'text-primary', tier: 'ETL Transformation', layer: 2, dot: 'bg-primary-fixed-dim' },
  TABLE: { label: 'TABLE', icon: 'table_chart', badge: 'bg-primary-fixed text-on-primary-fixed', iconCls: 'text-primary', tier: 'Warehouse Tables', layer: 3, dot: 'bg-primary' },
  VIEW: { label: 'VIEW', icon: 'visibility', badge: 'bg-surface-container text-on-surface-variant', iconCls: 'text-secondary', tier: 'Reporting Views', layer: 4, dot: 'bg-secondary' },
  MATERIALIZED_VIEW: { label: 'MATERIALIZED', icon: 'layers', badge: 'bg-secondary-fixed text-on-secondary-fixed', iconCls: 'text-secondary', tier: 'Aggregates', layer: 4, dot: 'bg-secondary' },
  DASHBOARD: { label: 'DASHBOARD', icon: 'insights', badge: 'bg-primary-fixed text-on-primary-fixed', iconCls: 'text-primary', tier: 'Dashboards', layer: 5, dot: 'bg-primary' },
  WIDGET: { label: 'WIDGET', icon: 'widgets', badge: 'bg-surface-container text-on-surface-variant', iconCls: 'text-tertiary', tier: 'Widgets', layer: 6, dot: 'bg-tertiary' },
};

export const ASSET_TYPES = ['FILE', 'STAGING', 'TRANSFORMATION', 'TABLE', 'VIEW', 'MATERIALIZED_VIEW', 'DASHBOARD', 'WIDGET'] as const;

export const typeMeta = (t: string) =>
  TYPE_META[t] ?? { label: t, icon: 'category', badge: 'bg-surface-container text-on-surface-variant', iconCls: 'text-outline', tier: t, layer: 3, dot: 'bg-outline' };

/** Tier groups for the segmented filter (client-side grouping of asset types). */
export const TIERS: { key: string; label: string; types: string[] | null }[] = [
  { key: 'all', label: 'All Tiers', types: null },
  { key: 'raw', label: 'Raw / Staging', types: ['FILE', 'STAGING', 'TRANSFORMATION'] },
  { key: 'warehouse', label: 'Warehouse', types: ['TABLE', 'VIEW', 'MATERIALIZED_VIEW'] },
  { key: 'consumers', label: 'Consumers', types: ['DASHBOARD', 'WIDGET'] },
];

/** Short human summary of recorded metadata for node cards. */
export function metaSummary(a: { assetType: string; metadata: Record<string, unknown> | null; _count?: { columns: number } }): string {
  const m = a.metadata ?? {};
  const parts: string[] = [];
  if (typeof m.rows === 'number') parts.push(`${m.rows.toLocaleString()} rows`);
  if (Array.isArray(m.rules)) parts.push(`${m.rules.length} rule${m.rules.length === 1 ? '' : 's'}`);
  if (typeof m.sizeBytes === 'number') parts.push(`${(m.sizeBytes / 1024).toFixed(0)} KB`);
  if (typeof m.type === 'string' && a.assetType === 'WIDGET') parts.push(m.type);
  if (a._count?.columns) parts.push(`${a._count.columns} cols`);
  if (typeof m.schema === 'string' && !parts.length) parts.push(`schema ${m.schema}`);
  return parts.join(' • ') || '—';
}

/** Collect ids reachable upstream / downstream of `id` over the given edges. */
export function traverse(id: string, edges: { source: string; target: string }[], dir: 'up' | 'down') {
  const seen = new Set<string>();
  const q = [id];
  while (q.length) {
    const cur = q.shift()!;
    for (const e of edges) {
      const from = dir === 'down' ? e.source : e.target;
      const to = dir === 'down' ? e.target : e.source;
      if (from === cur && !seen.has(to) && to !== id) {
        seen.add(to);
        q.push(to);
      }
    }
  }
  return seen;
}
