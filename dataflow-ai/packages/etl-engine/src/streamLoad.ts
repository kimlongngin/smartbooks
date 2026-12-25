import type pg from 'pg';
import type { SalesCanonicalField } from '@dataflow/shared';
import { SALES_CANONICAL_FIELDS } from '@dataflow/shared';
import { copyFrom, copyLine } from './copy';
import type { SalesRecord } from './load';
import type { ColumnMeta, Rejection, WorkingRow } from './transform';

/**
 * Streamed (large-file) staging and loading with PostgreSQL COPY.
 *
 *   EXTRACT  chunk → COPY → sales.stage_sales / ds.stage_rows        (raw landing, per version)
 *   LOAD     chunk → COPY → etl.load_sale / etl.load_rows            (validated rows, per version)
 *   PUBLISH  one short transaction: old facts out, new facts in from the load table
 *
 * Dashboards read only sales.sale / ds.dataset_rows, so nothing of a running, failed or
 * cancelled import is ever visible; the load rows of a version are removed on publish or failure.
 */

const LINES_PER_WRITE = 1000;

/** Feeds rows to COPY in blocks of lines (fewer, larger socket writes). */
async function* lines(rows: unknown[][]): AsyncGenerator<string> {
  let buf = '';
  let n = 0;
  for (const r of rows) {
    buf += copyLine(r);
    if (++n === LINES_PER_WRITE) {
      yield buf;
      buf = '';
      n = 0;
    }
  }
  if (buf) yield buf;
}

export function copyRows(client: pg.PoolClient, sql: string, rows: unknown[][]): Promise<number> {
  return rows.length ? copyFrom(client, sql, lines(rows)) : Promise.resolve(0);
}

/** Same staging rows as stageRows(), written with COPY. stage_row_id is assigned by the table. */
export async function copyStageChunk(
  client: pg.PoolClient,
  opts: { storageKind: 'sales_3nf' | 'generic'; companyId?: string | null; datasetId: string; versionId: string; columns: ColumnMeta[]; rows: WorkingRow[] },
): Promise<number> {
  const { storageKind, companyId = null, datasetId, versionId, columns, rows } = opts;
  if (storageKind === 'sales_3nf') {
    const colFor = new Map<SalesCanonicalField, string>();
    for (const c of columns) if (c.canonicalField && !colFor.has(c.canonicalField)) colFor.set(c.canonicalField, c.normalizedName);
    const fields = SALES_CANONICAL_FIELDS.map((f) => colFor.get(f));
    return copyRows(
      client,
      `COPY sales.stage_sales (import_batch, company_id, dataset_id, dataset_version_id, source_row_number,
         retailer, retailer_id, invoice_date, region, state, city, beverage_brand,
         price_per_unit, units_sold, total_sales, operating_profit, operating_margin) FROM STDIN`,
      rows.map((r) => [versionId, companyId, datasetId, versionId, r.rowNumber, ...fields.map((f) => (f === undefined ? null : r.data[f]))]),
    );
  }
  return copyRows(
    client,
    `COPY ds.stage_rows (company_id, dataset_id, dataset_version_id, source_row_number, raw) FROM STDIN`,
    rows.map((r) => [companyId, datasetId, versionId, r.rowNumber, JSON.stringify(r.data)]),
  );
}

export function copySalesLoadChunk(client: pg.PoolClient, versionId: string, records: SalesRecord[]): Promise<number> {
  return copyRows(
    client,
    `COPY etl.load_sale (dataset_version_id, source_row_number, retailer, retailer_source_id, invoice_date, region, state, city, brand,
       price_per_unit, units_sold, total_sales, operating_profit) FROM STDIN`,
    records.map((r) => [versionId, r.rowNumber, r.retailer, r.retailerSourceId, r.invoiceDate, r.region, r.state, r.city, r.brand, r.price, r.units, r.total, r.profit]),
  );
}

export function copyGenericLoadChunk(client: pg.PoolClient, versionId: string, rows: WorkingRow[]): Promise<number> {
  return copyRows(
    client,
    `COPY etl.load_rows (dataset_version_id, source_row_number, data) FROM STDIN`,
    rows.map((r) => [versionId, r.rowNumber, JSON.stringify(r.data)]),
  );
}

/** Removes a version's load rows (after publish, failure or cancel). */
export async function clearLoadRows(client: pg.PoolClient | pg.Pool, versionIds: string[]): Promise<void> {
  if (!versionIds.length) return;
  await client.query('DELETE FROM etl.load_sale WHERE dataset_version_id = ANY($1::uuid[])', [versionIds]);
  await client.query('DELETE FROM etl.load_rows WHERE dataset_version_id = ANY($1::uuid[])', [versionIds]);
}

const SAME_TENANT = (alias: string) => `sales.tenant_key(${alias}.company_id) = sales.tenant_key($2::uuid)`;

/**
 * Set-based upsertSalesDimensions() over a version's load rows, with the same rules: the company's
 * own dimension rows only; a state keeps its existing region, a new state takes the region of its
 * first row; rows that contradict it are rejected (and removed from the load table). Run it in its
 * own short transaction; the advisory lock is per company.
 */
export async function upsertSalesDimensionsFromLoad(client: pg.PoolClient, companyId: string | null, versionId: string): Promise<{ rejected: Rejection[] }> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dataflow:sales-dimensions:${companyId ?? 'none'}`]);
  const p = [versionId, companyId];
  await client.query(
    `INSERT INTO sales.region(company_id, region_name)
     SELECT DISTINCT $2::uuid, region FROM etl.load_sale WHERE dataset_version_id = $1
     ON CONFLICT ((sales.tenant_key(company_id)), region_name) DO NOTHING`,
    p,
  );
  await client.query(
    `INSERT INTO sales.state(company_id, state_name, region_id)
     SELECT $2::uuid, f.state, r.region_id
     FROM (SELECT DISTINCT ON (state) state, region FROM etl.load_sale WHERE dataset_version_id = $1 ORDER BY state, source_row_number) f
     JOIN sales.region r ON ${SAME_TENANT('r')} AND r.region_name = f.region
     ON CONFLICT ((sales.tenant_key(company_id)), state_name) DO NOTHING`,
    p,
  );
  const bad = await client.query(
    `DELETE FROM etl.load_sale l
     USING sales.state s JOIN sales.region r ON r.region_id = s.region_id
     WHERE l.dataset_version_id = $1 AND ${SAME_TENANT('s')} AND s.state_name = l.state AND r.region_name <> l.region
     RETURNING l.source_row_number, l.state, l.region`,
    p,
  );
  await client.query(
    `INSERT INTO sales.city(company_id, state_id, city_name)
     SELECT DISTINCT $2::uuid, s.state_id, l.city
     FROM etl.load_sale l JOIN sales.state s ON ${SAME_TENANT('s')} AND s.state_name = l.state
     WHERE l.dataset_version_id = $1
     ON CONFLICT (state_id, city_name) DO NOTHING`,
    p,
  );
  await client.query(
    `INSERT INTO sales.retailer(company_id, retailer_name)
     SELECT DISTINCT $2::uuid, retailer FROM etl.load_sale WHERE dataset_version_id = $1
     ON CONFLICT ((sales.tenant_key(company_id)), retailer_name) DO NOTHING`,
    p,
  );
  await client.query(
    `INSERT INTO sales.beverage_brand(company_id, brand_name)
     SELECT DISTINCT $2::uuid, brand FROM etl.load_sale WHERE dataset_version_id = $1
     ON CONFLICT ((sales.tenant_key(company_id)), brand_name) DO NOTHING`,
    p,
  );
  const rejected = bad.rows
    .sort((a, b) => a.source_row_number - b.source_row_number)
    .map((x) => ({ rowNumber: x.source_row_number, reason: `State "${x.state}" is already mapped to a different region than "${x.region}"`, data: {} }));
  return { rejected };
}

/**
 * Publishes a version's load rows as the dataset's facts inside the caller's transaction: replaces
 * all fact rows of the dataset, rebuilds its monthly aggregate and clears the load rows. Commit
 * makes the whole new version visible at once; rollback leaves the previous version untouched.
 */
export async function publishSalesFromLoad(
  client: pg.PoolClient,
  opts: { companyId?: string | null; datasetId: string; versionId: string },
): Promise<{ loaded: number }> {
  const { companyId = null, datasetId, versionId } = opts;
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dataflow:sales:${datasetId}`]);
  await client.query('DELETE FROM sales.sale WHERE dataset_id = $1', [datasetId]);
  const expected = Number((await client.query('SELECT count(*) AS n FROM etl.load_sale WHERE dataset_version_id = $1', [versionId])).rows[0].n);
  const res = await client.query(
    `INSERT INTO sales.sale (company_id, dataset_id, dataset_version_id, source_stage_row_id, retailer_id, city_id, brand_id,
       invoice_date, source_retailer_id, price_per_unit, units_sold, total_sales, operating_profit)
     SELECT $2::uuid, $3::uuid, $1::uuid, st.stage_row_id, r.retailer_id, c.city_id, b.brand_id,
       l.invoice_date, l.retailer_source_id, l.price_per_unit, l.units_sold, l.total_sales, l.operating_profit
     FROM etl.load_sale l
     JOIN sales.stage_sales st ON st.dataset_version_id = l.dataset_version_id AND st.source_row_number = l.source_row_number
     JOIN sales.state s ON ${SAME_TENANT('s')} AND s.state_name = l.state
     JOIN sales.city c ON c.state_id = s.state_id AND c.city_name = l.city
     JOIN sales.retailer r ON ${SAME_TENANT('r')} AND r.retailer_name = l.retailer
     JOIN sales.beverage_brand b ON ${SAME_TENANT('b')} AND b.brand_name = l.brand
     WHERE l.dataset_version_id = $1`,
    [versionId, companyId, datasetId],
  );
  const loaded = res.rowCount ?? 0;
  // Every load row has its staging row and dimensions by construction; a gap means a bug, not bad data.
  if (loaded !== expected) throw new Error(`Publish check failed: ${expected} validated row(s) but ${loaded} fact row(s) resolved`);
  await client.query('SELECT sales.rebuild_monthly_sales($1::uuid)', [datasetId]);
  await client.query('DELETE FROM etl.load_sale WHERE dataset_version_id = $1', [versionId]);
  return { loaded };
}

/** Generic counterpart of publishSalesFromLoad (replaces ds.dataset_rows of the dataset). */
export async function publishGenericFromLoad(
  client: pg.PoolClient,
  opts: { companyId?: string | null; datasetId: string; versionId: string },
): Promise<{ loaded: number }> {
  const { companyId = null, datasetId, versionId } = opts;
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dataflow:ds:${datasetId}`]);
  await client.query('DELETE FROM ds.dataset_rows WHERE dataset_id = $1', [datasetId]);
  const res = await client.query(
    `INSERT INTO ds.dataset_rows (company_id, dataset_id, dataset_version_id, source_row_number, data)
     SELECT $2::uuid, $3::uuid, $1::uuid, source_row_number, data FROM etl.load_rows WHERE dataset_version_id = $1`,
    [versionId, companyId, datasetId],
  );
  await client.query('DELETE FROM etl.load_rows WHERE dataset_version_id = $1', [versionId]);
  return { loaded: res.rowCount ?? 0 };
}

/**
 * Writes quarantined rows to app.rejected_records with COPY (the table's own defaults fill id and
 * created_at). Same rows as prisma.rejectedRecord.createMany, several times faster for dirty files.
 */
export function copyRejections(client: pg.PoolClient, opts: { jobId: string; datasetId: string; stage: string; rejections: Rejection[] }): Promise<number> {
  const { jobId, datasetId, stage, rejections } = opts;
  return copyRows(
    client,
    `COPY app.rejected_records (job_id, dataset_id, row_number, stage, reason, raw_data) FROM STDIN`,
    rejections.map((r) => [jobId, datasetId, r.rowNumber, stage, r.reason, JSON.stringify(r.data ?? {})]),
  );
}
