import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import type pg from 'pg';
import type { Prisma as P } from '@dataflow/database';
import { prisma, HttpError } from './core';

export interface EntryField {
  name: string;
  label: string;
  sourceName: string;
  inferredType: string;
  inputType: 'text' | 'number' | 'integer' | 'date' | 'boolean';
  required: boolean;
  canonicalField: string | null;
  sampleValues: string[];
}

export interface InsertResult {
  inserted: number;
  rejectedCount: number;
  rejected: { rowNumber: number; reason: string }[];
  newRowCount: number;
}

const SALES_3NF_FIELDS: { canonical: string; label: string; inputType: EntryField['inputType']; required: boolean; example: string | number }[] = [
  { canonical: 'invoice_date', label: 'Invoice Date', inputType: 'date', required: true, example: '2026-01-15' },
  { canonical: 'retailer', label: 'Retailer', inputType: 'text', required: true, example: 'Walmart' },
  { canonical: 'retailer_id', label: 'Retailer ID (optional)', inputType: 'integer', required: false, example: 1185732 },
  { canonical: 'region', label: 'Region', inputType: 'text', required: true, example: 'Northeast' },
  { canonical: 'state', label: 'State', inputType: 'text', required: true, example: 'New York' },
  { canonical: 'city', label: 'City', inputType: 'text', required: true, example: 'New York' },
  { canonical: 'beverage_brand', label: 'Beverage Brand', inputType: 'text', required: true, example: 'Coca-Cola' },
  { canonical: 'price_per_unit', label: 'Price per Unit ($)', inputType: 'number', required: true, example: 0.5 },
  { canonical: 'units_sold', label: 'Units Sold', inputType: 'integer', required: true, example: 1200 },
  { canonical: 'total_sales', label: 'Total Sales ($)', inputType: 'number', required: true, example: 600 },
  { canonical: 'operating_profit', label: 'Operating Profit ($)', inputType: 'number', required: true, example: 180 },
];

function mapInputType(inferred: string): EntryField['inputType'] {
  const t = inferred.toLowerCase();
  if (t === 'integer' || t === 'int') return 'integer';
  if (['number', 'numeric', 'float', 'decimal', 'currency', 'percentage'].includes(t)) return 'number';
  if (t === 'date' || t === 'datetime' || t === 'timestamp') return 'date';
  if (t === 'boolean' || t === 'bool') return 'boolean';
  return 'text';
}

function humanizeHeader(s: string): string {
  return s
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (m) => m.toUpperCase())
    .trim();
}

export async function getDatasetEntrySchema(datasetId: string) {
  const ds = await prisma.dataset.findUniqueOrThrow({
    where: { id: datasetId },
    include: { columns: { orderBy: { position: 'asc' } } },
  });

  if (ds.storageKind === 'sales_3nf') {
    const colByCanonical = new Map(ds.columns.filter((c) => c.canonicalField).map((c) => [c.canonicalField!, c]));
    const fields: EntryField[] = SALES_3NF_FIELDS.map((sf) => {
      const col = colByCanonical.get(sf.canonical);
      const samples = Array.isArray(col?.sampleValues) ? (col!.sampleValues as unknown[]).map((v) => String(v ?? '')).filter(Boolean).slice(0, 8) : [];
      return {
        name: sf.canonical,
        label: sf.label,
        sourceName: col?.sourceName ?? sf.label,
        inferredType: sf.inputType,
        inputType: sf.inputType,
        required: sf.required,
        canonicalField: sf.canonical,
        sampleValues: samples,
      };
    });
    return {
      dataset: { id: ds.id, name: ds.name, storageKind: ds.storageKind, rowCount: ds.rowCount },
      fields,
    };
  }

  const fields: EntryField[] = ds.columns.map((c) => ({
    name: c.normalizedName,
    label: c.sourceName || humanizeHeader(c.normalizedName),
    sourceName: c.sourceName,
    inferredType: c.inferredType,
    inputType: mapInputType(c.inferredType),
    required: c.nullCount === 0 && ds.rowCount > 0,
    canonicalField: c.canonicalField,
    sampleValues: Array.isArray(c.sampleValues) ? (c.sampleValues as unknown[]).map((v) => String(v ?? '')).filter(Boolean).slice(0, 8) : [],
  }));

  return {
    dataset: { id: ds.id, name: ds.name, storageKind: ds.storageKind ?? 'generic', rowCount: ds.rowCount },
    fields,
  };
}

export async function generateDatasetExcelTemplate(datasetId: string): Promise<{ buffer: Buffer; filename: string }> {
  const { dataset, fields } = await getDatasetEntrySchema(datasetId);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AutoBooks BI';
  wb.created = new Date();

  const dataSheet = wb.addWorksheet('Data_Import', { views: [{ state: 'frozen', ySplit: 1 }] });
  dataSheet.columns = fields.map((f) => ({
    header: f.sourceName || f.label,
    key: f.name,
    width: Math.max(16, Math.min(34, (f.sourceName || f.label).length + 6)),
  }));

  // Style header row
  const headerRow = dataSheet.getRow(1);
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = { bottom: { style: 'medium', color: { argb: 'FF312E81' } } };
  });

  // Add 1 helpful example row (users can overwrite or append below)
  const exampleObj: Record<string, unknown> = {};
  for (const f of fields) {
    const salesEx = SALES_3NF_FIELDS.find((s) => s.canonical === f.name)?.example;
    if (salesEx !== undefined) {
      exampleObj[f.name] = salesEx;
    } else if (f.sampleValues.length > 0) {
      const raw = f.sampleValues[0];
      if (f.inputType === 'number' || f.inputType === 'integer') {
        const n = Number(String(raw).replace(/[$,%\s]/g, ''));
        exampleObj[f.name] = Number.isFinite(n) ? n : 100;
      } else {
        exampleObj[f.name] = raw;
      }
    } else if (f.inputType === 'date') {
      exampleObj[f.name] = new Date().toISOString().slice(0, 10);
    } else if (f.inputType === 'integer') {
      exampleObj[f.name] = 10;
    } else if (f.inputType === 'number') {
      exampleObj[f.name] = 100.0;
    } else if (f.inputType === 'boolean') {
      exampleObj[f.name] = true;
    } else {
      exampleObj[f.name] = `Sample ${f.label}`;
    }
  }
  const exRow = dataSheet.addRow(exampleObj);
  exRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
  });

  // Sheet 2: Instructions & Column Guide
  const infoSheet = wb.addWorksheet('Instructions');
  infoSheet.columns = [
    { header: 'Column Header', key: 'header', width: 26 },
    { header: 'Database Field', key: 'field', width: 24 },
    { header: 'Expected Type', key: 'type', width: 16 },
    { header: 'Required', key: 'req', width: 12 },
    { header: 'Example Values', key: 'samples', width: 38 },
  ];
  const ih = infoSheet.getRow(1);
  ih.height = 24;
  ih.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  });
  for (const f of fields) {
    infoSheet.addRow({
      header: f.sourceName || f.label,
      field: f.name,
      type: f.inputType.toUpperCase(),
      req: f.required ? 'YES' : 'Optional',
      samples: f.sampleValues.slice(0, 4).join(', ') || String(exampleObj[f.name] ?? ''),
    });
  }
  infoSheet.addRow({});
  infoSheet.addRow({ header: 'How to import:', field: 'Fill rows in Data_Import sheet, save as .xlsx or .csv, and upload in AutoBooks → Datasets → Add / Import Data.' });

  const arrBuf = await wb.xlsx.writeBuffer();
  const slug = dataset.name.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50) || 'dataset';
  return { buffer: Buffer.from(arrBuf), filename: `Nexora_Template_${slug}.xlsx` };
}

function parseNumberVal(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const cleaned = String(v).trim().replace(/[$,%\s]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseDateVal(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    // Excel serial date
    const utcDays = Math.floor(v - 25569);
    const dt = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return null;
}

function parseBoolVal(v: unknown): boolean | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (['true', 'yes', '1', 'y'].includes(s)) return true;
  if (['false', 'no', '0', 'n'].includes(s)) return false;
  return null;
}

function normalizeHeaderKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function parseUploadedExcelRows(buffer: Buffer, fields: EntryField[]): Record<string, unknown>[] {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const sheetName = wb.SheetNames.includes('Data_Import') ? 'Data_Import' : wb.SheetNames[0];
  if (!sheetName) throw new HttpError(400, 'Uploaded workbook has no sheets');
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: null });
  if (rawRows.length === 0) throw new HttpError(400, 'Uploaded sheet has no data rows');
  if (rawRows.length > 20000) throw new HttpError(413, 'Maximum 20,000 rows per import batch');

  // Build flexible header lookup: normalizedName, sourceName, label, alphanumeric-stripped
  const lookup = new Map<string, string>();
  for (const f of fields) {
    lookup.set(f.name.toLowerCase(), f.name);
    lookup.set(normalizeHeaderKey(f.name), f.name);
    lookup.set(f.sourceName.toLowerCase(), f.name);
    lookup.set(normalizeHeaderKey(f.sourceName), f.name);
    lookup.set(f.label.toLowerCase(), f.name);
    lookup.set(normalizeHeaderKey(f.label), f.name);
  }

  const mapped: Record<string, unknown>[] = [];
  for (const raw of rawRows) {
    const out: Record<string, unknown> = {};
    let hasAnyValue = false;
    for (const [k, v] of Object.entries(raw)) {
      const target = lookup.get(k.trim().toLowerCase()) ?? lookup.get(normalizeHeaderKey(k));
      if (!target) continue;
      if (v !== null && v !== undefined && String(v).trim() !== '') hasAnyValue = true;
      out[target] = v;
    }
    if (hasAnyValue) mapped.push(out);
  }
  return mapped;
}

async function ensureDatasetVersion(ds: { id: string; currentVersionId: string | null }, fields: EntryField[]): Promise<string> {
  if (ds.currentVersionId) return ds.currentVersionId;
  const maxVer = await prisma.datasetVersion.aggregate({ where: { datasetId: ds.id }, _max: { version: true } });
  const ver = await prisma.datasetVersion.create({
    data: {
      datasetId: ds.id,
      version: (maxVer._max.version ?? 0) + 1,
      status: 'COMMITTED',
      loadedRowCount: 0,
      rejectedRowCount: 0,
      committedAt: new Date(),
      outputSchema: fields.map((f) => ({ name: f.name, type: f.inferredType, canonicalField: f.canonicalField })) as unknown as P.InputJsonValue,
    },
  });
  await prisma.dataset.update({ where: { id: ds.id }, data: { currentVersionId: ver.id, status: 'READY' } });
  return ver.id;
}

export async function insertDatasetRows(
  pool: pg.Pool,
  datasetId: string,
  incomingRows: Record<string, unknown>[],
): Promise<InsertResult> {
  if (incomingRows.length === 0) throw new HttpError(400, 'No rows provided to insert');
  const ds = await prisma.dataset.findUniqueOrThrow({ where: { id: datasetId } });
  const { fields } = await getDatasetEntrySchema(datasetId);
  const versionId = await ensureDatasetVersion(ds, fields);

  const rejected: { rowNumber: number; reason: string }[] = [];
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    let inserted = 0;

    if (ds.storageKind === 'sales_3nf') {
      // Same locks as the ETL loader: this company's dimensions, then this dataset's facts.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dataflow:sales-dimensions:${ds.companyId ?? 'none'}`]);
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dataflow:sales:${ds.id}`]);
      const maxRowRes = await client.query(`SELECT COALESCE(MAX(source_row_number), 0)::int AS m FROM sales.stage_sales WHERE dataset_id = $1`, [ds.id]);
      let nextRowNum = Number(maxRowRes.rows[0]?.m ?? 0) + 1;

      for (let idx = 0; idx < incomingRows.length; idx++) {
        const raw = incomingRows[idx];
        const rowNum = idx + 1;
        const retailer = String(raw.retailer ?? '').trim();
        const region = String(raw.region ?? '').trim();
        const state = String(raw.state ?? '').trim();
        const city = String(raw.city ?? '').trim();
        const brand = String(raw.beverage_brand ?? '').trim();
        const invoiceDate = parseDateVal(raw.invoice_date);
        const price = parseNumberVal(raw.price_per_unit);
        const unitsRaw = parseNumberVal(raw.units_sold);
        const units = unitsRaw !== null ? Math.round(unitsRaw) : null;
        let total = parseNumberVal(raw.total_sales);
        const profit = parseNumberVal(raw.operating_profit);
        const retailerIdRaw = parseNumberVal(raw.retailer_id);
        const retailerSourceId = retailerIdRaw !== null ? Math.round(retailerIdRaw) : null;

        if (total === null && price !== null && units !== null) {
          total = Number((price * units).toFixed(2));
        }

        const errs: string[] = [];
        if (!retailer) errs.push('retailer is required');
        if (!region) errs.push('region is required');
        if (!state) errs.push('state is required');
        if (!city) errs.push('city is required');
        if (!brand) errs.push('beverage_brand is required');
        if (!invoiceDate) errs.push('valid invoice_date (YYYY-MM-DD) is required');
        if (price === null || price < 0) errs.push('valid price_per_unit is required');
        if (units === null || units < 0) errs.push('valid integer units_sold is required');
        if (total === null || total < 0) errs.push('valid total_sales is required');
        if (profit === null) errs.push('valid operating_profit is required');
        if (price !== null && units !== null && total !== null && Math.abs(total - price * units) > 0.05) {
          total = Number((price * units).toFixed(2));
        }

        if (errs.length > 0) {
          rejected.push({ rowNumber: rowNum, reason: errs.join('; ') });
          continue;
        }

        // Upsert the company's own dimensions (tenant-scoped, see 005_tenant_dimensions.sql)
        const cid = ds.companyId ?? null;
        const tenant = 'sales.tenant_key(company_id) = sales.tenant_key($1::uuid)';
        await client.query(`INSERT INTO sales.region(company_id, region_name) VALUES ($1, $2) ON CONFLICT ((sales.tenant_key(company_id)), region_name) DO NOTHING`, [cid, region]);
        const regionId = (await client.query(`SELECT region_id FROM sales.region WHERE ${tenant} AND region_name = $2`, [cid, region])).rows[0].region_id;

        await client.query(`INSERT INTO sales.state(company_id, state_name, region_id) VALUES ($1, $2, $3) ON CONFLICT ((sales.tenant_key(company_id)), state_name) DO NOTHING`, [cid, state, regionId]);
        const stateRow = (await client.query(`SELECT state_id, region_id FROM sales.state WHERE ${tenant} AND state_name = $2`, [cid, state])).rows[0];
        if (stateRow.region_id !== regionId) {
          rejected.push({ rowNumber: rowNum, reason: `State "${state}" is already mapped to a different region than "${region}"` });
          continue;
        }

        await client.query(`INSERT INTO sales.city(company_id, state_id, city_name) VALUES ($1, $2, $3) ON CONFLICT (state_id, city_name) DO NOTHING`, [cid, stateRow.state_id, city]);
        const cityId = (await client.query(`SELECT city_id FROM sales.city WHERE state_id = $1 AND city_name = $2`, [stateRow.state_id, city])).rows[0].city_id;

        await client.query(`INSERT INTO sales.retailer(company_id, retailer_name) VALUES ($1, $2) ON CONFLICT ((sales.tenant_key(company_id)), retailer_name) DO NOTHING`, [cid, retailer]);
        const retailerId = (await client.query(`SELECT retailer_id FROM sales.retailer WHERE ${tenant} AND retailer_name = $2`, [cid, retailer])).rows[0].retailer_id;

        await client.query(`INSERT INTO sales.beverage_brand(company_id, brand_name) VALUES ($1, $2) ON CONFLICT ((sales.tenant_key(company_id)), brand_name) DO NOTHING`, [cid, brand]);
        const brandId = (await client.query(`SELECT brand_id FROM sales.beverage_brand WHERE ${tenant} AND brand_name = $2`, [cid, brand])).rows[0].brand_id;

        // Insert stage row + fact row
        const margin = total! > 0 ? Number((profit! / total!).toFixed(4)) : 0;
        const stageRes = await client.query(
          `INSERT INTO sales.stage_sales (import_batch, company_id, dataset_id, dataset_version_id, source_row_number,
             retailer, retailer_id, invoice_date, region, state, city, beverage_brand,
             price_per_unit, units_sold, total_sales, operating_profit, operating_margin)
           VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
           RETURNING stage_row_id`,
          [
            versionId,
            ds.companyId ?? null,
            ds.id,
            versionId,
            nextRowNum++,
            retailer,
            retailerSourceId !== null ? String(retailerSourceId) : null,
            invoiceDate,
            region,
            state,
            city,
            brand,
            String(price),
            String(units),
            String(total),
            String(profit),
            String(margin),
          ],
        );
        const stageRowId = Number(stageRes.rows[0].stage_row_id);

        await client.query(
          `INSERT INTO sales.sale (company_id, dataset_id, dataset_version_id, source_stage_row_id, retailer_id, city_id, brand_id,
             invoice_date, source_retailer_id, price_per_unit, units_sold, total_sales, operating_profit)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8::date, $9, $10, $11, $12, $13)`,
          [ds.companyId ?? null, ds.id, versionId, stageRowId, retailerId, cityId, brandId, invoiceDate, retailerSourceId, price, units, total, profit],
        );
        inserted++;
      }

      // Keep monthly dashboard numbers in step with the new rows (same transaction).
      await client.query('SELECT sales.rebuild_monthly_sales($1::uuid)', [ds.id]);
      const cntRes = await client.query(`SELECT COUNT(*)::int AS n FROM sales.sale WHERE dataset_id = $1`, [ds.id]);
      const newRowCount = Number(cntRes.rows[0]?.n ?? ds.rowCount + inserted);
      await client.query('COMMIT');
      await prisma.dataset.update({ where: { id: ds.id }, data: { rowCount: newRowCount, status: 'READY' } });
      return { inserted, rejectedCount: rejected.length, rejected: rejected.slice(0, 25), newRowCount };
    }

    // Generic dataset -> ds.dataset_rows
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dataflow:ds:${ds.id}`]);
    const maxRowRes = await client.query(`SELECT COALESCE(MAX(source_row_number), 0)::int AS m FROM ds.dataset_rows WHERE dataset_id = $1`, [ds.id]);
    let nextRowNum = Number(maxRowRes.rows[0]?.m ?? 0) + 1;

    const validRows: { rowNum: number; data: Record<string, unknown> }[] = [];
    for (let idx = 0; idx < incomingRows.length; idx++) {
      const raw = incomingRows[idx];
      const cleaned: Record<string, unknown> = {};
      const errs: string[] = [];

      for (const f of fields) {
        const val = raw[f.name];
        if (val === null || val === undefined || String(val).trim() === '') {
          cleaned[f.name] = null;
          continue;
        }
        if (f.inputType === 'integer') {
          const n = parseNumberVal(val);
          if (n === null) errs.push(`${f.label} must be a number`);
          else cleaned[f.name] = Math.round(n);
        } else if (f.inputType === 'number') {
          const n = parseNumberVal(val);
          if (n === null) errs.push(`${f.label} must be a number`);
          else cleaned[f.name] = n;
        } else if (f.inputType === 'date') {
          const dt = parseDateVal(val);
          if (!dt) errs.push(`${f.label} must be a valid date (YYYY-MM-DD)`);
          else cleaned[f.name] = dt;
        } else if (f.inputType === 'boolean') {
          const b = parseBoolVal(val);
          if (b === null) errs.push(`${f.label} must be true/false`);
          else cleaned[f.name] = b;
        } else {
          cleaned[f.name] = String(val).trim();
        }
      }

      if (errs.length > 0) {
        rejected.push({ rowNumber: idx + 1, reason: errs.join('; ') });
        continue;
      }
      validRows.push({ rowNum: nextRowNum++, data: cleaned });
    }

    if (validRows.length > 0) {
      const res = await client.query(
        `INSERT INTO ds.dataset_rows (company_id, dataset_id, dataset_version_id, source_row_number, data)
         SELECT $1::uuid, $2::uuid, $3::uuid, u.n, u.j FROM unnest($4::int[], $5::jsonb[]) AS u(n, j)`,
        [ds.companyId ?? null, ds.id, versionId, validRows.map((r) => r.rowNum), validRows.map((r) => JSON.stringify(r.data))],
      );
      inserted = res.rowCount ?? validRows.length;
    }

    const cntRes = await client.query(`SELECT COUNT(*)::int AS n FROM ds.dataset_rows WHERE dataset_id = $1`, [ds.id]);
    const newRowCount = Number(cntRes.rows[0]?.n ?? ds.rowCount + inserted);
    await client.query('COMMIT');
    await prisma.dataset.update({ where: { id: ds.id }, data: { rowCount: newRowCount, status: 'READY' } });
    return { inserted, rejectedCount: rejected.length, rejected: rejected.slice(0, 25), newRowCount };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
