import type { PrismaClient } from '@dataflow/database';
import type pg from 'pg';

/**
 * Records system-observed lineage after a successful run:
 *   Uploaded File → Staging Table → Transformation → PostgreSQL Table → Reporting View → Dashboard → Widgets
 * Only objects that this system created/used are recorded — nothing is inferred for external systems.
 */
export async function registerLineage(
  prisma: PrismaClient,
  pool: pg.Pool,
  opts: {
    jobId: string;
    datasetId: string;
    companyId?: string | null;
    ownerId: string;
    file: { id: string; originalName: string; sizeBytes: bigint; extension: string };
    storageKind: 'sales_3nf' | 'generic';
    versionId: string;
    appliedRules: { id: string; ruleType: string; columnName: string | null }[];
    dashboard: { id: string; title: string; widgets: { id: string; key: string; title: string; type: string; sourceObject: string }[] };
    rowCounts: { staged: number; loaded: number; rejected: number };
  },
) {
  const asset = async (assetType: string, qualifiedName: string, displayName: string, extra: { datasetId?: string | null; metadata?: object; description?: string } = {}) =>
    prisma.catalogAsset.upsert({
      where: { qualifiedName },
      update: {
        displayName,
        companyId: extra.datasetId ? opts.companyId ?? null : null,
        metadata: extra.metadata ?? {},
        ...(extra.description ? { description: extra.description } : {}),
      },
      create: {
        assetType,
        qualifiedName,
        displayName,
        datasetId: extra.datasetId ?? null,
        companyId: extra.datasetId ? opts.companyId ?? null : null,
        ownerId: extra.datasetId ? opts.ownerId : null,
        description: extra.description,
        metadata: extra.metadata ?? {},
      },
    });
  const edge = async (sourceAssetId: string, targetAssetId: string, edgeType: string, metadata: object = {}) =>
    prisma.lineageEdge.upsert({
      where: { sourceAssetId_targetAssetId_edgeType: { sourceAssetId, targetAssetId, edgeType } },
      update: { jobId: opts.jobId, metadata },
      create: { sourceAssetId, targetAssetId, edgeType, jobId: opts.jobId, metadata },
    });

  const { datasetId } = opts;
  const file = await asset('FILE', `file:${opts.file.id}`, opts.file.originalName, {
    datasetId,
    metadata: { sizeBytes: Number(opts.file.sizeBytes), extension: opts.file.extension },
  });
  const stagingTable = opts.storageKind === 'sales_3nf' ? 'sales.stage_sales' : 'ds.stage_rows';
  const staging = await asset('STAGING', `staging:${stagingTable}:${datasetId}`, `${stagingTable} (dataset staging)`, {
    datasetId,
    metadata: { table: stagingTable, versionId: opts.versionId, rows: opts.rowCounts.staged },
  });
  const transform = await asset('TRANSFORMATION', `transform:${datasetId}`, 'Transformation rules', {
    datasetId,
    metadata: { versionId: opts.versionId, rules: opts.appliedRules, rejectedRows: opts.rowCounts.rejected },
  });
  await edge(file.id, staging.id, 'STAGED_AS', { rows: opts.rowCounts.staged });
  await edge(staging.id, transform.id, 'TRANSFORMED_BY');

  const objects =
    opts.storageKind === 'sales_3nf'
      ? { table: 'sales.sale', views: ['sales.v_sale_detail', 'sales.monthly_sales_agg', 'sales.v_monthly_sales'] }
      : { table: 'ds.dataset_rows', views: [] as string[] };
  const tableAsset = await asset('TABLE', objects.table, objects.table, { metadata: { schema: objects.table.split('.')[0] } });
  await syncCatalogColumns(prisma, pool, tableAsset.id, objects.table);
  await edge(transform.id, tableAsset.id, 'LOADED_INTO', { datasetId, rows: opts.rowCounts.loaded });

  const viewAssets = new Map<string, string>();
  for (const v of objects.views) {
    const a = await asset(v.endsWith('_agg') ? 'TABLE' : 'VIEW', v, v, { metadata: { schema: 'sales' } });
    await syncCatalogColumns(prisma, pool, a.id, v);
    viewAssets.set(v, a.id);
  }
  if (opts.storageKind === 'sales_3nf') {
    await edge(tableAsset.id, viewAssets.get('sales.v_sale_detail')!, 'AGGREGATED_INTO');
    await edge(tableAsset.id, viewAssets.get('sales.monthly_sales_agg')!, 'AGGREGATED_INTO');
    await edge(viewAssets.get('sales.monthly_sales_agg')!, viewAssets.get('sales.v_monthly_sales')!, 'AGGREGATED_INTO');
  }

  const dash = await asset('DASHBOARD', `dashboard:${opts.dashboard.id}`, opts.dashboard.title, { datasetId, metadata: { dashboardId: opts.dashboard.id } });
  // Remove stale widget assets of this dashboard (widgets are regenerated on re-run)
  await prisma.catalogAsset.deleteMany({ where: { assetType: 'WIDGET', qualifiedName: { startsWith: `widget:${opts.dashboard.id}:` } } });
  const sources = opts.storageKind === 'sales_3nf' ? ['sales.v_sale_detail', 'sales.v_monthly_sales'] : ['ds.dataset_rows'];
  for (const s of sources) {
    const srcId = viewAssets.get(s) ?? tableAsset.id;
    await edge(srcId, dash.id, 'VISUALIZED_BY', { datasetId });
  }
  for (const w of opts.dashboard.widgets) {
    const wa = await asset('WIDGET', `widget:${opts.dashboard.id}:${w.key}`, w.title, { datasetId, metadata: { widgetId: w.id, type: w.type, sourceObject: w.sourceObject } });
    await edge(dash.id, wa.id, 'CONTAINS');
  }
}

async function syncCatalogColumns(prisma: PrismaClient, pool: pg.Pool, assetId: string, qualified: string) {
  const [schema, name] = qualified.split('.');
  const { rows } = await pool.query(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS data_type, NOT a.attnotnull AS nullable, a.attnum AS position
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
    [schema, name],
  );
  for (const r of rows) {
    await prisma.catalogColumn.upsert({
      where: { assetId_name: { assetId, name: r.name } },
      update: { dataType: r.data_type, nullable: r.nullable, position: r.position },
      create: { assetId, name: r.name, dataType: r.data_type, nullable: r.nullable, position: r.position },
    });
  }
}
