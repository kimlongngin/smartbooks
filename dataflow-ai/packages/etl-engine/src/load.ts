import type pg from 'pg';
import type { SalesCanonicalField } from '@dataflow/shared';
import { SALES_CANONICAL_FIELDS } from '@dataflow/shared';
import type { Cell } from './parse';
import type { ColumnMeta, WorkingRow, Rejection } from './transform';
import { PLAIN_NUMBER } from './values';

const BATCH = 2000;

function cellText(v: Cell): string | null {
  if (v === null || v === undefined) return null;
  return String(v);
}

/** Writes raw extracted values into the staging table. Idempotent per dataset version. */
export async function stageRows(
  client: pg.PoolClient,
  opts: { storageKind: 'sales_3nf' | 'generic'; companyId?: string | null; datasetId: string; versionId: string; columns: ColumnMeta[]; rows: WorkingRow[] },
  onProgress?: (done: number) => Promise<void> | void,
): Promise<Map<number, number>> {
  const { storageKind, companyId = null, datasetId, versionId, columns, rows } = opts;
  const rowToStage = new Map<number, number>();
  if (storageKind === 'sales_3nf') {
    await client.query('DELETE FROM sales.stage_sales WHERE dataset_version_id = $1', [versionId]);
    const colFor = new Map<SalesCanonicalField, string>();
    for (const c of columns) if (c.canonicalField && !colFor.has(c.canonicalField)) colFor.set(c.canonicalField, c.normalizedName);
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const arrays = SALES_CANONICAL_FIELDS.map((f) => chunk.map((r) => (colFor.has(f) ? cellText(r.data[colFor.get(f)!]) : null)));
      const res = await client.query(
        `INSERT INTO sales.stage_sales (import_batch, company_id, dataset_id, dataset_version_id, source_row_number,
           retailer, retailer_id, invoice_date, region, state, city, beverage_brand,
           price_per_unit, units_sold, total_sales, operating_profit, operating_margin)
         SELECT $1, $2::uuid, $3::uuid, $4::uuid, u.* FROM unnest($5::int[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
           $11::text[], $12::text[], $13::text[], $14::text[], $15::text[], $16::text[], $17::text[]) AS u
         RETURNING stage_row_id, source_row_number`,
        [versionId, companyId, datasetId, versionId, chunk.map((r) => r.rowNumber), ...arrays],
      );
      for (const row of res.rows) rowToStage.set(row.source_row_number, Number(row.stage_row_id));
      await onProgress?.(Math.min(rows.length, i + BATCH));
    }
  } else {
    await client.query('DELETE FROM ds.stage_rows WHERE dataset_version_id = $1', [versionId]);
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const res = await client.query(
        `INSERT INTO ds.stage_rows (company_id, dataset_id, dataset_version_id, source_row_number, raw)
         SELECT $1::uuid, $2::uuid, $3::uuid, u.n, u.j FROM unnest($4::int[], $5::jsonb[]) AS u(n, j)
         RETURNING stage_row_id, source_row_number`,
        [companyId, datasetId, versionId, chunk.map((r) => r.rowNumber), chunk.map((r) => JSON.stringify(r.data))],
      );
      for (const row of res.rows) rowToStage.set(row.source_row_number, Number(row.stage_row_id));
      await onProgress?.(Math.min(rows.length, i + BATCH));
    }
  }
  return rowToStage;
}

// ───────────────────────── Sales 3NF loader ─────────────────────────

export interface SalesRecord {
  rowNumber: number;
  stageRowId: number;
  retailer: string;
  retailerSourceId: number | null;
  invoiceDate: string;
  region: string;
  state: string;
  city: string;
  brand: string;
  price: number;
  units: number;
  total: number;
  profit: number;
}

/** Lossless numeric reading: JS numbers or plain numerals only. Formatted text needs an explicit CAST rule. */
function strictNumber(v: Cell): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && PLAIN_NUMBER.test(v.trim())) return Number(v.trim());
  return null;
}
function strictText(v: Cell): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v);
  return s.trim() === '' ? null : s.trim();
}
function strictDate(v: Cell): string | null {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.trim())) {
    const s = v.trim().slice(0, 10);
    const d = new Date(`${s}T00:00:00Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
  }
  return null;
}

/**
 * Converts transformed rows to typed sales records. Rows that cannot satisfy the 3NF model
 * constraints are returned as rejections (quarantine) — values are never coerced or guessed.
 */
export function prepareSalesRecords(
  rows: WorkingRow[],
  outputColumns: { name: string; canonicalField: SalesCanonicalField | null }[],
  rowToStage: Map<number, number>,
): { records: SalesRecord[]; rejected: Rejection[] } {
  return salesRecordValidator(outputColumns)(rows, rowToStage);
}

/**
 * The row checks of prepareSalesRecords, reusable chunk by chunk. Without rowToStage (streamed
 * loads) the staging row is resolved later in SQL by (dataset_version_id, source_row_number), and
 * stageRowId is 0 in the returned records.
 */
export function salesRecordValidator(outputColumns: { name: string; canonicalField: SalesCanonicalField | null }[]) {
  const col = new Map<SalesCanonicalField, string>();
  for (const c of outputColumns) if (c.canonicalField && !col.has(c.canonicalField)) col.set(c.canonicalField, c.name);
  const g = (r: WorkingRow, f: SalesCanonicalField) => (col.has(f) ? r.data[col.get(f)!] : null);
  return (rows: WorkingRow[], rowToStage?: Map<number, number>): { records: SalesRecord[]; rejected: Rejection[] } => {
    const records: SalesRecord[] = [];
    const rejected: Rejection[] = [];
    for (const r of rows) {
      const errs: string[] = [];
      const retailer = strictText(g(r, 'retailer'));
      const region = strictText(g(r, 'region'));
      const state = strictText(g(r, 'state'));
      const city = strictText(g(r, 'city'));
      const brand = strictText(g(r, 'beverage_brand'));
      const invoiceDate = strictDate(g(r, 'invoice_date'));
      const price = strictNumber(g(r, 'price_per_unit'));
      const units = strictNumber(g(r, 'units_sold'));
      const total = strictNumber(g(r, 'total_sales'));
      const profit = strictNumber(g(r, 'operating_profit'));
      if (!retailer) errs.push('retailer is missing');
      if (!region) errs.push('region is missing');
      if (!state) errs.push('state is missing');
      if (!city) errs.push('city is missing');
      if (!brand) errs.push('beverage brand is missing');
      if (!invoiceDate) errs.push(`invoice date "${String(g(r, 'invoice_date') ?? '')}" is not an ISO date (accept DATE_STANDARDIZE)`);
      if (price === null) errs.push(`price per unit "${String(g(r, 'price_per_unit') ?? '')}" is not numeric (accept CAST)`);
      if (units === null || (units !== null && !Number.isInteger(units))) errs.push(`units sold "${String(g(r, 'units_sold') ?? '')}" is not an integer`);
      if (total === null) errs.push(`total sales "${String(g(r, 'total_sales') ?? '')}" is not numeric (accept CAST)`);
      if (profit === null) errs.push(`operating profit "${String(g(r, 'operating_profit') ?? '')}" is not numeric (accept CAST)`);
      if (price !== null && price < 0) errs.push('price per unit is negative');
      if (units !== null && units < 0) errs.push('units sold is negative');
      if (total !== null && total < 0) errs.push('total sales is negative');
      if (price !== null && units !== null && total !== null && Math.abs(total - price * units) > 0.02)
        errs.push(`ck_total_sales: total ${total} ≠ price ${price} × units ${units}`);
      const stageRowId = rowToStage ? rowToStage.get(r.rowNumber) : 0;
      if (stageRowId === undefined) errs.push('staging row not found');
      if (errs.length) {
        rejected.push({ rowNumber: r.rowNumber, reason: errs.join('; '), data: r.data });
        continue;
      }
      const sid = g(r, 'retailer_id');
      const sidNum = strictNumber(sid);
      records.push({
        rowNumber: r.rowNumber,
        stageRowId: stageRowId!,
        retailer: retailer!,
        retailerSourceId: sidNum !== null && Number.isInteger(sidNum) ? sidNum : null,
        invoiceDate: invoiceDate!,
        region: region!,
        state: state!,
        city: city!,
        brand: brand!,
        price: price!,
        units: units!,
        total: total!,
        profit: profit!,
      });
    }
    return { records, rejected };
  };
}

export interface SalesDimensions {
  /** Records whose state/region mapping is consistent; only these can be loaded. */
  records: SalesRecord[];
  rejected: Rejection[];
  retailerIds: Map<string, number>;
  cityIds: Map<string, number>;
  brandIds: Map<string, number>;
  stateIds: Map<string, number>;
}

/** Same tenant key as sales.tenant_key(): the legacy NULL company is a tenant of its own. */
const TENANT = `sales.tenant_key($1::uuid)`;

/**
 * Upserts the company's own dimension rows (region, state, city, retailer, brand) and returns their
 * ids. Every company has its own rows (005_tenant_dimensions.sql): names, the state → region
 * mapping and ids never cross companies. Run it in its own short transaction before loading facts;
 * the advisory lock is per company, so different companies never wait for each other here.
 */
export async function upsertSalesDimensions(client: pg.PoolClient, companyId: string | null, input: SalesRecord[]): Promise<SalesDimensions> {
  let records = input;
  const rejected: Rejection[] = [];
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dataflow:sales-dimensions:${companyId ?? 'none'}`]);

  const uniq = <T,>(a: T[]) => [...new Set(a)];
  const regions = uniq(records.map((r) => r.region));
  await client.query(
    `INSERT INTO sales.region(company_id, region_name) SELECT $1::uuid, unnest($2::text[])
     ON CONFLICT ((sales.tenant_key(company_id)), region_name) DO NOTHING`,
    [companyId, regions],
  );
  const regionIds = new Map<string, number>(
    (await client.query(`SELECT region_id, region_name FROM sales.region WHERE sales.tenant_key(company_id) = ${TENANT} AND region_name = ANY($2)`, [companyId, regions])).rows.map((x) => [
      x.region_name,
      x.region_id,
    ]),
  );

  // State → region must be consistent within the company (a state belongs to exactly one region)
  const existingStates = new Map<string, { id: number; region: number }>(
    (
      await client.query(`SELECT state_id, state_name, region_id FROM sales.state WHERE sales.tenant_key(company_id) = ${TENANT} AND state_name = ANY($2)`, [
        companyId,
        uniq(records.map((r) => r.state)),
      ])
    ).rows.map((x) => [x.state_name, { id: x.state_id, region: x.region_id }]),
  );
  const stateRegion = new Map<string, number>();
  for (const [name, s] of existingStates) stateRegion.set(name, s.region);
  const consistent: SalesRecord[] = [];
  for (const r of records) {
    const rid = regionIds.get(r.region)!;
    const known = stateRegion.get(r.state);
    if (known === undefined) stateRegion.set(r.state, rid);
    if (known !== undefined && known !== rid) {
      rejected.push({ rowNumber: r.rowNumber, reason: `State "${r.state}" is already mapped to a different region than "${r.region}"`, data: {} });
      continue;
    }
    consistent.push(r);
  }
  records = consistent;
  const newStates = [...stateRegion.entries()].filter(([n]) => !existingStates.has(n));
  if (newStates.length) {
    await client.query(
      `INSERT INTO sales.state(company_id, state_name, region_id) SELECT $1::uuid, u.n, u.r FROM unnest($2::text[], $3::int[]) AS u(n, r)
       ON CONFLICT ((sales.tenant_key(company_id)), state_name) DO NOTHING`,
      [companyId, newStates.map((s) => s[0]), newStates.map((s) => s[1])],
    );
  }
  const stateIds = new Map<string, number>(
    (
      await client.query(`SELECT state_id, state_name FROM sales.state WHERE sales.tenant_key(company_id) = ${TENANT} AND state_name = ANY($2)`, [
        companyId,
        uniq(records.map((r) => r.state)),
      ])
    ).rows.map((x) => [x.state_name, x.state_id]),
  );
  // Cities hang off the company's own states, so (state_id, city_name) is already tenant-scoped.
  const cityPairs = uniq(records.map((r) => `${stateIds.get(r.state)}\u0000${r.city}`)).map((k) => k.split('\u0000'));
  await client.query(
    `INSERT INTO sales.city(company_id, state_id, city_name) SELECT $1::uuid, u.s, u.n FROM unnest($2::int[], $3::text[]) AS u(s, n)
     ON CONFLICT (state_id, city_name) DO NOTHING`,
    [companyId, cityPairs.map((p) => Number(p[0])), cityPairs.map((p) => p[1])],
  );
  const cityIds = new Map<string, number>(
    (
      await client.query(
        `SELECT c.city_id, c.state_id, c.city_name FROM sales.city c JOIN unnest($1::int[], $2::text[]) u(s, n) ON c.state_id = u.s AND c.city_name = u.n`,
        [cityPairs.map((p) => Number(p[0])), cityPairs.map((p) => p[1])],
      )
    ).rows.map((x) => [`${x.state_id}\u0000${x.city_name}`, x.city_id]),
  );
  const retailers = uniq(records.map((r) => r.retailer));
  await client.query(
    `INSERT INTO sales.retailer(company_id, retailer_name) SELECT $1::uuid, unnest($2::text[])
     ON CONFLICT ((sales.tenant_key(company_id)), retailer_name) DO NOTHING`,
    [companyId, retailers],
  );
  const retailerIds = new Map<string, number>(
    (await client.query(`SELECT retailer_id, retailer_name FROM sales.retailer WHERE sales.tenant_key(company_id) = ${TENANT} AND retailer_name = ANY($2)`, [companyId, retailers])).rows.map(
      (x) => [x.retailer_name, x.retailer_id],
    ),
  );
  const brands = uniq(records.map((r) => r.brand));
  await client.query(
    `INSERT INTO sales.beverage_brand(company_id, brand_name) SELECT $1::uuid, unnest($2::text[])
     ON CONFLICT ((sales.tenant_key(company_id)), brand_name) DO NOTHING`,
    [companyId, brands],
  );
  const brandIds = new Map<string, number>(
    (await client.query(`SELECT brand_id, brand_name FROM sales.beverage_brand WHERE sales.tenant_key(company_id) = ${TENANT} AND brand_name = ANY($2)`, [companyId, brands])).rows.map(
      (x) => [x.brand_name, x.brand_id],
    ),
  );
  return { records, rejected, retailerIds, cityIds, brandIds, stateIds };
}

/**
 * Loads sales facts inside the caller's transaction. Replaces all fact rows of the dataset
 * (idempotent: re-running a load yields the same result) and rebuilds that dataset's monthly
 * aggregate in the same transaction.
 */
export async function loadSalesFacts(
  client: pg.PoolClient,
  opts: { companyId?: string | null; datasetId: string; versionId: string; dims: SalesDimensions },
  onProgress?: (done: number) => Promise<void> | void,
): Promise<{ loaded: number }> {
  const { companyId = null, datasetId, versionId } = opts;
  const { records, retailerIds, cityIds, brandIds, stateIds } = opts.dims;
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dataflow:sales:${datasetId}`]);
  await client.query('DELETE FROM sales.sale WHERE dataset_id = $1', [datasetId]);
  let loaded = 0;
  for (let i = 0; i < records.length; i += BATCH) {
    const c = records.slice(i, i + BATCH);
    const res = await client.query(
      `INSERT INTO sales.sale (company_id, dataset_id, dataset_version_id, source_stage_row_id, retailer_id, city_id, brand_id,
         invoice_date, source_retailer_id, price_per_unit, units_sold, total_sales, operating_profit)
       SELECT $1::uuid, $2::uuid, $3::uuid, u.* FROM unnest($4::bigint[], $5::int[], $6::int[], $7::int[], $8::date[], $9::bigint[],
         $10::numeric[], $11::int[], $12::numeric[], $13::numeric[]) AS u`,
      [
        companyId,
        datasetId,
        versionId,
        c.map((r) => r.stageRowId),
        c.map((r) => retailerIds.get(r.retailer)),
        c.map((r) => cityIds.get(`${stateIds.get(r.state)}\u0000${r.city}`)),
        c.map((r) => brandIds.get(r.brand)),
        c.map((r) => r.invoiceDate),
        c.map((r) => r.retailerSourceId),
        c.map((r) => r.price),
        c.map((r) => r.units),
        c.map((r) => r.total),
        c.map((r) => r.profit),
      ],
    );
    loaded += res.rowCount ?? 0;
    await onProgress?.(Math.min(records.length, i + BATCH));
  }
  await client.query('SELECT sales.rebuild_monthly_sales($1::uuid)', [datasetId]);
  return { loaded };
}

// ───────────────────────── Generic loader ─────────────────────────

export async function loadGeneric(
  client: pg.PoolClient,
  opts: { companyId?: string | null; datasetId: string; versionId: string; rows: WorkingRow[] },
  onProgress?: (done: number) => Promise<void> | void,
): Promise<{ loaded: number }> {
  const { companyId = null, datasetId, versionId, rows } = opts;
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dataflow:ds:${datasetId}`]);
  await client.query('DELETE FROM ds.dataset_rows WHERE dataset_id = $1', [datasetId]);
  let loaded = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const c = rows.slice(i, i + BATCH);
    const res = await client.query(
      `INSERT INTO ds.dataset_rows (company_id, dataset_id, dataset_version_id, source_row_number, data)
       SELECT $1::uuid, $2::uuid, $3::uuid, u.n, u.j FROM unnest($4::int[], $5::jsonb[]) AS u(n, j)`,
      [companyId, datasetId, versionId, c.map((r) => r.rowNumber), c.map((r) => JSON.stringify(r.data))],
    );
    loaded += res.rowCount ?? 0;
    await onProgress?.(Math.min(rows.length, i + BATCH));
  }
  return { loaded };
}

/** Removes staging rows of superseded versions after a successful commit. */
export async function purgeSupersededStaging(client: pg.PoolClient, storageKind: 'sales_3nf' | 'generic', datasetId: string, keepVersionId: string) {
  if (storageKind === 'sales_3nf') {
    const r = await client.query('DELETE FROM sales.stage_sales WHERE dataset_id = $1 AND dataset_version_id <> $2', [datasetId, keepVersionId]);
    return r.rowCount ?? 0;
  }
  const r = await client.query('DELETE FROM ds.stage_rows WHERE dataset_id = $1 AND dataset_version_id <> $2', [datasetId, keepVersionId]);
  return r.rowCount ?? 0;
}
